/**
 * ============================================================================
 * PROCTHREETREE SPECIES & BIOME DIVERSITY CATALOG
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * This file decides WHICH ProcThreeTree botanical species appear in each biome
 * and vegetation layer of the 3D world (trees, shrubs/bushes, ferns, wildflowers,
 * saplings, and forest-floor props like mushrooms, moss, and fallen logs).
 *
 * WHY IT EXISTS:
 * Previously, every tree in a biome was grown from a single procedural recipe,
 * every bush was a flat-shaded sphere, and the understory only had three generic
 * geometric shapes. By mapping each biome and vegetation channel onto distinct,
 * botanically named ProcThreeTree presets, forests, savannas, wetlands, deserts,
 * and taigas gain unmistakable silhouette, bark, leaf, and flower diversity.
 *
 * HOW IT CONNECTS:
 * - Called by: procThreeTreeAssetSource.ts, VegetationTreeField.tsx,
 *   VegetationBushField.tsx, UnderstoryField.tsx, and SideBySideTrees.tsx.
 * - Shares biome keys and treeless-biome error rules with: treeEnvironment.ts.
 * ============================================================================
 */

import { GROWN_VARIANTS_PER_BIOME } from './grownTreeVariants';
import type { UnderstorySpecies } from './understoryMeshSource';

// ============================================================================
// TYPES & CONFIGURATION CONTRACTS
// ============================================================================
// Every plant slot carries the exact ProcThreeTree preset name, a deterministic
// seed offset, an optional growth habit (e.g. 'sapling'), and a level-of-detail
// reduction factor so World3D stays fast when rendering thousands of instances.
// ============================================================================

export type ProcHabit = 'natural' | 'sapling';

export type ProcAssetCategory =
  | 'tree'
  | 'shrub'
  | 'fern'
  | 'wildflower'
  | 'forestFloor';

export interface ProcSpeciesSpec {
  /** Exact preset name recognized by vendor/proc-three-tree/src/rules.js. */
  species: string;
  /** Growth habit; saplings share tree species DNA at a younger scale. */
  habit?: ProcHabit;
  /** Deterministic seed passed into ProcThreeTree rules(). */
  seed: number;
  /**
   * Level-of-detail factor passed to createMeshLOD (0 < factor <= 1).
   * Trees and shrubs use 0.015-0.025 to stay around 3k-8k triangles per asset;
   * card plants (ferns/wildflowers) are already 6 triangles so they stay at 1.
   */
  lodFactor: number;
  /**
   * Optional override or clamp for world-space height in metres.
   * When omitted, the asset's own measured botanical height is used.
   */
  minHeightM?: number;
  maxHeightM?: number;
  /** Extra multiplier applied on top of measured height (e.g. to make tiny mushrooms legible). */
  heightScale?: number;
  /** Display category used by Design Preview. */
  category: ProcAssetCategory;
  /** Short plain-English note for Design Preview tooltips/labels. */
  note?: string;
}

// ============================================================================
// CANONICAL BIOME ALIASES
// ============================================================================
// Mirrors treeEnvironment.ts so ground-mode aliases ('forest', 'jungle', etc.)
// resolve to the same species palettes as full FMG world-atlas biome names.
// ============================================================================

const GROUND_BIOME_ALIAS: Readonly<Record<string, string>> = {
  desert: 'Hot desert',
  plains: 'Grassland',
  grassland: 'Grassland',
  forest: 'Temperate deciduous forest',
  forest_floor: 'Temperate deciduous forest',
  jungle: 'Tropical rainforest',
  tundra: 'Tundra',
  wetland: 'Wetland',
  swamp: 'Wetland',
};

// ============================================================================
// TREE SPECIES BY BIOME (4 DISTINCT SPECIES PER BIOME)
// ============================================================================
// Each biome holds exactly GROWN_VARIANTS_PER_BIOME (4) slots so the existing
// (biome, variant) batching and position-hash distribution work without changing
// chunk scatter formats.
// ============================================================================

