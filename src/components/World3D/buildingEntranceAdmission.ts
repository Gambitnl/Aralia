/** Prepare a wider entrance through the existing production worker, then join
 * its building and resident source changes in one current-state transaction.
 * The preparation is temporary geometry evidence, never a saved position or
 * task store. A serialized or fabricated preparation cannot admit a building.
 * Goods, rooms, ownership, door state and accepted feet remain with TownSim.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: components/World3D/residentAgePolicyAdmission.ts, components/World3D/roofHistoryAdmission.ts, components/World3D/useBuildingEntranceReview.ts, state/reducers/townReducer.ts
 * Imports: 14 files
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
import {buildingPlanSignature,readObservedBuildingSource} from '@/systems/worldforge/interior/buildingSource';
import {freezeBuildingEntranceRevision} from '@/systems/worldforge/interior/buildingEntranceRevision';
import type {BuildingEntranceProposal} from '@/systems/worldforge/interior/buildingEntrance';
import {outsideLayoutRepairEnvelope} from '@/systems/worldforge/interior/buildingLayoutRepair';
import {checkBuildingReplacementClearance,type AcceptedBuildingBody} from '@/systems/world3d/buildingReplacementClearance';
import {admitResidentPhysicalState,readResidentPhysicalState,transitionResidentPhysicalSource,
  type ResidentPhysicalBatch,type ResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import {doorBodyClearance} from './doorBodyClearance';

type Frame=Parameters<typeof import('./residentWorldOwner').residentGroundSignature>[1];
export interface PreparedBuildingEntrance {
  kind:'ready';burgId:number;plotId:number;buildingId:string;
  sourceSignature:string;targetSignature:string;widthFt:number;
}
interface Preparation {
  before:GroundWorld;after:GroundWorld;frame:Frame;proposal:BuildingEntranceProposal;context:string;
}
// Weak ownership makes completed/abandoned worker worlds collectible. Only the
// actual asynchronous preflight can create an entry; no save contains this map.
const preparations=new WeakMap<PreparedBuildingEntrance,Preparation>();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function context(state:GameState):string {
  return JSON.stringify([state.worldSeed,state.worldforgeTerrainRevision,state.playerCell?.cellId,
    state.party.map(p=>p.id),state.entry3DAnchor,state.atlasGroundAddress,state.worldforgeDeltas,state.worldBusinesses,getGameDay(state.gameTime),
    Object.entries(state.townSim??{}).map(([id,t])=>[id,t.layoutRevision,t.residentAgePolicyRevision,t.villagers,t.shops,t.buildingEvents,t.buildingSources])]);
}
function sourceFor(frame:Frame,burgId:number,signature:string):ResidentPhysicalSource {
  const {layouts,...base}=frame;
  return {...base,burgId,layoutRevision:layouts[burgId],signature};
}

/** Reproduce the original first. A different worker/runtime is a refusal, not
 * permission to relabel a saved fingerprint. Then prove that the full candidate
 * differs only in the selected building's parts and blueprint signature.
 */
