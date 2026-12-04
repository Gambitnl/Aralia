/** Connect fresh household approach planning to the same terrain, water,
 * walls, furniture, door leaves and measured-body movement used by play.
 * Full exterior ribbons and conservative disk caps are checked, not only a
 * clear centerline. This returns preparation evidence; it grants no land,
 * privacy, source adoption or accepted position. Run heavy work in a worker. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 09/11/2026, 02:12:37
 * Dependents: None (Orphan)
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '../worldforge/bridge/groundChunkLoader';
import type {LocalArtifact} from '../worldforge/artifacts';
import {groundArtifactSeedPath} from '../worldforge/bridge/groundRecord';
import {proposeHouseholdSiteApproaches,type HouseholdSiteApproachRequest,type HouseholdSiteApproaches} from '../worldforge/town/householdSiteApproaches';
import {groundSurfaceYM} from './groundSurfaceYM';
import {groundProposalSupportHeight,isGroundBodyClear,isGroundFootprintSupported,isValidGroundBodyFootprint,
 groundBodyFootprintPolygon,resolveGroundWalk,type GroundBodyFootprint,type GroundWalkSurfaces} from './groundBuildingMotion';
import {inspectGroundWaterFootprint} from '../worldforge/bridge/groundWaterSurfaceQuery';

const FT=.3048;
type Point=[number,number];
export interface GroundHouseholdApproachRequest extends Omit<HouseholdSiteApproachRequest,
 'radiusFt'|'heightFt'|'bodySourceKey'|'pointClear'|'segmentClear'|'entryGeometryClear'> {
 ground:GroundWorld;local:Pick<LocalArtifact,'seedPath'|'bounds'>;
 /** Whole measured gait/representation envelope in its forward local axes.
  * Zero yaw is required here; the actual portal determines entry facing. */
 body:{sourceKey:string;heightM:number;footprint:GroundBodyFootprint};
 /** Current/prepared leaf state, never forced open by this adapter. */
 openDoors:ReadonlySet<string>;surfaces?:GroundWalkSurfaces;
 maxPhysicalChecks?:number;
}
export interface GroundHouseholdApproachResult {
 approaches:HouseholdSiteApproaches;physicalChecks:number;physicalBudgetExhausted:boolean;
}

