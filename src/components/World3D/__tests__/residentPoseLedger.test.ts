import { describe, expect, it } from 'vitest';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { ResidentPoseLedger } from '../residentPoseLedger';
import { stepCrowdGroundMotion } from '../crowdGroundMotion';

describe('resident accepted-pose continuity',()=>{
  it('copies per-person observations, refuses unqualified frames and restores atomically once',()=>{
    let observation:{sourceIdentity:string;observedAt:string}|null={sourceIdentity:'ground',observedAt:'0351-01-01T08:00:00Z'};
    const ledger=new ResidentPoseLedger(()=>observation),pose={xM:1,yM:3,zM:2,yawRad:.5};
    ledger.accept('person',pose);observation!.observedAt='0351-01-01T09:00:00Z';
    expect(ledger.readReceipt('person')!.observation!.observedAt).toBe('0351-01-01T08:00:00Z');
    observation=null;ledger.accept('person',{...pose,xM:99});expect(ledger.read('person')).toEqual(pose);
    const saved=ledger.snapshot(),restored=new ResidentPoseLedger(()=>null);restored.hydrate(saved);
    saved[0][1].pose.xM=77;expect(restored.read('person')).toEqual(pose);
    expect(()=>restored.hydrate([])).toThrow('untouched');
    const refused=new ResidentPoseLedger();
    expect(()=>refused.hydrate([ledger.snapshot()[0],ledger.snapshot()[0]])).toThrow();
    expect(refused.snapshot()).toEqual([]);
  });
  it('keeps source-wide route compatibility out of a dated personal observation',()=>{
    const observation={sourceIdentity:'current',observedAt:'0351-01-01T08:00:00.000Z',compatibleRouteSources:{379:['old']}};
    const ledger=new ResidentPoseLedger(()=>observation);
    ledger.accept('person',{xM:1,yM:0,zM:2,yawRad:0});
    expect(ledger.readReceipt('person')!.observation).toEqual({sourceIdentity:'current',observedAt:observation.observedAt});
    observation.compatibleRouteSources[379].push('unrelated');
    expect('compatibleRouteSources'in ledger.readReceipt('person')!.observation!).toBe(false);
  });
  it('hands off one copied physical receipt including route progress and reported refusals',()=>{
    const ledger=new ResidentPoseLedger(),pose={xM:1,yM:3,zM:2,yawRad:.5};
    const cursor={sourceKey:'379:b201:head:home-to-shop:day1',nextWaypointIndex:1};
    ledger.accept('379:b201:head',pose,{streetRoute:cursor,blocked:true,turnBlocked:false});
    pose.yM=99;cursor.nextWaypointIndex=9;
    const receipt=ledger.readReceipt('379:b201:head')!;
    expect(receipt).toEqual({pose:{xM:1,yM:3,zM:2,yawRad:.5},
      streetRoute:{sourceKey:'379:b201:head:home-to-shop:day1',nextWaypointIndex:1},blocked:true,turnBlocked:false});
    receipt.pose.xM=77;receipt.streetRoute!.nextWaypointIndex=3;
    expect(ledger.read('379:b201:head')).toEqual({xM:1,yM:3,zM:2,yawRad:.5});
    expect(ledger.readReceipt('379:b201:head')!.streetRoute!.nextWaypointIndex).toBe(1);
    expect(ledger.readReceipt('other:head')).toBeUndefined();
    // Existing two-argument drawing callers cannot erase navigation metadata.
    ledger.accept('379:b201:head',{xM:2,yM:3,zM:2,yawRad:.6});
    expect(ledger.readReceipt('379:b201:head')).toMatchObject({pose:{xM:2,yM:3},blocked:true,
      streetRoute:{nextWaypointIndex:1}});
  });
  it('distinguishes omitted route metadata from explicit clearing and false refusal flags',()=>{
    const ledger=new ResidentPoseLedger(),pose={xM:1,yM:0,zM:2,yawRad:0};
    ledger.accept('person',pose,{streetRoute:{sourceKey:'route',nextWaypointIndex:0},blocked:true,turnBlocked:true});
    ledger.accept('person',pose,{});
    expect(ledger.readReceipt('person')!.streetRoute).toEqual({sourceKey:'route',nextWaypointIndex:0});
    ledger.accept('person',pose,{streetRoute:null,blocked:false,turnBlocked:false});
    expect(ledger.readReceipt('person')).toEqual({pose,blocked:false,turnBlocked:false});
  });
  it('rejects invalid metadata atomically without moving feet or losing the old route',()=>{
    const ledger=new ResidentPoseLedger(),pose={xM:1,yM:3,zM:2,yawRad:.5};
    ledger.accept('person',pose,{streetRoute:{sourceKey:'route',nextWaypointIndex:1},blocked:true});
    const before=ledger.readReceipt('person');
    for(const update of [
      {streetRoute:{sourceKey:'',nextWaypointIndex:1}},
      {streetRoute:{sourceKey:'route',nextWaypointIndex:-1}},
      {streetRoute:{sourceKey:'route',nextWaypointIndex:1.5}},
      {streetRoute:{sourceKey:'route',nextWaypointIndex:NaN}},
      {blocked:'yes'},
    ]){
      expect(()=>ledger.accept('person',{...pose,xM:99},update as Parameters<ResidentPoseLedger['accept']>[2])).toThrow(RangeError);
      expect(ledger.readReceipt('person')).toEqual(before);
    }
  });
  it('hands the same accepted feet between models without aliasing or numeric-id collisions',()=>{
    const ledger=new ResidentPoseLedger(),first={xM:1,yM:3,zM:2,yawRad:.5};
    ledger.accept('household-a:member-1',first);first.yM=99;
    const detail=ledger.read('household-a:member-1')!;expect(detail.yM).toBe(3);
    detail.xM=7;expect(ledger.read('household-a:member-1')!.xM).toBe(1);
    ledger.accept('household-a:member-1',detail);
    expect(ledger.read('household-a:member-1')).toEqual({...detail});
    expect(ledger.read('household-b:member-1')).toBeUndefined();
    expect(new ResidentPoseLedger().read('household-a:member-1')).toBeUndefined();
  });
  it('rejects malformed receipts without erasing accepted feet',()=>{
    const ledger=new ResidentPoseLedger(),pose={xM:1,yM:0,zM:1,yawRad:0};ledger.accept('person',pose);
    expect(()=>ledger.accept('person',{...pose,yM:NaN})).toThrow(RangeError);
    expect(()=>ledger.accept('',pose)).toThrow(RangeError);expect(ledger.read('person')).toEqual(pose);
  });
  it('cannot bypass a refused deep-water crossing by changing model or schedule window',()=>{
    const g={cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),extentMetersX:48,extentMetersZ:48,
      features:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],decks:[],gatehouses:[],towns:[],occupants:[],rosters:[],buildings:[],props:[],waterBodies:[],
      rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[2,2]}]} as GroundWorld;
    const source=JSON.stringify(g),ledger=new ResidentPoseLedger(),key='burg379:household:member';
    const body={standingHeightM:1.8,mouthHeightM:1.5,radiusM:.5,
      footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}};
    ledger.accept(key,{xM:20,yM:0,zM:1,yawRad:0});
    const schedule={xM:20,zM:19};
    const crowd=stepCrowdGroundMotion(g,ledger.read(key)!,schedule,30,body);expect(crowd.blocked).toBe(true);
    expect(crowd.water.reason).toBe('deep-water');expect(crowd.zM).toBeGreaterThan(1);
    ledger.accept(key,crowd);
    const detail=stepCrowdGroundMotion(g,ledger.read(key)!,schedule,30,body);
    ledger.accept(key,detail);
    const nextWindow=stepCrowdGroundMotion(g,ledger.read(key)!,schedule,30,body);
    expect(detail.zM).toBeCloseTo(crowd.zM);expect(nextWindow.zM).toBeCloseTo(crowd.zM);
    expect(nextWindow.zM).toBeLessThan(6);expect(JSON.stringify(g)).toBe(source);
  });
});
