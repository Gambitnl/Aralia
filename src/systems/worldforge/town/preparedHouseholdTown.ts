/** Carry a complete fresh household proposal into ordinary physical builders.
 * This detached preparation is not an observed town, saved migration, land
 * grant or physical admission. The existing source readers keep those roles.
 * Only selected residential footprints/programs change; roads, water, civic
 * structures, other families and the original source remain unchanged. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 10:11:10
 * Dependents: systems/world3d/freshHouseholdWorld.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/townsim/buildingHistoryCompaction.ts, systems/worldforge/townsim/townSim.ts, systems/worldforge/townsim/townSimRegistration.ts, systems/worldforge/townsim/types.ts
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {assertTownSourceContent,type TownSourceContent,type TownSourceIdentity} from './observedTownSource';
import type {HouseholdDistrictRequest,HouseholdDistrictProposal} from './householdDistrictSites';
import {transformTownPlan,canonicalTownSeedPath} from './canonicalTown';
import {toArtifactPlan} from './townPlanAdapter';
import {buildingPlotInput} from './buildingPlotInput';
import {blueprintForPlot} from '../interior/generateInterior';
import {buildingPlanSignature} from '../interior/buildingSource';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';
import {prepareCurrentHouseholdProgram,readCurrentHouseholdProgram,currentHouseholdDemandSignature} from './currentHouseholdProgram';
import type {TownSimState} from '../townsim/types';
import {householdParcelInteriorsOverlap} from './householdBuildingFit';
import {footprintFitsLot} from '../props/propFootprint';

type Proposal=Extract<HouseholdDistrictProposal,{status:'proposal'}>;
type Context=Pick<HouseholdDistrictRequest['context'],'cultureType'|'climate'>;
export interface PreparedHouseholdTown {
 kind:'fresh-household-town-v1';sourceKey:string;baseSignature:string;
 feetPerCanonicalUnit:number;context:Context;content:TownSourceContent;
 plans:Array<{plotId:number;homeId:string;planSignature:string}>;
 /** Explicit complete urban assembly, separate from physical admission. */
 assembly?:{kind:'current-urban-assembly-v1';atDay:number;demandSignature:string;
  districts:Array<{wardIndex:number;sourceKey:string;signature:string}>};
 /** Drift detection for this detached preparation, never an adoption seal. */
 signature:string;
}
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const digest=residentSourceDigest;
const fail=():never=>{throw Error('The fresh household town preparation does not match its source.');};
function detachContent(content:TownSourceContent):TownSourceContent {
 const result=copy(content);result.normalized.plots=result.normalized.wards.flatMap(w=>w.plots);return result;
}
function frameMatches(content:TownSourceContent,scale:number,context:Context):boolean {
 const e=content.site.envelope;
 const feet=transformTownPlan(content.normalized,scale,e.x+e.width/2,e.y+e.height/2);
 const expected=toArtifactPlan(feet,content.burgId,undefined,context.climate).plan,actual=content.adapted.plan;
 return actual.burgId===content.burgId&&expected.plots.length===actual.plots.length
  &&expected.plots.every((p,i)=>{const a=actual.plots[i];return p.id===a.id&&p.role===a.role&&p.storeys===a.storeys
   &&digest(p.pop??null)===digest(a.pop??null)&&p.householdLayoutRecipe===a.householdLayoutRecipe
   &&digest(p.currentHouseholdProgram??null)===digest(a.currentHouseholdProgram??null)
   &&p.footprint.length===a.footprint.length&&p.footprint.every((v,j)=>Math.hypot(v[0]-a.footprint[j][0],v[1]-a.footprint[j][1])<=1e-6);});
}

/** Prepare in the actual Region site's feet frame, not the origin-centered
 * study frame. Re-adaptation checks every plot ID and geometry. Durable style,
 * household wealth and architecture identity remain the original source facts;
 * enlarging a house cannot make its family richer by restamping its position. */
