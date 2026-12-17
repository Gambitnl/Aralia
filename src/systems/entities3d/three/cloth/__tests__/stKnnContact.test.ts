/**
 * This file tests the ST-kNN self-collision port (`stKnnContact.ts`), the
 * Multi-Wrap bandage stress-test scene (`nedoLabScenes.ts`), and the
 * `collisionMode: 'st-knn'` integration in `NedoUniversalSolver`.
 *
 * Why it exists: Verifies that ST-kNN finds genuine cloth-on-cloth VT and EE
 * contacts, preserves contacts across amortized non-hash steps via temporal
 * caching and 1-ring neighbor propagation, stays finite under NeDO solver steps,
 * and matches the exact narrowphase contract of `nedoContact.ts`.
 *
 * Called by: Vitest
 * Depends on: `stKnnContact.ts`, `nedoContact.ts`, `nedoLabScenes.ts`,
 *             `nedoUniversalSolver.ts`, `nedoMath.ts`
 */

import { describe, expect, it } from 'vitest';
import {
  evaluateSelfContactAndFriction,
  extractUniqueMeshEdges,
} from '../nedoContact';
import {
  createStKnnContactState,
  evaluateStKnnContactAndFriction,
  resetStKnnContactState,
} from '../stKnnContact';
import {
  buildLayeredClothScene,
  buildMultiWrapScene,
  NEDO_LAB_SCENES,
} from '../nedoLabScenes';
import { NEDO_TOTAL_FLOATS, NEDO_WIDTH, parseNedoWeights } from '../nedoMath';
import { NedoUniversalSolver } from '../nedoUniversalSolver';
import {
  StKnnBodyMeshCollider,
  type LiveSkinnedSurfaceView,
} from '../stKnnBodyMeshCollider';
import {
  DEFAULT_NEDO_CLOTH_TUNING,
  getNedoClothTuning,
  setNedoClothTuning,
} from '../nedoClothGarment';

// ============================================================================
// Multi-Wrap Scene Topology Tests
// ============================================================================

describe('buildMultiWrapScene', () => {
  it('registers multi-wrap in NEDO_LAB_SCENES and builds 4 overlapping helical bandage strips', () => {
    expect(NEDO_LAB_SCENES.some((s) => s.id === 'multi-wrap')).toBe(true);

    const scene = buildMultiWrapScene();
    expect(scene.kind).toBe('shell');
    expect(scene.materialGroups.length).toBe(4);
    expect(scene.topo.vertexCount).toBeGreaterThan(400);
    expect(scene.topo.faceCount).toBeGreaterThan(600);

    // Every vertex coordinate should be finite and only top anchor rows should be pinned.
    for (let i = 0; i < scene.restPositions.length; i++) {
      expect(Number.isFinite(scene.restPositions[i])).toBe(true);
    }
    const pinnedCount = Array.from(scene.pinMask).filter((v) => v !== 0).length;
    expect(pinnedCount).toBeGreaterThan(0);
    expect(pinnedCount).toBeLessThan(scene.topo.vertexCount * 0.1);
  });
});

// ============================================================================
// ST-kNN Contact Detection & Temporal Amortization Tests
// ============================================================================

