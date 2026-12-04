/** Storage integration evidence only. Fixtures never use the player's browser or clock. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserLocksFixture } from './browserLocksFixture';
import type { GameState } from '../../../types';

const records = vi.hoisted(() => new Map<string, string>());
const backend = vi.hoisted(() => ({ put: vi.fn(), available: false }));
vi.mock('../../indexedDBStorageService', () => ({
  isAvailable: async () => backend.available,
  getAllKeys: async () => [...records.keys()],
  getSave: async (key: string) => records.get(key) ?? null,
  putSave: backend.put,
  deleteSave: async (key: string) => { records.delete(key); },
}));
const state = (gold = 31): GameState => ({
  phase: 'playing', worldSeed: 42, gameTime: new Date('0351-01-01T12:00:00Z'),
  party: [], inventory: [{ id: 'earned-ring', name: 'Earned ring' }],
  gold, currentLocationId: 'cell_12', messages: [], discoveryLog: [],
  npcMemory: { keeper: { retained: 'earned knowledge' } },
  atlasGroundAddress: null, atlasGroundPosition: null,
} as unknown as GameState);
let modules: typeof import('../playSession')[];
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); records.clear();
  backend.available = false; backend.put.mockImplementation(async (key: string, raw: string) => { records.set(key, raw); });
  installBrowserLocksFixture(); modules = [];
});
afterEach(() => { modules.forEach(session => session.releasePlaySession()); vi.restoreAllMocks(); });
async function lane() {
  const session = await import('../playSession'); modules.push(session);
  const core = await import('../saveLoadCore'), index = await import('../saveSlotIndex');
  await (await import('../saveStorageInit')).initializeStorage();
  return { session, core, index };
}
async function reload() {
  modules.forEach(session => session.releasePlaySession());
  await Promise.resolve(); vi.resetModules(); return lane();
}

describe('unlimited manual Chronicles', () => {
  it('retains 128 manual moments and their original payloads after a full module reload', async () => {
    const first = await lane();
    for (let n = 0; n < 128; n++) {
      const result = await first.core.saveGame(state(n)); expect(result.success).toBe(true);
    }
    const originals = new Map(first.index.getSaveSlots().map(slot => [slot.slotId, localStorage.getItem(slot.slotId)]));
    expect(originals.size).toBe(128);
    const cold = await reload();
    expect(cold.index.getSaveSlots()).toHaveLength(128);
    for (const [key, raw] of originals) expect(localStorage.getItem(key)).toBe(raw);
  });

  it('quota failure preserves every prior local record and does not advertise a new entry', async () => {
    const { core, index } = await lane();
    expect((await core.saveGame(state(), 'original')).success).toBe(true);
    const before = index.getSaveSlots(), bytes = localStorage.getItem(before[0].slotId);
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage && key.startsWith('aralia_rpg_slot_')) throw new DOMException('fixture full', 'QuotaExceededError');
      return original.call(this, key, value);
    });
    const failed = await core.saveGame(state(999), 'new');
    expect(failed.success).toBe(false); expect(failed.message).toMatch(/full/i);
    expect(localStorage.getItem(before[0].slotId)).toBe(bytes);
    expect(index.getSaveSlots()).toEqual(before);
  });
});

describe('expiration uses genuine play rather than saved time', () => {
  it('reports a listing quota failure without losing an already committed payload or prior records', async () => {
    backend.available = true;
    const { core, session, index } = await lane();
    expect((await core.saveGame(state(11), 'prior')).success).toBe(true);
    const original = new Map(records), priorContinue = session.currentPlaySession()!.continueSlotId;
    const originalSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === localStorage && key === 'aralia_rpg_save_slots_index') throw new DOMException('fixture listing full', 'QuotaExceededError');
      return originalSet.call(this, key, value);
    });
    const notify = vi.fn();
    const result = await core.saveGame(state(22), 'partial', notify);
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/payload is safely stored.*menu listing/i);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    for (const [key, raw] of original) expect(records.get(key)).toBe(raw);
    expect(records.size).toBe(original.size + 1);
    expect(session.currentPlaySession()!.continueSlotId).toBe(priorContinue);
    expect(index.getSaveSlots().some(slot => slot.slotName === 'partial')).toBe(true);
  });
  it.each([-1, 0, 1])('checks 30-day boundary offset %i in disposable storage', async offset => {
    const { core, session, index } = await lane();
    await core.saveGame(state(), 'dated');
    const slot = index.getSaveSlots()[0];
    await session.recordGenuinePlay(1_700_000_000_000);
    session.releasePlaySession(); await Promise.resolve();
    const result = await core.expireInactiveChronicles(1_700_000_000_000 + session.INACTIVITY_MS + offset);
    expect(result.expired).toHaveLength(offset > 0 ? 1 : 0);
    expect(localStorage.getItem(slot.slotId) === null).toBe(offset > 0);
  });

  it('protects unknown dates and an actively leased Chronicle even past the cutoff', async () => {
    const { core, session, index } = await lane();
    await core.saveGame(state(), 'unknown');
    const unknown = index.getSaveSlots()[0];
    await core.saveGame(state(), 'active');
    await session.recordGenuinePlay(1_700_000_000_000);
    const report = await core.expireInactiveChronicles(1_700_000_000_000 + session.INACTIVITY_MS + 1);
    expect(report.expired).toEqual([]);
    expect(localStorage.getItem(unknown.slotId)).not.toBeNull();
    expect(index.getSaveSlots()).toHaveLength(2);
  });
});

describe('owned autosave, checkpoint and emergency lanes', () => {
  it('a pending older write cannot change Continue after an explicit load', async () => {
    backend.available = true;
    const { core, session, index } = await lane();
    await core.saveGame(state(11), 'chosen-manual');
    const manual = index.getSaveSlots()[0].slotId;
    let finish!: () => void;
    backend.put.mockImplementationOnce((key: string, raw: string) => new Promise<void>(resolve => {
      finish = () => { records.set(key, raw); resolve(); };
    }));
    const pending = core.saveGame(state(22), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect((await core.loadGame(manual)).data?.gold).toBe(11);
    finish(); expect((await pending).success).toBe(true);
    expect(session.getContinueSlot(index.getSaveSlots())?.slotId).toBe(manual);
  });

  it('loading a copy starts a new writer lane while retaining both earlier sessions', async () => {
    const a = await lane();
    await a.core.saveGame(state(11), 'a-source');
    const aSource = a.index.getSaveSlots()[0].slotId;
    await a.core.saveGame(state(12), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    const aKey = a.session.sessionSaveKey('autosave'), originalA = localStorage.getItem(aKey);
    const aId = a.session.currentPlaySession()!.sessionId;
    sessionStorage.clear(); vi.resetModules();
    const b = await lane(); await b.core.loadGame(aSource);
    await b.core.saveGame(state(21), 'b-source');
    const bSource = b.session.currentPlaySession()!.continueSlotId!;
    await b.core.saveGame(state(22), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    const bKey = b.session.sessionSaveKey('autosave'), originalB = localStorage.getItem(bKey);
    expect((await a.core.loadGame(bSource)).success).toBe(true);
    expect(a.session.currentPlaySession()!.sessionId).not.toBe(aId);
    expect((await a.core.saveGame(state(31), 'aralia_rpg_autosave', undefined, { isAutoSave: true })).success).toBe(true);
    expect(a.session.sessionSaveKey('autosave')).not.toBe(aKey);
    expect(a.session.sessionSaveKey('autosave')).not.toBe(bKey);
    expect(localStorage.getItem(aKey)).toBe(originalA);
    expect(localStorage.getItem(bKey)).toBe(originalB);
  });

  it('Continue selects a recovered owned emergency newer than its remembered checkpoint', async () => {
    backend.available = true;
    const { core, session, index } = await lane();
    await core.saveGame(state(11), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    await core.saveGame(state(12), 'aralia_rpg_checkpoint_1min');
    const saved = Math.max(...index.getSaveSlots().map(slot => slot.lastSaved));
    vi.spyOn(Date, 'now').mockReturnValue(saved + 1000);
    const startup = await import('../saveStorageInit'); startup.emergencySaveSync(state(13));
    await startup.initializeStorage();
    expect(session.getContinueSlot(index.getSaveSlots())?.slotId).toBe(session.sessionSaveKey('autosave'));
    expect((await core.loadGame()).data?.gold).toBe(13);
  });

  it('an old emergency cannot undo a later explicit checkpoint selection', async () => {
    backend.available = true;
    const { core, session, index } = await lane();
    await core.saveGame(state(11), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    const startup = await import('../saveStorageInit'); startup.emergencySaveSync(state(12));
    const emergencyKey = session.sessionSaveKey('emergency'), original = localStorage.getItem(emergencyKey);
    await core.saveGame(state(13), 'aralia_rpg_checkpoint_1min');
    const checkpoint = session.sessionSaveKey('checkpoint_1min');
    expect((await core.loadGame(checkpoint)).data?.gold).toBe(13);
    await startup.initializeStorage();
    expect(localStorage.getItem(emergencyKey)).toBe(original);
    expect(session.getContinueSlot(index.getSaveSlots())?.slotId).toBe(checkpoint);
    expect((await core.loadGame()).data?.gold).toBe(13);
  });

  it('refuses an owned manual overwrite while another session is using that Chronicle', async () => {
    const a = await lane();
    await a.core.saveGame(state(11), 'shared-source');
    const slot = a.index.getSaveSlots()[0].slotId, original = localStorage.getItem(slot);
    sessionStorage.clear(); vi.resetModules();
    const b = await lane();
    expect((await b.core.loadGame(slot)).success).toBe(true);
    const blocked = await a.core.saveGame(state(99), 'shared-source');
    expect(blocked.success).toBe(false);
    expect(blocked.message).toContain('Another active session');
    expect(localStorage.getItem(slot)).toBe(original);
    // A new manual moment remains possible without replacing the shared source.
    expect((await a.core.saveGame(state(99))).success).toBe(true);
    expect(localStorage.getItem(slot)).toBe(original);
  });

  it('does not deadlock when maintenance queues behind a normal save', async () => {
    const { core, session } = await lane();
    let unblock!: () => void;
    const gate = session.withSaveMutation(() => new Promise<void>(resolve => { unblock = resolve; }));
    const saving = core.saveGame(state(41), 'queued-save');
    // Let the public writer reach the held origin lock before queuing startup.
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    const maintenance = (await import('../saveStorageInit')).initializeStorage();
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
    unblock(); await gate;
    const result = await Promise.race([
      Promise.all([saving, maintenance]).then(([saved]) => saved),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Maintenance/save deadlock')), 1000)),
    ]);
    expect(result.success).toBe(true);
  });

  it('clearing one session retains every peer record and starts a fresh writer lane', async () => {
    const a = await lane();
    await a.core.saveGame(state(11), 'a-manual');
    const aId = a.session.currentPlaySession()!.sessionId;
    const aSlot = a.index.getSaveSlots()[0].slotId;
    const original = localStorage.getItem(aSlot);
    sessionStorage.clear(); vi.resetModules();
    const b = await lane();
    await b.core.saveGame(state(22), 'b-manual');
    const bId = b.session.currentPlaySession()!.sessionId;
    await b.core.clearAllSaves();
    expect(localStorage.getItem(aSlot)).toBe(original);
    expect(b.index.getSaveSlots().map(slot => slot.sessionId)).toEqual([aId]);
    expect(b.session.currentPlaySession()!.sessionId).not.toBe(bId);
  });

  it('two sessions write and reload their own autosaves/checkpoints without replacing the other', async () => {
    const a = await lane(), firstIdentity = a.session.currentPlaySession()!;
    await a.core.saveGame(state(11), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    await a.core.saveGame(state(12), 'aralia_rpg_checkpoint_1min');
    const aKey = a.session.sessionSaveKey('autosave'), aCheckpoint = a.session.sessionSaveKey('checkpoint_1min');
    const aOriginal = localStorage.getItem(aKey), aCheckpointOriginal = localStorage.getItem(aCheckpoint);
    sessionStorage.clear(); vi.resetModules();
    const b = await lane();
    expect(b.session.currentPlaySession()!.sessionId).not.toBe(firstIdentity.sessionId);
    await b.core.saveGame(state(21), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    await b.core.saveGame(state(22), 'aralia_rpg_checkpoint_1min');
    expect(localStorage.getItem(aKey)).toBe(aOriginal);
    expect(localStorage.getItem(aCheckpoint)).toBe(aCheckpointOriginal);
    expect((await a.core.loadGame(aKey)).data?.gold).toBe(11);
    expect((await b.core.loadGame(b.session.sessionSaveKey('autosave'))).data?.gold).toBe(21);
    await expect(b.core.deleteSaveGame(aKey)).rejects.toThrow('Another session');
    expect(localStorage.getItem(aKey)).toBe(aOriginal);
  });

  it('recovers only its own unload backup; an interrupted IDB write keeps previous and emergency bytes', async () => {
    backend.available = true;
    const { core, session } = await lane();
    await core.saveGame(state(11), 'aralia_rpg_autosave', undefined, { isAutoSave: true });
    const key = session.sessionSaveKey('autosave'), original = records.get(key);
    // Only this disposable test's Date.now is pinned; the computer clock is untouched.
    vi.spyOn(Date, 'now').mockReturnValue(JSON.parse(original!).state.saveTimestamp + 1);
    const startup = await import('../saveStorageInit');
    startup.emergencySaveSync(state(31));
    const emergencyKey = session.sessionSaveKey('emergency'), emergency = localStorage.getItem(emergencyKey);
    expect(emergency).not.toBeNull();
    localStorage.setItem('aralia_rpg_session_peer_emergency', 'peer evidence');
    backend.put.mockRejectedValue(new DOMException('fixture interrupted', 'AbortError'));
    await startup.initializeStorage();
    expect(records.get(key)).toBe(original);
    expect(localStorage.getItem(emergencyKey)).toBe(emergency);
    expect(localStorage.getItem('aralia_rpg_session_peer_emergency')).toBe('peer evidence');
  });
});
