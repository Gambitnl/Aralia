// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Defines the single authoritative Anatomical Contract for Engine #6 (Aralia's
//   fully procedural 3D character engine). Given a race ID from Aralia's master
//   race registry (`ALL_RACES_DATA`), a biological sex (`male` | `female`),
//   independent proportion parameters, and a deterministic seed, this module
//   computes:
//     1. The resolved body-plan identity (`biped`, `digitigrade_biped`, `centaur`)
//        and anatomical family classification across all 116 Aralia races.
//     2. Plausible per-race parameter bounds and explicit validation diagnostics
//        for out-of-range or unsupported combinations.
//     3. Authoritative 3D skeletal landmarks (acromion, suprasternal notch,
//        xiphoid, iliac crest, greater trochanter, olecranon, styloids, patella,
//        malleoli, calcaneus, craniofacial points, horn/ear/tail/wing sockets,
//        and centaur equine landmarks).
//     4. Complete skeleton joint frames, bone parenting, and joint movement
//        envelopes (flexion/extension, abduction/adduction, twist limits).
//     5. Multi-planar anatomical cross-section evaluators (`sampleBodyCrossSection`)
//        that express flat sternal/scapular/abdominal planes, pectoral/bust
//        volumes, muscle bellies, and tendon pinches rather than round tubes.
//     6. Convex-bridged layer cross-section evaluators (`sampleLayerCrossSection`)
//        and the 6-layer clearance stack (`skin` -> `undergarment` -> `padding` ->
//        `mail` -> `plate` -> `outer`) so clothing and armor fit over body peaks
//        and worn underlayers without shrink-wrapping into skin concavities.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Previously, body lofting (`smoothBipedGeometry.ts`), cloth colliders
//   (`bodyColliders.ts`), skeleton building (`skeletonBuilder.ts`), and armor
//   parts (`gearArmor.ts`) each used separate, drifting formulas. In Engine #6,
//   EVERY downstream system—body mesh generation, rigging & skinning, garment &
//   plate armor construction, cloth collision, and animation—reads from the
//   `AnatomicalContract` produced here.
//
// KEY CONCEPTS:
//   - Coordinate convention: +Y is up (ground contact at y = 0), +Z is forward,
//     +X is character-left (-X is character-right). Measurements are in meters
//     (where 1.0 ft = 0.3048 m).
//   - Authoritative vs. Derived: `resolvedParams`, `landmarks`, `jointFrames`,
//     and the cross-section profile parameters are authoritative. Collision
//     capsules, bounding boxes, and layer clearance envelopes are deterministically
//     derived from those exact cross-sections.
//
// READING GUIDE (WHERE TO FIND THINGS):
//   - Core Types & Enumerations: interfaces for contracts, joints, layers, and parameters.
//   - Independent Body Parameters & Bounds: min/max slider clamps per race.
//   - Race Anatomy Registry: per-race presets and proportions across all 116 Aralia races.
//   - Skeletal Landmarks, Joint Frames & Movement Envelopes: shoulder/hip/hand/foot anchors & limits.
//   - Contract Builder (`buildAnatomicalContract`): produces the full blueprint (`finger*2` allows
//     [-2.40, 2.40] rad on Z for combined PIP+DIP fist closure on non-thumb digits).
//   - Cross-Section Sampler (`sampleBodyCrossSection`): anatomical shape slices for skin & armor.
//   - Collider Derivation & Layer Clearance: capsule collision shapes and armor thickness offsets.
// ============================================================================

import { ALL_RACES_DATA } from '../../../data/races';

