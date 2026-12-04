import { afterEach, describe, expect, it, vi } from 'vitest';
import { installInputWorkProbe, readInputTiming } from '../inputWorkProbe';
import { FrameAttribution } from '../frameAttribution';

let feed: (entries: unknown[]) => void;
let release: (() => void) | undefined;
const observe = vi.fn();
const disconnect = vi.fn();
class Observer {
  static supportedEntryTypes = ['event'];
  constructor(callback: (list: { getEntries(): unknown[] }) => void) { feed = entries => callback({ getEntries: () => entries }); }
  observe = observe;
  disconnect = disconnect;
}
const ctor = Observer as unknown as typeof PerformanceObserver;
const event = (changes = {}) => ({ name: 'click', startTime: 90, duration: 80, processingStart: 110, processingEnd: 140, ...changes });
afterEach(() => { release?.(); release = undefined; vi.restoreAllMocks(); observe.mockReset(); disconnect.mockReset(); });

describe('passive input work coverage', () => {
  it('accounts dispatch only and removes overlap with rendering, leaving queue/presentation unclaimed', () => {
    const timeline = new FrameAttribution(); timeline.recordFrame(100,150); timeline.recordCallback(120,130);
    release = installInputWorkProbe((name,start,end) => timeline.recordWork(name,start,end,'event'), () => true, ctor);
    feed([event()]);
    expect(observe).toHaveBeenCalledWith({ type: 'event', durationThreshold: 16, buffered: false });
    const a = timeline.read(150)!;
    expect(a.callbackMs).toBe(10); expect(a.outsideScriptMs).toBe(20); expect(a.unknownMs).toBe(20);
    expect(a.sources).toEqual([{ name: 'Input click dispatch', ms: 20, source: 'event' }]);
    expect(readInputTiming(150)).toEqual({ coverage:'event-timing-16ms', events:[{
      name:'Input click dispatch', atMs:140, processingMs:30, queueMs:20, presentationTailMs:30,
    }] });
  });
  it('keeps zero-duration dispatch as context and rejects malformed browser intervals', () => {
    const report = vi.fn(); release = installInputWorkProbe(report, () => true, ctor);
    feed([event({processingEnd:110}), event({processingStart:NaN}), event({processingEnd:100}), event({startTime:-1})]);
    expect(report).not.toHaveBeenCalled(); expect(readInputTiming(150).events).toHaveLength(1);
    expect(readInputTiming(5200).events).toEqual([]);
  });
  it('does no work while measurement is bypassed and clears context on release', () => {
    let enabled = true; const report = vi.fn(); release = installInputWorkProbe(report, () => enabled, ctor);
    enabled = false; feed([event()]); expect(report).not.toHaveBeenCalled();
    expect(readInputTiming(150).events).toEqual([]); release(); release = undefined;
    expect(disconnect).toHaveBeenCalledOnce(); expect(readInputTiming(150).coverage).toBe('not-observing');
  });
  it('reports unavailable support or rejected observation without breaking the application', () => {
    class Unsupported extends Observer { static supportedEntryTypes: string[] = []; }
    release = installInputWorkProbe(vi.fn(), () => true, Unsupported as unknown as typeof PerformanceObserver);
    expect(readInputTiming().coverage).toBe('unavailable'); expect(observe).not.toHaveBeenCalled(); release();
    observe.mockImplementation(() => { throw Error('denied'); });
    release = installInputWorkProbe(vi.fn(), () => true, ctor);
    expect(readInputTiming().coverage).toBe('unavailable'); expect(disconnect).toHaveBeenCalled();
  });
  it('bounds retained evidence, copies it, and isolates a failing report callback', () => {
    release = installInputWorkProbe(() => { throw Error('report failed'); }, () => true, ctor);
    expect(() => feed([event()])).not.toThrow();
    const reading = readInputTiming(150); reading.events[0].name = 'mutated';
    expect(readInputTiming(150).events[0].name).toBe('Input click dispatch');
    for (let i=0;i<90;i++) feed([event({processingStart:110+i,processingEnd:140+i})]);
    expect(readInputTiming(250).events).toHaveLength(3);
  });
  it('keeps a meaningful click ahead of later zero-work pointer entries', () => {
    release = installInputWorkProbe(vi.fn(), () => true, ctor);
    feed([event(), ...Array.from({length:8},(_,i) => event({name:'mouseenter',processingStart:150+i,processingEnd:150+i}))]);
    expect(readInputTiming(200).events[0]).toMatchObject({name:'Input click dispatch',processingMs:30});
  });
});
