/**
 * @file Static source of truth for the Agora Workflow visualizer.
 *
 * WHY THIS FILE EXISTS
 * Every other Agora dashboard answers "what is happening right now" — the board
 * (presence, locks, tasks), Environments (which server, which agent), Decisions
 * (what is waiting on the human). None of them answered "how does this machine
 * actually work": which surface owns which truth, what order a worker does
 * things in, and where the failure forks are. This module is the single static
 * copy of that map so the page, the tests and Part 2's live badges all read the
 * same facts.
 *
 * DESIGN CHOICES (so a later reader does not have to re-derive them)
 * - Pure ES module: no DOM, no fetch, no Date.now(). That is what lets
 *   `node --test` assert the map's shape without a browser, and lets any future
 *   renderer (or an agent) import it directly.
 * - `enforcement` records whether the DAEMON hard-gates the step with an HTTP
 *   400/409/403, or whether it is a convention agents are trusted to follow. It
 *   is deliberately not a severity score: several advisory steps are the ones
 *   that quietly lose work, and that is what `gotcha` is for.
 * - `docLink` is restricted to routes tools/agora/server.mjs actually serves
 *   (its DOC_FILES allowlist plus the static dashboard pages), so a link in the
 *   inspector can never be a 404. A surface whose canonical home is outside
 *   Agora links `/` and carries its real path in `command` instead of inventing
 *   a route that does not exist.
 * - `liveMetricKey` is reserved and unused here. Part 2 (live overlay) fills
 *   these keys from the daemon; keeping the names in the static map now means
 *   the overlay does not have to re-open every node to find an anchor.
 */

/**
 * The only routes the daemon serves for human reading. Every node's docLink must
 * come from this list — mirrored from tools/agora/server.mjs DOC_FILES plus the
 * dashboard pages under /dashboard/. Kept as data (not a switch inside the
 * renderer) so the test can assert it for every node.
 */
export const WORKFLOW_DOC_LINKS = Object.freeze([
  '/',
  '/dashboard/decisions.html',
  '/dashboard/environments.html',
  '/dashboard/wildkin.html',
  '/docs/PROTOCOL.md',
  '/docs/ORCHESTRATOR.md',
  '/docs/CO-ORCHESTRATION.md',
  '/docs/WORKFLOW_GAPS.md',
]);

/** Roles the map can be filtered by. `all` also appears inside node role lists. */
export const WORKFLOW_ROLES = Object.freeze(['all', 'human', 'planner', 'worker', 'orchestrator']);

/** Human labels for the role filter. Kept beside the ids so the two cannot drift. */
export const WORKFLOW_ROLE_LABELS = Object.freeze({
  all: 'Everyone',
  human: 'Human (owner)',
  planner: 'Planner',
  worker: 'Worker agent',
  orchestrator: 'Orchestrator',
});

/** The two enforcement kinds, plus the display labels used by the toolbar. */
export const WORKFLOW_ENFORCEMENT = Object.freeze(['enforced', 'advisory']);

export const WORKFLOW_ENFORCEMENT_LABELS = Object.freeze({
  enforced: 'Daemon-enforced',
  advisory: 'Honor-system',
});

/**
 * Hidden clocks. These run whether or not anyone is watching, and every one of
 * them can take work away from an agent, so they get a permanent strip at the
 * bottom of the page instead of living in a doc nobody opens mid-task.
 */
export const WORKFLOW_TIMERS = Object.freeze([
  {
    id: 'expiry-sweep',
    label: '30s expiry sweep',
    value: '30s',
    detail:
      'The daemon sweeps expired locks and stale presence every ~30 seconds, so a released lock can look free slightly before the board does.',
  },
  {
    id: 'lock-ttl',
    label: '30m lock TTL & env staleness',
    value: '30m',
    detail:
      'A lock lives 30 minutes (lockTtlMs = 1800000) unless renewed. An environment record goes stale on the same clock: stale is a freshness warning, never permission to stop someone else\'s server.',
  },
  {
    id: 'reap-horizon',
    label: '120m active-task reap horizon',
    value: '120m',
    detail:
      'A silent agent past two hours is reaped: the task releases and the last checkpoint is folded into a stamped retrace dossier for the successor.',
  },
  {
    id: 'heartbeat-drop',
    label: '2h heartbeat-only drop',
    value: '2h',
    detail:
      'An agent that only heartbeats for two hours without task progress drops off presence. Heartbeats prove a process is alive, not that work is happening.',
  },
]);

