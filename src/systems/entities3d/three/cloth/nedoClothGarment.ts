/**
 * This file provides `NedoClothGarment`, a drop-in Three.js cloth garment wrapper
 * powered by the Apache-2.0 Neural Deformable Optimizer (NeDO) running on WebGPU
 * compute shaders (with automatic CPU fallback) and Aralia's live 3D SDF body
 * surface collider.
 *
 * Why it exists: Keeps `wildkinMetaHumanAdapter.ts` and Entity Forge completely
 * shielded from GPU buffer management while giving `NeDO (WebGPU)` the exact
 * same mesh interface (`panel`, `mesh`, `pinBone`, `readPositions()`,
 * `readPinTargets()`, `measureClearance()`, wind, and Doll Poser 3D tug) as
 * `ClothGarment` and `JoltClothGarment`.
 *
 * Called by: `wildkinMetaHumanAdapter.ts` when `clothEngine === 'nedo'`, and
 * `CharacterEngine6Studio.tsx` / `Engine6StudioInspector.tsx` for tuning & HUD telemetry.
 * Depends on: `nedoMath.ts`, `nedoWebGpuSolver.ts`, `joltSurfaceCollider.ts`, `clothSystem.ts`.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshToonMaterial,
  Vector3,
  type Bone,
  type Object3D,
  type SkinnedMesh,
} from 'three';
import type { BipedBoneName } from '../skeletonBuilder';
import { toonMaterial } from '../toon';
import type { ClothCollider } from './bodyColliders';
import { clothGrab, resolveEffectiveClothWind } from './clothSystem';
import type { ClothPanel } from './garmentPanels';
import { JoltSurfaceCollider } from './joltSurfaceCollider';
import {
  DEFAULT_NEDO_MATERIAL,
  loadNedoWeights,
  type NedoExternalForces,
} from './nedoMath';
import { NedoWebGpuSolver, type NedoSolverTelemetry } from './nedoWebGpuSolver';
import type { ClothClearance } from './clothGarment';
import type { NedoLiveSdf } from './nedoLiveSdf';
import type { ClothSdfColliderSet } from './sdfColliders';
import { StKnnBodyMeshCollider, type StKnnBodyStepResult } from './stKnnBodyMeshCollider';
import { ClothClippingDiagnostics } from './clothClippingDiagnostics';
import { LiveInnerLayerCollider } from './liveInnerLayerCollider';
import { BvhTrimeshCollider, type BvhTrimeshStepResult } from './bvhTrimeshCollider';
import { BicubicClothUpsampler, type BicubicSubdivLevel } from './bicubicClothUpsampler';
import {
  loadTinyNedoV3Weights,
  buildThreeLevelGraph,
  TinyNedoV3Optimizer,
  type TinyNedoV3Weights,
} from './tinyNedoV3Solver';

// ============================================================================
// Tuning State & Telemetry Types
// ============================================================================
// Global runtime knobs controlled from the Entity Forge inspector sliders when
// NeDO (WebGPU) is selected. Keeping defaults here guarantees still-air idle
// stability while letting users trade iteration count vs drape softness live.
// ============================================================================

export type NedoBodyCollisionMode = 'sdf' | 'st-knn-mesh' | 'bvh-trimesh';

export interface NedoClothTuning {
  iterations: number;
  substeps: number;
  stiffnessScale: number;
  damping: number;
  /** Gravity / fabric weight multiplier (`1.0` = Earth 9.81 m/s²; `1.5–2.5` = heavy medieval wool). */
  gravityScale: number;
  /** 'sdf' = baked/live 3D voxel shell; 'st-knn-mesh' = exact live clothes/body triangles + shell thickness; 'bvh-trimesh' = GPU Flat-BVH exact triangle-mesh collision. */
  bodyCollisionMode: NedoBodyCollisionMode;
  /** Outward shell thickness in millimeters applied directly on the exact clothes/body mesh in ST-kNN / BVH-trimesh mode. */
  shellThicknessMm: number;
  /** Which NeDO solver model to use: 'standard-114k' (full NeDO WebGPU) or 'tiny-v3-13k' (Tiny-NeDO v3 fast solver). */
  solverModel: NedoSolverModel;
  /** GPU Catmull-Rom bicubic upsampling level for the render mesh: 1 = sim mesh only, 2 = 4×, 3 = 9×. */
  bicubicSubdiv: BicubicSubdivLevel;
}

export type NedoSolverModel = 'standard-114k' | 'tiny-v3-13k';

export type NedoClothTelemetry = NedoSolverTelemetry;

export const DEFAULT_NEDO_CLOTH_TUNING: NedoClothTuning = {
  iterations: 8,
  substeps: 2,
  stiffnessScale: 1.0,
  damping: 2.2,
  gravityScale: 1.0,
  bodyCollisionMode: 'sdf',
  shellThicknessMm: 3.5,
  solverModel: 'standard-114k',
  bicubicSubdiv: 1,
};

/**
 * Curated sweet-spot tuning for Wildkin M5 in Entity Forge (verified with
 * Cloth Clipping Diagnostics on 2. Walk Cycle):
 * pure WebGPU 114K solver (0.3 ms) + Voxel Shell GPU SDF (59 fps, 0 vertex clips,
 * 0 leg-wedge) + 4× GPU Bicubic smooth mesh + crisp wool weight & damping.
 */
export const RECOMMENDED_NEDO_CLOTH_TUNING: NedoClothTuning = {
  iterations: 6,
  substeps: 2,
  stiffnessScale: 1.2,
  damping: 2.4,
  gravityScale: 1.3,
  bodyCollisionMode: 'sdf',
  shellThicknessMm: 5.5,
  solverModel: 'standard-114k',
  bicubicSubdiv: 2,
};

let activeNedoTuning: NedoClothTuning = { ...DEFAULT_NEDO_CLOTH_TUNING };
let lastStKnnBodyStats: StKnnBodyStepResult | null = null;
let lastBvhBodyStats: BvhTrimeshStepResult | null = null;
let lastTinyV3Stats: { elapsedMs: number; scaleMag: number; ready: boolean } | null = null;

export function getNedoClothTuning(): NedoClothTuning {
  return { ...activeNedoTuning };
}

export function getNedoStKnnBodyStats(): StKnnBodyStepResult | null {
  return lastStKnnBodyStats;
}

export function getNedoBvhBodyStats(): BvhTrimeshStepResult | null {
  return lastBvhBodyStats;
}

export function getNedoTinyV3Stats(): { elapsedMs: number; scaleMag: number; ready: boolean } | null {
  return lastTinyV3Stats;
}

