// @vitest-environment node
/** Ordinary generated source preparation, not native construction admission. */
import { describe, expect, it } from 'vitest';
import { getBridgeAtlas, getWorldforgeLocalForCell } from '../../worldforge/bridge/legacySubmapBridge';
import { editGround } from '../../worldforge/bridge/groundRecord';
import { GROUND_METERS_PER_CELL } from '../../worldforge/bridge/groundWorldAdapter';
import { checkCanonicalExcavatedGround } from '../excavatedGroundObservation';
import { observePreparedExcavationWorld, prepareFreshExcavationWorld } from '../freshExcavationWorld';

describe('fresh excavation world source owner', () => {
  it('observes the exact prepared foundation/material grid without rebuilding it', () => {
    const atlas = getBridgeAtlas(42);
    const cellId = Array.from(atlas.pack.cells.h).findIndex(h => h >= 30 && h < 50);
    const original = prepareFreshExcavationWorld({ worldSeed: 42, cellId, terrainRevision: 2 });
    const world = structuredClone(original.world);
    const centerXM = (world.cols - 1) * GROUND_METERS_PER_CELL / 2;
    const centerZM = (world.rows - 1) * GROUND_METERS_PER_CELL / 2;
    // A real prepared-town pad can differ without changing the artifact path
    // or ordered spell edits. Those sources must not share an excavation epoch.
    world.heights[Math.floor(world.rows / 2) * world.cols + Math.floor(world.cols / 2)] += 0.1;
    const before = structuredClone(world);
    const prepared = observePreparedExcavationWorld(world, 2);
    expect(prepared.world).toBe(world);
    expect(prepared.currentRevision()).not.toBe(original.currentRevision());
    const request = { centerXM, centerZM, extentM: 8, cellM: 1, heightM: 128 };
    const result = prepared.observeVolume(request);
    expect(result.ok, JSON.stringify(result.ok ? 'observed' : result)).toBe(true);
    if (!result.ok) throw Error(result.reason);
    expect(checkCanonicalExcavatedGround(result.source, world, 2_000_000).state).toBe('current');
    expect(world).toEqual(before);
    const revision = prepared.currentRevision();
    world.biomeIds[0] = world.biomeIds[0] === 'dirt' ? 'mountain' : 'dirt';
    expect(prepared.currentRevision()).not.toBe(revision);
    expect(checkCanonicalExcavatedGround(result.source, world, 2_000_000).state).toBe('stale');
    expect(() => observePreparedExcavationWorld(world, undefined as never)).toThrow('unsupported terrain source');
    expect(() => observePreparedExcavationWorld({ ...world, artifactSeedPath: undefined }, 2)).toThrow('matching artifact');
    expect(prepared.observeVolume({ ...request, maxWork: world.cols * world.rows * 2 + 8 * 8 * 128 * 2 }))
      .toEqual({ ok: false, reason: 'budget-exceeded' });
  }, 120000);
  it('requires an explicit known terrain recipe before generating a world', () => {
    expect(() => prepareFreshExcavationWorld({ worldSeed: 42, cellId: 1, terrainRevision: undefined as never })).toThrow('unsupported terrain source');
  });
  it('observes an ordinary generated source and tracks its real edits without changing cached artifacts', () => {
    const atlas = getBridgeAtlas(42);
    const cellId = Array.from(atlas.pack.cells.h).findIndex(h => h >= 30 && h < 50);
    expect(cellId).toBeGreaterThanOrEqual(0);
    const cached = getWorldforgeLocalForCell(42, cellId, { terrainRevision: 2 });
    const before = JSON.stringify(cached.local.terrain);
    const prepared = prepareFreshExcavationWorld({ worldSeed: 42, cellId, terrainRevision: 2 });
    expect(JSON.stringify(cached.local.terrain)).toBe(before);
    expect(prepared.artifactSeedPath).toBe(cached.local.seedPath);
    const centerXM = (prepared.world.cols - 1) * GROUND_METERS_PER_CELL / 2, centerZM = (prepared.world.rows - 1) * GROUND_METERS_PER_CELL / 2;
    const request = { centerXM, centerZM, extentM: 8, cellM: 1, heightM: 128 };
    expect(prepared.observeVolume({ ...request, maxWork: 1 })).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(prepared.observeVolume({ ...request, maxWork: prepared.world.cols * prepared.world.rows + 8 * 8 * 128 }))
      .toEqual({ ok: false, reason: 'budget-exceeded' }); // One volume traversal cannot pay for both fill and independent verification.
    const result = prepared.observeVolume(request);
    expect(result.ok, JSON.stringify(result.ok ? 'observed' : result)).toBe(true);
    if (!result.ok) throw Error(result.reason);
    expect(JSON.parse(result.source.revision)).toMatchObject({ terrainRevision: 2, artifactSeedPath: cached.local.seedPath, shapes: [] });
    expect(checkCanonicalExcavatedGround(result.source, prepared.world, 2_000_000).state).toBe('current');
    const oldRevision = prepared.currentRevision();
    expect(editGround(prepared.world, { shape: 'hole', x: centerXM, z: centerZM, radius: 3, depth: 1 })).not.toBeNull();
    expect(prepared.currentRevision()).not.toBe(oldRevision);
    expect(checkCanonicalExcavatedGround(result.source, prepared.world, 2_000_000).state).toBe('stale');
    expect(JSON.stringify(cached.local.terrain)).toBe(before);
  }, 120000);
  it('keeps an explicitly selected retained-foundation profile distinct and refuses water cells', () => {
    const atlas = getBridgeAtlas(42), heights = Array.from(atlas.pack.cells.h);
    const cellId = heights.findIndex(h => h >= 30 && h < 50), waterCell = heights.findIndex(h => h < 20);
    expect(() => prepareFreshExcavationWorld({ worldSeed: 42, cellId: waterCell, terrainRevision: 4 })).toThrow('requested land cell');
    const prepared = prepareFreshExcavationWorld({ worldSeed: 42, cellId, terrainRevision: 4 });
    expect(getWorldforgeLocalForCell(42, cellId, { terrainRevision: 4 }).region.terrainSourceRevision).toBe(4);
    expect(JSON.parse(prepared.currentRevision()).terrainRevision).toBe(4);
    const result = prepared.observeVolume({ centerXM: (prepared.world.cols - 1) * GROUND_METERS_PER_CELL / 2,
      centerZM: (prepared.world.rows - 1) * GROUND_METERS_PER_CELL / 2, extentM: 8, cellM: 1, heightM: 128 });
    expect(result.ok, JSON.stringify(result.ok ? 'observed' : result)).toBe(true);
    if (!result.ok) throw Error(result.reason);
    expect(JSON.parse(result.source.revision)).toMatchObject({ terrainRevision: 4, artifactSeedPath: prepared.artifactSeedPath });
  }, 120000);
});