// Self-contained deterministic FNV-1a + Mulberry32 seed utilities so `character/`
// has zero external helper dependencies and can be copied standalone anywhere.
function hashSeed(input: string | number): number {
  const s = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function subSeed(baseSeed: number, label: string): number {
  let h = (baseSeed ^ 2166136261) >>> 0;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function seedFloat(seed: number): number {
  let t = (seed + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ============================================================================
// CORE TYPES & ENUMERATIONS
// ============================================================================

/** Supported body-plan topologies in Engine #6. */
export type BodyPlanId = 'biped' | 'digitigrade_biped' | 'centaur';

/** Biological sex affecting skeletal ratios, pelvis/shoulder frame, and chest shaping. */
export type BiologicalSex = 'male' | 'female';

/** High-level anatomical family required by Section 4 of the specification. */
export type AnatomicalFamilyId =
  | 'standard_biped'
  | 'short_stout_biped'
  | 'short_slender_biped'
  | 'broad_heavy_biped'
  | 'slender_elongated_biped'
  | 'beast_headed_biped'
  | 'horned_tailed_biped'
  | 'digitigrade_biped'
  | 'centaur_quadruped'
  | 'winged_biped'
  | 'construct_biped';

/** Craniofacial skull architecture archetype. */
export type SkullArchetypeId =
  | 'humanoid'
  | 'elven_angular'
  | 'dwarven_broad'
  | 'small_rounded'
  | 'gnomish_pointed'
  | 'orcish_tusked'
  | 'gith_gaunt'
  | 'draconic_snout'
  | 'feline_muzzle'
  | 'bovine_horned'
  | 'hippo_muzzle'
  | 'goblinoid_broad'
  | 'avian_beaked'
  | 'construct_faceted';

/** Foot anatomical construction type. */
export type FootArchetypeId =
  | 'humanoid_plantigrade'
  | 'clawed_biped'
  | 'digitigrade_paw'
  | 'cloven_hoof'
  | 'construct_bootplate';

/** Ear morphology. */
export type EarArchetypeId =
  | 'human_round'
  | 'elven_long'
  | 'gnomish_flared'
  | 'gith_serrated'
  | 'feline_tufted'
  | 'bovine_horizontal'
  | 'hippo_small'
  | 'goblin_swept'
  | 'none';

/** Horn morphology. */
export type HornArchetypeId =
  | 'none'
  | 'tiefling_swept'
  | 'tiefling_ram'
  | 'minotaur_bull'
  | 'draconic_crest';

/** Tail morphology. */
export type TailArchetypeId =
  | 'none'
  | 'tiefling_tapered'
  | 'draconic_heavy'
  | 'feline_whip'
  | 'equine_hair';

/** Explicit 6-layer wardrobe model ordered from innermost (0) to outermost (5). */
export type GarmentLayerId =
  | 'skin'
  | 'undergarment'
  | 'padding'
  | 'mail'
  | 'plate'
  | 'outer';

export const GARMENT_LAYER_ORDER: readonly GarmentLayerId[] = [
  'skin',
  'undergarment',
  'padding',
  'mail',
  'plate',
  'outer',
] as const;

/** Anatomical zones tracked for equipment coverage and cumulative layer thickness. */
export type AnatomicalZoneId =
  | 'cranium'
  | 'face'
  | 'neck'
  | 'shoulders'
  | 'upperChest'
  | 'lowerTorso'
  | 'back'
  | 'upperArms'
  | 'forearms'
  | 'hands'
  | 'pelvis'
  | 'thighs'
  | 'knees'
  | 'shins'
  | 'feet';

export const ALL_ANATOMICAL_ZONES: readonly AnatomicalZoneId[] = [
  'cranium',
  'face',
  'neck',
  'shoulders',
  'upperChest',
  'lowerTorso',
  'back',
  'upperArms',
  'forearms',
  'hands',
  'pelvis',
  'thighs',
  'knees',
  'shins',
  'feet',
] as const;

/** Cross-section region identifiers shared by body lofting, armor fitting, and colliders. */
export type CrossSectionRegionId =
  | 'torso'
  | 'neck'
  | 'upperArmL'
  | 'upperArmR'
  | 'foreArmL'
  | 'foreArmR'
  | 'thighL'
  | 'thighR'
  | 'shinL'
  | 'shinR'
  | 'centaurBarrel';

/** 3D vector tuple in meters (+Y up, +Z forward, +X character-left). */
export type Vec3 = [number, number, number];

// ============================================================================
// INDEPENDENT BODY PROPORTION PARAMETERS & PER-RACE BOUNDS
// ============================================================================

/**
 * Independent anatomical parameters controllable per character.
 * Values are multipliers or normalized 0..1 controls unless noted (e.g. statureFt).
 */
export interface CharacterBodyParameters {
  /** Total standing height in feet (e.g. 3.0 for halfling, 5.8 for human, 7.6 for goliath). */
  statureFt: number;
  /** Overall skeletal frame breadth multiplier (0.75 lean .. 1.35 massive). */
  build: number;
  /** Skeletal muscle mass (0.0 lean .. 1.0 heroic/bodybuilder). */
  muscularity: number;
  /** Subcutaneous adipose / abdomen fullness (0.0 gaunt .. 1.0 heavy). */
  bodyFat: number;
  /** Clavicle/acromion span multiplier relative to race baseline (0.80 .. 1.30). */
  shoulderWidth: number;
  /** Iliac/trochanter pelvic width multiplier relative to race baseline (0.80 .. 1.30). */
  pelvisWidth: number;
  /** Trunk length ratio relative to stature (0.85 short-waisted .. 1.18 long-waisted). */
  torsoLength: number;
  /** Anterior chest / pectoral or female bust projection (0.0 flat .. 1.0 full). */
  chestVolume: number;
  /** Waist inward taper factor (0.75 narrow V-taper .. 1.25 barrel-waisted). */
  waistTaper: number;
  /** Lower-limb length multiplier relative to stature (0.82 compact .. 1.18 long-legged). */
  legLength: number;
  /** Upper-limb reach multiplier relative to stature (0.85 .. 1.20). */
  armLength: number;
  /** Cranial & facial overall scale multiplier (0.85 .. 1.25). */
  headScale: number;
  /** Mandible & bigonial jaw breadth (0.75 narrow .. 1.30 square/heavy). */
  jawWidth: number;
  /** Snout / facial anterior projection (0.0 flat humanoid .. 1.0 full beast snout). */
  muzzleProjection: number;
  /** Supraorbital brow ridge prominence (0.0 smooth .. 1.0 heavy ridge). */
  browProminence: number;
  /** Hand size multiplier (0.80 .. 1.30). */
  handScale: number;
  /** Foot / hoof / paw size multiplier (0.80 .. 1.30). */
  footScale: number;
  /** Forward thoracic kyphosis / hunch in radians (0.0 upright .. 0.35 hunched). */
  postureHunch: number;
  /** Horn length/scale multiplier where present (0.0 none .. 1.40). */
  hornScale: number;
  /** Tail length multiplier where present (0.0 none .. 1.35). */
  tailLength: number;
  /** Ear length/flare multiplier (0.70 .. 1.40). */
  earLength: number;
  /** Chin beard fullness/length (0.0 clean-shaven .. 1.0 full braided beard). */
  beardFullness: number;
  /** Scalp hair coverage & length (0.0 bald/shaved .. ~1.1 long flowing). */
  hairStyle: number;
}

/** Min / typical / max plausible range for a single numeric parameter. */
export interface ParameterBound {
  min: number;
  typical: number;
  max: number;
}

/** Authoritative anatomical specification for a race family or specific race. */
export interface RaceAnatomySpec {
  raceId: string;
  displayName: string;
  family: AnatomicalFamilyId;
  bodyPlan: BodyPlanId;
  skullArchetype: SkullArchetypeId;
  footArchetype: FootArchetypeId;
  earArchetype: EarArchetypeId;
  hornArchetype: HornArchetypeId;
  tailArchetype: TailArchetypeId;
  hasWings: boolean;
  hasTusks: boolean;
  isConstruct: boolean;
  /** Default skin/surface roughness and metallic values for grounded PBR shading. */
  surfacePbr: {
    roughness: number;
    metalness: number;
    subsurfaceTint: string;
  };
  /** Default skin tone hex for deterministic fallback. */
  defaultSkinHex: string;
  /** Plausible parameter bounds for this race. */
  bounds: {
    statureFt: ParameterBound;
    build: ParameterBound;
    muscularity: ParameterBound;
    bodyFat: ParameterBound;
    shoulderWidth: ParameterBound;
    pelvisWidth: ParameterBound;
    torsoLength: ParameterBound;
    chestVolume: ParameterBound;
    waistTaper: ParameterBound;
    legLength: ParameterBound;
    armLength: ParameterBound;
    headScale: ParameterBound;
  };
}

/** Diagnostic emitted when requested parameters exceed plausible bounds or clash. */
export interface ParameterValidationDiagnostic {
  parameter: keyof CharacterBodyParameters | 'bodyPlan';
  requestedValue: number | string;
  clampedValue: number | string;
  reason: string;
  severity: 'clamped_to_plausible_range' | 'unsupported_combination';
}

// ============================================================================
// RACE ANATOMY REGISTRY (COVERING ALL 116 ARALIA RACES)
// ============================================================================

function makeBounds(
  stature: [number, number, number],
  build: [number, number, number] = [0.82, 1.0, 1.22],
  muscularity: [number, number, number] = [0.15, 0.45, 0.95],
  bodyFat: [number, number, number] = [0.08, 0.25, 0.75],
  shoulderWidth: [number, number, number] = [0.85, 1.0, 1.22],
  pelvisWidth: [number, number, number] = [0.85, 1.0, 1.22],
  torsoLength: [number, number, number] = [0.90, 1.0, 1.12],
  chestVolume: [number, number, number] = [0.10, 0.45, 0.95],
  waistTaper: [number, number, number] = [0.80, 0.96, 1.18],
  legLength: [number, number, number] = [0.88, 1.0, 1.12],
  armLength: [number, number, number] = [0.90, 1.0, 1.12],
  headScale: [number, number, number] = [0.90, 1.0, 1.12],
): RaceAnatomySpec['bounds'] {
  const b = (t: [number, number, number]): ParameterBound => ({
    min: t[0],
    typical: t[1],
    max: t[2],
  });
  return {
    statureFt: b(stature),
    build: b(build),
    muscularity: b(muscularity),
    bodyFat: b(bodyFat),
    shoulderWidth: b(shoulderWidth),
    pelvisWidth: b(pelvisWidth),
    torsoLength: b(torsoLength),
    chestVolume: b(chestVolume),
    waistTaper: b(waistTaper),
    legLength: b(legLength),
    armLength: b(armLength),
    headScale: b(headScale),
  };
}

/**
 * Resolves the authoritative `RaceAnatomySpec` for any race ID in `ALL_RACES_DATA`
 * (plus explicit showcase races like `giff`, `minotaur`, `centaur`, `tabaxi`, etc.).
 */
export function getRaceAnatomySpec(rawRaceId: string): RaceAnatomySpec {
  const id = (rawRaceId || 'human').toLowerCase().trim().replace(/[\s_]+/g, '-');

  // 1. Centaur & Equine hybrids (A16)
  if (id.includes('centaur')) {
    return {
      raceId: id,
      displayName: 'Centaur',
      family: 'centaur_quadruped',
      bodyPlan: 'centaur',
      skullArchetype: 'humanoid',
      footArchetype: 'cloven_hoof',
      earArchetype: 'elven_long',
      hornArchetype: 'none',
      tailArchetype: 'equine_hair',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.64, metalness: 0.02, subsurfaceTint: '#b87a56' },
      defaultSkinHex: '#c68b65',
      bounds: makeBounds(
        [6.2, 6.8, 7.5],
        [0.95, 1.08, 1.25],
        [0.35, 0.62, 0.95],
        [0.10, 0.22, 0.50],
        [0.95, 1.08, 1.24],
        [0.92, 1.04, 1.18],
        [0.92, 1.0, 1.10],
      ),
    };
  }

  // 2. Digitigrade feline / avian / beastfolk (A12 Tabaxi, Leonin, Kenku, Harengon)
  if (id.includes('tabaxi') || id.includes('leonin') || id.includes('harengon') || id.includes('kenku')) {
    const isLeonin = id.includes('leonin');
    const isKenku = id.includes('kenku');
    return {
      raceId: id,
      displayName: isLeonin ? 'Leonin' : isKenku ? 'Kenku' : 'Tabaxi',
      family: 'digitigrade_biped',
      bodyPlan: 'digitigrade_biped',
      skullArchetype: isKenku ? 'avian_beaked' : 'feline_muzzle',
      footArchetype: isKenku ? 'clawed_biped' : 'digitigrade_paw',
      earArchetype: isKenku ? 'none' : 'feline_tufted',
      hornArchetype: 'none',
      tailArchetype: isKenku ? 'none' : 'feline_whip',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.78, metalness: 0.0, subsurfaceTint: '#c88b4b' },
      defaultSkinHex: isLeonin ? '#c69249' : isKenku ? '#2e3038' : '#d29554',
      bounds: makeBounds(
        isLeonin ? [6.0, 6.6, 7.3] : isKenku ? [4.4, 4.9, 5.4] : [5.2, 5.9, 6.5],
        isLeonin ? [0.98, 1.12, 1.28] : [0.78, 0.90, 1.05],
        isLeonin ? [0.45, 0.70, 0.95] : [0.25, 0.48, 0.78],
        [0.05, 0.14, 0.35],
        isLeonin ? [1.0, 1.14, 1.28] : [0.84, 0.95, 1.08],
        [0.82, 0.92, 1.04],
        [0.92, 1.0, 1.08],
        [0.10, 0.38, 0.78],
        [0.76, 0.88, 1.02],
        [0.96, 1.06, 1.16],
        [0.94, 1.02, 1.12],
      ),
    };
  }

  // 3. Minotaur (A13)
  if (id.includes('minotaur')) {
    return {
      raceId: id,
      displayName: 'Minotaur',
      family: 'beast_headed_biped',
      bodyPlan: 'digitigrade_biped',
      skullArchetype: 'bovine_horned',
      footArchetype: 'cloven_hoof',
      earArchetype: 'bovine_horizontal',
      hornArchetype: 'minotaur_bull',
      tailArchetype: 'equine_hair',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.76, metalness: 0.01, subsurfaceTint: '#6e4736' },
      defaultSkinHex: '#734b38',
      bounds: makeBounds(
        [6.2, 6.9, 7.7],
        [1.08, 1.24, 1.40],
        [0.55, 0.82, 1.0],
        [0.12, 0.25, 0.55],
        [1.12, 1.26, 1.42],
        [0.92, 1.04, 1.18],
        [0.96, 1.05, 1.14],
        [0.35, 0.65, 0.95],
        [0.86, 0.98, 1.14],
        [0.90, 0.98, 1.08],
        [0.96, 1.06, 1.16],
        [1.04, 1.16, 1.28],
      ),
    };
  }

  // 4. Giff (A14 - Broad hippo-headed heavy biped)
  if (id.includes('giff')) {
    return {
      raceId: id,
      displayName: 'Giff',
      family: 'beast_headed_biped',
      bodyPlan: 'biped',
      skullArchetype: 'hippo_muzzle',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'hippo_small',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: true,
      isConstruct: false,
      surfacePbr: { roughness: 0.54, metalness: 0.02, subsurfaceTint: '#7a7580' },
      defaultSkinHex: '#7e7985',
      bounds: makeBounds(
        [6.4, 7.1, 7.8],
        [1.15, 1.32, 1.48],
        [0.45, 0.72, 0.95],
        [0.35, 0.58, 0.88],
        [1.12, 1.26, 1.40],
        [1.08, 1.22, 1.36],
        [1.00, 1.08, 1.18],
        [0.40, 0.70, 0.96],
        [1.04, 1.18, 1.32],
        [0.84, 0.92, 1.02],
        [0.92, 1.02, 1.12],
        [1.08, 1.20, 1.32],
      ),
    };
  }

  // 5. Dragonborn, Lizardfolk, Kobold (A11)
  if (id.includes('dragonborn') || id.includes('lizardfolk') || id.includes('kobold')) {
    const isKobold = id.includes('kobold');
    const isTailDefault = id.includes('lizardfolk') || isKobold || id.includes('draconblood');
    return {
      raceId: id,
      displayName: isKobold ? 'Kobold' : id.includes('lizardfolk') ? 'Lizardfolk' : 'Dragonborn',
      family: 'beast_headed_biped',
      bodyPlan: 'biped',
      skullArchetype: 'draconic_snout',
      footArchetype: 'clawed_biped',
      earArchetype: 'none',
      hornArchetype: 'draconic_crest',
      tailArchetype: isTailDefault ? 'draconic_heavy' : 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.42, metalness: 0.14, subsurfaceTint: '#9c4332' },
      defaultSkinHex: '#a84c38',
      bounds: makeBounds(
        isKobold ? [2.5, 3.0, 3.5] : [6.0, 6.5, 7.2],
        isKobold ? [0.75, 0.86, 0.98] : [0.98, 1.12, 1.28],
        isKobold ? [0.15, 0.35, 0.60] : [0.40, 0.68, 0.95],
        [0.08, 0.20, 0.45],
        isKobold ? [0.82, 0.92, 1.04] : [1.02, 1.15, 1.30],
        [0.88, 0.98, 1.12],
        [0.94, 1.02, 1.10],
        [0.25, 0.52, 0.88],
        [0.82, 0.94, 1.08],
        [0.90, 0.98, 1.08],
        [0.94, 1.03, 1.12],
        [0.96, 1.06, 1.18],
      ),
    };
  }

  // 6. Warforged & Autognome (A15 - Construct anatomy)
  if (id.includes('warforged') || id.includes('autognome')) {
    const isSmall = id.includes('autognome');
    return {
      raceId: id,
      displayName: isSmall ? 'Autognome' : 'Warforged',
      family: 'construct_biped',
      bodyPlan: 'biped',
      skullArchetype: 'construct_faceted',
      footArchetype: 'construct_bootplate',
      earArchetype: 'none',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: true,
      surfacePbr: { roughness: 0.36, metalness: 0.68, subsurfaceTint: '#5e656e' },
      defaultSkinHex: '#6c747e',
      bounds: makeBounds(
        isSmall ? [3.0, 3.4, 3.9] : [6.0, 6.5, 7.1],
        [0.96, 1.10, 1.26],
        [0.40, 0.65, 0.92],
        [0.0, 0.08, 0.22],
        [1.02, 1.14, 1.28],
        [0.88, 0.98, 1.10],
        [0.94, 1.02, 1.10],
        [0.25, 0.50, 0.82],
        [0.80, 0.90, 1.02],
        [0.92, 1.0, 1.08],
        [0.96, 1.04, 1.14],
        [0.92, 1.0, 1.08],
      ),
    };
  }

  // 7. Tiefling (A10 - Horned & tailed biped)
  if (id.includes('tiefling')) {
    return {
      raceId: id,
      displayName: 'Tiefling',
      family: 'horned_tailed_biped',
      bodyPlan: 'biped',
      skullArchetype: 'humanoid',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'elven_long',
      hornArchetype: 'tiefling_swept',
      tailArchetype: 'tiefling_tapered',
      hasWings: id.includes('winged'),
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.58, metalness: 0.04, subsurfaceTint: '#9c2b3b' },
      defaultSkinHex: '#b3424a',
      bounds: makeBounds(
        [5.1, 5.8, 6.4],
        [0.84, 0.98, 1.16],
        [0.20, 0.46, 0.85],
        [0.08, 0.22, 0.55],
        [0.88, 1.0, 1.16],
        [0.88, 1.02, 1.18],
      ),
    };
  }

  // 8. Githyanki & Githzerai (A09 - Lean, gaunt, elongated biped)
  if (id.includes('gith')) {
    return {
      raceId: id,
      displayName: id.includes('zerai') ? 'Githzerai' : 'Githyanki',
      family: 'slender_elongated_biped',
      bodyPlan: 'biped',
      skullArchetype: 'gith_gaunt',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'gith_serrated',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.56, metalness: 0.02, subsurfaceTint: '#9ea856' },
      defaultSkinHex: '#b5bd6c',
      bounds: makeBounds(
        [5.7, 6.2, 6.7],
        [0.72, 0.82, 0.94],
        [0.20, 0.42, 0.72],
        [0.02, 0.08, 0.22],
        [0.82, 0.92, 1.04],
        [0.78, 0.86, 0.96],
        [0.96, 1.04, 1.12],
        [0.10, 0.30, 0.65],
        [0.74, 0.82, 0.92],
        [1.00, 1.08, 1.16],
        [1.00, 1.07, 1.16],
        [0.90, 0.96, 1.04],
      ),
    };
  }

  // 9. Goliath & Firbolg (A08 - Tall, heavy, powerful biped)
  if (id.includes('goliath') || id.includes('firbolg')) {
    return {
      raceId: id,
      displayName: id.includes('firbolg') ? 'Firbolg' : 'Goliath',
      family: 'broad_heavy_biped',
      bodyPlan: 'biped',
      skullArchetype: 'dwarven_broad',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: id.includes('firbolg') ? 'bovine_horizontal' : 'human_round',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.62, metalness: 0.02, subsurfaceTint: '#7a828c' },
      defaultSkinHex: '#8d96a0',
      bounds: makeBounds(
        [7.0, 7.5, 8.1],
        [1.06, 1.20, 1.36],
        [0.50, 0.78, 1.0],
        [0.10, 0.24, 0.55],
        [1.08, 1.22, 1.36],
        [0.94, 1.06, 1.20],
        [0.96, 1.03, 1.12],
        [0.35, 0.62, 0.95],
        [0.84, 0.95, 1.10],
        [0.96, 1.03, 1.10],
        [0.96, 1.04, 1.12],
        [0.88, 0.95, 1.04],
      ),
    };
  }

  // 10. Orc, Half-Orc, Bugbear, Hobgoblin (A07)
  if (id.includes('orc') || id.includes('bugbear') || id.includes('hobgoblin')) {
    const isBugbear = id.includes('bugbear');
    return {
      raceId: id,
      displayName: isBugbear ? 'Bugbear' : id.includes('half') ? 'Half-Orc' : 'Orc',
      family: 'broad_heavy_biped',
      bodyPlan: 'biped',
      skullArchetype: isBugbear ? 'goblinoid_broad' : 'orcish_tusked',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: isBugbear ? 'goblin_swept' : 'elven_long',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: true,
      isConstruct: false,
      surfacePbr: { roughness: 0.65, metalness: 0.02, subsurfaceTint: '#55754e' },
      defaultSkinHex: isBugbear ? '#8a6240' : '#658354',
      bounds: makeBounds(
        isBugbear ? [6.2, 6.8, 7.4] : [5.8, 6.4, 7.0],
        [1.02, 1.18, 1.34],
        [0.50, 0.78, 1.0],
        [0.12, 0.28, 0.60],
        [1.06, 1.20, 1.35],
        [0.92, 1.04, 1.18],
        [0.96, 1.04, 1.12],
        [0.35, 0.65, 0.95],
        [0.86, 0.98, 1.14],
        [0.90, 0.98, 1.06],
        isBugbear ? [1.08, 1.18, 1.28] : [0.96, 1.04, 1.14],
        [0.96, 1.05, 1.15],
      ),
    };
  }

  // 11. Dwarf & Duergar (A04 - Short, broad, heavy torso & beard support)
  if (id.includes('dwarf') || id.includes('duergar')) {
    return {
      raceId: id,
      displayName: id.includes('duergar') ? 'Duergar' : 'Dwarf',
      family: 'short_stout_biped',
      bodyPlan: 'biped',
      skullArchetype: 'dwarven_broad',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'human_round',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.62, metalness: 0.02, subsurfaceTint: '#c98866' },
      defaultSkinHex: id.includes('duergar') ? '#7d747e' : '#d49a79',
      bounds: makeBounds(
        [4.0, 4.4, 4.9],
        [1.08, 1.22, 1.38],
        [0.40, 0.68, 0.95],
        [0.20, 0.38, 0.72],
        [1.08, 1.20, 1.34],
        [1.02, 1.14, 1.28],
        [1.02, 1.10, 1.18],
        [0.30, 0.58, 0.90],
        [0.94, 1.06, 1.22],
        [0.80, 0.86, 0.94],
        [0.88, 0.95, 1.04],
        [1.02, 1.10, 1.18],
      ),
    };
  }

  // 12. Halfling (A05 - Small, warm proportions, distinct from gnome)
  if (id.includes('halfling')) {
    return {
      raceId: id,
      displayName: 'Halfling',
      family: 'short_stout_biped',
      bodyPlan: 'biped',
      skullArchetype: 'small_rounded',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'human_round',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.60, metalness: 0.01, subsurfaceTint: '#d89b78' },
      defaultSkinHex: '#e0a886',
      bounds: makeBounds(
        [2.7, 3.1, 3.5],
        [0.90, 1.02, 1.18],
        [0.15, 0.35, 0.65],
        [0.18, 0.34, 0.65],
        [0.90, 1.0, 1.12],
        [0.92, 1.04, 1.16],
        [0.96, 1.03, 1.10],
        [0.18, 0.42, 0.78],
        [0.90, 1.02, 1.16],
        [0.84, 0.91, 0.98],
        [0.88, 0.95, 1.02],
        [1.04, 1.12, 1.20],
      ),
    };
  }

  // 13. Gnome, Deep Gnome, Goblin (A06 - Small, slender, larger angular head & thin limbs)
  if (id.includes('gnome') || id.includes('goblin') || id.includes('svirfneblin') || id.includes('fairy')) {
    const isGoblin = id.includes('goblin');
    const isFairy = id.includes('fairy');
    return {
      raceId: id,
      displayName: isFairy ? 'Fairy' : isGoblin ? 'Goblin' : 'Gnome',
      family: isFairy ? 'winged_biped' : 'short_slender_biped',
      bodyPlan: 'biped',
      skullArchetype: isGoblin ? 'goblinoid_broad' : 'gnomish_pointed',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: isGoblin ? 'goblin_swept' : 'gnomish_flared',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: isFairy,
      hasTusks: isGoblin,
      isConstruct: false,
      surfacePbr: { roughness: 0.58, metalness: 0.01, subsurfaceTint: '#d09474' },
      defaultSkinHex: isGoblin ? '#6e8c49' : '#d8a184',
      bounds: makeBounds(
        [2.9, 3.4, 3.8],
        [0.74, 0.84, 0.96],
        [0.10, 0.28, 0.55],
        [0.05, 0.14, 0.35],
        [0.80, 0.88, 0.98],
        [0.78, 0.86, 0.96],
        [0.90, 0.97, 1.04],
        [0.10, 0.32, 0.65],
        [0.76, 0.86, 0.98],
        [0.88, 0.95, 1.02],
        [0.90, 0.98, 1.06],
        [1.10, 1.18, 1.26],
      ),
    };
  }

  // 14. Winged bipeds (Aarakocra, Owlin, Winged Aasimar)
  if (id.includes('aarakocra') || id.includes('owlin')) {
    return {
      raceId: id,
      displayName: id.includes('owlin') ? 'Owlin' : 'Aarakocra',
      family: 'winged_biped',
      bodyPlan: 'digitigrade_biped',
      skullArchetype: 'avian_beaked',
      footArchetype: 'clawed_biped',
      earArchetype: 'none',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: true,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.74, metalness: 0.0, subsurfaceTint: '#8e6b4e' },
      defaultSkinHex: '#9c7858',
      bounds: makeBounds([4.6, 5.2, 5.8], [0.80, 0.92, 1.05]),
    };
  }

  // 15. Elf, Half-Elf, Eladrin, Drow, Shadar-Kai, Astral Elf (A03 - Tall, slender)
  if (id.includes('elf') || id.includes('eladrin') || id.includes('drow') || id.includes('shadar-kai')) {
    return {
      raceId: id,
      displayName: id.includes('drow') ? 'Drow' : id.includes('half') ? 'Half-Elf' : 'Elf',
      family: 'slender_elongated_biped',
      bodyPlan: 'biped',
      skullArchetype: 'elven_angular',
      footArchetype: 'humanoid_plantigrade',
      earArchetype: 'elven_long',
      hornArchetype: 'none',
      tailArchetype: 'none',
      hasWings: false,
      hasTusks: false,
      isConstruct: false,
      surfacePbr: { roughness: 0.55, metalness: 0.02, subsurfaceTint: '#d9a48a' },
      defaultSkinHex: id.includes('drow') ? '#564d68' : '#e4b79c',
      bounds: makeBounds(
        [5.4, 6.0, 6.6],
        [0.76, 0.88, 1.00],
        [0.15, 0.38, 0.72],
        [0.04, 0.14, 0.34],
        [0.84, 0.94, 1.06],
        [0.84, 0.94, 1.06],
        [0.92, 0.98, 1.06],
        [0.12, 0.40, 0.78],
        [0.76, 0.86, 0.98],
        [0.98, 1.05, 1.14],
        [0.96, 1.03, 1.10],
        [0.90, 0.96, 1.02],
      ),
    };
  }

  // 16. Default Standard Humanoid Biped (A01/A02 Human, Aasimar, Genasi, Kalashtar, Changeling, etc.)
  const raceList = Array.isArray(ALL_RACES_DATA)
    ? ALL_RACES_DATA
    : Object.values(ALL_RACES_DATA || {});
  const matchedRace = raceList.find((r) => r && r.id && r.id.toLowerCase() === id);
  return {
    raceId: id,
    displayName: matchedRace?.name || 'Human',
    family: 'standard_biped',
    bodyPlan: 'biped',
    skullArchetype: 'humanoid',
    footArchetype: 'humanoid_plantigrade',
    earArchetype: 'human_round',
    hornArchetype: 'none',
    tailArchetype: 'none',
    hasWings: false,
    hasTusks: false,
    isConstruct: false,
    surfacePbr: { roughness: 0.60, metalness: 0.02, subsurfaceTint: '#cc8c6e' },
    defaultSkinHex: '#d89e80',
    bounds: makeBounds([4.9, 5.75, 6.5]),
  };
}

