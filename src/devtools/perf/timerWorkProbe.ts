/**
 * Covers short timer callbacks that browser long-frame reports omit. Only the
 * callback's actual execution is timed: timer delay is never called CPU work.
 * Native handles, cancellation, arguments, receiver and exception behavior stay intact.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 19:54:01
 * Dependents: devtools/perf/pageMessageBridge.ts, devtools/perf/rendererProbe.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

type TimerHost = Pick<Window, 'setTimeout' | 'setInterval'>;
export function installTimerWorkProbe(
  report: (name: string, start: number, end: number) => void,
  enabled: () => boolean,
  host: TimerHost = window,
  clock = () => performance.now(),
): () => void {
  const names = new WeakMap<Function, string>();
  const releases: (() => void)[] = [];
  for (const method of ['setTimeout', 'setInterval'] as const) {
    const native = host[method];
    const wrapped: Window['setTimeout'] = function (handler: TimerHandler, delay?: number, ...args: unknown[]) {
      if (typeof handler !== 'function') return native.call(host, handler, delay, ...args);
      let name = names.get(handler);
      if (!name) {
        // Resolve source once per function, outside its execution measurement.
        const source = new Error().stack?.split('\n').find(line => /https?:\/\//.test(line) && !line.includes('timerWorkProbe'));
        const file = source?.match(/https?:\/\/[^\s)]+/)?.[0].split('/').pop()?.replace(/\?.*?(?=:\d|$)/, '');
        name = `${handler.name || 'anonymous'}${file ? ` in ${file}` : ' (source unavailable)'}`;
        names.set(handler, name);
      }
      const label = `${method}: ${name}`;
      return native.call(host, function (this: unknown, ...values: unknown[]) {
        if (!enabled()) return handler.apply(this, values);
        const start = clock();
        try { return handler.apply(this, values); }
        finally {
          const end = clock();
          try { report(label, start, end); } catch { /* Only diagnostics failed. */ }
        }
      }, delay, ...args);
    };
    host[method] = wrapped;
    releases.push(() => { if (host[method] === wrapped) host[method] = native; });
  }
  return () => releases.reverse().forEach(release => release());
}

/** Covers explicit queued callbacks below browser long-frame thresholds.
 * Only execution is measured. Promise/await continuations and pre-cached native
 * references remain outside this probe; no Promise prototype is changed. */
type MicrotaskHost = Pick<Window, 'queueMicrotask'>;
export function installMicrotaskWorkProbe(
  report: (name: string, start: number, end: number) => void,
  enabled: () => boolean,
  host: MicrotaskHost = window,
  clock: () => number = () => performance.now(),
  overhead: (ms: number) => void = () => {},
): () => void {
  const native=host.queueMicrotask;
  if(typeof native!=='function')return ()=>{};
  let active=true;
  const names=new WeakMap<Function, string>();
  function wrapped(callback: VoidFunction): void {
    // Delegate invalid inputs to the host so its validation and exception stay native.
    if(typeof callback!=='function')return native.call(host,callback);
    // The early hook can be cached before the tracker connects. Bypassed
    // registration and delivery must not run diagnostic clocks or getters.
    const bookkeeping=active&&enabled()?clock():null;
    let name=names.get(callback);
    if(!name){
      let observed='anonymous';
      try{const value=Object.getOwnPropertyDescriptor(callback,'name')?.value;if(typeof value==='string'&&value)observed=value.slice(0,100);}catch{/* Metadata must not change scheduling. */}
      const source=bookkeeping===null?undefined:new Error().stack?.split('\n').find(line=>/https?:\/\//.test(line)&&!line.includes('timerWorkProbe')&&!line.includes('pageMessageBridge'));
      const file=source?.match(/https?:\/\/[^\s)]+/)?.[0].split('/').pop()?.replace(/\?.*?(?=:\d|$)/,'');
      name='queueMicrotask: '+observed+(file?' in '+file:' (source unavailable)');names.set(callback,name);
    }
    const result=native.call(host,function(this: unknown, ...args: unknown[]){
      if(!active||!enabled())return Reflect.apply(callback,this,args);
      const start=clock();
      try{return Reflect.apply(callback,this,args);}
      finally{
        const end=clock();
        try{report(name,start,end);}catch{/* Diagnostics cannot change a callback outcome. */}
        try{overhead(clock()-end);}catch{/* Diagnostics only. */}
      }
    });
    if(bookkeeping!==null)try{overhead(clock()-bookkeeping);}catch{/* Diagnostics only. */}
    return result;
  }
  try{host.queueMicrotask=wrapped;}catch{return ()=>{};}
  if(host.queueMicrotask!==wrapped)return ()=>{};
  return ()=>{active=false;if(host.queueMicrotask===wrapped)host.queueMicrotask=native;};
}
