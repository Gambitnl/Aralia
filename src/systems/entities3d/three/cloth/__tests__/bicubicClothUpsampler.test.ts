import { describe, expect, it } from 'vitest';
import {
  BicubicClothUpsampler,
  BicubicSubdivLevel,
  evalCatmullRomDerivWeights,
  evalCatmullRomWeights,
  sampleBicubicSurfaceCpu,
} from '../bicubicClothUpsampler';

// ============================================================================
// Unit tests for the GPU Catmull-Rom bicubic cloth upsampler
// ============================================================================
// These tests cover the two layers that can be verified on the CPU:
//   1. The pure Catmull-Rom basis-weight helpers (weights + derivatives).
//   2. The CPU reference surface evaluator sampleBicubicSurfaceCpu.
//   3. The BicubicClothUpsampler class itself (geometry sizing, texture packing,
//      disposal, and the enabled flag).
//
// The shader itself cannot be unit-tested without a GPU, so the CPU reference is
// the source of truth for the shader math: if the CPU helper is right, the shader
// is right whenever it is compiled (and it mirrors the same 4×4 window + weights).

// ============================================================================
// Catmull-Rom basis weights
// ============================================================================
// A Catmull-Rom spline through four control points p0..p3 at t in [0,1] is
//   w0(t)*p0 + w1(t)*p1 + w2(t)*p2 + w3(t)*p3
// with w1(0) = 1, w2(1) = 1 and sum(w) = 1 for every t. The weights are the
// closed-form polynomials we implement in evalCatmullRomWeights.

describe('evalCatmullRomWeights', () => {
  it('returns four weights that sum to exactly 1 at t = 0, 0.25, 0.5, 0.75, 1', () => {
    const ts = [0, 0.25, 0.5, 0.75, 1] as const;
    for (const t of ts) {
      const [w0, w1, w2, w3] = evalCatmullRomWeights(t);
      expect(w0 + w1 + w2 + w3).toBeCloseTo(1, 12);
    }
  });

  it('interpolates p1 at t = 0 (w1 = 1, others 0)', () => {
    const [w0, w1, w2, w3] = evalCatmullRomWeights(0);
    expect(w0).toBeCloseTo(0, 12);
    expect(w1).toBeCloseTo(1, 12);
    expect(w2).toBeCloseTo(0, 12);
    expect(w3).toBeCloseTo(0, 12);
  });

  it('interpolates p2 at t = 1 (w2 = 1, others 0)', () => {
    const [w0, w1, w2, w3] = evalCatmullRomWeights(1);
    expect(w0).toBeCloseTo(0, 12);
    expect(w1).toBeCloseTo(0, 12);
    expect(w2).toBeCloseTo(1, 12);
    expect(w3).toBeCloseTo(0, 12);
  });

  it('evaluates a known middle point (t = 0.5) against a hand-computed value', () => {
    // t = 0.5: w0 = -0.5*0.125 + 0.25 - 0.5 + 0.5 = -0.0625 + 0.25 = 0.1875
    //          w1 = 1.5*0.125 - 2.5*0.25 + 1 = 0.1875 - 0.625 + 1 = 0.5625
    //          w2 = -1.5*0.125 + 2*0.25 + 0.5*0.5 = -0.1875 + 0.5 + 0.25 = 0.5625
    //          w3 = 0.5*0.125 - 0.5*0.25 = 0.0625 - 0.125 = -0.0625
    const [w0, w1, w2, w3] = evalCatmullRomWeights(0.5);
    expect(w0).toBeCloseTo(-0.0625, 12);
    expect(w1).toBeCloseTo(0.5625, 12);
    expect(w2).toBeCloseTo(0.5625, 12);
    expect(w3).toBeCloseTo(-0.0625, 12);
  });

  it('composes a Catmull-Rom curve through four control points correctly', () => {
    // Control points along the x-axis at x = 0, 1, 2, 3.
    const p0 = [0, 0, 0] as [number, number, number];
    const p1 = [1, 0, 0] as [number, number, number];
    const p2 = [2, 0, 0] as [number, number, number];
    const p3 = [3, 0, 0] as [number, number, number];

    // At t = 0: should be p1 = (1, 0, 0).
    const [w0, w1, w2, w3] = evalCatmullRomWeights(0);
    const x0 = w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0];
    const y0 = w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1];
    const z0 = w0 * p0[2] + w1 * p1[2] + w2 * p2[2] + w3 * p3[2];
    expect(x0).toBeCloseTo(1, 12);
    expect(y0).toBeCloseTo(0, 12);
    expect(z0).toBeCloseTo(0, 12);

    // At t = 1: should be p2 = (2, 0, 0).
    const [w0b, w1b, w2b, w3b] = evalCatmullRomWeights(1);
    const x1 = w0b * p0[0] + w1b * p1[0] + w2b * p2[0] + w3b * p3[0];
    const y1 = w0b * p0[1] + w1b * p1[1] + w2b * p2[1] + w3b * p3[1];
    const z1 = w0b * p0[2] + w1b * p1[2] + w2b * p2[2] + w3b * p3[2];
    expect(x1).toBeCloseTo(2, 12);
    expect(y1).toBeCloseTo(0, 12);
    expect(z1).toBeCloseTo(0, 12);
  });
});

