/** Pose admission protects a resident already beside a doorway. These use the
 * real canonical-solid query, not a mocked all-clear collision owner. */
import {describe,expect,it} from 'vitest';
import {canGroundBodyChangePose,groundBodyPoseSweepClear,isGroundBodyClear,resolveGroundWalk} from '../groundBuildingMotion';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ActorBody} from '../actorPersonalSpace';

const point=Object.freeze({xM:100,yM:0,zM:100});
function body(minX=-.2,maxX=.2,minZ=-.2,maxZ=.2,height=1.8):ActorBody {
 return {...point,heightM:height,radiusM:Math.hypot(Math.max(Math.abs(minX),Math.abs(maxX)),Math.max(Math.abs(minZ),Math.abs(maxZ))),
  footprint:{minXM:minX,maxXM:maxX,minZM:minZ,maxZM:maxZ,yawRad:0}};
}
function ground(parts:any[]=[]):GroundWorld {
 return {cols:1,rows:1,heights:[0],buildings:[{id:'doorway',xM:100,zM:100,
  cornersM:[{x:96,z:96},{x:104,z:96},{x:104,z:104},{x:96,z:104}],parts}]} as unknown as GroundWorld;
}
const wall={x:.3,z:0,w:.1,d:2,h:3,colorHex:'#bbb'};

describe('measured pose changes at retained feet',()=>{
 it('allows a supported clear pose while preserving source and exact feet',()=>{
  const g=ground(),saved=JSON.stringify(g);
  expect(canGroundBodyChangePose(g,point,body(),body(-.25,.25,-.22,.22,1.81))).toBe(true);
  expect(JSON.stringify(g)).toBe(saved);expect(point).toEqual({xM:100,yM:0,zM:100});
 });
 it('refuses a new wall contact and a new low ceiling contact',()=>{
  const g=ground([wall]);
  expect(isGroundBodyClear(g,point,1.8,body().footprint!)).toBe(true);
  expect(canGroundBodyChangePose(g,point,body(),body(-.2,.4))).toBe(false);
  expect(canGroundBodyChangePose(ground([{...wall,x:0,w:2,d:2,h:.1,baseY:1.85}]),point,body(),body(-.2,.2,-.2,.2,1.9))).toBe(false);
 });
 it('can retract a pose already loaded into a wall, but cannot deepen or rotate it',()=>{
  const g=ground([wall]),old=body(-.2,.4);
  expect(isGroundBodyClear(g,point,old.heightM,old.footprint!)).toBe(false);
  expect(canGroundBodyChangePose(g,point,old,body())).toBe(true);
  expect(canGroundBodyChangePose(g,point,old,body(-.4,.4))).toBe(true);
  expect(canGroundBodyChangePose(g,point,old,body(-.2,.41))).toBe(false);
  const turned=body();turned.footprint!.yawRad=.01;
  expect(canGroundBodyChangePose(g,point,old,turned)).toBe(false);
 });
 it('does not hide deeper old-face penetration behind a different minimum axis',()=>{
  const g=ground([{...wall,x:.3,z:.3,w:.2,d:.2}]);
  const old=body(-.2,.25,-.2,.25),next=body(-.2,.3,-.2,.25);
  // Both axes originally tie. Growing X must not pass just because Z still
  // reports the same (smaller) minimum overlap after the change.
  expect(canGroundBodyChangePose(g,point,old,next)).toBe(false);
 });
 it('checks the union, mounted supports, and real neighbors rather than only the final pose',()=>{
  const g=ground(),old=body(-.4,.4,-.1,.1),next=body(-.1,.1,-.4,.4);
  const neighbor={...body(-.03,.03,-.03,.03),xM:100.3,zM:100.3};
  expect(canGroundBodyChangePose(g,point,old,next,undefined,undefined,new Map([['other',neighbor]]),'self')).toBe(false);
  expect(canGroundBodyChangePose(g,point,body(),body(),undefined,{surfaceHeightsAt:()=>[],intersectsBody:()=>true})).toBe(false);
  expect(canGroundBodyChangePose(g,{...point,yM:4},body(),body())).toBe(false);
  expect(canGroundBodyChangePose(g,point,body(),body(),undefined,undefined,new Map([['self',body()]]),'self')).toBe(true);
 });
 it.each([NaN,Infinity,0,-1])('refuses invalid measured height %s',height=>{
  expect(canGroundBodyChangePose(ground(),point,body(),body(-.2,.2,-.2,.2,height))).toBe(false);
 });
});

