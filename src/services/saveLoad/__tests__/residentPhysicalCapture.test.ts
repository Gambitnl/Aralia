import {installBrowserLocksFixture} from './browserLocksFixture';
import {ensurePlaySession,releasePlaySession,sessionSaveKey,currentPlaySession} from '../playSession';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types';
import {saveGame,emergencySaveSync,refreshSaveSlotIndex,AUTO_SAVE_SLOT_KEY} from '@/services/saveLoadService';
import {setIndexedDbAvailable} from '../saveLoadHelpers';
import {registerResidentPhysicalCapture,captureResidentPhysicalGameState,inspectResidentPhysicalSource,type ResidentSourceInspection} from '../residentPhysicalCapture';
import type {ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';

const release:Array<()=>void>=[];
function fixture(){
  const state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,worldforgeTerrainRevision:2,
    party:[createMockPlayerCharacter({id:'resident-save-hero'})],gold:21,gameTime:new Date('0351-01-01T08:00:00Z'),
    playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:45,yM:2,zM:46},
    townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:2,chronicle:{burgId:379,events:[],nextEventId:1},
      villagers:{1:{occupantId:1,householdMemberId:'b201:head',name:'Ned',race:'human',bornDay:-100,
        parentIds:[],childIds:[],homePlotId:201,wealth:12}}}},worldBusinesses:{}});
  const batch:ResidentPhysicalBatch={burgId:379,expectedRevision:0,observedAt:state.gameTime.toISOString(),
    source:{version:1,worldSeed:17,burgId:379,cellId:4529,tileX:4529,tileY:0,terrainRevision:2,layoutRevision:2,
      artifactSeedPath:'wf:17/cell:4529/local:source',originFeet:{x:100,y:200},extentMetersX:100,extentMetersZ:100,signature:'a'.repeat(64)},
    positions:[{occupantId:1,memberId:'b201:head',xM:1,yM:3,zM:2,yawRad:.5,observedAt:state.gameTime.toISOString(),
      blocked:true,streetRoute:{sourceKey:'route',nextWaypointIndex:1}}]};
  return {state,batch};
}
// The service now requires browser ownership; all existing source/feet assertions remain.
beforeEach(async()=>{releasePlaySession();localStorage.clear();sessionStorage.clear();installBrowserLocksFixture();setIndexedDbAvailable(false);refreshSaveSlotIndex();await ensurePlaySession();});
afterEach(()=>{releasePlaySession();for(const stop of release.splice(0))stop();vi.restoreAllMocks();});
const payload=(slot='capture')=>JSON.parse(localStorage.getItem('aralia_rpg_slot_'+slot)!);

