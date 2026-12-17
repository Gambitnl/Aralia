// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 16:20:45
 * Dependents: hooks/app/useAppPreferences.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { isGenuinePlayInput } from '../services/saveLoad/playActivity';
import { useEffect, useMemo, useRef } from 'react';
import type { GameState } from '../types';
import { clearRollingAutosaveNotice, ensurePlaySession, publishSaveNotice, recordGenuinePlay } from '../services/saveLoad/playSession';
import { GamePhase } from '../types';
import * as SaveLoadService from '../services/saveLoadService';
import {isExplicitManualSavePending} from '../services/saveLoad/manualSavePriority';

/**
 * This hook protects an active adventure from refreshes, crashes, and accidental
 * closure. It writes a regularly refreshed auto-save, preserves the last safe
 * exploration state before combat, and now creates slower checkpoint tiers that
 * let a player recover from mistakes discovered after the rapid auto-save changed.
 *
 * App.tsx supplies the live GameState. The save service owns serialization,
 * storage selection, slot metadata, and migration behavior.
 *
 * agora-f821.63: this hook deliberately does NOT dispatch the dice counter that
 * `saveGame` returns back into state, unlike the manual save paths. Every
 * autosave therefore writes the same counter for the whole session, so an
 * autosave slot reloaded twice replays the same dice — which is exactly the
 * property the save-scum setting is protecting. The rolling timer reads the
 * latest state ref, so the one-second clock updates do not reset its cadence.
 */

const AUTO_SAVE_THROTTLE_MS = 10_000;

// Combat runtime is hook-local and never serialized, so autosaving mid-combat
// would silently resume the player on the exploration surface. Exploration
// phases are eligible for the rolling autosave; combat is handled by a one-shot
// pre-combat checkpoint (see useAutoSave) instead.
const isGameplayPhase = (phase: GamePhase) =>
  phase === GamePhase.PLAYING;

// Before the player leaves the opening situation gate (skip or AI resolution),
// the 3D town hasn't placed their footing yet; autosaving there creates a
// snapshot that later fails town-admission safety checks on Load.
const isOpeningGateBlocking = (state: GameState) =>
  state.gameEntry?.status === 'generating' ||
  state.gameEntry?.status === 'model-unavailable';

const isCombatPhase = (phase: GamePhase) =>
  phase === GamePhase.COMBAT ||
  phase === GamePhase.BATTLE_MAP_DEMO;

/**
 * Defers periodic snapshot work to a browser idle callback (falling back to a macrotask)
 * so autosave serialization doesn't spike active 3D gameplay frames.
 */
function scheduleIdleWork(pendingCancels: Set<() => void>, fn: () => void): void {
  let cancel = () => {};
  const run = () => {
    pendingCancels.delete(cancel);
    fn();
  };
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(run, { timeout: 1000 });
    cancel = () => window.cancelIdleCallback(handle);
    pendingCancels.add(cancel);
    return;
  }
  // Environments without requestIdleCallback (e.g. jsdom unit tests) run immediately on tick.
  fn();
}

/**
 * Auto-saves the running game to the autosave slot (IndexedDB when available).
 *
 * Design intent:
 * - This is for "refresh safety" and crash resilience.
 * - It should not spam notifications.
 * - It writes immediately, then on a stable ten-second cadence while eligible.
 */
