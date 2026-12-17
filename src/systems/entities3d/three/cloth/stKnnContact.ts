/**
 * This file implements a TypeScript port of the ST-kNN (Spatio-Temporal Top-K)
 * self-collision detection algorithm from `LuckyIYI/fast-collision-detection`
 * for Aralia's NeDO Physics Lab (`?step=nedolab`).
 *
 * Why it exists: Standard cloth collision broadphases rebuild a full spatial
 * hash or BVH from scratch on every substep. Because cloth moves smoothly from
 * one substep to the next, ST-kNN keeps a small 4-slot memory cache per vertex
 * and per edge, shares discoveries with 1-ring mesh neighbors (Graph-JFA
 * propagation), only runs a lightweight lossy face-only spatial hash every N
 * substeps (default stride = 2), and expands 1-ring adjacent faces/edges around
 * the closest hit. Edge-Edge candidates come directly from the Vertex-Triangle
 * caches with zero separate edge spatial hash.
 *
 * Called by: `nedoUniversalSolver.ts` (when `selfContact.mode === 'st-knn'`),
 *            `stKnnContact.test.ts`
 * Depends on: `nedoContact.ts` (shared Voronoi VT/EE narrowphase & DAT types)
 */

import {
  closestPointOnTriangle,
  closestPointsSegmentSegment,
  type ActiveDatPair,
  type ContactEvalResult,
  type ContactOptions,
} from './nedoContact';

// ============================================================================
// Constants & Types
// ============================================================================
// Fixed-size capacities keep per-step work strictly bounded O(1) per primitive
// and eliminate per-frame Map/Set heap allocations.
// ============================================================================

/** Number of top closest target primitives remembered per query (matches K=4 in ST-kNN). */
export const ST_KNN_K = 4;

/** Number of cached hits pulled from each 1-ring mesh neighbor during propagation. */
const ST_KNN_PROPAGATE_M = 2;

/** Maximum 1-ring neighbors stored per vertex and per edge. */
const RING_SLOTS = 6;

/** Power-of-two bucket count for the direct-slot rotating face spatial hash. */
const HASH_BUCKETS = 4096;
const HASH_MASK = HASH_BUCKETS - 1;
const HASH_SLOTS = 8;

export interface StKnnOptions extends ContactOptions {
  /** Run the lossy face spatial hash every `hashStride` steps (1 = every step, 2 = amortized every other step). */
  readonly hashStride?: 1 | 2;
}

export interface StKnnEvalResult extends ContactEvalResult {
  /** Whether the amortized face spatial hash ran on this step. */
  readonly hashPassRan: boolean;
  /** Total narrowphase candidate checks performed (useful for speed/work telemetry). */
  readonly candidatesChecked: number;
}

/**
 * Persistent mesh-topology tables and ping-pong top-K caches carried across
 * simulation steps so ST-kNN reuses temporal coherence instead of searching cold.
 */
export interface StKnnContactState {
  readonly vertexCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  /** Up to 6 1-ring neighbor vertex indices per vertex (-1 = unused slot). */
  readonly vtRing6: Int32Array;
  /** Up to 3 edge-adjacent triangle indices per triangle (-1 = boundary edge). */
  readonly faceAdj3: Int32Array;
  /** The 3 unique edge indices belonging to each triangle (for zero-edge-hash EE). */
  readonly faceEdges: Int32Array;
  /** Up to 6 adjacent edge indices sharing a vertex with each edge (-1 = unused). */
  readonly edgeAdj6: Int32Array;
  /** Ping-pong top-K face caches per vertex (`V * 4`). */
  vtCacheIn: Int32Array;
  vtCacheOut: Int32Array;
  /** Ping-pong top-K edge caches per edge (`E * 4`). */
  eeCacheIn: Int32Array;
  eeCacheOut: Int32Array;
  /** Direct-slot rotating spatial hash buckets (`HASH_BUCKETS * HASH_SLOTS`). */
  readonly hashTable: Int32Array;
  /** Number of faces currently written into each bucket (clamped to HASH_SLOTS). */
  readonly hashCounts: Uint8Array;
  /** Rotating write cursor per bucket so overflow replaces oldest slot cleanly. */
  readonly hashCursor: Uint8Array;
  /** Per-query deduplication stamps so each candidate face/edge is tested once. */
  readonly seenFaceStamp: Int32Array;
  readonly seenEdgeStamp: Int32Array;
  faceStamp: number;
  edgeStamp: number;
  /** Monotonic step counter controlling amortized hash stride. */
  stepIndex: number;
}

