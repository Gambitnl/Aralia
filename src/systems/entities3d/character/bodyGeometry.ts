// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 14/12/2026, 14:29:21
 * Dependents: systems/entities3d/character/acceptanceFixtures.ts, systems/entities3d/character/equipmentEngine.ts, systems/entities3d/character/index.ts, systems/entities3d/character/motionDriver.ts, systems/entities3d/character/wildkinLowerBody.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Constructs the complete procedural 3D character skeleton (`THREE.Skeleton`)
//   and bare anatomical mesh (`THREE.BufferGeometry` + grounded PBR materials)
//   from an authoritative `AnatomicalContract`.
//
//   Covers:
//     1. Skeleton construction with verified world-matrix updates prior to
//        `calculateInverses()`, preventing bind-matrix collapse.
//     2. Multi-planar torso & neck lofting driven by `sampleBodyCrossSection`.
//     3. Structured craniofacial head generator supporting all 13 skull
//        archetypes (humanoid, elven, dwarven, halfling, gnomish, orcish,
//        githyanki, dragonborn snout, tabaxi feline muzzle, minotaur bovine
//        head, giff hippo muzzle, goblinoid, and warforged construct faceplate),
//        with recessed orbital sockets, eyeballs, irises, pupils, eyelids,
//        ears, horns, tusks, and rooted beard clumps.
//     4. Upper limbs and dedicated 5-digit articulated hands with opposed
//        thumbs, knuckle arcs, and strict bone-weight ownership so finger
//        flexion never drags palm flesh.
//     5. Lower limbs and race-specific feet (plantigrade 5-toe feet, clawed
//        talons, digitigrade paws, cloven hooves, construct footplates), plus
//        the full Centaur (`A16`) equine barrel, hindquarters, and 4-legged
//        hooved body plan.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Consumes `AnatomicalContract` from `./anatomicalContract.ts` and produces
//   a ready-to-animate `CharacterBodyAssembly` used by `./equipmentEngine.ts`,
//   `./motionDriver.ts`, and `assembleEntity.ts`.
//
// READING GUIDE (WHERE TO FIND THINGS):
//   - Types & Skeleton Setup (`buildCharacterSkeleton`): joints with world-matrix inverse binds.
//   - Mesh Accumulator & Skin Weight Helpers: builds vertices, bones, colors, and detail UVs.
//   - Torso & Neck Builder (`appendTorsoAndNeck`): sternal/back planes and chest/waist shaping.
//   - Craniofacial Head (`appendCraniofacialHead`, nose, lips, mustache, whiskers, eyebrows).
//   - Arms & 5-Digit Hands (`appendUpperLimbsAndHands`, `appendReferenceHandMesh`, fingernails).
//   - Lower Limbs, Race Feet & Centaur Body (`appendLowerLimbsAndFeet`).
//   - Public Assembly Entry (`buildCharacterBody`): combines body mesh + grounded PBR textures.
// ============================================================================

import * as THREE from 'three';
import {
  type AnatomicalContract,
  type Vec3,
  sampleBodyCrossSection,
} from './anatomicalContract';
import {
  REFERENCE_HAND_CREDIT,
  REF_HAND_BIND_FINGERS,
  REF_HAND_BIND_THUMB,
  REF_HAND_IDX,
  REF_HAND_LINK_A,
  REF_HAND_LINK_B,
  REF_HAND_LINKS,
  REF_HAND_POS,
  REF_HAND_WB,
  type RefHandChain,
} from '../three/referenceHandMesh';
import { getFurDetailTextures, getSkinDetailTextures, skinBlotch, skinFreckle } from './skinDetailTexture';

// ============================================================================
// TYPES & INTERFACES
// ============================================================================

export interface BuiltCharacterSkeleton {
  rootBone: THREE.Bone;
  bones: THREE.Bone[];
  boneByName: Map<string, THREE.Bone>;
  boneIndexByName: Map<string, number>;
  skeleton: THREE.Skeleton;
}

export interface CharacterBodyAssembly {
  contract: AnatomicalContract;
  rig: BuiltCharacterSkeleton;
  bodyMesh: THREE.SkinnedMesh;
  bodyMaterial: THREE.MeshStandardMaterial;
  vertexCount: number;
  triangleCount: number;
}

export interface BodyPaletteColors {
  skinHex: string;
  secondarySkinHex?: string;
  eyeIrisHex: string;
  hairHex: string;
  hornHex: string;
  clawHex: string;
  lipHex?: string;
}

// ============================================================================
// SKELETON BUILDER (WITH VERIFIED WORLD-MATRIX INVERSE BINDS)
// ============================================================================

/**
 * Builds the `THREE.Skeleton` from `contract.joints` in strict topological
 * parent-before-child order, updates world matrices on the root hierarchy,
 * and computes exact inverse bind matrices.
 */
export function buildCharacterSkeleton(contract: AnatomicalContract): BuiltCharacterSkeleton {
  const bones: THREE.Bone[] = [];
  const boneByName = new Map<string, THREE.Bone>();
  const boneIndexByName = new Map<string, number>();

  for (let i = 0; i < contract.joints.length; i++) {
    const j = contract.joints[i];
    const bone = new THREE.Bone();
    bone.name = j.name;
    bone.position.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]);
    bone.rotation.set(0, 0, 0);
    bone.scale.set(1, 1, 1);

    if (j.parent) {
      const parentBone = boneByName.get(j.parent);
      if (parentBone) {
        parentBone.add(bone);
      }
    }

    bones.push(bone);
    boneByName.set(j.name, bone);
    boneIndexByName.set(j.name, i);
  }

  const rootBone = bones[0];
  // CRITICAL: Update world matrices across the entire bone hierarchy BEFORE
  // constructing `THREE.Skeleton`, so `boneInverses` are computed from true
  // rest world transforms rather than identity matrices.
  rootBone.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  skeleton.calculateInverses();

  return {
    rootBone,
    bones,
    boneByName,
    boneIndexByName,
    skeleton,
  };
}

// ============================================================================
// MESH ACCUMULATOR HELPER
// ============================================================================

class SkinnedMeshBuilder {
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

    // Normalize weights to sum to 1.0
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

