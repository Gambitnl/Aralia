/**
 * The shared performance display.
 *
 * Mount `<PerfOverlay />` from `./PerfOverlayHost` ONCE per page, or import
 * `./staple` at the page entry; either puts this view in a React root of its
 * own. It finds every measured surface through the registry, so a step with
 * two canvases gets two tabs and a step with none says so plainly instead of
 * showing a frozen zero. Since 2026-09-29 the renderer probe
 * (rendererProbe.ts) registers every three.js canvas by itself, so "every
 * measured surface" means every surface on the page.
 *
 * DIAGNOSE, NOT GAUGE (2026-09-29). The top of the panel still reads like a
 * gauge (fps, frame times, the graph, GPU and CPU), and then it says what the
 * numbers mean:
 *
 * - **vsync** says whether the frame time is the display's rhythm (16.7 and
 *   33.3 ms are buckets, not costs), what the real work is, how long the
 *   frame waits for the display, and the headroom against a BUDGET the reader
 *   picks (the display's rate, 60 fps or 30 fps).
 * - **passes** lists each render and compute pass by name, in order, with its
 *   CPU ms, GPU ms (WebGL), triangles and share of the budget.
 * - **groups** splits the triangles by the scene's own groups.
 * - **view** says what the camera sees: mounted against in-view against drawn
 *   triangles, the nearest water, and (on request) the share of the screen
 *   each group covers.
 * - **causes** says where the CPU time went, what was uploaded or compiled,
 *   and what made each slow frame slow.
 * - **memory** shows the counts that move, per second, so a leak shows.
 * - **compare** puts a marked reading beside the live one, with the delta.
 *
 * Styling is inline rather than Tailwind: this panel mounts inside devtools
 * surfaces that the Tailwind content globs do not all cover.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 21:47:58
 * Dependents: devtools/perf/PerfOverlayHost.tsx, devtools/perf/PerfWindowBadge.tsx, devtools/perf/index.ts
 * Imports: 15 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { perfOverheadSnapshot, recordPerfOverhead } from './perfOverhead';
import { REACT_RENDER_PROFILING_REQUESTED, recordReactRender } from './reactRenderProbe';
import { isPerfMeasurementEnabled, subscribePerfMeasurement } from './perfControl';
import { PerfMeasurementComparison } from './PerfMeasurementComparison';
import { Z_INDEX } from '../../styles/zIndex';
import { getPerfSessions, subscribePerfPanelRequests, subscribePerfSessions } from './perfRegistry';
import { STALL_MS } from './frameStats';
import { classifyBottleneck, formatBytes } from './perfSession';
import type { Bottleneck, PassReading, PerfSnapshot } from './perfSession';
import type { StallRecord } from './stallLog';
import { budgetMsFor, readWork, summarizePerformance, type BudgetChoice, type WorkReading } from './diagnose';
import { measureScreenShare, type CoverageResult } from './viewCoverage';
import { captureCanvasGif, downloadBlob, GIF_CAPTURE_DEFAULTS } from './perfGif';
import { PAGE_PERF_ID, lastPageFreeze } from './pageFrameProbe';
import { explainSlowFrame, type SlowFrameExplanation } from './slowFrameDiagnosis';
import { captureJsProfile, jsProfileLines, JS_SAMPLING_REQUESTED } from './jsSelfProfile';
import { buildLiveGameplaySummary, type GameplayCauseCategory, type LiveGameplaySummary } from './world3dLivePerf';
import { getLoadFreezeSnapshot } from './loadFreezeTracker';

/** One color per verdict, so the label reads at a glance. */
const BOUND_COLOR: Record<Bottleneck, string> = {
  gpu: '#f472b6',
  cpu: '#38bdf8',
  mixed: '#a78bfa',
  headroom: '#4ade80',
  unknown: '#94a3b8',
};

/** How often the display refreshes. Four times a second reads as live. */
const POLL_MS = 250;

const STORAGE_KEY = 'aralia.perfHud';
const COLLAPSED_KEY = 'aralia.perfExplicitCollapse';
const TAB_KEY = 'aralia.perfTab';
const BUDGET_KEY = 'aralia.perfBudget';
/* MINIFIED PANEL (Remy, 2026-10-30): a fourth state beside the pill (collapsed),
 * the default panel and the maximized view. It keeps the live headline numbers
 * in a small fixed-width box. Below 40 FPS it retains the complete threshold
 * diagnosis; at higher FPS the detailed sections stay out of the way. */
const PANEL_SIZE_KEY = 'aralia.perfPanelSize';

type HudMode = 'hidden' | 'pill' | 'panel';
/** The size of the open panel. Maximized is not stored; it always opens restored. */
type PanelSize = 'default' | 'minified';
type DetailTab = 'passes' | 'groups' | 'view' | 'causes' | 'memory' | 'compare';

const TABS: { id: DetailTab; label: string; title: string }[] = [
  { id: 'passes', label: 'passes', title: 'Each render and compute pass: CPU, GPU, triangles, share of the budget' },
  { id: 'groups', label: 'groups', title: 'Triangles by the scene\'s own groups' },
  { id: 'view', label: 'view', title: 'What the camera sees: the cull, the nearest water, the screen share' },
  { id: 'causes', label: 'causes', title: 'Where the CPU went, uploads and compiles, and what made each slow frame slow' },
  { id: 'memory', label: 'memory', title: 'Geometries, textures, programs and heap, per second' },
  { id: 'compare', label: 'compare', title: 'A marked reading beside the live one, with the delta' },
];

const PANEL_W = 420;
/** Width of the minified panel: wide enough for "CPU callback 17.55 ms elapsed". */
const MINI_W = 240;
const GOOD_FPS = 55;
const POOR_FPS = 30;

/** Green at 55 fps and above, amber from 30, red below. Shared with the window badge. */
export function fpsColor(fps: number): string {
  if (fps >= GOOD_FPS) return '#4ade80';
  if (fps >= POOR_FPS) return '#fbbf24';
  return '#f87171';
}

/** Keep large scene counts readable inside the diagnostic panel. */
function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return value.toLocaleString();
}

function signed(value: number, digits = 1): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;
}

function signedCount(value: number): string {
  return `${value >= 0 ? '+' : '-'}${compactCount(Math.abs(value))}`;
}

function ms(v: number | null | undefined, digits = 2): string {
  return v === null || v === undefined ? '—' : v.toFixed(digits);
}

/** Storage can throw (a private window, blocked site data); the panel then just forgets. */
function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* the choice is simply not remembered */
  }
}

function readMode(): HudMode {
  return readStored<HudMode>(STORAGE_KEY, ['hidden', 'pill', 'panel'], 'pill');
}

/**
 * The frame-time graph.
 *
 * Bars, not a line: a line invites the eye to interpolate between frames that
 * have nothing to do with each other. The rules are the 60 Hz and 30 Hz
 * budgets, and the reader's own budget as a dashed amber line.
 */
const FrameGraph: React.FC<{ history: number[]; width: number; height: number; budgetMs: number }> = ({
  history,
  width,
  height,
  budgetMs,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [graphWidth, setGraphWidth] = useState(width);

  // Resize only this diagnostic graph. The measured scene keeps its canvas size.
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const resize = () => setGraphWidth(Math.max(1, Math.round(canvas.getBoundingClientRect().width)));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== graphWidth * dpr || canvas.height !== height * dpr) {
      canvas.width = graphWidth * dpr;
      canvas.height = height * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, graphWidth, height);

    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fillRect(0, 0, graphWidth, height);

    // The scale always covers the 30 Hz budget, so a calm scene does not draw
    // its own noise floor at full height and look alarming.
    const worst = history.reduce((a, b) => Math.max(a, b), 0);
    const top = Math.max(STALL_MS * 1.2, worst * 1.05, budgetMs * 1.2);

    for (const [lineMs, color] of [
      [1000 / 60, 'rgba(74,222,128,0.35)'],
      [STALL_MS, 'rgba(248,113,113,0.35)'],
    ] as const) {
      const y = height - (lineMs / top) * height;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(graphWidth, y + 0.5);
      ctx.stroke();
    }

    const slots = 120;
    const barW = graphWidth / slots;
    const start = Math.max(0, history.length - slots);
    for (let i = start; i < history.length; i++) {
      const v = history[i];
      const h = Math.max(1, Math.min(height, (v / top) * height));
      ctx.fillStyle = v > STALL_MS ? '#f87171' : v > budgetMs * 1.04 ? '#fbbf24' : '#38bdf8';
      ctx.fillRect((i - start) * barW, height - h, Math.max(1, barW - 0.5), h);
    }

    // The reader's budget, over the bars.
    const by = height - (budgetMs / top) * height;
    ctx.strokeStyle = '#fbbf24';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, by + 0.5);
    ctx.lineTo(graphWidth, by + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
  }, [history, graphWidth, height, budgetMs]);

  return <canvas ref={ref} style={{ width: '100%', height, display: 'block', borderRadius: 3 }} />;
};

const row: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  gap: 8,
  color: '#94a3b8',
};

const dim: React.CSSProperties = { color: '#64748b' };
const bright: React.CSSProperties = { color: '#e2e8f0' };
const rule: React.CSSProperties = { height: 1, background: '#1e293b', margin: '6px 0' };
const heading: React.CSSProperties = { fontSize: 10, letterSpacing: 0.5, color: '#7dd3fc', margin: '2px 0' };
const clip: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

// Short labels identify measured operations without guessing their underlying cause.
// Exact callback names remain accessible and in reports; unfamiliar names stay intact.
function compactContributorLabel(name: string): string {
  const draw = name.match(/^draw: \d+ objects → (.+)$/);
  if (draw) return 'Scene draw · ' + draw[1];
  if (/^MessagePort message: performWorkUntilDeadline in .+$/.test(name)) return 'Scheduler callback';
  if (/^Worker message: riverLiveClient\.ts:\d+:\d+$/.test(name)) return 'River reply handler';
  if (/^setInterval: tick in PerfOverlay\.tsx:\d+:\d+$/.test(name)) return 'Tracker polling';
  return name;
}

const LIVE_CAUSE_COLORS: Record<GameplayCauseCategory, string> = {
  'Gameplay JS': '#38bdf8',
  Shadows: '#f59e0b',
  Draw: '#a78bfa',
  'React / Page': '#fb7185',
  GPU: '#f472b6',
};

/**
 * Dedicated live-gameplay bottleneck summary shown out of the gate on World3D.
 * Surfaces the ranked gameplay JS buckets, shadow/draw costs, triangle hogs,
 * and scene counts without mixing in raw page-probe coverage noise.
 */
