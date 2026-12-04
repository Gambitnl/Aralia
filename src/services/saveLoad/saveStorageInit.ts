/**
 * Copyright (c) 2024 Aralia RPG.
 * Licensed under the MIT License.
 *
 * @file saveStorageInit.ts
 * Storage bootstrap and the safety-critical recovery paths: IndexedDB
 * availability detection, the one-time localStorage -> IndexedDB migration,
 * emergency-save recovery, and the synchronous beforeunload emergency write.
 *
 * Split out of src/services/saveLoadService.ts on 2026-09-09 (board task
 * agora-907c.10, MOD-3.6). The code here is the original code, moved; the
 * old path stays a re-export barrel so no importer changed. What's preserved
 * and what changed is noted at each edited line.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 15:15:12
 * Dependents: services/saveLoad/saveLoadCore.ts, services/saveLoadService.ts
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { currentPlaySession, ensurePlaySession, rememberSavedChronicle, isSessionSave, publishSaveNotice, sessionSaveKey, withInactiveChronicle, withSaveMutation } from './playSession';
import type { GameState } from '../../types';
import { SafeStorage, logger, safeJSONParse, simpleHash } from '../../utils/core';
import * as IDBStorage from '../indexedDBStorageService';
import {
  AUTO_SAVE_SLOT,
  CHECKPOINT_PREFIX,
  DEFAULT_SAVE_SLOT,
  EMERGENCY_SAVE_KEY,
  MIGRATION_FLAG_KEY,
  SAVE_GAME_VERSION,
  SLOT_PREFIX,
} from './saveLoadConstants';
import { getIndexedDbAvailability, setIndexedDbAvailable } from './saveLoadHelpers';
import { writeEmergencySnapshot } from './emergencySnapshot';
import {captureResidentPhysicalGameState} from './residentPhysicalCapture';
import { getSaveSlots, recoverIndexedDbSlotMetadata } from './saveSlotIndex';
import type { SaveIdentity } from './playSession';

// Tracks whether the one-time localStorage→IndexedDB migration has completed.
let migrationDone = false;
let initializationInFlight: Promise<void> | null = null;

// ============================================================================
// IndexedDB Initialization and Migration
// ============================================================================
// At startup, we check if IndexedDB is available and migrate any existing
// localStorage saves. This runs once per page load. If IndexedDB is not
// available, the service silently stays in localStorage-only mode.
// ============================================================================

/**
 * Initializes IndexedDB and migrates existing localStorage saves if needed.
 * Called once on app startup (from useGameInitialization or similar).
 * Concurrent calls share the running pass. Later explicit calls can recheck
 * availability and recover an emergency payload written since the last pass.
 */
export function initializeStorage(): Promise<void> {
  // Startup and an immediate Continue can arrive together. Both must await the
  // same backend/recovery pass instead of reading a stale legacy copy first.
  if (!initializationInFlight) {
    initializationInFlight = initializeStorageBackend().finally(() => { initializationInFlight = null; });
  }
  return initializationInFlight;
}

/** Payload I/O joins pending recovery too, even after availability resolves.
 * A completed unavailable check retains the existing localStorage fallback. */
export async function waitForStorageInitialization(): Promise<void> {
  if (initializationInFlight) await initializationInFlight;
  else if (getIndexedDbAvailability() === null) await initializeStorage();
}

async function initializeStorageBackend(): Promise<void> {
  // Check if IndexedDB is available in this browser environment.
  const available = await IDBStorage.isAvailable();
  setIndexedDbAvailable(available);
  logger.info('Save storage initialized', { indexedDB: available });

  await ensurePlaySession();
  await withSaveMutation(async () => {
  if (!available) { await recoverEmergencySave(); return; }
  // Check if we've already migrated saves from localStorage.
  if (SafeStorage.getItem(MIGRATION_FLAG_KEY) === 'true') {
    migrationDone = true;
  }

  // Recover any emergency save that was written synchronously during a
  // previous beforeunload event. Move it into IndexedDB where it belongs.
  await recoverEmergencySave();

  // If there are localStorage saves that haven't been migrated, move them now.
  if (!migrationDone) {
    await migrateLocalStorageToIndexedDB();
  }
  // A chronicle payload can survive a lost or stale menu index. Rebuild its
  // listing from those stored bytes after recovery/migration, without loading
  // a character, advancing time or reconstructing any campaign state.
  await recoverIndexedDbSlotMetadata();
  });
}

/**
 * Migrates all save payloads from localStorage to IndexedDB.
 * After successful migration, removes the payload from localStorage but
 * keeps the metadata index (which is small and used for fast sync reads).
 */
