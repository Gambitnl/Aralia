import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import type { LoadedChunk, BuildingOccupantRender } from '@/systems/world3d/types';
import { createResidentDoorSampler, mergeResidentDoorOpens } from '../residentDoorUse';
import * as groundMotion from '@/systems/worldforge/bridge/groundAgentMotion';
import { occupantLocationAt } from '@/systems/worldforge/roster/occupantSchedule';
import type { TownPlan } from '@/systems/worldforge/artifacts';
import {collectInteriorOccupants} from '../InteriorOccupants';
import {sitePartScenePosition} from '@/systems/worldforge/bridge/sitePartTransform';

function fixture() {
  const occ: BuildingOccupantRender = {id:84, burgId:675, householdMemberId:'b34:head', name:'Fenna Hartham', ageBand:'adult', body:{} as never,
    stationsByHour:Array.from({length:24},(_,h)=>h<8 ? {xFt:0,yFt:10,level:0,activity:'hearthside'} : null)};
  const part={x:0,z:0,w:1,h:2,d:0.1,baseY:0,colorHex:'#65462f',door:{id:'entry',level:0,index:0,axis:'x' as const,swingX:0,swingZ:1}};
  const loaded=[{cx:0,cy:0,bundle:{sites:[{id:'wf-plot-675-34',localX:0,localZ:0,surfaceY:0,interiorWidthFt:20,interiorDepthFt:20,
    frontDoorOffsetX:0,frontDoorOffsetZ:0,parts:[part],occupants:[occ]}]}}] as unknown as LoadedChunk[];
  const ground={cols:2,rows:2,extentMetersX:48,extentMetersZ:48,heights:[0,0,0,0],buildings:[],rosters:[{burgId:675,occupants:[{id:84,householdMemberId:'b34:head',name:occ.name,homePlotId:34,workPlotId:123,occupation:'merchant',ageBand:'adult'}]}]} as unknown as GroundWorld;
  return {loaded,ground,occ};
}

