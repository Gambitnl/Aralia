/** Prepare an ancestry-policy correction using the existing complete worker
 * source and model measurement pipeline. This is temporary review evidence:
 * only its atomic current-state gate can retain the policy and source history.
 * No resident moves or receives attendance, goods or work permission here.
 * Normal reload must reproduce the admitted policy and requalify old routes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: state/reducers/townReducer.ts
 * Imports: 13 files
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
import type {ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {readResidentPhysicalState,sameResidentPhysicalSource,admitResidentPhysicalState,transitionResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import type {WorldGenRequest} from './worldGenCore';
import {residentSourceDigest} from './residentSourceDigest';
import type {ResidentEntranceEnvelope} from './measureEntranceResidents';
import type {EntranceAdmissionSample} from './buildingEntranceAdmission';
import {isGroundBodyClear,isGroundFootingSupported,isValidGroundBodyFootprint,type GroundWalkSurfaces} from '@/systems/world3d/groundBuildingMotion';
import {sweepActorVolumes,type ActorBody} from '@/systems/world3d/actorPersonalSpace';

type Frame=Parameters<typeof import('./residentWorldOwner').residentGroundSignature>[1];
type Packet=NonNullable<GroundWorld['buildings'][number]['occupants']>[number];
export interface PreparedResidentAgePolicy {
  readonly kind:'ready';readonly revision:1;readonly sourceSignature:string;readonly targetSignature:string;
  readonly burgIds:readonly number[];readonly changedMembers:readonly string[];
}
export interface MeasuredResidentAgePolicy {readonly kind:'measured';readonly memberIds:readonly string[]}
interface Proof {before:GroundWorld;after:GroundWorld;frame:Frame;context:string;beforeDigest:string;afterDigest:string}
interface BodyProof {prepared:PreparedResidentAgePolicy;identities:string;before:ReadonlyMap<string,ResidentEntranceEnvelope>;after:ReadonlyMap<string,ResidentEntranceEnvelope>}
const proofs=new WeakMap<PreparedResidentAgePolicy,Proof>(),bodies=new WeakMap<MeasuredResidentAgePolicy,BodyProof>();
const same=(a:unknown,b:unknown)=>residentSourceDigest({value:a})===residentSourceDigest({value:b});
function context(s:GameState){return JSON.stringify([s.worldSeed,s.worldforgeTerrainRevision,s.playerCell?.cellId,
  s.playerGroundPos?.tileX,s.playerGroundPos?.tileY,s.party,s.entry3DAnchor,s.atlasGroundAddress,s.worldforgeDeltas,
  s.worldBusinesses,getGameDay(s.gameTime),Object.entries(s.townSim??{}).map(([id,town])=>{
    // Ordinary capture revisions and feet can advance during measurement. The
    // fresh final capture owns those. Doors are also read from that final
    // state and checked against mounted geometry, not an earlier open state.
    const{residentPhysicalState,buildingDoors,...facts}=town;return [id,facts];
  })]);}
function source(g:GroundWorld){const{hostiles,hiddenSites,dungeonEntrances,occupants,...rest}=g;
  return {...rest,buildings:g.buildings.map(b=>({...b,parts:b.parts.filter(p=>p.tag!=='occupant')}))};}
function physical(g:GroundWorld){const{rosters,...rest}=source(g);return {...rest,buildings:g.buildings.map(b=>{
  const{occupants,litHours,hearthHours,interiorOriginXFt,interiorOriginYFt,...rest}=b;
  return {...rest,parts:b.parts.filter(p=>p.tag!=='occupant')};})};}
const packetKey=(p:Packet)=>`${p.burgId}:${p.householdMemberId}`;
const recipe=(p:Packet)=>({id:p.id,name:p.name,race:p.race});
function matchingSources(prepared:PreparedResidentAgePolicy,proof:Proof,batches:readonly ResidentPhysicalBatch[]):boolean {
  const {layouts,...base}=proof.frame,seen=new Set<number>();
  return batches.length>0&&batches.every(b=>{
    if(seen.has(b.burgId)||!prepared.burgIds.includes(b.burgId))return false;seen.add(b.burgId);
    return sameResidentPhysicalSource(b.source,{...base,burgId:b.burgId,layoutRevision:layouts[b.burgId],signature:prepared.sourceSignature});
  });
}
function identityBatches(batches:readonly ResidentPhysicalBatch[]):string {
  const keys=batches.flatMap(b=>b.positions.map(p=>`${b.burgId}:${p.memberId}:${p.occupantId}`)).sort();
  if(new Set(keys).size!==keys.length)throw Error('The body review repeats a resident.');return JSON.stringify(keys);
}

/** Only age and its projections may change. The default worker must retain
 * every physical object, person, home, job and explicit retirement fact.
 * Occupancy origins are real coordinates; an omitted origin is equivalent
 * only when the existing renderer fallback has exactly the same value.
 */
