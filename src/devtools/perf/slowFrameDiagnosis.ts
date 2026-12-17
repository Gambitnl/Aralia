/**
 * Explains live sub-40 FPS and bounded recent slow intervals for humans and agents.
 * The shared frame timeline accounts for elapsed time; render groups, passes and
 * GPU samples supply nested context and are never added to that timeline twice.
 * Missing evidence stays an explicit investigation with timestamps and next steps.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 23:16:10
 * Dependents: devtools/perf/PerfOverlay.tsx, devtools/perf/perfSession.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { PerfSnapshot } from './perfSession';
import { jsProfileLines } from './jsSelfProfile';
import { reactRenderLines } from './reactRenderProbe';

export const SLOW_FPS = 40;
export const SLOW_FRAME_MS = 1000 / SLOW_FPS;
const isFullScreenGroup = (name:string) => name.startsWith('unnamed QuadMesh / ') || name.startsWith('world3d:post:');
export interface SlowFrameExplanation {
  status: 'measured' | 'incomplete';
  retained?: boolean;
  summary: string;
  accounting: string;
  contributors: string[];
  investigation: string[];
  context: string[];
}

/** One formatter keeps visible and exported hole evidence consistent. Timer
 * points describe observations only; they never replace unknown elapsed time. */
function uncoveredHoleLine(gap: NonNullable<NonNullable<PerfSnapshot['attribution']>['gaps']>[number]): string {
  const timer=gap.timerObservations;
  let points='';
  if (timer) {
    const inside=timer.firstInsideMs===undefined?'':` @${timer.firstInsideMs.toFixed(1)}${timer.insideCount>1&&timer.lastInsideMs!==undefined?`–${timer.lastInsideMs.toFixed(1)}`:''} ms`;
    const before=timer.beforeMs===undefined?'not observed':`@${timer.beforeMs.toFixed(1)} (-${(gap.startMs-timer.beforeMs).toFixed(1)} ms)`;
    const after=timer.afterMs===undefined?'not observed':`@${timer.afterMs.toFixed(1)} (+${(timer.afterMs-gap.endMs).toFixed(1)} ms)`;
    points=`; observed timer points: ${timer.insideCount} inside hole${inside}; before ${before}; after ${after} (${timer.intervalMs} ms probe; not idle duration)`;
  } else if (gap.frameHeartbeatAtMs?.length) {
    points=`; containing frame responsive @${gap.frameHeartbeatAtMs.map(at=>at.toFixed(1)).join(',')} ms`;
  }
  return `Uncovered page-time ${gap.startMs.toFixed(1)}–${gap.endMs.toFixed(1)}: ${gap.durationMs.toFixed(1)} ms; rAF pending ${(gap.animationPendingMs ?? 0).toFixed(1)} ms${points}.`;
}

