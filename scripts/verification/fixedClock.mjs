#!/usr/bin/env node
// A fixed-step frame clock for the rendered cloth checks (GG-685, 2026-11-23).
//
// WHY. A cloth sample used to be "wait 300 ms of wall clock, read the GPU".
// Two things moved under that sample between runs: the walk phase (the pose
// the cloth was measured on) and the solver's substep count, which follows the
// frame delta (`clothSystem.stepFrame`: ceil(dt / CLOTH_SUBSTEP)). A pinch that
// lasts a few frames per stride therefore changed verdict run to run — the same
// code produced 20.7 mm through the deltoid and a clean pass — and a before/
// after number could not be trusted.
//
// HOW. Playwright installs this before any page script runs. `performance.now`
// becomes a counter this module owns, and `requestAnimationFrame` queues the
// callback instead of scheduling it with the compositor. Nothing renders until
// `__fixedClock.step(n)` runs, and every one of those frames advances the clock
// by the same `FRAME_MS`, so three's `Clock.getDelta()` (what R3F feeds
// `useFrame`), the walk integration and the cloth substep count are identical
// on every run.
//
// FRAME_MS is 1000/60, i.e. two CLOTH_SUBSTEPs, so a frame is exactly two
// cloth substeps of 1/120 s each — a fixed, documented integration step rather
// than whatever the machine managed that second.
//
// The page's own timers (setTimeout, fetch, decode) keep running in real time;
// only the animation clock is ours. Playwright's `waitForFunction` polls with
// requestAnimationFrame by default, so a caller that waits on the page must
// pass `polling: <ms>` or use `waitForReady` below.
//
// NO FRAMES BEFORE THE START LINE. `waitForReady` polls in REAL time and does
// not step: a page stepped while it loads plays an unknown number of frames
// before the caller's first sample, which moves the walk phase — exactly the
// variance this module exists to remove. A page that needs the loop to run in
// order to load passes `framesPerPoll` explicitly, and then anchors its own
// animation clock afterwards (the wildkin studio anchors with `setTimeSec(0)`).
//
// Math.random IS SEEDED. `Entity3D` places each figure at a random angle around
// its walk circle (`Math.random() * 2π`), so the same code was measured on a
// different heading every run. The blueprint generators keep their own seeded
// RNG and are unaffected.

/** One simulated frame, ms. 1000/60 s = exactly two cloth substeps. */
export const FRAME_MS = 1000 / 60;

/**
 * Install the clock in `page` (must be called before `page.goto`).
 * Adds `window.__fixedClock = { now(), frames, step(n, ms?), errors[] }`.
 */
export async function installFixedClock(page, { seed = 0x5eed } = {}) {
  await page.addInitScript((seedValue) => {
    const state = { now: 0, frames: 0, queue: [], errors: [] };
    performance.now = () => state.now;
    // mulberry32: a fixed stream, so a randomly-placed figure stays put
    let rngState = seedValue >>> 0;
    Math.random = () => {
      rngState = (rngState + 0x6d2b79f5) >>> 0;
      let t = rngState;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    window.requestAnimationFrame = (cb) => {
      state.queue.push(cb);
      return state.queue.length;
    };
    window.cancelAnimationFrame = () => {};
    window.__fixedClock = {
      now: () => state.now,
      frames: () => state.frames,
      queued: () => state.queue.length,
      errors: () => state.errors.slice(),
      step(frames, ms = 16.666666666666668) {
        for (let i = 0; i < frames; i++) {
          state.now += ms;
          state.frames += 1;
          const due = state.queue;
          state.queue = [];
          for (const cb of due) {
            try {
              cb(state.now);
            } catch (e) {
              // one bad callback must not swallow the rest of the sequence:
              // the check reports these next to the page errors
              state.errors.push(String((e && e.message) || e).slice(0, 200));
            }
          }
        }
        return state.frames;
      },
    };
  }, seed);
}

/** Step `frames` frames (default cadence) — a round trip to the page. */
export async function stepFrames(page, frames) {
  return page.evaluate((n) => window.__fixedClock.step(n), frames);
}

/**
 * Wait for a ready condition while keeping the animation clock moving: the
 * page may gate its own start on requestAnimationFrame, so polling alone would
 * never let it finish. `predicate` runs in the page.
 */
export async function waitForReady(
  page,
  predicate,
  { timeoutMs = 180000, framesPerPoll = 0, intervalMs = 50, arg = undefined } = {},
) {
  const start = Date.now();
  let recoveries = 0;
  for (;;) {
    try {
      if (await page.evaluate(predicate, arg)) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error('fixedClock: the page never became ready (see the check output for the page errors)');
      }
      if (framesPerPoll > 0) await page.evaluate((n) => window.__fixedClock.step(n), framesPerPoll);
    } catch (err) {
      const message = String((err && err.message) || err);
      // A cold Vite server optimises a dependency and forces a full reload. That
      // tears the execution context down mid-poll; the clock is installed with
      // addInitScript, so it comes back with the new document and the wait can
      // simply continue. A reload is the page starting over, not the check
      // failing (2026-11-23: this was the "page never became ready" failure).
      if (!/Execution context was destroyed|navigat/i.test(message)) throw err;
      if (++recoveries > 3 || Date.now() - start > timeoutMs) throw err;
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      await page.waitForTimeout(250);
      continue;
    }
    await page.waitForTimeout(intervalMs);
  }
}