export function residentAgePolicyProjectionChanges(before:GroundWorld,after:GroundWorld):string[]{
  if(!same(physical(before),physical(after)))throw Error('The age candidate changes buildings, furnishings, ground or props.');
  const oldPeople=before.rosters.flatMap(r=>r.occupants.map(p=>({burgId:r.burgId,...p}))),
    newPeople=after.rosters.flatMap(r=>r.occupants.map(p=>({burgId:r.burgId,...p})));
  if(oldPeople.length!==newPeople.length)throw Error('The age candidate changes the resident census.');
  const changed:string[]=[],known=new Map<string,typeof oldPeople[number]>(),numericIds=new Set<string>();
  for(let i=0;i<oldPeople.length;i++){
    const {ageBand:oldBand,...old}=oldPeople[i],{ageBand:nextBand,...next}=newPeople[i],key=`${old.burgId}:${old.householdMemberId}`;
    const numericKey=`${old.burgId}:${old.id}`;
    if(numericIds.has(numericKey)||known.has(key)||!same(old,next)||!['child','adult','elder'].includes(nextBand))
      throw Error('The age candidate changes or duplicates a resident identity, job or household.');
    numericIds.add(numericKey);
    // Old generated rows without a household join remain byte-exact history.
    // They cannot gain a new age, job, packet or living-resident authority.
    if(!old.householdMemberId){if(oldBand!==nextBand)throw Error('An untracked resident age cannot be corrected.');continue;}
    known.set(key,newPeople[i]);if(oldBand!==nextBand)changed.push(key);
  }
  const oldPackets=new Map<string,Packet>(),retainedPackets=new Map<string,Packet>(),candidateKeys=new Set<string>();
  const packetFacts=(p:Packet)=>{const{ageBand,body,stationsByHour,interiorOwnedByHour,interiorArrivalDelayByHour,...facts}=p;return facts;};
  for(const b of before.buildings)for(const p of b.occupants??[]){
    if(!p.householdMemberId)continue;const key=packetKey(p),prior=oldPackets.get(key);
    if(prior&&!same(recipe(prior),recipe(p)))throw Error('Original home and work body identities disagree.');oldPackets.set(key,p);retainedPackets.set(`${b.id}/${key}`,p);
  }
  for(let i=0;i<before.buildings.length;i++){
    const a=before.buildings[i],b=after.buildings[i];
    if((a.interiorOriginXFt??(a.interiorWidthFt??0)/2)!==(b.interiorOriginXFt??(b.interiorWidthFt??0)/2)
      ||(a.interiorOriginYFt??(a.interiorDepthFt??0)/2)!==(b.interiorOriginYFt??(b.interiorDepthFt??0)/2))
      throw Error('The age candidate moves an effective occupancy origin.');
    const seen=new Set<string>();
    for(const p of b.occupants??[]){
      if(!p.householdMemberId){
        if(!(a.occupants??[]).some(old=>!old.householdMemberId&&same(old,p)))throw Error('The age candidate invents an untracked visitor.');continue;
      }
      const key=packetKey(p),person=known.get(key),old=oldPackets.get(key);
      if(seen.has(key)||!person||!old||!same(recipe(old),recipe(p))||p.id!==person.id||p.name!==person.name||p.ageBand!==person.ageBand)
        throw Error('The candidate body packet lacks its exact resident identity and age.');
      const original=retainedPackets.get(`${b.id}/${key}`);
      if(original&&!same(packetFacts(original),packetFacts(p)))throw Error('An existing body packet changes its permissions or identity.');
      if(!original&&b.id!==`wf-plot-${person.burgId}-${person.homePlotId}`
        &&b.id!==`wf-plot-${person.burgId}-${person.workPlotId??person.civicWorkplace?.plotId??person.employment?.plotId}`)
        throw Error('A new body packet lacks its actual home or workplace.');
      seen.add(key);candidateKeys.add(key);
    }
  }
  if([...oldPackets.keys()].some(key=>!candidateKeys.has(key)))throw Error('The candidate removes every body packet for a resident.');
  if(!changed.length)throw Error('No resident age recipe changes.');return changed;
}

