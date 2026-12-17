// Tests for the machine-readable agent registry (agents.json) and its
// enforcement in validatePlan: deprecated/orchestrator-only/unwired agents are
// rejected at plan time instead of failing mid-campaign.
//   node --test "tools/agora/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePlan, loadRegistry, staleConstraints, launchSpec, probeAgent } from './orchestrate.mjs';
import { diffMatrix, hasDispatchWiring, isWorkerDispatchable, loadOfferings, runMatrixCheck, WORKER_READY } from './syncAgents.mjs';

function planWith(agent) {
  return {
    wave: 'w',
    pet: 'gf-sd',
    packets: [{ id: 'PK-1', handle: 'h-1', pet: 'dream-girl', agent, scope: 's', files: ['src/x.ts'] }],
  };
}

test('registry: agents.json loads and contains the core fleet with statuses', () => {
  const reg = loadRegistry();
  assert.ok(reg.agents.claude, 'claude present');
  assert.ok(reg.agents.codex, 'codex present');
  assert.ok(reg.agents.gemini, 'gemini present');
  assert.equal(reg.agents.gemini.status, 'deprecated');
  assert.ok(reg.agents.claude.roles.includes('worker'));
  assert.ok(!reg.agents.codex.roles.includes('worker'), 'codex is orchestrator-only by policy');
});

test('validatePlan: claude worker packet passes', () => {
  assert.equal(validatePlan(planWith('claude')), true);
});

test('validatePlan: deprecated agent (gemini) is rejected with the policy reason', () => {
  assert.throws(() => validatePlan(planWith('gemini')), /deprecated/i);
});

test('validatePlan: orchestrator-only agent (codex) is rejected for worker packets', () => {
  assert.throws(() => validatePlan(planWith('codex')), /orchestrator-only|not a worker/i);
});

test('validatePlan: an onboarded-but-unwired lane is rejected with a dispatch-wiring reason', () => {
  // cursor graduated to wired 2026-09-20 (AM-G1), so the unwired case now uses an
  // injected lane. The rule under test is unchanged: no wiring, no dispatch.
  const registry = { agents: { halfdone: { roles: ['worker'], status: 'ready', dispatch: { type: 'cli', command: null } } } };
  assert.throws(() => validatePlan(planWith('halfdone'), { registry }), /dispatch|not wired/i);
});

test('validatePlan: unknown agent lists the known registry ids', () => {
  assert.throws(() => validatePlan(planWith('bogus')), /unknown agent .*claude/);
});

test('validatePlan: an injected registry overrides the file (test/ops seam)', () => {
  const registry = {
    agents: {
      testbot: {
        roles: ['worker'], status: 'ready',
        dispatch: { type: 'cli', command: 'testbot' },
      },
    },
  };
  assert.equal(validatePlan(planWith('testbot'), { registry }), true);
});

test('staleConstraints: flags date-bound constraints that have passed', () => {
  const def = {
    constraints: [
      { note: 'quota exhausted', expiresAt: '2026-07-10' },
      { note: 'evergreen rule' },
    ],
  };
  const before = staleConstraints(def, new Date('2026-07-01'));
  assert.equal(before.length, 0);
  const after = staleConstraints(def, new Date('2026-07-11'));
  assert.equal(after.length, 1);
  assert.match(after[0].note, /quota exhausted/);
});

// ---------------------------------------------------------------------------
// AM-G1: the registry and the Agent Matrix dashboard ledger had drifted apart,
// so validatePlan rejected every lane the dashboard called worker-ready. These
// tests pin the reconciled rows and the diff that keeps them from drifting again.
// ---------------------------------------------------------------------------

test('registry: cline is a wired worker lane and validatePlan accepts it', () => {
  const reg = loadRegistry();
  const def = reg.agents.cline;
  assert.ok(def, 'cline present');
  assert.ok(def.roles.includes('worker'));
  assert.equal(def.status, 'ready');
  // 2026-11-06 (fleet sheet q2): node runs the cline entry script directly,
  // because Node 22 cannot spawn the npm cline.cmd shim without a shell.
  assert.equal(def.dispatch.command, 'node');
  assert.match(def.dispatch.args[0], /node_modules[\\/]cline[\\/]bin[\\/]cline$/);
  assert.equal(def.dispatch.args.includes('cline-free/muse-spark'), true);
  assert.equal(def.dispatch.maxConcurrent, 1);
  assert.equal(def.dispatch.maxFiles, 1);
  assert.equal(def.dispatch.externalTimeoutMs, 720000);
  assert.equal(def.dispatch.emptyLogTimeoutMs, 300000);
  assert.equal(validatePlan(planWith('cline')), true);
});

