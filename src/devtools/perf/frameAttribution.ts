/**
 * Accounts for the time between actual rendered frames on one shared clock.
 * Browser reports can arrive late. Keep a small timeline so their script and
 * rendering intervals can explain recent gaps without adding overlapping work.
 * GPU time overlaps this timeline and is deliberately not subtracted from it.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 18/10/2026, 14:31:23
 * Dependents: devtools/perf/diagnose.ts, devtools/perf/perfSession.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { resolveTimerWrapperLabel } from './timerWorkProbe';

export type WorkSource = 'operation' | 'event' | 'animation' | 'browser' | 'task';
type Range = { start: number; end: number };
type Work = Range & { name: string; kind: 'script' | 'rendering'; source: WorkSource };
export interface FrameAttributionReading {
  frames: number;
  windowMs: number;
  meanFrameMs: number;
  callbackMs: number;
  outsideScriptMs: number;
  browserRenderingMs: number;
  unknownMs: number;
  browserCoverage: 'long-animation-frame' | 'longtask' | 'unavailable';
  /** Largest uncovered intervals, on the same performance.now clock as callbacks. */
  gaps?: { startMs: number; endMs: number; durationMs: number; frameMs: number; animationPendingMs?: number; frameHeartbeatAtMs?: number[];
    /** Observed timer points around this hole; never idle duration or causal work. */
    timerObservations?: { intervalMs: number; beforeMs?: number; afterMs?: number; insideCount: number; firstInsideMs?: number; lastInsideMs?: number } }[];
  /** Heartbeats prove responsiveness at instants, never idle duration or GPU causation. */
  responsiveness?: { intervalMs: number; framesWithHeartbeat: number; observedBeats: number };
  /** Exclusive portions after clipping to these frames and removing overlaps. */
  sources: { name: string; ms: number; source: WorkSource }[];
}

/** Chrome's script duration starts at startTime, before executionStart/compilation. */
export interface BrowserFrameTiming {
  startTime: number; duration: number; styleAndLayoutStart?: number;
  scripts?: { startTime?: number; executionStart?: number; duration: number;
    invoker?: string; invokerType?: string; sourceURL?: string; sourceFunctionName?: string }[];
}

function valid(start: number, end: number): boolean {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}

