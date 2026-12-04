/** Follow real paths from accepted feet; private approaches need both physical
 * reach and turning room and never open a door or borrow a bedroom claim. */
import {describe,it,expect,vi} from 'vitest';
import * as groundMotion from '../groundBuildingMotion';
import * as THREE from 'three';
import {cancelResidentInteriorPlanning,advanceResidentInteriorRoute,heldResidentFoot,findResidentDoorApproach,residentRouteRegion,residentRouteRadius,createResidentPlanningFrameBudget,type ResidentInteriorRouteContext,type ResidentInteriorRouteState} from '../residentInteriorMotion';
import {createResidentDoorSampler} from '../residentDoorUse';
import type {BuildingOccupantRender,LoadedChunk} from '@/systems/world3d/types';
import {actorSpaceOverlaps,canActorTurn} from '../actorPersonalSpace';
import {doorBodyClearance} from '../doorBodyClearance';
import {resolveGroundWalk} from '../groundBuildingMotion';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {SitePart} from '@/systems/worldforge/bridge/interiorParts';
import {buildInteriorParts} from '@/systems/worldforge/bridge/interiorParts';
import {residentPrivateDoorAccess} from '@/systems/worldforge/bridge/buildingOccupancy';
import {computeOccupancy} from '@/systems/worldforge/interior/occupancy';
import {proposeHouseholdLivingPlan} from '@/systems/worldforge/interior/householdLivingPlan';
import observed from '@/systems/worldforge/interior/__tests__/fixtures/observedBuildingSources.json';
import type {ObservedBuildingSource} from '@/systems/worldforge/interior/buildingSource';
import {canonicalTownSeedPath} from '@/systems/worldforge/town/canonicalTown';
import {siteDoorKey} from '@/systems/worldforge/bridge/sitePartTransform';
const key='resident:test';

