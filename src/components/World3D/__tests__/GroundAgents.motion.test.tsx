import React from 'react';
import * as THREE from 'three';
import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ResidentPoseLedger } from '../residentPoseLedger';
import { ActorPersonalSpaceContext, ResidentPoseContext } from '../ActorPersonalSpaceContext';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import type { TownPlan } from '@/systems/worldforge/artifacts';
import { WORLD3D_CONFIG } from '@/systems/world3d/config';
import GroundAgents from '../GroundAgents';
import {GroundFurnishingContext} from '../GroundFurnishingContext';
import * as physicalStreet from '../residentStreetProgress';
import * as routineDebugLog from '@/utils/debugLog';
import {createResidentPlanningFrameBudget} from '../residentInteriorMotion';

const bake=vi.hoisted(()=>({probe:false,normal:false,short:false,frames:0,run:vi.fn(),activity:vi.fn()}));
const inputs=vi.hoisted(()=>({targetZ:1,walkSpeedMps:1.2,cycleHz:2,geometries:null as any[]|null,shortGeometries:null as any[]|null,sourceRequest:null as any,probeRetention:false,nodes:null as any[]|null,frame:undefined as undefined|((state:any,delta:number)=>void)}));
vi.mock('@react-three/fiber',()=>({useFrame:(callback:any)=>{inputs.frame=callback;}}));
vi.mock('@/systems/worldforge/bridge/groundAgentMotion',()=>({groundAgentScenePositions:(_ground:unknown,_at:unknown,_bodies:unknown,options:{retainOccupant?:(burgId:number,id:number)=>boolean})=>(inputs.nodes??[{
  burgId:1,occupantId:1,name:'Resident',xM:20,zM:inputs.targetZ,surfaceY:0,
  gridX:20/WORLD3D_CONFIG.METERS_PER_CELL,gridY:inputs.targetZ/WORLD3D_CONFIG.METERS_PER_CELL,
  outdoors:true,moving:true,activity:'walking'}]).filter(node=>!inputs.probeRetention||node.outdoors||options.retainOccupant?.(node.burgId,node.occupantId)),groundResidentStreetRequest:()=>inputs.sourceRequest??{kind:'absent'}}));
vi.mock('../InteriorOccupants',()=>({collectResidentHandoffIndex:()=>inputs.probeRetention?new Map([['1:1',{stableKey:'household:member',occupant:{}}]]):new Map(),residentAncestryIndex:()=>new Map([['1:1','Human']]),
  residentIdentityKey:()=> 'household:member',residentRenderKey:(b:number,p:number)=>b+':'+p,
  residentRenderOwnerAtClock:()=> 'street',residentRosterIndex:()=>new Map((inputs.nodes??[{burgId:1,occupantId:1}])
    .map(node=>[node.burgId+':'+node.occupantId,node.occupantId===1?'household:member':'household:member:'+node.occupantId]))}));
vi.mock('../crowdInstancePlan',async importOriginal=>({...await importOriginal<typeof import('../crowdInstancePlan')>(),CROWD_GROUPS:['Human'],crowdInstancePlan:(nodes:any[])=>nodes.map(node=>({node,group:'Human',phaseIdx:1,yaw:0,scale:1}))}));
vi.mock('@/systems/entities3d/parts',()=>({registerAllParts:()=>{}}));
vi.mock('@/systems/entities3d/recipeFromOccupant',async()=>{
  const {BoxGeometry}=await import('three');const geometry=new BoxGeometry(.4,1.8,.4);geometry.translate(0,.9,0);
  const geometries=Array.from({length:9},()=>geometry.clone());inputs.geometries=geometries;const arch={geometries,heightM:1.8};
  return {CROWD_ACTIVITIES:[],stepCrowdActivityBake:()=>{if(!bake.probe)return true;bake.activity();return ++bake.frames>=2;},crowdArchetypeForGroup:(_group:string,speed?:number)=>{if(bake.probe){bake.run(speed?'short':'normal');if(speed)bake.short=true;else bake.normal=true;}return {...arch,walkSpeedMps:inputs.walkSpeedMps,cycleHz:inputs.cycleHz};},
    peekCrowdActivityFrames:()=>bake.probe&&bake.frames<2?null:new Map(),peekCrowdArchetype:(_group:string,speed?:number)=>bake.probe&&!(speed?bake.short:bake.normal)?null:({...arch,geometries:speed&&inputs.shortGeometries?inputs.shortGeometries:arch.geometries,walkSpeedMps:speed&&inputs.shortGeometries?speed:inputs.walkSpeedMps,cycleHz:inputs.cycleHz})};
});
vi.mock('@/systems/entities3d/three/toon',()=>({toonGradient:()=>null,ENTITY_RENDER_MODE:'toon'}));
vi.mock('@/systems/entities3d/anim/clipStore',()=>({loadHumanoidClips:async()=>new Map()}));

