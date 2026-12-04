/** Full-body doorway approach proposals use real geometry and walking. These
 * tests deliberately keep proposal production separate from door permission,
 * saved-source admission and native gameplay qualification. */
import { describe, expect, it } from 'vitest';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { proposeResidentDoorApproach } from '../residentDoorApproach';
import type { CrowdGroundBody } from '../crowdGroundMotion';
import type { ActorSpace } from '../actorPersonalSpace';
import { groundWaterMovementAt } from '../groundWaterMovement';

const FT = .3048, key = 'wf-plot-1-10/entry';
const binding = { sourceIdentity: 'observed-source', burgId: 1, plotId: 10 };
const small: CrowdGroundBody = { standingHeightM: 1.7, radiusM: Math.hypot(.3, .2),
  footprint: { minXM: -.3, maxXM: .3, minZM: -.2, maxZM: .2, yawRad: 0 } };
function fixture(): GroundWorld {
  const g = { cols: 32, rows: 32, heights: Array(1024).fill(0), biomeIds: Array(1024).fill('plains'),
    extentMetersX: 48, extentMetersZ: 48, boundsFeet: { x: 1000, y: 2000 }, features: [], props: [],
    hostiles: [], hiddenSites: [], dungeonEntrances: [], roads: [], walls: [], waterBodies: [], decks: [],
    gatehouses: [], towns: [], rosters: [], occupants: [], rivers: [],
    buildings: [{ id: 'wf-plot-1-10', xM: 20, zM: 20, blueprintSignature: 'retained-blueprint',
      frontDoorOffsetX: 0, frontDoorOffsetZ: -2,
      cornersM: [{ x: 18, z: 18 }, { x: 22, z: 18 }, { x: 22, z: 22 }, { x: 18, z: 22 }],
      parts: [
        { x: -1.5, z: -2, w: 2, d: .2, h: 3, colorHex: '#654321' },
        { x: 1.5, z: -2, w: 2, d: .2, h: 3, colorHex: '#654321' },
        { x: 0, z: -2, w: 1, d: .2, h: .8, baseY: 2.2, colorHex: '#654321' },
        { x: 0, z: -2, w: 1, d: .06, h: 2.2, colorHex: '#754321',
          door: { id: 'entry', level: 0, index: 0, axis: 'x', swingX: 0, swingZ: 1 } },
      ] }],
    townPlans: [{ burgId: 1, plan: {}, streetGraph: { nodes: [], adj: [], segments: [],
      plotEntrances: new Map([[10, { plotId: 10, door: [20 / FT + 1000, 18 / FT + 2000],
        streetPoint: [25 / FT + 1000, 16 / FT + 2000] }]]) } }],
  } as unknown as GroundWorld;
  return g;
}
const context = () => ({ doors: new Set([key]), people: new Map() as ActorSpace });

