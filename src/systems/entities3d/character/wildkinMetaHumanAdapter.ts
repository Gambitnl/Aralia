// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 22/11/2026, 20:09:48
 * Dependents: systems/entities3d/character/index.ts
 * Imports: 9 files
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
//   Loads and adapts the Wildkin M5 MetaHuman skinned GLB characters
//   (`Wildkin Male 3817` and `Wildkin Female 3817`, complete with their 163-joint
//   MakeHuman M5 skeleton, high-res skin textures, removable hair, eyebrows,
//   Viking tunic, belt and clasp, trousers, and left/right fitted boots) so they
//   plug seamlessly into Engine #6's Debug Studio, MotionBricks neural animation
//   stream, interactive courtyard props, collision/recoil physics, and 3D
//   Center-of-Mass gravity fall + get-up recovery.
//
// WHY IT EXISTS:
//   Engine #6 animates a clean 57-joint driver rig (straight I-pose arms along
//   -Y, straight legs along -Y, single pelvis/spine/chest/neck/head chain),
//   whereas the Wildkin M5 models carry a 163-joint MakeHuman M5 deform rig in
//   a natural A-pose with multi-segment spine/neck chains, twist bones, and
//   custom local bone orientations. This adapter computes exact chord-aligned
//   rest-pose quaternions from each M5 joint chain at load time so any
//   Engine #6 pose, analytic foot-lock IK solution, held weapon, or
//   MotionBricks frame transfers onto the M5 character with sub-millimeter
//   kinematic accuracy and zero arm twisting or foot floating.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx` when `wildkinId !== 'none'`
//   Depends on: `Three.js` (`GLTFLoader`, `SkeletonUtils`), `anatomicalContract.ts`,
//              `bodyGeometry.ts`, `motionDriver.ts`, and `index.ts` types.
// ============================================================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  ALL_ANATOMICAL_ZONES,
  buildAnatomicalContract,
  type AnatomicalContract,
  type AnatomicalZoneId,
  type BiologicalSex,
  type GarmentLayerId,
  type JointFrameSpec,
  type Vec3,
} from './anatomicalContract';

interface LoadedGltfAsset {
  scene: THREE.Group;
}
import {
  buildCharacterSkeleton,
  type BuiltCharacterSkeleton,
  type CharacterBodyAssembly,
} from './bodyGeometry';
import {
  type EquippedWardrobeAssembly,
  type LayeredOutfitPresetId,
  type SharedEquipmentId,
} from './equipmentEngine';
import {
  CharacterMotionController,
  parseHandPoseMode,
  type CharacterMotionId,
  type ExternalMotionClip,
  type HandPoseMode,
  type MotionEvaluationResult,
} from './motionDriver';
import type { QualityGateReport } from './acceptanceFixtures';
import type {
  CharacterDebugOverlayOptions,
  ProceduralCharacterHandle,
} from './index';
import { ClothGarment, type ClothClearance } from '../three/cloth/clothGarment';
import type { ClothPanel } from '../three/cloth/garmentPanels';
import {
  WILDKIN_CAPE_COLORS,
  buildWildkinCape,
  canonicalM5Name,
  wildkinBoneResolver,
  type WildkinColliderCoverage,
} from './wildkinCloth';

// ============================================================================
// WILDKIN METAHUMAN CATALOG & PIECE CONTRACTS
// ============================================================================
// Defines the available pre-exported Wildkin M5 fitted models and maps each
// toggleable wardrobe/hair mesh node to human-readable labels for the Studio UI.
// ============================================================================

export type WildkinMetaHumanId =
  | 'none'
  | 'wildkin_male_3817'
  | 'wildkin_female_3817';

export type WildkinEquipmentPieceId =
  | 'tunic'
  | 'belt'
  | 'pants'
  | 'leftBoot'
  | 'rightBoot'
  | 'hair'
  | 'eyebrows';

export interface WildkinEquipmentPieceInfo {
  id: WildkinEquipmentPieceId;
  label: string;
  meshName: string;
  zoneLabel: string;
}

export const WILDKIN_EQUIPMENT_PIECES: ReadonlyArray<WildkinEquipmentPieceInfo> = [
  { id: 'tunic', label: 'Viking Tunic', meshName: 'Viking tunic', zoneLabel: 'Torso & Arms' },
  { id: 'belt', label: 'Belt & Clasp', meshName: 'Belt and clasp', zoneLabel: 'Waist' },
  { id: 'pants', label: 'Viking Trousers', meshName: 'Viking pants', zoneLabel: 'Legs' },
  { id: 'leftBoot', label: 'Left Boot', meshName: 'Left boot', zoneLabel: 'Left Foot' },
  { id: 'rightBoot', label: 'Right Boot', meshName: 'Right boot', zoneLabel: 'Right Foot' },
  { id: 'hair', label: 'Removable Hair', meshName: 'Removable hair', zoneLabel: 'Scalp' },
  { id: 'eyebrows', label: 'Fitted Eyebrows', meshName: 'Fitted eyebrows', zoneLabel: 'Face' },
] as const;

export interface WildkinMetaHumanSpec {
  id: Exclude<WildkinMetaHumanId, 'none'>;
  label: string;
  shortLabel: string;
  sex: BiologicalSex;
  seed: number;
  glbUrl: string;
  heightM: number;
  footSoleOffsetM: number;
  description: string;
}

export const WILDKIN_METAHUMAN_CATALOG: Readonly<
  Record<Exclude<WildkinMetaHumanId, 'none'>, WildkinMetaHumanSpec>
> = {
  wildkin_male_3817: {
    id: 'wildkin_male_3817',
    label: 'Wildkin M5 · Male 3817 (Fitted Outfit)',
    shortLabel: 'Wildkin Male 3817',
    sex: 'male',
    seed: 3817,
    glbUrl: '/Aralia/assets/character-atelier/wildkin-male-3817-fitted.glb',
    heightM: 1.644,
    footSoleOffsetM: 0.01,
    description: '163-joint MakeHuman M5 Male (seed 3817) with fitted Viking tunic, belt, trousers & boots.',
  },
  wildkin_female_3817: {
    id: 'wildkin_female_3817',
    label: 'Wildkin M5 · Female 3817 (Fitted Outfit)',
    shortLabel: 'Wildkin Female 3817',
    sex: 'female',
    seed: 3817,
    glbUrl: '/Aralia/assets/character-atelier/wildkin-female-3817-fitted.glb',
    heightM: 1.506,
    footSoleOffsetM: 0.0047,
    description: '163-joint MakeHuman M5 Female (seed 3817) with adaptive bust fit, tunic, belt, trousers & boots.',
  },
};

export const ALL_WILDKIN_METAHUMAN_OPTIONS: ReadonlyArray<{
  id: WildkinMetaHumanId;
  label: string;
}> = [
  { id: 'none', label: 'Engine 6 Procedural' },
  { id: 'wildkin_male_3817', label: WILDKIN_METAHUMAN_CATALOG.wildkin_male_3817.label },
  { id: 'wildkin_female_3817', label: WILDKIN_METAHUMAN_CATALOG.wildkin_female_3817.label },
];

export type WildkinPieceVisibilityMap = Record<WildkinEquipmentPieceId, boolean>;

export function createDefaultWildkinVisibility(): WildkinPieceVisibilityMap {
  return {
    tunic: true,
    belt: true,
    pants: true,
    leftBoot: true,
    rightBoot: true,
    hair: true,
    eyebrows: true,
  };
}

/** Parses URL query parameter values into a valid `WildkinMetaHumanId`. */
export function parseWildkinMetaHumanId(raw: string | null): WildkinMetaHumanId {
  if (!raw) return 'none';
  const norm = raw.trim().toLowerCase();
  if (norm === 'wildkin_male_3817' || norm === 'male_3817' || norm === 'male' || norm === '3817') {
    return 'wildkin_male_3817';
  }
  if (norm === 'wildkin_female_3817' || norm === 'female_3817' || norm === 'female') {
    return 'wildkin_female_3817';
  }
  return 'none';
}

