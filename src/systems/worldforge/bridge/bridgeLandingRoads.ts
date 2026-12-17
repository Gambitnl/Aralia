/** Draw the dry ends of an authored village crossing. The resident route
 * still follows the saved graph, including the part carried by the deck. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 16:26:15
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundDeck, GroundPolyline } from './groundChunkLoader';

type P = { x: number; z: number };
const distance = (a: P, b: P) => Math.hypot(a.x - b.x, a.z - b.z);
const mix = (a: P, b: P, t: number): P => ({ x: a.x + (b.x-a.x)*t, z: a.z + (b.z-a.z)*t });
const close = (a: P, b: P) => distance(a, b) < .05;

export function bridgeLandingRoads(roads: GroundPolyline[], decks: GroundDeck[]): GroundPolyline[] {
  let runs = roads;
  for (const deck of decks) {
    if (deck.bankConnectionBurgId === undefined || !deck.approachProfile) continue;
    const [a,b,c,d] = deck.cornersM;
    const [start,end] = distance(a,b) > distance(b,c)
      ? [mix(a,d,.5), mix(b,c,.5)] : [mix(a,b,.5), mix(c,d,.5)];
    const span = distance(start,end);
    // Match the exact straight leg of bankConnection's generated street,
    // including the half-street inset on each bank. Ignore incidental roads.
    const connector = runs.find(r => {
      if (r.sourceKind !== 'town-street') return false;
      const p = r.points;
      const u = mix(start,end,-r.widthM/(2*span)), v = mix(end,start,-r.widthM/(2*span));
      const i = p.findIndex(q => close(q,u)), j = p.findIndex(q => close(q,v));
      return i >= 0 && j >= 0 && i < j && p.slice(i+1,j).every(q => Math.abs(distance(q,u)+distance(q,v)-distance(u,v)) < .01);
    });
    if (!connector) continue;
    const dry = runs.filter(r => r !== connector);
    // If either source street is absent, keep the complete authored route.
    // Replacing a single end would sever the other one.
    const streetAt = (anchor: P) => dry.find(r => r.sourceKind === 'town-street'
      && (close(r.points[0], anchor) || close(r.points.at(-1)!, anchor)));
    if (!streetAt(connector.points[0]) || !streetAt(connector.points.at(-1)!)) continue;
    for (const [mouth, far, anchor] of [
      [start,end,connector.points[0]], [end,start,connector.points.at(-1)!],
    ] as const) {
      const along = (p: P) => ((p.x-mouth.x)*(mouth.x-far.x)+(p.z-mouth.z)*(mouth.z-far.z))/span;
      const street = streetAt(anchor);
      if (!street) continue;
      const reverse = !close(street.points[0],anchor);
      const path = reverse ? [...street.points].reverse() : street.points;
      // The civic street supersedes the regional route wherever their
      // centerlines coincide. Two layers turning in different tessellations
      // here made the cobbles flicker and sent a strip down the bank.
      for (const r of dry) {
        if (r.sourceKind !== 'region-road') continue;
        const back = close(r.points.at(-1)!,anchor);
        if (!back && !close(r.points[0],anchor)) continue;
        const pts = back ? [...r.points].reverse() : r.points;
        let n = 0;
        while (n+1 < pts.length && path.some(q => close(q,pts[n+1]))) n++;
        if (n) dry[dry.indexOf(r)] = {...r, points: back ? pts.slice(n).reverse() : pts.slice(n)};
      }
      // A street running along the bank already makes a T junction if
      // its inside edge reaches the mouth. Do not double back over it.
      const centre = mix(mouth,far,-street.widthM/(2*span));
      if (path.some(q => close(q,centre))) continue;
      const reach = Math.max(street.widthM * 2.5, distance(anchor,centre) * 2);
      const k = path.findIndex(p => along(p) >= reach);
      let approach: P[];
      if (k > 0 && along(path[k]) < reach * 2 && along(path[k]) > distance(mouth,path[k]) * .65) {
        // Ease the offset over the incoming street, with the last metre
        // square to the threshold. No half-metre hairpin inside a wide ribbon.
        const first = mix(mouth,far,-1/span), last = path[k];
        const control = mix(first,far,-along(last)*.34/(span+1));
        const tangent = path[k+1] ?? last;
        const out = distance(last,tangent);
        const before = out ? mix(last,tangent,-Math.min(along(last)*.34, out*2)/out) : last;
        approach = [mouth,first];
        for (let i=1;i<10;i++) {
          const t = i/10, middle = mix(control,before,t);
          approach.push(mix(mix(mix(first,control,t),middle,t),mix(middle,mix(before,last,t),t),t));
        }
        approach.push(...path.slice(k));
      } else {
        // A short street may have no room to bend. Keep its original
        // approach and draw only the short link back to the dry bank.
        const bend = mix(mouth,far,-connector.widthM/(2*span));
        approach = [mouth, ...(close(bend,anchor) ? [] : [bend]), ...path];
      }
      dry[dry.indexOf(street)] = {...street, points: reverse ? approach.reverse() : approach};
    }
    runs = dry.filter(r => r.points.length > 1);
  }
  return runs;
}
