/**
 * Collects a short, explicitly requested browser JS stack sample without CDP.
 * Samples inside observed uncovered intervals can identify code to investigate.
 * They are instants, not elapsed costs: no sample or missing stack proves idle
 * time, and this never subtracts anything from the matched frame timeline.
 * Normal pages do not enable or start the browser sampler.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 17:41:23
 * Dependents: devtools/perf/PerfOverlay.tsx, devtools/perf/perfSession.ts, devtools/perf/slowFrameDiagnosis.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface ProfileGap { startMs: number; endMs: number }
export interface JsProfileTrace {
  resources: string[];
  frames: {name: string; resourceId?: number; line?: number; column?: number}[];
  stacks: {frameId: number; parentId?: number}[];
  samples: {timestamp: number; stackId?: number}[];
}
interface BrowserProfiler extends EventTarget {
  readonly sampleInterval: number;
  readonly stopped: boolean;
  stop(): Promise<JsProfileTrace>;
}
type ProfilerConstructor = new (options: {sampleInterval: number; maxBufferSize: number}) => BrowserProfiler;
export interface JsProfileReading {
  surfaceId: string;
  status: 'sampling' | 'complete' | 'unavailable';
  startMs: number;
  endMs: number;
  intervalMs: number;
  samples: number;
  gapSamples: number;
  missingStackSamples: number;
  observedGaps: number;
  stacks: {name: string; samples: number}[];
  reason?: string;
}
export const JS_PROFILE_DURATION_MS = 1000;
export const JS_PROFILE_MAX_SAMPLES = 512;
/** Document policy lasts for this document even if game navigation edits its URL. */
export const JS_SAMPLING_REQUESTED = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('perfSampling') === '1';
const MAX_GAPS = 128;
const MAX_STACK_DEPTH = 32;
let latest: JsProfileReading | null = null;
let running = false;
let generation = 0;

