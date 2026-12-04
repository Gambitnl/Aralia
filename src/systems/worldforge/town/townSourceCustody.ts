/** Admit a producer's first observed town only at the existing normal-save
 * boundary. TownSim owns the observation; this module neither regenerates a
 * town nor changes people, knowledge, time, resources or accepted party feet. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 21:56:21
 * Dependents: services/saveLoad/residentPhysicalCapture.ts, state/reducers/townReducer.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GameState} from '../../../types/state';
import type {ResidentPhysicalBatch} from '../townsim/residentPhysicalState';
import {admitResidentPhysicalState,readResidentPhysicalState,sameResidentPhysicalSource} from '../townsim/residentPhysicalState';
import {readObservedTownSourceSync,type ObservedTownSource} from './observedTownSource';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';

/** A normal save publishes only its admitted physical evidence, never a whole
 * old GameState. The reducer rechecks the journey and all sources atomically. */
export interface SavedTownCapture {
  worldSeed:number;
  leaderId:string;
  batches:readonly ResidentPhysicalBatch[];
  townSources?:readonly ObservedTownSource[];
}

export function admitSavedTownCapture(state:GameState,receipt:SavedTownCapture):GameState {
  if(state.worldSeed!==receipt.worldSeed||state.party?.[0]?.id!==receipt.leaderId)
    throw Error('The resident capture belongs to a different journey.');
  let captured=state;
  for(const batch of receipt.batches){
    const admission=admitResidentPhysicalState(captured,batch);
    if(admission.kind==='refused')throw Error('Resident positions no longer match the journey.');
    if(admission.kind==='accepted')captured={...captured,...admission.patch};
  }
  return receipt.townSources?retainObservedTownSources(captured,receipt.townSources,receipt.batches):captured;
}

/** React may process a newer resident publication before the save's action.
 * Keep those newer poses when the exact source is already admitted. Only a
 * missing physical record needs the save's original guarded batch admission.
 * No source change is authorized by this path. */
export function retainSavedTownCapture(state:GameState,receipt:SavedTownCapture):GameState {
  if(state.worldSeed!==receipt.worldSeed||state.party?.[0]?.id!==receipt.leaderId)
    throw Error('The resident capture belongs to a different journey.');
  if(!receipt.townSources?.length)return state;
  let retained=state;
  for(const batch of receipt.batches){
    const town=retained.townSim?.[batch.burgId];
    if(town?.residentPhysicalState){
      if(readResidentPhysicalState(town,batch.source).status!=='ready')
        throw Error('The running town no longer has the saved physical source.');
    }else{
      const admission=admitResidentPhysicalState(retained,batch);
      if(admission.kind==='refused')throw Error('Resident positions no longer match the journey.');
      if(admission.kind==='accepted')retained={...retained,...admission.patch};
    }
  }
  return retainObservedTownSources(retained,receipt.townSources,receipt.batches);
}

/** Every observation must join a batch already admitted by the normal resident
 * save rules. A seal alone cannot authorize attaching geography to a journey. */
export function retainObservedTownSources(state:GameState,observations:readonly ObservedTownSource[],
  batches:readonly ResidentPhysicalBatch[]):GameState {
  let retained=state;
  const seen=new Set<number>();
  for(const observation of observations){
    const town=retained.townSim?.[observation?.burgId],feet=retained.playerGroundPos;
    if(!town||seen.has(observation.burgId))throw Error('The town observation has no unique saved town.');
    seen.add(observation.burgId);
    const read=readObservedTownSourceSync(observation,{worldSeed:state.worldSeed,burgId:town.burgId,
      layoutRevision:town.layoutRevision!});
    if(read.status!=='ready')throw Error('The observed town source is invalid.');
    const source=read.source,physical=source.physicalSource;
    const batch=batches.filter(batch=>batch.burgId===town.burgId);
    if(batch.length!==1||!sameResidentPhysicalSource(batch[0].source,physical)
      ||!town.residentPhysicalState||!sameResidentPhysicalSource(town.residentPhysicalState.source,physical)
      ||physical.cellId!==state.playerCell?.cellId||physical.tileX!==feet?.tileX||physical.tileY!==feet?.tileY
      ||physical.terrainRevision!==state.worldforgeTerrainRevision
      ||Date.parse(source.observedAt)>new Date(state.gameTime).getTime())
      throw Error('The town observation does not belong to this admitted resident source.');
    if(town.observedTownSource!==undefined){
      const existing=readObservedTownSourceSync(town.observedTownSource,source);
      // A new window or observation date cannot replace the original receipt.
      // It may reuse its exact town facts. Genuine relayout needs a separately
      // admitted compatibility policy, never a first-observation overwrite.
      if(existing.status!=='ready'||existing.source.normalizedSignature!==source.normalizedSignature
        ||existing.source.adaptedSignature!==source.adaptedSignature
        ||residentSourceDigest(existing.source.site)!==residentSourceDigest(source.site))
        throw Error('The retained town geometry conflicts with this generation. The original source was preserved.');
      continue;
    }
    retained={...retained,townSim:{...retained.townSim,[town.burgId]:{...town,observedTownSource:source}}};
  }
  return retained;
}
