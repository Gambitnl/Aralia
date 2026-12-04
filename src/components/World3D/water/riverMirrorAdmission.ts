/**
 * Selects the environment drawn in river reflections. People stay out under
 * the existing environment-only policy; an outline's BackSide material does
 * not make it sky. The real sky identifies itself on both renderer paths.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 04:48:28
 * Dependents: components/World3D/World3DLighting.tsx, components/World3D/water/riverWorldSite.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { Object3D } from 'three';

export const RIVER_MIRROR_LAYER = 7;
export const RIVER_MIRROR_SKY_NAME = 'world3d:gradient-sky';
const ENVIRONMENT_NAMES = ['world3d:terrain', 'world3d:trees', 'world3d:site-building', 'world3d:walls', 'world3d:gates', 'world3d:far-shell', 'world3d:roads', 'world3d:decks', 'river-site-bed'];

export function joinsRiverMirror(object: Object3D): boolean {
  if ((object as Object3D & { isLight?: boolean }).isLight) return true;
  const name = object.name || object.parent?.name || '';
  if (name.endsWith(':shadow')) return false;
  return object.name === RIVER_MIRROR_SKY_NAME || ENVIRONMENT_NAMES.some(prefix => name.startsWith(prefix));
}

/** Reconcile, rather than only add, so a reused mesh cannot keep stale admission.
 * Other camera layers and physical actor visibility are left untouched. */
export function updateRiverMirrorLayer(object: Object3D): boolean {
  const admitted = joinsRiverMirror(object);
  if (admitted) object.layers.enable(RIVER_MIRROR_LAYER);
  else object.layers.disable(RIVER_MIRROR_LAYER);
  return admitted;
}
