import {describe, expect, it} from 'vitest';
import {observeDoorUse} from '../doorSourceObservation';
import type {FurnishingPick} from '../groundFurnishingInteraction';
import {generateBuilding} from '@/systems/worldforge/interior/generateBuilding';
import {buildingPlanSignature} from '@/systems/worldforge/interior/buildingSource';
import {buildInteriorParts} from '@/systems/worldforge/bridge/interiorParts';
import {rootSeedPath} from '@/systems/worldforge/seedPath';
import {generateHousehold} from '@/systems/worldforge/town/household';
import observed from '@/systems/worldforge/interior/__tests__/fixtures/observedBuildingSources.json';
import type {ObservedBuildingSource} from '@/systems/worldforge/interior/buildingSource';
import {proposeHouseholdLivingPlan} from '@/systems/worldforge/interior/householdLivingPlan';
import {canonicalTownSeedPath} from '@/systems/worldforge/town/canonicalTown';

function fixture() {
  const plan = structuredClone(generateBuilding({buildingId: 35, type: 'inn', seedPath: rootSeedPath(17), storeys: 2}));
  const part = buildInteriorParts({id: 35, role: 'house', storeys: 2,
    footprint: [[0,0],[plan.widthFt,0],[plan.widthFt,plan.depthFt],[0,plan.depthFt]]},
    rootSeedPath(17), 6.096, [], plan).find(p => p.door?.level === 0 && plan.floors[0].doors[p.door.index].isEntry)!;
  const pick: FurnishingPick = {siteId: 'wf-plot-675-35', part,
    transform: {groupX: 10, groupZ: 20, surfaceY: 0, rotationY: 0, doorZSign: -1}};
  const player = {xM: 10+part.x-part.door!.swingX*.6, yM: 0, zM: 20+part.z-part.door!.swingZ*.6};
  const source = {worldSeed: 17, burgId: 675, plotId: 35, cellId: 4337, observedAt: '0351-01-06T23:49:02.000Z',
    position: {tileX: 4337, tileY: 0, ...player},
    site: {xM: 10, zM: 20, surfaceY: 0, rotationY: 0, doorZSign: -1},
    historySignature: 'null', plan, workplaceOnly: true,
    household: generateHousehold(rootSeedPath(17), 'home-34', 4, 'townhouse'),
    manifests: [{level: 1, furnishingIndex: 1, kind: 'chest', ownerHomeId: 'home-34', entries: [{itemId: 'silver_piece', qty: 3}]}]};
  return {plan, pick, player, open: false, observation: {registered: true, source, mountedSignature: buildingPlanSignature(plan)}};
}

describe('source observation at a reached door', () => {
  it('retains the unchanged building, people, private contents and feet without requiring interior furniture reach', () => {
    const input = fixture(), before = structuredClone(input);
    const result = observeDoorUse(input);
    expect(result.error).toBeNull(); expect(result.source).toBeDefined();
    expect(result.source!.plan).toEqual(before.plan);
    expect(result.source!.household).toEqual(before.observation.source.household);
    expect(result.source!.manifests).toEqual(before.observation.source.manifests);
    expect(result.source!.position).toEqual(before.observation.source.position);
    expect(result.source!.provenance).toBe('observed');
    expect(input).toEqual(before);
    input.observation.source.manifests[0].entries[0].qty = 999;
    expect(result.source!.manifests[0].entries[0].qty).toBe(3);
  });

  it('keeps ordinary legacy door use when capture facts are unavailable', () => {
    const {observation, ...input} = fixture();
    expect(observeDoorUse(input)).toEqual({error: null});
  });

  it('does not freeze a household before canonical registration', () => {
    const input = fixture(); input.observation.registered = false;
    expect(observeDoorUse(input)).toEqual({error: null});
  });

  it('refuses a remote, missing or wrong-floor body before producing a source', () => {
    for (const player of [null, {xM: 100, yM: 0, zM: 100}, {xM: 10, yM: 20, zM: 20}]) {
      const result = observeDoorUse({...fixture(), player});
      expect(result.error).toBeTruthy(); expect(result.source).toBeUndefined();
    }
  });

  it('refuses a mismatched mounted plan instead of recording a newer reconstruction', () => {
    const input = fixture(); input.observation.mountedSignature = 'blueprint-v1:other';
    expect(observeDoorUse(input).error).toContain('rendered building source');
  });

  it('binds the observation to the reached site, transform and actual position', () => {
    for (const change of ['site', 'transform', 'position', 'plan']) {
      const input = fixture();
      if (change === 'site') input.pick.siteId = 'wf-plot-675-36';
      if (change === 'transform') input.observation.source.site.xM += 1;
      if (change === 'position') input.observation.source.position.xM += 1;
      if (change === 'plan') input.observation.source.plan = structuredClone(input.plan);
      const result = observeDoorUse(input);
      expect(result.error).toContain('no longer matches'); expect(result.source).toBeUndefined();
    }
  });

  it('does not capture a stale door or bypass its swing refusal', () => {
    const stale = fixture(); stale.pick.part = {...stale.pick.part, door: {...stale.pick.part.door!, id: 'old-door'}};
    expect(observeDoorUse(stale).source).toBeUndefined();
    const blocked = fixture();
    blocked.player = {xM: 10+blocked.pick.part.x, yM: 0, zM: 20+blocked.pick.part.z};
    expect(observeDoorUse(blocked).error).toBeTruthy();
    expect(observeDoorUse(blocked).source).toBeUndefined();
  });

  it('keeps private-room consent separate from physically reachable source observation', () => {
    const home = observed.home as unknown as ObservedBuildingSource;
    const seed = canonicalTownSeedPath(home.worldSeed, home.burgId);
    const out = proposeHouseholdLivingPlan(home.plan, seed, {privateDoorLeaves: true,
      ageByTag: {'child:0':8,'child:1':9,'child:2':4,'child:3':8,'child:4':4}})!;
    const part = buildInteriorParts({id:34, role:'house', storeys:4,
      footprint:[[0,0],[30,0],[30,20],[0,20]]}, seed, 12.192, [], out.plan).find(p=>p.door?.privateRoomId!==undefined)!;
    const transform = {groupX:100, groupZ:200, surfaceY:2, rotationY:0, doorZSign:-1};
    const player = {xM:100+part.x-part.door!.swingX*.8, zM:200+part.z-part.door!.swingZ*.8,
      yM:2+part.baseY!, radiusM:.25, heightM:1.9};
    const input = {plan:out.plan, pick:{siteId:'wf-plot-675-34',part,transform}, player, open:false,
      bodies:new Map([['player',player]]), observation:{registered:true, mountedSignature:buildingPlanSignature(out.plan),
        source:{...fixture().observation.source, plotId:34, plan:out.plan, household:home.household, manifests:home.manifests,
          position:{tileX:home.cellId,tileY:0,...player},
          site:{xM:100,zM:200,surfaceY:2,rotationY:0,doorZSign:-1}}}};
    expect(observeDoorUse(input).error).toContain('private');
    expect(observeDoorUse(input).source).toBeUndefined();
    const allowed = observeDoorUse({...input, privateRoomAccess:new Set([part.door!.level+':'+part.door!.privateRoomId])});
    expect(allowed.error).toBeNull(); expect(allowed.source!.manifests).toEqual(home.manifests);
  });
});