/** Wraps an angle delta smoothly into `[-PI, PI]`. */
function wrapAnglePi(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function setNedoClothTuning(next: Partial<NedoClothTuning>): NedoClothTuning {
  activeNedoTuning = {
    iterations: next.iterations !== undefined
      ? Math.max(2, Math.min(30, Math.round(next.iterations)))
      : activeNedoTuning.iterations,
    substeps: next.substeps !== undefined
      ? Math.max(1, Math.min(4, Math.round(next.substeps)))
      : activeNedoTuning.substeps,
    stiffnessScale: next.stiffnessScale !== undefined
      ? Math.max(0.2, Math.min(4.0, next.stiffnessScale))
      : activeNedoTuning.stiffnessScale,
    damping: next.damping !== undefined
      ? Math.max(0, Math.min(8.0, next.damping))
      : activeNedoTuning.damping,
    gravityScale: next.gravityScale !== undefined
      ? Math.max(0.2, Math.min(3.0, next.gravityScale))
      : activeNedoTuning.gravityScale,
    bodyCollisionMode: next.bodyCollisionMode ?? activeNedoTuning.bodyCollisionMode,
    shellThicknessMm: next.shellThicknessMm !== undefined
      ? Math.max(1.0, Math.min(12.0, next.shellThicknessMm))
      : activeNedoTuning.shellThicknessMm,
    solverModel: next.solverModel ?? activeNedoTuning.solverModel,
    bicubicSubdiv: next.bicubicSubdiv !== undefined
      ? Math.max(1, Math.min(3, next.bicubicSubdiv)) as BicubicSubdivLevel
      : activeNedoTuning.bicubicSubdiv,
  };
  return { ...activeNedoTuning };
}

// ============================================================================
// Construction Options & Reusable Frame Scratch
// ============================================================================

export interface NedoClothGarmentOptions {
  readonly colorHex: string;
  readonly liningHex: string;
  readonly sdfColliders?: ClothSdfColliderSet | null;
  readonly liveSdf?: NedoLiveSdf | null;
  readonly colliderMeshes?: readonly SkinnedMesh[];
  /** Optional live-deforming inner garment meshes (e.g. live NeDO tunic/robe/armor) to collide against. */
  readonly liveInnerMeshes?: readonly Mesh[];
  readonly liveClothMargin?: number;
  readonly boneNameOf?: (name: BipedBoneName) => string;
  readonly substepsOverride?: number;
  readonly maxIterations?: number;
  readonly skipLiveMeshGrid?: boolean;
}

export interface NedoWindIntegratorState {
  windYawDeg: number;
  windWasOn: boolean;
}

/** Resolves shared Entity Forge wind + Doll Poser 3D tug into `NedoExternalForces`. */
export function sampleNedoExternalForces(
  nowMs: number,
  dtSec: number,
  windState: NedoWindIntegratorState,
  grabStiffnessScale = 280.0,
  refVelX = 0,
  refVelY = 0,
  refVelZ = 0,
  stillAirDrag = 1.5,
  localFrame = true,
): NedoExternalForces {
  const w = resolveEffectiveClothWind(nowMs);
  let windX = 0;
  let windY = 0;
  let windZ = 0;
  let hasWind = false;
  if (w && w.speed > 0.01) {
    hasWind = true;
    if (!windState.windWasOn) windState.windYawDeg = 0;
    windState.windWasOn = true;
    windState.windYawDeg += w.turnDegPerSec * dtSec;
    const yaw = ((w.yawDeg + windState.windYawDeg) * Math.PI) / 180;
    const pitch = (w.pitchDeg * Math.PI) / 180;
    const flat = Math.cos(pitch);
    windX = Math.sin(yaw) * flat * w.speed;
    windY = Math.sin(pitch) * w.speed;
    windZ = Math.cos(yaw) * flat * w.speed;
  } else {
    windState.windWasOn = false;
  }

  const grab = clothGrab();
  return {
    windX,
    windY,
    windZ,
    grabActive: Boolean(grab),
    grabAnchorX: grab ? grab.anchor[0] : 0,
    grabAnchorY: grab ? grab.anchor[1] : 0,
    grabAnchorZ: grab ? grab.anchor[2] : 0,
    grabTargetX: grab ? grab.target[0] : 0,
    grabTargetY: grab ? grab.target[1] : 0,
    grabTargetZ: grab ? grab.target[2] : 0,
    grabRadius: grab ? Math.max(0.42, grab.radius) : 0.25,
    grabStiffness: grab ? grabStiffnessScale * grab.strength : 0,
    refVelX,
    refVelY,
    refVelZ,
    airDrag: hasWind ? 2.2 : stillAirDrag,
    localFrame,
  };
}

const _tmpMat = new Matrix4();
const _anchorSkinMat = new Matrix4();
const _tmpPos = new Vector3();
const _tmpLiveSdfOut = new Float32Array(4);

// ============================================================================
// NedoClothGarment Implementation
// ============================================================================
// Combines an over-the-shoulder rest drape matching `JoltClothGarment`'s seam,
// real-time animated collar pinning (`row 0`), live 3D SDF contact planes for
// NeDO gradient evaluation, and post-step clearance projection against fast limbs.
// ============================================================================

export class NedoClothGarment {
  readonly panel: ClothPanel;
  readonly mesh: Mesh;
  readonly pinBone: Int32Array;
  readonly colliders: readonly ClothCollider[];
  readonly sdfColliders: ClothSdfColliderSet | null;
  readonly bones: readonly Bone[];
  readonly boneInverses: readonly Matrix4[];

  private readonly anchorBoneIndex: number;
  private readonly geometry: BufferGeometry;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly cleanRest: Float32Array;
  private readonly pinMaskBytes: Uint8Array;
  private readonly lraRestDist: Float32Array;
  private readonly quadAccDx: Float32Array;
  private readonly quadAccDy: Float32Array;
  private readonly quadAccDz: Float32Array;
  private readonly quadAccW: Float32Array;
  private readonly surfRelVel: Float32Array;
  private readonly triIndices: Uint32Array;
  private readonly pinSet: Set<number>;
  private readonly pinCurrWorld: Float32Array;
  private readonly pinTargetsFull: Float32Array;
  private readonly liveMargin: number;
  private readonly substepsOverride: number | undefined;
  private readonly maxIterations: number | undefined;
  private readonly skipLiveMeshGrid: boolean;

  private readonly surfaceCollider: JoltSurfaceCollider;
  private readonly stKnnBodyCollider: StKnnBodyMeshCollider;
  private readonly bvhBodyCollider: BvhTrimeshCollider;
  private readonly liveInnerCollider = new LiveInnerLayerCollider();
  private liveInnerMeshes: readonly Mesh[] = [];
  private readonly liveInnerOut4 = new Float64Array(4);
  private readonly diagnostics: ClothClippingDiagnostics;
  private readonly clothMaterial: MeshToonMaterial;
  private readonly liveSdf: NedoLiveSdf | null;
  private readonly solver: NedoWebGpuSolver;
  // Character root reference used to read the active world-space floor elevation.
  private readonly groundObj: Object3D;
  private bicubicUpsamplers: Partial<Record<2 | 3, BicubicClothUpsampler>> = {};
  private activeBicubicSubdiv: BicubicSubdivLevel = 1;
  private tinyV3Optimizer: TinyNedoV3Optimizer | null = null;
  private tinyV3Loading = false;
  // Pre-allocated scratch buffers for Tiny-NeDO v3 refinement (zero per-frame GC).
  private tinyV3Grad: Float32Array | null = null;
  private tinyV3Delta: Float32Array | null = null;
  private tinyV3StepCounter = 0;
  private readonly sdfOut = new Float64Array(4);
  private readonly meshOut = new Float64Array(7);
  private readonly sdfInfo = new Float64Array(4);
  private readonly anchorBindPos = new Vector3();
  private readonly prevAnchorWorld = new Vector3();
  private readonly dispatchAnchorWorld = new Vector3();
  private dispatchAnchorYaw = 0;
  private readonly smoothRefVel = new Vector3();
  private hasAnchorHistory = false;

  private lastStepTimestampMs = 0;
  private readonly windState: NedoWindIntegratorState = { windYawDeg: 0, windWasOn: false };
  private hasPins = false;
  private disposed = false;
  private skipNextOnBeforeRender = false;

  constructor(
    panel: ClothPanel,
    body: SkinnedMesh,
    colliders: readonly ClothCollider[],
    _ground: Object3D,
    options: NedoClothGarmentOptions,
  ) {
    this.panel = panel;
    this.groundObj = _ground;
    this.bones = body.skeleton.bones;
    this.boneInverses = body.skeleton.boneInverses;
    this.colliders = colliders;
    this.sdfColliders = options.sdfColliders ?? null;
    this.liveSdf = options.liveSdf ?? null;
    this.liveMargin = Math.max(0.004, options.liveClothMargin ?? 0.0055);
    this.substepsOverride = options.substepsOverride;
    this.maxIterations = options.maxIterations;
    this.skipLiveMeshGrid = Boolean(options.skipLiveMeshGrid);

    const boneOf = (name: BipedBoneName): number => {
      const target = options.boneNameOf ? options.boneNameOf(name) : name;
      const idx = this.bones.findIndex((b) => b.name === target);
      if (idx < 0) throw new Error(`nedoClothGarment: bone "${target}" not found`);
      return idx;
    };
    // Anchor row-0 & rest transforms to the garment's primary anatomical root bone so
    // skirts/robes follow pelvis, hoods follow head, and capes/tabards follow chest.
    const anchorBoneName: BipedBoneName =
      panel.kind === 'robe' || panel.kind === 'skirt'
        ? 'pelvis'
        : panel.kind === 'hood'
          ? 'head'
          : 'chest';
    this.anchorBoneIndex = boneOf(anchorBoneName);
    this.pinBone = new Int32Array(panel.pins.map((p) => boneOf(p.bone)));
    this.pinSet = new Set(panel.pins.map((p) => p.index));

    const { rows, cols, wrap } = panel;
    const count = rows * cols;
    const colSteps = wrap ? cols : cols - 1;
    const triCount = (rows - 1) * colSteps * 2;

    // Anchor the entire collar neckline (`row 0`) plus any explicit pins so weight
    // rides across shoulders & nape just like Jolt while all hanging rows drape freely.
    this.pinMaskBytes = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      const isPinned = i < cols || this.pinSet.has(i);
      this.pinMaskBytes[i] = isPinned ? 1 : 0;
    }
    this.quadAccDx = new Float32Array(count);
    this.quadAccDy = new Float32Array(count);
    this.quadAccDz = new Float32Array(count);
    this.quadAccW = new Float32Array(count);
    this.surfRelVel = new Float32Array(count * 3);

    const meshes = options.colliderMeshes && options.colliderMeshes.length > 0
      ? options.colliderMeshes
      : [body];
    this.surfaceCollider = new JoltSurfaceCollider(
      this.sdfColliders,
      meshes,
      this.bones,
      this.boneInverses,
      count,
      triCount,
    );
    // Exact body/clothes triangle colliders:
    // - ST-kNN (used when bodyCollisionMode === 'st-knn-mesh')
    // - GPU Flat-BVH (used when bodyCollisionMode === 'bvh-trimesh')
    this.stKnnBodyCollider = new StKnnBodyMeshCollider(rows, cols, wrap);
    this.bvhBodyCollider = new BvhTrimeshCollider(rows, cols, wrap);
    this.liveInnerMeshes = options.liveInnerMeshes ?? [];
    this.diagnostics = new ClothClippingDiagnostics(panel.kind, rows, cols, wrap);

    this.pinCurrWorld = new Float32Array(panel.pins.length * 3);
    this.pinTargetsFull = new Float32Array(count * 3);
    this.cleanRest = this.buildRestClearedOfBody();

    // Compute straight-line rest distance from every hanging vertex to its collar column anchor
    // after applying world/stature scaling so scaled characters preserve cloth length ratios.
    this.lraRestDist = new Float32Array(count);
    let ax = 0, ay = 0, az = 0;
    for (let c = 0; c < cols; c++) {
      ax += this.cleanRest[c * 3];
      ay += this.cleanRest[c * 3 + 1];
      az += this.cleanRest[c * 3 + 2];
    }
    this.anchorBindPos.set(ax / Math.max(1, cols), ay / Math.max(1, cols), az / Math.max(1, cols));

    this.positions = new Float32Array(count * 3);
    this.normals = new Float32Array(count * 3);
    _tmpMat.multiplyMatrices(this.bones[this.anchorBoneIndex].matrixWorld, this.boneInverses[this.anchorBoneIndex]);
    for (let i = 0; i < count; i++) {
      _tmpPos.set(this.cleanRest[i * 3], this.cleanRest[i * 3 + 1], this.cleanRest[i * 3 + 2]).applyMatrix4(_tmpMat);
      this.positions[i * 3] = _tmpPos.x;
      this.positions[i * 3 + 1] = _tmpPos.y;
      this.positions[i * 3 + 2] = _tmpPos.z;
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const o = i * 3;
        const topO = c * 3;
        this.lraRestDist[i] = Math.hypot(
          this.positions[o] - this.positions[topO],
          this.positions[o + 1] - this.positions[topO + 1],
          this.positions[o + 2] - this.positions[topO + 2],
        );
      }
    }
    this.pinTargetsFull.set(this.positions);

    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new BufferAttribute(this.normals, 3));
    const indices: number[] = [];
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c < colSteps; c++) {
        const c1 = (c + 1) % cols;
        const a = r * cols + c;
        const b = r * cols + c1;
        const d = (r + 1) * cols + c;
        const e = (r + 1) * cols + c1;
        indices.push(a, b, d, b, e, d);
      }
    }
    geo.setIndex(indices);
    this.triIndices = new Uint32Array(indices);
    this.computeSmoothGridNormals();
    this.geometry = geo;

    // Match the two-tone toon cloth shading of `ClothGarment` and `JoltClothGarment`.
    const material = toonMaterial(options.colorHex);
    (material as unknown as { flatShading: boolean }).flatShading = false;
    material.side = DoubleSide;
    // Pass the inner lining hex color in userData so WebGPU bakedToonNodeMaterial preserves two-tone cloth.
    material.userData = { ...(material.userData ?? {}), liningHex: options.liningHex };
    this.clothMaterial = material as unknown as MeshToonMaterial;
    const liningColor = new Color(options.liningHex);
    const baseCompile = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      baseCompile.call(material, shader, renderer);
      shader.uniforms.uLining = { value: liningColor };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uLining;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = uLining;');
    };
    material.customProgramCacheKey = () => 'entity-cloth-nedo-v1';

    const mesh = new Mesh(geo, material);
    mesh.name = `cloth:nedo:${panel.kind}`;
    mesh.frustumCulled = false;
    // Skip dynamic-VBO shadow passes to keep WebGPU frame time low.
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    mesh.matrixWorld.identity();
    mesh.onBeforeRender = () => {
      if (this.skipNextOnBeforeRender) {
        this.skipNextOnBeforeRender = false;
        return;
      }
      this.stepFrame(false);
    };
    mesh.userData.clothGarment = this;
    mesh.add(this.diagnostics.markerPoints);
    this.mesh = mesh;

    this.solver = new NedoWebGpuSolver(
      panel,
      this.positions,
      this.pinMaskBytes,
      DEFAULT_NEDO_MATERIAL,
    );
    this.solver.setStepConfig(
      activeNedoTuning.iterations,
      this.substepsOverride ?? activeNedoTuning.substeps,
    );
    void this.solver.init(loadNedoWeights());
  }

  /** Pushes initial neutral rest points cleanly outside the worn character's body SDF. */
  private buildRestClearedOfBody(): Float32Array {
    const { rows, cols, rest } = this.panel;
    const count = rows * cols;
    const out = new Float32Array(count * 3);

    this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    _tmpMat.multiplyMatrices(this.bones[this.anchorBoneIndex].matrixWorld, this.boneInverses[this.anchorBoneIndex]);
    const invAnchor = new Matrix4().copy(_tmpMat).invert();

    for (let i = 0; i < count; i++) {
      _tmpPos.set(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]).applyMatrix4(_tmpMat);
      let x = _tmpPos.x;
      let y = _tmpPos.y;
      let z = _tmpPos.z;
      // Seat collar pins proud of surface while giving hanging sheet safe initial clearance.
      const margin = i < cols ? 0.0045 : this.liveMargin + 0.002;
      if (this.surfaceCollider.pushOutSdf(x, y, z, margin, this.sdfOut, 4)) {
        x = this.sdfOut[0];
        y = this.sdfOut[1];
        z = this.sdfOut[2];
      }
      _tmpPos.set(x, y, z).applyMatrix4(invAnchor);
      out[i * 3] = _tmpPos.x;
      out[i * 3 + 1] = _tmpPos.y;
      out[i * 3 + 2] = _tmpPos.z;
    }
    return out;
  }

  /** Computes 2-cell smooth vertex normals matching Aralia's other cloth solvers. */
  private computeSmoothGridNormals(): void {
    const { rows, cols, wrap } = this.panel;
    const p = this.positions;
    const n = this.normals;
    for (let r = 0; r < rows; r++) {
      const rU = Math.max(0, r - 2);
      const rD = Math.min(rows - 1, r + 2);
      for (let c = 0; c < cols; c++) {
        const cL = wrap ? (c - 2 + cols) % cols : Math.max(0, c - 2);
        const cR = wrap ? (c + 2) % cols : Math.min(cols - 1, c + 2);
        const iL = (r * cols + cL) * 3;
        const iR = (r * cols + cR) * 3;
        const iU = (rU * cols + c) * 3;
        const iD = (rD * cols + c) * 3;
        const ax = p[iR] - p[iL];
        const ay = p[iR + 1] - p[iL + 1];
        const az = p[iR + 2] - p[iL + 2];
        const bx = p[iD] - p[iU];
        const by = p[iD + 1] - p[iU + 1];
        const bz = p[iD + 2] - p[iU + 2];
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-6) {
          nx /= len; ny /= len; nz /= len;
        } else {
          nx = 0; ny = 0; nz = -1;
        }
        const o = (r * cols + c) * 3;
        n[o] = nx; n[o + 1] = ny; n[o + 2] = nz;
      }
    }
  }

  /**
   * Steps cloth and updates vertex buffers BEFORE Three.js uploads VBOs in `projectObject`
   * so geometry renders with 0-frame lag relative to the posed character skeleton.
   */
  stepBeforeRender(): void {
    this.stepFrame(true);
    this.skipNextOnBeforeRender = true;
  }

  /** Steps one animation frame: updates pin targets, contact SDFs, solver dispatch, and mesh vertices. */
  private stepFrame(fromPreRender = false): void {
    if (this.disposed) return;

    const now = performance.now();
    // Skip duplicate same-frame render invocations (e.g. shadow pass + main pass) when triggered via onBeforeRender.
    if (!fromPreRender && this.lastStepTimestampMs > 0 && now - this.lastStepTimestampMs < 4) return;
    const dt = this.lastStepTimestampMs > 0
      ? Math.max(1 / 120, Math.min(1 / 30, (now - this.lastStepTimestampMs) / 1000))
      : 1 / 60;
    this.lastStepTimestampMs = now;
    // Compute world-space ground clearance relative to the character's current feet elevation.
    const groundY = Number.isFinite(this.groundObj.matrixWorld.elements[13])
      ? this.groundObj.matrixWorld.elements[13]
      : 0;
    const floorY = groundY + 0.015;

    // 1. Transform collar/waist/rim pins (`row 0`) cleanly with the anchor bone in world space.
    const { cols, rows, pins } = this.panel;
    const count = rows * cols;
    _anchorSkinMat.multiplyMatrices(
      this.bones[this.anchorBoneIndex].matrixWorld,
      this.boneInverses[this.anchorBoneIndex],
    );
    _tmpPos.copy(this.anchorBindPos).applyMatrix4(_anchorSkinMat);
    const currAnchorX = _tmpPos.x;
    const currAnchorY = _tmpPos.y;
    const currAnchorZ = _tmpPos.z;
    // Extract full 3D chest basis (`lat3`, `up3`, `fwd3`) and gimbal-free horizontal yaw
    // from the shoulder `+X` axis (which stays horizontal even across 90-deg forward bows).
    const anchorEls = _anchorSkinMat.elements;
    const latLen = Math.hypot(anchorEls[0], anchorEls[1], anchorEls[2]) || 1;
    const lat3x = anchorEls[0] / latLen;
    const lat3y = anchorEls[1] / latLen;
    const lat3z = anchorEls[2] / latLen;
    const upLen = Math.hypot(anchorEls[4], anchorEls[5], anchorEls[6]) || 1;
    const up3x = anchorEls[4] / upLen;
    const up3y = anchorEls[5] / upLen;
    const up3z = anchorEls[6] / upLen;
    const fwdLen = Math.hypot(anchorEls[8], anchorEls[9], anchorEls[10]) || 1;
    const fwd3x = anchorEls[8] / fwdLen;
    const fwd3y = anchorEls[9] / fwdLen;
    const fwd3z = anchorEls[10] / fwdLen;
    const rearX = -fwd3x;
    const rearY = -fwd3y;
    const rearZ = -fwd3z;
    const xLenH = Math.hypot(anchorEls[0], anchorEls[2]);
    const currAnchorYaw =
      xLenH > 0.35 ? Math.atan2(-anchorEls[2], anchorEls[0]) : this.dispatchAnchorYaw;

    // Rebuild shared WebGPU live-skinned 3D SDF once per frame (deduplicated across garments)
    // when in Voxel Shell mode. In Exact Clothes (ST-kNN or BVH-trimesh) mode, disable the GPU
    // voxel SDF so the solver uses exact surface contact planes, and always refresh live bone skinning.
    const useStKnnExactMesh = activeNedoTuning.bodyCollisionMode === 'st-knn-mesh' || activeNedoTuning.bodyCollisionMode === 'bvh-trimesh';
    if (!useStKnnExactMesh) {
      this.liveSdf?.updateForFrame(now);
    }
    this.solver.setLiveSdf(
      useStKnnExactMesh ? null : this.liveSdf,
      this.liveMargin + 0.0015,
      0.010,
      240.0,
    );
    const useLiveSdfCpu = !useStKnnExactMesh && Boolean(this.liveSdf?.hasCpuSnapshot());
    if (useStKnnExactMesh || !useLiveSdfCpu) {
      this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    }

    for (let c = 0; c < cols; c++) {
      const o = c * 3;
      _tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(_anchorSkinMat);
      this.pinTargetsFull[o] = _tmpPos.x;
      this.pinTargetsFull[o + 1] = _tmpPos.y;
      this.pinTargetsFull[o + 2] = _tmpPos.z;
    }

    // Also update explicit named pins (`clavicleL`/`clavicleR`/`chest`) for `readPinTargets()`.
    for (let p = 0; p < pins.length; p++) {
      const idx = pins[p].index;
      const bIdx = this.pinBone[p];
      _tmpMat.multiplyMatrices(this.bones[bIdx].matrixWorld, this.boneInverses[bIdx]);
      const o = idx * 3;
      _tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(_tmpMat);
      this.pinCurrWorld[p * 3] = _tmpPos.x;
      this.pinCurrWorld[p * 3 + 1] = _tmpPos.y;
      this.pinCurrWorld[p * 3 + 2] = _tmpPos.z;
      this.pinTargetsFull[o] = _tmpPos.x;
      this.pinTargetsFull[o + 1] = _tmpPos.y;
      this.pinTargetsFull[o + 2] = _tmpPos.z;
    }
    this.hasPins = pins.length > 0;

    // Detect teleports vs continuous locomotion and track anchor velocity so internal
    // damping operates in the character's moving frame without dragging cloth behind.
    const anchorJump = this.hasAnchorHistory
      ? Math.hypot(
          currAnchorX - this.prevAnchorWorld.x,
          currAnchorY - this.prevAnchorWorld.y,
          currAnchorZ - this.prevAnchorWorld.z,
        )
      : Infinity;
    if (!this.hasAnchorHistory || anchorJump > 1.2) {
      _tmpMat.multiplyMatrices(this.bones[this.anchorBoneIndex].matrixWorld, this.boneInverses[this.anchorBoneIndex]);
      for (let i = 0; i < count; i++) {
        const o = i * 3;
        _tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(_tmpMat);
        this.positions[o] = _tmpPos.x;
        this.positions[o + 1] = _tmpPos.y;
        this.positions[o + 2] = _tmpPos.z;
      }
      this.solver.resetState(this.positions);
      this.stKnnBodyCollider.reset();
      this.prevAnchorWorld.set(currAnchorX, currAnchorY, currAnchorZ);
      this.dispatchAnchorWorld.set(currAnchorX, currAnchorY, currAnchorZ);
      this.dispatchAnchorYaw = currAnchorYaw;
      this.smoothRefVel.set(0, 0, 0);
      this.hasAnchorHistory = true;
      this.computeSmoothGridNormals();
      (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;
      return;
    }

    const frameAnchorDx = currAnchorX - this.prevAnchorWorld.x;
    const frameAnchorDy = currAnchorY - this.prevAnchorWorld.y;
    const frameAnchorDz = currAnchorZ - this.prevAnchorWorld.z;
    this.prevAnchorWorld.set(currAnchorX, currAnchorY, currAnchorZ);
    const invDt = 1 / Math.max(1e-4, dt);
    const instVx = frameAnchorDx * invDt;
    const instVy = frameAnchorDy * invDt;
    const instVz = frameAnchorDz * invDt;
    const instSpd = Math.hypot(instVx, instVy, instVz);
    const vCap = instSpd > 6.5 ? 6.5 / instSpd : 1.0;
    this.smoothRefVel.x += (instVx * vCap - this.smoothRefVel.x) * 0.65;
    this.smoothRefVel.y += (instVy * vCap - this.smoothRefVel.y) * 0.65;
    this.smoothRefVel.z += (instVz * vCap - this.smoothRefVel.z) * 0.65;

    const telemetry = this.solver.getTelemetry();
    if (!telemetry.ready) {
      // Keep garment cleanly anchored until async weights/GPU pipeline finish initializing.
      _tmpMat.multiplyMatrices(this.bones[this.anchorBoneIndex].matrixWorld, this.boneInverses[this.anchorBoneIndex]);
      for (let i = 0; i < count; i++) {
        const o = i * 3;
        _tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(_tmpMat);
        this.positions[o] = _tmpPos.x;
        this.positions[o + 1] = _tmpPos.y;
        this.positions[o + 2] = _tmpPos.z;
      }
      this.solver.resetState(this.positions);
      this.stKnnBodyCollider.reset();
      this.dispatchAnchorWorld.set(currAnchorX, currAnchorY, currAnchorZ);
      this.dispatchAnchorYaw = currAnchorYaw;
      this.computeSmoothGridNormals();
      (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;
      return;
    }

    // Pull latest completed GPU positions and shift + co-rotate them into the character's
    // current moving & turning frame so spins never sweep the cape across the chest.
    const latest = this.solver.getLatestPositions();
    const dispX = this.dispatchAnchorWorld.x;
    const dispY = this.dispatchAnchorWorld.y;
    const dispZ = this.dispatchAnchorWorld.z;
    const carryDx = currAnchorX - dispX;
    const carryDy = currAnchorY - dispY;
    const carryDz = currAnchorZ - dispZ;
    const rawDeltaYaw = wrapAnglePi(currAnchorYaw - this.dispatchAnchorYaw);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let anyCorrection = false;
    const backstop = this.solver.getBackstopBuffer();
    const isCape = this.panel.kind === 'cape';
    const fwdHLen = Math.hypot(fwd3x, fwd3z);
    const fwdHx = fwdHLen > 0.2 ? fwd3x / fwdHLen : 0;
    const fwdHz = fwdHLen > 0.2 ? fwd3z / fwdHLen : 1;
    const latHLen = Math.hypot(lat3x, lat3z);
    const latHx = latHLen > 0.2 ? lat3x / latHLen : 1;
    const latHz = latHLen > 0.2 ? lat3z / latHLen : 0;

    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const bIdx = i * 8;
      if (this.pinMaskBytes[i]) {
        backstop[bIdx + 4] = 0;
        backstop[bIdx + 5] = 0;
        backstop[bIdx + 6] = 0;
        backstop[bIdx + 7] = 0;
        let px = this.pinTargetsFull[o];
        let py = this.pinTargetsFull[o + 1];
        let pz = this.pinTargetsFull[o + 2];
        // Seat pinned collar vertices cleanly proud of whatever armor, pauldron, or curved
        // shoulder sits underneath on this race without lifting collar corners off the neck.
        const pinMargin = useStKnnExactMesh
          ? Math.max(0.0065, activeNedoTuning.shellThicknessMm / 1000 + 0.0015)
          : Math.max(0.0065, this.liveMargin + 0.0012);
        const pinPushed = useLiveSdfCpu
          ? this.liveSdf!.pushOutCpu(px, py, pz, pinMargin, this.sdfOut, 3)
          : this.surfaceCollider.pushOutSdf(px, py, pz, pinMargin, this.sdfOut, 3);
        if (pinPushed) {
          px = this.sdfOut[0]; py = this.sdfOut[1]; pz = this.sdfOut[2];
        }
        this.positions[o] = px;
        this.positions[o + 1] = py;
        this.positions[o + 2] = pz;
      } else {
        const lx = latest[o];
        const ly = latest[o + 1];
        const lz = latest[o + 2];
        const r = Math.floor(i / cols);
        const c = i % cols;
        const rowFrac = rows > 1 ? r / (rows - 1) : 0;
        const yawStep = rawDeltaYaw * (1.0 - 0.30 * rowFrac);
        const cosY = Math.cos(yawStep);
        const sinY = Math.sin(yawStep);
        let rx = this.pinTargetsFull[c * 3];
        let ry = floorY + 0.8;
        let rz = -0.15;
        if (Number.isFinite(lx) && Number.isFinite(ly) && Number.isFinite(lz)) {
          const relX = lx - dispX;
          const relZ = lz - dispZ;
          rx = currAnchorX + relX * cosY + relZ * sinY;
          ry = Math.max(floorY, ly + carryDy);
          rz = currAnchorZ - relX * sinY + relZ * cosY;
        }

        // Enforce one-sided geodesic LRA inextensibility from the collar pin row
        // so sprinting never rubber-band stretches the cape while allowing free drape.
        let px = rx, py = ry, pz = rz;
        const colIdx = c * 3;
        const axP = this.pinTargetsFull[colIdx];
        const ayP = this.pinTargetsFull[colIdx + 1];
        const azP = this.pinTargetsFull[colIdx + 2];
        const dxL = px - axP, dyL = py - ayP, dzL = pz - azP;
        const distL = Math.hypot(dxL, dyL, dzL);
        const maxLra = Math.max(0.025, this.lraRestDist[i] * 1.07);
        if (distL > maxLra && distL > 1e-6) {
          const s = maxLra / distL;
          px = axP + dxL * s;
          py = ayP + dyL * s;
          pz = azP + dzL * s;
          anyCorrection = true;
        }

        // UE5 Chaos-style shoulder gradient Backstop + MaxDistance on upper rows (`r = 1..9`):
        // Keeps the collar/shoulder ridge draped over the upper back across ALL torso pitches
        // (preventing a 90-deg bow from sliding the cape forward past the face onto the chest),
        // while giving rows `r = 4..9` generous forward-bow slack and freeing `r >= 10` completely
        // so the lower cape drapes naturally downward over the curved live-skinned spine.
        if (isCape && r >= 1 && r <= 9) {
          _tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(_anchorSkinMat);
          const t = (r - 1) / 8;
          const isBow = up3y <= 0.55;
          const maxDist = isBow ? 0.04 + 0.14 * (t * t) : 0.028 + 0.165 * (t * t);
          backstop[bIdx] = _tmpPos.x;
          backstop[bIdx + 1] = _tmpPos.y;
          backstop[bIdx + 2] = _tmpPos.z;
          backstop[bIdx + 3] = isBow ? -0.012 - 0.03 * t : -0.012 - 0.045 * t;
          backstop[bIdx + 4] = rearX;
          backstop[bIdx + 5] = rearY;
          backstop[bIdx + 6] = rearZ;
          const dBack = (px - _tmpPos.x) * rearX + (py - _tmpPos.y) * rearY + (pz - _tmpPos.z) * rearZ;
          if (dBack < backstop[bIdx + 3]) {
            const push = backstop[bIdx + 3] - dBack;
            px += rearX * push;
            py = Math.max(floorY, py + rearY * push);
            pz += rearZ * push;
            anyCorrection = true;
          }
          backstop[bIdx + 7] = maxDist;
          const bdx = px - _tmpPos.x, bdy = py - _tmpPos.y, bdz = pz - _tmpPos.z;
          const bdLen = Math.hypot(bdx, bdy, bdz);
          if (bdLen > maxDist && bdLen > 1e-6) {
            const sc = maxDist / bdLen;
            px = _tmpPos.x + bdx * sc;
            py = Math.max(floorY, _tmpPos.y + bdy * sc);
            pz = _tmpPos.z + bdz * sc;
            anyCorrection = true;
          }
        } else {
          backstop[bIdx + 4] = 0;
          backstop[bIdx + 5] = 0;
          backstop[bIdx + 6] = 0;
          backstop[bIdx + 7] = 0;
          if (isCape && r >= 10) {
            if (up3y > 0.62 && py > currAnchorY - 0.55) {
              // Lightweight horizontal-only anti-wrap when torso is upright so rapid spins
              // never swing the lower hem across the chest, without pushing Y during bows.
              const offX = px - currAnchorX;
              const offZ = pz - currAnchorZ;
              const fwdDot = offX * fwdHx + offZ * fwdHz;
              const latDot = offX * latHx + offZ * latHz;
              if (fwdDot > 0.025 && Math.abs(latDot) < 0.22) {
                const shift = Math.min(0.10, fwdDot - 0.025);
                px -= fwdHx * shift;
                pz -= fwdHz * shift;
                anyCorrection = true;
              }
            } else if (up3y <= 0.55) {
              // During a deep forward bow, slide vertices around the outer ribs (`lat3`) and
              // rearward toward the hips (`-up3`) rather than upward along `-fwd3` (zero hover).
              const offX = px - currAnchorX;
              const offY = py - currAnchorY;
              const offZ = pz - currAnchorZ;
              const fwdDot = offX * fwd3x + offY * fwd3y + offZ * fwd3z;
              const latDot = offX * lat3x + offY * lat3y + offZ * lat3z;
              const upDot = offX * up3x + offY * up3y + offZ * up3z;
              if (fwdDot > 0.02 && upDot > -0.45 && Math.abs(latDot) < 0.22) {
                const sideSign = Math.abs(latDot) > 1e-4 ? (latDot > 0 ? 1 : -1) : c < cols * 0.5 ? -1 : 1;
                const latPush = Math.min(0.08, (0.22 - Math.abs(latDot)) * 0.5) * sideSign;
                const hipSlide = Math.min(0.06, (fwdDot - 0.02) * 0.65);
                px += lat3x * latPush - up3x * hipSlide;
                py = Math.max(floorY, py + lat3y * latPush - up3y * hipSlide);
                pz += lat3z * latPush - up3z * hipSlide;
                anyCorrection = true;
              }
            }
          }
        }

      if (isCape && r >= 14 && up3y > 0.55 && py < currAnchorY - 0.35) {
        // Inter-leg anti-wedge guard: keeps the lower cape hanging behind the walking thighs
        // and calves instead of diving into the narrow gap between the two legs.
        const offX = px - currAnchorX;
        const offZ = pz - currAnchorZ;
        const rearHx = -fwdHx;
        const rearHz = -fwdHz;
        const rearDot = offX * rearHx + offZ * rearHz;
        const latDot = offX * latHx + offZ * latHz;
        const minRear = 0.095;
        if (Math.abs(latDot) < 0.145 && rearDot < minRear) {
          const push = Math.min(0.06, minRear - rearDot);
          px += rearHx * push;
          pz += rearHz * push;
          anyCorrection = true;
        }
      }

      this.positions[o] = px;
      this.positions[o + 1] = py;
      this.positions[o + 2] = pz;
      }
      const x = this.positions[o], y = this.positions[o + 1], z = this.positions[o + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }

    if (useStKnnExactMesh || (!useLiveSdfCpu && !this.skipLiveMeshGrid)) {
      this.surfaceCollider.buildLiveMeshGrid(
        minX - 0.10, minY - 0.10, minZ - 0.10,
        maxX + 0.10, maxY + 0.10, maxZ + 0.10,
        false,
        useStKnnExactMesh,
      );
    }

    // 3. Fast touch-point collision guard:
    //    - In `st-knn-mesh` mode: collide directly against the character's exact live-skinned
    //      clothes + body triangles with `shellThicknessMm` outward padding (zero voxel webbing),
    //      feed exact contact planes into `bodyContact` for the GPU NeDO iterations, and keep
    //      only a deep-interior core backup so fast limbs never trap a vertex inside.
    //    - In `sdf` mode: use the existing baked/live 3D SDF voxel shell + live mesh guard.
    const bodyContact = this.solver.getBodyContactBuffer();
    const contactRadius = 0.010;
    const guardMargin = this.liveMargin + 0.003;
    const liveSdfGpuActive = !useStKnnExactMesh && Boolean(this.liveSdf?.isReady());

    // Exact-clothes collision dispatch: pick the right collider for the active mode.
    // 'st-knn-mesh' uses the ST-kNN exact-triangle collider; 'bvh-trimesh' uses the
    // GPU Flat-BVH collider. Both write into the shared 12-float bodyContact buffer and
    // skip the voxel SDF quad-center + final SDF guard passes below (set by useStKnnExactMesh).
    if (activeNedoTuning.bodyCollisionMode === 'st-knn-mesh') {
      const surfaceView = this.surfaceCollider.getLiveSkinnedSurfaceView();
      const shellThicknessM = activeNedoTuning.shellThicknessMm / 1000;
      const stRes = this.stKnnBodyCollider.resolveAgainstSurface(
        this.positions,
        this.pinMaskBytes,
        surfaceView,
        { minX, minY, minZ, maxX, maxY, maxZ },
        shellThicknessM,
        2,
        bodyContact,
        (x, y, z, out4) => this.surfaceCollider.sampleOutwardSdf(x, y, z, out4),
        isCape && up3y > 0.55 ? { startRow: 12, rearX, rearY, rearZ } : undefined,
      );
      lastStKnnBodyStats = stRes;
      lastBvhBodyStats = null;
      if (stRes.pushedCount > 0) anyCorrection = true;
    } else if (activeNedoTuning.bodyCollisionMode === 'bvh-trimesh') {
      const surfaceView = this.surfaceCollider.getLiveSkinnedSurfaceView();
      const shellThicknessM = activeNedoTuning.shellThicknessMm / 1000;
      const bvhRes = this.bvhBodyCollider.resolveAgainstSurface(
        this.positions,
        this.pinMaskBytes,
        surfaceView,
        shellThicknessM,
        bodyContact,
        (x, y, z, out4) => this.surfaceCollider.sampleOutwardSdf(x, y, z, out4),
        { minX, minY, minZ, maxX, maxY, maxZ },
      );
      lastBvhBodyStats = bvhRes;
      lastStKnnBodyStats = null;
      if (bvhRes.pushedCount > 0) anyCorrection = true;
    } else {
      // 'sdf' mode: both exact-mesh stats are null so the telemetry panel stays clean.
      lastStKnnBodyStats = null;
      lastBvhBodyStats = null;
    }

    for (let i = 0; i < count; i++) {
      const o = i * 3;
      if (this.pinMaskBytes[i]) {
        this.surfRelVel[o] = 0;
        this.surfRelVel[o + 1] = 0;
        this.surfRelVel[o + 2] = 0;
        continue;
      }

      let x = this.positions[o];
      let y = this.positions[o + 1];
      let z = this.positions[o + 2];
      let relSurfDx = 0;
      let relSurfDy = 0;
      let relSurfDz = 0;
      const r = Math.floor(i / cols);
      const useRearBias = r >= 14 && up3y > 0.55;
      const rbx = useRearBias ? rearX : 0;
      const rby = useRearBias ? rearY : 0;
      const rbz = useRearBias ? rearZ : 0;

      if (useStKnnExactMesh) {
        // Two-tier SDF safety backup for exact-mesh modes:
        // - Upper rows (r < 10, armpits/shoulders): deep-core-only (-14 mm) so zero armpit webbing.
        // - Lower rows (r >= 10, tunic hem & swinging legs): +2.5 mm with rearBias so backward-
        //   swinging calves/heels NEVER trap or tunnel vertices between the legs.
        const backupMargin = r >= 10 ? 0.0025 : -0.014;
        if (this.surfaceCollider.pushOutSdf(x, y, z, backupMargin, this.sdfOut, r >= 10 ? 4 : 2, rbx, rby, rbz)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
          anyCorrection = true;
        }
      } else if (useLiveSdfCpu) {
        if (this.liveSdf!.pushOutCpu(x, y, z, guardMargin, this.sdfOut, 5, rbx, rby, rbz)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
          anyCorrection = true;
        }
      } else {
        if (this.surfaceCollider.pushOutSdf(x, y, z, guardMargin, this.sdfOut, 5, rbx, rby, rbz)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
          anyCorrection = true;
        }
        if (!this.skipLiveMeshGrid && this.surfaceCollider.pushOutLiveMesh(x, y, z, this.liveMargin + 0.001, dt, this.meshOut, 2)) {
          x = this.meshOut[0];
          y = this.meshOut[1];
          z = this.meshOut[2];
          // Damp local limb friction carry (0.25x) so a forward-swinging boot gently
          // brushes the hem aside instead of throwing the cape forward between the legs.
          relSurfDx = (this.meshOut[3] * dt - frameAnchorDx) * 0.25;
          relSurfDy = (this.meshOut[4] * dt - frameAnchorDy) * 0.25;
          relSurfDz = (this.meshOut[5] * dt - frameAnchorDz) * 0.25;
          anyCorrection = true;
        }
      }
      y = Math.max(floorY, y);
      this.positions[o] = x;
      this.positions[o + 1] = y;
      this.positions[o + 2] = z;
      this.surfRelVel[o] = relSurfDx;
      this.surfRelVel[o + 1] = relSurfDy;
      this.surfRelVel[o + 2] = relSurfDz;
    }

    // Fast 2-pass geometry-driven quad-center + edge-midpoint SDF clearance (< 0.25 ms):
    // Checks each quad's center AND edge midpoints against the live surface so ANY tightly
    // curved shoulder, pauldron, or spine on ANY race pushes free cloth vertices cleanly over
    // the curve without hardcoded row magic. Skipped in Exact Clothes (ST-kNN) mode.
    const colSteps = this.panel.wrap ? cols : cols - 1;
    const p = this.positions;
    const sampleOut4 = _tmpLiveSdfOut;
    if (!useStKnnExactMesh) {
      for (let qPass = 0; qPass < 2; qPass++) {
        this.quadAccDx.fill(0);
        this.quadAccDy.fill(0);
        this.quadAccDz.fill(0);
        this.quadAccW.fill(0);
        let quadHits = 0;
        for (let r = 0; r + 1 < rows; r++) {
          const useRearBias = r >= 14 && up3y > 0.55;
          const rbx = useRearBias ? rearX : 0;
          const rby = useRearBias ? rearY : 0;
          const rbz = useRearBias ? rearZ : 0;
          for (let c = 0; c < colSteps; c++) {
            const c1 = (c + 1) % cols;
            const i0 = r * cols + c;
            const i1 = r * cols + c1;
            const i2 = (r + 1) * cols + c;
            const i3 = (r + 1) * cols + c1;
            const x0 = p[i0 * 3], y0 = p[i0 * 3 + 1], z0 = p[i0 * 3 + 2];
            const x1 = p[i1 * 3], y1 = p[i1 * 3 + 1], z1 = p[i1 * 3 + 2];
            const x2 = p[i2 * 3], y2 = p[i2 * 3 + 1], z2 = p[i2 * 3 + 2];
            const x3 = p[i3 * 3], y3 = p[i3 * 3 + 1], z3 = p[i3 * 3 + 2];

            // Pick the deepest penetrating sample among quad center and 2 edge midpoints
            // so convex curvature (pauldrons, shoulders, backs) never pokes through edges.
            const c0x = 0.25 * (x0 + x1 + x2 + x3), c0y = 0.25 * (y0 + y1 + y2 + y3), c0z = 0.25 * (z0 + z1 + z2 + z3);
            const e1x = 0.5 * (x0 + x2), e1y = 0.5 * (y0 + y2), e1z = 0.5 * (z0 + z2);
            const e2x = 0.5 * (x2 + x3), e2y = 0.5 * (y2 + y3), e2z = 0.5 * (z2 + z3);

            let qx = c0x, qy = c0y, qz = c0z;
            let minD = Infinity;
            for (let k = 0; k < 3; k++) {
              const sx = k === 0 ? c0x : k === 1 ? e1x : e2x;
              const sy = k === 0 ? c0y : k === 1 ? e1y : e2y;
              const sz = k === 0 ? c0z : k === 1 ? e1z : e2z;
              const dk = useLiveSdfCpu
                ? (this.liveSdf!.sampleCpu(sx, sy, sz, sampleOut4) ? sampleOut4[0] : 1.0)
                : this.surfaceCollider.quickSdfDistance(sx, sy, sz);
              if (dk < minD) {
                minD = dk;
                qx = sx; qy = sy; qz = sz;
              }
            }

            if (minD >= guardMargin) continue;
            const pushed = useLiveSdfCpu
              ? this.liveSdf!.pushOutCpu(qx, qy, qz, guardMargin + 0.002, this.sdfOut, 4, rbx, rby, rbz)
              : this.surfaceCollider.pushOutSdf(qx, qy, qz, guardMargin + 0.002, this.sdfOut, 4, rbx, rby, rbz);
            if (!pushed) continue;
            const dx = this.sdfOut[0] - qx;
            const dy = this.sdfOut[1] - qy;
            const dz = this.sdfOut[2] - qz;
            const mag = Math.hypot(dx, dy, dz);
            if (mag < 1e-5) continue;
            // Scale up push slightly when 2 corners are pinned (e.g. row-0 collar strip)
            // so the free adjacent row lifts cleanly over curved shoulders.
            const freeCorners =
              (this.pinMaskBytes[i0] ? 0 : 1) +
              (this.pinMaskBytes[i1] ? 0 : 1) +
              (this.pinMaskBytes[i2] ? 0 : 1) +
              (this.pinMaskBytes[i3] ? 0 : 1);
            if (freeCorners === 0) continue;
            const boost = freeCorners <= 2 ? 1.15 : 1.0;
            const scale = (Math.min(mag * boost, 0.036)) / mag;
            const pxq = dx * scale;
            const pyq = dy * scale;
            const pzq = dz * scale;
            quadHits++;
            if (!this.pinMaskBytes[i0]) { this.quadAccDx[i0] += pxq; this.quadAccDy[i0] += pyq; this.quadAccDz[i0] += pzq; this.quadAccW[i0] += 1; }
            if (!this.pinMaskBytes[i1]) { this.quadAccDx[i1] += pxq; this.quadAccDy[i1] += pyq; this.quadAccDz[i1] += pzq; this.quadAccW[i1] += 1; }
            if (!this.pinMaskBytes[i2]) { this.quadAccDx[i2] += pxq; this.quadAccDy[i2] += pyq; this.quadAccDz[i2] += pzq; this.quadAccW[i2] += 1; }
            if (!this.pinMaskBytes[i3]) { this.quadAccDx[i3] += pxq; this.quadAccDy[i3] += pyq; this.quadAccDz[i3] += pzq; this.quadAccW[i3] += 1; }
          }
        }
        if (quadHits === 0) break;
        anyCorrection = true;
        for (let i = 0; i < count; i++) {
          const w = this.quadAccW[i];
          if (w <= 0) continue;
          p[i * 3] += this.quadAccDx[i] / w;
          p[i * 3 + 1] = Math.max(floorY, p[i * 3 + 1] + this.quadAccDy[i] / w);
          p[i * 3 + 2] += this.quadAccDz[i] / w;
        }
      }
    }

    // 3a. Generic live inner-layer collision: collide against ANY currently active live
    //     inner garment meshes (tunic, robe, armor, etc.) so flaring inner layers never
    //     poke through outer cloth on any race or outfit stack.
    if (this.liveInnerMeshes.length > 0) {
      this.liveInnerCollider.rebuildFromMeshes(this.liveInnerMeshes, {
        minX, minY, minZ, maxX, maxY, maxZ,
      });
      const innerMargin = Math.max(0.0065, this.liveMargin);
      const innerHits = this.liveInnerCollider.resolveCloth(
        this.positions,
        this.pinMaskBytes,
        rows,
        cols,
        this.panel.wrap,
        innerMargin,
        isCape && up3y > 0.55 ? { startRow: 12, rearX, rearY, rearZ } : undefined,
      );
      if (innerHits > 0) anyCorrection = true;
    }

    // Final hard-guarantee vertex SDF guard after quad push-out, plus fallback contact buffer write.
    // In `st-knn-mesh` mode, `bodyContact` was already populated from exact surface triangles above.
    if (!useStKnnExactMesh) {
      for (let i = 0; i < count; i++) {
        const bOff = i * 12;
        if (this.pinMaskBytes[i]) {
          bodyContact[bOff + 7] = 0;
          continue;
        }
        const o = i * 3;
        let x = p[o];
        let y = p[o + 1];
        let z = p[o + 2];
        const r = Math.floor(i / cols);
        const useRearBias = r >= 14 && up3y > 0.55;
        const rbx = useRearBias ? rearX : 0;
        const rby = useRearBias ? rearY : 0;
        const rbz = useRearBias ? rearZ : 0;
        if (useLiveSdfCpu) {
          if (
            this.liveSdf!.sampleCpu(x, y, z, sampleOut4) &&
            sampleOut4[0] < guardMargin &&
            this.liveSdf!.pushOutCpu(x, y, z, guardMargin, this.sdfOut, 5, rbx, rby, rbz)
          ) {
            x = this.sdfOut[0];
            y = Math.max(floorY, this.sdfOut[1]);
            z = this.sdfOut[2];
            p[o] = x;
            p[o + 1] = y;
            p[o + 2] = z;
            anyCorrection = true;
          }
        } else if (this.surfaceCollider.quickSdfDistance(x, y, z) < guardMargin) {
          if (this.surfaceCollider.pushOutSdf(x, y, z, guardMargin, this.sdfOut, 6, rbx, rby, rbz)) {
            x = this.sdfOut[0];
            y = Math.max(floorY, this.sdfOut[1]);
            z = this.sdfOut[2];
            p[o] = x;
            p[o + 1] = y;
            p[o + 2] = z;
            this.surfRelVel[o] = 0;
            this.surfRelVel[o + 1] = 0;
            this.surfRelVel[o + 2] = 0;
            anyCorrection = true;
          }
        }
        if (liveSdfGpuActive) {
          // When `NedoLiveSdf` is live on GPU, shaders sample the deforming 3D field directly.
          bodyContact[bOff + 7] = 0;
        } else if (this.surfaceCollider.sampleOutwardSdf(x, y, z, this.sdfInfo)) {
          const sd = this.sdfInfo[0];
          const nx = this.sdfInfo[1];
          const ny = this.sdfInfo[2];
          const nz = this.sdfInfo[3];
          const shift = sd - (this.liveMargin + 0.0015);
          bodyContact[bOff] = x - nx * shift;
          bodyContact[bOff + 1] = y - ny * shift;
          bodyContact[bOff + 2] = z - nz * shift;
          bodyContact[bOff + 3] = contactRadius;
          bodyContact[bOff + 4] = nx;
          bodyContact[bOff + 5] = ny;
          bodyContact[bOff + 6] = nz;
          // Activate NeDO barrier/friction ONLY near true touch distance (~2.4 cm).
          bodyContact[bOff + 7] = sd < this.liveMargin + contactRadius + 0.008 ? 1.0 : 0.0;
          bodyContact[bOff + 8] = this.surfRelVel[o];
          bodyContact[bOff + 9] = this.surfRelVel[o + 1];
          bodyContact[bOff + 10] = this.surfRelVel[o + 2];
          bodyContact[bOff + 11] = 220.0;
        } else {
          bodyContact[bOff + 7] = 0;
        }
      }
    }

    // Tiny-NeDO v3 (13K) lightweight neural refinement step: when the active solver model
    // is 'tiny-v3-13k', lazily load weights + build the 3-level graph once, then run a single
    // gradient-refinement iteration on non-pinned vertices with a bounded displacement clamp so
    // drape stays silky-stable instead of overshooting. While loading, report { ready: false }.
    if (activeNedoTuning.solverModel === 'tiny-v3-13k') {
      if (!this.tinyV3Optimizer && !this.tinyV3Loading) {
        this.tinyV3Loading = true;
        void (async () => {
          try {
            const weights = await loadTinyNedoV3Weights();
            const graph = buildThreeLevelGraph(count, this.triIndices);
            this.tinyV3Optimizer = new TinyNedoV3Optimizer(graph, weights, this.pinMaskBytes);
          } catch (e) {
            console.warn('tinyNedoV3Solver: failed to initialize', e);
            this.tinyV3Optimizer = null;
          } finally {
            this.tinyV3Loading = false;
          }
        })();
      }
      if (this.tinyV3Optimizer) {
        // Amortize CPU Tiny-NeDO v3 refinement at stride 2 and reuse pre-allocated buffers
        // so FPS stays high while keeping smooth stretch relaxation.
        this.tinyV3StepCounter++;
        if ((this.tinyV3StepCounter & 1) === 1 || !lastTinyV3Stats?.ready) {
          if (!this.tinyV3Grad || this.tinyV3Grad.length !== count * 3) {
            this.tinyV3Grad = new Float32Array(count * 3);
            this.tinyV3Delta = new Float32Array(count * 3);
          }
          const rawGrad = this.tinyV3Grad;
          const delta = this.tinyV3Delta!;
          rawGrad.fill(0);
          const restPos = this.cleanRest;
          const pos = this.positions;
          const wrap = this.panel.wrap;
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const i = r * cols + c;
              if (this.pinMaskBytes[i]) continue;
              const o = i * 3;
              const px = pos[o], py = pos[o + 1], pz = pos[o + 2];
              const rx = restPos[o], ry = restPos[o + 1], rz = restPos[o + 2];
              let gx = 0, gy = 0, gz = 0;
              const addSpring = (ni: number) => {
                const no = ni * 3;
                const dx = px - pos[no], dy = py - pos[no + 1], dz = pz - pos[no + 2];
                const len = Math.hypot(dx, dy, dz);
                if (len < 1e-6) return;
                const restLen = Math.hypot(rx - restPos[no], ry - restPos[no + 1], rz - restPos[no + 2]);
                const stretch = (len - restLen) / len;
                gx += dx * stretch;
                gy += dy * stretch;
                gz += dz * stretch;
              };
              if (r > 0) addSpring((r - 1) * cols + c);
              if (r + 1 < rows) addSpring((r + 1) * cols + c);
              if (c > 0) addSpring(r * cols + (c - 1));
              else if (wrap) addSpring(r * cols + (cols - 1));
              if (c + 1 < cols) addSpring(r * cols + (c + 1));
              else if (wrap) addSpring(r * cols);
              rawGrad[o] = gx;
              rawGrad[o + 1] = gy;
              rawGrad[o + 2] = gz;
            }
          }
          this.tinyV3Optimizer.resetStep();
          const stats = this.tinyV3Optimizer.stepIteration(rawGrad, delta);
          const clamp = 0.0015;
          let scaleMag = 0;
          for (let i = 0; i < count; i++) {
            if (this.pinMaskBytes[i]) continue;
            const o = i * 3;
            const dx = Math.max(-clamp, Math.min(clamp, delta[o]));
            const dy = Math.max(-clamp, Math.min(clamp, delta[o + 1]));
            const dz = Math.max(-clamp, Math.min(clamp, delta[o + 2]));
            this.positions[o] += dx;
            this.positions[o + 1] = Math.max(floorY, this.positions[o + 1] + dy);
            this.positions[o + 2] += dz;
            scaleMag = Math.max(scaleMag, Math.abs(dx), Math.abs(dy), Math.abs(dz));
          }
          lastTinyV3Stats = { elapsedMs: stats.elapsedMs, scaleMag, ready: true };
        }
      } else {
        lastTinyV3Stats = { elapsedMs: 0, scaleMag: 0, ready: false };
      }
    } else {
      lastTinyV3Stats = null;
    }

    // GPU Catmull-Rom bicubic cloth upsampling: when bicubicSubdiv > 1, lazily construct
    // an upsampler for that level, patch the toon material once, and swap the mesh geometry
    // to the higher-resolution render mesh. The vertex shader evaluates the bicubic surface
    // from the sim grid positions stored in a small DataTexture, so there is zero extra
    // simulation cost — just a higher-resolution render of the same sim.
    if (activeNedoTuning.bicubicSubdiv !== this.activeBicubicSubdiv) {
      if (activeNedoTuning.bicubicSubdiv === 1) {
        this.mesh.geometry = this.geometry;
        // Disable any existing upsampler so the sim mesh renders cleanly.
        const keys = Object.keys(this.bicubicUpsamplers) as unknown as (2 | 3)[];
        for (const key of keys) {
          this.bicubicUpsamplers[key]?.setEnabled(false);
        }
      } else {
        const subdiv = activeNedoTuning.bicubicSubdiv as 2 | 3;
        if (!this.bicubicUpsamplers[subdiv]) {
          this.bicubicUpsamplers[subdiv] = new BicubicClothUpsampler(rows, cols, this.panel.wrap, subdiv);
          this.bicubicUpsamplers[subdiv].patchMaterial(this.clothMaterial);
        }
        // Disable the other subdiv level if present.
        if (subdiv === 2 && this.bicubicUpsamplers[3]) {
          this.bicubicUpsamplers[3].setEnabled(false);
        } else if (subdiv === 3 && this.bicubicUpsamplers[2]) {
          this.bicubicUpsamplers[2].setEnabled(false);
        }
        this.bicubicUpsamplers[subdiv]!.setEnabled(true);
        this.mesh.geometry = this.bicubicUpsamplers[subdiv]!.geometry;
      }
      this.activeBicubicSubdiv = activeNedoTuning.bicubicSubdiv as BicubicSubdivLevel;
    }
    // Feed sim positions into the active upsampler so the vertex shader can evaluate the
    // high-resolution surface. Only runs when an upsampling level > 1 is active.
    if (this.activeBicubicSubdiv !== 1) {
      this.bicubicUpsamplers[this.activeBicubicSubdiv]?.updateFromSimPositions(this.positions);
    }

    // Sync full co-moving + collision-cleared positions back to GPU so local physics
    // never drops behind root motion even across 30 fps WebGPU readback frames.
    const movedSinceDispatch =
      Math.hypot(carryDx, carryDy, carryDz) > 5e-4 || Math.abs(rawDeltaYaw) > 2e-3;

    this.computeSmoothGridNormals();
    (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;

    // 3b. Update real-time Cloth Clipping Diagnostics (throttled every 100 ms, <0.25 ms).
    //     Measures vertex & quad-center penetrations against BOTH the body/rigid SDF
    //     AND any live-deforming inner garment layers, plus inter-leg wedging.
    this.diagnostics.scan(
      this.positions,
      this.pinMaskBytes,
      (sx, sy, sz, out4) => {
        let valid = false;
        if (useLiveSdfCpu && this.liveSdf!.sampleCpu(sx, sy, sz, sampleOut4)) {
          out4[0] = sampleOut4[0];
          out4[1] = sampleOut4[1];
          out4[2] = sampleOut4[2];
          out4[3] = sampleOut4[3];
          valid = true;
        } else if (this.surfaceCollider.sampleOutwardSdf(sx, sy, sz, out4)) {
          valid = true;
        }
        if (
          this.liveInnerCollider.sampleCount > 0 &&
          this.liveInnerCollider.sampleSignedDist(
            sx, sy, sz, this.liveInnerOut4, 0.028,
            isCape && up3y > 0.55 ? rearX : 0,
            isCape && up3y > 0.55 ? rearY : 0,
            isCape && up3y > 0.55 ? rearZ : 0,
          )
        ) {
          if (!valid || this.liveInnerOut4[0] < out4[0]) {
            out4[0] = this.liveInnerOut4[0];
            out4[1] = this.liveInnerOut4[1];
            out4[2] = this.liveInnerOut4[2];
            out4[3] = this.liveInnerOut4[3];
            valid = true;
          }
        }
        return valid;
      },
      {
        anchorX: currAnchorX,
        anchorY: currAnchorY,
        anchorZ: currAnchorZ,
        rearX,
        rearY,
        rearZ,
        latX: latHx,
        latZ: latHz,
        upY: up3y,
      },
      now,
      100,
    );

    // 4. Resolve shared Entity Forge wind & Doll Poser 2.0 3D cloak-tug forces.
    const ext = sampleNedoExternalForces(
      now,
      dt,
      this.windState,
      280.0,
      this.smoothRefVel.x,
      this.smoothRefVel.y,
      this.smoothRefVel.z,
      1.45,
      true,
    );

    // Apply current tuning and dispatch next asynchronous WebGPU NeDO optimization step
    // ONLY when the previous async readback has drained (zero queue pileup).
    const effectiveIters = this.maxIterations !== undefined
      ? Math.min(this.maxIterations, Math.max(4, Math.min(6, activeNedoTuning.iterations)))
      : Math.max(4, Math.min(6, activeNedoTuning.iterations));
    this.solver.setStepConfig(
      effectiveIters,
      this.substepsOverride ?? 1,
    );
    if (!this.solver.isBusy()) {
      if (anyCorrection || movedSinceDispatch) {
        this.solver.syncPositionsFromCpu(this.positions);
      }
      this.dispatchAnchorWorld.set(currAnchorX, currAnchorY, currAnchorZ);
      this.dispatchAnchorYaw = currAnchorYaw;
    }
    this.solver.stepFrame(
      dt,
      9.81 * activeNedoTuning.gravityScale,
      activeNedoTuning.damping,
      activeNedoTuning.stiffnessScale,
      this.pinTargetsFull,
      ext,
      [frameAnchorDx, frameAnchorDy, frameAnchorDz],
      floorY,
    );
  }

  /** Dynamically updates the list of live-deforming inner garment meshes worn underneath. */
  setLiveInnerMeshes(meshes: readonly Mesh[]): void {
    this.liveInnerMeshes = meshes;
  }

  getLiveSdf(): NedoLiveSdf | null {
    return this.liveSdf;
  }

  getTelemetry(): NedoClothTelemetry {
    return this.solver.getTelemetry();
  }

  readPositions(): Float32Array {
    return new Float32Array(this.positions);
  }

  readPinTargets(): Float32Array | null {
    return this.hasPins ? new Float32Array(this.pinCurrWorld) : null;
  }

  measureClearance(): ClothClearance | null {
    if (this.liveSdf?.hasCpuSnapshot()) {
      let inside = 0;
      let throughSkin = 0;
      let worstSkinDepth = 0;
      let minClearance = Infinity;
      let hemY = -Infinity;
      let count = 0;
      let worst: ClothClearance['worst'] = null;
      const out4 = _tmpLiveSdfOut;
      const { rows, cols } = this.panel;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const o = i * 3;
          const x = this.positions[o];
          const y = this.positions[o + 1];
          const z = this.positions[o + 2];
          if (r === rows - 1 && y > hemY) hemY = y;
          if (this.pinSet.has(i)) continue;
          if (!this.liveSdf.sampleCpu(x, y, z, out4)) continue;
          const clearance = out4[0] - this.liveMargin;
          if (clearance < minClearance) minClearance = clearance;
          if (clearance < -0.001) inside++;
          if (out4[0] < 0) {
            throughSkin++;
            if (-out4[0] > worstSkinDepth) {
              worstSkinDepth = -out4[0];
              worst = {
                row: r,
                col: c,
                collider: 'liveSdf',
                depthM: -out4[0],
                point: [x, y, z],
                inside: ['liveSdf'],
              };
            }
          }
          count++;
        }
      }
      return {
        points: count,
        inside,
        minClearance: Number.isFinite(minClearance) ? minClearance : 0,
        hemY: Number.isFinite(hemY) ? hemY : 0,
        insideBy: throughSkin > 0 ? { liveSdf: throughSkin } : {},
        throughSkin,
        worstSkinDepth,
        worst,
      };
    }
    this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    return this.surfaceCollider.measureSdfClearance(
      this.positions,
      this.panel.rows,
      this.panel.cols,
      this.pinSet,
    );
  }

  dispose(): void {
    this.disposed = true;
    this.solver.dispose();
    this.bvhBodyCollider.dispose();
    this.diagnostics.dispose();
    this.geometry.dispose();
    for (const upsampler of Object.values(this.bicubicUpsamplers)) {
      upsampler.dispose?.();
    }
    this.bicubicUpsamplers = {};
    const mat = this.mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
  }
}
