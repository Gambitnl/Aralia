import {describe,expect,it} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {advanceResidentStreetMotion,cancelResidentStreetMotion,type ResidentStreetMotionState} from '../residentStreetMotion';
import {createResidentPlanningFrameBudget} from '../residentInteriorMotion';
import {residentStreetProgress} from '../residentStreetProgress';
import {stepCrowdGroundMotion} from '../crowdGroundMotion';
import type {createResidentStreetAccess} from '../residentStreetAccess';
import {siteDoorKey} from '@/systems/worldforge/bridge/sitePartTransform';

function fixture(){
 const ground={cols:40,rows:40,heights:Array(1600).fill(0),biomeIds:Array(1600).fill('plains'),extentMetersX:60,extentMetersZ:60,
  buildings:[],waterBodies:[],rivers:[],features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],decks:[],gatehouses:[],towns:[],rosters:[],occupants:[]} as unknown as GroundWorld;
 const body={standingHeightM:1.8,radiusM:.3,footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}};
 const from={xM:20,yM:0,zM:1,yawRad:0},route=[{xM:20,zM:1},{xM:20,zM:4}],cursor={sourceKey:'original-dated-leg',nextWaypointIndex:1};
 const street={kind:'target',cursor,target:route[1],departed:true,arrived:false,leg:{fromPlotId:1,toPlotId:2}} as never;
 const access:NonNullable<ReturnType<typeof createResidentStreetAccess>>={acceptsFoot:(p:{xM:number;zM:number})=>p.xM>=0&&p.xM<=60&&p.zM>=0&&p.zM<=60,
  acceptsBody:()=>true,inspectBody:()=>({allowed:true as const})};
 const bodies=new Map(),budget=createResidentPlanningFrameBudget(100,2048,()=>0),state:ResidentStreetMotionState={route:{}};
 const context={ground,burgId:1,key:'resident:1:member',body,bodies,access,doors:new Set<string>(),planningFrame:{id:0,budget}};
 return {ground,body,from,route,cursor,street,access,bodies,budget,state,context};
}
function streetNetworkFixture(){
  const f=fixture(),part={x:0,z:0,w:1.4,d:.12,h:2.3,colorHex:'#aaa',door:{id:'entry',level:0,index:0,axis:'x' as const,swingX:0,swingZ:1}};
  f.route[1].zM=28;
  f.ground.buildings.push({id:'wf-plot-1-3',xM:20,zM:14,cornersM:[{x:12,z:13},{x:28,z:13},{x:28,z:15},{x:12,z:15}],
   parts:[{x:0,z:0,w:16,d:1,h:3,colorHex:'#aaa'}]} as never,
   {id:'wf-plot-1-2',xM:20,zM:28,cornersM:[{x:18,z:26},{x:22,z:26},{x:22,z:30},{x:18,z:30}],parts:[part]} as never);
  const nodes=[[20,1],[9,1],[9,28],[20,28]].map(([x,z])=>[x/.3048,z/.3048] as [number,number]);
  const adj=nodes.map(()=>[] as Array<{to:number;w:number}>),segments:Array<{fromNode:number;toNode:number}>=[];
  for(let i=1;i<nodes.length;i++){const w=Math.hypot(nodes[i][0]-nodes[i-1][0],nodes[i][1]-nodes[i-1][1]);adj[i-1].push({to:i,w});adj[i].push({to:i-1,w});segments.push({fromNode:i-1,toNode:i});}
  f.ground.boundsFeet={x:0,y:0};f.ground.townPlans=[{burgId:1,plan:{} as never,streetGraph:{nodes,adj,segments,plotEntrances:new Map()}}];
  return f;
}