export const PROC_BIOME_TREES: Readonly<Record<string, readonly ProcSpeciesSpec[]>> = {
  'Temperate deciduous forest': [
    { species: 'English Oak', seed: 101, lodFactor: 0.02, category: 'tree', note: 'Broad spreading oak' },
    { species: 'Silver Birch', seed: 202, lodFactor: 0.02, category: 'tree', note: 'Slender white-barked birch' },
    { species: 'Red Maple', seed: 303, lodFactor: 0.02, category: 'tree', note: 'Crimson-amber maple' },
    { species: 'Golden Ash', seed: 404, lodFactor: 0.02, category: 'tree', note: 'Tall yellow-gold ash' },
  ],
  Taiga: [
    { species: 'Blue Spruce', seed: 111, lodFactor: 0.02, category: 'tree', note: 'Silvery conical spruce' },
    { species: 'Scots Pine', seed: 212, lodFactor: 0.02, category: 'tree', note: 'Warm-barked boreal pine' },
    { species: 'European Silver Fir', seed: 313, lodFactor: 0.02, category: 'tree', note: 'Dense tiered fir' },
    { species: 'Silver Birch', seed: 414, lodFactor: 0.02, category: 'tree', note: 'Cold-hardy pioneer birch' },
  ],
  'Tropical rainforest': [
    { species: 'Coconut Palm', seed: 121, lodFactor: 0.03, category: 'tree', note: 'Arching feathered palm' },
    { species: 'Jacaranda', seed: 222, lodFactor: 0.02, category: 'tree', note: 'Violet-blossoming canopy tree' },
    { species: 'River Red Gum', seed: 323, lodFactor: 0.02, category: 'tree', note: 'Pale-limbed spreading evergreen' },
    { species: 'Bunya Pine', seed: 424, lodFactor: 0.02, category: 'tree', note: 'Tall ancient dome conifer' },
  ],
  'Tropical seasonal forest': [
    { species: 'Jacaranda', seed: 131, lodFactor: 0.02, category: 'tree', note: 'Flowering seasonal crown' },
    { species: 'Flat-top Acacia', seed: 232, lodFactor: 0.02, category: 'tree', note: 'Wide umbrella thorn' },
    { species: 'River Red Gum', seed: 333, lodFactor: 0.02, category: 'tree', note: 'Spreading dry-season tree' },
    { species: 'Coconut Palm', seed: 434, lodFactor: 0.03, category: 'tree', note: 'Tall palm accent' },
  ],
  'Temperate rainforest': [
    { species: 'Giant Sequoia', seed: 141, lodFactor: 0.015, category: 'tree', note: 'Monumental redwood' },
    { species: 'Sitka Spruce', seed: 242, lodFactor: 0.02, category: 'tree', note: 'Towering coastal spruce' },
    { species: 'Western Redcedar', seed: 343, lodFactor: 0.02, category: 'tree', note: 'Draped cedar sprays' },
    { species: 'Japanese Maple', seed: 444, lodFactor: 0.02, category: 'tree', note: 'Tiered crimson understory tree' },
  ],
  Savanna: [
    { species: 'Flat-top Acacia', seed: 151, lodFactor: 0.02, category: 'tree', note: 'Iconic savanna umbrella' },
    { species: 'Australian Boab', seed: 252, lodFactor: 0.02, category: 'tree', note: 'Bottle-trunked savanna tree' },
    { species: 'River Red Gum', seed: 353, lodFactor: 0.02, category: 'tree', note: 'Open woodland eucalyptus' },
    { species: 'Mulga', seed: 454, lodFactor: 0.02, category: 'tree', note: 'Silvery arid acacia' },
  ],
  'Hot desert': [
    { species: 'Flat-top Acacia', seed: 161, lodFactor: 0.02, category: 'tree', note: 'Sparse desert umbrella' },
    { species: 'Mulga', seed: 262, lodFactor: 0.02, category: 'tree', note: 'Dryland shrub-tree' },
    { species: 'Desert Oak', seed: 363, lodFactor: 0.02, category: 'tree', note: 'Pendulous arid conifer-like tree' },
    { species: 'Ghost Gum', seed: 464, lodFactor: 0.02, category: 'tree', note: 'Chalk-white desert gum' },
  ],
  'Cold desert': [
    { species: 'Scots Pine', seed: 171, lodFactor: 0.02, category: 'tree', note: 'Hardy high-steppe pine' },
    { species: 'Atlas Cedar', seed: 272, lodFactor: 0.02, category: 'tree', note: 'Layered mountain cedar' },
    { species: 'Gray Pine', seed: 373, lodFactor: 0.02, category: 'tree', note: 'Sparse foothill pine' },
    { species: 'Silver Birch', seed: 474, lodFactor: 0.02, category: 'tree', note: 'Slender cold-steppe birch' },
  ],
  Grassland: [
    { species: 'English Oak', seed: 181, lodFactor: 0.02, category: 'tree', note: 'Solitary pasture oak' },
    { species: 'Lombardy', seed: 282, lodFactor: 0.02, category: 'tree', note: 'Tall columnar poplar' },
    { species: 'Cherry Bloom', seed: 383, lodFactor: 0.02, category: 'tree', note: 'Pink spring blossom tree' },
    { species: 'Golden Ash', seed: 484, lodFactor: 0.02, category: 'tree', note: 'Bright meadow ash' },
  ],
  Tundra: [
    { species: 'Silver Birch', seed: 191, lodFactor: 0.02, category: 'tree', note: 'Subarctic birch' },
    { species: 'Scots Pine', seed: 292, lodFactor: 0.02, category: 'tree', note: 'Stunted treeline pine' },
    { species: 'Blue Spruce', seed: 393, lodFactor: 0.02, category: 'tree', note: 'Frosted spruce' },
    { species: 'European Aspen', seed: 494, lodFactor: 0.02, category: 'tree', note: 'Quaking cold-country aspen' },
  ],
  Wetland: [
    { species: 'Weeping Willow', seed: 195, lodFactor: 0.02, category: 'tree', note: 'Draped streamside willow' },
    { species: 'Red Maple', seed: 296, lodFactor: 0.02, category: 'tree', note: 'Swamp red maple' },
    { species: 'Golden Ash', seed: 397, lodFactor: 0.02, category: 'tree', note: 'Riparian ash' },
    { species: 'Eastern Cottonwood', seed: 498, lodFactor: 0.02, category: 'tree', note: 'Tall riverside cottonwood' },
  ],
};

