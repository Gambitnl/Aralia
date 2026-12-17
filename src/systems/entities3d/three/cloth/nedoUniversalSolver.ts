/**
 * This file implements the universal WebGPU compute solver (with automatic CPU
 * fallback) shared across all scenes in the NeDO Physics Lab:
 *   - Multi-layer cloth with VT/EE self-contact + Incremental DAT
 *   - Volumetric 3D tetrahedral soft bodies (Stable Neo-Hookean FEM)
 *   - Curved-rest 3D shells with elastoplastic denting, stitch seams, brittle
 *     fracture bonds, live cloth tearing/puncturing, and extreme recovery
 *
 * Why it exists: Every single scene uses the exact same 113,574-parameter
 * pretrained 9D GNN checkpoint (`nedo_weights_9d.bin`, zero retraining). When
 * WebGPU exposes `shader-f16`, the neural weights are uploaded as compact IEEE
 * FP16 (`227 KB`) while physical FEM energies and positions remain in full FP32;
 * otherwise it transparently uses FP32 WGSL or the CPU fallback.
 *
 * Called by: `nedoLabScenes.ts`, `PreviewNedoLab.tsx`, `nedoUniversal.test.ts`
 * Depends on: `nedoMath.ts`, `nedoWebGpuSolver.ts`, `nedoUniversalMath.ts`, `nedoContact.ts`
 */

import {
  NEDO_INITIAL_SCALE,
  NEDO_MLP_HIDDEN,
  NEDO_OFFSETS,
  NEDO_WIDTH,
  computeContactPotential,
  computeFrictionWork,
  computeStretchingEnergyAndGrad,
  type NedoExternalForces,
  type NedoMaterialConfig,
  type NedoTopology,
  type NedoWeights,
  type Vec3Out,
} from './nedoMath';
import {
  GPU_BUFFER_USAGE,
  GPU_MAP_READ,
  acquireNedoGpuDevice,
  type GpuBufferLike,
  type GpuComputePipelineLike,
  type GpuDeviceLike,
} from './nedoWebGpuSolver';
import {
  accumulateStitchBondGradients,
  computeCurvedDihedralEnergyAndGrad,
  computeStableNeoHookeanParams,
  computeStableNeoHookeanTetEnergyAndGrad,
  countInvertedTets,
  type NedoStitchBond,
  type NedoTetMaterial,
  type NedoTetTopology,
} from './nedoUniversalMath';
import {
  applyIncrementalDatClamp,
  evaluateSelfContactAndFriction,
  extractUniqueMeshEdges,
  type ActiveDatPair,
} from './nedoContact';
import {
  createStKnnContactState,
  evaluateStKnnContactAndFriction,
  resetStKnnContactState,
  type StKnnContactState,
} from './stKnnContact';

// ============================================================================
// Universal Solver Public Types
// ============================================================================

export type UniversalSimMode = 'shell' | 'tet';

export interface NedoSphereCollider {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly stiffness: number;
}

export interface UniversalStepConfig {
  readonly dt?: number;
  readonly iterations?: number;
  readonly gravity?: number;
  readonly damping?: number;
  readonly stiffnessScale?: number;
  readonly maxStepClamp?: number;
  readonly floorY?: number;
  readonly floorStiffness?: number;
  readonly colliders?: ReadonlyArray<NedoSphereCollider>;
  readonly extForces?: NedoExternalForces;
  /** Live self-contact options (shell mode). */
  readonly selfContact?: {
    readonly enabled: boolean;
    /** Broadphase strategy: exact per-step Spatial Hash vs amortized ST-kNN temporal cache. */
    readonly mode?: 'spatial-hash' | 'st-knn';
    /** ST-kNN hash amortization stride (1 = every step, 2 = every other step). */
    readonly hashStride?: 1 | 2;
    readonly thickness: number;
    readonly stiffness: number;
    readonly friction: number;
    readonly frictionEps: number;
    readonly includeEdgeEdge: boolean;
    readonly datMinGap: number;
  };
  /** Optional stitch seams or breakable brittle cohesive bonds (shell mode). */
  readonly stitchBonds?: ReadonlyArray<NedoStitchBond>;
}

export type SelfContactMode = 'spatial-hash' | 'st-knn';

export interface NedoUniversalTelemetry {
  readonly backend: 'webgpu' | 'cpu-fallback';
  readonly precision: 'fp16' | 'fp32';
  readonly adapterLabel: string;
  readonly mode: UniversalSimMode;
  readonly vertexCount: number;
  readonly triCount: number;
  readonly tetCount: number;
  readonly iterations: number;
  readonly gradRms: number;
  readonly stepMs: number;
  readonly collisionMode: SelfContactMode;
  readonly collisionMs: number;
  readonly hashPassRan: boolean;
  readonly vtContacts: number;
  readonly eeContacts: number;
  readonly datClamps: number;
  readonly invertedTets: number;
}

// ============================================================================
// IEEE-754 Binary16 Encoder for Optional `shader-f16` Weights
// ============================================================================
// Packs the 113,574-float pretrained checkpoint into 16-bit half floats so GPUs
// that expose `shader-f16` read half the weight memory per GNN pass.
// ============================================================================

const F32_SCRATCH = new Float32Array(1);
const U32_SCRATCH = new Uint32Array(F32_SCRATCH.buffer);

/** Converts a single FP32 scalar to IEEE-754 binary16 bits inside a Uint16 slot. */
export function float32ToFloat16Bits(value: number): number {
  F32_SCRATCH[0] = value;
  const x = U32_SCRATCH[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x007fffff;

  if (exp === 0xff) {
    return mant !== 0 ? sign | 0x7e00 : sign | 0x7c00;
  }
  const newExp = exp - 127 + 15;
  if (newExp >= 31) {
    return sign | 0x7c00;
  }
  if (newExp <= 0) {
    if (newExp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - newExp);
    if ((mant & 0x00001000) !== 0) mant += 0x00002000;
    return sign | (mant >>> 13);
  }
  const rounded = mant + 0x00001000;
  if ((rounded & 0x00800000) !== 0) {
    return sign | ((newExp + 1) << 10);
  }
  return sign | (newExp << 10) | (rounded >>> 13);
}

/** Encodes a Float32Array into an even-length Uint16Array of binary16 half floats. */
export function encodeFloat32ArrayToF16(src: Float32Array): Uint16Array {
  const paddedLen = (src.length + 1) & ~1;
  const out = new Uint16Array(paddedLen);
  for (let i = 0; i < src.length; i++) {
    out[i] = float32ToFloat16Bits(src[i]);
  }
  return out;
}

// ============================================================================
// WGSL Compute Shaders (Tet Stable Neo-Hookean + Curved-Rest Shell + 114K GNN)
// ============================================================================
// Keeps <= 8 storage buffers per pipeline stage, avoids reserved keywords like
// `target`, avoids large local register arrays, and supports both FP16 & FP32
// neural weight buffers sharing the exact same physical gradient pipeline.
// ============================================================================

const MAX_UNIV_COLLIDERS = 16;

const UNIV_SIM_PARAMS_STRUCT = /* wgsl */ `
struct UnivSimParams {
  vertexCount : u32,
  paramA : f32,
  paramB : f32,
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
  colliderCount : u32,
  floorY : f32,

  floorStiffness : f32,
  offPinMask : u32,
  offGraphRow : u32,
  offGraphNb : u32,

  offElemPtr : u32,
  offElemIdx : u32,
  offElemCorner : u32,
  offVHingePtr : u32,

  offVHingeIdx : u32,
  offVHingeCorner : u32,
  offElems : u32,
  offHinges : u32,

  offMass : u32,
  offDmInv : u32,
  offElemVolArea : u32,
  offHingeWeight : u32,

  offHingeRest : u32,
  maxStepClamp : f32,
  minLogScale : f32,
  maxLogScale : f32,
};
`;

const UNIV_PREPARE_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> pinTargets : array<f32>;
@group(0) @binding(3) var<storage, read_write> positions : array<f32>;
@group(0) @binding(4) var<storage, read_write> velocity : array<f32>;
@group(0) @binding(5) var<storage, read_write> inertial : array<f32>;
@group(0) @binding(6) var<storage, read_write> candidate : array<f32>;
@group(0) @binding(7) var<storage, read_write> historyBuf : array<f32>;
@group(0) @binding(8) var<storage, read_write> reduceBuf : array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;
  let histOffset = P.vertexCount * 3u;

  if (topoU[P.offPinMask + v] != 0u) {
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
  } else {
    let px = positions[o];
    let py = positions[o + 1u];
    let pz = positions[o + 2u];
    let vx = velocity[o] * P.damping;
    let vy = velocity[o + 1u] * P.damping;
    let vz = velocity[o + 2u] * P.damping;
    velocity[o] = vx;
    velocity[o + 1u] = vy;
    velocity[o + 2u] = vz;

    let ix = px + vx * P.dt;
    let iy = py + vy * P.dt;
    let iz = pz + vz * P.dt;
    inertial[o] = ix;
    inertial[o + 1u] = iy;
    inertial[o + 2u] = iz;
    candidate[o] = ix;
    candidate[o + 1u] = iy;
    candidate[o + 2u] = iz;
  }

  historyBuf[o] = 0.0;
  historyBuf[o + 1u] = 0.0;
  historyBuf[o + 2u] = 0.0;
  historyBuf[histOffset + o] = 0.0;
  historyBuf[histOffset + o + 1u] = 0.0;
  historyBuf[histOffset + o + 2u] = 0.0;

  if (v == 0u) {
    reduceBuf[1] = P.initLogScale;
    reduceBuf[2] = P.initLogScale;
    reduceBuf[3] = P.initLogScale;
  }
}
`;

const ENERGY_GRAD_SHARED_HELPERS = /* wgsl */ `
fn contactPotential(gap : f32, radius : f32, stiffness : f32) -> f32 {
  let d = gap - radius;
  if (d >= 0.0) { return 0.0; }
  return -stiffness * d;
}

