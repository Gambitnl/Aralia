import {describe,expect,it} from 'vitest';
import type {GroundWorld} from '../../../systems/worldforge/bridge/groundChunkLoader';
import type {ActorBody} from '../actorPersonalSpace';
import {advanceResidentInteriorRoute,createResidentPlanningFrameBudget,type ResidentInteriorRouteState} from '../residentInteriorMotion';
import {findGroundInteriorRoute,groundRouteBodySweepAllowed,type InteriorRouteQuery} from '../groundInteriorRoute';
import {createPublicCorridorCoverage} from '../../../systems/world3d/publicCorridorFootprint';
import {metersToHeight} from '../../../systems/world3d/config';
import {canGroundBodyTurn} from '../groundBuildingMotion';
import {groundSurfaceYM} from '../../../systems/world3d/groundSurfaceYM';

const box=(x0:number,z0:number,x1:number,z1:number)=>[{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
const f={minXM:-.4,maxXM:.4,minZM:-.2,maxZM:.2,yawRad:0};
const hull=(p:{xM:number;zM:number},b:typeof f&{marginM?:number})=>{
  const c=Math.cos(b.yawRad),s=Math.sin(b.yawRad),m=b.marginM??0;
  return [[b.minXM-m,b.minZM-m],[b.maxXM+m,b.minZM-m],[b.maxXM+m,b.maxZM+m],[b.minXM-m,b.maxZM+m]]
    .map(([x,z])=>({x:p.xM+x*c+z*s,z:p.zM-x*s+z*c}));
};
function fixture(bay=false){
  const coverage=createPublicCorridorCoverage([box(97,99.75,104,100.25),...(bay?[box(100.5,99,104,101)]:[])])!;
  const ground={cols:1,rows:1,heights:[0],buildings:[{id:'public-floor',xM:100,zM:100,cornersM:box(96,96,105,104),
    parts:[{x:0,z:0,w:10,d:8,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'}]}]} as unknown as GroundWorld;
  const from={xM:98.5,zM:100,yM:.12},goal={xM:102,zM:100,yM:.12},radius=Math.hypot(.4,.2);
  const query:InteriorRouteQuery={bodyRadiusM:radius,standingHeightM:1.7,bodyFootprint:f,doors:new Set(),
    acceptsFoot:()=>true,acceptsBody:(p,b)=>coverage.contains(hull(p,b)),grid:{originXM:98.5,originZM:100,yawRad:0,stepM:.25},maxNodes:500};
  return {ground,from,goal,query,radius,coverage};
}
function walk(bay:boolean){
  const s=fixture(bay),key='resident',bodies=new Map<string,ActorBody>(),state:ResidentInteriorRouteState={},policyToken={};
  let point={...s.from},foot={...f},turns=0;
  for(let frame=0;frame<200;frame++){
    const body={...point,heightM:1.7,radiusM:s.radius,footprint:foot};bodies.set(key,body);
    const step=advanceResidentInteriorRoute(point,s.goal,.1,{ground:s.ground,key,body,bodies,query:s.query,policyToken,doors:[]},state);
    expect(s.coverage.contains(hull(step.position,{...foot,yawRad:step.rotationY})),`frame ${frame}`).toBe(true);
    if(Math.abs(step.rotationY-foot.yawRad)>1e-6)turns++;
    point={...step.position};foot={...foot,yawRad:step.rotationY};
    if(Math.hypot(point.xM-s.goal.xM,point.zM-s.goal.zM,point.yM-s.goal.yM)<.025)return {turns,point,s};
  }
  throw Error('resident did not finish the bounded public route');
}
describe('optional whole-body public route policy',()=>{
  it('retains facing and sidesteps when turning would leave a narrow public strip',()=>{
    expect(walk(false).turns).toBe(0);
  });
  it('allows a real turn after reaching a sufficiently wide public bay',()=>{
    expect(walk(true).turns).toBeGreaterThan(0);
  });
  it('refuses a forbidden initial footprint or an unknown body without moving accepted feet',()=>{
    const s=fixture(),from=Object.freeze({...s.from});
    expect(findGroundInteriorRoute(s.ground,from,s.goal,{...s.query,acceptsBody:()=>false})).toMatchObject({kind:'refused',reason:'outside-region'});
    expect(findGroundInteriorRoute(s.ground,from,s.goal,{...s.query,bodyFootprint:undefined})).toMatchObject({kind:'refused',reason:'invalid-query'});
    expect(from).toEqual(s.from);
  });
  it('does not skip a private notch inside a single short translation',()=>{
    const s=fixture(),from={xM:100,zM:100,yM:.12},to={xM:100.02,zM:100.02,yM:.12};
    const coverage=createPublicCorridorCoverage([box(99.6,99.8,100.4,100.2),box(99.62,99.82,100.42,100.22)])!;
    const query={...s.query,acceptsBody:(p:typeof from,b:typeof f)=>coverage.contains(hull(p,b))};
    expect(query.acceptsBody(from,f)).toBe(true);expect(query.acceptsBody(to,f)).toBe(true);
    expect(groundRouteBodySweepAllowed(query,from,to,f)).toBe(false);
    expect(findGroundInteriorRoute(s.ground,from,to,query).kind).toBe('refused');
  });
  it.each([false,true])('walks to turning space before a clear destination, sloped ground %s',sloped=>{
    const s=fixture(),coverage=createPublicCorridorCoverage([
      box(97,99.8,101,100.2),box(99.7,99,101.7,101),box(100.6,100,101,103.5),box(100,103,102,104.2),
    ])!;
    const shape={minXM:-.5,maxXM:.5,minZM:-.15,maxZM:.15,yawRad:0},radius=Math.hypot(.5,.15);
    const query={...s.query,bodyRadiusM:radius,bodyFootprint:shape,acceptsBody:(p:{xM:number;zM:number},b:typeof shape)=>coverage.contains(hull(p,b))};
    const g=sloped?{cols:80,rows:80,heights:Array.from({length:6400},(_,i)=>metersToHeight(30+(i%80*1.524-99)*.25)),buildings:[]} as unknown as GroundWorld:s.ground;
    const goal={xM:100.8,zM:103.5,yM:sloped?groundSurfaceYM(g,100.8,103.5):.12},key='resident',bodies=new Map<string,ActorBody>(),state:ResidentInteriorRouteState={},policyToken={},budget=createResidentPlanningFrameBudget();
    let point={xM:99,zM:100,yM:sloped?groundSurfaceYM(g,99,100):.12},foot={...shape},turns=0,turningSpaceSeen=false;
    expect(query.acceptsBody(goal,shape)).toBe(true);
    for(let frame=0;frame<4000;frame++){
      const body={...point,heightM:1.7,radiusM:radius,footprint:foot};bodies.set(key,body);
      const step=advanceResidentInteriorRoute(point,goal,.1,{ground:g,key,body,bodies,query,policyToken,doors:[],planningFrame:{id:frame,budget}},state);
      expect(coverage.contains(hull(step.position,{...foot,yawRad:step.rotationY}))).toBe(true);
      expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.1200001);
      if(sloped)expect(Math.abs(step.position.yM-point.yM)).toBeLessThanOrEqual(.0300001);
      turningSpaceSeen ||= !!state.turnApproach;
      if(Math.abs(step.rotationY-foot.yawRad)>1e-6)turns++;
      point={...step.position};foot={...foot,yawRad:step.rotationY};
      if(Math.hypot(point.xM-goal.xM,point.zM-goal.zM,point.yM-goal.yM)<.025){
        expect(turningSpaceSeen).toBe(true);expect(turns).toBeGreaterThan(0);return;
      }
    }
    throw Error('clear destination did not resolve the intervening orientation constraint: '+JSON.stringify({point,foot,turns,turningSpaceSeen,pending:!!state.pending,turnApproach:state.turnApproach,attempted:!!state.turnApproachAttemptedFingerprint}));
  });
  it.each([98.5,97.7])('uses supported turning space between sparse retreat radii, start %s',startX=>{
    const s=fixture(),coverage=createPublicCorridorCoverage([
      box(97,99.85,99.4,100.15),box(98,99.35,99.4,100.65),
      box(98.65,100,99.05,103.5),box(97.8,103,100,104.2),
    ])!;
    const shape={minXM:-.5,maxXM:.5,minZM:-.15,maxZM:.15,yawRad:0},radius=Math.hypot(.5,.15);
    const query={...s.query,grid:{...s.query.grid,originXM:98.85},bodyRadiusM:radius,bodyFootprint:shape,acceptsBody:(p:{xM:number;zM:number},b:typeof shape)=>coverage.contains(hull(p,b))};
    const goal={xM:98.85,zM:103.5,yM:.12},key='near-bay',bodies=new Map<string,ActorBody>(),state:ResidentInteriorRouteState={},policyToken={},budget=createResidentPlanningFrameBudget();
    let point={xM:startX,zM:100,yM:.12},foot={...shape},turned=false;
    expect(canGroundBodyTurn(s.ground,point,1.7,shape,Math.PI/2,query.doors,undefined,b=>query.acceptsBody(point,b))).toBe(false);
    const near={xM:98.66,zM:100,yM:.12};
    expect(canGroundBodyTurn(s.ground,near,1.7,shape,Math.PI/2,query.doors,undefined,b=>query.acceptsBody(near,b))).toBe(true);
    expect(findGroundInteriorRoute(s.ground,near,goal,{...query,bodyFootprint:{...shape,yawRad:Math.PI/2}}).kind).toBe('route');
    for(let frame=0;frame<4000;frame++){
      const body={...point,heightM:1.7,radiusM:radius,footprint:foot};bodies.set(key,body);
      const step=advanceResidentInteriorRoute(point,goal,.1,{ground:s.ground,key,body,bodies,query,policyToken,doors:[],planningFrame:{id:frame,budget}},state);
      expect(coverage.contains(hull(step.position,{...foot,yawRad:step.rotationY}))).toBe(true);
      expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.1200001);
      turned ||= Math.abs(step.rotationY-foot.yawRad)>1e-6;point={...step.position};foot={...foot,yawRad:step.rotationY};
      if(Math.hypot(point.xM-goal.xM,point.zM-goal.zM,point.yM-goal.yM)<.025){expect(turned).toBe(true);return;}
    }
    throw Error('nearby turning bay was skipped: '+JSON.stringify({point,foot,pending:!!state.pending}));
  });

});
