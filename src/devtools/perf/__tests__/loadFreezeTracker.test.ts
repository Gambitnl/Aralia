import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  evaluateWatchdogTick,
  getLoadFreezeSnapshot,
  markLoadPhase,
  resetLoadFreezeTracker,
  startLoadFreezeWatchdog,
  stopLoadFreezeWatchdogForTests,
} from '../loadFreezeTracker';

describe('loadFreezeTracker', () => {
  let fakeNow = 1000;

  beforeEach(() => {
    fakeNow = 1000;
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    stopLoadFreezeWatchdogForTests();
    resetLoadFreezeTracker();
  });

  afterEach(() => {
    stopLoadFreezeWatchdogForTests();
    resetLoadFreezeTracker();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('links each freeze to the phase initiated before it and backfills nextStarted', () => {
    startLoadFreezeWatchdog(250);
    const bootstrap = markLoadPhase('App bootstrap');

    // Normal 50 ms heartbeats do not trigger a freeze.
    fakeNow += 50;
    evaluateWatchdogTick();
    fakeNow += 50;
    evaluateWatchdogTick();
    expect(getLoadFreezeSnapshot().freezes).toHaveLength(0);

    // Simulate a 1,100 ms main-thread hang after bootstrap initiated.
    fakeNow += 1100;
    evaluateWatchdogTick();

    const midSnap = getLoadFreezeSnapshot();
    expect(midSnap.freezes).toHaveLength(1);
    expect(midSnap.freezes[0].durationMs).toBe(1100);
    expect(midSnap.freezes[0].initiatedBefore?.name).toBe(bootstrap.name);
    expect(midSnap.freezes[0].nextStarted).toBeNull();

    // Next load phase starts after recovery and backfills nextStarted.
    fakeNow += 10;
    const next = markLoadPhase('WebGPU renderer init', 'ground');
    const afterSnap = getLoadFreezeSnapshot();
    expect(afterSnap.freezes[0].nextStarted?.name).toBe(next.name);
    expect(afterSnap.freezes[0].nextStarted?.detail).toBe('ground');
  });

  it('aggregates totalFreezeMs and worstFreezeMs and resets cleanly', () => {
    startLoadFreezeWatchdog(200);
    markLoadPhase('WebGPU renderer init');
    fakeNow += 450;
    evaluateWatchdogTick();

    fakeNow += 10;
    markLoadPhase('Wildkin model load', 'fighter');
    fakeNow += 900;
    evaluateWatchdogTick();

    const snap = getLoadFreezeSnapshot();
    expect(snap.watchdogActive).toBe(true);
    expect(snap.freezes).toHaveLength(2);
    expect(snap.lowestFreezeMs).toBe(450);
    expect(snap.worstFreezeMs).toBe(910);
    expect(snap.totalFreezeMs).toBe(1360);

    resetLoadFreezeTracker();
    const cleared = getLoadFreezeSnapshot();
    expect(cleared.freezes).toHaveLength(0);
    expect(cleared.phases).toHaveLength(0);
    expect(cleared.totalFreezeMs).toBe(0);
    expect(cleared.lowestFreezeMs).toBe(0);
    expect(cleared.worstFreezeMs).toBe(0);
  });
});
