/**
 * GG-704. The regional roads deliberately stop on dry land. A village can
 * therefore have two complete street systems without a single wet street
 * segment for the normal bridge pass to find. Join them after plot placement
 * so a new crossing never displaces a home, changes a street ID or moves a dock.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 14:00:09
 * Dependents: systems/worldforge/town/canonicalTown.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { Pt } from '../submap/submapEngine';
import { buildStreetGraph } from '../roster/agentPath';
import { BRIDGE_PARAPET_FT, pierQuad, polygonsIntersect, RIVER_BANK_FT, segIntersectPoint, type TownPlan } from './townEngine';
import { subdividePolyline } from './townPlanAdapter';
import { distToLines } from './townRiverCut';

const distance = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Require a single transverse crossing. Two segments sharing the hit at
 * a bend count once. A glancing span would leave a corner in the channel. */
function crossesOnce(a: Pt, b: Pt, rivers: Pt[][]): boolean {
  let hit: Pt | undefined;
  for (const line of rivers) for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i];
    const x = segIntersectPoint(a, b, p, q);
    if (!x) continue;
    if (hit && distance(x, hit) > 1e-5) return false;
    const cross = (b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0]);
    if (Math.abs(cross) < 0.8 * distance(a, b) * distance(p, q)) return false;
    hit = x;
  }
  return !!hit;
}

export function connectVillageBanks(plan: TownPlan, rivers: Pt[][], riverWidth: number, feetPerUnit: number): TownPlan {
  if (plan.form !== 'lanes' || !rivers.length || !(riverWidth > 0) || !(feetPerUnit > 0)
    || plan.civic.some(c => c.kind === 'bridge')) return plan;

  // Use the resident graph's own subdivision, vertex tolerance and T joins.
  // Only village streets can anchor a span. Approaches still count as paths
  // around the water but cannot pull a bridge far out into the countryside.
  const network = plan.streetNetwork.filter(s => s.centerline.length > 1);
  const streets = network.map((s, id) => ({
    id, widthFt: s.width * feetPerUnit,
    centerline: subdividePolyline(s.centerline.map(([x, y]): Pt => [x * feetPerUnit, y * feetPerUnit])),
  }));
  const { nodes, adj } = buildStreetGraph({ burgId: 0, plots: [], streets });
  const component = new Array<number>(nodes.length).fill(-1);
  let count = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (component[i] !== -1) continue;
    const queue = [i];
    component[i] = count++;
    for (const n of queue) for (const { to } of adj[n]) {
      if (component[to] !== -1) continue;
      component[to] = component[i];
      queue.push(to);
    }
  }
  if (count < 2) return plan;

  const half = riverWidth / 2;
  const bank = RIVER_BANK_FT / feetPerUnit;
  const anchors = network.flatMap(s => {
    if (s.role !== 'spine' && s.role !== 'ward') return [];
    return [s.centerline[0], s.centerline[s.centerline.length - 1]].flatMap(p => {
      const d = distToLines(p, rivers);
      if (d < half + bank || d > half + 5 * bank) return [];
      const n = nodes.findIndex(([x, y]) => Math.round(x) === Math.round(p[0] * feetPerUnit)
        && Math.round(y) === Math.round(p[1] * feetPerUnit));
      return n < 0 ? [] : [{ p, group: component[n], width: s.width }];
    });
  });
  const pairs = anchors.flatMap((a, i) => anchors.slice(i + 1)
    .filter(b => a.group !== b.group && distance(a.p, b.p) <= riverWidth + 10 * bank && crossesOnce(a.p, b.p, rivers))
    .map(b => ({ a, b, length: distance(a.p, b.p) })));
  const obstacles = [...plan.plots, ...plan.civic].map(p => p.polygon);
  const clear = (quad: Pt[]) => !obstacles.some(poly => polygonsIntersect(quad, poly));

  for (const { a, b, length } of pairs.sort((p, q) => p.length - q.length)) {
    const width = Math.min(a.width, b.width);
    const deckWidth = width + 2 * BRIDGE_PARAPET_FT / feetPerUnit;
    const dir: Pt = [(b.p[0] - a.p[0]) / length, (b.p[1] - a.p[1]) / length];
    // Try the desire line first, then short parallel diversions on either
    // side of a landing stage. Both spurs terminate on real street vertices.
    for (const offset of [0, deckWidth, -deckWidth, 2 * deckWidth, -2 * deckWidth]) {
      const shift = ([x, y]: Pt): Pt => [x - dir[1] * offset, y + dir[0] * offset];
      const start = shift(a.p), end = shift(b.p);
      // Leave half a street for the turn before the first railing. Check
      // the full corridor, including the unrailed shoulders at both ends.
      const inset = Math.min(width / 2, bank);
      const landing: Pt = [start[0] + dir[0] * inset, start[1] + dir[1] * inset];
      const polygon = pierQuad(landing, dir, length - 2 * inset, deckWidth);
      if (!crossesOnce(start, end, rivers) || !clear(pierQuad(start, dir, length, deckWidth))
        || polygon.some(p => distToLines(p, rivers) < half + bank / 2)) continue;
      if (offset) {
        const along: Pt = [-dir[1] * Math.sign(offset), dir[0] * Math.sign(offset)];
        const spurs = [a.p, b.p].map(p => pierQuad(p, along, Math.abs(offset), width));
        if (spurs.some(q => !clear(q) || q.some(p => distToLines(p, rivers) < half))) continue;
      }
      const centerline = offset ? [a.p, start, end, b.p] : [a.p, b.p];
      return {
        ...plan,
        civic: [...plan.civic, { kind: 'bridge', polygon, wardIndex: -1, bankConnection: true }],
        streetNetwork: [...plan.streetNetwork, { tier: 'street', role: 'through', width, centerline }],
      };
    }
  }
  return plan;
}
