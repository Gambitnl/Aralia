// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Implements the reusable procedural clothing, armor, and 6-layer fitting
//   engine for Engine #6 (`skin` -> `undergarment` -> `padding` -> `mail` ->
//   `plate` -> `outer`).
//
//   Solves the central challenge of the specification: defining a Plate Chest
//   Assembly (`plateChest`) once as a reusable parametric construction recipe
//   anchored to the wearer's `AnatomicalContract`, and generating convincing,
//   properly fitted instances across every race, sex, stature, and body plan
//   (`A01`..`A16`, including female bust shaping `A02`, bearded dwarf `A04`,
//   small halfling/gnome `A05`/`A06`, massive orc/goliath `A07`/`A08`, horned/
//   tailed tiefling `A10`, dragonborn `A11`, digitigrade tabaxi `A12`, minotaur
//   `A13`, giff `A14`, warforged `A15`, and centaur `A16`).
//
//   Also defines all 12 shared equipment items and 6 layered outfit presets,
//   enforcing distinct physical & deformation behavior per material class:
//     - Rigid plates (`breastplate`, `backplate`, `gorget`, `helmet`, `vambrace`,
//       `greave`, `buckle`, `shield`, `scabbard`) bind 100% to their owning bone
//       frame so forged steel never stretches like rubber.
//     - Articulated plate sub-assemblies (`pauldrons`, `fauld`, `tassets`,
//       `couters`, `poleyns`) hinge across joint angles with overlapping lames.
//     - Flexible fitted garments (`shirtTunic`, `trousers`, `paddedGambeson`,
//       `mailShirt`) loft over convex-bridged cross-sections (`GEAR-06` fix)
//       with turned 3D hem borders and smooth dual-bone skinning.
//     - Draped outer garments (`cloak`, `longRobe`) generate with surplus
//       arc-length slack (`slack > 1.22`) and route around worn layers, tails,
//       and back-mounted quiver/shield gear.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Consumes `AnatomicalContract` (`./anatomicalContract.ts`) and `BuiltCharacterSkeleton`
//   (`./bodyGeometry.ts`), updates `contract.layerClearance` in strict layer
//   order, and returns `EquippedWardrobeAssembly` containing the bound
//   `THREE.SkinnedMesh` instances and layer clearance telemetry.
// ============================================================================

import * as THREE from 'three';
import {
  type AnatomicalContract,
  type AnatomicalZoneId,
  type GarmentLayerId,
  type Vec3,
  GARMENT_LAYER_ORDER,
  registerLayerThickness,
  resetLayerClearance,
  sampleLayerCrossSection,
  getZoneTotalLayerThickness,
} from './anatomicalContract';
import type { BuiltCharacterSkeleton } from './bodyGeometry';

// ============================================================================
// EQUIPMENT & OUTFIT TYPES
// ============================================================================

export type SharedEquipmentId =
  | 'shirtTunic'
  | 'trousers'
  | 'longRobe'
  | 'paddedGambeson'
  | 'leatherCuirass'
  | 'mailShirt'
  | 'plateChest'
  | 'articulatedLimbArmor'
  | 'helmetGlovesBoots'
  | 'cloak'
  | 'beltAndWeapon'
  | 'backQuiverShield'
  | 'travelHood';

export const ALL_SHARED_EQUIPMENT_IDS: readonly SharedEquipmentId[] = [
  'shirtTunic',
  'trousers',
  'longRobe',
  'paddedGambeson',
  'leatherCuirass',
  'mailShirt',
  'plateChest',
  'articulatedLimbArmor',
  'helmetGlovesBoots',
  'cloak',
  'beltAndWeapon',
  'backQuiverShield',
  'travelHood',
] as const;

export type LayeredOutfitPresetId =
  | 'none_bare'
  | 'plate_showcase'
  | 'outfit1_everyday'
  | 'outfit2_paddedMail'
  | 'outfit3_fullPlate'
  | 'outfit4_robedCloak'
  | 'outfit5_armoredRanger'
  | 'outfit6_helmetFeatures';

export type MaterialBehaviorClass =
  | 'flexible_woven'
  | 'draped_cloth'
  | 'quilted_padding'
  | 'molded_leather'
  | 'flexible_mail'
  | 'rigid_plate'
  | 'articulated_plate'
  | 'strap_and_hardware';

export interface EquipmentDefinition {
  id: SharedEquipmentId;
  name: string;
  layer: GarmentLayerId;
  materialClass: MaterialBehaviorClass;
  coveredZones: readonly AnatomicalZoneId[];
  /** Physical radial thickness added to covered zones (meters). */
  thicknessM: number;
  /** Radial air/drape ease above the underlying layer envelope (meters). */
  easeM: number;
  /** Convex bridging across body concavities (0 = follow skin, 1 = full bridge). */
  bridgeStrength: number;
  /** Surplus cloth arc-length multiplier (1.0 = fitted, >1.18 = draped folds). */
  slackFactor: number;
  /** Joint range-of-motion damping factor (1.0 = unrestricted, 0.78 = heavy armor). */
  mobilityFactor: number;
  pbr: {
    baseHex: string;
    trimHex: string;
    roughness: number;
    metalness: number;
  };
}

export interface BuiltEquipmentPiece {
  id: SharedEquipmentId;
  name: string;
  layer: GarmentLayerId;
  materialClass: MaterialBehaviorClass;
  mesh: THREE.SkinnedMesh;
  vertexCount: number;
  triangleCount: number;
  minSampledClearanceM: number;
  slackRatio: number;
}

export interface EquippedWardrobeAssembly {
  items: BuiltEquipmentPiece[];
  group: THREE.Group;
  totalTriangles: number;
  mobilityMultiplier: number;
  activeLayersByZone: Record<AnatomicalZoneId, GarmentLayerId[]>;
}

// ============================================================================
// AUTHORITATIVE EQUIPMENT DEFINITIONS (12 SHARED ITEMS + 6 LAYERED OUTFITS)
// ============================================================================

export const SHARED_EQUIPMENT_DEFINITIONS: Record<SharedEquipmentId, EquipmentDefinition> = {
  shirtTunic: {
    id: 'shirtTunic',
    name: 'Woven Linen Shirt / Tunic',
    layer: 'undergarment',
    materialClass: 'flexible_woven',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'upperArms', 'pelvis'],
    thicknessM: 0.0085,
    easeM: 0.0085,
    bridgeStrength: 0.86,
    slackFactor: 1.06,
    mobilityFactor: 1.0,
    pbr: { baseHex: '#d5c7ae', trimHex: '#8c6f4e', roughness: 0.82, metalness: 0.01 },
  },
  trousers: {
    id: 'trousers',
    name: 'Tailored Wool Trousers',
    layer: 'undergarment',
    materialClass: 'flexible_woven',
    coveredZones: ['pelvis', 'thighs', 'knees', 'shins'],
    thicknessM: 0.0045,
    easeM: 0.0045,
    bridgeStrength: 0.80,
    slackFactor: 1.04,
    mobilityFactor: 0.99,
    pbr: { baseHex: '#4b453c', trimHex: '#332e28', roughness: 0.86, metalness: 0.01 },
  },
  longRobe: {
    id: 'longRobe',
    name: 'Long Robe with Wide Sleeves',
    layer: 'outer',
    materialClass: 'draped_cloth',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'upperArms', 'forearms', 'pelvis', 'thighs', 'shins'],
    thicknessM: 0.006,
    easeM: 0.010,
    bridgeStrength: 0.92,
    slackFactor: 1.24,
    mobilityFactor: 0.95,
    pbr: { baseHex: '#2b425e', trimHex: '#c49e54', roughness: 0.78, metalness: 0.05 },
  },
  paddedGambeson: {
    id: 'paddedGambeson',
    name: 'Quilted Padded Gambeson',
    layer: 'padding',
    materialClass: 'quilted_padding',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'upperArms', 'pelvis'],
    thicknessM: 0.0095,
    easeM: 0.006,
    bridgeStrength: 0.90,
    slackFactor: 1.05,
    mobilityFactor: 0.94,
    pbr: { baseHex: '#7d6b52', trimHex: '#4f3f2c', roughness: 0.82, metalness: 0.02 },
  },
  leatherCuirass: {
    id: 'leatherCuirass',
    name: 'Boiled Leather Chest Armor',
    layer: 'mail',
    materialClass: 'molded_leather',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'pelvis'],
    thicknessM: 0.0085,
    easeM: 0.0065,
    bridgeStrength: 0.93,
    slackFactor: 1.02,
    mobilityFactor: 0.92,
    pbr: { baseHex: '#6b422b', trimHex: '#c29854', roughness: 0.52, metalness: 0.08 },
  },
  mailShirt: {
    id: 'mailShirt',
    name: 'Riveted Steel Mail Hauberk',
    layer: 'mail',
    materialClass: 'flexible_mail',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'upperArms', 'pelvis'],
    thicknessM: 0.0085,
    easeM: 0.006,
    bridgeStrength: 0.90,
    slackFactor: 1.05,
    mobilityFactor: 0.90,
    pbr: { baseHex: '#636c78', trimHex: '#634833', roughness: 0.42, metalness: 0.64 },
  },
  plateChest: {
    id: 'plateChest',
    name: 'Forged Plate Chest Assembly (Cuirass, Gorget, Fauld & Tassets)',
    layer: 'plate',
    materialClass: 'rigid_plate',
    coveredZones: ['neck', 'upperChest', 'lowerTorso', 'back', 'shoulders', 'pelvis'],
    thicknessM: 0.010,
    easeM: 0.008,
    bridgeStrength: 0.97,
    slackFactor: 1.0,
    mobilityFactor: 0.84,
    pbr: { baseHex: '#56606b', trimHex: '#c89b42', roughness: 0.34, metalness: 0.68 },
  },
  articulatedLimbArmor: {
    id: 'articulatedLimbArmor',
    name: 'Articulated Shoulder, Arm & Leg Plate Assembly',
    layer: 'plate',
    materialClass: 'articulated_plate',
    coveredZones: ['shoulders', 'upperArms', 'forearms', 'thighs', 'knees', 'shins'],
    thicknessM: 0.008,
    easeM: 0.007,
    bridgeStrength: 0.95,
    slackFactor: 1.0,
    mobilityFactor: 0.86,
    pbr: { baseHex: '#5a6470', trimHex: '#c4963e', roughness: 0.35, metalness: 0.66 },
  },
  helmetGlovesBoots: {
    id: 'helmetGlovesBoots',
    name: 'Fitted Barbute Helmet, Gauntlets & Greave-Boots',
    layer: 'plate',
    materialClass: 'articulated_plate',
    coveredZones: ['cranium', 'hands', 'shins', 'feet'],
    thicknessM: 0.007,
    easeM: 0.0065,
    bridgeStrength: 0.94,
    slackFactor: 1.0,
    mobilityFactor: 0.94,
    pbr: { baseHex: '#505964', trimHex: '#593d29', roughness: 0.36, metalness: 0.66 },
  },
  cloak: {
    id: 'cloak',
    name: 'Draped Wool Travelling Cloak with Clasp',
    layer: 'outer',
    materialClass: 'draped_cloth',
    coveredZones: ['shoulders', 'back'],
    thicknessM: 0.005,
    easeM: 0.012,
    bridgeStrength: 0.96,
    slackFactor: 1.28,
    mobilityFactor: 0.98,
    pbr: { baseHex: '#354a39', trimHex: '#b8944f', roughness: 0.82, metalness: 0.04 },
  },
  beltAndWeapon: {
    id: 'beltAndWeapon',
    name: 'Heavy Leather Belt, Rigid Brass Buckle & Scabbard Sword',
    layer: 'outer',
    materialClass: 'strap_and_hardware',
    coveredZones: ['lowerTorso', 'pelvis'],
    thicknessM: 0.0055,
    easeM: 0.0045,
    bridgeStrength: 0.96,
    slackFactor: 1.0,
    mobilityFactor: 0.98,
    pbr: { baseHex: '#4a2e1d', trimHex: '#d4ab50', roughness: 0.48, metalness: 0.32 },
  },
  travelHood: {
    id: 'travelHood',
    name: 'Draped Wool Travel Hood & Shoulder Cowl',
    layer: 'outer',
    materialClass: 'draped_cloth',
    coveredZones: ['cranium', 'neck', 'shoulders', 'back'],
    thicknessM: 0.006,
    easeM: 0.014,
    bridgeStrength: 0.95,
    slackFactor: 1.3,
    mobilityFactor: 0.97,
    pbr: { baseHex: '#4a3d33', trimHex: '#8a6f4d', roughness: 0.84, metalness: 0.02 },
  },
  backQuiverShield: {
    id: 'backQuiverShield',
    name: 'Back-Mounted Quiver, Heater Shield & Baldric Strap',
    layer: 'outer',
    materialClass: 'strap_and_hardware',
    coveredZones: ['upperChest', 'back'],
    thicknessM: 0.008,
    easeM: 0.014,
    bridgeStrength: 0.96,
    slackFactor: 1.0,
    mobilityFactor: 0.95,
    pbr: { baseHex: '#5c3a24', trimHex: '#9ca4ae', roughness: 0.46, metalness: 0.45 },
  },
};

export const LAYERED_OUTFIT_PRESETS: Record<
  LayeredOutfitPresetId,
  { label: string; description: string; items: SharedEquipmentId[] }