export function explainSlowFrame(s: PerfSnapshot): SlowFrameExplanation | null {
  if (!s.live || s.frame.samples === 0) {
    const last = s.recentSlowFrame;
    if (!last) return null;
    // The compact card previously sent agents to severe history even when
    // that exact interval already had a browser report. Expose one matching
    // report here; never borrow an older worst frame or turn whole-report
    // script durations into additive costs for this captured interval.
    const browser = s.severeFrames?.find(frame => frame.atMs === last.atMs)?.browserFrames[0];
    const browserContext = browser ? [
      `Browser report page-time ${browser.startMs.toFixed(1)}–${(browser.startMs + browser.durationMs).toFixed(1)} ms: ${browser.durationMs.toFixed(1)} ms/report; ${browser.overlapMs.toFixed(1)} ms overlaps this interval.`,
      ...(browser.parts.length ? browser.parts.slice(0, 2).map(p => `Reported browser script: ${p.name}: ${p.ms.toFixed(1)} ms/report`)
        : ['No named script durations in this browser report.']),
      `Browser script durations cover the whole report, not only its overlap; nested work is not additive.${browser.parts.length > 2 ? ' Showing 2 of '+browser.parts.length+' scripts; full severe history and export retain the rest.' : ''}`,
    ] : [];
    return {status:'incomplete', retained:true,
      summary:'Recent slow-frame evidence; current FPS unavailable. Last completed visible interval '+last.frameMs.toFixed(1)+' ms, observed '+(last.ageMs/1000).toFixed(1)+' s ago.',
      accounting:'Page-time '+(last.atMs-last.frameMs).toFixed(1)+'–'+last.atMs.toFixed(1)+' ms; one completed interval, not a live rolling FPS reading.',
      contributors:last.parts.map(p=>p.name+': '+p.ms.toFixed(1)+' ms in the captured callback (nested context)'),
      context:[...(s.jsProfile ? jsProfileLines(s.jsProfile,true) : []), ...(last.cpuMs===null?[]:['Captured render callback '+last.cpuMs.toFixed(1)+' ms elapsed; not proof of CPU saturation.']),
        // Prefer notes owned by this latest callback: the worst-five history
        // can exclude it. Exact-frame fallback supports older snapshots only.
        // All exact-callback notes stay accessible, including upload details.
        // They remain bounded context and never enter the equation.
        ...(last.notes ?? s.severeFrames?.find(frame=>frame.atMs===last.atMs)?.notes ?? []).slice(0,8),
        ...browserContext,
        'Retained for at most 10 s; current drawing may be delayed or paused. This does not establish ongoing CPU/GPU work.'],
      investigation:[last.unclassifiedGap
        ? 'Interval exceeded one second and was excluded from rolling FPS; page stall, debugger/OS suspension and browser delivery remain unseparated.'
        : 'No fresh completed frame has supplied a current FPS reading; inspect this last measured interval and resume evidence.',
        'Next: inspect severe frame history and overlapping callbacks at these timestamps; collect a fresh interval. Hidden, bypassed, reset and recovered fast readings clear this alert.']};
  }
  if (s.frame.meanMs <= SLOW_FRAME_MS) return null;
  const a = s.attribution;
  const contributors: string[] = [];
  const investigation: string[] = [];
  const context: string[] = [];
  if (s.jsProfile) context.push(...jsProfileLines(s.jsProfile,true));
  if (s.reactRender) context.push(...reactRenderLines(s.reactRender));
  if (s.reactRender?.status==='off' && a?.sources.some(row=>row.name.includes('performWorkUntilDeadline'))) {
    investigation.push('React scheduler callback measured; development-only optional React subtree profiling (reload) can separate app, 3D-scene and tracker committed render work. It does not measure commit/effects or explain waiting.');
  }
  const parts = s.cpuParts.filter(p => p.ms >= 0.1).slice(0, 3);
  const topSpans = s.spans.filter(p => p.ms >= 0.1).slice().sort((a, b) => b.ms - a.ms);
  const gameplaySpans = topSpans.filter(p => p.name.startsWith('gameplay:') && p.ms >= 0.5).slice(0, 3);
  for (const sp of gameplaySpans) {
    contributors.push(`${sp.name}: ${sp.ms.toFixed(1)} ms/frame (gameplay JS; nested in render callback)`);
  }
  for (const p of parts) contributors.push(`${p.name}: ${p.ms.toFixed(1)} ms/present sample (render part; separate rolling window)`);
  for (const p of a?.sources.slice(0, 3) ?? []) {
    if (p.ms >= 0.1) contributors.push(`${p.name}: ${p.ms.toFixed(1)} ms/frame (exclusive page work)`);
  }
  // Matched render time and object submissions can arrive before rolling pass
  // samples. Their absence must not erase evidence already visible below.
  if (!parts.length && a && a.callbackMs >= 0.1) contributors.push(`Render callbacks/submission: ${a.callbackMs.toFixed(1)} ms/frame (matched timeline)`);
  else if (!parts.length && s.cpuMs !== null) contributors.push(`Render callback: ${s.cpuMs.toFixed(1)} ms elapsed; no finer renderer breakdown received`);
  if (s.inputTiming) {
    context.push(s.inputTiming.coverage === 'event-timing-16ms'
      ? 'Input coverage: selected discrete events, total latency >=16 ms. Counts dispatch only; short/continuous events unobserved.'
      : 'Input Event Timing '+s.inputTiming.coverage+'; missing reports do not rule out input work.');
    for (const e of s.inputTiming.events.filter(e=>e.processingMs>=1).slice(0,1)) context.push(
      'Recent input (5 s context): '+e.name+' @'+e.atMs.toFixed(1)+' ms: '+e.processingMs.toFixed(1)+' ms processing; '+e.queueMs.toFixed(1)+' ms input queue; ~'+e.presentationTailMs.toFixed(1)+' ms presentation tail (separate context, not additive CPU).');
  }
  if (s.toolOverhead) {
    // These are page-wide clocks, not a matched per-frame decomposition or a
    // complete causal overhead estimate. Never subtract them from scene time.
    const clocks=s.toolOverhead.filter(row=>row.totalMs>0).slice().sort((a,b)=>b.totalMs-a.totalMs).slice(0,3);
    context.push(clocks.length
      ? 'Top tracker clocks (page-wide, up to10 s): '+clocks.map(row=>row.kind+' '+row.totalMs.toFixed(1)+' ms').join(' · ')+'. Overlap possible; excludes clock-call/layout/paint cost. Causal impact needs tools-on/bypass comparison.'
      : 'Tracker clock totals not yet recorded; zero overhead is not established.');
  }
  const groups = s.renderWork?.groups.slice(0, 3) ?? [];
  for (const span of topSpans.slice(0, 5)) context.push(`Scene callback ${span.name}: ${span.ms.toFixed(1)} ms/recorded span (nested CPU; separate rolling window)`);
  // Helpers have their own complete list below. Repeating the same cost among
  // the top groups made compact mode taller without providing another reading.
  for (const g of groups) if (!isFullScreenGroup(g.name)) context.push(`${g.name}: ${g.ms.toFixed(1)} ms CPU / ${g.calls.toFixed(0)} object submissions/frame`);
  // Splitting one anonymous QuadMesh bucket must not make its smaller effects
  // disappear behind the three largest building/scene groups. Keep every
  // observed full-screen helper readable in compact mode, as nested context.
  const fullScreen = s.renderWork?.groups.filter(g => isFullScreenGroup(g.name)) ?? [];
  if (fullScreen.length) context.push('Full-screen submissions (nested CPU elapsed, per frame): '+fullScreen.map(g => {
    const name = g.name.match(/\(([^)]*)\)$/)?.[1] ?? g.name;
    const ms = g.ms > 0 && g.ms < 0.01 ? '<0.01' : g.ms.toFixed(2);
    return `${name}: ${ms} ms / ${g.calls.toFixed(2)} calls`;
  }).join('; ')+'. Not additive to frame accounting.');
  if (s.renderWork?.supported === false && s.api !== 'unknown') investigation.push('Per-object CPU timing unavailable for this renderer; pass timing is the finest measured scope.');
  if (s.gpu.meanMs !== null) context.push(`GPU ${s.gpu.meanMs.toFixed(1)} ms · overlaps CPU · separate window.`);
  else if (s.gpu.unavailable === 'no-context') context.push('Page-only surface: no GPU context measured.');
  else investigation.push(`GPU timing unavailable: ${s.gpu.unavailable ?? 'results pending'}; GPU/driver waiting cannot be excluded.`);
  if (a?.responsiveness) context.push(
    `Page heartbeat ran in ${a.responsiveness.framesWithHeartbeat}/${a.frames} matched frames (${a.responsiveness.intervalMs} ms probe); JS was responsive at those instants, not proven idle between them.`);
  if (a) {
    const covered = a.callbackMs + a.outsideScriptMs + a.browserRenderingMs;
    context.push(covered > SLOW_FRAME_MS
      ? 'Covered elapsed work alone exceeds the 25 ms budget: '+covered.toFixed(1)+' ms/frame ('+(covered-SLOW_FRAME_MS).toFixed(1)+' ms over). Resource saturation is not established.'
      : 'Covered elapsed work is '+covered.toFixed(1)+' ms/frame; remaining evidence is needed to explain the full budget overrun.');
  }
  const taskEnvelope=a?.sources.filter(source=>source.source==='task').reduce((sum,source)=>sum+source.ms,0) ?? 0;
  if (taskEnvelope>0.05) investigation.push('Long-task envelope covers '+taskEnvelope.toFixed(1)+' ms/frame of otherwise unaccounted elapsed activity; its script/microtask/native/browser shares remain unresolved. Prefer overlapping named callbacks; this is not a named root cause.');
  const dominant = parts[0];
  const largestSpan = s.spans.slice().sort((x,y)=>y.ms-x.ms)[0];
  // Native startup left a 474.9 ms conditional pass sample beside a current
  // 18.9 ms render / 22.8 ms page-work timeline. Headline matched buckets first;
  // separate rolling costs remain visible without becoming this frame's cause.
  const gapDominates = a && a.unknownMs > 0.05 &&
    a.unknownMs > Math.max(a.callbackMs, a.outsideScriptMs, a.browserRenderingMs);
  const summary = gapDominates
    ? `Unattributed elapsed time is the largest matched bucket (${a.unknownMs.toFixed(1)} ms/frame); the main cause remains unresolved.`
    : a ? a.outsideScriptMs > Math.max(a.callbackMs,a.browserRenderingMs)
      ? `Largest measured matched bucket: other page work (${a.outsideScriptMs.toFixed(1)} ms/frame).`
      : a.browserRenderingMs > a.callbackMs
        ? `Largest measured matched bucket: browser rendering (${a.browserRenderingMs.toFixed(1)} ms/frame).`
        : `Largest measured matched bucket: render callbacks/submission (${a.callbackMs.toFixed(1)} ms/frame).`
    : s.gpu.meanMs !== null && s.gpu.meanMs > SLOW_FRAME_MS && s.gpu.meanMs > (s.cpuMs ?? 0)
      ? `GPU work exceeds 25 ms (${s.gpu.meanMs.toFixed(1)} ms, separate rolling window). Inspect GPU passes.`
    : largestSpan && largestSpan.ms > (dominant?.ms ?? 0)
      ? `Scene callback ${largestSpan.name} is the largest named CPU cost (${largestSpan.ms.toFixed(1)} ms).`
    : dominant ? `${dominant.name} is the largest measured render cost.`
    : groups[0] ? `Largest measured object-submission group: ${groups[0].name} (${groups[0].ms.toFixed(1)} ms, nested render context).`
      : 'No named cost yet; collecting callback and browser evidence.';
  if (!a) investigation.push('Matched frame timeline not available yet; wait for completed frames. CPU/GPU rolling means cannot account for this interval.');
  if (a && a.unknownMs > 0.05) {
    investigation.push(`Coverage gap ${a.unknownMs.toFixed(1)} ms/frame (${(100 * a.unknownMs / a.meanFrameMs).toFixed(0)}%): not proven idle; not an established cause.`);
    for (const gap of a.gaps?.slice(0, 2) ?? []) {
      investigation.push(uncoveredHoleLine(gap));
    }
    if ((a.gaps?.length ?? 0)>2) investigation.push(`Showing the two largest of ${a.gaps!.length} retained uncovered holes; copy the performance report for every retained hole. This is a bounded sample, not all uncovered time.`);
    investigation.push(a.browserCoverage === 'long-animation-frame'
      ? 'Coverage: render/animation/message/timer callbacks and explicit queueMicrotask when patchable; browser frames >50 ms / scripts >5 ms. Promise/await continuations, cached native callbacks, short events and browser/driver/presentation waits remain unseparated.'
      : `Browser coverage ${a.browserCoverage}; explicit queueMicrotask is observed when patchable; Promise/await, cached native callbacks, short events and browser/driver/presentation waits remain unseparated.`);
    investigation.push('Next: trace unmatched callbacks at these timestamps; if none overlap, obtain browser/driver evidence. Pending rAF is a state, not a cause.');
  }
  if (!groups.length && parts.some(p => p.name.startsWith('draw:'))) investigation.push('Waiting for named object-submission measurements; do not infer CPU share from the scene triangle inventory.');
  if (s.frame.samples < 3) investigation.push('Fewer than 3 frame intervals; preliminary evidence, not a steady-state conclusion.');
  const accounting = a
    ? `${a.meanFrameMs.toFixed(1)} ms = render ${a.callbackMs.toFixed(1)} + other page work ${a.outsideScriptMs.toFixed(1)} + browser ${a.browserRenderingMs.toFixed(1)} + coverage gap ${a.unknownMs.toFixed(1)} (${a.frames} matched frames)`
    : `${s.frame.meanMs.toFixed(1)} ms/frame; matched accounting pending`;
  const incomplete = investigation.length > 0 || !a || !contributors.length;
  return { status: incomplete ? 'incomplete' : 'measured',
    summary: `${Number(s.frame.fps.toFixed(1)) >= SLOW_FPS ? "<40" : s.frame.fps.toFixed(1)} FPS; ${s.frame.meanMs - SLOW_FRAME_MS < 0.1 ? "<0.1" : (s.frame.meanMs - SLOW_FRAME_MS).toFixed(1)} ms over the 25 ms / 40 FPS limit. ${summary}`,
    accounting, contributors, investigation, context };
}

