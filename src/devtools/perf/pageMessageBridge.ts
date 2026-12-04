/**
 * Keeps message and microtask hooks installed before React caches native APIs.
 * The early entry imports this bridge and the small existing callback hooks;
 * renderer, scene and overlay code remain lazy. No clocks or reports run until
 * the full tracker connects an enabled sink. Existing handlers are not replayed.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 19:54:01
 * Dependents: devtools/perf/earlyPageWork.ts, devtools/perf/rendererProbe.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {installMessageWorkProbe} from './pageWorkProbe';
import {installMicrotaskWorkProbe} from './timerWorkProbe';

export interface PageMessageSink {
  enabled: () => boolean;
  report: (name: string, start: number, end: number) => void;
  overhead?: (ms: number) => void;
}

/** A separate factory lets tests use native-style ports without patching the
 * test runner's scheduler. Hooks live for the document; bypass changes the sink,
 * not native listener delivery or callback registration order. */
export function createPageMessageBridge(install: (
  report: PageMessageSink['report'], enabled: () => boolean, overhead: (ms: number) => void,
) => unknown = (report,enabled)=>installMessageWorkProbe(report,enabled)) {
  let installed = false;
  let current: {sink: PageMessageSink} | null = null;
  const enabled = () => {
    try {return current?.sink.enabled() ?? false;} catch {return false;}
  };
  function start(): boolean {
    if (installed) return true;
    try {
      install((name,start,end)=>{
        // A bypass or disconnect during a callback must not publish its end.
        if (!enabled()) return;
        try {current?.sink.report(name,start,end);} catch { /* Diagnostics only. */ }
      },enabled,ms=>{
        if(!enabled())return;
        try{current?.sink.overhead?.(ms);}catch{/* Diagnostics only. */}
      });
      installed = true;
      return true;
    } catch {return false;} // Unsupported instrumentation cannot block game startup.
  }
  function connect(sink: PageMessageSink): () => void {
    start();
    const slot={sink};
    current=slot;
    return ()=>{if(current===slot)current=null;};
  }
  return {start,connect};
}

const bridge=createPageMessageBridge();
export const startPageMessageWork = bridge.start;
export const connectPageMessageWork = bridge.connect;

// Reuse the same lazy-owner contract for the cached queue function. Promise and
// await scheduling stay native; only explicit queueMicrotask callbacks are timed.
const microtasks=createPageMessageBridge((report,enabled,overhead)=>
  installMicrotaskWorkProbe(report,enabled,window,()=>performance.now(),overhead));
export const startPageMicrotaskWork = microtasks.start;
export const connectPageMicrotaskWork = microtasks.connect;
