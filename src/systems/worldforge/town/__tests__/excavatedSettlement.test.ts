/**
 * Reserve underground space without losing buildings, identities or clearance.
 * These are generator geometry checks, not geological or gameplay acceptance.
 */
import { describe, expect, it } from 'vitest';
import { proposeExcavatedSettlement, type ExcavatedSettlementInput } from '../excavatedSettlement';
import { reachableSettlementSpaces, type SettlementSpace } from '../settlementTopology';

function inputFor(seed: number): ExcavatedSettlementInput {
  return {
    seedPath: `wf:${seed}/burg:7`, siteSourceKey: 'survey:mountain-7',
    rockEnvelope: { x: 100, y: 200, width: 220, height: 400, bottomElevationFt: -70, topElevationFt: 0 },
    floorElevationFt: -40, passageWidthFt: 8, passageHeightFt: 10, rockMarginFt: 6,
    buildings: [
      { buildingId: 3, identityKey: 'existing-home:a', widthFt: 21, depthFt: 26, clearHeightFt: 9 },
      { buildingId: 8, identityKey: 'existing-workshop:b', widthFt: 46, depthFt: 31, clearHeightFt: 15 },
      { buildingId: 11, identityKey: 'existing-home:c', widthFt: 31, depthFt: 21, clearHeightFt: 12 },
      { buildingId: 12, identityKey: 'existing-storage:d', widthFt: 11, depthFt: 3, clearHeightFt: 9 },
      { buildingId: 90, identityKey: 'existing-hall:e', widthFt: 50, depthFt: 42, clearHeightFt: 20 },
    ],
  };
}

function planFor(input: ExcavatedSettlementInput) {
  const result = proposeExcavatedSettlement(input);
  if (!result.ok) throw new Error(`Unexpected proposal refusal: ${result.reason}`);
  return result.proposal;
}

