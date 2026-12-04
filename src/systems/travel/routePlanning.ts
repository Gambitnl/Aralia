/**
 * @file routePlanning.ts — fastest-route pathfinding + travel-cost model.
 *
 * Tier-agnostic: it plans a route over ANY cell graph (the Worldforge atlas
 * Voronoi cells, a submap's cells, or the legacy tile grid) via a small
 * `TravelGraph` adapter. Edge cost is real travel TIME, derived from distance ×
 * speed factor ÷ the chosen transport's speed — the graph's graded `speedFactor`
 * when it has one, else coarse terrain via `TERRAIN_TRAVEL_MODIFIERS`, times an
 * optional per-edge `climbFactor` (relief slows ascents; and a graph's
 * `edgeMinutes` overrides all of it). By default the planner returns the fastest route,
 * its total time/distance, and an aggregate danger rating — everything the map
 * UI needs to draw the path line, preview travel time, and roll for encounters.
 *
 * Pure: no React/DOM. Reuses `src/types/travel.ts` (terrain modifiers, vehicles).
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 08/11/2026, 18:57:52
 * Dependents: components/MapPane.tsx, components/Worldforge/AtlasSvgView.tsx, components/Worldforge/SubmapSvgView.tsx, systems/travel/multiModalRoute.ts, systems/travel/provisionReach.ts, systems/travel/travelEncounter.ts, systems/travel/travelEncounterMonsters.ts, systems/travel/travelReadout.ts, systems/worldforge/travel/atlasTravelGraph.ts, systems/worldforge/travel/localGroundJourney.ts, systems/worldforge/travel/localTownStreetRoute.ts, systems/worldforge/travel/multiModalAtlasGraph.ts, systems/worldforge/travel/submapTravelGraph.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  TERRAIN_TRAVEL_MODIFIERS,
  type TravelTerrain,
  type TransportOption,
} from '../../types/travel';
import { landEncounterChance } from './travelEncounter';

/** A cell graph the planner can route over (one adapter per map tier). */
export interface TravelGraph {
  /** Mixed land/sea graphs retain their existing sea-table policy. The new
   * exact land-risk search must not invent a ferry detour to erase road risk. */
  encounterMedium?: 'mixed';
  /** Adjacent cell ids of `cell`. */
  neighbors(cell: number): number[];
  /** Cell centroid in the tier's coordinate space (graph units). */
  position(cell: number): [number, number];
  /** Travel terrain class of entering `cell` (road = fastest, difficult = half). */
  terrain(cell: number): TravelTerrain;
  /** Whether `cell` can be entered at all (false for ocean / impassable). */
  passable(cell: number): boolean;
  /** Per-cell danger in [0,1] (0 = safe). Optional; defaults to 0. */
  danger?(cell: number): number;
  /** Optional graded speed factor per cell (road tiers + biome grading). When
   * present the planner uses it instead of the coarse TERRAIN_TRAVEL_MODIFIERS. */
  speedFactor?: (cell: number) => number;
  /**
   * Optional per-edge climb speed multiplier for moving `from` → `to`
   * (1 = flat; < 1 slows — ascents cost more than descents). Multiplied into
   * the speed factor, so relief stacks with terrain/biome grading and steep
   * scrambles lose to pass routes. Ignored when `edgeMinutes` is present —
   * an authoritative edge time folds its own climb cost.
   */
  climbFactor?: (from: number, to: number) => number;
  /**
   * Optional authoritative travel time for moving from one cell into a neighbor.
   * Multi-modal graphs use this to mix land and sea speeds inside one route.
   */
  edgeMinutes?(from: number, to: number): number;
}

export interface RoutePlan {
  /** Cell ids from start to goal (inclusive). */
  cells: number[];
  /** Cell centroids along the route, for drawing the path line. */
  points: Array<[number, number]>;
  /** Total route distance in miles. */
  miles: number;
  /** Total travel time in minutes. */
  minutes: number;
  /**
   * Elapsed travel minutes at each matching `cells` index. The planner emits
   * this exact edge-cost ledger so supply-limited movement can stop at the last
   * cell the party genuinely paid enough time/resources to reach, instead of
   * guessing from the number of polyline vertices.
   */
  cumulativeMinutes?: number[];
  /** Aggregate danger rating in [0,1] (max of per-cell danger along the route). */
  danger: number;
}