export async function prepareBuildingEntrance(input:{state:GameState;ground:GroundWorld;frame:Frame;
  sourceSignature:string;burgId:number;plotId:number;request:WorldGenRequest;proposal:BuildingEntranceProposal},
  options:{signal?:AbortSignal;generate?:(request:WorldGenRequest,signal:AbortSignal)=>Promise<GroundWorld>}={}):Promise<
    PreparedBuildingEntrance|{kind:'refused';reason:string}> {
  const {state,ground,frame,burgId,plotId,proposal}=input,source=state.townSim?.[burgId]?.buildingSources?.[plotId];
  const refuse=(reason:string)=>({kind:'refused' as const,reason});
  if(!source||source.entranceRevision||!state.playerGroundPos||state.playerGroundPos.yM===undefined
    ||frame.worldSeed!==state.worldSeed||frame.cellId!==state.playerCell?.cellId
    ||frame.terrainRevision!==state.worldforgeTerrainRevision||frame.tileX!==state.playerGroundPos.tileX||frame.tileY!==state.playerGroundPos.tileY
    ||!same(input.request.buildingSources?.[burgId]?.[plotId],source))return refuse('The original building/source request is no longer current.');
  const capturedContext=context(state),signal=options.signal??AbortSignal.timeout(120000);
  try{
    signal.throwIfAborted();
    // The root reducer imports the synchronous gate. Keep worker construction
    // and its full generation graph lazy until someone requests a preflight.
    const [{residentGroundSignature},{loadCompleteGroundWorld}]=await Promise.all([
      import('./residentWorldOwner'),import('./createWorldGenClient')]);
    const generate=options.generate??((request:WorldGenRequest,signal:AbortSignal)=>loadCompleteGroundWorld(request,undefined,{signal}));
    const foundation=readObservedBuildingSource({worldSeed:state.worldSeed!,burgId,source},plotId,state.townSim[burgId].buildingEvents?.[plotId]).plan;
    if(proposal.sourcePlanSignature!==buildingPlanSignature(foundation))return refuse('The entrance proposal belongs to a different foundation.');
    const revision=freezeBuildingEntranceRevision(foundation,proposal,new Date(state.gameTime).toISOString(),{...state.playerGroundPos,yM:state.playerGroundPos.yM});
    const beforeSignature=await residentGroundSignature(ground,frame);
    if(beforeSignature!==input.sourceSignature)return refuse('The mounted ground does not match the accepted resident source.');
    // JSON preserves the original history payload order used by blueprint-v1.
    const request=JSON.parse(JSON.stringify(input.request)) as WorldGenRequest;
    const baseline=await generate(request,signal);
    if(await residentGroundSignature(baseline,frame)!==beforeSignature)return refuse('The production worker does not reproduce the original ground.');
    const candidateRequest=JSON.parse(JSON.stringify(request)) as WorldGenRequest;
    candidateRequest.buildingSources![burgId][plotId]={...candidateRequest.buildingSources![burgId][plotId],entranceRevision:revision};
    const candidate=await generate(candidateRequest,signal),buildingId=`wf-plot-${burgId}-${plotId}`;
    const original=ground.buildings.filter(b=>b.id===buildingId),next=candidate.buildings.filter(b=>b.id===buildingId);
    if(original.length!==1||next.length!==1||original[0].blueprintSignature!==proposal.sourcePlanSignature
      ||next[0].blueprintSignature!==proposal.planSignature)return refuse('The candidate did not retain the selected building identity.');
    const after={...ground,buildings:ground.buildings.map(b=>b.id===buildingId
      ?{...b,parts:next[0].parts,blueprintSignature:next[0].blueprintSignature}:b)};
    const targetSignature=await residentGroundSignature(candidate,frame);
    if(targetSignature===beforeSignature||await residentGroundSignature(after,frame)!==targetSignature)
      return refuse('The production candidate changes more than the reviewed entrance.');
    signal.throwIfAborted();
    const prepared:PreparedBuildingEntrance=Object.freeze({kind:'ready',burgId,plotId,buildingId,
      sourceSignature:beforeSignature,targetSignature,widthFt:revision.entrance.widthFt});
    preparations.set(prepared,{before:ground,after,frame:structuredClone(frame),proposal:structuredClone(proposal),context:capturedContext});
    return prepared;
  }catch(error){return refuse(error instanceof Error?error.message:'The entrance source preflight failed.');}
}

export interface EntranceAdmissionSample {
  ground:GroundWorld;batches:readonly ResidentPhysicalBatch[];bodies:readonly AcceptedBuildingBody[];
  sampledAtMs:number;nowMs:number;stillForMs:number;pendingRoute:boolean;
}
export type BuildingEntranceAdmission={kind:'refused';reason:string}|{kind:'admitted';patch:Partial<GameState>;checkedIds:string[]};

/** The normal reducer calls this synchronously with the current source owner's
 * capture and body sample. A stale/refused batch cannot partially publish new
 * feet. All source/history/body checks precede the single resulting town patch.
 */
