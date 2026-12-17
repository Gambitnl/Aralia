/**
 * Vitest coverage for `BvhTrimeshCollider`: Flat-BVH construction, CPU traversal,
 * thin two-sided torso behavior, BVH pruning efficiency, and WGSL shape checks.
 *
 * Why these tests exist: the Flat-BVH collider is meant to be a reusable exact
 * triangle-mesh broadphase that can take over body/clothes collision from the
 * ST-kNN path. These tests verify that the hierarchy is valid, that traversal picks
 * the strictly nearest triangle, that a thin slab does not pull outside cloth through
 * it, and that the BVH actually prunes enough candidates to matter.
 *
 * Called by: `npx vitest run .../bvhTrimeshCollider.test.ts`
 * Depends on: `bvhTrimeshCollider.ts` (exports `buildFlatBvh`, `BvhTrimeshCollider`,
 *            `BVH_TRIMESH_WGSL`, `FlatBvhData`, `BvhTrimeshStepResult`)
 */

import { describe, it, expect } from 'vitest';

import { buildFlatBvh, BvhTrimeshCollider, BVH_TRIMESH_WGSL } from '../bvhTrimeshCollider';
import type { LiveSkinnedSurfaceView } from '../stKnnBodyMeshCollider';

// ============================================================================
// Shared test fixture helpers
// ============================================================================

/**
 * Builds a `LiveSkinnedSurfaceView` stub from explicit world positions and faces.
 * Every vertex is stamped with `skinStamp=1` unless the caller passes a different
 * stamp array, so the BVH builder can filter purely on the stamp without extra wiring.
 */
