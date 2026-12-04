/**
 * @file pageFrameProbe.test.ts
 * The page meter: fps and freezes for pages with no 3D (Remy, 2026-11-01).
 *
 * The frame loop and the heartbeat are driven by hand with `notePageFrame` and
 * `notePageBeat`, so each test owns its clock. Real timers would make the
 * intervals depend on the test runner's speed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FREEZE_MS,
  HEARTBEAT_MS,
  PAGE_PERF_ID,
  lastPageFreeze,
  notePageBeat,
  notePageFrame,
  notePageLongFrame,
  pageFreezes,
  startPageFrameProbe,
} from '../pageFrameProbe';
import { acquirePerfSession, clearPerfSessions, getPerfSession } from '../perfRegistry';
import { setPerfMeasurementEnabled } from '../perfControl';

let stop: (() => void) | null = null;

afterEach(() => {
  stop?.();
  stop = null;
  clearPerfSessions();
  setPerfMeasurementEnabled(true);
});

/** Frames at a steady step, with the heartbeat running beside them. */
function run(start: number, frames: number, stepMs: number): number {
  let t = start;
  for (let i = 0; i < frames; i++) {
    t += stepMs;
    notePageBeat(t);
    notePageFrame(t, false);
  }
  return t;
}

/** The main thread is blocked: no heartbeat, then the next frame. */
function block(t: number, ms: number): number {
  notePageFrame(t + ms, false);
  return t + ms;
}

/** The browser holds frames, but the heartbeat keeps running. */
function hold(t: number, ms: number): number {
  for (let b = HEARTBEAT_MS; b < ms; b += HEARTBEAT_MS) notePageBeat(t + b);
  notePageFrame(t + ms, false);
  return t + ms;
}

function statValue(name: string): string | undefined {
  const s = getPerfSession(PAGE_PERF_ID)!.snapshot().stats.find((x) => x.name === name);
  return s === undefined ? undefined : String(s.value);
}