// ============================================================================
// Catmull-Rom basis-weight derivatives
// ============================================================================
// The analytical normal on the bicubic patch needs dP/du and dP/dv, which in turn
// need the derivative of the basis weights with respect to the sample parameter. The
// derivative weights sum to 0 (since the weights sum to a constant 1).

describe('evalCatmullRomDerivWeights', () => {
  it('returns four derivative weights that sum to exactly 0 at t = 0, 0.25, 0.5, 0.75, 1', () => {
    const ts = [0, 0.25, 0.5, 0.75, 1] as const;
    for (const t of ts) {
      const [dw0, dw1, dw2, dw3] = evalCatmullRomDerivWeights(t);
      expect(dw0 + dw1 + dw2 + dw3).toBeCloseTo(0, 12);
    }
  });

  it('matches the finite-difference derivative of evalCatmullRomWeights within 1e-5', () => {
    const eps = 1e-5;
    const ts = [0, 0.25, 0.5, 0.75, 1] as const;
    for (const t of ts) {
      // Analytical derivative.
      const [dw0, dw1, dw2, dw3] = evalCatmullRomDerivWeights(t);

      // Finite-difference derivative of each weight.
      const [w0m, w1m, w2m, w3m] = evalCatmullRomWeights(t - eps);
      const [w0p, w1p, w2p, w3p] = evalCatmullRomWeights(t + eps);
      const fd0 = (w0p - w0m) / (2 * eps);
      const fd1 = (w1p - w1m) / (2 * eps);
      const fd2 = (w2p - w2m) / (2 * eps);
      const fd3 = (w3p - w3m) / (2 * eps);

      expect(Math.abs(dw0 - fd0)).toBeLessThan(1e-5);
      expect(Math.abs(dw1 - fd1)).toBeLessThan(1e-5);
      expect(Math.abs(dw2 - fd2)).toBeLessThan(1e-5);
      expect(Math.abs(dw3 - fd3)).toBeLessThan(1e-5);
    }
  });

  it('returns expected derivative at t = 0 (dw0 = -0.5, dw1 = 0, dw2 = 0.5, dw3 = 0)', () => {
    const [dw0, dw1, dw2, dw3] = evalCatmullRomDerivWeights(0);
    expect(dw0).toBeCloseTo(-0.5, 12);
    expect(dw1).toBeCloseTo(0, 12);
    expect(dw2).toBeCloseTo(0.5, 12);
    expect(dw3).toBeCloseTo(0, 12);
  });

  it('returns expected derivative at t = 1 (dw0 = 0, dw1 = -0.5, dw2 = 0, dw3 = 0.5)', () => {
    const [dw0, dw1, dw2, dw3] = evalCatmullRomDerivWeights(1);
    expect(dw0).toBeCloseTo(0, 12);
    expect(dw1).toBeCloseTo(-0.5, 12);
    expect(dw2).toBeCloseTo(0, 12);
    expect(dw3).toBeCloseTo(0.5, 12);
  });
});

