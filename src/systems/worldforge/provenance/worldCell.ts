// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 12:24:35
 * Dependents: components/Worldforge/atlasSvg/cells.ts, systems/worldforge/local/spatialFeatureSource.ts, systems/worldforge/provenance/cellProvenanceAudit.ts, systems/worldforge/provenance/cellSchema.ts, systems/worldforge/provenance/groundProvenance.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { Pack } from '../fmg/features';

/** One nearest-site rule for map hit testing and spatial feature sources.
 * A restricted set is valid only when its Voronoi bounds cover the query.
 * Lowest cell id wins an exact tie, independent of candidate iteration order. */
export function worldCellAtPoint(pack: Pick<Pack,'cells'>,x:number,y:number,candidates?:Iterable<number>):number {
  let best=-1,bestD=Infinity;
  for(const id of candidates??pack.cells.p.keys()){
    const p=pack.cells.p[id];if(!p)continue;
    const dx=p[0]-x,dy=p[1]-y,d=dx*dx+dy*dy;
    if(d<bestD||d===bestD&&id<best){bestD=d;best=id;}
  }
  return best;
}

export interface CellFacts {
  id: number;
  height: number; // pack.cells.h, 0..100
  biomeId: number;
  cultureId: number;
  stateId: number;
  burgId: number;
  ruralPop: number;
  riverId: number;
}

export function readWorldCell(pack: Pack, cellId: number): CellFacts {
  const c = pack.cells;
  return {
    id: cellId,
    height: c.h[cellId] ?? 0,
    biomeId: c.biome?.[cellId] ?? -1,
    cultureId: c.culture?.[cellId] ?? 0,
    stateId: c.state?.[cellId] ?? 0,
    burgId: c.burg?.[cellId] ?? 0,
    ruralPop: c.pop?.[cellId] ?? 0,
    riverId: c.r?.[cellId] ?? 0,
  };
}

export function classifyCellType(facts: CellFacts): 'wilderness' | 'settlement' {
  return facts.burgId > 0 ? 'settlement' : 'wilderness';
}
