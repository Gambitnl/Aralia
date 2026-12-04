/**
 * Passively reads browser input timings without replacing any game listeners.
 * Only event dispatch is reported as page work. Waiting for dispatch or the
 * next presentation is context, never extra CPU time or proof of a GPU wait.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 01:14:26
 * Dependents: devtools/perf/perfSession.ts, devtools/perf/rendererProbe.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { recordPerfOverhead } from './perfOverhead';

export interface InputTimingReading {
  coverage: 'event-timing-16ms' | 'unavailable' | 'not-observing';
  events: { name: string; atMs: number; processingMs: number; queueMs: number; presentationTailMs: number }[];
}
type InputEntry = PerformanceEntry & { processingStart: number; processingEnd: number };
let coverage: InputTimingReading['coverage'] = 'not-observing';
let events: InputTimingReading['events'] = [];

/** Keep useful recent dispatches readable for five seconds, outside frame totals. */
export function readInputTiming(now = performance.now()): InputTimingReading {
  return { coverage, events: events.filter(e => e.atMs <= now && e.atMs > now - 5000)
    .sort((a,b) => b.processingMs-a.processingMs || b.atMs-a.atMs).slice(0,3).map(e => ({ ...e })) };
}

export function installInputWorkProbe(report: (name: string, start: number, end: number) => void,
  enabled: () => boolean, Observer = typeof PerformanceObserver === 'undefined' ? undefined : PerformanceObserver): () => void {
  let observer: PerformanceObserver | undefined;
  events = [];
  coverage = 'unavailable';
  if (enabled() && Observer?.supportedEntryTypes?.includes('event')) {
    try {
      observer = new Observer(list => {
        if (!enabled()) return;
        const began = performance.now();
        try {
          for (const raw of list.getEntries()) {
            const e = raw as InputEntry;
            if (![e.startTime, e.duration, e.processingStart, e.processingEnd].every(Number.isFinite)
              || e.startTime < 0 || e.duration < 0 || e.processingStart < e.startTime || e.processingEnd < e.processingStart) continue;
            const name = `Input ${e.name} dispatch`;
            events.push({ name, atMs: e.processingEnd, processingMs: e.processingEnd - e.processingStart,
              queueMs: e.processingStart - e.startTime,
              // Event duration is rounded by the browser; the tail is approximate.
              presentationTailMs: Math.max(0, e.startTime + e.duration - e.processingEnd) });
            if (events.length > 64) events.shift();
            if (e.processingEnd > e.processingStart) {
              try { report(name, e.processingStart, e.processingEnd); } catch { /* One report cannot discard the rest of the browser batch. */ }
            }
          }
        } catch { /* Optional evidence must not disrupt input or rendering. */ }
        finally { recordPerfOverhead('probe', Math.max(0, performance.now() - began)); }
      });
      // The standard exposes selected discrete events only. The 16 ms minimum
      // applies to total interaction latency, not to event-handler duration.
      // Do not use buffered entries from before this measurement window.
      observer.observe({ type: 'event', durationThreshold: 16, buffered: false } as PerformanceObserverInit);
      coverage = 'event-timing-16ms';
    } catch { observer?.disconnect(); coverage = 'unavailable'; }
  }
  return () => { observer?.disconnect(); events = []; coverage = 'not-observing'; };
}