function ground():GroundWorld{return {cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),
  extentMetersX:48,extentMetersZ:48,features:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],decks:[],gatehouses:[],towns:[],occupants:[],buildings:[],props:[],rosters:[],
  townPlans:[{burgId:1,plan:{} as TownPlan}],boundsFeet:{x:0,y:0},waterBodies:[],rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[2,2]}]} as GroundWorld;}
function mounted(ledger:ResidentPoseLedger,space:Map<string,any>,g=ground(),surfaces?:any){
  return render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
    <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}} walkingSurfaces={surfaces}/>
  </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
}
function frame(time:number,cameraX=20,delta=.1){act(()=>inputs.frame!({clock:{elapsedTime:time},camera:{position:{x:cameraX,z:1}}},delta));}

it('uses the shared planner to recover a real street obstacle through the mounted crowd controller',()=>{
 const g=ground();g.rosters=[{burgId:1,occupants:[{id:1,householdMemberId:'household:member'}]}] as never;
 g.buildings.push({id:'wf-plot-1-3',xM:20,zM:2.5,cornersM:[{x:19,z:2},{x:21,z:2},{x:21,z:3},{x:19,z:3}],
  parts:[{x:0,z:0,w:2,d:.2,h:2,colorHex:'#aaa'}]} as never);
 inputs.targetZ=4;inputs.sourceRequest={kind:'ready',sourceKey:'original-obstructed-route',leg:{departed:true,
  fromPlotId:1,toPlotId:2,route:[{xM:20,zM:1},{xM:20,zM:4}]}};
 const ledger=new ResidentPoseLedger(),space=new Map();ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const access={acceptsFoot:()=>true,acceptsBody:()=>true,inspectBody:()=>({allowed:true as const})};
 const readStreetAccess=vi.fn(()=>access);
 const planningBudget=createResidentPlanningFrameBudget(100,2048,()=>0);
 const view=render(<GroundFurnishingContext.Provider value={{origin:{x:0,z:0},residentLife:{
  readObservation:()=>({sourceIdentity:'source',observedAt:'0351-01-01T08:00:00Z'}),readStreetAccess,planningBudget}}}>
  <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
   <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
  </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider></GroundFurnishingContext.Provider>);
 let previous=ledger.read('household:member')!,side=0;
 try{
  for(let i=0;i<3000;i++){
   frame(i*.1);const pose=ledger.read('household:member')!;
   expect(Math.hypot(pose.xM-previous.xM,pose.zM-previous.zM)).toBeLessThanOrEqual(.1200001);
   side=Math.max(side,Math.abs(pose.xM-20));previous=pose;
   if(ledger.readReceipt('household:member')?.streetRoute?.nextWaypointIndex===2){
    expect(Math.hypot(pose.xM-20,pose.zM-4)).toBeLessThanOrEqual(.1);
    frame((i+1)*.1);expect(ledger.read('household:member')).toEqual(pose);expect(side).toBeGreaterThan(1.1);
    expect(ledger.readReceipt('household:member')?.streetRoute).toEqual({sourceKey:'original-obstructed-route',nextWaypointIndex:2});
    expect(space.has('resident:household:member')).toBe(true);return;
   }
  }
  throw Error('Mounted street owner did not physically recover its obstructed original route: '+JSON.stringify({
   pose:ledger.read('household:member'),receipt:ledger.readReceipt('household:member'),policyReads:readStreetAccess.mock.calls.length,side}));
 }finally{view.unmount();inputs.sourceRequest=null;inputs.targetZ=1;}
});

