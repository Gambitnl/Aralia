#!/usr/bin/env node
// Rendered check for GPU cloth: "cloth must move with walking and turning and
// must not cut through the body" (character cloth+armor campaign, 2026-11-04).
//
// Loads the Entity Forge cloth A/B on the running dev server and steps each
// figure through its walk on a FIXED frame clock (fixedClock.mjs): every
// simulated frame is 1000/60 s, so the walk phase and the cloth substep count
// are the same on every run. Each sample reads the live cloth points back from
// the GPU and measures them against that frame's posed body colliders
// (ClothGarment.measureClearance).
//
// DETERMINISM (GG-685, 2026-11-23). The check used to sample wall clock time,
// so the sampled walk phase and the solver's substep count changed run to run
// and the same code passed and failed. Now:
//   - the page's animation clock is driven by this script, frame by frame;
//   - samples are `--span-ms` of SIMULATED time apart, not wall time;
//   - `--runs 2` repeats the whole sequence in a fresh page and requires the
//     numbers to match to 1e-6 m, which is what makes a before/after number
//     trustworthy. Run it whenever a cloth change is being measured.
//
// Fails when any point is through the DRAWN SKIN by more than 1 mm (deeper
// than the collider's cloth margin — a point inside the margin only is cloth
// pressed flat on the body by a hand or an arm, which is what a pinch looks
// like), when the cloth does not move between samples, or when the page logs
// an error. The report also prints how many points sat inside the margin, so a
// pinch is visible, not hidden.
//
//   node scripts/verification/clothClearance.mjs [--races human,hill_dwarf,...]
//        [--class paladin] [--samples 24] [--span-ms 2400] [--settle-ms 3000]
//        [--runs 1] [--base http://localhost:3000]
//
// Needs the dev server (dev:3000) and system Chrome with a real GPU (ANGLE
// D3D11); set CHROME_PATH to point at another install. Exit code 0 = pass, 1 =
// fail.
import { chromium } from 'playwright';
import { FRAME_MS, installFixedClock, waitForReady } from './fixedClock.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const races = arg('races', 'human,hill_dwarf,half_orc,lightfoot_halfling').split(',');
const klass = arg('class', 'paladin');
const samples = Number(arg('samples', '24'));
/** Simulated milliseconds the samples cover — several walk cycles. */
const spanMs = Number(arg('span-ms', '2400'));
const settleMs = Number(arg('settle-ms', '3000'));
const runs = Math.max(1, Number(arg('runs', '1')));
const base = arg('base', 'http://localhost:3000');
/** Frames between samples. At least one; rounds to whole frames. */
const frameStep = Math.max(1, Math.round(spanMs / Math.max(1, samples - 1) / FRAME_MS));
const settleFrames = Math.round(settleMs / FRAME_MS);

let failed = false;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'],
});

/** One page, one deterministic sample sequence. Nothing here reads the clock. */
async function sampleOnce(race) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  await installFixedClock(page);
  const url = `${base}/Aralia/misc/design.html?step=entityforge&cloth=1&race=${race}&class=${klass}&seed=2`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await waitForReady(page, () => {
    let n = 0;
    window.__entityforge?.scene?.traverse((o) => {
      if (o.userData && o.userData.clothGarment) n++;
    });
    return n > 0;
  });
  const result = await page.evaluate(
    ({ settle, count, step }) => {
      const clock = window.__fixedClock;
      clock.step(settle);
      const rows = [];
      for (let s = 0; s < count; s++) {
        const row = [];
        window.__entityforge.scene.traverse((o) => {
          const g = o.userData && o.userData.clothGarment;
          if (!g) return;
          const clearance = g.measureClearance();
          const positions = g.readPositions();
          // the hem row's average point: the moving end worth measuring
          const cols = g.panel.cols;
          const hemRow = (g.panel.rows - 1) * cols;
          let hx = 0;
          let hy = 0;
          let hz = 0;
          for (let c = 0; c < cols; c++) {
            hx += positions[(hemRow + c) * 3] / cols;
            hy += positions[(hemRow + c) * 3 + 1] / cols;
            hz += positions[(hemRow + c) * 3 + 2] / cols;
          }
          // cloth motion is measured IN THE BODY'S FRAME, not in the world:
          // the forge walks its figures round a circle and turns them, so a
          // world-space hem travels metres of walk and says nothing about the
          // cloth. The top row's pins give the body's lateral axis; with world
          // up that is a frame the walking figure does not rotate in.
          const pins = g.panel.pins.map((p) => p.index);
          const pinA = pins[0] ?? 0;
          const pinB = pins[pins.length - 1] ?? pinA;
          const pin = [positions[pinA * 3], positions[pinA * 3 + 1], positions[pinA * 3 + 2]];
          let ax = positions[pinB * 3] - pin[0];
          let ay = positions[pinB * 3 + 1] - pin[1];
          let az = positions[pinB * 3 + 2] - pin[2];
          const al = Math.hypot(ax, ay, az) || 1;
          ax /= al;
          ay /= al;
          az /= al;
          // ey = world up with the lateral component removed (the walk has no
          // pitch); ez = ex × ey completes a right-handed body frame
          const upDot = ay;
          let ex2 = -upDot * ax;
          let ey2 = 1 - upDot * ay;
          let ez2 = -upDot * az;
          const el2 = Math.hypot(ex2, ey2, ez2) || 1;
          ex2 /= el2;
          ey2 /= el2;
          ez2 /= el2;
          const bx = ay * ez2 - az * ey2;
          const by = az * ex2 - ax * ez2;
          const bz = ax * ey2 - ay * ex2;
          const rx = hx - pin[0];
          const ry = hy - pin[1];
          const rz = hz - pin[2];
          row.push({
            clearance,
            // hem relative to the clasp, in (lateral, up, forward) body axes
            hemLocal: [
              rx * ax + ry * ay + rz * az,
              rx * ex2 + ry * ey2 + rz * ez2,
              rx * bx + ry * by + rz * bz,
            ],
            name: g.mesh.name,
          });
        });
        rows.push(row);
        if (s + 1 < count) clock.step(step);
      }
      return { rows, frames: clock.frames(), clockErrors: clock.errors() };
    },
    { settle: settleFrames, count: samples, step: frameStep },
  );
  const clockErrors = result.clockErrors ?? [];
  if (clockErrors.length) errors.push(...clockErrors);
  await page.close();
  return { race, rows: result.rows, frames: result.frames, errors };
}

