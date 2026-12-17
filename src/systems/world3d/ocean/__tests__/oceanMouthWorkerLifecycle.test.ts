import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOceanMouth } from '../oceanMouth';

// Run the real startup path without building ocean textures or sampling the
// coast. Initial worker options and callbacks are still owned by production.
vi.mock(import('../oceanMouthMath'), async importOriginal => ({
  ...await importOriginal(),
  coastStirredColumns: vi.fn(() => ({hrmsM:new Float64Array(0)})),
  phaseWarpMap: vi.fn(() => ({data:new Float64Array(0)})),
}));

type Problem = 'send' | 'protocol' | 'crash' | 'decode';
function workerFor(problem: Problem) {
  class FakeWorker {
    onmessage: ((event: {data: unknown}) => void) | null = null;
    onerror: ((event: {message: string}) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    terminate = vi.fn();
    postMessage = vi.fn(() => {
      if (problem === 'send') throw Error('send refused');
      queueMicrotask(() => {
        if (problem === 'crash') this.onerror?.({message: 'fixture crash'});
        if (problem === 'decode') this.onmessageerror?.();
        if (problem === 'protocol') this.onmessage?.({data:{type:'error',message:'fixture protocol error'}});
      });
    });
    constructor() { handles.push(this); }
  }
  const handles:FakeWorker[]=[];
  vi.stubGlobal('Worker',FakeWorker);
  return handles;
}

describe('Mouth worker initialization ownership',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it.each([
    ['send', /send refused/],
    ['protocol', /fixture protocol error/],
    ['crash', /failed to load.*fixture crash/],
    ['decode', /could not be read/],
  ] as const)('releases the worker when the %s handshake fails',async (problem,error)=>{
    const handles=workerFor(problem);
    const cascades: unknown[]=[];
    const design={grid:{s0:0},frame:{},bands:[{forced:false}]};
    const options={seed:42,field:{cascades:[],buffers:{n:32}},design,map:{},cascades} as unknown as Parameters<typeof createOceanMouth>[0];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await expect(Promise.race([createOceanMouth(options),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('handshake remained pending')),70);
      })])).rejects.toThrow(error);
    } finally { clearTimeout(timer); }
    expect(handles).toHaveLength(1);
    expect(handles[0].postMessage).toHaveBeenCalledExactlyOnceWith({type:'init',design,cascades,n:32,seed:42,edgeWarpM:[null]});
    expect(handles[0].terminate).toHaveBeenCalledTimes(1);
    expect(handles[0].onmessage).toBeNull();
    expect(handles[0].onerror).toBeNull();
    expect(handles[0].onmessageerror).toBeNull();
  });
});
