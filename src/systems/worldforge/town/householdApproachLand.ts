/** Describe land use for a complete NEW surface-household proposal.
 * A fresh source owner must explicitly choose town commons for unassigned ward
 * ground. Private parcels, workplaces, civic ground and unused alternatives
 * stay distinct. This proposed program never adopts a world or authenticates
 * an actor; existing room/door/property owners still decide live permissions. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 03:07:05
 * Dependents: systems/world3d/freshHouseholdLayout.ts
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import earcut from 'earcut';
import type {HouseholdDistrictProposal} from './householdDistrictSites';
import {signedArea} from './townLots';
import {buildingPlanSignature} from '../interior/buildingSource';
import {blueprintSiteOrigin} from '../interior/blueprintTypes';
import {siteOrientationFromQuad,sitePartScenePosition} from '../bridge/sitePartTransform';
import {createPublicCorridorCoverage,roadCorridorPolygons} from '../../world3d/publicCorridorFootprint';
import {validFootprint,footprintFitsLot,footprintBounds,boundsOverlap,footprintDistance} from '../props/propFootprint';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';
type Point=[number,number];
type District=Extract<HouseholdDistrictProposal,{status:'proposal'}>;
export interface HouseholdApproachLandPolicy {
 /** An explicit initial-source decision, never inferred from an empty plot. */
 unassignedWardLand:'town-commons';
 publicStreetIds:readonly number[];
}
export interface ProposedHouseholdLand {
 kind:'fresh-household-land-v1';sourceKey:string;burgId:number;wardIndex:number;
 policy:HouseholdApproachLandPolicy;origin:Point;boundary:Point[];
 commons:Point[][];
 /** Sub-millionth-square-foot subtraction remnants stay UNASSIGNED, never filled. */
 unassignedSlivers:Point[][];roads:Array<{streetId:number;regions:Point[][]}>;
 households:Array<{plotId:number;homeId:string;siteId:string;parcel:Point[];buildingMass:Point[][]}>;
 protected:Point[][];
 /** Whole planning domain includes PRIVATE yards; it is not public access. */
 planningRegions:Point[][];signature:string;
}
export type HouseholdApproachLandResult=
 |{status:'proposal';land:ProposedHouseholdLand}
 |{status:'refused';reason:'policy'|'source'|'retained-source'|'land'|'budget'};
const FT=.3048,MAX_PIECES=512;
const shape=(p:readonly Point[])=>p.map(([x,z])=>({x,z}));
const points=(p:readonly {x:number;z:number}[])=>p.map(({x,z})=>[x,z] as Point);
const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v)) as T;
const fail=(reason:Extract<HouseholdApproachLandResult,{status:'refused'}>['reason']):HouseholdApproachLandResult=>({status:'refused',reason});

