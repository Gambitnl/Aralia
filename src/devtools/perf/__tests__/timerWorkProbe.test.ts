import { afterEach, describe, expect, it, vi } from 'vitest';
import { installTimerWorkProbe, installMicrotaskWorkProbe, extractTimerSource, resolveTimerWrapperLabel, clearRecentTimerWrappersForTests } from '../timerWorkProbe';

let release: (()=>void)|undefined;
afterEach(()=>{release?.();release=undefined;vi.useRealTimers();});
describe('short timer callback coverage',()=>{
  it('measures execution without counting the delay and preserves callback arguments and cancellation',()=>{
    vi.useFakeTimers(); let clock=10; const report=vi.fn(); const callback=vi.fn(function(value:string){expect(value).toBe('argument');clock+=7;});
    const native=window.setTimeout;
    release=installTimerWorkProbe(report,()=>true,window,()=>clock);
    window.setTimeout(callback,100,'argument');
    const cancelled=window.setTimeout(()=>{throw Error('cancelled callback ran');},20); window.clearTimeout(cancelled);
    vi.advanceTimersByTime(100);
    expect(callback).toHaveBeenCalledTimes(1);expect(report).toHaveBeenCalledWith(expect.stringContaining('setTimeout'),10,17);
    release();expect(window.setTimeout).toBe(native);
  });
  it('keeps native exceptions and interval cancellation, even when reporting fails',()=>{
    vi.useFakeTimers();let clock=0,count=0;
    release=installTimerWorkProbe(()=>{throw Error('telemetry');},()=>true,window,()=>clock);
    const id=window.setInterval(()=>{count++;clock+=2;},10);
    vi.advanceTimersByTime(30);window.clearInterval(id);vi.advanceTimersByTime(30);expect(count).toBe(3);
    window.setTimeout(()=>{throw Error('native failure');},1);
    expect(()=>vi.advanceTimersByTime(1)).toThrow('native failure');
  });
  it('bypasses measurement while disabled',()=>{
    vi.useFakeTimers();const report=vi.fn();const callback=vi.fn();
    release=installTimerWorkProbe(report,()=>false);
    window.setTimeout(callback,1);vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);expect(report).not.toHaveBeenCalled();
  });
  it('prefers application /src/ frames over Vite deps and strips query strings',()=>{
    const stack=[
      'Error',
      '    at wrapped (http://localhost:3000/Aralia/src/devtools/perf/timerWorkProbe.ts:39:22)',
      '    at scheduleTimeout (http://localhost:3000/Aralia/node_modules/.vite/deps/chunk-ABCD.js?v=2287ffda:10081:3)',
      '    at flushLoop (http://localhost:3000/Aralia/src/components/World3D/World3DScene.tsx?t=179735:1862:11)',
    ].join('\n');
    expect(extractTimerSource(stack)).toBe('World3DScene.tsx:1862');
    expect(extractTimerSource('Error\n  at anon (http://localhost:3000/assets/chunk-XYZ.js?v=1:44:9)')).toBe('chunk-XYZ.js:44');
  });
  it('resolves wrapped timer caller across overlapping microtask tails',()=>{
    clearRecentTimerWrappersForTests();
    vi.useFakeTimers(); let clock=100;
    release=installTimerWorkProbe(()=>{},()=>true,window,()=>clock);
    window.setTimeout(function tickTown(){ clock+=6; }, 10);
    vi.advanceTimersByTime(10);
    expect(resolveTimerWrapperLabel(99, 118)).toContain('setTimeout: tickTown');
    expect(resolveTimerWrapperLabel(200, 220)).toBeNull();
    clearRecentTimerWrappersForTests();
  });
});


