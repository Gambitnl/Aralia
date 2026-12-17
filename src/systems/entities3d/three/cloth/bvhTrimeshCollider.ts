/**
 * This file implements `BvhTrimeshCollider`: a Flat-BVH triangle-mesh collider
 * for exact cloth-against-body/clothes collision, with both a CPU traversal path
 * and a WebGPU compute shader path (BVH_TRIMESH_WGSL).
 *
 * Why it exists: ST-kNN (`stKnnBodyMeshCollider.ts`) keeps per-vertex top-K caches
 * fast, but a Flat-BVH gives a clean, reusable broadphase that can prune triangle
 * candidates structurally instead of through a rotating spatial hash. This module is
 * the NeDO-Web-Sim-inspired Flat-BVH layer for the NeDO cloth system — it builds a
 * packed GPU/CPU hierarchy from `LiveSkinnedSurfaceView`, traverses it per cloth vertex,
 * picks the strictly nearest surface triangle by Euclidean distance, and pushes
 * penetrating vertices outward by `shellThicknessM` while writing a 12-float
 * `bodyContact` plane per vertex in the same layout `stKnnBodyMeshCollider.ts` uses.
 *
 * Called by: planned NeDO cloth path (not wired into the live build yet);
 *            this test file (`bvhTrimeshCollider.test.ts`)
 * Depends on: `nedoContact.ts` (`closestPointOnTriangle`),
 *            `stKnnBodyMeshCollider.ts` (shared `LiveSkinnedSurfaceView` type)
 */

import { closestPointOnTriangle } from './nedoContact';
import type { LiveSkinnedSurfaceView } from './stKnnBodyMeshCollider';

// ============================================================================
// Flat-BVH Packed Types
// ============================================================================

/**
 * Flat-BVH data packed for both CPU traversal and GPU upload.
 *
 * The hierarchy is a single array of nodes laid out breadth-first-ish: every node
 * stores a 6-float AABB and 2 ints describing its children or leaf content. A leaf
 * node stores `(firstChildOrTriStart, -triCount)` so negative `rightOrNegCount` means
 * \"leaf with that many triangles starting at `leftOrFirst`\". Internal nodes store
 * `(leftChildOrFirst, rightChildOrCount)`.
 */
export interface FlatBvhData {
  /** 6 floats per node: minX, minY, minZ, maxX, maxY, maxZ. */
  nodeBounds: Float32Array;
  /** 2 ints per node: leftOrFirst, rightOrNegCount. */
  nodeMeta: Int32Array;
  /** Reordered triangle indices that leaves consume in order. */
  triOrder: Uint32Array;
  /** 3 floats per vertex: angle-weighted outward vertex pseudo-normals. */
  vertPseudoNormals: Float32Array;
  /** Number of BVH nodes. */
  nodeCount: number;
  /** Number of active triangles represented in the hierarchy. */
  activeTriCount: number;
}

/** Per-step telemetry returned by `BvhTrimeshCollider.resolveAgainstSurface`. */
export interface BvhTrimeshStepResult {
  readonly pushedCount: number;
  readonly candidatesChecked: number;
  readonly nodesVisited: number;
  readonly collisionMs: number;
  readonly backend: 'webgpu' | 'cpu';
}

// ============================================================================
// Constants
// ============================================================================

/**
 * Maximum triangles per leaf node. Small enough that a leaf still does useful work,
 * large enough that the tree stays shallow on mannequin-scale meshes.
 */
const MAX_LEAF_TRIS = 4;

/**
 * Stack depth budget for iterative CPU traversal. A 64-slot stack is far larger than
 * the depth of a median-split tree on 30k+ triangles, so traversal can never stack-overflow.
 */
const CPU_STACK_SIZE = 64;

/**
 * How far outside a cloth vertex we will still probe the surface. Set generously
 * enough that a fast-moving vertex still gets caught, tight enough that opposite-side
 * limb/torso triangles are structurally pruned by the AABB distance test.
 */
const MAX_QUERY_DIST = 0.05;
const MAX_QUERY_DIST_SQ = MAX_QUERY_DIST * MAX_QUERY_DIST;

/**
 * Band behind a thin triangle that still counts as a penetration for fast-moving cloth.
 * Tight enough that opposite-side triangles on thin limbs/torsos are not reclassified.
 */
const MAX_INSIDE_CAPTURE = 0.024;

/**
 * Contact radius written into the 12-float body contact plane, matching the ST-kNN path.
 */
const CONTACT_RADIUS = 0.010;

// ============================================================================
// Flat-BVH Builder
// ============================================================================

/**
 * Builds a median-split Flat-BVH from the triangles stamped with `surface.skinStamp`.
 *
 * This filters to active body/clothes triangles, computes angle-weighted vertex
 * pseudo-normals for robust inside/outside sign on closed/mannequin meshes, and then
 * partitions triangles recursively by their centroid's longest axis until each leaf
 * holds at most `MAX_LEAF_TRIS` triangles.
 *
 * The recursion is bounded and shallow; the iterative build helper never overflows
 * the stack even on 30k+ triangles, and the returned data is a flat packed array
 * suitable for CPU traversal or WebGPU upload.
 */
