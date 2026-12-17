/**
 * Owns the browser tab's play identity, independently of its campaign and saves.
 * Reloads retain the session in sessionStorage. A browser lifetime lock detects
 * copied tabs: a duplicate gets a new session rather than sharing recovery keys.
 * Activity is separate metadata; old world payloads are never rewritten here.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 15:15:12
 * Dependents: components/SaveLoad/LoadGameModal.tsx, components/SaveLoad/SaveSlotSelector.tsx, components/layout/MainMenu.tsx, hooks/app/useAppPreferences.ts, hooks/useAutoSave.ts, hooks/useGameInitialization.ts, services/saveLoad/emergencySnapshot.ts, services/saveLoad/saveLoadConstants.ts, services/saveLoad/saveLoadCore.ts, services/saveLoad/saveSlotIndex.ts, services/saveLoad/saveStorageInit.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GameState } from '../../types';
import type { SaveSlotSummary, StoredSavePayload } from './saveLoadConstants';
import { SafeSession, SafeStorage } from '../../utils/core';

export const PLAY_SESSION_KEY = 'aralia_rpg_play_session_v1';
export const SESSION_SAVE_PREFIX = 'aralia_rpg_session_';
// The first candidate counted save/menu input. Keep its v1 evidence intact,
// but never use those dates for expiration or carry them into new saves.
export const PLAYED_PREFIX = 'aralia_rpg_played_v2_';
export const SESSION_ACTIVITY_KEY = 'aralia_rpg_session_last_played_v2';
export const LAST_PLAYED_POLICY = 'trusted-input-v2' as const;
export const HANDOFF_PREFIX = 'aralia_rpg_active_source_v1_';
export const RELOAD_HANDOFF_MS = 2 * 60 * 1000;
export const INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;
export const CHRONICLE_POLICY = 'Manual Chronicles have no count limit. They expire only after more than 30 days without genuine play. Active sessions protect their supporting Chronicles, with a two-minute protection handoff across reload or closure. Unknown legacy play dates are protected until genuine play establishes a date. Browsing, backups and maintenance do not count as play.';

export interface PlayIdentity {
  sessionId: string;
  campaignId: string;
  sourceChronicleId?: string;
  continueSlotId?: string;
  contextRevision?: number;
}
export interface SaveIdentity {
  campaignId: string;
  sessionId: string;
  saveId: string;
  characterName: string;
  journeyName: string;
  lastPlayed?: number;
  lastPlayedPolicy?: typeof LAST_PLAYED_POLICY;
  contextRevision?: number;
}

/** Preview labels can be read from legacy bytes without loading their world or
 * inventing ownership/play dates. Companion changes do not define a campaign. */
export function saveIdentityLabels(state: GameState, saved?: Partial<SaveIdentity>): Pick<SaveIdentity, 'characterName' | 'journeyName'> {
  return {
    characterName: saved?.characterName || state.party?.map(member => member.name).filter(Boolean).join(', ') || 'Unknown character',
    journeyName: saved?.journeyName || (Number.isFinite(state.worldSeed) ? `World ${state.worldSeed}` : 'Unknown journey'),
  };
}

let identity: PlayIdentity | null = null;
let ready: Promise<PlayIdentity> | null = null;
let releaseSession: (() => void) | undefined;
let releaseChronicle: (() => void) | undefined;
let protectedChronicle: string | undefined;
let detachHandoff: (() => void) | undefined;
let contextUpdates: Promise<void> = Promise.resolve();
function updateContext(work: () => Promise<void>): Promise<void> {
  const pending = contextUpdates.then(work);
  contextUpdates = pending.catch(() => {});
  return pending;
}

export function matchesPlayContext(expected: PlayIdentity): boolean {
  const current = currentPlaySession();
  return current?.sessionId === expected.sessionId && current.campaignId === expected.campaignId
    && (current.contextRevision ?? 0) === (expected.contextRevision ?? 0);
}
const uuid = () => crypto.randomUUID();
const sessionLock = (id: string) => `aralia-play-session:${id}`;
const chronicleLock = (id: string) => `aralia-chronicle:${id}`;

