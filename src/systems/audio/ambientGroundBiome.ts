/**
 * Read the biome under the actual rendered player foot, in ground meters.
 * This uses the same 1.524-meter samples as ground combat. Camera targets and
 * retained entry cells do not override the player's current surface biome.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 21:10:38
 * Dependents: components/World3D/WorldAmbientAudio.tsx
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

interface AmbientGround {
  cols: number;
  rows: number;
  biomeIds: readonly string[];
}

export function ambientBiomeAtFoot(ground: AmbientGround | null, foot: { x: number; z: number } | null): string | null {
  if (!ground || !foot || !Number.isFinite(foot.x) || !Number.isFinite(foot.z)
    || ground.cols < 1 || ground.rows < 1) return null;
  const col = Math.max(0, Math.min(ground.cols - 1, Math.round(foot.x / 1.524)));
  const row = Math.max(0, Math.min(ground.rows - 1, Math.round(foot.z / 1.524)));
  return ground.biomeIds[row * ground.cols + col] || null;
}
