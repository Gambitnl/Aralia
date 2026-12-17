// tools/agora/server.reservations.test.mjs
// WF-G116 (reservation order on lock EXPIRY, holder idle time on `locks`) and
// WF-G119 (the `repo` field on locks and campaigns), proven through the real
// HTTP daemon with an injected clock.
//
//   node --test tools/agora/server.reservations.test.mjs
//
// The 2026-09-09 board reported that a worker who reserved src/types/world.ts at
// 08:22 lost it to a LATER reserver when the holder's lock lapsed. FIFO dibs are
// the only fairness the board offers, so "does expiry behave like unlock?" is
// the question these tests answer — and the answer is yes: expiry is passive
// (activeLocks() simply stops returning the lapsed lock) and the reservation
// queue keeps guarding the file, exactly as it does after an unlock.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgoraServer } from './server.mjs';
import { createStore } from './store.mjs';

const TEST_PET_A = 'gf-sd';
let app;
let port;
let tmpDir;
// A controllable clock: the daemon's whole liveness model is time-based, so a
// test that waits on wall-clock time would be both slow and flaky.
let clock = Date.UTC(2026, 8, 9, 8, 0, 0);
// The daemon's workspace root is deliberately a sibling-looking absolute path so
// cross-repo tokens can be exercised (WF-G119). Absolute spellings in these tests
// are derived from THIS constant, never from process.cwd(), so the normalization
// under test behaves the same on Windows and Linux (GG-664).
const WORKSPACE_ROOT = 'F:/Repos/Aralia';

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-reservations-test-'));
  app = createAgoraServer({
    dir: tmpDir,
    storeFactory: ({ dir }) => createStore({
      dir,
      now: () => clock,
      seatRosterPath: null,
      // Sibling checkouts a lock here may legitimately name (WF-G119).
      workspaceRoot: WORKSPACE_ROOT,
    }),
  });
  await new Promise((resolve) => app.listen(0, resolve));
  port = app.server.address().port;
});