describe('coupled measured pose and budgeted first step',()=>{
 it('keeps the existing walking tread band when a supported first step leaves a real floor',()=>{
  const floor={...wall,x:-.5,z:0,w:1,d:2,h:.12,walkSurface:'floor'};
  const g=ground([floor]),old={...body(),xM:99.99,yM:.12};
  const reached=resolveGroundWalk(g,old,{xM:100.01,zM:100},undefined,undefined,old.heightM,old.radiusM,old.footprint!);
  expect(reached).toMatchObject({xM:100.01,yM:0,blocked:false});
  expect(groundBodyPoseSweepClear(g,old,{...old,...reached},.02)).toBe(true);
  const lowCrate=ground([{...floor,walkSurface:undefined,furnishing:{kind:'crate'}}]);
  expect(groundBodyPoseSweepClear(lowCrate,old,{...old,...reached},.02)).toBe(false);
 });
 it('admits growing away from a wall during a real step that an instant pose swap refuses',()=>{
  const g=ground([wall]),old=body(-.2,.2),next={...body(-.3,.3),xM:99.8};
  expect(canGroundBodyChangePose(g,point,old,next)).toBe(false);
  expect(groundBodyPoseSweepClear(g,old,next,.2)).toBe(true);
  expect(groundBodyPoseSweepClear(g,old,next,.199)).toBe(false);
 });
 it('keeps the existing narrow foot check beside a low stair without treating a crate as a stair',()=>{
  const stair={...wall,x:.25,w:.1,h:.3,stairSolid:true,furnishing:{kind:'stair'}};
  const old=body(-.4,.4),next={...old,zM:100.02},g=ground([stair]);
  expect(resolveGroundWalk(g,old,next,undefined,undefined,old.heightM,old.radiusM,old.footprint!).blocked).toBe(false);
  expect(groundBodyPoseSweepClear(g,old,next,.02)).toBe(true);
  expect(groundBodyPoseSweepClear(ground([{...stair,stairSolid:false}]),old,next,.02)).toBe(false);
 });
 it('permits strictly decreasing old contact, not greater penetration or a different exit',()=>{
  const g=ground([wall]),old=body(-.2,.4);
  expect(groundBodyPoseSweepClear(g,old,{...body(-.2,.41),xM:99.98},.02)).toBe(true);
  expect(groundBodyPoseSweepClear(g,old,{...body(-.2,.41),xM:99.995},.02)).toBe(false);
  expect(groundBodyPoseSweepClear(g,old,{...old,xM:100.1},.1)).toBe(false);
  const diagonal={...old,xM:99.98,zM:102};
  expect(groundBodyPoseSweepClear(g,old,diagonal,2.1)).toBe(false);
 });
 it('allows a supported small descent but never escapes a solid vertically',()=>{
  const g=ground([wall]),old={...body(-.2,.4),yM:.1},next={...old,xM:99.98,yM:0};
  expect(groundBodyPoseSweepClear(g,old,next,.02)).toBe(true);
  const slab=ground([{...wall,x:.3,h:.02,baseY:1.7}]);
  const shorten={...body(-.2,.4,-.2,.2,1.6),xM:99.99};
  expect(groundBodyPoseSweepClear(slab,body(-.2,.4),shorten,.01)).toBe(false);
 });
 it('rejects new intermediate contacts, unsupported feet, turns, mounted obstacles and overspeed',()=>{
  const old={...body(),xM:99},next={...body(-.3,.3),xM:101};
  expect(groundBodyPoseSweepClear(ground([{...wall,x:0,w:.0002}]),old,next,2)).toBe(false);
  expect(groundBodyPoseSweepClear(ground(),old,{...next,yM:1},2)).toBe(false);
  const turned={...next,footprint:{...next.footprint!,yawRad:.1}};
  expect(groundBodyPoseSweepClear(ground(),old,turned,2)).toBe(false);
  expect(groundBodyPoseSweepClear(ground(),old,next,2,undefined,{surfaceHeightsAt:()=>[],intersectsBody:()=>true})).toBe(false);
  expect(groundBodyPoseSweepClear(ground(),old,next,1.9)).toBe(false);
 });
 it('checks actual neighbors with the same changing-pose sweep and excludes only self',()=>{
  const old={...body(),xM:99},next={...body(-.3,.3),xM:101},g=ground();
  const space=new Map([['other',body(-.001,.001,-.001,.001)]]);
  expect(groundBodyPoseSweepClear(g,old,next,2,undefined,undefined,space,'self')).toBe(false);
  expect(groundBodyPoseSweepClear(g,old,next,2,undefined,undefined,space,'other')).toBe(true);
 });
});