function narrowGoal(){
 const from={xM:100,yM:.12,zM:98.5},goal={xM:100,yM:.12,zM:102};
 const footprint={minXM:-.4,maxXM:.4,minZM:-.18,maxZM:.18,yawRad:0};
 const body={...from,radiusM:.44,heightM:1.8,footprint};
 const ground={cols:1,rows:1,heights:[0],buildings:[{id:'narrow-workplace',xM:100,zM:100,
  cornersM:[{x:96,z:96},{x:104,z:96},{x:104,z:104},{x:96,z:104}],parts:[
   {x:0,z:0,w:8,d:8,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'},
   ...[-.35,.35].map(x=>({x,z:1.6,w:.1,d:2.5,h:2,baseY:.12,colorHex:'#bbb'}))]}]} as unknown as GroundWorld;
 const context:ResidentInteriorRouteContext={ground,key,body,bodies:new Map([[key,body]]),doors:[],policyToken:{},
  query:{bodyRadiusM:.44,standingHeightM:1.8,doors:new Set(),grid:{originXM:100,originZM:100,yawRad:0,stepM:.1},maxNodes:1200,
   acceptsFoot:p=>Math.abs(p.xM-100)<3&&p.zM>97&&p.zM<103&&Math.abs(p.yM-.12)<.02}};
 return {from,goal,context};
}

describe('a real turn before a narrow route proposal',()=>{
 it('makes turning room while the destination is occupied, then waits for that resident to leave',()=>{
  const fixture=narrowGoal(),from={...fixture.from,zM:100.1},goal=fixture.goal,context=fixture.context,state:ResidentInteriorRouteState={};
  context.query.acceptsBody=()=>true;
  context.body={...context.body,...from};context.bodies.set(key,context.body);
  const neighbor={...goal,radiusM:.15,heightM:1.8,footprint:{minXM:-.1,maxXM:.1,minZM:-.1,maxZM:.1,yawRad:0}};
  context.bodies.set('waiting-resident',neighbor);
  let point=from,retreated=false,turned=false,reached=false,waitingFrames=0;
  let waitingPose:typeof from|undefined;
  const walk=()=>{
   const before=context.body,step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(canActorTurn(point,key,before,step.rotationY,context.bodies)).toBe(true);
   expect(groundMotion.canGroundBodyTurn(context.ground,point,1.8,{...before.footprint!,marginM:0},step.rotationY,new Set())).toBe(true);
   const next={...before,...step.position,footprint:{...before.footprint!,yawRad:step.rotationY}};
   expect(actorSpaceOverlaps(step.position,key,next,context.bodies)).toBe(false);
   expect(groundMotion.isGroundBodyClear(context.ground,step.position,1.8,{...next.footprint,marginM:0},new Set())).toBe(true);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   retreated||=step.position.zM<100;turned||=Math.abs(step.rotationY)>1;
   const bay=state.turnApproach;
   if(bay?.waitFor?.includes('waiting-resident')&&Math.hypot(step.position.xM-bay.position.xM,step.position.zM-bay.position.zM)<.025
     &&Math.abs(step.rotationY-bay.facing)<1e-6){
    if(waitingPose)expect(step.position).toEqual(waitingPose);
    else waitingPose={...step.position};
    waitingFrames++;
   }
   point=step.position;context.body=next;context.bodies.set(key,next);
   reached=step.status==='at-station';
  };
  // A frozen destination is omitted only from the proposal beyond the turn.
  // The resident must actually back out, and may never walk through its owner.
  for(let frame=0;frame<1200;frame++)walk();
  expect(retreated).toBe(true);expect(turned).toBe(true);expect(reached).toBe(false);
  expect(waitingFrames).toBeGreaterThan(20);
  expect(context.bodies.get('waiting-resident')).toEqual(neighbor);
  context.bodies.delete('waiting-resident');
  for(let frame=0;frame<1200&&!reached;frame++)walk();
  expect(reached).toBe(true);expect(Math.hypot(point.xM-goal.xM,point.yM-goal.yM,point.zM-goal.zM)).toBeLessThan(.025);
 });
 it('backs into a supported clear turning stance instead of rotating through the doorway',()=>{
  const fixture=narrowGoal(),from={...fixture.from,zM:100.1},goal=fixture.goal,context=fixture.context,state:ResidentInteriorRouteState={};
  context.body={...context.body,...from};context.bodies.set(key,context.body);
  const footprint={...context.body.footprint!,marginM:0};
  expect(groundMotion.isGroundBodyClear(context.ground,from,1.8,footprint,new Set())).toBe(true);
  expect(groundMotion.canGroundBodyTurn(context.ground,from,1.8,footprint,Math.PI/2,new Set())).toBe(false);
  let point=from,retreated=false,turned=false,reached=false;
  for(let frame=0;frame<30000;frame++){
   const before=context.body,step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(groundMotion.canGroundBodyTurn(context.ground,point,1.8,{...before.footprint!,marginM:0},step.rotationY,new Set())).toBe(true);
   expect(groundMotion.isGroundBodyClear(context.ground,step.position,1.8,{...before.footprint!,yawRad:step.rotationY,marginM:0},new Set())).toBe(true);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   retreated||=step.position.zM<100;turned||=Math.abs(step.rotationY)>.1;
   point=step.position;context.body={...before,...point,footprint:{...before.footprint!,yawRad:step.rotationY}};context.bodies.set(key,context.body);
   if(step.status==='at-station'){reached=true;break;}
  }
  expect(retreated).toBe(true);expect(turned).toBe(true);expect(reached).toBe(true);
  expect(Math.hypot(point.xM-goal.xM,point.yM-goal.yM,point.zM-goal.zM)).toBeLessThan(.025);
 });
 it('turns in clear standing space before planning the sideways passage',()=>{
  const {from,goal,context}=narrowGoal(),state:ResidentInteriorRouteState={};
  expect(groundMotion.isGroundBodyClear(context.ground,goal,1.8,{...context.body.footprint!,marginM:0},new Set())).toBe(false);
  expect(groundMotion.isGroundBodyClear(context.ground,goal,1.8,{...context.body.footprint!,yawRad:Math.PI/2,marginM:0},new Set())).toBe(true);
  expect(groundMotion.canGroundBodyTurn(context.ground,from,1.8,{...context.body.footprint!,marginM:0},Math.PI/2,new Set())).toBe(true);
  expect(canActorTurn(from,key,context.body,Math.PI/2,context.bodies)).toBe(true);
  let first=advanceResidentInteriorRoute(from,goal,.1,context,state);
  for(let frame=0;frame<1000&&first.rotationY===0;frame++)first=advanceResidentInteriorRoute(from,goal,.1,context,state);
  expect(first.position).toEqual(from);expect(first.moving).toBe(false);
  expect(first.rotationY).toBeCloseTo(Math.PI/2);
  context.body={...context.body,footprint:{...context.body.footprint!,yawRad:first.rotationY}};
  context.bodies.set(key,context.body);
  let point=from,reached=false;
  for(let frame=0;frame<3000;frame++){
   const before=context.body,step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(groundMotion.canGroundBodyTurn(context.ground,point,1.8,{...before.footprint!,marginM:0},step.rotationY,new Set())).toBe(true);
   expect(canActorTurn(point,key,before,step.rotationY,context.bodies)).toBe(true);
   expect(groundMotion.isGroundBodyClear(context.ground,step.position,1.8,{...before.footprint!,yawRad:step.rotationY,marginM:0},new Set())).toBe(true);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   point=step.position;context.body={...before,...point,footprint:{...before.footprint!,yawRad:step.rotationY}};context.bodies.set(key,context.body);
   if(step.status==='at-station'){reached=true;break;}
  }
  expect(reached).toBe(true);expect(Math.hypot(point.xM-goal.xM,point.yM-goal.yM,point.zM-goal.zM)).toBeLessThan(.025);
 });
 it('does not turn through a neighbor or consume a zero-time step',()=>{
  const {from,goal,context}=narrowGoal(),state:ResidentInteriorRouteState={};
  expect(advanceResidentInteriorRoute(from,goal,0,context,state).rotationY).toBe(0);
  context.bodies.set('neighbor',{xM:100,yM:.12,zM:98.96,radiusM:.12,heightM:1.8,footprint:{minXM:-.1,maxXM:.1,minZM:-.1,maxZM:.1,yawRad:0}});
  const neighbor={...context.bodies.get('neighbor')!};
  let point=from;
  for(let frame=0;frame<100;frame++){
   const before=context.body,step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(canActorTurn(point,key,before,step.rotationY,context.bodies)).toBe(true);
   expect(actorSpaceOverlaps(step.position,key,{...before,...step.position,footprint:{...before.footprint!,yawRad:step.rotationY}},context.bodies)).toBe(false);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   point=step.position;context.body={...before,...point,footprint:{...before.footprint!,yawRad:step.rotationY}};context.bodies.set(key,context.body);
  }
  expect(context.bodies.get('neighbor')).toEqual(neighbor);
 });
 it('retains facing until the complete turn clears canonical solids',()=>{
  const {from,goal,context}=narrowGoal(),state:ResidentInteriorRouteState={};
  context.ground.buildings[0].parts.push(...[-.28,.28].flatMap(x=>[-.28,.28].map(z=>({x,z:z-1.5,w:.08,d:.08,h:2,baseY:.12,colorHex:'#bbb'}))));
  const foot={...context.body.footprint!,marginM:0};
  expect(groundMotion.isGroundBodyClear(context.ground,from,1.8,foot,new Set())).toBe(true);
  expect(groundMotion.canGroundBodyTurn(context.ground,from,1.8,foot,Math.PI/2,new Set())).toBe(false);
  expect(groundMotion.canGroundBodyTurn(context.ground,from,1.8,foot,-Math.PI/2,new Set())).toBe(false);
  let point=from;
  for(let frame=0;frame<100;frame++){
   const before=context.body,step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(groundMotion.canGroundBodyTurn(context.ground,point,1.8,{...before.footprint!,marginM:0},step.rotationY,new Set())).toBe(true);
   expect(groundMotion.isGroundBodyClear(context.ground,step.position,1.8,{...before.footprint!,yawRad:step.rotationY,marginM:0},new Set())).toBe(true);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   point=step.position;context.body={...before,...point,footprint:{...before.footprint!,yawRad:step.rotationY}};context.bodies.set(key,context.body);
  }
 });
 it('does not seek a turning stance for a destination outside its source permission',()=>{
  const {from,goal,context}=narrowGoal(),state:ResidentInteriorRouteState={};
  context.query.acceptsFoot=p=>p.zM<100;
  for(let frame=0;frame<100;frame++){
   const step=advanceResidentInteriorRoute(from,goal,.1,context,state);
   expect(step.position).toEqual(from);expect(step.rotationY).toBe(0);
  }
 });
});
const floor:SitePart={x:0,z:0,w:8,d:8,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'};
function room(){
 const wall:SitePart={x:0,z:0,w:.1,d:3,h:3,baseY:0,colorHex:'#bbb'};
 const ground={cols:1,rows:1,heights:[0],buildings:[{id:'home',xM:100,zM:100,cornersM:[{x:96,z:96},{x:104,z:96},{x:104,z:104},{x:96,z:104}],parts:[floor,wall]}]} as unknown as GroundWorld;
 const from={xM:98,yM:.12,zM:100},goal={xM:102,yM:.12,zM:100};
 const body={...from,radiusM:.3,heightM:1.9};
 const context:ResidentInteriorRouteContext={ground,key,body,bodies:new Map([[key,body]]),doors:[],policyToken:{},
  query:{bodyRadiusM:.3,standingHeightM:1.9,doors:new Set(),grid:{originXM:100,originZM:100,yawRad:0,stepM:.25},maxNodes:1000,
   acceptsFoot:p=>Math.abs(p.xM-100)<=3&&Math.abs(p.zM-100)<=3&&Math.abs(p.yM-.12)<.02}};
 return {from,goal,context};
}
// Door changes elsewhere must not starve a multi-frame proposal. These tests
// retain real floor/wall/door checks and walk accepted feet, rather than only
// checking whether a cached search object survives.
describe('cooperative resident proposals across live door changes',()=>{
 it('finishes the furniture detour while a distant door repeatedly changes',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  const distant:SitePart={x:0,z:0,w:1.4,d:.12,h:2.3,colorHex:'#aaa',door:{id:'remote',level:0,index:0,axis:'x',swingX:0,swingZ:1}};
  context.ground.buildings.push({id:'remote',xM:150,zM:150,cornersM:[{x:148,z:148},{x:152,z:148},{x:152,z:152},{x:148,z:152}],parts:[distant]} as never);
  const door=siteDoorKey('remote',distant),budget=createResidentPlanningFrameBudget(100,8,()=>0);
  context.planningFrame={id:0,budget};
  const first=advanceResidentInteriorRoute(from,goal,.1,context,state),pending=state.pending?.search;
  expect(first.position).toEqual(from);expect(pending).toBeDefined();
  context.query.doors=new Set([door]);context.planningFrame.id=1;
  const second=advanceResidentInteriorRoute(from,goal,.1,context,state);
  expect(second.position).toEqual(from);expect(state.pending?.search).toBe(pending);
  let point=second.position,side=0;
  for(let frame=2;frame<3000;frame++){
   context.query.doors=new Set(Math.floor(frame/7)%2?[door]:[]);context.planningFrame.id=frame;
   const step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   expect(resolveGroundWalk(context.ground,point,step.position,context.query.doors,undefined,1.9,.3).blocked).toBe(false);
   point=step.position;side=Math.max(side,Math.abs(point.zM-100));
   context.body={...context.body,...point};context.bodies.set(key,context.body);
   if(step.status==='at-station'){expect(point).toEqual(goal);expect(side).toBeGreaterThan(1.8);return;}
  }
  throw Error('Unrelated door changes prevented a real furniture detour');
 });

 function corridor(){
  const f=room(),part={...f.context.ground.buildings[0].parts[1],door:{id:'gate',level:0,index:0,axis:'y' as const,swingX:1,swingZ:0}};
  f.context.ground.buildings[0].parts[1]=part;
  f.context.query.acceptsFoot=p=>p.xM>=97&&p.xM<=103&&Math.abs(p.zM-100)<.3&&Math.abs(p.yM-.12)<.02;
  const door=siteDoorKey('home',part),budget=createResidentPlanningFrameBudget(100,8,()=>0);
  f.context.planningFrame={id:0,budget};return {...f,door};
 }
 it('rechecks a newly closed real door before following an older open-door proposal',()=>{
  const {from,goal,context,door}=corridor(),state:ResidentInteriorRouteState={};
  context.query.doors=new Set([door]);
  expect(resolveGroundWalk(context.ground,from,goal,context.query.doors,undefined,1.9,.3).blocked).toBe(false);
  advanceResidentInteriorRoute(from,goal,.1,context,state);expect(state.pending).toBeDefined();
  context.query.doors=new Set();let point=from;
  for(let frame=1;frame<600;frame++){
   context.planningFrame!.id=frame;const step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(step.position.xM).toBeLessThan(99.7);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   point=step.position;context.body={...context.body,...point};context.bodies.set(key,context.body);
  }
  context.query.doors=new Set([door]);
  for(let frame=600;frame<1600;frame++){
   context.planningFrame!.id=frame;const step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(resolveGroundWalk(context.ground,point,step.position,context.query.doors,undefined,1.9,.3).blocked).toBe(false);
   point=step.position;context.body={...context.body,...point};context.bodies.set(key,context.body);
   if(step.status==='at-station'){expect(point).toEqual(goal);return;}
  }
  throw Error('The resident did not resume after the real door reopened');
 });
 it.each(['replace','mutate'] as const)('does not cache an old closed-door refusal after opening a door by %s',style=>{
  const {from,goal,context,door}=corridor(),state:ResidentInteriorRouteState={};
  advanceResidentInteriorRoute(from,goal,.1,context,state);expect(state.pending).toBeDefined();
  if(style==='replace')context.query.doors=new Set([door]);else (context.query.doors as Set<string>).add(door);
  let point=from;
  for(let frame=1;frame<2000;frame++){
   context.planningFrame!.id=frame;const step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   expect(resolveGroundWalk(context.ground,point,step.position,context.query.doors,undefined,1.9,.3).blocked).toBe(false);
   point=step.position;context.body={...context.body,...point};context.bodies.set(key,context.body);
   if(step.status==='at-station'){expect(point).toEqual(goal);return;}
  }
  throw Error('A completed old refusal prevented walking through the now-open door');
 });
 it('still cancels a pending proposal when its source policy changes',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  context.planningFrame={id:0,budget:createResidentPlanningFrameBudget(100,8,()=>0)};
  advanceResidentInteriorRoute(from,goal,.1,context,state);const pending=state.pending!.search,cancel=vi.spyOn(pending,'cancel');
  context.policyToken={};context.planningFrame.id=1;
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
  expect(cancel).toHaveBeenCalledOnce();expect(state.pending?.search).not.toBe(pending);
 });
});