async function migrateLocalStorageToIndexedDB(): Promise<void> {
  try {
    const allKeys = SafeStorage.getAllKeys();
    // Find all localStorage keys that look like save payloads.
    const saveKeys = allKeys.filter(key =>
      key === DEFAULT_SAVE_SLOT ||
      key === AUTO_SAVE_SLOT ||
      key.startsWith(SLOT_PREFIX) ||
      key.startsWith(CHECKPOINT_PREFIX) || (isSessionSave(key) && !key.endsWith('_emergency'))
    );

    if (saveKeys.length === 0) {
      // No saves to migrate — mark as done and return.
      SafeStorage.trySetItem(MIGRATION_FLAG_KEY, 'true');
      migrationDone = true;
      logger.info('No localStorage saves to migrate');
      return;
    }

    let migratedCount = 0;
    for (const key of saveKeys) {
      const payload = SafeStorage.getItem(key);
      if (!payload) continue;

      // Write to IndexedDB, then remove from localStorage.
      await IDBStorage.putSave(key, payload);
      SafeStorage.removeItem(key);
      migratedCount++;
    }

    // Mark migration as complete so it doesn't re-run.
    SafeStorage.trySetItem(MIGRATION_FLAG_KEY, 'true');
    migrationDone = true;
    logger.info('Migrated saves from localStorage to IndexedDB', { count: migratedCount });
  } catch (error) {
    // If migration fails, we leave saves in localStorage. They'll still work
    // fine through the fallback path in loadGame/saveGame.
    logger.error('Failed to migrate saves to IndexedDB', { error });
  }
}

/**
 * Recovers an emergency save that was written synchronously to localStorage
 * during a beforeunload event (when IndexedDB couldn't complete in time).
 * Moves the emergency save into IndexedDB and removes it from localStorage.
 */
async function recoverEmergencySave(): Promise<void> {
  // Each tab recovers only its own unload record. The original shared backup
  // remains a legacy recovery source, never a peer session destination.
  for (const emergencyKey of [EMERGENCY_SAVE_KEY, sessionSaveKey('emergency')]) {
  try {
    const emergencyData = SafeStorage.getItem(emergencyKey);
    if (!emergencyData) continue;

    // The emergency save is a full StoredSavePayload JSON string.
    // Parse it just enough to get the slotId so we know where to put it.
    const parsed = safeJSONParse<{ slotId?: string; identity?: SaveIdentity }>(emergencyData);
    const slotId = parsed?.slotId || AUTO_SAVE_SLOT;
    if (emergencyKey !== EMERGENCY_SAVE_KEY && slotId !== sessionSaveKey('autosave')) {
      logger.warn('Kept emergency snapshot with mismatched session destination'); continue;
    }

    const ownEmergency = emergencyKey !== EMERGENCY_SAVE_KEY;
    const owner = currentPlaySession()!;
    if (ownEmergency && (!parsed?.identity || parsed.identity.sessionId !== owner.sessionId
      || parsed.identity.campaignId !== owner.campaignId
      || (parsed.identity.contextRevision ?? 0) !== (owner.contextRevision ?? 0))) {
      publishSaveNotice('Kept an emergency snapshot from an earlier selected moment. The current session was not changed.');
      continue;
    }

    // A beforeunload snapshot can be written just before an IndexedDB save
    // finishes. Keep the target when it is valid and at least as new; legacy
    // payloads without a comparable timestamp still follow normal recovery.
    const emergency = inspectSaveTimestamp(emergencyData);
    if (!emergency.valid) {
      // A damaged modern snapshot is evidence to preserve, not a candidate to
      // overwrite the current save with or silently discard during startup.
      logger.warn('Kept invalid emergency save for diagnosis', { slotId });
      continue;
    }

    // A retained legacy session may still be playing this original record.
    await withInactiveChronicle(slotId, async () => {
    const existingData = getIndexedDbAvailability() ? await IDBStorage.getSave(slotId) : SafeStorage.getItem(slotId);
    const existing = inspectSaveTimestamp(existingData);
    const existingIdentity = safeJSONParse<{ identity?: SaveIdentity }>(existingData ?? '')?.identity;
    if (ownEmergency && existing.valid && (!existingIdentity || existingIdentity.sessionId !== owner.sessionId
      || existingIdentity.campaignId !== owner.campaignId)) {
      publishSaveNotice('Emergency recovery found a differently owned target. Both original records were retained.'); return;
    }
    const existingRevision = existingIdentity?.contextRevision ?? 0;
    const wantedRevision = owner.contextRevision ?? 0;
    if (ownEmergency && existing.valid && existingRevision > wantedRevision) {
      publishSaveNotice('Kept recovery records from different selections without replacing either moment.'); return;
    }
    if ((!ownEmergency || existingRevision === wantedRevision) && existing.valid && existing.timestamp !== null && emergency.timestamp !== null && existing.timestamp >= emergency.timestamp) {
      if (ownEmergency) await selectRecoveredTarget(slotId, existing.timestamp);
      clearEmergencyIfCurrent(emergencyData, emergencyKey);
      logger.info('Kept newer or equally recent IndexedDB save over emergency snapshot', { slotId });
      return;
    }

    // Write to IndexedDB and clean up localStorage.
    if (getIndexedDbAvailability()) await IDBStorage.putSave(slotId, emergencyData);
    else SafeStorage.setItem(slotId, emergencyData);
    if (ownEmergency) await selectRecoveredTarget(slotId, emergency.timestamp);
    clearEmergencyIfCurrent(emergencyData, emergencyKey);
    logger.info('Recovered emergency save from localStorage', { slotId });
    });
  } catch (error) {
    logger.error('Failed to recover emergency save', { error });
    publishSaveNotice('Emergency recovery could not finish. The original emergency snapshot was retained.');
  }
  }
}

