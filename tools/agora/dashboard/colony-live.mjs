/**
 * @file Read-only Agora binding for the colony map.
 *
 * WHAT THIS IS
 * A pure derivation layer plus a small fetch/EventSource client. It reads the
 * daemon's existing `GET /tasks`, `/agents`, `/locks` and the `/events` stream,
 * and turns them into "work markers" the renderer can draw. It never posts,
 * claims, locks, unlocks or edits anything.
 *
 * THE THREE HONESTY RULES (each is covered by colony.test.mjs)
 * 1. A marker requires a CLAIM on a task record held by an agent on the live
 *    roster. Presence alone places nothing: an idle online agent is not work.
 * 2. A location requires a RECORDED file - the task's deliverable, its retrace
 *    files, or a lock its holder actually holds. No match means the task is
 *    drawn at the hub as unrouted, never guessed into a subsystem room.
 * 3. A status requires RECORDED fields - task state, claimant roster row,
 *    timestamps. A heartbeat proves liveness only; it never means editing.
 *
 * LOOKING AT THE REAL BOARD (2026-12-07): it carries ~160 tasks, most of them
 * long-finished backlog, and a handful of agents. So the map is not "one marker
 * per task": unclaimed backlog is a count, and the map draws only work somebody
 * is actually holding.
 */
import { PLATES } from './colony-data.mjs';

/** Endpoints this module is allowed to touch. Read-only by construction. */
export const LIVE_SOURCE = Object.freeze({
  endpoints: ['/tasks', '/agents', '/locks', '/events'],
  /** The board's own deep link for a task, used verbatim in the inspector. */
  boardTaskUrl: (taskId) => `/?task=${encodeURIComponent(taskId)}`,
});

/**
 * The daemon's own address.
 *
 * The page is normally served BY the daemon, so its feed is same-origin and no
 * origin is needed. This constant matters in exactly one situation: the page was
 * opened from another static host (see hostModeFor), and the reader still needs
 * to be told where the real board lives.
 */
export const AGORA_DAEMON_ORIGIN = 'http://127.0.0.1:4319';

/**
 * Which host is drawing this page, and therefore where its feed lives.
 *
 * WHY THIS EXISTS
 * The colony page is served by the same daemon it monitors, so when that daemon
 * is down the page cannot load either - the reader sees nothing at all, not an
 * Offline state. The same files are also reachable from the checkout's already
 * running static dev server, but that copy must never pretend to be live: the
 * daemon sends no CORS header, so a foreign origin cannot read /tasks at all.
 * This pure function decides which of the two situations a page is in, so the
 * renderer can say it plainly instead of guessing.
 */
export function hostModeFor(location, params = new URLSearchParams()) {
  const override = params.get('daemon');
  if (override) {
    return {
      mode: 'static',
      origin: override.replace(/\/+$/, ''),
      why: '?daemon= named an explicit Agora origin',
    };
  }
  if (!location || location.protocol === 'file:') {
    return {
      mode: 'static',
      origin: AGORA_DAEMON_ORIGIN,
      why: 'opened from disk, so there is no same-origin feed',
    };
  }
  if (location.port === '4319') {
    return { mode: 'daemon', origin: '', why: 'served by the Agora daemon itself' };
  }
  return {
    mode: 'static',
    origin: AGORA_DAEMON_ORIGIN,
    why: `served by ${location.origin}, which is not the daemon`,
  };
}

/**
 * Does the daemon at this origin answer at all?
 *
 * A plain fetch cannot tell "down" from "up but unreadable": the daemon sends no
 * CORS header, so a foreign origin gets the same TypeError either way. A
 * `no-cors` GET is answered opaquely whenever the socket answers, which is exactly
 * the distinction the page needs to state out loud. It reads one of the four
 * documented endpoints, receives no body back, and writes nothing.
 */
export async function probeDaemon(origin, fetchImpl = globalThis.fetch) {
  try {
    await fetchImpl(`${origin}/tasks`, { mode: 'no-cors', cache: 'no-store' });
    return { answers: true, error: '' };
  } catch (error) {
    return { answers: false, error: error && error.message ? error.message : String(error) };
  }
}

/**
 * Display thresholds. These are the map's own reading of the record, not the
 * daemon's internal TTLs, and every one of them is stated in the UI when used.
 */
export const LIVE_THRESHOLDS = Object.freeze({
  presenceMs: 3 * 60 * 1000, // a claimant unseen for longer is drawn stale
  activityMs: 15 * 60 * 1000, // a claimed task with no record change for longer is "claimed", not in progress
  snapshotMs: 60 * 1000, // a snapshot older than this is labelled as such
});

