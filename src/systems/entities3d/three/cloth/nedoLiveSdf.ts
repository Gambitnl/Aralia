/**
 * @file nedoLiveSdf.ts — Shared WebGPU Live-Skinned 3D SDF & Raymarched Shell Overlay
 *
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Builds a live-deforming 3D Signed Distance & Surface-Velocity Field directly
 *   on the shared NeDO WebGPU device every frame from any set of rigged
 *   `SkinnedMesh` character parts (bare body, tunic, pants, boots, slung gear,
 *   hair), and optionally displays that exact field as a crisp emerald-green
 *   3D contour shell in Three.js's WebGL2 viewport (`Collision Shell` overlay).
 *
 * WHY IT EXISTS:
 *   Rigid per-bone voxel bricks or capsules shear and bulge at bending joints
 *   (like an 80-90 deg forward torso bow, high kick, or raised arm) because they
 *   can only follow a single bone rigidly instead of 4-bone Linear Blend Skinning.
 *   Running Jump Flooding + 14-ray inside/outside sign classification directly in
 *   WebGPU compute shaders lets the NeDO cloth solver (`nedoWebGpuSolver.ts`)
 *   sample exact deforming body + garment distances and surface velocities at every
 *   solver iteration with zero CPU mesh-grid stalls and zero ghost boxes.
 *
 * HOW IT CONNECTS TO THE SYSTEM:
 *   - Created & owned per character in `wildkinMetaHumanAdapter.ts`.
 *   - Sampled directly on the GPU in `nedoWebGpuSolver.ts`, and on the CPU as a
 *     fast snapshot safety net in `nedoClothGarment.ts` & `nedoSkinnedClothMesh.ts`.
 *   - Visualized in Three.js via `createNedoLiveSdfOverlay()`.
 * ============================================================================
 */

import {
  BackSide,
  BoxGeometry,
  DataTexture,
  FloatType,
  GLSL3,
  Group,
  Matrix4,
  Mesh,
  NearestFilter,
  RedFormat,
  ShaderMaterial,
  Vector3,
  type Bone,
  type SkinnedMesh,
} from 'three';
import { buildSkinnedSurfaceSamples, type SkinnedSurfaceCloud } from './liveSkinnedSdf';
import {
  acquireNedoGpuDevice,
  GPU_BUFFER_USAGE,
  GPU_MAP_READ,
  type GpuBufferLike,
  type GpuComputePipelineLike,
  type GpuDeviceLike,
} from './nedoWebGpuSolver';

// ============================================================================
// Constants & Packed Velocity Encoding Helpers
// ============================================================================
// Pack per-frame 3D surface displacement (`[-0.25 m, +0.25 m]^3`) into a
// positive 24-bit integer stored in float32 (`>= 1.0`, while `0.0` marks an
// empty voxel) so Jump Flooding passes propagate surface position and velocity
// together inside a single `vec4<f32>` storage buffer.
// ============================================================================

export const MAX_NEDO_LIVE_SDF_BONES = 256;

/** Maximum surface samples supported by 19-bit atomic packed sample indices. */
const MAX_PACKED_SAMPLES = 524_286;

/** Static JFA step sizes pre-uploaded as tiny uniform buffers (no mid-pass writes). */
const JFA_STEP_VALUES = [48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1] as const;

const _tmpSkinMat = new Matrix4();

/** Wraps an angle delta smoothly into `[-PI, PI]`. */
function wrapAnglePi(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Encodes 3D displacement (`[-0.25 m, +0.25 m]^3`) into an exact positive float32 code (`>= 1`). */
export function packLiveDisp24(dx: number, dy: number, dz: number): number {
  const ux = Math.max(0, Math.min(1, dx / 0.5 + 0.5));
  const uy = Math.max(0, Math.min(1, dy / 0.5 + 0.5));
  const uz = Math.max(0, Math.min(1, dz / 0.5 + 0.5));
  const ix = Math.floor(ux * 254 + 0.5);
  const iy = Math.floor(uy * 254 + 0.5);
  const iz = Math.floor(uz * 254 + 0.5);
  return 1 + ix + iy * 256 + iz * 65536;
}

/** Decodes a float32 packed displacement code back into meters `(out[0..2])`. */
export function unpackLiveDisp24(code: number, out: [number, number, number]): void {
  if (code < 0.5) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  const v = Math.floor(code - 1 + 0.5);
  const iz = Math.floor(v / 65536);
  const rem = v - iz * 65536;
  const iy = Math.floor(rem / 256);
  const ix = rem - iy * 256;
  out[0] = (ix / 254 - 0.5) * 0.5;
  out[1] = (iy / 254 - 0.5) * 0.5;
  out[2] = (iz / 254 - 0.5) * 0.5;
}

// ============================================================================
// Pure CPU Trilinear Live-SDF Sampler
// ============================================================================
// Samples a flat `[x + nx * (y + ny * z)]` signed-distance grid using trilinear
// interpolation and central finite differences for smooth outward normals.
// Exported for both runtime CPU clearance guards and unit tests.
// ============================================================================

/** Samples trilinear distance at grid coordinates without finite differences. */
export function sampleLiveSdfDistOnlyCpu(
  grid: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  gMinX: number,
  gMinY: number,
  gMinZ: number,
  invX: number,
  invY: number,
  invZ: number,
  px: number,
  py: number,
  pz: number,
): number {
  const gx = Math.max(0, Math.min(nx - 1.0001, (px - gMinX) * invX - 0.5));
  const gy = Math.max(0, Math.min(ny - 1.0001, (py - gMinY) * invY - 0.5));
  const gz = Math.max(0, Math.min(nz - 1.0001, (pz - gMinZ) * invZ - 0.5));

  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const z0 = Math.floor(gz);
  const x1 = Math.min(x0 + 1, nx - 1);
  const y1 = Math.min(y0 + 1, ny - 1);
  const z1 = Math.min(z0 + 1, nz - 1);

  const fx = gx - x0;
  const fy = gy - y0;
  const fz = gz - z0;

  const strideZ = nx * ny;
  const z0Off = z0 * strideZ;
  const z1Off = z1 * strideZ;
  const y0Off = y0 * nx;
  const y1Off = y1 * nx;

  const d000 = grid[z0Off + y0Off + x0];
  const d100 = grid[z0Off + y0Off + x1];
  const d010 = grid[z0Off + y1Off + x0];
  const d110 = grid[z0Off + y1Off + x1];
  const d001 = grid[z1Off + y0Off + x0];
  const d101 = grid[z1Off + y0Off + x1];
  const d011 = grid[z1Off + y1Off + x0];
  const d111 = grid[z1Off + y1Off + x1];

  const d00 = d000 + (d100 - d000) * fx;
  const d10 = d010 + (d110 - d010) * fx;
  const d01 = d001 + (d101 - d001) * fx;
  const d11 = d011 + (d111 - d011) * fx;
  const d0 = d00 + (d10 - d00) * fy;
  const d1 = d01 + (d11 - d01) * fy;
  return d0 + (d1 - d0) * fz;
}

/**
 * Computes trilinear signed distance (`out4[0]`) and unit outward gradient
 * normal (`out4[1..3]`) from a live SDF distance buffer. Returns `false` if the
 * query point lies outside the safe interior bounds of the voxel volume.
 */
export function sampleLiveSdfGridCpu(
  grid: Float32Array,
  nx: number,
  ny: number,
  nz: number,
  gMinX: number,
  gMinY: number,
  gMinZ: number,
  invX: number,
  invY: number,
  invZ: number,
  px: number,
  py: number,
  pz: number,
  out4: Float32Array | Float64Array,
): boolean {
  const gx = (px - gMinX) * invX;
  const gy = (py - gMinY) * invY;
  const gz = (pz - gMinZ) * invZ;
  if (
    gx < 1.5 ||
    gx > nx - 1.5 ||
    gy < 1.5 ||
    gy > ny - 1.5 ||
    gz < 1.5 ||
    gz > nz - 1.5
  ) {
    return false;
  }

  const dist = sampleLiveSdfDistOnlyCpu(
    grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px, py, pz,
  );
  const eps = Math.max(0.006, 0.75 / Math.min(invX, invY, invZ));
  const nxRaw =
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px + eps, py, pz) -
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px - eps, py, pz);
  const nyRaw =
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px, py + eps, pz) -
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px, py - eps, pz);
  const nzRaw =
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px, py, pz + eps) -
    sampleLiveSdfDistOnlyCpu(grid, nx, ny, nz, gMinX, gMinY, gMinZ, invX, invY, invZ, px, py, pz - eps);

  const nLen = Math.hypot(nxRaw, nyRaw, nzRaw);
  out4[0] = dist;
  if (nLen > 1e-6) {
    const inv = 1 / nLen;
    out4[1] = nxRaw * inv;
    out4[2] = nyRaw * inv;
    out4[3] = nzRaw * inv;
  } else {
    out4[1] = 0;
    out4[2] = 1;
    out4[3] = 0;
  }
  return true;
}

