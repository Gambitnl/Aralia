#!/usr/bin/env node
/**
 * planmap-reconcile.mjs — close the status-rot loop: reflect DONE Agora tasks
 * back onto plan-map statuses. (The old feature-tree roadmap died of manual,
 * never-updated statuses; this is the antidote.)
 *
 *   node tools/agora/planmap-reconcile.mjs           # dry run — prints the diff
 *   node tools/agora/planmap-reconcile.mjs --apply   # write the flips
 *
 * Matching convention: an Agora task counts toward a plan-map feature when its
 * refs contain "planmap:<topicId>/<feature-slug>" (planmap-to-wave.mjs emits
 * these automatically). Rules:
 *   - task done  → feature status "done"
 *   - any task claimed/in-flight on a feature → feature at least "active"
 *   - all features of a topic done → topic "done" (else if any active → "active")
 * Standalone by design: does NOT edit orchestrate.mjs (that file is hot,
 * shared with other agents).
 *
 * Pure reconcile logic lives in planmap-reconcile-lib.mjs (importable by
 * sync-surfaces.mjs); this file is just the fetch/read/print/write shell.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconcileBoardToPlanmap } from './planmap-reconcile-lib.mjs';
import { guardWriteOrDie, createGuardedStage } from './lockGuard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const file = path.join(repo, 'public', 'planmap', 'topics.json');
const BASE = process.env.AGORA_URL || 'http://localhost:4319';
const apply = process.argv.includes('--apply');

const res = await fetch(`${BASE}/tasks`).catch((e) => {
  console.error(`Agora daemon unreachable at ${BASE}: ${e.message}`);
  process.exit(1);
});
const body = await res.json();
const tasks = body.tasks ?? body ?? [];
if (!Array.isArray(tasks)) {
  console.error('unexpected /tasks response shape');
  process.exit(1);
}

// Keep the original bytes: distinct invalid UTF-8 sequences can decode alike.
const rawBytes = fs.readFileSync(file), raw = rawBytes.toString('utf8');
const data = JSON.parse(raw);

// WF-G150: the campaigns carry each charter's primary reference, which caps a
// feature at active until the campaign that exists to deliver it is done.
const campaignsRes = await fetch(`${BASE}/campaigns`).catch((e) => {
  console.error(`Agora daemon unreachable at ${BASE}: ${e.message}`);
  process.exit(1);
});
const campaigns = (await campaignsRes.json()).campaigns ?? [];

const { changes, disconnected, evidence, held } = reconcileBoardToPlanmap(data, tasks, { campaigns });
for (const line of held) console.log(`HELD at active (WF-G150): ${line}`);

// The highest-value signal this tool emits: topics the plan-map claims are in
// motion (specced/active) but which NO board task references. Reconcile is a
// board→plan-map one-way sync — for these topics there is nothing to sync FROM,
// so their status can only rot (the feature-tree's death). Surface them loudly.
function reportDisconnected() {
  if (!disconnected.length) return;
  console.log('\nDISCONNECTED (reconcile can never fix these):');
  for (const t of disconnected) {
    console.log(`  ${t.id} [${t.status}] — no board task carries a planmap:${t.id}/ ref; seed a wave (planmap-to-wave.mjs ${t.id}) or park it`);
  }
}

if (!evidence) {
  console.log('no Agora tasks carry planmap:<topic>/<feature> refs — nothing to reconcile');
  reportDisconnected();
  process.exit(0);
}

if (!changes.length) {
  console.log('plan-map already agrees with the board — no changes');
  reportDisconnected();
  process.exit(0);
}
if (apply) {
  const options = { toolName: 'planmap-reconcile', force: process.argv.includes('--force-no-lock') };
  const lease = await guardWriteOrDie(file, options);
  const text = JSON.stringify(data, null, 2) + '\n';
  const stage = createGuardedStage(file, rawBytes, text);
  let attempted = false, committed = false;
  try {
    // Reconciliation can run after a refused parent lock or a slow board read.
    // Neither is permission: authenticate the same current grant at commit.
    await guardWriteOrDie(file, { ...options, expectedLease: lease, exitOnRefusal: false });
    if (!fs.readFileSync(file).equals(rawBytes)) throw Object.assign(new Error('source bytes changed; re-read before reconciling'), { code: 'AGORA_OWNED_LEASE_REQUIRED' });
    attempted = true; fs.renameSync(stage.file, file);
    if (!fs.readFileSync(file).equals(Buffer.from(text))) throw new Error('write did not read back identically');
    committed = true;
    console.log(`applied ${changes.length} change(s):`);
    for (const c of changes) console.log(`  ${c}`);
    console.log('written. Re-run validate-planmap.mjs if you also hand-edited.');
  } catch (error) {
    if (attempted) { stage.retain(); console.error(`planmap-reconcile: uncertain write; original and candidate retained at ${stage.directory}. Do not retry automatically.`); }
    console.error(`planmap-reconcile: ${error.message}`); process.exitCode = error.code === 'AGORA_OWNED_LEASE_REQUIRED' ? 2 : 1;
  } finally {
    try { stage.cleanup(); }
    catch (error) { console.error(`planmap-reconcile: ${committed ? 'commit verified, but ' : ''}staging cleanup failed: ${error.message}`); process.exitCode = process.exitCode || 1; }
  }
} else {
  console.log(`DRY RUN — ${changes.length} change(s):`);
  for (const c of changes) console.log(`  ${c}`);
  console.log('re-run with --apply to write');
}
reportDisconnected();