const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0);

/** Worst difference between two sample sequences, per garment. */
function deviation(a, b) {
  let worst = 0;
  const n = Math.min(a.length, b.length);
  for (let s = 0; s < n; s++) {
    const ga = a[s] ?? [];
    const gb = b[s] ?? [];
    for (let i = 0; i < Math.min(ga.length, gb.length); i++) {
      worst = Math.max(worst, dist(ga[i].hem, gb[i].hem));
      const ca = ga[i].clearance;
      const cb = gb[i].clearance;
      if (!ca || !cb) continue;
      worst = Math.max(
        worst,
        Math.abs(ca.throughSkin - cb.throughSkin),
        Math.abs(ca.worstSkinDepth - cb.worstSkinDepth),
        Math.abs(ca.minClearance - cb.minClearance),
      );
    }
  }
  return worst;
}

try {
  for (const race of races) {
    const first = await sampleOnce(race);
    let repeatNote = '';
    let repeatOk = true;
    if (runs > 1) {
      const second = await sampleOnce(race);
      const d = deviation(first.rows, second.rows);
      repeatOk = d <= 1e-6 && second.errors.length === 0;
      repeatNote = ` | repeat ${runs}: worst deviation ${d.toExponential(1)} m ${repeatOk ? '(identical)' : '(NOT deterministic)'}`;
      if (!repeatOk) failed = true;
    }
    const { rows, errors } = first;
    const flat = rows.flat();
    const worstInside = Math.max(0, ...flat.map((r) => r.clearance.throughSkin));
    const pressed = Math.max(0, ...flat.map((r) => r.clearance.inside));
    const skinDepth = Math.max(0, ...flat.map((r) => r.clearance.worstSkinDepth));
    const minClear = Math.min(...flat.map((r) => r.clearance.minClearance));
    const worstBy = flat.map((r) => r.clearance.worst).filter(Boolean).sort((a, b) => b.depthM - a.depthM)[0];
    // motion: how far each garment's hem travels in the body's own frame over
    // the samples. Phase independent, so it can be compared before and after
    // a change.
    let moved = 0;
    for (let i = 0; i < (rows[0]?.length ?? 0); i++) {
      const pts = rows.map((r) => r[i]?.hemLocal).filter(Boolean);
      for (let a = 0; a < pts.length; a++) {
        for (let b = a + 1; b < pts.length; b++) moved = Math.max(moved, dist(pts[a], pts[b]));
      }
    }
    const ok =
      flat.length === samples * (rows[0]?.length ?? 0) && worstInside === 0 && moved > 0.05 && errors.length === 0 && repeatOk;
    if (!ok) failed = true;
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${race}/${klass}: ${rows.length} samples x ${rows[0]?.length ?? 0} garments over ` +
        `${(((rows.length - 1) * frameStep * FRAME_MS) / 1000).toFixed(2)} s simulated (${first.frames} frames), ` +
        `through skin ${worstInside} (${(skinDepth * 1000).toFixed(1)} mm), pressed into margin ${pressed}, ` +
        `min clearance ${(minClear * 1000).toFixed(1)} mm` +
        `${worstBy ? ` (${worstBy.collider} r${worstBy.row} c${worstBy.col})` : ''}, ` +
        `hem swing ${(moved * 100).toFixed(0)} cm${repeatNote}` +
        `${errors.length ? `, errors: ${errors.slice(0, 2).join(' | ')}` : ''}`,
    );
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