> = {
  none_bare: {
    label: 'Bare Anatomy (Unclothed)',
    description: 'Unclothed procedural body showing anatomical planes, bony landmarks, hands, and feet.',
    items: [],
  },
  plate_showcase: {
    label: 'Central Challenge: Plate Chest over Tunic & Trousers',
    description: 'Demonstrates the single reusable Plate Chest definition fitted directly to the wearer.',
    items: ['shirtTunic', 'trousers', 'plateChest'],
  },
  outfit1_everyday: {
    label: 'Outfit 1: Shirt, Trousers, Belt & Boots',
    description: 'Woven linen tunic, wool trousers, leather waist belt + sword, and fitted boots.',
    items: ['shirtTunic', 'trousers', 'beltAndWeapon', 'helmetGlovesBoots'],
  },
  outfit2_paddedMail: {
    label: 'Outfit 2: Padded Gambeson Beneath Mail',
    description: 'Quilted gambeson expanding the local clearance field beneath a riveted steel mail hauberk.',
    items: ['shirtTunic', 'trousers', 'paddedGambeson', 'mailShirt', 'beltAndWeapon'],
  },
  outfit3_fullPlate: {
    label: 'Outfit 3: Padding & Mail Beneath Plate + Articulated Limbs',
    description: 'Full 5-layer stack: tunic -> gambeson -> mail -> plate cuirass & articulated limb armor.',
    items: [
      'shirtTunic',
      'trousers',
      'paddedGambeson',
      'mailShirt',
      'plateChest',
      'articulatedLimbArmor',
      'helmetGlovesBoots',
    ],
  },
  outfit4_robedCloak: {
    label: 'Outfit 4: Long Robe with Belt & Cloak',
    description: 'Draped wide-sleeved robe cinched by a leather belt beneath a heavy travelling cloak and wool hood.',
    items: ['shirtTunic', 'trousers', 'longRobe', 'beltAndWeapon', 'cloak', 'travelHood'],
  },
  outfit5_armoredRanger: {
    label: 'Outfit 5: Armored Ranger with Cloak, Quiver & Weapon',
    description: 'Padded leather cuirass, limb guards, belt sword, back-mounted quiver/shield, and cloak.',
    items: [
      'shirtTunic',
      'trousers',
      'paddedGambeson',
      'leatherCuirass',
      'articulatedLimbArmor',
      'beltAndWeapon',
      'backQuiverShield',
      'cloak',
    ],
  },
  outfit6_helmetFeatures: {
    label: 'Outfit 6: Helmet with Horns, Ears & Beard Clearance',
    description: 'Demonstrates cranial helmet adaptation with horn ports, ear slots, and beard collar clearance.',
    items: ['shirtTunic', 'trousers', 'paddedGambeson', 'plateChest', 'helmetGlovesBoots'],
  },
};

// ============================================================================
// GEOMETRY BUILDER UTILITIES FOR GARMENTS & ARMOR
// ============================================================================

class GearMeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  skinIndices: number[] = [];
  skinWeights: number[] = [];
  indices: number[] = [];

  addVertex(
    pos: Vec3,
    norm: Vec3,
    uv: [number, number],
    col: [number, number, number],
    bones: [number, number, number, number],
    weights: [number, number, number, number],
  ): number {
    const idx = this.positions.length / 3;
    this.positions.push(pos[0], pos[1], pos[2]);
    const nl = Math.hypot(norm[0], norm[1], norm[2]) || 1;
    this.normals.push(norm[0] / nl, norm[1] / nl, norm[2] / nl);
    this.uvs.push(uv[0], uv[1]);
    this.colors.push(col[0], col[1], col[2]);

    const wSum = weights[0] + weights[1] + weights[2] + weights[3];
    const inv = wSum > 1e-6 ? 1 / wSum : 1;
    this.skinIndices.push(bones[0], bones[1], bones[2], bones[3]);
    this.skinWeights.push(
      wSum > 1e-6 ? weights[0] * inv : 1,
      wSum > 1e-6 ? weights[1] * inv : 0,
      wSum > 1e-6 ? weights[2] * inv : 0,
      wSum > 1e-6 ? weights[3] * inv : 0,
    );
    return idx;
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  stitchRings(ringLow: number[], ringHigh: number[]): void {
    const n = ringLow.length;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      this.addQuad(ringLow[i], ringHigh[i], ringHigh[next], ringLow[next]);
    }
  }

  /**
   * Adds a physical 3D turned-edge rim / rolled border (turnback) along a
   * boundary ring so garments and armor plates have visible wall thickness
   * instead of paper-thin zero-thickness edges.
   */
  addRolledRim(
    outerRingCoords: Array<{
      pos: Vec3;
      norm: Vec3;
      bones: [number, number, number, number];
      weights: [number, number, number, number];
    }>,
    outerRingIndices: number[],
    thicknessM: number,
    axialStepY: number,
    rimRgb: [number, number, number],
    topEdge: boolean,
  ): void {
    const n = outerRingCoords.length;
    const lipRing: number[] = [];
    const innerRing: number[] = [];

    for (let i = 0; i < n; i++) {
      const c = outerRingCoords[i];
      const lipPos: Vec3 = [
        c.pos[0] + c.norm[0] * thicknessM * 0.45,
        c.pos[1] + axialStepY,
        c.pos[2] + c.norm[2] * thicknessM * 0.45,
      ];
      const innerPos: Vec3 = [
        c.pos[0] - c.norm[0] * thicknessM * 0.85,
        c.pos[1] + axialStepY * 0.5,
        c.pos[2] - c.norm[2] * thicknessM * 0.85,
      ];
      lipRing.push(
        this.addVertex(lipPos, [c.norm[0], topEdge ? 1 : -1, c.norm[2]], [i / n, 1], rimRgb, c.bones, c.weights),
      );
      innerRing.push(
        this.addVertex(innerPos, [-c.norm[0], 0, -c.norm[2]], [i / n, 0], [rimRgb[0] * 0.65, rimRgb[1] * 0.65, rimRgb[2] * 0.65], c.bones, c.weights),
      );
    }

    if (topEdge) {
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        // Outer bevel: outer -> lip (CCW outward)
        this.addQuad(outerRingIndices[i], lipRing[i], lipRing[next], outerRingIndices[next]);
        // Inner turnback: lip -> inner (CCW upward/inward)
        this.addQuad(lipRing[i], innerRing[i], innerRing[next], lipRing[next]);
      }
    } else {
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        // Outer bevel: lip -> outer (CCW outward)
        this.addQuad(lipRing[i], outerRingIndices[i], outerRingIndices[next], lipRing[next]);
        // Inner turnback: inner -> lip (CCW downward/inward)
        this.addQuad(innerRing[i], lipRing[i], lipRing[next], innerRing[next]);
      }
    }
  }

  toBufferGeometry(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.skinIndices, 4));
    geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.skinWeights, 4));
    geom.setIndex(this.indices);
    geom.computeVertexNormals();
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    return geom;
  }
}

function rgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

function scaleRgb(c: [number, number, number], k: number): [number, number, number] {
  return [
    Math.max(0, Math.min(1, c[0] * k)),
    Math.max(0, Math.min(1, c[1] * k)),
    Math.max(0, Math.min(1, c[2] * k)),
  ];
}

function blendTwoGearBones(
  b0: number,
  b1: number,
  t: number,
): { bones: [number, number, number, number]; weights: [number, number, number, number] } {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0.001) {
    return { bones: [b0, 0, 0, 0], weights: [1, 0, 0, 0] };
  }
  if (clamped >= 0.999) {
    return { bones: [b1, 0, 0, 0], weights: [1, 0, 0, 0] };
  }
  return {
    bones: [b0, b1, 0, 0],
    weights: [1 - clamped, clamped, 0, 0],
  };
}

/**
 * Shared axial + clavicle skinning evaluator that matches `appendTorsoAndNeck`
 * in `bodyGeometry.ts` 1-to-1 so torso garments, padding, mail, and plate armor
 * never shear or Z-fight against the underlying skin or each other during
 * breathing, twists, or locomotion.
 */
function evalTorsoGarmentSkinning(
  u: number,
  theta: number,
  hipsIdx: number,
  spineIdx: number,
  chestIdx: number,
  neckIdx: number,
  clavLIdx: number,
  clavRIdx: number,
): { bones: [number, number, number, number]; weights: [number, number, number, number] } {
  let bw: { bones: [number, number, number, number]; weights: [number, number, number, number] };
  if (u < 0.34) {
    const t = Math.max(0, u / 0.34);
    bw = blendTwoGearBones(hipsIdx, spineIdx, t * t * (3 - 2 * t) * 0.85);
  } else if (u < 0.42) {
    const t = (u - 0.34) / 0.08;
    bw = blendTwoGearBones(spineIdx, chestIdx, t * t * (3 - 2 * t));
  } else if (u <= 0.905) {
    bw = { bones: [chestIdx, 0, 0, 0], weights: [1, 0, 0, 0] };
  } else {
    const t = Math.min(1, (u - 0.905) / 0.095);
    bw = blendTwoGearBones(chestIdx, neckIdx, t * 0.55);
  }

  const c = Math.cos(theta);
  if (u > 0.905 && Math.abs(c) > 0.65) {
    const clavIdx = c > 0 ? clavLIdx : clavRIdx;
    const latShare = Math.min(0.45, ((u - 0.905) / 0.095) * ((Math.abs(c) - 0.65) / 0.35));
    return {
      bones: [chestIdx, clavIdx, bw.bones[0], 0],
      weights: [1 - latShare, latShare, 0, 0],
    };
  }
  return bw;
}

// ============================================================================
// 1. CENTRAL CHALLENGE: REUSABLE PLATE CHEST ASSEMBLY (`plateChest`)
// ============================================================================

/**
 * Generates the complete Plate Chest Assembly (`plateChest`) for any wearer
 * from a single reusable parametric construction definition:
 *   - Rigid forged breastplate & backplate synchronized with the upper torso
 *     and underlying garments so breathing/twisting never clips or Z-fights
 *   - Peascod/sternal medial deflection keel & unified structural chest dome
 *   - Contoured armhole cutouts cleared for the acromion/deltoid flexion cone
 *   - Gorget neck protection with automatic beard/snout clearance (`A04`, `A11`, `A13`, `A14`)
 *   - Rolled steel edge turnbacks (`addRolledRim`) with believable wall thickness
 *   - Lateral leather connecting straps & rigid brass buckles
 *   - 3 articulated overlapping fauld lames below the waist crease
 *   - Left & right hinged thigh tassets that swing with hip flexion
 */
