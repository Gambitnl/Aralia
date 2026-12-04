/** Physical receipts belong to the same saved town as their people. These
 * checks exercise reducer admission and a JSON reload, not a rendered walk. */
import {describe,expect,it} from 'vitest';
import {createMockGameState} from '@/utils/core';
import {townReducer} from '../townReducer';
import type {ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {readResidentPhysicalState,transitionResidentPhysicalSource,residentObservationSource,admitResidentPhysicalState} from '@/systems/worldforge/townsim/residentPhysicalState';
import {residentStreetProgress} from '@/components/World3D/residentStreetProgress';

function fixture(){
  const state=createMockGameState({worldSeed:17,worldforgeTerrainRevision:2,
    gameTime:new Date('0351-01-01T08:00:00Z'),
    playerCell:{cellId:4529,localeCoords:null},
    playerGroundPos:{tileX:4529,tileY:0,xM:45,yM:2,zM:46},
    townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:3,
      chronicle:{burgId:379,events:[],nextEventId:1},buildingDoors:{201:{front:false}},
      villagers:{1:{occupantId:1,householdMemberId:'b201:head',name:'Ned',race:'human',bornDay:-100,
        parentIds:[],childIds:[2],homePlotId:201,wealth:12},
      2:{occupantId:2,householdMemberId:'b201:child0',name:'Ned',race:'human',bornDay:-10,
        parentIds:[1],childIds:[],homePlotId:201,wealth:0}}}},worldBusinesses:{}});
  const batch:ResidentPhysicalBatch={burgId:379,expectedRevision:0,observedAt:state.gameTime.toISOString(),
    source:{version:1,worldSeed:17,burgId:379,cellId:4529,tileX:4529,tileY:0,
      terrainRevision:2,layoutRevision:2,artifactSeedPath:'wf:17/cell:4529/local:source',
      originFeet:{x:100,y:200},extentMetersX:100,extentMetersZ:100,signature:'a'.repeat(64)},
    positions:[{occupantId:1,memberId:'b201:head',xM:20,yM:3,zM:1,yawRad:.7,observedAt:state.gameTime.toISOString(),
      blocked:true,turnBlocked:false}]};
  return {state,batch};
}
const record=(state:ReturnType<typeof fixture>['state'],batch:ResidentPhysicalBatch)=>
  townReducer(state,{type:'RECORD_RESIDENT_PHYSICAL_STATE',payload:batch});