function walk(from:{xM:number;yM:number;zM:number},goal:typeof from,context:ResidentInteriorRouteContext,frames=30000){
 const state:ResidentInteriorRouteState={},points=[{...from}];let step;
 for(let i=0;i<frames;i++){const start=points.at(-1)!;step=advanceResidentInteriorRoute(start,goal,.1,context,state);points.push(step.position);
  expect(Math.hypot(step.position.xM-start.xM,step.position.zM-start.zM)).toBeLessThanOrEqual(.120001);
  const physical=resolveGroundWalk(context.ground,start,step.position,context.query.doors,context.query.surfaces,context.query.standingHeightM,context.query.bodyRadiusM);
  expect(physical.blocked).toBe(false);expect(physical.yM).toBeCloseTo(step.position.yM,6);
  context.body={...context.body,...step.position};context.bodies.set(context.key,context.body);
  if(step.status==='at-station'||step.status==='waiting-for-door')break;
 }
 return {points,step:step!,state};
}
// Planning now holds accepted feet across frames. These tests retain the
// physical trip assertions and allow bounded slices before the first step.
function planned(from:{xM:number;yM:number;zM:number},goal:typeof from,context:ResidentInteriorRouteContext,state:ResidentInteriorRouteState){
 for(let frame=0;frame<30000;frame++){
  const step=advanceResidentInteriorRoute(from,goal,.1,context,state);
  if(step.status!=='planning')return step;
  expect(step.position).toEqual(from);expect(step.moving).toBe(false);
 }
 throw new Error('Planning did not settle within bounded slices');
}