// ============================================================================
// WGSL Compute Shaders for Live 4-Bone Skinned 3D SDF Construction
// ============================================================================
// Seven tiny atomic-free / atomic-min pipelines that turn a posed character
// and worn wardrobe into a clean 3D signed-distance field in one compute pass.
// ============================================================================

const SDF_GRID_PARAMS_STRUCT = /* wgsl */ `
struct SdfGridParams {
  gridMinX : f32,
  gridMinY : f32,
  gridMinZ : f32,
  nx : u32,

  gridMaxX : f32,
  gridMaxY : f32,
  gridMaxZ : f32,
  ny : u32,

  gridStepX : f32,
  gridStepY : f32,
  gridStepZ : f32,
  nz : u32,

  invStepX : f32,
  invStepY : f32,
  invStepZ : f32,
  sampleCount : u32,

  maxDiag : f32,
  boneCount : u32,
  _pad0 : u32,
  _pad1 : u32,
};
`;

const CLEAR_SPLAT_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read_write> splatBest : array<atomic<u32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let total = G.nx * G.ny * G.nz;
  if (idx >= total) { return; }
  atomicStore(&splatBest[idx], 0xFFFFFFFFu);
}
`;

const SPLAT_SKIN_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read> sampleBindPos : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> sampleSkinIdx : array<vec4<u32>>;
@group(0) @binding(3) var<storage, read> sampleSkinWgt : array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> boneMats : array<mat4x4<f32>>;
@group(0) @binding(5) var<storage, read_write> skinnedSamples : array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> splatBest : array<atomic<u32>>;

fn packDisp24(d : vec3<f32>) -> f32 {
  let u = clamp(d * (1.0 / 0.50) + 0.5, vec3<f32>(0.0), vec3<f32>(1.0));
  let ix = floor(u.x * 254.0 + 0.5);
  let iy = floor(u.y * 254.0 + 0.5);
  let iz = floor(u.z * 254.0 + 0.5);
  return 1.0 + ix + iy * 256.0 + iz * 65536.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i >= G.sampleCount) { return; }

  let bindP = vec4<f32>(sampleBindPos[i].xyz, 1.0);
  let bi = sampleSkinIdx[i];
  let bw = sampleSkinWgt[i];
  let prevOff = ${MAX_NEDO_LIVE_SDF_BONES}u;

  let mCurr =
    boneMats[bi.x] * bw.x +
    boneMats[bi.y] * bw.y +
    boneMats[bi.z] * bw.z +
    boneMats[bi.w] * bw.w;
  let mPrev =
    boneMats[prevOff + bi.x] * bw.x +
    boneMats[prevOff + bi.y] * bw.y +
    boneMats[prevOff + bi.z] * bw.z +
    boneMats[prevOff + bi.w] * bw.w;

  let pCurr = (mCurr * bindP).xyz;
  let pPrev = (mPrev * bindP).xyz;
  let packed = packDisp24(pCurr - pPrev);
  skinnedSamples[i] = vec4<f32>(pCurr, packed);

  let gMin = vec3<f32>(G.gridMinX, G.gridMinY, G.gridMinZ);
  let gStep = vec3<f32>(G.gridStepX, G.gridStepY, G.gridStepZ);
  let gInvStep = vec3<f32>(G.invStepX, G.invStepY, G.invStepZ);
  let g = (pCurr - gMin) * gInvStep;
  if (g.x < 0.0 || g.y < 0.0 || g.z < 0.0 || g.x >= f32(G.nx) || g.y >= f32(G.ny) || g.z >= f32(G.nz)) {
    return;
  }
  let vox = vec3<u32>(
    min(u32(g.x), G.nx - 1u),
    min(u32(g.y), G.ny - 1u),
    min(u32(g.z), G.nz - 1u),
  );
  let voxCenter = gMin + (vec3<f32>(vox) + 0.5) * gStep;
  let dNorm = clamp(length(pCurr - voxCenter) / max(1e-5, G.maxDiag), 0.0, 0.999);
  // Top 13 bits encode quantized distance to voxel center; low 19 bits hold sample index.
  let dKey = min(8190u, u32(dNorm * 8190.0));
  let packedKey = (dKey << 19u) | (i & 0x7FFFFu);
  let voxIdx = vox.x + G.nx * (vox.y + G.ny * vox.z);
  atomicMin(&splatBest[voxIdx], packedKey);
}
`;

const SPLAT_RESOLVE_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read> skinnedSamples : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> splatBest : array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> seedOut : array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let total = G.nx * G.ny * G.nz;
  if (idx >= total) { return; }
  let key = atomicLoad(&splatBest[idx]);
  if (key == 0xFFFFFFFFu) {
    seedOut[idx] = vec4<f32>(0.0);
  } else {
    seedOut[idx] = skinnedSamples[key & 0x7FFFFu];
  }
}
`;

const JFA_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
struct JfaStepUniform {
  step : i32,
  _p0 : u32,
  _p1 : u32,
  _p2 : u32,
};
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<uniform> J : JfaStepUniform;
@group(0) @binding(2) var<storage, read> seedIn : array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> seedOut : array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let strideZ = G.nx * G.ny;
  let total = strideZ * G.nz;
  if (idx >= total) { return; }

  let vz = idx / strideZ;
  let rem = idx - vz * strideZ;
  let vy = rem / G.nx;
  let vx = rem - vy * G.nx;

  let gMin = vec3<f32>(G.gridMinX, G.gridMinY, G.gridMinZ);
  let gStep = vec3<f32>(G.gridStepX, G.gridStepY, G.gridStepZ);
  let center = gMin + (vec3<f32>(f32(vx), f32(vy), f32(vz)) + 0.5) * gStep;

  var best = seedIn[idx];
  var bestD2 = 1e20;
  if (best.w > 0.5) {
    let diff = center - best.xyz;
    bestD2 = dot(diff, diff);
  }

  let st = J.step;
  let inx = i32(G.nx);
  let iny = i32(G.ny);
  let inz = i32(G.nz);
  let ivx = i32(vx);
  let ivy = i32(vy);
  let ivz = i32(vz);

  for (var dz = -1; dz <= 1; dz = dz + 1) {
    let nz = ivz + dz * st;
    if (nz < 0 || nz >= inz) { continue; }
    let zOff = u32(nz) * strideZ;
    for (var dy = -1; dy <= 1; dy = dy + 1) {
      let ny = ivy + dy * st;
      if (ny < 0 || ny >= iny) { continue; }
      let zyOff = zOff + u32(ny) * G.nx;
      for (var dx = -1; dx <= 1; dx = dx + 1) {
        if (dx == 0 && dy == 0 && dz == 0) { continue; }
        let nx = ivx + dx * st;
        if (nx < 0 || nx >= inx) { continue; }
        let cand = seedIn[zyOff + u32(nx)];
        if (cand.w < 0.5) { continue; }
        let diff = center - cand.xyz;
        let d2 = dot(diff, diff);
        if (d2 < bestD2) {
          bestD2 = d2;
          best = cand;
        }
      }
    }
  }
  seedOut[idx] = best;
}
`;

const CLASSIFY_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read> nearestBuf : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> classOut : array<vec4<f32>>;

