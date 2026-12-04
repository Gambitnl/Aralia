/** The review's asynchronous producer must not commit a cancelled task or use
 * the state/body captured before worker preparation. Geometry is covered by
 * admission tests; these checks cover the UI-to-action lifecycle only. */
import {act,cleanup,renderHook} from '@testing-library/react';
import React,{useContext,useReducer} from 'react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {GameProvider,GameStoreContext} from '@/state/GameContext';
import type {AppAction} from '@/state/actionTypes';
import {useBuildingEntranceReview} from '../useBuildingEntranceReview';
import type {GameState} from '@/types/state';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {WorldGenRequest} from '../worldGenCore';
import type {FurnishingPick} from '../groundFurnishingInteraction';

const f=vi.hoisted(()=>({prepare:vi.fn(),admit:vi.fn(),measure:vi.fn()}));
vi.mock('../buildingEntranceAdmission',()=>({prepareBuildingEntrance:f.prepare,admitBuildingEntrance:f.admit}));
vi.mock('../measureEntranceResidents',()=>({EntranceResidentMeasurements:class{measure=f.measure;}}));
vi.mock('@/systems/worldforge/interior/buildingSource',()=>({readObservedBuildingSource:()=>({plan:{floors:[{level:0}]}})}));
vi.mock('@/systems/worldforge/interior/buildingEntrance',()=>({proposeBuildingEntrance:()=>({ok:true,proposal:{}})}));
beforeEach(()=>{
  vi.clearAllMocks();
  f.prepare.mockResolvedValue({kind:'ready',widthFt:4.5,burgId:379,plotId:57});
  f.measure.mockResolvedValue(new Map());
  f.admit.mockReturnValue({kind:'admitted',patch:{townSim:{379:{buildingSources:{57:{entranceRevision:{planSignature:'candidate'}}}}}}});
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callback(performance.now());return 1;});
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

function setup(){
  let state={worldSeed:42,gameTime:new Date(),townSim:{379:{buildingSources:{57:{}},buildingEvents:{}}}} as unknown as GameState;
  const ground={buildings:[{id:'wf-plot-379-57',name:'Old Salve',heightM:3}]} as GroundWorld;
  const body={xM:1,yM:2,zM:3,heightM:1.9,footprint:{minXM:-.5,maxXM:.5,minZM:-.6,maxZM:.6,yawRad:0}};
  const pick={siteId:'wf-plot-379-57',part:{door:{level:0,index:0}},readDoorBodies:()=>new Map([['player',body]])} as unknown as FurnishingPick;
  const source={worldSeed:42,burgId:379,layoutRevision:1,signature:'original',cellId:1};
  const capture=vi.fn(()=>({kind:'ready' as const,batches:[]}));
  const owner={readObservation:()=>({}),inspect:()=>({kind:'ready',towns:[{source}]}),capture};
  const dispatch=vi.fn(()=>{state={...state,townSim:{379:{...state.townSim[379],buildingSources:{57:{entranceRevision:{planSignature:'candidate'}}}}}} as unknown as GameState;});
  const props={enabled:true,readState:()=>state,dispatch,
    readGeneration:()=>({ground,request:{} as WorldGenRequest}),readOwner:()=>owner as unknown as ReturnType<Parameters<typeof useBuildingEntranceReview>[0]['readOwner']>,
    readFootfall:()=>({ground,at:performance.now(),pose:{xM:body.xM,yM:body.yM,zM:body.zM}}),stillForMs:()=>2000,pendingRoute:()=>false};
  const hook=renderHook(()=>useBuildingEntranceReview(props));
  return {hook,props,pick,body,capture,dispatch,readState:()=>state,setState:(next:GameState)=>{state=next;}};
}

