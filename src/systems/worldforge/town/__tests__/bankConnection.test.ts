import { describe, expect, it } from 'vitest';
import { connectVillageBanks } from '../bankConnection';
import { polygonsIntersect, type TownPlan } from '../townEngine';
import type { Pt } from '../../submap/submapEngine';

const river: Pt[][] = [[[0, -60], [0, 0], [0, 60]]];
const street = (...centerline: Pt[]): TownPlan['streetNetwork'][number] =>
  ({ centerline, width: 12, role: 'spine', tier: 'street' });
const village = (): TownPlan => ({
  form: 'lanes', footprint: [[-100,-100],[100,-100],[100,100],[-100,100]],
  streetNetwork: [street([-80, 0], [-32, 0]), street([32, 0], [80, 0])],
  walls: { ring: [], gatehouses: [], waterGates: [] },
  plots: [], civic: [], core: [], wards: [], streets: [], outskirts: [], openLand: [], courtyards: [], farmsteads: [],
});
const connect = (plan: TownPlan) => connectVillageBanks(plan, river, 32, 1);

describe('village bank connectivity', () => {
  it('joins real street ends across a river vertex once and preserves the original plan', () => {
    const plan = village();
    const connected = connect(plan);
    expect(connected.streetNetwork[2].centerline).toEqual([[-32, 0], [32, 0]]);
    expect(connected.civic.map(c => c.kind)).toEqual(['bridge']);
    expect(connect(connected)).toBe(connected);
    expect(plan).toEqual(village());
  });

  it('recognizes an existing dry detour, including T junctions', () => {
    const plan = village();
    plan.streetNetwork.push(street([-56, 0], [-56, 90], [56, 90], [56, 0]));
    expect(connect(plan)).toBe(plan);
  });

  it('leaves a coast, same-bank roads and existing crossings alone', () => {
    const plan = village();
    expect(connectVillageBanks(plan, [], 32, 1)).toBe(plan);
    expect(connectVillageBanks(plan, [[[0, -60], [0, -10]]], 32, 1)).toBe(plan);
    plan.civic.push({ kind: 'bridge', wardIndex: -1, polygon: [[-30,20],[30,20],[30,34],[-30,34]] });
    expect(connect(plan)).toBe(plan);
  });

  it('bends around a landing and declines the span if both approaches are built over', () => {
    const plan = village();
    const dock: Pt[] = [[5,-5],[22,-5],[22,5],[5,5]];
    plan.civic.push({ kind: 'dock', polygon: dock, wardIndex: -1 });
    const connected = connect(plan);
    expect(connected.streetNetwork[2].centerline).toHaveLength(4);
    expect(polygonsIntersect(connected.civic[1].polygon, dock)).toBe(false);
    expect(connect(plan)).toEqual(connected);
    for (const z of [-10, 10]) {
      plan.plots.push({ frontageEdge: 0, polygon: [[-35,z-2],[-29,z-2],[-29,z+2],[-35,z+2]] });
    }
    expect(connect(plan)).toBe(plan);
  });
});