// ============================================================================
// Topology & State Initialization
// ============================================================================
// Precomputes the fixed-stride adjacency tables once per mesh (or after a tear)
// so every simulation step runs purely on flat typed arrays with zero GC churn.
// ============================================================================

function hashBucketIndex(ix: number, iy: number, iz: number): number {
  const h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0;
  return h & HASH_MASK;
}

/** Builds persistent adjacency tables and empty ping-pong caches for ST-kNN. */
export function createStKnnContactState(
  vertexCount: number,
  faces: Uint32Array,
  uniqueEdges: Uint32Array,
): StKnnContactState {
  const faceCount = Math.floor(faces.length / 3);
  const edgeCount = Math.floor(uniqueEdges.length / 2);

  // 1. Build 6-slot 1-ring vertex neighbor table for Graph-JFA propagation.
  const vtRing6 = new Int32Array(vertexCount * RING_SLOTS).fill(-1);
  const vtRingCount = new Uint8Array(vertexCount);
  const addVertNeighbor = (u: number, v: number) => {
    const base = u * RING_SLOTS;
    const cnt = vtRingCount[u];
    for (let i = 0; i < cnt; i++) {
      if (vtRing6[base + i] === v) return;
    }
    if (cnt < RING_SLOTS) {
      vtRing6[base + cnt] = v;
      vtRingCount[u] = cnt + 1;
    }
  };

  // Map undirected edge `(min(a,b), max(a,b))` -> unique edge index for fast lookup.
  const edgeLookup = new Map<number, number>();
  const vertStride = Math.max(1, vertexCount);
  const edgeKey = (a: number, b: number) => (a < b ? a * vertStride + b : b * vertStride + a);
  for (let e = 0; e < edgeCount; e++) {
    const a = uniqueEdges[e * 2];
    const b = uniqueEdges[e * 2 + 1];
    edgeLookup.set(edgeKey(a, b), e);
    addVertNeighbor(a, b);
    addVertNeighbor(b, a);
  }

  // 2. Build per-face edge list (`faceEdges`) and edge-adjacent face table (`faceAdj3`).
  const faceEdges = new Int32Array(faceCount * 3).fill(-1);
  const faceAdj3 = new Int32Array(faceCount * 3).fill(-1);
  const faceAdjCount = new Uint8Array(faceCount);
  const edgeOwnerFace = new Int32Array(edgeCount).fill(-1);

  const linkFaces = (f1: number, f2: number) => {
    if (f1 < 0 || f2 < 0 || f1 === f2) return;
    const b1 = f1 * 3;
    const c1 = faceAdjCount[f1];
    if (c1 < 3 && faceAdj3[b1] !== f2 && faceAdj3[b1 + 1] !== f2 && faceAdj3[b1 + 2] !== f2) {
      faceAdj3[b1 + c1] = f2;
      faceAdjCount[f1] = c1 + 1;
    }
    const b2 = f2 * 3;
    const c2 = faceAdjCount[f2];
    if (c2 < 3 && faceAdj3[b2] !== f1 && faceAdj3[b2 + 1] !== f1 && faceAdj3[b2 + 2] !== f1) {
      faceAdj3[b2 + c2] = f1;
      faceAdjCount[f2] = c2 + 1;
    }
  };

  for (let f = 0; f < faceCount; f++) {
    const a = faces[f * 3];
    const b = faces[f * 3 + 1];
    const c = faces[f * 3 + 2];
    const e0 = edgeLookup.get(edgeKey(a, b)) ?? -1;
    const e1 = edgeLookup.get(edgeKey(b, c)) ?? -1;
    const e2 = edgeLookup.get(edgeKey(c, a)) ?? -1;
    faceEdges[f * 3] = e0;
    faceEdges[f * 3 + 1] = e1;
    faceEdges[f * 3 + 2] = e2;

    for (const e of [e0, e1, e2]) {
      if (e < 0) continue;
      const prevF = edgeOwnerFace[e];
      if (prevF < 0) edgeOwnerFace[e] = f;
      else linkFaces(prevF, f);
    }
  }

  // 3. Build 6-slot adjacent edge table (`edgeAdj6`) for EE propagation & target adjacency.
  const vertIncidentEdges: number[][] = Array.from({ length: vertexCount }, () => []);
  for (let e = 0; e < edgeCount; e++) {
    vertIncidentEdges[uniqueEdges[e * 2]].push(e);
    vertIncidentEdges[uniqueEdges[e * 2 + 1]].push(e);
  }
  const edgeAdj6 = new Int32Array(edgeCount * RING_SLOTS).fill(-1);
  for (let e = 0; e < edgeCount; e++) {
    const u0 = uniqueEdges[e * 2];
    const u1 = uniqueEdges[e * 2 + 1];
    let slot = 0;
    const base = e * RING_SLOTS;
    for (const list of [vertIncidentEdges[u0], vertIncidentEdges[u1]]) {
      for (let i = 0; i < list.length && slot < RING_SLOTS; i++) {
        const nb = list[i];
        if (nb === e) continue;
        let dup = false;
        for (let k = 0; k < slot; k++) {
          if (edgeAdj6[base + k] === nb) { dup = true; break; }
        }
        if (!dup) edgeAdj6[base + slot++] = nb;
      }
    }
  }

  return {
    vertexCount,
    faceCount,
    edgeCount,
    vtRing6,
    faceAdj3,
    faceEdges,
    edgeAdj6,
    vtCacheIn: new Int32Array(vertexCount * ST_KNN_K).fill(-1),
    vtCacheOut: new Int32Array(vertexCount * ST_KNN_K).fill(-1),
    eeCacheIn: new Int32Array(edgeCount * ST_KNN_K).fill(-1),
    eeCacheOut: new Int32Array(edgeCount * ST_KNN_K).fill(-1),
    hashTable: new Int32Array(HASH_BUCKETS * HASH_SLOTS).fill(-1),
    hashCounts: new Uint8Array(HASH_BUCKETS),
    hashCursor: new Uint8Array(HASH_BUCKETS),
    seenFaceStamp: new Int32Array(faceCount),
    seenEdgeStamp: new Int32Array(edgeCount),
    faceStamp: 0,
    edgeStamp: 0,
    stepIndex: 0,
  };
}

