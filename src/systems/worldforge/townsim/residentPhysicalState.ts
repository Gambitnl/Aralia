/** Ordinary resident feet are saved with their existing town and household.
 * These receipts preserve observed positions and refusals; they never choose a
 * spawn, lift someone onto a bridge or authorize a room. The live movement
 * owner must supply physically accepted feet and the exact ground fingerprint.
 * This contract validates identity/source/revision, not geometry by assertion.
 * Live publication, fingerprint construction and hydration are separate joins.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/buildingEntranceAdmission.ts, components/World3D/measureEntranceResidents.ts, components/World3D/residentAgePolicyAdmission.ts, components/World3D/residentHistoricalSource.ts, components/World3D/residentWorldOwner.ts, components/World3D/retainedRoofSource.ts, components/World3D/roofHistoryAdmission.ts, components/World3D/staffWorkplaceAdmission.ts, services/saveLoad/residentPhysicalCapture.ts, state/reducers/townReducer.ts, systems/worldforge/town/observedTownSource.ts, systems/worldforge/town/townSourceCustody.ts, systems/worldforge/townsim/types.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GameState} from '@/types/state';
import type {TownSimState} from './types';
import {requireTownLayoutRevision,type TownLayoutRevision} from '../town/townLayoutRevision';
import {TERRAIN_SOURCE_REVISIONS,type TerrainSourceRevision} from '../region/terrainRevisions';
import type {ResidentStreetCursor} from '../bridge/groundAgentMotion';

export interface ResidentPhysicalSource {
  version:1;
  worldSeed:number;
  burgId:number;
  cellId:number;
  tileX:number;
  tileY:number;
  terrainRevision:TerrainSourceRevision;
  layoutRevision:TownLayoutRevision;
  artifactSeedPath:string;
  originFeet:{x:number;y:number};
  extentMetersX:number;
  extentMetersZ:number;
  /** SHA-256 of the actual support/solid source, supplied by its owner. A
   * matching format is not proof of construction or cryptographic authority. */
  signature:string;
}

export interface ResidentPhysicalPosition {
  occupantId:number;
  memberId:string;
  xM:number;
  yM:number;
  zM:number;
  yawRad:number;
  /** This person's observation time, retained when a later sparse batch only
   * sees someone else. A town-wide timestamp cannot date every saved body. */
  observedAt:string;
  /** An unseen person keeps the old observation source after an explicit
   * ground transition. Omission retains the legacy current-source meaning. */
  observedSourceSignature?:string;
  /** Omitted means unreported, never permission to assume an unblocked route. */
  blocked?:boolean;
  turnBlocked?:boolean;
  /** Same pure route-owner cursor used by both render representations. The
   * route helper must check its source and bounds before resuming; persistence
   * never advances a waypoint from the clock or infers arrival from this field. */
  streetRoute?:ResidentStreetCursor;
}

export interface ResidentPhysicalState {
  version:1;
  source:ResidentPhysicalSource;
  revision:number;
  observedAt:string;
  /** Stable household member ids; duplicate display names never share feet. */
  positions:Record<string,ResidentPhysicalPosition>;
  /** Append-only original snapshots, never another position authority. */
  sourceTransitions?:ResidentPhysicalSourceTransition[];
}

export interface ResidentPhysicalSourceTransition {
  version:1;
  cause:{kind:'building-entrance';burgId:number;plotId:number;sourcePlanSignature:string;planSignature:string}
    |{kind:'staff-workplaces';revision:1;burgIds:number[]}
    |{kind:'resident-age-policy';revision:1;burgIds:number[]}
    |{kind:'roof-history';revision:2;burgIds:number[];buildingIds:string[]};
  admittedAt:string;
  /** Prior entries remain in the outer list, avoiding nested snapshot copies. */
  previous:Omit<ResidentPhysicalState,'sourceTransitions'>;
  nextSource:ResidentPhysicalSource;
}

export interface ResidentPhysicalBatch {
  burgId:number;
  source:ResidentPhysicalSource;
  expectedRevision:number;
  observedAt:string;
  positions:ResidentPhysicalPosition[];
}

