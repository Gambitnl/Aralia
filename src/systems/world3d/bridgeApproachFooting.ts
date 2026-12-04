/** Give explicit bridge construction the same finely drawn land and paving as
 * accepted feet. This requests render detail only: it neither constructs a
 * bridge nor edits ground, routes, people or saves. Stale proposals get no patch.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 06:13:45
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { bridgeApproachFootprint, bridgeApproachProfileMatches } from './bridgeApproachProfile';
import type { BridgeApproachProfile } from './bridgeApproachProfile';
import type { TerrainFootingDetail } from './terrainFootingDetail';

type Deck = { kind: string; cornersM: {x: number; z: number}[]; topY: number; approachProfile?: BridgeApproachProfile };

/** Check both source identity and every recorded bank sample. A matching name
 * alone cannot authorize detail from an old survey after a ground edit. */
export function bridgeApproachFootingDetails(decks: readonly Deck[], sourceKey: string | undefined,
  sourceRevision: string, heightAt: TerrainFootingDetail['heightAt']): TerrainFootingDetail[] {
  if (!sourceKey) return [];
  const details: TerrainFootingDetail[] = decks.flatMap(deck => {
    const p = deck.approachProfile;
    if (deck.kind !== 'bridge' || !p || p.sourceKey !== sourceKey || p.sourceRevision !== sourceRevision
      || !bridgeApproachProfileMatches(p, deck.cornersM, deck.topY)) return [];
    const corners = p.cornersM;
    const length = (a: typeof corners[number], b: typeof corners[number]) => Math.hypot(b.x-a.x,b.z-a.z);
    const [a,b] = length(corners[0],corners[1]) >= length(corners[1],corners[2])
      ? [[corners[0],corners[1]],[corners[3],corners[2]]] : [[corners[1],corners[2]],[corners[0],corners[3]]];
    const span = length(a[0],a[1]), dx = (a[1].x-a[0].x)/span, dz = (a[1].z-a[0].z)/span;
    for (const end of [0,1]) for (const row of p.ends[end]) for (let c=0;c<row.groundM.length;c++) {
      const f=p.acrossM ? p.acrossM[end][c]/length(a[0],b[0]) : c/(row.groundM.length-1), sign=end===0?-1:1;
      const x=a[end].x+(b[end].x-a[end].x)*f+dx*sign*row.distanceM;
      const z=a[end].z+(b[end].z-a[end].z)*f+dz*sign*row.distanceM;
      const y=heightAt(x,z);
      if (!Number.isFinite(y) || Math.abs(y-row.groundM[c])>1e-6) return [];
    }
    const points=bridgeApproachFootprint(p);
    const minX=Math.min(...points.map(q=>q.x)),maxX=Math.max(...points.map(q=>q.x));
    const minZ=Math.min(...points.map(q=>q.z)),maxZ=Math.max(...points.map(q=>q.z));
    // Cover the full construction plus one meter of bank with canonical detail.
    // The outer two meters blend to existing triangles; admission still requires
    // the existing entire patch and loaded chunk ring, on both land and paving.
    const innerRadius=Math.max(maxX-minX,maxZ-minZ)/2+1;
    return [{centerX:(minX+maxX)/2,centerZ:(minZ+maxZ)/2,innerRadius,
      outerRadius:innerRadius+2,maxEdgeM:.25,heightAt}];
  });
  // Nearby bridges can share a bank. Clipping two fine grids through the same
  // triangles multiplies vertices and can exceed the existing safety budget.
  // Union touching detail squares first; one grid samples the same canonical
  // source over both constructions. Keep the bound rather than raising it.
  for (let i=0;i<details.length;i++) for (let j=i+1;j<details.length;) {
    const a=details[i],b=details[j];
    if (Math.abs(a.centerX-b.centerX)>a.outerRadius+b.outerRadius
      || Math.abs(a.centerZ-b.centerZ)>a.outerRadius+b.outerRadius) { j++; continue; }
    const minX=Math.min(a.centerX-a.innerRadius,b.centerX-b.innerRadius);
    const maxX=Math.max(a.centerX+a.innerRadius,b.centerX+b.innerRadius);
    const minZ=Math.min(a.centerZ-a.innerRadius,b.centerZ-b.innerRadius);
    const maxZ=Math.max(a.centerZ+a.innerRadius,b.centerZ+b.innerRadius);
    const innerRadius=Math.max(maxX-minX,maxZ-minZ)/2;
    details[i]={centerX:(minX+maxX)/2,centerZ:(minZ+maxZ)/2,innerRadius,
      outerRadius:innerRadius+2,maxEdgeM:.25,heightAt};
    details.splice(j,1);
    // A larger square may now meet an earlier group. Restart the small list
    // until its bounds are disjoint, including transitive bank connections.
    i=-1; break;
  }
  return details;
}