// A camera is a viewer, never permission to stop or reseed a resident's day.
// Exercise the mounted controller with its real measured baked body and ledger.
it('continues an accepted resident outside the drawing radius and retains their physical collision body',()=>{
 inputs.targetZ=4;const ledger=new ResidentPoseLedger(),space=new Map();
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt');
 const view=mounted(ledger,space);
 // Three initializes unused instance matrices during construction. Only the
 // subsequent frame writes represent selection of a resident for drawing.
 draw.mockClear();
 try{
  for(let i=0;i<10;i++)frame(i*.1,1000);
  expect(ledger.read('household:member')!.zM).toBeCloseTo(2.2,6);
  expect(space.get('resident:household:member')?.zM).toBeCloseTo(2.2,6);
  expect(draw.mock.calls.length).toBe(0);
  const accepted=ledger.read('household:member')!;
  frame(1,20);
  expect(ledger.read('household:member')!.zM-accepted.zM).toBeCloseTo(.12,6);
  expect(draw.mock.calls.length).toBe(1);
 }finally{view.unmount();draw.mockRestore();inputs.targetZ=1;}
});

it('keeps offscreen walking subject to the same nearby player body',()=>{
 inputs.targetZ=4;const ledger=new ResidentPoseLedger(),space=new Map();
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const player={xM:20,yM:0,zM:2,radiusM:.3,heightM:1.8};space.set('player',player);
 const view=mounted(ledger,space);
 try{
  for(let i=0;i<20;i++)frame(i*.1,1000);
  expect(space.get('resident:household:member')).toBeDefined();
  expect(ledger.read('household:member')!.zM).toBeGreaterThan(1);
  expect(ledger.read('household:member')!.zM).toBeLessThan(1.42);
  expect(space.get('player')).toBe(player);
 }finally{view.unmount();inputs.targetZ=1;}
});

it('retains the original street cursor offscreen and resumes the same accepted feet after model remount',()=>{
 inputs.targetZ=4;
 const observation={sourceIdentity:'test-ground-source',observedAt:'0351-01-01T08:00:00.000Z'};
 const ledger=new ResidentPoseLedger(()=>observation),space=new Map(),g=ground();
 g.rosters=[{burgId:1,occupants:[{id:1,name:'Resident',householdMemberId:'b1:head',homePlotId:1,ageBand:'adult',occupation:'resident'}]}];
 inputs.sourceRequest={kind:'ready',sourceKey:'original-route',leg:{departed:true,fromPlotId:1,toPlotId:2,
  route:[{xM:20,zM:1},{xM:20,zM:4},{xM:24,zM:4}]}};
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0},{streetRoute:{sourceKey:'original-route',nextWaypointIndex:1}});
 const mount=()=>render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation}} as any}>
  <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
   <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
  </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider></GroundFurnishingContext.Provider>);
 let view=mount();
 try{
  for(let i=0;i<10;i++)frame(i*.1,1000);
  const accepted=ledger.read('household:member')!;
  expect(accepted.zM).toBeCloseTo(2.2,6);
  expect(ledger.readReceipt('household:member')!.streetRoute).toEqual({sourceKey:'original-route',nextWaypointIndex:1});
  view.unmount();expect(space.has('resident:household:member')).toBe(false);
  expect(ledger.read('household:member')).toEqual(accepted);
  view=mount();frame(1,20);
  expect(ledger.read('household:member')!.zM).toBeCloseTo(2.32,6);
  expect(ledger.readReceipt('household:member')!.streetRoute).toEqual({sourceKey:'original-route',nextWaypointIndex:1});
  // Continue out of view through the original bend. Only accepted contact
  // advances that cursor; neither camera return nor a clock sample may skip it.
  for(let i=0;i<80;i++){
   const before=ledger.read('household:member')!;
   frame(1.1+i*.1,1000);
   const after=ledger.read('household:member')!,cursor=ledger.readReceipt('household:member')!.streetRoute!;
   expect(Math.hypot(after.xM-before.xM,after.zM-before.zM)).toBeLessThanOrEqual(.120001);
   expect(cursor.sourceKey).toBe('original-route');
   if(after.xM>20.001)expect(after.zM).toBeGreaterThanOrEqual(3.9);
   if(cursor.nextWaypointIndex===3)break;
  }
  expect(ledger.readReceipt('household:member')!.streetRoute!.nextWaypointIndex).toBe(3);
  expect(ledger.read('household:member')!.xM).toBeGreaterThanOrEqual(23.9);
  const completed=ledger.read('household:member')!;
  for(let i=0;i<5;i++)frame(10+i*.1,1000);
  expect(ledger.read('household:member')).toEqual(completed);
  // A genuinely new source journey can take over normally; keeping the old
  // receipt complete must not freeze the resident for the rest of the day.
  observation.observedAt='0351-01-01T09:00:00.000Z';
  inputs.sourceRequest={kind:'ready',sourceKey:'next-route',leg:{departed:true,fromPlotId:2,toPlotId:3,
   route:[{xM:24,zM:4},{xM:24,zM:5}]}};
  frame(11,1000);
  expect(ledger.read('household:member')!.zM).toBeGreaterThan(completed.zM);
  expect(ledger.readReceipt('household:member')!.streetRoute).toEqual({sourceKey:'next-route',nextWaypointIndex:1});
 }finally{view.unmount();inputs.sourceRequest=null;inputs.targetZ=1;}
});

