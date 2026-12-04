/** Plans a public street-to-stall approach for one existing civic feature.
 * It reuses street routing and the bounded geometric approach search. No
 * building plot, actor, goods, tenancy or attendance is created. The caller
 * supplies the current body's clearance admission in the town's feet frame.
 * A successful candidate still needs shop exit, operator/load qualification,
 * actual movement/arrival and setup before it can support market trade. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 05:16:09
 * Dependents: components/World3D/useResidentMarketLife.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TownPlan} from '../artifacts';
import {pathLength, routeAlongStreets, type Point, type StreetGraph} from '../roster/agentPath';
import {ruralApproachSteps} from './ruralApproachRoute';
import {stallFront, MARKET_EDGE_WALK_FT} from './marketSquare';

export interface MarketStallApproachRequest {
  plan: TownPlan;
  graph: StreetGraph;
  shopPlotId: number;
  /** Existing groundProps civic feature identity, not a fabricated plot id. */
  sourceId: string;
  /** Explicit measured body/load radius; never shrink it to force a route. */
  radiusFt: number;
  walkMetersPerSecond: number;
  /** Both admissions include current obstacles and full body/load width.
   * They must not treat a clear centre point as a traversable body segment. */
  pointClear: (point: Point) => boolean;
  segmentClear: (from: Point, to: Point) => boolean;
  maxExpanded?: number;
}
export type MarketStallApproachResult = {ok: false; reason: 'source' | 'origin' | 'body' | 'approach' | 'connection' | 'budget'} | {
  ok: true;
  sourceId: string;
  side: 'rear-approach';
  /** The existing door/connector is reported, not declared physically crossed. */
  shopDoor: Point;
  streetStart: Point;
  approach: Point;
  points: Point[];
  distanceFeet: number;
  walkSeconds: number;
};
const finite = (p: readonly number[]) => p.length === 2 && p.every(Number.isFinite);
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function rectangle(polygon: ReadonlyArray<readonly number[]>): boolean {
  const edges = polygon.map((p, i) => [polygon[(i + 1) % 4][0] - p[0], polygon[(i + 1) % 4][1] - p[1]]);
  const lengths = edges.map(e => Math.hypot(e[0], e[1]));
  const tolerance = Math.max(1, ...lengths) * 1e-6;
  return lengths.every(length => length > 1e-6)
    && Math.hypot(edges[0][0] + edges[2][0], edges[0][1] + edges[2][1]) <= tolerance
    && Math.hypot(edges[1][0] + edges[3][0], edges[1][1] + edges[3][1]) <= tolerance
    && Math.abs(edges[0][0] * edges[1][0] + edges[0][1] * edges[1][1]) <= lengths[0] * lengths[1] * 1e-6;
}
function project(p: Point, a: Point, b: Point): Point {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length || 1)));
  return [a[0] + t * dx, a[1] + t * dy];
}

export function planMarketStallApproach(request: MarketStallApproachRequest): MarketStallApproachResult {
  const steps=marketStallApproachSteps(request);
  for(;;){const next=steps.next();if(next.done)return next.value;}
}

/** Source-equivalent preparation in work slices. Each yield precedes an
 * atomic route/clearance operation; the live owner supplies one shared budget
 * and cancels when its source/body/doors change. Batch callers stay compatible. */
