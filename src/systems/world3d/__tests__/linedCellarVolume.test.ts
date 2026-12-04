// @vitest-environment node
/** Real canonical soil, furnished parts and walking solver. Matching mount
 * keys here are CPU fixtures, not a renderer receipt or construction approval. */
import { describe, expect, it, vi } from 'vitest';
import { generateBuilding } from '../../worldforge/interior/generateBuilding';
import { buildingPlanSignature } from '../../worldforge/interior/buildingSource';
import { prepareCellarConstruction } from '../../worldforge/interior/cellarConstruction';
import { blueprintSiteOrigin, type HouseholdBrief } from '../../worldforge/interior/blueprintTypes';
import { rootSeedPath } from '../../worldforge/seedPath';
import { buildInteriorParts } from '../../worldforge/bridge/interiorParts';
import { siteDoorKey, siteOrientationFromQuad, sitePartScenePosition } from '../../worldforge/bridge/sitePartTransform';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { metersToHeight } from '../config';
import { observePreparedExcavationWorld } from '../freshExcavationWorld';
import { prepareLinedCellarVolume } from '../linedCellarVolume';
import { createExcavatedWalkingSurfaces } from '../excavatedWalkingSurfaces';
import { prepareExcavatedTerrainBoundary } from '../excavatedTerrainBoundary';
import { surveyExcavatedWorldEdits } from '../excavatedWorldConflicts';
import { resolveGroundWalk } from '../groundBuildingMotion';
import { Material } from '../../worldforge/terrain/voxelVolume';

const family: HouseholdBrief = { homeId: 'cellar-family', wealth: 'wealthy', trade: 'merchant', worksAtHome: false,
  slots: [{ tag: 'head', role: 'head', ageBand: 'adult' }, { tag: 'spouse', role: 'spouse', ageBand: 'adult' },
    { tag: 'child:0', role: 'child', ageBand: 'child' }], bedroomGroups: [['head', 'spouse'], ['child:0']] };