export function currentPlaySession(): PlayIdentity | null {
  if (identity) return { ...identity };
  try {
    const value = JSON.parse(SafeSession.getItem(PLAY_SESSION_KEY) ?? 'null');
    return value && typeof value.sessionId === 'string' && typeof value.campaignId === 'string'
      && (value.contextRevision === undefined || (Number.isSafeInteger(value.contextRevision) && value.contextRevision >= 0)) ? value : null;
  }
  catch { return null; }
}

/** A copied sessionStorage record is not proof that this document owns it. */
export function confirmedPlaySession(): PlayIdentity | null {
  return identity ? { ...identity } : null;
}

function remember(next: PlayIdentity): void {
  // Failure is explicit: claiming reload safety requires durable tab storage.
  SafeSession.setItem(PLAY_SESSION_KEY, JSON.stringify(next));
  identity = next;
}

export function ensurePlaySession(): Promise<PlayIdentity> {
  if (!ready) ready = establishSession().catch(error => { releasePlaySession(); throw error; });
  return ready.then(() => ({ ...identity! }));
}

async function establishSession(): Promise<PlayIdentity> {
  if (!navigator.locks) throw new Error('Safe concurrent saves require browser Web Locks. Existing saves are preserved.');
  const previous = currentPlaySession();
  let candidate = previous?.sessionId ?? uuid();
  for (;;) {
    const claimed = await new Promise<boolean>((resolve, reject) => {
      void navigator.locks.request(sessionLock(candidate), { ifAvailable: true }, async lock => {
        if (!lock) { resolve(false); return; }
        await new Promise<void>(release => { releaseSession = release; resolve(true); });
      }).catch(reject);
    });
    if (claimed) break;
    candidate = uuid();
  }
  const next: PlayIdentity = { sessionId: candidate,
    campaignId: previous?.campaignId ?? uuid(),
    contextRevision: previous?.contextRevision ?? 0,
    sourceChronicleId: previous?.sourceChronicleId,
    continueSlotId: previous?.continueSlotId };
  // A copied tab may read the previous moment explicitly, but cannot Continue
  // another live writer. It will establish its own recovery lane after Load.
  if (previous && previous.sessionId !== candidate) delete next.continueSlotId;
  remember(next);
  // A cold chooser is not an active game. Its prior document's short handoff
  // survives reload; only actual Load/Save reacquires the live source lease.
  // Merely inspecting the chooser cannot protect an inactive record forever.
  const handoff = () => {
    if (!identity?.sourceChronicleId || protectedChronicle !== identity.sourceChronicleId) return;
    // This safety grace is not a play event. Replacing the preallocated marker
    // protects a reload gap even when a suspended Chronicle is already old.
    if (!SafeStorage.trySetItem(HANDOFF_PREFIX + identity.sessionId,
      JSON.stringify({ version: 1, slotId: identity.sourceChronicleId, until: Date.now() + RELOAD_HANDOFF_MS })))
      publishSaveNotice('Could not retain reload protection metadata. Existing saved payloads are unchanged.');
  };
  window.addEventListener('pagehide', handoff);
  window.addEventListener('beforeunload', handoff);
  detachHandoff = () => {
    window.removeEventListener('pagehide', handoff);
    window.removeEventListener('beforeunload', handoff);
  };
  return next;
}

/** Serialize mutations and startup recovery across tabs, including index changes.
 * A missing concurrency primitive refuses writes rather than risking peer data. */
export async function withSaveMutation<T>(work: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Safe concurrent saves require browser Web Locks. Existing saves are preserved.');
  return navigator.locks.request('aralia-save-mutations-v1', work);
}

export function sessionSaveKey(kind: string, session = currentPlaySession()?.sessionId): string {
  if (!session) throw new Error('The play session is not ready. Existing saves are preserved.');
  return `${SESSION_SAVE_PREFIX}${session}_${kind}`;
}

export function isSessionSave(key: string): boolean { return key.startsWith(SESSION_SAVE_PREFIX); }
export function ownsSessionSave(key: string): boolean {
  const session = currentPlaySession()?.sessionId;
  return !!session && key.startsWith(`${SESSION_SAVE_PREFIX}${session}_`);
}
/** Extract the owning session UUID embedded in a session-scoped save key, or null. */
export function sessionSaveOwnerId(key: string): string | null {
  if (!isSessionSave(key)) return null;
  const rest = key.slice(SESSION_SAVE_PREFIX.length);
  const sep = rest.indexOf('_');
  return sep > 0 ? rest.slice(0, sep) : null;
}
/** Returns true only when a different, currently open tab holds this session's Web Lock.
 * Recovery records from closed tabs have no live lock holder and may be deleted safely. */