describe('physical resident route following',()=>{
 it('takes a furniture detour at bounded speed instead of snapping to the hourly station',()=>{
  const {from,goal,context}=room(),out=walk(from,goal,context);
  expect(out.step.position).toEqual(goal);expect(out.points.some(p=>Math.abs(p.zM-100)>1.8)).toBe(true);
  expect(out.points.length).toBeGreaterThan(35);
 });
 it('stops for a newly occupied segment and replans after the body leaves',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  const first=planned(from,goal,context,state);
  const next=state.points![0];context.bodies.set('player',{...next,radiusM:.5,heightM:1.9});
  const blocked=advanceResidentInteriorRoute(first.position,goal,.1,context,state);
  // This fixture places the new body inside the resident's current body.
  // Contact recovery now makes room instead of freezing at that overlap;
  // the player's accepted position stays fixed and contact cannot deepen.
  const player=context.bodies.get('player')!;
  expect(Math.hypot(blocked.position.xM-player.xM,blocked.position.zM-player.zM)).toBeGreaterThanOrEqual(Math.hypot(first.position.xM-player.xM,first.position.zM-player.zM));
  expect(context.bodies.get('player')).toEqual({...next,radiusM:.5,heightM:1.9});
  expect(Math.hypot(blocked.position.xM-first.position.xM,blocked.position.zM-first.position.zM)).toBeLessThanOrEqual(.120001);
  context.bodies.delete('player');let point=blocked.position;
  for(let i=0;i<30000;i++)point=advanceResidentInteriorRoute(point,goal,.1,context,state).position;
  expect(point).toEqual(goal);
 });
 it('keeps accepted feet after source/door/policy changes or a clock destination jump',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  const first=planned(from,goal,context,state);
  const changed={...context,ground:{...context.ground},policyToken:{},query:{...context.query,doors:new Set(['changed']),acceptsFoot:()=>false}};
  expect(advanceResidentInteriorRoute(first.position,{...goal,yM:3.12},.1,changed,state).position).toEqual(first.position);
  expect(advanceResidentInteriorRoute(first.position,goal,NaN,context,state).position).toEqual(first.position);
 });
 it('reuses a static refusal and waits for malformed body measurements',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  // Occupied goals may now have a proposal, while physical steps still wait.
  // This cache case needs a genuinely forbidden destination, not a bystander.
  const permitted=context.query.acceptsFoot;context.query.acceptsFoot=p=>permitted(p)&&Math.hypot(p.xM-goal.xM,p.zM-goal.zM)>.1;
  planned(from,goal,context,state);const refusal=state.failureFingerprint;
  expect(refusal).toBeDefined();expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);expect(state.failureFingerprint).toBe(refusal);
  context.bodies.set('player',{xM:101,yM:.12,zM:100,radiusM:NaN,heightM:1.9});
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
 });
 it('covers measured asymmetric corners and refuses malformed bodies',()=>{
  expect(residentRouteRadius({xM:0,yM:0,zM:0,radiusM:.3,heightM:1.8,footprint:{minXM:-.6,maxXM:.7,minZM:-.2,maxZM:.4,yawRad:1}})).toBeCloseTo(Math.hypot(.7,.4));
  expect(residentRouteRadius({xM:0,yM:0,zM:0,radiusM:NaN,heightM:1.8})).toBeNaN();
  const {from,goal,context}=room();context.body.radiusM=.6;expect(advanceResidentInteriorRoute(from,goal,.1,context,{}).position).toEqual(from);
 });
});
function house(yaw=0,sign=-1){
 const home=observed.home as unknown as ObservedBuildingSource,seed=canonicalTownSeedPath(home.worldSeed,home.burgId);
 const out=proposeHouseholdLivingPlan(home.plan,seed,{ageByTag:{'child:0':8,'child:1':9,'child:2':4,'child:3':8,'child:4':4},privateDoorLeaves:true})!;
 const occupancy=computeOccupancy(out.plan,home.household!,{worksAtHome:false});
 const access=residentPrivateDoorAccess(out.plan,home.household!,occupancy.claims,0)!;
 const parts=buildInteriorParts({id:34,role:'house',storeys:4,footprint:[[0,0],[30,0],[30,20],[0,20]]},seed,12.192,[],out.plan);
 const project=(x:number,z:number)=>{const p=new THREE.Vector3((x-15)*.3048,0,(z-10)*.3048*-sign).applyAxisAngle(new THREE.Vector3(0,1,0),yaw);return {xM:100+p.x,zM:100+p.z};};
 const ground={cols:1,rows:1,heights:[0],buildings:[{id:'home',xM:100,zM:100,cornersM:[[0,0],[30,0],[30,20],[0,20]].map(([x,z])=>{const p=project(x,z);return {x:p.xM,z:p.zM};}),parts}]} as unknown as GroundWorld;
 const transform={groupX:100,groupZ:100,surfaceY:0,rotationY:yaw,doorZSign:sign};
 const floorTops=new Map(out.plan.floors.map(f=>[f.level,.12192+f.level*3.048]));
 const region=residentRouteRegion(access,access.memberId,transform,{x:15,y:10},floorTops)!;
 const part=parts.find(p=>p.door?.id===access.doors[0].id)!;
 const foot=(normal:number,along:number)=>{const x=part.x+part.door!.swingX*normal+(part.door!.axis==='x'?along:0),z=part.z+part.door!.swingZ*normal+(part.door!.axis==='y'?along:0);
  const p=new THREE.Vector3(x,0,z*-sign).applyAxisAngle(new THREE.Vector3(0,1,0),yaw);return {xM:100+p.x,zM:100+p.z,yM:part.baseY!};};
 const from=foot(-.8,-1.35),goal=foot(.8,0),body={...from,radiusM:.3,heightM:1.9};
 const context:ResidentInteriorRouteContext={ground,key,body,bodies:new Map([[key,body]]),doors:[{part,transform}],policyToken:access,
  query:{bodyRadiusM:.3,standingHeightM:1.9,doors:new Set(),grid:{originXM:100,originZM:100,yawRad:yaw,stepM:.1524},maxNodes:3000,acceptsFoot:region}};
 return {out,access,region,project,ground,transform,part,from,goal,context,floorTops};
}
describe('source household regions and claimed door approaches',()=>{
 for(const [yaw,sign]of [[0,-1],[.73,1]])it('reaches a clear operating stance and waits for the existing door owner: '+yaw+'/'+sign,()=>{
  const h=house(yaw,sign),snapshot=structuredClone(h.out);
  expect(h.region(h.from)).toBe(true);expect(h.region(h.goal)).toBe(true);
  const approach=findResidentDoorApproach(h.from,h.context);expect(approach).not.toBeNull();
  if(!approach)return;
  const actual={...h.context.body,...approach.at(-1)!},bodies=new Map(h.context.bodies);bodies.set(key,actual);
  expect(doorBodyClearance(h.part,h.transform,bodies)).toEqual({valid:true,blockers:[]});
  const waiting=walk(h.from,h.goal,h.context);expect(waiting.step.status).toBe('waiting-for-door');
  expect(h.context.query.doors.size).toBe(0);
  // Opening belongs to the separate admitted owner. The follower consumes its
  // observed state, invalidates the stance path and continues physically.
  h.context.query.doors=new Set([siteDoorKey('home',h.part)]);h.context.doors=[];
  let position=waiting.step.position;
  for(let i=0;i<180;i++){const step=advanceResidentInteriorRoute(position,h.goal,.1,h.context,waiting.state);position=step.position;h.context.body={...h.context.body,...position};h.context.bodies.set(key,h.context.body);if(step.status==='at-station')break;}
  expect(Math.hypot(position.xM-h.goal.xM,position.zM-h.goal.zM,position.yM-h.goal.yM)).toBeLessThan(.025);
  expect(h.out).toEqual(snapshot);
 });
 it('the existing source/body-backed door owner admits a physically reached stance',()=>{
  const h=house(.73,1),home=observed.home as unknown as ObservedBuildingSource,sid='wf-plot-675-34',residentKey='675:'+h.access.memberId,bodyKey='resident:'+residentKey;
  const ownRoom=h.access.doors[0],door=h.out.plan.floors.find(f=>f.level===ownRoom.level)!.doors[h.part.door!.index];
  const own={xFt:door.x+door.openDir.nx*2.5,yFt:door.y+door.openDir.ny*2.5,level:ownRoom.level,roomId:ownRoom.roomId,activity:'sleeping' as const};
  const shared={...own,xFt:door.x-door.openDir.nx*2.5,yFt:door.y-door.openDir.ny*2.5,roomId:2,activity:'chores' as const};
  const occ:BuildingOccupantRender={id:84,burgId:675,householdMemberId:h.access.memberId,name:home.household!.members[0].name,ageBand:'adult',body:{} as never,
   privateDoorAccess:h.access,stationsByHour:Array.from({length:24},(_,hour)=>hour<6?shared:own)};
  const source={id:84,householdMemberId:h.access.memberId,name:occ.name,homePlotId:34,workPlotId:123,occupation:'merchant',ageBand:'adult'};
  h.ground.rosters=[{burgId:675,occupants:[source]}] as never;h.ground.buildings[0].id=sid;
  const loaded=[{cx:0,cy:0,bundle:{sites:[{id:sid,localX:100,localZ:100,surfaceY:0,rotationY:.73,doorZSign:1,parts:h.ground.buildings[0].parts,occupants:[occ],interiorWidthFt:30,interiorDepthFt:20}]}}] as unknown as LoadedChunk[];
  h.context.key=bodyKey;h.context.bodies=new Map([[bodyKey,h.context.body]]);
  const reached=walk(h.from,h.goal,h.context);expect(reached.step.status).toBe('waiting-for-door');
  const sampler=createResidentDoorSampler(h.ground,loaded,{x:0,z:0},id=>id===residentKey?h.context.bodies.get(bodyKey)!:null,{readBodies:()=>h.context.bodies,readOpenDoors:()=>new Set()});
  const users=sampler(6.005);expect(users.get(siteDoorKey(sid,h.part))).toEqual([occ.name]);
  // A bystander blocks the same operation; the route receipt is not authority
  // to swing through that body or to override the existing door controller.
  const t=h.transform,local=new THREE.Vector3(h.part.x,0,h.part.z*-t.doorZSign).applyAxisAngle(new THREE.Vector3(0,1,0),t.rotationY);
  h.context.bodies.set('player',{xM:100+local.x,yM:h.part.baseY!,zM:100+local.z,radiusM:.3,heightM:1.9});
  const fresh=createResidentDoorSampler(h.ground,loaded,{x:0,z:0},id=>id===residentKey?h.context.bodies.get(bodyKey)!:null,{readBodies:()=>h.context.bodies,readOpenDoors:()=>new Set()});
  expect(fresh(6.005).has(siteDoorKey(sid,h.part))).toBe(false);
 });
 it('excludes another bedroom and refuses missing or borrowed route permissions',()=>{
  const h=house();
  for(const floor of h.out.plan.floors)for(const room of floor.rooms)if(room.purpose==='bedroom'&&!h.access.doors.some(d=>d.level===floor.level&&d.roomId===room.id)){
   const cell=room.cells[0],point={...h.project(cell.cx*5+2.5,cell.cy*5+2.5),yM:h.floorTops.get(floor.level)!};expect(h.region(point)).toBe(false);
  }
  expect(residentRouteRegion({...h.access,routeRooms:undefined},h.access.memberId,h.transform,{x:15,y:10},h.floorTops)).toBeNull();
  expect(residentRouteRegion(h.access,'someone else',h.transform,{x:15,y:10},h.floorTops)).toBeNull();
 });
 it('follows the furnished return stair without jumping to the upstairs schedule',()=>{
  const h=house(.73,1),from={...h.project(17.5,17.5),yM:.12192},goal={...h.project(17.5,12.5),yM:3.16992};
  h.context.doors=[];h.context.body={...h.context.body,...from,radiusM:.6};h.context.query.bodyRadiusM=.6;h.context.bodies.set(key,h.context.body);
  const result=walk(from,goal,h.context);expect(result.step.position.yM).toBeCloseTo(goal.yM);
  expect(Math.hypot(result.step.position.xM-goal.xM,result.step.position.zM-goal.zM)).toBeLessThan(.025);
  expect(result.points.some(p=>p.yM>1&&p.yM<2.5)).toBe(true);
 });
});