/** Union, rather than sum, keeps nested handlers and browser reports honest. */
function union(ranges: Range[]): Range[] {
  const result: Range[] = [];
  for (const range of ranges.slice().sort((a,b) => a.start-b.start)) {
    const last = result[result.length-1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else result.push({ ...range });
  }
  return result;
}
const duration = (ranges: Range[]) => ranges.reduce((sum,r) => sum+r.end-r.start,0);
function clipped(range: Range, frames: Range[]): Range[] {
  return frames.map(f => ({start: Math.max(f.start,range.start), end: Math.min(f.end,range.end)}))
    .filter(r => r.end > r.start);
}
function subtract(ranges: Range[], claimed: Range[]): Range[] {
  // Both inputs come from union/clipped or this function and are ordered.
  // Walk each claimed interval once instead of repeatedly rebuilding pieces.
  const result: Range[] = [];
  let claimIndex = 0;
  for (const range of ranges) {
    let start = range.start;
    while (claimIndex < claimed.length && claimed[claimIndex].end <= start) claimIndex++;
    let index = claimIndex;
    while (index < claimed.length && claimed[index].start < range.end) {
      const claim = claimed[index];
      if (claim.start > start) result.push({start, end:Math.min(claim.start,range.end)});
      start = Math.max(start,claim.end);
      if (start >= range.end) break;
      index++;
    }
    if (start < range.end) result.push({start,end:range.end});
    claimIndex = index;
  }
  return result;
}

export class FrameAttribution {
  private frames: Range[] = [];
  private callbacks: Range[] = [];
  private animationWaits: Range[] = [];
  private heartbeats: number[] = [];
  private heartbeatIntervalMs = 0;
  private work: Work[] = [];
  private cutoff = 0;
  browserCoverage: FrameAttributionReading['browserCoverage'] = 'unavailable';

  recordFrame(start: number, end: number): void {
    // A debugger/suspension-sized gap is not a sample of visible throughput.
    if (!valid(start,end) || end-start > 1000 || start < this.cutoff) return;
    this.frames.push({start,end});
    if (this.frames.length > 180) this.frames.shift();
    this.callbacks = this.callbacks.filter(r => r.end > end-4000);
    this.animationWaits = this.animationWaits.filter(r => r.end > end-4000);
    this.heartbeats = this.heartbeats.filter(at => at > end-4000);
    this.work = this.work.filter(r => r.end > end-4000);
  }
  recordHeartbeat(at: number, intervalMs: number): void {
    if (!Number.isFinite(at) || at < this.cutoff || !Number.isFinite(intervalMs) || intervalMs <= 0) return;
    if (this.heartbeats.at(-1) === at) return;
    this.heartbeatIntervalMs = intervalMs;
    this.heartbeats.push(at);
    if (this.heartbeats.length > 256) this.heartbeats.shift();
  }
  /** A pending animation request is observable; why the browser delayed it is not. */
  recordAnimationWait(start: number, end: number): void {
    if (!valid(start,end) || end <= this.cutoff) return;
    this.animationWaits.push({start:Math.max(start,this.cutoff),end});
    if (this.animationWaits.length > 360) this.animationWaits.shift();
  }
  recordCallback(start: number, end: number): void {
    if (!valid(start,end) || end <= this.cutoff) return;
    const merged={start:Math.max(start,this.cutoff),end};
    // A completed RAF body covers the render calls just recorded inside it.
    // Coalesce them now, so a many-pass scene cannot evict valid recent frame
    // coverage merely by filling the bounded callback ring with nested calls.
    let last=this.callbacks[this.callbacks.length-1];
    while(last && last.end >= merged.start && last.start <= merged.end){
      this.callbacks.pop();merged.start=Math.min(merged.start,last.start);merged.end=Math.max(merged.end,last.end);
      last=this.callbacks[this.callbacks.length-1];
    }
    this.callbacks.push(merged);
    if (this.callbacks.length > 360) this.callbacks.shift();
  }
  recordWork(name: string, start: number, end: number, source: WorkSource, kind: Work['kind'] = 'script'): void {
    if (!valid(start,end) || end <= this.cutoff) return;
    // A delayed observer and buffered report may deliver the same interval twice.
    if (this.work.some(w => w.start===start && w.end===end && w.name===name && w.source===source)) return;
    this.work.push({name,start:Math.max(start,this.cutoff),end,source,kind});
    if (this.work.length > 512) this.work.shift();
  }
  recordBrowserFrame(entry: BrowserFrameTiming): void {
    const end = entry.startTime+entry.duration;
    if (!valid(entry.startTime,end)) return;
    for (const script of entry.scripts ?? []) {
      const start = script.startTime ?? script.executionStart;
      if (start === undefined) continue;
      const scriptStart = Math.max(entry.startTime, start);
      const scriptEnd = Math.min(end, start + script.duration);
      const file = (script.sourceURL ?? '').split(/[?#]/)[0].split('/').pop();
      const resolvedTimer = file?.startsWith('timerWorkProbe')
        ? resolveTimerWrapperLabel(scriptStart, scriptEnd)
        : null;
      const name = resolvedTimer
        ? `${resolvedTimer} (incl. microtasks)`
        : script.sourceFunctionName === 'performWorkUntilDeadline' || /react-dom|scheduler/i.test(file ?? '')
          ? 'React updates and scheduling'
          : [script.invoker ?? script.invokerType ?? 'script', script.sourceFunctionName, file && `in ${file}`].filter(Boolean).join(' ');
      this.recordWork(name, scriptStart, scriptEnd, 'browser');
    }
    if (entry.styleAndLayoutStart && entry.styleAndLayoutStart > 0) {
      // This is the browser's rendering-phase tail, including style/layout and
      // related rendering work. It is not an isolated paint or GPU duration.
      this.recordWork('Browser rendering phase',Math.max(entry.startTime,entry.styleAndLayoutStart),end,'browser','rendering');
    }
  }
  read(now: number): FrameAttributionReading | null {
    const frames = this.frames.filter(f => f.end <= now && f.end > now-1000);
    if (!frames.length) return null;
    const frameRanges = union(frames), windowMs = duration(frameRanges), count = frames.length;
    const callbacks = union(this.callbacks.flatMap(c => clipped(c,frameRanges)));
    let claimed = callbacks;
    let outside = 0, rendering = 0;
    const sources = new Map<string, {name:string;ms:number;source:WorkSource}>();
    // Direct instrumentation wins over page-wide browser evidence. Within one
    // source prefer the narrower child, so an aggregate cannot hide its phases.
    const priority = {operation:0,event:1,animation:2,browser:3,task:4};
    for (const w of this.work.slice().sort((a,b) => priority[a.source]-priority[b.source] || (a.end-a.start)-(b.end-b.start))) {
      const pieces = subtract(clipped(w,frameRanges),claimed), ms = duration(pieces);
      if (ms <= 0) continue;
      claimed = union([...claimed,...pieces]);
      if (w.kind === 'rendering') rendering += ms; else outside += ms;
      const key = w.source+':'+w.name, row = sources.get(key) ?? {name:w.name,ms:0,source:w.source};
      row.ms += ms; sources.set(key,row);
    }
    const callbackMs = duration(callbacks);
    // Keep the actual holes visible, rather than replacing unknown time with a
    // guess about idle/GPU time. Late browser reports can fill these next poll.
    const waits = union(this.animationWaits);
    const frameBeats = frames.map(frame => this.heartbeats.filter(at => at > frame.start && at < frame.end));
    const responsiveFrames = frameBeats.filter(beats => beats.length > 0).length;
    const responsiveness = responsiveFrames > 0 ? { intervalMs:this.heartbeatIntervalMs,
      framesWithHeartbeat:responsiveFrames, observedBeats:frameBeats.reduce((sum,beats)=>sum+beats.length,0) } : undefined;
    const gaps: NonNullable<FrameAttributionReading['gaps']> = frames.flatMap((frame,index) => subtract([frame], claimed).map(gap => {
      const pending = duration(waits.flatMap(wait=>clipped(wait,[gap])));
      return { startMs:gap.start, endMs:gap.end, durationMs:gap.end-gap.start, frameMs:frame.end-frame.start,
        ...(pending > 0 ? { animationPendingMs:pending } : {}),
        // The timer's own callback is already claimed page work. These samples
        // belong to the containing frame, not necessarily to this uncovered hole.
        ...(frameBeats[index].length ? {frameHeartbeatAtMs:frameBeats[index].slice(0,2)} : {}) };
    })).sort((a,b) => b.durationMs-a.durationMs).slice(0,5);
    // Only the five retained holes need timer context. The first beats of a
    // containing frame can be far from its hole; keep nearest outside points
    // and observed inside points distinct. Future/reset evidence cannot qualify.
    const beats = gaps.length ? [...new Set(this.heartbeats.filter(at => at <= now))] : [];
    for (const gap of gaps) {
      const points: NonNullable<typeof gap.timerObservations> = {intervalMs:this.heartbeatIntervalMs,insideCount:0};
      for (const at of beats) {
        if (at <= gap.startMs) points.beforeMs = Math.max(points.beforeMs ?? at,at);
        else if (at >= gap.endMs) points.afterMs = Math.min(points.afterMs ?? at,at);
        else {
          points.insideCount++;
          points.firstInsideMs = Math.min(points.firstInsideMs ?? at,at);
          points.lastInsideMs = Math.max(points.lastInsideMs ?? at,at);
        }
      }
      if (beats.length) gap.timerObservations = points;
    }
    return { frames:count,windowMs,meanFrameMs:windowMs/count,
      callbackMs:callbackMs/count,outsideScriptMs:outside/count,browserRenderingMs:rendering/count,
      unknownMs:Math.max(0,windowMs-callbackMs-outside-rendering)/count,browserCoverage:this.browserCoverage,
      gaps, responsiveness, sources:[...sources.values()].map(s=>({...s,ms:s.ms/count})).sort((a,b)=>b.ms-a.ms) };
  }
  clear(at = 0): void {
    this.frames=[];this.callbacks=[];this.animationWaits=[];this.heartbeats=[];this.heartbeatIntervalMs=0;this.work=[];this.cutoff=Math.max(this.cutoff,at);
  }
}
