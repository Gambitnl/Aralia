/** Replace only removed roof-history dressing through the existing physical
 * source history. Preparation reproduces both complete worker worlds; the
 * reducer then checks current receipts and measured bodies in one transaction.
 * This grants no movement, attendance, goods, time or building renovation.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: components/World3D/useRoofHistoryAdmission.ts, state/reducers/townReducer.ts
 * Imports: 11 files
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
import {checkBuildingReplacementClearance} from '@/systems/world3d/buildingReplacementClearance';
import {admitResidentPhysicalState,readResidentPhysicalState,transitionResidentPhysicalSource,
  type ResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import {residentSourceDigest} from './residentSourceDigest';
import type {WorldGenRequest} from './worldGenCore';
import type {EntranceAdmissionSample} from './buildingEntranceAdmission';

type Frame=Parameters<typeof import('./residentWorldOwner').residentGroundSignature>[1];
export interface PreparedRoofHistory {
  readonly kind:'ready';readonly sourceSignature:string;readonly targetSignature:string;
  readonly burgIds:readonly number[];readonly buildingIds:readonly string[];readonly removed:number;
}
export type RoofHistoryAdmissionSample=EntranceAdmissionSample;
interface Proof {before:GroundWorld;after:GroundWorld;frame:Frame;context:string;structure:string}
const proofs=new WeakMap<PreparedRoofHistory,Proof>();
function context(s:GameState){return JSON.stringify([s.worldSeed,s.worldforgeTerrainRevision,s.playerCell?.cellId,
  s.playerGroundPos?.tileX,s.playerGroundPos?.tileY,s.party,s.entry3DAnchor,s.atlasGroundAddress,s.worldforgeDeltas,
  s.worldBusinesses,getGameDay(s.gameTime),Object.entries(s.townSim??{}).map(([id,t])=>
    [id,t.layoutRevision,t.staffOccupancyRevision,t.residentAgePolicyRevision,t.villagers,t.shops,t.buildingEvents,t.buildingSources,t.buildingDoors])]);}
function sourceData(g:GroundWorld){
  const {hostiles,hiddenSites,dungeonEntrances,occupants,...rest}=g;
  return {...rest,buildings:g.buildings.map(b=>({...b,parts:b.parts.filter(p=>p.tag!=='occupant')}))};
}
function withoutHistory(g:GroundWorld){return {...sourceData(g),buildings:g.buildings.map(b=>({...b,
  parts:b.parts.filter(p=>p.tag!=='occupant'&&p.tag!=='building-history')}))};}
function sourceFor(frame:Frame,burgId:number,signature:string):ResidentPhysicalSource{
  const {layouts,...base}=frame;return {...base,burgId,layoutRevision:layouts[burgId],signature};
}

/** A private preparation is not serializable authority. A worker/runtime that
 * cannot reproduce the retained original refuses; it never retags that source.
 */
