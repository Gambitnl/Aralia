/** Shared synchronous save envelope. The caller chooses the owned backup key. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 15:15:12
 * Dependents: services/combatDefeatService.ts, services/saveLoad/saveStorageInit.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GameState } from '../../types';
import { createSaveIdentity, currentPlaySession, publishSaveNotice, sessionSaveKey } from './playSession';
import { SafeStorage, logger, simpleHash } from '../../utils/core';
import { SAVE_GAME_VERSION } from './saveLoadConstants';
import type { StoredSavePayload } from './saveLoadConstants';
import { calculatePlaytimeSeconds, extractPreview } from './saveLoadHelpers';
import { getSaveSlots } from './saveSlotIndex';

export function writeEmergencySnapshot(gameState: GameState, target: {
  slotId: string;
  slotName: string;
  isAutoSave: boolean;
  /** Defeat uses its own slot, so a pending write cannot replace a recovery autosave. */
  backupKey?: string;
}): { succeeded: boolean; clearIfCurrent: () => void } {
  try {
    const state: GameState = {
      ...gameState,
      saveVersion: SAVE_GAME_VERSION,
      saveTimestamp: Date.now(),
      isLoading: false,
      isImageLoading: false,
      error: null,
      geminiGeneratedActions: null,
      isDevMenuVisible: false,
      isGeminiLogViewerVisible: false,
      characterSheetModal: { isOpen: false, character: null },
      notifications: [],
    };
    const previous = getSaveSlots().find(slot => slot.slotId === target.slotId);
    const payload: StoredSavePayload = {
      identity: createSaveIdentity(state),
      sourceChronicleId: currentPlaySession()?.sourceChronicleId,
      version: SAVE_GAME_VERSION,
      slotId: target.slotId,
      slotName: target.slotName,
      isAutoSave: target.isAutoSave,
      preview: extractPreview(state, calculatePlaytimeSeconds(previous)),
      state,
      checksum: simpleHash(JSON.stringify(state)),
    };
    const key = target.backupKey ?? sessionSaveKey('emergency');
    const serialized = JSON.stringify(payload);
    SafeStorage.setItem(key, serialized);
    return { succeeded: true, clearIfCurrent: () => {
      // Another save can replace this backup while IndexedDB is pending.
      // Clear only the exact bytes this call wrote, never a newer writer.
      if (SafeStorage.getItem(key) === serialized) SafeStorage.removeItem(key);
    } };
  } catch (error) {
    logger.error('Emergency save failed', { error });
    // Do not surface browser-specific exception text in persistent player notices.
    // The full exception remains in diagnostics, and write/cleanup semantics stay unchanged.
    const quotaExceeded = typeof DOMException !== 'undefined' && error instanceof DOMException
      && (error.name === 'QuotaExceededError' || error.code === 22);
    publishSaveNotice(quotaExceeded
      ? 'Browser storage is full. The emergency backup could not be updated. Previous recovery records are preserved.'
      : 'Emergency save failed. Previous recovery records are preserved.');
    return { succeeded: false, clearIfCurrent: () => {} };
  }
}
