#!/usr/bin/env node
// lockGuard.mjs — advisory-lock self-check for file-writing planmap tools.
// Born from the 2026-07-14 incident: a failed `client.mjs lock` did not stop a
// chained write, so a tool edited a file another agent had locked. Locks are
// advisory by design; this makes the WRITING TOOLS enforce them client-side.
// Legacy advisory observations remain readable, but are not edit permission.
// Writing tools authenticate current ownership and recheck their exact lease;
// an offline board, a public lock id or an override cannot grant a write.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoveryLockOverlaps } from './lockSnapshots.mjs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const globToRe = (g) => new RegExp('^' + norm(g).split('*').map(escapeRe).join('[^]*') + '$');

// Same file-naming scheme as client.mjs identityPath(): AGORA_DIR override,
// AGORA_AGENT_ID scopes the file per concurrent agent. Must stay in step.
function identityAgentId(env = process.env) {
  const dir = env.AGORA_DIR || path.join(repo, '.agent', 'agora');
  const key = typeof env.AGORA_AGENT_ID === 'string' && env.AGORA_AGENT_ID.trim()
    ? env.AGORA_AGENT_ID.trim().replace(/[^A-Za-z0-9._-]/g, '_')
    : '';
  const file = path.join(dir, key ? `client-identity.${key}.json` : 'client-identity.json');
  try {
    const all = JSON.parse(fs.readFileSync(file, 'utf8'));
    // client.mjs keys the file by daemon URL ({ "http://localhost:4319": { agentId, ... } }).
    // PM-G1 (2026-09-13): reading a top-level agentId always yielded null, so the guard
    // refused the caller's OWN lock. Prefer the entry for the configured daemon URL,
    // fall back to the only/first keyed entry, and still accept a flat legacy file.
    if (all && typeof all === 'object') {
      if (typeof all.agentId === 'string') return all.agentId;
      const base = (env.AGORA_URL || 'http://localhost:4319').replace(/\/+$/, '');
      const entry = all[base] || Object.values(all).find((v) => v && typeof v === 'object' && typeof v.agentId === 'string');
      if (entry && typeof entry.agentId === 'string') return entry.agentId;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Legacy advisory observation only, NOT a write-authority check:
 * no live lock covers the file, the caller's stored identity holds the lock,
 * or the daemon is unreachable. -> { ok: false, holderAgentId, lockReason,
 * lockId } when another agent holds it.
 */
export async function checkAgoraLock(file, {
  baseUrl = process.env.AGORA_URL || 'http://localhost:4319',
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const target = norm(file);
  let body;
  try {
    const res = await fetchImpl(`${baseUrl}/locks`);
    body = await res.json();
  } catch {
    return { ok: true, reason: 'daemon-unreachable' };
  }
  const locks = body.locks ?? [];
  const covering = locks.find((l) =>
    (l.paths ?? []).some((p) => norm(p) === target) ||
    (l.globs ?? []).some((g) => globToRe(g).test(target)));
  if (!covering) return { ok: true, reason: 'unlocked' };
  const mine = identityAgentId(env);
  if (mine && covering.agentId === mine) return { ok: true, reason: 'held-by-me' };
  // Retain the old advisory hint for compatibility. Lock IDs are public, so
  // this hint is deliberately never used by the strict writing guard below.
  const heldId = typeof env.AGORA_HELD_LOCK === 'string' ? env.AGORA_HELD_LOCK.trim() : '';
  if (heldId && covering.id === heldId) return { ok: true, reason: 'held-lock-id' };
  return {
    ok: false,
    holderAgentId: covering.agentId,
    lockReason: covering.reason ?? '',
    lockId: covering.id,
    identityRead: mine,
  };
}

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const refused = message => Object.assign(new Error(message), { code: 'AGORA_OWNED_LEASE_REQUIRED' });

function exactFile(file, root) {
  if (typeof file !== 'string' || !file || file.length > 4096 || /[\x00-\x1f*?\[\]{}]/.test(file)) throw refused('name one exact existing file');
  const target = path.resolve(root, file.replace(/\\/g, '/'));
  let cursor = path.parse(target).root;
  for (const part of target.slice(cursor.length).split(path.sep)) {
    if (!part || /[. ]$/.test(part) || part.includes(':') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) throw refused('unsupported file alias');
    cursor = path.join(cursor, part);
    if (fs.lstatSync(cursor).isSymbolicLink()) throw refused('symlink/junction write paths need separate owner review');
  }
  const stat = fs.lstatSync(target);
  if (!stat.isFile() || stat.nlink !== 1) throw refused('write target must be a regular single-link file');
  return target;
}

async function boundedJson(url, token, fetchImpl, timeoutMs) {
  const controller = new AbortController(); let timer;
  const operation = async () => {
    const response = await fetchImpl(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, redirect: 'error' });
    if (response.status !== 200 || !response.body) throw refused('ownership read failed: HTTP ' + response.status);
    const chunks = []; let total = 0;
    for await (const chunk of response.body) { total += chunk.length; if (total > 1024 * 1024) throw refused('ownership response exceeds 1 MiB'); chunks.push(Buffer.from(chunk)); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  try {
    return await Promise.race([operation(), new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(refused('ownership read timed out')); }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); controller.abort(); }
}

/** Fresh declared authority for one file, not a physical lock or cached grant.
 * Call again with expectedLease before each write/retry. GET-only checks never
 * acquire, renew, release, recover, or announce successful work. */
export async function assertOwnedAgoraLock(file, options = {}) {
  const env = options.env || process.env, root = path.resolve(options.repoRoot || repo);
  const base = String(options.baseUrl || env.AGORA_URL || 'http://localhost:4319').replace(/\/+$/, '');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw refused('need the exact configured daemon origin');
  const key = typeof env.AGORA_AGENT_ID === 'string' ? env.AGORA_AGENT_ID.trim().replace(/[^A-Za-z0-9._-]/g, '_') : '';
  if (!key && !env.AGORA_DIR) throw refused('set the same AGORA_AGENT_ID scope used to register');
  const identityFile = path.join(env.AGORA_DIR || path.join(root, '.agent', 'agora'), key ? `client-identity.${key}.json` : 'client-identity.json');
  if (fs.statSync(identityFile).size > 64 * 1024) throw refused('identity file exceeds its checked size limit');
  const all = JSON.parse(fs.readFileSync(identityFile, 'utf8')), saved = all[base];
  const sessionId = options.sessionId || env.AGORA_SESSION_ID || env.CODEX_THREAD_ID;
  if (!uuid(saved?.agentId) || typeof saved.token !== 'string' || !saved.token || typeof sessionId !== 'string' || !sessionId || saved.sessionId !== sessionId) throw refused('stored identity and declared current session must agree for this exact origin');
  const target = exactFile(file, root), timeoutMs = options.timeoutMs ?? 3000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3000) throw refused('ownership timeout must be within 1..3000 ms');
  const fetchImpl = options.fetchImpl || fetch;
  const auth = await boundedJson(base + '/agents/me', saved.token, fetchImpl, timeoutMs);
  if (auth.agent?.id !== saved.agentId || auth.agent?.sessionId !== sessionId) throw refused('authenticated agent/session changed');
  const response = await boundedJson(base + '/locks', saved.token, fetchImpl, timeoutMs);
  if (!Array.isArray(response.locks) || response.locks.length > 1024) throw refused('live lock list unavailable or oversized');
  const now = (options.now || Date.now)(), own = []; let tokens = 0;
  for (const lock of response.locks) {
    if (!uuid(lock?.id) || !uuid(lock.agentId) || !Number.isFinite(lock.expiresAt) || !Array.isArray(lock.paths) || !Array.isArray(lock.globs)) throw refused('live lock record is malformed');
    tokens += lock.paths.length + lock.globs.length;
    if (tokens > 4096 || [...lock.paths, ...lock.globs].some(p => typeof p !== 'string' || !p || p.length > 4096 || /[\x00-\x1f]/.test(p))) throw refused('live lock scope is malformed or oversized');
    if (lock.expiresAt <= now) continue;
    const scopes = { paths: lock.paths.map(p => path.resolve(root, p.replace(/\\/g, '/'))), globs: lock.globs.map(p => path.resolve(root, p.replace(/\\/g, '/'))) };
    if (lock.agentId !== saved.agentId && recoveryLockOverlaps({ repoRoot: path.parse(target).root, file: target, lock: scopes })) throw refused('another agent holds overlapping scope: ' + lock.id);
    if (lock.agentId === saved.agentId && scopes.paths.some(p => samePath(p, target))) own.push(lock);
  }
  if (own.length !== 1) throw refused('one unique exact owned file lease is required; an unlocked file is not permission');
  const lock = own[0];
  if (!Number.isFinite(lock.createdAt) || lock.expiresAt - now < 10000) throw refused('owned lease needs at least 10 seconds of remaining time');
  const lease = { target, agentId: saved.agentId, sessionId, lockId: lock.id, createdAt: lock.createdAt, expiresAt: lock.expiresAt };
  if (options.expectedLease && ['target', 'agentId', 'sessionId', 'lockId', 'createdAt'].some(k => lease[k] !== options.expectedLease[k])) throw refused('the original file grant changed; re-read ownership and current bytes');
  exactFile(target, root);
  return Object.freeze(lease);
}

/** CLI refusal exits nonzero; throw mode lets a caller clean its own stage.
 * The legacy force argument is accepted only for syntax compatibility: it is
 * never authority to bypass authentication, overlap, session or lease checks. */
export async function guardWriteOrDie(file, { toolName = 'planmap tool', force: _force = false, exitOnRefusal = true, ...opts } = {}) {
  try { return await assertOwnedAgoraLock(file, opts); }
  catch (error) {
    const message = `${toolName}: REFUSING to write ${file}: ${error.message}\n  Acquire and inspect your exact file lock separately. Keep AGORA_AGENT_ID and the current AGORA_SESSION_ID (or CODEX_THREAD_ID) consistent with registration. Public lock IDs and --force-no-lock do not grant writes.`;
    if (!exitOnRefusal) throw refused(message);
    console.error(message); process.exit(2);
  }
}

/** Private candidates are not edit permission. Keep the observed original
 * beside the candidate for an uncertain write; never delete a sibling's .tmp.
 * A separate rename payload preserves the candidate after rename succeeds.
 * Only the caller's exact files and then its empty directory are cleaned. */
export function createGuardedStage(file, before, after, { repoRoot = repo } = {}) {
  const root = path.resolve(repoRoot), target = path.resolve(file), relative = path.relative(root, target);
  const insideRepo = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  const base = insideRepo ? path.join(root, '.agent', 'agora', 'planmap-staging') : os.tmpdir();
  const buffers = [Buffer.from(before), Buffer.from(after)];
  if (buffers.some(b => b.length > 8 * 1024 * 1024)) throw refused('PlanMap staging is limited to 8 MiB per observed/candidate file');
  if (insideRepo) {
    execFileSync('git', ['-c', 'core.fsmonitor=false', 'check-ignore', '--quiet', '--no-index', '.agent/agora/planmap-staging/probe'], { cwd: root, timeout: 3000, stdio: 'ignore', windowsHide: true });
  }
  let cursor = path.parse(base).root;
  for (const part of base.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw refused('staging parents cannot be symlinks/junctions');
  }
  fs.mkdirSync(base, { recursive: true });
  const space = fs.statfsSync(base, { bigint: true });
  if (space.bavail * space.bsize < BigInt(buffers[0].length + 2 * buffers[1].length + 16 * 1024 * 1024)) throw refused('insufficient checked disk headroom for bounded staging');
  const directory = fs.mkdtempSync(path.join(base, 'agora-planmap-'));
  const baseline = path.join(directory, 'before.bin'), candidate = path.join(directory, 'candidate.json');
  const payload = path.join(directory, 'payload.json');
  let retained = false;
  const cleanup = () => {
    if (retained) return;
    if (path.dirname(directory) !== base || fs.realpathSync(directory) !== directory) throw refused('staging identity changed; retained for review');
    for (const name of [baseline, candidate, payload]) {
      if (!fs.existsSync(name)) continue;
      const stat = fs.lstatSync(name); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw refused('staging file identity changed; retained for review');
      fs.unlinkSync(name);
    }
    fs.rmdirSync(directory);
  };
  try {
    fs.writeFileSync(baseline, buffers[0], { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(candidate, buffers[1], { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(payload, buffers[1], { flag: 'wx', mode: 0o600 });
    if (!fs.readFileSync(baseline).equals(buffers[0]) || !fs.readFileSync(candidate).equals(buffers[1]) || !fs.readFileSync(payload).equals(buffers[1])) throw refused('staging did not read back identically');
  } catch (error) { cleanup(); throw error; }
  return { file: payload, candidate, baseline, directory, cleanup, retain() { retained = true; } };
}
