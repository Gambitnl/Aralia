/** Verifies bounded bypass, independent cadence evidence and restoration on every exit. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PerfMeasurementComparison } from '../PerfMeasurementComparison';
import { isPerfMeasurementEnabled, setPerfMeasurementEnabled } from '../perfControl';

let next: FrameRequestCallback | null, now: number;
beforeEach(() => {
  vi.useFakeTimers(); now = 0; next = null;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { next = callback; return 1; }));
  vi.stubGlobal('cancelAnimationFrame', vi.fn(() => { next = null; }));
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  setPerfMeasurementEnabled(true);
});
afterEach(() => { cleanup(); setPerfMeasurementEnabled(true); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const frame = (time: number) => { now = time; const callback = next; next = null; callback?.(time); };
const runPhase = (end: number, step: number) => { act(() => { while (now < end) frame(Math.min(end, now + step)); }); };
const report = () => (screen.getByLabelText('Tracker comparison report text') as HTMLTextAreaElement).value;

it('measures independent on/off/on page cadence and restores measurement with bounded, qualified evidence', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20);
  expect(isPerfMeasurementEnabled()).toBe(false);
  expect(screen.getByRole('status').textContent).toContain('B · tracker off');
  runPhase(20_000, 40);
  expect(isPerfMeasurementEnabled()).toBe(true);
  runPhase(30_000, 20);
  expect(screen.getByRole('status').textContent).toContain('Complete:');
  expect(report()).toContain('A1 · tracker on: 50.0 page callbacks/s; 20.0 ms mean');
  expect(report()).toContain('B · tracker off: 25.0 page callbacks/s; 40.0 ms mean');
  expect(report()).toContain('A2 · tracker on: 50.0 page callbacks/s; 20.0 ms mean');
  expect(report()).toContain('not rendered scene frames');
  expect(report()).toContain('one run cannot isolate observer cost');
  expect(next).toBeNull(); expect(isPerfMeasurementEnabled()).toBe(true);
});

it('keeps a long delivered gap in evidence rather than silently excluding the stall', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  act(() => { frame(2000); frame(2020); frame(4520); frame(10_000); });
  expect(report()).toContain('2 gaps >1 s');
  expect(report()).toContain('5480.0 ms worst');
});

it('cancel remains accessible during bypass and restores immediately', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20); expect(isPerfMeasurementEnabled()).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel comparison and restore tracker' }));
  expect(isPerfMeasurementEnabled()).toBe(true); expect(next).toBeNull();
  expect(report()).toContain('Cancelled:');
});

it('invalidates a hidden-page run and restores without waiting for another animation callback', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(isPerfMeasurementEnabled()).toBe(true); expect(report()).toContain('document became hidden');
});

it('restores on the safety deadline even when animation delivery stops in B', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20); expect(isPerfMeasurementEnabled()).toBe(false);
  act(() => vi.advanceTimersByTime(35_000));
  expect(isPerfMeasurementEnabled()).toBe(true); expect(report()).toContain('35 s safety limit');
});

it('restores the original disabled preference on teardown rather than leaving a comparison override', () => {
  setPerfMeasurementEnabled(false);
  const view = render(<PerfMeasurementComparison onClose={() => {}} />);
  expect(isPerfMeasurementEnabled()).toBe(true);
  view.unmount(); expect(isPerfMeasurementEnabled()).toBe(false);
});

it('retains partial B measurements and exact observed bounds when cancellation follows a callback gap', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20);
  act(() => { frame(12_000); frame(12_020); frame(12_200); now = 12_500; });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel comparison and restore tracker' }));
  expect(report()).toContain('B · tracker off: 10.0 page callbacks/s; 100.0 ms mean');
  expect(report()).toContain('partial phase, page-time 10000.0–12500.0 ms');
  expect(report()).toContain('Measured intervals 12000.0–12200.0 ms');
  expect(report()).toContain('No independent callback observed 12200.0–12500.0 ms (300.0 ms)');
  expect(report()).not.toContain('A2 · tracker on:');
  expect(isPerfMeasurementEnabled()).toBe(true);
});

it('retains the observed phase and unobserved tail when the safety callback runs after animation delivery stops', () => {
  render(<PerfMeasurementComparison onClose={() => {}} />);
  runPhase(10_000, 20);
  act(() => { frame(12_000); frame(12_020); now = 35_000; vi.advanceTimersByTime(35_000); });
  expect(report()).toContain('B · tracker off: 50.0 page callbacks/s; 20.0 ms mean');
  expect(report()).toContain('Measured intervals 12000.0–12020.0 ms');
  expect(report()).toContain('No independent callback observed 12020.0–35000.0 ms (22980.0 ms)');
  expect(report()).toContain('35 s safety limit');
  expect(isPerfMeasurementEnabled()).toBe(true);
});