/** "just now" / "4m ago" / "3h ago" - used by the panel and by tests. */
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  if (ms < 45_000) return 'just now';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** A duration for "for how long" phrasing: "1h", "12m", "under a minute". */
export function formatSpan(ms) {
  if (!Number.isFinite(ms) || ms < 45_000) return 'under a minute';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** Files a task record itself names. Nothing is inferred from other tasks. */
export function taskFiles(task) {
  const files = new Set();
  const add = (value) => {
    if (typeof value === 'string' && value.trim()) files.add(value.trim());
  };
  add(task.deliverable);
  for (const file of task.retraceFiles || []) add(file);
  return [...files];
}

const ROOM_INDEX = new WeakMap();

function indexRooms(plates) {
  let index = ROOM_INDEX.get(plates);
  if (index) return index;
  index = new Map();
  for (const plate of plates) {
    for (const building of plate.buildings) {
      for (const room of building.rooms) {
        for (const file of room.files) {
          const list = index.get(file) || [];
          list.push({ plateId: plate.id, buildingId: building.id, roomId: room.id });
          index.set(file, list);
        }
      }
    }
  }
  ROOM_INDEX.set(plates, index);
  return index;
}

/**
 * Map recorded file evidence onto a room. Ties are reported as ambiguous rather
 * than resolved by guesswork - that is the "stop at the nearest known level"
 * rule: an ambiguous task is shown at the hub, not dropped into a room.
 */
export function locateWork(files, { plates = PLATES, lockPaths = [] } = {}) {
  const index = indexRooms(plates);
  const score = new Map();
  const matched = [];

  const consider = (file, source) => {
    for (const hit of index.get(file) || []) {
      score.set(hit.roomId, (score.get(hit.roomId) || 0) + 1);
      matched.push({ file, source, ...hit });
    }
  };

  for (const file of files) consider(file, 'task file');
  if (!matched.length) for (const file of lockPaths) consider(file, 'held lock');

  if (!matched.length) {
    return {
      placed: false,
      why: 'no recorded file in this task names a room',
    };
  }

  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]);
  const best = ranked[0][1];
  const winners = ranked.filter((entry) => entry[1] === best).map(([roomId]) => roomId);
  if (winners.length > 1) {
    return {
      placed: false,
      ambiguous: winners,
      why: `ambiguous: ${winners.join(' and ')} both reference recorded files`,
    };
  }

  const hit = matched.find((candidate) => candidate.roomId === winners[0]);
  return {
    placed: true,
    plateId: hit.plateId,
    buildingId: hit.buildingId,
    roomId: hit.roomId,
    matched,
    why: `${hit.source} ${hit.file} is a reference of this room`,
  };
}

/**
 * Derive the drawn status of one task. Order matters: a blocked dependency is
 * reported before liveness, because a blocked task is blocked even while its
 * holder is perfectly healthy.
 */
export function workStateFor(task, { agents, now = Date.now(), thresholds = LIVE_THRESHOLDS } = {}) {
  if (task.state === 'blocked') {
    const deps = Array.isArray(task.deps) ? task.deps.length : 0;
    return {
      state: 'blocked',
      why: deps ? `task record is blocked by ${deps} dependenc${deps === 1 ? 'y' : 'ies'}` : 'task record is blocked',
    };
  }
  if (!task.claimedBy) return { state: 'waiting', why: 'no claim on the task record' };

  const holder = agents.get(task.claimedBy);
  if (!holder) {
    return { state: 'stale', why: 'claimant is no longer on the live roster' };
  }
  const seen = Math.max(holder.lastSeen || 0, holder.lastMeaningfulAt || 0);
  if (seen && now - seen > thresholds.presenceMs) {
    return { state: 'stale', why: `claimant last seen ${formatAge(now - seen)}` };
  }
  if (holder.status && holder.status !== 'online') {
    return { state: 'stale', why: `claimant presence is ${holder.status}` };
  }

  // Create and claim are NOT progress: they are the two things that must not
  // light up as "in progress". Only an attributable, post-claim checkpoint or a
  // recorded move to in_progress counts, and it has to be recent.
  const progress = progressFor(task, { agents });
  if (task.state === 'in_progress') {
    if (!progress) {
      return { state: 'claimed', why: 'record says in_progress but no attributable progress is recorded' };
    }
    // The record says in progress and there is attributable evidence for it, so
    // the map says in progress too. If that evidence is old the row says so - it
    // does not overrule the record, and it never invents fresher work.
    const quiet = now - progress.at > thresholds.activityMs;
    return {
      state: 'in-progress',
      why: quiet
        ? `${progress.source} ${formatAge(now - progress.at)} - no progress recorded since`
        : `${progress.source} ${formatAge(now - progress.at)}`,
    };
  }
  return { state: 'claimed', why: 'claim is recorded; no progress entry yet' };
}

