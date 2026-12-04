/**
 * Check a proposed town site against its actual named household before a fresh
 * allocator accepts it. Reuse the canonical input bridge and full furnished
 * generator, including the lot profile, permitted stories and basement draw.
 * This planning-only module keeps generation out of ordinary input-only callers.
 * It never allocates land, changes a household or adopts an established source.
 * Complete site matching below consumes already proposed parcels, using these
 * same fits while protecting existing streets, shared land and other buildings.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 11:04:47
 * Dependents: systems/worldforge/town/householdDistrictSites.ts, systems/worldforge/town/householdSiteApproaches.ts, systems/worldforge/town/preparedHouseholdTown.ts
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TownPlan} from '../artifacts';
import type {SeedPath} from '../seedPath';
import type {BlueprintPlan,BuildingEnsemble,BuildingLotProfile} from '../interior/blueprintTypes';
import {buildingPlanSignature} from '../interior/buildingSource';
import {HouseholdDemandRefusal} from '../interior/generateBuilding';
import {blueprintForPlot,type InteriorPlotInput} from '../interior/generateInterior';
import {buildingPlotInput,type BuildingPlotInputContext} from './buildingPlotInput';
import {validFootprint,footprintFitsLot,footprintDistance,footprintRouteDistance} from '../props/propFootprint';

export type HouseholdBuildingFit =
  | {status:'fitted';input:InteriorPlotInput;plan:BlueprintPlan;planSignature:string}
  | {status:'refused';input:InteriorPlotInput;reason:HouseholdDemandRefusal['reason'];message:string}
  | {status:'retained-source'|'not-residential'|'unsupported-site';input:InteriorPlotInput};

/** This recipe models rectangular allocated sites. A skewed quad's edge lengths
 * alone cannot prove containment, so do not qualify it as a rectangle. Rotation
 * and translation are allowed; no site is silently squared or enlarged here. */
function rectangularSite(points:InteriorPlotInput['footprint']):boolean {
  if(points.length!==4||points.some(p=>p.length!==2||!p.every(Number.isFinite)))return false;
  const [a,b,c,d]=points,u=[b[0]-a[0],b[1]-a[1]],v=[d[0]-a[0],d[1]-a[1]];
  const w=Math.hypot(...u),h=Math.hypot(...v),eps=1e-6;
  return Number.isFinite(w)&&Number.isFinite(h)&&w>=10&&h>=10
    &&Math.abs(u[0]/w*(v[0]/h)+u[1]/w*(v[1]/h))<=eps
    &&Math.hypot(c[0]-a[0]-u[0]-v[0],c[1]-a[1]-u[1]-v[1])<=eps*Math.max(w,h);
}

/** Each result describes this exact household/site/stories/profile combination.
 * A refusal is a bounded-search result, not permission to remove a family or
 * force a smaller body. Other generator failures deliberately propagate. */
export function fitHouseholdBuildingPlot(plan:TownPlan,plotId:number,seedPath:SeedPath,
  context:BuildingPlotInputContext):HouseholdBuildingFit {
  const plots=plan.plots.filter(p=>p.id===plotId);
  if(plots.length!==1)throw new Error('Household fitting requires one canonical plot for the requested id.');
  const input=buildingPlotInput(plan,plots[0],seedPath,context);
  // Reading an established source stays with its retained reader/admission
  // owner; never report that an old home fitted a newly generated recipe.
  if(context.retainedSource)return {status:'retained-source',input};
  if(!plots[0].pop?.residential||!input.household||input.household.residential===false)
    return {status:'not-residential',input};
  if(!rectangularSite(input.footprint))return {status:'unsupported-site',input};
  // The explicit fresh request owns the construction version. A refused v2
  // fit must ask for another site, never silently retry v1 or remove residents.
  const proposed:InteriorPlotInput={...input,householdLayoutRecipe:input.householdLayoutRecipe==='household-demand-v2'?'household-demand-v2':'household-demand-v1'};
  try {
    const building=blueprintForPlot(proposed,seedPath);
    return {status:'fitted',input:proposed,plan:building,planSignature:buildingPlanSignature(building)};
  } catch(error) {
    if(!(error instanceof HouseholdDemandRefusal))throw error;
    return {status:'refused',input:proposed,reason:error.reason,message:error.message};
  }
}