describe('household representation without a complete street-roster join',()=>{
 it('retains accepted/observed feet and never follows a changed station implicitly',()=>{
  const initial={xM:10,yM:3,zM:20},later={xM:50,yM:6,zM:80};
  const first=heldResidentFoot(null,null,null,initial);expect(first).toEqual(initial);expect(first).not.toBe(initial);
  expect(heldResidentFoot(null,null,first,later)).toEqual(initial);
  const observed={xM:11,yM:3,zM:21},accepted={xM:12,yM:3,zM:22};
  expect(heldResidentFoot(null,observed,first,later)).toEqual(observed);expect(heldResidentFoot(accepted,observed,first,later)).toEqual(accepted);
 });
 it('refuses unknown/nonfinite positions without creating route or door evidence',()=>{
  expect(heldResidentFoot(null,null,null,null)).toBeNull();
  expect(heldResidentFoot({xM:NaN,yM:0,zM:0},null,null,null)).toBeNull();
 });
});

describe('measured standing space is not unrestricted turning space',()=>{
 it('keeps the known barrel-side station clear at idle facing while refusing an obstructed turn',()=>{
  const h=house(),foot={...h.project(16.5,4.5),yM:.12192};
  // Current canonical recipe81 body reconstruction, not an accepted native
  // source08 body golden. Preserve the asymmetric bounds in this counterexample.
  const body={...foot,radiusM:.6103112647337291,heightM:1.8547481632837726,footprint:{minXM:-.5427870154380796,maxXM:.5427870154380796,minZM:-.2567894756793976,maxZM:.27903780341148376,yawRad:0}};
  const barrels=h.ground.buildings[0].parts.filter(p=>p.furnishing?.kind==='barrel').map((p,index)=>[String(index),{xM:100+p.x,zM:100+p.z,yM:p.baseY??0,heightM:p.h,radiusM:Math.hypot(p.w,p.d)/2,footprint:{minXM:-p.w/2,maxXM:p.w/2,minZM:-p.d/2,maxZM:p.d/2,yawRad:0}}] as const);
  const space=new Map(barrels);expect(actorSpaceOverlaps(foot,key,body,space)).toBe(false);
  expect(resolveGroundWalk(h.ground,foot,{xM:foot.xM+.005,zM:foot.zM},new Set(),undefined,body.heightM,body.radiusM).blocked).toBe(true);
  expect(actorSpaceOverlaps(foot,key,{...body,footprint:{...body.footprint,yawRad:Math.PI/4}},space)).toBe(true);
  expect(canActorTurn(foot,key,body,Math.PI/2,space)).toBe(false);
 });
});