const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const integer=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n);
// Receipt version 1 deliberately names the four known recipes. A future
// generator needs an explicit contract update, not optimistic old-save reuse.
// Terrain and layout are independent clocks; their accepted versions come
// from the same readers that actually generate and restore each source.
function knownLayoutRevision(value:unknown):boolean {
  try { requireTownLayoutRevision(value); return true; } catch { return false; }
}
function validSource(s:ResidentPhysicalSource):boolean {
  return !!s&&s.version===1&&integer(s.worldSeed)&&integer(s.burgId)&&s.burgId>0
    &&integer(s.cellId)&&s.cellId>=0&&integer(s.tileX)&&integer(s.tileY)
    &&TERRAIN_SOURCE_REVISIONS.includes(s.terrainRevision)&&knownLayoutRevision(s.layoutRevision)
    &&typeof s.artifactSeedPath==='string'&&s.artifactSeedPath.length>0
    &&finite(s.originFeet?.x)&&finite(s.originFeet?.y)
    &&finite(s.extentMetersX)&&s.extentMetersX>0&&finite(s.extentMetersZ)&&s.extentMetersZ>0
    &&typeof s.signature==='string'&&/^[a-f0-9]{64}$/.test(s.signature);
}

/** Property order in a JSON save cannot change the meaning of the frame. */
export function sameResidentPhysicalSource(a:ResidentPhysicalSource,b:ResidentPhysicalSource):boolean {
  const fields=(s:ResidentPhysicalSource)=>[s.version,s.worldSeed,s.burgId,s.cellId,s.tileX,s.tileY,
    s.terrainRevision,s.layoutRevision,s.artifactSeedPath,s.originFeet.x,s.originFeet.y,
    s.extentMetersX,s.extentMetersZ,s.signature];
  return validSource(a)&&validSource(b)&&JSON.stringify(fields(a))===JSON.stringify(fields(b));
}

function validPosition(p:ResidentPhysicalPosition,s:ResidentPhysicalSource):boolean {
  return !!p&&integer(p.occupantId)&&p.occupantId>=0&&typeof p.memberId==='string'&&p.memberId.length>0
    &&[p.xM,p.yM,p.zM,p.yawRad].every(finite)&&typeof p.observedAt==='string'&&Number.isFinite(Date.parse(p.observedAt))
    &&p.xM>=0&&p.xM<=s.extentMetersX&&p.zM>=0&&p.zM<=s.extentMetersZ
    &&(p.blocked===undefined||typeof p.blocked==='boolean')
    &&(p.turnBlocked===undefined||typeof p.turnBlocked==='boolean')
    &&(p.observedSourceSignature===undefined||typeof p.observedSourceSignature==='string'
      &&/^[a-f0-9]{64}$/.test(p.observedSourceSignature))
    &&(p.streetRoute===undefined||!!p.streetRoute&&typeof p.streetRoute.sourceKey==='string'
      &&p.streetRoute.sourceKey.length>0&&integer(p.streetRoute.nextWaypointIndex)&&p.streetRoute.nextWaypointIndex>=0);
}
function copyPosition(p:ResidentPhysicalPosition):ResidentPhysicalPosition {
  return {occupantId:p.occupantId,memberId:p.memberId,xM:p.xM,yM:p.yM,zM:p.zM,yawRad:p.yawRad,observedAt:p.observedAt,
    ...(p.blocked===undefined?{}:{blocked:p.blocked}),...(p.turnBlocked===undefined?{}:{turnBlocked:p.turnBlocked}),
    ...(p.streetRoute===undefined?{}:{streetRoute:{...p.streetRoute}}),
    ...(p.observedSourceSignature===undefined?{}:{observedSourceSignature:p.observedSourceSignature})};
}
function personFor(town:TownSimState,p:ResidentPhysicalPosition){
  const people=Object.values(town.villagers).filter(v=>v.householdMemberId===p.memberId);
  return people.length===1&&people[0].occupantId===p.occupantId?people[0]:undefined;
}

/** An old observation never acquires a newer source merely because an entrance
 * is wider. Dates, accepted feet, route cursors and refusals keep their origin. */
export function residentObservationSource(p:ResidentPhysicalPosition,source:ResidentPhysicalSource):string {
  return p.observedSourceSignature??source.signature;
}
const observationValues=(p:ResidentPhysicalPosition)=>[p.occupantId,p.memberId,p.xM,p.yM,p.zM,p.yawRad,
  p.observedAt,p.blocked,p.turnBlocked,p.streetRoute];