export interface HouseholdAllocationSite {
  id:string;
  /** Already proposed by the land/packing owner, in the town's feet frame. */
  footprint:TownPlan['plots'][number]['footprint'];
  storeys:1|2|3;
  /** A site must name its shape; fitting cannot erase a court by omission.
   * Shared-side flags are finalized against the occupied subset before return. */
  ensemble:BuildingEnsemble&{lotProfile:BuildingLotProfile};
  /** Explicit fresh-source building sizes within this reserved parcel. The
   * complete furnished fit chooses the least aboveground area among these
   * choices, not an invented affordability rule or a global minimum home.
   * Sizes use the five-foot blueprint grid and retain the parcel's frontage.
   * Omission preserves the original whole-parcel fitting path. */
  envelopeSizes?:readonly {widthFt:number;depthFt:number}[];
  /** Explicit fresh entrance yard, measured inward from the parcel frontage.
   * Requires envelope choices so the house and yard fit the same reserved land.
   * Omission preserves front-left anchoring; this never moves a retained home. */
  frontSetbackFt?:number;
  /** Explicit equal side yards inside a fresh parcel. No width or land is
   * added; omission retains the original frontage anchoring. */
  sideSetbackFt?:number;
}
export interface HouseholdSiteAllocationInput {
  use:'fresh-source-proposal';
  sourceKey:string;
  town:TownPlan;
  plotIds:readonly number[];
  sites:readonly HouseholdAllocationSite[];
  boundary:TownPlan['plots'][number]['footprint'];
  /** Additional reserved land; existing other buildings/streets/courts are
   * protected automatically. Terrain, land rights and approaches still need
   * their source owners before this proposal may become a live settlement. */
  reserved?:readonly TownPlan['plots'][number]['footprint'][];
  seedPath:SeedPath;
  context:BuildingPlotInputContext;
  maxFitChecks?:number;
}
type FittedHousehold=Extract<HouseholdBuildingFit,{status:'fitted'}>;
export type HouseholdSiteAllocation =
  | {status:'proposal';sourceKey:string;checks:number;
     assignments:Array<{plotId:number;homeId:string;siteId:string;fit:FittedHousehold;
       /** Reserved land remains distinct from a smaller chosen building. */
       parcelFootprint?:HouseholdAllocationSite['footprint']}>;unusedSiteIds:string[]}
  | {status:'refused';sourceKey:string;checks:number;unplacedPlotIds:number[];
     reason:'invalid-input'|'retained-source'|'search-budget'|'no-complete-fit'};

const points=(p:TownPlan['plots'][number]['footprint'])=>p.map(([x,z])=>({x,z}));
/** Shared fresh-source rectangle test: touching boundaries are allowed, but
 * two households may never consume the same interior ground. Project locally
 * so world-coordinate cancellation cannot discard a usable neighboring lot.
 * The district candidate filter and final allocator use the same 1e-6-foot
 * contact tolerance. Callers validate four-corner rectangles before this step. */
export function householdParcelInteriorsOverlap(a:HouseholdAllocationSite['footprint'],b:HouseholdAllocationSite['footprint']):boolean {
  const anchor=a[0];
  const local=(p:HouseholdAllocationSite['footprint'])=>p.map(([x,z])=>[x-anchor[0],z-anchor[1]] as [number,number]);
  a=local(a);b=local(b);
  for(const polygon of [a,b])for(let i=0;i<4;i++){
    const p=polygon[i],q=polygon[(i+1)%4],length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    const nx=-(q[1]-p[1])/length,ny=(q[0]-p[0])/length;
    const pa=a.map(v=>v[0]*nx+v[1]*ny),pb=b.map(v=>v[0]*nx+v[1]*ny);
    if(Math.min(Math.max(...pa),Math.max(...pb))-Math.max(Math.min(...pa),Math.min(...pb))<=1e-6)return false;
  }
  return true;
}

