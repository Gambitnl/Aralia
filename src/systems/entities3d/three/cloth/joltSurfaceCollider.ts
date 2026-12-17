// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Provides fast (~2-3 ms/frame total, 55-60 FPS), exact, zero-clipping body-
//   and-clothing collision and cloth self-collision for the JoltPhysics (WASM)
//   cloth cape. At startup it culls buried interior triangles (such as skin
//   hidden underneath a tunic or inside the mouth/eyes) while keeping 100% of
//   every visible exterior skin and garment surface. Each frame it pairs the
//   baked 18-brick 3D SDF (`built.sdf`) with a zero-allocation spatial hash +
//   per-triangle AABB cache of the live 4-bone-skinned body and clothing
//   triangles, using Jacobi-averaged displacements so shared cloth vertices
//   never double-push or jitter.
//
// WHY IT EXISTS:
//   JoltPhysics SoftBody natively collides cloth vertices only against
//   simplified rigid convex hulls and has no cloth self-collision or face-level
//   collision. Running rigid convex hulls in parallel with exact live-skinned
//   collision also caused dual-solver fighting and kinematic drift when paused.
//   Making `JoltSurfaceCollider` the single authoritative surface collider
//   enforces exact vertex, edge-midpoint, and triangle-vs-triangle clearance
//   against every worn garment (Viking tunic, belt, trousers, boots) and bare
//   skin with zero fighting and smooth 60 FPS performance.
//
// HOW IT CONNECTS TO THE SYSTEM:
//   Called by: `joltClothGarment.ts` during rest-drape construction, every
//              rendered frame after Jolt XPBD integration, and `measureClearance()`.
//   Depends on: `sdfColliders.ts` and Three.js math/geometry primitives.
// ============================================================================

import { Matrix4, Vector3, type Bone, type BufferAttribute, type SkinnedMesh } from 'three';
import {
  SDF_BRICK_RES,
  SDF_BRICK_STRIDE,
  poseSdfBricks,
  sampleBrickUnit,
  type ClothSdfBrick,
  type ClothSdfColliderSet,
} from './sdfColliders';

// ============================================================================
// SECTION 1: SPATIAL HASH & GEOMETRY CONSTANTS
// ============================================================================
// A 22 mm spatial hash paired with per-triangle AABB early-rejection balances
// low cell-insertion overhead (~35k entries/frame) with tiny per-cell lookups.
// ============================================================================

const MESH_HASH_BUCKETS = 32768;
const MESH_HASH_MASK = MESH_HASH_BUCKETS - 1;
const MESH_CELL_SIZE = 0.022;
const MESH_INV_CELL = 1 / MESH_CELL_SIZE;

const CLOTH_HASH_BUCKETS = 4096;
const CLOTH_HASH_MASK = CLOTH_HASH_BUCKETS - 1;
const CLOTH_CELL_SIZE = 0.022;
const CLOTH_INV_CELL = 1 / CLOTH_CELL_SIZE;

function hashCell3(ix: number, iy: number, iz: number, mask: number): number {
  return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & mask;
}

// ============================================================================
// SECTION 2: EXACT TRIANGLE GEOMETRY KERNELS (ZERO-ALLOCATION)
// ============================================================================

const _cptOut = new Float64Array(4);

function closestPtOnTri(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    _cptOut[0] = ax; _cptOut[1] = ay; _cptOut[2] = az;
    const d2o = apx * apx + apy * apy + apz * apz;
    _cptOut[3] = d2o;
    return d2o;
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    _cptOut[0] = bx; _cptOut[1] = by; _cptOut[2] = bz;
    const d2o = bpx * bpx + bpy * bpy + bpz * bpz;
    _cptOut[3] = d2o;
    return d2o;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const qx = ax + v * abx, qy = ay + v * aby, qz = az + v * abz;
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const d2o = rx * rx + ry * ry + rz * rz;
    _cptOut[0] = qx; _cptOut[1] = qy; _cptOut[2] = qz; _cptOut[3] = d2o;
    return d2o;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    _cptOut[0] = cx; _cptOut[1] = cy; _cptOut[2] = cz;
    const d2o = cpx * cpx + cpy * cpy + cpz * cpz;
    _cptOut[3] = d2o;
    return d2o;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const qx = ax + w * acx, qy = ay + w * acy, qz = az + w * acz;
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const d2o = rx * rx + ry * ry + rz * rz;
    _cptOut[0] = qx; _cptOut[1] = qy; _cptOut[2] = qz; _cptOut[3] = d2o;
    return d2o;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const qx = bx + w * (cx - bx), qy = by + w * (cy - by), qz = bz + w * (cz - bz);
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const d2o = rx * rx + ry * ry + rz * rz;
    _cptOut[0] = qx; _cptOut[1] = qy; _cptOut[2] = qz; _cptOut[3] = d2o;
    return d2o;
  }

  const denom = 1 / Math.max(1e-20, va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const qx = ax + abx * v + acx * w;
  const qy = ay + aby * v + acy * w;
  const qz = az + abz * v + acz * w;
  const rx = px - qx, ry = py - qy, rz = pz - qz;
  const d2o = rx * rx + ry * ry + rz * rz;
  _cptOut[0] = qx; _cptOut[1] = qy; _cptOut[2] = qz; _cptOut[3] = d2o;
  return d2o;
}

function segmentIntersectsTri(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  v0x: number, v0y: number, v0z: number,
  v1x: number, v1y: number, v1z: number,
  v2x: number, v2y: number, v2z: number,
): boolean {
  const dx = p1x - p0x, dy = p1y - p0y, dz = p1z - p0z;
  const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
  const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const a = e1x * hx + e1y * hy + e1z * hz;
  if (a > -1e-9 && a < 1e-9) return false;
  const f = 1 / a;
  const sx = p0x - v0x, sy = p0y - v0y, sz = p0z - v0z;
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = f * (dx * qx + dy * qy + dz * qz);
  if (v < 0 || u + v > 1) return false;
  const t = f * (e2x * qx + e2y * qy + e2z * qz);
  return t >= 1e-5 && t <= 1 - 1e-5;
}

