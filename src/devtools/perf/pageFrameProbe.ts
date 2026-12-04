/**
 * @file pageFrameProbe.ts
 * The page meter: fps and freezes for the WHOLE page, with or without 3D.
 *
 * WHY THIS EXISTS (Remy, 2026-11-01): "it's taking a really long time to
 * generate a capital? can you add to the FPS tracker a FPS tracker that also
 * works outside of 3D?" The renderer probe counts a frame only when a three.js
 * renderer draws. A 2D page (the town map SVG, a DOM form, a 2D canvas) never
 * calls a renderer, so the pill said "no 3D" and a 40-second freeze showed
 * nothing at all.
 *
 * WHAT IT MEASURES
 *
 * - One page sample = one animation-frame callback of this probe. Delivery
 *   cadence covers DOM, SVG, 2D canvas and 3D; it does not prove that every
 *   callback painted or presented a visible frame.
 * - A gap = one frame interval of at least `FREEZE_MS`.
 * - A 25 ms timer (the heartbeat) distinguishes two observed patterns.
 *   If timer callbacks stop too, the gap is a possible FREEZE (`work`),
 *   not proven CPU saturation. If timer callbacks run while frames wait, the
 *   gap is HELD (`held`): responsive instants exclude a continuous JS freeze,
 *   but do not distinguish busy short tasks from browser/driver scheduling. The Claude app's browser pane holds frames to one every 2 s while
 *   it is out of view; the first live check called that a 45.8 s freeze.
 * - Chrome's Long Animation Frame reports can name overlapping scripts by
 *   function and file. Their durations cover the report, not a complete gap
 *   attribution. Reports can arrive before or after the recovering frame;
 *   the report supplies evidence but never decides
 *   the kind. (A rule "no report in 10 s = held" mislabeled a 13.9 s
 *   world-generation freeze in headless Chrome.)
 *
 * WHAT IT CANNOT DO
 *
 * - It cannot show anything WHILE the page is frozen. The display runs on the
 *   same main thread. The length of a freeze appears when the freeze ends.
 * - It has no GPU clock and no draw counts. Those belong to the 3D surfaces.
 *
 * It is one more session in the same registry, with id `page`. It adds no
 * second panel and no private counter; the panel, pill, report and
 * `window.__araliaPerf` read it like any other surface. A 3D surface keeps the
 * pill when one draws; the page meter takes it when none does.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 03:44:28
 * Dependents: devtools/perf/PerfOverlay.tsx, devtools/perf/PerfOverlayHost.tsx, devtools/perf/rendererProbe.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { acquirePerfSession, releasePerfSession, getPerfSessions } from './perfRegistry';
import { isPerfMeasurementEnabled, subscribePerfMeasurement } from './perfControl';
import { recordPerfOverhead } from './perfOverhead';
import { browserParts, type LoafLike } from './diagnose';
import type { PerfSession } from './perfSession';

/** The registry id of the page meter. The overlay ranks it after 3D surfaces. */
export const PAGE_PERF_ID = 'page';
export const PAGE_PERF_LABEL = 'Page (all drawing)';

/** A frame interval at least this long is a gap. 250 ms is a clear stutter. */
export const FREEZE_MS = 250;
/** One 40 FPS budget. This lightweight probe can reveal responsiveness while
 * rendered frames wait; absence of a beat never proves CPU blockage. */
export const HEARTBEAT_MS = 25;
/** Gaps kept for the panel and the pill. */
const FREEZE_KEEP = 8;

/**
 * What a gap was:
 * - `work`: neither frame nor timer callback arrived; CPU blockage is possible, not proven.
 * - `held`: timer callbacks ran while frames were delayed; the reason is unresolved.
 */
export type PageFreezeKind = 'work' | 'held';

export interface PageFreeze {
  kind: PageFreezeKind;
  /** When the gap began (performance.now() ms). */
  startMs: number;
  /** How long no frame went out. */
  ms: number;
  /** Longest heartbeat gap, not measured CPU-blocked duration. Legacy field name retained. */
  blockedMs: number;
  /** When the next frame went out, which is when the gap became known. */
  endedAt: number;
  /** The slowest scripts in the browser's report of it, slowest first. */
  causes: { name: string; ms: number }[];
  /** True once a long-task report overlaps the gap. */
  reported: boolean;
}

/* The native requestAnimationFrame, read when this module loads.
 *
 * The renderer probe wraps requestAnimationFrame and files every callback as
 * page work against each 3D surface. The meter's own tick is not page work, so
 * it uses the function from before the wrap where it can. Every page entry
 * imports this module (through PerfOverlayHost) before it installs the probe. */
const nativeRaf: ((cb: FrameRequestCallback) => number) | null =
  typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame.bind(window)
    : null;
const nativeCancel: ((id: number) => void) | null =
  typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
    ? window.cancelAnimationFrame.bind(window)
    : null;

