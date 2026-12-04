/** Admits a versioned workplace projection without granting anybody movement.
 * The actual worker must reproduce the old source and a projection-only
 * candidate. The normal reducer then captures current feet and appends source
 * history atomically with TownSim's generation revision. No clock, inventory,
 * shop ownership, stock, attendance or route cursor is advanced here.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 00:55:02
 * Dependents: components/World3D/useStaffWorkplaceAdmission.ts, state/reducers/townReducer.ts
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GameState} from '@/types/state';
import {GamePhase} from '@/types/core';
import {getGameDay} from '@/utils/core';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {WorldGenRequest} from './worldGenCore';
import {occupantLocationAt} from '@/systems/worldforge/roster/occupantSchedule';
import {windowsLitAt} from '@/systems/worldforge/bridge/buildingOccupancy';
import {admitResidentPhysicalState,readResidentPhysicalState,transitionResidentPhysicalSource,
  type ResidentPhysicalBatch,type ResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';

type Frame=Parameters<typeof import('./residentWorldOwner').residentGroundSignature>[1];
type Building=GroundWorld['buildings'][number];
type Packet=NonNullable<Building['occupants']>[number];
export interface PreparedStaffWorkplaces {readonly kind:'ready';readonly revision:1;readonly burgIds:readonly number[];readonly sourceSignature:string;readonly targetSignature:string;readonly added:number}
export interface StaffWorkplaceSample {ground:GroundWorld;batches:readonly ResidentPhysicalBatch[]}
interface Proof {before:GroundWorld;after:GroundWorld;frame:Frame;context:string;beforeStructure:string}
const proofs=new WeakMap<PreparedStaffWorkplaces,Proof>();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const key=(p:Packet)=>`${p.burgId}:${p.householdMemberId}`;
const fields=(p:Packet)=>{const {stationsByHour,interiorOwnedByHour,interiorArrivalDelayByHour,...rest}=p;return rest;};
// Runtime encounters and scheduled map markers have their own owners, exactly
// as in residentGroundSignature. Every physical building/prop field stays.
function sourceData(g:GroundWorld){
  const {hostiles,hiddenSites,dungeonEntrances,occupants,...rest}=g;
  return rest;
}
function structure(g:GroundWorld){
  return {...sourceData(g),buildings:g.buildings.map(b=>{const {occupants,litHours,hearthHours,
    interiorWidthFt,interiorDepthFt,interiorOriginXFt,interiorOriginYFt,...physical}=b;return physical;})};
}
function context(s:GameState){return JSON.stringify([s.worldSeed,s.worldforgeTerrainRevision,s.playerCell?.cellId,
  s.playerGroundPos?.tileX,s.playerGroundPos?.tileY,s.party.map(p=>p.id),s.entry3DAnchor,s.atlasGroundAddress,
  s.worldforgeDeltas,s.worldBusinesses,getGameDay(s.gameTime),Object.entries(s.townSim??{}).map(([id,t])=>
    [id,t.layoutRevision,t.staffOccupancyRevision,t.residentAgePolicyRevision,t.villagers,t.shops,t.buildingEvents,t.buildingSources])]);}
function sourceFor(frame:Frame,burgId:number,signature:string):ResidentPhysicalSource{
  const {layouts,...base}=frame;return {...base,burgId,layoutRevision:layouts[burgId],signature};
}

/** Validate the worker delta, including identity and source-furniture joins.
 * This verifies a destination projection. The existing walking/body/door
 * solvers still have to reach every station; a row is never attendance. */
