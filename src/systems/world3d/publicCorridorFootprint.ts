/** Check a whole body footprint against adjoining public road/platform pieces.
 * Internal joins are usable; gaps and concave notches remain outside the route.
 * Public callers supply land-use pieces; support callers supply actual floor
 * pieces. This geometry helper grants no support height, movement or permission
 * itself. Callers still own source validity, private plots and body clearance.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 03:07:05
 * Dependents: systems/world3d/groundBuildingMotion.ts, systems/worldforge/town/householdApproachLand.ts, systems/worldforge/town/householdSiteApproaches.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {clipHalfPlane,signedArea,type HalfPlane} from '../worldforge/town/townLots';
import {boundsOverlap,convexFootprint,footprintBounds,validFootprint,type FootprintPoint} from '../worldforge/props/propFootprint';

type Polygon=readonly FootprintPoint[];
type Tuple=[number,number];
const AREA_EPS=1e-8;
const area=(p:readonly Tuple[])=>Math.abs(signedArea(p));
const tuples=(p:Polygon):Tuple[]=>p.map(q=>[q.x,q.z]);
function convex(p:Polygon):boolean {
  return p.length<=64&&validFootprint(p)&&Math.abs(area(tuples(p))-area(tuples(convexFootprint(p))))<=AREA_EPS;
}
function planes(p:Polygon):HalfPlane[]{
  const sign=signedArea(tuples(p))>=0?1:-1;
  return p.flatMap((a,i)=>{const b=p[(i+1)%p.length],dx=b.x-a.x,dz=b.z-a.z,n=Math.hypot(dx,dz);
    return n<1e-10?[]:[{nx:sign*dz/n,ny:-sign*dx/n,c:sign*(dz*a.x-dx*a.z)/n}];});
}

/** Subtract each convex public piece from the body polygon using the existing
 * town-lot half-plane clipper. A remainder is genuinely uncovered: corner-only
 * or perimeter samples could miss a thin gap running through the body.
 * The work cap refuses pathological fragmentation rather than granting access.
 */
export function createPublicCorridorCoverage(regions:readonly Polygon[]):{contains:(hull:Polygon)=>boolean;uncovered:(hull:Polygon)=>FootprintPoint[][]|null}|null {
  if(!regions.length||regions.length>512||regions.some(p=>!p.length||p.some(v=>![v.x,v.z].every(Number.isFinite))))return null;
  // Global town coordinates can be millions of feet. Subtract a shared origin
  // before area/half-plane work so a real private gap cannot disappear through
  // cancellation, and a usable shared join cannot become a false obstruction.
  // Inputs stay untouched; uncovered output returns in the caller's frame.
  const origin={...regions[0][0]},local=(p:Polygon)=>p.map(v=>({x:v.x-origin.x,z:v.z-origin.z}));
  const shifted=regions.map(local);if(shifted.some(p=>!convex(p)))return null;
  const owned=shifted.map(p=>({bounds:footprintBounds(p),planes:planes(p)}));
  const uncoveredLocal=(source:Polygon):FootprintPoint[][]|null=>{
    const hull=local(source);if(!convex(hull))return null;
    const bounds=footprintBounds(hull),body=tuples(hull),near=owned.filter(p=>boundsOverlap(bounds,p.bounds));
    const inside=(p:Tuple,h:HalfPlane)=>h.nx*p[0]+h.ny*p[1]<=h.c+1e-9;
    if(near.some(p=>body.every(v=>p.planes.every(h=>inside(v,h)))))return [];
    let remainder:Tuple[][]=[body];
    for(const region of near){
      const next:Tuple[][]=[];
      for(const piece of remainder){
        let rest=piece;
        for(const h of region.planes){
          const outside=clipHalfPlane(rest,{nx:-h.nx,ny:-h.ny,c:-h.c});
          if(area(outside)>AREA_EPS)next.push(outside);
          rest=clipHalfPlane(rest,h);
          if(area(rest)<=AREA_EPS)break;
        }
        if(next.length>128)return null;
      }
      remainder=next;if(!remainder.length)return [];
    }
    return remainder.map(piece=>piece.map(([x,z])=>({x,z})));
  };
  // Remainders expose geometry only. A support owner must supply actual
  // near-feet floors; public land by itself still grants neither support nor access.
  return {
    uncovered(hull){return uncoveredLocal(hull)?.map(piece=>piece.map(p=>({x:p.x+origin.x,z:p.z+origin.z})))??null;},
    contains(hull){return uncoveredLocal(hull)?.length===0;},
  };
}

/** Keep the authored road width. Inscribed 32-sided end caps are conservative
 * approximations of its circular joins; they never widen public land. */
export function roadCorridorPolygons(roads:readonly {points:readonly FootprintPoint[];widthM:number}[]):FootprintPoint[][]|null {
  const result:FootprintPoint[][]=[],caps=new Set<string>();let segments=0;
  for(const road of roads){
    if(!Number.isFinite(road.widthM)||road.widthM<=0||road.points.length<2||road.points.some(p=>![p.x,p.z].every(Number.isFinite)))return null;
    const r=road.widthM/2;
    for(const p of road.points){const key=p.x+':'+p.z+':'+r;if(caps.has(key))continue;caps.add(key);
      result.push(Array.from({length:32},(_,i)=>({x:p.x+Math.cos(i*Math.PI/16)*r,z:p.z+Math.sin(i*Math.PI/16)*r})));}
    for(let i=1;i<road.points.length;i++){
      if(++segments>128)return null;
      const a=road.points[i-1],b=road.points[i],dx=b.x-a.x,dz=b.z-a.z,n=Math.hypot(dx,dz);if(n<1e-8)continue;
      const x=-dz/n*r,z=dx/n*r;
      result.push([{x:a.x+x,z:a.z+z},{x:b.x+x,z:b.z+z},{x:b.x-x,z:b.z-z},{x:a.x-x,z:a.z-z}]);
    }
  }
  return result;
}