export function prepareHouseholdTown(base:TownSourceContent,district:HouseholdDistrictRequest,
 proposal:Proposal,feetPerCanonicalUnit:number):PreparedHouseholdTown {
 if(!Number.isFinite(feetPerCanonicalUnit)||feetPerCanonicalUnit<=0
  ||district.use!=='fresh-source-proposal'||district.context.retainedSource||district.context.eventLog
  ||proposal.status!=='proposal'||proposal.sourceKey!==district.sourceKey||proposal.wardIndex!==district.wardIndex
  ||base.burgId!==district.town.burgId||base.site.burgId!==base.burgId
  ||!base.normalized.wards[district.wardIndex])return fail();
 const context:Context={cultureType:district.context.cultureType,climate:district.context.climate};
 const e=base.site.envelope,cx=e.x+e.width/2,cz=e.y+e.height/2;
 if(![e.x,e.y,e.width,e.height].every(Number.isFinite)||e.width<=0||e.height<=0
  ||digest(transformTownPlan(base.normalized,feetPerCanonicalUnit,cx,cz))!==digest(district.source)
  ||digest(base.adapted.plan)!==digest(district.town)||digest(proposal.input.town)!==digest(district.town)
  ||!frameMatches(base,feetPerCanonicalUnit,context))return fail();
 const homes=base.normalized.wards[district.wardIndex].plots.filter(p=>p.residential).map(p=>p.homeId);
 const ids=homes.map(home=>base.adapted.plan.plots.filter(p=>p.pop?.residential&&p.pop.homeId===home));
 if(!homes.length||homes.length>32||ids.some(p=>p.length!==1)
  ||proposal.allocation.assignments.length!==homes.length
  ||new Set(proposal.allocation.assignments.map(a=>a.plotId)).size!==homes.length
  ||ids.some(([p])=>!proposal.allocation.assignments.some(a=>a.plotId===p.id&&a.homeId===p.pop?.homeId)))return fail();
 const content=detachContent(base),plans:PreparedHouseholdTown['plans']=[];
 const current=district.context.currentHouseholdDemand;
 const townSeed=canonicalTownSeedPath(base.worldSeed,base.burgId),baseSignature=digest(base);
 if(current && district.seedPath!==townSeed)return fail();
 // Preserve a small, versioned per-home program. The life/economy owners keep
 // the actual people, goods and tenure; only a digest of that input is copied.
 const demandSignature=current?currentHouseholdDemandSignature(current.state):undefined;
 for(const assignment of proposal.allocation.assignments){
  const fit=assignment.fit,site=proposal.input.sites.filter(s=>s.id===assignment.siteId);
  const old=content.adapted.plan.plots.find(p=>p.id===assignment.plotId);
  const original=content.normalized.plots.filter(p=>p.homeId===assignment.homeId&&p.residential);
  if(!old||original.length!==1||site.length!==1||old.pop?.homeId!==assignment.homeId
   ||fit.input.id!==assignment.plotId||fit.input.household?.homeId!==assignment.homeId
   ||!fit.input.ensemble||fit.input.storeys!==old.storeys||fit.plan.buildingId!==assignment.plotId
   ||fit.planSignature!==buildingPlanSignature(fit.plan))return fail();
  const recipe=fit.input.householdLayoutRecipe;
  if(recipe!=='household-demand-v1'&&recipe!=='household-demand-v2')return fail();
  let program;
  if(current){
   // Recompute from the caller's current source instead of trusting a claimed
   // brief or allowing a proposal from a different day's household.
   const live=buildingPlotInput(district.town,old,townSeed,district.context);
   if(!live.household||!live.style||live.householdLayoutRecipe!==recipe||digest(live.household)!==digest(fit.input.household??null)
    ||digest(live.style)!==digest(fit.input.style)
    ||digest(live.eventLog??null)!==digest(fit.input.eventLog??null))return fail();
   const residents=Object.values(current.state.villagers).filter(p=>p.homePlotId===old.id
    &&p.bornDay<=current.state.lastSimDay&&(p.diedDay===undefined||p.diedDay>current.state.lastSimDay))
    .sort((a,b)=>a.occupantId-b.occupantId);
   program=prepareCurrentHouseholdProgram({kind:'current-household-program-v1',
    townSeed,burgId:base.burgId,plotId:old.id,homeId:assignment.homeId,
    sourceKey:district.sourceKey,baseSignature,atDay:current.state.lastSimDay,demandSignature:demandSignature!,
    residents:residents.map((p,i)=>({occupantId:p.occupantId,memberId:p.householdMemberId!,
     slotTag:live.household!.slots[i]?.tag})),household:live.household,style:live.style,
    ...(live.eventLog?{eventLog:live.eventLog}:{})});
  }
  const plot={...old,footprint:copy(fit.input.footprint),ensemble:copy(fit.input.ensemble),
   householdLayoutRecipe:recipe,
   ...(program?{currentHouseholdProgram:program}:{})};
  content.adapted.plan.plots[content.adapted.plan.plots.indexOf(old)]=plot;
  // Both normalized and adapted sources describe this same new placement.
  Object.assign(original[0],{polygon:plot.footprint.map(([x,z])=>[(x-cx)/feetPerCanonicalUnit,(z-cz)/feetPerCanonicalUnit]),
   shape:'rect',ensemble:copy(fit.input.ensemble),householdLayoutRecipe:recipe,
   ...(program?{currentHouseholdProgram:copy(program)}:{})});
  const input=buildingPlotInput(content.adapted.plan,plot,canonicalTownSeedPath(base.worldSeed,base.burgId),context);
  const plan=blueprintForPlot(input,canonicalTownSeedPath(base.worldSeed,base.burgId));
  if(buildingPlanSignature(plan)!==fit.planSignature)return fail();
  plans.push({plotId:plot.id,homeId:assignment.homeId,planSignature:fit.planSignature});
  // Keep the complete occupied parcel for existing prop/circulation exclusion
  // readers. A smaller building does not transfer the remaining private yard.
  const parcels=content.adapted.propParcels??=[];
  const parcel=parcels.find(p=>p.plotId===plot.id);
  if(parcel)parcel.polygon=copy(site[0].footprint);else parcels.push({plotId:plot.id,polygon:copy(site[0].footprint)});
 }
 if(!frameMatches(content,feetPerCanonicalUnit,context))return fail();
 const prepared={kind:'fresh-household-town-v1' as const,sourceKey:district.sourceKey,baseSignature:digest(base),
  feetPerCanonicalUnit,context,content,plans:plans.sort((a,b)=>a.plotId-b.plotId)};
 return {...prepared,signature:digest(prepared)};
}

