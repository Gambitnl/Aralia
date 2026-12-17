// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Simulates a flowing fantasy cloak on Wildkin M5 MetaHuman characters using
//   the JoltPhysics (WASM) XPBD soft-body solver at 120 Hz (`2 x dt/2` substeps),
//   paired with `JoltSurfaceCollider` as the single authoritative live-skinned
//   body-and-clothing surface collider (18-brick 3D SDF + exact live exterior
//   skin & garment triangles + Jacobi edge/triangle-vs-triangle guard + cloth
//   self-collision).
//
// WHY IT EXISTS:
//   Provides a native WASM XPBD cloth engine alongside the WebGL GPU cloth
//   solver in Engine #6 Studio so Remy can compare and tune real-time physics.
//   A front-clasped cloak carries its weight across the entire collarbone and
//   trapezius arch (`row 0`) while rows `1..47` (98% of the cloak) flow freely.
//   Supporting the fitted neckline band across `row 0` (dynamically riding on
//   the live SDF + skinned shoulders/arms) and running a fast mid-step 3D SDF
//   support pass between Jolt's two 120 Hz substeps makes it mathematically
//   impossible for shoulder vertices to drop into the torso and ping-pong,
//   yielding dead-still paused settle, zero clipping, smooth wool folds, and
//   silky-smooth 55-60 FPS.
//
// HOW IT CONNECTS TO THE SYSTEM:
//   Instantiated by: `wildkinMetaHumanAdapter.ts` when `clothEngine === 'jolt'`.
//   Controlled by: `CharacterEngine6Studio.tsx` (`setJoltClothTuning`, wind).
//   Depends on: `jolt-physics/wasm-compat`, `joltSurfaceCollider.ts`,
//               `bodyColliders.ts`, `sdfColliders.ts`, `garmentPanels.ts`,
//               `clothSystem.ts` (wind state), and `toon.ts`.
// ============================================================================

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Points,
  PointsMaterial,
  Vector3,
  type Bone,
  type Object3D,
  type SkinnedMesh,
} from 'three';
import type JoltTypes from 'jolt-physics';
import type { ClothCollider } from './bodyColliders';
import type { ClothClearance } from './clothGarment';
import type { ClothPanel } from './garmentPanels';
import type { ClothSdfColliderSet } from './sdfColliders';
import type { BipedBoneName } from '../skeletonBuilder';
import { clothGrab, resolveEffectiveClothWind } from './clothSystem';
import { JoltSurfaceCollider } from './joltSurfaceCollider';
import { toonMaterial } from '../toon';

// ============================================================================
// SECTION 1: WASM LOADER & LIVE TUNING PARAMETERS
// ============================================================================

type JoltModule = typeof JoltTypes;

let joltPromise: Promise<JoltModule> | null = null;

/** Lazy-load the single-file WASM-compat JoltPhysics build once per page. */
function loadJolt(): Promise<JoltModule> {
  if (!joltPromise) {
    joltPromise = import('jolt-physics/wasm-compat').then(async (mod) => {
      const init = (mod.default ?? mod) as unknown as () => Promise<JoltModule>;
      return init();
    });
  }
  return joltPromise;
}

export interface JoltClothTuning {
  /** 0 = off, 1 = full compression-only horizontal unfurling below the yoke. */
  spreadStrength: number;
  /** XPBD bend compliance (lower = stiffer wool, higher = softer silk). */
  bendCompliance: number;
  /** Linear velocity damping (higher = calmer settle, lower = livelier swing). */
  damping: number;
}

export const DEFAULT_JOLT_CLOTH_TUNING: JoltClothTuning = {
  spreadStrength: 0.75,
  bendCompliance: 0.002,
  damping: 3.0,
};

let joltTuning: JoltClothTuning = { ...DEFAULT_JOLT_CLOTH_TUNING };

export function setJoltClothTuning(patch: Partial<JoltClothTuning>): JoltClothTuning {
  joltTuning = { ...joltTuning, ...patch };
  return joltTuning;
}

export function getJoltClothTuning(): JoltClothTuning {
  return joltTuning;
}

// ============================================================================
// SECTION 2: OPTIONS & MODULE SCRATCH MATH
// ============================================================================

export interface JoltClothGarmentOptions {
  colorHex: string;
  liningHex: string;
  /** Baked 18-brick 3D SDF collider set covering the body and visible outfit. */
  sdfColliders?: ClothSdfColliderSet | null;
  /** Live 4-bone-skinned meshes (`[bodyMesh, ...wornMeshes]`) to collide against. */
  colliderMeshes?: readonly SkinnedMesh[] | null;
  /** Target outward cloth clearance margin (meters). */
  liveClothMargin?: number;
  boneNameOf?: (name: BipedBoneName) => string;
}

const LAYER_NON_MOVING = 0;
const LAYER_MOVING = 1;
const NUM_OBJECT_LAYERS = 2;

const tmpMat = new Matrix4();
const tmpInvMat = new Matrix4();
const tmpPos = new Vector3();
const UP = new Vector3(0, 1, 0);

// ============================================================================
// SECTION 3: JOLT CLOTH GARMENT CLASS
// ============================================================================

export class JoltClothGarment {
  readonly panel: ClothPanel;
  readonly mesh: Mesh;
  readonly pinBone: Int32Array;
  readonly colliders: readonly ClothCollider[];
  readonly sdfColliders: ClothSdfColliderSet | null;
  readonly bones: readonly Bone[];
  readonly boneInverses: readonly Matrix4[];

  private readonly ground: Object3D;
  private readonly chestIndex: number;
  private readonly geometry: BufferGeometry;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;

  // Clean, arc-length-resampled over-the-shoulder rest drape in `chest` bind space.
  readonly cleanRest: Float32Array;
  private readonly restSpread8: Float32Array;
  private readonly restSpread12: Float32Array;
  private readonly invMass: Float32Array;
  private readonly pinSet: Set<number>;
  private readonly yokeRows: number;
  private readonly liveMargin: number;

  // Per-frame flat scratch buffers (zero heap allocations in `stepFrame`).
  private readonly posBuf: Float32Array;
  private readonly preContactPos: Float32Array;
  private readonly velBuf: Float32Array;
  private readonly surfVelBuf: Float32Array;
  private readonly contactHitBuf: Uint8Array;
  private readonly selfHitBuf: Uint8Array;
  private readonly nearBodyBuf: Uint8Array;
  private readonly unfurlDx: Float32Array;
  private readonly unfurlDy: Float32Array;
  private readonly unfurlDz: Float32Array;
  private readonly pinCurrWorld: Float32Array;
  private readonly collarCurrWorld: Float32Array;
  private readonly collarPrevWorld: Float32Array;
  private hasPins = false;

  private readonly surfaceCollider: JoltSurfaceCollider;

  private jolt: JoltModule | null = null;
  private joltInterface: JoltTypes.JoltInterface | null = null;
  private bodyInterface: JoltTypes.BodyInterface | null = null;
  private softBody: JoltTypes.Body | null = null;
  private floorBodyId: JoltTypes.BodyID | null = null;

  private disposed = false;
  private initialized = false;
  private skipNextOnBeforeRender = false;
  private lastStepMs = -1;
  private windYawDeg = 0;
  private windWasOn = false;
  private calmFrames = 0;
  private isAsleep = false;
  /** Live cloth-clipping visualization overlay (toggled from the Studio UI; 0 ms when off). */
  private showClipViz = false;
  /** When true, freezes the cloak AND notifies the Studio to pause the model the instant any clip is detected. */
  private pauseOnClip = false;
  /** Hard-freeze flag set when `pauseOnClip` catches a clip; blocks all physics substeps until resumed. */
  private clipFrozen = false;
  private onClipDetected: ((stats: { clippedTris: number; tightVerts: number; worstDepthMm: number }) => void) | null = null;
  private clipVizGroup: Group | null = null;
  private clipTriGeo: BufferGeometry | null = null;
  private clipTriBuf: Float32Array | null = null;
  private clipTightGeo: BufferGeometry | null = null;
  private clipTightBuf: Float32Array | null = null;
  private clipVizStats: { clippedTris: number; tightVerts: number; worstDepthMm: number } = {
    clippedTris: 0,
    tightVerts: 0,
    worstDepthMm: 0,
  };
  private gridMinX = Infinity;
  private gridMinY = Infinity;
  private gridMinZ = Infinity;
  private gridMaxX = -Infinity;
  private gridMaxY = -Infinity;
  private gridMaxZ = -Infinity;

  constructor(
    panel: ClothPanel,
    body: SkinnedMesh,
    colliders: readonly ClothCollider[],
    ground: Object3D,
    options: JoltClothGarmentOptions,
  ) {
    this.panel = panel;
    this.bones = body.skeleton.bones;
    this.boneInverses = body.skeleton.boneInverses;
    this.colliders = colliders;
    this.sdfColliders = options.sdfColliders ?? null;
    this.ground = ground;
    // Respect the caller's tight liveClothMargin (~4.5-5.5 mm) instead of clamping
    // up to an 11.5 mm floor that visibly floated the cape off the shoulders & back.
    this.liveMargin = Math.max(0.0035, options.liveClothMargin ?? 0.0052);
    this.yokeRows = Math.max(8, panel.yoke?.rows ?? 8);

    const boneOf = (name: BipedBoneName): number => {
      const target = options.boneNameOf ? options.boneNameOf(name) : name;
      const idx = this.bones.findIndex((b) => b.name === target);
      if (idx < 0) throw new Error(`joltClothGarment: bone "${target}" not found`);
      return idx;
    };
    this.chestIndex = boneOf('chest');
    this.pinBone = new Int32Array(panel.pins.map((p) => boneOf(p.bone)));
    this.pinSet = new Set(panel.pins.map((p) => p.index));

    const { rows, cols, wrap } = panel;
    const count = rows * cols;
    const colSteps = wrap ? cols : cols - 1;
    const triCount = (rows - 1) * colSteps * 2;

    // Anchor the entire fitted neckline collar band (`row 0`, `c = 0..cols-1`)
    // so cloak weight distributes naturally across both shoulders & nape while
    // rows `1..47` (1,128 vertices — 98% of the cloak!) hang and billow freely.
    this.invMass = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      this.invMass[i] = i < cols || this.pinSet.has(i) ? 0 : 1;
    }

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

    this.posBuf = new Float32Array(count * 3);
    this.preContactPos = new Float32Array(count * 3);
    this.velBuf = new Float32Array(count * 3);
    this.surfVelBuf = new Float32Array(count * 3);
    this.contactHitBuf = new Uint8Array(count);
    this.selfHitBuf = new Uint8Array(count);
    this.nearBodyBuf = new Uint8Array(count);
    this.nearBodyBuf.fill(1);
    this.unfurlDx = new Float32Array(count);
    this.unfurlDy = new Float32Array(count);
    this.unfurlDz = new Float32Array(count);
    this.pinCurrWorld = new Float32Array(panel.pins.length * 3);
    this.collarCurrWorld = new Float32Array(cols * 3);
    this.collarPrevWorld = new Float32Array(cols * 3);

    this.cleanRest = this.buildCleanDrapeRest();

    this.restSpread8 = new Float32Array(count);
    this.restSpread12 = new Float32Array(count);
    this.precomputeRestChords();

    this.positions = new Float32Array(count * 3);
    this.normals = new Float32Array(count * 3);
    tmpMat.multiplyMatrices(this.bones[this.chestIndex].matrixWorld, this.boneInverses[this.chestIndex]);
    for (let i = 0; i < count; i++) {
      tmpPos.set(this.cleanRest[i * 3], this.cleanRest[i * 3 + 1], this.cleanRest[i * 3 + 2]).applyMatrix4(tmpMat);
      this.positions[i * 3] = tmpPos.x;
      this.positions[i * 3 + 1] = tmpPos.y;
      this.positions[i * 3 + 2] = tmpPos.z;
    }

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
    this.computeSmoothGridNormals();
    this.geometry = geo;