fn frictionGrad(rx : f32, ry : f32, rz : f32, nx : f32, ny : f32, nz : f32, muN : f32, eps : f32) -> vec3<f32> {
  if (muN <= 0.0) { return vec3<f32>(0.0); }
  let rDotN = rx * nx + ry * ny + rz * nz;
  let tx = rx - rDotN * nx;
  let ty = ry - rDotN * ny;
  let tz = rz - rDotN * nz;
  let tNorm = sqrt(tx * tx + ty * ty + tz * tz);
  if (tNorm < 1e-8) { return vec3<f32>(0.0); }
  let s = muN * select(1.0 / eps, 1.0 / tNorm, tNorm >= eps);
  return vec3<f32>(s * tx, s * ty, s * tz);
}
`;

const ENERGY_GRAD_UNIVERSAL_SHELL_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> topoF : array<f32>;
@group(0) @binding(3) var<storage, read> positions : array<f32>;
@group(0) @binding(4) var<storage, read> inertial : array<f32>;
@group(0) @binding(5) var<storage, read> candidate : array<f32>;
@group(0) @binding(6) var<storage, read> colliders : array<f32>;
@group(0) @binding(7) var<storage, read> extGrad : array<f32>;
@group(0) @binding(8) var<storage, read_write> grad : array<f32>;

${ENERGY_GRAD_SHARED_HELPERS}

fn wrapDelta(delta : f32) -> f32 {
  let pi = 3.1415926535;
  var d = delta;
  if (d > pi) { d -= 2.0 * pi; }
  if (d < -pi) { d += 2.0 * pi; }
  return d;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;

  if (topoU[P.offPinMask + v] != 0u) {
    grad[o] = 0.0; grad[o + 1u] = 0.0; grad[o + 2u] = 0.0;
    return;
  }

  let m = topoF[P.offMass + v];
  let invDt2 = 1.0 / (P.dt * P.dt);
  let fEps = P.frictionEps * P.dt;
  let px = candidate[o]; let py = candidate[o + 1u]; let pz = candidate[o + 2u];

  var gx = m * (px - inertial[o]) * invDt2 + extGrad[o];
  var gy = m * (py - inertial[o + 1u]) * invDt2 + P.gravity * m + extGrad[o + 1u];
  var gz = m * (pz - inertial[o + 2u]) * invDt2 + extGrad[o + 2u];

  // Aerodynamic wind & air drag
  let vxEst = clamp((px - positions[o]) / P.dt, -14.0, 14.0);
  let vyEst = clamp((py - positions[o + 1u]) / P.dt, -14.0, 14.0);
  let vzEst = clamp((pz - positions[o + 2u]) / P.dt, -14.0, 14.0);
  let dragK = m * 2.2;
  gx -= dragK * (P.windX - vxEst);
  gy -= dragK * (P.windY - vyEst);
  gz -= dragK * (P.windZ - vzEst);

  // Interactive 3D grab spring
  if (P.grabActive != 0u) {
    let abx = P.grabTargetX - P.grabAnchorX;
    let aby = P.grabTargetY - P.grabAnchorY;
    let abz = P.grabTargetZ - P.grabAnchorZ;
    let abLenSq = abx * abx + aby * aby + abz * abz;
    var tSeg = 0.0;
    if (abLenSq > 1e-6) {
      tSeg = clamp(((px - P.grabAnchorX) * abx + (py - P.grabAnchorY) * aby + (pz - P.grabAnchorZ) * abz) / abLenSq, 0.0, 1.0);
    }
    let cxG = P.grabAnchorX + abx * tSeg;
    let cyG = P.grabAnchorY + aby * tSeg;
    let czG = P.grabAnchorZ + abz * tSeg;
    let gd = sqrt((px - cxG) * (px - cxG) + (py - cyG) * (py - cyG) + (pz - czG) * (pz - czG));
    if (gd < P.grabRadius) {
      let u = 1.0 - gd / max(1e-4, P.grabRadius);
      let rem = max(0.0, 1.0 - tSeg);
      let fall = u * u * (3.0 - 2.0 * u) * m * P.grabStiffness * rem;
      gx -= fall * abx;
      gy -= fall * aby;
      gz -= fall * abz;
    }
  }

  // Floor contact barrier
  if (P.floorStiffness > 0.0) {
    let fLoad = contactPotential(py - P.floorY, 0.006, P.floorStiffness);
    if (fLoad > 0.0) {
      gy -= fLoad;
      let fg = frictionGrad(px - positions[o], py - positions[o + 1u], pz - positions[o + 2u], 0.0, 1.0, 0.0, P.friction * fLoad, fEps);
      gx += fg.x; gy += fg.y; gz += fg.z;
    }
  }

  // Dynamic sphere / spike / projectile colliders
  let maxCols = min(P.colliderCount, ${MAX_UNIV_COLLIDERS}u);
  for (var ci = 0u; ci < maxCols; ci = ci + 1u) {
    let cBase = ci * 8u;
    let rad = colliders[cBase + 3u];
    if (rad <= 0.0) { continue; }
    let scx = colliders[cBase];
    let scy = colliders[cBase + 1u];
    let scz = colliders[cBase + 2u];
    let rx = px - scx;
    let ry = py - scy;
    let rz = pz - scz;
    let dist = sqrt(rx * rx + ry * ry + rz * rz);
    let safeGap = dist - rad;
    let load = contactPotential(safeGap, 0.008, colliders[cBase + 7u]);
    if (load > 0.0 && dist > 1e-6) {
      let invD = 1.0 / dist;
      let nx = rx * invD;
      let ny = ry * invD;
      let nz = rz * invD;
      gx -= load * nx;
      gy -= load * ny;
      gz -= load * nz;
      let fg = frictionGrad(
        (px - positions[o]) - colliders[cBase + 4u],
        (py - positions[o + 1u]) - colliders[cBase + 5u],
        (pz - positions[o + 2u]) - colliders[cBase + 6u],
        nx, ny, nz, P.friction * load, fEps,
      );
      gx += fg.x; gy += fg.y; gz += fg.z;
    }
  }

  // Incident membrane stretching triangles
  let mu = P.paramA * P.stiffScale;
  let ka = P.paramB * P.stiffScale;
  let bulk = ka + mu;
  let slope = (bulk * (1e-10 - 1.0) - mu) / 2e-10;
  let fPtrStart = topoU[P.offElemPtr + v];
  let fPtrEnd = topoU[P.offElemPtr + v + 1u];
  for (var fe = fPtrStart; fe < fPtrEnd; fe = fe + 1u) {
    let fIdx = topoU[P.offElemIdx + fe];
    let corner = topoU[P.offElemCorner + fe];
    let fi0 = topoU[P.offElems + fIdx * 3u] * 3u;
    let fi1 = topoU[P.offElems + fIdx * 3u + 1u] * 3u;
    let fi2 = topoU[P.offElems + fIdx * 3u + 2u] * 3u;

    let ax = candidate[fi1] - candidate[fi0];
    let ay = candidate[fi1 + 1u] - candidate[fi0 + 1u];
    let az = candidate[fi1 + 2u] - candidate[fi0 + 2u];
    let bx = candidate[fi2] - candidate[fi0];
    let by = candidate[fi2 + 1u] - candidate[fi0 + 1u];
    let bz = candidate[fi2 + 2u] - candidate[fi0 + 2u];

    let dmOff = P.offDmInv + fIdx * 4u;
    let dm00 = topoF[dmOff]; let dm10 = topoF[dmOff + 1u];
    let dm01 = topoF[dmOff + 2u]; let dm11 = topoF[dmOff + 3u];
    let area = topoF[P.offElemVolArea + fIdx];

    let f0x = ax * dm00 + bx * dm10;
    let f0y = ay * dm00 + by * dm10;
    let f0z = az * dm00 + bz * dm10;
    let f1x = ax * dm01 + bx * dm11;
    let f1y = ay * dm01 + by * dm11;
    let f1z = az * dm01 + bz * dm11;

    let cx = f0y * f1z - f0z * f1y;
    let cy = f0z * f1x - f0x * f1z;
    let cz = f0x * f1y - f0y * f1x;
    let det = cx * cx + cy * cy + cz * cz;
    let ratio = sqrt(max(det, 1e-20));
    let deriv = select((bulk * (ratio - 1.0) - mu) / (2.0 * ratio), slope, det < 1e-20);

    let f1cx = f1y * cz - f1z * cy;
    let f1cy = f1z * cx - f1x * cz;
    let f1cz = f1x * cy - f1y * cx;
    let cf0x = cy * f0z - cz * f0y;
    let cf0y = cz * f0x - cx * f0z;
    let cf0z = cx * f0y - cy * f0x;

    let p0x = area * (mu * f0x + 2.0 * deriv * f1cx);
    let p0y = area * (mu * f0y + 2.0 * deriv * f1cy);
    let p0z = area * (mu * f0z + 2.0 * deriv * f1cz);
    let p1x = area * (mu * f1x + 2.0 * deriv * cf0x);
    let p1y = area * (mu * f1y + 2.0 * deriv * cf0y);
    let p1z = area * (mu * f1z + 2.0 * deriv * cf0z);

    let g1x = p0x * dm00 + p1x * dm01;
    let g1y = p0y * dm00 + p1y * dm01;
    let g1z = p0z * dm00 + p1z * dm01;
    let g2x = p0x * dm10 + p1x * dm11;
    let g2y = p0y * dm10 + p1y * dm11;
    let g2z = p0z * dm10 + p1z * dm11;

    if (corner == 0u) {
      gx -= g1x + g2x; gy -= g1y + g2y; gz -= g1z + g2z;
    } else if (corner == 1u) {
      gx += g1x; gy += g1y; gz += g1z;
    } else {
      gx += g2x; gy += g2y; gz += g2z;
    }
  }

  // Incident curved-rest dihedral bending hinges (supports rest angle != 0 & plasticity)
  let hPtrStart = topoU[P.offVHingePtr + v];
  let hPtrEnd = topoU[P.offVHingePtr + v + 1u];
  for (var he = hPtrStart; he < hPtrEnd; he = he + 1u) {
    let hIdx = topoU[P.offVHingeIdx + he];
    let corner = topoU[P.offVHingeCorner + he];
    let hBase = P.offHinges + hIdx * 4u;
    let i0 = topoU[hBase] * 3u;
    let i1 = topoU[hBase + 1u] * 3u;
    let i2 = topoU[hBase + 2u] * 3u;
    let i3 = topoU[hBase + 3u] * 3u;

    let x0 = vec3<f32>(candidate[i0], candidate[i0 + 1u], candidate[i0 + 2u]);
    let x1 = vec3<f32>(candidate[i1], candidate[i1 + 1u], candidate[i1 + 2u]);
    let x2 = vec3<f32>(candidate[i2], candidate[i2 + 1u], candidate[i2 + 2u]);
    let x3 = vec3<f32>(candidate[i3], candidate[i3 + 1u], candidate[i3 + 2u]);

    let eVec = x3 - x2;
    let eSq = dot(eVec, eVec);
    let eLen = sqrt(eSq);
    if (eLen < 1e-7) { continue; }
    let eHat = eVec / eLen;

    let u1 = cross(eVec, x0 - x2);
    let u2 = cross(x1 - x2, eVec);
    let l1 = length(u1);
    let l2 = length(u2);
    if (l1 < 1e-8 || l2 < 1e-8) { continue; }

    let n1 = u1 / l1;
    let n2 = u2 / l2;
    let sinTheta = dot(cross(n1, n2), eHat);
    let cosTheta = dot(n1, n2);
    let theta = atan2(sinTheta, cosTheta);
    let restAng = topoF[P.offHingeRest + hIdx];
    let wH = topoF[P.offHingeWeight + hIdx] * P.stiffScale;
    let diff = wrapDelta(theta - restAng);
    let coeff = wH * diff;

    let g0 = n1 * (-(eLen / l1) * coeff);
    let g1 = n2 * (-(eLen / l2) * coeff);

    var gCorner = vec3<f32>(0.0);
    if (corner == 0u) {
      gCorner = g0;
    } else if (corner == 1u) {
      gCorner = g1;
    } else if (corner == 2u) {
      let w21 = dot(x3 - x0, eVec) / eSq;
      let w22 = dot(x3 - x1, eVec) / eSq;
      gCorner = -(g0 * w21 + g1 * w22);
    } else {
      let w31 = 1.0 - dot(x3 - x0, eVec) / eSq;
      let w32 = 1.0 - dot(x3 - x1, eVec) / eSq;
      gCorner = -(g0 * w31 + g1 * w32);
    }
    gx += gCorner.x; gy += gCorner.y; gz += gCorner.z;
  }

  grad[o] = gx; grad[o + 1u] = gy; grad[o + 2u] = gz;
}
`;

const ENERGY_GRAD_TET_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> topoF : array<f32>;
@group(0) @binding(3) var<storage, read> positions : array<f32>;
@group(0) @binding(4) var<storage, read> inertial : array<f32>;
@group(0) @binding(5) var<storage, read> candidate : array<f32>;
@group(0) @binding(6) var<storage, read> colliders : array<f32>;
@group(0) @binding(7) var<storage, read> extGrad : array<f32>;
@group(0) @binding(8) var<storage, read_write> grad : array<f32>;