it('keeps the nearest resident visible when a source-ordered ancestry bucket fills',()=>{
 const node=(id:number,zM:number)=>({burgId:1,occupantId:id,name:'Resident '+id,xM:20,zM,surfaceY:0,
  gridX:20/WORLD3D_CONFIG.METERS_PER_CELL,gridY:zM/WORLD3D_CONFIG.METERS_PER_CELL,
  outdoors:true,moving:true,activity:'walking'});
 // Physical source order starts with 256 distant bodies. The nearest body
 // comes last, so a shared physics/drawing loop would spend its bucket first.
 inputs.nodes=[...Array.from({length:256},(_,i)=>node(i+2,20+i*.05)),node(1,1)];
 const ledger=new ResidentPoseLedger(),space=new Map(),writes:number[]=[];
 for(const resident of inputs.nodes)ledger.accept(resident.occupantId===1?'household:member':'household:member:'+resident.occupantId,
  {xM:resident.xM,yM:0,zM:resident.zM,yawRad:0});
 const draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt').mockImplementation((_index,matrix)=>{writes.push(matrix.elements[14]);});
 const view=mounted(ledger,space);writes.length=0;
 try{
  frame(0,20,0);
  expect(writes.length).toBe(256);
  expect(Math.min(...writes)).toBeCloseTo(1,6);
  expect(Math.max(...writes)).toBeLessThan(32.75);
  expect(space.size).toBe(257);
 }finally{view.unmount();draw.mockRestore();inputs.nodes=null;}
});

