/**
 * @file clothSystem.ts — the WebGL GPU cloth solver: one per renderer.
 *
 * Character cloth+armor campaign, slice 1c (2026-11-04; sheet 71CWggvG q3 +
 * q10: GPU particle cloth, on WebGL because the game world draws with WebGL
 * today). Every registered garment's points share one float atlas
 * (clothAtlas.ts), so the whole scene steps in a few full-atlas draws per
 * substep, whatever the number of figures.
 *
 * WHO STEPS IT. A garment mesh calls `stepFrame` from its own onBeforeRender
 * (clothGarment.ts). By then the renderer has refreshed every world matrix,
 * so pins read this frame's bones, not last frame's — a cape pinned one
 * frame late lags the shoulders and cuts into them on a turn. The first
 * garment drawn in a frame steps the system; the rest find it done. No React
 * context and no scene hook are needed, so the forge, the game and any other
 * canvas get cloth by drawing a garment.
 *
 * One real path: a renderer that is not WebGL2 with float render targets
 * throws. There is no CPU cloth to fall back to.
 *
 * TIME. A frame is split into substeps of about 1/120 s (entity-forge's
 * rate), at most MAX_SUBSTEPS, and each substep is stretched up to 1/30 s so
 * the cloth keeps real time on a slow frame. Pins and colliders move in a
 * straight line from last frame's pose to this frame's across those
 * substeps. Found in the browser pane at 4 fps (2026-11-04): with fixed short
 * substeps and pins that jumped the whole frame at once, a walking figure's
 * cape flipped up over its head. SOLVE_ITERATIONS constraint passes run per
 * substep.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 12:17:23
 * Dependents: components/DesignPreview/steps/CharacterEngine6Studio.tsx, devtools/perf/entityForgePerf.ts, systems/entities3d/three/cloth/clothGarment.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  ClampToEdgeWrapping,
  Data3DTexture,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  RedFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Bone,
  type SkinnedMesh,
  type WebGLRenderer,
} from 'three';
import { ATLAS_SIZE, ClothAtlasPacker, clearGarment, createAtlasData, writeGarment, type AtlasData, type AtlasRegion } from './clothAtlas';
import { CLOTH_COLLIDER_STRIDE, CLOTH_COLLIDER_TEXELS, poseClothColliders, type ClothCollider } from './bodyColliders';
import type { ClothPanel } from './garmentPanels';
import {
  COLLIDERS_PER_ROW,
  CONTACT_FRAGMENT,
  CONTACT_PREV_FRAGMENT,
  INTEGRATE_FRAGMENT,
  LIVE_CLEARANCE_FRAGMENT,
  MAX_GARMENT_COLLIDERS,
  PASS_VERTEX,
  PREV_FRAGMENT,
  SDF_BRICKS_PER_ROW,
  SOLVE_FRAGMENT,
} from './clothShaders';
import { LiveSkinnedSdfInstance, LiveSkinnedSdfRenderer } from './liveSkinnedSdf';
import {
  MAX_GARMENT_SDF_BRICKS,
  SDF_ATLAS_BRICKS_X,
  SDF_ATLAS_BRICKS_Y,
  SDF_BRICK_RES,
  SDF_BRICK_STRIDE,
  SDF_BRICK_TEXELS,
  floatToHalfBits,
  poseSdfBricks,
  type ClothSdfColliderSet,
} from './sdfColliders';

export const CLOTH_SUBSTEP = 1 / 120;
export const MAX_SUBSTEPS = 8;
/** Longest one substep may be stretched to on a slow frame. */
export const MAX_SUBSTEP_DT = 1 / 30;
/** A longer frame (a freeze, a hidden tab) counts as this long. */
export const MAX_FRAME_DT = 0.25;
export const SOLVE_ITERATIONS = 12;
/** Contact passes per substep. One pass left the sheet inside a leg that swept
 * through it (measured 2026-11-23: 40 points 30 mm inside the shin at one walk
 * phase); each pass resolves the same pose a little further out, and the prev
 * correction accumulates, so the extra passes still add no velocity.
 *
 * 8 -> 9 (2026-11-24). The Wildkin cape's collider shell was made complete the
 * same day (every drawn body vertex, not just the bones the biped vocabulary
 * names — see bodyColliders.ts ANONYMOUS JOINTS), which makes the hand and
 * forearm sections cover the drawn hand and elbow for the first time. The cape's
 * right edge then sat in the wedge between them and 8 passes could not clear it:
 * 1 point 3.8 mm through armR.fore with 10 points pressed into the margin, the
 * same numbers in two separate processes. 9 clears it in both (0 points through
 * skin, min clearance -0.2 mm at the same wedge), and the procedural forge capes
 * stay green at 9 (clothClearance.mjs --runs 2: all four races 0 through skin,
 * repeated pages identical). 9 is the lowest count that keeps both checks green,
 * so it is the value kept — each pass is a full-atlas fragment pass per substep. */
export const CONTACT_ITERATIONS = 12;

/**
 * Wind the sheet can be blown by (2026-11-23). OFF by default: a still figure
 * in still air must hang exactly as it did before this existed, and the rendered
 * checks assume still air. The air is one direction for the whole renderer —
 * every garment on one canvas shares it, because the sim is one atlas per
 * renderer and a showcase does not need per-garment weather.
 */
export interface ClothWind {
  /** Air speed in m/s. 0 (or a null config) is still air. */
  speed: number;
  /** Compass direction the air blows TOWARD, degrees around the figure: 0 is
   * +Z (forward, in front of a figure that faces +Z), 90 is +X. */
  yawDeg: number;
  /** How far the air rises or falls, degrees. Negative blows the hem down. */
  pitchDeg: number;
  /** Sweep, degrees per second: the hem turns with the wind. 0 holds the
   * direction, so a fixed compass bearing can be compared. */
  turnDegPerSec: number;
  /** How hard the sheet is dragged toward the air, 1/s. Higher snaps it to the
   * wind faster; the drag is relative, so it cannot add energy forever. */
  dragPerSec: number;
}

export const DEFAULT_CLOTH_WIND: ClothWind = {
  speed: 6,
  yawDeg: 180,
  pitchDeg: -10,
  turnDegPerSec: 30,
  dragPerSec: 6,
};

let windConfig: ClothWind | null = null;

/** Set the air for every cloth system on the page, or pass null for still air.
 * Partial configs patch the current one (the studio's sliders each own one
 * field). Returns the config now in force. */
export function setClothWind(next: Partial<ClothWind> | null): ClothWind | null {
  windConfig = next === null ? null : { ...(windConfig ?? DEFAULT_CLOTH_WIND), ...next };
  return windConfig;
}

/** The air in force, if any. */
export function clothWind(): ClothWind | null {
  return windConfig;
}

/** Transient wind-gust burst layered cleanly on top of `clothWind()` (Doll Poser 2.0). */
interface WindGustBurst {
  startedAtMs: number;
  durationMs: number;
  peakSpeed: number;
  yawDeg: number;
  pitchDeg: number;
}