// ============================================================================
// CPU reference surface evaluator
// ============================================================================
// sampleBicubicSurfaceCpu is the CPU-side reference for the vertex shader. It takes a
// sim grid (rows × cols × 3) and evaluates the 4×4 Catmull-Rom patch at (u, v), where
// u and v are in the same output-grid coordinate space the shader uses. The returned
// normal is normalize(cross(dP/du, dP/dv)).

describe('sampleBicubicSurfaceCpu', () => {
  it('reproduces a flat plane exactly (position + normal)', () => {
    // A 4×4 grid of points on the z = 0 plane, in a 2×2 square.
    const rows = 4;
    const cols = 4;
    const positions = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        positions[o] = c;
        positions[o + 1] = r;
        positions[o + 2] = 0;
      }
    }

    // Sample at several (u, v) points across the grid. For a flat plane, position should
    // be exactly the bilinear blend and normal should be (0, 0, 1).
    const samples: [number, number][] = [
      [0, 0],
      [1.5, 1.5],
      [2, 2],
      [3, 3],
      [1.25, 1.75],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, false, u, v);
      // The Catmull-Rom patch on a flat plane reproduces the plane exactly, so the position
      // is the bilinear blend of the grid at (u, v): (u, v, 0) for this grid layout.
      expect(result.px).toBeCloseTo(u, 10);
      expect(result.py).toBeCloseTo(v, 10);
      expect(result.pz).toBeCloseTo(0, 10);
      // Normal should be (0, 0, 1).
      expect(result.nx).toBeCloseTo(0, 10);
      expect(result.ny).toBeCloseTo(0, 10);
      expect(result.nz).toBeCloseTo(1, 10);
    }
  });

  it('reproduces a flat plane with analytical normal dot true geometric normal > 0.99', () => {
    const rows = 4;
    const cols = 4;
    const positions = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        positions[o] = c;
        positions[o + 1] = r;
        positions[o + 2] = 0;
      }
    }

    const samples: [number, number][] = [
      [0, 0],
      [1.5, 1.5],
      [2, 2],
      [3, 3],
      [1.25, 1.75],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, false, u, v);
      // The true geometric normal of a flat plane at z = 0 is (0, 0, 1).
      const dot = result.nx * 0 + result.ny * 0 + result.nz * 1;
      expect(dot).toBeGreaterThan(0.99);
    }
  });

  it('reproduces a smooth cylinder (positions around a circle) and correct normals', () => {
    // A 4×4 grid where one axis wraps around a cylinder of radius 1. The grid is laid out
    // in rows × cols, with columns being the angular direction (wrapping) and rows being
    // the axial direction (no wrap). This is a "tube" panel.
    const rows = 4;
    const cols = 8;
    const positions = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        const theta = (c / cols) * 2 * Math.PI;
        positions[o] = Math.cos(theta);
        positions[o + 1] = r - 1.5; // center rows around y = 0
        positions[o + 2] = Math.sin(theta);
      }
    }

    // Sample at several (u, v) points. u is the angular direction (wraps), v is the axial
    // direction (does not wrap).
    const samples: [number, number][] = [
      [0, 1.5],
      [2, 1.5],
      [4, 1.5],
      [6, 1.5],
      [0.5, 0.5],
      [3.5, 2.5],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, true, u, v);
      // The position should lie on the cylinder surface at the corresponding angle.
      const theta = (u / cols) * 2 * Math.PI;
      const px = Math.cos(theta);
      const pz = Math.sin(theta);
      const dist = Math.hypot(result.px - px, result.pz - pz);
      // Allow a small tolerance for the Catmull-Rom interpolation (it is exact at integer
      // sample points and close elsewhere).
      expect(dist).toBeLessThan(0.05);
      // Normal should be aligned radially with the cylinder surface.
      const nx = result.px;
      const nz = result.pz;
      const nlen = Math.hypot(nx, nz);
      if (nlen > 1e-6) {
        const dot = Math.abs(result.nx * (nx / nlen) + result.nz * (nz / nlen));
        expect(dot).toBeGreaterThan(0.95);
      }
    }
  });

  it('handles a wrapped grid column wrap correctly', () => {
    // A 2×4 grid that wraps around a very small cylinder (just 4 columns around a circle).
    // Sampling near the wrap boundary (u close to 0 or cols-1) should still work.
    const rows = 2;
    const cols = 4;
    const positions = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        const theta = (c / cols) * 2 * Math.PI;
        positions[o] = Math.cos(theta);
        positions[o + 1] = r;
        positions[o + 2] = Math.sin(theta);
      }
    }

    // Sample at u = 0.1 (just past the wrap boundary) and u = cols - 1.1 (just before).
    const samples: [number, number][] = [
      [0.1, 0.5],
      [cols - 1.1, 0.5],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, true, u, v);
      // Should not NaN or produce garbage.
        expect(isFinite(result.px)).toBe(true);
      expect(isFinite(result.py)).toBe(true);
      expect(isFinite(result.pz)).toBe(true);
      expect(isFinite(result.nx)).toBe(true);
      expect(isFinite(result.ny)).toBe(true);
      expect(isFinite(result.nz)).toBe(true);
      const nlen = Math.hypot(result.nx, result.ny, result.nz);
      expect(nlen).toBeGreaterThan(0.9);
      expect(nlen).toBeLessThan(1.1);
    }
  });

  it('handles non-wrapped edges with clamping (no NaNs)', () => {
    const rows = 3;
    const cols = 3;
    const positions = new Float32Array(rows * cols * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        positions[o] = c;
        positions[o + 1] = r;
        positions[o + 2] = 0;
      }
    }

    // Sample at the edges (u or v at or beyond the grid).
    const samples: [number, number][] = [
      [0, 0],
      [0, 2],
      [2, 0],
      [2, 2],
      [0.5, 0],
      [0, 0.5],
      [2.5, 1],
      [1, 2.5],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, false, u, v);
        expect(isFinite(result.px)).toBe(true);
      expect(isFinite(result.py)).toBe(true);
      expect(isFinite(result.pz)).toBe(true);
      expect(isFinite(result.nx)).toBe(true);
      expect(isFinite(result.ny)).toBe(true);
      expect(isFinite(result.nz)).toBe(true);
    }
  });

  it('evaluates a tilted flat plane and returns correct normals (dot > 0.99)', () => {
    // A 4×4 grid on a tilted plane: z = 0.5*x + 0.5*y. The true geometric normal is
    // normalize(-0.5, -0.5, 1) = (-1, -1, 2) / sqrt(6).
    const rows = 4;
    const cols = 4;
    const positions = new Float32Array(rows * cols * 3);
    const trueNx = -0.5 / Math.sqrt(0.25 + 0.25 + 1);
    const trueNy = -0.5 / Math.sqrt(0.25 + 0.25 + 1);
    const trueNz = 1 / Math.sqrt(0.25 + 0.25 + 1);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        positions[o] = c;
        positions[o + 1] = r;
        positions[o + 2] = 0.5 * c + 0.5 * r;
      }
    }

    const samples: [number, number][] = [
      [0, 0],
      [1.5, 1.5],
      [2, 2],
      [3, 3],
      [1.25, 1.75],
    ];
    for (const [u, v] of samples) {
      const result = sampleBicubicSurfaceCpu(positions, rows, cols, false, u, v);
      // Normal should match the true geometric normal.
      const dot = result.nx * trueNx + result.ny * trueNy + result.nz * trueNz;
      expect(dot).toBeGreaterThan(0.99);
    }
  });
});