/** The ordinary physical builder supplies its own canonical base again. A
 * matching proposal key or old signature cannot conceal a changed frame,
 * source or packet. Return detached data before calling any caller callbacks. */
export function readPreparedHouseholdTown(value:PreparedHouseholdTown,base:TownSourceContent):PreparedHouseholdTown {
 if(!value||value.kind!=='fresh-household-town-v1'||typeof value.sourceKey!=='string'||!value.sourceKey.trim())return fail();
 const {signature,...body}=value;
 if(signature!==digest(body)||value.baseSignature!==digest(base)
  ||value.content.worldSeed!==base.worldSeed||value.content.burgId!==base.burgId
  ||value.content.layoutRevision!==base.layoutRevision||digest(value.content.site)!==digest(base.site)
  ||!frameMatches(value.content,value.feetPerCanonicalUnit,value.context))return fail();
 // A JSON packet must reproduce through the same ordinary input owner as
 // the physical builder, with its census still tied to this prepared source.
 for(const plot of value.content.adapted.plan.plots){
  if(plot.currentHouseholdProgram===undefined)continue;
  const program=readCurrentHouseholdProgram(plot.currentHouseholdProgram,{
   townSeed:canonicalTownSeedPath(base.worldSeed,base.burgId),burgId:base.burgId,
   plotId:plot.id,homeId:plot.pop?.homeId??''});
  const planned=value.plans.filter(p=>p.plotId===plot.id&&p.homeId===program.homeId);
  if(program.baseSignature!==value.baseSignature||program.sourceKey!==value.sourceKey||planned.length!==1)return fail();
  const input=buildingPlotInput(value.content.adapted.plan,plot,program.townSeed,value.context);
  if(buildingPlanSignature(blueprintForPlot(input,program.townSeed))!==planned[0].planSignature)return fail();
 }
 if(value.assembly!==undefined)checkCurrentAssembly(value,base);
 return {...copy(value),content:detachContent(value.content)};
}


