/** Room access for the existing physical street planner. Open ground is not
 * restricted to road paint or plot rectangles. Actual room cells retain their
 * public/household meaning even when a door is open. This proposes no path,
 * opens no door, changes no source and never writes accepted resident feet. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 00:52:13
 * Dependents: components/World3D/residentStreetMotion.ts, components/World3D/residentWorldOwner.ts
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {TownBuildingVisit} from '@/systems/worldforge/town/townBuildingVisit';
import {buildingPlanSignature} from '@/systems/worldforge/interior/buildingSource';
import {blueprintSiteOrigin} from '@/systems/worldforge/interior/blueprintTypes';
import {PRIVATE_PURPOSES} from '@/systems/worldforge/interior/doors';
import {householdMemberIdentity} from '@/systems/worldforge/town/householdBrief';
import {siteOrientationFromQuad,sitePartLocalOffset} from '@/systems/worldforge/bridge/sitePartTransform';
import {groundSurfaceYM} from '@/systems/world3d/groundSurfaceYM';
import {BLUEPRINT_STOREY_FT} from '@/systems/world3d/buildingModels';
import {boundsOverlap,footprintBounds,footprintDistance,type FootprintPoint} from '@/systems/worldforge/props/propFootprint';
import {isValidGroundBodyFootprint,type GroundBodyFootprint} from './groundBuildingMotion';
import {publicBuildingRoom} from './publicBuildingDiscovery';

type Point={xM:number;yM:number;zM:number};
type Building=GroundWorld['buildings'][number];
type Cell={polygon:FootprintPoint[];bottom:number;top:number;roomId?:number;allowed:boolean};
export type ResidentStreetAccessResult={allowed:true}|{allowed:false;reason:'invalid-body'|'outside-ground'|'unresolved-building-source'|'private-room';siteId?:string;roomId?:number};
const FT=.3048,STOREY=BLUEPRINT_STOREY_FT*FT;

/** The resolver may read a retained plan or reconstruct an exact candidate.
 * Neither is trusted until its complete signature matches the mounted building.
 * A missing/mismatched plan refuses its actual floor area, not the entire lot.
 * Rebuild this transient policy when the source/resolver inputs change. */