describe('stKnnContact', () => {
  it('detects active VT and EE contacts on overlapping multi-wrap strips with finite gradients', () => {
    const scene = buildMultiWrapScene();
    const edges = extractUniqueMeshEdges(scene.faces);
    const state = createStKnnContactState(scene.topo.vertexCount, scene.faces, edges);

    const opts = {
      thickness: 0.024,
      stiffness: 26,
      friction: 0.5,
      frictionEps: 0.015,
      includeEdgeEdge: true,
      hashStride: 2 as const,
    };

    const gradExact = new Float32Array(scene.restPositions.length);
    const exactRes = evaluateSelfContactAndFriction(
      scene.restPositions,
      scene.restPositions,
      scene.faces,
      edges,
      opts,
      gradExact,
    );

    const gradSt = new Float32Array(scene.restPositions.length);
    const stRes = evaluateStKnnContactAndFriction(
      state,
      scene.restPositions,
      scene.restPositions,
      scene.faces,
      edges,
      opts,
      gradSt,
    );

    expect(exactRes.vtContacts).toBeGreaterThan(0);
    expect(stRes.hashPassRan).toBe(true);
    expect(stRes.vtContacts).toBeGreaterThan(0);
    expect(stRes.eeContacts).toBeGreaterThan(0);
    expect(stRes.pairs.length).toBe(stRes.vtContacts + stRes.eeContacts);

    for (let i = 0; i < gradSt.length; i++) {
      expect(Number.isFinite(gradSt[i])).toBe(true);
    }
  });

  it('alternates spatial hash passes at stride=2 while keeping live contacts on non-hash steps', () => {
    const scene = buildMultiWrapScene();
    const edges = extractUniqueMeshEdges(scene.faces);
    const state = createStKnnContactState(scene.topo.vertexCount, scene.faces, edges);
    const prevPos = new Float32Array(scene.restPositions);
    const pos = new Float32Array(scene.restPositions);
    const grad = new Float32Array(pos.length);

    const opts = {
      thickness: 0.024,
      stiffness: 26,
      friction: 0.45,
      frictionEps: 0.015,
      includeEdgeEdge: true,
      hashStride: 2 as const,
    };

    // Step 0: hash runs and seeds top-K caches.
    const r0 = evaluateStKnnContactAndFriction(state, pos, prevPos, scene.faces, edges, opts, grad);
    expect(r0.hashPassRan).toBe(true);
    expect(r0.vtContacts).toBeGreaterThan(0);

    // Step 1: apply a tiny continuous sway; hash is skipped, temporal cache + neighbor propagation must sustain contacts.
    prevPos.set(pos);
    for (let i = 0; i < pos.length; i += 3) pos[i] += 0.0015;
    grad.fill(0);
    const r1 = evaluateStKnnContactAndFriction(state, pos, prevPos, scene.faces, edges, opts, grad);
    expect(r1.hashPassRan).toBe(false);
    expect(r1.vtContacts).toBeGreaterThan(0);
    expect(r1.eeContacts).toBeGreaterThan(0);

    // Step 2: hash runs again.
    grad.fill(0);
    const r2 = evaluateStKnnContactAndFriction(state, pos, prevPos, scene.faces, edges, opts, grad);
    expect(r2.hashPassRan).toBe(true);

    // Reset clears step index and caches cleanly.
    resetStKnnContactState(state);
    expect(state.stepIndex).toBe(0);
    expect(state.vtCacheIn[0]).toBe(-1);
  });

  it('integrates cleanly with NedoUniversalSolver CPU path in both st-knn and spatial-hash modes', () => {
    const scene = buildLayeredClothScene();
    const rawBuf = new ArrayBuffer(16 + NEDO_TOTAL_FLOATS * 4);
    const hdr = new Uint32Array(rawBuf, 0, 4);
    hdr[0] = 0x4f44454e; // 'NEDO'
    hdr[1] = 1;
    hdr[2] = NEDO_WIDTH;
    hdr[3] = 1;
    const weights = parseNedoWeights(rawBuf);
    const solver = NedoUniversalSolver.createCpuOnly(
      { mode: 'shell', topo: scene.topo, hingeRestAngles: scene.hingeRestAngles },
      scene.restPositions,
      weights,
    );

    solver.step({
      dt: 1 / 60,
      iterations: 1,
      gravity: 9.81,
      damping: 0.992,
      selfContact: {
        enabled: true,
        mode: 'st-knn',
        hashStride: 2,
        thickness: 0.022,
        stiffness: 22,
        friction: 0.45,
        frictionEps: 0.015,
        includeEdgeEdge: true,
        datMinGap: 0.005,
      },
    });

    const tSt = solver.getTelemetry();
    expect(tSt.collisionMode).toBe('st-knn');
    expect(tSt.collisionMs).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(tSt.gradRms)).toBe(true);

    solver.step({
      dt: 1 / 60,
      iterations: 1,
      gravity: 9.81,
      damping: 0.992,
      selfContact: {
        enabled: true,
        mode: 'spatial-hash',
        thickness: 0.022,
        stiffness: 22,
        friction: 0.45,
        frictionEps: 0.015,
        includeEdgeEdge: true,
        datMinGap: 0.005,
      },
    });

    const tHash = solver.getTelemetry();
    expect(tHash.collisionMode).toBe('spatial-hash');
    expect(tHash.collisionMs).toBeGreaterThanOrEqual(0);

    const out = solver.getPositions();
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
    solver.dispose();
  });
});

// ============================================================================
// Exact Clothes/Body-Mesh ST-kNN Collider Tests
// ============================================================================

/**
 * Helper: builds a flat triangulated quad-grid patch (representing a character's
 * exterior clothing/body surface) facing +Z at `z = 0`, ready for StKnnBodyMeshCollider.
 */