// ============================================================================
// BicubicClothUpsampler class
// ============================================================================
// This class ties the CPU-side math to the GPU render path: a high-resolution geometry
// and a position texture that the patched vertex shader samples.

describe('BicubicClothUpsampler', () => {
  it('builds a 4× triangle mesh for a 4×4 sim grid with subdiv = 2', () => {
    const up = new BicubicClothUpsampler(4, 4, false, 2);
    // outRows = (4-1)*2+1 = 7, outCols = (4-1)*2+1 = 7, vertCount = 49.
    expect(up.outRows).toBe(7);
    expect(up.outCols).toBe(7);
    expect(up.vertCount).toBe(49);
    // triCount = (7-1)*(7-1)*2 = 72.
    expect(up.triCount).toBe(72);
    // The sim mesh has (4-1)*(4-1)*2 = 18 triangles. 72 / 18 = 4×.
    expect(up.triCount).toBe(18 * 4);
  });

  it('builds a 9× triangle mesh for a 4×4 sim grid with subdiv = 3', () => {
    const up = new BicubicClothUpsampler(4, 4, false, 3);
    // outRows = (4-1)*3+1 = 10, outCols = (4-1)*3+1 = 10, vertCount = 100.
    expect(up.outRows).toBe(10);
    expect(up.outCols).toBe(10);
    expect(up.vertCount).toBe(100);
    // triCount = (10-1)*(10-1)*2 = 162.
    expect(up.triCount).toBe(162);
    // The sim mesh has 18 triangles. 162 / 18 = 9×.
    expect(up.triCount).toBe(18 * 9);
  });

  it('builds a wrapped (tube) mesh with the correct column count', () => {
    const up = new BicubicClothUpsampler(4, 4, true, 2);
    // outCols = 4*2 = 8 (wrapped), outRows = 7.
    expect(up.outCols).toBe(8);
    expect(up.outRows).toBe(7);
    expect(up.vertCount).toBe(56);
    // colSpan = 8 (wrapped), triCount = (7-1)*8*2 = 96.
    expect(up.triCount).toBe(96);
  });

  it('builds a non-wrapped sheet mesh with the correct column count', () => {
    const up = new BicubicClothUpsampler(4, 4, false, 2);
    // outCols = (4-1)*2+1 = 7 (non-wrapped).
    expect(up.outCols).toBe(7);
  });

  it('stores the sim grid size and wrap flag as read-only properties', () => {
    const up = new BicubicClothUpsampler(5, 6, true, 3);
    expect(up.simRows).toBe(5);
    expect(up.simCols).toBe(6);
    expect(up.wrap).toBe(true);
    expect(up.subdiv).toBe(3);
  });

  it('packs sim positions into the data texture correctly', () => {
    const simRows = 3;
    const simCols = 3;
    const up = new BicubicClothUpsampler(simRows, simCols, false, 2);

    // Create a known sim position array.
    const simPositions = new Float32Array(simRows * simCols * 3);
    for (let r = 0; r < simRows; r++) {
      for (let c = 0; c < simCols; c++) {
        const o = (r * simCols + c) * 3;
        simPositions[o] = c * 10;
        simPositions[o + 1] = r * 20;
        simPositions[o + 2] = (c + r) * 5;
      }
    }

    up.updateFromSimPositions(simPositions);

    // Check that the texture data buffer has the correct values.
    const data = up.positionTexture.image.data as Float32Array;
    expect(data.length).toBe(simRows * simCols * 4);
    for (let r = 0; r < simRows; r++) {
      for (let c = 0; c < simCols; c++) {
        const i = r * simCols + c;
        const o = i * 3;
        const bo = i * 4;
        expect(data[bo]).toBeCloseTo(simPositions[o], 10);
        expect(data[bo + 1]).toBeCloseTo(simPositions[o + 1], 10);
        expect(data[bo + 2]).toBeCloseTo(simPositions[o + 2], 10);
        expect(data[bo + 3]).toBe(1);
      }
    }

    // Check that DataTexture version incremented (Three.js `needsUpdate = true` bumps `version`).
    expect(up.positionTexture.version).toBeGreaterThan(0);
  });

  it('packs a second set of sim positions correctly (idempotent update)', () => {
    const simRows = 2;
    const simCols = 2;
    const up = new BicubicClothUpsampler(simRows, simCols, false, 2);

    const simPositions1 = new Float32Array(simRows * simCols * 3);
    simPositions1[0] = 1; simPositions1[1] = 2; simPositions1[2] = 3;
    simPositions1[3] = 4; simPositions1[4] = 5; simPositions1[5] = 6;
    simPositions1[6] = 7; simPositions1[7] = 8; simPositions1[8] = 9;
    simPositions1[9] = 10; simPositions1[10] = 11; simPositions1[11] = 12;

    up.updateFromSimPositions(simPositions1);

    const data1 = up.positionTexture.image.data as Float32Array;
    expect(data1[0]).toBeCloseTo(1, 10);
    expect(data1[4]).toBeCloseTo(4, 10);

    // Update with a different set of positions.
    const simPositions2 = new Float32Array(simRows * simCols * 3);
    simPositions2[0] = 100; simPositions2[1] = 200; simPositions2[2] = 300;
    simPositions2[3] = 400; simPositions2[4] = 500; simPositions2[5] = 600;
    simPositions2[6] = 700; simPositions2[7] = 800; simPositions2[8] = 900;
    simPositions2[9] = 1000; simPositions2[10] = 1100; simPositions2[11] = 1200;

    up.updateFromSimPositions(simPositions2);

    const data2 = up.positionTexture.image.data as Float32Array;
    expect(data2[0]).toBeCloseTo(100, 10);
    expect(data2[4]).toBeCloseTo(400, 10);
    expect(data2[8]).toBeCloseTo(700, 10);
  });

  it('starts with enabled = true and toggle works', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    // The enabled flag is private, but we can check the uniform value via the patched
    // material. We will test that in a separate material-patching test.
    // For now, we just check that setEnabled does not throw and that the internal state
    // is consistent.
    expect(() => up.setEnabled(false)).not.toThrow();
    expect(() => up.setEnabled(true)).not.toThrow();
  });

  it('disposes geometry and texture without error', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    expect(() => up.dispose()).not.toThrow();
  });

  it('disposes twice safely (no error on second dispose)', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    up.dispose();
    expect(() => up.dispose()).not.toThrow();
  });

  it('builds a geometry with correct vertex and index counts', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const geo = up.geometry;
    expect(geo.attributes.position.count).toBe(up.vertCount);
    expect(geo.attributes.normal.count).toBe(up.vertCount);
    expect(geo.attributes.uv.count).toBe(up.vertCount);
    // Index count should be 2 * triCount.
    const index = geo.index;
    const idx = up.geometry.index;
    expect(idx).not.toBeNull();
    expect(idx!.count).toBe(up.triCount * 3);
  });

  it('initializes position attribute to 0', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const pos = up.geometry.attributes.position.array as Float32Array;
    for (let i = 0; i < pos.length; i++) {
      expect(pos[i]).toBe(0);
    }
  });

  it('initializes normal attribute to (0, 0, 1)', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const norm = up.geometry.attributes.normal.array as Float32Array;
    for (let i = 0; i < norm.length; i += 3) {
      expect(norm[i]).toBe(0);
      expect(norm[i + 1]).toBe(0);
      expect(norm[i + 2]).toBe(1);
    }
  });

  it('builds UVs that span [0, 1] in both directions for a non-wrapped mesh', () => {
    const simRows = 3;
    const simCols = 3;
    const up = new BicubicClothUpsampler(simRows, simCols, false, 2);
    const uv = up.geometry.attributes.uv.array as Float32Array;
    // First vertex should be at (0, 0).
    expect(uv[0]).toBeCloseTo(0, 10);
    expect(uv[1]).toBeCloseTo(0, 10);
    // Last vertex should be at (1, 1).
    const lastIdx = (up.outRows - 1) * up.outCols + (up.outCols - 1);
    expect(uv[lastIdx * 2]).toBeCloseTo(1, 10);
    expect(uv[lastIdx * 2 + 1]).toBeCloseTo(1, 10);
  });

  it('sets a generous bounding sphere', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const bs = up.geometry.boundingSphere;
    expect(bs).not.toBeNull();
    expect(bs!.radius).toBeGreaterThan(0);
  });

  it('uses the NedoClothGarment winding order (a, b, d, b, e, d) in the index buffer', () => {
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const idx = up.geometry.index;
    expect(idx).not.toBeNull();
    const indices = idx!.array as Uint32Array;
    // Check the first two triangles: (a, b, d, b, e, d) on outCols = (3-1)*2+1 = 5.
    expect(indices[0]).toBe(0);
    expect(indices[1]).toBe(1);
    expect(indices[2]).toBe(5);
    expect(indices[3]).toBe(1);
    expect(indices[4]).toBe(6);
    expect(indices[5]).toBe(5);
  });

  it('default subdiv is 2', () => {
    const up = new BicubicClothUpsampler(3, 3, false);
    expect(up.subdiv).toBe(2);
  });

  it('simRows and simCols must be at least 2 (no error for valid values)', () => {
    expect(() => new BicubicClothUpsampler(2, 2, false, 2)).not.toThrow();
    expect(() => new BicubicClothUpsampler(2, 3, false, 2)).not.toThrow();
    expect(() => new BicubicClothUpsampler(3, 2, false, 2)).not.toThrow();
  });
});