export function useAutoSave(gameState: GameState, enabledOverride?: boolean) {
  // Activity requires trusted input in visible gameplay. Menu browsing, loading,
  // saving and background clock ticks cannot refresh a Chronicle's play date.
  useEffect(() => {
    const report = (error: unknown) => publishSaveNotice(error instanceof Error ? error.message : 'Save session metadata could not be stored.');
    void ensurePlaySession().catch(report);
    const activity = (event: Event) => {
      if (!isGenuinePlayInput(event as KeyboardEvent) || document.visibilityState !== 'visible' || gameState.isLoading
        || (gameState.phase !== GamePhase.PLAYING && gameState.phase !== GamePhase.COMBAT) || !gameState.party?.length) return;
      void recordGenuinePlay().catch(report);
    };
    document.addEventListener('pointerdown', activity, true);
    document.addEventListener('click', activity, true);
    document.addEventListener('keydown', activity, true);
    return () => {
      document.removeEventListener('pointerdown', activity, true);
      document.removeEventListener('click', activity, true);
      document.removeEventListener('keydown', activity, true);
    };
  }, [gameState.phase, gameState.isLoading, gameState.party]);
  const enabled = enabledOverride ?? (gameState.autoSaveEnabled ?? true);
  const eligible = useMemo(() => {
    if (!enabled) return false;
    if (!isGameplayPhase(gameState.phase)) return false;
    if (gameState.isLoading) return false;
    if (isOpeningGateBlocking(gameState)) return false;
    if (!gameState.party || gameState.party.length === 0) return false;
    return true;
  }, [enabled, gameState.gameEntry?.status, gameState.isLoading, gameState.party, gameState.phase]);

  const latestStateRef = useRef(gameState);
  latestStateRef.current = gameState;

  const timerRef = useRef<number | null>(null);
  const initialSaveTimerRef = useRef<number | null>(null);
  const isSavingRef = useRef(false);
  const activeSaveRef = useRef<Promise<unknown> | null>(null);
  const checkpointSavingRef = useRef<Set<string>>(new Set());
  const prevPhaseRef = useRef<GamePhase>(gameState.phase);

  const saveNow = async () => {
    if (isSavingRef.current) return;
    const state = latestStateRef.current;
    const isEnabled = state.autoSaveEnabled ?? true;
    if (!isEnabled || !isGameplayPhase(state.phase) || state.isLoading || isOpeningGateBlocking(state)) return;
    if (!state.party || state.party.length === 0) return;

    isSavingRef.current = true;
    const pendingSave = SaveLoadService.saveGame(
      state,
      SaveLoadService.AUTO_SAVE_SLOT_KEY,
      undefined,
      { displayName: 'Auto-Save', isAutoSave: true, captureLiveResidents: true },
    );
    activeSaveRef.current = pendingSave;
    try {
      const result = await pendingSave;
      if (!result.success) publishSaveNotice(result.message ?? 'The automatic save failed. Previous records are preserved.', 'rolling-autosave');
      else clearRollingAutosaveNotice();
    } finally {
      isSavingRef.current = false;
      if (activeSaveRef.current === pendingSave) activeSaveRef.current = null;
    }
  };

  // One-shot pre-combat checkpoint: when the player crosses from an exploration
  // phase into combat, snapshot the transition GameState to the autosave
  // slot. Combat itself never autosaves, so this checkpoint becomes the resume
  // point if the player refreshes or closes mid-fight. The loader heals the
  // checkpoint's phase back to PLAYING.
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = gameState.phase;

    if (!enabled) return;
    if (isCombatPhase(gameState.phase) && isGameplayPhase(prevPhase)) {
      const state = latestStateRef.current;
      if (!state.party || state.party.length === 0) return;
      void (async () => {
        // A periodic rolling write may already be serializing the prior state.
        // Let it finish, then write this transition snapshot so combat entry
        // cannot silently lose its dedicated recovery point.
        const inFlight = activeSaveRef.current;
        if (inFlight) {
          try {
            await inFlight;
          } catch {
            // The transition checkpoint is still useful if the rolling write failed.
          }
        }
        if (isSavingRef.current) return;
        isSavingRef.current = true;
        const checkpointSave = SaveLoadService.saveGame(
          state,
          SaveLoadService.AUTO_SAVE_SLOT_KEY,
          undefined,
          { displayName: 'Pre-Combat Checkpoint', isAutoSave: true, captureLiveResidents: true },
        );
        activeSaveRef.current = checkpointSave;
        try {
          const result = await checkpointSave;
          if (!result.success) publishSaveNotice(result.message ?? 'The pre-combat checkpoint failed.');
        } finally {
          isSavingRef.current = false;
          if (activeSaveRef.current === checkpointSave) activeSaveRef.current = null;
        }
      })();
    }
  }, [enabled, gameState.phase]);

  useEffect(() => {
    if (!eligible) return undefined;

    // Keep one rolling cadence for the whole eligible session. The game clock
    // replaces GameState every second, so tying timer setup to that object did
    // needless timer churn even though the save itself is throttled. Reads from
    // latestStateRef keep each checkpoint current without restarting the clock.
    // Preserve the old zero-delay first save so an eligibility change before
    // the next task turn can cancel it (for example, leaving play immediately).
    // Schedule periodic autosaves during browser idle windows so snapshot serialization
    // doesn't spike active 3D gameplay frames.
    const pendingIdleCancels = new Set<() => void>();

    initialSaveTimerRef.current = window.setTimeout(() => {
      void saveNow();
    }, 0);
    timerRef.current = window.setInterval(() => {
      // The manual action can already be awaiting storage before its loading
      // state commits. Only this disposable periodic tick may stand aside:
      // first, visibility and beforeunload captures still use saveNow directly.
      scheduleIdleWork(pendingIdleCancels, () => {
        if (!isExplicitManualSavePending()) void saveNow();
      });
    }, AUTO_SAVE_THROTTLE_MS);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (initialSaveTimerRef.current) clearTimeout(initialSaveTimerRef.current);
      pendingIdleCancels.forEach((cancel) => cancel());
      pendingIdleCancels.clear();
      timerRef.current = null;
      initialSaveTimerRef.current = null;
    };
  }, [eligible]);

  // ========================================================================
  // Recovery Checkpoint Tiers
  // ========================================================================
  // The rapid auto-save protects the latest moment, but it cannot recover an
  // earlier healthy state after several bad actions. Each tier periodically
  // snapshots the same current adventure into its own durable slot. Timers run
  // only while normal exploration is eligible, so menus, loading, and combat do
  // not create misleading recovery points.
  // ========================================================================
  useEffect(() => {
    if (!eligible) return undefined;

    const pendingIdleCancels = new Set<() => void>();

    const timers = SaveLoadService.CHECKPOINT_TIERS.map((tier) =>
      window.setInterval(() => {
        scheduleIdleWork(pendingIdleCancels, () => {
          const state = latestStateRef.current;
          if (!isGameplayPhase(state.phase) || state.isLoading || isOpeningGateBlocking(state) || !state.party?.length) return;

          // A slow storage write must not let the same tier overlap itself. Other
          // tiers remain independent because several recovery horizons can become
          // due at the same moment.
          if (checkpointSavingRef.current.has(tier.id)) return;
          checkpointSavingRef.current.add(tier.id);

          void SaveLoadService.saveGame(
            state,
            tier.slotKey,
            undefined,
            { displayName: tier.displayLabel, captureLiveResidents: true },
          ).then(result => {
            if (!result.success) publishSaveNotice(result.message ?? 'The recovery checkpoint failed.');
          }).finally(() => {
            checkpointSavingRef.current.delete(tier.id);
          });
        });
      }, tier.intervalSeconds * 1000),
    );

    return () => {
      timers.forEach((timer) => window.clearInterval(timer));
      pendingIdleCancels.forEach((cancel) => cancel());
      pendingIdleCancels.clear();
      checkpointSavingRef.current.clear();
    };
  }, [eligible]);

  useEffect(() => {
    if (!eligible) return undefined;

    const handleVisibility = () => {
      // Flush an autosave when the tab is backgrounded.
      if (document.visibilityState === 'hidden') {
        void saveNow();
      }
    };

    const handleBeforeUnload = () => {
      // Write a synchronous emergency save to localStorage as a safety net.
      // IndexedDB is async and may not complete before the browser kills
      // the page. The emergency save is recovered into IDB on next startup
      // via recoverEmergencySave() in saveLoadService.
      SaveLoadService.emergencySaveSync(latestStateRef.current);
      // Also attempt the normal async save — it may complete in time.
      void saveNow();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [eligible]);
}