describe('normal crowd physical frames',()=>{
  it('starts a new observed commuter at the real journey origin rather than its wet clock sample',()=>{
    inputs.targetZ=10;
    const observation={sourceIdentity:'test-ground-source',observedAt:'0351-01-01T08:00:00.000Z'};
    const ledger=new ResidentPoseLedger(()=>observation),space=new Map(),g=ground();
    g.rosters=[{burgId:1,occupants:[{id:1,name:'Resident',householdMemberId:'b1:head',homePlotId:1,ageBand:'adult',occupation:'resident'}]}];
    inputs.sourceRequest={kind:'ready',sourceKey:'test-origin',leg:{departed:true,route:[{xM:20,zM:1},{xM:20,zM:19}]}};
    let view:ReturnType<typeof render>|undefined;
    try{
      view=render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation}} as any}>
        <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
          <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
        </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>
      </GroundFurnishingContext.Provider>);
      frame(0);
      expect(ledger.read('household:member')!.zM).toBeLessThan(2);
      expect(ledger.readReceipt('household:member')!.streetRoute).toEqual({sourceKey:'test-origin',nextWaypointIndex:1});
      expect(space.get('resident:household:member').zM).toBeLessThan(2);
    }finally{view?.unmount();inputs.sourceRequest=null;inputs.targetZ=1;}
  });
  it('keeps an already accepted wet resident in place instead of reseeding at a dry route origin',()=>{
    inputs.targetZ=19;const ledger=new ResidentPoseLedger(),space=new Map();
    const wet={xM:20,yM:0,zM:10,yawRad:0};ledger.accept('household:member',wet);
    const view=mounted(ledger,space);frame(0);
    expect(ledger.read('household:member')).toEqual(wet);
    expect(space.get('resident:household:member')).toMatchObject({xM:wet.xM,yM:wet.yM,zM:wet.zM,footprint:{yawRad:wet.yawRad}});
    view.unmount();inputs.targetZ=1;
  });
  it('keeps a retained nearby person visible when the schedule target is outside drawing range',()=>{
    inputs.targetZ=400;const ledger=new ResidentPoseLedger(),space=new Map();
    ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
    const view=mounted(ledger,space);frame(0);
    expect(space.has('resident:household:member')).toBe(true);
    expect(ledger.read('household:member')!.zM).toBeGreaterThan(1);
    expect(ledger.read('household:member')!.zM).toBeLessThan(6);
    view.unmount();
  });
  it('cannot reset a water refusal to the next schedule sample or a remounted model',()=>{
    inputs.targetZ=1;const ledger=new ResidentPoseLedger(),space=new Map(),g=ground(),source=JSON.stringify(g);
    const first=mounted(ledger,space,g);frame(0);inputs.targetZ=19;
    for(let i=1;i<=80;i++)frame(i*.1);
    const stopped=ledger.read('household:member')!;
    expect(stopped.zM).toBeGreaterThan(1);expect(stopped.zM).toBeLessThan(6);
    expect(space.get('resident:household:member').zM).toBeCloseTo(stopped.zM);
    first.unmount();expect(space.size).toBe(0);
    const second=mounted(ledger,space,g);frame(10);frame(11);
    expect(ledger.read('household:member')!.zM).toBeCloseTo(stopped.zM);
    expect(JSON.stringify(g)).toBe(source);second.unmount();
  });
  it('resumes accepted deck feet and never deletes a detailed owner that replaced its collision entry',()=>{
    inputs.targetZ=1;const ledger=new ResidentPoseLedger(),space=new Map();
    ledger.accept('household:member',{xM:20,yM:3,zM:1,yawRad:0});
    const view=mounted(ledger,space,ground(),{surfaceHeightsAt:()=>[3],intersectsBody:()=>false});frame(0);
    expect(ledger.read('household:member')!.yM).toBe(3);
    const detail={...space.get('resident:household:member')};space.set('resident:household:member',detail);
    view.unmount();expect(space.get('resident:household:member')).toBe(detail);
    expect(ledger.read('household:member')!.yM).toBe(3);
  });
});

// This fixture keeps the real crowd mesh measurement and water refusal. Only
// the qualified schedule request is supplied, so the report must describe the
// body the renderer actually retained, rather than a guessed route position.
it.each([19,6.02])('reports a sustained drawn crowd stall once with its actual body and effective doors (target z=%s)',(targetZ)=>{
  inputs.targetZ=targetZ;
  const observation={sourceIdentity:'test-ground-source',observedAt:'0351-01-01T08:00:00.000Z'};
  const ledger=new ResidentPoseLedger(()=>observation),space=new Map(),g=ground();
  g.rosters=[{burgId:1,occupants:[{id:1,name:'Resident',householdMemberId:'b1:head',homePlotId:1,ageBand:'adult',occupation:'resident'}]}];
  ledger.accept('household:member',{xM:20,yM:0,zM:5.7,yawRad:0});
  const target=vi.spyOn(physicalStreet,'residentStreetTarget').mockReturnValue({kind:'target',departed:true,arrived:false,
    target:{xM:20,zM:targetZ},cursor:{sourceKey:'test-route',nextWaypointIndex:0},
    leg:{fromPlotId:1,toPlotId:2,route:[{xM:20,zM:targetZ}]}} as any);
  const log=vi.spyOn(routineDebugLog,'appendDebugLog').mockImplementation(()=>{});
  const doors=new Set(['wf-plot-1-1:test-leaf']);
  let view:ReturnType<typeof render>|undefined;
  try{
    view=render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation},doors:{read:()=>({openDoors:doors})}} as any}>
      <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
        <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
      </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>
    </GroundFurnishingContext.Provider>);
    for(let i=0;i<20;i++)frame(i*.1);
    expect(log).not.toHaveBeenCalled();
    for(let i=20;i<80;i++)frame(i*.1);
    expect(log).toHaveBeenCalledTimes(1);
    const data=log.mock.calls[0][2]!;
    expect(data).toMatchObject({residentKey:'household:member',controller:'crowd',archetype:'Human',sourceIdentity:observation.sourceIdentity,
      observedAt:observation.observedAt,effectiveOpenDoors:[...doors],streetProgress:{from:1,to:2,arrived:false}});
    expect(data.body).toEqual(space.get('resident:household:member'));
    expect((data.body as any).footprint).toBeDefined();
    expect((data.body as any).zM).toBeCloseTo(5.7);
    expect(data.remainingM).toBeCloseTo(targetZ-5.7);
    expect(ledger.read('household:member')!.zM).toBeCloseTo(5.7);
  }finally{view?.unmount();target.mockRestore();log.mockRestore();}
});


