/** Propose complete household districts on the town's actual ward land.
 * Reuse the row cutter, ensemble composer and furnished-home matcher; explicit
 * household-sized detached parcels provide a bounded alternative to rows.
 * Streets, courts, workplaces and other wards' private yards remain reserved.
 * This prepares a fresh source; it does not modify a town, grant land rights,
 * qualify terrain or replace an established household or accepted position. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 07:28:26
 * Dependents: systems/world3d/freshHouseholdWorld.ts, systems/worldforge/town/householdApproachLand.ts, systems/worldforge/town/preparedHouseholdTown.ts
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TownPlan as ArtifactTown} from '../artifacts';
import type {TownPlan as EngineTown} from './townEngine';
import {typologyForPopulation} from './townEngine';
import {packBlockRows,MIN_HOUSE_CORNER_DEG,signedArea} from './townLots';
import {resolveBuildingEnsembles} from './buildingEnsembles';
import {toArtifactPlan} from './townPlanAdapter';
import {proposeHouseholdSiteAllocation,fitHouseholdBuildingPlot,householdParcelInteriorsOverlap,type HouseholdAllocationSite,type HouseholdSiteAllocationInput,
 type HouseholdSiteAllocation} from './householdBuildingFit';
import {validFootprint,footprintFitsLot,footprintDistance,footprintRouteDistance} from '../props/propFootprint';
import type {SeedPath} from '../seedPath';
import {childSeedPath,fnv1a} from '../seedPath';
import {blueprintSiteOrigin} from '../interior/blueprintTypes';
import {siteOrientationFromQuad,sitePartScenePosition} from '../bridge/sitePartTransform';

type Point=[number,number];
export interface HouseholdStreetFrontage {
 /** Explicit source-owner selection. Geometry alone grants no access rights. */
 publicStreetIds:readonly number[];
 /** Maximum setback beyond the source street's own half-width, in feet. */
 maxSetbackFt:number;
}
/** Explicit detached alternatives preserve each household's original floors.
 * Envelope offers are requests, not capacity claims: every accepted home still
 * runs the canonical furnished generator before the complete ward can return. */
export interface HouseholdParcelLayout {
 recipe:'detached-household-parcels-v1';
 homeEnvelopes:readonly {plotId:number;sizes:readonly {widthFt:number;depthFt:number}[]}[];
 maxPlacementChecks?:number;
 /** Explicit geometry-only reuse and forward filtering. Omission retains
  * the original search and its output. These caches never merge households. */
 searchRecipe?:'geometry-cached-v1';
 /** Hard-bounded job counters, separate from placements and furnished fits. */
 maxCollisionChecks?:number;
 maxCandidateChecks?:number;
}
export interface HouseholdDistrictRequest {
 use:'fresh-source-proposal';sourceKey:string;
 /** Both views must already share the same source and FEET frame. */
 source:EngineTown;town:ArtifactTown;wardIndex:number;seedPath:SeedPath;
 context:HouseholdSiteAllocationInput['context'];
 /** Deterministic alternative cuts, not a required frontage for every home. */
 lotWidthsFt?:readonly number[];
 /** Explicit alternative rear lines for new districts. A fixed deep first
  * row can leave only unusable slivers for the remaining families. Omission
  * retains the original 80-foot cut; alternatives never expand ward land. */
 lotDepthsFt?:readonly number[];
 maxFitChecks?:number;
 /** Omission uses ordinary rows. This fresh-only alternative reserves real
  * side/rear yards and may preserve mixed original heights as detached homes. */
 parcelLayout?:HouseholdParcelLayout;
 /** Omission retains the earlier capacity study. Street-facing consumers must
  * supply actual selected streets rather than treating every ward edge as one. */
 frontage?:HouseholdStreetFrontage;
 /** Reserve a five-foot-grid entrance yard inside each proposed parcel. */
 frontSetbackFt?:number;
 /** Unassigned alternatives remain reserved unless the fresh land planner
  * explicitly withdraws them. Withdrawal grants no public or private access;
  * the approach/land owner must still admit the final circulation domain. */
 unusedCandidates?:'reserve'|'withdraw';
 /** Fresh planning can preserve the existing orchard, garden, service-yard,
  * paddock and ruin program. Omission retains earlier capacity receipts;
  * this policy neither clears land nor authorizes changing established towns. */
 landUsePolicy?:'preserve-open-land-v1';
}
export interface HouseholdParcelSearchEvidence {
 searchRecipe?:'geometry-cached-v1';
 /** Actual uncached rectangle comparisons, not CPU time or game FPS. */
 collisionChecks?:number;
 /** Candidate availability scans, including cache hits and identical geometry. */
 candidateChecks?:number;
 uniqueRectangles?:number;
}
export type HouseholdDistrictProposal=
 |({status:'proposal';sourceKey:string;wardIndex:number;checks:number;
   input:HouseholdSiteAllocationInput;allocation:Extract<HouseholdSiteAllocation,{status:'proposal'}>;
   frontageStreetIds?:number[];withdrawnSiteIds?:string[]}&HouseholdParcelSearchEvidence&(
   {lotWidthFt:number;lotDepthFt?:number;parcelLayoutRecipe?:never;placementChecks?:never}
   |{lotWidthFt?:never;lotDepthFt?:never;parcelLayoutRecipe:'detached-household-parcels-v1';placementChecks:number}))
 |({status:'refused';sourceKey:string;wardIndex:number;checks:number;unplacedPlotIds:number[];
   unplacedHomeIds:string[];placementChecks?:number;
   reason:'source'|'retained-source'|'unsupported-district'|'land'|'frontage'|'budget'|'no-complete-fit'}&HouseholdParcelSearchEvidence);
