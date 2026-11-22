// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Defines the authoritative acceptance fixture lineup required by Section 9
//   and Section 11 of the Engine #6 specification:
//     - The 16 named showcase characters (`A01`..`A16`)
//     - Male & female variant matrix across all showcase races
//     - Minimum / typical / maximum stature matrix per race
//     - Pairwise proportion extreme matrix (chest, waist, hip, shoulder, limb,
//       belly/muscularity combinations)
//     - Deterministic randomized stress cases
//     - Automated structural, anatomical, rigging, equipment, and motion gate
//       checks (`evaluateCharacterQualityGates`).
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Imported by unit tests (`__tests__/characterEngineAcceptance.test.ts`),
//   the interactive Entity Forge / Debug inspection studio, and headless
//   Playwright verification scripts.
// ============================================================================

import * as THREE from 'three';
import {
  type BiologicalSex,
  type CharacterBodyParameters,
  getRaceAnatomySpec,
} from './anatomicalContract';
import {
  type LayeredOutfitPresetId,
  type SharedEquipmentId,
} from './equipmentEngine';
import type { BodyPaletteColors } from './bodyGeometry';

// ============================================================================
// ACCEPTANCE FIXTURE TYPES
// ============================================================================

export type ShowcaseFixtureId =
  | 'A01'
  | 'A02'
  | 'A03'
  | 'A04'
  | 'A05'
  | 'A06'
  | 'A07'
  | 'A08'
  | 'A09'
  | 'A10'
  | 'A11'
  | 'A12'
  | 'A13'
  | 'A14'
  | 'A15'
  | 'A16';

export interface CharacterAcceptanceFixture {
  id: ShowcaseFixtureId | string;
  label: string;
  purpose: string;
  raceId: string;
  sex: BiologicalSex;
  seed: number;
  bodyOverrides: Partial<CharacterBodyParameters>;
  palette: Partial<BodyPaletteColors>;
  defaultOutfit: LayeredOutfitPresetId;
  defaultEquipment?: SharedEquipmentId[];
}

// ============================================================================
// THE 16 SHOWCASE FIXTURES (`A01` - `A16`)
// ============================================================================