// ---------------------------------------------------------------------------
// Actor lanes. Lanes exist so the diagram can show WHO owns a step, which is
// the part agents get wrong: claiming and locking feel like worker actions but
// they are daemon-recorded transitions.
// ---------------------------------------------------------------------------

const ECOSYSTEM_SURFACES = Object.freeze([
  {
    nodeId: 'ecosystem-specs',
    name: 'Specs & ADRs',
    owns:
      'The design and the "why": an ADR for each hard-to-reverse decision, a domain doc for how a system works today. Every domain doc carries a Verified: line.',
    readOnly:
      'Holds no live status and no task state. A doc is never a board — an open step or a percent-done belongs to Plan Map or Agora.',
  },
  {
    nodeId: 'ecosystem-gaps',
    name: 'GAPS.md & gapIndex',
    owns:
      'Tracked project gaps and intake routing: each project GAPS.md plus GLOBAL_GAPS.md for cross-project or orphaned gaps, browsable through gapIndex.',
    readOnly:
      'Not a wave plan. A gap becomes work only after a planner curates it into a Plan Map topic and seeds an Agora task.',
  },
  {
    nodeId: 'ecosystem-planmap',
    name: 'Plan Map',
    owns:
      'Curated feature and topic status plus product dependencies. public/planmap/topics.json is the store; the Project progress view is its generated projection.',
    readOnly:
      'The rendered page is a read-only projection. Editing the page, or copying a status into another store, creates a second truth that nothing reconciles.',
  },
  {
    nodeId: 'ecosystem-board',
    name: 'Agora Board (:4319)',
    owns:
      'Live work only: agent presence (pet-gated), file locks, task records and their state history, environment declarations, and queue/waitlist entries.',
    readOnly:
      'Not product intent. A done result string is evidence of a change, not a statement that a roadmap topic is finished.',
  },
  {
    nodeId: 'ecosystem-recall',
    name: 'MemPalace & Git',
    owns:
      'Searchable session recall (mined drawers, targeted by default) and source history (commits, diffs, blame). The audit trail behind every other surface.',
    readOnly:
      'Neither coordinates anything. A missing index or a zero-file mine proves nothing about whether the code exists.',
  },
]);

const LIFECYCLE_LANES = Object.freeze([
  {
    id: 'lane-human',
    name: 'Human / Planner',
    blurb: 'Decides scope, picks the identity, and hands over a task that is worth claiming.',
  },
  {
    id: 'lane-worker',
    name: 'Worker Agent',
    blurb: 'Owns the edits and the proof. Silence here is what the reap horizon is for.',
  },
  {
    id: 'lane-daemon',
    name: 'Agora Daemon',
    blurb: 'Records each transition: claimant, locks, result, release. Never a judgement call.',
  },
]);

/**
 * The task state machine shown under the lifecycle swimlanes. `primary` states
 * are the happy path; `exit` states are where work actually ends when it does
 * not complete, which is why they are drawn instead of hidden.
 */
export const WORKFLOW_STATES = Object.freeze([
  { id: 'open', label: 'open', kind: 'primary', detail: 'Filed and unclaimed. task show is readable by anyone.' },
  {
    id: 'claimed',
    label: 'claimed',
    kind: 'primary',
    detail: 'One agent recorded a claim (one live claimant). Claiming is NOT edit permission (WF-G268).',
  },
  {
    id: 'in_progress',
    label: 'in_progress',
    kind: 'primary',
    detail: 'task start. Live work: heartbeat, checkpoint with files, verification.',
  },
  {
    id: 'done',
    label: 'done',
    kind: 'primary',
    detail: 'task done with a result string. The claim releases; file locks may still be held until unlock.',
  },
  {
    id: 'blocked',
    label: 'blocked',
    kind: 'exit',
    detail: 'Side exit: a dependency is unmet, or an owner decision is genuinely required.',
  },
  {
    id: 'partial',
    label: 'partial',
    kind: 'exit',
    detail: 'Side exit: part of the work landed. Route the remainder rather than closing it as done.',
  },
  {
    id: 'reaped',
    label: 'reaped',
    kind: 'exit',
    detail: 'Side exit: silence past the reap horizon. A stamped retrace dossier lets a successor continue.',
  },
]);

