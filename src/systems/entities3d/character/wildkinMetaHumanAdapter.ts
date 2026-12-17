// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/index.ts
 * Imports: 13 files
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
//
// READING GUIDE (WHERE TO FIND THINGS):
//   1. Catalog & Piece Visibility (~L107) — `WILDKIN_METAHUMAN_CATALOG` (`wildkin_male_3817`,
//      `wildkin_female_3817`), fitted mesh toggles (tunic, belt, trousers, boots, hair),
//      and `WildkinCharacterHandle` / `WildkinClothCapeInfo` contracts.
//   2. Template Loading & 3-Axis Rest Alignment (~L322) — One-time GLTF load + metric
//      measurement (`measureWildkinTemplateMetrics`) and `computeM5ThreeAxisRestQuat`,
//      which aligns M5's twisted A-pose forearm/wrist frames (`< 0.5 deg` twist error)
//      to Engine #6's canonical vertical I-pose (`-Y` distal, `±X` palmar, `+Z` thumb).
//   3. Driver Contract Synthesis (~L650) — `buildWildkinDriverContract` builds a hidden
//      57-joint Engine #6 driver skeleton matching M5's exact bone heights and segment
//      lengths so MotionBricks, foot-lock IK, and stage props work unchanged.
//   4. M5 5-Digit Hand Curl Solver (~L791) — `M5_HAND_CURL_PRESETS` and
//      `applyM5HandCurlWeights` keep `metacarpal1`/`metacarpal2` rigid, curl 3-joint
//      fingers around local `+X`, and drive true `finger1-1..3` thumb opposition.
//   5. Character Assembly & Runtime Rig Follower (~L949) — `assembleWildkinMetaHumanCharacter`
//      and `syncM5ToEngine6Rig` (~L1143) transfer driver poses onto all 163 M5 bones,
//      slerp forearm twist (`lowerarm02`), sync live hand weights, and seat `hand.R`/`hand.L`
//      weapon sockets inside M5's palm pocket.
//   6. Simulated Cloth Cape & SDF/Skin Shells (~L1404) — `withNeutralBakePose`,
//      `buildClothCape`, 3D SDF collider shells (`ensureColliderShell`), exact per-garment
//      surface shells (`ensureSkinShell`), and flush upper-back brooch clasps.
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
  type CharacterMotionId,
  type ExternalMotionClip,
  type HandPoseMode,
  type HandPoseWeights,
  type MotionEvaluationResult,
} from './motionDriver';
import type { QualityGateReport } from './acceptanceFixtures';
import type {
  CharacterDebugOverlayOptions,
  ProceduralCharacterHandle,
} from './index';
import { ClothGarment, type ClothClearance } from '../three/cloth/clothGarment';
import {
  createLiveSdfShellOverlay,
  type LiveSdfShellOverlay,
} from '../three/cloth/liveSkinnedSdf';
import { JoltClothGarment } from '../three/cloth/joltClothGarment';
import { NedoClothGarment, type NedoClothTelemetry } from '../three/cloth/nedoClothGarment';
import {
  NedoLiveSdf,
  createNedoLiveSdfOverlay,
  type NedoLiveSdfOverlay,
} from '../three/cloth/nedoLiveSdf';
import {
  NedoSkinnedClothMesh,
  type WildkinFittedClothRole,
} from '../three/cloth/nedoSkinnedClothMesh';
import type { ClothEngine } from '../three/assembleEntity';
import type { ClothPanel } from '../three/cloth/garmentPanels';
import type { ClothCollider } from '../three/cloth/bodyColliders';
import type { ClothSdfColliderSet } from '../three/cloth/sdfColliders';
import {
  createColliderShellOverlay,
  createSdfColliderShellOverlay,
  type ColliderShellOverlay,
} from '../three/cloth/colliderShellOverlay';
import { createSkinShell, type SkinShell, type SkinShellSurface } from '../three/cloth/skinShell';
import {
  WILDKIN_CAPE_COLORS,
  buildWildkinCape,
  canonicalM5Name,
  wildkinBoneResolver,
  wildkinClothColliders,
  wildkinSdfColliders,
  type WildkinColliderCoverage,
} from './wildkinCloth';
import {
  SHOWCASE_SLUNG_GEAR_ITEMS,
  buildExtraShowcaseGarments,
  buildSkinnedSlungGearMeshes,
  cloneClothShowcaseConfig,
  createDefaultClothShowcaseConfig,
  hasExtraShowcaseCloth,
  showcaseConfigSignature,
  type ClothShowcaseConfig,
  type SlungGearAssembly,
} from './showcaseClothAndGear';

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

/** Line colour per exact-shell layer: the body green the fitted grid uses, so
 * the two overlays read as one language, then one hue per garment so a layer
 * can be named at a glance in the studio. */
const SKIN_SHELL_COLORS: Readonly<Record<string, number>> = {
  body: 0x22c55e,
  tunic: 0x38bdf8,
  belt: 0xf59e0b,
  pants: 0xa78bfa,
  leftBoot: 0xf472b6,
  rightBoot: 0xfb7185,
};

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
  setClothEngine(engine: ClothEngine): void;
  /** Live solver telemetry when `clothEngine === 'nedo'`, or null otherwise. */
  getNedoTelemetry?: () => NedoClothTelemetry | null;
  /** Drop the cut and rebuild it on the CURRENT pose, which also re-initialises
   * the cloth from its rest drape. `setClothCape(false)` then `(true)` is not
   * enough: the worn signature is unchanged, so `buildClothCape` hands back the
   * same garment and the sheet keeps its state. The rendered check uses this as
   * its start line (2026-11-23). */
  resetClothCape(): boolean;
  getClothCapeInfo(): WildkinClothCapeInfo;
  /** Live clearance + motion readback for the rendered check. Null until the
   * cape has been built. */
  getClothCapeReadout(): WildkinClothCapeReadout | null;
  /** Toggle live 3D X-ray visualization of cloth triangles clipping body/clothing (Jolt only). */
  setClothClipViz(enabled: boolean): void;
  /** Toggle auto-freeze of cloak + model callback the instant a clip is detected (Jolt only). */
  setClothPauseOnClip(
    enabled: boolean,
    onDetected?: ((stats: { clippedTris: number; tightVerts: number; worstDepthMm: number }) => void) | null,
  ): void;
  /** Freeze or unfreeze the Jolt cloth simulation (used when resuming after a clip-pause). */
  setClothClipFrozen(frozen: boolean): void;
  /** Live counts from the cloth clipping visualizer (null when Jolt cape is not active). */
  getClothClipVizStats(): { clippedTris: number; tightVerts: number; worstDepthMm: number } | null;
  /** Toggle multi-garment showcase (`cloak`, `robe`, `hood`, `tabard`, `skirt`) and slung gear (`quiver`, `lute`, `back_shield`). */
  setClothShowcase(cfg: ClothShowcaseConfig): void;
  getClothShowcase(): ClothShowcaseConfig;
  /** Active simulated cloth garments (for live raycast / 3D Cloak Tug in Doll Poser 2.0). */
  getActiveClothHandles(): Array<ClothGarment | JoltClothGarment | NedoClothGarment | NedoSkinnedClothMesh>;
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
  /** Where each clasp sits against the DRAWN back, measured at build time on
   * the fitted worn skin: the rear-most surface near it, the clasp's own rest z,
   * and the gap between them (m; positive = the clasp floats behind the back,
   * ~0 = lying on it). A clasp held off by the collider shell rather than the
   * tunic is exactly what "the brooches float" looked like from behind, and
   * no clearance number can see it (2026-11-24). */
  claspSeat: { index: number; rearZ: number; restZ: number; gapM: number }[] | null;
  /** The drawn collision shell (studio debug toggle): null until it is built.
   * `sections` is how many fitted colliders the grid is made of. */
  shell: { visible: boolean; sections: number } | null;
  /** The EXACT shells (studio debug toggle): one lattice per drawn surface,
   * sampled from that surface's own mesh. Null until built. */
  skinShell: {
    visible: boolean;
    samples: number;
    layers: { id: string; label: string; sections: number; samples: number }[];
  } | null;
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
  palmKnuckleDistM: number;
  palmWidthM: number;
  boneBindWorldQuats: Record<string, [number, number, number, number]>;
  boneBindLocalPositions: Record<string, Vec3>;
  boneBindLocalQuats: Record<string, [number, number, number, number]>;
  /** World bind quaternion composed with I-pose limb / 3-axis hand-forearm alignment. */
  chordRestQuats: Record<string, [number, number, number, number]>;
  /** Triangle counts recorded per named piece mesh in the GLB. */
  meshTriangles: Record<string, number>;
  bodyVertexCount: number;
  bodyTriangleCount: number;
}

const _mBasis = new THREE.Matrix4();
const _mDist = new THREE.Vector3();
const _mRad = new THREE.Vector3();
const _mPalm = new THREE.Vector3();
const _mX = new THREE.Vector3();
const _mY = new THREE.Vector3();
const _mZ = new THREE.Vector3();

/**
 * Computes an exact 3-axis orthonormal I-pose rest quaternion for an M5 forearm or wrist bone.
 * Unlike single-axis chord alignment (`setFromUnitVectors`), which leaves ~17-20 degrees of
 * twist error around the bone axis, aligning both distal limb direction (`-Y`) and the
 * ulnar->radial palm vector (`+Z`) guarantees true medial palm orientation (`-X` L / `+X` R)
 * for finger curls, forearm twist blending, and held weapon sockets.
 */