fn exactUDist(q : vec3<f32>, gMin : vec3<f32>, gInvStep : vec3<f32>) -> f32 {
  let gf = clamp((q - gMin) * gInvStep, vec3<f32>(0.0), vec3<f32>(f32(G.nx - 1u), f32(G.ny - 1u), f32(G.nz - 1u)));
  let v = vec3<u32>(u32(gf.x), u32(gf.y), u32(gf.z));
  let s = nearestBuf[v.x + G.nx * (v.y + G.ny * v.z)];
  return select(1.0, distance(q, s.xyz), s.w > 0.5);
}

fn rayEscapes(
  p : vec3<f32>,
  dir : vec3<f32>,
  gMin : vec3<f32>,
  gMax : vec3<f32>,
  gInvStep : vec3<f32>,
  hitThresh : f32,
  minAdvance : f32,
) -> bool {
  var t = max(0.0050, hitThresh);
  for (var i = 0; i < 14; i = i + 1) {
    let q = p + dir * t;
    if (
      q.x <= gMin.x + 0.004 || q.x >= gMax.x - 0.004 ||
      q.y <= gMin.y + 0.004 || q.y >= gMax.y - 0.004 ||
      q.z <= gMin.z + 0.004 || q.z >= gMax.z - 0.004
    ) {
      return true;
    }
    let d = exactUDist(q, gMin, gInvStep);
    if (d < hitThresh) { return false; }
    if (d > 0.095) { return true; }
    t += max(minAdvance, d - hitThresh * 0.65);
  }
  return false;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let strideZ = G.nx * G.ny;
  let total = strideZ * G.nz;
  if (idx >= total) { return; }

  let vz = idx / strideZ;
  let rem = idx - vz * strideZ;
  let vy = rem / G.nx;
  let vx = rem - vy * G.nx;

  let gMin = vec3<f32>(G.gridMinX, G.gridMinY, G.gridMinZ);
  let gMax = vec3<f32>(G.gridMaxX, G.gridMaxY, G.gridMaxZ);
  let gStep = vec3<f32>(G.gridStepX, G.gridStepY, G.gridStepZ);
  let gInvStep = vec3<f32>(G.invStepX, G.invStepY, G.invStepZ);
  let p = gMin + (vec3<f32>(f32(vx), f32(vy), f32(vz)) + 0.5) * gStep;

  let nearest = nearestBuf[idx];
  if (nearest.w < 0.5) {
    classOut[idx] = vec4<f32>(p + vec3<f32>(0.0, 2.0, 0.0), 1.0);
    return;
  }

  if (vx == 0u || vx == G.nx - 1u || vy == 0u || vy == G.ny - 1u || vz == 0u || vz == G.nz - 1u) {
    classOut[idx] = nearest;
    return;
  }

  let maxStep = max(gStep.x, max(gStep.y, gStep.z));
  let hitThresh = max(0.0048, maxStep * 0.45);
  let minAdv = max(0.0038, hitThresh * 0.72);
  let D = 0.57735027;
  let S = 0.70710678;
  var horizEscapes = 0;
  if (rayEscapes(p, vec3<f32>( 1.0, 0.0,  0.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
  if (rayEscapes(p, vec3<f32>(-1.0, 0.0,  0.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
  if (rayEscapes(p, vec3<f32>( 0.0, 0.0,  1.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
  if (rayEscapes(p, vec3<f32>( 0.0, 0.0, -1.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
  if (horizEscapes == 0) {
    if (rayEscapes(p, vec3<f32>( S, 0.0,  S), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
    if (rayEscapes(p, vec3<f32>(-S, 0.0,  S), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
    if (rayEscapes(p, vec3<f32>( S, 0.0, -S), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
    if (rayEscapes(p, vec3<f32>(-S, 0.0, -S), gMin, gMax, gInvStep, hitThresh, minAdv)) { horizEscapes += 1; }
  }

  var escapes = horizEscapes;
  if (horizEscapes >= 1) {
    if (rayEscapes(p, vec3<f32>(0.0,  1.0, 0.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
    if (rayEscapes(p, vec3<f32>(0.0, -1.0, 0.0), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
    if (escapes < 3) {
      if (rayEscapes(p, vec3<f32>( D,  D,  D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>(-D,  D,  D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>( D, -D,  D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>(-D, -D,  D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
    }
    if (escapes < 3) {
      if (rayEscapes(p, vec3<f32>( D,  D, -D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>(-D,  D, -D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>( D, -D, -D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
      if (rayEscapes(p, vec3<f32>(-D, -D, -D), gMin, gMax, gInvStep, hitThresh, minAdv)) { escapes += 1; }
    }
  }

  if (horizEscapes >= 1 && escapes >= 3) {
    classOut[idx] = nearest;
  } else {
    classOut[idx] = vec4<f32>(0.0, 0.0, 0.0, -1.0);
  }
}
`;

const OUTER_SEED_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read> classBuf : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> seedOut : array<vec4<f32>>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let strideZ = G.nx * G.ny;
  let total = strideZ * G.nz;
  if (idx >= total) { return; }

  let c = classBuf[idx];
  if (c.w < 0.5) {
    seedOut[idx] = vec4<f32>(0.0);
    return;
  }
  let vz = idx / strideZ;
  let rem = idx - vz * strideZ;
  let vy = rem / G.nx;
  let vx = rem - vy * G.nx;
  let gMin = vec3<f32>(G.gridMinX, G.gridMinY, G.gridMinZ);
  let gStep = vec3<f32>(G.gridStepX, G.gridStepY, G.gridStepZ);
  let center = gMin + (vec3<f32>(f32(vx), f32(vy), f32(vz)) + 0.5) * gStep;
  if (distance(center, c.xyz) < 0.042) {
    seedOut[idx] = c;
  } else {
    seedOut[idx] = vec4<f32>(0.0);
  }
}
`;

const FINALIZE_SDF_WGSL = /* wgsl */ `
${SDF_GRID_PARAMS_STRUCT}
@group(0) @binding(0) var<uniform> G : SdfGridParams;
@group(0) @binding(1) var<storage, read> classBuf : array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> outerJfa : array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> sdfGrid : array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> sdfDistOnly : array<f32>;

fn unpackDisp24(code : f32) -> vec3<f32> {
  if (code < 0.5) { return vec3<f32>(0.0); }
  let v = floor(code - 1.0 + 0.5);
  let iz = floor(v / 65536.0);
  let rem = v - iz * 65536.0;
  let iy = floor(rem / 256.0);
  let ix = rem - iy * 256.0;
  return (vec3<f32>(ix, iy, iz) / 254.0 - 0.5) * 0.50;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let idx = gid.x;
  let strideZ = G.nx * G.ny;
  let total = strideZ * G.nz;
  if (idx >= total) { return; }

  let vz = idx / strideZ;
  let rem = idx - vz * strideZ;
  let vy = rem / G.nx;
  let vx = rem - vy * G.nx;
  let gMin = vec3<f32>(G.gridMinX, G.gridMinY, G.gridMinZ);
  let gStep = vec3<f32>(G.gridStepX, G.gridStepY, G.gridStepZ);
  let center = gMin + (vec3<f32>(f32(vx), f32(vy), f32(vz)) + 0.5) * gStep;

  let cl = classBuf[idx];
  var outVal : vec4<f32>;
  if (cl.w > 0.5) {
    let d = distance(center, cl.xyz);
    outVal = vec4<f32>(d, unpackDisp24(cl.w));
  } else {
    let outerNearest = outerJfa[idx];
    if (outerNearest.w > 0.5) {
      let d = -max(0.002, distance(center, outerNearest.xyz));
      outVal = vec4<f32>(d, unpackDisp24(outerNearest.w));
    } else {
      outVal = vec4<f32>(-0.08, 0.0, 0.0, 0.0);
    }
  }
  sdfGrid[idx] = outVal;
  sdfDistOnly[idx] = outVal.x;
}
`;

// ============================================================================
// Device-Level Pipeline Cache
// ============================================================================
// Compiles all 7 SDF compute shaders once per WebGPU device and caches static
// 16-byte uniform buffers for JFA step radii so every character shares one set
// of pipelines with zero frame-time shader compilation.
// ============================================================================

interface CachedLiveSdfDeviceResources {
  pClearSplat: GpuComputePipelineLike;
  pSplatSkin: GpuComputePipelineLike;
  pSplatResolve: GpuComputePipelineLike;
  pJfa: GpuComputePipelineLike;
  pClassify: GpuComputePipelineLike;
  pOuterSeed: GpuComputePipelineLike;
  pFinalize: GpuComputePipelineLike;
  jfaStepUniforms: Map<number, GpuBufferLike>;
}

const cachedLiveSdfByDevice = new WeakMap<GpuDeviceLike, CachedLiveSdfDeviceResources>();

function getOrCreateLiveSdfDeviceResources(dev: GpuDeviceLike): CachedLiveSdfDeviceResources {
  let res = cachedLiveSdfByDevice.get(dev);
  if (res) return res;

  const compilePipe = (code: string): GpuComputePipelineLike => {
    const module = dev.createShaderModule({ code });
    return dev.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  };

  const jfaStepUniforms = new Map<number, GpuBufferLike>();
  for (const step of JFA_STEP_VALUES) {
    const buf = dev.createBuffer({
      size: 16,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const data = new Int32Array([step, 0, 0, 0]);
    dev.queue.writeBuffer(buf, 0, data);
    jfaStepUniforms.set(step, buf);
  }

  res = {
    pClearSplat: compilePipe(CLEAR_SPLAT_WGSL),
    pSplatSkin: compilePipe(SPLAT_SKIN_WGSL),
    pSplatResolve: compilePipe(SPLAT_RESOLVE_WGSL),
    pJfa: compilePipe(JFA_WGSL),
    pClassify: compilePipe(CLASSIFY_WGSL),
    pOuterSeed: compilePipe(OUTER_SEED_WGSL),
    pFinalize: compilePipe(FINALIZE_SDF_WGSL),
    jfaStepUniforms,
  };
  cachedLiveSdfByDevice.set(dev, res);
  return res;
}

// ============================================================================
// NedoLiveSdf — Shared Per-Character WebGPU Live-Skinned 3D SDF Instance
// ============================================================================

export interface NedoLiveSdfOverlayData {
  readonly texture: DataTexture;
  readonly gridMin: Vector3;
  readonly gridMax: Vector3;
  readonly gridInvStep: Vector3;
  readonly snapAnchorPos: Vector3;
  readonly snapAnchorYaw: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly tilesX: number;
  readonly margin: number;
}

export class NedoLiveSdf {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly totalVoxels: number;
  readonly tilesX: number;
  readonly tilesY: number;
  readonly margin: number;

  readonly gridMin = new Vector3(-0.5, -0.1, -0.5);
  readonly gridMax = new Vector3(0.5, 1.8, 0.5);
  readonly gridStep = new Vector3(1 / 64, 1.9 / 96, 1 / 64);
  readonly gridInvStep = new Vector3(64, 96 / 1.9, 64);

  readonly snapGridMin = new Vector3(-0.5, -0.1, -0.5);
  readonly snapGridMax = new Vector3(0.5, 1.8, 0.5);
  readonly snapGridInvStep = new Vector3(64, 96 / 1.9, 64);
  readonly currAnchorPos = new Vector3();
  currAnchorYaw = 0;
  readonly snapAnchorPos = new Vector3();
  snapAnchorYaw = 0;

  private readonly cloud: SkinnedSurfaceCloud;
  private readonly thinnedIndices: Uint32Array;
  private readonly sampleCount: number;
  private readonly boneFloats = new Float32Array(MAX_NEDO_LIVE_SDF_BONES * 2 * 16);
  private readonly gridParamsBuf = new ArrayBuffer(20 * 4);
  private readonly gridParamsF32 = new Float32Array(this.gridParamsBuf);
  private readonly gridParamsU32 = new Uint32Array(this.gridParamsBuf);

  private readonly cpuDistGrid: Float32Array;
  private hasCpuGrid = false;
  private hasPrevBones = false;
  private lastDispatchMs = -1e9;
  private lastStepMs = 0;
  private disposed = false;

  private gpuDevice: GpuDeviceLike | null = null;
  private gpuRes: CachedLiveSdfDeviceResources | null = null;
  private ready = false;

  private gpuBufParams: GpuBufferLike | null = null;
  private gpuBufBindPos: GpuBufferLike | null = null;
  private gpuBufSkinIdx: GpuBufferLike | null = null;
  private gpuBufSkinWgt: GpuBufferLike | null = null;
  private gpuBufBoneMats: GpuBufferLike | null = null;
  private gpuBufSkinnedSamples: GpuBufferLike | null = null;
  private gpuBufSplatBest: GpuBufferLike | null = null;
  private gpuBufSeedA: GpuBufferLike | null = null;
  private gpuBufSeedB: GpuBufferLike | null = null;
  private gpuBufClass: GpuBufferLike | null = null;
  private gpuBufSdfGrid: GpuBufferLike | null = null;
  private gpuBufDistOnly: GpuBufferLike | null = null;

  private readbackDist: [GpuBufferLike | null, GpuBufferLike | null] = [null, null];
  private readbackPending: [boolean, boolean] = [false, false];
  private readbackIndex = 0;

  private bgClearSplat: object | null = null;
  private bgSplatSkin: object | null = null;
  private bgSplatResolve: object | null = null;
  private bgJfaAtoB: Map<number, object> | null = null;
  private bgJfaBtoA: Map<number, object> | null = null;
  private bgClassify: object | null = null;
  private bgOuterSeed: object | null = null;
  private bgFinalize: object | null = null;

  private overlayDirty = false;
  private overlayTexData: Float32Array | null = null;
  private overlayTexture: DataTexture | null = null;

  constructor(
    meshes: readonly SkinnedMesh[],
    readonly bones: readonly Bone[],
    readonly boneInverses: readonly Matrix4[],
    margin: number,
    nx = 64,
    ny = 96,
    nz = 64,
  ) {
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.totalVoxels = nx * ny * nz;
    this.tilesX = 8;
    this.tilesY = Math.ceil(nz / this.tilesX);
    this.margin = margin;

    this.cloud = buildSkinnedSurfaceSamples(meshes);
    // Deduplicate dense 3.5 mm surface samples onto a grid-matched 7.5 mm cell lattice so
    // WebGPU skin-splatting evaluates ~5x fewer vertices with zero gaps on ~1.5 cm voxels.
    const rawPos = this.cloud.geometry.getAttribute('position');
    const kept: number[] = [];
    const seenCells = new Set<number>();
    const invCell = 1 / 0.0075;
    for (let i = 0; i < this.cloud.sampleCount && kept.length < MAX_PACKED_SAMPLES; i++) {
      const ix = Math.floor(rawPos.getX(i) * invCell) + 4096;
      const iy = Math.floor(rawPos.getY(i) * invCell) + 4096;
      const iz = Math.floor(rawPos.getZ(i) * invCell) + 4096;
      const key = ix + iy * 8192 + iz * 67108864;
      if (seenCells.has(key)) continue;
      seenCells.add(key);
      kept.push(i);
    }
    this.thinnedIndices = new Uint32Array(kept);
    this.sampleCount = this.thinnedIndices.length;
    this.cpuDistGrid = new Float32Array(this.totalVoxels);

    void this.initAsync();
  }

  private async initAsync(): Promise<void> {
    const gpu = await acquireNedoGpuDevice();
    if (!gpu || this.disposed) return;

    try {
      const dev = gpu.device;
      const res = getOrCreateLiveSdfDeviceResources(dev);

      const posAttr = this.cloud.geometry.getAttribute('position');
      const idxAttr = this.cloud.geometry.getAttribute('aSkinIndex');
      const wgtAttr = this.cloud.geometry.getAttribute('aSkinWeight');
      const n = Math.max(1, this.sampleCount);

      const bindPos4 = new Float32Array(n * 4);
      const skinIdx4 = new Uint32Array(n * 4);
      const skinWgt4 = new Float32Array(n * 4);
      for (let i = 0; i < this.sampleCount; i++) {
        const src = this.thinnedIndices[i];
        bindPos4[i * 4] = posAttr.getX(src);
        bindPos4[i * 4 + 1] = posAttr.getY(src);
        bindPos4[i * 4 + 2] = posAttr.getZ(src);
        bindPos4[i * 4 + 3] = 1;

        const maxBi = MAX_NEDO_LIVE_SDF_BONES - 1;
        skinIdx4[i * 4] = Math.max(0, Math.min(maxBi, Math.round(idxAttr.getX(src))));
        skinIdx4[i * 4 + 1] = Math.max(0, Math.min(maxBi, Math.round(idxAttr.getY(src))));
        skinIdx4[i * 4 + 2] = Math.max(0, Math.min(maxBi, Math.round(idxAttr.getZ(src))));
        skinIdx4[i * 4 + 3] = Math.max(0, Math.min(maxBi, Math.round(idxAttr.getW(src))));

        skinWgt4[i * 4] = wgtAttr.getX(src);
        skinWgt4[i * 4 + 1] = wgtAttr.getY(src);
        skinWgt4[i * 4 + 2] = wgtAttr.getZ(src);
        skinWgt4[i * 4 + 3] = wgtAttr.getW(src);
      }

      const makeBuf = (bytes: number, usage: number, initial?: ArrayBufferView): GpuBufferLike => {
        const aligned = Math.max(16, Math.ceil(bytes / 16) * 16);
        const b = dev.createBuffer({ size: aligned, usage: usage | GPU_BUFFER_USAGE.COPY_DST });
        if (initial) dev.queue.writeBuffer(b, 0, initial);
        return b;
      };

      const voxVec4Bytes = this.totalVoxels * 16;
      const voxU32Bytes = this.totalVoxels * 4;

      dev.pushErrorScope?.('validation');

      this.gpuBufParams = makeBuf(80, GPU_BUFFER_USAGE.UNIFORM);
      this.gpuBufBindPos = makeBuf(bindPos4.byteLength, GPU_BUFFER_USAGE.STORAGE, bindPos4);
      this.gpuBufSkinIdx = makeBuf(skinIdx4.byteLength, GPU_BUFFER_USAGE.STORAGE, skinIdx4);
      this.gpuBufSkinWgt = makeBuf(skinWgt4.byteLength, GPU_BUFFER_USAGE.STORAGE, skinWgt4);
      this.gpuBufBoneMats = makeBuf(this.boneFloats.byteLength, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufSkinnedSamples = makeBuf(n * 16, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufSplatBest = makeBuf(voxU32Bytes, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufSeedA = makeBuf(voxVec4Bytes, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufSeedB = makeBuf(voxVec4Bytes, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufClass = makeBuf(voxVec4Bytes, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufSdfGrid = makeBuf(voxVec4Bytes, GPU_BUFFER_USAGE.STORAGE);
      this.gpuBufDistOnly = makeBuf(voxU32Bytes, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_SRC);

      this.readbackDist = [
        dev.createBuffer({ size: voxU32Bytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
        dev.createBuffer({ size: voxU32Bytes, usage: GPU_BUFFER_USAGE.MAP_READ | GPU_BUFFER_USAGE.COPY_DST }),
      ];

      const bind = (p: GpuComputePipelineLike, bufs: GpuBufferLike[]) =>
        dev.createBindGroup({
          layout: p.getBindGroupLayout(0),
          entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })),
        });

      this.bgClearSplat = bind(res.pClearSplat, [this.gpuBufParams, this.gpuBufSplatBest]);
      this.bgSplatSkin = bind(res.pSplatSkin, [
        this.gpuBufParams,
        this.gpuBufBindPos,
        this.gpuBufSkinIdx,
        this.gpuBufSkinWgt,
        this.gpuBufBoneMats,
        this.gpuBufSkinnedSamples,
        this.gpuBufSplatBest,
      ]);
      this.bgSplatResolve = bind(res.pSplatResolve, [
        this.gpuBufParams,
        this.gpuBufSkinnedSamples,
        this.gpuBufSplatBest,
        this.gpuBufSeedA,
      ]);
      this.bgClassify = bind(res.pClassify, [
        this.gpuBufParams,
        this.gpuBufSeedA,
        this.gpuBufClass,
      ]);
      this.bgOuterSeed = bind(res.pOuterSeed, [
        this.gpuBufParams,
        this.gpuBufClass,
        this.gpuBufSeedA,
      ]);
      this.bgFinalize = bind(res.pFinalize, [
        this.gpuBufParams,
        this.gpuBufClass,
        this.gpuBufSeedB,
        this.gpuBufSdfGrid,
        this.gpuBufDistOnly,
      ]);

      this.bgJfaAtoB = new Map();
      this.bgJfaBtoA = new Map();
      for (const [step, stepBuf] of res.jfaStepUniforms.entries()) {
        this.bgJfaAtoB.set(
          step,
          bind(res.pJfa, [this.gpuBufParams, stepBuf, this.gpuBufSeedA, this.gpuBufSeedB]),
        );
        this.bgJfaBtoA.set(
          step,
          bind(res.pJfa, [this.gpuBufParams, stepBuf, this.gpuBufSeedB, this.gpuBufSeedA]),
        );
      }

      if (dev.popErrorScope) {
        const err = await dev.popErrorScope();
        if (err) {
          console.warn('NedoLiveSdf validation error:', err.message);
          this.disposeGpuBuffers();
          return;
        }
      }

      if (this.disposed) {
        this.disposeGpuBuffers();
        return;
      }

      this.gpuDevice = dev;
      this.gpuRes = res;
      this.ready = true;
      // Seed the initial CPU snapshot immediately so shells & collision work on frame 1 even while paused.
      this.updateForFrame(performance.now(), true);
    } catch (err) {
      console.warn('NedoLiveSdf init failed:', err);
      this.disposeGpuBuffers();
    }
  }

  isReady(): boolean {
    return this.ready && !this.disposed;
  }

  hasCpuSnapshot(): boolean {
    return this.hasCpuGrid && !this.disposed;
  }

  getGpuSdfBuffer(): GpuBufferLike | null {
    return this.ready ? this.gpuBufSdfGrid : null;
  }

  getLastStepMs(): number {
    return this.lastStepMs;
  }

  /** Clears previous-frame bone matrices so surface velocity does not spike across teleports. */
  resetHistory(): void {
    this.hasPrevBones = false;
  }

  /** Updates the canonical pelvis/root anchor position and yaw directly from `bones[0]`. */
  private refreshCanonicalAnchor(): void {
    const rEls = this.bones[0]?.matrixWorld.elements;
    if (!rEls) return;
    this.currAnchorPos.set(rEls[12], rEls[13], rEls[14]);
    const xLenH = Math.hypot(rEls[0], rEls[2]);
    if (xLenH > 0.35) {
      this.currAnchorYaw = Math.atan2(-rEls[2], rEls[0]);
    }
  }

  /**
   * Skins all body + worn garment surface samples and rebuilds the live 3D SDF on WebGPU.
   * Safe to invoke from multiple garments in one frame; calls closer than `2 ms` are
   * automatically deduplicated unless `force === true`.
   */
  updateForFrame(nowMs: number, force = false): void {
    if (!this.ready || !this.gpuDevice || !this.gpuRes || this.disposed) return;
    this.refreshCanonicalAnchor();
    if (!force && nowMs - this.lastDispatchMs < 36.0) return;
    // Queue backpressure: never stack multiple 16-pass JFA frames behind an in-flight readback.
    if (!force && (this.readbackPending[0] || this.readbackPending[1])) return;
    this.lastDispatchMs = nowMs;

    const t0 = performance.now();
    const nBones = Math.min(MAX_NEDO_LIVE_SDF_BONES, this.bones.length);
    const prevBase = MAX_NEDO_LIVE_SDF_BONES * 16;

    if (this.hasPrevBones) {
      this.boneFloats.copyWithin(prevBase, 0, nBones * 16);
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let maxPoseDelta = 0;
    for (let i = 0; i < nBones; i++) {
      const b = this.bones[i];
      _tmpSkinMat.multiplyMatrices(b.matrixWorld, this.boneInverses[i]);
      const els = _tmpSkinMat.elements;
      if (this.hasPrevBones) {
        const pOff = prevBase + i * 16;
        for (let k = 0; k < 16; k++) {
          const d = Math.abs(els[k] - this.boneFloats[pOff + k]);
          if (d > maxPoseDelta) maxPoseDelta = d;
        }
      }
      this.boneFloats.set(els, i * 16);

      const bx = b.matrixWorld.elements[12];
      const by = b.matrixWorld.elements[13];
      const bz = b.matrixWorld.elements[14];
      if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
      if (by < minY) minY = by; if (by > maxY) maxY = by;
      if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;
    }

    if (!force && this.hasPrevBones && this.hasCpuGrid && maxPoseDelta < 5e-4) {
      return;
    }

    if (!this.hasPrevBones) {
      this.boneFloats.copyWithin(prevBase, 0, nBones * 16);
      this.hasPrevBones = true;
    }

    // Zero velocity on character teleports (> 1.5 m frame jump).
    if (
      Math.hypot(
        this.boneFloats[12] - this.boneFloats[prevBase + 12],
        this.boneFloats[13] - this.boneFloats[prevBase + 13],
        this.boneFloats[14] - this.boneFloats[prevBase + 14],
      ) > 1.5
    ) {
      this.boneFloats.copyWithin(prevBase, 0, nBones * 16);
    }

    if (!Number.isFinite(minX)) {
      minX = -0.35; maxX = 0.35;
      minY = 0.0; maxY = 1.65;
      minZ = -0.35; maxZ = 0.35;
    }

    // Generous world AABB covering head crown, fingertips, boots, and cloth hover zone.
    this.gridMin.set(minX - 0.19, minY - 0.09, minZ - 0.21);
    this.gridMax.set(maxX + 0.19, maxY + 0.25, maxZ + 0.21);
    this.gridStep.set(
      Math.max(0.4, this.gridMax.x - this.gridMin.x) / this.nx,
      Math.max(0.6, this.gridMax.y - this.gridMin.y) / this.ny,
      Math.max(0.4, this.gridMax.z - this.gridMin.z) / this.nz,
    );
    this.gridMax.set(
      this.gridMin.x + this.gridStep.x * this.nx,
      this.gridMin.y + this.gridStep.y * this.ny,
      this.gridMin.z + this.gridStep.z * this.nz,
    );
    this.gridInvStep.set(1 / this.gridStep.x, 1 / this.gridStep.y, 1 / this.gridStep.z);

    this.gridParamsF32[0] = this.gridMin.x;
    this.gridParamsF32[1] = this.gridMin.y;
    this.gridParamsF32[2] = this.gridMin.z;
    this.gridParamsU32[3] = this.nx;

    this.gridParamsF32[4] = this.gridMax.x;
    this.gridParamsF32[5] = this.gridMax.y;
    this.gridParamsF32[6] = this.gridMax.z;
    this.gridParamsU32[7] = this.ny;

    this.gridParamsF32[8] = this.gridStep.x;
    this.gridParamsF32[9] = this.gridStep.y;
    this.gridParamsF32[10] = this.gridStep.z;
    this.gridParamsU32[11] = this.nz;

    this.gridParamsF32[12] = this.gridInvStep.x;
    this.gridParamsF32[13] = this.gridInvStep.y;
    this.gridParamsF32[14] = this.gridInvStep.z;
    this.gridParamsU32[15] = this.sampleCount;

    this.gridParamsF32[16] = Math.hypot(this.gridStep.x, this.gridStep.y, this.gridStep.z);
    this.gridParamsU32[17] = nBones;
    this.gridParamsU32[18] = 0;
    this.gridParamsU32[19] = 0;

    const dev = this.gpuDevice;
    const res = this.gpuRes;
    dev.queue.writeBuffer(this.gpuBufParams!, 0, this.gridParamsBuf);
    dev.queue.writeBuffer(this.gpuBufBoneMats!, 0, this.boneFloats);

    const wgVox = Math.ceil(this.totalVoxels / 64);
    const wgSamples = Math.ceil(Math.max(1, this.sampleCount) / 64);

    const enc = dev.createCommandEncoder();
    const pass = enc.beginComputePass();

    // 1. Clear atomic splat table -> Skin & splat surface samples -> Resolve seedA
    pass.setPipeline(res.pClearSplat);
    pass.setBindGroup(0, this.bgClearSplat!);
    pass.dispatchWorkgroups(wgVox);

    pass.setPipeline(res.pSplatSkin);
    pass.setBindGroup(0, this.bgSplatSkin!);
    pass.dispatchWorkgroups(wgSamples);

    pass.setPipeline(res.pSplatResolve);
    pass.setBindGroup(0, this.bgSplatResolve!);
    pass.dispatchWorkgroups(wgVox);

    // 2. Outer 6-pass 3D JFA (`seedA` <-> `seedB`, even count lands back in `seedA`)
    const outerSteps = this.ny >= 80
      ? [48, 24, 12, 6, 3, 1]
      : this.ny <= 64
        ? [24, 12, 6, 3, 2, 1]
        : [32, 16, 8, 4, 2, 1];
    pass.setPipeline(res.pJfa);
    for (let i = 0; i < outerSteps.length; i++) {
      const st = outerSteps[i];
      const bg = i % 2 === 0 ? this.bgJfaAtoB!.get(st)! : this.bgJfaBtoA!.get(st)!;
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(wgVox);
    }

    // 3. 14-direction escape-ray interior vs exterior classification -> `classOut`
    pass.setPipeline(res.pClassify);
    pass.setBindGroup(0, this.bgClassify!);
    pass.dispatchWorkgroups(wgVox);

    // 4. Outer-boundary seed into `seedA`, then 5-pass interior JFA (odd count lands in `seedB`)
    pass.setPipeline(res.pOuterSeed);
    pass.setBindGroup(0, this.bgOuterSeed!);
    pass.dispatchWorkgroups(wgVox);

    const innerSteps = this.ny >= 80
      ? [24, 12, 6, 3, 1]
      : this.ny <= 64
        ? [12, 4, 1]
        : [16, 8, 4, 2, 1];
    pass.setPipeline(res.pJfa);
    for (let i = 0; i < innerSteps.length; i++) {
      const st = innerSteps[i];
      const bg = i % 2 === 0 ? this.bgJfaAtoB!.get(st)! : this.bgJfaBtoA!.get(st)!;
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(wgVox);
    }

    // 5. Combine exterior + interior into final `sdfGrid` (vec4) + `sdfDistOnly` (f32)
    pass.setPipeline(res.pFinalize);
    pass.setBindGroup(0, this.bgFinalize!);
    pass.dispatchWorkgroups(wgVox);
    pass.end();

    // Non-blocking double-buffered readback for CPU safety guard & Contour Overlay.
    const slot = this.readbackIndex;
    const rb = this.readbackDist[slot];
    if (rb && !this.readbackPending[0] && !this.readbackPending[1]) {
      const bytes = this.totalVoxels * 4;
      const capMin = this.gridMin.clone();
      const capMax = this.gridMax.clone();
      const capInv = this.gridInvStep.clone();
      const capAx = this.currAnchorPos.x;
      const capAy = this.currAnchorPos.y;
      const capAz = this.currAnchorPos.z;
      const capYaw = this.currAnchorYaw;

      enc.copyBufferToBuffer(this.gpuBufDistOnly!, 0, rb, 0, bytes);
      dev.queue.submit([enc.finish()]);
      this.readbackPending[slot] = true;
      this.readbackIndex = 1 - slot;

      void rb.mapAsync(GPU_MAP_READ).then(
        () => {
          try {
            if (this.disposed) return;
            const view = new Float32Array(rb.getMappedRange(), 0, this.totalVoxels);
            if (Number.isFinite(view[0])) {
              this.cpuDistGrid.set(view);
              this.snapGridMin.copy(capMin);
              this.snapGridMax.copy(capMax);
              this.snapGridInvStep.copy(capInv);
              this.snapAnchorPos.set(capAx, capAy, capAz);
              this.snapAnchorYaw = capYaw;
              this.hasCpuGrid = true;
              this.overlayDirty = true;
            }
          } finally {
            try { rb.unmap(); } catch { /* ignore */ }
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

  /** Writes the current `LiveSdfParams` (20 f32/u32 slots) for `NedoWebGpuSolver`. */
  fillSolverParams(
    outF32: Float32Array,
    outU32: Uint32Array,
    margin: number,
    contactRadius: number,
    stiffness: number,
    anchorDispX = 0,
    anchorDispY = 0,
    anchorDispZ = 0,
  ): void {
    const active = this.isReady() ? 1 : 0;
    outF32[0] = this.gridMin.x;
    outF32[1] = this.gridMin.y;
    outF32[2] = this.gridMin.z;
    outU32[3] = active;

    outF32[4] = this.gridMax.x;
    outF32[5] = this.gridMax.y;
    outF32[6] = this.gridMax.z;
    outF32[7] = margin;

    outF32[8] = this.gridInvStep.x;
    outF32[9] = this.gridInvStep.y;
    outF32[10] = this.gridInvStep.z;
    outF32[11] = contactRadius;

    outU32[12] = this.nx;
    outU32[13] = this.ny;
    outU32[14] = this.nz;
    outF32[15] = stiffness;

    outF32[16] = anchorDispX;
    outF32[17] = anchorDispY;
    outF32[18] = anchorDispZ;
    outU32[19] = 0;
  }

  /**
   * Samples the latest async CPU snapshot at `(x, y, z)`, transporting the point
   * smoothly from the current moving/turning canonical root frame into the snapshot frame.
   */
  sampleCpu(
    x: number,
    y: number,
    z: number,
    out4: Float32Array | Float64Array,
  ): boolean {
    if (!this.hasCpuGrid) return false;

    const rx = x - this.currAnchorPos.x;
    const rz = z - this.currAnchorPos.z;
    const dYaw = wrapAnglePi(this.currAnchorYaw - this.snapAnchorYaw);
    let qx = this.snapAnchorPos.x + rx;
    const qy = y - this.currAnchorPos.y + this.snapAnchorPos.y;
    let qz = this.snapAnchorPos.z + rz;
    let cosY = 1;
    let sinY = 0;
    if (Math.abs(dYaw) > 1e-4) {
      cosY = Math.cos(dYaw);
      sinY = Math.sin(dYaw);
      qx = this.snapAnchorPos.x + rx * cosY - rz * sinY;
      qz = this.snapAnchorPos.z + rx * sinY + rz * cosY;
    }

    const ok = sampleLiveSdfGridCpu(
      this.cpuDistGrid,
      this.nx,
      this.ny,
      this.nz,
      this.snapGridMin.x,
      this.snapGridMin.y,
      this.snapGridMin.z,
      this.snapGridInvStep.x,
      this.snapGridInvStep.y,
      this.snapGridInvStep.z,
      qx,
      qy,
      qz,
      out4,
    );
    if (!ok) return false;

    if (Math.abs(dYaw) > 1e-4) {
      const nx = out4[1];
      const nz = out4[3];
      out4[1] = nx * cosY + nz * sinY;
      out4[3] = -nx * sinY + nz * cosY;
    }
    return true;
  }

  /**
   * Pushes a world point `(x, y, z)` cleanly outside `margin` using up to `maxIters`
   * steps against the live CPU SDF snapshot (with optional outward rear bias).
   */
  pushOutCpu(
    x: number,
    y: number,
    z: number,
    margin: number,
    out3: Float32Array | Float64Array,
    maxIters = 4,
    rearBiasX = 0,
    rearBiasY = 0,
    rearBiasZ = 0,
  ): boolean {
    if (!this.hasCpuGrid) return false;

    let px = x;
    let py = y;
    let pz = z;
    let pushed = false;
    const tmp = _tmpSampleOut;
    const hasRear = Math.hypot(rearBiasX, rearBiasY, rearBiasZ) > 0.5;

    for (let it = 0; it < maxIters; it++) {
      if (!this.sampleCpu(px, py, pz, tmp)) break;
      const gap = margin - tmp[0];
      if (gap <= 1e-4) break;
      let nx = tmp[1];
      let ny = tmp[2];
      let nz = tmp[3];
      if (hasRear && tmp[0] < -0.01) {
        const dotR = nx * rearBiasX + ny * rearBiasY + nz * rearBiasZ;
        if (dotR < -0.15) {
          nx = nx * 0.35 + rearBiasX * 0.65;
          ny = ny * 0.35 + rearBiasY * 0.65;
          nz = nz * 0.35 + rearBiasZ * 0.65;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        }
      }
      const step = Math.min(0.05, gap + 0.0005);
      px += nx * step;
      py += ny * step;
      pz += nz * step;
      pushed = true;
    }

    if (pushed) {
      out3[0] = px;
      out3[1] = py;
      out3[2] = pz;
    }
    return pushed;
  }

  /**
   * Lazily packs `cpuDistGrid` into a tiled 2D `R32F` WebGL2 `DataTexture` ONLY when
   * the debug `Collision Shell` overlay is active, keeping zero overhead when off.
   */
  syncOverlayTexture(): NedoLiveSdfOverlayData | null {
    if (!this.hasCpuGrid) return null;

    const texW = this.nx * this.tilesX;
    const texH = this.ny * this.tilesY;
    if (!this.overlayTexData || !this.overlayTexture) {
      this.overlayTexData = new Float32Array(texW * texH);
      this.overlayTexture = new DataTexture(
        this.overlayTexData,
        texW,
        texH,
        RedFormat,
        FloatType,
      );
      this.overlayTexture.minFilter = NearestFilter;
      this.overlayTexture.magFilter = NearestFilter;
      this.overlayTexture.generateMipmaps = false;
      this.overlayDirty = true;
    }

    if (this.overlayDirty) {
      const dst = this.overlayTexData;
      const src = this.cpuDistGrid;
      const nx = this.nx;
      const ny = this.ny;
      const nz = this.nz;
      const txCount = this.tilesX;
      let idx = 0;
      for (let z = 0; z < nz; z++) {
        const tx = z % txCount;
        const ty = Math.floor(z / txCount);
        const baseX = tx * nx;
        const baseY = ty * ny;
        for (let y = 0; y < ny; y++) {
          const rowOff = (baseY + y) * texW + baseX;
          for (let x = 0; x < nx; x++) {
            dst[rowOff + x] = src[idx++];
          }
        }
      }
      this.overlayTexture.needsUpdate = true;
      this.overlayDirty = false;
    }

    return {
      texture: this.overlayTexture,
      gridMin: this.snapGridMin,
      gridMax: this.snapGridMax,
      gridInvStep: this.snapGridInvStep,
      snapAnchorPos: this.snapAnchorPos,
      snapAnchorYaw: this.snapAnchorYaw,
      nx: this.nx,
      ny: this.ny,
      nz: this.nz,
      tilesX: this.tilesX,
      margin: this.margin,
    };
  }

  private disposeGpuBuffers(): void {
    const bufs = [
      this.gpuBufParams,
      this.gpuBufBindPos,
      this.gpuBufSkinIdx,
      this.gpuBufSkinWgt,
      this.gpuBufBoneMats,
      this.gpuBufSkinnedSamples,
      this.gpuBufSplatBest,
      this.gpuBufSeedA,
      this.gpuBufSeedB,
      this.gpuBufClass,
      this.gpuBufSdfGrid,
      this.gpuBufDistOnly,
      this.readbackDist[0],
      this.readbackDist[1],
    ];
    for (const b of bufs) {
      try { b?.destroy(); } catch { /* ignore */ }
    }
    this.gpuBufParams = null;
    this.gpuBufBindPos = null;
    this.gpuBufSkinIdx = null;
    this.gpuBufSkinWgt = null;
    this.gpuBufBoneMats = null;
    this.gpuBufSkinnedSamples = null;
    this.gpuBufSplatBest = null;
    this.gpuBufSeedA = null;
    this.gpuBufSeedB = null;
    this.gpuBufClass = null;
    this.gpuBufSdfGrid = null;
    this.gpuBufDistOnly = null;
    this.readbackDist = [null, null];
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    this.cloud.geometry.dispose();
    this.disposeGpuBuffers();
    if (this.overlayTexture) {
      this.overlayTexture.dispose();
      this.overlayTexture = null;
      this.overlayTexData = null;
    }
  }
}

const _tmpSampleOut = new Float32Array(4);

// ============================================================================
// WebGL2 Raymarched Contour Overlay (`Collision Shell` Visualization for NeDO)
// ============================================================================
// Renders crisp emerald-green 3D contour rings along the exact live WebGPU SDF
// boundary inside a single bounding-box draw call so enabling Collision Shell in
// NeDO mode shows true 4-bone-skinned deformation with zero rigid-brick boxes.
// ============================================================================

const NEDO_SDF_VIS_VERT = /* glsl */ `
out vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const NEDO_SDF_VIS_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uLiveSdf;
uniform vec3 uGridMin;
uniform vec3 uGridMax;
uniform vec3 uGridInvStep;
uniform vec3 uDims;
uniform float uTilesX;
uniform float uIsoLevel;

in vec3 vWorldPos;
out vec4 fragColor;

ivec2 liveVoxToTexel(ivec3 v) {
  ivec3 dims = ivec3(uDims + 0.5);
  int txCount = int(uTilesX + 0.5);
  ivec3 c = clamp(v, ivec3(0), dims - ivec3(1));
  int tx = c.z - (c.z / txCount) * txCount;
  int ty = c.z / txCount;
  return ivec2(tx * dims.x + c.x, ty * dims.y + c.y);
}

float sampleLiveSdfDist(vec3 p) {
  ivec3 dims = ivec3(uDims + 0.5);
  vec3 g = clamp(
    (p - uGridMin) * uGridInvStep - 0.5,
    vec3(0.0),
    uDims - 1.0 - 1e-4
  );
  ivec3 g0 = ivec3(floor(g));
  ivec3 g1 = min(g0 + ivec3(1), dims - ivec3(1));
  vec3 f = g - vec3(g0);

  float d000 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g0.y, g0.z)), 0).r;
  float d100 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g0.y, g0.z)), 0).r;
  float d010 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g1.y, g0.z)), 0).r;
  float d110 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g1.y, g0.z)), 0).r;
  float d001 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g0.y, g1.z)), 0).r;
  float d101 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g0.y, g1.z)), 0).r;
  float d011 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g1.y, g1.z)), 0).r;
  float d111 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g1.y, g1.z)), 0).r;

  float d00 = mix(d000, d100, f.x);
  float d10 = mix(d010, d110, f.x);
  float d01 = mix(d001, d101, f.x);
  float d11 = mix(d011, d111, f.x);
  return mix(mix(d00, d10, f.y), mix(d01, d11, f.y), f.z);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - ro);
  vec3 invRd = 1.0 / (rd + sign(rd + 1e-8) * 1e-8);
  vec3 t0s = (uGridMin - ro) * invRd;
  vec3 t1s = (uGridMax - ro) * invRd;
  vec3 tSm = min(t0s, t1s);
  vec3 tLg = max(t0s, t1s);
  float tNear = max(max(tSm.x, tSm.y), max(tSm.z, 0.0));
  float tFar = min(min(tLg.x, tLg.y), tLg.z);
  if (tFar <= tNear) discard;

  float t = tNear + 0.002;
  bool hit = false;
  vec3 p = ro + rd * t;
  for (int i = 0; i < 64; i++) {
    if (t >= tFar) break;
    p = ro + rd * t;
    float d = sampleLiveSdfDist(p) - uIsoLevel;
    if (d < 0.0020) {
      hit = true;
      break;
    }
    t += max(0.0045, d * 0.85);
  }
  if (!hit) discard;

  float e = 0.006;
  vec3 n = normalize(vec3(
    sampleLiveSdfDist(p + vec3(e, 0.0, 0.0)) - sampleLiveSdfDist(p - vec3(e, 0.0, 0.0)),
    sampleLiveSdfDist(p + vec3(0.0, e, 0.0)) - sampleLiveSdfDist(p - vec3(0.0, e, 0.0)),
    sampleLiveSdfDist(p + vec3(0.0, 0.0, e)) - sampleLiveSdfDist(p - vec3(0.0, 0.0, e))
  ));

  float ringY = abs(fract(p.y / 0.040 + 0.5) - 0.5) * 0.040;
  float ringX = abs(fract(p.x / 0.050 + 0.5) - 0.5) * 0.050;
  float ringZ = abs(fract(p.z / 0.050 + 0.5) - 0.5) * 0.050;
  float lineY = 1.0 - smoothstep(0.0014, 0.0028, ringY);
  float lineX = (1.0 - smoothstep(0.0013, 0.0026, ringX)) * (1.0 - abs(n.x) * 0.75);
  float lineZ = (1.0 - smoothstep(0.0013, 0.0026, ringZ)) * (1.0 - abs(n.z) * 0.75);
  float grid = max(lineY, max(lineX, lineZ) * 0.72);
  float rim = pow(1.0 - abs(dot(n, -rd)), 2.2);

  float alpha = clamp(grid * 0.62 + rim * 0.28, 0.0, 0.78);
  if (alpha < 0.04) discard;
  vec3 col = mix(vec3(0.28, 0.92, 0.54), vec3(0.55, 1.0, 0.74), rim);
  fragColor = vec4(col, alpha);
}
`;

export interface NedoLiveSdfOverlay {
  readonly group: Group;
  setVisible(visible: boolean): void;
  sync(inst: NedoLiveSdf | null): void;
  dispose(): void;
}

/**
 * Creates a raymarched 3D contour overlay visualizing `NedoLiveSdf`'s exact
 * live-deforming WebGPU collision boundary in world space.
 */
export function createNedoLiveSdfOverlay(
  getLiveSdf?: () => NedoLiveSdf | null,
): NedoLiveSdfOverlay {
  const group = new Group();
  group.name = 'nedo_live_sdf_shell_overlay';
  const geo = new BoxGeometry(1, 1, 1);
  const mat = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: NEDO_SDF_VIS_VERT,
    fragmentShader: NEDO_SDF_VIS_FRAG,
    side: BackSide,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uLiveSdf: { value: null },
      uGridMin: { value: new Vector3() },
      uGridMax: { value: new Vector3() },
      uGridInvStep: { value: new Vector3(1, 1, 1) },
      uDims: { value: new Vector3(64, 96, 64) },
      uTilesX: { value: 8 },
      uIsoLevel: { value: 0.0025 },
    },
  });

  const mesh = new Mesh(geo, mat);
  mesh.name = 'nedo_live_sdf_shell_box';
  mesh.frustumCulled = false;
  mesh.renderOrder = 25;
  mesh.matrixAutoUpdate = false;
  mesh.visible = false;
  group.add(mesh);

  const syncImpl = (inst: NedoLiveSdf | null) => {
    if (!inst || !group.visible) {
      mesh.visible = false;
      return;
    }
    const data = inst.syncOverlayTexture();
    if (!data) {
      mesh.visible = false;
      return;
    }
    const sx = data.gridMax.x - data.gridMin.x;
    const sy = data.gridMax.y - data.gridMin.y;
    const sz = data.gridMax.z - data.gridMin.z;
    if (sx <= 1e-4 || sy <= 1e-4 || sz <= 1e-4) {
      mesh.visible = false;
      return;
    }
    const cx = 0.5 * (data.gridMin.x + data.gridMax.x);
    const cy = 0.5 * (data.gridMin.y + data.gridMax.y);
    const cz = 0.5 * (data.gridMin.z + data.gridMax.z);
    mesh.matrixWorld.makeScale(sx, sy, sz);
    mesh.matrixWorld.setPosition(cx, cy, cz);

    mat.uniforms.uLiveSdf.value = data.texture;
    (mat.uniforms.uGridMin.value as Vector3).copy(data.gridMin);
    (mat.uniforms.uGridMax.value as Vector3).copy(data.gridMax);
    (mat.uniforms.uGridInvStep.value as Vector3).copy(data.gridInvStep);
    (mat.uniforms.uDims.value as Vector3).set(data.nx, data.ny, data.nz);
    mat.uniforms.uTilesX.value = data.tilesX;
    mat.uniforms.uIsoLevel.value = Math.min(0.0028, data.margin);
    mesh.visible = true;
  };

  if (getLiveSdf) {
    mesh.onBeforeRender = () => {
      syncImpl(getLiveSdf());
    };
  }

  return {
    group,
    setVisible(visible: boolean) {
      group.visible = visible;
      if (visible && getLiveSdf) {
        syncImpl(getLiveSdf());
        if (!mesh.visible) {
          // Keep box visible to trigger `onBeforeRender` as soon as first GPU readback arrives.
          mesh.visible = Boolean(getLiveSdf()?.hasCpuSnapshot());
        }
      } else if (!visible) {
        mesh.visible = false;
      }
    },
    sync: syncImpl,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