export async function prepareRoofHistory(input:{state:GameState;ground:GroundWorld;frame:Frame;
  sourceSignature:string;request:WorldGenRequest},options:{signal?:AbortSignal;
    generate?:(request:WorldGenRequest,signal:AbortSignal)=>Promise<GroundWorld>}={}):Promise<
      PreparedRoofHistory|{kind:'refused';reason:string}>{
  try{
    const {state,ground,frame}=input,burgIds=Object.keys(frame.layouts).map(Number).sort((a,b)=>a-b);
    if(state.phase!==GamePhase.PLAYING||state.party.length!==1||!burgIds.length
      ||burgIds.some(id=>!state.townSim?.[id])||!burgIds.some(id=>state.townSim[id].residentPhysicalState)
      ||JSON.stringify(burgIds)!==JSON.stringify(ground.rosters.map(r=>r.burgId).sort((a,b)=>a-b))
      ||input.request.roofHistoryRevision!==1||input.request.retainedResidentSources!==undefined
      ||frame.worldSeed!==state.worldSeed||frame.cellId!==state.playerCell?.cellId
      ||frame.tileX!==state.playerGroundPos?.tileX||frame.tileY!==state.playerGroundPos?.tileY
      ||frame.terrainRevision!==state.worldforgeTerrainRevision)
      throw Error('The original roof source is not current.');
    if(Object.values(state.worldBusinesses??{}).some(b=>burgIds.includes(b.burgId??-1)
      &&b.marketVisit&&b.marketVisit.phase!=='complete'))throw Error('Wait for the current market goods visit to finish.');
    const captured=context(state),signal=options.signal??AbortSignal.timeout(120000);
    const [{residentGroundSignature},{loadCompleteGroundWorld}]=await Promise.all([
      import('./residentWorldOwner'),import('./createWorldGenClient')]);
    const generate=options.generate??((r:WorldGenRequest,s:AbortSignal)=>loadCompleteGroundWorld(r,undefined,{signal:s}));
    signal.throwIfAborted();
    if(await residentGroundSignature(ground,frame)!==input.sourceSignature)throw Error('The mounted roof source is not the accepted original.');
    const request=structuredClone(input.request),baseline=await generate(request,signal);
    if(await residentGroundSignature(baseline,frame)!==input.sourceSignature)throw Error('The worker cannot reproduce the original roof source.');
    const candidate=await generate({...request,roofHistoryRevision:2},signal);
    if(residentSourceDigest(withoutHistory(baseline))!==residentSourceDigest(withoutHistory(candidate)))
      throw Error('The roof candidate changes more than history dressing.');
    let removed=0;const buildingIds:string[]=[];
    const buildings=ground.buildings.map(original=>{
      const next=candidate.buildings.find(b=>b.id===original.id);
      if(!next)throw Error('A building identity disappeared.');
      const history=next.parts.filter(p=>p.tag==='building-history');let index=0;
      // Keep original objects and order. The corrected sequence must be a
      // deletion-only subsequence, so no new collision or furniture is hidden
      // behind this repair and semantic interaction keys remain untouched.
      const parts=original.parts.filter(part=>{
        if(part.tag!=='building-history')return true;
        if(index<history.length&&residentSourceDigest(part)===residentSourceDigest(history[index])){index++;return true;}
        // Dressing is normally ignored by collision extraction. Conflicting
        // support or interaction declarations therefore need an explicit raw
        // check; that classification must not excuse deleting a floor or door.
        if(part.walkSurface||part.stairSolid||part.furnishing||part.door)
          throw Error('The roof history carries a support or interaction declaration.');
        if(part.historyKind!=='sagging-ridge'&&part.historyKind!=='ruin-sag')
          throw Error('The roof repair would remove unrelated building history.');
        return false;
      });
      if(index!==history.length)throw Error('The roof candidate adds or modifies history geometry.');
      if(parts.length===original.parts.length)return original;
      if(!/^wf-plot-\d+-\d+$/.test(original.id))throw Error('The changed roof has no canonical building identity.');
      removed+=original.parts.length-parts.length;buildingIds.push(original.id);return {...original,parts};
    });
    const after={...ground,buildings},targetSignature=await residentGroundSignature(candidate,frame);
    if(!removed||targetSignature===input.sourceSignature||await residentGroundSignature(after,frame)!==targetSignature)
      throw Error('The complete roof candidate is not the reviewed deletion-only projection.');
    signal.throwIfAborted();
    const prepared:PreparedRoofHistory=Object.freeze({kind:'ready',sourceSignature:input.sourceSignature,targetSignature,
      burgIds:Object.freeze(burgIds),buildingIds:Object.freeze(buildingIds),removed});
    proofs.set(prepared,{before:ground,after,frame:structuredClone(frame),context:captured,structure:residentSourceDigest(sourceData(ground))});
    return prepared;
  }catch(error){return {kind:'refused',reason:error instanceof Error?error.message:String(error)};}
}

/** Repeated reducer evaluation stays pure. Only a fresh physical capture can
 * append the explicit history; a refusal returns no partial capture or patch.
 */