export type RoutePreference = 'fastest' | 'cautious';

// Mixed-trip planning retains its existing terrain-weighted preference. This is a
// route-selection preference, never extra hours charged to the journey clock.
const CAUTIOUS_DANGER_WEIGHT = 4;

export interface RoutePlanOptions {
  /** Favor travel time alone, or trade some time for less exposure to danger. */
  preference?: RoutePreference;
  /** Graph-unit → mile scale for the tier (so time is in real units). */
  milesPerUnit: number;
  /** Effective transport speed in miles/hour (see transportSpeedMph). */
  speedMph: number;
  /**
   * Global travel-time multiplier applied to every edge (> 1 is slower).
   * This is the season contract's movement hook: callers pass
   * `getSeasonalTravelCostMultiplier(gameTime)` from
   * `systems/time/seasonContract` so winter routes honestly take 1.5x as long.
   * Applies to `edgeMinutes` graphs too (multi-modal sea legs share the
   * season's weather). Defaults to 1 (neutral).
   */
  timeCostMultiplier?: number;
}

/**
 * Effective travel speed (mph) for a transport option. Vehicle/mount `speed` is
 * D&D ft/round; ÷10 ≈ overland mph (30ft walk → 3mph; 60ft horse → 6mph). A
 * puller-limited vehicle (speed 0, e.g. cart/wagon) falls back to ~2mph.
 */
export function transportSpeedMph(transport?: TransportOption | null): number {
  const WALK_MPH = 3;
  if (!transport || transport.method === 'walking') return WALK_MPH;
  const raw = transport.vehicle?.speed ?? 0;
  if (raw <= 0) return 2; // puller-limited cart/wagon
  return raw / 10;
}

function dist(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Minimal binary min-heap keyed by number priority. */
class MinHeap {
  private h: Array<{ k: number; p: number }> = [];
  get size(): number { return this.h.length; }
  push(k: number, p: number): void {
    const h = this.h;
    h.push({ k, p });
    let i = h.length - 1;
    while (i > 0) {
      const par = (i - 1) >> 1;
      if (h[par].p <= h[i].p) break;
      [h[par], h[i]] = [h[i], h[par]];
      i = par;
    }
  }
  pop(): number {
    const h = this.h;
    const top = h[0];
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = 2 * i + 2;
        let s = i;
        if (l < h.length && h[l].p < h[s].p) s = l;
        if (r < h.length && h[r].p < h[s].p) s = r;
        if (s === i) break;
        [h[s], h[i]] = [h[i], h[s]];
        i = s;
      }
    }
    return top.k;
  }
}

/**
 * Single-source travel field: fastest-time distances from `start` to every
 * reachable cell, plus a `to(goal)` reconstructor. Compute this ONCE per origin
 * (and transport), then resolve a route to any hovered cell instantly — the key
 * to a responsive travel-mode route preview over a large cell graph (no repeated
 * Dijkstra per mouse-move).
 */
export interface RouteField {
  start: number;
  /** Actual minutes along the selected profile's route; cautious paths may take longer. */
  dist: Map<number, number>;
  /** Immediate predecessor in each selected route. Cautious destinations may
   * use different prefixes: reconstruct with to(), not a chain of this map. */
  prev: Map<number, number>;
  /** Reconstruct the selected route to `goal`, or null if it is unreachable/impassable. */
  to(goal: number): RoutePlan | null;
}