it('uses baked gait speed and accepted distance rather than the schedule clock for a physical crowd walker',()=>{
 inputs.targetZ=4;inputs.walkSpeedMps=.5;inputs.cycleHz=1.5;
 const ledger=new ResidentPoseLedger(),space=new Map(),phases:number[]=[];
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt').mockImplementation(function(this:THREE.InstancedMesh){phases.push(inputs.geometries!.indexOf(this.geometry));});
 const view=mounted(ledger,space);phases.length=0;
 try{
  for(const time of [0,5,50,500])frame(time);
  expect(ledger.read('household:member')!.zM).toBeCloseTo(1.2,7);
  expect(phases.at(-1)).toBe(8); // .6 accepted cycles + resident1 offset.371.
  expect(space.get('resident:household:member')!.zM).toBeCloseTo(1.2,7);
 }finally{view.unmount();draw.mockRestore();inputs.targetZ=1;inputs.walkSpeedMps=1.2;inputs.cycleHz=2;}
});

it('does not add blocked time to the next physically accepted gait phase',()=>{
 inputs.targetZ=4;inputs.walkSpeedMps=.5;inputs.cycleHz=1.5;
 const ledger=new ResidentPoseLedger(),space=new Map(),phases:number[]=[];
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt').mockImplementation(function(this:THREE.InstancedMesh){phases.push(inputs.geometries!.indexOf(this.geometry));});
 const view=mounted(ledger,space);phases.length=0;
 try{
  for(let i=0;i<4;i++)frame(i*.1);
  const held=ledger.read('household:member')!;
  // Touch the route ahead without starting in an overlap: recovery must remain available.
  space.set('player',{...held,zM:held.zM+.400001,radiusM:.3,heightM:2,footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}});
  for(let i=0;i<20;i++)frame(100+i*10);
  expect(ledger.read('household:member')).toEqual(held);
  space.delete('player');frame(1000);
  expect(ledger.read('household:member')!.zM).toBeCloseTo(1.25,7);
  expect(phases.at(-1)).toBe(1); // .75 accepted cycles +.371, regardless of the wait.
 }finally{view.unmount();draw.mockRestore();inputs.targetZ=1;inputs.walkSpeedMps=1.2;inputs.cycleHz=2;}
});

