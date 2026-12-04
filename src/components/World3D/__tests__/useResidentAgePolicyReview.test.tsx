/** The UI must discard cancelled worker/model results and sample the current
 * scene at Apply. Real source/model/contact guards have their own gate suite;
 * these disposable owners isolate asynchronous UI-to-reducer behavior. */
import {act,cleanup,renderHook,render,screen,fireEvent} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {useResidentAgePolicyReview,type ResidentAgeReviewInput} from '../useResidentAgePolicyReview';
import {ResidentAgePolicyReviewPanel} from '../ResidentAgePolicyReviewPanel';
import type {GameState} from '@/types/state';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {AppAction} from '@/state/actionTypes';

const mocks=vi.hoisted(()=>({prepare:vi.fn(),measure:vi.fn(),read:vi.fn(),admit:vi.fn()}));
vi.mock('../residentAgePolicyAdmission',()=>({prepareResidentAgePolicy:mocks.prepare,measureResidentAgePolicyBodies:mocks.measure,
  readResidentAgePolicyBodies:mocks.read,admitResidentAgePolicy:mocks.admit}));
vi.mock('@/utils/debugLog',()=>({appendDebugLog:vi.fn()}));
const prepared={kind:'ready',revision:1,burgIds:[677],sourceSignature:'old',targetSignature:'new',changedMembers:['677:member']};
const envelope={heightM:1.2,minXM:-.2,maxXM:.2,minZM:-.3,maxZM:.3};
beforeEach(()=>{vi.clearAllMocks();mocks.prepare.mockResolvedValue(prepared);mocks.measure.mockResolvedValue({kind:'measured'});
  mocks.read.mockReturnValue({before:new Map(),after:new Map([['677:member',envelope]])});
  mocks.admit.mockReturnValue({kind:'admitted',checkedIds:['player','677:member'],patch:{townSim:{677:{residentPhysicalState:{source:{signature:'new'}}}}}});});
