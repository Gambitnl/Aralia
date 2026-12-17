/** Reuses the town street graph and existing sliced physical planner.
 * There is no new routing engine, position store or arrival receipt here.
 * The normal source cursor, dry-water walk, measured people and authorized
 * door owner remain responsible for every accepted step and later handoff. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 07:25:43
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/InteriorOccupants.tsx
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {residentStreetTarget} from './residentStreetProgress';
import type {createResidentStreetAccess} from './residentStreetAccess';
import {routeAlongStreets} from '@/systems/worldforge/roster/agentPath';
import {streetGraphForTown} from '@/systems/worldforge/bridge/groundAgentMotion';
import {siteDoorKey,siteOrientationFromQuad,sitePartLocalOffset} from '@/systems/worldforge/bridge/sitePartTransform';
import {groundSurfaceYM} from '@/systems/world3d/groundSurfaceYM';
import {groundProposalSupportHeight,type GroundWalkSurfaces} from './groundBuildingMotion';
import {resolveGroundWaterWalk} from './groundWaterMovement';
import {stepCrowdGroundMotion,type CrowdGroundBody,type CrowdGroundPose} from './crowdGroundMotion';
import type {ActorSpace} from './actorPersonalSpace';
import {advanceResidentInteriorRoute,cancelResidentInteriorPlanning,residentRouteRadius,
 type ResidentInteriorRouteState,type ResidentPlanningFrameBudget,type ResidentRouteDoor} from './residentInteriorMotion';

type Street=Extract<ReturnType<typeof residentStreetTarget>,{kind:'target'}>;
type Access=NonNullable<ReturnType<typeof createResidentStreetAccess>>;
interface StreetApproach {
 ground:GroundWorld;target:{xM:number;zM:number};points:Array<{xM:number;zM:number}>;index:number;
}
export interface ResidentStreetMotionState {route:ResidentInteriorRouteState;sourceKey?:string;access?:Access;token?:object;approach?:StreetApproach}
export interface ResidentStreetMotionContext {
 ground:GroundWorld;burgId:number;key:string;body:CrowdGroundBody;bodies:ActorSpace;
 access:Access|null;doors:ReadonlySet<string>;surfaces?:GroundWalkSurfaces;
 /** Same world speed as the drawn gait; affects both route and water steps. */
 speedMps?:number;
 planningFrame:{id:number;budget:ResidentPlanningFrameBudget};
}

export function cancelResidentStreetMotion(key:string,state:ResidentStreetMotionState,budget?:ResidentPlanningFrameBudget) {
 cancelResidentInteriorPlanning(key,state.route,budget);budget?.forget(key);state.route={};state.approach=undefined;
}

/** The admitted town graph proposes the long outdoor approach. Short local
 * requests still use the existing measured planner; a road line grants no
 * room, water, body or door clearance. These disposable hints never replace
 * the original street corner/cursor and are rebuilt from real feet on handoff. */
function streetApproachTarget(from:CrowdGroundPose,street:Street,context:ResidentStreetMotionContext,state:ResidentStreetMotionState) {
 const {ground}=context,target=street.target;
 if(state.approach&&(state.approach.ground!==ground||state.approach.target.xM!==target.xM||state.approach.target.zM!==target.zM))state.approach=undefined;
 if(!state.approach){
  if(Math.hypot(target.xM-from.xM,target.zM-from.zM)<8)return target;
  const points:Array<{xM:number;zM:number}>=[],towns=ground.townPlans?.filter(t=>t.burgId===context.burgId),bounds=ground.boundsFeet;
  if(towns?.length===1&&bounds&&[bounds.x,bounds.y].every(Number.isFinite)){
   const feet=(p:{xM:number;zM:number}):[number,number]=>[p.xM/.3048+bounds.x,p.zM/.3048+bounds.y];
   // Missing/disconnected graph evidence retains the earlier local-planner
   // behavior. Never borrow its legacy straight-line preview substitute.
   try{
    const path=routeAlongStreets(streetGraphForTown(towns[0]),feet(from),feet(target),{straightFallback:false});
    if(path.length>=2&&path.every(p=>p.every(Number.isFinite))){
     const last=path.at(-1)!;
     if(Math.hypot((last[0]-bounds.x)*.3048-target.xM,(last[1]-bounds.y)*.3048-target.zM)<.1){
      let previous={xM:from.xM,zM:from.zM};
      for(const point of path){
       const end={xM:(point[0]-bounds.x)*.3048,zM:(point[1]-bounds.y)*.3048};
       const count=Math.max(1,Math.ceil(Math.hypot(end.xM-previous.xM,end.zM-previous.zM)/4.8768));
       for(let i=1;i<=count;i++)points.push({xM:previous.xM+(end.xM-previous.xM)*i/count,zM:previous.zM+(end.zM-previous.zM)*i/count});
       previous=end;
      }
      // Preserve the canonical corner exactly despite feet/meters roundoff.
      points[points.length-1]={...target};
     }
    }
   }catch{/* Unusable proposal data cannot authorize movement or a new route. */}
  }
  state.approach={ground,target:{...target},points,index:0};
 }
 const approach=state.approach;
 while(approach.index<approach.points.length-1&&Math.hypot(from.xM-approach.points[approach.index].xM,from.zM-approach.points[approach.index].zM)<=.1)approach.index++;
 return approach.points[approach.index]??target;
}

/** Closed endpoint leaves lend only a stance request. The existing door
 * sampler separately checks identity, actual reach and swing clearance. */
