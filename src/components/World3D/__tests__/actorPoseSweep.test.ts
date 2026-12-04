/** A resident can change pose while stepping, but endpoints alone must not
 * admit an intermediate wall/neighbor contact. Exercise the existing SAT owner. */
import {describe,expect,it} from 'vitest';
import {sweepActorPoseVolumes,sweepActorVolumes,type ActorBody} from '../actorPersonalSpace';

function body(xM=0,zM=0,x=.2,z=.2,yM=0,heightM=1.8,yawRad=0):ActorBody {
 return {xM,zM,yM,heightM,radiusM:Math.hypot(x,z),footprint:{minXM:-x,maxXM:x,minZM:-z,maxZM:z,yawRad}};
}
describe('continuous same-facing pose sweep',()=>{
 it.each([0,.73,-2.1])('matches the fixed-body 3D sweep at facing %s',yaw=>{
  const before=body(-1,0,.2,.3,0,1.8,yaw),after={...before,xM:1},other=body(0,0,.001,1);
  const fixed=sweepActorVolumes(before,after,before,other)!,changing=sweepActorPoseVolumes(before,after,other)!;
  expect(changing.hit).toBe(fixed.hit);expect(changing.inside).toBe(fixed.inside);
  expect(changing.entry).toBeCloseTo(fixed.entry,7);expect(changing.leave).toBeCloseTo(fixed.leave,7);
 });
 it('finds an intermediate thin contact although both measured endpoints are clear',()=>{
  const before=body(-1,0,.1,.1),after=body(1,0,.3,.2),thin=body(0,0,.0001,.0001);
  expect(sweepActorVolumes(before,before,before,thin)!.hit).toBe(false);
  expect(sweepActorVolumes(after,after,after,thin)!.hit).toBe(false);
  const result=sweepActorPoseVolumes(before,after,thin)!;
  expect(result.hit).toBe(true);expect(result.inside).toBe(false);
  expect(result.entry).toBeGreaterThan(0);expect(result.leave).toBeLessThan(1);
 });
 it('can grow away from a nearby obstacle while translating, unlike an instant expanded stance',()=>{
  const before=body(-.3,0,.2,.2),after=body(-.6,0,.35,.2),wall=body(.1,0,.1,1);
  expect(sweepActorPoseVolumes(before,after,wall)!.hit).toBe(false);
  expect(sweepActorVolumes(before,before,after,wall)!.inside).toBe(true);
 });
 it('includes interpolated height and feet, while floor contact alone stays clear',()=>{
  const before=body(-1,0,.1,.1,0,.5),after=body(1,0,.1,.1,0,2),lintel=body(0,0,.05,1,1,.1);
  expect(sweepActorPoseVolumes(before,after,lintel)!.hit).toBe(true);
  const floor=body(0,0,4,4,-.1,.1);
  expect(sweepActorPoseVolumes(body(-1),body(1),floor)!.hit).toBe(false);
 });
 it('refuses changing yaw, malformed boxes and radii that do not cover the actual box',()=>{
  const old=body(),turned=body();turned.footprint!.yawRad=.01;
  expect(sweepActorPoseVolumes(old,turned,body(3))).toBeNull();
  expect(sweepActorPoseVolumes(old,{...old,radiusM:.01},body(3))).toBeNull();
  expect(sweepActorPoseVolumes(old,{...old,heightM:NaN},body(3))).toBeNull();
 });
});