/** Follow the composer's frontage convention. A merely proposed empty parcel
 * cannot support shared masonry. This only removes unsupported flags; detailed
 * partial-wall/height rendering still belongs to the occupied ensemble owner. */
function occupiedFrontageNeighbour(site:HouseholdAllocationSite,other:HouseholdAllocationSite,left:boolean):boolean {
  if(site.ensemble.blockKey!==other.ensemble.blockKey||site.storeys!==other.storeys)return false;
  const [a,b]=site.footprint,[c,d]=other.footprint;
  const u=[b[0]-a[0],b[1]-a[1]],v=[d[0]-c[0],d[1]-c[1]],w=Math.hypot(...u),h=Math.hypot(...v);
  if(u[0]/w*(v[0]/h)+u[1]/w*(v[1]/h)<1-1e-8)return false;
  const p=left?a:b,q=left?d:c;return Math.hypot(p[0]-q[0],p[1]-q[1])<=1e-6;
}

/** Frontage-oriented choices, with explicit entrance/side yards when requested,
 * keep rotation and stay within the declared
 * rectangular parcel. Their spare land is still reserved, not silently sold,
 * assigned to another family or assumed to be a lawful public approach. */
function envelopeFootprints(site:HouseholdAllocationSite):HouseholdAllocationSite['footprint'][] {
  if(!site.envelopeSizes)return [site.footprint];
  const setback=site.frontSetbackFt??0,side=site.sideSetbackFt??0;
  const [a,b,,d]=site.footprint,w=Math.hypot(b[0]-a[0],b[1]-a[1]),h=Math.hypot(d[0]-a[0],d[1]-a[1]);
  const at=(x:number,y:number):[number,number]=>[a[0]+(b[0]-a[0])*x/w+(d[0]-a[0])*y/h,
    a[1]+(b[1]-a[1])*x/w+(d[1]-a[1])*y/h];
  return [...site.envelopeSizes].sort((a,b)=>a.widthFt*a.depthFt-b.widthFt*b.depthFt
    ||a.widthFt-b.widthFt||a.depthFt-b.depthFt)
    .filter(s=>s.widthFt+2*side<=w+1e-6&&s.depthFt+setback<=h+1e-6)
    .map(s=>[at(side,setback),at(side+s.widthFt,setback),at(side+s.widthFt,s.depthFt+setback),at(side,s.depthFt+setback)]);
}

/** Match a fixed census to declared sites, using augmenting assignments so an
 * early flexible family cannot consume another family's only workable home.
 * Every accepted edge runs the canonical full furnished fit. No partial layout
 * is returned as a proposal: failed/budgeted searches retain every request.
 * This is feasibility, not an economic priority or a source-admission action. */