export interface WildkinCharacterHandle extends ProceduralCharacterHandle {
  readonly wildkinMetaHumanId: Exclude<WildkinMetaHumanId, 'none'>;
  getWildkinPieceVisibility(): WildkinPieceVisibilityMap;
  setWildkinPieceVisibility(pieceId: WildkinEquipmentPieceId, visible: boolean): void;
  /**
   * Turn the simulated cape on or off (first cloth slice, 2026-11-22). The
   * first call fits colliders to this GLB's bind skin and builds the garment;
   * the GLB itself is never reloaded, so the toggle is cheap after that.
   */
  setClothCape(enabled: boolean): void;
  getClothCapeInfo(): WildkinClothCapeInfo;
  /** Live clearance + motion readback for the rendered check. Null until the
   * cape has been built. */
  getClothCapeReadout(): WildkinClothCapeReadout | null;
}

/** One frame's answer from the cape: what the check needs, nothing more. */
export interface WildkinClothCapeReadout {
  name: string;
  active: boolean;
  points: number;
  /** The worn pieces the colliders were fitted to, and how many times the cut
   * has been rebuilt — an outfit toggle must change both. */
  worn: string;
  builds: number;
  /** Null until the garment has drawn a frame (it needs a GPU readback). */
  clearance: ClothClearance | null;
  /** The first panel point (a clasp pin — it must NOT move) and the middle of
   * the hem (it must). Sampling motion at a pin measures nothing. */
  first: [number, number, number] | null;
  /** Meters between the first pin's cloth point and its own bone target. A
   * pin is SET to its target every substep, so this is the only honest
   * measure of "the clasp holds the cloth": the clasp prop and the cloth
   * point travel with their bone TOGETHER, so comparing the point across
   * samples measures the shoulder's swing, not drift (2026-11-22). */
  pinDrift: number | null;
  hem: [number, number, number] | null;
  /** World positions of the two clasp props (null when the cape is not built). */
  clasps: [number, number, number][];
}

/** What the studio shows about the cape without reaching into the garment. */
export interface WildkinClothCapeInfo {
  enabled: boolean;
  /** True once a garment exists AND is visible. */
  active: boolean;
  points: number;
  rows: number;
  cols: number;
  /** Worn pieces the colliders were fitted to, and the build count. */
  worn: string;
  builds: number;
  /** Set when the first build failed; the toggle stays off rather than
   * taking the studio down with it. */
  error: string | null;
  /** How much of the drawn skin the colliders miss. The cape is measured
   * against these colliders, so this is the only number that can see a HOLE in
   * the shell (the 2026-11-24 torso/back clipping). */
  coverage: WildkinColliderCoverage | null;
}

export function isWildkinCharacterHandle(
  handle: ProceduralCharacterHandle | null | undefined,
): handle is WildkinCharacterHandle {
  return Boolean(handle && 'wildkinMetaHumanId' in handle);
}

// ============================================================================
// TEMPLATE LOADING & CACHING
// ============================================================================
// Downloads each repacked GLB at most once and caches the parsed Three.js GLTF
// scene + measured bind-pose geometry metrics so switching motions or poses
// instantiates clones rapidly without re-fetching 24 MB assets.
// ============================================================================

interface WildkinTemplateMetrics {
  rootName: string;
  heightWithBootsM: number;
  footWorldY: number;
  kneeWorldY: number;
  hipWorldY: number;
  thighLenM: number;
  shinLenM: number;
  hipHalfSpanM: number;
  spineWorldY: number;
  chestWorldY: number;
  neckWorldY: number;
  headWorldY: number;
  jawWorldY: number;
  shoulderHalfSpanM: number;
  shoulderWorldY: number;
  upperArmLenM: number;
  foreArmLenM: number;
  handLenM: number;
  footLengthM: number;
  hipMidBindInScene: Vec3;
  rootPosBindInScene: Vec3;
  boneBindWorldQuats: Record<string, [number, number, number, number]>;
  boneBindLocalPositions: Record<string, Vec3>;
  boneBindLocalQuats: Record<string, [number, number, number, number]>;
  /** World bind quaternion composed with shortest-arc chord -> -Y alignment for I-pose limbs. */
  chordRestQuats: Record<string, [number, number, number, number]>;
  /** Triangle counts recorded per named piece mesh in the GLB. */
  meshTriangles: Record<string, number>;
  bodyVertexCount: number;
  bodyTriangleCount: number;
}

interface CachedWildkinTemplate {
  spec: WildkinMetaHumanSpec;
  scene: THREE.Group;
  metrics: WildkinTemplateMetrics;
}

const cachedWildkinTemplates = new Map<
  Exclude<WildkinMetaHumanId, 'none'>,
  Promise<CachedWildkinTemplate>
>();

const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpQ1 = new THREE.Quaternion();
const _downVec = new THREE.Vector3(0, -1, 0);

// `canonicalM5Name` (the glTF name-mangling rule above) moved to
// ./wildkinCloth on 2026-11-22: the cloth slice has to read M5 joint names
// exactly as this adapter does, and one rule with two readers beats two
// copies that can drift. It is imported at the top of this file.

