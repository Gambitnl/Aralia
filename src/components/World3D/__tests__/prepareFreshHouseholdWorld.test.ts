/** Worker protocol/lifecycle fixtures prove no source admission. The real
 * generated result and event-loop behavior are checked in a separate CPU probe. */
import {afterEach,describe,it,expect,vi} from 'vitest';
import {prepareFreshHouseholdWorldAsync,prepareFreshHouseholdLayoutAsync,type FreshHouseholdWorldResult} from '../prepareFreshHouseholdWorld';
import {liveWorkerCount} from '../../../workers/workerClient';
import type {FreshHouseholdWorldInput} from '../../../systems/world3d/freshHouseholdWorld';
const mocks=vi.hoisted(()=>({prepare:vi.fn(),generate:vi.fn(),layout:vi.fn()}));
vi.mock('../../../systems/world3d/freshHouseholdWorld',()=>({prepareFreshHouseholdWorld:mocks.prepare}));
vi.mock('../../../systems/world3d/freshHouseholdLayout',()=>({prepareFreshHouseholdLayout:mocks.layout}));
vi.mock('../worldGenCore',()=>({runWorldGen:mocks.generate}));

const address=():FreshHouseholdWorldInput=>({worldSeed:20261108,burgId:856,wardIndex:1,
 sourceKey:'worker-fixture',terrainRevision:2,frontSetbackFt:5,unusedCandidates:'withdraw'});
// This is a tagged refusal fixture, never a fabricated prepared world/receipt.
const refused={status:'refused',reason:'district',district:{status:'refused',reason:'capacity'}} as unknown as FreshHouseholdWorldResult;
class FakeWorker {
 onmessage:((e:{data:unknown})=>void)|null=null;onerror:((e:unknown)=>void)|null=null;
 onmessageerror:((e:unknown)=>void)|null=null;sent:unknown[]=[];terminated=false;
 postMessage(m:unknown){this.sent.push(m)}terminate(){this.terminated=true}
 reply(data:unknown){this.onmessage?.({data})}
}
afterEach(()=>{vi.unstubAllGlobals();mocks.prepare.mockReset();mocks.generate.mockReset();mocks.layout.mockReset();expect(liveWorkerCount()).toBe(0)});

describe('fresh household one-shot preparation',()=>{
 it('sends only a detached fresh request and returns a refusal without fallback',async()=>{
  const worker=new FakeWorker(),input={...address(),acceptedCampaign:{secret:'must not cross'}},before=JSON.stringify(input);
  const pending=prepareFreshHouseholdWorldAsync(input,{workerFactory:()=>worker as unknown as Worker});
  expect(worker.sent).toEqual([{type:'prepareFreshHouseholdWorld',id:1,input:address()}]);
  expect(JSON.stringify(input)).toBe(before);
  worker.reply({type:'prepareFreshHouseholdWorld',id:1,result:refused});
  expect(await pending).toBe(refused);expect(worker.terminated).toBe(true);
 });
 it('ignores unrelated replies and preserves the original planning choices',async()=>{
  const worker=new FakeWorker(),input=address(),pending=prepareFreshHouseholdWorldAsync(input,{workerFactory:()=>worker as unknown as Worker});
  input.frontSetbackFt=15;worker.reply({type:'prepareFreshHouseholdWorld',id:2,result:refused});
  worker.reply({type:'stageA',id:1,ground:{}});expect(worker.terminated).toBe(false);
  expect((worker.sent[0] as {input:FreshHouseholdWorldInput}).input.frontSetbackFt).toBe(5);
  worker.reply({type:'prepareFreshHouseholdWorld',id:1,result:refused});await pending;
 });
 it('terminates a cancelled preparation before exposing any partial world',async()=>{
  const worker=new FakeWorker(),controller=new AbortController();
  const pending=prepareFreshHouseholdWorldAsync(address(),{workerFactory:()=>worker as unknown as Worker,signal:controller.signal});
  controller.abort();await expect(pending).rejects.toThrow('aborted');expect(worker.terminated).toBe(true);expect(worker.onmessage).toBeNull();
 });
 it('does not spawn for an already cancelled request',async()=>{
  const factory=vi.fn(),controller=new AbortController();controller.abort();
  await expect(prepareFreshHouseholdWorldAsync(address(),{workerFactory:factory,signal:controller.signal})).rejects.toThrow('before start');
  expect(factory).not.toHaveBeenCalled();
 });
 it.each(['crash','message','source'] as const)('terminates and surfaces %s failure',async kind=>{
  const worker=new FakeWorker(),pending=prepareFreshHouseholdWorldAsync(address(),{workerFactory:()=>worker as unknown as Worker});
  if(kind==='source')worker.reply({type:'error',id:1,message:'Real preparation refused'});
  else if(kind==='crash')worker.onerror?.({message:'Worker crashed'});
  else worker.onmessageerror?.({message:'Unreadable result'});
  await expect(pending).rejects.toThrow(kind==='source'?'Real preparation refused':kind==='crash'?'Worker crashed':'Unreadable result');
  expect(worker.terminated).toBe(true);
 });
 it('cleans up if posting cannot clone the request',async()=>{
  const worker=new FakeWorker();worker.postMessage=()=>{throw Error('Clone failed')};
  await expect(prepareFreshHouseholdWorldAsync(address(),{workerFactory:()=>worker as unknown as Worker})).rejects.toThrow('Clone failed');
  expect(worker.terminated).toBe(true);
 });
});