/** A complete original fingerprint is required before constructing the only
 * candidate option. Serialized preparations lose authority by design. */
export async function prepareResidentAgePolicy(input:{state:GameState;ground:GroundWorld;frame:Frame;
  sourceSignature:string;request:WorldGenRequest},options:{signal?:AbortSignal;
    generate?:(request:WorldGenRequest,signal:AbortSignal)=>Promise<GroundWorld>}={}):Promise<PreparedResidentAgePolicy|{kind:'refused';reason:string}>{
  try{
    const{state,ground,frame,request}=input,burgIds=ground.rosters.map(r=>r.burgId).sort((a,b)=>a-b);
    if(state.phase!==GamePhase.PLAYING||state.party.length!==1||!burgIds.length||new Set(burgIds).size!==burgIds.length
      ||!same(burgIds,Object.keys(frame.layouts).map(Number).sort((a,b)=>a-b))||burgIds.some(id=>!state.townSim?.[id])
      ||!burgIds.some(id=>state.townSim[id].residentPhysicalState)||burgIds.some(id=>state.townSim[id].residentAgePolicyRevision!==undefined
        ||!request.townLife?.[id]||request.townLife[id].residentAgePolicyRevision!==undefined)||request.residentAgePolicyRevision!==undefined
      ||request.retainedResidentSources!==undefined||request.wfSeed!==state.worldSeed||request.entryCellId!==state.playerCell?.cellId
      ||frame.worldSeed!==state.worldSeed||frame.cellId!==state.playerCell?.cellId||frame.terrainRevision!==state.worldforgeTerrainRevision
      ||frame.tileX!==state.playerGroundPos?.tileX||frame.tileY!==state.playerGroundPos?.tileY)
      throw Error('The original age-policy source is not current.');
    if(Object.values(state.worldBusinesses??{}).some(b=>burgIds.includes(b.burgId??-1)&&b.marketVisit&&b.marketVisit.phase!=='complete'))
      throw Error('Wait for the current market goods trip to finish.');
    const {layouts,...base}=frame;
    for(const id of burgIds)if(readResidentPhysicalState(state.townSim[id],{...base,burgId:id,layoutRevision:layouts[id],signature:input.sourceSignature}).status==='incompatible')
      throw Error('The resident receipts do not belong to the original age-policy source.');
    const captured=context(state),signal=options.signal??AbortSignal.timeout(120000);
    const [{residentGroundSignature},{loadCompleteGroundWorld}]=await Promise.all([import('./residentWorldOwner'),import('./createWorldGenClient')]);
    const generate=options.generate??((r:WorldGenRequest,s:AbortSignal)=>loadCompleteGroundWorld(r,undefined,{signal:s}));
    signal.throwIfAborted();const beforeDigest=residentSourceDigest(source(ground));
    if(await residentGroundSignature(ground,frame)!==input.sourceSignature)throw Error('The mounted age-policy source is not the accepted original.');
    const baseline=await generate(structuredClone(request),signal);
    if(await residentGroundSignature(baseline,frame)!==input.sourceSignature)throw Error('The worker cannot reproduce the original age-policy source.');
    const after=await generate({...structuredClone(request),residentAgePolicyRevision:1},signal),changedMembers=residentAgePolicyProjectionChanges(baseline,after);
    const targetSignature=await residentGroundSignature(after,frame);signal.throwIfAborted();
    // A commit is forbidden until the actual saved per-town input reproduces
    // the complete candidate without relying on a temporary request override.
    const restoredRequest=structuredClone(request);delete restoredRequest.residentAgePolicyRevision;
    for(const id of burgIds)restoredRequest.townLife![id]={...restoredRequest.townLife![id],residentAgePolicyRevision:1};
    const restored=await generate(restoredRequest,signal);
    if(await residentGroundSignature(restored,frame)!==targetSignature)
      throw Error('The saved age policy cannot reproduce the complete candidate.');signal.throwIfAborted();
    if(targetSignature===input.sourceSignature||context(state)!==captured||residentSourceDigest(source(ground))!==beforeDigest)
      throw Error('The age-policy review changed while preparing.');
    const prepared:PreparedResidentAgePolicy=Object.freeze({kind:'ready',revision:1,sourceSignature:input.sourceSignature,targetSignature,
      burgIds:Object.freeze(burgIds),changedMembers:Object.freeze(changedMembers)});
    proofs.set(prepared,{before:ground,after,frame:structuredClone(frame),context:captured,beforeDigest,afterDigest:residentSourceDigest(source(after))});return prepared;
  }catch(e){return {kind:'refused',reason:e instanceof Error?e.message:String(e)};}
}