  addTri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  /** Connects two rings of length `ringSize` (CCW around +Y). */
  stitchRings(ringLow: number[], ringHigh: number[]): void {
    const n = ringLow.length;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      // Outward CCW winding when ring progresses from +X -> +Z -> -X -> -Z
      this.addQuad(ringLow[i], ringHigh[i], ringHigh[next], ringLow[next]);
    }
  }

  /** Caps a ring around a central pole vertex. */
  capRing(ring: number[], centerIdx: number, topCap: boolean): void {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      if (topCap) {
        this.addTri(ring[i], centerIdx, ring[next]);
      } else {
        this.addTri(ring[next], centerIdx, ring[i]);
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

// ============================================================================
// COLOR & SKIN WEIGHT HELPERS
// ============================================================================

function hexToRgb(hex: string): [number, number, number] {
  const c = new THREE.Color(hex || '#d89e80');
  return [c.r, c.g, c.b];
}

function tintColor(
  rgb: [number, number, number],
  mul: number,
  warmShift = 0,
): [number, number, number] {
  return [
    Math.max(0, Math.min(1, rgb[0] * mul + warmShift * 0.06)),
    Math.max(0, Math.min(1, rgb[1] * mul - Math.abs(warmShift) * 0.01)),
    Math.max(0, Math.min(1, rgb[2] * mul - warmShift * 0.04)),
  ];
}

/**
 * Fur mottle multiplier (~0.86..1.10) for muzzled beast-hide races: sparse
 * dark flecks over broad tonal patches, seeded per character. Returns 1 for
 * scaled-skin faces and constructs.
 */
function furMottle(contract: AnatomicalContract, u: number, v: number): number {
  const p = contract.params;
  if (p.muzzleProjection < 0.4 || contract.raceSpec.isConstruct) return 1;
  const fleck = skinFreckle(u * 9, v * 9, contract.seed ^ 0xf07);
  const patch = skinBlotch(u * 4 + 11, v * 4, contract.seed ^ 0xbad);
  return 1 - fleck * 0.14 + patch * 0.06;
}

/**
 * Subtle muscle shading for limb lofts: front = flexor side (sin(theta) > 0),
 * back = extensor side. Peaked envelopes fake muscle bellies; constructs skip.
 */
function limbMuscleShade(
  contract: AnatomicalContract,
  region: 'upperArm' | 'foreArm' | 'thigh' | 'shin',
  u: number,
  theta: number,
): number {
  if (contract.raceSpec.isConstruct) return 1;
  const sn = Math.sin(theta);
  const front = Math.max(0, sn);
  const back = Math.max(0, -sn);
  const dim = contract.sex === 'female' ? 0.6 : 1.0;
  switch (region) {
    case 'upperArm': {
      const belly = Math.exp(-Math.pow((u - 0.38) / 0.17, 2));
      // Elbow crease in the anterior pit just above the joint
      const elbowPit = Math.exp(-Math.pow((u - 0.86) / 0.055, 2)) * front;
      return 1 + (0.065 * front * belly - 0.045 * back * belly) * dim - 0.11 * elbowPit;
    }
    case 'foreArm': {
      const belly = Math.exp(-Math.pow((u - 0.42) / 0.22, 2));
      // Elbow pit carried into the forearm top + wrist crease ring
      const elbowCarry = Math.exp(-Math.pow((u - 0.12) / 0.07, 2)) * front;
      const wrist = Math.exp(-Math.pow((u - 0.9) / 0.08, 2));
      return 1 + (0.045 * front - 0.03 * back) * belly * dim - 0.09 * elbowCarry - 0.06 * wrist;
    }
    case 'thigh': {
      const quad = Math.exp(-Math.pow((u - 0.34) / 0.2, 2));
      const ham = Math.exp(-Math.pow((u - 0.52) / 0.2, 2));
      // Popliteal crease behind the knee + patella highlight in front
      const kneeBack = Math.exp(-Math.pow((u - 0.9) / 0.06, 2)) * back;
      const patella = Math.exp(-Math.pow((u - 0.9) / 0.07, 2)) * front;
      return (
        1 +
        (0.06 * front * quad - 0.05 * back * ham) * dim -
        0.1 * kneeBack +
        0.05 * patella
      );
    }
    case 'shin': {
      const calf = Math.exp(-Math.pow((u - 0.28) / 0.26, 2));
      // Knee crease at shin top + ankle ring
      const kneeTop = Math.exp(-Math.pow((u - 0.14) / 0.07, 2)) * front;
      const ankle = Math.exp(-Math.pow((u - 0.9) / 0.08, 2));
      return (
        1 + (0.065 * back * calf - 0.02 * front * calf) * dim - 0.09 * kneeTop - 0.05 * ankle
      );
    }
  }
}

// Occlusion darkening where limbs meet the torso: armpit and groin/inner
// thigh. medial01 is 0 at the lateral silhouette -> 1 at the midline side.
function limbCavityShade(
  contract: AnatomicalContract,
  medial01: number,
  u: number,
  uFalloff: number,
): number {
  if (contract.raceSpec.isConstruct || medial01 <= 0) return 1;
  const k = Math.max(0, 1 - u / uFalloff);
  return 1 - 0.24 * medial01 * medial01 * k;
}

function blendTwoBones(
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

// ============================================================================
// TORSO & NECK BUILDER
// ============================================================================

function appendTorsoAndNeck(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
): void {
  const { landmarks: lm, jointMap, raceSpec } = contract;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const spineIdx = boneIdx.get('spine') ?? hipsIdx;
  const chestIdx = boneIdx.get('chest') ?? spineIdx;
  const neckIdx = boneIdx.get('neck') ?? chestIdx;
  const headIdx = boneIdx.get('head') ?? neckIdx;

  const hipBottomY = lm.pubicSymphysis[1] - contract.measurements.heightM * 0.024;
  const neckBaseY = jointMap['neck'].worldPos[1];
  const headBaseY = jointMap['head'].worldPos[1];
  const waistY = jointMap['spine'].worldPos[1];
  const chestY = jointMap['chest'].worldPos[1];

  const RING_SEGS = 32;
  const TORSO_ROWS = 20;
  const NECK_ROWS = 5;

  const rings: number[][] = [];

  // Bottom pelvic seal cap tucked between the thighs
  const bottomCenterIdx = builder.addVertex(
    [0, hipBottomY - contract.measurements.thighRadiusM * 0.22, 0],
    [0, -1, 0],
    [0.5, 0],
    tintColor(skinRgb, 0.80),
    [hipsIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  for (let r = 0; r <= TORSO_ROWS; r++) {
    const u = r / TORSO_ROWS;
    const y = hipBottomY + u * (neckBaseY - hipBottomY);

    // Smooth axial bone weights across hips -> spine -> chest -> neck
    // Matches torso garments and rigid cuirass in [0.42, 0.88] so breathing/twist never clips!
    let bw: { bones: [number, number, number, number]; weights: [number, number, number, number] };
    if (u < 0.34) {
      const t = u / 0.34;
      bw = blendTwoBones(hipsIdx, spineIdx, t * t * (3 - 2 * t) * 0.85);
    } else if (u < 0.42) {
      const t = (u - 0.34) / 0.08;
      bw = blendTwoBones(spineIdx, chestIdx, t * t * (3 - 2 * t));
    } else if (u <= 0.905) {
      bw = { bones: [chestIdx, 0, 0, 0], weights: [1, 0, 0, 0] };
    } else {
      const t = (u - 0.905) / 0.095;
      bw = blendTwoBones(chestIdx, neckIdx, t * 0.55);
    }

    // Round the lowest pelvic floor row (r === 0) slightly inward to form the gluteal/inguinal saddle
    const pelvicFloorTaper = r === 0 ? 0.76 : r === 1 ? 0.93 : 1.0;

    const rowRing: number[] = [];
    for (let s = 0; s < RING_SEGS; s++) {
      const theta = (s / RING_SEGS) * Math.PI * 2;
      const sample = sampleBodyCrossSection(contract, 'torso', u, theta);

      // Subtle anatomical shading (inframammary crease, sternal furrow, clavicle highlight, construct panel seams)
      let shade = 0.96 + 0.04 * sample.nz;
      if (raceSpec.isConstruct) {
        // Warforged construct chestplate dark chassis joints vs steel plates
        const seamBand = Math.abs(u - 0.36) < 0.04 || Math.abs(u - 0.68) < 0.03;
        shade = seamBand ? 0.68 : 1.04;
      } else if (u > 0.50 && u < 0.58 && Math.sin(theta) > 0.3) {
        shade *= 0.91; // Inframammary / sub-pectoral shadow plane
      }
      if (!raceSpec.isConstruct) {
        const snT = Math.sin(theta);
        const cT = Math.cos(theta);
        // Ventral countershading — pale underbelly on furry beast races
        if (contract.params.muzzleProjection >= 0.4 && snT > 0.2 && u < 0.5) {
          shade *= 1 + 0.10 * snT * (1 - u / 0.5);
        }
        // Navel shadow — subtle umbilical dent low on the abdomen front
        if (Math.abs(u - 0.45) < 0.012 && snT > 0.55 && Math.abs(cT) < 0.14) {
          shade *= 0.82;
        }
        // Pectoral highlight + sternal groove, scaled by chest volume
        if (snT > 0.35 && u > 0.52 && u < 0.70) {
          const pecEnv =
            Math.exp(-Math.pow((u - 0.61) / 0.08, 2)) * Math.exp(-Math.pow(cT / 0.45, 2));
          shade *= 1 + (0.05 + 0.06 * contract.params.chestVolume) * pecEnv * snT;
          const groove =
            Math.exp(-Math.pow((u - 0.60) / 0.11, 2)) * Math.exp(-Math.pow(cT / 0.09, 2));
          shade *= 1 - 0.09 * groove * snT;
        }
        // Rectus abdominis — three transverse creases + midline, softer on females
        if (snT > 0.4 && u > 0.30 && u < 0.50 && Math.abs(cT) < 0.34) {
          let crease = 0;
          for (let k = 0; k < 3; k++) {
            crease += Math.exp(-Math.pow((u - (0.345 + k * 0.052)) / 0.009, 2));
          }
          crease = Math.min(1, crease);
          const midline = Math.exp(-Math.pow(cT / 0.055, 2));
          const abK = contract.sex === 'female' ? 0.5 : 1.0;
          shade *= 1 - (0.10 * crease + 0.07 * midline) * snT * abK;
        }
        // Deltoid caps near the shoulder line, gluteal shelf low on the back
        if (u > 0.86 && Math.abs(cT) > 0.5) {
          shade *= 1 + 0.05 * Math.min(1, (u - 0.86) / 0.08) * snT;
        }
        if (snT < -0.3 && u < 0.16) {
          shade *= 1.04;
        }
        // Posterior anatomy: spine groove, scapular planes, clavicle channels,
        // gluteal cleft — all subtle so they read as form, not dirt.
        if (snT < -0.45 && Math.abs(cT) < 0.09 && u > 0.28 && u < 0.82) {
          shade *= 1 - 0.07 * -snT;
        }
        if (snT < -0.2 && u > 0.5 && u < 0.72 && Math.abs(Math.abs(cT) - 0.55) < 0.18) {
          shade *= 0.95;
        }
        if (u > 0.87 && u < 0.96 && Math.abs(cT) > 0.5 && snT > -0.3) {
          shade *= 0.95;
        }
        if (snT < -0.55 && Math.abs(cT) < 0.08 && u < 0.14) {
          shade *= 0.9;
        }
        // Armpit shadow on the torso wall under the armhole (pairs with the
        // limb-side cavity shading) + trapezius ridge highlight sloping from
        // the neck toward the shoulder.
        const armpit =
          Math.exp(-Math.pow((u - 0.76) / 0.09, 2)) *
          Math.exp(-Math.pow((Math.abs(cT) - 0.8) / 0.2, 2)) *
          (0.55 + 0.45 * Math.max(0, snT));
        shade *= 1 - 0.14 * armpit;
        const trap =
          Math.exp(-Math.pow((u - 0.845) / 0.05, 2)) *
          Math.exp(-Math.pow((Math.abs(cT) - 0.62) / 0.25, 2)) *
          Math.max(0, -snT);
        shade *= 1 + 0.045 * trap;
        // Iliac crest: subtle bony ridge highlight on the lateral pelvis,
        // most visible on lean builds where the hip bone shows through.
        const iliac =
          Math.exp(-Math.pow((u - 0.19) / 0.08, 2)) *
          Math.exp(-Math.pow((Math.abs(cT) - 0.78) / 0.18, 2));
        shade *= 1 + 0.05 * iliac * (1.15 - contract.params.muscularity * 0.5);
      }
      const baseTorsoRgb: [number, number, number] =
        contract.bodyPlan === 'centaur' && u < 0.28 ? hexToRgb('#4a2716') : skinRgb;
      const vertCol = tintColor(
        baseTorsoRgb,
        shade * furMottle(contract, u, s / RING_SEGS),
        u > 0.65 ? 0.15 : 0,
      );

      // Clavicle/shoulder lateral weight blend near top collar above rigid chestplate zone
      let finalBones = bw.bones;
      let finalWeights = bw.weights;
      if (u > 0.905 && Math.abs(Math.cos(theta)) > 0.65) {
        const side = Math.cos(theta) > 0 ? 'L' : 'R';
        const clavIdx = boneIdx.get(`clavicle.${side}`) ?? chestIdx;
        const latShare = Math.min(0.45, ((u - 0.905) / 0.095) * ((Math.abs(Math.cos(theta)) - 0.65) / 0.35));
        finalBones = [chestIdx, clavIdx, bw.bones[0], 0];
        finalWeights = [1 - latShare, latShare, 0, 0];
      }

      const vIdx = builder.addVertex(
        [sample.x * pelvicFloorTaper, y, (sample.z - sample.centerZ) * pelvicFloorTaper + sample.centerZ],
        [sample.nx, 0.05, sample.nz],
        [s / RING_SEGS, u * 0.75],
        vertCol,
        finalBones,
        finalWeights,
      );
      rowRing.push(vIdx);
    }
    rings.push(rowRing);
  }

  // Neck rows up to head base
  for (let r = 1; r <= NECK_ROWS; r++) {
    const u = r / NECK_ROWS;
    const y = neckBaseY + u * (headBaseY - neckBaseY);
    const hunchZ = jointMap['neck'].worldPos[2] * (1 - u) + jointMap['head'].worldPos[2] * u;
    const bw = blendTwoBones(neckIdx, headIdx, Math.max(0, (u - 0.5) / 0.5) * 0.65);

    const rowRing: number[] = [];
    for (let s = 0; s < RING_SEGS; s++) {
      const theta = (s / RING_SEGS) * Math.PI * 2;
      const sample = sampleBodyCrossSection(contract, 'neck', u, theta);
      // Throat definition: subtle anterior highlight + submandibular shadow.
      let nShade = 0.94 + 0.05 * sample.nz;
      if (!raceSpec.isConstruct) {
        const snN = Math.sin(theta);
        const cN = Math.cos(theta);
        const throat = Math.max(0, snN) * Math.exp(-Math.pow(cN / 0.4, 2));
        nShade *= 1 + 0.05 * throat * (0.4 + 0.6 * u);
        if (snN > 0.4 && u < 0.35) nShade *= 0.93;
        // Neck trap: posterior-lateral hollow behind the SCM where the neck
        // meets the trapezius slope — strongest low on the neck.
        const trapN =
          Math.max(0, -snN) *
          Math.exp(-Math.pow((Math.abs(cN) - 0.55) / 0.35, 2)) *
          Math.max(0, 1 - u / 0.55);
        nShade *= 1 - 0.09 * trapN;
        // Supraclavicular hollow: shallow dip above the collarbones, front-side.
        const supra =
          Math.max(0, snN) *
          Math.exp(-Math.pow((Math.abs(cN) - 0.5) / 0.3, 2)) *
          Math.exp(-Math.pow((u - 0.12) / 0.18, 2));
        nShade *= 1 - 0.06 * supra;
        // Sternocleidomastoid: paired diagonal cords on the anterior neck,
        // running from mastoid (high, lateral) down to sternum (low, medial).
        if (snN > 0.3) {
          const scmPhase = u * 2.2 + cN * 1.1;
          const scm = Math.pow(Math.max(0, Math.sin(scmPhase * Math.PI)), 6);
          const scmMask =
            Math.exp(-Math.pow((Math.abs(cN) - 0.38) / 0.22, 2)) *
            Math.exp(-Math.pow((u - 0.45) / 0.4, 2));
          nShade *= 1 - 0.07 * scm * scmMask * snN;
        }
      }
      const vIdx = builder.addVertex(
        [sample.x, y, sample.z + hunchZ],
        [sample.nx, 0.04, sample.nz],
        [s / RING_SEGS, 0.75 + u * 0.25],
        tintColor(skinRgb, nShade * furMottle(contract, u, s / RING_SEGS), 0.1),
        bw.bones,
        bw.weights,
      );
      rowRing.push(vIdx);
    }
    rings.push(rowRing);
  }

  // Adam's apple — subtle laryngeal protrusion on the anterior neck (males).
  if (
    contract.sex === 'male' &&
    !raceSpec.isConstruct &&
    contract.params.muzzleProjection < 0.4
  ) {
    const aaU = 0.45;
    const neckLen = headBaseY - neckBaseY;
    const aaY = neckBaseY + aaU * neckLen;
    const aaHunchZ = jointMap['neck'].worldPos[2] * (1 - aaU) + jointMap['head'].worldPos[2] * aaU;
    const aaS = sampleBodyCrossSection(contract, 'neck', aaU, Math.PI * 0.5);
    const neckR = Math.abs(aaS.z) || neckLen * 0.4;
    const protrude = neckR * 0.18;
    const aaC: Vec3 = [aaS.x, aaY, aaS.z + aaHunchZ + protrude * 0.45];
    const aaRx = neckR * 0.30;
    const aaRy = neckLen * 0.30;
    const aaRz = protrude * 0.95;
    const aaBw = blendTwoBones(neckIdx, headIdx, 0.3);
    const aaRgb = tintColor(skinRgb, 0.88, -0.02);
    const AA_SEGS = 8;
    const AA_RINGS = 3;
    const aaRings: number[][] = [];
    for (let r = 0; r <= AA_RINGS; r++) {
      const phi = (r / AA_RINGS) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const ring: number[] = [];
      for (let s = 0; s < AA_SEGS; s++) {
        const a = (s / AA_SEGS) * Math.PI * 2;
        ring.push(
          builder.addVertex(
            [
              aaC[0] + sinP * Math.cos(a) * aaRx,
              aaC[1] + cosP * aaRy,
              aaC[2] + sinP * Math.sin(a) * aaRz,
            ],
            [Math.cos(a) * sinP, cosP * 0.6, Math.sin(a) * sinP],
            [s / AA_SEGS, r / AA_RINGS],
            tintColor(aaRgb, 0.9 + 0.2 * Math.max(0, cosP)),
            aaBw.bones,
            aaBw.weights,
          ),
        );
      }
      aaRings.push(ring);
    }
    const aaTop = builder.addVertex(
      [aaC[0], aaC[1] + aaRy, aaC[2]],
      [0, 1, 0.3],
      [0.5, 0],
      tintColor(aaRgb, 1.0),
      aaBw.bones,
      aaBw.weights,
    );
    const aaBot = builder.addVertex(
      [aaC[0], aaC[1] - aaRy, aaC[2]],
      [0, -1, 0.3],
      [0.5, 1],
      tintColor(aaRgb, 0.8),
      aaBw.bones,
      aaBw.weights,
    );
    builder.capRing(aaRings[0], aaTop, true);
    for (let i = 0; i < aaRings.length - 1; i++) {
      builder.stitchRings(aaRings[i], aaRings[i + 1]);
    }
    builder.capRing(aaRings[aaRings.length - 1], aaBot, false);
  }

  builder.capRing(rings[0], bottomCenterIdx, false);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }

  // Clavicle (collarbone) ridges — thin subcutaneous lines sternum -> shoulder.
  if (!raceSpec.isConstruct) {
    appendClavicles(builder, contract, boneIdx, skinRgb);
  }
}

function appendClavicles(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
): void {
  const { jointMap, measurements: m } = contract;
  const chestIdx = boneIdx.get('chest') ?? 0;
  const clavCol = tintColor(skinRgb, 1.07, 0.04);
  const tubeR = m.heightM * 0.0055;

  for (const side of ['L', 'R'] as const) {
    const clavIdx = boneIdx.get(`clavicle.${side}`) ?? chestIdx;
    const jClav = jointMap[`clavicle.${side}`]?.worldPos;
    const jArm = jointMap[`upperArm.${side}`]?.worldPos;
    if (!jClav || !jArm) continue;

    // Path: medial clavicle joint -> ~55% toward the shoulder joint, nudged
    // anteriorly so the ridge emerges through the upper-chest skin.
    const STEPS = 5;
    const SEGS = 8;
    const rings: number[][] = [];
    const path: Vec3[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      path.push([
        jClav[0] + (jArm[0] - jClav[0]) * 0.55 * t,
        jClav[1] + (jArm[1] - jClav[1]) * 0.45 * t,
        jClav[2] + (jArm[2] - jClav[2]) * 0.55 * t + m.heightM * 0.006 * Math.sin(t * Math.PI),
      ]);
    }
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const p = path[i];
      const pPrev = path[Math.max(0, i - 1)];
      const pNext = path[Math.min(STEPS, i + 1)];
      // Tangent along the path.
      let tx = pNext[0] - pPrev[0];
      let ty = pNext[1] - pPrev[1];
      let tz = pNext[2] - pPrev[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      // Perpendicular frame: e1 horizontal across the bone, e2 = t x e1
      // (mostly vertical for a near-horizontal bone path). The ellipse is
      // wide across e1 and thin along e2 so the ridge hugs the chest wall.
      let e1x = -tz;
      let e1z = tx;
      const e1l = Math.hypot(e1x, e1z) || 1;
      e1x /= e1l;
      e1z /= e1l;
      const e2x = ty * e1z - tz * 0;
      const e2y = tz * e1x - tx * e1z;
      const e2z = tx * 0 - ty * e1x;
      const e2n = Math.hypot(e2x, e2y, e2z) || 1;
      const bw = blendTwoBones(chestIdx, clavIdx, t * 0.8);
      const ring: number[] = [];
      for (let s = 0; s < SEGS; s++) {
        const a = (s / SEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const ox = e1x * ca * tubeR + (e2x / e2n) * sa * tubeR * 0.45;
        const oy = (e2y / e2n) * sa * tubeR * 0.45;
        const oz = e1z * ca * tubeR + (e2z / e2n) * sa * tubeR * 0.45;
        ring.push(
          builder.addVertex(
            [p[0] + ox, p[1] + oy, p[2] + oz],
            [e1x * ca + (e2x / e2n) * sa * 0.4, (e2y / e2n) * sa * 0.7, e1z * ca + (e2z / e2n) * sa * 0.4],
            [s / SEGS, t],
            tintColor(clavCol, 0.95 + 0.08 * t),
            bw.bones,
            bw.weights,
          ),
        );
      }
      rings.push(ring);
    }
    for (let i = 0; i < rings.length - 1; i++) {
      builder.stitchRings(rings[i], rings[i + 1]);
    }
    // Cap both ends with pole verts extended along the path tangent.
    const endTangent = (i: number): Vec3 => {
      const pPrev = path[Math.max(0, i - 1)];
      const pNext = path[Math.min(STEPS, i + 1)];
      const dx = pNext[0] - pPrev[0];
      const dy = pNext[1] - pPrev[1];
      const dz = pNext[2] - pPrev[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      return [dx / l, dy / l, dz / l];
    };
    const t0 = endTangent(0);
    const t1 = endTangent(STEPS);
    const capA = builder.addVertex(
      [path[0][0] - t0[0] * tubeR * 0.8, path[0][1] - t0[1] * tubeR * 0.8, path[0][2] - t0[2] * tubeR * 0.8],
      [-t0[0], -t0[1], -t0[2]],
      [0.5, 0],
      tintColor(clavCol, 0.9),
      [chestIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    const capB = builder.addVertex(
      [path[STEPS][0] + t1[0] * tubeR * 0.8, path[STEPS][1] + t1[1] * tubeR * 0.8, path[STEPS][2] + t1[2] * tubeR * 0.8],
      [t1[0], t1[1], t1[2]],
      [0.5, 1],
      tintColor(clavCol, 1.0),
      [clavIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(rings[0], capA, false);
    builder.capRing(rings[rings.length - 1], capB, true);
  }
}

// ============================================================================
// STRUCTURED CRANIOFACIAL HEAD, EYES, EARS, HORNS, TUSKS & BEARD
// ============================================================================

function appendCraniofacialHead(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  palette: BodyPaletteColors,
): void {
  const { landmarks: lm, params: p, raceSpec, jointMap } = contract;
  const headIdx = boneIdx.get('head') ?? 0;
  const jawIdx = boneIdx.get('jaw') ?? headIdx;
  const neckIdx = boneIdx.get('neck') ?? headIdx;

  const skinRgb = hexToRgb(palette.skinHex);
  const lipRgb = palette.lipHex
    ? hexToRgb(palette.lipHex)
    : tintColor(skinRgb, 0.84, 0.65);
  const irisRgb = hexToRgb(palette.eyeIrisHex || '#4a7a9c');
  const hornRgb = hexToRgb(palette.hornHex || '#3d332c');
  const hairRgb = hexToRgb(palette.hairHex || '#4a3222');

  const headBaseY = jointMap['head'].worldPos[1];
  const topY = lm.cranialVertex[1];
  const headH = topY - headBaseY;
  const centerZ = jointMap['head'].worldPos[2];

  const baseRx = headH * 0.36 * (0.92 + 0.12 * p.jawWidth);
  const baseRz = headH * 0.42;
  const snoutProj = headH * 0.32 * p.muzzleProjection;

  const HEAD_SEGS = 44;
  const HEAD_ROWS = 26;
  const headRings: number[][] = [];

  // Shared surface evaluator so eyes, ears, horns, and tusks lock 100% onto the actual skull/jaw surface!
  const evalHeadSurface = (v: number, theta: number): {
    pos: Vec3;
    isSocket: boolean;
    isLip: boolean;
    isNostril: boolean;
    isNosePad: boolean;
  } => {
    // True spherical / super-ellipsoid cranial vault: horizontal tangent at the apex (derivative -> 0)
    // Never an acorn/conical cone tip! (Rendering Hall of Shame #11 fix)
    const isHippo = raceSpec.skullArchetype === 'hippo_muzzle';
    const vDomeThreshold = isHippo ? 0.68 : 0.60;
    const uDome = v > vDomeThreshold ? (v - vDomeThreshold) / (1 - vDomeThreshold) : 0;
    const y =
      v <= vDomeThreshold
        ? headBaseY + v * headH
        : headBaseY + headH * (vDomeThreshold + (1 - vDomeThreshold) * (isHippo ? uDome * 0.94 : Math.sin(uDome * Math.PI * 0.5)));

    const domeFactor =
      v < 0.16
        ? 0.56 + (v / 0.16) * 0.36
        : v <= vDomeThreshold
          ? 0.92 + 0.08 * Math.sin(((v - 0.16) / (vDomeThreshold - 0.16)) * Math.PI)
          : isHippo
            ? Math.pow(Math.max(0.01, 1 - Math.pow(uDome, 3.6)), 0.30)
            : Math.sqrt(Math.max(0.01, 1 - Math.pow(uDome, 2.2)));

    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    const absC = Math.abs(c);

    let rx = baseRx * domeFactor;
    let rz = baseRz * domeFactor;

    // 1. Mandible, Gonial Jaw Angle, Chin V-Taper & Submandibular Shelf (v < 0.44)
    // Carves a natural lower jaw plane, V-tapers the anterior mandible toward the chin,
    // and tucks the posterior sub-occipital nape inward toward the neck instead of
    // leaving a vertical cylinder at the back of the skull.
    if (v < 0.44 && sn < -0.05) {
      const napeTuck = ((0.44 - v) / 0.44) * Math.min(1, -sn);
      rz *= 1 - 0.28 * napeTuck;
      rx *= 1 - 0.16 * napeTuck;
    }
    if (v < 0.40 && sn > 0) {
      const chinTaper = ((0.40 - v) / 0.40) * Math.pow(Math.max(0, sn), 1.2);
      rx *= 1 - 0.22 * chinTaper;
    }
    if (v < 0.36 && sn > -0.25) {
      const jawEnv = 1 - v / 0.36;
      rx *= 0.88 + 0.16 * p.jawWidth * (1 - 0.3 * jawEnv);
      if (v > 0.11 && absC > 0.45 && sn < 0.62) {
        const gonialAngle =
          Math.sin(((v - 0.11) / 0.25) * Math.PI) *
          Math.exp(-Math.pow((absC - 0.72) / 0.18, 2));
        rx *= 1 + (0.045 + 0.04 * p.jawWidth) * gonialAngle;
      }
      if (v < 0.16 && sn > 0.05) {
        const subShelf = 1 - v / 0.16;
        rz *= 1 - 0.12 * subShelf * Math.min(1, sn);
      }
    }

    // 1b. Squamous Temporal Planes (v in [0.56, 0.78], lateral sides)
    // Slightly flattens the sides of the cranium above the ears so light breaks
    // cleanly along the temporal ridge instead of reading as a uniform sphere.
    if (v > 0.56 && v < 0.78 && absC > 0.70 && sn > -0.15 && sn < 0.68) {
      const tempV = Math.sin(((v - 0.56) / 0.22) * Math.PI);
      const tempAngle = Math.exp(-Math.pow((absC - 0.86) / 0.15, 2));
      rx *= 1 - 0.045 * tempV * tempAngle;
    }

    // 2. Zygomatic Cheekbones (v in [0.34, 0.56], |c| ~ 0.68, sn > 0)
    if (sn > 0 && v > 0.32 && v < 0.58) {
      const zygoV = Math.sin(((v - 0.32) / 0.26) * Math.PI);
      const zygoAngle = Math.exp(-Math.pow((absC - 0.68) / 0.22, 2));
      const zygoAmp =
        raceSpec.skullArchetype === 'elven_angular' || raceSpec.skullArchetype === 'gith_gaunt'
          ? 0.12
          : 0.08;
      rx *= 1 + zygoAmp * zygoV * zygoAngle;
      rz *= 1 + zygoAmp * 0.6 * zygoV * zygoAngle;
    }

    // 3. Recessed Orbital Sockets (v in [0.46, 0.60], |c| in [0.22, 0.62], sn > 0.45)
    let isSocket = false;
    if (sn > 0.45 && v > 0.46 && v < 0.60) {
      const socketV = Math.sin(((v - 0.46) / 0.14) * Math.PI);
      const socketH = Math.exp(-Math.pow((absC - 0.40) / 0.15, 2));
      const recess = socketV * socketH;
      if (recess > 0.22) {
        isSocket = true;
        rz *= 1 - 0.18 * recess;
      }
    }

    // 4. Supraorbital Brow Ridge (v in [0.58, 0.72], sn > 0.35)
    if (sn > 0.35 && v > 0.58 && v < 0.72) {
      const browV = Math.sin(((v - 0.58) / 0.14) * Math.PI);
      const browH = Math.exp(-Math.pow(absC / 0.64, 2));
      rz += headH * (0.022 + 0.032 * p.browProminence) * browV * browH;
    }

    // 5. Nasal Bridge / Beast Muzzle / Snout Projection (sn > 0.30, v in [0.08, 0.65])
    let extraZ = 0;
    let isLip = false;
    let isNostril = false;
    let isNosePad = false;
    if (sn > 0.30 && v > 0.08 && v < 0.65) {
      if (p.muzzleProjection > 0.45) {
        // Nonhuman snout (Dragonborn, Minotaur, Tabaxi, Giff) with smooth glabella-to-bridge
        // ramp (v in [0.38, 0.64]) so the snout blends organically into the brow and cheeks.
        const isHippo = raceSpec.skullArchetype === 'hippo_muzzle';
        const isBovine = raceSpec.skullArchetype === 'bovine_horned';
        const isFeline = raceSpec.skullArchetype === 'feline_muzzle';
        const muzzleWidth = isHippo ? 0.66 : isBovine ? 0.52 : isFeline ? 0.36 : 0.44;
        const muzzleH = Math.exp(-Math.pow(absC / muzzleWidth, 2));

        // Separate upper muzzle box (v in [0.23, 0.52]) and lower mandible jaw (v in [0.08, 0.22])
        // with a clear mouth cleft indentation at v ~ 0.21 plus dorsal bridge ramp up to v=0.64.
        const mouthCleft = Math.exp(-Math.pow((v - 0.21) / 0.032, 2));
        const upperMuzzleEnv =
          v >= 0.21 && v <= 0.56 ? Math.sin(((0.56 - v) / 0.35) * Math.PI * 0.85) : 0;
        const bridgeRamp =
          v > 0.38 && v < 0.64
            ? Math.sin(((0.64 - v) / 0.26) * Math.PI * 0.5) *
              0.42 *
              Math.exp(-Math.pow(absC / (muzzleWidth * 0.52), 2))
            : 0;
        const lowerJawEnv = v < 0.21 ? Math.sin(((v - 0.08) / 0.13) * Math.PI * 0.90) * 0.78 : 0;
        const muzzleProfile = Math.max(0, (upperMuzzleEnv + lowerJawEnv) * (1 - 0.32 * mouthCleft));

        extraZ +=
          snoutProj *
          (muzzleProfile * muzzleH + bridgeRamp * 0.55) *
          Math.pow(sn, 0.8);
        if (isHippo && v > 0.22 && v < 0.46) {
          rx += headH * 0.085 * muzzleH * upperMuzzleEnv;
        }
        isLip = Math.abs(v - 0.21) < 0.026 && absC < muzzleWidth * 0.85;
        // Sculpted nostrils & rhinarium nose pad at snout tip
        const nostrilV = isHippo ? 0.42 : 0.37;
        const nostrilC = isHippo ? 0.25 : 0.18;
        if (Math.abs(v - nostrilV) < 0.032 && Math.abs(absC - nostrilC) < 0.065 && sn > 0.78) {
          isNostril = true;
          extraZ -= headH * 0.016;
        } else if ((isBovine || isFeline) && v > 0.28 && v < 0.42 && absC < 0.24 && sn > 0.82) {
          isNosePad = true;
        }
      } else if (v < 0.56) {
        // Humanoid / Elven / Dwarven / Orcish subtle bony nasal foundation + recessed
        // mouth cleft underneath the dedicated 3D nose and 3D lips sub-meshes.
        if (v >= 0.32 && v <= 0.54 && absC < 0.24) {
          const noseU = (0.54 - v) / 0.22;
          const noseProfile = Math.sin(noseU * Math.PI * 0.78);
          const noseW = v < 0.38 ? 0.18 : 0.11;
          const noseH = Math.exp(-Math.pow(absC / noseW, 2));
          const noseScale = raceSpec.skullArchetype === 'gith_gaunt' ? 0.50 : 0.65;
          extraZ += headH * 0.044 * noseScale * noseProfile * noseH;
          if (Math.abs(v - 0.34) < 0.020 && Math.abs(absC - 0.10) < 0.040) {
            isNostril = true;
          }
        }
        // Subtle philtrum channel & oral seam recess behind the 3D vermilion lips
        if (v >= 0.17 && v <= 0.31 && absC < 0.30) {
          const lipH = Math.exp(-Math.pow(absC / 0.24, 2));
          const isSeam = Math.abs(v - 0.23) < 0.022;
          const depth = isSeam ? -0.015 : 0.011;
          extraZ += headH * depth * lipH;
          isLip = Math.abs(v - 0.23) < 0.032 && absC < 0.22;
        }
        // Chin mental protuberance (v in [0.04, 0.15], absC < 0.28)
        if (v >= 0.04 && v <= 0.15 && absC < 0.28) {
          const chinH = Math.exp(-Math.pow(absC / 0.22, 2));
          extraZ += headH * 0.028 * chinH * Math.sin(((v - 0.04) / 0.11) * Math.PI);
        }
      }
    }

    const x = rx * c;
    const z = rz * sn + extraZ + centerZ;
    return { pos: [x, y, z], isSocket, isLip, isNostril, isNosePad };
  };

  for (let r = 0; r <= HEAD_ROWS; r++) {
    const v = r / HEAD_ROWS;
    const ring: number[] = [];
    for (let s = 0; s < HEAD_SEGS; s++) {
      const theta = (s / HEAD_SEGS) * Math.PI * 2;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      const absC = Math.abs(c);

      const surf = evalHeadSurface(v, theta);

      let bw: { bones: [number, number, number, number]; weights: [number, number, number, number] } = {
        bones: [headIdx, 0, 0, 0],
        weights: [1, 0, 0, 0],
      };
      if (v < 0.12 && sn < 0) {
        bw = blendTwoBones(neckIdx, headIdx, v / 0.12);
      } else if (v < 0.22 && sn > 0.25) {
        bw = blendTwoBones(jawIdx, headIdx, v / 0.22);
      }

      let col = surf.isNostril
        ? tintColor(skinRgb, 0.28)
        : surf.isNosePad
          ? tintColor(skinRgb, 0.42, 0.15)
          : surf.isLip
            ? lipRgb
            : tintColor(skinRgb, surf.isSocket ? 0.80 : 0.96 + 0.05 * sn, v > 0.3 && v < 0.55 ? 0.18 : 0);
      // Deterministic facial mottling — sparse freckles plus faint warm blush —
      // on mostly-skinned organic faces only (no construct plates, no muzzles).
      const isPlainSkin = !(surf.isNostril || surf.isNosePad || surf.isLip);
      if (isPlainSkin && !raceSpec.isConstruct && p.muzzleProjection < 0.5) {
        const faceU = s / HEAD_SEGS;
        const nose = Math.exp(-Math.pow((v - 0.33) / 0.09, 2)) * Math.exp(-Math.pow(c / 0.16, 2));
        const cheek =
          Math.exp(-Math.pow((v - 0.40) / 0.11, 2)) *
          Math.exp(-Math.pow((absC - 0.33) / 0.15, 2));
        const mask = Math.min(1, (nose * 1.3 + cheek * 0.9) * Math.max(0, sn));
        if (mask > 0.05) {
          const blotch = skinBlotch(faceU * 5 + 3, v * 5, contract.seed ^ 0x51f15e) * 0.05 * mask;
          const freck = skinFreckle(faceU, v, contract.seed ^ 0x9e3779) * 0.16 * mask;
          const k = 1 - freck + blotch;
          col = [col[0] * k, col[1] * k * 1.02, col[2] * k * 0.98];
        }
        // Facial structure: zygomatic (cheekbone) highlight + philtrum groove.
        const zygomatic =
          Math.exp(-Math.pow((v - 0.47) / 0.06, 2)) *
          Math.exp(-Math.pow((absC - 0.52) / 0.16, 2)) *
          Math.max(0, sn);
        col = [
          Math.min(1, col[0] * (1 + 0.05 * zygomatic)),
          Math.min(1, col[1] * (1 + 0.05 * zygomatic)),
          Math.min(1, col[2] * (1 + 0.045 * zygomatic)),
        ];
        if (v > 0.29 && v < 0.335 && absC < 0.06 && sn > 0.55) {
          col = [col[0] * 0.86, col[1] * 0.82, col[2] * 0.80];
        }
      }
      // Orc/goblinoid war paint — seeded pigment stripes on the cheeks plus a
      // brow-band, on plain skin only.
      const orcishFace =
        raceSpec.skullArchetype === 'orcish_tusked' ||
        raceSpec.skullArchetype === 'goblinoid_broad';
      if (orcishFace && isPlainSkin && sn > 0.35) {
        const jSeed = ((contract.seed ^ 0x77a51) % 997) / 997;
        let paint = 0;
        if (v > 0.30 && v < 0.50 && absC > 0.12 && absC < 0.58) {
          const cheekMask =
            Math.exp(-Math.pow((v - 0.40) / 0.11, 2)) *
            Math.exp(-Math.pow((absC - 0.35) / 0.22, 2));
          const dir = c >= 0 ? 1 : -1;
          const ph1 = v * 16 + c * dir * 5 + jSeed * 6;
          const ph2 = v * 11 - c * dir * 4 + jSeed * 4;
          paint = Math.max(
            Math.pow(Math.max(0, Math.sin(ph1 * Math.PI)), 10),
            Math.pow(Math.max(0, Math.sin(ph2 * Math.PI)), 14) * 0.8,
          ) * cheekMask;
        }
        if (v > 0.56 && v < 0.68 && absC < 0.55) {
          const bandMask =
            Math.exp(-Math.pow((v - 0.62) / 0.05, 2)) * Math.exp(-Math.pow(c / 0.5, 2));
          paint = Math.max(
            paint,
            Math.pow(Math.max(0, Math.sin((v * 22 + jSeed * 9) * Math.PI)), 12) * bandMask,
          );
        }
        if (paint > 0.05) {
          col = [col[0] * (1 - 0.5 * paint), col[1] * (1 - 0.5 * paint), col[2] * (1 - 0.45 * paint)];
        }
      }
      // Drow tattoos — fine silvery branching marks arcing temple -> jaw,
      // with seeded dot accents. Lightens toward pale lavender, not darkens.
      if (contract.raceId.includes('drow') && isPlainSkin && sn > 0.35) {
        const tSeed = ((contract.seed ^ 0xd2071) % 991) / 991;
        let tat = 0;
        if (v > 0.30 && v < 0.64 && absC > 0.15 && absC < 0.6) {
          const cheekMask =
            Math.exp(-Math.pow((v - 0.45) / 0.16, 2)) * Math.exp(-Math.pow((absC - 0.38) / 0.2, 2));
          const arc = Math.sin(v * 9 + tSeed * 5 + c * 2);
          const strand = Math.pow(
            Math.max(0, Math.sin((v * 14 + arc * 1.5 + tSeed * 7) * Math.PI)),
            16,
          );
          const dot = skinFreckle((s / HEAD_SEGS) * 3, v * 3, contract.seed ^ 0xd2071) * 0.7;
          tat = Math.min(1, strand + dot) * cheekMask;
        }
        if (tat > 0.05) {
          col = [
            Math.min(1, col[0] + (0.75 - col[0]) * 0.55 * tat),
            Math.min(1, col[1] + (0.72 - col[1]) * 0.55 * tat),
            Math.min(1, col[2] + (0.85 - col[2]) * 0.55 * tat),
          ];
        }
      }
      // Gith seam-scars — sparse angular chevrons across the gaunt cheeks,
      // cool psionic-cyan tint. Githzerai get tighter vertical seams.
      if (raceSpec.skullArchetype === 'gith_gaunt' && isPlainSkin && sn > 0.35) {
        const isZerai = contract.raceId.includes('zerai');
        const gSeed = ((contract.seed ^ 0x6a09e6) % 991) / 991;
        let seam = 0;
        if (v > 0.28 && v < 0.62 && absC > 0.12 && absC < 0.62) {
          const cheekMask =
            Math.exp(-Math.pow((v - 0.44) / 0.17, 2)) *
            Math.exp(-Math.pow((absC - 0.36) / 0.24, 2));
          // Two families of slanted scar lines; zerai bias them vertical.
          const slope = isZerai ? 0.4 : 1.0;
          const ph1 = v * 13 - c * slope * 6 + gSeed * 8;
          const ph2 = v * 9 + c * slope * 4 - gSeed * 5;
          seam = Math.max(
            Math.pow(Math.max(0, Math.sin(ph1 * Math.PI)), 14),
            Math.pow(Math.max(0, Math.sin(ph2 * Math.PI)), 18) * 0.7,
          ) * cheekMask;
        }
        if (seam > 0.05) {
          col = [
            Math.min(1, col[0] + (0.62 - col[0]) * 0.6 * seam),
            Math.min(1, col[1] + (0.85 - col[1]) * 0.6 * seam),
            Math.min(1, col[2] + (0.95 - col[2]) * 0.6 * seam),
          ];
        }
      }
      // Tiefling ember-veins — fine warm lines branching across the temples
      // and upper cheeks, as if hellfire runs near the surface.
      if (contract.raceId.includes('tiefling') && isPlainSkin && sn > 0.35) {
        const eSeed = ((contract.seed ^ 0x27d4eb) % 991) / 991;
        let vein = 0;
        if (v > 0.42 && v < 0.70 && absC > 0.14 && absC < 0.66) {
          const veinMask =
            Math.exp(-Math.pow((v - 0.56) / 0.15, 2)) *
            Math.exp(-Math.pow((absC - 0.4) / 0.22, 2));
          // Branching feel: two crossing sine families with seeded phase warp.
          const warp = Math.sin(v * 7 + eSeed * 9 + c * 3) * 1.4;
          vein = Math.max(
            Math.pow(Math.max(0, Math.sin((v * 16 + warp + c * 2.2) * Math.PI)), 18),
            Math.pow(Math.max(0, Math.sin((v * 11 - warp - c * 3.1 + eSeed * 4) * Math.PI)), 22) * 0.6,
          ) * veinMask;
        }
        if (vein > 0.05) {
          col = [
            Math.min(1, col[0] + (1.0 - col[0]) * 0.5 * vein),
            Math.min(1, col[1] + (0.42 - col[1]) * 0.5 * vein),
            Math.min(1, col[2] + (0.18 - col[2]) * 0.5 * vein),
          ];
        }
      }
      // Oral seam shadow — darkens the lip-cleft verts so the mouth reads as an
      // opening (and as a slit of teeth when the jaw bone rotates on strikes).
      if (!raceSpec.isConstruct && sn > 0.35) {
        const isMuzzleFace = p.muzzleProjection >= 0.4;
        const seamV = isMuzzleFace ? 0.21 : 0.23;
        const seamHalf = isMuzzleFace ? 0.024 : 0.015;
        const seamC = isMuzzleFace ? 0.34 : 0.28;
        if (Math.abs(v - seamV) < seamHalf && absC < seamC) {
          col = [col[0] * 0.40, col[1] * 0.30, col[2] * 0.34];
        }
      }
      if (raceSpec.isConstruct && v > 0.62 && absC < 0.18 && sn > 0.5) {
        col = [0.85, 0.68, 0.32];
      }

      const vIdx = builder.addVertex(
        surf.pos,
        [c, (v - 0.45) * 0.7, sn],
        [s / HEAD_SEGS, v],
        col,
        bw.bones,
        bw.weights,
      );
      ring.push(vIdx);
    }
    headRings.push(ring);
  }

  const chinCapIdx = builder.addVertex(
    [0, headBaseY, centerZ + baseRz * 0.18],
    [0, -1, 0.2],
    [0.5, 0],
    tintColor(skinRgb, 0.86),
    [jawIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  const crownCapIdx = builder.addVertex(
    [0, headBaseY + headH, centerZ],
    [0, 1, 0],
    [0.5, 1],
    tintColor(skinRgb, 1.0),
    [headIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  builder.capRing(headRings[0], chinCapIdx, false);
  for (let i = 0; i < headRings.length - 1; i++) {
    builder.stitchRings(headRings[i], headRings[i + 1]);
  }
  builder.capRing(headRings[headRings.length - 1], crownCapIdx, true);

  // 6. Surface-Locked Eyeballs, Irises, Pupils & 3-Ring 3D Palpebral Eyelid Folds
  const eyeRadius = headH * 0.056;
  const isMuzzledFace = p.muzzleProjection > 0.45;
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const eyeAngleOffset = isMuzzledFace ? 0.46 : 0.38;
    const eyeTheta = Math.PI * 0.5 - sx * eyeAngleOffset;
    const eyeSurf = evalHeadSurface(0.54, eyeTheta).pos;
    const browSurf = evalHeadSurface(0.62, eyeTheta).pos;
    const cheekSurf = evalHeadSurface(0.45, eyeTheta).pos;
    const frontChordZ = Math.max(eyeSurf[2], (browSurf[2] + cheekSurf[2]) * 0.5);
    // Seat eyeballs directly relative to their recessed orbital floor (especially on
    // muzzled faces so snout cheek surfaces never push the eyes forward like goggles).
    const socketZ = isMuzzledFace
      ? eyeSurf[2] - eyeRadius * 0.22
      : Math.min(eyeSurf[2], frontChordZ) - eyeRadius * 0.36;
    const eyeCenter: Vec3 = [
      eyeSurf[0] + sx * eyeRadius * 0.08,
      eyeSurf[1],
      socketZ,
    ];
    appendEyeballWithEyelid(builder, eyeCenter, eyeRadius, sx, headIdx, irisRgb, skinRgb, raceSpec.isConstruct, isMuzzledFace);
  }

  // 6B. Sculpted 3D Rhinarium Nose Pad & Flared Nostrils for Beast/Snouted Races (`Minotaur`, `Giff`, `Tabaxi`, `Dragonborn`)
  // OR Dedicated 3D Sculpted Nose & 3D Lips with Cupid's Bow for Humanoid / Elven / Dwarven / Orcish Faces
  if (p.muzzleProjection > 0.45) {
    const isHippo = raceSpec.skullArchetype === 'hippo_muzzle';
    const isBovine = raceSpec.skullArchetype === 'bovine_horned';
    const snoutTip = evalHeadSurface(isHippo ? 0.38 : 0.34, Math.PI * 0.5).pos;
    appendBeastRhinariumAndNostrils(builder, snoutTip, headH, isHippo, isBovine, headIdx, skinRgb);
  } else if (!raceSpec.isConstruct && raceSpec.skullArchetype !== 'avian_beaked') {
    appendSculptedHumanoidNose(builder, evalHeadSurface, headH, raceSpec.skullArchetype, headIdx, skinRgb);
    appendSculptedLips(builder, evalHeadSurface, headH, headIdx, jawIdx, skinRgb, lipRgb);
  }

  // 6C. Whiskers on the muzzle flanks of feline-kind beast races
  // (Tabaxi, Leonin, Harengon — Kenku are birds and skip).
  if (
    raceSpec.earArchetype === 'feline_tufted' &&
    p.muzzleProjection > 0.4 &&
    !contract.raceId.includes('kenku')
  ) {
    appendWhiskers(builder, evalHeadSurface, headH, headBaseY, centerZ, headIdx);
  }

  // 7. Surface-Locked Ears (Human, Elven, Gnomish, Gith, Feline, Bovine, Hippo, Goblin)
  if (raceSpec.earArchetype !== 'none') {
    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const isFeline = raceSpec.earArchetype === 'feline_tufted';
      const isHippo = raceSpec.skullArchetype === 'hippo_muzzle';
      const isBovine = raceSpec.earArchetype === 'bovine_horizontal';
      const earV = isFeline ? 0.76 : isHippo ? 0.68 : isBovine ? 0.60 : 0.50;
      const earTheta = sx > 0 ? (isFeline ? 0.58 : 0.08) : Math.PI - (isFeline ? 0.58 : 0.08);
      const earSurf = evalHeadSurface(earV, earTheta).pos;
      appendProceduralEar(builder, earSurf, sx, headH, p.earLength, raceSpec.earArchetype, headIdx, skinRgb);
    }
  }

  // 8. Surface-Locked 3D Frenet-Frame Horns (Tiefling swept/ram, Minotaur bull horns, Dragonborn cranial crests)
  if (raceSpec.hornArchetype !== 'none' && p.hornScale > 0.05) {
    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const isBull = raceSpec.hornArchetype === 'minotaur_bull';
      const hornV = isBull ? 0.74 : 0.72;
      const hornTheta = sx > 0 ? (isBull ? 0.32 : 0.62) : Math.PI - (isBull ? 0.32 : 0.62);
      const hornSurf = evalHeadSurface(hornV, hornTheta).pos;
      appendProceduralHorn(builder, hornSurf, sx, headH * p.hornScale, raceSpec.hornArchetype, headIdx, hornRgb);
    }
  }

  // 9. Surface-Locked Mandibular Tusks (Orc, Half-Orc, Bugbear, Giff) — rooted in the lower jaw and curving clear outside the upper lip!
  if (raceSpec.hasTusks) {
    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const isHippo = raceSpec.skullArchetype === 'hippo_muzzle';
      const tuskAngle = isHippo ? 0.44 : 0.34;
      const tuskTheta = Math.PI * 0.5 - sx * tuskAngle;
      // Root tusk into the lower jaw bone at v = 0.16 (below mouth cleft at v = 0.21)
      const jawSurf = evalHeadSurface(0.16, tuskTheta).pos;
      const tuskBase: Vec3 = [
        jawSurf[0] * 0.98,
        jawSurf[1] - headH * 0.012,
        jawSurf[2] + headH * (isHippo ? 0.018 : 0.008),
      ];
      appendTusk(builder, tuskBase, sx, headH * (isHippo ? 0.15 : 0.11), jawIdx);
    }
  }

  // 9b. Dentition — small ivory teeth seated inside the upper/lower jaw so the
  // animated jaw bone reveals them; embedded deep enough to stay hidden shut.
  if (!raceSpec.isConstruct && raceSpec.skullArchetype !== 'avian_beaked') {
    appendDentition(builder, evalHeadSurface, headH, headIdx, jawIdx, p.muzzleProjection);
  }
  // 9c. Oral cavity — dark recessed volume behind the lip seam so the animated
  // jaw reveals a mouth interior instead of hollow skull backfaces.
  if (!raceSpec.isConstruct) {
    appendOralCavity(builder, evalHeadSurface, headH, headIdx, p.muzzleProjection);
  }

  // 10. Sculpted Beard Clumps (for bearded dwarves / characters with beardFullness > 0.05)
  if (p.beardFullness > 0.05) {
    const chinSurf = evalHeadSurface(0.14, Math.PI * 0.5).pos;
    appendSculptedBeard(builder, chinSurf, headH, p.beardFullness, jawIdx, headIdx, hairRgb);
    if (p.beardFullness > 0.25) {
      appendMustache(builder, evalHeadSurface, headH, headBaseY, centerZ, p.beardFullness, jawIdx, headIdx, hairRgb);
    }
  }

  // 11. Sculpted Scalp Hair & Feline Cheek Ruffs (constructs and scaled/hide beasts skip)
  const spineIdx = boneIdx.get('spine') ?? neckIdx;
  const chestIdx = boneIdx.get('chest') ?? spineIdx;
  appendSculptedHair(
    builder,
    evalHeadSurface,
    headH,
    headBaseY,
    centerZ,
    p.hairStyle,
    raceSpec.earArchetype,
    headIdx,
    neckIdx,
    spineIdx,
    chestIdx,
    hairRgb,
    contract.seed,
    p.muzzleProjection,
    raceSpec.skullArchetype,
    skinRgb,
  );

  // 12. Sculpted Eyebrows — every organic face gets them, even bald/shaved
  // heads and short-haired beasts; constructs keep their angular face plates.
  if (!raceSpec.isConstruct) {
    appendBrowTufts(
      builder,
      evalHeadSurface,
      headH,
      headBaseY,
      centerZ,
      p.muzzleProjection > 0.45 ? 0.46 : 0.38,
      headIdx,
      hairRgb,
    );
  }
}

function appendEyeballWithEyelid(
  builder: SkinnedMeshBuilder,
  center: Vec3,
  radius: number,
  sx: 1 | -1,
  headBoneIdx: number,
  irisRgb: [number, number, number],
  skinRgb: [number, number, number],
  isConstruct: boolean,
  isMuzzled = false,
): void {
  const SEGS = 18;
  const RINGS = 7;
  const scleraRgb: [number, number, number] = isConstruct ? hexToRgb('#f0b840') : hexToRgb('#ebe6df');
  const pupilRgb: [number, number, number] = isConstruct ? hexToRgb('#fff088') : hexToRgb('#0e0e14');

  // Yaw each eye slightly outward around Y so lateral canthi wrap naturally
  // into the sloping temple / muzzle wall rather than overhanging.
  const eyeYaw = sx * (isMuzzled ? 0.22 : 0.12);
  const cosYaw = Math.cos(eyeYaw);
  const sinYaw = Math.sin(eyeYaw);
  const rotPos = (lx: number, ly: number, lz: number): Vec3 => [
    center[0] + lx * cosYaw + lz * sinYaw,
    center[1] + ly,
    center[2] - lx * sinYaw + lz * cosYaw,
  ];
  const rotNorm = (nx: number, ny: number, nz: number): Vec3 => [
    nx * cosYaw + nz * sinYaw,
    ny,
    -nx * sinYaw + nz * cosYaw,
  ];

  const rings: number[][] = [];
  for (let r = 0; r <= RINGS; r++) {
    const phi = ((r + 0.5) / (RINGS + 0.5)) * Math.PI * 0.55; // Front corneal dome facing +Z
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const theta = (s / SEGS) * Math.PI * 2;
      const nx = sinP * Math.cos(theta);
      const ny = sinP * Math.sin(theta);
      const nz = cosP;
      let col = r <= 1 ? pupilRgb : r <= 3 ? irisRgb : r === 4 ? tintColor(irisRgb, 0.55) : scleraRgb;
      if (!isConstruct) {
        const cdot = nx * 0.49 + ny * 0.42 + nz * 0.77;
        if (cdot > 0.9) {
          const k = Math.min(0.92, ((cdot - 0.9) / 0.1) * 0.92);
          col = [col[0] + (1 - col[0]) * k, col[1] + (1 - col[1]) * k, col[2] + (1 - col[2]) * k];
        }
      }
      const idx = builder.addVertex(
        rotPos(nx * radius * 0.98, ny * radius * 0.85, nz * radius * 0.95),
        rotNorm(nx, ny, nz),
        [0.5 + nx * 0.5, 0.5 + ny * 0.5],
        col,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      );
      ring.push(idx);
    }
    rings.push(ring);
  }
  const pupilTip = builder.addVertex(
    rotPos(0, 0, radius * 0.97),
    rotNorm(0, 0, 1),
    [0.5, 0.5],
    pupilRgb,
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  // Outward (+Z) CCW winding for `(cos(theta), sin(theta), cos(phi))`
  builder.capRing(rings[0], pupilTip, false);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }

  // 3-Ring 3D Almond Eyelid Aperture:
  // lidInner (lash margin) -> lidTarsal (convex upper/lower eyelid roll) ->
  // lidCrease (recessed supratarsal sulcus) -> lidOuter (tucked into orbital wall).
  const lashRgb = hexToRgb('#1f1511');
  const tarsalRgb = tintColor(skinRgb, 0.86, 0.08);
  const creaseRgb = tintColor(skinRgb, 0.72, 0.05);
  const outerLidRgb = tintColor(skinRgb, 0.92, 0.02);
  const lidInner: number[] = [];
  const lidTarsal: number[] = [];
  const lidCrease: number[] = [];
  const lidOuter: number[] = [];
  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const isLateral = ca * sx > 0;
    const canthusTiltY = (isLateral ? 0.08 : -0.06) * Math.abs(ca) * radius;
    const upperEnv = sa > 0 ? sa : 0;
    const lowerEnv = sa < 0 ? -sa : 0;

    // 1. Inner dark palpebral rim hugging the cornea deeply inside the socket
    lidInner.push(
      builder.addVertex(
        rotPos(ca * radius * 1.01, sa * radius * (sa > 0 ? 0.46 : 0.42) + canthusTiltY, radius * (0.82 - 0.16 * ca * ca)),
        rotNorm(ca * 0.25, sa * 0.45, 0.85),
        [s / SEGS, 0],
        lashRgb,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );

    // 2. Sculpted tarsal lid shelf tucked flush beneath the supraorbital brow ridge
    lidTarsal.push(
      builder.addVertex(
        rotPos(ca * radius * 1.13, sa * radius * (0.60 + 0.10 * upperEnv) + canthusTiltY * 0.85, radius * (0.83 - 0.24 * ca * ca - 0.06 * lowerEnv)),
        rotNorm(ca * 0.32, sa * 0.52, 0.80),
        [s / SEGS, 0.35],
        tarsalRgb,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );

    // 3. Supratarsal eyelid crease / infrapalpebral groove
    lidCrease.push(
      builder.addVertex(
        rotPos(ca * radius * 1.28, sa * radius * (0.80 + 0.12 * upperEnv) + canthusTiltY * 0.5, radius * (0.52 - 0.22 * ca * ca - 0.04 * lowerEnv)),
        rotNorm(ca * 0.42, sa * 0.52, 0.74),
        [s / SEGS, 0.70],
        creaseRgb,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );

    // 4. Outer orbital blend ring tucked cleanly into the skull socket (`z = -0.08*r`)
    lidOuter.push(
      builder.addVertex(
        rotPos(ca * radius * 1.44, sa * radius * 1.02, -radius * 0.08),
        rotNorm(ca * 0.5, sa * 0.5, 0.7),
        [s / SEGS, 1],
        outerLidRgb,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );
  }
  builder.stitchRings(lidInner, lidTarsal);
  builder.stitchRings(lidTarsal, lidCrease);
  builder.stitchRings(lidCrease, lidOuter);

  // Medial canthus / tear-duct caruncle bead on noseward inner corner (organic eyes)
  if (!isConstruct) {
    const carCol = tintColor(skinRgb, 0.90, 0.30);
    const clx = -sx * radius * 0.97;
    const cly = -radius * 0.05;
    const clz = radius * 0.70;
    const cr = radius * 0.13;
    const cRing: number[] = [];
    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * Math.PI * 2;
      cRing.push(
        builder.addVertex(
          rotPos(clx + Math.cos(a) * cr * 0.75, cly + Math.sin(a) * cr * 0.75, clz),
          rotNorm(Math.cos(a) * 0.3, Math.sin(a) * 0.3, 0.9),
          [s / 6, 0],
          carCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    const cTip = builder.addVertex(rotPos(clx, cly, clz + cr * 0.55), rotNorm(0, 0, 1), [0.5, 0.5], carCol, [headBoneIdx, 0, 0, 0], [1, 0, 0, 0]);
    builder.capRing(cRing, cTip, false);
  }

  // Upper-lash fringe: tiny tapered cones ringing the upper palpebral rim.
  const LASHES = 9;
  for (let l = 0; l < LASHES; l++) {
    const a = Math.PI * (0.14 + (0.72 * l) / (LASHES - 1));
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const bx = ca * radius * 1.07;
    const by = sa * radius * 0.52;
    const bz = radius * 0.80;
    let tx = -sa;
    let ty = ca * 0.5;
    let tz = 0;
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    let rx = ca;
    let ry = sa * 0.5;
    let rz = 0.3;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl;
    ry /= rl;
    rz /= rl;
    let dx = rx * 0.4;
    let dy = 0.8 + 0.15 * sa;
    let dz = 0.3;
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    const len = radius * (0.16 + 0.09 * sa);
    const w = radius * 0.05;
    const tipIdx = builder.addVertex(
      rotPos(bx + dx * len, by + dy * len, bz + dz * len),
      rotNorm(dx, dy, dz),
      [0.5, 1],
      lashRgb,
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    const ring: number[] = [];
    for (let j = 0; j < 4; j++) {
      const ph = (j / 4) * Math.PI * 2 + Math.PI / 4;
      const cph = Math.cos(ph);
      const sph = Math.sin(ph);
      ring.push(
        builder.addVertex(
          rotPos(bx + tx * cph * w + rx * sph * w, by + ty * cph * w + ry * sph * w, bz + tz * cph * w + rz * sph * w),
          rotNorm(tx * cph + rx * sph, ty * cph + ry * sph, tz * cph + rz * sph),
          [j / 4, 0],
          lashRgb,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    builder.capRing(ring, tipIdx, false);
  }
}

// ============================================================================
// SCULPTED 3D HUMANOID NOSE (BRIDGE, TIP BULB, ALAR WINGS, NOSTRILS)
// ============================================================================

/**
 * Builds a genuine 3D humanoid/elven/dwarven/orcish nose locked onto the
 * facial profile so side and 3/4 cameras read crisp nasal relief instead of a
 * broad sinusoidal bump. Weighted strictly 100% to `headBoneIdx`.
 */
function appendSculptedHumanoidNose(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  skullArchetype: string,
  headBoneIdx: number,
  skinRgb: [number, number, number],
): void {
  const isGaunt = skullArchetype === 'gith_gaunt';
  const isElven = skullArchetype === 'elven_angular';
  const isBroad = skullArchetype === 'dwarven_broad' || skullArchetype === 'orcish_tusked' || skullArchetype === 'goblinoid_broad';

  const projScale = isGaunt ? 0.58 : isElven ? 1.08 : isBroad ? 1.04 : 1.0;
  const widthScale = isGaunt ? 0.62 : isElven ? 0.86 : isBroad ? 1.32 : 1.0;
  const noseCol = tintColor(skinRgb, 0.99, 0.04);
  const tipCol = tintColor(skinRgb, 1.02, 0.10);
  const shadowCol = tintColor(skinRgb, 0.89, 0.04);
  const nostrilCol = tintColor(skinRgb, 0.16);

  // Cross-sectional stations ascending from columella base (v=0.318) to radix/nasion (v=0.54).
  const stations: ReadonlyArray<{ v: number; rx: number; rz: number; zEmbed: number; tipTint: number }> = [
    { v: 0.318, rx: 0.026 * widthScale, rz: 0.026 * projScale, zEmbed: -0.014, tipTint: 0.2 },
    { v: 0.352, rx: 0.044 * widthScale, rz: 0.056 * projScale, zEmbed: -0.010, tipTint: 1.0 },
    { v: 0.398, rx: 0.036 * widthScale, rz: 0.046 * projScale, zEmbed: -0.010, tipTint: 0.5 },
    { v: 0.468, rx: 0.030 * widthScale, rz: 0.034 * projScale, zEmbed: -0.012, tipTint: 0.2 },
    { v: 0.542, rx: 0.028 * widthScale, rz: 0.018 * projScale, zEmbed: -0.014, tipTint: 0.0 },
  ];

  const SEGS = 12;
  const rings: number[][] = [];
  for (let r = 0; r < stations.length; r++) {
    const st = stations[r];
    const base = evalHeadSurface(st.v, Math.PI * 0.5).pos;
    const rx = headH * st.rx;
    const rz = headH * st.rz;
    const zBase = base[2] + headH * st.zEmbed;
    const col: [number, number, number] = [
      noseCol[0] * (1 - st.tipTint) + tipCol[0] * st.tipTint,
      noseCol[1] * (1 - st.tipTint) + tipCol[1] * st.tipTint,
      noseCol[2] * (1 - st.tipTint) + tipCol[2] * st.tipTint,
    ];
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Flatten the posterior half into the face surface; shape anterior ridge (sa > 0)
      const bridgePinch = sa > 0.35 ? 1 - 0.25 * (sa - 0.35) : 1;
      const x = base[0] + ca * rx * bridgePinch;
      const z = sa >= 0 ? zBase + sa * rz : zBase + sa * headH * 0.014;
      const vCol = sa < 0 ? shadowCol : col;
      ring.push(
        builder.addVertex(
          [x, base[1], z],
          [ca * 0.6, 0, Math.max(-0.3, sa)],
          [s / SEGS, r / (stations.length - 1)],
          vCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }
  const botSurf = evalHeadSurface(stations[0].v, Math.PI * 0.5).pos;
  const topSurf = evalHeadSurface(stations[stations.length - 1].v, Math.PI * 0.5).pos;
  const botCap = builder.addVertex(
    [botSurf[0], botSurf[1] - headH * 0.008, botSurf[2] + headH * 0.008 * projScale],
    [0, -0.7, 0.7],
    [0.5, 0],
    shadowCol,
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  const topCap = builder.addVertex(
    [topSurf[0], topSurf[1] + headH * 0.008, topSurf[2] - headH * 0.005],
    [0, 0.5, 0.86],
    [0.5, 1],
    noseCol,
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  builder.capRing(rings[0], botCap, false);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], topCap, true);

  // Left & Right 3D Alar Wings + Under-Alar Dark Nostril Apertures
  const tipSurf = evalHeadSurface(0.352, Math.PI * 0.5).pos;
  const alaH = headH * 0.032 * Math.max(0.75, widthScale * 0.9);
  const alaW = headH * 0.030 * widthScale;
  const alaD = headH * 0.034 * projScale;
  const ALA_SEGS = 8;

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const ax = tipSurf[0] + sx * headH * 0.044 * widthScale;
    const ay = tipSurf[1] - headH * 0.007;
    const az = tipSurf[2] + headH * 0.018 * projScale;

    const alaRings: number[][] = [];
    for (let r = 0; r < 3; r++) {
      const u = (r + 1) / 4; // 0.25, 0.50, 0.75 vertically
      const env = Math.sin(u * Math.PI);
      const y = ay + (u - 0.5) * alaH * 1.4;
      const ring: number[] = [];
      for (let s = 0; s < ALA_SEGS; s++) {
        const a = (s / ALA_SEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        ring.push(
          builder.addVertex(
            [ax + ca * alaW * env, y, az + sa * alaD * env],
            [ca * 0.7, (u - 0.5) * 0.5, sa * 0.7],
            [s / ALA_SEGS, u],
            sa < -0.2 ? shadowCol : noseCol,
            [headBoneIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      alaRings.push(ring);
    }
    const alaBot = builder.addVertex(
      [ax, ay - alaH * 0.72, az],
      [0, -1, 0.2],
      [0.5, 0],
      shadowCol,
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    const alaTop = builder.addVertex(
      [ax, ay + alaH * 0.72, az],
      [0, 1, 0.2],
      [0.5, 1],
      noseCol,
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(alaRings[0], alaBot, false);
    for (let i = 0; i < alaRings.length - 1; i++) {
      builder.stitchRings(alaRings[i], alaRings[i + 1]);
    }
    builder.capRing(alaRings[alaRings.length - 1], alaTop, true);

    // Dark recessed nostril opening tucked on the underside between columella and ala
    const nx = tipSurf[0] + sx * headH * 0.025 * widthScale;
    const ny = ay - alaH * 0.45;
    const nz = az + alaD * 0.15;
    const nrX = headH * 0.015 * widthScale;
    const nrZ = headH * 0.019 * projScale;
    const nRim: number[] = [];
    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * Math.PI * 2;
      nRim.push(
        builder.addVertex(
          [nx + Math.cos(a) * nrX, ny, nz + Math.sin(a) * nrZ],
          [0, -0.9, 0.4],
          [s / 6, 0],
          nostrilCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    const nPit = builder.addVertex(
      [nx, ny + headH * 0.008, nz],
      [0, -1, 0.3],
      [0.5, 0.5],
      nostrilCol,
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(nRim, nPit, false);
  }
}

// ============================================================================
// SCULPTED 3D LIPS (CUPID'S BOW UPPER + LOWER PILLOW ROLL)
// ============================================================================

/**
 * Builds upper and lower 3D vermilion lip bolsters with Cupid's bow M-curve,
 * central tubercle, and darkened commissures. Upper lip tracks `headBoneIdx`;
 * lower lip blends smoothly between `jawBoneIdx` (center) and `headBoneIdx`
 * (oral corners) so opening the jaw separates the 3D lips around the teeth.
 */
function appendSculptedLips(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  headBoneIdx: number,
  jawBoneIdx: number,
  skinRgb: [number, number, number],
  lipRgb: [number, number, number],
): void {
  const STATIONS = 15;
  const RING_SEGS = 6;
  const spanRad = 0.285;
  const cornerCol = tintColor(lipRgb, 0.62, 0.04);
  const borderCol = [
    lipRgb[0] * 0.65 + skinRgb[0] * 0.35,
    lipRgb[1] * 0.65 + skinRgb[1] * 0.35,
    lipRgb[2] * 0.65 + skinRgb[2] * 0.35,
  ] as [number, number, number];

  const buildLipBolster = (isUpper: boolean): void => {
    const baseV = isUpper ? 0.246 : 0.214;
    const tubeRings: number[][] = [];
    for (let s = 0; s < STATIONS; s++) {
      const u = (s / (STATIONS - 1)) * 2 - 1; // -1 (R corner) -> +1 (L corner)
      const absU = Math.abs(u);
      const env = Math.max(0.08, 1 - absU * absU * 0.92);
      const theta = Math.PI * 0.5 - u * spanRad;
      const surf = evalHeadSurface(baseV, theta).pos;

      // Cupid's bow peaks around |u|=0.25 with central tubercle dip on upper lip;
      // fuller bilobed cushion in the center of the lower lip.
      const bow = isUpper
        ? Math.exp(-Math.pow((absU - 0.24) / 0.16, 2)) * 0.005 - Math.exp(-Math.pow(absU / 0.14, 2)) * 0.003
        : -Math.exp(-Math.pow(absU / 0.42, 2)) * 0.004;
      const centerX = surf[0];
      const centerY = surf[1] + headH * (bow - 0.002 * absU * absU);
      const centerZ = surf[2] + headH * (0.015 * env - 0.008 * absU * absU);

      const ry = headH * (isUpper ? 0.016 : 0.019) * env;
      const rz = headH * (isUpper ? 0.018 : 0.020) * env;

      // Upper lip belongs strictly to head; lower lip tracks jaw strongly mid-span
      // and anchors smoothly back to head at the mouth corners.
      const jawWeight = isUpper ? 0 : Math.max(0.12, 0.86 * (1 - absU * absU * 0.85));
      const bw = jawWeight > 0.01 ? blendTwoBones(jawBoneIdx, headBoneIdx, 1 - jawWeight) : {
        bones: [headBoneIdx, 0, 0, 0] as [number, number, number, number],
        weights: [1, 0, 0, 0] as [number, number, number, number],
      };

      const ring: number[] = [];
      for (let j = 0; j < RING_SEGS; j++) {
        const phi = (j / RING_SEGS) * Math.PI * 2;
        const cphi = Math.cos(phi);
        const sphi = Math.sin(phi);
        const col: [number, number, number] =
          absU > 0.82
            ? cornerCol
            : cphi < 0.15
              ? borderCol
              : tintColor(lipRgb, 0.94 + 0.10 * Math.max(0, cphi));
        ring.push(
          builder.addVertex(
            [centerX, centerY + sphi * ry, centerZ + cphi * rz],
            [u * 0.3, sphi * 0.7, Math.max(-0.2, cphi)],
            [s / (STATIONS - 1), j / RING_SEGS],
            col,
            bw.bones,
            bw.weights,
          ),
        );
      }
      tubeRings.push(ring);
    }

    for (let i = 0; i < tubeRings.length - 1; i++) {
      builder.stitchRings(tubeRings[i], tubeRings[i + 1]);
    }
    // Cap both commissures so no hollow open tube ends ever appear in wireframe or extremes.
    const rSurface = evalHeadSurface(baseV, Math.PI * 0.5 + spanRad).pos;
    const lSurface = evalHeadSurface(baseV, Math.PI * 0.5 - spanRad).pos;
    const cornerBw = isUpper
      ? { bones: [headBoneIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] }
      : blendTwoBones(jawBoneIdx, headBoneIdx, 0.88);
    const rCap = builder.addVertex(
      [rSurface[0] - headH * 0.004, rSurface[1] - headH * 0.002, rSurface[2]],
      [-0.8, 0, 0.4],
      [0, 0.5],
      cornerCol,
      cornerBw.bones,
      cornerBw.weights,
    );
    const lCap = builder.addVertex(
      [lSurface[0] + headH * 0.004, lSurface[1] - headH * 0.002, lSurface[2]],
      [0.8, 0, 0.4],
      [1, 0.5],
      cornerCol,
      cornerBw.bones,
      cornerBw.weights,
    );
    builder.capRing(tubeRings[0], rCap, false);
    builder.capRing(tubeRings[tubeRings.length - 1], lCap, true);
  };

  buildLipBolster(true);
  buildLipBolster(false);
}

function appendBeastRhinariumAndNostrils(
  builder: SkinnedMeshBuilder,
  snoutTip: Vec3,
  headH: number,
  isHippo: boolean,
  isBovine: boolean,
  headBoneIdx: number,
  skinRgb: [number, number, number],
): void {
  const nosePadCol = tintColor(skinRgb, isBovine ? 0.36 : 0.44, 0.04);
  const nostrilCol = tintColor(skinRgb, 0.14);

  // Broad sculpted rhinarium muzzle pad integrated into the anterior snout
  const padRx = headH * (isHippo ? 0.22 : isBovine ? 0.20 : 0.10);
  const padRy = headH * (isHippo ? 0.11 : isBovine ? 0.10 : 0.065);
  const padRz = headH * 0.036;
  const SEGS = 12;
  const r0: number[] = [];
  const r1: number[] = [];
  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    r0.push(
      builder.addVertex(
        [snoutTip[0] + ca * padRx, snoutTip[1] + sa * padRy, snoutTip[2] - padRz * 0.6],
        [ca * 0.45, sa * 0.45, 0.75],
        [s / SEGS, 0],
        tintColor(skinRgb, 0.65),
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );
    r1.push(
      builder.addVertex(
        [snoutTip[0] + ca * padRx * 0.72, snoutTip[1] + sa * padRy * 0.72, snoutTip[2] + padRz * 0.75],
        [ca * 0.3, sa * 0.3, 0.92],
        [s / SEGS, 1],
        nosePadCol,
        [headBoneIdx, 0, 0, 0],
        [1, 0, 0, 0],
      ),
    );
  }
  const padTip = builder.addVertex(
    [snoutTip[0], snoutTip[1], snoutTip[2] + padRz * 0.92],
    [0, 0, 1],
    [0.5, 0.5],
    nosePadCol,
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  builder.capRing(r1, padTip, false);
  builder.stitchRings(r1, r0);

  // Left & Right 3D Flared Nostrils (raised dorsal domes on Hippo/Giff, wide comma flares on Minotaur/Dragonborn)
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const nx = snoutTip[0] + sx * headH * (isHippo ? 0.12 : isBovine ? 0.10 : 0.065);
    const ny = snoutTip[1] + headH * (isHippo ? 0.055 : 0.012);
    const nz = snoutTip[2] + padRz * 0.45;
    const nRad = headH * (isHippo ? 0.036 : 0.028);
    const nr0: number[] = [];
    const nr1: number[] = [];
    for (let s = 0; s < 8; s++) {
      const a = (s / 8) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      nr0.push(
        builder.addVertex(
          [nx + ca * nRad * 1.25, ny + sa * nRad, nz - nRad * 0.3],
          [ca, sa, 0.5],
          [s / 8, 0],
          nosePadCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
      nr1.push(
        builder.addVertex(
          [nx + ca * nRad * 0.62, ny + sa * nRad * 0.62, nz + nRad * 0.55],
          [ca * 0.3, sa * 0.3, 0.9],
          [s / 8, 1],
          nostrilCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    const nCenter = builder.addVertex(
      [nx, ny, nz + nRad * 0.25],
      [0, 0, 1],
      [0.5, 0.5],
      nostrilCol,
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(nr1, nCenter, false);
    builder.stitchRings(nr1, nr0);
  }
}

function appendProceduralEar(
  builder: SkinnedMeshBuilder,
  root: Vec3,
  sx: number,
  headH: number,
  earScale: number,
  archetype: string,
  headBoneIdx: number,
  skinRgb: [number, number, number],
): void {
  const isLong = archetype === 'elven_long' || archetype === 'gith_serrated' || archetype === 'goblin_swept';
  const isFeline = archetype === 'feline_tufted';
  const isBovine = archetype === 'bovine_horizontal';

  const earLen = headH * (isLong ? 0.36 : isFeline ? 0.28 : isBovine ? 0.24 : 0.19) * earScale;
  const earRad = headH * (isLong ? 0.060 : isFeline ? 0.11 : isBovine ? 0.068 : 0.072);
  const isHumanoidPinna = !isLong && !isFeline && !isBovine;

  // Embed base deeply inside the cranial wall so upright ears never show a gap
  const startPos: Vec3 = isFeline
    ? [root[0] - sx * earRad * 0.25, root[1] - earRad * 0.45, root[2]]
    : [root[0] - sx * earRad * 0.45, root[1], root[2]];
  const rawDx = sx * (isFeline ? 0.38 : isBovine ? 0.92 : isLong ? 0.65 : 0.28);
  const rawDy = isFeline ? 0.88 : isBovine ? -0.14 : isLong ? 0.48 : 0.22;
  const rawDz = isFeline ? -0.06 : isLong ? -0.42 : -0.18;
  const tLen = Math.hypot(rawDx, rawDy, rawDz) || 1;
  const tx = rawDx / tLen;
  const ty = rawDy / tLen;
  const tz = rawDz / tLen;

  // Orthonormal transverse basis `(u, v)` perpendicular to `T` with `V = U x T`
  // so `stitchRings(rings[i], rings[i+1])` and `capRing(..., true)` always have
  // outward CCW normals regardless of ear elevation/side!
  const refV: Vec3 = isFeline ? [0, 0, 1] : Math.abs(ty) < 0.88 ? [0, 1, 0] : [0, 0, 1];
  let ux = refV[1] * tz - refV[2] * ty;
  let uy = refV[2] * tx - refV[0] * tz;
  let uz = refV[0] * ty - refV[1] * tx;
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  // v = u x t -> Guarantees outward winding `(u * cos + v * sin)` as t increases!
  const vx = uy * tz - uz * ty;
  const vy = uz * tx - ux * tz;
  const vz = ux * ty - uy * tx;

  const SEGS = 12;
  const STEPS = 5;
  const rings: number[][] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const bell = Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.65);
    const taper = isFeline
      ? Math.max(0.14, 1.0 - 0.86 * Math.pow(t, 1.05))
      : (0.65 + 0.55 * bell) * (1 - Math.pow(t, 1.45) * 0.82);
    const cx = startPos[0] + tx * earLen * t;
    const cy = startPos[1] + ty * earLen * t;
    const cz = startPos[2] + tz * earLen * t;
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const isFelineAnterior = isFeline && ((vx * ca + vy * sa * 0) >= 0 ? false : false); // handled explicitly via V (+Z anterior) below!
      void isFelineAnterior;
      const isConcha = isFeline
        ? sa > 0.15 && t > 0.16 && t < 0.84
        : isHumanoidPinna
          ? ca * sx < -0.15 && sa > -0.35 && t > 0.18 && t < 0.82
          : sa > 0.3 && t > 0.15 && t < 0.80;
      const isCanal = isConcha && (isFeline ? t > 0.25 && t < 0.60 : isHumanoidPinna ? t > 0.30 && t < 0.58 : sa > 0.72 && t > 0.34 && t < 0.56);
      const isRim = !isConcha && sa < -0.15 && t > 0.2 && t < 0.9;
      const ru = earRad * taper * (isFeline ? 1.15 : isHumanoidPinna ? 0.78 : 0.55);
      const rv = earRad * taper * (isFeline ? 0.65 : isBovine ? 0.68 : isHumanoidPinna ? 1.45 : 1.05);
      const conchaDepth = isConcha ? earRad * (isFeline ? 0.26 * taper : 0.20) : 0;
      const px = cx + ux * ca * ru + vx * (sa * rv - conchaDepth);
      const py = cy + uy * ca * ru + vy * (sa * rv - conchaDepth);
      const pz = cz + uz * ca * ru + vz * (sa * rv - conchaDepth);
      const nx = ux * ca + vx * sa;
      const ny = uy * ca + vy * sa;
      const nz = uz * ca + vz * sa;
      const earCol = isFeline && isConcha
        ? tintColor(skinRgb, isCanal ? 0.76 : 1.08, 0.42)
        : tintColor(
            skinRgb,
            isCanal ? 0.30 : isConcha ? 0.58 : isRim ? 0.85 : 0.94 + 0.06 * t,
            isCanal ? 0.1 : isConcha ? 0.5 : 0.22,
          );
      ring.push(
        builder.addVertex(
          [px, py, pz],
          [nx, ny, nz],
          [s / SEGS, t],
          earCol,
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }
  const tipIdx = builder.addVertex(
    [startPos[0] + tx * earLen * 1.05, startPos[1] + ty * earLen * 1.05, startPos[2] + tz * earLen * 1.05],
    [tx, ty, tz],
    [0.5, 1],
    tintColor(skinRgb, 0.92, 0.3),
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], tipIdx, true);

  // Delicate lynx-tip ear tuft: fine tapering tuft continuing off feline apex.
  if (isFeline) {
    const tuftLen = earLen * 0.22;
    const tuftR = earRad * 0.11;
    const tBase: Vec3 = [
      startPos[0] + tx * earLen * 0.96,
      startPos[1] + ty * earLen * 0.96,
      startPos[2] + tz * earLen * 0.96,
    ];
    const TROWS = 3;
    const TSEGS = 5;
    const tRings: number[][] = [];
    for (let r = 0; r <= TROWS; r++) {
      const t = r / TROWS;
      const rr = tuftR * Math.pow(1 - t, 0.9) + 0.0003;
      const px = tBase[0] + tx * tuftLen * t;
      const py = tBase[1] + ty * tuftLen * t;
      const pz = tBase[2] + tz * tuftLen * t;
      const ring: number[] = [];
      for (let s = 0; s < TSEGS; s++) {
        const a = (s / TSEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        ring.push(
          builder.addVertex(
            [px + (ux * ca + vx * sa) * rr, py + (uy * ca + vy * sa) * rr, pz + (uz * ca + vz * sa) * rr],
            [ux * ca + vx * sa, uy * ca + vy * sa, uz * ca + vz * sa],
            [s / TSEGS, t],
            tintColor(skinRgb, 0.48 + 0.25 * t, 0.14),
            [headBoneIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      tRings.push(ring);
    }
    const tuftTip = builder.addVertex(
      [tBase[0] + tx * tuftLen * 1.06, tBase[1] + ty * tuftLen * 1.06, tBase[2] + tz * tuftLen * 1.06],
      [tx, ty, tz],
      [0.5, 1],
      tintColor(skinRgb, 0.42, 0.15),
      [headBoneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    for (let i = 0; i < tRings.length - 1; i++) {
      builder.stitchRings(tRings[i], tRings[i + 1]);
    }
    builder.capRing(tRings[tRings.length - 1], tuftTip, true);
  }
}

function appendProceduralHorn(
  builder: SkinnedMeshBuilder,
  socket: Vec3,
  sx: number,
  scaleH: number,
  archetype: string,
  headBoneIdx: number,
  hornRgb: [number, number, number],
): void {
  const isBull = archetype === 'minotaur_bull';
  const isCrest = archetype === 'draconic_crest';
  const hornLen = scaleH * (isBull ? 0.92 : isCrest ? 0.56 : 0.80);
  const baseR = scaleH * (isBull ? 0.15 : isCrest ? 0.085 : 0.115);

  // Embed socket slightly inside the frontal/temporal bone so the horn base collar seats flush
  const rootPos: Vec3 = [socket[0] - sx * baseR * 0.40, socket[1] - baseR * 0.25, socket[2] - baseR * 0.15];

  const evalCurve = (t: number): Vec3 => {
    let cx = rootPos[0];
    let cy = rootPos[1];
    let cz = rootPos[2];
    if (isBull) {
      cx += sx * hornLen * (0.72 * Math.sin(t * Math.PI * 0.58));
      cy += hornLen * (0.12 * t + 0.52 * t * t);
      cz += hornLen * (-0.10 * t + 0.62 * t * t);
    } else if (isCrest) {
      cx += sx * hornLen * 0.24 * t;
      cy += hornLen * 0.42 * t;
      cz -= hornLen * 0.88 * t;
    } else {
      cx += sx * hornLen * (0.30 * t + 0.10 * Math.sin(t * Math.PI));
      cy += hornLen * (0.66 * t + 0.16 * t * t);
      cz -= hornLen * (0.70 * t - 0.24 * t * t);
    }
    return [cx, cy, cz];
  };

  const STEPS = 9;
  const SEGS = 12;
  const rings: number[][] = [];

  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    // Keratin base boss flare at i === 0, then smooth taper with growth ridges
    const collarFlare = i === 0 ? 1.18 : 1.0;
    const r = baseR * collarFlare * (1 - 0.85 * Math.pow(t, 1.18)) * (1 + 0.045 * Math.sin(t * Math.PI * 12));

    const p0 = evalCurve(Math.max(0, t - 0.02));
    const p1 = evalCurve(Math.min(1, t + 0.02));
    const pc = evalCurve(t);

    // Orthonormal Frenet frame (T, N, B) perpendicular to the horn spine tangent so the cross-section
    // is a true 3D circular tube from EVERY camera angle (never a flat 2D ribbon!).
    let tx = p1[0] - p0[0];
    let ty = p1[1] - p0[1];
    let tz = p1[2] - p0[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    // Reference up/back vector not collinear with T
    const refX = 0;
    const refY = Math.abs(ty) > 0.9 ? 0 : 1;
    const refZ = Math.abs(ty) > 0.9 ? 1 : 0;
    let nx = ty * refZ - tz * refY;
    let ny = tz * refX - tx * refZ;
    let nz = tx * refY - ty * refX;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const bx = ty * nz - tz * ny;
    const by = tz * nx - tx * nz;
    const bz = tx * ny - ty * nx;

    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const outX = ca * nx + sa * bx;
      const outY = ca * ny + sa * by;
      const outZ = ca * nz + sa * bz;
      ring.push(
        builder.addVertex(
          [pc[0] + outX * r, pc[1] + outY * r, pc[2] + outZ * r],
          [outX, outY, outZ],
          [s / SEGS, t],
          tintColor(hornRgb, i === 0 ? 0.65 : 0.74 + 0.28 * (1 - t)),
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }

  const tipPos = evalCurve(1.04);
  const tipIdx = builder.addVertex(
    tipPos,
    [0, 1, 0],
    [0.5, 1],
    tintColor(hornRgb, 0.55),
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], tipIdx, true);
}

function appendTusk(
  builder: SkinnedMeshBuilder,
  basePos: Vec3,
  sx: number,
  len: number,
  jawBoneIdx: number,
): void {
  const r0 = len * 0.20;
  const SEGS = 8;
  const rings: number[][] = [];
  // Root vertex embedded inside the mandible jaw bone
  const rootIdx = builder.addVertex(
    [basePos[0], basePos[1] - len * 0.14, basePos[2] - len * 0.06],
    [0, -1, 0],
    [0.5, 0],
    tintColor(hexToRgb('#d5cebe'), 0.72),
    [jawBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  for (let st = 0; st <= 4; st++) {
    const t = st / 4;
    const r = r0 * (1 - 0.72 * Math.pow(t, 1.15));
    // Curves upward, slightly forward and outward outside the upper lip
    const cx = basePos[0] + sx * len * (0.06 * t + 0.12 * t * t);
    const cy = basePos[1] + len * (0.35 * t + 0.65 * t * t);
    const cz = basePos[2] + len * (0.16 * t - 0.05 * t * t);
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      ring.push(
        builder.addVertex(
          [cx + nx * r, cy, cz + nz * r],
          [nx, 0.28, nz],
          [s / SEGS, t],
          tintColor(hexToRgb('#f5efe6'), 0.85 + 0.15 * t),
          [jawBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }

  const tipIdx = builder.addVertex(
    [basePos[0] + sx * len * 0.22, basePos[1] + len * 1.05, basePos[2] + len * 0.12],
    [0, 1, 0],
    [0.5, 1],
    tintColor(hexToRgb('#fffcf2'), 0.95),
    [jawBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  builder.capRing(rings[0], rootIdx, false);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], tipIdx, true);
}

// Small conical teeth seated inside the jaw so the mouth seam reads as an
// opening; upper row rides the head bone, lower row the jaw bone (animated).
function appendDentition(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (
    v: number,
    theta: number,
  ) => { pos: Vec3; isSocket: boolean; isLip: boolean; isNostril: boolean; isNosePad: boolean },
  headH: number,
  headBoneIdx: number,
  jawBoneIdx: number,
  muzzleProjection: number,
): void {
  const isMuzzle = muzzleProjection >= 0.4;
  const ivory: [number, number, number] = hexToRgb('#f0e7d2');
  const gumShade = 0.62;

  const rows: {
    upper: boolean;
    vRoot: number;
    vTip: number;
    recessRoot: number;
    recessTip: number;
    bone: number;
  }[] = isMuzzle
    ? [
        { upper: true, vRoot: 0.335, vTip: 0.240, recessRoot: 0.034, recessTip: 0.017, bone: headBoneIdx },
        { upper: false, vRoot: 0.185, vTip: 0.208, recessRoot: 0.055, recessTip: 0.038, bone: jawBoneIdx },
      ]
    : [
        { upper: true, vRoot: 0.300, vTip: 0.240, recessRoot: 0.032, recessTip: 0.015, bone: headBoneIdx },
        { upper: false, vRoot: 0.195, vTip: 0.220, recessRoot: 0.048, recessTip: 0.032, bone: jawBoneIdx },
      ];

  // Tooth centres across the dental arch (c = cos theta; front is theta = PI/2).
  // Canine positions (~|c| 0.20) get slightly longer teeth than centrals.
  const arch = [-0.26, -0.13, 0, 0.13, 0.26];

  for (const row of rows) {
    for (const cOff of arch) {
      const theta = Math.acos(Math.max(-0.95, Math.min(0.95, cOff)));
      const canine = Math.abs(Math.abs(cOff) - 0.20) < 0.09 ? 1.35 : 1.0;
      const toothLen = headH * (0.040 + 0.012 * Math.abs(cOff) / 0.26) * canine * (isMuzzle ? 0.85 : 1);
      const rootSurf = evalHeadSurface(row.vRoot, theta).pos;
      const tipSurf = evalHeadSurface(row.vTip, theta).pos;
      const dirY = row.upper ? -1 : 1;

      const rootPos: Vec3 = [
        rootSurf[0] * 0.985,
        rootSurf[1] - headH * 0.006,
        rootSurf[2] - headH * row.recessRoot,
      ];
      const tipPos: Vec3 = [
        tipSurf[0] * 0.99,
        tipSurf[1] + dirY * headH * 0.002,
        tipSurf[2] - headH * row.recessTip - headH * 0.006,
      ];

      const SEGS = 6;
      const STEPS = 3;
      const r0 = headH * 0.0072 * canine;
      const rings: number[][] = [];
      for (let i = 0; i <= STEPS; i++) {
        const t = i / STEPS;
        const taper = 1 - 0.78 * Math.pow(t, 1.2);
        const cx = rootPos[0] + (tipPos[0] - rootPos[0]) * t;
        const cy = rootPos[1] + (tipPos[1] - rootPos[1]) * t;
        // Slight posterior curve keeps the crown tucked inside the oral cavity.
        const cz =
          rootPos[2] +
          (tipPos[2] - rootPos[2]) * t -
          Math.sin(t * Math.PI) * headH * 0.005;
        const r = r0 * taper;
        const ring: number[] = [];
        for (let s = 0; s < SEGS; s++) {
          const a = (s / SEGS) * Math.PI * 2;
          ring.push(
            builder.addVertex(
              [cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.9, cz + Math.cos(a + 1.2) * r * 0.45],
              [Math.cos(a) * 0.5, dirY, Math.sin(a) * 0.4 - 0.3],
              [s / SEGS, t],
              tintColor(ivory, (gumShade + (1 - gumShade) * t) * (row.upper ? 1 : 0.96)),
              [row.bone, 0, 0, 0],
              [1, 0, 0, 0],
            ),
          );
        }
        rings.push(ring);
      }
      const tipIdx = builder.addVertex(
        tipPos,
        [0, dirY, -0.3],
        [0.5, 1],
        tintColor(ivory, 1.02),
        [row.bone, 0, 0, 0],
        [1, 0, 0, 0],
      );
      for (let i = 0; i < rings.length - 1; i++) {
        builder.stitchRings(rings[i], rings[i + 1]);
      }
      builder.capRing(rings[rings.length - 1], tipIdx, true);
    }
  }
}

// Dark ellipsoid seated just inside the lip seam — invisible while the jaw is
// shut, revealed as the mouth interior when the jaw bone rotates on strikes.
function appendOralCavity(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (
    v: number,
    theta: number,
  ) => { pos: Vec3; isSocket: boolean; isLip: boolean; isNostril: boolean; isNosePad: boolean },
  headH: number,
  headBoneIdx: number,
  muzzleProjection: number,
): void {
  const isMuzzle = muzzleProjection >= 0.4;
  const seamV = isMuzzle ? 0.21 : 0.235;
  const seam = evalHeadSurface(seamV, Math.PI * 0.5).pos;
  // Recess deep enough that the ellipsoid's anterior pole stays behind the
  // vermilion plane (cz + rz <= seam.z - ~0.6% headH) — closed lips hide it.
  const cx = seam[0];
  const cy = seam[1] - headH * 0.004;
  const cz = seam[2] - headH * (isMuzzle ? 0.09 : 0.076);

  const rx = headH * (isMuzzle ? 0.09 : 0.082);
  const ry = headH * (isMuzzle ? 0.058 : 0.05);
  const rz = headH * (isMuzzle ? 0.084 : 0.07);
  const cavityRgb: [number, number, number] = hexToRgb('#4a171b');

  const SEGS = 10;
  const RINGS = 4;
  const rings: number[][] = [];
  for (let r = 0; r <= RINGS; r++) {
    const phi = (r / RINGS) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const nx = sinP * Math.cos(a);
      const ny = cosP;
      const nz = sinP * Math.sin(a);
      ring.push(
        builder.addVertex(
          [cx + nx * rx, cy + ny * ry, cz + nz * rz],
          [nx, ny, nz],
          [s / SEGS, r / RINGS],
          tintColor(cavityRgb, 0.85 + 0.3 * Math.max(0, -ny)),
          [headBoneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }
  // Pole caps: r=0 ring collapses near +Y, r=RINGS near -Y.
  const topIdx = builder.addVertex(
    [cx, cy + ry * 1.02, cz],
    [0, 1, 0],
    [0.5, 0],
    tintColor(cavityRgb, 0.55),
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  const botIdx = builder.addVertex(
    [cx, cy - ry * 1.02, cz],
    [0, -1, 0],
    [0.5, 1],
    tintColor(cavityRgb, 0.45),
    [headBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  builder.capRing(rings[0], topIdx, true);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], botIdx, false);
}

function appendSculptedBeard(
  builder: SkinnedMeshBuilder,
  chinSurf: Vec3,
  headH: number,
  fullness: number,
  jawBoneIdx: number,
  headBoneIdx: number,
  hairRgb: [number, number, number],
): void {
  const beardLen = headH * (0.42 + 0.62 * fullness);
  const beardW = headH * (0.30 + 0.14 * fullness);
  const beardD = headH * 0.20;

  const ROWS = 6;
  const SEGS = 12;
  const rings: number[][] = [];
  const topCap = builder.addVertex(
    [0, chinSurf[1] + headH * 0.04, chinSurf[2] - beardD * 0.4],
    [0, 1, 0],
    [0.5, 0],
    tintColor(hairRgb, 0.78),
    [jawBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let r = 0; r <= ROWS; r++) {
    const t = r / ROWS;
    const y = chinSurf[1] + headH * 0.03 - t * beardLen;
    // Narrow and pull back the top two rows so the beard seats naturally into
    // the jaw curve instead of jutting out as a flat horizontal shelf.
    const topSeat = r === 0 ? 0.58 : r === 1 ? 0.86 : 1.0;
    const taper = (1 - 0.55 * Math.pow(t, 1.4)) * topSeat;
    const forwardSweep =
      chinSurf[2] - beardD * (0.36 - 0.16 * topSeat) + Math.sin(t * Math.PI) * headH * 0.05;
    const bw = blendTwoBones(jawBoneIdx, headBoneIdx, 0.25);

    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const fluting = 1 + 0.08 * Math.cos(a * 5); // Braided/clumped beard strands
      const rx = beardW * taper * fluting;
      const rz = beardD * taper * fluting;
      ring.push(
        builder.addVertex(
          [Math.cos(a) * rx, y, forwardSweep + Math.sin(a) * rz],
          [Math.cos(a), -0.2, Math.sin(a)],
          [s / SEGS, t],
          tintColor(hairRgb, 0.84 + 0.16 * Math.sin(a)),
          bw.bones,
          bw.weights,
        ),
      );
    }
    rings.push(ring);
  }
  const bottomTip = builder.addVertex(
    [0, chinSurf[1] + headH * 0.03 - beardLen * 1.05, chinSurf[2] - beardD * 0.1],
    [0, -1, 0.2],
    [0.5, 1],
    tintColor(hairRgb, 0.76),
    [jawBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  builder.capRing(rings[0], topCap, true);
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i + 1], rings[i]);
  }
  builder.capRing(rings[rings.length - 1], bottomTip, false);
}

/**
 * Sculpted scalp hair: a shell lofted a hair's breadth OFF the cranial
 * surface (`evalHeadSurface`), with a per-column hairline that sits high at
 * the forehead, drops toward the nape, and dips further into bangs for
 * longer styles. Strand fluting, root-to-tip shading, and head/neck/spine
 * weights keep it glued to the skull through animation. Styles >= ~0.7 add
 * a hanging nape fall for long hair.
 */
function appendSculptedHair(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  headBaseY: number,
  centerZ: number,
  hairStyle: number,
  earArchetype: string,
  headIdx: number,
  neckIdx: number,
  spineIdx: number,
  chestIdx: number,
  hairRgb: [number, number, number],
  seed: number,
  muzzleProjection = 0,
  skullArchetype = 'humanoid',
  skinRgb?: [number, number, number],
): void {
  // Reptiles, birds, hippo-folk, and horned bovines do not grow a humanoid wig
  // cap over their scaled/beaked/horned crania.
  if (
    skullArchetype === 'draconic_snout' ||
    skullArchetype === 'avian_beaked' ||
    skullArchetype === 'hippo_muzzle' ||
    skullArchetype === 'bovine_horned'
  ) {
    return;
  }

  const style = Math.max(0, Math.min(1.2, hairStyle));
  if (style < 0.12) return; // bald / clean-shaven
  const sN = Math.min(style, 1.1) / 1.1;

  // Approximate ellipsoid centre of the cranial vault, used to push each
  // shell vertex out along the local surface normal.
  const ellC: Vec3 = [0, headBaseY + headH * 0.42, centerZ];
  const headW: [number, number, number, number] = [headIdx, 0, 0, 0];
  const headWt: [number, number, number, number] = [1, 0, 0, 0];

  // Feline beast races (Tabaxi, Leonin) get a sleek fur-blended cranial fur
  // crest tucked seamlessly into their coat plus sculpted lateral cheek ruffs
  // instead of a high-contrast humanoid wig helmet, dangling locks, or bun.
  if (skullArchetype === 'feline_muzzle') {
    const baseFur = skinRgb ?? hairRgb;
    const furRgb: [number, number, number] = [
      baseFur[0] * 0.78 + hairRgb[0] * 0.22,
      baseFur[1] * 0.78 + hairRgb[1] * 0.22,
      baseFur[2] * 0.78 + hairRgb[2] * 0.22,
    ];
    const fLift = headH * (0.014 + 0.016 * sN);
    const CSEGS = 28;
    const CROWS = 8;
    const CROWN_V = 0.965;
    const cRings: number[][] = [];
    for (let r = 0; r <= CROWS; r++) {
      const isEdgeAnchor = r === 0;
      const t = r === 0 ? 0 : (r - 1) / (CROWS - 1);
      const ring: number[] = [];
      for (let s = 0; s < CSEGS; s++) {
        const theta = (s / CSEGS) * Math.PI * 2;
        const sn = Math.sin(theta);
        const cs = Math.cos(theta);
        // Keep the hairline high on the temples/occiput and lift around upright ears.
        const v0 = Math.max(
          0.52,
          Math.min(
            0.84,
            0.68 + 0.10 * sn - 0.04 * sN + 0.12 * Math.pow(Math.abs(cs), 4),
          ),
        );
        const v = v0 + (CROWN_V - v0) * t;
        const surf = evalHeadSurface(v, theta).pos;
        const dx = surf[0] - ellC[0];
        const dy = surf[1] - ellC[1];
        const dz = surf[2] - ellC[2];
        const dl = Math.hypot(dx, dy, dz) || 1;
        // Bury r = 0 deep inside the skull mesh while giving r >= 1 strict positive
        // clearance so low-poly skull triangle chords never poke through or z-fight.
        const crestBoost = 0.55 + 0.75 * Math.exp(-Math.pow(cs / 0.48, 2));
        const flute = 1 + 0.045 * Math.sin(theta * 23) * (0.3 + 0.7 * t);
        const off = isEdgeAnchor
          ? -headH * 0.009
          : headH * 0.009 +
            fLift * Math.pow(Math.sin(t * Math.PI * 0.52), 0.75) * crestBoost * flute;
        const shade = (0.93 + 0.12 * t) * (1 + 0.03 * Math.sin(theta * 19));
        ring.push(
          builder.addVertex(
            [surf[0] + (dx / dl) * off, surf[1] + (dy / dl) * off, surf[2] + (dz / dl) * off],
            [dx / dl, dy / dl, dz / dl],
            [s / CSEGS, t],
            tintColor(furRgb, shade, 0.02),
            headW,
            headWt,
          ),
        );
      }
      cRings.push(ring);
    }
    const fCrownIdx = builder.addVertex(
      [0, headBaseY + headH + fLift * 1.15, centerZ],
      [0, 1, 0],
      [0.5, 1],
      tintColor(furRgb, 1.02, 0.02),
      headW,
      headWt,
    );
    for (let i = 0; i < cRings.length - 1; i++) {
      builder.stitchRings(cRings[i], cRings[i + 1]);
    }
    builder.capRing(cRings[cRings.length - 1], fCrownIdx, true);

    // Two sculpted lateral feline cheek ruffs seated cleanly in the cheek curve.
    for (const sx of [1, -1] as const) {
      const R_ROWS = 6;
      const R_SEGS = 8;
      const ruffScale = 0.55 + 0.45 * sN;
      const thetaBase = sx > 0 ? 0.42 : Math.PI - 0.42;
      const ruffCenters: Vec3[] = [];
      const ruffNorms: Vec3[] = [];
      for (let r = 0; r <= R_ROWS; r++) {
        const t = r / R_ROWS;
        const v = 0.44 - (0.44 - 0.23) * t;
        const theta = thetaBase - sx * 0.18 * t;
        const surf = evalHeadSurface(v, theta).pos;
        let nx = surf[0] - ellC[0];
        let ny = surf[1] - ellC[1];
        let nz = surf[2] - ellC[2];
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const pushN = headH * (-0.003 + 0.026 * ruffScale * Math.sin(t * Math.PI * 0.75));
        const flareX = sx * headH * 0.028 * ruffScale * Math.pow(t, 0.8);
        const sweepZ = -headH * 0.026 * t;
        ruffCenters.push([
          surf[0] + nx * pushN + flareX,
          surf[1] + ny * pushN,
          surf[2] + nz * pushN + sweepZ,
        ]);
        ruffNorms.push([nx, ny, nz]);
      }

      const rRings: number[][] = [];
      let rootTan: Vec3 = [0, -1, 0];
      let tipTan: Vec3 = [0, -1, 0];
      for (let r = 0; r <= R_ROWS; r++) {
        const t = r / R_ROWS;
        const prev = ruffCenters[Math.max(0, r - 1)];
        const next = ruffCenters[Math.min(R_ROWS, r + 1)];
        let tx = next[0] - prev[0];
        let ty = next[1] - prev[1];
        let tz = next[2] - prev[2];
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        if (r === 0) rootTan = [tx, ty, tz];
        if (r === R_ROWS) tipTan = [tx, ty, tz];

        const nr = ruffNorms[r];
        // Right-handed Frenet basis (T, V, U) with V = U x T guarantees T x V = +U
        // so stitchRings produces outward-facing CCW triangles with no degenerate collapse.
        let ux = nr[1] * tz - nr[2] * ty;
        let uy = nr[2] * tx - nr[0] * tz;
        let uz = nr[0] * ty - nr[1] * tx;
        let ul = Math.hypot(ux, uy, uz);
        if (ul < 1e-5) {
          ux = -tz;
          uy = 0;
          uz = tx;
          ul = Math.hypot(ux, uy, uz) || 1;
        }
        ux /= ul;
        uy /= ul;
        uz /= ul;

        let vx = uy * tz - uz * ty;
        let vy = uz * tx - ux * tz;
        let vz = ux * ty - uy * tx;
        const vl = Math.hypot(vx, vy, vz) || 1;
        vx /= vl;
        vy /= vl;
        vz /= vl;

        const taper = Math.max(0.22, Math.sin((0.15 + 0.85 * (1 - t)) * Math.PI * 0.55));
        const rWidth = headH * 0.032 * ruffScale * taper;
        const rThick = headH * 0.013 * ruffScale * taper;
        const ring: number[] = [];
        for (let s = 0; s < R_SEGS; s++) {
          const a = (s / R_SEGS) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const ox = ux * ca * rWidth + vx * sa * rThick;
          const oy = uy * ca * rWidth + vy * sa * rThick;
          const oz = uz * ca * rWidth + vz * sa * rThick;
          let pnx = (ux * ca) / Math.max(1e-4, rWidth) + (vx * sa) / Math.max(1e-4, rThick);
          let pny = (uy * ca) / Math.max(1e-4, rWidth) + (vy * sa) / Math.max(1e-4, rThick);
          let pnz = (uz * ca) / Math.max(1e-4, rWidth) + (vz * sa) / Math.max(1e-4, rThick);
          const pnl = Math.hypot(pnx, pny, pnz) || 1;
          pnx /= pnl;
          pny /= pnl;
          pnz /= pnl;
          const c = ruffCenters[r];
          ring.push(
            builder.addVertex(
              [c[0] + ox, c[1] + oy, c[2] + oz],
              [pnx, pny, pnz],
              [s / R_SEGS, t],
              tintColor(furRgb, 0.86 + 0.16 * (1 - t) + 0.04 * Math.cos(s * 2.1), 0.02),
              headW,
              headWt,
            ),
          );
        }
        rRings.push(ring);
      }

      const rRootCap = builder.addVertex(
        [
          ruffCenters[0][0] - rootTan[0] * headH * 0.004,
          ruffCenters[0][1] - rootTan[1] * headH * 0.004,
          ruffCenters[0][2] - rootTan[2] * headH * 0.004,
        ],
        [-rootTan[0], -rootTan[1], -rootTan[2]],
        [0.5, 0],
        tintColor(furRgb, 0.88, 0.02),
        headW,
        headWt,
      );
      const rTipCap = builder.addVertex(
        [
          ruffCenters[R_ROWS][0] + tipTan[0] * headH * 0.016,
          ruffCenters[R_ROWS][1] + tipTan[1] * headH * 0.016,
          ruffCenters[R_ROWS][2] + tipTan[2] * headH * 0.016,
        ],
        [tipTan[0], tipTan[1], tipTan[2]],
        [0.5, 1],
        tintColor(furRgb, 0.94, 0.02),
        headW,
        headWt,
      );
      builder.capRing(rRings[0], rRootCap, false);
      for (let i = 0; i < rRings.length - 1; i++) {
        builder.stitchRings(rRings[i], rRings[i + 1]);
      }
      builder.capRing(rRings[rRings.length - 1], rTipCap, true);
    }
    return;
  }

  const lift = headH * (0.022 + 0.026 * sN);

  const frontV = 0.72 - 0.11 * sN;
  const backV = 0.60 - 0.17 * sN;
  const midV = (frontV + backV) * 0.5;
  const fringe = style > 0.42 ? (style - 0.42) * 0.16 : 0;
  const longEars = earArchetype === 'elven_long' || earArchetype === 'gith_serrated';
  const earLift = longEars ? 0.065 : 0.015;

  // Seeded side part: off-centre part line running front-to-back over the crown.
  const partTheta = Math.PI * 0.5 + (((seed ^ 0x85ebca6b) >>> 8) / 0xffffff - 0.5) * 1.5;
  // Seeded widow's peak: ~40% of characters get a small central V-dip in the
  // hairline for short/medium styles (long styles have bangs instead).
  const widowPeak =
    style < 0.75 && ((seed ^ 0x5bd1e9) % 100) < 40 ? 0.05 + ((seed >>> 4) % 30) / 1000 : 0;

  const hairlineV = (theta: number): number => {
    const sn = Math.sin(theta);
    const c = Math.cos(theta);
    let v = midV + ((frontV - backV) * 0.5) * sn;
    v += earLift * Math.pow(Math.abs(c), 6); // keep long ears clear
    if (fringe > 0) {
      const d = Math.atan2(Math.sin(theta - Math.PI * 0.5), Math.cos(theta - Math.PI * 0.5));
      v -= fringe * Math.exp(-Math.pow(d / 0.55, 2)); // bangs dip at front centre
    }
    if (widowPeak > 0) {
      const d = Math.atan2(Math.sin(theta - Math.PI * 0.5), Math.cos(theta - Math.PI * 0.5));
      v -= widowPeak * Math.exp(-Math.pow(d / 0.16, 2));
    }
    // Sideburns: a tapered flap hugging the temples in front of each ear. Short
    // and medium styles keep them; very long hair is dominated by the nape fall.
    if (style > 0.15 && style < 0.95) {
      const sb = Math.min(1, (style - 0.15) / 0.35) * (1 - Math.max(0, (style - 0.75) / 0.2));
      const dR = Math.atan2(Math.sin(theta - 0.38), Math.cos(theta - 0.38));
      const dL = Math.atan2(Math.sin(theta - (Math.PI - 0.38)), Math.cos(theta - (Math.PI - 0.38)));
      const sideburn = Math.exp(-Math.pow(dR / 0.26, 2)) + Math.exp(-Math.pow(dL / 0.26, 2));
      v -= 0.115 * sb * sideburn;
    }
    return Math.max(0.24, Math.min(0.82, v));
  };

  const SEGS = 36;
  const ROWS = 10;
  const CROWN_V = 0.965;
  const strandFreq = 17;
  const rings: number[][] = [];

  // Outer loop advances horizontally per latitude `r` from the tucked hairline rim
  // (`r = 0`) up to the crown (`r = ROWS`), with `s = 0..SEGS-1` wrapping cleanly
  // `+X -> +Z -> -X -> -Z` so `stitchRings` and `capRing` produce outward CCW normals.
  for (let r = 0; r <= ROWS; r++) {
    const isHairlineAnchor = r === 0;
    const t = r === 0 ? 0 : (r - 1) / (ROWS - 1);
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const theta = (s / SEGS) * Math.PI * 2;
      const v0 = hairlineV(theta);
      const v = v0 + (CROWN_V - v0) * t;
      const surf = evalHeadSurface(v, theta).pos;
      const dx = surf[0] - ellC[0];
      const dy = surf[1] - ellC[1];
      const dz = surf[2] - ellC[2];
      const dl = Math.hypot(dx, dy, dz) || 1;
      const edgeTaper = 0.78 + 0.22 * Math.sin(t * Math.PI * 0.5);
      const flute =
        1 +
        0.05 * Math.sin(theta * strandFreq) * (0.4 + 0.6 * t) +
        0.018 * Math.sin(theta * 41 + 1.3);
      // Fur fuzz: muzzled beast races get seeded high-frequency displacement,
      // strongest at the silhouette edge (low t) where guard hairs protrude.
      const fuzz =
        muzzleProjection *
        (0.045 + 0.11 * (1 - t)) *
        (0.5 + 0.5 * Math.sin(theta * 61 + seed * 0.013 + t * 9) +
          0.25 * Math.sin(theta * 97 + seed * 0.031));
      const off = isHairlineAnchor ? headH * 0.004 : lift * edgeTaper * flute * (1 + fuzz);
      // Darkened part-line band over the crown for longer styles.
      const dPart = Math.atan2(Math.sin(theta - partTheta), Math.cos(theta - partTheta));
      const partLine =
        style > 0.3
          ? Math.exp(-Math.pow(dPart / 0.05, 2)) *
            Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 0.08) / 0.84)))
          : 0;
      const shade = (0.76 + 0.28 * t) * (1 + 0.05 * Math.sin(theta * 23)) * (1 - 0.17 * partLine);
      ring.push(
        builder.addVertex(
          [surf[0] + (dx / dl) * off, surf[1] + (dy / dl) * off, surf[2] + (dz / dl) * off],
          [dx / dl, dy / dl, dz / dl],
          [s / SEGS, t],
          tintColor(hairRgb, shade, 0.03),
          headW,
          headWt,
        ),
      );
    }
    rings.push(ring);
  }

  const crownIdx = builder.addVertex(
    [0, headBaseY + headH + lift * 0.95, centerZ],
    [0, 1, 0],
    [0.5, 1],
    tintColor(hairRgb, 1.0),
    headW,
    headWt,
  );
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], crownIdx, true);

  // Face-framing side locks: two tapered temple strands in front of the ears,
  // seated against the lateral skull and lofted with a true Frenet cross-section
  // so they form flat cheek ribbons rather than collapsing edge-on.
  if (style > 0.55) {
    const lockAmt = Math.min(1, (style - 0.55) / 0.4);
    const drop = 0.14 + 0.24 * lockAmt; // head-v units of travel
    for (const side of [1, -1] as const) {
      const theta0 = Math.PI * 0.5 + side * (0.94 - 0.08 * lockAmt);
      // Root slightly higher inside the temple hairline so locks emerge continuously.
      const vStart = 0.65 - 0.04 * lockAmt;
      const LROWS = 7;
      const LSEGS = 6;
      const lockR0 = headH * (0.020 + 0.008 * lockAmt);
      const lCenters: Vec3[] = [];
      const lNorms: Vec3[] = [];
      for (let r = 0; r <= LROWS; r++) {
        const t = r / LROWS;
        const v = Math.max(0.22, vStart - drop * t);
        const theta = theta0 + side * 0.08 * t; // drifts smoothly beside the ear
        const surf = evalHeadSurface(v, theta).pos;
        const dx = surf[0] - ellC[0];
        const dy = surf[1] - ellC[1];
        const dz = surf[2] - ellC[2];
        const dl = Math.hypot(dx, dy, dz) || 1;
        const nx = dx / dl;
        const ny = dy / dl;
        const nz = dz / dl;
        // Seat root snug inside the cap and curve smoothly along the cheek.
        const rad = lift * (0.45 + 0.30 * Math.sin(t * Math.PI * 0.75));
        lCenters.push([surf[0] + nx * rad, surf[1] + ny * rad, surf[2] + nz * rad]);
        lNorms.push([nx, ny, nz]);
      }

      const lRings: number[][] = [];
      for (let r = 0; r <= LROWS; r++) {
        const t = r / LROWS;
        const prev = lCenters[Math.max(0, r - 1)];
        const next = lCenters[Math.min(LROWS, r + 1)];
        let tx = next[0] - prev[0];
        let ty = next[1] - prev[1];
        let tz = next[2] - prev[2];
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;

        const nr = lNorms[r];
        // Right-handed Frenet basis: U = normalize(N x T) lies tangent to the cheek
        // (ribbon width), V = normalize(U x T) points radially (ribbon thickness).
        // Because (T, V, U) is right-handed, stitchRings produces outward CCW normals.
        let ux = nr[1] * tz - nr[2] * ty;
        let uy = nr[2] * tx - nr[0] * tz;
        let uz = nr[0] * ty - nr[1] * tx;
        let ul = Math.hypot(ux, uy, uz);
        if (ul < 1e-5) {
          ux = -tz;
          uy = 0;
          uz = tx;
          ul = Math.hypot(ux, uy, uz) || 1;
        }
        ux /= ul;
        uy /= ul;
        uz /= ul;

        let vx = uy * tz - uz * ty;
        let vy = uz * tx - ux * tz;
        let vz = ux * ty - uy * tx;
        const vl = Math.hypot(vx, vy, vz) || 1;
        vx /= vl;
        vy /= vl;
        vz /= vl;

        const rr = lockR0 * (1 - 0.55 * t);
        const width = rr * 1.25;
        const thick = rr * 0.38;
        const c = lCenters[r];
        const ring: number[] = [];
        for (let s = 0; s < LSEGS; s++) {
          const a = (s / LSEGS) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const ox = ux * ca * width + vx * sa * thick;
          const oy = uy * ca * width + vy * sa * thick;
          const oz = uz * ca * width + vz * sa * thick;
          let pnx = (ux * ca) / Math.max(1e-4, width) + (vx * sa) / Math.max(1e-4, thick);
          let pny = (uy * ca) / Math.max(1e-4, width) + (vy * sa) / Math.max(1e-4, thick);
          let pnz = (uz * ca) / Math.max(1e-4, width) + (vz * sa) / Math.max(1e-4, thick);
          const pnl = Math.hypot(pnx, pny, pnz) || 1;
          pnx /= pnl;
          pny /= pnl;
          pnz /= pnl;
          ring.push(
            builder.addVertex(
              [c[0] + ox, c[1] + oy, c[2] + oz],
              [pnx, pny, pnz],
              [s / LSEGS, t],
              tintColor(hairRgb, 0.82 + 0.25 * t, 0.03),
              headW,
              headWt,
            ),
          );
        }
        lRings.push(ring);
      }
      const firstC = lCenters[0];
      const nextC0 = lCenters[1];
      let rdx = firstC[0] - nextC0[0];
      let rdy = firstC[1] - nextC0[1];
      let rdz = firstC[2] - nextC0[2];
      const rl0 = Math.hypot(rdx, rdy, rdz) || 1;
      rdx /= rl0;
      rdy /= rl0;
      rdz /= rl0;
      const rootIdx = builder.addVertex(
        firstC,
        [rdx, rdy, rdz],
        [0.5, 0],
        tintColor(hairRgb, 0.82, 0.03),
        headW,
        headWt,
      );
      const lastC = lCenters[lCenters.length - 1];
      const prevC = lCenters[lCenters.length - 2];
      const tdx = lastC[0] - prevC[0];
      const tdy = lastC[1] - prevC[1];
      const tdz = lastC[2] - prevC[2];
      const tl = Math.hypot(tdx, tdy, tdz) || 1;
      const tipIdx = builder.addVertex(
        [lastC[0] + (tdx / tl) * lockR0 * 1.6, lastC[1] + (tdy / tl) * lockR0 * 1.6, lastC[2] + (tdz / tl) * lockR0 * 1.6],
        [tdx / tl, tdy / tl, tdz / tl],
        [0.5, 1],
        tintColor(hairRgb, 1.02, 0.03),
        headW,
        headWt,
      );
      builder.capRing(lRings[0], rootIdx, false);
      for (let i = 0; i < lRings.length - 1; i++) {
        builder.stitchRings(lRings[i], lRings[i + 1]);
      }
      builder.capRing(lRings[lRings.length - 1], tipIdx, true);
    }
  }

  // Updo bun: styles > ~1.0 gather the crown into a knot at the back of the
  // skull. Squashed ellipsoid surface-locked to the head evaluator.
  if (style > 1.0) {
    const updoAmt = Math.min(1, (style - 1.0) / 0.2);
    const bunTheta = Math.PI * 1.5;
    const bunSurf = evalHeadSurface(0.80, bunTheta).pos;
    const bdx = bunSurf[0] - ellC[0];
    const bdy = bunSurf[1] - ellC[1];
    const bdz = bunSurf[2] - ellC[2];
    const bdl = Math.hypot(bdx, bdy, bdz) || 1;
    const bunR = headH * (0.052 + 0.02 * updoAmt);
    const bcx = bunSurf[0] + (bdx / bdl) * (lift * 1.1 + bunR * 0.35);
    const bcy = bunSurf[1] + (bdy / bdl) * (lift * 1.1 + bunR * 0.35) + headH * 0.01;
    const bcz = bunSurf[2] + (bdz / bdl) * (lift * 1.1 + bunR * 0.35);
    const bunRgb = tintColor(hairRgb, 0.88, 0.02);
    const BSEGS = 10;
    const BRINGS = 4;
    const bRings: number[][] = [];
    for (let r = 0; r <= BRINGS; r++) {
      const phi = (r / BRINGS) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const ring: number[] = [];
      for (let s = 0; s < BSEGS; s++) {
        const a = (s / BSEGS) * Math.PI * 2;
        // Slightly flattened front-to-back so the knot hugs the skull.
        const nx = sinP * Math.cos(a);
        const ny = cosP * 0.92;
        const nz = sinP * Math.sin(a) * 0.88;
        const nl = Math.hypot(nx, ny, nz) || 1;
        ring.push(
          builder.addVertex(
            [bcx + (nx / nl) * bunR, bcy + (ny / nl) * bunR, bcz + (nz / nl) * bunR],
            [nx / nl, ny / nl, nz / nl],
            [s / BSEGS, r / BRINGS],
            tintColor(bunRgb, 0.85 + 0.3 * Math.max(0, ny / nl)),
            headW,
            headWt,
          ),
        );
      }
      bRings.push(ring);
    }
    const bunTop = builder.addVertex(
      [bcx, bcy + bunR * 0.98, bcz],
      [0, 1, 0],
      [0.5, 0],
      tintColor(bunRgb, 1.05),
      headW,
      headWt,
    );
    const bunBot = builder.addVertex(
      [bcx, bcy - bunR * 0.98, bcz],
      [0, -1, 0],
      [0.5, 1],
      tintColor(bunRgb, 0.7),
      headW,
      headWt,
    );
    builder.capRing(bRings[0], bunTop, true);
    for (let i = 0; i < bRings.length - 1; i++) {
      // phi descends from top (+Y) to bottom (-Y); pass the lower ring first so
      // stitchRings winds triangles outward instead of inside-out.
      builder.stitchRings(bRings[i + 1], bRings[i]);
    }
    builder.capRing(bRings[bRings.length - 1], bunBot, false);
  }

  // Long-hair nape fall: a closed crescent sheet blended head -> neck -> spine -> chest
  // so stitchRings wraps back-to-front around outer and inner faces rather than
  // chord-cutting straight through the neck cylinder.
  const fallLen =
    style >= 0.7 ? headH * (0.28 + 0.75 * Math.min(1, (style - 0.7) / 0.45)) : 0;
  if (fallLen <= 0) return;

  const FSEGS = 10;
  const FROWS = 9;
  const ARC = 0.9; // radians either side of straight back
  const halfWidth = headH * (0.30 + 0.10 * sN);
  const fallRings: number[][] = [];
  const topAttachOuter: Vec3[] = [];
  const topAttachInner: Vec3[] = [];

  for (let j = 0; j < FSEGS; j++) {
    const aN = (j / (FSEGS - 1)) * 2 - 1; // -1..1 across the back arc
    const theta = Math.PI * 1.5 + aN * ARC;
    const vTop = Math.min(hairlineV(theta), backV + 0.10);
    const surf = evalHeadSurface(vTop, theta).pos;
    const dx = surf[0] - ellC[0];
    const dy = surf[1] - ellC[1];
    const dz = surf[2] - ellC[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    topAttachOuter.push([
      surf[0] + (dx / dl) * lift * 1.05,
      surf[1] + (dy / dl) * lift * 1.05,
      surf[2] + (dz / dl) * lift * 1.05,
    ]);
    topAttachInner.push([
      surf[0] + (dx / dl) * lift * 0.22,
      surf[1] + (dy / dl) * lift * 0.22,
      surf[2] + (dz / dl) * lift * 0.22,
    ]);
  }

  for (let r = 0; r <= FROWS; r++) {
    const d = r / FROWS;
    const fanT = Math.min(1, d / 0.45);
    const edgeTaper = 1 - 0.55 * Math.pow(d, 1.5);
    const row: number[] = [];
    // Skin weights: top of fall is skull, bottom reaches the upper back.
    let bw: { bones: [number, number, number, number]; weights: [number, number, number, number] };
    if (d < 0.4) bw = blendTwoBones(headIdx, neckIdx, d / 0.4);
    else if (d < 0.75) bw = blendTwoBones(neckIdx, spineIdx, (d - 0.4) / 0.35);
    else bw = blendTwoBones(spineIdx, chestIdx, Math.min(1, (d - 0.75) / 0.25));

    // Outer back surface (-X -> +X, facing -Z)
    for (let j = 0; j < FSEGS; j++) {
      const aN = (j / (FSEGS - 1)) * 2 - 1;
      const top = topAttachOuter[j];
      const fanX = aN * halfWidth * (1 - 0.45 * d);
      const x = top[0] * (1 - fanT) + fanX * fanT;
      const y = top[1] - fallLen * d;
      const z = top[2] - fallLen * 0.10 * d * d - headH * 0.04 * d;
      const shade = 0.70 + 0.32 * (1 - d) + 0.04 * Math.sin(j * 2.1);
      row.push(
        builder.addVertex(
          [x, y, z],
          [aN * 0.35, 0.15, -1],
          [j / (FSEGS - 1), d],
          tintColor(hairRgb, shade),
          bw.bones,
          bw.weights,
        ),
      );
    }
    // Inner neck-facing surface (+X -> -X, facing +Z) closes the crescent cleanly
    for (let j = FSEGS - 1; j >= 0; j--) {
      const aN = (j / (FSEGS - 1)) * 2 - 1;
      const top = topAttachInner[j];
      const fanX = aN * halfWidth * (1 - 0.45 * d) * 0.92;
      const x = top[0] * (1 - fanT) + fanX * fanT;
      const y = top[1] - fallLen * d;
      const zInnerBase = top[2] - fallLen * 0.10 * d * d - headH * 0.04 * d;
      // Gently thin toward the bottom tip while staying strictly forward of outer Z.
      const zOuter = topAttachOuter[j][2] - fallLen * 0.10 * d * d - headH * 0.04 * d;
      const z = zOuter + Math.max(headH * 0.004, (zInnerBase - zOuter) * edgeTaper);
      const shade = (0.58 + 0.26 * (1 - d)) * (0.95 + 0.05 * Math.sin(j * 2.1));
      row.push(
        builder.addVertex(
          [x, y, z],
          [-aN * 0.25, -0.1, 1],
          [j / (FSEGS - 1), d],
          tintColor(hairRgb, shade),
          bw.bones,
          bw.weights,
        ),
      );
    }
    fallRings.push(row);
  }
  const midIdx = fallRings[FROWS][Math.floor(FSEGS / 2)];
  const mp = builder.positions;
  const tipIdx = builder.addVertex(
    [
      mp[midIdx * 3],
      mp[midIdx * 3 + 1] - headH * 0.05,
      mp[midIdx * 3 + 2] - headH * 0.02,
    ],
    [0, -1, -0.3],
    [0.5, 1],
    tintColor(hairRgb, 0.66),
    [chestIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < fallRings.length - 1; i++) {
    // Rows run crown-ward -> nape-ward; pass the lower row first so quad
    // winding faces outward on outer (-Z), inner (+Z), and lateral (+/-X) edges.
    builder.stitchRings(fallRings[i + 1], fallRings[i]);
  }
  builder.capRing(fallRings[fallRings.length - 1], tipIdx, false);
}

// ============================================================================
// MUSTACHE — a curved hair fin riding the philtrum above the upper lip.
// ============================================================================

function appendMustache(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  headBaseY: number,
  centerZ: number,
  fullness: number,
  jawIdx: number,
  headIdx: number,
  hairRgb: [number, number, number],
): void {
  const ellC: Vec3 = [0, headBaseY + headH * 0.42, centerZ];
  const STATIONS = 9;
  const drop = headH * (0.05 + 0.05 * fullness); // corner droop
  const bw = blendTwoBones(jawIdx, headIdx, 0.3);
  const stations: { p: Vec3; n: Vec3; t: number }[] = [];

  for (let i = 0; i < STATIONS; i++) {
    const t = i / (STATIONS - 1); // 0..1 left wing -> right wing
    const sx = t * 2 - 1;
    const theta = Math.PI * 0.5 + sx * 0.30;
    // Highest under the nose centre, drooping toward the corners.
    const v = 0.315 - 0.055 * sx * sx;
    const surf = evalHeadSurface(v, theta).pos;
    const dx = surf[0] - ellC[0];
    const dy = surf[1] - ellC[1];
    const dz = surf[2] - ellC[2];
    const dl = Math.hypot(dx, dy, dz) || 1;
    const lift = headH * (0.007 + 0.004 * fullness);
    stations.push({
      p: [surf[0] + (dx / dl) * lift, surf[1] + (dy / dl) * lift - drop * sx * sx, surf[2] + (dz / dl) * lift],
      n: [dx / dl, dy / dl, dz / dl],
      t,
    });
  }

  const rings: number[][] = [];
  for (let i = 0; i < STATIONS; i++) {
    const st = stations[i];
    const taper = 0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, Math.max(0.02, st.t)));
    const Hu = headH * 0.016 * taper; // half-height along the face
    const Ht = headH * 0.005 * taper; // half-thickness off the face
    const stPrev = stations[Math.max(0, i - 1)];
    const stNext = stations[Math.min(STATIONS - 1, i + 1)];
    let tx = stNext.p[0] - stPrev.p[0];
    let ty = stNext.p[1] - stPrev.p[1];
    let tz = stNext.p[2] - stPrev.p[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    // u = in-surface direction perpendicular to the mustache curve (up the face).
    let ux = ty * st.n[2] - tz * st.n[1];
    let uy = tz * st.n[0] - tx * st.n[2];
    let uz = tx * st.n[1] - ty * st.n[0];
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const shade = 0.72 + 0.26 * Math.sin(Math.PI * st.t);
    const ring: number[] = [];
    for (let s = 0; s < 4; s++) {
      const a = (s / 4) * Math.PI * 2 + Math.PI / 4;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ox = ux * ca * Hu + st.n[0] * sa * Ht;
      const oy = uy * ca * Hu + st.n[1] * sa * Ht;
      const oz = uz * ca * Hu + st.n[2] * sa * Ht;
      const nl = Math.hypot(ox, oy, oz) || 1;
      ring.push(
        builder.addVertex(
          [st.p[0] + ox, st.p[1] + oy, st.p[2] + oz],
          [ox / nl, oy / nl, oz / nl],
          [st.t, s / 4],
          tintColor(hairRgb, shade, 0.05),
          bw.bones,
          bw.weights,
        ),
      );
    }
    rings.push(ring);
  }

  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  // Tapered ends: cap both wings with their station centres.
  const capAt = (idx: number): number =>
    builder.addVertex(
      stations[idx].p,
      stations[idx].n,
      [stations[idx].t, 0.5],
      tintColor(hairRgb, 0.66),
      bw.bones,
      bw.weights,
    );
  builder.capRing(rings[0], capAt(0), false);
  builder.capRing(rings[rings.length - 1], capAt(STATIONS - 1), true);
}

// ============================================================================
// WHISKERS — curved tapered hairs on the muzzle flanks of feline-kind races.
// ============================================================================

function appendWhiskers(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  headBaseY: number,
  centerZ: number,
  headIdx: number,
): void {
  const ellC: Vec3 = [0, headBaseY + headH * 0.42, centerZ];
  const keratin: [number, number, number] = hexToRgb('#e2d8c4');
  const STATIONS = 7;
  const headW: [number, number, number, number] = [headIdx, 0, 0, 0];
  const headWt: [number, number, number, number] = [1, 0, 0, 0];

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    for (let w = 0; w < 3; w++) {
      // Three whiskers per side, fanned across muzzle height.
      const v0 = 0.40 - w * 0.045;
      const theta0 = Math.PI * 0.5 - sx * (0.52 + w * 0.05);
      const stations: { p: Vec3; n: Vec3; t: number }[] = [];
      for (let i = 0; i < STATIONS; i++) {
        const t = i / (STATIONS - 1);
        const theta = theta0 + sx * 0.10 * t; // sweep slightly toward the front
        const v = Math.max(0.2, v0 - 0.03 * t);
        const surf = evalHeadSurface(v, theta).pos;
        const dx = surf[0] - ellC[0];
        const dy = surf[1] - ellC[1];
        const dz = surf[2] - ellC[2];
        const dl = Math.hypot(dx, dy, dz) || 1;
        const lift = headH * (0.006 + 0.002 * t);
        // Extend laterally, sweeping back and drooping toward the tip.
        const extX = sx * headH * 0.36 * t * (1 - 0.22 * t);
        const extZ = -headH * 0.13 * t * t;
        const extY = -headH * 0.055 * t * t;
        stations.push({
          p: [
            surf[0] + (dx / dl) * lift + extX,
            surf[1] + (dy / dl) * lift + extY,
            surf[2] + (dz / dl) * lift + extZ,
          ],
          n: [dx / dl, dy / dl, dz / dl],
          t,
        });
      }

      const rings: number[][] = [];
      for (let i = 0; i < STATIONS; i++) {
        const st = stations[i];
        const taper = (1 - st.t) * 0.85 + 0.15;
        const Hu = headH * 0.007 * taper;
        const Ht = headH * 0.0022 * taper;
        const stPrev = stations[Math.max(0, i - 1)];
        const stNext = stations[Math.min(STATIONS - 1, i + 1)];
        let tx = stNext.p[0] - stPrev.p[0];
        let ty = stNext.p[1] - stPrev.p[1];
        let tz = stNext.p[2] - stPrev.p[2];
        const tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl;
        ty /= tl;
        tz /= tl;
        let ux = ty * st.n[2] - tz * st.n[1];
        let uy = tz * st.n[0] - tx * st.n[2];
        let uz = tx * st.n[1] - ty * st.n[0];
        const ul = Math.hypot(ux, uy, uz) || 1;
        ux /= ul;
        uy /= ul;
        uz /= ul;
        const ring: number[] = [];
        for (let s = 0; s < 4; s++) {
          const a = (s / 4) * Math.PI * 2 + Math.PI / 4;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const ox = ux * ca * Hu + st.n[0] * sa * Ht;
          const oy = uy * ca * Hu + st.n[1] * sa * Ht;
          const oz = uz * ca * Hu + st.n[2] * sa * Ht;
          const nl = Math.hypot(ox, oy, oz) || 1;
          ring.push(
            builder.addVertex(
              [st.p[0] + ox, st.p[1] + oy, st.p[2] + oz],
              [ox / nl, oy / nl, oz / nl],
              [st.t, s / 4],
              tintColor(keratin, 0.9 + 0.15 * (1 - st.t)),
              headW,
              headWt,
            ),
          );
        }
        rings.push(ring);
      }
      const tipIdx = builder.addVertex(
        stations[STATIONS - 1].p,
        stations[STATIONS - 1].n,
        [1, 0.5],
        tintColor(keratin, 0.82),
        headW,
        headWt,
      );
      for (let i = 0; i < rings.length - 1; i++) {
        builder.stitchRings(rings[i], rings[i + 1]);
      }
      builder.capRing(rings[rings.length - 1], tipIdx, true);
      // Root end is embedded in the muzzle — leave it open.
    }
  }
}

// ============================================================================
// EYEBROWS — flattened tapered tubes locked to the brow ridge above each eye.
// Present on every organic face, including bald/shaved heads; constructs skip.
// ============================================================================

function appendBrowTufts(
  builder: SkinnedMeshBuilder,
  evalHeadSurface: (v: number, theta: number) => { pos: Vec3 },
  headH: number,
  headBaseY: number,
  centerZ: number,
  eyeAngleOffset: number,
  headIdx: number,
  hairRgb: [number, number, number],
): void {
  const ellC: Vec3 = [0, headBaseY + headH * 0.42, centerZ];
  const STATIONS = 9;
  const SEGS = 8;
  const headW: [number, number, number, number] = [headIdx, 0, 0, 0];
  const headWt: [number, number, number, number] = [1, 0, 0, 0];

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const eyeTheta = Math.PI * 0.5 - sx * eyeAngleOffset;
    const thetaInner = Math.PI * 0.5 - sx * 0.10; // glabella side
    const thetaOuter = eyeTheta - sx * 0.30; // temple side

    const stations: { p: Vec3; n: Vec3 }[] = [];
    for (let i = 0; i < STATIONS; i++) {
      const t = i / (STATIONS - 1);
      const theta = thetaInner + (thetaOuter - thetaInner) * t;
      const arch = Math.sin(Math.PI * t);
      // Brows arch upward toward the outer-middle and dip at the glabella.
      const v = Math.min(0.8, Math.max(0.3, 0.572 + 0.052 * Math.pow(arch, 0.8) - 0.02 * (1 - t)));
      const surf = evalHeadSurface(v, theta).pos;
      const dx = surf[0] - ellC[0];
      const dy = surf[1] - ellC[1];
      const dz = surf[2] - ellC[2];
      const dl = Math.hypot(dx, dy, dz) || 1;
      const lift = headH * 0.009;
      stations.push({
        p: [surf[0] + (dx / dl) * lift, surf[1] + (dy / dl) * lift, surf[2] + (dz / dl) * lift],
        n: [dx / dl, dy / dl, dz / dl],
      });
    }

    const rings: number[][] = [];
    for (let i = 0; i < STATIONS; i++) {
      const t = i / (STATIONS - 1);
      const arch = Math.sin(Math.PI * t);
      const taper = 0.18 + 0.82 * Math.pow(arch, 0.55); // pointed inner/outer tips
      // Wide along the face (brow height), fuller along the surface normal so the brow clears the orbital ridge cleanly.
      const W = headH * (0.010 + 0.012 * arch) * taper;
      const H = headH * 0.0072 * taper;
      const st = stations[i];
      const stPrev = stations[Math.max(0, i - 1)];
      const stNext = stations[Math.min(STATIONS - 1, i + 1)];
      let tx = stNext.p[0] - stPrev.p[0];
      let ty = stNext.p[1] - stPrev.p[1];
      let tz = stNext.p[2] - stPrev.p[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      // u = in-surface direction perpendicular to the brow curve.
      let ux = ty * st.n[2] - tz * st.n[1];
      let uy = tz * st.n[0] - tx * st.n[2];
      let uz = tx * st.n[1] - ty * st.n[0];
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul;
      uy /= ul;
      uz /= ul;
      const shade = 0.78 + 0.24 * arch;
      const ring: number[] = [];
      for (let s = 0; s < SEGS; s++) {
        const a = (s / SEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const ox = ux * ca * W + st.n[0] * sa * H;
        const oy = uy * ca * W + st.n[1] * sa * H;
        const oz = uz * ca * W + st.n[2] * sa * H;
        const nl = Math.hypot(ox, oy, oz) || 1;
        ring.push(
          builder.addVertex(
            [st.p[0] + ox, st.p[1] + oy, st.p[2] + oz],
            [ox / nl, oy / nl, oz / nl],
            [s / SEGS, t],
            tintColor(hairRgb, shade, 0.04),
            headW,
            headWt,
          ),
        );
      }
      rings.push(ring);
    }

    for (let i = 0; i < rings.length - 1; i++) {
      builder.stitchRings(rings[i], rings[i + 1]);
    }
    // Both ends taper to points; cap them with the station centres.
    const capCenter = (idx: number, topCap: boolean): number =>
      builder.addVertex(
        stations[idx].p,
        stations[idx].n,
        [0.5, idx / (STATIONS - 1)],
        tintColor(hairRgb, 0.7),
        headW,
        headWt,
      );
    builder.capRing(rings[0], capCenter(0, false), false);
    builder.capRing(rings[rings.length - 1], capCenter(STATIONS - 1, true), true);
  }
}

// ============================================================================
// ARMS & DEDICATED 5-DIGIT ARTICULATED HANDS
// ============================================================================

function appendUpperLimbsAndHands(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
  clawRgb: [number, number, number],
): void {
  const { jointMap, measurements: m } = contract;
  const ARM_SEGS = 16;
  const UPPER_ROWS = 8;
  const FORE_ROWS = 8;

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const clavIdx = boneIdx.get(`clavicle.${side}`) ?? 0;
    const upIdx = boneIdx.get(`upperArm.${side}`) ?? clavIdx;
    const foreIdx = boneIdx.get(`foreArm.${side}`) ?? upIdx;
    const handIdx = boneIdx.get(`hand.${side}`) ?? foreIdx;

    const shPos = jointMap[`upperArm.${side}`].worldPos;
    const elPos = jointMap[`foreArm.${side}`].worldPos;
    const wrPos = jointMap[`hand.${side}`].worldPos;

    const armRings: number[][] = [];

    // Shoulder deltoid cap center tucked medially inside the clavicle/acromion hood
    // so the upper arm merges into the torso instead of floating as a detached vertical cylinder!
    const shCapIdx = builder.addVertex(
      [shPos[0] - sx * m.upperArmRadiusM * 0.82, shPos[1] + m.upperArmRadiusM * 0.24, shPos[2]],
      [sx * 0.2, 0.95, 0],
      [0.5, 0],
      tintColor(skinRgb, 1.0, 0.1),
      [clavIdx, upIdx, 0, 0],
      [0.65, 0.35, 0, 0],
    );

    // Upper Arm Loft (shoulder -> elbow)
    for (let r = 0; r <= UPPER_ROWS; r++) {
      const u = r / UPPER_ROWS;
      const y = shPos[1] + u * (elPos[1] - shPos[1]);
      const zCenter = shPos[2] + u * (elPos[2] - shPos[2]);
      // Medial shoulder tuck at u in [0, 0.32] welds the deltoid root into the lateral chest
      const shoulderMedialTuck =
        u < 0.32 ? -sx * m.upperArmRadiusM * 0.54 * Math.pow(1 - u / 0.32, 1.5) : 0;
      const bw =
        u < 0.24
          ? blendTwoBones(clavIdx, upIdx, 0.35 + (u / 0.24) * 0.65)
          : u > 0.80
            ? blendTwoBones(upIdx, foreIdx, ((u - 0.80) / 0.20) * 0.48)
            : { bones: [upIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

      const ring: number[] = [];
      for (let s = 0; s < ARM_SEGS; s++) {
        const theta = (s / ARM_SEGS) * Math.PI * 2;
        const sample = sampleBodyCrossSection(
          contract,
          side === 'L' ? 'upperArmL' : 'upperArmR',
          u,
          theta,
        );
        // Lift the medial armpit edge slightly at r === 0 so the deltoid cap slopes down from the clavicle
        const deltoidSlopeY = r === 0 ? -sx * Math.cos(theta) * m.upperArmRadiusM * 0.24 : 0;
        ring.push(
          builder.addVertex(
            [shPos[0] + shoulderMedialTuck + sample.x, y + deltoidSlopeY, zCenter + sample.z],
            [sample.nx, 0.08, sample.nz],
            [s / ARM_SEGS, u * 0.5],
            tintColor(
              skinRgb,
              (0.95 + 0.05 * sample.nz) *
                furMottle(contract, u, s / ARM_SEGS) *
                limbMuscleShade(contract, 'upperArm', u, theta) *
                limbCavityShade(
                  contract,
                  Math.max(0, Math.min(1, (-sx * sample.x) / (m.upperArmRadiusM * 1.2))),
                  u,
                  0.42,
                ),
            ),
            bw.bones,
            bw.weights,
          ),
        );
      }
      armRings.push(ring);
    }

    // Forearm Loft (elbow -> wrist)
    for (let r = 1; r <= FORE_ROWS; r++) {
      const u = r / FORE_ROWS;
      const y = elPos[1] + u * (wrPos[1] - elPos[1]);
      const zCenter = elPos[2] + u * (wrPos[2] - elPos[2]);
      const bw =
        u < 0.20
          ? blendTwoBones(upIdx, foreIdx, 0.52 + (u / 0.20) * 0.48)
          : u > 0.82
            ? blendTwoBones(foreIdx, handIdx, ((u - 0.82) / 0.18) * 0.45)
            : { bones: [foreIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

      const ring: number[] = [];
      for (let s = 0; s < ARM_SEGS; s++) {
        const theta = (s / ARM_SEGS) * Math.PI * 2;
        const sample = sampleBodyCrossSection(
          contract,
          side === 'L' ? 'foreArmL' : 'foreArmR',
          u,
          theta,
        );
        ring.push(
          builder.addVertex(
            [wrPos[0] + sample.x, y, zCenter + sample.z],
            [sample.nx, 0, sample.nz],
            [s / ARM_SEGS, 0.5 + u * 0.3],
            tintColor(
              skinRgb,
              (0.95 + 0.05 * sample.nz) *
                furMottle(contract, u, s / ARM_SEGS) *
                limbMuscleShade(contract, 'foreArm', u, theta),
            ),
            bw.bones,
            bw.weights,
          ),
        );
      }
      armRings.push(ring);
    }

    builder.capRing(armRings[0], shCapIdx, true);
    for (let i = 0; i < armRings.length - 1; i++) {
      builder.stitchRings(armRings[i + 1], armRings[i]);
    }

    // Authoritative Reference Hand Mesh Integration (licensed CC-BY 4.0 Sketchfab low-poly hand)
    // Replaces parallel stick cylinders with 512 sculpted vertices, thenar wedge,
    // knuckle arc, and 1-to-1 bone mapping!
    appendReferenceHandMesh(
      builder,
      contract,
      side,
      boneIdx,
      skinRgb,
      clawRgb,
    );
  }
}

// ============================================================================
// LOWER LIMBS, RACE FEET & CENTAUR EQUINE BODY
// ============================================================================



const UP_VEC = new THREE.Vector3(0, 1, 0);

interface HandLinkTransform {
  a: THREE.Vector3;
  ta: THREE.Vector3;
  q: THREE.Quaternion;
  dir: THREE.Vector3;
  s: number;
}

function computeLinkTransform(
  bindA: THREE.Vector3,
  bindB: THREE.Vector3,
  targetA: THREE.Vector3,
  targetB: THREE.Vector3,
): HandLinkTransform {
  const dir = bindB.clone().sub(bindA).normalize();
  const tDir = targetB.clone().sub(targetA).normalize();
  return {
    a: bindA,
    ta: targetA,
    q: new THREE.Quaternion().setFromUnitVectors(dir, tDir),
    dir,
    s: targetB.distanceTo(targetA) / Math.max(0.0001, bindB.distanceTo(bindA)),
  };
}

function applyHandLink(t: HandLinkTransform, p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.copy(p).sub(t.a);
  const along = out.dot(t.dir);
  out.addScaledVector(t.dir, along * (t.s - 1));
  return out.applyQuaternion(t.q).add(t.ta);
}

function appendReferenceHandMesh(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  side: 'L' | 'R',
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
  clawRgb: [number, number, number],
): void {
  const { measurements: m, jointMap } = contract;
  const sx = side === 'L' ? 1 : -1;
  const wrPos = jointMap[`hand.${side}`].worldPos;
  const elPos = jointMap[`foreArm.${side}`].worldPos;

  const anchor = new THREE.Vector3(...wrPos);
  const armDir = new THREE.Vector3(
    wrPos[0] - elPos[0],
    wrPos[1] - elPos[1],
    wrPos[2] - elPos[2],
  ).normalize();

  // Exact orthonormal hand basis aligned directly to `anatomicalContract.ts`:
  //   colY = distally down forearm -> fingers (`~ -Y_world`)
  //   colZ = medially inward toward palm (`~ -sx * X_world`)
  //   colX = colY x colZ (under `mirror = -sx`, `+X_ref` maps strictly to `+Z_world` thumb/index!)
  const colY = armDir.clone();
  const medialHint = new THREE.Vector3(-sx, 0, 0);
  const colZ = medialHint.clone().addScaledVector(colY, -medialHint.dot(colY)).normalize();
  const colX = new THREE.Vector3().crossVectors(colY, colZ).normalize();
  const palmBasis = new THREE.Matrix4().makeBasis(colX, colY, colZ);
  const palmQuat = new THREE.Quaternion().setFromRotationMatrix(palmBasis);
  const palmQuatInv = palmQuat.clone().invert();

  const mirror: 1 | -1 = side === 'L' ? -1 : 1;
  const handR = m.handLengthM * 0.34;
  const breadthX = 0.88 + 0.16 * Math.max(0, contract.params.build - 1.0);
  const breadthZ = 0.68 + 0.14 * Math.max(0, contract.params.build - 1.0);

  const worldToCanonical = (wPos: Vec3): THREE.Vector3 => {
    const rel = new THREE.Vector3(wPos[0] - anchor.x, wPos[1] - anchor.y, wPos[2] - anchor.z).applyQuaternion(
      palmQuatInv,
    );
    rel.x /= breadthX * mirror;
    rel.z /= breadthZ;
    return rel;
  };

  const scaleChain = (c: RefHandChain): [THREE.Vector3, THREE.Vector3, THREE.Vector3] => [
    new THREE.Vector3(...c.root).multiplyScalar(handR),
    new THREE.Vector3(...c.j1).multiplyScalar(handR),
    new THREE.Vector3(...c.tip).multiplyScalar(handR),
  ];

  // Map `REF_HAND_BIND_FINGERS` (`0=Pinky, 1=Ring, 2=Middle, 3=Index`) and thumb directly
  // onto the contract's actual finger bone pivots while preserving palm knuckle socket spacing.
  const fingerOrder = ['Pinky', 'Ring', 'Middle', 'Index'] as const;
  const transforms = new Array<HandLinkTransform | null>(12).fill(null);
  for (let k = 0; k < 4; k++) {
    const [bRoot, bJ1, bTip] = scaleChain(REF_HAND_BIND_FINGERS[k]);
    const fname = fingerOrder[k];
    const wRoot = worldToCanonical(jointMap[`finger${fname}1.${side}`].worldPos);
    const wJ1 = worldToCanonical(jointMap[`finger${fname}2.${side}`].worldPos);
    const wTip = worldToCanonical(jointMap[`finger${fname}Tip.${side}`].worldPos);
    const tRoot = new THREE.Vector3(bRoot.x * 0.88, wRoot.y, wRoot.z);
    const tJ1 = tRoot.clone().add(wJ1).sub(wRoot);
    const tTip = tJ1.clone().add(wTip).sub(wJ1);
    transforms[REF_HAND_LINKS.f0a + k * 2] = computeLinkTransform(bRoot, bJ1, tRoot, tJ1);
    transforms[REF_HAND_LINKS.f0b + k * 2] = computeLinkTransform(bJ1, bTip, tJ1, tTip);
  }
  {
    const [bRoot, bJ1, bTip] = scaleChain(REF_HAND_BIND_THUMB);
    const wRoot = worldToCanonical(jointMap[`fingerThumb1.${side}`].worldPos);
    const wJ1 = worldToCanonical(jointMap[`fingerThumb2.${side}`].worldPos);
    const wTip = worldToCanonical(jointMap[`fingerThumbTip.${side}`].worldPos);
    const tRoot = bRoot.clone().lerp(wRoot, 0.45);
    const tJ1 = tRoot.clone().add(wJ1).sub(wRoot);
    const tTip = tJ1.clone().add(wTip).sub(wJ1);
    transforms[REF_HAND_LINKS.thumbA] = computeLinkTransform(bRoot, bJ1, tRoot, tJ1);
    transforms[REF_HAND_LINKS.thumbB] = computeLinkTransform(bJ1, bTip, tJ1, tTip);
  }

  const foreIdx = boneIdx.get(`foreArm.${side}`) ?? 0;
  const handIdx = boneIdx.get(`hand.${side}`) ?? foreIdx;
  const boneOf: readonly number[] = [
    handIdx,
    foreIdx,
    boneIdx.get(`fingerThumb1.${side}`) ?? handIdx,
    boneIdx.get(`fingerThumb2.${side}`) ?? handIdx,
    boneIdx.get(`fingerPinky1.${side}`) ?? handIdx,
    boneIdx.get(`fingerPinky2.${side}`) ?? handIdx,
    boneIdx.get(`fingerRing1.${side}`) ?? handIdx,
    boneIdx.get(`fingerRing2.${side}`) ?? handIdx,
    boneIdx.get(`fingerMiddle1.${side}`) ?? handIdx,
    boneIdx.get(`fingerMiddle2.${side}`) ?? handIdx,
    boneIdx.get(`fingerIndex1.${side}`) ?? handIdx,
    boneIdx.get(`fingerIndex2.${side}`) ?? handIdx,
  ];

  const isClawed =
    contract.raceSpec.footArchetype === 'clawed_biped' ||
    contract.raceSpec.footArchetype === 'digitigrade_paw';

  const nVerts = REF_HAND_POS.length / 3;
  const base = builder.positions.length / 3;
  const p = new THREE.Vector3();
  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();

  for (let i = 0; i < nVerts; i++) {
    p.set(REF_HAND_POS[i * 3], REF_HAND_POS[i * 3 + 1], REF_HAND_POS[i * 3 + 2]).multiplyScalar(handR);
    const la = REF_HAND_LINK_A[i];
    const lb = REF_HAND_LINK_B[i];
    const w = REF_HAND_WB[i];
    const tA = transforms[la];
    const tB = transforms[lb];
    if (tA) applyHandLink(tA, p, pa);
    else pa.copy(p);
    if (lb === la) pb.copy(pa);
    else if (tB) applyHandLink(tB, p, pb);
    else pb.copy(p);
    pa.lerp(pb, w);

    // Breadth scaling and subtle anatomical hand relief (dorsal knuckles,
    // extensor tendon ridges, palmar thenar/hypothenar cushions, PIP/DIP relief)
    // applied before palmQuat while preserving exact REF_HAND link weights.
    const refNormX = p.x / handR;
    const refNormY = p.y / handR;
    const refNormZ = p.z / handR;
    if (la === 0 && lb === 0 && refNormY > 0.12 && refNormY < 1.38) {
      if (refNormZ < -0.06) {
        // Dorsal hand back: 4 MCP knuckle mounds near y~1.22 + extensor tendon cords
        const mcXs = [-0.76, -0.34, 0.03, 0.51];
        let maxKnuckle = 0;
        let maxTendon = 0;
        const extT = Math.max(0, Math.min(1, (refNormY - 0.18) / 1.05));
        const tendonFan = 0.72 + 0.28 * extT;
        for (let k = 0; k < mcXs.length; k++) {
          const ridge = Math.exp(-Math.pow((refNormX - mcXs[k] * tendonFan) / 0.14, 2));
          const kEnv = Math.exp(-Math.pow((refNormY - (1.22 + (k === 2 ? 0.04 : 0))) / 0.19, 2));
          const tEnv = Math.sin(extT * Math.PI) * 0.65;
          maxKnuckle = Math.max(maxKnuckle, ridge * kEnv);
          maxTendon = Math.max(maxTendon, ridge * tEnv);
        }
        pa.z -= handR * (0.072 * maxKnuckle + 0.032 * maxTendon);
      } else if (refNormZ > -0.02) {
        // Palmar surface: muscular thenar ball under thumb + hypothenar heel cushion
        const thenarPad =
          Math.exp(-Math.pow((refNormX - 0.56) / 0.34, 2)) *
          Math.exp(-Math.pow((refNormY - 0.44) / 0.36, 2));
        const hypothenarPad =
          Math.exp(-Math.pow((refNormX + 0.56) / 0.30, 2)) *
          Math.exp(-Math.pow((refNormY - 0.48) / 0.42, 2));
        const centerHollow =
          Math.exp(-Math.pow(refNormX / 0.34, 2)) *
          Math.exp(-Math.pow((refNormY - 0.68) / 0.32, 2));
        pa.z += handR * (0.068 * thenarPad + 0.052 * hypothenarPad - 0.018 * centerHollow);
      }
    }

    // Center & taper wrist cuff stump (`Z_mid ~ -0.105 * handR`) concentrically
    // inside the distal forearm cylinder so no stump skirt ever protrudes below the wrist.
    if (refNormY < 0.06 && (la === 0 || la === 1)) {
      const wristBlend = Math.min(1, (0.06 - refNormY) / 0.75);
      pa.z += handR * 0.105 * wristBlend;
      pa.x += handR * 0.03 * wristBlend;
      const wristRadScale = 1 - 0.28 * wristBlend;
      pa.x *= wristRadScale;
      pa.z *= wristRadScale;
    }

    pa.x *= breadthX * mirror;
    pa.z *= breadthZ;

    // Anatomical finger shading & knuckle crease depth (actual 3D fingernails
    // and curved raptor talons are appended by `appendSculptedHandNailsAndClaws`
    // weighted strictly 100% to each distal digit bone).
    const isDistal = (la >= 4 && la % 2 === 1) || la === REF_HAND_LINKS.thumbB;
    let col = tintColor(skinRgb, 0.94 + 0.05 * Math.sin(la * 1.3));
    const jointT = 1 - Math.min(1, Math.abs(w - 0.5) * 3);
    if (jointT > 0) col = tintColor(col, 1 - 0.13 * jointT);
    if (!isClawed && isDistal && refNormY > 1.85 && refNormZ < -0.02) {
      col = tintColor(skinRgb, 1.08, 0.05);
    }

    pa.applyQuaternion(palmQuat).add(anchor);

    // Outward normal
    const norm = new THREE.Vector3(REF_HAND_POS[i * 3], 0.1, REF_HAND_POS[i * 3 + 2]).normalize();
    norm.x *= mirror;
    norm.applyQuaternion(palmQuat);

    builder.addVertex(
      [pa.x, pa.y, pa.z],
      [norm.x, norm.y, norm.z],
      [i / nVerts, 0.9],
      col,
      [boneOf[la], boneOf[lb], 0, 0],
      [1 - w, w, 0, 0],
    );
  }

  // Winding parity: Mirrored left hand (mirror = -1) MUST swap triangle indices (0, 2, 1)
  // to avoid inside-out mesh! (Rendering Hall of Shame #1 fix)
  if (mirror < 0) {
    for (let e = 0; e < REF_HAND_IDX.length; e += 3) {
      builder.addTri(base + REF_HAND_IDX[e], base + REF_HAND_IDX[e + 2], base + REF_HAND_IDX[e + 1]);
    }
  } else {
    for (let e = 0; e < REF_HAND_IDX.length; e += 3) {
      builder.addTri(base + REF_HAND_IDX[e], base + REF_HAND_IDX[e + 1], base + REF_HAND_IDX[e + 2]);
    }
  }

  // Append sculpted 3D dorsal fingernail plates (humanoid) or curved 3D talons (clawed)
  // transformed through the identical per-digit `transforms[link]` + `mirror` + `palmQuat`
  // pipeline and weighted 100% strictly to each distal bone (`palmFingertipLeakCount === 0`).
  appendSculptedHandNailsAndClaws(
    builder,
    transforms,
    boneOf,
    handR,
    breadthX,
    breadthZ,
    mirror,
    palmQuat,
    anchor,
    isClawed,
    skinRgb,
    clawRgb,
  );
}

/**
 * Generates 3D convex keratin fingernail plates (`!isClawed`) or curved razor talons
 * (`isClawed`) across all 5 distal digits of a reference hand mesh. Every vertex is
 * authored in raw `REF_HAND` space around the measured dorsal distal skin envelope and
 * pushed through the exact same `applyHandLink -> breadth*mirror -> palmQuat -> anchor`
 * chain with 100% weight on that digit's distal phalanx bone.
 */
function appendSculptedHandNailsAndClaws(
  builder: SkinnedMeshBuilder,
  transforms: ReadonlyArray<HandLinkTransform | null>,
  boneOf: readonly number[],
  handR: number,
  breadthX: number,
  breadthZ: number,
  mirror: 1 | -1,
  palmQuat: THREE.Quaternion,
  anchor: THREE.Vector3,
  isClawed: boolean,
  skinRgb: [number, number, number],
  clawRgb: [number, number, number],
): void {
  const digits: ReadonlyArray<{
    linkIdx: number;
    bind: RefHandChain;
    dorsOffsetR: number;
    halfWidthR: number;
    dorsGuess: Vec3;
  }> = [
    { linkIdx: REF_HAND_LINKS.f0b, bind: REF_HAND_BIND_FINGERS[0], dorsOffsetR: 0.080, halfWidthR: 0.088, dorsGuess: [0, 0, -1] },
    { linkIdx: REF_HAND_LINKS.f1b, bind: REF_HAND_BIND_FINGERS[1], dorsOffsetR: 0.102, halfWidthR: 0.095, dorsGuess: [0, 0, -1] },
    { linkIdx: REF_HAND_LINKS.f2b, bind: REF_HAND_BIND_FINGERS[2], dorsOffsetR: 0.098, halfWidthR: 0.102, dorsGuess: [0, 0, -1] },
    { linkIdx: REF_HAND_LINKS.f3b, bind: REF_HAND_BIND_FINGERS[3], dorsOffsetR: 0.106, halfWidthR: 0.102, dorsGuess: [0, 0, -1] },
    { linkIdx: REF_HAND_LINKS.thumbB, bind: REF_HAND_BIND_THUMB, dorsOffsetR: 0.156, halfWidthR: 0.118, dorsGuess: [0.25, 0.06, -0.97] },
  ];

  const lunulaCol = tintColor(skinRgb, 1.38, 0.05);
  const nailPlateCol = tintColor(skinRgb, 1.24, 0.12);
  const freeEdgeCol = tintColor(skinRgb, 1.42, 0.03);
  const talonBaseCol = tintColor(clawRgb, 0.85, 0.05);
  const talonTipCol = tintColor(clawRgb, 1.18, 0.02);

  const tmpRaw = new THREE.Vector3();
  const tmpOut = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();

  const emitDigitVertex = (
    tf: HandLinkTransform,
    boneIdx: number,
    localRaw: THREE.Vector3,
    localNormal: THREE.Vector3,
    col: [number, number, number],
    uv: [number, number],
  ): number => {
    applyHandLink(tf, localRaw, tmpOut);
    tmpOut.x *= breadthX * mirror;
    tmpOut.z *= breadthZ;
    tmpOut.applyQuaternion(palmQuat).add(anchor);

    tmpNorm.copy(localNormal).applyQuaternion(tf.q);
    tmpNorm.x /= breadthX;
    tmpNorm.z /= breadthZ;
    tmpNorm.x *= mirror;
    tmpNorm.applyQuaternion(palmQuat).normalize();

    return builder.addVertex(
      [tmpOut.x, tmpOut.y, tmpOut.z],
      [tmpNorm.x, tmpNorm.y, tmpNorm.z],
      uv,
      col,
      [boneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
  };

  for (const d of digits) {
    const tf = transforms[d.linkIdx];
    const distalBone = boneOf[d.linkIdx];
    if (!tf || distalBone === undefined) continue;

    const j1 = new THREE.Vector3(...d.bind.j1).multiplyScalar(handR);
    const tip = new THREE.Vector3(...d.bind.tip).multiplyScalar(handR);
    const tangent = tip.clone().sub(j1);
    const segLen = Math.max(1e-5, tangent.length());
    tangent.divideScalar(segLen);

    const dors = new THREE.Vector3(...d.dorsGuess);
    dors.addScaledVector(tangent, -dors.dot(tangent)).normalize();
    const lat = new THREE.Vector3().crossVectors(dors, tangent).normalize();

    const dorsBase = d.dorsOffsetR * handR;
    const halfW = d.halfWidthR * handR;

    if (!isClawed) {
      // 3D curved convex fingernail shell seated onto the dorsal skin bed with
      // tucked proximal cuticle & side nail-folds so edges never float or z-fight.
      const us = [0.34, 0.50, 0.72, 0.91, 1.01];
      const vs = [-1.0, -0.5, 0.0, 0.5, 1.0];
      const grid: number[][] = [];

      for (let r = 0; r < us.length; r++) {
        const u = us[r];
        const isCuticleEdge = r === 0;
        const isFreeEdge = r === us.length - 1;
        const widthTaper = isCuticleEdge ? 0.78 : isFreeEdge ? 0.86 : 1.0;
        const col = u < 0.52 ? lunulaCol : isFreeEdge ? freeEdgeCol : nailPlateCol;
        const row: number[] = [];

        for (let c = 0; c < vs.length; c++) {
          const v = vs[c];
          const isSideFold = Math.abs(v) > 0.95;
          // Convex transverse C-arch + longitudinal slight downward tip bevel
          const arch = Math.cos(v * Math.PI * 0.44) * 0.024 * handR;
          const tuck = (isCuticleEdge ? -0.032 : isSideFold ? -0.026 : isFreeEdge ? -0.008 : 0.010) * handR;
          const height = dorsBase + arch + tuck;

          tmpRaw
            .copy(j1)
            .addScaledVector(tangent, u * segLen)
            .addScaledVector(lat, v * halfW * widthTaper)
            .addScaledVector(dors, height);

          tmpNorm
            .copy(dors)
            .addScaledVector(lat, v * 0.45)
            .addScaledVector(tangent, isFreeEdge ? 0.35 : isCuticleEdge ? -0.25 : 0)
            .normalize();

          row.push(emitDigitVertex(tf, distalBone, tmpRaw, tmpNorm, col, [v * 0.5 + 0.5, u]));
        }
        grid.push(row);
      }

      for (let r = 0; r < grid.length - 1; r++) {
        for (let c = 0; c < grid[r].length - 1; c++) {
          const a = grid[r][c];
          const b = grid[r + 1][c];
          const cc = grid[r + 1][c + 1];
          const dd = grid[r][c + 1];
          if (mirror < 0) {
            builder.addQuad(a, dd, cc, b);
          } else {
            builder.addQuad(a, b, cc, dd);
          }
        }
      }
    } else {
      // 3D curved tapered keratin talon protruding smoothly past the fingertip
      // with sharp ventral hook curvature for clawed beast races.
      const TALON_SEGS = 6;
      const talonSteps: ReadonlyArray<{ u: number; rw: number; rh: number; drop: number; t: number }> = [
        { u: 0.38, rw: halfW * 0.92, rh: handR * 0.068, drop: dorsBase * 0.35, t: 0.0 },
        { u: 0.72, rw: halfW * 0.80, rh: handR * 0.062, drop: dorsBase * 0.42, t: 0.3 },
        { u: 1.12, rw: halfW * 0.52, rh: handR * 0.046, drop: dorsBase * 0.25, t: 0.6 },
        { u: 1.54, rw: halfW * 0.22, rh: handR * 0.024, drop: -handR * 0.09, t: 0.88 },
      ];
      const talonRings: number[][] = [];
      for (const st of talonSteps) {
        const col: [number, number, number] = [
          talonBaseCol[0] * (1 - st.t) + talonTipCol[0] * st.t,
          talonBaseCol[1] * (1 - st.t) + talonTipCol[1] * st.t,
          talonBaseCol[2] * (1 - st.t) + talonTipCol[2] * st.t,
        ];
        const ring: number[] = [];
        for (let s = 0; s < TALON_SEGS; s++) {
          const a = (s / TALON_SEGS) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          tmpRaw
            .copy(j1)
            .addScaledVector(tangent, st.u * segLen)
            .addScaledVector(lat, ca * st.rw)
            .addScaledVector(dors, st.drop - sa * st.rh);
          tmpNorm.copy(lat).multiplyScalar(ca).addScaledVector(dors, -sa).normalize();
          ring.push(emitDigitVertex(tf, distalBone, tmpRaw, tmpNorm, col, [s / TALON_SEGS, st.t]));
        }
        talonRings.push(ring);
      }
      const tipPos = j1
        .clone()
        .addScaledVector(tangent, 1.82 * segLen)
        .addScaledVector(dors, -handR * 0.19);
      const talonTipIdx = emitDigitVertex(tf, distalBone, tipPos, tangent, talonTipCol, [0.5, 1]);

      for (let r = 0; r < talonRings.length - 1; r++) {
        if (mirror < 0) {
          builder.stitchRings(talonRings[r + 1], talonRings[r]);
        } else {
          builder.stitchRings(talonRings[r], talonRings[r + 1]);
        }
      }
      builder.capRing(talonRings[talonRings.length - 1], talonTipIdx, mirror >= 0);
    }
  }
}


function appendLowerLimbsAndFeet(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
  clawRgb: [number, number, number],
): void {
  const { jointMap, measurements: m, raceSpec } = contract;
  const LEG_SEGS = 18;
  const THIGH_ROWS = 9;
  const SHIN_ROWS = 9;

  const hipsIdx = boneIdx.get('hips') ?? 0;
  const isCentaur = contract.bodyPlan === 'centaur';
  const legCoatRgb: [number, number, number] = isCentaur ? hexToRgb('#4a2716') : skinRgb;
  const legStockingRgb: [number, number, number] = isCentaur ? hexToRgb('#1a110d') : skinRgb;

  for (const side of ['L', 'R'] as const) {
    const thIdx = boneIdx.get(`thigh.${side}`) ?? hipsIdx;
    const shIdx = boneIdx.get(`shin.${side}`) ?? thIdx;
    const ftIdx = boneIdx.get(`foot.${side}`) ?? shIdx;
    const toeIdx = boneIdx.get(`toe.${side}`) ?? ftIdx;
    const sx = side === 'L' ? 1 : -1;

    const thPos = jointMap[`thigh.${side}`].worldPos;
    const knPos = jointMap[`shin.${side}`].worldPos;
    const anPos = jointMap[`foot.${side}`].worldPos;

    const legRings: number[][] = [];

    // Hip cap center tucked medially inside the pelvic cavity so the thigh root
    // is completely enclosed inside the pelvis/glutes with zero flat hip shelf!
    const hipCapIdx = builder.addVertex(
      [thPos[0] * 0.55, thPos[1] + m.thighRadiusM * 0.28, thPos[2]],
      [0, 1, 0],
      [0.5, 0],
      tintColor(legCoatRgb, 0.90),
      [hipsIdx, thIdx, 0, 0],
      [0.65, 0.35, 0, 0],
    );

    // Thigh Loft (hip -> knee)
    for (let r = 0; r <= THIGH_ROWS; r++) {
      const u = r / THIGH_ROWS;
      const y = thPos[1] + u * (knPos[1] - thPos[1]);
      const zCenter = thPos[2] + u * (knPos[2] - thPos[2]);
      const hipRootTaper = r === 0 ? 0.86 : r === 1 ? 0.95 : 1.0;
      const bw =
        u < 0.22
          ? blendTwoBones(hipsIdx, thIdx, 0.40 + (u / 0.22) * 0.60)
          : u > 0.82
            ? blendTwoBones(thIdx, shIdx, ((u - 0.82) / 0.18) * 0.48)
            : { bones: [thIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

      const ring: number[] = [];
      for (let s = 0; s < LEG_SEGS; s++) {
        const theta = (s / LEG_SEGS) * Math.PI * 2;
        const sample = sampleBodyCrossSection(
          contract,
          side === 'L' ? 'thighL' : 'thighR',
          u,
          theta,
        );
        ring.push(
          builder.addVertex(
            [thPos[0] + sample.x * hipRootTaper, y, zCenter + sample.z * hipRootTaper],
            [sample.nx, 0, sample.nz],
            [s / LEG_SEGS, u * 0.5],
            tintColor(
              legCoatRgb,
              (0.95 + 0.05 * sample.nz) *
                furMottle(contract, u, s / LEG_SEGS) *
                limbMuscleShade(contract, 'thigh', u, theta) *
                limbCavityShade(
                  contract,
                  Math.max(0, Math.min(1, (-sx * sample.x) / (m.thighRadiusM * 1.2))),
                  u,
                  0.62,
                ),
            ),
            bw.bones,
            bw.weights,
          ),
        );
      }
      legRings.push(ring);
    }

    // Shin Loft (knee -> ankle/hock)
    for (let r = 1; r <= SHIN_ROWS; r++) {
      const u = r / SHIN_ROWS;
      const y = knPos[1] + u * (anPos[1] - knPos[1]);
      const zCenter = knPos[2] + u * (anPos[2] - knPos[2]);
      const bw =
        u < 0.18
          ? blendTwoBones(thIdx, shIdx, 0.52 + (u / 0.18) * 0.48)
          : u > 0.84
            ? blendTwoBones(shIdx, ftIdx, ((u - 0.84) / 0.16) * 0.45)
            : { bones: [shIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };
      const shinCol = isCentaur && u > 0.45 ? legStockingRgb : legCoatRgb;

      const ring: number[] = [];
      for (let s = 0; s < LEG_SEGS; s++) {
        const theta = (s / LEG_SEGS) * Math.PI * 2;
        const sample = sampleBodyCrossSection(
          contract,
          side === 'L' ? 'shinL' : 'shinR',
          u,
          theta,
        );
        ring.push(
          builder.addVertex(
            [anPos[0] + sample.x, y, zCenter + sample.z],
            [sample.nx, 0, sample.nz],
            [s / LEG_SEGS, 0.5 + u * 0.35],
            tintColor(
              shinCol,
              (0.94 + 0.05 * sample.nz) *
                furMottle(contract, u, s / LEG_SEGS) *
                limbMuscleShade(contract, 'shin', u, theta),
            ),
            bw.bones,
            bw.weights,
          ),
        );
      }
      legRings.push(ring);
    }

    builder.capRing(legRings[0], hipCapIdx, true);
    for (let i = 0; i < legRings.length - 1; i++) {
      builder.stitchRings(legRings[i + 1], legRings[i]);
    }

    // Foot / Hoof / Digitigrade Paw Construction down to y = 0
    appendFootGeometry(
      builder,
      contract,
      anPos,
      legRings[legRings.length - 1],
      ftIdx,
      toeIdx,
      raceSpec.footArchetype,
      legStockingRgb,
      clawRgb,
    );
  }

  // Centaur Equine Barrel, Croup, Tail & Hind Legs (`A16`)
  if (contract.bodyPlan === 'centaur' && contract.landmarks.centaur) {
    appendCentaurEquineBody(builder, contract, boneIdx, skinRgb, clawRgb);
  } else if (contract.raceSpec.tailArchetype !== 'none' && contract.params.tailLength > 0.05) {
    appendTailGeometry(builder, contract, boneIdx, skinRgb);
  }
}

function appendFootGeometry(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  anklePos: Vec3,
  ankleRing: number[],
  footBoneIdx: number,
  toeBoneIdx: number,
  archetype: AnatomicalContract['raceSpec']['footArchetype'],
  skinRgb: [number, number, number],
  clawRgb: [number, number, number],
): void {
  const { measurements: m } = contract;
  const n = ankleRing.length;
  // A horse's forehoof should match its hind hoof. A human heel-to-toe
  // measurement here produced a long flat foot ahead of each front leg.
  const footLen = contract.bodyPlan === 'centaur' ? m.ankleRadiusM * 1.65 : m.footLengthM;
  const footHalfW = m.footWidthM * 0.52;
  const anX = anklePos[0];
  const anY = anklePos[1];
  const anZ = anklePos[2];
  const isLeft = anX > 0;
  const sx = isLeft ? 1 : -1;

  const isHoof = archetype === 'cloven_hoof';
  const isBeastClaw = archetype === 'clawed_biped' || archetype === 'digitigrade_paw';
  const footCol = isHoof ? hexToRgb('#2b2420') : skinRgb;
  const soleTint: [number, number, number] = [0.16, 0.15, 0.15];

  // Loft 5 cross-sectional rings from ankle down to grounded rim (y = 0.002m)
  const footRings: number[][] = [];
  const FOOT_ROWS = 5;

  for (let r = 1; r <= FOOT_ROWS; r++) {
    const u = r / FOOT_ROWS;
    const y = anY * (1 - u) + 0.002 * u;
    const ring: number[] = [];

    // Skin weight interpolation: ankle region is footBoneIdx; distal ball/toes blend with toeBoneIdx
    const bw =
      u > 0.50
        ? blendTwoBones(footBoneIdx, toeBoneIdx, ((u - 0.50) / 0.50) * 0.85)
        : { bones: [footBoneIdx, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number] };

    for (let s = 0; s < n; s++) {
      const theta = (s / n) * Math.PI * 2;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      // Normalized medial-to-lateral coordinate: +1 is maximally MEDIAL (Big toe), -1 is LATERAL (Little toe)
      const mCoord = -sx * c;

      let px = anX;
      let pz = anZ;
      let col = footCol;
      let liftY = 0;

      if (isHoof) {
        // ====================================================================
        // CLOVEN HOOF (Minotaur, Satyr):
        // Flared coronet band -> Deep anterior vertical cleft splitting
        // medial and lateral claws -> Steep dark horn wall (#2b2420).
        // ====================================================================
        const pasternSlopeZ = u * footLen * 0.38;
        const hoofFlare = 1.0 + 0.28 * Math.pow(u, 1.3);
        const rearBulbZ = sn < 0 ? sn * footLen * 0.20 * u : 0;
        const frontToeZ = sn > 0 ? sn * footLen * (0.34 + 0.38 * u) : 0;

        // Deep median cleft splitting hoof into medial & lateral claws
        const isAnteriorCleft = sn > 0.15 && Math.abs(mCoord) < 0.28;
        const frontCleft = isAnteriorCleft ? Math.cos((mCoord / 0.28) * Math.PI * 0.5) * 0.42 * u : 0;
        const isPosteriorCleft = sn < -0.25 && Math.abs(mCoord) < 0.22;
        const rearCleft = isPosteriorCleft ? Math.cos((mCoord / 0.22) * Math.PI * 0.5) * 0.32 * u : 0;
        const cleftTuck = 1.0 - frontCleft - rearCleft;

        px = anX + c * footHalfW * hoofFlare * (sn > 0 ? 1.08 : 0.92) * cleftTuck;
        pz = anZ + pasternSlopeZ + frontToeZ + rearBulbZ;
        col = u < 0.30 ? skinRgb : tintColor(hexToRgb('#2b2420'), 0.75 + 0.25 * u, 0.12);

      } else if (isBeastClaw) {
        // ====================================================================
        // CLAWED BIPED / DIGITIGRADE (Dragonborn, Tabaxi, Lizardfolk):
        // Sloping metatarsus -> Plantar heel pad -> 3 heavy grasping talons!
        // ====================================================================
        const metatarsusZ = u * footLen * 0.34;
        const heelBulb = sn < 0 ? sn * footLen * 0.26 * Math.sin(u * Math.PI * 0.6) : 0;
        const ballWidth = 1.0 + (u > 0.4 ? 0.25 * Math.sin(((u - 0.4) / 0.6) * Math.PI) : 0);

        // 3 heavy forward clawed digit lobes (Inner at mCoord ~ 0.5, Center at 0, Outer at -0.5)
        let digitReach = sn > 0 ? sn * footLen * (0.32 + 0.52 * u) : 0;
        if (sn > 0.30 && u > 0.55) {
          const clawLobe = Math.max(0, Math.sin(mCoord * Math.PI * 1.5 + Math.PI * 0.5));
          digitReach += clawLobe * footLen * 0.24 * (u - 0.55);
        }

        px = anX + c * footHalfW * ballWidth * (sn > 0 ? 1.14 : 0.88);
        pz = anZ + metatarsusZ + digitReach + heelBulb;
        col = sn > 0.45 && u > 0.75 ? clawRgb : tintColor(footCol, 0.88 + 0.10 * sn, 0.16);

      } else {
        // ====================================================================
        // HUMANOID PLANTIGRADE (Human, Elf, Dwarf, Orc, Halfling, Gnome):
        // Calcaneal heel projecting backwards + Medial longitudinal arch
        // + Broad metatarsal ball + 5 Sculpted Toes on anterior rim!
        // ====================================================================
        const heelBackwardZ = sn < 0 ? sn * footLen * 0.30 * Math.pow(u, 0.72) : 0;
        let instepForwardZ = sn > 0 ? sn * footLen * (0.22 + 0.56 * u) : 0;
        const ballSwell = 1.0 + (u > 0.35 ? 0.24 * Math.sin(((u - 0.35) / 0.65) * Math.PI) : 0);

        // Medial longitudinal arch: lifts inside edge of mid-foot 10-12mm off ground
        const isMedialSide = mCoord > 0;
        if (isMedialSide && u > 0.30 && u < 0.90) {
          liftY = Math.sin(((u - 0.30) / 0.60) * Math.PI) * anY * 0.14 * mCoord;
        }

        // 5 Distinct Sculpted Toes on anterior rim (sn > 0.25, u > 0.60):
        // Hallux (Big toe, mCoord in [0.45, 1.0], peak 0.72)
        // 2nd toe (mCoord in [0.10, 0.45], peak 0.26)
        // 3rd toe (mCoord in [-0.25, 0.10], peak -0.08)
        // 4th toe (mCoord in [-0.60, -0.25], peak -0.42)
        // 5th toe (mCoord in [-1.0, -0.60], peak -0.80)
        let toeNail = false;
        if (sn > 0.25 && u > 0.55) {
          const toeProgress = (u - 0.55) / 0.45;
          let toeLobe = 0;
          if (mCoord >= 0.45) {
            // Hallux (Big toe) - widest, reaches furthest
            toeLobe = Math.sin(((mCoord - 0.45) / 0.55) * Math.PI) * 1.08;
          } else if (mCoord >= 0.10) {
            // Index toe
            toeLobe = Math.sin(((mCoord - 0.10) / 0.35) * Math.PI) * 1.04;
          } else if (mCoord >= -0.25) {
            // Middle toe
            toeLobe = Math.sin(((mCoord + 0.25) / 0.35) * Math.PI) * 0.98;
          } else if (mCoord >= -0.60) {
            // Ring toe
            toeLobe = Math.sin(((mCoord + 0.60) / 0.35) * Math.PI) * 0.92;
          } else {
            // Little toe
            toeLobe = Math.sin(((mCoord + 1.0) / 0.40) * Math.PI) * 0.85;
          }
          instepForwardZ += toeLobe * footLen * 0.16 * toeProgress;
          // Toenail plate: pale wash on the upper-front face of each toe
          // (top ring of the toe zone, anterior aspect).
          if (sn > 0.5 && u < 0.72 && toeLobe > 0.3) toeNail = true;
        }

        px = anX + c * footHalfW * ballSwell * (sn > 0 ? 1.08 : 0.90);
        pz = anZ + instepForwardZ + heelBackwardZ;
        col = tintColor(footCol, 0.92 + 0.06 * sn);
        if (toeNail) col = tintColor(footCol, 1.24, 0.08);
      }

      ring.push(
        builder.addVertex(
          [px, y + liftY, pz],
          [c, u > 0.8 ? -0.32 : 0.16, sn],
          [s / n, 0.85 + u * 0.15],
          col,
          bw.bones,
          bw.weights,
        ),
      );
    }
    footRings.push(ring);
  }

  // ==========================================================================
  // SCULPTED PLANTAR SOLE (Viewed from below - no more flat red oval stamps!)
  // Calcaneal heel pad + Metatarsal ball pad + Grounded leather sole tint
  // ==========================================================================
  const soleRing = footRings[footRings.length - 1];

  // Multi-point anatomical sole plate:
  // Heel pad center (posterior)
  const heelCenterIdx = builder.addVertex(
    [anX, 0.002, anZ - footLen * 0.18],
    [0, -1, 0],
    [0.5, 0.95],
    soleTint,
    [footBoneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  // Ball of foot center (anterior)
  const ballCenterIdx = builder.addVertex(
    [anX, 0.002, anZ + footLen * 0.34],
    [0, -1, 0],
    [0.5, 1],
    soleTint,
    [toeBoneIdx, footBoneIdx, 0, 0],
    [0.85, 0.15, 0, 0],
  );

  // Stitch lofted foot rings
  builder.stitchRings(footRings[0], ankleRing);
  for (let i = 0; i < footRings.length - 1; i++) {
    builder.stitchRings(footRings[i + 1], footRings[i]);
  }

  // Cap posterior half of sole ring to heelCenterIdx, and anterior half to ballCenterIdx!
  // This creates a multi-cusp contoured sole with heel pad and metatarsal ball cushion!
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const theta = (i / n) * Math.PI * 2;
    const sn = Math.sin(theta);
    const center = sn < 0.10 ? heelCenterIdx : ballCenterIdx;
    builder.addTri(soleRing[next], center, soleRing[i]);
  }
  // Bridge between heel pad and ball pad
  builder.addTri(heelCenterIdx, ballCenterIdx, soleRing[0]);
  builder.addTri(heelCenterIdx, soleRing[Math.floor(n / 2)], ballCenterIdx);

  // Beast paw pads — rounded plantar cushions under heel, metacarpals and toes.
  if (isBeastClaw) {
    const padRgb: [number, number, number] = hexToRgb('#6e5148');
    const pads: Array<{
      x: number;
      z: number;
      r: number;
      bones: [number, number, number, number];
      weights: [number, number, number, number];
    }> = [
      // Heel cushion
      {
        x: anX,
        z: anZ - footLen * 0.20,
        r: footLen * 0.095,
        bones: [footBoneIdx, 0, 0, 0],
        weights: [1, 0, 0, 0],
      },
      // Central metacarpal pad
      {
        x: anX,
        z: anZ + footLen * 0.30,
        r: footLen * 0.10,
        bones: [toeBoneIdx, footBoneIdx, 0, 0],
        weights: [0.7, 0.3, 0, 0],
      },
      // Lateral toe pads (medial / lateral)
      {
        x: anX + footHalfW * 0.85,
        z: anZ + footLen * 0.55,
        r: footLen * 0.072,
        bones: [toeBoneIdx, footBoneIdx, 0, 0],
        weights: [0.85, 0.15, 0, 0],
      },
      {
        x: anX - footHalfW * 0.85,
        z: anZ + footLen * 0.55,
        r: footLen * 0.072,
        bones: [toeBoneIdx, footBoneIdx, 0, 0],
        weights: [0.85, 0.15, 0, 0],
      },
    ];
    const PAD_SEGS = 8;
    for (const pad of pads) {
      // Two rings: embedded neck ring higher/narrower, wide rim ring lower.
      const neckRing: number[] = [];
      const rimRing: number[] = [];
      for (let s = 0; s < PAD_SEGS; s++) {
        const a = (s / PAD_SEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        neckRing.push(
          builder.addVertex(
            [pad.x + ca * pad.r * 0.55, 0.0062, pad.z + sa * pad.r * 0.5],
            [ca, -0.4, sa],
            [s / PAD_SEGS, 0],
            tintColor(padRgb, 0.9),
            pad.bones,
            pad.weights,
          ),
        );
        rimRing.push(
          builder.addVertex(
            [pad.x + ca * pad.r, 0.0038, pad.z + sa * pad.r * 0.92],
            [ca, -0.9, sa],
            [s / PAD_SEGS, 1],
            tintColor(padRgb, 1.05, 0.08),
            pad.bones,
            pad.weights,
          ),
        );
      }
      const apexIdx = builder.addVertex(
        [pad.x, 0.0006, pad.z],
        [0, -1, 0],
        [0.5, 0.5],
        tintColor(padRgb, 0.8),
        pad.bones,
        pad.weights,
      );
      builder.stitchRings(rimRing, neckRing);
      builder.capRing(rimRing, apexIdx, false);
    }

    // Three curved talons at the toe-lobe tips — real geometry, not just tint.
    appendBeastTalons(
      builder,
      anX,
      anZ,
      footLen,
      footHalfW,
      sx,
      footBoneIdx,
      toeBoneIdx,
      clawRgb,
    );
  }
}

// Curved keratin talons for clawed_biped / digitigrade_paw feet: three
// tapered tubes rooted inside the toe lobes, arcing forward and down.
function appendBeastTalons(
  builder: SkinnedMeshBuilder,
  anX: number,
  anZ: number,
  footLen: number,
  footHalfW: number,
  sx: number,
  footBoneIdx: number,
  toeBoneIdx: number,
  clawRgb: [number, number, number],
): void {
  const talonLen = footLen * 0.18;
  const r0 = footLen * 0.048;
  const STATIONS = 6;
  const SEGS = 6;
  const toeW: [number, number, number, number] = [toeBoneIdx, footBoneIdx, 0, 0];
  const toeWt: [number, number, number, number] = [0.82, 0.18, 0, 0];

  for (const mCoordT of [0.55, 0.0, -0.55]) {
    const driftX = (-sx * mCoordT) * talonLen * 0.12;
    const base: Vec3 = [
      anX + (-sx * mCoordT) * footHalfW * 1.0,
      0.016,
      anZ + footLen * 1.02,
    ];
    const stations: Vec3[] = [];
    for (let i = 0; i < STATIONS; i++) {
      const t = i / (STATIONS - 1);
      stations.push([
        base[0] + driftX * t,
        base[1] - 0.012 * Math.pow(t, 1.6),
        base[2] + talonLen * t,
      ]);
    }
    const rings: number[][] = [];
    for (let i = 0; i < STATIONS; i++) {
      const t = i / (STATIONS - 1);
      const p = stations[i];
      const pn = stations[Math.min(STATIONS - 1, i + 1)];
      const pp = stations[Math.max(0, i - 1)];
      let tx = pn[0] - pp[0];
      let ty = pn[1] - pp[1];
      let tz = pn[2] - pp[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      const helper: Vec3 = Math.abs(ty) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let ux = ty * helper[2] - tz * helper[1];
      let uy = tz * helper[0] - tx * helper[2];
      let uz = tx * helper[1] - ty * helper[0];
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul;
      uy /= ul;
      uz /= ul;
      const vx = ty * uz - tz * uy;
      const vy = tz * ux - tx * uz;
      const vz = tx * uy - ty * ux;
      const rr = r0 * Math.pow(1 - t, 0.72) + 0.0004;
      const ring: number[] = [];
      for (let s = 0; s < SEGS; s++) {
        const a = (s / SEGS) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const ox = ux * ca * rr + vx * sa * rr * 0.8;
        const oy = uy * ca * rr + vy * sa * rr * 0.8;
        const oz = uz * ca * rr + vz * sa * rr * 0.8;
        const nl = Math.hypot(ox, oy, oz) || 1;
        ring.push(
          builder.addVertex(
            [p[0] + ox, Math.max(0.0012, p[1] + oy), p[2] + oz],
            [ox / nl, oy / nl, oz / nl],
            [t, s / SEGS],
            tintColor(clawRgb, 0.78 + 0.34 * t, 0.05),
            toeW,
            toeWt,
          ),
        );
      }
      rings.push(ring);
    }
    const tip = stations[STATIONS - 1];
    const tipIdx = builder.addVertex(
      [tip[0] + driftX * 0.15, Math.max(0.0012, tip[1] - 0.004), tip[2] + talonLen * 0.06],
      [0, -0.45, 0.89],
      [1, 0.5],
      tintColor(clawRgb, 1.12, 0.05),
      toeW,
      toeWt,
    );
    for (let i = 0; i < rings.length - 1; i++) {
      builder.stitchRings(rings[i], rings[i + 1]);
    }
    builder.capRing(rings[rings.length - 1], tipIdx, true);
    // Root end stays open — embedded inside the toe lobe.
  }
}

function appendTailGeometry(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  skinRgb: [number, number, number],
): void {
  const { jointMap, measurements: m } = contract;
  const t1 = jointMap['tail.1']?.worldPos;
  const t2 = jointMap['tail.2']?.worldPos;
  const t3 = jointMap['tail.3']?.worldPos;
  if (!t1 || !t2 || !t3) return;

  const b1 = boneIdx.get('tail.1') ?? 0;
  const b2 = boneIdx.get('tail.2') ?? b1;
  const b3 = boneIdx.get('tail.3') ?? b2;

  const baseR =
    contract.raceSpec.tailArchetype === 'draconic_heavy'
      ? m.heightM * 0.048
      : m.heightM * 0.026;
  const SEGS = 10;
  const pts: Array<{ pos: Vec3; r: number; bIdx: number }> = [
    { pos: t1, r: baseR, bIdx: b1 },
    { pos: [(t1[0] + t2[0]) * 0.5, (t1[1] + t2[1]) * 0.5, (t1[2] + t2[2]) * 0.5], r: baseR * 0.80, bIdx: b1 },
    { pos: t2, r: baseR * 0.62, bIdx: b2 },
    { pos: [(t2[0] + t3[0]) * 0.5, (t2[1] + t3[1]) * 0.5, (t2[2] + t3[2]) * 0.5], r: baseR * 0.45, bIdx: b2 },
    { pos: t3, r: baseR * 0.28, bIdx: b3 },
  ];

  const rings: number[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      ring.push(
        builder.addVertex(
          [pt.pos[0] + nx * pt.r, pt.pos[1] + ny * pt.r, pt.pos[2]],
          [nx, ny, -0.2],
          [s / SEGS, i / pts.length],
          tintColor(skinRgb, 0.90 - 0.10 * (i / pts.length)),
          [pt.bIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    rings.push(ring);
  }
  const tipIdx = builder.addVertex(
    [t3[0], t3[1] - baseR * 0.6, t3[2] - baseR * 1.4],
    [0, -0.3, -1],
    [0.5, 1],
    tintColor(skinRgb, 0.72),
    [b3, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < rings.length - 1; i++) {
    builder.stitchRings(rings[i], rings[i + 1]);
  }
  builder.capRing(rings[rings.length - 1], tipIdx, true);

  // Tip ornament: feline whip gets a dark fur tuft, tiefling/draconic get a spade.
  const tipBase: Vec3 = [t3[0], t3[1] - baseR * 0.6, t3[2] - baseR * 1.4];
  const dl = Math.hypot(0, -0.6 * baseR, -1.4 * baseR) || 1;
  const tipDir: Vec3 = [0, (-0.6 * baseR) / dl, (-1.4 * baseR) / dl];
  appendTailTip(builder, tipBase, tipDir, contract.raceSpec.tailArchetype, baseR, b3, skinRgb);
}

function appendTailTip(
  builder: SkinnedMeshBuilder,
  tipBase: Vec3,
  dir: Vec3,
  archetype: string,
  r0: number,
  boneIdx: number,
  skinRgb: [number, number, number],
): void {
  const isTuft = archetype === 'feline_whip';
  const isSpade = archetype === 'tiefling_tapered' || archetype === 'draconic_heavy';
  if (!isTuft && !isSpade) return;

  if (isTuft) {
    // Fuzzy pom-pom: small squashed ellipsoid in a darker guard-hair tone.
    const c: Vec3 = [
      tipBase[0] + dir[0] * r0 * 0.9,
      tipBase[1] + dir[1] * r0 * 0.9,
      tipBase[2] + dir[2] * r0 * 0.9,
    ];
    const rx = r0 * 1.2;
    const ry = r0 * 0.85;
    const rz = r0 * 1.2;
    const tuftRgb = tintColor(skinRgb, 0.5, 0.12);
    const SEGS = 8;
    const RINGS = 3;
    const tRings: number[][] = [];
    for (let r = 0; r <= RINGS; r++) {
      const phi = (r / RINGS) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const ring: number[] = [];
      for (let s = 0; s < SEGS; s++) {
        const a = (s / SEGS) * Math.PI * 2;
        ring.push(
          builder.addVertex(
            [c[0] + sinP * Math.cos(a) * rx, c[1] + cosP * ry, c[2] + sinP * Math.sin(a) * rz],
            [Math.cos(a) * sinP, cosP, Math.sin(a) * sinP],
            [s / SEGS, r / RINGS],
            tuftRgb,
            [boneIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      tRings.push(ring);
    }
    const tp = builder.addVertex(
      [c[0], c[1] + ry, c[2]],
      [0, 1, 0],
      [0.5, 0],
      tuftRgb,
      [boneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    const bt = builder.addVertex(
      [c[0], c[1] - ry, c[2]],
      [0, -1, 0],
      [0.5, 1],
      tuftRgb,
      [boneIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(tRings[0], tp, true);
    for (let i = 0; i < tRings.length - 1; i++) builder.stitchRings(tRings[i], tRings[i + 1]);
    builder.capRing(tRings[tRings.length - 1], bt, false);
    return;
  }

  // Spade/arrowhead: flattened blade widening mid-length then point.
  const spadeRgb = tintColor(skinRgb, archetype === 'draconic_heavy' ? 0.62 : 0.78, -0.04);
  const stations = [
    { d: 0.35, r: r0 * 0.45 },
    { d: 1.15, r: r0 * 1.0 },
    { d: 1.75, r: r0 * 0.55 },
  ];
  const sRings: number[][] = [];
  const SEGS = 8;
  for (const st of stations) {
    const cx = tipBase[0] + dir[0] * r0 * st.d;
    const cy = tipBase[1] + dir[1] * r0 * st.d;
    const cz = tipBase[2] + dir[2] * r0 * st.d;
    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      ring.push(
        builder.addVertex(
          [cx + Math.cos(a) * st.r, cy + Math.sin(a) * st.r * 0.42, cz],
          [Math.cos(a), Math.sin(a) * 0.4, 0.2],
          [s / SEGS, st.d / 1.75],
          spadeRgb,
          [boneIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    sRings.push(ring);
  }
  const apex: Vec3 = [
    tipBase[0] + dir[0] * r0 * 2.5,
    tipBase[1] + dir[1] * r0 * 2.5,
    tipBase[2] + dir[2] * r0 * 2.5,
  ];
  const apexIdx = builder.addVertex(apex, dir, [0.5, 1], tintColor(spadeRgb, 0.9), [boneIdx, 0, 0, 0], [1, 0, 0, 0]);
  const rootIdx = builder.addVertex(
    [tipBase[0] + dir[0] * r0 * 0.1, tipBase[1] + dir[1] * r0 * 0.1, tipBase[2] + dir[2] * r0 * 0.1],
    [-dir[0], -dir[1], -dir[2]],
    [0.5, 0],
    tintColor(spadeRgb, 0.85),
    [boneIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  builder.capRing(sRings[0], rootIdx, false);
  for (let i = 0; i < sRings.length - 1; i++) builder.stitchRings(sRings[i], sRings[i + 1]);
  builder.capRing(sRings[sRings.length - 1], apexIdx, true);
}

function appendCentaurEquineBody(
  builder: SkinnedMeshBuilder,
  contract: AnatomicalContract,
  boneIdx: Map<string, number>,
  _skinRgb: [number, number, number],
  hoofRgb: [number, number, number],
): void {
  const c = contract.landmarks.centaur!;
  const hipsIdx = boneIdx.get('hips') ?? 0;
  const barrelIdx = boneIdx.get('equineBarrel') ?? hipsIdx;
  const croupIdx = boneIdx.get('equineCroup') ?? barrelIdx;
  const { jointMap, measurements: m } = contract;

  // Distinct rich dark bay/chestnut equine coat & dark mane/tail/fetlock shading
  const coatRgb: [number, number, number] = hexToRgb('#4a2716');
  const darkPointRgb: [number, number, number] = hexToRgb('#1a110d');
  const SEGS = 24;
  const ROWS = 12;
  const barrelRings: number[][] = [];

  const anteriorCap = builder.addVertex(
    [0, c.withers[1] - m.heightM * 0.015, c.withers[2] + m.hipDepthM * 0.48],
    [0, 0.2, 1],
    [0.5, 0],
    coatRgb,
    [hipsIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );

  for (let r = 0; r <= ROWS; r++) {
    const u = r / ROWS;
    const z = (c.withers[2] + m.hipDepthM * 0.35) * (1 - u) + c.croup[2] * u;
    // Equine swayback & rounded croup arch
    const swayY =
      (1 - u) * m.heightM * 0.025 +
      Math.sin(u * Math.PI) * -m.heightM * 0.018 +
      Math.sin(u * Math.PI * 2) * m.heightM * 0.010;
    const yCenter = c.barrelCenter[1] + swayY;
    const endTaper = u < 0.12 ? 0.84 + (u / 0.12) * 0.16 : u > 0.85 ? 1.0 - ((u - 0.85) / 0.15) * 0.28 : 1.0;

    const bw =
      u < 0.45
        ? blendTwoBones(hipsIdx, barrelIdx, u / 0.45)
        : blendTwoBones(barrelIdx, croupIdx, (u - 0.45) / 0.55);

    const ring: number[] = [];
    for (let s = 0; s < SEGS; s++) {
      const a = (s / SEGS) * Math.PI * 2;
      const sample = sampleBodyCrossSection(contract, 'centaurBarrel', u, a);
      const isDorsalStripe = Math.sin(a) > 0.85 && Math.abs(Math.cos(a)) < 0.18;
      const vCol = isDorsalStripe ? darkPointRgb : tintColor(coatRgb, 0.88 + 0.12 * sample.nz);
      ring.push(
        builder.addVertex(
          [sample.x * endTaper, yCenter + sample.z * 0.88 * endTaper, z],
          [sample.nx, sample.nz, 0],
          [s / SEGS, u],
          vCol,
          bw.bones,
          bw.weights,
        ),
      );
    }
    barrelRings.push(ring);
  }
  const croupCap = builder.addVertex(
    [0, c.barrelCenter[1], c.croup[2] - m.heightM * 0.07],
    [0, 0, -1],
    [0.5, 1],
    tintColor(coatRgb, 0.82),
    [croupIdx, 0, 0, 0],
    [1, 0, 0, 0],
  );
  // Outward (+X/+Y/+Z) CCW winding for `(cos(a), sin(a), z(u))` advancing from +Z to -Z
  builder.capRing(barrelRings[0], anteriorCap, false);
  for (let i = 0; i < barrelRings.length - 1; i++) {
    builder.stitchRings(barrelRings[i], barrelRings[i + 1]);
  }
  builder.capRing(barrelRings[barrelRings.length - 1], croupCap, true);

  // Muscular Hind Equine Quarters (`hindThigh` -> `hindShin` -> `hindFoot` -> `hindHoof`)
  // Top ring is tucked medially into the croup and capped so there are never open cylinder tops!
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const htIdx = boneIdx.get(`hindThigh.${side}`) ?? croupIdx;
    const hsIdx = boneIdx.get(`hindShin.${side}`) ?? htIdx;
    const hfIdx = boneIdx.get(`hindFoot.${side}`) ?? hsIdx;
    const hhIdx = boneIdx.get(`hindHoof.${side}`) ?? hfIdx;

    const p0 = jointMap[`hindThigh.${side}`].worldPos;
    const p1 = jointMap[`hindShin.${side}`].worldPos;
    const p2 = jointMap[`hindFoot.${side}`].worldPos;
    const p3 = jointMap[`hindHoof.${side}`].worldPos;

    const haunchRoot: Vec3 = [p0[0] * 0.68, p0[1] + m.thighRadiusM * 0.45, p0[2] + m.thighRadiusM * 0.25];
    const haunchCap = builder.addVertex(
      [haunchRoot[0] - sx * m.thighRadiusM * 0.4, haunchRoot[1] + m.thighRadiusM * 0.25, haunchRoot[2]],
      [0, 1, 0],
      [0.5, 0],
      coatRgb,
      [croupIdx, htIdx, 0, 0],
      [0.6, 0.4, 0, 0],
    );

    const stations: Array<{ pos: Vec3; rx: number; rz: number; bIdx: number; col: [number, number, number] }> = [
      { pos: haunchRoot, rx: m.thighRadiusM * 1.18, rz: m.thighRadiusM * 1.45, bIdx: croupIdx, col: coatRgb },
      { pos: [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5], rx: m.thighRadiusM * 1.05, rz: m.thighRadiusM * 1.25, bIdx: htIdx, col: coatRgb },
      { pos: p1, rx: m.kneeRadiusM * 1.12, rz: m.kneeRadiusM * 1.22, bIdx: hsIdx, col: coatRgb },
      { pos: [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5], rx: m.calfRadiusM * 0.88, rz: m.calfRadiusM * 0.98, bIdx: hsIdx, col: tintColor(coatRgb, 0.72) },
      { pos: p2, rx: m.ankleRadiusM * 0.96, rz: m.ankleRadiusM * 1.06, bIdx: hfIdx, col: darkPointRgb },
      { pos: [p3[0], m.heightM * 0.025, p3[2]], rx: m.ankleRadiusM * 1.08, rz: m.ankleRadiusM * 1.18, bIdx: hhIdx, col: darkPointRgb },
      { pos: [p3[0], 0.002, p3[2] + m.ankleRadiusM * 0.2], rx: m.ankleRadiusM * 1.28, rz: m.ankleRadiusM * 1.38, bIdx: hhIdx, col: hoofRgb },
    ];

    const hRings: number[][] = [];
    for (let st = 0; st < stations.length; st++) {
      const spec = stations[st];
      const ring: number[] = [];
      for (let s = 0; s < 14; s++) {
        const a = (s / 14) * Math.PI * 2;
        ring.push(
          builder.addVertex(
            [spec.pos[0] + Math.cos(a) * spec.rx, spec.pos[1], spec.pos[2] + Math.sin(a) * spec.rz],
            [Math.cos(a), 0, Math.sin(a)],
            [s / 14, st / (stations.length - 1)],
            spec.col,
            [spec.bIdx, 0, 0, 0],
            [1, 0, 0, 0],
          ),
        );
      }
      hRings.push(ring);
    }
    const hoofSoleIdx = builder.addVertex(
      [p3[0], 0, p3[2]],
      [0, -1, 0],
      [0.5, 1],
      hoofRgb,
      [hhIdx, 0, 0, 0],
      [1, 0, 0, 0],
    );
    builder.capRing(hRings[0], haunchCap, true);
    for (let i = 0; i < hRings.length - 1; i++) {
      builder.stitchRings(hRings[i + 1], hRings[i]);
    }
    builder.capRing(hRings[hRings.length - 1], hoofSoleIdx, false);
  }

  // Flowing Horse Tail Arching Out and Draping Naturally Downward Behind the Hocks
  const t1 = boneIdx.get('tail.1') ?? croupIdx;
  const t2 = boneIdx.get('tail.2') ?? t1;
  const t3 = boneIdx.get('tail.3') ?? t2;
  const tailDock: Vec3 = [0, c.croup[1] + m.heightM * 0.02, c.croup[2] - m.heightM * 0.04];
  const tailLen = m.heightM * 0.42;
  const T_STEPS = 7;
  const T_SEGS = 10;
  const tailRings: number[][] = [];
  for (let i = 0; i <= T_STEPS; i++) {
    const t = i / T_STEPS;
    // Arches slightly backward at the dock, then cascades vertically downward (-Y) with full horsehair plume
    const ty = tailDock[1] + m.heightM * 0.025 * Math.sin(t * Math.PI * 0.4) - tailLen * Math.pow(t, 1.15);
    const tz = tailDock[2] - m.heightM * 0.09 * Math.sin(t * Math.PI * 0.65) - m.heightM * 0.04 * t;
    const plumeR = m.heightM * (0.022 + 0.028 * Math.sin(t * Math.PI * 0.85)) * (1 - 0.55 * Math.pow(t, 2));
    const bIdx = t < 0.35 ? t1 : t < 0.7 ? t2 : t3;
    const ring: number[] = [];
    for (let s = 0; s < T_SEGS; s++) {
      const a = (s / T_SEGS) * Math.PI * 2;
      const fluting = 1 + 0.10 * Math.cos(a * 5);
      ring.push(
        builder.addVertex(
          [Math.cos(a) * plumeR * fluting, ty, tz + Math.sin(a) * plumeR * fluting],
          [Math.cos(a), -0.15, Math.sin(a)],
          [s / T_SEGS, t],
          tintColor(darkPointRgb, 0.85 + 0.15 * Math.sin(a)),
          [bIdx, 0, 0, 0],
          [1, 0, 0, 0],
        ),
      );
    }
    tailRings.push(ring);
  }
  const tailTip = builder.addVertex(
    [0, tailDock[1] - tailLen * 1.06, tailDock[2] - m.heightM * 0.09],
    [0, -1, 0],
    [0.5, 1],
    darkPointRgb,
    [t3, 0, 0, 0],
    [1, 0, 0, 0],
  );
  for (let i = 0; i < tailRings.length - 1; i++) {
    builder.stitchRings(tailRings[i + 1], tailRings[i]);
  }
  builder.capRing(tailRings[tailRings.length - 1], tailTip, false);
}

// ============================================================================
// PUBLIC ASSEMBLY ENTRY POINT
// ============================================================================

/**
 * Generates the complete rigged & skinned procedural body (`CharacterBodyAssembly`)
 * from an `AnatomicalContract` and optional palette colors, using grounded
 * stylized PBR materials (Valheim / BG3-inspired subsurface-warm skin or
 * construct metallic finish, zero painted-on clothes).
 */
export function buildCharacterBody(
  contract: AnatomicalContract,
  paletteOverrides: Partial<BodyPaletteColors> = {},
  section: 'whole' | 'equine' = 'whole',
): CharacterBodyAssembly {
  if (section === 'equine' && contract.bodyPlan !== 'centaur') throw Error('Equine section requires centaur anatomy');
  const rig = buildCharacterSkeleton(contract);
  const builder = new SkinnedMeshBuilder();

  const palette: BodyPaletteColors = {
    skinHex: paletteOverrides.skinHex || contract.resolvedSkinHex || contract.raceSpec.defaultSkinHex,
    eyeIrisHex: paletteOverrides.eyeIrisHex || '#4a7a9c',
    hairHex: paletteOverrides.hairHex || '#4b3322',
    hornHex: paletteOverrides.hornHex || '#3b322c',
    clawHex: paletteOverrides.clawHex || '#2c2623',
    lipHex: paletteOverrides.lipHex,
  };

  const skinRgb = hexToRgb(palette.skinHex);
  const clawRgb = hexToRgb(palette.clawHex);

  // Wildkin supplies its own clothed torso above the withers. Build only
  // the horse for that combination, keeping the complete rig for motion.
  if (section === 'whole') {
    appendTorsoAndNeck(builder, contract, rig.boneIndexByName, skinRgb);
    appendCraniofacialHead(builder, contract, rig.boneIndexByName, palette);
    appendUpperLimbsAndHands(builder, contract, rig.boneIndexByName, skinRgb, clawRgb);
  }
  appendLowerLimbsAndFeet(builder, contract, rig.boneIndexByName, skinRgb, clawRgb);

  const geometry = builder.toBufferGeometry();

  // Grounded Stylized PBR Material (Valheim / BG3-inspired tactile roughness &
  // metalness). The shared procedural detail texture breaks up the flat
  // vertex-color plastic look with subtle mottling and pore grain.
  // Muzzled beast races wear the directional fur-flow maps instead of skin
  // pore detail — streaks follow the loft UVs down the body like a coat.
  const furry = !contract.raceSpec.isConstruct && contract.params.muzzleProjection >= 0.4;
  const skinTex = furry ? getFurDetailTextures() : getSkinDetailTextures();
  // subsurfaceTint was authored per-race but never consumed; a whisper of warm
  // emissive approximates light bleeding through skin/foliage in shadowed areas.
  const sssColor = new THREE.Color(contract.raceSpec.surfacePbr.subsurfaceTint);
  const bodyMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: skinTex.albedo,
    roughnessMap: skinTex.roughness,
    roughness: contract.raceSpec.surfacePbr.roughness,
    metalness: contract.raceSpec.surfacePbr.metalness,
    emissive: sssColor,
    emissiveIntensity: contract.raceSpec.isConstruct ? 0.02 : 0.07,
  });
  bodyMaterial.name = `engine6.skin.${contract.raceId}`;

  const bodyMesh = new THREE.SkinnedMesh(geometry, bodyMaterial);
  bodyMesh.name = 'engine6:characterBody';
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;

  // Attach rootBone and bind skeleton with verified world transforms
  bodyMesh.add(rig.rootBone);
  bodyMesh.updateMatrixWorld(true);
  rig.skeleton.calculateInverses();
  bodyMesh.bind(rig.skeleton);

  const vertexCount = geometry.getAttribute('position').count;
  const triangleCount = geometry.index ? geometry.index.count / 3 : vertexCount / 3;

  return {
    contract,
    rig,
    bodyMesh,
    bodyMaterial,
    vertexCount,
    triangleCount,
  };
}