describe('existing generation worker household dispatch',()=>{
 it('runs fresh preparation inside the worker and posts only its complete result',async()=>{
  const ctx={onmessage:undefined as unknown as (e:{data:unknown})=>Promise<void>,postMessage:vi.fn()};
  vi.stubGlobal('self',ctx);vi.resetModules();mocks.prepare.mockReturnValue(refused);
  await import('../worldGenWorker');await ctx.onmessage({data:{type:'prepareFreshHouseholdWorld',id:7,input:address()}});
  expect(mocks.prepare).toHaveBeenCalledWith(address());
  expect(ctx.postMessage).toHaveBeenCalledExactlyOnceWith({type:'prepareFreshHouseholdWorld',id:7,result:refused});
  expect(mocks.generate).not.toHaveBeenCalled();
 });
 it('posts an explicit error instead of switching to generic generation',async()=>{
  const ctx={onmessage:undefined as unknown as (e:{data:unknown})=>Promise<void>,postMessage:vi.fn()};
  vi.stubGlobal('self',ctx);vi.resetModules();mocks.prepare.mockImplementation(()=>{throw Error('No complete district')});
  await import('../worldGenWorker');await ctx.onmessage({data:{type:'prepareFreshHouseholdWorld',id:8,input:address()}});
  expect(ctx.postMessage).toHaveBeenCalledExactlyOnceWith({type:'error',id:8,message:expect.stringContaining('No complete district')});
  expect(mocks.generate).not.toHaveBeenCalled();
 });
 it('retains ordinary staged generation dispatch',async()=>{
  const ctx={onmessage:undefined as unknown as (e:{data:unknown})=>Promise<void>,postMessage:vi.fn()};
  vi.stubGlobal('self',ctx);vi.resetModules();mocks.generate.mockResolvedValue(undefined);
  await import('../worldGenWorker');const req={wfSeed:77,entryCellId:9,hour:12};await ctx.onmessage({data:{type:'generate',id:9,req}});
  expect(mocks.generate).toHaveBeenCalledWith(req,expect.objectContaining({emitStageA:expect.any(Function),emitStageB:expect.any(Function)}));
  expect(mocks.prepare).not.toHaveBeenCalled();
 });
});

const combinedInput=()=>({spatialModel:'surface-ward' as const,world:address(),
 landPolicy:{unassignedWardLand:'town-commons' as const,publicStreetIds:[0,2]},
 clearanceBody:{sourceKey:'model-fixture',heightM:2,footprint:{minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:0}},
 widthFt:8,entryState:'layout-study-open-entries' as const});
const layoutRefused={status:'refused',phase:'land',reason:'no-land'} as const;