export function proposeHouseholdApproachLand(district:District,policy:HouseholdApproachLandPolicy):HouseholdApproachLandResult{
 if(!policy||policy.unassignedWardLand!=='town-commons'||!Array.isArray(policy.publicStreetIds)
  ||!policy.publicStreetIds.length||new Set(policy.publicStreetIds).size!==policy.publicStreetIds.length)return fail('policy');
 const {input,allocation}=district;
 if(input.context.retainedSource||input.context.eventLog)return fail('retained-source');
 const assignments=allocation.assignments;
 if(district.status!=='proposal'||input.use!=='fresh-source-proposal'||input.sourceKey!==district.sourceKey
  ||allocation.sourceKey!==district.sourceKey||!Number.isSafeInteger(district.wardIndex)||district.wardIndex<0
  ||!assignments.length||assignments.length>32||new Set(input.plotIds).size!==input.plotIds.length
  ||assignments.length!==input.plotIds.length||new Set(assignments.map(a=>a.plotId)).size!==assignments.length
  ||new Set(assignments.map(a=>a.homeId)).size!==assignments.length
  ||input.plotIds.some(id=>!assignments.some(a=>a.plotId===id)))return fail('source');
 // Subtraction uses local coordinates to avoid large-world shoelace
 // cancellation. Stored points remain in the original canonical feet frame.
 if(!Array.isArray(input.boundary)||input.boundary.length<3||input.boundary.length>128)return fail('land');
 const origin=[...input.boundary[0]] as Point;
 const local=(p:readonly Point[])=>p.map(([x,z])=>[x-origin[0],z-origin[1]] as Point);
 const global=(p:readonly Point[])=>p.map(([x,z])=>[x+origin[0],z+origin[1]] as Point);
 const triangles=(polygon:readonly Point[]):Point[][]=>{
  const p=local(polygon);if(p.length>128||!validFootprint(shape(p)))throw Error('land');
  // Keep convex source shapes intact; triangulating a round court first
  // multiplies subtraction fragments without changing its protected area.
  if(createPublicCorridorCoverage([shape(p)]))return [p];
  const ids=earcut(p.flat());
  if(!ids.length||ids.length%3)throw Error('land');
  const pieces=Array.from({length:ids.length/3},(_,i)=>ids.slice(i*3,i*3+3).map(j=>[...p[j]] as Point));
  const area=Math.abs(signedArea(p)),sum=pieces.reduce((n,p)=>n+Math.abs(signedArea(p)),0);
  if(Math.abs(area-sum)>Math.max(1e-7,area*1e-8))throw Error('land');
  return pieces;
 };
 try{
  const ward=triangles(input.boundary),households:ProposedHouseholdLand['households']=[];
  for(const a of assignments){
   const sites=input.sites.filter(s=>s.id===a.siteId),plots=input.town.plots.filter(p=>p.id===a.plotId),fit=a.fit;
   if(sites.length!==1||plots.length!==1||!plots[0].pop?.residential||plots[0].pop.homeId!==a.homeId
    ||fit.input.household?.homeId!==a.homeId||fit.planSignature!==buildingPlanSignature(fit.plan)
    ||!footprintFitsLot(shape(local(sites[0].footprint)),shape(local(input.boundary)),1e-6)
    ||!createPublicCorridorCoverage([shape(local(sites[0].footprint))])?.contains(shape(local(fit.input.footprint))))return fail('source');
   const footprint=fit.input.footprint;
   if(footprint.length!==4)return fail('source');
   const center={groupX:(footprint[0][0]+footprint[2][0])/2*FT,groupZ:(footprint[0][1]+footprint[2][1])/2*FT,
    surfaceY:0,...siteOrientationFromQuad(footprint.map(([x,z])=>({x:x*FT,z:z*FT})))};
   const start=blueprintSiteOrigin(fit.plan),at=(x:number,z:number):Point=>{
    const p=sitePartScenePosition({x:(x-start.x)*FT,z:(z-start.y)*FT,h:0},center);return[p.x/FT,p.z/FT];
   };
   // Preserve real L/court voids: merge only occupied five-foot cell runs.
   const rows=new Map<number,number[]>();
   for(const cell of fit.plan.footprintCells){const xs=rows.get(cell.cy)??[];xs.push(cell.cx);rows.set(cell.cy,xs)}
   const buildingMass:Point[][]=[];
   for(const [cy,xs]of rows){xs.sort((a,b)=>a-b);let first=xs[0],last=first;
    for(let i=1;i<=xs.length;i++){if(i<xs.length&&xs[i]===last+1){last=xs[i];continue}
     buildingMass.push([at(first*5,cy*5),at((last+1)*5,cy*5),at((last+1)*5,(cy+1)*5),at(first*5,(cy+1)*5)]);
     first=xs[i];last=first;
    }
   }
   households.push({plotId:a.plotId,homeId:a.homeId,siteId:a.siteId,parcel:copy(sites[0].footprint),buildingMass});
  }
  const occupied=new Set(assignments.map(a=>a.siteId));
  const rawProtected=[...(input.reserved??[]),...input.town.plots.filter(p=>!input.plotIds.includes(p.id)).map(p=>p.footprint),
   ...(input.town.civicGrounds??[]).map(g=>g.grounds),...input.sites.filter(s=>!occupied.has(s.id)).map(s=>s.footprint)];
  for(const court of input.town.courtyards??[]){
   if(![...court.center,court.radiusFt].every(Number.isFinite)||court.radiusFt<=0)return fail('land');
   // Circumscribe the source court; an inscribed mask could give away its rim.
   const radius=court.radiusFt/Math.cos(Math.PI/32);
   rawProtected.push(Array.from({length:32},(_,i)=>[court.center[0]+Math.cos(i*Math.PI/16)*radius,
    court.center[1]+Math.sin(i*Math.PI/16)*radius] as Point));
  }
  if(rawProtected.length>2048)return fail('budget');
  const reserved=rawProtected.flatMap(triangles);
  const privatePieces=households.flatMap(h=>triangles(h.parcel)),mask=[...reserved,...privatePieces];
  if(mask.length>MAX_PIECES)return fail('budget');
  const coverage=mask.length?createPublicCorridorCoverage(mask.map(shape)):undefined;
  if(mask.length&&!coverage)return fail('land');
  const commons:Point[][]=[],unassignedSlivers:Point[][]=[];
  for(const piece of ward){
   const remainder=coverage?coverage.uncovered(shape(piece)):[shape(piece)];
   if(!remainder)return fail('budget');
   for(const region of remainder.map(points)){
    // Do not promote numerical edge remnants into usable public ground.
    // The omitted area is explicit and never taken from a private reservation.
    if(Math.abs(signedArea(region))<1e-6)unassignedSlivers.push(global(region));
    else commons.push(global(region));
   }
   if(commons.length>MAX_PIECES)return fail('budget');
  }
  const roads:ProposedHouseholdLand['roads']=[];
  for(const id of policy.publicStreetIds){
   const matches=input.town.streets.filter(s=>s.id===id);if(matches.length!==1)return fail('source');
   const street=matches[0],pieces=roadCorridorPolygons([{widthM:street.widthFt*FT,
    points:street.centerline.map(([x,z])=>({x:(x-origin[0])*FT,z:(z-origin[1])*FT}))}]);
   if(!pieces)return fail('land');
   roads.push({streetId:id,regions:pieces.map(p=>p.map(v=>[v.x/FT+origin[0],v.z/FT+origin[1]]))});
  }
  const protectedPieces=reserved.map(global),planningRegions=[...commons,...privatePieces.map(global),...roads.flatMap(r=>r.regions)];
  if(planningRegions.length>MAX_PIECES||!createPublicCorridorCoverage(planningRegions.map(p=>shape(local(p)))))return fail('budget');
  const land={kind:'fresh-household-land-v1' as const,sourceKey:input.sourceKey,burgId:input.town.burgId,
   wardIndex:district.wardIndex,policy:{unassignedWardLand:policy.unassignedWardLand,publicStreetIds:[...policy.publicStreetIds]},origin,boundary:copy(input.boundary),commons,unassignedSlivers,roads,
   households,protected:protectedPieces,planningRegions};
  return {status:'proposal',land:{...land,signature:residentSourceDigest(land)}};
 }catch{return fail('land')}
}