/**
 * Default scalp hair per race family / skull archetype / sex. Constructs are
 * bald metal; beast muzzles get a short fur cap; elves and other long-haired
 * families flow past the shoulders. Values feed `hairStyle` (0..1.2).
 */
function defaultHairStyle(spec: RaceAnatomySpec, isFemale: boolean): number {
  if (spec.isConstruct) return 0;
  const arch = spec.skullArchetype;
  const id = spec.raceId;
  const fam = spec.family;
  if (arch === 'draconic_snout' || arch === 'bovine_horned' || arch === 'hippo_muzzle') {
    return 0.30; // short fur over the cranium
  }
  if (arch === 'feline_muzzle') return isFemale ? 0.70 : 0.50;
  if (arch === 'orcish_tusked') return isFemale ? 0.55 : 0.45;
  if (arch === 'dwarven_broad') return 0.16; // close crop under the helm
  if (fam === 'centaur_quadruped') return isFemale ? 0.75 : 0.55;
  if (fam === 'digitigrade_biped') return isFemale ? 0.75 : 0.55; // tabaxi/kenku/leonin
  if (fam === 'beast_headed_biped') return 0.38;
  if (fam === 'horned_tailed_biped') return isFemale ? 0.85 : 0.60; // tiefling
  if (fam === 'slender_elongated_biped') {
    if (id.includes('elf') || id.includes('drow')) return isFemale ? 1.05 : 0.85;
    return 0.50; // githyanki / githzerai
  }
  if (fam === 'broad_heavy_biped') return isFemale ? 0.60 : 0.45; // orc/goliath/firbolg
  if (fam === 'short_stout_biped') {
    if (id.includes('dwarf') || id.includes('duergar')) return 0.18;
    return isFemale ? 0.85 : 0.58; // halfling
  }
  if (fam === 'short_slender_biped') return isFemale ? 0.80 : 0.55; // gnome/goblin
  if (fam === 'winged_biped') {
    if (id.includes('fairy')) return isFemale ? 0.95 : 0.60;
    return 0.40; // aarakocra / owlin feather crest
  }
  // standard_biped (human) and anything unmapped
  return isFemale ? 0.80 : 0.55;
}

/**
 * Generates deterministic default parameters for a given `(raceId, sex, seed)`
 * and applies any caller-supplied overrides, clamping to plausible race bounds
 * while recording explicit diagnostics for any out-of-range values.
 */