export function computeM5ThreeAxisRestQuat(
  side: 'L' | 'R',
  chordDir: THREE.Vector3,
  ulnToRadDir: THREE.Vector3,
  bindWorldQuat: THREE.Quaternion,
): THREE.Quaternion {
  _mDist.copy(chordDir);
  if (_mDist.lengthSq() < 1e-10) return bindWorldQuat.clone();
  _mDist.normalize();

  _mRad.copy(ulnToRadDir).addScaledVector(_mDist, -ulnToRadDir.dot(_mDist));
  if (_mRad.lengthSq() < 1e-10) {
    // Degenerate radial hint fallback: preserve single-axis alignment safely.
    const fallbackAlign = new THREE.Quaternion().setFromUnitVectors(_mDist, _downVec);
    return fallbackAlign.multiply(bindWorldQuat).normalize();
  }
  _mRad.normalize();

  // Left palm medial normal points toward -X (`dist x rad`); right points toward +X (`rad x dist`).
  if (side === 'L') {
    _mPalm.crossVectors(_mDist, _mRad).normalize();
    _mX.copy(_mPalm).negate();
  } else {
    _mPalm.crossVectors(_mRad, _mDist).normalize();
    _mX.copy(_mPalm);
  }
  _mY.copy(_mDist).negate();
  _mZ.copy(_mRad);

  _mBasis.makeBasis(_mX, _mY, _mZ);
  const qAlignFull = new THREE.Quaternion().setFromRotationMatrix(_mBasis).invert();
  return qAlignFull.multiply(bindWorldQuat).normalize();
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
  const f2L = wPos('finger2-1.L');
  const f3L = wPos('finger3-1.L');
  const f5L = wPos('finger5-1.L');
  const upperArmLenM = shL.distanceTo(elL);
  const foreArmLenM = elL.distanceTo(wrL);
  const palmKnuckleDistM = Math.max(0.06, wrL.distanceTo(f3L));
  const palmWidthM = Math.max(0.04, f2L.distanceTo(f5L));
  // Anatomical wrist-to-fingertip ratio (~1.66x wrist-to-middle-MCP distance) matches M5's actual skin mesh.
  const handLenM = palmKnuckleDistM * 1.66;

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

  // Precompute chord-aligned I-pose rest quaternions:
  // - Legs and upper arms match Engine #6 vertical (-Y) limb direction cleanly.
  // - Forearms (`lowerarm01`) and wrists (`wrist`) use full 3-axis orthonormal basis alignment
  //   anchored to M5's index-vs-pinky palm vector so palms and held weapons never twist ~20 deg off-axis.
  const chordRestQuats: Record<string, [number, number, number, number]> = {};
  const chordPairs: ReadonlyArray<readonly [string, string]> = [
    ['upperleg01.L', 'lowerleg01.L'],
    ['lowerleg01.L', 'foot.L'],
    ['upperleg01.R', 'lowerleg01.R'],
    ['lowerleg01.R', 'foot.R'],
    ['upperarm01.L', 'lowerarm01.L'],
    ['upperarm01.R', 'lowerarm01.R'],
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

  for (const side of ['L', 'R'] as const) {
    const ulnToRad = _tmpV2.subVectors(wPos(`finger2-1.${side}`), wPos(`finger5-1.${side}`));
    for (const [bName, childName] of [
      [`lowerarm01.${side}`, `wrist.${side}`],
      [`wrist.${side}`, `finger3-1.${side}`],
    ] as const) {
      const chordDir = _tmpV1.subVectors(wPos(childName), wPos(bName));
      const rest3 = computeM5ThreeAxisRestQuat(side, chordDir, ulnToRad, wQuat(bName));
      chordRestQuats[bName] = [rest3.x, rest3.y, rest3.z, rest3.w];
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
    palmKnuckleDistM,
    palmWidthM,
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

/** Preloads a Wildkin M5 GLB template into the shared session cache ahead of first spawn. */
export async function preloadWildkinMetaHumanTemplate(
  id: Exclude<WildkinMetaHumanId, 'none'>,
): Promise<void> {
  await loadWildkinTemplate(id);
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
const _wLocalY = new THREE.Vector3(0, 1, 0);
const _wLocalZ = new THREE.Vector3(0, 0, 1);
const _wHandRot = new THREE.Quaternion();
const _wOutwardTilt = new THREE.Quaternion();
const _wChestFwd = new THREE.Vector3();
const _wChestUp = new THREE.Vector3();
const _wChestLeft = new THREE.Vector3();

/**
 * Calibration parameters (radians) for MetaHuman M5's 163-joint hand rig.
 * Driven by true `finger1-1..3` thumb opposition (never `metacarpal1`, which is M5's
 * index metacarpal!) plus gentle ulnar cupping on `metacarpal3..4` and natural cascade
 * curls across `finger2..5` (`index < middle < ring < pinky`).
 */
export interface M5HandCurlPreset {
  mcp: number;
  pip: number;
  dip: number;
  spread: number;
  cup: number;
  thumbOpp: number;
  thumbFlex: number;
  thumbMid: number;
  thumbDist: number;
  thumbRoll: number;
}

export const M5_HAND_CURL_PRESETS: Readonly<Record<HandPoseMode, M5HandCurlPreset>> = {
  open: { mcp: -0.18, pip: -0.10, dip: -0.05, spread: 0.14, cup: 0.00, thumbOpp: -0.06, thumbFlex: -0.14, thumbMid: -0.06, thumbDist: -0.05, thumbRoll: 0.00 },
  relaxed: { mcp: 0.16, pip: 0.34, dip: 0.22, spread: 0.02, cup: 0.04, thumbOpp: 0.04, thumbFlex: 0.22, thumbMid: 0.18, thumbDist: 0.12, thumbRoll: 0.10 },
  grasp: { mcp: 0.62, pip: 0.94, dip: 0.48, spread: -0.03, cup: 0.14, thumbOpp: 0.28, thumbFlex: 0.42, thumbMid: 0.44, thumbDist: 0.34, thumbRoll: 0.32 },
  fist: { mcp: 1.18, pip: 1.45, dip: 0.88, spread: -0.06, cup: 0.22, thumbOpp: 0.40, thumbFlex: 0.68, thumbMid: 0.72, thumbDist: 0.52, thumbRoll: 0.48 },
};

const M5_DIGIT_CASCADE: ReadonlyArray<number> = [0, 1.0, 0.92, 1.0, 1.08, 1.16];
const M5_PRESET_KEYS: ReadonlyArray<HandPoseMode> = ['open', 'relaxed', 'grasp', 'fist'];

/**
 * Applies blended `HandPoseWeights` onto a Wildkin M5 hand (`L` or `R`) relative to its
 * exact bind-pose local quaternions: keeps index/middle metacarpals rigid, adds subtle
 * ulnar palm cupping on `metacarpal3..4`, opposes & flexes the real thumb (`finger1-1..3`),
 * and fans/curls fingers `2..5` with natural cascade ratios.
 */
export function applyM5HandCurlWeights(
  side: 'L' | 'R',
  weights: HandPoseWeights,
  getBone: (name: string) => THREE.Object3D | undefined,
  getBindLocalQuat: (name: string) => readonly [number, number, number, number] | undefined,
): void {
  const sx = side === 'L' ? 1 : -1;
  const wSum = Math.max(1e-6, weights.open + weights.relaxed + weights.grasp + weights.fist);
  let mcp = 0;
  let pip = 0;
  let dip = 0;
  let spread = 0;
  let cup = 0;
  let thumbOpp = 0;
  let thumbFlex = 0;
  let thumbMid = 0;
  let thumbDist = 0;
  let thumbRoll = 0;

  for (const mode of M5_PRESET_KEYS) {
    const w = (weights[mode] ?? 0) / wSum;
    const p = M5_HAND_CURL_PRESETS[mode];
    mcp += p.mcp * w;
    pip += p.pip * w;
    dip += p.dip * w;
    spread += p.spread * w;
    cup += p.cup * w;
    thumbOpp += p.thumbOpp * w;
    thumbFlex += p.thumbFlex * w;
    thumbMid += p.thumbMid * w;
    thumbDist += p.thumbDist * w;
    thumbRoll += p.thumbRoll * w;
  }

  // Always restore all 4 metacarpals to bind pose first so index (`metacarpal1`) never
  // twists across the palm; apply gentle transverse palm arch only on ring & pinky (`3`, `4`).
  for (let m = 1; m <= 4; m++) {
    const mName = `metacarpal${m}.${side}`;
    const mBone = getBone(mName);
    const lq = getBindLocalQuat(mName);
    if (!mBone || !lq) continue;
    mBone.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
    if (m >= 3 && Math.abs(cup) > 1e-4) {
      const cupMul = m === 3 ? 0.45 : 1.0;
      _wSlerp.setFromAxisAngle(_wLocalZ, -cup * cupMul);
      mBone.quaternion.multiply(_wSlerp);
    }
  }

  // True thumb opposition & flexion on `finger1-1..3` (anatomical TMC + MCP + IP).
  for (const seg of [1, 2, 3] as const) {
    const tName = `finger1-${seg}.${side}`;
    const tBone = getBone(tName);
    const lq = getBindLocalQuat(tName);
    if (!tBone || !lq) continue;
    tBone.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
    if (seg === 1) {
      _wSlerp.setFromAxisAngle(_wLocalZ, -thumbFlex);
      tBone.quaternion.multiply(_wSlerp);
      if (Math.abs(thumbOpp) > 1e-4) {
        _wSlerp.setFromAxisAngle(_wLocalX, sx * thumbOpp);
        tBone.quaternion.multiply(_wSlerp);
      }
      if (Math.abs(thumbRoll) > 1e-4) {
        _wSlerp.setFromAxisAngle(_wLocalY, sx * thumbRoll);
        tBone.quaternion.multiply(_wSlerp);
      }
    } else {
      const bend = seg === 2 ? thumbMid : thumbDist;
      _wSlerp.setFromAxisAngle(_wLocalZ, -bend);
      tBone.quaternion.multiply(_wSlerp);
    }
  }

  // Four fingers (`finger2..5`): cascade curl (`index < middle < ring < pinky`) + radial/ulnar fan.
  for (let d = 2; d <= 5; d++) {
    const cascade = M5_DIGIT_CASCADE[d];
    const splayBias = (3 - d) * spread * 0.42;
    for (const [seg, baseCurl] of [
      [1, mcp],
      [2, pip],
      [3, dip],
    ] as const) {
      const fName = `finger${d}-${seg}.${side}`;
      const fBone = getBone(fName);
      const lq = getBindLocalQuat(fName);
      if (!fBone || !lq) continue;
      fBone.quaternion.set(lq[0], lq[1], lq[2], lq[3]);
      _wSlerp.setFromAxisAngle(_wLocalZ, -baseCurl * cascade);
      fBone.quaternion.multiply(_wSlerp);
      if (seg === 1 && Math.abs(splayBias) > 1e-4) {
        _wHandRot.setFromAxisAngle(_wLocalX, sx * splayBias);
        fBone.quaternion.multiply(_wHandRot);
      }
    }
  }
}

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
    clothEngine?: ClothEngine;
    /** Enables NeDO dynamic cloth simulation on fitted GLB tunic & pants (default true for Studio). */
    enableNedoFittedClothes?: boolean;
    /** Enables GPU Jump-Flooding LiveSdf volume (default true for Studio; disable for World3D moving actors). */
    enableNedoLiveSdf?: boolean;
    /** Skips slow CPU live skinned mesh grid when bone-local SDF bricks handle collision (default false). */
    skipNedoLiveMeshGrid?: boolean;
    /** Optional max NeDO solver iterations per step (default uses tuning preset). */
    nedoMaxIterations?: number;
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

  // Collision-shell overlay (studio debug toggle). Parented to `root`, NOT to
  // `debugGroup`: `applyDebugOverlays` clears that group on every skeleton
  // frame, and the shell must survive that. `ensureColliderShell` builds it
  // once the cloth colliders exist (Wildkin M5 only — the procedural contract
  // has no cloth shell, so its overlay stays the capsule picture).
  let colliderShell: ColliderShellOverlay | null = null;
  let liveSdfShell: LiveSdfShellOverlay | null = null;
  let nedoLiveSdfShell: NedoLiveSdfOverlay | null = null;
  /** Build/outfit signature the drawn shell was made from. */
  let colliderShellKey = '';
  /** Colliders fitted for the shell alone, when no cape garment exists. */
  let colliderShellStandalone: ClothCollider[] | null = null;
  let colliderShellStandaloneSdf: ClothSdfColliderSet | null = null;
  let colliderShellStandaloneWorn = '';
  /** The EXACT shells: one lattice per drawn surface, sampled from that mesh. */
  let skinShell: SkinShell | null = null;
  /** Cape builds + worn set the exact shells were sampled from. */
  let skinShellKey = '';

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
  // Deduplicate shared M5 skeletons across body/garment meshes so each skeleton
  // updates once per frame instead of once per sub-mesh.
  const uniqueM5Skeletons: THREE.Skeleton[] = Array.from(
    new Set(
      m5SkinnedMeshes
        .map((sm) => sm.skeleton)
        .filter((skel): skel is THREE.Skeleton => Boolean(skel)),
    ),
  );
  // Closure-local scratch vectors/quaternions so runtime sync allocates zero GC objects.
  const _qIdent = new THREE.Quaternion();
  const _vHipsPos = new THREE.Vector3();
  const _qHips = new THREE.Quaternion();
  const _qSpine = new THREE.Quaternion();
  const _qChest = new THREE.Quaternion();
  const _qNeck = new THREE.Quaternion();
  const _qHead = new THREE.Quaternion();
  const _qJaw = new THREE.Quaternion();
  const _qS5 = new THREE.Quaternion();
  const _qS3 = new THREE.Quaternion();
  const _qN1 = new THREE.Quaternion();
  const _qN2 = new THREE.Quaternion();
  const _qClav = new THREE.Quaternion();
  const _qUpperArm = new THREE.Quaternion();
  const _qForeArm = new THREE.Quaternion();
  const _qHand = new THREE.Quaternion();
  const _qThigh = new THREE.Quaternion();
  const _qShin = new THREE.Quaternion();
  const _qFoot = new THREE.Quaternion();
  const _m5AncestorChain: THREE.Object3D[] = [];

  // Recomputes world matrices along the local chain inside `m5Scene` instead of
  // walking all ancestors up to the Scene root ~25-30 times per frame.
  const updateM5BranchToParent = (parent: THREE.Object3D) => {
    _m5AncestorChain.length = 0;
    let cur: THREE.Object3D | null = parent;
    while (cur && cur !== m5Scene) {
      _m5AncestorChain.push(cur);
      cur = cur.parent;
    }
    for (let i = _m5AncestorChain.length - 1; i >= 0; i--) {
      const node = _m5AncestorChain[i];
      node.updateMatrix();
      if (node.parent) {
        node.matrixWorld.multiplyMatrices(node.parent.matrixWorld, node.matrix);
      } else {
        node.matrixWorld.copy(node.matrix);
      }
    }
  };

  // Reads an Engine #6 driver bone's world orientation or position into a caller scratch object.
  const readE6WorldQuat = (
    name: string,
    fallback: THREE.Quaternion,
    out: THREE.Quaternion,
  ): THREE.Quaternion => {
    const b = rig.boneByName.get(name);
    return b ? b.getWorldQuaternion(out) : out.copy(fallback);
  };
  const readE6WorldPos = (name: string, out: THREE.Vector3): THREE.Vector3 | null => {
    const b = rig.boneByName.get(name);
    return b ? b.getWorldPosition(out) : null;
  };

  // Applies a target world orientation to any M5 bone by cancelling its parent's current world rotation.
  const setM5WorldQuat = (boneName: string, desiredWorld: THREE.Quaternion) => {
    const b = m5Bones.get(boneName);
    if (!b || !b.parent) return;
    updateM5BranchToParent(b.parent);
    b.parent.getWorldQuaternion(_wParentQuat);
    b.quaternion.copy(_wParentQuat.invert().multiply(desiredWorld)).normalize();
    b.updateMatrix();
    b.matrixWorld.multiplyMatrices(b.parent.matrixWorld, b.matrix);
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
    for (const skel of uniqueM5Skeletons) {
      skel.update();
    }
  };

  // Stores un-tilted driver `hand.L`/`hand.R` local quaternions from `motionController` so repeated
  // paused `syncExternalRig()` calls never feed M5 outward tunic tilt back into the next frame.
  const savedE6HandLocalQuats: Record<'L' | 'R', THREE.Quaternion | null> = { L: null, R: null };

  // Transfers all active Engine #6 driver joint poses onto the 163-joint M5 skeleton.
  const syncM5ToEngine6Rig = () => {
    if (motionController.getMotion() === 'bind_tpose') {
      savedE6HandLocalQuats.L = null;
      savedE6HandLocalQuats.R = null;
      restoreM5BindPose();
      return;
    }

    for (const side of ['L', 'R'] as const) {
      const savedQ = savedE6HandLocalQuats[side];
      const e6HandBone = rig.boneByName.get(`hand.${side}`);
      if (savedQ && e6HandBone) {
        e6HandBone.quaternion.copy(savedQ);
      }
    }

    rig.rootBone.updateMatrixWorld(true);
    // Sync only m5Scene's own world matrix here; individual bones update locally
    // along their parent chain inside m5Scene before the final skeleton bake.
    m5Scene.updateWorldMatrix(true, false);

    // 1. Place and orient M5 pelvis (`root`) around Engine #6's posed `hips` socket center.
    const e6HipsPos = readE6WorldPos('hips', _vHipsPos);
    const qHips = readE6WorldQuat('hips', _qIdent, _qHips);
    if (e6HipsPos && m5RootBone) {
      _wOffset.copy(rootOffsetFromHipMid).applyQuaternion(qHips);
      _wPos.copy(e6HipsPos).add(_wOffset);
      if (m5RootParent !== m5Scene) updateM5BranchToParent(m5RootParent);
      m5RootParent.worldToLocal(_wPos);
      m5RootBone.position.copy(_wPos);

      const qBindRoot = bindWorldQuats.get('root');
      if (qBindRoot) {
        _wDesired.multiplyQuaternions(qHips, qBindRoot);
        setM5WorldQuat('root', _wDesired);
      }
    }

    // 2. Distribute spine, chest, neck, head, and jaw smoothly across M5's vertebral chain.
    const e6Spine = readE6WorldQuat('spine', qHips, _qSpine);
    const e6Chest = readE6WorldQuat('chest', e6Spine, _qChest);
    const e6Neck = readE6WorldQuat('neck', e6Chest, _qNeck);
    const e6Head = readE6WorldQuat('head', e6Neck, _qHead);
    const e6Jaw = readE6WorldQuat('jaw', e6Head, _qJaw);

    const applyBindMapped = (m5Name: string, driverQuat: THREE.Quaternion) => {
      const qBind = bindWorldQuats.get(m5Name);
      if (!qBind) return;
      _wDesired.multiplyQuaternions(driverQuat, qBind);
      setM5WorldQuat(m5Name, _wDesired);
    };

    const s5Quat = _qS5.copy(qHips).slerp(e6Spine, 0.55);
    const s3Quat = _qS3.copy(e6Spine).slerp(e6Chest, 0.5);
    const n1Quat = _qN1.copy(e6Chest).slerp(e6Neck, 0.38);
    const n2Quat = _qN2.copy(e6Chest).slerp(e6Neck, 0.72);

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
    const activeHandWeights = motionController.getActiveHandWeights();
    const getM5Bone = (n: string) => m5Bones.get(n);
    const getM5BindLq = (n: string) => metrics.boneBindLocalQuats[n];

    for (const side of ['L', 'R'] as const) {
      const sx = side === 'L' ? 1 : -1;
      const e6Clav = readE6WorldQuat(`clavicle.${side}`, e6Chest, _qClav);
      const e6UpperArm = readE6WorldQuat(`upperArm.${side}`, e6Clav, _qUpperArm);
      const e6ForeArm = readE6WorldQuat(`foreArm.${side}`, e6UpperArm, _qForeArm);
      const e6Hand = readE6WorldQuat(`hand.${side}`, e6ForeArm, _qHand);
      const e6Thigh = readE6WorldQuat(`thigh.${side}`, qHips, _qThigh);
      const e6Shin = readE6WorldQuat(`shin.${side}`, e6Thigh, _qShin);
      const e6Foot = readE6WorldQuat(`foot.${side}`, e6Shin, _qFoot);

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

      // 5-digit finger curls driven per side by `motionController`'s live smoothed
      // hand weights (supporting continuous `hand_articulation`, `open_chest` transitions,
      // manual overrides, and independent 1H weapon grips vs relaxed off-hand).
      const sideWeights = side === 'L' ? activeHandWeights.left : activeHandWeights.right;
      applyM5HandCurlWeights(side, sideWeights, getM5Bone, getM5BindLq);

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
    for (const skel of uniqueM5Skeletons) {
      skel.update();
    }

    // Snap Engine #6 `hand.R` and `hand.L` driver sockets directly to M5's posed
    // 3-axis palm orientation and measured grip pocket so weapons and bucklers seat
    // squarely inside M5's fingers with zero twist or knuckle overhang.
    const handScale = metrics.palmKnuckleDistM / 0.1063;
    for (const side of ['L', 'R'] as const) {
      const m5Palm = m5Bones.get(`wrist.${side}`);
      const qWristRestI = chordRestQuats.get(`wrist.${side}`);
      const e6HandBone = rig.boneByName.get(`hand.${side}`);
      if (m5Palm && qWristRestI && e6HandBone && e6HandBone.parent) {
        if (!savedE6HandLocalQuats[side]) {
          savedE6HandLocalQuats[side] = e6HandBone.quaternion.clone();
        }
        m5Palm.getWorldPosition(_wPos);
        m5Palm.getWorldQuaternion(_wHandRot);
        _wDesired.copy(_wHandRot).multiply(_tmpQ1.copy(qWristRestI).invert()).normalize();

        if (side === 'R') {
          // Shift socket slightly palmar (+X on R) and proximal (+Y) so `buildHeldWeaponMesh`'s
          // grip sits dead-center inside M5's flexed finger/thumb loop rather than behind knuckles.
          _wOffset.set(0.017 * handScale, 0.003 * handScale, -0.001 * handScale).applyQuaternion(_wDesired);
          _wPos.add(_wOffset);
        }

        e6HandBone.parent.updateWorldMatrix(true, false);
        e6HandBone.parent.worldToLocal(_wPos);
        e6HandBone.position.copy(_wPos);
        e6HandBone.parent.getWorldQuaternion(_wParentQuat);
        e6HandBone.quaternion.copy(_wParentQuat.invert().multiply(_wDesired)).normalize();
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
    // The shell lives on `root` and is built by the cloth block below, so this
    // only mirrors the toggle (building here would run before that block).
    if (colliderShell) colliderShell.setVisible(Boolean(currentDebugOpts.showColliderShell));
    if (skinShell) skinShell.setVisible(Boolean(currentDebugOpts.showSkinShell));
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
  let clothCapeEngine: ClothEngine = options.clothEngine ?? 'gpu';
  let clothCapeGarment: ClothGarment | JoltClothGarment | NedoClothGarment | null = null;
  let clothCapePanel: ClothPanel | null = null;
  let clothCapeError: string | null = null;
  let clothCapeBuilds = 0;
  // Showcase multi-garment & slung back-gear state (defaults to cape-only off).
  let showcaseConfig = createDefaultClothShowcaseConfig(Boolean(options.clothCape));
  let showcaseGearSig = '';
  let slungGearAssembly: SlungGearAssembly | null = null;
  let extraShowcaseGarments: Array<ClothGarment | JoltClothGarment | NedoClothGarment> = [];
  let extraShowcaseSig = '';
  let bodyOnlySdf: ClothSdfColliderSet | null = null;
  let tunicWithPantsSdf: ClothSdfColliderSet | null = null;
  let cachedBeltY: number | undefined;
  let cachedBootTopY: number | undefined;
  let cachedTunicMinY: number | undefined;
  let nedoPantsSig: string | null = null;
  let nedoTunicPantsSig: boolean | null = null;
  const nedoFittedClothes: Partial<Record<WildkinFittedClothRole, NedoSkinnedClothMesh>> = {};
  let nedoOuterLiveSdf: NedoLiveSdf | null = null;
  let nedoOuterLiveSdfSig = '';
  /** How much of the drawn skin the last build's colliders miss. */
  let clothCapeCoverage: WildkinColliderCoverage | null = null;
  /** Where the last build seated each clasp on the drawn back (see
   * WildkinClothCapeInfo.claspSeat). */
  let clothCapeClaspSeat: WildkinClothCapeInfo['claspSeat'] = null;
  /** Worn-piece signature the current colliders were fitted to. */
  let clothCapeWorn = '';
  /** Whether the live cloth-clipping X-ray overlay is toggled on (persists across rebuilds). */
  let clothClipVizEnabled = false;
  /** Whether auto-pause on cloth clipping is enabled (persists across rebuilds). */
  let clothPauseOnClipEnabled = false;
  let clothClipDetectedCb:
    | ((stats: { clippedTris: number; tightVerts: number; worstDepthMm: number }) => void)
    | null = null;
  const claspProps: THREE.Mesh[] = [];
  /** Per clasp: the bone whose skin matrix holds it, its rest point, and the
   * OUTWARD surface direction at that point in bind space (see updateClaspProps). */
  const claspAnchors: { boneIndex: number; rest: THREE.Vector3; outward: THREE.Vector3 }[] = [];
  let collarCordProp: THREE.Mesh | null = null;
  let collarCordBoneIndex = -1;
  const claspMatrix = new THREE.Matrix4();
  /** rootInverse × skin matrix: puts a bind-space point AND its direction into
   * the root's space in one transform. */
  const claspLocal = new THREE.Matrix4();
  const claspPoint = new THREE.Vector3();
  const claspNormal = new THREE.Vector3();
  const rootInverse = new THREE.Matrix4();
  /** The brooch's own axis (a cylinder stands on Y), turned onto the surface. */
  const CLASP_AXIS = new THREE.Vector3(0, 1, 0);

  const wornPieceSignature = (): string =>
    WILDKIN_EQUIPMENT_PIECES.filter((p) => p.id !== 'hair' && p.id !== 'eyebrows')
      .map((p) => `${p.id}:${visibility[p.id] ? 1 : 0}`)
      .join('|');

  const clearShowcaseExtras = (): void => {
    for (const g of extraShowcaseGarments) {
      root.remove(g.mesh);
      g.dispose();
    }
    extraShowcaseGarments = [];
    extraShowcaseSig = '';
  };

  const clearNedoFittedClothes = (): void => {
    for (const role of ['tunic', 'pants'] as const) {
      const sim = nedoFittedClothes[role];
      if (sim) {
        root.remove(sim.mesh);
        sim.dispose();
        delete nedoFittedClothes[role];
      }
      const info = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === role);
      const orig = info ? m5Meshes.get(info.meshName) : undefined;
      if (orig) orig.visible = Boolean(visibility[role]);
    }
    nedoPantsSig = null;
    nedoTunicPantsSig = null;
  };

  /** Computes min, median, and max bind-space Y over vertices referenced by the mesh index buffer. */
  const measureBindYStats = (mesh: THREE.SkinnedMesh): { minY: number; medianY: number; maxY: number } => {
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const idx = mesh.geometry.getIndex();
    const bm = mesh.bindMatrix.elements;
    const used = new Set<number>();
    if (idx) {
      for (let i = 0; i < idx.count; i++) used.add(idx.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) used.add(i);
    }
    const ys: number[] = [];
    for (const i of used) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      ys.push(bm[1] * x + bm[5] * y + bm[9] * z + bm[13]);
    }
    ys.sort((a, b) => a - b);
    return {
      minY: ys.length > 0 ? ys[0] : 0.65,
      medianY: ys.length > 0 ? ys[Math.floor(ys.length * 0.5)] : 0.9,
      maxY: ys.length > 0 ? ys[ys.length - 1] : 0.3,
    };
  };

  /** Lazily builds/reuses the shared 40x60x40 WebGPU live SDF covering body + outer gear.
   *  40x60x40 (96K voxels) trims ~50% GPU SDF cost to hold >= 24-30+ fps in Chrome WebGPU
   *  while still wrapping the posed body cleanly. */
  const ensureNedoOuterLiveSdf = (
    meshes: readonly THREE.SkinnedMesh[],
    sig: string,
    margin: number,
  ): NedoLiveSdf | null => {
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    if (!bodyMesh?.isSkinnedMesh) return null;
    if (nedoOuterLiveSdf && nedoOuterLiveSdfSig === sig) return nedoOuterLiveSdf;
    if (nedoOuterLiveSdf) {
      nedoOuterLiveSdf.dispose();
      nedoOuterLiveSdf = null;
    }
    nedoOuterLiveSdf = new NedoLiveSdf(
      meshes,
      bodyMesh.skeleton.bones,
      bodyMesh.skeleton.boneInverses,
      margin,
      40,
      60,
      40,
    );
    nedoOuterLiveSdfSig = sig;
    return nedoOuterLiveSdf;
  };

  /** Syncs fitted Wildkin tunic skirt & trousers between rigid skinning and live NeDO WebGPU cloth. */
  const syncNedoFittedClothes = (): void => {
    // Allow World3D game instances to use NeDO for the outer cape while keeping GLB clothes rigidly skinned for FPS.
    if (clothCapeEngine !== 'nedo' || options.enableNedoFittedClothes === false) {
      clearNedoFittedClothes();
      return;
    }
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    if (!bodyMesh?.isSkinnedMesh) return;

    withNeutralBakePose(() => {
      if (!bodyOnlySdf) {
        bodyOnlySdf = wildkinSdfColliders(bodyMesh, spec.heightM, [], root.matrixWorld);
      }
      const pantsOrig = m5Meshes.get('Viking pants') as THREE.SkinnedMesh | undefined;
      if (!tunicWithPantsSdf && pantsOrig?.isSkinnedMesh) {
        // Bake body + trouser outer hull once for fallback SDF colliders.
        tunicWithPantsSdf = wildkinSdfColliders(bodyMesh, spec.heightM, [pantsOrig], root.matrixWorld);
      }
      if (cachedBeltY === undefined) {
        const beltInfo = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === 'belt');
        const beltMesh = beltInfo ? (m5Meshes.get(beltInfo.meshName) as THREE.SkinnedMesh | undefined) : undefined;
        if (beltMesh?.isSkinnedMesh) {
          cachedBeltY = measureBindYStats(beltMesh).medianY;
        }
      }
      if (cachedBootTopY === undefined) {
        const bootInfo = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === 'leftBoot');
        const bootMesh = bootInfo ? (m5Meshes.get(bootInfo.meshName) as THREE.SkinnedMesh | undefined) : undefined;
        if (bootMesh?.isSkinnedMesh) {
          cachedBootTopY = measureBindYStats(bootMesh).maxY;
        }
      }

      const bootsVisible = Boolean(visibility.leftBoot || visibility.rightBoot);
      const pantsVisibleForTunic = Boolean(visibility.pants && pantsOrig?.isSkinnedMesh);
      const tunicOrig = m5Meshes.get('Viking tunic') as THREE.SkinnedMesh | undefined;
      if (cachedTunicMinY === undefined && tunicOrig?.isSkinnedMesh) {
        cachedTunicMinY = measureBindYStats(tunicOrig).minY;
      }
      const nextPantsSig = `${bootsVisible ? 1 : 0}|${visibility.tunic && tunicOrig?.isSkinnedMesh ? 1 : 0}`;
      if (visibility.tunic && tunicOrig?.isSkinnedMesh) {
        if (!nedoFittedClothes.tunic || nedoTunicPantsSig !== pantsVisibleForTunic) {
          const prevTunic = nedoFittedClothes.tunic;
          if (prevTunic) {
            root.remove(prevTunic.mesh);
            prevTunic.dispose();
            delete nedoFittedClothes.tunic;
          }
          const sim = new NedoSkinnedClothMesh(tunicOrig, bodyMesh, {
            role: 'tunic',
            sdfColliders: pantsVisibleForTunic ? (tunicWithPantsSdf ?? bodyOnlySdf) : bodyOnlySdf,
            beltY: cachedBeltY,
          });
          nedoFittedClothes.tunic = sim;
          nedoTunicPantsSig = pantsVisibleForTunic;
          root.add(sim.mesh);
        }
        tunicOrig.visible = false;
        nedoFittedClothes.tunic.mesh.visible = true;
      } else {
        const oldTunic = nedoFittedClothes.tunic;
        if (oldTunic) {
          root.remove(oldTunic.mesh);
          oldTunic.dispose();
          delete nedoFittedClothes.tunic;
        }
        nedoTunicPantsSig = null;
        if (tunicOrig) tunicOrig.visible = false;
      }

      if (visibility.pants && pantsOrig?.isSkinnedMesh) {
        if (!nedoFittedClothes.pants || nedoPantsSig !== nextPantsSig) {
          const prevPants = nedoFittedClothes.pants;
          if (prevPants) {
            root.remove(prevPants.mesh);
            prevPants.dispose();
            delete nedoFittedClothes.pants;
          }
          const sim = new NedoSkinnedClothMesh(pantsOrig, bodyMesh, {
            role: 'pants',
            sdfColliders: bodyOnlySdf,
            bootTopY: cachedBootTopY,
            tunicHemY: visibility.tunic && tunicOrig?.isSkinnedMesh ? cachedTunicMinY : undefined,
            bootsVisible,
          });
          nedoFittedClothes.pants = sim;
          nedoPantsSig = nextPantsSig;
          root.add(sim.mesh);
        }
        pantsOrig.visible = false;
        nedoFittedClothes.pants.mesh.visible = true;
      } else {
        const oldPants = nedoFittedClothes.pants;
        if (oldPants) {
          root.remove(oldPants.mesh);
          oldPants.dispose();
          delete nedoFittedClothes.pants;
        }
        nedoPantsSig = null;
        if (pantsOrig) pantsOrig.visible = false;
      }
    });
    if (clothCapeGarment instanceof NedoClothGarment) {
      const innerMeshes: THREE.Mesh[] = [];
      if (nedoFittedClothes.tunic) innerMeshes.push(nedoFittedClothes.tunic.mesh);
      if (nedoFittedClothes.pants) innerMeshes.push(nedoFittedClothes.pants.mesh);
      clothCapeGarment.setLiveInnerMeshes(innerMeshes);
    }
  };

  const clearSlungGear = (): void => {
    if (slungGearAssembly) {
      for (const m of slungGearAssembly.meshes) root.remove(m);
      slungGearAssembly.dispose();
      slungGearAssembly = null;
    }
    showcaseGearSig = '';
  };

  const ensureSlungGearMeshes = (): THREE.SkinnedMesh[] => {
    const activeGear = SHOWCASE_SLUNG_GEAR_ITEMS.filter((i) => showcaseConfig.slungGear[i.id]).map((i) => i.id);
    const sig = activeGear.join(',');
    if (sig === showcaseGearSig && slungGearAssembly) return slungGearAssembly.meshes;
    clearSlungGear();
    showcaseGearSig = sig;
    if (activeGear.length === 0) return [];
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    if (!bodyMesh?.isSkinnedMesh) return [];
    const wornMeshes = wornSkinPieces();
    const chestName = wildkinBoneResolver(bodyMesh)('chest');
    const chestIdx = bodyMesh.skeleton.bones.findIndex((b) => b.name === chestName);
    if (chestIdx < 0) return [];
    withNeutralBakePose(() => {
      const colliders = wildkinClothColliders(bodyMesh, spec.heightM, wornMeshes);
      slungGearAssembly = buildSkinnedSlungGearMeshes(activeGear, bodyMesh, chestIdx, spec.heightM, colliders);
      for (const m of slungGearAssembly.meshes) root.add(m);
    });
    return slungGearAssembly?.meshes ?? [];
  };

  const rebuildExtraShowcaseGarments = (): void => {
    const sig = `${clothCapeEngine}|${wornPieceSignature()}|${showcaseConfigSignature(showcaseConfig)}`;
    if (sig === extraShowcaseSig) return;
    clearShowcaseExtras();
    extraShowcaseSig = sig;
    if (!hasExtraShowcaseCloth(showcaseConfig)) return;
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    if (!bodyMesh?.isSkinnedMesh) return;
    const wornMeshes = wornSkinPieces();
    const gearMeshes = ensureSlungGearMeshes();
    const hairPiece = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === 'hair');
    const hairMesh =
      hairPiece && visibility.hair && showcaseConfig.garments.hood
        ? (m5Meshes.get(hairPiece.meshName) as THREE.SkinnedMesh | undefined)
        : undefined;
    const allMeshes = [
      bodyMesh,
      ...wornMeshes,
      ...(hairMesh?.isSkinnedMesh ? [hairMesh] : []),
      ...gearMeshes,
    ];
    withNeutralBakePose(() => {
      const colliders = wildkinClothColliders(bodyMesh, spec.heightM, wornMeshes);
      const sdf = wildkinSdfColliders(bodyMesh, spec.heightM, wornMeshes, root.matrixWorld);
      extraShowcaseGarments = buildExtraShowcaseGarments(showcaseConfig, {
        bodyMesh,
        colliders,
        colliderMeshes: allMeshes,
        ground: root,
        heightM: spec.heightM,
        boneNameOf: wildkinBoneResolver(bodyMesh),
        clothEngine: clothCapeEngine,
        sdfColliders: sdf,
      });
      for (const g of extraShowcaseGarments) root.add(g.mesh);
    });
  };

  const clearClothCape = (): void => {
    if (clothCapeGarment) {
      root.remove(clothCapeGarment.mesh);
      clothCapeGarment.dispose();
    }
    clothCapeGarment = null;
    clothCapePanel = null;
    clothCapeCoverage = null;
    clothCapeClaspSeat = null;
    clothCapeWorn = '';
    for (const prop of claspProps) {
      prop.parent?.remove(prop);
      prop.geometry.dispose();
      (prop.material as THREE.Material).dispose();
    }
    claspProps.length = 0;
    claspAnchors.length = 0;
    if (collarCordProp) {
      collarCordProp.parent?.remove(collarCordProp);
      collarCordProp.geometry.dispose();
      (collarCordProp.material as THREE.Material).dispose();
      collarCordProp = null;
    }
    collarCordBoneIndex = -1;
  };

  /** Place both clasp props where their pin actually holds the cloth: the same
   * skin matrix the solver uses, applied to the same rest point.
   *
   * FLUSH ON THE SURFACE (2026-11-24). A brooch is not a floating dot: it lies
   * against the cloth it pins. Its AXIS is therefore turned onto the outward
   * surface normal at the pin (computed from the chest section's own centre line
   * at the build, so it is a bind-space direction), and that normal is carried
   * through the SAME skin matrix as the position. A clasp on a turning torso
   * turns with the back instead of staying world-aligned, which is what made the
   * two discs read as stickers hovering over the cape.
   */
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
      claspLocal.multiplyMatrices(rootInverse, claspMatrix);
      claspPoint.copy(anchor.rest).applyMatrix4(claspLocal);
      claspNormal.copy(anchor.outward).transformDirection(claspLocal).normalize();
      claspProps[i].position.copy(claspPoint);
      // the disc faces out of the back it is pinned to
      claspProps[i].quaternion.setFromUnitVectors(CLASP_AXIS, claspNormal);
    }
    if (collarCordProp && collarCordBoneIndex >= 0) {
      claspMatrix.multiplyMatrices(
        skeleton.bones[collarCordBoneIndex].matrixWorld,
        skeleton.boneInverses[collarCordBoneIndex],
      );
      collarCordProp.matrix.multiplyMatrices(rootInverse, claspMatrix);
      collarCordProp.matrixWorldNeedsUpdate = true;
    }
  };

  /** The worn meshes the collider fit reads: a cape over the tunic must clear
   * the tunic. Shared by the garment build and the shell overlay so both see
   * the same body (the outfit toggle changes the shell, not only the cloth). */
  const wornSkinPieces = (): THREE.SkinnedMesh[] =>
    WILDKIN_EQUIPMENT_PIECES.filter((p) => p.id !== 'hair' && p.id !== 'eyebrows' && visibility[p.id])
      .map((p) => m5Meshes.get(p.meshName))
      .filter((m): m is THREE.Mesh => Boolean((m as THREE.SkinnedMesh | undefined)?.isSkinnedMesh))
      .map((m) => m as THREE.SkinnedMesh);

  /**
   * Temporarily places the Engine #6 driver skeleton into its pure neutral
   * standing I-pose (arms straight down, legs vertical, soles flat on `y = 0`),
   * syncs the M5 deform skeleton to that pose, runs `fn()` (which bakes the 18
   * Tier-0 3D SDF bricks and cape seating), and restores the exact live frame
   * pose afterward without disturbing `motionController`'s internal timers.
   */
  const withNeutralBakePose = <T>(fn: () => T): T => {
    const savedPos = new Map<string, THREE.Vector3>();
    const savedQuat = new Map<string, THREE.Quaternion>();
    for (const [bName, bObj] of rig.boneByName.entries()) {
      savedPos.set(bName, bObj.position.clone());
      savedQuat.set(bName, bObj.quaternion.clone());
    }
    const savedHandL = savedE6HandLocalQuats.L ? savedE6HandLocalQuats.L.clone() : null;
    const savedHandR = savedE6HandLocalQuats.R ? savedE6HandLocalQuats.R.clone() : null;
    try {
      for (const [bName, bObj] of rig.boneByName.entries()) {
        const jSpec = contract.jointMap[bName];
        if (jSpec) {
          bObj.position.set(jSpec.localOffset[0], jSpec.localOffset[1], jSpec.localOffset[2]);
        }
        bObj.quaternion.identity();
      }
      savedE6HandLocalQuats.L = null;
      savedE6HandLocalQuats.R = null;
      syncM5ToEngine6Rig();
      root.updateMatrixWorld(true);
      return fn();
    } finally {
      for (const [bName, bObj] of rig.boneByName.entries()) {
        const p = savedPos.get(bName);
        const q = savedQuat.get(bName);
        if (p) bObj.position.copy(p);
        if (q) bObj.quaternion.copy(q);
      }
      savedE6HandLocalQuats.L = savedHandL;
      savedE6HandLocalQuats.R = savedHandR;
      syncM5ToEngine6Rig();
      root.updateMatrixWorld(true);
    }
  };

  const buildClothCape = (): ClothGarment | JoltClothGarment | NedoClothGarment | null => {
    const gearIds = SHOWCASE_SLUNG_GEAR_ITEMS.filter((i) => showcaseConfig.slungGear[i.id]).map((i) => i.id);
    const innerActive = Boolean(
      showcaseConfig.garments.robe || showcaseConfig.garments.skirt || showcaseConfig.garments.tabard,
    );
    const wornSuffix =
      (gearIds.length > 0 ? `|gear:${gearIds.join(',')}` : '') + (innerActive ? '|inner' : '');
    const worn = `${clothCapeEngine}|${wornPieceSignature()}${wornSuffix}`;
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
      // Bake the cape cut, 18 Tier-0 bone-local 3D SDF bricks, exterior-surface
      // collider culling, and Jolt's over-the-shoulder rest drape ALL in neutral
      // standing pose so rebuilding mid-walk (e.g. toggling Base Body or tunic)
      // never bakes a swung arm or kicked leg into the cape's rest geometry!
      const wornMeshes = wornSkinPieces();
      const gearMeshes = ensureSlungGearMeshes();
      const capeWornMeshes = gearMeshes.length > 0 ? [...wornMeshes, ...gearMeshes] : wornMeshes;
      // Include visible hair in Jolt's live-skinned collider list (without changing
      // `wornMeshes`, `built.sdf`, or `wornPieceSignature`) so longer hair or crouched
      // head tilts never clip through the cloak collar.
      const hairPiece = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === 'hair');
      const hairMesh =
        hairPiece && visibility.hair
          ? (m5Meshes.get(hairPiece.meshName) as THREE.SkinnedMesh | undefined)
          : undefined;
      const joltMeshes: THREE.SkinnedMesh[] = hairMesh?.isSkinnedMesh
        ? [bodyMesh, ...capeWornMeshes, hairMesh]
        : [bodyMesh, ...capeWornMeshes];
      const baseGpuMargin = Math.max(0.0055, 0.0034 * spec.heightM);
      const baseJoltMargin = Math.max(0.0052, 0.0032 * spec.heightM);
      const layerBoost = (innerActive ? 0.014 : 0) + (gearIds.length > 0 ? 0.014 : 0);
      const outerSdfSig = `${wornPieceSignature()}${wornSuffix}${hairMesh?.isSkinnedMesh ? '|hair' : ''}`;
      const { built, garment } = withNeutralBakePose(() => {
        const b = buildWildkinCape(bodyMesh, spec.heightM, capeWornMeshes, root.matrixWorld);
        // World3D walking players disable LiveSdf so a moving character does not get pinched
        // by a stale voxel grid or stall on 16-pass JFA + GPU readbacks; Studio keeps it on.
        const outerLiveSdf =
          clothCapeEngine === 'nedo' && options.enableNedoLiveSdf !== false
            ? ensureNedoOuterLiveSdf(joltMeshes, outerSdfSig, baseJoltMargin + layerBoost)
            : null;
        const g =
          clothCapeEngine === 'nedo'
            ? new NedoClothGarment(b.panel, bodyMesh, b.colliders, root, {
                colorHex: WILDKIN_CAPE_COLORS.outer,
                liningHex: WILDKIN_CAPE_COLORS.lining,
                sdfColliders: b.sdf,
                liveSdf: outerLiveSdf,
                colliderMeshes: joltMeshes,
                liveInnerMeshes: [
                  ...(nedoFittedClothes.tunic ? [nedoFittedClothes.tunic.mesh] : []),
                  ...(nedoFittedClothes.pants ? [nedoFittedClothes.pants.mesh] : []),
                ],
                liveClothMargin: baseJoltMargin + layerBoost,
                boneNameOf: wildkinBoneResolver(bodyMesh),
                skipLiveMeshGrid: Boolean(options.skipNedoLiveMeshGrid),
                ...(options.nedoMaxIterations !== undefined ? { maxIterations: options.nedoMaxIterations } : {}),
              })
            : clothCapeEngine === 'jolt'
              ? new JoltClothGarment(b.panel, bodyMesh, b.colliders, root, {
                  colorHex: WILDKIN_CAPE_COLORS.outer,
                  liningHex: WILDKIN_CAPE_COLORS.lining,
                  sdfColliders: b.sdf,
                  colliderMeshes: joltMeshes,
                  liveClothMargin: baseJoltMargin + layerBoost,
                  boneNameOf: wildkinBoneResolver(bodyMesh),
                })
              : new ClothGarment(b.panel, bodyMesh, b.colliders, root, {
                  colorHex: WILDKIN_CAPE_COLORS.outer,
                  liningHex: WILDKIN_CAPE_COLORS.lining,
                  sdfColliders: b.sdf,
                  colliderMeshes: [bodyMesh, ...capeWornMeshes],
                  liveClothMargin: baseGpuMargin + layerBoost,
                  boneNameOf: wildkinBoneResolver(bodyMesh),
                });
        return { built: b, garment: g };
      });
      garment.mesh.name = `cloth:wildkin-cape:${spec.id}`;
      garment.mesh.renderOrder = innerActive ? 2 : 0;
      garment.mesh.visible = false;
      root.add(garment.mesh);
      if (clothClipVizEnabled && garment instanceof JoltClothGarment) {
        garment.setShowClipViz(true);
      }
      if (clothPauseOnClipEnabled && garment instanceof JoltClothGarment) {
        garment.setPauseOnClip(true, clothClipDetectedCb);
      }

      // Clasp props: a brass boss at each of the two pins, oriented by the true
      // upper-back 3D SDF surface normal (`clasp.outward`) rather than spine-radial X/Z.
      built.clasps.forEach((clasp, i) => {
        const prop = new THREE.Mesh(
          new THREE.CylinderGeometry(0.019, 0.019, 0.008, 18),
          new THREE.MeshStandardMaterial({ color: '#c9a24a', metalness: 0.85, roughness: 0.32 }),
        );
        prop.name = `cloth:wildkin-clasp:${i}`;
        prop.visible = clothCapeEnabled;
        root.add(prop);
        claspProps.push(prop);
        claspAnchors.push({
          boneIndex: garment.pinBone[i],
          rest: new THREE.Vector3(...clasp.rest),
          outward: new THREE.Vector3(...clasp.outward),
        });
      });
      if (built.collarCord.length >= 3 && garment.pinBone.length > 0) {
        const curve = new THREE.CatmullRomCurve3(
          built.collarCord.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
        );
        const cordGeo = new THREE.TubeGeometry(curve, 24, 0.0032, 8, false);
        const cordMat = new THREE.MeshStandardMaterial({
          color: '#4a3222',
          metalness: 0.25,
          roughness: 0.72,
        });
        collarCordProp = new THREE.Mesh(cordGeo, cordMat);
        collarCordProp.name = `cloth:wildkin-collar-cord:${spec.id}`;
        collarCordProp.matrixAutoUpdate = false;
        collarCordProp.frustumCulled = false;
        collarCordProp.visible = clothCapeEnabled;
        collarCordBoneIndex = garment.pinBone[0];
        root.add(collarCordProp);
      }
      updateClaspProps();

      clothCapePanel = built.panel;
      clothCapeGarment = garment;
      clothCapeCoverage = built.coverage;
      clothCapeClaspSeat = built.claspSeat;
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

  /**
   * Build (or refresh) the drawn collision shell.
   *
   * The colliders come from the live cape when there is one, so the picture is
   * the set the solver is actually testing against; without a cape the same
   * fitter runs on the same worn skin, cached until the outfit changes. Geometry
   * is rebuilt only when the cape build count or the worn set moves. Null when
   * the toggle is off or the GLB body is not skinned.
   */
  const ensureColliderShell = (): ColliderShellOverlay | null => {
    if (!currentDebugOpts.showColliderShell) {
      colliderShell?.setVisible(false);
      liveSdfShell?.setVisible(false);
      nedoLiveSdfShell?.setVisible(false);
      return colliderShell;
    }
    // When NeDO (WebGPU) is active, visualize the shared live-deforming WebGPU 3D SDF
    // directly so Collision Shell matches the exact 4-bone-skinned solver field 1:1.
    if (clothCapeEngine === 'nedo') {
      colliderShell?.setVisible(false);
      liveSdfShell?.setVisible(false);
      const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
      if (bodyMesh?.isSkinnedMesh) {
        const wornMeshes = wornSkinPieces();
        const gearMeshes = ensureSlungGearMeshes();
        const capeWornMeshes = gearMeshes.length > 0 ? [...wornMeshes, ...gearMeshes] : wornMeshes;
        const hairPiece = WILDKIN_EQUIPMENT_PIECES.find((p) => p.id === 'hair');
        const hairMesh =
          hairPiece && visibility.hair
            ? (m5Meshes.get(hairPiece.meshName) as THREE.SkinnedMesh | undefined)
            : undefined;
        const sdfMeshes: THREE.SkinnedMesh[] = hairMesh?.isSkinnedMesh
          ? [bodyMesh, ...capeWornMeshes, hairMesh]
          : [bodyMesh, ...capeWornMeshes];
        const gearIds = SHOWCASE_SLUNG_GEAR_ITEMS.filter((i) => showcaseConfig.slungGear[i.id]).map((i) => i.id);
        const innerActive = Boolean(
          showcaseConfig.garments.robe || showcaseConfig.garments.skirt || showcaseConfig.garments.tabard,
        );
        const wornSuffix =
          (gearIds.length > 0 ? `|gear:${gearIds.join(',')}` : '') + (innerActive ? '|inner' : '');
        const outerSdfSig = `${wornPieceSignature()}${wornSuffix}${hairMesh?.isSkinnedMesh ? '|hair' : ''}`;
        const layerBoost = (innerActive ? 0.014 : 0) + (gearIds.length > 0 ? 0.014 : 0);
        const baseNedoMargin = Math.max(0.0052, 0.0032 * spec.heightM);
        const outerLive = ensureNedoOuterLiveSdf(sdfMeshes, outerSdfSig, baseNedoMargin + layerBoost);
        if (outerLive) {
          outerLive.updateForFrame(performance.now(), true);
          if (!nedoLiveSdfShell) {
            nedoLiveSdfShell = createNedoLiveSdfOverlay(() => nedoOuterLiveSdf);
            root.add(nedoLiveSdfShell.group);
          }
          nedoLiveSdfShell.setVisible(true);
          nedoLiveSdfShell.sync(outerLive);
          return colliderShell;
        }
      }
    }
    nedoLiveSdfShell?.setVisible(false);
    // When GPU Sim is active with a Live 96x144x96 3D SDF, visualize THAT exact
    // live-posed GPU SDF directly so what you see is 1:1 faithful to what the
    // cloak collides against (zero rigid-brick ghost limbs in extreme poses!).
    const liveSdf =
      clothCapeGarment instanceof ClothGarment && clothCapeGarment.mesh.visible
        ? clothCapeGarment.getLiveSdf()
        : null;
    if (liveSdf) {
      colliderShell?.setVisible(false);
      if (!liveSdfShell) {
        liveSdfShell = createLiveSdfShellOverlay(() =>
          clothCapeGarment instanceof ClothGarment && clothCapeGarment.mesh.visible
            ? clothCapeGarment.getLiveSdf()
            : null,
        );
        root.add(liveSdfShell.group);
      }
      liveSdfShell.setVisible(true);
      liveSdfShell.sync(liveSdf);
      return colliderShell;
    }
    liveSdfShell?.setVisible(false);
    const skeleton = primaryBodyMesh?.skeleton;
    if (!skeleton) return null;
    const key = `${clothCapeBuilds}|${wornPieceSignature()}`;
    if (!colliderShell || colliderShellKey !== key) {
      let sdf: ClothSdfColliderSet | null = clothCapeGarment?.sdfColliders ?? null;
      if (!sdf) {
        const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
        if (!bodyMesh?.isSkinnedMesh) return null;
        try {
          const worn = wornPieceSignature();
          if (!colliderShellStandaloneSdf || colliderShellStandaloneWorn !== worn) {
            const baked = withNeutralBakePose(() => ({
              cols: wildkinClothColliders(bodyMesh, spec.heightM, wornSkinPieces()),
              sdf: wildkinSdfColliders(bodyMesh, spec.heightM, wornSkinPieces(), root.matrixWorld),
            }));
            colliderShellStandalone = baked.cols;
            colliderShellStandaloneSdf = baked.sdf;
            colliderShellStandaloneWorn = worn;
          }
          sdf = colliderShellStandaloneSdf;
        } catch (err) {
          console.warn(
            `Wildkin collider shell unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }
      }
      if (colliderShell) {
        root.remove(colliderShell.group);
        colliderShell.dispose();
      }
      colliderShell = sdf ? createSdfColliderShellOverlay(sdf) : createColliderShellOverlay(colliderShellStandalone ?? []);
      colliderShellKey = key;
      root.add(colliderShell.group);
    }
    colliderShell.setVisible(true);
    rootInverse.copy(root.matrixWorld).invert();
    colliderShell.update(skeleton.bones, skeleton.boneInverses, rootInverse);
    return colliderShell;
  };

  /** Re-pose the drawn shell after the skeleton moved — no rebuild, one matrix
   * per section (the same transform `poseClothColliders` gives the solver). */
  const updateColliderShellPose = (): void => {
    if (currentDebugOpts.showColliderShell) {
      if (clothCapeEngine === 'nedo' && nedoOuterLiveSdf) {
        colliderShell?.setVisible(false);
        liveSdfShell?.setVisible(false);
        nedoOuterLiveSdf.updateForFrame(performance.now(), false);
        if (!nedoLiveSdfShell) {
          nedoLiveSdfShell = createNedoLiveSdfOverlay(() => nedoOuterLiveSdf);
          root.add(nedoLiveSdfShell.group);
        }
        nedoLiveSdfShell.setVisible(true);
        nedoLiveSdfShell.sync(nedoOuterLiveSdf);
        return;
      }
      nedoLiveSdfShell?.setVisible(false);
      const liveSdf =
        clothCapeGarment instanceof ClothGarment && clothCapeGarment.mesh.visible
          ? clothCapeGarment.getLiveSdf()
          : null;
      if (liveSdf) {
        colliderShell?.setVisible(false);
        if (!liveSdfShell) {
          liveSdfShell = createLiveSdfShellOverlay(() =>
            clothCapeGarment instanceof ClothGarment && clothCapeGarment.mesh.visible
              ? clothCapeGarment.getLiveSdf()
              : null,
          );
          root.add(liveSdfShell.group);
        }
        liveSdfShell.setVisible(true);
        liveSdfShell.sync(liveSdf);
        return;
      }
      liveSdfShell?.setVisible(false);
    }
    if (!colliderShell?.group.visible) return;
    const skeleton = primaryBodyMesh?.skeleton;
    if (!skeleton) return;
    rootInverse.copy(root.matrixWorld).invert();
    colliderShell.update(skeleton.bones, skeleton.boneInverses, rootInverse);
  };

  /**
   * Build (or refresh) the EXACT shells: one lattice per DRAWN surface, each
   * sampled from that surface's own mesh.
   *
   * The owner asked for this in two steps (2026-11-24): "i want the shell to fit
   * exactly to the metahuman body", then "the clothes ontop get their OWN
   * collider properties as well". So the same body mesh, the tunic, the belt,
   * the trousers and each boot are handed in as separate surfaces, each with its
   * own colour, and each lattice is sampled from its own triangles. The section
   * list is the fitted set the solver uses — it only decides WHICH limb a patch
   * of surface belongs to; the SHAPE of every ring comes from the mesh.
   *
   * Rebuilt only when the cape build count or the worn set moves, exactly like
   * the fitted shell, so toggling a garment re-samples the layers instead of
   * letting a stale tunic grid float over bare skin.
   */
  const ensureSkinShell = (): SkinShell | null => {
    if (!currentDebugOpts.showSkinShell) {
      skinShell?.setVisible(false);
      return skinShell;
    }
    const bodyMesh = primaryBodyMesh as THREE.SkinnedMesh | undefined;
    const skeleton = bodyMesh?.isSkinnedMesh ? bodyMesh.skeleton : undefined;
    if (!bodyMesh || !skeleton) return null;
    const key = `${clothCapeBuilds}|${wornPieceSignature()}`;
    if (!skinShell || skinShellKey !== key) {
      let colliders: ClothCollider[] | null = clothCapeGarment ? [...clothCapeGarment.colliders] : null;
      if (!colliders) {
        const worn = wornPieceSignature();
        if (!colliderShellStandalone || colliderShellStandaloneWorn !== worn) {
          try {
            colliderShellStandalone = wildkinClothColliders(bodyMesh, spec.heightM, wornSkinPieces());
            colliderShellStandaloneWorn = worn;
          } catch (err) {
            console.warn(
              `Wildkin skin shell unavailable: ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
          }
        }
        colliders = colliderShellStandalone;
      }
      const surfaces: SkinShellSurface[] = [
        { id: 'body', label: 'Body skin', color: SKIN_SHELL_COLORS.body, geometry: bodyMesh.geometry },
      ];
      for (const piece of WILDKIN_EQUIPMENT_PIECES) {
        // hair and eyebrows are not cloth surfaces: nothing wears them and they
        // are not part of the collider fit either
        if (piece.id === 'hair' || piece.id === 'eyebrows' || !visibility[piece.id]) continue;
        const mesh = m5Meshes.get(piece.meshName) as THREE.SkinnedMesh | undefined;
        if (!mesh?.isSkinnedMesh) continue;
        surfaces.push({
          id: piece.id,
          label: piece.label,
          color: SKIN_SHELL_COLORS[piece.id] ?? SKIN_SHELL_COLORS.body,
          geometry: mesh.geometry,
        });
      }
      if (skinShell) {
        root.remove(skinShell.group);
        skinShell.dispose();
      }
      skinShell = createSkinShell(surfaces, colliders);
      skinShellKey = key;
      root.add(skinShell.group);
    }
    skinShell.setVisible(true);
    rootInverse.copy(root.matrixWorld).invert();
    skinShell.update(skeleton.bones, skeleton.boneInverses, rootInverse);
    return skinShell;
  };

  /** Re-pose the exact shells after the skeleton moved. Every sample rides the
   * skin's own four weights, so this is a full linear blend per surface rather
   * than one matrix per section — that is what keeps it ON a bending joint. */
  const updateSkinShellPose = (): void => {
    if (!skinShell?.group.visible) return;
    const skeleton = primaryBodyMesh?.skeleton;
    if (!skeleton) return;
    rootInverse.copy(root.matrixWorld).invert();
    skinShell.update(skeleton.bones, skeleton.boneInverses, rootInverse);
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
      // Sync M5 skeleton immediately (tunic sleeve clearance `didTiltHand` changes
      // arm angle when `visibility.tunic` toggles, even while the studio is paused!).
      syncM5ToEngine6Rig();
      root.updateMatrixWorld(true);
      if (clothCapeEnabled) handle.setClothCape(true);
      if (hasExtraShowcaseCloth(showcaseConfig)) {
        extraShowcaseSig = '';
        rebuildExtraShowcaseGarments();
      }
      syncNedoFittedClothes();
      ensureColliderShell();
      ensureSkinShell();
      updateClaspProps();
    },

    setClothShowcase(nextCfg: ClothShowcaseConfig): void {
      showcaseConfig = cloneClothShowcaseConfig(nextCfg);
      ensureSlungGearMeshes();
      handle.setClothCape(showcaseConfig.garments.cloak);
      rebuildExtraShowcaseGarments();
    },

    getClothShowcase(): ClothShowcaseConfig {
      return cloneClothShowcaseConfig(showcaseConfig);
    },

    getActiveClothHandles(): Array<ClothGarment | JoltClothGarment | NedoClothGarment | NedoSkinnedClothMesh> {
      const list: Array<ClothGarment | JoltClothGarment | NedoClothGarment | NedoSkinnedClothMesh> = [];
      if (clothCapeGarment && clothCapeGarment.mesh.visible) list.push(clothCapeGarment);
      for (const g of extraShowcaseGarments) {
        if (g.mesh.visible) list.push(g);
      }
      for (const role of ['tunic', 'pants'] as const) {
        const sim = nedoFittedClothes[role];
        if (sim && sim.mesh.visible) list.push(sim);
      }
      return list;
    },

    resetClothCape(): boolean {
      for (const role of ['tunic', 'pants'] as const) {
        nedoFittedClothes[role]?.reset();
      }
      if (!clothCapeEnabled) return false;
      clearClothCape();
      const garment = buildClothCape();
      if (garment) garment.mesh.visible = true;
      for (const prop of claspProps) prop.visible = Boolean(garment);
      if (collarCordProp) collarCordProp.visible = Boolean(garment);
      updateClaspProps();
      ensureColliderShell();
      ensureSkinShell();
      return Boolean(garment);
    },

    setClothEngine(engine: ClothEngine): void {
      if (clothCapeEngine === engine) return;
      clothCapeEngine = engine;
      if (clothCapeEnabled) {
        const garment = buildClothCape();
        if (garment) garment.mesh.visible = true;
        for (const prop of claspProps) prop.visible = Boolean(garment);
        if (collarCordProp) collarCordProp.visible = Boolean(garment);
        updateClaspProps();
      }
      if (hasExtraShowcaseCloth(showcaseConfig)) {
        extraShowcaseSig = '';
        rebuildExtraShowcaseGarments();
      }
      syncNedoFittedClothes();
      ensureColliderShell();
    },

    getNedoTelemetry(): NedoClothTelemetry | null {
      const list: NedoClothTelemetry[] = [];
      if (clothCapeGarment instanceof NedoClothGarment && clothCapeGarment.mesh.visible) {
        list.push(clothCapeGarment.getTelemetry());
      }
      for (const g of extraShowcaseGarments) {
        if (g instanceof NedoClothGarment && g.mesh.visible) {
          list.push(g.getTelemetry());
        }
      }
      for (const role of ['tunic', 'pants'] as const) {
        const sim = nedoFittedClothes[role];
        if (sim && sim.mesh.visible) {
          list.push(sim.getTelemetry());
        }
      }
      if (list.length === 0) return null;
      return {
        backend: list.some((t) => t.backend === 'webgpu') ? 'webgpu' : 'cpu',
        adapterLabel: list.find((t) => t.adapterLabel)?.adapterLabel ?? 'WebGPU',
        ready: list.every((t) => t.ready),
        paramCount: list[0].paramCount,
        vertexCount: list.reduce((sum, t) => sum + t.vertexCount, 0),
        garmentCount: list.length,
        iterations: list[0].iterations,
        substeps: list[0].substeps,
        gradRms: list.reduce((m, t) => Math.max(m, t.gradRms), 0),
        lastStepMs: list.reduce((sum, t) => sum + t.lastStepMs, 0),
      };
    },

    setClothCape(enabled: boolean): void {
      clothCapeEnabled = enabled;
      showcaseConfig = {
        ...showcaseConfig,
        garments: { ...showcaseConfig.garments, cloak: enabled },
      };
      if (!enabled) {
        if (clothCapeGarment) clothCapeGarment.mesh.visible = false;
        // The clasps are their own props, not children of the cloth mesh: left
        // shown they hang in the air behind the neck with no cape (review
        // 2026-11-22).
        for (const prop of claspProps) prop.visible = false;
        if (collarCordProp) collarCordProp.visible = false;
        // the shell is the body's, not the cape's: keep it drawn if it is on
        ensureColliderShell();
      ensureSkinShell();
        return;
      }
      const garment = buildClothCape();
      if (garment) garment.mesh.visible = true;
      for (const prop of claspProps) prop.visible = Boolean(garment);
      if (collarCordProp) collarCordProp.visible = Boolean(garment);
      updateClaspProps();
      ensureColliderShell();
      ensureSkinShell();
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
        claspSeat: clothCapeClaspSeat,
        shell: colliderShell
          ? { visible: colliderShell.group.visible, sections: colliderShell.sections }
          : null,
        skinShell: skinShell
          ? {
              visible: skinShell.group.visible,
              samples: skinShell.samples,
              layers: skinShell.layers.map((l) => ({
                id: l.id,
                label: l.label,
                sections: l.sections,
                samples: l.samples,
              })),
            }
          : null,
      };
    },

    getClothCapeReadout(): WildkinClothCapeReadout | null {
      if (!clothCapeGarment) return null;
      const positions = clothCapeGarment.readPositions();
      // pin drift: the cloth point against the pin target it is set to
      let pinDrift: number | null = null;
      const panel = clothCapePanel;
      const firstPin = panel?.pins[0];
      // The pin target the solver last SET, not one re-derived from the live
      // bones: the studio can tick the pose after the cloth frame, and the
      // re-derived target made a correctly seated pin read as 2.5 mm of drift
      // (2026-11-23). The bone-matrix path stays as the pre-first-frame fallback.
      const solvedPins = clothCapeGarment.readPinTargets();
      if (positions && solvedPins) {
        pinDrift = Math.hypot(positions[0] - solvedPins[0], positions[1] - solvedPins[1], positions[2] - solvedPins[2]);
      } else if (positions && panel && firstPin) {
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

    setClothClipViz(enabled: boolean): void {
      clothClipVizEnabled = enabled;
      if (clothCapeGarment instanceof JoltClothGarment) {
        clothCapeGarment.setShowClipViz(enabled);
      }
    },

    setClothPauseOnClip(
      enabled: boolean,
      onDetected?: ((stats: { clippedTris: number; tightVerts: number; worstDepthMm: number }) => void) | null,
    ): void {
      clothPauseOnClipEnabled = enabled;
      if (onDetected !== undefined) {
        clothClipDetectedCb = onDetected;
      }
      if (clothCapeGarment instanceof JoltClothGarment) {
        clothCapeGarment.setPauseOnClip(enabled, clothClipDetectedCb);
      }
    },

    setClothClipFrozen(frozen: boolean): void {
      if (clothCapeGarment && 'setClipFrozen' in clothCapeGarment) {
        clothCapeGarment.setClipFrozen(frozen);
      }
    },

    getClothClipVizStats(): { clippedTris: number; tightVerts: number; worstDepthMm: number } | null {
      if (clothCapeGarment instanceof JoltClothGarment) {
        return clothCapeGarment.getClipVizStats();
      }
      return null;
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

    setHandPose(mode?: HandPoseMode, rightMode?: HandPoseMode): void {
      if (arguments.length <= 1) {
        motionController.setHandPoseOverride(mode);
      } else {
        motionController.setHandPoseOverride(mode, rightMode);
      }
      savedE6HandLocalQuats.L = null;
      savedE6HandLocalQuats.R = null;
      motionController.applyAtTime(elapsedSec, 0.25);
      syncM5ToEngine6Rig();
    },

    syncExternalRig(): void {
      syncM5ToEngine6Rig();
      updateClaspProps();
      updateColliderShellPose();
      updateSkinShellPose();
    },

    tick(dtSec: number): MotionEvaluationResult {
      elapsedSec += dtSec;
      savedE6HandLocalQuats.L = null;
      savedE6HandLocalQuats.R = null;
      const res = motionController.applyAtTime(elapsedSec, dtSec);
      syncM5ToEngine6Rig();
      updateClaspProps();
      updateColliderShellPose();
      updateSkinShellPose();
      if (currentDebugOpts.showSkeleton) {
        applyDebugOverlays(currentDebugOpts);
      }
      return res;
    },

    setTime(timeSec: number): MotionEvaluationResult {
      elapsedSec = timeSec;
      savedE6HandLocalQuats.L = null;
      savedE6HandLocalQuats.R = null;
      // A scrub lands EXACTLY on `timeSec` (snapToTime, 2026-12-04, GG-686):
      // `applyAtTime` only completes a cross-fade after enough `dt`, so a page
      // still mid-blend wrote a pose the load history chose. The rebuilt cape is
      // cut on this pose's chest matrix, so that leak reached the cloth.
      const res = motionController.snapToTime(timeSec);
      syncM5ToEngine6Rig();
      updateClaspProps();
      updateColliderShellPose();
      updateSkinShellPose();
      if (currentDebugOpts.showSkeleton) {
        applyDebugOverlays(currentDebugOpts);
      }
      return res;
    },

    setDebugOverlays(opts: CharacterDebugOverlayOptions): void {
      applyDebugOverlays(opts);
      ensureColliderShell();
      ensureSkinShell();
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
      clearShowcaseExtras();
      clearNedoFittedClothes();
      clearSlungGear();
      if (colliderShell) {
        root.remove(colliderShell.group);
        colliderShell.dispose();
        colliderShell = null;
      }
      if (skinShell) {
        root.remove(skinShell.group);
        skinShell.dispose();
        skinShell = null;
      }
      if (nedoLiveSdfShell) {
        root.remove(nedoLiveSdfShell.group);
        nedoLiveSdfShell.dispose();
        nedoLiveSdfShell = null;
      }
      if (nedoOuterLiveSdf) {
        nedoOuterLiveSdf.dispose();
        nedoOuterLiveSdf = null;
      }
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
  if (clothCapeEngine === 'nedo') syncNedoFittedClothes();

  return handle;
}
