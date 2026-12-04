import { describe, expect, it } from 'vitest';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { stepCrowdGroundMotion, type CrowdGroundBody } from '../crowdGroundMotion';

function ground(water = 2): GroundWorld {
  return { cols:32, rows:32, heights:Array(1024).fill(0), biomeIds:Array(1024).fill('plains'),
    extentMetersX:48, extentMetersZ:48, features:[], props:[], hostiles:[], hiddenSites:[],
    dungeonEntrances:[], roads:[], walls:[], waterBodies:[], decks:[], gatehouses:[], towns:[],
    buildings:[], rosters:[], occupants:[],
    rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[water,water]}] };
}
const body: CrowdGroundBody = {standingHeightM:1.8,mouthHeightM:1.55,radiusM:Math.hypot(.3,.2),
  footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}};

describe('continuous crowd ground movement', () => {
  it('rejects invalid measured anatomy instead of borrowing a smaller legacy body', () => {
    const start={xM:20,zM:1,yM:0,yawRad:0};
    for(const standingHeightM of [NaN,0,-1]) {
      expect(()=>stepCrowdGroundMotion(ground(),start,start,0,{...body,standingHeightM})).toThrow(RangeError);
    }
    expect(()=>stepCrowdGroundMotion(ground(),start,start,0,{...body,radiusM:.1})).toThrow(RangeError);
  });
  it('refuses a wet intermediate route even when both schedule endpoints are dry', () => {
    const g=ground(), before=JSON.stringify(g), start={xM:20,zM:1,yM:0,yawRad:0};
    const next=stepCrowdGroundMotion(g,start,{xM:20,zM:19},30,body);
    expect(next.blocked).toBe(true); expect(next.water.reason).toBe('deep-water');
    expect(next.zM).toBeGreaterThan(1); expect(next.zM).toBeLessThan(6);
    // A later schedule pass must retry from accepted feet, not leap to its target.
    const retry=stepCrowdGroundMotion(g,next,{xM:20,zM:19},30,body);
    expect(retry.zM).toBeCloseTo(next.zM); expect(retry.blocked).toBe(true);
    expect(JSON.stringify(g)).toBe(before); expect(start.zM).toBe(1);
  });
  it('walks a supported deck while preserving a separate under-bridge layer', () => {
    const g=ground(), surfaces={surfaceHeightsAt:()=>[3],intersectsBody:()=>false};
    const above=stepCrowdGroundMotion(g,{xM:20,zM:1,yM:3,yawRad:0},{xM:20,zM:19},18,body,undefined,surfaces);
    expect(above.blocked).toBe(false); expect(above.zM).toBeCloseTo(19); expect(above.yM).toBe(3);
    const below=stepCrowdGroundMotion(g,{xM:20,zM:10,yM:0,yawRad:0},{xM:21,zM:10},1,body,undefined,surfaces);
    expect(below).toMatchObject({xM:20,zM:10,yM:0,blocked:true,spentMovementM:0});
  });
  it('stops at a disconnected deck end instead of jumping the gap', () => {
    const surfaces={surfaceHeightsAt:(_x:number,z:number)=>z<10?[3]:[],intersectsBody:()=>false};
    const next=stepCrowdGroundMotion(ground(),{xM:20,zM:1,yM:3,yawRad:0},{xM:20,zM:19},18,body,undefined,surfaces);
    expect(next.blocked).toBe(true); expect(next.zM).toBeLessThan(10); expect(next.yM).toBe(3);
  });
  it('charges wading effort and refuses immersion when mouth anatomy is unknown', () => {
    const start={xM:20,zM:10,yM:0,yawRad:Math.PI/2};
    const wet=stepCrowdGroundMotion(ground(.4),start,{xM:21,zM:10},1,body);
    expect(wet.xM).toBeCloseTo(20.5); expect(wet.spentMovementM).toBeCloseTo(1);
    const unknown=stepCrowdGroundMotion(ground(.4),start,{xM:21,zM:10},1,{...body,mouthHeightM:undefined});
    expect(unknown).toMatchObject({...start,blocked:true,spentMovementM:0});
  });
  it('preserves finite accepted feet when support disappears and during idle', () => {
    const start=Object.freeze({xM:20,zM:10,yM:3,yawRad:0});
    expect(stepCrowdGroundMotion(ground(),start,{xM:21,zM:10},1,body)).toMatchObject({...start,blocked:true});
    expect(stepCrowdGroundMotion(ground(),start,start,0,body)).toMatchObject({...start,spentMovementM:0});
  });
  it('checks the whole body turn and keeps its facing when a structural beam obstructs it', () => {
    const g=ground(-1);
    g.buildings=[{id:'beam',xM:20,zM:10,cornersM:[{x:18,z:8},{x:22,z:8},{x:22,z:12},{x:18,z:12}],
      parts:[{x:.6,z:0,w:.1,d:3,h:3,baseY:0,colorHex:'#654321'}]}] as GroundWorld['buildings'];
    const long={...body,radiusM:.9,footprint:{minXM:-.2,maxXM:.2,minZM:-.8,maxZM:.8,yawRad:0}};
    const next=stepCrowdGroundMotion(g,{xM:20,zM:10,yM:0,yawRad:0},{xM:21,zM:10},1,long);
    expect(next.turnBlocked).toBe(true); expect(next.yawRad).toBe(0);
    expect(next.blocked).toBe(true); expect(next.xM).toBeLessThan(20.5);
  });
});