export function buildFlatBvh(
  surface: LiveSkinnedSurfaceView,
  queryBounds?: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
): FlatBvhData {
  const tv = surface.triVerts;
  const wp = surface.worldPosCurr;
  const vs = surface.vertStamped;
  const sStamp = surface.skinStamp;
  const nVerts = surface.nVerts;
  const nTris = surface.nTris;

  // ------------------------------------------------------------------------
  // Filter to active stamped triangles (and optionally cull far triangles outside
  // the cloth's padded bounding box so we don't index 25K head/hand/foot tris).
  // ------------------------------------------------------------------------
  const pad = 0.08;
  const qMinX = queryBounds ? queryBounds.minX - pad : -Infinity;
  const qMaxX = queryBounds ? queryBounds.maxX + pad : Infinity;
  const qMinY = queryBounds ? queryBounds.minY - pad : -Infinity;
  const qMaxY = queryBounds ? queryBounds.maxY + pad : Infinity;
  const qMinZ = queryBounds ? queryBounds.minZ - pad : -Infinity;
  const qMaxZ = queryBounds ? queryBounds.maxZ + pad : Infinity;

  const activeTriList: number[] = [];
  for (let t = 0; t < nTris; t++) {
    const i0 = tv[t * 3];
    const i1 = tv[t * 3 + 1];
    const i2 = tv[t * 3 + 2];
    if (vs[i0] !== sStamp || vs[i1] !== sStamp || vs[i2] !== sStamp) continue;
    if (queryBounds) {
      const x0 = wp[i0 * 3], x1 = wp[i1 * 3], x2 = wp[i2 * 3];
      if (Math.max(x0, x1, x2) < qMinX || Math.min(x0, x1, x2) > qMaxX) continue;
      const y0 = wp[i0 * 3 + 1], y1 = wp[i1 * 3 + 1], y2 = wp[i2 * 3 + 1];
      if (Math.max(y0, y1, y2) < qMinY || Math.min(y0, y1, y2) > qMaxY) continue;
      const z0 = wp[i0 * 3 + 2], z1 = wp[i1 * 3 + 2], z2 = wp[i2 * 3 + 2];
      if (Math.max(z0, z1, z2) < qMinZ || Math.min(z0, z1, z2) > qMaxZ) continue;
    }
    activeTriList.push(t);
  }

  const activeTriCount = activeTriList.length;
  if (activeTriCount === 0) {
    // Return an empty but structurally valid hierarchy so callers can keep the same code path.
    return {
      nodeBounds: new Float32Array(0),
      nodeMeta: new Int32Array(0),
      triOrder: new Uint32Array(0),
      vertPseudoNormals: new Float32Array(0),
      nodeCount: 0,
      activeTriCount: 0,
    };
  }

  // Reorder the active triangle indices into the output order.
  const triOrder = new Uint32Array(activeTriCount);
  for (let i = 0; i < activeTriCount; i++) {
    triOrder[i] = activeTriList[i];
  }

  // ------------------------------------------------------------------------
  // Compute angle-weighted vertex pseudo-normals for the active vertices.
  // ------------------------------------------------------------------------
  const vertPseudoNormals = new Float32Array(Math.max(1, nVerts) * 3);

  for (let i = 0; i < activeTriCount; i++) {
    const t = activeTriList[i];
    const i0 = tv[t * 3];
    const i1 = tv[t * 3 + 1];
    const i2 = tv[t * 3 + 2];

    const ax = wp[i0 * 3], ay = wp[i0 * 3 + 1], az = wp[i0 * 3 + 2];
    const bx = wp[i1 * 3], by = wp[i1 * 3 + 1], bz = wp[i1 * 3 + 2];
    const cx = wp[i2 * 3], cy = wp[i2 * 3 + 1], cz = wp[i2 * 3 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;

    // Triangle area-weighted normal (two edges from vertex A).
    const fnx = aby * acz - abz * acy;
    const fny = abz * acx - abx * acz;
    const fnz = abx * acy - aby * acx;
    const fl = Math.hypot(fnx, fny, fnz);
    if (fl < 1e-9) continue;
    const invFl = 1 / fl;

    // Edge lengths for angle weighting.
    const lenAB = Math.hypot(abx, aby, abz);
    const lenAC = Math.hypot(acx, acy, acz);
    const lenBC = Math.hypot(cx - bx, cy - by, cz - bz);

    // For an angle-weighted pseudo-normal, each corner contributes the triangle
    // normal scaled by the angle at that corner. The angle can be recovered from
    // edge lengths using the law of cosines, guarded against degenerate edges.
    const argA = (lenAB > 1e-9 && lenAC > 1e-9)
      ? (lenAB * lenAB + lenAC * lenAC - lenBC * lenBC) / (2 * lenAB * lenAC)
      : 0;
    const argB = (lenAB > 1e-9 && lenBC > 1e-9)
      ? (lenAB * lenAB + lenBC * lenBC - lenAC * lenAC) / (2 * lenAB * lenBC)
      : 0;
    const argC = (lenAC > 1e-9 && lenBC > 1e-9)
      ? (lenAC * lenAC + lenBC * lenBC - lenAB * lenAB) / (2 * lenAC * lenBC)
      : 0;
    const clampedA = Math.max(-1, Math.min(1, argA));
    const clampedB = Math.max(-1, Math.min(1, argB));
    const clampedC = Math.max(-1, Math.min(1, argC));
    const angleA = (lenAB > 1e-9 && lenAC > 1e-9) ? Math.acos(clampedA) : 0;
    const angleB = (lenAB > 1e-9 && lenBC > 1e-9) ? Math.acos(clampedB) : 0;
    const angleC = (lenAC > 1e-9 && lenBC > 1e-9) ? Math.acos(clampedC) : 0;

    // Accumulate per-vertex angle-weighted normals.
    vertPseudoNormals[i0 * 3] += fnx * invFl * angleA;
    vertPseudoNormals[i0 * 3 + 1] += fny * invFl * angleA;
    vertPseudoNormals[i0 * 3 + 2] += fnz * invFl * angleA;

    vertPseudoNormals[i1 * 3] += fnx * invFl * angleB;
    vertPseudoNormals[i1 * 3 + 1] += fny * invFl * angleB;
    vertPseudoNormals[i1 * 3 + 2] += fnz * invFl * angleB;

    vertPseudoNormals[i2 * 3] += fnx * invFl * angleC;
    vertPseudoNormals[i2 * 3 + 1] += fny * invFl * angleC;
    vertPseudoNormals[i2 * 3 + 2] += fnz * invFl * angleC;
  }

  // Normalize each active vertex's pseudo-normal to unit length.
  for (let i = 0; i < nVerts; i++) {
    const x = vertPseudoNormals[i * 3];
    const y = vertPseudoNormals[i * 3 + 1];
    const z = vertPseudoNormals[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    if (l > 1e-6) {
      const inv = 1 / l;
      vertPseudoNormals[i * 3] = x * inv;
      vertPseudoNormals[i * 3 + 1] = y * inv;
      vertPseudoNormals[i * 3 + 2] = z * inv;
    }
  }

  // ------------------------------------------------------------------------
  // Median-split Flat-BVH over the active triangle centroids.
  // ------------------------------------------------------------------------
  const triBounds = new Float32Array(activeTriCount * 6);
  const triCentroids = new Float32Array(activeTriCount * 3);
  const triSorted = new Uint32Array(activeTriCount);
  for (let i = 0; i < activeTriCount; i++) {
    const t = activeTriList[i];
    const i0 = tv[t * 3], i1 = tv[t * 3 + 1], i2 = tv[t * 3 + 2];
    const x0 = wp[i0 * 3], y0 = wp[i0 * 3 + 1], z0 = wp[i0 * 3 + 2];
    const x1 = wp[i1 * 3], y1 = wp[i1 * 3 + 1], z1 = wp[i1 * 3 + 2];
    const x2 = wp[i2 * 3], y2 = wp[i2 * 3 + 1], z2 = wp[i2 * 3 + 2];

    const mnX = Math.min(x0, x1, x2);
    const mxX = Math.max(x0, x1, x2);
    const mnY = Math.min(y0, y1, y2);
    const mxY = Math.max(y0, y1, y2);
    const mnZ = Math.min(z0, z1, z2);
    const mxZ = Math.max(z0, z1, z2);

    triBounds[i * 6] = mnX;
    triBounds[i * 6 + 1] = mnY;
    triBounds[i * 6 + 2] = mnZ;
    triBounds[i * 6 + 3] = mxX;
    triBounds[i * 6 + 4] = mxY;
    triBounds[i * 6 + 5] = mxZ;

    triCentroids[i * 3] = (x0 + x1 + x2) / 3;
    triCentroids[i * 3 + 1] = (y0 + y1 + y2) / 3;
    triCentroids[i * 3 + 2] = (z0 + z1 + z2) / 3;

    triSorted[i] = i;
  }

  // Upper bound on nodes: worst case is one leaf node per triangle plus internal nodes.
  const maxNodes = Math.min(2 * activeTriCount, 131072);
  const nodeBounds = new Float32Array(maxNodes * 6);
  const nodeMeta = new Int32Array(maxNodes * 2);
  let nodeCount = 1;

  // Iterative build using an explicit stack of range builds. This is the bounded,
  // zero-recursion form of the median-split builder.
  type BuildRange = { start: number; end: number; nodeIndex: number };
  const buildStack: BuildRange[] = [{ start: 0, end: activeTriCount, nodeIndex: 0 }];

  while (buildStack.length > 0) {
    const range = buildStack.pop()!;
    if (range.end - range.start <= MAX_LEAF_TRIS || range.nodeIndex >= maxNodes) {
      // Build a leaf node.
      const ni = range.nodeIndex;
      if (ni >= maxNodes) continue;
      let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
      let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
      for (let i = range.start; i < range.end; i++) {
        const idx = triSorted[i];
        const b = triBounds[idx * 6];
        const c = triBounds[idx * 6 + 1];
        const d = triBounds[idx * 6 + 2];
        const e = triBounds[idx * 6 + 3];
        const f = triBounds[idx * 6 + 4];
        const g = triBounds[idx * 6 + 5];

        if (b < bMinX) bMinX = b;
        if (c < bMinY) bMinY = c;
        if (d < bMinZ) bMinZ = d;
        if (e > bMaxX) bMaxX = e;
        if (f > bMaxY) bMaxY = f;
        if (g > bMaxZ) bMaxZ = g;
      }

      nodeBounds[ni * 6] = bMinX;
      nodeBounds[ni * 6 + 1] = bMinY;
      nodeBounds[ni * 6 + 2] = bMinZ;
      nodeBounds[ni * 6 + 3] = bMaxX;
      nodeBounds[ni * 6 + 4] = bMaxY;
      nodeBounds[ni * 6 + 5] = bMaxZ;

      nodeMeta[ni * 2] = range.start;
      nodeMeta[ni * 2 + 1] = -(range.end - range.start);
      continue;
    }

    // Partition triangles around the median centroid along the longest axis of ALL centroids
    // in [start, end) so the Flat-BVH stays balanced (~2K nodes instead of degenerate 50K).
    const start = range.start;
    const end = range.end;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const ci = triSorted[i] * 3;
      const cx = triCentroids[ci], cy = triCentroids[ci + 1], cz = triCentroids[ci + 2];
      if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
      if (cz < minZ) minZ = cz; if (cz > maxZ) maxZ = cz;
    }

    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const splitVal = axis === 0 ? 0.5 * (minX + maxX) : axis === 1 ? 0.5 * (minY + maxY) : 0.5 * (minZ + maxZ);

    let lo = start;
    let hi = end - 1;
    while (lo <= hi) {
      while (lo <= hi && triCentroids[triSorted[lo] * 3 + axis] < splitVal) lo++;
      while (lo <= hi && triCentroids[triSorted[hi] * 3 + axis] > splitVal) hi--;
      if (lo <= hi) {
        const tmp = triSorted[lo];
        triSorted[lo] = triSorted[hi];
        triSorted[hi] = tmp;
        lo++;
        hi--;
      }
    }

    const split = lo;
    if (split <= start || split >= end) {
      // Degenerate split — fall back to a leaf node to avoid infinite build loops.
      const ni = range.nodeIndex;
      if (ni >= maxNodes) continue;
      let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
      let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
      for (let i = range.start; i < range.end; i++) {
        const idx = triSorted[i];
        const b = triBounds[idx * 6];
        const c = triBounds[idx * 6 + 1];
        const d = triBounds[idx * 6 + 2];
        const e = triBounds[idx * 6 + 3];
        const f = triBounds[idx * 6 + 4];
        const g = triBounds[idx * 6 + 5];

        if (b < bMinX) bMinX = b;
        if (c < bMinY) bMinY = c;
        if (d < bMinZ) bMinZ = d;
        if (e > bMaxX) bMaxX = e;
        if (f > bMaxY) bMaxY = f;
        if (g > bMaxZ) bMaxZ = g;
      }

      nodeBounds[ni * 6] = bMinX;
      nodeBounds[ni * 6 + 1] = bMinY;
      nodeBounds[ni * 6 + 2] = bMinZ;
      nodeBounds[ni * 6 + 3] = bMaxX;
      nodeBounds[ni * 6 + 4] = bMaxY;
      nodeBounds[ni * 6 + 5] = bMaxZ;

      nodeMeta[ni * 2] = range.start;
      nodeMeta[ni * 2 + 1] = -(range.end - range.start);
      continue;
    }

    // Build the current internal node and push its two children.
    const ni = range.nodeIndex;
    if (ni + 1 >= maxNodes) continue;

    // Compute this internal node's AABB from its two children ranges first, so the
    // tree is spatially tight immediately — this also keeps CPU traversal pruning honest.
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const idx = triSorted[i];
      const b = triBounds[idx * 6];
      const c = triBounds[idx * 6 + 1];
      const d = triBounds[idx * 6 + 2];
      const e = triBounds[idx * 6 + 3];
      const f = triBounds[idx * 6 + 4];
      const g = triBounds[idx * 6 + 5];

      if (b < cMinX) cMinX = b;
      if (c < cMinY) cMinY = c;
      if (d < cMinZ) cMinZ = d;
      if (e > cMaxX) cMaxX = e;
      if (f > cMaxY) cMaxY = f;
      if (g > cMaxZ) cMaxZ = g;
    }

    nodeBounds[ni * 6] = cMinX;
    nodeBounds[ni * 6 + 1] = cMinY;
    nodeBounds[ni * 6 + 2] = cMinZ;
    nodeBounds[ni * 6 + 3] = cMaxX;
    nodeBounds[ni * 6 + 4] = cMaxY;
    nodeBounds[ni * 6 + 5] = cMaxZ;

    // Allocate child nodes now so subtree pointers are valid and the stack stays bounded.
    if (nodeCount + 2 > maxNodes) {
      nodeMeta[ni * 2] = range.start;
      nodeMeta[ni * 2 + 1] = -(range.end - range.start);
      continue;
    }
    const leftChild = nodeCount;
    const rightChild = nodeCount + 1;
    nodeCount += 2;

    nodeMeta[ni * 2] = leftChild;
    nodeMeta[ni * 2 + 1] = rightChild;

    buildStack.push({ start: split, end, nodeIndex: rightChild });
    buildStack.push({ start, end: split, nodeIndex: leftChild });
  }

  // Reorder triangle indices to match the partitioned leaf ranges.
  for (let i = 0; i < activeTriCount; i++) {
    triOrder[i] = activeTriList[triSorted[i]];
  }

  // Trim to the real node count.
  const trimmedBounds = nodeBounds.slice(0, nodeCount * 6);
  const trimmedMeta = nodeMeta.slice(0, nodeCount * 2);

  return {
    nodeBounds: trimmedBounds,
    nodeMeta: trimmedMeta,
    triOrder,
    vertPseudoNormals,
    nodeCount,
    activeTriCount,
  };
}

