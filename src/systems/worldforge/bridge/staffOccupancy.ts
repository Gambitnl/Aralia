/** Projects an existing household worker into a real workplace station.
 * Employment, identity, anatomy and hours remain the roster's. The shared
 * activity allocator reserves existing people and door approaches; a missing
 * room, furnishing or clear place leaves the existing public waiting fallback.
 * These are requested destinations, never physical arrival or economic output.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 00:29:10
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BlueprintPlan } from '../interior/blueprintTypes';
import { blueprintSiteOrigin } from '../interior/blueprintTypes';
import { blocksEntryApproach, placeActivityStations, type ActivityStandingReservation } from '../interior/activityPositions';
import { stationPose } from '../interior/stationPose';
import type { OccupantStation } from '../interior/occupancy';
import { occupantLocationAt } from '../roster/occupantSchedule';
import type { TownRoster } from '../roster/types';
import type { GroundWorld } from './groundChunkLoader';
import { windowsLitAt, type StationFeetPoint } from './buildingOccupancy';

type Building = GroundWorld['buildings'][number];
// Staff use the actual work and service rooms. Sleeping/private rooms, public
// circulation and the proprietor's counter are not spare employment capacity.
const WORK_ROOMS = new Set(['workshop','forge','brewhouse','kitchen','pantry','stockroom','storage']);
const WORK_PIECES = new Set(['workbench','anvil','forge-hearth','table','hearth','barrel','shelf','chest','loom']);

/** Reuse the established activity clearance and pose owners for one hour.
 * A piece already used by another resident stays theirs. Capacity is source
 * standing space only; each actor's measured body still has to walk there. */
function staffStation(plan: BlueprintPlan, building: Building, hour: number): StationFeetPoint | undefined {
  const floor = plan.floors.find(f => f.level === 0);
  if (!floor?.doors.some(d => d.isEntry)) return undefined;
  const existing = (building.occupants ?? []).flatMap(o => o.stationsByHour[hour] ?? []);
  const reservations: ActivityStandingReservation[] = existing.map(s => ({...s, radiusFt: 1.5}));
  for (let index=0; index<floor.furnishings.length; index++) {
    const piece=floor.furnishings[index], room=floor.rooms.find(r=>r.id===piece.roomId);
    if (!room || !WORK_ROOMS.has(room.purpose) || !WORK_PIECES.has(piece.kind)) continue;
    if (existing.some(s=>(s.pose?.use?.kind===piece.kind && s.pose.use.xFt===piece.x && s.pose.use.yFt===piece.y)
      || (s.pose?.faceFt?.xFt===piece.x && s.pose.faceFt.yFt===piece.y))) continue;
    const station: OccupantStation={memberIndex:0,hour,where:'home',level:0,roomId:room.id,
      activity:'work',furnishingIndex:index};
    placeActivityStations(plan,[station],undefined,reservations);
    if (!station.standingPosition || station.standingIssue) continue;
    if (Math.hypot(station.standingPosition.xFt-piece.x,station.standingPosition.yFt-piece.y)>5
      || floor.doors.some(d=>blocksEntryApproach(station.standingPosition!,d,1.5))) continue;
    // Service goods use the existing chores pose, while the timetable still
    // identifies this as employment. No stock or earnings are fabricated.
    const pose=stationPose(plan,{...station,activity:['barrel','shelf','chest','table'].includes(piece.kind)?'chores':'work'});
    return {...station.standingPosition,level:0,activity:'work',roomId:room.id,pose};
  }
  return undefined;
}

/** Same source body at home and work, coalesced by the existing resident key.
 * No workPlotId is assigned: staff cannot inherit the keeper's shop, stock,
 * trade interface or attendance. Unqualified people and plans remain intact. */
export function staffOccupancyBuildings(burgId:number,roster:TownRoster,buildings:Building[],plans:ReadonlyMap<number,BlueprintPlan>):Building[] {
  let result=buildings;
  const people=[...roster.occupants].sort((a,b)=>a.id-b.id);
  for (const person of people) {
    const job=person.employment;
    if (!job || job.role==='proprietor' || person.workPlotId!==undefined || person.civicWorkplace
      || !person.householdMemberId || person.ageBand!=='adult' || person.retired || person.homePlotId===job.plotId) continue;
    const homeId=`wf-plot-${burgId}-${person.homePlotId}`,workId=`wf-plot-${burgId}-${job.plotId}`;
    const home=result.find(b=>b.id===homeId),work=result.find(b=>b.id===workId),plan=plans.get(job.plotId);
    const source=home?.occupants?.find(o=>o.burgId===burgId&&o.id===person.id
      &&o.householdMemberId===person.householdMemberId&&o.name===person.name);
    if (!source || !work || !plan || !work.parts.some(p=>p.door?.level===0)
      || ![work.wallWidthM,work.wallDepthM].every(n=>Number.isFinite(n)&&n>0)
      || work.occupants?.some(o=>o.burgId===burgId&&o.householdMemberId===person.householdMemberId)) continue;
    const stations=Array.from({length:24},(_,hour)=>{
      const block=occupantLocationAt(person,hour);
      return block.activity==='working'&&block.plotId===job.plotId ? staffStation(plan,work,hour)??null : null;
    });
    if (!stations.some(Boolean)) continue;
    const working=stations.map(Boolean),origin=blueprintSiteOrigin(plan);
    // The home's private room keys never become authority over workplace rooms.
    const {privateDoorAccess:_homePrivateAccess,...workSource}=source;
    const packet={...workSource,stationsByHour:stations,interiorOwnedByHour:working,interiorArrivalDelayByHour:Array(24).fill(0)};
    result=result.map(b=>b.id===homeId?{...b,occupants:b.occupants!.map(o=>o!==source?o:{...o,
      stationsByHour:o.stationsByHour.map((s,h)=>working[h]?null:s),
      interiorOwnedByHour:o.stationsByHour.map((s,h)=>!working[h]&&(o.interiorOwnedByHour?.[h]??s!==null))})}
      :b.id!==workId?b:{...b,occupants:[...(b.occupants??[]),packet],
        interiorWidthFt:b.wallWidthM/.3048,interiorDepthFt:b.wallDepthM/.3048,
        interiorOriginXFt:origin.x,interiorOriginYFt:origin.y,
        litHours:working.map((active,h)=>Boolean(b.litHours?.[h])||windowsLitAt(active,h)),
        hearthHours:b.hearthHours??Array(24).fill(false)});
  }
  return result;
}
