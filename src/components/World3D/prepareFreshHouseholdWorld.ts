/** Prepare a complete NEW household candidate away from the input/render
 * thread. Reuse the normal world-generation worker and shared one-shot cleanup;
 * completion returns detached data only. It never mounts, admits or saves it.
 * An abort terminates the expensive preparation; refusal/error has no fallback.
 * Worker result cloning still has a cost and needs browser qualification. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 09/11/2026, 03:07:05
 * Dependents: None (Orphan)
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {runWorkerTask,type WorkerFactory} from '../../workers/workerClient';
import type {FreshHouseholdWorldInput,prepareFreshHouseholdWorld} from '../../systems/world3d/freshHouseholdWorld';

export type FreshHouseholdWorldResult=ReturnType<typeof prepareFreshHouseholdWorld>;
export interface FreshHouseholdWorkerRequest {
 type:'prepareFreshHouseholdWorld';id:number;input:FreshHouseholdWorldInput;
}
export type FreshHouseholdWorkerResponse=
 |{type:'prepareFreshHouseholdWorld';id:number;result:FreshHouseholdWorldResult}
 |{type:'error';id:number;message:string};

export function prepareFreshHouseholdWorldAsync(input:FreshHouseholdWorldInput,
 options:{workerFactory?:WorkerFactory;signal?:AbortSignal}={}):Promise<FreshHouseholdWorldResult>{
 // Only the fresh address and explicit planning choices cross this boundary.
 // Do not spread a larger caller object containing accepted campaign state.
 const snapshot:FreshHouseholdWorldInput={worldSeed:input.worldSeed,burgId:input.burgId,
  wardIndex:input.wardIndex,sourceKey:input.sourceKey,terrainRevision:input.terrainRevision,
  frontSetbackFt:input.frontSetbackFt,unusedCandidates:input.unusedCandidates,
  ...(input.maxFitChecks===undefined?{}:{maxFitChecks:input.maxFitChecks})};
 return runWorkerTask<FreshHouseholdWorkerRequest,FreshHouseholdWorkerResponse,FreshHouseholdWorldResult>({
  factory:options.workerFactory??(()=>new Worker(new URL('./worldGenWorker.ts',import.meta.url),{type:'module'})),
  request:{type:'prepareFreshHouseholdWorld',id:1,input:snapshot},
  signal:options.signal??AbortSignal.timeout(120000),errorPrefix:'Fresh household preparation failed',
  handle:(message,settle)=>{
   if(message.id!==1)return;
   if(message.type==='error')settle.reject(new Error(message.message));
   else if(message.type==='prepareFreshHouseholdWorld')settle.resolve(message.result);
  },
 });
}

import type {FreshHouseholdLayoutInput,FreshHouseholdLayoutResult,FreshHouseholdLayoutStage} from '../../systems/world3d/freshHouseholdLayout';
export interface FreshHouseholdLayoutWorkerRequest {
 type:'prepareFreshHouseholdLayout';id:number;input:FreshHouseholdLayoutInput;
}
export type FreshHouseholdLayoutWorkerResponse=
 |{type:'prepareFreshHouseholdLayout';id:number;result:FreshHouseholdLayoutResult}
 |{type:'prepareFreshHouseholdLayoutProgress';id:number;stage:FreshHouseholdLayoutStage}
 |{type:'error';id:number;message:string};

/** One worker owns world, proposed land and full-width routes until all finish.
 * No partial result becomes renderable or changes an accepted campaign. */
export async function prepareFreshHouseholdLayoutAsync(input:FreshHouseholdLayoutInput,
 options:{workerFactory?:WorkerFactory;signal?:AbortSignal;onProgress?:(stage:FreshHouseholdLayoutStage)=>void}={}):Promise<FreshHouseholdLayoutResult>{
 const w=input.world,f=input.clearanceBody.footprint;
 const snapshot:FreshHouseholdLayoutInput={
  spatialModel:input.spatialModel,
  world:{worldSeed:w.worldSeed,burgId:w.burgId,wardIndex:w.wardIndex,sourceKey:w.sourceKey,
   terrainRevision:w.terrainRevision,frontSetbackFt:w.frontSetbackFt,unusedCandidates:w.unusedCandidates,
   ...(w.maxFitChecks===undefined?{}:{maxFitChecks:w.maxFitChecks})},
  landPolicy:{unassignedWardLand:input.landPolicy.unassignedWardLand,publicStreetIds:[...input.landPolicy.publicStreetIds]},
  clearanceBody:{sourceKey:input.clearanceBody.sourceKey,heightM:input.clearanceBody.heightM,
   footprint:{minXM:f.minXM,maxXM:f.maxXM,minZM:f.minZM,maxZM:f.maxZM,yawRad:f.yawRad,
    ...(f.marginM===undefined?{}:{marginM:f.marginM})}},
  widthFt:input.widthFt,entryState:input.entryState,
  ...(input.maxApproachChecks===undefined?{}:{maxApproachChecks:input.maxApproachChecks}),
  ...(input.maxExpanded===undefined?{}:{maxExpanded:input.maxExpanded}),
  ...(input.maxPhysicalChecks===undefined?{}:{maxPhysicalChecks:input.maxPhysicalChecks}),
 };
 return runWorkerTask<FreshHouseholdLayoutWorkerRequest,FreshHouseholdLayoutWorkerResponse,FreshHouseholdLayoutResult>({
  factory:options.workerFactory??(()=>new Worker(new URL('./worldGenWorker.ts',import.meta.url),{type:'module'})),
  request:{type:'prepareFreshHouseholdLayout',id:1,input:snapshot},
  signal:options.signal??AbortSignal.timeout(120000),errorPrefix:'Fresh household layout preparation failed',
  handle:(message,settle)=>{
   if(message.id!==1)return;
   if(message.type==='error')settle.reject(new Error(message.message));
   else if(message.type==='prepareFreshHouseholdLayoutProgress')options.onProgress?.(message.stage);
   else if(message.type==='prepareFreshHouseholdLayout')settle.resolve(message.result);
  },
 });
}
