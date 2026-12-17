/**
 * This file implements the WebGPU compute shader backend (and automatic CPU
 * fallback) for the Neural Deformable Optimizer (NeDO) cloth solver.
 *
 * Why it exists: Running the 113,574-parameter NeDO graph neural optimizer in the
 * browser requires computing physical cloth forces, summarizing per-vertex
 * gradient norms, encoding 9D motion features, propagating messages across the
 * cloth's 1-ring mesh graph, and taking adaptive optimizer steps multiple times
 * every frame. Putting all of those stages into atomic-free WGSL compute shaders
 * lets the entire multi-iteration step execute in one GPU command batch with
 * non-blocking double-buffered readback.
 *
 * Called by: `nedoClothGarment.ts`
 * Depends on: `nedoMath.ts` (weights, topology CSR, and CPU fallback reference)
 */

import {
  buildNedoClothTopology,
  createNedoCpuState,
  evaluateNedoGradientCpu,
  NEDO_INITIAL_SCALE,
  NEDO_MLP_HIDDEN,
  NEDO_OFFSETS,
  NEDO_WIDTH,
  stepNedoGnnCpu,
  type NedoCpuStepState,
  type NedoExternalForces,
  type NedoMaterialConfig,
  type NedoTopology,
  type NedoWeights,
} from './nedoMath';
import type { ClothPanel } from './garmentPanels';
import type { NedoLiveSdf } from './nedoLiveSdf';

// ============================================================================
// WebGPU Structural Types & Constants
// ============================================================================
// Declared locally so TypeScript strict checking passes cleanly without
// requiring `@webgpu/types` in `tsconfig.json`. Every numeric constant matches
// the W3C WebGPU GPUBufferUsage and GPUMapMode bitflags.
// ============================================================================

export const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
} as const;

export const GPU_MAP_READ = 0x0001;