// Verify at module load that every biome carries the exact expected variant slot count.
for (const [biome, specs] of Object.entries(PROC_BIOME_TREES)) {
  if (specs.length !== GROWN_VARIANTS_PER_BIOME) {
    throw new Error(
      `procThreeTreeCatalog: biome "${biome}" has ${specs.length} specs, expected ${GROWN_VARIANTS_PER_BIOME}`,
    );
  }
}

/**
 * Resolves a biome name (atlas or ground alias) into its canonical ProcThreeTree biome key.
 * Returns null for treeless biomes like 'Marine' or 'Glacier'.
 */
export function resolveCanonicalProcBiome(biome: string): string | null {
  if (Object.hasOwn(PROC_BIOME_TREES, biome)) return biome;
  const aliased = GROUND_BIOME_ALIAS[biome];
  if (aliased && Object.hasOwn(PROC_BIOME_TREES, aliased)) return aliased;
  return null;
}

/**
 * Looks up the ProcThreeTree tree species for a given biome and variant slot.
 * Throws loudly on treeless/unknown biomes to match treeEnvironment.ts safety rules.
 */
export function resolveProcTreeSpec(biome: string, variant: number): ProcSpeciesSpec {
  const canonical = resolveCanonicalProcBiome(biome);
  if (!canonical) {
    throw new Error(
      `procThreeTreeCatalog: no tree species mapped for biome "${biome}". `
      + `Marine, Glacier and other treeless surfaces are excluded on purpose.`,
    );
  }
  const list = PROC_BIOME_TREES[canonical];
  const idx = ((variant % list.length) + list.length) % list.length;
  return list[idx];
}

// ============================================================================
// SHRUB / BUSH DIVERSITY CATALOG
// ============================================================================
// Replaces the legacy flat-shaded sphere bushes with real branching, flowering,
// and textured shrubs matched to biome or chunk scatter color.
// ============================================================================

