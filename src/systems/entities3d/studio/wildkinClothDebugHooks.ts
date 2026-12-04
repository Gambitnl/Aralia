/**
 * @file wildkinClothDebugHooks.ts — Tracked deterministic start-line and readout
 * hooks for Wildkin M5 cloth verification (`GG-687`).
 *
 * ============================================================================
 * FILE HEADER
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Provides the deterministic pause, cloth-reset, readout, cape-info, and wind
 *   debug hook implementations consumed by `window.__engine6Studio` in Entity
 *   Forge (`CharacterEngine6Studio.tsx`).
 *
 * WHY IT EXISTS:
 *   `src/components/DesignPreview/steps/CharacterEngine6Studio.tsx` is locally
 *   gitignored (`.gitignore`), which meant `scripts/verification/wildkinClothClearance.mjs`
 *   could lose its synchronous `setPaused` + `resetWildkinCloth` start-line hooks
 *   in a fresh clone (`GG-687`). Keeping the hook logic in this tracked module
 *   under `src/systems/entities3d/studio/` guarantees every checkout shares the
 *   exact same deterministic start-line contract and unit-test coverage.
 * ============================================================================
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 30/11/2026, 01:09:17
 * Dependents: components/DesignPreview/steps/CharacterEngine6Studio.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  isWildkinCharacterHandle,
  type ProceduralCharacterHandle,
  type WildkinClothCapeInfo,
  type WildkinClothCapeReadout,
} from '../character';
import {
  clothWind,
  setClothWind,
  type ClothWind,
} from '../three/cloth/clothSystem';

export interface WildkinClothDebugHookDeps {
  /** Returns the currently mounted studio character handles. */
  getHandles: () => readonly ProceduralCharacterHandle[];
  /** Mutable ref read directly by the studio's animation loop. */
  pausedRef: { current: boolean };
  /** React state setter kept in sync with `pausedRef`. */
  setPausedState: (paused: boolean) => void;
  /** Optional callback to sync React wind-control sliders after `setWildkinWind`. */
  onWindConfig?: (cfg: ClothWind | null) => void;
}

export interface WildkinClothDebugHooks {
  /** Writes `pausedRef.current` synchronously BEFORE React flushes state so the
   * animation loop cannot tick an extra frame past an anchored start line. */
  setPaused: (paused: boolean) => void;
  /** Cape build metadata, collider coverage, and shell status for the active Wildkin figure. */
  getWildkinClothCapeInfo: () => WildkinClothCapeInfo | null;
  /** Live GPU clearance, pin drift, and hem position readouts for all active Wildkin figures. */
  getWildkinClothReadout: () => WildkinClothCapeReadout[];
  /** Patch the active cloth wind configuration (null = still air) and return what is in force. */
  setWildkinWind: (next: Partial<ClothWind> | null) => ClothWind | null;
  /** Read back the active cloth wind configuration. */
  getClothWind: () => ClothWind | null;
  /** Force a full cut + collider rebuild on every mounted Wildkin figure; returns count rebuilt. */
  resetWildkinCloth: () => number;
}

/**
 * Create the deterministic Wildkin cloth debug hook suite shared by Entity Forge
 * and automated Playwright verification (`scripts/verification/wildkinClothClearance.mjs`).
 */
export function createWildkinClothDebugHooks(deps: WildkinClothDebugHookDeps): WildkinClothDebugHooks {
  return {
    setPaused: (paused: boolean) => {
      // Write the animation-loop ref FIRST so a caller anchoring `t = 0` never
      // loses a frame while React schedules the state commit.
      deps.pausedRef.current = paused;
      deps.setPausedState(paused);
    },

    getWildkinClothCapeInfo: () => {
      const h = deps.getHandles().find(isWildkinCharacterHandle);
      return h ? h.getClothCapeInfo() : null;
    },

    getWildkinClothReadout: () =>
      deps
        .getHandles()
        .filter(isWildkinCharacterHandle)
        .map((h) => h.getClothCapeReadout())
        .filter((r): r is WildkinClothCapeReadout => Boolean(r)),

    setWildkinWind: (next: Partial<ClothWind> | null) => {
      const cfg = setClothWind(next);
      deps.onWindConfig?.(cfg);
      return cfg;
    },

    getClothWind: () => clothWind(),

    resetWildkinCloth: () => {
      let rebuilt = 0;
      for (const h of deps.getHandles().filter(isWildkinCharacterHandle)) {
        if (h.resetClothCape()) rebuilt += 1;
      }
      return rebuilt;
    },
  };
}