describe('original street corners through the existing physical planner',()=>{
 it('uses the existing street network to start a long detour promptly and retain the original corner through a handoff',()=>{
  const f=streetNetworkFixture();
  const original=JSON.stringify({route:f.route,street:f.street}),base=createResidentPlanningFrameBudget(100,128,()=>0);let work=0;
  f.budget={...base,advance:(...args)=>{const result=base.advance(...args);work+=result.work;return result;}};
  let pose={...f.from},firstMove:number|undefined,handedOff=false;
  for(let frame=0;frame<2000;frame++){
   f.bodies.set(f.context.key,{...pose,radiusM:f.body.radiusM,heightM:f.body.standingHeightM,footprint:{...f.body.footprint,yawRad:pose.yawRad}});
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(Math.hypot(step.xM-pose.xM,step.zM-pose.zM)).toBeLessThanOrEqual(.1200001);
   if(step.moving&&firstMove===undefined)firstMove=frame;pose=step;
   if(!handedOff&&pose.xM<10&&pose.zM>10){cancelResidentStreetMotion(f.context.key,f.state,f.budget);handedOff=true;}
   if(f.state.route.stance&&!f.state.route.pending&&!step.moving&&Math.hypot(pose.xM-20,pose.zM-28)<=1.4){
    expect(firstMove).toBeLessThan(30);expect(work).toBeLessThan(10000);expect(handedOff).toBe(true);
    expect(f.cursor.nextWaypointIndex).toBe(1);expect(JSON.stringify({route:f.route,street:f.street})).toBe(original);expect(f.context.doors.size).toBe(0);return;
   }
  }
  throw Error('The source graph did not support prompt bounded physical travel: '+JSON.stringify({firstMove,work,pose,handedOff}));
 });
 it.each(['private','water'] as const)('keeps %s barriers authoritative over a connected street proposal',kind=>{
  const f=streetNetworkFixture();
  if(kind==='private')f.context.access={...f.access,acceptsBody:p=>p.zM<12||p.zM>16};
  else f.ground.rivers=[{sourceKind:'river',points:[{x:1,z:14},{x:59,z:14}],widthM:2,waterlineY:[1,1]}] as never;
  let pose={...f.from};
  for(let frame=0;frame<800;frame++){
   f.bodies.set(f.context.key,{...pose,radiusM:f.body.radiusM,heightM:f.body.standingHeightM,footprint:{...f.body.footprint,yawRad:pose.yawRad}});
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(Math.hypot(step.xM-pose.xM,step.zM-pose.zM)).toBeLessThanOrEqual(.1200001);
   expect(step.zM).toBeLessThan(kind==='private'?12:13);expect(step.water.mode).toBe('dry');pose=step;
  }
  expect(f.cursor.nextWaypointIndex).toBe(1);expect(f.context.doors.size).toBe(0);
 });
 it('can reach a closed street endpoint around a broad neighboring building without consuming later corners',()=>{
  const f=fixture(),part={x:0,z:0,w:1.4,d:.12,h:2.3,colorHex:'#aaa',door:{id:'entry',level:0,index:0,axis:'x' as const,swingX:0,swingZ:1}};
  f.route[1].zM=28;
  f.ground.buildings.push({id:'wf-plot-1-3',xM:20,zM:14,cornersM:[{x:12,z:13},{x:28,z:13},{x:28,z:15},{x:12,z:15}],
   parts:[{x:0,z:0,w:16,d:1,h:3,colorHex:'#aaa'}]} as never,
   {id:'wf-plot-1-2',xM:20,zM:28,cornersM:[{x:18,z:26},{x:22,z:26},{x:22,z:30},{x:18,z:30}],parts:[part]} as never);
  let pose={...f.from},side=0;
  for(let frame=0;frame<3000;frame++){
   f.bodies.set(f.context.key,{...pose,radiusM:f.body.radiusM,heightM:f.body.standingHeightM,footprint:{...f.body.footprint,yawRad:pose.yawRad}});
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(Math.hypot(step.xM-pose.xM,step.zM-pose.zM)).toBeLessThanOrEqual(.1200001);
   expect(step.water.mode).toBe('dry');side=Math.max(side,Math.abs(step.xM-20));pose=step;
   if(f.state.route.stance&&!f.state.route.pending&&!step.moving&&Math.hypot(pose.xM-20,pose.zM-28)<=1.4){
    expect(side).toBeGreaterThan(8);expect(f.context.doors.size).toBe(0);expect(f.cursor.nextWaypointIndex).toBe(1);return;
   }
  }
  throw Error('The resident never reached the original closed endpoint: '+JSON.stringify({pose,pending:!!f.state.route.pending,failure:!!f.state.route.failureFingerprint}));
 });
 it('walks around a real wall at bounded speed without replacing the original route or cursor',()=>{
  const f=fixture();f.ground.buildings.push({id:'wf-plot-1-3',xM:20,zM:2.5,cornersM:[{x:19,z:2},{x:21,z:2},{x:21,z:3},{x:19,z:3}],
   parts:[{x:0,z:0,w:2,d:.2,h:2,colorHex:'#aaa'}]} as never);
  const baseline=JSON.stringify({route:f.route,street:f.street});
  expect(stepCrowdGroundMotion(f.ground,{...f.from,zM:2.1},f.route[1],.12,f.body).blocked).toBe(true);
  let pose={...f.from},side=0;
  for(let frame=0;frame<3000;frame++){
   f.bodies.set(f.context.key,{...pose,radiusM:f.body.radiusM,heightM:f.body.standingHeightM,footprint:{...f.body.footprint,yawRad:pose.yawRad}});
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(Math.hypot(step.xM-pose.xM,step.zM-pose.zM)).toBeLessThanOrEqual(.1200001);
   expect(step.water.mode).toBe('dry');side=Math.max(side,Math.abs(step.xM-20));pose=step;
   if(Math.hypot(pose.xM-20,pose.zM-4)<.025){
    expect(side).toBeGreaterThan(1.1);expect(JSON.stringify({route:f.route,street:f.street})).toBe(baseline);
    expect(residentStreetProgress('original-dated-leg',f.route,pose,f.cursor)).toMatchObject({kind:'target',arrived:true});return;
   }
  }
  throw Error('The existing planner did not recover the obstructed street leg: '+JSON.stringify({pose,state:f.state}));
 });
 it('holds exact accepted feet when source room access is unresolved',()=>{
  const f=fixture(),step=advanceResidentStreetMotion(f.from,f.street,.1,{...f.context,access:null},f.state);
  expect(step).toMatchObject({...f.from,blocked:true,moving:false,spentMovementM:0});
  expect(f.state.route.pending).toBeUndefined();
 });
 it('retains completed and not-yet-departed legs without chasing a display sample',()=>{
  const f=fixture();
  for(const flags of [{departed:false,arrived:false},{departed:true,arrived:true}]){
   const step=advanceResidentStreetMotion(f.from,{...(f.street as object),...flags} as never,.1,f.context,f.state);
   expect(step).toMatchObject({...f.from,moving:false,spentMovementM:0});
  }
 });
 it('does not plan across a forbidden private strip even when the dry terrain is clear',()=>{
  const f=fixture();f.context.access={...f.access,acceptsBody:(p:{xM:number;zM:number})=>p.zM<2||p.zM>3};
  let pose={...f.from};
  for(let frame=0;frame<160;frame++){
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(step.zM).toBeLessThan(2);pose=step;
  }
  expect(f.cursor.nextWaypointIndex).toBe(1);
 });
 it('retains water refusal while the ground planner explores dry alternatives',()=>{
  const f=fixture();f.route[1].zM=19;
  f.ground.rivers=[{sourceKind:'river',points:[{x:1,z:10},{x:59,z:10}],widthM:2,waterlineY:[1,1]}] as never;
  f.context.access={...f.access,acceptsFoot:p=>p.xM>=19&&p.xM<=21&&p.zM>=0&&p.zM<=20};
  let pose={...f.from};
  for(let frame=0;frame<160;frame++){
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(step.water.mode).toBe('dry');expect(step.zM).toBeLessThan(8);pose=step;
  }
 });
 it('reaches an endpoint operating stance and waits for a separate door-owner update',()=>{
  const f=fixture(),part={x:0,z:0,w:1.4,d:.12,h:2.3,colorHex:'#aaa',door:{id:'entry',level:0,index:0,axis:'x' as const,swingX:0,swingZ:1}};
  f.ground.buildings.push({id:'wf-plot-1-2',xM:20,zM:4,cornersM:[{x:18,z:2},{x:22,z:2},{x:22,z:6},{x:18,z:6}],parts:[part]} as never);
  const before=JSON.stringify(f.ground);let pose={...f.from},waiting=false;
  for(let frame=0;frame<3000;frame++){
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);
   pose=step;expect(f.context.doors.size).toBe(0);
   if(f.state.route.stance&&!f.state.route.pending&&!step.moving&&Math.hypot(pose.xM-20,pose.zM-4)<=1.4){waiting=true;break;}
  }
  expect(waiting,JSON.stringify({pose,pending:!!f.state.route.pending,stance:f.state.route.stance,
   expected:f.state.route.expected,points:f.state.route.points?.slice(-2),failure:f.state.route.failureFingerprint})).toBe(true);
  expect(Math.hypot(pose.xM-20,pose.zM-4)).toBeGreaterThan(.25);
  // This explicit fixture event represents the existing door owner's action;
  // the adapter cannot write a door, grant a meeting or advance a route cursor.
  f.context.doors=new Set([siteDoorKey('wf-plot-1-2',part)]);
  for(let frame=3000;frame<5000;frame++){
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,planningFrame:{id:frame,budget:f.budget}},f.state);pose=step;
   if(Math.hypot(pose.xM-20,pose.zM-4)<.025){expect(f.cursor.nextWaypointIndex).toBe(1);expect(JSON.stringify(f.ground)).toBe(before);return;}
  }
  throw Error('The existing opened leaf was not physically followed to the original corner');
 });
});