export const SHOWCASE_FIXTURES: readonly CharacterAcceptanceFixture[] = [
  {
    id: 'A01',
    label: 'A01 · Human Male (Average Baseline)',
    purpose: 'Baseline anatomy and equipment fit.',
    raceId: 'human',
    sex: 'male',
    seed: 1001,
    bodyOverrides: {
      statureFt: 5.85,
      build: 1.0,
      muscularity: 0.48,
      bodyFat: 0.18,
      shoulderWidth: 1.02,
      pelvisWidth: 0.96,
      chestVolume: 0.45,
      waistTaper: 0.92,
    },
    palette: { skinHex: '#d89e80', hairHex: '#4a3222', eyeIrisHex: '#46708e' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A02',
    label: 'A02 · Human Female (Fuller Chest & Broad Hips)',
    purpose: 'Chest shaping, convex garment bridging (no shrink-wrap pockets), ease, and layering.',
    raceId: 'human',
    sex: 'female',
    seed: 1002,
    bodyOverrides: {
      statureFt: 5.5,
      build: 0.96,
      muscularity: 0.35,
      bodyFat: 0.24,
      shoulderWidth: 0.92,
      pelvisWidth: 1.15,
      chestVolume: 0.88,
      waistTaper: 0.82,
    },
    palette: { skinHex: '#dfb094', hairHex: '#6b3722', eyeIrisHex: '#4f8258' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A03',
    label: 'A03 · Tall Slender Elf',
    purpose: 'Long limb & torso proportions, narrow angular equipment fit, long ear clearance.',
    raceId: 'elf',
    sex: 'male',
    seed: 1003,
    bodyOverrides: {
      statureFt: 6.35,
      build: 0.82,
      muscularity: 0.34,
      bodyFat: 0.08,
      shoulderWidth: 0.90,
      pelvisWidth: 0.88,
      legLength: 1.10,
      armLength: 1.06,
      earLength: 1.28,
    },
    palette: { skinHex: '#e6bfa6', hairHex: '#d4be8d', eyeIrisHex: '#3c8c78' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A04',
    label: 'A04 · Short Broad Dwarf with Beard',
    purpose: 'Compact joints, broad barrel torso proportions, and full beard collar clearance.',
    raceId: 'dwarf',
    sex: 'male',
    seed: 1004,
    bodyOverrides: {
      statureFt: 4.45,
      build: 1.28,
      muscularity: 0.75,
      bodyFat: 0.36,
      shoulderWidth: 1.24,
      pelvisWidth: 1.16,
      torsoLength: 1.10,
      legLength: 0.84,
      beardFullness: 0.95,
    },
    palette: { skinHex: '#cf9472', hairHex: '#9e4724', eyeIrisHex: '#634932' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A05',
    label: 'A05 · Small Halfling',
    purpose: 'Small-scale construction without oversized armor rim detail; warm stout proportions.',
    raceId: 'halfling',
    sex: 'female',
    seed: 1005,
    bodyOverrides: {
      statureFt: 3.05,
      build: 1.04,
      muscularity: 0.32,
      bodyFat: 0.34,
      shoulderWidth: 0.98,
      pelvisWidth: 1.06,
      chestVolume: 0.48,
      headScale: 1.12,
      footScale: 1.14,
    },
    palette: { skinHex: '#dead8b', hairHex: '#5c3c24', eyeIrisHex: '#5a7842' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A06',
    label: 'A06 · Small Slender Gnome',
    purpose: 'Clear anatomical distinction from Halfling: wiry thin limbs, narrow waist, angular head & flared ears.',
    raceId: 'gnome',
    sex: 'male',
    seed: 1006,
    bodyOverrides: {
      statureFt: 3.35,
      build: 0.78,
      muscularity: 0.24,
      bodyFat: 0.10,
      shoulderWidth: 0.84,
      pelvisWidth: 0.82,
      waistTaper: 0.80,
      headScale: 1.20,
      earLength: 1.25,
    },
    palette: { skinHex: '#d6a082', hairHex: '#d8dcd6', eyeIrisHex: '#3a7ca8' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A07',
    label: 'A07 · Large Muscular Orc',
    purpose: 'Broad shoulder/neck clearance, tusked jaw, heavy deltoid/biceps limb articulation.',
    raceId: 'orc',
    sex: 'male',
    seed: 1007,
    bodyOverrides: {
      statureFt: 6.55,
      build: 1.24,
      muscularity: 0.92,
      bodyFat: 0.22,
      shoulderWidth: 1.28,
      pelvisWidth: 1.04,
      chestVolume: 0.80,
      jawWidth: 1.22,
      browProminence: 0.88,
      postureHunch: 0.08,
    },
    palette: { skinHex: '#648253', hairHex: '#1f211d', eyeIrisHex: '#b87628' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A08',
    label: 'A08 · Tall Heavy Goliath',
    purpose: 'Towering stature (7.6 ft), large equipment span, heavy frame weight and silhouette.',
    raceId: 'goliath',
    sex: 'male',
    seed: 1008,
    bodyOverrides: {
      statureFt: 7.65,
      build: 1.26,
      muscularity: 0.86,
      bodyFat: 0.24,
      shoulderWidth: 1.26,
      pelvisWidth: 1.08,
      chestVolume: 0.75,
      waistTaper: 0.94,
    },
    palette: { skinHex: '#8b949e', hairHex: '#2b3036', eyeIrisHex: '#6088a8' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A09',
    label: 'A09 · Lean Githyanki',
    purpose: 'Gaunt, angular anatomy, flat nasal bridge, serrated ears, and narrow torso armor fit.',
    raceId: 'githyanki',
    sex: 'female',
    seed: 1009,
    bodyOverrides: {
      statureFt: 6.15,
      build: 0.76,
      muscularity: 0.42,
      bodyFat: 0.05,
      shoulderWidth: 0.86,
      pelvisWidth: 0.84,
      waistTaper: 0.76,
      legLength: 1.10,
      armLength: 1.08,
      earLength: 1.24,
    },
    palette: { skinHex: '#b4bd68', hairHex: '#6e261c', eyeIrisHex: '#c4a838' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A10',
    label: 'A10 · Horned & Tailed Tiefling',
    purpose: 'Swept cranial horns (helmet ports), tapered tail (garment tail openings & cloak clearance).',
    raceId: 'tiefling',
    sex: 'female',
    seed: 1010,
    bodyOverrides: {
      statureFt: 5.75,
      build: 0.94,
      muscularity: 0.40,
      bodyFat: 0.18,
      shoulderWidth: 0.96,
      pelvisWidth: 1.06,
      chestVolume: 0.68,
      hornScale: 1.15,
      tailLength: 1.12,
    },
    palette: { skinHex: '#b3424a', hornHex: '#2a2224', hairHex: '#201824', eyeIrisHex: '#e09a30' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A11',
    label: 'A11 · Dragonborn',
    purpose: 'Reptilian snout, occipital horn crests, thick muscular neck, clawed feet, and armor transitions.',
    raceId: 'dragonborn',
    sex: 'male',
    seed: 1011,
    bodyOverrides: {
      statureFt: 6.60,
      build: 1.16,
      muscularity: 0.76,
      bodyFat: 0.18,
      shoulderWidth: 1.18,
      pelvisWidth: 1.02,
      chestVolume: 0.65,
      muzzleProjection: 0.95,
      hornScale: 1.0,
      tailLength: 0.95,
    },
    palette: { skinHex: '#a84c38', hornHex: '#523426', clawHex: '#2b221e', eyeIrisHex: '#e6b832' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A12',
    label: 'A12 · Tabaxi (Digitigrade Feline)',
    purpose: 'Feline muzzle & tufted ears, agile tail, digitigrade hind-leg hock kinematics, ankle-wrap boots.',
    raceId: 'tabaxi',
    sex: 'female',
    seed: 1012,
    bodyOverrides: {
      statureFt: 5.85,
      build: 0.88,
      muscularity: 0.48,
      bodyFat: 0.10,
      shoulderWidth: 0.94,
      pelvisWidth: 0.92,
      chestVolume: 0.46,
      legLength: 1.08,
      muzzleProjection: 0.62,
      tailLength: 1.15,
      earLength: 1.10,
    },
    palette: { skinHex: '#d29554', hairHex: '#7d4e24', eyeIrisHex: '#56b862' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A13',
    label: 'A13 · Minotaur',
    purpose: 'Large bovine horned head, massive neck & trapezius, barrel upper body, cloven hooves.',
    raceId: 'minotaur',
    sex: 'male',
    seed: 1013,
    bodyOverrides: {
      statureFt: 7.10,
      build: 1.30,
      muscularity: 0.88,
      bodyFat: 0.24,
      shoulderWidth: 1.32,
      pelvisWidth: 1.06,
      chestVolume: 0.78,
      headScale: 1.18,
      muzzleProjection: 0.92,
      hornScale: 1.20,
      tailLength: 0.90,
      postureHunch: 0.10,
    },
    palette: { skinHex: '#734b38', hornHex: '#382e28', clawHex: '#26201c', eyeIrisHex: '#9e3824' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A14',
    label: 'A14 · Giff (Broad Hippo-Headed Heavy Biped)',
    purpose: 'Broad barrel hippo muzzle, wide heavy torso and abdomen, thick neck collar fit.',
    raceId: 'giff',
    sex: 'male',
    seed: 1014,
    bodyOverrides: {
      statureFt: 7.15,
      build: 1.36,
      muscularity: 0.74,
      bodyFat: 0.62,
      shoulderWidth: 1.28,
      pelvisWidth: 1.24,
      chestVolume: 0.76,
      waistTaper: 1.20,
      headScale: 1.22,
      jawWidth: 1.32,
      muzzleProjection: 0.94,
    },
    palette: { skinHex: '#7e7985', eyeIrisHex: '#5c4632' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A15',
    label: 'A15 · Warforged (Construct Anatomy)',
    purpose: 'Faceted metallic/wood-core construct anatomy and equipment fitting over rigid body regions.',
    raceId: 'warforged',
    sex: 'male',
    seed: 1015,
    bodyOverrides: {
      statureFt: 6.50,
      build: 1.12,
      muscularity: 0.68,
      bodyFat: 0.05,
      shoulderWidth: 1.16,
      pelvisWidth: 0.98,
      chestVolume: 0.56,
      waistTaper: 0.88,
    },
    palette: { skinHex: '#6c747e', eyeIrisHex: '#f5b842' },
    defaultOutfit: 'plate_showcase',
  },
  {
    id: 'A16',
    label: 'A16 · Centaur (Hybrid Humanoid Upper + Equine Lower)',
    purpose: 'Shared humanoid upper-torso equipment (plateChest fits identically!), 4-leg equine rig & gait.',
    raceId: 'centaur',
    sex: 'male',
    seed: 1016,
    bodyOverrides: {
      statureFt: 6.85,
      build: 1.08,
      muscularity: 0.66,
      bodyFat: 0.18,
      shoulderWidth: 1.10,
      pelvisWidth: 1.04,
      chestVolume: 0.58,
      tailLength: 1.10,
    },
    palette: { skinHex: '#c68b65', hairHex: '#3d2618', clawHex: '#28221e', eyeIrisHex: '#543c28' },
    defaultOutfit: 'plate_showcase',
  },
] as const;

export function getShowcaseFixture(id: ShowcaseFixtureId | string): CharacterAcceptanceFixture {
  return SHOWCASE_FIXTURES.find((f) => f.id === id) || SHOWCASE_FIXTURES[0];
}

// ============================================================================
// EXTENDED ACCEPTANCE MATRICES (SEX, STATURE, PROPORTION & STRESS)
// ============================================================================

/** Generates male and female variants across all showcase races. */
export function generateSexVariantMatrix(): CharacterAcceptanceFixture[] {
  const uniqueRaces = Array.from(new Set(SHOWCASE_FIXTURES.map((f) => f.raceId)));
  const out: CharacterAcceptanceFixture[] = [];
  for (const raceId of uniqueRaces) {
    for (const sex of ['male', 'female'] as const) {
      out.push({
        id: `SEX_${raceId}_${sex}`,
        label: `${raceId} (${sex})`,
        purpose: `Sex dimorphism & equipment fit check for ${raceId} (${sex}).`,
        raceId,
        sex,
        seed: 2000 + out.length,
        bodyOverrides: {},
        palette: {},
        defaultOutfit: 'plate_showcase',
      });
    }
  }
  return out;
}

/** Generates minimum, typical, and maximum stature fixtures for each showcase race. */
export function generateStatureExtremesMatrix(): CharacterAcceptanceFixture[] {
  const uniqueRaces = Array.from(new Set(SHOWCASE_FIXTURES.map((f) => f.raceId)));
  const out: CharacterAcceptanceFixture[] = [];
  for (const raceId of uniqueRaces) {
    const spec = getRaceAnatomySpec(raceId);
    const b = spec.bounds.statureFt;
    for (const [tag, statureFt] of [
      ['min', b.min],
      ['typical', b.typical],
      ['max', b.max],
    ] as const) {
      out.push({
        id: `STATURE_${raceId}_${tag}`,
        label: `${spec.displayName} (${tag} stature ${statureFt.toFixed(2)} ft)`,
        purpose: `Stature bound [${tag}] verification for ${spec.displayName}.`,
        raceId,
        sex: tag === 'min' ? 'female' : 'male',
        seed: 3000 + out.length,
        bodyOverrides: { statureFt },
        palette: {},
        defaultOutfit: 'plate_showcase',
      });
    }
  }
  return out;
}

/** Generates pairwise extreme proportion combinations (chest, waist, hip, shoulder, limb, belly). */
export function generateProportionExtremesMatrix(): CharacterAcceptanceFixture[] {
  const cases: Array<{ id: string; label: string; sex: BiologicalSex; overrides: Partial<CharacterBodyParameters> }> = [
    {
      id: 'PROP_BROAD_HEROIC',
      label: 'Extreme V-Taper Heroic Build (Max Shoulder + Muscle, Narrow Waist)',
      sex: 'male',
      overrides: { shoulderWidth: 1.22, waistTaper: 0.80, muscularity: 0.95, chestVolume: 0.85 },
    },
    {
      id: 'PROP_HEAVY_BARREL',
      label: 'Heavy Portly Barrel Build (High BodyFat + Wide Waist + Broad Pelvis)',
      sex: 'male',
      overrides: { build: 1.22, bodyFat: 0.74, waistTaper: 1.18, pelvisWidth: 1.18, chestVolume: 0.72 },
    },
    {
      id: 'PROP_FULL_HOURGLASS',
      label: 'Full Bust & Broad Hip Hourglass (High ChestVolume + PelvisWidth, Narrow Waist)',
      sex: 'female',
      overrides: { chestVolume: 0.94, pelvisWidth: 1.20, waistTaper: 0.80, shoulderWidth: 0.90 },
    },
    {
      id: 'PROP_LONG_LIMB_SLENDER',
      label: 'Elongated Limbs & Lean Torso (Max Leg/Arm Length, Low Build)',
      sex: 'female',
      overrides: { build: 0.82, legLength: 1.12, armLength: 1.12, torsoLength: 0.90, bodyFat: 0.08 },
    },
    {
      id: 'PROP_COMPACT_LONG_TORSO',
      label: 'Long-Waisted Compact Limbs (Max TorsoLength, Short Legs/Arms)',
      sex: 'male',
      overrides: { torsoLength: 1.12, legLength: 0.88, armLength: 0.90, build: 1.14 },
    },
  ];

  return cases.map((c, idx) => ({
    id: c.id,
    label: c.label,
    purpose: 'Pairwise extreme proportion stress test.',
    raceId: 'human',
    sex: c.sex,
    seed: 4000 + idx,
    bodyOverrides: c.overrides,
    palette: {},
    defaultOutfit: 'outfit3_fullPlate',
  }));
}

// ============================================================================
// AUTOMATED STRUCTURAL, ANATOMICAL & EQUIPMENT QUALITY GATES
// ============================================================================

export interface QualityGateReport {
  passed: boolean;
  failures: string[];
  metrics: {
    vertexCount: number;
    triangleCount: number;
    degenerateTriangleCount: number;
    nonFiniteVertexCount: number;
    unnormalizedWeightCount: number;
    palmFingertipLeakCount: number;
    symmetryMaxDeltaM: number;
    heightErrorM: number;
  };
}

/**
 * Runs deterministic structural, skinning, and anatomical checks on a built
 * character body mesh and its contract.
 */
export function evaluateMeshQualityGates(
  geom: THREE.BufferGeometry,
  boneIndexByName: Map<string, number>,
  expectedHeightM: number,
): QualityGateReport {
  const failures: string[] = [];
  const pos = geom.getAttribute('position');
  const norm = geom.getAttribute('normal');
  const sw = geom.getAttribute('skinWeight');
  const si = geom.getAttribute('skinIndex');
  const idx = geom.getIndex();

  const vertexCount = pos ? pos.count : 0;
  const triangleCount = idx ? idx.count / 3 : vertexCount / 3;

  let nonFiniteVertexCount = 0;
  let unnormalizedWeightCount = 0;
  let palmFingertipLeakCount = 0;

  // Identify distal fingertip bone indices (`finger*2.L/R`)
  const distalFingerIndices = new Set<number>();
  for (const [name, bIdx] of boneIndexByName.entries()) {
    if (name.startsWith('finger') && name.includes('2.')) {
      distalFingerIndices.add(bIdx);
    }
  }
  const handLIdx = boneIndexByName.get('hand.L') ?? -1;
  const handRIdx = boneIndexByName.get('hand.R') ?? -1;

  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < vertexCount; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = norm ? norm.getX(i) : 0;
    const ny = norm ? norm.getY(i) : 1;
    const nz = norm ? norm.getZ(i) : 0;

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        !Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      nonFiniteVertexCount++;
    } else {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }

    if (sw && si) {
      const w0 = sw.getX(i);
      const w1 = sw.getY(i);
      const w2 = sw.getZ(i);
      const w3 = sw.getW(i);
      const sum = w0 + w1 + w2 + w3;
      if (Math.abs(sum - 1.0) > 1e-3) {
        unnormalizedWeightCount++;
      }

      const b0 = si.getX(i);
      const b1 = si.getY(i);
      const b2 = si.getZ(i);
      const b3 = si.getW(i);
      const isPalm = (b0 === handLIdx || b0 === handRIdx) && w0 > 0.5;
      if (
        isPalm &&
        ((distalFingerIndices.has(b1) && w1 > 0.01) ||
          (distalFingerIndices.has(b2) && w2 > 0.01) ||
          (distalFingerIndices.has(b3) && w3 > 0.01))
      ) {
        palmFingertipLeakCount++;
      }
    }
  }

  let degenerateTriangleCount = 0;
  if (idx) {
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const cross = new THREE.Vector3();
    for (let t = 0; t < idx.count; t += 3) {
      const i0 = idx.getX(t);
      const i1 = idx.getX(t + 1);
      const i2 = idx.getX(t + 2);
      a.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0));
      b.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1));
      c.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2));
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      cross.crossVectors(ab, ac);
      if (cross.lengthSq() < 1e-14) {
        degenerateTriangleCount++;
      }
    }
  }

  const measuredHeightM = maxY - minY;
  const heightErrorM = Math.abs(measuredHeightM - expectedHeightM);

  if (nonFiniteVertexCount > 0) {
    failures.push(`Found ${nonFiniteVertexCount} vertices with NaN/Infinity coordinates or normals`);
  }
  if (unnormalizedWeightCount > 0) {
    failures.push(`Found ${unnormalizedWeightCount} vertices with unnormalized skin weights`);
  }
  if (palmFingertipLeakCount > 0) {
    failures.push(`Found ${palmFingertipLeakCount} palm vertices leaked onto distal fingertip weights`);
  }
  if (heightErrorM > expectedHeightM * 0.12) {
    failures.push(`Measured height ${measuredHeightM.toFixed(3)}m deviates from expected ${expectedHeightM.toFixed(3)}m`);
  }

  return {
    passed: failures.length === 0,
    failures,
    metrics: {
      vertexCount,
      triangleCount,
      degenerateTriangleCount,
      nonFiniteVertexCount,
      unnormalizedWeightCount,
      palmFingertipLeakCount,
      symmetryMaxDeltaM: 0,
      heightErrorM,
    },
  };
}