/** Run Dijkstra from `start` over the whole reachable (passable) graph. */
export function planRoutesFrom(graph: TravelGraph, start: number, opts: RoutePlanOptions): RouteField {
  const speed = Math.max(0.1, opts.speedMph);
  const timeCost = Math.max(0.05, opts.timeCostMultiplier ?? 1);
  const minutesOf = (from: number, to: number): number => {
    if (graph.edgeMinutes) return graph.edgeMinutes(from, to) * timeCost;
    const miles = dist(graph.position(from), graph.position(to)) * opts.milesPerUnit;
    const base = graph.speedFactor
      ? graph.speedFactor(to)
      : (TERRAIN_TRAVEL_MODIFIERS[graph.terrain(to)] || 1);
    const factor = base * (graph.climbFactor?.(from, to) ?? 1);
    return (miles / (speed * Math.max(0.05, factor))) * 60 * timeCost;
  };

  if (opts.preference === 'cautious' && graph.encounterMedium !== 'mixed') {
    return planCautiousLandRoutes(graph, start, opts, minutesOf);
  }

  // Keep the route-choice score separate from actual elapsed minutes. Supplies,
  // stop-short positions and arrival time must use real travel time even when
  // the player deliberately prefers a longer route through safer terrain.
  const dangerWeight = opts.preference === 'cautious' ? CAUTIOUS_DANGER_WEIGHT : 0;
  const best = new Map<number, number>([[start, 0]]);
  const scores = new Map<number, number>([[start, 0]]);
  const prev = new Map<number, number>();
  const heap = new MinHeap();
  heap.push(start, 0);
  const settled = new Set<number>();
  while (heap.size > 0) {
    const cur = heap.pop();
    if (settled.has(cur)) continue;
    settled.add(cur);
    const curCost = scores.get(cur)!;
    const curMinutes = best.get(cur)!;
    for (const nb of graph.neighbors(cur)) {
      if (!graph.passable(nb)) continue;
      const minutes = minutesOf(cur, nb);
      const rawDanger = graph.danger?.(nb) ?? 0;
      const danger = Number.isFinite(rawDanger) ? Math.max(0, Math.min(1, rawDanger)) : 0;
      const nc = curCost + minutes * (1 + dangerWeight * danger);
      if (nc < (scores.get(nb) ?? Infinity)) {
        scores.set(nb, nc);
        best.set(nb, curMinutes + minutes);
        prev.set(nb, cur);
        heap.push(nb, nc);
      }
    }
  }

  const to = (goal: number): RoutePlan | null => {
    if (goal === start) {
      return { cells: [start], points: [graph.position(start)], miles: 0, minutes: 0, cumulativeMinutes: [0], danger: graph.danger?.(start) ?? 0 };
    }
    if (!graph.passable(goal) || !best.has(goal)) return null;
    const cells: number[] = [];
    for (let c: number | undefined = goal; c != null; c = prev.get(c)) {
      cells.push(c);
      if (c === start) break;
    }
    cells.reverse();
    let miles = 0;
    let elapsedMinutes = 0;
    let danger = graph.danger?.(start) ?? 0;
    const points: Array<[number, number]> = [graph.position(start)];
    const cumulativeMinutes = [0];
    for (let i = 1; i < cells.length; i++) {
      miles += dist(graph.position(cells[i - 1]), graph.position(cells[i])) * opts.milesPerUnit;
      elapsedMinutes += minutesOf(cells[i - 1], cells[i]);
      cumulativeMinutes.push(elapsedMinutes);
      points.push(graph.position(cells[i]));
      danger = Math.max(danger, graph.danger?.(cells[i]) ?? 0);
    }
    return { cells, points, miles, minutes: best.get(goal)!, cumulativeMinutes, danger };
  };

  return { start, dist: best, prev, to };
}

/**
 * Cautious land choice minimizes the existing whole-leg encounter probability,
 * then actual travel time. One cheapest prefix per cell is insufficient: a
 * dangerous final cell can make a shorter, previously riskier prefix preferable.
 * Retain only alternatives that are not worse in every relevant measure.
 * No RNG result is inspected and no route, time, supply or encounter rule changes.
 */