/** Describe the actual urban homes in source wards, including small families.
 * Farmsteads and civic/workplaces keep their existing separate source owners. */
function currentUrbanHomes(base:TownSourceContent){
 const homes=base.normalized.wards.flatMap((w,wardIndex)=>w.plots.filter(p=>p.residential).map(p=>{
  const plots=base.adapted.plan.plots.filter(a=>a.pop?.residential&&a.pop.homeId===p.homeId);
  if(!p.homeId||plots.length!==1)return fail();
  return{wardIndex,homeId:p.homeId,plotId:plots[0].id};
 }));
 if(!homes.length||new Set(homes.map(h=>h.plotId)).size!==homes.length
  ||new Set(homes.map(h=>h.homeId)).size!==homes.length)return fail();
 return homes;
}

/** Copy only the qualified home's changed design and its private parcel.
 * Reconstructing a candidate from the base makes unrelated street, civic,
 * water, work, population or architecture edits visible rather than merging
 * them merely because the packet has a self-consistent drift signature. */
function applyPreparedHome(target:TownSourceContent,source:TownSourceContent,plotId:number){
 const old=target.adapted.plan.plots.find(p=>p.id===plotId),next=source.adapted.plan.plots.find(p=>p.id===plotId);
 if(!old||!next||!old.pop?.homeId)return fail();
 const oldNormal=target.normalized.plots.filter(p=>p.residential&&p.homeId===old.pop!.homeId);
 const nextNormal=source.normalized.plots.filter(p=>p.residential&&p.homeId===old.pop!.homeId);
 const parcels=source.adapted.propParcels?.filter(p=>p.plotId===plotId);
 if(oldNormal.length!==1||nextNormal.length!==1||parcels?.length!==1)return fail();
 const plot={...old,footprint:copy(next.footprint),ensemble:copy(next.ensemble),
  householdLayoutRecipe:next.householdLayoutRecipe,currentHouseholdProgram:copy(next.currentHouseholdProgram)};
 if(!plot.currentHouseholdProgram||digest(plot)!==digest(next))return fail();
 target.adapted.plan.plots[target.adapted.plan.plots.indexOf(old)]=plot;
 const normalized={...oldNormal[0],polygon:copy(nextNormal[0].polygon),shape:'rect' as const,
  ensemble:copy(nextNormal[0].ensemble),householdLayoutRecipe:nextNormal[0].householdLayoutRecipe,
  currentHouseholdProgram:copy(nextNormal[0].currentHouseholdProgram)};
 if(digest(normalized)!==digest(nextNormal[0]))return fail();
 Object.assign(oldNormal[0],normalized);
 const privateParcels=target.adapted.propParcels??=[],at=privateParcels.findIndex(p=>p.plotId===plotId);
 if(at<0)privateParcels.push(copy(parcels[0]));else privateParcels[at]=copy(parcels[0]);
}


/** Row homes may meet their own parcel edge. Use the allocator's existing
 * one-millionth-foot contact tolerance in local rectangle axes; a strict
 * point-in-polygon test classifies legitimate boundary points as outside. */
function homeFitsClosedParcel(home:readonly [number,number][],parcel:readonly [number,number][]):boolean{
 if(parcel.length!==4)return false;
 const[a,b,c,d]=parcel,ux=b[0]-a[0],uz=b[1]-a[1],vx=d[0]-a[0],vz=d[1]-a[1],
  w=Math.hypot(ux,uz),h=Math.hypot(vx,vz);
 if(!Number.isFinite(w+h)||w<=0||h<=0||Math.abs((ux*vx+uz*vz)/(w*h))>1e-6
  ||Math.hypot(c[0]-(b[0]+vx),c[1]-(b[1]+vz))>1e-6)return false;
 return home.every(p=>{
  const x=((p[0]-a[0])*ux+(p[1]-a[1])*uz)/w,z=((p[0]-a[0])*vx+(p[1]-a[1])*vz)/h;
  return x>=-1e-6&&x<=w+1e-6&&z>=-1e-6&&z<=h+1e-6;
 });
}