/** The copy/report surface must carry the same explanation as the visible panel. */
export function slowFrameReport(s: PerfSnapshot): string[] {
  const e = explainSlowFrame(s);
  return e ? [`${e.retained ? 'RECENT SLOW FRAME EVIDENCE' : 'SUB-40 FPS DIAGNOSIS'} [${e.status}]`, e.summary, e.accounting,
    ...e.contributors.map(x => `MEASURED ${x}`), ...e.context.map(x => `CONTEXT ${x}`),
    ...e.investigation.map(x => `INVESTIGATE ${x}`),
    // Compact mode shows two holes; keep the remaining retained evidence
    // accessible to agents without increasing the mandatory card's height.
    ...(!e.retained && (s.attribution?.unknownMs ?? 0)>0.05 ? s.attribution?.gaps?.slice(2).map(gap=>'INVESTIGATE '+uncoveredHoleLine(gap)) ?? [] : []),
    ...(s.renderWork?.groups ?? []).map(g=>`OBJECT SUBMISSION ${g.name}: ${g.ms.toFixed(3)} ms / ${g.calls.toFixed(2)} calls per frame; ${s.renderWork!.frames} rolling frames, nested render context, not additive frame time`),
    ...(s.toolOverhead ?? []).map(row=>`TOOL CLOCK ${row.kind}: ${row.totalMs.toFixed(1)} ms / up to ${(row.windowMs/1000).toFixed(0)} s; ${row.calls} observations; may overlap other scopes, not additive frame time`),
    ...(s.jsProfile ? jsProfileLines(s.jsProfile).map(line=>'SAMPLED JS '+line) : [])] : s.jsProfile ? jsProfileLines(s.jsProfile).map(line=>'SAMPLED JS '+line) : [];
}