/** Reuse the entrance review's detailed and crowd-frame measurements for both
 * sources. Missing baked frames or source identities refuse; no guessed body
 * or blanket shrinking assumption can produce a measured proof. Callers still
 * need a fresh live capture and physical admission after this asynchronous work.
 */
export async function measureResidentAgePolicyBodies(prepared:PreparedResidentAgePolicy,batches:readonly ResidentPhysicalBatch[],
  signal:AbortSignal,progress?:(phase:'before'|'after',complete:number,total:number)=>void):Promise<MeasuredResidentAgePolicy>{
  const proof=proofs.get(prepared);if(!proof)throw Error('The age-policy preparation is unavailable.');
  const identities=identityBatches(batches),snapshot=structuredClone(batches);
  if(!matchingSources(prepared,proof,batches))
    throw Error('The body review belongs to a different resident source.');
  const {EntranceResidentMeasurements}=await import('./measureEntranceResidents');
  const measurements=new EntranceResidentMeasurements();
  const before=await measurements.measure(proof.before,snapshot,signal,(n,t)=>progress?.('before',n,t));
  const afterBatches=snapshot.map(b=>({...b,source:{...b.source,signature:prepared.targetSignature}}));
  const after=await measurements.measure(proof.after,afterBatches,signal,(n,t)=>progress?.('after',n,t));
  signal.throwIfAborted();
  if(identityBatches(batches)!==identities||residentSourceDigest(source(proof.before))!==proof.beforeDigest
    ||residentSourceDigest(source(proof.after))!==proof.afterDigest)throw Error('The source changed during body measurement.');
  const result:MeasuredResidentAgePolicy=Object.freeze({kind:'measured',memberIds:Object.freeze([...before.keys()].sort())});
  bodies.set(result,{prepared,identities,before,after});return result;
}

/** Copies let a physical admission compare both real envelopes without giving
 * its caller writable access to the private measurement authority. */
export function readResidentAgePolicyBodies(prepared:PreparedResidentAgePolicy,measured:MeasuredResidentAgePolicy,
  batches:readonly ResidentPhysicalBatch[]):{before:Map<string,ResidentEntranceEnvelope>;after:Map<string,ResidentEntranceEnvelope>}|null{
  const body=bodies.get(measured),proof=proofs.get(prepared);
  try{if(!proof||!body||body.prepared!==prepared||body.identities!==identityBatches(batches)||!matchingSources(prepared,proof,batches)
    ||residentSourceDigest(source(proof.before))!==proof.beforeDigest||residentSourceDigest(source(proof.after))!==proof.afterDigest)return null;
  }catch{return null;}
  const copy=(m:ReadonlyMap<string,ResidentEntranceEnvelope>)=>new Map([...m].map(([id,envelope])=>[id,{...envelope}]));
  return {before:copy(body.before),after:copy(body.after)};
}


/** Current mounted geometry and actor bodies come from the same scene as the
 * fresh capture. These transient readers are not serializable save authority.
 * Missing off-screen support refuses; nobody is spawned or moved for review. */
export interface ResidentAgePolicyAdmissionSample extends EntranceAdmissionSample {
  walkSurfaces:GroundWalkSurfaces;
  mountedBodies:ReadonlyMap<string,ActorBody>;
}

/** Keep exact accepted feet and original journeys while committing policy and
 * source history together. Every proposed resident envelope is the privately
 * measured candidate, with current doors, mounted support and both current and
 * proposed neighbors checked. This conservative refusal can require ordinary
 * movement to a clear stance; it never manufactures that movement itself. */