afterEach(cleanup);
function setup(){
  let state={townSim:{677:{}},party:[{}]} as unknown as GameState;
  let ground={} as GroundWorld;
  const footprint={minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0};
  const player={xM:1,yM:0,zM:1,heightM:1.8,radiusM:.3,footprint};
  const mounted=new Map([['player',player]]);
  const batches=[{burgId:677,positions:[{memberId:'member',xM:3,yM:0,zM:4,yawRad:0}],source:{signature:'old'}}];
  const capture=vi.fn(()=>({kind:'ready',batches}));
  const owner={inspect:()=>({kind:'ready',towns:[{source:{burgId:677,layoutRevision:1,signature:'old',worldSeed:1,cellId:2}}]}),capture};
  const dispatch=vi.fn((_action:AppAction)=>{state={...state,townSim:{677:{residentAgePolicyRevision:1,residentPhysicalState:{source:{signature:'new'}}}}} as unknown as GameState;});
  const props:ResidentAgeReviewInput={enabled:true,readState:()=>state,readGeneration:()=>({ground,request:{}} as ReturnType<ResidentAgeReviewInput['readGeneration']>),
    readOwner:()=>owner as unknown as ReturnType<ResidentAgeReviewInput['readOwner']>,
    readScene:()=>({ground,bodies:mounted,surfaces:{surfaceHeightsAt:()=>[0],supportReadyAt:()=>true,intersectsBody:()=>false}}),
    readFootfall:()=>({ground,at:performance.now(),pose:{xM:1,yM:0,zM:1}}),stillForMs:()=>2000,pendingRoute:()=>false,dispatch};
  const hook=renderHook(()=>useResidentAgePolicyReview(props));
  return {hook,props,dispatch,capture,mounted,batches,getState:()=>state,changeGround:()=>{ground={} as GroundWorld;}};
}
describe('resident age review lifecycle',()=>{
  it('does nothing on mount, and a disabled request cannot prepare',async()=>{
    const t=setup();expect(mocks.prepare).not.toHaveBeenCalled();t.props.enabled=false;t.hook.rerender();
    await act(()=>t.hook.result.current.begin());expect(mocks.prepare).not.toHaveBeenCalled();expect(t.dispatch).not.toHaveBeenCalled();
  });
  it('discards a late generation after cancel',async()=>{
    let resolve!:(value:unknown)=>void;mocks.prepare.mockReturnValue(new Promise(r=>{resolve=r;}));
    const t=setup();let pending!:Promise<void>;
    act(()=>{pending=t.hook.result.current.begin();});act(()=>t.hook.result.current.cancel());
    await act(async()=>{resolve(prepared);await pending;});
    expect(mocks.measure).not.toHaveBeenCalled();expect(t.hook.result.current.display).toBeNull();expect(t.dispatch).not.toHaveBeenCalled();
  });
  it('discards measured proof when the UI becomes unavailable',async()=>{
    let resolve!:(value:unknown)=>void;mocks.measure.mockReturnValue(new Promise(r=>{resolve=r;}));
    const t=setup();let pending!:Promise<void>;
    await act(async()=>{pending=t.hook.result.current.begin();await Promise.resolve();});
    expect(mocks.measure).toHaveBeenCalled();t.props.enabled=false;t.hook.rerender();
    await act(async()=>{resolve({kind:'measured'});await pending;});
    expect(t.hook.result.current.display).toBeNull();act(()=>t.hook.result.current.apply());expect(t.dispatch).not.toHaveBeenCalled();
  });
  it('does not use completed proof from a replaced ground generation',async()=>{
    const t=setup();await act(()=>t.hook.result.current.begin());t.changeGround();
    act(()=>t.hook.result.current.apply());expect(mocks.admit).not.toHaveBeenCalled();expect(t.dispatch).not.toHaveBeenCalled();
    expect(t.hook.result.current.display?.stage).toBe('waiting');
  });
  it.each(['stale-frame','moving','route','missing-reader'] as const)('holds Apply for %s',async kind=>{
    const t=setup();await act(()=>t.hook.result.current.begin());
    if(kind==='stale-frame')t.props.readFootfall=()=>({ground:t.props.readGeneration()!.ground,pose:{xM:1,yM:0,zM:1},at:performance.now()-501});
    if(kind==='moving')t.props.stillForMs=()=>500;
    if(kind==='route')t.props.pendingRoute=()=>true;
    if(kind==='missing-reader')t.props.readScene=()=>null;
    act(()=>t.hook.result.current.apply());expect(t.dispatch).not.toHaveBeenCalled();expect(mocks.admit).not.toHaveBeenCalled();
  });
  it('samples fresh feet and the actual mounted reader only when Apply is requested',async()=>{
    const t=setup();await act(()=>t.hook.result.current.begin());expect(t.dispatch).not.toHaveBeenCalled();
    t.batches[0].positions[0].xM=8;t.mounted.get('player')!.xM=2;
    act(()=>t.hook.result.current.apply());
    const sample=mocks.admit.mock.calls[0][3];const {heightM,...bounds}=envelope;
    expect(sample.bodies.find((b:{id:string})=>b.id==='677:member')).toMatchObject({xM:8,heightM,footprint:{...bounds,yawRad:0}});
    expect(sample.bodies[0].xM).toBe(2);expect(sample.mountedBodies).toBe(t.mounted);
    expect(t.dispatch).toHaveBeenCalledTimes(1);expect(t.dispatch.mock.calls[0][0].type).toBe('ADMIT_RESIDENT_AGE_POLICY');
    expect(t.hook.result.current.display?.stage).toBe('applied');
  });
  it('does not dispatch after a physical refusal',async()=>{
    const t=setup();await act(()=>t.hook.result.current.begin());mocks.admit.mockReturnValue({kind:'refused',reason:'Neighbor contact'});
    act(()=>t.hook.result.current.apply());expect(t.dispatch).not.toHaveBeenCalled();expect(t.hook.result.current.display?.message).toContain('Neighbor contact');
  });
  it('reports an unconfirmed reducer outcome without claiming success',async()=>{
    const t=setup();t.dispatch.mockImplementation(()=>{});await act(()=>t.hook.result.current.begin());act(()=>t.hook.result.current.apply());
    expect(t.dispatch).toHaveBeenCalledTimes(1);expect(t.hook.result.current.display?.stage).toBe('waiting');
  });
});
describe('resident age review controls',()=>{
  it('separates Review and Apply and keeps Cancel available during measurement',()=>{
    const begin=vi.fn(),apply=vi.fn(),cancel=vi.fn();const t=render(<ResidentAgePolicyReviewPanel display={null} {...{begin,apply,cancel}}/>);
    fireEvent.click(screen.getByRole('button',{name:'Review resident ages'}));expect(begin).toHaveBeenCalledTimes(1);expect(apply).not.toHaveBeenCalled();
    t.rerender(<ResidentAgePolicyReviewPanel display={{stage:'preparing',message:'Measuring bodies…'}} {...{begin,apply,cancel}}/>);
    expect(screen.queryByRole('button',{name:'Apply reviewed ages'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Cancel'}));expect(cancel).toHaveBeenCalledTimes(1);
    t.rerender(<ResidentAgePolicyReviewPanel display={{stage:'ready',message:'Ready'}} {...{begin,apply,cancel}}/>);
    fireEvent.click(screen.getByRole('button',{name:'Apply reviewed ages'}));expect(apply).toHaveBeenCalledTimes(1);
  });
});