export async function isAnotherSessionActiveForSave(key: string): Promise<boolean> {
  if (!isSessionSave(key) || ownsSessionSave(key)) return false;
  const owner = sessionSaveOwnerId(key);
  if (!owner) return false;
  if (!navigator.locks) return true;
  return navigator.locks.request(sessionLock(owner), { ifAvailable: true }, async lock => !lock);
}

export function playedAt(slotId: string): number | undefined {
  try {
    const record = JSON.parse(SafeStorage.getItem(PLAYED_PREFIX + slotId) ?? 'null');
    return record?.version === 2 && Number.isFinite(record.lastPlayed) && record.lastPlayed > 0
      ? record.lastPlayed : undefined;
  } catch { return undefined; }
}

/** Pure strict boundary; unknown, malformed and future dates never expire. */
export function isChronicleExpired(lastPlayed: number | undefined, now: number): boolean {
  return typeof lastPlayed === 'number' && Number.isFinite(lastPlayed) && lastPlayed > 0
    && now > lastPlayed && now - lastPlayed > INACTIVITY_MS;
}

export function withPlayedMetadata(slot: SaveSlotSummary): SaveSlotSummary {
  const envelopeDate = slot.lastPlayedPolicy === LAST_PLAYED_POLICY && typeof slot.lastPlayed === 'number'
    && Number.isFinite(slot.lastPlayed) && slot.lastPlayed > 0 ? slot.lastPlayed : undefined;
  const date = playedAt(slot.slotId) ?? envelopeDate;
  if (date === undefined) return slot.lastPlayed === undefined ? slot : { ...slot, lastPlayed: undefined };
  return { ...slot, lastPlayed: date, lastPlayedPolicy: LAST_PLAYED_POLICY };
}

async function protectChronicle(slotId?: string): Promise<void> {
  if (protectedChronicle === slotId) return;
  const previousRelease = releaseChronicle;
  if (!slotId) {
    if (identity) localStorage.removeItem(HANDOFF_PREFIX + identity.sessionId);
    previousRelease?.(); releaseChronicle = undefined; protectedChronicle = undefined;
    return;
  }
  // Allocate the reload guard before accepting a new source. A full metadata
  // store refuses the switch rather than dropping the previous source's lock.
  SafeStorage.setItem(HANDOFF_PREFIX + identity!.sessionId,
    JSON.stringify({ version: 1, slotId, until: Date.now() + RELOAD_HANDOFF_MS }));
  let nextRelease: (() => void) | undefined;
  await new Promise<void>((resolve, reject) => {
    void navigator.locks.request(chronicleLock(slotId), { mode: 'shared' }, async () => {
      await new Promise<void>(release => { nextRelease = release; resolve(); });
    }).catch(reject);
  });
  previousRelease?.(); releaseChronicle = nextRelease; protectedChronicle = slotId;
}

function hasReloadHandoff(slotId: string, exceptSession?: string): boolean {
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(HANDOFF_PREFIX)) continue;
      if (exceptSession && key === HANDOFF_PREFIX + exceptSession) continue;
      const marker = JSON.parse(localStorage.getItem(key) ?? 'null');
      // An unreadable future protection format cannot prove a source inactive.
      if (!marker || marker.version !== 1 || typeof marker.slotId !== 'string'
        || !Number.isFinite(marker.until)) return true;
      if (marker.slotId === slotId && marker.until > Date.now()) return true;
    }
    return false;
  } catch { return true; }
}

/** An explicit overwrite of our own source still cannot replace a Chronicle
 * another session is using. That includes peers suspended beyond the grace. */
export async function anotherSessionUsesChronicle(slotId: string): Promise<boolean> {
  if (hasReloadHandoff(slotId, identity?.sessionId)) return true;
  try {
    const locks = await navigator.locks.query();
    return locks.held!.filter(lock => lock.name === chronicleLock(slotId)).length > 1;
  } catch { return true; }
}

/** Deletion takes the opposing lock, so suspended tabs remain protected without
 * guessing a heartbeat timeout. Callers re-read the play date inside this lock. */