describe('normal resident capture at the save boundary',()=>{
  it('keeps the previous rolling save if a historical-town state has no admitted party feet',async()=>{
    const {state}=fixture();
    const town=state.townSim[379];
    const stateMissingFeet={...state,playerGroundPos:null,
      townSim:{379:{...town,villagers:{1:{...town.villagers[1],householdMemberId:undefined}}}},
      worldBusinesses:{shop:{burgId:379,locationId:'cell_4529'} as typeof state.worldBusinesses[string]}};
    const options={isAutoSave:true,captureLiveResidents:true};
    expect((await saveGame(state,AUTO_SAVE_SLOT_KEY,undefined,options)).success).toBe(true);
    const key=sessionSaveKey('autosave');
    const before=localStorage.getItem(key);
    expect(before).not.toBeNull();
    expect((await saveGame(stateMissingFeet,AUTO_SAVE_SLOT_KEY,undefined,options)).success).toBe(false);
    expect(localStorage.getItem(key)).toBe(before);
    const {handleSaveGame}=await import('@/hooks/actions/handleSystemAndUi');
    const addMessage=vi.fn();
    const previousSlot=currentPlaySession()!.continueSlotId;
    await handleSaveGame({gameState:stateMissingFeet,dispatch:vi.fn(),addMessage});
    expect(addMessage).toHaveBeenCalledExactlyOnceWith(
      'The party position is waiting for the town ground. Your previous save was kept.', 'system');
    expect(currentPlaySession()!.continueSlotId).toBe(previousSlot);
    expect(localStorage.getItem(key)).toBe(before);
    expect((await saveGame({...stateMissingFeet,playerGroundPos:state.playerGroundPos},
      AUTO_SAVE_SLOT_KEY,undefined,options)).success).toBe(true);
  });

  it('publishes validated evidence only for opted-in normal saving, before storage yields',async()=>{
    const {state,batch}=fixture(),retain=vi.fn();
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>({kind:'ready',batches:[batch]}),retain}));
    captureResidentPhysicalGameState(state);
    emergencySaveSync(state);
    expect(retain).not.toHaveBeenCalled();
    const pending=saveGame(state,'capture',undefined,{captureLiveResidents:true});
    expect(retain).toHaveBeenCalledTimes(1);
    expect(retain.mock.calls[0][0]).toMatchObject({worldSeed:17,leaderId:state.party[0].id,batches:[batch]});
    batch.positions[0].xM=99;
    expect(retain.mock.calls[0][0].batches[0].positions[0].xM).toBe(1);
    expect((await pending).success).toBe(true);
  });
  it('does not publish a refused capture or overwrite the previous slot if publication fails',async()=>{
    const {state,batch}=fixture();await saveGame(state,'capture');
    const bytes=localStorage.getItem('aralia_rpg_slot_capture');
    const retain=vi.fn(()=>{throw Error('The committed journey could not retain its source.');});
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>({kind:'ready',batches:[batch]}),retain}));
    batch.expectedRevision=9;
    expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(false);
    expect(retain).not.toHaveBeenCalled();
    batch.expectedRevision=0;
    expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(false);
    expect(retain).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('aralia_rpg_slot_capture')).toBe(bytes);
  });
  it('retains first normal-save custody in the running journey after owner retirement and refuses conflicting observations',async()=>{
    // Disposable source fixture: this qualifies storage admission, not native
    // mounted geometry. The real worker pair is checked by worldGenCore tests.
    const {generateTownPlan}=await import('@/systems/worldforge/town/townEngine');
    const {toArtifactPlan}=await import('@/systems/worldforge/town/townPlanAdapter');
    const {styleFamilyForCultureType}=await import('@/systems/worldforge/town/architectureStyle');
    const {rootSeedPath}=await import('@/systems/worldforge/seedPath');
    const {captureObservedTownSource,townSourceSignature,readObservedTownSourceSync}=await import('@/systems/worldforge/town/observedTownSource');
    const {state,batch}=fixture();let current=state;
    const {townReducer}=await import('@/state/reducers/townReducer');
    const {appReducer}=await import('@/state/appState');
    const normalized=generateTownPlan([[0,0],[1000,0],[1000,1000],[0,1000]],rootSeedPath(17),{population:80});
    const family=styleFamilyForCultureType('Generic');
    const content={worldSeed:17,burgId:379,layoutRevision:2 as const,
      site:{burgId:379,envelope:{x:0,y:0,width:1000,height:1000},gates:[]},normalized,
      adapted:{...toArtifactPlan(normalized,379,family,'temperate'),family}};
    const capture=async()=>captureObservedTownSource(content,state.gameTime.toISOString(),{physicalSource:batch.source,
      normalizedSignature:await townSourceSignature(content.normalized),adaptedSignature:await townSourceSignature(content.adapted)});
    let observed=await capture();
    const stop=registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>current,
      retain:receipt=>{current=appReducer(current,{type:'RETAIN_SAVED_TOWN_CAPTURE',payload:receipt});},
      capture:()=>({kind:'ready',batches:[batch],townSources:[observed]})});release.push(stop);
    expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(true);
    const saved=payload().state,bytes=localStorage.getItem('aralia_rpg_slot_capture');
    expect(readObservedTownSourceSync(saved.townSim[379].observedTownSource,content).status).toBe('ready');
    expect(saved.playerGroundPos).toEqual(state.playerGroundPos);
    expect(saved.townSim[379].villagers).toEqual(state.townSim[379].villagers);
    expect(state.townSim[379].observedTownSource).toBeUndefined();
    // Saving from the map must not depend on manually loading the just-written file.
    expect(JSON.stringify(current.townSim[379].observedTownSource)===JSON.stringify(saved.townSim[379].observedTownSource)).toBe(true);
    expect(current.townSim[379].residentPhysicalState).toEqual(saved.townSim[379].residentPhysicalState);
    // Model a queued resident publication preceding the save's source action.
    // Source custody may join that same source, but cannot roll back its poses.
    const {admitSavedTownCapture}=await import('@/systems/worldforge/town/townSourceCustody');
    const receipt={worldSeed:17,leaderId:state.party[0].id,batches:[batch],townSources:[observed]};
    let newer=admitSavedTownCapture(state,{...receipt,townSources:undefined});
    newer=admitSavedTownCapture(newer,{...receipt,townSources:undefined,
      batches:[{...batch,expectedRevision:1,positions:[{...batch.positions[0],xM:7}]}]});
    const retained=townReducer(newer,{type:'RETAIN_SAVED_TOWN_CAPTURE',payload:receipt});
    expect(retained.townSim?.[379].residentPhysicalState).toEqual(newer.townSim[379].residentPhysicalState);
    expect(!!retained.townSim?.[379].observedTownSource).toBe(true);
    for(const changed of [{...newer,worldSeed:18},{...newer,party:[{...state.party[0],id:'another-hero'}]},
      {...newer,playerCell:{cellId:99,localeCoords:null}},
      {...newer,townSim:{379:{...newer.townSim[379],residentPhysicalState:{...newer.townSim[379].residentPhysicalState!,
        source:{...batch.source,signature:'b'.repeat(64)}}}}}])
      expect(townReducer(changed,{type:'RETAIN_SAVED_TOWN_CAPTURE',payload:receipt})).toEqual({});
    batch.expectedRevision=1;
    content.adapted.plan.plots[0].footprint[0][0]+=1;observed=await capture();
    expect((await saveGame(current,'capture',undefined,{captureLiveResidents:true})).success).toBe(false);
    expect(localStorage.getItem('aralia_rpg_slot_capture')).toBe(bytes);
    stop();
    expect((await saveGame(current,'capture',undefined,{captureLiveResidents:true})).success).toBe(true);
    expect(payload().state.townSim[379]).toEqual(saved.townSim[379]);
    expect(current.playerGroundPos).toEqual(state.playerGroundPos);
    expect(current.gameTime).toEqual(state.gameTime);
  });

  it('reads only the matched inspection callback and never captures or admits feet',()=>{
    const {state,batch}=fixture(),capture=vi.fn(()=>({kind:'ready' as const,batches:[batch]}));
    const current={...state,gameTime:new Date('0351-01-01T09:00:00Z')};
    const inspect=vi.fn((read:typeof state):ResidentSourceInspection=>({kind:'ready',observedAt:read.gameTime.toISOString(),towns:[]}));
    const before=JSON.stringify(current),storedBefore=JSON.stringify(Object.entries(localStorage));
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>current,capture,inspect}));
    expect(inspectResidentPhysicalSource(state)).toEqual({kind:'ready',observedAt:current.gameTime.toISOString(),towns:[]});
    expect(inspect).toHaveBeenCalledWith(current);expect(capture).not.toHaveBeenCalled();
    expect(JSON.stringify(current)).toBe(before);expect(JSON.stringify(Object.entries(localStorage))).toBe(storedBefore);
  });
  it('does not substitute a demo, another campaign, a retired owner or capture-only capability',()=>{
    const {state}=fixture();
    expect(inspectResidentPhysicalSource(state)).toMatchObject({kind:'unavailable'});
    const inspect=vi.fn(()=>({kind:'ready' as const,observedAt:state.gameTime.toISOString(),towns:[]}));
    const owner={worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>({kind:'ready' as const,batches:[]}),inspect};
    const stop=registerResidentPhysicalCapture(owner);
    expect(inspectResidentPhysicalSource({...state,worldSeed:18})).toMatchObject({kind:'unavailable'});
    expect(inspectResidentPhysicalSource({...state,phase:GamePhase.MAIN_MENU})).toMatchObject({kind:'unavailable'});
    expect(inspect).not.toHaveBeenCalled();stop();
    expect(inspectResidentPhysicalSource(state)).toMatchObject({kind:'unavailable'});
    release.push(registerResidentPhysicalCapture({...owner,inspect:undefined}));
    expect(inspectResidentPhysicalSource(state)).toMatchObject({kind:'unavailable'});
  });
  it('refuses duplicate sources and a changed committed cell before calling inspection',()=>{
    const {state}=fixture();let current=state;
    const inspect=vi.fn(()=>({kind:'ready' as const,observedAt:state.gameTime.toISOString(),towns:[]}));
    const owner={worldSeed:17,leaderId:state.party[0].id,readState:()=>current,
      capture:()=>({kind:'ready' as const,batches:[]}),inspect};
    release.push(registerResidentPhysicalCapture(owner));
    const second=registerResidentPhysicalCapture(owner);
    expect(inspectResidentPhysicalSource(state)).toMatchObject({kind:'unavailable'});second();
    current={...state,playerCell:{...state.playerCell!,cellId:99}};
    expect(inspectResidentPhysicalSource(state)).toMatchObject({kind:'unavailable'});
    expect(inspect).not.toHaveBeenCalled();
  });
  it('captures before storage awaits and copies feet/cursor before another frame changes them',async()=>{
    const {state,batch}=fixture();let current=state;
    const capture=vi.fn(()=>({kind:'ready' as const,batches:[batch]}));
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>current,capture}));
    const pending=saveGame(state,'capture',undefined,{captureLiveResidents:true});
    batch.positions[0].xM=99;batch.positions[0].streetRoute!.nextWaypointIndex=9;current={...state,gold:99};
    expect((await pending).success).toBe(true);expect(capture).toHaveBeenCalledTimes(1);
    expect(payload().state.gold).toBe(21);
    expect(payload().state.townSim[379].residentPhysicalState.positions['b201:head'])
      .toMatchObject({xM:1,yM:3,streetRoute:{nextWaypointIndex:1}});
    expect(state.townSim[379].residentPhysicalState).toBeUndefined();
  });
  it('uses the latest committed normal journey when the UI closure is older',async()=>{
    const {state,batch}=fixture(),current={...state,gold:22};
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>current,
      capture:()=>({kind:'ready',batches:[batch]})}));
    expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(true);
    expect(payload().state.gold).toBe(22);expect(payload().state.playerGroundPos).toEqual(state.playerGroundPos);
  });
  it('keeps explicit defeat/history snapshots independent of a live owner',async()=>{
    const {state,batch}=fixture(),capture=vi.fn(()=>({kind:'ready' as const,batches:[batch]}));
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>({...state,gold:99}),capture}));
    const defeat={...state,phase:GamePhase.GAME_OVER};
    expect((await saveGame(defeat,'capture')).success).toBe(true);
    expect(capture).not.toHaveBeenCalled();expect(payload().state.gold).toBe(21);
    expect(payload().state.phase).toBe(GamePhase.GAME_OVER);
  });
  it('refuses invalid or blocked capture without overwriting the previous normal slot',async()=>{
    const {state,batch}=fixture();await saveGame(state,'capture');const previous=localStorage.getItem('aralia_rpg_slot_capture');
    let blocked=false;
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>blocked?{kind:'blocked',message:'Residents are still loading. Your previous save was kept.'}
        :{kind:'ready',batches:[{...batch,expectedRevision:9}]}}));
    expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(false);
    blocked=true;expect((await saveGame(state,'capture',undefined,{captureLiveResidents:true})).success).toBe(false);
    expect(localStorage.getItem('aralia_rpg_slot_capture')).toBe(previous);
  });
  it('captures the same live feet in the synchronous unload backup and keeps it on refusal',()=>{
    const {state,batch}=fixture();let blocked=false;
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>blocked?{kind:'blocked',message:'Residents are still loading.'}:{kind:'ready',batches:[batch]}}));
    emergencySaveSync(state);const previous=localStorage.getItem(sessionSaveKey('emergency'));
    expect(JSON.parse(previous!).state.townSim[379].residentPhysicalState.positions['b201:head'].yM).toBe(3);
    blocked=true;emergencySaveSync(state);expect(localStorage.getItem(sessionSaveKey('emergency'))).toBe(previous);
  });
  it('rejects duplicate or changed-phase owners and never captures a different campaign',()=>{
    const {state,batch}=fixture();let current=state;
    const owner={worldSeed:17,leaderId:state.party[0].id,readState:()=>current,
      capture:()=>({kind:'ready' as const,batches:[batch]})};
    const stop=registerResidentPhysicalCapture(owner);release.push(stop);
    expect(captureResidentPhysicalGameState({...state,worldSeed:18})).toEqual({...state,worldSeed:18});
    const stopSecond=registerResidentPhysicalCapture(owner);
    expect(()=>captureResidentPhysicalGameState(state)).toThrow(/conflicting/);stopSecond();
    expect(captureResidentPhysicalGameState(state).townSim[379].residentPhysicalState).toBeDefined();
    current={...state,phase:GamePhase.MAIN_MENU};
    expect(()=>captureResidentPhysicalGameState(state)).toThrow(/changed/);
  });
  it('accepts a valid unchanged snapshot without treating it as a refused admission',()=>{
    const {state,batch}=fixture();let current=state;
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>current,
      capture:()=>({kind:'ready',batches:[batch]})}));
    current=captureResidentPhysicalGameState(state);batch.expectedRevision=1;
    expect(captureResidentPhysicalGameState(current)).toBe(current);
  });
  it('the ordinary Save Game action requests live capture rather than a stale state-only save',async()=>{
    const {state,batch}=fixture(),capture=vi.fn(()=>({kind:'ready' as const,batches:[batch]}));
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,capture}));
    const {handleSaveGame}=await import('@/hooks/actions/handleSystemAndUi');
    const addMessage=vi.fn();
    await handleSaveGame({gameState:state,dispatch:vi.fn(),addMessage});
    expect(addMessage).toHaveBeenCalledExactlyOnceWith('Game Saved!', 'system');
    expect(capture).toHaveBeenCalledTimes(1);
    const saved=JSON.parse(localStorage.getItem(currentPlaySession()!.continueSlotId!)!);
    expect(saved.state.townSim[379].residentPhysicalState.positions['b201:head'].xM).toBe(1);
  });
  it('keeps unrelated capture details out of the manual Adventure Log',async()=>{
    const {state}=fixture();
    release.push(registerResidentPhysicalCapture({worldSeed:17,leaderId:state.party[0].id,readState:()=>state,
      capture:()=>({kind:'blocked',message:'Technical capture details must stay out of the Adventure Log.'})}));
    const {handleSaveGame}=await import('@/hooks/actions/handleSystemAndUi');
    const addMessage=vi.fn();
    await handleSaveGame({gameState:state,dispatch:vi.fn(),addMessage});
    expect(addMessage).toHaveBeenCalledExactlyOnceWith('Failed to save game. Check console or try again later.', 'system');
  });
});
