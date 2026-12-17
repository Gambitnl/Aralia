/**
 * This file implements `StKnnBodyMeshCollider`: exact cloth-against-clothes/body
 * triangle collision with a configurable shell-thickness property, powered by
 * the 4-operator ST-kNN algorithm from `LuckyIYI/fast-collision-detection`.
 *
 * Why it exists: Baked 32x32x32 per-bone voxel shells (`sdfColliders.ts`) blur
 * across narrow anatomical gaps like the armpit and upper thighs, creating
 * visible "webbing" bridges. Colliding directly against the character's live
 * moving clothes and body triangles with a thin outward shell thickness
 * eliminates that webbing completely — and ST-kNN's top-K temporal memory +
 * neighbor propagation + amortized rotating hash keeps the check fast enough
 * for real-time 60 FPS character animation without scanning all 26,000+ mesh
 * triangles every frame.
 *
 * Called by: `nedoClothGarment.ts` (when `bodyCollisionMode === 'st-knn-mesh'`),
 *            `stKnnContact.test.ts`
 * Depends on: `nedoContact.ts` (`closestPointOnTriangle`)
 */

import { closestPointOnTriangle } from './nedoContact';

// ============================================================================
// Constants & Types
// ============================================================================

/** Top-K nearest body/clothes triangles remembered per cloth vertex. */
const K_SLOTS = 4;

/** Top-M cached triangles pulled from each adjacent cloth-grid neighbor (Graph-JFA). */
const PROPAGATE_M = 2;

/** Direct-slot rotating spatial hash sizing (fixed memory, zero per-frame allocations). */
const HASH_BUCKETS = 8192;
const HASH_MASK = HASH_BUCKETS - 1;
const HASH_SLOTS = 32;

/** Live skinned body/clothes triangle buffers (provided by `JoltSurfaceCollider`). */
export interface LiveSkinnedSurfaceView {
  readonly nVerts: number;
  readonly nTris: number;
  readonly triVerts: Uint32Array;
  readonly worldPosCurr: Float32Array;
  readonly triNormal: Float32Array;
  readonly vertStamped: Int32Array;
  readonly skinStamp: number;
}

export interface BvhTrimeshStepResult {
  readonly pushedCount: number;
  readonly candidatesChecked: number;
  readonly nodesVisited: number;
  readonly collisionMs: number;
  readonly backend: 'webgpu' | 'cpu';
}

export interface StKnnRearBias {
  readonly startRow: number;
  readonly rearX: number;
  readonly rearY: number;
  readonly rearZ: number;
}

export interface StKnnBodyStepResult {
  /** Number of cloth vertices pushed outward onto the clothes shell surface. */
  readonly pushedCount: number;
  /** Number of exact vertex-vs-triangle narrowphase checks evaluated this step. */
  readonly candidatesChecked: number;
  /** Whether the amortized spatial hash pass ran on this step. */
  readonly hashPassRan: boolean;
  /** Wall-clock milliseconds spent in this body-collision pass. */
  readonly collisionMs: number;
}

// ============================================================================
// Helpers
// ============================================================================

