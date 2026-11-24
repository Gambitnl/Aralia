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
// With `--hide tunic,belt` it first strips those worn pieces through
// `setWildkinPieceVisibility` and requires the cape to be REBUILT: the worn
// signature changes and the build count rises. A stale collider set is exactly
// what makes the cape float off a stripped body or cut into a new tunic.
//
//   node scripts/verification/wildkinClothClearance.mjs [--samples 12]
//        [--motion walk] [--wildkin male_3817] [--hide tunic,belt]
//        [--base http://localhost:3000]
//
// Needs the dev server and system Chrome with a real GPU (ANGLE D3D11); set
// CHROME_PATH to point at another install. Exit code 0 = pass, 1 = fail.
import { chromium } from 'playwright';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const samples = Number(arg('samples', '12'));
const motion = arg('motion', 'walk');
const wildkin = arg('wildkin', 'male_3817');
const hide = arg('hide', '').split(',').map((s) => s.trim()).filter(Boolean);
const base = arg('base', 'http://localhost:3000');
/** Drawn-skin vertices allowed to stand outside every collider. */
const coverageMax = Number(arg('coverage-max', '0'));

let failed = false;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 200));
  });
  const url =
    `${base}/Aralia/misc/design.html?step=entityforge&mode=engine6&style=unified` +
    `&wildkin=${wildkin}&cloth=1&motion=${motion}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(
    () => (window.__engine6Studio?.getWildkinClothReadout?.() ?? []).length > 0,
    null,
    { timeout: 120000 },
  );
  // the GLB is a 24 MB fetch plus the collider fit; let the first cloth frames
  // settle before sampling
  await page.waitForTimeout(4000);

  // --- outfit toggle: the cut must be rebuilt, not reused -------------------
  let toggleNote = '';
  let toggleOk = true;
  if (hide.length > 0) {
    const before = await page.evaluate(() => window.__engine6Studio.getWildkinClothReadout()[0]);
    await page.evaluate((ids) => {
      for (const id of ids) window.__engine6Studio.setWildkinPieceVisibility(id, false);
    }, hide);
    await page.waitForTimeout(1800);
    const after = await page.evaluate(() => window.__engine6Studio.getWildkinClothReadout()[0]);
    toggleOk = Boolean(after) && after.builds > before.builds && after.worn !== before.worn;
    toggleNote = ` | hid ${hide.join('+')}: builds ${before.builds}->${after?.builds}, ` +
      `worn ${toggleOk ? 'changed' : 'UNCHANGED'}`;
    if (!toggleOk) failed = true;
  }

  const rows = [];
  for (let s = 0; s < samples; s++) {
    rows.push(
      await page.evaluate(() =>
        (window.__engine6Studio?.getWildkinClothReadout?.() ?? []).filter((r) => r && r.active),
      ),
    );
    await page.waitForTimeout(300);
  }

  // SHELL COVERAGE (2026-11-24): the one measure that can see a hole in the
  // colliders. Every clearance number below is measured against the body
  // COLLIDERS, so a hole in the collider set is invisible to them — the sheet
  // hangs "clear" of a shell that sits a hand-width inside the torso, and the
  // mesh it cuts through is the one the player sees. That was the owner's
  // report: the cloak still clips the torso and back. The fitter assigns skin to
  // colliders by biped BONE NAME, so a rig with joints the vocabulary does not
  // name loses that skin silently; `getWildkinClothCapeInfo().coverage` counts
  // drawn skin standing more than 5 mm outside every collider, splits finger
  // joints out (they own no collider by design), and names the worst joint.
  // The hook lives in the gitignored studio file (GG-687), so a clone prints
  // "NOT REPORTED" instead of going permanently red for a file history does not
  // carry.
  const coverage = await page.evaluate(
    () => window.__engine6Studio?.getWildkinClothCapeInfo?.()?.coverage ?? null,
  );
  const shellHoles = coverage ? coverage.uncovered - coverage.digits : Infinity;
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
  const flat = rows.flat();
  const dist = (a, b) =>
    a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0;
  // motion is measured at the hem: `first` is a clasp pin, which must be
  // still. Both are checked — a pin that drifts is a broken connection.
  const moved = dist(rows[0]?.[0]?.hem, rows[rows.length - 1]?.[0]?.hem);
  // A pin is SET to its bone target every substep, so the point travelling
  // across samples is its bone's own motion, not the cloth letting go.
  // `pinDrift` (the point against its own target) is the drift measure: 0 mm
  // with the clasp riding the shoulder, which is the connection we mean.
  const pinDrift = Math.max(0, ...flat.map((r) => r.pinDrift ?? 0));
  const claspTravel = dist(rows[0]?.[0]?.first, rows[rows.length - 1]?.[0]?.first);
  const cleared = flat.map((r) => r.clearance).filter(Boolean);
  const through = Math.max(0, ...cleared.map((c) => c.throughSkin));
  const pressed = Math.max(0, ...cleared.map((c) => c.inside));
  const depth = Math.max(0, ...cleared.map((c) => c.worstSkinDepth));
  const minClear = Math.min(Infinity, ...cleared.map((c) => c.minClearance));
  // `flat` is the per-sample entries already flattened, so the last entry is
  // the last readout (not a row of them).
  const clasps = flat[flat.length - 1]?.clasps ?? [];
  const claspSpan = clasps.length === 2 ? dist(clasps[0], clasps[1]) : 0;
  const registered = flat.length > 0;
  const ok =
    registered &&
    flat.length === samples &&
    coverageOk &&
    cleared.length === samples &&
    through === 0 &&
    clasps.length === 2 &&
    claspSpan > 0.05 &&
    moved > 0.02 &&
    pinDrift < 0.005 &&
    toggleOk &&
    errors.length === 0;
  if (!ok) failed = true;
  const label = registered ? flat[0].name : 'NO GARMENT';
  console.log(
    `${ok ? 'PASS' : 'FAIL'} wildkin ${wildkin}/${motion}: ${flat.length}/${samples} samples, ` +
      `${label} (${flat[0]?.points ?? 0} points, ${clasps.length} clasps ` +
      `${(claspSpan * 100).toFixed(0)} cm apart), ` +
      `through skin ${through} (${(depth * 1000).toFixed(1)} mm), ` +
      `${coverageNote}, ` +
      `pressed into margin ${pressed}, min clearance ${(minClear * 1000).toFixed(1)} mm, ` +
      `hem moved ${(moved * 100).toFixed(0)} cm, pin drift ${(pinDrift * 1000).toFixed(1)} mm ` +
      `(clasp travels ${(claspTravel * 100).toFixed(1)} cm)` +
      `${toggleNote}${errors.length ? `, errors: ${errors.slice(0, 2).join(' | ')}` : ''}`,
  );
  await page.close();
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