const LiveGameplayTrackerCard: React.FC<{ summary: LiveGameplaySummary }> = ({ summary }) => {
  const maxCauseMs = Math.max(summary.frameBudgetMs, summary.causes[0]?.ms ?? 0, 1);
  const freezeSnap = getLoadFreezeSnapshot();
  const recentFreezes = freezeSnap.freezes.slice(-6).reverse();
  const latestPhase = freezeSnap.phases[freezeSnap.phases.length - 1] ?? null;
  return (
    <section
      data-testid="perf-live-gameplay"
      aria-label="Live Gameplay FPS Tracker"
      style={{
        margin: '6px 0',
        padding: 7,
        border: '1px solid #0284c7',
        borderRadius: 4,
        background: '#0f172a',
        lineHeight: 1.4,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <strong style={{ color: '#38bdf8', letterSpacing: '0.03em' }}>LIVE GAMEPLAY TRACKER</strong>
        <span style={dim}>budget {summary.frameBudgetMs.toFixed(0)} ms</span>
      </div>
      <div style={{ color: '#f8fafc', marginBottom: 6, fontWeight: 600 }}>{summary.headline}</div>

      <div style={{ borderTop: '1px solid #1e293b', paddingTop: 5, marginBottom: 6 }}>
        <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 4 }}>TOP FPS CAUSES (ms / frame)</div>
        {summary.causes.length === 0 ? (
          <div style={dim}>Collecting live gameplay timings…</div>
        ) : (
          summary.causes.map((cause) => {
            const color = LIVE_CAUSE_COLORS[cause.category];
            const widthPct = Math.min(100, Math.max(3, Math.round((cause.ms / maxCauseMs) * 100)));
            return (
              <div key={`${cause.category}:${cause.label}`} style={{ marginBottom: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'baseline' }}>
                  <span style={{ color: '#e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cause.label}
                  </span>
                  <span style={{ color, fontWeight: 700, flex: '0 0 auto' }}>{cause.ms.toFixed(1)} ms</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{ flex: 1, height: 3, background: '#1e293b', borderRadius: 2, overflow: 'hidden' }}>
                    <div style={{ width: `${widthPct}%`, height: '100%', background: color }} />
                  </div>
                  <span style={{ color: '#64748b', fontSize: 9, flex: '0 0 auto' }}>
                    {cause.category} · {cause.detail}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div style={{ borderTop: '1px solid #1e293b', paddingTop: 5, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 10, rowGap: 2 }}>
        <span style={dim}>Chunks</span><span style={bright}>{summary.metrics.chunks}</span>
        <span style={dim}>Wildkin</span><span style={bright}>{summary.metrics.wildkin}</span>
        <span style={dim}>Villagers</span><span style={bright}>{summary.metrics.villagers}</span>
        <span style={dim}>Draw calls</span>
        <span style={bright}>{summary.metrics.drawCalls.toLocaleString()} calls · {compactCount(summary.metrics.triangles)} tris</span>
        <span style={dim}>GPU / Res</span>
        <span style={bright}>
          {summary.metrics.gpuMs !== null ? `${summary.metrics.gpuMs.toFixed(1)} ms` : '—'} · {summary.metrics.resolution}
        </span>
        <span style={dim}>MotionBricks</span><span style={bright}>{summary.metrics.motionBricks}</span>
        <span style={dim}>Tracker</span><span style={bright}>{summary.metrics.trackerOverhead}</span>
        {summary.metrics.lastSpike !== 'none' && (
          <>
            <span style={dim}>Last spike</span><span style={{ color: '#fbbf24' }}>{summary.metrics.lastSpike}</span>
          </>
        )}
      </div>

      {summary.renderPasses.length > 0 && (
        <div style={{ borderTop: '1px solid #1e293b', marginTop: 5, paddingTop: 4 }}>
          <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 2 }}>RENDER PASSES (gpu / cpu · draws · tris)</div>
          {summary.renderPasses.map((pass, idx) => (
            <div key={`${idx}:${pass.kind}:${pass.name}`} style={row}>
              <span style={{ color: pass.kind === 'shadow' ? '#f59e0b' : pass.kind === 'compute' ? '#a78bfa' : '#cbd5e1', ...clip }} title={`${pass.name} → ${pass.target}`}>
                {pass.name}
              </span>
              <span style={{ ...bright, flex: '0 0 auto' }}>
                {pass.gpuMs !== null ? `${pass.gpuMs.toFixed(1)}g/` : ''}{pass.cpuMs.toFixed(1)}c · {pass.drawCalls}d · {compactCount(pass.triangles)}
              </span>
            </div>
          ))}
        </div>
      )}

      {summary.drawCallGroups.length > 0 && (
        <div style={{ borderTop: '1px solid #1e293b', marginTop: 5, paddingTop: 4 }}>
          <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 2 }}>TOP DRAW-CALL GROUPS</div>
          {summary.drawCallGroups.map((grp, idx) => (
            <div key={`${idx}:${grp.isShadow ? 's' : 'd'}:${grp.name}`} style={row}>
              <span style={{ color: grp.isShadow ? '#f59e0b' : '#cbd5e1', ...clip }} title={grp.name}>
                {grp.name}{grp.isShadow ? ' [shadow]' : ''}
              </span>
              <span style={{ ...bright, flex: '0 0 auto' }}>
                {grp.calls.toFixed(0)} draws · {grp.ms.toFixed(1)} ms
              </span>
            </div>
          ))}
        </div>
      )}

      {summary.timerAndPageSources.length > 0 && (
        <div style={{ borderTop: '1px solid #1e293b', marginTop: 5, paddingTop: 4 }}>
          <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 2 }}>TIMERS & PAGE WORK (file:line)</div>
          {summary.timerAndPageSources.map((item) => (
            <div key={`${item.kind}:${item.label}`} style={{ marginBottom: 2 }}>
              <div style={row}>
                <span style={{ color: item.kind === 'timer' ? '#fb7185' : item.kind === 'react' ? '#c084fc' : '#cbd5e1', ...clip }} title={item.rawSource}>
                  {item.label}
                </span>
                <span style={{ ...bright, flex: '0 0 auto' }}>{item.ms.toFixed(1)} ms</span>
              </div>
              <div style={{ color: '#64748b', fontSize: 9, ...clip }} title={item.rawSource}>{item.rawSource}</div>
            </div>
          ))}
        </div>
      )}

      {summary.triangleHogs.length > 0 && (
        <div style={{ borderTop: '1px solid #1e293b', marginTop: 5, paddingTop: 4 }}>
          <div style={{ color: '#94a3b8', fontSize: 10, marginBottom: 2 }}>TOP TRIANGLE HOGS (mounted)</div>
          {summary.triangleHogs.map((hog) => (
            <div key={hog.label} style={row}>
              <span style={{ color: '#cbd5e1' }}>{hog.label}</span>
              <span style={bright}>
                {compactCount(hog.triangles)} tris ({hog.sharePct}%){hog.shadowTriangles >= 50_000 ? ` · ${compactCount(hog.shadowTriangles)} sh` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {(freezeSnap.freezes.length > 0 || freezeSnap.phases.length > 0) && (
        <div data-testid="perf-load-freeze-timeline" style={{ borderTop: '1px solid #1e293b', marginTop: 5, paddingTop: 4 }}>
          <div style={{ ...row, marginBottom: 2 }}>
            <span style={{ color: '#94a3b8', fontSize: 10 }}>LOAD &amp; FREEZE TIMELINE</span>
            <span style={dim}>
              {freezeSnap.freezes.length} freezes · {Math.round(freezeSnap.totalFreezeMs)} ms total
              {freezeSnap.freezes.length > 0 ? ` (low ${Math.round(freezeSnap.lowestFreezeMs)} · high ${Math.round(freezeSnap.worstFreezeMs)} ms)` : ''}
            </span>
          </div>
          {recentFreezes.length === 0 ? (
            <div style={dim}>
              No &ge;250 ms freezes yet{latestPhase ? ` · last phase: ${latestPhase.name}${latestPhase.detail ? ` (${latestPhase.detail})` : ''}` : ''}
            </div>
          ) : (
            recentFreezes.map((freeze) => {
              const beforeLabel = freeze.initiatedBefore
                ? `${freeze.initiatedBefore.name}${freeze.initiatedBefore.detail ? ` (${freeze.initiatedBefore.detail})` : ''}`
                : 'pre-phase startup';
              const nextLabel = freeze.nextStarted
                ? `${freeze.nextStarted.name}${freeze.nextStarted.detail ? ` (${freeze.nextStarted.detail})` : ''}`
                : 'pending…';
              return (
                <div key={freeze.id} style={{ marginBottom: 3 }}>
                  <div style={row}>
                    <span style={{ color: '#fb7185', fontWeight: 600 }}>{Math.round(freeze.durationMs)} ms hung</span>
                    <span style={dim}>@ {(freeze.startedAtMs / 1000).toFixed(1)}s</span>
                  </div>
                  <div style={{ ...clip, fontSize: 10, color: '#cbd5e1' }} title={`Before: ${beforeLabel} → Next: ${nextLabel}`}>
                    Before: {beforeLabel} &rarr; Next: {nextLabel}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
};

/** Cause, matched accounting, contributors and uncertainty stay visible.
 * Compact mode folds only corroborating samples and detailed interval bounds;
 * the complete report and full panel retain every original evidence line. */
const SlowFrameCard: React.FC<{ explanation: SlowFrameExplanation; recovered?: boolean; compact?: boolean }> = ({ explanation: e, recovered = false, compact = false }) => {
  const next = e.investigation.find(line => line.startsWith('Next:')) ?? e.investigation[0];
  const submissionContext = e.context.filter(line => line.includes('object submissions/frame')).slice(0, 1);
  // The largest exact-callback phase stays visible; additional phase notes
  // remain in supporting evidence and reports without enlarging the core.
  const phaseContext = e.context.filter(line=>line.startsWith('Renderer phases')).slice(0,1);
  const visibleContext = compact ? e.context.filter(line =>
    /^(GPU |Captured render callback|Page-only surface:|Browser report page-time |Reported browser script: |Browser script durations cover |No named script durations in this browser report)/.test(line) || submissionContext.includes(line) || phaseContext.includes(line)) : e.context;
  const visibleInvestigation = compact ? (next ? [next] : []) : e.investigation;
  const extraContext = compact ? e.context.filter(line => !visibleContext.includes(line)) : [];
  const extraInvestigation = compact ? e.investigation.filter(line => !visibleInvestigation.includes(line)) : [];
  return <section data-testid="perf-slow-explanation" aria-label={recovered ? "Previous below-40 FPS explanation" : "Below 40 FPS explanation"} data-status={recovered ? "recovered" : e.status}
    style={{ margin:'5px 0', padding:6, border:'1px solid #a16207', borderRadius:4, background:'#111827', overflowWrap:'anywhere', lineHeight:1.35 }}>
    <strong style={{color:recovered ? '#86efac' : '#fbbf24'}}>{recovered ? 'FPS RECOVERED · last slow reading' : e.retained ? 'RECENT SLOW FRAME · current FPS unavailable' : <>BELOW 40 FPS · {e.status === 'measured' ? 'measured accounting' : 'investigation open'}</>}</strong>
    <div>{e.summary}</div>
    <div data-testid="perf-slow-accounting" style={{color:'#bae6fd',margin:'3px 0'}}>{e.accounting}</div>
    {e.contributors.map((line,i)=>{
      // Every name and cost remains in the accessible text. Two columns keep
      // long source paths from pushing the explanation below a small viewport;
      // the full name is also available on hover and in the complete report.
      // A retained stall describes one captured callback, never a rolling sample.
      // Keep that unit explicit while reusing the same short operation labels.
      const cells = compact ? (e.retained
        ? line.match(/^(.*): ([0-9.]+ ms) in the captured callback \(nested context\)$/)
        : line.match(/^(.*): ([0-9.]+ ms\/(?:present sample|frame))(?: \((?:render part; separate rolling window|exclusive page work)\))?$/)) : null;
      // Cost-only polls preserve the row, including hover and assistive-tool context.
      return <div key={cells ? cells[1]+':'+i : line} style={cells ? {display:'flex',gap:5,alignItems:'baseline'} : undefined}>
        <span style={{color:'#7dd3fc'}}>{i+1}. </span>
        {cells ? <><span title={cells[1]} style={{...clip,flex:1,minWidth:0}}>
          {compactContributorLabel(cells[1]) === cells[1] ? cells[1] : <>
            <span aria-hidden="true">{compactContributorLabel(cells[1])}</span>
            <span className="sr-only">{cells[1]}</span>
          </>}
        </span>
          <span style={{flex:'0 0 auto',color:'#e2e8f0'}}>{e.retained ? cells[2]+' captured' : cells[2].replace('present sample','sample')}</span></> : line}
      </div>;
    })}
    {compact && e.contributors.length > 0 && <div style={dim}>{e.retained
      ? 'Captured parts: elapsed ms in one render callback; nested context, not additive frame time. CPU saturation is not established.'
      : 'Render parts: separate rolling ms/sample. Page work: matched exclusive ms/frame. Timings overlap; CPU saturation is not established.'}</div>}
    {visibleContext.length>0 && <div style={{borderTop:'1px solid #334155',marginTop:3,paddingTop:3,color:'#cbd5e1'}}>
      <strong>Supporting evidence (not additive)</strong>
      {visibleContext.map(line=><div key={line}>{line}</div>)}
    </div>}
    {visibleInvestigation.length>0 && <div data-testid="perf-slow-investigation" style={{borderTop:'1px solid #334155',marginTop:3,paddingTop:3,color:'#fde68a'}}>
      <strong>Missing evidence / next investigation</strong>
      {compact && e.status === 'incomplete' && <div>Evidence is incomplete; unmeasured script, browser and driver shares remain unknown.</div>}
      {visibleInvestigation.map(line=><div key={line}>{line}</div>)}
    </div>}
    {compact && (extraContext.length>0 || extraInvestigation.length>0) && <details data-testid="perf-slow-supporting-details" style={{marginTop:4}}>
      <summary style={{color:'#7dd3fc',cursor:'pointer'}}>Supporting measurements and unresolved intervals</summary>
      {extraContext.length>0 && <div><strong>Supporting measurements (not additive)</strong>{extraContext.map(line=><div key={line}>{line}</div>)}</div>}
      {extraInvestigation.length>0 && <div><strong>Unresolved measurements and interval bounds</strong>{extraInvestigation.map(line=><div key={line}>{line}</div>)}</div>}
    </details>}
    {/* This record describes investigations, not a diagnosis of this frame. */}
    <a href={import.meta.env.BASE_URL + 'docs/architecture/domains/perf-tools.md#agent-readable-diagnosis-below-40-fps'}
      target="_blank" rel="noreferrer" style={{display:'block',marginTop:4,color:'#7dd3fc'}}>
      Investigation record · measured controls and limits
    </a>
  </section>;
};

// Native disclosures keep their own open state through the live polling updates.
// Only presentation changes: hidden readings still update and remain in reports.
const DetailSection: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <details style={{ marginTop: 5, borderTop: '1px solid #1e293b' }}>
    <summary style={{ color: '#7dd3fc', cursor: 'pointer', padding: '5px 2px', fontWeight: 700 }}>
      {label}
    </summary>
    <div style={{ padding: '0 2px 4px' }}>{children}</div>
  </details>
);

/** Same-window accounting is separate from rolling CPU/GPU averages. */
const FrameBreakdown: React.FC<{ a: NonNullable<PerfSnapshot['attribution']> }> = ({a}) => {
  const rows=[{name:'Render callbacks/submission',ms:a.callbackMs,color:'#38bdf8'},
    {name:'Other page work',ms:a.outsideScriptMs,color:'#c084fc'},
    {name:'Browser rendering',ms:a.browserRenderingMs,color:'#4ade80'},
    {name:'Still unexplained',ms:a.unknownMs,color:'#fbbf24'}];
  return <div data-testid="perf-frame-accounting" style={{marginTop:6}}>
    <strong style={{color:'#7dd3fc'}}>Where the frame time went</strong>
    <div style={dim}>{a.frames} matched intervals · {a.meanFrameMs.toFixed(1)} ms/frame</div>
    <div aria-hidden="true" style={{display:'flex',height:5,margin:'5px 0',background:'#1e293b',borderRadius:2,overflow:'hidden'}}>
      {rows.map(r=><span key={r.name} style={{width:(100*r.ms/Math.max(.001,a.meanFrameMs))+'%',background:r.color}}/>)}
    </div>
    {rows.map(r=><div key={r.name} style={{...row,color:r.color}}><span>{r.name}</span><span>{r.ms.toFixed(1)} ms</span></div>)}
    <div style={dim}>Overlaps counted once. GPU work overlaps these times; unexplained time is not proven idle.</div>
  </div>;
};

/** Short enough for the panel. The full sentence lives in the report. */
const SHORT_UNAVAILABLE: Record<string, string> = {
  'no-extension': 'browser withholds the clock',
  'no-webgl2': 'not WebGL2',
  // Short form of GPU_UNAVAILABLE_TEXT.webgpu in perfSession.ts.
  webgpu: 'WebGPU clock unavailable or owned',
  'no-context': 'no context',
  disabled: 'off for this surface',
};

const button: React.CSSProperties = {
  flex: 1,
  padding: '3px 0',
  fontSize: 10,
  fontFamily: 'inherit',
  color: '#cbd5e1',
  background: 'rgba(30,41,59,0.9)',
  border: '1px solid #334155',
  borderRadius: 3,
  cursor: 'pointer',
};

/** A pinned header action: the shared button look, sized to its label (2026-11-04). */
const pinnedButton: React.CSSProperties = { ...button, flex: '0 0 auto', padding: '2px 8px' };

const chip = (on: boolean): React.CSSProperties => ({
  ...button,
  flex: '0 0 auto',
  padding: '1px 6px',
  color: on ? '#0f172a' : '#cbd5e1',
  background: on ? '#7dd3fc' : 'rgba(30,41,59,0.9)',
});

/** A thin bar of `share` (0 to 1+), red past 1. */
const Bar: React.FC<{ share: number; width?: number }> = ({ share, width = 40 }) => (
  <span
    style={{
      display: 'inline-block',
      width,
      height: 6,
      background: '#1e293b',
      borderRadius: 2,
      position: 'relative',
      verticalAlign: 'middle',
      flex: '0 0 auto',
    }}
  >
    <span
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        bottom: 0,
        width: `${Math.min(1, Math.max(0, share)) * 100}%`,
        background: share > 1 ? '#f87171' : share > 0.5 ? '#fbbf24' : '#38bdf8',
        borderRadius: 2,
      }}
    />
  </span>
);

/**
 * One slow frame.
 *
 * The headline is the cost that MOVED, not the largest cost. A span that always
 * takes 20 ms did not cause this frame; a span that jumped from 2 ms to 20 did.
 */
const StallRow: React.FC<{ rec: StallRecord; detail?: boolean }> = ({ rec, detail = false }) => {
  const top = rec.contributors[0];
  const over = rec.frameMs - rec.baselineMs;
  return (
    <div style={{ marginBottom: detail ? 4 : 0 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
        <span style={{ color: '#f87171', width: 52, flex: '0 0 auto' }}>{rec.frameMs.toFixed(1)} ms</span>
        {top ? (
          <>
            <span
              style={{ ...bright, ...clip }}
              title={`${top.valueMs.toFixed(1)} ms against a usual ${top.baselineMs.toFixed(1)} ms · frame ran ${over.toFixed(1)} ms over`}
            >
              {top.name}
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ color: '#fbbf24', flex: '0 0 auto' }}>+{top.deltaMs.toFixed(1)}</span>
          </>
        ) : (
          <span style={dim}>nothing measured explains it</span>
        )}
      </div>
      {detail &&
        rec.contributors.slice(1, 4).map((c) => (
          <div key={c.name} style={{ display: 'flex', gap: 6, paddingLeft: 58, color: '#94a3b8' }}>
            <span style={clip} title={`${c.valueMs.toFixed(1)} ms against a usual ${c.baselineMs.toFixed(1)} ms`}>
              {c.name}
            </span>
            <span style={{ flex: 1 }} />
            <span style={{ flex: '0 0 auto' }}>+{c.deltaMs.toFixed(1)}</span>
          </div>
        ))}
      {detail &&
        rec.notes.map((n) => (
          <div key={n} style={{ paddingLeft: 58, color: '#a78bfa', ...clip }} title={n}>
            also: {n}
          </div>
        ))}
    </div>
  );
};

// ── 1. The vsync floor, the work, the wait, the headroom ─────────────────────

const VsyncBlock: React.FC<{ s: PerfSnapshot; work: WorkReading }> = ({ s, work }) => {
  const v = s.vsync;
  const headroomColor =
    work.headroomShare === null ? '#94a3b8' : work.headroomShare < 0 ? '#f87171' : work.headroomShare < 0.15 ? '#fbbf24' : '#4ade80';
  return (
    <div style={{ marginTop: 4, padding: '4px 6px', background: 'rgba(15,23,42,0.7)', border: '1px solid #1e293b', borderRadius: 3 }}>
      {v.locked && v.intervalMs !== null ? (
        <div
          style={{ color: '#fbbf24' }}
          title="Inferred pacing rhythm, not a monitor measurement. Scheduling, throttling and rendering can share this rhythm."
        >
          inferred rhythm · {v.hz} Hz · {v.refreshesPerFrame} refresh{v.refreshesPerFrame === 1 ? '' : 'es'} a frame
          <span style={dim}> ({Math.round(v.lockedShare * 100)}% of frames)</span>
        </div>
      ) : (
        <div style={{ color: '#94a3b8' }} title="Frame intervals include work, browser scheduling and waiting. An unlocked rhythm does not identify their shares.">
          no stable pacing rhythm · cause unresolved
        </div>
      )}
      {work.busiestMs !== null ? (
        <>
          <div style={row}>
            <span>largest measured side</span>
            <span style={bright} title="CPU and GPU may overlap. Callback elapsed time can include GPU waiting; these measurements do not prove which side limits throughput.">
              {work.busiestSide === 'gpu' ? 'GPU' : 'CPU'} {work.busiestMs.toFixed(2)} ms
              <span style={dim}>
                {work.serialMs !== null ? ` · ${work.serialMs.toFixed(1)} in series` : ' · GPU not measured'}
              </span>
            </span>
          </div>
          {work.waitMs !== null && (
            <div style={row}>
              <span>clock difference</span>
              <span style={bright} title="Frame interval minus the longer rolling render clock. This does not identify idle, scheduling, GPU or display waiting.">{work.waitMs.toFixed(2)} ms · cause unmeasured</span>
            </div>
          )}
          <div style={{ color: headroomColor, marginTop: 2 }}>
            <span>measured budget margin · </span>
            <span style={{ color: headroomColor, fontWeight: 700 }}>
              {work.headroomMs !== null && work.headroomMs >= 0 ? '' : 'over by '}
              {Math.abs(work.headroomMs ?? 0).toFixed(2)} ms · {Math.round(Math.abs(work.headroomShare ?? 0) * 100)}%
              <span style={{ ...dim, fontWeight: 400 }}>
                {' '}of {work.budgetMs.toFixed(1)} ms{work.gpuMeasured ? '' : ' · CPU side only: GPU not measured'}
              </span>
            </span>
          </div>
        </>
      ) : (
        <div style={dim}>work: waiting for the first CPU reading…</div>
      )}
    </div>
  );
};

// ── 2 and 5. Passes against the budget ────────────────────────────────────────

const PassesTab: React.FC<{ s: PerfSnapshot; budgetMs: number }> = ({ s, budgetMs }) => {
  if (s.passes.length === 0) return <div style={dim}>No pass has been measured yet.</div>;
  const unnamed = s.passes.some((p) => p.name.includes('target #'));
  const totalCpu = s.passes.reduce((a, p) => a + p.cpuMs, 0);
  const timed = s.passes.filter((p) => p.gpuMs !== null);
  const totalGpu = timed.length ? timed.reduce((a, p) => a + (p.gpuMs ?? 0), 0) : null;
  const col: React.CSSProperties = { width: 40, flex: '0 0 auto', textAlign: 'right' };
  return (
    <>
      <div style={{ display: 'flex', gap: 4, ...dim, fontSize: 10 }}>
        <span style={{ flex: 1 }}>pass (in order)</span>
        <span style={col}>cpu</span>
        <span style={col}>gpu</span>
        <span style={{ ...col, width: 44 }}>tris</span>
        <span style={{ ...col, width: 40 }}>budget</span>
      </div>
      {s.passes.map((p: PassReading) => {
        const cost = p.gpuMs ?? p.cpuMs;
        const share = budgetMs > 0 ? cost / budgetMs : 0;
        return (
          <div key={p.key} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <span
              style={{ flex: 1, paddingLeft: p.depth * 8, color: p.kind === 'compute' ? '#a78bfa' : p.kind === 'shadow' ? '#f472b6' : '#cbd5e1', ...clip }}
              title={`${p.name}\n→ ${p.target} · ${p.drawCalls} draws${p.lines ? ` · ${p.lines} lines` : ''}${p.runShare < 0.95 ? `\nran in ${Math.round(p.runShare * 100)}% of recent frames` : ''}`}
            >
              {p.name}
              {p.runShare < 0.95 && <span style={dim}> ·{Math.round(p.runShare * 100)}%</span>}
            </span>
            <span style={{ ...col, ...bright }}>{p.cpuMs.toFixed(2)}</span>
            <span style={{ ...col, color: p.gpuMs === null ? '#475569' : '#e2e8f0' }}>{ms(p.gpuMs)}</span>
            <span style={{ ...col, width: 44, ...bright }}>{compactCount(p.triangles)}</span>
            <span style={{ ...col, width: 40, display: 'flex', justifyContent: 'flex-end' }} title={`${Math.round(share * 100)}% of the ${budgetMs.toFixed(1)} ms budget (${p.gpuMs !== null ? 'GPU' : 'CPU'} time)`}>
              <Bar share={share} width={36} />
            </span>
          </div>
        );
      })}
      <div style={{ ...rule, margin: '4px 0' }} />
      <div style={row}>
        <span>all passes</span>
        <span style={bright}>
          cpu {totalCpu.toFixed(2)} · gpu {ms(totalGpu)} ms
          <span style={dim}> of {budgetMs.toFixed(1)}</span>
        </span>
      </div>
      <div style={{ ...dim, fontSize: 10, marginTop: 2 }}>
        {s.passGpuNote
          ? `GPU per pass: ${s.passGpuNote}.`
          : 'GPU per pass uses the available WebGL timer or WebGPU timestamp query. GPU work between timed passes is not covered.'}
        {unnamed && ' Name a pass with userData.perfPass or renderTarget.texture.name.'}
      </div>
    </>
  );
};

// ── 3. Triangles by group ─────────────────────────────────────────────────────

const GroupsTab: React.FC<{ s: PerfSnapshot }> = ({ s }) => {
  const inv = s.inventory;
  if (!inv) return <div style={dim}>Walking the scenes (once a second, between frames)…</div>;
  const total = Math.max(1, inv.mountedTriangles);
  const unnamed = inv.groups.find((g) => g.name === 'unnamed');
  const col: React.CSSProperties = { width: 48, flex: '0 0 auto', textAlign: 'right' };
  return (
    <>
      <div style={{ display: 'flex', gap: 4, ...dim, fontSize: 10 }}>
        <span style={{ flex: 1 }}>group</span>
        <span style={col}>tris</span>
        <span style={col}>in view</span>
        <span style={{ ...col, width: 36 }}>share</span>
      </div>
      {inv.groups.slice(0, 12).map((g) => (
        <React.Fragment key={g.name}>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <span
              style={{ flex: 1, color: g.source === 'unnamed' ? '#fbbf24' : '#cbd5e1', ...clip }}
              title={`${g.meshes} meshes · ${g.instances} instances · ${g.shadowCasters} cast shadows · named by ${g.source}`}
            >
              {g.name}
              {g.source === 'ancestor' && <span style={dim}> (parent)</span>}
              {g.source === 'tag' && <span style={dim}> (tag)</span>}
            </span>
            <span style={{ ...col, ...bright }}>{compactCount(g.triangles)}</span>
            <span style={{ ...col, ...bright }}>{compactCount(g.inViewTriangles)}</span>
            <span style={{ ...col, width: 36, display: 'flex', justifyContent: 'flex-end' }}>
              <Bar share={g.triangles / total} width={32} />
            </span>
          </div>
          {g.name === 'unnamed' &&
            inv.unnamed.slice(0, 4).map((u) => (
              <div key={u.kind} style={{ display: 'flex', gap: 4, paddingLeft: 10, color: '#94a3b8', fontSize: 10 }}>
                <span style={{ flex: 1, ...clip }} title={u.kind}>
                  {u.kind}
                </span>
                <span>
                  {u.meshes}× · {compactCount(u.triangles)}
                </span>
              </div>
            ))}
        </React.Fragment>
      ))}
      <div style={{ ...dim, fontSize: 10, marginTop: 3 }}>
        {inv.objects.toLocaleString()} objects · walk {inv.tookMs.toFixed(1)} ms, once a second between frames.
        {unnamed && unnamed.triangles / total > 0.5 && ' Most triangles are unnamed: set object.name or userData.perfGroup.'}
      </div>
    </>
  );
};

// ── 6. What the camera sees ───────────────────────────────────────────────────

const ViewTab: React.FC<{
  s: PerfSnapshot;
  coverage: CoverageResult | { error: string } | null;
  measuring: boolean;
  onMeasure: () => void;
}> = ({ s, coverage, measuring, onMeasure }) => {
  const inv = s.inventory;
  return (
    <>
      {!inv && <div style={dim}>Walking the scenes…</div>}
      {inv &&
        inv.scenes
          .filter((sc) => sc.mountedTriangles > 16)
          .map((sc) => {
            const drawnBy = s.passes
              .filter((p) => p.sceneKey === sc.sceneKey)
              .sort((a, b) => b.triangles - a.triangles)[0];
            const culled = sc.mountedTriangles > 0 ? 1 - sc.inViewTriangles / sc.mountedTriangles : 0;
            return (
              <div key={sc.sceneKey} style={{ marginBottom: 3 }}>
                <div style={{ color: '#cbd5e1', ...clip }} title={`scene "${sc.label}" judged through ${sc.camera}`}>
                  {sc.label} <span style={dim}>via {sc.camera}</span>
                </div>
                <div style={row}>
                  <span>mounted · in view · drawn</span>
                  <span style={bright}>
                    {compactCount(sc.mountedTriangles)} · {compactCount(sc.inViewTriangles)} ·{' '}
                    {drawnBy ? compactCount(drawnBy.triangles) : '—'}
                  </span>
                </div>
                <div style={{ ...dim, fontSize: 10, ...clip }}>
                  the cull leaves out {Math.round(culled * 100)}% of the mounted triangles
                  {drawnBy ? ` · drawn in "${drawnBy.name}"` : ''}
                  {sc.unknownBounds ? ` · ${sc.unknownBounds} objects without bounds counted as in view` : ''}
                </div>
              </div>
            );
          })}
      {inv && (
        <div style={row}>
          <span>nearest water</span>
          <span style={inv.nearestWater ? bright : dim}>
            {inv.nearestWater
              ? `${inv.nearestWater.distanceM.toFixed(1)} m (${inv.nearestWater.group})`
              : inv.waterNamed
                ? 'no bounds yet'
                : 'no group is named water'}
          </span>
        </div>
      )}
      <div style={{ ...rule, margin: '5px 0' }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ flex: 1, color: '#94a3b8' }}>share of the screen</span>
        <button type="button" style={{ ...button, flex: '0 0 auto', padding: '1px 8px' }} onClick={onMeasure} disabled={measuring}
          title="Draw the camera's view once, one flat color per group, and count the pixels">
          {measuring ? 'measuring…' : 'measure'}
        </button>
      </div>
      {coverage && 'error' in coverage && <div style={{ color: '#fbbf24' }}>{coverage.error}</div>}
      {coverage && !('error' in coverage) && (
        <>
          {coverage.shares.slice(0, 7).map((c) => (
            <div key={c.group} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ flex: 1, color: /water|sea|ocean|river/i.test(c.group) ? '#38bdf8' : '#cbd5e1', ...clip }}>{c.group}</span>
              <span style={bright}>{(c.share * 100).toFixed(1)}%</span>
              <Bar share={c.share} width={40} />
            </div>
          ))}
          <div style={{ ...dim, fontSize: 10 }}>
            {coverage.width}×{coverage.height} ID render via {coverage.camera} · {coverage.tookMs.toFixed(0)} ms · visible surfaces only
          </div>
        </>
      )}
    </>
  );
};

/**
 * Freeze only the displayed evidence while someone reads it. Measurement and the
 * scene keep running; late GPU attribution must not mutate a held frame either.
 */
const copySlowFrames = (records: StallRecord[]) => records.map(rec => ({
  ...rec, contributors: rec.contributors.map(c => ({ ...c })), notes: [...rec.notes],
}));

export const SlowFrameLog: React.FC<{ records: StallRecord[] }> = ({ records }) => {
  const viewport = useRef<HTMLDivElement>(null);
  const latest = useRef(records);
  latest.current = records;
  const [shown, setShown] = useState(() => copySlowFrames(records));
  const [held, setHeld] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reading = hovered || focused;
  useEffect(() => {
    if (held || reading) return;
    // The rest of the HUD polls four times a second. This evidence list has its
    // own slower presentation clock, so new frames cannot constantly replace it.
    const timer = window.setInterval(() => setShown(copySlowFrames(latest.current)), 3000);
    return () => window.clearInterval(timer);
  }, [held, reading]);

  const causes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rec of shown) {
      for (const name of new Set(rec.contributors.map(c => c.name))) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    // Alphabetical order keeps recurring names in a predictable order when the
    // leading cause changes. Counts describe appearances, not additive costs.
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);
  const newer = records.filter(rec => rec.frame > (shown[0]?.frame ?? -1)).length;
  return <DetailSection label="Slow frames (newest first)">
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 28 }}>
      <button type="button" style={{ ...button, flex: '0 0 auto' }} aria-pressed={held}
        onClick={() => {
          if (held) {
            setShown(copySlowFrames(latest.current));
            if (viewport.current) viewport.current.scrollTop = 0;
          }
          setHeld(!held);
        }}>{held ? 'Resume list' : 'Hold list'}</button>
      <span style={{ ...dim, ...clip, fontSize: 10, minWidth: 0 }}>
        {held ? 'Held' : reading ? 'Reading — held' : 'Refreshes every 3 s'} · {newer} newer retained
      </span>
    </div>
    <div style={{ ...dim, fontSize: 10, marginBottom: 5 }}>Only this list holds. Scene and measurements stay live. Hover or focus the list to read.</div>
    <div ref={viewport} role="region" aria-label="Slow frame evidence" tabIndex={0} aria-live="off"
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      style={{ height: 320, overflowY: 'scroll', overflowX: 'hidden', scrollbarGutter: 'stable',
        overflowAnchor: 'none', boxSizing: 'border-box', border: '1px solid #1e293b', borderRadius: 3, padding: 6 }}>
      <div style={heading}>RECURRING MEASURED CONTRIBUTORS</div>
      <div style={{ ...dim, fontSize: 10 }}>Appearances across these {shown.length} retained frames; a frame can have several contributors.</div>
      {causes.map(([name, count]) => <div key={name} style={{ ...row, marginTop: 3 }}>
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{name}</span>
        <span style={{ ...bright, flex: '0 0 auto' }}>{count}/{shown.length}</span>
      </div>)}
      <div style={{ ...rule, margin: '8px 0' }} />
      {shown.length === 0 && <div style={dim}>None in the window.</div>}
      {shown.map(rec => <div key={rec.frame} style={{ borderBottom: '1px solid #1e293b', marginBottom: 6 }}>
        <div style={{ ...dim, fontSize: 10 }}>Frame #{rec.frame}</div>
        <StallRow rec={rec} detail />
      </div>)}
    </div>
    <div style={{ ...dim, fontSize: 10, marginTop: 4 }}>
      Each entry is a different frame; its headline is the measured cost that rose most above its usual value.
      Unexplained time stays outside the measured frame. Full evidence remains in the copied report.
    </div>
  </DetailSection>;
};

// ── 4. Causes ─────────────────────────────────────────────────────────────────

const CausesTab: React.FC<{ s: PerfSnapshot }> = ({ s }) => {
  const cpu = Math.max(0.001, s.cpuMs ?? 0);
  const c1 = s.costs.lastSecond;
  const c10 = s.costs.lastTenSeconds;
  return (
    <>
      <div style={heading}>RENDER PARTS (ms/present sample)</div>
      <div style={dim}>Conditional rolling means include only samples containing each part. These are not additive matched-frame shares; bars compare separate clocks.</div>
      {s.cpuParts.length === 0 && <div style={dim}>No parts measured yet.</div>}
      {s.cpuParts.slice(0, 8).map((p) => (
        <div key={p.name} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ flex: 1, color: '#cbd5e1', ...clip }} title={p.name}>
            {p.name}
          </span>
          <span style={bright}>{p.ms.toFixed(2)}</span>
          <Bar share={p.ms / cpu} width={32} />
        </div>
      ))}
      <DetailSection label="Uploads and compiles">
        <div style={row}>
          <span>last second</span>
          <span style={bright}>
            tex {c1.textureUploads} ({formatBytes(c1.textureBytes)}) · buf {formatBytes(c1.bufferBytes)} · compiles {c1.compiles}
          </span>
        </div>
        <div style={row}>
          <span>last 10 s</span>
          <span style={bright} title={`texture ${c10.textureUploadMs.toFixed(1)} ms · buffer ${c10.bufferUploadMs.toFixed(1)} ms · compile ${c10.compileMs.toFixed(1)} ms`}>
            {c10.textureUploadMs.toFixed(1)} + {c10.bufferUploadMs.toFixed(1)} + {c10.compileMs.toFixed(1)} ms
            {c10.programsAdded > 0 ? ` · +${c10.programsAdded} prog` : ''}
          </span>
        </div>
      </DetailSection>
      <SlowFrameLog key={s.id} records={s.stallLog} />
    </>
  );
};

// ── 7. Memory that moves ──────────────────────────────────────────────────────

const MemoryTab: React.FC<{ s: PerfSnapshot }> = ({ s }) => {
  const m = s.memory;
  const rows: { name: string; now: string; last: number | null; per10: number | null; grow: boolean; unit: string }[] = [
    { name: 'geometries', now: String(s.counters.geometries), last: m.lastSecond?.geometries ?? null, per10: m.perSecondOver10s?.geometries ?? null, grow: m.growing.includes('geometries'), unit: '' },
    { name: 'textures', now: String(s.counters.textures), last: m.lastSecond?.textures ?? null, per10: m.perSecondOver10s?.textures ?? null, grow: m.growing.includes('textures'), unit: '' },
    { name: 'programs', now: s.counters.programs === null ? '—' : String(s.counters.programs), last: m.lastSecond?.programs ?? null, per10: m.perSecondOver10s?.programs ?? null, grow: m.growing.includes('programs'), unit: '' },
    { name: 'heap', now: s.heapMB === null ? '—' : `${s.heapMB.toFixed(0)} MB`, last: m.lastSecond?.heapMB ?? null, per10: m.perSecondOver10s?.heapMB ?? null, grow: m.growing.includes('heap'), unit: ' MB' },
  ];
  const col: React.CSSProperties = { width: 62, flex: '0 0 auto', textAlign: 'right' };
  const fmt = (v: number | null, unit: string) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(unit ? 2 : 1)}${unit}`);
  return (
    <>
      <div style={{ display: 'flex', gap: 4, ...dim, fontSize: 10 }}>
        <span style={{ flex: 1 }}>count</span>
        <span style={col}>now</span>
        <span style={col} title="Change over the last second">last 1 s</span>
        <span style={col} title="Mean change per second over the last ten seconds">10 s /s</span>
      </div>
      {rows.map((r) => (
        <div key={r.name} style={{ display: 'flex', gap: 4, color: r.grow ? '#f87171' : '#cbd5e1' }}>
          <span style={{ flex: 1 }} title={r.grow ? 'grew in every one of the last ten seconds: a leak, or a scene still loading' : ''}>
            {r.name}
            {r.grow && ' · growing'}
          </span>
          <span style={{ ...col, ...bright }}>{r.now}</span>
          <span style={col}>{fmt(r.last, r.unit)}</span>
          <span style={col}>{fmt(r.per10, r.unit)}</span>
        </div>
      ))}
      <div style={{ ...dim, fontSize: 10, marginTop: 3 }}>
        {m.heapCoarse
          ? 'The heap reading is coarse in this browser (Chrome without --enable-precise-memory-info), so a garbage collection cannot show.'
          : 'A heap fall of 1 MB or more in one frame is named on the slow frame as a garbage collection.'}
      </div>
    </>
  );
};

// ── 8. Compare ────────────────────────────────────────────────────────────────

const CompareTab: React.FC<{ s: PerfSnapshot; base: PerfSnapshot | null; baseAt: number | null; budgetMs: number; onMark: () => void }> = ({
  s,
  base,
  baseAt,
  budgetMs,
  onMark,
}) => {
  if (!base) {
    return (
      <>
        <div style={dim}>
          Mark a steady, visible view. Change one thing, keep camera, size and solver pace constant, then allow 120 measured frames before comparing. This is an observation, not proof of causality.
        </div>
        <button type="button" style={{ ...button, marginTop: 5, flex: '0 0 auto', padding: '2px 10px' }} onClick={onMark}>
          mark now
        </button>
      </>
    );
  }
  const w0 = readWork(base.frame.meanMs, base.gpu.meanMs, base.cpuMs, base.vsync, budgetMs);
  const w1 = readWork(s.frame.meanMs, s.gpu.meanMs, s.cpuMs, s.vsync, budgetMs);
  type Line = { name: string; a: number | null; b: number | null; digits: number; lowerIsBetter: boolean; count?: boolean };
  const lines: Line[] = [
    { name: 'fps', a: base.frame.fps, b: s.frame.fps, digits: 1, lowerIsBetter: false },
    { name: 'frame mean ms', a: base.frame.meanMs, b: s.frame.meanMs, digits: 2, lowerIsBetter: true },
    { name: 'frame p95 ms', a: base.frame.p95Ms, b: s.frame.p95Ms, digits: 2, lowerIsBetter: true },
    { name: 'GPU ms', a: base.gpu.meanMs, b: s.gpu.meanMs, digits: 2, lowerIsBetter: true },
    { name: 'CPU ms', a: base.cpuMs, b: s.cpuMs, digits: 2, lowerIsBetter: true },
    { name: 'longer side ms', a: w0.busiestMs, b: w1.busiestMs, digits: 2, lowerIsBetter: true },
    { name: 'draws', a: base.counters.drawCalls, b: s.counters.drawCalls, digits: 0, lowerIsBetter: true, count: true },
    { name: 'triangles', a: base.counters.triangles, b: s.counters.triangles, digits: 0, lowerIsBetter: true, count: true },
    { name: 'geometries', a: base.counters.geometries, b: s.counters.geometries, digits: 0, lowerIsBetter: true, count: true },
    { name: 'textures', a: base.counters.textures, b: s.counters.textures, digits: 0, lowerIsBetter: true, count: true },
  ];
  for (const p of s.passes) {
    const q = base.passes.find((x) => x.key === p.key);
    if (!q) continue;
    const useGpu = p.gpuMs !== null && q.gpuMs !== null;
    lines.push({ name: `${useGpu ? 'gpu' : 'cpu'}: ${p.name}`, a: useGpu ? q.gpuMs : q.cpuMs, b: useGpu ? p.gpuMs : p.cpuMs, digits: 2, lowerIsBetter: true });
  }
  const col: React.CSSProperties = { width: 56, flex: '0 0 auto', textAlign: 'right' };
  const fmt = (v: number | null, l: Line) => (v === null ? '—' : l.count ? compactCount(v) : v.toFixed(l.digits));
  return (
    <>
      <div style={{ display: 'flex', gap: 4, ...dim, fontSize: 10 }}>
        <span style={{ flex: 1 }}>marked {baseAt !== null ? `${Math.round((performance.now() - baseAt) / 1000)} s ago` : ''}</span>
        <span style={col}>marked</span>
        <span style={col}>live</span>
        <span style={col}>delta</span>
      </div>
      {lines.map((l) => {
        const d = l.a !== null && l.b !== null ? l.b - l.a : null;
        const better = d === null || d === 0 ? null : l.lowerIsBetter ? d < 0 : d > 0;
        return (
          <div key={l.name} style={{ display: 'flex', gap: 4 }}>
            <span style={{ flex: 1, color: '#cbd5e1', ...clip }} title={l.name}>
              {l.name}
            </span>
            <span style={col}>{fmt(l.a, l)}</span>
            <span style={{ ...col, ...bright }}>{fmt(l.b, l)}</span>
            <span style={{ ...col, color: better === null ? '#64748b' : better ? '#4ade80' : '#f87171' }}>
              {d === null ? '—' : l.count ? signedCount(d) : signed(d, l.digits)}
            </span>
          </div>
        );
      })}
      <div style={{ ...dim, fontSize: 10, marginTop: 3 }}>
        One pair proves nothing on a shared GPU: alternate A B A B with vsync off (--disable-gpu-vsync
        --disable-frame-rate-limit), in the same minutes, and read the spread between the two As. A number on the
        16.7 or 33.3 ms floor is a lower bound, not a cost.
      </div>
    </>
  );
};

/**
 * The display itself.
 *
 * Mount it through `PerfOverlayHost`, never straight into a page tree. The
 * host gives it a React root of its own, which stops its refresh timer from
 * restarting the page's own render work. `PerfOverlayHost.tsx` records what
 * that cost when the two shared a root.
 */
/** Keep selection policy identical for polling and rendering. */
function selectedPerfSnapshot(snapshots: PerfSnapshot[], activeId: string | null): PerfSnapshot | null {
  return snapshots.find(s=>s.id===activeId) ?? snapshots.find(s=>s.live && s.id!==PAGE_PERF_ID)
    ?? snapshots.find(s=>s.live) ?? snapshots.find(s=>s.id!==PAGE_PERF_ID) ?? snapshots[0] ?? null;
}
type HudReadings = { snapshots: PerfSnapshot[]; diagnosis: { snapshot: PerfSnapshot;
  current: SlowFrameExplanation | null; previous: SlowFrameExplanation | null } | null };

const PerfOverlayBody: React.FC<{ onCompareMeasurement: () => void; keepSetupControlsClear?: boolean; dockPlayWarning?: boolean }> = ({ onCompareMeasurement, keepSetupControlsClear, dockPlayWarning }) => {
  const measurementEnabled = React.useSyncExternalStore(subscribePerfMeasurement, isPerfMeasurementEnabled, () => true);
  const [mode, setMode] = useState<HudMode>(() => readMode());
  // A person closing the diagnosis owns that choice, including after reload.
  // Automatic slow-frame alerts must not fight them on the next sample.
  const [explicitCollapse, setExplicitCollapse] = useState(() => readStored(COLLAPSED_KEY, ['yes','no'], 'no') === 'yes');
  // Maximizing changes this portal's layout only. It never pauses, hides, resizes
  // or remounts the scene, and keeps the chosen tab and disclosure states intact.
  const [maximized, setMaximized] = useState(false);
  // A mandatory slow-frame explanation must remain movable when a game
  // window opens beneath it. This changes only the diagnostic panel.
  const [dock, setDock] = useState<'right' | 'left' | 'center'>('right');
  // Native trade controls were covered at every fixed dock. This handle moves
  // only the diagnostic portal; content remains selectable and the game keeps
  // its viewport, scene, input ownership and state. Docking clears free placement.
  const [floating, setFloating] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  useEffect(() => {
    const resize = () => setFloating(value => value ? { ...value } : null);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    if (!maximized || mode !== 'panel') return;
    const restore = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setMaximized(false);
    };
    window.addEventListener('keydown', restore);
    return () => window.removeEventListener('keydown', restore);
  }, [maximized, mode]);
  // Retain the last slow reading through recovery so crossing 40 cannot flash
  // between a large panel and a pill. Recovery is labelled; only the user
  // collapses it. A reset, stopped/removed surface or bypass clears the history.
  const [readings, setReadings] = useState<HudReadings>({snapshots:[],diagnosis:null});
  const snapshots = readings.snapshots;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showAllSurfaces, setShowAllSurfaces] = useState(false);
  const [capture, setCapture] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const [copyPending, setCopyPending] = useState(false);
  /* CAPTURE GIF (Remy, 2026-10-10: "add a 'capture GIF' menu button at the bottom of the
   * FPS tracker"). The text on the button while a capture runs: a frame count, then
   * a download request, then the file size. Null when idle. The capture reads the active
   * session's canvas (perfGif.ts); it is not a measurement, and the frame times it
   * disturbs are not a reading of the scene. */
  const [gifState, setGifState] = useState<string | null>(null);
  // A browser can cancel the automatic download after recording finishes. Keep
  // the completed GIF until its replacement or panel teardown, so Save GIF can
  // retry with a direct click without losing the recording. A request is not a
  // disk-save receipt: the browser still chooses and writes the destination.
  const gifMounted = useRef(true);
  useEffect(() => {
    gifMounted.current = true;
    // A capture can finish after the host removes the panel. Do not allocate
    // a retained URL or start a download for a panel that no longer exists.
    return () => { gifMounted.current = false; };
  }, []);
  const [gifDownload, setGifDownload] = useState<{ url: string; name: string; bytes: number } | null>(null);
  useEffect(() => {
    if (!gifDownload) return;
    return () => URL.revokeObjectURL(gifDownload.url);
  }, [gifDownload]);
  const captureGif = useCallback(async (id: string, label: string) => {
    const s = sessionFor(id);
    const el = s?.element;
    if (!(el instanceof HTMLCanvasElement)) { setGifState('no canvas'); setTimeout(() => setGifState(null), 2000); return; }
    try {
      const blob = await captureCanvasGif(el, { ...GIF_CAPTURE_DEFAULTS, onFrame: (n, total) => setGifState(`${n}/${total}`) });
      if (!gifMounted.current) return;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const name = `${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'surface'}-${stamp}.gif`;
      setGifDownload({ url: URL.createObjectURL(blob), name, bytes: blob.size });
      downloadBlob(blob, name);
      setGifState('download requested');
    } catch (e) {
      setGifState(e instanceof Error ? e.message : 'capture failed');
    }
    setTimeout(() => setGifState(null), 4000);
  }, []);
  const [baselines, setBaselines] = useState<Record<string, { snap: PerfSnapshot; at: number }>>({});
  const [tab, setTab] = useState<DetailTab>(() =>
    readStored<DetailTab>(TAB_KEY, ['passes', 'groups', 'view', 'causes', 'memory', 'compare'], 'passes'),
  );
  const [budget, setBudget] = useState<BudgetChoice>(() => readStored<BudgetChoice>(BUDGET_KEY, ['display', '60', '40', '30'], 'display'));
  const [panelSize, setPanelSize] = useState<PanelSize>(() => readStored<PanelSize>(PANEL_SIZE_KEY, ['default', 'minified'], 'default'));
  const [coverage, setCoverage] = useState<Record<string, CoverageResult | { error: string }>>({});
  const [measuring, setMeasuring] = useState(false);
  const [pollCostMs, setPollCostMs] = useState(0);
  const [jsSampling, setJsSampling] = useState(false);

  useEffect(() => writeStored(STORAGE_KEY, mode), [mode]);
  useEffect(() => writeStored(COLLAPSED_KEY, explicitCollapse ? 'yes' : 'no'), [explicitCollapse]);
  useEffect(() => writeStored(TAB_KEY, tab), [tab]);
  useEffect(() => writeStored(BUDGET_KEY, budget), [budget]);
  useEffect(() => writeStored(PANEL_SIZE_KEY, panelSize), [panelSize]);

  // One timer drives every reading. Sessions also push when they mount so a
  // freshly opened step does not wait a quarter second to appear.
  useEffect(() => {
    if (!measurementEnabled) {
      setReadings(previous=>previous.diagnosis ? {...previous,diagnosis:null} : previous);
      return;
    }
    const tick = () => {
      if (!isPerfMeasurementEnabled()) return;
      const start = performance.now();
      const nextSnapshots=getPerfSessions().map(s=>s.snapshot());
      const selected=selectedPerfSnapshot(nextSnapshots,activeId);
      const current=selected ? explainSlowFrame(selected) : null;
      setReadings(previous=>({snapshots:nextSnapshots,diagnosis:selected ? {
        snapshot:selected,current,
        previous:current ?? (selected.live && selected.frame.samples>0 && previous.diagnosis?.snapshot.id===selected.id
          ? previous.diagnosis.previous : null),
      } : null}));
      const elapsed = performance.now() - start;
      recordPerfOverhead('HUD sampling', elapsed);
      setPollCostMs(elapsed);
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    const stop = subscribePerfSessions(tick);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [mode, measurementEnabled, activeId]);

  // A badge in a window title bar asks for one surface through the registry,
  // because this view sits in a React root of its own and shares no state.
  useEffect(
    () =>
      subscribePerfPanelRequests((id) => {
        setActiveId(id);
        setExplicitCollapse(false);
        setMode('panel');
      }),
    [],
  );

  // With no choice made, show the first surface that is still drawing. The
  // renderer probe finds every canvas on a page, and a stopped one listed
  // first used to take the pill.
  // The page meter (pageFrameProbe.ts) counts every browser frame, so it is
  // live on every page. A drawing 3D surface still takes the pill first; the
  // page meter takes it only when no 3D surface draws (Remy, 2026-11-01).
  const hasLiveGameplay = snapshots.some((s) => s.live && s.id === 'world3d');
  const visibleSnapshots = useMemo(
    () => (hasLiveGameplay && !showAllSurfaces ? snapshots.filter((s) => s.id !== PAGE_PERF_ID) : snapshots),
    [snapshots, hasLiveGameplay, showAllSurfaces],
  );
  const active = useMemo(() => selectedPerfSnapshot(visibleSnapshots, activeId), [visibleSnapshots, activeId]);
  const liveCount = snapshots.filter((s) => s.live && s.id !== PAGE_PERF_ID).length;

  const bound = useMemo(
    () => (active ? classifyBottleneck(active.gpu.meanMs, active.cpuMs, active.frame.meanMs) : null),
    [active],
  );
  const budgetMs = active ? budgetMsFor(budget, active.vsync) : 1000 / 60;
  const work = useMemo(
    () => (active ? readWork(active.frame.meanMs, active.gpu.meanMs, active.cpuMs, active.vsync, budgetMs) : null),
    [active, budgetMs],
  );
  const marked = active ? baselines[active.id] ?? null : null;
  const baseline = marked?.snap ?? null;

  const sessionFor = useCallback((id: string) => getPerfSessions().find((s) => s.id === id) ?? null, []);

  const onCopy = useCallback(async (text: string) => {
    setCopied(false);
    setCopyFallback(text);
    setCopyPending(true);
    // Embedded browsers may omit or reject clipboard writes. Keep the exact
    // report selectable immediately, including while a browser permission
    // promise remains pending. Only a resolved write earns the copied label.
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      // Keep the requested report readable even when embedded clipboard reads fail.
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch { /* The selectable report is already available. */ }
    finally { setCopyPending(false); }
  }, []);

  const toggleMark = useCallback(() => {
    if (!active) return;
    setBaselines((current) => {
      const next = { ...current };
      if (next[active.id]) delete next[active.id];
      else next[active.id] = { snap: active, at: performance.now() };
      return next;
    });
  }, [active]);

  const onMeasure = useCallback(() => {
    if (!active) return;
    const id = active.id;
    const order = [...new Set(active.passes.map((p) => p.sceneKey).filter((k): k is number => k !== null))];
    setMeasuring(true);
    // A task of its own, between frames: the page's own frame is never mid-draw.
    window.setTimeout(() => {
      measureScreenShare(id, order)
        .then((r) => setCoverage((c) => ({ ...c, [id]: r })))
        .catch((e) => setCoverage((c) => ({ ...c, [id]: { error: String(e) } })))
        .finally(() => setMeasuring(false));
    }, 0);
  }, [active]);

  const sessionFrameExtremesRef = useRef<Record<string, { lowest: number; highest: number }>>({});
  // Preserve session-wide lowest and highest recorded frame ms beyond the short rolling window.
  const activeHistoryExtremes = useMemo(() => {
    if (!active) return { lowest: null as number | null, highest: null as number | null };
    let lowest = Number.POSITIVE_INFINITY;
    let highest = active.frame.worstMs > 0 ? active.frame.worstMs : 0;
    for (const ms of active.history) {
      if (ms > 0 && ms < lowest) lowest = ms;
      if (ms > highest) highest = ms;
    }
    const prev = sessionFrameExtremesRef.current[active.id];
    const mergedLow = prev ? Math.min(prev.lowest, lowest) : lowest;
    const mergedHigh = prev ? Math.max(prev.highest, highest) : highest;
    return {
      lowest: Number.isFinite(mergedLow) ? mergedLow : null,
      highest: mergedHigh > 0 ? mergedHigh : null,
    };
  }, [active]);
  useEffect(() => {
    if (!active) return;
    if (activeHistoryExtremes.lowest === null && activeHistoryExtremes.highest === null) return;
    sessionFrameExtremesRef.current[active.id] = {
      lowest: activeHistoryExtremes.lowest ?? Number.POSITIVE_INFINITY,
      highest: activeHistoryExtremes.highest ?? 0,
    };
  }, [active, activeHistoryExtremes]);

  const isMinifiedLayout = panelSize === 'minified' && !maximized;
  const liveGameplay = useMemo(
    () => (active?.id === 'world3d' && !isMinifiedLayout ? buildLiveGameplaySummary(active, budgetMs) : null),
    [active, isMinifiedLayout, budgetMs],
  );
  const liveSlow = active===readings.diagnosis?.snapshot ? readings.diagnosis.current : active ? explainSlowFrame(active) : null;
  const previousSlow = readings.diagnosis?.snapshot.id===active?.id ? readings.diagnosis?.previous : null;
  const slow = liveSlow ?? previousSlow;
  const hasDiagnosis = Boolean(slow);
  // Full and compact controls export the same unabridged evidence. Retained
  // recovery is explicitly separate from the live report in either layout.
  const copyActiveEvidence = () => {
    if (!active) return;
    const session = sessionFor(active.id);
    if (!session) return;
    const liveHeader = active.id === 'world3d' ? (() => {
      const g = buildLiveGameplaySummary(active, budgetMs);
      return [
        'LIVE GAMEPLAY FPS SUMMARY',
        g.headline,
        ...g.causes.map((c, idx) => `${idx + 1}. [${c.category}] ${c.label}: ${c.ms.toFixed(1)} ms (${c.detail})`),
        `Metrics: chunks=${g.metrics.chunks} | wildkin=${g.metrics.wildkin} | villagers=${g.metrics.villagers} | draws=${g.metrics.drawCalls} | motionbricks=${g.metrics.motionBricks} | tracker=${g.metrics.trackerOverhead}`,
        ...g.renderPasses.map((rp) => `Render pass: ${rp.name} (${rp.kind}) gpu=${rp.gpuMs?.toFixed(1) ?? '—'}ms cpu=${rp.cpuMs.toFixed(1)}ms draws=${rp.drawCalls} tris=${rp.triangles}`),
        ...g.drawCallGroups.map((dg) => `Draw group: ${dg.name}${dg.isShadow ? ' [shadow]' : ''} ${dg.calls.toFixed(0)} calls (${dg.ms.toFixed(1)} ms)`),
        ...g.timerAndPageSources.map((tp) => `Timer/Page: ${tp.label} ${tp.ms.toFixed(1)}ms (${tp.rawSource})`),
        ...g.triangleHogs.map((h) => `Triangle hog: ${h.label} ${h.triangles} tris (${h.sharePct}%)`),
      ].join('\n');
    })() : '';
    const history = !liveSlow && slow ? ['PREVIOUS BELOW-40 DIAGNOSIS (recovered; not current timing)',
      slow.summary,slow.accounting,...slow.contributors,...slow.context,...slow.investigation].join('\n') : '';
    void onCopy((liveHeader ? liveHeader + '\n\n' : '') + session.report() + (history ? '\n\n' + history : ''));
  };
  const minimizePanel = useCallback(() => {
    // Keep recording evidence, but honor an explicit collapse through future
    // slow/fast samples and reloads. The pill reopens the current explanation.
    setExplicitCollapse(true);
    setMaximized(false);
    setMode('pill');
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.key.toLowerCase() !== 'p') return;
      event.preventDefault();
      if (mode === 'panel' || (hasDiagnosis && !explicitCollapse && !keepSetupControlsClear)) minimizePanel();
      else { setExplicitCollapse(false); setMode('panel'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasDiagnosis, explicitCollapse, mode, minimizePanel, keepSetupControlsClear]);
  // Initial threshold alerts stay available; an explicit user collapse wins.
  // Measurement bypass still means no diagnostics and remains respected.
  if (!measurementEnabled || (mode === 'hidden' && (!slow || explicitCollapse))) return null;

  const shell: React.CSSProperties = {
    position: 'fixed',
    right: 10,
    bottom: 10,
    // Above the full-window views (`&full=1` on the river and ocean pages sits at MAXIMUM, 9999), or the pill is covered: Remy, 2026-09-29, "i don't see it anywhere?".
    zIndex: Z_INDEX.MAXIMUM + 1,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: 11,
    lineHeight: 1.45,
    color: '#e2e8f0',
    background: 'rgba(2,6,23,0.92)',
    border: '1px solid #334155',
    borderRadius: 6,
    boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
    userSelect: 'text',
  };

  // During active play the top-right controls must stay visible as well as
  // clickable. Dock only the automatic warning; the manual report is unchanged.
  if (dockPlayWarning && keepSetupControlsClear && mode !== 'panel' && !explicitCollapse && slow) {
    return createPortal(<div role="region" aria-label="Compact performance diagnosis"
      style={{ ...shell, left: 10, right: 'auto', bottom: 10, pointerEvents: 'none',
        userSelect: 'none', padding: '2px 6px', fontSize: 10, whiteSpace: 'nowrap',
        maxWidth: 'min(180px, calc(50vw - 20px))', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      <strong style={{ color: liveSlow ? '#fbbf24' : '#cbd5e1' }}>{liveSlow ? 'Below 40 FPS' : 'FPS recovered'}</strong>
      {' · Alt+P'}
    </div>, document.body);
  }

  // Setup and conversations have full-width controls under this portal. Auto alerts advertise the
  // diagnosis without occupying the hit-test layer. Alt+P still opens the
  // same complete report, and nothing changes the stored panel preference.
  if (keepSetupControlsClear && mode !== 'panel' && !explicitCollapse && slow) {
    return createPortal(<div role="region" aria-label="Compact performance diagnosis"
      style={{ ...shell, top: 10, bottom: 'auto', pointerEvents: 'none', userSelect: 'none', padding: '4px 9px', maxWidth: 'min(320px, calc(100vw - 20px))' }}>
      <strong style={{ color: liveSlow ? '#fbbf24' : '#cbd5e1' }}>{liveSlow ? 'Below 40 FPS' : 'FPS recovered'}</strong>
      {' · Alt+P for full evidence'}
      <div>{slow.summary}</div>
      {slow.contributors[0] && <div>{slow.contributors[0]}</div>}
    </div>, document.body);
  }

  // Recovery retains the explanation until the person collapses it. After
  // that, fresh slow samples update the pill without reopening the panel.
  if (mode === 'pill' && (!slow || explicitCollapse)) {
    const fps = active?.frame.fps ?? 0;
    // A freeze is shown for 30 s after it ends. The pill cannot update DURING
    // a freeze (it shares the frozen main thread), so this is the first moment
    // the length is known.
    const freeze = lastPageFreeze();
    const recentFreeze = freeze && performance.now() - freeze.endedAt < 30_000 ? freeze : null;
    // Only a gap that blocked the main thread is a freeze (red). A "held" gap
    // is the browser holding frames for a hidden or throttled view.
    const freezeKind = recentFreeze?.kind ?? null;
    return createPortal(
      <button
        type="button"
        onClick={() => { setExplicitCollapse(false); setMode('panel'); }}
        title="Performance (Alt+P)"
        style={{ ...shell, padding: '4px 9px', cursor: 'pointer' }}
      >
        {active ? (
          <>
            <span style={{ color: active.live ? fpsColor(fps) : '#475569', fontWeight: 700 }}>{fps.toFixed(0)} fps</span>
            {/* More than one surface is drawing: say so, so the reader knows
              * the number belongs to one of them. The panel has a tab each. */}
            {liveCount > 1 && (
              <span style={{ color: '#64748b' }} title={`${liveCount} surfaces are drawing`}>
                {' '}· {active.label} +{liveCount - 1}
              </span>
            )}
            {active.id === PAGE_PERF_ID && (
              <span style={{ color: '#64748b' }} title="No 3D surface is drawing. This is the page's own frame rate.">
                {' '}· page
              </span>
            )}
            {recentFreeze && freezeKind && (
              <span
                data-testid="perf-pill-freeze"
                data-kind={freezeKind}
                style={{ color: freezeKind === 'work' ? '#f87171' : '#64748b', fontWeight: freezeKind === 'work' ? 700 : 400 }}
                title={freezeKind === 'held'
                  ? 'Frame callbacks were delayed while timer callbacks ran. The page was responsive at those instants; script scheduling, throttling and driver/presentation waits are not separated.'
                  : `No frame for ${(recentFreeze.ms / 1000).toFixed(1)} s. ${recentFreeze.causes.map((c) => c.name).join('; ') || 'No script names in the browser report.'}`}
              >
                {' '}· {freezeKind === 'work' ? 'froze' : 'frames held'} {recentFreeze.ms >= 1000 ? `${(recentFreeze.ms / 1000).toFixed(1)} s` : `${Math.round(recentFreeze.ms)} ms`}
              </span>
            )}
          </>
        ) : (
          <span style={{ color: '#64748b' }}>no 3D</span>
        )}
      </button>,
      document.body,
    );
  }

  // Use individual edges so restoring cannot clear the compact corner position.
  const cover = active ? coverage[active.id] ?? null : null;
  // Maximized wins over minified. Restore returns to the stored size.
  const minified = panelSize === 'minified' && !maximized;
  const panelW = minified ? (slow ? 340 : MINI_W) : PANEL_W;
  // The game's command row lives at the bottom. A mandatory low-FPS alert
  // must not cover Menu/Save or party controls, even when it expands itself.
  const clearGameControls = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('phase') === 'playing';

  // Keep the handle inside the viewport and the bottom command strip clear.
  // Moving down shortens this scrollable panel rather than covering that strip.
  const floatingLeft = floating ? Math.max(10, Math.min(floating.left, window.innerWidth - Math.min(panelW, window.innerWidth - 20) - 10)) : 0;
  const floatingTop = floating ? Math.max(clearGameControls ? 60 : 10, Math.min(floating.top, window.innerHeight - (clearGameControls ? 100 : 10) - 180)) : 0;
  const stopDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.id !== event.pointerId) return;
    dragRef.current = null;
    event.stopPropagation();
  };

  return createPortal(
    <div
      ref={panelRef}
      data-testid="perf-panel"
      data-maximized={maximized}
      data-minified={minified}
      data-dock={floating ? 'free' : dock}
      role="region"
      aria-label="Performance monitor"
      style={{ ...shell, ...(maximized ? { top: 0, left: 0, right: 0, bottom: 0, width: '100%', height: '100dvh', borderRadius: 0, fontSize: 12 } : { top: clearGameControls ? 60 : 'auto', bottom: clearGameControls ? 'auto' : 10, left: dock === 'left' ? 10 : dock === 'center' ? '50%' : 'auto', right: dock === 'right' ? 10 : 'auto', transform: dock === 'center' ? 'translateX(-50%)' : undefined, width: `min(${panelW}px, calc(100vw - 20px))` }), ...(floating && !maximized ? { left: floatingLeft, top: floatingTop, right: 'auto', bottom: 'auto', transform: undefined } : {}), padding: maximized ? 16 : 8, fontSize: maximized ? 12 : minified ? 10 : 11, maxHeight: maximized ? '100dvh' : floating ? `calc(100dvh - ${floatingTop + (clearGameControls ? 100 : 10)}px)` : clearGameControls ? 'calc(100dvh - 160px)' : 'min(84dvh, calc(100vh - 20px))', overflowY: 'auto', boxSizing: 'border-box' }}
    >
      <div style={{ position: 'sticky', top: maximized ? -16 : -8, zIndex: 1, background: '#020617', padding: '6px 0', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginBottom: 6 }}>
        {/* Preset docks are convenient; free placement handles windows at either edge. */}
        {!maximized && <button type="button" style={{...button,flex:'0 0 auto'}} onClick={() => { setFloating(null); dragRef.current = null; setDock(value => value === 'right' ? 'left' : value === 'left' ? 'center' : 'right'); }}
          aria-label={'Move performance monitor to '+(dock === 'right' ? 'left' : dock === 'left' ? 'center' : 'right')}
          title={'Move to '+(dock === 'right' ? 'left' : dock === 'left' ? 'center' : 'right')+' so game windows stay reachable'}>↔</button>}
        {maximized ? <strong style={{ flex: 1, fontSize: 10, color: '#7dd3fc' }}>PERFORMANCE</strong> :
          <button type="button" aria-label="Move performance monitor freely"
            title="Drag to a clear area, or focus and use arrow keys (32 px). The dock button resets placement."
            style={{ ...button, flex: 1, minWidth: 0, textAlign: 'left', fontSize: 10, letterSpacing: 0.6, color: '#7dd3fc', cursor: 'move', touchAction: 'none' }}
            onPointerDown={event => {
              if (event.button !== 0 || dragRef.current) return;
              const rect = panelRef.current?.getBoundingClientRect();
              if (!rect) return;
              event.preventDefault(); event.stopPropagation();
              event.currentTarget.focus();
              event.currentTarget.setPointerCapture?.(event.pointerId);
              dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
            }}
            onPointerMove={event => {
              const drag = dragRef.current;
              if (!drag || drag.id !== event.pointerId) return;
              event.preventDefault(); event.stopPropagation();
              setFloating({ left: drag.left + event.clientX - drag.x, top: drag.top + event.clientY - drag.y });
            }}
            onPointerUp={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag}
            onKeyDown={event => {
              const delta = ({ ArrowLeft: [-32, 0], ArrowRight: [32, 0], ArrowUp: [0, -32], ArrowDown: [0, 32] } as Record<string, number[]>)[event.key];
              if (!delta) return;
              const rect = panelRef.current?.getBoundingClientRect();
              if (!rect) return;
              event.preventDefault(); event.stopPropagation();
              setFloating({ left: rect.left + delta[0], top: rect.top + delta[1] });
            }}>⠿ PERFORMANCE</button>}
        {!minified && <span style={{ ...dim, fontSize: 10 }} title="The budget each pass and the headroom are judged against">
          budget
        </span>}
        {/* The budget chips need the full width. A minified panel keeps the stored choice. */}
        {!minified && (['display', '60', '40', '30'] as BudgetChoice[]).map((b) => (
          <button key={b} type="button" style={chip(budget === b)} onClick={() => setBudget(b)}
            title={b === 'display' ? 'The refresh interval this page shows' : `${b} fps: ${(1000 / Number(b)).toFixed(1)} ms a frame`}>
            {b === 'display' ? 'display' : `${b}`}
          </button>
        ))}
        {/* One press minifies; a second press returns to the default panel. From the
          * maximized view, one press restores the panel and minifies it. */}
        <button type="button"
          onClick={() => {
            if (maximized) {
              setMaximized(false);
              setPanelSize('minified');
            } else setPanelSize((size) => (size === 'minified' ? 'default' : 'minified'));
          }}
          aria-label={minified ? 'Show the full performance monitor' : 'Minify performance monitor'}
          aria-pressed={minified}
          title={minified ? 'Compact: live numbers and any sub-40 FPS explanation' : 'Compact: keep numbers and the sub-40 FPS explanation'}
          style={{ ...chip(minified), flex: '0 0 auto' }}>
          mini
        </button>
        <button type="button" onClick={() => setMaximized((value) => !value)}
          aria-label={maximized ? 'Restore performance monitor' : 'Maximize performance monitor'}
          aria-pressed={maximized}
          title={maximized ? 'Restore compact panel (Escape)' : 'Maximize performance monitor; scene keeps running'}
          style={{ ...button, flex: '0 0 auto', padding: '1px 6px' }}>
          {maximized ? '❐' : '□'}
        </button>
        <button type="button" onClick={minimizePanel} aria-label="Collapse performance monitor" title="Collapse (Alt+P)" style={{ ...button, flex: '0 0 auto', padding: '1px 6px' }}>
          –
        </button>
        {/* PINNED ACTIONS (Remy, 2026-11-04: the capture and readings buttons "should be
          * pinned on the top left side" of the panel). They were the last rows of the
          * diagnosis column, so a long tab pushed them off screen. They now sit in the
          * sticky header, left-aligned, and stay visible while the panel scrolls. Same
          * buttons, same handlers and titles; only the place changed. */}
        {active && !minified && (
          <div data-testid="perf-pinned-actions" style={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-start', gap: 4, marginTop: 2 }}>
            <button
              type="button"
              style={{
                ...pinnedButton,
                color: active.recordingSec !== null ? '#0f172a' : '#cbd5e1',
                background: active.recordingSec !== null ? '#f87171' : 'rgba(30,41,59,0.9)',
              }}
              onClick={() => {
                const s = sessionFor(active.id);
                if (!s) return;
                if (s.isRecording) setCapture(s.stopRecording());
                else {
                  setCapture(null);
                  s.startRecording();
                }
              }}
              title="Capture every frame, then report the distribution"
            >
              {active.recordingSec !== null ? `stop ${active.recordingSec.toFixed(0)}s` : 'record'}
            </button>
            <button
              type="button"
              style={pinnedButton}
              onClick={copyActiveEvidence}
              title="Copy the live reading and the diagnosis as text"
            >
              {copied ? 'copied' : 'copy'}
            </button>
            <button
              type="button"
              style={{ ...pinnedButton, color: baseline ? '#082f49' : '#cbd5e1', background: baseline ? '#7dd3fc' : 'rgba(30,41,59,0.9)' }}
              onClick={toggleMark}
              title={baseline ? 'Clear the marked column' : 'Save the numbers now as the marked column (see compare)'}
            >
              {baseline ? 'unmark' : 'mark'}
            </button>
            <button type="button" style={pinnedButton} onClick={() => { delete sessionFrameExtremesRef.current[active.id]; sessionFor(active.id)?.reset(); }} title="Throw away the window after a rebuild">
              reset
            </button>
            <button
              type="button"
              style={{ ...pinnedButton, color: gifState ? '#082f49' : '#cbd5e1', background: gifState ? '#7dd3fc' : 'rgba(30,41,59,0.9)' }}
              disabled={gifState !== null}
              onClick={() => captureGif(active.id, active.label)}
              title={`Record ${GIF_CAPTURE_DEFAULTS.seconds} s of this surface at ${GIF_CAPTURE_DEFAULTS.fps} fps, at most ${GIF_CAPTURE_DEFAULTS.maxWidth} px wide, into a GIF file that downloads. Not a measurement: the frame times during the capture are not a reading of the scene.`}
            >
              {gifState ?? 'capture GIF'}
            </button>
            {gifDownload && (
              <a
                href={gifDownload.url}
                download={gifDownload.name}
                style={{ ...pinnedButton, textAlign: 'center', textDecoration: 'none', color: '#7dd3fc' }}
                title={`${gifDownload.name}. GIF ready. If the automatic download did not arrive, use Save GIF.`}
              >
                Save GIF · {(gifDownload.bytes / 1024).toFixed(0)} kB
              </a>
            )}
          </div>
        )}
      </div>

      {maximized && <div style={{ color: '#94a3b8', marginBottom: 12 }}>Live scene continues in the background · Restore or press Escape to return.</div>}

      {copyFallback !== null && <section aria-label="Selectable performance report" style={{ marginBottom: 8 }}>
        <div style={dim}>{copyPending ? 'Report ready to select. Clipboard write pending.' : 'Report ready to select. Clipboard result is shown on the copy button.'}</div>
        <textarea aria-label="Performance report text" readOnly autoFocus value={copyFallback}
          onFocus={event => event.currentTarget.select()}
          style={{ width: '100%', boxSizing: 'border-box', height: 160, fontFamily: 'monospace', fontSize: 11, color: '#e2e8f0', background: '#0f172a' }} />
        <button type="button" style={button} onClick={() => setCopyFallback(null)}>Dismiss report</button>
      </section>}
      {!active ? (
        <div style={{ color: '#64748b', padding: '6px 2px' }}>No three.js surface is drawing on this page.</div>
      ) : (
        <div style={{ display: maximized ? 'grid' : 'block', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: 24, alignItems: 'start' }}>
          <div style={{ minWidth: 0 }}>
          {(visibleSnapshots.length > 1 || hasLiveGameplay) && (
            <div style={{ display: 'flex', gap: 3, marginBottom: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {visibleSnapshots.map((s) => (
                <button type="button" key={s.id} onClick={() => setActiveId(s.id)} style={chip(s.id === active.id)}>
                  {s.label}
                </button>
              ))}
              {hasLiveGameplay && snapshots.length > visibleSnapshots.length && (
                <button type="button" onClick={() => setShowAllSurfaces(true)} style={{ ...chip(false), color: '#64748b' }} title="Show non-gameplay page tracker">
                  + page tracker
                </button>
              )}
              {hasLiveGameplay && showAllSurfaces && (
                <button type="button" onClick={() => setShowAllSurfaces(false)} style={{ ...chip(false), color: '#64748b' }}>
                  hide page tracker
                </button>
              )}
            </div>
          )}

          <div style={{ ...row, marginBottom: 2 }}>
            <span style={{ color: '#cbd5e1' }}>{active.label}</span>
            <span
              style={{ color: active.live ? '#475569' : '#f59e0b' }}
              title={
                active.origin === 'auto'
                  ? 'Found by the renderer probe. Nothing on this surface named it; the label is its window title.'
                  : `Named "${active.id}" by the surface.`
              }
            >
              {active.live ? active.api : 'stopped'}
              {active.origin === 'auto' ? ' · auto' : ''}
            </span>
          </div>

          {/* A surface that stopped drawing has no frame rate. The last reading
            * is still shown, dimmed and labeled, because it describes the frame
            * on screen. */}
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontSize: 22, fontWeight: 700, color: active.live ? fpsColor(active.frame.fps) : '#475569' }}>
              {active.frame.fps < 40 && Number(active.frame.fps.toFixed(0)) >= 40 ? "<40" : active.frame.fps.toFixed(0)}
            </span>
            <span style={dim}>{active.live ? 'fps' : 'fps when last drawn'}</span>
            <span style={{ flex: 1 }} />
            <span style={{ color: active.live && active.stalls > 0 ? '#f87171' : '#475569' }}>
              {active.stalls}/{active.frame.samples} &gt;33.3 ms
            </span>
          </div>

          {!minified && <div style={{ margin: '4px 0 5px' }}>
            <FrameGraph history={active.history} width={panelW - 16} height={24} budgetMs={budgetMs} />
          </div>}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
            {[
              ['lowest', activeHistoryExtremes.lowest, '#86efac'],
              ['mean', active.frame.meanMs, '#e2e8f0'],
              ['p95', active.frame.p95Ms, '#e2e8f0'],
              ['worst', active.frame.worstMs, active.frame.worstMs > STALL_MS ? '#f87171' : '#e2e8f0'],
              ['highest', activeHistoryExtremes.highest, (activeHistoryExtremes.highest ?? 0) > STALL_MS ? '#f87171' : '#e2e8f0'],
            ].map(([name, value, color]) => (
              <div key={name as string} style={{ textAlign: 'center' }}>
                <div style={{ color: color as string }}>{typeof value === 'number' ? value.toFixed(1) : '—'}</div>
                <div style={{ color: '#64748b', fontSize: 10 }}>{name as string} ms</div>
              </div>
            ))}
          </div>

          <div style={{ ...row, marginTop: 4 }}>
            <span>gpu</span>
            {active.gpu.unavailable ? (
              <span style={{ color: '#64748b', textAlign: 'right' }}>{SHORT_UNAVAILABLE[active.gpu.unavailable]}</span>
            ) : active.gpu.meanMs === null ? (
              <span style={dim}>waiting…</span>
            ) : (
              <span style={bright}>
                {active.gpu.meanMs.toFixed(2)} ms<span style={dim}> · {active.gpu.worstMs.toFixed(2)} worst</span>
              </span>
            )}
          </div>
          <div style={row}>
            <span title="Elapsed main-thread callback time, including renderer submission and possible GPU back-pressure. Excludes worker execution.">CPU callback</span>
            <span style={{ color: active.cpuMs === null ? '#64748b' : '#e2e8f0' }}>
              {active.cpuMs === null ? 'waiting…' : `${active.cpuMs.toFixed(2)} ms elapsed`}
            </span>
          </div>
          {/* Dedicated live gameplay tracker takes top billing in World3D; other surfaces keep the existing card. */}
          {liveGameplay && <LiveGameplayTrackerCard summary={liveGameplay} />}
          {!liveGameplay && slow && <SlowFrameCard explanation={slow} recovered={!liveSlow} compact={minified} />}
          {minified && slow && <button type="button" style={button} aria-label="Copy full evidence"
            disabled={copyPending} onClick={copyActiveEvidence}>{copied ? 'Copied' : 'Copy full evidence'}</button>}
          {liveGameplay ? (
            <DetailSection label="Low-level probe diagnostics & coverage">
              {slow && <SlowFrameCard explanation={slow} recovered={!liveSlow} compact={minified} />}
              <details style={{marginBottom:6}}>
                <summary style={dim}>Investigate tracker overhead</summary>
                <div style={dim}>Compare tracker measurement on, off, then on for 10 s each. The first 2 s of each phase settle. A separate page-cadence reader stays visible; this does not measure scene FPS or prove causality. Keep the scene and other GPU work fixed.</div>
                <button type="button" style={button} onClick={onCompareMeasurement}>Compare tracker cost (30 s)</button>
              </details>
              <details style={{marginBottom:6}}>
                <summary style={dim}>Investigate uncovered JS (optional sampling)</summary>
                <div style={dim}>One diagnostic run: 1 s, at most 512 stack samples. Samples do not measure CPU duration or explain driver waits. Sampling changes overhead.</div>
                {JS_SAMPLING_REQUESTED
                  ? <button type="button" style={button} disabled={jsSampling} onClick={() => {
                      const id=active.id;
                      setJsSampling(true);
                      void captureJsProfile(id,()=>sessionFor(id)?.snapshot().attribution?.gaps ?? []).finally(()=>setJsSampling(false));
                    }}>{jsSampling ? 'Sampling JS…' : 'Sample JS for 1 s'}</button>
                  : <a style={{...dim,color:'#7dd3fc'}} href={(() => {const url=new URL(window.location.href);url.searchParams.set('perfSampling','1');return url.href;})()}>Enable optional JS sampling (reloads page)</a>}
                {import.meta.env.DEV && <div style={{...dim,marginTop:6}}>Optional React subtree profiling adds overhead and reloads the page. App/3D/HUD scopes can overlap; render duration excludes commit/effects.
                  <a style={{display:'block',color:'#7dd3fc'}} href={(() => {const url=new URL(window.location.href);if(REACT_RENDER_PROFILING_REQUESTED)url.searchParams.delete('perfReact');else url.searchParams.set('perfReact','1');return url.href;})()}>{REACT_RENDER_PROFILING_REQUESTED ? 'Disable React subtree profiling (reloads page)' : 'Enable React subtree profiling (reloads page)'}</a>
                </div>}
                {active.jsProfile?.status === 'unavailable' && <div style={dim}>Sampling unavailable: {active.jsProfile.reason}</div>}
                {active.jsProfile?.status === 'complete' && <div style={{...dim,overflowWrap:'anywhere'}}>{jsProfileLines(active.jsProfile).map((line,index)=><div key={index}>{line}</div>)}</div>}
              </details>
            </DetailSection>
          ) : (
            <>
              <details style={{marginBottom:6}}>
                <summary style={dim}>Investigate tracker overhead</summary>
                <div style={dim}>Compare tracker measurement on, off, then on for 10 s each. The first 2 s of each phase settle. A separate page-cadence reader stays visible; this does not measure scene FPS or prove causality. Keep the scene and other GPU work fixed.</div>
                <button type="button" style={button} onClick={onCompareMeasurement}>Compare tracker cost (30 s)</button>
              </details>
              <details style={{marginBottom:6}}>
                <summary style={dim}>Investigate uncovered JS (optional sampling)</summary>
                <div style={dim}>One diagnostic run: 1 s, at most 512 stack samples. Samples do not measure CPU duration or explain driver waits. Sampling changes overhead.</div>
                {JS_SAMPLING_REQUESTED
                  ? <button type="button" style={button} disabled={jsSampling} onClick={() => {
                      const id=active.id;
                      setJsSampling(true);
                      void captureJsProfile(id,()=>sessionFor(id)?.snapshot().attribution?.gaps ?? []).finally(()=>setJsSampling(false));
                    }}>{jsSampling ? 'Sampling JS…' : 'Sample JS for 1 s'}</button>
                  : <a style={{...dim,color:'#7dd3fc'}} href={(() => {const url=new URL(window.location.href);url.searchParams.set('perfSampling','1');return url.href;})()}>Enable optional JS sampling (reloads page)</a>}
                {import.meta.env.DEV && <div style={{...dim,marginTop:6}}>Optional React subtree profiling adds overhead and reloads the page. App/3D/HUD scopes can overlap; render duration excludes commit/effects.
                  <a style={{display:'block',color:'#7dd3fc'}} href={(() => {const url=new URL(window.location.href);if(REACT_RENDER_PROFILING_REQUESTED)url.searchParams.delete('perfReact');else url.searchParams.set('perfReact','1');return url.href;})()}>{REACT_RENDER_PROFILING_REQUESTED ? 'Disable React subtree profiling (reloads page)' : 'Enable React subtree profiling (reloads page)'}</a>
                </div>}
                {active.jsProfile?.status === 'unavailable' && <div style={dim}>Sampling unavailable: {active.jsProfile.reason}</div>}
                {active.jsProfile?.status === 'complete' && <div style={{...dim,overflowWrap:'anywhere'}}>{jsProfileLines(active.jsProfile).map((line,index)=><div key={index}>{line}</div>)}</div>}
              </details>
            </>
          )}
          {!minified && <>
          <DetailSection label="Timing evidence and measurement coverage">
          {bound && (
            <div style={{ marginTop: 3, textAlign: 'center', color: BOUND_COLOR[bound.kind], fontWeight: 700, ...clip }}>{bound.label}</div>
          )}

          {(() => {
            const diagnosis = summarizePerformance(active, budgetMs);
            return <div style={{ marginTop: 6, padding: 6, border: '1px solid #334155', borderRadius: 4, background: '#0f172a', lineHeight: 1.5 }}>
              <strong style={{ color: '#7dd3fc' }}>{diagnosis.headline}</strong>
              <div style={bright}>{diagnosis.evidence}</div>
              {!!diagnosis.reasons?.length && <div data-testid="perf-main-reasons" style={{marginTop:6}}>
                <strong style={{color:'#7dd3fc'}}>Main measured costs</strong>
                {diagnosis.reasons.map(reason=><div key={reason} style={bright}>{reason}</div>)}
                {diagnosis.blockers?.find(line=>line.includes('inside CPU callback')) && <div style={{color:'#94a3b8'}}>
                  Callback detail (rolling window; not additive): {diagnosis.blockers.find(line=>line.includes('inside CPU callback'))}
                </div>}
                <div style={dim}>Same frame intervals; overlapping measurements counted once. These are elapsed costs, not proof of CPU saturation.</div>
              </div>}
              <DetailSection label={active.severeFrames?.length ? 'Severe frame history — ' + active.severeFrames[0].frameMs.toFixed(0) + ' ms worst retained' : 'Severe frame history — no 100 ms frames recorded'}>
                <div style={dim}>Five worst visible intervals of at least 100 ms since reset. Hidden/resumed intervals are excluded. Gaps over one second stay here as possible stalls or suspension, but are excluded from rolling FPS. These are individual intervals, not average FPS.</div>
                {(active.severeFrames ?? []).map(rec => <div key={rec.frame} style={{marginTop:6}}>
                  <strong style={{color:'#fbbf24'}}>{rec.frameMs.toFixed(1)} ms interval · CPU callback {rec.cpuMs === null ? 'unavailable' : rec.cpuMs.toFixed(1)+' ms'}</strong>
                  <div style={dim}>At {(rec.atMs/1000).toFixed(1)} s on this page. GPU attribution for this interval is unavailable.</div>
                  {(rec.notes ?? []).map((note,i)=><div key={i} style={dim}>{note}</div>)}
                  {(rec.spans ?? []).map(p=><div key={'span-'+p.name} style={{color:'#7dd3fc'}}>{p.name}: {p.ms.toFixed(1)} ms inside CPU callback</div>)}
                  {rec.parts.map(p=><div key={p.name}>{p.name}: {p.ms.toFixed(1)} ms</div>)}
                  {rec.operations.map((p,i)=><div key={i}>{p.name}: {p.ms.toFixed(1)} ms/call, {p.overlapMs.toFixed(1)} ms overlaps this interval</div>)}
                  {rec.browserFrames.map(browser => <div key={browser.startMs} style={{marginTop:4}}>
                    <strong>Browser report: {browser.durationMs.toFixed(1)} ms page frame · {browser.overlapMs.toFixed(1)} ms overlaps this interval</strong>
                    {browser.parts.map(p=><div key={p.name}>{p.name}: {p.ms.toFixed(1)} ms/report</div>)}
                  </div>)}
                  {!rec.browserFrames.length && <div style={dim}>No overlapping browser script report received.</div>}
                  <div style={dim}>Browser reports cover the whole page and can span several intervals. Their script times are for the report, not just this overlap. Nested measurements overlap; other time remains unexplained.</div>
                </div>)}
              </DetailSection>
              {/* A fast redraw can conceal slowly advancing water. Keep the
                  observed simulation clock beside FPS, not in frame CPU totals. */}
              {active.stats.filter(stat => stat.name === 'worker: waterfall physical speed').map(stat => <div key={stat.name} style={{ color: '#fbbf24', marginTop: 4 }}>
                <strong>Water motion: </strong>{stat.value}
                <div style={dim}>Delivered simulation time, including reply latency. FPS measures drawn frames.</div>
              </div>)}
              {active.attribution ? <FrameBreakdown a={active.attribution}/> : <div data-testid="perf-frame-accounting" style={{color:'#fbbf24'}}>{diagnosis.pacingGap}</div>}
              {diagnosis.coverage && <div style={dim}>{diagnosis.coverage} Unresolved time can include unreported script, browser scheduling, GPU/driver waiting or presentation; their shares are unknown.</div>}
              <DetailSection label="Callback details and operation averages">
                <div style={dim}>These rolling averages provide detail inside the costs above. Per-call operations and nested callback spans must not be added to the matched totals.</div>
                {diagnosis.blockers?.map(line=><div key={line} style={bright}>{line}</div>)}
              </DetailSection>
              <div style={dim}>Measured operations are elapsed time per call; nested work overlaps. Missing coverage remains unknown.</div>
              <DetailSection label="Work between rendered frames">
                {(active.operations ?? []).some(op=>!op.name.startsWith('worker:')) ? active.operations?.filter(op=>!op.name.startsWith('worker:')).map(op=><div key={op.name} style={bright}>
                  {op.name} · {op.meanMs.toFixed(1)} ms mean / {op.p95Ms.toFixed(1)} p95 / {op.worstMs.toFixed(1)} worst · {op.callsPerSecond.toFixed(1)} calls/s · age {op.ageMs.toFixed(0)} ms
                </div>) : <div style={dim}>No recent instrumented operation. This does not establish that the browser was idle.</div>}
              </DetailSection>
              <DetailSection label="Diagnosis details">
                <div style={{ color: '#94a3b8' }}>{diagnosis.next}</div>
                {diagnosis.costly.map((cost, i) => <div key={i} style={{ color: '#cbd5e1' }}>{i + 1}. {cost}</div>)}
              </DetailSection>
              <DetailSection label="Worker and snapshot readings">
                <div style={dim}>Worker execution runs separately from the browser callback. These durations can delay new simulation results; they do not measure blocked input or prove an FPS cause.</div>
                {active.operations?.filter(op=>op.name.startsWith('worker:')).map(op=><div key={op.name} style={bright}>{op.name} · {op.meanMs.toFixed(1)} ms mean / {op.p95Ms.toFixed(1)} p95 · {op.callsPerSecond.toFixed(1)} calls/s</div>)}
                <div style={{ color: '#94a3b8' }}>{active.stats.filter(stat => stat.name.startsWith('worker:') || stat.name.startsWith('main:')).map(stat => <div key={stat.name}>{stat.name} · {stat.value}</div>)}</div>
              </DetailSection>
              <DetailSection label="Measurement details">
                {active.clock && <div style={dim}>Trace clock: origin {active.clock.timeOriginMs === null ? 'unavailable' : active.clock.timeOriginMs.toFixed(3)} epoch ms · snapshot {active.clock.snapshotAtMs.toFixed(3)} page ms · last frame {active.clock.lastFrameAtMs === null ? 'none' : active.clock.lastFrameAtMs.toFixed(3) + ' page ms'}. Epoch = origin + page time; verify cross-tool precision. Correlation does not identify a cause.</div>}
                <div style={dim}>Frame: last 1 s · {active.frame.samples} samples. CPU/GPU: up to 120 measured samples; pass CPU: up to 60 samples. Timings may cover different windows.</div>
                <div style={dim}>HUD sampling {pollCostMs.toFixed(2)} ms / {POLL_MS} ms.</div>
                <div style={dim}>Tool elapsed / 10 s: {perfOverheadSnapshot().map(row => row.kind + ' ' + row.totalMs.toFixed(1) + ' ms').join(' · ')}. Excludes browser layout/paint and measurement-clock overhead.</div>
              </DetailSection>
            </div>;
          })()}
          {work && (
            <DetailSection label="Frame pacing and budget">
              <VsyncBlock s={active} work={work} />
            </DetailSection>
          )}

          <DetailSection label="Scene and memory details">

            <div style={row}>
              <span>draws</span>
              <span style={bright}>
                {active.counters.drawCalls.toLocaleString()} calls · {active.counters.triangles.toLocaleString()} tris
                {/* A wireframe view draws LINES, so its triangle count reads near
                  * zero (the golem: 126 calls, 2 tris). Say what it drew. */}
                {active.counters.lines > 0 ? ` · ${compactCount(active.counters.lines)} lines` : ''}
                {active.counters.points > 0 ? ` · ${compactCount(active.counters.points)} points` : ''}
              </span>
            </div>
            {active.counters.computeCalls > 0 && (
              <div style={row}>
                <span>compute</span>
                {/* Calls to renderer.compute, not dispatches: one call can run a
                  * whole list of compute nodes (the ocean runs 15 in one call). */}
                <span style={bright}>{active.counters.computeCalls} calls per frame</span>
              </div>
            )}
            <div style={row}>
              <span>memory</span>
              <span style={bright}>
                {active.counters.geometries} geo · {active.counters.textures} tex
                {active.counters.programs !== null ? ` · ${active.counters.programs} prog` : ''}
              </span>
            </div>
            <div style={row}>
              <span>surface</span>
              <span style={bright}>
                {active.surface.width}×{active.surface.height} @{active.surface.dpr.toFixed(1)}
                {active.heapMB !== null ? ` · ${active.heapMB.toFixed(0)} MB` : ''}
              </span>
            </div>

            {/* Renderer totals include every pass, but cannot identify who made
              * them. A scene probe supplies that missing component breakdown. */}
            {active.scene && (
              <>
                <div style={rule} />
                <div style={{ ...row, color: '#7dd3fc' }}>
                  <span>SCENE COST</span>
                  <span title="Submitted triangles divided by mounted main-pass triangles. Values above 1 include shadow and post-processing work.">
                    {(active.counters.triangles / Math.max(1, active.scene.triangles)).toFixed(2)}x pass load
                  </span>
                </div>
                <div style={row}>
                  <span>mounted</span>
                  <span style={bright}>
                    {compactCount(active.scene.triangles)} main · {compactCount(active.scene.shadowTriangles)} shadow
                  </span>
                </div>
                <div style={row}>
                  <span>objects</span>
                  <span style={bright}>
                    {compactCount(active.scene.meshes)} meshes · {compactCount(active.scene.instances)} instances
                  </span>
                </div>
                {active.scene.families.slice(0, 5).map((family) => {
                  const share = active.scene!.triangles > 0 ? Math.round((family.triangles / active.scene!.triangles) * 100) : 0;
                  return (
                    <div
                      style={{ ...row, paddingLeft: 6 }}
                      key={family.family}
                      title={`${family.meshes.toLocaleString()} meshes · ${family.instances.toLocaleString()} instances · ${family.shadowTriangles.toLocaleString()} potential shadow triangles`}
                    >
                      <span style={{ color: '#cbd5e1' }}>{family.family}</span>
                      <span style={bright}>
                        {share}% · {compactCount(family.triangles)} tris
                        {family.shadowTriangles > 0 ? ` · ${compactCount(family.shadowTriangles)} shadow` : ''}
                      </span>
                    </div>
                  );
                })}
              </>
            )}

            {active.spans.length > 0 && (
              <>
                <div style={rule} />
                {active.spans.map((sp) => (
                  <div style={row} key={sp.name}>
                    <span>{sp.name}</span>
                    <span style={bright}>{sp.ms.toFixed(2)} ms</span>
                  </div>
                ))}
              </>
            )}

            {/* Readings only this surface knows (a solver's cell count). */}
            {active.stats.length > 0 && (
              <>
                <div style={rule} />
                {/* Worker and snapshot operations already appear beside the diagnosis.
                  * Keep other surface readings here without drawing those rows twice. */}
                {active.stats.filter(st => !st.name.startsWith('worker:') && !st.name.startsWith('main:')).map((st) => (
                  <div style={row} key={st.name}>
                    <span>{st.name}</span>
                    <span style={bright}>{st.value}</span>
                  </div>
                ))}
              </>
            )}

          </DetailSection>

          {baseline && (
            <div style={{ marginTop: 4, color: '#bae6fd', fontSize: 10 }}>
              Δ frame {signed(active.frame.meanMs - baseline.frame.meanMs)} ms · tris{' '}
              {signedCount(active.counters.triangles - baseline.counters.triangles)} · see compare
            </div>
          )}

          <div style={rule} />
          </DetailSection>
          </>}

          </div>
          {!minified && <div style={{ minWidth: 0 }}>
          {/* The diagnosis, one topic at a time. */}
          <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginBottom: 5 }}>
            {TABS.map((t) => (
              <button key={t.id} type="button" style={chip(tab === t.id)} onClick={() => setTab(t.id)} title={t.title}>
                {t.label}
                {t.id === 'causes' && active.stallLog.length > 0 ? ` ${active.stallLog.length}` : ''}
                {t.id === 'memory' && active.memory.growing.length > 0 ? ' !' : ''}
              </button>
            ))}
          </div>
          <div data-testid={`perf-tab-${tab}`}>
            {tab === 'passes' && <PassesTab s={active} budgetMs={budgetMs} />}
            {tab === 'groups' && <GroupsTab s={active} />}
            {tab === 'view' && <ViewTab s={active} coverage={cover} measuring={measuring} onMeasure={onMeasure} />}
            {tab === 'causes' && <CausesTab s={active} />}
            {tab === 'memory' && <MemoryTab s={active} />}
            {tab === 'compare' && <CompareTab s={active} base={baseline} baseAt={marked?.at ?? null} budgetMs={budgetMs} onMark={toggleMark} />}
          </div>

          {capture && (
            <div style={{ marginTop: 6 }}>
              <pre
                style={{
                  margin: 0,
                  padding: 6,
                  maxHeight: 150,
                  overflow: 'auto',
                  fontSize: 10,
                  color: '#cbd5e1',
                  background: 'rgba(15,23,42,0.9)',
                  border: '1px solid #1e293b',
                  borderRadius: 3,
                  whiteSpace: 'pre',
                  userSelect: 'text',
                }}
              >
                {capture}
              </pre>
              <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                <button type="button" style={button} onClick={() => onCopy(capture)}>
                  {copied ? 'copied' : 'copy capture'}
                </button>
                <button type="button" style={button} onClick={() => setCapture(null)}>
                  dismiss
                </button>
              </div>
            </div>
          )}
          </div>}
        </div>
      )}
    </div>,
    document.body,
  );
};

// React supplies subtree render duration in development. Keep it separate
// from snapshot polling and renderer bookkeeping; it excludes browser paint.
export const PerfOverlayView: React.FC<{ keepSetupControlsClear?: boolean; dockPlayWarning?: boolean }> = ({ keepSetupControlsClear, dockPlayWarning }) => {
  const [comparing, setComparing] = useState(false);
  // The independent restoration card must survive the normal HUD disappearing
  // during measurement bypass. This state never changes game or save state.
  return <>
    <React.Profiler id="performance-panel" onRender={(...args) => {recordPerfOverhead('React render', args[2]);recordReactRender(...args);}}>
      <PerfOverlayBody keepSetupControlsClear={keepSetupControlsClear} dockPlayWarning={dockPlayWarning} onCompareMeasurement={() => setComparing(true)} />
    </React.Profiler>
    {comparing && <PerfMeasurementComparison onClose={() => setComparing(false)} />}
  </>;
};

export default PerfOverlayView;