function buildPlateChestAssembly(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { landmarks: lm, measurements: m, jointMap, params: p } = contract;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? hipsIdx;
  const chestIdx = boneIdx.get('chest') ?? spineIdx;
  const neckIdx = boneIdx.get('neck') ?? chestIdx;
  const clavLIdx = boneIdx.get('clavicle.L') ?? chestIdx;
  const clavRIdx = boneIdx.get('clavicle.R') ?? chestIdx;
  const thighLIdx = boneIdx.get('thigh.L') ?? hipsIdx;
  const thighRIdx = boneIdx.get('thigh.R') ?? hipsIdx;

  const steelRgb = rgb(def.pbr.baseHex);
  const brassRgb = rgb(def.pbr.trimHex);
  const strapRgb = rgb('#3d271a');

  // Must match `appendTorsoAndNeck` in `bodyGeometry.ts` (`- 0.024`) so `u` aligns 1-to-1!
  const hipBottomY = lm.pubicSymphysis[1] - m.heightM * 0.024;
  const neckBaseY = jointMap['neck'].worldPos[1];
  const torsoSpanY = neckBaseY - hipBottomY;

  // Proportion-bounded wall thickness (clamped to [2.8mm, 5.8mm] so small halflings
  // don't get oversized edges and goliaths get substantial forged plate rims)
  const rimThickM = Math.max(0.0028, Math.min(0.0058, m.heightM * 0.0024));

  // A4-grade high angular density (40 segments) so chordal facets never clip curved chests
  const SEGS = 40;
  const CUIRASS_ROWS = 14;
  const uStart = 0.34; // Natural costal waist crease
  const uEnd = 0.90;   // Suprasternal notch / gorget base

  const cuirassRings: number[][] = [];
  const bottomCoords: Array<{
    pos: Vec3;
    norm: Vec3;
    bones: [number, number, number, number];
    weights: [number, number, number, number];
  }> = [];
  const topCoords: Array<{
    pos: Vec3;
    norm: Vec3;
    bones: [number, number, number, number];
    weights: [number, number, number, number];
  }> = [];

  for (let r = 0; r <= CUIRASS_ROWS; r++) {
    const t = r / CUIRASS_ROWS;
    const u = uStart + t * (uEnd - uStart);
    const y = hipBottomY + u * torsoSpanY;

    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const theta = (s / SEGS) * Math.PI * 2;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const absC = Math.abs(c);

      // Evaluate convex-bridged cross-section over underlying padding/mail/undergarment layers
      const sample = sampleLayerCrossSection(
        contract,
        'torso',
        u,
        theta,
        'plate',
        def.easeM,
        def.bridgeStrength,
      );

      let px = sample.x;
      let pz = sample.z;
      // Add vertical (+Y) clearance over the upper trapezius/clavicle slope (u > 0.68)
      // so the nearly-horizontal top of the shoulder never pokes through the collar!
      const shoulderTopLift =
        u > 0.68 ? Math.sin(((u - 0.68) / 0.32) * Math.PI) * 0.015 : 0;
      let py = y + shoulderTopLift;

      // Central Peascod / Sternal Medial Keel Ridge on the front breastplate (sn > 0.25)
      if (sn > 0.25) {
        const keelProfile = Math.max(0, 1 - absC / 0.28);
        const axialArch = Math.sin(t * Math.PI * 0.92);
        const keelOut = m.heightM * 0.013 * keelProfile * axialArch * sn;
        pz += keelOut;
      }

      // Contoured Armhole (Scye) Trim around shoulder/deltoid flexion cone (t > 0.48, absC > 0.62)
      // IMPORTANT: Never shrink `px` inward (which would dip inside the underlying shirt/chest);
      // instead flare the armhole flange slightly outward (+2mm) and contour the rim!
      let isArmholeTrim = false;
      if (t > 0.48 && absC > 0.62) {
        const armCut = ((t - 0.48) / 0.52) * ((absC - 0.62) / 0.38);
        px += (c >= 0 ? 1 : -1) * 0.0025 * armCut;
        isArmholeTrim = armCut > 0.20;
      }

      // Beard & Heavy-Jaw Collar Scoop at anterior neckline (t > 0.82, sn > 0.45)
      if (t > 0.82 && sn > 0.45 && (p.beardFullness > 0.2 || p.muzzleProjection > 0.4)) {
        const scoop = ((t - 0.82) / 0.18) * Math.max(0, 1 - absC / 0.55);
        py -= torsoSpanY * 0.018 * scoop;
        pz += m.heightM * 0.008 * scoop;
      }

      // Lateral Side Seam Channel + Leather Straps & Brass Buckles (|c| > 0.96, t < 0.60)
      let vertCol = scaleRgb(steelRgb, 0.96 + 0.06 * sample.nz);
      if (absC > 0.96 && t > 0.14 && t < 0.60) {
        const isBuckleRow = r === 3 || r === 7;
        if (isBuckleRow) {
          vertCol = sn >= -0.05 && sn <= 0.15 ? brassRgb : strapRgb;
        } else {
          vertCol = scaleRgb(steelRgb, 0.82);
        }
      } else if (
        r === 0 ||
        r === CUIRASS_ROWS ||
        isArmholeTrim ||
        (sn > 0.85 && absC < 0.05 && t > 0.55 && t < 0.82)
      ) {
        // Brass trim along waist rim, collar rim, armhole turnbacks, and sternal heraldic boss
        vertCol = brassRgb;
      }

      const bw = evalTorsoGarmentSkinning(
        u,
        theta,
        hipsIdx,
        spineIdx,
        chestIdx,
        neckIdx,
        clavLIdx,
        clavRIdx,
      );

      const vIdx = builder.addVertex(
        [px, py, pz],
        [sample.nx, 0.06, sample.nz],
        [s / SEGS, t],
        vertCol,
        bw.bones,
        bw.weights,
      );
      ring.push(vIdx);

      if (r === 0) {
        bottomCoords.push({
          pos: [px, py, pz],
          norm: [sample.nx, 0, sample.nz],
          bones: bw.bones,
          weights: bw.weights,
        });
      }
      if (r === CUIRASS_ROWS) {
        topCoords.push({
          pos: [px, py, pz],
          norm: [sample.nx, 0, sample.nz],
          bones: bw.bones,
          weights: bw.weights,
        });
      }
    }
    cuirassRings.push(ring);
  }

  for (let i = 0; i < cuirassRings.length - 1; i++) {
    builder.stitchRings(cuirassRings[i], cuirassRings[i + 1]);
  }

  // Rolled 3D Steel Borders at Top Gorget Rim & Waist Crease
  builder.addRolledRim(topCoords, cuirassRings[cuirassRings.length - 1], rimThickM, rimThickM * 0.8, brassRgb, true);
  builder.addRolledRim(bottomCoords, cuirassRings[0], rimThickM, -rimThickM * 0.6, brassRgb, false);

  // 1B. Articulated Gorget Collar Plate around Neck Base
  const gorgetLow: number[] = [];
  const gorgetHigh: number[] = [];
  // Connect seamlessly to top edge of cuirass (uEnd = 0.90) with zero floating saucer gap
  const gorgetY0 = hipBottomY + 0.89 * torsoSpanY;
  const gorgetY1 = neckBaseY + m.heightM * 0.016 * (p.beardFullness > 0.3 ? 0.55 : 1.0) + 0.008;
  const gorgetBones: [number, number, number, number] = [chestIdx, neckIdx, 0, 0];
  const gorgetWeights: [number, number, number, number] = [0.75, 0.25, 0, 0];

  for (let s = 0; s < SEGS; s++) {
    const theta = (s / SEGS) * Math.PI * 2;
    const s0 = sampleLayerCrossSection(contract, 'torso', 0.95, theta, 'plate', def.easeM + 0.004, 0.96);
    const s1 = sampleLayerCrossSection(contract, 'neck', 0.28, theta, 'plate', def.easeM + 0.006, 0.96);
    // Widen anterior collar if wearer has a full beard (`A04`) or heavy snout (`A11`/`A13`/`A14`)
    const beardClear =
      Math.sin(theta) > 0.3 && (p.beardFullness > 0.25 || p.muzzleProjection > 0.4)
        ? m.heightM * 0.012
        : 0;
    gorgetLow.push(
      builder.addVertex(
        [s0.x, gorgetY0, s0.z + beardClear * 0.5],
        [s0.nx, 0.15, s0.nz],
        [s / SEGS, 0],
        scaleRgb(steelRgb, 0.88),
        gorgetBones,
        gorgetWeights,
      ),
    );
    gorgetHigh.push(
      builder.addVertex(
        [s1.x * 1.14, gorgetY1, s1.z * 1.14 + s0.centerZ + beardClear],
        [s1.nx, 0.25, s1.nz],
        [s / SEGS, 1],
        brassRgb,
        gorgetBones,
        gorgetWeights,
      ),
    );
  }
  builder.stitchRings(gorgetLow, gorgetHigh);

  // 1C. 3 Articulated Fauld Lames below the Waist Crease (u = 0.34 down to 0.15)
  // Each lame overlaps the one above and steps outward slightly so sitting/bending
  // telescopes the lames cleanly over the hips (and over the Centaur's anterior withers!).
  const FAULD_LAMES = 3;
  const isCentaur = contract.bodyPlan === 'centaur';
  for (let l = 0; l < FAULD_LAMES; l++) {
    const uTop = 0.34 - l * 0.055;
    const uBot = uTop - 0.068;
    const yTop = hipBottomY + uTop * torsoSpanY;
    const yBot = hipBottomY + uBot * torsoSpanY;
    const lameOffset = def.easeM + 0.003 * (l + 1);

    const ringTop: number[] = [];
    const ringBot: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const theta = (s / SEGS) * Math.PI * 2;
      const sn = Math.sin(theta);
      // On Centaur (`A16`), flare posterior fauld lames upward to clear the equine withers
      const centaurRearLift = isCentaur && sn < -0.2 ? Math.abs(sn) * torsoSpanY * 0.08 * (l + 1) : 0;

      const st = sampleLayerCrossSection(contract, 'torso', uTop, theta, 'plate', lameOffset, 0.96);
      const sb = sampleLayerCrossSection(contract, 'torso', uBot, theta, 'plate', lameOffset + 0.0025, 0.96);

      const bwTop = evalTorsoGarmentSkinning(uTop, theta, hipsIdx, spineIdx, chestIdx, neckIdx, clavLIdx, clavRIdx);
      const bwBot = evalTorsoGarmentSkinning(uBot, theta, hipsIdx, spineIdx, chestIdx, neckIdx, clavLIdx, clavRIdx);

      ringTop.push(
        builder.addVertex(
          [st.x, yTop + centaurRearLift * 0.6, st.z],
          [st.nx, 0.05, st.nz],
          [s / SEGS, 0],
          scaleRgb(steelRgb, 0.92 - l * 0.03),
          bwTop.bones,
          bwTop.weights,
        ),
      );
      ringBot.push(
        builder.addVertex(
          [sb.x, yBot + centaurRearLift, sb.z],
          [sb.nx, -0.1, sb.nz],
          [s / SEGS, 1],
          l === FAULD_LAMES - 1 ? brassRgb : scaleRgb(steelRgb, 0.86),
          bwBot.bones,
          bwBot.weights,
        ),
      );
    }
    builder.stitchRings(ringBot, ringTop);
  }

  // 1D. Left & Right Hinged Thigh Tassets (weighted to `thigh.L/R` + `hips` so they swing with leg lift!)
  const tassetTopY = hipBottomY + 0.16 * torsoSpanY;
  const tassetLen = m.heightM * 0.115;
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const thIdx = side === 'L' ? thighLIdx : thighRIdx;
    const tBones: [number, number, number, number] = [thIdx, hipsIdx, 0, 0];
    const tWeights: [number, number, number, number] = [0.68, 0.32, 0, 0];

    const COLS = 6;
    const ROWS = 4;
    const grid: number[][] = [];
    for (let r = 0; r <= ROWS; r++) {
      const rv = r / ROWS;
      const y = tassetTopY - rv * tassetLen;
      const row: number[] = [];
      for (let c = 0; c <= COLS; c++) {
        const cu = c / COLS; // 0 = medial front, 1 = lateral hip
        const theta = sx > 0 ? Math.PI * (0.42 - cu * 0.36) : Math.PI * (0.58 + cu * 0.36);
        const sSample = sampleLayerCrossSection(
          contract,
          'torso',
          0.14 * (1 - rv * 0.5),
          theta,
          'plate',
          def.easeM + 0.011 + rv * 0.004,
          0.96,
        );
        const isBorder = r === 0 || r === ROWS || c === 0 || c === COLS;
        row.push(
          builder.addVertex(
            [sSample.x, y, sSample.z],
            [sSample.nx, 0.08, sSample.nz],
            [cu, rv],
            isBorder ? brassRgb : scaleRgb(steelRgb, 0.94),
            tBones,
            tWeights,
          ),
        );
      }
      grid.push(row);
    }
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (sx > 0) {
          builder.addQuad(grid[r + 1][c], grid[r][c], grid[r][c + 1], grid[r + 1][c + 1]);
        } else {
          builder.addQuad(grid[r][c], grid[r + 1][c], grid[r + 1][c + 1], grid[r][c + 1]);
        }
      }
    }
  }
}

// ============================================================================
// 2. FLEXIBLE TORSO GARMENTS (`shirtTunic`, `paddedGambeson`, `leatherCuirass`, `mailShirt`, `longRobe`)
// ============================================================================