describe('excavated settlement proposals', () => {
  it('keeps every supplied building identity and required envelope over varied layouts', () => {
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const input = inputFor(seed);
      const before = JSON.stringify(input);
      const plan = planFor(input);
      const spaces = new Map(plan.spaces.map(space => [space.id, space]));
      expect(JSON.stringify(input)).toBe(before);
      expect(plan.status).toBe('proposal');
      expect(plan.buildings).toHaveLength(input.buildings.length);
      expect(plan.siteSourceKey).toBe(input.siteSourceKey);
      for (const request of input.buildings) {
        const site = plan.buildings.find(building => building.buildingId === request.buildingId)!;
        const space = spaces.get(site.spaceId)!;
        expect(site.identityKey).toBe(request.identityKey);
        expect(site.seedPath).toBe(`${input.seedPath}/building:${request.buildingId}`);
        expect(space.bounds.width).toBeGreaterThanOrEqual(request.widthFt);
        expect(space.bounds.height).toBeGreaterThanOrEqual(request.depthFt);
        expect(space.clearHeightFt).toBe(request.clearHeightFt);
      }
      expect(reachableSettlementSpaces(plan.spaces, plan.connections, plan.entranceSpaceId, ['walk']).size)
        .toBe(plan.spaces.length);
      for (const space of plan.spaces) {
        expect(space.bounds.x).toBeGreaterThanOrEqual(input.rockEnvelope.x);
        expect(space.bounds.y).toBeGreaterThanOrEqual(input.rockEnvelope.y);
        expect(space.bounds.x + space.bounds.width).toBeLessThanOrEqual(input.rockEnvelope.x + input.rockEnvelope.width);
        expect(space.bounds.y + space.bounds.height).toBeLessThanOrEqual(input.rockEnvelope.y + input.rockEnvelope.height);
        expect(space.floorElevationFt).toBe(-40);
      }
      const chambers = plan.spaces.filter(space => space.kind === 'chamber');
      for (let i = 0; i < chambers.length; i++) for (let j = i + 1; j < chambers.length; j++) {
        const a = chambers[i].bounds, b = chambers[j].bounds;
        expect(a.x + a.width <= b.x || b.x + b.width <= a.x ||
          a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
      }
      // Each opening touches both named spaces, fits their north/south extent,
      // and keeps the full required gallery width even at a shallow store.
      for (const edge of plan.connections) {
        expect(edge.opening.widthFt).toBeGreaterThanOrEqual(input.passageWidthFt);
        for (const id of [edge.from, edge.to]) {
          const space = spaces.get(id)!;
          const b = space.bounds;
          expect(edge.opening.x === b.x || edge.opening.x === b.x + b.width).toBe(true);
          expect(edge.opening.y - edge.opening.widthFt / 2).toBeGreaterThanOrEqual(b.y);
          expect(edge.opening.y + edge.opening.widthFt / 2).toBeLessThanOrEqual(b.y + b.height);
          expect(edge.opening.heightFt).toBeLessThanOrEqual(space.clearHeightFt);
        }
      }
      layouts.add(JSON.stringify(plan.spaces));
    }
    expect(layouts.size).toBeGreaterThan(10);
  });

  it('is deterministic across enumeration order and survives a plain JSON round trip', () => {
    const input = inputFor(17);
    const original = planFor(input);
    expect(planFor({ ...input, buildings: [...input.buildings].reverse() })).toEqual(original);
    expect(JSON.parse(JSON.stringify(original))).toEqual(original);
  });

  it.each(['width', 'height', 'topElevationFt', 'bottomElevationFt'] as const)(
    'refuses an inadequate %s without dropping or resizing any requested home', key => {
      const input = inputFor(1);
      const changes = { width: 30, height: 20, topElevationFt: -35, bottomElevationFt: -45 };
      input.rockEnvelope[key] = changes[key];
      const before = JSON.stringify(input);
      expect(proposeExcavatedSettlement(input)).toEqual({ ok: false, reason: 'insufficient-rock-envelope' });
      expect(JSON.stringify(input)).toBe(before);
    },
  );

  it('refuses duplicate identities rather than merging separate home and work records', () => {
    const input = inputFor(1);
    const duplicate = { ...input.buildings[1], identityKey: input.buildings[0].identityKey };
    expect(proposeExcavatedSettlement({ ...input, buildings: [input.buildings[0], duplicate] }))
      .toEqual({ ok: false, reason: 'invalid-input' });
  });

  it.each([NaN, Infinity, -1, 0])('refuses malformed passage dimensions %s', width => {
    expect(proposeExcavatedSettlement({ ...inputFor(1), passageWidthFt: width }))
      .toEqual({ ok: false, reason: 'invalid-input' });
  });
});

describe('vertical settlement graph limits', () => {
  const spaces: SettlementSpace[] = [0, 20, -20].map((elevation, i) => ({
    id: `level:${i}`, kind: 'platform', bounds: { x: 0, y: 0, width: 20, height: 20 },
    floorElevationFt: elevation, clearHeightFt: 10,
  }));
  const flight = { id: 'flight', from: 'level:0', to: 'level:1', traversal: 'fly' as const,
    opening: { x: 0, y: 0, elevationFt: 0, widthFt: 10, heightFt: 10 } };

  it('does not connect stacked spaces by horizontal overlap or give walkers flight routes', () => {
    expect([...reachableSettlementSpaces(spaces, [flight], 'level:0', ['walk'])]).toEqual(['level:0']);
    expect([...reachableSettlementSpaces(spaces, [flight], 'level:0', ['walk', 'fly'])])
      .toEqual(['level:0', 'level:1']);
  });

  it('refuses broken references instead of reporting a misleading connected settlement', () => {
    expect(() => reachableSettlementSpaces(spaces, [{ ...flight, to: 'missing' }], 'level:0', ['walk']))
      .toThrow('unknown space');
    expect(() => reachableSettlementSpaces([...spaces, spaces[0]], [], 'level:0', ['walk']))
      .toThrow('unique');
  });
});
