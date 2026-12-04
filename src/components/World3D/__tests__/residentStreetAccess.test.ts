import {describe,expect,it,vi} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {TownBuildingVisit} from '@/systems/worldforge/town/townBuildingVisit';
import {buildingPlanSignature} from '@/systems/worldforge/interior/buildingSource';
import {siteOrientationFromQuad} from '@/systems/worldforge/bridge/sitePartTransform';
import {groundSurfaceYM} from '@/systems/world3d/groundSurfaceYM';
import {createResidentStreetAccess} from '../residentStreetAccess';

const shape={minXM:-.1,maxXM:.1,minZM:-.1,maxZM:.1,yawRad:0};
function fixture(yaw=0,mirror=1){
 const visit={plot:{id:1},isBusiness:true,plan:{buildingId:1,type:'shop',widthFt:20,depthFt:20,
  floors:[{level:0,rooms:[{id:1,isMain:true,purpose:'shopfront',cells:[{cx:1,cy:1}]},
   {id:2,isMain:false,purpose:'bedroom',cells:[{cx:2,cy:1}]}]}]},
  household:{homeId:'b1',members:[{memberId:'b1:head',role:'head',name:'Keeper'}]}} as unknown as TownBuildingVisit;
 const cosine=Math.cos(yaw),sine=Math.sin(yaw);
 const building={id:'wf-plot-1-1',xM:20,zM:20,role:'market',blueprintSignature:buildingPlanSignature(visit.plan),
  cornersM:[[-3,-3],[3,-3],[3,3],[-3,3]].map(([x,z])=>({x:20+x*cosine+z*mirror*sine,z:20-x*sine+z*mirror*cosine})),
  parts:[{x:0,z:0,w:6,d:6,h:.12,walkSurface:'floor'}],occupants:[] as NonNullable<GroundWorld['buildings'][number]['occupants']>};
 const ground={cols:40,rows:40,heights:Array(1600).fill(0),extentMetersX:60,extentMetersZ:60,
  buildings:[building],rosters:[{burgId:1,occupants:[{id:7,householdMemberId:'b1:head',homePlotId:4,name:'Keeper'}]}]} as unknown as GroundWorld;
 const read=vi.fn(()=>visit),orientation=siteOrientationFromQuad(building.cornersM),c=Math.cos(orientation.rotationY),s=Math.sin(orientation.rotationY);
 const at=(xFt:number,zFt:number)=>{const x=(xFt-10)*.3048,z=(zFt-10)*.3048*-orientation.doorZSign;
  return {xM:20+x*c+z*s,zM:20-x*s+z*c,yM:groundSurfaceYM(ground,20,20)+.12};};
 return {visit,building,ground,read,at,policy:()=>createResidentStreetAccess(ground,1,'b1:head',read)!};
}
describe('source-bound room policy for resident street routes',()=>{
 it('admits open outdoor ground and a real public room without turning a bedroom public',()=>{
  const f=fixture(),policy=f.policy(),before=JSON.stringify({ground:f.ground,visit:f.visit});
  expect(policy.acceptsBody({xM:5,zM:5,yM:0},shape)).toBe(true);
  expect(f.read).not.toHaveBeenCalled();
  expect(policy.acceptsBody(f.at(7.5,7.5),shape)).toBe(true);
  expect(policy.inspectBody(f.at(12.5,7.5),shape)).toMatchObject({allowed:false,reason:'private-room',roomId:2});
  expect(JSON.stringify({ground:f.ground,visit:f.visit})).toBe(before);
 });
 it('checks shoulders and swept footprints across the public/private boundary',()=>{
  const f=fixture(),policy=f.policy(),point=f.at(9,7.5);
  expect(policy.acceptsBody(point,shape)).toBe(true);
  expect(policy.acceptsBody(point,{...shape,minXM:-1,maxXM:1,minZM:-1,maxZM:1})).toBe(false);
 });
 it.each([[.7,1],[-2.2,1],[.7,-1],[-2.2,-1]])('retains actual rotated/mirrored room boundaries at yaw %s mirror %s',(yaw,mirror)=>{
  const f=fixture(yaw,mirror),policy=f.policy();
  expect(policy.acceptsBody(f.at(7.5,7.5),shape)).toBe(true);
  expect(policy.inspectBody(f.at(12.5,7.5),shape)).toMatchObject({allowed:false,reason:'private-room',roomId:2});
 });
 it('keeps an open courtyard usable inside the actual lot and structural floor',()=>{
  const f=fixture();
  // No source room occupies this floor patch. Neither paving nor the lot
  // rectangle turns it into a private interior or a required road corridor.
  expect(f.policy().acceptsBody(f.at(17.5,17.5),shape)).toBe(true);
 });
 it.each(['missing','mismatched','wrong-role','throws'])('refuses %s room evidence only on the real floor area',kind=>{
  const f=fixture();
  if(kind==='missing')f.read.mockReturnValue(null as never);
  if(kind==='mismatched')f.building.blueprintSignature='different';
  if(kind==='wrong-role')f.building.role='residential';
  if(kind==='throws')f.read.mockImplementation(()=>{throw Error('Source unavailable');});
  const policy=f.policy();
  expect(policy.inspectBody(f.at(7.5,7.5),shape)).toMatchObject({allowed:false,reason:'unresolved-building-source'});
  expect(policy.acceptsBody({xM:5,zM:5,yM:0},shape)).toBe(true);
 });
 it('requires an exact household join and own private-room claim',()=>{
  const f=fixture();f.visit.isBusiness=false;f.building.role='residential';
  f.ground.rosters[0].occupants[0].homePlotId=1;
  expect(f.policy().acceptsBody(f.at(7.5,7.5),shape)).toBe(true);
  expect(f.policy().acceptsBody(f.at(12.5,7.5),shape)).toBe(false);
  f.building.occupants.push({id:7,householdMemberId:'b1:head',privateDoorAccess:{profile:'private-room-leaves-v1',memberId:'b1:head',
   doors:[],routeRooms:[{level:0,roomId:2,cells:[{cx:2,cy:1}]}],routeStairs:[]}} as never);
  expect(f.policy().acceptsBody(f.at(12.5,7.5),shape)).toBe(true);
  // A matching room id cannot borrow a different cell claim.
  f.building.occupants[0].privateDoorAccess!.routeRooms![0].cells=[{cx:9,cy:9}];
  expect(f.policy().acceptsBody(f.at(12.5,7.5),shape)).toBe(false);
  f.visit.household!.members[0].memberId='someone-else';
  expect(f.policy().acceptsBody(f.at(7.5,7.5),shape)).toBe(false);
 });
 it('does not borrow home membership in a neighboring town with the same plot number',()=>{
  const f=fixture();f.visit.isBusiness=false;f.building.role='residential';f.building.id='wf-plot-2-1';
  f.ground.rosters[0].occupants[0].homePlotId=1;
  expect(f.policy().acceptsBody(f.at(7.5,7.5),shape)).toBe(false);
  expect(f.read).toHaveBeenCalledWith(2,1);
 });
 it('rejects ambiguous people, invalid bodies and a whole body outside the loaded ground',()=>{
  const f=fixture(),policy=f.policy();
  expect(policy.inspectBody({xM:.05,zM:5,yM:0},shape)).toMatchObject({allowed:false,reason:'outside-ground'});
  expect(policy.inspectBody(f.at(7.5,7.5),{...shape,yawRad:NaN})).toMatchObject({allowed:false,reason:'invalid-body'});
  f.ground.rosters[0].occupants.push({...f.ground.rosters[0].occupants[0]});
  expect(f.policy()).toBeNull();
 });
});
