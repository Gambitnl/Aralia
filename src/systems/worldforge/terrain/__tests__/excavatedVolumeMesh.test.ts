import { describe, expect, it, vi } from 'vitest';
import { Material, VoxelVolume } from '../voxelVolume';
import { meshExcavatedVolume, type ExcavatedVolumeMesh } from '../excavatedVolumeMesh';
import { meshSlab } from '../volumeBubbleCore';
import { substance } from '../materials';

function area(mesh: Pick<ExcavatedVolumeMesh, 'positions' | 'indices'>) {
  let sum = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = Array.from(mesh.indices.slice(i, i + 3), n => n * 3);
    const u = [0, 1, 2].map(k => mesh.positions[b + k] - mesh.positions[a + k]);
    const v = [0, 1, 2].map(k => mesh.positions[c + k] - mesh.positions[a + k]);
    sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return sum;
}

describe('worked-rock slab ownership', () => {
  it('partitions exposed surface without duplicate faces or artificial slab walls', () => {
    const volume = new VoxelVolume(16, 8);
    volume.set(7, 1, 3, Material.Granite); volume.set(8, 1, 3, Material.Granite);
    const target = { volume, cellM: 1, originM: [0, 0, 0] as const };
    const full = meshExcavatedVolume(target), left = meshExcavatedVolume(target, 100_000, 1000, { min: [0, 0, 0], max: [8, 8, 16] }),
      right = meshExcavatedVolume(target, 100_000, 1000, { min: [8, 0, 0], max: [16, 8, 16] });
    if (!full.ok || !left.ok || !right.ok) throw new Error('Fixture extraction refused');
    expect(area(full.mesh)).toBe(10);
    expect(area(left.mesh) + area(right.mesh)).toBe(10);
    for (const mesh of [left.mesh, right.mesh]) {
      for (let i = 0; i < mesh.positions.length; i += 3) {
        expect(mesh.positions[i] === 8 && Math.abs(mesh.normals[i]) === 1).toBe(false);
        expect(Array.from(mesh.colors.slice(i, i + 3))).toEqual(substance(Material.Granite).rgb.map(Math.fround));
      }
    }
    // Editing one side reveals a face OWNED by the other slab. Rebuilding
    // that neighbor must expose it; no new internal cap is invented.
    volume.set(7, 1, 3, Material.Air);
    const changed = meshExcavatedVolume(target, 100_000, 1000, { min: [8, 0, 0], max: [16, 8, 16] });
    if (!changed.ok) throw new Error(changed.reason);
    expect(area(changed.mesh)).toBe(6);
    expect(Array.from(changed.mesh.normals).some(n => n === -1)).toBe(true);
  });

  it('refuses invalid ranges and budgets before reading cells', () => {
    const volume = new VoxelVolume(16), get = vi.spyOn(volume, 'get');
    const target = { volume, cellM: 1, originM: [0, 0, 0] as const };
    expect(meshExcavatedVolume(target, 100_000, 100, { min: [-1, 0, 0], max: [8, 8, 8] })).toEqual({ ok: false, reason: 'invalid-input' });
    expect(meshExcavatedVolume(target, 1)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps the worked recipe on the existing slab path while preserving absent natural mode', () => {
    const volume = new VoxelVolume(16);
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) volume.set(x, 0, z, Material.Limestone);
    const args = [volume, 1, [0, 0, 0] as const, () => [0.2, 0.2, 0.2] as const, () => 1, { cx: 0, cy: 0, cz: 0 }] as const;
    const natural = meshSlab(...args)!, worked = meshSlab(...args, undefined, 'excavated-worked-v1')!;
    expect(Math.max(...Array.from(worked.positions).filter((_, i) => i % 3 === 1))).toBe(1);
    // Natural extraction also retains its existing small below-ground jitter.
    const naturalTop = Math.max(...Array.from(natural.positions).filter((_, i) => i % 3 === 1));
    expect(naturalTop).toBeGreaterThan(0.4);
    expect(naturalTop).toBeLessThan(0.6);
    expect(worked.ao.every(v => v === 1)).toBe(true);
    expect(worked.tint.every(v => v === 1)).toBe(true);
    expect(worked.cutDepth.every(v => Number.isFinite(v) && v >= 0)).toBe(true);
  });
});
