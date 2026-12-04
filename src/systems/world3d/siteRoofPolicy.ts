/** New excavated sites have a rock cover and production interior parts, not a
 * surface-house roof. Absent policy preserves every legacy roof path. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 01:12:16
 * Dependents: components/World3D/World3DScene.tsx, systems/world3d/types.ts, systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { SitePart } from '../worldforge/bridge/interiorParts';

export type SiteRoofPolicy = 'excavated-parts-only-v1';

/** Invalid explicit data must not silently hide structure or invent a roof. */
export function siteHasSurfaceRoof(site: { roofPolicy?: SiteRoofPolicy; parts?: readonly SitePart[]; solvedRoof?: unknown }): boolean {
  if (site.roofPolicy === undefined) return true;
  if (site.roofPolicy !== 'excavated-parts-only-v1' || !site.parts?.length || site.solvedRoof) {
    throw new Error('Invalid excavated parts-only roof policy');
  }
  return false;
}