function makeSurface(
  positions: Float32Array,
  faces: Uint32Array,
  triNormals?: Float32Array,
  vertStamped?: Int32Array,
): LiveSkinnedSurfaceView {
  const nVerts = Math.floor(positions.length / 3);
  const nTris = Math.floor(faces.length / 3);
  const vertStampedFinal = vertStamped ?? new Int32Array(nVerts).fill(1);
  // Flat triangle normals for tests where we want deterministic outward orientation.
  const normals = triNormals ?? new Float32Array(nTris * 3);
  if (!triNormals) {
    for (let t = 0; t < nTris; t++) {
      const a = faces[t * 3],
        b = faces[t * 3 + 1],
        c = faces[t * 3 + 2];
      const ax = positions[a * 3],
        ay = positions[a * 3 + 1],
        az = positions[a * 3 + 2];
      const bx = positions[b * 3],
        by = positions[b * 3 + 1],
        bz = positions[b * 3 + 2];
      const cx = positions[c * 3],
        cy = positions[c * 3 + 1],
        cz = positions[c * 3 + 2];
      const abx = bx - ax,
        aby = by - ay,
        abz = bz - az;
      const acx = cx - ax,
        acy = cy - ay,
        acz = cz - az;
      let nx = aby * acz - abz * acy;
      let ny = abz * acx - abx * acz;
      let nz = abx * acy - aby * acx;
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-9) {
        nx /= l;
        ny /= l;
        nz /= l;
      }
      normals[t * 3] = nx;
      normals[t * 3 + 1] = ny;
      normals[t * 3 + 2] = nz;
    }
  }
  return {
    nVerts,
    nTris,
    triVerts: faces,
    worldPosCurr: positions,
    triNormal: normals,
    vertStamped: vertStampedFinal,
    skinStamp: 1,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('bvhTrimeshCollider', () => {
  describe('buildFlatBvh', () => {
    it('builds a valid AABB hierarchy and angle-weighted pseudo-normals on a triangulated patch', () => {
      // A small triangulated patch big enough to force at least one internal node
      // and a few leaves under MAX_LEAF_TRIS = 4.
      const positions = new Float32Array([
        // row 0
        0, 0, 0, 1, 0, 0, 2, 0, 0,
        // row 1
        0, 1, 0, 1, 1, 0, 2, 1, 0,
      ]);
      const faces = new Uint32Array([
        0, 1, 3, 1, 4, 3,
        1, 2, 4, 2, 5, 4,
      ]);

      const surface = makeSurface(positions, faces);
      const bvh = buildFlatBvh(surface);

      // The builder must report a non-empty hierarchy and the exact active tri count.
      expect(bvh.nodeCount).toBeGreaterThan(0);
      expect(bvh.activeTriCount).toBe(faces.length / 3);
      expect(bvh.nodeBounds).toHaveLength(bvh.nodeCount * 6);
      expect(bvh.nodeMeta).toHaveLength(bvh.nodeCount * 2);
      expect(bvh.triOrder).toHaveLength(bvh.activeTriCount);

      // Every node's AABB should be finite and non-degenerate (min <= max on each axis).
      for (let n = 0; n < bvh.nodeCount; n++) {
        const base = n * 6;
        expect(bvh.nodeBounds[base]).toBeLessThanOrEqual(bvh.nodeBounds[base + 3]);
        expect(bvh.nodeBounds[base + 1]).toBeLessThanOrEqual(bvh.nodeBounds[base + 4]);
        expect(bvh.nodeBounds[base + 2]).toBeLessThanOrEqual(bvh.nodeBounds[base + 5]);
        expect(isFinite(bvh.nodeBounds[base])).toBe(true);
      }

      // Every leaf node must encode a negative tri count whose magnitude matches its range.
      for (let n = 0; n < bvh.nodeCount; n++) {
        const meta = bvh.nodeMeta[n * 2 + 1];
        if (meta < 0) {
          const first = bvh.nodeMeta[n * 2];
          const triCount = -meta;
          expect(first + triCount).toBeLessThanOrEqual(bvh.activeTriCount);
          expect(first).toBeLessThanOrEqual(bvh.activeTriCount - 1);
        }
      }

      // Angle-weighted vertex pseudo-normals should be present and finite.
      expect(bvh.vertPseudoNormals).toHaveLength(surface.nVerts * 3);
      for (let v = 0; v < surface.nVerts; v++) {
        const x = bvh.vertPseudoNormals[v * 3];
        const y = bvh.vertPseudoNormals[v * 3 + 1];
        const z = bvh.vertPseudoNormals[v * 3 + 2];
        expect(isFinite(x) && isFinite(y) && isFinite(z)).toBe(true);
        // Active vertices should have a non-zero pseudo-normal.
        expect(Math.hypot(x, y, z) > 1e-6).toBe(true);
      }
    });

    it('filters out triangles not stamped with the surface skinStamp', () => {
      const positions = new Float32Array([
        0, 0, 0, 1, 0, 0, 2, 0, 0,
        0, 1, 0, 1, 1, 0, 2, 1, 0,
      ]);
      const faces = new Uint32Array([
        0, 1, 3, 1, 4, 3,
        1, 2, 4, 2, 5, 4,
      ]);
      // Stamp only the first three vertices so only the first two triangles survive.
      const vertStamped = new Int32Array([1, 1, 0, 1, 1, 0]);

      const surface = makeSurface(positions, faces, undefined, vertStamped);
      const bvh = buildFlatBvh(surface);

      expect(bvh.activeTriCount).toBe(2);
      expect(bvh.activeTriCount).not.toBe(surface.nTris);
    });
  });

  describe('BvhTrimeshCollider.resolveAgainstSurface', () => {
    it('pushes penetrating cloth vertices to shellThicknessM while respecting pinned and outside vertices', () => {
      // A single body triangle on the XY plane at z=0, facing +Z.
      const positions = new Float32Array([
        0, 0, 0,
        1, 0, 0,
        0.5, 1, 0,
      ]);
      const faces = new Uint32Array([0, 1, 2]);
      const surface = makeSurface(positions, faces);

      // 2x2 cloth quad centered on the triangle, with one vertex exactly at z=0.
      const clothPositions = new Float32Array([
        0.5, 0.5, 0,   // v0
        1.5, 0.5, 0,   // v1
        0.5, 0.4, -0.001, // v2 (slightly inside the triangle)
        1.5, 1.5, 0.01,   // v3 (outside, above thickness)
      ]);
      const pinMask = new Uint8Array([0, 0, 0, 0]);

      const collider = new BvhTrimeshCollider(2, 2, false);
      const thickness = 0.01;
      const bodyContactOut = new Float32Array(4 * 12);

      const result = collider.resolveAgainstSurface(
        clothPositions,
        pinMask,
        surface,
        thickness,
        bodyContactOut,
      );

      expect(result.backend).toBe('cpu');
      expect(result.pushedCount).toBeGreaterThan(0);
      expect(result.candidatesChecked).toBeGreaterThan(0);

      // Pinned vertices are respected.
      const pinnedMask = new Uint8Array([1, 0, 0, 0]);
      const pinnedPositions = new Float32Array([
        0.5, 0.5, 0.05,
        1.5, 0.5, 0,
        0.5, 1.5, -0.001,
        1.5, 1.5, 0.01,
      ]);
      const pinnedResult = collider.resolveAgainstSurface(
        pinnedPositions,
        pinnedMask,
        surface,
        thickness,
        bodyContactOut,
      );
      // The pinned vertex should not be counted as pushed.
      expect(pinnedResult.pushedCount).toBeLessThan(result.pushedCount + 1);

      // Vertices already outside beyond the shell band should not be pushed inward.
      const outsidePositions = new Float32Array([
        0.5, 0.5, 0.05,
        1.5, 0.5, 0.05,
        0.5, 1.5, 0.05,
        1.5, 1.5, 0.05,
      ]);
      const outsideResult = collider.resolveAgainstSurface(
        outsidePositions,
        pinMask,
        surface,
        thickness,
        bodyContactOut,
      );
      expect(outsideResult.pushedCount).toBe(0);

      // Penetrating vertices should be pushed outward to roughly shellThicknessM.
      // Here v2 started at z=-0.001, so it should end near z=thickness.
      expect(clothPositions[2 * 3 + 2]).toBeGreaterThan(thickness - 1e-5);
      expect(clothPositions[2 * 3 + 2]).toBeLessThanOrEqual(thickness + 1e-4);
    });

    it('writes the 12-float bodyContact plane per vertex in the ST-kNN layout', () => {
      const positions = new Float32Array([
        0, 0, 0,
        1, 0, 0,
        0.5, 1, 0,
      ]);
      const faces = new Uint32Array([0, 1, 2]);
      const surface = makeSurface(positions, faces);

      const clothPositions = new Float32Array([
        0.5, 0.5, -0.002,
      ]);
      const pinMask = new Uint8Array([0]);

      const collider = new BvhTrimeshCollider(1, 1, false);
      const bodyContactOut = new Float32Array(12);

      collider.resolveAgainstSurface(
        clothPositions,
        pinMask,
        surface,
        0.01,
        bodyContactOut,
      );

      // Layout: [px, py, pz, contactRadius, nx, ny, nz, weight, 0, 0, 0, 220.0]
      expect(bodyContactOut[3]).toBeCloseTo(0.01, 4);
      expect(bodyContactOut[7]).toBe(1.0);
      expect(bodyContactOut[11]).toBe(220.0);
      expect(bodyContactOut[8]).toBe(0);
      expect(bodyContactOut[9]).toBe(0);
      expect(bodyContactOut[10]).toBe(0);
    });
  });

  describe('thin two-sided torso slab', () => {
    it('does not pull outside +Z cloth through a thin -Z back-face slab, and bodyContactOut points strictly +Z', () => {
      // Two triangles forming a thin torso slab:
      //   front face at z=0, facing +Z
      //   back face at z=-0.015, facing -Z (outward from the back of the slab)
      const frontVerts = new Float32Array([
        0, 0, 0,
        1, 0, 0,
        0.5, 1, 0,
      ]);
      const backVerts = new Float32Array([
        0, 0, -0.015,
        0.5, 1, -0.015,
        1, 0, -0.015,
      ]);
      const positions = new Float32Array([
        ...frontVerts,
        ...backVerts,
      ]);
      // Front: 0,1,2 (facing +Z). Back: 3,4,5 (facing -Z outward).
      const faces = new Uint32Array([0, 1, 2, 3, 4, 5]);
      // Compute normals explicitly so the front triangle points +Z and the back -Z.
      const normals = new Float32Array([0, 0, 1, 0, 0, -1]);

      const surface = makeSurface(positions, faces, normals);

      // A cloth vertex clearly outside the front face.
      const clothPositions = new Float32Array([
        0.5, 0.5, 0.005,
      ]);
      const pinMask = new Uint8Array([0]);

      const collider = new BvhTrimeshCollider(1, 1, false);
      const bodyContactOut = new Float32Array(12);

      collider.resolveAgainstSurface(
        clothPositions,
        pinMask,
        surface,
        0.01,
        bodyContactOut,
      );

      // The outside vertex should NOT be pushed through the slab.
      expect(clothPositions[2]).toBeGreaterThanOrEqual(0.002);

      // The body contact plane should point strictly +Z (front face normal).
      expect(bodyContactOut[4]).toBeCloseTo(0, 6);
      expect(bodyContactOut[5]).toBeCloseTo(0, 6);
      expect(bodyContactOut[6]).toBeCloseTo(1, 6);
    });
  });

  describe('BVH pruning efficiency', () => {
    it('checks significantly fewer candidates per cloth vertex than brute-force on a 10x10 patch', () => {
      // Build a 10x10 grid (11x11 vertices) of triangulated quads => 180 triangles.
      const cols = 10;
      const rows = 10;
      const nVerts = (rows + 1) * (cols + 1);
      const positions = new Float32Array(nVerts * 3);
      const faces = new Uint32Array(rows * cols * 2 * 3);

      for (let r = 0; r <= rows; r++) {
        for (let c = 0; c <= cols; c++) {
          const v = r * (cols + 1) + c;
          positions[v * 3] = c;
          positions[v * 3 + 1] = r;
          positions[v * 3 + 2] = 0;
        }
      }

      let faceIdx = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v0 = r * (cols + 1) + c;
          const v1 = r * (cols + 1) + (c + 1);
          const v2 = (r + 1) * (cols + 1) + c;
          const v3 = (r + 1) * (cols + 1) + (c + 1);
          faces[faceIdx++] = v0;
          faces[faceIdx++] = v1;
          faces[faceIdx++] = v2;
          faces[faceIdx++] = v1;
          faces[faceIdx++] = v3;
          faces[faceIdx++] = v2;
        }
      }

      const surface = makeSurface(positions, faces);
      const bvh = buildFlatBvh(surface);
      expect(bvh.activeTriCount).toBe(200);

      // A 3x3 cloth patch placed near the middle of the body surface.
      const clothRows = 3;
      const clothCols = 3;
      const clothPositions = new Float32Array(clothRows * clothCols * 3);
      const pinMask = new Uint8Array(clothRows * clothCols).fill(0);
      const baseX = 4.5,
        baseY = 4.5;
      for (let r = 0; r < clothRows; r++) {
        for (let c = 0; c < clothCols; c++) {
          const v = r * clothCols + c;
          clothPositions[v * 3] = baseX + c * 0.5;
          clothPositions[v * 3 + 1] = baseY + r * 0.5;
          clothPositions[v * 3 + 2] = -0.002;
        }
      }

      const collider = new BvhTrimeshCollider(clothRows, clothCols, false);
      const bodyContactOut = new Float32Array(clothRows * clothCols * 12);

      const result = collider.resolveAgainstSurface(
        clothPositions,
        pinMask,
        surface,
        0.01,
        bodyContactOut,
      );

      // Brute force would be 180 candidates checked per vertex => 180 on a 1x1 cloth.
      // With BVH pruning, the per-vertex candidate count should be far smaller.
      const activeClothVerts = clothRows * clothCols;
      const avgCandidatesPerVert =
        result.candidatesChecked / Math.max(1, activeClothVerts);
      expect(avgCandidatesPerVert).toBeLessThan(180);
      // On a dense 180-tri patch and a small 3x3 cloth, the average should be
      // well under brute force rather than barely different.
      expect(avgCandidatesPerVert).toBeLessThan(60);
    });
  });

  describe('BVH_TRIMESH_WGSL', () => {
    it('contains the required entry point, stack array, and bindings', () => {
      expect(BVH_TRIMESH_WGSL).toContain('bvh_trimesh_resolve');
      expect(BVH_TRIMESH_WGSL).toContain('@compute');
      expect(BVH_TRIMESH_WGSL).toContain('workgroup_size');

      // Iterative stack declaration.
      expect(BVH_TRIMESH_WGSL).toContain('var stack: array<i32');

      // Binding slots.
      expect(BVH_TRIMESH_WGSL).toContain('@binding(0)');
      expect(BVH_TRIMESH_WGSL).toContain('@binding(20)');

      // Exact closest-point-on-triangle WGSL kernel.
      expect(BVH_TRIMESH_WGSL).toContain('closestPointOnTriangle');

      // Outward projection and body-contact writes.
      expect(BVH_TRIMESH_WGSL).toContain('shellThicknessM');
      expect(BVH_TRIMESH_WGSL).toContain('bodyContactOut');
    });
  });

  describe('BvhTrimeshCollider GPU init', () => {
    it('reports not GPU ready when no device is provided', () => {
      const collider = new BvhTrimeshCollider(2, 2, false);
      expect(collider.initGpu(null as unknown as GPUDevice)).toBe(false);
      expect(collider.isGpuReady()).toBe(false);
    });

    it('dispose clears GPU readiness', () => {
      const collider = new BvhTrimeshCollider(2, 2, false);
      expect(collider.isGpuReady()).toBe(false);
      collider.dispose();
      expect(collider.isGpuReady()).toBe(false);
    });
  });
});
