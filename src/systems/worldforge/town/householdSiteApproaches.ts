/** Connect fresh household proposals to explicitly public streets through the
 * existing bounded approach search. The selected blueprint owns the doorway;
 * parcel midpoints never substitute for it. This produces source proposals,
 * not walking, door access, land rights or adoption of an established town.
 * This is a surface-street strategy; aerial and underground connection layers
 * remain with their topology owners rather than being flattened onto it. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 09/11/2026, 00:13:11
 * Dependents: None (Orphan)
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {HouseholdSiteAllocationInput,HouseholdSiteAllocation} from './householdBuildingFit';
import {buildingPlanSignature} from '../interior/buildingSource';
import {blueprintSiteOrigin} from '../interior/blueprintTypes';
import {siteOrientationFromQuad,sitePartScenePosition} from '../bridge/sitePartTransform';
import {ruralApproachSteps} from './ruralApproachRoute';
import {createPublicCorridorCoverage} from '../../world3d/publicCorridorFootprint';
import {validFootprint,footprintFitsLot,footprintBounds,boundsOverlap,footprintDistance,footprintRouteDistance,
 footprintBoundaryDistance,pointInsideFootprint} from '../props/propFootprint';

type Point=[number,number];
type Proposal=Extract<HouseholdSiteAllocation,{status:'proposal'}>;
export interface HouseholdSiteApproachRequest {
  input:HouseholdSiteAllocationInput;
  allocation:Proposal;
  /** Source-owned land containing complete approach widths, including the
   * public road junctions. A parcel boundary alone cannot grant this land. */
  landBoundary:Point[];
  /** Optional complete land domain as explicitly admitted convex pieces,
   * including lawful road strips. Internal joins may be crossed; private gaps
   * remain outside. This replaces the single boundary's coverage check and
   * grants neither ownership nor physical support. Omission preserves it. */
  landRegions?:readonly (readonly Point[])[];
  publicStreetIds:readonly number[];
  bodySourceKey:string;
  radiusFt:number;
  heightFt:number;
  widthFt:number;
  /** Caller-owned terrain, support, body and land admission in artifact feet.
   * Both include the full requested width, not just a clear centerline. */
  pointClear:(point:Point)=>boolean;
  segmentClear:(from:Point,to:Point)=>boolean;
  /** The actual portal, support and operating leaf need their own geometry
   * owner. A true geometry result never grants the player private access. */
  entryGeometryClear:(plotId:number,door:Point,outside:Point)=>boolean;
  /** Existing preparation/source owner checks its captured source, body and
   * land epoch. It must also recheck before any eventual adoption or walking. */
  sourceStillCurrent:()=>boolean;
  maxChecks?:number;
  maxExpanded?:number;
}
export type HouseholdSiteApproaches =
 | {status:'proposal';sourceKey:string;bodySourceKey:string;radiusFt:number;heightFt:number;checks:number;paths:Array<{
     plotId:number;siteId:string;door:Point;outside:Point;streetId:number;widthFt:number;entryWidthFt:number;
     /** Door first, public street last. The first leg uses the actual portal
      * width and its separate admission; it does not widen a four-foot leaf
      * to the outdoor path width. No actor has traversed these points. */
     points:Point[];
   }>}
 | {status:'refused';sourceKey:string;checks:number;unplacedPlotIds:number[];
     reason:'source'|'retained-source'|'body'|'land'|'entrance'|'route'|'budget'};
const shape=(p:readonly Point[])=>p.map(([x,z])=>({x,z}));
const FT=.3048;
const distance=(a:Point,b:Point)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const projection=(p:Point,a:Point,b:Point):Point=>{
 const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
 const t=length?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)):0;
 return [a[0]+t*dx,a[1]+t*dy];
};

export function proposeHouseholdSiteApproaches(request:HouseholdSiteApproachRequest):HouseholdSiteApproaches {
 const steps=householdSiteApproachSteps(request);
 for(;;){const next=steps.next();if(next.done)return next.value;}
}

/** Each clearance operation yields through the same approach-search owner.
 * Live callers must service these steps with their existing shared work budget;
 * the batch facade is for offline preparation, never a render callback. */