after(async () => {
  if (app) await app.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

function request(method, pathname, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body != null ? JSON.stringify(body) : null;
    const headers = {};
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

let petCursor = 0;
async function registerAgent(handle) {
  // Pet identity is unique per LIVE agent, so each registration takes the next
  // free catalog entry rather than a fixed slug.
  const pets = (await request('GET', '/pets')).json.pets;
  const pet = handle === 'holder' ? TEST_PET_A : pets[++petCursor].slug;
  const r = await request('POST', '/agents/register', {
    body: { handle, model: 'test-model', petSlug: pet, sessionId: `session-${handle}`, note: 'reservation order test' },
  });
  assert.equal(r.status, 201, r.raw);
  return { id: r.json.agentId, token: r.json.token };
}

test('a lock that EXPIRES hands the file to reservation #1 while #2 keeps waiting', async () => {
  const holder = await registerAgent('holder');
  const first = await registerAgent('first-in-line');
  const second = await registerAgent('second-in-line');
  const FILE = 'src/types/world.ts';

  // The holder takes the file for ten minutes.
  const lock = await request('POST', '/locks', {
    token: holder.token,
    body: { paths: [FILE], reason: 'holding', ttlMs: 600000 },
  });
  assert.equal(lock.status, 201, lock.raw);

  // Two waiters queue behind it, in order.
  const r1 = await request('POST', '/reservations', { token: first.token, body: { paths: [FILE], reason: 'first' } });
  assert.equal(r1.status, 201, r1.raw);
  assert.equal(r1.json.reservation.position, 1);
  const r2 = await request('POST', '/reservations', { token: second.token, body: { paths: [FILE], reason: 'second' } });
  assert.equal(r2.status, 201, r2.raw);
  assert.equal(r2.json.reservation.position, 2);

  // While the lock is live, neither waiter may take the file.
  const earlyGrab = await request('POST', '/locks', { token: first.token, body: { paths: [FILE] } });
  assert.equal(earlyGrab.status, 409, earlyGrab.raw);

  // The lock LAPSES — nobody unlocked it. Advance past its TTL, but stay inside
  // the presence horizon so no reservation is dropped as stale.
  clock += 600001;
  await request('POST', '/agents/heartbeat', { token: first.token });
  await request('POST', '/agents/heartbeat', { token: second.token });

  // #2 must NOT jump the queue: the head reservation still guards the file.
  const jump = await request('POST', '/locks', { token: second.token, body: { paths: [FILE] } });
  assert.equal(jump.status, 409, jump.raw);
  assert.equal(jump.json.conflict.type, 'reservation');
  assert.equal(jump.json.conflict.reservation.id, r1.json.reservation.id);

  // #1 takes it, exactly as it would after an unlock.
  const granted = await request('POST', '/locks', { token: first.token, body: { paths: [FILE], reason: 'my turn' } });
  assert.equal(granted.status, 201, granted.raw);

  // Taking the lock consumes #1's reservation and promotes #2 to head.
  const queue = await request('GET', '/reservations');
  const remaining = queue.json.reservations.filter((r) => (r.paths || []).includes(FILE));
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, r2.json.reservation.id);
  assert.equal(remaining[0].position, 1);

  // ...and #2 still waits, because the file is locked again.
  const stillWaiting = await request('POST', '/locks', { token: second.token, body: { paths: [FILE] } });
  assert.equal(stillWaiting.status, 409, stillWaiting.raw);

  await request('DELETE', `/locks/${granted.json.lock.id}`, { token: first.token });
});

test('GET /locks reports holder lastSeen, idle time and presence status (WF-G116)', async () => {
  const holder = await registerAgent('idle-holder');
  const lock = await request('POST', '/locks', {
    token: holder.token,
    body: { paths: ['src/idle/example.ts'], reason: 'idle probe', ttlMs: 10800000 },
  });
  assert.equal(lock.status, 201, lock.raw);
  const seenAt = clock;

  clock += 7 * 60000; // seven quiet minutes
  const listed = (await request('GET', '/locks')).json.locks.find((l) => l.id === lock.json.lock.id);
  assert.equal(listed.holderHandle, 'idle-holder');
  assert.equal(listed.holderLastSeen, seenAt);
  assert.equal(listed.holderIdleMs, 7 * 60000);
  // Past the 10-minute presence TTL the holder would read 'stale'; at 7 minutes
  // a waiter can see the hold is still live work.
  assert.equal(listed.holderStatus, 'online');

  clock += 5 * 60000; // now twelve minutes quiet
  const later = (await request('GET', '/locks')).json.locks.find((l) => l.id === lock.json.lock.id);
  assert.equal(later.holderIdleMs, 12 * 60000);
  assert.equal(later.holderStatus, 'stale');

  await request('DELETE', `/locks/${lock.json.lock.id}`, { token: holder.token });
});

test('locks carry a repo field and cross-repo same-path locks raise no WF-G91 warning', async () => {
  const here = await registerAgent('repo-here');
  const there = await registerAgent('repo-there');
  const REL = 'src/systems/entities3d/three/baseMeshCatalog.ts';

  const mine = await request('POST', '/locks', { token: here.token, body: { paths: [REL], reason: 'aralia side' } });
  assert.equal(mine.status, 201, mine.raw);
  // The daemon's own workspace basename, not a guess.
  assert.equal(mine.json.lock.repo, 'Aralia');
  assert.deepEqual(mine.json.warnings, []);

  // The SAME relative path under a sibling checkout root is a different file.
  const foreign = await request('POST', '/locks', {
    token: there.token,
    body: { paths: [`Entity-Generator/${REL}`], reason: 'generator side' },
  });
  assert.equal(foreign.status, 201, foreign.raw);
  assert.equal(foreign.json.lock.repo, 'Entity-Generator');
  assert.deepEqual(foreign.json.warnings, [], 'a cross-repo pair must not warn (WF-G119)');

  await request('DELETE', `/locks/${foreign.json.lock.id}`, { token: there.token });

  // Two spellings of ONE file in ONE repo still warn, exactly as WF-G91 intended.
  const sameRepoSuffix = await request('POST', '/locks', {
    token: there.token,
    body: { paths: ['three/baseMeshCatalog.ts'], reason: 'same repo, shorter spelling' },
  });
  assert.equal(sameRepoSuffix.status, 201, sameRepoSuffix.raw);
  assert.equal(sameRepoSuffix.json.warnings.length, 1, sameRepoSuffix.raw);
  assert.match(sameRepoSuffix.json.warnings[0], /may be the same file/);

  await request('DELETE', `/locks/${sameRepoSuffix.json.lock.id}`, { token: there.token });
  await request('DELETE', `/locks/${mine.json.lock.id}`, { token: here.token });
});

test('WF-G297: HTTP queue notices and holder response fields preserve FIFO and partial unlocks', async () => {
  const holder = await registerAgent('notice-holder');
  const first = await registerAgent('notice-first');
  const second = await registerAgent('notice-second');
  const file = 'src/queue-http.ts';
  const lock = await request('POST', '/locks', { token: holder.token,
    body: { paths: [file, 'src/queue-kept.ts'], ttlMs: 600000 } });
  const queued = await request('POST', '/reservations', { token: first.token,
    body: { paths: [file], reason: 'HTTP first repair' } });
  assert.equal(queued.status, 201, queued.raw);
  assert.equal(queued.json.notifications, true);
  // The same file under an absolute spelling must reuse the reservation. Derive
  // that spelling from the daemon's own workspace root: a literal F:/Repos/Aralia
  // prefix, and equally this process's cwd, only matched the operator's Windows
  // tree, so CI read it as a different path and `reused` came back false (GG-664).
  const absolute = path.resolve(WORKSPACE_ROOT, file).replace(/\\/g, '/');
  const repeat = await request('POST', '/reservations', { token: first.token,
    body: { paths: [absolute], reason: 'duplicate retry' } });
  assert.equal(repeat.json.reused, true);
  assert.equal(repeat.json.reservation.id, queued.json.reservation.id);
  await request('POST', '/reservations', { token: second.token, body: { paths: [file], reason: 'HTTP second repair' } });
  const heartbeat = await request('POST', '/agents/heartbeat', { token: holder.token });
  assert.deepEqual(heartbeat.json.waiters.map(w => [w.handle, w.position]), [['notice-first', 1], ['notice-second', 2]]);
  assert.equal(JSON.stringify(heartbeat.json).includes(first.token), false, 'waiter identities are token-free');
  const renewal = await request('POST', `/locks/${lock.json.lock.id}/renew`, { token: holder.token });
  assert.equal(renewal.json.waiters.length, 2);
  assert.equal(renewal.json.lock.ttlMs, 600000);
  const released = await request('POST', `/locks/${lock.json.lock.id}/shrink`, { token: holder.token, body: { paths: [file] } });
  assert.equal(released.status, 200, released.raw);
  assert.deepEqual(released.json.lock.paths, ['src/queue-kept.ts']);
  assert.deepEqual(released.json.waiters.map(w => w.ready), [true, false]);
  const inbox = await request('GET', `/messages?to=${first.id}`);
  assert.equal(inbox.json.messages.filter(m => m.body.includes('available to attempt') && m.body.includes(file)).length, 1);
  const later = await request('POST', '/locks', { token: second.token, body: { paths: [file] } });
  assert.equal(later.status, 409);
  assert.equal(later.json.conflict.type, 'reservation');
  const acquired = await request('POST', '/locks', { token: first.token, body: { paths: [file] } });
  assert.equal(acquired.status, 201);
  const unlock = await request('DELETE', `/locks/${acquired.json.lock.id}`, { token: first.token });
  assert.equal(unlock.json.waiters[0].handle, 'notice-second');
  assert.equal(unlock.json.waiters[0].ready, true);
  await request('DELETE', `/locks/${lock.json.lock.id}`, { token: holder.token });
});

test('campaigns carry the same repo field (WF-G119)', async () => {
  const lead = await registerAgent('repo-campaign-lead');
  const r = await request('POST', '/campaigns', {
    token: lead.token,
    body: { id: 'repo-field-probe', role: 'lead', scope: 'probe', paths: ['Entity-Generator/src/probe'] },
  });
  assert.equal(r.status, 201, r.raw);
  assert.equal(r.json.campaign.repo, 'Entity-Generator');

  const local = await request('POST', '/campaigns', {
    token: lead.token,
    body: { id: 'repo-field-probe-local', role: 'lead', scope: 'probe', paths: ['src/probe-local'] },
  });
  assert.equal(local.status, 201, local.raw);
  assert.equal(local.json.campaign.repo, 'Aralia');
});

test('WF-G369: partial grant retains refused reservation path and FIFO sequence until fulfillment', async () => {
  const holder = await registerAgent('partial-holder');
  const first = await registerAgent('partial-first');
  const second = await registerAgent('partial-second');
  const A = 'src/wfg369/first.ts', B = 'src/wfg369/second.ts';
  const lock = async (agent, paths) => request('POST', '/locks', {token: agent.token, body: {paths}});
  const reserve = async (agent, paths) => request('POST', '/reservations', {token: agent.token, body: {paths}});
  const current = async id => (await request('GET','/reservations')).json.reservations.find(row=>row.id===id);
  const held = await lock(holder,[B]);
  assert.equal(held.status,201,held.raw);
  const head = (await reserve(first,[A,B])).json.reservation;
  const tail = (await reserve(second,[B])).json.reservation;
  const grantA = await lock(first,[A]);
  assert.equal(grantA.status,201,grantA.raw);
  assert.equal((await lock(first,[B])).status,409);
  const leftover = await current(head.id);
  assert.ok(leftover,'the original FIFO entry must survive a partial grant');
  assert.deepEqual(leftover.paths,[B]);
  assert.equal(leftover.queueSeq,head.queueSeq);
  await request('DELETE','/locks/'+held.json.lock.id,{token:holder.token});
  const jump = await lock(second,[B]);
  assert.equal(jump.status,409,jump.raw);
  assert.equal(jump.json.conflict.reservation.id,head.id);
  const grantB = await lock(first,[B]);
  assert.equal(grantB.status,201,grantB.raw);
  assert.equal(await current(head.id),undefined);
  assert.equal((await current(tail.id)).position,1);
  await request('DELETE','/locks/'+grantA.json.lock.id,{token:first.token});
  await request('DELETE','/locks/'+grantB.json.lock.id,{token:first.token});
  const secondB = await lock(second,[B]);
  assert.equal(secondB.status,201,secondB.raw);
  assert.equal(await current(tail.id),undefined);
  await request('DELETE','/locks/'+secondB.json.lock.id,{token:second.token});
});

test('WF-G369: an owned earlier reservation cannot jump an unrelated foreign FIFO head in one lock batch', async () => {
  const first = await registerAgent('mixed-first');
  const competitor = await registerAgent('mixed-competitor');
  const A = 'src/wfg369/mixed-a.ts', B = 'src/wfg369/mixed-b.ts';
  const r1 = await request('POST','/reservations',{token:first.token,body:{paths:[A]}});
  const r2 = await request('POST','/reservations',{token:competitor.token,body:{paths:[B]}});
  const requestBatch = await request('POST','/locks',{token:first.token,body:{paths:[A,B]}});
  assert.equal(requestBatch.status,409,requestBatch.raw);
  assert.equal(requestBatch.json.conflict.reservation.id,r2.json.reservation.id);
  const current = (await request('GET','/reservations')).json.reservations;
  assert.ok(current.some(row=>row.id===r1.json.reservation.id),'refusal must not consume any owned reservation');
  const ownerLocks = (await request('GET','/locks')).json.locks.filter(row=>row.agentId===first.id);
  assert.equal(ownerLocks.length,0);
});

test('WF-G369: granting a concrete file never consumes the surrounding reserved glob', async () => {
  const agent = await registerAgent('glob-head');
  const held = await request('POST','/reservations',{token:agent.token,body:{globs:['src/wfg369-glob/**']}});
  assert.equal(held.status,201,held.raw);
  const piece = await request('POST','/locks',{token:agent.token,body:{paths:['src/wfg369-glob/one.ts']}});
  assert.equal(piece.status,201,piece.raw);
  const current = (await request('GET','/reservations')).json.reservations.find(row=>row.id===held.json.reservation.id);
  assert.deepEqual(current.globs,['src/wfg369-glob/**']);
  const full = await request('POST','/locks',{token:agent.token,body:{globs:['src/wfg369-glob/**']}});
  assert.equal(full.status,201,full.raw);
  assert.ok(!(await request('GET','/reservations')).json.reservations.some(row=>row.id===current.id));
  await request('DELETE','/locks/'+piece.json.lock.id,{token:agent.token});
  await request('DELETE','/locks/'+full.json.lock.id,{token:agent.token});
});