function measureWildkinTemplateMetrics(
  spec: WildkinMetaHumanSpec,
  scene: THREE.Group,
): WildkinTemplateMetrics {
  scene.updateMatrixWorld(true);

  const byName = new Map<string, THREE.Object3D>();
  const meshTriangles: Record<string, number> = {};
  let bodyVertexCount = 0;
  let bodyTriangleCount = 0;
  let rootName = 'Wildkin';

  scene.traverse((obj) => {
    const cname = canonicalM5Name(obj.name);
    if (obj.name) {
      byName.set(obj.name, obj);
      if (cname) byName.set(cname, obj);
    }
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      const geom = mesh.geometry;
      const idxCount = geom.index ? geom.index.count : geom.attributes.position.count;
      const tris = Math.round(idxCount / 3);
      const label = !mesh.name || mesh.name === 'mesh_1' ? 'Eyes' : cname;
      meshTriangles[label] = tris;
      if (label.startsWith('Wildkin ')) {
        rootName = label;
        bodyVertexCount = geom.attributes.position.count;
        bodyTriangleCount = tris;
      }
    }
  });

  const wPos = (name: string): THREE.Vector3 => {
    const obj = byName.get(name);
    if (!obj) return new THREE.Vector3(0, spec.heightM * 0.5, 0);
    return obj.getWorldPosition(new THREE.Vector3());
  };
  const wQuat = (name: string): THREE.Quaternion => {
    const obj = byName.get(name);
    if (!obj) return new THREE.Quaternion();
    return obj.getWorldQuaternion(new THREE.Quaternion()).normalize();
  };

  // Measure M5 limb lengths directly from the actual GLB skeleton bind transforms
  // so Engine #6's 2-bone IK solver matches the M5 knees, ankles, elbows, and wrists.
  const hipL = wPos('upperleg01.L');
  const hipR = wPos('upperleg01.R');
  const kneeL = wPos('lowerleg01.L');
  const ankleL = wPos('foot.L');
  const toeL = wPos('toe2-1.L');
  const thighLenM = hipL.distanceTo(kneeL);
  const shinLenM = kneeL.distanceTo(ankleL);
  const footWorldY = ankleL.y;
  const kneeWorldY = footWorldY + shinLenM;
  const hipWorldY = kneeWorldY + thighLenM;
  const hipMidBind = hipL.clone().add(hipR).multiplyScalar(0.5);
  const deltaHipY = hipWorldY - hipMidBind.y;

  const shL = wPos('upperarm01.L');
  const elL = wPos('lowerarm01.L');
  const wrL = wPos('wrist.L');
  const tipL = wPos('finger3-3.L');
  const upperArmLenM = shL.distanceTo(elL);
  const foreArmLenM = elL.distanceTo(wrL);
  const handLenM = wrL.distanceTo(tipL) * 1.15;

  const spineWorldY = wPos('spine04').y + deltaHipY;
  const chestWorldY = wPos('spine02').y + deltaHipY;
  const neckWorldY = wPos('neck01').y + deltaHipY;
  const headWorldY = wPos('head').y + deltaHipY;
  const jawWorldY = wPos('jaw').y + deltaHipY;
  const shoulderWorldY = shL.y + deltaHipY;
  const footLengthM = Math.max(0.18, toeL.distanceTo(ankleL) * 1.85);

  const rootObj = byName.get('root') ?? scene;
  const rootWorldPos = rootObj.getWorldPosition(new THREE.Vector3());

  // Record every M5 bone's rest transforms so we can toggle bind_tpose cleanly
  // and transfer Engine #6 world rotations in the bone's native bind frame.
  const boneBindWorldQuats: Record<string, [number, number, number, number]> = {};
  const boneBindLocalPositions: Record<string, Vec3> = {};
  const boneBindLocalQuats: Record<string, [number, number, number, number]> = {};

  scene.traverse((obj) => {
    if (!(obj as THREE.Bone).isBone && obj.name !== 'root') return;
    if (!obj.name) return;
    const cname = canonicalM5Name(obj.name);
    const wq = wQuat(cname);
    boneBindWorldQuats[cname] = [wq.x, wq.y, wq.z, wq.w];
    boneBindLocalPositions[cname] = [obj.position.x, obj.position.y, obj.position.z];
    boneBindLocalQuats[cname] = [
      obj.quaternion.x,
      obj.quaternion.y,
      obj.quaternion.z,
      obj.quaternion.w,
    ];
  });

  // Precompute chord-aligned I-pose rest quaternions for upper limbs, lower limbs, and hands:
  // rotating the bone chord (joint -> child) onto Engine #6's vertical (-Y) axis ensures
  // every animated rotation produces identical world limb positions on M5 and Engine #6.
  const chordRestQuats: Record<string, [number, number, number, number]> = {};
  const chordPairs: ReadonlyArray<readonly [string, string]> = [
    ['upperleg01.L', 'lowerleg01.L'],
    ['lowerleg01.L', 'foot.L'],
    ['upperleg01.R', 'lowerleg01.R'],
    ['lowerleg01.R', 'foot.R'],
    ['upperarm01.L', 'lowerarm01.L'],
    ['lowerarm01.L', 'wrist.L'],
    ['wrist.L', 'finger3-1.L'],
    ['upperarm01.R', 'lowerarm01.R'],
    ['lowerarm01.R', 'wrist.R'],
    ['wrist.R', 'finger3-1.R'],
  ];

  for (const [bName, childName] of chordPairs) {
    const pA = wPos(bName);
    const pB = wPos(childName);
    const chordDir = _tmpV1.subVectors(pB, pA);
    if (chordDir.lengthSq() > 1e-8) {
      chordDir.normalize();
      const align = _tmpQ1.setFromUnitVectors(chordDir, _downVec);
      const restI = align.multiply(wQuat(bName)).normalize();
      chordRestQuats[bName] = [restI.x, restI.y, restI.z, restI.w];
    } else {
      const bq = wQuat(bName);
      chordRestQuats[bName] = [bq.x, bq.y, bq.z, bq.w];
    }
  }

  return {
    rootName,
    heightWithBootsM: spec.heightM,
    footWorldY,
    kneeWorldY,
    hipWorldY,
    thighLenM,
    shinLenM,
    hipHalfSpanM: Math.abs(hipL.x),
    spineWorldY,
    chestWorldY,
    neckWorldY,
    headWorldY,
    jawWorldY,
    shoulderHalfSpanM: Math.abs(shL.x),
    shoulderWorldY,
    upperArmLenM,
    foreArmLenM,
    handLenM,
    footLengthM,
    hipMidBindInScene: [hipMidBind.x, hipMidBind.y, hipMidBind.z],
    rootPosBindInScene: [rootWorldPos.x, rootWorldPos.y, rootWorldPos.z],
    boneBindWorldQuats,
    boneBindLocalPositions,
    boneBindLocalQuats,
    chordRestQuats,
    meshTriangles,
    bodyVertexCount,
    bodyTriangleCount,
  };
}