function checkCurrentAssembly(value:PreparedHouseholdTown,base:TownSourceContent):void{
 const a=value.assembly;if(!a||a.kind!=='current-urban-assembly-v1')return fail();
 const homes=currentUrbanHomes(base),wards=[...new Set(homes.map(h=>h.wardIndex))].sort((a,b)=>a-b);
 if(a.districts.length!==wards.length||!Number.isSafeInteger(a.atDay)||!a.demandSignature
  ||a.districts.some((d,i)=>d.wardIndex!==wards[i]||!d.sourceKey||!d.signature)
  ||new Set(a.districts.map(d=>d.sourceKey)).size!==a.districts.length
  ||value.plans.length!==homes.length||new Set(value.plans.map(p=>p.plotId)).size!==homes.length
  ||homes.some(h=>!value.plans.some(p=>p.plotId===h.plotId&&p.homeId===h.homeId)))return fail();
 const expected=detachContent(base),members=new Set<string>(),occupants=new Set<number>();
 const parcels:NonNullable<TownSourceContent['adapted']['propParcels']>=[];
 const feet=transformTownPlan(base.normalized,value.feetPerCanonicalUnit,
  base.site.envelope.x+base.site.envelope.width/2,base.site.envelope.y+base.site.envelope.height/2);
 for(const home of homes){
  applyPreparedHome(expected,value.content,home.plotId);
  const plot=value.content.adapted.plan.plots.find(p=>p.id===home.plotId)!,program=plot.currentHouseholdProgram!;
  if(program.atDay!==a.atDay||program.demandSignature!==a.demandSignature)return fail();
  for(const r of program.residents){
   if(members.has(r.memberId)||occupants.has(r.occupantId))return fail();members.add(r.memberId);occupants.add(r.occupantId);
  }
  const parcel=value.content.adapted.propParcels!.find(p=>p.plotId===home.plotId)!;
  const ward=feet.wards[home.wardIndex];
  const points=(p:readonly [number,number][])=>p.map(([x,z])=>({x,z}));
  if(!footprintFitsLot(points(parcel.polygon),points(ward.polygon),0)
   ||!homeFitsClosedParcel(plot.footprint,parcel.polygon)
   ||parcels.some(p=>householdParcelInteriorsOverlap(p.polygon,parcel.polygon)))return fail();
  parcels.push(parcel);
 }
 if(digest(expected)!==digest(value.content))return fail();
}

/** Assemble a NEW complete urban proposal from separately checked wards.
 * Original packets remain intact. A new source key/seal describes this new
 * job; no accepted source is relabeled, no ward omitted and no rights granted. */
