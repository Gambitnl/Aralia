/**
 * What the world is made of.
 *
 * Before this file the ground knew one thing about itself: the color of a cut
 * face, from a single hardcoded forest stack. That was enough to draw a crater
 * wall and enough for nothing else. A world where spells dig, water drains and
 * bodies walk has to answer harder questions, and every one of them is a
 * property of the substance rather than of the renderer:
 *
 * - How long does this take to dig, and does a spell stop at it? — `hardness`
 * - Does water sit on it, or sink through it? — `permeabilityMS`
 * - Does a cut wall stand, or slump into a cone? — `angleOfReposeDeg`
 * - How much does a collapse weigh? — `densityKgM3`
 *
 * Two rules hold here.
 *
 * The registry is TOTAL over the `Material` enum. A missing entry is an error,
 * not a default, which follows the same no-fallback discipline the biome and
 * culture tables already use. A substance that silently became topsoil would be
 * a bug nobody could see.
 *
 * The colors are LINEAR. A renderer converts linear to sRGB on the way out and
 * that lift is severe — linear 0.16 leaves as sRGB 0.44. Values that look like
 * reasonable soil in a color picker render as a sand dune.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 14:04:08
 * Dependents: components/BattleMap/terrain/VolumeArenaGround.tsx, components/BattleMap/terrain/arenaVolume.ts, components/BattleMap/terrain/arenaVolumeWorker.ts, components/BattleMap/terrain/createArenaVolumeClient.ts, components/DesignPreview/steps/JudgeLandCompare.tsx, components/DesignPreview/steps/PreviewVolumeGround.tsx, components/DesignPreview/steps/PreviewWater.tsx, components/DesignPreview/steps/createLandVolumeClient.ts, components/DesignPreview/steps/fluidProofTerrain.ts, components/DesignPreview/steps/land/PointerRig.tsx, components/DesignPreview/steps/land/landTools.ts, components/DesignPreview/steps/land/landWorld.ts, components/DesignPreview/steps/land/waterRig.ts, components/DesignPreview/steps/landTerrainJob.ts, components/DesignPreview/steps/landTypeCards.ts, components/DesignPreview/steps/landTypesPanel.tsx, components/World3D/VolumeGroundBubble.tsx, components/World3D/World3DScene.tsx, components/World3D/createVolumeBubbleClient.ts, components/World3D/gpu/substanceGroundNode.ts, components/World3D/preparedExcavatedBubble.ts, components/World3D/terrain/substanceGroundMaterial.ts, components/World3D/volumeBubbleWorker.ts, systems/world3d/excavatedGroundObservation.ts, systems/world3d/excavatedTerrainBoundary.ts, systems/world3d/ocean/oceanBeachField.ts, systems/worldforge/terrain/excavatedVolumeMesh.ts, systems/worldforge/terrain/granularSettle.ts, systems/worldforge/terrain/groundBiomeStack.ts, systems/worldforge/terrain/groundSolid.ts, systems/worldforge/terrain/groundVolumeFromWorld.ts, systems/worldforge/terrain/volumeBubbleCore.ts, systems/worldforge/terrain/voxelBrush.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { Material } from './voxelVolume';

export type SubstanceState = 'solid' | 'granular' | 'liquid' | 'gas';

export interface Substance {
  id: Material;
  /** What a player would call it. */
  label: string;
  /** Linear RGB. Never sRGB — see the note at the top of this file. */
  rgb: readonly [number, number, number];
  /** Bulk density in kilograms per cubic meter. Decides what a collapse weighs. */
  densityKgM3: number;
  /**
   * How hard it is to break, from 0 (loose litter) to 1 (fresh granite).
   *
   * A single scalar rather than a rock-mechanics model, on purpose. The
   * questions asked of it are "how long does this dig take" and "does this
   * spell reach", and both are monotone in one number.
   */
  hardness: number;
  /**
   * How fast water moves through it, in meters per second.
   *
   * Real hydraulic conductivity, which spans eight orders of magnitude between
   * gravel and granite. That range is the point: it is why a clay basin holds a
   * lake and a gravel bar does not.
   */
  permeabilityMS: number;
  /**
   * The steepest angle a cut face holds, in degrees.
   *
   * Sand slumps near 34 degrees. Rock stands near vertical. This is what stops
   * a dug pit in sand from keeping the sheer walls a voxel edit would give it.
   */
  angleOfReposeDeg: number;
  /** Traction underfoot, 0 to 1. Ice is the reason this exists. */
  friction: number;
  state: SubstanceState;
}

