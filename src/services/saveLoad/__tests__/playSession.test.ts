/** Disposable browser storage and locks prove policy without dating or deleting real saves. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState } from '../../../types';

// This models the browser's lifetime locks, including shared-reader protection.
// Real tab/reload proof still requires the browser, separately from these tests.
function browserLocks() {
  const held = new Map<string, { mode: string; count: number }>();
  const pending: (() => void)[] = [];
  return { request: (name: string, options: unknown, callback?: (lock: unknown) => unknown) => {
    const config = typeof options === 'function' ? {} : options as { mode?: string; ifAvailable?: boolean };
    const work = (typeof options === 'function' ? options : callback) as (lock: unknown) => unknown;
    return new Promise((resolve, reject) => {
      const attempt = () => {
        const current = held.get(name), mode = config.mode ?? 'exclusive';
        if (current && !(current.mode === 'shared' && mode === 'shared')) {
          if (config.ifAvailable) { Promise.resolve(work(null)).then(resolve, reject); return; }
          pending.push(attempt); return;
        }
        held.set(name, { mode, count: (current?.count ?? 0) + 1 });
        Promise.resolve(work({ name, mode })).then(resolve, reject).finally(() => {
          const lock = held.get(name)!;
          if (--lock.count === 0) held.delete(name);
          for (const retry of pending.splice(0)) retry();
        });
      };
      attempt();
    });
  } };
}

let sessions: typeof import('../playSession')[];
beforeEach(() => {
  vi.resetModules(); localStorage.clear(); sessionStorage.clear(); sessions = [];
  Object.defineProperty(navigator, 'locks', { configurable: true, value: browserLocks() });
});
afterEach(() => { sessions.forEach(session => session.releasePlaySession()); vi.restoreAllMocks(); });
async function freshModule() {
  vi.resetModules(); const session = await import('../playSession'); sessions.push(session); return session;
}

describe('genuine-play expiration policy', () => {
  it('retains just before and exactly at 30 days, expires only afterward', async () => {
    const { isChronicleExpired, INACTIVITY_MS } = await freshModule();
    const played = 1_700_000_000_000;
    expect(isChronicleExpired(played, played + INACTIVITY_MS - 1)).toBe(false);
    expect(isChronicleExpired(played, played + INACTIVITY_MS)).toBe(false);
    expect(isChronicleExpired(played, played + INACTIVITY_MS + 1)).toBe(true);
    for (const unknown of [undefined, NaN, Infinity, 0, -1]) expect(isChronicleExpired(unknown, played + INACTIVITY_MS + 1)).toBe(false);
    expect(isChronicleExpired(played + INACTIVITY_MS, played)).toBe(false);
  });

  it('metadata and chooser selectors never create a play date', async () => {
    const session = await freshModule(); await session.ensurePlaySession();
    const legacy = { slotId: 'legacy', slotName: 'Original', lastSaved: 10 };
    expect(session.withPlayedMetadata(legacy)).toEqual(legacy);
    session.getContinueSlot([legacy]);
    expect(session.playedAt('legacy')).toBeUndefined();
    expect([...Array(localStorage.length)].map((_, i) => localStorage.key(i))).toEqual([]);
  });

  it('preserves but does not trust v1 candidate dates or carry them into new saves', async () => {
    const session = await freshModule(); await session.ensurePlaySession();
    localStorage.setItem('aralia_rpg_played_v1_legacy', JSON.stringify({ version: 1, lastPlayed: 1_700_000_000_000 }));
    sessionStorage.setItem('aralia_rpg_session_last_played', '1700000000000');
    const original = localStorage.getItem('aralia_rpg_played_v1_legacy');
    expect(session.withPlayedMetadata({ slotId: 'legacy', slotName: 'Old', lastSaved: 100, lastPlayed: 1_700_000_000_000 }).lastPlayed).toBeUndefined();
    expect(session.createSaveIdentity({ party: [] } as unknown as GameState).lastPlayed).toBeUndefined();
    expect(localStorage.getItem('aralia_rpg_played_v1_legacy')).toBe(original);
  });
});

describe('independent play sessions', () => {
  it('carries proven selected play dates into later saves without counting Load as play', async () => {
    const session = await freshModule();
    const state = { worldSeed: 42, party: [{ id: 'p', name: 'Mara' }] } as unknown as GameState;
    const played = 1_700_000_000_000;
    await session.adoptLoadedChronicle('known', { identity: {
      campaignId: 'campaign', sessionId: 'old-session', saveId: 'moment', characterName: 'Mara', journeyName: 'World 42',
      lastPlayed: played, lastPlayedPolicy: session.LAST_PLAYED_POLICY,
    } }, state);
    expect(session.createSaveIdentity(state).lastPlayed).toBe(played);
    expect(session.playedAt('known')).toBeUndefined();
    await session.adoptLoadedChronicle('unknown', {}, state);
    expect(session.createSaveIdentity(state).lastPlayed).toBeUndefined();
    localStorage.setItem('aralia_rpg_played_v2_sidecar', JSON.stringify({ version: 2, lastPlayed: played }));
    await session.adoptLoadedChronicle('sidecar', {}, state);
    expect(session.createSaveIdentity(state).lastPlayed).toBe(played);
    expect(session.playedAt('sidecar')).toBe(played);
  });
  it('keeps identity across reload and forks a copied active tab', async () => {
    const first = await freshModule(), original = await first.ensurePlaySession();
    const duplicate = await freshModule(), forked = await duplicate.ensurePlaySession();
    expect(forked.sessionId).not.toBe(original.sessionId);
    expect(forked.campaignId).toBe(original.campaignId);
    expect(first.sessionSaveKey('autosave')).not.toBe(duplicate.sessionSaveKey('autosave'));
    duplicate.releasePlaySession(); await Promise.resolve(); await Promise.resolve();
    sessionStorage.setItem(first.PLAY_SESSION_KEY, JSON.stringify(original));
    first.releasePlaySession(); await Promise.resolve(); await Promise.resolve();
    const reload = await freshModule();
    expect((await reload.ensurePlaySession()).sessionId).toBe(original.sessionId);
  });

  it('protects an active source even if its date is old or unknown; tracks only explicit play', async () => {
    const session = await freshModule();
    const original = JSON.stringify({ worldSeed: 42, party: [{ id: 'p', name: 'Mara' }] });
    const state = JSON.parse(original) as GameState;
    await session.adoptLoadedChronicle('manual-original', {}, state);
    expect(session.playedAt('manual-original')).toBeUndefined();
    const deleted = vi.fn(async () => true);
    expect(await session.withInactiveChronicle('manual-original', deleted)).toBeUndefined();
    expect(deleted).not.toHaveBeenCalled();
    await session.recordGenuinePlay(1_700_000_000_000);
    expect(session.playedAt('manual-original')).toBe(1_700_000_000_000);
    expect(JSON.stringify(state)).toBe(original);
    session.releasePlaySession(); await Promise.resolve(); await Promise.resolve();
    await vi.waitFor(async () => expect(await session.withInactiveChronicle('manual-original', deleted)).toBe(true));
  });

  it('Continue ignores a newer save belonging to another session', async () => {
    const session = await freshModule(), own = await session.ensurePlaySession();
    await session.rememberSavedChronicle('my-manual', true);
    const ownAuto = { slotId: session.sessionSaveKey('autosave'), slotName: 'Own', lastSaved: 200, isAutoSave: true, sessionId: own.sessionId };
    await session.rememberSavedChronicle(ownAuto.slotId, false);
    const peer = { slotId: 'peer-auto', slotName: 'Peer', lastSaved: 900, isAutoSave: true, sessionId: 'peer' };
    expect(session.getContinueSlot([peer, ownAuto])?.slotId).toBe(ownAuto.slotId);
    expect(session.getContinueSlot([peer])).toBeNull();
  });

  it('protects the document-reload gap without refreshing the genuine-play date', async () => {
    const session = await freshModule();
    await session.adoptLoadedChronicle('old-but-active', {}, { worldSeed: 42, party: [] } as unknown as GameState);
    await session.recordGenuinePlay(1_700_000_000_000);
    window.dispatchEvent(new Event('pagehide'));
    const markerKey = session.HANDOFF_PREFIX + session.currentPlaySession()!.sessionId;
    const marker = localStorage.getItem(markerKey)!;
    expect(session.playedAt('old-but-active')).toBe(1_700_000_000_000);
    session.releasePlaySession();
    // Model only the gap after the old document's leases end, before the new
    // document can claim them. Its real unload marker survives that boundary.
    localStorage.setItem(markerKey, marker);
    const deleting = vi.fn(async () => true);
    expect(await session.withInactiveChronicle('old-but-active', deleting)).toBeUndefined();
    expect(deleting).not.toHaveBeenCalled();
    vi.spyOn(Date, 'now').mockReturnValue(JSON.parse(marker).until);
    await vi.waitFor(async () => expect(await session.withInactiveChronicle('old-but-active', deleting)).toBe(true));
    expect(session.playedAt('old-but-active')).toBe(1_700_000_000_000);
  });

  it('a new campaign retains the prior recovery lane and clears inherited activity', async () => {
    const session = await freshModule(), first = await session.ensurePlaySession();
    const oldKey = session.sessionSaveKey('autosave');
    await session.recordGenuinePlay(1_700_000_000_000);
    await session.beginNewPlayCampaign();
    const second = session.currentPlaySession()!;
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.campaignId).not.toBe(first.campaignId);
    expect(session.sessionSaveKey('autosave')).not.toBe(oldKey);
    expect(session.createSaveIdentity({ party: [] } as unknown as GameState).lastPlayed).toBeUndefined();
  });

  it('refuses unsafe writes without browser locks instead of taking a shared lane', async () => {
    const session = await freshModule();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    await expect(session.ensurePlaySession()).rejects.toThrow('Existing saves are preserved');
    const writing = vi.fn(async () => true);
    await expect(session.withSaveMutation(writing)).rejects.toThrow('Web Locks');
    expect(writing).not.toHaveBeenCalled();
  });
});
