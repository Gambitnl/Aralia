/** Measure accepted residents from the same detailed recipes and cached crowd
 * frames the game draws. This stores only reusable body dimensions; positions,
 * identity, dates and permission remain with the current source/save owner.
 * Missing or conflicting source packets refuse instead of inventing a proxy.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 01:39:23
 * Dependents: components/World3D/residentAgePolicyAdmission.ts, components/World3D/useBuildingEntranceReview.ts, components/World3D/useRoofHistoryAdmission.ts
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {Box3,Vector3} from 'three';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {generateEntityBlueprint} from '@/systems/entities3d/generateEntityBlueprint';
import {recipeFromOccupant,peekCrowdArchetype,peekCrowdActivityFrames,type OccupantIdentity} from '@/systems/entities3d/recipeFromOccupant';
import {assembleEntity,gameBodyOptions} from '@/systems/entities3d/three/assembleEntity';
import {standingBodyHeight,standingBodyFootprint} from './standingBodyHeight';
import {SeededRandom} from '@/utils/random/seededRandom';
import {groupForOccupant} from './crowdInstancePlan';

export interface EntranceResidentIdentity {key:string;identity:OccupantIdentity}
export interface ResidentEntranceEnvelope {
  heightM:number;minXM:number;maxXM:number;minZM:number;maxZM:number;
}

/** A home and workplace may repeat one person. All packets must agree on the
 * actual recipe; numeric ID or a duplicate display name alone is not a join.
 */
export function entranceResidentIdentities(ground:GroundWorld,batches:readonly ResidentPhysicalBatch[]):EntranceResidentIdentity[] {
  const packets=ground.buildings.flatMap(b=>b.occupants??[]),rows:EntranceResidentIdentity[]=[],seen=new Set<string>();
  for(const batch of batches)for(const person of batch.positions){
    const key=`${batch.burgId}:${person.memberId}`;
    if(seen.has(key))throw new Error('A resident body is duplicated in the admission capture.');
    seen.add(key);
    const matches=packets.filter(p=>p.burgId===batch.burgId&&p.householdMemberId===person.memberId&&p.id===person.occupantId);
    if(!matches.length)throw new Error(`No source body packet is available for ${key}.`);
    const identities=matches.map(p=>({id:p.id,ageBand:p.ageBand,race:p.race}));
    if(identities.some(p=>!p.ageBand||JSON.stringify(p)!==JSON.stringify(identities[0])))
      throw new Error(`The source body packets disagree for ${key}.`);
    rows.push({key,identity:identities[0]});
  }
  return rows;
}

function union(a:ResidentEntranceEnvelope|undefined,b:ResidentEntranceEnvelope):ResidentEntranceEnvelope {
  if(!Object.values(b).every(Number.isFinite)||b.heightM<=0||b.maxXM<=b.minXM||b.maxZM<=b.minZM)
    throw new Error('A resident body could not be measured.');
  return !a?{...b}:{heightM:Math.max(a.heightM,b.heightM),minXM:Math.min(a.minXM,b.minXM),maxXM:Math.max(a.maxXM,b.maxXM),
    minZM:Math.min(a.minZM,b.minZM),maxZM:Math.max(a.maxZM,b.maxZM)};
}

/** Measure one source identity without creating a saved pose or observation.
 * Detailed gait and both existing crowd ancestry paths are included exactly as
 * in entrance review. Callers must load the real crowd frames first; missing
 * frames refuse rather than letting a smaller representation certify a door.
 * This owns dimensions only. Accepted household joins and source-bound caches
 * remain with EntranceResidentMeasurements below. */
export function measureResidentBody(identity:OccupantIdentity,signal:AbortSignal,key=String(identity.id)):ResidentEntranceEnvelope {
  signal.throwIfAborted();
  let envelope:ResidentEntranceEnvelope|undefined;
  // Include both actual representation paths until their ancestry join is
  // unified. This preserves the known fallback discrepancy, not a fix or
  // permission to shrink either drawn model for an entrance.
  const groups=[...new Set([identity.race??'Human',groupForOccupant(identity.id)])];
  const crowd=groups.map(group=>{
    const archetype=peekCrowdArchetype(group),activities=peekCrowdActivityFrames(group);
    if(!archetype||!activities)throw new Error(`Wait for the ${group} crowd body frames to finish loading.`);
    const bounds=new Box3();
    for(const geometry of [...archetype.geometries,...[...activities.values()].flat()]){
      if(!geometry.boundingBox)geometry.computeBoundingBox();
      if(geometry.boundingBox)bounds.union(geometry.boundingBox);
    }
    const scale=.92+new SeededRandom(identity.id*449+3).next()*.16;
    return {heightM:bounds.max.y*scale,minXM:bounds.min.x*scale,maxXM:bounds.max.x*scale,minZM:bounds.min.z*scale,maxZM:bounds.max.z*scale};
  });
  const blueprint=generateEntityBlueprint(recipeFromOccupant(identity));
  const handle=assembleEntity(blueprint,{resolutionScale:.5,fieldUpdateHz:3,...gameBodyOptions(blueprint)});
  try{
    const locomotion={position:new Vector3(),heading:new Vector3(0,0,1),speed:0};
    for(const speed of [0,1])for(let phase=0;phase<32;phase++){
      signal.throwIfAborted();locomotion.speed=speed;handle.setGaitPhase(phase/32);
      handle.update(.35+phase/1.9/32,0,locomotion);
      const footprint=standingBodyFootprint(handle.group,true),heightM=standingBodyHeight(handle.group);
      if(!footprint||!heightM)throw new Error(`The detailed body is unavailable for ${key}.`);
      envelope=union(envelope,{heightM,...footprint});
    }
  }finally{handle.dispose();}
  for(const body of crowd)envelope=union(envelope,body);
  if(!envelope)throw new Error(`The source envelope is unavailable for ${key}.`);
  return {...envelope};
}

/** The cache is local to one source review and contains no accepted poses. A
 * new signature cannot reuse dimensions from a different body/source recipe.
 */
export class EntranceResidentMeasurements {
  private readonly envelopes=new Map<string,ResidentEntranceEnvelope>();

  async measure(ground:GroundWorld,batches:readonly ResidentPhysicalBatch[],signal:AbortSignal,
    progress?:(complete:number,total:number)=>void):Promise<ReadonlyMap<string,ResidentEntranceEnvelope>> {
    const rows=entranceResidentIdentities(ground,batches),result=new Map<string,ResidentEntranceEnvelope>();
    for(const [index,row]of rows.entries()){
      signal.throwIfAborted();
      const signature=batches.find(b=>row.key.startsWith(`${b.burgId}:`))!.source.signature;
      const cacheKey=JSON.stringify([signature,row.identity]);
      let envelope=this.envelopes.get(cacheKey);
      if(!envelope){
        envelope=measureResidentBody(row.identity,signal,row.key);
        this.envelopes.set(cacheKey,envelope!);
      }
      if(!envelope)throw new Error(`The source envelope is unavailable for ${row.key}.`);
      result.set(row.key,{...envelope});progress?.(index+1,rows.length);
      // Give ordinary input, render and source cancellation a turn between
      // detached models. No worker/world position is moved to make a fit pass.
      await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    signal.throwIfAborted();return result;
  }
}