// A full stride really hits these jambs. The shorter *baked geometry* must be
// selected and admitted from idle before the original route can continue.
it('takes shorter real steps through a narrow opening, then restores its ordinary gait at the next source corner',()=>{
 const box=(w:number)=>{const g=new THREE.BoxGeometry(w,1.8,.4);g.translate(0,.9,0);return g;};
 const originals=inputs.geometries!.slice();inputs.geometries!.splice(0,9,box(.4),...Array.from({length:8},()=>box(.9)));
 inputs.shortGeometries=Array.from({length:9},()=>box(.4));
 const g=ground();g.rosters=[{burgId:1,occupants:[{id:1,householdMemberId:'household:member',homePlotId:1}]}] as never;g.buildings.push({id:'jambs',xM:20,zM:2.5,cornersM:[{x:18,z:2},{x:22,z:2},{x:22,z:3},{x:18,z:3}],parts:[
  {x:-1.175,z:0,w:1.65,d:1,h:2,colorHex:'#aaa'},{x:1.175,z:0,w:1.65,d:1,h:2,colorHex:'#aaa'}]} as never);
 const observation={sourceIdentity:'gait-door',observedAt:'0351-01-01T08:00:00Z'},ledger=new ResidentPoseLedger(()=>observation),space=new Map();
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const cursor={sourceKey:'same-source-route',nextWaypointIndex:1};
 const target=vi.spyOn(physicalStreet,'residentStreetTarget').mockReturnValue({kind:'target',departed:true,arrived:false,target:{xM:20,zM:4},cursor,
  leg:{fromPlotId:1,toPlotId:2,route:[{xM:20,zM:1},{xM:20,zM:4},{xM:20,zM:5}]}} as any);
 const phases:THREE.BufferGeometry[]=[],draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt').mockImplementation(function(this:THREE.InstancedMesh){phases.push(this.geometry);});
 const view=render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation}} as any}>
  <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
   <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
  </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider></GroundFurnishingContext.Provider>);
 phases.length=0;
 try{
  let previous=ledger.read('household:member')!,shortSeen=false;
  for(let i=0;i<100;i++){
   frame(i*.1);const pose=ledger.read('household:member')!,selected=phases.at(-1)!;
   const short=inputs.shortGeometries.includes(selected);shortSeen ||=short;
   expect(Math.hypot(pose.xM-previous.xM,pose.zM-previous.zM)).toBeLessThanOrEqual((short?.6:inputs.walkSpeedMps)*.1+1e-6);
   if(pose.zM>2&&pose.zM<3){expect(short).toBe(true);expect(space.get('resident:household:member').footprint.maxXM).toBeCloseTo(.2);}
   previous=pose;if(pose.zM>=3.999)break;
  }
  expect(shortSeen).toBe(true);expect(ledger.read('household:member')!.zM).toBeCloseTo(4,5);
  cursor.nextWaypointIndex=2;frame(20);
  expect(inputs.geometries).toContain(phases.at(-1));expect(space.size).toBe(1);
  expect(ledger.readReceipt('household:member')!.streetRoute).toEqual(cursor);
 }finally{view.unmount();target.mockRestore();draw.mockRestore();inputs.geometries!.splice(0,9,...originals);inputs.shortGeometries=null;}
});

it('refuses a shorter stride whose real limbs would create a new contact from the retained idle pose',()=>{
 const box=(w:number)=>{const g=new THREE.BoxGeometry(w,1.8,.4);g.translate(0,.9,0);return g;};
 const originals=inputs.geometries!.slice();inputs.geometries!.splice(0,9,box(.4),...Array.from({length:8},()=>box(.9)));
 inputs.shortGeometries=Array.from({length:9},()=>box(.8));
 const g=ground();g.rosters=[{burgId:1,occupants:[{id:1,householdMemberId:'household:member',homePlotId:1}]}] as never;
 g.buildings.push({id:'blocked-and-side-contact',xM:20,zM:1,cornersM:[{x:19,z:0},{x:21,z:0},{x:21,z:2},{x:19,z:2}],parts:[
  {x:0,z:.3,w:2,d:.2,h:2,colorHex:'#aaa'},{x:.35,z:0,w:.1,d:1,h:2,colorHex:'#aaa'}]} as never);
 const observation={sourceIdentity:'unsafe-gait',observedAt:'0351-01-01T08:00:00Z'},ledger=new ResidentPoseLedger(()=>observation),space=new Map();
 ledger.accept('household:member',{xM:20,yM:0,zM:1,yawRad:0});
 const target=vi.spyOn(physicalStreet,'residentStreetTarget').mockReturnValue({kind:'target',departed:true,arrived:false,target:{xM:20,zM:4},
  cursor:{sourceKey:'unsafe-original-route',nextWaypointIndex:1},leg:{fromPlotId:1,toPlotId:2,route:[{xM:20,zM:1},{xM:20,zM:4}]}} as any);
 const phases:THREE.BufferGeometry[]=[],draw=vi.spyOn(THREE.InstancedMesh.prototype,'setMatrixAt').mockImplementation(function(this:THREE.InstancedMesh){phases.push(this.geometry);});
 const view=render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation}} as any}>
  <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}><GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
  </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider></GroundFurnishingContext.Provider>);
 phases.length=0;
 try{
  frame(0,20,0);for(let i=1;i<15;i++)frame(i*.1);
  expect(ledger.read('household:member')!.zM).toBeCloseTo(1,6);
  expect(ledger.readReceipt('household:member')!.blocked).toBe(true);
  expect(phases.length).toBeGreaterThan(0);expect(phases.some(p=>inputs.shortGeometries!.includes(p))).toBe(false);
  expect(space.size).toBe(1);
 }finally{view.unmount();target.mockRestore();draw.mockRestore();inputs.geometries!.splice(0,9,...originals);inputs.shortGeometries=null;}
});


