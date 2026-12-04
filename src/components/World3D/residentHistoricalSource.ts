/** Rebuild past worker inputs only from the existing linear source history.
 * These transient requests are not another save or route store. Removing an
 * admitted recipe merely proposes the archived source; its complete hash and
 * frame must still qualify before any old route context becomes available.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GameState} from '@/types/state';
import type {ResidentPhysicalSource,ResidentPhysicalSourceTransition} from '@/systems/worldforge/townsim/residentPhysicalState';
import {sameResidentPhysicalSource,validResidentSourceHistory} from '@/systems/worldforge/townsim/residentPhysicalState';
import type {WorldGenRequest} from './worldGenCore';

export function residentHistoricalSourceRequests(towns:GameState['townSim'],request:WorldGenRequest,
  current:readonly ResidentPhysicalSource[]):ReadonlyMap<string,WorldGenRequest>{
  const result=new Map<string,WorldGenRequest>();if(!current.length)return result;
  const currentSignature=current[0].signature,events=new Map<string,ResidentPhysicalSourceTransition>();
  for(const source of current){
    if(source.signature!==currentSignature)throw Error('The current resident sources disagree.');
    const saved=towns[source.burgId]?.residentPhysicalState;if(!saved)continue;
    if(!validResidentSourceHistory(saved)||!sameResidentPhysicalSource(saved.source,source))
      throw Error('The archived resident chain does not belong to this source.');
    for(const change of saved.sourceTransitions??[]){const old=events.get(change.nextSource.signature);
      if(old&&(old.previous.source.signature!==change.previous.source.signature||JSON.stringify(old.cause)!==JSON.stringify(change.cause)))
        throw Error('The archived worker recipes are ambiguous.');events.set(change.nextSource.signature,change);
    }
  }
  const profile=structuredClone(request);delete profile.retainedResidentSources;
  let signature=currentSignature;const visited=new Set<string>();
  while(events.has(signature)){
    if(visited.has(signature))throw Error('The archived source chain cycles.');visited.add(signature);
    const change=events.get(signature)!,cause=change.cause;
    if(cause.kind==='resident-age-policy'||cause.kind==='staff-workplaces'){
      const field=cause.kind==='resident-age-policy'?'residentAgePolicyRevision':'staffOccupancyRevision';
      if(profile[field]!==undefined&&profile[field]!==1)throw Error('The worker recipe revision is unsupported.');
      for(const id of cause.burgIds){const life=profile.townLife?.[id];
        if(!life||(profile[field]??life[field])!==1)throw Error('An archived town lacks its admitted worker recipe.');
        delete life[field];
      }
      delete profile[field];
    }else if(cause.kind==='roof-history'){
      if(profile.roofHistoryRevision!==undefined&&profile.roofHistoryRevision!==2)
        throw Error('The current roof recipe does not match its history.');profile.roofHistoryRevision=1;
    }else if(cause.kind==='building-entrance'){
      const building=profile.buildingSources?.[cause.burgId]?.[cause.plotId],revision=building?.entranceRevision;
      if(!revision||revision.planSignature!==cause.planSignature||revision.sourceSignature!==cause.sourcePlanSignature)
        throw Error('The archived entrance recipe is unavailable.');delete building!.entranceRevision;
    }else throw Error('The historical source recipe is unsupported.');
    signature=change.previous.source.signature;result.set(signature,structuredClone(profile));
  }
  // Every archived edge must belong to the same chain, not an orphaned source
  // from a different town/frame that happened to be in the save object.
  if(visited.size!==events.size)throw Error('The archived worker recipes do not form one complete chain.');
  return result;
}


/** Both ordinary worker entry and retained-Atlas entry use their own existing
 * generator. The owner verifies every complete archived world before lending
 * route context; these proposed requests cannot retag a source or move feet. */
export async function settleResidentWorldWithHistory(owner:ReturnType<typeof import('./residentWorldOwner').createResidentWorldOwner>,
  ground:import('@/systems/worldforge/bridge/groundChunkLoader').GroundWorld,request:WorldGenRequest,readState:()=>GameState,
  generate:(request:WorldGenRequest,signal:AbortSignal)=>Promise<import('@/systems/worldforge/bridge/groundChunkLoader').GroundWorld>,signal:AbortSignal):Promise<void>{
  let profiles:ReadonlyMap<string,WorldGenRequest>|undefined;
  await owner.settle(ground,{loadHistoricalSource:async source=>{
    signal.throwIfAborted();
    if(!profiles){const state=readState(),sources=ground.rosters.flatMap(r=>{
      const physical=state.townSim[r.burgId]?.residentPhysicalState?.source;return physical?[physical]:[];
    });profiles=residentHistoricalSourceRequests(state.townSim,request,sources);}
    const historical=profiles.get(source.signature);if(!historical)throw Error('The required historical resident recipe is unavailable.');
    const original=await generate(structuredClone(historical),signal);signal.throwIfAborted();return original;
  }});
}
