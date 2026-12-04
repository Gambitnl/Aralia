/** Underground room programs must fit real furniture without discarding people. */
import { describe, expect, it } from 'vitest';
import { proposeExcavatedHome, type ExcavatedHomeInput } from '../excavatedHome';
import { householdLivingGeometryIssues } from '../householdLivingPlan';
import { ruralFamilyMissingBeds, ruralFamilyMissingSeats, ruralFamilyPrivateAccessIssues } from '../ruralFamilyLayout';
import { furnishingRecipeKinds } from '../furnish';
import { proposeInhabitedExcavatedSettlement, type InhabitedExcavatedInput } from '../../town/inhabitedExcavatedSettlement';
import { Material, VoxelVolume } from '../../terrain/voxelVolume';

function inputFor(seed = 42): ExcavatedHomeInput {
  return { buildingId: 7, seedPath: `wf:${seed}/burg:3/home:7`, type: 'cottage', maxWidthFt: 80, maxDepthFt: 150,
    clearHeightFt: 10, body: { walkingWidthM: 1.2, heightM: 2 }, ageByTag: { 'child:0': 4, 'child:1': 10 },
    household: { homeId: 'home:retained-7', trade: 'labourer', worksAtHome: false, wealth: 'common', slots: [
      { tag: 'head', role: 'head', ageBand: 'adult' }, { tag: 'spouse', role: 'spouse', ageBand: 'adult' },
      { tag: 'child:0', role: 'child', ageBand: 'child' }, { tag: 'child:1', role: 'child', ageBand: 'child' },
    ] } };
}

function homeFor(input: ExcavatedHomeInput) {
  const result = proposeExcavatedHome(input);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.proposal;
}

