/** Thin diagnostic bridge: names synchronous application work without importing
 * the lazy renderer/overlay bundle into the first page. It has no buffer, timer,
 * state subscription or React dependency. An installed tracker connects its own
 * existing operation timeline; unconnected/bypassed application calls are no-ops.
 * These intervals exclude descendant component rendering, commits and effects. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 03:30:24
 * Dependents: App.tsx, devtools/perf/rendererProbe.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface NamedWorkSink {
  enabled: () => boolean;
  report: (name: string, start: number, end: number) => void;
  clock?: () => number;
  overhead?: (ms: number) => void;
}
interface Slot { sink: NamedWorkSink; clock: () => number }
export interface NamedWorkToken { readonly name: string; readonly start: number; readonly slot: Slot; ended: boolean }
let current: Slot | null = null;
export function connectNamedWork(sink: NamedWorkSink): () => void {
  const slot={sink,clock:sink.clock??(()=>performance.now())};current=slot;
  return ()=>{if(current===slot)current=null;};
}
export function beginNamedWork(name: string): NamedWorkToken | null {
  const slot=current;
  try {
    if(!slot||!slot.sink.enabled())return null;
    const bookkeeping=slot.clock();
    // Fixed call-site names identify actual work; no stacks or retained samples.
    const token={name:name.slice(0,160),start:0,slot,ended:false};
    try{slot.sink.overhead?.(slot.clock()-bookkeeping);}catch{/* Diagnostics only. */}
    token.start=slot.clock();
    if(!Number.isFinite(token.start))return null;
    return token;
  }catch{return null;}
}
export function endNamedWork(token: NamedWorkToken | null): void {
  if(!token||token.ended)return;
  token.ended=true;
  try {
    const slot=token.slot;
    if(current!==slot||!slot.sink.enabled())return;
    const end=slot.clock();
    if(!Number.isFinite(end)||end<token.start)return;
    try{slot.sink.report(token.name,token.start,end);}finally{
      try{slot.sink.overhead?.(slot.clock()-end);}catch{/* Diagnostics only. */}
    }
  }catch{/* Measurement must never change the application's return or exception. */}
}
/** For ordinary synchronous functions only. Hooks stay direct calls with a
 * begin/end pair; Promise completion is never timed as synchronous execution. */
export function measureNamedWork<T>(name: string, work: () => T): T {
  const token=beginNamedWork(name);
  try{return work();}finally{endNamedWork(token);}
}
