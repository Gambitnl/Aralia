// @vitest-environment node
/** Real natural strata, ordinary generated parts and detached placement.
 * These are material/contact checks, not a live scene or load certification. */
import { describe, expect, it } from 'vitest';
import { generateBuilding } from '../../worldforge/interior/generateBuilding';
import { prepareCellarConstruction } from '../../worldforge/interior/cellarConstruction';
import { buildingPlanSignature } from '../../worldforge/interior/buildingSource';
import { buildInteriorParts } from '../../worldforge/bridge/interiorParts';
import { rootSeedPath } from '../../worldforge/seedPath';
import { resolveBuildingConstruction, type ArchitectureFamilyId } from '../../worldforge/town/buildingMaterials';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import type { HouseholdBrief } from '../../worldforge/interior/blueprintTypes';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import { metersToHeight } from '../config';
import { observePreparedExcavationWorld } from '../freshExcavationWorld';
import { prepareLinedCellarVolume } from '../linedCellarVolume';
import { prepareCellarFoundationMaterials } from '../cellarFoundationMaterials';
import { prepareExcavatedTerrainBoundary } from '../excavatedTerrainBoundary';
import { surveyExcavatedWorldEdits } from '../excavatedWorldConflicts';

function fixture(angle = 0, brick = false, storeyM = 3.048, biome = 'dirt') {
  const family: HouseholdBrief = { homeId: 'foundation-family', wealth: 'wealthy', trade: 'merchant', worksAtHome: false,
    slots: [{ tag: 'head', role: 'head', ageBand: 'adult' }, { tag: 'spouse', role: 'spouse', ageBand: 'adult' }],
    bedroomGroups: [['head', 'spouse']] };
  let base = generateBuilding({ buildingId: 6, type: 'cottage', seedPath: rootSeedPath(7), storeys: 1, basement: true,
    maxWidthFt: 60, maxDepthFt: 80, household: family, householdLayoutRecipe: 'household-demand-v2',
    style: { cultureType: brick ? 'River' : 'Generic', climate: 'temperate', wealth: 'common', ageBand: 'old' } });
  if (brick) {
    const style = base.styleResolved!;
    for (let i = 0; i < 100; i++) {
      const kit = resolveBuildingConstruction({ familyId: style.familyId as ArchitectureFamilyId,
        wealth: style.finishTier, standaloneKey: 'foundation-kit-' + i });
      if (kit.kitId === 'river-timber-tile') { base = { ...base, styleResolved: { ...style, construction: kit } }; break; }
    }
  }
  const lined = prepareCellarConstruction(base, 'temperate'); if (!lined.ok) throw Error(lined.reason);
  const plan = lined.plan, cos = Math.cos(angle), sin = Math.sin(angle);
  const cornersM = [[-30, -40], [30, -40], [30, 40], [-30, 40]].map(([x, z]) =>
    ({ x: 50 + (x * cos - z * sin) * .3048, z: 50 + (x * sin + z * cos) * .3048 }));
  const plot = { id: 6, role: 'house', footprint: cornersM.map(p => [p.x / .3048, p.z / .3048] as [number, number]),
    storeys: 1, buildingType: 'cottage' as const };
  const building = { id: 'foundation-fixture', xM: 50, zM: 50, cornersM,
    parts: buildInteriorParts(plot, rootSeedPath(7), storeyM, [], plan), heightM: storeyM,
    wallWidthM: plan.widthFt * .3048, wallDepthM: plan.depthFt * .3048, role: 'house', blueprintSignature: buildingPlanSignature(plan) };
  const world = { cols: 80, rows: 80, heights: new Array(6400).fill(metersToHeight(4)), biomeIds: new Array(6400).fill(biome),
    snowLineH: 100, artifactSeedPath: 'wf:foundation-test', buildings: [building], props: [], roads: [], walls: [], features: [], hiddenSites: [], dungeonEntrances: [] } as unknown as GroundWorld;
  const observed = observePreparedExcavationWorld(world, 2).observeVolume({ centerXM: 50, centerZM: 50, extentM: 48, cellM: .5, heightM: 16 });
  if (!observed.ok) throw Error(observed.reason);
  return { world, source: observed.source, plan, buildingId: building.id, maxWork: 8_000_000 };
}