describe('TownSim resident physical receipt admission',()=>{
  it('saves refused deck-height feet without changing people, property or player state',()=>{
    const {state,batch}=fixture();
    state.townSim[380]={...state.townSim[379],burgId:380,villagers:{}};
    const before=structuredClone(state),patch=record(state,batch);
    expect(Object.keys(patch)).toEqual(['townSim']);expect(state).toEqual(before);
    expect(patch.townSim![380]).toBe(state.townSim[380]);
    const {residentPhysicalState,...unchanged}=patch.townSim![379];
    expect(unchanged).toEqual(state.townSim[379]);
    expect(residentPhysicalState!.positions['b201:head']).toEqual(batch.positions[0]);
    expect(residentPhysicalState!.revision).toBe(1);
    batch.positions[0].yM=99;batch.source.originFeet.x=999;
    expect(residentPhysicalState!.positions['b201:head'].yM).toBe(3);
    expect(residentPhysicalState!.source.originFeet.x).toBe(100);
  });

  it('round-trips full town state and preserves sparse old saves without initialization',()=>{
    const {state,batch}=fixture();
    expect(JSON.parse(JSON.stringify(state)).townSim[379]).not.toHaveProperty('residentPhysicalState');
    const patch=record(state,batch),loaded=JSON.parse(JSON.stringify({...state,...patch}));
    expect(loaded.townSim[379].residentPhysicalState).toEqual(patch.townSim![379].residentPhysicalState);
    expect(loaded.party).toEqual(state.party);expect(loaded.inventory).toEqual(state.inventory);
    expect(loaded.playerGroundPos).toEqual(state.playerGroundPos);
    expect(loaded.worldBusinesses).toEqual(state.worldBusinesses);
  });

  it('merges canonical people despite duplicate names and rejects a stale revision',()=>{
    const {state,batch}=fixture(),first=record(state,batch),current={...state,...first};
    const next={...batch,expectedRevision:1,positions:[{...batch.positions[0],occupantId:2,memberId:'b201:child0',xM:25}]};
    const patch=record(current,next);
    expect(Object.keys(patch.townSim![379].residentPhysicalState!.positions)).toEqual(['b201:head','b201:child0']);
    expect(record({...current,...patch},next)).toEqual({});
    expect(record(current,{...batch,expectedRevision:1})).toEqual({});
  });

  it('refuses foreign, duplicate and dead person joins atomically',()=>{
    const {state,batch}=fixture();
    for(const positions of [
      [{...batch.positions[0],memberId:'b999:head'}],
      [{...batch.positions[0],occupantId:2}],
      [batch.positions[0],batch.positions[0]],
    ])expect(record(state,{...batch,positions})).toEqual({});
    const dead=structuredClone(state);dead.townSim[379].villagers[1].diedDay=1;
    expect(record(dead,batch)).toEqual({});
  });

  it('refuses different world/cell/tile/terrain/layout and unresolved source metadata',()=>{
    const {state,batch}=fixture();
    for(const source of [
      {...batch.source,worldSeed:18},{...batch.source,cellId:1},{...batch.source,tileX:1},
      {...batch.source,terrainRevision:3 as const},{...batch.source,layoutRevision:1 as const},
      {...batch.source,artifactSeedPath:''},{...batch.source,signature:'unknown'},
      {...batch.source,originFeet:{x:NaN,y:200}},
    ])expect(record(state,{...batch,source})).toEqual({});
    expect(record({...state,worldforgeTerrainRevision:undefined},batch)).toEqual({});
    const unknown=structuredClone(state);delete unknown.townSim[379].layoutRevision;
    expect(record(unknown,batch)).toEqual({});
  });

  it('holds the original receipt when a new ground signature, origin or extent appears',()=>{
    const {state,batch}=fixture(),current={...state,...record(state,batch)},before=structuredClone(current);
    for(const source of [
      {...batch.source,signature:'b'.repeat(64)},
      {...batch.source,originFeet:{x:101,y:200}},
      {...batch.source,extentMetersX:101},
    ])expect(record(current,{...batch,expectedRevision:1,source})).toEqual({});
    expect(current).toEqual(before);
  });

  it('refuses malformed, out-of-window, future and older observations',()=>{
    const {state,batch}=fixture();
    for(const position of [
      {...batch.positions[0],yM:NaN},{...batch.positions[0],yawRad:Infinity},
      {...batch.positions[0],xM:101},{...batch.positions[0],zM:-1},
      {...batch.positions[0],blocked:'yes' as unknown as boolean},
    ])expect(record(state,{...batch,positions:[position]})).toEqual({});
    expect(record(state,{...batch,observedAt:'0351-01-01T09:00:00Z'})).toEqual({});
    const current={...state,...record(state,batch)};
    expect(record(current,{...batch,expectedRevision:1,observedAt:'0351-01-01T07:00:00Z',
      positions:[{...batch.positions[0],xM:21}]})).toEqual({});
  });

  it('cannot accept unpublished market feet or replace goods and trip authority',()=>{
    const {state,batch}=fixture();
    // Only the existing acknowledgement fields enter this admission. Market
    // travel/economy fixtures separately prove the complete trip controller.
    const marketState={...state,worldBusinesses:{shop:{id:'shop',burgId:379,ownerId:'keeper',
      stock:[{itemId:'torch',quantity:4}],marketVisit:{id:'visit',worldSeed:17,ownerId:'keeper',
        holderMemberId:'b201:head',phase:'outbound',position:{xM:20,yM:3,zM:1},facingY:.7}}}} as unknown as typeof state;
    const before=structuredClone(marketState);
    expect(record(marketState,{...batch,positions:[{...batch.positions[0],xM:21}]})).toEqual({});
    expect(record(marketState,{...batch,positions:[{...batch.positions[0],yawRad:.8}]})).toEqual({});
    expect(record(marketState,batch).townSim![379].residentPhysicalState!.positions['b201:head'].xM).toBe(20);
    expect(record(marketState,{...batch,positions:[{...batch.positions[0],streetRoute:{sourceKey:'ordinary',nextWaypointIndex:1}}]})).toEqual({});
    const malformed=structuredClone(marketState);
    delete (malformed.worldBusinesses.shop.marketVisit as unknown as {position?:unknown}).position;
    expect(record(malformed,batch)).toEqual({});
    expect(marketState).toEqual(before);
  });

  it('returns exact owned copies after reload and reports a source mismatch instead of an absent pose',()=>{
    const {state,batch}=fixture(),town=JSON.parse(JSON.stringify(record(state,batch).townSim![379]));
    const ready=readResidentPhysicalState(town,batch.source);
    expect(ready.status).toBe('ready');
    if(ready.status!=='ready')throw Error('Expected the actual saved receipt');
    expect(ready.positions).toEqual(batch.positions);ready.positions[0].yM=99;
    expect(town.residentPhysicalState.positions['b201:head'].yM).toBe(3);
    expect(readResidentPhysicalState(town,{...batch.source,signature:'b'.repeat(64)}).status).toBe('incompatible');
    expect(readResidentPhysicalState(state.townSim[379],batch.source).status).toBe('absent');
  });

  it('refuses malformed saved positions and timestamps without crashing or calling them absent',()=>{
    const {state,batch}=fixture(),town=record(state,batch).townSim![379];
    for(const change of [
      {positions:{'b201:head':null}},
      {positions:{'b201:head':{...batch.positions[0],xM:NaN}}},
      {observedAt:'not a date'},
    ]){
      const corrupt={...town,residentPhysicalState:{...town.residentPhysicalState,...change}} as typeof town;
      expect(()=>readResidentPhysicalState(corrupt,batch.source)).not.toThrow();
      expect(readResidentPhysicalState(corrupt,batch.source).status).toBe('incompatible');
      expect(record({...state,townSim:{379:corrupt}},{...batch,expectedRevision:1})).toEqual({});
    }
    expect(readResidentPhysicalState({...town,burgId:380},batch.source).status).toBe('incompatible');
  });

  it('retains deceased history without restoring that person as a living body',()=>{
    const {state,batch}=fixture(),town=record(state,batch).townSim![379];
    const dead=structuredClone(town);dead.villagers[1].diedDay=1;
    expect(readResidentPhysicalState(dead,batch.source)).toEqual({status:'ready',revision:1,positions:[]});
    expect(dead.residentPhysicalState).toEqual(town.residentPhysicalState);
  });

  it('dates each person independently and rejects an older pose inside a fresh batch',()=>{
    const {state,batch}=fixture(),first=record(state,batch);
    const later={...state,...first,gameTime:new Date('0351-01-01T08:01:00Z')};
    const next={...batch,expectedRevision:1,observedAt:later.gameTime.toISOString(),
      positions:[{...batch.positions[0],occupantId:2,memberId:'b201:child0',observedAt:later.gameTime.toISOString()}]};
    const second=record(later,next),poses=second.townSim![379].residentPhysicalState!.positions;
    expect(poses['b201:head'].observedAt).toBe(batch.observedAt);
    expect(poses['b201:child0'].observedAt).toBe(next.observedAt);
    const current={...later,...second};
    expect(record(current,{...next,expectedRevision:2,positions:[{...next.positions[0],xM:21,
      observedAt:batch.observedAt}]})).toEqual({});
    expect(record(current,{...next,expectedRevision:2,positions:[{...next.positions[0],
      observedAt:'0351-01-01T09:00:00Z'}]})).toEqual({});
  });

  it('retains the existing street cursor through reload so the next bend cannot disappear',()=>{
    const {state,batch}=fixture();
    batch.positions[0]={...batch.positions[0],xM:0,zM:0,
      streetRoute:{sourceKey:'home-to-shop:379:b201:head:day1',nextWaypointIndex:1}};
    const patch=record(state,batch),loaded=JSON.parse(JSON.stringify(patch.townSim![379]));
    const restored=readResidentPhysicalState(loaded,batch.source);
    if(restored.status!=='ready')throw Error('Expected the retained physical route');
    const person=restored.positions[0],route=[{xM:0,zM:0},{xM:10,zM:0},{xM:10,zM:10}];
    expect(residentStreetProgress(person.streetRoute!.sourceKey,route,person,person.streetRoute))
      .toMatchObject({kind:'target',target:route[1],arrived:false});
    person.streetRoute!.nextWaypointIndex=2;
    expect(loaded.residentPhysicalState.positions['b201:head'].streetRoute.nextWaypointIndex).toBe(1);
    for(const streetRoute of [{sourceKey:'',nextWaypointIndex:1},{sourceKey:'route',nextWaypointIndex:-1}])
      expect(record(state,{...batch,positions:[{...batch.positions[0],streetRoute}]})).toEqual({});
  });

  it('passes through the real root reducer and ordinary save/checksum/load path',async()=>{
    const {state,batch}=fixture();
    const {appReducer}=await import('@/state/appState');
    const {saveGame,loadGame,refreshSaveSlotIndex}=await import('@/services/saveLoadService');
    const {setIndexedDbAvailable}=await import('@/services/saveLoad/saveLoadHelpers');
    // This is jsdom's disposable fallback storage, never the user's IndexedDB.
    localStorage.clear();sessionStorage.clear();setIndexedDbAvailable(false);refreshSaveSlotIndex();
    const accepted=appReducer(state,{type:'RECORD_RESIDENT_PHYSICAL_STATE',payload:batch});
    expect(accepted.townSim[379].residentPhysicalState!.positions['b201:head'].yM).toBe(3);
    const {townSim:beforeTown,...before}=state,{townSim:afterTown,...after}=accepted;
    expect(after).toEqual(before);expect(afterTown[379].villagers).toEqual(beforeTown[379].villagers);
    const saved=await saveGame(accepted,'resident-physical-roundtrip');
    expect(saved.success).toBe(true);
    const loaded=await loadGame('resident-physical-roundtrip');
    expect(loaded.success).toBe(true);
    expect(loaded.data!.townSim[379]).toEqual(accepted.townSim[379]);
    expect(loaded.data!.playerGroundPos).toEqual(state.playerGroundPos);
    expect(readResidentPhysicalState(loaded.data!.townSim[379],batch.source).status).toBe('ready');
    // Continuing the real daily town owner retains physical history as well.
    const {advanceTown}=await import('@/systems/worldforge/townsim/townSimRegistry');
    expect(advanceTown(loaded.data!.townSim[379],17,2).residentPhysicalState)
      .toEqual(accepted.townSim[379].residentPhysicalState);
  });
});