/** Every substance in the world, keyed by the value a voxel stores. */
export const SUBSTANCES: Readonly<Record<Material, Substance>> = {
  [Material.Air]: {
    id: Material.Air, label: 'air', rgb: [0, 0, 0],
    densityKgM3: 1.2, hardness: 0, permeabilityMS: 1, angleOfReposeDeg: 0,
    friction: 0, state: 'gas',
  },

  // Organic covers. Dark, light, and the first thing a shovel meets.
  [Material.Litter]: {
    id: Material.Litter, label: 'leaf litter', rgb: [0.055, 0.043, 0.026],
    densityKgM3: 220, hardness: 0.02, permeabilityMS: 1e-3, angleOfReposeDeg: 30,
    friction: 0.55, state: 'granular',
  },
  [Material.Turf]: {
    id: Material.Turf, label: 'turf', rgb: [0.048, 0.070, 0.030],
    densityKgM3: 900, hardness: 0.06, permeabilityMS: 1e-4, angleOfReposeDeg: 45,
    friction: 0.7, state: 'solid',
  },
  [Material.Peat]: {
    id: Material.Peat, label: 'peat', rgb: [0.030, 0.022, 0.016],
    densityKgM3: 400, hardness: 0.06, permeabilityMS: 1e-6, angleOfReposeDeg: 40,
    friction: 0.5, state: 'granular',
  },

  // Soils.
  [Material.Topsoil]: {
    id: Material.Topsoil, label: 'topsoil', rgb: [0.085, 0.062, 0.038],
    densityKgM3: 1300, hardness: 0.10, permeabilityMS: 1e-5, angleOfReposeDeg: 35,
    friction: 0.65, state: 'granular',
  },
  [Material.Subsoil]: {
    // Round 4: a step darker, so the lighter-with-depth ordering holds against
    // the retinted mid-value rock below it (and the soil-to-rock value jump
    // narrows from BOTH ends — the round-3 "no real substance has that gap").
    id: Material.Subsoil, label: 'subsoil', rgb: [0.135, 0.100, 0.062],
    densityKgM3: 1600, hardness: 0.18, permeabilityMS: 1e-6, angleOfReposeDeg: 38,
    friction: 0.65, state: 'granular',
  },
  [Material.Clay]: {
    id: Material.Clay, label: 'clay', rgb: [0.150, 0.095, 0.070],
    // Nine orders of magnitude below gravel. This one number is why a clay pan
    // holds standing water and a gravel bar cannot.
    densityKgM3: 1750, hardness: 0.22, permeabilityMS: 1e-9, angleOfReposeDeg: 50,
    friction: 0.6, state: 'granular',
  },
  [Material.Silt]: {
    id: Material.Silt, label: 'silt', rgb: [0.140, 0.125, 0.100],
    densityKgM3: 1500, hardness: 0.14, permeabilityMS: 1e-6, angleOfReposeDeg: 32,
    friction: 0.55, state: 'granular',
  },

  // Loose mineral.
  [Material.Sand]: {
    id: Material.Sand, label: 'sand', rgb: [0.330, 0.280, 0.190],
    densityKgM3: 1600, hardness: 0.08, permeabilityMS: 1e-4, angleOfReposeDeg: 34,
    friction: 0.5, state: 'granular',
  },
  [Material.Gravel]: {
    id: Material.Gravel, label: 'gravel', rgb: [0.152, 0.145, 0.133],
    densityKgM3: 1800, hardness: 0.25, permeabilityMS: 1e-2, angleOfReposeDeg: 37,
    friction: 0.7, state: 'granular',
  },

  // Cemented and frozen ground.
  [Material.Hardpan]: {
    id: Material.Hardpan, label: 'hardpan', rgb: [0.190, 0.163, 0.124],
    densityKgM3: 2000, hardness: 0.45, permeabilityMS: 1e-8, angleOfReposeDeg: 70,
    friction: 0.7, state: 'solid',
  },
  [Material.Permafrost]: {
    id: Material.Permafrost, label: 'permafrost', rgb: [0.130, 0.140, 0.150],
    densityKgM3: 1900, hardness: 0.50, permeabilityMS: 0, angleOfReposeDeg: 80,
    friction: 0.6, state: 'solid',
  },

  /* Rock. The bottom of every stack.
   *
   * ROUND-4 RETINT: every rock albedo dropped to MID-VALUE WARM GRAY. The old
   * values (granite 0.230 linear = sRGB ~0.52) rendered near-plaster-white
   * under the sun and took the ambient's hue in shade — the round-3 critique's
   * single biggest gap: "crater floor and wall should sit around the middle of
   * the frame's value range, not its top". Linear ~0.13 leaves as sRGB ~0.39,
   * which IS the middle of the range against dark forest soil, and the warm
   * bias keeps the stone nameable ("warm gray granite") in sun and shade. */
  [Material.Limestone]: {
    id: Material.Limestone, label: 'limestone', rgb: [0.172, 0.164, 0.147],
    densityKgM3: 2500, hardness: 0.60, permeabilityMS: 1e-6, angleOfReposeDeg: 85,
    friction: 0.75, state: 'solid',
  },
  [Material.Sandstone]: {
    id: Material.Sandstone, label: 'sandstone', rgb: [0.192, 0.150, 0.106],
    densityKgM3: 2300, hardness: 0.55, permeabilityMS: 1e-6, angleOfReposeDeg: 80,
    friction: 0.75, state: 'solid',
  },
  /* Round 6: hue re-injected UNDER the round-5 shade-value lift. The lifted
   * neutral ambience rendered the shade edge face at 82/82/82, sat 0.10 —
   * value won, hue lost, "dead neutral gray". The warmth has to live in the
   * ALBEDO to survive neutral light, so granite's R/B spread widens while its
   * luminance stays put: the shade keeps its lift and gets its stone back. */
  [Material.Granite]: {
    id: Material.Granite, label: 'granite', rgb: [0.164, 0.143, 0.109],
    densityKgM3: 2700, hardness: 0.95, permeabilityMS: 1e-11, angleOfReposeDeg: 89,
    friction: 0.8, state: 'solid',
  },

  // Frozen and free water.
  [Material.Ice]: {
    id: Material.Ice, label: 'ice', rgb: [0.520, 0.600, 0.650],
    densityKgM3: 917, hardness: 0.35, permeabilityMS: 0, angleOfReposeDeg: 70,
    friction: 0.08, state: 'solid',
  },
  [Material.Snow]: {
    id: Material.Snow, label: 'snow', rgb: [0.800, 0.830, 0.870],
    densityKgM3: 300, hardness: 0.03, permeabilityMS: 1e-4, angleOfReposeDeg: 38,
    friction: 0.35, state: 'granular',
  },
  [Material.Water]: {
    id: Material.Water, label: 'water', rgb: [0.020, 0.045, 0.070],
    densityKgM3: 1000, hardness: 0, permeabilityMS: 1, angleOfReposeDeg: 0,
    friction: 0.02, state: 'liquid',
  },

  /* The sandbox test pan. A painted bench substance for the land page's soak
   * experiments: the page overrides its permeability per session, and the value
   * here is only the starting point. The color is a fired brick red no natural
   * stack contains, so a painted patch reads as an instrument, not as terrain.
   * Physically it behaves like hardpan: firm, standing walls, slow to dig. */
  [Material.TestPan]: {
    id: Material.TestPan, label: 'test pan', rgb: [0.240, 0.085, 0.055],
    densityKgM3: 1900, hardness: 0.40, permeabilityMS: 1e-6, angleOfReposeDeg: 70,
    friction: 0.65, state: 'solid',
  },
  // Built composites have joints and packing, so they must not inherit the
  // near-impermeable behavior of intact granite. These are gameplay starting
  // values, not a structural design or waterproofing certificate. Biome stacks
  // never place them; explicit construction owns their location and quantity.
  [Material.StoneMasonry]: {
    id: Material.StoneMasonry, label: 'stone masonry', rgb: [0.17, 0.155, 0.13],
    densityKgM3: 2200, hardness: 0.65, permeabilityMS: 1e-6, angleOfReposeDeg: 85,
    friction: 0.75, state: 'solid',
  },
  [Material.BrickMasonry]: {
    id: Material.BrickMasonry, label: 'brick masonry', rgb: [0.24, 0.105, 0.065],
    densityKgM3: 1800, hardness: 0.5, permeabilityMS: 1e-6, angleOfReposeDeg: 85,
    friction: 0.7, state: 'solid',
  },
  [Material.PackedGravel]: {
    id: Material.PackedGravel, label: 'packed gravel', rgb: [0.152, 0.145, 0.133],
    densityKgM3: 2100, hardness: 0.3, permeabilityMS: 1e-3, angleOfReposeDeg: 40,
    friction: 0.75, state: 'granular',
  },
};