function buildSyntheticClothesSurface(nx: number, ny: number, halfSize = 0.25): LiveSkinnedSurfaceView {
  const nVerts = nx * ny;
  const worldPosCurr = new Float32Array(nVerts * 3);
  const vertStamped = new Int32Array(nVerts);
  const skinStamp = 1;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const vi = y * nx + x;
      worldPosCurr[vi * 3] = -halfSize + (2 * halfSize * x) / (nx - 1);
      worldPosCurr[vi * 3 + 1] = -halfSize + (2 * halfSize * y) / (ny - 1);
      worldPosCurr[vi * 3 + 2] = 0;
      vertStamped[vi] = skinStamp;
    }
  }
  const nTris = (nx - 1) * (ny - 1) * 2;
  const triVerts = new Uint32Array(nTris * 3);
  const triNormal = new Float32Array(nTris * 3);
  let t = 0;
  for (let y = 0; y < ny - 1; y++) {
    for (let x = 0; x < nx - 1; x++) {
      const a = y * nx + x;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      triVerts[t * 3] = a;
      triVerts[t * 3 + 1] = b;
      triVerts[t * 3 + 2] = d;
      triNormal[t * 3 + 2] = 1;
      t++;
      triVerts[t * 3] = a;
      triVerts[t * 3 + 1] = d;
      triVerts[t * 3 + 2] = c;
      triNormal[t * 3 + 2] = 1;
      t++;
    }
  }
  return { nVerts, nTris, triVerts, worldPosCurr, triNormal, vertStamped, skinStamp };
}