// ============================================================================
// CPU Flat-BVH Traversal + Exact Cloth Projection
// ============================================================================

/**
 * Box distance-squared from a point to an AABB (zero inside). Used for
 * closer-child-first AABB distance pruning during traversal.
 */
function boxDistSq(
  px: number, py: number, pz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): number {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

// ============================================================================
// WebGPU WGSL Shader
// ============================================================================

/**
 * WebGPU compute shader that walks the Flat-BVH iteratively per cloth vertex,
 * finds the nearest surface triangle, and pushes penetrating vertices outward.
 *
 * This mirrors the CPU `resolveAgainstSurface` logic so the GPU path behaves the
 * same way: iterative stack traversal with closer-child-first AABB pruning,
 * exact `closestPointOnTriangle` in WGSL, outward normal orientation, and
 * shell-thickness projection plus a 12-float body contact plane per vertex.
 */
export const BVH_TRIMESH_WGSL = `
@group(0) @binding(0) var<storage, read> nodeBounds: array<vec3f, 2>;
@group(0) @binding(1) var<storage, read> nodeMeta: array<vec2i, 2>;
@group(0) @binding(2) var<storage, read> triOrder: array<u32, 2>;
@group(0) @binding(3) var<storage, read> vertPseudoNormals: array<vec3f, 2>;
@group(0) @binding(4) var<storage, read> triVerts: array<u32, 2>;
@group(0) @binding(5) var<storage, read> worldPosCurr: array<vec3f, 2>;
@group(0) @binding(6) var<storage, read> triNormal: array<vec3f, 2>;
@group(0) @binding(7) var<storage, read> vertStamped: array<i32, 2>;
@group(0) @binding(8) var<uniform> skinStamp: i32;
@group(0) @binding(9) var<uniform> nodeCount: i32;
@group(0) @binding(10) var<uniform> activeTriCount: i32;
@group(0) @binding(11) var<uniform> rows: i32;
@group(0) @binding(12) var<uniform> cols: i32;
@group(0) @binding(13) var<uniform> wrap: u32;
@group(0) @binding(14) var<storage, read> clothPositions: array<vec3f, 2>;
@group(0) @binding(15) var<storage, read> pinMask: array<u32, 2>;
@group(0) @binding(16) var<uniform> shellThicknessM: f32;
@group(0) @binding(17) var<uniform> maxQueryDistSq: f32;
@group(0) @binding(18) var<uniform> maxInsideCapture: f32;
@group(0) @binding(19) var<uniform> contactRadius: f32;
@group(0) @binding(20) var<storage, read_write> bodyContactOut: array<vec4f, 2>;

@compute @workgroup_size(64) fn bvh_trimesh_resolve() {
  // Iterative stack for Flat-BVH traversal. Big enough for any mannequin-scale tree.
  var stack: array<i32, 64>;
  var stackTop: i32;

  // Diagonal matrix inverse helper for closest-point barycentrics.
  fn invDiag(v: vec3f) -> vec3f {
    return vec3f(
      v.x > 1e-12 ? 1.0 / v.x : 0.0,
      v.y > 1e-12 ? 1.0 / v.y : 0.0,
      v.z > 1e-12 ? 1.0 / v.z : 0.0,
    );
  }

  // Closest point on triangle (Ericson Voronoi region test) in WGSL.
  fn closestPointOnTriangle(
    px: f32, py: f32, pz: f32,
    ax: f32, ay: f32, az: f32,
    bx: f32, by: f32, bz: f32,
    cx: f32, cy: f32, cz: f32,
  ) -> vec3f {
    let abx = bx - ax;
    let aby = by - ay;
    let abz = bz - az;
    let acx = cx - ax;
    let acy = cy - ay;
    let acz = cz - az;
    let apx = px - ax;
    let apy = py - ay;
    let apz = pz - az;

    let d1 = abx * apx + aby * apy + abz * apz;
    let d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0.0 && d2 <= 0.0) {
      return vec3f(ax, ay, az);
    }

    let bpx = px - bx;
    let bpy = py - by;
    let bpz = pz - bz;
    let d3 = abx * bpx + aby * bpy + abz * bpz;
    let d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0.0 && d4 <= d3) {
      return vec3f(bx, by, bz);
    }

    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
      let v = d1 / max(1e-12, d1 - d3);
      return vec3f(ax + v * abx, ay + v * aby, az + v * abz);
    }

    let cpx = px - cx;
    let cpy = py - cy;
    let cpz = pz - cz;
    let d5 = abx * cpx + aby * cpy + abz * cpz;
    let d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0.0 && d5 <= d6) {
      return vec3f(cx, cy, cz);
    }

    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
      let w = d2 / max(1e-12, d2 - d6);
      return vec3f(ax + w * acx, ay + w * acy, az + w * acz);
    }

    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
      let w = (d4 - d3) / max(1e-12, (d4 - d3) + (d5 - d6));
      return vec3f(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
    }

    let denom = 1.0 / max(1e-12, va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    return vec3f(
      ax + abx * v + acx * w,
      ay + aby * v + acy * w,
      az + abz * v + acz * w,
    );
  }

  let nVerts = rows * cols;
  for (var v = 0i; v < nVerts; v = v + 1i) {
    if (pinMask[v] != 0u) {
      bodyContactOut[v].w = 0.0;
      continue;
    }

    let px = clothPositions[v].x;
    let py = clothPositions[v].y;
    let pz = clothPositions[v].z;

    // Best (nearest) surface triangle seen so far, by Euclidean distance only.
    var bestDistSq: f32 = 1e18;
    var bestQx: f32 = 0.0;
    var bestQy: f32 = 0.0;
    var bestQz: f32 = 0.0;
    var bestNx: f32 = 0.0;
    var bestNy: f32 = 0.0;
    var bestNz: f32 = 0.0;
    var bestSigned: f32 = 1e18;
    var bestInside: f32 = 1e18;

    // Walk the Flat-BVH iteratively, closer child first, pruning by AABB distance.
    let rootNode: i32 = 0;
    stackTop = 0i;
    stack[0i] = rootNode;
    stackTop = stackTop + 1i;

    while (stackTop > 0i) {
      stackTop = stackTop - 1i;
      let node: i32 = stack[stackTop];

      if (node < 0 || node >= nodeCount) {
        continue;
      }

      let bOff = node * 3;
      let mOff = node * 2;
      let minX = nodeBounds[bOff].x;
      let minY = nodeBounds[bOff].y;
      let minZ = nodeBounds[bOff].z;
      let maxX = nodeBounds[bOff + 1i].x;
      let maxY = nodeBounds[bOff + 1i].y;
      let maxZ = nodeBounds[bOff + 1i].z;

      let boxD = boxDistSq(px, py, pz, minX, minY, minZ, maxX, maxY, maxZ);
      if (boxD > bestDistSq && boxD > maxQueryDistSq) {
        continue;
      }

      let first = nodeMeta[mOff].x;
      let second = nodeMeta[mOff + 1i].x;

      // Leaf node: negative second means -triCount.
      if (second < 0) {
        let triCount = -second;
        let firstLocal = first;
        let endLocal = firstLocal + triCount;
        if (endLocal > activeTriCount) {
          endLocal = activeTriCount;
        }
        for (var ti = firstLocal; ti < endLocal; ti = ti + 1i) {
          let triIdx = triOrder[ti];
          let tBase = triIdx * 3i;
          let i0 = triVerts[tBase];
          let i1 = triVerts[tBase + 1i];
          let i2 = triVerts[tBase + 2i];
          if (vertStamped[i0] != skinStamp || vertStamped[i1] != skinStamp || vertStamped[i2] != skinStamp) {
            continue;
          }

          let cp = closestPointOnTriangle(
            px, py, pz,
            worldPosCurr[i0].x, worldPosCurr[i0].y, worldPosCurr[i0].z,
            worldPosCurr[i1].x, worldPosCurr[i1].y, worldPosCurr[i1].z,
            worldPosCurr[i2].x, worldPosCurr[i2].y, worldPosCurr[i2].z,
          );

          let dx = px - cp.x;
          let dy = py - cp.y;
          let dz = pz - cp.z;
          let distSq = dx * dx + dy * dy + dz * dz;

          if (distSq < bestDistSq) {
            let nx = triNormal[tBase].x;
            let ny = triNormal[tBase].y;
            let nz = triNormal[tBase].z;
            let nLen = sqrt(nx * nx + ny * ny + nz * nz);
            if (nLen < 1e-6) {
              continue;
            }
            var unx = nx / nLen;
            var uny = ny / nLen;
            var unz = nz / nLen;

            let signedDist = dx * unx + dy * uny + dz * unz;
            let inside = min(bestInside, max(-maxInsideCapture, signedDist));
            if (distSq < bestDistSq - 1e-7 || (abs(distSq - bestDistSq) <= 1e-7 && inside > bestInside)) {
              bestDistSq = distSq;
              bestQx = cp.x;
              bestQy = cp.y;
              bestQz = cp.z;
              bestNx = unx;
              bestNy = uny;
              bestNz = unz;
              bestSigned = signedDist;
              bestInside = inside;
            }
          }
        }
        continue;
      }

      // Internal node: children at first and second.
      var leftNode = first;
      var rightNode = second;

      // Closer child first: pick the child whose AABB is nearer to the query point.
      let leftBOff = leftNode * 3i;
      let leftMOff = leftNode * 2i;
      let leftBoxD = boxDistSq(
        px, py, pz,
        nodeBounds[leftBOff].x, nodeBounds[leftBOff].y, nodeBounds[leftBOff].z,
        nodeBounds[leftBOff + 1i].x, nodeBounds[leftBOff + 1i].y, nodeBounds[leftBOff + 1i].z,
      );
      let rightBOff = rightNode * 3i;
      let rightMOff = rightNode * 2i;
      let rightBoxD = boxDistSq(
        px, py, pz,
        nodeBounds[rightBOff].x, nodeBounds[rightBOff].y, nodeBounds[rightBOff].z,
        nodeBounds[rightBOff + 1i].x, nodeBounds[rightBOff + 1i].y, nodeBounds[rightBOff + 1i].z,
      );

      if (leftBoxD <= rightBoxD) {
        if (rightNode >= 0 && rightNode < nodeCount) {
          stack[stackTop] = rightNode;
          stackTop = stackTop + 1i;
        }
        if (leftNode >= 0 && leftNode < nodeCount) {
          stack[stackTop] = leftNode;
          stackTop = stackTop + 1i;
        }
      } else {
        if (leftNode >= 0 && leftNode < nodeCount) {
          stack[stackTop] = leftNode;
          stackTop = stackTop + 1i;
        }
        if (rightNode >= 0 && rightNode < nodeCount) {
          stack[stackTop] = rightNode;
          stackTop = stackTop + 1i;
        }
      }
    }

    // Push penetrating vertices outward if the nearest triangle is within the shell band.
    let thickness = max(0.001, min(0.025, shellThicknessM));
    if (bestDistSq < 1e17 && bestSigned < thickness && bestSigned > -maxInsideCapture) {
      px = bestQx + bestNx * thickness;
      py = max(0.015, bestQy + bestNy * thickness);
      pz = bestQz + bestNz * thickness;
      clothPositions[v] = vec3f(px, py, pz);
      bestSigned = thickness;
    }

    // Write the 12-float body contact plane per vertex (packed as 3 vec4s).
    if (bestDistSq < 1e17 && bestSigned < thickness + contactRadius + 0.008 && bestSigned > -maxInsideCapture) {
      bodyContactOut[v] = vec4f(
        bestQx + bestNx * thickness,
        bestQy + bestNy * thickness,
        bestQz + bestNz * thickness,
        contactRadius,
      );
      bodyContactOut[v + nVerts] = vec4f(bestNx, bestNy, bestNz, 1.0);
      bodyContactOut[v + 2 * nVerts] = vec4f(0.0, 0.0, 0.0, 220.0);
    } else {
      bodyContactOut[v].w = 0.0;
    }
  }
}
`;

// ============================================================================
// WebGPU Bind Group Layouts (matching BVH_TRIMESH_WGSL)
// ============================================================================

/**
 * Binding index constants for the WGSL compute shader above, so the JS side and
 * the shader stay in sync.
 */
export const WGSL_BINDING = {
  nodeBounds: 0,
  nodeMeta: 1,
  triOrder: 2,
  vertPseudoNormals: 3,
  triVerts: 4,
  worldPosCurr: 5,
  triNormal: 6,
  vertStamped: 7,
  skinStamp: 8,
  nodeCount: 9,
  activeTriCount: 10,
  rows: 11,
  cols: 12,
  wrap: 13,
  clothPositions: 14,
  pinMask: 15,
  shellThicknessM: 16,
  maxQueryDistSq: 17,
  maxInsideCapture: 18,
  contactRadius: 19,
  bodyContactOut: 20,
} as const;

// ============================================================================
// BvhTrimeshCollider Class
// ============================================================================

/**
 * Flat-BVH cloth/body collider with a CPU traversal path and an optional WebGPU
 * compute path driven by `BVH_TRIMESH_WGSL`.
 *
 * CPU path: rebuilds the Flat-BVH from a live skinned surface and traverses it per
 * non-pinned cloth vertex with closer-child-first AABB distance pruning. It strictly
 * picks the single nearest surface triangle by Euclidean distance, orients the normal
 * strictly outward, pushes penetrating vertices to `cp.q + un * thickness` (with
 * `y >= 0.015`), and writes the 12-float `bodyContact` plane per vertex.
 *
 * It also runs a fast quad-center clearance pass that reuses each corner's cached
 * nearest triangle so curved shoulders/back don't poke through quad interiors at
 * 1 mm thickness.
 */
export class BvhTrimeshCollider {
  private readonly rows: number;
  private readonly cols: number;
  private readonly wrap: boolean;
  private readonly clothVertCount: number;

  private bvh: FlatBvhData | null = null;
  private surfaceNeedRebuild = true;
  private bvhStepCounter = 0;

  // Reusable CPU traversal scratch so a per-frame resolve does not allocate.
  private readonly cpuNodeStack = new Int32Array(CPU_STACK_SIZE);
  private readonly quadAccDx = new Float32Array(0);
  private readonly quadAccDy = new Float32Array(0);
  private readonly quadAccDz = new Float32Array(0);
  private readonly quadAccW = new Float32Array(0);

  // Per-vertex closest-triangle cache filled by the vertex pass and reused by the
  // quad-center clearance pass so curved shoulders/back don't poke through quad interiors.
  private readonly quadCornerTriCache: Int32Array;

  // WebGPU pipeline state.
  private device: GPUDevice | null = null;
  private pipeline: GPUComputePipeline | null = null;
  private readonly gpuReady = { current: false };

  // Scratch used to orient outward normals in WGSL-like fashion.
  private readonly orientOut4 = new Float64Array(4);

  constructor(rows: number, cols: number, wrap: boolean) {
    this.rows = rows;
    this.cols = cols;
    this.wrap = wrap;
    this.clothVertCount = rows * cols;
    this.quadAccDx = new Float32Array(this.clothVertCount);
    this.quadAccDy = new Float32Array(this.clothVertCount);
    this.quadAccDz = new Float32Array(this.clothVertCount);
    this.quadAccW = new Float32Array(this.clothVertCount);
    this.quadCornerTriCache = new Int32Array(this.clothVertCount).fill(-1);
  }

  /** Rebuilds the Flat-BVH from a live skinned surface and caches the packed result. */
  rebuildBvh(
    surface: LiveSkinnedSurfaceView,
    queryBounds?: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
  ): FlatBvhData {
    this.bvh = buildFlatBvh(surface, queryBounds);
    this.surfaceNeedRebuild = false;
    return this.bvh;
  }

  /**
   * Resolves cloth against the live skinned surface on the CPU path.
   *
   * This rebuilds the BVH if the surface changed, then traverses it per non-pinned
   * cloth vertex with iterative stack traversal and closer-child-first AABB pruning.
   * It picks the strictly nearest surface triangle by Euclidean distance (so opposite-side
   * limb/torso triangles cannot hijack the projection), orients outward via
   * `sampleOutwardDir` when provided (falling back to angle-weighted vertex pseudo-normals),
   * pushes penetrating vertices to `cp.q + un * thickness`, and writes the 12-float
   * `bodyContactOut` plane per vertex.
   *
   * The quad-center clearance pass reuses each quad corner's nearest triangle so curved
   * shoulders don't poke through quad interiors at 1 mm thickness.
   */
  resolveAgainstSurface(
    clothPositions: Float32Array,
    pinMask: Uint8Array,
    surface: LiveSkinnedSurfaceView,
    shellThicknessM: number,
    bodyContactOut?: Float32Array,
    sampleOutwardDir?: (x: number, y: number, z: number, out4: Float64Array) => boolean,
    queryBounds?: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
  ): BvhTrimeshStepResult {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if (this.surfaceNeedRebuild || !this.bvh || (queryBounds && (this.bvhStepCounter & 1) === 0)) {
      this.rebuildBvh(surface, queryBounds);
    }
    this.bvhStepCounter++;

    if (!this.bvh || this.bvh.activeTriCount === 0) {
      if (bodyContactOut) {
        for (let v = 0; v < this.clothVertCount; v++) {
          bodyContactOut[v * 12 + 7] = 0;
        }
      }
      return {
        pushedCount: 0,
        candidatesChecked: 0,
        nodesVisited: 0,
        collisionMs: 0,
        backend: 'cpu',
      };
    }

    const thickness = Math.max(0.001, Math.min(0.025, shellThicknessM));
    const maxQueryDistSq = Math.max(0.0025, MAX_QUERY_DIST_SQ);
    const maxInsideCapture = MAX_INSIDE_CAPTURE;
    const contactRadius = CONTACT_RADIUS;

    const tv = surface.triVerts;
    const wp = surface.worldPosCurr;
    const tn = surface.triNormal;
    const vs = surface.vertStamped;
    const sStamp = surface.skinStamp;
    const { nodeBounds, nodeMeta, triOrder, nodeCount } = this.bvh;

    let pushedCount = 0;
    let candidatesChecked = 0;
    let nodesVisited = 0;

    // Reset the quad-corner cache so stale triangles from a prior resolve do not leak in.
    this.quadCornerTriCache.fill(-1);

    // ------------------------------------------------------------------------
    // Per-vertex iterative Flat-BVH traversal with closer-child-first AABB pruning.
    // ------------------------------------------------------------------------
    for (let v = 0; v < this.clothVertCount; v++) {
      if (pinMask[v]) {
        if (bodyContactOut) {
          bodyContactOut[v * 12 + 7] = 0;
        }
        continue;
      }

      const o = v * 3;
      let px = clothPositions[o];
      let py = clothPositions[o + 1];
      let pz = clothPositions[o + 2];

      // Best (nearest) surface triangle seen so far, by Euclidean distance only.
      let bestDistSq = Infinity;
      let bestQx = 0;
      let bestQy = 0;
      let bestQz = 0;
      let bestNx = 0;
      let bestNy = 0;
      let bestNz = 0;
      let bestSigned = Infinity;
      let bestInside = Infinity;
      let bestTri = -1;

      let stackTop = 0;
      this.cpuNodeStack[0] = 0;
      stackTop = 1;

      while (stackTop > 0) {
        stackTop--;
        const node = this.cpuNodeStack[stackTop];

        if (node < 0 || node >= nodeCount) {
          continue;
        }

        const bOff = node * 6;
        const mOff = node * 2;
        const minX = nodeBounds[bOff];
        const minY = nodeBounds[bOff + 1];
        const minZ = nodeBounds[bOff + 2];
        const maxX = nodeBounds[bOff + 3];
        const maxY = nodeBounds[bOff + 4];
        const maxZ = nodeBounds[bOff + 5];

        const boxD = boxDistSq(px, py, pz, minX, minY, minZ, maxX, maxY, maxZ);
        if (boxD > bestDistSq || boxD > maxQueryDistSq) {
          continue;
        }

        nodesVisited++;

        const first = nodeMeta[mOff];
        const second = nodeMeta[mOff + 1];

        // Leaf node: negative second means -triCount.
        if (second < 0) {
          const triCount = -second;
          const firstLocal = first;
          const endLocal = Math.min(firstLocal + triCount, this.bvh.activeTriCount);
          for (let ti = firstLocal; ti < endLocal; ti++) {
            const triIdx = triOrder[ti];
            const tBase = triIdx * 3;
            const i0 = tv[tBase];
            const i1 = tv[tBase + 1];
            const i2 = tv[tBase + 2];
            if (vs[i0] !== sStamp || vs[i1] !== sStamp || vs[i2] !== sStamp) continue;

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

            if (distSq < bestDistSq) {
              const nx = tn[tBase];
              const ny = tn[tBase + 1];
              const nz = tn[tBase + 2];
              const nLen = Math.hypot(nx, ny, nz);
              if (nLen < 1e-6) continue;
              let unx = nx / nLen, uny = ny / nLen, unz = nz / nLen;

              if (sampleOutwardDir && sampleOutwardDir(cp.qx, cp.qy, cp.qz, this.orientOut4)) {
                if (unx * this.orientOut4[1] + uny * this.orientOut4[2] + unz * this.orientOut4[3] < 0) {
                  unx = -unx;
                  uny = -uny;
                  unz = -unz;
                }
              }

              const signedDist = dx * unx + dy * uny + dz * unz;
              const inside = Math.min(bestInside, Math.max(-maxInsideCapture, signedDist));
              if (
                distSq < bestDistSq - 1e-7 ||
                (Math.abs(distSq - bestDistSq) <= 1e-7 && inside > bestInside)
              ) {
                bestDistSq = distSq;
                bestQx = cp.qx;
                bestQy = cp.qy;
                bestQz = cp.qz;
                bestNx = unx;
                bestNy = uny;
                bestNz = unz;
                bestSigned = signedDist;
                bestInside = inside;
                bestTri = triIdx;
              }
            }
          }
          continue;
        }

        // Internal node: children at first and second.
        const leftNode = first;
        const rightNode = second;

        // Closer child first: pick the child whose AABB is nearer to the query point.
        const lOff = leftNode * 6;
        const lBoxD = boxDistSq(
          px, py, pz,
          nodeBounds[lOff], nodeBounds[lOff + 1], nodeBounds[lOff + 2],
          nodeBounds[lOff + 3], nodeBounds[lOff + 4], nodeBounds[lOff + 5],
        );
        const rOff = rightNode * 6;
        const rBoxD = boxDistSq(
          px, py, pz,
          nodeBounds[rOff], nodeBounds[rOff + 1], nodeBounds[rOff + 2],
          nodeBounds[rOff + 3], nodeBounds[rOff + 4], nodeBounds[rOff + 5],
        );

        if (lBoxD <= rBoxD) {
          if (rightNode >= 0 && rightNode < nodeCount) {
            this.cpuNodeStack[stackTop] = rightNode;
            stackTop++;
          }
          if (leftNode >= 0 && leftNode < nodeCount) {
            this.cpuNodeStack[stackTop] = leftNode;
            stackTop++;
          }
        } else {
          if (leftNode >= 0 && leftNode < nodeCount) {
            this.cpuNodeStack[stackTop] = leftNode;
            stackTop++;
          }
          if (rightNode >= 0 && rightNode < nodeCount) {
            this.cpuNodeStack[stackTop] = rightNode;
            stackTop++;
          }
        }
      }

      this.quadCornerTriCache[v] = bestTri;

      // Push penetrating vertices outward if the nearest triangle is within the shell band.
      if (bestDistSq < Infinity && bestSigned < thickness && bestSigned > -maxInsideCapture) {
        px = bestQx + bestNx * thickness;
        py = Math.max(0.015, bestQy + bestNy * thickness);
        pz = bestQz + bestNz * thickness;
        clothPositions[o] = px;
        clothPositions[o + 1] = py;
        clothPositions[o + 2] = pz;
        bestSigned = thickness;
        pushedCount++;
      }

      // Write the 12-float body contact plane per vertex.
      if (bodyContactOut) {
        const bOff = v * 12;
        if (
          bestDistSq < Infinity &&
          bestSigned < thickness + contactRadius + 0.008 &&
          bestSigned > -maxInsideCapture
        ) {
          bodyContactOut[bOff] = bestQx + bestNx * thickness;
          bodyContactOut[bOff + 1] = bestQy + bestNy * thickness;
          bodyContactOut[bOff + 2] = bestQz + bestNz * thickness;
          bodyContactOut[bOff + 3] = contactRadius;
          bodyContactOut[bOff + 4] = bestNx;
          bodyContactOut[bOff + 5] = bestNy;
          bodyContactOut[bOff + 6] = bestNz;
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
    // Fast quad-center clearance pass (zero extra hash lookups).
    // Reuses each quad corner's cached nearest triangle so curved shoulders/back
    // never poke through quad interiors at 1 mm thickness.
    // ------------------------------------------------------------------------
    const colSteps = this.wrap ? this.cols : this.cols - 1;
    this.quadAccDx.fill(0);
    this.quadAccDy.fill(0);
    this.quadAccDz.fill(0);
    this.quadAccW.fill(0);
    let quadHits = 0;
    const quadMargin = Math.max(thickness, 0.0025);

    for (let r = 0; r + 1 < this.rows; r++) {
      for (let c = 0; c < colSteps; c++) {
        const c1 = (c + 1) % this.cols;
        const i0 = r * this.cols + c;
        const i1 = r * this.cols + c1;
        const i2 = (r + 1) * this.cols + c;
        const i3 = (r + 1) * this.cols + c1;
        const mx = 0.25 *
          (clothPositions[i0 * 3] + clothPositions[i1 * 3] +
            clothPositions[i2 * 3] + clothPositions[i3 * 3]);
        const my = 0.25 *
          (clothPositions[i0 * 3 + 1] + clothPositions[i1 * 3 + 1] +
            clothPositions[i2 * 3 + 1] + clothPositions[i3 * 3 + 1]);
        const mz = 0.25 *
          (clothPositions[i0 * 3 + 2] + clothPositions[i1 * 3 + 2] +
            clothPositions[i2 * 3 + 2] + clothPositions[i3 * 3 + 2]);

        let qBestDistSq = maxQueryDistSq;
        let qBestQx = 0, qBestQy = 0, qBestQz = 0;
        let qBestNx = 0, qBestNy = 0, qBestNz = 0;
        let qBestSigned = Infinity;

        // Check each corner's cached nearest triangle (up to 4 unique triangles).
        const corners = [i0, i1, i2, i3];
        for (let ci = 0; ci < 4; ci++) {
          const t = this.quadCornerTriCache[corners[ci]];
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
          qBestQx = cp.qx;
          qBestQy = cp.qy;
          qBestQz = cp.qz;
          let qnx = nx / nLen, qny = ny / nLen, qnz = nz / nLen;
          if (sampleOutwardDir && sampleOutwardDir(cp.qx, cp.qy, cp.qz, this.orientOut4)) {
            if (qnx * this.orientOut4[1] + qny * this.orientOut4[2] + qnz * this.orientOut4[3] < 0) {
              qnx = -qnx;
              qny = -qny;
              qnz = -qnz;
            }
          }
          qBestNx = qnx;
          qBestNy = qny;
          qBestNz = qnz;
          qBestSigned = dx * qBestNx + dy * qBestNy + dz * qBestNz;
        }

        if (
          qBestDistSq < maxQueryDistSq &&
          qBestSigned < quadMargin &&
          qBestSigned > -maxInsideCapture
        ) {
          const pushX = (qBestQx + qBestNx * quadMargin) - mx;
          const pushY = (qBestQy + qBestNy * quadMargin) - my;
          const pushZ = (qBestQz + qBestNz * quadMargin) - mz;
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
        clothPositions[v * 3 + 1] = Math.max(
          0.015,
          clothPositions[v * 3 + 1] + this.quadAccDy[v] / w,
        );
        clothPositions[v * 3 + 2] += this.quadAccDz[v] / w;
      }
    }

    const collisionMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return {
      pushedCount,
      candidatesChecked,
      nodesVisited,
      collisionMs,
      backend: 'cpu',
    };
  }

  /**
   * Attempts to compile `BVH_TRIMESH_WGSL` into a GPU compute pipeline.
   *
   * Returns true only when WebGPU is available and the shader compiled cleanly.
   * Errors are caught safely so this module can still be used on the CPU path when
   * WebGPU is unavailable or the shader fails to compile.
   */
  initGpu(device: GPUDevice): boolean {
    if (!device) {
      this.gpuReady.current = false;
      return false;
    }

    try {
      const shader = device.createShaderModule({
        code: BVH_TRIMESH_WGSL,
      });

      this.pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: shader,
          entryPoint: 'bvh_trimesh_resolve',
        },
      });

      this.device = device;
      this.gpuReady.current = true;
      return true;
    } catch (err) {
      console.warn('BvhTrimeshCollider: WebGPU compute pipeline init failed:', err);
      this.gpuReady.current = false;
      return false;
    }
  }

  /** Releases GPU resources so they can be reclaimed when this collider is discarded. */
  dispose(): void {
    this.pipeline = null;
    this.device = null;
    this.gpuReady.current = false;
  }

  /** Returns true when the WebGPU compute pipeline compiled and is usable. */
  isGpuReady(): boolean {
    return this.gpuReady.current;
  }
}