describe('explicit resident source provenance',()=>{
  function transitioned(){
    const f=fixture();
    f.batch.positions[0].streetRoute={sourceKey:JSON.stringify([1,f.batch.source.signature,379,'b201:head',
      f.batch.observedAt,201,301,[{xM:20,zM:1},{xM:30,zM:1}]]),nextWaypointIndex:1};
    const state={...f.state,...record(f.state,f.batch)},original=structuredClone(state.townSim[379].residentPhysicalState!);
    state.gameTime=new Date('0351-01-01T08:01:00Z');
    const target={...f.batch.source,signature:'b'.repeat(64)};
    const changed=transitionResidentPhysicalSource(state.townSim[379],target,
      {kind:'building-entrance',burgId:379,plotId:201,sourcePlanSignature:'blueprint-v1:old',planSignature:'blueprint-v1:new'},state.gameTime.toISOString());
    state.townSim={...state.townSim,379:{...state.townSim[379],residentPhysicalState:changed}};
    return {state,original,changed,target};
  }

  it('archives the original raw snapshot and preserves pose/date/cursor/refusal through JSON reload',()=>{
    const f=transitioned(),p=f.changed.positions['b201:head'];
    expect(JSON.stringify(f.changed.sourceTransitions![0].previous)).toBe(JSON.stringify(f.original));
    const {observedSourceSignature,...facts}=p;
    expect(facts).toEqual(f.original.positions['b201:head']);
    expect(observedSourceSignature).toBe(f.original.source.signature);
    expect(residentObservationSource(p,f.target)).toBe(f.original.source.signature);
    expect(readResidentPhysicalState(JSON.parse(JSON.stringify(f.state.townSim[379])),f.target)).toMatchObject({status:'ready',revision:2});
    expect(f.changed.sourceTransitions![0].previous).not.toBe(f.original);
  });

  it.each(['feet','date','cursor','refusal','source'] as const)('refuses altered old %s instead of laundering it through a new frame',kind=>{
    const f=transitioned(),position=structuredClone(f.changed.positions['b201:head']);
    if(kind==='feet')position.xM+=.1;
    if(kind==='date')position.observedAt='0351-01-01T08:00:01.000Z';
    if(kind==='cursor')position.streetRoute!.nextWaypointIndex=0;
    if(kind==='refusal')position.blocked=false;
    if(kind==='source')delete position.observedSourceSignature;
    expect(admitResidentPhysicalState(f.state,{burgId:379,source:f.target,expectedRevision:2,
      observedAt:f.state.gameTime.toISOString(),positions:[position]})).toEqual({kind:'refused'});
  });

  it('retains an unseen old receipt but accepts a genuinely current observation without erasing history',()=>{
    const f=transitioned(),before=structuredClone(f.state),old=structuredClone(f.changed.positions['b201:head']);
    const batch={burgId:379,source:f.target,expectedRevision:2,observedAt:f.state.gameTime.toISOString(),positions:[old]};
    expect(admitResidentPhysicalState(f.state,batch)).toEqual({kind:'unchanged'});
    const {observedSourceSignature,...current}=old;
    current.observedAt=f.state.gameTime.toISOString();current.xM+=.1;
    const update=admitResidentPhysicalState(f.state,{...batch,positions:[current]});
    expect(update.kind).toBe('accepted');if(update.kind!=='accepted')throw Error('Missing current observation');
    const state={...f.state,...update.patch},saved=state.townSim[379].residentPhysicalState!;
    expect(saved.sourceTransitions).toEqual(f.changed.sourceTransitions);
    expect(saved.positions['b201:head']).toEqual(current);
    expect(admitResidentPhysicalState(state,{...batch,expectedRevision:3})).toEqual({kind:'refused'});
    expect(f.state).toEqual(before);
  });

  it('keeps a linear immutable history across a second doorway change',()=>{
    const f=transitioned(),third={...f.target,signature:'c'.repeat(64)};
    const again=transitionResidentPhysicalSource(f.state.townSim[379],third,
      {kind:'building-entrance',burgId:379,plotId:202,sourcePlanSignature:'blueprint-v1:secondold',planSignature:'blueprint-v1:secondnew'},
      '0351-01-01T08:02:00.000Z');
    expect(again.sourceTransitions).toHaveLength(2);
    expect(again.sourceTransitions![0]).toEqual(f.changed.sourceTransitions![0]);
    expect('sourceTransitions'in again.sourceTransitions![1].previous).toBe(false);
    expect(again.positions['b201:head']).toEqual(f.changed.positions['b201:head']);
    expect(readResidentPhysicalState({...f.state.townSim[379],residentPhysicalState:again},third).status).toBe('ready');
    expect(()=>transitionResidentPhysicalSource(f.state.townSim[379],{...third,originFeet:{x:101,y:200}},
      again.sourceTransitions![1].cause,'0351-01-01T08:02:00.000Z')).toThrow('recorded frame');
  });

  it('refuses missing or corrupted provenance rather than treating it as no saved positions',()=>{
    for(const kind of ['missing','frame','chain','body'] as const){
      const f=transitioned(),bad=structuredClone(f.changed);
      if(kind==='missing')delete bad.sourceTransitions;
      if(kind==='frame')bad.sourceTransitions![0].nextSource.originFeet.x++;
      if(kind==='chain')bad.sourceTransitions![0].nextSource.signature='c'.repeat(64);
      if(kind==='body')bad.positions['b201:head'].yM++;
      expect(readResidentPhysicalState({...f.state.townSim[379],residentPhysicalState:bad},f.target).status,kind).toBe('incompatible');
    }
  });
});
