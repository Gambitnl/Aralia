/** Normal saves read the mounted resident owner synchronously, then admit its
 * copied receipts through the same town rules as live state updates. Only
 * callbacks are registered here: positions stay in the generation's existing
 * ledger and the durable result stays in TownSim. This is not a position store.
 * Explicit defeat/history snapshots do not opt in to live capture.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 21:56:21
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/residentMovementEvidence.ts, components/World3D/residentWorldOwner.ts, components/debug/AgentSimDevOverlay.tsx, services/saveLoad/saveLoadCore.ts, services/saveLoad/saveStorageInit.ts
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {SaveTraceCapture} from './saveTrace';
import {admitSavedTownCapture,type SavedTownCapture} from '../../systems/worldforge/town/townSourceCustody';
import {needsHistoricalTownLoad} from '../../systems/worldforge/town/historicalTownLoadContract';
import type {ObservedTownSource} from '../../systems/worldforge/town/observedTownSource';
import type {GameState} from '../../types/state';
import {GamePhase} from '../../types/core';
import {type ResidentPhysicalBatch,type ResidentPhysicalSource,type ResidentPhysicalPosition} from '../../systems/worldforge/townsim/residentPhysicalState';
import type {TownPlan} from '../../systems/worldforge/artifacts';
import type {TownRoster} from '../../systems/worldforge/roster/types';

/** A copied diagnostic view of the mounted source, never another population
 * or position authority. Missing observations stay missing in the inspector. */
export interface ResidentTownInspection {
  source:ResidentPhysicalSource;
  plan:TownPlan;
  roster:TownRoster;
  positions:ResidentPhysicalPosition[];
}
export type ResidentSourceInspection={kind:'ready';observedAt:string;towns:ResidentTownInspection[]}
  |{kind:'unavailable';reason:string};

export interface ResidentPhysicalCaptureOwner {
  worldSeed:number;
  leaderId:string;
  /** The normal GameStore's committed state, not an uncommitted render. */
  readState:()=>GameState;
  /** Normal saves may retain their fully validated evidence in the live store.
   * Snapshot inspection and unload capture never call this publication hook. */
  retain?:(receipt:SavedTownCapture)=>void;
  capture:(state:GameState)=>{kind:'ready';batches:readonly ResidentPhysicalBatch[];townSources?:readonly ObservedTownSource[]}|{kind:'blocked';message:string};
  inspect?:(state:GameState)=>ResidentSourceInspection;
}
export class ResidentPhysicalCaptureError extends Error {}
const owners=new Map<symbol,ResidentPhysicalCaptureOwner>();

export function registerResidentPhysicalCapture(owner:ResidentPhysicalCaptureOwner):()=>void {
  if(!Number.isSafeInteger(owner.worldSeed)||!owner.leaderId||typeof owner.readState!=='function'||typeof owner.capture!=='function')
    throw new RangeError('A resident capture owner requires its campaign and committed-state reader');
  const token=Symbol('resident capture owner');
  // Campaign binding and callbacks belong to this registration. A later render
  // must use its reader/ref, or explicitly replace the registration, to rebind.
  owners.set(token,{...owner});
  // A retiring generation may remove only its registration, never a newer one.
  return ()=>{owners.delete(token);};
}

/** Developer inspection reads the same generation callback as ordinary saves,
 * but never invokes capture/admission or writes a campaign. A demo, an older
 * save or a different mounted journey cannot stand in for an unavailable town. */