function sameObservation(a:ResidentPhysicalPosition|undefined,b:ResidentPhysicalPosition):boolean {
  return !!a&&JSON.stringify(observationValues(a))===JSON.stringify(observationValues(b));
}
function backedObservation(p:ResidentPhysicalPosition,source:ResidentPhysicalSource,
  history:readonly ResidentPhysicalSourceTransition[]):boolean {
  const signature=residentObservationSource(p,source);
  return signature===source.signature||history.some(change=>{
    const old=change.previous.positions[p.memberId];
    return !!old&&residentObservationSource(old,change.previous.source)===signature&&sameObservation(old,p);
  });
}

/** Validate the entire linear chain before accepting any prior source. An
 * archived snapshot cannot license changed old feet, a cleared refusal or a
 * different cursor. A width-only transition cannot change terrain or frame.
 */
function validTransitionCause(cause:ResidentPhysicalSourceTransition['cause'],burgId:number):boolean {
  if(!cause)return false;
  if(cause.kind==='roof-history')return cause.revision===2&&Array.isArray(cause.burgIds)&&cause.burgIds.length>0
    &&cause.burgIds.includes(burgId)&&cause.burgIds.every((id,i)=>integer(id)&&id>0&&(i===0||id>cause.burgIds[i-1]))
    &&Array.isArray(cause.buildingIds)&&cause.buildingIds.length>0&&new Set(cause.buildingIds).size===cause.buildingIds.length
    &&cause.buildingIds.every(id=>typeof id==='string'&&/^wf-plot-\d+-\d+$/.test(id)&&cause.burgIds.includes(Number(id.split('-')[2])));
  if(cause.kind==='staff-workplaces'||cause.kind==='resident-age-policy')return cause.revision===1&&Array.isArray(cause.burgIds)&&cause.burgIds.length>0
    &&cause.burgIds.includes(burgId)&&cause.burgIds.every((id,i)=>integer(id)&&id>0&&(i===0||id>cause.burgIds[i-1]));
  return cause.kind==='building-entrance'&&integer(cause.burgId)&&cause.burgId>0&&integer(cause.plotId)&&cause.plotId>=0
    &&/^blueprint-v1:[a-z0-9]+$/.test(cause.sourcePlanSignature)&&/^blueprint-v1:[a-z0-9]+$/.test(cause.planSignature)
    &&cause.sourcePlanSignature!==cause.planSignature;
}

export function validResidentSourceHistory(saved:ResidentPhysicalState):boolean {
  if(!validSource(saved.source)||!saved.positions||Array.isArray(saved.positions)||typeof saved.positions!=='object'
    ||Object.entries(saved.positions).some(([key,p])=>!validPosition(p,saved.source)||key!==p.memberId))return false;
  const history=saved.sourceTransitions;
  if(history===undefined)return Object.values(saved.positions).every(p=>backedObservation(p,saved.source,[]));
  if(!Array.isArray(history)||!history.length)return false;
  const checked:ResidentPhysicalSourceTransition[]=[];
  for(const change of history){
    const old=change?.previous,cause=change?.cause,at=Date.parse(change?.admittedAt);
    const last=checked.at(-1);
    if(!change||change.version!==1||!old||old.version!==1||'sourceTransitions'in old
      ||!integer(old.revision)||old.revision<1||!Number.isFinite(Date.parse(old.observedAt))
      ||!Number.isFinite(at)||at<Date.parse(old.observedAt)
      ||!validTransitionCause(cause,old.source?.burgId??0)||!validSource(old.source)||!validSource(change.nextSource)
      ||old.source.signature===change.nextSource.signature
      ||!sameResidentPhysicalSource({...old.source,signature:change.nextSource.signature},change.nextSource)
      ||last&&(!sameResidentPhysicalSource(last.nextSource,old.source)||old.revision<=last.previous.revision
        ||at<Date.parse(last.admittedAt))||!old.positions||Array.isArray(old.positions)||typeof old.positions!=='object')return false;
    for(const [key,p]of Object.entries(old.positions))if(!validPosition(p,old.source)||key!==p.memberId
      ||Date.parse(p.observedAt)>Date.parse(old.observedAt)||!backedObservation(p,old.source,checked))return false;
    checked.push(change);
  }
  const last=checked.at(-1)!;
  return sameResidentPhysicalSource(last.nextSource,saved.source)&&saved.revision>last.previous.revision
    &&Date.parse(saved.observedAt)>=Date.parse(last.admittedAt)
    &&Object.values(saved.positions).every(p=>backedObservation(p,saved.source,checked));
}

/** Construct only the resident portion of an independently checked admission.
 * The caller still owes the production-ground delta, measured current bodies,
 * state freshness and an atomic building/people commit. This cannot admit a
 * campaign by itself. Original snapshots and raw route keys remain intact.
 */