/**
 * The latest attributable PROGRESS evidence on a task, with where it came from.
 *
 * Rules, all deliberate:
 * - `updatedAt` is NOT evidence: it moves on the claim, on a note, on anything.
 * - A heartbeat is NOT evidence; it is not even on the task.
 * - `created` and `claimed` are not progress.
 * - A checkpoint counts only when it is post-claim AND its `by` is the current
 *   claimant, so a bystander's note cannot claim someone else's progress.
 * The returned `source` is printed in the UI, so the reader can see why.
 */
export function progressFor(task, { agents } = {}) {
  const claimedAt = (task.history || []).find((entry) => entry.action === 'claimed')?.at || 0;
  const handle = (id) => agents?.get?.(id)?.handle || (id === task.claimedBy ? 'the claimant' : 'another agent');
  let best = null;

  const consider = (at, source, by) => {
    if (!Number.isFinite(at) || at <= 0) return;
    if (!by || (task.claimedBy && by !== task.claimedBy)) return; // attributable to the holder
    if (claimedAt && at <= claimedAt) return; // strictly after the claim
    if (!best || at > best.at) best = { at, source, by }; 
  };

  const checkpoint = task.checkpoint;
  if (checkpoint) consider(checkpoint.at, `checkpoint by ${handle(checkpoint.by)}`, checkpoint.by);

  for (const entry of task.history || []) {
    if (entry.action === 'checkpoint') consider(entry.at, `checkpoint by ${handle(entry.by)}`, entry.by);
    else if (entry.action === 'state' && entry.state === 'in_progress') {
      consider(entry.at, `move to in progress by ${handle(entry.by)}`, entry.by);
    }
  }

  return best;
}

/**
 * A live claim event may drive the courier ONLY when it is genuinely new to an
 * already-connected session. Snapshot sync, ring backfill, duplicates and events
 * that predate this session are all refused here, before any animation.
 */
export function claimTransitionFor(event, { connectedAt = 0, seen = new Set(), now = Date.now() } = {}) {
  if (!event || event.type !== 'task.claim') return null;
  if (!event.taskId) return null;
  if (event.replayed) return null; // ring replay = backfill, not an observation
  if (!Number.isFinite(event.ts) || event.ts <= connectedAt) return null; // predates this session
  if (event.ts > now + 60_000) return null; // absurd future stamp: refuse rather than trust
  if (seen.has(event.seq)) return null; // duplicate frame
  return {
    taskId: event.taskId,
    agentId: event.agentId || '',
    seq: event.seq,
    at: event.ts,
    why: 'fresh task.claim event received while connected',
  };
}

/**
 * Can this claim be animated, or must it stay a marker?
 * Animating requires a mapped task, an authored route, and a live (not stale or
 * blocked) claim. Everything else is an explicit refusal with a readable reason.
 */
export function courierRunFor(row, routes = {}) {
  if (!row) return { animate: false, why: 'the claim is not on the live roster' };
  if (row.state === 'stale' || row.state === 'blocked') {
    return { animate: false, why: `state ${row.state} does not animate` };
  }
  if (!row.placed) return { animate: false, why: 'unrouted: no recorded file names a room' };
  const route = routes[row.roomId];
  if (!route) return { animate: false, why: `no authored route to ${row.roomId}; marker only` };
  return { animate: true, route, roomId: row.roomId };
}

/** Latest recorded change on a task: its own update stamp or its history. */
export function activityTime(task) {
  let at = Number(task.updatedAt) || 0;
  for (const entry of task.history || []) {
    if (Number(entry.at) > at) at = Number(entry.at);
  }
  return at;
}

function countStates(tasks, counts) {
  for (const task of tasks) {
    if (task.state === 'open') counts.open += 1;
    else if (task.state === 'blocked') counts.blocked += 1;
    else if (task.state === 'done') counts.done += 1;
    else if (task.state === 'claimed' || task.state === 'in_progress') counts.claimed += 1;
  }
}

/**
 * The whole board, derived in one pass. `work` is what the map may draw; every
 * row states why it is where it is.
 */