describe('excavated inhabited home', () => {
  it('provides separate shared living, cooking, storage and assigned beds behind independent doors', () => {
    const input = inputFor();
    const before = JSON.stringify(input);
    const proposal = homeFor(input), plan = proposal.plan, floor = plan.floors[0];
    expect(proposal.status).toBe('proposal');
    expect(proposal.requiredUtilities).toEqual(['fresh-air', 'hearth-exhaust', 'water-and-drainage']);
    expect(plan.household).toEqual(input.household);
    expect(floor.windows).toEqual([]);
    expect(plan.roof).toBeUndefined();
    expect(plan.stairs).toEqual([]);
    for (const activity of ['meal', 'hearthside'] as const) {
      expect(proposal.sharedStandingCapacity[activity].map(s => s.slotTag).sort()).toEqual(input.household.slots.map(s => s.tag).sort());
      expect(new Set(proposal.sharedStandingCapacity[activity].map(s => s.xFt + ':' + s.yFt)).size).toBe(input.household.slots.length);
    }
    expect(ruralFamilyMissingBeds(plan)).toBe(0);
    expect(ruralFamilyMissingSeats(plan)).toBe(0);
    expect(ruralFamilyPrivateAccessIssues(plan)).toEqual([]);
    expect(householdLivingGeometryIssues(plan)).toEqual([]);
    for (const room of floor.rooms.filter(r => r.id !== 0)) {
      expect(floor.doors.filter(d => !d.isEntry && [d.a, d.b].includes(room.id))).toHaveLength(1);
      expect(floor.doors.some(d => d.a === 0 && d.b === room.id)).toBe(true);
      const kinds = floor.furnishings.filter(p => p.roomId === room.id).map(p => p.kind);
      for (const required of furnishingRecipeKinds(room.purpose).core) expect(kinds).toContain(required);
    }
    expect(JSON.stringify(input)).toBe(before);
  });

  it('refuses a tiny allocation rather than dropping sleepers or the shared rooms', () => {
    const input = { ...inputFor(), maxWidthFt: 20, maxDepthFt: 20 };
    expect(proposeExcavatedHome(input)).toMatchObject({ ok: false, reason: 'insufficient-furnished-space' });
  });

  it('retains staff, elders and lodgers as distinct sleeping claims in a wealthy household', () => {
    const input = inputFor();
    input.household.wealth = 'wealthy';
    input.household.slots.push({ tag: 'servant:0', role: 'servant', ageBand: 'adult' },
      { tag: 'elder:0', role: 'elder', ageBand: 'elder' }, { tag: 'lodger:0', role: 'lodger', ageBand: 'adult' });
    const plan = homeFor(input).plan;
    expect(plan.floors[0].rooms.some(r => r.purpose === 'study')).toBe(true);
    expect(plan.floors[0].rooms.some(r => r.purpose === 'counting-room')).toBe(true);
    for (const tag of ['servant:0', 'elder:0', 'lodger:0']) expect(plan.floors[0].rooms.some(r => r.forSlot === tag)).toBe(true);
    expect(plan.floors[0].furnishings.filter(p => p.kind === 'bed')).toHaveLength(input.household.slots.length);
    expect(ruralFamilyMissingBeds(plan)).toBe(0);
    expect(ruralFamilyPrivateAccessIssues(plan)).toEqual([]);
  });

  it('retains the forge and real agricultural storage for home occupations', () => {
    const smith = inputFor(); smith.type = 'smithy'; smith.household.trade = 'blacksmith'; smith.household.worksAtHome = true;
    const forge = homeFor(smith).plan.floors[0];
    expect(forge.rooms.some(r => r.purpose === 'forge' && r.cells.some(c => c.cy === 0))).toBe(true);
    expect(forge.furnishings.map(p => p.kind)).toEqual(expect.arrayContaining(['forge-hearth', 'anvil']));
    const farmer = inputFor(); farmer.type = 'farmstead'; farmer.household.trade = 'farmer'; farmer.household.worksAtHome = true;
    const plan = homeFor(farmer).plan;
    expect(plan.floors[0].rooms.some(r => r.purpose === 'storage')).toBe(true);
    expect(plan.floors[0].rooms.some(r => r.purpose === 'pantry')).toBe(true);
  });

  it('keeps deterministic side variation without changing identity or sleeping capacity', () => {
    const layouts = new Set<string>();
    for (const seed of [1, 2, 3, 4]) {
      const input = inputFor(seed), first = homeFor(input), again = homeFor(input);
      expect(first).toEqual(again);
      expect(first.plan.household?.homeId).toBe('home:retained-7');
      expect(ruralFamilyMissingBeds(first.plan)).toBe(0);
      layouts.add(JSON.stringify(first.plan.floors[0].rooms.map(r => [r.purpose, r.bbox, r.forSlot])));
    }
    expect(layouts.size).toBeGreaterThan(1);
  });

  it('requires known child ages and preserves explicit supported sharing exceptions', () => {
    const input = inputFor();
    input.ageByTag = {};
    expect(proposeExcavatedHome(input)).toEqual({ ok: false, reason: 'unknown-child-age' });
    input.ageByTag = inputFor().ageByTag;
    input.sleepingGroups = [['head'], ['spouse'], ['child:0', 'child:1']];
    expect(proposeExcavatedHome(input)).toEqual({ ok: false, reason: 'invalid-input' });
    input.sharingReason = 'Household requests separate adult rooms';
    const result = homeFor(input);
    expect(result.sleepingPolicy).toBe(input.sharingReason);
    expect(result.plan.floors[0].rooms.filter(r => r.forSlot).map(r => r.forSlot)).toEqual(['head', 'spouse', 'child:0,child:1']);
    input.sleepingGroups = [['head', 'spouse'], ['child:0']];
    expect(proposeExcavatedHome(input)).toEqual({ ok: false, reason: 'invalid-input' });
  });

  it('refuses unsupported body openings and headroom instead of shrinking bodies', () => {
    const input = inputFor();
    input.body = { walkingWidthM: 1.6, heightM: 2 };
    expect(proposeExcavatedHome(input)).toEqual({ ok: false, reason: 'unsupported-body-opening' });
    input.body = { walkingWidthM: 1.2, heightM: 3.1 };
    expect(proposeExcavatedHome(input)).toMatchObject({ ok: false, reason: 'insufficient-furnished-space', issues: ['headroom'] });
  });

  it('gives adult children individual rooms unless the household explicitly requests sharing', () => {
    const input = inputFor();
    input.household.slots.push({ tag: 'child:2', role: 'child', ageBand: 'adult' }, { tag: 'child:3', role: 'child', ageBand: 'adult' });
    input.ageByTag = { ...input.ageByTag, 'child:2': 25, 'child:3': 27 };
    const plan = homeFor(input).plan;
    expect(plan.floors[0].rooms.some(r => r.forSlot === 'child:2')).toBe(true);
    expect(plan.floors[0].rooms.some(r => r.forSlot === 'child:3')).toBe(true);
    expect(plan.floors[0].rooms.some(r => r.forSlot === 'child:0,child:1')).toBe(true);
    expect(ruralFamilyPrivateAccessIssues(plan)).toEqual([]);
    expect(ruralFamilyMissingBeds(plan)).toBe(0);
    input.sleepingGroups = [['head', 'spouse'], ['child:0', 'child:1'], ['child:2', 'child:3']];
    input.sharingReason = 'The two adult siblings request a shared room';
    expect(homeFor(input).plan.floors[0].rooms.some(r => r.forSlot === 'child:2,child:3')).toBe(true);
  });
});