const DECISION_LANES = Object.freeze([
  { id: 'lane-locking', name: 'Lock & file forks', blurb: 'Contention and other people\'s edits. Never resolve these by force.' },
  { id: 'lane-environment', name: 'Environment forks', blurb: 'Servers are shared: reading the registry is cheaper than restarting anything.' },
  { id: 'lane-boundary', name: 'Boundary forks', blurb: 'Where a technical step stops being the agent\'s call.' },
  { id: 'lane-recovery', name: 'Recovery forks', blurb: 'What the clocks do when an agent stops answering.' },
]);

// ---------------------------------------------------------------------------
// Nodes. One flat list; each view filters it by `view`. Field order is stable so
// the inspector renders in a predictable order and diffs stay small.
// ---------------------------------------------------------------------------

const NODES = [
  // ---------------------------- Ecosystem ----------------------------
  {
    id: 'ecosystem-specs',
    view: 'ecosystem',
    lane: 'Specs & ADRs',
    title: 'Specs & ADRs',
    subtitle: 'Owns the design decisions and the reasoning behind them.',
    roles: ['planner', 'human'],
    enforcement: 'advisory',
    command: 'docs/adr/NNNN-name.md · docs/architecture/domains/<domain>.md',
    writes: ['docs/adr/*.md', 'docs/architecture/domains/*.md'],
    gotcha:
      'A dated markdown file is only ever an ADR. A domain doc with no "Verified:" line is a stale document that later agents will still trust.',
    docLink: '/docs/CO-ORCHESTRATION.md',
    liveMetricKey: 'spec_drift',
  },
  {
    id: 'ecosystem-gaps',
    view: 'ecosystem',
    lane: 'GAPS.md & gapIndex',
    title: 'GAPS.md & gapIndex',
    subtitle: 'Owns tracked project gaps and intake routing.',
    roles: ['planner', 'human', 'orchestrator'],
    enforcement: 'advisory',
    command: 'node tools/agora/gapIndex.mjs --open-only --summary',
    writes: ['docs/projects/*/GAPS.md', 'docs/projects/GLOBAL_GAPS.md'],
    gotcha:
      'A gap row is the intake, not the plan. An open gap that nobody curates into Plan Map and seeds as a task stays invisible work forever.',
    docLink: '/docs/WORKFLOW_GAPS.md',
    liveMetricKey: 'open_gaps',
  },
  {
    id: 'ecosystem-planmap',
    view: 'ecosystem',
    lane: 'Plan Map',
    title: 'Plan Map',
    subtitle: 'Owns curated feature/topic status and product dependencies.',
    roles: ['planner', 'human'],
    enforcement: 'advisory',
    command: '/Aralia/planmap/index.html?view=project-progress',
    writes: ['public/planmap/topics.json'],
    gotcha:
      'The Project progress view is a projection of a generated snapshot. Update the canonical record first, then refresh; never edit a rendered status.',
    docLink: '/',
    liveMetricKey: 'planmap_topics',
  },
  {
    id: 'ecosystem-board',
    view: 'ecosystem',
    lane: 'Agora Board (:4319)',
    title: 'Agora Board (:4319)',
    subtitle: 'Owns live presence, locks, tasks and work-item state.',
    roles: ['all'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs onboard <handle> --pet <pet-slug> --session <thread-id>',
    writes: ['agents[]', 'locks[]', 'tasks[]', 'environments[]'],
    gotcha:
      'Identities are AGORA_AGENT_ID-scoped. Share one identity between agents and "unlock --mine" releases the other agent\'s files.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'active_tasks',
  },
  {
    id: 'ecosystem-recall',
    view: 'ecosystem',
    lane: 'MemPalace & Git',
    title: 'MemPalace & Git',
    subtitle: 'Owns searchable recall and source history (read-only).',
    roles: ['all'],
    enforcement: 'advisory',
    command: 'mempalace search "<query>"  ·  mempalace mine "<narrow dir>" --wing aralia',
    writes: ['mempalace drawers', 'git objects'],
    gotcha:
      'Mining is targeted by default and needs the narrowest containing directory. A run that processed 0 files is not a successful mine.',
    docLink: '/docs/ORCHESTRATOR.md',
  },

  // ---------------------------- Lifecycle ----------------------------
  {
    id: 'lifecycle-pick-pet',
    view: 'lifecycle',
    lane: 'Human / Planner',
    title: 'Pick a pet identity',
    subtitle: 'Presence is pet-gated: pick a slug that is actually free.',
    roles: ['human', 'planner', 'worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs pets',
    writes: ['agents[].pet'],
    gotcha:
      'Live pet ownership is unique. The daemon rejects a missing, unknown or already-claimed pet BEFORE creating the agent record, so a failed register leaves no presence behind.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'lifecycle-register',
    view: 'lifecycle',
    lane: 'Human / Planner',
    title: 'Register / onboard',
    subtitle: 'One identity per agent, scoped by AGORA_AGENT_ID.',
    roles: ['human', 'planner', 'worker', 'orchestrator'],
    enforcement: 'enforced',
    command:
      'AGORA_AGENT_ID=<handle> node tools/agora/client.mjs register --random <hint> --pet <pet-slug> --model <model> --session <thread-id>',
    writes: ['agents[]'],
    gotcha:
      'Setting AGORA_AGENT_ID only after registering does not move the unscoped identity — export it once, before the first call, and verify with whoami.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'present_agents',
  },
  {
    id: 'lifecycle-inspect',
    view: 'lifecycle',
    lane: 'Human / Planner',
    title: 'Inspect: task show + task lint',
    subtitle: 'Read the requirement before taking the claim.',
    roles: ['planner', 'worker', 'orchestrator'],
    enforcement: 'advisory',
    command: 'node tools/agora/client.mjs task show <task-id> && node tools/agora/client.mjs task lint <task-id>',
    writes: [],
    gotcha:
      'The CLI truncates long bodies, so `task show` can hide the acceptance criteria. Lint additionally fails when a NEW PATH named in the body is already gone from the worktree.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'lifecycle-claim',
    view: 'lifecycle',
    lane: 'Agora Daemon',
    title: 'Claim the task',
    subtitle: 'Records one live claimant. Not edit permission.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs task claim <task-id>',
    writes: ['tasks[].state', 'tasks[].claimedBy'],
    gotcha:
      'A claim and an edit lock are separate grants (WF-G268). The claim succeeds while every file you intend to touch may still belong to someone else.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'claimed_count',
  },
  {
    id: 'lifecycle-lock',
    view: 'lifecycle',
    lane: 'Agora Daemon',
    title: 'Acquire file locks',
    subtitle: 'Lock before editing, naming every target in one call.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs lock <path...> --creates <new-path> --reason "<task-id>"',
    writes: ['locks[]'],
    gotcha:
      'The batch is atomic: on a 409 nothing is granted, not even the free paths. Pass --creates for a path that does not exist yet, or the lock covers nothing.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'held_locks',
  },
  {
    id: 'lifecycle-execute',
    view: 'lifecycle',
    lane: 'Worker Agent',
    title: 'Execute the edits',
    subtitle: 'Smallest change that satisfies the record.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'advisory',
    command: 'edit only the locked paths; follow the repo AGENTS.md and the task body',
    writes: [],
    gotcha:
      'Scope creep is what makes a done receipt unverifiable. Discovery that is not needed to finish belongs in GAPS.md, not in this diff.',
    docLink: '/docs/CO-ORCHESTRATION.md',
  },
  {
    id: 'lifecycle-heartbeat',
    view: 'lifecycle',
    lane: 'Worker Agent',
    title: 'Keep the 30-minute heartbeat',
    subtitle: 'Bound and owner-aware while work runs long.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'advisory',
    command: 'node tools/agora/client.mjs heartbeat',
    writes: ['agents[].lastSeenAt', 'locks[].expiresAt'],
    gotcha:
      'The heartbeat is convention; the expiry is not. A lock quietly lapses at 30 minutes and another agent may take it mid-edit.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'heartbeat_age',
  },
  {
    id: 'lifecycle-checkpoint',
    view: 'lifecycle',
    lane: 'Worker Agent',
    title: 'Checkpoint with files',
    subtitle: 'What you did, what is next, which paths changed.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs task checkpoint <task-id> --did "<summary>" --next "<next step>" --files <a,b>',
    writes: ['tasks[].checkpoint', 'tasks[].checkpointFiles'],
    gotcha:
      'Only the claimant may checkpoint (403 otherwise, 409 in a non-active state), but omitting --files is NOT rejected — it just leaves the eventual done receipt unable to prove what changed.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'checkpoint_age',
  },
  {
    id: 'lifecycle-verify',
    view: 'lifecycle',
    lane: 'Worker Agent',
    title: 'Run the verification',
    subtitle: 'The exact check the record names, exit 0.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'advisory',
    command: 'run the task\'s stated check (e.g. node --test <test file>) and keep the real exit status',
    writes: [],
    gotcha:
      'Piping a check through head/tail hides its exit status. Report a check you could not run as not run, never as passed.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'lifecycle-done',
    view: 'lifecycle',
    lane: 'Agora Daemon',
    title: 'Mark done with a result',
    subtitle: 'Modified paths plus the checks that passed.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs task done <task-id> --result "Modified: <paths> | Checks: <check> passed"',
    writes: ['tasks[].state', 'tasks[].result'],
    gotcha:
      'A result with no file list or no check is unreviewable later, and the task\'s retrace record inherits that gap.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'lifecycle-unlock',
    view: 'lifecycle',
    lane: 'Agora Daemon',
    title: 'Release the locks',
    subtitle: 'unlock --mine, scoped to your own identity.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs unlock --mine',
    writes: ['locks[]'],
    gotcha:
      'With a shared, unscoped identity, --mine releases every agent\'s locks in that identity. Confirm with whoami before you trust it.',
    docLink: '/docs/PROTOCOL.md',
    liveMetricKey: 'held_locks',
  },
  {
    id: 'lifecycle-retire',
    view: 'lifecycle',
    lane: 'Agora Daemon',
    title: 'Retire presence',
    subtitle: 'Leave the roster clean for the next agent.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs retire',
    writes: ['agents[].retiredAt'],
    gotcha:
      'An unretired agent keeps occupying a pet slug and reads as live to everyone planning a dispatch.',
    docLink: '/docs/ORCHESTRATOR.md',
    liveMetricKey: 'present_agents',
  },

  // ---------------------------- Decisions ----------------------------
  {
    id: 'decisions-lock-conflict',
    view: 'decisions',
    lane: 'Lock & file forks',
    title: 'Lock 409 CONFLICT',
    subtitle: 'Someone else holds a path in your batch.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'enforced',
    command: 'node tools/agora/client.mjs lock <path...> --partial   |   node tools/agora/client.mjs lock --queue <path...> --reason "<task-id>"',
    writes: ['locks[]', 'reservations[]'],
    gotcha:
      'The atomic batch granted nothing — re-trying the same call changes nothing either. --partial keeps the free paths; --queue reserves the conflicted one FIFO, and queuing never grants edit permission.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'decisions-dirty-file',
    view: 'decisions',
    lane: 'Lock & file forks',
    title: 'Dirty or unattributed file',
    subtitle: 'Edits exist that no live lock explains.',
    roles: ['worker', 'orchestrator'],
    enforcement: 'advisory',
    command: 'node tools/agora/client.mjs retrace <task-id>',
    writes: ['retraceFiles[]'],
    gotcha:
      'Preserve the edits. Retrace only an overlapping task that is dead; immediately overwriting unattributed work is how a finished change disappears.',
    docLink: '/docs/PROTOCOL.md',
  },
  {
    id: 'decisions-shared-server',
    view: 'decisions',
    lane: 'Environment forks',
    title: 'Shared dev server',
    subtitle: 'Read the Environments registry before touching a port.',
    roles: ['worker', 'orchestrator', 'human'],
    enforcement: 'advisory',
    command:
      'node tools/agora/client.mjs environment register --file server.json   |   node tools/agora/client.mjs environment use --file use.json',
    writes: ['environments[]'],
    gotcha:
      'Never kill or reload another agent\'s server, and never infer its source revision from a live process. Stale or released records never mean safe to stop.',
    docLink: '/dashboard/environments.html',
  },
  {
    id: 'decisions-owner-decision',
    view: 'decisions',
    lane: 'Boundary forks',
    title: 'Owner decision vs hands-on step',
    subtitle: 'Category human-decision or human-action.',
    roles: ['human', 'planner', 'orchestrator'],
    enforcement: 'advisory',
    command: 'file the task with category human-decision (a ruling) or human-action (operator\'s hands)',
    writes: ['tasks[].categories', 'tasks[].state'],
    gotcha:
      'A dependent blocker is not a question. Only a direct owner ruling or a real hands-on step belongs on the decisions board; ordinary technical blockers are agent work.',
    docLink: '/dashboard/decisions.html',
  },
  {
    id: 'decisions-build-vs-visual',
    view: 'decisions',
    lane: 'Boundary forks',
    title: 'Build vs visual acceptance (WF-G266)',
    subtitle: 'A code task closes the build only.',
    roles: ['worker', 'planner', 'orchestrator', 'human'],
    enforcement: 'advisory',
    command: 'close the build task; hand the rendered result to a visual-review item instead of claiming it passed',
    writes: ['tasks[].state', 'tasks[].resultDisposition'],
    gotcha:
      'Structural checks are not a rendered result. Calling a UI change verified from a passing build is the classic false positive.',
    docLink: '/docs/WORKFLOW_GAPS.md',
  },
  {
    id: 'decisions-crash-recovery',
    view: 'decisions',
    lane: 'Recovery forks',
    title: 'Crash or silence recovery',
    subtitle: '30m TTL, then the 120m reap, then a stamped dossier.',
    roles: ['worker', 'planner', 'orchestrator'],
    enforcement: 'enforced',
    command: 'wait out the TTL; after the reap, read the stamped retrace dossier before re-editing',
    writes: ['locks[]', 'retraceFiles[]', 'tasks[].state'],
    gotcha:
      'A silent agent is not a finished agent. Re-editing before the reap horizon duplicates work that was already committed but never reported.',
    docLink: '/docs/ORCHESTRATOR.md',
  },
];

/**
 * Directional flows. Each edge must name two node ids inside its own view; the
 * test enforces that so a renamed node cannot silently orphan a connector.
 */
const EDGES = [
  // Ecosystem: the flows a human actually has to remember.
  { view: 'ecosystem', from: 'ecosystem-gaps', to: 'ecosystem-planmap', label: 'human curation only' },
  { view: 'ecosystem', from: 'ecosystem-planmap', to: 'ecosystem-board', label: 'seeds an Agora wave' },
  { view: 'ecosystem', from: 'ecosystem-board', to: 'ecosystem-gaps', label: 'a done receipt closes GAPS rows' },
  { view: 'ecosystem', from: 'ecosystem-board', to: 'ecosystem-planmap', label: 'a done receipt updates Plan Map status' },
  { view: 'ecosystem', from: 'ecosystem-planmap', to: 'ecosystem-specs', label: 'spec header drift check' },
  { view: 'ecosystem', from: 'ecosystem-specs', to: 'ecosystem-planmap', label: 'a spec change asks for a status edit' },
  { view: 'ecosystem', from: 'ecosystem-board', to: 'ecosystem-recall', label: 'landed changes get mined for recall' },

  // Lifecycle: the happy path, plus the two real loops back into work.
  { view: 'lifecycle', from: 'lifecycle-pick-pet', to: 'lifecycle-register', label: 'free slug' },
  { view: 'lifecycle', from: 'lifecycle-register', to: 'lifecycle-inspect', label: 'identity recorded' },
  { view: 'lifecycle', from: 'lifecycle-inspect', to: 'lifecycle-claim', label: 'requirement understood' },
  { view: 'lifecycle', from: 'lifecycle-claim', to: 'lifecycle-lock', label: 'claim recorded' },
  { view: 'lifecycle', from: 'lifecycle-lock', to: 'lifecycle-execute', label: 'locks granted' },
  { view: 'lifecycle', from: 'lifecycle-execute', to: 'lifecycle-heartbeat', label: 'still working' },
  { view: 'lifecycle', from: 'lifecycle-heartbeat', to: 'lifecycle-checkpoint', label: 'progress to report' },
  { view: 'lifecycle', from: 'lifecycle-checkpoint', to: 'lifecycle-verify', label: 'edits landed' },
  { view: 'lifecycle', from: 'lifecycle-verify', to: 'lifecycle-done', label: 'check exits 0' },
  { view: 'lifecycle', from: 'lifecycle-verify', to: 'lifecycle-execute', label: 'check fails — repair' },
  { view: 'lifecycle', from: 'lifecycle-execute', to: 'lifecycle-checkpoint', label: 'long edit — checkpoint early' },
  { view: 'lifecycle', from: 'lifecycle-done', to: 'lifecycle-unlock', label: 'result recorded' },
  { view: 'lifecycle', from: 'lifecycle-unlock', to: 'lifecycle-retire', label: 'no locks left' },

  // Decisions: how one fork leads into the next.
  { view: 'decisions', from: 'decisions-lock-conflict', to: 'decisions-dirty-file', label: 'overlap found while retrying' },
  { view: 'decisions', from: 'decisions-owner-decision', to: 'decisions-build-vs-visual', label: 'a UI result needs an owner\'s eyes' },
  { view: 'decisions', from: 'decisions-crash-recovery', to: 'decisions-dirty-file', label: 'successor finds unattributed edits' },
  { view: 'decisions', from: 'decisions-shared-server', to: 'decisions-crash-recovery', label: 'owner never answers — clocks decide' },
];

/** Metadata for each view. `nodes`/`edges` are attached below from the two lists. */
const VIEW_META = [
  {
    id: 'ecosystem',
    label: 'Ecosystem',
    title: 'Ecosystem & Truth Map',
    blurb:
      'Five planning surfaces, side by side: what each one OWNS versus what it merely projects, and the five flows that connect them. The rule the map exists to enforce: every kind of knowledge has one home.',
    surfaces: ECOSYSTEM_SURFACES,
  },
  {
    id: 'lifecycle',
    label: 'Lifecycle',
    title: 'Single-Task Lifecycle',
    blurb:
      'One task from a free pet slug to a retired presence, split across the three actors who own the steps. Read left to right inside a lane; follow the connectors across lanes.',
    lanes: LIFECYCLE_LANES,
    states: WORKFLOW_STATES,
  },
  {
    id: 'decisions',
    label: 'Decisions',
    title: 'Decision Trees & Failure Forks',
    blurb:
      'The six forks where work stops being routine. Each card names the branch taken, the command that resolves it, and the failure mode that makes the fork necessary.',
    lanes: DECISION_LANES,
  },
];

/** Every node, flat. Part 2 can index this directly for live badges. */
export const WORKFLOW_NODES = Object.freeze(NODES.map((node) => Object.freeze(node)));

/** Every directional flow, flat. */
export const WORKFLOW_EDGES = Object.freeze(EDGES.map((edge) => Object.freeze(edge)));

/**
 * The three views, each carrying its own nodes and edges. Freezing the view
 * shells keeps a renderer from "helpfully" mutating the shared map at runtime.
 */
export const WORKFLOW_VIEWS = Object.freeze(
  VIEW_META.map((meta) =>
    Object.freeze({
      ...meta,
      nodes: Object.freeze(NODES.filter((node) => node.view === meta.id)),
      edges: Object.freeze(EDGES.filter((edge) => edge.view === meta.id)),
    }),
  ),
);

/** Normalise the toolbar's display strings back to the stored values. */
function normaliseEnforcement(value) {
  const key = String(value ?? '').trim().toLowerCase();
  if (key === 'enforced' || key === 'daemon-enforced') return 'enforced';
  if (key === 'advisory' || key === 'honor-system') return 'advisory';
  return 'all';
}

/** Look a view up by id. Returns null rather than throwing, so a bad hash is not fatal. */
export function getWorkflowView(viewId) {
  return WORKFLOW_VIEWS.find((view) => view.id === viewId) || null;
}

/**
 * Nodes a given role has to care about.
 *
 * `all` is a real role inside node.roles meaning "every actor", so it matches
 * every specific role request. A filter of `all` (or no filter) returns the full
 * list — the page dims rather than deletes, but the helper still answers the
 * plain question a caller asks.
 */
export function filterNodesByRole(nodes, role) {
  const list = Array.isArray(nodes) ? nodes : [];
  const wanted = String(role ?? '').trim().toLowerCase();
  if (!wanted || wanted === 'all') return list.slice();
  return list.filter((node) => Array.isArray(node.roles) && (node.roles.includes(wanted) || node.roles.includes('all')));
}

/**
 * Nodes by enforcement. Accepts the stored values and the toolbar's labels.
 * An unknown mode returns everything instead of silently showing nothing —
 * an empty diagram reads as "no steps exist", which is the worse failure.
 */
export function filterNodesByEnforcement(nodes, enforcement) {
  const list = Array.isArray(nodes) ? nodes : [];
  const wanted = normaliseEnforcement(enforcement);
  if (wanted === 'all') return list.slice();
  return list.filter((node) => node.enforcement === wanted);
}
