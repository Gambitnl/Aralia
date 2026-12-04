/** Opening a normal reader/menu during background qualification must defer
 * adoption rather than permanently abandoning the resident's work routine.
 */
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {act,renderHook} from '@testing-library/react';
import {createMockGameState} from '@/utils/core';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {createResidentWorldOwner} from '../residentWorldOwner';
import {useStaffWorkplaceAdmission} from '../useStaffWorkplaceAdmission';
import type {PreparedStaffWorkplaces} from '../staffWorkplaceAdmission';
import {appendDebugLog} from '@/utils/debugLog';
const pending=vi.hoisted(()=>({prepare:vi.fn()}));
vi.mock('../staffWorkplaceAdmission',()=>({prepareStaffWorkplaces:pending.prepare}));
vi.mock('@/utils/debugLog',()=>({appendDebugLog:vi.fn()}));
beforeEach(()=>{
 vi.useFakeTimers();pending.prepare.mockReset();
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>setTimeout(()=>callback(0),1));
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(commitSynchronously=true){
 let state=createMockGameState({townSim:{677:{burgId:677,layoutRevision:2,villagers:{}} as never}});
 const source={version:1 as const,worldSeed:17,burgId:677,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,layoutRevision:2 as const,
  artifactSeedPath:'fixture',originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,signature:'1'.repeat(64)};
 const ground={} as GroundWorld,generation={ground,request:{wfSeed:17,entryCellId:4529,hour:8}};
 // The source owner is opaque in this lifecycle test. Its geometry, source
 // proof and capture contracts have their own production-admission cases.
 const owner={inspect:()=>({kind:'ready',towns:[{source}]}),capture:()=>({kind:'ready',batches:[]})} as unknown as ReturnType<typeof createResidentWorldOwner>;
 const proof:PreparedStaffWorkplaces={kind:'ready',revision:1,burgIds:[677],sourceSignature:source.signature,targetSignature:'2'.repeat(64),added:1};
 const dispatch=vi.fn(()=>{if(commitSynchronously)state={...state,townSim:{...state.townSim,677:{...state.townSim[677],staffOccupancyRevision:1}}};});
 return {proof,dispatch,props:{readState:()=>state,readGeneration:()=>generation,readOwner:()=>owner,dispatch}};
}
describe('workplace adoption follows normal UI ownership',()=>{
 it('reports a queued normal React dispatch as unobserved rather than a refused transaction',async()=>{
  const f=fixture(false);pending.prepare.mockResolvedValue(f.proof);
  const view=renderHook(()=>useStaffWorkplaceAdmission({...f.props,enabled:true}));
  try{await act(async()=>{await vi.advanceTimersByTimeAsync(5);});
   expect(f.dispatch).toHaveBeenCalledOnce();
   expect(appendDebugLog).toHaveBeenLastCalledWith('resident-workplaces',
    'Staff station admission requested; committed outcome not yet observed.',expect.objectContaining({accepted:null}));
  }finally{view.unmount();}
 });
 it('retries after a menu interrupts preflight, then commits once after the menu closes',async()=>{
  const f=fixture();let complete!:(p:PreparedStaffWorkplaces)=>void;
  pending.prepare.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;})).mockResolvedValue(f.proof);
  const view=renderHook(({enabled})=>useStaffWorkplaceAdmission({...f.props,enabled}),{initialProps:{enabled:true}});
  expect(pending.prepare).toHaveBeenCalledTimes(1);
  view.rerender({enabled:false});
  await act(async()=>{complete(f.proof);await vi.advanceTimersByTimeAsync(5);});
  expect(f.dispatch).not.toHaveBeenCalled();
  view.rerender({enabled:true});
  await act(async()=>{await vi.advanceTimersByTimeAsync(1600);});
  expect(pending.prepare).toHaveBeenCalledTimes(2);expect(f.dispatch).toHaveBeenCalledTimes(1);
  await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  view.unmount();
 });
 it('never publishes a completed background proof after leaving the mounted world',async()=>{
  const f=fixture();let complete!:(p:PreparedStaffWorkplaces)=>void;
  pending.prepare.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
  const view=renderHook(()=>useStaffWorkplaceAdmission({...f.props,enabled:true}));
  view.unmount();await act(async()=>{complete(f.proof);await vi.advanceTimersByTimeAsync(3000);});
  expect(f.dispatch).not.toHaveBeenCalled();expect(pending.prepare).toHaveBeenCalledTimes(1);
 });
});
