/** Owns one mounted Skip Stones simulation. A failed worker cannot transparently
 * respawn because the replacement would not own the original sea state. */
import { createWorkerClient, type WorkerFactory } from '@/workers/workerClient';
import type { CascadeParams } from './oceanConfig';
import type { SkipRun, SkipThrow } from './oceanSkipMath';

type Init = { readonly type: 'init'; readonly cascades: CascadeParams[]; readonly seed: number; readonly n: number };
type Request = Init | { type: 'throw'; id: number; throw: SkipThrow };
type Ready = { type: 'ready'; label: string; modes: number; varianceKept: number; buildMs: number };
type Reply = Ready | { type: 'run'; id: number; run: SkipRun; ms: number } | { type: 'error'; id: number; message: string };

export function createOceanSkipWorkerClient(factory: WorkerFactory, init: Init) {
  let stopped: Error | undefined;
  let initialized = false;
  let nextId = 1;
  let resolveReady!: (result: Ready) => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<Ready>((resolve,reject) => { resolveReady=resolve; rejectReady=reject; });
  const pending = new Map<number, { resolve: (run: SkipRun) => void; reject: (error: Error) => void }>();

  function stop(error: Error): void {
    if (stopped) return;
    stopped = error;
    worker.dispose();
    if (!initialized) rejectReady(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }

  const worker = createWorkerClient<Request, Reply>({
    factory, lazy: true,
    onError: message => stop(new Error(!initialized
      ? '[ocean] The skip worker did not start: ' + message : message)),
    onMessage: message => {
      if (message.type === 'ready') {
        if (!initialized) { initialized=true; resolveReady(message); }
        return;
      }
      if (message.type === 'error') {
        const error = new Error('[ocean] The skip worker failed: ' + message.message);
        if (message.id < 0) { stop(error); return; }
        const request = pending.get(message.id);
        pending.delete(message.id);
        request?.reject(error);
      } else {
        const request = pending.get(message.id);
        pending.delete(message.id);
        request?.resolve(message.run);
      }
    },
  });
  const send = (request: Request): void => {
    try { worker.post(request); }
    catch (error) { stop(error instanceof Error ? error : new Error(String(error))); }
  };
  send(init);

  return {
    ready,
    runThrow(throwSpec: SkipThrow): Promise<SkipRun> {
      if (stopped) return Promise.reject(stopped);
      if (!initialized) return Promise.reject(new Error('[ocean] The skip worker is not ready'));
      return new Promise((resolve,reject) => {
        const id=nextId++;
        pending.set(id,{resolve,reject});
        send({type:'throw',id,throw:throwSpec});
      });
    },
    dispose(): void { stop(new Error('[ocean] The skip view was closed')); },
  };
}