describe('detached mineral foundation material placement', () => {
  for (const [angle, brick] of [[0, false], [.73, true]] as const)
    it('places the actual local masonry and packed bedding below the walking floor at ' + angle, () => {
      const f = fixture(angle, brick), before = structuredClone({ world: f.world, plan: f.plan }), original = f.source.volume.snapshot();
      const cut = prepareLinedCellarVolume(f); if (!cut.ok) throw Error(cut.reason);
      const result = prepareCellarFoundationMaterials(f); expect(result.ok, result.ok ? 'placed' : JSON.stringify(result)).toBe(true);
      if (!result.ok) throw Error(result.reason);
      const c = result.candidate, materials = c.constructionMaterials;
      expect(materials.placedByMaterial[brick ? Material.BrickMasonry : Material.StoneMasonry]).toBeGreaterThan(0);
      expect(materials.placedByMaterial[Material.PackedGravel]).toBeGreaterThan(0);
      expect(materials.contactColumns).toBeGreaterThan(0);
      expect(result.placementWork).toBeLessThanOrEqual(2_000_000);
      let changed = 0, intrusion = 0;
      for (let y = 0; y < c.volume.cellsY; y++) for (let z = 0; z < c.volume.cells; z++) for (let x = 0; x < c.volume.cells; x++) {
        if (c.volume.get(x, y, z) === cut.candidate.volume.get(x, y, z)) continue;
        changed++;
        if (c.originM[1] + (y + 1) * c.cellM > materials.floorTopM + 1e-7) intrusion++;
      }
      expect(changed * c.cellM ** 3).toBeCloseTo(materials.placedVolumeM3, 8);
      expect(intrusion).toBe(0);
      expect(c.candidateKey).not.toBe(cut.candidate.candidateKey);
      expect(prepareExcavatedTerrainBoundary(c, c.candidateKey).ok).toBe(true);
      // The existing excavation survey deliberately accepts removal only.
      // Installation needs a fresh, separately checked construction stage;
      // supplying a new material candidate must not bypass that safeguard.
      expect(surveyExcavatedWorldEdits({ original: f.source, candidate: c, maxWork: 8_000_000,
        world: { ground: f.world, sourceKey: f.source.sourceKey, revision: f.source.revision,
          surfaces: { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false } } }))
        .toMatchObject({ ok: false, reason: 'not-removal-only' });
      const restored = VoxelVolume.fromSnapshot(c.volume.snapshot()); expect(restored.snapshot()).toEqual(c.volume.snapshot());
      expect({ world: f.world, plan: f.plan }).toEqual(before); expect(f.source.volume.snapshot()).toEqual(original);
    });
  it('refuses missing profiles, stale sources and insufficient placement work without editing original ground', () => {
    const f = fixture(), before = f.source.volume.snapshot();
    expect(prepareCellarFoundationMaterials({ ...f, maxPlacementWork: 1 })).toEqual({ ok: false, reason: 'budget-exceeded' });
    const { cellarConstruction: _profile, ...unlined } = f.plan;
    expect(prepareCellarFoundationMaterials({ ...f, plan: unlined })).toEqual({ ok: false, reason: 'unsupported-cellar' });
    expect(prepareCellarFoundationMaterials({ ...f, source: { ...f.source } })).toEqual({ ok: false, reason: 'source-mismatch' });
    expect(f.source.volume.snapshot()).toEqual(before);
  });
  it('refuses soft natural bearing instead of silently treating all soil as rock', () => {
    // A low test storey puts its foundation in real canonical subsoil. This is
    // a refusal fixture, not a claim that such a storey is habitable.
    const f = fixture(0, false, 1, 'forest_floor'), before = f.source.volume.snapshot();
    const result = prepareCellarFoundationMaterials(f);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('unsupported-bearing');
    expect(f.source.volume.snapshot()).toEqual(before);
  });
});