export const PROC_BUSH_SPECIES: Record<string, ProcSpeciesSpec> = {
  'Common Hazel': {
    species: 'Common Hazel',
    seed: 501,
    lodFactor: 0.006,
    minHeightM: 1.4,
    maxHeightM: 2.6,
    category: 'shrub',
    note: 'Broad multi-stemmed woodland coppice',
  },
  'Common Box': {
    species: 'Common Box',
    seed: 502,
    lodFactor: 0.006,
    minHeightM: 1.1,
    maxHeightM: 1.9,
    category: 'shrub',
    note: 'Dense rounded evergreen',
  },
  'Satsuki Azalea': {
    species: 'Satsuki Azalea',
    seed: 503,
    lodFactor: 0.006,
    minHeightM: 1.0,
    maxHeightM: 1.8,
    category: 'shrub',
    note: 'Pink-flowering woodland mound',
  },
  'Common Heather': {
    species: 'Common Heather',
    seed: 504,
    lodFactor: 0.006,
    minHeightM: 0.85,
    maxHeightM: 1.35,
    category: 'shrub',
    note: 'Low purple moorland shrub',
  },
  'Big Sagebrush': {
    species: 'Big Sagebrush',
    seed: 505,
    lodFactor: 0.006,
    minHeightM: 1.1,
    maxHeightM: 2.0,
    category: 'shrub',
    note: 'Silver-gray arid scrub',
  },
  'Creosote Bush': {
    species: 'Creosote Bush',
    seed: 506,
    lodFactor: 0.006,
    minHeightM: 1.0,
    maxHeightM: 1.8,
    category: 'shrub',
    note: 'Yellow-blooming desert scrub',
  },
  Brittlebush: {
    species: 'Brittlebush',
    seed: 507,
    lodFactor: 0.006,
    minHeightM: 1.0,
    maxHeightM: 1.7,
    category: 'shrub',
    note: 'Silvery desert mound with yellow blooms',
  },
  'Dwarf Birch': {
    species: 'Dwarf Birch',
    seed: 508,
    lodFactor: 0.006,
    minHeightM: 0.85,
    maxHeightM: 1.4,
    category: 'shrub',
    note: 'Low spreading tundra shrub',
  },
  'Labrador Tea': {
    species: 'Labrador Tea',
    seed: 509,
    lodFactor: 0.006,
    minHeightM: 0.9,
    maxHeightM: 1.5,
    category: 'shrub',
    note: 'White-flowered bog shrub',
  },
  Buttonbush: {
    species: 'Buttonbush',
    seed: 510,
    lodFactor: 0.006,
    minHeightM: 1.3,
    maxHeightM: 2.3,
    category: 'shrub',
    note: 'Riparian flowering shrub',
  },
  'Jungle Geranium': {
    species: 'Jungle Geranium',
    seed: 511,
    lodFactor: 0.006,
    minHeightM: 1.1,
    maxHeightM: 1.9,
    category: 'shrub',
    note: 'Red-clustered tropical shrub',
  },
  'Sage-leaved Rockrose': {
    species: 'Sage-leaved Rockrose',
    seed: 512,
    lodFactor: 0.006,
    minHeightM: 0.95,
    maxHeightM: 1.5,
    category: 'shrub',
    note: 'White-flowered dry scrub',
  },
};

const BIOME_BUSH_POOLS: Readonly<Record<string, readonly string[]>> = {
  'Temperate deciduous forest': ['Common Hazel', 'Common Box', 'Satsuki Azalea'],
  'Temperate rainforest': ['Common Hazel', 'Satsuki Azalea', 'Common Box'],
  Taiga: ['Common Heather', 'Labrador Tea', 'Dwarf Birch'],
  Tundra: ['Dwarf Birch', 'Common Heather', 'Labrador Tea'],
  'Hot desert': ['Creosote Bush', 'Brittlebush', 'Big Sagebrush'],
  'Cold desert': ['Big Sagebrush', 'Sage-leaved Rockrose', 'Common Heather'],
  Savanna: ['Big Sagebrush', 'Sage-leaved Rockrose', 'Creosote Bush'],
  Grassland: ['Common Heather', 'Sage-leaved Rockrose', 'Common Box'],
  'Tropical rainforest': ['Jungle Geranium', 'Buttonbush', 'Satsuki Azalea'],
  'Tropical seasonal forest': ['Jungle Geranium', 'Sage-leaved Rockrose', 'Buttonbush'],
  Wetland: ['Buttonbush', 'Labrador Tea', 'Satsuki Azalea'],
};