function hashCell(ix: number, iy: number, iz: number): number {
  return ((Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0) & HASH_MASK;
}

function insertTopK(ids: Int32Array, dists: Float64Array, triId: number, distSq: number): void {
  if (distSq >= dists[K_SLOTS - 1]) return;
  let pos = K_SLOTS - 1;
  while (pos > 0 && distSq < dists[pos - 1]) {
    ids[pos] = ids[pos - 1];
    dists[pos] = dists[pos - 1];
    pos--;
  }
  ids[pos] = triId;
  dists[pos] = distSq;
}

// ============================================================================
// ST-kNN Exact Clothes/Body Mesh Collider
// ============================================================================
// Maintains a per-cloth-vertex top-4 cache of nearest exterior clothes/body
// triangles and pushes penetrating vertices cleanly outward along the exact
// triangle normal to `shellThicknessM` (zero voxel bubble, zero webbing).
// ============================================================================

export class StKnnBodyMeshCollider {
  private readonly rows: number;
  private readonly cols: number;
  private readonly wrap: boolean;
  private readonly clothVertCount: number;

  // Ping-pong top-K caches storing nearest body/clothes triangle indices per cloth vertex.
  private cacheIn: Int32Array;
  private cacheOut: Int32Array;

  // Edge-adjacent triangle table on the body/clothes mesh (built once on first step).
  private triAdj3: Int32Array | null = null;
  private builtForTris = -1;

  // Fixed-size direct-slot rotating spatial hash for amortized Operator 3 probes.
  private readonly hashTable = new Int32Array(HASH_BUCKETS * HASH_SLOTS).fill(-1);
  private readonly hashCounts = new Uint8Array(HASH_BUCKETS);
  private readonly hashCursor = new Uint8Array(HASH_BUCKETS);

  // Per-vertex deduplication stamps.
  private seenTriStamp = new Int32Array(0);
  private triStamp = 0;
  private stepIndex = 0;

  // Reusable scratch registers for top-K ranking.
  private readonly topIds = new Int32Array(K_SLOTS);
  private readonly topDists = new Float64Array(K_SLOTS);
  // Scratch accumulators for the quad-center clearance pass (zero alloc).
  private readonly quadAccDx: Float32Array;
  private readonly quadAccDy: Float32Array;
  private readonly quadAccDz: Float32Array;
  private readonly quadAccW: Float32Array;
  private readonly orientOut4 = new Float64Array(4);

  constructor(rows: number, cols: number, wrap: boolean) {
    this.rows = rows;
    this.cols = cols;
    this.wrap = wrap;
    this.clothVertCount = rows * cols;
    this.cacheIn = new Int32Array(this.clothVertCount * K_SLOTS).fill(-1);
    this.cacheOut = new Int32Array(this.clothVertCount * K_SLOTS).fill(-1);
    this.quadAccDx = new Float32Array(this.clothVertCount);
    this.quadAccDy = new Float32Array(this.clothVertCount);
    this.quadAccDz = new Float32Array(this.clothVertCount);
    this.quadAccW = new Float32Array(this.clothVertCount);
  }

  /** Clears temporal caches (call after character teleports or pose resets). */
  reset(): void {
    this.cacheIn.fill(-1);
    this.cacheOut.fill(-1);
    this.stepIndex = 0;
  }

  /** Precomputes up to 3 edge-adjacent body/clothes triangles per triangle for Operator 4 sliding. */
  private ensureBodyAdjacency(surface: LiveSkinnedSurfaceView): void {
    if (this.triAdj3 && this.builtForTris === surface.nTris) return;
    const nTris = surface.nTris;
    const nVerts = Math.max(1, surface.nVerts);
    const triAdj3 = new Int32Array(nTris * 3).fill(-1);
    const adjCount = new Uint8Array(nTris);
    const edgeToTri = new Map<number, number>();
    const tv = surface.triVerts;

    const link = (t1: number, t2: number) => {
      if (t1 === t2) return;
      const b1 = t1 * 3;
      const c1 = adjCount[t1];
      if (c1 < 3 && triAdj3[b1] !== t2 && triAdj3[b1 + 1] !== t2 && triAdj3[b1 + 2] !== t2) {
        triAdj3[b1 + c1] = t2;
        adjCount[t1] = c1 + 1;
      }
      const b2 = t2 * 3;
      const c2 = adjCount[t2];
      if (c2 < 3 && triAdj3[b2] !== t1 && triAdj3[b2 + 1] !== t1 && triAdj3[b2 + 2] !== t1) {
        triAdj3[b2 + c2] = t1;
        adjCount[t2] = c2 + 1;
      }
    };

    for (let t = 0; t < nTris; t++) {
      const a = tv[t * 3];
      const b = tv[t * 3 + 1];
      const c = tv[t * 3 + 2];
      const pairs: [number, number][] = [
        [a, b],
        [b, c],
        [c, a],
      ];
      for (let k = 0; k < 3; k++) {
        const u = pairs[k][0];
        const v = pairs[k][1];
        const key = u < v ? u * nVerts + v : v * nVerts + u;
        const prev = edgeToTri.get(key);
        if (prev === undefined) edgeToTri.set(key, t);
        else link(prev, t);
      }
    }

    this.triAdj3 = triAdj3;
    this.builtForTris = nTris;
    if (this.seenTriStamp.length < nTris) {
      this.seenTriStamp = new Int32Array(nTris);
      this.triStamp = 0;
    }
  }

  /**
   * Pushes non-pinned cloth vertices cleanly outside the exact live clothes/body
   * triangles using the specified `shellThicknessM` outward padding, runs a fast
   * quad-center clearance pass so curved shoulders never poke through quad interiors,
   * and optionally writes exact surface contact planes into `bodyContactOut` for the
   * GPU NeDO solver iterations.
   */
  resolveAgainstSurface(
    clothPositions: Float32Array,
    pinMask: Uint8Array,
    surface: LiveSkinnedSurfaceView,
    clothBounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
    shellThicknessM: number,
    hashStride: 1 | 2 = 2,
    bodyContactOut?: Float32Array,
    sampleOutwardDir?: (x: number, y: number, z: number, out4: Float64Array) => boolean,
    rearBias?: StKnnRearBias,
  ): StKnnBodyStepResult {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (surface.nTris === 0) {
      if (bodyContactOut) {
        for (let v = 0; v < this.clothVertCount; v++) bodyContactOut[v * 12 + 7] = 0;
      }
      return { pushedCount: 0, candidatesChecked: 0, hashPassRan: false, collisionMs: 0 };
    }

    this.ensureBodyAdjacency(surface);

    const thickness = Math.max(0.001, Math.min(0.025, shellThicknessM));
    // Capture band behind a thin triangle so fast-moving cloth is still pushed back outward,
    // tight enough that opposite-side limb triangles are never misclassified as penetrations.
    const maxInsideCapture = 0.024;
    const maxQueryDist = Math.max(0.045, thickness + 0.030);
    const maxQueryDistSq = maxQueryDist * maxQueryDist;
    const contactRadius = 0.010;
    const doHash = this.stepIndex === 0 || (this.stepIndex % hashStride === 0);

    const cellSize = 0.032;
    const invCell = 1 / cellSize;

    const tv = surface.triVerts;
    const wp = surface.worldPosCurr;
    const tn = surface.triNormal;
    const vs = surface.vertStamped;
    const sStamp = surface.skinStamp;
    const triAdj3 = this.triAdj3!;

    // ------------------------------------------------------------------------
    // Operator 3 (Build): Amortized Rotating Spatial Hash of Active Body Tris
    // ------------------------------------------------------------------------
    if (doHash) {
      this.hashCounts.fill(0);
      this.hashCursor.fill(0);
      const pad = maxQueryDist;
      const bMinX = clothBounds.minX - pad, bMaxX = clothBounds.maxX + pad;
      const bMinY = clothBounds.minY - pad, bMaxY = clothBounds.maxY + pad;
      const bMinZ = clothBounds.minZ - pad, bMaxZ = clothBounds.maxZ + pad;

      for (let t = 0; t < surface.nTris; t++) {
        const i0 = tv[t * 3];
        const i1 = tv[t * 3 + 1];
        const i2 = tv[t * 3 + 2];
        if (vs[i0] !== sStamp || vs[i1] !== sStamp || vs[i2] !== sStamp) continue;

        const x0 = wp[i0 * 3], y0 = wp[i0 * 3 + 1], z0 = wp[i0 * 3 + 2];
        const x1 = wp[i1 * 3], y1 = wp[i1 * 3 + 1], z1 = wp[i1 * 3 + 2];
        const x2 = wp[i2 * 3], y2 = wp[i2 * 3 + 1], z2 = wp[i2 * 3 + 2];

        const mnX = Math.min(x0, x1, x2) - thickness;
        const mxX = Math.max(x0, x1, x2) + thickness;
        if (mxX < bMinX || mnX > bMaxX) continue;
        const mnY = Math.min(y0, y1, y2) - thickness;
        const mxY = Math.max(y0, y1, y2) + thickness;
        if (mxY < bMinY || mnY > bMaxY) continue;
        const mnZ = Math.min(z0, z1, z2) - thickness;
        const mxZ = Math.max(z0, z1, z2) + thickness;
        if (mxZ < bMinZ || mnZ > bMaxZ) continue;

        const gx0 = Math.floor(mnX * invCell), gx1 = Math.floor(mxX * invCell);
        const gy0 = Math.floor(mnY * invCell), gy1 = Math.floor(mxY * invCell);
        const gz0 = Math.floor(mnZ * invCell), gz1 = Math.floor(mxZ * invCell);
        if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1) > 96) continue;

        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gy = gy0; gy <= gy1; gy++) {
            for (let gz = gz0; gz <= gz1; gz++) {
              const b = hashCell(gx, gy, gz);
              const cur = this.hashCursor[b];
              this.hashTable[b * HASH_SLOTS + cur] = t;
              this.hashCursor[b] = (cur + 1) & (HASH_SLOTS - 1);
              if (this.hashCounts[b] < HASH_SLOTS) this.hashCounts[b]++;
            }
          }
        }
      }
    }

    // ------------------------------------------------------------------------
    // Per-Vertex ST-kNN Query + Nearest-Triangle Outward Shell Projection
    // ------------------------------------------------------------------------
    let pushedCount = 0;
    let candidatesChecked = 0;
    const cIn = this.cacheIn;
    const cOut = this.cacheOut;
    const seen = this.seenTriStamp;
    const topIds = this.topIds;
    const topDists = this.topDists;
    const { rows, cols, wrap } = this;

    for (let v = 0; v < this.clothVertCount; v++) {
      if (pinMask[v]) {
        if (bodyContactOut) bodyContactOut[v * 12 + 7] = 0;
        continue;
      }
      const o = v * 3;
      let px = clothPositions[o];
      let py = clothPositions[o + 1];
      let pz = clothPositions[o + 2];

      this.triStamp++;
      if (this.triStamp >= 0x7ffffff0) {
        seen.fill(0);
        this.triStamp = 1;
      }
      const stamp = this.triStamp;

      topIds.fill(-1);
      topDists.fill(Infinity);

      // Track the SINGLE NEAREST surface triangle by Euclidean distance so an opposite-side
      // limb or chest triangle (with negative normal dot product) can NEVER hijack projection.
      let nearDistSq = Infinity;
      let nearQx = 0;
      let nearQy = 0;
      let nearQz = 0;
      let nearNx = 0;
      let nearNy = 0;
      let nearNz = 0;
      let nearSigned = Infinity;

      const testTri = (t: number) => {
        if (t < 0 || t >= surface.nTris || seen[t] === stamp) return;
        seen[t] = stamp;

        const i0 = tv[t * 3];
        const i1 = tv[t * 3 + 1];
        const i2 = tv[t * 3 + 2];
        if (vs[i0] !== sStamp || vs[i1] !== sStamp || vs[i2] !== sStamp) return;

        candidatesChecked++;
        const a3 = i0 * 3, b3 = i1 * 3, c3 = i2 * 3;
        const cp = closestPointOnTriangle(
          px, py, pz,
          wp[a3], wp[a3 + 1], wp[a3 + 2],
          wp[b3], wp[b3 + 1], wp[b3 + 2],
          wp[c3], wp[c3 + 1], wp[c3 + 2],
        );

        const dx = px - cp.qx;
        const dy = py - cp.qy;
        const dz = pz - cp.qz;
        const distSq = dx * dx + dy * dy + dz * dz;
        insertTopK(topIds, topDists, t, distSq);

        if (distSq > maxQueryDistSq) return;

        // Defer expensive `sampleOutwardDir` to ONCE per cloth vertex on the winning
        // nearest triangle (25x fewer SDF gradient lookups with identical math).
        if (distSq < nearDistSq - 1e-7) {
          const nx = tn[t * 3];
          const ny = tn[t * 3 + 1];
          const nz = tn[t * 3 + 2];
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen < 1e-6) return;
          nearDistSq = distSq;
          nearQx = cp.qx;
          nearQy = cp.qy;
          nearQz = cp.qz;
          nearNx = nx / nLen;
          nearNy = ny / nLen;
          nearNz = nz / nLen;
        }
      };

      // Op 1 — Temporal Reuse: re-check last frame's top-4 clothes triangles.
      const base = v * K_SLOTS;
      for (let k = 0; k < K_SLOTS; k++) {
        const t = cIn[base + k];
        if (t >= 0) testTri(t);
      }

      // Op 2 — Query-Mesh Propagation (Graph-JFA): pull top-2 cached triangles from 4 cloth grid
      // neighbors inline (zero per-vertex array allocations).
      const r = Math.floor(v / cols);
      const c = v % cols;
      const nb0 = r > 0 ? (r - 1) * cols + c : -1;
      const nb1 = r + 1 < rows ? (r + 1) * cols + c : -1;
      const nb2 = c > 0 ? r * cols + (c - 1) : wrap ? r * cols + (cols - 1) : -1;
      const nb3 = c + 1 < cols ? r * cols + (c + 1) : wrap ? r * cols : -1;
      if (nb0 >= 0) { const nbBase = nb0 * K_SLOTS; for (let m = 0; m < PROPAGATE_M; m++) { const t = cIn[nbBase + m]; if (t >= 0) testTri(t); } }
      if (nb1 >= 0) { const nbBase = nb1 * K_SLOTS; for (let m = 0; m < PROPAGATE_M; m++) { const t = cIn[nbBase + m]; if (t >= 0) testTri(t); } }
      if (nb2 >= 0) { const nbBase = nb2 * K_SLOTS; for (let m = 0; m < PROPAGATE_M; m++) { const t = cIn[nbBase + m]; if (t >= 0) testTri(t); } }
      if (nb3 >= 0) { const nbBase = nb3 * K_SLOTS; for (let m = 0; m < PROPAGATE_M; m++) { const t = cIn[nbBase + m]; if (t >= 0) testTri(t); } }

      // Op 3 — Amortized Spatial Hash Probe.
      if (doHash) {
        const b = hashCell(Math.floor(px * invCell), Math.floor(py * invCell), Math.floor(pz * invCell));
        const cnt = this.hashCounts[b];
        const hBase = b * HASH_SLOTS;
        for (let s = 0; s < cnt; s++) {
          testTri(this.hashTable[hBase + s]);
        }
      }

      // Op 4 — Target-Mesh Adjacency: expand 3 adjacent triangles on the clothes mesh around closest hit.
      const bestTri = topIds[0];
      if (bestTri >= 0) {
        const aBase = bestTri * 3;
        for (let j = 0; j < 3; j++) {
          const at = triAdj3[aBase + j];
          if (at >= 0) testTri(at);
        }
      }

      // Persist new top-K cache for next frame.
      for (let k = 0; k < K_SLOTS; k++) {
        cOut[base + k] = topIds[k];
      }

      // Orient the winning nearest triangle's normal strictly outward ONCE per cloth vertex.
      // For lower-cape rows (`rearBias`), steer sideways/forward leg-side normals rearward
      // so a backward-swinging calf always pushes the cape BEHIND the legs instead of wedging
      // it into the narrow gap between the thighs/boots.
      if (nearDistSq < Infinity) {
        if (sampleOutwardDir && sampleOutwardDir(nearQx, nearQy, nearQz, this.orientOut4)) {
          if (nearNx * this.orientOut4[1] + nearNy * this.orientOut4[2] + nearNz * this.orientOut4[3] < 0) {
            nearNx = -nearNx;
            nearNy = -nearNy;
            nearNz = -nearNz;
          }
        }
        if (rearBias && r >= rearBias.startRow) {
          const rearDot = nearNx * rearBias.rearX + nearNy * rearBias.rearY + nearNz * rearBias.rearZ;
          if (rearDot < 0.45) {
            const bx = nearNx * 0.25 + rearBias.rearX * 0.95;
            const by = nearNy * 0.25 + rearBias.rearY * 0.95;
            const bz = nearNz * 0.25 + rearBias.rearZ * 0.95;
            const bLen = Math.hypot(bx, by, bz);
            if (bLen > 1e-6) {
              nearNx = bx / bLen;
              nearNy = by / bLen;
              nearNz = bz / bLen;
            }
          }
        }
        nearSigned = (px - nearQx) * nearNx + (py - nearQy) * nearNy + (pz - nearQz) * nearNz;
      }

      // Row-aware clearance: add +2.5 mm over tightly curved upper shoulders (rows 1..5)
      // and +4.0 mm across the live-flaring tunic skirt hem band (rows 12..21) so curved
      // pauldrons and the live NeDO tunic never poke through the cape or 4x Bicubic surface.
      const rowBoost = r <= 5 ? 0.0025 : (r >= 12 && r <= 21 ? 0.004 : 0);
      const localThickness = thickness + rowBoost;

      // Apply exact outward shell projection along the NEAREST triangle's outward normal,
      // capped per step (`0.028 m`) so fast-swinging legs and elbows brush the cape aside
      // cleanly without snapping vertices around a limb.
      if (nearDistSq < Infinity && nearSigned < localThickness && nearSigned > -maxInsideCapture) {
        const stepDx = (nearQx + nearNx * localThickness) - px;
        const stepDy = (nearQy + nearNy * localThickness) - py;
        const stepDz = (nearQz + nearNz * localThickness) - pz;
        const stepLen = Math.hypot(stepDx, stepDy, stepDz);
        const maxStep = 0.028;
        if (stepLen > maxStep && stepLen > 1e-6) {
          const s = maxStep / stepLen;
          px += stepDx * s;
          py += stepDy * s;
          pz += stepDz * s;
        } else {
          px += stepDx;
          py += stepDy;
          pz += stepDz;
        }
        py = Math.max(0.015, py);
        clothPositions[o] = px;
        clothPositions[o + 1] = py;
        clothPositions[o + 2] = pz;
        nearSigned = localThickness;
        pushedCount++;
      }

      // Feed the exact nearest clothes/body contact plane into the GPU NeDO solver so
      // all 4-8 GPU iterations slide smoothly over the exact surface instead of sinking in.
      if (bodyContactOut) {
        const bOff = v * 12;
        if (nearDistSq < Infinity && nearSigned < localThickness + contactRadius + 0.008 && nearSigned > -maxInsideCapture) {
          bodyContactOut[bOff] = nearQx + nearNx * localThickness;
          bodyContactOut[bOff + 1] = nearQy + nearNy * localThickness;
          bodyContactOut[bOff + 2] = nearQz + nearNz * localThickness;
          bodyContactOut[bOff + 3] = contactRadius;
          bodyContactOut[bOff + 4] = nearNx;
          bodyContactOut[bOff + 5] = nearNy;
          bodyContactOut[bOff + 6] = nearNz;
          bodyContactOut[bOff + 7] = 1.0;
          bodyContactOut[bOff + 8] = 0;
          bodyContactOut[bOff + 9] = 0;
          bodyContactOut[bOff + 10] = 0;
          bodyContactOut[bOff + 11] = 220.0;
        } else {
          bodyContactOut[bOff + 7] = 0;
        }
      }
    }

    // ------------------------------------------------------------------------
    // Fast Quad-Center Clearance Pass (zero extra hash lookups)
    // Reuses each quad's 4 corner cached triangles so curved shoulders and backs
    // never poke through cloth quad interiors even at 1.0 mm shell thickness.
    // ------------------------------------------------------------------------
    const colSteps = wrap ? cols : cols - 1;
    this.quadAccDx.fill(0);
    this.quadAccDy.fill(0);
    this.quadAccDz.fill(0);
    this.quadAccW.fill(0);
    let quadHits = 0;
    const quadMargin = Math.max(thickness, 0.0025);

    // Start at row 0 so the quad strip directly below the pinned collar clears the curved
    // chainmail shoulder cap (row-0 vertices are skipped via `pinMask[vi]`, so only row 1 lifts).
    for (let r = 0; r + 1 < rows; r++) {
      const qRowBoost = r <= 5 ? 0.0025 : (r >= 12 && r <= 21 ? 0.004 : 0);
      const localQuadMargin = quadMargin + qRowBoost;
      for (let c = 0; c < colSteps; c++) {
        const c1 = (c + 1) % cols;
        const i0 = r * cols + c;
        const i1 = r * cols + c1;
        const i2 = (r + 1) * cols + c;
        const i3 = (r + 1) * cols + c1;
        const mx = 0.25 * (clothPositions[i0 * 3] + clothPositions[i1 * 3] + clothPositions[i2 * 3] + clothPositions[i3 * 3]);
        const my = 0.25 * (clothPositions[i0 * 3 + 1] + clothPositions[i1 * 3 + 1] + clothPositions[i2 * 3 + 1] + clothPositions[i3 * 3 + 1]);
        const mz = 0.25 * (clothPositions[i0 * 3 + 2] + clothPositions[i1 * 3 + 2] + clothPositions[i2 * 3 + 2] + clothPositions[i3 * 3 + 2]);

        let qBestDistSq = maxQueryDistSq;
        let qBestQx = 0, qBestQy = 0, qBestQz = 0;
        let qBestNx = 0, qBestNy = 0, qBestNz = 0;
        let qBestSigned = Infinity;

        // Check each corner's top-1 cached triangle (up to 4 unique triangles).
        const corners = [i0, i1, i2, i3];
        for (let ci = 0; ci < 4; ci++) {
          const t = cOut[corners[ci] * K_SLOTS];
          if (t < 0 || t >= surface.nTris) continue;
          const a0 = tv[t * 3], a1 = tv[t * 3 + 1], a2 = tv[t * 3 + 2];
          if (vs[a0] !== sStamp || vs[a1] !== sStamp || vs[a2] !== sStamp) continue;
          const cp = closestPointOnTriangle(
            mx, my, mz,
            wp[a0 * 3], wp[a0 * 3 + 1], wp[a0 * 3 + 2],
            wp[a1 * 3], wp[a1 * 3 + 1], wp[a1 * 3 + 2],
            wp[a2 * 3], wp[a2 * 3 + 1], wp[a2 * 3 + 2],
          );
          const dx = mx - cp.qx, dy = my - cp.qy, dz = mz - cp.qz;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq >= qBestDistSq) continue;
          const nx = tn[t * 3], ny = tn[t * 3 + 1], nz = tn[t * 3 + 2];
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen < 1e-6) continue;
          qBestDistSq = dSq;
          qBestQx = cp.qx; qBestQy = cp.qy; qBestQz = cp.qz;
          let qnx = nx / nLen, qny = ny / nLen, qnz = nz / nLen;
          if (sampleOutwardDir && sampleOutwardDir(cp.qx, cp.qy, cp.qz, this.orientOut4)) {
            if (qnx * this.orientOut4[1] + qny * this.orientOut4[2] + qnz * this.orientOut4[3] < 0) {
              qnx = -qnx; qny = -qny; qnz = -qnz;
            }
          }
          qBestNx = qnx; qBestNy = qny; qBestNz = qnz;
          qBestSigned = dx * qBestNx + dy * qBestNy + dz * qBestNz;
        }

        if (qBestDistSq < maxQueryDistSq && qBestSigned < localQuadMargin && qBestSigned > -maxInsideCapture) {
          const pushX = (qBestQx + qBestNx * localQuadMargin) - mx;
          const pushY = (qBestQy + qBestNy * localQuadMargin) - my;
          const pushZ = (qBestQz + qBestNz * localQuadMargin) - mz;
          const mag = Math.hypot(pushX, pushY, pushZ);
          if (mag > 1e-5) {
            const sc = Math.min(mag, 0.025) / mag;
            const pxq = pushX * sc, pyq = pushY * sc, pzq = pushZ * sc;
            quadHits++;
            for (let ci = 0; ci < 4; ci++) {
              const vi = corners[ci];
              if (pinMask[vi]) continue;
              this.quadAccDx[vi] += pxq;
              this.quadAccDy[vi] += pyq;
              this.quadAccDz[vi] += pzq;
              this.quadAccW[vi] += 1;
            }
          }
        }
      }
    }

    if (quadHits > 0) {
      for (let v = 0; v < this.clothVertCount; v++) {
        const w = this.quadAccW[v];
        if (w <= 0) continue;
        clothPositions[v * 3] += this.quadAccDx[v] / w;
        clothPositions[v * 3 + 1] = Math.max(0.015, clothPositions[v * 3 + 1] + this.quadAccDy[v] / w);
        clothPositions[v * 3 + 2] += this.quadAccDz[v] / w;
      }
    }

    // Swap ping-pong caches and advance step counter.
    this.cacheIn = cOut;
    this.cacheOut = cIn;
    this.stepIndex++;

    const collisionMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return { pushedCount, candidatesChecked, hashPassRan: doHash, collisionMs };
  }
}
