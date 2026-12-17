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

interface RecentTimerExec {
  start: number;
  end: number;
  label: string;
}

const RECENT_TIMER_CAP = 64;
const recentTimerExecs: RecentTimerExec[] = [];

function recordRecentTimerExec(start: number, end: number, label: string): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
  recentTimerExecs.push({ start, end, label });
  if (recentTimerExecs.length > RECENT_TIMER_CAP) recentTimerExecs.shift();
}

/**
 * Resolves the wrapped user callback label for a Chrome Long Animation Frame
 * script whose `sourceURL` stopped at `timerWorkProbe.ts` (for example when
 * Promise microtasks drained inside the same timer macrotask).
 */
export function resolveTimerWrapperLabel(startMs: number, endMs: number): string | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const winStart = startMs - 2;
  const winEnd = endMs + 2;
  let best: RecentTimerExec | null = null;
  let bestOverlap = 0;
  for (let i = recentTimerExecs.length - 1; i >= 0; i--) {
    const entry = recentTimerExecs[i];
    const overlap = Math.min(entry.end, winEnd) - Math.max(entry.start, winStart);
    if (overlap <= 0) continue;
    if (overlap > bestOverlap || (overlap === bestOverlap && (!best || entry.start > best.start))) {
      best = entry;
      bestOverlap = overlap;
    }
  }
  return best?.label ?? null;
}

export function clearRecentTimerWrappersForTests(): void {
  recentTimerExecs.length = 0;
}

/**
 * Extracts `filename:line` (stripping query params such as `?t=...`) from a JS
 * stack trace, preferring application `/src/` frames over Vite dependency chunks
 * so timer work points straight to the game file that scheduled it.
 */
export function extractTimerSource(stack: string | undefined): string | null {
  if (!stack) return null;
  const frames = stack
    .split('\n')
    .filter((line) => /https?:\/\//.test(line) && !line.includes('timerWorkProbe') && !line.includes('pageMessageBridge'));
  const picked = frames.find((line) => line.includes('/src/')) ?? frames[0];
  if (!picked) return null;
  const rawUrl = picked.match(/https?:\/\/[^\s)]+/)?.[0];
  if (!rawUrl) return null;
  const tail = rawUrl.split('/').pop()?.replace(/\?[^:]*/, '') ?? '';
  if (!tail) return null;
  return tail.match(/^([^:]+:\d+)/)?.[1] ?? tail;
}

export function installTimerWorkProbe(
  report: (name: string, start: number, end: number) => void,
  enabled: () => boolean,
  host: TimerHost = window,
  clock = () => performance.now(),
): () => void {
  const names = new WeakMap<object, string>();
  const releases: (() => void)[] = [];
  for (const method of ['setTimeout', 'setInterval'] as const) {
    const native = host[method];
    const wrapped: Window['setTimeout'] = function (handler: TimerHandler, delay?: number, ...args: unknown[]) {
      if (typeof handler !== 'function') return native.call(host, handler, delay, ...args);
      let name = names.get(handler);
      if (!name) {
        // Resolve source once per function, outside its execution measurement.
        const file = extractTimerSource(new Error().stack);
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
          recordRecentTimerExec(start, end, label);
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
  const names=new WeakMap<object, string>();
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
      const file = bookkeeping === null ? null : extractTimerSource(new Error().stack);
      name = 'queueMicrotask: ' + observed + (file ? ' in ' + file : ' (source unavailable)'); names.set(callback, name);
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
