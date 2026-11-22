#!/usr/bin/env node
// Rendered check for GPU cloth: "cloth must move with walking and turning and
// must not cut through the body" (character cloth+armor campaign, 2026-11-04).
//
// Loads the Entity Forge cloth A/B on the running dev server, lets each figure
// walk its circle (continuous travel and turning), and samples every cloth
// garment several times. Each sample reads the live cloth points back from the
// GPU and measures them against that frame's posed body colliders
// (ClothGarment.measureClearance). Fails when any point is through the DRAWN
// SKIN by more than 1 mm (deeper than the collider's cloth margin — a point
// inside the margin only is cloth pressed flat on the body by a hand or an
// arm, which is what a pinch looks like), when the cloth does not move
// between samples, or when the page logs an error. The report also prints
// how many points sat inside the margin, so a pinch is visible, not hidden. Samples are 300 ms apart: at 700 ms the first
// version missed the walk-cycle pinches that happen a few frames per cycle.
//
//   node scripts/verification/clothClearance.mjs [--races human,hill_dwarf,...]
//        [--class paladin] [--samples 12] [--base http://localhost:3000]
//
// Needs the dev server (dev:3000) and system Chrome with a real GPU (ANGLE
// D3D11); set CHROME_PATH to point at another install. Exit code 0 = pass, 1 =
// fail.
import { chromium } from 'playwright';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const races = arg('races', 'human,hill_dwarf,half_orc,lightfoot_halfling').split(',');
const klass = arg('class', 'paladin');
const samples = Number(arg('samples', '12'));
const base = arg('base', 'http://localhost:3000');

let failed = false;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  for (const race of races) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    const url = `${base}/Aralia/misc/design.html?step=entityforge&cloth=1&race=${race}&class=${klass}&seed=2`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => !!window.__entityforge?.scene, null, { timeout: 120000 });
    await page.waitForTimeout(3000);
    const rows = [];
    for (let s = 0; s < samples; s++) {
      rows.push(await page.evaluate(() => {
        const out = [];
        window.__entityforge.scene.traverse((o) => {
          const g = o.userData && o.userData.clothGarment;
          if (g) out.push({ m: g.measureClearance(), p: Array.from(g.readPositions().subarray(0, 3)) });
        });
        return out;
      }));
      await page.waitForTimeout(300);
    }
    const flat = rows.flat();
    const worstInside = Math.max(0, ...flat.map((r) => r.m.throughSkin));
    const pressed = Math.max(0, ...flat.map((r) => r.m.inside));
    const skinDepth = Math.max(0, ...flat.map((r) => r.m.worstSkinDepth));
    const minClear = Math.min(...flat.map((r) => r.m.minClearance));
    const worstBy = flat.map((r) => r.m.worst).filter(Boolean).sort((a, b) => b.depthM - a.depthM)[0];
    const first = rows[0][0]?.p;
    const last = rows[rows.length - 1][0]?.p;
    const moved = first && last ? Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) : 0;
    const ok = flat.length === samples && worstInside === 0 && moved > 0.05 && errors.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${race}/${klass}: ${flat.length} samples, through skin ${worstInside} (${(skinDepth * 1000).toFixed(1)} mm), pressed into margin ${pressed}, min clearance ${(minClear * 1000).toFixed(1)} mm${worstBy ? ` (${worstBy.collider} r${worstBy.row} c${worstBy.col})` : ''}, moved ${(moved * 100).toFixed(0)} cm${errors.length ? `, errors: ${errors.slice(0, 2).join(' | ')}` : ''}`);
    await page.close();
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