/** Recovery may produce a newer owned autosave while Continue still names a
 * checkpoint. Move only this session's pointer, never the global newest save or
 * a manual moment saved later in the same explicit load context. */
async function selectRecoveredTarget(slotId: string, timestamp: number | null): Promise<void> {
  const own = currentPlaySession()!;
  const selected = getSaveSlots().find(slot => slot.slotId === own.continueSlotId);
  if (!selected || selected.sessionId !== own.sessionId || selected.campaignId !== own.campaignId
    || (selected.contextRevision ?? -1) < (own.contextRevision ?? 0)
    || (timestamp !== null && timestamp >= selected.lastSaved)) {
    await rememberSavedChronicle(slotId, false, own);
  }
}

/** Checks the existing checksum convention without treating an explicitly
 * supplied zero or malformed value as the legacy absence of a checksum. */
function inspectSaveTimestamp(raw: string | null): { valid: boolean; timestamp: number | null } {
  if (!raw) return { valid: false, timestamp: null };
  const parsed = safeJSONParse<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { valid: false, timestamp: null };

  const hasState = Object.prototype.hasOwnProperty.call(parsed, 'state');
  const looksLikeEnvelope = hasState || 'slotId' in parsed || 'version' in parsed || 'checksum' in parsed;
  const candidate = hasState ? parsed.state : parsed;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { valid: false, timestamp: null };
  }
  // An envelope without its state is malformed. Bare legacy GameState objects
  // remain readable, including older saves without a comparison timestamp.
  if (looksLikeEnvelope && !hasState) return { valid: false, timestamp: null };

  if (Object.prototype.hasOwnProperty.call(parsed, 'checksum')) {
    const checksum = parsed.checksum;
    if (typeof checksum !== 'number' || !Number.isFinite(checksum) || simpleHash(JSON.stringify(candidate)) !== checksum) {
      return { valid: false, timestamp: null };
    }
  }

  const saveVersion = (candidate as Record<string, unknown>).saveVersion;
  if (saveVersion && saveVersion !== SAVE_GAME_VERSION) return { valid: false, timestamp: null };

  const timestamp = (candidate as Record<string, unknown>).saveTimestamp;
  return {
    valid: true,
    timestamp: typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : null,
  };
}

/** An awaited IndexedDB operation must not erase a newer synchronous snapshot. */
function clearEmergencyIfCurrent(recoveredBytes: string, key: string): void {
  if (SafeStorage.getItem(key) === recoveredBytes) {
    SafeStorage.removeItem(key);
  }
}

/**
 * Writes a save synchronously to localStorage for use during beforeunload.
 * This is a best-effort fallback when IndexedDB (which is async) can't
 * complete before the browser kills the page. On next load, the emergency
 * save is moved to IndexedDB via recoverEmergencySave().
 */
export function emergencySaveSync(gameState: GameState): void {
  // This normal unload backup takes the same synchronous physical snapshot
  // as autosave. Defeat still calls its explicit envelope writer directly.
  try {
    const captured=captureResidentPhysicalGameState(gameState);
    writeEmergencySnapshot(captured, {slotId: sessionSaveKey('autosave'), slotName: 'Auto-Save', isAutoSave: true});
  } catch(error) {
    logger.error('Emergency resident capture failed; previous backup kept', {error});
    publishSaveNotice(error instanceof Error ? error.message + ' Previous backup kept.' : 'Emergency capture failed. Previous backup kept.');
  }
}