export function admitBuildingEntrance(state:GameState,prepared:PreparedBuildingEntrance,sample:EntranceAdmissionSample):BuildingEntranceAdmission {
  const proof=preparations.get(prepared),refuse=(reason:string):BuildingEntranceAdmission=>({kind:'refused',reason});
  const source=state.townSim?.[prepared.burgId]?.buildingSources?.[prepared.plotId],position=state.playerGroundPos;
  if(!proof||proof.before!==sample.ground||state.phase!==GamePhase.PLAYING||state.party.length!==1
    ||context(state)!==proof.context||!source||source.entranceRevision||!position||position.yM===undefined
    ||!Array.isArray(sample.batches)||!Array.isArray(sample.bodies)||![sample.sampledAtMs,sample.nowMs,sample.stillForMs].every(Number.isFinite)
    ||sample.nowMs<sample.sampledAtMs||sample.nowMs-sample.sampledAtMs>500||sample.stillForMs<1000||sample.pendingRoute)
    return refuse('The entrance needs a current, stationary outside source/body sample.');
  let draft=state;
  const batches=new Set<number>();
  for(const batch of sample.batches){
    if(batches.has(batch.burgId)||!Object.hasOwn(proof.frame.layouts,batch.burgId)||batch.source.signature!==prepared.sourceSignature)
      return refuse('The resident capture does not belong to this original ground.');
    batches.add(batch.burgId);
    const captured=admitResidentPhysicalState(draft,batch);
    if(captured.kind==='refused')return refuse('The accepted residents changed before entrance admission.');
    if(captured.kind==='accepted')draft={...draft,...captured.patch};
  }
  try{
    const plan=readObservedBuildingSource({worldSeed:state.worldSeed!,burgId:prepared.burgId,source},prepared.plotId,
      state.townSim[prepared.burgId].buildingEvents?.[prepared.plotId]).plan;
    if(!outsideLayoutRepairEnvelope(plan,source.site,position))return refuse('Leave the whole building envelope before applying its entrance revision.');
    const expected=new Map<string,{xM:number;yM:number;zM:number;yawRad?:number}>([['player',{...position,yM:position.yM}]]);
    const affected:number[]=[];
    for(const id of Object.keys(proof.frame.layouts).map(Number)){
      const town=draft.townSim?.[id];if(!town)return refuse('A mounted town source is unregistered.');
      const read=readResidentPhysicalState(town,sourceFor(proof.frame,id,prepared.sourceSignature));
      if(read.status==='incompatible')return refuse(read.reason);
      if(town.residentPhysicalState)affected.push(id);
      for(const p of read.positions)expected.set(`${id}:${p.memberId}`,p);
    }
    if(sample.bodies.length!==expected.size||new Set(sample.bodies.map(b=>b.id)).size!==expected.size
      ||sample.bodies.some(b=>{const p=expected.get(b.id);return !p||Math.hypot(b.xM-p.xM,b.yM-p.yM,b.zM-p.zM)>1e-6
        ||p.yawRad!==undefined&&Math.abs(Math.atan2(Math.sin(b.footprint.yawRad-p.yawRad),Math.cos(b.footprint.yawRad-p.yawRad)))>1e-6;}))
      return refuse('Every current accepted body needs its own exact measured pose.');
    const player=sample.bodies.find(b=>b.id==='player')!,requirements=proof.proposal.openingRequirements;
    if(player.footprint.maxXM-player.footprint.minXM+requirements.sideClearanceM*2>prepared.widthFt*.3048+1e-8
      ||player.heightM+requirements.headClearanceM>proof.proposal.requiredHeightM+1e-8)
      return refuse('The current player body no longer fits the reviewed opening.');
    const open=new Set(Object.entries(draft.townSim??{}).flatMap(([burg,t])=>Object.entries(t.buildingDoors??{}).flatMap(([plot,doors])=>
      Object.entries(doors).filter(([,value])=>value).map(([door])=>`wf-plot-${burg}-${plot}/${door}`))));
    const next=proof.after.buildings.find(b=>b.id===prepared.buildingId)!,leaf=next.parts.filter(p=>p.door?.level===proof.proposal.entrance.level
      &&p.door.index===proof.proposal.entrance.doorIndex);
    if(leaf.length!==1)return refuse('The original leaf identity is ambiguous.');
    const doorKey=`${prepared.buildingId}/${leaf[0].door!.id}`;
    for(const opened of [false,true]){
      const doors=new Set(open);if(opened)doors.add(doorKey);else doors.delete(doorKey);
      const clearance=checkBuildingReplacementClearance({before:proof.before,after:proof.after,buildingId:prepared.buildingId,
        openDoors:doors,requiredIds:[...expected.keys()],bodies:sample.bodies});
      if(!clearance.ok)return refuse(`The entrance adds occupied or unqualified collision: ${clearance.reason}.`);
    }
    const bodies=new Map(sample.bodies.map(b=>[b.id,{...b,radiusM:Math.hypot(Math.max(Math.abs(b.footprint.minXM),Math.abs(b.footprint.maxXM)),
      Math.max(Math.abs(b.footprint.minZM),Math.abs(b.footprint.maxZM)))}]));
    const sweep=doorBodyClearance(leaf[0],{groupX:source.site.xM,groupZ:source.site.zM,...source.site},bodies);
    if(!sweep.valid||sweep.blockers.length)return refuse('The reviewed leaf cannot sweep clear of the current bodies.');
    const revision=freezeBuildingEntranceRevision(plan,proof.proposal,new Date(state.gameTime).toISOString(),{...position,yM:position.yM});
    const towns={...draft.townSim};
    for(const id of affected)towns[id]={...towns[id],residentPhysicalState:transitionResidentPhysicalSource(towns[id],
      sourceFor(proof.frame,id,prepared.targetSignature),{kind:'building-entrance',burgId:prepared.burgId,plotId:prepared.plotId,
        sourcePlanSignature:revision.sourceSignature,planSignature:revision.planSignature},revision.admittedAt)};
    towns[prepared.burgId]={...towns[prepared.burgId],buildingSources:{...towns[prepared.burgId].buildingSources,
      [prepared.plotId]:{...source,entranceRevision:revision}}};
    return {kind:'admitted',patch:{townSim:towns},checkedIds:[...expected.keys()]};
  }catch(error){return refuse(error instanceof Error?error.message:'The entrance admission could not preserve the saved sources.');}
}