/**
 * Picks a diverse shrub species for an individual bush instance using its biome
 * (when provided) or falling back to its scatter tint color and position hash.
 */
export function resolveProcBushSpec(
  biome: string | undefined,
  r: number | undefined,
  g: number | undefined,
  b: number | undefined,
  mix01: number,
): ProcSpeciesSpec {
  const canonical = biome ? resolveCanonicalProcBiome(biome) : null;
  let pool: readonly string[];

  if (canonical && BIOME_BUSH_POOLS[canonical]) {
    pool = BIOME_BUSH_POOLS[canonical];
  } else if (r !== undefined && g !== undefined && b !== undefined) {
    // Classify climate loosely from the scatter palette color when no biome channel is attached.
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    if (r >= g * 0.85 && g >= b) {
      pool = ['Big Sagebrush', 'Creosote Bush', 'Brittlebush'];
    } else if (luminance < 0.24) {
      pool = ['Common Heather', 'Labrador Tea', 'Dwarf Birch'];
    } else if (b > r * 1.05) {
      pool = ['Buttonbush', 'Labrador Tea', 'Satsuki Azalea'];
    } else if (g > 0.34 && g > r * 1.6) {
      pool = ['Jungle Geranium', 'Buttonbush', 'Common Box'];
    } else {
      pool = ['Common Hazel', 'Common Box', 'Satsuki Azalea', 'Sage-leaved Rockrose'];
    }
  } else {
    pool = ['Common Hazel', 'Common Box', 'Satsuki Azalea', 'Common Heather'];
  }

  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(mix01 * pool.length)));
  return PROC_BUSH_SPECIES[pool[idx]];
}

// ============================================================================
// UNDERSTORY DIVERSITY POOLS (FERNS, WILDFLOWERS, SAPLINGS, FOREST FLOOR)
// ============================================================================
// Maps Aralia's 3 existing understory scatter channels ('fern', 'sapling', 'log')
// to rich multi-species pools so the forest floor gains ferns, wildflowers,
// mushrooms, moss cushions, textured saplings, and mossy fallen logs.
// ============================================================================

export const PROC_UNDERSTORY_POOLS: Readonly<Record<UnderstorySpecies, readonly ProcSpeciesSpec[]>> = {
  // 'fern' is the dominant floor vegetation channel: 40% ferns, 40% wildflowers, 20% fungi/moss.
  fern: [
    { species: 'Western Sword Fern', seed: 601, lodFactor: 1, minHeightM: 0.85, maxHeightM: 1.3, category: 'fern' },
    { species: 'Lady Fern', seed: 602, lodFactor: 1, minHeightM: 0.75, maxHeightM: 1.2, category: 'fern' },
    { species: 'Ostrich Fern', seed: 603, lodFactor: 1, minHeightM: 0.95, maxHeightM: 1.4, category: 'fern' },
    { species: 'Bracken', seed: 604, lodFactor: 1, minHeightM: 0.9, maxHeightM: 1.35, category: 'fern' },
    { species: 'Oxeye Daisy', seed: 611, lodFactor: 1, minHeightM: 0.5, maxHeightM: 0.85, category: 'wildflower' },
    { species: 'English Bluebell', seed: 612, lodFactor: 1, minHeightM: 0.42, maxHeightM: 0.72, category: 'wildflower' },
    { species: 'Fireweed', seed: 613, lodFactor: 1, minHeightM: 0.8, maxHeightM: 1.3, category: 'wildflower' },
    { species: 'Common Yarrow', seed: 614, lodFactor: 1, minHeightM: 0.55, maxHeightM: 0.85, category: 'wildflower' },
    { species: 'Fly Agaric', seed: 621, lodFactor: 0.05, minHeightM: 0.34, maxHeightM: 0.48, heightScale: 2.0, category: 'forestFloor' },
    { species: 'Cushion Moss', seed: 622, lodFactor: 0.02, minHeightM: 0.22, maxHeightM: 0.34, heightScale: 2.6, category: 'forestFloor' },
  ],
  sapling: [
    { species: 'English Oak', habit: 'sapling', seed: 701, lodFactor: 0.008, minHeightM: 2.0, maxHeightM: 2.8, category: 'tree' },
    { species: 'Silver Birch', habit: 'sapling', seed: 702, lodFactor: 0.008, minHeightM: 2.1, maxHeightM: 3.0, category: 'tree' },
    { species: 'Scots Pine', habit: 'sapling', seed: 703, lodFactor: 0.008, minHeightM: 2.0, maxHeightM: 2.8, category: 'tree' },
    { species: 'Red Maple', habit: 'sapling', seed: 704, lodFactor: 0.008, minHeightM: 2.0, maxHeightM: 2.8, category: 'tree' },
  ],
  log: [
    { species: 'Fallen Oak Log', seed: 801, lodFactor: 0.08, minHeightM: 0.55, maxHeightM: 0.85, heightScale: 1.25, category: 'forestFloor' },
    { species: 'Mossy Fallen Timber', seed: 802, lodFactor: 0.06, minHeightM: 0.5, maxHeightM: 0.8, heightScale: 1.35, category: 'forestFloor' },
  ],
};

