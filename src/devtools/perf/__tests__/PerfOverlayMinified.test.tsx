/**
 * @file PerfOverlayMinified.test.tsx
 * Holds the minified panel state (Remy, 2026-10-30). Minified is a fourth
 * state beside the pill, the default panel and the maximized view. It keeps
 * the live headline numbers, retains threshold evidence, and survives a reload.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PerfOverlayView } from '../PerfOverlay';
import { acquirePerfSession, clearPerfSessions } from '../perfRegistry';
import { isPerfMeasurementEnabled, setPerfMeasurementEnabled } from '../perfControl';

const PANEL_SIZE_KEY = 'aralia.perfPanelSize';

beforeEach(() => {
  localStorage.setItem('aralia.perfHud', 'panel');
  acquirePerfSession('minified-test', 'Test Surface');
});

afterEach(() => {
  cleanup();
  setPerfMeasurementEnabled(true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearPerfSessions();
  localStorage.clear();
});

const panel = () => screen.getByTestId('perf-panel');
const miniButton = () => screen.getByRole('button', { name: /minify performance monitor|show the full performance monitor/i });

describe('performance monitor minified state', () => {
  it.each(['pill', 'hidden'])('shows a non-blocking setup alert, with explicit Alt+P opt-in, from %s', (preference) => {
    localStorage.setItem('aralia.perfHud', preference);
    const session=acquirePerfSession('minified-test','Test Surface'),base=session.snapshot();
    vi.spyOn(session,'snapshot').mockReturnValue({...base,live:true,frame:{...base.frame,samples:20,fps:20,meanMs:50,p95Ms:50,worstMs:50}});
    const view=render(<PerfOverlayView keepSetupControlsClear />);
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    const alert=screen.getByRole('region',{name:'Compact performance diagnosis'});
    expect(alert).toHaveStyle({pointerEvents:'none'});
    expect(alert).toHaveTextContent('FPS');
    fireEvent.keyDown(window,{key:'p',altKey:true});
    expect(panel()).toBeTruthy();
    expect(screen.queryByRole('region',{name:'Compact performance diagnosis'})).toBeNull();
    fireEvent.click(screen.getByTitle('Collapse (Alt+P)'));
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    expect(screen.queryByRole('region',{name:'Compact performance diagnosis'})).toBeNull();
    view.rerender(<PerfOverlayView />);
    expect(screen.queryByTestId('perf-panel')).toBeNull();
  });

  it('compacts an automatically expanded gameplay report when a conversation opens, preserving the manual report', () => {
    localStorage.setItem('aralia.perfHud', 'pill');
    const session = acquirePerfSession('minified-test', 'Test Surface'), base = session.snapshot();
    vi.spyOn(session, 'snapshot').mockReturnValue({...base, live:true, frame:{...base.frame, samples:20, fps:20, meanMs:50, p95Ms:50, worstMs:50}});
    const view = render(<PerfOverlayView />);
    expect(panel()).toBeTruthy();
    view.rerender(<PerfOverlayView keepSetupControlsClear />);
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    expect(screen.getByRole('region', {name:'Compact performance diagnosis'})).toHaveStyle({pointerEvents:'none', top:'10px'});
    fireEvent.keyDown(window, {key:'p', altKey:true});
    expect(panel()).toBeTruthy();
    expect(within(panel()).getByTitle('Copy the live reading and the diagnosis as text')).toBeTruthy();
  });

  it('restores the full automatic report when setup ends without writing a preference', () => {
    localStorage.setItem('aralia.perfHud', 'pill');
    const session=acquirePerfSession('minified-test','Test Surface'),base=session.snapshot();
    vi.spyOn(session,'snapshot').mockReturnValue({...base,live:true,frame:{...base.frame,samples:20,fps:20,meanMs:50,p95Ms:50,worstMs:50}});
    const view=render(<PerfOverlayView keepSetupControlsClear />);
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    view.rerender(<PerfOverlayView />);
    expect(panel()).toBeTruthy();
    expect(localStorage.getItem('aralia.perfHud')).toBe('pill');
  });
  it('exposes the bounded cost comparison in compact mode and keeps restoration visible during bypass', async () => {
    vi.useFakeTimers(); localStorage.setItem(PANEL_SIZE_KEY, 'minified');
    render(<PerfOverlayView />);
    fireEvent.click(screen.getByRole('button', { name: 'Compare tracker cost (30 s)' }));
    expect(screen.getByRole('region', { name: 'Tracker measurement comparison' })).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(10_020); });
    expect(isPerfMeasurementEnabled()).toBe(false);
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel comparison and restore tracker' }));
    expect(isPerfMeasurementEnabled()).toBe(true); expect(panel()).toBeTruthy();
    expect(screen.getByLabelText('Tracker comparison report text')).toBeTruthy();
  });

  it('keeps matched causes and uncertainty visible while preserving full interval evidence and export',async()=>{
    vi.useFakeTimers();localStorage.setItem(PANEL_SIZE_KEY,'minified');
    const session=acquirePerfSession('minified-test','Test Surface'),base=session.snapshot();
    const reading={...base,live:true,cpuMs:30,
      frame:{...base.frame,samples:20,fps:20,meanMs:50,p95Ms:50,worstMs:50},
      gpu:{...base.gpu,meanMs:15},cpuParts:[{name:'draw: 634 objects → output',ms:19}],
      reactRender:{status:'off' as const,windowMs:10000,rows:[]},
      attribution:{frames:20,windowMs:1000,meanFrameMs:50,callbackMs:30,outsideScriptMs:15,browserRenderingMs:0,unknownMs:5,
        browserCoverage:'long-animation-frame' as const,sources:[{name:'MessagePort performWorkUntilDeadline',ms:12,source:'event' as const}],
        gaps:[{startMs:100,endMs:105,durationMs:5,frameMs:50,timerObservations:{intervalMs:25,insideCount:0}}]},
    };
    vi.spyOn(session,'snapshot').mockReturnValue(reading);
    render(<PerfOverlayView/>);
    const card=screen.getByRole('region',{name:'Below 40 FPS explanation'});
    expect(screen.getByTestId('perf-slow-accounting').textContent).toContain('coverage gap 5.0');
    expect(screen.getByTestId('perf-slow-accounting').closest('details')).toBeNull();
    expect(screen.getByText('MessagePort performWorkUntilDeadline').closest('details')).toBeNull();
    expect(screen.getByText('12.0 ms/frame')).toBeTruthy();
    expect(screen.getByText(/Evidence is incomplete; unmeasured script/).closest('details')).toBeNull();
    expect(screen.getByTestId('perf-slow-investigation').textContent).toContain('Next: trace unmatched callbacks');
    const disclosure=screen.getByTestId('perf-slow-supporting-details') as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    expect(screen.getByText(/Uncovered page-time 100.0–105.0/).closest('details')).toBe(disclosure);
    // Preserve the person's expanded evidence through regular measurement polls.
    disclosure.open=true;await act(async()=>{vi.advanceTimersByTime(250);});
    expect(screen.getByTestId('perf-slow-supporting-details')).toBe(disclosure);expect(disclosure.open).toBe(true);
    expect(screen.getByRole('region',{name:'Below 40 FPS explanation'})).toBe(card);
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Copy full evidence'}));});
    const report=(screen.getByRole('textbox',{name:'Performance report text'}) as HTMLTextAreaElement).value;
    expect(report).toContain('coverage gap 5.0');expect(report).toContain('Uncovered page-time 100.0–105.0');
    expect(report).toContain('optional React subtree profiling');
    fireEvent.click(miniButton());
    expect(screen.queryByTestId('perf-slow-supporting-details')).toBeNull();
    expect(within(card).getByText(/Uncovered page-time 100.0–105.0/).closest('details')).toBeNull();
  });

  for (const preference of ['pill','hidden']) {
    it('keeps one stable compact panel across threshold oscillation from '+preference,async()=>{
      vi.useFakeTimers();localStorage.setItem('aralia.perfHud',preference);localStorage.setItem(PANEL_SIZE_KEY,'minified');
      const session=acquirePerfSession('minified-test','Test Surface'),base=session.snapshot();let meanMs=16;
      vi.spyOn(session,'snapshot').mockImplementation(()=>({...base,live:true,frame:{...base.frame,samples:20,fps:1000/meanMs,meanMs,p95Ms:meanMs,worstMs:meanMs}}));
      render(<PerfOverlayView/>);expect(screen.queryByTestId('perf-panel')).toBeNull();
      meanMs=25.1;await act(async()=>{vi.advanceTimersByTime(250);});
      const mounted=panel(),width=mounted.style.width;
      for (const ms of [24.9,25.1,16,25.2,24.8,16]) {
        meanMs=ms;await act(async()=>{vi.advanceTimersByTime(250);});
        expect(panel()).toBe(mounted);expect(panel().style.width).toBe(width);
        expect(screen.getByTestId('perf-slow-explanation').dataset.status).toBe(ms<=25?'recovered':'incomplete');
      }
      expect(screen.getByText('FPS RECOVERED · last slow reading')).toBeTruthy();
      fireEvent.click(screen.getByTitle('Collapse (Alt+P)'));
      expect(screen.queryByTestId('perf-panel')).toBeNull();expect(screen.getByTitle('Performance (Alt+P)')).toBeTruthy();
      await act(async()=>{vi.advanceTimersByTime(250);});expect(screen.queryByTestId('perf-panel')).toBeNull();
      for (const ms of [25.1,16,50,24.9,25.2]) {
        meanMs=ms;await act(async()=>{vi.advanceTimersByTime(250);});
        expect(screen.queryByTestId('perf-panel')).toBeNull();
      }
      expect(localStorage.getItem('aralia.perfExplicitCollapse')).toBe('yes');
      cleanup();render(<PerfOverlayView/>);
      expect(screen.queryByTestId('perf-panel')).toBeNull();
      fireEvent.click(screen.getByTitle('Performance (Alt+P)'));
      expect(screen.getByRole('region',{name:'Below 40 FPS explanation'})).toBeTruthy();
      expect(localStorage.getItem('aralia.perfExplicitCollapse')).toBe('no');
    });
  }
  it('clears recovered history when the measured surface resets',async()=>{
    vi.useFakeTimers();const session=acquirePerfSession('minified-test','Test Surface'),base=session.snapshot();let meanMs=50,samples=20;
    vi.spyOn(session,'snapshot').mockImplementation(()=>({...base,live:samples>0,recentSlowFrame:undefined,frame:{...base.frame,samples,fps:1000/meanMs,meanMs,p95Ms:meanMs,worstMs:meanMs}}));
    render(<PerfOverlayView/>);meanMs=16;await act(async()=>{vi.advanceTimersByTime(250);});
    expect(screen.getByText('FPS RECOVERED · last slow reading')).toBeTruthy();
    samples=0;await act(async()=>{vi.advanceTimersByTime(250);});expect(screen.queryByTestId('perf-slow-explanation')).toBeNull();
  });

  it('keeps investigation controls open as polling changes current and recovered evidence', async () => {
    vi.useFakeTimers();
    const session=acquirePerfSession('minified-test','Test Surface');
    const base=session.snapshot();let meanMs=1000/60;
    vi.spyOn(session,'snapshot').mockImplementation(()=>({
      ...base,live:true,frame:{...base.frame,samples:20,fps:1000/meanMs,meanMs,p95Ms:meanMs,worstMs:meanMs},
    }));
    render(<PerfOverlayView/>);
    const summary=screen.getByText('Investigate uncovered JS (optional sampling)');
    const disclosure=summary.closest('details')!;
    // A native summary click owns this DOM state. Polling must preserve the
    // same disclosure node while the mandatory explanation changes beside it.
    disclosure.open=true;
    meanMs=50;await act(async()=>{vi.advanceTimersByTime(250);});
    expect(screen.getByRole('region',{name:'Below 40 FPS explanation'})).toBeTruthy();
    expect(screen.getByText('Investigate uncovered JS (optional sampling)').closest('details')).toBe(disclosure);
    expect(disclosure.open).toBe(true);
    meanMs=1000/60;await act(async()=>{vi.advanceTimersByTime(250);});
    expect(screen.queryByRole('region',{name:'Below 40 FPS explanation'})).toBeNull();
    expect(screen.getByRole('region',{name:'Previous below-40 FPS explanation'})).toBeTruthy();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'copy'}));});
    expect((screen.getByRole('textbox',{name:'Performance report text'}) as HTMLTextAreaElement).value).toContain('PREVIOUS BELOW-40 DIAGNOSIS (recovered; not current timing)');
    expect(screen.getByText('Investigate uncovered JS (optional sampling)').closest('details')).toBe(disclosure);
    expect(disclosure.open).toBe(true);
  });
  it('opens in the default size, with the diagnosis tabs in view', () => {
    render(<PerfOverlayView />);
    expect(panel().dataset.minified).toBe('false');
    expect(miniButton().getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'passes' })).toBeTruthy();
  });

  it('keeps the headline numbers and hides the diagnosis when minified', () => {
    render(<PerfOverlayView />);
    fireEvent.click(miniButton());
    expect(panel().dataset.minified).toBe('true');
    expect(miniButton().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Test Surface')).toBeTruthy();
    expect(screen.getByText('mean ms')).toBeTruthy();
    expect(screen.getByText('p95 ms')).toBeTruthy();
    expect(screen.getByText('worst ms')).toBeTruthy();
    expect(screen.getByText('gpu')).toBeTruthy();
    expect(screen.getByText('CPU callback')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'passes' })).toBeNull();
    expect(screen.queryByText('Scene and memory details')).toBeNull();
    expect(screen.queryByText('budget')).toBeNull();
    expect(localStorage.getItem(PANEL_SIZE_KEY)).toBe('minified');
  });

  it('returns to the default size on a second press', () => {
    render(<PerfOverlayView />);
    fireEvent.click(miniButton());
    fireEvent.click(miniButton());
    expect(panel().dataset.minified).toBe('false');
    expect(screen.getByRole('button', { name: 'passes' })).toBeTruthy();
    expect(localStorage.getItem(PANEL_SIZE_KEY)).toBe('default');
  });

  it('opens minified after a reload when minified was the last choice', () => {
    localStorage.setItem(PANEL_SIZE_KEY, 'minified');
    render(<PerfOverlayView />);
    expect(panel().dataset.minified).toBe('true');
  });

  it('lets maximize win, and restore return to the minified size', () => {
    render(<PerfOverlayView />);
    fireEvent.click(miniButton());
    fireEvent.click(screen.getByRole('button', { name: 'Maximize performance monitor' }));
    expect(panel().dataset.maximized).toBe('true');
    expect(panel().dataset.minified).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Restore performance monitor' }));
    expect(panel().dataset.minified).toBe('true');
  });

  it('restores and minifies in one press from the maximized view', () => {
    render(<PerfOverlayView />);
    fireEvent.click(screen.getByRole('button', { name: 'Maximize performance monitor' }));
    fireEvent.click(miniButton());
    expect(panel().dataset.maximized).toBe('false');
    expect(panel().dataset.minified).toBe('true');
  });

  it('keeps the collapse button working from the minified size', () => {
    render(<PerfOverlayView />);
    fireEvent.click(miniButton());
    fireEvent.click(screen.getByTitle('Collapse (Alt+P)'));
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    expect(screen.getByTitle('Performance (Alt+P)')).toBeTruthy();
  });
});