describe('measured gait speed through the shared street and water follower',()=>{
 it('can change the physical speed without rewriting a route, cursor or accepted origin',()=>{
  const f=fixture(),saved=JSON.stringify({route:f.route,cursor:f.cursor});let pose={...f.from};
  for(const [frame,speedMps]of [.25,.05].entries()){
   f.bodies.set(f.context.key,{...pose,radiusM:f.body.radiusM,heightM:f.body.standingHeightM,footprint:f.body.footprint});
   const step=advanceResidentStreetMotion(pose,f.street,.1,{...f.context,speedMps,planningFrame:{id:frame,budget:f.budget}},f.state);
   expect(step.water.mode).toBe('dry');pose=step;
  }
  expect(pose.zM).toBeCloseTo(f.from.zM+.03,7);
  expect(JSON.stringify({route:f.route,cursor:f.cursor})).toBe(saved);
 });
 it.each([0,-1,NaN,Infinity])('holds exact feet and does not plan with invalid gait speed %s',speedMps=>{
  const f=fixture(),step=advanceResidentStreetMotion(f.from,f.street,.1,{...f.context,speedMps},f.state);
  expect(step).toMatchObject({...f.from,moving:false,spentMovementM:0});
  expect(f.state.route.pending).toBeUndefined();expect(f.state.route.diagnostics).toBeUndefined();
 });
});