export interface GpuBufferLike {
  readonly size: number;
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

export interface GpuShaderModuleLike {
  getCompilationInfo?(): Promise<{ messages: Array<{ type: string; message: string; lineNum: number }> }>;
}

export interface GpuComputePipelineLike {
  getBindGroupLayout(index: number): object;
}

interface GpuComputePassLike {
  setPipeline(pipeline: GpuComputePipelineLike): void;
  setBindGroup(index: number, bindGroup: object): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}

interface GpuCommandEncoderLike {
  beginComputePass(): GpuComputePassLike;
  copyBufferToBuffer(
    src: GpuBufferLike,
    srcOffset: number,
    dst: GpuBufferLike,
    dstOffset: number,
    size: number,
  ): void;
  finish(): object;
}

interface GpuQueueLike {
  writeBuffer(buffer: GpuBufferLike, bufferOffset: number, data: ArrayBufferView | ArrayBuffer): void;
  submit(commandBuffers: object[]): void;
  onSubmittedWorkDone?(): Promise<void>;
}

export interface GpuDeviceLike {
  readonly queue: GpuQueueLike;
  createBuffer(desc: { size: number; usage: number; mappedAtCreation?: boolean }): GpuBufferLike;
  createShaderModule(desc: { code: string }): GpuShaderModuleLike;
  createComputePipeline(desc: { layout: 'auto'; compute: { module: GpuShaderModuleLike; entryPoint: string } }): GpuComputePipelineLike;
  createBindGroup(desc: { layout: object; entries: Array<{ binding: number; resource: { buffer: GpuBufferLike } }> }): object;
  createCommandEncoder(): GpuCommandEncoderLike;
  pushErrorScope?(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope?(): Promise<{ message: string } | null>;
}

interface GpuAdapterInfoLike {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly description?: string;
}

interface GpuAdapterLike {
  readonly info?: GpuAdapterInfoLike;
  readonly features?: { has(feature: string): boolean };
  requestDevice(desc?: { requiredFeatures?: string[] }): Promise<GpuDeviceLike | null>;
}

interface NavigatorGpuLike {
  requestAdapter(opts?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GpuAdapterLike | null>;
}

export interface AcquiredNedoGpuDevice {
  readonly device: GpuDeviceLike;
  readonly adapterLabel: string;
  readonly supportsF16: boolean;
}

interface CachedNedoPipelines {
  pPrepare: GpuComputePipelineLike;
  pEnergyGrad: GpuComputePipelineLike;
  pGradRms: GpuComputePipelineLike;
  pNnEncode: GpuComputePipelineLike;
  pNnGraphMlp: GpuComputePipelineLike;
  pNnGlobalScale: GpuComputePipelineLike;
  pNnApplyUpdate: GpuComputePipelineLike;
  pFinish: GpuComputePipelineLike;
}

// Cache compiled WGSL compute pipelines per GPUDevice so solver switches & resets are instant.
const cachedPipelinesByDevice = new WeakMap<GpuDeviceLike, CachedNedoPipelines>();

// Cache the single shared WebGPU device across cloth rebuilds and solver toggles.
let cachedGpuDevicePromise: Promise<AcquiredNedoGpuDevice | null> | null = null;

/** Requests and caches a WebGPU device if the current browser exposes `navigator.gpu`. */
export function acquireNedoGpuDevice(): Promise<AcquiredNedoGpuDevice | null> {
  if (cachedGpuDevicePromise) return cachedGpuDevicePromise;
  cachedGpuDevicePromise = (async () => {
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { gpu?: NavigatorGpuLike }) : null;
    if (!nav?.gpu) return null;
    try {
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;

      // Probe optional FP16 shader support for half-precision NN weights while keeping
      // an automatic standard FP32 fallback if the driver refuses the feature request.
      let supportsF16 = Boolean(adapter.features?.has('shader-f16'));
      let device: GpuDeviceLike | null = null;
      if (supportsF16) {
        try {
          device = await adapter.requestDevice({ requiredFeatures: ['shader-f16'] });
        } catch {
          device = null;
        }
        if (!device) supportsF16 = false;
      }
      if (!device) {
        device = await adapter.requestDevice();
        supportsF16 = false;
      }
      if (!device) return null;

      const info = adapter.info;
      const parts = [info?.vendor, info?.architecture, info?.description].filter(Boolean);
      const adapterLabel = parts.length > 0 ? parts.join(' · ') : 'WebGPU Adapter';
      return { device, adapterLabel, supportsF16 };
    } catch {
      return null;
    }
  })();
  return cachedGpuDevicePromise;
}

// ============================================================================
// WGSL Compute Shaders
// ============================================================================
// Split cleanly into 7 small pipelines so every stage stays well under WebGPU's
// baseline limit of 8 storage buffers per shader stage, uses flat `array<f32>`
// indexing with zero vec3 alignment quirks, and requires zero float atomics.
// ============================================================================

const SIM_PARAMS_STRUCT = /* wgsl */ `
struct SimParams {
  vertexCount : u32,
  mu : f32,
  ka : f32,
  gravity : f32,

  dt : f32,
  damping : f32,
  friction : f32,
  frictionEps : f32,

  stiffScale : f32,
  windX : f32,
  windY : f32,
  windZ : f32,

  grabActive : u32,
  grabAnchorX : f32,
  grabAnchorY : f32,
  grabAnchorZ : f32,

  grabTargetX : f32,
  grabTargetY : f32,
  grabTargetZ : f32,
  grabRadius : f32,

  grabStiffness : f32,
  initLogScale : f32,
  offPinMask : u32,
  offGraphRow : u32,

  offGraphNb : u32,
  offVFacePtr : u32,
  offVFaceIdx : u32,
  offVFaceCorner : u32,

  offVHingePtr : u32,
  offVHingeIdx : u32,
  offVHingeCorner : u32,
  offFaces : u32,

  offHinges : u32,
  offMass : u32,
  offDmInv : u32,
  offFaceArea : u32,

  offHingeWeight : u32,
  offTether : u32,
  refVelX : f32,
  refVelY : f32,

  refVelZ : f32,
  airDrag : f32,
  localFrame : u32,
  // World-space ground clearance height for the character's current terrain elevation.
  floorY : f32,
};
`;

const LIVE_SDF_PARAMS_STRUCT = /* wgsl */ `
struct LiveSdfParams {
  gridMinX : f32,
  gridMinY : f32,
  gridMinZ : f32,
  enabled : u32,

  gridMaxX : f32,
  gridMaxY : f32,
  gridMaxZ : f32,
  margin : f32,

  invStepX : f32,
  invStepY : f32,
  invStepZ : f32,
  contactRadius : f32,

  nx : u32,
  ny : u32,
  nz : u32,
  stiffness : f32,

  anchorDispX : f32,
  anchorDispY : f32,
  anchorDispZ : f32,
  _pad : u32,
};
`;

const APPLY_BACKSTOP_WGSL = /* wgsl */ `
fn applyBackstopPos(pIn : vec3<f32>, bRef : vec4<f32>, bNrm : vec4<f32>) -> vec3<f32> {
  var p = pIn;
  if (dot(bNrm.xyz, bNrm.xyz) > 0.25) {
    let n = normalize(bNrm.xyz);
    let d = dot(p - bRef.xyz, n);
    if (d < bRef.w) {
      p += n * (bRef.w - d);
    }
  }
  if (bNrm.w > 0.0) {
    let v = p - bRef.xyz;
    let l = length(v);
    if (l > bNrm.w) {
      p = bRef.xyz + v * (bNrm.w / l);
    }
  }
  return p;
}
`;

const SAMPLE_LIVE_SDF_WGSL = /* wgsl */ `
fn sampleLiveSdf(p : vec3<f32>) -> vec4<f32> {
  if (L.enabled == 0u || L.nx < 2u || L.ny < 2u || L.nz < 2u) {
    return vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }
  let gMin = vec3<f32>(L.gridMinX, L.gridMinY, L.gridMinZ);
  let gInv = vec3<f32>(L.invStepX, L.invStepY, L.invStepZ);
  let gRaw = (p - gMin) * gInv;
  let maxF = vec3<f32>(f32(L.nx), f32(L.ny), f32(L.nz));
  if (
    gRaw.x < 1.5 || gRaw.y < 1.5 || gRaw.z < 1.5 ||
    gRaw.x > maxF.x - 1.5 || gRaw.y > maxF.y - 1.5 || gRaw.z > maxF.z - 1.5
  ) {
    return vec4<f32>(1.0, 0.0, 0.0, 0.0);
  }
  let g = clamp(gRaw - 0.5, vec3<f32>(0.0), maxF - 1.0001);
  let g0 = vec3<u32>(u32(g.x), u32(g.y), u32(g.z));
  let g1 = min(g0 + 1u, vec3<u32>(L.nx - 1u, L.ny - 1u, L.nz - 1u));
  let f = g - vec3<f32>(g0);
  let sz = L.nx * L.ny;
  let s000 = liveSdf[g0.x + L.nx * g0.y + sz * g0.z];
  let s100 = liveSdf[g1.x + L.nx * g0.y + sz * g0.z];
  let s010 = liveSdf[g0.x + L.nx * g1.y + sz * g0.z];
  let s110 = liveSdf[g1.x + L.nx * g1.y + sz * g0.z];
  let s001 = liveSdf[g0.x + L.nx * g0.y + sz * g1.z];
  let s101 = liveSdf[g1.x + L.nx * g0.y + sz * g1.z];
  let s011 = liveSdf[g0.x + L.nx * g1.y + sz * g1.z];
  let s111 = liveSdf[g1.x + L.nx * g1.y + sz * g1.z];
  let s00 = mix(s000, s100, f.x);
  let s10 = mix(s010, s110, f.x);
  let s01 = mix(s001, s101, f.x);
  let s11 = mix(s011, s111, f.x);
  return mix(mix(s00, s10, f.y), mix(s01, s11, f.y), f.z);
}

fn sampleLiveSdfNormal(p : vec3<f32>) -> vec3<f32> {
  let e = 0.006;
  let nx = sampleLiveSdf(p + vec3<f32>(e, 0.0, 0.0)).x - sampleLiveSdf(p - vec3<f32>(e, 0.0, 0.0)).x;
  let ny = sampleLiveSdf(p + vec3<f32>(0.0, e, 0.0)).x - sampleLiveSdf(p - vec3<f32>(0.0, e, 0.0)).x;
  let nz = sampleLiveSdf(p + vec3<f32>(0.0, 0.0, e)).x - sampleLiveSdf(p - vec3<f32>(0.0, 0.0, e)).x;
  let raw = vec3<f32>(nx, ny, nz);
  let l = length(raw);
  return select(vec3<f32>(0.0, 1.0, 0.0), raw / l, l > 1e-6);
}
`;

const PREPARE_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> pinTargets : array<f32>;
@group(0) @binding(3) var<storage, read_write> positions : array<f32>;
@group(0) @binding(4) var<storage, read_write> velocity : array<f32>;
@group(0) @binding(5) var<storage, read_write> inertial : array<f32>;
@group(0) @binding(6) var<storage, read_write> candidate : array<f32>;
@group(0) @binding(7) var<storage, read> backstop : array<vec4<f32>>;
${APPLY_BACKSTOP_WGSL}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;
  let pinned = topoU[P.offPinMask + v];
  if (pinned != 0u) {
    let tx = pinTargets[o];
    let ty = pinTargets[o + 1u];
    let tz = pinTargets[o + 2u];
    positions[o] = tx;
    positions[o + 1u] = ty;
    positions[o + 2u] = tz;
    inertial[o] = tx;
    inertial[o + 1u] = ty;
    inertial[o + 2u] = tz;
    candidate[o] = tx;
    candidate[o + 1u] = ty;
    candidate[o + 2u] = tz;
    velocity[o] = 0.0;
    velocity[o + 1u] = 0.0;
    velocity[o + 2u] = 0.0;
    return;
  }
  let refV = select(vec3<f32>(P.refVelX, P.refVelY, P.refVelZ), vec3<f32>(0.0), P.localFrame != 0u);
  let vCur = vec3<f32>(velocity[o], velocity[o + 1u], velocity[o + 2u]);
  let vDamped = refV + (vCur - refV) * P.damping;
  var ix = positions[o] + P.dt * vDamped.x;
  var iy = positions[o + 1u] + P.dt * vDamped.y;
  var iz = positions[o + 2u] + P.dt * vDamped.z;
  if (P.grabActive != 0u) {
    let inertPos = vec3<f32>(ix, iy, iz);
    let anchor = vec3<f32>(P.grabAnchorX, P.grabAnchorY, P.grabAnchorZ);
    let grabGoal = vec3<f32>(P.grabTargetX, P.grabTargetY, P.grabTargetZ);
    let ab = grabGoal - anchor;
    let abLenSq = dot(ab, ab);
    var tSeg = 0.0;
    if (abLenSq > 1e-6) {
      tSeg = clamp(dot(inertPos - anchor, ab) / abLenSq, 0.0, 1.0);
    }
    let corridorPt = anchor + ab * tSeg;
    let gd = length(inertPos - corridorPt);
    if (gd < P.grabRadius) {
      let u = 1.0 - gd / max(1e-4, P.grabRadius);
      let fall = u * u * (3.0 - 2.0 * u);
      let rem = max(0.0, 1.0 - tSeg);
      let stepPull = clamp(ab * (0.14 * fall * rem), vec3<f32>(-0.018), vec3<f32>(0.018));
      ix = positions[o] + (ix - positions[o]) * (1.0 - 0.55 * fall) + stepPull.x;
      iy = positions[o + 1u] + (iy - positions[o + 1u]) * (1.0 - 0.55 * fall) + stepPull.y;
      iz = positions[o + 2u] + (iz - positions[o + 2u]) * (1.0 - 0.55 * fall) + stepPull.z;
    }
  }
  let tether = f32(topoU[P.offTether + v]) / 65535.0;
  if (tether > 0.0) {
    let targetP = vec3<f32>(pinTargets[o], pinTargets[o + 1u], pinTargets[o + 2u]);
    let maxDist = mix(0.14, 0.014, tether);
    // Prevent huge (x - prevX)/dt wind-drag spikes when fast legs outpace async GPU readback.
    let prevPos = vec3<f32>(positions[o], positions[o + 1u], positions[o + 2u]);
    let prevVec = prevPos - targetP;
    let prevLen = length(prevVec);
    let prevMax = maxDist * 1.25;
    if (prevLen > prevMax) {
      let clampedPrev = targetP + prevVec * (prevMax / prevLen);
      positions[o] = clampedPrev.x;
      positions[o + 1u] = clampedPrev.y;
      positions[o + 2u] = clampedPrev.z;
    }
    var ip = vec3<f32>(ix, iy, iz);
    ip = mix(ip, targetP, tether * 0.12);
    let dVec = ip - targetP;
    let dLen = length(dVec);
    if (dLen > maxDist) {
      ip = targetP + dVec * (maxDist / dLen);
    }
    ix = ip.x; iy = ip.y; iz = ip.z;
  }
  let bRef = backstop[v * 2u];
  let bNrm = backstop[v * 2u + 1u];
  if (bNrm.w > 0.0 || dot(bNrm.xyz, bNrm.xyz) > 0.25) {
    if (bNrm.w > 0.0) {
      let prevPosB = vec3<f32>(positions[o], positions[o + 1u], positions[o + 2u]);
      let prevVecB = prevPosB - bRef.xyz;
      let prevLenB = length(prevVecB);
      let prevMaxB = bNrm.w * 1.25;
      if (prevLenB > prevMaxB) {
        let clampedPrevB = bRef.xyz + prevVecB * (prevMaxB / prevLenB);
        positions[o] = clampedPrevB.x;
        positions[o + 1u] = clampedPrevB.y;
        positions[o + 2u] = clampedPrevB.z;
      }
    }
    let ipB = applyBackstopPos(vec3<f32>(ix, iy, iz), bRef, bNrm);
    ix = ipB.x; iy = ipB.y; iz = ipB.z;
  }
  inertial[o] = ix;
  inertial[o + 1u] = iy;
  inertial[o + 2u] = iz;
  // Warm-start candidate with the free-fall gravity drop (-dt^2 * g) on iteration 0 so
  // cloth feels genuine downward weight immediately without double-counting gravity in
  // the Incremental Potential gradient (inertial stays unmodified).
  // Clamp warm-start gravity drop to the character's current terrain clearance height.
  let candY = max(P.floorY, iy - P.dt * P.dt * P.gravity);
  candidate[o] = ix;
  candidate[o + 1u] = candY;
  candidate[o + 2u] = iz;
}
`;

const ENERGY_GRAD_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
${LIVE_SDF_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> topoF : array<f32>;
@group(0) @binding(3) var<storage, read> candidate : array<f32>;
@group(0) @binding(4) var<storage, read> inertial : array<f32>;
@group(0) @binding(5) var<storage, read> positions : array<f32>;
@group(0) @binding(6) var<storage, read> bodyContact : array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> gradOut : array<f32>;
@group(0) @binding(8) var<storage, read> liveSdf : array<vec4<f32>>;
@group(0) @binding(9) var<uniform> L : LiveSdfParams;

${SAMPLE_LIVE_SDF_WGSL}

fn applyContactFrictionGrad(
  x : vec3<f32>,
  prevX : vec3<f32>,
  n : vec3<f32>,
  pen : f32,
  contactR : f32,
  stiffness : f32,
  surfDisp : vec3<f32>,
) -> vec3<f32> {
  if (pen <= 0.0 || contactR <= 1e-7) {
    return vec3<f32>(0.0);
  }
  let load = stiffness * (pen / contactR) * pen;
  var g = -load * n;
  let rel = x - prevX - surfDisp;
  let tang = rel - dot(rel, n) * n;
  let tDist = length(tang);
  let fLoad = P.friction * load;
  if (tDist > 1e-10 && fLoad > 0.0 && P.frictionEps > 1e-10) {
    let ratio = min(tDist / P.frictionEps, 1.0);
    let deriv = select(fLoad, fLoad * ratio * (2.0 - ratio), tDist < P.frictionEps);
    var fg = deriv * (tang / tDist);
    fg -= dot(fg, n) * n;
    g += fg;
  }
  return g;
}

fn loadV(buf : ptr<storage, array<f32>, read>, idx : u32) -> vec3<f32> {
  let o = idx * 3u;
  return vec3<f32>((*buf)[o], (*buf)[o + 1u], (*buf)[o + 2u]);
}

fn loadCandidate(idx : u32) -> vec3<f32> {
  let o = idx * 3u;
  return vec3<f32>(candidate[o], candidate[o + 1u], candidate[o + 2u]);
}

fn normalDeriv(n : vec3<f32>, l : f32, g : vec3<f32>) -> vec3<f32> {
  return (g - n * dot(n, g)) / l;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;

  if (topoU[P.offPinMask + v] != 0u) {
    gradOut[o] = 0.0;
    gradOut[o + 1u] = 0.0;
    gradOut[o + 2u] = 0.0;
    return;
  }

  let x = loadCandidate(v);
  let inert = vec3<f32>(inertial[o], inertial[o + 1u], inertial[o + 2u]);
  let prevX = vec3<f32>(positions[o], positions[o + 1u], positions[o + 2u]);
  let mass = topoF[P.offMass + v];
  let invDt2 = 1.0 / (P.dt * P.dt);

  // 1. Inertia + Gravity
  var grad = mass * (x - inert) * invDt2 + vec3<f32>(0.0, P.gravity * mass, 0.0);

  // 2. Aerodynamic air drag / wind force (add refVel when simulating in local co-moving coords)
  let baseRefV = select(vec3<f32>(0.0), vec3<f32>(P.refVelX, P.refVelY, P.refVelZ), P.localFrame != 0u);
  let velEst = clamp(baseRefV + (x - prevX) / P.dt, vec3<f32>(-16.0), vec3<f32>(16.0));
  let dragK = mass * P.airDrag;
  grad -= dragK * (vec3<f32>(P.windX, P.windY, P.windZ) - velEst);

  // 3. Interactive Doll Poser 3D cloak-tug spring force (tracks [anchor -> target] corridor)
  if (P.grabActive != 0u) {
    let anchor = vec3<f32>(P.grabAnchorX, P.grabAnchorY, P.grabAnchorZ);
    let grabGoal = vec3<f32>(P.grabTargetX, P.grabTargetY, P.grabTargetZ);
    let ab = grabGoal - anchor;
    let abLenSq = dot(ab, ab);
    var tSeg = 0.0;
    if (abLenSq > 1e-6) {
      tSeg = clamp(dot(x - anchor, ab) / abLenSq, 0.0, 1.0);
    }
    let corridorPt = anchor + ab * tSeg;
    let gd = length(x - corridorPt);
    if (gd < P.grabRadius) {
      let u = 1.0 - gd / max(1e-4, P.grabRadius);
      let rem = max(0.0, 1.0 - tSeg);
      let fall = u * u * (3.0 - 2.0 * u) * mass * P.grabStiffness * rem;
      grad -= fall * ab;
    }
  }

  // 4. Quadratic body barrier contact + C1 Coulomb friction (direct WebGPU live SDF when active, else CPU bodyContact)
  if (L.enabled != 0u) {
    let sdfSample = sampleLiveSdf(x);
    let gap = sdfSample.x - L.margin;
    let pen = max(L.contactRadius - gap, 0.0);
    if (pen > 0.0 && L.contactRadius > 1e-7) {
      let n = sampleLiveSdfNormal(x);
      let relDisp = select(
        sdfSample.yzw,
        (sdfSample.yzw - vec3<f32>(L.anchorDispX, L.anchorDispY, L.anchorDispZ)) * 0.25,
        P.localFrame != 0u,
      );
      grad += applyContactFrictionGrad(x, prevX, n, pen, L.contactRadius, L.stiffness, relDisp);
    }
  } else {
    let bPR = bodyContact[v * 3u];
    let bNV = bodyContact[v * 3u + 1u];
    let bDS = bodyContact[v * 3u + 2u];
    if (bNV.w > 0.5) {
      let n = bNV.xyz;
      let gap = dot(x - bPR.xyz, n);
      let pen = max(bPR.w - gap, 0.0);
      grad += applyContactFrictionGrad(x, prevX, n, pen, bPR.w, bDS.w, bDS.xyz);
    }
  }

  // 5. Incident triangle stretching elasticity (atomic-free loop over vertex-incident faces)
  let mu = P.mu * P.stiffScale;
  let ka = P.ka * P.stiffScale;
  let bulk = ka + mu;
  let slope = (bulk * (1e-10 - 1.0) - mu) / 2e-10;
  let vfStart = topoU[P.offVFacePtr + v];
  let vfEnd = topoU[P.offVFacePtr + v + 1u];
  for (var e = vfStart; e < vfEnd; e = e + 1u) {
    let fIdx = topoU[P.offVFaceIdx + e];
    let corner = topoU[P.offVFaceCorner + e];
    let fBase = P.offFaces + fIdx * 3u;
    let vi = topoU[fBase];
    let vj = topoU[fBase + 1u];
    let vk = topoU[fBase + 2u];
    let pi = loadCandidate(vi);
    let pj = loadCandidate(vj);
    let pk = loadCandidate(vk);
    let ea = pj - pi;
    let eb = pk - pi;

    let dOff = P.offDmInv + fIdx * 4u;
    let dm00 = topoF[dOff];
    let dm10 = topoF[dOff + 1u];
    let dm01 = topoF[dOff + 2u];
    let dm11 = topoF[dOff + 3u];
    let area = topoF[P.offFaceArea + fIdx];

    let f0 = ea * dm00 + eb * dm10;
    let f1 = ea * dm01 + eb * dm11;
    let cr = cross(f0, f1);
    let det = dot(cr, cr);
    let ratio = sqrt(max(det, 1e-20));
    let deriv = select((bulk * (ratio - 1.0) - mu) / (2.0 * ratio), slope, det < 1e-20);
    let p0 = area * (mu * f0 + 2.0 * deriv * cross(f1, cr));
    let p1 = area * (mu * f1 + 2.0 * deriv * cross(cr, f0));
    let g1 = p0 * dm00 + p1 * dm01;
    let g2 = p0 * dm10 + p1 * dm11;
    if (corner == 0u) {
      grad -= g1 + g2;
    } else if (corner == 1u) {
      grad += g1;
    } else {
      grad += g2;
    }
  }

  // 6. Incident dihedral hinge bending elasticity (atomic-free loop)
  let vhStart = topoU[P.offVHingePtr + v];
  let vhEnd = topoU[P.offVHingePtr + v + 1u];
  for (var e = vhStart; e < vhEnd; e = e + 1u) {
    let hIdx = topoU[P.offVHingeIdx + e];
    let corner = topoU[P.offVHingeCorner + e];
    let hw = topoF[P.offHingeWeight + hIdx] * P.stiffScale;
    if (hw == 0.0) { continue; }
    let hBase = P.offHinges + hIdx * 4u;
    let x0 = loadCandidate(topoU[hBase]);
    let x1 = loadCandidate(topoU[hBase + 1u]);
    let x2 = loadCandidate(topoU[hBase + 2u]);
    let x3 = loadCandidate(topoU[hBase + 3u]);
    let a = x2 - x0;
    let b = x3 - x0;
    let c = x3 - x1;
    let d = x2 - x1;
    let edge = x3 - x2;
    let f1 = cross(a, b);
    let f2 = cross(c, d);
    let al = length(f1);
    let bl = length(f2);
    let el = length(edge);
    if (al < 1e-6 || bl < 1e-6 || el < 1e-6) { continue; }
    let n1 = f1 / al;
    let n2 = f2 / bl;
    let tang = edge / el;
    let cr = cross(n1, n2);
    let cosine = dot(n1, n2);
    let sine = dot(tang, cr);
    let angle = atan2(sine, cosine);
    let denom = max(1e-12, cosine * cosine + sine * sine);
    let scale = (hw * angle) / denom;
    let dc = -sine * scale;
    let ds = cosine * scale;

    let g1 = normalDeriv(n1, al, dc * n2 + ds * cross(n2, tang));
    let g2 = normalDeriv(n2, bl, dc * n1 + ds * cross(tang, n1));
    let ge = normalDeriv(tang, el, ds * cr);
    let ga = cross(b, g1);
    let gb = cross(g1, a);
    let gc = cross(d, g2);
    let gd = cross(g2, c);
    if (corner == 0u) {
      grad += -ga - gb;
    } else if (corner == 1u) {
      grad += -gc - gd;
    } else if (corner == 2u) {
      grad += ga + gd - ge;
    } else {
      grad += gb + gc + ge;
    }
  }

  gradOut[o] = grad.x;
  gradOut[o + 1u] = grad.y;
  gradOut[o + 2u] = grad.z;
}
`;

const GRAD_RMS_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> grad : array<f32>;
@group(0) @binding(3) var<storage, read_write> reduceBuf : array<f32>;

var<workgroup> wgPeak : array<f32, 256>;
var<workgroup> wgSum : array<f32, 256>;
var<workgroup> wgCnt : array<u32, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) lid : u32) {
  var localPeak = 0.0;
  var localCnt = 0u;
  for (var v = lid; v < P.vertexCount; v = v + 256u) {
    if (topoU[P.offPinMask + v] == 0u) {
      let o = v * 3u;
      localPeak = max(localPeak, max(abs(grad[o]), max(abs(grad[o + 1u]), abs(grad[o + 2u]))));
      localCnt += 3u;
    }
  }
  wgPeak[lid] = localPeak;
  wgCnt[lid] = localCnt;
  workgroupBarrier();

  for (var stride = 128u; stride > 0u; stride = stride >> 1u) {
    if (lid < stride) {
      wgPeak[lid] = max(wgPeak[lid], wgPeak[lid + stride]);
      wgCnt[lid] += wgCnt[lid + stride];
    }
    workgroupBarrier();
  }

  let peak = wgPeak[0];
  let safePeak = select(1.0, peak, peak > 0.0);
  var localSq = 0.0;
  for (var v = lid; v < P.vertexCount; v = v + 256u) {
    if (topoU[P.offPinMask + v] == 0u) {
      let o = v * 3u;
      let gx = grad[o] / safePeak;
      let gy = grad[o + 1u] / safePeak;
      let gz = grad[o + 2u] / safePeak;
      localSq += gx * gx + gy * gy + gz * gz;
    }
  }
  wgSum[lid] = localSq;
  workgroupBarrier();

  for (var stride = 128u; stride > 0u; stride = stride >> 1u) {
    if (lid < stride) {
      wgSum[lid] += wgSum[lid + stride];
    }
    workgroupBarrier();
  }

  if (lid == 0u) {
    let freeDims = max(1.0, f32(wgCnt[0]));
    let rms = peak * sqrt(max(1e-30, wgSum[0] / freeDims));
    reduceBuf[0] = max(1e-12, rms);
  }
}
`;

const NN_ENCODE_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> weights : array<f32>;
@group(0) @binding(3) var<storage, read> grad : array<f32>;
@group(0) @binding(4) var<storage, read> historyBuf : array<f32>;
@group(0) @binding(5) var<storage, read> reduceBuf : array<f32>;
@group(0) @binding(6) var<storage, read_write> hiddenA : array<f32>;
@group(0) @binding(7) var<storage, read_write> normHidden : array<f32>;

fn silu(x : f32) -> f32 {
  return x / (1.0 + exp(-clamp(x, -60.0, 60.0)));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }

  let o3 = v * 3u;
  let histOffset = P.vertexCount * 3u;
  let masked = topoU[P.offPinMask + v] != 0u;
  let invRms = 1.0 / max(1e-12, reduceBuf[0]);
  let s0 = max(1e-12, exp(reduceBuf[1]));
  let s1 = max(1e-12, exp(reduceBuf[2]));
  let s2 = max(1e-12, exp(reduceBuf[3]));

  var f : array<f32, 9>;
  if (masked) {
    for (var i = 0u; i < 9u; i = i + 1u) { f[i] = 0.0; }
  } else {
    f[0] = 10.0 * tanh((grad[o3] * invRms) * 0.1);
    f[1] = 10.0 * tanh((grad[o3 + 1u] * invRms) * 0.1);
    f[2] = 10.0 * tanh((grad[o3 + 2u] * invRms) * 0.1);
    f[3] = 10.0 * tanh((historyBuf[o3] * invRms) * 0.1);
    f[4] = 10.0 * tanh((historyBuf[o3 + 1u] * invRms) * 0.1);
    f[5] = 10.0 * tanh((historyBuf[o3 + 2u] * invRms) * 0.1);
    f[6] = 10.0 * tanh((historyBuf[histOffset + o3] / s0) * 0.1);
    f[7] = 10.0 * tanh((historyBuf[histOffset + o3 + 1u] / s1) * 0.1);
    f[8] = 10.0 * tanh((historyBuf[histOffset + o3 + 2u] / s2) * 0.1);
  }

  let w0 = ${NEDO_OFFSETS.inputEncW0}u;
  let b0 = ${NEDO_OFFSETS.inputEncB0}u;
  let w2 = ${NEDO_OFFSETS.inputEncW2}u;
  let b2 = ${NEDO_OFFSETS.inputEncB2}u;
  let nw = ${NEDO_OFFSETS.norm1W}u;
  let nb = ${NEDO_OFFSETS.norm1B}u;

  var h0 : array<f32, 96>;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = weights[b0 + o];
    let row = w0 + o * 9u;
    for (var i = 0u; i < 9u; i = i + 1u) { s += weights[row + i] * f[i]; }
    h0[o] = silu(s);
  }

  let vBase = v * 96u;
  var mean = 0.0;
  var h1 : array<f32, 96>;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = weights[b2 + o];
    let row = w2 + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += weights[row + i] * h0[i]; }
    h1[o] = s;
    hiddenA[vBase + o] = s;
    mean += s;
  }
  mean /= 96.0;

  var vari = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let d = h1[o] - mean;
    vari += d * d;
  }
  let invStd = inverseSqrt(vari / 96.0 + 1e-5);
  for (var o = 0u; o < 96u; o = o + 1u) {
    normHidden[vBase + o] = (h1[o] - mean) * invStd * weights[nw + o] + weights[nb + o];
  }
}
`;