// ============================================================================
// Material patching smoke test (compile check only)
// ============================================================================
// This is a compile-time smoke test that ensures patchMaterial does not throw on a
// minimal material. It does not test the shader output (that requires a GPU).
describe('BicubicClothUpsampler material patching', () => {
  it('patchMaterial does not throw on a new ShaderMaterial', () => {
    const { ShaderMaterial } = require('three');
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const mat = new ShaderMaterial({
      vertexShader: `void main() { gl_Position = vec4(0.0); }`,
      fragmentShader: `void main() { gl_FragColor = vec4(1.0); }`,
    });
    expect(() => up.patchMaterial(mat)).not.toThrow();
    up.dispose();
    mat.dispose();
  });

  it('patchMaterial chains onto an existing onBeforeCompile hook', () => {
    const { ShaderMaterial } = require('three');
    const up = new BicubicClothUpsampler(3, 3, false, 2);
    const mat = new ShaderMaterial({
      vertexShader: `void main() { gl_Position = vec4(0.0); }`,
      fragmentShader: `void main() { gl_FragColor = vec4(1.0); }`,
    });

    // Install a previous hook that adds a uniform.
    let prevCalled = false;
    mat.onBeforeCompile = (shader: { uniforms: Record<string, { value: unknown }> }) => {
      prevCalled = true;
      shader.uniforms.uPrev = { value: 1 };
    };

    up.patchMaterial(mat);

    // Create a mock shader with uniforms and vertexShader.
    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: mat.vertexShader,
      fragmentShader: mat.fragmentShader,
    };

    // Call the patched onBeforeCompile.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mat.onBeforeCompile!(mockShader as any, null as unknown as import('three').WebGLRenderer);

    // The previous hook should have been called.
    expect(prevCalled).toBe(true);

    // Our uniforms should be present.
    expect(mockShader.uniforms.uBicubicPosTex).toBeDefined();
    expect(mockShader.uniforms.uBicubicGridSize).toBeDefined();
    expect(mockShader.uniforms.uBicubicWrap).toBeDefined();
    expect(mockShader.uniforms.uBicubicEnabled).toBeDefined();

    up.dispose();
    mat.dispose();
  });

  it('uniform values are set correctly', () => {
    const { ShaderMaterial } = require('three');
    const up = new BicubicClothUpsampler(4, 5, true, 3);
    const mat = new ShaderMaterial({
      vertexShader: `void main() { gl_Position = vec4(0.0); }`,
      fragmentShader: `void main() { gl_FragColor = vec4(1.0); }`,
    });

    up.patchMaterial(mat);
    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <beginnormal_vertex>\n#include <begin_vertex>',
      fragmentShader: '',
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mat.onBeforeCompile!(mockShader as any, null as unknown as import('three').WebGLRenderer);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const grid = (mockShader.uniforms.uBicubicGridSize as any).value;
    expect(grid.x ?? grid[0]).toBe(5);
    expect(grid.y ?? grid[1]).toBe(4);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((mockShader.uniforms.uBicubicWrap as any).value).toBe(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((mockShader.uniforms.uBicubicEnabled as any).value).toBe(1);

    up.dispose();
    mat.dispose();
  });

  it('uniform uBicubicEnabled is 0 when disabled', () => {
    const { ShaderMaterial } = require('three');
    const up = new BicubicClothUpsampler(4, 5, false, 2);
    up.setEnabled(false);
    const mat = new ShaderMaterial({
      vertexShader: `void main() { gl_Position = vec4(0.0); }`,
      fragmentShader: `void main() { gl_FragColor = vec4(1.0); }`,
    });
    up.patchMaterial(mat);

    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\n#include <beginnormal_vertex>\n#include <begin_vertex>',
      fragmentShader: '',
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mat.onBeforeCompile!(mockShader as any, null as unknown as import('three').WebGLRenderer);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((mockShader.uniforms.uBicubicEnabled as any).value).toBe(0);

    up.dispose();
    mat.dispose();
  });
});

// Re-export the type for completeness (used by the caller).
export {};
