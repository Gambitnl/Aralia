#!/usr/bin/env node
/**
 * Local-only QA driver. Keep this process open and send one JSON command per
 * line over its stdin (for example, in a persistent terminal). Never start a
 * second runner to recover a timed-out observation; ask this owner for status.
 * There is no network control endpoint or browser debugging listener.
 *
 * node scripts/verification/ownedGameplayRunner.mjs http://127.0.0.1:4179/Aralia/
 * {"op":"status"}
 * {"op":"observe","role":"button","name":"Menu","timeoutMs":1000}
 * Native clicks require ownerId and revision from a fresh successful observation.
 * {"op":"close"} (stdin EOF/SIGINT also closes only this owner's browser).
 */
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';
import { ownGameplayObservation } from './ownedGameplayObservation.mjs';

const [target, visibility] = process.argv.slice(2);
const url = new URL(target);
if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  || url.username || url.password || (visibility && visibility !== '--headless')) {
  throw new Error('Expected an HTTP loopback QA URL and optional --headless');
}
const browser = await chromium.launch({ channel: 'chrome', headless: visibility === '--headless', chromiumSandbox: true });
const out = value => process.stdout.write(JSON.stringify(value) + '\n');
const commands = createInterface({ input: process.stdin, terminal: false });
const lease = ownGameplayObservation({
  ownerId: randomUUID(), initialStage: 'initial-page', lifetimeMs: 15 * 60 * 1000,
  closeOwned: async () => { commands.close(); await browser.close(); },
});
const clean = () => { void lease.close().catch(error => { console.error(error.message); process.exitCode = 1; }); };
process.once('SIGINT', clean);
process.once('SIGTERM', clean);
let approved;
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const req = route.request();
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()
      && new URL(req.url()).origin !== url.origin) return route.abort();
    return route.continue();
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  out({ status: 'ready', receipt: lease.receipt() });
  for await (const line of commands) {
    try {
      if (line.length > 2000) throw new Error('Command is too long');
      const cmd = JSON.parse(line);
      if (cmd.op === 'close') break;
      if (cmd.op === 'status') { out({ status: 'ok', receipt: lease.receipt() }); continue; }
      if (!['observe', 'click', 'checkpoint'].includes(cmd.op)) throw new Error('Unsupported command');
      if (!['button','link','heading','dialog','tab','checkbox','radio','menuitem'].includes(cmd.role)
        || typeof cmd.name !== 'string' || !cmd.name || cmd.name.length > 160) throw new Error('Supply an exact visible role and accessible name');
      const timeout = cmd.timeoutMs ?? 1500;
      if (!Number.isSafeInteger(timeout) || timeout < 25 || timeout > 5000) throw new Error('timeoutMs must be between 25 and 5000');
      const target = page.getByRole(cmd.role, { name: cmd.name, exact: true });
      if (cmd.op === 'observe' || cmd.op === 'checkpoint') {
        approved = undefined;
        const result = await lease.observe(async () => {
          await target.waitFor({ state: 'visible', timeout: timeout + 100 });
          return { visible: true, role: cmd.role, name: cmd.name };
        }, timeout);
        if (result.status === 'ok' && cmd.op === 'checkpoint') {
          if (typeof cmd.stage !== 'string' || !cmd.stage || cmd.stage.length > 160) throw new Error('Supply a bounded stage name');
          result.receipt = lease.checkpoint(cmd.stage);
        }
        if (result.status === 'ok') approved = { ...result.receipt, role: cmd.role, name: cmd.name };
        if (result.error) result.error = String(result.error.message ?? result.error).split('\n')[0];
        out(result); continue;
      }
      const state = lease.receipt();
      if (state.closed || !approved || approved.ownerId !== cmd.ownerId || approved.revision !== cmd.revision
        || approved.revision !== state.revision || approved.role !== cmd.role || approved.name !== cmd.name) {
        throw new Error('Obtain a fresh successful observation of this exact control before clicking');
      }
      approved = undefined; // single-use even if delivery is uncertain
      lease.checkpoint('inspect-after-input');
      await target.click({ timeout });
      out({ status: 'input-sent', receipt: lease.receipt() });
    } catch (error) {
      out({ status: 'error', error: String(error.message ?? error).split('\n')[0], receipt: lease.receipt() });
    }
  }
} finally {
  await lease.close();
}
