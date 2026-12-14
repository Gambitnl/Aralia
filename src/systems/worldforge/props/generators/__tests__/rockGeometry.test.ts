/**
 * @file rockGeometry.test.ts — determinism + sanity for the owned prop
 * geometry generators (world-props slice 1).
 */
import { describe, it, expect, vi } from 'vitest';
import { createRockGeometry } from '../rockGeometry';
import { createLogGeometry } from '../logGeometry';
import { createBushGeometry } from '../bushGeometry';

function positions(geo: { positions: number[] }): Float32Array {
  return new Float32Array(geo.positions);
}

function normals(geo: { normals: number[] }): Float32Array {
  return new Float32Array(geo.normals);
}

describe('owned prop geometry generators', () => {
  it('rock: same seed → byte-identical vertex buffer', () => {
    const a = createRockGeometry(1234);
    const b = createRockGeometry(1234);
    expect(positions(a)).toEqual(positions(b));
    expect(normals(a)).toEqual(normals(b));
  });

  it('rock: different seeds → different shapes', () => {
    const a = positions(createRockGeometry(1));
    const b = positions(createRockGeometry(2));
    expect(a.length).toBe(b.length);
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    expect(diff).toBeGreaterThan(a.length / 4);
  });

  it('rock: all positions and normals are finite', () => {
    for (const seed of [7, 8, 9, 10]) {
      const geo = createRockGeometry(seed);
      const pos = positions(geo);
      const nrm = normals(geo);
      expect(pos.length).toBeGreaterThan(0);
      expect(pos.length).toBe(nrm.length);
      for (let i = 0; i < pos.length; i++) expect(Number.isFinite(pos[i])).toBe(true);
      for (let i = 0; i < nrm.length; i++) expect(Number.isFinite(nrm[i])).toBe(true);
    }
  });

  it('rock: stays within a sane bounding radius', () => {
    const geo = createRockGeometry(99);
    const pos = positions(geo);
    for (let i = 0; i < pos.length; i += 3) {
      const r = Math.hypot(pos[i], pos[i + 1], pos[i + 2]);
      expect(r).toBeLessThan(1.2); // base radius 0.5 + noise/squash headroom
    }
  });

  it('log: deterministic and finite', () => {
    const a = createLogGeometry(42);
    const b = createLogGeometry(42);
    expect(positions(a)).toEqual(positions(b));
    const pos = positions(a);
    for (let i = 0; i < pos.length; i++) expect(Number.isFinite(pos[i])).toBe(true);
  });

  it('bush: deterministic and finite', () => {
    const a = createBushGeometry(21);
    const b = createBushGeometry(21);
    expect(positions(a)).toEqual(positions(b));
    const pos = positions(a);
    for (let i = 0; i < pos.length; i++) expect(Number.isFinite(pos[i])).toBe(true);
  });

  it('does not request a redundant non-indexed conversion from Three.js', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const geometries = [
      createRockGeometry(5),
      createBushGeometry(6),
      createLogGeometry(7),
    ];
    try {
      expect(warning).not.toHaveBeenCalledWith(
        expect.stringContaining('BufferGeometry is already non-indexed'),
      );
      expect(geometries).toHaveLength(3);
    } finally {
      warning.mockRestore();
    }
  });
});