export function* householdSiteApproachSteps(request:HouseholdSiteApproachRequest):Generator<void,HouseholdSiteApproaches,void> {
 const {input,allocation,widthFt,radiusFt}=request;let checks=0,exhausted=false,stale=false;
 const refuse=(reason:Extract<HouseholdSiteApproaches,{status:'refused'}>['reason']):HouseholdSiteApproaches=>
  ({status:'refused',sourceKey:input.sourceKey,checks,unplacedPlotIds:[...input.plotIds],reason});
 if(input.context.retainedSource)return refuse('retained-source');
 if(request.sourceStillCurrent()!==true)return refuse('source');
 const ids=[...input.plotIds].sort((a,b)=>a-b),publicIds=[...request.publicStreetIds].sort((a,b)=>a-b);
 if(input.use!=='fresh-source-proposal'||allocation.status!=='proposal'||allocation.sourceKey!==input.sourceKey
  ||!ids.length||ids.length>32||new Set(ids).size!==ids.length||input.sites.length>64
  ||allocation.assignments.length!==ids.length||new Set(allocation.assignments.map(a=>a.plotId)).size!==ids.length
  ||new Set(allocation.assignments.map(a=>a.siteId)).size!==ids.length
  ||allocation.assignments.some(a=>!ids.includes(a.plotId))||!publicIds.length||publicIds.length>32
  ||new Set(publicIds).size!==publicIds.length||publicIds.some(i=>!Number.isSafeInteger(i)||i<0))return refuse('source');
 const limit=request.maxChecks??8000,expanded=request.maxExpanded??2000;
 if(typeof request.bodySourceKey!=='string'||!request.bodySourceKey.trim()
  ||!Number.isFinite(request.heightFt)||request.heightFt<=0
  ||!Number.isFinite(radiusFt)||radiusFt<=0||!Number.isFinite(widthFt)||widthFt<radiusFt*2
  ||!Number.isSafeInteger(limit)||limit<1||limit>32768||!Number.isSafeInteger(expanded)||expanded<1||expanded>8000)
  return refuse('body');
 const land=shape(request.landBoundary);
 if(request.landBoundary.length>512||!validFootprint(land))return refuse('land');
 const coverage=request.landRegions===undefined?undefined:
  createPublicCorridorCoverage(request.landRegions.map(shape));
 if(request.landRegions!==undefined&&!coverage)return refuse('land');
 const streets=publicIds.map(id=>input.town.streets.filter(s=>s.id===id));
 if(streets.some(s=>s.length!==1||!Number.isFinite(s[0].widthFt)||s[0].widthFt<=0
  ||s[0].centerline.length<2||s[0].centerline.some(p=>p.length!==2||!p.every(Number.isFinite))))return refuse('source');
 if(streets.reduce((n,s)=>n+s[0].centerline.length-1,0)>128)return refuse('budget');
 const assignments=[...allocation.assignments].sort((a,b)=>a.plotId-b.plotId);
 const paths:Extract<HouseholdSiteApproaches,{status:'proposal'}>['paths']=[];
 const query=(read:()=>boolean)=>{
  if(stale)return false;
  if(request.sourceStillCurrent()!==true){stale=true;return false;}
  if(checks>=limit){exhausted=true;return false;}checks++;
  const result=read()===true;
  if(request.sourceStillCurrent()!==true){stale=true;return false;}return result;
 };
 for(const assignment of assignments){
  const site=input.sites.filter(s=>s.id===assignment.siteId),fit=assignment.fit,front=fit.plan.frontage;
  const homes=input.town.plots.filter(p=>p.id===assignment.plotId);
  if(site.length!==1||fit.input.id!==assignment.plotId||fit.plan.buildingId!==assignment.plotId
   ||homes.length!==1||!homes[0].pop?.residential||homes[0].pop.homeId!==assignment.homeId
   ||fit.input.household?.homeId!==assignment.homeId||(homes[0].storeys??1)!==fit.input.storeys
   ||fit.planSignature!==buildingPlanSignature(fit.plan)||!front||front.side!=='minY'
   ||!Number.isFinite(front.entryX)||!Number.isFinite(front.entryY)||Math.abs(front.entryY)>1e-6)
   return refuse('source');
  const footprint=fit.input.footprint;
  if(footprint.length!==4||!validFootprint(shape(footprint)))return refuse('source');
  const [a,b,,d]=footprint,w=distance(a,b),h=distance(a,d);
  const origin=blueprintSiteOrigin(fit.plan);
  if(!Number.isFinite(origin.x)||!Number.isFinite(origin.y)||fit.plan.widthFt>w+1e-6||fit.plan.depthFt>h+1e-6)
   return refuse('source');
  if(!(w>0&&h>0)||Math.abs((b[0]-a[0])/w*(d[0]-a[0])/h+(b[1]-a[1])/w*(d[1]-a[1])/h)>1e-6
   ||distance(footprint[2],[b[0]+d[0]-a[0],b[1]+d[1]-a[1]])>1e-6*Math.max(w,h)
   ||front.entryX<0||front.entryX>fit.plan.widthFt)return refuse('entrance');
  const parcel=shape(site[0].footprint);
  if(!validFootprint(parcel)||footprint.some(p=>footprintRouteDistance(parcel,{x:p[0],z:p[1]},
    {x:p[0],z:p[1]})>1e-6))return refuse('source');
  // Use the same centered plan origin, yaw and depth sign as actual site parts.
  // A non-grid parcel can surround a snapped plan; anchoring that plan to c0
  // would miss the rendered leaf. Explicit authored origins remain intact.
  const orientation=siteOrientationFromQuad(footprint.map(([x,z])=>({x,z})));
  const at=(x:number,y:number):Point=>{
   const p=sitePartScenePosition({x:(x-origin.x)*FT,z:(y-origin.y)*FT,h:0},
    {groupX:(a[0]+footprint[2][0])/2*FT,groupZ:(a[1]+footprint[2][1])/2*FT,surfaceY:0,...orientation});
   return [p.x/FT,p.z/FT];
  };
  const entries=fit.plan.floors.find(f=>f.level===0)?.doors.filter(door=>door.isEntry
   &&Math.abs(door.x-front.entryX)<1e-6&&Math.abs(door.y-front.entryY)<1e-6)??[];
  if(entries.length!==1||entries[0].axis!=='x'||!Number.isFinite(entries[0].clearWidthFt)
   ||entries[0].clearWidthFt!<radiusFt*2)return refuse('entrance');
  const door=at(front.entryX,front.entryY),outside=at(front.entryX,-widthFt/2-1);
  // Other parcels remain private/reserved even when their building is smaller
  // or their candidate is unused. Only this household's spare parcel ground
  // may host its connection, subject to the supplied land/support admission.
  const polygons=[...(input.reserved??[]),...input.town.plots.filter(p=>!ids.includes(p.id)).map(p=>p.footprint),
   ...(input.town.civicGrounds??[]).map(g=>g.grounds),...input.sites.filter(s=>s.id!==site[0].id).map(s=>s.footprint)];
  // Keep the actual L/court mass. Row runs reduce geometry work without filling
  // the home's voids or substituting the larger reserved parcel as its wall.
  const rows=new Map<number,number[]>();
  for(const c of fit.plan.footprintCells){const row=rows.get(c.cy)??[];row.push(c.cx);rows.set(c.cy,row);}
  for(const [cy,columns]of rows){
   columns.sort((a,b)=>a-b);let start=columns[0],end=start;
   for(let i=1;i<=columns.length;i++){
    if(i<columns.length&&columns[i]===end+1){end=columns[i];continue;}
    const mass=[at(start*5,cy*5),at((end+1)*5,cy*5),at((end+1)*5,(cy+1)*5),at(start*5,(cy+1)*5)];
    if(mass.some(p=>footprintRouteDistance(parcel,{x:p[0],z:p[1]},{x:p[0],z:p[1]})>1e-6))return refuse('land');
    polygons.push(mass);
    start=columns[i];end=start;
   }
  }
  const obstacles=polygons.map(p=>{const polygon=shape(p);return {polygon,bounds:footprintBounds(polygon)};});
  if(obstacles.some(o=>!validFootprint(o.polygon)))return refuse('land');
  yield;if(!query(()=>request.entryGeometryClear(assignment.plotId,[...door],[...outside])))return refuse(stale?'source':exhausted?'budget':'entrance');
  const clear=(polygon:Point[])=>{
   const hull=shape(polygon),bounds=footprintBounds(hull);
   return (coverage?coverage.contains(hull):footprintFitsLot(hull,land,.001))&&obstacles.every(o=>!boundsOverlap(bounds,o.bounds)||footprintDistance(hull,o.polygon)>.001)
    &&(input.town.courtyards??[]).every(c=>footprintRouteDistance(hull,{x:c.center[0],z:c.center[1]},
      {x:c.center[0],z:c.center[1]})>=c.radiusFt+.001);
  };
  // End caps and turns use the complete requested radius. An axis-aligned
  // square would invent extra diagonal width and refuse rotated frontages.
  const capClear=(p:Point)=>{
   const point={x:p[0],z:p[1]},r=widthFt/2,bounds={minX:p[0]-r,maxX:p[0]+r,minZ:p[1]-r,maxZ:p[1]+r};
   // Subtract the real convex land pieces from a bounding square, then check
   // exact distance to every uncovered piece. Internal joins disappear, but
   // a gap inside the circular cap still refuses. The square's diagonal
   // corners are not invented body width, and no inscribed cap shrinks it.
   const margin=r+.001,remainder=coverage?.uncovered(shape([[p[0]-margin,p[1]-margin],
    [p[0]+margin,p[1]-margin],[p[0]+margin,p[1]+margin],[p[0]-margin,p[1]+margin]]));
   const landClear=coverage?remainder!==null&&remainder!==undefined
    &&remainder.every(piece=>footprintRouteDistance(piece,point,point)>=margin-1e-9):
    pointInsideFootprint(point,land)&&footprintBoundaryDistance([point],land)>=margin;
   return landClear
    &&obstacles.every(o=>!boundsOverlap(bounds,o.bounds)||footprintRouteDistance(o.polygon,point,point)>r+.001)
    &&(input.town.courtyards??[]).every(c=>distance(p,c.center)>r+c.radiusFt+.001);
  };
  const pointClear=(p:Point)=>query(()=>capClear(p)&&request.pointClear([...p]));
  const segmentClear=(p:Point,q:Point)=>query(()=>{
   const length=distance(p,q);if(length<1e-8)return capClear(p)&&request.segmentClear([...p],[...q]);
   const x=-(q[1]-p[1])/length*widthFt/2,y=(q[0]-p[0])/length*widthFt/2;
   return clear([[p[0]+x,p[1]+y],[q[0]+x,q[1]+y],[q[0]-x,q[1]-y],[p[0]-x,p[1]-y]])
    &&capClear(p)&&capClear(q)&&request.segmentClear([...p],[...q]);
  });
  const targets:Array<{point:Point;streetId:number}>=[],seen=new Set<string>();
  for(const [street]of streets){
   if(street.widthFt<widthFt)continue;
   for(let i=1;i<street.centerline.length;i++)for(const p of [projection(outside,street.centerline[i-1],street.centerline[i]),
     street.centerline[i-1],street.centerline[i]]){
    const key=p[0].toFixed(6)+':'+p[1].toFixed(6);if(seen.has(key))continue;seen.add(key);
    targets.push({point:[...p],streetId:street.id});
   }
  }
  targets.sort((a,b)=>distance(outside,a.point)-distance(outside,b.point)||a.streetId-b.streetId
   ||a.point[0]-b.point[0]||a.point[1]-b.point[1]);
  let searchLimit=false;
  const result=yield* ruralApproachSteps({start:outside,targets:targets.map(t=>t.point),step:Math.max(.5,widthFt/2),
   maxExpanded:expanded,pointClear,segmentClear,onRefusal:reason=>{searchLimit=reason==='search-limit';}});
  if(!result)return refuse(stale?'source':exhausted||searchLimit?'budget':'route');
  paths.push({plotId:assignment.plotId,siteId:assignment.siteId,door,outside,streetId:targets[result.targetIndex].streetId,
   widthFt,entryWidthFt:entries[0].clearWidthFt!,points:[[...door],...result.points.map(p=>[...p] as Point)]});
 }
 yield;if(stale||request.sourceStillCurrent()!==true)return refuse('source');
 return {status:'proposal',sourceKey:input.sourceKey,bodySourceKey:request.bodySourceKey,radiusFt,heightFt:request.heightFt,checks,paths};
}