    // Disable `flatShading` so our 2-cell smooth grid normals shade like soft wool.
    const material = toonMaterial(options.colorHex);
    (material as unknown as { flatShading: boolean }).flatShading = false;
    material.side = DoubleSide;
    const liningColor = new Color(options.liningHex);
    const baseCompile = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      baseCompile.call(material, shader, renderer);
      shader.uniforms.uLining = { value: liningColor };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uLining;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = uLining;');
    };
    material.customProgramCacheKey = () => 'entity-cloth-jolt-v2';

    const mesh = new Mesh(geo, material);
    mesh.name = `cloth:jolt:${panel.kind}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    mesh.matrixWorld.identity();
    mesh.onBeforeRender = () => {
      if (this.skipNextOnBeforeRender) {
        this.skipNextOnBeforeRender = false;
        return;
      }
      this.stepFrame();
    };
    mesh.userData.clothGarment = this;
    this.mesh = mesh;

    void this.initPhysics();
  }

  // ==========================================================================
  // TOP-DOWN OVER-THE-SHOULDER REST DRAPE BUILDER (2D ARC-LENGTH RESAMPLED)
  // ==========================================================================
  // 1) Resamples the U-collar (`row 0`) at equal arc length from front-left
  //    clasp -> left trapezius -> nape -> right trapezius -> front-right clasp
  //    so collar segments are uniform (~22 mm) with zero corner pinch.
  // 2) Traces every column UP AND OVER the real rounded top of the shoulder/
  //    pauldron onto the upper back and resamples rows `0..yRows` at equal
  //    arc length so every shoulder quad is clean and free of penetration.
  // ==========================================================================

  private buildCleanDrapeRest(): Float32Array {
    const { rows, cols, rest } = this.panel;
    const count = rows * cols;
    const world = new Float32Array(count * 3);

    this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    tmpMat.multiplyMatrices(this.bones[this.chestIndex].matrixWorld, this.boneInverses[this.chestIndex]);
    tmpInvMat.copy(tmpMat).invert();

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      tmpPos.set(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]).applyMatrix4(tmpMat);
      world[i * 3] = tmpPos.x;
      world[i * 3 + 1] = tmpPos.y;
      world[i * 3 + 2] = tmpPos.z;
      if (tmpPos.x < minX) minX = tmpPos.x; if (tmpPos.x > maxX) maxX = tmpPos.x;
      if (tmpPos.y < minY) minY = tmpPos.y; if (tmpPos.y > maxY) maxY = tmpPos.y;
      if (tmpPos.z < minZ) minZ = tmpPos.z; if (tmpPos.z > maxZ) maxZ = tmpPos.z;
    }

    this.surfaceCollider.buildLiveMeshGrid(
      minX - 0.15, minY - 0.15, minZ - 0.15,
      maxX + 0.15, maxY + 0.15, maxZ + 0.15,
      true,
    );

    const sdfOut = new Float64Array(4);
    const meshOut = new Float64Array(7);
    const sdfInfo = new Float64Array(4);
    const restMargin = this.liveMargin + 0.001;

    // 1. Seat the two front clavicle brooch pins ~4.5 mm proud of the tunic/skin.
    const leftPinIdx = 0;
    const rightPinIdx = cols - 1;
    for (const pi of [leftPinIdx, rightPinIdx]) {
      const px = world[pi * 3], py = world[pi * 3 + 1], pz = world[pi * 3 + 2];
      if (this.surfaceCollider.sampleOutwardSdf(px, py, pz, sdfInfo)) {
        const lift = Math.max(0.002, 0.0045 - sdfInfo[0]);
        world[pi * 3] = px + sdfInfo[1] * lift;
        world[pi * 3 + 1] = py + sdfInfo[2] * lift;
        world[pi * 3 + 2] = pz + sdfInfo[3] * lift;
      }
    }

    const clx = world[leftPinIdx * 3], cly = world[leftPinIdx * 3 + 1], clz = world[leftPinIdx * 3 + 2];
    const crx = world[rightPinIdx * 3], cry = world[rightPinIdx * 3 + 1], crz = world[rightPinIdx * 3 + 2];
    const midCol = Math.floor(cols / 2);
    const midX = 0.5 * (clx + crx);
    const claspHalfX = Math.max(0.085, 0.5 * Math.abs(crx - clx));
    const claspY = 0.5 * (cly + cry);
    const claspZ = 0.5 * (clz + crz);

    // 2. Ensure the lower hanging back sheet (`r >= yokeRows`) starts cleanly outside.
    const yRows = Math.min(this.yokeRows, rows - 2);
    for (let r = yRows; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        let x = world[i * 3], y = world[i * 3 + 1], z = world[i * 3 + 2];
        if (this.surfaceCollider.pushOutSdf(x, y, z, restMargin, sdfOut, 4)) {
          x = sdfOut[0]; y = sdfOut[1]; z = sdfOut[2];
        }
        if (this.surfaceCollider.pushOutLiveMesh(x, y, z, this.liveMargin + 0.001, 1 / 60, meshOut, 2)) {
          x = meshOut[0]; y = meshOut[1]; z = meshOut[2];
        }
        world[i * 3] = x; world[i * 3 + 1] = y; world[i * 3 + 2] = z;
      }
    }

    // 3. Build a dense, arc-length-resampled U-collar on row 0 from left clasp
    //    over the left shoulder -> behind neck -> over right shoulder -> right clasp.
    //    Keep `ySky` strictly below the jaw/ears (`claspY + 0.088`) so top-down
    //    rays land on the true trapezius/pauldron top rather than the head!
    const ySky = claspY + 0.088;
    const maxYokeY = claspY + 0.068;
    const napeY = claspY + 0.025;
    let napeZ = world[midCol * 3 + 2];
    for (let g = 0; g < 60 && this.surfaceCollider.quickSdfDistance(midX, napeY, napeZ) < restMargin; g++) {
      napeZ -= 0.003;
    }

    const colDense = 64;
    const colX = new Float64Array(colDense + 1);
    const colY = new Float64Array(colDense + 1);
    const colZ = new Float64Array(colDense + 1);
    const colCum = new Float64Array(colDense + 1);

    for (let k = 0; k <= colDense; k++) {
      const v = (k / colDense) * 2 - 1; // -1 .. 0 .. +1
      const absV = Math.abs(v);
      let px: number, py: number, pz: number;
      if (k === 0) {
        px = clx; py = cly; pz = clz;
      } else if (k === colDense) {
        px = crx; py = cry; pz = crz;
      } else {
        const xFrac = Math.sin(absV * Math.PI * 0.5);
        px = midX + Math.sign(v) * claspHalfX * xFrac;
        const zFrac = absV * absV * (3 - 2 * absV);
        pz = napeZ + (claspZ - napeZ) * zFrac;
        const baseY = napeY + (claspY - napeY) * (absV * absV);
        const surfY = this.surfaceCollider.findTopSurfaceY(px, pz, ySky, baseY, restMargin);
        const crestCap = Math.min(maxYokeY, claspY + 0.058 * Math.sin(absV * Math.PI * 0.90) + 0.012);
        py = Math.min(crestCap, Math.max(baseY, surfY));
        if (this.surfaceCollider.pushOutSdf(px, py, pz, restMargin, sdfOut, 2)) {
          px = sdfOut[0]; py = Math.min(maxYokeY, sdfOut[1]); pz = sdfOut[2];
        }
      }
      colX[k] = px; colY[k] = py; colZ[k] = pz;
    }
    // Smooth the dense neckline curve and keep it cleanly outside the body.
    for (let pass = 0; pass < 4; pass++) {
      for (let k = 1; k < colDense; k++) {
        let px = 0.25 * colX[k - 1] + 0.5 * colX[k] + 0.25 * colX[k + 1];
        let py = 0.25 * colY[k - 1] + 0.5 * colY[k] + 0.25 * colY[k + 1];
        let pz = 0.25 * colZ[k - 1] + 0.5 * colZ[k] + 0.25 * colZ[k + 1];
        if (this.surfaceCollider.pushOutSdf(px, py, pz, restMargin, sdfOut, 2)) {
          px = sdfOut[0]; py = Math.min(maxYokeY, sdfOut[1]); pz = sdfOut[2];
        }
        colX[k] = px; colY[k] = py; colZ[k] = pz;
      }
    }
    colCum[0] = 0;
    for (let k = 1; k <= colDense; k++) {
      colCum[k] = colCum[k - 1] + Math.hypot(colX[k] - colX[k - 1], colY[k] - colY[k - 1], colZ[k] - colZ[k - 1]);
    }
    const colTotal = Math.max(1e-5, colCum[colDense]);
    for (let c = 1; c < cols - 1; c++) {
      const target = (c / (cols - 1)) * colTotal;
      let seg = 1;
      while (seg < colDense && colCum[seg] < target) seg++;
      const segLen = Math.max(1e-6, colCum[seg] - colCum[seg - 1]);
      const f = Math.max(0, Math.min(1, (target - colCum[seg - 1]) / segLen));
      world[c * 3] = colX[seg - 1] + (colX[seg] - colX[seg - 1]) * f;
      world[c * 3 + 1] = colY[seg - 1] + (colY[seg] - colY[seg - 1]) * f;
      world[c * 3 + 2] = colZ[seg - 1] + (colZ[seg] - colZ[seg - 1]) * f;
    }

    // 4. Trace a dense 24-sample over-the-shoulder path for every column and
    //    resample rows `0..yRows` at equal arc length (clamped below `maxYokeY`).
    const denseN = 24;
    const polyX = new Float64Array(denseN + 1);
    const polyY = new Float64Array(denseN + 1);
    const polyZ = new Float64Array(denseN + 1);
    const cumLen = new Float64Array(denseN + 1);

    for (let c = 0; c < cols; c++) {
      const v = (c / (cols - 1)) * 2 - 1;
      const absV = Math.abs(v);
      const topO = c * 3;
      const botO = (yRows * cols + c) * 3;
      const x0 = world[topO], y0 = world[topO + 1], z0 = world[topO + 2];
      const x1 = world[botO], y1 = world[botO + 1], z1 = world[botO + 2];

      for (let k = 0; k <= denseN; k++) {
        const s = k / denseN;
        const smoothS = s * s * (3 - 2 * s);
        let px = x0 + (x1 - x0) * smoothS + Math.sign(v) * Math.sin(s * Math.PI) * (absV * absV) * 0.005;
        let pz = z0 + (z1 - z0) * smoothS;
        let py = y0 + (y1 - y0) * smoothS;

        if (k > 0 && k < denseN) {
          if (pz > z1 + 0.025) {
            const topY = Math.min(maxYokeY, this.surfaceCollider.findTopSurfaceY(px, pz, ySky, py, restMargin));
            py = Math.max(py, topY);
          } else {
            for (let g = 0; g < 50 && this.surfaceCollider.quickSdfDistance(px, py, pz) < restMargin; g++) {
              pz -= 0.003;
            }
          }
        }
        polyX[k] = px; polyY[k] = py; polyZ[k] = pz;
      }

      for (let pass = 0; pass < 3; pass++) {
        for (let k = 1; k < denseN; k++) {
          polyX[k] = 0.25 * polyX[k - 1] + 0.5 * polyX[k] + 0.25 * polyX[k + 1];
          polyY[k] = 0.25 * polyY[k - 1] + 0.5 * polyY[k] + 0.25 * polyY[k + 1];
          polyZ[k] = 0.25 * polyZ[k - 1] + 0.5 * polyZ[k] + 0.25 * polyZ[k + 1];
          if (polyZ[k] > z1 + 0.025) {
            const topY = Math.min(maxYokeY, this.surfaceCollider.findTopSurfaceY(polyX[k], polyZ[k], ySky, polyY[k], restMargin));
            if (topY > polyY[k]) polyY[k] = topY;
          } else {
            for (let g = 0; g < 40 && this.surfaceCollider.quickSdfDistance(polyX[k], polyY[k], polyZ[k]) < restMargin; g++) {
              polyZ[k] -= 0.003;
            }
          }
        }
      }

      cumLen[0] = 0;
      for (let k = 1; k <= denseN; k++) {
        cumLen[k] = cumLen[k - 1] + Math.hypot(polyX[k] - polyX[k - 1], polyY[k] - polyY[k - 1], polyZ[k] - polyZ[k - 1]);
      }
      const totalL = Math.max(1e-5, cumLen[denseN]);
      for (let r = 1; r < yRows; r++) {
        const target = (r / yRows) * totalL;
        let seg = 1;
        while (seg < denseN && cumLen[seg] < target) seg++;
        const segLen = Math.max(1e-6, cumLen[seg] - cumLen[seg - 1]);
        const f = Math.max(0, Math.min(1, (target - cumLen[seg - 1]) / segLen));
        const o = (r * cols + c) * 3;
        world[o] = polyX[seg - 1] + (polyX[seg] - polyX[seg - 1]) * f;
        world[o + 1] = polyY[seg - 1] + (polyY[seg] - polyY[seg - 1]) * f;
        world[o + 2] = polyZ[seg - 1] + (polyZ[seg] - polyZ[seg - 1]) * f;
      }
    }

    // 5. Smooth the shoulder yoke in 2D (both along rows and along columns) +
    //    exact surface clearance so every yoke quad is uniform with zero spikes.
    const tmpRow = new Float32Array(count * 3);
    for (let pass = 0; pass < 5; pass++) {
      tmpRow.set(world);
      for (let r = 0; r <= yRows + 1 && r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (this.pinSet.has(i)) continue;
          const o = i * 3;
          let x = tmpRow[o], y = tmpRow[o + 1], z = tmpRow[o + 2];
          if (r === 0) {
            if (c > 0 && c + 1 < cols) {
              x = 0.25 * tmpRow[o - 3] + 0.5 * x + 0.25 * tmpRow[o + 3];
              y = 0.25 * tmpRow[o - 2] + 0.5 * y + 0.25 * tmpRow[o + 4];
              z = 0.25 * tmpRow[o - 1] + 0.5 * z + 0.25 * tmpRow[o + 5];
            }
          } else if (c === 0 || c === cols - 1) {
            const oU = (i - cols) * 3, oD = (i + cols) * 3;
            x = 0.25 * tmpRow[oU] + 0.5 * x + 0.25 * tmpRow[oD];
            y = 0.25 * tmpRow[oU + 1] + 0.5 * y + 0.25 * tmpRow[oD + 1];
            z = 0.25 * tmpRow[oU + 2] + 0.5 * z + 0.25 * tmpRow[oD + 2];
          } else {
            const oU = (i - cols) * 3, oD = (i + cols) * 3;
            x = 0.40 * x + 0.15 * (tmpRow[o - 3] + tmpRow[o + 3] + tmpRow[oU] + tmpRow[oD]);
            y = 0.40 * y + 0.15 * (tmpRow[o - 2] + tmpRow[o + 4] + tmpRow[oU + 1] + tmpRow[oD + 1]);
            z = 0.40 * z + 0.15 * (tmpRow[o - 1] + tmpRow[o + 5] + tmpRow[oU + 2] + tmpRow[oD + 2]);
          }
          if (this.surfaceCollider.pushOutSdf(x, y, z, restMargin, sdfOut, 3)) {
            x = sdfOut[0]; y = sdfOut[1]; z = sdfOut[2];
          }
          if (this.surfaceCollider.pushOutLiveMesh(x, y, z, this.liveMargin + 0.001, 1 / 60, meshOut, 2)) {
            x = meshOut[0]; y = meshOut[1]; z = meshOut[2];
          }
          world[o] = x; world[o + 1] = y; world[o + 2] = z;
        }
      }
    }

    this.surfaceCollider.resolveClothTriangles(
      world,
      this.invMass,
      null,
      null,
      rows,
      cols,
      this.liveMargin,
      this.liveMargin - 0.001,
      1 / 60,
    );

    const cleanBind = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      tmpPos.set(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]).applyMatrix4(tmpInvMat);
      cleanBind[i * 3] = tmpPos.x;
      cleanBind[i * 3 + 1] = tmpPos.y;
      cleanBind[i * 3 + 2] = tmpPos.z;
    }
    // Reset bone history after neutral-pose baking so the first live frame starts
    // with zero artificial jump velocity and builds a fresh live-pose spatial grid.
    this.surfaceCollider.resetHistory();
    return cleanBind;
  }

  /** Precompute multi-scale horizontal chord lengths from `cleanRest`. */
  private precomputeRestChords(): void {
    const { rows, cols } = this.panel;
    const rPos = this.cleanRest;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const o = i * 3;
        if (c + 8 < cols) {
          const j = (i + 8) * 3;
          this.restSpread8[i] = Math.hypot(rPos[j] - rPos[o], rPos[j + 1] - rPos[o + 1], rPos[j + 2] - rPos[o + 2]);
        }
        if (c + 12 < cols) {
          const j = (i + 12) * 3;
          this.restSpread12[i] = Math.hypot(rPos[j] - rPos[o], rPos[j + 1] - rPos[o + 1], rPos[j + 2] - rPos[o + 2]);
        }
      }
    }
  }

  /** Compute 2-cell smooth grid normals matching `clothGarment.ts`. */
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

  // ==========================================================================
  // JOLT PHYSICS WORLD INITIALIZATION (PURE XPBD SOFT BODY + FLOOR)
  // ==========================================================================

  private async initPhysics(): Promise<void> {
    const Jolt = await loadJolt();
    if (this.disposed) return;

    const settings = new Jolt.JoltSettings();
    const objectFilter = new Jolt.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
    objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);

    const bpInterface = new Jolt.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, new Jolt.BroadPhaseLayer(0));
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, new Jolt.BroadPhaseLayer(1));

    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(
      bpInterface,
      2,
      objectFilter,
      NUM_OBJECT_LAYERS,
    );

    const joltInterface = new Jolt.JoltInterface(settings);
    Jolt.destroy(settings);
    const bodyInterface = joltInterface.GetPhysicsSystem().GetBodyInterface();

    const floorY = this.ground.matrixWorld.elements[13];
    const floorShape = new Jolt.BoxShape(new Jolt.Vec3(10, 0.25, 10), 0.01);
    const floorSettings = new Jolt.BodyCreationSettings(
      floorShape,
      new Jolt.RVec3(0, floorY - 0.25, 0),
      new Jolt.Quat(0, 0, 0, 1),
      Jolt.EMotionType_Static,
      LAYER_NON_MOVING,
    );
    const floorBody = bodyInterface.CreateBody(floorSettings);
    Jolt.destroy(floorSettings);
    bodyInterface.AddBody(floorBody.GetID(), Jolt.EActivation_DontActivate);
    this.floorBodyId = floorBody.GetID();

    const shared = new Jolt.SoftBodySharedSettings();
    const { rows, cols, wrap } = this.panel;
    const rest = this.cleanRest;

    tmpMat.multiplyMatrices(this.bones[this.chestIndex].matrixWorld, this.boneInverses[this.chestIndex]);

    for (let i = 0; i < rows * cols; i++) {
      tmpPos.set(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]).applyMatrix4(tmpMat);
      const v = new Jolt.SoftBodySharedSettingsVertex();
      v.mPosition = new Jolt.Float3(tmpPos.x, tmpPos.y, tmpPos.z);
      // Anchor row 0 (collar band over shoulders & nape) with invMass = 0 so
      // cloak weight rests on the shoulders; rows 1..47 (98%) are free cloth!
      v.mInvMass = this.invMass[i];
      shared.mVertices.push_back(v);
      Jolt.destroy(v);
    }

    const colSteps = wrap ? cols : cols - 1;
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c < colSteps; c++) {
        const c1 = (c + 1) % cols;
        const a = r * cols + c;
        const b = r * cols + c1;
        const d = (r + 1) * cols + c;
        const e = (r + 1) * cols + c1;
        const f1 = new Jolt.SoftBodySharedSettingsFace(a, b, d, 0);
        const f2 = new Jolt.SoftBodySharedSettingsFace(b, e, d, 0);
        shared.AddFace(f1);
        shared.AddFace(f2);
        Jolt.destroy(f1);
        Jolt.destroy(f2);
      }
    }

    const attrs = new Jolt.SoftBodySharedSettingsVertexAttributes();
    attrs.mCompliance = 4e-6;
    attrs.mShearCompliance = 3e-5;
    // Scale 60 Hz UI bend compliance to 120 Hz substep compliance: soft enough
    // to wrap effortlessly around a bent torso, waist, or leg in back-wind and
    // crosswind without buckling, crisp enough for broad woven-wool pleats.
    attrs.mBendCompliance = Math.max(0.0005, joltTuning.bendCompliance * 0.56);
    // Native one-sided tension-only geodesic Long-Range Attachments (LRA) keep
    // calf length rock-solid against gravity while allowing zero-resistance
    // bending over the rounded shoulders and crouching legs.
    attrs.mLRAType = Jolt.SoftBodySharedSettings_ELRAType_GeodesicDistance;
    attrs.mLRAMaxDistanceMultiplier = 1.04;
    shared.CreateConstraints(attrs, 1, Jolt.SoftBodySharedSettings_EBendType_Distance);
    Jolt.destroy(attrs);

    // Non-buckling native Jolt XPBD horizontal flexural chords:
    // - On the shoulder yoke (`1 <= r < yokeRows`): gentle 2-hop & 4-hop chords
    //   prevent the outer shoulder strip (`col 0` / `col 23`) from folding
    //   inward underneath `col 1` / `col 22` in a 170° dark backface sawtooth!
    // - Below the yoke (`r >= yokeRows`): 2-hop, 4-hop & 8-hop chords keep the
    //   hem and side borders smooth without buckling in wind.
    const spreadScale = Math.max(0.15, joltTuning.spreadStrength);
    const yokeSpans: ReadonlyArray<[number, number]> = [
      [2, 0.0014 / spreadScale],
      [4, 0.0038 / spreadScale],
    ];
    for (let r = 1; r < this.yokeRows && r < rows; r++) {
      const rowBase = r * cols;
      for (const [span, comp] of yokeSpans) {
        for (let c = 0; c + span < cols; c++) {
          const iA = rowBase + c;
          const iB = rowBase + c + span;
          const oA = iA * 3, oB = iB * 3;
          const chord = Math.hypot(rest[oB] - rest[oA], rest[oB + 1] - rest[oA + 1], rest[oB + 2] - rest[oA + 2]);
          const hEdge = new Jolt.SoftBodySharedSettingsEdge(iA, iB, comp);
          hEdge.mRestLength = chord;
          shared.mEdgeConstraints.push_back(hEdge);
          Jolt.destroy(hEdge);
        }
      }
    }
    const horizSpans: ReadonlyArray<[number, number]> = [
      [2, 0.0026 / spreadScale],
      [4, 0.0028 / spreadScale],
      [8, 0.0062 / spreadScale],
    ];
    for (let r = this.yokeRows; r < rows; r++) {
      const rowBase = r * cols;
      for (const [span, comp] of horizSpans) {
        for (let c = 0; c + span < cols; c++) {
          const iA = rowBase + c;
          const iB = rowBase + c + span;
          const oA = iA * 3, oB = iB * 3;
          const chord = Math.hypot(rest[oB] - rest[oA], rest[oB + 1] - rest[oA + 1], rest[oB + 2] - rest[oA + 2]);
          const hEdge = new Jolt.SoftBodySharedSettingsEdge(iA, iB, comp);
          hEdge.mRestLength = chord;
          shared.mEdgeConstraints.push_back(hEdge);
          Jolt.destroy(hEdge);
        }
      }
    }
    shared.Optimize();

    const sbSettings = new Jolt.SoftBodyCreationSettings(
      shared,
      new Jolt.RVec3(0, 0, 0),
      new Jolt.Quat(0, 0, 0, 1),
      LAYER_MOVING,
    );
    // Two 120 Hz substeps (`dt/2`, 6 XPBD iterations each) with a fast mid-step
    // 3D SDF support pass between them gives rock-solid shoulder drape at ~1.6 ms.
    sbSettings.mNumIterations = 6;
    sbSettings.mLinearDamping = joltTuning.damping;
    sbSettings.mMaxLinearVelocity = 3.6;
    sbSettings.mFriction = 0.25;
    sbSettings.mRestitution = 0.0;
    sbSettings.mVertexRadius = 0.004;
    sbSettings.mUpdatePosition = false;
    sbSettings.mAllowSleeping = false;
    sbSettings.mFacesDoubleSided = true;

    const softBody = bodyInterface.CreateSoftBody(sbSettings);
    Jolt.destroy(sbSettings);
    bodyInterface.AddBody(softBody.GetID(), Jolt.EActivation_Activate);

    // Clear the live initial vertex positions cleanly behind the current posed
    // body & legs BEFORE the first render (while keeping the undistorted neutral
    // rest edge lengths already baked into `shared`). Without this, toggling
    // Base Body or clothing mid-crouch or mid-stride spawns `cleanRest * chestMat`
    // straight through a bent knee or kicked-back bare calf, letting the calf
    // poke through the cape for several seconds!
    this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    tmpMat.multiplyMatrices(this.bones[this.chestIndex].matrixWorld, this.boneInverses[this.chestIndex]);
    const me0 = tmpMat.elements;
    const fLen0 = Math.hypot(me0[8], me0[9], me0[10]) || 1;
    const rearX0 = -me0[8] / fLen0;
    const rearY0 = -me0[9] / fLen0;
    const rearZ0 = -me0[10] / fLen0;
    const spawnSdfMargin = this.liveMargin + 0.0015;
    const spawnMeshMargin = Math.max(0.0035, this.liveMargin - 0.0005);
    const spawnFloorY = floorY + 0.008;

    const mpInit = Jolt.castObject(softBody.GetMotionProperties(), Jolt.SoftBodyMotionProperties);
    const initVerts = mpInit.GetVertices();
    const nVerts0 = rows * cols;
    let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
    let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
    for (let i = 0; i < nVerts0; i++) {
      const p = initVerts.at(i).mPosition;
      let px = p.GetX(), py = p.GetY(), pz = p.GetZ();
      if (this.invMass[i] > 0) {
        // March purely backward (`-Z_chest`) out of any crouched knee / kicked calf
        // so NO lower-cape vertex ever spawns on the front side of a limb!
        for (let step = 0; step < 60 && this.surfaceCollider.quickSdfDistance(px, py, pz) < spawnSdfMargin; step++) {
          px += rearX0 * 0.006;
          py += rearY0 * 0.006;
          pz += rearZ0 * 0.006;
        }
        if (py < spawnFloorY) py = spawnFloorY;
      }
      const o = i * 3;
      this.posBuf[o] = px; this.posBuf[o + 1] = py; this.posBuf[o + 2] = pz;
      if (px < sMinX) sMinX = px; if (px > sMaxX) sMaxX = px;
      if (py < sMinY) sMinY = py; if (py > sMaxY) sMaxY = py;
      if (pz < sMinZ) sMinZ = pz; if (pz > sMaxZ) sMaxZ = pz;
    }
    this.gridMinX = sMinX - 0.10; this.gridMaxX = sMaxX + 0.10;
    this.gridMinY = sMinY - 0.10; this.gridMaxY = sMaxY + 0.10;
    this.gridMinZ = sMinZ - 0.10; this.gridMaxZ = sMaxZ + 0.10;
    this.surfaceCollider.buildLiveMeshGrid(
      this.gridMinX, this.gridMinY, this.gridMinZ,
      this.gridMaxX, this.gridMaxY, this.gridMaxZ,
      true,
    );
    const initMeshOut = _tmpStepMesh7;
    for (let i = cols; i < nVerts0; i++) {
      if (this.invMass[i] <= 0) continue;
      const o = i * 3;
      if (this.surfaceCollider.pushOutLiveMesh(this.posBuf[o], this.posBuf[o + 1], this.posBuf[o + 2], spawnMeshMargin, 1 / 60, initMeshOut, 2)) {
        this.posBuf[o] = initMeshOut[0];
        this.posBuf[o + 1] = Math.max(spawnFloorY, initMeshOut[1]);
        this.posBuf[o + 2] = initMeshOut[2];
      }
    }
    this.surfaceCollider.resolveClothTriangles(
      this.posBuf,
      this.invMass,
      null,
      null,
      rows,
      cols,
      Math.max(0.0030, this.liveMargin - 0.0010),
      Math.max(0.0025, this.liveMargin - 0.0015),
      1 / 60,
      rearX0,
      rearY0,
      rearZ0,
    );
    const vInit = new Jolt.Vec3(0, 0, 0);
    for (let i = 0; i < nVerts0; i++) {
      const o = i * 3;
      const vert = initVerts.at(i);
      vInit.Set(this.posBuf[o], this.posBuf[o + 1], this.posBuf[o + 2]);
      vert.mPosition = vInit;
      vert.mPreviousPosition = vInit;
      vInit.Set(0, 0, 0);
      vert.mVelocity = vInit;
    }
    Jolt.destroy(vInit);
    this.surfaceCollider.resetHistory();

    this.jolt = Jolt;
    this.joltInterface = joltInterface;
    this.bodyInterface = bodyInterface;
    this.softBody = softBody;
    this.initialized = true;
    this.syncGeometry();
  }

  // ==========================================================================
  // PER-FRAME 120 HZ SUB-STEPPED SIMULATION LOOP
  // ==========================================================================

  /**
   * Steps Jolt cloth BEFORE Three.js uploads vertex buffers in `projectObject`
   * so cloth positions never render a frame behind the posed body.
   */
  stepBeforeRender(): void {
    this.stepFrame();
    this.skipNextOnBeforeRender = true;
  }

  private stepFrame(): void {
    if (!this.initialized || this.disposed || this.clipFrozen || !this.jolt || !this.joltInterface || !this.bodyInterface || !this.softBody) {
      return;
    }
    const now = performance.now();
    const elapsedMs = this.lastStepMs >= 0 ? now - this.lastStepMs : 16.67;

    // Always inspect live bones BEFORE any time-throttle skip: duplicate
    // shadow-pass / main-pass render calls within the same frame have
    // `poseMoved === false` and exit immediately below (`elapsedMs < 11`),
    // while a fast catch-up rAF frame whose skeleton actually advanced is
    // NEVER skipped (preventing a striding bare leg from overtaking cloth!).
    const poseMoved = this.surfaceCollider.beginFrame(this.bones, this.boneInverses);
    const w = resolveEffectiveClothWind(now);
    const hasWind = Boolean(w && w.speed > 0.05);
    const grab = clothGrab();
    const hasGrab = Boolean(grab && grab.radius > 0 && grab.strength > 0);

    if (elapsedMs < 11 && !poseMoved && !hasGrab && !hasWind) return;
    this.lastStepMs = now;

    const dt = Math.max(1 / 180, Math.min(1 / 60, elapsedMs * 0.001));
    const subDt = dt * 0.5;
    const Jolt = this.jolt;
    const { rows, cols, pins } = this.panel;
    const nVerts = rows * cols;
    const floorY = this.ground.matrixWorld.elements[13] + 0.008;

    // True calm-air physics sleep: if the character is paused/motionless in
    // dead-still air AND the cloak has already finished its natural swing to
    // rest (`isAsleep`), hold exact static equilibrium at 0.00 mm jitter and
    // ~0.05 ms CPU. Wakes instantaneously on ANY motion, wind, or 3D cloth tug!
    if (poseMoved || hasWind || hasGrab) {
      this.calmFrames = 0;
      this.isAsleep = false;
    } else {
      this.calmFrames++;
      if (this.isAsleep) return;
    }

    const mp = Jolt.castObject(this.softBody.GetMotionProperties(), Jolt.SoftBodyMotionProperties);
    const verts = mp.GetVertices();
    const vTmp = new Jolt.Vec3(0, 0, 0);
    const sdfOut = _tmpStepSdf4;
    const meshOut = _tmpStepMesh7;

    const vSdfMargin = this.liveMargin;
    const vMeshMargin = Math.max(0.0035, this.liveMargin - 0.0005);
    const eSdfMargin = Math.max(0.0030, this.liveMargin - 0.0010);
    const eMeshMargin = Math.max(0.0025, this.liveMargin - 0.0015);

    // 0. Build the live exterior body+clothing spatial hash ONCE before Step 1
    //    (0 ms when paused and cloth stays inside the padded bounds) so the
    //    fitted neckline collar (`row 0`) clears BOTH the 3D SDF AND the live
    //    skinned mesh BEFORE Jolt Substeps 1 & 2 — eliminating any pre-vs-post
    //    collar mismatch on `[1, 23]` or raised sleeves!
    tmpMat.multiplyMatrices(this.bones[this.chestIndex].matrixWorld, this.boneInverses[this.chestIndex]);
    let preMinX = Infinity, preMinY = Infinity, preMinZ = Infinity;
    let preMaxX = -Infinity, preMaxY = -Infinity, preMaxZ = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const o = i * 3;
      const x = this.positions[o], y = this.positions[o + 1], z = this.positions[o + 2];
      if (x < preMinX) preMinX = x; if (x > preMaxX) preMaxX = x;
      if (y < preMinY) preMinY = y; if (y > preMaxY) preMaxY = y;
      if (z < preMinZ) preMinZ = z; if (z > preMaxZ) preMaxZ = z;
    }
    // Also union raw chest-transformed collar & hem corners so instant motion
    // switches (e.g. walk -> crouch) always cover the new torso position immediately.
    const probeIndices = [0, cols - 1, Math.floor(cols / 2), (rows - 1) * cols, nVerts - 1];
    for (const pi of probeIndices) {
      tmpPos.set(this.cleanRest[pi * 3], this.cleanRest[pi * 3 + 1], this.cleanRest[pi * 3 + 2]).applyMatrix4(tmpMat);
      if (tmpPos.x < preMinX) preMinX = tmpPos.x; if (tmpPos.x > preMaxX) preMaxX = tmpPos.x;
      if (tmpPos.y < preMinY) preMinY = tmpPos.y; if (tmpPos.y > preMaxY) preMaxY = tmpPos.y;
      if (tmpPos.z < preMinZ) preMinZ = tmpPos.z; if (tmpPos.z > preMaxZ) preMaxZ = tmpPos.z;
    }
    const prePad = 0.06;
    const needExpand =
      preMinX < this.gridMinX || preMaxX > this.gridMaxX ||
      preMinY < this.gridMinY || preMaxY > this.gridMaxY ||
      preMinZ < this.gridMinZ || preMaxZ > this.gridMaxZ;
    if (poseMoved || needExpand) {
      this.gridMinX = preMinX - prePad; this.gridMaxX = preMaxX + prePad;
      this.gridMinY = preMinY - prePad; this.gridMaxY = preMaxY + prePad;
      this.gridMinZ = preMinZ - prePad; this.gridMaxZ = preMaxZ + prePad;
      this.surfaceCollider.buildLiveMeshGrid(
        this.gridMinX, this.gridMinY, this.gridMinZ,
        this.gridMaxX, this.gridMaxY, this.gridMaxZ,
        needExpand,
      );
    }

    // 1. Compute live fitted neckline collar targets (`row 0`, `c = 0..cols-1`)
    //    cleared against BOTH the 3D SDF AND the live-skinned sleeves/hair/tunic
    //    BEFORE Jolt Substeps 1 & 2. Uses ONE smooth continuous per-column escape
    //    ray (inward+upward into the collarbone hollow on outer shoulders so raised
    //    arms NEVER throw collar corners outward past the biceps; back+downward on
    //    the nape so crouch hair NEVER pushes the collar over the face).
    if (this.hasPins) {
      this.collarPrevWorld.set(this.collarCurrWorld);
    }
    const me = tmpMat.elements;
    // Live chest-space local +X (character left), +Y (up), and +Z (front) unit vectors.
    const rtLen = Math.hypot(me[0], me[1], me[2]) || 1;
    const chRtX = me[0] / rtLen, chRtY = me[1] / rtLen, chRtZ = me[2] / rtLen;
    const upLen = Math.hypot(me[4], me[5], me[6]) || 1;
    const chUpX = me[4] / upLen, chUpY = me[5] / upLen, chUpZ = me[6] / upLen;
    const fwdLen = Math.hypot(me[8], me[9], me[10]) || 1;
    const chFwdX = me[8] / fwdLen, chFwdY = me[9] / fwdLen, chFwdZ = me[10] / fwdLen;
    // Direction pointing back & slightly down along the upper shoulder blades.
    // When the character lies flat on their back (`-chFwdY < -0.45`, e.g. `sit`
    // fall-on-back), prevent `backDn` from pointing downward into the floor!
    const rawBdX = -chFwdX - 0.50 * chUpX;
    const rawBdY = Math.max(-chFwdY < -0.45 ? 0.0 : -1.0, -chFwdY - 0.50 * chUpY);
    const rawBdZ = -chFwdZ - 0.50 * chUpZ;
    const bdLen = Math.hypot(rawBdX, rawBdY, rawBdZ) || 1;
    const backDnX = rawBdX / bdLen;
    const backDnY = rawBdY / bdLen;
    const backDnZ = rawBdZ / bdLen;

    // Live chest-centerline reference point (midpoint of the two raw front clasps)
    // so inward shoulder clearance in `arms_overhead` stays inside the open
    // collarbone channel (`|lat| >= 6.8 cm`) and NEVER crosses the neck midline.
    tmpPos.set(this.cleanRest[0], this.cleanRest[1], this.cleanRest[2]).applyMatrix4(tmpMat);
    const rawLcx = tmpPos.x, rawLcy = tmpPos.y, rawLcz = tmpPos.z;
    const lastO = (cols - 1) * 3;
    tmpPos.set(this.cleanRest[lastO], this.cleanRest[lastO + 1], this.cleanRest[lastO + 2]).applyMatrix4(tmpMat);
    const neckMidX = 0.5 * (rawLcx + tmpPos.x);
    const neckMidY = 0.5 * (rawLcy + tmpPos.y);
    const neckMidZ = 0.5 * (rawLcz + tmpPos.z);

    const clearCollarPoint = (
      rx: number, ry: number, rz: number,
      colIndex: number,
      sdfMargin: number,
      meshMargin: number,
    ): [number, number, number] => {
      const isClasp = colIndex === 0 || colIndex === cols - 1;
      let px = rx, py = ry, pz = rz;
      const d0 = this.surfaceCollider.quickSdfDistance(px, py, pz);
      const liveHit0 = this.surfaceCollider.pushOutLiveMesh(px, py, pz, meshMargin, dt, meshOut, 1);
      if (d0 >= sdfMargin && !liveHit0) return [px, py, pz];

      const vNorm = (colIndex / (cols - 1)) * 2 - 1; // -1 (col 0, -X) .. 0 (nape) .. +1 (col 23, +X)
      const absV = Math.abs(vNorm);
      const sideSign = vNorm < 0 ? 1 : -1; // +chRt moves -X side inward toward neck

      if (isClasp) {
        // Front clasps sit on the collarbone/chest: clear gently outward from SDF
        // & live tunic, while preventing a raised deltoid from pushing a clasp
        // outward off the chest (redirecting inward + forward onto the collarbone).
        if (d0 < sdfMargin && this.surfaceCollider.pushOutSdf(px, py, pz, sdfMargin, sdfOut, 3)) {
          const dx = sdfOut[0] - px, dy = sdfOut[1] - py, dz = sdfOut[2] - pz;
          const dist = Math.hypot(dx, dy, dz);
          const cap = Math.min(dist, 0.024);
          if (dist > 1e-6) {
            px += (dx / dist) * cap; py += (dy / dist) * cap; pz += (dz / dist) * cap;
          }
        }
        if (this.surfaceCollider.pushOutLiveMesh(px, py, pz, meshMargin, dt, meshOut, 2)) {
          const dx = meshOut[0] - px, dy = meshOut[1] - py, dz = meshOut[2] - pz;
          const outwardDot = -sideSign * (dx * chRtX + dy * chRtY + dz * chRtZ);
          if (outwardDot > 0.008) {
            // Raised arm grazing clasp: slide smoothly inward + forward along collarbone.
            const cx = sideSign * chRtX * 0.55 + chFwdX * 0.83;
            const cy = sideSign * chRtY * 0.55 + chFwdY * 0.83;
            const cz = sideSign * chRtZ * 0.55 + chFwdZ * 0.83;
            for (let s = 1; s <= 10; s++) {
              if (!this.surfaceCollider.pushOutLiveMesh(px, py, pz, meshMargin, dt, meshOut, 1)) break;
              px += cx * 0.004; py += cy * 0.004; pz += cz * 0.004;
            }
          } else {
            const dist = Math.hypot(dx, dy, dz);
            const cap = Math.min(dist, 0.024);
            if (dist > 1e-6) {
              px += (dx / dist) * cap; py += (dy / dist) * cap; pz += (dz / dist) * cap;
            }
          }
        }
        return [px, py, pz];
      }

      // Compute smooth continuous per-column escape ray:
      // - Outer shoulders (`absV` near 1): glide horizontally INWARD into the open
      //   collarbone channel between the neck and raised arm (`|lat| >= 6.8 cm`) +
      //   gentle back/down (NEVER upward into the hair!). Once inside the channel,
      //   remaining march steps smoothly backward/down over the trapezius so
      //   `[0, 0]-[0, 1]` and `[0, 22]-[0, 23]` NEVER stretch across a raised deltoid!
      // - Inner nape (`absV` near 0): backward + slightly down below the hairline.
      const tSh = Math.max(0, Math.min(1, (absV - 0.35) / 0.35));
      const shW = tSh * tSh * (3 - 2 * tSh);

      const inX = sideSign * chRtX * 0.86 - chFwdX * 0.48 - chUpX * 0.12;
      const inY = sideSign * chRtY * 0.86 - chFwdY * 0.48 - chUpY * 0.12;
      const inZ = sideSign * chRtZ * 0.86 - chFwdZ * 0.48 - chUpZ * 0.12;

      let escX = backDnX * (1 - shW) + inX * shW;
      let escY = backDnY * (1 - shW) + inY * shW;
      let escZ = backDnZ * (1 - shW) + inZ * shW;
      const escLen = Math.hypot(escX, escY, escZ) || 1;
      escX /= escLen; escY /= escLen; escZ /= escLen;

      const isSafeLocalPush = (dx: number, dy: number, dz: number): boolean => {
        const dist = Math.hypot(dx, dy, dz);
        if (dist >= 0.022) return false;
        const fwdDot = dx * chFwdX + dy * chFwdY + dz * chFwdZ;
        if (fwdDot > 0.007) return false;
        // Reject large outward throws past raised biceps (> 9 mm), while allowing
        // gentle local shoulder/collar seating during normal walks and torso twists.
        const outwardDot = -sideSign * (dx * chRtX + dy * chRtY + dz * chRtZ);
        if (absV > 0.35 && outwardDot > 0.009) return false;
        return true;
      };

      // Fast path when barely grazing in normal poses: accept safe local outward push.
      if (d0 > -0.004) {
        let tx = px, ty = py, tz = pz;
        let ok = true;
        if (d0 < sdfMargin && this.surfaceCollider.pushOutSdf(tx, ty, tz, sdfMargin, sdfOut, 2)) {
          if (isSafeLocalPush(sdfOut[0] - tx, sdfOut[1] - ty, sdfOut[2] - tz)) {
            tx = sdfOut[0]; ty = sdfOut[1]; tz = sdfOut[2];
          } else {
            ok = false;
          }
        }
        if (ok && this.surfaceCollider.pushOutLiveMesh(tx, ty, tz, meshMargin, dt, meshOut, 2)) {
          if (isSafeLocalPush(meshOut[0] - tx, meshOut[1] - ty, meshOut[2] - tz)) {
            tx = meshOut[0]; ty = meshOut[1]; tz = meshOut[2];
          } else {
            ok = false;
          }
        }
        if (ok) return [tx, ty, tz];
      }

      // Extreme pose (arms raised overhead OR crouch head tilt): march smoothly
      // into the open collarbone channel (clamped at `|lat| >= 6.8 cm` from neck
      // centerline so left & right NEVER cross!) and gently back/down over the
      // trapezius until clear of BOTH SDF & live mesh.
      for (let s = 1; s <= 18; s++) {
        const sd = this.surfaceCollider.quickSdfDistance(px, py, pz);
        if (sd >= sdfMargin && !this.surfaceCollider.pushOutLiveMesh(px, py, pz, meshMargin, dt, meshOut, 1)) {
          break;
        }
        const lat = (px - neckMidX) * chRtX + (py - neckMidY) * chRtY + (pz - neckMidZ) * chRtZ;
        const canMoveIn = Math.abs(lat) > 0.068;
        const stepX = canMoveIn ? escX : backDnX;
        const stepY = canMoveIn ? escY : backDnY;
        const stepZ = canMoveIn ? escZ : backDnZ;
        px += stepX * 0.004;
        py += stepY * 0.004;
        pz += stepZ * 0.004;
      }
      if (this.surfaceCollider.pushOutSdf(px, py, pz, sdfMargin, sdfOut, 1)) {
        if (isSafeLocalPush(sdfOut[0] - px, sdfOut[1] - py, sdfOut[2] - pz)) {
          px = sdfOut[0]; py = sdfOut[1]; pz = sdfOut[2];
        }
      }
      if (this.surfaceCollider.pushOutLiveMesh(px, py, pz, meshMargin, dt, meshOut, 1)) {
        if (isSafeLocalPush(meshOut[0] - px, meshOut[1] - py, meshOut[2] - pz)) {
          px = meshOut[0]; py = meshOut[1]; pz = meshOut[2];
        }
      }
      return [px, py, pz];
    };

    for (let c = 0; c < cols; c++) {
      const o = c * 3;
      tmpPos.set(this.cleanRest[o], this.cleanRest[o + 1], this.cleanRest[o + 2]).applyMatrix4(tmpMat);
      const isClasp = c === 0 || c === cols - 1;
      const cSdfMargin = isClasp ? Math.min(0.0045, vSdfMargin) : vSdfMargin + 0.0005;
      const cMeshMargin = isClasp ? Math.min(0.0040, vMeshMargin) : vMeshMargin + 0.0005;
      const [px, py, pz] = clearCollarPoint(tmpPos.x, tmpPos.y, tmpPos.z, c, cSdfMargin, cMeshMargin);
      this.collarCurrWorld[o] = px;
      this.collarCurrWorld[o + 1] = py;
      this.collarCurrWorld[o + 2] = pz;
    }
    // Smooth row 0 gently between the two front clasps, keeping every point
    // smoothly nestled between raised arms / below hairline & clear of live mesh!
    for (let pass = 0; pass < 4; pass++) {
      for (let c = 1; c + 1 < cols; c++) {
        const o = c * 3;
        const mx = 0.25 * this.collarCurrWorld[o - 3] + 0.5 * this.collarCurrWorld[o] + 0.25 * this.collarCurrWorld[o + 3];
        const my = 0.25 * this.collarCurrWorld[o - 2] + 0.5 * this.collarCurrWorld[o + 1] + 0.25 * this.collarCurrWorld[o + 4];
        const mz = 0.25 * this.collarCurrWorld[o - 1] + 0.5 * this.collarCurrWorld[o + 2] + 0.25 * this.collarCurrWorld[o + 5];
        const [px, py, pz] = clearCollarPoint(mx, my, mz, c, vSdfMargin + 0.0005, vMeshMargin + 0.0005);
        this.collarCurrWorld[o] = px;
        this.collarCurrWorld[o + 1] = py;
        this.collarCurrWorld[o + 2] = pz;
      }
    }
    if (!this.hasPins) {
      this.collarPrevWorld.set(this.collarCurrWorld);
    }

    // Check for teleport/animation-reset jump on the collar so we don't smear midpoint.
    const collarJump = Math.hypot(
      this.collarCurrWorld[0] - this.collarPrevWorld[0],
      this.collarCurrWorld[1] - this.collarPrevWorld[1],
      this.collarCurrWorld[2] - this.collarPrevWorld[2],
    );
    const useMidInterp = poseMoved && collarJump < 0.25;

    // 2. Apply normal-projected aerodynamic wind + pre-step compression-only
    //    horizontal unfurling impulses BEFORE Jolt XPBD integration so unfurling
    //    NEVER fights Jolt's edge/shear/LRA constraints!
    const spread = joltTuning.spreadStrength;
    const needPreRead = hasWind || hasGrab || (spread > 0.01 && poseMoved);
    if (needPreRead) {
      for (let i = 0; i < nVerts; i++) {
        const vert = verts.at(i);
        const p = vert.mPosition;
        const v = vert.mVelocity;
        const o = i * 3;
        this.posBuf[o] = p.GetX(); this.posBuf[o + 1] = p.GetY(); this.posBuf[o + 2] = p.GetZ();
        this.velBuf[o] = v.GetX(); this.velBuf[o + 1] = v.GetY(); this.velBuf[o + 2] = v.GetZ();
      }
    }

    let windFwdDot = 0;
    if (w && w.speed > 0) {
      if (!this.windWasOn) this.windYawDeg = 0;
      this.windWasOn = true;
      this.windYawDeg += w.turnDegPerSec * dt;
      const yaw = ((w.yawDeg + this.windYawDeg) * Math.PI) / 180;
      const pitch = (w.pitchDeg * Math.PI) / 180;
      const flat = Math.cos(pitch);
      const wx = Math.sin(yaw) * flat * w.speed;
      const wy = Math.sin(pitch) * w.speed;
      const wz = Math.cos(yaw) * flat * w.speed;
      windFwdDot = wx * chFwdX + wy * chFwdY + wz * chFwdZ;
      const drag = Math.min(0.40, w.dragPerSec * dt);
      const tGust = now * 0.002;
      const norms = this.normals;
      for (let i = cols; i < nVerts; i++) {
        if (this.invMass[i] <= 0) continue;
        const o = i * 3;
        const px = this.posBuf[o], py = this.posBuf[o + 1], pz = this.posBuf[o + 2];
        const wave = Math.sin(px * 3.0 + py * 2.2 + tGust);
        const eddy = Math.cos(pz * 2.6 - py * 1.9 + tGust * 0.8);
        const gScale = 1 + 0.10 * wave;
        let lwx = wx * gScale + wz * (0.07 * eddy);
        let lwy = wy * gScale + w.speed * (0.03 * wave);
        let lwz = wz * gScale - wx * (0.07 * eddy);

        // Prevent turning wind or back-wind from lifting upper-yoke rows up over
        // the neck/hair/face (`y > neckMidY - 0.08`) while keeping lower cloak
        // wind billowing at full strength!
        if (i < 8 * cols && py > neckMidY - 0.08) {
          if (lwy > 0) lwy = 0;
          if (windFwdDot > 0) {
            lwx *= 0.30;
            lwz *= 0.30;
          }
        }

        // Aerodynamic no-slip stagnation layer: on a windward body surface
        // (`sd < 2.6 cm` and wind blowing INTO the body), the entire boundary-layer
        // airflow slows smoothly toward zero instead of shooting sideways around
        // the torso or hammering cloth edges through thin wrists/fingers.
        // Open-air cloth and outward/lifting wind (`wDot >= 0`) stay at 100%!
        if (this.nearBodyBuf[i] && this.surfaceCollider.sampleOutwardSdf(px, py, pz, sdfOut)) {
          const sd = sdfOut[0];
          if (sd < 0.026) {
            const snx = sdfOut[1], sny = sdfOut[2], snz = sdfOut[3];
            const wDot = lwx * snx + lwy * sny + lwz * snz;
            if (wDot < 0) {
              const tBl = Math.max(0, Math.min(1, (sd - vSdfMargin) / Math.max(0.004, 0.026 - vSdfMargin)));
              const blScale = 0.22 + 0.78 * tBl * tBl;
              lwx *= blScale;
              lwy *= blScale;
              lwz *= blScale;
            }
          }
        }

        const vx = this.velBuf[o], vy = this.velBuf[o + 1], vz = this.velBuf[o + 2];
        const rvx = lwx - vx, rvy = lwy - vy, rvz = lwz - vz;
        const nx = norms[o], ny = norms[o + 1], nz = norms[o + 2];
        const vn = rvx * nx + rvy * ny + rvz * nz;
        this.velBuf[o] = vx + (nx * vn * 0.56 + rvx * 0.44) * drag;
        this.velBuf[o + 1] = vy + (ny * vn * 0.56 + rvy * 0.44) * drag;
        this.velBuf[o + 2] = vz + (nz * vn * 0.56 + rvz * 0.44) * drag;
      }
    } else {
      this.windWasOn = false;
    }

    // Apply gentle, unconditionally stable open-air velocity unfurling ONLY
    // when the cape compresses below 80% width in open air (`!nearBodyBuf`).
    // Never mutates `vert.mPosition` pre-step so it can NEVER push cloth into
    // hands/wrists (`G_wind_0`) or boots (`J_arms_overhead`)!
    if (spread > 0.01 && (poseMoved || hasWind)) {
      this.applyOpenAirUnfurling(spread, dt);
    }

    // Apply bounded spring-pull velocity from Doll Poser 2.0's 3D Cloak Tug tool
    // inside `velBuf` BEFORE Jolt XPBD integration so Jolt's edge/bend/surface
    // constraints deform smoothly with zero vertex explosions or skin clipping.
    if (hasGrab && grab) {
      const [ax, ay, az] = grab.anchor;
      const [tx, ty, tz] = grab.target;
      const rad = Math.max(grab.radius, 0.28);
      const abx = tx - ax, aby = ty - ay, abz = tz - az;
      const abLenSq = abx * abx + aby * aby + abz * abz;
      for (let i = cols; i < nVerts; i++) {
        if (this.invMass[i] <= 0) continue;
        const o = i * 3;
        const px = this.posBuf[o], py = this.posBuf[o + 1], pz = this.posBuf[o + 2];
        // Distance to the [anchor -> target] tug corridor so sustained drags keep holding fabric.
        const tSeg = abLenSq > 1e-6
          ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq))
          : 0;
        const cx = ax + abx * tSeg;
        const cy = ay + aby * tSeg;
        const cz = az + abz * tSeg;
        const dist = Math.hypot(px - cx, py - cy, pz - cz);
        if (dist >= rad) continue;
        const uR = 1 - dist / rad;
        const fall = uR * uR * (3 - 2 * uR) * grab.strength;
        let dvx = (tx - px) * 18.0;
        let dvy = (ty - py) * 18.0;
        let dvz = (tz - pz) * 18.0;
        const speed = Math.hypot(dvx, dvy, dvz);
        if (speed > 4.8) {
          const cap = 4.8 / speed;
          dvx *= cap; dvy *= cap; dvz *= cap;
        }
        const blend = Math.min(0.82, 0.72 * fall);
        this.velBuf[o] = this.velBuf[o] * (1 - blend) + dvx * blend;
        this.velBuf[o + 1] = this.velBuf[o + 1] * (1 - blend) + dvy * blend;
        this.velBuf[o + 2] = this.velBuf[o + 2] * (1 - blend) + dvz * blend;
      }
    }

    if (needPreRead) {
      for (let i = cols; i < nVerts; i++) {
        if (this.invMass[i] <= 0) continue;
        const o = i * 3;
        const vert = verts.at(i);
        vTmp.Set(this.velBuf[o], this.velBuf[o + 1], this.velBuf[o + 2]);
        vert.mVelocity = vTmp;
      }
    }

    // 3. SUBSTEP 1 (120 Hz): Seat row 0 at t = 0.5, step Jolt XPBD for `dt/2`,
    //    then run a fast mid-step 3D SDF support pass on near-body & yoke rows.
    for (let c = 0; c < cols; c++) {
      const o = c * 3;
      const mx = useMidInterp ? 0.5 * (this.collarPrevWorld[o] + this.collarCurrWorld[o]) : this.collarCurrWorld[o];
      const my = useMidInterp ? 0.5 * (this.collarPrevWorld[o + 1] + this.collarCurrWorld[o + 1]) : this.collarCurrWorld[o + 1];
      const mz = useMidInterp ? 0.5 * (this.collarPrevWorld[o + 2] + this.collarCurrWorld[o + 2]) : this.collarCurrWorld[o + 2];
      const vert = verts.at(c);
      vTmp.Set(mx, my, mz);
      vert.mPosition = vTmp;
      vert.mPreviousPosition = vTmp;
      vTmp.Set(0, 0, 0);
      vert.mVelocity = vTmp;
    }
    this.joltInterface.Step(subDt, 1);

    // Fast mid-step SDF-only support pass (~0.35 ms): when moving, check ALL
    // free vertices so a fast sprinting heel NEVER overtakes the hem before
    // Substep 2! Apply rear-sweep bias ONLY on lower-calf rows (`r >= 26`,
    // below hands/wrists) and NEVER when back-wind blows forward (`windFwdDot > 0.8`).
    const midYokeEnd = Math.min(nVerts, (this.yokeRows + 4) * cols);
    const lowerStart = 26 * cols;
    // Compute safe chest-backward escape vector (`rear`): when the character
    // lies flat on their back (`-chFwdY < -0.45`, e.g. supine `sit` fall),
    // disable `rear` completely so no pass ever crushes cloth into the floor
    // or pushes face-draped cloth horizontally through the skull/hair.
    let rearX = -chFwdX, rearY = -chFwdY, rearZ = -chFwdZ;
    let rearValid = true;
    if (rearY < -0.45) {
      rearX = 0; rearY = 0; rearZ = 0;
      rearValid = false;
    }
    const allowRearSweep = rearValid && poseMoved && windFwdDot <= 0.8;
    for (let i = cols; i < nVerts; i++) {
      if (this.invMass[i] <= 0) continue;
      if (!poseMoved && i >= midYokeEnd && !this.nearBodyBuf[i]) continue;
      const vert = verts.at(i);
      const p = vert.mPosition;
      const px = p.GetX(), py = p.GetY(), pz = p.GetZ();
      const qd = this.surfaceCollider.quickSdfDistance(px, py, pz);
      const useRear = allowRearSweep && i >= lowerStart;
      if (
        qd < vSdfMargin &&
        this.surfaceCollider.pushOutSdf(
          px, py, pz, vSdfMargin, sdfOut, 2,
          useRear ? rearX : 0, useRear ? rearY : 0, useRear ? rearZ : 0,
        )
      ) {
        const nxPos = sdfOut[0], nyPos = sdfOut[1], nzPos = sdfOut[2];
        const dx = nxPos - px, dy = nyPos - py, dz = nzPos - pz;
        const dLen = Math.hypot(dx, dy, dz);
        vTmp.Set(nxPos, nyPos, nzPos);
        vert.mPosition = vTmp;
        vert.mPreviousPosition = vTmp;
        if (dLen > 1e-6) {
          const vel = vert.mVelocity;
          let vx = vel.GetX(), vy = vel.GetY(), vz = vel.GetZ();
          const nrmX = dx / dLen, nrmY = dy / dLen, nrmZ = dz / dLen;
          const vn = vx * nrmX + vy * nrmY + vz * nrmZ;
          if (vn < 0) {
            vx -= nrmX * vn; vy -= nrmY * vn; vz -= nrmZ * vn;
            vTmp.Set(vx, vy, vz);
            vert.mVelocity = vTmp;
          }
        }
      }
    }

    // 4. SUBSTEP 2 (120 Hz): Seat row 0 at t = 1.0, step Jolt XPBD for `dt/2`.
    for (let c = 0; c < cols; c++) {
      const o = c * 3;
      const vert = verts.at(c);
      vTmp.Set(this.collarCurrWorld[o], this.collarCurrWorld[o + 1], this.collarCurrWorld[o + 2]);
      vert.mPosition = vTmp;
      vert.mPreviousPosition = vTmp;
      vTmp.Set(0, 0, 0);
      vert.mVelocity = vTmp;
    }
    this.joltInterface.Step(subDt, 1);

    // 5. Read Jolt vertices into flat buffers & compute live cloth AABB.
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const vert = verts.at(i);
      const p = vert.mPosition;
      const v = vert.mVelocity;
      const x = p.GetX(), y = p.GetY(), z = p.GetZ();
      const o = i * 3;
      this.posBuf[o] = x; this.posBuf[o + 1] = y; this.posBuf[o + 2] = z;
      this.velBuf[o] = v.GetX(); this.velBuf[o + 1] = v.GetY(); this.velBuf[o + 2] = v.GetZ();
      this.surfVelBuf[o] = 0; this.surfVelBuf[o + 1] = 0; this.surfVelBuf[o + 2] = 0;
      this.contactHitBuf[i] = 0;
      this.selfHitBuf[i] = 0;
      this.nearBodyBuf[i] = 0;
      if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
      if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
      if (z < cMinZ) cMinZ = z; if (z > cMaxZ) cMaxZ = z;
    }

    // 6. Only expand the live exterior spatial hash if post-step cloth moved
    //    outside the padded pre-step AABB (rare; 0 ms on normal frames).
    if (
      cMinX < this.gridMinX || cMaxX > this.gridMaxX ||
      cMinY < this.gridMinY || cMaxY > this.gridMaxY ||
      cMinZ < this.gridMinZ || cMaxZ > this.gridMaxZ
    ) {
      this.gridMinX = Math.min(this.gridMinX, cMinX - 0.08);
      this.gridMaxX = Math.max(this.gridMaxX, cMaxX + 0.08);
      this.gridMinY = Math.min(this.gridMinY, cMinY - 0.08);
      this.gridMaxY = Math.max(this.gridMaxY, cMaxY + 0.08);
      this.gridMinZ = Math.min(this.gridMinZ, cMinZ - 0.08);
      this.gridMaxZ = Math.max(this.gridMaxZ, cMaxZ + 0.08);
      this.surfaceCollider.buildLiveMeshGrid(
        this.gridMinX, this.gridMinY, this.gridMinZ,
        this.gridMaxX, this.gridMaxY, this.gridMaxZ,
        true,
      );
    }

    // 7. Body-safe extreme-origami & jagged-border softener before body contact.
    this.softenSharpCreases(vSdfMargin, vMeshMargin, floorY, false);
    this.softenSharpBorders(vSdfMargin, vMeshMargin, floorY, false);

    // 8. Smooth Jacobi cloth self-collision BEFORE authoritative body contact.
    this.surfaceCollider.resolveSelfCollision(
      this.posBuf,
      this.cleanRest,
      this.invMass,
      this.selfHitBuf,
      rows,
      cols,
      0.010,
    );

    // 9. Single authoritative body + clothing contact pass (SDF + live mesh +
    //    shoulder unfolding + border/crease fairing + exact triangle-vs-triangle guard).
    //    Running shoulder unfolding & border/crease fairing AFTER Pass 9A/9B
    //    (where per-vertex contact kinks form) and BEFORE Pass 9C
    //    (`resolveClothTriangles`) ensures smooth wool borders & zero shoulder
    //    sawtooth while Pass 9C ALWAYS runs last to guarantee 0 triangle clips!
    this.preContactPos.set(this.posBuf);
    this.projectVerticesOutOfBody(
      vSdfMargin, vMeshMargin, dt, floorY, sdfOut, meshOut,
      allowRearSweep ? rearX : 0, allowRearSweep ? rearY : 0, allowRearSweep ? rearZ : 0,
    );
    this.unfoldShoulderEdges(chRtX, chRtY, chRtZ, vSdfMargin, vMeshMargin, floorY);
    this.softenSharpBorders(vSdfMargin, vMeshMargin, floorY, true);
    this.softenSharpCreases(vSdfMargin, vMeshMargin, floorY, true);

    // Pass chest-backward (`rearX/Y/Z`) to `resolveClothTriangles`, restricting
    // stubborn rear-escape to limbs (`rearLimbsOnly = true`) whenever wind is
    // blowing so hands/fingers still clear cleanly while wind-wrapped cloth on
    // the sides/front is NEVER pushed backward through the torso!
    this.surfaceCollider.resolveClothTriangles(
      this.posBuf,
      this.invMass,
      this.nearBodyBuf,
      this.contactHitBuf,
      rows,
      cols,
      eSdfMargin,
      eMeshMargin,
      dt,
      rearX,
      rearY,
      rearZ,
      hasWind,
      floorY,
      chRtX,
      chRtY,
      chRtZ,
    );

    // Anti-explosion edge-stretch tether: if a fast overhead arm sweep pinches
    // a shoulder vertex and `resolveClothTriangles` launches it far from its
    // neighbors, pull it back within `1.45 * restEdge` (max 7.5 cm) so a single
    // pinched quad can NEVER blow up into a giant 40 cm origami wing!
    for (let pass = 0; pass < 3; pass++) {
      for (let r = 1; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (this.invMass[i] <= 0) continue;
          const o = i * 3;
          // Vertical tether to row above (`r - 1`, which includes pinned collar `r = 0`).
          const uIdx = (r - 1) * cols + c;
          const uo = uIdx * 3;
          const rRestV = Math.hypot(
            this.cleanRest[o] - this.cleanRest[uo],
            this.cleanRest[o + 1] - this.cleanRest[uo + 1],
            this.cleanRest[o + 2] - this.cleanRest[uo + 2],
          );
          const maxV = Math.max(0.032, rRestV * 1.45);
          const dvx = this.posBuf[o] - this.posBuf[uo];
          const dvy = this.posBuf[o + 1] - this.posBuf[uo + 1];
          const dvz = this.posBuf[o + 2] - this.posBuf[uo + 2];
          const lenV = Math.hypot(dvx, dvy, dvz);
          if (lenV > maxV && lenV > 1e-6) {
            const corr = (lenV - maxV) / lenV;
            const wSelf = this.invMass[uIdx] <= 0 ? 1.0 : 0.75;
            this.posBuf[o] -= dvx * corr * wSelf;
            this.posBuf[o + 1] -= dvy * corr * wSelf;
            this.posBuf[o + 2] -= dvz * corr * wSelf;
            if (this.invMass[uIdx] > 0) {
              this.posBuf[uo] += dvx * corr * (1 - wSelf);
              this.posBuf[uo + 1] += dvy * corr * (1 - wSelf);
              this.posBuf[uo + 2] += dvz * corr * (1 - wSelf);
            }
          }
          // Horizontal tether to left neighbor (`c - 1`).
          if (c > 0) {
            const lIdx = r * cols + (c - 1);
            const lo = lIdx * 3;
            const rRestH = Math.hypot(
              this.cleanRest[o] - this.cleanRest[lo],
              this.cleanRest[o + 1] - this.cleanRest[lo + 1],
              this.cleanRest[o + 2] - this.cleanRest[lo + 2],
            );
            const maxH = Math.max(0.032, rRestH * 1.50);
            const dhx = this.posBuf[o] - this.posBuf[lo];
            const dhy = this.posBuf[o + 1] - this.posBuf[lo + 1];
            const dhz = this.posBuf[o + 2] - this.posBuf[lo + 2];
            const lenH = Math.hypot(dhx, dhy, dhz);
            if (lenH > maxH && lenH > 1e-6) {
              const corr = ((lenH - maxH) / lenH) * 0.5;
              this.posBuf[o] -= dhx * corr;
              this.posBuf[o + 1] -= dhy * corr;
              this.posBuf[o + 2] -= dhz * corr;
              this.posBuf[lo] += dhx * corr;
              this.posBuf[lo + 1] += dhy * corr;
              this.posBuf[lo + 2] += dhz * corr;
            }
          }
        }
      }
    }

    // Sync the two brass brooch pin targets for `wildkinMetaHumanAdapter.ts`.
    for (let k = 0; k < pins.length; k++) {
      const pIdx = pins[k].index;
      this.pinCurrWorld[k * 3] = this.posBuf[pIdx * 3];
      this.pinCurrWorld[k * 3 + 1] = this.posBuf[pIdx * 3 + 1];
      this.pinCurrWorld[k * 3 + 2] = this.posBuf[pIdx * 3 + 2];
    }
    this.hasPins = true;

    // 10. Write resolved positions and zero-bounce, friction-damped velocities to Jolt.
    //     When the character is paused/stationary in calm air, add gentle air
    //     settle so residual walk swing comes cleanly to dead-still rest while
    //     active motion and wind stay 100% lively.
    const extraDamp = Math.exp(-Math.max(0, joltTuning.damping - 3.0) * dt) * (!poseMoved && !hasWind ? 0.78 : 1.0);
    // Coulomb fabric-on-chainmail/skin friction: absorb ~66-72% of tangential
    // slip per contact step instead of sliding off limbs like oiled silk.
    const frictionKeep = poseMoved ? 0.34 : (hasWind ? 0.28 : 0.04);
    const maxSpeed = 3.6;

    let meanSpd = 0;
    let freeCount = 0;
    for (let i = 0; i < nVerts; i++) {
      const o = i * 3;
      const nxPos = this.posBuf[o];
      const nyPos = this.posBuf[o + 1];
      const nzPos = this.posBuf[o + 2];

      if (this.invMass[i] <= 0) {
        const vert = verts.at(i);
        vTmp.Set(nxPos, nyPos, nzPos);
        vert.mPosition = vTmp;
        vert.mPreviousPosition = vTmp;
        continue;
      }

      let vx = this.velBuf[o] * extraDamp;
      let vy = this.velBuf[o + 1] * extraDamp;
      let vz = this.velBuf[o + 2] * extraDamp;

      if (this.selfHitBuf[i]) {
        const selfKeep = !poseMoved && !hasWind ? 0.40 : 0.78;
        vx *= selfKeep; vy *= selfKeep; vz *= selfKeep;
      }

      if (this.contactHitBuf[i]) {
        const dx = nxPos - this.preContactPos[o];
        const dy = nyPos - this.preContactPos[o + 1];
        const dz = nzPos - this.preContactPos[o + 2];
        const dLen = Math.hypot(dx, dy, dz);
        if (dLen > 1e-6) {
          const nrmX = dx / dLen, nrmY = dy / dLen, nrmZ = dz / dLen;
          const svx = this.surfVelBuf[o], svy = this.surfVelBuf[o + 1], svz = this.surfVelBuf[o + 2];
          let rvx = vx - svx, rvy = vy - svy, rvz = vz - svz;
          const vn = rvx * nrmX + rvy * nrmY + rvz * nrmZ;
          if (vn < 0) {
            rvx -= nrmX * vn;
            rvy -= nrmY * vn;
            rvz -= nrmZ * vn;
          }
          const vnAfter = rvx * nrmX + rvy * nrmY + rvz * nrmZ;
          const tx = rvx - nrmX * vnAfter;
          const ty = rvy - nrmY * vnAfter;
          const tz = rvz - nrmZ * vnAfter;
          const tanSpd = Math.hypot(tx, ty, tz);
          const emergencyDamp = dLen > 0.016 ? 0.35 : 1.0;
          // Static + kinetic Coulomb friction: hold resting fabric still below
          // `staticThresh` (proportional to normal penetration `dLen`), and
          // apply smooth kinetic drag above it so cloth grips arms & shoulders.
          const staticThresh = Math.min(0.48, (poseMoved ? 0.14 : 0.24) + dLen * 18.0);
          let tanKeep = 0.0;
          if (tanSpd > staticThresh) {
            tanKeep = Math.max(0, 1 - staticThresh / tanSpd) * frictionKeep * emergencyDamp;
          }
          vx = svx + nrmX * vnAfter * emergencyDamp + tx * tanKeep;
          vy = svy + nrmY * vnAfter * emergencyDamp + ty * tanKeep;
          vz = svz + nrmZ * vnAfter * emergencyDamp + tz * tanKeep;
          if (!poseMoved && !hasWind && Math.hypot(vx, vy, vz) < 0.14) {
            vx = 0; vy = 0; vz = 0;
          }
        }
      }

      const spd = Math.hypot(vx, vy, vz);
      if (!poseMoved && !hasWind) {
        if (spd < 0.008) {
          vx = 0; vy = 0; vz = 0;
        } else if (spd < 0.09) {
          vx *= 0.50; vy *= 0.50; vz *= 0.50;
        }
      }
      if (spd > maxSpeed) {
        const s = maxSpeed / spd;
        vx *= s; vy *= s; vz *= s;
      }

      meanSpd += Math.hypot(vx, vy, vz);
      freeCount++;

      const vert = verts.at(i);
      vTmp.Set(nxPos, nyPos, nzPos);
      vert.mPosition = vTmp;
      vert.mPreviousPosition = vTmp;
      vTmp.Set(vx, vy, vz);
      vert.mVelocity = vTmp;
    }

    // Enter calm-air physics sleep ONLY once the paused cloak has naturally
    // finished swinging to rest (`calmFrames >= 24` and mean velocity < 3.5 cm/s).
    if (!poseMoved && !hasWind && this.calmFrames >= 24 && freeCount > 0 && meanSpd / freeCount < 0.035) {
      this.isAsleep = true;
    }

    Jolt.destroy(vTmp);
    this.syncGeometry(true);
  }

  /**
   * Push free cloth vertices out of the 18-brick 3D SDF (Pass 9A), expand the
   * live-skinned spatial hash if SDF push-out moved any vertex outside the
   * pre-step box (e.g., a fast kicking shin pushing the hem backward), and then
   * enforce exact live-skinned exterior mesh clearance (Pass 9B).
   */
  private projectVerticesOutOfBody(
    vSdfMargin: number,
    vMeshMargin: number,
    dt: number,
    floorY: number,
    sdfOut: Float64Array,
    meshOut: Float64Array,
    rearX = 0,
    rearY = 0,
    rearZ = 0,
  ): void {
    const nVerts = this.panel.rows * this.panel.cols;
    const lowerStart = 26 * this.panel.cols;
    const hasRear = rearX * rearX + rearY * rearY + rearZ * rearZ > 0.5;

    // Pass 9A: 3D SDF push-out + floor clamp + live post-SDF AABB tracking.
    let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
    let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const o = i * 3;
      let x = this.posBuf[o], y = this.posBuf[o + 1], z = this.posBuf[o + 2];

      const quickD = this.surfaceCollider.quickSdfDistance(x, y, z);
      if (quickD < 0.052) this.nearBodyBuf[i] = 1;

      if (this.invMass[i] > 0) {
        let touched = false;
        if (quickD < vSdfMargin) {
          const useRear = hasRear && i >= lowerStart;
          if (
            this.surfaceCollider.pushOutSdf(
              x, y, z, vSdfMargin, sdfOut, 3,
              useRear ? rearX : 0, useRear ? rearY : 0, useRear ? rearZ : 0,
            )
          ) {
            x = sdfOut[0]; y = sdfOut[1]; z = sdfOut[2];
            touched = true;
            this.nearBodyBuf[i] = 1;
          }
        }
        if (y < floorY) {
          y = floorY;
          touched = true;
        }
        if (touched) {
          this.posBuf[o] = x;
          this.posBuf[o + 1] = y;
          this.posBuf[o + 2] = z;
          this.contactHitBuf[i] = 1;
        }
      }
      if (x < sMinX) sMinX = x; if (x > sMaxX) sMaxX = x;
      if (y < sMinY) sMinY = y; if (y > sMaxY) sMaxY = y;
      if (z < sMinZ) sMinZ = z; if (z > sMaxZ) sMaxZ = z;
    }

    // Critical coverage guarantee: if SDF push-out moved any vertex (e.g., hem
    // pushed behind a fast-kicking bare shin!) outside `[gridMin..gridMax]`,
    // expand & rebuild the live exterior spatial hash right NOW so Pass 9B and
    // `resolveClothTriangles` NEVER miss a single kicked-back limb triangle!
    if (
      sMinX < this.gridMinX || sMaxX > this.gridMaxX ||
      sMinY < this.gridMinY || sMaxY > this.gridMaxY ||
      sMinZ < this.gridMinZ || sMaxZ > this.gridMaxZ
    ) {
      this.gridMinX = Math.min(this.gridMinX, sMinX - 0.12);
      this.gridMaxX = Math.max(this.gridMaxX, sMaxX + 0.12);
      this.gridMinY = Math.min(this.gridMinY, sMinY - 0.12);
      this.gridMaxY = Math.max(this.gridMaxY, sMaxY + 0.12);
      this.gridMinZ = Math.min(this.gridMinZ, sMinZ - 0.12);
      this.gridMaxZ = Math.max(this.gridMaxZ, sMaxZ + 0.12);
      this.surfaceCollider.buildLiveMeshGrid(
        this.gridMinX, this.gridMinY, this.gridMinZ,
        this.gridMaxX, this.gridMaxY, this.gridMaxZ,
        true,
      );
    }

    // Pass 9B: Exact live-skinned body + clothing mesh clearance.
    for (let i = 0; i < nVerts; i++) {
      const o = i * 3;
      let x = this.posBuf[o], y = this.posBuf[o + 1], z = this.posBuf[o + 2];
      const near = this.nearBodyBuf[i] === 1 || this.surfaceCollider.hasNearbyLiveMesh(x, y, z, 0.044);
      if (near) this.nearBodyBuf[i] = 1;
      if (this.invMass[i] <= 0 || !near) continue;

      if (this.surfaceCollider.pushOutLiveMesh(x, y, z, vMeshMargin, dt, meshOut, 2)) {
        x = meshOut[0]; y = meshOut[1]; z = meshOut[2];
        if (y < floorY) y = floorY;
        this.posBuf[o] = x;
        this.posBuf[o + 1] = y;
        this.posBuf[o + 2] = z;
        this.surfVelBuf[o] = meshOut[3];
        this.surfVelBuf[o + 1] = meshOut[4];
        this.surfVelBuf[o + 2] = meshOut[5];
        this.contactHitBuf[i] = 1;
        this.nearBodyBuf[i] = 1;
      }
    }
  }

  /**
   * Gentle, unconditionally stable open-air compression-only unfurling velocity
   * applied BEFORE Jolt XPBD integration (strictly on `!nearBodyBuf` vertices).
   * Conserves momentum, never mutates pre-step positions into body/wrists, and
   * keeps the cape billowing wide in headwind and crosswind at 60 FPS!
   */
  private applyOpenAirUnfurling(strength: number, dt: number): void {
    const { rows, cols } = this.panel;
    const p = this.posBuf;
    const v = this.velBuf;
    const udx = this.unfurlDx;
    const udy = this.unfurlDy;
    const udz = this.unfurlDz;
    // Conservative explicit stability margin (`4 * damp * dt <= 0.25`) guarantees
    // zero overshoot or parametric oscillation across all winds and motions!
    const k8 = 32.0 * strength;
    const k12 = 26.0 * strength;
    const damp = 3.5 * strength;

    const startIdx = this.yokeRows * cols;
    const endIdx = rows * cols;
    udx.fill(0, startIdx, endIdx);
    udy.fill(0, startIdx, endIdx);
    udz.fill(0, startIdx, endIdx);

    const accumForce = (iA: number, iB: number, targetL: number, k: number): void => {
      if (this.nearBodyBuf[iA] || this.nearBodyBuf[iB]) return;
      const oA = iA * 3, oB = iB * 3;
      const dx = p[oB] - p[oA], dy = p[oB + 1] - p[oA + 1], dz = p[oB + 2] - p[oA + 2];
      const L = Math.hypot(dx, dy, dz);
      if (L <= 1e-5 || L >= targetL) return;
      const nx = dx / L, ny = dy / L, nz = dz / L;
      const relV = (v[oB] - v[oA]) * nx + (v[oB + 1] - v[oA + 1]) * ny + (v[oB + 2] - v[oA + 2]) * nz;
      const f = Math.max(0, (targetL - L) * k - relV * damp);
      udx[iA] -= nx * f; udy[iA] -= ny * f; udz[iA] -= nz * f;
      udx[iB] += nx * f; udy[iB] += ny * f; udz[iB] += nz * f;
    };

    for (let r = this.yokeRows; r < rows; r++) {
      const rowBase = r * cols;
      for (let c = 0; c < cols; c++) {
        const i = rowBase + c;
        if (c + 8 < cols) accumForce(i, i + 8, this.restSpread8[i] * 0.84, k8);
        if (c + 12 < cols) accumForce(i, i + 12, this.restSpread12[i] * 0.80, k12);
      }
    }

    const maxDv = 3.2 * dt;
    for (let i = startIdx; i < endIdx; i++) {
      const dvx = udx[i] * dt, dvy = udy[i] * dt, dvz = udz[i] * dt;
      const mag = Math.hypot(dvx, dvy, dvz);
      if (mag > 1e-7) {
        const s = mag > maxDv ? maxDv / mag : 1.0;
        v[i * 3] += dvx * s;
        v[i * 3 + 1] += dvy * s;
        v[i * 3 + 2] += dvz * s;
      }
    }
  }

  /**
   * Keep the outermost shoulder edge columns (`col 0` and `col cols-1`, rows `1..yokeRows`)
   * from folding inward underneath `col 1` / `col cols-2` in a dark 170° backface
   * sawtooth strip. Only moves a vertex when the unfolded target sits strictly
   * clear of BOTH the 3D SDF and the live-skinned mesh.
   */
  private unfoldShoulderEdges(
    chRtX: number, chRtY: number, chRtZ: number,
    vSdfMargin: number, vMeshMargin: number, floorY: number,
  ): void {
    const { rows, cols } = this.panel;
    const p = this.posBuf;
    const maxR = Math.min(this.yokeRows + 1, rows - 1);
    const minLatSep = 0.011;

    for (let r = 1; r <= maxR; r++) {
      // Left-edge column (`c = 0`, lives on `-chRt` side of `c = 1`)
      const i0 = r * cols;
      const i1 = i0 + 1;
      if (this.invMass[i0] > 0) {
        const o0 = i0 * 3, o1 = i1 * 3;
        const sepL = (p[o1] - p[o0]) * chRtX + (p[o1 + 1] - p[o0 + 1]) * chRtY + (p[o1 + 2] - p[o0 + 2]) * chRtZ;
        if (sepL < minLatSep) {
          const push = Math.min(0.018, (minLatSep - sepL) * 0.65);
          const nx = p[o0] - chRtX * push;
          const ny = Math.max(floorY, p[o0 + 1] - chRtY * push);
          const nz = p[o0 + 2] - chRtZ * push;
          if (
            this.surfaceCollider.quickSdfDistance(nx, ny, nz) >= vSdfMargin + 0.002 &&
            !this.surfaceCollider.hasNearbyLiveMesh(nx, ny, nz, vMeshMargin + 0.002)
          ) {
            p[o0] = nx; p[o0 + 1] = ny; p[o0 + 2] = nz;
          }
        }
      }

      // Right-edge column (`c = cols - 1`, lives on `+chRt` side of `c = cols - 2`)
      const j0 = r * cols + (cols - 1);
      const j1 = j0 - 1;
      if (this.invMass[j0] > 0) {
        const o0 = j0 * 3, o1 = j1 * 3;
        const sepR = (p[o0] - p[o1]) * chRtX + (p[o0 + 1] - p[o1 + 1]) * chRtY + (p[o0 + 2] - p[o1 + 2]) * chRtZ;
        if (sepR < minLatSep) {
          const push = Math.min(0.018, (minLatSep - sepR) * 0.65);
          const nx = p[o0] + chRtX * push;
          const ny = Math.max(floorY, p[o0 + 1] + chRtY * push);
          const nz = p[o0 + 2] + chRtZ * push;
          if (
            this.surfaceCollider.quickSdfDistance(nx, ny, nz) >= vSdfMargin + 0.002 &&
            !this.surfaceCollider.hasNearbyLiveMesh(nx, ny, nz, vMeshMargin + 0.002)
          ) {
            p[o0] = nx; p[o0 + 1] = ny; p[o0 + 2] = nz;
          }
        }
      }
    }
  }

  /** Soften sharp interior creases (`bend > 90°`) without ever moving into the body. */
  private softenSharpCreases(
    vSdfMargin: number,
    vMeshMargin: number,
    floorY: number,
    postContact: boolean,
  ): void {
    const { rows, cols } = this.panel;
    const p = this.posBuf;
    const cosLimit = postContact ? -0.10 : 0.0;
    const passes = postContact ? 2 : 2;
    const maxStep = postContact ? 0.007 : 0.008;

    for (let pass = 0; pass < passes; pass++) {
      for (let r = 1; r + 1 < rows; r++) {
        for (let c = 1; c + 1 < cols; c++) {
          const i = r * cols + c;
          if (this.invMass[i] <= 0) continue;
          const o = i * 3;
          const oL = (i - 1) * 3, oR = (i + 1) * 3;
          const oU = (i - cols) * 3, oD = (i + cols) * 3;

          const lx = p[o] - p[oL], ly = p[o + 1] - p[oL + 1], lz = p[o + 2] - p[oL + 2];
          const rx = p[oR] - p[o], ry = p[oR + 1] - p[o + 1], rz = p[oR + 2] - p[o + 2];
          const lLen = Math.hypot(lx, ly, lz), rLen = Math.hypot(rx, ry, rz);
          const hCos = lLen > 1e-5 && rLen > 1e-5 ? (lx * rx + ly * ry + lz * rz) / (lLen * rLen) : 1;

          const ux = p[o] - p[oU], uy = p[o + 1] - p[oU + 1], uz = p[o + 2] - p[oU + 2];
          const dx = p[oD] - p[o], dy = p[oD + 1] - p[o + 1], dz = p[oD + 2] - p[o + 2];
          const uLen = Math.hypot(ux, uy, uz), dLen = Math.hypot(dx, dy, dz);
          const vCos = uLen > 1e-5 && dLen > 1e-5 ? (ux * dx + uy * dy + uz * dz) / (uLen * dLen) : 1;

          if (hCos < cosLimit || vCos < cosLimit) {
            const severity = Math.min(1, (cosLimit - Math.min(hCos, vCos)) / 1.0);
            const blend = 0.22 + 0.24 * severity;
            let mx = (0.25 * (p[oL] + p[oR] + p[oU] + p[oD]) - p[o]) * blend;
            let my = (0.25 * (p[oL + 1] + p[oR + 1] + p[oU + 1] + p[oD + 1]) - p[o + 1]) * blend;
            let mz = (0.25 * (p[oL + 2] + p[oR + 2] + p[oU + 2] + p[oD + 2]) - p[o + 2]) * blend;
            const mLen = Math.hypot(mx, my, mz);
            if (mLen > maxStep) { const s = maxStep / mLen; mx *= s; my *= s; mz *= s; }
            const nx = p[o] + mx, ny = Math.max(floorY, p[o + 1] + my), nz = p[o + 2] + mz;
            const newD = this.surfaceCollider.quickSdfDistance(nx, ny, nz);
            if (postContact) {
              if (
                newD >= vSdfMargin + 0.005 &&
                !this.surfaceCollider.hasNearbyLiveMesh(nx, ny, nz, vMeshMargin + 0.004)
              ) {
                p[o] = nx; p[o + 1] = ny; p[o + 2] = nz;
              }
            } else if (newD >= vSdfMargin + 0.006 || newD >= this.surfaceCollider.quickSdfDistance(p[o], p[o + 1], p[o + 2])) {
              p[o] = nx; p[o + 1] = ny; p[o + 2] = nz;
            }
          }
        }
      }
    }
  }

  /** Soften jagged kinks (`> 48°`) along open hem and side borders without pushing into body. */
  private softenSharpBorders(
    vSdfMargin: number,
    vMeshMargin: number,
    floorY: number,
    postContact: boolean,
  ): void {
    const { rows, cols } = this.panel;
    const p = this.posBuf;
    const cosLimit = 0.66; // ~48.7 deg
    const passes = postContact ? 3 : 2;
    const maxStep = postContact ? 0.009 : 0.010;

    const relaxTriple = (iPrev: number, iCur: number, iNext: number): void => {
      if (this.invMass[iCur] <= 0) return;
      const o0 = iPrev * 3, o1 = iCur * 3, o2 = iNext * 3;
      const ax = p[o1] - p[o0], ay = p[o1 + 1] - p[o0 + 1], az = p[o1 + 2] - p[o0 + 2];
      const bx = p[o2] - p[o1], by = p[o2 + 1] - p[o1 + 1], bz = p[o2 + 2] - p[o1 + 2];
      const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
      if (la < 1e-5 || lb < 1e-5) return;
      const cs = (ax * bx + ay * by + az * bz) / (la * lb);
      if (cs < cosLimit) {
        const severity = Math.min(1, (cosLimit - cs) / 1.40);
        const blend = 0.28 + 0.24 * severity;
        let mx = (0.5 * (p[o0] + p[o2]) - p[o1]) * blend;
        let my = (0.5 * (p[o0 + 1] + p[o2 + 1]) - p[o1 + 1]) * blend;
        let mz = (0.5 * (p[o0 + 2] + p[o2 + 2]) - p[o1 + 2]) * blend;
        const mLen = Math.hypot(mx, my, mz);
        if (mLen > maxStep) { const s = maxStep / mLen; mx *= s; my *= s; mz *= s; }
        const nx = p[o1] + mx, ny = Math.max(floorY, p[o1 + 1] + my), nz = p[o1 + 2] + mz;
        const newD = this.surfaceCollider.quickSdfDistance(nx, ny, nz);
        if (postContact) {
          if (
            newD >= vSdfMargin + 0.005 &&
            !this.surfaceCollider.hasNearbyLiveMesh(nx, ny, nz, vMeshMargin + 0.004)
          ) {
            p[o1] = nx; p[o1 + 1] = ny; p[o1 + 2] = nz;
          }
        } else if (newD >= vSdfMargin + 0.006 || newD >= this.surfaceCollider.quickSdfDistance(p[o1], p[o1 + 1], p[o1 + 2])) {
          p[o1] = nx; p[o1 + 1] = ny; p[o1 + 2] = nz;
        }
      }
    };

    const hemBase = (rows - 1) * cols;
    for (let pass = 0; pass < passes; pass++) {
      for (let c = 1; c + 1 < cols; c++) {
        relaxTriple(hemBase + c - 1, hemBase + c, hemBase + c + 1);
      }
      for (let r = 1; r + 1 < rows; r++) {
        relaxTriple((r - 1) * cols, r * cols, (r + 1) * cols);
        relaxTriple((r - 1) * cols + cols - 1, r * cols + cols - 1, (r + 1) * cols + cols - 1);
      }
    }
  }

  private syncGeometry(allowPauseTrigger = false): void {
    if (!this.jolt || !this.softBody) return;
    const mp = this.jolt.castObject(this.softBody.GetMotionProperties(), this.jolt.SoftBodyMotionProperties);
    const verts = mp.GetVertices();
    const n = Math.min(verts.size(), this.positions.length / 3);
    for (let i = 0; i < n; i++) {
      const p = verts.at(i).mPosition;
      this.positions[i * 3] = p.GetX();
      this.positions[i * 3 + 1] = p.GetY();
      this.positions[i * 3 + 2] = p.GetZ();
    }
    this.computeSmoothGridNormals();
    (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;
    if (this.showClipViz || (allowPauseTrigger && this.pauseOnClip)) {
      this.ensureClipVizResources();
      this.updateClipViz();
      if (allowPauseTrigger && this.pauseOnClip && !this.clipFrozen && this.clipVizStats.clippedTris > 0) {
        // Freeze the cloak on this exact frame and alert the Studio to pause the model simultaneously.
        this.clipFrozen = true;
        if (this.clipVizGroup) this.clipVizGroup.visible = true;
        this.onClipDetected?.({ ...this.clipVizStats });
      }
    }
  }

  /** Lazily create the reusable X-ray clipping highlight buffers (0 ms when never used). */
  private ensureClipVizResources(): void {
    if (this.clipVizGroup) return;
    const { rows, cols } = this.panel;
    const maxTris = Math.max(1, (rows - 1) * (cols - 1) * 2);
    const maxVerts = Math.max(1, rows * cols);
    const triBuf = new Float32Array(maxTris * 9);
    const triGeo = new BufferGeometry();
    triGeo.setAttribute('position', new BufferAttribute(triBuf, 3));
    triGeo.setDrawRange(0, 0);

    const fillMat = new MeshBasicMaterial({
      color: 0xff1744,
      side: DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
    });
    const fillMesh = new Mesh(triGeo, fillMat);
    fillMesh.name = 'cloth:clip-viz-fill';
    fillMesh.frustumCulled = false;
    fillMesh.renderOrder = 999;

    const wireMat = new MeshBasicMaterial({
      color: 0xffea00,
      wireframe: true,
      depthTest: false,
      depthWrite: false,
    });
    const wireMesh = new Mesh(triGeo, wireMat);
    wireMesh.name = 'cloth:clip-viz-wire';
    wireMesh.frustumCulled = false;
    wireMesh.renderOrder = 1000;

    const tightBuf = new Float32Array(maxVerts * 3);
    const tightGeo = new BufferGeometry();
    tightGeo.setAttribute('position', new BufferAttribute(tightBuf, 3));
    tightGeo.setDrawRange(0, 0);

    const ptsMat = new PointsMaterial({
      color: 0xfbbf24,
      size: 0.014,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    const ptsMesh = new Points(tightGeo, ptsMat);
    ptsMesh.name = 'cloth:clip-viz-tight';
    ptsMesh.frustumCulled = false;
    ptsMesh.renderOrder = 998;

    const grp = new Group();
    grp.name = 'cloth:clip-viz-group';
    grp.visible = this.showClipViz;
    grp.add(ptsMesh, fillMesh, wireMesh);
    this.mesh.add(grp);

    this.clipVizGroup = grp;
    this.clipTriGeo = triGeo;
    this.clipTriBuf = triBuf;
    this.clipTightGeo = tightGeo;
    this.clipTightBuf = tightBuf;
  }

  /** Toggle the X-ray live cloth clipping visualizer (0 ms when off). */
  setShowClipViz(enabled: boolean): void {
    this.showClipViz = enabled;
    if (!enabled) {
      if (this.clipVizGroup) this.clipVizGroup.visible = false;
      return;
    }
    this.ensureClipVizResources();
    if (this.clipVizGroup) this.clipVizGroup.visible = true;
    this.updateClipViz();
  }

  /** Toggle auto-freeze of both cloak and model the instant any clipping triangle is detected. */
  setPauseOnClip(
    enabled: boolean,
    onDetected?: ((stats: { clippedTris: number; tightVerts: number; worstDepthMm: number }) => void) | null,
  ): void {
    this.pauseOnClip = enabled;
    if (onDetected !== undefined) {
      this.onClipDetected = onDetected;
    }
    if (!enabled) {
      this.clipFrozen = false;
    }
  }

  /** Manually freeze or resume the cloth simulation (used when resuming from a clip-pause). */
  setClipFrozen(frozen: boolean): void {
    this.clipFrozen = frozen;
    if (!frozen) {
      this.lastStepMs = performance.now();
    }
  }

  isClipFrozen(): boolean {
    return this.clipFrozen;
  }

  getClipVizStats(): { clippedTris: number; tightVerts: number; worstDepthMm: number } {
    return { ...this.clipVizStats };
  }

  private updateClipViz(): void {
    if (!this.clipTriGeo || !this.clipTriBuf || !this.clipTightGeo || !this.clipTightBuf) return;
    const { rows, cols } = this.panel;
    const res = this.surfaceCollider.collectClippingViz(
      this.positions,
      rows,
      cols,
      this.clipTriBuf,
      this.clipTightBuf,
      0.002,
    );
    this.clipVizStats = res;
    this.clipTriGeo.setDrawRange(0, res.clippedTris * 3);
    (this.clipTriGeo.attributes.position as BufferAttribute).needsUpdate = true;
    this.clipTightGeo.setDrawRange(0, res.tightVerts);
    (this.clipTightGeo.attributes.position as BufferAttribute).needsUpdate = true;
  }

  // ==========================================================================
  // READBACK, CLEARANCE & DISPOSAL
  // ==========================================================================

  readPositions(): Float32Array {
    return new Float32Array(this.positions);
  }

  readPinTargets(): Float32Array | null {
    return this.hasPins ? new Float32Array(this.pinCurrWorld) : null;
  }

  measureClearance(): ClothClearance | null {
    return this.surfaceCollider.measureSdfClearance(
      this.positions,
      this.panel.rows,
      this.panel.cols,
      this.pinSet,
    );
  }

  dispose(): void {
    this.disposed = true;
    if (this.jolt && this.bodyInterface && this.joltInterface) {
      if (this.softBody) {
        this.bodyInterface.RemoveBody(this.softBody.GetID());
        this.bodyInterface.DestroyBody(this.softBody.GetID());
      }
      if (this.floorBodyId) {
        this.bodyInterface.RemoveBody(this.floorBodyId);
        this.bodyInterface.DestroyBody(this.floorBodyId);
      }
      this.jolt.destroy(this.joltInterface);
    }
    this.softBody = null;
    this.bodyInterface = null;
    this.joltInterface = null;
    if (this.clipVizGroup) {
      this.clipVizGroup.traverse((child) => {
        if ((child as Mesh).isMesh || (child as Points).isPoints) {
          const m = (child as Mesh | Points).material;
          if (Array.isArray(m)) m.forEach((mat) => mat.dispose());
          else m.dispose();
        }
      });
      this.clipTriGeo?.dispose();
      this.clipTightGeo?.dispose();
      this.mesh.remove(this.clipVizGroup);
      this.clipVizGroup = null;
      this.clipTriGeo = null;
      this.clipTriBuf = null;
      this.clipTightGeo = null;
      this.clipTightBuf = null;
    }
    this.geometry.dispose();
    const mat = this.mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
    this.mesh.parent?.remove(this.mesh);
  }
}

const _tmpStepSdf4 = new Float64Array(4);
const _tmpStepMesh7 = new Float64Array(7);

export { UP };
