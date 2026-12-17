/**
 * Unit tests for the Neural Deformable Optimizer (NeDO) cloth physics math,
 * pretrained weights binary parser, and learned CPU reference optimizer step.
 *
 * Why it exists: Verifies mathematically (via central finite differences) that
 * our analytical stretching, dihedral bending, body contact barrier, and
 * smoothed Coulomb friction gradients match the true scalar energy derivatives,
 * validates the exported 113,574-float checkpoint binary, and confirms the
 * learned GNN optimizer steps decrease incremental potential stably under gravity.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ClothPanel } from '../three/cloth/garmentPanels';
import {
  NEDO_TOTAL_FLOATS,
  buildNedoClothTopology,
  buildNedoMeshTopology,
  computeBendingEnergyAndGrad,
  computeContactPotential,
  computeFrictionWork,
  computeStretchingEnergyAndGrad,
  createNedoCpuState,
  evaluateNedoGradientCpu,
  parseNedoWeights,
  stepNedoGnnCpu,
  type NedoExternalForces,
  type Vec3Out,
} from '../three/cloth/nedoMath';
import { sampleLiveSdfGridCpu } from '../three/cloth/nedoLiveSdf';
import { NedoWebGpuSolver } from '../three/cloth/nedoWebGpuSolver';

// ============================================================================
// Helper: Load Binary Weights From Disk
// ============================================================================

function loadDiskWeights() {
  const weightsPath = path.resolve('public/models/cloth/nedo_weights_9d.bin');
  const buf = fs.readFileSync(weightsPath);
  return parseNedoWeights(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

// ============================================================================
// Tests: Weight Parsing, Analytical Gradients & Optimizer Stability
// ============================================================================

describe('NeDO WebGPU Cloth Math & Pretrained Weights', () => {
  it('loads and validates the exported 113,574-float checkpoint weights', () => {
    const weights = loadDiskWeights();
    expect(weights.width).toBe(96);
    expect(weights.depth).toBe(1);
    expect(weights.data.length).toBe(NEDO_TOTAL_FLOATS);
    for (let i = 0; i < weights.data.length; i++) {
      expect(Number.isFinite(weights.data[i])).toBe(true);
    }
  });

  it('matches finite-difference gradients for stretching, bending, contact, and friction', () => {
    const eps = 1e-5;

    // 1. Stretching gradient wrt deformed triangle corners
    const ax = 0.24; const ay = 0.03; const az = -0.02;
    const bx = 0.02; const by = -0.22; const bz = 0.04;
    const dm00 = 4.6; const dm10 = -0.35; const dm01 = 0.25; const dm11 = -4.4;
    const g1: Vec3Out = { x: 0, y: 0, z: 0 };
    const g2: Vec3Out = { x: 0, y: 0, z: 0 };
    computeStretchingEnergyAndGrad(ax, ay, az, bx, by, bz, dm00, dm10, dm01, dm11, 0.022, 18, 32, g1, g2);

    const stretchEnergy = (dx1: number, dy1: number, dz1: number, dx2: number, dy2: number, dz2: number) =>
      computeStretchingEnergyAndGrad(
        ax + dx1, ay + dy1, az + dz1,
        bx + dx2, by + dy2, bz + dz2,
        dm00, dm10, dm01, dm11, 0.022, 18, 32,
      );
    const fd1x = (stretchEnergy(eps, 0, 0, 0, 0, 0) - stretchEnergy(-eps, 0, 0, 0, 0, 0)) / (2 * eps);
    const fd1y = (stretchEnergy(0, eps, 0, 0, 0, 0) - stretchEnergy(0, -eps, 0, 0, 0, 0)) / (2 * eps);
    const fd2z = (stretchEnergy(0, 0, 0, 0, 0, eps) - stretchEnergy(0, 0, 0, 0, 0, -eps)) / (2 * eps);
    expect(g1.x).toBeCloseTo(fd1x, 2);
    expect(g1.y).toBeCloseTo(fd1y, 2);
    expect(g2.z).toBeCloseTo(fd2z, 2);

    // 2. Dihedral bending gradient wrt all 4 hinge vertices
    const pts = [
      0.0, 0.0, 0.12,
      0.14, 0.06, -0.10,
      0.0, 0.11, 0.0,
      0.16, 0.09, 0.0,
    ];
    const bGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
    ];
    computeBendingEnergyAndGrad(
      pts[0], pts[1], pts[2],
      pts[3], pts[4], pts[5],
      pts[6], pts[7], pts[8],
      pts[9], pts[10], pts[11],
      0.05,
      bGrads,
    );
    for (let vi = 0; vi < 4; vi++) {
      for (let axis = 0; axis < 3; axis++) {
        const idx = vi * 3 + axis;
        const p = [...pts];
        const m = [...pts];
        p[idx] += eps;
        m[idx] -= eps;
        const ep = computeBendingEnergyAndGrad(
          p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11], 0.05,
        );
        const em = computeBendingEnergyAndGrad(
          m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0.05,
        );
        const fd = (ep - em) / (2 * eps);
        const ana = axis === 0 ? bGrads[vi].x : axis === 1 ? bGrads[vi].y : bGrads[vi].z;
        expect(ana).toBeCloseTo(fd, 3);
      }
    }

    // 3. Contact barrier & smoothed Coulomb friction gradients
    const { energy: c0, load } = computeContactPotential(0.008, 0.015, 1200);
    const { energy: cPlus } = computeContactPotential(0.008 + eps, 0.015, 1200);
    const { energy: cMinus } = computeContactPotential(0.008 - eps, 0.015, 1200);
    expect(c0).toBeGreaterThan(0);
    expect(-load).toBeCloseTo((cPlus - cMinus) / (2 * eps), 2);

    const fg: Vec3Out = { x: 0, y: 0, z: 0 };
    computeFrictionWork(0.0012, -0.0005, 0.0003, 0, 1, 0, 0.55 * load, 0.002, fg);
    const fPlusX = computeFrictionWork(0.0012 + eps, -0.0005, 0.0003, 0, 1, 0, 0.55 * load, 0.002, { x: 0, y: 0, z: 0 });
    const fMinusX = computeFrictionWork(0.0012 - eps, -0.0005, 0.0003, 0, 1, 0, 0.55 * load, 0.002, { x: 0, y: 0, z: 0 });
    expect(fg.x).toBeCloseTo((fPlusX - fMinusX) / (2 * eps), 2);
  });

  it('reduces implicit Euler potential cleanly over 5 GNN iterations on a 4x4 pinned sheet', () => {
    const weights = loadDiskWeights();
    const rows = 4;
    const cols = 4;
    const rest = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 3;
        rest[i] = (c - 1.5) * 0.1;
        rest[i + 1] = 1.2 - r * 0.02;
        rest[i + 2] = -0.15 - r * 0.1;
      }
    }

    const panel: ClothPanel = {
      kind: 'cape',
      rows,
      cols,
      wrap: false,
      rest,
      pins: [
        { index: 0, bone: 'chest' },
        { index: 1, bone: 'chest' },
        { index: 2, bone: 'chest' },
        { index: 3, bone: 'chest' },
      ],
      slack: 1.0,
      bend: 0.2,
      colliders: [],
    };
    const pinMask = new Uint8Array(rows * cols);
    for (let c = 0; c < cols; c++) pinMask[c] = 1;

    const topo = buildNedoClothTopology(panel, rest, pinMask);
    const state = createNedoCpuState(rest);
    const pinTargets = new Float32Array(rest);

    const dt = 1 / 120;
    const initialEnergy = evaluateNedoGradientCpu(
      topo, state.candidate, state.inertial, state.positions, dt, 9.81, 1.0, state.gradient,
    );

    let lastEnergy = initialEnergy;
    for (let iter = 0; iter < 5; iter++) {
      evaluateNedoGradientCpu(
        topo, state.candidate, state.inertial, state.positions, dt, 9.81, 1.0, state.gradient,
      );
      stepNedoGnnCpu(topo, weights, state, pinTargets);
      lastEnergy = evaluateNedoGradientCpu(
        topo, state.candidate, state.inertial, state.positions, dt, 9.81, 1.0, state.gradient,
      );
    }

    expect(Number.isFinite(lastEnergy)).toBe(true);
    expect(lastEnergy).toBeLessThan(initialEnergy);
    for (let c = 0; c < cols * 3; c++) {
      expect(state.candidate[c]).toBeCloseTo(pinTargets[c], 6);
    }
    for (let i = 0; i < state.candidate.length; i++) {
      expect(Number.isFinite(state.candidate[i])).toBe(true);
    }
  });

  it('builds arbitrary welded mesh topology and enforces Chaos-style max-distance skin tethers', () => {
    const weights = loadDiskWeights();
    // 2-triangle quad in XY where bottom two vertices have strong tether (tether = 0.8 -> maxDist ~ 0.0392 m)
    const rest = new Float32Array([
      0.0, 1.0, 0.0,
      0.1, 1.0, 0.0,
      0.0, 0.9, 0.0,
      0.1, 0.9, 0.0,
    ]);
    const faces = new Uint32Array([0, 2, 3, 0, 3, 1]);
    const pinMask = new Uint8Array([1, 1, 0, 0]);
    const tetherWeights = new Float32Array([0, 0, 0.8, 0.8]);

    const topo = buildNedoMeshTopology(4, faces, rest, pinMask, undefined, tetherWeights);
    expect(topo.faceCount).toBe(2);
    expect(topo.hingeCount).toBe(1);
    expect(topo.tetherFixed[0]).toBe(0);
    expect(topo.tetherFixed[2]).toBe(Math.round(0.8 * 65535));

    const state = createNedoCpuState(rest);
    const pinTargets = new Float32Array(rest);
    // Pull free vertices 2 and 3 far away (+0.5 m on Y) to verify max-distance leash clamp.
    state.candidate[2 * 3 + 1] -= 0.5;
    state.candidate[3 * 3 + 1] -= 0.5;
    state.inertial.set(state.candidate);
    evaluateNedoGradientCpu(topo, state.candidate, state.inertial, state.positions, 1 / 60, 9.81, 1.0, state.gradient);
    stepNedoGnnCpu(topo, weights, state, pinTargets);

    const maxDist = 0.14 + (0.014 - 0.14) * (topo.tetherFixed[2] / 65535.0);
    const d2 = Math.hypot(
      state.candidate[2 * 3] - pinTargets[2 * 3],
      state.candidate[2 * 3 + 1] - pinTargets[2 * 3 + 1],
      state.candidate[2 * 3 + 2] - pinTargets[2 * 3 + 2],
    );
    expect(d2).toBeLessThanOrEqual(maxDist + 1e-5);
  });

  it('tracks translating character velocity via relative damping and prevents floor bounce', async () => {
    const weights = loadDiskWeights();
    // Single 1x1 triangle quad hovering just above the floor, top edge pinned & moving +2.0 m/s on Z.
    const rest = new Float32Array([
      0.0, 0.20, 0.0,
      0.1, 0.20, 0.0,
      0.0, 0.02, 0.0,
      0.1, 0.02, 0.0,
    ]);
    const faces = new Uint32Array([0, 2, 3, 0, 3, 1]);
    const pinMask = new Uint8Array([1, 1, 0, 0]);
    const topo = buildNedoMeshTopology(4, faces, rest, pinMask);
    const solver = new NedoWebGpuSolver(topo, rest, pinMask);
    await solver.init(Promise.resolve(weights));

    const extWalk: NedoExternalForces = {
      windX: 0,
      windY: 0,
      windZ: 0,
      grabActive: false,
      grabAnchorX: 0,
      grabAnchorY: 0,
      grabAnchorZ: 0,
      grabTargetX: 0,
      grabTargetY: 0,
      grabTargetZ: 0,
      grabRadius: 0.25,
      grabStiffness: 0,
      refVelX: 0,
      refVelY: 0,
      refVelZ: 2.0,
      airDrag: 0.45,
    };

    // Sync free vertices to floor touch and confirm stepping never launches bottom hem upward.
    const synced = new Float32Array(rest);
    synced[2 * 3 + 1] = 0.015;
    synced[3 * 3 + 1] = 0.015;
    solver.syncPositionsFromCpu(synced);

    const pins = new Float32Array(rest);
    const dt = 1 / 60;
    for (let step = 0; step < 10; step++) {
      pins[0 * 3 + 2] += 2.0 * dt;
      pins[1 * 3 + 2] += 2.0 * dt;
      solver.stepFrame(dt, 9.81, 2.2, 1.0, pins, extWalk);
    }

    const pos = solver.getLatestPositions();
    // Bottom vertices must stay grounded (no upward J-hook scoop above starting 0.20 m collar).
    expect(pos[2 * 3 + 1]).toBeGreaterThanOrEqual(0.015);
    expect(pos[2 * 3 + 1]).toBeLessThan(0.12);
    // Hem should travel forward with the character rather than stalling at Z = 0.
    expect(pos[2 * 3 + 2]).toBeGreaterThan(0.05);
    expect(Number.isFinite(pos[2 * 3 + 2])).toBe(true);
    solver.dispose();
  });

  it('supports co-moving localFrame integration with physical world-air drag', async () => {
    const weights = loadDiskWeights();
    const rest = new Float32Array([
      0.0, 1.0, 0.0,
      0.1, 1.0, 0.0,
      0.0, 0.7, 0.0,
      0.1, 0.7, 0.0,
    ]);
    const faces = new Uint32Array([0, 2, 3, 0, 3, 1]);
    const pinMask = new Uint8Array([1, 1, 0, 0]);
    const topo = buildNedoMeshTopology(4, faces, rest, pinMask);
    const solver = new NedoWebGpuSolver(topo, rest, pinMask);
    await solver.init(Promise.resolve(weights));

    const extLocalWalk: NedoExternalForces = {
      windX: 0,
      windY: 0,
      windZ: 0,
      grabActive: false,
      grabAnchorX: 0,
      grabAnchorY: 0,
      grabAnchorZ: 0,
      grabTargetX: 0,
      grabTargetY: 0,
      grabTargetZ: 0,
      grabRadius: 0.25,
      grabStiffness: 0,
      refVelX: 0,
      refVelY: 0,
      refVelZ: 2.0,
      airDrag: 1.4,
      localFrame: true,
    };

    const current = new Float32Array(rest);
    const dt = 1 / 60;
    for (let step = 0; step < 8; step++) {
      // Advance pinned and free vertices cleanly into the moving frame like NedoClothGarment.
      for (let v = 0; v < 4; v++) current[v * 3 + 2] += 2.0 * dt;
      solver.syncPositionsFromCpu(current);
      solver.stepFrame(dt, 9.81, 2.2, 1.0, current, extLocalWalk);
      current.set(solver.getLatestPositions());
    }

    const freeDz = current[2 * 3 + 2] - current[0 * 3 + 2];
    expect(Number.isFinite(freeDz)).toBe(true);
    // Air drag from moving through still air should gently trail the free hem backward (< 0).
    expect(freeDz).toBeLessThan(0.01);
    expect(freeDz).toBeGreaterThan(-0.25);
    solver.dispose();
  });

  it('samples analytical 3D signed distance & unit outward normals accurately via sampleLiveSdfGridCpu', () => {
    const nx = 32;
    const ny = 32;
    const nz = 32;
    const gMin = -0.5;
    const span = 1.0;
    const step = span / nx;
    const inv = nx / span;
    const radius = 0.25;
    const grid = new Float32Array(nx * ny * nz);

    let idx = 0;
    for (let z = 0; z < nz; z++) {
      const pz = gMin + (z + 0.5) * step;
      for (let y = 0; y < ny; y++) {
        const py = gMin + (y + 0.5) * step;
        for (let x = 0; x < nx; x++) {
          const px = gMin + (x + 0.5) * step;
          grid[idx++] = Math.hypot(px, py, pz) - radius;
        }
      }
    }

    const out4 = new Float32Array(4);
    // Point outside along +Z: expected dist = +0.05, normal ~ (0, 0, +1).
    expect(sampleLiveSdfGridCpu(grid, nx, ny, nz, gMin, gMin, gMin, inv, inv, inv, 0, 0, 0.30, out4)).toBe(true);
    expect(out4[0]).toBeCloseTo(0.05, 2);
    expect(out4[1]).toBeCloseTo(0, 2);
    expect(out4[2]).toBeCloseTo(0, 2);
    expect(out4[3]).toBeCloseTo(1, 2);

    // Point inside along +X: expected dist = -0.10, normal ~ (+1, 0, 0).
    expect(sampleLiveSdfGridCpu(grid, nx, ny, nz, gMin, gMin, gMin, inv, inv, inv, 0.15, 0, 0, out4)).toBe(true);
    expect(out4[0]).toBeCloseTo(-0.10, 2);
    expect(out4[1]).toBeCloseTo(1, 2);

    // Out-of-bounds query near grid wall safely returns false.
    expect(sampleLiveSdfGridCpu(grid, nx, ny, nz, gMin, gMin, gMin, inv, inv, inv, -0.49, 0, 0, out4)).toBe(false);
  });

  it('enforces UE5 Chaos-style per-vertex backstop normal half-space and maxDist bounds', async () => {
    const weights = loadDiskWeights();
    // Vertical quad: top edge pinned at y = 1.0, bottom free vertices pulled toward -Z / downward.
    const rest = new Float32Array([
      0.0, 1.0, 0.0,
      0.1, 1.0, 0.0,
      0.0, 0.8, 0.0,
      0.1, 0.8, 0.0,
    ]);
    const faces = new Uint32Array([0, 2, 3, 0, 3, 1]);
    const pinMask = new Uint8Array([1, 1, 0, 0]);
    const topo = buildNedoMeshTopology(4, faces, rest, pinMask);
    const solver = new NedoWebGpuSolver(topo, rest, pinMask);
    await solver.init(Promise.resolve(weights));

    // Configure vertex 2 with a backstop wall facing +Z (`backOff = +0.005 m`) and vertex 3 with tight `maxDist = 0.012 m`.
    const backstop = solver.getBackstopBuffer();
    backstop[2 * 8 + 0] = rest[2 * 3 + 0];
    backstop[2 * 8 + 1] = rest[2 * 3 + 1];
    backstop[2 * 8 + 2] = rest[2 * 3 + 2];
    backstop[2 * 8 + 3] = 0.005;
    backstop[2 * 8 + 4] = 0;
    backstop[2 * 8 + 5] = 0;
    backstop[2 * 8 + 6] = 1;
    backstop[2 * 8 + 7] = 0.04;

    backstop[3 * 8 + 0] = rest[3 * 3 + 0];
    backstop[3 * 8 + 1] = rest[3 * 3 + 1];
    backstop[3 * 8 + 2] = rest[3 * 3 + 2];
    backstop[3 * 8 + 3] = 0;
    backstop[3 * 8 + 4] = 0;
    backstop[3 * 8 + 5] = 0;
    backstop[3 * 8 + 6] = 0;
    backstop[3 * 8 + 7] = 0.012;

    // Push vertex 2 behind the backstop (`z = -0.02`) and vertex 3 far past maxDist (`y = 0.60`).
    const badStart = new Float32Array(rest);
    badStart[2 * 3 + 2] = -0.02;
    badStart[3 * 3 + 1] = 0.60;
    solver.syncPositionsFromCpu(badStart);

    const extWindBack: NedoExternalForces = {
      windX: 0,
      windY: 0,
      windZ: -8.0,
      grabActive: false,
      grabAnchorX: 0,
      grabAnchorY: 0,
      grabAnchorZ: 0,
      grabTargetX: 0,
      grabTargetY: 0,
      grabTargetZ: 0,
      grabRadius: 0.25,
      grabStiffness: 0,
      airDrag: 1.5,
      localFrame: true,
    };

    for (let s = 0; s < 5; s++) {
      solver.stepFrame(1 / 60, 9.81, 2.0, 1.0, rest, extWindBack);
    }

    const pos = solver.getLatestPositions();
    // Vertex 2 cannot cross behind `z = +0.005` despite strong -Z wind.
    expect(pos[2 * 3 + 2]).toBeGreaterThanOrEqual(0.005 - 1e-4);
    // Vertex 3 stays within `0.012 m` of its skinned reference despite gravity.
    const dist3 = Math.hypot(pos[3 * 3] - rest[3 * 3], pos[3 * 3 + 1] - rest[3 * 3 + 1], pos[3 * 3 + 2] - rest[3 * 3 + 2]);
    expect(dist3).toBeLessThanOrEqual(0.012 + 1e-4);
    solver.dispose();
  });
});