export async function withInactiveChronicle<T>(slotId: string, work: () => Promise<T>): Promise<T | undefined> {
  if (!navigator.locks) return undefined;
  if (hasReloadHandoff(slotId)) return undefined;
  return navigator.locks.request(chronicleLock(slotId), { ifAvailable: true }, async lock =>
    lock && !hasReloadHandoff(slotId) ? work() : undefined);
}

/** A load protects its original bytes throughout validation and compatibility
 * admission. Expiration cannot remove the record halfway through that read. */
export async function withChronicleRead<T>(slotId: string, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Safe concurrent saves require browser Web Locks. Existing saves are preserved.');
  return navigator.locks.request(chronicleLock(slotId), { mode: 'shared' }, work);
}

export async function adoptLoadedChronicle(slotId: string, payload: Partial<StoredSavePayload>, state: GameState): Promise<void> {
  const requested = await ensurePlaySession();
  // Session selection has its own queue. It must not wait for a pending disk
  // write before displaying the exact synchronous recovery fallback.
  await updateContext(async () => {
  if (currentPlaySession()?.sessionId !== requested.sessionId) throw new Error('The play session changed while this moment was loading.');
  let own = currentPlaySession()!;
  // Explicit Load reads any selected moment, but always continues into this
  // tab's own session. It cannot take over a peer's autosave writer.
  // Legacy grouping uses the exact world/leader tuple, not a short hash or
  // mutable companion roster. Missing provenance stays specific to that slot.
  const campaignId = payload.identity?.campaignId
    ?? (Number.isFinite(state.worldSeed) && state.party?.[0]?.id
      ? `legacy:${JSON.stringify([state.worldSeed, state.party[0].id])}` : `legacy-slot:${slotId}`);
  const switchesLane = own.campaignId !== campaignId
    || (!!payload.identity?.sessionId && payload.identity.sessionId !== own.sessionId);
  if (switchesLane && (own.continueSlotId || own.sourceChronicleId)) {
    // Loading a different campaign/session preserves the previous recovery
    // lane. A copy must never repurpose that earlier session's autosave keys.
    releasePlaySession();
    SafeSession.removeItem(PLAY_SESSION_KEY);
    SafeSession.removeItem(SESSION_ACTIVITY_KEY);
    own = await ensurePlaySession();
  }
  const source = payload.isAutoSave
    ? payload.sourceChronicleId ?? (!isSessionSave(slotId) ? slotId : undefined) : slotId;
  await protectChronicle(source);
  // Continue inherits an already proven date, never the time of this Load.
  // Clear the previous context first so an unknown legacy copy cannot borrow
  // another journey's activity. Its payload remains byte-for-byte untouched.
  const selectedDate = withPlayedMetadata({ ...payload.identity, slotId,
    slotName: payload.slotName ?? slotId, lastSaved: 0 }).lastPlayed;
  if (selectedDate !== undefined) SafeSession.setItem(SESSION_ACTIVITY_KEY, String(selectedDate));
  else SafeSession.removeItem(SESSION_ACTIVITY_KEY);
  remember({ ...own, campaignId, sourceChronicleId: source, continueSlotId: slotId,
    contextRevision: (own.contextRevision ?? 0) + 1 });
  });
}

export async function rememberSavedChronicle(slotId: string, manual: boolean, expected?: PlayIdentity): Promise<void> {
  await ensurePlaySession();
  await updateContext(async () => {
    // A completed older write still stores its original moment, but cannot
    // select itself after the player explicitly loads or starts another one.
    if (expected && !matchesPlayContext(expected)) return;
    const own = currentPlaySession()!;
    if (manual) await protectChronicle(slotId);
    remember({ ...own, sourceChronicleId: manual ? slotId : own.sourceChronicleId, continueSlotId: slotId });
  });
}

/** Called only by trusted input on the visible, admitted gameplay surface.
 * Chooser clicks and loads cannot manufacture a legacy play date. */
export async function recordGenuinePlay(now = Date.now()): Promise<void> {
  const own = await ensurePlaySession();
  await withSaveMutation(async () => {
    if (!matchesPlayContext(own)) return;
    const keys = new Set([own.sourceChronicleId, own.continueSlotId].filter((key): key is string => !!key));
    for (const key of keys) {
      const previous = playedAt(key);
      const lastPlayed = previous && previous <= Date.now() ? Math.max(previous, now) : now;
      SafeStorage.setItem(PLAYED_PREFIX + key, JSON.stringify({ version: 2, lastPlayed }));
    }
    const previous = Number(SafeSession.getItem(SESSION_ACTIVITY_KEY));
    SafeSession.setItem(SESSION_ACTIVITY_KEY, String(previous > 0 && previous <= Date.now() ? Math.max(previous, now) : now));
  });
}

