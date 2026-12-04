/** Physical route progress across a clock jump, refusal and save-shaped round trip. */
import {describe,expect,it} from 'vitest';
import {residentStreetProgress,type ResidentStreetCursor} from '../residentStreetProgress';

describe('accepted street waypoint progress',()=>{
  const route=[{xM:0,zM:0},{xM:0,zM:-3},{xM:20,zM:-3},{xM:20,zM:12}];
  it('keeps the first exit turn even when the scheduled sample is far beyond it',()=>{
    const result=residentStreetProgress('homeward',route,route[0]);
    expect(result).toEqual({kind:'target',cursor:{sourceKey:'homeward',nextWaypointIndex:1},target:route[1],arrived:false});
    expect(route[0]).toEqual({xM:0,zM:0});
  });
  it('holds a refused step and advances only after accepted feet reach its bend',()=>{
    const cursor={sourceKey:'homeward',nextWaypointIndex:1};
    expect(residentStreetProgress('homeward',route,{xM:0,zM:0},cursor)).toMatchObject({cursor,target:route[1],arrived:false});
    expect(residentStreetProgress('homeward',route,route[1],cursor)).toMatchObject({cursor:{nextWaypointIndex:2},target:route[2],arrived:false});
    expect(cursor.nextWaypointIndex).toBe(1);
  });
  it('does not treat proximity to a later crossing as having walked earlier corners',()=>{
    expect(residentStreetProgress('homeward',route,route[2],{sourceKey:'homeward',nextWaypointIndex:1}))
      .toMatchObject({cursor:{nextWaypointIndex:1},target:route[1],arrived:false});
  });
  it('retains the same unreached corner through a JSON cursor round trip',()=>{
    const cursor=JSON.parse(JSON.stringify({sourceKey:'homeward',nextWaypointIndex:2})) as ResidentStreetCursor;
    expect(residentStreetProgress('homeward',route,{xM:3,zM:-3},cursor)).toMatchObject({cursor,target:route[2],arrived:false});
  });
  it('requires actual last-point contact and never equates it with entering the home',()=>{
    const cursor={sourceKey:'homeward',nextWaypointIndex:3};
    expect(residentStreetProgress('homeward',route,route[2],cursor)).toMatchObject({arrived:false});
    expect(residentStreetProgress('homeward',route,route[3],cursor)).toMatchObject({arrived:true});
  });
  it('retains accepted street completion after a saved cursor and an indoor step',()=>{
    const completed=residentStreetProgress('homeward',route,route[3],{sourceKey:'homeward',nextWaypointIndex:3});
    expect(completed).toMatchObject({cursor:{nextWaypointIndex:route.length},arrived:true});
    if(completed.kind!=='target')throw new Error('source route refused');
    const restored=JSON.parse(JSON.stringify(completed.cursor)) as ResidentStreetCursor;
    expect(residentStreetProgress('homeward',route,{xM:21,zM:13},restored))
      .toMatchObject({cursor:restored,target:route[3],arrived:true});
    // A cursor still requesting the doorstep cannot claim completion merely
    // because the body is now somewhere inside the destination footprint.
    expect(residentStreetProgress('homeward',route,{xM:21,zM:13},{sourceKey:'homeward',nextWaypointIndex:3}))
      .toMatchObject({arrived:false});
  });
  it('refuses a changed source and invalid imported progress instead of skipping ahead',()=>{
    expect(residentStreetProgress('new-route',route,route[0],{sourceKey:'old-route',nextWaypointIndex:2}))
      .toEqual({kind:'refused',reason:'changed-source'});
    for(const index of [-1,1.5,5,NaN])expect(residentStreetProgress('homeward',route,route[0],{sourceKey:'homeward',nextWaypointIndex:index}))
      .toEqual({kind:'refused',reason:'invalid-cursor'});
  });
  it('rejects unusable geometry and does not let a huge arrival radius grant progress',()=>{
    expect(residentStreetProgress('homeward',[{xM:NaN,zM:0},route[1]],route[0])).toMatchObject({kind:'refused'});
    expect(residentStreetProgress('homeward',route,route[0],undefined,10)).toMatchObject({kind:'refused'});
  });
});