function buildTorsoGarment(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { landmarks: lm, measurements: m, jointMap, raceSpec } = contract;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? hipsIdx;
  const chestIdx = boneIdx.get('chest') ?? spineIdx;
  const neckIdx = boneIdx.get('neck') ?? chestIdx;
  const clavLIdx = boneIdx.get('clavicle.L') ?? chestIdx;
  const clavRIdx = boneIdx.get('clavicle.R') ?? chestIdx;

  const baseRgb = rgb(def.pbr.baseHex);
  const trimRgb = rgb(def.pbr.trimHex);

  const isRobe = def.id === 'longRobe';
  const isGambeson = def.id === 'paddedGambeson';
  const isMail = def.id === 'mailShirt';
  const isLeather = def.id === 'leatherCuirass';
  const isCentaur = contract.bodyPlan === 'centaur';

  // Must match `appendTorsoAndNeck` in `bodyGeometry.ts` (`- 0.024`)!
  const hipBottomY = lm.pubicSymphysis[1] - m.heightM * 0.024;
  const neckBaseY = jointMap['neck'].worldPos[1];
  const torsoSpanY = neckBaseY - hipBottomY;

  // Lower hem Y:
  // - `longRobe` reaches ankles (unless centaur, where it drapes over the withers).
  // - `shirtTunic`, `paddedGambeson`, `mailShirt`, `leatherCuirass` end cleanly on the
  //   upper pelvis/hip (`uTorso in [0.16, 0.20]`) ABOVE the crotch split (`hipBottomY`),
  //   so a cylindrical shirt skirt never bridges between the legs or pokes through the buttocks!
  const hemY = isRobe
    ? isCentaur
      ? hipBottomY - m.heightM * 0.04
      : m.heightM * 0.09
    : isLeather
      ? hipBottomY + torsoSpanY * 0.19
      : isGambeson || isMail
        ? hipBottomY + torsoSpanY * 0.16
        : hipBottomY + torsoSpanY * 0.20;

  const topY = neckBaseY - torsoSpanY * (isLeather ? 0.07 : 0.02);
  const SEGS = 40;
  const ROWS = isRobe ? 20 : 14;

  const rings: number[][] = [];
  const hemCoords: Array<{
    pos: Vec3;
    norm: Vec3;
    bones: [number, number, number, number];
    weights: [number, number, number, number];
  }> = [];

  for (let r = 0; r <= ROWS; r++) {
    const t = r / ROWS;
    const y = hemY + t * (topY - hemY);
    const uTorso = Math.max(0, Math.min(0.98, (y - hipBottomY) / torsoSpanY));

    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const theta = (s / SEGS) * Math.PI * 2;
      const sn = Math.sin(theta);
      const c = Math.cos(theta);

      // Gravity drape flare below hips (for `longRobe`) + non-negative subtle cloth pleating
      // (strictly <= 0.8mm so inner layers NEVER oscillate outside their registered clearance!).
      const skirtFlare =
        y < hipBottomY
          ? ((hipBottomY - y) / Math.max(0.05, hipBottomY - hemY)) * m.heightM * 0.065 * (def.slackFactor - 0.92)
          : 0;
      const foldWave =
        def.slackFactor > 1.04
          ? 0.0007 * (0.5 + 0.5 * Math.cos(theta * (isGambeson ? 16 : 8))) * (1 - t * 0.5)
          : 0;

      // Tail opening clearance at lower posterior hem for tailed races (`A10`, `A11`, `A12`)
      const hasTail = raceSpec.tailArchetype !== 'none' && contract.params.tailLength > 0.05 && !isCentaur;
      const tailCut =
        hasTail && uTorso < 0.24 && sn < -0.75 && Math.abs(c) < 0.28
          ? m.heightM * 0.028
          : 0;

      const sample = sampleLayerCrossSection(
        contract,
        'torso',
        uTorso,
        theta,
        def.layer,
        def.easeM + skirtFlare + foldWave,
        def.bridgeStrength,
      );

      // Vertical (+Y) clearance over the upper shoulder/trapezius slope (uTorso > 0.68)
      // so the collar and shoulder seams sit cleanly above the clavicle and trapezius skin!
      const shoulderTopLift =
        uTorso > 0.68
          ? Math.sin(((uTorso - 0.68) / 0.32) * Math.PI) *
            (def.layer === 'undergarment' ? 0.007 : def.layer === 'padding' ? 0.010 : 0.012)
          : 0;

      const bw = evalTorsoGarmentSkinning(
        uTorso,
        theta,
        hipsIdx,
        spineIdx,
        chestIdx,
        neckIdx,
        clavLIdx,
        clavRIdx,
      );
      let vBones = bw.bones;
      let vWeights = bw.weights;
      if (y < hipBottomY) {
        const skirtT = Math.min(0.82, ((hipBottomY - y) / Math.max(0.05, hipBottomY - hemY)) * 0.85);
        const sideThigh = c >= 0 ? (boneIdx.get('thigh.L') ?? hipsIdx) : (boneIdx.get('thigh.R') ?? hipsIdx);
        vBones = [hipsIdx, sideThigh, 0, 0];
        vWeights = [1 - skirtT, skirtT, 0, 0];
      }

      const isTrim =
        r === 0 ||
        r === ROWS ||
        (isRobe && Math.abs(c) < 0.08 && sn > 0) ||
        (isMail && r === 1 && s % 2 === 0);
      const stitchShade = isGambeson ? 0.94 + 0.06 * Math.cos(theta * 16) : 0.96 + 0.04 * sample.nz;
      // Cloth folds: soft vertical wrinkle shading on woven garments (the
      // phase drifts with height so folds aren't perfectly straight).
      const isWoven = def.id === 'shirtTunic' || def.id === 'longRobe';
      const foldShade = isWoven
        ? 1 + 0.05 * Math.sin(c * 22 + uTorso * 7 + Math.sin(uTorso * 13) * 1.6)
        : 1;
      // Shoulder seam: fine topstitch line over the shoulder on woven tops,
      // just below the neck trim band.
      const shoulderSeam =
        isWoven && r === ROWS - 1 && Math.abs(c) > 0.42 ? 0.92 : 1;
      // Shirt placket: centre-front seam shadow + periodic button dots.
      const isShirt = def.id === 'shirtTunic';
      const onPlacket = isShirt && Math.abs(c) < 0.05 && sn > 0.45;
      const placketShade = onPlacket ? 0.88 : 1;
      const btnPhase = (t * 9) % 1;
      const buttonShade =
        onPlacket && btnPhase < 0.16 && t > 0.12 && t < 0.92 ? 0.72 : 1;
      const col = isTrim
        ? trimRgb
        : scaleRgb(baseRgb, stitchShade * foldShade * shoulderSeam * placketShade * buttonShade);

      const frontNeckDip =
        (def.id === 'shirtTunic' || def.id === 'paddedGambeson') && sn > 0.25 && r >= ROWS - 2
          ? Math.sin(((sn - 0.25) / 0.75) * Math.PI) * torsoSpanY * 0.055 * ((r - (ROWS - 2)) / 2)
          : 0;

      const pos: Vec3 = [sample.x, y + shoulderTopLift + tailCut - frontNeckDip, sample.z];
      const vIdx = builder.addVertex(
        pos,
        [sample.nx, 0.05, sample.nz],
        [s / SEGS, t],
        col,
        vBones,
        vWeights,
      );
      ring.push(vIdx);

      if (r === 0) {
        hemCoords.push({ pos, norm: [sample.nx, 0, sample.nz], bones: vBones, weights: vWeights });
      }
    }
    rings.push(ring);
  }

  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }

  // Turned 3D hem border at bottom edge (`Wildkin` woven hem construction principle)
  builder.addRolledRim(hemCoords, rings[0], Math.max(0.0022, def.thicknessM * 0.5), -0.0025, trimRgb, false);

  // Sleeves for Shirt/Tunic, Gambeson, Mail Shirt, and Long Robe
  if (!isLeather) {
    const isLongSleeve = isRobe || isGambeson;
    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const clavIdx = boneIdx.get(`clavicle.${side}`) ?? chestIdx;
      const upIdx = boneIdx.get(`upperArm.${side}`) ?? clavIdx;
      const foreIdx = boneIdx.get(`foreArm.${side}`) ?? upIdx;
      const shPos = jointMap[`upperArm.${side}`].worldPos;
      const elPos = jointMap[`foreArm.${side}`].worldPos;
      const wrPos = jointMap[`hand.${side}`].worldPos;

      const sRings: number[][] = [];
      const cuffCoords: Array<{
        pos: Vec3;
        norm: Vec3;
        bones: [number, number, number, number];
        weights: [number, number, number, number];
      }> = [];
      const S_ROWS = isLongSleeve ? 10 : 6;
      const S_SEGS = 16;

      // Medial shoulder sleeve cap tucked into the clavicle/torso so the top of the
      // deltoid is 100% covered by the sleeve and never shows a bare shoulder dome!
      const sleeveCapIdx = builder.addVertex(
        [
          shPos[0] - sx * m.upperArmRadiusM * 0.90,
          shPos[1] + m.upperArmRadiusM * 0.34 + def.easeM,
          shPos[2],
        ],
        [0, 1, 0],
        [0.5, 0],
        baseRgb,
        [chestIdx, clavIdx, upIdx, 0],
        [0.45, 0.35, 0.20, 0],
      );

      for (let r = 0; r <= S_ROWS; r++) {
        const u = r / S_ROWS;
        const inForearm = isLongSleeve && u > 0.5;
        const localU = isLongSleeve ? (inForearm ? (u - 0.5) * 1.85 : u * 2) : u * 0.78;
        // Match the medial shoulder deltoid tuck of `appendUpperLimbsAndHands` in `bodyGeometry.ts`
        // and lift the top of the sleeve over the acromion dome!
        const shoulderMedialTuck =
          !inForearm && localU < 0.34
            ? -sx * m.upperArmRadiusM * 0.58 * Math.pow(1 - localU / 0.34, 1.5)
            : 0;
        const shoulderDomeLift =
          !inForearm && localU < 0.34
            ? (m.upperArmRadiusM * 0.26 + def.easeM) * Math.pow(1 - localU / 0.34, 1.4)
            : 0;

        const y =
          (inForearm
            ? elPos[1] + localU * (wrPos[1] - elPos[1])
            : shPos[1] + localU * (elPos[1] - shPos[1])) + shoulderDomeLift;
        const zCenter = inForearm
          ? elPos[2] + localU * (wrPos[2] - elPos[2])
          : shPos[2] + localU * (elPos[2] - shPos[2]);
        const xCenter = (inForearm ? wrPos[0] : shPos[0]) + shoulderMedialTuck;

        let sBones: [number, number, number, number] = [inForearm ? foreIdx : upIdx, 0, 0, 0];
        let sWeights: [number, number, number, number] = [1, 0, 0, 0];
        if (!inForearm && localU < 0.28) {
          const bw = blendTwoGearBones(clavIdx, upIdx, 0.30 + (localU / 0.28) * 0.70);
          sBones = bw.bones;
          sWeights = bw.weights;
        } else if (!inForearm && localU > 0.80) {
          const bw = blendTwoGearBones(upIdx, foreIdx, ((localU - 0.80) / 0.20) * 0.48);
          sBones = bw.bones;
          sWeights = bw.weights;
        } else if (inForearm && localU < 0.20) {
          const bw = blendTwoGearBones(upIdx, foreIdx, 0.52 + (localU / 0.20) * 0.48);
          sBones = bw.bones;
          sWeights = bw.weights;
        }

        const robeBellFlare = isRobe && inForearm ? localU * m.heightM * 0.028 : 0;

        const ring: number[] = [];
        for (let s = 0; s < S_SEGS; s++) {
          const theta = (s / S_SEGS) * Math.PI * 2;
          const sample = sampleLayerCrossSection(
            contract,
            inForearm
              ? side === 'L'
                ? 'foreArmL'
                : 'foreArmR'
              : side === 'L'
                ? 'upperArmL'
                : 'upperArmR',
            Math.min(1, localU),
            theta,
            def.layer,
            def.easeM + 0.002 + robeBellFlare,
            0.88,
          );
          const pos: Vec3 = [xCenter + sample.x, y, zCenter + sample.z];
          const isCuff = r === S_ROWS;
          const isWovenSleeve = def.id === 'shirtTunic' || def.id === 'longRobe';
          const sleeveCol = isCuff
            ? trimRgb
            : isWovenSleeve
              ? scaleRgb(
                  baseRgb,
                  1 + 0.05 * Math.sin(theta * 20 + (r / S_ROWS) * 6 + Math.sin((r / S_ROWS) * 11) * 1.5),
                )
              : baseRgb;
          const vIdx = builder.addVertex(
            pos,
            [sample.nx, r === 0 ? 0.35 : 0, sample.nz],
            [s / S_SEGS, u],
            sleeveCol,
            sBones,
            sWeights,
          );
          ring.push(vIdx);
          if (isCuff) {
            cuffCoords.push({
              pos,
              norm: [sample.nx, 0, sample.nz],
              bones: sBones,
              weights: sWeights,
            });
          }
        }
        sRings.push(ring);
      }
      // Cap the top of the sleeve into the shoulder so the deltoid dome is sealed
      for (let s = 0; s < S_SEGS; s++) {
        const next = (s + 1) % S_SEGS;
        builder.indices.push(sRings[0][s], sleeveCapIdx, sRings[0][next]);
      }
      for (let i = 0; i < sRings.length - 1; i++) {
        builder.stitchRings(sRings[i + 1], sRings[i]);
      }
      // Turned 1.5mm sleeve hem strip so underside never exposes raw backfaces
      builder.addRolledRim(cuffCoords, sRings[sRings.length - 1], 0.0022, -0.002, trimRgb, false);
    }
  }
}

// ============================================================================
// 3. TROUSERS (`trousers`)
// ============================================================================

