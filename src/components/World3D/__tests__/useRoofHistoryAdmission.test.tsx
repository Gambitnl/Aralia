/** The real transaction/body tests are separate. These controlled asynchronous
 * boundaries prove cancellation, UI ownership and fresh capture ordering.
 */
import {act,renderHook} from '@testing-library/react';
import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {createResidentWorldOwner} from '../residentWorldOwner';
import type {PreparedRoofHistory} from '../roofHistoryAdmission';
import type {AppAction} from '@/state/actionTypes';
import {useRoofHistoryAdmission} from '../useRoofHistoryAdmission';

const pending=vi.hoisted(()=>({prepare:vi.fn(),admit:vi.fn(),measure:vi.fn()}));
vi.mock('../roofHistoryAdmission',()=>({prepareRoofHistory:pending.prepare,admitRoofHistory:pending.admit}));
vi.mock('../measureEntranceResidents',()=>({EntranceResidentMeasurements:class {measure=pending.measure;}}));
vi.mock('@/utils/debugLog',()=>({appendDebugLog:vi.fn()}));
beforeEach(()=>{vi.useFakeTimers();pending.prepare.mockReset();pending.admit.mockReset();pending.measure.mockReset();
  vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(performance.now()),1));});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(){
  const source={version:1 as const,worldSeed:17,burgId:379,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,layoutRevision:2 as const,
    artifactSeedPath:'fixture',originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,signature:'1'.repeat(64)};
  let state=createMockGameState({party:[createMockPlayerCharacter()],townSim:{379:{burgId:379,layoutRevision:2,villagers:{},
    residentPhysicalState:{version:1,source,revision:1,observedAt:'0351-01-01T08:00:00Z',positions:{}}} as never}});
  let generation={ground:{} as GroundWorld,request:{wfSeed:17,entryCellId:4529,hour:8,roofHistoryRevision:1 as 1|2}};
  let revision=1,still=2000,route=false;
  const owner={inspect:()=>({kind:'ready',towns:[{source}]}),capture:vi.fn(()=>({kind:'ready',batches:[{burgId:379,source,
    expectedRevision:revision,observedAt:'0351-01-01T08:00:00Z',positions:[{memberId:'b7:head',xM:4,yM:0,zM:5,yawRad:.7}]}]}))} as unknown as ReturnType<typeof createResidentWorldOwner>;
  const proof:PreparedRoofHistory={kind:'ready',sourceSignature:source.signature,targetSignature:'2'.repeat(64),burgIds:[379],buildingIds:['wf-plot-379-7'],removed:15};
  const envelopes=new Map([['379:b7:head',{heightM:1.8,minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2}]]);
  pending.prepare.mockResolvedValue(proof);pending.measure.mockResolvedValue(envelopes);
  pending.admit.mockImplementation(()=>({kind:'admitted',patch:{townSim:{379:{...state.townSim[379],residentPhysicalState:{...state.townSim[379].residentPhysicalState!,source:{...source,signature:proof.targetSignature}}}}}}));
  const dispatch=vi.fn((_action:AppAction)=>{state={...state,townSim:{379:{...state.townSim[379],residentPhysicalState:{...state.townSim[379].residentPhysicalState!,source:{...source,signature:proof.targetSignature}}}}};});
  const props={readState:()=>state,readGeneration:()=>generation,readOwner:()=>owner,dispatch,
    readPlayerBody:()=>({id:'player',xM:5,yM:0,zM:5,heightM:1.8,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}}),
    readFootfall:()=>({pose:{xM:5,yM:0,zM:5,yawRad:0},ground:generation.ground,at:performance.now()}),
    stillForMs:()=>still,pendingRoute:()=>route};
  return {props,proof,dispatch,envelopes,owner,setRevision:(n:number)=>{revision=n;},setStill:(n:number)=>{still=n;},setRoute:(v:boolean)=>{route=v;},
    replaceGeneration:()=>{generation={...generation,ground:{} as GroundWorld};},corrected:()=>{generation.request.roofHistoryRevision=2;}};
}
async function settle(ms=10){await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});}
describe('roof repair lifecycle follows current play',()=>{
  it('takes a fresh capture after asynchronous body measurement and commits only once',async()=>{
    const f=fixture();pending.measure.mockImplementation(async()=>{f.setRevision(2);return f.envelopes;});
    const view=renderHook(()=>useRoofHistoryAdmission({...f.props,enabled:true}));
    await settle();expect(f.dispatch).toHaveBeenCalledTimes(1);
    expect(f.dispatch.mock.calls[0][0]).toMatchObject({type:'ADMIT_ROOF_HISTORY',payload:{sample:{batches:[{expectedRevision:2}],bodies:[{id:'player'},{id:'379:b7:head',xM:4}]}}});
    expect(pending.admit.mock.calls[0][2].bodies[1].footprint.yawRad).toBe(.7);
    await settle(4500);expect(f.dispatch).toHaveBeenCalledTimes(1);view.unmount();
  });
  it('does not prepare while moving, following a route, lacking a body or using corrected geometry',async()=>{
    const f=fixture();f.setStill(900);
    const view=renderHook(()=>useRoofHistoryAdmission({...f.props,enabled:true}));
    await settle();expect(pending.prepare).not.toHaveBeenCalled();
    f.setStill(2000);f.setRoute(true);await settle(1600);expect(pending.prepare).not.toHaveBeenCalled();
    f.setRoute(false);f.corrected();await settle(1600);expect(pending.prepare).not.toHaveBeenCalled();view.unmount();
    const bodyless=fixture(),other=renderHook(()=>useRoofHistoryAdmission({...bodyless.props,readPlayerBody:()=>null,enabled:true}));
    await settle();expect(pending.prepare).not.toHaveBeenCalled();other.unmount();
  });
  it('discards a preflight interrupted by a menu and retries after normal play resumes',async()=>{
    const f=fixture();let complete!:(p:PreparedRoofHistory)=>void;
    pending.prepare.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;})).mockResolvedValue(f.proof);
    const view=renderHook(({enabled})=>useRoofHistoryAdmission({...f.props,enabled}),{initialProps:{enabled:true}});
    await settle();expect(pending.prepare).toHaveBeenCalledTimes(1);view.rerender({enabled:false});
    await act(async()=>{complete(f.proof);await vi.advanceTimersByTimeAsync(10);});expect(f.dispatch).not.toHaveBeenCalled();
    view.rerender({enabled:true});await settle(1600);expect(pending.prepare).toHaveBeenCalledTimes(2);expect(f.dispatch).toHaveBeenCalledTimes(1);view.unmount();
  });
  it('never commits an old generation after a worker preflight completes',async()=>{
    const f=fixture();let complete!:(p:PreparedRoofHistory)=>void;
    pending.prepare.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
    const view=renderHook(()=>useRoofHistoryAdmission({...f.props,enabled:true}));await settle();
    f.replaceGeneration();await act(async()=>{complete(f.proof);await vi.advanceTimersByTimeAsync(10);});
    expect(f.dispatch).not.toHaveBeenCalled();view.unmount();
  });
  it('aborts an unmounted preflight and never publishes its late result',async()=>{
    const f=fixture();let complete!:(p:PreparedRoofHistory)=>void;
    pending.prepare.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
    const view=renderHook(()=>useRoofHistoryAdmission({...f.props,enabled:true}));await settle();
    const signal=pending.prepare.mock.calls[0][1].signal;view.unmount();expect(signal.aborted).toBe(true);
    await act(async()=>{complete(f.proof);await vi.advanceTimersByTimeAsync(3000);});expect(f.dispatch).not.toHaveBeenCalled();
  });
  it('retains the source when the final current-body gate refuses',async()=>{
    const f=fixture();pending.admit.mockReturnValue({kind:'refused',reason:'Current support changed.'});
    const view=renderHook(()=>useRoofHistoryAdmission({...f.props,enabled:true}));await settle();
    expect(pending.admit).toHaveBeenCalledTimes(1);expect(f.dispatch).not.toHaveBeenCalled();view.unmount();
  });
});