function settlementInput(): InhabitedExcavatedInput {
  const { seedPath: _seed, ...home } = inputFor();
  const second = structuredClone(home);
  second.buildingId = 9; second.household.homeId = 'another-existing-home';
  second.household.trade = 'farmer'; second.household.worksAtHome = true;
  const volume = VoxelVolume.fromSnapshot({ cellsPerEdge: 128, cellsY: 64,
    brickUniform: new Uint8Array(16 * 16 * 8).fill(Material.Granite), brickCells: new Uint8Array() });
  return { seedPath: 'wf:42/burg:3', siteSourceKey: 'retained-volume:3', homes: [home, second],
    rockEnvelope: { x: 0, y: 0, width: 350, height: 350, bottomElevationFt: -80, topElevationFt: 30 },
    floorElevationFt: -30, passageWidthFt: 5, passageHeightFt: 10, rockMarginFt: 5,
    planOriginM: [0, 0, 0], ground: { volume, sourceKey: 'retained-volume:3', revision: 'epoch:11',
      originM: [-5, -40, -5], cellM: 1, cellHM: 1 } };
}

describe('inhabited excavated settlement composition', () => {
  it('places complete furnished homes with proper quarter-turns and exact reachable entrance alignment', () => {
    const input = settlementInput(), before = input.ground.volume.snapshot();
    const result = proposeInhabitedExcavatedSettlement(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.materialSurvey.revision).toBe('epoch:11');
    expect(result.proposal.homes.map(h => h.identityKey)).toEqual(['home:retained-7', 'another-existing-home']);
    // Branch width grows to contain the offset real door, not just its center.
    expect(result.proposal.settlement.spaces.find(s => s.id === 'passage:main')?.bounds.width).toBe(10);
    const directions = new Set<number>();
    for (const placed of result.proposal.homes) {
      const { frame, home } = placed;
      directions.add(frame.depthAxis.x);
      expect(frame.xAxis.x * frame.depthAxis.y - frame.xAxis.y * frame.depthAxis.x).toBe(1);
      const space = result.proposal.settlement.spaces.find(s => s.id === placed.spaceId)!;
      const opening = result.proposal.settlement.connections.find(c => c.to === placed.spaceId)!.opening;
      const branch = result.proposal.settlement.spaces.find(s => s.id === `passage:${placed.buildingId}`)!;
      for (const [x, y] of [[0, 0], [home.plan.widthFt, 0], [0, home.plan.depthFt], [home.plan.widthFt, home.plan.depthFt]]) {
        const px = frame.originFt.x + x * frame.xAxis.x + y * frame.depthAxis.x;
        const py = frame.originFt.y + x * frame.xAxis.y + y * frame.depthAxis.y;
        expect(px).toBeGreaterThanOrEqual(space.bounds.x - 1e-8);
        expect(px).toBeLessThanOrEqual(space.bounds.x + space.bounds.width + 1e-8);
        expect(py).toBeGreaterThanOrEqual(space.bounds.y - 1e-8);
        expect(py).toBeLessThanOrEqual(space.bounds.y + space.bounds.height + 1e-8);
      }
      const entry = home.plan.floors[0].doors.find(d => d.isEntry)!;
      expect(opening.x).toBe(frame.originFt.x);
      expect(opening.y).toBe(frame.originFt.y + entry.x * frame.xAxis.y);
      expect(opening.widthFt).toBe(entry.clearWidthFt);
      expect(opening.y - opening.widthFt / 2).toBeGreaterThanOrEqual(branch.bounds.y);
      expect(opening.y + opening.widthFt / 2).toBeLessThanOrEqual(branch.bounds.y + branch.bounds.height);
      expect(ruralFamilyMissingBeds(home.plan)).toBe(0);
    }
    expect(directions.size).toBe(2);
    expect(input.ground.volume.snapshot()).toEqual(before);
  });

  it('refuses the entire proposal when one household cannot fit, the site is too small or the source mismatches', () => {
    const input = settlementInput();
    input.homes[1].maxWidthFt = 15;
    expect(proposeInhabitedExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'home-refused', buildingId: 9 });
    input.homes[1].maxWidthFt = 80; input.rockEnvelope.width = 10;
    expect(proposeInhabitedExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'site-refused' });
    input.rockEnvelope.width = 350; input.ground.sourceKey = 'another-volume';
    expect(proposeInhabitedExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'ground-refused', detail: { reason: 'source-mismatch' } });
  });

  it('reserves approach headroom for the supplied body, not just the room ceiling', () => {
    const input = settlementInput();
    input.passageHeightFt = 5;
    for (const home of input.homes) home.body.heightM = 2.4;
    const result = proposeInhabitedExcavatedSettlement(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const passage of result.proposal.settlement.spaces.filter(s => s.kind === 'passage')) expect(passage.clearHeightFt * 0.3048).toBeGreaterThanOrEqual(2.7);
    for (const opening of result.proposal.settlement.connections) expect(opening.opening.heightFt * 0.3048).toBeGreaterThanOrEqual(2.7);
  });
});
