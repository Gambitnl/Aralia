/** Keeps a resident on every bend of their existing street route.
 * The schedule requests a journey; only accepted feet can pass a waypoint.
 * This helper grants no movement, collision clearance, doors or arrival inside
 * a building. Both crowd and detailed bodies must share/persist its cursor
 * through their existing resident owner before native continuity is qualified.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 13:55:36
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/residentPoseLedger.ts, systems/worldforge/townsim/residentPhysicalState.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {groundResidentStreetRequest,type ResidentStreetObservation,type ResidentStreetCursor} from '@/systems/worldforge/bridge/groundAgentMotion';
export type {ResidentStreetCursor} from '@/systems/worldforge/bridge/groundAgentMotion';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';

export interface ResidentStreetPoint { xM: number; zM: number }

/** A refusal retains the old cursor; callers must not silently choose a later
 * route when its source changes or an imported cursor is inconsistent. */
export function residentStreetProgress(
  sourceKey: string, route: readonly ResidentStreetPoint[], accepted: ResidentStreetPoint,
  cursor?: ResidentStreetCursor, arrivalToleranceM=.1,
): {kind:'target';cursor:ResidentStreetCursor;target:ResidentStreetPoint;arrived:boolean}
  | {kind:'refused';reason:'invalid-route'|'changed-source'|'invalid-cursor'} {
  if(!sourceKey||route.length<2||!route.every(p=>Number.isFinite(p.xM)&&Number.isFinite(p.zM))
    ||!Number.isFinite(accepted.xM)||!Number.isFinite(accepted.zM)
    ||!Number.isFinite(arrivalToleranceM)||arrivalToleranceM<0||arrivalToleranceM>.25)
    return {kind:'refused',reason:'invalid-route'};
  if(cursor&&cursor.sourceKey!==sourceKey)return {kind:'refused',reason:'changed-source'};
  let index=cursor?.nextWaypointIndex??0;
  if(!Number.isInteger(index)||index<0||index>route.length)return {kind:'refused',reason:'invalid-cursor'};
  const reached=(point:ResidentStreetPoint)=>Math.hypot(accepted.xM-point.xM,accepted.zM-point.zM)<=arrivalToleranceM;
  // Passing several coincident source points is valid. Nearness to a later
  // corner is not: a clock jump or a crossing street cannot skip earlier ones.
  while(index<route.length&&reached(route[index]))index++;
  // A completed leg remains completed when its owner walks into the building.
  // Clearing or replacing it belongs to the next source-bound task handoff,
  // never a new clock sample or distance from the old doorstep.
  return {kind:'target',cursor:{sourceKey,nextWaypointIndex:index},target:{...route[Math.min(index,route.length-1)]},
    arrived:index===route.length};
}

/** Both drawing models ask the same canonical journey before moving. Only
 * this pure target is shared: the existing body/water/door/turn solver still
 * accepts or refuses every actual step. Source/clock absence is explicit. */
export function residentStreetTarget(
  ground:GroundWorld,burgId:number,memberId:string,observation:ResidentStreetObservation,
  accepted:ResidentStreetPoint,cursor?:ResidentStreetCursor,
) {
  const request=groundResidentStreetRequest(ground,burgId,memberId,observation,cursor);
  if(request.kind!=='ready')return request;
  const progress=residentStreetProgress(request.sourceKey,request.leg.route,accepted,
    cursor?.sourceKey===request.sourceKey?cursor:undefined);
  if(progress.kind==='refused')return progress;
  return {...progress,departed:request.leg.departed,leg:request.leg};
}
