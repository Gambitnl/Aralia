/** Defines the Local footprint preview and new-inspection admission together.
 * Old saved windows still use their original generation/restoration recipe.
 * Refused inspection never clamps coordinates, moves the party or selects a
 * different cell. A valid window can show neighboring context around its center. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 02:09:51
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/LocalMapView.tsx, components/Worldforge/RegionMapView.tsx, components/Worldforge/SurveyBoundary.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {LOCAL_SIZE_FT, type BoundsFt} from '../units';
import {pointInPolygon} from '../submap/submapEngine';

export type SurveyBoundaryPoints = ReadonlyArray<readonly [number, number]>;
export function localSurveyWindow(x: number, y: number): BoundsFt {
  return {x: x - LOCAL_SIZE_FT / 2, y: y - LOCAL_SIZE_FT / 2, width: LOCAL_SIZE_FT, height: LOCAL_SIZE_FT};
}

export function localSurveyRefusal(parent: BoundsFt, x: number, y: number, cellBoundary?: SurveyBoundaryPoints): string | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'Choose a point inside this survey.';
  const child = localSurveyWindow(x, y);
  if (child.x < parent.x || child.y < parent.y || child.x + child.width > parent.x + parent.width || child.y + child.height > parent.y + parent.height) {
    return 'The 3,000 ft area extends beyond this Region survey. Choose a point farther inside; your position is unchanged.';
  }
  if (cellBoundary && !pointInPolygon([x, y], cellBoundary.map(p => [p[0], p[1]]))) {
    return 'This point belongs to another world cell. Return to World and inspect that cell; your position is unchanged.';
  }
  return null;
}
