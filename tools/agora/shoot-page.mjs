// tools/agora/shoot-page.mjs
// Dependable page capture via headless Playwright — the fallback when the
// preview MCP's screenshot flakes (see WORKFLOW_GAPS.md WF-G9). Same rig the
// 3D capture scripts use; works on any URL.
//
//   node tools/agora/shoot-page.mjs <url> <out.png> [--full] [--eval "<js>"] [--wait ms]
//
//   --eval runs a JS snippet after load (e.g. click a toggle) before capture.
//   --width/--height set the viewport (default 1600x1000); use them for narrow-pane checks.
//   --full captures the full page height instead of the viewport.
import { chromium } from 'playwright';

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error('Usage: node tools/agora/shoot-page.mjs <url> <out.png> [--full] [--eval "<js>"] [--wait ms]');
  process.exit(1);
}
const full = process.argv.includes('--full');
const evalIdx = process.argv.indexOf('--eval');
const snippet = evalIdx >= 0 ? process.argv[evalIdx + 1] : null;
const waitIdx = process.argv.indexOf('--wait');
const waitMs = waitIdx >= 0 ? Number(process.argv[waitIdx + 1]) : 800;
const widthIdx = process.argv.indexOf('--width');
const heightIdx = process.argv.indexOf('--height');
const viewportWidth = widthIdx >= 0 ? Number(process.argv[widthIdx + 1]) : 1600;
const viewportHeight = heightIdx >= 0 ? Number(process.argv[heightIdx + 1]) : 1000;

// WF-G45: guaranteed teardown. A throw (goto/eval/screenshot) or a graceful
// SIGINT/SIGTERM must still close the browser, or it orphans and wedges the box
// (later page.goto hangs ~180s until cleared). A hard SIGKILL bypasses this — that
// residual case is swept by `node tools/agora/reap-capture-orphans.mjs`.
let browser;
async function teardown() { try { await browser?.close(); } catch { /* already gone */ } }
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, async () => { await teardown(); process.exit(130); });
}

try {
  browser = await chromium.launch({
    // Use installed Chrome updates and retain its process sandbox.
    channel: 'chrome',
    chromiumSandbox: true,
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: viewportWidth, height: viewportHeight } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(waitMs);
  if (snippet) {
    await page.evaluate(snippet);
    await page.waitForTimeout(400);
  }
  await page.screenshot({ path: out, fullPage: full });
  console.log(`shot ${out}`);
} finally {
  await teardown();
}