export function inspectResidentPhysicalSource(requested:GameState):ResidentSourceInspection {
  if(requested.phase!==GamePhase.PLAYING)return {kind:'unavailable',reason:'Enter a rendered town to inspect its residents.'};
  const matches=[...owners.values()].filter(owner=>owner.worldSeed===requested.worldSeed&&owner.leaderId===requested.party?.[0]?.id);
  if(matches.length!==1)return {kind:'unavailable',reason:matches.length
    ?'More than one resident source is mounted. The current town is unverified.'
    :'No resident source is mounted. Enter the town in 3D first.'};
  const owner=matches[0],current=owner.readState();
  if(current.worldSeed!==requested.worldSeed||current.party?.[0]?.id!==requested.party?.[0]?.id
    ||current.phase!==requested.phase||current.playerCell?.cellId!==requested.playerCell?.cellId
    ||current.worldforgeTerrainRevision!==requested.worldforgeTerrainRevision)
    return {kind:'unavailable',reason:'The active journey changed. Reopen the resident inspector.'};
  return owner.inspect?.(current)??{kind:'unavailable',reason:'This mounted view does not expose resident observations.'};
}

function requireHistoricalTownFeet(state:GameState):void {
  const feet=state.playerGroundPos;
  if (state.party.length && feet && feet.tileX===state.playerCell?.cellId && feet.tileY===0
    && Number.isFinite(feet.xM) && Number.isFinite(feet.yM) && Number.isFinite(feet.zM)) return;
  if (needsHistoricalTownLoad(state)) {
    throw new ResidentPhysicalCaptureError('The party position is waiting for the town ground. Your previous save was kept.');
  }
}

/** Called only for an explicitly requested normal live save, BEFORE an await.
 * A stale UI closure can use the latest committed campaign; a different phase,
 * duplicate owner or refused source cannot quietly overwrite the previous save.
 * Each admitted batch is copied before storage or later actor frames can run. */
export function captureResidentPhysicalGameState(requested:GameState,retainInLiveState=false,
  observeCapture?:(kind:SaveTraceCapture)=>void):GameState {
  const leaderId=requested.party?.[0]?.id;
  const matches=[...owners.values()].filter(owner=>owner.worldSeed===requested.worldSeed&&owner.leaderId===leaderId);
  if(!matches.length){
    requireHistoricalTownFeet(requested);
    try{observeCapture?.('no-owner');}catch{/* Optional diagnostics never affect capture. */}
    return requested;
  }
  if(matches.length!==1)throw new ResidentPhysicalCaptureError('The current world has conflicting resident sources. Your previous save was kept.');
  const owner=matches[0],current=owner.readState();
  if(current.worldSeed!==owner.worldSeed||current.party?.[0]?.id!==owner.leaderId||current.phase!==requested.phase)
    throw new ResidentPhysicalCaptureError('The active journey changed before it could be saved. Your previous save was kept.');
  requireHistoricalTownFeet(current);
  const snapshot=owner.capture(current);
  if(snapshot.kind==='blocked')throw new ResidentPhysicalCaptureError(snapshot.message);
  if(snapshot.kind!=='ready'||!Array.isArray(snapshot.batches))
    throw new ResidentPhysicalCaptureError('Resident positions could not be captured. Your previous save was kept.');
  // Both the serialized snapshot and live publication use the same atomic
  // custody rules. A later map save must not forget the first observed town.
  const receipt:SavedTownCapture={worldSeed:current.worldSeed,leaderId:leaderId!,
    batches:snapshot.batches,...(snapshot.townSources?{townSources:snapshot.townSources}:{})};
  try{
    const captured=admitSavedTownCapture(current,receipt);
    // Publication precedes storage's first await, so it cannot overwrite a
    // newer journey after an asynchronous write. If storage fails, the live
    // observation remains accepted; the previous stored slot remains intact.
    if(retainInLiveState)owner.retain?.(structuredClone(receipt));
    if(observeCapture)try{
      const sources=receipt.townSources;
      observeCapture(sources?.length ? (sources.some(source=>current.townSim?.[source.burgId]?.observedTownSource===undefined)
        ? 'first-source':'retained-source') : receipt.batches.length ? 'physical-only':'ready-empty');
    }catch{/* Optional diagnostics never affect capture. */}
    return captured;
  }catch(error){
    throw new ResidentPhysicalCaptureError((error instanceof Error?error.message:'Town source could not be retained.')+' Your previous save was kept.');
  }
}
