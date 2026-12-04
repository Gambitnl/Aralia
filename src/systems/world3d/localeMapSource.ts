/** The walking map reads the Local and physical town geometry already delivered
 * by ground entry. It never generates a second place or changes a saved world.
 *
 * Local terrain and features retain their original references. Town overlays
 * use the exact built plans, including existing deltas. Water/deck coordinates
 * move from this Local's meters to the survey renderer's absolute feet frame
 * through one derived global-meter view. This view grants no movement rights;
 * the existing walking controller still admits every requested step.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 05:09:04
 * Dependents: components/World3D/LocaleMovePane.tsx, components/World3D/World3DWrapper.tsx, components/Worldforge/mapFocusSignal.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {LocalArtifact,RegionArtifact,TownPlan} from '../worldforge/artifacts';
import type {GroundWorld,GroundDeck} from '../worldforge/bridge/groundChunkLoader';
import type {TownSurveySurface} from '../worldforge/town/townSurveySurface';
import {CELL_FT} from '../worldforge/units';

export interface LocaleMapSource {
  local:LocalArtifact;
  townPlans?:readonly TownPlan[];
  townSurface?:TownSurveySurface;
}

/** Refuse a different window rather than painting its plausible scenery around
 * the accepted position. Old callers without source metadata keep the existing
 * explicitly labeled position-only pane; no approximate source is substituted. */
export function localeMapSourceFromGround(local:LocalArtifact|undefined,ground:GroundWorld,region?:RegionArtifact):LocaleMapSource|null {
  if(!local||!ground.boundsFeet||!local.terrain)return null;
  const b=local.bounds;
  if(![b.x,b.y,b.width,b.height,ground.extentMetersX,ground.extentMetersZ].every(Number.isFinite)
    ||b.width<=0||b.height<=0||ground.boundsFeet.x!==b.x||ground.boundsFeet.y!==b.y
    ||Math.abs(b.width*.3048-ground.extentMetersX)>1e-6||Math.abs(b.height*.3048-ground.extentMetersZ)>1e-6
    ||ground.cols!==local.terrain.widthCells||ground.rows!==local.terrain.heightCells
    ||(ground.artifactSeedPath!==undefined&&ground.artifactSeedPath!==local.seedPath))return null;
  const townPlans=(ground.townPlans??[]).map(t=>t.plan);
  const primary=townPlans.find(p=>p.burgId===local.townPlan?.burgId)??(townPlans.length===1?townPlans[0]:undefined);
  const drawnLocal=primary===local.townPlan?local:{...local,townPlan:primary};
  if(!townPlans.length)return {local:drawnLocal,townPlans};
  const areas=townPlans.flatMap(plan=>{
    const site=region?.townSites?.find(site=>site.burgId===plan.burgId);
    if(site)return [{...site.envelope}];
    // Terrain recipes that predate Region metadata still deliver their exact
    // built Town plan. Its source vertices bound this display projection.
    const points=[...plan.plots.flatMap(p=>p.footprint),...plan.streets.flatMap(s=>s.centerline)];
    if(!points.length)return [];
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    return [{x:Math.min(...xs),y:Math.min(...ys),width:Math.max(...xs)-Math.min(...xs),height:Math.max(...ys)-Math.min(...ys)}];
  });
  if(!areas.length)return {local:drawnLocal,townPlans};
  const x=Math.min(...areas.map(a=>a.x)),y=Math.min(...areas.map(a=>a.y));
  const bounds={x,y,width:Math.max(...areas.map(a=>a.x+a.width))-x,height:Math.max(...areas.map(a=>a.y+a.height))-y};
  const shift=<T extends {x:number;z:number}>(p:T):T=>({...p,x:p.x+b.x*.3048,z:p.z+b.y*.3048});
  const waterBodies=(ground.waterBodies??[]).map(body=>({...body,pointsM:body.pointsM.map(shift),
    ...(body.centerlineM?{centerlineM:body.centerlineM.map(shift)}:{}),...(body.shoreEdgeM?{shoreEdgeM:body.shoreEdgeM.map(shift)}:{})}));
  // Routing profiles stay with Ground. Only the deck polygon and its rendering
  // metadata belong in this global-coordinate cartographic projection.
  const decks:GroundDeck[]=(ground.decks??[]).map(({approachProfile:_route,...deck})=>({...deck,cornersM:deck.cornersM.map(shift)}));
  const widths=(region?.rivers??[]).flatMap(r=>r.widthFtAt?.length?r.widthFtAt:[r.widthFt]);
  const riverInfluenceM=(Math.max(0,...widths.filter(w=>Number.isFinite(w)&&w>=0))/2+CELL_FT)*.3048;
  return {local:drawnLocal,townPlans,townSurface:{bounds,areas,waterBodies,decks,riverInfluenceM}};
}