let refs = 0;
let session: PerfSession | null = null;
let rafId: number | null = null;
let pendingFrameRequestedAt: number | null = null;
let unsubscribeMeasurement: (() => void) | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let observer: PerformanceObserver | null = null;
let previousAt = 0;
let lastBeat = 0;
let maxBeatGap = 0;
const freezes: PageFreeze[] = [];
// Browser observer callbacks and the recovering frame can arrive in either
// order. Keep only the last eight small report summaries, so an early report
// can explain a later gap without retaining browser entries or script objects.
type GapReport = { startMs: number; endMs: number; parts: PageFreeze['causes'] };
const gapReports: GapReport[] = [];

function attachGapReport(f: PageFreeze, report: GapReport): boolean {
  if (f.kind !== 'work' || f.startMs >= report.endMs || f.endedAt <= report.startMs) return false;
  f.reported = true;
  for (const p of report.parts) {
    const same = f.causes.find((c) => c.name === p.name);
    if (same) same.ms = Math.max(same.ms, p.ms);
    else f.causes.push({ ...p });
  }
  // These are overlapping reported scripts, not an additive explanation of
  // the complete gap or proof of CPU saturation. Keep the existing top three.
  f.causes.sort((a, b) => b.ms - a.ms);
  f.causes.length = Math.min(3, f.causes.length);
  return true;
}

function stat(name: string, value: string | number): void {
  session?.setStat(name, value);
}

function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

function causeText(f: PageFreeze): string {
  if (f.kind === 'held') return 'timer callbacks ran while frames were delayed; cause unresolved (script scheduling, browser throttling or driver/presentation waiting)';
  if (f.causes.length) return f.causes.map((c) => `${c.name} ${seconds(c.ms)}`).join('; ');
  return f.reported ? 'long task reported; this browser gives no script names' : 'waiting for the browser report';
}

function publishFreezeStats(): void {
  const last = freezes[0];
  if (!last) return;
  // Keep the two observed callback patterns apart; neither identifies CPU cause alone.
  const real = freezes.filter((f) => f.kind === 'work');
  stat('last gap', `${seconds(last.ms)} (${last.kind === 'work' ? 'freeze' : 'held'})`);
  stat('last gap cause', causeText(last));
  stat('longest freeze', real.length ? seconds(Math.max(...real.map((f) => f.ms))) : 'none');
  stat(`gaps ≥ ${FREEZE_MS} ms (last ${FREEZE_KEEP})`, `${real.length} freeze, ${freezes.length - real.length} held`);
}

/** One heartbeat. The interval timer calls this; tests call it directly. */
export function notePageBeat(nowMs: number): void {
  if (lastBeat > 0) maxBeatGap = Math.max(maxBeatGap, nowMs - lastBeat);
  lastBeat = nowMs;
  if (isPerfMeasurementEnabled() && !(typeof document !== 'undefined' && document.hidden)) {
    for (const measured of getPerfSessions()) measured.recordPageHeartbeat(nowMs, HEARTBEAT_MS);
  }
}

/**
 * Judge one browser frame. The animation-frame loop calls this; tests call it
 * directly with their own clock.
 */
export function notePageFrame(nowMs: number, hidden = typeof document !== 'undefined' && document.hidden, requestedAt?: number): void {
  if (!session || !isPerfMeasurementEnabled()) return;
  session.frame(nowMs, hidden);
  // The meter deliberately uses native rAF, outside the renderer wrapper. Keep
  // its actual queued interval visible to every active page/scene timeline.
  // This is delivery state only: it never fills unknown time or claims CPU work.
  if (!hidden && requestedAt !== undefined && Number.isFinite(requestedAt) && requestedAt >= 0 && requestedAt < nowMs) {
    for (const measured of getPerfSessions()) measured.recordAnimationWait(requestedAt, nowMs);
  }
  // The longest stretch with no heartbeat since the last frame, including the
  // stretch still open now.
  const blocked = lastBeat > 0 ? Math.max(maxBeatGap, nowMs - lastBeat) : Number.POSITIVE_INFINITY;
  maxBeatGap = 0;
  // A hidden tab stops frames. That gap is not a freeze of the page's work.
  if (hidden) {
    previousAt = 0;
    return;
  }
  const delta = previousAt > 0 ? nowMs - previousAt : 0;
  previousAt = nowMs;
  if (delta < FREEZE_MS) return;
  const blockedMs = Math.min(delta, blocked);
  freezes.unshift({
    kind: blockedMs >= FREEZE_MS ? 'work' : 'held',
    startMs: nowMs - delta, ms: delta, blockedMs, endedAt: nowMs, causes: [], reported: false,
  });
  freezes.length = Math.min(FREEZE_KEEP, freezes.length);
  for (const report of gapReports) attachGapReport(freezes[0], report);
  publishFreezeStats();
}