export function createResidentStreetAccess(ground:GroundWorld,burgId:number,memberId:string,
 readVisit:(siteBurgId:number,plotId:number)=>TownBuildingVisit|null) {
 const rosters=ground.rosters.filter(r=>r.burgId===burgId);
 const people=rosters.flatMap(r=>r.occupants.filter(p=>p.householdMemberId===memberId));
 if(rosters.length!==1||people.length!==1)return null;
 const person=people[0],cache=new Map<Building,{known:boolean;cells:Cell[]}>();
 const sites=ground.buildings.flatMap(building=>{
  const match=/^wf-plot-(\d+)-(\d+)$/.exec(building.id);
  if(!match||building.cornersM.length<4)return [];
  const orientation=siteOrientationFromQuad(building.cornersM),c=Math.cos(orientation.rotationY),s=Math.sin(orientation.rotationY);
  const world=(x:number,z:number)=>({x:building.xM+x*c+z*s,z:building.zM-x*s+z*c});
  const rectangle=(x:number,z:number,w:number,d:number)=>[[-w/2,-d/2],[w/2,-d/2],[w/2,d/2],[-w/2,d/2]].map(([dx,dz])=>world(x+dx,z+dz));
  const surface=(building.waterfront?.baseY ?? groundSurfaceYM(ground,building.xM,building.zM));
  const floors=building.parts.filter(p=>p.walkSurface==='floor'&&!p.furnishing&&!p.door&&p.renderRole!=='tactical-only'
   &&[p.x,p.z,p.w,p.d,p.h,p.baseY??0].every(Number.isFinite)&&p.w>0&&p.d>0&&p.h>0).map(part=>{
    const offset=sitePartLocalOffset(part,orientation.doorZSign),bottom=surface+(part.baseY??0)+part.h;
    return {polygon:rectangle(offset.x,offset.z,part.w,part.d),bottom,top:bottom+STOREY,allowed:false};
   });
  if(!floors.length||!Number.isFinite(surface))return [];
  return [{building,burgId:Number(match[1]),plotId:Number(match[2]),orientation,world,floors,bounds:footprintBounds(floors.flatMap(f=>f.polygon))}];
 });
 const compile=(site:typeof sites[number]):{known:boolean;cells:Cell[]}=>{
  const previous=cache.get(site.building);if(previous)return previous;
  const unresolved=()=>{const result={known:false,cells:site.floors};cache.set(site.building,result);return result;};
  try{
  let visit:TownBuildingVisit|null=null;
  try{visit=readVisit(site.burgId,site.plotId);}catch{/* Unavailable source is a refusal, never a fresh-plan fallback here. */}
  const {building,plotId,world,orientation,floors}=site;
  const known=!!visit&&visit.plot.id===plotId&&visit.plan.buildingId===plotId
   &&!!building.blueprintSignature&&buildingPlanSignature(visit.plan)===building.blueprintSignature
   &&visit.isBusiness===(building.role==='market'||building.role==='workshop');
  if(!known)return unresolved();
  const origin=blueprintSiteOrigin(visit!.plan),household=visit!.household;
  const home=site.burgId===burgId&&person.homePlotId===plotId&&!!household
   &&household.members.filter((_,i)=>householdMemberIdentity(household,i)===memberId).length===1;
  const claim=building.occupants?.filter(p=>p.householdMemberId===memberId&&p.id===person.id);
  const privateAccess=home&&claim?.length===1?claim[0].privateDoorAccess:undefined;
  const cells:Cell[]=[];
  for(const floor of visit!.plan.floors){
   const support=floors.filter(f=>Math.abs((f.bottom-(building.waterfront?.baseY ?? groundSurfaceYM(ground,building.xM,building.zM)))-floor.level*STOREY)<.25);
   // Missing structural support cannot be supplied by a room label.
   if(!support.length)return unresolved();
   const bottom=Math.min(...support.map(f=>f.bottom));
   for(const room of floor.rooms){
    const owned=privateAccess?.profile==='private-room-leaves-v1'&&privateAccess.memberId===memberId
     ?privateAccess.routeRooms?.find(r=>r.level===floor.level&&r.roomId===room.id):undefined;
    const shared=!!publicBuildingRoom(visit!,floor.level,room.id)||home&&!PRIVATE_PURPOSES.includes(room.purpose);
    for(const cell of room.cells){
     if(!Number.isSafeInteger(cell.cx)||!Number.isSafeInteger(cell.cy))return unresolved();
     const allowed=shared||!!owned?.cells.some(c=>c.cx===cell.cx&&c.cy===cell.cy);
     const polygon=[[0,0],[5,0],[5,5],[0,5]].map(([dx,dz])=>world((cell.cx*5+dx-origin.x)*FT,(cell.cy*5+dz-origin.y)*FT*-orientation.doorZSign));
     cells.push({polygon,bottom,top:bottom+STOREY,roomId:room.id,allowed});
    }
   }
  }
  const result={known:true,cells};cache.set(building,result);return result;
  }catch{return unresolved();}
 };
 const acceptsFoot=(point:Point)=>[point.xM,point.yM,point.zM].every(Number.isFinite)
  &&point.xM>=0&&point.zM>=0&&point.xM<=ground.extentMetersX&&point.zM<=ground.extentMetersZ;
 const inspectBody=(point:Point,footprint:GroundBodyFootprint):ResidentStreetAccessResult=>{
  if(!isValidGroundBodyFootprint(footprint))return {allowed:false,reason:'invalid-body'};
  if(!acceptsFoot(point))return {allowed:false,reason:'outside-ground'};
  const c=Math.cos(footprint.yawRad),s=Math.sin(footprint.yawRad),m=footprint.marginM??0;
  const hull=[[footprint.minXM-m,footprint.minZM-m],[footprint.maxXM+m,footprint.minZM-m],[footprint.maxXM+m,footprint.maxZM+m],[footprint.minXM-m,footprint.maxZM+m]]
   .map(([x,z])=>({x:point.xM+x*c+z*s,z:point.zM-x*s+z*c}));
  if(hull.some(p=>p.x<0||p.z<0||p.x>ground.extentMetersX||p.z>ground.extentMetersZ))return {allowed:false,reason:'outside-ground'};
  const bounds=footprintBounds(hull);
  for(const site of sites){
   if(!boundsOverlap(bounds,site.bounds))continue;
   const region=compile(site);
   for(const cell of region.cells)if(!cell.allowed&&point.yM>=cell.bottom-.08&&point.yM<cell.top-.08
    &&footprintDistance(hull,cell.polygon)<=1e-8)return {allowed:false,reason:region.known?'private-room':'unresolved-building-source',siteId:site.building.id,...(cell.roomId===undefined?{}:{roomId:cell.roomId})};
  }
  return {allowed:true};
 };
 return {acceptsFoot,inspectBody,acceptsBody:(point:Point,footprint:GroundBodyFootprint)=>inspectBody(point,footprint).allowed};
}