function endpointApproach(context:ResidentStreetMotionContext,street:Street) {
 const result:ResidentRouteDoor[]=[];
 let grid:{originXM:number;originZM:number;yawRad:number}|undefined;
 for(const building of context.ground.buildings){
  if(![street.leg.fromPlotId,street.leg.toPlotId].some(plot=>building.id===`wf-plot-${context.burgId}-${plot}`))continue;
  if(building.cornersM.length<4)continue;
  const orientation=siteOrientationFromQuad(building.cornersM),c=Math.cos(orientation.rotationY),s=Math.sin(orientation.rotationY);
  const transform={groupX:building.xM,groupZ:building.zM,rotationY:orientation.rotationY,doorZSign:orientation.doorZSign,
   surfaceY:(building.waterfront?.baseY ?? groundSurfaceYM(context.ground,building.xM,building.zM))};
  for(const part of building.parts){
   if(!part.door||part.door.privateRoomId!==undefined)continue;
   const offset=sitePartLocalOffset(part,orientation.doorZSign),x=building.xM+offset.x*c+offset.z*s,z=building.zM-offset.x*s+offset.z*c;
   // A street corner cannot borrow a nearby unrelated door as its destination.
   if(Math.hypot(street.target.xM-x,street.target.zM-z)<=.25){
    // Use the actual source axes even after the leaf opens. A global grid can
    // miss a narrow rotated entrance that the original household planner fits.
    grid??={originXM:transform.groupX,originZM:transform.groupZ,yawRad:transform.rotationY};
    if(!context.doors.has(siteDoorKey(building.id,part)))result.push({part,transform});
   }
  }
 }
 return {doors:result,grid};
}

export function advanceResidentStreetMotion(from:CrowdGroundPose,street:Street,deltaSeconds:number,
 context:ResidentStreetMotionContext,state:ResidentStreetMotionState) {
 const {ground,body,doors,surfaces,key,bodies,access}=context;
 const speedMps=context.speedMps??1.2;
 const current=stepCrowdGroundMotion(ground,from,from,0,body,doors,surfaces);
 const hold=(blocked=true)=>({...current,...from,blocked,onStairs:false,spentMovementM:0,turnBlocked:false,moving:false});
 if(!Number.isFinite(speedMps)||speedMps<=0){cancelResidentStreetMotion(key,state,context.planningFrame.budget);return hold();}
 if(!street.departed||street.arrived){cancelResidentStreetMotion(key,state,context.planningFrame.budget);return hold(false);}
 if(!access){cancelResidentStreetMotion(key,state,context.planningFrame.budget);return hold();}
 if(state.sourceKey!==street.cursor.sourceKey||state.access!==access){
  cancelResidentStreetMotion(key,state,context.planningFrame.budget);state.sourceKey=street.cursor.sourceKey;state.access=access;state.token={};
 }
 const footprint={...body.footprint,yawRad:from.yawRad},person={...from,radiusM:body.radiusM,heightM:body.standingHeightM,footprint};
 const dry=(point:{xM:number;yM:number;zM:number})=>resolveGroundWaterWalk(ground,point,point,0,
  {standingHeightM:body.standingHeightM,mouthHeightM:body.mouthHeightM},doors,surfaces,{radiusM:body.radiusM,footprint}).water.mode==='dry';
 const target=streetApproachTarget(from,street,context,state);
 const yM=groundProposalSupportHeight(ground,{...target,yM:from.yM},doors,surfaces);
 if(yM===null){cancelResidentStreetMotion(key,state,context.planningFrame.budget);return hold();}
 const approach=endpointApproach(context,{...street,target});
 const step=advanceResidentInteriorRoute(from,{...target,yM},deltaSeconds,{ground,key,body:person,bodies,speedMps,
  query:{bodyRadiusM:residentRouteRadius(person),standingHeightM:body.standingHeightM,doors,surfaces,
   acceptsFoot:p=>access.acceptsFoot(p)&&dry(p),acceptsBody:access.acceptsBody,
   grid:{...(approach.grid??{originXM:target.xM,originZM:target.zM,yawRad:0}),stepM:.1524},maxNodes:3000,
   // Outdoor detours span whole neighboring buildings. Propose at four-foot
   // spacing, then retain the six-inch fallback for narrow entrances. A whole
   // building needs more proposal nodes than a room; these still run through
   // the same shared frame allowance and every physical/body/room sweep.
   coarseSearch:{stepMultiplier:8,maxNodes:1000,includeLevelRoutes:true}},policyToken:state.token!,doors:approach.doors,
  planningFrame:context.planningFrame},state.route);
 // The planner's physical follower checks rooms, turns and current people.
 // Recheck its proposed translation through the existing water-aware walker,
 // retaining the facing it actually qualified for a narrow sidestep.
 const reached=resolveGroundWaterWalk(ground,from,step.position,speedMps*Math.min(.1,Math.max(0,deltaSeconds)),
  {standingHeightM:body.standingHeightM,mouthHeightM:body.mouthHeightM},doors,surfaces,
  {radiusM:body.radiusM,footprint:{...footprint,yawRad:step.rotationY}});
 if(reached.blocked||reached.water.mode!=='dry'||Math.hypot(reached.xM-step.position.xM,reached.yM-step.position.yM,reached.zM-step.position.zM)>1e-6){
  cancelResidentStreetMotion(key,state,context.planningFrame.budget);return hold();
 }
 return {...reached,yawRad:step.rotationY,turnBlocked:false,moving:step.moving,
  blocked:!step.moving&&step.status!=='at-station'};
}