const shape=(p:readonly Point[])=>p.map(([x,z])=>({x,z}));

/** Street-facing preparation is explicit. The earlier capacity-only entry point
 * remains useful for private-approach strategies, but cannot certify access. */
export function proposeStreetFacingHouseholdDistrict(request:HouseholdDistrictRequest&{frontage:HouseholdStreetFrontage}):HouseholdDistrictProposal {
 return proposeHouseholdDistrict({...request,frontage:request.frontage??{publicStreetIds:[],maxSetbackFt:0}});
}

/** A whole ward succeeds or refuses. Trying another cut never removes people,
 * invents floors, erases another family's yard or publishes a partial match.
 * The first complete offered cut wins; this is not a global land optimum. */
export function proposeHouseholdDistrict(request:HouseholdDistrictRequest):HouseholdDistrictProposal {
 const {source,town,wardIndex,sourceKey}=request;let checks=0,placementChecks=0,collisionChecks=0,candidateChecks=0,uniqueRectangles=0;
 const ward=source.wards[wardIndex],ids:number[]=[];
 const searchEvidence=():HouseholdParcelSearchEvidence=>request.parcelLayout?.searchRecipe==='geometry-cached-v1'
  ?{searchRecipe:'geometry-cached-v1',collisionChecks,candidateChecks,uniqueRectangles}:{};

 const refuse=(reason:Extract<HouseholdDistrictProposal,{status:'refused'}>['reason']):HouseholdDistrictProposal=>
  ({status:'refused',sourceKey,wardIndex,checks,...(request.parcelLayout?{placementChecks}:{}),...searchEvidence(),unplacedPlotIds:[...ids],
   unplacedHomeIds:ward?.plots.filter(p=>p.residential&&typeof p.homeId==='string').map(p=>p.homeId!)??[],reason});
 if(request.use!=='fresh-source-proposal'||typeof sourceKey!=='string'||!sourceKey.trim()
  ||!Number.isSafeInteger(wardIndex)||wardIndex<0||!ward||typeof request.seedPath!=='string'||!request.seedPath)
  return refuse('source');
 // Resolve every founding family before choosing any cut. The artifact adapter
 // may filter a tiny building, but it cannot silently erase that family's demand.
 const people=ward.plots.filter(p=>p.residential),homeIds=people.map(p=>p.homeId);
 const homes=homeIds.map(id=>town.plots.filter(p=>p.pop?.residential&&p.pop.homeId===id));
 for(const matches of homes)if(matches.length===1)ids.push(matches[0].id);
 if(request.context.retainedSource)return refuse('retained-source');
 // Reuse the actual adapter for source/frame correspondence. A boundary-point
 // containment test can reject the adapter's harmless floating-point dust;
 // matching names alone can accept an entirely different placement.
 const adapted=toArtifactPlan(source,town.burgId),expected=adapted.plan;
 const popFields=['buildingType','residential','occupants','homeId','district','workplaceId','workRole','proprietorHomeId'] as const;
 if(!people.length||people.length>32||new Set(homeIds).size!==homeIds.length
  ||homeIds.some(id=>typeof id!=='string'||!id.trim())||homes.some(h=>h.length!==1)
  ||new Set(ids).size!==ids.length||people.some((p,i)=>source.plots.filter(s=>s.homeId===p.homeId&&s.residential).length!==1
   ||popFields.some(key=>p[key]!==homes[i][0].pop?.[key])
   ||!expected.plots.some(e=>e.id===homes[i][0].id&&e.pop?.homeId===p.homeId
    &&e.storeys===homes[i][0].storeys&&e.role===homes[i][0].role&&e.footprint.length===homes[i][0].footprint.length
    &&e.footprint.every((v,j)=>Math.hypot(v[0]-homes[i][0].footprint[j][0],v[1]-homes[i][0].footprint[j][1])<=1e-6)))
  ||!Number.isFinite(source.demographics?.population)||source.demographics!.population<1)return refuse('source');
 if(request.frontage&&!Array.isArray(request.frontage.publicStreetIds))return refuse('frontage');
 const streetIds=[...(request.frontage?.publicStreetIds??[])].sort((a,b)=>a-b);
 let frontageRoads:ArtifactTown['streets']=[];
 if(request.frontage){
  if(!streetIds.length||streetIds.length>64||new Set(streetIds).size!==streetIds.length
   ||streetIds.some(id=>!Number.isSafeInteger(id)||id<0)||!Number.isFinite(request.frontage.maxSetbackFt)
   ||request.frontage.maxSetbackFt<0||request.frontage.maxSetbackFt>100)return refuse('frontage');
  for(const id of streetIds){
   const matches=town.streets.filter(s=>s.id===id),original=expected.streets.find(s=>s.id===id);
   if(matches.length!==1||!original)return refuse('frontage');
   const road=matches[0];
   if(!Number.isFinite(road.widthFt)||road.widthFt<=0||Math.abs(road.widthFt-original.widthFt)>1e-6
    ||road.centerline.length!==original.centerline.length||road.centerline.some((p,i)=>p.length!==2||!p.every(Number.isFinite)
     ||Math.hypot(p[0]-original.centerline[i][0],p[1]-original.centerline[i][1])>1e-6))return refuse('frontage');
   frontageRoads.push(road);
  }
 }
 // Project real street pieces onto the frontage. Merge their complete intervals;
 // endpoint or midpoint samples could miss a private gap between two pieces.
 // Streets must be outside the facade, parallel within15 degrees and within
 // the caller's explicit setback. No new street or private passage is invented.
 const intervals=(a:Point,b:Point,out:Point):Array<[number,number]>=>{
  const length=Math.hypot(b[0]-a[0],b[1]-a[1]),n=Math.hypot(...out),ranges:Array<[number,number]>=[];
  if(length<1e-8||n<1e-8)return ranges;
  const ux=(b[0]-a[0])/length,uz=(b[1]-a[1])/length,nx=out[0]/n,nz=out[1]/n;
  for(const road of frontageRoads)for(let i=1;i<road.centerline.length;i++){
   const p=road.centerline[i-1],q=road.centerline[i],dx=q[0]-p[0],dz=q[1]-p[1],s=Math.hypot(dx,dz);
   if(s<1e-8||Math.abs((dx*ux+dz*uz)/s)<Math.cos(Math.PI/12))continue;
   const d0=(p[0]-a[0])*nx+(p[1]-a[1])*nz,d1=(q[0]-a[0])*nx+(q[1]-a[1])*nz,
    limit=road.widthFt/2+request.frontage!.maxSetbackFt;
   let lo=0,hi=1;
   if(Math.abs(d1-d0)<1e-10){if(d0< -1e-6||d0>limit+1e-6)continue;}
   else{const t0=-d0/(d1-d0),t1=(limit-d0)/(d1-d0);lo=Math.max(0,Math.min(t0,t1));hi=Math.min(1,Math.max(t0,t1));if(lo>hi)continue;}
   const s0=(p[0]-a[0])*ux+(p[1]-a[1])*uz,s1=(q[0]-a[0])*ux+(q[1]-a[1])*uz,
    x=s0+(s1-s0)*lo,y=s0+(s1-s0)*hi,start=Math.max(0,Math.min(x,y)),end=Math.min(length,Math.max(x,y));
   if(end>start)ranges.push([start,end]);
  }
  return ranges.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 };
 const facesStreet=(p:Point[])=>{
  if(!request.frontage)return true;
  const [a,b,,d]=p,length=Math.hypot(b[0]-a[0],b[1]-a[1]);let reached=0;
  for(const [start,end]of intervals(a,b,[a[0]-d[0],a[1]-d[1]])){
   if(start>reached+1e-6)break;reached=Math.max(reached,end);
  }
  return reached>=length-1e-6;
 };
 const fittedDoorFacesStreet=(fit:Extract<HouseholdSiteAllocation,{status:'proposal'}>['assignments'][number]['fit'])=>{
  if(!request.frontage)return true;
  const plan=fit.plan,front=plan.frontage;if(!front||front.side!=='minY')return false;
  const origin=blueprintSiteOrigin(plan),quad=fit.input.footprint,corners=quad.map(([x,z])=>({x:x*.3048,z:z*.3048}));
  const frame={...siteOrientationFromQuad(corners),groupX:(corners[0].x+corners[2].x)/2,groupZ:(corners[0].z+corners[2].z)/2,surfaceY:0};
  const at=(x:number,z:number)=>{const p=sitePartScenePosition({x:(x-origin.x)*.3048,z:(z-origin.y)*.3048,h:0},frame);return [p.x/.3048,p.z/.3048] as Point;};
  const door=at(front.entryX,front.entryY),out=at(front.entryX,front.entryY-1),nx=out[0]-door[0],nz=out[1]-door[1];
  return frontageRoads.some(road=>road.centerline.slice(1).some((q,i)=>{
   const p=road.centerline[i],dx=q[0]-p[0],dz=q[1]-p[1],length=dx*dx+dz*dz;
   const t=length?Math.max(0,Math.min(1,((door[0]-p[0])*dx+(door[1]-p[1])*dz)/length)):0,
    x=p[0]+dx*t-door[0],z=p[1]+dz*t-door[1];
   return x*nx+z*nz>=-1e-6&&Math.hypot(x,z)<=road.widthFt/2+request.frontage!.maxSetbackFt+1e-6;
  }));
 };
 if(request.parcelLayout!==undefined&&(!request.parcelLayout||typeof request.parcelLayout!=='object'))return refuse('budget');
 const floors=[...new Set(homes.map(h=>h[0].storeys))];
 // Ordinary rows keep one height target. Explicit detached parcels can retain
 // mixed original heights with side yards; neither path invents a floor.
 if(ward.civic||(!request.parcelLayout&&floors.length!==1)||floors.some(f=>!Number.isInteger(f)||f<1||f>3))
  return refuse('unsupported-district');
 const widths=[...(request.lotWidthsFt??[35,50,65])].sort((a,b)=>a-b),budget=request.maxFitChecks??256;
 if(request.lotDepthsFt!==undefined&&!Array.isArray(request.lotDepthsFt))return refuse('budget');
 const depths=[...(request.lotDepthsFt??[80])].sort((a,b)=>a-b);
 if(request.frontSetbackFt!==undefined&&(!Number.isSafeInteger(request.frontSetbackFt)
   ||request.frontSetbackFt<0||request.frontSetbackFt%5!==0)
  ||request.unusedCandidates!==undefined&&!['reserve','withdraw'].includes(request.unusedCandidates))return refuse('land');
 if(!widths.length||widths.length>6||new Set(widths).size!==widths.length
  ||widths.some(w=>!Number.isSafeInteger(w)||w<25||w>120)
  ||!depths.length||depths.length>6||new Set(depths).size!==depths.length
  ||depths.some(d=>!Number.isSafeInteger(d)||d<25||d>120)
  ||!Number.isSafeInteger(budget)||budget<1||budget>512)return refuse('budget');
 if(ward.polygon.length>512||ward.block.length>512||!validFootprint(shape(ward.polygon))||!validFootprint(shape(ward.block)))return refuse('land');
 // A curved source strip can extend beyond its enclosing ward at a bend.
 // Every resulting parcel still needs complete containment below; requiring
 // the unused entire strip to fit would reject valid real source districts.
 const xs=ward.block.map(p=>p[0]),zs=ward.block.map(p=>p[1]);
 if(Math.max(...xs)-Math.min(...xs)>2000||Math.max(...zs)-Math.min(...zs)>2000)return refuse('budget');
 if(request.landUsePolicy!==undefined&&request.landUsePolicy!=='preserve-open-land-v1')return refuse('land');
 // Open land is already used by the town: it is not vacant housing capacity.
 // Read the same adapter that supplies town planting, including its generated
 // garths. Whole parcels stay reserved; exact tree crowns/roots still need
 // their physical owner, and a different fresh land program needs its own policy.
 const openGround=request.landUsePolicy==='preserve-open-land-v1'?adapted.openLand.map(p=>p.polygon):[];
 if(openGround.length>4096||openGround.some(p=>p.length>512)
  ||openGround.reduce((n,p)=>n+p.length,0)>65536)return refuse('budget');
 const protectedGround=[...source.wards.filter((_,i)=>i!==wardIndex).map(w=>w.block),...openGround];
 const reserved=[...protectedGround,...town.plots.filter(p=>!ids.includes(p.id)).map(p=>p.footprint),
  ...(town.civicGrounds??[]).map(g=>g.grounds)].map(shape);
 if(reserved.some(p=>!validFootprint(p))||town.streets.some(s=>!Number.isFinite(s.widthFt)||s.widthFt<=0
  ||s.centerline.length<2||s.centerline.some(p=>p.length!==2||!p.every(Number.isFinite)))
  ||town.courtyards?.some(c=>c.center.length!==2||!c.center.every(Number.isFinite)||!Number.isFinite(c.radiusFt)||c.radiusFt<=0))return refuse('land');
 const allowed=(p:Point[])=>{
  const hull=shape(p);
  return p.length===4&&validFootprint(hull)&&footprintFitsLot(hull,shape(ward.polygon),.001)&&facesStreet(p)
   &&reserved.every(r=>footprintDistance(hull,r)>1e-6)
   &&town.streets.every(s=>s.centerline.slice(1).every((b,j)=>footprintRouteDistance(hull,
    {x:s.centerline[j][0],z:s.centerline[j][1]},{x:b[0],z:b[1]})>=s.widthFt/2-1e-6))
   &&(town.courtyards??[]).every(c=>footprintRouteDistance(hull,{x:c.center[0],z:c.center[1]},
    {x:c.center[0],z:c.center[1]})>=c.radiusFt-1e-6);
 };

 /** Detached household parcels are explicit alternatives to uniform rows.
  * Each home supplies bounded envelope offers; the canonical furnished fitter
  * qualifies them, and both geometry and complete matching have hard budgets.
  * Five-foot side/rear yards separate different source heights without invented
  * party walls. Candidate drawings grant no land or public-access permission. */
 if(request.parcelLayout){
  const policy=request.parcelLayout,offers=policy.homeEnvelopes,limit=policy.maxPlacementChecks??50000;
  const collisionLimit=policy.maxCollisionChecks??1000000,candidateLimit=policy.maxCandidateChecks??5000000;
  const cached=policy.searchRecipe==='geometry-cached-v1';
  if(policy.searchRecipe!==undefined&&!cached
   ||!cached&&(policy.maxCollisionChecks!==undefined||policy.maxCandidateChecks!==undefined)
   ||cached&&(!Number.isSafeInteger(collisionLimit)||collisionLimit<1||collisionLimit>1000000
    ||!Number.isSafeInteger(candidateLimit)||candidateLimit<1||candidateLimit>5000000))return refuse('budget');

  if(policy.recipe!=='detached-household-parcels-v1'||!Array.isArray(offers)||offers.length!==ids.length
   ||offers.some(o=>!o||typeof o!=='object')
   ||new Set(offers.map(o=>o.plotId)).size!==ids.length||offers.some(o=>!ids.includes(o.plotId)
    ||!Array.isArray(o.sizes)||!o.sizes.length||o.sizes.length>16
    ||o.sizes.some((s:{widthFt:number;depthFt:number})=>!s||![s.widthFt,s.depthFt].every(n=>Number.isSafeInteger(n)&&n>=10&&n<=120&&n%5===0))
    ||new Set(o.sizes.map((s:{widthFt:number;depthFt:number})=>s.widthFt+':'+s.depthFt)).size!==o.sizes.length)
   ||!Number.isSafeInteger(limit)||limit<1||limit>100000)return refuse('budget');
  const front=request.frontSetbackFt??5,side=5,rear=5;
  const blockKey=sourceKey+'/'+wardIndex+'/detached-household-parcels-v1';
  const ensemble=(storeys:number):HouseholdAllocationSite['ensemble']=>({
   kind:'detached',blockKey,partyWallLeft:false,partyWallRight:false,
   eaveStoreys:storeys as 1|2|3,heightRecipe:'household-site-v1',lotProfile:'full-envelope',
   ensembleSignature:fnv1a(blockKey+'/height:household-site-v1').toString(36)});
  const origin=ward.block[0],local=ward.block.map(([x,z])=>[x-origin[0],z-origin[1]] as Point);
  const sign=signedArea(local)>=0?1:-1;
  const edges=ward.block.map((a,i)=>{
   const b=ward.block[(i+1)%ward.block.length],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
   return {a,i,length,ux:(b[0]-a[0])/length,uz:(b[1]-a[1])/length,
    nx:-(b[1]-a[1])/length*sign,nz:(b[0]-a[0])/length*sign};
  }).filter(e=>e.length>=20).sort((a,b)=>b.length-a.length||a.i-b.i);
  type Candidate={site:HouseholdAllocationSite};
  const banks:Array<{plotId:number;candidates:Candidate[]}>=[];let geometryChecks=0,totalCandidates=0;
  for(const offer of [...offers].sort((a,b)=>a.plotId-b.plotId)){
   const home=homes.flat().find(p=>p.id===offer.plotId)!;
   const candidates:Candidate[]=[],seen=new Set<string>();
   const sizes=[...offer.sizes].sort((a,b)=>a.widthFt*a.depthFt-b.widthFt*b.depthFt
    ||a.widthFt-b.widthFt||a.depthFt-b.depthFt);
   for(const size of sizes){
    if(checks>=budget)return refuse('budget');checks++;
    const w=size.widthFt,d=size.depthFt;
    const replacement={...home,footprint:[[0,0],[w,0],[w,d],[0,d]] as Point[],ensemble:ensemble(home.storeys)};
    const measured=fitHouseholdBuildingPlot({...town,plots:town.plots.map(p=>p.id===home.id?replacement:p)},
     home.id,request.seedPath,request.context);
    if(measured.status!=='fitted')continue;
    for(const edge of edges)for(let start=0;start<edge.length-5;start+=5){
     if(++geometryChecks>65536)return refuse('budget');
     const at=(x:number,z:number):Point=>[edge.a[0]+edge.ux*(start+x)+edge.nx*z,
      edge.a[1]+edge.uz*(start+x)+edge.nz*z];
     const width=w+2*side,depth=d+front+rear;
     const footprint=[at(0,0),at(width,0),at(width,depth),at(0,depth)];
     const key=footprint.flat().map(n=>n.toFixed(4)).join(',');
     if(seen.has(key)||!allowed(footprint))continue;seen.add(key);
     if(++totalCandidates>8192)return refuse('budget');
     candidates.push({site:{id:'ward:'+wardIndex+':home:'+home.id+':candidate:'+candidates.length,
      footprint,storeys:home.storeys as 1|2|3,ensemble:ensemble(home.storeys),
      envelopeSizes:[{...size}],frontSetbackFt:front,sideSetbackFt:side}});
    }
   }
   if(!candidates.length)return refuse('no-complete-fit');
   banks.push({plotId:home.id,candidates});
  }
  banks.sort((a,b)=>a.candidates.length-b.candidates.length||a.plotId-b.plotId);
  const chosen:Candidate[]=[];
  let winner:Extract<HouseholdDistrictProposal,{status:'proposal'}>|undefined;
  let terminal:'budget'|'land'|undefined;
  const complete=():boolean=>{
    if(checks>=budget){terminal='budget';return false;}
    const input:HouseholdSiteAllocationInput={use:request.use,sourceKey,town,plotIds:ids,
     sites:chosen.map(c=>c.site),boundary:ward.polygon,reserved:protectedGround,
     seedPath:request.seedPath,context:request.context,maxFitChecks:budget-checks};
    const allocation=proposeHouseholdSiteAllocation(input);checks+=allocation.checks;
    if(allocation.status==='proposal'){
     if(!allocation.assignments.every(a=>fittedDoorFacesStreet(a.fit)))return false;
     winner={status:'proposal',sourceKey,wardIndex,checks,input,allocation,
      parcelLayoutRecipe:policy.recipe,placementChecks,...searchEvidence(),
      ...(request.frontage?{frontageStreetIds:streetIds}:{})};
     return true;
    }
    if(allocation.reason==='search-budget')terminal='budget';
    if(allocation.reason==='invalid-input')terminal='land';
    return false;
  };

  if(policy.searchRecipe==='geometry-cached-v1'){
   // Only collision geometry is shared. Every bank still belongs to its real
   // household, and complete occupied matching independently checks all fits.
   // These maps are job-local; no prior source, rights or household can leak in.
   const geometryIds=new Map<string,number>(),candidateIds=new Map<Candidate,number>();
   for(const bank of banks)for(const c of bank.candidates){
    const key=JSON.stringify(c.site.footprint);let id=geometryIds.get(key);
    if(id===undefined){id=geometryIds.size;geometryIds.set(key,id);}candidateIds.set(c,id);
   }
   uniqueRectangles=geometryIds.size;
   const collisions=new Map<number,boolean>();
   const overlap=(a:Candidate,b:Candidate):boolean|undefined=>{
    const x=candidateIds.get(a)!,y=candidateIds.get(b)!;if(x===y)return true;
    // All IDs exist before search, so this stride remains fixed for the job.
    const key=Math.min(x,y)*uniqueRectangles+Math.max(x,y),cached=collisions.get(key);
    if(cached!==undefined)return cached;
    if(collisionChecks>=collisionLimit){terminal='budget';return;}
    collisionChecks++;
    const value=householdParcelInteriorsOverlap(a.site.footprint,b.site.footprint);
    collisions.set(key,value);return value;
   };
   const place=(remaining:typeof banks):boolean=>{
    if(!remaining.length)return complete();
    const order=[...remaining].sort((a,b)=>a.candidates.length-b.candidates.length||a.plotId-b.plotId);
    const bank=order[0],rest=order.slice(1);
    for(const candidate of bank.candidates){
     if(placementChecks>=limit){terminal='budget';return false;}placementChecks++;
     const filtered:typeof banks=[];let deadEnd=false;
     for(const other of rest){
      const options:Candidate[]=[];
      for(const c of other.candidates){
       if(candidateChecks>=candidateLimit){terminal='budget';return false;}candidateChecks++;
       const hit=overlap(candidate,c);if(hit===undefined)return false;if(!hit)options.push(c);
      }
      if(!options.length){deadEnd=true;break;}
      filtered.push({plotId:other.plotId,candidates:options});
     }
     if(deadEnd)continue;
     chosen.push(candidate);if(place(filtered))return true;chosen.pop();if(terminal)return false;
    }
    return false;
   };
   place(banks);return winner??refuse(terminal??'no-complete-fit');
  }

  const place=(index:number):boolean=>{
   if(index===banks.length)return complete();
   for(const candidate of banks[index].candidates){
    if(placementChecks>=limit){terminal='budget';return false;}placementChecks++;
    if(chosen.some(p=>householdParcelInteriorsOverlap(candidate.site.footprint,p.site.footprint)))continue;
    chosen.push(candidate);if(place(index+1))return true;chosen.pop();
    if(terminal)return false;
   }
   return false;
  };
  place(0);return winner??refuse(terminal??'no-complete-fit');
 }

 for(const width of widths)for(const depth of depths){
  const lotSeed=childSeedPath(request.seedPath,'household-district:'+wardIndex),lots=packBlockRows(ward.block,lotSeed,
   {lotWidth:width,minLotWidth:25,maxLotWidth:Math.max(80,width),maxDepth:depth,snap:5,alleyChance:.1,alleyWidth:5,
    minHouseWidth:12,minCornerDeg:MIN_HOUSE_CORNER_DEG,
    ...(request.frontage?{edgeAllowed:(a:Point,b:Point)=>{
     const sign=signedArea(ward.block)>=0?1:-1;
     return intervals(a,b,[(b[1]-a[1])*sign,-(b[0]-a[0])*sign]).some(([start,end])=>end-start>=12);
    }}:{})});
  if(lots.length>64)return refuse('budget');
  // Keep the first genuinely disjoint rectangle using the allocator's same
  // linear contact tolerance. Polygon intersection area at large world
  // coordinates can invent overlap dust and discard merely touching lots.
  // This changes only fresh candidates; final land/access checks still apply.
  const disjoint:typeof lots=[];
  for(const lot of lots)if(allowed(lot.polygon)&&disjoint.every(p=>
   !householdParcelInteriorsOverlap(lot.polygon,p.polygon)))disjoint.push(lot);
  const ensembles=resolveBuildingEnsembles([{...ward,plots:disjoint}],source.civic,
   typologyForPopulation(source.demographics!.population),lotSeed,1);
  const sites:HouseholdAllocationSite[]=disjoint.flatMap(lot=>{
   const i=lots.indexOf(lot);
   const e=ensembles.get(lot);if(!e)return [];
   const [a,b,,d]=lot.polygon,w=Math.hypot(b[0]-a[0],b[1]-a[1]),depth=Math.hypot(d[0]-a[0],d[1]-a[1]);
   const setback=request.frontSetbackFt??0;
   // Include the actual snapped cap as well as smaller choices. Complete
   // furnishings choose each family's mass; a yard is not another building.
   const offers=[[25,30],[30,25],[30,30],[30,40],[30,50],[30,60],
    [40,30],[40,40],[40,50],[40,60],[50,40],[50,50],[50,60],[50,70],
    [Math.floor((w+1e-6)/5)*5,Math.floor((depth-setback+1e-6)/5)*5]];
   const sizes=offers.filter(([x,z],j)=>x>=10&&z>=10&&x<=w+1e-6&&z+setback<=depth+1e-6
    &&offers.findIndex(p=>p[0]===x&&p[1]===z)===j).map(([widthFt,depthFt])=>({widthFt,depthFt}));
   // An impossible yard cannot silently fall back to filling the whole parcel.
   if(setback>0&&!sizes.length)return [];
   return [{id:'ward:'+wardIndex+':lot:'+i,footprint:lot.polygon,storeys:floors[0] as 1|2|3,
    ensemble:{...e,blockKey:sourceKey+'/'+wardIndex+'/'+e.blockKey,
     ensembleSignature:fnv1a(sourceKey+'/'+wardIndex+'/'+e.ensembleSignature
      +(e.kind==='detached'?'/height:household-site-v1':'')).toString(36),
     eaveStoreys:floors[0] as 1|2|3,
     ...(e.kind==='detached'?{heightRecipe:'household-site-v1' as const}:{}),
     lotProfile:e.lotProfile??'full-envelope'},
    ...(sizes.length?{envelopeSizes:sizes}: {}),
    ...(request.frontSetbackFt!==undefined?{frontSetbackFt:setback}: {})}];
  });
  if(sites.length<ids.length)continue;
  if(checks>=budget)return refuse('budget');
  const input:HouseholdSiteAllocationInput={use:request.use,sourceKey,town,plotIds:ids,sites,boundary:ward.polygon,
   reserved:protectedGround,seedPath:request.seedPath,context:request.context,maxFitChecks:budget-checks};
  const allocation=proposeHouseholdSiteAllocation(input);checks+=allocation.checks;
  if(allocation.status==='proposal'){
   if(!allocation.assignments.every(a=>fittedDoorFacesStreet(a.fit)))continue;
   const occupied=new Set(allocation.assignments.map(a=>a.siteId));
   const withdraw=request.unusedCandidates==='withdraw';
   // Finalize only this fresh alternative bank. Occupied parcels, source
   // reservations and existing buildings are untouched. The caller must still
   // decide lawful land use; withdrawn candidates are not automatically roads.
   const withdrawnSiteIds=withdraw?sites.filter(s=>!occupied.has(s.id)).map(s=>s.id):[];
   return {status:'proposal',sourceKey,wardIndex,checks,lotWidthFt:width,
    ...(request.lotDepthsFt?{lotDepthFt:depth}:{}),
    input:withdraw?{...input,sites:sites.filter(s=>occupied.has(s.id))}:input,
    allocation:withdraw?{...allocation,unusedSiteIds:[]}:allocation,
    ...(withdraw?{withdrawnSiteIds}: {}),
    ...(request.frontage?{frontageStreetIds:streetIds}: {})};
  }
  if(allocation.reason==='search-budget')return refuse('budget');
  if(allocation.reason==='invalid-input')return refuse('land');
 }
 return refuse('no-complete-fit');
}