function planCautiousLandRoutes(graph: TravelGraph, start: number, opts: RoutePlanOptions,
  minutesOf: (from: number, to: number) => number): RouteField {
  interface Label { cell: number; minutes: number; steps: number; danger: number; parent?: Label; live: boolean }
  const dangerOf = (cell: number): number => {
    const value = graph.danger?.(cell) ?? 0;
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  };
  const chance = (label: Label) => landEncounterChance(label.danger, label.steps);
  const dominates = (a: Label, b: Label) => a.minutes <= b.minutes && a.steps <= b.steps && a.danger <= b.danger;
  const root: Label = { cell: start, minutes: 0, steps: 0, danger: dangerOf(start), live: true };
  const frontiers = new Map<number, Label[]>([[start, [root]]]);
  const labels: Label[] = [root];
  const heap = new MinHeap();
  heap.push(0, 0);
  while (heap.size > 0) {
    const current = labels[heap.pop()];
    if (!current.live) continue;
    for (const cell of graph.neighbors(current.cell)) {
      if (!graph.passable(cell)) continue;
      const edgeMinutes = minutesOf(current.cell, cell);
      // A malformed adapter cannot create a negative-time loop or free NaN path.
      if (!Number.isFinite(edgeMinutes) || edgeMinutes < 0) continue;
      const next: Label = { cell, minutes: current.minutes + edgeMinutes,
        steps: current.steps + 1, danger: Math.max(current.danger, dangerOf(cell)), parent: current, live: true };
      const held = frontiers.get(cell) ?? [];
      if (held.some(label => dominates(label, next))) continue;
      const remaining = held.filter(label => {
        if (!dominates(next, label)) return true;
        label.live = false;
        return false;
      });
      remaining.push(next);
      frontiers.set(cell, remaining);
      labels.push(next);
      heap.push(labels.length - 1, chance(next));
    }
  }
  const chosen = new Map<number, Label>();
  const elapsed = new Map<number, number>();
  const prev = new Map<number, number>();
  for (const [cell, alternatives] of frontiers) {
    const best = alternatives.reduce((a, b) => chance(b) < chance(a)
      || (chance(b) === chance(a) && b.minutes < a.minutes) ? b : a);
    chosen.set(cell, best);
    elapsed.set(cell, best.minutes);
    if (best.parent) prev.set(cell, best.parent.cell);
  }
  const to = (goal: number): RoutePlan | null => {
    const best = chosen.get(goal);
    if (!best || (goal !== start && !graph.passable(goal))) return null;
    const chain: Label[] = [];
    for (let label: Label | undefined = best; label; label = label.parent) chain.push(label);
    chain.reverse();
    const cells = chain.map(label => label.cell);
    const points = cells.map(cell => graph.position(cell));
    let miles = 0;
    for (let i = 1; i < points.length; i++) miles += dist(points[i - 1], points[i]) * opts.milesPerUnit;
    return { cells, points, miles, minutes: best.minutes,
      cumulativeMinutes: chain.map(label => label.minutes), danger: best.danger };
  };
  return { start, dist: elapsed, prev, to };
}

/**
 * Return the last route index reachable inside a time budget, optionally
 * requiring a safe halt cell (for example, land during a ferry itinerary).
 * Generated routes carry exact cumulative edge minutes. Hand-authored legacy
 * fixtures without that ledger use a proportional fallback so this additive
 * field does not invalidate older callers while they migrate.
 */
export function routeHaltIndex(
  route: RoutePlan,
  availableMinutes: number,
  canHaltAt: (cellId: number) => boolean = () => true,
): number {
  if (route.cells.length === 0) return -1;
  const safeBudget = Math.max(0, availableMinutes);
  const elapsed = route.cumulativeMinutes?.length === route.cells.length
    ? route.cumulativeMinutes
    : route.cells.map((_, index) => route.cells.length <= 1
      ? 0
      : route.minutes * (index / (route.cells.length - 1)));

  let best = canHaltAt(route.cells[0]) ? 0 : -1;
  for (let index = 1; index < route.cells.length; index++) {
    if ((elapsed[index] ?? Infinity) > safeBudget) break;
    if (canHaltAt(route.cells[index])) best = index;
  }
  return best;
}

/**
 * Plan the fastest (least-time) route from `start` to `goal`. Convenience wrapper
 * over `planRoutesFrom` for one-off point-to-point queries; for travel-mode hover
 * previews prefer `planRoutesFrom` once + `field.to(cell)` per hover.
 */
export function planFastestRoute(
  graph: TravelGraph,
  start: number,
  goal: number,
  opts: RoutePlanOptions,
): RoutePlan | null {
  return planRoutesFrom(graph, start, opts).to(goal);
}