export function deriveBoard(snapshot, { now = Date.now(), plates = PLATES, thresholds = LIVE_THRESHOLDS } = {}) {
  const agents = new Map((snapshot.agents || []).map((agent) => [agent.id, agent]));
  const locks = snapshot.locks || [];
  const tasks = snapshot.tasks || [];
  const counts = { total: tasks.length, open: 0, blocked: 0, done: 0, claimed: 0, held: 0, placed: 0, unrouted: 0, orphaned: 0 };
  countStates(tasks, counts);

  const work = [];
  for (const task of tasks) {
    if (!task.claimedBy) continue;
    const holder = agents.get(task.claimedBy);
    const status = workStateFor(task, { agents, now, thresholds });
    const taskLockPaths = locks
      .filter((lock) => lock.agentId === task.claimedBy)
      .flatMap((lock) => lock.paths || []);
    const location = locateWork(taskFiles(task), { plates, lockPaths: taskLockPaths });

    // A claim whose holder left the roster is real evidence, but drawing every
    // historical orphan would bury today's work. They are counted instead of
    // drawn: no agent is holding them now.
    if (!holder) {
      counts.orphaned += 1;
      continue;
    }
    counts.held += 1;

    if (location.placed) counts.placed += 1;
    else counts.unrouted += 1;

    work.push({
      taskId: task.id,
      title: task.title,
      priority: task.priority || 0,
      category: task.category || '',
      campaignId: task.campaignId || '',
      state: status.state,
      statusWhy: status.why,
      plateId: location.placed ? location.plateId : 'hub',
      buildingId: location.placed ? location.buildingId : 'handoff-depot',
      roomId: location.placed ? location.roomId : 'claim-gate',
      placed: location.placed,
      locationWhy: location.why,
      holder: { handle: holder.handle || task.claimedBy, status: holder.status || 'unknown', lastSeen: holder.lastSeen || 0 },
      updatedAt: activityTime(task),
      sourceUrl: LIVE_SOURCE.boardTaskUrl(task.id),
      files: taskFiles(task),
      lockCount: locks.filter((lock) => lock.agentId === task.claimedBy).length,
    });
  }

  // A room with two claims gets two markers; order by id so a snapshot always
  // renders them in the same slots.
  work.sort((a, b) => (a.roomId === b.roomId ? a.taskId.localeCompare(b.taskId) : 0));

  const recorded = tasks
    .map((task) => recordedHandoffFor(task, { plates }))
    .filter(Boolean)
    .sort((a, b) => b.deliveredAt - a.deliveredAt);

  return {
    at: snapshot.at || now,
    work,
    counts,
    recorded,
    agents: [...agents.values()].map((agent) => ({
      handle: agent.handle,
      status: agent.status || 'unknown',
      lastSeen: agent.lastSeen || 0,
      note: agent.note || '',
    })),
  };
}

/**
 * A real, recorded handoff: every step below is an entry the task's own history
 * actually contains, with its own timestamp. Nothing is synthesized; if the
 * record is missing a step, the handoff is not offered.
 */
export function recordedHandoffFor(task, { plates = PLATES } = {}) {
  if (task.state !== 'done') return null;
  const history = (task.history || []).filter((entry) => Number.isFinite(entry.at));
  const filed = history.find((entry) => entry.action === 'created');
  const claimed = history.find((entry) => entry.action === 'claimed');
  const delivered = [...history].reverse().find((entry) => entry.action === 'state' && entry.state === 'done');
  if (!filed || !claimed || !delivered) return null;

  const location = locateWork(taskFiles(task), { plates });
  if (!location.placed) return null;

  return {
    taskId: task.id,
    title: task.title,
    label: 'Recorded',
    deliveredAt: delivered.at,
    steps: [
      { at: filed.at, kind: 'filed', note: 'Filed on the board', plateId: 'hub', roomId: 'intake-desk' },
      { at: claimed.at, kind: 'claimed', note: 'Claimed', plateId: 'hub', roomId: 'claim-gate' },
      {
        at: delivered.at,
        kind: 'delivered',
        note: `Recorded done, matching ${location.why}`,
        plateId: location.plateId,
        roomId: location.roomId,
      },
    ],
    caveat: 'Steps and times are the task record itself. Travel between them is a visual link, not recorded movement.',
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/** Fetch the three read-only snapshots in parallel. */
export async function fetchSnapshot(base = '', fetchImpl = globalThis.fetch) {
  const read = async (path) => {
    const response = await fetchImpl(`${base}${path}`, { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`${path} -> ${response.status}`);
    return response.json();
  };
  const [tasks, agents, locks] = await Promise.all([read('/tasks'), read('/agents'), read('/locks')]);
  return { at: Date.now(), tasks: tasks.tasks || [], agents: agents.agents || [], locks: locks.locks || [] };
}