function buildTrousers(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  if (contract.bodyPlan === 'centaur') {
    // Quadruped Centaur lower body does not wear humanoid breeches
    return;
  }
  const { landmarks: lm, measurements: m, jointMap } = contract;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? hipsIdx;
  const chestIdx = boneIdx.get('chest') ?? spineIdx;
  const neckIdx = boneIdx.get('neck') ?? chestIdx;
  const clavLIdx = boneIdx.get('clavicle.L') ?? chestIdx;
  const clavRIdx = boneIdx.get('clavicle.R') ?? chestIdx;

  const baseRgb = rgb(def.pbr.baseHex);
  const trimRgb = rgb(def.pbr.trimHex);

  // Must match `appendTorsoAndNeck` in `bodyGeometry.ts` (`- 0.024`)!
  const hipBottomY = lm.pubicSymphysis[1] - m.heightM * 0.024;
  const neckBaseY = jointMap['neck'].worldPos[1];
  const torsoSpanY = neckBaseY - hipBottomY;

  // Pelvic waistband & breech (u = 0 to 0.30 of torso)
  const B_ROWS = 6;
  const B_SEGS = 40;
  const breechRings: number[][] = [];

  const crotchCapIdx = builder.addVertex(
    [0, hipBottomY - m.thighRadiusM * 0.25, 0],
    [0, -1, 0],
    [0.5, 0],
    scaleRgb(baseRgb, 0.82),
    [hipsIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  for (let r = 0; r <= B_ROWS; r++) {
    const t = r / B_ROWS;
    const u = t * 0.30;
    const y = hipBottomY + u * torsoSpanY;
    const pelvicFloorTaper = r === 0 ? 0.78 : r === 1 ? 0.94 : 1.0;

    const ring: number[] = [];
    for (let s = 0; s < B_SEGS; s++) {
      const theta = (s / B_SEGS) * Math.PI * 2;
      const sample = sampleLayerCrossSection(contract, 'torso', u, theta, def.layer, def.easeM, 0.84);
      const bw = evalTorsoGarmentSkinning(u, theta, hipsIdx, spineIdx, chestIdx, neckIdx, clavLIdx, clavRIdx);
      // Fly: centre-front seam shadow on the upper breech.
      const fly =
        Math.sin(theta) > 0.4 && Math.abs(Math.cos(theta)) < 0.06 && t > 0.4 ? 0.88 : 1;
      ring.push(
        builder.addVertex(
          [
            sample.x * pelvicFloorTaper,
            y,
            (sample.z - sample.centerZ) * pelvicFloorTaper + sample.centerZ,
          ],
          [sample.nx, 0, sample.nz],
          [s / B_SEGS, t],
          r === B_ROWS ? trimRgb : scaleRgb(baseRgb, (0.95 + 0.05 * sample.nz) * fly),
          bw.bones,
          bw.weights,
        ),
      );
    }
    breechRings.push(ring);
  }
  for (let s = 0; s < B_SEGS; s++) {
    const next = (s + 1) % B_SEGS;
    builder.indices.push(breechRings[0][next], crotchCapIdx, breechRings[0][s]);
  }
  for (let i = 0; i < breechRings.length - 1; i++) {
    builder.stitchRings(breechRings[i], breechRings[i + 1]);
  }

  // Left & Right Trouser Legs — matches `appendLowerLimbsAndFeet` in `bodyGeometry.ts`
  // row-for-row and bone-weight-for-bone-weight across both thigh and shin so digitigrade
  // and humanoid knees NEVER poke through the front of the trouser leg!
  {
    const LEG_SEGS = 18;
    const THIGH_ROWS = 9;
    const SHIN_ROWS = 8; // Stops at 8/9 down the shin (upper ankle cuff)

    for (const side of ['L', 'R'] as const) {
      const thIdx = boneIdx.get(`thigh.${side}`) ?? hipsIdx;
      const shIdx = boneIdx.get(`shin.${side}`) ?? thIdx;
      const ftIdx = boneIdx.get(`foot.${side}`) ?? shIdx;
      const thPos = jointMap[`thigh.${side}`].worldPos;
      const knPos = jointMap[`shin.${side}`].worldPos;
      const anPos = jointMap[`foot.${side}`].worldPos;

      const lRings: number[][] = [];

      // 1. Thigh Rows (r = 0..THIGH_ROWS, u = 0..1)
      for (let r = 0; r <= THIGH_ROWS; r++) {
        const u = r / THIGH_ROWS;
        const y = thPos[1] + u * (knPos[1] - thPos[1]);
        const zCenter = thPos[2] + u * (knPos[2] - thPos[2]);
        const hipRootTaper = r === 0 ? 0.88 : r === 1 ? 0.96 : 1.0;
        const kneeEase = u > 0.72 ? ((u - 0.72) / 0.28) * 0.004 : 0;

        const bw =
          u < 0.22
            ? blendTwoGearBones(hipsIdx, thIdx, 0.40 + (u / 0.22) * 0.60)
            : u > 0.82
              ? blendTwoGearBones(thIdx, shIdx, ((u - 0.82) / 0.18) * 0.48)
              : { bones: [thIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

        const ring: number[] = [];
        for (let s = 0; s < LEG_SEGS; s++) {
          const theta = (s / LEG_SEGS) * Math.PI * 2;
          const sample = sampleLayerCrossSection(
            contract,
            side === 'L' ? 'thighL' : 'thighR',
            u,
            theta,
            def.layer,
            def.easeM + 0.002 + kneeEase,
            0.84,
          );
          ring.push(
            builder.addVertex(
              [thPos[0] + sample.x * hipRootTaper, y, zCenter + sample.z * hipRootTaper],
              [sample.nx, 0, sample.nz],
              [s / LEG_SEGS, u * 0.5],
              scaleRgb(
                baseRgb,
                (0.95 + 0.05 * sample.nz) *
                  (1 + 0.05 * Math.sin(theta * 20 + u * 6 + Math.sin(u * 11) * 1.5)),
              ),
              bw.bones,
              bw.weights,
            ),
          );
        }
        lRings.push(ring);
      }

      // 2. Shin Rows (r = 1..SHIN_ROWS, u = r / 9)
      for (let r = 1; r <= SHIN_ROWS; r++) {
        const u = r / 9;
        const y = knPos[1] + u * (anPos[1] - knPos[1]);
        const zCenter = knPos[2] + u * (anPos[2] - knPos[2]);
        const kneeEase = u < 0.28 ? (1 - u / 0.28) * 0.004 : 0;

        const bw =
          u < 0.18
            ? blendTwoGearBones(thIdx, shIdx, 0.52 + (u / 0.18) * 0.48)
            : u > 0.84
              ? blendTwoGearBones(shIdx, ftIdx, ((u - 0.84) / 0.16) * 0.45)
              : { bones: [shIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

        const ring: number[] = [];
        for (let s = 0; s < LEG_SEGS; s++) {
          const theta = (s / LEG_SEGS) * Math.PI * 2;
          const sample = sampleLayerCrossSection(
            contract,
            side === 'L' ? 'shinL' : 'shinR',
            u,
            theta,
            def.layer,
            def.easeM + 0.002 + kneeEase,
            0.84,
          );
          ring.push(
            builder.addVertex(
              [anPos[0] + sample.x, y, zCenter + sample.z],
              [sample.nx, 0, sample.nz],
              [s / LEG_SEGS, 0.5 + u * 0.45],
              r === SHIN_ROWS
                ? trimRgb
                : scaleRgb(
                    baseRgb,
                    (0.95 + 0.05 * sample.nz) *
                      (1 + 0.05 * Math.sin(theta * 20 + u * 6 + Math.sin(u * 11) * 1.5)),
                  ),
              bw.bones,
              bw.weights,
            ),
          );
        }
        lRings.push(ring);
      }

      for (let i = 0; i < lRings.length - 1; i++) {
        builder.stitchRings(lRings[i + 1], lRings[i]);
      }
    }
  }
}

// ============================================================================
// 4. ARTICULATED LIMB ARMOR (`articulatedLimbArmor`)
//    Pauldrons (3 lames), Rerebraces, Couters, Vambraces, Cuisses, Poleyns (A6 3-lame), Greaves
// ============================================================================

function buildArticulatedLimbArmor(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { jointMap, measurements: m } = contract;
  const steelRgb = rgb(def.pbr.baseHex);
  const brassRgb = rgb(def.pbr.trimHex);
  const strapRgb = rgb('#3a2518');

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const clavIdx = boneIdx.get(`clavicle.${side}`) ?? 0;
    const upIdx = boneIdx.get(`upperArm.${side}`) ?? clavIdx;
    const foreIdx = boneIdx.get(`foreArm.${side}`) ?? upIdx;
    const thIdx = boneIdx.get(`thigh.${side}`) ?? 0;
    const shIdx = boneIdx.get(`shin.${side}`) ?? thIdx;

    const shPos = jointMap[`upperArm.${side}`].worldPos;
    const elPos = jointMap[`foreArm.${side}`].worldPos;
    const wrPos = jointMap[`hand.${side}`].worldPos;
    const knPos = jointMap[`shin.${side}`].worldPos;
    const anPos = jointMap[`foot.${side}`].worldPos;

    // 4A. 3-Lame Articulated Pauldron / Spaudler Dome over the Acromion & Deltoid
    // Arches over the top of the shoulder (`acromion`) and curves downward around the
    // lateral deltoid hemisphere so the lames overlap downward like real plate armor!
    const pauldronR = m.upperArmRadiusM * 1.46 + getZoneTotalLayerThickness(contract, 'shoulders') + def.easeM;
    const pCenterX = shPos[0] - sx * m.upperArmRadiusM * 0.28;
    const pCenterY = shPos[1] + m.upperArmRadiusM * 0.10;
    const pCenterZ = shPos[2];

    for (let lame = 0; lame < 3; lame++) {
      const lameShare = lame / 2;
      const pBones: [number, number, number, number] = [clavIdx, upIdx, 0, 0];
      const pWeights: [number, number, number, number] = [0.65 - 0.40 * lameShare, 0.35 + 0.40 * lameShare, 0, 0];

      // Polar angles from top of shoulder (phi = 0.18 rad near neck) down the deltoid (phi = 1.68 rad)
      const phiTop = 0.20 + lame * 0.40;
      const phiBot = phiTop + 0.48;
      const rLame = pauldronR * (1.0 + lame * 0.03);

      const ringTop: number[] = [];
      const ringBot: number[] = [];
      const P_SEGS = 12;
      for (let s = 0; s <= P_SEGS; s++) {
        const u = s / P_SEGS;
        const ang = (u - 0.5) * Math.PI * 1.18; // Anterior-to-posterior sweep around outer deltoid
        const dirX = sx * Math.cos(ang);
        const dirZ = Math.sin(ang);
        // Curve downward slightly at the front/back skirts of each lame
        const archDrop = (1 - Math.cos(ang)) * pauldronR * 0.16;

        const sinT = Math.sin(phiTop);
        const cosT = Math.cos(phiTop);
        const sinB = Math.sin(phiBot);
        const cosB = Math.cos(phiBot);

        ringTop.push(
          builder.addVertex(
            [pCenterX + dirX * sinT * rLame, pCenterY + cosT * rLame - archDrop * 0.7, pCenterZ + dirZ * sinT * rLame * 1.05],
            [dirX * sinT, cosT, dirZ * sinT],
            [u, 0],
            lame === 0 ? brassRgb : steelRgb,
            pBones,
            pWeights,
          ),
        );
        ringBot.push(
          builder.addVertex(
            [pCenterX + dirX * sinB * rLame, pCenterY + cosB * rLame - archDrop, pCenterZ + dirZ * sinB * rLame * 1.05],
            [dirX * sinB, cosB, dirZ * sinB],
            [u, 1],
            s === 0 || s === P_SEGS || lame === 2 ? brassRgb : scaleRgb(steelRgb, 0.92),
            pBones,
            pWeights,
          ),
        );
      }
      for (let s = 0; s < P_SEGS; s++) {
        if (sx > 0) {
          builder.addQuad(ringBot[s], ringTop[s], ringTop[s + 1], ringBot[s + 1]);
        } else {
          builder.addQuad(ringTop[s], ringBot[s], ringBot[s + 1], ringTop[s + 1]);
        }
      }
    }

    // 4B. Rigid Hinged Vambrace on Forearm
    const vamRings: number[][] = [];
    for (let r = 0; r <= 5; r++) {
      const u = 0.22 + (r / 5) * 0.64;
      const y = elPos[1] + u * (wrPos[1] - elPos[1]);
      const zCenter = elPos[2] + u * (wrPos[2] - elPos[2]);
      const ring: number[] = [];
      for (let s = 0; s < 14; s++) {
        const theta = (s / 14) * Math.PI * 2;
        const sample = sampleLayerCrossSection(
          contract,
          side === 'L' ? 'foreArmL' : 'foreArmR',
          u,
          theta,
          'plate',
          def.easeM + 0.005,
          0.95,
        );
        const isStrap = Math.sin(theta) > 0.55 && (r === 1 || r === 4);
        const isTrim = r === 0 || r === 5;
        ring.push(
          builder.addVertex(
            [wrPos[0] + sample.x, y, zCenter + sample.z],
            [sample.nx, 0, sample.nz],
            [s / 14, r / 5],
            isStrap ? strapRgb : isTrim ? brassRgb : steelRgb,
            [foreIdx, 0, 0, 0],
            [1, 0, 0, 0], // Rigid vambrace bound 100% to foreArm bone
          ),
        );
      }
      vamRings.push(ring);
    }
    for (let i = 0; i < vamRings.length - 1; i++) {
      builder.stitchRings(vamRings[i + 1], vamRings[i]);
    }

    // 4C. Articulated 3-Lame Poleyn (Knee Assembly - Wildkin A6 principle) & Schynbald Greaves
    if (contract.bodyPlan !== 'centaur') {
      const kneeR = m.kneeRadiusM + getZoneTotalLayerThickness(contract, 'knees') + def.easeM;
      for (let kl = -1; kl <= 1; kl++) {
        const yK = knPos[1] - kl * kneeR * 0.42;
        const shinShare = 0.5 + kl * 0.35;
        const kBones: [number, number, number, number] = [thIdx, shIdx, 0, 0];
        const kWeights: [number, number, number, number] = [1 - shinShare, shinShare, 0, 0];
        const rLame = kneeR * (kl === 0 ? 1.18 : 1.08);

        const kTop: number[] = [];
        const kBot: number[] = [];
        for (let s = 0; s <= 8; s++) {
          const u = s / 8;
          const ang = (u - 0.5) * Math.PI * 1.1; // Front + lateral knee wing
          const nx = Math.sin(ang);
          const nz = Math.cos(ang);
          kTop.push(
            builder.addVertex(
              [knPos[0] + nx * rLame, yK + kneeR * 0.22, knPos[2] + nz * rLame],
              [nx, 0.2, nz],
              [u, 0],
              kl === 0 ? brassRgb : steelRgb,
              kBones,
              kWeights,
            ),
          );
          kBot.push(
            builder.addVertex(
              [knPos[0] + nx * rLame, yK - kneeR * 0.22, knPos[2] + nz * rLame],
              [nx, -0.2, nz],
              [u, 1],
              brassRgb,
              kBones,
              kWeights,
            ),
          );
        }
        for (let s = 0; s < 8; s++) {
          builder.addQuad(kBot[s], kTop[s], kTop[s + 1], kBot[s + 1]);
        }
      }

      // Rigid Contoured Greaves along the Shin
      const greaveRings: number[][] = [];
      for (let r = 0; r <= 5; r++) {
        const u = 0.18 + (r / 5) * 0.68;
        const y = knPos[1] + u * (anPos[1] - knPos[1]);
        const zCenter = knPos[2] + u * (anPos[2] - knPos[2]);
        const ring: number[] = [];
        for (let s = 0; s < 14; s++) {
          const theta = (s / 14) * Math.PI * 2;
          const sample = sampleLayerCrossSection(
            contract,
            side === 'L' ? 'shinL' : 'shinR',
            u,
            theta,
            'plate',
            def.easeM,
            0.95,
          );
          const isTrim = r === 0 || r === 5;
          ring.push(
            builder.addVertex(
              [anPos[0] + sample.x, y, zCenter + sample.z],
              [sample.nx, 0, sample.nz],
              [s / 14, r / 5],
              isTrim ? brassRgb : steelRgb,
              [shIdx, 0, 0, 0],
              [1, 0, 0, 0],
            ),
          );
        }
        greaveRings.push(ring);
      }
      for (let i = 0; i < greaveRings.length - 1; i++) {
        builder.stitchRings(greaveRings[i + 1], greaveRings[i]);
      }
    }
  }
}

// ============================================================================
// 5. HELMET, GAUNTLETS & BOOTS (`helmetGlovesBoots`)
//    Adapts to horns (`A10`/`A13`), long ears (`A03`/`A09`/`A12`), snouts (`A11`/`A14`),
//    beards (`A04`), and digitigrade/hooved feet (`A12`/`A13`/`A16`).
// ============================================================================

function buildHelmetGlovesBoots(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { landmarks: lm, measurements: m, params: p, raceSpec, jointMap } = contract;
  const headIdx = boneIdx.get('head') ?? 0;
  const steelRgb = rgb(def.pbr.baseHex);
  const leatherRgb = rgb(def.pbr.trimHex);
  const brassRgb = rgb('#c89f52');

  // 5A. Cranial Barbute Helmet (100% rigid on `head` bone)
  const headBaseY = jointMap['head'].worldPos[1];
  const topY = lm.cranialVertex[1] + m.heightM * 0.014;
  const headH = topY - headBaseY;
  const centerZ = jointMap['head'].worldPos[2];
  const rxBase = headH * 0.39 * (0.94 + 0.12 * p.jawWidth);
  const rzBase = headH * 0.45 + headH * 0.16 * p.muzzleProjection;

  const hasHorns = raceSpec.hornArchetype !== 'none' && p.hornScale > 0.05;
  const hasLongEars =
    raceSpec.earArchetype === 'elven_long' ||
    raceSpec.earArchetype === 'gith_serrated' ||
    raceSpec.earArchetype === 'feline_tufted';
  const hasBeardOrSnout = p.beardFullness > 0.15 || p.muzzleProjection > 0.35;

  const H_SEGS = 24;
  const H_ROWS = 8;
  const helmRings: number[][] = [];
  for (let r = 0; r <= H_ROWS; r++) {
    const v = 0.24 + (r / H_ROWS) * 0.76; // Leaves lower chin/beard open
    const y = headBaseY + v * headH;
    const dome = v < 0.70 ? 1.0 : Math.cos(((v - 0.70) / 0.30) * Math.PI * 0.46);
    const ring: number[] = [];

    for (let s = 0; s < H_SEGS; s++) {
      const theta = (s / H_SEGS) * Math.PI * 2;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const absC = Math.abs(c);

      // T-shaped barbute facial opening (wider when wearer has snout or full beard)
      let yCut = 0;
      if (sn > 0.55 && v < 0.56) {
        const faceSlotW = hasBeardOrSnout ? 0.58 : 0.36;
        if (absC < faceSlotW) {
          yCut = (0.56 - v) * headH * 0.55;
        }
      }
      // Ear cutout arch for long/feline ears
      if (hasLongEars && absC > 0.85 && v < 0.62) {
        yCut = Math.max(yCut, (0.62 - v) * headH * 0.45);
      }
      // Horn port collar reinforcement around horn sockets
      const nearHornPort = hasHorns && v > 0.68 && v < 0.90 && absC > 0.42 && absC < 0.78 && sn > 0;

      const isCrestOrRim = r === 0 || (absC < 0.08 && v > 0.52) || nearHornPort;
      const px = rxBase * dome * c;
      const pz = rzBase * dome * sn + centerZ + (absC < 0.08 && v > 0.52 ? headH * 0.03 : 0);

      ring.push(
        builder.addVertex(
          [px, y + yCut, pz],
          [c, v - 0.3, sn],
          [s / H_SEGS, r / H_ROWS],
          isCrestOrRim ? brassRgb : steelRgb,
          [headIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    helmRings.push(ring);
  }
  const helmCrownIdx = builder.addVertex(
    [0, topY + headH * 0.04, centerZ],
    [0, 1, 0],
    [0.5, 1],
    brassRgb,
    [headIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < helmRings.length - 1; i++) {
    builder.stitchRings(helmRings[i], helmRings[i + 1]);
  }
  for (let s = 0; s < H_SEGS; s++) {
    const next = (s + 1) % H_SEGS;
    builder.indices.push(helmRings[H_ROWS][s], helmCrownIdx, helmRings[H_ROWS][next]);
  }

  // 5B. Fitted Gauntlet Cuffs & Dorsal Hand Plates
  for (const side of ['L', 'R'] as const) {
    const handIdx = boneIdx.get(`hand.${side}`) ?? 0;
    const foreIdx = boneIdx.get(`foreArm.${side}`) ?? handIdx;
    const wrPos = jointMap[`hand.${side}`].worldPos;
    const cuffLen = m.handLengthM * 0.55;
    const gRings: number[][] = [];
    for (let r = 0; r <= 3; r++) {
      const t = r / 3;
      const y = wrPos[1] + cuffLen * 0.45 - t * cuffLen;
      const flare = 1 + 0.25 * (1 - t);
      const bIdx = t < 0.4 ? foreIdx : handIdx;
      const ring: number[] = [];
      for (let s = 0; s < 12; s++) {
        const a = (s / 12) * Math.PI * 2;
        const rx = m.wristRadiusM * 1.18 * flare;
        const rz = m.palmWidthM * 0.56 * flare;
        ring.push(
          builder.addVertex(
            [wrPos[0] + Math.cos(a) * rx, y, wrPos[2] + Math.sin(a) * rz],
            [Math.cos(a), 0, Math.sin(a)],
            [s / 12, t],
            r === 0 || r === 3 ? brassRgb : leatherRgb,
            [bIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      gRings.push(ring);
    }
    for (let i = 0; i < gRings.length - 1; i++) {
      builder.stitchRings(gRings[i + 1], gRings[i]);
    }
  }

  // 5C. Cross-Section Lofted Boots with Projected Sole Footprint (`Wildkin` D1 principle)
  const isDigitigradeOrHoof =
    contract.bodyPlan === 'digitigrade_biped' ||
    raceSpec.footArchetype === 'cloven_hoof' ||
    raceSpec.footArchetype === 'digitigrade_paw';

  if (contract.bodyPlan !== 'centaur') {
    for (const side of ['L', 'R'] as const) {
      const shIdx = boneIdx.get(`shin.${side}`) ?? 0;
      const ftIdx = boneIdx.get(`foot.${side}`) ?? shIdx;
      const toeIdx = boneIdx.get(`toe.${side}`) ?? ftIdx;
      const knPos = jointMap[`shin.${side}`].worldPos;
      const anPos = jointMap[`foot.${side}`].worldPos;

      const bootTopY = anPos[1] + (knPos[1] - anPos[1]) * 0.46;
      const bRings: number[][] = [];
      const B_SEGS = 16;

      // Boot shaft rows from mid-calf down to ankle
      for (let r = 0; r <= 4; r++) {
        const t = r / 4;
        const y = bootTopY - t * (bootTopY - anPos[1]);
        const uShin = 0.54 + t * 0.46;
        const ring: number[] = [];
        for (let s = 0; s < B_SEGS; s++) {
          const theta = (s / B_SEGS) * Math.PI * 2;
          const sample = sampleLayerCrossSection(
            contract,
            side === 'L' ? 'shinL' : 'shinR',
            uShin,
            theta,
            'plate',
            def.easeM + 0.002,
            0.88,
          );
          ring.push(
            builder.addVertex(
              [anPos[0] + sample.x, y, anPos[2] + sample.z],
              [sample.nx, 0, sample.nz],
              [s / B_SEGS, t * 0.6],
              r === 0 ? brassRgb : leatherRgb,
              [shIdx, ftIdx, 0, 0],
              [1 - t * 0.5, t * 0.5, 0, 0],
            ),
          );
        }
        bRings.push(ring);
      }

      // If plantigrade / clawed, continue vamp and sole down to ground (y = 0);
      // if digitigrade paw or cloven hoof, finish as an ankle-wrap gaiter leaving paw/hoof clear!
      if (!isDigitigradeOrHoof) {
        const soleRing: number[] = [];
        const footLen = m.footLengthM * 1.06;
        const footHalfW = m.footWidthM * 0.58;
        for (let s = 0; s < B_SEGS; s++) {
          const theta = (s / B_SEGS) * Math.PI * 2;
          const c = Math.cos(theta);
          const sn = Math.sin(theta);
          const sz = anPos[2] + (sn >= 0 ? sn * footLen * 0.74 : sn * footLen * 0.30);
          const sx = anPos[0] + c * footHalfW;
          const bIdx = sn > 0.35 ? toeIdx : ftIdx;
          soleRing.push(
            builder.addVertex(
              [sx, 0.001, sz],
              [c, -0.2, sn],
              [s / B_SEGS, 1.0],
              sn > 0.55 ? scaleRgb(leatherRgb, 0.68) : scaleRgb(leatherRgb, 0.55),
              [bIdx, 0, 0, 0],
              [1, 0, 0, 0],
            ),
          );
        }
        bRings.push(soleRing);
      }

      for (let i = 0; i < bRings.length - 1; i++) {
        builder.stitchRings(bRings[i + 1], bRings[i]);
      }
    }
  }
}

// ============================================================================
// 6. DRAPED CLOAK (`cloak`), BELT + WEAPON (`beltAndWeapon`) & BACK QUIVER/SHIELD (`backQuiverShield`)
// ============================================================================

function buildDrapedCloak(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
  hasBackGear: boolean,
): void {
  const { landmarks: lm, measurements: m, jointMap, raceSpec } = contract;
  const chestIdx = boneIdx.get('chest') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? chestIdx;
  const hipsIdx = boneIdx.get('hips') ?? spineIdx;

  const cloakRgb = rgb(def.pbr.baseHex);
  const claspRgb = rgb(def.pbr.trimHex);

  const neckY = lm.suprasternalNotch[1] + m.heightM * 0.015;
  const isCentaur = contract.bodyPlan === 'centaur';
  const hemY = isCentaur ? jointMap['hips'].worldPos[1] + m.heightM * 0.04 : m.heightM * 0.16;

  // Back gear & tail clearance offset so the cloak drapes cleanly over quiver/shield/tail without clipping
  const backGearClearM = hasBackGear ? m.heightM * 0.055 : 0;
  const hasTail = raceSpec.tailArchetype !== 'none' && contract.params.tailLength > 0.05;

  const COLS = 16;
  const ROWS = 14;
  const grid: number[][] = [];

  for (let r = 0; r <= ROWS; r++) {
    const v = r / ROWS; // 0 = shoulder clasp collar, 1 = bottom hem
    const y = neckY - v * (neckY - hemY);
    const uTorso = Math.max(0.05, Math.min(0.95, 0.92 - v * 0.85));

    const bIdx = v < 0.38 ? chestIdx : v < 0.72 ? spineIdx : hipsIdx;
    const row: number[] = [];

    for (let c = 0; c <= COLS; c++) {
      const u = c / COLS; // 0 = left front shoulder edge, 0.5 = center back, 1 = right front shoulder edge
      // Angular sweep across the back from +0.18*PI (left shoulder) through 1.5*PI (-Z back) to +0.82*PI (right shoulder)
      const theta = Math.PI * (1.08 + u * 0.84);
      const sample = sampleLayerCrossSection(
        contract,
        'torso',
        uTorso,
        theta,
        'outer',
        def.easeM + v * m.heightM * 0.045,
        0.96,
      );

      // Surplus fabric pleats (`slackFactor = 1.28`)
      const pleat = Math.sin(u * Math.PI * 7) * m.heightM * 0.014 * Math.pow(v, 0.85);
      const backPush =
        Math.sin(u * Math.PI) *
        (backGearClearM * Math.sin(Math.min(1, v * 1.4) * Math.PI) +
          (hasTail && v > 0.55 ? m.heightM * 0.045 * ((v - 0.55) / 0.45) : 0));

      const px = sample.x * (1 + 0.18 * v);
      const pz = sample.z - backPush - Math.abs(pleat);
      const isBorder = r === 0 || r === ROWS || c === 0 || c === COLS;

      row.push(
        builder.addVertex(
          [px, y, pz],
          [sample.nx, 0.1, -1],
          [u, v],
          isBorder ? claspRgb : scaleRgb(cloakRgb, 0.92 + 0.08 * Math.sin(u * Math.PI * 7)),
          [bIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    grid.push(row);
  }

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      builder.addQuad(grid[r][c], grid[r + 1][c], grid[r + 1][c + 1], grid[r][c + 1]);
    }
  }

  // Throat clasp: small brass disc where the two front edges meet, seated on
  // the anterior chest wall just below the collar line.
  const frontAnchor = sampleLayerCrossSection(
    contract,
    'torso',
    0.9,
    Math.PI * 0.5,
    'outer',
    def.easeM,
    0.96,
  );
  const claspC: Vec3 = [
    frontAnchor.x,
    neckY - m.heightM * 0.012,
    frontAnchor.z + m.heightM * 0.006,
  ];
  const crx = m.heightM * 0.020;
  const cry = m.heightM * 0.015;
  const crz = m.heightM * 0.009;
  const CL_SEGS = 10;
  const CL_ROWS = 3;
  const clRings: number[][] = [];
  for (let r = 0; r <= CL_ROWS; r++) {
    const phi = (r / CL_ROWS) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const ring: number[] = [];
    for (let s = 0; s < CL_SEGS; s++) {
      const a = (s / CL_SEGS) * Math.PI * 2;
      const nx = sinP * Math.cos(a);
      const ny = cosP;
      const nz = sinP * Math.sin(a);
      const nl = Math.hypot(nx, ny, nz) || 1;
      ring.push(
        builder.addVertex(
          [claspC[0] + (nx / nl) * crx, claspC[1] + (ny / nl) * cry, claspC[2] + (nz / nl) * crz],
          [nx / nl, ny / nl, nz / nl],
          [s / CL_SEGS, r / CL_ROWS],
          r === 0 || r === CL_ROWS ? claspRgb : scaleRgb(claspRgb, 1.12),
          [chestIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    clRings.push(ring);
  }
  const clTop = builder.addVertex(
    [claspC[0], claspC[1] + cry * 1.02, claspC[2]],
    [0, 1, 0],
    [0.5, 0],
    claspRgb,
    [chestIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  const clBot = builder.addVertex(
    [claspC[0], claspC[1] - cry * 1.02, claspC[2]],
    [0, -1, 0],
    [0.5, 1],
    scaleRgb(claspRgb, 0.85),
    [chestIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < CL_SEGS; i++) {
    const next = (i + 1) % CL_SEGS;
    builder.indices.push(clRings[0][i], clTop, clRings[0][next]);
  }
  for (let i = 0; i < clRings.length - 1; i++) {
    builder.stitchRings(clRings[i], clRings[i + 1]);
  }
  for (let i = 0; i < CL_SEGS; i++) {
    const next = (i + 1) % CL_SEGS;
    builder.indices.push(clRings[clRings.length - 1][next], clBot, clRings[clRings.length - 1][i]);
  }
}

// ============================================================================
// 6A. TRAVEL HOOD (`travelHood`)
//     Draped wool cowl over the crown with an open face slot, ear clearance,
//     rolled brim, and a short shoulder mantle falling over the upper back.
// ============================================================================

function buildTravelHood(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { landmarks: lm, measurements: m, params: p, raceSpec, jointMap } = contract;
  const headIdx = boneIdx.get('head') ?? 0;
  const neckIdx = boneIdx.get('neck') ?? headIdx;
  const chestIdx = boneIdx.get('chest') ?? neckIdx;

  const hoodRgb = rgb(def.pbr.baseHex);
  const trimRgb = rgb(def.pbr.trimHex);

  const headBaseY = jointMap['head'].worldPos[1];
  const topY = lm.cranialVertex[1] + m.heightM * 0.014;
  const headH = topY - headBaseY;
  const centerZ = jointMap['head'].worldPos[2];
  // Cowl sits ~24% prouder than the barbute so hair/ears still clear it.
  const rx = headH * 0.39 * (0.94 + 0.12 * p.jawWidth) * 1.24;
  const rz = (headH * 0.45 + headH * 0.16 * p.muzzleProjection) * 1.22;

  const hasLongEars =
    raceSpec.earArchetype === 'elven_long' ||
    raceSpec.earArchetype === 'gith_serrated' ||
    raceSpec.earArchetype === 'feline_tufted' ||
    raceSpec.earArchetype === 'goblin_swept';
  const hasHorns = raceSpec.hornArchetype !== 'none' && p.hornScale > 0.05;

  const H_SEGS = 22;
  const H_ROWS = 8;
  const hoodRings: number[][] = [];
  const brimCoords: Array<{
    pos: Vec3;
    norm: Vec3;
    bones: [number, number, number, number];
    weights: [number, number, number, number];
  }> = [];

  for (let r = 0; r <= H_ROWS; r++) {
    const v = 0.30 + (r / H_ROWS) * 0.72; // open below the crown line
    const y = headBaseY + v * headH;
    const dome = v < 0.70 ? 1.0 : Math.cos(((v - 0.70) / 0.30) * Math.PI * 0.46);
    const ring: number[] = [];

    for (let s = 0; s < H_SEGS; s++) {
      const theta = (s / H_SEGS) * Math.PI * 2;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const absC = Math.abs(c);

      // Generous open face slot so eyes/nose/muzzle stay clear.
      let yCut = 0;
      if (sn > 0.42 && v < 0.62) {
        const faceW = p.muzzleProjection > 0.35 || p.beardFullness > 0.15 ? 0.62 : 0.44;
        if (absC < faceW) {
          yCut = (0.62 - v) * headH * 0.62;
        }
      }
      if (hasLongEars && absC > 0.82 && v < 0.64) {
        yCut = Math.max(yCut, (0.64 - v) * headH * 0.48);
      }
      // Horn ports flare the cowl away from the sockets.
      const nearHorn =
        hasHorns && v > 0.66 && v < 0.92 && absC > 0.40 && absC < 0.80 && sn > 0;

      const fold = 1 + 0.035 * Math.sin(theta * 14 + v * 9) + 0.02 * Math.sin(theta * 31);
      const px = rx * dome * c * fold;
      const pz = rz * dome * sn * fold + centerZ + (nearHorn ? headH * 0.03 : 0);

      // Bone blend: crown rides the head, lower cowl transitions to neck/chest.
      let hb = headIdx;
      let hw = 1;
      let nb = 0;
      let nw = 0;
      if (v > 0.62) {
        const t = Math.min(1, (v - 0.62) / 0.34);
        hb = headIdx;
        hw = 1 - t * 0.7;
        nb = neckIdx;
        nw = t * 0.7;
      }
      if (v > 0.86) {
        const t2 = Math.min(1, (v - 0.86) / 0.14);
        nb = chestIdx;
        nw = t2;
        hw = 1 - t2;
      }
      const bones: [number, number, number, number] = [hb, nb, 0, 0];
      const weights: [number, number, number, number] = [hw, nw, 0, 0];

      const pos: Vec3 = [px, y + yCut, pz];
      const shade = 0.9 + 0.08 * sn + 0.04 * Math.sin(theta * 9 + r * 1.7);
      const idx = builder.addVertex(
        pos,
        [c, v - 0.3, sn],
        [s / H_SEGS, v],
        scaleRgb(hoodRgb, shade),
        bones,
        weights,
      );
      ring.push(idx);
      if (r === 0) {
        brimCoords.push({ pos, norm: [c, -0.15, sn], bones, weights });
      }
    }
    hoodRings.push(ring);
  }

  const hoodCrownIdx = builder.addVertex(
    [0, topY + headH * 0.05, centerZ],
    [0, 1, 0],
    [0.5, 1],
    trimRgb,
    [headIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < hoodRings.length - 1; i++) {
    builder.stitchRings(hoodRings[i], hoodRings[i + 1]);
  }
  for (let s = 0; s < H_SEGS; s++) {
    const next = (s + 1) % H_SEGS;
    builder.indices.push(hoodRings[H_ROWS][s], hoodCrownIdx, hoodRings[H_ROWS][next]);
  }
  // Rolled cloth brim along the lower edge so the opening never shows raw edge.
  if (brimCoords.length > 0) {
    builder.addRolledRim(brimCoords, hoodRings[0], 0.004, -0.004, trimRgb, false);
  }

  // Shoulder mantle: short draped cape over the upper back, neck -> mid-back.
  const neckY = lm.suprasternalNotch[1] + m.heightM * 0.015;
  const mantleHemY = neckY - m.heightM * 0.16;
  const M_COLS = 14;
  const M_ROWS = 6;
  const mGrid: number[][] = [];
  for (let r = 0; r <= M_ROWS; r++) {
    const v = r / M_ROWS;
    const y = neckY - v * (neckY - mantleHemY);
    const uTorso = 0.90 - v * 0.18;
    const bIdx = v < 0.4 ? neckIdx : v < 0.75 ? chestIdx : boneIdx.get('spine') ?? chestIdx;
    const row: number[] = [];
    for (let cIdx = 0; cIdx <= M_COLS; cIdx++) {
      const u = cIdx / M_COLS;
      const theta = Math.PI * (1.06 + u * 0.88); // back sweep only
      const sample = sampleLayerCrossSection(
        contract,
        'torso',
        uTorso,
        theta,
        'outer',
        def.easeM + v * m.heightM * 0.05,
        0.98,
      );
      const pleat = Math.sin(u * Math.PI * 6) * m.heightM * 0.012 * Math.pow(v, 0.8);
      const px = sample.x * (1 + 0.10 * v);
      const pz = sample.z - Math.abs(pleat);
      row.push(
        builder.addVertex(
          [px, y, pz],
          [sample.nx, 0.1, sample.nz],
          [u, v],
          scaleRgb(hoodRgb, 0.88 + 0.1 * Math.sin(u * Math.PI * 6) + 0.04 * v),
          [bIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    mGrid.push(row);
  }
  for (let r = 0; r < M_ROWS; r++) {
    for (let cIdx = 0; cIdx < M_COLS; cIdx++) {
      builder.addQuad(mGrid[r][cIdx], mGrid[r + 1][cIdx], mGrid[r + 1][cIdx + 1], mGrid[r][cIdx + 1]);
    }
  }
}

function buildBeltAndWeapon(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { landmarks: lm, measurements: m } = contract;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? hipsIdx;

  const leatherRgb = rgb(def.pbr.baseHex);
  const brassRgb = rgb(def.pbr.trimHex);
  const steelRgb = rgb('#b4bcc6');

  const hipBottomY = lm.pubicSymphysis[1] - m.heightM * 0.014;
  const beltY = lm.iliacCrestL[1];
  const beltHalfH = m.heightM * 0.018;
  const uBelt = 0.24;

  // 6A. Thick Leather Waist Belt Ring (with thickness rim)
  const SEGS = 28;
  const ringLow: number[] = [];
  const ringHigh: number[] = [];
  const beltBones: [number, number, number, number] = [hipsIdx, spineIdx, 0, 0];
  const beltWeights: [number, number, number, number] = [0.70, 0.30, 0, 0];

  for (let s = 0; s < SEGS; s++) {
    const theta = (s / SEGS) * Math.PI * 2;
    const sample = sampleLayerCrossSection(
      contract,
      'torso',
      uBelt,
      theta,
      'outer',
      def.easeM,
      0.98,
    );
    // Rigid anterior brass buckle plate at theta ~ PI/2
    const isBuckle = Math.sin(theta) > 0.90 && Math.abs(Math.cos(theta)) < 0.24;
    const rPush = isBuckle ? 0.005 : 0;
    const bBones: [number, number, number, number] = isBuckle ? [hipsIdx, 0, 0, 0] : beltBones;
    const bWeights: [number, number, number, number] = isBuckle ? [1, 0, 0, 0] : beltWeights;

    ringLow.push(
      builder.addVertex(
        [sample.x + sample.nx * rPush, beltY - beltHalfH, sample.z + sample.nz * rPush],
        [sample.nx, -0.1, sample.nz],
        [s / SEGS, 0],
        isBuckle ? brassRgb : leatherRgb,
        bBones,
        bWeights,
      ),
    );
    ringHigh.push(
      builder.addVertex(
        [sample.x + sample.nx * rPush, beltY + beltHalfH, sample.z + sample.nz * rPush],
        [sample.nx, 0.1, sample.nz],
        [s / SEGS, 1],
        isBuckle ? brassRgb : leatherRgb,
        bBones,
        bWeights,
      ),
    );
  }
  builder.stitchRings(ringLow, ringHigh);

  // 6B. Scabbard & Hilt-Mounted Broadsword at Left Hip (100% rigid on `hips` bone)
  const leftHipSample = sampleLayerCrossSection(contract, 'torso', uBelt, 0, 'outer', def.easeM + 0.022, 0.98);
  const scabX = leftHipSample.x;
  const scabY0 = beltY + m.heightM * 0.08;
  const scabZ0 = leftHipSample.z + m.heightM * 0.08;
  const swordLen = m.heightM * 0.46;

  const sStations: Array<{ frac: number; rx: number; ry: number; col: [number, number, number] }> = [
    { frac: -0.22, rx: 0.016, ry: 0.016, col: brassRgb }, // Pommel
    { frac: -0.04, rx: 0.012, ry: 0.015, col: leatherRgb }, // Grip
    { frac: 0.0, rx: 0.014, ry: 0.068, col: brassRgb }, // Crossguard
    { frac: 0.04, rx: 0.010, ry: 0.026, col: leatherRgb }, // Scabbard Throat
    { frac: 0.85, rx: 0.008, ry: 0.020, col: leatherRgb }, // Scabbard Body
    { frac: 1.0, rx: 0.004, ry: 0.008, col: brassRgb }, // Chape Tip
  ];

  const sRings: number[][] = [];
  for (let i = 0; i < sStations.length; i++) {
    const st = sStations[i];
    const cy = scabY0 - st.frac * swordLen * 0.78;
    const cz = scabZ0 - st.frac * swordLen * 0.62;
    const ring: number[] = [];
    for (let s = 0; s < 8; s++) {
      const a = (s / 8) * Math.PI * 2;
      ring.push(
        builder.addVertex(
          [scabX + Math.cos(a) * st.rx * m.heightM, cy + Math.sin(a) * st.ry * m.heightM * 0.5, cz + Math.sin(a) * st.ry * m.heightM],
          [Math.cos(a), 0, Math.sin(a)],
          [s / 8, i / sStations.length],
          st.col || steelRgb,
          [hipsIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    sRings.push(ring);
  }
  for (let i = 0; i < sRings.length - 1; i++) {
    builder.stitchRings(sRings[i + 1], sRings[i]);
  }

  // 6C. Coin purse on the opposite hip — small leather pouch under the belt.
  const pouchSample = sampleLayerCrossSection(
    contract,
    'torso',
    uBelt,
    Math.PI,
    'outer',
    def.easeM + 0.01,
    0.98,
  );
  const pouchC: Vec3 = [
    pouchSample.x,
    beltY - beltHalfH - m.heightM * 0.022,
    pouchSample.z + m.heightM * 0.004,
  ];
  const prx = m.heightM * 0.026;
  const pry = m.heightM * 0.034;
  const prz = m.heightM * 0.020;
  const pouchRgb = scaleRgb(leatherRgb, 0.72);
  const P_SEGS = 10;
  const P_ROWS = 4;
  const pRings: number[][] = [];
  for (let r = 0; r <= P_ROWS; r++) {
    const phi = (r / P_ROWS) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const ring: number[] = [];
    for (let s = 0; s < P_SEGS; s++) {
      const a = (s / P_SEGS) * Math.PI * 2;
      const nx = sinP * Math.cos(a);
      const ny = cosP;
      const nz = sinP * Math.sin(a);
      const nl = Math.hypot(nx, ny, nz) || 1;
      const isFlap = ny > 0.55 && r <= 2;
      ring.push(
        builder.addVertex(
          [pouchC[0] + (nx / nl) * prx, pouchC[1] + (ny / nl) * pry, pouchC[2] + (nz / nl) * prz],
          [nx / nl, ny / nl, nz / nl],
          [s / P_SEGS, r / P_ROWS],
          isFlap ? brassRgb : pouchRgb,
          [hipsIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    pRings.push(ring);
  }
  const pTop = builder.addVertex(
    [pouchC[0], pouchC[1] + pry * 1.02, pouchC[2]],
    [0, 1, 0],
    [0.5, 0],
    brassRgb,
    [hipsIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  const pBot = builder.addVertex(
    [pouchC[0], pouchC[1] - pry * 1.02, pouchC[2]],
    [0, -1, 0],
    [0.5, 1],
    scaleRgb(pouchRgb, 0.8),
    [hipsIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < P_SEGS; i++) {
    const next = (i + 1) % P_SEGS;
    builder.indices.push(pRings[0][i], pTop, pRings[0][next]);
  }
  for (let i = 0; i < pRings.length - 1; i++) {
    builder.stitchRings(pRings[i], pRings[i + 1]);
  }
  for (let i = 0; i < P_SEGS; i++) {
    const next = (i + 1) % P_SEGS;
    builder.indices.push(pRings[pRings.length - 1][next], pBot, pRings[pRings.length - 1][i]);
  }
}

function buildBackQuiverAndShield(
  builder: GearMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  def: EquipmentDefinition,
): void {
  const { measurements: m, jointMap } = contract;
  const chestIdx = boneIdx.get('chest') ?? 0;

  const leatherRgb = rgb(def.pbr.baseHex);
  const steelRgb = rgb(def.pbr.trimHex);
  const fletchRgb = rgb('#c84638');

  const chestPos = jointMap['chest'].worldPos;
  const backSample = sampleLayerCrossSection(
    contract,
    'torso',
    0.70,
    Math.PI * 1.5,
    'outer',
    def.easeM + 0.012,
    0.98,
  );
  const backZ = backSample.z;

  // 1. Heater Shield on Back (100% rigid on `chest` bone)
  const shW = m.chestWidthM * 0.66;
  const shH = m.torsoLengthM * 0.82;
  const shRings: number[][] = [];
  for (let r = 0; r <= 4; r++) {
    const v = r / 4; // 0 = bottom point, 1 = flat top edge
    const y = chestPos[1] - shH * 0.52 + v * shH;
    const widthFactor = v < 0.45 ? 0.12 + (v / 0.45) * 0.88 : 1.0;
    const ring: number[] = [];
    for (let s = 0; s < 10; s++) {
      const a = (s / 10) * Math.PI * 2;
      const px = Math.cos(a) * shW * 0.5 * widthFactor;
      const pz = backZ - 0.018 + Math.sin(a) * 0.010 - Math.cos(Math.cos(a) * 1.2) * 0.018;
      ring.push(
        builder.addVertex(
          [px, y, pz],
          [0, 0, -1],
          [s / 10, v],
          r === 0 || r === 4 ? steelRgb : leatherRgb,
          [chestIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    shRings.push(ring);
  }
  for (let i = 0; i < shRings.length - 1; i++) {
    builder.stitchRings(shRings[i], shRings[i + 1]);
  }

  // 2. Cylindrical Arrow Quiver angled over Right Shoulder
  const qRings: number[][] = [];
  const qLen = m.torsoLengthM * 0.78;
  const qRad = m.heightM * 0.028;
  for (let r = 0; r <= 4; r++) {
    const t = r / 4;
    const cx = -m.chestWidthM * 0.14 + t * m.chestWidthM * 0.36;
    const cy = chestPos[1] - qLen * 0.35 + t * qLen;
    const cz = backZ - 0.042;
    const ring: number[] = [];
    for (let s = 0; s < 10; s++) {
      const a = (s / 10) * Math.PI * 2;
      ring.push(
        builder.addVertex(
          [cx + Math.cos(a) * qRad, cy, cz + Math.sin(a) * qRad],
          [Math.cos(a), 0, Math.sin(a)],
          [s / 10, t],
          r === 4 ? fletchRgb : leatherRgb,
          [chestIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    qRings.push(ring);
  }
  for (let i = 0; i < qRings.length - 1; i++) {
    builder.stitchRings(qRings[i], qRings[i + 1]);
  }

  // 3. Arrow shafts fletched over the quiver mouth — three slim darts angled
  // slightly outward so they read as carried ammunition.
  const qTopCx = -m.chestWidthM * 0.14 + m.chestWidthM * 0.36;
  const qTopCy = chestPos[1] - qLen * 0.35 + qLen;
  const qTopCz = backZ - 0.042;
  const arrowLen = m.torsoLengthM * 0.22;
  for (let ai = 0; ai < 3; ai++) {
    const off = (ai - 1) * qRad * 0.55;
    const lean = (ai - 1) * 0.10;
    const aBase: Vec3 = [qTopCx + off, qTopCy - 0.01, qTopCz];
    const aTip: Vec3 = [
      aBase[0] + lean * arrowLen,
      aBase[1] + arrowLen,
      aBase[2] - arrowLen * 0.12,
    ];
    const AR_SEGS = 4;
    const AR_ROWS = 3;
    const aRings: number[][] = [];
    for (let r = 0; r <= AR_ROWS; r++) {
      const t = r / AR_ROWS;
      const px = aBase[0] + (aTip[0] - aBase[0]) * t;
      const py = aBase[1] + (aTip[1] - aBase[1]) * t;
      const pz = aBase[2] + (aTip[2] - aBase[2]) * t;
      const rr = m.heightM * 0.0032 * (1 - t * 0.55);
      const ring: number[] = [];
      for (let s = 0; s < AR_SEGS; s++) {
        const a = (s / AR_SEGS) * Math.PI * 2 + Math.PI / 4;
        ring.push(
          builder.addVertex(
            [px + Math.cos(a) * rr, py, pz + Math.sin(a) * rr],
            [Math.cos(a), 0, Math.sin(a)],
            [s / AR_SEGS, t],
            t > 0.8 ? steelRgb : leatherRgb,
            [chestIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      aRings.push(ring);
    }
    // Fletching: two tiny crossed vanes just below the head.
    const fY = aBase[1] + (aTip[1] - aBase[1]) * 0.86;
    const fZ = aBase[2] + (aTip[2] - aBase[2]) * 0.86;
    const fX = aBase[0] + (aTip[0] - aBase[0]) * 0.86;
    for (const [vx, vz] of [
      [1, 0],
      [0, 1],
    ] as const) {
      const fTip = builder.addVertex(
        [fX + vx * m.heightM * 0.012, fY + m.heightM * 0.004, fZ + vz * m.heightM * 0.012],
        [vx, 0.4, vz],
        [0.5, 1],
        fletchRgb,
        [chestIdx, 0, 0, 0],
        [1, 0, 0, 0],
      );
      const fA = builder.addVertex(
        [fX - vx * m.heightM * 0.006, fY - m.heightM * 0.006, fZ - vz * m.heightM * 0.006],
        [-vx, -0.4, -vz],
        [0, 0],
        fletchRgb,
        [chestIdx, 0, 0, 0],
        [1, 0, 0, 0],
      );
      const fB = builder.addVertex(
        [fX + vx * m.heightM * 0.006, fY - m.heightM * 0.006, fZ + vz * m.heightM * 0.006],
        [vx, -0.4, vz],
        [1, 0],
        fletchRgb,
        [chestIdx, 0, 0, 0],
        [1, 0, 0, 0],
      );
      builder.indices.push(fA, fTip, fB);
    }
    for (let i = 0; i < aRings.length - 1; i++) {
      builder.stitchRings(aRings[i], aRings[i + 1]);
    }
  }

  // 4. Shield boss: small domed steel umbo on the shield face.
  const bossZ = backZ - 0.048;
  const bossR = m.chestWidthM * 0.075;
  const bRings: number[][] = [];
  const B_ROWS = 3;
  for (let r = 0; r <= B_ROWS; r++) {
    const phi = (r / B_ROWS) * (Math.PI * 0.5);
    const ring: number[] = [];
    for (let s = 0; s < 10; s++) {
      const a = (s / 10) * Math.PI * 2;
      ring.push(
        builder.addVertex(
          [
            Math.cos(a) * bossR * Math.cos(phi),
            chestPos[1] - bossR * Math.sin(phi) * 0.4,
            bossZ - bossR * Math.sin(phi),
          ],
          [Math.cos(a) * Math.cos(phi), -Math.sin(phi) * 0.4, -Math.sin(phi)],
          [s / 10, r / B_ROWS],
          r === B_ROWS ? steelRgb : scaleRgb(steelRgb, 0.9),
          [chestIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    bRings.push(ring);
  }
  const bossTip = builder.addVertex(
    [0, chestPos[1], bossZ - bossR * 1.05],
    [0, 0, -1],
    [0.5, 1],
    steelRgb,
    [chestIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < bRings.length - 1; i++) {
    builder.stitchRings(bRings[i], bRings[i + 1]);
  }
  for (let s = 0; s < 10; s++) {
    const next = (s + 1) % 10;
    builder.indices.push(bRings[bRings.length - 1][s], bossTip, bRings[bRings.length - 1][next]);
  }

  // 5. Baldric strap: diagonal woven band from right shoulder to left hip
  // across the back, holding shield and quiver in place.
  const strapW = m.chestWidthM * 0.05;
  const STRAP_N = 9;
  const strapL: number[] = [];
  const strapR: number[] = [];
  const yTop = chestPos[1] + m.torsoLengthM * 0.30;
  const yBot = chestPos[1] - m.torsoLengthM * 0.40;
  for (let i = 0; i < STRAP_N; i++) {
    const t = i / (STRAP_N - 1);
    const y = yTop + (yBot - yTop) * t;
    // Diagonal sweep: theta bends from right-of-back to left-of-back.
    const theta = Math.PI * 1.5 + (0.55 - 1.1 * t);
    const u = 0.88 - t * 0.50;
    const sample = sampleLayerCrossSection(
      contract,
      'torso',
      u,
      theta,
      'outer',
      def.easeM + 0.014,
      0.99,
    );
    const out = 0.004;
    const px = sample.x + sample.nx * out;
    const pz = sample.z + sample.nz * out;
    // Strap width runs roughly along body-lateral (x) on the back surface.
    const lat = Math.abs(sample.nx) > 0.5 ? [0, 0, 1] : [1, 0, 0];
    const lw = strapW * 0.5;
    const bIdx = t < 0.4 ? chestIdx : boneIdx.get('spine') ?? chestIdx;
    const col = scaleRgb(leatherRgb, 0.85 + 0.1 * Math.sin(t * Math.PI * 4));
    strapL.push(
      builder.addVertex(
        [px - lat[0] * lw, y + m.heightM * 0.004, pz - lat[2] * lw],
        [sample.nx, 0, sample.nz],
        [0, t],
        col,
        [bIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );
    strapR.push(
      builder.addVertex(
        [px + lat[0] * lw, y - m.heightM * 0.004, pz + lat[2] * lw],
        [sample.nx, 0, sample.nz],
        [1, t],
        col,
        [bIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );
  }
  for (let i = 0; i < STRAP_N - 1; i++) {
    builder.addQuad(strapL[i], strapL[i + 1], strapR[i + 1], strapR[i]);
  }
}

// ============================================================================
// PUBLIC WARDROBE EQUIP & LAYER RESOLUTION ENGINE
// ============================================================================

/**
 * Equips any set of `SharedEquipmentId` items onto the character in strict
 * 6-layer order (`undergarment` -> `padding` -> `mail` -> `plate` -> `outer`),
 * updating `contract.layerClearance` after each item so outer items and armor
 * automatically adapt to underlying garments without clipping.
 */
export function equipCharacterWardrobe(
  contract: AnatomicalContract,
  rig: BuiltCharacterSkeleton,
  itemIds: readonly SharedEquipmentId[],
): EquippedWardrobeAssembly {
  resetLayerClearance(contract);

  // Deduplicate and sort items in strict inner-to-outer layer order
  const uniqueIds = Array.from(new Set(itemIds));
  uniqueIds.sort((a, b) => {
    const defA = SHARED_EQUIPMENT_DEFINITIONS[a];
    const defB = SHARED_EQUIPMENT_DEFINITIONS[b];
    return (
      GARMENT_LAYER_ORDER.indexOf(defA.layer) -
      GARMENT_LAYER_ORDER.indexOf(defB.layer)
    );
  });

  const hasBackGear = uniqueIds.includes('backQuiverShield');
  const group = new THREE.Group();
  group.name = 'engine6:wardrobe';

  const builtItems: BuiltEquipmentPiece[] = [];
  let totalTriangles = 0;
  let mobilityMultiplier = 1.0;

  for (const id of uniqueIds) {
    const def = SHARED_EQUIPMENT_DEFINITIONS[id];
    if (!def) continue;

    const builder = new GearMeshBuilder();

    switch (id) {
      case 'plateChest':
        buildPlateChestAssembly(builder, contract, rig.boneIndexByName, def);
        break;
      case 'shirtTunic':
      case 'paddedGambeson':
      case 'leatherCuirass':
      case 'mailShirt':
      case 'longRobe':
        buildTorsoGarment(builder, contract, rig.boneIndexByName, def);
        break;
      case 'trousers':
        buildTrousers(builder, contract, rig.boneIndexByName, def);
        break;
      case 'articulatedLimbArmor':
        buildArticulatedLimbArmor(builder, contract, rig.boneIndexByName, def);
        break;
      case 'helmetGlovesBoots':
        buildHelmetGlovesBoots(builder, contract, rig.boneIndexByName, def);
        break;
      case 'cloak':
        buildDrapedCloak(builder, contract, rig.boneIndexByName, def, hasBackGear);
        break;
      case 'travelHood':
        buildTravelHood(builder, contract, rig.boneIndexByName, def);
        break;
      case 'beltAndWeapon':
        buildBeltAndWeapon(builder, contract, rig.boneIndexByName, def);
        break;
      case 'backQuiverShield':
        buildBackQuiverAndShield(builder, contract, rig.boneIndexByName, def);
        break;
    }

    const geometry = builder.toBufferGeometry();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: def.pbr.roughness,
      metalness: def.pbr.metalness,
      side: THREE.DoubleSide,
    });
    material.name = `engine6.gear.${id}`;

    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.name = `engine6:gear:${id}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Bind equipment mesh to the character's authoritative skeleton
    mesh.bind(rig.skeleton);
    group.add(mesh);

    // Register this item's thickness in the contract so subsequent outer layers expand over it!
    registerLayerThickness(contract, def.layer, def.coveredZones, def.thicknessM);

    const vCount = geometry.getAttribute('position').count;
    const tCount = geometry.index ? geometry.index.count / 3 : vCount / 3;
    totalTriangles += tCount;
    mobilityMultiplier *= def.mobilityFactor;

    builtItems.push({
      id,
      name: def.name,
      layer: def.layer,
      materialClass: def.materialClass,
      mesh,
      vertexCount: vCount,
      triangleCount: tCount,
      minSampledClearanceM: def.easeM,
      slackRatio: def.slackFactor,
    });
  }

  const activeLayersByZone = {} as Record<AnatomicalZoneId, GarmentLayerId[]>;
  for (const zone of Object.keys(contract.layerClearance) as AnatomicalZoneId[]) {
    activeLayersByZone[zone] = GARMENT_LAYER_ORDER.filter(
      (layer) => layer === 'skin' || (contract.layerClearance[zone][layer] || 0) > 0,
    );
  }

  return {
    items: builtItems,
    group,
    totalTriangles,
    mobilityMultiplier: Math.max(0.62, mobilityMultiplier),
    activeLayersByZone,
  };
}