/**
 * File one Long Animation Frame report: as page work for the matched-frame
 * view, as evidence for a slow frame, and as the cause of any freeze it
 * overlaps. Reports can arrive before or after the frame that ends a freeze.
 */
export function notePageLongFrame(e: LoafLike, longTaskOnly = false): void {
  if (!session || !isPerfMeasurementEnabled()) return;
  const parts = longTaskOnly ? [] : browserParts(e, null);
  if (longTaskOnly) session.recordPageWork('Long main-thread task (source unavailable)', e.startTime, e.startTime + e.duration, 'task');
  else {
    session.recordBrowserWork(e);
    session.recordSevereBrowserFrame(e.startTime, e.duration, parts);
  }
  const report: GapReport = { startMs: e.startTime, endMs: e.startTime + e.duration,
    parts: parts.slice().sort((a, b) => b.ms - a.ms).slice(0, 3).map(p => ({ ...p })) };
  gapReports.unshift(report);
  gapReports.length = Math.min(FREEZE_KEEP, gapReports.length);
  let changed = false;
  for (const f of freezes) {
    if (attachGapReport(f, report)) changed = true;
  }
  if (changed) publishFreezeStats();
}

/** The newest gap, or null when the page has had none. */
export function lastPageFreeze(): PageFreeze | null {
  return freezes[0] ?? null;
}

/** Recent gaps, newest first. Copies, so a reader cannot edit the record. */
export function pageFreezes(): PageFreeze[] {
  return freezes.map((f) => ({ ...f, causes: f.causes.map((c) => ({ ...c })) }));
}

function tick(time: number): void {
  rafId = null;
  // performance.now(), not the frame timestamp: the heartbeat uses the same
  // clock, and the two must agree when a gap is judged.
  void time;
  const now = performance.now();
  const requestedAt = pendingFrameRequestedAt;
  pendingFrameRequestedAt = null;
  notePageFrame(now, undefined, requestedAt ?? undefined);
  if (refs > 0) schedule();
  // Excludes the clock calls, like the other diagnostic bookkeeping counters.
  recordPerfOverhead('probe', performance.now() - now);
}

function schedule(): void {
  const raf = nativeRaf ?? (typeof window !== 'undefined' ? window.requestAnimationFrame?.bind(window) : null);
  if (raf && rafId === null) {
    pendingFrameRequestedAt = performance.now();
    rafId = raf(tick);
  }
}

function observeLongFrames(): void {
  if (observer || typeof PerformanceObserver === 'undefined') return;
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  const type = supported.includes('long-animation-frame') ? 'long-animation-frame' : supported.includes('longtask') ? 'longtask' : null;
  session?.setBrowserCoverage(type ?? 'unavailable');
  if (!type) return;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        // A Long Task report has a length but no scripts: the freeze keeps
        // its time and its cause stays honest about being unknown.
        notePageLongFrame(entry as unknown as LoafLike, type === 'longtask');
      }
    });
    observer.observe({ type, buffered: false });
  } catch {
    observer = null;
    session?.setBrowserCoverage('unavailable');
  }
}

/**
 * Start the page meter. Reference counted: the display calls this when it
 * mounts and the returned release when it goes. Safe outside a browser.
 */
export function startPageFrameProbe(): () => void {
  if (typeof window === 'undefined') return () => {};
  refs += 1;
  if (refs === 1) {
    session = acquirePerfSession(PAGE_PERF_ID, PAGE_PERF_LABEL);
    session.setGpuUnavailable('no-context');
    // Standalone page meters do not use renderer detach/resume. Reset their
    // baseline on bypass so unmeasured time cannot become a slow visible frame.
    if (!isPerfMeasurementEnabled()) session.suspend();
    unsubscribeMeasurement = subscribePerfMeasurement(() => {
      pendingFrameRequestedAt = null;
      if (!isPerfMeasurementEnabled()) {
        session?.suspend();
        previousAt = 0; lastBeat = 0; maxBeatGap = 0;
        gapReports.length = 0;
      }
    });
    stat('measures', 'every browser frame: DOM, SVG, 2D canvas and 3D');
    observeLongFrames();
    previousAt = 0;
    lastBeat = 0;
    maxBeatGap = 0;
    heartbeat = setInterval(() => notePageBeat(performance.now()), HEARTBEAT_MS);
    schedule();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    refs -= 1;
    if (refs > 0) return;
    if (rafId !== null) (nativeCancel ?? window.cancelAnimationFrame?.bind(window))?.(rafId);
    rafId = null;
    pendingFrameRequestedAt = null;
    unsubscribeMeasurement?.();
    unsubscribeMeasurement = null;
    if (heartbeat !== null) clearInterval(heartbeat);
    heartbeat = null;
    observer?.disconnect();
    observer = null;
    releasePerfSession(PAGE_PERF_ID);
    session = null;
    freezes.length = 0;
    gapReports.length = 0;
    previousAt = 0;
    lastBeat = 0;
    maxBeatGap = 0;
  };
}
