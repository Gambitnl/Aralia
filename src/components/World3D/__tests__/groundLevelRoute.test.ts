/** Long level-ground detours may opt into the existing wider proposal grid.
 * Wider proposals still walk every short physical segment; a miss retains
 * the original fine search, and callers keep land/privacy permission. */
import {describe,it,expect} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {createGroundInteriorRouteSearch,findGroundInteriorRoute,type InteriorRouteQuery} from '../groundInteriorRoute';
import {resolveGroundWalk} from '../groundBuildingMotion';
import {advanceResidentInteriorRoute,type ResidentInteriorRouteState} from '../residentInteriorMotion';

function fixture(){
 const ground={cols:1,rows:1,heights:[0],buildings:[{id:'square',xM:100,zM:100,
  cornersM:[{x:96,z:96},{x:104,z:96},{x:104,z:104},{x:96,z:104}],parts:[
   {x:0,z:0,w:8,d:8,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'},
   {x:0,z:0,w:.1,d:3,h:3,baseY:.12,colorHex:'#bbb'}]}]} as unknown as GroundWorld;
 const from={xM:98,yM:.12,zM:100},goal={xM:102,yM:.12,zM:100};
 const query:InteriorRouteQuery={bodyRadiusM:Math.hypot(.2,.2),standingHeightM:1.7,
  bodyFootprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0},doors:new Set(),
  grid:{originXM:100,originZM:100,yawRad:0,stepM:.25},maxNodes:1,
  acceptsFoot:p=>Math.abs(p.xM-100)<=3&&Math.abs(p.zM-100)<=3&&Math.abs(p.yM-.12)<.02};
 return{ground,from,goal,query};
}
// The caller chooses broader proposal coverage; physical stepping stays small.
const options=(includeLevelRoutes=true)=>({stepMultiplier:4,maxNodes:128,includeLevelRoutes});
describe('explicit wider level-ground route proposals',()=>{
 it('finds a physically walked detour under a bounded fine-search limit only when enabled',()=>{
  const {ground,from,goal,query}=fixture(),before=structuredClone({ground,from,goal});
  const baseline=findGroundInteriorRoute(ground,from,goal,query);
  expect(baseline).toMatchObject({kind:'refused',reason:'search-limit'});
  expect(findGroundInteriorRoute(ground,from,goal,{...query,coarseSearch:options(false)})).toEqual(baseline);
  const result=findGroundInteriorRoute(ground,from,goal,{...query,coarseSearch:options()});
  expect(result.kind).toBe('route');if(result.kind!=='route')throw Error(JSON.stringify(result));
  expect(result.points[0]).toEqual(from);expect(result.points.at(-1)).toEqual(goal);
  expect(result.points.some(p=>Math.abs(p.zM-100)>1.7)).toBe(true);
  for(let i=1;i<result.points.length;i++){
   const a=result.points[i-1],b=result.points[i];expect(Math.hypot(b.xM-a.xM,b.zM-a.zM)).toBeLessThanOrEqual(.040001);
   expect(query.acceptsFoot(b)).toBe(true);
   const reached=resolveGroundWalk(ground,a,b,query.doors,query.surfaces,query.standingHeightM,query.bodyRadiusM,query.bodyFootprint);
   expect(reached.blocked).toBe(false);expect(reached.xM).toBeCloseTo(b.xM,8);expect(reached.zM).toBeCloseTo(b.zM,8);expect(reached.yM).toBeCloseTo(b.yM,8);
  }
  expect({ground,from,goal}).toEqual(before);
 });
 it('retains the complete fine allowance after a limited wider proposal misses',()=>{
  const {ground,from,goal,query}=fixture();query.maxNodes=1000;
  const fine=findGroundInteriorRoute(ground,from,goal,query),result=findGroundInteriorRoute(ground,from,goal,{...query,coarseSearch:{...options(),maxNodes:1}});
  expect(fine.kind).toBe('route');expect(result.kind).toBe('route');
  if(fine.kind==='route'&&result.kind==='route'){expect(result.points).toEqual(fine.points);expect(result.expanded).toBe(fine.expanded+1);}
 });
 it('cannot use either grid to cross a prohibited intermediate strip',()=>{
  const {ground,from,goal,query}=fixture(),permission=query.acceptsFoot;
  const result=findGroundInteriorRoute(ground,from,goal,{...query,maxNodes:100,coarseSearch:options(),acceptsFoot:p=>permission(p)&&Math.abs(p.xM-100)>.3});
  expect(result.kind).toBe('refused');expect(from).toEqual({xM:98,yM:.12,zM:100});
 });
 it('copies level-route permission for a sliced pending search',()=>{
  const {ground,from,goal,query}=fixture(),coarseSearch=options(),search=createGroundInteriorRouteSearch(ground,from,goal,{...query,coarseSearch});
  coarseSearch.includeLevelRoutes=false;let done=false;
  for(let i=0;i<10000;i++){const step=search.advance({maxWork:64,maxMs:Infinity,now:()=>0});expect(step.work).toBeLessThanOrEqual(64);if(step.kind==='done'){expect(step.result.kind).toBe('route');done=true;break;}}
  expect(done).toBe(true);
 });
 it('refuses a malformed level-route option rather than silently enabling it',()=>{
  const {ground,from,goal,query}=fixture();
  for(const value of ['yes',1,null])expect(findGroundInteriorRoute(ground,from,goal,{...query,
   coarseSearch:{...options(),includeLevelRoutes:value} as never,
  })).toMatchObject({kind:'refused',reason:'invalid-query'});
 });
 it('reconsiders a refused live route when the caller explicitly enables level proposals',()=>{
  const {ground,from,goal,query}=fixture(),coarseSearch=options(false),body={...from,radiusM:query.bodyRadiusM,heightM:query.standingHeightM,footprint:query.bodyFootprint};
  const state:ResidentInteriorRouteState={},context={ground,key:'resident',body,bodies:new Map([['resident',body]]),doors:[],policyToken:{},query:{...query,coarseSearch}};
  let point={...from},status='';
  for(let frame=0;frame<500&&!state.failureFingerprint;frame++)status=advanceResidentInteriorRoute(point,goal,.1,context,state).status;
  expect(state.failureFingerprint).toBeTruthy();expect(status).toBe('blocked');expect(point).toEqual(from);
  coarseSearch.includeLevelRoutes=true;
  for(let frame=0;frame<10000;frame++){
   const step=advanceResidentInteriorRoute(point,goal,.1,context,state);
   expect(Math.hypot(step.position.xM-point.xM,step.position.zM-point.zM)).toBeLessThanOrEqual(.120001);
   point=step.position;status=step.status;context.body={...body,...point,footprint:body.footprint?{...body.footprint,yawRad:step.rotationY}:undefined};context.bodies.set('resident',context.body);
   if(status==='at-station')break;
  }
  expect(status).toBe('at-station');expect(Math.hypot(point.xM-goal.xM,point.yM-goal.yM,point.zM-goal.zM)).toBeLessThan(.025);
 });
});