const NN_GRAPH_MLP_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> weights : array<f32>;
@group(0) @binding(3) var<storage, read> normHidden : array<f32>;
@group(0) @binding(4) var<storage, read_write> hiddenA : array<f32>;
@group(0) @binding(5) var<storage, read_write> hiddenB : array<f32>;
@group(0) @binding(6) var<storage, read_write> dirBuf : array<f32>;

fn silu(x : f32) -> f32 {
  return x / (1.0 + exp(-clamp(x, -60.0, 60.0)));
}

fn gelu(x : f32) -> f32 {
  return 0.5 * x * (1.0 + tanh(0.7978845608 * (x + 0.044715 * x * x * x)));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }

  // Reuse two compact 96-float buffers (scratch and x) per thread to avoid register spills.
  var scratch : array<f32, 96>;
  var x : array<f32, 96>;

  // 1. CSR 1-ring neighbor mean aggregation into scratch
  let rStart = topoU[P.offGraphRow + v];
  let rEnd = topoU[P.offGraphRow + v + 1u];
  let invDeg = 1.0 / max(1.0, f32(rEnd - rStart));
  for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] = 0.0; }
  for (var e = rStart; e < rEnd; e = e + 1u) {
    let nbBase = topoU[P.offGraphNb + e] * 96u;
    for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] += normHidden[nbBase + d]; }
  }
  for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] *= invDeg; }

  // 2. Projection + residual into x
  let vBase = v * 96u;
  let projW = ${NEDO_OFFSETS.projW}u;
  let projB = ${NEDO_OFFSETS.projB}u;
  var mean = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = weights[projB + o];
    let row = projW + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += weights[row + i] * scratch[i]; }
    let xv = hiddenA[vBase + o] + s;
    x[o] = xv;
    mean += xv;
  }
  mean /= 96.0;

  // 3. norm2 (into scratch) + fused streaming MLP (96 -> 384 -> 96 without h384 stack array)
  var vari = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let d = x[o] - mean;
    vari += d * d;
  }
  let invStd2 = inverseSqrt(vari / 96.0 + 1e-5);
  let n2W = ${NEDO_OFFSETS.norm2W}u;
  let n2B = ${NEDO_OFFSETS.norm2B}u;
  let mlpW2 = ${NEDO_OFFSETS.mlpW2}u;
  let mlpB2 = ${NEDO_OFFSETS.mlpB2}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    scratch[o] = (x[o] - mean) * invStd2 * weights[n2W + o] + weights[n2B + o];
    x[o] += weights[mlpB2 + o];
  }

  let mlpW0 = ${NEDO_OFFSETS.mlpW0}u;
  let mlpB0 = ${NEDO_OFFSETS.mlpB0}u;
  for (var m = 0u; m < 384u; m = m + 1u) {
    var s = weights[mlpB0 + m];
    let row = mlpW0 + m * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += weights[row + i] * scratch[i]; }
    let act = gelu(s);
    for (var o = 0u; o < 96u; o = o + 1u) {
      x[o] += weights[mlpW2 + o * 384u + m] * act;
    }
  }

  mean = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    hiddenA[vBase + o] = x[o];
    mean += x[o];
  }
  mean /= 96.0;

  // 4. output_norm -> scratch and hiddenB
  vari = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let d = x[o] - mean;
    vari += d * d;
  }
  let invStdOut = inverseSqrt(vari / 96.0 + 1e-5);
  let onW = ${NEDO_OFFSETS.outNormW}u;
  let onB = ${NEDO_OFFSETS.outNormB}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let hv = (x[o] - mean) * invStdOut * weights[onW + o] + weights[onB + o];
    scratch[o] = hv;
    hiddenB[vBase + o] = hv;
  }

  // 5. direction_head (96 -> 96 -> 3) reusing x as hidden activations
  let dW0 = ${NEDO_OFFSETS.dirW0}u;
  let dB0 = ${NEDO_OFFSETS.dirB0}u;
  let dW2 = ${NEDO_OFFSETS.dirW2}u;
  let dB2 = ${NEDO_OFFSETS.dirB2}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = weights[dB0 + o];
    let row = dW0 + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += weights[row + i] * scratch[i]; }
    x[o] = silu(s);
  }
  let o3 = v * 3u;
  for (var k = 0u; k < 3u; k = k + 1u) {
    var s = weights[dB2 + k];
    let row = dW2 + k * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += weights[row + i] * x[i]; }
    dirBuf[o3 + k] = tanh(s);
  }
}
`;

const NN_GLOBAL_SCALE_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> weights : array<f32>;
@group(0) @binding(2) var<storage, read> hiddenB : array<f32>;
@group(0) @binding(3) var<storage, read_write> reduceBuf : array<f32>;

var<workgroup> wgMean : array<f32, 96>;
var<workgroup> wgS0 : array<f32, 96>;

fn silu(x : f32) -> f32 {
  return x / (1.0 + exp(-clamp(x, -60.0, 60.0)));
}

@compute @workgroup_size(96)
fn main(@builtin(local_invocation_index) d : u32) {
  var acc = 0.0;
  for (var v = 0u; v < P.vertexCount; v = v + 1u) {
    acc += hiddenB[v * 96u + d];
  }
  wgMean[d] = acc / max(1.0, f32(P.vertexCount));
  workgroupBarrier();

  let sW0 = ${NEDO_OFFSETS.scaleW0}u;
  let sB0 = ${NEDO_OFFSETS.scaleB0}u;
  var s0 = weights[sB0 + d];
  let row0 = sW0 + d * 96u;
  for (var i = 0u; i < 96u; i = i + 1u) {
    s0 += weights[row0 + i] * wgMean[i];
  }
  wgS0[d] = silu(s0);
  workgroupBarrier();

  if (d < 3u) {
    let sW2 = ${NEDO_OFFSETS.scaleW2}u;
    let sB2 = ${NEDO_OFFSETS.scaleB2}u;
    var s2 = weights[sB2 + d];
    let row2 = sW2 + d * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      s2 += weights[row2 + i] * wgS0[i];
    }
    let ctrl = 2.0 * tanh(s2 * 0.5) - 1.0;
    reduceBuf[1u + d] = clamp(reduceBuf[1u + d] + ctrl, -18.0, -2.2);
  }
}
`;