export function resolveBodyParameters(
  raceId: string,
  sex: BiologicalSex,
  overrides: Partial<CharacterBodyParameters> = {},
  seedInput: number | string = 'default',
): {
  spec: RaceAnatomySpec;
  params: CharacterBodyParameters;
  diagnostics: ParameterValidationDiagnostic[];
} {
  const spec = getRaceAnatomySpec(raceId);
  const rootSeed = typeof seedInput === 'number' ? seedInput >>> 0 : hashSeed(seedInput);
  const bodySeed = subSeed(rootSeed, 'engine6.bodyParams');

  const sampleBound = (b: ParameterBound, label: string, sexBias = 0): number => {
    const u = seedFloat(subSeed(bodySeed, label));
    const centered = (u - 0.5) * 1.65 + sexBias;
    const val =
      centered >= 0
        ? b.typical + centered * (b.max - b.typical)
        : b.typical + centered * (b.typical - b.min);
    return Math.max(b.min, Math.min(b.max, val));
  };

  const sampleDelta = (label: string, halfSpan: number): number =>
    (seedFloat(subSeed(bodySeed, label)) - 0.5) * 2 * halfSpan;

  const isFemale = sex === 'female';
  const b = spec.bounds;

  const defaults: CharacterBodyParameters = {
    statureFt: sampleBound(b.statureFt, 'stature', isFemale ? -0.14 : 0.10),
    build: sampleBound(b.build, 'build', isFemale ? -0.12 : 0.08),
    muscularity: sampleBound(b.muscularity, 'muscle', isFemale ? -0.12 : 0.12),
    bodyFat: sampleBound(b.bodyFat, 'fat', isFemale ? 0.06 : -0.02),
    shoulderWidth: sampleBound(b.shoulderWidth, 'shoulder', isFemale ? -0.16 : 0.14),
    pelvisWidth: sampleBound(b.pelvisWidth, 'pelvis', isFemale ? 0.18 : -0.10),
    torsoLength: sampleBound(b.torsoLength, 'torso', 0),
    chestVolume: sampleBound(b.chestVolume, 'chest', isFemale ? 0.24 : -0.10),
    waistTaper: sampleBound(b.waistTaper, 'waist', isFemale ? -0.14 : 0.04),
    legLength: sampleBound(b.legLength, 'legs', isFemale ? 0.03 : 0),
    armLength: sampleBound(b.armLength, 'arms', 0),
    headScale: sampleBound(b.headScale, 'head', 0),
    jawWidth: (isFemale ? 0.88 : 1.04) + sampleDelta('jawWidth', 0.12),
    muzzleProjection:
      spec.skullArchetype === 'draconic_snout'
        ? 0.92 + sampleDelta('muzzle', 0.10)
        : spec.skullArchetype === 'bovine_horned' || spec.skullArchetype === 'hippo_muzzle'
          ? 0.88 + sampleDelta('muzzle', 0.10)
          : spec.skullArchetype === 'feline_muzzle'
            ? 0.58 + sampleDelta('muzzle', 0.10)
            : spec.skullArchetype === 'orcish_tusked'
              ? 0.32 + sampleDelta('muzzle', 0.08)
              : 0.0,
    browProminence:
      (spec.skullArchetype === 'orcish_tusked' ||
      spec.skullArchetype === 'bovine_horned' ||
      spec.skullArchetype === 'dwarven_broad'
        ? 0.78
        : isFemale
          ? 0.22
          : 0.48) + sampleDelta('brow', 0.15),
    handScale: (isFemale ? 0.94 : 1.02) + sampleDelta('hands', 0.08),
    footScale: (isFemale ? 0.94 : 1.03) + sampleDelta('feet', 0.08),
    postureHunch:
      (spec.skullArchetype === 'orcish_tusked' || spec.skullArchetype === 'bovine_horned'
        ? 0.08
        : 0.02) + Math.max(0, sampleDelta('hunch', 0.05)),
    hornScale: spec.hornArchetype !== 'none' ? 1.0 + sampleDelta('horns', 0.26) : 0.0,
    tailLength: spec.tailArchetype !== 'none' ? 1.0 + sampleDelta('tail', 0.24) : 0.0,
    earLength:
      (spec.earArchetype === 'elven_long' || spec.earArchetype === 'gith_serrated' ? 1.15 : 1.0) +
      sampleDelta('ears', 0.16),
    beardFullness: (() => {
      if (isFemale) return 0.0;
      if (spec.family === 'short_stout_biped' && spec.raceId.includes('dwarf')) {
        return 0.82 + sampleDelta('beard', 0.18);
      }
      // Seeded facial-hair chance for other masculine races: heavy brows/beards
      // common on orc-kind and goliath, a coin-flip for humans, rare elsewhere.
      const id = spec.raceId;
      const beardChance =
        id.includes('orc') || id.includes('bugbear') || id.includes('goliath') || id.includes('firbolg')
          ? 0.85
          : id.includes('human')
            ? 0.5
            : id.includes('halfling') || id.includes('gnome') || id.includes('elf') || id.includes('tiefling')
              ? 0.18
              : 0.0;
      if (beardChance <= 0) return 0.0;
      if (seedFloat(subSeed(bodySeed, 'beardGate')) > beardChance) return 0.0;
      return 0.35 + seedFloat(subSeed(bodySeed, 'beardSize')) * 0.65;
    })(),
    hairStyle: defaultHairStyle(spec, isFemale) + sampleDelta('hair', 0.10),
  };

  const diagnostics: ParameterValidationDiagnostic[] = [];
  const merged: CharacterBodyParameters = { ...defaults, ...overrides };

  const checkBound = (key: keyof RaceAnatomySpec['bounds']) => {
    const bound = b[key];
    const raw = merged[key];
    if (raw < bound.min || raw > bound.max) {
      const clamped = Math.max(bound.min, Math.min(bound.max, raw));
      diagnostics.push({
        parameter: key,
        requestedValue: raw,
        clampedValue: clamped,
        reason: `${key}=${raw.toFixed(3)} exceeds plausible [${bound.min.toFixed(2)}, ${bound.max.toFixed(2)}] range for ${spec.displayName}`,
        severity: 'clamped_to_plausible_range',
      });
      merged[key] = clamped;
    }
  };

  (Object.keys(b) as Array<keyof RaceAnatomySpec['bounds']>).forEach(checkBound);

  // Clamp auxiliary scalar controls
  const clampAux = (key: keyof CharacterBodyParameters, min: number, max: number) => {
    const raw = merged[key];
    if (raw < min || raw > max) {
      const clamped = Math.max(min, Math.min(max, raw));
      diagnostics.push({
        parameter: key,
        requestedValue: raw,
        clampedValue: clamped,
        reason: `${key}=${raw.toFixed(3)} clamped to structural range [${min}, ${max}]`,
        severity: 'clamped_to_plausible_range',
      });
      merged[key] = clamped;
    }
  };

  clampAux('jawWidth', 0.65, 1.45);
  clampAux('muzzleProjection', 0.0, 1.25);
  clampAux('browProminence', 0.0, 1.20);
  clampAux('handScale', 0.72, 1.38);
  clampAux('footScale', 0.72, 1.38);
  clampAux('postureHunch', 0.0, 0.42);
  clampAux('hornScale', 0.0, 1.50);
  clampAux('tailLength', 0.0, 1.50);
  clampAux('earLength', 0.50, 1.60);
  clampAux('beardFullness', 0.0, 1.20);
  clampAux('hairStyle', 0.0, 1.20);

  return { spec, params: merged, diagnostics };
}

// ============================================================================
// SKELETAL LANDMARKS, JOINT FRAMES & MOVEMENT ENVELOPES
// ============================================================================

/** Authoritative 3D anatomical landmarks in meters (rest pose, sole at y = 0). */
export interface AnatomicalLandmarks {
  soleCenterL: Vec3;
  soleCenterR: Vec3;
  heelCalcaneusL: Vec3;
  heelCalcaneusR: Vec3;
  ballMetatarsalL: Vec3;
  ballMetatarsalR: Vec3;
  ankleMedialMalleolusL: Vec3;
  ankleMedialMalleolusR: Vec3;
  ankleLateralMalleolusL: Vec3;
  ankleLateralMalleolusR: Vec3;
  kneePatellaL: Vec3;
  kneePatellaR: Vec3;
  greaterTrochanterL: Vec3;
  greaterTrochanterR: Vec3;
  glutealFoldL: Vec3;
  glutealFoldR: Vec3;
  pubicSymphysis: Vec3;
  iliacCrestL: Vec3;
  iliacCrestR: Vec3;
  asisL: Vec3;
  asisR: Vec3;
  navel: Vec3;
  costalWaist: Vec3;
  xiphoid: Vec3;
  pectoralPeakL: Vec3;
  pectoralPeakR: Vec3;
  inframammaryCreaseY: number;
  suprasternalNotch: Vec3;
  clavicleHeadL: Vec3;
  clavicleHeadR: Vec3;
  acromionL: Vec3;
  acromionR: Vec3;
  deltoidInsertionL: Vec3;
  deltoidInsertionR: Vec3;
  olecranonL: Vec3;
  olecranonR: Vec3;
  wristUlnarStyloidL: Vec3;
  wristUlnarStyloidR: Vec3;
  wristRadialStyloidL: Vec3;
  wristRadialStyloidR: Vec3;
  knuckleArcCenterL: Vec3;
  knuckleArcCenterR: Vec3;
  c7Vertebra: Vec3;
  chinGnathion: Vec3;
  mouthStomion: Vec3;
  subnasale: Vec3;
  noseTipPronasale: Vec3;
  nasion: Vec3;
  glabella: Vec3;
  eyeCenterL: Vec3;
  eyeCenterR: Vec3;
  zygomaL: Vec3;
  zygomaR: Vec3;
  gonionL: Vec3;
  gonionR: Vec3;
  earRootL: Vec3;
  earRootR: Vec3;
  hornSocketL: Vec3;
  hornSocketR: Vec3;
  cranialVertex: Vec3;
  tailRoot: Vec3;
  wingSocketL: Vec3;
  wingSocketR: Vec3;
  /** Centaur equine body landmarks (populated when bodyPlan === 'centaur'). */
  centaur?: {
    withers: Vec3;
    croup: Vec3;
    barrelCenter: Vec3;
    foreHoofL: Vec3;
    foreHoofR: Vec3;
    hindHoofL: Vec3;
    hindHoofR: Vec3;
    stifleL: Vec3;
    stifleR: Vec3;
    hockL: Vec3;
    hockR: Vec3;
  };
}

/** Angular movement limits (in radians) around a joint's local X (pitch), Y (twist), Z (roll). */
export interface JointMovementEnvelope {
  minRx: number;
  maxRx: number;
  minRy: number;
  maxRy: number;
  minRz: number;
  maxRz: number;
}

/** Authoritative specification of a single bone in the character's skeleton. */
export interface JointFrameSpec {
  name: string;
  parent: string | null;
  /** Rest position in world meters (y=0 at ground). */
  worldPos: Vec3;
  /** Offset from parent in meters. */
  localOffset: Vec3;
  /** Anatomical angular limits before equipment damping. */
  envelope: JointMovementEnvelope;
}

/** Key summary measurements derived from the contract for clothing and armor construction. */
export interface BodyMeasurements {
  heightM: number;
  shoulderSpanM: number;
  chestCircumferenceM: number;
  chestWidthM: number;
  chestDepthM: number;
  underbustDepthM: number;
  waistCircumferenceM: number;
  waistWidthM: number;
  waistDepthM: number;
  hipCircumferenceM: number;
  hipWidthM: number;
  hipDepthM: number;
  neckRadiusM: number;
  upperArmRadiusM: number;
  foreArmRadiusM: number;
  wristRadiusM: number;
  thighRadiusM: number;
  kneeRadiusM: number;
  calfRadiusM: number;
  ankleRadiusM: number;
  footLengthM: number;
  footWidthM: number;
  handLengthM: number;
  palmWidthM: number;
  inseamM: number;
  torsoLengthM: number;
  armSpanM: number;
}

/** Capsule primitive used for runtime cloth & equipment collision. */
export interface AnatomicalColliderCapsule {
  id: string;
  boneName: string;
  a: Vec3;
  b: Vec3;
  radius: number;
  zone: AnatomicalZoneId;
}

/** Complete authoritative Anatomical Contract for a generated character. */
export interface AnatomicalContract {
  contractVersion: 'engine6-anatomical-contract/1';
  raceId: string;
  sex: BiologicalSex;
  seed: number;
  resolvedSkinHex: string;
  bodyPlan: BodyPlanId;
  raceSpec: RaceAnatomySpec;
  params: CharacterBodyParameters;
  diagnostics: ParameterValidationDiagnostic[];
  landmarks: AnatomicalLandmarks;
  measurements: BodyMeasurements;
  joints: JointFrameSpec[];
  jointMap: Record<string, JointFrameSpec>;
  /** Layer thickness state (in meters) per anatomical zone and garment layer. */
  layerClearance: Record<AnatomicalZoneId, Record<GarmentLayerId, number>>;
  /** Collision capsules derived directly from the cross-section contract + active layers. */
  colliders: AnatomicalColliderCapsule[];
}

// ============================================================================
// CONTRACT BUILDER
// ============================================================================

const FT_TO_M = 0.3048;

