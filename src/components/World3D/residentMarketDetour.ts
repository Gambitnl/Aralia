/** A resident avoids occupied intermediate guidance with the existing sliced
 * ground planner. Neither a bystander nor the merchant moves during proposal;
 * the ordinary all-body follower must subsequently walk every returned point.
 * Shop/stall destinations remain exact and occupied destinations still wait. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 07:27:11
 * Dependents: components/World3D/InteriorOccupants.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '../../systems/worldforge/bridge/groundChunkLoader';
import type {BusinessMarketVisit} from '../../types/business';
import {marketRouteContains} from '../../systems/economy/businessMarketVisit';
import {actorSpaceOverlaps,type ActorBody,type ActorPoint} from './actorPersonalSpace';
import {groundInteriorRouteSteps,type InteriorRouteQuery,type InteriorRouteResult} from './groundInteriorRoute';

export function marketIntermediateOccupied(visit:BusinessMarketVisit,key:string,body:ActorBody,bodies:Map<string,ActorBody>):boolean {
  return (visit.phase==='inbound'||visit.phase==='outbound')&&visit.routeIndex>0&&visit.routeIndex<visit.route.length-1
    &&actorSpaceOverlaps(visit.route[visit.routeIndex],key,{...body,...visit.route[visit.routeIndex]},bodies);
}

export function* residentMarketDetourSteps(ground:GroundWorld,visit:BusinessMarketVisit,from:ActorPoint,key:string,
  body:ActorBody,bodies:Map<string,ActorBody>,query:InteriorRouteQuery,choice:{rejoinIndex?:number}):Generator<void,InteriorRouteResult,void> {
  if(!marketIntermediateOccupied(visit,key,body,bodies))return {kind:'refused',reason:'changed-query',expanded:0};
  const direction=visit.phase==='outbound'?1:-1;
  // Retain every real body, including children and the destination occupant.
  // Only this local corridor is searched; this is not a new town permission.
  const snapshot=new Map([...bodies].map(([id,b])=>[id,{...b,footprint:b.footprint?{...b.footprint}:undefined}]));
  // Markets are level-ground trips. Explicitly ask the existing wider grid
  // for a proposal before fine search; both still check this original corridor,
  // every measured body and all short physical steps. A caller's own setting
  // wins, and neither a failed proposal nor a bystander changes the destination.
  const coarseSearch=query.coarseSearch?{...query.coarseSearch}:{stepMultiplier:4,maxNodes:128,includeLevelRoutes:true};
  const admitted={...query,grid:{...query.grid},coarseSearch,acceptsFoot:(p:ActorPoint)=>query.acceptsFoot(p)&&marketRouteContains(visit,p)
    &&!actorSpaceOverlaps(p,key,{...body,...p},snapshot)};
  let attempts=0,expanded=0,lastCandidate:ActorPoint|undefined;
  for(let i=visit.routeIndex+direction;i>=0&&i<visit.route.length;i+=direction){
    yield;const target=visit.route[i];
    if(Math.hypot(target.xM-from.xM,target.zM-from.zM)>6)break;
    if(!admitted.acceptsFoot(target)||lastCandidate&&Math.hypot(target.xM-lastCandidate.xM,target.zM-lastCandidate.zM)<.5)continue;
    lastCandidate=target;
    const result=yield* groundInteriorRouteSteps(ground,from,target,admitted);expanded+=result.expanded;
    if(result.kind==='route'){choice.rejoinIndex=i;return {...result,expanded};}
    if(++attempts>=4)break;
  }
  return {kind:'refused',reason:'no-grid-route',expanded};
}


/** Return a new detour's baseline only when it needs building or retrying. */
export function marketDetourCrowdForReplan(
  bodies: ReadonlyMap<string, ActorBody>, prior?: {done:boolean;crowd:string},
): string | undefined {
  if(prior&&!prior.done)return undefined;
  const crowd=JSON.stringify([...bodies].map(([key,b])=>[key,b.xM,b.yM,b.zM,b.radiusM,b.heightM,b.footprint]));
  return crowd===prior?.crowd?undefined:crowd;
}