export function* marketStallApproachSteps(request:MarketStallApproachRequest):Generator<void,MarketStallApproachResult,void>{
  const {plan, graph, shopPlotId, sourceId, radiusFt, walkMetersPerSecond, pointClear, segmentClear} = request;
  const identity = /^burg:(\d+):ward:(\d+):stall:(\d+)$/.exec(sourceId);
  if (!identity || !identity.slice(1).every(value => Number.isSafeInteger(Number(value)))
    || sourceId !== `burg:${plan.burgId}:ward:${Number(identity[2])}:stall:${Number(identity[3])}`) return {ok: false, reason: 'source'};
  const grounds = (plan.civicGrounds ?? []).filter(g => g.civicKind === 'plaza' && g.setPiece === 'market' && g.wardIndex === Number(identity[2]));
  // Ambiguous feature keys refuse. A second square with the same ward must not
  // quietly acquire the first square's lease, load or route identity.
  const matches = grounds.flatMap(g => {
    const feature = g.features[Number(identity[3])];
    return feature?.kind === 'stall' ? [{ground: g, feature}] : [];
  });
  if (matches.length !== 1) return {ok: false, reason: 'source'};
  const {ground, feature} = matches[0], polygon = feature.polygon;
  if (polygon.length !== 4 || !polygon.every(finite) || !rectangle(polygon)
    || ground.grounds.length < 3 || !ground.grounds.every(finite)) return {ok: false, reason: 'source'};
  if (!(Number.isFinite(radiusFt) && radiusFt > 0 && Number.isFinite(walkMetersPerSecond) && walkMetersPerSecond > 0)
    || request.maxExpanded !== undefined && (!Number.isSafeInteger(request.maxExpanded) || request.maxExpanded < 1 || request.maxExpanded > 8000)) return {ok: false, reason: 'body'};
  const plot = plan.plots.find(p => p.id === shopPlotId);
  const entrance = graph.plotEntrances.get(shopPlotId);
  if (!plot || !['market', 'workshop'].includes(plot.role) || !entrance || !finite(entrance.door) || !finite(entrance.streetPoint)) return {ok: false, reason: 'origin'};
  const back: Point = [(polygon[0][0] + polygon[1][0]) / 2, (polygon[0][1] + polygon[1][1]) / 2];
  const {mid, out} = stallFront(polygon);
  if (distance(back, mid) < 1e-6 || distance(polygon[0], polygon[1]) < 1e-6) return {ok: false, reason: 'source'};
  const approach: Point = [back[0] - out[0] * (radiusFt + 0.25), back[1] - out[1] * (radiusFt + 0.25)];
  yield;if (!pointClear(approach)) return {ok: false, reason: 'approach'};
  yield;if (!pointClear(entrance.streetPoint)) return {ok: false, reason: 'approach'};
  const xs = ground.grounds.map(p => p[0]), ys = ground.grounds.map(p => p[1]);
  const minX = Math.min(...xs) - MARKET_EDGE_WALK_FT, maxX = Math.max(...xs) + MARKET_EDGE_WALK_FT;
  const minY = Math.min(...ys) - MARKET_EDGE_WALK_FT, maxY = Math.max(...ys) + MARKET_EDGE_WALK_FT;
  const within = (p: Point) => finite(p) && p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY;
  if (!within(approach)) return {ok: false, reason: 'approach'};
  const gateways: Array<{point: Point; street: Point[]}> = [];
  const seen = new Set<string>();
  for (const span of graph.segments) {
    yield;
    const a = graph.nodes[span.fromNode], b = graph.nodes[span.toNode];
    if (!a || !b || !finite(a) || !finite(b)) continue;
    for (const point of [project(approach, a, b), a, b]) {
      yield;
      const key = point.join(':');
      if (seen.has(key) || !within(point) || !pointClear(point)) continue;
      seen.add(key);
      yield;const street = routeAlongStreets(graph, entrance.streetPoint, point, {straightFallback: false});
      if (street.length < 2 || distance(street[0], entrance.streetPoint) > 1e-6 || distance(street.at(-1)!, point) > 1e-6
      )continue;
      let clear=true;
      for(let i=0;i<street.length;i++){
        yield;if(!pointClear(street[i])){clear=false;break;}
        if(i>0){yield;if(!segmentClear(street[i-1],street[i])){clear=false;break;}}
      }
      if(!clear)continue;
      gateways.push({point: [...point], street});
      if (gateways.length > 512) return {ok: false, reason: 'budget'};
    }
  }
  if (!gateways.length) return {ok: false, reason: 'connection'};
  // Search one bounded local approach, never one search per booth or street.
  // The existing geometric engine preserves full-width corner admission and
  // only smooths segments that the caller independently approves.
  let searchLimit = false;
  const result = yield* ruralApproachSteps({start: approach, targets: gateways.map(g => g.point), step: Math.max(0.5, radiusFt),
    maxExpanded: request.maxExpanded ?? 8000, pointClear: p => within(p) && pointClear(p),
    segmentClear: (a, b) => within(a) && within(b) && segmentClear(a, b),
    onRefusal: reason => {searchLimit = reason === 'search-limit';}});
  if (!result) return {ok: false, reason: searchLimit ? 'budget' : 'connection'};
  const street = gateways[result.targetIndex].street;
  const points: Point[] = [...street.map(p => [...p] as Point), ...result.points.slice().reverse().slice(1)];
  const distanceFeet = pathLength(points);
  return {ok: true, sourceId, side: 'rear-approach', shopDoor: [...entrance.door], streetStart: [...entrance.streetPoint],
    approach, points, distanceFeet, walkSeconds: distanceFeet * 0.3048 / walkMetersPerSecond};
}
