/** Measured opening geometry is a separate gate from a complete furnished
 * route or saved-source admission. Never make a passing width check stand in
 * for those outcomes, or resize a body to qualify an existing doorway. */
import {describe, expect, it} from 'vitest';
import {generateBuilding} from '../generateBuilding';
import {blueprintSiteOrigin, openingWidthFt, type BlueprintPlan} from '../blueprintTypes';
import {proposeBuildingEntrance, type EntranceBody} from '../buildingEntrance';
import {rootSeedPath} from '../../seedPath';
import {buildInteriorParts} from '../../bridge/interiorParts';
import {isGroundBodyClear} from '../../../world3d/groundBuildingMotion';
import type {GroundWorld} from '../../bridge/groundChunkLoader';
import {buildingPlanSignature} from '../buildingSource';

// Actual native standing envelope recorded at The Old Salve. The tail depth
// is retained even though opening width is measured across the aligned body.
const dragonborn: EntranceBody = {id: 'measured-dragonborn', heightM: 1.9670079586082938,
  footprint: {minXM: -0.5339325070381163, maxXM: 0.5339325070381163,
    minZM: -0.9216538071632384, maxZM: 0.5174693617618027}};
function fixture(seed = 42, rectangular = true) {
  const plan = generateBuilding({buildingId: 7, type: 'shop', seedPath: rootSeedPath(seed),
    ...(rectangular ? {maxWidthFt: 30, maxDepthFt: 30, ensemble: {blockKey: 'fixture', kind: 'detached' as const,
      partyWallLeft: false, partyWallRight: false, eaveStoreys: 2 as const, lotProfile: 'full-envelope' as const,
      ensembleSignature: 'rectangular-opening-fixture'}} : {}),
    style: {cultureType: 'River', climate: 'temperate', wealth: 'common', ageBand: 'aged'}});
  const floor = plan.floors.find(f => f.level === 0)!;
  const doorIndex = floor.doors.findIndex(d => d.isEntry);
  return {plan, floor, doorIndex, input: {level: 0, doorIndex, storeyHeightFt: 10, bodies: [dragonborn]}};
}
function proposed(plan: BlueprintPlan, input: ReturnType<typeof fixture>['input']) {
  const result = proposeBuildingEntrance(plan, input);
  if (!result.ok) throw Error(result.reason);
  return result.proposal;
}

