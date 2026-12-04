/** Residents use their assigned entry during commutes and their claimed private
 * leaf only for a room transition with actual feet at its source doorway. This
 * transient leaf state never changes saved player opens or grants home consent.
 * Indoor room/stair obstacle navigation remains a separate unfinished system. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 23:42:08
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: 15 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {ActorBody} from './actorPersonalSpace';
import type {residentStreetTarget} from './residentStreetProgress';
import type {ResidentMarketLife} from './useResidentMarketLife';
import {marketRouteContains} from '@/systems/economy/businessMarketVisit';
import {doorBodyClearance,DOOR_BODY_REACH_M,RESIDENT_ENTRY_REACH_M as ENTRY_REACH_M,type DoorBodies} from './doorBodyClearance';
import {chunkOriginWorld} from '@/systems/world3d/coords';
import type {SitePart} from '@/systems/worldforge/bridge/interiorParts';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import type { LoadedChunk } from '@/systems/world3d/types';
import type { SceneOrigin } from '@/systems/world3d/sceneOrigin';
import { siteDoorKey, sitePartScenePosition, worldOffsetToSiteLocal, type SiteGroupTransform } from '@/systems/worldforge/bridge/sitePartTransform';
import { recentCommute } from '@/systems/worldforge/roster/townSnapshot';
import { streetGraphForTown } from '@/systems/worldforge/bridge/groundAgentMotion';
import type { StreetGraph } from '@/systems/worldforge/roster/agentPath';
import { collectInteriorOccupants, createResidentStreetSampler, isInteriorEntryTraversalAtClock, occupantMotionAtClock,
  residentLocationAtClock, residentLocationContainsFoot, residentRosterIndex } from './InteriorOccupants';

export type ResidentDoorUsers = ReadonlyMap<string, readonly string[]>;
export type ResidentActualFootfall=ActorBody;
export interface ResidentDoorClearanceContext {
 readBodies:()=>DoorBodies|null;readOpenDoors:()=>ReadonlySet<string>|undefined;
 /** The existing source/pose owner revalidates the original physical journey.
  * Presence opts live exterior doors out of clock-predicted operation. */
 readStreetRequest?:(residentKey:string,burgId:number,memberId:string)=>ReturnType<typeof residentStreetTarget>|null;
 /** A goods trip owns this body instead of its ordinary commute. Only the
  * existing market owner can admit its shop-entry request and corridor. */
 marketLife?:Pick<ResidentMarketLife,'read'|'permitted'>;
}

export function mergeResidentDoorOpens(saved: ReadonlySet<string> | undefined, users: ResidentDoorUsers): ReadonlySet<string> | undefined {
  if (!users.size) return saved;
  return new Set([...(saved ?? []), ...users.keys()]);
}

type RosterPerson = NonNullable<GroundWorld['rosters']>[number]['occupants'][number];
/** GG-580 (2026-11-02): the roster and street-graph maps depend only on the
 * ground, but the sampler is rebuilt each time a chunk streams in. Keep them
 * per ground so a chunk arrival does not walk the whole roster again. */
const groundIndexCache = new WeakMap<GroundWorld, { sources: ReadonlyMap<string, RosterPerson>; graphs: ReadonlyMap<number, StreetGraph> }>();
const NO_GROUND_INDEX = { sources: new Map<string, RosterPerson>(), graphs: new Map<number, StreetGraph>() };
function groundIndexFor(ground: GroundWorld | null | undefined) {
  if (!ground) return NO_GROUND_INDEX;
  let index = groundIndexCache.get(ground);
  if (!index) {
    index = {
      sources: new Map((ground.rosters ?? []).flatMap(roster => roster.occupants.map(person => [`${roster.burgId}:${person.id}`, person] as const))),
      // GG-601 (2026-11-02): legs read with the town's street graph, the same one
      // the crowd walks, so an errand trip (OUT, sent to an errand place) is a leg
      // too and the resident opens their own door to leave and to come back.
      graphs: new Map((ground.townPlans ?? []).map(town => [town.burgId, streetGraphForTown(town)] as const)),
    };
    groundIndexCache.set(ground, index);
  }
  return index;
}