describe('bounded recovery from existing household-body contact',()=>{
 it('physically makes room even when the overlapping resident is already at its scheduled station',()=>{
  const {from,context}=room(),state:ResidentInteriorRouteState={},player={xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9};
  context.bodies.set('player',player);const snapshot=structuredClone(player);
  const step=advanceResidentInteriorRoute(from,from,1/60,context,state);
  expect(step.moving).toBe(true);expect(step.position.xM).toBeLessThan(from.xM);
  expect(Math.hypot(step.position.xM-from.xM,step.position.zM-from.zM)).toBeLessThanOrEqual(.020001);
  expect(context.bodies.get('player')).toEqual(snapshot);expect(step.rotationY).toBe(0);expect(context.query.doors.size).toBe(0);
 });
 it('can start leaving an overlapping body instead of caching an inadmissible start forever',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};context.bodies.set('resident:other',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
  const step=advanceResidentInteriorRoute(from,goal,.1,context,state);expect(step.moving).toBe(true);expect(step.position.xM).toBeLessThan(from.xM);expect(step.position.yM).toBe(from.yM);
  expect(context.query.acceptsFoot(step.position)).toBe(true);expect(Math.hypot(step.position.xM-from.xM,step.position.zM-from.zM)).toBeLessThanOrEqual(.120001);
 });
 it('holds accepted feet at zero delta and when all legal escapes are refused',()=>{
  const {from,goal,context}=room();context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
  expect(advanceResidentInteriorRoute(from,goal,0,context,{}).position).toEqual(from);
  context.query.acceptsFoot=p=>p.xM>=from.xM&&Math.abs(p.zM-from.zM)<1e-8;
  const state:ResidentInteriorRouteState={};for(let frame=0;frame<3;frame++)expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
 });
});

it('does not repeat a blocked overlap escape until the crowd changes',()=>{
 const {from,goal,context}=room(),state:ResidentInteriorRouteState={};context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
 context.query.acceptsFoot=p=>p.xM>=from.xM&&Math.abs(p.zM-from.zM)<1e-8;
 const spy=vi.spyOn(groundMotion,'resolveGroundWalk');try{
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);const attempted=spy.mock.calls.length;expect(attempted).toBeGreaterThan(0);
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);expect(spy.mock.calls.length).toBe(attempted);
  context.bodies.set('player',{xM:from.xM-.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).moving).toBe(true);expect(spy.mock.calls.length).toBeGreaterThan(attempted);
 }finally{spy.mockRestore();}
});