const NN_APPLY_UPDATE_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> pinTargets : array<f32>;
@group(0) @binding(3) var<storage, read> grad : array<f32>;
@group(0) @binding(4) var<storage, read> dirBuf : array<f32>;
@group(0) @binding(5) var<storage, read> reduceBuf : array<f32>;
@group(0) @binding(6) var<storage, read_write> candidate : array<f32>;
@group(0) @binding(7) var<storage, read_write> historyBuf : array<f32>;
@group(0) @binding(8) var<storage, read> backstop : array<vec4<f32>>;
${APPLY_BACKSTOP_WGSL}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;
  let histOffset = P.vertexCount * 3u;

  if (topoU[P.offPinMask + v] != 0u) {
    candidate[o] = pinTargets[o];
    candidate[o + 1u] = pinTargets[o + 1u];
    candidate[o + 2u] = pinTargets[o + 2u];
    historyBuf[o] = 0.0;
    historyBuf[o + 1u] = 0.0;
    historyBuf[o + 2u] = 0.0;
    historyBuf[histOffset + o] = 0.0;
    historyBuf[histOffset + o + 1u] = 0.0;
    historyBuf[histOffset + o + 2u] = 0.0;
    return;
  }

  let sx = exp(reduceBuf[1]);
  let sy = exp(reduceBuf[2]);
  let sz = exp(reduceBuf[3]);
  var ux = clamp(sx * dirBuf[o], -0.025, 0.025);
  var uy = clamp(sy * dirBuf[o + 1u], -0.025, 0.025);
  var uz = clamp(sz * dirBuf[o + 2u], -0.025, 0.025);

  var cx = candidate[o] + ux;
  var cy = candidate[o + 1u] + uy;
  var cz = candidate[o + 2u] + uz;
  let tether = f32(topoU[P.offTether + v]) / 65535.0;
  if (tether > 0.0) {
    let targetP = vec3<f32>(pinTargets[o], pinTargets[o + 1u], pinTargets[o + 2u]);
    let maxDist = mix(0.14, 0.014, tether);
    let cur = vec3<f32>(cx, cy, cz);
    let dVec = cur - targetP;
    let dLen = length(dVec);
    if (dLen > maxDist) {
      let clamped = targetP + dVec * (maxDist / dLen);
      ux += clamped.x - cur.x;
      uy += clamped.y - cur.y;
      uz += clamped.z - cur.z;
      cx = clamped.x;
      cy = clamped.y;
      cz = clamped.z;
    }
  }
  let bRef = backstop[v * 2u];
  let bNrm = backstop[v * 2u + 1u];
  if (bNrm.w > 0.0 || dot(bNrm.xyz, bNrm.xyz) > 0.25) {
    let beforeB = vec3<f32>(cx, cy, cz);
    let afterB = applyBackstopPos(beforeB, bRef, bNrm);
    ux += afterB.x - beforeB.x;
    uy += afterB.y - beforeB.y;
    uz += afterB.z - beforeB.z;
    cx = afterB.x;
    cy = afterB.y;
    cz = afterB.z;
  }

  candidate[o] = cx;
  candidate[o + 1u] = cy;
  candidate[o + 2u] = cz;

  historyBuf[o] = grad[o];
  historyBuf[o + 1u] = grad[o + 1u];
  historyBuf[o + 2u] = grad[o + 2u];
  historyBuf[histOffset + o] = ux;
  historyBuf[histOffset + o + 1u] = uy;
  historyBuf[histOffset + o + 2u] = uz;
}
`;

const FINISH_WGSL = /* wgsl */ `
${SIM_PARAMS_STRUCT}
${LIVE_SDF_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read> candidate : array<f32>;
@group(0) @binding(2) var<storage, read_write> positions : array<f32>;
@group(0) @binding(3) var<storage, read_write> velocity : array<f32>;
@group(0) @binding(4) var<storage, read> bodyContact : array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> topoU : array<u32>;
@group(0) @binding(6) var<storage, read> liveSdf : array<vec4<f32>>;
@group(0) @binding(7) var<storage, read> backstop : array<vec4<f32>>;
@group(0) @binding(8) var<uniform> L : LiveSdfParams;

${SAMPLE_LIVE_SDF_WGSL}
${APPLY_BACKSTOP_WGSL}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;
  let invDt = 1.0 / max(1e-5, P.dt);
  let prevP = vec3<f32>(positions[o], positions[o + 1u], positions[o + 2u]);
  var c = vec3<f32>(candidate[o], candidate[o + 1u], candidate[o + 2u]);
  // Compute physics velocity BEFORE positional contact/floor push-out so a leg sweep
  // or floor clamp never injects synthetic upward launch velocity (curling hems up).
  var vel = (c - prevP) * invDt;
  if (topoU[P.offPinMask + v] == 0u) {
    let bRef = backstop[v * 2u];
    let bNrm = backstop[v * 2u + 1u];
    if (dot(bNrm.xyz, bNrm.xyz) > 0.25) {
      let bn = normalize(bNrm.xyz);
      let dBack = dot(c - bRef.xyz, bn);
      if (dBack < bRef.w) {
        c += bn * (bRef.w - dBack);
        let vn = dot(vel, bn);
        if (vn < 0.0) { vel -= bn * vn; }
      }
    }
    if (bNrm.w > 0.0) {
      let dv = c - bRef.xyz;
      let dl = length(dv);
      if (dl > bNrm.w) {
        c = bRef.xyz + dv * (bNrm.w / dl);
      }
    }
    if (L.enabled != 0u) {
      var didContact = false;
      for (var passIdx = 0u; passIdx < 3u; passIdx = passIdx + 1u) {
        let sdfSample = sampleLiveSdf(c);
        let gap = sdfSample.x - L.margin;
        if (gap >= 0.0) { break; }
        let n = sampleLiveSdfNormal(c);
        c += n * min(-gap + 0.0005, 0.06);
        if (!didContact) {
          didContact = true;
          let relDisp = select(
            sdfSample.yzw,
            (sdfSample.yzw - vec3<f32>(L.anchorDispX, L.anchorDispY, L.anchorDispZ)) * 0.25,
            P.localFrame != 0u,
          );
          let vSurf = relDisp * invDt;
          let relV = vel - vSurf;
          let vn = dot(relV, n);
          let relNoBounce = select(relV, relV - n * vn, vn < 0.0);
          let tang = relNoBounce - n * dot(relNoBounce, n);
          vel = vSurf + (relNoBounce - tang * 0.25);
        }
      }
    } else {
      let bPR = bodyContact[v * 3u];
      let bNV = bodyContact[v * 3u + 1u];
      let bDS = bodyContact[v * 3u + 2u];
      if (bNV.w > 0.5) {
        let n = bNV.xyz;
        let gap = dot(c - bPR.xyz, n);
        if (gap < 0.0) {
          c = c - n * gap;
          let vSurf = bDS.xyz * invDt;
          let relV = vel - vSurf;
          let vn = dot(relV, n);
          let relNoBounce = select(relV, relV - n * vn, vn < 0.0);
          let tang = relNoBounce - n * dot(relNoBounce, n);
          vel = vSurf + (relNoBounce - tang * 0.25);
        }
      }
    }
    if (c.y < P.floorY) {
      c.y = P.floorY;
      if (vel.y < 0.0) { vel.y = 0.0; }
      vel.x *= 0.85;
      vel.z *= 0.85;
    }
  }
  let refV = select(vec3<f32>(P.refVelX, P.refVelY, P.refVelZ), vec3<f32>(0.0), P.localFrame != 0u);
  let clampedVel = refV + clamp(vel - refV, vec3<f32>(-5.5), vec3<f32>(5.5));
  velocity[o] = clampedVel.x;
  velocity[o + 1u] = clampedVel.y;
  velocity[o + 2u] = clampedVel.z;
  positions[o] = c.x;
  positions[o + 1u] = c.y;
  positions[o + 2u] = c.z;
}
`;

// ============================================================================
// NeDO WebGPU + CPU Fallback Solver Class
// ============================================================================
// Manages either live WebGPU compute pipelines with asynchronous double-buffered
// position readback, or the exact Float32 CPU reference solver when WebGPU is
// unavailable. Exposes uniform step and telemetry methods to `NedoClothGarment`.
// ============================================================================

/**
 * Shared CPU UE5-style Backstop + MaxDistance helper matching `APPLY_BACKSTOP_WGSL`.
 * If `velArr` is provided, inward velocity pointing behind the backstop plane is removed.
 */
function applyBackstopTripletCpu(
  posArr: Float32Array,
  o: number,
  backstop: Float32Array,
  v: number,
  velArr?: Float32Array,
): void {
  const bOff = v * 8;
  const rx = backstop[bOff];
  const ry = backstop[bOff + 1];
  const rz = backstop[bOff + 2];
  const backOff = backstop[bOff + 3];
  const nwx = backstop[bOff + 4];
  const nwy = backstop[bOff + 5];
  const nwz = backstop[bOff + 6];
  const maxDist = backstop[bOff + 7];

  const nLenSq = nwx * nwx + nwy * nwy + nwz * nwz;
  let px = posArr[o];
  let py = posArr[o + 1];
  let pz = posArr[o + 2];

  if (nLenSq > 0.25) {
    const invN = 1 / Math.sqrt(nLenSq);
    const nx = nwx * invN;
    const ny = nwy * invN;
    const nz = nwz * invN;
    const dBack = (px - rx) * nx + (py - ry) * ny + (pz - rz) * nz;
    if (dBack < backOff) {
      const push = backOff - dBack;
      px += nx * push;
      py += ny * push;
      pz += nz * push;
      if (velArr) {
        const vn = velArr[o] * nx + velArr[o + 1] * ny + velArr[o + 2] * nz;
        if (vn < 0) {
          velArr[o] -= nx * vn;
          velArr[o + 1] -= ny * vn;
          velArr[o + 2] -= nz * vn;
        }
      }
    }
  }

  if (maxDist > 0) {
    const dx = px - rx;
    const dy = py - ry;
    const dz = pz - rz;
    const dLen = Math.hypot(dx, dy, dz);
    if (dLen > maxDist && dLen > 1e-8) {
      const sc = maxDist / dLen;
      px = rx + dx * sc;
      py = ry + dy * sc;
      pz = rz + dz * sc;
    }
  }

  posArr[o] = px;
  posArr[o + 1] = py;
  posArr[o + 2] = pz;
}

export interface NedoSolverTelemetry {
  readonly backend: 'webgpu' | 'cpu';
  readonly adapterLabel: string;
  readonly ready: boolean;
  readonly paramCount: number;
  readonly vertexCount: number;
  readonly garmentCount?: number;
  readonly iterations: number;
  readonly substeps: number;
  readonly gradRms: number;
  readonly lastStepMs: number;
}

export class NedoWebGpuSolver {
  readonly topology: NedoTopology;
  private weights: NedoWeights | null = null;
  private gpuDevice: GpuDeviceLike | null = null;
  private adapterLabel = 'Initializing…';
  private ready = false;
  private failedReason: string | null = null;

  // CPU fallback state (also holds initial rest buffer until GPU upload completes).
  private readonly cpuState: NedoCpuStepState;
  private latestPositions: Float32Array;
  private latestGradRms = 0;
  private lastStepMs = 0;
  private iterations = 8;
  private substeps = 2;

  // Packed CPU upload staging mirrors for dynamic per-frame inputs (44 x 4 = 176 bytes).
  private readonly simParamsBuf = new ArrayBuffer(44 * 4);
  private readonly simParamsU32 = new Uint32Array(this.simParamsBuf);
  private readonly simParamsF32 = new Float32Array(this.simParamsBuf);
  private readonly bodyContactStaging: Float32Array;
  private readonly backstopStaging: Float32Array;
  private readonly liveSdfParamsBuf = new ArrayBuffer(20 * 4);
  private readonly liveSdfParamsF32 = new Float32Array(this.liveSdfParamsBuf);
  private readonly liveSdfParamsU32 = new Uint32Array(this.liveSdfParamsBuf);
  private liveSdf: NedoLiveSdf | null = null;
  private liveSdfMargin = 0.008;
  private liveSdfContactRadius = 0.010;
  private liveSdfStiffness = 240.0;
  private boundLiveSdfBuf: GpuBufferLike | null = null;
  private pendingDt = 0;

  // WebGPU buffers & pipelines when GPU backend is active.
  private gpuBufParams: GpuBufferLike | null = null;
  private gpuBufTopoU: GpuBufferLike | null = null;
  private gpuBufTopoF: GpuBufferLike | null = null;
  private gpuBufWeights: GpuBufferLike | null = null;
  private gpuBufPinTargets: GpuBufferLike | null = null;
  private gpuBufPositions: GpuBufferLike | null = null;
  private gpuBufVelocity: GpuBufferLike | null = null;
  private gpuBufInertial: GpuBufferLike | null = null;
  private gpuBufCandidate: GpuBufferLike | null = null;
  private gpuBufGrad: GpuBufferLike | null = null;
  private gpuBufHistory: GpuBufferLike | null = null;
  private gpuBufBodyContact: GpuBufferLike | null = null;
  private gpuBufBackstop: GpuBufferLike | null = null;
  private gpuBufLiveSdfParams: GpuBufferLike | null = null;
  private gpuBufDummySdf: GpuBufferLike | null = null;
  private gpuBufHiddenA: GpuBufferLike | null = null;
  private gpuBufNormHidden: GpuBufferLike | null = null;
  private gpuBufHiddenB: GpuBufferLike | null = null;
  private gpuBufDir: GpuBufferLike | null = null;
  private gpuBufReduce: GpuBufferLike | null = null;

  private readbackPos: [GpuBufferLike | null, GpuBufferLike | null] = [null, null];
  private readbackReduce: [GpuBufferLike | null, GpuBufferLike | null] = [null, null];
  private readbackPending: [boolean, boolean] = [false, false];
  private readbackIndex = 0;

  private pPrepare: GpuComputePipelineLike | null = null;
  private pEnergyGrad: GpuComputePipelineLike | null = null;
  private pGradRms: GpuComputePipelineLike | null = null;
  private pNnEncode: GpuComputePipelineLike | null = null;
  private pNnGraphMlp: GpuComputePipelineLike | null = null;
  private pNnGlobalScale: GpuComputePipelineLike | null = null;
  private pNnApplyUpdate: GpuComputePipelineLike | null = null;
  private pFinish: GpuComputePipelineLike | null = null;

  private bgPrepare: object | null = null;
  private bgEnergyGrad: object | null = null;
  private bgGradRms: object | null = null;
  private bgNnEncode: object | null = null;
  private bgNnGraphMlp: object | null = null;
  private bgNnGlobalScale: object | null = null;
  private bgNnApplyUpdate: object | null = null;
  private bgFinish: object | null = null;

  // Topology offsets inside packed `topoU` / `topoF` storage buffers.
  private offPinMask = 0;
  private offGraphRow = 0;
  private offGraphNb = 0;
  private offVFacePtr = 0;
  private offVFaceIdx = 0;
  private offVFaceCorner = 0;
  private offVHingePtr = 0;
  private offVHingeIdx = 0;
  private offVHingeCorner = 0;
  private offFaces = 0;
  private offHinges = 0;
  private offMass = 0;
  private offDmInv = 0;
  private offFaceArea = 0;
  private offHingeWeight = 0;
  private offTether = 0;
  private disposed = false;

  constructor(
    panelOrTopology: ClothPanel | NedoTopology,
    restPositions: Float32Array,
    pinMaskBytes: Uint8Array,
    materialOverride?: Partial<NedoMaterialConfig>,
  ) {
    this.topology =
      'faces' in panelOrTopology
        ? panelOrTopology
        : buildNedoClothTopology(panelOrTopology, restPositions, pinMaskBytes, materialOverride);
    this.cpuState = createNedoCpuState(restPositions);
    this.latestPositions = new Float32Array(restPositions);
    this.bodyContactStaging = new Float32Array(this.topology.vertexCount * 3 * 4);
    this.backstopStaging = new Float32Array(this.topology.vertexCount * 8);
  }

  /** Asynchronously initializes model weights and WebGPU pipelines (falling back to CPU cleanly). */
  async init(weightsPromise: Promise<NedoWeights>): Promise<void> {
    try {
      const [weights, gpu] = await Promise.all([weightsPromise, acquireNedoGpuDevice()]);
      if (this.disposed) return;
      this.weights = weights;

      if (gpu) {
        try {
          const ok = await this.initWebGpuResources(gpu.device, weights);
          if (this.disposed) return;
          if (ok) {
            this.gpuDevice = gpu.device;
            this.adapterLabel = gpu.adapterLabel;
            this.ready = true;
            return;
          }
        } catch (err) {
          this.failedReason = err instanceof Error ? err.message : String(err);
        }
      }

      // Clean CPU fallback if `navigator.gpu` is unavailable or shader validation rejects.
      this.gpuDevice = null;
      this.adapterLabel = this.failedReason ? `CPU fallback (${this.failedReason})` : 'CPU fallback (no WebGPU)';
      this.ready = true;
    } catch (err) {
      this.failedReason = err instanceof Error ? err.message : String(err);
      this.adapterLabel = `Init error (${this.failedReason})`;
      this.ready = false;
    }
  }

  /** Resets positions & velocity buffers back to the supplied clean standing rest positions. */
  resetState(restPositions: Float32Array): void {
    this.pendingDt = 0;
    this.latestPositions.set(restPositions);
    this.cpuState.positions.set(restPositions);
    this.cpuState.candidate.set(restPositions);
    this.cpuState.inertial.set(restPositions);
    this.cpuState.velocity.fill(0);
    this.cpuState.lastGrad.fill(0);
    this.cpuState.lastUpdate.fill(0);
    const logInit = Math.log(NEDO_INITIAL_SCALE);
    this.cpuState.logScale.fill(logInit);

    if (this.gpuDevice && this.gpuBufPositions && this.gpuBufVelocity && this.gpuBufHistory && this.gpuBufReduce) {
      const zeros = new Float32Array(this.topology.vertexCount * 3);
      const zerosHist = new Float32Array(this.topology.vertexCount * 6);
      const reduceInit = new Float32Array([1e-4, logInit, logInit, logInit]);
      this.gpuDevice.queue.writeBuffer(this.gpuBufPositions, 0, restPositions);
      this.gpuDevice.queue.writeBuffer(this.gpuBufCandidate!, 0, restPositions);
      this.gpuDevice.queue.writeBuffer(this.gpuBufVelocity, 0, zeros);
      this.gpuDevice.queue.writeBuffer(this.gpuBufHistory, 0, zerosHist);
      this.gpuDevice.queue.writeBuffer(this.gpuBufReduce, 0, reduceInit);
    }
  }

  setStepConfig(iterations: number, substeps: number): void {
    this.iterations = Math.max(2, Math.min(30, Math.round(iterations)));
    this.substeps = Math.max(1, Math.min(4, Math.round(substeps)));
  }

  /** True while an asynchronous WebGPU position readback is still in flight. */
  isBusy(): boolean {
    return Boolean(this.gpuDevice && (this.readbackPending[0] || this.readbackPending[1]));
  }

  /**
   * Synchronizes CPU collision-cleared positions back into the active solver buffers
   * BEFORE the next step so buried cloth never persists onto future GPU frames.
   */
  syncPositionsFromCpu(pos: Float32Array): void {
    this.latestPositions.set(pos);
    this.cpuState.positions.set(pos);
    this.cpuState.candidate.set(pos);
    if (this.gpuDevice && this.gpuBufPositions && this.gpuBufCandidate) {
      this.gpuDevice.queue.writeBuffer(this.gpuBufPositions, 0, pos);
      this.gpuDevice.queue.writeBuffer(this.gpuBufCandidate, 0, pos);
    }
  }

  getLatestPositions(): Float32Array {
    return this.latestPositions;
  }

  getBodyContactBuffer(): Float32Array {
    return this.bodyContactStaging;
  }

  /** Returns the per-vertex `[refPos.xyz, backstopOffset, refNormal.xyz, maxDist]` upload buffer. */
  getBackstopBuffer(): Float32Array {
    return this.backstopStaging;
  }

  /** Attaches (or updates) a shared WebGPU live-skinned 3D SDF collided directly in GPU shaders. */
  setLiveSdf(
    sdf: NedoLiveSdf | null,
    margin = 0.008,
    contactRadius = 0.010,
    stiffness = 240.0,
  ): void {
    this.liveSdf = sdf;
    this.liveSdfMargin = margin;
    this.liveSdfContactRadius = contactRadius;
    this.liveSdfStiffness = stiffness;
  }

  getTelemetry(): NedoSolverTelemetry {
    return {
      backend: this.gpuDevice ? 'webgpu' : 'cpu',
      adapterLabel: this.adapterLabel,
      ready: this.ready,
      paramCount: this.weights ? this.weights.data.length : 113574,
      vertexCount: this.topology.vertexCount,
      garmentCount: 1,
      iterations: this.iterations,
      substeps: this.substeps,
      gradRms: this.latestGradRms,
      lastStepMs: this.lastStepMs,
    };
  }

  /** Steps one frame using either resident WebGPU compute pipelines or the CPU reference fallback. */
  stepFrame(
    dtFrame: number,
    gravity: number,
    dampingRate: number,
    stiffnessScale: number,
    pinTargets: Float32Array,
    ext: NedoExternalForces,
    anchorDisp: readonly [number, number, number] = [0, 0, 0],
    floorY = 0.015,
  ): void {
    if (!this.ready || !this.weights || this.disposed) return;

    if (this.gpuDevice && this.pPrepare && this.pFinish) {
      // Backpressure guard: skip queueing new GPU work while the previous frame's
      // async readback is still finishing, accumulating dt without inflating substeps.
      if (this.readbackPending[0] || this.readbackPending[1]) {
        this.pendingDt = Math.min(1 / 20, this.pendingDt + Math.max(0, dtFrame));
        return;
      }
      const effDt = Math.max(1 / 120, Math.min(1 / 20, dtFrame + this.pendingDt));
      this.pendingDt = 0;
      const effSubsteps = this.substeps;
      const subDt = effDt / effSubsteps;
      const damping = dampingRate > 0 ? Math.exp(-dampingRate * subDt) : 1.0;
      this.stepWebGpu(subDt, effSubsteps, gravity, damping, stiffnessScale, pinTargets, ext, anchorDisp, floorY);
    } else {
      const effDt = Math.max(1 / 240, Math.min(1 / 24, dtFrame));
      const subDt = effDt / this.substeps;
      const damping = dampingRate > 0 ? Math.exp(-dampingRate * subDt) : 1.0;
      this.stepCpu(subDt, gravity, damping, stiffnessScale, pinTargets, ext, floorY);
    }
  }

  private stepCpu(
    dt: number,
    gravity: number,
    damping: number,
    stiffnessScale: number,
    pinTargets: Float32Array,
    ext: NedoExternalForces,
    floorY = 0.015,
  ): void {
    const t0 = performance.now();
    const { topology, weights, cpuState, bodyContactStaging } = this;
    const { vertexCount, pinMask } = topology;
    const bcPR = new Float32Array(vertexCount * 4);
    const bcNV = new Float32Array(vertexCount * 4);
    const bcDS = new Float32Array(vertexCount * 4);
    for (let v = 0; v < vertexCount; v++) {
      const s = v * 12;
      const d = v * 4;
      bcPR[d] = bodyContactStaging[s]; bcPR[d + 1] = bodyContactStaging[s + 1];
      bcPR[d + 2] = bodyContactStaging[s + 2]; bcPR[d + 3] = bodyContactStaging[s + 3];
      bcNV[d] = bodyContactStaging[s + 4]; bcNV[d + 1] = bodyContactStaging[s + 5];
      bcNV[d + 2] = bodyContactStaging[s + 6]; bcNV[d + 3] = bodyContactStaging[s + 7];
      bcDS[d] = bodyContactStaging[s + 8]; bcDS[d + 1] = bodyContactStaging[s + 9];
      bcDS[d + 2] = bodyContactStaging[s + 10]; bcDS[d + 3] = bodyContactStaging[s + 11];
    }

    const isLocalFrame = Boolean(ext.localFrame);
    const refVx = isLocalFrame ? 0 : (ext.refVelX ?? 0);
    const refVy = isLocalFrame ? 0 : (ext.refVelY ?? 0);
    const refVz = isLocalFrame ? 0 : (ext.refVelZ ?? 0);

    let gradRms = 0;
    for (let sub = 0; sub < this.substeps; sub++) {
      for (let v = 0; v < vertexCount; v++) {
        const o = v * 3;
        if (pinMask[v]) {
          cpuState.positions[o] = pinTargets[o];
          cpuState.positions[o + 1] = pinTargets[o + 1];
          cpuState.positions[o + 2] = pinTargets[o + 2];
          cpuState.inertial[o] = pinTargets[o];
          cpuState.inertial[o + 1] = pinTargets[o + 1];
          cpuState.inertial[o + 2] = pinTargets[o + 2];
          cpuState.candidate[o] = pinTargets[o];
          cpuState.candidate[o + 1] = pinTargets[o + 1];
          cpuState.candidate[o + 2] = pinTargets[o + 2];
          cpuState.velocity[o] = refVx; cpuState.velocity[o + 1] = refVy; cpuState.velocity[o + 2] = refVz;
        } else {
          // Damp only velocity relative to the character's moving frame so walking
          // forward smoothly does not experience synthetic honey/syrup brake drag.
          const vdx = refVx + (cpuState.velocity[o] - refVx) * damping;
          const vdy = refVy + (cpuState.velocity[o + 1] - refVy) * damping;
          const vdz = refVz + (cpuState.velocity[o + 2] - refVz) * damping;
          let ix = cpuState.positions[o] + dt * vdx;
          let iy = cpuState.positions[o + 1] + dt * vdy;
          let iz = cpuState.positions[o + 2] + dt * vdz;
          const tether = topology.tetherFixed[v] / 65535.0;
          if (tether > 0) {
            const tx = pinTargets[o];
            const ty = pinTargets[o + 1];
            const tz = pinTargets[o + 2];
            const maxDist = 0.14 + (0.014 - 0.14) * tether;
            const prevMax = maxDist * 1.25;
            const pdx = cpuState.positions[o] - tx;
            const pdy = cpuState.positions[o + 1] - ty;
            const pdz = cpuState.positions[o + 2] - tz;
            const pdLen = Math.hypot(pdx, pdy, pdz);
            if (pdLen > prevMax) {
              const ps = prevMax / pdLen;
              cpuState.positions[o] = tx + pdx * ps;
              cpuState.positions[o + 1] = ty + pdy * ps;
              cpuState.positions[o + 2] = tz + pdz * ps;
            }
            ix += (tx - ix) * (tether * 0.12);
            iy += (ty - iy) * (tether * 0.12);
            iz += (tz - iz) * (tether * 0.12);
            const dx = ix - tx;
            const dy = iy - ty;
            const dz = iz - tz;
            const dLen = Math.hypot(dx, dy, dz);
            if (dLen > maxDist) {
              const s = maxDist / dLen;
              ix = tx + dx * s;
              iy = ty + dy * s;
              iz = tz + dz * s;
            }
          }
          cpuState.inertial[o] = ix; cpuState.inertial[o + 1] = iy; cpuState.inertial[o + 2] = iz;
          const bMaxDist = this.backstopStaging[v * 8 + 7];
          const bNx = this.backstopStaging[v * 8 + 4];
          const bNy = this.backstopStaging[v * 8 + 5];
          const bNz = this.backstopStaging[v * 8 + 6];
          if (bMaxDist > 0 || bNx * bNx + bNy * bNy + bNz * bNz > 0.25) {
            if (bMaxDist > 0) {
              const rx = this.backstopStaging[v * 8];
              const ry = this.backstopStaging[v * 8 + 1];
              const rz = this.backstopStaging[v * 8 + 2];
              const pVecLen = Math.hypot(
                cpuState.positions[o] - rx,
                cpuState.positions[o + 1] - ry,
                cpuState.positions[o + 2] - rz,
              );
              const prevMaxB = bMaxDist * 1.25;
              if (pVecLen > prevMaxB && pVecLen > 1e-8) {
                const ps = prevMaxB / pVecLen;
                cpuState.positions[o] = rx + (cpuState.positions[o] - rx) * ps;
                cpuState.positions[o + 1] = ry + (cpuState.positions[o + 1] - ry) * ps;
                cpuState.positions[o + 2] = rz + (cpuState.positions[o + 2] - rz) * ps;
              }
            }
            applyBackstopTripletCpu(cpuState.inertial, o, this.backstopStaging, v);
          }
          cpuState.candidate[o] = cpuState.inertial[o];
          cpuState.candidate[o + 1] = Math.max(floorY, cpuState.inertial[o + 1] - dt * dt * gravity);
          cpuState.candidate[o + 2] = cpuState.inertial[o + 2];
        }
      }

      for (let iter = 0; iter < this.iterations; iter++) {
        evaluateNedoGradientCpu(
          topology,
          cpuState.candidate,
          cpuState.inertial,
          cpuState.positions,
          dt,
          gravity,
          stiffnessScale,
          cpuState.gradient,
          bcPR,
          bcNV,
          bcDS,
          ext,
        );
        const res = stepNedoGnnCpu(topology, weights!, cpuState, pinTargets);
        for (let v = 0; v < vertexCount; v++) {
          if (pinMask[v]) continue;
          applyBackstopTripletCpu(cpuState.candidate, v * 3, this.backstopStaging, v);
        }
        gradRms = res.gradRms;
      }

      const invDt = 1.0 / dt;
      for (let v = 0; v < vertexCount; v++) {
        const o = v * 3;
        let cx = cpuState.candidate[o];
        let cy = cpuState.candidate[o + 1];
        let cz = cpuState.candidate[o + 2];
        // Measure pre-projection velocity so body/floor push-out never becomes upward bounce.
        let vx = (cx - cpuState.positions[o]) * invDt;
        let vy = (cy - cpuState.positions[o + 1]) * invDt;
        let vz = (cz - cpuState.positions[o + 2]) * invDt;
        if (!pinMask[v]) {
          cpuState.candidate[o] = cx; cpuState.candidate[o + 1] = cy; cpuState.candidate[o + 2] = cz;
          cpuState.velocity[o] = vx; cpuState.velocity[o + 1] = vy; cpuState.velocity[o + 2] = vz;
          applyBackstopTripletCpu(cpuState.candidate, o, this.backstopStaging, v, cpuState.velocity);
          cx = cpuState.candidate[o]; cy = cpuState.candidate[o + 1]; cz = cpuState.candidate[o + 2];
          vx = cpuState.velocity[o]; vy = cpuState.velocity[o + 1]; vz = cpuState.velocity[o + 2];
          const d = v * 4;
          if (bcNV[d + 3] > 0.5) {
            const nx = bcNV[d], ny = bcNV[d + 1], nz = bcNV[d + 2];
            const gap = (cx - bcPR[d]) * nx + (cy - bcPR[d + 1]) * ny + (cz - bcPR[d + 2]) * nz;
            if (gap < 0) {
              cx -= nx * gap;
              cy -= ny * gap;
              cz -= nz * gap;
              const svx = bcDS[d] * invDt;
              const svy = bcDS[d + 1] * invDt;
              const svz = bcDS[d + 2] * invDt;
              let rvx = vx - svx, rvy = vy - svy, rvz = vz - svz;
              const vn = rvx * nx + rvy * ny + rvz * nz;
              if (vn < 0) {
                rvx -= nx * vn; rvy -= ny * vn; rvz -= nz * vn;
              }
              const rvn = rvx * nx + rvy * ny + rvz * nz;
              const tx = rvx - nx * rvn, ty = rvy - ny * rvn, tz = rvz - nz * rvn;
              vx = svx + rvx - tx * 0.25;
              vy = svy + rvy - ty * 0.25;
              vz = svz + rvz - tz * 0.25;
            }
          }
          if (cy < floorY) {
            cy = floorY;
            if (vy < 0) vy = 0;
            vx *= 0.85;
            vz *= 0.85;
          }
        }
        cpuState.velocity[o] = refVx + Math.max(-5.5, Math.min(5.5, vx - refVx));
        cpuState.velocity[o + 1] = refVy + Math.max(-5.5, Math.min(5.5, vy - refVy));
        cpuState.velocity[o + 2] = refVz + Math.max(-5.5, Math.min(5.5, vz - refVz));
        cpuState.positions[o] = cx;
        cpuState.positions[o + 1] = cy;
        cpuState.positions[o + 2] = cz;
      }
    }

    this.latestPositions.set(cpuState.positions);
    this.latestGradRms = gradRms;
    this.lastStepMs = performance.now() - t0;
  }

  /** Rebinds `bgEnergyGrad` and `bgFinish` whenever a live WebGPU SDF buffer attaches or swaps. */
  private ensureLiveSdfBindGroups(): void {
    const dev = this.gpuDevice;
    if (!dev || !this.pEnergyGrad || !this.pFinish || !this.gpuBufDummySdf) return;
    const targetBuf = this.liveSdf?.getGpuSdfBuffer() ?? this.gpuBufDummySdf;
    if (targetBuf === this.boundLiveSdfBuf && this.bgEnergyGrad && this.bgFinish) return;

    const bind = (p: GpuComputePipelineLike, bufs: GpuBufferLike[]) =>
      dev.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })),
      });

    this.bgEnergyGrad = bind(this.pEnergyGrad, [
      this.gpuBufParams!,
      this.gpuBufTopoU!,
      this.gpuBufTopoF!,
      this.gpuBufCandidate!,
      this.gpuBufInertial!,
      this.gpuBufPositions!,
      this.gpuBufBodyContact!,
      this.gpuBufGrad!,
      targetBuf,
      this.gpuBufLiveSdfParams!,
    ]);
    this.bgFinish = bind(this.pFinish, [
      this.gpuBufParams!,
      this.gpuBufCandidate!,
      this.gpuBufPositions!,
      this.gpuBufVelocity!,
      this.gpuBufBodyContact!,
      this.gpuBufTopoU!,
      targetBuf,
      this.gpuBufBackstop!,
      this.gpuBufLiveSdfParams!,
    ]);
    this.boundLiveSdfBuf = targetBuf;
  }

  private stepWebGpu(
    dt: number,
    substeps: number,
    gravity: number,
    damping: number,
    stiffnessScale: number,
    pinTargets: Float32Array,
    ext: NedoExternalForces,
    anchorDisp: readonly [number, number, number] = [0, 0, 0],
    floorY = 0.015,
  ): void {
    const dev = this.gpuDevice!;
    this.ensureLiveSdfBindGroups();
    const t0 = performance.now();
    const { vertexCount, material } = this.topology;

    this.simParamsU32[0] = vertexCount;
    this.simParamsF32[1] = material.triKe;
    this.simParamsF32[2] = material.triKa;
    this.simParamsF32[3] = gravity;

    this.simParamsF32[4] = dt;
    this.simParamsF32[5] = damping;
    this.simParamsF32[6] = material.friction;
    this.simParamsF32[7] = material.frictionEps * dt;

    this.simParamsF32[8] = stiffnessScale;
    this.simParamsF32[9] = ext.windX;
    this.simParamsF32[10] = ext.windY;
    this.simParamsF32[11] = ext.windZ;

    this.simParamsU32[12] = ext.grabActive ? 1 : 0;
    this.simParamsF32[13] = ext.grabAnchorX;
    this.simParamsF32[14] = ext.grabAnchorY;
    this.simParamsF32[15] = ext.grabAnchorZ;

    this.simParamsF32[16] = ext.grabTargetX;
    this.simParamsF32[17] = ext.grabTargetY;
    this.simParamsF32[18] = ext.grabTargetZ;
    this.simParamsF32[19] = ext.grabRadius;

    this.simParamsF32[20] = ext.grabStiffness;
    this.simParamsF32[21] = Math.log(NEDO_INITIAL_SCALE);
    this.simParamsU32[22] = this.offPinMask;
    this.simParamsU32[23] = this.offGraphRow;

    this.simParamsU32[24] = this.offGraphNb;
    this.simParamsU32[25] = this.offVFacePtr;
    this.simParamsU32[26] = this.offVFaceIdx;
    this.simParamsU32[27] = this.offVFaceCorner;

    this.simParamsU32[28] = this.offVHingePtr;
    this.simParamsU32[29] = this.offVHingeIdx;
    this.simParamsU32[30] = this.offVHingeCorner;
    this.simParamsU32[31] = this.offFaces;

    this.simParamsU32[32] = this.offHinges;
    this.simParamsU32[33] = this.offMass;
    this.simParamsU32[34] = this.offDmInv;
    this.simParamsU32[35] = this.offFaceArea;

    this.simParamsU32[36] = this.offHingeWeight;
    this.simParamsU32[37] = this.offTether;
    this.simParamsF32[38] = ext.refVelX ?? 0;
    this.simParamsF32[39] = ext.refVelY ?? 0;

    this.simParamsF32[40] = ext.refVelZ ?? 0;
    this.simParamsF32[41] = ext.airDrag ?? 0.55;
    this.simParamsU32[42] = ext.localFrame ? 1 : 0;
    // Pass the live terrain clearance height so World3D elevation changes clamp properly.
    this.simParamsF32[43] = floorY;

    if (this.liveSdf && this.liveSdf.isReady()) {
      this.liveSdf.fillSolverParams(
        this.liveSdfParamsF32,
        this.liveSdfParamsU32,
        this.liveSdfMargin,
        this.liveSdfContactRadius,
        this.liveSdfStiffness,
        anchorDisp[0],
        anchorDisp[1],
        anchorDisp[2],
      );
    } else {
      this.liveSdfParamsU32.fill(0);
    }

    dev.queue.writeBuffer(this.gpuBufParams!, 0, this.simParamsBuf);
    dev.queue.writeBuffer(this.gpuBufPinTargets!, 0, pinTargets);
    dev.queue.writeBuffer(this.gpuBufBodyContact!, 0, this.bodyContactStaging);
    dev.queue.writeBuffer(this.gpuBufBackstop!, 0, this.backstopStaging);
    dev.queue.writeBuffer(this.gpuBufLiveSdfParams!, 0, this.liveSdfParamsBuf);

    const wgVerts = Math.ceil(vertexCount / 64);
    const enc = dev.createCommandEncoder();
    const pass = enc.beginComputePass();

    for (let sub = 0; sub < substeps; sub++) {
      pass.setPipeline(this.pPrepare!);
      pass.setBindGroup(0, this.bgPrepare!);
      pass.dispatchWorkgroups(wgVerts);

      for (let iter = 0; iter < this.iterations; iter++) {
        pass.setPipeline(this.pEnergyGrad!);
        pass.setBindGroup(0, this.bgEnergyGrad!);
        pass.dispatchWorkgroups(wgVerts);

        pass.setPipeline(this.pGradRms!);
        pass.setBindGroup(0, this.bgGradRms!);
        pass.dispatchWorkgroups(1);

        pass.setPipeline(this.pNnEncode!);
        pass.setBindGroup(0, this.bgNnEncode!);
        pass.dispatchWorkgroups(wgVerts);

        pass.setPipeline(this.pNnGraphMlp!);
        pass.setBindGroup(0, this.bgNnGraphMlp!);
        pass.dispatchWorkgroups(wgVerts);

        pass.setPipeline(this.pNnGlobalScale!);
        pass.setBindGroup(0, this.bgNnGlobalScale!);
        pass.dispatchWorkgroups(1);

        pass.setPipeline(this.pNnApplyUpdate!);
        pass.setBindGroup(0, this.bgNnApplyUpdate!);
        pass.dispatchWorkgroups(wgVerts);
      }

      pass.setPipeline(this.pFinish!);
      pass.setBindGroup(0, this.bgFinish!);
      pass.dispatchWorkgroups(wgVerts);
    }

    pass.end();

    // Non-blocking double-buffered async readback of vertex positions and scalar gradRms.
    const slot = this.readbackIndex;
    const rbPos = this.readbackPos[slot];
    const rbRed = this.readbackReduce[slot];
    if (rbPos && rbRed && !this.readbackPending[0] && !this.readbackPending[1]) {
      const posBytes = vertexCount * 3 * 4;
      enc.copyBufferToBuffer(this.gpuBufPositions!, 0, rbPos, 0, posBytes);
      enc.copyBufferToBuffer(this.gpuBufReduce!, 0, rbRed, 0, 16);
      dev.queue.submit([enc.finish()]);
      this.readbackPending[slot] = true;
      this.readbackIndex = 1 - slot;

      void Promise.all([rbPos.mapAsync(GPU_MAP_READ), rbRed.mapAsync(GPU_MAP_READ)]).then(
        () => {
          try {
            if (this.disposed) return;
            const nFloats = this.latestPositions.length;
            const posView = new Float32Array(rbPos.getMappedRange(), 0, nFloats);
            if (Number.isFinite(posView[0]) && Number.isFinite(posView[nFloats - 1])) {
              this.latestPositions.set(posView);
            }
            const redView = new Float32Array(rbRed.getMappedRange(), 0, 4);
            if (Number.isFinite(redView[0])) {
              this.latestGradRms = redView[0];
            }
          } finally {
            try { rbPos.unmap(); } catch { /* ignore */ }
            try { rbRed.unmap(); } catch { /* ignore */ }
            this.readbackPending[slot] = false;
          }
        },
        () => {
          this.readbackPending[slot] = false;
        },
      );
    } else {
      dev.queue.submit([enc.finish()]);
    }

    this.lastStepMs = performance.now() - t0;
  }

  /** Allocates GPU buffers and validates/compiles all 8 compute pipelines once. */
  private async initWebGpuResources(dev: GpuDeviceLike, weights: NedoWeights): Promise<boolean> {
    const topo = this.topology;
    const vCount = topo.vertexCount;

    // Pack all static u32 topology arrays into one contiguous buffer so shaders
    // never exceed the 8-storage-buffer-per-stage WebGPU guarantee.
    const uParts: Uint32Array[] = [
      topo.pinMask,
      topo.graphRowPtr,
      topo.graphNeighbors,
      topo.vFacePtr,
      topo.vFaceIdx,
      topo.vFaceCorner,
      topo.vHingePtr,
      topo.vHingeIdx,
      topo.vHingeCorner,
      topo.faces,
      topo.hinges,
      topo.tetherFixed,
    ];
    let uTotal = 0;
    const uOffsets: number[] = [];
    for (const part of uParts) {
      uOffsets.push(uTotal);
      uTotal += Math.max(1, part.length);
    }
    const packedU = new Uint32Array(uTotal);
    for (let i = 0; i < uParts.length; i++) packedU.set(uParts[i], uOffsets[i]);

    [
      this.offPinMask,
      this.offGraphRow,
      this.offGraphNb,
      this.offVFacePtr,
      this.offVFaceIdx,
      this.offVFaceCorner,
      this.offVHingePtr,
      this.offVHingeIdx,
      this.offVHingeCorner,
      this.offFaces,
      this.offHinges,
      this.offTether,
    ] = uOffsets;

    const fParts: Float32Array[] = [
      topo.vertexMass,
      topo.dmInverse,
      topo.faceArea,
      topo.hingeWeight,
    ];
    let fTotal = 0;
    const fOffsets: number[] = [];
    for (const part of fParts) {
      fOffsets.push(fTotal);
      fTotal += Math.max(1, part.length);
    }
    const packedF = new Float32Array(fTotal);
    for (let i = 0; i < fParts.length; i++) packedF.set(fParts[i], fOffsets[i]);
    [this.offMass, this.offDmInv, this.offFaceArea, this.offHingeWeight] = fOffsets;

    const makeBuf = (size: number, usage: number, initial?: ArrayBufferView): GpuBufferLike => {
      const aligned = Math.max(16, Math.ceil(size / 16) * 16);
      const b = dev.createBuffer({ size: aligned, usage: usage | GPU_BUFFER_USAGE.COPY_DST });
      if (initial) dev.queue.writeBuffer(b, 0, initial);
      return b;
    };

    dev.pushErrorScope?.('validation');

    this.gpuBufParams = makeBuf(44 * 4, GPU_BUFFER_USAGE.UNIFORM);
    this.gpuBufTopoU = makeBuf(packedU.byteLength, GPU_BUFFER_USAGE.STORAGE, packedU);
    this.gpuBufTopoF = makeBuf(packedF.byteLength, GPU_BUFFER_USAGE.STORAGE, packedF);
    this.gpuBufWeights = makeBuf(weights.data.byteLength, GPU_BUFFER_USAGE.STORAGE, weights.data);
    this.gpuBufPinTargets = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE, this.latestPositions);
    this.gpuBufPositions = makeBuf(
      vCount * 3 * 4,
      GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC,
      this.latestPositions,
    );
    this.gpuBufVelocity = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufInertial = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE, this.latestPositions);
    this.gpuBufCandidate = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE, this.latestPositions);
    this.gpuBufGrad = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufHistory = makeBuf(vCount * 6 * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufBodyContact = makeBuf(vCount * 3 * 16, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufBackstop = makeBuf(vCount * 8 * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufLiveSdfParams = makeBuf(20 * 4, GPU_BUFFER_USAGE.UNIFORM);
    this.gpuBufDummySdf = makeBuf(16, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufHiddenA = makeBuf(vCount * NEDO_WIDTH * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufNormHidden = makeBuf(vCount * NEDO_WIDTH * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufHiddenB = makeBuf(vCount * NEDO_WIDTH * 4, GPU_BUFFER_USAGE.STORAGE);
    this.gpuBufDir = makeBuf(vCount * 3 * 4, GPU_BUFFER_USAGE.STORAGE);

    const initLog = Math.log(NEDO_INITIAL_SCALE);
    this.gpuBufReduce = makeBuf(
      16 * 4,
      GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC,
      new Float32Array([1e-4, initLog, initLog, initLog]),
    );

    const posBytes = Math.max(16, Math.ceil((vCount * 3 * 4) / 16) * 16);
    this.readbackPos = [
      dev.createBuffer({ size: posBytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
      dev.createBuffer({ size: posBytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
    ];
    this.readbackReduce = [
      dev.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
      dev.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
    ];

    let pipes = cachedPipelinesByDevice.get(dev);
    if (!pipes) {
      const compilePipe = (code: string): GpuComputePipelineLike => {
        const module = dev.createShaderModule({ code });
        return dev.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
      };
      pipes = {
        pPrepare: compilePipe(PREPARE_WGSL),
        pEnergyGrad: compilePipe(ENERGY_GRAD_WGSL),
        pGradRms: compilePipe(GRAD_RMS_WGSL),
        pNnEncode: compilePipe(NN_ENCODE_WGSL),
        pNnGraphMlp: compilePipe(NN_GRAPH_MLP_WGSL),
        pNnGlobalScale: compilePipe(NN_GLOBAL_SCALE_WGSL),
        pNnApplyUpdate: compilePipe(NN_APPLY_UPDATE_WGSL),
        pFinish: compilePipe(FINISH_WGSL),
      };
      cachedPipelinesByDevice.set(dev, pipes);
    }

    this.pPrepare = pipes.pPrepare;
    this.pEnergyGrad = pipes.pEnergyGrad;
    this.pGradRms = pipes.pGradRms;
    this.pNnEncode = pipes.pNnEncode;
    this.pNnGraphMlp = pipes.pNnGraphMlp;
    this.pNnGlobalScale = pipes.pNnGlobalScale;
    this.pNnApplyUpdate = pipes.pNnApplyUpdate;
    this.pFinish = pipes.pFinish;

    const bind = (p: GpuComputePipelineLike, bufs: GpuBufferLike[]) =>
      dev.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })),
      });

    this.bgPrepare = bind(this.pPrepare, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufPinTargets,
      this.gpuBufPositions,
      this.gpuBufVelocity,
      this.gpuBufInertial,
      this.gpuBufCandidate,
      this.gpuBufBackstop,
    ]);
    const sdfBufInit = this.liveSdf?.getGpuSdfBuffer() ?? this.gpuBufDummySdf;
    this.boundLiveSdfBuf = sdfBufInit;
    this.bgEnergyGrad = bind(this.pEnergyGrad, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufTopoF,
      this.gpuBufCandidate,
      this.gpuBufInertial,
      this.gpuBufPositions,
      this.gpuBufBodyContact,
      this.gpuBufGrad,
      sdfBufInit,
      this.gpuBufLiveSdfParams,
    ]);
    this.bgGradRms = bind(this.pGradRms, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufGrad,
      this.gpuBufReduce,
    ]);
    this.bgNnEncode = bind(this.pNnEncode, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufWeights,
      this.gpuBufGrad,
      this.gpuBufHistory,
      this.gpuBufReduce,
      this.gpuBufHiddenA,
      this.gpuBufNormHidden,
    ]);
    this.bgNnGraphMlp = bind(this.pNnGraphMlp, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufWeights,
      this.gpuBufNormHidden,
      this.gpuBufHiddenA,
      this.gpuBufHiddenB,
      this.gpuBufDir,
    ]);
    this.bgNnGlobalScale = bind(this.pNnGlobalScale, [
      this.gpuBufParams,
      this.gpuBufWeights,
      this.gpuBufHiddenB,
      this.gpuBufReduce,
    ]);
    this.bgNnApplyUpdate = bind(this.pNnApplyUpdate, [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufPinTargets,
      this.gpuBufGrad,
      this.gpuBufDir,
      this.gpuBufReduce,
      this.gpuBufCandidate,
      this.gpuBufHistory,
      this.gpuBufBackstop,
    ]);
    this.bgFinish = bind(this.pFinish, [
      this.gpuBufParams,
      this.gpuBufCandidate,
      this.gpuBufPositions,
      this.gpuBufVelocity,
      this.gpuBufBodyContact,
      this.gpuBufTopoU,
      sdfBufInit,
      this.gpuBufBackstop,
      this.gpuBufLiveSdfParams,
    ]);

    if (dev.popErrorScope) {
      const err = await dev.popErrorScope();
      if (err) {
        this.failedReason = err.message;
        return false;
      }
    }
    return true;
  }

  dispose(): void {
    this.disposed = true;
    const all: Array<GpuBufferLike | null> = [
      this.gpuBufParams,
      this.gpuBufTopoU,
      this.gpuBufTopoF,
      this.gpuBufWeights,
      this.gpuBufPinTargets,
      this.gpuBufPositions,
      this.gpuBufVelocity,
      this.gpuBufInertial,
      this.gpuBufCandidate,
      this.gpuBufGrad,
      this.gpuBufHistory,
      this.gpuBufBodyContact,
      this.gpuBufBackstop,
      this.gpuBufLiveSdfParams,
      this.gpuBufDummySdf,
      this.gpuBufHiddenA,
      this.gpuBufNormHidden,
      this.gpuBufHiddenB,
      this.gpuBufDir,
      this.gpuBufReduce,
      this.readbackPos[0],
      this.readbackPos[1],
      this.readbackReduce[0],
      this.readbackReduce[1],
    ];
    for (const buf of all) {
      try { buf?.destroy(); } catch { /* ignore already destroyed buffer */ }
    }
  }
}