let activeWindGust: WindGustBurst | null = null;

/** Fires a single smooth decaying wind gust (`peakSpeed` m/s over `durationSec`)
 * across all GPU and Jolt cloth garments without permanently altering sliders. */
export function triggerClothWindGust(
  peakSpeed = 14,
  durationSec = 1.8,
  yawDeg = 205,
  pitchDeg = 12,
): void {
  activeWindGust = {
    startedAtMs: performance.now(),
    durationMs: Math.max(200, durationSec * 1000),
    peakSpeed: Math.max(0, peakSpeed),
    yawDeg,
    pitchDeg,
  };
}

/** Effective air velocity for this frame: blends any active Wind-Gust Burst over `clothWind()`. */
export function resolveEffectiveClothWind(nowMs = performance.now()): ClothWind | null {
  const base = windConfig && windConfig.speed > 0.05 ? windConfig : null;
  if (!activeWindGust) return base;
  const elapsedMs = nowMs - activeWindGust.startedAtMs;
  if (elapsedMs >= activeWindGust.durationMs) {
    activeWindGust = null;
    return base;
  }
  const u = Math.max(0, elapsedMs / 1000);
  // Crisp 0.14s ramp-up followed by exponential gust decay.
  const env = u < 0.14 ? u / 0.14 : Math.exp(-2.3 * (u - 0.14));
  const gustSpeed = activeWindGust.peakSpeed * env;
  if (gustSpeed < 0.05) return base;
  if (!base) {
    return {
      speed: gustSpeed,
      yawDeg: activeWindGust.yawDeg,
      pitchDeg: activeWindGust.pitchDeg,
      turnDegPerSec: 0,
      dragPerSec: 9,
    };
  }
  const totalSpeed = base.speed + gustSpeed;
  const wGust = gustSpeed / totalSpeed;
  return {
    speed: totalSpeed,
    yawDeg: base.yawDeg + (activeWindGust.yawDeg - base.yawDeg) * wGust,
    pitchDeg: base.pitchDeg + (activeWindGust.pitchDeg - base.pitchDeg) * wGust,
    turnDegPerSec: base.turnDegPerSec,
    dragPerSec: Math.max(base.dragPerSec, 8.5),
  };
}

/** Direct 3D cloth grab & tug interaction handle shared by GPU Sim & Jolt WASM. */
export interface ClothGrabState {
  anchor: [number, number, number];
  target: [number, number, number];
  radius: number;
  strength: number;
}

let activeClothGrab: ClothGrabState | null = null;

/** Sets (or clears with null) the active 3D cloth-tug sphere used by Doll Poser 2.0. */
export function setClothGrab(next: ClothGrabState | null): ClothGrabState | null {
  activeClothGrab = next
    ? {
        anchor: [...next.anchor],
        target: [...next.target],
        radius: Math.max(0.04, next.radius),
        strength: Math.max(0, Math.min(1, next.strength)),
      }
    : null;
  return activeClothGrab;
}

/** Current active 3D cloth grab handle, or null when idle. */
export function clothGrab(): ClothGrabState | null {
  return activeClothGrab;
}
/** Over-relaxation of the averaged (Jacobi) correction. 1.5 jittered the
 * sheet into fine wrinkles in the first render; 1.2 still converges. */
const OMEGA = 1.2;
const DAMPING = 0.985;
const GARMENT_TEX_W = 256;
const GARMENT_TEX_H = 4;
const PIN_TEX_W = 256;

/** What a garment hands the system: its cut, and how to place it each frame. */
export interface ClothSource {
  readonly panel: ClothPanel;
  /** The skeleton the cloth hangs on, in bone-index order. */
  readonly bones: readonly Bone[];
  readonly boneInverses: readonly Matrix4[];
  /** Body colliders this garment tests (≤ MAX_GARMENT_COLLIDERS). Every one of
   * them is SOLID: the model and the cloak collide (owner, 2026-11-23), and a
   * garment that needs to pass through a limb would have to say so here rather
   * than by leaving the section out (nothing does today). */
  readonly colliders: readonly ClothCollider[];
  /** Optional Tier-0 baked bone-local 3D SDF bricks (`sdfColliders.ts`). */
  readonly sdfColliders?: ClothSdfColliderSet | null;
  /** Optional live 4-bone-skinned mesh list (`[body, ...wornGarments]`) for general GPU mesh SDF + self-collision. */
  readonly colliderMeshes?: readonly SkinnedMesh[] | null;
  /** Cloth surface margin (meters) when `colliderMeshes` is active. */
  readonly liveClothMargin?: number;
  /** Bone index per pin, parallel to panel.pins. */
  readonly pinBone: Int32Array;
  /** World height of the ground under the figure, this frame. */
  floorY(): number;
  /** Bind space → world for the garment's first frame (the chest skin
   * matrix): every point starts where the rest cut puts it on the live pose. */
  initMatrix(out: Matrix4): Matrix4;
}

interface Slot {
  src: ClothSource;
  region: AtlasRegion;
  garmentSlot: number;
  pinStart: number;
  colliderStart: number;
  sdfStart: number;
  sdfCount: number;
  liveSdf: LiveSkinnedSdfInstance | null;
  avgSpacing: number;
  selfCollideDist: number;
  /** World pin position last frame, to catch teleports. */
  lastPin: Vector3 | null;
  needsInit: boolean;
}

