/** Geometry/provenance proof, not a construction, habitation or gameplay grant. */
import { describe, expect, it, vi } from 'vitest';
import { prepareExcavatedTerrainBoundary } from '../excavatedTerrainBoundary';
import { buildTerrainVolumeSeam, terrainOutsideVolume, terrainVolumeBoundaryCovered } from '../terrainFootingDetail';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import { substance } from '../../worldforge/terrain/materials';
import type { ExcavatedVolumeCandidate } from '../../worldforge/town/excavateSettlementVolume';
import type { TerrainMesh } from '../types';

function candidate() {
  const volume = new VoxelVolume(8), originM = [4, -2, 4] as const;
  for (let y = 0; y < 2; y++) for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) volume.set(x, y, z, Material.Granite);
  return { kind: 'excavated-cavity-candidate-v1', sourceKey: 'boundary-fixture', sourceRevision: 'epoch:1', originM, cellM: 1, volume,
    candidateKey: JSON.stringify({ source: ['boundary-fixture', 'epoch:1'], origin: originM, step: 1 }) } as ExcavatedVolumeCandidate;
}
function plane(width = 16, heightAt = (_x: number, _z: number) => .1, originX = 0): TerrainMesh {
  const positions = new Float32Array([0, heightAt(originX, 0), 0, width, heightAt(originX + width, 0), 0,
    0, heightAt(originX, 16), 16, width, heightAt(originX + width, 16), 16]);
  return { positions, indices: new Uint32Array([0, 2, 1, 1, 2, 3]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), colors: new Float32Array(12).fill(.4) };
}
const replacement = () => { const r = prepareExcavatedTerrainBoundary(candidate(), 'homes:geometry1'); if (!r.ok) throw Error(r.reason); return r.replacement; };
function surfaceArea(mesh: TerrainMesh, verticalOnly = false) {
  let area = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = Array.from(mesh.indices.subarray(i, i + 3)).map(v => v * 3), p = mesh.positions;
    const x = p[b] - p[a], y = p[b + 1] - p[a + 1], z = p[b + 2] - p[a + 2];
    const xx = p[c] - p[a], yy = p[c + 1] - p[a + 1], zz = p[c + 2] - p[a + 2];
    const nx = y * zz - z * yy, ny = z * xx - x * zz, nz = x * yy - y * xx;
    if (!verticalOnly || Math.abs(ny) < 1e-8) area += Math.hypot(nx, ny, nz) / 2;
  }
  return area;
}