test('WF-G226: validatePlan rejects a cline packet that owns more than 1 file', () => {
  const multiFilePlan = {
    wave: 'w',
    pet: 'gf-sd',
    packets: [{ id: 'PK-1', handle: 'h-1', pet: 'dream-girl', agent: 'cline', scope: 's', files: ['src/a.ts', 'src/b.ts'] }],
  };
  assert.throws(() => validatePlan(multiFilePlan), /allows at most 1 file\(s\) per packet.*WF-G226/);
});

test('WF-G182: loadOfferings file fallback merges seeded codex and gemini defaults and runMatrixCheck passes', async () => {
  // GG-664: prove the fallback against a disposable ledger. The default path is
  // ../Aralia-operator-dashboard/.agent/orchestration/agent-offerings.json — a
  // sibling checkout that only exists on the operator's machine, so CI failed
  // with ENOENT while a workstation passed by accident.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-offerings-fallback-'));
  const file = path.join(dir, 'agent-offerings.json');
  const registry = loadRegistry();
  // One offering per registered matrixId, carrying the row's own dispatchability
  // as the dashboard status: the fallback read and the seeded codex/gemini merge
  // are what this test proves, not the operator's current roster. Codex and
  // gemini are omitted so the seeded rows are the only source for them.
  const offerings = Object.entries(registry.agents)
    .filter(([, def]) => def.matrixId && !['codex', 'gemini'].includes(def.matrixId))
    .map(([agentId, def]) => ({ id: def.matrixId, name: agentId,
      dispatchEligibility: { status: isWorkerDispatchable(def) ? WORKER_READY : 'benched', reason: 'GG-664 hermetic fallback fixture' } }));
  fs.writeFileSync(file, JSON.stringify({ offerings }));
  try {
    const loaded = await loadOfferings({
      url: '',
      fetchImpl: null,
      file,
    });
    assert.equal(loaded.live, false);
    assert.equal(loaded.source, file, 'reads the supplied ledger file, not a sibling checkout');
    assert.ok(loaded.mtimeIso, 'reports ledger file mtimeIso on fallback');
    assert.ok(loaded.offerings.some((o) => o.id === 'codex'), 'includes seeded codex offering');
    assert.ok(loaded.offerings.some((o) => o.id === 'gemini'), 'includes seeded gemini offering');

    const logs = [];
    const exitCode = await runMatrixCheck({
      loader: async () => loaded,
      log: (line) => logs.push(line),
    });
    assert.equal(exitCode, 0, logs.join('\n'));
    assert.ok(logs.some((line) => line.includes('FILE FALLBACK, mtime') && line.includes('not a source of truth')));
  } finally {
    assert.equal(path.dirname(dir), os.tmpdir());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registry: freebuff is present but rejected — it is TUI-only, with no headless prompt path', () => {
  const reg = loadRegistry();
  const def = reg.agents.freebuff;
  assert.ok(def, 'freebuff present');
  assert.deepEqual(def.roles, []);
  assert.equal(def.dispatch.command, null);
  assert.match(def.notes, /not viable/i);
  assert.throws(() => validatePlan(planWith('freebuff')), /not a worker|orchestrator-only/i);
});

test('validatePlan: an API lane passes on dispatch.type "api" plus an endpoint', () => {
  const reg = loadRegistry();
  assert.equal(reg.agents['groq-free'].dispatch.type, 'api');
  assert.ok(reg.agents['groq-free'].dispatch.endpoint);
  assert.equal(validatePlan(planWith('groq-free')), true);
});

test('validatePlan: an API lane with no endpoint is still unwired', () => {
  const registry = { agents: { ghostapi: { roles: ['worker'], status: 'ready', dispatch: { type: 'api' } } } };
  assert.equal(hasDispatchWiring(registry.agents.ghostapi), false);
  assert.throws(() => validatePlan(planWith('ghostapi'), { registry }), /dispatch|not wired/i);
});

test('launchSpec: a file-prompt lane substitutes {promptFile} and appends no prompt text', () => {
  const registry = {
    agents: {
      filebot: { roles: ['worker'], status: 'ready', dispatch: { type: 'cli', command: 'powershell', args: ['-File', 'run.ps1', '-PromptFile', '{promptFile}'], promptMode: 'file' } },
    },
  };
  const spec = launchSpec('filebot', 'THE PROMPT', registry, { promptFile: 'C:\\tmp\\p.txt' });
  assert.deepEqual(spec.args, ['-File', 'run.ps1', '-PromptFile', 'C:\\tmp\\p.txt']);
  assert.ok(!spec.args.includes('THE PROMPT'), 'prompt text is not appended for a file-prompt lane');
});

test('launchSpec: an API lane has no CLI launch spec and says so', () => {
  const registry = { agents: { apibot: { roles: ['worker'], status: 'ready', dispatch: { type: 'api', endpoint: 'https://example.invalid/v1' } } } };
  assert.throws(() => launchSpec('apibot', 'p', registry), /API lane/i);
});

test('registry: every row declares matrixId (an id, or null for a local-only lane)', () => {
  const reg = loadRegistry();
  const missing = Object.entries(reg.agents).filter(([, def]) => !('matrixId' in def)).map(([id]) => id);
  assert.deepEqual(missing, [], `rows without matrixId: ${missing.join(', ')}`);
});

test('diffMatrix: a worker-ready dashboard lane with no registry row is an error', () => {
  const rows = diffMatrix(
    { agents: { claude: { matrixId: 'claude', roles: ['worker'], status: 'ready', dispatch: { type: 'agent-tool' } } } },
    [
      { id: 'claude', dispatchEligibility: { status: 'worker-ready' } },
      { id: 'newlane-cli', dispatchEligibility: { status: 'worker-ready', reason: 'trial-verified' } },
    ],
  );
  const errors = rows.filter((r) => r.level === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /no agents\.json row carries matrixId "newlane-cli"/);
});

test('diffMatrix: a benched dashboard lane that the registry still dispatches is an error', () => {
  const rows = diffMatrix(
    { agents: { rogue: { matrixId: 'rogue-cli', roles: ['worker'], status: 'ready', dispatch: { type: 'cli', command: 'rogue' } } } },
    [{ id: 'rogue-cli', dispatchEligibility: { status: 'benched', reason: 'benched by operator policy' } }],
  );
  const errors = rows.filter((r) => r.level === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /dashboard says "benched"/);
});

test('diffMatrix: a documented matrixOverride downgrades the error to a reported divergence', () => {
  const rows = diffMatrix(
    {
      agents: {
        claude: {
          matrixId: 'claude', roles: ['worker'], status: 'ready', dispatch: { type: 'agent-tool' },
          matrixOverride: { reason: 'the benched surface is the CLI, not the Agent-tool lane' },
        },
      },
    },
    [{ id: 'claude', dispatchEligibility: { status: 'benched' } }],
  );
  assert.equal(rows.filter((r) => r.level === 'error').length, 0);
  const override = rows.find((r) => r.level === 'override');
  assert.match(override.message, /Agent-tool lane/);
});

test('diffMatrix: a matrixId matching no dashboard offering is an error', () => {
  const rows = diffMatrix(
    { agents: { stale: { matrixId: 'removed-cli', roles: [], status: 'unknown', dispatch: {} } } },
    [{ id: 'other-cli', dispatchEligibility: { status: 'blocked' } }],
  );
  const errors = rows.filter((r) => r.level === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /matches no dashboard offering/);
});

test('isWorkerDispatchable: matches the rules validatePlan enforces', () => {
  assert.equal(isWorkerDispatchable({ roles: ['worker'], status: 'ready', dispatch: { type: 'agent-tool' } }), true);
  assert.equal(isWorkerDispatchable({ roles: ['worker'], status: 'quota_limited', dispatch: { type: 'cli', command: 'x' } }), true);
  assert.equal(isWorkerDispatchable({ roles: ['worker'], status: 'benched', dispatch: { type: 'cli', command: 'x' } }), false);
  assert.equal(isWorkerDispatchable({ roles: ['orchestrator'], status: 'ready', dispatch: { type: 'cli', command: 'x' } }), false);
  assert.equal(isWorkerDispatchable({ roles: ['worker'], status: 'deprecated', dispatch: { type: 'cli', command: 'x' } }), false);
});

test('Codex quota probes keep the multiword prompt off the Windows shell command line', () => {
  const reg = loadRegistry();
  for (const id of ['codex', 'codex-spark']) {
    const probe = reg.agents[id].quotaProbe;
    assert.equal(probe.args.at(-1), '-');
    assert.ok(probe.args.every(arg => !/\s/.test(arg)));
    assert.equal(probe.stdin, 'Reply with exactly: PROBE_OK');
    assert.ok(!probe.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  }
  const prompt = reg.agents.codex.quotaProbe.stdin;
  const code = "process.stdout.write(require('node:fs').readFileSync(0,'utf8'))";
  const result = probeAgent('fixture', {agents: {fixture: {quotaProbe: {
    command: process.execPath, args: ['-e', code], stdin: prompt,
    dryPattern: '^Reply with exactly: PROBE_OK$', dryReason: 'exact stdin received',
  }}}});
  assert.deepEqual(result, {ok: false, reason: 'exact stdin received'});
});