function fixture(angle = 0, widthFt = 60, depthFt = 80, biome = 'dirt', lined = false) {
  let plan = generateBuilding({ buildingId: 6, type: 'cottage', seedPath: rootSeedPath(7), storeys: 1, basement: true,
    maxWidthFt: widthFt, maxDepthFt: depthFt, household: family, householdLayoutRecipe: 'household-demand-v2',
    ...(lined ? { style: { cultureType: 'Generic', climate: 'temperate' as const, wealth: 'common' as const, ageBand: 'old' as const } } : {}) });
  if (lined) { const prepared = prepareCellarConstruction(plan, 'temperate'); if (!prepared.ok) throw Error(prepared.reason); plan = prepared.plan; }
  const origin = blueprintSiteOrigin(plan), cos = Math.cos(angle), sin = Math.sin(angle);
  const cornersM = [[-widthFt / 2, -depthFt / 2], [widthFt / 2, -depthFt / 2], [widthFt / 2, depthFt / 2], [-widthFt / 2, depthFt / 2]]
    .map(([x, z]) => ({ x: 50 + (x * cos - z * sin) * .3048, z: 50 + (x * sin + z * cos) * .3048 }));
  const plot = { id: 6, role: 'house', footprint: cornersM.map(p => [p.x / .3048, p.z / .3048] as [number, number]),
    storeys: 1, buildingType: 'cottage' as const, household: family, householdLayoutRecipe: 'household-demand-v2' as const };
  const parts = buildInteriorParts(plot, rootSeedPath(7), 3.048, [], plan);
  const building = { id: 'cellar-fixture', xM: 50, zM: 50, cornersM, parts, heightM: 3.048,
    wallWidthM: plan.widthFt * .3048, wallDepthM: plan.depthFt * .3048, role: 'house', blueprintSignature: buildingPlanSignature(plan) };
  const world = { cols: 80, rows: 80, heights: new Array(6400).fill(metersToHeight(4)), biomeIds: new Array(6400).fill(biome),
    snowLineH: 100, artifactSeedPath: 'wf:cellar-test', buildings: [building], props: [], roads: [], walls: [], features: [], hiddenSites: [], dungeonEntrances: [] } as unknown as GroundWorld;
  const observed = observePreparedExcavationWorld(world, 2).observeVolume({ centerXM: 50, centerZM: 50, extentM: 48, cellM: .5, heightM: 16 });
  if (!observed.ok) throw Error(observed.reason);
  return { world, source: observed.source, plan, building, origin };
}
function roundTrip(f: ReturnType<typeof fixture>, surfaces?: ReturnType<typeof createExcavatedWalkingSurfaces>) {
  const frame = { ...siteOrientationFromQuad(f.building.cornersM), groupX: 50, groupZ: 50, surfaceY: 4 };
  const at = (x: number, z: number, yM: number) => { const p = sitePartScenePosition({ x: (x - f.origin.x) * .3048, z: (z - f.origin.y) * .3048, h: 0 }, frame);
    return { xM: p.x, zM: p.z, yM }; };
  const stair = f.plan.stairs.find(s => s.fromLevel === -1)!.layout!;
  const xy = (run: number, across: number) => ({ x: stair.origin.x + stair.runDir.dx * run + stair.acrossDir.dx * across,
    z: stair.origin.y + stair.runDir.dy * run + stair.acrossDir.dy * across });
  const points = [xy(-2.5, 2.5), xy(stair.flightRunFt + stair.landingDepthFt / 2, 2.5),
    xy(stair.flightRunFt + stair.landingDepthFt / 2, 7.5), xy(-2.5, 7.5)];
  const floorY = 4 + Math.min(...f.building.parts.filter(p => p.walkSurface === 'floor').map(p => (p.baseY ?? 0) + p.h));
  let pose = at(points[0].x, points[0].z, floorY);
  const entryIndex = f.plan.floors.find(f => f.level === 0)!.doors.findIndex(d => d.isEntry);
  const doors = new Set(f.building.parts.filter(p => p.door && p.door.privateRoomId === undefined &&
    !(p.door.level === 0 && p.door.index === entryIndex)).map(p => siteDoorKey(f.building.id, p)));
  const body = { minXM: -.6, maxXM: .6, minZM: -.6, maxZM: .6, yawRad: frame.rotationY };
  for (const p of [...points, ...points.slice(0, -1).reverse()]) {
    const from = pose, target = at(p.x, p.z, pose.yM), count = Math.ceil(Math.hypot(target.xM - from.xM, target.zM - from.zM) / .04);
    for (let k = 1; k <= count; k++) {
      const desired = { xM: from.xM + (target.xM - from.xM) * k / count, zM: from.zM + (target.zM - from.zM) * k / count };
      const moved = resolveGroundWalk(f.world, pose, desired, doors, surfaces, 2, Math.SQRT2 * .6, body);
      if (moved.blocked || Math.hypot(moved.xM - desired.xM, moved.zM - desired.zM) > .001) return { blocked: true, pose, floorY };
      pose = { xM: moved.xM, yM: moved.yM, zM: moved.zM };
    }
  }
  return { blocked: false, pose, floorY };
}
describe('detached ordinary cellar excavation', () => {
  for (const angle of [0, .73]) it('reserves real footing and bedding trenches without changing source or retained bearing ground at ' + angle, () => {
    const f = fixture(angle, 60, 80, 'dirt', true), before = f.source.volume.snapshot();
    const r = prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000 });
    if (!r.ok) throw Error(r.reason);
    const frame = { ...siteOrientationFromQuad(f.building.cornersM), groupX: 50, groupZ: 50, surfaceY: 4 };
    const foundations = f.building.parts.filter(p => p.cellarRole === 'footing' || p.cellarRole === 'bedding');
    expect(foundations.length).toBeGreaterThan(4);
    for (const p of foundations) {
      const center = sitePartScenePosition(p, frame), ix = Math.floor((center.x - f.source.originM[0]) / .5),
        iz = Math.floor((center.z - f.source.originM[2]) / .5),
        iy = Math.floor((4 + p.baseY! + p.h / 2 - f.source.originM[1]) / .5);
      expect(f.source.volume.get(ix, iy, iz)).not.toBe(Material.Air);
      expect(r.candidate.volume.get(ix, iy, iz)).toBe(Material.Air);
      // Below the whole construction depth the rock/soil stays in place.
      expect(r.candidate.volume.get(ix, 0, iz)).toBe(f.source.volume.get(ix, 0, iz));
    }
    expect(roundTrip(f, createExcavatedWalkingSurfaces(r.candidate, () => r.candidate.candidateKey)).blocked).toBe(false);
    expect(prepareExcavatedTerrainBoundary(r.candidate, r.candidate.candidateKey).ok).toBe(true);
    expect(f.source.volume.snapshot()).toEqual(before);
  });
  it('refuses an altered lining profile or vertically clipped foundations before modifying soil', () => {
    const f = fixture(0, 60, 80, 'dirt', true), before = f.source.volume.snapshot();
    const altered = structuredClone(f.plan); altered.cellarConstruction!.beddingDepthFt += 1;
    f.building.blueprintSignature = buildingPlanSignature(altered);
    expect(prepareLinedCellarVolume({ ...f, plan: altered, buildingId: f.building.id, maxWork: 8_000_000 }))
      .toEqual({ ok: false, reason: 'source-mismatch' });
    f.building.blueprintSignature = buildingPlanSignature(f.plan);
    const low = f.building.parts.find(p => p.cellarRole === 'footing')!; low.baseY = -20;
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000 }))
      .toEqual({ ok: false, reason: 'outside-volume' });
    expect(f.source.volume.snapshot()).toEqual(before);
  });
  for (const [width, depth] of [[60, 80], [100, 50]]) for (const angle of [0, .73])
    it('cuts actual canonical soil for the furnished return stair ' + width + '/' + depth + ' at ' + angle, () => {
      const f = fixture(angle, width, depth), before = structuredClone({ world: f.world, plan: f.plan }), volume = f.source.volume.snapshot();
      const original = roundTrip(f);
      // The old height sheet can refuse or snap the query back upstairs.
      // Merely completing X/Z travel is not a cellar descent/return proof.
      expect(original.blocked || Math.abs(original.pose.yM - original.floorY) > .001).toBe(true);
      const r = prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000 });
      expect(r.ok, JSON.stringify(r.ok ? 'prepared' : r)).toBe(true); if (!r.ok) throw Error(r.reason);
      expect(r.candidate.changedCells).toBeGreaterThan(0); expect(r.candidate.removedByMaterial[Material.Subsoil]).toBeGreaterThan(0);
      const surfaces = createExcavatedWalkingSurfaces(r.candidate, () => r.candidate.candidateKey), walked = roundTrip(f, surfaces);
      expect(walked.blocked).toBe(false); expect(walked.pose.yM).toBeCloseTo(walked.floorY, 6);
      expect(prepareExcavatedTerrainBoundary(r.candidate, r.candidate.candidateKey).ok).toBe(true);
      expect(roundTrip(f, createExcavatedWalkingSurfaces(r.candidate, () => undefined)).blocked).toBe(true);
      expect({ world: f.world, plan: f.plan }).toEqual(before); expect(f.source.volume.snapshot()).toEqual(volume);
    });
  it('refuses stale or unobserved sources and insufficient budgets without modifying ground', () => {
    const f = fixture(), read = vi.spyOn(f.source.volume, 'get');
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 1 })).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(read).not.toHaveBeenCalled();
    expect(prepareLinedCellarVolume({ ...f, source: { ...f.source }, buildingId: f.building.id })).toEqual({ ok: false, reason: 'source-mismatch' });
    f.world.heights[0] += .1;
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id })).toEqual({ ok: false, reason: 'source-mismatch' });
  });
  it('refuses peat as a lining/drainage problem instead of claiming dry rock', () => {
    const f = fixture(0, 60, 80, 'wetland'), before = f.source.volume.snapshot();
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000 })).toEqual({ ok: false, reason: 'unsuitable-material' });
    expect(f.source.volume.snapshot()).toEqual(before);
  });
  it('refuses clipped construction, mismatched plans and excessive cuts without changing source voxels', () => {
    const f = fixture(), before = f.source.volume.snapshot();
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000, maxCutVoxels: 1 }))
      .toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(prepareLinedCellarVolume({ ...f, buildingId: f.building.id, plan: { ...f.plan, widthFt: f.plan.widthFt + 1 } }))
      .toEqual({ ok: false, reason: 'source-mismatch' });
    const narrow = observePreparedExcavationWorld(f.world, 2).observeVolume({ centerXM: 50, centerZM: 50, extentM: 8, cellM: .5, heightM: 16 });
    if (!narrow.ok) throw Error(narrow.reason);
    expect(prepareLinedCellarVolume({ ...f, source: narrow.source, buildingId: f.building.id }))
      .toEqual({ ok: false, reason: 'outside-volume' });
    expect(f.source.volume.snapshot()).toEqual(before);
  });
  it('does not exempt its own established building from ordinary world conflict checks', () => {
    const f = fixture(), r = prepareLinedCellarVolume({ ...f, buildingId: f.building.id, maxWork: 8_000_000 });
    if (!r.ok) throw Error(r.reason);
    expect(surveyExcavatedWorldEdits({ original: f.source, candidate: r.candidate, maxWork: 100_000_000,
      world: { ground: f.world, sourceKey: f.source.sourceKey, revision: f.source.revision,
        surfaces: { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false } } }))
      .toMatchObject({ ok: false, reason: 'structural-contact' });
  });
});