export function admitRoofHistory(state:GameState,prepared:PreparedRoofHistory,sample:RoofHistoryAdmissionSample):
  {kind:'admitted';patch:Partial<GameState>;checkedIds:string[]}|{kind:'refused';reason:string}{
  try{
    const proof=proofs.get(prepared),position=state.playerGroundPos;
    if(!proof||state.phase!==GamePhase.PLAYING||state.party.length!==1||context(state)!==proof.context
      ||sample.ground!==proof.before||residentSourceDigest(sourceData(sample.ground))!==proof.structure
      ||!position||position.yM===undefined||!Array.isArray(sample.batches)||!Array.isArray(sample.bodies)
      ||![sample.sampledAtMs,sample.nowMs,sample.stillForMs].every(Number.isFinite)
      ||sample.nowMs<sample.sampledAtMs||sample.nowMs-sample.sampledAtMs>500||sample.stillForMs<1000||sample.pendingRoute)
      throw Error('The roof repair needs a current, stationary source/body sample.');
    let draft=state;const seen=new Set<number>();
    for(const batch of sample.batches){
      if(seen.has(batch.burgId)||!prepared.burgIds.includes(batch.burgId)||batch.source.signature!==prepared.sourceSignature)
        throw Error('The roof capture repeats or changes its original source.');
      seen.add(batch.burgId);const captured=admitResidentPhysicalState(draft,batch);
      if(captured.kind==='refused')throw Error('The current resident capture was refused.');
      if(captured.kind==='accepted')draft={...draft,...captured.patch};
    }
    const expected=new Map<string,{xM:number;yM:number;zM:number;yawRad?:number}>([['player',{...position,yM:position.yM}]]);
    for(const id of prepared.burgIds){
      const town=draft.townSim[id],read=readResidentPhysicalState(town,sourceFor(proof.frame,id,prepared.sourceSignature));
      if(read.status==='incompatible'||town.residentPhysicalState&&!seen.has(id))throw Error('A saved town lacks its current roof-source capture.');
      for(const p of read.positions)expected.set(`${id}:${p.memberId}`,p);
    }
    if(sample.bodies.length!==expected.size||new Set(sample.bodies.map(b=>b.id)).size!==expected.size
      ||sample.bodies.some(b=>{const p=expected.get(b.id);return !p||Math.hypot(b.xM-p.xM,b.yM-p.yM,b.zM-p.zM)>1e-6
        ||p.yawRad!==undefined&&Math.abs(Math.atan2(Math.sin(b.footprint.yawRad-p.yawRad),Math.cos(b.footprint.yawRad-p.yawRad)))>1e-6;}))
      throw Error('Every accepted person needs an exact current measured pose.');
    const openDoors=new Set(Object.entries(draft.townSim).flatMap(([burg,t])=>Object.entries(t.buildingDoors??{}).flatMap(([plot,doors])=>
      Object.entries(doors).filter(([,open])=>open).map(([door])=>`wf-plot-${burg}-${plot}/${door}`))));
    for(const buildingId of prepared.buildingIds){
      const after={...proof.before,buildings:proof.before.buildings.map(b=>b.id===buildingId?proof.after.buildings.find(n=>n.id===buildingId)!:b)};
      const clearance=checkBuildingReplacementClearance({before:proof.before,after,buildingId,openDoors,
        requiredIds:[...expected.keys()],bodies:sample.bodies});
      if(!clearance.ok)throw Error(`The roof repair changes occupied or unqualified support: ${clearance.reason}.`);
    }
    const towns={...draft.townSim},at=new Date(state.gameTime).toISOString();
    for(const id of prepared.burgIds)if(towns[id].residentPhysicalState)towns[id]={...towns[id],residentPhysicalState:
      transitionResidentPhysicalSource(towns[id],sourceFor(proof.frame,id,prepared.targetSignature),
        {kind:'roof-history',revision:2,burgIds:[...prepared.burgIds],buildingIds:[...prepared.buildingIds]},at)};
    return {kind:'admitted',patch:{townSim:towns},checkedIds:[...expected.keys()]};
  }catch(error){return {kind:'refused',reason:error instanceof Error?error.message:String(error)};}
}
