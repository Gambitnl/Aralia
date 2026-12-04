// One daemon-owned record of declared server ownership and shared browser use.
// Process/HTTP evidence is reported separately: neither Presence nor a listening
// socket proves that a browser has adopted source or that a save is disposable.
const clone = (value) => structuredClone(value);
const HARNESSES = ['Codex Desktop', 'Codex CLI', 'Claude', 'Gemini', 'other', 'unknown'];
const fail = (error, status = 400) => ({ ok: false, error, status });
function text(value, name, limit = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`${name} must be nonempty text (maximum ${limit} characters)`);
  return value.trim();
}
function choice(value, name, allowed) {
  if (!allowed.includes(value)) throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  return value;
}
function location(input) {
  const url = new URL(text(input.url, 'url'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('url must be an HTTP(S) origin/base path, without credentials, query or fragment');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return { machine: text(input.machine, 'machine'), url: url.href, origin: url.origin, basePath: url.pathname };
}
function serverDeclaration(input) {
  const pid = input.pid ?? null;
  if (pid !== null && (!Number.isSafeInteger(pid) || pid < 1)) throw new Error('pid must be a positive integer or null');
  const processStartedAt = input.processStartedAt == null ? null : text(input.processStartedAt, 'processStartedAt', 200);
  if (pid !== null && !processStartedAt) throw new Error('a PID requires its process-start identity; otherwise leave both unknown');
  if (pid === null && processStartedAt !== null) throw new Error('processStartedAt requires a PID');
  return {
    pid, processStartedAt,
    mode: choice(input.mode ?? 'unknown', 'mode', ['HMR', 'no-watch', 'other', 'unknown']),
    sourceCut: text(input.sourceCut ?? 'unknown', 'sourceCut'),
    purpose: text(input.purpose, 'purpose'), repo: text(input.repo, 'repo'),
  };
}
function identity(agent) {
  return { id: agent.id, handle: agent.handle, sessionId: agent.sessionId || 'unknown', model: agent.model || 'unknown' };
}
function useDeclaration(input, agent, state) {
  const taskIds = input.taskIds ?? [];
  if (!Array.isArray(taskIds) || taskIds.length > 20 || taskIds.some(id => typeof id !== 'string' || !state.tasks.has(id))) throw new Error('taskIds must name existing canonical task IDs (maximum 20)');
  return {
    agent: identity(agent), taskIds: [...new Set(taskIds)],
    harness: choice(input.harness ?? 'unknown', 'harness', HARNESSES),
    browserLabel: text(input.browserLabel ?? 'unknown', 'browserLabel', 200),
    saveLane: text(input.saveLane ?? 'unknown', 'saveLane', 200),
    protection: choice(input.protection ?? 'unknown', 'protection', ['protected', 'disposable', 'unknown']),
    refreshPermission: choice(input.refreshPermission ?? 'unknown', 'refreshPermission', ['ask', 'allowed', 'forbidden', 'unknown']),
    handoff: choice(input.handoff ?? 'unknown', 'handoff', ['pending', 'held', 'released', 'unknown']),
    loadedSource: text(input.loadedSource ?? 'unknown', 'loadedSource'),
    note: text(input.note ?? 'No additional declaration', 'note'),
  };
}

export function createEnvironmentRegistry({ state, emit, now, randomId }) {
  const record = (row, agent, action) => {
    row.updatedAt = now();
    row.history.push({ at: row.updatedAt, action, reporter: identity(agent), revision: row.revision, pid: row.pid, processStartedAt: row.processStartedAt, sourceCut: row.sourceCut, use: clone(row.uses.find(use => use.agent.id === agent.id && use.updatedAt === row.updatedAt) ?? null) });
    emit('environment.put', { environment: row });
    return { ok: true, environment: clone(row) };
  };
  function mutate(agentId, action, input = {}) {
    const agent = state.agents.get(agentId);
    if (!agent) return fail('live registered agent required', 401);
    try {
      if (action === 'register') {
        const row = {
          id: randomId(), ...location(input), ...serverDeclaration(input),
          owner: input.ownership === 'unverified' ? null : identity(agent),
          ownerHarness: choice(input.harness ?? 'unknown', 'harness', HARNESSES),
          declaredBy: identity(agent), revision: 1, createdAt: now(), uses: [], observations: [], history: [],
          releasedAt: null, ownerConfirmedAt: now(),
        };
        if (!['owner', 'unverified'].includes(input.ownership)) return fail('ownership must explicitly be owner or unverified; using a server is not owning it');
        return record(row, agent, 'registered');
      }
      const stored = state.environments.get(input.id);
      if (!stored) return fail('environment not found', 404);
      const row = clone(stored);
      if (action === 'use') {
        if (row.releasedAt) return fail('server ownership was released; coordinate a new declaration before starting another use', 409);
        const declaration = useDeclaration(input, agent, state);
        const previous = row.uses.find(use => use.agent.id === agentId && !use.releasedAt);
        if (previous) return fail('active use already exists; use update-use', 409);
        row.uses.push({ ...declaration, id: randomId(), updatedAt: now(), releasedAt: null });
      } else if (action === 'update-use' || action === 'release-use') {
        const use = row.uses.find(use => use.agent.id === agentId && !use.releasedAt);
        if (!use) return fail('no active use belonging to this agent', 409);
        if (action === 'release-use') { use.releasedAt = now(); use.updatedAt = now(); }
        else Object.assign(use, useDeclaration({ ...use, ...input }, agent, state), { updatedAt: now() });
      } else if (action === 'update-server' || action === 'release-server') {
        if (row.owner?.id !== agentId) return fail('only the declared server owner may change its declaration', 403);
        if (row.releasedAt) return fail('server ownership already released; register a new declaration', 409);
        if (action === 'release-server') row.releasedAt = now();
        else {
          const next = serverDeclaration({ ...row, ...input });
          // A new process identity starts a new revision. Historical process
          // evidence remains readable and cannot qualify the replacement.
          if (next.pid !== row.pid || next.processStartedAt !== row.processStartedAt || next.sourceCut !== row.sourceCut) row.revision++;
          Object.assign(row, next, { ownerConfirmedAt: now(), ownerHarness: choice(input.harness ?? row.ownerHarness, 'harness', HARNESSES) });
        }
      } else if (action === 'observe') {
        const kind = choice(input.kind, 'kind', ['process', 'HTTP', 'source']);
        const result = choice(input.result, 'result', ['present', 'absent', 'matching', 'different', 'unknown']);
        row.observations.push({ kind, result, evidence: text(input.evidence, 'evidence'), at: now(), reporter: identity(agent), revision: row.revision, pid: row.pid, processStartedAt: row.processStartedAt });
      } else return fail('unknown environment action');
      return record(row, agent, action);
    } catch (error) { return fail(error.message); }
  }
  function list() { return projectEnvironments([...state.environments.values()], state.agents, state.tasks, now()); }
  return { mutate, list };
}

// Freshness is derived from Presence, never written as a guessed process state.
// Even a live Presence row needs a recent environment declaration to be current.
export function projectEnvironments(rows, agents, tasks, time) {
  const freshness = (agentId, at) => {
    const agent = agents.get(agentId);
    if (!agent) return 'stale (agent retired or unavailable)';
    const seen = agent.lastMeaningfulAt ?? agent.lastSeen ?? agent.registeredAt ?? 0;
    return time - Math.min(at, seen) > 30 * 60 * 1000 ? 'stale (confirmation needed)' : 'declared (not process proof)';
  };
  return rows.map(value => {
    const row = clone(value);
    row.ownerFreshness = row.releasedAt ? 'released (process state unknown)' : row.owner ? freshness(row.owner.id, row.ownerConfirmedAt) : 'unknown owner';
    // Same machine/port aliases may be competing listeners (including wildcard
    // binds). Flag them for verification without merging browser storage origins.
    const port = url => new URL(url).port || (new URL(url).protocol === 'https:' ? '443' : '80');
    row.conflicts = rows.filter(other => other.id !== row.id && !other.releasedAt && !row.releasedAt && other.machine === row.machine && port(other.url) === port(row.url)).map(other => other.id);
    row.uses = row.uses.map(use => ({ ...use, freshness: use.releasedAt ? 'released' : freshness(use.agent.id, use.updatedAt), tasks: use.taskIds.map(id => {
      const task = tasks.get(id);
      return { id, title: task?.title ?? 'Unavailable task', state: task?.state ?? 'unknown', campaignId: task?.campaignId ?? null };
    }) }));
    row.observations = row.observations.map(observation => ({ ...observation, currentRevision: observation.revision === row.revision, ageMs: Math.max(0, time - observation.at) }));
    return row;
  });
}