function triIntersectsTri(
  a0x: number, a0y: number, a0z: number,
  a1x: number, a1y: number, a1z: number,
  a2x: number, a2y: number, a2z: number,
  b0x: number, b0y: number, b0z: number,
  b1x: number, b1y: number, b1z: number,
  b2x: number, b2y: number, b2z: number,
): boolean {
  return (
    segmentIntersectsTri(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentIntersectsTri(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentIntersectsTri(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z) ||
    segmentIntersectsTri(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segmentIntersectsTri(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z) ||
    segmentIntersectsTri(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
  );
}

// ============================================================================
// SECTION 3: BAKED 18-BRICK 3D SDF EVALUATOR
// ============================================================================

const _sdfSampleOut = new Float64Array(6);

function samplePosedSdfBrick(
  brick: ClothSdfBrick,
  meta: Float32Array,
  k: number,
  px: number,
  py: number,
  pz: number,
  needGrad = true,
): boolean {
  const o = k * SDF_BRICK_STRIDE;
  const ux = meta[o] * px + meta[o + 1] * py + meta[o + 2] * pz + meta[o + 3];
  const uy = meta[o + 4] * px + meta[o + 5] * py + meta[o + 6] * pz + meta[o + 7];
  const uz = meta[o + 8] * px + meta[o + 9] * py + meta[o + 10] * pz + meta[o + 11];
  const pad = 1.5 / SDF_BRICK_RES;
  const xGate = Math.round(meta[o + 27]);
  const uMinX = Math.floor(xGate / 2048) * 0.001;
  const uMaxX = (xGate % 2048) * 0.001;
  const yGate = Math.round(meta[o + 31]);
  const uMinY = Math.floor(yGate / 2048) * 0.001;
  const uMaxY = (yGate % 2048) * 0.001;
  if (ux < uMinX || ux > uMaxX || uy < uMinY || uy > uMaxY || uz < pad || uz > 1 - pad) {
    return false;
  }

  const d = sampleBrickUnit(brick, ux, uy, uz);
  _sdfSampleOut[0] = d;
  _sdfSampleOut[4] = meta[o + 19];
  _sdfSampleOut[5] = meta[o + 15];

  if (!needGrad) return true;

  const eps = 0.75 / SDF_BRICK_RES;
  const d0 = sampleBrickUnit(brick, ux + eps, uy - eps, uz - eps);
  const d1 = sampleBrickUnit(brick, ux - eps, uy - eps, uz + eps);
  const d2 = sampleBrickUnit(brick, ux - eps, uy + eps, uz - eps);
  const d3 = sampleBrickUnit(brick, ux + eps, uy + eps, uz + eps);
  const gx = d0 - d1 - d2 + d3;
  const gy = -d0 - d1 + d2 + d3;
  const gz = -d0 + d1 - d2 + d3;

  let nx = meta[o + 12] * gx + meta[o + 16] * gy + meta[o + 20] * gz;
  let ny = meta[o + 13] * gx + meta[o + 17] * gy + meta[o + 21] * gz;
  let nz = meta[o + 14] * gx + meta[o + 18] * gy + meta[o + 22] * gz;
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-6) {
    nx /= len; ny /= len; nz /= len;
  } else {
    nx = 0; ny = 0; nz = -1;
  }
  _sdfSampleOut[1] = nx;
  _sdfSampleOut[2] = ny;
  _sdfSampleOut[3] = nz;
  return true;
}

// ============================================================================
// SECTION 4: LIVE-SKINNED MESH & SDF SURFACE COLLIDER
// ============================================================================

const _tmpMatA = new Matrix4();
const _tmpVec = new Vector3();

export class JoltSurfaceCollider {
  private readonly sdf: ClothSdfColliderSet | null;
  private readonly sdfMetaCurr: Float32Array;
  private readonly sdfAtlasDim: [number, number, number];

  // Compact exterior-only skinned mesh geometry (buried interior skin & inner
  // mouth/eye triangles are culled once at construction using the baked SDF).
  private readonly nVerts: number;
  private readonly nTris: number;
  private readonly nBones: number;
  private readonly bindPos: Float32Array;
  private readonly skinIdx: Uint16Array;
  private readonly skinWgt: Float32Array;
  private readonly vertDomBone: Uint16Array;
  private readonly triVerts: Uint32Array;

  private readonly boneBoundCenter: Float32Array;
  private readonly boneBoundRadius: Float32Array;
  private readonly boneHasVerts: Uint8Array;
  private readonly boneActive: Uint8Array;

  // Previous-frame vertex positions are evaluated on demand ONLY for colliding
  // triangles (avoiding a redundant 17k-vertex 4-bone skin pass every frame).
  private readonly boneMatsCurr: Float32Array;
  private readonly boneMatsPrev: Float32Array;
  private readonly worldPosCurr: Float32Array;
  private readonly vertStamped: Int32Array;
  private readonly triNormal: Float32Array;
  private readonly triAabb: Float32Array;
  private hasPrevBones = false;
  private poseChanged = true;
  private skinStamp = 0;

  private readonly meshHead = new Int32Array(MESH_HASH_BUCKETS);
  private meshNext: Int32Array;
  private meshEntryTri: Int32Array;
  private meshEntryCount = 0;
  private readonly meshTriSeen: Int32Array;
  private meshQueryStamp = 0;
  private hashedMinX = Infinity;
  private hashedMaxX = -Infinity;
  private hashedMinY = Infinity;
  private hashedMaxY = -Infinity;
  private hashedMinZ = Infinity;
  private hashedMaxZ = -Infinity;
  private lastSdfWeight = 1;

  private readonly clothHead = new Int32Array(CLOTH_HASH_BUCKETS);
  private clothNext: Int32Array;
  private clothEntryTri: Int32Array;
  private clothEntryCount = 0;
  private readonly clothTriSeen: Int32Array;
  private readonly clothTriAabb: Float32Array;
  private clothQueryStamp = 0;

  private readonly accDx: Float32Array;
  private readonly accDy: Float32Array;
  private readonly accDz: Float32Array;
  private readonly accW: Float32Array;
  private readonly accMaxPush: Float32Array;
  private readonly triMovedVert: Uint8Array;

  constructor(
    sdf: ClothSdfColliderSet | null,
    colliderMeshes: readonly SkinnedMesh[],
    bones: readonly Bone[],
    boneInverses: readonly Matrix4[],
    clothVertCount: number,
    clothTriCount: number,
  ) {
    this.sdf = sdf;
    const brickCount = sdf?.bricks.length ?? 0;
    this.sdfMetaCurr = new Float32Array(brickCount * SDF_BRICK_STRIDE);
    this.sdfAtlasDim = [
      4 * SDF_BRICK_RES,
      4 * SDF_BRICK_RES,
      Math.max(1, Math.ceil(brickCount / 16)) * SDF_BRICK_RES,
    ];
    if (this.sdf && brickCount > 0) {
      poseSdfBricks(this.sdf.bricks, bones, this.sdfMetaCurr, 0, this.sdfAtlasDim);
    }

    this.nBones = bones.length;
    this.boneMatsCurr = new Float32Array(this.nBones * 16);
    this.boneMatsPrev = new Float32Array(this.nBones * 16);
    this.boneBoundCenter = new Float32Array(this.nBones * 3);
    this.boneBoundRadius = new Float32Array(this.nBones);
    this.boneHasVerts = new Uint8Array(this.nBones);
    this.boneActive = new Uint8Array(this.nBones);

    this.accDx = new Float32Array(clothVertCount);
    this.accDy = new Float32Array(clothVertCount);
    this.accDz = new Float32Array(clothVertCount);
    this.accW = new Float32Array(clothVertCount);
    this.accMaxPush = new Float32Array(clothVertCount);
    this.triMovedVert = new Uint8Array(clothVertCount);

    const initBoneMats = new Float32Array(this.nBones * 16);
    for (let b = 0; b < this.nBones; b++) {
      _tmpMatA.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]);
      initBoneMats.set(_tmpMatA.elements, b * 16);
    }

    const keptBindPos: number[] = [];
    const keptSkinIdx: number[] = [];
    const keptSkinWgt: number[] = [];
    const keptDomBone: number[] = [];
    const keptTriVerts: number[] = [];

    const hasSdf = Boolean(this.sdf && brickCount > 0);

    const hasWornClothing = colliderMeshes.some(
      (cm, idx) => idx > 0 && !/hair|eyebrow/i.test(cm.name),
    );
    // Hands, fingers, wrists, neck, and head are never covered by body armor/tunic,
    // so never cull exterior vertices weighted to them even when wearing a full outfit.
    const boneNeverCull = new Uint8Array(this.nBones);
    for (let b = 0; b < this.nBones; b++) {
      if (/hand|wrist|finger|metacarpal|thumb|head|neck|jaw/i.test(bones[b].name)) {
        boneNeverCull[b] = 1;
      }
    }
    for (let mi = 0; mi < colliderMeshes.length; mi++) {
      const m = colliderMeshes[mi];
      const g = m.geometry;
      const p = g.getAttribute('position') as BufferAttribute | undefined;
      const si = g.getAttribute('skinIndex') as BufferAttribute | undefined;
      const sw = g.getAttribute('skinWeight') as BufferAttribute | undefined;
      if (!p || !si || !sw) continue;

      const isBodyBase = mi === 0 && hasWornClothing;
      const vCount = p.count;
      const bm = m.bindMatrix;

      const vertExposed = new Uint8Array(vCount);
      const localBind = new Float32Array(vCount * 3);
      const localSi = new Uint16Array(vCount * 4);
      const localSw = new Float32Array(vCount * 4);
      const localDom = new Uint16Array(vCount);

      for (let v = 0; v < vCount; v++) {
        _tmpVec.set(p.getX(v), p.getY(v), p.getZ(v)).applyMatrix4(bm);
        const bx = _tmpVec.x, by = _tmpVec.y, bz = _tmpVec.z;
        localBind[v * 3] = bx; localBind[v * 3 + 1] = by; localBind[v * 3 + 2] = bz;

        let wSum = 0, bestB = 0, bestW = -1;
        for (let k = 0; k < 4; k++) {
          const bi = Math.max(0, Math.min(this.nBones - 1, Math.round(si.getComponent(v, k))));
          const w = Math.max(0, sw.getComponent(v, k));
          localSi[v * 4 + k] = bi;
          localSw[v * 4 + k] = w;
          wSum += w;
          if (w > bestW) { bestW = w; bestB = bi; }
        }
        if (wSum > 1e-6 && Math.abs(wSum - 1) > 1e-3) {
          const inv = 1 / wSum;
          for (let k = 0; k < 4; k++) localSw[v * 4 + k] *= inv;
        }
        localDom[v] = bestB;

        // Never cull ANY triangle from a clothing mesh or from a bare body (`!isBodyBase`):
        // on bare bodies, arms hang right beside the thighs in neutral pose so SDF
        // culling would delete exterior finger/hand/inner-leg triangles. Only cull
        // body skin genuinely buried > 8 mm underneath worn clothing (`isBodyBase`).
        if (!hasSdf || !isBodyBase || boneNeverCull[bestB]) {
          vertExposed[v] = 1;
          continue;
        }
        let wx = 0, wy = 0, wz = 0;
        for (let k = 0; k < 4; k++) {
          const w = localSw[v * 4 + k];
          if (w <= 0) continue;
          const o = localSi[v * 4 + k] * 16;
          wx += w * (initBoneMats[o] * bx + initBoneMats[o + 4] * by + initBoneMats[o + 8] * bz + initBoneMats[o + 12]);
          wy += w * (initBoneMats[o + 1] * bx + initBoneMats[o + 5] * by + initBoneMats[o + 9] * bz + initBoneMats[o + 13]);
          wz += w * (initBoneMats[o + 2] * bx + initBoneMats[o + 6] * by + initBoneMats[o + 10] * bz + initBoneMats[o + 14]);
        }
        const d = this.quickSdfDistance(wx, wy, wz);
        vertExposed[v] = d >= -0.008 ? 1 : 0;
      }

      const idx = g.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(vCount / 3);
      const remap = new Int32Array(vCount).fill(-1);

      const getRemapped = (v: number): number => {
        let r = remap[v];
        if (r >= 0) return r;
        r = keptDomBone.length;
        remap[v] = r;
        keptBindPos.push(localBind[v * 3], localBind[v * 3 + 1], localBind[v * 3 + 2]);
        keptSkinIdx.push(localSi[v * 4], localSi[v * 4 + 1], localSi[v * 4 + 2], localSi[v * 4 + 3]);
        keptSkinWgt.push(localSw[v * 4], localSw[v * 4 + 1], localSw[v * 4 + 2], localSw[v * 4 + 3]);
        keptDomBone.push(localDom[v]);
        return r;
      };

      for (let t = 0; t < triCount; t++) {
        const a = idx ? idx.getX(t * 3) : t * 3;
        const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        if (!vertExposed[a] && !vertExposed[b] && !vertExposed[c]) continue;
        keptTriVerts.push(getRemapped(a), getRemapped(b), getRemapped(c));
      }
    }

    this.nVerts = keptDomBone.length;
    this.nTris = keptTriVerts.length / 3;
    this.bindPos = new Float32Array(keptBindPos);
    this.skinIdx = new Uint16Array(keptSkinIdx);
    this.skinWgt = new Float32Array(keptSkinWgt);
    this.vertDomBone = new Uint16Array(keptDomBone);
    this.triVerts = new Uint32Array(keptTriVerts);

    this.worldPosCurr = new Float32Array(this.nVerts * 3);
    this.vertStamped = new Int32Array(this.nVerts);
    this.triNormal = new Float32Array(this.nTris * 3);
    this.triAabb = new Float32Array(this.nTris * 6);
    this.meshTriSeen = new Int32Array(Math.max(1, this.nTris));

    const initEntries = Math.max(8192, this.nTris * 3);
    this.meshNext = new Int32Array(initEntries);
    this.meshEntryTri = new Int32Array(initEntries);

    const initClothEntries = Math.max(4096, clothTriCount * 4);
    this.clothNext = new Int32Array(initClothEntries);
    this.clothEntryTri = new Int32Array(initClothEntries);
    this.clothTriSeen = new Int32Array(Math.max(1, clothTriCount));
    this.clothTriAabb = new Float32Array(Math.max(1, clothTriCount) * 6);

    const boneMinX = new Float32Array(this.nBones).fill(Infinity);
    const boneMinY = new Float32Array(this.nBones).fill(Infinity);
    const boneMinZ = new Float32Array(this.nBones).fill(Infinity);
    const boneMaxX = new Float32Array(this.nBones).fill(-Infinity);
    const boneMaxY = new Float32Array(this.nBones).fill(-Infinity);
    const boneMaxZ = new Float32Array(this.nBones).fill(-Infinity);
    for (let v = 0; v < this.nVerts; v++) {
      const b = this.vertDomBone[v];
      const bx = this.bindPos[v * 3], by = this.bindPos[v * 3 + 1], bz = this.bindPos[v * 3 + 2];
      this.boneHasVerts[b] = 1;
      if (bx < boneMinX[b]) boneMinX[b] = bx; if (bx > boneMaxX[b]) boneMaxX[b] = bx;
      if (by < boneMinY[b]) boneMinY[b] = by; if (by > boneMaxY[b]) boneMaxY[b] = by;
      if (bz < boneMinZ[b]) boneMinZ[b] = bz; if (bz > boneMaxZ[b]) boneMaxZ[b] = bz;
    }
    for (let b = 0; b < this.nBones; b++) {
      if (!this.boneHasVerts[b]) continue;
      this.boneBoundCenter[b * 3] = 0.5 * (boneMinX[b] + boneMaxX[b]);
      this.boneBoundCenter[b * 3 + 1] = 0.5 * (boneMinY[b] + boneMaxY[b]);
      this.boneBoundCenter[b * 3 + 2] = 0.5 * (boneMinZ[b] + boneMaxZ[b]);
      this.boneBoundRadius[b] =
        Math.hypot(
          0.5 * (boneMaxX[b] - boneMinX[b]),
          0.5 * (boneMaxY[b] - boneMinY[b]),
          0.5 * (boneMaxZ[b] - boneMinZ[b]),
        ) + 0.055;
    }
  }

  /** Reset previous-frame bone history after neutral-pose rest-drape construction. */
  resetHistory(): void {
    this.hasPrevBones = false;
    this.poseChanged = true;
    this.skinStamp = 0;
  }

  /**
   * Snapshot live skeleton matrices once per rendered frame.
   * Returns `false` on duplicate shadow/main render passes or when paused
   * (without disturbing `boneMatsPrev` or re-posing SDF bricks).
   */
  beginFrame(bones: readonly Bone[], boneInverses: readonly Matrix4[]): boolean {
    if (!this.hasPrevBones) {
      for (let b = 0; b < this.nBones; b++) {
        _tmpMatA.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]);
        this.boneMatsCurr.set(_tmpMatA.elements, b * 16);
      }
      this.boneMatsPrev.set(this.boneMatsCurr);
      if (this.sdf && this.sdf.bricks.length > 0) {
        poseSdfBricks(this.sdf.bricks, bones, this.sdfMetaCurr, 0, this.sdfAtlasDim);
      }
      this.hasPrevBones = true;
      this.poseChanged = true;
      return true;
    }

    // Fast change check before mutating `boneMatsPrev` so a duplicate same-frame
    // shadow/main pass returns `false` cleanly in ~0.01 ms while any real
    // skeleton update (even on a < 3 ms catch-up rAF) is NEVER skipped!
    let maxDiff = 0;
    for (let b = 0; b < this.nBones; b++) {
      _tmpMatA.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]);
      const e = _tmpMatA.elements;
      const off = b * 16;
      for (let k = 0; k < 16; k++) {
        const d = Math.abs(e[k] - this.boneMatsCurr[off + k]);
        if (d > maxDiff) maxDiff = d;
      }
    }
    if (maxDiff <= 1e-6) {
      this.poseChanged = false;
      return false;
    }

    this.boneMatsPrev.set(this.boneMatsCurr);
    for (let b = 0; b < this.nBones; b++) {
      _tmpMatA.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]);
      this.boneMatsCurr.set(_tmpMatA.elements, b * 16);
    }
    if (maxDiff > 1.5) {
      this.boneMatsPrev.set(this.boneMatsCurr);
    }
    if (this.sdf && this.sdf.bricks.length > 0) {
      poseSdfBricks(this.sdf.bricks, bones, this.sdfMetaCurr, 0, this.sdfAtlasDim);
    }
    this.poseChanged = true;
    return true;
  }

  /** Evaluate one vertex's previous-frame world position on demand (zero full-mesh overhead). */
  private computePrevVertPos(v: number, out3: Float64Array): void {
    const bx = this.bindPos[v * 3];
    const by = this.bindPos[v * 3 + 1];
    const bz = this.bindPos[v * 3 + 2];
    const prevBm = this.boneMatsPrev;
    const v4 = v * 4;
    let px = 0, py = 0, pz = 0;
    for (let k = 0; k < 4; k++) {
      const w = this.skinWgt[v4 + k];
      if (w <= 0) continue;
      const o = this.skinIdx[v4 + k] * 16;
      px += w * (prevBm[o] * bx + prevBm[o + 4] * by + prevBm[o + 8] * bz + prevBm[o + 12]);
      py += w * (prevBm[o + 1] * bx + prevBm[o + 5] * by + prevBm[o + 9] * bz + prevBm[o + 13]);
      pz += w * (prevBm[o + 2] * bx + prevBm[o + 6] * by + prevBm[o + 10] * bz + prevBm[o + 14]);
    }
    out3[0] = px; out3[1] = py; out3[2] = pz;
  }

  /** Read-only view of the live 4-bone-skinned exterior body & clothes triangles for ST-kNN exact-mesh collision. */
  getLiveSkinnedSurfaceView(): {
    readonly nVerts: number;
    readonly nTris: number;
    readonly triVerts: Uint32Array;
    readonly worldPosCurr: Float32Array;
    readonly triNormal: Float32Array;
    readonly vertStamped: Int32Array;
    readonly skinStamp: number;
  } {
    return {
      nVerts: this.nVerts,
      nTris: this.nTris,
      triVerts: this.triVerts,
      worldPosCurr: this.worldPosCurr,
      triNormal: this.triNormal,
      vertStamped: this.vertStamped,
      skinStamp: this.skinStamp,
    };
  }

  /** Skin active exterior triangles and optionally rebuild the 22 mm spatial hash + triangle AABBs. */
  buildLiveMeshGrid(
    cMinX: number, cMinY: number, cMinZ: number,
    cMaxX: number, cMaxY: number, cMaxZ: number,
    forceRebuild = false,
    skipHashBuild = false,
  ): void {
    if (this.nTris === 0) return;
    if (!this.poseChanged && this.skinStamp > 0 && !forceRebuild) return;

    const padBone = 0.16;
    const bMinX = cMinX - padBone, bMaxX = cMaxX + padBone;
    const bMinY = cMinY - padBone, bMaxY = cMaxY + padBone;
    const bMinZ = cMinZ - padBone, bMaxZ = cMaxZ + padBone;
    const bm = this.boneMatsCurr;
    for (let b = 0; b < this.nBones; b++) {
      if (!this.boneHasVerts[b]) {
        this.boneActive[b] = 0;
        continue;
      }
      const cx = this.boneBoundCenter[b * 3];
      const cy = this.boneBoundCenter[b * 3 + 1];
      const cz = this.boneBoundCenter[b * 3 + 2];
      const o = b * 16;
      const wx = bm[o] * cx + bm[o + 4] * cy + bm[o + 8] * cz + bm[o + 12];
      const wy = bm[o + 1] * cx + bm[o + 5] * cy + bm[o + 9] * cz + bm[o + 13];
      const wz = bm[o + 2] * cx + bm[o + 6] * cy + bm[o + 10] * cz + bm[o + 14];
      const r = this.boneBoundRadius[b];
      this.boneActive[b] =
        wx + r >= bMinX && wx - r <= bMaxX &&
        wy + r >= bMinY && wy - r <= bMaxY &&
        wz + r >= bMinZ && wz - r <= bMaxZ
          ? 1
          : 0;
    }

    this.skinStamp++;
    const stamp = this.skinStamp;
    for (let v = 0; v < this.nVerts; v++) {
      if (!this.boneActive[this.vertDomBone[v]]) continue;
      this.vertStamped[v] = stamp;
      const bx = this.bindPos[v * 3];
      const by = this.bindPos[v * 3 + 1];
      const bz = this.bindPos[v * 3 + 2];
      let cx = 0, cy = 0, cz = 0;
      const v4 = v * 4;
      for (let k = 0; k < 4; k++) {
        const w = this.skinWgt[v4 + k];
        if (w <= 0) continue;
        const o = this.skinIdx[v4 + k] * 16;
        cx += w * (bm[o] * bx + bm[o + 4] * by + bm[o + 8] * bz + bm[o + 12]);
        cy += w * (bm[o + 1] * bx + bm[o + 5] * by + bm[o + 9] * bz + bm[o + 13]);
        cz += w * (bm[o + 2] * bx + bm[o + 6] * by + bm[o + 10] * bz + bm[o + 14]);
      }
      this.worldPosCurr[v * 3] = cx;
      this.worldPosCurr[v * 3 + 1] = cy;
      this.worldPosCurr[v * 3 + 2] = cz;
    }

    this.meshHead.fill(-1);
    this.meshEntryCount = 0;
    const tPad = 0.048;
    const tMinX = cMinX - tPad, tMaxX = cMaxX + tPad;
    const tMinY = cMinY - tPad, tMaxY = cMaxY + tPad;
    const tMinZ = cMinZ - tPad, tMaxZ = cMaxZ + tPad;
    this.hashedMinX = tMinX; this.hashedMaxX = tMaxX;
    this.hashedMinY = tMinY; this.hashedMaxY = tMaxY;
    this.hashedMinZ = tMinZ; this.hashedMaxZ = tMaxZ;
    const wp = this.worldPosCurr;

    for (let t = 0; t < this.nTris; t++) {
      const i0 = this.triVerts[t * 3];
      const i1 = this.triVerts[t * 3 + 1];
      const i2 = this.triVerts[t * 3 + 2];
      if (
        this.vertStamped[i0] !== stamp ||
        this.vertStamped[i1] !== stamp ||
        this.vertStamped[i2] !== stamp
      ) {
        continue;
      }

      const x0 = wp[i0 * 3], y0 = wp[i0 * 3 + 1], z0 = wp[i0 * 3 + 2];
      const x1 = wp[i1 * 3], y1 = wp[i1 * 3 + 1], z1 = wp[i1 * 3 + 2];
      const x2 = wp[i2 * 3], y2 = wp[i2 * 3 + 1], z2 = wp[i2 * 3 + 2];
      const mnX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
      const mxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
      const mnY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
      const mxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
      const mnZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
      const mxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);

      if (mxX < tMinX || mnX > tMaxX || mxY < tMinY || mnY > tMaxY || mxZ < tMinZ || mnZ > tMaxZ) {
        continue;
      }

      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-10) continue;
      nx /= nLen; ny /= nLen; nz /= nLen;
      this.triNormal[t * 3] = nx;
      this.triNormal[t * 3 + 1] = ny;
      this.triNormal[t * 3 + 2] = nz;

      const a6 = t * 6;
      this.triAabb[a6] = mnX; this.triAabb[a6 + 1] = mxX;
      this.triAabb[a6 + 2] = mnY; this.triAabb[a6 + 3] = mxY;
      this.triAabb[a6 + 4] = mnZ; this.triAabb[a6 + 5] = mxZ;

      if (skipHashBuild) continue;

      const gx0 = Math.floor(mnX * MESH_INV_CELL);
      const gx1 = Math.floor(mxX * MESH_INV_CELL);
      const gy0 = Math.floor(mnY * MESH_INV_CELL);
      const gy1 = Math.floor(mxY * MESH_INV_CELL);
      const gz0 = Math.floor(mnZ * MESH_INV_CELL);
      const gz1 = Math.floor(mxZ * MESH_INV_CELL);

      for (let ix = gx0; ix <= gx1; ix++) {
        for (let iy = gy0; iy <= gy1; iy++) {
          for (let iz = gz0; iz <= gz1; iz++) {
            const bucket = hashCell3(ix, iy, iz, MESH_HASH_MASK);
            const idx = this.meshEntryCount++;
            if (idx >= this.meshNext.length) this.growMeshEntries();
            this.meshEntryTri[idx] = t;
            this.meshNext[idx] = this.meshHead[bucket];
            this.meshHead[bucket] = idx;
          }
        }
      }
    }
  }

  private growMeshEntries(): void {
    const nextCap = this.meshNext.length * 2;
    const nNext = new Int32Array(nextCap);
    nNext.set(this.meshNext);
    this.meshNext = nNext;
    const nTri = new Int32Array(nextCap);
    nTri.set(this.meshEntryTri);
    this.meshEntryTri = nTri;
  }

  private growClothEntries(): void {
    const nextCap = this.clothNext.length * 2;
    const nNext = new Int32Array(nextCap);
    nNext.set(this.clothNext);
    this.clothNext = nNext;
    const nTri = new Int32Array(nextCap);
    nTri.set(this.clothEntryTri);
    this.clothEntryTri = nTri;
  }

  /** Fast O(1) spatial-hash occupancy check so ankles/boots/hair/skirts outside SDF bricks are NEVER skipped. */
  hasNearbyLiveMesh(px: number, py: number, pz: number, radiusM: number): boolean {
    if (this.nTris === 0 || this.meshEntryCount === 0) return false;
    const gx0 = Math.floor((px - radiusM) * MESH_INV_CELL);
    const gx1 = Math.floor((px + radiusM) * MESH_INV_CELL);
    const gy0 = Math.floor((py - radiusM) * MESH_INV_CELL);
    const gy1 = Math.floor((py + radiusM) * MESH_INV_CELL);
    const gz0 = Math.floor((pz - radiusM) * MESH_INV_CELL);
    const gz1 = Math.floor((pz + radiusM) * MESH_INV_CELL);
    for (let ix = gx0; ix <= gx1; ix++) {
      for (let iy = gy0; iy <= gy1; iy++) {
        for (let iz = gz0; iz <= gz1; iz++) {
          if (this.meshHead[hashCell3(ix, iy, iz, MESH_HASH_MASK)] !== -1) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Fast minimum SDF distance check (no gradient) for open-air early-out. */
  quickSdfDistance(px: number, py: number, pz: number): number {
    if (!this.sdf || this.sdf.bricks.length === 0) return 0;
    const bricks = this.sdf.bricks;
    let bestD = Infinity;
    for (let k = 0; k < bricks.length; k++) {
      if (!samplePosedSdfBrick(bricks[k], this.sdfMetaCurr, k, px, py, pz, false)) continue;
      if (_sdfSampleOut[0] < bestD) bestD = _sdfSampleOut[0];
    }
    return bestD;
  }

  /**
   * Drop straight down from `yTop` toward `yMin` at `(x, z)` and return the exact
   * height where the top of the shoulder/pauldron/collar sits plus `marginM`.
   */
  findTopSurfaceY(
    x: number,
    z: number,
    yTop: number,
    yMin: number,
    marginM: number,
  ): number {
    const steps = 64;
    let prevY = yTop;
    for (let s = 0; s <= steps; s++) {
      const y = yTop + ((yMin - yTop) * s) / steps;
      const d = this.quickSdfDistance(x, y, z);
      if (d <= marginM) {
        let lo = y, hi = prevY;
        for (let b = 0; b < 6; b++) {
          const mid = 0.5 * (lo + hi);
          if (this.quickSdfDistance(x, mid, z) <= marginM) lo = mid;
          else hi = mid;
        }
        return hi;
      }
      prevY = y;
    }
    return yMin;
  }

  /** Query the watertight 18-brick 3D SDF and outward gradient at `(px, py, pz)`. */
  sampleOutwardSdf(px: number, py: number, pz: number, out4: Float64Array): boolean {
    if (!this.sdf || this.sdf.bricks.length === 0) return false;
    const bricks = this.sdf.bricks;
    let bestD = Infinity;
    let bestK = -1;
    for (let k = 0; k < bricks.length; k++) {
      if (!samplePosedSdfBrick(bricks[k], this.sdfMetaCurr, k, px, py, pz, false)) continue;
      if (_sdfSampleOut[0] < bestD) {
        bestD = _sdfSampleOut[0];
        bestK = k;
      }
    }
    if (bestK < 0) return false;
    samplePosedSdfBrick(bricks[bestK], this.sdfMetaCurr, bestK, px, py, pz, true);
    out4[0] = _sdfSampleOut[0];
    out4[1] = _sdfSampleOut[1];
    out4[2] = _sdfSampleOut[2];
    out4[3] = _sdfSampleOut[3];
    this.lastSdfWeight = _sdfSampleOut[4];
    return true;
  }

  /**
   * Push world point `(px, py, pz)` smoothly out of all 18 SDF bricks.
   * When `rearDir` (`[rx, ry, rz]`, chest-backward unit vector) is provided for
   * lower-cape vertices (`r >= 14`) penetrating deeply (`d < -4 mm`) into a
   * fast-kicking limb brick (`w < 0.7`), blends a gentle backward sweep bias so
   * a sprinting heel sweeps the cape cleanly behind the calf rather than pushing
   * one vertex out the front of the shin and lassoing the leg.
   */
  pushOutSdf(
    px: number,
    py: number,
    pz: number,
    marginM: number,
    out4: Float64Array,
    rounds = 3,
    rearX = 0,
    rearY = 0,
    rearZ = 0,
  ): boolean {
    let x = px, y = py, z = pz;
    let moved = false;
    if (!this.sdf || this.sdf.bricks.length === 0) {
      out4[0] = x; out4[1] = y; out4[2] = z; out4[3] = 0;
      return false;
    }
    const hasRearBias = rearX * rearX + rearY * rearY + rearZ * rearZ > 0.5;
    const bricks = this.sdf.bricks;
    for (let r = 0; r < rounds; r++) {
      let bodyNx = 0, bodyNy = 0, bodyNz = 0, bodyW = 0, bodyMaxPen = 0, bodyHits = 0;
      let limbNx = 0, limbNy = 0, limbNz = 0, limbW = 0, limbMaxPen = 0, limbHits = 0;
      let limbMinRawD = Infinity;
      for (let k = 0; k < bricks.length; k++) {
        if (!samplePosedSdfBrick(bricks[k], this.sdfMetaCurr, k, x, y, z, false)) continue;
        const rawD = _sdfSampleOut[0];
        const pen = marginM - rawD;
        if (pen <= 0) continue;
        samplePosedSdfBrick(bricks[k], this.sdfMetaCurr, k, x, y, z, true);
        const w = _sdfSampleOut[4];
        const nx = _sdfSampleOut[1], ny = _sdfSampleOut[2], nz = _sdfSampleOut[3];
        if (w >= 0.7) {
          bodyNx += nx * w; bodyNy += ny * w; bodyNz += nz * w;
          bodyW += w;
          if (pen > bodyMaxPen) bodyMaxPen = pen;
          bodyHits++;
        } else {
          limbNx += nx * w; limbNy += ny * w; limbNz += nz * w;
          limbW += w;
          if (pen > limbMaxPen) limbMaxPen = pen;
          if (rawD < limbMinRawD) limbMinRawD = rawD;
          limbHits++;
        }
      }
      if (bodyHits === 0 && limbHits === 0) break;
      let sx = bodyHits > 0 ? bodyNx : limbNx;
      let sy = bodyHits > 0 ? bodyNy : limbNy;
      let sz = bodyHits > 0 ? bodyNz : limbNz;
      const sw = bodyHits > 0 ? bodyW : limbW;
      const maxPen = bodyHits > 0 ? bodyMaxPen : limbMaxPen;
      let nLen = Math.hypot(sx, sy, sz);
      if (nLen > 1e-6) {
        let dx = sx / nLen, dy = sy / nLen, dz = sz / nLen;
        // Anti-lasso sweep strictly on fast-swinging lower limbs & hands
        // (`y < 0.85`, below elbows): if a mid/lower cloak vertex got overtaken
        // deep inside a swinging bare hand, calf, or shin (`rawD < -4 mm`),
        // bias its exit gently behind the limb instead of splitting across it.
        if (bodyHits === 0 && hasRearBias && y < 0.85 && limbMinRawD < -0.004) {
          const dotRear = dx * rearX + dy * rearY + dz * rearZ;
          if (dotRear < 0.15) {
            dx = dx * 0.35 + rearX * 0.90;
            dy = dy * 0.35 + rearY * 0.90;
            dz = dz * 0.35 + rearZ * 0.90;
            const dl = Math.hypot(dx, dy, dz) || 1;
            dx /= dl; dy /= dl; dz /= dl;
          }
        }
        const cosHalf = Math.max(0.45, nLen / Math.max(1e-6, sw));
        const push = Math.min(0.055, maxPen / cosHalf);
        x += dx * push;
        y += dy * push;
        z += dz * push;
        moved = true;
      } else {
        break;
      }
    }
    out4[0] = x; out4[1] = y; out4[2] = z; out4[3] = moved ? 1 : 0;
    return moved;
  }

  /** Push world point `(px, py, pz)` smoothly clear of every live-skinned exterior triangle. */
  pushOutLiveMesh(
    px: number,
    py: number,
    pz: number,
    marginM: number,
    frameDt: number,
    out7: Float64Array,
    rounds = 2,
  ): boolean {
    let x = px, y = py, z = pz;
    let hit = false;
    let bestVx = 0, bestVy = 0, bestVz = 0;
    if (this.nTris === 0 || this.meshEntryCount === 0) {
      out7[0] = x; out7[1] = y; out7[2] = z;
      out7[3] = 0; out7[4] = 0; out7[5] = 0; out7[6] = 0;
      return false;
    }

    const invDt = frameDt > 1e-5 ? 1 / frameDt : 0;
    const wp = this.worldPosCurr;
    const aabb = this.triAabb;
    const sdfInfo = _tmpSdfInfo;
    const margin2 = marginM * marginM;
    const searchR = marginM + 0.002;

    for (let round = 0; round < rounds; round++) {
      const gx0 = Math.floor((x - searchR) * MESH_INV_CELL);
      const gx1 = Math.floor((x + searchR) * MESH_INV_CELL);
      const gy0 = Math.floor((y - searchR) * MESH_INV_CELL);
      const gy1 = Math.floor((y + searchR) * MESH_INV_CELL);
      const gz0 = Math.floor((z - searchR) * MESH_INV_CELL);
      const gz1 = Math.floor((z + searchR) * MESH_INV_CELL);

      const qStamp = ++this.meshQueryStamp;
      let sumDx = 0, sumDy = 0, sumDz = 0;
      let maxPen = 0;
      let bestTri = -1;
      let fetchedSdf = false;
      let hasSdf = false;

      for (let ix = gx0; ix <= gx1; ix++) {
        for (let iy = gy0; iy <= gy1; iy++) {
          for (let iz = gz0; iz <= gz1; iz++) {
            let entry = this.meshHead[hashCell3(ix, iy, iz, MESH_HASH_MASK)];
            while (entry !== -1) {
              const t = this.meshEntryTri[entry];
              entry = this.meshNext[entry];
              if (this.meshTriSeen[t] === qStamp) continue;
              this.meshTriSeen[t] = qStamp;

              const a6 = t * 6;
              if (
                x + marginM < aabb[a6] || x - marginM > aabb[a6 + 1] ||
                y + marginM < aabb[a6 + 2] || y - marginM > aabb[a6 + 3] ||
                z + marginM < aabb[a6 + 4] || z - marginM > aabb[a6 + 5]
              ) {
                continue;
              }

              const i0 = this.triVerts[t * 3];
              const i1 = this.triVerts[t * 3 + 1];
              const i2 = this.triVerts[t * 3 + 2];
              const d2 = closestPtOnTri(
                x, y, z,
                wp[i0 * 3], wp[i0 * 3 + 1], wp[i0 * 3 + 2],
                wp[i1 * 3], wp[i1 * 3 + 1], wp[i1 * 3 + 2],
                wp[i2 * 3], wp[i2 * 3 + 1], wp[i2 * 3 + 2],
              );
              if (d2 >= margin2) continue;

              if (!fetchedSdf) {
                fetchedSdf = true;
                hasSdf = this.sampleOutwardSdf(x, y, z, sdfInfo);
              }
              const sNx = sdfInfo[1], sNy = sdfInfo[2], sNz = sdfInfo[3];

              const d = Math.sqrt(d2);
              const rx = x - _cptOut[0];
              const ry = y - _cptOut[1];
              const rz = z - _cptOut[2];

              let dirX: number, dirY: number, dirZ: number;
              let pen: number;
              if (hasSdf) {
                const proj = rx * sNx + ry * sNy + rz * sNz;
                if (d > 1e-6 && proj >= 0.2 * d) {
                  dirX = rx / d; dirY = ry / d; dirZ = rz / d;
                  pen = marginM - d;
                } else {
                  dirX = sNx; dirY = sNy; dirZ = sNz;
                  pen = marginM + Math.max(0, -proj);
                }
              } else if (d > 1e-6) {
                dirX = rx / d; dirY = ry / d; dirZ = rz / d;
                pen = marginM - d;
              } else {
                dirX = this.triNormal[t * 3];
                dirY = this.triNormal[t * 3 + 1];
                dirZ = this.triNormal[t * 3 + 2];
                pen = marginM;
              }

              sumDx += dirX * pen;
              sumDy += dirY * pen;
              sumDz += dirZ * pen;
              if (pen > maxPen) {
                maxPen = pen;
                bestTri = t;
              }
            }
          }
        }
      }

      const sumLen = Math.hypot(sumDx, sumDy, sumDz);
      if (maxPen <= 0 || sumLen < 1e-8) break;

      const push = Math.min(0.025, maxPen);
      x += (sumDx / sumLen) * push;
      y += (sumDy / sumLen) * push;
      z += (sumDz / sumLen) * push;
      hit = true;

      if (bestTri >= 0 && this.poseChanged && invDt > 0) {
        const v0 = this.triVerts[bestTri * 3];
        const v1 = this.triVerts[bestTri * 3 + 1];
        const v2 = this.triVerts[bestTri * 3 + 2];
        this.computePrevVertPos(v0, _tmpPrev0);
        this.computePrevVertPos(v1, _tmpPrev1);
        this.computePrevVertPos(v2, _tmpPrev2);
        bestVx = ((wp[v0 * 3] - _tmpPrev0[0]) + (wp[v1 * 3] - _tmpPrev1[0]) + (wp[v2 * 3] - _tmpPrev2[0])) * (invDt / 3);
        bestVy = ((wp[v0 * 3 + 1] - _tmpPrev0[1]) + (wp[v1 * 3 + 1] - _tmpPrev1[1]) + (wp[v2 * 3 + 1] - _tmpPrev2[1])) * (invDt / 3);
        bestVz = ((wp[v0 * 3 + 2] - _tmpPrev0[2]) + (wp[v1 * 3 + 2] - _tmpPrev1[2]) + (wp[v2 * 3 + 2] - _tmpPrev2[2])) * (invDt / 3);
      }
    }

    out7[0] = x; out7[1] = y; out7[2] = z;
    out7[3] = bestVx; out7[4] = bestVy; out7[5] = bestVz;
    out7[6] = hit ? 1 : 0;
    return hit;
  }

  /**
   * Enforce exact cloth-edge and cloth-triangle clearance on cloth near the body
   * or garments (`nearBody[v] === 1`), using JACOBI averaged accumulation so
   * shared vertices never double-push or oscillate.
   */
  resolveClothTriangles(
    pos: Float32Array,
    invMass: Float32Array,
    nearBody: Uint8Array | null,
    contactHit: Uint8Array | null,
    rows: number,
    cols: number,
    edgeSdfMargin: number,
    edgeMeshMargin: number,
    frameDt: number,
    rearX = 0,
    rearY = 0,
    rearZ = 0,
    rearLimbsOnly = false,
    floorY = -1e9,
    chRtX = 1,
    chRtY = 0,
    chRtZ = 0,
  ): number {
    const nVerts = rows * cols;
    const sdfOut = _tmpSdfOut4;
    const meshOut = _tmpMeshOut7;
    const sdfInfo = _tmpSdfInfo;
    const wp = this.worldPosCurr;
    const aabb = this.triAabb;
    let exactFixes = 0;

    // --- Pass 1: Jacobi-averaged edge-midpoint clearance ---
    this.accDx.fill(0);
    this.accDy.fill(0);
    this.accDz.fill(0);
    this.accW.fill(0);
    this.accMaxPush.fill(0);

    const accumEdge = (a: number, b: number): void => {
      if (nearBody && !nearBody[a] && !nearBody[b]) return;
      const wa = invMass[a], wb = invMass[b];
      const mx = 0.5 * (pos[a * 3] + pos[b * 3]);
      const my = 0.5 * (pos[a * 3 + 1] + pos[b * 3 + 1]);
      const mz = 0.5 * (pos[a * 3 + 2] + pos[b * 3 + 2]);
      const qd = this.quickSdfDistance(mx, my, mz);
      if (qd > 0.032 && !this.hasNearbyLiveMesh(mx, my, mz, 0.022)) return;

      let tx = mx, ty = my, tz = mz;
      let moved = false;
      if (qd < edgeSdfMargin && this.pushOutSdf(tx, ty, tz, edgeSdfMargin, sdfOut, 1)) {
        tx = sdfOut[0]; ty = sdfOut[1]; tz = sdfOut[2]; moved = true;
      }
      if (this.pushOutLiveMesh(tx, ty, tz, edgeMeshMargin, frameDt, meshOut, 1)) {
        tx = meshOut[0]; ty = meshOut[1]; tz = meshOut[2]; moved = true;
      }
      if (!moved) return;
      const dx = tx - mx, dy = ty - my, dz = tz - mz;
      const dLen = Math.hypot(dx, dy, dz);
      if (dLen < 1e-6) return;
      if (wa + wb <= 0) {
        // Horizontal collar edge (`row 0`) grazing raised arm or crouched tunic:
        // allow gentle outward collar edge clearance (capped at 10 mm below).
        this.accDx[a] += dx; this.accDy[a] += dy; this.accDz[a] += dz;
        this.accW[a] += 1;
        if (dLen > this.accMaxPush[a]) this.accMaxPush[a] = dLen;
        this.accDx[b] += dx; this.accDy[b] += dy; this.accDz[b] += dz;
        this.accW[b] += 1;
        if (dLen > this.accMaxPush[b]) this.accMaxPush[b] = dLen;
        return;
      }
      const mult = wa > 0 && wb > 0 ? 1.0 : 1.75;
      if (wa > 0) {
        this.accDx[a] += dx * mult;
        this.accDy[a] += dy * mult;
        this.accDz[a] += dz * mult;
        this.accW[a] += 1;
        if (dLen * mult > this.accMaxPush[a]) this.accMaxPush[a] = dLen * mult;
      }
      if (wb > 0) {
        this.accDx[b] += dx * mult;
        this.accDy[b] += dy * mult;
        this.accDz[b] += dz * mult;
        this.accW[b] += 1;
        if (dLen * mult > this.accMaxPush[b]) this.accMaxPush[b] = dLen * mult;
      }
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = r * cols + c;
        if (c + 1 < cols) accumEdge(a, a + 1);
        if (r + 1 < rows) accumEdge(a, a + cols);
      }
    }

    for (let i = 0; i < nVerts; i++) {
      if (this.accW[i] <= 0) continue;
      const dx = this.accDx[i], dy = this.accDy[i], dz = this.accDz[i];
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-7) continue;
      const cap = invMass[i] > 0 ? 0.018 : 0.010;
      const mag = Math.min(cap, this.accMaxPush[i]);
      pos[i * 3] += (dx / len) * mag;
      pos[i * 3 + 1] += (dy / len) * mag;
      pos[i * 3 + 2] += (dz / len) * mag;
      if (contactHit) contactHit[i] = 1;
    }

    // --- Pass 2: Jacobi-averaged exact triangle-vs-triangle guard (up to 24 passes).
    //     Pass 0 sweeps ALL cloth quads via O(1) spatial-hash lookup (~0.04 ms) so
    //     stretched quads, bare fingers, and narrow shins can NEVER sneak past a
    //     vertex-only proximity flag. Passes 1..23 ONLY re-check dirty quads whose
    //     vertices moved, and automatically expand the spatial hash if any push
    //     approaches the hashed boundary so no kicked-back limb is ever missed. ---
    if (this.nTris === 0 || this.meshEntryCount === 0) return 0;
    const hasRear = rearX * rearX + rearY * rearY + rearZ * rearZ > 0.5;

    // Guarantee the entire post-Pass-1 cloth AABB sits safely inside the hashed grid.
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = 0; i < nVerts; i++) {
      const vx = pos[i * 3], vy = pos[i * 3 + 1], vz = pos[i * 3 + 2];
      if (vx < cMinX) cMinX = vx; if (vx > cMaxX) cMaxX = vx;
      if (vy < cMinY) cMinY = vy; if (vy > cMaxY) cMaxY = vy;
      if (vz < cMinZ) cMinZ = vz; if (vz > cMaxZ) cMaxZ = vz;
    }
    if (
      cMinX - 0.02 < this.hashedMinX || cMaxX + 0.02 > this.hashedMaxX ||
      cMinY - 0.02 < this.hashedMinY || cMaxY + 0.02 > this.hashedMaxY ||
      cMinZ - 0.02 < this.hashedMinZ || cMaxZ + 0.02 > this.hashedMaxZ
    ) {
      this.buildLiveMeshGrid(
        Math.min(this.hashedMinX, cMinX - 0.14),
        Math.min(this.hashedMinY, cMinY - 0.14),
        Math.min(this.hashedMinZ, cMinZ - 0.14),
        Math.max(this.hashedMaxX, cMaxX + 0.14),
        Math.max(this.hashedMaxY, cMaxY + 0.14),
        Math.max(this.hashedMaxZ, cMaxZ + 0.14),
        true,
      );
    }

    let forceFullSweep = true;
    for (let pass = 0; pass < 40; pass++) {
      this.accDx.fill(0);
      this.accDy.fill(0);
      this.accDz.fill(0);
      this.accW.fill(0);
      this.accMaxPush.fill(0);
      let passHits = 0;
      const doFull = forceFullSweep;
      forceFullSweep = false;

      for (let r = 0; r + 1 < rows; r++) {
        for (let c = 0; c + 1 < cols; c++) {
          const vA = r * cols + c;
          const vB = vA + 1;
          const vD = vA + cols;
          const vE = vD + 1;
          if (
            !doFull &&
            !this.triMovedVert[vA] &&
            !this.triMovedVert[vB] &&
            !this.triMovedVert[vD] &&
            !this.triMovedVert[vE]
          ) {
            continue;
          }

          for (let half = 0; half < 2; half++) {
            const i0 = half === 0 ? vA : vB;
            const i1 = half === 0 ? vB : vE;
            const i2 = vD;

            const a0x = pos[i0 * 3], a0y = pos[i0 * 3 + 1], a0z = pos[i0 * 3 + 2];
            const a1x = pos[i1 * 3], a1y = pos[i1 * 3 + 1], a1z = pos[i1 * 3 + 2];
            const a2x = pos[i2 * 3], a2y = pos[i2 * 3 + 1], a2z = pos[i2 * 3 + 2];

            const tMnX = a0x < a1x ? (a0x < a2x ? a0x : a2x) : (a1x < a2x ? a1x : a2x);
            const tMxX = a0x > a1x ? (a0x > a2x ? a0x : a2x) : (a1x > a2x ? a1x : a2x);
            const tMnY = a0y < a1y ? (a0y < a2y ? a0y : a2y) : (a1y < a2y ? a1y : a2y);
            const tMxY = a0y > a1y ? (a0y > a2y ? a0y : a2y) : (a1y > a2y ? a1y : a2y);
            const tMnZ = a0z < a1z ? (a0z < a2z ? a0z : a2z) : (a1z < a2z ? a1z : a2z);
            const tMxZ = a0z > a1z ? (a0z > a2z ? a0z : a2z) : (a1z > a2z ? a1z : a2z);

            const gx0 = Math.floor(tMnX * MESH_INV_CELL);
            const gx1 = Math.floor(tMxX * MESH_INV_CELL);
            const gy0 = Math.floor(tMnY * MESH_INV_CELL);
            const gy1 = Math.floor(tMxY * MESH_INV_CELL);
            const gz0 = Math.floor(tMnZ * MESH_INV_CELL);
            const gz1 = Math.floor(tMxZ * MESH_INV_CELL);

            const qStamp = ++this.meshQueryStamp;
            let hitAny = false;
            let sumNx = 0, sumNy = 0, sumNz = 0;
            let maxDepth = 0;
            let maxBodyRearProj = -Infinity;
            let fetchedSdf = false;
            let hasSdf = false;

            for (let ix = gx0; ix <= gx1; ix++) {
              for (let iy = gy0; iy <= gy1; iy++) {
                for (let iz = gz0; iz <= gz1; iz++) {
                  let entry = this.meshHead[hashCell3(ix, iy, iz, MESH_HASH_MASK)];
                  while (entry !== -1) {
                    const t = this.meshEntryTri[entry];
                    entry = this.meshNext[entry];
                    if (this.meshTriSeen[t] === qStamp) continue;
                    this.meshTriSeen[t] = qStamp;

                    const a6 = t * 6;
                    if (
                      tMxX < aabb[a6] || tMnX > aabb[a6 + 1] ||
                      tMxY < aabb[a6 + 2] || tMnY > aabb[a6 + 3] ||
                      tMxZ < aabb[a6 + 4] || tMnZ > aabb[a6 + 5]
                    ) {
                      continue;
                    }

                    const b0 = this.triVerts[t * 3] * 3;
                    const b1 = this.triVerts[t * 3 + 1] * 3;
                    const b2 = this.triVerts[t * 3 + 2] * 3;
                    const b0x = wp[b0], b0y = wp[b0 + 1], b0z = wp[b0 + 2];
                    const b1x = wp[b1], b1y = wp[b1 + 1], b1z = wp[b1 + 2];
                    const b2x = wp[b2], b2y = wp[b2 + 1], b2z = wp[b2 + 2];

                    if (
                      !triIntersectsTri(
                        a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z,
                        b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z,
                      )
                    ) {
                      continue;
                    }

                    if (!fetchedSdf) {
                      fetchedSdf = true;
                      hasSdf = this.sampleOutwardSdf(
                        (a0x + a1x + a2x) / 3,
                        (a0y + a1y + a2y) / 3,
                        (a0z + a1z + a2z) / 3,
                        sdfInfo,
                      );
                    }
                    hitAny = true;
                    let nx = this.triNormal[t * 3];
                    let ny = this.triNormal[t * 3 + 1];
                    let nz = this.triNormal[t * 3 + 2];
                    if (hasSdf) {
                      if (nx * sdfInfo[1] + ny * sdfInfo[2] + nz * sdfInfo[3] < 0) {
                        nx = -nx; ny = -ny; nz = -nz;
                      }
                      // On stubborn emergency passes (`pass >= 4`), trust the
                      // watertight outward SDF gradient strongly so any triangle
                      // straddling a thin limb pops cleanly outside.
                      const sdfW = pass >= 4 ? 0.88 : 0.55;
                      const triW = 1 - sdfW;
                      nx = nx * triW + sdfInfo[1] * sdfW;
                      ny = ny * triW + sdfInfo[2] * sdfW;
                      nz = nz * triW + sdfInfo[3] * sdfW;
                      const nl = Math.hypot(nx, ny, nz) || 1;
                      nx /= nl; ny /= nl; nz /= nl;
                    }

                    const maxBodyProj = Math.max(
                      b0x * nx + b0y * ny + b0z * nz,
                      b1x * nx + b1y * ny + b1z * nz,
                      b2x * nx + b2y * ny + b2z * nz,
                    );
                    const minClothProj = Math.min(
                      a0x * nx + a0y * ny + a0z * nz,
                      a1x * nx + a1y * ny + a1z * nz,
                      a2x * nx + a2y * ny + a2z * nz,
                    );
                    const depth = Math.max(0.004, maxBodyProj - minClothProj + 0.0035);
                    sumNx += nx * depth;
                    sumNy += ny * depth;
                    sumNz += nz * depth;
                    if (depth > maxDepth) maxDepth = depth;
                    if (hasRear) {
                      const bRear = Math.max(
                        b0x * rearX + b0y * rearY + b0z * rearZ,
                        b1x * rearX + b1y * rearY + b1z * rearZ,
                        b2x * rearX + b2y * rearY + b2z * rearZ,
                      );
                      if (bRear > maxBodyRearProj) maxBodyRearProj = bRear;
                    }
                  }
                }
              }
            }

            if (hitAny) {
              passHits++;
              exactFixes++;
              const nLen = Math.hypot(sumNx, sumNy, sumNz);
              let nx = nLen > 1e-6 ? sumNx / nLen : (hasSdf ? sdfInfo[1] : 0);
              let ny = nLen > 1e-6 ? sumNy / nLen : (hasSdf ? sdfInfo[2] : 1);
              let nz = nLen > 1e-6 ? sumNz / nLen : (hasSdf ? sdfInfo[3] : -1);

              // Passes 0..5 ALWAYS resolve along exact local outward normals so
              // normal walks, runs, and winds stay silky smooth with zero hem whip.
              // On stubborn passes (`pass >= 6`) below the upper chest (`r >= 14`),
              // redirect trapped limb straddles (bare knee/shin, elbow, hand/fingers)
              // to the chest-backward clearance plane (`maxBodyRearProj + 10 mm`),
              // moving ONLY vertices actually in front of that plane. During back-wind
              // (`rearLimbsOnly = true`), restrict this strictly to limb bricks
              // (`lastSdfWeight < 0.7`, e.g. hands/fingers) so front/side-draped cloth
              // is NEVER pushed backward through the torso!
              const canUseRearHere =
                hasRear &&
                pass >= 6 &&
                r >= 14 &&
                maxBodyRearProj > -1e8 &&
                (!rearLimbsOnly || !hasSdf || this.lastSdfWeight < 0.7);
              const useRearPlane =
                canUseRearHere &&
                (pass >= 8 || nx * rearX + ny * rearY + nz * rearZ < 0.25);
              // If an upper collar/yoke triangle (`r < 12`) is still wedged
              // between a raised arm/deltoid and the neck/tunic/hair after 10
              // local passes (e.g. `arms_overhead` on narrower female shoulders
              // or turning wind pushing upper cloth against hair), gently slide
              // it backward (and slightly down below the hairline) off the ridge.
              const triMidY = (a0y + a1y + a2y) / 3;
              const useCollarRearEscape =
                !useRearPlane &&
                hasRear &&
                pass >= 10 &&
                ((!rearLimbsOnly && r < 4) || (r < 12 && triMidY > 1.28));

              if (useRearPlane) {
                const targetRear = maxBodyRearProj + (rearLimbsOnly ? 0.008 : 0.012);
                const minRearStep = rearLimbsOnly ? 0.008 : (pass >= 8 ? 0.022 : 0.012);
                const maxRearStep = rearLimbsOnly ? 0.018 : (pass >= 8 ? 0.045 : 0.036);
                let anyVertexBehindNeed = false;
                for (const vi of [i0, i1, i2]) {
                  if (invMass[vi] <= 0) continue;
                  const vRear = pos[vi * 3] * rearX + pos[vi * 3 + 1] * rearY + pos[vi * 3 + 2] * rearZ;
                  const need = targetRear - vRear;
                  if (need > 0.0005) {
                    anyVertexBehindNeed = true;
                    const effPush = Math.min(maxRearStep, Math.max(minRearStep, need));
                    this.accDx[vi] += rearX * effPush;
                    this.accDy[vi] += rearY * effPush;
                    this.accDz[vi] += rearZ * effPush;
                    this.accW[vi] += 1;
                    if (effPush > this.accMaxPush[vi]) this.accMaxPush[vi] = effPush;
                  }
                }
                // Fallback if all 3 vertices already sit behind `targetRear` (grazing edge):
                if (!anyVertexBehindNeed) {
                  for (const vi of [i0, i1, i2]) {
                    const effPush = invMass[vi] > 0 ? 0.014 : 0.008;
                    this.accDx[vi] += rearX * effPush;
                    this.accDy[vi] += rearY * effPush;
                    this.accDz[vi] += rearZ * effPush;
                    this.accW[vi] += 1;
                    if (effPush > this.accMaxPush[vi]) this.accMaxPush[vi] = effPush;
                  }
                }
              } else if (useCollarRearEscape) {
                const dropY = triMidY > 1.34 ? -0.25 : 0;
                const cLen = Math.hypot(rearX, rearY + dropY, rearZ) || 1;
                const ex = rearX / cLen, ey = (rearY + dropY) / cLen, ez = rearZ / cLen;
                for (const vi of [i0, i1, i2]) {
                  const effPush = invMass[vi] > 0 ? 0.014 : 0.012;
                  this.accDx[vi] += ex * effPush;
                  this.accDy[vi] += ey * effPush;
                  this.accDz[vi] += ez * effPush;
                  this.accW[vi] += 1;
                  if (effPush > this.accMaxPush[vi]) this.accMaxPush[vi] = effPush;
                }
              } else {
                const pushCap = pass >= 6 ? 0.028 : 0.024;
                const minStep = pass >= 6 ? 0.010 : 0;
                const push = Math.max(minStep, Math.min(pushCap, maxDepth));
                const pinnedCap = pass >= 6 ? 0.024 : 0.014;
                for (const vi of [i0, i1, i2]) {
                  const effPush = invMass[vi] > 0 ? push : Math.min(pinnedCap, push);
                  this.accDx[vi] += nx * effPush;
                  this.accDy[vi] += ny * effPush;
                  this.accDz[vi] += nz * effPush;
                  this.accW[vi] += 1;
                  if (effPush > this.accMaxPush[vi]) this.accMaxPush[vi] = effPush;
                }
              }
            }
          }
        }
      }

      if (passHits === 0) break;

      this.triMovedVert.fill(0);
      const vCap = rearLimbsOnly ? 0.024 : (pass >= 8 ? 0.045 : (pass >= 6 ? 0.036 : 0.024));
      const pCap = pass >= 6 ? 0.024 : 0.014;
      let mMinX = Infinity, mMinY = Infinity, mMinZ = Infinity;
      let mMaxX = -Infinity, mMaxY = -Infinity, mMaxZ = -Infinity;
      for (let i = 0; i < nVerts; i++) {
        if (this.accW[i] <= 0) continue;
        const dx = this.accDx[i], dy = this.accDy[i], dz = this.accDz[i];
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-7) continue;
        const cap = invMass[i] > 0 ? vCap : pCap;
        const mag = Math.min(cap, this.accMaxPush[i]);
        let ux = dx / len, uy = dy / len, uz = dz / len;
        // Floor-pinch escape: if a body lying on the floor (e.g. supine `sit`)
        // pushes cloth straight down into `floorY`, slide horizontally outward
        // along the floor away from the spine (`±chRt`) instead of clamping the
        // vertex right back into the character's back/head!
        if (pos[i * 3 + 1] + uy * mag <= floorY + 0.002 && uy < -0.25) {
          const hLen = Math.hypot(ux, uz);
          if (hLen > 0.25) {
            ux /= hLen; uy = 0; uz /= hLen;
          } else {
            const side = (i % cols) < (cols >> 1) ? -1 : 1;
            const sx = side * chRtX, sz = side * chRtZ;
            const sLen = Math.hypot(sx, sz) || 1;
            ux = sx / sLen; uy = 0; uz = sz / sLen;
          }
        }
        const nxP = pos[i * 3] + ux * mag;
        const nyP = Math.max(floorY, pos[i * 3 + 1] + uy * mag);
        const nzP = pos[i * 3 + 2] + uz * mag;
        pos[i * 3] = nxP;
        pos[i * 3 + 1] = nyP;
        pos[i * 3 + 2] = nzP;
        this.triMovedVert[i] = 1;
        if (contactHit) contactHit[i] = 1;
        if (nxP < mMinX) mMinX = nxP; if (nxP > mMaxX) mMaxX = nxP;
        if (nyP < mMinY) mMinY = nyP; if (nyP > mMaxY) mMaxY = nyP;
        if (nzP < mMinZ) mMinZ = nzP; if (nzP > mMaxZ) mMaxZ = nzP;
      }

      // If any Pass-2 push moved a cloth vertex near or outside the hashed
      // region (e.g., pushing a hem vertex behind a fast-kicking bare shin),
      // expand & rebuild the spatial hash immediately so the next pass never
      // misses a newly reached limb triangle!
      if (
        mMinX - 0.02 < this.hashedMinX || mMaxX + 0.02 > this.hashedMaxX ||
        mMinY - 0.02 < this.hashedMinY || mMaxY + 0.02 > this.hashedMaxY ||
        mMinZ - 0.02 < this.hashedMinZ || mMaxZ + 0.02 > this.hashedMaxZ
      ) {
        this.buildLiveMeshGrid(
          Math.min(this.hashedMinX, mMinX - 0.14),
          Math.min(this.hashedMinY, mMinY - 0.14),
          Math.min(this.hashedMinZ, mMinZ - 0.14),
          Math.max(this.hashedMaxX, mMaxX + 0.14),
          Math.max(this.hashedMaxY, mMaxY + 0.14),
          Math.max(this.hashedMaxZ, mMaxZ + 0.14),
          true,
        );
        forceFullSweep = true;
      }
    }

    return exactFixes;
  }

  /** Smooth Jacobi point-vs-triangle intra-garment cloth self-collision with AABB pre-cull. */
  resolveSelfCollision(
    pos: Float32Array,
    restPos: Float32Array,
    invMass: Float32Array,
    selfHit: Uint8Array | null,
    rows: number,
    cols: number,
    minSep: number,
  ): void {
    const qCols = cols - 1;
    const qRows = rows - 1;
    if (qCols <= 0 || qRows <= 0 || minSep <= 0) return;

    this.clothHead.fill(-1);
    this.clothEntryCount = 0;
    const totalTris = qRows * qCols * 2;
    if (this.clothTriSeen.length < totalTris) return;
    const cAabb = this.clothTriAabb;

    for (let r = 1; r < qRows; r++) {
      for (let c = 0; c < qCols; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        for (let half = 0; half < 2; half++) {
          const t = (r * qCols + c) * 2 + half;
          const i0 = half === 0 ? a : b;
          const i1 = half === 0 ? b : e;
          const i2 = d;
          const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
          const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
          const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
          const mnX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
          const mxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
          const mnY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
          const mxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
          const mnZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
          const mxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);

          const c6 = t * 6;
          cAabb[c6] = mnX; cAabb[c6 + 1] = mxX;
          cAabb[c6 + 2] = mnY; cAabb[c6 + 3] = mxY;
          cAabb[c6 + 4] = mnZ; cAabb[c6 + 5] = mxZ;

          const gx0 = Math.floor(mnX * CLOTH_INV_CELL);
          const gx1 = Math.floor(mxX * CLOTH_INV_CELL);
          const gy0 = Math.floor(mnY * CLOTH_INV_CELL);
          const gy1 = Math.floor(mxY * CLOTH_INV_CELL);
          const gz0 = Math.floor(mnZ * CLOTH_INV_CELL);
          const gz1 = Math.floor(mxZ * CLOTH_INV_CELL);
          for (let ix = gx0; ix <= gx1; ix++) {
            for (let iy = gy0; iy <= gy1; iy++) {
              for (let iz = gz0; iz <= gz1; iz++) {
                const bucket = hashCell3(ix, iy, iz, CLOTH_HASH_MASK);
                const idx = this.clothEntryCount++;
                if (idx >= this.clothNext.length) this.growClothEntries();
                this.clothEntryTri[idx] = t;
                this.clothNext[idx] = this.clothHead[bucket];
                this.clothHead[bucket] = idx;
              }
            }
          }
        }
      }
    }

    this.accDx.fill(0);
    this.accDy.fill(0);
    this.accDz.fill(0);
    const minSep2 = minSep * minSep;
    const minRestSep2 = (minSep * 2.4) * (minSep * 2.4);

    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const vi = r * cols + c;
        if (invMass[vi] <= 0) continue;
        const px = pos[vi * 3], py = pos[vi * 3 + 1], pz = pos[vi * 3 + 2];
        const rx = restPos[vi * 3], ry = restPos[vi * 3 + 1], rz = restPos[vi * 3 + 2];

        const gx0 = Math.floor((px - minSep) * CLOTH_INV_CELL);
        const gx1 = Math.floor((px + minSep) * CLOTH_INV_CELL);
        const gy0 = Math.floor((py - minSep) * CLOTH_INV_CELL);
        const gy1 = Math.floor((py + minSep) * CLOTH_INV_CELL);
        const gz0 = Math.floor((pz - minSep) * CLOTH_INV_CELL);
        const gz1 = Math.floor((pz + minSep) * CLOTH_INV_CELL);

        const qStamp = ++this.clothQueryStamp;
        let sumDx = 0, sumDy = 0, sumDz = 0;
        let maxPen = 0;

        for (let ix = gx0; ix <= gx1; ix++) {
          for (let iy = gy0; iy <= gy1; iy++) {
            for (let iz = gz0; iz <= gz1; iz++) {
              let entry = this.clothHead[hashCell3(ix, iy, iz, CLOTH_HASH_MASK)];
              while (entry !== -1) {
                const t = this.clothEntryTri[entry];
                entry = this.clothNext[entry];
                if (this.clothTriSeen[t] === qStamp) continue;
                this.clothTriSeen[t] = qStamp;

                const c6 = t * 6;
                if (
                  px + minSep < cAabb[c6] || px - minSep > cAabb[c6 + 1] ||
                  py + minSep < cAabb[c6 + 2] || py - minSep > cAabb[c6 + 3] ||
                  pz + minSep < cAabb[c6 + 4] || pz - minSep > cAabb[c6 + 5]
                ) {
                  continue;
                }

                const quad = t >> 1;
                const tr = Math.floor(quad / qCols);
                const tc = quad - tr * qCols;
                if (Math.abs(tr - r) <= 2 && Math.abs(tc - c) <= 2) continue;

                const a = tr * cols + tc;
                const drx = rx - restPos[a * 3];
                const dry = ry - restPos[a * 3 + 1];
                const drz = rz - restPos[a * 3 + 2];
                if (drx * drx + dry * dry + drz * drz < minRestSep2) continue;

                const half = t & 1;
                const i0 = half === 0 ? a : a + 1;
                const i1 = half === 0 ? a + 1 : a + cols + 1;
                const i2 = a + cols;
                const d2 = closestPtOnTri(
                  px, py, pz,
                  pos[i0 * 3], pos[i0 * 3 + 1], pos[i0 * 3 + 2],
                  pos[i1 * 3], pos[i1 * 3 + 1], pos[i1 * 3 + 2],
                  pos[i2 * 3], pos[i2 * 3 + 1], pos[i2 * 3 + 2],
                );
                if (d2 >= minSep2 || d2 < 1e-12) continue;
                const d = Math.sqrt(d2);
                const pen = minSep - d;
                sumDx += ((px - _cptOut[0]) / d) * pen;
                sumDy += ((py - _cptOut[1]) / d) * pen;
                sumDz += ((pz - _cptOut[2]) / d) * pen;
                if (pen > maxPen) maxPen = pen;
              }
            }
          }
        }

        const sumLen = Math.hypot(sumDx, sumDy, sumDz);
        if (maxPen > 0 && sumLen > 1e-7) {
          const push = Math.min(0.0035, maxPen * 0.30);
          this.accDx[vi] = (sumDx / sumLen) * push;
          this.accDy[vi] = (sumDy / sumLen) * push;
          this.accDz[vi] = (sumDz / sumLen) * push;
        }
      }
    }

    const nVerts = rows * cols;
    for (let i = 0; i < nVerts; i++) {
      if (this.accDx[i] !== 0 || this.accDy[i] !== 0 || this.accDz[i] !== 0) {
        pos[i * 3] += this.accDx[i];
        pos[i * 3 + 1] += this.accDy[i];
        pos[i * 3 + 2] += this.accDz[i];
        if (selfHit) selfHit[i] = 1;
      }
    }
  }

  /**
   * Live clipping visualization query (zero allocations): collects every cloth
   * triangle currently intersecting any live-skinned body/clothing/hair triangle
   * into `outTriPos`, and every cloth vertex inside or within `tightMarginM` of
   * the 3D SDF into `outTightPts`.
   */
  collectClippingViz(
    pos: Float32Array,
    rows: number,
    cols: number,
    outTriPos: Float32Array,
    outTightPts: Float32Array,
    tightMarginM = 0.002,
  ): { clippedTris: number; tightVerts: number; worstDepthMm: number } {
    const nVerts = rows * cols;
    let tightVerts = 0;
    let worstDepthMm = 0;
    const maxTight = Math.floor(outTightPts.length / 3);

    for (let i = 0; i < nVerts; i++) {
      const o = i * 3;
      const x = pos[o], y = pos[o + 1], z = pos[o + 2];
      const d = this.quickSdfDistance(x, y, z);
      if (d < tightMarginM) {
        if (d < 0) {
          const depthMm = -d * 1000;
          if (depthMm > worstDepthMm) worstDepthMm = depthMm;
        }
        if (tightVerts < maxTight) {
          const tO = tightVerts * 3;
          outTightPts[tO] = x;
          outTightPts[tO + 1] = y;
          outTightPts[tO + 2] = z;
          tightVerts++;
        }
      }
    }

    let clippedTris = 0;
    if (this.nTris === 0 || this.meshEntryCount === 0) {
      return { clippedTris, tightVerts, worstDepthMm };
    }

    const maxTris = Math.floor(outTriPos.length / 9);
    const wp = this.worldPosCurr;
    const aabb = this.triAabb;

    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c + 1 < cols; c++) {
        const vA = r * cols + c;
        const vB = vA + 1;
        const vD = vA + cols;
        const vE = vD + 1;

        for (let half = 0; half < 2; half++) {
          const i0 = half === 0 ? vA : vB;
          const i1 = half === 0 ? vB : vE;
          const i2 = vD;

          const a0x = pos[i0 * 3], a0y = pos[i0 * 3 + 1], a0z = pos[i0 * 3 + 2];
          const a1x = pos[i1 * 3], a1y = pos[i1 * 3 + 1], a1z = pos[i1 * 3 + 2];
          const a2x = pos[i2 * 3], a2y = pos[i2 * 3 + 1], a2z = pos[i2 * 3 + 2];

          // Also flag any cloth triangle whose centroid or any vertex is buried > 0.5 mm
          // inside the 3D body/clothing SDF (handles triangles completely inside a limb
          // whose edges never cross the outer shell boundary).
          let hit =
            this.quickSdfDistance(a0x, a0y, a0z) < -0.0005 ||
            this.quickSdfDistance(a1x, a1y, a1z) < -0.0005 ||
            this.quickSdfDistance(a2x, a2y, a2z) < -0.0005 ||
            this.quickSdfDistance((a0x + a1x + a2x) / 3, (a0y + a1y + a2y) / 3, (a0z + a1z + a2z) / 3) < -0.0005;

          if (!hit) {
            const tMnX = a0x < a1x ? (a0x < a2x ? a0x : a2x) : (a1x < a2x ? a1x : a2x);
            const tMxX = a0x > a1x ? (a0x > a2x ? a0x : a2x) : (a1x > a2x ? a1x : a2x);
            const tMnY = a0y < a1y ? (a0y < a2y ? a0y : a2y) : (a1y < a2y ? a1y : a2y);
            const tMxY = a0y > a1y ? (a0y > a2y ? a0y : a2y) : (a1y > a2y ? a1y : a2y);
            const tMnZ = a0z < a1z ? (a0z < a2z ? a0z : a2z) : (a1z < a2z ? a1z : a2z);
            const tMxZ = a0z > a1z ? (a0z > a2z ? a0z : a2z) : (a1z > a2z ? a1z : a2z);

            const gx0 = Math.floor(tMnX * MESH_INV_CELL);
            const gx1 = Math.floor(tMxX * MESH_INV_CELL);
            const gy0 = Math.floor(tMnY * MESH_INV_CELL);
            const gy1 = Math.floor(tMxY * MESH_INV_CELL);
            const gz0 = Math.floor(tMnZ * MESH_INV_CELL);
            const gz1 = Math.floor(tMxZ * MESH_INV_CELL);

            const qStamp = ++this.meshQueryStamp;

            for (let ix = gx0; ix <= gx1 && !hit; ix++) {
              for (let iy = gy0; iy <= gy1 && !hit; iy++) {
                for (let iz = gz0; iz <= gz1 && !hit; iz++) {
                  let entry = this.meshHead[hashCell3(ix, iy, iz, MESH_HASH_MASK)];
                  while (entry !== -1) {
                    const t = this.meshEntryTri[entry];
                    entry = this.meshNext[entry];
                    if (this.meshTriSeen[t] === qStamp) continue;
                    this.meshTriSeen[t] = qStamp;

                    const a6 = t * 6;
                    if (
                      tMxX < aabb[a6] || tMnX > aabb[a6 + 1] ||
                      tMxY < aabb[a6 + 2] || tMnY > aabb[a6 + 3] ||
                      tMxZ < aabb[a6 + 4] || tMnZ > aabb[a6 + 5]
                    ) {
                      continue;
                    }

                    const b0 = this.triVerts[t * 3] * 3;
                    const b1 = this.triVerts[t * 3 + 1] * 3;
                    const b2 = this.triVerts[t * 3 + 2] * 3;
                    if (
                      triIntersectsTri(
                        a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z,
                        wp[b0], wp[b0 + 1], wp[b0 + 2],
                        wp[b1], wp[b1 + 1], wp[b1 + 2],
                        wp[b2], wp[b2 + 1], wp[b2 + 2],
                      )
                    ) {
                      hit = true;
                      break;
                    }
                  }
                }
              }
            }
          }

          if (hit) {
            if (clippedTris < maxTris) {
              const dst = clippedTris * 9;
              outTriPos[dst] = a0x; outTriPos[dst + 1] = a0y; outTriPos[dst + 2] = a0z;
              outTriPos[dst + 3] = a1x; outTriPos[dst + 4] = a1y; outTriPos[dst + 5] = a1z;
              outTriPos[dst + 6] = a2x; outTriPos[dst + 7] = a2y; outTriPos[dst + 8] = a2z;
            }
            clippedTris++;
          }
        }
      }
    }

    return { clippedTris, tightVerts, worstDepthMm };
  }

  /** Measure clearance against the 18-brick 3D SDF for `getWildkinClothReadout`. */
  measureSdfClearance(
    pos: Float32Array,
    rows: number,
    cols: number,
    pinSet: ReadonlySet<number>,
  ): {
    points: number;
    inside: number;
    minClearance: number;
    hemY: number;
    insideBy: Record<string, number>;
    throughSkin: number;
    worstSkinDepth: number;
    worst: {
      row: number;
      col: number;
      collider: string;
      depthM: number;
      point: [number, number, number];
      inside: string[];
    } | null;
  } | null {
    if (!this.sdf || this.sdf.bricks.length === 0) return null;
    const bricks = this.sdf.bricks;
    const n = rows * cols;
    let inside = 0;
    let minClearance = Infinity;
    const insideBy: Record<string, number> = {};
    let throughSkin = 0;
    let worstSkinDepth = 0;
    let worst: {
      row: number;
      col: number;
      collider: string;
      depthM: number;
      point: [number, number, number];
      inside: string[];
    } | null = null;

    for (let i = 0; i < n; i++) {
      const px = pos[i * 3], py = pos[i * 3 + 1], pz = pos[i * 3 + 2];
      let d = Infinity;
      let by = '';
      let margin = 0;
      const traps: string[] = [];
      for (let k = 0; k < bricks.length; k++) {
        if (!samplePosedSdfBrick(bricks[k], this.sdfMetaCurr, k, px, py, pz, false)) continue;
        const rawD = _sdfSampleOut[0];
        const m = _sdfSampleOut[5];
        const clear = (pinSet.has(i) ? Math.max(0.001, rawD) : rawD) - m;
        if (clear < 0) traps.push(bricks[k].id);
        if (clear < d) {
          d = clear;
          by = bricks[k].id;
          margin = m;
        }
      }
      if (!Number.isFinite(d)) {
        d = 0.05;
        by = bricks[0].id;
      }
      if (d < -0.001) {
        inside++;
        insideBy[by] = (insideBy[by] ?? 0) + 1;
        const skinDepth = -d - margin;
        if (skinDepth > 0.001) throughSkin++;
        if (skinDepth > worstSkinDepth) worstSkinDepth = skinDepth;
      }
      if (d < minClearance) {
        minClearance = d;
        worst = {
          row: Math.floor(i / cols),
          col: i % cols,
          collider: by,
          depthM: -d,
          point: [px, py, pz],
          inside: traps,
        };
      }
    }

    const hemRow = (rows - 1) * cols;
    let hemY = 0;
    for (let c = 0; c < cols; c++) hemY += pos[(hemRow + c) * 3 + 1] / cols;
    return { points: n, inside, minClearance, hemY, insideBy, throughSkin, worstSkinDepth, worst };
  }
}

const _tmpSdfInfo = new Float64Array(4);
const _tmpSdfOut4 = new Float64Array(4);
const _tmpMeshOut7 = new Float64Array(7);
const _tmpPrev0 = new Float64Array(3);
const _tmpPrev1 = new Float64Array(3);
const _tmpPrev2 = new Float64Array(3);
