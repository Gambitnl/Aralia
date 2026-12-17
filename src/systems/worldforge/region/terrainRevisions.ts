/** Shared by new-game state and the terrain readers without importing world generation into state. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 14/12/2026, 00:29:06
 * Dependents: state/appState.ts, state/initialState.ts, systems/worldforge/region/terrainSource.ts, utils/core/factories.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export const CURRENT_TERRAIN_REVISION = 5 as const;
// 1/2 use height-node foundations, 3/4 pair those same generators with
// cell-center masks. 5 preserves the river valley with height-node foundations.
export const TERRAIN_SOURCE_REVISIONS = [1, 2, 3, 4, CURRENT_TERRAIN_REVISION] as const;
export type TerrainSourceRevision = typeof TERRAIN_SOURCE_REVISIONS[number];
