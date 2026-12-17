import {describe,it,expect,vi} from 'vitest';
import type {GroundWorld} from '../../../systems/worldforge/bridge/groundChunkLoader';
import type {BusinessMarketVisit} from '../../../types/business';
import {marketDetourCrowdForReplan,marketIntermediateOccupied,residentMarketDetourSteps} from '../residentMarketDetour';
import {advanceResidentInteriorRoute,type ResidentInteriorRouteState} from '../residentInteriorMotion';
import {actorSpaceOverlaps,type ActorBody} from '../actorPersonalSpace';
import type {InteriorRouteQuery} from '../groundInteriorRoute';

const p=(xM:number,zM=100)=>({xM,yM:.12,zM});
function fixture(){
  const from=p(99),route=[p(98),p(100),p(102),p(104)],key='merchant';
  const visit={phase:'outbound',route,routeIndex:1,position:from,shopPosition:route[0],stallPosition:route.at(-1),body:{radiusM:.45}} as BusinessMarketVisit;
  const body={...from,radiusM:.4,heightM:1.7},neighbor={...p(100),radiusM:.3,heightM:1.1};
  const bodies=new Map<string,ActorBody>([[key,body],['actual-child',neighbor]]);
  const ground={cols:1,rows:1,heights:[0],buildings:[{id:'public-square',xM:100,zM:100,
    cornersM:[{x:94,z:96},{x:106,z:96},{x:106,z:104},{x:94,z:104}],parts:[{x:0,z:0,w:12,d:8,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'}]}]} as unknown as GroundWorld;
  const query:InteriorRouteQuery={bodyRadiusM:.4,standingHeightM:1.7,doors:new Set(),acceptsFoot:()=>true,
    grid:{originXM:98,originZM:100,yawRad:0,stepM:.1},maxNodes:1200};
  return {from,visit,key,body,bodies,ground,query};
}
function drain(run:ReturnType<typeof residentMarketDetourSteps>){
  for(let i=0;i<200000;i++){const update=run.next();if(update.done)return update.value;}
  throw Error('bounded detour did not finish');
}
describe('occupied intermediate market route',()=>{
  it('uses the level-ground proposal without spending the fine budget or changing trip authority',()=>{
    const f=fixture(),before=structuredClone({visit:f.visit,bodies:f.bodies}),queryBefore={...f.query,grid:{...f.query.grid}},choice:{rejoinIndex?:number}={};
    f.query.maxNodes=1;
    const result=drain(residentMarketDetourSteps(f.ground,f.visit,f.from,f.key,f.body,f.bodies,f.query,choice));
    expect(result.kind).toBe('route');if(result.kind!=='route')throw Error(JSON.stringify(result));
    expect(choice.rejoinIndex).toBe(2);expect(result.points[0]).toEqual(f.from);expect(result.points.at(-1)).toEqual(f.visit.route[2]);
    expect(result.points.every(p=>Math.abs(p.zM-100)<=.9)).toBe(true);
    expect(result.points.every(p=>!actorSpaceOverlaps(p,f.key,{...f.body,...p},f.bodies))).toBe(true);
    expect(f.visit).toEqual(before.visit);expect(f.bodies).toEqual(before.bodies);
    expect(f.query).toEqual({...queryBefore,maxNodes:1});
    const refused=drain(residentMarketDetourSteps(f.ground,f.visit,f.from,f.key,f.body,f.bodies,
      {...f.query,coarseSearch:{stepMultiplier:4,maxNodes:128,includeLevelRoutes:false}},{}));
    expect(refused.kind).toBe('refused');
  });
  it.each(['outbound','inbound'] as const)('physically walks an %s detour around a real child without changing that child',phase=>{
    const f=fixture(),choice:{rejoinIndex?:number}={};
    if(phase==='inbound'){
      f.from=p(103);f.body={...f.body,...f.from};f.visit={...f.visit,phase,position:f.from,routeIndex:2};
      f.bodies.set(f.key,f.body);f.bodies.set('actual-child',{...f.bodies.get('actual-child')!,...p(102)});
    }
    const before=structuredClone(f.bodies.get('actual-child'));
    expect(marketIntermediateOccupied(f.visit,f.key,f.body,f.bodies)).toBe(true);
    // The old exact-waypoint follower correctly waits forever at this occupied
    // intermediate point. Detouring must solve the journey without weakening it.
    let waitingFeet=f.from;const waitingState:ResidentInteriorRouteState={};
    for(let frame=0;frame<60;frame++){
      const step=advanceResidentInteriorRoute(waitingFeet,f.visit.route[f.visit.routeIndex],.1,{ground:f.ground,key:f.key,
        body:{...f.body,...waitingFeet},bodies:f.bodies,query:f.query,doors:[],policyToken:f.visit},waitingState);
      waitingFeet=step.position;f.bodies.set(f.key,{...f.body,...waitingFeet});
    }
    expect(Math.hypot(waitingFeet.xM-f.visit.route[f.visit.routeIndex].xM,waitingFeet.zM-100)).toBeGreaterThan(.5);
    f.bodies.set(f.key,f.body);
    const result=drain(residentMarketDetourSteps(f.ground,f.visit,f.from,f.key,f.body,f.bodies,f.query,choice));
    expect(result.kind).toBe('route');if(result.kind!=='route')return;
    const rejoin=phase==='outbound'?2:1;
    expect(choice.rejoinIndex).toBe(rejoin);expect(result.points.at(-1)).toEqual(f.visit.route[rejoin]);
    expect(result.points.some(point=>Math.abs(point.zM-100)>.6)).toBe(true);
    expect(f.bodies.get(f.key)).toEqual(f.body); // proposal never moves anyone
    let feet=f.from;const state:ResidentInteriorRouteState={};
    for(const goal of result.points.slice(1)){
      for(let frame=0;frame<1000&&Math.hypot(feet.xM-goal.xM,feet.zM-goal.zM)>.024;frame++){
        const step=advanceResidentInteriorRoute(feet,goal,.1,{ground:f.ground,key:f.key,body:{...f.body,...feet},bodies:f.bodies,query:f.query,doors:[],policyToken:f.visit},state);
        expect(Math.hypot(step.position.xM-feet.xM,step.position.zM-feet.zM)).toBeLessThanOrEqual(.120001);
        expect(actorSpaceOverlaps(step.position,f.key,{...f.body,...step.position},f.bodies)).toBe(false);
        feet=step.position;f.bodies.set(f.key,{...f.body,...feet});
      }
      expect(Math.hypot(feet.xM-goal.xM,feet.zM-goal.zM)).toBeLessThan(.025);
    }
    expect(f.bodies.get('actual-child')).toEqual(before);
  });
  it('does not avoid an occupied real destination by assigning another stall',()=>{
    const f=fixture();f.visit.routeIndex=3;f.bodies.set('at-stall',{...f.body,...f.visit.route[3]});
    expect(marketIntermediateOccupied(f.visit,f.key,f.body,f.bodies)).toBe(false);
    expect(drain(residentMarketDetourSteps(f.ground,f.visit,f.from,f.key,f.body,f.bodies,f.query,{})).kind).toBe('refused');
  });
  it('refuses a detour outside the original source policy and retains both bodies',()=>{
    const f=fixture(),before=structuredClone(f.bodies);f.query.acceptsFoot=point=>Math.abs(point.zM-100)<.1;
    expect(drain(residentMarketDetourSteps(f.ground,f.visit,f.from,f.key,f.body,f.bodies,f.query,{})).kind).toBe('refused');
    expect(f.bodies).toEqual(before);
  });
});


it('only reads live crowd when starting or retrying a finished market detour',()=>{
  const {bodies}=fixture();
  const read=vi.spyOn(bodies,Symbol.iterator);
  const crowd=marketDetourCrowdForReplan(bodies)!;
  expect(read).toHaveBeenCalledTimes(1);
  expect(marketDetourCrowdForReplan(bodies,{done:false,crowd})).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(marketDetourCrowdForReplan(bodies,{done:true,crowd})).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  const child=bodies.get('actual-child')!;
  bodies.set('actual-child',{...child,xM:child.xM+.1});
  expect(marketDetourCrowdForReplan(bodies,{done:false,crowd})).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  expect(marketDetourCrowdForReplan(bodies,{done:true,crowd})).not.toBe(crowd);
  expect(read).toHaveBeenCalledTimes(3);
});