/** Compile a proposed OUTDOOR access rule. The caller supplies an already
 * established household identity; this is not identity authentication. Building
 * interiors always delegate to existing room/door owners, even for the family.
 * A private parcel does not become public where an old road strip overlaps it. */
export function compileHouseholdApproachLand(land:ProposedHouseholdLand){
 const {signature,...content}=land;
 if(land.kind!=='fresh-household-land-v1'||signature!==residentSourceDigest(content))return null;
 const origin=[...land.origin],burgId=land.burgId;
 const local=(p:readonly Point[])=>p.map(([x,z])=>({x:x-origin[0],z:z-origin[1]}));
 const protectedPieces=land.protected.map(local),privateParcels=land.households.map(h=>({...h,polygon:local(h.parcel)})),
  buildingMass=land.households.flatMap(h=>h.buildingMass.map(local));
 const publicPieces=[...land.commons,...land.roads.flatMap(r=>r.regions)].map(local);
 const publicCoverage=createPublicCorridorCoverage(publicPieces);if(!publicCoverage)return null;
 const householdCoverage=new Map<string,ReturnType<typeof createPublicCorridorCoverage>>();
 return {sourceKey:land.sourceKey,signature,inspect:(hull:readonly Point[],household?:{burgId:number;homeId:string}):{allowed:boolean;reason?:'invalid'|'reserved'|'private-yard'|'interior'|'outside'}=>{
  const body=local(hull);if(!validFootprint(body))return {allowed:false,reason:'invalid'};
  const bounds=footprintBounds(body),touches=(p:ReturnType<typeof local>)=>boundsOverlap(bounds,footprintBounds(p))&&footprintDistance(body,p)<=1e-8;
  if(protectedPieces.some(touches))return {allowed:false,reason:'reserved'};
  if(buildingMass.some(touches))return {allowed:false,reason:'interior'};
  const own=household?.burgId===burgId?privateParcels.find(h=>h.homeId===household.homeId):undefined;
  if(privateParcels.some(h=>h!==own&&touches(h.polygon)))return {allowed:false,reason:'private-yard'};
  let coverage=publicCoverage;
  if(own){
   if(!householdCoverage.has(own.homeId))householdCoverage.set(own.homeId,createPublicCorridorCoverage([...publicPieces,own.polygon]));
   const claimed=householdCoverage.get(own.homeId);if(!claimed)return {allowed:false,reason:'invalid'};coverage=claimed;
  }
  return coverage?.contains(body)?{allowed:true}:{allowed:false,reason:'outside'};
 }};
}