describe('StKnnBodyMeshCollider', () => {
  it('pushes cloth vertices outside the exact clothes surface by shellThicknessM while respecting pins', () => {
    const surface = buildSyntheticClothesSurface(6, 6, 0.25);
    const rows = 4;
    const cols = 4;
    const collider = new StKnnBodyMeshCollider(rows, cols, false);
    const count = rows * cols;
    const pos = new Float32Array(count * 3);
    const pinMask = new Uint8Array(count);

    // Row 0 is pinned at z = 0.001 (inside shell); rows 1..3 are free and penetrating slightly (z = -0.002..+0.001).
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        pos[i * 3] = -0.1 + (0.2 * c) / (cols - 1);
        pos[i * 3 + 1] = -0.1 + (0.2 * r) / (rows - 1);
        pos[i * 3 + 2] = r === 0 ? 0.001 : r === 3 ? 0.025 : -0.002;
        pinMask[i] = r === 0 ? 1 : 0;
      }
    }

    const shellThicknessM = 0.005; // 5 mm shell
    const res = collider.resolveAgainstSurface(
      pos,
      pinMask,
      surface,
      { minX: -0.2, minY: -0.2, minZ: -0.05, maxX: 0.2, maxY: 0.2, maxZ: 0.05 },
      shellThicknessM,
      2,
    );

    expect(res.hashPassRan).toBe(true);
    expect(res.pushedCount).toBe(cols * 2); // rows 1 and 2 pushed out
    expect(res.collisionMs).toBeGreaterThanOrEqual(0);

    // Pinned row 0 stays untouched; rows 1..2 are pushed to >= shellThicknessM; row 3 stays at 0.025.
    for (let c = 0; c < cols; c++) {
      expect(pos[c * 3 + 2]).toBeCloseTo(0.001, 5);
      expect(pos[(cols + c) * 3 + 2]).toBeGreaterThanOrEqual(shellThicknessM - 1e-4);
      expect(pos[(2 * cols + c) * 3 + 2]).toBeGreaterThanOrEqual(shellThicknessM - 1e-4);
      expect(pos[(3 * cols + c) * 3 + 2]).toBeCloseTo(0.025, 5);
    }
  });

  it('keeps pushing cloth out on amortized non-hash steps via temporal cache and neighbor propagation', () => {
    const surface = buildSyntheticClothesSurface(6, 6, 0.25);
    const rows = 4;
    const cols = 4;
    const collider = new StKnnBodyMeshCollider(rows, cols, false);
    const count = rows * cols;
    const pos = new Float32Array(count * 3);
    const pinMask = new Uint8Array(count);

    const seedPenetrating = (xShift: number) => {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          pos[i * 3] = -0.08 + xShift + (0.16 * c) / (cols - 1);
          pos[i * 3 + 1] = -0.08 + (0.16 * r) / (rows - 1);
          pos[i * 3 + 2] = -0.001;
          pinMask[i] = 0;
        }
      }
    };

    const bounds = { minX: -0.2, minY: -0.2, minZ: -0.05, maxX: 0.2, maxY: 0.2, maxZ: 0.05 };

    // Step 0: full rotating hash pass seeds top-4 triangle cache.
    seedPenetrating(0);
    const r0 = collider.resolveAgainstSurface(pos, pinMask, surface, bounds, 0.004, 2);
    expect(r0.hashPassRan).toBe(true);
    expect(r0.pushedCount).toBe(count);

    // Step 1: hash skipped (stride=2); shift cloth slightly and re-penetrate — cache + propagation must resolve it.
    seedPenetrating(0.015);
    const r1 = collider.resolveAgainstSurface(pos, pinMask, surface, bounds, 0.004, 2);
    expect(r1.hashPassRan).toBe(false);
    expect(r1.pushedCount).toBe(count);
    for (let i = 0; i < count; i++) {
      expect(pos[i * 3 + 2]).toBeGreaterThanOrEqual(0.0039);
    }

    // Reset forces the next call to run the hash pass again.
    collider.reset();
    seedPenetrating(0);
    const r2 = collider.resolveAgainstSurface(pos, pinMask, surface, bounds, 0.004, 2);
    expect(r2.hashPassRan).toBe(true);
  });

  it('updates and clamps bodyCollisionMode and shellThicknessMm in setNedoClothTuning', () => {
    const prev = getNedoClothTuning();
    try {
      const updated = setNedoClothTuning({
        bodyCollisionMode: 'st-knn-mesh',
        shellThicknessMm: 25, // should clamp to 12.0 mm
      });
      expect(updated.bodyCollisionMode).toBe('st-knn-mesh');
      expect(updated.shellThicknessMm).toBe(12.0);

      const low = setNedoClothTuning({ shellThicknessMm: 0.1 });
      expect(low.shellThicknessMm).toBe(1.0);
    } finally {
      setNedoClothTuning(prev ?? DEFAULT_NEDO_CLOTH_TUNING);
    }
  });

  it('never grabs an opposite-side triangle on a thin torso slab and populates bodyContactOut', () => {
    // Two parallel faces: front face at z = 0 (normal +Z) and opposite back face at z = -0.015 (normal -Z).
    const worldPosCurr = new Float32Array([
      // Front quad (+Z at z = 0)
      -0.04, -0.04, 0,
      0.04, -0.04, 0,
      0.04, 0.04, 0,
      -0.04, 0.04, 0,
      // Opposite back quad (-Z at z = -0.015)
      -0.04, -0.04, -0.015,
      0.04, -0.04, -0.015,
      0.04, 0.04, -0.015,
      -0.04, 0.04, -0.015,
    ]);
    const triVerts = new Uint32Array([
      0, 1, 2, 0, 2, 3,
      4, 6, 5, 4, 7, 6,
    ]);
    const triNormal = new Float32Array([
      0, 0, 1, 0, 0, 1,
      0, 0, -1, 0, 0, -1,
    ]);
    const vertStamped = new Int32Array(8).fill(1);
    const surface: LiveSkinnedSurfaceView = {
      nVerts: 8,
      nTris: 4,
      triVerts,
      worldPosCurr,
      triNormal,
      vertStamped,
      skinStamp: 1,
    };

    const collider = new StKnnBodyMeshCollider(2, 2, false);
    // Cloth sits cleanly outside the +Z face at z = +0.008 (shellThickness = 0.003).
    const pos = new Float32Array([
      -0.015, -0.015, 0.008,
      0.015, -0.015, 0.008,
      -0.015, 0.015, 0.008,
      0.015, 0.015, 0.008,
    ]);
    const pinMask = new Uint8Array(4);
    const bodyContact = new Float32Array(4 * 12);

    const res = collider.resolveAgainstSurface(
      pos,
      pinMask,
      surface,
      { minX: -0.1, minY: 0, minZ: -0.02, maxX: 0.1, maxY: 0.15, maxZ: 0.02 },
      0.003,
      2,
      bodyContact,
    );

    // Must NOT pull cloth through the slab toward the opposite -Z face!
    expect(res.pushedCount).toBe(0);
    for (let i = 0; i < 4; i++) {
      expect(pos[i * 3 + 2]).toBeCloseTo(0.008, 5);
      // Contact plane should be active and pointing +Z (nearest face).
      expect(bodyContact[i * 12 + 7]).toBe(1.0);
      expect(bodyContact[i * 12 + 6]).toBeCloseTo(1.0, 4);
    }
  });
});
