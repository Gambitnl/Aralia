// @vitest-environment node
/** Canonical natural ground and real generated prospective parts. Water-reader
 * outcomes and mounted readiness are CPU fixtures, not rendered/live proof. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateBuilding } from '../../worldforge/interior/generateBuilding';
import { prepareCellarConstruction } from '../../worldforge/interior/cellarConstruction';
import { buildingPlanSignature } from '../../worldforge/interior/buildingSource';
import { buildInteriorParts } from '../../worldforge/bridge/interiorParts';
import { rootSeedPath } from '../../worldforge/seedPath';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { metersToHeight } from '../config';
import { observePreparedExcavationWorld } from '../freshExcavationWorld';
import { prepareFreshCellarGround, type FreshCellarGroundInput } from '../freshCellarGround';
import { prepareLinedCellarVolume } from '../linedCellarVolume';

const water = vi.hoisted(() => ({ mode: 'dry' as 'dry' | 'wet' | 'unknown' }));
vi.mock('../../worldforge/bridge/groundWaterSurfaceQuery', () => ({ inspectGroundWaterFootprint: () =>
  water.mode === 'unknown' ? { status: 'unavailable', reason: 'fixture' } : { status: 'valid', surfaceY: water.mode === 'wet' ? 4 : undefined } }));

function fixture(angle = 0): FreshCellarGroundInput {
  const seed = rootSeedPath(7), base = generateBuilding({ buildingId: 6, type: 'cottage', seedPath: seed,
    storeys: 1, basement: true, maxWidthFt: 50, maxDepthFt: 50, householdLayoutRecipe: 'household-demand-v2',
    household: { homeId: 'fresh-family', wealth: 'wealthy', trade: 'merchant', worksAtHome: false,
      slots: [{ tag: 'head', role: 'head', ageBand: 'adult' }, { tag: 'spouse', role: 'spouse', ageBand: 'adult' }], bedroomGroups: [['head', 'spouse']] },
    style: { cultureType: 'Generic', climate: 'temperate', wealth: 'common', ageBand: 'old' } });
  const lined = prepareCellarConstruction(base, 'temperate'); if (!lined.ok) throw Error(lined.reason);
  const plan = lined.plan, cos = Math.cos(angle), sin = Math.sin(angle);
  const cornersM = [[-25, -25], [25, -25], [25, 25], [-25, 25]].map(([x, z]) =>
    ({ x: 50 + (x * cos - z * sin) * .3048, z: 50 + (x * sin + z * cos) * .3048 }));
  const plot = { id: 6, role: 'house', footprint: cornersM.map(p => [p.x / .3048, p.z / .3048] as [number, number]),
    storeys: 1, buildingType: 'cottage' as const };
  const building = { id: 'genuinely-new-home', xM: 50, zM: 50, cornersM, parts: buildInteriorParts(plot, seed, 3.048, [], plan),
    heightM: 3.048, wallWidthM: plan.widthFt * .3048, wallDepthM: plan.depthFt * .3048, role: 'house', blueprintSignature: buildingPlanSignature(plan) };
  const ground = { cols: 80, rows: 80, heights: new Array(6400).fill(metersToHeight(4)), biomeIds: new Array(6400).fill('dirt'),
    snowLineH: 100, artifactSeedPath: 'wf:fresh-cellar-test', buildings: [], props: [], roads: [], walls: [], features: [], hiddenSites: [], dungeonEntrances: [] } as unknown as GroundWorld;
  const observed = observePreparedExcavationWorld(ground, 2).observeVolume({ centerXM: 50, centerZM: 50, extentM: 32, cellM: .5, heightM: 16 });
  if (!observed.ok) throw Error(observed.reason);
  return { source: observed.source, plan, building, world: { ground, sourceKey: observed.source.sourceKey, revision: observed.source.revision,
    surfaces: { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false } } };
}

describe('genuinely fresh cellar ground staging', () => {
  beforeEach(() => { water.mode = 'dry'; });
  for (const angle of [0, .73]) it('prepares absent prospective geometry without inserting or exempting a building at ' + angle, () => {
    const f = fixture(angle), before = structuredClone({ ground: f.world.ground, building: f.building, plan: f.plan }), volume = f.source.volume.snapshot();
    const r = prepareFreshCellarGround(f);
    expect(r.ok, r.ok ? 'prepared' : JSON.stringify(r)).toBe(true);
    if (!r.ok) throw Error(r.reason);
    expect(r.scope).toBe('detached-fresh-cellar-ground'); expect(r.survey.groundBinding).toBe('canonical-ground');
    expect(r.survey.removedCells).toBeGreaterThan(0); expect(r.survey.addedCells).toBeGreaterThan(0);
    expect({ ground: f.world.ground, building: f.building, plan: f.plan }).toEqual(before);
    expect(f.source.volume.snapshot()).toEqual(volume); expect(f.world.ground.buildings).toHaveLength(0);
  });
  it('refuses an already-established ID instead of deleting it to make a construction check pass', () => {
    const f = fixture(); f.world.ground.buildings.push(f.building);
    expect(prepareFreshCellarGround(f)).toEqual({ ok: false, stage: 'freshness', reason: 'already-established' });
    expect(prepareLinedCellarVolume({ world:f.world.ground,source:f.source,plan:f.plan,buildingId:f.building.id,
      prospectiveBuilding:f.building })).toEqual({ok:false,reason:'source-mismatch'});
    expect(f.world.ground.buildings).toEqual([f.building]);
  });
  it('refuses wet or unknown full-footprint water evidence before reading or cutting the ground', () => {
    const f = fixture(), read = vi.spyOn(f.source.volume, 'get');
    water.mode = 'wet'; expect(prepareFreshCellarGround(f)).toMatchObject({ ok: false, stage: 'water', reason: 'water-footprint', water: { status: 'valid', surfaceY: 4 } });
    water.mode = 'unknown'; expect(prepareFreshCellarGround(f)).toMatchObject({ ok: false, stage: 'water', reason: 'unknown-water', water: { status: 'unavailable' } });
    expect(read).not.toHaveBeenCalled();
  });
  it('keeps real neighboring structure, road and mount refusals at the removal stage', () => {
    for (const obstruction of ['structure', 'road', 'unmounted']) {
      const f = fixture();
      if (obstruction === 'structure') f.world.ground.buildings.push({ id: 'retained-neighbor', xM: 50, zM: 50,
        cornersM: [{ x: 49, z: 49 }, { x: 51, z: 49 }, { x: 51, z: 51 }, { x: 49, z: 51 }],
        parts: [{ x: 0, z: 0, w: 2, d: 2, h: .1, baseY: -2, colorHex: '#ccc', walkSurface: 'floor' }] } as GroundWorld['buildings'][number]);
      if (obstruction === 'road') f.world.ground.roads.push({ points: [{ x: 30, z: 50 }, { x: 70, z: 50 }], widthM: 1 });
      if (obstruction === 'unmounted') f.world.surfaces.supportReadyAt = () => false;
      const before = f.source.volume.snapshot(), r = prepareFreshCellarGround(f);
      expect(r).toMatchObject({ ok: false, stage: 'removal', reason: obstruction === 'structure' ? 'structural-contact' :
        obstruction === 'road' ? 'surface-reservation' : 'unmounted-geometry' });
      expect(f.source.volume.snapshot()).toEqual(before);
    }
  });
});