export function createResidentDoorSampler(ground: GroundWorld | null | undefined, loaded: LoadedChunk[], origin: SceneOrigin, readActualFeet?:(residentKey:string)=>ResidentActualFootfall|null,clearanceContext?:ResidentDoorClearanceContext) {
  const figures = collectInteriorOccupants(loaded, origin);
  const street = createResidentStreetSampler(ground, loaded, origin);
  const identities = residentRosterIndex(ground?.rosters ?? []);
  const { sources, graphs } = groundIndexFor(ground);
  const sites = new Map(loaded.flatMap(chunk => chunk.bundle.sites.map(site => [site.id, site] as const)));
  const privateLeaves=new Map<string,{part:SitePart;transform:SiteGroupTransform}>();
  const exteriorLeaves=new Map<string,{part:SitePart;transform:SiteGroupTransform;siteId:string;endpoint?:{xM:number;zM:number}}>();
  const liveExterior=typeof clearanceContext?.readStreetRequest==='function';
  for(const chunk of loaded){const offset=chunkOriginWorld(chunk.cx,chunk.cy);
    for(const site of chunk.bundle.sites)for(const part of site.parts??[])if(part.door){
      const leaf={part,transform:{groupX:offset.x+site.localX,groupZ:offset.y+site.localZ,
        surfaceY:site.surfaceY,rotationY:site.rotationY??0,doorZSign:site.doorZSign??-1}};
      if(part.door.privateRoomId!==undefined)privateLeaves.set(siteDoorKey(site.id,part),leaf);
      else if(part.door.level===0)exteriorLeaves.set(siteDoorKey(site.id,part),{...leaf,siteId:site.id,
        ...(Number.isFinite(site.frontDoorOffsetX)&&Number.isFinite(site.frontDoorOffsetZ)
          ?{endpoint:{xM:leaf.transform.groupX+site.frontDoorOffsetX!,zM:leaf.transform.groupZ+site.frontDoorOffsetZ!}}:{})});
    }
  }
  const exteriorBySite=new Map<string,Array<readonly [string,NonNullable<ReturnType<typeof exteriorLeaves.get>>]>>();
  for(const entry of exteriorLeaves){const list=exteriorBySite.get(entry[1].siteId)??[];list.push(entry);exteriorBySite.set(entry[1].siteId,list);}
  let previous: ResidentDoorUsers = new Map();
  let privateUses=new Set<string>(),previousPrivateOpens=new Set<string>(),previousExteriorOpens=new Set<string>();
  return (clock: number): ResidentDoorUsers => {
    const users = new Map<string, string[]>(),nextPrivateUses=new Set<string>(),requestedPrivateDoors=new Set<string>(),requestedExteriorDoors=new Set<string>();
    const bodies=clearanceContext?.readBodies()??null,observedOpen=clearanceContext?.readOpenDoors();
    const bodyNames=new Map<string,string>();
    const hour = Math.floor(((clock % 24) + 24) % 24);
    for (const figure of figures) {
      const renderKey = `${figure.occ.burgId}:${figure.occ.id}`, source = sources.get(renderKey);
      if (!source || identities.get(renderKey) !== figure.key || source.name !== figure.occ.name
        ||source.householdMemberId!==figure.occ.householdMemberId) continue;
      bodyNames.set('resident:'+figure.key,source.name);
      const location = residentLocationAtClock(figure, clock);
      const motion = location ? occupantMotionAtClock(location.occ, clock, location.frame, location.placement, location.surfaceY, location.doorPosition) : street(figure.key, clock);
      const physical=source.householdMemberId&&figure.occ.burgId!==undefined
        ?clearanceContext?.readStreetRequest?.(figure.key,figure.occ.burgId,source.householdMemberId):null;
      const market=source.householdMemberId?clearanceContext?.marketLife?.read(figure.occ.burgId,source.householdMemberId):null;
      // A saved market phase is not clearance. Its live contact/source owner
      // must still permit this person's actual outbound or inbound trip.
      const marketEntry=market&&(market.phase==='outbound'||market.phase==='inbound')
        &&source.ageBand!=='child'&&!source.retired&&Number.isInteger(source.workPlotId)
        &&market.holderMemberId===source.householdMemberId&&clearanceContext!.marketLife!.permitted(market)?market:null;
      const physicalRoute=!market&&physical?.kind==='target'&&physical.departed
        &&physical.leg.occupantId===source.id&&physical.leg.memberId===source.householdMemberId?physical:null;
      const physicalLeg=physicalRoute&&!physicalRoute.arrived?physicalRoute.leg:null;
      if (!motion&&!physicalLeg&&!marketEntry) continue;
      const reported=readActualFeet?.(figure.key),measured=bodies?.get('resident:'+figure.key);
      // Both readers must describe the same live body, independent of which
      // building happened to contribute its visible occupant packet.
      const actual=reported&&measured&&Math.hypot(reported.xM-measured.xM,reported.yM-measured.yM,reported.zM-measured.zM)<.001?measured:null;
      // A street cursor ends at the doorstep, not the indoor station. An
      // admitted current packet may still need its own entry from outside.
      // Missing floor/source coverage is not proof that a body is outdoors;
      // people already on this building's floor cannot reopen it for chores.
      const arrivedEntry=physicalRoute?.arrived&&location&&actual&&location.frame.floorLevels?.has(0)
        &&location.siteId==='wf-plot-'+figure.occ.burgId+'-'+physicalRoute.leg.toPlotId
        &&!residentLocationContainsFoot(location,actual,origin)?physicalRoute.leg.toPlotId:null;
      const leg = recentCommute(source, hour, figure.occ.burgId === undefined ? undefined : graphs.get(figure.occ.burgId));
      for (const entry of figure.locations ?? [figure]) {
        const site = entry.siteId ? sites.get(entry.siteId) : undefined;
        if (!site) continue;
        // An indoor change of furniture is not an entry request. On the street,
        // only this commute's source/destination may operate a leaf.
        const enteringOrLeaving = location === entry && isInteriorEntryTraversalAtClock(
          entry.occ, clock, entry.frame, entry.placement, entry.surfaceY, entry.doorPosition);
        const streetLeg = !location && leg && [leg.from, leg.to].some(plot => site.id === `wf-plot-${figure.occ.burgId}-${plot}`);
        const permission=entry.occ.privateDoorAccess;
        if(location===entry&&permission?.profile==='private-room-leaves-v1'&&permission.memberId===source.householdMemberId
          &&entry.occ.householdMemberId===source.householdMemberId&&entry.occ.name===source.name
          &&entry.occ.id===source.id&&entry.occ.burgId===figure.occ.burgId
          &&site.id==='wf-plot-'+figure.occ.burgId+'-'+source.homePlotId
          &&actual&&[actual.xM,actual.yM,actual.zM,actual.radiusM,actual.heightM].every(Number.isFinite)&&actual.radiusM>0&&actual.heightM>0){
          const current=entry.occ.stationsByHour[hour],prior=entry.occ.stationsByHour[(hour+23)%24];
          const local=worldOffsetToSiteLocal(actual.xM-origin.x-entry.placement.gx,actual.zM-origin.z-entry.placement.gz,entry.placement.rotationY);
          const localZ=local.lz*-entry.placement.doorZSign;
          const xFt=local.lx/.3048+(entry.frame.originXFt??entry.frame.widthFt/2);
          const yFt=localZ/.3048+(entry.frame.originYFt??entry.frame.depthFt/2);
          for(const part of site.parts??[]){
            const leaf=part.door;
            const claim=leaf&&permission.doors.find(claim=>claim.id===leaf.id&&claim.level===leaf.level&&claim.roomId===leaf.privateRoomId);
            if(leaf?.privateRoomId===undefined||!claim)continue;
            const key=siteDoorKey(site.id,part),useKey=figure.key+'|'+key;
            const owns=(station:typeof current)=>!!station&&station.level===leaf.level&&station.roomId===leaf.privateRoomId;
            if(!privateUses.has(useKey)&&!(owns(current)!==owns(prior)||enteringOrLeaving&&owns(current)))continue;
            const reach=Math.hypot(Math.max(0,Math.abs(local.lx-part.x)-part.w/2),Math.max(0,Math.abs(localZ-part.z)-part.d/2));
            if(!claim.approachCells?.some(cell=>cell.cx===Math.floor(xFt/5)&&cell.cy===Math.floor(yFt/5))
              ||Math.abs(actual.yM-entry.surfaceY-(part.baseY??0))>.75||reach>DOOR_BODY_REACH_M)continue;
            const support=entry.frame.floorLevels?.get(leaf.level)?.some(floor=>
              Math.abs(local.lx-floor.x)<=floor.w/2+1e-7&&Math.abs(localZ-floor.z)<=floor.d/2+1e-7
              &&Math.abs(actual.yM-entry.surfaceY-(floor.baseY??0)-floor.h)<=.08);
            if(!support)continue;
            const transform={groupX:entry.placement.gx+origin.x,groupZ:entry.placement.gz+origin.z,surfaceY:entry.surfaceY,
              rotationY:entry.placement.rotationY,doorZSign:entry.placement.doorZSign};
            // A closed leaf needs its complete turning path clear of everyone.
            // Existing observed-open use does not perform a new rotation.
            if(!privateUses.has(useKey)&&!observedOpen?.has(key)){
              const clearance=doorBodyClearance(part,transform,bodies);
              if(!clearance.valid||clearance.blockers.length)continue;
            }
            nextPrivateUses.add(useKey);requestedPrivateDoors.add(key);
            const names=users.get(key)??[];if(!names.includes(source.name))names.push(source.name);users.set(key,names);
          }
        }
        // Explicit standalone schedule previews retain their old behaviour.
        // Live requests below use source entry geometry without requiring a
        // second rendering packet at the workplace.
        if(liveExterior||!motion?.moving||!enteringOrLeaving&&!streetLeg)continue;
        for(const part of site.parts??[]){
          if(!part.door||part.door.privateRoomId!==undefined||part.door.level!==0)continue;
          const door=sitePartScenePosition(part,{groupX:entry.placement.gx,groupZ:entry.placement.gz,
            surfaceY:entry.surfaceY,rotationY:entry.placement.rotationY,doorZSign:entry.placement.doorZSign});
          if(Math.hypot(door.x-entry.doorPosition.x,door.z-entry.doorPosition.z)>.05
            ||Math.abs(motion.position.y-entry.surfaceY)>.75
            ||Math.hypot(motion.position.x-door.x,motion.position.z-door.z)>ENTRY_REACH_M)continue;
          const key=siteDoorKey(site.id,part),names=users.get(key)??[];
          if(!names.includes(source.name))names.push(source.name);users.set(key,names);
        }
      }
      if(liveExterior&&actual&&[actual.xM,actual.yM,actual.zM,actual.radiusM,actual.heightM].every(Number.isFinite)
        &&actual.radiusM>0&&actual.heightM>0&&(physicalLeg||marketEntry||arrivedEntry!==null)
        &&(!marketEntry||marketRouteContains(marketEntry,actual))){
        // Hired staff may have only a home rendering packet. Their original
        // source-bound journey still names a real workplace entry. Borrow that
        // existing leaf and baked frontage, never a fabricated work station,
        // duplicate NPC or another building's indoor/private permissions.
        const allowedSites=new Set(physicalLeg?[physicalLeg.fromPlotId,physicalLeg.toPlotId].map(plot=>'wf-plot-'+figure.occ.burgId+'-'+plot)
          :['wf-plot-'+figure.occ.burgId+'-'+(arrivedEntry??source.workPlotId)]);
        for(const siteId of allowedSites)for(const [key,{part,transform,endpoint:bakedEndpoint}]of exteriorBySite.get(siteId)??[]){
          const known=(figure.locations??[figure]).find(entry=>entry.siteId===siteId);
          const endpoint=bakedEndpoint??(known?{xM:known.doorPosition.x+origin.x,zM:known.doorPosition.z+origin.z}:null);
          if(!endpoint)continue;
          const door=sitePartScenePosition(part,transform);
          if(Math.hypot(door.x-endpoint.xM,door.z-endpoint.zM)>.05
            ||Math.abs(actual.yM-transform.surfaceY)>.75||Math.hypot(actual.xM-door.x,actual.zM-door.z)>ENTRY_REACH_M)continue;
          if(!observedOpen?.has(key)&&!previousExteriorOpens.has(key)){
            const clearance=doorBodyClearance(part,transform,bodies);
            if(!clearance.valid||clearance.blockers.length)continue;
          }
          requestedExteriorDoors.add(key);const names=users.get(key)??[];
          if(!names.includes(source.name))names.push(source.name);users.set(key,names);
        }
      }
    }
    // Once passage starts, both private and live exterior leaves wait for
    // everyone to clear the full swing before closing. An observed/prior open
    // leaf is required; a body near a closed door cannot create an opening.
    for(const [key,{part,transform}]of [...privateLeaves,...exteriorLeaves]){
      const privateLeaf=privateLeaves.has(key);
      if(!privateLeaf&&!liveExterior)continue;
      if(!observedOpen?.has(key)&&!(privateLeaf?previousPrivateOpens:previousExteriorOpens).has(key)
        &&!(privateLeaf?requestedPrivateDoors:requestedExteriorDoors).has(key))continue;
      const clearance=doorBodyClearance(part,transform,bodies);
      if(clearance.valid&&!clearance.blockers.length)continue;
      const names=users.get(key)??[];
      for(const bodyKey of clearance.valid?clearance.blockers:['unknown']){
        const label=bodyKey==='player'?'Your character':bodyKey.startsWith('companion:')?'A companion':bodyNames.get(bodyKey)??'Someone';
        if(!names.includes(label))names.push(label);
      }
      users.set(key,names);
    }
    privateUses=nextPrivateUses;
    previousPrivateOpens=new Set([...users.keys()].filter(key=>privateLeaves.has(key)));
    previousExteriorOpens=new Set([...users.keys()].filter(key=>exteriorLeaves.has(key)));
    for (const names of users.values()) names.sort();
    if (users.size === previous.size && [...users].every(([key, names]) => names.join('\0') === previous.get(key)?.join('\0'))) return previous;
    previous = users;
    return users;
  };
}
