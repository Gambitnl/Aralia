/**
 * Runs an explicit, bounded comparison with tracker measurement on, off, then on.
 * A small independent page-frame reader survives the existing measurement bypass.
 * It measures delivered animation callbacks, not scene FPS, CPU time or GPU work.
 * Nothing here changes the scene, simulation, save, resolution or quality settings.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 21:47:58
 * Dependents: devtools/perf/PerfOverlay.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isPerfMeasurementEnabled, setPerfMeasurementEnabled } from './perfControl';
import { Z_INDEX } from '../../styles/zIndex';

const PHASE_MS = 10_000;
const SETTLE_MS = 2_000;
const LABELS = ['A1 · tracker on', 'B · tracker off', 'A2 · tracker on'];
type Reading = { name: string; samples: number; elapsedMs: number; worstMs: number; longGaps: number; phaseMs: number;
  phaseStartMs: number; phaseEndMs: number; sampleStartMs: number | null; sampleEndMs: number | null;
  lastCallbackMs: number | null; complete: boolean };
type Progress = { phase: number; remaining: number; rows: Reading[]; outcome: string | null };
const describe = (r: Reading) => {
  const cadence = r.samples
    ? `${r.name}: ${(1000 * r.samples / r.elapsedMs).toFixed(1)} page callbacks/s; ${(r.elapsedMs / r.samples).toFixed(1)} ms mean; ${r.worstMs.toFixed(1)} ms worst; ${r.samples} intervals / ${r.elapsedMs.toFixed(1)} ms observed; ${r.longGaps} gaps >1 s; phase ${r.phaseMs.toFixed(1)} ms.`
    : `${r.name}: no complete intervals after settling; phase ${r.phaseMs.toFixed(1)} ms.`;
  const observed = r.sampleStartMs !== null && r.sampleEndMs !== null
    ? ` Measured intervals ${r.sampleStartMs.toFixed(1)}–${r.sampleEndMs.toFixed(1)} ms.` : '';
  const last = r.lastCallbackMs ?? r.phaseStartMs;
  const tail = !r.complete && r.phaseEndMs > last
    ? ` No independent callback observed ${last.toFixed(1)}–${r.phaseEndMs.toFixed(1)} ms (${(r.phaseEndMs-last).toFixed(1)} ms); excluded from cadence, cause unknown.` : '';
  return cadence + ` ${r.complete ? 'Complete' : 'partial'} phase, page-time ${r.phaseStartMs.toFixed(1)}–${r.phaseEndMs.toFixed(1)} ms.` + observed + tail;
};

/** The normal tracker can disappear during bypass; this restoration control cannot. */
export function PerfMeasurementComparison({ onClose }: { onClose: () => void }) {
  const [progress, setProgress] = useState<Progress>({ phase: 0, remaining: 30, rows: [], outcome: null });
  const [stop, setStop] = useState<(() => void) | null>(null);
  useEffect(() => {
    const original = isPerfMeasurementEnabled();
    let phase = 0, started = performance.now(), previous: number | null = null;
    let samples = 0, elapsedMs = 0, worstMs = 0, longGaps = 0;
    let sampleStartMs: number | null = null, sampleEndMs: number | null = null;
    let animation = 0, finished = false, lastSecond = -1;
    const rows: Reading[] = [];
    const reading = (end: number, complete: boolean): Reading => ({ name: LABELS[phase], samples, elapsedMs, worstMs,
      longGaps, phaseMs: end-started, phaseStartMs: started, phaseEndMs: end, sampleStartMs, sampleEndMs,
      lastCallbackMs: previous, complete });
    const finish = (outcome: string) => {
      if (finished) return;
      const endedAt = Math.max(started, previous ?? started, performance.now());
      finished = true;
      cancelAnimationFrame(animation);
      window.clearTimeout(safety);
      document.removeEventListener('visibilitychange', visibility);
      // Always restore the preference that existed before this explicit run,
      // including cancellation, a hidden page, teardown or a throttled reader.
      setPerfMeasurementEnabled(original);
      // Preserve only delivered intervals when a run stops mid-phase. Time
      // since the last callback stays a separate unknown tail, never invented
      // frames or an extension of the measured cadence window.
      if (phase < LABELS.length) rows.push(reading(endedAt, false));
      setProgress({ phase, remaining: 0, rows: rows.slice(), outcome });
    };
    const visibility = () => { if (document.hidden) finish('Interrupted: document became hidden; comparison is not controlled.'); };
    const safety = window.setTimeout(() => finish('Interrupted: 35 s safety limit reached; browser delivery was delayed.'), 35_000);
    const tick = (now: number) => {
      if (finished) return;
      if (document.hidden) { visibility(); return; }
      const age = now - started;
      // Drop only the interval crossing the settling boundary. Keep long gaps
      // after it, even if they overrun a phase, so a stall cannot vanish from evidence.
      if (previous !== null && previous >= started + SETTLE_MS && now > previous) {
        const delta = now - previous;
        if (sampleStartMs === null) sampleStartMs = previous;
        sampleEndMs = now;
        samples++; elapsedMs += delta; worstMs = Math.max(worstMs, delta);
        if (delta > 1000) longGaps++;
      }
      previous = now;
      if (age >= PHASE_MS) {
        rows.push(reading(now, true));
        phase++;
        if (phase === LABELS.length) { finish('Complete: inspect both on phases and all conditions before attributing a difference.'); return; }
        setPerfMeasurementEnabled(phase !== 1);
        started = now; previous = null; samples = 0; elapsedMs = 0; worstMs = 0; longGaps = 0;
        sampleStartMs = null; sampleEndMs = null;
      }
      const remaining = Math.max(0, Math.ceil(((LABELS.length - phase) * PHASE_MS - (now - started)) / 1000));
      // No session snapshots, per-object clocks or per-frame React rendering.
      // This same reader and once-a-second card run in all three phases.
      if (remaining !== lastSecond) {
        lastSecond = remaining;
        setProgress({ phase, remaining, rows: rows.slice(), outcome: null });
      }
      animation = requestAnimationFrame(tick);
    };
    setStop(() => () => finish('Cancelled: partial results do not establish tracker cost.'));
    document.addEventListener('visibilitychange', visibility);
    if (document.hidden) visibility();
    else { setPerfMeasurementEnabled(true); animation = requestAnimationFrame(tick); }
    return () => {
      finished = true;
      cancelAnimationFrame(animation);
      window.clearTimeout(safety);
      document.removeEventListener('visibilitychange', visibility);
      setPerfMeasurementEnabled(original);
    };
  }, []);
  const report = [
    'TRACKER MEASUREMENT COMPARISON · independent page callback cadence',
    progress.outcome ?? `${LABELS[progress.phase]}; running`,
    'Nominal A1/B/A2: 10 s each, first 2 s settle. Normal tracker measurement and HUD run in A; existing measurement bypass in B. Scene and game settings are unchanged.',
    ...progress.rows.map(describe),
    'Page callbacks are not rendered scene frames, CPU duration or GPU duration. Long gaps remain included; missing or delayed callbacks can reflect scheduling or suspension.',
    'Page-time bounds use this document performance clock. Partial rows retain only observed intervals; an unobserved tail is excluded from cadence and has no assigned CPU/GPU/idle cause.',
    'This reader and its once-a-second card remain in every phase. Their overhead is not zero. Document visibility does not establish host foreground visibility.',
    'Keep camera, scene residency, source, interaction and competing GPU work fixed. Compare A1 against A2; one run cannot isolate observer cost or establish a causal FPS gain.',
  ].join('\n');
  return createPortal(<section aria-label="Tracker measurement comparison" style={{ position: 'fixed', top: 10, left: 10,
    width: 'min(340px, calc(100vw - 20px))', maxHeight: '80vh', overflowY: 'auto', boxSizing: 'border-box', padding: 10,
    zIndex: Z_INDEX.MAXIMUM + 3, background: '#020617', color: '#e2e8f0', border: '1px solid #7dd3fc', borderRadius: 6,
    font: '11px/1.5 ui-monospace, monospace' }}>
    <strong>Tracker cost comparison</strong>
    <div role="status">{progress.outcome ?? `${LABELS[progress.phase]} · about ${progress.remaining} s left`}</div>
    <div>Page callback cadence, not scene FPS. Keep the view and other GPU work unchanged.</div>
    <div>Tracker measurement temporarily pauses in B. It restores automatically; Cancel restores it immediately.</div>
    {progress.rows.map(r => <p key={r.name}>{describe(r)}</p>)}
    {!progress.outcome && <button type="button" onClick={() => stop?.()}>Cancel comparison and restore tracker</button>}
    {progress.outcome && <button type="button" onClick={onClose}>Return to tracker</button>}
    <details><summary>Comparison evidence and limits</summary>
      <textarea aria-label="Tracker comparison report text" readOnly value={report} style={{ width: '100%', height: 200, boxSizing: 'border-box', font: 'inherit', background: '#0f172a', color: '#e2e8f0', border: '1px solid #334155' }} />
    </details>
  </section>, document.body);
}