export function proposeHouseholdSiteAllocation(input:HouseholdSiteAllocationInput):HouseholdSiteAllocation {
  let checks=0,exhausted=false;
  const refuse=(reason:Extract<HouseholdSiteAllocation,{status:'refused'}>['reason']):HouseholdSiteAllocation=>
    ({status:'refused',sourceKey:input.sourceKey,checks,unplacedPlotIds:[...input.plotIds],reason});
  const budget=input.maxFitChecks??128,ids=[...input.plotIds].sort((a,b)=>a-b);
  if(input.use!=='fresh-source-proposal'||typeof input.sourceKey!=='string'||!input.sourceKey.trim()
    ||!ids.length||ids.length>32||new Set(ids).size!==ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<0)
    ||!input.sites.length||input.sites.length>64||!Number.isInteger(budget)||budget<1||budget>512)
    return refuse('invalid-input');
  if(input.context.retainedSource)return refuse('retained-source');
  const households=ids.map(id=>input.town.plots.filter(p=>p.id===id));
  if(households.some(matches=>matches.length!==1||!matches[0].pop?.residential
    ||typeof matches[0].pop.homeId!=='string'||!matches[0].pop.homeId.trim()
    ||!Number.isSafeInteger(matches[0].pop.occupants)||!(matches[0].pop.occupants!>0)))return refuse('invalid-input');
  const homes=households.map(matches=>matches[0]);
  // Aggregate population markers are not permission to generate an unbounded
  // named family here. This job limit retains the whole request for a different
  // strategy; it is not a maximum legal household size in the world.
  if(homes.some(p=>p.pop!.occupants!>64))return refuse('search-budget');
  if(new Set(homes.map(p=>p.pop!.homeId)).size!==homes.length)return refuse('invalid-input');
  const sites=[...input.sites].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0),boundary=points(input.boundary);
  const reserved=[...(input.reserved??[]),...input.town.plots.filter(p=>!ids.includes(p.id)).map(p=>p.footprint),
    ...(input.town.civicGrounds??[]).map(g=>g.grounds)].map(points);
  if(!validFootprint(boundary)||reserved.some(p=>!validFootprint(p))
    ||new Set(sites.map(s=>s.id)).size!==sites.length
    ||sites.some(s=>typeof s.id!=='string'||!s.id.trim()||!rectangularSite(s.footprint)
      ||!Number.isInteger(s.storeys)||s.storeys<1||s.storeys>3||s.ensemble?.eaveStoreys!==s.storeys
      ||!['full-envelope','left-return','right-return','rear-court'].includes(s.ensemble.lotProfile)
      ||s.frontSetbackFt!==undefined&&(!s.envelopeSizes||!Number.isSafeInteger(s.frontSetbackFt)
        ||s.frontSetbackFt<0||s.frontSetbackFt%5!==0)
      ||s.sideSetbackFt!==undefined&&(!s.envelopeSizes||!Number.isSafeInteger(s.sideSetbackFt)
        ||s.sideSetbackFt<0||s.sideSetbackFt%5!==0)
      ||s.envelopeSizes!==undefined&&(!Array.isArray(s.envelopeSizes)||!s.envelopeSizes.length||s.envelopeSizes.length>16
        ||s.envelopeSizes.some(e=>!e||![e.widthFt,e.depthFt].every(n=>Number.isSafeInteger(n)&&n>=10&&n%5===0))
        ||new Set(s.envelopeSizes.map(e=>e.widthFt+':'+e.depthFt)).size!==s.envelopeSizes.length)))
    return refuse('invalid-input');
  if(input.town.streets.some(s=>!Number.isFinite(s.widthFt)||s.widthFt<=0||s.centerline.length<2
    ||s.centerline.some(p=>p.length!==2||!p.every(Number.isFinite)))
    ||input.town.courtyards?.some(c=>c.center.length!==2||!c.center.every(Number.isFinite)||!Number.isFinite(c.radiusFt)||c.radiusFt<=0))
    return refuse('invalid-input');
  for(let i=0;i<sites.length;i++){
    const hull=points(sites[i].footprint);
    if(!footprintFitsLot(hull,boundary,.001)||reserved.some(r=>footprintDistance(hull,r)<=1e-6)
      ||sites.slice(0,i).some(s=>householdParcelInteriorsOverlap(sites[i].footprint,s.footprint))
      ||input.town.streets.some(s=>s.centerline.slice(1).some((b,j)=>
        footprintRouteDistance(hull,{x:s.centerline[j][0],z:s.centerline[j][1]},{x:b[0],z:b[1]})<s.widthFt/2-1e-6))
      ||input.town.courtyards?.some(c=>footprintRouteDistance(hull,{x:c.center[0],z:c.center[1]},
        {x:c.center[0],z:c.center[1]})<c.radiusFt-1e-6))return refuse('invalid-input');
  }
  if(sites.length<homes.length)return refuse('no-complete-fit');
  const cache=new Map<string,FittedHousehold|null>(),owners=new Map<number,number>();
  const fit=(home:number,site:number):FittedHousehold|null=>{
    const key=home+':'+site;if(cache.has(key))return cache.get(key)!;
    // A match cannot invent or remove a floor to rescue an allocation. A new
    // floor policy belongs to the fresh source owner before invoking this step.
    if(homes[home].storeys!==sites[site].storeys){cache.set(key,null);return null;}
    let fitted:FittedHousehold|null=null;
    for(const footprint of envelopeFootprints(sites[site])){
      if(checks>=budget){exhausted=true;cache.set(key,null);return null;}
      checks++;
      const replacement={...homes[home],footprint,storeys:sites[site].storeys,ensemble:{...sites[site].ensemble}};
      const town={...input.town,plots:input.town.plots.map(p=>p===homes[home]?replacement:p)};
      const result=fitHouseholdBuildingPlot(town,replacement.id,input.seedPath,input.context);
      // Compare actual authored mass after full furnishing, so a courtyard is
      // never counted as a filled rectangle. All choices finish before ranking
      // is qualified; an exhausted job cannot publish an earlier lucky fit.
      if(result.status==='fitted'&&(!fitted||result.plan.footprintCells.length<fitted.plan.footprintCells.length))fitted=result;
    }
    cache.set(key,fitted);return fitted;
  };
  const place=(home:number,seen:Set<number>):boolean=>{
    for(let site=0;site<sites.length;site++){
      if(seen.has(site)||!fit(home,site))continue;
      seen.add(site);const prior=owners.get(site);
      if(prior===undefined||place(prior,seen)){owners.set(site,home);return true;}
    }
    return false;
  };
  for(let home=0;home<homes.length;home++)if(!place(home,new Set()))
    return refuse(exhausted?'search-budget':'no-complete-fit');
  const assignments:Extract<HouseholdSiteAllocation,{status:'proposal'}>['assignments']=[];
  for(const [site,home]of owners){
    let fitted=cache.get(home+':'+site);const homeId=homes[home].pop!.homeId;
    if(!fitted||typeof homeId!=='string')throw new Error('Household allocation lost its fitted assignment.');
    const authored=sites[site].ensemble,occupied=[...owners.keys()].filter(i=>i!==site);
    const actual={...sites[site],footprint:fitted.input.footprint};
    const neighbour=(i:number)=>({...sites[i],footprint:cache.get(owners.get(i)+':'+i)!.input.footprint});
    const left=authored.partyWallLeft&&occupied.some(i=>occupiedFrontageNeighbour(actual,neighbour(i),true));
    const right=authored.partyWallRight&&occupied.some(i=>occupiedFrontageNeighbour(actual,neighbour(i),false));
    if(left!==authored.partyWallLeft||right!==authored.partyWallRight){
      if(checks>=budget)return refuse('search-budget');
      checks++;
      const replacement={...homes[home],footprint:fitted.input.footprint,storeys:sites[site].storeys,
        ensemble:{...authored,partyWallLeft:left,partyWallRight:right}};
      const town={...input.town,plots:input.town.plots.map(p=>p===homes[home]?replacement:p)};
      const closed=fitHouseholdBuildingPlot(town,replacement.id,input.seedPath,input.context);
      if(closed.status!=='fitted')return refuse('no-complete-fit');
      fitted=closed;
    }
    assignments.push({plotId:homes[home].id,homeId,siteId:sites[site].id,fit:fitted,
      ...(sites[site].envelopeSizes?{parcelFootprint:sites[site].footprint.map(([x,y])=>[x,y] as [number,number])}:{})});
  }
  assignments.sort((a,b)=>a.plotId-b.plotId);
  return {status:'proposal',sourceKey:input.sourceKey,checks,assignments,
    unusedSiteIds:sites.filter((_,i)=>!owners.has(i)).map(s=>s.id)};
}