/**
 * Picks a specific ProcThreeTree understory variant from the pool for that channel.
 */
export function resolveProcUnderstorySpec(channel: UnderstorySpecies, variantIndex: number): ProcSpeciesSpec {
  const pool = PROC_UNDERSTORY_POOLS[channel];
  const idx = ((variantIndex % pool.length) + pool.length) % pool.length;
  return pool[idx];
}

// ============================================================================
// DESIGN PREVIEW CURATED CATALOG
// ============================================================================
// Exposed to SideBySideTrees.tsx so Remy can inspect representatives from every
// vegetation layer with full procedural PBR textures in Design Preview.
// ============================================================================

export const PROC_PREVIEW_CATALOG: readonly ProcSpeciesSpec[] = [
  // Trees
  PROC_BIOME_TREES['Temperate deciduous forest'][0], // English Oak
  PROC_BIOME_TREES['Temperate deciduous forest'][1], // Silver Birch
  PROC_BIOME_TREES['Temperate deciduous forest'][2], // Red Maple
  PROC_BIOME_TREES.Taiga[0], // Blue Spruce
  PROC_BIOME_TREES['Tropical rainforest'][0], // Coconut Palm
  PROC_BIOME_TREES['Tropical rainforest'][1], // Jacaranda
  PROC_BIOME_TREES.Savanna[0], // Flat-top Acacia
  PROC_BIOME_TREES.Wetland[0], // Weeping Willow
  PROC_BIOME_TREES['Temperate rainforest'][0], // Giant Sequoia
  PROC_BIOME_TREES.Grassland[2], // Cherry Bloom
  // Shrubs
  PROC_BUSH_SPECIES['Common Hazel'],
  PROC_BUSH_SPECIES['Satsuki Azalea'],
  PROC_BUSH_SPECIES['Common Heather'],
  PROC_BUSH_SPECIES['Brittlebush'],
  // Ferns
  PROC_UNDERSTORY_POOLS.fern[0], // Western Sword Fern
  PROC_UNDERSTORY_POOLS.fern[1], // Lady Fern
  PROC_UNDERSTORY_POOLS.fern[2], // Ostrich Fern
  // Wildflowers
  PROC_UNDERSTORY_POOLS.fern[4], // Oxeye Daisy
  PROC_UNDERSTORY_POOLS.fern[5], // English Bluebell
  PROC_UNDERSTORY_POOLS.fern[6], // Fireweed
  // Forest Floor
  PROC_UNDERSTORY_POOLS.fern[8], // Fly Agaric
  PROC_UNDERSTORY_POOLS.fern[9], // Cushion Moss
  PROC_UNDERSTORY_POOLS.log[0], // Fallen Oak Log
  PROC_UNDERSTORY_POOLS.log[1], // Mossy Fallen Timber
];