export function assembleCurrentHouseholdTown(base:TownSourceContent,wards:readonly PreparedHouseholdTown[],
 sourceKey:string):PreparedHouseholdTown{
 if(!sourceKey?.trim()||!wards.length)return fail();
 const checked=wards.map(w=>readPreparedHouseholdTown(w,base));
 const homes=currentUrbanHomes(base),content=detachContent(base),plans:PreparedHouseholdTown['plans']=[],districts=[];
 let atDay:number|undefined,demandSignature:string|undefined;
 const first=checked[0];
 for(const shard of checked){
  if(shard.assembly||shard.feetPerCanonicalUnit!==first.feetPerCanonicalUnit||digest(shard.context)!==digest(first.context))return fail();
  const candidates=[...new Set(shard.plans.map(p=>homes.find(h=>h.plotId===p.plotId)?.wardIndex))];
  if(candidates.length!==1||candidates[0]===undefined)return fail();
  const wardIndex=candidates[0],expected=homes.filter(h=>h.wardIndex===wardIndex);
  if(shard.plans.length!==expected.length||expected.some(h=>!shard.plans.some(p=>p.plotId===h.plotId&&p.homeId===h.homeId)))return fail();
  const allowed=detachContent(base);
  for(const plan of shard.plans){
   applyPreparedHome(allowed,shard.content,plan.plotId);applyPreparedHome(content,shard.content,plan.plotId);
   const plot=content.adapted.plan.plots.find(p=>p.id===plan.plotId)!,old=plot.currentHouseholdProgram!;
   if(atDay!==undefined&&(atDay!==old.atDay||demandSignature!==old.demandSignature))return fail();
   atDay=old.atDay;demandSignature=old.demandSignature;
   const{signature,...body}=old;
   const program=prepareCurrentHouseholdProgram({...body,sourceKey});
   plot.currentHouseholdProgram=program;
   content.normalized.plots.find(p=>p.residential&&p.homeId===plan.homeId)!.currentHouseholdProgram=copy(program);
   plans.push(copy(plan));
  }
  if(digest(allowed)!==digest(shard.content))return fail();
  districts.push({wardIndex,sourceKey:shard.sourceKey,signature:shard.signature});
 }
 const body={kind:'fresh-household-town-v1' as const,sourceKey,baseSignature:digest(base),
  feetPerCanonicalUnit:first.feetPerCanonicalUnit,context:copy(first.context),content,
  plans:plans.sort((a,b)=>a.plotId-b.plotId),
  assembly:{kind:'current-urban-assembly-v1' as const,atDay:atDay!,demandSignature:demandSignature!,
   districts:districts.sort((a,b)=>a.wardIndex-b.wardIndex)}};
 return readPreparedHouseholdTown({...body,signature:digest(body)},base);
}

/** Supply live people only for this explicit fresh post-history experiment.
 * The life remains a detached runtime input, never part of the town packet.
 * Saved observations, actor feet, building sources and door edits require the
 * existing admission path instead of this new-source qualification path. */
export function readFreshCurrentHouseholdLife(prepared:PreparedHouseholdTown,state:TownSimState){
 if(!state||state.burgId!==prepared.content.burgId||state.layoutRevision!==prepared.content.layoutRevision
  ||state.observedTownSource!==undefined||state.buildingSources!==undefined||state.residentPhysicalState!==undefined
  ||state.staffOccupancyRevision!==undefined||state.residentAgePolicyRevision!==undefined
  ||Object.keys(state.buildingDoors??{}).length||state.householdFounding?.kind!=='household-founding-v2')return fail();
 const origin=readHouseholdFoundingOrigin(state.householdFounding,prepared.content),base=origin.source.content;
 const source=readPreparedHouseholdTown(prepared,base);
 if(!source.assembly||source.assembly.atDay!==state.lastSimDay
  ||source.assembly.demandSignature!==currentHouseholdDemandSignature(state))return fail();
 const townSeed=canonicalTownSeedPath(base.worldSeed,base.burgId);
 for(const home of currentUrbanHomes(base)){
  const plot=source.content.adapted.plan.plots.find(p=>p.id===home.plotId)!;
  const input=buildingPlotInput(source.content.adapted.plan,plot,townSeed,{...source.context,
   currentHouseholdDemand:{use:'fresh-source-proposal',state}});
  const planned=source.plans.find(p=>p.plotId===home.plotId)!;
  if(buildingPlanSignature(blueprintForPlot(input,townSeed))!==planned.planSignature)return fail();
 }
 return{base:detachContent(base),state:structuredClone(state)};
}

/** Immutable input to a NEW town's history, separate from a physical
 * observation or today's household demand. It stays in the existing TownSim
 * record so later compaction cannot reconstruct a different founding lot. */
interface HouseholdFoundingFacts {
 day:number;
 agePolicy:'ancestry-lifespan-v1';
 source:PreparedHouseholdTown;
 signature:string;
}
/** Version 1 retains fitted homes only. Version 2 explicitly supplies complete
 * urban residential founding families; neither version certifies usable space.
 * Retained records never acquire the newer scope by default. */