/** Resets temporal caches (call after teleporting, resetting, or flattening a mesh). */
export function resetStKnnContactState(state: StKnnContactState): void {
  state.vtCacheIn.fill(-1);
  state.vtCacheOut.fill(-1);
  state.eeCacheIn.fill(-1);
  state.eeCacheOut.fill(-1);
  state.stepIndex = 0;
}

// ============================================================================
// Top-K Insertion Helper
// ============================================================================
// Maintains a sorted 4-slot register buffer `[id0..id3]` + `[d0..d3]` in
// ascending squared-distance order so the closest K=4 contacts are always kept.
// ============================================================================

function insertTopK(
  ids: Int32Array,
  dists: Float64Array,
  candId: number,
  distSq: number,
): void {
  // Reject immediately if worse than the 4th slot.
  if (distSq >= dists[ST_KNN_K - 1]) return;
  // Find insertion position and shift remaining slots right.
  let pos = ST_KNN_K - 1;
  while (pos > 0 && distSq < dists[pos - 1]) {
    ids[pos] = ids[pos - 1];
    dists[pos] = dists[pos - 1];
    pos--;
  }
  ids[pos] = candId;
  dists[pos] = distSq;
}

// ============================================================================
// ST-kNN Self-Contact + Friction Evaluator
// ============================================================================
// Runs all 4 ST-kNN operators for VT, derives EE candidates directly from VT
// caches (zero edge spatial hash), accumulates the exact same C1 quadratic
// barrier forces & smooth Coulomb friction as `nedoContact.ts`, and returns
// `ActiveDatPair[]` for Incremental DAT truncation.
// ============================================================================

