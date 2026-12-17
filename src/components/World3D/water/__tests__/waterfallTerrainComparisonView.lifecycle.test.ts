import { Group } from 'three/webgpu';
import { afterEach, expect, it, vi } from 'vitest';
import { liveWorkerCount } from '@/workers/workerClient';
import type { TerrainComparisonWorkerRequest } from '@/systems/world3d/river/waterfallTerrainComparisons';
import { WaterfallTerrainComparisonView } from '../waterfallTerrainComparisonView';

vi.mock('../waterfallAttachedFilmView', async () => {
  const { Group } = await import('three/webgpu');
  return { WaterfallAttachedFilmView: class {
    mesh = new Group();
    dispose() {}
  }};
});

const reply = (requestId: number, physicalTime: number) => ({
  type: 'snapshot', requestId, snapshots: [],
  reading: { physicalTime, running: false, failure: null },
});
const views: WaterfallTerrainComparisonView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.dispose();
  expect(liveWorkerCount()).toBe(0);
  history.replaceState(null, '', location.pathname);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(query='?comparisonLayout=legacy') {
  history.replaceState(null, '', location.pathname + query);
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage: ((event: {data: unknown}) => void) | null = null;
    onerror: ((event: {message: string}) => void) | null = null;
    onmessageerror: ((event: {message: string}) => void) | null = null;
    posts: TerrainComparisonWorkerRequest[] = [];
    terminations = 0;
    constructor(public url: URL) { workers.push(this); }
    postMessage(data: TerrainComparisonWorkerRequest) { this.posts.push(data); }
    terminate() { this.terminations++; }
    snapshot(id: number, time=1) { this.onmessage?.({data:reply(id,time)}); }
    crash() { this.onerror?.({message:'fixture crash'}); }
  }
  vi.stubGlobal('Worker',FakeWorker);
  // Only geometry/rendering is replaced. Lifecycle and worker callbacks are the real view.
  const geometryMethods = WaterfallTerrainComparisonView.prototype as unknown as {
    initializeTerrain(): void; syncLiquid(): void; apply(data: unknown): void;
  };
  vi.spyOn(geometryMethods,'initializeTerrain').mockImplementation(() => {});
  vi.spyOn(geometryMethods,'syncLiquid').mockImplementation(() => {});
  const apply = vi.spyOn(geometryMethods,'apply').mockImplementation(() => {});
  const notify=vi.fn();
  const view=new WaterfallTerrainComparisonView(()=>0,notify,{} as never,{} as never);
  views.push(view);
  expect(view.group).toBeInstanceOf(Group);
  return {view,workers,notify,apply};
}

it('uses no optional worker in the ordinary integrated comparison', () => {
  const {view,workers}=fixture('');
  view.open(true);view.tick();view.open(false);
  expect(workers).toHaveLength(0);
});

it('pauses and retains the same healthy optional worker on close and reopen', () => {
  const {view,workers}=fixture();
  view.open(true);view.tick();
  const worker=workers[0];
  expect(worker.url.pathname).toContain('waterfallTerrainComparisons.worker.ts');
  expect(worker.posts).toEqual([{type:'reset',requestId:1}]);
  worker.snapshot(1);
  view.open(false);view.tick();view.open(true);view.tick();
  expect(worker.posts.at(-1)).toEqual({type:'running',running:false,requestId:2});
  expect(workers).toHaveLength(1);
  expect(worker.terminations).toBe(0);
  expect(view.state().reading?.physicalTime).toBe(1);
});

it.each(['reopen','reset'])('keeps accepted water across crash, then explicitly recovers by %s', operation => {
  const {view,workers,notify}=fixture();
  view.open(true);view.tick();
  const retired=workers[0], late=retired.onmessage!, lateError=retired.onerror!;
  retired.snapshot(1);retired.crash();
  expect(retired.terminations).toBe(1);
  expect(retired.onmessage).toBeNull();
  expect(view.state()).toMatchObject({error:'fixture crash',reading:{physicalTime:1}});
  const calls=notify.mock.calls.length;
  view.tick();late({data:reply(1,99)});lateError({message:'retired'});
  expect(notify).toHaveBeenCalledTimes(calls);
  expect(workers).toHaveLength(1);
  if (operation==='reopen') { view.open(false);view.open(true); } else view.reset();
  view.tick();
  expect(workers).toHaveLength(2);
  expect(liveWorkerCount()).toBe(1);
  expect(workers[1].posts).toEqual([{type:'reset',requestId:2}]);
  workers[1].snapshot(1,99); // Obsolete request on even the live generation.
  expect(view.state().reading?.physicalTime).toBe(1);
  workers[1].snapshot(2,2);
  expect(view.state()).toMatchObject({error:null,reading:{physicalTime:2}});
  expect(retired.terminations).toBe(1);
});

it('detaches all retired callbacks on real view disposal', () => {
  const {view,workers,notify,apply}=fixture();
  view.open(true);view.tick();
  const worker=workers[0],late=worker.onmessage!,lateError=worker.onerror!,lateDecode=worker.onmessageerror!;
  view.dispose();views.pop();
  expect(worker.terminations).toBe(1);
  expect(liveWorkerCount()).toBe(0);
  const count=notify.mock.calls.length;
  late({data:reply(1,99)});lateError({message:'late'});lateDecode({message:'late decode'});
  expect(notify).toHaveBeenCalledTimes(count);
  expect(apply).not.toHaveBeenCalled();
});