function sdfAtlasTexture(w: number, h: number, d: number, data?: Uint16Array): Data3DTexture {
  const buf = data ?? new Uint16Array(w * h * d);
  if (!data) buf.fill(floatToHalfBits(1));
  const t = new Data3DTexture(buf, w, h, d);
  t.format = RedFormat;
  t.type = HalfFloatType;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.wrapR = ClampToEdgeWrapping;
  t.unpackAlignment = 1;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function dataTexture(w: number, h: number): DataTexture {
  const t = new DataTexture(new Float32Array(w * h * 4), w, h, RGBAFormat, FloatType);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

function target(): WebGLRenderTarget {
  return new WebGLRenderTarget(ATLAS_SIZE, ATLAS_SIZE, {
    type: FloatType,
    format: RGBAFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
}

const skinM = new Matrix4();
const initM = new Matrix4();
const tmp = new Vector3();

/**
 * How much one collider's push-out counts when a point is inside several
 * (clothShaders.ts CONTACT_RULE overlap rule). The body outranks a limb, a limb outranks a
 * hand or foot: a hand that presses the cape onto the back leaves the cape on
 * the back, under the hand, not through the back.
 */
export function pushWeight(id: string): number {
  if (id.startsWith('hand') || id.startsWith('foot')) return 0.25;
  if (id.endsWith('.fore') || id.endsWith('.shin')) return 0.5;
  if (id.startsWith('torso')) return 1;
  return 0.75;
}

/** One completed cloth step, as a surface's performance module sees it. */
export interface ClothStepReading {
  /** The renderer whose atlas stepped; a listener can ignore other canvases. */
  renderer: WebGLRenderer;
  /** Elapsed milliseconds of the whole step, GPU submission included. */
  ms: number;
  /** Substeps simulated this frame (1..MAX_SUBSTEPS). */
  substeps: number;
  /** Garments registered in this renderer's atlas. */
  garments: number;
  /** Live cloth points (simulated vertices) across those garments. */
  points: number;
  /** Garments that also test the live skinned SDF. */
  liveSdfGarments: number;
}

/**
 * Optional observer for a surface's own performance module (Entity Forge).
 *
 * The engine must not import devtools, so the seam lives here and the toolkit
 * registers onto it. No observer means no extra clock reads and no per-frame
 * work; installing one adds two `performance.now()` calls and one pass over
 * the garment slots to each executed step. A throwing observer must never
 * break a frame.
 */
const clothStepObservers = new Set<(reading: ClothStepReading) => void>();

/**
 * Watch every renderer's cloth steps (each reading names its renderer, so a
 * listener can ignore other canvases). Returns the unsubscribe.
 */
export function observeClothSteps(fn: (reading: ClothStepReading) => void): () => void {
  clothStepObservers.add(fn);
  return () => {
    clothStepObservers.delete(fn);
  };
}

export class ClothSystem {
  private readonly packer = new ClothAtlasPacker();
  private readonly data: AtlasData = createAtlasData();
  private readonly slots = new Map<ClothSource, Slot>();
  private dirty = true;
  private usedRows = 0;

  private readonly pos = [target(), target()];
  private readonly prev = [target(), target()];
  private cur = 0;

  private readonly rest = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly rest2 = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly restPos = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly grid = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly meta = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly init = dataTexture(ATLAS_SIZE, ATLAS_SIZE);
  private readonly garment = dataTexture(GARMENT_TEX_W, GARMENT_TEX_H);
  private pin = dataTexture(PIN_TEX_W, 1);
  // One row holds COLLIDERS_PER_ROW colliders of CLOTH_COLLIDER_TEXELS texels
  // each. The width is derived, never written out, so the 2026-11-24 widening
  // of a collider from 8 texels to 12 (the section's centre offset cx/cz) moved
  // the texture, the packing and the shader's addressing together.
  private coll = dataTexture(COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS, 1);
  private sdfTex = sdfAtlasTexture(1, 1, 1);
  private sdfMeta = dataTexture(SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS, 1);
  private sdfAtlasDim: [number, number, number] = [1, 1, 1];
  private pinCount = 0;
  private collCount = 0;
  private sdfBrickCount = 0;
  /** This frame's pin targets and colliders (the END of the frame), and the
   * previous frame's (the START); substeps upload a blend of the two. */
  private pinTo = new Float32Array(PIN_TEX_W * 4);
  private pinFrom = new Float32Array(PIN_TEX_W * 4);
  private collTo = new Float32Array(COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS * 4);
  private collFrom = new Float32Array(COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS * 4);
  private sdfTo = new Float32Array(SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS * 4);
  private sdfFrom = new Float32Array(SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS * 4);
  private freshFrom = true;
  private lastH = CLOTH_SUBSTEP;

  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly integrate: ShaderMaterial;
  private readonly copyPrev: ShaderMaterial;
  private readonly solve: ShaderMaterial;
  /** Contacts run LAST in a substep, and twice: once on the position and once
   * on prev (see clothShaders.CONTACT_PREV_FRAGMENT). */
  private readonly contact: ShaderMaterial;
  private readonly contactPrev: ShaderMaterial;
  private readonly liveClearanceMat: ShaderMaterial;
  private readonly liveReadTarget = new WebGLRenderTarget(64, 64, {
    type: FloatType,
    format: RGBAFormat,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  private liveSdfRenderer: LiveSkinnedSdfRenderer | null = null;

  /** True once a frame has uploaded pins and colliders (lastColliders). */
  private uploaded = false;
  private lastStep = -1;
  private stepping = false;
  private initPending = false;
  /** Wind yaw accumulated since the air was last switched on, so `turnDegPerSec`
   * sweeps the hem round the figure. Per SYSTEM, not module level: two canvases
   * each turn their own clock and so both turn at the configured rate. */
  private windYawDeg = 0;
  private windWasOn = false;

  constructor(private readonly renderer: WebGLRenderer) {
    const common = {
      uPos: { value: null as unknown },
      uPrev: { value: null as unknown },
      uMeta: { value: this.meta },
      uInit: { value: this.init },
      uPin: { value: this.pin },
      uPinWidth: { value: PIN_TEX_W },
    };
    this.integrate = new ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: INTEGRATE_FRAGMENT,
      uniforms: {
        ...common,
        uDt: { value: CLOTH_SUBSTEP },
        uDtRatio: { value: 1 },
        uDamping: { value: DAMPING },
        uGravity: { value: new Vector3(0, -9.81, 0) },
        // still air until setClothWind is called
        uWind: { value: new Vector3() },
        uWindDrag: { value: 0 },
        // Doll Poser 2.0 direct 3D cloth grab sphere (anchor xyz + radius w, target xyz + strength w)
        uGrabAnchor: { value: new Vector4(0, 0, 0, 0) },
        uGrabTarget: { value: new Vector4(0, 0, 0, 0) },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.copyPrev = new ShaderMaterial({ vertexShader: PASS_VERTEX, fragmentShader: PREV_FRAGMENT, uniforms: { ...common }, depthTest: false, depthWrite: false });
    this.solve = new ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: SOLVE_FRAGMENT,
      uniforms: {
        ...common,
        uRest: { value: this.rest },
        uRest2: { value: this.rest2 },
        uRestPos: { value: this.restPos },
        uGrid: { value: this.grid },
        uGarment: { value: this.garment },
        uColl: { value: this.coll },
        uOmega: { value: OMEGA },
      },
      depthTest: false,
      depthWrite: false,
    });
    // CONTACT keeps the body out of the constraint average (clothShaders,
    // "WHY CONTACT IS ITS OWN PASS"): a push-out is a positional correction
    // with restitution 0, so it must not reach prev as velocity.
    this.contact = new ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: CONTACT_FRAGMENT,
      uniforms: {
        ...common,
        uGarment: { value: this.garment },
        uColl: { value: this.coll },
        uSdf: { value: this.sdfTex },
        uSdfMeta: { value: this.sdfMeta },
        uRestPos: { value: this.restPos },
        uGrid: { value: this.grid },
        uLiveSdf: { value: this.garment },
        uLiveMin: { value: new Vector3() },
        uLiveStep: { value: new Vector3(0.015, 0.018, 0.015) },
        uLiveInvStep: { value: new Vector3(66, 55, 66) },
        uLivePhase: { value: new Vector3(1, 1, 0) },
        uChestRear: { value: new Vector3(0, 0, -1) },
        uLiveActive: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.contactPrev = new ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: CONTACT_PREV_FRAGMENT,
      uniforms: { ...common, uContact: { value: null as unknown } },
      depthTest: false,
      depthWrite: false,
    });
    this.liveClearanceMat = new ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: LIVE_CLEARANCE_FRAGMENT,
      uniforms: {
        uPos: { value: null as unknown },
        uLiveSdf: { value: null as unknown },
        uLiveMin: { value: new Vector3() },
        uLiveInvStep: { value: new Vector3() },
        uRegionOrigin: { value: new Vector2() },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.integrate);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.rest.image.data = this.data.rest;
    this.rest2.image.data = this.data.rest2;
    this.grid.image.data = this.data.grid;
    this.meta.image.data = this.data.meta;
  }

  /** The texture holding every point's current world position. */
  positionTexture(): WebGLRenderTarget['texture'] {
    return this.pos[this.cur].texture;
  }

  /**
   * The collider placement the solver last TESTED AGAINST (the last substep's
   * blend), in this garment's collider order. `measureClearance` must use
   * this, not freshly posed colliders: the studio ticks the pose on its own
   * animation loop, which can land after the frame that solved the cloth, and
   * a live leg then reads as 20-30 mm of cut-through that the solver never saw
   * (measured 2026-11-23 — the whole false-positive class behind GG-685).
   * Null until the garment has stepped.
   */
  lastColliders(src: ClothSource): Float32Array | null {
    const slot = this.slots.get(src);
    if (!slot || !this.uploaded) return null;
    const out = new Float32Array(src.colliders.length * CLOTH_COLLIDER_STRIDE);
    for (let c = 0; c < src.colliders.length; c++) {
      const ci = slot.colliderStart + c;
      const x = (ci % COLLIDERS_PER_ROW) * CLOTH_COLLIDER_TEXELS;
      const y = Math.floor(ci / COLLIDERS_PER_ROW);
      const o = (y * COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS + x) * 4;
      out.set(this.collTo.subarray(o, o + CLOTH_COLLIDER_STRIDE), c * CLOTH_COLLIDER_STRIDE);
    }
    return out;
  }

  /**
   * The posed SDF brick transforms (`SDF_BRICK_STRIDE` floats per brick) the
   * solver last tested against for `src`, matching `lastColliders` so CPU
   * clearance readbacks see the exact frame pose the GPU solved.
   */
  lastSdfBricks(src: ClothSource): Float32Array | null {
    const slot = this.slots.get(src);
    if (!slot || !this.uploaded || slot.sdfCount === 0) return null;
    const out = new Float32Array(slot.sdfCount * SDF_BRICK_STRIDE);
    for (let k = 0; k < slot.sdfCount; k++) {
      const bi = slot.sdfStart + k;
      const x = (bi % SDF_BRICKS_PER_ROW) * SDF_BRICK_TEXELS;
      const y = Math.floor(bi / SDF_BRICKS_PER_ROW);
      const o = (y * SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS + x) * 4;
      out.set(this.sdfTo.subarray(o, o + SDF_BRICK_STRIDE), k * SDF_BRICK_STRIDE);
    }
    return out;
  }

  /** Live GPU 3D SDF instance for `src` (when live-skinned SDF mode is active). */
  getLiveSdf(src: ClothSource): LiveSkinnedSdfInstance | null {
    return this.slots.get(src)?.liveSdf ?? null;
  }

  /**
   * Read the GPU's exact trilinear live-skinned SDF distance (`meters`, `< 0` inside
   * outer garment/skin, `0` on surface, `> 0` outside) at every cloth point of `src`.
   */
  readLiveDistances(src: ClothSource): { distances: Float32Array; margin: number } | null {
    const slot = this.slots.get(src);
    if (!slot || !this.uploaded || !slot.liveSdf) return null;
    const { x, y, cols, rows } = slot.region;
    if (cols > this.liveReadTarget.width || rows > this.liveReadTarget.height) {
      this.liveReadTarget.setSize(Math.max(64, cols), Math.max(64, rows));
    }
    const r = this.renderer;
    const keepTarget = r.getRenderTarget();
    const keepAutoClear = r.autoClear;
    r.autoClear = false;
    try {
      this.liveClearanceMat.uniforms.uPos.value = this.pos[this.cur].texture;
      this.liveClearanceMat.uniforms.uLiveSdf.value = slot.liveSdf.finalTarget.texture;
      (this.liveClearanceMat.uniforms.uLiveMin.value as Vector3).copy(slot.liveSdf.gridMin);
      (this.liveClearanceMat.uniforms.uLiveInvStep.value as Vector3).copy(slot.liveSdf.gridInvStep);
      (this.liveClearanceMat.uniforms.uRegionOrigin.value as Vector2).set(x, y);
      this.quad.material = this.liveClearanceMat;
      this.liveReadTarget.scissor.set(0, 0, cols, rows);
      this.liveReadTarget.scissorTest = true;
      r.setRenderTarget(this.liveReadTarget);
      r.render(this.scene, this.camera);
      const raw = new Float32Array(cols * rows * 4);
      r.readRenderTargetPixels(this.liveReadTarget, 0, 0, cols, rows, raw);
      const distances = new Float32Array(cols * rows);
      for (let i = 0; i < cols * rows; i++) distances[i] = raw[i * 4];
      return { distances, margin: slot.liveSdf.margin };
    } finally {
      r.setRenderTarget(keepTarget);
      r.autoClear = keepAutoClear;
    }
  }

  /** The world pin targets the solver last set, in pin order (xyz each).
   * Same reason as `lastColliders`: a pin is EXACTLY at its uploaded target
   * after a substep, so drift measured against a newer pose is a lie. */
  lastPins(src: ClothSource): Float32Array | null {
    const slot = this.slots.get(src);
    if (!slot || !this.uploaded) return null;
    const out = new Float32Array(src.panel.pins.length * 3);
    for (let k = 0; k < src.panel.pins.length; k++) {
      const o = (slot.pinStart + k) * 4;
      out[k * 3] = this.pinTo[o];
      out[k * 3 + 1] = this.pinTo[o + 1];
      out[k * 3 + 2] = this.pinTo[o + 2];
    }
    return out;
  }

  /** Atlas placement of a registered garment (for its mesh's UVs). */
  regionOf(src: ClothSource): AtlasRegion | undefined {
    return this.slots.get(src)?.region;
  }

  register(src: ClothSource): AtlasRegion {
    const existing = this.slots.get(src);
    if (existing) return existing.region;
    if (src.colliders.length > MAX_GARMENT_COLLIDERS) {
      throw new Error(`clothSystem: a garment may test at most ${MAX_GARMENT_COLLIDERS} colliders, got ${src.colliders.length}`);
    }
    if ((src.sdfColliders?.bricks.length ?? 0) > MAX_GARMENT_SDF_BRICKS) {
      throw new Error(`clothSystem: a garment may test at most ${MAX_GARMENT_SDF_BRICKS} SDF bricks`);
    }
    if (this.slots.size >= GARMENT_TEX_W * GARMENT_TEX_H) throw new Error('clothSystem: garment slots are full');
    const region = this.packer.allocate(src.panel.cols, src.panel.rows);
    let liveSdf: LiveSkinnedSdfInstance | null = null;
    if (src.colliderMeshes && src.colliderMeshes.length > 0) {
      if (!this.liveSdfRenderer) {
        this.liveSdfRenderer = new LiveSkinnedSdfRenderer(this.renderer);
      }
      liveSdf = new LiveSkinnedSdfInstance(
        src.colliderMeshes,
        src.bones,
        src.boneInverses,
        src.liveClothMargin ?? 0.012,
        this.liveSdfRenderer.splatMat,
      );
    }
    // Measure mean grid spacing along both rows and mid-garment columns so
    // triangle-vs-vertex self-collision thickness covers the widest cell diagonal
    // without leaving pinholes between vertices.
    let rowEdgeSum = 0;
    let rowEdgeCnt = 0;
    const pRest = src.panel.rest;
    const midCol = Math.floor(src.panel.cols / 2);
    for (let r = 0; r + 1 < src.panel.rows; r++) {
      const a = (r * src.panel.cols + midCol) * 3;
      const b = ((r + 1) * src.panel.cols + midCol) * 3;
      rowEdgeSum += Math.hypot(pRest[b] - pRest[a], pRest[b + 1] - pRest[a + 1], pRest[b + 2] - pRest[a + 2]);
      rowEdgeCnt++;
    }
    let colEdgeSum = 0;
    let colEdgeCnt = 0;
    const midRow = Math.floor(src.panel.rows / 2);
    for (let c = 0; c + 1 < src.panel.cols; c++) {
      const a = (midRow * src.panel.cols + c) * 3;
      const b = (midRow * src.panel.cols + c + 1) * 3;
      colEdgeSum += Math.hypot(pRest[b] - pRest[a], pRest[b + 1] - pRest[a + 1], pRest[b + 2] - pRest[a + 2]);
      colEdgeCnt++;
    }
    const rowSpacing = rowEdgeCnt > 0 ? rowEdgeSum / rowEdgeCnt : 0.028;
    const colSpacing = colEdgeCnt > 0 ? (colEdgeSum / colEdgeCnt) * src.panel.slack : rowSpacing;
    const avgSpacing = Math.max(rowSpacing, colSpacing);

    this.slots.set(src, {
      src,
      region,
      garmentSlot: -1,
      pinStart: 0,
      colliderStart: 0,
      sdfStart: 0,
      sdfCount: 0,
      liveSdf,
      avgSpacing,
      selfCollideDist: 0.45 * avgSpacing,
      lastPin: null,
      needsInit: true,
    });
    this.dirty = true;
    return region;
  }

  unregister(src: ClothSource): void {
    const slot = this.slots.get(src);
    if (!slot) return;
    slot.liveSdf?.dispose();
    clearGarment(this.data, slot.region);
    this.packer.release(slot.region);
    this.slots.delete(src);
    this.dirty = true;
  }

  /** Rebuild the static per-texel data and the dynamic texture sizes after
   * a garment came or went. Rare (mount and unmount only). */
  private rebuild(): void {
    let pinStart = 0;
    let collStart = 0;
    let sdfStart = 0;
    let garmentSlot = 0;
    this.usedRows = 0;
    for (const slot of this.slots.values()) {
      slot.garmentSlot = garmentSlot++;
      slot.pinStart = pinStart;
      slot.colliderStart = collStart;
      slot.sdfStart = sdfStart;
      slot.sdfCount = slot.liveSdf ? 0 : (slot.src.sdfColliders?.bricks.length ?? 0);
      const panel = slot.src.panel;
      const pinSlots = new Int32Array(panel.rows * panel.cols).fill(-1);
      panel.pins.forEach((p, k) => (pinSlots[p.index] = pinStart + k));
      writeGarment(this.data, slot.region, panel, slot.garmentSlot, pinSlots);
      const restPosBuf = this.restPos.image.data as Float32Array;
      for (let r = 0; r < panel.rows; r++) {
        for (let c = 0; c < panel.cols; c++) {
          const i = (r * panel.cols + c) * 3;
          const t = ((slot.region.y + r) * ATLAS_SIZE + slot.region.x + c) * 4;
          restPosBuf[t] = panel.rest[i];
          restPosBuf[t + 1] = panel.rest[i + 1];
          restPosBuf[t + 2] = panel.rest[i + 2];
          restPosBuf[t + 3] = slot.avgSpacing;
        }
      }
      pinStart += panel.pins.length;
      collStart += slot.src.colliders.length;
      sdfStart += slot.sdfCount;
      this.usedRows = Math.max(this.usedRows, slot.region.y + slot.region.rows);
    }
    this.pinCount = pinStart;
    this.collCount = collStart;
    this.sdfBrickCount = sdfStart;
    const pinRows = Math.max(1, Math.ceil(pinStart / PIN_TEX_W));
    // slots moved: last frame's pins and colliders no longer line up
    this.freshFrom = true;
    this.pinTo = new Float32Array(PIN_TEX_W * pinRows * 4);
    this.pinFrom = new Float32Array(this.pinTo.length);
    if (this.pin.image.height !== pinRows) {
      this.pin.dispose();
      this.pin = dataTexture(PIN_TEX_W, pinRows);
      for (const m of [this.integrate, this.copyPrev, this.solve]) m.uniforms.uPin.value = this.pin;
    }
    const collRows = Math.max(1, Math.ceil(collStart / COLLIDERS_PER_ROW));
    this.collTo = new Float32Array(COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS * collRows * 4);
    this.collFrom = new Float32Array(this.collTo.length);
    if (this.coll.image.height !== collRows) {
      this.coll.dispose();
      this.coll = dataTexture(COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS, collRows);
      this.solve.uniforms.uColl.value = this.coll;
      this.contact.uniforms.uColl.value = this.coll;
    }

    // Pack static Tier-0 bone SDF bricks into the shared WebGL2 3D R16F texture
    // once per mount/outfit change (zero 3D voxel uploads during animation frames).
    const sdfRows = Math.max(1, Math.ceil(sdfStart / SDF_BRICKS_PER_ROW));
    this.sdfTo = new Float32Array(SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS * sdfRows * 4);
    this.sdfFrom = new Float32Array(this.sdfTo.length);
    if (this.sdfMeta.image.height !== sdfRows) {
      this.sdfMeta.dispose();
      this.sdfMeta = dataTexture(SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS, sdfRows);
      this.contact.uniforms.uSdfMeta.value = this.sdfMeta;
    }
    this.sdfTex.dispose();
    if (sdfStart > 0) {
      const R = SDF_BRICK_RES;
      const R2 = R * R;
      const atlasW = SDF_ATLAS_BRICKS_X * R;
      const atlasH = SDF_ATLAS_BRICKS_Y * R;
      const slabsZ = Math.max(1, Math.ceil(sdfStart / (SDF_ATLAS_BRICKS_X * SDF_ATLAS_BRICKS_Y)));
      const atlasD = slabsZ * R;
      this.sdfAtlasDim = [atlasW, atlasH, atlasD];
      const vox = new Uint16Array(atlasW * atlasH * atlasD);
      vox.fill(floatToHalfBits(1));
      const sliceStride = atlasW * atlasH;
      for (const slot of this.slots.values()) {
        const bricks = slot.src.sdfColliders?.bricks;
        if (!bricks) continue;
        for (let k = 0; k < bricks.length; k++) {
          const bSlot = slot.sdfStart + k;
          const bx = (bSlot % SDF_ATLAS_BRICKS_X) * R;
          const by = (Math.floor(bSlot / SDF_ATLAS_BRICKS_X) % SDF_ATLAS_BRICKS_Y) * R;
          const bz = Math.floor(bSlot / (SDF_ATLAS_BRICKS_X * SDF_ATLAS_BRICKS_Y)) * R;
          const srcHalf = bricks[k].half;
          for (let iz = 0; iz < R; iz++) {
            const zOff = (bz + iz) * sliceStride;
            const sZ = iz * R2;
            for (let iy = 0; iy < R; iy++) {
              const dstRow = zOff + (by + iy) * atlasW + bx;
              const srcRow = sZ + iy * R;
              vox.set(srcHalf.subarray(srcRow, srcRow + R), dstRow);
            }
          }
        }
      }
      this.sdfTex = sdfAtlasTexture(atlasW, atlasH, atlasD, vox);
    } else {
      this.sdfAtlasDim = [1, 1, 1];
      this.sdfTex = sdfAtlasTexture(1, 1, 1);
    }
    this.contact.uniforms.uSdf.value = this.sdfTex;

    for (const t of [this.rest, this.rest2, this.restPos, this.grid, this.meta]) t.needsUpdate = true;
    this.dirty = false;
  }

  /** Per-frame CPU work: pin targets, posed colliders, floors, and the
   * first-frame positions of new (or teleported) garments. */
  private upload(): void {
    const pinData = this.pinTo;
    const collData = this.collTo;
    const sdfData = this.sdfTo;
    const garmData = this.garment.image.data as Float32Array;
    const initData = this.init.image.data as Float32Array;
    const posed = new Float32Array(MAX_GARMENT_COLLIDERS * CLOTH_COLLIDER_STRIDE);
    const posedSdf = new Float32Array(MAX_GARMENT_SDF_BRICKS * SDF_BRICK_STRIDE);
    for (const slot of this.slots.values()) {
      const { src, region } = slot;
      const panel = src.panel;
      // pins
      panel.pins.forEach((p, k) => {
        const b = src.pinBone[k];
        skinM.multiplyMatrices(src.bones[b].matrixWorld, src.boneInverses[b]);
        tmp.set(panel.rest[p.index * 3], panel.rest[p.index * 3 + 1], panel.rest[p.index * 3 + 2]).applyMatrix4(skinM);
        const o = (slot.pinStart + k) * 4;
        pinData[o] = tmp.x;
        pinData[o + 1] = tmp.y;
        pinData[o + 2] = tmp.z;
        pinData[o + 3] = 1;
        if (k === 0) {
          // a pin that jumped more than 2 m since last frame = a teleport:
          // restart the garment from its rest cut instead of flinging it
          if (slot.lastPin && slot.lastPin.distanceTo(tmp) > 2) slot.needsInit = true;
          (slot.lastPin ??= new Vector3()).copy(tmp);
        }
      });
      // colliders
      poseClothColliders(src.colliders, src.bones, src.boneInverses, posed);
      for (let c = 0; c < src.colliders.length; c++) {
        // A.w carries the push weight (the pad of the A texel is free). Every
        // section is uploaded solid: the model and the cloak DO collide
        // (owner, 2026-11-23 — "of course the model and the cloak collide").
        // A cape stays off a striding leg because a contact is a velocity-
        // neutral correction (CONTACT passes), not because the leg is switched
        // off: an ignored section let the leg walk straight through the sheet.
        posed[c * CLOTH_COLLIDER_STRIDE + 3] = pushWeight(src.colliders[c].id);
        const ci = slot.colliderStart + c;
        const x = (ci % COLLIDERS_PER_ROW) * CLOTH_COLLIDER_TEXELS;
        const y = Math.floor(ci / COLLIDERS_PER_ROW);
        collData.set(
          posed.subarray(c * CLOTH_COLLIDER_STRIDE, (c + 1) * CLOTH_COLLIDER_STRIDE),
          (y * COLLIDERS_PER_ROW * CLOTH_COLLIDER_TEXELS + x) * 4,
        );
      }
      if (slot.sdfCount > 0 && src.sdfColliders) {
        poseSdfBricks(src.sdfColliders.bricks, src.bones, posedSdf, slot.sdfStart, this.sdfAtlasDim);
        for (let k = 0; k < slot.sdfCount; k++) {
          const bi = slot.sdfStart + k;
          const x = (bi % SDF_BRICKS_PER_ROW) * SDF_BRICK_TEXELS;
          const y = Math.floor(bi / SDF_BRICKS_PER_ROW);
          sdfData.set(
            posedSdf.subarray(k * SDF_BRICK_STRIDE, (k + 1) * SDF_BRICK_STRIDE),
            (y * SDF_BRICKS_PER_ROW * SDF_BRICK_TEXELS + x) * 4,
          );
        }
      }
      // garment row: live skinned mesh SDF (`w = -1`), static SDF bricks (`w > 0`), or Tier-1 crowd boxes (`w = 0`)
      const g = slot.garmentSlot * 4;
      if (slot.liveSdf) {
        garmData[g] = slot.liveSdf.margin;
        garmData[g + 1] = slot.selfCollideDist;
        garmData[g + 2] = src.floorY() + 0.005;
        garmData[g + 3] = -1;
      } else {
        garmData[g] = slot.colliderStart;
        garmData[g + 1] = src.colliders.length;
        garmData[g + 2] = src.floorY() + 0.005;
        garmData[g + 3] = slot.sdfCount > 0 ? slot.sdfStart * 64 + slot.sdfCount : 0;
      }
      // first frame (or teleport): every point at its rest cut on this pose
      if (slot.needsInit) {
        slot.liveSdf?.resetHistory();
        src.initMatrix(initM);
        for (let r = 0; r < panel.rows; r++) {
          for (let c = 0; c < panel.cols; c++) {
            const i = r * panel.cols + c;
            tmp.set(panel.rest[i * 3], panel.rest[i * 3 + 1], panel.rest[i * 3 + 2]).applyMatrix4(initM);
            const t = ((region.y + r) * ATLAS_SIZE + region.x + c) * 4;
            initData[t] = tmp.x;
            initData[t + 1] = tmp.y;
            initData[t + 2] = tmp.z;
            initData[t + 3] = 1;
          }
        }
        slot.needsInit = false;
        this.initPending = true;
        this.init.needsUpdate = true;
      }
    }
    this.garment.needsUpdate = true;
    this.uploaded = true;
  }

  /** Upload pins and colliders blended `alpha` of the way from last frame's
   * pose to this frame's. */
  private blendDynamic(alpha: number): void {
    const pin = this.pin.image.data as Float32Array;
    for (let i = 0; i < this.pinTo.length; i++) pin[i] = this.pinFrom[i] + (this.pinTo[i] - this.pinFrom[i]) * alpha;
    const coll = this.coll.image.data as Float32Array;
    for (let i = 0; i < this.collTo.length; i++) coll[i] = this.collFrom[i] + (this.collTo[i] - this.collFrom[i]) * alpha;
    if (this.sdfBrickCount > 0) {
      const sdfM = this.sdfMeta.image.data as Float32Array;
      for (let i = 0; i < this.sdfTo.length; i++) sdfM[i] = this.sdfFrom[i] + (this.sdfTo[i] - this.sdfFrom[i]) * alpha;
    }
    this.pin.needsUpdate = this.pinCount > 0;
    this.coll.needsUpdate = this.collCount > 0;
    this.sdfMeta.needsUpdate = this.sdfBrickCount > 0;
  }

  private pass(material: ShaderMaterial, out: WebGLRenderTarget): void {
    this.quad.material = material;
    out.scissor.set(0, 0, ATLAS_SIZE, this.usedRows);
    out.scissorTest = true;
    this.renderer.setRenderTarget(out);
    this.renderer.render(this.scene, this.camera);
  }

  /** Advance the cloth to now. Safe to call from every garment's
   * onBeforeRender: only the first call in a frame does work. */
  stepFrame(): void {
    if (this.stepping) return;
    const now = performance.now();
    // every garment drawn in one frame calls in within a millisecond or two
    if (this.lastStep >= 0 && now - this.lastStep < 1.5) return;
    const rawDt = this.lastStep < 0 ? CLOTH_SUBSTEP : (now - this.lastStep) / 1000;
    let dt = Math.min(MAX_FRAME_DT, rawDt);
    this.lastStep = now;
    if (this.slots.size === 0) return;
    // A FREEZE (a held frame, a hidden tab, a load stall) moves the figure
    // farther than any cloth can follow — the browser pane holds frames for
    // a second when out of view, and the cape stood out like a board. Such a
    // frame restarts every garment from its rest drape on the current pose,
    // the same rule as a teleport, then settles it for a short while.
    if (rawDt > MAX_FRAME_DT) {
      for (const slot of this.slots.values()) slot.needsInit = true;
      this.freshFrom = true;
      dt = 4 * CLOTH_SUBSTEP;
    }
    this.stepping = true;
    // Only an installed observer pays for the extra clock reads.
    const observed = clothStepObservers.size > 0;
    const stepStarted = observed ? performance.now() : 0;
    const r = this.renderer;
    const keepTarget = r.getRenderTarget();
    const keepAutoClear = r.autoClear;
    const keepXr = r.xr.enabled;
    const keepShadow = r.shadowMap.autoUpdate;
    r.autoClear = false;
    r.xr.enabled = false;
    r.shadowMap.autoUpdate = false;
    try {
      if (this.dirty) this.rebuild();
      this.upload();
      if (this.liveSdfRenderer) {
        for (const slot of this.slots.values()) {
          if (slot.liveSdf) this.liveSdfRenderer.update(slot.liveSdf);
        }
      }
      if (this.freshFrom) {
        this.pinFrom.set(this.pinTo);
        this.collFrom.set(this.collTo);
        this.sdfFrom.set(this.sdfTo);
        this.freshFrom = false;
      }
      // A slow frame is carried, not dropped (entity-forge fm-056): the
      // substeps cover the whole frame, each stretched up to MAX_SUBSTEP_DT.
      const steps = Math.max(1, Math.min(MAX_SUBSTEPS, Math.ceil(dt / CLOTH_SUBSTEP - 1e-6)));
      const h = Math.min(MAX_SUBSTEP_DT, dt / steps);
      this.applyWind(dt, h);
      const grab = clothGrab();
      if (grab && grab.radius > 0 && grab.strength > 0) {
        (this.integrate.uniforms.uGrabAnchor.value as Vector4).set(
          grab.anchor[0],
          grab.anchor[1],
          grab.anchor[2],
          grab.radius,
        );
        (this.integrate.uniforms.uGrabTarget.value as Vector4).set(
          grab.target[0],
          grab.target[1],
          grab.target[2],
          grab.strength,
        );
      } else {
        (this.integrate.uniforms.uGrabAnchor.value as Vector4).set(0, 0, 0, 0);
        (this.integrate.uniforms.uGrabTarget.value as Vector4).set(0, 0, 0, 0);
      }
      this.integrate.uniforms.uDt.value = h;
      // damping is per 1/120 s; a longer substep damps more
      this.integrate.uniforms.uDamping.value = Math.pow(DAMPING, h / CLOTH_SUBSTEP);
      for (let s = 0; s < steps; s++) {
        this.blendDynamic((s + 1) / steps);
        // time-corrected Verlet: the stored velocity was over the last
        // substep's length, so it scales to this one's
        this.integrate.uniforms.uDtRatio.value = h / this.lastH;
        this.lastH = h;
        const next = 1 - this.cur;
        this.setInputs(this.integrate);
        this.pass(this.integrate, this.pos[next]);
        this.setInputs(this.copyPrev);
        this.pass(this.copyPrev, this.prev[next]);
        this.cur = next;
        if (this.initPending) {
          // the init texture did its job on this substep's two passes
          (this.init.image.data as Float32Array).fill(0);
          this.init.needsUpdate = true;
          this.initPending = false;
        }
        const alpha = (s + 1) / steps;
        const invSteps = 1 / steps;
        let hasNonLive = false;
        let hasLive = false;
        for (const slot of this.slots.values()) {
          if (slot.liveSdf) hasLive = true;
          else hasNonLive = true;
        }

        const runSolveBatch = (iters: number): void => {
          for (let k = 0; k < iters; k++) {
            const out = 1 - this.cur;
            this.setInputs(this.solve);
            this.pass(this.solve, this.pos[out]);
            this.prev.reverse();
            this.cur = out;
          }
        };

        const runContactBatch = (startIter: number, count: number): void => {
          for (let i = 0; i < count; i++) {
            const c = startIter + i;
            const out = 1 - this.cur;
            this.setInputs(this.contact);
            if (hasNonLive || !hasLive) {
              this.contact.uniforms.uLiveActive.value = 0;
              this.pass(this.contact, this.pos[out]);
            }
            if (hasLive) {
              this.contact.uniforms.uLiveActive.value = 1;
              (this.contact.uniforms.uLivePhase.value as Vector3).set(alpha, invSteps, c);
              for (const slot of this.slots.values()) {
                if (!slot.liveSdf) continue;
                this.contact.uniforms.uLiveSdf.value = slot.liveSdf.finalTarget.texture;
                (this.contact.uniforms.uLiveMin.value as Vector3).copy(slot.liveSdf.gridMin);
                (this.contact.uniforms.uLiveStep.value as Vector3).copy(slot.liveSdf.gridStep);
                (this.contact.uniforms.uLiveInvStep.value as Vector3).copy(slot.liveSdf.gridInvStep);
                // Compute the character's live chest-backward unit vector (`-Z_chest`)
                // so free hanging back-cape rows always push BEHIND a sweeping arm/leg
                // instead of parting sideways/up/down and letting the limb impale the cape.
                slot.src.initMatrix(initM);
                const me = initM.elements;
                const rLen = Math.hypot(me[8], me[9], me[10]) || 1;
                (this.contact.uniforms.uChestRear.value as Vector3).set(-me[8] / rLen, -me[9] / rLen, -me[10] / rLen);
                this.quad.material = this.contact;
                this.pos[out].scissor.set(slot.region.x, slot.region.y, slot.region.cols, slot.region.rows);
                this.pos[out].scissorTest = true;
                r.setRenderTarget(this.pos[out]);
                r.render(this.scene, this.camera);
              }
            }
            this.contactPrev.uniforms.uContact.value = this.pos[out].texture;
            this.setInputs(this.contactPrev);
            this.pass(this.contactPrev, this.prev[out]);
            this.cur = out;
          }
        };

        // 42 -> SOLVE_ITERATIONS (2026-11-29). The live-SDF path arrived with 42
        // solve passes per substep and no recorded reason; each pass is a full
        // atlas fragment pass, so 42 x 8 substeps was most of the frame (451.7
        // draws per frame measured on the Wildkin cape at 8 substeps). It now
        // solves at the same count as the shell path, so both paths share one
        // documented iteration count. The contact passes (10 here, 12 on the
        // shell path) are unchanged.
        if (hasLive && !hasNonLive) {
          runSolveBatch(SOLVE_ITERATIONS);
          runContactBatch(0, 10);
        } else {
          runSolveBatch(SOLVE_ITERATIONS);
          runContactBatch(0, CONTACT_ITERATIONS);
        }
      }
      this.pinFrom.set(this.pinTo);
      this.collFrom.set(this.collTo);
      this.sdfFrom.set(this.sdfTo);
      if (observed) {
        let points = 0;
        let liveSdfGarments = 0;
        for (const slot of this.slots.values()) {
          points += slot.region.cols * slot.region.rows;
          if (slot.liveSdf) liveSdfGarments++;
        }
        const reading: ClothStepReading = {
          renderer: r,
          ms: performance.now() - stepStarted,
          substeps: steps,
          garments: this.slots.size,
          points,
          liveSdfGarments,
        };
        for (const observer of clothStepObservers) {
          try {
            observer(reading);
          } catch {
            /* Optional telemetry never changes a successful step or hides its error. */
          }
        }
      }
    } finally {
      r.setRenderTarget(keepTarget);
      r.autoClear = keepAutoClear;
      r.xr.enabled = keepXr;
      r.shadowMap.autoUpdate = keepShadow;
      this.stepping = false;
    }
  }

  /** The air this frame's substeps move through, as a world velocity. Yaw is
   * accumulated here so the direction sweeps; switching the air on restarts the
   * sweep from the configured bearing, which is what makes a fixed bearing
   * (turnDegPerSec 0) reproducible. */
  private applyWind(dt: number, h: number): void {
    const u = this.integrate.uniforms;
    const w = resolveEffectiveClothWind();
    const on = Boolean(w && w.speed > 0);
    if (!on || !w) {
      this.windYawDeg = w ? w.yawDeg : 0;
      this.windWasOn = false;
      u.uWind.value.set(0, 0, 0);
      u.uWindDrag.value = 0;
      return;
    }
    if (!this.windWasOn) this.windYawDeg = 0;
    this.windWasOn = true;
    this.windYawDeg += w.turnDegPerSec * dt;
    const yaw = ((w.yawDeg + this.windYawDeg) * Math.PI) / 180;
    const pitch = (w.pitchDeg * Math.PI) / 180;
    const flat = Math.cos(pitch);
    u.uWind.value.set(Math.sin(yaw) * flat, Math.sin(pitch), Math.cos(yaw) * flat).multiplyScalar(w.speed);
    // drag is a rate per second; keep k·h below 1 so a long substep cannot
    // overshoot the air and oscillate
    u.uWindDrag.value = Math.min(w.dragPerSec, 0.5 / Math.max(1e-6, h));
  }

  /** The air actually being solved this frame: the config that was set and the
   * world velocity it resolves to right now (debug / check readback). */
  currentWind(): { config: ClothWind; air: [number, number, number] } | null {
    const w = windConfig;
    if (!w || w.speed <= 0) return null;
    const v = this.integrate.uniforms.uWind.value as Vector3;
    return { config: { ...w }, air: [v.x, v.y, v.z] };
  }

  private setInputs(m: ShaderMaterial): void {
    m.uniforms.uPos.value = this.pos[this.cur].texture;
    m.uniforms.uPrev.value = this.prev[this.cur].texture;
  }

  /** Debug and test readback: one garment's live world positions
   * (rows * cols * 3 floats, row-major). Synchronous GPU read; never call it
   * on a hot path. */
  readPositions(src: ClothSource): Float32Array {
    const slot = this.slots.get(src);
    if (!slot) throw new Error('clothSystem: garment is not registered');
    const { x, y, cols, rows } = slot.region;
    const px = new Float32Array(cols * rows * 4);
    this.renderer.readRenderTargetPixels(this.pos[this.cur], x, y, cols, rows, px);
    const out = new Float32Array(cols * rows * 3);
    for (let i = 0; i < cols * rows; i++) out.set(px.subarray(i * 4, i * 4 + 3), i * 3);
    return out;
  }

  get garmentCount(): number {
    return this.slots.size;
  }

  dispose(): void {
    for (const slot of this.slots.values()) slot.liveSdf?.dispose();
    this.liveSdfRenderer?.dispose();
    this.liveReadTarget.dispose();
    for (const t of [...this.pos, ...this.prev]) t.dispose();
    for (const t of [this.rest, this.rest2, this.restPos, this.grid, this.meta, this.init, this.garment, this.pin, this.coll, this.sdfMeta, this.sdfTex]) t.dispose();
    for (const m of [this.integrate, this.copyPrev, this.solve, this.contact, this.contactPrev, this.liveClearanceMat]) m.dispose();
    this.quad.geometry.dispose();
  }
}

const systems = new WeakMap<WebGLRenderer, ClothSystem>();

/** The one cloth system of a renderer, made on first use. Throws on a
 * renderer that cannot run it (no fallback path exists). */
export function clothSystemFor(renderer: WebGLRenderer): ClothSystem {
  let sys = systems.get(renderer);
  if (sys) return sys;
  if (!(renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer) {
    throw new Error('clothSystem: GPU cloth runs on a WebGLRenderer only (sheet 71CWggvG q10)');
  }
  if (!renderer.capabilities.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')) {
    throw new Error('clothSystem: GPU cloth needs WebGL2 with EXT_color_buffer_float (float render targets)');
  }
  sys = new ClothSystem(renderer);
  systems.set(renderer, sys);
  return sys;
}
