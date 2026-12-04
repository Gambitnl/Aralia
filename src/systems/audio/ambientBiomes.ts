/**
 * Select the approved ambient loop from the existing biome family.
 * New variants inherit their family's sound. Ocean uses the coast; underground
 * special biomes use the cave. Unknown terrain uses the quiet plains loop.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 20:59:44
 * Dependents: systems/audio/ambientBus.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { BIOMES } from '../../data/biomes';

export const AMBIENT_FAMILIES = [
  'forest', 'plains', 'wetland', 'jungle', 'coastal', 'desert',
  'mountain', 'tundra', 'volcanic', 'blight', 'cave',
] as const;
export type AmbientFamily = typeof AMBIENT_FAMILIES[number];

export function ambientFamilyForBiome(biomeId: string): AmbientFamily {
  if (biomeId === 'ocean') return 'coastal';
  if (biomeId === 'cave' || biomeId === 'dungeon') return 'cave';
  const family = BIOMES[biomeId]?.family;
  return AMBIENT_FAMILIES.find(candidate => candidate === family) ?? 'plains';
}

export function ambientLoopUrl(family: AmbientFamily, baseUrl: string): string {
  return `${baseUrl.replace(/\/?$/, '/')}assets/audio/ambient/${family}.ogg`;
}