it('retries blocked contact recovery after source permission changes, without borrowing a room',()=>{
 const {from,goal,context}=room(),state:ResidentInteriorRouteState={};context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
 context.query.acceptsFoot=p=>p.xM>=from.xM&&Math.abs(p.zM-from.zM)<1e-8;
 expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
 context.policyToken={};context.query={...context.query,acceptsFoot:p=>p.xM<=from.xM&&Math.abs(p.zM-from.zM)<1e-8};
 const step=advanceResidentInteriorRoute(from,goal,.1,context,state);expect(step.moving).toBe(true);expect(step.position.xM).toBeLessThan(from.xM);expect(context.query.acceptsFoot(step.position)).toBe(true);
});

it('keeps recovery stationary when source authority or neighboring body geometry is unavailable',()=>{
 const {from,goal,context}=room();context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
 context.query.acceptsFoot=()=>false;expect(advanceResidentInteriorRoute(from,from,.1,context,{}).position).toEqual(from);
 context.query.acceptsFoot=()=>true;context.bodies.set('resident:unknown',{xM:from.xM,yM:from.yM,zM:from.zM,radiusM:NaN,heightM:1.9});
 expect(advanceResidentInteriorRoute(from,goal,.1,context,{}).position).toEqual(from);
});

it('recovers the measured box contact even when compatibility circles are clear',()=>{
 const {from,context}=room();context.body={...context.body,footprint:{minXM:-.65,maxXM:.65,minZM:-.18,maxZM:.22,yawRad:0}};
 context.query.bodyRadiusM=residentRouteRadius(context.body);context.bodies.set(key,context.body);
 context.bodies.set('player',{xM:from.xM+.8,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}});
 expect(actorSpaceOverlaps(from,key,{...context.body,footprint:undefined},context.bodies)).toBe(false);
 expect(actorSpaceOverlaps(from,key,context.body,context.bodies)).toBe(true);
 const step=advanceResidentInteriorRoute(from,from,.1,context,{});expect(step.moving).toBe(true);expect(step.position.xM).toBeLessThan(from.xM);expect(step.rotationY).toBe(0);
 const physical=resolveGroundWalk(context.ground,from,step.position,context.query.doors,undefined,context.body.heightM,context.query.bodyRadiusM,{...context.body.footprint!,marginM:0});
 expect(physical.blocked).toBe(false);expect(physical.xM).toBeCloseTo(step.position.xM);
});

it('never trades existing contact for a new contact with a clear neighbor',()=>{
 const {from,goal,context}=room(),state:ResidentInteriorRouteState={},neighbor={xM:from.xM-.75,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9};
 context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});context.bodies.set('resident:clear',neighbor);
 context.query.acceptsFoot=p=>Math.abs(p.zM-from.zM)<1e-8&&Math.abs(p.yM-from.yM)<1e-8;
 let point=from;for(let frame=0;frame<20;frame++){
  const step=advanceResidentInteriorRoute(point,goal,.1,context,state);expect(step.position.xM).toBeLessThanOrEqual(point.xM);
  expect(actorSpaceOverlaps(step.position,key,context.body,new Map([['resident:clear',neighbor]]))).toBe(false);
  point=step.position;context.body={...context.body,...point};context.bodies.set(key,context.body);
 }expect(point.xM).toBeLessThan(from.xM);expect(context.bodies.get('resident:clear')).toEqual(neighbor);
});


describe('approaching an occupied household station',()=>{
 it('can leave its old station but waits clear of the current occupant until they leave',()=>{
  const {from,context}=room(),goal={...from,zM:102},player={...goal,radiusM:.35,heightM:1.9};context.bodies.set('player',player);
  const waiting=walk(from,goal,context,200);expect(waiting.step.position.zM).toBeGreaterThan(from.zM+1);
  expect(waiting.step.status).not.toBe('at-station');expect(Math.hypot(waiting.step.position.xM-goal.xM,waiting.step.position.zM-goal.zM)).toBeGreaterThanOrEqual(.65-1e-6);
  for(const point of waiting.points)expect(actorSpaceOverlaps(point,key,context.body,new Map([['player',player]]))).toBe(false);
  expect(context.bodies.get('player')).toEqual(player);expect(context.query.doors.size).toBe(0);
  const retained=waiting.state.points;expect(retained?.length).toBeGreaterThan(0);
  const held=advanceResidentInteriorRoute(waiting.step.position,goal,.1,context,waiting.state);expect(held.position).toEqual(waiting.step.position);expect(waiting.state.points).toBe(retained);expect(waiting.state.pending).toBeUndefined();
  context.bodies.delete('player');let arrived=held;
  for(let frame=0;frame<100&&arrived.status!=='at-station';frame++){
   arrived=advanceResidentInteriorRoute(arrived.position,goal,.1,context,waiting.state);context.body={...context.body,...arrived.position};context.bodies.set(key,context.body);
  }expect(arrived.status).toBe('at-station');expect(arrived.position).toEqual(goal);
 });
 it('retains every other frozen body in the proposal instead of clearing the whole room',()=>{
  const {from,context}=room(),goal={...from,zM:102};
  context.bodies.set('resident:at-goal',{...goal,radiusM:.3,heightM:1.9});
  context.bodies.set('resident:in-aisle',{...from,zM:101,radiusM:.3,heightM:1.9});
  const state:ResidentInteriorRouteState={},first=planned(from,goal,context,state);expect(first.moving).toBe(true);
  expect(state.points?.some(p=>Math.abs(p.xM-from.xM)>.5)).toBe(true);
  expect(context.bodies.get('resident:in-aisle')?.zM).toBe(101);
 });
});


