/** First placement uses the actual walking/body/water checks. Only the
 * canonical schedule request is supplied here; its identity/clock/route
 * reconstruction has separate groundAgentMotion coverage. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import * as motion from '@/systems/worldforge/bridge/groundAgentMotion';
import { placeNewResidentStreetBody } from '../residentStreetPlacement';
import type { CrowdGroundBody } from '../crowdGroundMotion';

function ground(): GroundWorld {
  return { cols:32, rows:32, heights:Array(1024).fill(0), biomeIds:Array(1024).fill('plains'),
    extentMetersX:48, extentMetersZ:48, features:[], props:[], hostiles:[], hiddenSites:[],
    dungeonEntrances:[], roads:[], walls:[], waterBodies:[], decks:[], gatehouses:[], towns:[],
    buildings:[], rosters:[], occupants:[],
    rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[2,2]}] };
}
const body: CrowdGroundBody = { standingHeightM:1.8, radiusM:Math.hypot(.3,.2),
  footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0} };
const sample = { xM:20, yM:0, zM:10, yawRad:Math.PI };
const source = { burgId:1, memberId:'b1:head', observation:{sourceIdentity:'retained-source',observedAt:'0351-01-01T08:30:00Z'} };
function journey(origin={xM:20,zM:1}) {
  const request={kind:'ready',sourceKey:'source-route',leg:{departed:true,route:[origin,{xM:20,zM:19}]}} as const;
  vi.spyOn(motion,'groundResidentStreetRequest').mockReturnValue(request as never);
  return request;
}
afterEach(()=>vi.restoreAllMocks());

describe('new resident street placement',()=>{
  it('begins at the real route origin with its first unvisited corner, never at the elapsed wet sample',()=>{
    const g=ground(),request=journey(),before=JSON.stringify({g,request,sample,body,source});
    expect(placeNewResidentStreetBody(g,sample,body,source)).toEqual({kind:'ready',
      pose:{xM:20,yM:0,zM:1,yawRad:0},streetRoute:{sourceKey:'source-route',nextWaypointIndex:1}});
    expect(JSON.stringify({g,request,sample,body,source})).toBe(before);
  });
  it('refuses an invalid journey without substituting the clock point or a later dry corner',()=>{
    vi.spyOn(motion,'groundResidentStreetRequest').mockReturnValue({kind:'refused',reason:'incompatible-original-leg'});
    expect(placeNewResidentStreetBody(ground(),{...sample,zM:1},body,source))
      .toEqual({kind:'refused',reason:'incompatible-original-leg'});
  });
  it('rejects a wet origin even when its destination is dry and an overhead deck exists',()=>{
    journey({xM:20,zM:10});
    const surfaces={surfaceHeightsAt:()=>[3],intersectsBody:()=>false};
    expect(placeNewResidentStreetBody(ground(),sample,body,source,undefined,surfaces))
      .toEqual({kind:'refused',reason:'initial-water-contact'});
  });
  it('preserves a dry below-bridge layer instead of selecting the highest surface',()=>{
    journey();
    expect(placeNewResidentStreetBody(ground(),sample,body,source,undefined,
      {surfaceHeightsAt:()=>[3],intersectsBody:()=>false})).toMatchObject({kind:'ready',pose:{yM:0}});
  });
  it('never searches through a flooded origin to a dry point on the other bank',()=>{
    journey({xM:20,zM:13.8});
    expect(placeNewResidentStreetBody(ground(),sample,body,source))
      .toMatchObject({kind:'refused',reason:'initial-water-contact'});
  });
  it('cannot skip the first connector bend to find space on a later segment',()=>{
    const g=ground();
    vi.spyOn(motion,'groundResidentStreetRequest').mockReturnValue({kind:'ready',sourceKey:'source-route',
      leg:{route:[{xM:20,zM:1},{xM:20,zM:1.1},{xM:20,zM:19}]}} as never);
    g.buildings=[{id:'obstruction',xM:20,zM:1,cornersM:[{x:18,z:0},{x:22,z:0},{x:22,z:4},{x:18,z:4}],
      parts:[{x:0,z:0,w:1,d:1,h:3,baseY:0,colorHex:'#654321'}]}] as GroundWorld['buildings'];
    expect(placeNewResidentStreetBody(g,sample,body,source))
      .toMatchObject({kind:'refused',reason:'initial-body-obstruction'});
  });
  it('checks the whole footprint at the water edge instead of just its center',()=>{
    journey({xM:20,zM:5.9});
    expect(placeNewResidentStreetBody(ground(),sample,body,source)).toMatchObject({kind:'refused',reason:'initial-water-contact'});
  });
  it('refuses an interior water patch even when its route origin and four body corners are dry',()=>{
    const g=ground();g.rivers=[];journey({xM:20,zM:20});
    g.waterBodies=[{kind:'lake',surfaceY:2,pointsM:[
      {x:20.13,z:20.05},{x:20.17,z:20.05},{x:20.17,z:20.15},{x:20.13,z:20.15},
    ]}];
    expect(placeNewResidentStreetBody(g,{...sample,zM:20},body,source))
      .toMatchObject({kind:'refused',reason:'initial-water-contact'});
  });
  it('finds room on the same initial connector without claiming the obstructed origin was visited',()=>{
    const g=ground();journey();
    g.buildings=[{id:'obstruction',xM:20,zM:1,cornersM:[{x:18,z:0},{x:22,z:0},{x:22,z:4},{x:18,z:4}],
      parts:[{x:0,z:0,w:1,d:1,h:3,baseY:0,colorHex:'#654321'}]}] as GroundWorld['buildings'];
    const result=placeNewResidentStreetBody(g,sample,body,source);
    expect(result).toMatchObject({kind:'ready',streetRoute:{sourceKey:'source-route',nextWaypointIndex:0}});
    if(result.kind!=='ready')throw Error('No source connector stance');
    expect(result.pose.zM).toBeGreaterThan(1.7);
    expect(result.pose.zM).toBeLessThanOrEqual(4);
  });
  it('waits for an occupied source stance and retries the same origin when the person leaves',()=>{
    journey();
    const space=new Map([1,1.8,2.6,3.4,4.2].map((zM,i)=>['other'+i,{xM:20,yM:0,zM,radiusM:.5,heightM:1.7}]));
    expect(placeNewResidentStreetBody(ground(),sample,body,source,undefined,undefined,{key:'new',space}))
      .toMatchObject({kind:'refused',reason:'initial-person-obstruction'});
    space.clear();
    expect(placeNewResidentStreetBody(ground(),sample,body,source,undefined,undefined,{key:'new',space}))
      .toMatchObject({kind:'ready',pose:{xM:20,yM:0,zM:1}});
  });
  it('does not create an unsupported underground arrival or invent a layer',()=>{
    journey();
    expect(placeNewResidentStreetBody(ground(),sample,body,source,undefined,
      {surfaceHeightsAt:()=>[],intersectsBody:()=>false,replacesTerrainAt:()=>true}))
      .toMatchObject({kind:'refused',reason:'unresolved-support-layer'});
  });
  it('admits a dry stationary source task and refuses an unresolved water ribbon',()=>{
    vi.spyOn(motion,'groundResidentStreetRequest').mockReturnValue({kind:'absent'});
    expect(placeNewResidentStreetBody(ground(),{...sample,zM:1},body,source)).toMatchObject({kind:'ready',pose:{zM:1,yM:0}});
    const g=ground();g.rivers[0].waterlineY=undefined;
    expect(placeNewResidentStreetBody(g,sample,body,source)).toMatchObject({kind:'refused',reason:'initial-water-contact'});
  });
  it('refuses invalid or incompletely bounded anatomy rather than borrowing a small proxy',()=>{
    for(const invalid of [{...body,standingHeightM:NaN},{...body,radiusM:.1}])
      expect(placeNewResidentStreetBody(ground(),sample,invalid,source).kind).toBe('refused');
  });
});