function v3(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

function subV3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function env(
  minRx: number,
  maxRx: number,
  minRy = -0.5,
  maxRy = 0.5,
  minRz = -0.5,
  maxRz = 0.5,
): JointMovementEnvelope {
  return { minRx, maxRx, minRy, maxRy, minRz, maxRz };
}

/**
 * Builds the authoritative `AnatomicalContract` from `(raceId, sex, overrides, seed)`.
 * Every landmark, joint frame, cross-section dimension, and collider is computed
 * here in one deterministic pass.
 */
export function buildAnatomicalContract(
  raceId: string,
  sex: BiologicalSex = 'male',
  overrides: Partial<CharacterBodyParameters> = {},
  seedInput: number | string = 'default',
): AnatomicalContract {
  const rootSeed = typeof seedInput === 'number' ? seedInput >>> 0 : hashSeed(seedInput);
  const { spec, params, diagnostics } = resolveBodyParameters(raceId, sex, overrides, seedInput);

  const H = params.statureFt * FT_TO_M;
  const isFemale = sex === 'female';
  const isDigitigrade = spec.bodyPlan === 'digitigrade_biped';
  const isCentaur = spec.bodyPlan === 'centaur';

  // Vertical station proportions (all relative to total standing height H)
  const legFactor = params.legLength / (0.5 * params.legLength + 0.5 * params.torsoLength);
  const hipY = H * (isCentaur ? 0.54 : 0.515 * legFactor);
  const ankleY = H * (isDigitigrade ? 0.135 : 0.046);
  const kneeY = isDigitigrade
    ? hipY * 0.58
    : ankleY + (hipY - ankleY) * 0.525;

  const headHeightM = H * 0.132 * params.headScale;
  const neckLenM = H * 0.044;
  const neckBaseY = H - headHeightM - neckLenM;
  const torsoLenM = Math.max(H * 0.22, neckBaseY - hipY);

  const waistY = hipY + torsoLenM * 0.34;
  const xiphoidY = hipY + torsoLenM * 0.60;
  const chestY = hipY + torsoLenM * 0.72;
  const shoulderY = hipY + torsoLenM * 0.89;
  const suprasternalY = hipY + torsoLenM * 0.93;
  const headBaseY = neckBaseY + neckLenM * 0.72;
  const cranialTopY = H;

  // Transverse & sagittal dimensions — coupled to frameScale and limb radii so
  // thigh tops and deltoids never protrude outside the pelvic/shoulder girdle.
  const frameScale = params.build * (0.90 + 0.16 * params.muscularity + 0.08 * params.bodyFat);
  const upperArmRadiusM = H * 0.030 * frameScale * (0.92 + 0.20 * params.muscularity);
  const foreArmRadiusM = H * 0.024 * frameScale * (0.92 + 0.16 * params.muscularity);
  const wristRadiusM = H * 0.017 * Math.sqrt(params.build) * params.handScale;

  const thighRadiusM =
    H * (isFemale ? 0.054 : 0.051) * frameScale * (0.94 + 0.14 * params.muscularity + 0.12 * params.bodyFat);
  const kneeRadiusM = thighRadiusM * 0.68;
  const calfRadiusM = H * 0.037 * frameScale * (0.92 + 0.16 * params.muscularity);
  const ankleRadiusM = H * 0.022 * Math.sqrt(frameScale);

  const shoulderHalfSpan =
    H * (isFemale ? 0.108 : 0.122) * Math.sqrt(frameScale) * params.shoulderWidth * (0.92 + 0.14 * params.muscularity);
  const hipHalfSpan =
    H * (isFemale ? 0.052 : 0.048) * Math.sqrt(frameScale) * params.pelvisWidth;
  // Guarantee iliac pelvis width always encompasses hipHalfSpan + thighRadiusM so
  // thigh cylinders never stick out as bare shelves outside the hips/trousers.
  const iliacHalfWidth = Math.max(
    hipHalfSpan + thighRadiusM * 0.98,
    H * (isFemale ? 0.102 : 0.094) * frameScale * params.pelvisWidth * (0.94 + 0.12 * params.bodyFat),
  );

  const chestHalfWidth = Math.max(
    iliacHalfWidth * (isFemale ? 0.96 : 1.06),
    shoulderHalfSpan * 0.84 * (0.94 + 0.10 * params.muscularity + 0.08 * params.bodyFat),
  );
  const baseChestDepth =
    H * 0.066 * frameScale * (0.94 + 0.14 * params.muscularity + 0.12 * params.bodyFat);
  const bustExtraDepth = isFemale
    ? H * (0.016 + 0.036 * params.chestVolume)
    : H * (0.006 + 0.014 * params.chestVolume * params.muscularity);
  const chestDepthM = baseChestDepth * 2 + bustExtraDepth;

  const waistHalfWidth = Math.max(
    iliacHalfWidth * 0.78,
    chestHalfWidth * (isFemale ? 0.72 : 0.82) * params.waistTaper * (0.92 + 0.18 * params.bodyFat),
  );
  const waistHalfDepth =
    baseChestDepth * (isFemale ? 0.78 : 0.86) * params.waistTaper * (0.90 + 0.28 * params.bodyFat);

  const pelvisHalfDepth = Math.max(
    thighRadiusM * 1.12,
    baseChestDepth * (isFemale ? 0.98 : 0.92) * (0.94 + 0.18 * params.bodyFat + 0.08 * params.muscularity),
  );

  // Limb Lengths
  const totalArmLen = H * 0.365 * params.armLength;
  const upperArmLen = totalArmLen * 0.46;
  const foreArmLen = totalArmLen * 0.41;
  const handLenM = H * 0.102 * params.handScale;
  const palmWidthM = handLenM * 0.46;

  const elbowY = shoulderY - upperArmLen;
  const wristY = elbowY - foreArmLen;

  const footLengthM = H * 0.148 * params.footScale;
  const footWidthM = footLengthM * 0.38;

  // Forward hunch offset at upper chest/neck
  const hunchZ = H * 0.12 * params.postureHunch;

  // Craniofacial Landmarks
  const headRadiusX = headHeightM * 0.36 * (0.92 + 0.12 * params.jawWidth);
  const headRadiusZ = headHeightM * 0.42;
  const faceCenterZ = hunchZ + headRadiusZ * 0.88 + headHeightM * 0.32 * params.muzzleProjection;
  const eyeY = headBaseY + (cranialTopY - headBaseY) * 0.52;
  const eyeHalfSep = headRadiusX * 0.46;

  const landmarks: AnatomicalLandmarks = {
    soleCenterL: v3(hipHalfSpan, 0, footLengthM * 0.18),
    soleCenterR: v3(-hipHalfSpan, 0, footLengthM * 0.18),
    heelCalcaneusL: v3(hipHalfSpan, H * 0.018, -footLengthM * 0.26),
    heelCalcaneusR: v3(-hipHalfSpan, H * 0.018, -footLengthM * 0.26),
    ballMetatarsalL: v3(hipHalfSpan, H * 0.016, footLengthM * 0.44),
    ballMetatarsalR: v3(-hipHalfSpan, H * 0.016, footLengthM * 0.44),
    ankleMedialMalleolusL: v3(hipHalfSpan - ankleRadiusM * 0.85, ankleY, 0),
    ankleMedialMalleolusR: v3(-hipHalfSpan + ankleRadiusM * 0.85, ankleY, 0),
    ankleLateralMalleolusL: v3(hipHalfSpan + ankleRadiusM * 0.95, ankleY - H * 0.005, -0.004 * H),
    ankleLateralMalleolusR: v3(-hipHalfSpan - ankleRadiusM * 0.95, ankleY - H * 0.005, -0.004 * H),
    kneePatellaL: v3(hipHalfSpan, kneeY, kneeRadiusM * 1.05 + (isDigitigrade ? H * 0.035 : 0)),
    kneePatellaR: v3(-hipHalfSpan, kneeY, kneeRadiusM * 1.05 + (isDigitigrade ? H * 0.035 : 0)),
    greaterTrochanterL: v3(iliacHalfWidth * 1.04, hipY, 0),
    greaterTrochanterR: v3(-iliacHalfWidth * 1.04, hipY, 0),
    glutealFoldL: v3(hipHalfSpan, hipY - H * 0.038, -pelvisHalfDepth * 1.08),
    glutealFoldR: v3(-hipHalfSpan, hipY - H * 0.038, -pelvisHalfDepth * 1.08),
    pubicSymphysis: v3(0, hipY - H * 0.022, pelvisHalfDepth * 0.92),
    iliacCrestL: v3(iliacHalfWidth, hipY + torsoLenM * 0.16, 0),
    iliacCrestR: v3(-iliacHalfWidth, hipY + torsoLenM * 0.16, 0),
    asisL: v3(iliacHalfWidth * 0.82, hipY + torsoLenM * 0.11, pelvisHalfDepth * 0.88),
    asisR: v3(-iliacHalfWidth * 0.82, hipY + torsoLenM * 0.11, pelvisHalfDepth * 0.88),
    navel: v3(0, waistY - torsoLenM * 0.05, waistHalfDepth * 1.02),
    costalWaist: v3(0, waistY, waistHalfDepth),
    xiphoid: v3(0, xiphoidY, baseChestDepth * 0.98 + hunchZ * 0.35),
    pectoralPeakL: v3(
      chestHalfWidth * (isFemale ? 0.46 : 0.48),
      chestY - (isFemale ? H * 0.012 * params.chestVolume : 0),
      baseChestDepth + bustExtraDepth + hunchZ * 0.55,
    ),
    pectoralPeakR: v3(
      -chestHalfWidth * (isFemale ? 0.46 : 0.48),
      chestY - (isFemale ? H * 0.012 * params.chestVolume : 0),
      baseChestDepth + bustExtraDepth + hunchZ * 0.55,
    ),
    inframammaryCreaseY: xiphoidY + (chestY - xiphoidY) * 0.25,
    suprasternalNotch: v3(0, suprasternalY, baseChestDepth * 0.76 + hunchZ * 0.80),
    clavicleHeadL: v3(H * 0.018, suprasternalY, baseChestDepth * 0.74 + hunchZ * 0.80),
    clavicleHeadR: v3(-H * 0.018, suprasternalY, baseChestDepth * 0.74 + hunchZ * 0.80),
    acromionL: v3(shoulderHalfSpan, shoulderY + H * 0.012, hunchZ * 0.70),
    acromionR: v3(-shoulderHalfSpan, shoulderY + H * 0.012, hunchZ * 0.70),
    deltoidInsertionL: v3(shoulderHalfSpan + upperArmRadiusM * 0.85, shoulderY - upperArmLen * 0.36, hunchZ * 0.50),
    deltoidInsertionR: v3(-shoulderHalfSpan - upperArmRadiusM * 0.85, shoulderY - upperArmLen * 0.36, hunchZ * 0.50),
    olecranonL: v3(shoulderHalfSpan, elbowY, -upperArmRadiusM * 0.85 + hunchZ * 0.35),
    olecranonR: v3(-shoulderHalfSpan, elbowY, -upperArmRadiusM * 0.85 + hunchZ * 0.35),
    wristUlnarStyloidL: v3(shoulderHalfSpan, wristY, -wristRadiusM * 0.75 + hunchZ * 0.25),
    wristUlnarStyloidR: v3(-shoulderHalfSpan, wristY, -wristRadiusM * 0.75 + hunchZ * 0.25),
    wristRadialStyloidL: v3(shoulderHalfSpan, wristY, wristRadiusM * 0.75 + hunchZ * 0.25),
    wristRadialStyloidR: v3(-shoulderHalfSpan, wristY, wristRadiusM * 0.75 + hunchZ * 0.25),
    knuckleArcCenterL: v3(shoulderHalfSpan, wristY - handLenM * 0.46, hunchZ * 0.25),
    knuckleArcCenterR: v3(-shoulderHalfSpan, wristY - handLenM * 0.46, hunchZ * 0.25),
    c7Vertebra: v3(0, suprasternalY + H * 0.014, -baseChestDepth * 0.78 + hunchZ * 0.85),
    chinGnathion: v3(0, headBaseY + headHeightM * 0.04, faceCenterZ * 0.92),
    mouthStomion: v3(0, headBaseY + headHeightM * 0.22, faceCenterZ * 0.98),
    subnasale: v3(0, headBaseY + headHeightM * 0.34, faceCenterZ * 1.02),
    noseTipPronasale: v3(0, headBaseY + headHeightM * 0.38, faceCenterZ + headRadiusZ * 0.18),
    nasion: v3(0, eyeY + headHeightM * 0.04, hunchZ + headRadiusZ * 0.86),
    glabella: v3(0, eyeY + headHeightM * 0.11, hunchZ + headRadiusZ * (0.90 + 0.12 * params.browProminence)),
    eyeCenterL: v3(eyeHalfSep, eyeY, hunchZ + headRadiusZ * 0.78),
    eyeCenterR: v3(-eyeHalfSep, eyeY, hunchZ + headRadiusZ * 0.78),
    zygomaL: v3(headRadiusX * 0.94, eyeY - headHeightM * 0.10, hunchZ + headRadiusZ * 0.56),
    zygomaR: v3(-headRadiusX * 0.94, eyeY - headHeightM * 0.10, hunchZ + headRadiusZ * 0.56),
    gonionL: v3(headRadiusX * 0.82 * params.jawWidth, headBaseY + headHeightM * 0.16, hunchZ + headRadiusZ * 0.22),
    gonionR: v3(-headRadiusX * 0.82 * params.jawWidth, headBaseY + headHeightM * 0.16, hunchZ + headRadiusZ * 0.22),
    earRootL: v3(headRadiusX * 1.02, eyeY - headHeightM * 0.04, hunchZ),
    earRootR: v3(-headRadiusX * 1.02, eyeY - headHeightM * 0.04, hunchZ),
    hornSocketL: v3(headRadiusX * 0.58, eyeY + headHeightM * 0.28, hunchZ + headRadiusZ * 0.38),
    hornSocketR: v3(-headRadiusX * 0.58, eyeY + headHeightM * 0.28, hunchZ + headRadiusZ * 0.38),
    cranialVertex: v3(0, cranialTopY, hunchZ),
    tailRoot: isCentaur
      ? v3(0, hipY * 0.98, -H * 0.54)
      : v3(0, hipY + torsoLenM * 0.06, -pelvisHalfDepth * 1.02),
    wingSocketL: v3(chestHalfWidth * 0.42, chestY + torsoLenM * 0.08, -baseChestDepth * 0.92 + hunchZ * 0.65),
    wingSocketR: v3(-chestHalfWidth * 0.42, chestY + torsoLenM * 0.08, -baseChestDepth * 0.92 + hunchZ * 0.65),
  };

  if (isCentaur) {
    const barrelLen = H * 0.54;
    const hindHipZ = -barrelLen;
    landmarks.centaur = {
      withers: v3(0, hipY + H * 0.04, -H * 0.06),
      croup: v3(0, hipY + H * 0.02, hindHipZ + H * 0.04),
      barrelCenter: v3(0, hipY - H * 0.04, -barrelLen * 0.5),
      foreHoofL: v3(hipHalfSpan * 1.15, 0, 0.02 * H),
      foreHoofR: v3(-hipHalfSpan * 1.15, 0, 0.02 * H),
      hindHoofL: v3(hipHalfSpan * 1.20, 0, hindHipZ),
      hindHoofR: v3(-hipHalfSpan * 1.20, 0, hindHipZ),
      stifleL: v3(hipHalfSpan * 1.20, hipY * 0.62, hindHipZ + H * 0.04),
      stifleR: v3(-hipHalfSpan * 1.20, hipY * 0.62, hindHipZ + H * 0.04),
      hockL: v3(hipHalfSpan * 1.20, hipY * 0.30, hindHipZ - H * 0.04),
      hockR: v3(-hipHalfSpan * 1.20, hipY * 0.30, hindHipZ - H * 0.04),
    };
  }

  // Approximate perimeter helper (Ramanujan ellipse perimeter * planar factor)
  const ellipsePerimeter = (a: number, b: number) => {
    const h = Math.pow(a - b, 2) / Math.pow(a + b, 2);
    return Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
  };

  const measurements: BodyMeasurements = {
    heightM: H,
    shoulderSpanM: shoulderHalfSpan * 2,
    chestCircumferenceM: ellipsePerimeter(chestHalfWidth, chestDepthM * 0.5),
    chestWidthM: chestHalfWidth * 2,
    chestDepthM,
    underbustDepthM: baseChestDepth * 1.88,
    waistCircumferenceM: ellipsePerimeter(waistHalfWidth, waistHalfDepth),
    waistWidthM: waistHalfWidth * 2,
    waistDepthM: waistHalfDepth * 2,
    hipCircumferenceM: ellipsePerimeter(iliacHalfWidth, pelvisHalfDepth),
    hipWidthM: iliacHalfWidth * 2,
    hipDepthM: pelvisHalfDepth * 2,
    neckRadiusM: H * 0.032 * Math.sqrt(params.build),
    upperArmRadiusM,
    foreArmRadiusM,
    wristRadiusM,
    thighRadiusM,
    kneeRadiusM,
    calfRadiusM,
    ankleRadiusM,
    footLengthM,
    footWidthM,
    handLengthM: handLenM,
    palmWidthM,
    inseamM: hipY,
    torsoLengthM: torsoLenM,
    armSpanM: shoulderHalfSpan * 2 + totalArmLen * 2 + handLenM * 2,
  };

  // Build Joint Hierarchy
  const joints: JointFrameSpec[] = [];
  const jointMap: Record<string, JointFrameSpec> = {};

  const addJoint = (
    name: string,
    parent: string | null,
    worldPos: Vec3,
    envelope: JointMovementEnvelope,
  ) => {
    const parentSpec = parent ? jointMap[parent] : undefined;
    const localOffset = parentSpec ? subV3(worldPos, parentSpec.worldPos) : worldPos;
    const specItem: JointFrameSpec = { name, parent, worldPos, localOffset, envelope };
    joints.push(specItem);
    jointMap[name] = specItem;
  };

  // Core Axial Spine
  addJoint('root', null, v3(0, 0, 0), env(-Math.PI, Math.PI, -Math.PI, Math.PI, -Math.PI, Math.PI));
  addJoint('hips', 'root', v3(0, hipY, 0), env(-0.6, 0.6, -0.7, 0.7, -0.4, 0.4));
  addJoint('spine', 'hips', v3(0, waistY, hunchZ * 0.25), env(-0.45, 0.65, -0.55, 0.55, -0.35, 0.35));
  addJoint('chest', 'spine', v3(0, chestY, hunchZ * 0.60), env(-0.35, 0.50, -0.50, 0.50, -0.30, 0.30));
  addJoint('neck', 'chest', v3(0, neckBaseY, hunchZ * 0.85), env(-0.60, 0.65, -0.85, 0.85, -0.45, 0.45));
  addJoint('head', 'neck', v3(0, headBaseY, hunchZ * 0.95), env(-0.55, 0.55, -0.95, 0.95, -0.40, 0.40));
  addJoint('jaw', 'head', landmarks.chinGnathion, env(-0.05, 0.55, -0.10, 0.10, -0.05, 0.05));

  // Upper Limbs & 5-Digit Articulated Hands (palm faces medially -sx*X; thumb is anterior +Z)
  // Structured with an anatomical metacarpal knuckle arch (Middle finger highest)
  // and a natural relaxed cascade curvature into the palm in rest pose.
  const fingerSpecs: ReadonlyArray<{
    id: string;
    xFrac: number;
    zFrac: number;
    lenFrac: number;
    knuckleDist: number;
    naturalCurl: number;
    naturalSplay: number;
  }> = [
    { id: 'Thumb', xFrac: -0.38, zFrac: 0.40, lenFrac: 0.40, knuckleDist: 0.22, naturalCurl: 0.28, naturalSplay: 0.32 },
    { id: 'Index', xFrac: -0.06, zFrac: 0.32, lenFrac: 0.48, knuckleDist: 0.44, naturalCurl: 0.14, naturalSplay: 0.08 },
    { id: 'Middle', xFrac: 0.02, zFrac: 0.10, lenFrac: 0.53, knuckleDist: 0.46, naturalCurl: 0.18, naturalSplay: 0.00 },
    { id: 'Ring', xFrac: -0.04, zFrac: -0.12, lenFrac: 0.48, knuckleDist: 0.43, naturalCurl: 0.24, naturalSplay: -0.08 },
    { id: 'Pinky', xFrac: -0.10, zFrac: -0.32, lenFrac: 0.39, knuckleDist: 0.39, naturalCurl: 0.30, naturalSplay: -0.16 },
  ];

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const shX = shoulderHalfSpan * sx;
    addJoint(
      `clavicle.${side}`,
      'chest',
      v3(shX * 0.32, suprasternalY, hunchZ * 0.65),
      env(-0.25, 0.25, -0.25, 0.25, -0.35, 0.35),
    );
    addJoint(
      `upperArm.${side}`,
      `clavicle.${side}`,
      v3(shX, shoulderY, hunchZ * 0.65),
      env(-2.85, 1.45, -1.50, 1.50, -1.65, 1.65),
    );
    addJoint(
      `foreArm.${side}`,
      `upperArm.${side}`,
      v3(shX, elbowY, hunchZ * 0.40),
      env(-2.55, 0.05, -1.40, 1.40, -0.20, 0.20),
    );
    addJoint(
      `hand.${side}`,
      `foreArm.${side}`,
      v3(shX, wristY, hunchZ * 0.25),
      env(-1.15, 1.15, -0.60, 0.60, -0.55, 0.55),
    );

    for (const f of fingerSpecs) {
      const knuckleY = wristY - handLenM * f.knuckleDist;
      const knuckleX = shX + sx * wristRadiusM * f.xFrac;
      const knuckleZ = hunchZ * 0.25 + palmWidthM * 0.5 * f.zFrac;
      const seg1Len = handLenM * f.lenFrac * 0.56;
      const seg2Len = handLenM * f.lenFrac * 0.44;

      let p1: Vec3;
      let p2: Vec3;
      let pTip: Vec3;

      if (f.id === 'Thumb') {
        // Opposed thumb originating off thenar eminence and angled forward (+Z) and medially (-sx * X)
        p1 = v3(knuckleX, knuckleY, knuckleZ);
        p2 = v3(
          knuckleX - sx * seg1Len * 0.38,
          knuckleY - seg1Len * 0.82,
          knuckleZ + seg1Len * 0.26,
        );
        pTip = v3(
          p2[0] - sx * seg2Len * 0.44,
          p2[1] - seg2Len * 0.78,
          p2[2] + seg2Len * 0.18,
        );
      } else {
        // Natural resting cascade curvature into the palm (-sx * X) with subtle splay in Z
        p1 = v3(knuckleX, knuckleY, knuckleZ);
        p2 = v3(
          knuckleX - sx * seg1Len * f.naturalCurl * 0.45,
          knuckleY - seg1Len * 0.94,
          knuckleZ + seg1Len * f.naturalSplay * 0.35,
        );
        pTip = v3(
          p2[0] - sx * seg2Len * f.naturalCurl * 0.75,
          p2[1] - seg2Len * 0.88,
          p2[2] + seg2Len * f.naturalSplay * 0.45,
        );
      }

      addJoint(
        `finger${f.id}1.${side}`,
        `hand.${side}`,
        p1,
        env(-1.65, 1.65, -0.85, 0.85, -1.65, 1.65),
      );
      addJoint(
        `finger${f.id}2.${side}`,
        `finger${f.id}1.${side}`,
        p2,
        // Non-thumb `finger*2` combines human PIP (~105 deg) + DIP (~75 deg) flexion on a
        // 2-segment procedural finger, so it needs up to +-2.40 rad on Z to close a flush fist.
        f.id === 'Thumb'
          ? env(-1.65, 1.65, -0.55, 0.55, -1.65, 1.65)
          : env(-1.65, 1.65, -0.55, 0.55, -2.40, 2.40),
      );
      addJoint(
        `finger${f.id}Tip.${side}`,
        `finger${f.id}2.${side}`,
        pTip,
        env(0, 0, 0, 0, 0, 0),
      );
    }
  }

  // Lower Limbs (Biped / Digitigrade / Centaur Forelegs)
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const hx = hipHalfSpan * sx;
    addJoint(
      `thigh.${side}`,
      'hips',
      v3(hx, hipY, 0),
      env(-2.15, 0.85, -0.65, 0.65, -0.80, 0.80),
    );
    addJoint(
      `shin.${side}`,
      `thigh.${side}`,
      v3(hx, kneeY, isDigitigrade ? H * 0.035 : 0),
      env(0.0, 2.50, -0.20, 0.20, -0.15, 0.15),
    );
    addJoint(
      `foot.${side}`,
      `shin.${side}`,
      v3(hx, ankleY, isDigitigrade ? -H * 0.028 : 0),
      env(-0.85, 0.95, -0.35, 0.35, -0.35, 0.35),
    );
    addJoint(
      `toe.${side}`,
      `foot.${side}`,
      v3(hx, H * 0.015, footLengthM * 0.56),
      env(-0.65, 0.85, -0.15, 0.15, -0.15, 0.15),
    );
  }

  // Optional Tail Chain
  if (spec.tailArchetype !== 'none' && params.tailLength > 0.05) {
    const tRoot = landmarks.tailRoot;
    const tLen = H * 0.36 * params.tailLength;
    addJoint('tail.1', 'hips', tRoot, env(-0.8, 0.8, -0.9, 0.9, -0.6, 0.6));
    addJoint(
      'tail.2',
      'tail.1',
      v3(0, tRoot[1] - tLen * 0.28, tRoot[2] - tLen * 0.38),
      env(-0.9, 0.9, -0.9, 0.9, -0.6, 0.6),
    );
    addJoint(
      'tail.3',
      'tail.2',
      v3(0, tRoot[1] - tLen * 0.48, tRoot[2] - tLen * 0.78),
      env(-1.0, 1.0, -1.0, 1.0, -0.7, 0.7),
    );
  }

  // Optional Centaur Equine Barrel & Hindquarters
  if (isCentaur && landmarks.centaur) {
    const c = landmarks.centaur;
    addJoint('equineBarrel', 'hips', c.barrelCenter, env(-0.35, 0.35, -0.35, 0.35, -0.25, 0.25));
    addJoint('equineCroup', 'equineBarrel', c.croup, env(-0.40, 0.40, -0.40, 0.40, -0.25, 0.25));
    for (const side of ['L', 'R'] as const) {
      const stifle = side === 'L' ? c.stifleL : c.stifleR;
      const hock = side === 'L' ? c.hockL : c.hockR;
      const hoof = side === 'L' ? c.hindHoofL : c.hindHoofR;
      addJoint(
        `hindThigh.${side}`,
        'equineCroup',
        v3(stifle[0], c.croup[1] - H * 0.04, c.croup[2]),
        env(-1.4, 1.1, -0.4, 0.4, -0.4, 0.4),
      );
      addJoint(`hindShin.${side}`, `hindThigh.${side}`, stifle, env(-0.2, 1.8, -0.2, 0.2, -0.2, 0.2));
      addJoint(`hindFoot.${side}`, `hindShin.${side}`, hock, env(-1.2, 1.2, -0.2, 0.2, -0.2, 0.2));
      addJoint(`hindHoof.${side}`, `hindFoot.${side}`, hoof, env(-0.6, 0.8, -0.1, 0.1, -0.1, 0.1));
    }
  }

  // Initialize Layer Clearance Stack (0m for bare skin by default)
  const layerClearance = {} as Record<AnatomicalZoneId, Record<GarmentLayerId, number>>;
  for (const zone of ALL_ANATOMICAL_ZONES) {
    layerClearance[zone] = {
      skin: 0,
      undergarment: 0,
      padding: 0,
      mail: 0,
      plate: 0,
      outer: 0,
    };
  }

  const resolvedSkinHex = (() => {
    if (seedInput === undefined || seedInput === 'default' || spec.isConstruct) return spec.defaultSkinHex;
    const clean = spec.defaultSkinHex.replace('#', '');
    if (clean.length !== 6) return spec.defaultSkinHex;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const lumShift = Math.round((seedFloat(subSeed(rootSeed, 'skinLum')) - 0.5) * 44);
    const warmShift = Math.round((seedFloat(subSeed(rootSeed, 'skinWarm')) - 0.5) * 20);
    const clamp255 = (v: number) => Math.max(18, Math.min(242, v));
    const nr = clamp255(r + lumShift + warmShift);
    const ng = clamp255(g + lumShift);
    const nb = clamp255(b + lumShift - warmShift);
    return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
  })();

  const contract: AnatomicalContract = {
    contractVersion: 'engine6-anatomical-contract/1',
    raceId: spec.raceId,
    sex,
    seed: rootSeed,
    resolvedSkinHex,
    bodyPlan: spec.bodyPlan,
    raceSpec: spec,
    params,
    diagnostics,
    landmarks,
    measurements,
    joints,
    jointMap,
    layerClearance,
    colliders: [],
  };

  contract.colliders = buildContractColliders(contract);
  return contract;
}