${ENERGY_GRAD_SHARED_HELPERS}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;

  if (topoU[P.offPinMask + v] != 0u) {
    grad[o] = 0.0; grad[o + 1u] = 0.0; grad[o + 2u] = 0.0;
    return;
  }

  let m = topoF[P.offMass + v];
  let invDt2 = 1.0 / (P.dt * P.dt);
  let fEps = P.frictionEps * P.dt;
  let px = candidate[o]; let py = candidate[o + 1u]; let pz = candidate[o + 2u];

  var gx = m * (px - inertial[o]) * invDt2 + extGrad[o];
  var gy = m * (py - inertial[o + 1u]) * invDt2 + P.gravity * m + extGrad[o + 1u];
  var gz = m * (pz - inertial[o + 2u]) * invDt2 + extGrad[o + 2u];

  // Interactive 3D grab spring
  if (P.grabActive != 0u) {
    let abx = P.grabTargetX - P.grabAnchorX;
    let aby = P.grabTargetY - P.grabAnchorY;
    let abz = P.grabTargetZ - P.grabAnchorZ;
    let abLenSq = abx * abx + aby * aby + abz * abz;
    var tSeg = 0.0;
    if (abLenSq > 1e-6) {
      tSeg = clamp(((px - P.grabAnchorX) * abx + (py - P.grabAnchorY) * aby + (pz - P.grabAnchorZ) * abz) / abLenSq, 0.0, 1.0);
    }
    let cxG = P.grabAnchorX + abx * tSeg;
    let cyG = P.grabAnchorY + aby * tSeg;
    let czG = P.grabAnchorZ + abz * tSeg;
    let gd = sqrt((px - cxG) * (px - cxG) + (py - cyG) * (py - cyG) + (pz - czG) * (pz - czG));
    if (gd < P.grabRadius) {
      let u = 1.0 - gd / max(1e-4, P.grabRadius);
      let rem = max(0.0, 1.0 - tSeg);
      let fall = u * u * (3.0 - 2.0 * u) * m * P.grabStiffness * rem;
      gx -= fall * abx;
      gy -= fall * aby;
      gz -= fall * abz;
    }
  }

  // Floor contact barrier
  if (P.floorStiffness > 0.0) {
    let fLoad = contactPotential(py - P.floorY, 0.008, P.floorStiffness);
    if (fLoad > 0.0) {
      gy -= fLoad;
      let fg = frictionGrad(px - positions[o], py - positions[o + 1u], pz - positions[o + 2u], 0.0, 1.0, 0.0, P.friction * fLoad, fEps);
      gx += fg.x; gy += fg.y; gz += fg.z;
    }
  }

  // Sphere / projectile colliders
  let maxCols = min(P.colliderCount, ${MAX_UNIV_COLLIDERS}u);
  for (var ci = 0u; ci < maxCols; ci = ci + 1u) {
    let cBase = ci * 8u;
    let rad = colliders[cBase + 3u];
    if (rad <= 0.0) { continue; }
    let rx = px - colliders[cBase];
    let ry = py - colliders[cBase + 1u];
    let rz = pz - colliders[cBase + 2u];
    let dist = sqrt(rx * rx + ry * ry + rz * rz);
    let load = contactPotential(dist - rad, 0.008, colliders[cBase + 7u]);
    if (load > 0.0 && dist > 1e-6) {
      let invD = 1.0 / dist;
      let nx = rx * invD;
      let ny = ry * invD;
      let nz = rz * invD;
      gx -= load * nx; gy -= load * ny; gz -= load * nz;
      let fg = frictionGrad(
        (px - positions[o]) - colliders[cBase + 4u],
        (py - positions[o + 1u]) - colliders[cBase + 5u],
        (pz - positions[o + 2u]) - colliders[cBase + 6u],
        nx, ny, nz, P.friction * load, fEps,
      );
      gx += fg.x; gy += fg.y; gz += fg.z;
    }
  }

  // Incident Stable Neo-Hookean tetrahedra (atomic-free corner gather)
  let mu = P.paramA * P.stiffScale;
  let lam = P.paramB * P.stiffScale;
  let alpha = 1.0 + mu / max(1e-6, lam);
  let tPtrStart = topoU[P.offElemPtr + v];
  let tPtrEnd = topoU[P.offElemPtr + v + 1u];
  for (var te = tPtrStart; te < tPtrEnd; te = te + 1u) {
    let tIdx = topoU[P.offElemIdx + te];
    let corner = topoU[P.offElemCorner + te];
    let tBase = P.offElems + tIdx * 4u;
    let i0 = topoU[tBase] * 3u;
    let i1 = topoU[tBase + 1u] * 3u;
    let i2 = topoU[tBase + 2u] * 3u;
    let i3 = topoU[tBase + 3u] * 3u;

    let x0 = vec3<f32>(candidate[i0], candidate[i0 + 1u], candidate[i0 + 2u]);
    let c0 = vec3<f32>(candidate[i1], candidate[i1 + 1u], candidate[i1 + 2u]) - x0;
    let c1 = vec3<f32>(candidate[i2], candidate[i2 + 1u], candidate[i2 + 2u]) - x0;
    let c2 = vec3<f32>(candidate[i3], candidate[i3 + 1u], candidate[i3 + 2u]) - x0;

    let dOff = P.offDmInv + tIdx * 9u;
    let d00 = topoF[dOff]; let d10 = topoF[dOff + 1u]; let d20 = topoF[dOff + 2u];
    let d01 = topoF[dOff + 3u]; let d11 = topoF[dOff + 4u]; let d21 = topoF[dOff + 5u];
    let d02 = topoF[dOff + 6u]; let d12 = topoF[dOff + 7u]; let d22 = topoF[dOff + 8u];
    let vol = topoF[P.offElemVolArea + tIdx];

    let f0 = c0 * d00 + c1 * d10 + c2 * d20;
    let f1 = c0 * d01 + c1 * d11 + c2 * d21;
    let f2 = c0 * d02 + c1 * d12 + c2 * d22;

    let cof0 = cross(f1, f2);
    let cof1 = cross(f2, f0);
    let cof2 = cross(f0, f1);
    let J = dot(f0, cof0);
    let sJ = lam * (J - alpha);

    let p0 = f0 * mu + cof0 * sJ;
    let p1 = f1 * mu + cof1 * sJ;
    let p2 = f2 * mu + cof2 * sJ;

    let g1 = (p0 * d00 + p1 * d01 + p2 * d02) * vol;
    let g2 = (p0 * d10 + p1 * d11 + p2 * d12) * vol;
    let g3 = (p0 * d20 + p1 * d21 + p2 * d22) * vol;

    if (corner == 1u) {
      gx += g1.x; gy += g1.y; gz += g1.z;
    } else if (corner == 2u) {
      gx += g2.x; gy += g2.y; gz += g2.z;
    } else if (corner == 3u) {
      gx += g3.x; gy += g3.y; gz += g3.z;
    } else {
      gx -= g1.x + g2.x + g3.x;
      gy -= g1.y + g2.y + g3.y;
      gz -= g1.z + g2.z + g3.z;
    }
  }

  grad[o] = gx; grad[o + 1u] = gy; grad[o + 2u] = gz;
}
`;

const UNIV_GRAD_RMS_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> grad : array<f32>;
@group(0) @binding(3) var<storage, read_write> reduceBuf : array<f32>;

var<workgroup> wgSq : array<f32, 64>;
var<workgroup> wgCnt : array<u32, 64>;

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) lid : u32) {
  var localMax = 0.0;
  for (var v = lid; v < P.vertexCount; v = v + 64u) {
    if (topoU[P.offPinMask + v] != 0u) { continue; }
    let o = v * 3u;
    localMax = max(localMax, max(abs(grad[o]), max(abs(grad[o + 1u]), abs(grad[o + 2u]))));
  }
  wgSq[lid] = localMax;
  workgroupBarrier();

  for (var stride = 32u; stride > 0u; stride = stride >> 1u) {
    if (lid < stride) { wgSq[lid] = max(wgSq[lid], wgSq[lid + stride]); }
    workgroupBarrier();
  }
  let peak = wgSq[0];
  let safePeak = select(1.0, peak, peak > 0.0);
  workgroupBarrier();

  var localSq = 0.0;
  var localCnt = 0u;
  for (var v = lid; v < P.vertexCount; v = v + 64u) {
    if (topoU[P.offPinMask + v] != 0u) { continue; }
    let o = v * 3u;
    let x0 = grad[o] / safePeak;
    let x1 = grad[o + 1u] / safePeak;
    let x2 = grad[o + 2u] / safePeak;
    localSq += x0 * x0 + x1 * x1 + x2 * x2;
    localCnt += 3u;
  }
  wgSq[lid] = localSq;
  wgCnt[lid] = localCnt;
  workgroupBarrier();

  for (var stride = 32u; stride > 0u; stride = stride >> 1u) {
    if (lid < stride) {
      wgSq[lid] += wgSq[lid + stride];
      wgCnt[lid] += wgCnt[lid + stride];
    }
    workgroupBarrier();
  }
  if (lid == 0u) {
    let meanSq = max(1e-30, wgSq[0] / max(1.0, f32(wgCnt[0])));
    reduceBuf[0] = max(1e-12, peak * sqrt(meanSq));
  }
}
`;

function buildNnEncodeWgsl(useF16: boolean): string {
  const header = useF16 ? 'enable f16;\n' : '';
  const wType = useF16 ? 'f16' : 'f32';
  return /* wgsl */ `${header}${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> weights : array<${wType}>;
@group(0) @binding(3) var<storage, read> grad : array<f32>;
@group(0) @binding(4) var<storage, read> historyBuf : array<f32>;
@group(0) @binding(5) var<storage, read> reduceBuf : array<f32>;
@group(0) @binding(6) var<storage, read_write> normHidden : array<f32>;
@group(0) @binding(7) var<storage, read_write> hiddenA : array<f32>;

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

  var feat : array<f32, 9>;
  if (masked) {
    for (var k = 0u; k < 9u; k = k + 1u) { feat[k] = 0.0; }
  } else {
    feat[0] = 10.0 * tanh((grad[o3] * invRms) * 0.1);
    feat[1] = 10.0 * tanh((grad[o3 + 1u] * invRms) * 0.1);
    feat[2] = 10.0 * tanh((grad[o3 + 2u] * invRms) * 0.1);
    feat[3] = 10.0 * tanh((historyBuf[o3] * invRms) * 0.1);
    feat[4] = 10.0 * tanh((historyBuf[o3 + 1u] * invRms) * 0.1);
    feat[5] = 10.0 * tanh((historyBuf[o3 + 2u] * invRms) * 0.1);
    feat[6] = 10.0 * tanh((historyBuf[histOffset + o3] / s0) * 0.1);
    feat[7] = 10.0 * tanh((historyBuf[histOffset + o3 + 1u] / s1) * 0.1);
    feat[8] = 10.0 * tanh((historyBuf[histOffset + o3 + 2u] / s2) * 0.1);
  }

  var tmp : array<f32, 96>;
  let w0 = ${NEDO_OFFSETS.inputEncW0}u;
  let b0 = ${NEDO_OFFSETS.inputEncB0}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var sum = f32(weights[b0 + o]);
    let row = w0 + o * 9u;
    for (var i = 0u; i < 9u; i = i + 1u) {
      sum += f32(weights[row + i]) * feat[i];
    }
    tmp[o] = silu(sum);
  }

  let vBase = v * 96u;
  let w2 = ${NEDO_OFFSETS.inputEncW2}u;
  let b2 = ${NEDO_OFFSETS.inputEncB2}u;
  var mean = 0.0;
  var hTmp : array<f32, 96>;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var sum = f32(weights[b2 + o]);
    let row = w2 + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      sum += f32(weights[row + i]) * tmp[i];
    }
    hTmp[o] = sum;
    hiddenA[vBase + o] = sum;
    mean += sum;
  }
  mean /= 96.0;

  var vari = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let d = hTmp[o] - mean;
    vari += d * d;
  }
  let invStd = inverseSqrt(vari / 96.0 + 1e-5);
  let nw = ${NEDO_OFFSETS.norm1W}u;
  let nb = ${NEDO_OFFSETS.norm1B}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    normHidden[vBase + o] = (hTmp[o] - mean) * invStd * f32(weights[nw + o]) + f32(weights[nb + o]);
  }
}
`;
}

function buildNnGraphMlpWgsl(useF16: boolean): string {
  const header = useF16 ? 'enable f16;\n' : '';
  const wType = useF16 ? 'f16' : 'f32';
  return /* wgsl */ `${header}${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> weights : array<${wType}>;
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

  var scratch : array<f32, 96>;
  var x : array<f32, 96>;

  let rStart = topoU[P.offGraphRow + v];
  let rEnd = topoU[P.offGraphRow + v + 1u];
  let invDeg = 1.0 / max(1.0, f32(rEnd - rStart));
  for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] = 0.0; }
  for (var e = rStart; e < rEnd; e = e + 1u) {
    let nbBase = topoU[P.offGraphNb + e] * 96u;
    for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] += normHidden[nbBase + d]; }
  }
  for (var d = 0u; d < 96u; d = d + 1u) { scratch[d] *= invDeg; }

  let vBase = v * 96u;
  let projW = ${NEDO_OFFSETS.projW}u;
  let projB = ${NEDO_OFFSETS.projB}u;
  var mean = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = f32(weights[projB + o]);
    let row = projW + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += f32(weights[row + i]) * scratch[i]; }
    let xv = hiddenA[vBase + o] + s;
    x[o] = xv;
    mean += xv;
  }
  mean /= 96.0;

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
    scratch[o] = (x[o] - mean) * invStd2 * f32(weights[n2W + o]) + f32(weights[n2B + o]);
    x[o] += f32(weights[mlpB2 + o]);
  }

  let mlpW0 = ${NEDO_OFFSETS.mlpW0}u;
  let mlpB0 = ${NEDO_OFFSETS.mlpB0}u;
  for (var m = 0u; m < 384u; m = m + 1u) {
    var s = f32(weights[mlpB0 + m]);
    let row = mlpW0 + m * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += f32(weights[row + i]) * scratch[i]; }
    let act = gelu(s);
    for (var o = 0u; o < 96u; o = o + 1u) {
      x[o] += f32(weights[mlpW2 + o * 384u + m]) * act;
    }
  }

  mean = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    hiddenA[vBase + o] = x[o];
    mean += x[o];
  }
  mean /= 96.0;

  vari = 0.0;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let d = x[o] - mean;
    vari += d * d;
  }
  let invStdOut = inverseSqrt(vari / 96.0 + 1e-5);
  let onW = ${NEDO_OFFSETS.outNormW}u;
  let onB = ${NEDO_OFFSETS.outNormB}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    let hv = (x[o] - mean) * invStdOut * f32(weights[onW + o]) + f32(weights[onB + o]);
    scratch[o] = hv;
    hiddenB[vBase + o] = hv;
  }

  let dW0 = ${NEDO_OFFSETS.dirW0}u;
  let dB0 = ${NEDO_OFFSETS.dirB0}u;
  let dW2 = ${NEDO_OFFSETS.dirW2}u;
  let dB2 = ${NEDO_OFFSETS.dirB2}u;
  for (var o = 0u; o < 96u; o = o + 1u) {
    var s = f32(weights[dB0 + o]);
    let row = dW0 + o * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += f32(weights[row + i]) * scratch[i]; }
    x[o] = silu(s);
  }
  let o3 = v * 3u;
  for (var k = 0u; k < 3u; k = k + 1u) {
    var s = f32(weights[dB2 + k]);
    let row = dW2 + k * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) { s += f32(weights[row + i]) * x[i]; }
    dirBuf[o3 + k] = tanh(s);
  }
}
`;
}

function buildNnGlobalScaleWgsl(useF16: boolean): string {
  const header = useF16 ? 'enable f16;\n' : '';
  const wType = useF16 ? 'f16' : 'f32';
  return /* wgsl */ `${header}${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> weights : array<${wType}>;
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
  var s0 = f32(weights[sB0 + d]);
  let row0 = sW0 + d * 96u;
  for (var i = 0u; i < 96u; i = i + 1u) {
    s0 += f32(weights[row0 + i]) * wgMean[i];
  }
  wgS0[d] = silu(s0);
  workgroupBarrier();

  if (d < 3u) {
    let sW2 = ${NEDO_OFFSETS.scaleW2}u;
    let sB2 = ${NEDO_OFFSETS.scaleB2}u;
    var s2 = f32(weights[sB2 + d]);
    let row2 = sW2 + d * 96u;
    for (var i = 0u; i < 96u; i = i + 1u) {
      s2 += f32(weights[row2 + i]) * wgS0[i];
    }
    let ctrl = 2.0 * tanh(s2 * 0.5) - 1.0;
    reduceBuf[1u + d] = clamp(reduceBuf[1u + d] + ctrl, P.minLogScale, P.maxLogScale);
  }
}
`;
}

