import { afterEach, expect, it, vi } from 'vitest';
import { liveWorkerCount } from '@/workers/workerClient';
import type { SkipThrow } from '../oceanSkipMath';
import { createOceanSkipWorkerClient } from '../oceanSkipWorkerClient';

class FakeWorker {
  onmessage: ((event: {data: unknown}) => void) | null = null;
  onerror: ((event: {message: string}) => void) | null = null;
  onmessageerror: ((event: {message: string}) => void) | null = null;
  failSend: Error | undefined;
  receptions: unknown[] = [];
  terminate = vi.fn();
  postMessage(data: unknown) {
    if (this.failSend) throw this.failSend;
    this.receptions.push(data);
  }
  emit(data: unknown) { this.onmessage?.({data}); }
}
const init={type:'init',cascades:[],seed:88,n:16} as const;
const firstThrow={headingRad:1} as SkipThrow;
const secondThrow={headingRad:2} as SkipThrow;
const warm={type:'ready',label:'owned sea',modes:12,varianceKept:.9,buildMs:9};
const owners: ReturnType<typeof createOceanSkipWorkerClient>[] = [];
function fixture(worker = new FakeWorker()) {
  const factory = vi.fn(() => worker as unknown as Worker);
  const owner=createOceanSkipWorkerClient(factory,{...init,cascades:[]});
  owners.push(owner);
  return {owner,worker,factory};
}
afterEach(()=>{
  for(const owner of owners.splice(0)) owner.dispose();
  expect(liveWorkerCount()).toBe(0);
});

it('preserves one init and the exact per-throw wire payload and supports out-of-order replies',async()=>{
  const {owner,worker,factory}=fixture();
  expect(worker.receptions).toEqual([init]);
  worker.emit(warm);
  await expect(owner.ready).resolves.toBe(warm);
  const a=owner.runThrow(firstThrow), b=owner.runThrow(secondThrow);
  expect(worker.receptions.slice(1)).toEqual([
    {type:'throw',id:1,throw:firstThrow}, {type:'throw',id:2,throw:secondThrow},
  ]);
  const runA={samples:new Float32Array([1])}, runB={samples:new Float32Array([2])};
  worker.emit({type:'run',id:2,run:runB,ms:17});
  worker.emit({type:'run',id:1,run:runA,ms:18});
  await expect(a).resolves.toBe(runA);
  await expect(b).resolves.toBe(runB);
  expect(factory).toHaveBeenCalledOnce();
});

it('rejects only the correlated throw on a per-request simulation error',async()=>{
  const {owner,worker}=fixture();
  worker.emit(warm);await owner.ready;
  const a=owner.runThrow(firstThrow), b=owner.runThrow(secondThrow);
  const failed=expect(a).rejects.toThrow('throw failed');
  worker.emit({type:'error',id:1,message:'throw failed'});
  worker.emit({type:'run',id:2,run:{ok:true}});
  await failed;await expect(b).resolves.toEqual({ok:true});
  expect(worker.terminate).not.toHaveBeenCalled();
});

it.each(['crash','protocol','sync-send'])('retires failing initializer: %s',async failure=>{
  const worker=new FakeWorker();
  if (failure==='sync-send') worker.failSend=new Error('init failed');
  const {owner,factory}=fixture(worker);
  const ready=expect(owner.ready).rejects.toThrow('init failed');
  if (failure==='crash') worker.onerror!({message:'init failed'});
  if (failure==='protocol') worker.emit({type:'error',id:-1,message:'init failed'});
  await ready;
  await expect(owner.runThrow(firstThrow)).rejects.toThrow('init failed');
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(factory).toHaveBeenCalledOnce();
  expect(liveWorkerCount()).toBe(0);
});

it.each(['crash','decode','send','close'])('settles all waiting throws and retires the exact worker on %s',async operation=>{
  const {owner,worker,factory}=fixture();
  worker.emit(warm);await owner.ready;
  const stale=worker.onmessage!;
  const a=owner.runThrow(firstThrow),b=owner.runThrow(secondThrow);
  const message=operation==='close'?'closed':'runtime failure';
  const refused=[expect(a).rejects.toThrow(message),expect(b).rejects.toThrow(message)];
  if (operation==='crash') worker.onerror!({message});
  if (operation==='decode') worker.onmessageerror!({message});
  if (operation==='close') owner.dispose();
  if (operation==='send') {
    worker.failSend=new Error(message);
    await expect(owner.runThrow(firstThrow)).rejects.toThrow(message);
  }
  stale({data:{type:'run',id:1,run:{stale:true}}});
  await Promise.all(refused);
  await expect(owner.runThrow(secondThrow)).rejects.toThrow(message);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.onmessage).toBeNull();
  expect(factory).toHaveBeenCalledOnce();
  expect(liveWorkerCount()).toBe(0);
});