// ============================================================================
// MULTI-PLANAR ANATOMICAL CROSS-SECTION SAMPLER
// ============================================================================

/**
 * Evaluates a point `[x, z]` and outward surface normal `[nx, nz]` on a
 * horizontal or limb-local cross-section of the bare body at normalized axial
 * coordinate `u in [0, 1]` and angle `theta in [0, 2*PI)`.
 *
 * Angle convention:
 *   theta = 0      -> +X (character left)
 *   theta = PI/2   -> +Z (anterior / front)
 *   theta = PI     -> -X (character right)
 *   theta = 3*PI/2 -> -Z (posterior / back)
 *
 * Unlike a circular or elliptical tube, this function models:
 *   - Sternal flat channel + bilateral pectoral plates / female bust projection
 *   - Inframammary crease & costal arch
 *   - Broad scapular/latissimus back planes + median spinal furrow
 *   - Iliac shelf, flat rectus abdomen, and gluteal prominence + gluteal fold
 *   - Muscle bellies (deltoid, biceps/triceps, brachioradialis, quadriceps,
 *     gastrocnemius) and hard bony tendon pinches at elbow, wrist, knee, ankle.
 */
export function sampleBodyCrossSection(
  contract: AnatomicalContract,
  region: CrossSectionRegionId,
  u: number,
  theta: number,
): { x: number; z: number; nx: number; nz: number; centerZ: number } {
  const { measurements: m, params: p, sex } = contract;
  const isFemale = sex === 'female';
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (region === 'torso') {
    // u = 0 at lower pelvis/hip, u = 0.34 at waist, u = 0.72 at chest peak, u = 1.0 at neck base
    const waistU = 0.34;
    const chestU = 0.72;

    // Smooth piecewise width (rx) and depth (rz)
    let rx: number;
    let rzFront: number;
    let rzBack: number;

    if (u <= waistU) {
      const t = u / waistU;
      const smooth = t * t * (3 - 2 * t);
      rx = (m.hipWidthM * 0.5) * (1 - smooth) + (m.waistWidthM * 0.5) * smooth;
      rzFront = (m.hipDepthM * 0.46) * (1 - smooth) + (m.waistDepthM * 0.50) * smooth;
      rzBack = (m.hipDepthM * 0.56) * (1 - smooth) + (m.waistDepthM * 0.48) * smooth;
    } else if (u <= chestU) {
      const t = (u - waistU) / (chestU - waistU);
      const smooth = t * t * (3 - 2 * t);
      rx = (m.waistWidthM * 0.5) * (1 - smooth) + (m.chestWidthM * 0.5) * smooth;
      rzFront = (m.waistDepthM * 0.50) * (1 - smooth) + (m.underbustDepthM * 0.52) * smooth;
      rzBack = (m.waistDepthM * 0.48) * (1 - smooth) + (m.underbustDepthM * 0.50) * smooth;
    } else {
      const t = (u - chestU) / (1.0 - chestU);
      const shoulderPeak = Math.sin(Math.min(1, t * 2.2) * Math.PI * 0.5);
      const collarTap = t > 0.25 ? Math.pow((t - 0.25) / 0.75, 1.35) : 0;
      const shoulderOuter = m.shoulderSpanM * 0.48 + m.upperArmRadiusM * 0.18;
      rx =
        (m.chestWidthM * 0.5 * (1 - shoulderPeak) + shoulderOuter * shoulderPeak) *
          (1 - 0.92 * collarTap) +
        m.neckRadiusM * 1.12 * (0.92 * collarTap);
      rzFront = (m.underbustDepthM * 0.52) * (1 - 0.48 * collarTap);
      rzBack = (m.underbustDepthM * 0.50) * (1 - 0.45 * collarTap);
    }

    // Squircle / planar torso profile (n = 2.45 gives squared ribcage & iliac corners)
    const exp = 2.35 + 0.25 * p.muscularity;
    const signC = c >= 0 ? 1 : -1;
    const signS = s >= 0 ? 1 : -1;
    let baseX = signC * rx * Math.pow(Math.abs(c), 2 / exp);
    let baseZ = signS * (s >= 0 ? rzFront : rzBack) * Math.pow(Math.abs(s), 2 / exp);

    // 1. Pectoral / Female Bust Anterior Relief (around u in [0.54, 0.86], s > 0)
    if (s > 0.08 && u > 0.50 && u < 0.88) {
      const uRel = (u - 0.50) / 0.38;
      // Inframammary crease is sharp at bottom (uRel ~ 0.15) and slopes up toward clavicle
      const axialEnv =
        uRel < 0.22
          ? Math.pow(uRel / 0.22, 1.8)
          : Math.cos(((uRel - 0.22) / 0.78) * Math.PI * 0.5);
      // Bilateral pectoral/bust mounds peaking at |c| ~ 0.46, with sternal cleavage trough at c = 0
      const absC = Math.abs(c);
      const lateralLobe = Math.exp(-Math.pow((absC - (isFemale ? 0.44 : 0.48)) / (isFemale ? 0.26 : 0.32), 2));
      const sternalTrough = 1.0 - (isFemale ? 0.68 : 0.42) * Math.exp(-Math.pow(absC / 0.14, 2));
      const bustAmp = isFemale
        ? m.heightM * (0.015 + 0.035 * p.chestVolume)
        : m.heightM * (0.007 + 0.015 * p.chestVolume * p.muscularity);
      baseZ += bustAmp * axialEnv * lateralLobe * sternalTrough * s;
      if (isFemale && p.chestVolume > 0.35) {
        baseX += signC * bustAmp * 0.18 * axialEnv * lateralLobe;
      }
    }

    // 2. Scapular Plates & Median Spinal Furrow on the Back (s < -0.15)
    if (s < -0.15 && u > 0.28 && u < 0.88) {
      const absC = Math.abs(c);
      const spineFurrow = Math.exp(-Math.pow(absC / 0.12, 2));
      const scapulaBlade = u > 0.56 ? Math.exp(-Math.pow((absC - 0.52) / 0.24, 2)) : 0;
      baseZ += m.heightM * 0.008 * (0.5 + 0.5 * p.muscularity) * spineFurrow; // inward furrow
      baseZ -= m.heightM * 0.009 * (0.4 + 0.6 * p.muscularity) * scapulaBlade * Math.sin(((u - 0.56) / 0.32) * Math.PI);
    }

    // 3. Gluteal Shelf & Fold on Lower Posterior Pelvis (u < 0.28, s < -0.1)
    if (s < -0.1 && u < 0.28) {
      const gluteU = u / 0.28;
      const gluteEnv = Math.sin(gluteU * Math.PI);
      const absC = Math.abs(c);
      const cheekLobe = Math.exp(-Math.pow((absC - 0.42) / 0.28, 2));
      const cleft = 1.0 - 0.55 * Math.exp(-Math.pow(absC / 0.10, 2));
      const gluteAmp = m.heightM * (isFemale ? 0.022 : 0.016) * (0.85 + 0.30 * p.muscularity + 0.20 * p.bodyFat);
      baseZ -= gluteAmp * gluteEnv * cheekLobe * cleft * Math.abs(s);
    }

    // 4. S-curve sagittal spine posture offset
    const lumbarCurve = Math.sin(u * Math.PI * 2) * m.heightM * -0.009;
    const hunchOffset = Math.pow(u, 1.7) * m.heightM * 0.12 * p.postureHunch;
    const centerZ = lumbarCurve + hunchOffset;

    const len = Math.hypot(baseX, baseZ) || 1e-6;
    return {
      x: baseX,
      z: baseZ + centerZ,
      nx: baseX / len,
      nz: baseZ / len,
      centerZ,
    };
  }

  if (region === 'neck') {
    const r = m.neckRadiusM * (1.08 - 0.14 * u);
    const rx = r * 0.96;
    const rz = r * 1.05;
    // Slight sternocleidomastoid anterior V-planes
    const scm = s > 0 ? 1 + 0.06 * Math.exp(-Math.pow((Math.abs(c) - 0.45) / 0.22, 2)) : 1;
    const x = rx * c * scm;
    const z = rz * s * scm;
    const len = Math.hypot(x, z) || 1e-6;
    return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
  }

  if (region === 'upperArmL' || region === 'upperArmR') {
    // u = 0 at shoulder, u = 0.5 at biceps/triceps belly, u = 1.0 at elbow condyles (matching foreArm u = 0)
    const deltoidCap = u < 0.42 ? Math.cos((u / 0.42) * Math.PI * 0.5) : 0;
    const belly = Math.sin(u * Math.PI);
    const elbowPinch = u > 0.75 ? (u - 0.75) / 0.25 : 0;
    const baseR =
      m.upperArmRadiusM * (1 - u) * (0.94 + 0.22 * deltoidCap) +
      m.foreArmRadiusM * u +
      m.upperArmRadiusM * 0.14 * belly * p.muscularity;
    // At elbow (u -> 1), wider epicondyles laterally (X) and flatter anteroposteriorly (Z) with olecranon spur
    const rx = baseR * (1.0 + 0.08 * elbowPinch);
    const rz = baseR * (1.0 + 0.10 * belly * p.muscularity - 0.06 * elbowPinch);
    const olecranon = s < -0.5 ? m.foreArmRadiusM * 0.12 * elbowPinch * Math.pow(Math.abs(s), 2) : 0;
    const x = rx * c;
    const z = rz * s - olecranon;
    const len = Math.hypot(x, z) || 1e-6;
    return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
  }

  if (region === 'foreArmL' || region === 'foreArmR') {
    // u = 0 at elbow (matching upperArm u = 1), u = 0.26 at brachioradialis peak, u = 1.0 at wrist styloids
    const belly = Math.sin(Math.min(1, u / 0.65) * Math.PI);
    const taper = 1.0 - 0.34 * Math.pow(u, 0.90);
    const elbowBlend = Math.max(0, 1 - u / 0.22);
    const baseR = m.foreArmRadiusM * taper * (1.0 + 0.16 * belly * p.muscularity);
    // Wrist flattens into an oval wider across radial/ulnar styloids
    const wristFlat = Math.pow(u, 1.6);
    const rx = baseR * (1.0 + 0.08 * elbowBlend + 0.22 * wristFlat);
    const rz = baseR * (1.0 - 0.06 * elbowBlend - 0.20 * wristFlat);
    const olecranon = s < -0.5 ? m.foreArmRadiusM * 0.12 * elbowBlend * Math.pow(Math.abs(s), 2) : 0;
    const x = rx * c;
    const z = rz * s - olecranon;
    const len = Math.hypot(x, z) || 1e-6;
    return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
  }

  if (region === 'thighL' || region === 'thighR') {
    // u = 0 at hip, u = 0.42 at mid-quadriceps, u = 1.0 at knee condyles/patella (matching shin u = 0)
    const quadSweep = Math.sin(u * Math.PI) * (0.12 + 0.14 * p.muscularity);
    const kneeCondyle = u > 0.78 ? (u - 0.78) / 0.22 : 0;
    const r = m.thighRadiusM * (1 - Math.pow(u, 1.12)) + m.kneeRadiusM * Math.pow(u, 1.12);
    const rx = r * (1.0 + 0.08 * quadSweep + 0.04 * kneeCondyle);
    const rz = r * (1.04 * (1 - u) + 0.96 * u + 0.12 * quadSweep * (s > 0 ? 1.2 : 0.9));
    const patellaCap = s > 0.5 ? m.kneeRadiusM * 0.14 * kneeCondyle * Math.pow(s, 3) : 0;
    const x = rx * c;
    const z = rz * s + patellaCap;
    const len = Math.hypot(x, z) || 1e-6;
    return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
  }

  if (region === 'shinL' || region === 'shinR') {
    // u = 0 at knee (matching thigh u = 1), u = 0.34 at gastrocnemius calf peak, u = 1.0 at ankle malleoli
    const calfBulge = Math.sin(Math.min(1, u / 0.68) * Math.PI);
    const achillesPinch = u > 0.65 ? (u - 0.65) / 0.35 : 0;
    const malleolusFlare = u > 0.86 ? (u - 0.86) / 0.14 : 0;
    const kneeCarry = Math.max(0, 1 - u / 0.24);
    const r =
      m.kneeRadiusM * (1 - u) +
      m.ankleRadiusM * u +
      (m.calfRadiusM - m.kneeRadiusM * 0.72) * calfBulge * (0.85 + 0.30 * p.muscularity);
    const rx = r * (0.94 + 0.10 * kneeCarry + 0.24 * malleolusFlare);
    // Anterior tibial crest (shinbone ridge) at s > 0, gastrocnemius belly at s < 0
    const rz = r * (s < 0 ? 0.96 + 0.26 * calfBulge - 0.14 * achillesPinch : 0.96);
    const patellaCap = s > 0.5 ? m.kneeRadiusM * 0.14 * kneeCarry * Math.pow(s, 3) : 0;
    const x = rx * c;
    const z = rz * s + patellaCap;
    const len = Math.hypot(x, z) || 1e-6;
    return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
  }

  // Centaur equine barrel cross-section (u = 0 at withers/chest, u = 1 at croup)
  const barrelMid = Math.sin(u * Math.PI);
  const rx = m.hipWidthM * (0.72 + 0.18 * barrelMid);
  const rz = m.hipDepthM * (0.82 + 0.22 * barrelMid);
  const x = rx * c;
  const z = rz * s;
  const len = Math.hypot(x, z) || 1e-6;
  return { x, z, nx: x / len, nz: z / len, centerZ: 0 };
}