export function transitionResidentPhysicalSource(town:TownSimState,nextSource:ResidentPhysicalSource,
  cause:ResidentPhysicalSourceTransition['cause'],admittedAt:string):ResidentPhysicalState {
  const saved=town.residentPhysicalState,at=Date.parse(admittedAt);
  if(!saved||readResidentPhysicalState(town,saved.source).status!=='ready'||!validSource(nextSource)
    ||saved.revision===Number.MAX_SAFE_INTEGER||!Number.isFinite(at)||at<Date.parse(saved.observedAt)
    ||sameResidentPhysicalSource(saved.source,nextSource)
    ||!sameResidentPhysicalSource({...saved.source,signature:nextSource.signature},nextSource))
    throw new Error('The resident source transition does not preserve the recorded frame.');
  const previous=structuredClone(saved);delete previous.sourceTransitions;
  const result:ResidentPhysicalState={version:1,source:structuredClone(nextSource),revision:saved.revision+1,
    observedAt:admittedAt,positions:Object.fromEntries(Object.entries(saved.positions).map(([key,p])=>[key,
      {...structuredClone(p),observedSourceSignature:residentObservationSource(p,saved.source)}])),
    sourceTransitions:[...structuredClone(saved.sourceTransitions??[]),{version:1,cause:structuredClone(cause),admittedAt,previous,nextSource:structuredClone(nextSource)}]};
  if(!validResidentSourceHistory(result))throw new Error('The resident source transition history is inconsistent.');
  return result;
}

/** A changed source is an explicit compatibility problem. The caller must not
 * convert it into "no saved position" and initialize from today's schedule. */
export function readResidentPhysicalState(town:TownSimState,source:ResidentPhysicalSource):
  {status:'absent';positions:ResidentPhysicalPosition[]}|{status:'ready';revision:number;positions:ResidentPhysicalPosition[]}
  |{status:'incompatible';reason:string} {
  if(!validSource(source)||town.burgId!==source.burgId||town.layoutRevision!==source.layoutRevision)
    return {status:'incompatible',reason:'The current resident ground source is unresolved.'};
  const saved=town.residentPhysicalState;
  if(!saved)return {status:'absent',positions:[]};
  if(saved.version!==1||!integer(saved.revision)||saved.revision<1
    ||town.burgId!==source.burgId||town.layoutRevision!==source.layoutRevision
    ||!Number.isFinite(Date.parse(saved.observedAt))||!sameResidentPhysicalSource(saved.source,source)
    ||!validResidentSourceHistory(saved))
    return {status:'incompatible',reason:'The saved resident ground source does not match.'};
  if(!saved.positions||Array.isArray(saved.positions)||typeof saved.positions!=='object')
    return {status:'incompatible',reason:'The saved resident positions are malformed.'};
  const positions:ResidentPhysicalPosition[]=[];
  for(const [key,p]of Object.entries(saved.positions)){
    if(!validPosition(p,source)||key!==p.memberId||Date.parse(p.observedAt)>Date.parse(saved.observedAt))
      return {status:'incompatible',reason:'A saved physical position is malformed.'};
    const person=personFor(town,p);
    if(!person)
      return {status:'incompatible',reason:'A saved physical position has no exact household identity.'};
    // Death retains its historical receipt in TownSim, but cannot resurrect a
    // body. Every living person keeps their own accepted position unchanged.
    if(person.diedDay===undefined)positions.push(copyPosition(p));
  }
  return {status:'ready',revision:saved.revision,positions};
}

/** The ordinary town reducer admits this patch atomically. Sparse batches
 * retain unobserved people; stale/rebound sources cannot overwrite a newer
 * receipt. No position in this function is calculated from a destination. */
export type ResidentPhysicalAdmission={kind:'refused'}|{kind:'unchanged'}|{kind:'accepted';patch:Partial<GameState>};

