/** Samples are contextual instants, not a way to erase unknown frame time.
 * Pin malformed/cyclic traces, clock bounds and sampler stop/failure behavior. */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {captureJsProfile, jsProfileLines, readJsProfile, summarizeJsProfile, type JsProfileTrace} from '../jsSelfProfile';

const trace = (): JsProfileTrace => ({resources:['http://localhost/code.ts?secret=hidden'],
  frames:[{name:'promiseContinuation',resourceId:0,line:12,column:4}],
  stacks:[{frameId:0}],samples:[{timestamp:12,stackId:0},{timestamp:14},{timestamp:16,stackId:0}]});

describe('sampled stacks correlated to uncovered intervals',()=>{
  it('counts overlapping gap samples once, excludes covered instants and never derives CPU duration',()=>{
    const reading=summarizeJsProfile('surface',trace(),[{startMs:10,endMs:15},{startMs:11,endMs:15}],0,20,4);
    expect(reading).toMatchObject({samples:3,gapSamples:2,missingStackSamples:1});
    expect(reading.stacks).toEqual([{name:'promiseContinuation @http://localhost/code.ts:12:4',samples:1}]);
    const report=jsProfileLines(reading).join('\n');
    expect(report).toContain('Unsampled intervals remain unresolved');
    expect(report).toContain('not CPU duration');expect(report).not.toContain('secret');
  });
  it('rejects invalid and out-of-window clocks, malformed stacks and cycles without hanging',()=>{
    const input=trace();input.stacks[0].parentId=0;
    input.samples=[{timestamp:NaN},{timestamp:-1},{timestamp:20},{timestamp:12,stackId:99},{timestamp:13,stackId:0}];
    const reading=summarizeJsProfile('surface',input,[{startMs:NaN,endMs:19},{startMs:10,endMs:15}],0,20,4);
    expect(reading).toMatchObject({samples:2,gapSamples:2,missingStackSamples:1});
    expect(reading.stacks[0].samples).toBe(1);
  });
  it('bounds sample, stack-group and gap processing',()=>{
    const input=trace();input.samples=Array.from({length:2000},()=>({timestamp:12,stackId:0}));
    const reading=summarizeJsProfile('surface',input,Array.from({length:2000},(_,i)=>({startMs:i/1000,endMs:15})),0,20,4);
    expect(reading.samples).toBe(512);expect(reading.gapSamples).toBe(512);expect(reading.observedGaps).toBe(128);
  });
});

describe('bounded sampler lifecycle',()=>{
  beforeEach(()=>vi.useFakeTimers({toFake:['setTimeout','clearTimeout','setInterval','clearInterval','performance']}));
  afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
  function install(stop: () => Promise<JsProfileTrace> = async()=>trace()) {
    const instances: FakeProfiler[]=[];
    class FakeProfiler extends EventTarget {
      sampleInterval=8;stopped=false;
      constructor(readonly options:unknown){super();instances.push(this);}
      stop=vi.fn(()=>{this.stopped=true;return stop();});
    }
    vi.stubGlobal('Profiler',FakeProfiler);return instances;
  }
  it('starts only on request, stops once, owns returned readings and expires by surface/time',async()=>{
    const instances=install();expect(instances).toHaveLength(0);
    const done=captureJsProfile('one',()=>[{startMs:10,endMs:15}]);
    expect(instances[0].options).toEqual({sampleInterval:4,maxBufferSize:512});
    const duplicate=captureJsProfile('two',()=>[]);await duplicate;expect(instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);await done;
    expect(instances[0].stop).toHaveBeenCalledTimes(1);
    expect(readJsProfile('one')?.intervalMs).toBe(8);
    expect(readJsProfile('two')).toBeUndefined();
    const copy=readJsProfile('one')!;copy.stacks.push({name:'foreign',samples:100});
    expect(readJsProfile('one')?.stacks.some(row=>row.name==='foreign')).toBe(false);
    await vi.advanceTimersByTimeAsync(30_001);expect(readJsProfile('one')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('stops on buffer full and clears the deadline and collection timer',async()=>{
    const instances=install();const done=captureJsProfile('full',()=>[]);
    instances[0].dispatchEvent(new Event('samplebufferfull'));await done;
    expect(instances[0].stop).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
  });
  it('reports a missing API or rejected policy instead of pretending empty samples are idle',async()=>{
    vi.stubGlobal('Profiler',undefined);await captureJsProfile('missing',()=>[]);
    expect(readJsProfile('missing')?.reason).toContain('no Profiler');
    vi.stubGlobal('Profiler',class{constructor(){throw new DOMException('Policy not enabled','NotAllowedError');}});
    await captureJsProfile('policy',()=>[]);
    expect(readJsProfile('policy')?.reason).toContain('NotAllowedError');
  });
  it('bounds an unresolved stop and rejects a late trace',async()=>{
    let finish!:(value:JsProfileTrace)=>void;
    const instances=install(()=>new Promise(resolve=>{finish=resolve;}));
    const done=captureJsProfile('timeout',()=>[]);
    await vi.advanceTimersByTimeAsync(1250);await done;
    expect(instances[0].stopped).toBe(true);
    expect(readJsProfile('timeout')?.reason).toContain('250 ms');
    finish(trace());await Promise.resolve();
    expect(readJsProfile('timeout')?.status).toBe('unavailable');expect(vi.getTimerCount()).toBe(0);
  });
  it('reports malformed browser results without rejecting or leaving capture running',async()=>{
    install(async()=>null as unknown as JsProfileTrace);
    const done=captureJsProfile('invalid',()=>[]);await vi.advanceTimersByTimeAsync(1000);await done;
    expect(readJsProfile('invalid')?.reason).toContain('invalid trace');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not let a timed-out old trace overwrite a new capture',async()=>{
    let finish!:(value:JsProfileTrace)=>void;
    install(()=>new Promise(resolve=>{finish=resolve;}));
    const old=captureJsProfile('old',()=>[]);await vi.advanceTimersByTimeAsync(1250);await old;
    install();const current=captureJsProfile('current',()=>[]);
    finish(trace());await Promise.resolve();
    expect(readJsProfile('current')?.status).toBe('sampling');
    await vi.advanceTimersByTimeAsync(1000);await current;
    expect(readJsProfile('current')?.status).toBe('complete');
  });
});