export function admitResidentAgePolicy(state:GameState,prepared:PreparedResidentAgePolicy,measured:MeasuredResidentAgePolicy,
  sample:ResidentAgePolicyAdmissionSample):{kind:'admitted';patch:Partial<GameState>;checkedIds:string[]}|{kind:'refused';reason:string}{
  try{
    const proof=proofs.get(prepared),position=state.playerGroundPos;
    if(!proof||state.phase!==GamePhase.PLAYING||state.party.length!==1||context(state)!==proof.context
      ||prepared.burgIds.some(id=>state.townSim?.[id]?.residentAgePolicyRevision!==undefined)
      ||sample.ground!==proof.before||residentSourceDigest(source(sample.ground))!==proof.beforeDigest
      ||!position||position.yM===undefined||!Array.isArray(sample.batches)||!Array.isArray(sample.bodies)
      ||![sample.sampledAtMs,sample.nowMs,sample.stillForMs].every(Number.isFinite)
      ||sample.nowMs<sample.sampledAtMs||sample.nowMs-sample.sampledAtMs>500||sample.stillForMs<1000||sample.pendingRoute
      ||!(sample.mountedBodies instanceof Map)||!sample.mountedBodies.has('player')
      ||typeof sample.walkSurfaces?.supportReadyAt!=='function'||typeof sample.walkSurfaces?.intersectsOrientedBody!=='function')
      throw Error('Age-policy admission needs the current stationary source, mounted bodies and support.');
    const models=readResidentAgePolicyBodies(prepared,measured,sample.batches);
    if(!models)throw Error('The measured age-policy proof is stale or belongs to different people.');
    // A live refusal must identify someone the reviewer can find in town.
    // Keep the household key beside the name: names and renderer slots can
    // repeat. These labels grant no authority and change no clearance rule.
    const personLabel=(id:string)=>{
      if(id==='player')return 'Player (player)';
      const matches=proof.before.rosters.flatMap(roster=>roster.occupants.filter(person=>
        `${roster.burgId}:${person.householdMemberId}`===id));
      return `${matches.length===1?matches[0].name:'Actor'} (${id})`;
    };
    let draft=state;const seen=new Set<number>();
    for(const batch of sample.batches){
      if(seen.has(batch.burgId)||!prepared.burgIds.includes(batch.burgId)||batch.source.signature!==prepared.sourceSignature)
        throw Error('The age-policy capture repeats or changes its original source.');
      seen.add(batch.burgId);const captured=admitResidentPhysicalState(draft,batch);
      if(captured.kind==='refused')throw Error('The current resident capture was refused.');
      if(captured.kind==='accepted')draft={...draft,...captured.patch};
    }
    const {layouts,...base}=proof.frame;
    const sourceFor=(burgId:number,signature:string)=>({...base,burgId,layoutRevision:layouts[burgId],signature});
    const expected=new Map<string,{xM:number;yM:number;zM:number;yawRad?:number}>([['player',{...position,yM:position.yM}]]);
    for(const id of prepared.burgIds){const town=draft.townSim[id],read=readResidentPhysicalState(town,sourceFor(id,prepared.sourceSignature));
      if(read.status==='incompatible'||town.residentPhysicalState&&!seen.has(id))throw Error('A saved town lacks its current age-source capture.');
      for(const p of read.positions)expected.set(id+':'+p.memberId,p);
    }
    if(sample.bodies.length!==expected.size||new Set(sample.bodies.map(b=>b.id)).size!==expected.size)
      throw Error('Every accepted person needs the complete candidate body measurement.');
    const samePose=(a:{xM:number;yM:number;zM:number},b:{xM:number;yM:number;zM:number})=>Math.hypot(a.xM-b.xM,a.yM-b.yM,a.zM-b.zM)<=1e-6;
    const radius=(f:ActorBody['footprint'])=>f?Math.hypot(Math.max(Math.abs(f.minXM),Math.abs(f.maxXM)),Math.max(Math.abs(f.minZM),Math.abs(f.maxZM))):NaN;
    const proposed=new Map<string,ActorBody>();
    for(const b of sample.bodies){const p=expected.get(b.id),f=b.footprint;
      if(!p||!samePose(p,b)||!Number.isFinite(b.heightM)||b.heightM<=0||!isValidGroundBodyFootprint(f)
        ||p.yawRad!==undefined&&Math.abs(Math.atan2(Math.sin(f.yawRad-p.yawRad),Math.cos(f.yawRad-p.yawRad)))>1e-6)
        throw Error(`A candidate body changes accepted feet, facing or dimensions. Person: ${personLabel(b.id)}.`);
      const model=models.after.get(b.id);
      if(b.id!=='player'&&(!model||Math.abs(model.heightM-b.heightM)>1e-8
        ||(['minXM','maxXM','minZM','maxZM'] as const).some(k=>Math.abs(model[k]-f[k])>1e-8)))
        throw Error(`A candidate body does not use its complete measured envelope. Person: ${personLabel(b.id)}.`);
      proposed.set(b.id,{...b,radiusM:radius(f)});
    }
    // The player is the actual mounted measurement. Residents outside the
    // nearby-body allocation use measured source geometry at their retained
    // feet for this query only; this creates no actor or occupancy claim.
    const player=proposed.get('player')!,mountedPlayer=sample.mountedBodies.get('player')!;
    if(!samePose(player,mountedPlayer)||player.heightM!==mountedPlayer.heightM||!mountedPlayer.footprint
      ||(['minXM','maxXM','minZM','maxZM','yawRad'] as const).some(k=>Math.abs(player.footprint![k]-mountedPlayer.footprint![k])>1e-8))
      throw Error('The player body is not the current mounted measurement.');
    const current=new Map<string,ActorBody>();
    for(const [key,body]of sample.mountedBodies){
      const id=key.startsWith('resident:')?key.slice(9):key,p=expected.get(id);
      if(![body.xM,body.yM,body.zM,body.heightM,body.radiusM,body.marginM??0].every(Number.isFinite)||body.heightM<=0||body.radiusM<0||(body.marginM??0)<0||!body.footprint||!isValidGroundBodyFootprint(body.footprint)
        ||p&&(!samePose(p,body)||p.yawRad!==undefined&&Math.abs(Math.atan2(Math.sin(body.footprint.yawRad-p.yawRad),Math.cos(body.footprint.yawRad-p.yawRad)))>1e-6))
        throw Error(`The mounted person bodies do not agree with the fresh capture. Person: ${personLabel(id)}.`);
      if(current.has(id))throw Error('The mounted body ledger repeats an identity.');current.set(id,body);
    }
    const openDoors=new Set(Object.entries(draft.townSim).flatMap(([burg,t])=>Object.entries(t.buildingDoors??{}).flatMap(([plot,doors])=>
      Object.entries(doors).filter(([,open])=>open).map(([door])=>'wf-plot-'+burg+'-'+plot+'/'+door))));
    for(const [id,body]of proposed){
      if(sample.walkSurfaces.supportReadyAt!(body.xM,body.zM)!==true
        ||!isGroundFootingSupported(proof.before,body,openDoors,sample.walkSurfaces)
        ||!isGroundBodyClear(proof.before,body,body.heightM,body.footprint!,openDoors,sample.walkSurfaces))
        throw Error(`A candidate body lacks current clear mounted support. Person: ${personLabel(id)}.`);
      for(const neighbors of [proposed,current])for(const [otherId,other]of neighbors)if(otherId!==id){
        const contact=sweepActorVolumes(body,body,body,other);
        if(!contact||contact.inside||contact.hit)throw Error(`A candidate body contacts another current or proposed person. People: ${personLabel(id)} and ${personLabel(otherId)}.`);
      }
    }
    const towns={...draft.townSim},at=new Date(state.gameTime).toISOString();
    for(const id of prepared.burgIds){const town=towns[id];towns[id]={...town,residentAgePolicyRevision:1,
      ...(town.residentPhysicalState?{residentPhysicalState:transitionResidentPhysicalSource(town,sourceFor(id,prepared.targetSignature),
        {kind:'resident-age-policy',revision:1,burgIds:[...prepared.burgIds]},at)}:{})};}
    return {kind:'admitted',patch:{townSim:towns},checkedIds:[...expected.keys()]};
  }catch(e){return {kind:'refused',reason:e instanceof Error?e.message:String(e)};}
}