export function proposeGroundHouseholdApproaches(request:GroundHouseholdApproachRequest):GroundHouseholdApproachResult{
 let physicalChecks=0,planningChecks=0,physicalBudgetExhausted=false,stale=false;
 const assignments=request.allocation.assignments,allIds=assignments.map(a=>a.plotId);
 const refuse=(reason:Extract<HouseholdSiteApproaches,{status:'refused'}>['reason']):GroundHouseholdApproachResult=>({
  approaches:{status:'refused',sourceKey:request.input.sourceKey,checks:planningChecks,unplacedPlotIds:allIds,reason},
  physicalChecks,physicalBudgetExhausted});
 const {ground,local,body}=request,bounds={...local.bounds},limit=request.maxPhysicalChecks??100000;
 if(!Number.isSafeInteger(limit)||limit<1||limit>1000000)return refuse('budget');
 if(!isValidGroundBodyFootprint(body.footprint)||body.footprint.yawRad!==0
  ||!Number.isFinite(body.heightM)||body.heightM<=0||!body.sourceKey?.trim()
  ||!Number.isFinite(request.widthFt)||request.widthFt<=0)return refuse('body');
 const margin=body.footprint.marginM??0,shape={minXM:body.footprint.minXM-margin,maxXM:body.footprint.maxXM+margin,
  minZM:body.footprint.minZM-margin,maxZM:body.footprint.maxZM+margin,yawRad:0};
 const bodyRadius=Math.hypot(Math.max(Math.abs(shape.minXM),Math.abs(shape.maxXM)),Math.max(Math.abs(shape.minZM),Math.abs(shape.maxZM)));
 const r=request.widthFt*FT/2;
 // Turning inside an exterior cap must contain the complete measured box.
 if(r<bodyRadius)return refuse('body');
 if(!local.seedPath||groundArtifactSeedPath(ground)!==local.seedPath
  ||![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||bounds.width<=0||bounds.height<=0)return refuse('source');
 const town=ground.townPlans?.find(t=>t.burgId===request.input.town.burgId)?.plan;
 if(!town||assignments.some(a=>{
  const building=ground.buildings.find(b=>b.id===`wf-plot-${request.input.town.burgId}-${a.plotId}`);
  const plot=town.plots.find(p=>p.id===a.plotId);
  return !building||building.blueprintSignature!==a.fit.planSignature||!plot
   ||JSON.stringify(plot.footprint)!==JSON.stringify(a.fit.input.footprint);
 }))return refuse('source');
 const doors=new Set(request.openDoors),current=()=>{
  if(stale)return false;
  if(!request.sourceStillCurrent()||request.openDoors.size!==doors.size||[...doors].some(key=>!request.openDoors.has(key)))stale=true;
  return !stale;
 };
 const point=([x,z]:Point)=>({xM:(x-bounds.x)*FT,zM:(z-bounds.y)*FT});
 const contains=(p:{xM:number;zM:number},f:GroundBodyFootprint)=>{
  const hull=groundBodyFootprintPolygon(p,f);
  return !!hull&&hull.every(v=>v.x>=0&&v.z>=0&&v.x<=bounds.width*FT&&v.z<=bounds.height*FT);
 };
 const inspect=(p:{xM:number;zM:number},f:GroundBodyFootprint)=>{
  if(!current())return false;
  if(physicalChecks>=limit){physicalBudgetExhausted=true;return false}physicalChecks++;
  if(!contains(p,f))return false;
  const y=groundProposalSupportHeight(ground,{...p,yM:groundSurfaceYM(ground,p.xM,p.zM)},doors,request.surfaces);
  if(y===null)return false;
  const pose={...p,yM:y},water=inspectGroundWaterFootprint(ground,p,f);
  return water.status==='valid'&&(water.surfaceY===undefined||water.surfaceY<=y-.05)
   &&isGroundFootprintSupported(ground,pose,f,doors,request.surfaces)
   &&isGroundBodyClear(ground,pose,body.heightM,f,doors,request.surfaces);
 };
 const caps=new Map<string,boolean>(),segments=new Map<string,boolean>(),half=r*Math.sin(Math.PI/64);
 const cap=(p:Point)=>{
  if(!current())return false;const key=p.join(':');if(caps.has(key))return caps.get(key)!;
  let okay=true;
  // These 32 diameter strips CONTAIN a full disk: any radial direction is at
  // most pi/64 from an axis, with transverse distance at most r*sin(pi/64).
  // Their small outside corners are conservative; no inscribed cap shrinks it.
  for(let k=0;k<32;k++)if(!inspect(point(p),{minXM:-half,maxXM:half,minZM:-r,maxZM:r,yawRad:k*Math.PI/32})){okay=false;break}
  caps.set(key,okay);return okay;
 };
 const segment=(p:Point,q:Point)=>{
  if(!current())return false;const key=[p.join(':'),q.join(':')].sort().join('|');
  if(segments.has(key))return segments.get(key)!;
  const a=point(p),b=point(q),dx=b.xM-a.xM,dz=b.zM-a.zM,length=Math.hypot(dx,dz),
   count=Math.max(1,Math.ceil(length/.2)),yaw=Math.atan2(dx,dz);
  let okay=cap(p)&&cap(q);
  // Adjacent rectangles cover the whole ribbon. A thin obstacle or water
  // patch between route nodes cannot be skipped by center-only sampling.
  for(let j=0;j<count&&okay;j++){const t=(j+.5)/count;okay=inspect({xM:a.xM+dx*t,zM:a.zM+dz*t},
   {minXM:-r,maxXM:r,minZM:-length/count/2,maxZM:length/count/2,yawRad:yaw})}
  segments.set(key,okay);return okay;
 };
 const entry=(_plotId:number,door:Point,outside:Point)=>{
  if(!current())return false;
  const d=point(door),out=point(outside),dx=out.xM-d.xM,dz=out.zM-d.zM,length=Math.hypot(dx,dz);
  if(length<1e-8)return false;
  const inset=Math.max(1,bodyRadius+.1),inside={xM:d.xM-dx/length*inset,zM:d.zM-dz/length*inset},
   f={...shape,yawRad:Math.atan2(dx,dz)};
  if(!inspect(inside,f)||!inspect(out,f))return false;
  const y=groundProposalSupportHeight(ground,{...inside,yM:groundSurfaceYM(ground,inside.xM,inside.zM)},doors,request.surfaces);
  if(y===null)return false;
  const moved=resolveGroundWalk(ground,{...inside,yM:y},out,doors,request.surfaces,body.heightM,bodyRadius,f);
  if(moved.blocked||Math.hypot(moved.xM-out.xM,moved.zM-out.zM)>.001)return false;
  const total=length+inset,swept={...f,minZM:shape.minZM-total/2,maxZM:shape.maxZM+total/2},
   middle={xM:(inside.xM+out.xM)/2,zM:(inside.zM+out.zM)/2},water=inspectGroundWaterFootprint(ground,middle,swept);
  if(water.status!=='valid'||water.surfaceY!==undefined&&water.surfaceY>Math.min(y,moved.yM)-.05)return false;
  const back=resolveGroundWalk(ground,moved,inside,doors,request.surfaces,body.heightM,bodyRadius,f);
  return current()&&!back.blocked&&Math.hypot(back.xM-inside.xM,back.zM-inside.zM)<.001;
 };
 const approaches=proposeHouseholdSiteApproaches({...request,bodySourceKey:body.sourceKey,
  radiusFt:Math.max(Math.abs(shape.minXM),Math.abs(shape.maxXM))/FT,heightFt:body.heightM/FT,
  pointClear:cap,segmentClear:segment,entryGeometryClear:entry,sourceStillCurrent:current});
 planningChecks=approaches.checks;
 if(physicalBudgetExhausted)return refuse('budget');
 if(!current())return refuse('source');
 return {approaches,physicalChecks,physicalBudgetExhausted};
}