describe('complete household layout one-shot client',()=>{
 it('sends a complete detached whitelist and only emits actual correlated progress',async()=>{
  const worker=new FakeWorker(),stages:string[]=[],input=combinedInput(),pending=prepareFreshHouseholdLayoutAsync(
   {...input,acceptedCampaign:{never:'copy'},landPolicy:{...input.landPolicy,acceptedCampaign:{never:'copy'}}} as typeof input,
   {workerFactory:()=>worker as unknown as Worker,onProgress:s=>stages.push(s)});
  expect(worker.sent).toEqual([{type:'prepareFreshHouseholdLayout',id:1,input}]);
  input.landPolicy.publicStreetIds.push(99);
  worker.reply({type:'prepareFreshHouseholdLayoutProgress',id:2,stage:'world'});
  worker.reply({type:'prepareFreshHouseholdLayoutProgress',id:1,stage:'land'});
  worker.reply({type:'stageA',id:1,ground:{}});expect(worker.terminated).toBe(false);
  expect(stages).toEqual(['land']);
  expect((worker.sent[0] as {input:ReturnType<typeof combinedInput>}).input.landPolicy.publicStreetIds).toEqual([0,2]);
  worker.reply({type:'prepareFreshHouseholdLayout',id:1,result:layoutRefused});
  expect(await pending).toEqual(layoutRefused);expect(worker.terminated).toBe(true);
 });
 it('terminates cancellation at a land boundary without exposing a partial candidate',async()=>{
  const worker=new FakeWorker(),controller=new AbortController(),pending=prepareFreshHouseholdLayoutAsync(combinedInput(),
   {workerFactory:()=>worker as unknown as Worker,signal:controller.signal,onProgress:()=>controller.abort()});
  worker.reply({type:'prepareFreshHouseholdLayoutProgress',id:1,stage:'land'});
  await expect(pending).rejects.toThrow('aborted');expect(worker.terminated).toBe(true);
 });
 it('disposes if a progress consumer throws',async()=>{
  const worker=new FakeWorker(),pending=prepareFreshHouseholdLayoutAsync(combinedInput(),
   {workerFactory:()=>worker as unknown as Worker,onProgress:()=>{throw Error('Consumer stopped')}});
  worker.reply({type:'prepareFreshHouseholdLayoutProgress',id:1,stage:'approaches'});
  await expect(pending).rejects.toThrow('Consumer stopped');expect(worker.terminated).toBe(true);
 });
 it('dispatches the complete job and posts stage labels before its final result',async()=>{
  const ctx={onmessage:undefined as unknown as (e:{data:unknown})=>Promise<void>,postMessage:vi.fn()};
  vi.stubGlobal('self',ctx);vi.resetModules();mocks.layout.mockImplementation((_input,stage)=>{stage('world');stage('land');return layoutRefused});
  await import('../worldGenWorker');const input=combinedInput();
  await ctx.onmessage({data:{type:'prepareFreshHouseholdLayout',id:12,input}});
  expect(ctx.postMessage.mock.calls.map(c=>c[0].type)).toEqual(['prepareFreshHouseholdLayoutProgress','prepareFreshHouseholdLayoutProgress','prepareFreshHouseholdLayout']);
  expect(ctx.postMessage).toHaveBeenLastCalledWith({type:'prepareFreshHouseholdLayout',id:12,result:layoutRefused});
  expect(mocks.prepare).not.toHaveBeenCalled();expect(mocks.generate).not.toHaveBeenCalled();
 });
 it('surfaces a complete-job exception without switching to ordinary generation',async()=>{
  const ctx={onmessage:undefined as unknown as (e:{data:unknown})=>Promise<void>,postMessage:vi.fn()};
  vi.stubGlobal('self',ctx);vi.resetModules();mocks.layout.mockImplementation(()=>{throw Error('Physical source failed')});
  await import('../worldGenWorker');await ctx.onmessage({data:{type:'prepareFreshHouseholdLayout',id:13,input:combinedInput()}});
  expect(ctx.postMessage).toHaveBeenCalledExactlyOnceWith({type:'error',id:13,message:expect.stringContaining('Physical source failed')});
  expect(mocks.prepare).not.toHaveBeenCalled();expect(mocks.generate).not.toHaveBeenCalled();
 });
});