describe('resident entry use',()=>{
  it('opens the assigned leaf during departure, closes after passage, and rebuilds from the same clock',()=>{
    const {loaded,ground}=fixture();
    const sample=createResidentDoorSampler(ground,loaded,{x:0,z:0});
    expect(sample(7.5).size).toBe(0);
    const nearDeparture=8-0.2/3600;
    const users=sample(nearDeparture);
    expect([...users]).toEqual([['wf-plot-675-34/entry',['Fenna Hartham']]]);
    expect(sample(nearDeparture)).toBe(users);
    expect([...createResidentDoorSampler(ground,loaded,{x:0,z:0})(nearDeparture)]).toEqual([...users]);
    expect(sample(9).size).toBe(0);
  });
  it('requires exact source identity and name, not a nearby unrelated resident',()=>{
    const {loaded,ground,occ}=fixture();
    for (const patch of [{householdMemberId:'b99:head'},{name:'A different Fenna'},{burgId:676},{householdMemberId:undefined}]) {
      const original={...occ};Object.assign(occ,patch);
      expect(createResidentDoorSampler(ground,loaded,{x:0,z:0})(8-0.2/3600).size).toBe(0);
      Object.assign(occ,original);
    }
  });
  it('does not open during indoor chores merely because the resident goes out next hour',()=>{
    const {loaded,ground,occ}=fixture();
    // The live Hartham children walk from breakfast to chores at08:00, but
    // their OUT slot starts at09:00. A near-door chore leg is not departure.
    occ.stationsByHour[7]={xFt:14,yFt:10,level:0,activity:'meal'};
    occ.stationsByHour[8]={xFt:9,yFt:10,level:0,activity:'chores'};
    expect(createResidentDoorSampler(ground,loaded,{x:0,z:0})(8+1/3600).size).toBe(0);
    expect(createResidentDoorSampler(ground,loaded,{x:0,z:0})(9-0.2/3600).size).toBe(1);
  });
  it('opens only the actual commute endpoint near a moving street body',()=>{
    const {loaded,ground}=fixture();
    const spy=vi.spyOn(groundMotion,'groundAgentScenePositions');
    spy.mockReturnValue([{burgId:675,occupantId:84,name:'Fenna Hartham',xM:0,zM:0,surfaceY:0,moving:true}] as never);
    expect(createResidentDoorSampler(ground,loaded,{x:0,z:0})(8).size).toBe(1);
    spy.mockReturnValue([{burgId:675,occupantId:84,name:'Fenna Hartham',xM:10,zM:0,surfaceY:0,moving:true}] as never);
    // GG-606: street positions are kept per ground and clock (a pure function of
    // both), so the moved body is a new ground state, not the same ground again.
    expect(createResidentDoorSampler({...ground},loaded,{x:0,z:0})(8).size).toBe(0);
    spy.mockRestore();
  });
  it('opens the home leaf for an errand trip when the town street graph is known (GG-601)',()=>{
    const {loaded,ground,occ}=fixture();
    // A resident with no job: their OUT block is an errand to the market.
    const person={id:84,householdMemberId:'b34:head',name:occ.name,homePlotId:34,occupation:'resident',ageBand:'adult'} as const;
    const out=Array.from({length:24},(_,h)=>h).filter(h=>occupantLocationAt(person as never,h).activity==='out');
    expect(out.length).toBeGreaterThan(0);
    occ.stationsByHour=Array.from({length:24},(_,h)=>out.includes(h)?null:{xFt:0,yFt:10,level:0,activity:'hearthside'});
    const plan={burgId:675,streets:[{id:1,widthFt:10,centerline:[[-50,0],[600,0]]}],plots:[
      {id:34,role:'house',footprint:[[0,5],[20,5],[20,25],[0,25]]},
      {id:200,role:'market',footprint:[[200,5],[220,5],[220,25],[200,25]]}]} as unknown as TownPlan;
    const spy=vi.spyOn(groundMotion,'groundAgentScenePositions');
    spy.mockReturnValue([{burgId:675,occupantId:84,name:occ.name,xM:0,zM:0,surfaceY:0,moving:true}] as never);
    const leaving=out[0]+0.01;
    const withoutGraph={...ground,rosters:[{burgId:675,occupants:[person]}]} as unknown as GroundWorld;
    expect(createResidentDoorSampler(withoutGraph,loaded,{x:0,z:0})(leaving).size).toBe(0);
    const withGraph={...withoutGraph,townPlans:[{burgId:675,plan}]} as unknown as GroundWorld;
    expect([...createResidentDoorSampler(withGraph,loaded,{x:0,z:0})(leaving)]).toEqual([['wf-plot-675-34/entry',[occ.name]]]);
    spy.mockRestore();
    void ground;
  });
  it('never erases or mutates player-saved door opens when resident use ends',()=>{
    const saved=new Set(['shop/player-open']),users=new Map([['home/entry',['Fenna Hartham']]]);
    expect([...mergeResidentDoorOpens(saved,users)!]).toEqual(['shop/player-open','home/entry']);
    expect([...saved]).toEqual(['shop/player-open']);expect(users.size).toBe(1);
    expect(mergeResidentDoorOpens(saved,new Map())).toBe(saved);
    expect(mergeResidentDoorOpens(undefined,new Map())).toBeUndefined();
  });
});

/** Live delayed commutes must use accepted bodies and the physical route,
 * even when the schedule already places the resident at work. The callback
 * here isolates the door consumer; street-source validation stays upstream. */
function delayedEntryFixture(){
 const f=fixture(),key='resident:675:b34:head',door='wf-plot-675-34/entry';
 let actual:any={xM:0,zM:-1,yM:0,radiusM:.15,heightM:1.8},ledger:any=actual,available=true,opens=new Set<string>();
 let request:any={kind:'target',departed:true,arrived:false,target:{xM:0,zM:0},cursor:{sourceKey:'original-08:00',nextWaypointIndex:1},
  leg:{occupantId:84,memberId:'b34:head',fromPlotId:34,toPlotId:123,route:[{xM:0,zM:0},{xM:10,zM:0}]}};
 const others=new Map<string,any>();let market:any=null,marketPermitted=true;
 const marketLife={read:()=>market,permitted:vi.fn(()=>marketPermitted)};
 const predicted=vi.spyOn(groundMotion,'groundAgentScenePositions').mockReturnValue([{burgId:675,occupantId:84,name:f.occ.name,xM:0,zM:0,surfaceY:0,moving:true}] as never);
 const readStreetRequest=vi.fn(()=>request);
 const context={readBodies:()=>available?new Map([...others,...(ledger?[[key,ledger] as const]:[])]):null,readOpenDoors:()=>opens,readStreetRequest,marketLife};
 const sample=createResidentDoorSampler(f.ground,f.loaded,{x:0,z:0},()=>actual,context);
 return {...f,key,door,sample,predicted,others,readStreetRequest,marketLife,
  setMarket:(v:any)=>{market=v;},setMarketPermitted:(v:boolean)=>{marketPermitted=v;},setActual:(v:any)=>{actual=v;ledger=v;},setLedger:(v:any)=>{ledger=v;},
  setAvailable:(v:boolean)=>{available=v;},setOpen:(v:string[])=>{opens=new Set(v);},setRequest:(v:any)=>{request=v;},request:()=>request};
}