// Explicit short microtasks previously remained invisible below the browser's
// 50 ms reporting threshold. These checks preserve native scheduling/outcomes.
describe('explicit microtask execution coverage',()=>{
  it('does not read clocks or callback metadata getters before a reporting sink enables measurement',()=>{
    const jobs:VoidFunction[]=[],clock=vi.fn(()=>0),report=vi.fn(),overhead=vi.fn();
    const host={queueMicrotask(callback:VoidFunction){jobs.push(callback);}};
    const callback=vi.fn();const getter=vi.fn(()=>{throw Error('metadata getter');});
    Object.defineProperty(callback,'name',{get:getter,configurable:true});
    release=installMicrotaskWorkProbe(report,()=>false,host,clock,overhead);
    expect(()=>host.queueMicrotask(callback)).not.toThrow();jobs.shift()!();
    expect(callback).toHaveBeenCalledOnce();expect(getter).not.toHaveBeenCalled();
    expect(clock).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();expect(overhead).not.toHaveBeenCalled();
  });
  function fixture(){
    let now=0;const jobs:VoidFunction[]=[],rows:unknown[][]=[];
    const host={queueMicrotask(callback:VoidFunction){if(typeof callback!=='function')throw new TypeError('native invalid callback');jobs.push(callback);}};
    return {host,jobs,rows,tick:(ms:number)=>{now+=ms;},clock:()=>now};
  }
  it('measures execution, not queue delay, without invoking inline',()=>{
    const f=fixture(),native=f.host.queueMicrotask;let ran=false;
    release=installMicrotaskWorkProbe((...row)=>f.rows.push(row),()=>true,f.host,f.clock);
    expect(f.host.queueMicrotask(function measured(){f.tick(15);ran=true;})).toBeUndefined();
    expect(ran).toBe(false);f.tick(100);f.jobs.shift()!();
    expect(f.rows).toEqual([['queueMicrotask: measured (source unavailable)',100,115]]);
    release();expect(f.host.queueMicrotask).toBe(native);
  });
  it('delegates invalid callback validation to the native host',()=>{
    const f=fixture();release=installMicrotaskWorkProbe(()=>{},()=>true,f.host,f.clock);
    // Exercise the browser validation boundary, rather than inventing our own error.
    expect(()=>Reflect.apply(f.host.queueMicrotask,f.host,[null])).toThrow('native invalid callback');
  });
  it('preserves callback errors even when diagnostics fail',()=>{
    const f=fixture(),error=Error('game error');
    release=installMicrotaskWorkProbe(()=>{throw Error('telemetry');},()=>true,f.host,f.clock);
    f.host.queueMicrotask(()=>{throw error;});expect(()=>f.jobs.shift()!()).toThrow(error);
  });
  it('runs disabled callbacks and pending jobs after uninstall without measuring them',()=>{
    const f=fixture();let on=false,runs=0;
    release=installMicrotaskWorkProbe((...row)=>f.rows.push(row),()=>on,f.host,f.clock);
    f.host.queueMicrotask(()=>{runs++;});f.jobs.shift()!();on=true;
    f.host.queueMicrotask(()=>{runs++;});release();f.jobs.shift()!();
    expect(runs).toBe(2);expect(f.rows).toEqual([]);
  });
  it('does not clobber another installer or claim calls using a cached native reference',()=>{
    const f=fixture(),native=f.host.queueMicrotask;
    release=installMicrotaskWorkProbe((...row)=>f.rows.push(row),()=>true,f.host,f.clock);
    native(()=>f.tick(9));f.jobs.shift()!();expect(f.rows).toEqual([]);
    const other=()=>{};f.host.queueMicrotask=other;release();expect(f.host.queueMicrotask).toBe(other);
  });
  it('leaves unavailable and readonly hosts alone',()=>{
    const missing={queueMicrotask:undefined} as unknown as Pick<Window,'queueMicrotask'>;
    expect(()=>installMicrotaskWorkProbe(()=>{},()=>true,missing)()).not.toThrow();
    const readonly=Object.freeze({queueMicrotask(){}});
    expect(()=>installMicrotaskWorkProbe(()=>{},()=>true,readonly)()).not.toThrow();
  });
  it('retains chained order and native callback receiver/values, and reports bookkeeping separately',()=>{
    const f=fixture(),order:number[]=[],costs:number[]=[],receiver={native:true};
    release=installMicrotaskWorkProbe((...row)=>f.rows.push(row),()=>true,f.host,f.clock,ms=>costs.push(ms));
    f.host.queueMicrotask(function(this:unknown,...args:unknown[]){expect(this).toBe(receiver);expect(args[0]).toBe(7);order.push(1);f.host.queueMicrotask(()=>{order.push(3);});});
    f.host.queueMicrotask(()=>{order.push(2);});
    while(f.jobs.length)Reflect.apply(f.jobs.shift()!,receiver,[7]);
    expect(order).toEqual([1,2,3]);expect(f.rows).toHaveLength(3);expect(costs).toHaveLength(6);
  });
});
