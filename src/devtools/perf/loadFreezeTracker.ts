// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Tracks long main-thread freezes during initial page bootstrap, world load,
//   and live gameplay, linking each freeze to the last loading phase initiated
//   right before the hang and the next phase that begins once the thread recovers.
//
// WHY IT EXISTS:
//   Startup hangs freeze the UI and renderer before normal per-frame probes run
//   or between Async/WebGPU steps. A 50 ms heartbeat started before React mounts
//   captures every >250 ms freeze gap and answers: "what started right before
//   the app froze, how long did it hang, and what started next?"
//
// HOW IT FITS IN THE ARCHITECTURE:
//   - Zero React/Three.js imports so it can start in `earlyPageWork.ts`.
//   - Phases are marked from bootstrap, DataLoaderGate, World3DScene,
//     World3DWrapper, and `useWildkinEntityHandle`.
//   - Displayed in `PerfOverlay.tsx` ("LOAD & FREEZE TIMELINE") and exposed on
//     `window.__araliaLoadFreezeTracker`.
// ============================================================================

export interface LoadPhaseEvent {
  id: number;
  atMs: number;
  name: string;
  detail?: string;
}

export interface FreezeEvent {
  id: number;
  startedAtMs: number;
  endedAtMs: number;
  durationMs: number;
  initiatedBefore: LoadPhaseEvent | null;
  nextStarted: LoadPhaseEvent | null;
}

export interface LoadFreezeSnapshot {
  freezes: FreezeEvent[];
  phases: LoadPhaseEvent[];
  totalFreezeMs: number;
  lowestFreezeMs: number;
  worstFreezeMs: number;
  watchdogActive: boolean;
}

const MAX_PHASES = 40;
const MAX_FREEZES = 24;
const HEARTBEAT_INTERVAL_MS = 50;
const DEFAULT_FREEZE_THRESHOLD_MS = 250;

let nextId = 1;
const phases: LoadPhaseEvent[] = [];
const freezes: FreezeEvent[] = [];
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let watchdogThresholdMs = DEFAULT_FREEZE_THRESHOLD_MS;
let lastTickMs: number | null = null;
let hiddenDuringInterval = false;
let visibilityAttached = false;

const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    hiddenDuringInterval = true;
  } else {
    // Reset baseline when returning to a visible tab so background throttling does not count as a freeze.
    lastTickMs = now();
    hiddenDuringInterval = false;
  }
}

/**
 * Evaluates a watchdog heartbeat sample and records a FreezeEvent whenever
 * main-thread responsiveness stalled longer than the configured threshold.
 */
export function evaluateWatchdogTick(currentMs: number = now()): void {
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  if (!visible) {
    hiddenDuringInterval = true;
    lastTickMs = currentMs;
    return;
  }
  if (hiddenDuringInterval) {
    hiddenDuringInterval = false;
    lastTickMs = currentMs;
    return;
  }
  if (lastTickMs !== null) {
    const gapMs = currentMs - lastTickMs;
    if (gapMs >= watchdogThresholdMs) {
      const latestPhase = phases.length > 0 ? { ...phases[phases.length - 1] } : null;
      freezes.push({
        id: nextId++,
        startedAtMs: lastTickMs,
        endedAtMs: currentMs,
        durationMs: gapMs,
        initiatedBefore: latestPhase,
        nextStarted: null,
      });
      if (freezes.length > MAX_FREEZES) {
        freezes.shift();
      }
    }
  }
  lastTickMs = currentMs;
}

/**
 * Starts the 50 ms main-thread freeze watchdog (idempotent). Should be called
 * as early as possible during app bootstrap so initial bundle/scene hangs are captured.
 */
export function startLoadFreezeWatchdog(thresholdMs: number = DEFAULT_FREEZE_THRESHOLD_MS): void {
  watchdogThresholdMs = Math.max(50, thresholdMs);
  if (watchdogTimer !== null) return;
  lastTickMs = now();
  hiddenDuringInterval = typeof document !== 'undefined' && document.visibilityState !== 'visible';
  if (typeof document !== 'undefined' && !visibilityAttached) {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityAttached = true;
  }
  watchdogTimer = setInterval(() => {
    evaluateWatchdogTick();
  }, HEARTBEAT_INTERVAL_MS);
}

/**
 * Records a notable startup/loading milestone and attaches it as `nextStarted`
 * to any preceding freeze that was waiting for the next phase after recovery.
 */
export function markLoadPhase(name: string, detail?: string): LoadPhaseEvent {
  const atMs = now();
  const entry: LoadPhaseEvent = detail ? { id: nextId++, atMs, name, detail } : { id: nextId++, atMs, name };
  phases.push(entry);
  if (phases.length > MAX_PHASES) {
    phases.shift();
  }
  for (let i = freezes.length - 1; i >= 0; i--) {
    const freeze = freezes[i];
    if (freeze.nextStarted !== null) break;
    if (freeze.endedAtMs <= atMs) {
      freeze.nextStarted = { ...entry };
    }
  }
  return entry;
}

export function getLoadFreezeSnapshot(): LoadFreezeSnapshot {
  let totalFreezeMs = 0;
  let lowestFreezeMs = Number.POSITIVE_INFINITY;
  let worstFreezeMs = 0;
  for (const freeze of freezes) {
    totalFreezeMs += freeze.durationMs;
    if (freeze.durationMs < lowestFreezeMs) {
      lowestFreezeMs = freeze.durationMs;
    }
    if (freeze.durationMs > worstFreezeMs) {
      worstFreezeMs = freeze.durationMs;
    }
  }
  return {
    freezes: freezes.map((freeze) => ({
      ...freeze,
      initiatedBefore: freeze.initiatedBefore ? { ...freeze.initiatedBefore } : null,
      nextStarted: freeze.nextStarted ? { ...freeze.nextStarted } : null,
    })),
    phases: phases.map((phase) => ({ ...phase })),
    totalFreezeMs,
    lowestFreezeMs: freezes.length > 0 ? lowestFreezeMs : 0,
    worstFreezeMs,
    watchdogActive: watchdogTimer !== null,
  };
}

export function resetLoadFreezeTracker(): void {
  phases.length = 0;
  freezes.length = 0;
  lastTickMs = watchdogTimer !== null ? now() : null;
  hiddenDuringInterval = false;
}

export function stopLoadFreezeWatchdogForTests(): void {
  if (watchdogTimer !== null) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  if (typeof document !== 'undefined' && visibilityAttached) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    visibilityAttached = false;
  }
  lastTickMs = null;
}

if (typeof window !== 'undefined') {
  const win = window as unknown as {
    __araliaLoadFreezeTracker?: {
      getSnapshot: typeof getLoadFreezeSnapshot;
      mark: typeof markLoadPhase;
      reset: typeof resetLoadFreezeTracker;
    };
  };
  win.__araliaLoadFreezeTracker = {
    getSnapshot: getLoadFreezeSnapshot,
    mark: markLoadPhase,
    reset: resetLoadFreezeTracker,
  };
}