/**
 * Evaluates a garment or armor cross-section over `region` at `(u, theta)` that:
 *   1. Includes cumulative radial thickness from all underlying active layers in
 *      `contract.layerClearance`, plus `extraEaseM` (garment ease/slack).
 *   2. Applies **convex bridging** (`bridgeStrength in [0, 1]`) across skin
 *      concavities (such as the sternal cleft between breasts, the spinal furrow,
 *      and the gluteal cleft) so woven fabric, mail, and plate armor form a smooth
 *      structural shell over body peaks rather than shrink-wrapping into crevices.
 */
export function sampleLayerCrossSection(
  contract: AnatomicalContract,
  region: CrossSectionRegionId,
  u: number,
  theta: number,
  upToLayer: GarmentLayerId,
  extraEaseM = 0.004,
  bridgeStrength = 0.85,
): { x: number; z: number; nx: number; nz: number; centerZ: number } {
  const base = sampleBodyCrossSection(contract, region, u, theta);

  // Sum cumulative thickness of all layers strictly below `upToLayer`
  const zone: AnatomicalZoneId =
    region === 'torso'
      ? u > 0.52
        ? 'upperChest'
        : u > 0.22
          ? 'lowerTorso'
          : 'pelvis'
      : region === 'neck'
        ? 'neck'
        : region.startsWith('upperArm')
          ? 'upperArms'
          : region.startsWith('foreArm')
            ? 'forearms'
            : region.startsWith('thigh')
              ? 'thighs'
              : 'shins';

  const layerIdx = GARMENT_LAYER_ORDER.indexOf(upToLayer);
  let underThickness = 0;
  for (let i = 0; i < layerIdx; i++) {
    const lid = GARMENT_LAYER_ORDER[i];
    if (region === 'torso') {
      // Smooth continuous thickness envelope across pelvis -> lowerTorso -> upperChest
      const tUpper = contract.layerClearance.upperChest[lid] || 0;
      const tLower = contract.layerClearance.lowerTorso[lid] || 0;
      const tPelvis = contract.layerClearance.pelvis[lid] || 0;
      const wUpper = Math.max(0, Math.min(1, (u - 0.38) / 0.24));
      const wPelvis = Math.max(0, Math.min(1, (0.30 - u) / 0.22));
      const wLower = Math.max(0, 1 - wUpper - wPelvis);
      const blended = tUpper * wUpper + tLower * wLower + tPelvis * wPelvis;
      underThickness += Math.max(blended, tUpper * (u > 0.28 ? 1 : 0), tLower * (u > 0.14 ? 1 : 0));
    } else {
      underThickness += contract.layerClearance[zone][lid] || 0;
    }
  }

  let localX = base.x;
  let localZ = base.z - base.centerZ;

  // Convex bridging across anterior/posterior concavities on the torso
  if (region === 'torso' && bridgeStrength > 0) {
    const leftPeak = sampleBodyCrossSection(contract, region, u, Math.PI * 0.34);
    const backPeak = sampleBodyCrossSection(contract, region, u, Math.PI * 1.34);
    const maxFrontZ = leftPeak.z - leftPeak.centerZ;
    const minBackZ = backPeak.z - backPeak.centerZ;

    const s = Math.sin(theta);
    const c = Math.cos(theta);
    // Bridge sternal cleavage trough between bilateral chest peaks
    if (s > 0.35 && Math.abs(c) < 0.46) {
      const bridgeFactor = (1 - Math.abs(c) / 0.46) * bridgeStrength;
      const targetZ = maxFrontZ * (0.98 + 0.04 * Math.sin(theta));
      if (targetZ > localZ) {
        localZ = localZ * (1 - bridgeFactor) + targetZ * bridgeFactor;
      }
    }
    // Bridge median spinal / gluteal furrow on the back
    if (s < -0.35 && Math.abs(c) < 0.42) {
      const bridgeFactor = (1 - Math.abs(c) / 0.42) * bridgeStrength;
      const targetZ = minBackZ * 0.98;
      if (targetZ < localZ) {
        localZ = localZ * (1 - bridgeFactor) + targetZ * bridgeFactor;
      }
    }
  }

  const r = Math.hypot(localX, localZ) || 1e-6;
  const totalOffset = underThickness + extraEaseM;
  const scale = (r + totalOffset) / r;

  const outX = localX * scale;
  const outZ = localZ * scale;
  const outLen = Math.hypot(outX, outZ) || 1e-6;

  return {
    x: outX,
    z: outZ + base.centerZ,
    nx: outX / outLen,
    nz: outZ / outLen,
    centerZ: base.centerZ,
  };
}

