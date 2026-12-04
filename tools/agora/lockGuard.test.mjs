import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAgoraLock } from './lockGuard.mjs';
import * as guards from './lockGuard.mjs';

const OWNER = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const GRANT = '33333333-3333-4333-8333-333333333333';

function strictFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-owned-guard-'));
  const file = path.join(dir, 'owned.json'); fs.writeFileSync(file, '{}\n');
  const base = 'http://127.0.0.1:43991', sessionId = 'fixture-session';
  const env = { AGORA_DIR: dir, AGORA_AGENT_ID: 'strict', AGORA_SESSION_ID: sessionId, AGORA_URL: base };
  const identity = { agentId: OWNER, token: 'fixture-bearer', sessionId };
  const save = value => fs.writeFileSync(path.join(dir, 'client-identity.strict.json'), JSON.stringify(value));
  save({ [base]: identity });
  const grant = { id: GRANT, agentId: OWNER, paths: [file], globs: [], createdAt: Date.now() - 1000, expiresAt: Date.now() + 60000 };
  const calls = [];
  const fetchFor = ({ agent = { id: OWNER, sessionId }, locks = [grant], status = 200 } = {}) => async (url, options) => {
    calls.push({ url, method: options.method || 'GET' });
    assert.equal(options.headers.Authorization, 'Bearer fixture-bearer');
    return new Response(JSON.stringify(url.endsWith('/agents/me') ? { agent } : { locks }), { status });
  };
  return { dir, file, base, env, identity, save, grant, calls, fetchFor,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('WF-G370 strict guard authenticates exact origin/session and one named live grant', async () => {
  const f = strictFixture();
  try {
    assert.equal(typeof guards.assertOwnedAgoraLock, 'function');
    const lease = await guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: f.fetchFor() });
    assert.equal(lease.lockId, GRANT); assert.equal(lease.agentId, OWNER); assert.equal(lease.sessionId, 'fixture-session');
    assert.equal(lease.target, f.file); assert.ok(f.calls.every(c => c.method === 'GET'));
    assert.deepEqual(f.calls.map(c => c.url), [f.base + '/agents/me', f.base + '/locks']);
  } finally { f.cleanup(); }
});

test('WF-G370 missing, expired, broad, ambiguous and peer-overlapped grants never authorize writes', async () => {
  const f = strictFixture();
  try {
    assert.equal(typeof guards.assertOwnedAgoraLock, 'function');
    const cases = [[], [{ ...f.grant, expiresAt: Date.now() - 1 }], [{ ...f.grant, paths: [f.dir] }],
      [{ ...f.grant, paths: [], globs: [f.dir.replaceAll('\\', '/') + '/**'] }],
      [f.grant, { ...f.grant, id: '44444444-4444-4444-8444-444444444444' }],
      [f.grant, { ...f.grant, agentId: PEER, id: '55555555-5555-4555-8555-555555555555', paths: [f.dir] }]];
    for (const locks of cases) await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: { ...f.env, AGORA_HELD_LOCK: GRANT }, fetchImpl: f.fetchFor({ locks }) }));
    assert.equal(fs.readFileSync(f.file, 'utf8'), '{}\n');
  } finally { f.cleanup(); }
});

test('WF-G370 stored identity, session, origin and unavailable response failures are closed', async () => {
  const f = strictFixture();
  try {
    assert.equal(typeof guards.assertOwnedAgoraLock, 'function');
    for (const agent of [{ id: PEER, sessionId: 'fixture-session' }, { id: OWNER, sessionId: 'different-session' }]) {
      await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: f.fetchFor({ agent }) }));
    }
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: async () => { throw Error('offline'); } }));
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: f.fetchFor({ status: 503 }) }));
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: async () => new Response('{broken', { status: 200 }) }));
    f.save({ 'http://another-origin:43991': f.identity });
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: f.fetchFor() }));
  } finally { f.cleanup(); }
});

test('WF-G370 fresh check refuses a replacement grant or changed expected session', async () => {
  const f = strictFixture();
  try {
    assert.equal(typeof guards.assertOwnedAgoraLock, 'function');
    const lease = await guards.assertOwnedAgoraLock(f.file, { env: f.env, fetchImpl: f.fetchFor() });
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: f.env, expectedLease: lease, fetchImpl: f.fetchFor({ locks: [{ ...f.grant, id: '66666666-6666-4666-8666-666666666666' }] }) }));
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env: { ...f.env, AGORA_SESSION_ID: 'different-session' }, fetchImpl: f.fetchFor() }));
  } finally { f.cleanup(); }
});

test('WF-G370 malformed, oversized, short-lived and stalled ownership reads refuse', async () => {
  const f = strictFixture();
  try {
    for (const locks of [null, Array(1025).fill(f.grant), [{ ...f.grant, paths: null }],
      [{ ...f.grant, paths: [42] }], [{ ...f.grant, createdAt: null }],
      [{ ...f.grant, expiresAt: Date.now() + 1000 }],
      [{ ...f.grant, paths: [], globs: Array(4097).fill('*') }]]) {
      await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env:f.env, fetchImpl:f.fetchFor({ locks }) }));
    }
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env:f.env,
      fetchImpl:async()=>new Response('x'.repeat(1024*1024+1)) }), /exceeds 1 MiB/);
    await assert.rejects(guards.assertOwnedAgoraLock(f.file, { env:f.env, timeoutMs:20,
      fetchImpl:async()=>new Promise(()=>{}) }), /timed out/);
    for (const token of [f.dir.replaceAll('\\','/')+'/./*.json',f.dir.replaceAll('\\','/')+'/**']) {
      await assert.rejects(guards.assertOwnedAgoraLock(f.file,{env:f.env,fetchImpl:f.fetchFor({locks:[f.grant,{...f.grant,id:'55555555-5555-4555-8555-555555555555',agentId:PEER,paths:[],globs:[token]}]})}));
    }
  } finally { f.cleanup(); }
});