function projectionDelta(before:GroundWorld,after:GroundWorld):number {
  if(!same(structure(before),structure(after)))throw Error('The workplace candidate changes physical ground, props or the roster.');
  const existing=new Map(before.buildings.map(b=>[b.id,new Set((b.occupants??[]).map(key))]));
  const additions=after.buildings.flatMap(b=>(b.occupants??[]).filter(p=>!existing.get(b.id)?.has(key(p))));
  const newWorkplace=new Map(additions.map(p=>[key(p),p]));
  if(newWorkplace.size!==additions.length)throw Error('A source employee receives duplicate workplace packets.');
  let added=0;
  for(let i=0;i<before.buildings.length;i++){
    const old=before.buildings[i],next=after.buildings[i],prior=new Map((old.occupants??[]).map(p=>[key(p),p]));
    const rows=next.occupants??[];
    if(new Set(rows.map(key)).size!==rows.length)throw Error('The workplace candidate repeats a resident.');
    const extra=rows.filter(p=>!prior.has(key(p)));
    for(const p of extra){
      const person=before.rosters.find(r=>r.burgId===p.burgId)?.occupants.find(o=>o.householdMemberId===p.householdMemberId);
      const home=before.buildings.find(b=>b.id===`wf-plot-${p.burgId}-${person?.homePlotId}`)?.occupants?.find(o=>key(o)===key(p));
      const job=person?.employment;
      if(!person||!home||!job||job.role==='proprietor'||person.workPlotId!==undefined||person.civicWorkplace
        ||person.ageBand!=='adult'||person.retired||next.id!==`wf-plot-${p.burgId}-${job.plotId}`
        ||!p.householdMemberId||p.privateDoorAccess)throw Error('The workplace candidate has no qualified source employee.');
      const {privateDoorAccess,...homeFields}=fields(home);
      if(!same(homeFields,fields(p)))throw Error('The workplace candidate changes a resident identity or body.');
      if(p.stationsByHour.length!==24||p.interiorOwnedByHour?.length!==24||p.interiorArrivalDelayByHour?.length!==24)
        throw Error('The workplace candidate has an incomplete day.');
      for(let h=0;h<24;h++){
        const station=p.stationsByHour[h],block=occupantLocationAt(person,h),delay=p.interiorArrivalDelayByHour[h];
        if(Boolean(station)!==p.interiorOwnedByHour[h]||!Number.isFinite(delay)||delay<0
          ||!station&&delay!==0)throw Error('The workplace candidate has inconsistent arrival hours.');
        if(!station)continue;
        const target=station.pose?.faceFt,origin={x:next.interiorOriginXFt,y:next.interiorOriginYFt};
        if(block.activity!=='working'||block.plotId!==job.plotId||station.activity!=='work'||station.level!==0
          ||![station.xFt,station.yFt,origin.x,origin.y,target?.xFt,target?.yFt].every(Number.isFinite)
          ||Math.hypot(station.xFt-target!.xFt,station.yFt-target!.yFt)>5)
          throw Error('The workplace station does not belong to the employee shift.');
        const furniture=next.parts.filter(part=>part.furnishing?.level===0&&part.furnishing.roomId===station.roomId
          &&Math.hypot(part.x-(target!.xFt-origin.x!)*.3048,part.z-(target!.yFt-origin.y!)*.3048)<1e-6
          &&['workbench','anvil','forge-hearth','table','hearth','barrel','shelf','chest','loom'].includes(part.furnishing.kind));
        const x=(station.xFt-origin.x!)*.3048,z=(station.yFt-origin.y!)*.3048;
        if(furniture.length!==1||station.pose?.use&&station.pose.use.kind!==furniture[0].furnishing!.kind
          ||!next.parts.some(part=>part.walkSurface==='floor'&&Math.abs(x-part.x)<=part.w/2+1e-6&&Math.abs(z-part.z)<=part.d/2+1e-6))
          throw Error('The workplace station lacks its actual source furniture or floor.');
      }
      added++;
    }
    for(const original of prior.values()){
      const p=rows.find(p=>key(p)===key(original));
      if(!p||!same(fields(original),fields(p)))throw Error('An existing resident packet changed identity or permissions.');
      const work=newWorkplace.get(key(original));
      if(!work){if(!same(original,p))throw Error('An unrelated resident schedule changed.');continue;}
      const working=work.stationsByHour.map(Boolean);
      if(!same(p.stationsByHour,original.stationsByHour.map((s,h)=>working[h]?null:s))
        ||!same(p.interiorOwnedByHour,original.stationsByHour.map((s,h)=>!working[h]&&(original.interiorOwnedByHour?.[h]??s!==null)))
        ||!same(p.interiorArrivalDelayByHour,original.interiorArrivalDelayByHour?.map((delay,h)=>working[h]?0:delay)))
        throw Error('The workplace candidate replaces off-duty home life.');
    }
    for(const field of ['interiorWidthFt','interiorDepthFt','interiorOriginXFt','interiorOriginYFt'] as const)
      if(old[field]!==undefined&&old[field]!==next[field])throw Error('The workplace candidate changes the existing interior frame.');
    if(!same(old.hearthHours??Array(24).fill(false),next.hearthHours??Array(24).fill(false)))throw Error('The workplace candidate invents a hearth.');
    const lights=extra.length?Array.from({length:24},(_,h)=>Boolean(old.litHours?.[h])||windowsLitAt(extra.some(p=>!!p.stationsByHour[h]),h)):old.litHours;
    if(!same(lights,next.litHours))throw Error('The workplace candidate changes unrelated lighting.');
  }
  if(!added)throw Error('No additional usable staff workplace was found.');
  return added;
}