describe('transient resident search evidence',()=>{
 it.each(['new-owner','same-owner'] as const)('does not strand an existing search behind recurring short jobs from %s',arrival=>{
  const budget=createResidentPlanningFrameBudget(1,1,()=>0);
  const makeJob=(required:number)=>{
   let work=0;
   return {readWork:()=>work,cancel:()=>{},advance:()=>{
    work++;
    return work===required
     ?{kind:'done' as const,work:1,elapsedMs:0,result:{kind:'refused' as const,reason:'no-grid-route' as const,expanded:0}}
     :{kind:'pending' as const,work:1,elapsedMs:0};
   }};
  };
  const existing=makeJob(66);
  // This resident has already spent work on a difficult doorway. New small
  // searches must share the remaining allowance, not erase that person's turn.
  for(let frame=0;frame<64;frame++)budget.advance('resident:z:existing',frame,existing);
  const incoming=new Map<string,ReturnType<typeof makeJob>>();let completed=false;
  for(let frame=64;frame<80;frame++){
   const id=arrival==='same-owner'?'resident:a:incoming':`resident:a:incoming:${frame}`;
   if(!incoming.has(id))incoming.set(id,makeJob(1));
   let work=0;
   for(const [key,job]of incoming){const update=budget.advance(key,frame,job);work+=update.work;if(update.kind==='done')incoming.delete(key);}
   const update=budget.advance('resident:z:existing',frame,existing);work+=update.work;
   expect(work).toBeLessThanOrEqual(1);
   if(update.kind==='done'){completed=true;break;}
  }
  expect(completed).toBe(true);expect(existing.readWork()).toBe(66);
 });
 it('attributes shared-budget work to the search serviced rather than the calling actor',()=>{
  const a=room(),sa:ResidentInteriorRouteState={};
  const budget=createResidentPlanningFrameBudget(100,8,()=>0);
  let total=0,peerWork=0,peerServicedA=false;
  // A one-unit peer completion leaves room for the already validated search.
  // It tests real shared-budget attribution, independently of peer navigation.
  const peer={advance:()=>{peerWork++;return {kind:'done' as const,work:1,elapsedMs:0,result:{kind:'route' as const,points:[a.from],distanceM:0,expanded:0}};},cancel:()=>{}};
  const advance=budget.advance;
  budget.advance=(...args)=>{const result=advance(...args);total+=result.work;return result;};
  a.context.planningFrame={id:0,budget};
  // The newcomer joins the current cohort instead of jumping ahead of A.
  // Observe its bounded service turn; exact two-frame ordering is not the
  // attribution contract. All work must still belong to the job that ran.
  for(let frame=0;frame<4&&!peerServicedA;frame++){
   a.context.planningFrame.id=frame;
   advanceResidentInteriorRoute(a.from,a.goal,.1,a.context,sa);
   const before=sa.diagnostics?.work??0;
   budget.advance('resident:peer',frame,peer);
   peerServicedA||=(sa.diagnostics?.work??0)>before;
   expect((sa.diagnostics?.work??0)+peerWork).toBe(total);
  }
  expect(peerServicedA).toBe(true);expect(sa.diagnostics?.requests).toBe(1);
  expect(peerWork).toBe(1);expect(sa.diagnostics?.cancelled).toBe(0);
 });
 it('retains cancelled-job work and distinguishes policy invalidation without moving feet',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  const budget=createResidentPlanningFrameBudget(100,1,()=>0);context.planningFrame={id:0,budget};
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
  const old=structuredClone(state.diagnostics);expect(old?.lastJob?.outcome).toBe('pending');
  context.policyToken={};context.planningFrame.id=1;
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
  expect(state.diagnostics?.lastCancellation).toBe('policy');expect(state.diagnostics?.cancelled).toBe(1);
  expect(state.diagnostics?.requests).toBe(2);expect(state.diagnostics?.work).toBeGreaterThan(old!.work);
  context.body={...context.body,heightM:1.899};context.planningFrame.id=2;
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
  expect(state.diagnostics?.lastCancellation).toBe('proposal-input');
  expect(state.diagnostics?.lastCancellationFields).toEqual(['body-height']);
  cancelResidentInteriorPlanning(key,state,budget);cancelResidentInteriorPlanning(key,state,budget);
  expect(state.diagnostics?.cancelled).toBe(3);expect(state.diagnostics?.lastJob?.outcome).toBe('cancelled');
 });
 it('records one completed physical proposal and never counts cached result reads twice',()=>{
  const {from,goal,context}=room(),state:ResidentInteriorRouteState={};
  context.planningFrame={id:0,budget:createResidentPlanningFrameBudget(100,8,()=>0)};
  let point=from,step;
  for(let frame=0;frame<4000;frame++){
   context.planningFrame.id=frame;step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   point=step.position;context.body={...context.body,...point};context.bodies.set(key,context.body);
   if(step.status==='at-station')break;
  }
  expect(step?.status).toBe('at-station');expect(point).toEqual(goal);
  expect(state.diagnostics?.completed).toBe(1);expect(state.diagnostics?.lastJob?.outcome).toBe('route');
  expect(state.diagnostics?.work).toBeGreaterThan(0);expect(state.diagnostics?.cancelled).toBe(0);
  const evidence=structuredClone(state.diagnostics);
  advanceResidentInteriorRoute(point,goal,.1,context,state);
  expect(state.diagnostics).toEqual(evidence);
 });
});


it('uses the measured gait speed while making room at an already occupied station',()=>{
 const {from,context}=room();context.speedMps=.05;
 const player={xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9};context.bodies.set('player',player);
 const step=advanceResidentInteriorRoute(from,from,.1,context,{});
 expect(step.moving).toBe(true);expect(step.position.xM).toBeLessThan(from.xM);
 expect(Math.hypot(step.position.xM-from.xM,step.position.zM-from.zM)).toBeLessThanOrEqual(.0050001);
 expect(context.bodies.get('player')).toBe(player);expect(context.query.doors.size).toBe(0);
});

it('rechecks a blocked contact escape when its actual gait allowance changes',()=>{
 const {from,goal,context}=room(),state:ResidentInteriorRouteState={};context.speedMps=.05;
 context.bodies.set('player',{xM:from.xM+.4,yM:from.yM,zM:from.zM,radiusM:.3,heightM:1.9});
 context.query.acceptsFoot=p=>p.xM>=from.xM&&Math.abs(p.zM-from.zM)<1e-8;
 const probe=vi.spyOn(groundMotion,'resolveGroundWalk');
 try{
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);const count=probe.mock.calls.length;
  expect(count).toBeGreaterThan(0);expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);
  expect(probe.mock.calls.length).toBe(count);context.speedMps=.25;
  expect(advanceResidentInteriorRoute(from,goal,.1,context,state).position).toEqual(from);expect(probe.mock.calls.length).toBeGreaterThan(count);
 }finally{probe.mockRestore();}
});
