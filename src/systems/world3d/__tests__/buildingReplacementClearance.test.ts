/** Admission must preserve actual occupied space, including a new leaf beside
 * removed masonry. These tests use production part-to-collision conversion;
 * they do not grant a new source or fabricate a successful household journey. */
import {describe,expect,it} from 'vitest';
import type {GroundWorld} from '../../worldforge/bridge/groundChunkLoader';
import type {SitePart} from '../../worldforge/bridge/interiorParts';
import {checkBuildingReplacementClearance, type AcceptedBuildingBody} from '../buildingReplacementClearance';

const part=(overrides:Partial<SitePart>={}):SitePart=>({x:0,z:0,w:1,d:1,h:2,colorHex:'#665544',...overrides});
const furniture={level:0,roomId:1,index:0,kind:'chest'};
const body:AcceptedBuildingBody={id:'resident:b1:head',xM:10,yM:.1,zM:10,heightM:1.8,
  footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}};
function pair(oldParts:SitePart[],newParts:SitePart[]){
  const before={cols:2,rows:2,heights:[0,0,0,0],extentMetersX:20,extentMetersZ:20,props:[],
    buildings:[{id:'wf-plot-1-1',xM:10,zM:10,cornersM:[{x:8,z:8},{x:12,z:8},{x:12,z:12},{x:8,z:12}],parts:oldParts}]} as unknown as GroundWorld;
  const after={...before,buildings:[{...before.buildings[0],parts:newParts}]};
  return {before,after,buildingId:'wf-plot-1-1',openDoors:new Set<string>(),requiredIds:[body.id],bodies:[body]};
}

describe('building replacement occupied-space preflight',()=>{
  it('refuses a wider closed leaf entering occupied space beside its old edge',()=>{
    const leaf=part({w:.9,d:.06,door:{id:'entry',level:0,index:0,axis:'x',swingX:0,swingZ:1}});
    const input=pair([leaf],[{...leaf,w:1.4}]);
    input.bodies=[{...body,xM:10.6,footprint:{...body.footprint,minXM:-.02,maxXM:.02,minZM:-.02,maxZM:.02}}];
    expect(checkBuildingReplacementClearance(input)).toEqual({ok:false,reason:'occupied-addition',blockers:[body.id]});
  });
  it('accepts the same width change only when every required body stays clear',()=>{
    const leaf=part({w:.9,d:.06,door:{id:'entry',level:0,index:0,axis:'x',swingX:0,swingZ:1}});
    const input=pair([leaf],[{...leaf,w:1.4}]);input.bodies=[{...body,xM:13}];
    expect(checkBuildingReplacementClearance(input)).toMatchObject({ok:true,checkedIds:[body.id]});
    expect(input.before.buildings[0].parts[0].w).toBe(.9);
    expect(input.bodies[0].xM).toBe(13);
  });
  it('recognizes coverage by several old pieces rather than requiring one enclosing box',()=>{
    const input=pair([part({x:-.5,w:1}),part({x:.5,w:1})],[part({w:2})]);
    expect(checkBuildingReplacementClearance(input)).toEqual({ok:true,checkedIds:[body.id],addedBoxes:0});
  });
  it('preserves an existing overlap without claiming it is a valid new placement',()=>{
    const old=part({furnishing:furniture}),input=pair([old],[old,part({x:4})]);
    expect(checkBuildingReplacementClearance(input)).toMatchObject({ok:true,checkedIds:[body.id]});
  });
  it('checks asymmetric bodies in their accepted facing',()=>{
    const input=pair([],[part()]),measured={...body,xM:10.9,
      footprint:{minXM:-.6,maxXM:.05,minZM:-.1,maxZM:.1,yawRad:0}};
    expect(checkBuildingReplacementClearance({...input,bodies:[measured]})).toMatchObject({ok:false,reason:'occupied-addition'});
    expect(checkBuildingReplacementClearance({...input,bodies:[{...measured,footprint:{...measured.footprint,yawRad:Math.PI}}]})).toMatchObject({ok:true});
  });
  it('checks upper-floor people even when the ground-floor player clears the widened frame',()=>{
    const frame=part({baseY:2,h:4,w:.8}),input=pair([frame],[{...frame,w:1.4}]);
    const upstairs={...body,id:'resident:b1:child',xM:10.6,yM:3,heightM:1.4};
    expect(checkBuildingReplacementClearance({...input,bodies:[body,upstairs],requiredIds:[body.id,upstairs.id]}))
      .toEqual({ok:false,reason:'occupied-addition',blockers:[upstairs.id]});
  });
  it('does not let a former low support excuse a new torso obstacle in the same volume',()=>{
    const old=part({h:.4}),input=pair([old],[{...old,furnishing:furniture}]);
    input.bodies=[{...body,yM:.25}];
    expect(checkBuildingReplacementClearance(input)).toEqual({ok:false,reason:'occupied-addition',blockers:[body.id]});
  });
  it('does not demand body relocation for a pure removal',()=>{
    expect(checkBuildingReplacementClearance(pair([part()],[]))).toEqual({ok:true,checkedIds:[body.id],addedBoxes:0});
  });
  it('refuses missing, duplicate and malformed measured bodies',()=>{
    const input=pair([],[]);
    expect(checkBuildingReplacementClearance({...input,requiredIds:[body.id,'resident:b1:child']})).toMatchObject({ok:false,reason:'missing-or-invalid-body'});
    expect(checkBuildingReplacementClearance({...input,bodies:[body,body],requiredIds:[body.id,body.id]})).toMatchObject({ok:false,reason:'missing-or-invalid-body'});
    expect(checkBuildingReplacementClearance({...input,bodies:[{...body,heightM:NaN}]})).toMatchObject({ok:false,reason:'missing-or-invalid-body'});
  });
  it('refuses changed terrain, support, building transforms and unrelated buildings',()=>{
    const input=pair([],[]);
    expect(checkBuildingReplacementClearance({...input,after:{...input.after,heights:[0,0,0,0]}})).toMatchObject({ok:false,reason:'different-world'});
    const floor=part({h:.1,walkSurface:'floor'});
    expect(checkBuildingReplacementClearance(pair([floor],[{...floor,h:.2}]))).toMatchObject({ok:false,reason:'changed-support'});
    expect(checkBuildingReplacementClearance({...input,after:{...input.after,buildings:[{...input.after.buildings[0],xM:11}]}})).toMatchObject({ok:false,reason:'different-building'});
    const unrelated={...input.before.buildings[0],id:'wf-plot-1-2'};
    const before={...input.before,buildings:[...input.before.buildings,unrelated]},after={...input.after,buildings:[...input.after.buildings,{...unrelated}]};
    expect(checkBuildingReplacementClearance({...input,before,after})).toMatchObject({ok:false,reason:'different-building'});
  });
  it('refuses invalid canonical geometry and ignores combat-only enclosures',()=>{
    expect(checkBuildingReplacementClearance(pair([],[part({w:NaN})]))).toMatchObject({ok:false,reason:'invalid-geometry'});
    expect(checkBuildingReplacementClearance(pair([],[part({renderRole:'tactical-only'})]))).toEqual({ok:true,checkedIds:[body.id],addedBoxes:0});
  });
});