/**
 * Look up a substance, or fail loudly.
 *
 * No fallback. A substance that silently became topsoil would be invisible in
 * play and would take an hour to find.
 */
export function substance(m: Material): Substance {
  const s = SUBSTANCES[m];
  if (!s) throw new Error(`No substance registered for material ${m}`);
  return s;
}

/** One band of a ground column, measured downward from the surface. */
export interface GroundBand {
  substance: Material;
  /** How far below the surface this band reaches, in meters. Last one is Infinity. */
  depthM: number;
}

/**
 * What lies under each biome, top to bottom.
 *
 * The table is TOTAL over the closed FMG vocabulary of 0 to 12, and an unknown
 * id throws. That mirrors `climateForBiomeId`, which already refuses to guess.
 *
 * Each stack is chosen so that DIGGING tells you where you are. A shovel in
 * wetland peat, in desert sand and on a glacier should all feel different, and
 * they do here because they meet different substances at different depths.
 */
export const BIOME_GROUND: Readonly<Record<number, readonly GroundBand[]>> = {
  // 0 Marine — a seabed: fine material over rock.
  0: [
    { substance: Material.Sand, depthM: 0.4 },
    { substance: Material.Silt, depthM: 2.0 },
    { substance: Material.Clay, depthM: 6.0 },
    { substance: Material.Limestone, depthM: Infinity },
  ],
  // 1 Hot desert — deep sand over a cemented pan, then sandstone.
  1: [
    { substance: Material.Sand, depthM: 1.5 },
    { substance: Material.Hardpan, depthM: 2.6 },
    { substance: Material.Sandstone, depthM: 9.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 2 Cold desert — stony pavement, thin sand, pan.
  2: [
    { substance: Material.Gravel, depthM: 0.3 },
    { substance: Material.Sand, depthM: 1.2 },
    { substance: Material.Hardpan, depthM: 3.0 },
    { substance: Material.Sandstone, depthM: Infinity },
  ],
  // 3 Savanna — thin turf over clay that bakes hard.
  3: [
    { substance: Material.Turf, depthM: 0.08 },
    { substance: Material.Topsoil, depthM: 0.5 },
    { substance: Material.Clay, depthM: 2.5 },
    { substance: Material.Hardpan, depthM: 5.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 4 Grassland — the deep dark soil that makes it grassland.
  4: [
    { substance: Material.Turf, depthM: 0.1 },
    { substance: Material.Topsoil, depthM: 0.75 },
    { substance: Material.Subsoil, depthM: 2.2 },
    { substance: Material.Limestone, depthM: Infinity },
  ],
  // 5 Tropical seasonal forest.
  5: [
    { substance: Material.Litter, depthM: 0.1 },
    { substance: Material.Topsoil, depthM: 0.5 },
    { substance: Material.Clay, depthM: 3.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 6 Temperate deciduous forest — the original stack this file generalizes.
  6: [
    { substance: Material.Litter, depthM: 0.12 },
    { substance: Material.Topsoil, depthM: 0.55 },
    { substance: Material.Subsoil, depthM: 2.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 7 Tropical rainforest — famously THIN soil over deep leached clay.
  7: [
    { substance: Material.Litter, depthM: 0.08 },
    { substance: Material.Topsoil, depthM: 0.3 },
    { substance: Material.Clay, depthM: 4.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 8 Temperate rainforest — thick litter and peat, wet all the way down.
  8: [
    { substance: Material.Litter, depthM: 0.2 },
    { substance: Material.Peat, depthM: 0.6 },
    { substance: Material.Topsoil, depthM: 1.2 },
    { substance: Material.Subsoil, depthM: 3.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 9 Taiga — needle litter over acid peat.
  9: [
    { substance: Material.Litter, depthM: 0.15 },
    { substance: Material.Peat, depthM: 0.7 },
    { substance: Material.Subsoil, depthM: 1.8 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 10 Tundra — a thin living layer over ground that never thaws.
  10: [
    { substance: Material.Litter, depthM: 0.06 },
    { substance: Material.Peat, depthM: 0.4 },
    { substance: Material.Permafrost, depthM: 3.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 11 Glacier — snow, then a great thickness of ice, then ground moraine.
  11: [
    { substance: Material.Snow, depthM: 0.6 },
    { substance: Material.Ice, depthM: 20.0 },
    { substance: Material.Gravel, depthM: 22.0 },
    { substance: Material.Granite, depthM: Infinity },
  ],
  // 12 Wetland — peat and silt, on clay that keeps the water in.
  12: [
    { substance: Material.Peat, depthM: 1.2 },
    { substance: Material.Silt, depthM: 2.5 },
    { substance: Material.Clay, depthM: 5.0 },
    { substance: Material.Limestone, depthM: Infinity },
  ],
};

/** The stack under a biome, or an error. Never a guess. */
export function groundStackForBiome(biomeId: number): readonly GroundBand[] {
  const stack = BIOME_GROUND[biomeId];
  if (!stack) {
    throw new Error(
      `No ground stack for biome id ${biomeId} (known ids: ${Object.keys(BIOME_GROUND).join(', ')})`,
    );
  }
  return stack;
}

/** The default when no biome is known: temperate deciduous forest. */
export const DEFAULT_STACK = BIOME_GROUND[6];

/** Which substance sits at a given depth below the surface. */
export function substanceAtDepth(
  depthM: number,
  stack: readonly GroundBand[] = DEFAULT_STACK,
): Substance {
  for (const band of stack) {
    if (depthM <= band.depthM || !Number.isFinite(band.depthM)) return substance(band.substance);
  }
  return substance(stack[stack.length - 1].substance);
}

/**
 * The color at a given depth, blended across each boundary.
 *
 * Blended rather than switched. A hard switch draws a contour line down a cut
 * face, and a real soil horizon is a transition a few centimeters thick, not a
 * drawn edge. The vegetation clump field learned the same lesson: a hard cutoff
 * is visible from across the room.
 */
export function colorAtDepth(
  depthM: number,
  stack: readonly GroundBand[] = DEFAULT_STACK,
): [number, number, number] {
  const BLEND_M = 0.06;
  for (let i = 0; i < stack.length; i++) {
    const band = stack[i];
    const here = substance(band.substance).rgb;
    if (depthM <= band.depthM || !Number.isFinite(band.depthM)) {
      const next = stack[i + 1];
      if (next && Number.isFinite(band.depthM) && depthM > band.depthM - BLEND_M) {
        const t = (depthM - (band.depthM - BLEND_M)) / BLEND_M;
        const to = substance(next.substance).rgb;
        return [
          here[0] + (to[0] - here[0]) * t,
          here[1] + (to[1] - here[1]) * t,
          here[2] + (to[2] - here[2]) * t,
        ];
      }
      return [here[0], here[1], here[2]];
    }
  }
  const last = substance(stack[stack.length - 1].substance).rgb;
  return [last[0], last[1], last[2]];
}

/**
 * The procedural grain a CUT face of this substance shows.
 *
 * A cut through soil must show soil and a cut through granite must show
 * granite, and a renderer cannot read that from one flat RGB. These three
 * numbers drive a world-space noise in the terrain shader:
 *
 * - `freqPerM` — how fine the body texture is. Sand is fine; rock mottles
 *   at hand scale.
 * - `amp` — how far the albedo swings around the registry color. Organic
 *   litter is chunky and swings hard; silt barely varies.
 * - `speckle` — bright clasts: mineral glints in granite, stones in gravel.
 *
 * Derived from the PHYSICAL properties rather than hand-listed per member, so
 * a substance added to the registry gets a plausible cut face for free — the
 * same total-over-the-enum discipline the registry itself keeps.
 */
export interface CutGrain {
  /** Body-noise spatial frequency, cycles per meter. */
  freqPerM: number;
  /** Albedo modulation amplitude, 0 to 1, around the registry color. */
  amp: number;
  /** Bright clast / crystal speckle strength, 0 to 1. */
  speckle: number;
}

export function cutGrainFor(s: Substance): CutGrain {
  if (s.state === 'gas' || s.state === 'liquid') {
    return { freqPerM: 0, amp: 0, speckle: 0 };
  }
  if (s.state === 'solid' && s.hardness >= 0.5) {
    // Rock: broad mottling at hand scale, with mineral speckle that reads as
    // crystal facets and fracture faces catching the light.
    return { freqPerM: 1.6, amp: 0.3, speckle: 0.5 };
  }
  if (s.state === 'solid') {
    // Cemented or frozen ground: tighter than rock, duller speckle.
    return { freqPerM: 3.5, amp: 0.28, speckle: 0.15 };
  }
  // Granular. Light organics — litter, peat, snow — are chunky and swing
  // hard; mineral grains are finer and calmer. Hard granular (gravel) shows
  // its stones as speckle.
  const organic = s.densityKgM3 < 1000;
  return {
    freqPerM: organic ? 5.5 : 8.0,
    amp: organic ? 0.55 : 0.35,
    /* The threshold sits below subsoil's 0.18: a cut through subsoil must show
     * the stones in it, or it reads as smooth cake — the round-one critique's
     * "no stone flecks where topsoil ends". Silt (0.14) stays calm. */
    speckle: s.hardness > 0.15 ? 0.3 : 0.08,
  };
}

/**
 * The structural motifs a CUT face of this substance carries, beyond grain.
 *
 * Grain is a statistical texture; these two are FEATURES the eye names:
 *
 * - `rootiness` — dark root strands lacing the face. Living soil near the
 *   surface is full of them, and they are the single strongest "this was
 *   ground, not clay" signal a fresh cut can show. Only light, soft, granular
 *   substances qualify; the shader additionally fades roots out with depth.
 * - `banding` — sedimentary strata within the substance itself. Limestone and
 *   sandstone lay down in visible beds; granite shows only a faint gneissic
 *   waver; soil shows none (its banding is the layer STACK, drawn separately).
 *
 * Derived from physical properties, same total-over-the-enum discipline as
 * `cutGrainFor`: a new registry member gets a plausible answer for free.
 */
export interface CutAux {
  /** Root-strand strength on a cut face, 0 to 1. */
  rootiness: number;
  /** Internal sedimentary banding strength, 0 to 1. */
  banding: number;
}

export function cutAuxFor(s: Substance): CutAux {
  if (s.state === 'gas' || s.state === 'liquid') return { rootiness: 0, banding: 0 };
  // Light, soft, and grippy: living soil. The friction floor keeps snow —
  // light and soft, but sterile — from growing roots.
  const rooty =
    s.densityKgM3 < 1500 && s.hardness < 0.15 && s.friction >= 0.4 ? 0.85 : 0;
  let banding = 0;
  if (s.state === 'solid' && s.hardness >= 0.5) {
    // Sedimentary rock beds strongly; the hardest crystalline rock only wavers.
    banding = s.hardness > 0.8 ? 0.3 : 0.85;
  }
  return { rootiness: rooty, banding };
}

/**
 * How long one cubic meter takes to remove, in seconds, at a given effort.
 *
 * The shape matters more than the constant: hardness enters as a cube, so
 * granite is not twice the work of topsoil but hundreds of times, and a spell
 * that clears a peat bog will stop dead at rock. A linear scale made every
 * substance feel the same.
 */
export function digSecondsPerM3(m: Material, power = 1): number {
  const s = substance(m);
  if (s.state === 'gas' || s.state === 'liquid') return 0;
  const BASE = 30;
  return (BASE * (1 + 400 * s.hardness ** 3)) / Math.max(0.01, power);
}

/**
 * Does standing water survive on this substance, or drain away?
 *
 * The threshold is where conductivity crosses the rate at which a shallow pool
 * loses depth visibly. Below it a pond holds; above it the ground drinks.
 */
export function holdsWater(m: Material): boolean {
  return substance(m).permeabilityMS < 1e-5;
}