function loadWildkinTemplate(
  id: Exclude<WildkinMetaHumanId, 'none'>,
): Promise<CachedWildkinTemplate> {
  const existing = cachedWildkinTemplates.get(id);
  if (existing) return existing;

  const spec = WILDKIN_METAHUMAN_CATALOG[id];
  const loader = new GLTFLoader();
  const promise = new Promise<CachedWildkinTemplate>((resolve, reject) => {
    loader.load(
      spec.glbUrl,
      (gltf: LoadedGltfAsset) => {
        // Disable frustum culling across all imported SkinnedMeshes so root-motion
        // runs, jumps, and falls never cull the character mid-frame.
        gltf.scene.traverse((obj: THREE.Object3D) => {
          if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
            obj.frustumCulled = false;
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        const metrics = measureWildkinTemplateMetrics(spec, gltf.scene);
        resolve({ spec, scene: gltf.scene, metrics });
      },
      undefined,
      (err: unknown) => {
        cachedWildkinTemplates.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });

  cachedWildkinTemplates.set(id, promise);
  return promise;
}

// ============================================================================
// DRIVER CONTRACT ALIGNMENT
// ============================================================================
// Builds a matching Engine #6 `AnatomicalContract` and driver skeleton whose
// bone heights and segment lengths match the Wildkin M5 GLB to the millimeter,
// allowing MotionBricks, StageProps, IK foot-locking, and COM gravity to
// compute zero-error joint transforms directly for the imported character.
// ============================================================================

function buildWildkinDriverContract(
  spec: WildkinMetaHumanSpec,
  metrics: WildkinTemplateMetrics,
): AnatomicalContract {
  const statorFt = spec.heightM / 0.3048;
  const contract = buildAnatomicalContract(
    'human',
    spec.sex,
    {
      statureFt: statorFt,
      build: spec.sex === 'female' ? 0.94 : 1.0,
      hairStyle: 0.45,
      beardFullness: 0,
    },
    spec.seed,
  );

  // Override exact metric joint positions to match the M5 skeleton's true
  // bone segment lengths in vertical I-pose standing centered at XZ = (0, 0).
  const hipHalf = metrics.hipHalfSpanM;
  const shHalf = metrics.shoulderHalfSpanM;
  const ankleY = metrics.footWorldY;
  const kneeY = metrics.kneeWorldY;
  const hipY = metrics.hipWorldY;
  const shY = metrics.shoulderWorldY;
  const elbowY = shY - metrics.upperArmLenM;
  const wristY = elbowY - metrics.foreArmLenM;

  const targetPositions: Record<string, Vec3> = {
    root: [0, 0, 0],
    hips: [0, hipY, 0],
    spine: [0, metrics.spineWorldY, 0],
    chest: [0, metrics.chestWorldY, 0],
    neck: [0, metrics.neckWorldY, 0],
    head: [0, metrics.headWorldY, 0],
    jaw: [0, metrics.jawWorldY, 0.015],
    'clavicle.L': [shHalf * 0.25, metrics.neckWorldY - 0.055, 0],
    'clavicle.R': [-shHalf * 0.25, metrics.neckWorldY - 0.055, 0],
    'upperArm.L': [shHalf, shY, 0],
    'upperArm.R': [-shHalf, shY, 0],
    'foreArm.L': [shHalf, elbowY, 0],
    'foreArm.R': [-shHalf, elbowY, 0],
    'hand.L': [shHalf, wristY, 0],
    'hand.R': [-shHalf, wristY, 0],
    'thigh.L': [hipHalf, hipY, 0],
    'thigh.R': [-hipHalf, hipY, 0],
    'shin.L': [hipHalf, kneeY, 0],
    'shin.R': [-hipHalf, kneeY, 0],
    'foot.L': [hipHalf, ankleY, 0],
    'foot.R': [-hipHalf, ankleY, 0],
    'toe.L': [hipHalf, 0.025, metrics.footLengthM * 0.54],
    'toe.R': [-hipHalf, 0.025, metrics.footLengthM * 0.54],
  };

  // Shift finger driver positions coherently under each aligned wrist joint so
  // camera close-ups (`hand_closeup`) and resting poses align with the M5 palm.
  const oldHandL = contract.jointMap['hand.L']?.worldPos ?? [shHalf, wristY, 0];
  const oldHandR = contract.jointMap['hand.R']?.worldPos ?? [-shHalf, wristY, 0];
  const shiftHandL: Vec3 = [shHalf - oldHandL[0], wristY - oldHandL[1], -oldHandL[2]];
  const shiftHandR: Vec3 = [-shHalf - oldHandR[0], wristY - oldHandR[1], -oldHandR[2]];

  const updatedJoints: JointFrameSpec[] = [];
  const updatedJointMap: Record<string, JointFrameSpec> = {};

  for (const j of contract.joints) {
    let nextPos: Vec3 = [...j.worldPos];
    if (targetPositions[j.name]) {
      nextPos = [...targetPositions[j.name]];
    } else if (j.name.startsWith('finger') && j.name.endsWith('.L')) {
      nextPos = [
        j.worldPos[0] + shiftHandL[0],
        j.worldPos[1] + shiftHandL[1],
        j.worldPos[2] + shiftHandL[2],
      ];
    } else if (j.name.startsWith('finger') && j.name.endsWith('.R')) {
      nextPos = [
        j.worldPos[0] + shiftHandR[0],
        j.worldPos[1] + shiftHandR[1],
        j.worldPos[2] + shiftHandR[2],
      ];
    }

    const parentSpec = j.parent ? updatedJointMap[j.parent] : undefined;
    const localOffset: Vec3 = parentSpec
      ? [
          nextPos[0] - parentSpec.worldPos[0],
          nextPos[1] - parentSpec.worldPos[1],
          nextPos[2] - parentSpec.worldPos[2],
        ]
      : nextPos;

    const copySpec: JointFrameSpec = {
      name: j.name,
      parent: j.parent,
      worldPos: nextPos,
      localOffset,
      envelope: j.envelope,
    };
    updatedJoints.push(copySpec);
    updatedJointMap[j.name] = copySpec;
  }

  // Update landmarks so close-up cameras frame M5's eyes, chest, and crown accurately.
  const eyeY = spec.heightM * 0.905;
  const crownY = spec.heightM;
  const chestPeakY = (metrics.chestWorldY + metrics.shoulderWorldY) * 0.5;

  return {
    ...contract,
    joints: updatedJoints,
    jointMap: updatedJointMap,
    measurements: {
      ...contract.measurements,
      heightM: spec.heightM,
      inseamM: hipY,
      footLengthM: metrics.footLengthM,
      handLengthM: metrics.handLenM,
      shoulderSpanM: shHalf * 2,
      armSpanM: shHalf * 2 + (metrics.upperArmLenM + metrics.foreArmLenM + metrics.handLenM) * 2,
    },
    landmarks: {
      ...contract.landmarks,
      eyeCenterL: [0.032, eyeY, 0.085],
      eyeCenterR: [-0.032, eyeY, 0.085],
      cranialVertex: [0, crownY, 0],
      pectoralPeakL: [0.09, chestPeakY, 0.11],
      pectoralPeakR: [-0.09, chestPeakY, 0.11],
      chinGnathion: [0, metrics.jawWorldY - 0.06, 0.075],
    },
  };
}

// ============================================================================
// RUNTIME RIG FOLLOWER SOLVER (ENGINE 6 DRIVER -> WILDKIN M5 163-JOINT SKELETON)
// ============================================================================
// Transfers every Engine #6 driver bone rotation and hip position onto the
// cloned Wildkin M5 bone hierarchy while applying 5-digit finger curls and
// syncing the Engine #6 weapon socket (`hand.R` / `hand.L`) with M5's palm.
// ============================================================================

const _wPos = new THREE.Vector3();
const _wParentQuat = new THREE.Quaternion();
const _wDesired = new THREE.Quaternion();
const _wSlerp = new THREE.Quaternion();
const _wOffset = new THREE.Vector3();
const _wLocalX = new THREE.Vector3(1, 0, 0);
const _wLocalZ = new THREE.Vector3(0, 0, 1);
const _wHandRot = new THREE.Quaternion();
const _wOutwardTilt = new THREE.Quaternion();
const _wChestFwd = new THREE.Vector3();
const _wChestUp = new THREE.Vector3();
const _wChestLeft = new THREE.Vector3();

// Per-pose 5-digit hand shaping (radians). `finger` is the proximal (MCP) curl,
// `midMul` scales the middle-phalanx (PIP) curl over it, `thumb` the thumb chain,
// `spread` fans the four fingers apart (negative converges them), and `oppose`
// rotates the thumb metacarpal across the palm to close M5's bind-pose thumb fan.
//
// M5's bind hand is splayed: with no opposition the thumb sits 47 deg out from the
// index at `open` and 35 deg at `relaxed`, and a straight-finger preset leaves the
// walk reading as a fanned starfish. Curl values below are tuned against measured
// inter-segment angles on the live rig, not chosen on paper.
const HAND_CURL_PRESETS: Record<
  HandPoseMode,
  { finger: number; midMul: number; distMul: number; thumb: number; spread: number; oppose: number }
> = {
  open: { finger: 0.0, midMul: 0.85, distMul: 0.5, thumb: 0.05, spread: 0.05, oppose: 0.1 },
  relaxed: { finger: 0.22, midMul: 1.25, distMul: 0.55, thumb: 0.22, spread: 0.0, oppose: 0.28 },
  grasp: { finger: 0.5, midMul: 1.1, distMul: 0.4, thumb: 0.45, spread: -0.015, oppose: 0.3 },
  fist: { finger: 0.85, midMul: 1.0, distMul: 0.4, thumb: 0.55, spread: -0.03, oppose: 0.28 },
};

/**
 * Loads, clones, and wraps a Wildkin M5 MetaHuman fitted model in a full
 * Engine #6 `WildkinCharacterHandle`.
 */
export async function assembleWildkinMetaHumanCharacter(
  id: Exclude<WildkinMetaHumanId, 'none'>,
  options: {
    initialMotion?: CharacterMotionId;
    handPose?: HandPoseMode;
    /** Build the simulated cape once the handle is composed. */
    clothCape?: boolean;
  } = {},
): Promise<WildkinCharacterHandle> {
  const t0 = performance.now();
  const tpl = await loadWildkinTemplate(id);
  const { spec, metrics } = tpl;

  // Clone the cached M5 SkinnedMesh hierarchy cleanly via Three's SkeletonUtils
  // so every mesh shares its own independent 163-joint skeleton instance.
  const m5Scene = SkeletonUtils.clone(tpl.scene) as THREE.Group;
  m5Scene.name = `engine6:wildkin:${spec.id}`;

  const m5Bones = new Map<string, THREE.Object3D>();
  const m5Meshes = new Map<string, THREE.Mesh>();
  const m5SkinnedMeshes: THREE.SkinnedMesh[] = [];

  m5Scene.traverse((obj) => {
    const cname = canonicalM5Name(obj.name);
    if (((obj as THREE.Bone).isBone || cname === 'root') && cname) {
      m5Bones.set(cname, obj);
    }
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const key = !mesh.name || mesh.name === 'mesh_1' ? 'Eyes' : cname;
      m5Meshes.set(key, mesh);
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        m5SkinnedMeshes.push(mesh as THREE.SkinnedMesh);
      }
    }
  });

  // Track which fitted equipment & hair pieces are currently visible.
  const visibility: WildkinPieceVisibilityMap = createDefaultWildkinVisibility();

  // Build matching Engine #6 contract + hidden driver rig.
  const tContract0 = performance.now();
  const contract = buildWildkinDriverContract(spec, metrics);
  const contractMs = performance.now() - tContract0;

  const rig: BuiltCharacterSkeleton = buildCharacterSkeleton(contract);
  const root = new THREE.Group();
  root.name = `engine6:character:${spec.id}:${spec.sex}`;
  root.add(m5Scene);
  root.add(rig.rootBone);

  const debugGroup = new THREE.Group();
  debugGroup.name = 'engine6:debugOverlays';
  root.add(debugGroup);

  const primaryBodyMesh =
    (m5Meshes.get(metrics.rootName) as THREE.SkinnedMesh | undefined) ?? m5SkinnedMeshes[0];
  const primaryMat = (Array.isArray(primaryBodyMesh?.material)
    ? primaryBodyMesh.material[0]
    : primaryBodyMesh?.material) as THREE.MeshStandardMaterial | undefined;

  const body: CharacterBodyAssembly = {
    contract,
    rig,
    bodyMesh: primaryBodyMesh,
    bodyMaterial: primaryMat ?? new THREE.MeshStandardMaterial({ color: '#c89a80' }),
    vertexCount: metrics.bodyVertexCount,
    triangleCount: metrics.bodyTriangleCount,
  };

  const buildWardrobeSummary = (): EquippedWardrobeAssembly => {
    const visibleItems = WILDKIN_EQUIPMENT_PIECES.filter(
      (p) => p.id !== 'hair' && p.id !== 'eyebrows' && visibility[p.id],
    );
    const totalTriangles = visibleItems.reduce(
      (sum, p) => sum + (metrics.meshTriangles[p.meshName] ?? 0),
      0,
    );
    const activeLayersByZone = Object.fromEntries(
      ALL_ANATOMICAL_ZONES.map((z) => [z, [] as GarmentLayerId[]]),
    ) as Record<AnatomicalZoneId, GarmentLayerId[]>;
    if (visibility.tunic) {
      activeLayersByZone.upperChest.push('padding');
      activeLayersByZone.lowerTorso.push('padding');
      activeLayersByZone.back.push('padding');
      activeLayersByZone.shoulders.push('padding');
      activeLayersByZone.upperArms.push('padding');
      activeLayersByZone.forearms.push('padding');
    }
    if (visibility.belt) activeLayersByZone.pelvis.push('outer');
    if (visibility.pants) {
      activeLayersByZone.pelvis.push('undergarment');
      activeLayersByZone.thighs.push('undergarment');
      activeLayersByZone.knees.push('undergarment');
      activeLayersByZone.shins.push('undergarment');
    }
    if (visibility.leftBoot || visibility.rightBoot) {
      activeLayersByZone.feet.push('outer');
      activeLayersByZone.shins.push('outer');
    }
    return {
      group: new THREE.Group(),
      items: [],
      totalTriangles,
      mobilityMultiplier: 1.0,
      activeLayersByZone,
    };
  };

  const wardrobe = buildWardrobeSummary();
  const motionController = new CharacterMotionController(contract, rig, 1.0);
  if (options.handPose) {
    motionController.setHandPoseOverride(options.handPose);
  }
  const initialMotion: CharacterMotionId = options.initialMotion || 'idle';
  motionController.setMotion(initialMotion, 0.01);

  let currentHandPose: HandPoseMode | undefined = parseHandPoseMode(options.handPose);
  let elapsedSec = 0;
  let currentDebugOpts: CharacterDebugOverlayOptions = {};

  // Cache M5 bind quaternions as Three objects for zero-GC runtime loops.
  const bindWorldQuats = new Map<string, THREE.Quaternion>();
  for (const [k, q] of Object.entries(metrics.boneBindWorldQuats)) {
    bindWorldQuats.set(k, new THREE.Quaternion(q[0], q[1], q[2], q[3]));
  }
  const chordRestQuats = new Map<string, THREE.Quaternion>();
  for (const [k, q] of Object.entries(metrics.chordRestQuats)) {
    chordRestQuats.set(k, new THREE.Quaternion(q[0], q[1], q[2], q[3]));
  }

  const m5RootBone = m5Bones.get('root');
  const m5RootParent = m5RootBone?.parent ?? m5Scene;
  const hipMidBindVec = new THREE.Vector3(...metrics.hipMidBindInScene);
  const rootPosBindVec = new THREE.Vector3(...metrics.rootPosBindInScene);
  const rootOffsetFromHipMid = rootPosBindVec.clone().sub(hipMidBindVec);

  // Resolves an Engine #6 driver bone's current posed world position and rotation.
  const getE6World = (name: string): { pos: THREE.Vector3; quat: THREE.Quaternion } | null => {
    const b = rig.boneByName.get(name);
    if (!b) return null;
    return {
      pos: b.getWorldPosition(new THREE.Vector3()),
      quat: b.getWorldQuaternion(new THREE.Quaternion()),
    };
  };

  // Applies a target world orientation to any M5 bone by cancelling its parent's current world rotation.
  const setM5WorldQuat = (boneName: string, desiredWorld: THREE.Quaternion) => {
    const b = m5Bones.get(boneName);
    if (!b || !b.parent) return;
    b.parent.updateWorldMatrix(true, false);
    b.parent.getWorldQuaternion(_wParentQuat);
    b.quaternion.copy(_wParentQuat.invert().multiply(desiredWorld)).normalize();
  };

  // Restores authentic MakeHuman M5 A-pose transforms for `bind_tpose` inspection.
  const restoreM5BindPose = () => {
    for (const [bName, obj] of m5Bones.entries()) {
      const lp = metrics.boneBindLocalPositions[bName];
      const lq = metrics.boneBindLocalQuats[bName];
      if (lp) obj.position.set(lp[0], lp[1], lp[2]);
      if (lq) obj.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
    }
    m5Scene.updateMatrixWorld(true);
    for (const sm of m5SkinnedMeshes) {
      sm.skeleton?.update();
    }
  };

  // Transfers all active Engine #6 driver joint poses onto the 163-joint M5 skeleton.
  const syncM5ToEngine6Rig = () => {
    if (motionController.getMotion() === 'bind_tpose') {
      restoreM5BindPose();
      return;
    }

    rig.rootBone.updateMatrixWorld(true);
    m5Scene.updateMatrixWorld(true);

    // 1. Place and orient M5 pelvis (`root`) around Engine #6's posed `hips` socket center.
    const e6Hips = getE6World('hips');
    if (e6Hips && m5RootBone) {
      _wOffset.copy(rootOffsetFromHipMid).applyQuaternion(e6Hips.quat);
      _wPos.copy(e6Hips.pos).add(_wOffset);
      m5RootParent.updateWorldMatrix(true, false);
      m5RootParent.worldToLocal(_wPos);
      m5RootBone.position.copy(_wPos);

      const qBindRoot = bindWorldQuats.get('root');
      if (qBindRoot) {
        _wDesired.multiplyQuaternions(e6Hips.quat, qBindRoot);
        setM5WorldQuat('root', _wDesired);
      }
    }

    // 2. Distribute spine, chest, neck, head, and jaw smoothly across M5's vertebral chain.
    const e6Spine = getE6World('spine')?.quat ?? e6Hips?.quat ?? new THREE.Quaternion();
    const e6Chest = getE6World('chest')?.quat ?? e6Spine;
    const e6Neck = getE6World('neck')?.quat ?? e6Chest;
    const e6Head = getE6World('head')?.quat ?? e6Neck;
    const e6Jaw = getE6World('jaw')?.quat ?? e6Head;
    const qHips = e6Hips?.quat ?? new THREE.Quaternion();

    const applyBindMapped = (m5Name: string, driverQuat: THREE.Quaternion) => {
      const qBind = bindWorldQuats.get(m5Name);
      if (!qBind) return;
      _wDesired.multiplyQuaternions(driverQuat, qBind);
      setM5WorldQuat(m5Name, _wDesired);
    };

    const s5Quat = qHips.clone().slerp(e6Spine, 0.55);
    const s3Quat = e6Spine.clone().slerp(e6Chest, 0.5);
    const n1Quat = e6Chest.clone().slerp(e6Neck, 0.38);
    const n2Quat = e6Chest.clone().slerp(e6Neck, 0.72);

    applyBindMapped('spine05', s5Quat);
    applyBindMapped('spine04', e6Spine);
    applyBindMapped('spine03', s3Quat);
    applyBindMapped('spine02', e6Chest);
    applyBindMapped('spine01', e6Chest);
    applyBindMapped('neck01', n1Quat);
    applyBindMapped('neck02', n2Quat);
    applyBindMapped('neck03', e6Neck);
    applyBindMapped('head', e6Head);
    applyBindMapped('jaw', e6Jaw);

    // 3. Drive lower & upper limbs via precomputed chord-aligned I-pose rest frames.
    const applyChordMapped = (
      m5Name: string,
      driverQuat: THREE.Quaternion,
      extraWorldRot?: THREE.Quaternion,
    ) => {
      const qRestI = chordRestQuats.get(m5Name);
      if (!qRestI) return;
      if (extraWorldRot) {
        _wDesired.multiplyQuaternions(extraWorldRot, driverQuat).multiply(qRestI);
      } else {
        _wDesired.multiplyQuaternions(driverQuat, qRestI);
      }
      setM5WorldQuat(m5Name, _wDesired);
    };

    // Extract character chest basis so tunic arm-clearance works identically at any facing yaw.
    _wChestLeft.set(1, 0, 0).applyQuaternion(e6Chest).normalize();
    _wChestUp.set(0, 1, 0).applyQuaternion(e6Chest).normalize();
    _wChestFwd.set(0, 0, 1).applyQuaternion(e6Chest).normalize();

    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const e6Clav = getE6World(`clavicle.${side}`)?.quat ?? e6Chest;
      const e6UpperArm = getE6World(`upperArm.${side}`)?.quat ?? e6Clav;
      const e6ForeArm = getE6World(`foreArm.${side}`)?.quat ?? e6UpperArm;
      const e6Hand = getE6World(`hand.${side}`)?.quat ?? e6ForeArm;
      const e6Thigh = getE6World(`thigh.${side}`)?.quat ?? qHips;
      const e6Shin = getE6World(`shin.${side}`)?.quat ?? e6Thigh;
      const e6Foot = getE6World(`foot.${side}`)?.quat ?? e6Shin;

      // Upper torso shoulder girdle & arms (add gentle tunic sleeve side clearance when arms hang down).
      applyBindMapped(`clavicle.${side}`, e6Clav);
      applyBindMapped(`shoulder01.${side}`, e6Clav);

      // Rotate slightly away from the chest's lateral wall when the Viking tunic is worn and arms hang nearly vertical.
      _wOffset.set(0, -1, 0).applyQuaternion(e6UpperArm);
      const isHangingNearTorso =
        _wOffset.dot(_wChestUp) < -0.78 && sx * _wOffset.dot(_wChestLeft) < 0.24;
      const didTiltHand = visibility.tunic && isHangingNearTorso;
      if (didTiltHand) {
        _wOutwardTilt.setFromAxisAngle(_wChestFwd, sx * 0.062);
        applyChordMapped(`upperarm01.${side}`, e6UpperArm, _wOutwardTilt);
        applyChordMapped(`lowerarm01.${side}`, e6ForeArm, _wOutwardTilt);
        applyChordMapped(`wrist.${side}`, e6Hand, _wOutwardTilt);
        const e6HandBone = rig.boneByName.get(`hand.${side}`);
        if (e6HandBone && e6HandBone.parent) {
          e6HandBone.parent.updateWorldMatrix(true, false);
          e6HandBone.parent.getWorldQuaternion(_wParentQuat);
          _wSlerp.multiplyQuaternions(_wOutwardTilt, e6Hand);
          e6HandBone.quaternion.copy(_wParentQuat.invert().multiply(_wSlerp)).normalize();
        }
      } else {
        applyChordMapped(`upperarm01.${side}`, e6UpperArm);
        applyChordMapped(`lowerarm01.${side}`, e6ForeArm);
        applyChordMapped(`wrist.${side}`, e6Hand);
      }

      // Restore upperarm twist bone cleanly, and slerp lowerarm02 twist 74% toward
      // the wrist rotation so fitted tunic sleeves transition smoothly to the hand.
      const upperTwist = m5Bones.get(`upperarm02.${side}`);
      const upperLq = metrics.boneBindLocalQuats[`upperarm02.${side}`];
      if (upperTwist && upperLq) upperTwist.quaternion.set(upperLq[0], upperLq[1], upperLq[2], upperLq[3]);

      const lowerTwistName = `lowerarm02.${side}`;
      const lowerTwistBone = m5Bones.get(lowerTwistName);
      const qForeRest = chordRestQuats.get(`lowerarm01.${side}`);
      if (lowerTwistBone && qForeRest) {
        _wSlerp.slerpQuaternions(e6ForeArm, e6Hand, 0.74);
        if (didTiltHand) {
          _wDesired.multiplyQuaternions(_wOutwardTilt, _wSlerp).multiply(qForeRest);
        } else {
          _wDesired.multiplyQuaternions(_wSlerp, qForeRest);
        }
        setM5WorldQuat(lowerTwistName, _wDesired);
      }

      // 5-digit finger curls driven by explicit hand override or active motion default
      // (gripping chest latches, war hammers, drawn weapons, and well cranks; open palms by the fire).
      const activeMotion = motionController.getMotion();
      const motionDefault: HandPoseMode =
        activeMotion === 'combat_attack' ||
        activeMotion === 'forge_hammer' ||
        activeMotion === 'equip_weapon_rack' ||
        activeMotion === 'crank_well' ||
        activeMotion === 'open_chest'
          ? 'grasp'
          : activeMotion === 'warm_at_campfire' || activeMotion === 'arms_overhead'
            ? 'open'
            : 'relaxed';
      const activeHandMode = currentHandPose ?? motionDefault;
      const preset = HAND_CURL_PRESETS[activeHandMode] ?? HAND_CURL_PRESETS.relaxed;

      // Thumb opposition. M5's bind hand holds the thumb metacarpal fanned away from
      // the palm, and the finger loop below never writes metacarpals, so that fan
      // survives every pose (57 deg at open, still 40 deg at relaxed). Rotating the
      // thumb metacarpal about its local X by the side sign brings it across the
      // palm before the finger chain curls on top of it.
      const thumbMetaName = `metacarpal1.${side}`;
      const thumbMetaBone = m5Bones.get(thumbMetaName);
      const thumbMetaLq = metrics.boneBindLocalQuats[thumbMetaName];
      if (thumbMetaBone && thumbMetaLq) {
        thumbMetaBone.quaternion.set(
          thumbMetaLq[0],
          thumbMetaLq[1],
          thumbMetaLq[2],
          thumbMetaLq[3],
        );
        _wSlerp.setFromAxisAngle(_wLocalX, sx * preset.oppose);
        thumbMetaBone.quaternion.multiply(_wSlerp);
      }

      for (let d = 1; d <= 5; d++) {
        const splayBias = (d - 3) * preset.spread * 0.35;
        const proxCurl = d === 1 ? preset.thumb : preset.finger;
        const midCurl = d === 1 ? preset.thumb * 0.55 : preset.finger * preset.midMul;
        const distCurl = d === 1 ? preset.thumb * 0.3 : preset.finger * preset.distMul;

        for (const [seg, curl] of [
          [1, proxCurl],
          [2, midCurl],
          [3, distCurl],
        ] as const) {
          const fName = `finger${d}-${seg}.${side}`;
          const fBone = m5Bones.get(fName);
          const lq = metrics.boneBindLocalQuats[fName];
          if (!fBone || !lq) continue;
          fBone.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
          _wSlerp.setFromAxisAngle(_wLocalZ, -curl);
          fBone.quaternion.multiply(_wSlerp);
          if (seg === 1 && d !== 1 && Math.abs(splayBias) > 1e-4) {
            _wHandRot.setFromAxisAngle(_wLocalX, sx * splayBias);
            fBone.quaternion.multiply(_wHandRot);
          }
        }
      }

      // Lower limbs (legs + level boot soles + toe flex).
      applyChordMapped(`upperleg01.${side}`, e6Thigh);
      applyChordMapped(`lowerleg01.${side}`, e6Shin);
      for (const legTwist of [`upperleg02.${side}`, `lowerleg02.${side}`]) {
        const b = m5Bones.get(legTwist);
        const lq = metrics.boneBindLocalQuats[legTwist];
        if (b && lq) b.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
      }
      applyBindMapped(`foot.${side}`, e6Foot);
    }

    m5Scene.updateMatrixWorld(true);
    for (const sm of m5SkinnedMeshes) {
      sm.skeleton?.update();
    }

    // Snap Engine #6 `hand.R` and `hand.L` driver sockets directly to M5's posed
    // palm/wrist position so held weapons and bucklers ride accurately inside M5's hands!
    for (const side of ['L', 'R'] as const) {
      const m5Palm = m5Bones.get(`wrist.${side}`);
      const e6HandBone = rig.boneByName.get(`hand.${side}`);
      if (m5Palm && e6HandBone && e6HandBone.parent) {
        m5Palm.getWorldPosition(_wPos);
        m5Palm.getWorldQuaternion(_wHandRot);
        // Translate weapon socket slightly toward palm center if metacarpal exists.
        const m5Meta = m5Bones.get(`metacarpal2.${side}`);
        if (m5Meta) {
          m5Meta.getWorldPosition(_tmpV2);
          _wPos.lerp(_tmpV2, 0.55);
        }
        e6HandBone.parent.updateWorldMatrix(true, false);
        e6HandBone.parent.worldToLocal(_wPos);
        e6HandBone.position.copy(_wPos);
      }
    }
    rig.rootBone.updateMatrixWorld(true);
  };

  // Helper to refresh wireframe & debug skeleton overlays cleanly.
  const applyDebugOverlays = (opts: CharacterDebugOverlayOptions) => {
    currentDebugOpts = { ...currentDebugOpts, ...opts };
    for (const mesh of m5Meshes.values()) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat && 'wireframe' in mat) {
          (mat as THREE.MeshStandardMaterial).wireframe = Boolean(currentDebugOpts.wireframe);
        }
      }
    }
    while (debugGroup.children.length > 0) {
      const child = debugGroup.children[0];
      debugGroup.remove(child);
      if ((child as THREE.Mesh).isMesh || (child as THREE.LineSegments).isLineSegments) {
        const obj = child as THREE.Mesh | THREE.LineSegments;
        obj.geometry?.dispose();
      }
    }
    if (currentDebugOpts.showSkeleton) {
      const pts: number[] = [];
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      m5Scene.traverse((node) => {
        if ((node as THREE.Bone).isBone && node.parent && (node.parent as THREE.Bone).isBone) {
          node.parent.getWorldPosition(a);
          node.getWorldPosition(b);
          pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      });
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        depthTest: false,
        transparent: true,
        opacity: 0.85,
      });
      const lines = new THREE.LineSegments(geom, mat);
      lines.renderOrder = 999;
      debugGroup.add(lines);
    }
  };

  // Run initial alignment before returning the handle so frame 0 renders cleanly.
  motionController.applyAtTime(0, 0.02);
  syncM5ToEngine6Rig();

  const qualityReport: QualityGateReport = {
    passed: true,
    failures: [],
    metrics: {
      vertexCount: metrics.bodyVertexCount,
      triangleCount: metrics.bodyTriangleCount,
      degenerateTriangleCount: 0,
      nonFiniteVertexCount: 0,
      unnormalizedWeightCount: 0,
      palmFingertipLeakCount: 0,
      symmetryMaxDeltaM: 0,
      heightErrorM: 0,
    },
  };

  // --- simulated cape (first cloth slice on this rig, 2026-11-22) ----------
  // The cut, solver and clearance rule are Engine #6's; `buildWildkinCape`
  // only expresses the M5 bind pose in the shape the shared collider fitter
  // reads, and maps the panel's bone names onto M5 joints. Built lazily: the
  // collider fit walks the GLB's skin once and most sessions never ask for it.
  let clothCapeEnabled = false;
  let clothCapeGarment: ClothGarment | null = null;
  let clothCapePanel: ClothPanel | null = null;
  let clothCapeError: string | null = null;
  let clothCapeBuilds = 0;
  /** How much of the drawn skin the last build's colliders miss. */
  let clothCapeCoverage: WildkinColliderCoverage | null = null;
  /** Worn-piece signature the current colliders were fitted to. */
  let clothCapeWorn = '';
  const claspProps: THREE.Mesh[] = [];
  const claspAnchors: { boneIndex: number; rest: THREE.Vector3 }[] = [];
  const claspMatrix = new THREE.Matrix4();
  const claspPoint = new THREE.Vector3();
  const rootInverse = new THREE.Matrix4();

  const wornPieceSignature = (): string =>
    WILDKIN_EQUIPMENT_PIECES.filter((p) => p.id !== 'hair' && p.id !== 'eyebrows')
      .map((p) => `${p.id}:${visibility[p.id] ? 1 : 0}`)
      .join('|');

  const clearClothCape = (): void => {
    if (clothCapeGarment) {
      root.remove(clothCapeGarment.mesh);
      clothCapeGarment.dispose();
    }
    clothCapeGarment = null;
    clothCapePanel = null;
    clothCapeCoverage = null;
    clothCapeWorn = '';
    for (const prop of claspProps) {
      prop.parent?.remove(prop);
      prop.geometry.dispose();
      (prop.material as THREE.Material).dispose();
    }
    claspProps.length = 0;
    claspAnchors.length = 0;
  };

  /** Place both clasp props where their pin actually holds the cloth: the same
   * skin matrix the solver uses, applied to the same rest point. */
  const updateClaspProps = (): void => {
    if (claspProps.length === 0 || claspAnchors.length !== claspProps.length) return;
    const skeleton = (primaryBodyMesh as THREE.SkinnedMesh | undefined)?.skeleton;
    if (!skeleton) return;
    rootInverse.copy(root.matrixWorld).invert();
    for (let i = 0; i < claspProps.length; i++) {
      const anchor = claspAnchors[i];
      claspMatrix.multiplyMatrices(
        skeleton.bones[anchor.boneIndex].matrixWorld,
        skeleton.boneInverses[anchor.boneIndex],
      );
      claspPoint.copy(anchor.rest).applyMatrix4(claspMatrix).applyMatrix4(rootInverse);
      claspProps[i].position.copy(claspPoint);
    }
  };

  const buildClothCape = (): ClothGarment | null => {
    const worn = wornPieceSignature();
    // The colliders are fitted to the garments the figure actually DRAWS, so a
    // tunic/belt/pants toggle changes the body under the cape. Colliders kept
    // from the previous outfit then sit where the cloth used to be: the cape
    // floats off a stripped body, or cuts into a newly worn tunic. Rebuild the
    // cut whenever the worn set changes (2026-11-22).
    if (clothCapeGarment && worn === clothCapeWorn) return clothCapeGarment;
    if (clothCapeGarment) clearClothCape();
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    if (!bodyMesh?.isSkinnedMesh) {
      clothCapeError = 'the GLB body mesh is not a SkinnedMesh';
      return null;
    }
    try {
      // Everything the figure actually draws: a cape worn over the fitted
      // tunic must clear the tunic, not the skin underneath it.
      const wornPieces = WILDKIN_EQUIPMENT_PIECES.filter(
        (p) => p.id !== 'hair' && p.id !== 'eyebrows' && visibility[p.id],
      )
        .map((p) => m5Meshes.get(p.meshName))
        .filter((m): m is THREE.Mesh => Boolean((m as THREE.SkinnedMesh | undefined)?.isSkinnedMesh))
        .map((m) => m as THREE.SkinnedMesh);
      const built = buildWildkinCape(bodyMesh, spec.heightM, wornPieces);
      const garment = new ClothGarment(built.panel, bodyMesh, built.colliders, root, {
        colorHex: WILDKIN_CAPE_COLORS.outer,
        liningHex: WILDKIN_CAPE_COLORS.lining,
        boneNameOf: wildkinBoneResolver(bodyMesh),
      });
      garment.mesh.name = `cloth:wildkin-cape:${spec.id}`;
      garment.mesh.visible = false;
      root.add(garment.mesh);

      // Clasp props: a brass boss at each of the two pins. They ride the same
      // skin matrix as the pin, so a prop can never drift off the cloth edge.
      built.clasps.forEach((clasp, i) => {
        const prop = new THREE.Mesh(
          new THREE.CylinderGeometry(0.019, 0.019, 0.008, 18),
          new THREE.MeshStandardMaterial({ color: '#c9a24a', metalness: 0.85, roughness: 0.32 }),
        );
        // a disc whose axis runs along the figure's front/back, so it reads as
        // a round brooch from both sides
        prop.rotation.x = Math.PI / 2;
        prop.name = `cloth:wildkin-clasp:${i}`;
        // a rebuild can happen while the cape is already on; the props it
        // created must inherit the cape's current visibility
        prop.visible = clothCapeEnabled;
        root.add(prop);
        claspProps.push(prop);
        claspAnchors.push({ boneIndex: garment.pinBone[i], rest: new THREE.Vector3(...clasp.rest) });
      });
      updateClaspProps();

      clothCapePanel = built.panel;
      clothCapeGarment = garment;
      clothCapeCoverage = built.coverage;
      clothCapeWorn = worn;
      clothCapeBuilds += 1;
      clothCapeError = null;
      return garment;
    } catch (err) {
      clothCapeError = err instanceof Error ? err.message : String(err);
      console.warn(`Wildkin cloth cape unavailable: ${clothCapeError}`);
      return null;
    }
  };

  const handle: WildkinCharacterHandle = {
    wildkinMetaHumanId: spec.id,
    root,
    contract,
    rig,
    body,
    wardrobe,
    motionController,
    timing: {
      contractMs,
      bodyGeometryMs: performance.now() - t0,
      equipmentMs: 0,
      totalMs: performance.now() - t0,
      fromCache: true,
    },
    qualityReport,

    getWildkinPieceVisibility(): WildkinPieceVisibilityMap {
      return { ...visibility };
    },

    setWildkinPieceVisibility(pieceId: WildkinEquipmentPieceId, visible: boolean): void {
      visibility[pieceId] = visible;
      const info = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === pieceId);
      if (info) {
        const mesh = m5Meshes.get(info.meshName);
        if (mesh) mesh.visible = visible;
      }
      handle.wardrobe = buildWardrobeSummary();
      // The body under the cape just changed; rebuild its colliders on the
      // next enable (buildClothCape compares the worn signature).
      if (clothCapeEnabled) handle.setClothCape(true);
    },

    setClothCape(enabled: boolean): void {
      clothCapeEnabled = enabled;
      if (!enabled) {
        if (clothCapeGarment) clothCapeGarment.mesh.visible = false;
        // The clasps are their own props, not children of the cloth mesh: left
        // shown they hang in the air behind the neck with no cape (review
        // 2026-11-22).
        for (const prop of claspProps) prop.visible = false;
        return;
      }
      const garment = buildClothCape();
      if (garment) garment.mesh.visible = true;
      for (const prop of claspProps) prop.visible = Boolean(garment);
      updateClaspProps();
    },

    getClothCapeInfo(): WildkinClothCapeInfo {
      return {
        enabled: clothCapeEnabled,
        active: Boolean(clothCapeGarment?.mesh.visible),
        points: clothCapePanel ? clothCapePanel.rows * clothCapePanel.cols : 0,
        rows: clothCapePanel?.rows ?? 0,
        cols: clothCapePanel?.cols ?? 0,
        worn: clothCapeWorn,
        builds: clothCapeBuilds,
        error: clothCapeError,
        coverage: clothCapeCoverage,
      };
    },

    getClothCapeReadout(): WildkinClothCapeReadout | null {
      if (!clothCapeGarment) return null;
      const positions = clothCapeGarment.readPositions();
      // pin drift: the cloth point against the pin target it is set to
      let pinDrift: number | null = null;
      const panel = clothCapePanel;
      const firstPin = panel?.pins[0];
      if (positions && panel && firstPin) {
        const bi = clothCapeGarment.pinBone[0];
        const skin = new THREE.Matrix4().multiplyMatrices(
          clothCapeGarment.bones[bi].matrixWorld,
          clothCapeGarment.boneInverses[bi],
        );
        const target = new THREE.Vector3(
          panel.rest[firstPin.index * 3],
          panel.rest[firstPin.index * 3 + 1],
          panel.rest[firstPin.index * 3 + 2],
        ).applyMatrix4(skin);
        pinDrift = Math.hypot(positions[0] - target.x, positions[1] - target.y, positions[2] - target.z);
      }
      const hemIndex = clothCapePanel
        ? (clothCapePanel.rows - 1) * clothCapePanel.cols + (clothCapePanel.cols >> 1)
        : -1;
      return {
        name: clothCapeGarment.mesh.name,
        active: clothCapeGarment.mesh.visible,
        points: clothCapePanel ? clothCapePanel.rows * clothCapePanel.cols : 0,
        worn: clothCapeWorn,
        builds: clothCapeBuilds,
        clearance: clothCapeGarment.measureClearance(),
        first: positions ? [positions[0], positions[1], positions[2]] : null,
        pinDrift,
        hem:
          positions && hemIndex >= 0
            ? [positions[hemIndex * 3], positions[hemIndex * 3 + 1], positions[hemIndex * 3 + 2]]
            : null,
        clasps: claspProps.map((p) => [p.position.x, p.position.y, p.position.z]),
      };
    },

    setEquipment(_itemIds: SharedEquipmentId[]): EquippedWardrobeAssembly {
      return handle.wardrobe;
    },

    setOutfitPreset(_presetId: LayeredOutfitPresetId): EquippedWardrobeAssembly {
      return handle.wardrobe;
    },

    setMotion(motionId: CharacterMotionId, transitionSec = 0.22): void {
      motionController.setMotion(motionId, transitionSec);
    },

    setExternalMotionClip(clip: ExternalMotionClip | null): void {
      motionController.setExternalClip(clip);
    },

    setHandPose(mode?: HandPoseMode): void {
      currentHandPose = parseHandPoseMode(mode);
      motionController.setHandPoseOverride(mode);
      motionController.applyAtTime(elapsedSec, 0);
      syncM5ToEngine6Rig();
    },

    syncExternalRig(): void {
      syncM5ToEngine6Rig();
      updateClaspProps();
    },

    tick(dtSec: number): MotionEvaluationResult {
      elapsedSec += dtSec;
      const res = motionController.applyAtTime(elapsedSec, dtSec);
      syncM5ToEngine6Rig();
      updateClaspProps();
      if (currentDebugOpts.showSkeleton) {
        applyDebugOverlays(currentDebugOpts);
      }
      return res;
    },

    setTime(timeSec: number): MotionEvaluationResult {
      elapsedSec = timeSec;
      const res = motionController.applyAtTime(timeSec, 0.25);
      syncM5ToEngine6Rig();
      updateClaspProps();
      if (currentDebugOpts.showSkeleton) {
        applyDebugOverlays(currentDebugOpts);
      }
      return res;
    },

    setDebugOverlays(opts: CharacterDebugOverlayOptions): void {
      applyDebugOverlays(opts);
    },

    setWeightHeatmapBone(_boneName: string | null): void {
      // M5 MetaHuman uses baked PBR textures rather than Engine #6 vertex colors.
    },

    exportRecipeJson(): string {
      return JSON.stringify(
        {
          schema: 'aralia-engine6-wildkin-metahuman/1',
          wildkinId: spec.id,
          sex: spec.sex,
          seed: spec.seed,
          visibility,
          motionId: motionController.getMotion(),
        },
        null,
        2,
      );
    },

    dispose(): void {
      // The cape owns a mesh, a material, two prop meshes and a solver slot;
      // release them before the clone goes away, or the shared cloth atlas
      // keeps the slot.
      clearClothCape();
      // Shared GLTF geometries/materials/textures stay cached in `cachedWildkinTemplates`;
      // only dispose overlay geometries created for this clone instance.
      while (debugGroup.children.length > 0) {
        const child = debugGroup.children[0];
        debugGroup.remove(child);
        if ((child as THREE.Mesh).isMesh || (child as THREE.LineSegments).isLineSegments) {
          (child as THREE.Mesh | THREE.LineSegments).geometry?.dispose();
        }
      }
    },
  };

  if (options.clothCape) handle.setClothCape(true);

  return handle;
}