// ============================================================================
// COLLIDER DERIVATION & LAYER CLEARANCE UPDATES
// ============================================================================

/**
 * Registers or updates a garment/armor layer's radial thickness across the
 * specified anatomical zones and refreshes the contract's derived collision
 * capsules so outer garments and draped cloth automatically collide against the
 * updated wardrobe stack.
 */
export function registerLayerThickness(
  contract: AnatomicalContract,
  layer: GarmentLayerId,
  zones: readonly AnatomicalZoneId[],
  thicknessM: number,
): void {
  for (const zone of zones) {
    contract.layerClearance[zone][layer] = Math.max(
      contract.layerClearance[zone][layer] || 0,
      thicknessM,
    );
  }
  contract.colliders = buildContractColliders(contract);
}

/** Clears all non-skin layer thicknesses and rebuilds colliders. */
export function resetLayerClearance(contract: AnatomicalContract): void {
  for (const zone of ALL_ANATOMICAL_ZONES) {
    for (const layer of GARMENT_LAYER_ORDER) {
      contract.layerClearance[zone][layer] = 0;
    }
  }
  contract.colliders = buildContractColliders(contract);
}

/** Sums total worn thickness (in meters) across all layers on `zone`. */
export function getZoneTotalLayerThickness(
  contract: AnatomicalContract,
  zone: AnatomicalZoneId,
): number {
  let sum = 0;
  for (const layer of GARMENT_LAYER_ORDER) {
    sum += contract.layerClearance[zone][layer] || 0;
  }
  return sum;
}

/**
 * Derives runtime collision capsules from the authoritative landmarks,
 * measurements, and active layer clearance stack.
 */
export function buildContractColliders(
  contract: AnatomicalContract,
): AnatomicalColliderCapsule[] {
  const { landmarks: lm, measurements: m, jointMap } = contract;
  const pad = (zone: AnatomicalZoneId) => getZoneTotalLayerThickness(contract, zone);

  const capsules: AnatomicalColliderCapsule[] = [
    {
      id: 'pelvis',
      boneName: 'hips',
      a: v3(-m.hipWidthM * 0.22, lm.pubicSymphysis[1], 0),
      b: v3(m.hipWidthM * 0.22, lm.iliacCrestL[1], 0),
      radius: Math.max(m.hipWidthM, m.hipDepthM) * 0.34 + pad('pelvis'),
      zone: 'pelvis',
    },
    {
      id: 'abdomen',
      boneName: 'spine',
      a: v3(0, lm.iliacCrestL[1], 0),
      b: v3(0, lm.xiphoid[1], lm.xiphoid[2] * 0.4),
      radius: Math.max(m.waistWidthM, m.waistDepthM) * 0.36 + pad('lowerTorso'),
      zone: 'lowerTorso',
    },
    {
      id: 'thorax',
      boneName: 'chest',
      a: v3(-m.chestWidthM * 0.16, lm.xiphoid[1], lm.xiphoid[2] * 0.5),
      b: v3(m.chestWidthM * 0.16, lm.suprasternalNotch[1], lm.suprasternalNotch[2] * 0.5),
      radius: Math.max(m.chestWidthM, m.chestDepthM) * 0.36 + pad('upperChest'),
      zone: 'upperChest',
    },
    {
      id: 'cranium',
      boneName: 'head',
      a: lm.chinGnathion,
      b: lm.cranialVertex,
      radius: m.heightM * 0.068 * contract.params.headScale + pad('cranium'),
      zone: 'cranium',
    },
  ];

  for (const side of ['L', 'R'] as const) {
    const sh = jointMap[`upperArm.${side}`]?.worldPos;
    const el = jointMap[`foreArm.${side}`]?.worldPos;
    const wr = jointMap[`hand.${side}`]?.worldPos;
    const th = jointMap[`thigh.${side}`]?.worldPos;
    const kn = jointMap[`shin.${side}`]?.worldPos;
    const an = jointMap[`foot.${side}`]?.worldPos;

    if (sh && el) {
      capsules.push({
        id: `upperArm.${side}`,
        boneName: `upperArm.${side}`,
        a: sh,
        b: el,
        radius: m.upperArmRadiusM + pad('upperArms'),
        zone: 'upperArms',
      });
    }
    if (el && wr) {
      capsules.push({
        id: `foreArm.${side}`,
        boneName: `foreArm.${side}`,
        a: el,
        b: wr,
        radius: m.foreArmRadiusM + pad('forearms'),
        zone: 'forearms',
      });
    }
    if (th && kn) {
      capsules.push({
        id: `thigh.${side}`,
        boneName: `thigh.${side}`,
        a: th,
        b: kn,
        radius: m.thighRadiusM + pad('thighs'),
        zone: 'thighs',
      });
    }
    if (kn && an) {
      capsules.push({
        id: `shin.${side}`,
        boneName: `shin.${side}`,
        a: kn,
        b: an,
        radius: m.calfRadiusM + pad('shins'),
        zone: 'shins',
      });
    }
  }

  return capsules;
}
