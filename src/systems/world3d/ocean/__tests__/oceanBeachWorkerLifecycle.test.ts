import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOceanBeach, type OceanBeachOptions } from '../oceanBeach';
import { BEACH_DT } from '../oceanBeachMath';

type Problem = 'send' | 'protocol' | 'crash' | 'decode' | 'step';

function workerFor(problem: Problem) {
  const handles: Array<{
    terminate: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
    onmessage: ((event: {data: unknown}) => void) | null;
    onerror: ((event: {message: string}) => void) | null;
    onmessageerror: (() => void) | null;
  }> = [];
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
        if (problem === 'step') this.onmessage?.({data:{type:'ready',dt:BEACH_DT * 2}});
      });
    });
    constructor() { handles.push(this); }
  }
  vi.stubGlobal('Worker',FakeWorker);
  return handles;
}

describe('Beach worker initialization ownership',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it.each([
    ['send', /send refused/],
    ['protocol', /fixture protocol error/],
    ['crash', /failed to start.*fixture crash/],
    ['decode', /could not be read/],
    ['step', /different step/],
  ] as const)('releases the worker when the %s handshake fails',async (problem,error)=>{
    const handles=workerFor(problem);
    const cascades: unknown[]=[];
    const options={seed:42,field:{cascades,buffers:{n:32}},match:true,matchSwash:'r16'} as unknown as OceanBeachOptions;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await expect(Promise.race([createOceanBeach(options),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('handshake remained pending')),70);
      })])).rejects.toThrow(error);
    } finally { clearTimeout(timer); }
    expect(handles).toHaveLength(1);
    expect(handles[0].postMessage).toHaveBeenCalledExactlyOnceWith({type:'init',cascades,n:32,seed:42,match:'r16'});
    expect(handles[0].terminate).toHaveBeenCalledTimes(1);
    expect(handles[0].onmessage).toBeNull();
    expect(handles[0].onerror).toBeNull();
    expect(handles[0].onmessageerror).toBeNull();
  });
});
