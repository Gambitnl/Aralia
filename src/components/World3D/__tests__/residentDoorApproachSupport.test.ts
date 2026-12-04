/** A resident must approach a raised doorway on the ground outside it.
 * Proposed stances use actual nearby support; accepted feet and door state
 * remain untouched until the existing walker and door owner act normally. */
import {describe,it,expect} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {worldOffsetToSiteLocal} from '@/systems/worldforge/bridge/sitePartTransform';
import {findResidentDoorApproach,type ResidentInteriorRouteContext} from '../residentInteriorMotion';
import {doorBodyClearance} from '../doorBodyClearance';
import {groundProposalSupportHeight,groundWalkHeight} from '../groundBuildingMotion';

function raisedEntry(yaw=0,sign=-1){
 const project=(x:number,z:number)=>{const lz=z*-sign,c=Math.cos(yaw),s=Math.sin(yaw);return{xM:20+x*c+lz*s,zM:20-x*s+lz*c};};
 const part={x:0,z:-2,w:1,d:.06,h:2.2,baseY:.12,colorHex:'#654321',door:{id:'entry',level:0,index:0,axis:'x' as const,swingX:0,swingZ:1}};
 const ground={cols:1,rows:1,heights:[0],buildings:[{id:'raised-home',xM:20,zM:20,
  cornersM:[[-2,-2],[2,-2],[2,2],[-2,2]].map(([x,z])=>{const p=project(x,z);return{x:p.xM,z:p.zM};}),parts:[
   {x:0,z:0,w:4,d:4,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor'},
   ...[-1.25,1.25].map(x=>({x,z:-2,w:1.5,d:.2,h:3,baseY:.12,colorHex:'#654321'})),part]}]} as unknown as GroundWorld;
 const from={...project(0,-4),yM:0},footprint={minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:yaw};
 const body={...from,radiusM:Math.hypot(.2,.2),heightM:1.7,footprint},key='resident:visitor',transform={groupX:20,groupZ:20,surfaceY:0,rotationY:yaw,doorZSign:sign};
 const context:ResidentInteriorRouteContext={ground,key,body,bodies:new Map([[key,body]]),policyToken:{},doors:[{part,transform}],
  query:{bodyRadiusM:body.radiusM,standingHeightM:body.heightM,doors:new Set(),grid:{originXM:20,originZM:20,yawRad:yaw,stepM:.1524},maxNodes:1000,
   acceptsFoot:p=>{const local=worldOffsetToSiteLocal(p.xM-20,p.zM-20,yaw),z=local.lz*-sign;return Math.abs(local.lx)<1.8&&z< -2.1&&z> -6;}}};
 return{ground,from,context,part,transform};
}

describe('supported exterior door approach proposals',()=>{
 for(const [yaw,sign]of [[0,-1],[.73,1]])it('finds a real exterior stance below the doorway floor: '+yaw+'/'+sign,()=>{
  const h=raisedEntry(yaw,sign),before=structuredClone({ground:h.ground,from:h.from,body:h.context.body,doors:h.context.query.doors});
  const route=findResidentDoorApproach(h.from,h.context);
  expect(route).not.toBeNull();
  if(!route)throw Error('No approach on the clear exterior ground');
  expect(route[0]).toEqual(h.from);expect(route.every(p=>p.yM===0)).toBe(true);
  const end=route.at(-1)!,people=new Map(h.context.bodies);people.set(h.context.key,{...h.context.body,...end});
  expect(doorBodyClearance(h.part,h.transform,people)).toEqual({valid:true,blockers:[]});
  expect({ground:h.ground,from:h.from,body:h.context.body,doors:h.context.query.doors}).toEqual(before);
 });
 it('does not invent exterior support far below a high doorway',()=>{
  const h=raisedEntry();h.part.baseY=3.12;
  expect(findResidentDoorApproach(h.from,h.context)).toBeNull();
  expect(h.from.yM).toBe(0);expect(h.context.query.doors.size).toBe(0);
 });
 it('queries a new proposal without settling an accepted finite height',()=>{
  const h=raisedEntry(),accepted={...h.from,yM:.12},before={...accepted};
  expect(groundProposalSupportHeight(h.ground,accepted)).toBe(0);
  expect(groundWalkHeight(h.ground,accepted)).toBe(.12);
  expect(accepted).toEqual(before);
 });
 it('keeps an explicit nearby upper support layer and refuses missing replaced terrain',()=>{
  const h=raisedEntry(),point={...h.from,yM:3.12};
  expect(groundProposalSupportHeight(h.ground,point,new Set(),{
   replacesTerrainAt:()=>true,surfaceHeightsAt:()=>[3.12],intersectsBody:()=>false,
  })).toBe(3.12);
  expect(groundProposalSupportHeight(h.ground,point,new Set(),{
   replacesTerrainAt:()=>true,surfaceHeightsAt:()=>[],intersectsBody:()=>false,
  })).toBeNull();
 });
 it('refuses unsupported or malformed height hints',()=>{
  const h=raisedEntry();
  expect(groundProposalSupportHeight(h.ground,{...h.from,yM:3.12})).toBeNull();
  expect(groundProposalSupportHeight(h.ground,{...h.from,yM:NaN})).toBeNull();
 });
 it('retains another person as a barrier after finding lower support',()=>{
  const h=raisedEntry();h.context.bodies.set('neighbor',{...h.from,radiusM:10,heightM:1.8,
   footprint:{minXM:-5,maxXM:5,minZM:-5,maxZM:5,yawRad:0}});
  expect(findResidentDoorApproach(h.from,h.context)).toBeNull();
  expect(h.from.yM).toBe(0);expect(h.context.query.doors.size).toBe(0);
 });
 it('stops an exterior visitor within the existing public-door center reach',()=>{
  const h=raisedEntry(),from={xM:23,yM:0,zM:15};
  const footprint={minXM:-.375,maxXM:.375,minZM:-.416,maxZM:.514,yawRad:0};
  h.context.body={...from,radiusM:Math.hypot(.375,.514),heightM:1.621,footprint};
  h.context.bodies=new Map([[h.context.key,h.context.body]]);
  h.context.query={...h.context.query,bodyRadiusM:h.context.body.radiusM,standingHeightM:h.context.body.heightM,
   acceptsFoot:p=>Math.abs(p.xM-20)<4&&p.zM>14&&p.zM<17.9};
  const route=findResidentDoorApproach(from,h.context);expect(route).not.toBeNull();
  if(!route)throw Error('Missing exterior operating stance');
  const end=route.at(-1)!;
  // The actual public-door owner requires1.4m from the leaf center. Generic
  // private-leaf edge reach cannot certify that this entry will open.
  expect(Math.hypot(end.xM-20,end.zM-18)).toBeLessThanOrEqual(1.4);
  expect(h.context.query.doors.size).toBe(0);expect(from).toEqual({xM:23,yM:0,zM:15});
 });
});
