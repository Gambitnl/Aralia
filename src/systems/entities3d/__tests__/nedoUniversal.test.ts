/**
 * Unit tests for the Universal NeDO physics engine:
 *   - Volumetric 3D Stable Neo-Hookean finite-difference gradient & inversion counts
 *   - Curved-rest signed dihedral bending finite-difference gradient
 *   - Dynamic VT/EE self-contact & Incremental DAT penetration clamping
 *   - Elastoplastic hinge yielding
 *   - Live cloth tearing & puncturing topology splits
 *   - Brittle cohesive seam fracture
 *   - Shared 113,574-float checkpoint recovery from flattened geometry & Gelatinous Cube bounce
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildNedoMeshTopology, parseNedoWeights, type Vec3Out } from '../three/cloth/nedoMath';
import {
  applyElastoplasticYield,
  buildNedoTetTopology,
  buildRestHingeAngles,
  computeCurvedDihedralEnergyAndGrad,
  computeSignedDihedralAngle,
  computeStableNeoHookeanParams,
  computeStableNeoHookeanTetEnergyAndGrad,
  countInvertedTets,
  evaluateBondBreakage,
  type NedoStitchBond,
} from '../three/cloth/nedoUniversalMath';
import {
  applyIncrementalDatClamp,
  evaluateSelfContactAndFriction,
  extractUniqueMeshEdges,
} from '../three/cloth/nedoContact';
import { stepClothTearing } from '../three/cloth/nedoTopologyOps';
import {
  buildFlattenedPositions,
  buildRecoveryRelicScene,
  buildSoftBodyScene,
} from '../three/cloth/nedoLabScenes';
import { NedoUniversalSolver } from '../three/cloth/nedoUniversalSolver';

function loadDiskWeights() {
  const weightsPath = path.resolve('public/models/cloth/nedo_weights_9d.bin');
  const buf = fs.readFileSync(weightsPath);
  return parseNedoWeights(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

describe('NeDO Universal Physics Engine', () => {
  it('verifies 3D Stable Neo-Hookean tet rest zero-stress, finite-difference gradient, and inversion check', () => {
    const rest = new Float32Array([
      0, 0, 0,
      0.2, 0, 0,
      0, 0.2, 0,
      0, 0, 0.2,
    ]);
    const tets = new Uint32Array([0, 1, 2, 3]);
    const pins = new Uint8Array(4);
    const topo = buildNedoTetTopology(4, tets, rest, pins, { youngModulus: 90_000, poissonRatio: 0.4 });
    const { mu, lambda } = computeStableNeoHookeanParams(topo.material.youngModulus, topo.material.poissonRatio);

    const restGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];
    const eRest = computeStableNeoHookeanTetEnergyAndGrad(
      rest[0], rest[1], rest[2],
      rest[3], rest[4], rest[5],
      rest[6], rest[7], rest[8],
      rest[9], rest[10], rest[11],
      topo.dmInverse, 0, topo.tetVolume[0], mu, lambda, restGrads,
    );
    expect(Math.abs(eRest)).toBeLessThan(1e-6);
    for (const g of restGrads) {
      expect(Math.hypot(g.x, g.y, g.z)).toBeLessThan(1e-4);
    }

    // Apply strong shear + stretch deformation and compare analytical vs central finite differences.
    const def = new Float32Array([
      0.01, -0.02, 0.01,
      0.24, 0.03, -0.015,
      -0.02, 0.17, 0.03,
      0.015, -0.01, 0.23,
    ]);
    const defGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];
    computeStableNeoHookeanTetEnergyAndGrad(
      def[0], def[1], def[2],
      def[3], def[4], def[5],
      def[6], def[7], def[8],
      def[9], def[10], def[11],
      topo.dmInverse, 0, topo.tetVolume[0], mu, lambda, defGrads,
    );

    const eps = 1e-5;
    for (let v = 0; v < 4; v++) {
      for (let a = 0; a < 3; a++) {
        const p = new Float32Array(def);
        const m = new Float32Array(def);
        p[v * 3 + a] += eps;
        m[v * 3 + a] -= eps;
        const ep = computeStableNeoHookeanTetEnergyAndGrad(
          p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11],
          topo.dmInverse, 0, topo.tetVolume[0], mu, lambda,
        );
        const em = computeStableNeoHookeanTetEnergyAndGrad(
          m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11],
          topo.dmInverse, 0, topo.tetVolume[0], mu, lambda,
        );
        const fd = (ep - em) / (2 * eps);
        const ana = a === 0 ? defGrads[v].x : a === 1 ? defGrads[v].y : defGrads[v].z;
        expect(Math.abs(ana - fd)).toBeLessThan(Math.max(1e-2, Math.abs(fd) * 5e-3));
      }
    }

    expect(countInvertedTets(def, tets)).toBe(0);
    const inverted = new Float32Array(rest);
    inverted[11] = -0.15; // Flip corner 3 past base plane
    expect(countInvertedTets(inverted, tets)).toBe(1);
  });

  it('matches finite-difference gradients for curved-rest signed dihedral bending', () => {
    const pts = [
      -0.12, 0.03, 0.01,
      0.13, 0.05, -0.02,
      0.0, 0.0, 0.0,
      0.01, 0.01, 0.14,
    ];
    const restAngle = -0.35;
    const w = 0.08;
    const grads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];
    computeCurvedDihedralEnergyAndGrad(
      pts[0], pts[1], pts[2], pts[3], pts[4], pts[5],
      pts[6], pts[7], pts[8], pts[9], pts[10], pts[11],
      restAngle, w, grads,
    );

    const eps = 1e-5;
    for (let v = 0; v < 4; v++) {
      for (let a = 0; a < 3; a++) {
        const p = [...pts];
        const m = [...pts];
        p[v * 3 + a] += eps;
        m[v * 3 + a] -= eps;
        const ep = computeCurvedDihedralEnergyAndGrad(
          p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], restAngle, w,
        );
        const em = computeCurvedDihedralEnergyAndGrad(
          m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], restAngle, w,
        );
        const fd = (ep - em) / (2 * eps);
        const ana = a === 0 ? grads[v].x : a === 1 ? grads[v].y : grads[v].z;
        expect(ana).toBeCloseTo(fd, 3);
      }
    }
  });

  it('detects dynamic VT/EE contacts and enforces Incremental DAT gap clamping', () => {
    // Two crossing triangles stacked 8 mm apart so both VT and EE contacts trigger cleanly
    const pos = new Float32Array([
      -0.2, 0.0, -0.2,
      0.2, 0.0, -0.2,
      0.0, 0.0, 0.2,
      0.0, 0.008, -0.04,
      0.22, 0.008, -0.04,
      0.0, 0.008, 0.28,
    ]);
    const prev = new Float32Array(pos);
    const faces = new Uint32Array([0, 1, 2, 3, 4, 5]);
    const edges = extractUniqueMeshEdges(faces);
    const grad = new Float32Array(pos.length);

    const res = evaluateSelfContactAndFriction(
      pos, prev, faces, edges,
      { thickness: 0.02, stiffness: 1500, friction: 0.3, frictionEps: 0.01, includeEdgeEdge: true },
      grad,
    );
    expect(res.vtContacts).toBeGreaterThan(0);
    expect(res.eeContacts).toBeGreaterThan(0);

    // Simulate an overshooting step attempting to drive upper triangle past lower triangle
    const nextPos = new Float32Array(pos);
    nextPos[10] = -0.01;
    const clamps = applyIncrementalDatClamp(prev, nextPos, res.pairs, new Uint32Array(6), 0.005);
    expect(clamps).toBeGreaterThan(0);
    expect(nextPos[10]).toBeGreaterThan(-0.005);
  });

  it('applies permanent elastoplastic yield above threshold angle and splits torn edges cleanly', () => {
    const rest = new Float32Array([
      -0.1, 0, 0.05,
      0.1, 0, 0.05,
      0.0, 0, 0.0,
      0.0, 0, 0.1,
    ]);
    const faces = new Uint32Array([2, 3, 0, 3, 2, 1]);
    const pinMask = new Uint8Array([0, 0, 1, 0]);
    const topo = buildNedoMeshTopology(4, faces, rest, pinMask);
    const hingeRest = buildRestHingeAngles(topo, rest);

    // Bend vertex 0 strongly upward beyond 0.1 rad yield threshold
    const bent = new Float32Array(rest);
    bent[1] = 0.09;
    const angBefore = hingeRest[0];
    const strain = applyElastoplasticYield(bent, topo, hingeRest, 0.1, 0.5);
    expect(strain).toBeGreaterThan(0);
    expect(hingeRest[0]).not.toBeCloseTo(angBefore, 3);
    expect(Math.abs(computeSignedDihedralAngle(
      bent[0], bent[1], bent[2], bent[3], bent[4], bent[5],
      bent[6], bent[7], bent[8], bent[9], bent[10], bent[11],
    ) - hingeRest[0])).toBeLessThan(Math.abs(angBefore - 0.8));

    // Build a 3x3 tearable sheet & over-stretch center row
    const rows = 3, cols = 3;
    const rPos = new Float32Array(rows * cols * 3);
    const sFaces: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 3;
        rPos[i] = c * 0.1;
        rPos[i + 1] = 1 - r * 0.1;
        if (r < rows - 1 && c < cols - 1) {
          const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
          sFaces.push(a, d, e, a, e, b);
        }
      }
    }
    const fArr = new Uint32Array(sFaces);
    const pMask = new Uint8Array(9);
    pMask[0] = 1; pMask[2] = 1;
    const tPos = new Float32Array(rPos);
    // Pull bottom/mid vertices down sharply to stretch interior seams past 1.5x
    for (let v = 3; v < 9; v++) tPos[v * 3 + 1] -= 0.28;

    const sTopo = buildNedoMeshTopology(9, fArr, rPos, pMask);
    const tearMesh = {
      vertexCount: 9,
      positions: tPos,
      prevPositions: new Float32Array(tPos),
      velocities: new Float32Array(27),
      restPositions: rPos,
      pinMask: pMask,
      faces: fArr,
      topo: sTopo,
      hingeRestAngles: buildRestHingeAngles(sTopo, rPos),
      tornEdges: 0,
    };
    const splits = stepClothTearing(tearMesh, { tearStretchRatio: 1.35, maxSplitsPerFrame: 1 });
    expect(splits).toBe(1);
    expect(tearMesh.vertexCount).toBe(10);
    expect(tearMesh.tornEdges).toBe(1);
    for (let v = 0; v < tearMesh.topo.vertexCount; v++) {
      expect(tearMesh.topo.vertexMass[v]).toBeGreaterThan(0);
    }
  });

  it('snaps brittle cohesive seams under excess opening and steps Gelatinous Cube + Extreme Recovery with 114K weights', () => {
    const bonds: NedoStitchBond[] = [
      { vA: 0, vB: 1, restLen: 0, stiffness: 850, breakStretch: 0.16, broken: false },
    ];
    const pMild = new Float32Array([0, 0, 0, 0.0005, 0, 0]);
    expect(evaluateBondBreakage(pMild, bonds).totalBroken).toBe(0);
    const pSnap = new Float32Array([0, 0, 0, 0.004, 0, 0]);
    expect(evaluateBondBreakage(pSnap, bonds).totalBroken).toBe(1);

    const weights = loadDiskWeights();

    // 1. Verify full lab Gelatinous Cube topology + run fast CPU step on a compact 2x2x2 tet block
    const fullCube = buildSoftBodyScene('gelatinous-cube', 90_000);
    expect(fullCube.tetTopo.vertexCount).toBe(343);
    expect(fullCube.tetTopo.tetCount).toBe(1080);

    const compactPts = new Float32Array([
      -0.12, 0.25, -0.12, 0.12, 0.25, -0.12, -0.12, 0.49, -0.12, 0.12, 0.49, -0.12,
      -0.12, 0.25, 0.12, 0.12, 0.25, 0.12, -0.12, 0.49, 0.12, 0.12, 0.49, 0.12,
    ]);
    const compactTets = new Uint32Array([
      0, 1, 3, 5, 0, 3, 2, 6, 0, 6, 4, 5, 7, 3, 5, 6, 0, 3, 5, 6,
    ]);
    const compactTopo = buildNedoTetTopology(8, compactTets, compactPts, new Uint8Array(8), { youngModulus: 90_000 });
    const tetSolver = NedoUniversalSolver.createCpuOnly(
      { mode: 'tet', tetTopo: compactTopo },
      compactPts,
      weights,
    );
    for (let step = 0; step < 3; step++) {
      tetSolver.step({ dt: 1 / 60, iterations: 4, gravity: 9.81, floorY: 0, floorStiffness: 2600 });
    }
    const cubePos = tetSolver.getPositions();
    for (let i = 0; i < cubePos.length; i++) expect(Number.isFinite(cubePos[i])).toBe(true);
    expect(tetSolver.getTelemetry().invertedTets).toBe(0);

    // 2. Flattened curved 3D shell recovers upward height cleanly on CPU GNN solver
    const fullRelic = buildRecoveryRelicScene();
    expect(fullRelic.topo.faceCount).toBeGreaterThan(200);

    const archRest = new Float32Array(25 * 3);
    const archFaces: number[] = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const u = c / 4 - 0.5;
        const v = r / 4 - 0.5;
        const idx = r * 5 + c;
        archRest[idx * 3] = u * 0.4;
        archRest[idx * 3 + 1] = 0.08 + 0.24 * (1 - 2.5 * (u * u + v * v));
        archRest[idx * 3 + 2] = v * 0.4;
        if (r < 4 && c < 4) {
          const a = idx, b = a + 1, d = a + 5, e = d + 1;
          archFaces.push(a, d, e, a, e, b);
        }
      }
    }
    const archTopo = buildNedoMeshTopology(25, new Uint32Array(archFaces), archRest, new Uint8Array(25), {
      triKe: 72, triKa: 96, edgeKe: 0.03,
    });
    const recSolver = NedoUniversalSolver.createCpuOnly(
      { mode: 'shell', topo: archTopo, hingeRestAngles: buildRestHingeAngles(archTopo, archRest) },
      archRest,
      weights,
    );
    recSolver.setPositions(buildFlattenedPositions(archRest, 0.05));
    for (let step = 0; step < 6; step++) {
      recSolver.step({ dt: 1 / 60, iterations: 6, gravity: 0.0, stiffnessScale: 1.35, maxStepClamp: 0.055 });
    }
    const recPos = recSolver.getPositions();
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < recPos.length; i += 3) {
      expect(Number.isFinite(recPos[i])).toBe(true);
      if (recPos[i] < minY) minY = recPos[i];
      if (recPos[i] > maxY) maxY = recPos[i];
    }
    expect(maxY - minY).toBeGreaterThan(0.05);
  });
});
