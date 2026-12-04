/** Optional committed React render durations. These page-wide subtree clocks
 * can overlap, omit commit/effects and discarded work, and never fill frame gaps.
 * The opt-in is fixed at document startup so toggling measurement cannot remount
 * game components or silently enable the profiler's additional render overhead. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 23:16:10
 * Dependents: components/World3D/World3DScene.tsx, devtools/perf/PerfOverlay.tsx, devtools/perf/perfSession.ts, devtools/perf/slowFrameDiagnosis.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React from 'react';
import { isPerfMeasurementEnabled } from './perfControl';

export const REACT_RENDER_PROFILING_REQUESTED = import.meta.env.DEV && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('perfReact') === '1';
// Fixed child scopes identify costly scene branches without changing their cadence.
// The parent and children overlap; keep them separate rather than subtracting totals.
const SCOPES = ['app-root', 'world3d-scene', 'performance-panel',
  'world3d-interiors', 'world3d-chunks', 'world3d-vegetation', 'world3d-agents', 'world3d-props'] as const;
type Scope = typeof SCOPES[number];
type Phase = 'mount' | 'update' | 'nested-update';
type Sample = { scope: Scope; phase: Phase; ms: number; startMs: number; commitMs: number };
export interface ReactRenderReading {
  status: 'off' | 'bypassed' | 'waiting' | 'recorded';
  windowMs: number;
  rows: { scope: Scope; commits: number; totalMs: number; meanMs: number; maxMs: number;
    mountMs: number; updateMs: number; nestedUpdateMs: number; lastStartMs: number; lastCommitMs: number }[];
}

/** Fixed scope names and a bounded ring avoid per-component telemetry growth. */
export class ReactRenderCollector {
  private samples: Sample[] = [];
  constructor(private readonly requested: boolean, private readonly enabled = isPerfMeasurementEnabled) {}
  record(id: string, phase: Phase, ms: number, _baseMs: number, startMs: number, commitMs: number): void {
    if (!this.requested || !this.enabled() || !SCOPES.includes(id as Scope)
      || !['mount','update','nested-update'].includes(phase)
      || ![ms,startMs,commitMs].every(Number.isFinite) || ms<0 || startMs<0 || commitMs<startMs) return;
    this.samples.push({scope:id as Scope,phase,ms,startMs,commitMs});
    if (this.samples.length>256) this.samples.splice(0,this.samples.length-256);
  }
  read(now: number): ReactRenderReading {
    const status = !this.requested ? 'off' : !this.enabled() ? 'bypassed' : 'waiting';
    if (status!=='waiting') return {status,windowMs:10000,rows:[]};
    const current=this.samples.filter(sample=>sample.commitMs<=now && now-sample.commitMs<=10000);
    const rows: ReactRenderReading['rows'] = [];
    for (const scope of SCOPES) {
      const samples=current.filter(sample=>sample.scope===scope);
      if (!samples.length) continue;
      const totalMs=samples.reduce((sum,sample)=>sum+sample.ms,0);
      const last=samples.reduce((a,b)=>a.commitMs>b.commitMs?a:b);
      const phaseMs=(phase:Phase)=>samples.filter(sample=>sample.phase===phase).reduce((sum,sample)=>sum+sample.ms,0);
      rows.push({scope,commits:samples.length,totalMs,meanMs:totalMs/samples.length,
        maxMs:Math.max(...samples.map(sample=>sample.ms)),mountMs:phaseMs('mount'),updateMs:phaseMs('update'),
        nestedUpdateMs:phaseMs('nested-update'),lastStartMs:last.startMs,lastCommitMs:last.commitMs});
    }
    return {status:rows.length?'recorded':'waiting',windowMs:10000,rows};
  }
}
const collector=new ReactRenderCollector(REACT_RENDER_PROFILING_REQUESTED);
export const recordReactRender: React.ProfilerOnRenderCallback = (...args) => {
  try { collector.record(...args); } catch { /* Diagnostic collection cannot break a commit. */ }
};
export const readReactRender = (now: number): ReactRenderReading => collector.read(now);

/** No DOM/Three object, state or effect. The default path returns the same
 * children; only the explicit reload opt-in inserts React's profiling boundary. */
export function ReactRenderBoundary({id,children}: {id:Scope;children:React.ReactNode}) {
  return REACT_RENDER_PROFILING_REQUESTED
    ? <React.Profiler id={id} onRender={recordReactRender}>{children}</React.Profiler> : children;
}

export function reactRenderLines(reading:ReactRenderReading):string[] {
  if (reading.status==='off') return [];
  if (reading.status==='bypassed') return ['React subtree profiling collection bypassed; profiling boundaries remain mounted. Reload without perfReact for an overhead comparison; no current render-duration reading.'];
  if (!reading.rows.length) return ['React subtree profiling requested; no committed render observations yet (normal production builds may not support profiling).'];
  return ['React subtree durations: page-wide, up to10 s / at most256 observations; a bounded sample of committed render work. Scopes may overlap; commit/effects, discarded work and waiting are excluded. Not additive to frame accounting.',
    ...reading.rows.map(row=>`React ${row.scope}: ${row.totalMs.toFixed(1)} ms / ${row.commits} commit${row.commits===1?'':'s'}; mean ${row.meanMs.toFixed(1)}, max ${row.maxMs.toFixed(1)} ms; mount ${row.mountMs.toFixed(1)}, update ${row.updateMs.toFixed(1)}, nested-update ${row.nestedUpdateMs.toFixed(1)} ms; last start @${row.lastStartMs.toFixed(1)}, commit @${row.lastCommitMs.toFixed(1)} page ms. Start-to-commit is not CPU duration.`)];
}