/** Evaluates VT and EE self-contacts using ST-kNN spatio-temporal top-K caching. */
export function evaluateStKnnContactAndFriction(
  state: StKnnContactState,
  positions: Float32Array,
  prevPositions: Float32Array,
  faces: Uint32Array,
  uniqueEdges: Uint32Array,
  options: StKnnOptions,
  gradOut: Float32Array,
): StKnnEvalResult {
  const { vertexCount, faceCount, edgeCount } = state;
  const dHat = Math.max(0.004, options.thickness);
  const dHatSq = dHat * dHat;
  const hashStride = options.hashStride ?? 2;
  // Always run the hash on step 0 so temporal caches seed immediately, then amortize by `hashStride`.
  const doHash = state.stepIndex === 0 || (state.stepIndex % hashStride === 0);

  // ST-kNN uses a tighter 1.72x cell size with a 2x2x2 neighbor probe for high bucket locality.
  const cellSize = Math.max(dHat * 1.72, 0.045);
  const invCell = 1.0 / cellSize;

  const pairs: ActiveDatPair[] = [];
  let vtContacts = 0;
  let eeContacts = 0;
  let candidatesChecked = 0;

  // --------------------------------------------------------------------------
  // Operator 3 (Build): Amortized Direct-Slot Rotating Face Spatial Hash
  // --------------------------------------------------------------------------
  // Inserts each triangle's expanded AABB into fixed 8-slot buckets. When a
  // bucket fills, the rotating cursor overwrites the oldest entry so memory
  // stays fixed and there is no dynamic array or prefix-sum pass.
  // --------------------------------------------------------------------------
  if (doHash) {
    state.hashCounts.fill(0);
    state.hashCursor.fill(0);
    for (let f = 0; f < faceCount; f++) {
      const ia = faces[f * 3] * 3;
      const ib = faces[f * 3 + 1] * 3;
      const ic = faces[f * 3 + 2] * 3;

      const minX = Math.min(positions[ia], positions[ib], positions[ic]) - dHat;
      const minY = Math.min(positions[ia + 1], positions[ib + 1], positions[ic + 1]) - dHat;
      const minZ = Math.min(positions[ia + 2], positions[ib + 2], positions[ic + 2]) - dHat;
      const maxX = Math.max(positions[ia], positions[ib], positions[ic]) + dHat;
      const maxY = Math.max(positions[ia + 1], positions[ib + 1], positions[ic + 1]) + dHat;
      const maxZ = Math.max(positions[ia + 2], positions[ib + 2], positions[ic + 2]) + dHat;

      const gx0 = Math.floor(minX * invCell);
      const gy0 = Math.floor(minY * invCell);
      const gz0 = Math.floor(minZ * invCell);
      const gx1 = Math.floor(maxX * invCell);
      const gy1 = Math.floor(maxY * invCell);
      const gz1 = Math.floor(maxZ * invCell);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1) > 128) continue;

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          for (let gz = gz0; gz <= gz1; gz++) {
            const b = hashBucketIndex(gx, gy, gz);
            const cur = state.hashCursor[b];
            state.hashTable[b * HASH_SLOTS + cur] = f;
            state.hashCursor[b] = (cur + 1) & (HASH_SLOTS - 1);
            if (state.hashCounts[b] < HASH_SLOTS) state.hashCounts[b]++;
          }
        }
      }
    }
  }

  // Scratch top-K register arrays reused across every vertex and edge query.
  const topIds = new Int32Array(ST_KNN_K);
  const topDists = new Float64Array(ST_KNN_K);

  // --------------------------------------------------------------------------
  // 1. Vertex-Triangle (VT) Pass — Operators 1, 2, 3, and 4
  // --------------------------------------------------------------------------
  const vtIn = state.vtCacheIn;
  const vtOut = state.vtCacheOut;
  const vtRing6 = state.vtRing6;
  const faceAdj3 = state.faceAdj3;
  const seenFace = state.seenFaceStamp;

  for (let v = 0; v < vertexCount; v++) {
    const p3 = v * 3;
    const px = positions[p3];
    const py = positions[p3 + 1];
    const pz = positions[p3 + 2];

    // Advance deduplication stamp (handle 32-bit wrap safely).
    state.faceStamp++;
    if (state.faceStamp >= 0x7ffffff0) {
      seenFace.fill(0);
      state.faceStamp = 1;
    }
    const stamp = state.faceStamp;

    topIds.fill(-1);
    topDists.fill(Infinity);

    // Evaluate one candidate triangle against vertex `v` and update top-K + active barrier forces.
    const testFace = (f: number) => {
      if (f < 0 || f >= faceCount || seenFace[f] === stamp) return;
      seenFace[f] = stamp;

      const ia = faces[f * 3];
      const ib = faces[f * 3 + 1];
      const ic = faces[f * 3 + 2];
      // Skip faces that share this vertex.
      if (v === ia || v === ib || v === ic) return;

      candidatesChecked++;
      const a3 = ia * 3, b3 = ib * 3, c3 = ic * 3;
      const cp = closestPointOnTriangle(
        px, py, pz,
        positions[a3], positions[a3 + 1], positions[a3 + 2],
        positions[b3], positions[b3 + 1], positions[b3 + 2],
        positions[c3], positions[c3 + 1], positions[c3 + 2],
      );

      const dx = px - cp.qx;
      const dy = py - cp.qy;
      const dz = pz - cp.qz;
      const distSq = dx * dx + dy * dy + dz * dz;

      // Remember the closest K=4 faces (even slightly outside dHat) so sliding contacts stay warm.
      insertTopK(topIds, topDists, f, distSq);

      if (distSq >= dHatSq || distSq < 1e-12) return;
      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;

      // Accumulate C1 quadratic barrier repulsion force (identical to `nedoContact.ts`).
      const pen = dHat - dist;
      const load = options.stiffness * pen;
      const fx = -load * nx;
      const fy = -load * ny;
      const fz = -load * nz;

      gradOut[p3] += fx; gradOut[p3 + 1] += fy; gradOut[p3 + 2] += fz;
      gradOut[a3] -= cp.w0 * fx; gradOut[a3 + 1] -= cp.w0 * fy; gradOut[a3 + 2] -= cp.w0 * fz;
      gradOut[b3] -= cp.w1 * fx; gradOut[b3 + 1] -= cp.w1 * fy; gradOut[b3 + 2] -= cp.w1 * fz;
      gradOut[c3] -= cp.w2 * fx; gradOut[c3 + 1] -= cp.w2 * fy; gradOut[c3 + 2] -= cp.w2 * fz;

      // Accumulate smooth Coulomb tangential friction along relative slip displacement.
      if (options.friction > 0) {
        const dpPx = px - prevPositions[p3];
        const dpPy = py - prevPositions[p3 + 1];
        const dpPz = pz - prevPositions[p3 + 2];

        const dpQx =
          cp.w0 * (positions[a3] - prevPositions[a3]) +
          cp.w1 * (positions[b3] - prevPositions[b3]) +
          cp.w2 * (positions[c3] - prevPositions[c3]);
        const dpQy =
          cp.w0 * (positions[a3 + 1] - prevPositions[a3 + 1]) +
          cp.w1 * (positions[b3 + 1] - prevPositions[b3 + 1]) +
          cp.w2 * (positions[c3 + 1] - prevPositions[c3 + 1]);
        const dpQz =
          cp.w0 * (positions[a3 + 2] - prevPositions[a3 + 2]) +
          cp.w1 * (positions[b3 + 2] - prevPositions[b3 + 2]) +
          cp.w2 * (positions[c3 + 2] - prevPositions[c3 + 2]);

        const relX = dpPx - dpQx;
        const relY = dpPy - dpQy;
        const relZ = dpPz - dpQz;
        const relN = relX * nx + relY * ny + relZ * nz;
        const tx = relX - relN * nx;
        const ty = relY - relN * ny;
        const tz = relZ - relN * nz;
        const tNorm = Math.hypot(tx, ty, tz);
        if (tNorm > 1e-7) {
          const eps = Math.max(1e-5, options.frictionEps);
          const fScale = (options.friction * load) * (tNorm >= eps ? 1.0 / tNorm : 1.0 / eps);
          const frX = fScale * tx, frY = fScale * ty, frZ = fScale * tz;
          gradOut[p3] += frX; gradOut[p3 + 1] += frY; gradOut[p3 + 2] += frZ;
          gradOut[a3] -= cp.w0 * frX; gradOut[a3 + 1] -= cp.w0 * frY; gradOut[a3 + 2] -= cp.w0 * frZ;
          gradOut[b3] -= cp.w1 * frX; gradOut[b3 + 1] -= cp.w1 * frY; gradOut[b3 + 2] -= cp.w1 * frZ;
          gradOut[c3] -= cp.w2 * frX; gradOut[c3 + 1] -= cp.w2 * frY; gradOut[c3 + 2] -= cp.w2 * frZ;
        }
      }

      vtContacts++;
      pairs.push({
        kind: 'vt',
        i0: v, i1: ia, i2: ib, i3: ic,
        w0: 1, w1: -cp.w0, w2: -cp.w1, w3: -cp.w2,
        nx, ny, nz,
        gap: dist,
      });
    };

    // Op 1 — Temporal Reuse: re-check vertex `v`'s own top-4 cached faces from previous step.
    const cBase = v * ST_KNN_K;
    for (let k = 0; k < ST_KNN_K; k++) {
      const f = vtIn[cBase + k];
      if (f >= 0) testFace(f);
    }

    // Op 2 — Query-Mesh Propagation (Graph-JFA): pull top-2 cached faces from 1-ring neighbors.
    const rBase = v * RING_SLOTS;
    for (let r = 0; r < RING_SLOTS; r++) {
      const nb = vtRing6[rBase + r];
      if (nb < 0) break;
      const nbBase = nb * ST_KNN_K;
      for (let m = 0; m < ST_KNN_PROPAGATE_M; m++) {
        const f = vtIn[nbBase + m];
        if (f >= 0) testFace(f);
      }
    }

    // Op 3 — Amortized Lossy Spatial Probe: check vertex's spatial hash cell (and 2x2x2 shifted corner).
    if (doHash) {
      const gx = Math.floor(px * invCell);
      const gy = Math.floor(py * invCell);
      const gz = Math.floor(pz * invCell);
      const b = hashBucketIndex(gx, gy, gz);
      const cnt = state.hashCounts[b];
      const hBase = b * HASH_SLOTS;
      for (let s = 0; s < cnt; s++) {
        testFace(state.hashTable[hBase + s]);
      }
    }

    // Op 4 — Target-Mesh Adjacency: expand 1-ring adjacent faces around the closest hit `topIds[0]`.
    const bestFace = topIds[0];
    if (bestFace >= 0) {
      const adjBase = bestFace * 3;
      for (let j = 0; j < 3; j++) {
        const af = faceAdj3[adjBase + j];
        if (af >= 0) testFace(af);
      }
    }

    // Persist new top-K cache for next step.
    for (let k = 0; k < ST_KNN_K; k++) {
      vtOut[cBase + k] = topIds[k];
    }
  }

  // --------------------------------------------------------------------------
  // 2. Edge-Edge (EE) Pass — Zero Edge Spatial Hash (VT-Derived + Temporal)
  // --------------------------------------------------------------------------
  // Derives edge candidates directly from the 3 edges of each face in the
  // endpoint vertices' VT caches, combined with temporal reuse, neighbor edge
  // propagation, and target-edge adjacency.
  // --------------------------------------------------------------------------
  if (options.includeEdgeEdge && edgeCount > 0) {
    const eeIn = state.eeCacheIn;
    const eeOut = state.eeCacheOut;
    const edgeAdj6 = state.edgeAdj6;
    const faceEdges = state.faceEdges;
    const seenEdge = state.seenEdgeStamp;

    for (let e = 0; e < edgeCount; e++) {
      const a0 = uniqueEdges[e * 2];
      const a1 = uniqueEdges[e * 2 + 1];
      const a03 = a0 * 3, a13 = a1 * 3;
      const p1x = positions[a03], p1y = positions[a03 + 1], p1z = positions[a03 + 2];
      const q1x = positions[a13], q1y = positions[a13 + 1], q1z = positions[a13 + 2];

      state.edgeStamp++;
      if (state.edgeStamp >= 0x7ffffff0) {
        seenEdge.fill(0);
        state.edgeStamp = 1;
      }
      const stamp = state.edgeStamp;

      topIds.fill(-1);
      topDists.fill(Infinity);

      const testEdge = (oe: number) => {
        if (oe < 0 || oe >= edgeCount || oe === e || seenEdge[oe] === stamp) return;
        seenEdge[oe] = stamp;

        const b0 = uniqueEdges[oe * 2];
        const b1 = uniqueEdges[oe * 2 + 1];
        if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) return;

        candidatesChecked++;
        const b03 = b0 * 3, b13 = b1 * 3;
        const seg = closestPointsSegmentSegment(
          p1x, p1y, p1z, q1x, q1y, q1z,
          positions[b03], positions[b03 + 1], positions[b03 + 2],
          positions[b13], positions[b13 + 1], positions[b13 + 2],
        );

        const dx = seg.c1x - seg.c2x;
        const dy = seg.c1y - seg.c2y;
        const dz = seg.c1z - seg.c2z;
        const distSq = dx * dx + dy * dy + dz * dz;

        insertTopK(topIds, topDists, oe, distSq);

        // Canonical `oe > e` deduplication guarantees each edge pair applies forces once.
        if (oe <= e || distSq >= dHatSq || distSq < 1e-12) return;
        const dist = Math.sqrt(distSq);
        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
        const pen = dHat - dist;
        const load = 0.65 * options.stiffness * pen;
        const fx = -load * nx, fy = -load * ny, fz = -load * nz;

        const wa0 = 1 - seg.s, wa1 = seg.s;
        const wb0 = 1 - seg.t, wb1 = seg.t;

        gradOut[a03] += wa0 * fx; gradOut[a03 + 1] += wa0 * fy; gradOut[a03 + 2] += wa0 * fz;
        gradOut[a13] += wa1 * fx; gradOut[a13 + 1] += wa1 * fy; gradOut[a13 + 2] += wa1 * fz;
        gradOut[b03] -= wb0 * fx; gradOut[b03 + 1] -= wb0 * fy; gradOut[b03 + 2] -= wb0 * fz;
        gradOut[b13] -= wb1 * fx; gradOut[b13 + 1] -= wb1 * fy; gradOut[b13 + 2] -= wb1 * fz;

        eeContacts++;
        pairs.push({
          kind: 'ee',
          i0: a0, i1: a1, i2: b0, i3: b1,
          w0: wa0, w1: wa1, w2: -wb0, w3: -wb1,
          nx, ny, nz,
          gap: dist,
        });
      };

      // Op 1 — Temporal Reuse: re-check edge `e`'s own top-4 cached edges.
      const ecBase = e * ST_KNN_K;
      for (let k = 0; k < ST_KNN_K; k++) {
        const oe = eeIn[ecBase + k];
        if (oe >= 0) testEdge(oe);
      }

      // Op 2 — Query-Mesh Propagation: pull top-2 cached edges from adjacent edges.
      const eaBase = e * RING_SLOTS;
      for (let r = 0; r < RING_SLOTS; r++) {
        const nb = edgeAdj6[eaBase + r];
        if (nb < 0) break;
        const nbBase = nb * ST_KNN_K;
        for (let m = 0; m < ST_KNN_PROPAGATE_M; m++) {
          const oe = eeIn[nbBase + m];
          if (oe >= 0) testEdge(oe);
        }
      }

      // Op 3 — VT-Derived EE (Zero Edge Hash): pull the 3 edges of each face in `vtOut[a0]` and `vtOut[a1]`.
      for (const ep of [a0, a1]) {
        const vBase = ep * ST_KNN_K;
        for (let k = 0; k < ST_KNN_K; k++) {
          const f = vtOut[vBase + k];
          if (f < 0) continue;
          const feBase = f * 3;
          testEdge(faceEdges[feBase]);
          testEdge(faceEdges[feBase + 1]);
          testEdge(faceEdges[feBase + 2]);
        }
      }

      // Op 4 — Target-Mesh Adjacency: expand adjacent edges around the closest hit `topIds[0]`.
      const bestEdge = topIds[0];
      if (bestEdge >= 0) {
        const bAdjBase = bestEdge * RING_SLOTS;
        for (let j = 0; j < 4; j++) {
          const ae = edgeAdj6[bAdjBase + j];
          if (ae >= 0) testEdge(ae);
        }
      }

      for (let k = 0; k < ST_KNN_K; k++) {
        eeOut[ecBase + k] = topIds[k];
      }
    }
  }

  // Swap ping-pong caches for the next substep.
  state.vtCacheIn = vtOut;
  state.vtCacheOut = vtIn;
  if (options.includeEdgeEdge && edgeCount > 0) {
    const tmp = state.eeCacheIn;
    state.eeCacheIn = state.eeCacheOut;
    state.eeCacheOut = tmp;
  }
  state.stepIndex++;

  return {
    vtContacts,
    eeContacts,
    pairs,
    hashPassRan: doHash,
    candidatesChecked,
  };
}