/** A real admitted work packet gives an interior destination after the street
 * cursor is complete. The same source floor/transform distinguishes outside
 * approach from standing indoors; no clock-predicted feet are substituted. */
function completedWorkEntryFixture(withFloor=true){
 const f=delayedEntryFixture(),home=f.loaded[0].bundle.sites[0],person=f.ground.rosters[0].occupants[0];
 delete person.workPlotId;person.employment={plotId:123,role:'staff'};
 f.setRequest({...f.request(),arrived:true,cursor:{...f.request().cursor,nextWaypointIndex:2}});
 const workOcc={...f.occ,stationsByHour:Array.from({length:24},(_,h)=>h>=8&&h<18?{xFt:10,yFt:12,level:0,activity:'work' as const}:null)};
 const floor={x:0,z:2,w:4,d:4,h:.1,colorHex:'#654',walkSurface:'floor' as const};
 const work={...home,id:'wf-plot-675-123',localX:10,parts:[home.parts![0],...(withFloor?[floor]:[])],occupants:[workOcc]};
 const loaded=[{...f.loaded[0],bundle:{...f.loaded[0].bundle,sites:[home,work]}}];
 const figure=collectInteriorOccupants(loaded,{x:0,z:0})[0];
 const location=(figure.locations??[figure]).find(l=>l.siteId===work.id)!;
 const transform={groupX:location.placement.gx,groupZ:location.placement.gz,surfaceY:location.surfaceY,
  rotationY:location.placement.rotationY,doorZSign:location.placement.doorZSign};
 const foot=(z:number)=>{const p=sitePartScenePosition({...floor,z,h:0},transform);return {xM:p.x,zM:p.z,yM:.1,radiusM:.15,heightM:1.8};};
 let body=foot(-1);f.predicted.mockReturnValue([]);
 const sample=createResidentDoorSampler(f.ground,loaded,{x:0,z:0},()=>body,
  {readBodies:()=>new Map([...f.others,[f.key,body]]),readOpenDoors:()=>new Set(),readStreetRequest:()=>f.request()});
 const homeLocation=(figure.locations??[figure]).find(l=>l.siteId===home.id)!;
 return {...f,sample,work,location,nearLeaf:()=>foot(.3),moveTo:(z:number)=>{body=foot(z);},moveToOldHome:()=>{
  const p=sitePartScenePosition({...floor,z:-1,h:0},{groupX:homeLocation.placement.gx,groupZ:homeLocation.placement.gz,
   surfaceY:homeLocation.surfaceY,rotationY:homeLocation.placement.rotationY,doorZSign:homeLocation.placement.doorZSign});
  body={...body,xM:p.x,zM:p.z};
 }};
}