/** Decode only bounded, valid stack links; browser data must not hang the HUD. */
function stackName(trace: JsProfileTrace, stackId: number | undefined): string | null {
  if (!Number.isInteger(stackId)) return null;
  const seen = new Set<number>();
  const names: string[] = [];
  let cursor = stackId;
  while (cursor !== undefined && Number.isInteger(cursor) && !seen.has(cursor) && names.length < MAX_STACK_DEPTH) {
    seen.add(cursor);
    const stack = trace.stacks[cursor];
    if (!stack) break;
    const frame = trace.frames[stack.frameId];
    if (!frame) break;
    const resource = frame.resourceId === undefined ? '' : trace.resources[frame.resourceId] ?? '';
    // Query strings are irrelevant to code identity and may contain private data.
    const file = resource.split(/[?#]/)[0].slice(-120);
    names.push((frame.name || '(anonymous)').slice(0, 100) + (file ? ' @'+file+':'+(frame.line ?? '?')+':'+(frame.column ?? '?') : ''));
    cursor = stack.parentId;
  }
  return names.length ? names.join(' ← ').slice(0, 600) : null;
}

/** Correlate actual sample timestamps, never sample-count × interval as CPU ms. */
export function summarizeJsProfile(surfaceId: string, trace: JsProfileTrace, gaps: readonly ProfileGap[], startMs: number, endMs: number, intervalMs: number): JsProfileReading {
  const validGaps = gaps.filter(g => Number.isFinite(g.startMs) && Number.isFinite(g.endMs) && g.endMs > g.startMs && g.endMs > startMs && g.startMs < endMs).slice(0, MAX_GAPS);
  const counts = new Map<string, number>();
  let samples = 0, gapSamples = 0, missingStackSamples = 0;
  for (const sample of trace.samples.slice(0, JS_PROFILE_MAX_SAMPLES)) {
    if (!Number.isFinite(sample.timestamp) || sample.timestamp < startMs || sample.timestamp >= endMs) continue;
    samples++;
    if (!validGaps.some(g => sample.timestamp >= g.startMs && sample.timestamp < g.endMs)) continue;
    gapSamples++;
    const name = stackName(trace, sample.stackId);
    if (name) counts.set(name, (counts.get(name) ?? 0)+1);
    else missingStackSamples++;
  }
  return {surfaceId, status:'complete', startMs, endMs, intervalMs, samples, gapSamples, missingStackSamples, observedGaps:validGaps.length,
    stacks:[...counts].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([name,samples])=>({name,samples}))};
}

/** Results expire; a previous diagnostic window cannot explain a later slowdown. */
export function readJsProfile(surfaceId: string, nowMs = performance.now()): JsProfileReading | undefined {
  if (!latest || latest.surfaceId !== surfaceId || nowMs < latest.startMs || nowMs-latest.endMs > 30_000) return undefined;
  return {...latest, stacks:latest.stacks.map(row=>({...row}))};
}

export function jsProfileLines(reading: JsProfileReading, compact = false): string[] {
  if (reading.status !== 'complete') return ['JS sampling '+(reading.status==='sampling'?'in progress':reading.status)+': '+(reading.reason ?? 'explicit bounded diagnostic run; not a baseline FPS measurement')];
  return [
    `Sampled JS @${reading.startMs.toFixed(1)}–${reading.endMs.toFixed(1)} ms: ${reading.samples} samples, actual interval ${reading.intervalMs} ms; ${reading.gapSamples} samples landed in ${reading.observedGaps} observed uncovered intervals (collection capped at ${MAX_GAPS}).`,
    ...reading.stacks.slice(0,compact ? 2 : 8).map(row=>`Uncovered-interval stack: ${row.samples} samples · ${compact ? row.name.slice(0,240) : row.name}`),
    ...(compact && reading.stacks.length>2 ? ['More sampled stacks in the full selectable performance report.'] : []),
    'Correlation uses the top-five uncovered holes observed per poll; late browser reports may revise that coverage. Top stack groups only; browser-served locations, without source-map translation. It is not a complete census of gap activity.',
    `Missing stacks inside gaps: ${reading.missingStackSamples}. Unsampled intervals remain unresolved. Stack samples are instants, not CPU duration or proof of a driver/presentation cause; diagnostic sampling changes overhead.`,
  ];
}

/** At most one 1 s / 512-sample run. Stop also on buffer full or page hiding.
 * A delayed main thread can delay the stop timer; actual elapsed time is shown.
 * A stop promise timeout leaves an explicit failure rather than hanging the UI.
 */
export async function captureJsProfile(surfaceId: string, readGaps: () => readonly ProfileGap[]): Promise<void> {
  if (running) return;
  const token = ++generation;
  const startMs = performance.now();
  latest = {surfaceId,status:'sampling',startMs,endMs:startMs,intervalMs:0,samples:0,gapSamples:0,missingStackSamples:0,observedGaps:0,stacks:[]};
  const unavailable = (reason: string) => { if(token===generation)latest = {...latest!,status:'unavailable',endMs:performance.now(),reason}; };
  const Constructor = (globalThis as typeof globalThis & {Profiler?: ProfilerConstructor}).Profiler;
  if (!Constructor) {unavailable('browser exposes no Profiler API');return;}
  let profiler: BrowserProfiler;
  try {profiler = new Constructor({sampleInterval:4,maxBufferSize:JS_PROFILE_MAX_SAMPLES});}
  catch (error) {unavailable(error instanceof Error ? error.name+': '+error.message : String(error));return;}
  running = true;
  const gaps: ProfileGap[] = [];
  const collect = () => {
    try {for (const gap of readGaps()) {
      if (gaps.length >= MAX_GAPS) break;
      if (!gaps.some(old=>old.startMs===gap.startMs && old.endMs===gap.endMs)) gaps.push({...gap});
    }} catch { /* A disappearing surface supplies no evidence; do not invent it. */ }
  };
  try {
    await new Promise<void>(resolve=>{
      let finishing = false;
      const interval = setInterval(collect,100);
      const stop = () => {
        if (finishing) return;
        finishing = true;
        clearInterval(interval);clearTimeout(deadline);
        profiler.removeEventListener('samplebufferfull',stop);
        document.removeEventListener('visibilitychange',onHidden);
        collect();
        const endMs=performance.now();
        const timeout=setTimeout(()=>{unavailable('stop result not received within 250 ms; no trace accepted');resolve();},250);
        try {profiler.stop().then(trace=>{
          clearTimeout(timeout);
          try {if (token===generation && latest?.status === 'sampling') latest=summarizeJsProfile(surfaceId,trace,gaps,startMs,endMs,profiler.sampleInterval);}
          catch (error) {unavailable('invalid trace: '+String(error));}
          finally {resolve();}
        },error=>{clearTimeout(timeout);unavailable('stop failed: '+String(error));resolve();});}
        catch (error) {clearTimeout(timeout);unavailable('stop failed: '+String(error));resolve();}
      };
      const onHidden=()=>{if(document.hidden)stop();};
      const deadline=setTimeout(stop,JS_PROFILE_DURATION_MS);
      profiler.addEventListener('samplebufferfull',stop);
      document.addEventListener('visibilitychange',onHidden);
      collect();
    });
  } finally {running=false;}
}