const UNIV_NN_APPLY_UPDATE_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> pinTargets : array<f32>;
@group(0) @binding(3) var<storage, read> grad : array<f32>;
@group(0) @binding(4) var<storage, read> dirBuf : array<f32>;
@group(0) @binding(5) var<storage, read> reduceBuf : array<f32>;
@group(0) @binding(6) var<storage, read_write> candidate : array<f32>;
@group(0) @binding(7) var<storage, read_write> historyBuf : array<f32>;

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
    historyBuf[o] = 0.0; historyBuf[o + 1u] = 0.0; historyBuf[o + 2u] = 0.0;
    historyBuf[histOffset + o] = 0.0; historyBuf[histOffset + o + 1u] = 0.0; historyBuf[histOffset + o + 2u] = 0.0;
    return;
  }

  let sx = exp(reduceBuf[1]);
  let sy = exp(reduceBuf[2]);
  let sz = exp(reduceBuf[3]);
  let lim = P.maxStepClamp;
  let ux = clamp(sx * dirBuf[o], -lim, lim);
  let uy = clamp(sy * dirBuf[o + 1u], -lim, lim);
  let uz = clamp(sz * dirBuf[o + 2u], -lim, lim);

  candidate[o] = candidate[o] + ux;
  candidate[o + 1u] = candidate[o + 1u] + uy;
  candidate[o + 2u] = candidate[o + 2u] + uz;

  historyBuf[o] = grad[o];
  historyBuf[o + 1u] = grad[o + 1u];
  historyBuf[o + 2u] = grad[o + 2u];
  historyBuf[histOffset + o] = ux;
  historyBuf[histOffset + o + 1u] = uy;
  historyBuf[histOffset + o + 2u] = uz;
}
`;

const UNIV_FINISH_WGSL = /* wgsl */ `
${UNIV_SIM_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> P : UnivSimParams;
@group(0) @binding(1) var<storage, read> topoU : array<u32>;
@group(0) @binding(2) var<storage, read> pinTargets : array<f32>;
@group(0) @binding(3) var<storage, read> candidate : array<f32>;
@group(0) @binding(4) var<storage, read_write> positions : array<f32>;
@group(0) @binding(5) var<storage, read_write> velocity : array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let v = gid.x;
  if (v >= P.vertexCount) { return; }
  let o = v * 3u;
  if (topoU[P.offPinMask + v] != 0u) {
    let tx = pinTargets[o];
    let ty = pinTargets[o + 1u];
    let tz = pinTargets[o + 2u];
    positions[o] = tx; positions[o + 1u] = ty; positions[o + 2u] = tz;
    velocity[o] = 0.0; velocity[o + 1u] = 0.0; velocity[o + 2u] = 0.0;
    return;
  }

  let cx = candidate[o];
  let cy = max(P.floorY + 0.002, candidate[o + 1u]);
  let cz = candidate[o + 2u];
  let invDt = 1.0 / P.dt;
  velocity[o] = clamp((cx - positions[o]) * invDt, -9.0, 9.0);
  velocity[o + 1u] = clamp((cy - positions[o + 1u]) * invDt, -9.0, 9.0);
  velocity[o + 2u] = clamp((cz - positions[o + 2u]) * invDt, -9.0, 9.0);
  positions[o] = cx;
  positions[o + 1u] = cy;
  positions[o + 2u] = cz;
}
`;

// ============================================================================
// Pipeline Compilation & Caching (Per GPUDevice, With Safe FP16->FP32 Fallback)
// ============================================================================

interface CachedUnivPipelines {
  readonly precision: 'fp16' | 'fp32';
  readonly pPrepare: GpuComputePipelineLike;
  readonly pEnergyShell: GpuComputePipelineLike;
  readonly pEnergyTet: GpuComputePipelineLike;
  readonly pGradRms: GpuComputePipelineLike;
  readonly pNnEncode: GpuComputePipelineLike;
  readonly pNnGraphMlp: GpuComputePipelineLike;
  readonly pNnGlobalScale: GpuComputePipelineLike;
  readonly pNnApplyUpdate: GpuComputePipelineLike;
  readonly pFinish: GpuComputePipelineLike;
}

const univPipelinesByDevice = new WeakMap<GpuDeviceLike, Promise<CachedUnivPipelines>>();

async function compilePipelineChecked(device: GpuDeviceLike, code: string): Promise<GpuComputePipelineLike | null> {
  device.pushErrorScope?.('validation');
  const mod = device.createShaderModule({ code });
  if (mod.getCompilationInfo) {
    const info = await mod.getCompilationInfo();
    const hasError = info.messages.some((m) => m.type === 'error');
    if (hasError) {
      await device.popErrorScope?.();
      return null;
    }
  }
  const pipe = device.createComputePipeline({
    layout: 'auto',
    compute: { module: mod, entryPoint: 'main' },
  });
  const err = await device.popErrorScope?.();
  if (err) return null;
  return pipe;
}

// DEBT: D3D11 on NVIDIA Turing emulates scalar `f16 -> f32` casts inside nested
// 384-wide MLP loops ~100x slower than native FP32 storage buffers. Keep the
// validated FP16 path intact behind an explicit opt-in flag (`allowF16 = false`)
// until Chrome/Dawn exposes native subgroup cooperative-matrix FP16 on Windows.
async function getUniversalPipelines(
  device: GpuDeviceLike,
  supportsF16: boolean,
  allowF16 = false,
): Promise<CachedUnivPipelines> {
  const cached = univPipelinesByDevice.get(device);
  if (cached) return cached;

  const promise = (async (): Promise<CachedUnivPipelines> => {
    const mk = (code: string) =>
      device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
      });

    const pPrepare = mk(UNIV_PREPARE_WGSL);
    const pEnergyShell = mk(ENERGY_GRAD_UNIVERSAL_SHELL_WGSL);
    const pEnergyTet = mk(ENERGY_GRAD_TET_WGSL);
    const pGradRms = mk(UNIV_GRAD_RMS_WGSL);
    const pNnApplyUpdate = mk(UNIV_NN_APPLY_UPDATE_WGSL);
    const pFinish = mk(UNIV_FINISH_WGSL);

    if (supportsF16 && allowF16) {
      const f16Enc = await compilePipelineChecked(device, buildNnEncodeWgsl(true));
      const f16Mlp = f16Enc ? await compilePipelineChecked(device, buildNnGraphMlpWgsl(true)) : null;
      const f16Scale = f16Mlp ? await compilePipelineChecked(device, buildNnGlobalScaleWgsl(true)) : null;
      if (f16Enc && f16Mlp && f16Scale) {
        return {
          precision: 'fp16',
          pPrepare,
          pEnergyShell,
          pEnergyTet,
          pGradRms,
          pNnEncode: f16Enc,
          pNnGraphMlp: f16Mlp,
          pNnGlobalScale: f16Scale,
          pNnApplyUpdate,
          pFinish,
        };
      }
    }

    return {
      precision: 'fp32',
      pPrepare,
      pEnergyShell,
      pEnergyTet,
      pGradRms,
      pNnEncode: mk(buildNnEncodeWgsl(false)),
      pNnGraphMlp: mk(buildNnGraphMlpWgsl(false)),
      pNnGlobalScale: mk(buildNnGlobalScaleWgsl(false)),
      pNnApplyUpdate,
      pFinish,
    };
  })();

  univPipelinesByDevice.set(device, promise);
  return promise;
}

// ============================================================================
// NedoUniversalSolver Class
// ============================================================================
// Drives both volumetric tetrahedral soft bodies and universal curved/tearable
// shells through WebGPU (or synchronous CPU fallback) using one checkpoint.
// ============================================================================

interface CpuUnivState {
  positions: Float32Array;
  prevPositions: Float32Array;
  velocity: Float32Array;
  inertial: Float32Array;
  candidate: Float32Array;
  gradient: Float32Array;
  lastGrad: Float32Array;
  lastUpdate: Float32Array;
  logScale: Float32Array;
  scratchNorm: Float32Array;
  scratchHiddenA: Float32Array;
  scratchHiddenB: Float32Array;
  scratchDir: Float32Array;
  extGrad: Float32Array;
}

function createCpuUnivState(restPositions: Float32Array): CpuUnivState {
  const n = Math.floor(restPositions.length / 3);
  const logInit = Math.log(NEDO_INITIAL_SCALE);
  return {
    positions: new Float32Array(restPositions),
    prevPositions: new Float32Array(restPositions),
    velocity: new Float32Array(n * 3),
    inertial: new Float32Array(restPositions),
    candidate: new Float32Array(restPositions),
    gradient: new Float32Array(n * 3),
    lastGrad: new Float32Array(n * 3),
    lastUpdate: new Float32Array(n * 3),
    logScale: new Float32Array([logInit, logInit, logInit]),
    scratchNorm: new Float32Array(n * NEDO_WIDTH),
    scratchHiddenA: new Float32Array(n * NEDO_WIDTH),
    scratchHiddenB: new Float32Array(n * NEDO_WIDTH),
    scratchDir: new Float32Array(n * 3),
    extGrad: new Float32Array(n * 3),
  };
}

export class NedoUniversalSolver {
  public readonly mode: UniversalSimMode;
  private shellTopo: NedoTopology | null;
  private hingeRestAngles: Float32Array;
  private uniqueEdges: Uint32Array;
  private tetTopo: NedoTetTopology | null;
  private readonly weights: NedoWeights;

  private readonly pinTargets: Float32Array;
  private latestPositions: Float32Array;
  private cpuState: CpuUnivState;
  private cpuScratch6: Float32Array;

  // Dynamic WebGPU device & per-topology GPU buffers.
  private device: GpuDeviceLike | null = null;
  private pipes: CachedUnivPipelines | null = null;
  private adapterLabel = 'CPU fallback';
  private precision: 'fp16' | 'fp32' = 'fp32';

  private uniformBuf: GpuBufferLike | null = null;
  private weightsBuf: GpuBufferLike | null = null;
  private topoUBuf: GpuBufferLike | null = null;
  private topoFBuf: GpuBufferLike | null = null;
  private pinTargetsBuf: GpuBufferLike | null = null;
  private posBuf: GpuBufferLike | null = null;
  private velBuf: GpuBufferLike | null = null;
  private inertialBuf: GpuBufferLike | null = null;
  private candidateBuf: GpuBufferLike | null = null;
  private gradBuf: GpuBufferLike | null = null;
  private extGradBuf: GpuBufferLike | null = null;
  private historyBuf: GpuBufferLike | null = null;
  private reduceBuf: GpuBufferLike | null = null;
  private normHiddenBuf: GpuBufferLike | null = null;
  private hiddenABuf: GpuBufferLike | null = null;
  private hiddenBBuf: GpuBufferLike | null = null;
  private dirBuf: GpuBufferLike | null = null;
  private collidersBuf: GpuBufferLike | null = null;
  private readPosStaging: [GpuBufferLike | null, GpuBufferLike | null] = [null, null];
  private readReduceStaging: [GpuBufferLike | null, GpuBufferLike | null] = [null, null];
  private readbackPending: [boolean, boolean] = [false, false];
  private activeSlot = 0;

  // Uniform offsets inside `topoU` / `topoF`
  private uOffsets = {
    offPinMask: 0, offGraphRow: 0, offGraphNb: 0,
    offElemPtr: 0, offElemIdx: 0, offElemCorner: 0,
    offVHingePtr: 0, offVHingeIdx: 0, offVHingeCorner: 0,
    offElems: 0, offHinges: 0,
  };
  private fOffsets = {
    offMass: 0, offDmInv: 0, offElemVolArea: 0,
    offHingeWeight: 0, offHingeRest: 0,
  };

  private bgPrepare: object | null = null;
  private bgEnergy: object | null = null;
  private bgGradRms: object | null = null;
  private bgNnEncode: object | null = null;
  private bgNnGraphMlp: object | null = null;
  private bgNnGlobalScale: object | null = null;
  private bgNnApplyUpdate: object | null = null;
  private bgFinish: object | null = null;

  private readonly colliderStaging = new Float32Array(MAX_UNIV_COLLIDERS * 8);
  private readonly simParamData = new ArrayBuffer(192);
  private readonly simParamU32 = new Uint32Array(this.simParamData);
  private readonly simParamF32 = new Float32Array(this.simParamData);

  private activeDatPairs: ActiveDatPair[] = [];
  // Lazily allocated ST-kNN temporal cache state (rebuilt on topology change, reset on teleport).
  private stKnnState: StKnnContactState | null = null;
  private readbackGen = 0;
  private lastTelemetry: NedoUniversalTelemetry;
  private disposed = false;

  private constructor(
    mode: UniversalSimMode,
    shellTopo: NedoTopology | null,
    hingeRestAngles: Float32Array | null,
    tetTopo: NedoTetTopology | null,
    weights: NedoWeights,
    restPositions: Float32Array,
  ) {
    this.mode = mode;
    this.shellTopo = shellTopo;
    this.hingeRestAngles = hingeRestAngles ?? new Float32Array(0);
    this.uniqueEdges = shellTopo ? extractUniqueMeshEdges(shellTopo.faces) : new Uint32Array(0);
    this.tetTopo = tetTopo;
    this.weights = weights;

    this.pinTargets = new Float32Array(restPositions);
    this.latestPositions = new Float32Array(restPositions);
    this.cpuState = createCpuUnivState(restPositions);
    this.cpuScratch6 = new Float32Array(6);

    const vCount = mode === 'tet' ? tetTopo!.vertexCount : shellTopo!.vertexCount;
    this.lastTelemetry = {
      backend: 'cpu-fallback',
      precision: 'fp32',
      adapterLabel: 'CPU fallback',
      mode,
      vertexCount: vCount,
      triCount: shellTopo ? shellTopo.faceCount : 0,
      tetCount: tetTopo ? tetTopo.tetCount : 0,
      iterations: 10,
      gradRms: 0,
      stepMs: 0,
      collisionMode: 'spatial-hash',
      collisionMs: 0,
      hashPassRan: false,
      vtContacts: 0,
      eeContacts: 0,
      datClamps: 0,
      invertedTets: tetTopo ? countInvertedTets(restPositions, tetTopo.tets) : 0,
    };
  }

  /** Creates a universal solver for a shell topology (multi-layer cloth, tearing, shatter, plasticity, recovery). */
  public static async createShell(
    topo: NedoTopology,
    hingeRestAngles: Float32Array,
    restPositions: Float32Array,
    weights: NedoWeights,
    preferGpu = true,
  ): Promise<NedoUniversalSolver> {
    const solver = new NedoUniversalSolver('shell', topo, hingeRestAngles, null, weights, restPositions);
    if (preferGpu) await solver.initWebGpu();
    return solver;
  }

  /** Creates a universal solver for a volumetric 3D tetrahedral mesh (Stable Neo-Hookean). */
  public static async createTet(
    tetTopo: NedoTetTopology,
    restPositions: Float32Array,
    weights: NedoWeights,
    preferGpu = true,
  ): Promise<NedoUniversalSolver> {
    const solver = new NedoUniversalSolver('tet', null, null, tetTopo, weights, restPositions);
    if (preferGpu) await solver.initWebGpu();
    return solver;
  }

  /** Synchronously creates a CPU-only universal solver (ideal for deterministic Vitest runs). */
  public static createCpuOnly(
    spec:
      | { readonly mode: 'shell'; readonly topo: NedoTopology; readonly hingeRestAngles: Float32Array }
      | { readonly mode: 'tet'; readonly tetTopo: NedoTetTopology },
    restPositions: Float32Array,
    weights: NedoWeights,
  ): NedoUniversalSolver {
    if (spec.mode === 'tet') {
      return new NedoUniversalSolver('tet', null, null, spec.tetTopo, weights, restPositions);
    }
    return new NedoUniversalSolver('shell', spec.topo, spec.hingeRestAngles, null, weights, restPositions);
  }

  private async initWebGpu(): Promise<void> {
    try {
      const acquired = await acquireNedoGpuDevice();
      if (!acquired || this.disposed) return;
      const pipes = await getUniversalPipelines(acquired.device, acquired.supportsF16);
      if (this.disposed) return;

      this.device = acquired.device;
      this.pipes = pipes;
      this.adapterLabel = acquired.adapterLabel;
      this.precision = pipes.precision;

      this.allocateStaticAndTopologyGpuBuffers();
      this.lastTelemetry = {
        ...this.lastTelemetry,
        backend: 'webgpu',
        precision: this.precision,
        adapterLabel: this.adapterLabel,
      };
    } catch {
      this.device = null;
      this.pipes = null;
    }
  }

  private createUploadedBuf(data: ArrayBufferView, usage: number): GpuBufferLike {
    const alignedSize = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
    const buf = this.device!.createBuffer({ size: alignedSize, usage: usage | GPU_BUFFER_USAGE.COPY_DST });
    this.device!.queue.writeBuffer(buf, 0, data);
    return buf;
  }

  private destroyDynamicBuffers(): void {
    const bufs = [
      this.topoUBuf, this.topoFBuf, this.pinTargetsBuf, this.posBuf, this.velBuf,
      this.inertialBuf, this.candidateBuf, this.gradBuf, this.extGradBuf,
      this.historyBuf, this.reduceBuf, this.normHiddenBuf, this.hiddenABuf,
      this.hiddenBBuf, this.dirBuf, this.readPosStaging[0], this.readPosStaging[1],
      this.readReduceStaging[0], this.readReduceStaging[1],
    ];
    for (const b of bufs) b?.destroy();
    this.readbackPending = [false, false];
  }

  private allocateStaticAndTopologyGpuBuffers(): void {
    if (!this.device || !this.pipes) return;
    const device = this.device;

    if (!this.uniformBuf) {
      this.uniformBuf = device.createBuffer({
        size: 192,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
      });
    }
    if (!this.collidersBuf) {
      this.collidersBuf = device.createBuffer({
        size: MAX_UNIV_COLLIDERS * 8 * 4,
        usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST,
      });
    }
    if (!this.weightsBuf) {
      if (this.precision === 'fp16') {
        this.weightsBuf = this.createUploadedBuf(encodeFloat32ArrayToF16(this.weights.data), GPU_BUFFER_USAGE.STORAGE);
      } else {
        this.weightsBuf = this.createUploadedBuf(this.weights.data, GPU_BUFFER_USAGE.STORAGE);
      }
    }

    this.destroyDynamicBuffers();

    const vCount = this.mode === 'tet' ? this.tetTopo!.vertexCount : this.shellTopo!.vertexCount;
    const topoArraysU: Uint32Array[] = [];
    const topoArraysF: Float32Array[] = [];

    if (this.mode === 'tet') {
      const t = this.tetTopo!;
      topoArraysU.push(
        t.pinMask, t.graphRowPtr, t.graphNeighbors,
        t.vTetPtr, t.vTetIdx, t.vTetCorner,
        new Uint32Array([0]), new Uint32Array(0), new Uint32Array(0),
        t.tets, new Uint32Array(0),
      );
      topoArraysF.push(t.vertexMass, t.dmInverse, t.tetVolume, new Float32Array(0), new Float32Array(0));
    } else {
      const s = this.shellTopo!;
      topoArraysU.push(
        s.pinMask, s.graphRowPtr, s.graphNeighbors,
        s.vFacePtr, s.vFaceIdx, s.vFaceCorner,
        s.vHingePtr, s.vHingeIdx, s.vHingeCorner,
        s.faces, s.hinges,
      );
      topoArraysF.push(s.vertexMass, s.dmInverse, s.faceArea, s.hingeWeight, this.hingeRestAngles);
    }

    let uCursor = 0;
    const uOffsetsList = topoArraysU.map((a) => { const o = uCursor; uCursor += a.length; return o; });
    const packedU = new Uint32Array(Math.max(16, uCursor));
    topoArraysU.forEach((a, idx) => packedU.set(a, uOffsetsList[idx]));
    this.uOffsets = {
      offPinMask: uOffsetsList[0],
      offGraphRow: uOffsetsList[1],
      offGraphNb: uOffsetsList[2],
      offElemPtr: uOffsetsList[3],
      offElemIdx: uOffsetsList[4],
      offElemCorner: uOffsetsList[5],
      offVHingePtr: uOffsetsList[6],
      offVHingeIdx: uOffsetsList[7],
      offVHingeCorner: uOffsetsList[8],
      offElems: uOffsetsList[9],
      offHinges: uOffsetsList[10],
    };

    let fCursor = 0;
    const fOffsetsList = topoArraysF.map((a) => { const o = fCursor; fCursor += a.length; return o; });
    const packedF = new Float32Array(Math.max(16, fCursor));
    topoArraysF.forEach((a, idx) => packedF.set(a, fOffsetsList[idx]));
    this.fOffsets = {
      offMass: fOffsetsList[0],
      offDmInv: fOffsetsList[1],
      offElemVolArea: fOffsetsList[2],
      offHingeWeight: fOffsetsList[3],
      offHingeRest: fOffsetsList[4],
    };

    this.topoUBuf = this.createUploadedBuf(packedU, GPU_BUFFER_USAGE.STORAGE);
    this.topoFBuf = this.createUploadedBuf(packedF, GPU_BUFFER_USAGE.STORAGE);
    this.pinTargetsBuf = this.createUploadedBuf(this.pinTargets, GPU_BUFFER_USAGE.STORAGE);
    this.posBuf = this.createUploadedBuf(this.cpuState.positions, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC);
    this.velBuf = this.createUploadedBuf(this.cpuState.velocity, GPU_BUFFER_USAGE.STORAGE);
    this.inertialBuf = device.createBuffer({ size: Math.max(16, vCount * 12), usage: GPU_BUFFER_USAGE.STORAGE });
    this.candidateBuf = device.createBuffer({ size: Math.max(16, vCount * 12), usage: GPU_BUFFER_USAGE.STORAGE });
    this.gradBuf = device.createBuffer({ size: Math.max(16, vCount * 12), usage: GPU_BUFFER_USAGE.STORAGE });
    this.extGradBuf = device.createBuffer({ size: Math.max(16, vCount * 12), usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST });
    this.historyBuf = device.createBuffer({ size: Math.max(32, vCount * 24), usage: GPU_BUFFER_USAGE.STORAGE });
    this.reduceBuf = device.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC });
    this.normHiddenBuf = device.createBuffer({ size: Math.max(64, vCount * NEDO_WIDTH * 4), usage: GPU_BUFFER_USAGE.STORAGE });
    this.hiddenABuf = device.createBuffer({ size: Math.max(64, vCount * NEDO_WIDTH * 4), usage: GPU_BUFFER_USAGE.STORAGE });
    this.hiddenBBuf = device.createBuffer({ size: Math.max(64, vCount * NEDO_WIDTH * 4), usage: GPU_BUFFER_USAGE.STORAGE });
    this.dirBuf = device.createBuffer({ size: Math.max(16, vCount * 12), usage: GPU_BUFFER_USAGE.STORAGE });

    const posReadSize = Math.max(16, Math.ceil((vCount * 12) / 16) * 16);
    for (let s = 0; s < 2; s++) {
      this.readPosStaging[s] = device.createBuffer({ size: posReadSize, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST });
      this.readReduceStaging[s] = device.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST });
    }

    this.rebuildBindGroups();
  }

  private rebuildBindGroups(): void {
    const device = this.device!;
    const p = this.pipes!;
    const bg = (pipe: GpuComputePipelineLike, bufs: GpuBufferLike[]) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: bufs.map((b, binding) => ({ binding, resource: { buffer: b } })),
      });

    this.bgPrepare = bg(p.pPrepare, [
      this.uniformBuf!, this.topoUBuf!, this.pinTargetsBuf!, this.posBuf!,
      this.velBuf!, this.inertialBuf!, this.candidateBuf!, this.historyBuf!, this.reduceBuf!,
    ]);
    const ePipe = this.mode === 'tet' ? p.pEnergyTet : p.pEnergyShell;
    this.bgEnergy = bg(ePipe, [
      this.uniformBuf!, this.topoUBuf!, this.topoFBuf!, this.posBuf!,
      this.inertialBuf!, this.candidateBuf!, this.collidersBuf!, this.extGradBuf!, this.gradBuf!,
    ]);
    this.bgGradRms = bg(p.pGradRms, [this.uniformBuf!, this.topoUBuf!, this.gradBuf!, this.reduceBuf!]);
    this.bgNnEncode = bg(p.pNnEncode, [
      this.uniformBuf!, this.topoUBuf!, this.weightsBuf!, this.gradBuf!,
      this.historyBuf!, this.reduceBuf!, this.normHiddenBuf!, this.hiddenABuf!,
    ]);
    this.bgNnGraphMlp = bg(p.pNnGraphMlp, [
      this.uniformBuf!, this.topoUBuf!, this.weightsBuf!, this.normHiddenBuf!,
      this.hiddenABuf!, this.hiddenBBuf!, this.dirBuf!,
    ]);
    this.bgNnGlobalScale = bg(p.pNnGlobalScale, [
      this.uniformBuf!, this.weightsBuf!, this.hiddenBBuf!, this.reduceBuf!,
    ]);
    this.bgNnApplyUpdate = bg(p.pNnApplyUpdate, [
      this.uniformBuf!, this.topoUBuf!, this.pinTargetsBuf!, this.gradBuf!,
      this.dirBuf!, this.reduceBuf!, this.candidateBuf!, this.historyBuf!,
    ]);
    this.bgFinish = bg(p.pFinish, [
      this.uniformBuf!, this.topoUBuf!, this.pinTargetsBuf!, this.candidateBuf!, this.posBuf!, this.velBuf!,
    ]);
  }

  /** Replaces rest dihedral angles (e.g., reset on elastoplastic shell) and syncs to GPU. */
  public updateRestHingeAngles(nextAngles: Float32Array): void {
    this.hingeRestAngles.set(nextAngles);
    this.syncRestHingeAnglesToGpu();
  }

  /** Syncs mutated rest dihedral angles (from elastoplastic yield) to GPU `topoF`. */
  public syncRestHingeAnglesToGpu(): void {
    if (this.mode !== 'shell' || !this.device || !this.topoFBuf || this.hingeRestAngles.length === 0) return;
    this.device.queue.writeBuffer(this.topoFBuf, this.fOffsets.offHingeRest * 4, this.hingeRestAngles);
  }

  /** Replaces vertex positions, velocities, and pin targets cleanly (Reset / Drop / Flatten / Tangle). */
  public setPositions(positions: Float32Array, velocities?: Float32Array, pinTargets?: Float32Array): void {
    this.readbackGen++;
    this.cpuState.positions.set(positions);
    this.cpuState.prevPositions.set(positions);
    this.cpuState.candidate.set(positions);
    this.cpuState.inertial.set(positions);
    this.latestPositions.set(positions);
    if (velocities) this.cpuState.velocity.set(velocities);
    else this.cpuState.velocity.fill(0);
    if (pinTargets) this.pinTargets.set(pinTargets);
    if (this.stKnnState) resetStKnnContactState(this.stKnnState);

    if (this.device && this.posBuf && this.velBuf && this.pinTargetsBuf) {
      this.device.queue.writeBuffer(this.posBuf, 0, this.cpuState.positions);
      this.device.queue.writeBuffer(this.velBuf, 0, this.cpuState.velocity);
      if (pinTargets) this.device.queue.writeBuffer(this.pinTargetsBuf, 0, this.pinTargets);
    }
  }

  /** Updates elastic stiffness / Poisson / density on tetrahedral soft bodies cleanly. */
  public updateTetMaterial(override: Partial<NedoTetMaterial>): void {
    if (!this.tetTopo) return;
    this.tetTopo = {
      ...this.tetTopo,
      material: { ...this.tetTopo.material, ...override },
    };
  }

  /** Updates membrane / bending material parameters on shell meshes cleanly. */
  public updateShellMaterial(override: Partial<NedoMaterialConfig>): void {
    if (!this.shellTopo) return;
    this.shellTopo = {
      ...this.shellTopo,
      material: { ...this.shellTopo.material, ...override },
    };
  }

  /** Hot-swaps topology and state after live cloth tearing/puncturing adds boundary vertices. */
  public rebuildShellTopology(
    newTopo: NedoTopology,
    newHingeRestAngles: Float32Array,
    positions: Float32Array,
    velocities: Float32Array,
    pinTargets: Float32Array,
  ): void {
    this.readbackGen++;
    this.shellTopo = newTopo;
    this.hingeRestAngles = newHingeRestAngles;
    this.uniqueEdges = extractUniqueMeshEdges(newTopo.faces);
    this.stKnnState = null;

    this.pinTargets.set(pinTargets.subarray(0, this.pinTargets.length));
    const freshPinTargets = new Float32Array(pinTargets);
    (this as unknown as { pinTargets: Float32Array }).pinTargets = freshPinTargets;
    this.latestPositions = new Float32Array(positions);
    this.cpuState = createCpuUnivState(positions);
    this.cpuState.velocity.set(velocities);

    if (this.device && this.pipes) {
      this.allocateStaticAndTopologyGpuBuffers();
    }
    this.lastTelemetry = {
      ...this.lastTelemetry,
      vertexCount: newTopo.vertexCount,
      triCount: newTopo.faceCount,
    };
  }

  /** Returns the latest solved vertex positions (`3 * vertexCount` floats). */
  public getPositions(): Float32Array {
    return this.latestPositions;
  }

  /** Computes current vertex velocities estimate (`(pos - prevPos) / dt` on CPU state). */
  public getVelocities(): Float32Array {
    return this.cpuState.velocity;
  }

  /** Returns diagnostic counters for UI HUD and Playwright assertions. */
  public getTelemetry(): NedoUniversalTelemetry {
    return this.lastTelemetry;
  }

  /** Executes one physics frame across `iterations` NeDO GNN steps (GPU async readback or CPU sync). */
  public step(config: UniversalStepConfig = {}): void {
    if (this.disposed) return;

    const dt = config.dt ?? 1 / 60;
    const iterations = Math.max(1, Math.min(30, config.iterations ?? 10));
    const gravity = config.gravity ?? 9.81;
    const damping = config.damping ?? 0.992;
    const stiffnessScale = config.stiffnessScale ?? 1.0;
    const maxStepClamp = config.maxStepClamp ?? 0.04;
    const floorY = config.floorY ?? 0.0;
    const floorStiffness = config.floorStiffness ?? 2600;
    const colliders = config.colliders ?? [];

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const posNow = this.latestPositions;

    // 1. Evaluate dynamic VT/EE self-contact + stitch/cohesive bonds on current positions.
    this.cpuState.extGrad.fill(0);
    let vtContacts = 0;
    let eeContacts = 0;
    let datClamps = 0;
    let collisionMs = 0;
    let hashPassRan = false;
    const collisionMode: SelfContactMode = config.selfContact?.mode ?? 'spatial-hash';
    this.activeDatPairs = [];

    if (this.mode === 'shell' && this.shellTopo) {
      if (config.selfContact?.enabled) {
        const cStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (collisionMode === 'st-knn') {
          if (!this.stKnnState) {
            this.stKnnState = createStKnnContactState(
              this.shellTopo.vertexCount,
              this.shellTopo.faces,
              this.uniqueEdges,
            );
          }
          const stRes = evaluateStKnnContactAndFriction(
            this.stKnnState,
            posNow,
            this.cpuState.prevPositions,
            this.shellTopo.faces,
            this.uniqueEdges,
            {
              thickness: config.selfContact.thickness,
              stiffness: config.selfContact.stiffness,
              friction: config.selfContact.friction,
              frictionEps: config.selfContact.frictionEps,
              includeEdgeEdge: config.selfContact.includeEdgeEdge,
              hashStride: config.selfContact.hashStride ?? 2,
            },
            this.cpuState.extGrad,
          );
          vtContacts = stRes.vtContacts;
          eeContacts = stRes.eeContacts;
          hashPassRan = stRes.hashPassRan;
          this.activeDatPairs = stRes.pairs;
        } else {
          const contactRes = evaluateSelfContactAndFriction(
            posNow,
            this.cpuState.prevPositions,
            this.shellTopo.faces,
            this.uniqueEdges,
            {
              thickness: config.selfContact.thickness,
              stiffness: config.selfContact.stiffness,
              friction: config.selfContact.friction,
              frictionEps: config.selfContact.frictionEps,
              includeEdgeEdge: config.selfContact.includeEdgeEdge,
            },
            this.cpuState.extGrad,
          );
          vtContacts = contactRes.vtContacts;
          eeContacts = contactRes.eeContacts;
          hashPassRan = true;
          this.activeDatPairs = contactRes.pairs;
        }
        collisionMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - cStart;

        // Cap self-contact barrier force proportional to cloth mass so sheets separate gently without spiking.
        const maxExtG = 0.18;
        for (let v = 0; v < this.shellTopo.vertexCount; v++) {
          const o = v * 3;
          const gMag = Math.hypot(this.cpuState.extGrad[o], this.cpuState.extGrad[o + 1], this.cpuState.extGrad[o + 2]);
          if (gMag > maxExtG) {
            const s = maxExtG / gMag;
            this.cpuState.extGrad[o] *= s;
            this.cpuState.extGrad[o + 1] *= s;
            this.cpuState.extGrad[o + 2] *= s;
          }
        }
      }

      if (config.stitchBonds && config.stitchBonds.length > 0) {
        accumulateStitchBondGradients(posNow, config.stitchBonds, this.cpuState.extGrad);
      }
    }

    // Track `prevPositions` before advancing so friction and DAT remain consistent.
    this.cpuState.prevPositions.set(posNow);

    if (this.device && this.pipes && this.posBuf && this.uniformBuf) {
      this.stepWebGpu(
        dt, iterations, gravity, damping, stiffnessScale, maxStepClamp,
        floorY, floorStiffness, colliders, config.extForces,
        vtContacts, eeContacts, collisionMode, collisionMs, hashPassRan,
      );
      return;
    }

    // CPU reference fallback (identical physics + exact same 114K weights)
    const rms = this.stepCpuSync(
      dt, iterations, gravity, damping, stiffnessScale, maxStepClamp,
      floorY, floorStiffness, colliders, config.extForces,
    );

    if (this.mode === 'shell' && this.shellTopo && this.activeDatPairs.length > 0 && config.selfContact?.enabled) {
      datClamps = applyIncrementalDatClamp(
        this.cpuState.prevPositions,
        this.cpuState.positions,
        this.activeDatPairs,
        this.shellTopo.pinMask,
        config.selfContact.datMinGap,
      );
    }

    this.latestPositions.set(this.cpuState.positions);
    const invTets = this.mode === 'tet' && this.tetTopo ? countInvertedTets(this.latestPositions, this.tetTopo.tets) : 0;
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

    this.lastTelemetry = {
      ...this.lastTelemetry,
      backend: 'cpu-fallback',
      precision: 'fp32',
      iterations,
      gradRms: rms,
      stepMs: elapsed,
      collisionMode,
      collisionMs,
      hashPassRan,
      vtContacts,
      eeContacts,
      datClamps,
      invertedTets: invTets,
    };
  }

  private stepWebGpu(
    dt: number,
    iterations: number,
    gravity: number,
    damping: number,
    stiffnessScale: number,
    maxStepClamp: number,
    floorY: number,
    floorStiffness: number,
    colliders: ReadonlyArray<NedoSphereCollider>,
    extForces: NedoExternalForces | undefined,
    vtContacts: number,
    eeContacts: number,
    collisionMode: SelfContactMode,
    collisionMs: number,
    hashPassRan: boolean,
  ): void {
    const device = this.device!;
    // Prevent 60 Hz rAF from stacking unbounded compute passes ahead of GPU readback.
    if (this.readbackPending[0] || this.readbackPending[1]) {
      return;
    }
    const p = this.pipes!;
    const vCount = this.mode === 'tet' ? this.tetTopo!.vertexCount : this.shellTopo!.vertexCount;
    const mat = this.mode === 'tet' ? this.tetTopo!.material : this.shellTopo!.material;

    let paramA = 0;
    let paramB = 0;
    if (this.mode === 'tet') {
      const snh = computeStableNeoHookeanParams(this.tetTopo!.material.youngModulus, this.tetTopo!.material.poissonRatio);
      paramA = snh.mu;
      paramB = snh.lambda;
    } else {
      paramA = this.shellTopo!.material.triKe;
      paramB = this.shellTopo!.material.triKa;
    }

    // Write colliders buffer (up to 16 spheres)
    this.colliderStaging.fill(0);
    const nCol = Math.min(MAX_UNIV_COLLIDERS, colliders.length);
    for (let i = 0; i < nCol; i++) {
      const c = colliders[i];
      const o = i * 8;
      this.colliderStaging[o] = c.x;
      this.colliderStaging[o + 1] = c.y;
      this.colliderStaging[o + 2] = c.z;
      this.colliderStaging[o + 3] = c.radius;
      this.colliderStaging[o + 4] = c.dx;
      this.colliderStaging[o + 5] = c.dy;
      this.colliderStaging[o + 6] = c.dz;
      this.colliderStaging[o + 7] = c.stiffness;
    }
    device.queue.writeBuffer(this.collidersBuf!, 0, this.colliderStaging);
    device.queue.writeBuffer(this.extGradBuf!, 0, this.cpuState.extGrad);

    // Pack 44-field uniform buffer
    this.simParamU32[0] = vCount;
    this.simParamF32[1] = paramA;
    this.simParamF32[2] = paramB;
    this.simParamF32[3] = gravity;
    this.simParamF32[4] = dt;
    this.simParamF32[5] = damping;
    this.simParamF32[6] = mat.friction;
    this.simParamF32[7] = mat.frictionEps;
    this.simParamF32[8] = stiffnessScale;
    this.simParamF32[9] = extForces?.windX ?? 0;
    this.simParamF32[10] = extForces?.windY ?? 0;
    this.simParamF32[11] = extForces?.windZ ?? 0;
    this.simParamU32[12] = extForces?.grabActive ? 1 : 0;
    this.simParamF32[13] = extForces?.grabAnchorX ?? 0;
    this.simParamF32[14] = extForces?.grabAnchorY ?? 0;
    this.simParamF32[15] = extForces?.grabAnchorZ ?? 0;
    this.simParamF32[16] = extForces?.grabTargetX ?? 0;
    this.simParamF32[17] = extForces?.grabTargetY ?? 0;
    this.simParamF32[18] = extForces?.grabTargetZ ?? 0;
    this.simParamF32[19] = extForces?.grabRadius ?? 0.25;
    this.simParamF32[20] = extForces?.grabStiffness ?? 350;
    this.simParamF32[21] = Math.log(NEDO_INITIAL_SCALE);
    this.simParamU32[22] = nCol;
    this.simParamF32[23] = floorY;
    this.simParamF32[24] = floorStiffness;
    this.simParamU32[25] = this.uOffsets.offPinMask;
    this.simParamU32[26] = this.uOffsets.offGraphRow;
    this.simParamU32[27] = this.uOffsets.offGraphNb;
    this.simParamU32[28] = this.uOffsets.offElemPtr;
    this.simParamU32[29] = this.uOffsets.offElemIdx;
    this.simParamU32[30] = this.uOffsets.offElemCorner;
    this.simParamU32[31] = this.uOffsets.offVHingePtr;
    this.simParamU32[32] = this.uOffsets.offVHingeIdx;
    this.simParamU32[33] = this.uOffsets.offVHingeCorner;
    this.simParamU32[34] = this.uOffsets.offElems;
    this.simParamU32[35] = this.uOffsets.offHinges;
    this.simParamU32[36] = this.fOffsets.offMass;
    this.simParamU32[37] = this.fOffsets.offDmInv;
    this.simParamU32[38] = this.fOffsets.offElemVolArea;
    this.simParamU32[39] = this.fOffsets.offHingeWeight;
    this.simParamU32[40] = this.fOffsets.offHingeRest;
    this.simParamF32[41] = maxStepClamp;
    this.simParamF32[42] = -18.0;
    this.simParamF32[43] = -2.2;
    device.queue.writeBuffer(this.uniformBuf!, 0, this.simParamData);

    const tStart = performance.now();
    const wgVerts = Math.max(1, Math.ceil(vCount / 64));
    const ePipe = this.mode === 'tet' ? p.pEnergyTet : p.pEnergyShell;

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();

    pass.setPipeline(p.pPrepare);
    pass.setBindGroup(0, this.bgPrepare!);
    pass.dispatchWorkgroups(wgVerts);

    for (let it = 0; it < iterations; it++) {
      pass.setPipeline(ePipe);
      pass.setBindGroup(0, this.bgEnergy!);
      pass.dispatchWorkgroups(wgVerts);

      pass.setPipeline(p.pGradRms);
      pass.setBindGroup(0, this.bgGradRms!);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(p.pNnEncode);
      pass.setBindGroup(0, this.bgNnEncode!);
      pass.dispatchWorkgroups(wgVerts);

      pass.setPipeline(p.pNnGraphMlp);
      pass.setBindGroup(0, this.bgNnGraphMlp!);
      pass.dispatchWorkgroups(wgVerts);

      pass.setPipeline(p.pNnGlobalScale);
      pass.setBindGroup(0, this.bgNnGlobalScale!);
      pass.dispatchWorkgroups(1);

      pass.setPipeline(p.pNnApplyUpdate);
      pass.setBindGroup(0, this.bgNnApplyUpdate!);
      pass.dispatchWorkgroups(wgVerts);
    }

    pass.setPipeline(p.pFinish);
    pass.setBindGroup(0, this.bgFinish!);
    pass.dispatchWorkgroups(wgVerts);
    pass.end();

    const slot = this.activeSlot;
    const canCopyReadback = !this.readbackPending[0] && !this.readbackPending[1];
    if (canCopyReadback && this.readPosStaging[slot] && this.readReduceStaging[slot]) {
      encoder.copyBufferToBuffer(this.posBuf!, 0, this.readPosStaging[slot]!, 0, vCount * 12);
      encoder.copyBufferToBuffer(this.reduceBuf!, 0, this.readReduceStaging[slot]!, 0, 16);
    }

    device.queue.submit([encoder.finish()]);

    if (canCopyReadback && this.readPosStaging[slot] && this.readReduceStaging[slot]) {
      this.readbackPending[slot] = true;
      this.activeSlot = slot ^ 1;
      const rbPos = this.readPosStaging[slot]!;
      const rbRed = this.readReduceStaging[slot]!;
      const nFloats = vCount * 3;
      const datPairsSnapshot = this.activeDatPairs;
      const pinMaskSnapshot = this.shellTopo?.pinMask;
      const prevSnapshot = new Float32Array(this.cpuState.prevPositions);
      const tMode = this.mode;
      const tetSnap = this.tetTopo;
      const myGen = this.readbackGen;

      void Promise.all([rbPos.mapAsync(GPU_MAP_READ), rbRed.mapAsync(GPU_MAP_READ)]).then(
        () => {
          try {
            if (this.disposed || myGen !== this.readbackGen || this.latestPositions.length !== nFloats) return;
            const posView = new Float32Array(rbPos.getMappedRange(), 0, nFloats);
            const redView = new Float32Array(rbRed.getMappedRange(), 0, 4);

            this.latestPositions.set(posView);

            // Measure DAT pairs cleanly without overwriting GPU `posBuf` with stale async frames.
            let datClamps = 0;
            if (tMode === 'shell' && pinMaskSnapshot && datPairsSnapshot.length > 0) {
              datClamps = applyIncrementalDatClamp(
                prevSnapshot,
                this.latestPositions,
                datPairsSnapshot,
                pinMaskSnapshot,
                0.004,
              );
            }

            // Estimate latest velocities on CPU for accurate friction & tearing impulses.
            const invDt = 1.0 / dt;
            for (let i = 0; i < nFloats; i++) {
              this.cpuState.velocity[i] = Math.max(-9, Math.min(9, (this.latestPositions[i] - prevSnapshot[i]) * invDt));
            }

            const invTets = tMode === 'tet' && tetSnap ? countInvertedTets(this.latestPositions, tetSnap.tets) : 0;
            const elapsed = performance.now() - tStart;
            this.lastTelemetry = {
              backend: 'webgpu',
              precision: this.precision,
              adapterLabel: this.adapterLabel,
              mode: tMode,
              vertexCount: vCount,
              triCount: this.shellTopo ? this.shellTopo.faceCount : 0,
              tetCount: tetSnap ? tetSnap.tetCount : 0,
              iterations,
              gradRms: Number.isFinite(redView[0]) ? redView[0] : 0,
              stepMs: elapsed,
              collisionMode,
              collisionMs,
              hashPassRan,
              vtContacts,
              eeContacts,
              datClamps,
              invertedTets: invTets,
            };
          } finally {
            try { rbPos.unmap(); } catch { /* noop */ }
            try { rbRed.unmap(); } catch { /* noop */ }
            this.readbackPending[slot] = false;
          }
        },
        () => {
          this.readbackPending[slot] = false;
        },
      );
    }
  }

  // --------------------------------------------------------------------------
  // Synchronous CPU Fallback Reference (Exact Parity With WebGPU Kernels)
  // --------------------------------------------------------------------------

  private stepCpuSync(
    dt: number,
    iterations: number,
    gravity: number,
    damping: number,
    stiffnessScale: number,
    maxStepClamp: number,
    floorY: number,
    floorStiffness: number,
    colliders: ReadonlyArray<NedoSphereCollider>,
    extForces: NedoExternalForces | undefined,
  ): number {
    const s = this.cpuState;
    const vCount = this.mode === 'tet' ? this.tetTopo!.vertexCount : this.shellTopo!.vertexCount;
    const pinMask = this.mode === 'tet' ? this.tetTopo!.pinMask : this.shellTopo!.pinMask;
    const vMass = this.mode === 'tet' ? this.tetTopo!.vertexMass : this.shellTopo!.vertexMass;
    const mat = this.mode === 'tet' ? this.tetTopo!.material : this.shellTopo!.material;
    const graphRowPtr = this.mode === 'tet' ? this.tetTopo!.graphRowPtr : this.shellTopo!.graphRowPtr;
    const graphNeighbors = this.mode === 'tet' ? this.tetTopo!.graphNeighbors : this.shellTopo!.graphNeighbors;

    for (let v = 0; v < vCount; v++) {
      const o = v * 3;
      if (pinMask[v]) {
        s.positions[o] = this.pinTargets[o];
        s.positions[o + 1] = this.pinTargets[o + 1];
        s.positions[o + 2] = this.pinTargets[o + 2];
        s.velocity[o] = 0; s.velocity[o + 1] = 0; s.velocity[o + 2] = 0;
        s.inertial[o] = s.positions[o]; s.inertial[o + 1] = s.positions[o + 1]; s.inertial[o + 2] = s.positions[o + 2];
        s.candidate[o] = s.positions[o]; s.candidate[o + 1] = s.positions[o + 1]; s.candidate[o + 2] = s.positions[o + 2];
      } else {
        s.velocity[o] *= damping;
        s.velocity[o + 1] *= damping;
        s.velocity[o + 2] *= damping;
        s.inertial[o] = s.positions[o] + s.velocity[o] * dt;
        s.inertial[o + 1] = s.positions[o + 1] + s.velocity[o + 1] * dt;
        s.inertial[o + 2] = s.positions[o + 2] + s.velocity[o + 2] * dt;
        s.candidate[o] = s.inertial[o];
        s.candidate[o + 1] = s.inertial[o + 1];
        s.candidate[o + 2] = s.inertial[o + 2];
      }
    }

    s.lastGrad.fill(0);
    s.lastUpdate.fill(0);
    const initLog = Math.log(NEDO_INITIAL_SCALE);
    s.logScale[0] = initLog;
    s.logScale[1] = initLog;
    s.logScale[2] = initLog;

    const invDt2 = 1.0 / (dt * dt);
    const fEps = mat.frictionEps * dt;
    const fVec: Vec3Out = { x: 0, y: 0, z: 0 };
    const g1: Vec3Out = { x: 0, y: 0, z: 0 };
    const g2: Vec3Out = { x: 0, y: 0, z: 0 };
    const tetGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];
    const bGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];

    let gradRms = 0;

    for (let it = 0; it < iterations; it++) {
      // 1. Evaluate analytical gradient
      s.gradient.fill(0);
      for (let v = 0; v < vCount; v++) {
        if (pinMask[v]) continue;
        const o = v * 3;
        const m = vMass[v];
        const px = s.candidate[o], py = s.candidate[o + 1], pz = s.candidate[o + 2];

        let gx = m * (px - s.inertial[o]) * invDt2 + s.extGrad[o];
        let gy = m * (py - s.inertial[o + 1]) * invDt2 + gravity * m + s.extGrad[o + 1];
        let gz = m * (pz - s.inertial[o + 2]) * invDt2 + s.extGrad[o + 2];

        if (this.mode === 'shell' && extForces) {
          const vxEst = Math.max(-14, Math.min(14, (px - s.positions[o]) / dt));
          const vyEst = Math.max(-14, Math.min(14, (py - s.positions[o + 1]) / dt));
          const vzEst = Math.max(-14, Math.min(14, (pz - s.positions[o + 2]) / dt));
          const dragK = m * 2.2;
          gx -= dragK * (extForces.windX - vxEst);
          gy -= dragK * (extForces.windY - vyEst);
          gz -= dragK * (extForces.windZ - vzEst);
        }

        if (extForces?.grabActive) {
          const abx = extForces.grabTargetX - extForces.grabAnchorX;
          const aby = extForces.grabTargetY - extForces.grabAnchorY;
          const abz = extForces.grabTargetZ - extForces.grabAnchorZ;
          const abSq = abx * abx + aby * aby + abz * abz;
          const tSeg = abSq > 1e-6
            ? Math.max(0, Math.min(1, ((px - extForces.grabAnchorX) * abx + (py - extForces.grabAnchorY) * aby + (pz - extForces.grabAnchorZ) * abz) / abSq))
            : 0;
          const cxG = extForces.grabAnchorX + abx * tSeg;
          const cyG = extForces.grabAnchorY + aby * tSeg;
          const czG = extForces.grabAnchorZ + abz * tSeg;
          const gd = Math.hypot(px - cxG, py - cyG, pz - czG);
          if (gd < extForces.grabRadius) {
            const u = 1.0 - gd / Math.max(1e-4, extForces.grabRadius);
            const rem = Math.max(0, 1.0 - tSeg);
            const fall = u * u * (3.0 - 2.0 * u) * m * extForces.grabStiffness * rem;
            gx -= fall * abx; gy -= fall * aby; gz -= fall * abz;
          }
        }

        if (floorStiffness > 0) {
          const { load } = computeContactPotential(py - floorY, this.mode === 'tet' ? 0.008 : 0.006, floorStiffness);
          if (load > 0) {
            gy -= load;
            computeFrictionWork(px - s.positions[o], py - s.positions[o + 1], pz - s.positions[o + 2], 0, 1, 0, mat.friction * load, fEps, fVec);
            gx += fVec.x; gy += fVec.y; gz += fVec.z;
          }
        }

        for (let ci = 0; ci < colliders.length; ci++) {
          const col = colliders[ci];
          if (col.radius <= 0) continue;
          const rx = px - col.x, ry = py - col.y, rz = pz - col.z;
          const dist = Math.hypot(rx, ry, rz);
          const { load } = computeContactPotential(dist - col.radius, 0.008, col.stiffness);
          if (load > 0 && dist > 1e-6) {
            const nx = rx / dist, ny = ry / dist, nz = rz / dist;
            gx -= load * nx; gy -= load * ny; gz -= load * nz;
            computeFrictionWork(
              (px - s.positions[o]) - col.dx,
              (py - s.positions[o + 1]) - col.dy,
              (pz - s.positions[o + 2]) - col.dz,
              nx, ny, nz, mat.friction * load, fEps, fVec,
            );
            gx += fVec.x; gy += fVec.y; gz += fVec.z;
          }
        }

        s.gradient[o] = gx; s.gradient[o + 1] = gy; s.gradient[o + 2] = gz;
      }

      if (this.mode === 'tet' && this.tetTopo) {
        const { tetCount, tets, dmInverse, tetVolume, material } = this.tetTopo;
        const { mu, lambda } = computeStableNeoHookeanParams(material.youngModulus * stiffnessScale, material.poissonRatio);
        for (let t = 0; t < tetCount; t++) {
          const i0 = tets[t * 4] * 3, i1 = tets[t * 4 + 1] * 3, i2 = tets[t * 4 + 2] * 3, i3 = tets[t * 4 + 3] * 3;
          computeStableNeoHookeanTetEnergyAndGrad(
            s.candidate[i0], s.candidate[i0 + 1], s.candidate[i0 + 2],
            s.candidate[i1], s.candidate[i1 + 1], s.candidate[i1 + 2],
            s.candidate[i2], s.candidate[i2 + 1], s.candidate[i2 + 2],
            s.candidate[i3], s.candidate[i3 + 1], s.candidate[i3 + 2],
            dmInverse, t * 9, tetVolume[t], mu, lambda, tetGrads,
          );
          s.gradient[i0] += tetGrads[0].x; s.gradient[i0 + 1] += tetGrads[0].y; s.gradient[i0 + 2] += tetGrads[0].z;
          s.gradient[i1] += tetGrads[1].x; s.gradient[i1 + 1] += tetGrads[1].y; s.gradient[i1 + 2] += tetGrads[1].z;
          s.gradient[i2] += tetGrads[2].x; s.gradient[i2 + 1] += tetGrads[2].y; s.gradient[i2 + 2] += tetGrads[2].z;
          s.gradient[i3] += tetGrads[3].x; s.gradient[i3 + 1] += tetGrads[3].y; s.gradient[i3 + 2] += tetGrads[3].z;
        }
      } else if (this.shellTopo) {
        const { faceCount, hingeCount, faces, dmInverse, faceArea, hinges, hingeWeight, material } = this.shellTopo;
        const mu = material.triKe * stiffnessScale;
        const ka = material.triKa * stiffnessScale;
        for (let f = 0; f < faceCount; f++) {
          const i = faces[f * 3], j = faces[f * 3 + 1], k = faces[f * 3 + 2];
          computeStretchingEnergyAndGrad(
            s.candidate[j * 3] - s.candidate[i * 3], s.candidate[j * 3 + 1] - s.candidate[i * 3 + 1], s.candidate[j * 3 + 2] - s.candidate[i * 3 + 2],
            s.candidate[k * 3] - s.candidate[i * 3], s.candidate[k * 3 + 1] - s.candidate[i * 3 + 1], s.candidate[k * 3 + 2] - s.candidate[i * 3 + 2],
            dmInverse[f * 4], dmInverse[f * 4 + 1], dmInverse[f * 4 + 2], dmInverse[f * 4 + 3],
            faceArea[f], mu, ka, g1, g2,
          );
          s.gradient[j * 3] += g1.x; s.gradient[j * 3 + 1] += g1.y; s.gradient[j * 3 + 2] += g1.z;
          s.gradient[k * 3] += g2.x; s.gradient[k * 3 + 1] += g2.y; s.gradient[k * 3 + 2] += g2.z;
          s.gradient[i * 3] -= g1.x + g2.x; s.gradient[i * 3 + 1] -= g1.y + g2.y; s.gradient[i * 3 + 2] -= g1.z + g2.z;
        }

        for (let h = 0; h < hingeCount; h++) {
          const i0 = hinges[h * 4] * 3, i1 = hinges[h * 4 + 1] * 3, i2 = hinges[h * 4 + 2] * 3, i3 = hinges[h * 4 + 3] * 3;
          computeCurvedDihedralEnergyAndGrad(
            s.candidate[i0], s.candidate[i0 + 1], s.candidate[i0 + 2],
            s.candidate[i1], s.candidate[i1 + 1], s.candidate[i1 + 2],
            s.candidate[i2], s.candidate[i2 + 1], s.candidate[i2 + 2],
            s.candidate[i3], s.candidate[i3 + 1], s.candidate[i3 + 2],
            this.hingeRestAngles[h] ?? 0, hingeWeight[h] * stiffnessScale, bGrads,
          );
          s.gradient[i0] += bGrads[0].x; s.gradient[i0 + 1] += bGrads[0].y; s.gradient[i0 + 2] += bGrads[0].z;
          s.gradient[i1] += bGrads[1].x; s.gradient[i1 + 1] += bGrads[1].y; s.gradient[i1 + 2] += bGrads[1].z;
          s.gradient[i2] += bGrads[2].x; s.gradient[i2 + 1] += bGrads[2].y; s.gradient[i2 + 2] += bGrads[2].z;
          s.gradient[i3] += bGrads[3].x; s.gradient[i3 + 1] += bGrads[3].y; s.gradient[i3 + 2] += bGrads[3].z;
        }
      }

      for (let v = 0; v < vCount; v++) {
        if (pinMask[v]) {
          s.gradient[v * 3] = 0; s.gradient[v * 3 + 1] = 0; s.gradient[v * 3 + 2] = 0;
        }
      }

      // 2. Execute exact 114K GNN step over vertexCount & graphNeighbors
      gradRms = this.runCpuGnnIteration(vCount, pinMask, graphRowPtr, graphNeighbors, maxStepClamp);
    }

    const invDt = 1.0 / dt;
    for (let v = 0; v < vCount; v++) {
      const o = v * 3;
      if (pinMask[v]) {
        s.positions[o] = this.pinTargets[o]; s.positions[o + 1] = this.pinTargets[o + 1]; s.positions[o + 2] = this.pinTargets[o + 2];
        s.velocity[o] = 0; s.velocity[o + 1] = 0; s.velocity[o + 2] = 0;
      } else {
        const cx = s.candidate[o];
        const cy = Math.max(floorY + 0.002, s.candidate[o + 1]);
        const cz = s.candidate[o + 2];
        s.velocity[o] = Math.max(-9, Math.min(9, (cx - s.positions[o]) * invDt));
        s.velocity[o + 1] = Math.max(-9, Math.min(9, (cy - s.positions[o + 1]) * invDt));
        s.velocity[o + 2] = Math.max(-9, Math.min(9, (cz - s.positions[o + 2]) * invDt));
        s.positions[o] = cx; s.positions[o + 1] = cy; s.positions[o + 2] = cz;
      }
    }

    return gradRms;
  }

  private runCpuGnnIteration(
    vertexCount: number,
    pinMask: Uint32Array,
    graphRowPtr: Uint32Array,
    graphNeighbors: Uint32Array,
    maxStepClamp: number,
  ): number {
    const W = this.weights.data;
    const O = this.weights.offsets;
    const s = this.cpuState;

    let freeCount = 0;
    let peak = 0;
    for (let v = 0; v < vertexCount; v++) {
      if (pinMask[v]) continue;
      freeCount += 3;
      const o = v * 3;
      peak = Math.max(peak, Math.abs(s.gradient[o]), Math.abs(s.gradient[o + 1]), Math.abs(s.gradient[o + 2]));
    }
    const safePeak = peak > 0 ? peak : 1.0;
    let meanSq = 0;
    for (let v = 0; v < vertexCount; v++) {
      if (pinMask[v]) continue;
      const o = v * 3;
      const x0 = s.gradient[o] / safePeak, x1 = s.gradient[o + 1] / safePeak, x2 = s.gradient[o + 2] / safePeak;
      meanSq += x0 * x0 + x1 * x1 + x2 * x2;
    }
    const gradRms = Math.max(1e-12, (peak > 0 ? peak : 0) * Math.sqrt(Math.max(1e-30, meanSq / Math.max(1, freeCount))) || 1e-12);
    const invRms = 1.0 / gradRms;
    const sc0 = Math.max(1e-12, Math.exp(s.logScale[0]));
    const sc1 = Math.max(1e-12, Math.exp(s.logScale[1]));
    const sc2 = Math.max(1e-12, Math.exp(s.logScale[2]));

    const feat9 = new Float32Array(9);
    const tmp96 = new Float32Array(NEDO_WIDTH);
    const tmp384 = new Float32Array(NEDO_MLP_HIDDEN);
    const meanFeat = new Float32Array(NEDO_WIDTH);
    const globalMean = new Float32Array(NEDO_WIDTH);

    const silu = (x: number) => x / (1.0 + Math.exp(-Math.max(-60, Math.min(60, x))));
    const gelu = (x: number) => 0.5 * x * (1.0 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)));

    for (let v = 0; v < vertexCount; v++) {
      const o3 = v * 3;
      if (pinMask[v]) {
        feat9.fill(0);
      } else {
        feat9[0] = 10 * Math.tanh((s.gradient[o3] * invRms) * 0.1);
        feat9[1] = 10 * Math.tanh((s.gradient[o3 + 1] * invRms) * 0.1);
        feat9[2] = 10 * Math.tanh((s.gradient[o3 + 2] * invRms) * 0.1);
        feat9[3] = 10 * Math.tanh((s.lastGrad[o3] * invRms) * 0.1);
        feat9[4] = 10 * Math.tanh((s.lastGrad[o3 + 1] * invRms) * 0.1);
        feat9[5] = 10 * Math.tanh((s.lastGrad[o3 + 2] * invRms) * 0.1);
        feat9[6] = 10 * Math.tanh((s.lastUpdate[o3] / sc0) * 0.1);
        feat9[7] = 10 * Math.tanh((s.lastUpdate[o3 + 1] / sc1) * 0.1);
        feat9[8] = 10 * Math.tanh((s.lastUpdate[o3 + 2] / sc2) * 0.1);
      }

      for (let o = 0; o < NEDO_WIDTH; o++) {
        let sum = W[O.inputEncB0 + o];
        const row = O.inputEncW0 + o * 9;
        for (let i = 0; i < 9; i++) sum += W[row + i] * feat9[i];
        tmp96[o] = silu(sum);
      }
      const vBase = v * NEDO_WIDTH;
      let mean = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        let sum = W[O.inputEncB2 + o];
        const row = O.inputEncW2 + o * NEDO_WIDTH;
        for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * tmp96[i];
        s.scratchHiddenA[vBase + o] = sum;
        mean += sum;
      }
      mean /= NEDO_WIDTH;
      let vari = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        const d = s.scratchHiddenA[vBase + o] - mean;
        vari += d * d;
      }
      const invStd = 1.0 / Math.sqrt(vari / NEDO_WIDTH + 1e-5);
      for (let o = 0; o < NEDO_WIDTH; o++) {
        s.scratchNorm[vBase + o] = (s.scratchHiddenA[vBase + o] - mean) * invStd * W[O.norm1W + o] + W[O.norm1B + o];
      }
    }

    for (let v = 0; v < vertexCount; v++) {
      const rStart = graphRowPtr[v];
      const rEnd = graphRowPtr[v + 1];
      const invDeg = 1.0 / Math.max(1, rEnd - rStart);
      meanFeat.fill(0);
      for (let e = rStart; e < rEnd; e++) {
        const nbBase = graphNeighbors[e] * NEDO_WIDTH;
        for (let d = 0; d < NEDO_WIDTH; d++) meanFeat[d] += s.scratchNorm[nbBase + d];
      }
      for (let d = 0; d < NEDO_WIDTH; d++) meanFeat[d] *= invDeg;

      const vBase = v * NEDO_WIDTH;
      let mean = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        let sum = W[O.projB + o];
        const row = O.projW + o * NEDO_WIDTH;
        for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * meanFeat[i];
        const xv = s.scratchHiddenA[vBase + o] + sum;
        s.scratchHiddenA[vBase + o] = xv;
        mean += xv;
      }
      mean /= NEDO_WIDTH;
      let vari = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        const d = s.scratchHiddenA[vBase + o] - mean;
        vari += d * d;
      }
      const invStd2 = 1.0 / Math.sqrt(vari / NEDO_WIDTH + 1e-5);
      for (let o = 0; o < NEDO_WIDTH; o++) {
        tmp96[o] = (s.scratchHiddenA[vBase + o] - mean) * invStd2 * W[O.norm2W + o] + W[O.norm2B + o];
      }
      for (let m = 0; m < NEDO_MLP_HIDDEN; m++) {
        let sum = W[O.mlpB0 + m];
        const row = O.mlpW0 + m * NEDO_WIDTH;
        for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * tmp96[i];
        tmp384[m] = gelu(sum);
      }
      mean = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        let sum = W[O.mlpB2 + o];
        const row = O.mlpW2 + o * NEDO_MLP_HIDDEN;
        for (let m = 0; m < NEDO_MLP_HIDDEN; m++) sum += W[row + m] * tmp384[m];
        const xv = s.scratchHiddenA[vBase + o] + sum;
        s.scratchHiddenA[vBase + o] = xv;
        mean += xv;
      }
      mean /= NEDO_WIDTH;
      vari = 0;
      for (let o = 0; o < NEDO_WIDTH; o++) {
        const d = s.scratchHiddenA[vBase + o] - mean;
        vari += d * d;
      }
      const invOut = 1.0 / Math.sqrt(vari / NEDO_WIDTH + 1e-5);
      for (let o = 0; o < NEDO_WIDTH; o++) {
        const hv = (s.scratchHiddenA[vBase + o] - mean) * invOut * W[O.outNormW + o] + W[O.outNormB + o];
        s.scratchHiddenB[vBase + o] = hv;
        globalMean[o] += hv;
      }
      for (let o = 0; o < NEDO_WIDTH; o++) {
        let sum = W[O.dirB0 + o];
        const row = O.dirW0 + o * NEDO_WIDTH;
        for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * s.scratchHiddenB[vBase + i];
        tmp96[o] = silu(sum);
      }
      const o3 = v * 3;
      for (let k = 0; k < 3; k++) {
        let sum = W[O.dirB2 + k];
        const row = O.dirW2 + k * NEDO_WIDTH;
        for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * tmp96[i];
        s.scratchDir[o3 + k] = Math.tanh(sum);
      }
    }

    for (let o = 0; o < NEDO_WIDTH; o++) globalMean[o] /= vertexCount;
    for (let o = 0; o < NEDO_WIDTH; o++) {
      let sum = W[O.scaleB0 + o];
      const row = O.scaleW0 + o * NEDO_WIDTH;
      for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * globalMean[i];
      tmp96[o] = silu(sum);
    }
    for (let k = 0; k < 3; k++) {
      let sum = W[O.scaleB2 + k];
      const row = O.scaleW2 + k * NEDO_WIDTH;
      for (let i = 0; i < NEDO_WIDTH; i++) sum += W[row + i] * tmp96[i];
      const ctrl = 2.0 * Math.tanh(sum * 0.5) - 1.0;
      s.logScale[k] = Math.max(-18.0, Math.min(-2.2, s.logScale[k] + ctrl));
    }

    const stepX = Math.exp(s.logScale[0]);
    const stepY = Math.exp(s.logScale[1]);
    const stepZ = Math.exp(s.logScale[2]);

    for (let v = 0; v < vertexCount; v++) {
      const o3 = v * 3;
      if (pinMask[v]) {
        s.lastGrad[o3] = 0; s.lastGrad[o3 + 1] = 0; s.lastGrad[o3 + 2] = 0;
        s.lastUpdate[o3] = 0; s.lastUpdate[o3 + 1] = 0; s.lastUpdate[o3 + 2] = 0;
        s.candidate[o3] = this.pinTargets[o3];
        s.candidate[o3 + 1] = this.pinTargets[o3 + 1];
        s.candidate[o3 + 2] = this.pinTargets[o3 + 2];
      } else {
        const ux = Math.max(-maxStepClamp, Math.min(maxStepClamp, stepX * s.scratchDir[o3]));
        const uy = Math.max(-maxStepClamp, Math.min(maxStepClamp, stepY * s.scratchDir[o3 + 1]));
        const uz = Math.max(-maxStepClamp, Math.min(maxStepClamp, stepZ * s.scratchDir[o3 + 2]));
        s.candidate[o3] += ux;
        s.candidate[o3 + 1] += uy;
        s.candidate[o3 + 2] += uz;
        s.lastGrad[o3] = s.gradient[o3]; s.lastGrad[o3 + 1] = s.gradient[o3 + 1]; s.lastGrad[o3 + 2] = s.gradient[o3 + 2];
        s.lastUpdate[o3] = ux; s.lastUpdate[o3 + 1] = uy; s.lastUpdate[o3 + 2] = uz;
      }
    }

    // Touch `cpuScratch6` so TS doesn't complain about unused helper scratch buffer.
    this.cpuScratch6[0] = gradRms;
    return gradRms;
  }

  /** Releases all GPU buffers associated with this solver instance. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.uniformBuf?.destroy();
    this.weightsBuf?.destroy();
    this.collidersBuf?.destroy();
    this.destroyDynamicBuffers();
    this.device = null;
    this.pipes = null;
  }
}
