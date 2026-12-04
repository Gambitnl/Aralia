// @vitest-environment node
/** Real canonical samplers/materials; no native source admission is implied. */
import { describe, expect, it, vi } from 'vitest';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { GROUND_METERS_PER_CELL } from '../../worldforge/bridge/groundWorldAdapter';
import { makeColumnStackSampler } from '../../worldforge/terrain/groundBiomeStack';
import { fillBubbleFromGround, groundSource } from '../../worldforge/terrain/groundVolumeFromWorld';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import { groundSurfaceYM } from '../groundSurfaceYM';
import { metersToHeight } from '../config';
import { observeCanonicalExcavatedGround, checkCanonicalExcavatedGround } from '../excavatedGroundObservation';
import { surveyExcavatedWorldEdits } from '../excavatedWorldConflicts';

function fixture() {
  const world = { cols: 25, rows: 25, heights: new Array(625).fill(metersToHeight(10)),
    biomeIds: Array.from({ length: 625 }, (_, i) => i % 25 < 12 ? 'mountain' : 'desert'), snowLineH: 100,
    artifactSeedPath: 'wf:42/cell:7/local:source', buildings: [], props: [], roads: [], walls: [], features: [], hiddenSites: [], dungeonEntrances: [],
  } as unknown as GroundWorld;
  const height = (x: number, z: number) => groundSurfaceYM(world, x, z);
  const stack = makeColumnStackSampler({ ...world, snowLineH: world.snowLineH!, metersPerCell: GROUND_METERS_PER_CELL }, height);
  const fill = fillBubbleFromGround(groundSource(height), 18, 18, 8, 1, (x, z) => stack(x, z).stack);
  const source = { ...fill, sourceKey: world.artifactSeedPath!, revision: 'profile:4/epoch:1' };
  const epoch = { value: source.revision };
  return { world, source, epoch, observe: () => observeCanonicalExcavatedGround(world, source, () => epoch.value) };
}
describe('canonical excavation ground observation', () => {
  it('budgets revision reads before observation and retains that cost for source rechecks', () => {
    const f = fixture(), revision = vi.fn(() => f.epoch.value), read = vi.spyOn(f.source.volume, 'get');
    const normalWork = f.world.cols * f.world.rows + f.source.volume.cells ** 2 * f.source.volume.cellsY;
    const revisionWork = f.world.cols * f.world.rows, budget = normalWork + revisionWork;
    expect(observeCanonicalExcavatedGround(f.world, f.source, revision, budget - 1, revisionWork))
      .toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(revision).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
    expect(observeCanonicalExcavatedGround(f.world, f.source, revision, budget, revisionWork))
      .toMatchObject({ ok: true, work: budget });
    revision.mockClear(); read.mockClear();
    expect(checkCanonicalExcavatedGround(f.source, f.world, budget - 1).state).toBe('budget-exceeded');
    expect(revision).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
    expect(checkCanonicalExcavatedGround(f.source, f.world, budget)).toEqual({ state: 'current', work: budget });
  });
  it('checks the existing canonical height and mixed biome layers without modifying either source', () => {
    const f = fixture(), before = f.source.volume.snapshot(), heights = [...f.world.heights];
    expect(f.observe().ok).toBe(true);
    expect(checkCanonicalExcavatedGround(f.source, f.world, 10000).state).toBe('current');
    expect(f.source.volume.snapshot()).toEqual(before); expect(f.world.heights).toEqual(heights);
    expect(checkCanonicalExcavatedGround({ ...f.source }, f.world, 10000).state).toBe('unobserved');
    expect(checkCanonicalExcavatedGround(f.source, f.world, NaN).state).toBe('budget-exceeded');
    const materials = new Set<number>();
    for (let y = 0; y < f.source.volume.cellsY; y++) for (let x = 0; x < f.source.volume.cells; x++) materials.add(f.source.volume.get(x, y, 0));
    expect(materials.size).toBeGreaterThan(2);
  });
  it('refuses invented rock, clipped/shifted source and budget before voxel reads', () => {
    const f = fixture(), read = vi.spyOn(f.source.volume, 'get');
    expect(observeCanonicalExcavatedGround(f.world, f.source, () => f.epoch.value, 1)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(read).not.toHaveBeenCalled();
    f.source.volume.set(0, 4, 0, Material.Granite);
    expect(f.observe()).toEqual({ ok: false, reason: 'material-or-height-mismatch' });
    const edge = fixture(); edge.source.originM = [-1, 6, 0];
    expect(edge.observe()).toEqual({ ok: false, reason: 'outside-ground' });
    const missing = fixture(); delete missing.world.heights[0];
    expect(missing.observe()).toEqual({ ok: false, reason: 'invalid-input' });
  });
  it('invalidates another object, in-place height/biome edits, revision changes and volume/frame replacement', () => {
    for (const change of ['world', 'height', 'biome', 'revision', 'volume', 'frame', 'material', 'snow'] as const) {
      const f = fixture(); expect(f.observe().ok).toBe(true);
      let world = f.world;
      if (change === 'world') world = { ...world };
      if (change === 'height') f.world.heights[0] += 1;
      if (change === 'biome') f.world.biomeIds[0] = 'dirt';
      if (change === 'revision') f.epoch.value = 'profile:4/epoch:2';
      if (change === 'volume') f.source.volume = VoxelVolume.fromSnapshot(f.source.volume.snapshot());
      if (change === 'frame') f.source.cellM = .5;
      if (change === 'material') f.source.volume.set(0, 0, 0, Material.Air);
      if (change === 'snow') f.world.snowLineH = 0;
      expect(checkCanonicalExcavatedGround(f.source, world, 10000).state, change).toBe('stale');
    }
  });
  it('carries the binding into edit preflight and refuses stale observations despite unchanged labels', () => {
    const f = fixture(); expect(f.observe().ok).toBe(true);
    const copy = VoxelVolume.fromSnapshot(f.source.volume.snapshot()); copy.set(3, 1, 3, Material.Air);
    const candidate = { volume: copy, originM: f.source.originM, cellM: 1, sourceKey: f.source.sourceKey, sourceRevision: f.source.revision,
      candidateKey: JSON.stringify({ source: [f.source.sourceKey, f.source.revision], origin: f.source.originM, step: 1 }) } as Parameters<typeof surveyExcavatedWorldEdits>[0]['candidate'];
    const input = { original: f.source, candidate, world: { ground: f.world, sourceKey: f.source.sourceKey, revision: f.source.revision,
      surfaces: { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false } } };
    expect(surveyExcavatedWorldEdits(input)).toMatchObject({ ok: true, groundBinding: 'canonical-ground' });
    f.world.heights[0] += 1;
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'source-mismatch' });
  });
});
