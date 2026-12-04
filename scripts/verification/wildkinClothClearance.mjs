#!/usr/bin/env node
// Rendered check for the Wildkin M5 cape: "the cape hangs on the GLB's own
// skin, moves with the walk, does not cut through the body, and its colliders
// follow the outfit".
//
// Opens the Entity Forge Engine #6 studio with the fitted Wildkin GLB and the
// cape on, then samples the cape through the studio's own debug handle
// (`window.__engine6Studio.getWildkinClothReadout`) — no second window hook.
// Each sample is a live GPU readback measured against that frame's posed body
// colliders (ClothGarment.measureClearance).
//
// FIXED CLOCK (2026-11-23). Every sample used to be 300 ms of wall clock, so
// the walk phase the cape was measured on changed run to run, and so did the
// solver's substep count — which is why the hem's before/after numbers on
// GG-684 could not be compared. The page now renders only when this script
// steps it (fixedClock.mjs), one 1000/60 s frame at a time, so the samples are
// the same pose, the same substeps, the same numbers on every run. `--runs 2`
// repeats the whole page and requires the REPORTED numbers to match within
// 2 mm on the hem (2026-12-04, GG-686).
//
// WHY 2 mm AND NOT 1e-6 m (GG-686, closed 2026-12-04). Inside one process the
// repeats used to match to 1.3e-15 m while two PROCESSES could report hem spans
// 10 cm apart (33.9 vs 44.4 cm), because the page's load history reached the
// cloth through the scrape pose: `applyAtTime` completes a motion cross-fade
// over accumulated `dt`, and the cape is cut from its rest drape on the chest
// matrix of whatever pose the anchor wrote. `setTime` now lands exactly
// (`snapToTime`), the pose before the rebuild is a function of `timeSec` alone,
// and the numbers are a function of the code: measured 2026-12-04 on
// male_3817/walk, six separate processes reported hem y 37.5 cm / z 48.8 cm
// (identical series), and a probe that rendered 0 / 30 / 120 extra frames
// before the anchor reproduced the series byte for byte (300 extra frames moved
// it 1 mm). The 2 mm band is what is left of that probe's worst case, not a
// load-order allowance; a real cloth change still moves these numbers by
// centimetres (GG-688's levers).
//
// With `--hide tunic,belt` it first strips those worn pieces through
// `setWildkinPieceVisibility` and requires the cape to be REBUILT: the worn
// signature changes and the build count rises. A stale collider set is exactly
// what makes the cape float off a stripped body or cut into a new tunic.
//
//   node scripts/verification/wildkinClothClearance.mjs [--samples 60]
//        [--span-ms 6000] [--motion walk] [--wildkin male_3817]
//        [--hide tunic,belt] [--runs 1] [--wind 6] [--wind-yaw 180]
//        [--wind-turn 0] [--wind-lift -10] [--base http://localhost:3000]
//        [--hem-lift-min 0.05] [--hem-lift-max 2.4] [--hem-speed-max 3.0]
//        [--coverage-max 0]
//
// SHELL COVERAGE (2026-11-24). Every clearance number above is measured
// against the body COLLIDERS, so the check cannot see a hole in the collider
// set: the sheet hangs "0 through skin" while the mesh it cuts through sits a
// hand-width outside the shell. That was the owner's report — the cloak still
// clips the torso and back. `getWildkinClothCapeInfo().coverage` counts drawn
// skin vertices (body plus worn pieces) that stand more than 5 mm outside every
// collider and names the joint that dominates them, and this asserts that
// number is at or below `--coverage-max`. A gap in the shell is a FAIL, whatever
// the clearance says. The hook lives in the gitignored studio file (GG-687), so a
// clone prints "NOT REPORTED" rather than failing; here it is asserted.
//
// HEM PUMP (2026-11-24). The samples are a TIME SERIES, not just a spread: the
// hem's y is printed at the check's own cadence and turned into the numbers a
// look review used to need a GIF for — lift events per second, amplitude per
// lift, and the fastest vertical step between samples. GG-688 measured how FAR
// the hem travelled; those numbers say how OFTEN and how hard, which is what
// makes the walk read as a ripple (GG-689). The assertion caps the cadence (one
// lift per foot pass, not a chatter) and the step (body contact CARRIES the
// sheet; it must not be launched). Both bands sit above today's walk (1 Hz /
// 1.8 m/s measured), so this guards against regression and does not claim the
// open look is fixed.
//
// WIND (2026-11-23). `--wind <m/s>` turns the studio's wind on before the walk
// starts, at a FIXED bearing (`--wind-turn 0`) so the measurement is
// reproducible, and the check then requires the hem to sit downwind of its
// clasps by at least 3 cm: proof the air actually reaches the sheet and that
// `--wind-yaw` steers it, which is what the showcase toggle promises. Still air
// is the default and must stay untouched.
//
// Needs the dev server and system Chrome with a real GPU (ANGLE D3D11); set
// CHROME_PATH to point at another install. Exit code 0 = pass, 1 = fail.
import { chromium } from 'playwright';
import { FRAME_MS, installFixedClock, waitForReady } from './fixedClock.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const samples = Number(arg('samples', '60'));
/** Simulated milliseconds the samples cover — several walk cycles. */
const spanMs = Number(arg('span-ms', '6000'));
const settleMs = Number(arg('settle-ms', '3000'));
const runs = Math.max(1, Number(arg('runs', '1')));
const motion = arg('motion', 'walk');
const wildkin = arg('wildkin', 'male_3817');
const hide = arg('hide', '').split(',').map((s) => s.trim()).filter(Boolean);
/** Air speed in m/s; 0 keeps the air still (the default). */
const windSpeed = Number(arg('wind', '0'));
/** Bearing the air blows TOWARD, degrees around the figure (0 = +Z). */
const windYaw = Number(arg('wind-yaw', '180'));
/** 0 for a fixed bearing: a sweeping wind cannot be compared sample to sample. */
const windTurn = Number(arg('wind-turn', '0'));
const windLift = Number(arg('wind-lift', '-10'));
/** Rise a hem lift has to clear to count as a foot pass rather than solver noise, m. */
const hemLiftMin = Number(arg('hem-lift-min', '0.05'));
/** Most hem lift events per simulated second a walk may show. */
const hemLiftMax = Number(arg('hem-lift-max', '2.4'));
/** Fastest hem step between samples, m/s: above this the hem was thrown, not carried. */
const hemSpeedMax = Number(arg('hem-speed-max', '3.0'));
/** Drawn-skin vertices allowed to stand outside every collider. */
const coverageMax = Number(arg('coverage-max', '0'));
const base = arg('base', 'http://localhost:3000');
const frameStep = Math.max(1, Math.round(spanMs / Math.max(1, samples - 1) / FRAME_MS));
const settleFrames = Math.round(settleMs / FRAME_MS);

