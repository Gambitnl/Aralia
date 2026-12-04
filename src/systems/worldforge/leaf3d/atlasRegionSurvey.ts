// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 01:28:17
 * Dependents: components/Worldforge/AtlasDemo.tsx, systems/worldforge/leaf3d/atlasGroundRestore.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { FmgAtlasResult } from '../fmg/generateAtlas';

/**
 * Resolve an explicitly inspected town to its authored atlas location. Absence
 * keeps the original cell-center survey unchanged, including old saved addresses.
 * A stale or foreign town refuses rather than substituting another location.
 */
export function atlasRegionSurveyCenter(
  atlas: FmgAtlasResult,
  cellId: number,
  burgId?: number,
): readonly [number, number] | undefined {
  if (burgId === undefined) return undefined;
  const burg = atlas.pack.burgs?.[burgId];
  if (!Number.isSafeInteger(burgId) || burgId <= 0 ||
      atlas.pack.cells.burg?.[cellId] !== burgId || !burg || burg.removed ||
      burg.cell !== cellId || !Number.isFinite(burg.x) || !Number.isFinite(burg.y)) {
    throw new Error('This town no longer belongs to the selected atlas cell. Return to the world map and inspect it again.');
  }
  return [burg.x, burg.y];
}
