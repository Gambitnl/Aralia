/** Feature routes remain source proposals, never actor arrival or trade proof.
 * Actual obstacles are admitted as full segments by the caller's body owner. */
import {describe, expect, it} from 'vitest';
import type {TownPlan} from '../../artifacts';
import {buildStreetGraph, pathLength, type Point} from '../../roster/agentPath';
import {planMarketStallApproach,marketStallApproachSteps, type MarketStallApproachRequest} from '../marketStallApproach';

const sourceId = 'burg:5:ward:0:stall:0';
function fixture() {
  const polygon: Point[] = [[25, 20], [35, 20], [35, 27], [25, 27]];
  const ground = {wardIndex: 0, civicKind: 'plaza', setPiece: 'market', grounds: [[0, 0], [60, 0], [60, 60], [0, 60]],
    forecourt: [], features: [{kind: 'stall', polygon}]};
  const plan = {burgId: 5, plots: [{id: 1, role: 'market', footprint: [[-10, -20], [0, -20], [0, -10], [-10, -10]]}],
    streets: [{id: 1, widthFt: 12, centerline: [[-20, -5], [70, -5]]}], civicGrounds: [ground]} as unknown as TownPlan;
  const clear = (point: Point) => !(point[0] >= 24 && point[0] <= 36 && point[1] >= 19 && point[1] <= 28);
  const segmentClear = (a: Point, b: Point) => {
    const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 4));
    return Array.from({length: count + 1}, (_, i) => clear([a[0] + (b[0] - a[0]) * i / count, a[1] + (b[1] - a[1]) * i / count])).every(Boolean);
  };
  const request: MarketStallApproachRequest = {plan, graph: buildStreetGraph(plan), shopPlotId: 1, sourceId,
    radiusFt: 1, walkMetersPerSecond: 1.2, pointClear: clear, segmentClear};
  return {plan, ground, polygon, request, clear};
}
describe('source stall approaches', () => {
  it('resumes the same admitted result without draining clearance work in one step',()=>{
    const f=fixture(),expected=planMarketStallApproach(f.request);let probes=0;
    const steps=marketStallApproachSteps({...f.request,pointClear:p=>{probes++;return f.request.pointClear(p);},
      segmentClear:(a,b)=>{probes++;return f.request.segmentClear(a,b);}});
    expect(steps.next().done).toBe(false);expect(probes).toBe(0);
    let slices=1;
    for(;;){const before=probes,next=steps.next();slices++;
      expect(probes-before).toBeLessThanOrEqual(2);
      if(next.done){expect(next.value).toEqual(expected);break;}
      if(slices>100000)throw Error('Resumable search did not finish');
    }
    expect(slices).toBeGreaterThan(10);
  });
  it('cancels a pending proposal without granting a route or running more probes',()=>{
    const f=fixture();let probes=0;
    const steps=marketStallApproachSteps({...f.request,pointClear:p=>{probes++;return f.request.pointClear(p);}});
    steps.next();steps.next();const before=probes;
    expect(steps.return({ok:false,reason:'budget'})).toEqual({done:true,value:{ok:false,reason:'budget'}});
    expect(steps.next().done).toBe(true);expect(probes).toBe(before);
  });
  it('joins the actual shop street to a rear approach without creating a plot, moving a body or changing source', () => {
    const f = fixture(), before = JSON.stringify(f.plan), result = planMarketStallApproach(f.request);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sourceId).toBe(sourceId);
    expect(result.side).toBe('rear-approach');
    expect(result.approach).toEqual([30, 18.75]);
    expect(result.points[0]).toEqual(result.streetStart);
    expect(result.points.at(-1)).toEqual(result.approach);
    expect(result.walkSeconds).toBeCloseTo(pathLength(result.points) * 0.3048 / 1.2);
    for (let i = 1; i < result.points.length; i++) expect(f.request.segmentClear(result.points[i - 1], result.points[i])).toBe(true);
    expect(JSON.stringify(f.plan)).toBe(before);
  });
  it('refuses another town, feature kind, missing feature, duplicate key and degenerate shape', () => {
    const f = fixture();
    for (const id of ['burg:6:ward:0:stall:0', 'burg:5:ward:0:well:0', 'burg:5:ward:0:stall:99',
      'burg:05:ward:0:stall:0', 'burg:5:ward:00:stall:0', 'burg:5:ward:0:stall:00']) {
      expect(planMarketStallApproach({...f.request, sourceId: id})).toEqual({ok: false, reason: 'source'});
    }
    f.plan.civicGrounds!.push(f.plan.civicGrounds![0]);
    expect(planMarketStallApproach(f.request)).toEqual({ok: false, reason: 'source'});
    f.plan.civicGrounds!.pop(); f.polygon[1] = [...f.polygon[0]];
    expect(planMarketStallApproach(f.request)).toEqual({ok: false, reason: 'source'});
  });
  it('requires an explicit eligible source building, body radius, walking speed and bounded budget', () => {
    const f = fixture();
    expect(planMarketStallApproach({...f.request, shopPlotId: 99})).toEqual({ok: false, reason: 'origin'});
    for (const radiusFt of [0, -1, NaN, Infinity]) expect(planMarketStallApproach({...f.request, radiusFt})).toEqual({ok: false, reason: 'body'});
    expect(planMarketStallApproach({...f.request, walkMetersPerSecond: 0})).toEqual({ok: false, reason: 'body'});
    expect(planMarketStallApproach({...f.request, maxExpanded: 20001})).toEqual({ok: false, reason: 'body'});
  });
  it('does not claim a straight street fallback is a connection to a disconnected market', () => {
    const f = fixture();
    f.plan.streets = [
      {id: 1, widthFt: 10, centerline: [[-150, -5], [-100, -5]]},
      {id: 2, widthFt: 10, centerline: [[0, -5], [60, -5]]},
    ] as never;
    f.plan.plots[0].footprint = [[-140, -20], [-130, -20], [-130, -10], [-140, -10]] as never;
    expect(planMarketStallApproach({...f.request, graph: buildStreetGraph(f.plan)})).toEqual({ok: false, reason: 'connection'});
  });
  it('goes around an admitted obstacle rather than smoothing through it', () => {
    const f = fixture();
    // Occlude every direct line to all three street gateways. The earlier
    // shorter wall left the far endpoint in sight, so one expansion correctly
    // succeeded and did not exercise the intended budget-refusal branch.
    const clear = (p: Point) => f.clear(p) && !(p[0] >= -10 && p[0] <= 60 && p[1] >= 5 && p[1] <= 12);
    const segmentClear = (a: Point, b: Point) => {
      const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 4));
      for (let i = 0; i <= count; i++) if (!clear([a[0] + (b[0] - a[0]) * i / count, a[1] + (b[1] - a[1]) * i / count])) return false;
      return true;
    };
    const result = planMarketStallApproach({...f.request, pointClear: clear, segmentClear});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.points.some(p => p[0] > 35)).toBe(true);
      for (let i = 1; i < result.points.length; i++) expect(segmentClear(result.points[i - 1], result.points[i])).toBe(true);
    }
    const limited = planMarketStallApproach({...f.request, pointClear: clear, segmentClear, maxExpanded: 1});
    expect(limited).toEqual({ok: false, reason: 'budget'});
  });
  it('refuses a blocked rear approach instead of shrinking the supplied body', () => {
    const f = fixture();
    expect(planMarketStallApproach({...f.request, pointClear: () => false})).toEqual({ok: false, reason: 'approach'});
  });
});