describe('retained voxel to actual heightfield boundary', () => {
  it('observes exact outer floors/materials without changing the volume and refuses work before reading past budget', () => {
    const c = candidate(), before = c.volume.snapshot(), get = vi.spyOn(c.volume, 'get');
    expect(prepareExcavatedTerrainBoundary(c, 'homes', 255)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(get).not.toHaveBeenCalled();
    const r = prepareExcavatedTerrainBoundary(c, 'homes'); if (!r.ok) throw Error(r.reason);
    expect(r.voxelVisits).toBe(256);
    expect(Array.from(r.replacement.boundary!.tops.west)).toEqual(new Array(8).fill(0));
    expect(Array.from(r.replacement.boundary!.colors.west.subarray(0, 3))).toEqual(Array.from(new Float32Array(substance(Material.Granite).rgb)));
    expect(c.volume.snapshot()).toEqual(before);
  });
  it('rejects stale identity, hidden voids, floating layers, closed tops and fluid perimeter columns', () => {
    const malformed = candidate(); malformed.candidateKey = 'null';
    expect(prepareExcavatedTerrainBoundary(malformed, 'homes')).toMatchObject({ ok: false, reason: 'invalid-input' });
    const stale = candidate(); stale.sourceRevision = 'epoch:2';
    expect(prepareExcavatedTerrainBoundary(stale, 'homes')).toMatchObject({ ok: false, reason: 'source-mismatch' });
    const voided = candidate(); voided.volume.set(0, 0, 0, Material.Air);
    expect(prepareExcavatedTerrainBoundary(voided, 'homes')).toMatchObject({ ok: false, reason: 'perimeter-not-heightfield' });
    const floating = candidate(); floating.volume.set(0, 4, 2, Material.Granite);
    expect(prepareExcavatedTerrainBoundary(floating, 'homes')).toMatchObject({ ok: false, reason: 'perimeter-not-heightfield' });
    const closed = candidate(); for (let y = 0; y < 8; y++) closed.volume.set(0, y, 0, Material.Granite);
    expect(prepareExcavatedTerrainBoundary(closed, 'homes')).toMatchObject({ ok: false, reason: 'perimeter-not-heightfield' });
    const wet = candidate(); wet.volume.set(0, 1, 0, Material.Water);
    expect(prepareExcavatedTerrainBoundary(wet, 'homes')).toMatchObject({ ok: false, reason: 'unsuitable-perimeter-material' });
  });
  it('fills only the actual vertical gap and preserves the exterior source sheet and raw arrays', () => {
    const r = replacement(), old = plane(), before = old.positions.slice(), seam = buildTerrainVolumeSeam(old, { x: 0, z: 0 }, r);
    expect(terrainVolumeBoundaryCovered(r, [seam])).toBe(true);
    expect(seam.maxHeightDifferenceM).toBeCloseTo(.1, 7);
    expect(surfaceArea(seam.mesh)).toBeCloseTo(32 * .1, 6);
    const joined = terrainOutsideVolume(old, { x: 0, z: 0 }, r);
    expect(surfaceArea(joined, true)).toBeCloseTo(3.2, 6);
    expect(surfaceArea(joined)).toBeCloseTo(256 - 64 + 3.2, 5);
    expect(old.positions).toEqual(before);
    const matched = buildTerrainVolumeSeam(plane(16, () => 0), { x: 0, z: 0 }, r);
    expect(matched.mesh.indices).toHaveLength(0);
    expect(terrainVolumeBoundaryCovered(r, [matched])).toBe(true);
  });
  it('splits real affine height crossings without folded or inverted triangles', () => {
    const seam = buildTerrainVolumeSeam(plane(16, x => .1 * (x - 8.3)), { x: 0, z: 0 }, replacement());
    expect(terrainVolumeBoundaryCovered(replacement(), [seam])).toBe(true);
    const m = seam.mesh, p = m.positions;
    for (let i = 0; i < m.indices.length; i += 3) {
      const [a, b, c] = Array.from(m.indices.subarray(i, i + 3)).map(v => v * 3), ys = [p[a + 1], p[b + 1], p[c + 1]];
      expect(ys.some(y => y > 1e-7) && ys.some(y => y < -1e-7)).toBe(false);
      const nx = (p[b + 1] - p[a + 1]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c + 1] - p[a + 1]);
      const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
      expect(nx * m.normals[a] + nz * m.normals[a + 2]).toBeGreaterThan(0);
    }
  });
  it('combines actual neighboring meshes exactly once and refuses gaps, duplicates and stale reports', () => {
    const r = replacement(), a = buildTerrainVolumeSeam(plane(8), { x: 0, z: 0 }, r), b = buildTerrainVolumeSeam(plane(8, () => .1, 8), { x: 8, z: 0 }, r);
    expect(terrainVolumeBoundaryCovered(r, [a, b])).toBe(true);
    expect(surfaceArea(a.mesh) + surfaceArea(b.mesh)).toBeCloseTo(3.2, 6);
    expect(terrainVolumeBoundaryCovered(r, [a])).toBe(false);
    expect(terrainVolumeBoundaryCovered(r, [a, a, b])).toBe(false);
    expect(terrainVolumeBoundaryCovered(r, [a, { ...b, replacementKey: 'stale' }])).toBe(false);
    expect(terrainVolumeBoundaryCovered(r, [a, { ...b, candidateKey: 'stale-source' }])).toBe(false);
    const excessive = new Array<readonly [number, number]>(250001);
    Object.defineProperty(excessive, 0, { get() { throw Error('copied before budget check'); } });
    expect(terrainVolumeBoundaryCovered(r, [{ ...a, coverage: { ...a.coverage, west: excessive } }])).toBe(false);
    const bad = replacement(); bad.boundary!.tops.east = new Float64Array([NaN]);
    expect(() => buildTerrainVolumeSeam(plane(), { x: 0, z: 0 }, bad)).toThrow('Invalid volume boundary samples');
    expect(() => buildTerrainVolumeSeam({ ...plane(), positions: new Float32Array(750003) }, { x: 0, z: 0 }, r)).toThrow('excessive');
  });
});