let failed = false;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'],
});

/** One page, one deterministic sample sequence. Nothing here reads the clock. */
async function sampleOnce() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  await installFixedClock(page);
  const url =
    `${base}/Aralia/misc/design.html?step=entityforge&mode=engine6&style=unified` +
    `&wildkin=${wildkin}&cloth=1&motion=${motion}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  // The studio needs its loop to build the cape, so it is stepped while it
  // loads; the walk phase that leaves behind is erased by the anchor below.
  await waitForReady(page, () => (window.__engine6Studio?.getWildkinClothReadout?.() ?? []).length > 0, {
    framesPerPoll: 6,
  });
  // START LINE. The page has rendered no frames yet (waitForReady does not
  // step), and the GLB load took real time; the studio's motion clock is
  // anchored at 0 so the samples cover the SAME walk phase on every run.
  // `setTimeSec` pauses as it scrubs, so the studio is resumed explicitly.
  // The cape is ALSO restarted from its rest cut on that pose: the sheet
  // carries whatever state the page reached while loading, so two runs could
  // still differ by 0.24 m even with the phase anchored (measured 2026-11-23).
  const anchor = await page.evaluate(() => {
    const s = window.__engine6Studio;
    if (!s?.setTimeSec) return { ok: false };
    // pause SYNCHRONOUSLY first, so the loop cannot tick past the anchor
    s.setPaused?.(true);
    s.setTimeSec(0);
    return { ok: true, hook: typeof s.resetWildkinCloth === 'function' };
  });
  if (!anchor.ok) throw new Error('wildkinClothClearance: the studio exposes no setTimeSec to anchor the walk');
  // POSE FIRST, THEN CUT THE SHEET (2026-11-24, GG-686's repeat clause). The
  // studio applies a pose on the NEXT render, so a reset issued in the same tick
  // as `setTimeSec(0)` cut the sheet on the pose the page happened to be holding
  // from its load — and the whole settle then ran from a start the load history
  // chose. Measured on identical code: the first page of a process reported a
  // 27.4 cm hem span and the second 10.2 cm, deterministically, which is a FAIL
  // on `--runs 2` even though both runs were clear of the body. Two paused frames
  // let the anchored pose reach the renderer; the cut then lands on a pose that
  // cannot move, and two more frames give the rebuilt sheet its rest drape.
  await page.evaluate(() => window.__fixedClock.step(2));
  const rebuilt = await page.evaluate(() => window.__engine6Studio.resetWildkinCloth?.() ?? 0);
  if (anchor.hook) await page.evaluate(() => window.__fixedClock.step(2));
  await page.evaluate(() => window.__engine6Studio.setPaused?.(false));
  if (!rebuilt && anchor.hook) {
    throw new Error('wildkinClothClearance: resetWildkinCloth rebuilt no cape at the start line');
  }
  if (windSpeed > 0) {
    const set = await page.evaluate(
      (w) => window.__engine6Studio.setWildkinWind?.(w) ?? null,
      { speed: windSpeed, yawDeg: windYaw, pitchDeg: windLift, turnDegPerSec: windTurn },
    );
    if (!set) throw new Error('wildkinClothClearance: the studio exposes no setWildkinWind');
    // the air is a uniform, so a frame must pass before the sheet feels it;
    // the settle frames below do that, one 1/60 s step at a time
  }
  // The rebuild hook lives in the gitignored Design Preview studio
  // (GG-687), so a clone runs with the phase anchor alone. Say which one ran.
  const startLine = (anchor.hook ? 'phase+rebuild' : 'phase only (no studio reset hook)') +
    (windSpeed > 0 ? `, wind ${windSpeed} m/s toward ${windYaw}°` : '');

  // --- outfit toggle: the cut must be rebuilt, not reused -------------------
  let toggle = null;
  if (hide.length > 0) {
    const before = await page.evaluate(() => window.__engine6Studio.getWildkinClothReadout()[0]);
    await page.evaluate((ids) => {
      for (const id of ids) window.__engine6Studio.setWildkinPieceVisibility(id, false);
    }, hide);
    await waitForReady(
      page,
      (n) => (window.__engine6Studio?.getWildkinClothReadout?.()?.[0]?.builds ?? 0) > n,
      { framesPerPoll: 6, timeoutMs: 60000, arg: before?.builds ?? 0 },
    );
    toggle = { before };
  }

  const result = await page.evaluate(
    ({ settle, count, step, hideIds }) => {
      const clock = window.__fixedClock;
      clock.step(settle);
      const rows = [];
      for (let s = 0; s < count; s++) {
        rows.push((window.__engine6Studio?.getWildkinClothReadout?.() ?? []).filter((r) => r && r.active));
        if (s + 1 < count) clock.step(step);
      }
      return {
        rows,
        frames: clock.frames(),
        clockErrors: clock.errors(),
        hidden: hideIds,
        info: window.__engine6Studio?.getWildkinClothCapeInfo?.() ?? null,
      };
    },
    { settle: settleFrames, count: samples, step: frameStep, hideIds: hide },
  );
  if (toggle) {
    const after = result.rows.at(-1)?.[0];
    toggle.after = after ?? null;
    toggle.ok = Boolean(after) && after.builds > toggle.before.builds && after.worn !== toggle.before.worn;
  }
  const clockErrors = result.clockErrors ?? [];
  if (clockErrors.length) errors.push(...clockErrors);
  await page.close();
  return { rows: result.rows, frames: result.frames, errors, toggle, info: result.info, startLine };
}

const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0);
/** Max−min of one coordinate over the samples: phase independent. */
const span = (points, k) => {
  const v = points.map((p) => p[k]).filter((n) => Number.isFinite(n));
  return v.length ? Math.max(...v) - Math.min(...v) : 0;
};

/**
 * The hem's vertical motion as a time series: one y per sample, `step` frames
 * apart. `span` above answers "how far did it go"; this answers "how often, and
 * how fast" — the difference between a sheet carried by the leg and one flicked
 * by it (2026-11-24).
 */
function hemMotion(rows, step) {
  const dt = (step * FRAME_MS) / 1000;
  const series = rows.map((r) => r[0]?.hem?.[1]).filter((y) => Number.isFinite(y));
  const yMin = series.length ? Math.min(...series) : 0;
  const yMax = series.length ? Math.max(...series) : 0;
  // One sample-to-sample step, both directions. A carried hem moves a few cm per
  // 100 ms; a launched one moves tens, and that is the whole distinction.
  let peakSpeed = 0;
  let peakSpeedAt = 0;
  for (let i = 1; i < series.length; i++) {
    const v = Math.abs(series[i] - series[i - 1]) / dt;
    if (v > peakSpeed) {
      peakSpeed = v;
      peakSpeedAt = i;
    }
  }
  // Lift events: local maxima whose rise above the lowest point since the
  // previous event clears hemLiftMin. Without the prominence a 5 mm solver
  // wiggle counts as a pump; with it, one foot pass is one event.
  const lifts = [];
  let floor = series.length ? series[0] : 0;
  for (let i = 1; i < series.length - 1; i++) {
    if (series[i] < floor) floor = series[i];
    if (!(series[i] >= series[i - 1] && series[i] > series[i + 1])) continue;
    const amplitude = series[i] - floor;
    if (amplitude >= hemLiftMin) {
      lifts.push({ at: i, y: series[i], amplitude });
      floor = series[i];
    }
  }
  const amplitudes = lifts.map((l) => l.amplitude);
  const seconds = series.length > 1 ? (series.length - 1) * dt : 0;
  return {
    series,
    seconds,
    yMin,
    yMax,
    travel: yMax - yMin,
    lifts,
    liftHz: seconds > 0 ? lifts.length / seconds : 0,
    ampMin: amplitudes.length ? Math.min(...amplitudes) : 0,
    ampMax: amplitudes.length ? Math.max(...amplitudes) : 0,
    peakSpeed,
    peakSpeedAt,
  };
}

/**
 * Worst difference between two sample sequences, in the CAPE'S OWN frame: every
 * point is taken relative to that sample's clasp, so a page that happens to
 * place the figure a metre from where the other did (the studio re-centres on
 * load) is not a difference in the cape. Same-placement drift still shows up.
 */
const rel = (point, origin) => (point && origin ? [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]] : null);

/** Every number the check reports, from one sample sequence. */
function summarise(rows) {
  const flat = rows.flat();
  const clearance = flat.map((r) => r.clearance).filter(Boolean);
  const hemPoints = rows.map((r) => r[0]?.hem).filter(Boolean);
  const clasps = flat.at(-1)?.clasps ?? [];
  return {
    samples: flat.length,
    through: Math.max(0, ...clearance.map((c) => c.throughSkin)),
    pressed: Math.max(0, ...clearance.map((c) => c.inside)),
    depth: Math.max(0, ...clearance.map((c) => c.worstSkinDepth)),
    minClear: Math.min(Infinity, ...clearance.map((c) => c.minClearance)),
    moved: Math.max(0, ...hemPoints.map((h) => dist(hemPoints[0], h))),
    hemY: span(hemPoints, 1),
    hemZ: span(hemPoints, 2),
    pinDrift: Math.max(0, ...flat.map((r) => r.pinDrift ?? 0)),
    claspTravel: dist(rows[0]?.[0]?.first, rows.at(-1)?.[0]?.first),
    clasps,
    claspSpan: clasps.length === 2 ? dist(clasps[0], clasps[1]) : 0,
    // WHICH part of the model holds the sheet off at its closest point. Every
    // section is solid again (2026-11-23), so on a walk this names the leg: the
    // log then shows the cape is measured against the body it collides with,
    // instead of the 0-through-skin it used to report by skipping the legs.
    nearest: clearance.reduce((a, c) => (c.minClearance < (a?.minClearance ?? Infinity) ? c : a), null)?.worst ?? null,
    /** Every collider the deepest point was inside, so a trap that no single
     * section owns is visible instead of being blamed on its nearest face. */
    trapped: clearance.reduce((a, c) => (c.minClearance < (a?.minClearance ?? Infinity) ? c : a), null)?.worst?.inside ?? [],
  };
}

function deviation(a, b) {
  let worst = 0;
  const n = Math.min(a.length, b.length);
  for (let s = 0; s < n; s++) {
    const ea = a[s]?.[0];
    const eb = b[s]?.[0];
    if (!ea || !eb) continue;
    worst = Math.max(
      worst,
      dist(rel(ea.hem, ea.first), rel(eb.hem, eb.first)),
      Math.abs((ea.pinDrift ?? 0) - (eb.pinDrift ?? 0)),
    );
    for (let i = 0; i < Math.min(ea.clasps?.length ?? 0, eb.clasps?.length ?? 0); i++) {
      worst = Math.max(worst, dist(rel(ea.clasps[i], ea.first), rel(eb.clasps[i], eb.first)));
    }
    const ca = ea.clearance;
    const cb = eb.clearance;
    if (ca && cb) {
      worst = Math.max(
        worst,
        Math.abs(ca.throughSkin - cb.throughSkin),
        Math.abs(ca.worstSkinDepth - cb.worstSkinDepth),
        Math.abs(ca.minClearance - cb.minClearance),
        Math.abs(ca.hemY - cb.hemY),
      );
    }
  }
  return worst;
}

try {
  const first = await sampleOnce();
  let repeatNote = '';
  let repeatOk = true;
  if (runs > 1) {
    const second = await sampleOnce();
    const d = deviation(first.rows, second.rows);
    // The start line pins the FRAME sequence, not the whole load state of a
    // gitignored studio page (GG-686), so a repeat is judged on the verdict and
    // on the reported numbers' tolerances rather than on point-for-point
    // equality. The raw shape deviation is always printed.
    const a = summarise(first.rows);
    const b = summarise(second.rows);
    // The numbers a before/after comparison reads. They are a function of the
    // code now (see the header), so the band is millimetres, not centimetres:
    // 2 mm on each hem span, 1 mm on the clasp span, 0.1 mm on pin drift.
    repeatOk =
      a.samples === b.samples &&
      a.through === b.through &&
      Math.abs(a.pinDrift - b.pinDrift) < 1e-4 &&
      Math.abs(a.claspSpan - b.claspSpan) < 1e-3 &&
      Math.abs(a.hemY - b.hemY) < 0.002 &&
      Math.abs(a.hemZ - b.hemZ) < 0.002 &&
      second.errors.length === 0;
    repeatNote =
      ` | repeat ${runs}: ${repeatOk ? 'same verdict' : 'DIFFERENT'} ` +
      `(shape deviation ${d.toExponential(1)} m, hem y ${(a.hemY * 100).toFixed(2)}->${(b.hemY * 100).toFixed(2)} cm ` +
      `(${((a.hemY - b.hemY) * 1000).toFixed(1)} mm), z ${(a.hemZ * 100).toFixed(2)}->${(b.hemZ * 100).toFixed(2)} cm ` +
      `(${((a.hemZ - b.hemZ) * 1000).toFixed(1)} mm), through ${a.through}->${b.through}, ` +
      `lifts ${hemMotion(first.rows, frameStep).lifts.length}->${hemMotion(second.rows, frameStep).lifts.length})`;
    if (!repeatOk) failed = true;
  }

  const { rows, errors, toggle, info } = first;
  const flat = rows.flat();
  // SHELL COVERAGE: the one measure that can see a hole in the colliders. A
  // cape cannot be proved clear of a body it is not collided against.
  const coverage = info?.coverage ?? null;
  // Fingers own no collider on purpose (bodyColliders header: small, and every
  // collider costs a test per cloth point), so they are counted apart and the
  // assertion is exact about every OTHER joint. Anything else outside the
  // shell means the cape is clear of a body it is not collided against.
  const shellHoles = coverage ? coverage.uncovered - coverage.digits : Infinity;
  // The hook lives in the gitignored Design Preview studio (GG-687), like the
  // start line: a clone reports nothing, and the check says so instead of going
  // permanently red for a file history does not carry.
  const coverageOk = !coverage || shellHoles <= coverageMax;
  if (!coverageOk) failed = true;
  const holes = coverage
    ? Object.entries(coverage.byJoint)
        .filter(([joint]) => !/^finger\d-\d\.[LR]$/.test(joint))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([joint, n]) => `${joint} ${n}`)
        .join(', ')
    : '';
  const coverageNote = coverage
    ? `shell ${shellHoles}/${coverage.vertices} body verts stand >${(coverage.toleranceM * 1000).toFixed(0)} mm outside the ` +
      `colliders (worst ${(coverage.worstShellM * 1000).toFixed(0)} mm at ${coverage.worstShellJoint}; ` +
      `${coverage.digits} more are fingers, which own no collider by design` +
      `${holes ? `; holes by joint: ${holes}` : ''})${coverageOk ? '' : ` — FAILS the ${coverageMax} band`}`
    : 'shell coverage NOT REPORTED (the studio hook getWildkinClothCapeInfo is gitignored, GG-687)';
  // motion is measured at the hem: `first` is a clasp pin, which must be
  // still. Both are checked — a pin that drifts is a broken connection.
  // GG-684's measures are the hem's own travel in y and z over the walk, both
  // phase independent, so two runs (and two code versions) compare directly.
  // A pin is SET to its bone target every substep, so the point travelling
  // across samples is its bone's own motion, not the cloth letting go;
  // `pinDrift` (the point against its own target) is the drift measure.
  const { through, pressed, depth, minClear, moved, hemY, hemZ, pinDrift, claspTravel, clasps, claspSpan, nearest, trapped } =
    summarise(rows);
  // GG-689: the hem's pump as a number. The span above already says it travels;
  // this says the travel arrives once per foot pass and is carried, not thrown.
  const hem = hemMotion(rows, frameStep);
  const hemOk =
    hem.seconds > 0 &&
    hem.liftHz <= hemLiftMax &&
    hem.peakSpeed <= hemSpeedMax &&
    (windSpeed > 0 || hem.lifts.length >= 1);
  if (!hemOk) failed = true;
  const hemNote =
    `hem pump ${hem.lifts.length} lifts in ${hem.seconds.toFixed(1)} s (${hem.liftHz.toFixed(2)}/s, ` +
    `amp ${(hem.ampMin * 100).toFixed(0)}-${(hem.ampMax * 100).toFixed(0)} cm, ` +
    `fastest step ${hem.peakSpeed.toFixed(2)} m/s at sample ${hem.peakSpeedAt}` +
    `${hemOk ? '' : ` — FAILS the ${hemLiftMax}/s, ${hemSpeedMax} m/s band`})`;
  // WIND PROOF: the hem's mean offset from its clasp row ALONG the bearing the
  // air blows toward. In still air that is just the drape; with the air on the
  // hem must sit downwind of the clasps, which is what the toggle promises and
  // what makes `--wind-yaw` a direction and not a decoration.
  const airYaw = (windYaw * Math.PI) / 180;
  const airPitch = (windLift * Math.PI) / 180;
  const air = [
    Math.sin(airYaw) * Math.cos(airPitch),
    Math.sin(airPitch),
    Math.cos(airYaw) * Math.cos(airPitch),
  ];
  const downwind = rows
    .map((r) => {
      const e = r[0];
      if (!e?.hem || !e.first) return null;
      return (
        (e.hem[0] - e.first[0]) * air[0] +
        (e.hem[1] - e.first[1]) * air[1] +
        (e.hem[2] - e.first[2]) * air[2]
      );
    })
    .filter((v) => v !== null);
  const meanDownwind = downwind.length ? downwind.reduce((a, b) => a + b, 0) / downwind.length : 0;
  const windOk = windSpeed > 0 ? meanDownwind > 0.03 : true;
  if (!windOk) failed = true;
  const registered = flat.length > 0;
  const toggleOk = toggle ? toggle.ok : true;
  if (toggle && !toggleOk) failed = true;
  const ok =
    registered &&
    flat.length === samples &&
    coverageOk &&
    through === 0 &&
    clasps.length === 2 &&
    claspSpan > 0.05 &&
    // "the sheet is alive" is a still-air statement: a blown cape is held
    // downwind by the air, so its hem barely travels over the window and the
    // wind proof above is what says the cloth is moving at all.
    (windSpeed > 0 || moved > 0.02) &&
    pinDrift < 0.005 &&
    toggleOk &&
    windOk &&
    hemOk &&
    repeatOk &&
    errors.length === 0;
  if (!ok) failed = true;
  const label = registered ? flat[0].name : 'NO GARMENT';
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wildkin ${wildkin}/${motion}: ${flat.length}/${samples} samples over ` +
      `${(((rows.length - 1) * frameStep * FRAME_MS) / 1000).toFixed(2)} s simulated (${first.frames} frames), ` +
      `${label} (${flat[0]?.points ?? 0} points, ${clasps.length} clasps ` +
      `${(claspSpan * 100).toFixed(0)} cm apart), ` +
      `through skin ${through} (${(depth * 1000).toFixed(1)} mm), ` +
      `${coverageNote}, ` +
      `pressed into margin ${pressed}, min clearance ${(minClear * 1000).toFixed(1)} mm ` +
      `at ${nearest ? `${nearest.collider} r${nearest.row} c${nearest.col}` : 'no collider'}` +
      (nearest?.point ? ` (point ${nearest.point.map((v) => v.toFixed(3)).join(', ')}; inside ${trapped.join('+') || 'nothing'})` : '') +
      ', ' +
      `hem span y ${(hemY * 100).toFixed(1)} cm / z ${(hemZ * 100).toFixed(1)} cm ` +
      `(moved ${(moved * 100).toFixed(0)} cm), ${hemNote}, ` +
      `pin drift ${(pinDrift * 1000).toFixed(1)} mm ` +
      `(clasp travels ${(claspTravel * 100).toFixed(1)} cm)` +
      (toggle
        ? ` | hid ${hide.join('+')}: builds ${toggle.before.builds}->${toggle.after?.builds}, ` +
          `worn ${toggleOk ? 'changed' : 'UNCHANGED'}`
        : '') +
      (windSpeed > 0
        ? ` | wind ${windSpeed} m/s toward ${windYaw}°: hem sits ${(meanDownwind * 100).toFixed(1)} cm downwind of the clasps`
        : '') +
      ` | start line: ${first.startLine}${repeatNote}` +
      `${errors.length ? `, errors: ${errors.slice(0, 2).join(' | ')}` : ''}`,
  );
  // The series itself, so the pump can be read without a GIF: hem y above the
  // lowest sample, one number per sample, at the check's own cadence.
  if (hem.series.length > 0) {
    console.log(
      `hem y cm every ${(frameStep * FRAME_MS).toFixed(0)} ms (${label}, min ${(hem.yMin * 100).toFixed(1)}): ` +
        hem.series.map((y) => String(Math.round((y - hem.yMin) * 100)).padStart(2, '0')).join(' '),
    );
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