test('WF-G370 aliases and hardlinked targets cannot acquire write authority', async () => {
  const f = strictFixture();
  try {
    for (const file of [f.file+'.',f.file+' ',f.file+':stream',f.dir,'*']) {
      await assert.rejects(guards.assertOwnedAgoraLock(file,{env:f.env,fetchImpl:f.fetchFor()}));
    }
    const alias=path.join(f.dir,'hardlink.json');fs.linkSync(f.file,alias);
    await assert.rejects(guards.assertOwnedAgoraLock(f.file,{env:f.env,fetchImpl:f.fetchFor()}),/single-link/);
    fs.unlinkSync(alias);
  } finally { f.cleanup(); }
});

test('WF-G370 private staging is unique, bounded, byte-exact and retains its candidate after rename', () => {
  const f = strictFixture();
  const stages=[];
  try {
    const before=Buffer.from([0x7b,0x80,0x7d]),after=Buffer.from('{"candidate":true}');
    for(let i=0;i<2;i++)stages.push(guards.createGuardedStage(f.file,before,after));
    assert.notEqual(stages[0].directory,stages[1].directory);
    assert.deepEqual(fs.readFileSync(stages[0].baseline),before);
    fs.renameSync(stages[0].file,f.file);
    assert.deepEqual(fs.readFileSync(stages[0].candidate),after);
    for(const stage of stages)stage.cleanup();
    assert.ok(stages.every(stage=>!fs.existsSync(stage.directory)));
    assert.throws(()=>guards.createGuardedStage(f.file,Buffer.alloc(8*1024*1024+1),after),/8 MiB/);
  } finally { for(const stage of stages)if(fs.existsSync(stage.directory))stage.cleanup();f.cleanup(); }
});

const fetchWith = (locks) => async () => ({ json: async () => ({ locks }) });
const lock = (over = {}) => ({
  id: 'lock-1', paths: ['public/planmap/topics.json'], globs: [],
  agentId: 'agent-other', reason: 'test lock', ...over,
});

const identityEnv = (agentId) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-id-'));
  fs.writeFileSync(path.join(dir, 'client-identity.json'), JSON.stringify({ agentId }));
  return { AGORA_DIR: dir };
};

// PM-G1: client.mjs writes the identity keyed by daemon URL, not flat.
const keyedIdentityEnv = (agentId, agentKey, base = 'http://localhost:4319') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-id-'));
  const name = agentKey ? `client-identity.${agentKey}.json` : 'client-identity.json';
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ [base]: { agentId, handle: agentKey || 'me', token: 't' } }));
  return { AGORA_DIR: dir, ...(agentKey ? { AGORA_AGENT_ID: agentKey } : {}) };
};

test('PM-G1: lock held by my URL-keyed identity (the shape client.mjs writes) is writable', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock({ agentId: 'agent-me' })]), env: keyedIdentityEnv('agent-me', 'orch-x'),
  });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'held-by-me');
});

test('PM-G1: URL-keyed identity is read from the AGORA_URL entry when several daemons are stored', async () => {
  const env = keyedIdentityEnv('agent-me', 'orch-y', 'http://localhost:9999');
  const file = path.join(env.AGORA_DIR, 'client-identity.orch-y.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  all['http://localhost:4319'] = { agentId: 'agent-other-daemon', handle: 'x', token: 't' };
  fs.writeFileSync(file, JSON.stringify(all));
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock({ agentId: 'agent-me' })]), env: { ...env, AGORA_URL: 'http://localhost:9999' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'held-by-me');
});

test('unlocked file is writable', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', { fetchImpl: fetchWith([]), env: {} });
  assert.deepEqual(r, { ok: true, reason: 'unlocked' });
});

test('lock held by another agent refuses, naming the holder', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock()]), env: identityEnv('agent-me'),
  });
  assert.equal(r.ok, false);
  assert.equal(r.holderAgentId, 'agent-other');
  assert.equal(r.lockReason, 'test lock');
});

test('lock held by my stored identity is writable', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock({ agentId: 'agent-me' })]), env: identityEnv('agent-me'),
  });
  assert.deepEqual(r, { ok: true, reason: 'held-by-me' });
});

test('backslash and ./ path spellings still match the lock', async () => {
  const r = await checkAgoraLock('.\\public\\planmap\\topics.json', {
    fetchImpl: fetchWith([lock()]), env: {},
  });
  assert.equal(r.ok, false);
});

test('glob locks cover the file', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock({ paths: [], globs: ['public/planmap/*'] })]), env: {},
  });
  assert.equal(r.ok, false);
});

test('daemon unreachable proceeds (advisory system offline)', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, env: {},
  });
  assert.deepEqual(r, { ok: true, reason: 'daemon-unreachable' });
});

test('AGORA_HELD_LOCK matching the covering lock id is writable (abbdc943)', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock()]), env: { AGORA_HELD_LOCK: 'lock-1' },
  });
  assert.deepEqual(r, { ok: true, reason: 'held-lock-id' });
});

test('AGORA_HELD_LOCK with a WRONG id still refuses', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock()]), env: { AGORA_HELD_LOCK: 'lock-999', ...identityEnv('agent-me') },
  });
  assert.equal(r.ok, false);
  assert.equal(r.holderAgentId, 'agent-other');
});

test('refusal reports which identity the guard read (missed-prefix debugging)', async () => {
  const r = await checkAgoraLock('public/planmap/topics.json', {
    fetchImpl: fetchWith([lock()]), env: identityEnv('agent-me'),
  });
  assert.equal(r.identityRead, 'agent-me');
});
