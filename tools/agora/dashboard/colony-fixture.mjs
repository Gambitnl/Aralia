/**
 * @file An ISOLATED, labelled test double for the live-claim animation.
 *
 * WHY THIS EXISTS
 * The courier must only run for a claim that is observed fresh, in a connected
 * session, on a task that maps to a room. Proving that against the real Agora
 * board would mean writing a claim onto the operating board - which this pilot
 * is forbidden to do. So the path is exercised here instead: a fixture feed with
 * its own task, its own agent and its own timestamps, labelled on screen and
 * reaching nothing. The page only uses it behind `?feed=fixture`.
 *
 * WHAT IT IS NOT
 * Not a board, not a demo of real work, and not a source of telemetry. It makes
 * no requests and writes nothing anywhere.
 */

export const FIXTURE_AGENT_ID = 'fixture-agent-0001';
export const FIXTURE_AGENT_HANDLE = 'fixture-courier';
export const FIXTURE_TASK_ID = 'fixture-claim-0001';
/** A real file the map already places in Movement · Step Planner. */
export const FIXTURE_FILE = 'src/systems/combat/actionMovementPlanning.ts';
export const FIXTURE_ORPHAN_ID = 'fixture-orphan-0001';

/**
 * The claims this fixture can deliver, keyed by the room each one maps to.
 *
 * One entry per AUTHORED route: the fixture must be able to exercise every route
 * the map claims to support, or a route could rot without anyone noticing. Both
 * files are real repository paths the map already places in those rooms.
 */
export const FIXTURE_CLAIMS = Object.freeze({
  'step-planner': Object.freeze({
    taskId: FIXTURE_TASK_ID,
    file: FIXTURE_FILE,
    title: 'Fixture: one claim on the Movement step planner',
  }),
  'turn-order': Object.freeze({
    taskId: 'fixture-claim-0002',
    file: 'src/utils/combat/initiativeUtils.ts',
    title: 'Fixture: one claim on the Initiative turn order',
  }),
  // A PLACED claim in a zone with no courier route. It exists only so the
  // "Show on map" action can be exercised against an isolated fixture; it is
  // never a real claim and no path is drawn for it.
  'game-clock': Object.freeze({
    taskId: 'fixture-claim-0003',
    file: 'src/utils/core/timeUtils.ts',
    title: 'Fixture: one placed claim on the Time game clock',
  }),
});

export const FIXTURE_FEED = Object.freeze({
  label: 'ISOLATED FIXTURE',
  note: 'Isolated fixture feed: a labelled test double for one claim event. It requests nothing, writes nothing, and is not the Agora board.',
  claimDelayMs: 2200,
  checkpointDelayMs: 5200,
});

/**
 * The fixture snapshot. Pure: same `now` in, same board out.
 * Before the claim the task is open; after it, claimed by the fixture agent;
 * after the checkpoint, in progress with attributable post-claim evidence.
 */
export function fixtureSnapshot(now, { claim = 'step-planner', claimed = false, checkpointed = false } = {}) {
  const spec = FIXTURE_CLAIMS[claim] || FIXTURE_CLAIMS['step-planner'];
  const claimAt = now - (checkpointed ? 2500 : 0);
  const task = {
    id: spec.taskId,
    title: spec.title,
    category: 'fixture',
    state: checkpointed ? 'in_progress' : claimed ? 'claimed' : 'open',
    claimedBy: claimed ? FIXTURE_AGENT_ID : null,
    claimedAgent: claimed ? FIXTURE_AGENT_HANDLE : null,
    deliverable: spec.file,
    retraceFiles: [spec.file],
    deps: [],
    priority: 1,
    createdAt: now - 3_600_000,
    updatedAt: checkpointed ? now : claimed ? claimAt : now - 600_000,
    history: [
      { at: now - 3_600_000, action: 'created', by: 'fixture-board' },
      ...(claimed ? [{ at: claimAt, action: 'claimed', state: 'claimed', by: FIXTURE_AGENT_ID }] : []),
    ],
    ...(checkpointed
      ? {
          checkpoint: {
            at: now,
            by: FIXTURE_AGENT_ID,
            did: 'Fixture checkpoint: attributable, post-claim, and the only reason this row is in progress.',
            files: [spec.file],
          },
        }
      : {}),
  };

  const backlog = [
    { id: 'fixture-open-0001', title: 'Fixture: unclaimed backlog', state: 'open', deps: [], history: [], updatedAt: now - 7_200_000 },
    { id: 'fixture-open-0002', title: 'Fixture: another unclaimed row', state: 'open', deps: [], history: [], updatedAt: now - 7_200_000 },
    {
      id: 'fixture-blocked-0001',
      title: 'Fixture: blocked row',
      state: 'blocked',
      deps: ['fixture-open-0001'],
      history: [],
      updatedAt: now - 7_200_000,
    },
    {
      // A claim whose holder is not on the roster: counted, never drawn.
      id: FIXTURE_ORPHAN_ID,
      title: 'Fixture: claim held by a departed agent',
      state: 'claimed',
      claimedBy: 'fixture-departed-0001',
      deliverable: FIXTURE_FILE,
      deps: [],
      history: [{ at: now - 5_000_000, action: 'claimed', state: 'claimed', by: 'fixture-departed-0001' }],
      updatedAt: now - 5_000_000,
    },
  ];

  return {
    at: now,
    tasks: [task, ...backlog],
    agents: [
      {
        id: FIXTURE_AGENT_ID,
        handle: FIXTURE_AGENT_HANDLE,
        status: 'online',
        lastSeen: now,
        lastMeaningfulAt: now,
      },
    ],
    locks: [],
  };
}

/** The fresh claim event for one fixture route, with its own task id. */
export function fixtureClaimEvent(now, { seq = 1, claim = 'step-planner' } = {}) {
  const spec = FIXTURE_CLAIMS[claim] || FIXTURE_CLAIMS['step-planner'];
  return { type: 'task.claim', seq, ts: now, taskId: spec.taskId, agentId: FIXTURE_AGENT_ID };
}

/** A post-claim checkpoint, so the row can show attributable progress. */
export function fixtureCheckpointEvent(now, { seq = 2, claim = 'step-planner' } = {}) {
  const spec = FIXTURE_CLAIMS[claim] || FIXTURE_CLAIMS['step-planner'];
  return { type: 'task.checkpoint', seq, ts: now, taskId: spec.taskId, agentId: FIXTURE_AGENT_ID };
}