describe('reached entrance review lifecycle',()=>{
  it('does not start a disabled review',async()=>{
    const t=setup();t.props.enabled=false;
    t.hook.rerender();await act(()=>t.hook.result.current.begin(t.pick));
    expect(f.prepare).not.toHaveBeenCalled();expect(t.dispatch).not.toHaveBeenCalled();
  });
  it('ignores a production result after the user cancels',async()=>{
    let finish!:(value:unknown)=>void;
    f.prepare.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    const t=setup();let pending!:Promise<void>;
    await act(async()=>{pending=t.hook.result.current.begin(t.pick);await vi.waitFor(()=>expect(f.prepare).toHaveBeenCalled());});
    act(()=>t.hook.result.current.cancel());
    await act(async()=>{finish({kind:'ready',widthFt:4.5,burgId:379,plotId:57});await pending;});
    expect(f.measure).not.toHaveBeenCalled();expect(t.hook.result.current.display).toBeNull();expect(t.dispatch).not.toHaveBeenCalled();
  });
  it('uses the current store and current measured body at apply, after preparation',async()=>{
    const t=setup();await act(()=>t.hook.result.current.begin(t.pick));
    const latest={...t.readState(),gameTime:new Date('0351-01-01T10:00:00Z')};t.setState(latest);t.body.xM=10;
    await act(()=>t.hook.result.current.apply());
    expect(f.admit).toHaveBeenCalledWith(latest,expect.anything(),expect.objectContaining({bodies:[expect.objectContaining({xM:10})]}));
    expect(t.dispatch).toHaveBeenCalledWith(expect.objectContaining({type:'ADMIT_BUILDING_ENTRANCE'}));
    expect(t.hook.result.current.display?.stage).toBe('applied');
  });
  it('shows a current gate refusal without dispatching a partial action',async()=>{
    f.admit.mockReturnValue({kind:'refused',reason:'A resident occupies the leaf sweep.'});
    const t=setup();await act(()=>t.hook.result.current.begin(t.pick));await act(()=>t.hook.result.current.apply());
    expect(t.dispatch).not.toHaveBeenCalled();expect(t.hook.result.current.display).toMatchObject({stage:'ready',message:'A resident occupies the leaf sweep.'});
  });
  it('does not commit if cancellation occurs during new body measurement',async()=>{
    const t=setup();await act(()=>t.hook.result.current.begin(t.pick));
    let finish!:(value:unknown)=>void;f.measure.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    let pending!:Promise<void>;
    await act(async()=>{pending=t.hook.result.current.apply();await vi.waitFor(()=>expect(f.measure).toHaveBeenCalledTimes(2));});
    act(()=>t.hook.result.current.cancel());await act(async()=>{finish(new Map());await pending;});
    expect(f.admit).not.toHaveBeenCalled();expect(t.dispatch).not.toHaveBeenCalled();expect(t.hook.result.current.display).toBeNull();
  });
  it.each(['accepted','denied','different'] as const)('confirms only the reviewed committed GameProvider revision (%s)',async(commit)=>{
    const t=setup();let readCommitted=t.readState;
    const reduce=(state:GameState,action:AppAction)=>{
      if(action.type!=='ADMIT_BUILDING_ENTRANCE'||commit==='denied')return state;
      return {...state,townSim:{379:{...state.townSim[379],buildingSources:{57:{entranceRevision:{planSignature:commit==='accepted'?'candidate':'other'}}}}}} as unknown as GameState;
    };
    const Host=({children}:{children:React.ReactNode})=>{
      const [state,dispatch]=useReducer(reduce,t.readState());
      return <GameProvider state={state} dispatch={dispatch}>{children}</GameProvider>;
    };
    // The real provider publishes in a layout effect. A synchronous fake store
    // misses the native bug: queued dispatch can succeed after an old-state read
    // has already told the player it failed.
    const actual=renderHook(()=>{
      const store=useContext(GameStoreContext)!;readCommitted=store.getState;
      return useBuildingEntranceReview({...t.props,readState:store.getState,dispatch:store.dispatch});
    },{wrapper:Host});
    await act(()=>actual.result.current.begin(t.pick));await act(()=>actual.result.current.apply());
    expect(!!readCommitted().townSim[379].buildingSources?.[57]?.entranceRevision).toBe(commit!=='denied');
    expect(actual.result.current.display?.stage).toBe(commit==='accepted'?'applied':'ready');
  });
});