describe('body-backed delayed exterior entry',()=>{
 afterEach(()=>vi.restoreAllMocks());
 it('allows the same resident to enter an admitted workplace after the street route completes',()=>{
  const f=completedWorkEntryFixture();
  expect([...f.sample(12)]).toEqual([['wf-plot-675-123/entry',[f.occ.name]]]);
  expect(f.request().cursor.nextWaypointIndex).toBe(2);
 });
 it('does not operate the former home leaf or reopen an entry for a person already indoors',()=>{
  const f=completedWorkEntryFixture();f.moveTo(.8);
  expect(f.sample(12).size).toBe(0);
  // The completed leg owns only its destination, even if the same resident
  // later stands beside the old home doorway at this clock.
  f.moveToOldHome();expect(f.sample(12).size).toBe(0);
 });
 it('requires an admitted interior floor and the current work hours for completed-leg entry',()=>{
  const missing=completedWorkEntryFixture(false);expect(missing.sample(12).size).toBe(0);
  vi.restoreAllMocks();
  const offDuty=completedWorkEntryFixture();expect(offDuty.sample(20).size).toBe(0);
 });
 it('keeps the complete destination swing clear of other people after the street leg completes',()=>{
  const f=completedWorkEntryFixture();f.others.set('player',f.nearLeaf());
  expect(f.sample(12).size).toBe(0);
  f.others.clear();expect([...f.sample(12)]).toEqual([['wf-plot-675-123/entry',[f.occ.name]]]);
 });
 it('lets the actual pending resident request their own door after the predicted commute ends',()=>{
  const f=delayedEntryFixture();f.predicted.mockReturnValue([]);
  expect([...f.sample(12)]).toEqual([[f.door,[f.occ.name]]]);
  expect(f.readStreetRequest).toHaveBeenCalledWith('675:b34:head',675,'b34:head');
 });
 it('does not open for a clock-predicted body when the actual person is far away or unmatched',()=>{
  const f=delayedEntryFixture();f.setActual({xM:10,zM:-1,yM:0,radiusM:.15,heightM:1.8});expect(f.sample(8).size).toBe(0);
  f.setActual({xM:0,zM:-1,yM:0,radiusM:.15,heightM:1.8});f.setLedger({xM:3,zM:-1,yM:0,radiusM:.15,heightM:1.8});expect(f.sample(8).size).toBe(0);
  f.setAvailable(false);expect(f.sample(8).size).toBe(0);
 });
 it('refuses absent, incompatible, not-departed or already-arrived routes and unrelated endpoints',()=>{
  const f=delayedEntryFixture(),base=f.request();
  for(const request of [null,{kind:'absent'},{kind:'refused',reason:'incompatible-original-leg'},
   {...base,departed:false},{...base,arrived:true},{...base,leg:{...base.leg,fromPlotId:90,toPlotId:91}},
   {...base,leg:{...base.leg,memberId:'b99:head'}},{...base,leg:{...base.leg,occupantId:85}}]){
   f.setRequest(request);expect(f.sample(8).size).toBe(0);
  }
 });
 it('checks the whole opening swing against the resident, player and companions',()=>{
  const f=delayedEntryFixture(),near={xM:0,zM:.3,yM:0,radiusM:.25,heightM:1.8};
  f.setActual(near);expect(f.sample(8).size).toBe(0);
  f.setActual({xM:0,zM:-1,yM:0,radiusM:.15,heightM:1.8});
  for(const key of ['player','companion:one']){f.others.set(key,near);expect(f.sample(8).size).toBe(0);f.others.delete(key);}
  expect(f.sample(8).get(f.door)).toEqual([f.occ.name]);
 });
 it('does not use a second exterior leaf merely because it is close',()=>{
  const f=delayedEntryFixture(),site=f.loaded[0].bundle.sites[0],entry=site.parts![0];
  site.parts!.push({...entry,x:.2,door:{...entry.door!,id:'other'}});
  const fresh=createResidentDoorSampler(f.ground,f.loaded,{x:0,z:0},()=>({xM:0,zM:-1,yM:0,radiusM:.15,heightM:1.8}),
   {readBodies:()=>new Map([[f.key,{xM:0,zM:-1,yM:0,radiusM:.15,heightM:1.8}]]),readOpenDoors:()=>new Set(),readStreetRequest:()=>f.request()});
  expect([...fresh(12).keys()]).toEqual([f.door]);
 });
 it('holds an observed-open entry while a real body crosses, then releases it without editing saved opens',()=>{
  const f=delayedEntryFixture(),saved=new Set([f.door,'player/other']);f.setOpen([f.door]);
  f.setRequest({...f.request(),arrived:true});f.setActual({xM:0,zM:0,yM:0,radiusM:.15,heightM:1.8});
  expect(f.sample(12).get(f.door)).toContain(f.occ.name);
  f.setActual({xM:5,zM:5,yM:0,radiusM:.15,heightM:1.8});expect(f.sample(12).size).toBe(0);
  expect([...mergeResidentDoorOpens(saved,f.sample(12))!]).toEqual([...saved]);
 });
 it('reuses the permitted goods trip for its own shop entry in both directions, without changing the trip',()=>{
  const f=delayedEntryFixture();f.ground.rosters[0].occupants[0].workPlotId=34;
  const visit={id:'actual-trip',holderMemberId:'b34:head',phase:'outbound',body:{radiusM:.15},route:[{xM:0,yM:0,zM:-2},{xM:0,yM:0,zM:5}]};
  const before=JSON.stringify(visit);f.setMarket(visit);f.setRequest({kind:'absent'});
  expect(f.sample(13).get(f.door)).toEqual([f.occ.name]);expect(f.marketLife.permitted).toHaveBeenCalledWith(visit);
  expect(JSON.stringify(visit)).toBe(before);
  f.setMarket({...visit,phase:'inbound'});expect(f.sample(17).get(f.door)).toEqual([f.occ.name]);
 });
 it('does not borrow an ordinary commute when an unpermitted or stationary market trip owns the body',()=>{
  const f=delayedEntryFixture();f.ground.rosters[0].occupants[0].workPlotId=34;
  const visit={holderMemberId:'b34:head',phase:'outbound',body:{radiusM:.15},route:[{xM:0,yM:0,zM:-2},{xM:0,yM:0,zM:5}]};
  f.setMarket(visit);f.setMarketPermitted(false);expect(f.sample(13).size).toBe(0);
  f.setMarketPermitted(true);
  for(const phase of ['loading','setting_up','trading','packing','unloading','complete']){f.setMarket({...visit,phase});expect(f.sample(13).size).toBe(0);}
 });
 it('keeps market work source-bound to the adult nonretired holder, workplace and admitted corridor',()=>{
  const f=delayedEntryFixture(),person=f.ground.rosters[0].occupants[0];person.workPlotId=34;
  const visit={holderMemberId:'b34:head',phase:'outbound',body:{radiusM:.15},route:[{xM:0,yM:0,zM:-2},{xM:0,yM:0,zM:5}]};f.setMarket(visit);
  person.ageBand='child';expect(f.sample(13).size).toBe(0);person.ageBand='adult';
  person.retired=true;expect(f.sample(13).size).toBe(0);person.retired=false;
  person.workPlotId=123;expect(f.sample(13).size).toBe(0);person.workPlotId=34;
  f.setMarket({...visit,holderMemberId:'b99:head'});expect(f.sample(13).size).toBe(0);f.setMarket(visit);
  f.setActual({xM:.9,zM:-.5,yM:0,radiusM:.15,heightM:1.8});expect(f.sample(13).size).toBe(0);
 });

 it('uses absolute accepted feet with a shifted scene origin and mirrored rotated frontage',()=>{
  const f=delayedEntryFixture(),site=f.loaded[0].bundle.sites[0],yaw=.6;
  Object.assign(site,{localX:100,localZ:200,rotationY:yaw,doorZSign:1});
  const body={xM:100+Math.sin(yaw),zM:200+Math.cos(yaw),yM:0,radiusM:.15,heightM:1.8};
  const sample=createResidentDoorSampler(f.ground,f.loaded,{x:400,z:500},()=>body,
   {readBodies:()=>new Map([[f.key,body]]),readOpenDoors:()=>new Set(),readStreetRequest:()=>f.request()});
  expect([...sample(12)]).toEqual([[f.door,[f.occ.name]]]);
 });
 it('holds an already observed-open entry when body coverage is temporarily unknown',()=>{
  const f=delayedEntryFixture();f.setRequest(null);f.setAvailable(false);
  expect(f.sample(12).size).toBe(0);
  f.setOpen([f.door]);expect(f.sample(12).get(f.door)).toContain('Someone');
 });

 it('lets source-assigned staff reach a workplace entry without inventing a workplace occupant packet',()=>{
  const f=delayedEntryFixture(),home=f.loaded[0].bundle.sites[0],person=f.ground.rosters[0].occupants[0];
  delete person.workPlotId;person.employment={plotId:123,role:'staff'};
  const work={...home,id:'wf-plot-675-123',localX:10,occupants:[]};
  const loaded=[{...f.loaded[0],bundle:{...f.loaded[0].bundle,sites:[home,work]}}];
  const body={xM:10,zM:-1,yM:0,radiusM:.15,heightM:1.8};f.predicted.mockReturnValue([]);
  const sample=createResidentDoorSampler(f.ground,loaded,{x:0,z:0},()=>body,
   {readBodies:()=>new Map([[f.key,body]]),readOpenDoors:()=>new Set(),readStreetRequest:()=>f.request()});
  expect([...sample(12)]).toEqual([['wf-plot-675-123/entry',[f.occ.name]]]);
  expect(work.occupants).toEqual([]);expect(person.employment).toEqual({plotId:123,role:'staff'});
 });

});