describe('measured building entrance proposals', () => {
  it('preserves the building, all rooms, goods joins and door identity while widening for the actual body', () => {
    const {plan, input} = fixture(), before = structuredClone(plan), bodyBefore = structuredClone(dragonborn);
    const proposal = proposed(plan, input);
    expect(proposal.entrance).toMatchObject({previousWidthFt: 3, widthFt: 4.5});
    expect(proposal.requiredWidthM).toBeGreaterThan(1.36);
    expect(proposal.sourcePlanSignature).toBe(buildingPlanSignature(before));
    expect(proposal.planSignature).toBe(buildingPlanSignature(proposal.plan));
    expect(proposal.planSignature).not.toBe(proposal.sourcePlanSignature);
    expect(proposal.bodies[0]).toEqual(bodyBefore);
    const restored = structuredClone(proposal.plan);
    delete restored.floors.find(f => f.level === 0)!.doors[input.doorIndex].clearWidthFt;
    expect(restored).toEqual(before);
    expect(plan).toEqual(before);
    expect(dragonborn).toEqual(bodyBefore);
    proposal.bodies[0].footprint.maxXM = 99;
    expect(dragonborn).toEqual(bodyBefore);
    expect(proposal.status).toBe('unadmitted');
    expect(proposal.requiredChecks).toContain('furnished-inside-and-exit');
    expect(proposal.requiredChecks).toContain('saved-source-admission');
  });

  it('changes the masonry opening and physical leaf together, without changing the door key', () => {
    const {plan, input} = fixture(), proposal = proposed(plan, input);
    const partsFor = (p: BlueprintPlan) => buildInteriorParts({id: 7, role: 'market', storeys: 2,
      footprint: [[0, 0], [30, 0], [30, 30], [0, 30]]}, rootSeedPath(42),
      p.floors.filter(f => f.level >= 0).length * 3.048, [], p);
    const oldParts = partsFor(plan), newParts = partsFor(proposal.plan);
    const oldLeaf = oldParts.find(p => p.door?.index === input.doorIndex && p.door.level === 0)!;
    const newLeaf = newParts.find(p => p.door?.index === input.doorIndex && p.door.level === 0)!;
    expect(newLeaf.door).toEqual(oldLeaf.door);
    const entry = plan.floors.find(f => f.level === 0)!.doors[input.doorIndex];
    expect(entry.axis === 'x' ? newLeaf.w : newLeaf.d).toBeCloseTo(1.3716);
    expect(newLeaf.h).toBe(oldLeaf.h);

    // Isolate the opening from furniture for this stance test only. The full
    // proposed plan above retains furnishings; its routes remain unqualified.
    const groundFor = (parts: typeof oldParts): GroundWorld => ({cols: 32, rows: 32,
      heights: Array(1024).fill(0), biomeIds: Array(1024).fill('plains'), extentMetersX: 48, extentMetersZ: 48,
      features: [], props: [], hostiles: [], hiddenSites: [], dungeonEntrances: [], roads: [], walls: [],
      waterBodies: [], decks: [], gatehouses: [], towns: [], rosters: [], occupants: [], rivers: [],
      buildings: [{id: 'wf-plot-1-7', xM: 24, zM: 24, name: 'Opening fixture',
        role: 'market', heightM: 6.096, wallWidthM: plan.widthFt * .3048, wallDepthM: plan.depthFt * .3048,
        cornersM: [{x: 20, z: 20}, {x: 28, z: 20}, {x: 28, z: 28}, {x: 20, z: 28}],
        parts: parts.filter(p => !p.furnishing)}]});
    const origin = blueprintSiteOrigin(plan), point = {xM: 24 + (entry.x - origin.x) * .3048,
      zM: 24 + (entry.y - origin.y) * .3048, yM: .12192};
    const footprint = {...dragonborn.footprint, yawRad: Math.atan2(entry.openDir.nx, entry.openDir.ny)};
    const openDoors = new Set(['wf-plot-1-7/' + oldLeaf.door!.id]);
    expect(isGroundBodyClear(groundFor(oldParts), point, dragonborn.heightM, footprint, openDoors)).toBe(false);
    expect(isGroundBodyClear(groundFor(newParts), point, dragonborn.heightM, footprint, openDoors)).toBe(true);
  });

  it('refuses the notched shop where a perpendicular exterior wall still occupies the widened cell', () => {
    const {plan, input} = fixture(42, false), before = structuredClone(plan);
    expect(proposeBuildingEntrance(plan, input)).toEqual({ok: false, reason: 'opening-obstructed'});
    expect(plan).toEqual(before);
  });

  it('uses the whole intended population and refuses an opening that needs a larger structural bay', () => {
    const {plan, input} = fixture();
    const huge = {...dragonborn, id: 'larger-occupant', footprint: {...dragonborn.footprint, minXM: -.8, maxXM: .8}};
    expect(proposeBuildingEntrance(plan, {...input, bodies: [dragonborn, huge]}))
      .toEqual({ok: false, reason: 'structural-bay-too-small'});
    const tall = {...dragonborn, heightM: 2.3};
    expect(proposeBuildingEntrance(plan, {...input, bodies: [tall]}))
      .toEqual({ok: false, reason: 'insufficient-headroom'});
  });

  it('retains meaningful smaller openings and never shrinks an existing larger opening', () => {
    const {plan, input} = fixture();
    const small = {...dragonborn, footprint: {minXM: -.25, maxXM: .25, minZM: -.3, maxZM: .3}};
    expect(proposeBuildingEntrance(plan, {...input, bodies: [small]}))
      .toEqual({ok: false, reason: 'already-wide-enough'});
    const after = proposed(plan, input).plan;
    expect(proposeBuildingEntrance(after, input)).toEqual({ok: false, reason: 'already-wide-enough'});
  });

  it('refuses unknown body dimensions, duplicate identities and an internal or upper-floor door', () => {
    const {plan, input} = fixture();
    expect(proposeBuildingEntrance(plan, {...input, bodies: [dragonborn, dragonborn]})).toMatchObject({ok: false});
    expect(proposeBuildingEntrance(plan, {...input, bodies: [{...dragonborn, heightM: NaN}]})).toMatchObject({ok: false});
    expect(proposeBuildingEntrance(plan, {...input, bodies: [null as never]})).toMatchObject({ok: false});
    expect(proposeBuildingEntrance(plan, {...input, sideClearanceM: 0})).toMatchObject({ok: false});
    expect(proposeBuildingEntrance(plan, {...input, doorIndex: -1})).toEqual({ok: false, reason: 'invalid-entrance'});
    expect(proposeBuildingEntrance(plan, {...input, level: 1})).toEqual({ok: false, reason: 'invalid-entrance'});
  });

  it('shares the original excavated-home rounding and refuses capacity overflow rather than clamping', () => {
    for (const width of [1.2, 1.3, 1.3716, 1.4, 1.5, 1.524])
      expect(openingWidthFt(width, 4.5)).toBe(Math.max(4.5, Math.ceil(width / .3048 * 2) / 2));
    expect(openingWidthFt(1.525, 4.5)).toBeUndefined();
    expect(openingWidthFt(NaN)).toBeUndefined();
  });
});