describe('measured resident doorway approach proposal', () => {
  it('retains source endpoints, artifact origin and full outward/return traces without changing inputs', () => {
    const ground = fixture(), c = context(), before = structuredClone({ ground, c, small });
    const result = proposeResidentDoorApproach(ground, binding, [{ key: 'resident', body: small }], c);
    expect(result.kind).toBe('proposed');
    if (result.kind !== 'proposed') throw Error(JSON.stringify(result));
    expect(result).toMatchObject({ sourceIdentity: binding.sourceIdentity, buildingSignature: 'retained-blueprint', doorKey: key });
    expect(result.approachFeet[0]).toEqual(ground.townPlans![0].streetGraph!.plotEntrances.get(10)!.door);
    expect(result.approachFeet.at(-1)).toEqual(ground.townPlans![0].streetGraph!.plotEntrances.get(10)!.streetPoint);
    expect(result.approachFeet[1][0]).toBeCloseTo(20 / FT + 1000);
    expect(result.approachFeet[1][1]).toBeLessThan(18 / FT + 2000);
    const proof = result.bodyProofs[0];
    expect(proof.legEnds).toHaveLength(4);
    expect(proof.trace.at(-1)!.xM).toBeCloseTo(20);
    expect(proof.trace.at(-1)!.zM).toBeCloseTo(18);
    expect(proof.trace.every(p => p.yM === 0)).toBe(true);
    expect({ ground, c, small }).toEqual(before);
    result.approachFeet[0][0] = 999;
    result.bodyProofs[0].body.footprint.minXM = -99;
    expect({ ground, c, small }).toEqual(before);
  });

  it('finds a larger turning apron for a long measured body without shrinking it', () => {
    const long = { ...small, radiusM: Math.hypot(.3, .8),
      footprint: { ...small.footprint, minZM: -.8, maxZM: .8 } };
    const first = proposeResidentDoorApproach(fixture(), binding, [{ key: 'small', body: small }], context());
    const second = proposeResidentDoorApproach(fixture(), binding, [{ key: 'long', body: long }], context());
    expect(first.kind).toBe('proposed'); expect(second.kind).toBe('proposed');
    if (first.kind !== 'proposed' || second.kind !== 'proposed') throw Error(JSON.stringify({ first, second }));
    expect(second.approachFeet[1][1]).toBeLessThan(first.approachFeet[1][1]);
    expect(second.attempts.some(a => a.reason === 'turn-obstructed')).toBe(true);
    expect(second.bodyProofs[0].body).toEqual(long);
  });

  it('never opens the source leaf or treats unknown people as an empty entrance', () => {
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'resident', body: small }],
      { ...context(), doors: new Set() })).toMatchObject({ kind: 'refused', reason: 'source-door-closed' });
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'resident', body: small }],
      { ...context(), people: null })).toMatchObject({ kind: 'refused', reason: 'unmeasured-people' });
    const invalid = context();
    invalid.people.set('unmeasured', { xM: 30, zM: 30, yM: 0, radiusM: .1, heightM: 1.8,
      footprint: { minXM: -.5, maxXM: .5, minZM: -.3, maxZM: .3, yawRad: 0 } });
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'resident', body: small }], invalid))
      .toMatchObject({ kind: 'refused', reason: 'unmeasured-people' });
  });

  it('refuses the entire proposal when another measured user cannot fit the opening', () => {
    const wide = { ...small, radiusM: 1, footprint: { ...small.footprint, minXM: -.7, maxXM: .7 } };
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'fits', body: small }, { key: 'wide', body: wide }], context()))
      .toMatchObject({ kind: 'refused', reason: 'door:wide:initial-body-obstruction' });
    expect(proposeResidentDoorApproach(fixture(), binding,
      [{ key: 'tall', body: { ...small, standingHeightM: 2.4 } }], context()))
      .toMatchObject({ kind: 'refused', reason: 'door:tall:initial-body-obstruction' });
  });

  it('checks the complete dry path even when both endpoints are dry', () => {
    const g = fixture();
    g.rivers = [{ sourceKind: 'river', points: [{ x: 23, z: 10 }, { x: 23, z: 25 }], widthM: 1, waterlineY: [2, 2] }];
    expect(proposeResidentDoorApproach(g, binding, [{ key: 'resident', body: small }], context()))
      .toMatchObject({ kind: 'refused', reason: 'no-qualified-apron-within-bound' });
  });

  it('refuses published water wholly inside the footprint even when the center and corners are dry', () => {
    const g = fixture();
    g.waterBodies = [{ kind: 'lake', surfaceY: 2, pointsM: [
      { x: 20.13, z: 18.05 }, { x: 20.17, z: 18.05 },
      { x: 20.17, z: 18.15 }, { x: 20.13, z: 18.15 },
    ] }];
    for (const [xM, zM] of [[20, 18], [19.7, 17.8], [19.7, 18.2], [20.3, 17.8], [20.3, 18.2]])
      expect(groundWaterMovementAt(g, { xM, zM, yM: 0 }, small).mode).toBe('dry');
    expect(groundWaterMovementAt(g, { xM: 20.15, zM: 18.1, yM: 0 }, small).mode).toBe('blocked');
    expect(proposeResidentDoorApproach(g, binding, [{ key: 'resident', body: small }], context()))
      .toMatchObject({ kind: 'refused', reason: 'door:resident:initial-water-contact' });
  });

  it('refuses an unsupported strip rather than jumping to a later supported point', () => {
    const result = proposeResidentDoorApproach(fixture(), binding, [{ key: 'resident', body: small }], {
      ...context(), surfaces: { surfaceHeightsAt: () => [], intersectsBody: () => false,
        replacesTerrainAt: (x, _z) => x > 22 && x < 23,
        footprintSupportAt: () => ({regions:[],terrainReplacements:[[
          {x:22,z:0},{x:23,z:0},{x:23,z:48},{x:22,z:48},
        ]]}) },
    });
    expect(result).toMatchObject({ kind: 'refused', reason: 'no-qualified-apron-within-bound' });
  });

  it('keeps a current person at the street join as a barrier, without moving them', () => {
    const c = context();
    c.people.set('player', { xM: 25, zM: 16, yM: 0, radiusM: .5, heightM: 1.8,
      footprint: { minXM: -.35, maxXM: .35, minZM: -.3, maxZM: .3, yawRad: 0 } });
    const before = structuredClone(c.people);
    const result = proposeResidentDoorApproach(fixture(), binding, [{ key: 'resident', body: small }], c);
    expect(result.kind).toBe('refused');
    expect(result.attempts.some(a => a.reason === 'person-obstructed' || a.reason === 'turn-obstructed')).toBe(true);
    expect(c.people).toEqual(before);
  });

  it('refuses stale source-door joins and unmeasured or duplicate bodies', () => {
    const g = fixture(); g.townPlans![0].streetGraph!.plotEntrances.get(10)!.door[0] += 1;
    expect(proposeResidentDoorApproach(g, binding, [{ key: 'resident', body: small }], context()))
      .toMatchObject({ kind: 'refused', reason: 'mismatched-source-route' });
    expect(proposeResidentDoorApproach(fixture(), binding, [], context())).toMatchObject({ kind: 'refused' });
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'same', body: small }, { key: 'same', body: small }], context()))
      .toMatchObject({ kind: 'refused', reason: 'missing-or-duplicate-bodies' });
    expect(proposeResidentDoorApproach(fixture(), binding, [{ key: 'invalid', body: { ...small, radiusM: .1 } }], context()))
      .toMatchObject({ kind: 'refused', reason: 'door:invalid:incomplete-body-radius' });
  });
});