describe('page meter', () => {
  it('exposes native queued-frame state on page and renderer without claiming it as work',()=>{
    stop=startPageFrameProbe();const renderer=acquirePerfSession('page-wait','Page wait');renderer.frame(100);
    notePageFrame(100,false,80);notePageFrame(200,false,110);renderer.frame(200);
    for(const measured of [getPerfSession(PAGE_PERF_ID)!,renderer]){
      const a=measured.snapshot(200).attribution!;
      expect(a.unknownMs).toBe(100);expect(a.callbackMs).toBe(0);expect(a.outsideScriptMs).toBe(0);
      expect(a.gaps?.[0].animationPendingMs).toBe(90);
    }
  });
  it('does not turn a hidden interval into pending visible-page time',()=>{
    stop=startPageFrameProbe();const page=getPerfSession(PAGE_PERF_ID)!;
    notePageFrame(100,false);notePageFrame(200,true,100);notePageFrame(250,false);notePageFrame(300,false,260);
    const a=page.snapshot(300).attribution!;
    expect(a.unknownMs).toBe(50);expect(a.gaps?.[0].animationPendingMs).toBe(40);
  });
  it('ignores queued-state observations while bypassed and starts fresh after resume',()=>{
    stop=startPageFrameProbe();const page=getPerfSession(PAGE_PERF_ID)!;notePageFrame(100,false);
    setPerfMeasurementEnabled(false);notePageFrame(200,false,100);
    expect(page.snapshot(200).attribution).toBeNull();
    setPerfMeasurementEnabled(true);notePageFrame(300,false);notePageFrame(350,false,320);
    const a=page.snapshot(350).attribution!;
    expect(a.unknownMs).toBe(50);expect(a.gaps?.[0].animationPendingMs).toBe(30);
  });
  it('rejects invalid queued timestamps without inventing wait time',()=>{
    stop=startPageFrameProbe();const page=getPerfSession(PAGE_PERF_ID)!;notePageFrame(100,false);
    [Infinity,NaN,-1,9999].forEach((requested,index)=>notePageFrame(150+index*50,false,requested));
    const a=page.snapshot(300).attribution!;
    expect(a.unknownMs).toBe(50);expect(a.gaps?.every(gap=>gap.animationPendingMs===undefined)).toBe(true);
  });
  it('shares actual heartbeat instants with a renderer session without claiming elapsed idle time', () => {
    stop = startPageFrameProbe();
    const renderer = acquirePerfSession('heartbeat-proof','Heartbeat proof');
    renderer.frame(100); notePageBeat(125); renderer.frame(150);
    expect(renderer.snapshot(150).attribution?.responsiveness).toEqual({intervalMs:25,framesWithHeartbeat:1,observedBeats:1});
    expect(renderer.snapshot(150).attribution?.unknownMs).toBe(50);
  });
  it('registers one page session that counts frames with no renderer', () => {
    stop = startPageFrameProbe();
    const session = getPerfSession(PAGE_PERF_ID);
    expect(session).toBeDefined();
    run(1000, 61, 1000 / 60);
    expect(session!.snapshot().frame.fps).toBeCloseTo(60, 0);
    expect(lastPageFreeze()).toBeNull();
  });

  it('is reference counted, so a second start shares the session', () => {
    stop = startPageFrameProbe();
    const second = startPageFrameProbe();
    const session = getPerfSession(PAGE_PERF_ID);
    second();
    expect(getPerfSession(PAGE_PERF_ID)).toBe(session);
    stop();
    stop = null;
    expect(getPerfSession(PAGE_PERF_ID)).toBeUndefined();
  });

  it('records a blocked main thread as a freeze, with its length', () => {
    stop = startPageFrameProbe();
    const t = block(run(1000, 30, 16), 41_200); // the capital case: 41 s, no frame, no timer
    const freeze = lastPageFreeze()!;
    expect(freeze.kind).toBe('work');
    expect(freeze.ms).toBeCloseTo(41_200, 5);
    expect(freeze.endedAt).toBe(t);
    expect(statValue('last gap')).toBe('41.2 s (freeze)');
    expect(statValue('longest freeze')).toBe('41.2 s');
  });

  it('records frames held by the browser as "held", not a freeze', () => {
    stop = startPageFrameProbe();
    hold(run(1000, 5, 16), 45_800); // the in-app pane while it is out of view
    expect(lastPageFreeze()!.kind).toBe('held');
    expect(statValue('last gap cause')).toContain('cause unresolved');
    expect(statValue('last gap cause')).not.toContain('not page work');
    expect(statValue('longest freeze')).toBe('none');
    expect(statValue(`gaps ≥ ${FREEZE_MS} ms (last 8)`)).toBe('0 freeze, 1 held');
  });

  it('does not count a frame just under the threshold as a gap', () => {
    stop = startPageFrameProbe();
    block(run(1000, 5, 16), FREEZE_MS - 1);
    expect(lastPageFreeze()).toBeNull();
  });

  it('does not count time in a hidden tab as a gap', () => {
    stop = startPageFrameProbe();
    let t = run(1000, 5, 16);
    t += 5_000;
    notePageFrame(t, true); // the tab was hidden
    run(t, 2, 16); // the first visible frames after
    expect(lastPageFreeze()).toBeNull();
  });

  it('names the cause from a browser report that arrives after the freeze', () => {
    stop = startPageFrameProbe();
    const frozenFrom = run(1000, 5, 16);
    block(frozenFrom, 3_000);
    expect(statValue('last gap cause')).toBe('waiting for the browser report');
    notePageLongFrame({
      startTime: frozenFrom + 2,
      duration: 2_990,
      scripts: [
        { invoker: 'TimerHandler:setTimeout', sourceURL: 'http://x/src/town/townEngine.ts', sourceFunctionName: 'generateTownPlan', duration: 2_900 },
      ],
    });
    const freeze = pageFreezes()[0];
    expect(freeze.causes[0].name).toContain('generateTownPlan');
    expect(freeze.causes[0].name).toContain('townEngine.ts');
    expect(statValue('last gap cause')).toContain('generateTownPlan');
  });

  it('keeps script evidence delivered before the frame that reveals the gap', () => {
    stop = startPageFrameProbe();
    const from = run(1000, 5, 16);
    // Observer delivery can precede rAF recovery. The report is evidence even
    // though the page cannot know the complete gap until that frame arrives.
    notePageLongFrame({ startTime: from + 2, duration: 2990, scripts: [
      { invoker: 'TimerHandler:setTimeout', sourceURL: 'http://x/src/town/townEngine.ts', sourceFunctionName: 'generateTownPlan', duration: 2900 },
    ] });
    block(from, 3000);
    expect(lastPageFreeze()!.reported).toBe(true);
    expect(statValue('last gap cause')).toContain('generateTownPlan');
    expect(lastPageFreeze()!.causes[0].ms).toBe(2900);
  });

  it('retains an early source-unavailable task report without inventing script names', () => {
    stop = startPageFrameProbe();
    const from = run(1000, 5, 16);
    notePageLongFrame({ startTime: from + 2, duration: 990 }, true);
    block(from, 1000);
    expect(lastPageFreeze()!.reported).toBe(true);
    expect(lastPageFreeze()!.causes).toEqual([]);
    expect(statValue('last gap cause')).toBe('long task reported; this browser gives no script names');
  });

  it('does not carry an early report through measurement bypass into a new gap', () => {
    stop = startPageFrameProbe();
    const from = run(1000, 5, 16);
    notePageLongFrame({ startTime: from, duration: 5000 }, true);
    setPerfMeasurementEnabled(false);
    setPerfMeasurementEnabled(true);
    notePageFrame(from + 2000, false);
    block(from + 2000, 1000);
    expect(lastPageFreeze()!.reported).toBe(false);
  });

  it('keeps only eight early reports and does not attach nonoverlapping ones', () => {
    stop = startPageFrameProbe();
    const from = run(1000, 5, 16);
    notePageLongFrame({ startTime: from + 1, duration: 500 }, true);
    for (let i = 0; i < 8; i++) notePageLongFrame({ startTime: from - 1000 + i * 60, duration: 50 }, true);
    block(from, 1000);
    expect(lastPageFreeze()!.reported).toBe(false);
  });

  it('ignores a browser report that does not overlap the freeze', () => {
    stop = startPageFrameProbe();
    const t = block(run(1000, 5, 16), 600);
    notePageLongFrame({ startTime: t + 5_000, duration: 80, scripts: [{ invoker: 'click', duration: 70 }] });
    expect(pageFreezes()[0].causes).toEqual([]);
    expect(pageFreezes()[0].reported).toBe(false);
  });

  it('forgets its gaps when the last user releases it', () => {
    stop = startPageFrameProbe();
    block(run(1000, 3, 16), 900);
    expect(lastPageFreeze()).not.toBeNull();
    stop();
    stop = null;
    expect(lastPageFreeze()).toBeNull();
  });
});

describe('pill on a page with no 3D', () => {
  it('shows the page fps and the last freeze', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react');
    const React = await import('react');
    const { PerfOverlayView } = await import('../PerfOverlay');
    localStorage.clear();
    // This is a retained-reading UI check, not a wall-clock benchmark. A
    // runner scheduling gap must not replace the intentionally supplied gap.
    const clock = vi.spyOn(performance, 'now').mockReturnValue(5000);
    try {
    stop = startPageFrameProbe();
    // A freeze that ended just now, on the test's real clock. The test clock
    // starts near zero, so the freeze is short enough to fit after it.
    const now = performance.now();
    run(now - 1_232, 1, 16);
    block(now - 1_200, 1_200);
    const view = render(React.createElement(PerfOverlayView));
    // Slow readings now open their explanation unless the person explicitly
    // collapses it. Exercise that normal action before checking the pill.
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse performance monitor' }));
    const pill = await screen.findByTitle('Performance (Alt+P)');
    expect(pill.textContent).toContain('page');
    expect(pill.textContent).not.toContain('no 3D');
    expect((await screen.findByTestId('perf-pill-freeze')).textContent).toContain('froze 1.2 s');
    view.unmount();
    } finally { clock.mockRestore(); }
  });
});