export type HouseholdFoundingOrigin = HouseholdFoundingFacts & (
 {kind:'household-founding-v1'} |
 {kind:'household-founding-v2';householdScope:'urban-residential-v1'}
);

/** Validate the existing complete proposal against its caller-owned base
 * before simulating history. This creates no observation, migration or rights. */
export function prepareHouseholdFoundingOrigin(source:PreparedHouseholdTown,base:TownSourceContent,day:number,
 householdScope?:'urban-residential-v1'):HouseholdFoundingOrigin {
 if(!Number.isSafeInteger(day))throw Error('The founding source day is invalid.');
 if(householdScope!==undefined&&householdScope!=='urban-residential-v1')throw Error('The founding household scope is invalid.');
 const checked=readPreparedHouseholdTown(source,base);
 // Today's census cannot become a founding roster: doing so would rerun
 // history and replace established people under a misleading genesis record.
 if(checked.content.adapted.plan.plots.some(p=>p.currentHouseholdProgram!==undefined))
  throw Error('A current household program cannot be used as a founding source.');
 const body=householdScope===undefined
  ?{kind:'household-founding-v1' as const,day,agePolicy:'ancestry-lifespan-v1' as const,source:checked}
  :{kind:'household-founding-v2' as const,day,agePolicy:'ancestry-lifespan-v1' as const,householdScope,source:checked};
 return readHouseholdFoundingOrigin({...body,signature:digest(body)},base);
}

/** Read retained genesis data without rerunning the town generator. Digests
 * detect drift; they are not authentication or accepted-source admission. */
export function readHouseholdFoundingOrigin(value:HouseholdFoundingOrigin,identity:TownSourceIdentity):HouseholdFoundingOrigin {
 const invalid=():never=>{throw Error('The retained household founding source is unavailable or inconsistent.');};
 const keys=(v:object)=>Object.keys(v).sort().join(',');
 if(!value||value.agePolicy!=='ancestry-lifespan-v1'||!Number.isSafeInteger(value.day))return invalid();
 if(value.kind==='household-founding-v1'){
  if(keys(value)!=='agePolicy,day,kind,signature,source')return invalid();
 }else if(value.kind==='household-founding-v2'){
  if(value.householdScope!=='urban-residential-v1'
   ||keys(value)!=='agePolicy,day,householdScope,kind,signature,source')return invalid();
 }else return invalid();
 const {signature,...body}=value,s=value.source;
 if(signature!==digest(body)||!s||s.kind!=='fresh-household-town-v1'
  ||keys(s)!=='baseSignature,content,context,feetPerCanonicalUnit,kind,plans,signature,sourceKey'
  ||!s.sourceKey?.trim()||!s.baseSignature?.trim()||!Number.isFinite(s.feetPerCanonicalUnit)||s.feetPerCanonicalUnit<=0)return invalid();
 const {signature:sourceSignature,...sourceBody}=s;
 if(sourceSignature!==digest(sourceBody))return invalid();
 assertTownSourceContent(s.content);
 if(s.content.worldSeed!==identity.worldSeed||s.content.burgId!==identity.burgId||s.content.layoutRevision!==identity.layoutRevision
  ||!s.context||!s.context.cultureType||!s.context.climate||!Array.isArray(s.plans)||!s.plans.length)return invalid();
 if(s.content.adapted.plan.plots.some(p=>p.currentHouseholdProgram!==undefined))return invalid();
 const plots=s.content.adapted.plan.plots.filter(p=>p.householdLayoutRecipe==='household-demand-v1'||p.householdLayoutRecipe==='household-demand-v2');
 if(plots.length!==s.plans.length||new Set(s.plans.map(p=>p.plotId)).size!==s.plans.length
  ||s.plans.some(p=>!p.planSignature||!plots.some(plot=>plot.id===p.plotId&&plot.pop?.homeId===p.homeId)))return invalid();
 const result=copy(value);result.source.content=detachContent(result.source.content);return result;
}