/** Temporary worker proof only. A serialized object cannot authorize adoption. */
export async function prepareStaffWorkplaces(input:{state:GameState;ground:GroundWorld;frame:Frame;sourceSignature:string;request:WorldGenRequest},
  options:{signal?:AbortSignal;generate?:(r:WorldGenRequest,s:AbortSignal)=>Promise<GroundWorld>}={}):Promise<PreparedStaffWorkplaces|{kind:'refused';reason:string}>{
  try{
    const {state,ground,frame}=input,burgIds=ground.rosters.map(r=>r.burgId).sort((a,b)=>a-b);
    if(state.phase!==GamePhase.PLAYING||!burgIds.length||new Set(burgIds).size!==burgIds.length
      ||burgIds.some(id=>!state.townSim?.[id]||state.townSim[id].staffOccupancyRevision!==undefined&&state.townSim[id].staffOccupancyRevision!==1)
      ||burgIds.every(id=>state.townSim[id].staffOccupancyRevision===1)
      ||Object.values(state.worldBusinesses??{}).some(b=>burgIds.includes(b.burgId??-1)&&b.marketVisit&&b.marketVisit.phase!=='complete')
      ||input.request.staffOccupancyRevision!==undefined||frame.worldSeed!==state.worldSeed
      ||frame.cellId!==state.playerCell?.cellId||frame.tileX!==state.playerGroundPos?.tileX||frame.tileY!==state.playerGroundPos?.tileY
      ||frame.terrainRevision!==state.worldforgeTerrainRevision)throw Error('The original workplace source is not current.');
    const signal=options.signal??AbortSignal.timeout(120000),capturedContext=context(state);
    const [{residentGroundSignature},{loadCompleteGroundWorld}]=await Promise.all([import('./residentWorldOwner'),import('./createWorldGenClient')]);
    const generate=options.generate??((r:WorldGenRequest,s:AbortSignal)=>loadCompleteGroundWorld(r,undefined,{signal:s}));
    signal.throwIfAborted();
    if(await residentGroundSignature(ground,frame)!==input.sourceSignature)throw Error('The mounted workplace source does not match its accepted fingerprint.');
    const request=JSON.parse(JSON.stringify(input.request)) as WorldGenRequest;
    const baseline=await generate(request,signal);
    if(await residentGroundSignature(baseline,frame)!==input.sourceSignature)throw Error('The worker does not reproduce the accepted workplace source.');
    const candidate=await generate({...request,staffOccupancyRevision:1},signal);
    signal.throwIfAborted();
    const added=projectionDelta(baseline,candidate),targetSignature=await residentGroundSignature(candidate,frame);
    if(targetSignature===input.sourceSignature)throw Error('The workplace candidate has no source change.');
    const proof:PreparedStaffWorkplaces=Object.freeze({kind:'ready',revision:1,burgIds:Object.freeze(burgIds),sourceSignature:input.sourceSignature,targetSignature,added});
    proofs.set(proof,{before:ground,after:candidate,frame,context:capturedContext,beforeStructure:JSON.stringify(sourceData(ground))});
    return proof;
  }catch(e){return {kind:'refused',reason:e instanceof Error?e.message:String(e)};}
}

/** Current capture and revision/history are committed in one reducer patch.
 * All positions and original route keys remain, including unseen residents. */
export function admitStaffWorkplaces(state:GameState,prepared:PreparedStaffWorkplaces,sample:StaffWorkplaceSample):
  {kind:'admitted';patch:Partial<GameState>}|{kind:'refused';reason:string}{
  const proof=proofs.get(prepared);
  try{
    if(!proof||state.phase!==GamePhase.PLAYING||context(state)!==proof.context||sample.ground!==proof.before
      ||JSON.stringify(sourceData(sample.ground))!==proof.beforeStructure||!Array.isArray(sample.batches))
      throw Error('The prepared workplace source is stale or unauthorised.');
    let draft=state;const seen=new Set<number>();
    for(const batch of sample.batches){
      if(seen.has(batch.burgId)||!prepared.burgIds.includes(batch.burgId)||batch.source.signature!==prepared.sourceSignature)
        throw Error('The workplace capture repeats or changes its original source.');
      seen.add(batch.burgId);const captured=admitResidentPhysicalState(draft,batch);
      if(captured.kind==='refused')throw Error('The current resident capture was refused.');
      if(captured.kind==='accepted')draft={...draft,...captured.patch};
    }
    const towns={...draft.townSim},at=new Date(state.gameTime).toISOString();
    for(const id of prepared.burgIds){
      const town=towns[id],read=readResidentPhysicalState(town,sourceFor(proof.frame,id,prepared.sourceSignature));
      if(read.status==='incompatible'||town.residentPhysicalState&&!seen.has(id))throw Error('A saved town is missing its current source capture.');
      towns[id]={...town,staffOccupancyRevision:1,...(town.residentPhysicalState?{residentPhysicalState:transitionResidentPhysicalSource(town,
        sourceFor(proof.frame,id,prepared.targetSignature),{kind:'staff-workplaces',revision:1,burgIds:[...prepared.burgIds]},at)}:{})};
    }
    // React may evaluate this reducer again before committing. Validation must
    // remain pure: the committed revision/context rejects later replay, while
    // the WeakMap still excludes serialized or fabricated preparation objects.
    return {kind:'admitted',patch:{townSim:towns}};
  }catch(e){return {kind:'refused',reason:e instanceof Error?e.message:String(e)};}
}