export function admitResidentPhysicalState(state:GameState,batch:ResidentPhysicalBatch):ResidentPhysicalAdmission {
  const town=state.townSim?.[batch.burgId],s=batch.source,feet=state.playerGroundPos;
  if(!town||!validSource(s)||town.burgId!==batch.burgId||s.burgId!==batch.burgId
    ||s.worldSeed!==state.worldSeed||s.cellId!==state.playerCell?.cellId
    ||s.tileX!==feet?.tileX||s.tileY!==feet?.tileY
    ||![feet?.xM,feet?.yM,feet?.zM].every(finite)
    ||s.terrainRevision!==state.worldforgeTerrainRevision||s.layoutRevision!==town.layoutRevision
    ||!integer(batch.expectedRevision)||batch.expectedRevision<0||batch.expectedRevision===Number.MAX_SAFE_INTEGER
    ||!Array.isArray(batch.positions)||batch.positions.length===0)return {kind:'refused'};
  const saved=town.residentPhysicalState;
  if(batch.expectedRevision!==(saved?.revision??0))return {kind:'refused'};
  if(saved&&readResidentPhysicalState(town,s).status!=='ready')return {kind:'refused'};
  const at=Date.parse(batch.observedAt),now=new Date(state.gameTime).getTime();
  if(!Number.isFinite(at)||!Number.isFinite(now)||at>now||saved&&at<Date.parse(saved.observedAt))return {kind:'refused'};
  const changes=new Map<string,ResidentPhysicalPosition>();
  for(const p of batch.positions){
    if(!validPosition(p,s)||changes.has(p.memberId))return {kind:'refused'};
    // Old observations may remain only with their exact archived and current
    // facts. A later observation cannot be rolled back to an earlier snapshot.
    if(residentObservationSource(p,s)!==s.signature){
      if(!saved||!backedObservation(p,s,saved.sourceTransitions??[])||!sameObservation(saved.positions[p.memberId],p)
        ||residentObservationSource(saved.positions[p.memberId],s)!==residentObservationSource(p,s))return {kind:'refused'};
    }else if(saved?.sourceTransitions?.length&&Date.parse(p.observedAt)<Date.parse(saved.sourceTransitions.at(-1)!.admittedAt))return {kind:'refused'};
    if(Date.parse(p.observedAt)>at||saved?.positions[p.memberId]
      &&Date.parse(p.observedAt)<Date.parse(saved.positions[p.memberId].observedAt))return {kind:'refused'};
    const person=personFor(town,p);
    if(!person||person.diedDay!==undefined)return {kind:'refused'};
    const trips=Object.values(state.worldBusinesses??{}).filter(b=>b.burgId===batch.burgId
      &&b.marketVisit&&b.marketVisit.phase!=='complete'&&b.marketVisit.holderMemberId===p.memberId);
    // The market's reducer is already the goods-trip authority. An ordinary
    // snapshot cannot acknowledge a pending/rejected step or change its goods.
    if(trips.length>1)return {kind:'refused'};
    if(trips.length){
      const business=trips[0],trip=business.marketVisit!;
      if(p.streetRoute||trip.worldSeed!==state.worldSeed||trip.ownerId!==business.ownerId
        ||trip.position?.xM!==p.xM||trip.position?.yM!==p.yM||trip.position?.zM!==p.zM
        ||trip.facingY!==undefined&&trip.facingY!==p.yawRad)return {kind:'refused'};
    }
    changes.set(p.memberId,copyPosition(p));
  }
  // Stationary observations do not churn the entire React game state just to
  // advance a timestamp. Keep the last genuine position/refusal change.
  const physicalValues=(p:ResidentPhysicalPosition|undefined)=>p&&[p.occupantId,p.memberId,p.xM,p.yM,p.zM,p.yawRad,p.blocked,p.turnBlocked,
    p.streetRoute?.sourceKey,p.streetRoute?.nextWaypointIndex,residentObservationSource(p,s)];
  if(saved&&[...changes].every(([key,p])=>JSON.stringify(physicalValues(saved.positions[key]))===JSON.stringify(physicalValues(p))))return {kind:'unchanged'};
  const residentPhysicalState:ResidentPhysicalState={version:1,source:{...s,originFeet:{...s.originFeet}},
    revision:(saved?.revision??0)+1,observedAt:new Date(at).toISOString(),
    positions:{...saved?.positions,...Object.fromEntries(changes)},
    ...(saved?.sourceTransitions?{sourceTransitions:saved.sourceTransitions}:{})};
  return {kind:'accepted',patch:{townSim:{...state.townSim,[batch.burgId]:{...town,residentPhysicalState}}}};
}

/** Reducer compatibility: refusal and a valid unchanged observation both
 * leave state alone. Save capture uses the explicit outcome to distinguish them. */
export function recordResidentPhysicalState(state:GameState,batch:ResidentPhysicalBatch):Partial<GameState> {
  const admission=admitResidentPhysicalState(state,batch);
  return admission.kind==='accepted'?admission.patch:{};
}