export function createSaveIdentity(state: GameState): SaveIdentity {
  const own = currentPlaySession();
  if (!own) throw new Error('The play session is not ready.');
  const value = Number(SafeSession.getItem(SESSION_ACTIVITY_KEY));
  return { campaignId: own.campaignId, sessionId: own.sessionId, saveId: uuid(), contextRevision: own.contextRevision ?? 0,
    ...saveIdentityLabels(state),
    ...(Number.isFinite(value) && value > 0 ? { lastPlayed: value, lastPlayedPolicy: LAST_PLAYED_POLICY } : {}) };
}

/** Continue follows this tab's remembered moment. A fresh tab opens the chooser;
 * a newer peer save is never an implicit replacement for the intended session. */
export function getContinueSlot(slots: SaveSlotSummary[]): SaveSlotSummary | null {
  const own = confirmedPlaySession();
  if (!own) return null;
  const selected = slots.find(slot => slot.slotId === own.continueSlotId);
  // Explicitly loading a peer moment forks play into our lane. Until our first
  // own save commits, a reload must not follow that peer's moving autosave.
  return selected && (!selected.sessionId || selected.sessionId === own.sessionId)
    && (!selected.campaignId || selected.campaignId === own.campaignId) ? selected : null;
}

/** New campaign entry is explicit; it does not delete earlier sessions. */
export async function beginNewPlayCampaign(): Promise<void> {
  // A new campaign also starts a new recovery lane. The prior lane remains
  // available in Resume; the next autosave must not replace that older journey.
  await ensurePlaySession();
  await withSaveMutation(async () => {
    await updateContext(async () => {
    releasePlaySession();
    SafeSession.removeItem(PLAY_SESSION_KEY);
    SafeSession.removeItem(SESSION_ACTIVITY_KEY);
    await ensurePlaySession();
    });
  });
}

/** Explicit abandonment or clearing releases this source without touching any
 * saved world. Menu visits alone never release an active campaign's protection. */
export async function releaseSupportingChronicle(): Promise<void> {
  await ensurePlaySession();
  await withSaveMutation(async () => {
    await updateContext(async () => {
    await protectChronicle();
    const own = currentPlaySession()!;
    remember({ ...own, sourceChronicleId: undefined });
    });
  });
}

const SAVE_NOTICE_KEY = 'aralia_rpg_save_notice';
type SaveNotice = { source: 'rolling-autosave' | 'other'; message: string };

function readSaveNoticeRecord(): SaveNotice | null {
  const value = SafeSession.getItem(SAVE_NOTICE_KEY);
  if (!value) return null;
  try {
    const record = JSON.parse(value) as Partial<SaveNotice> | null;
    if (record && (record.source === 'rolling-autosave' || record.source === 'other') && typeof record.message === 'string') {
      return { source: record.source, message: record.message };
    }
  } catch {
    // Older builds stored the notice as plain text, with no claimed owner.
  }
  return { source: 'other', message: value };
}

export function readSaveNotice(): string | null {
  return readSaveNoticeRecord()?.message ?? null;
}

export function clearRollingAutosaveNotice(): void {
  if (readSaveNoticeRecord()?.source === 'rolling-autosave') SafeSession.removeItem(SAVE_NOTICE_KEY);
}

/** Keep a failure visible across the very reload that needed emergency storage.
 * Reporting must itself remain best-effort when browser storage is exhausted. */
export function publishSaveNotice(message: string, source: SaveNotice['source'] = 'other'): void {
  SafeSession.trySetItem(SAVE_NOTICE_KEY, JSON.stringify({ source, message }));
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('aralia-save-failure', { detail: message }));
}

/** Test/page teardown releases only this module's browser leases. */
export function releasePlaySession(): void {
  detachHandoff?.(); detachHandoff = undefined;
  if (identity) SafeStorage.removeItem(HANDOFF_PREFIX + identity.sessionId);
  releaseChronicle?.(); releaseSession?.();
  releaseChronicle = undefined; releaseSession = undefined;
  protectedChronicle = undefined; identity = null; ready = null;
}