it('reads street ownership once across both bracket samples, but movement re-reads accepted feet',()=>{
  const observation={sourceIdentity:'bracket-owner',observedAt:'0351-01-01T08:00:00Z'};
  const ledger=new ResidentPoseLedger(()=>observation),space=new Map(),g=ground();
  g.rosters=[{burgId:1,occupants:[{id:1,householdMemberId:'b1:head'}]}] as never;
  const initial={xM:20,yM:0,zM:1,yawRad:0};
  const sourceKey='retained-corner';
  ledger.accept('household:member',initial,{streetRoute:{sourceKey,nextWaypointIndex:1}});
  inputs.probeRetention=true;
  inputs.nodes=[{burgId:1,occupantId:1,name:'Resident',xM:20,zM:4,surfaceY:0,
    gridX:20/WORLD3D_CONFIG.METERS_PER_CELL,gridY:4/WORLD3D_CONFIG.METERS_PER_CELL,
    outdoors:false,moving:true,activity:'walking'}];
  inputs.sourceRequest={kind:'ready',sourceKey,leg:{departed:true,fromPlotId:1,toPlotId:2,
    route:[{xM:20,zM:1},{xM:20,zM:1.15},{xM:20.8,zM:1.15}]}};
  const target=vi.spyOn(physicalStreet,'residentStreetTarget');
  const view=render(<GroundFurnishingContext.Provider value={{residentLife:{readObservation:()=>observation}} as any}>
    <ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
      <GroundAgents ground={g} loaded={[]} sceneOrigin={{x:0,z:0}}/>
    </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider></GroundFurnishingContext.Provider>);
  try{
    frame(0);
    const bracketAndMovementCount=target.mock.calls.length;
    const first=ledger.readReceipt('household:member')!;
    expect(first.pose.zM).toBeCloseTo(1.12,5);
    expect(first.pose.yawRad).toBeCloseTo(0,5);
    expect(first.streetRoute).toEqual({sourceKey,nextWaypointIndex:1});
    target.mockClear();
    frame(.1);
    expect(target.mock.calls.some(([, , , ,pose,cursor])=>
      pose.zM===first.pose.zM&&cursor?.nextWaypointIndex===1)).toBe(true);
    const second=ledger.readReceipt('household:member')!;
    expect(second.streetRoute).toEqual({sourceKey,nextWaypointIndex:2});
    expect(second.pose.xM).toBeGreaterThan(first.pose.xM);
    expect(second.pose.yawRad).not.toBe(first.pose.yawRad);
    expect(space.get('resident:household:member')).toMatchObject({xM:second.pose.xM,zM:second.pose.zM});
    expect(bracketAndMovementCount).toBe(2); // One in A/B preparation, one in physical movement.
  }finally{view.unmount();target.mockRestore();inputs.nodes=null;inputs.sourceRequest=null;inputs.probeRetention=false;}
});

it('suspends both queued crowd bake kinds under scene coverage and resumes the same partial activity work',async()=>{
 vi.useFakeTimers();
 bake.probe=true;bake.normal=false;bake.short=false;bake.frames=0;bake.run.mockClear();bake.activity.mockClear();
 const g=ground(), loaded:never[]=[], origin={x:0,z:0};
 const tree=(suspendBakes:boolean)=><GroundAgents ground={g} loaded={loaded} sceneOrigin={origin} {...{suspendBakes}}/>;
 const view=render(tree(false));
 const tick=(ms:number)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms);});
 try{
  await tick(31);
  view.rerender(tree(true));
  await tick(200);
  expect(bake.run).not.toHaveBeenCalled();expect(bake.activity).not.toHaveBeenCalled();
  view.rerender(tree(false));
  await tick(42);
  expect(bake.run.mock.calls).toEqual([['normal']]);expect(bake.activity).toHaveBeenCalledTimes(1);
  view.rerender(tree(true));
  await tick(200);
  expect(bake.run).toHaveBeenCalledTimes(1);expect(bake.activity).toHaveBeenCalledTimes(1);
  view.rerender(tree(false));
  await tick(160);
  expect(bake.run.mock.calls).toEqual([['normal'],['short']]);expect(bake.activity).toHaveBeenCalledTimes(2);
 }finally{view.unmount();bake.probe=false;vi.useRealTimers();}
});
