/**
 * Proves the Workflow visualizer's static map is internally consistent and that
 * the page shell still exposes the containers the client binds to.
 *
 * WHY THIS SUITE EXISTS
 * Every node on this page names a command and a doc route that a human or an
 * agent will copy straight into a terminal or a browser. A dangling edge, an
 * invented route or a renamed container produces a page that renders perfectly
 * and teaches the wrong thing, so the checks below assert data truth rather than
 * pixels. The page container check runs the real HTML through JSDOM, because a
 * string match on the source would pass even if the markup never parsed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jsdom from 'jsdom';
import {
  WORKFLOW_DOC_LINKS,
  WORKFLOW_ENFORCEMENT,
  WORKFLOW_ENFORCEMENT_LABELS,
  WORKFLOW_ROLES,
  WORKFLOW_STATES,
  WORKFLOW_TIMERS,
  WORKFLOW_VIEWS,
  filterNodesByEnforcement,
  filterNodesByRole,
  getWorkflowView,
} from './workflow-data.mjs';

const { JSDOM } = jsdom;
const here = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.join(here, 'workflow.html');
const htmlSource = fs.readFileSync(htmlPath, 'utf8');
// Parsing (not string-matching) is what proves the shell is real markup.
const doc = new JSDOM(htmlSource).window.document;

const allNodes = WORKFLOW_VIEWS.flatMap((view) => view.nodes);

test('the three views exist, and each carries its own nodes and edges', () => {
  assert.deepEqual(
    WORKFLOW_VIEWS.map((view) => view.id),
    ['ecosystem', 'lifecycle', 'decisions'],
  );
  for (const view of WORKFLOW_VIEWS) {
    assert.ok(view.label && view.title && view.blurb, `${view.id} needs a label, title and blurb`);
    assert.ok(view.nodes.length > 0, `${view.id} must have nodes`);
    assert.ok(view.edges.length > 0, `${view.id} must have edges`);
    for (const node of view.nodes) {
      assert.equal(node.view, view.id, `${node.id} declares the wrong view`);
    }
  }
  assert.equal(allNodes.length, new Set(allNodes.map((node) => node.id)).size, 'node ids must be unique across views');
});

test('every edge resolves to two nodes inside its own view', () => {
  for (const view of WORKFLOW_VIEWS) {
    const ids = new Set(view.nodes.map((node) => node.id));
    for (const edge of view.edges) {
      assert.equal(edge.view, view.id, `edge ${edge.from} -> ${edge.to} belongs to the wrong view`);
      assert.ok(ids.has(edge.from), `${view.id}: edge source "${edge.from}" is not a node in this view`);
      assert.ok(ids.has(edge.to), `${view.id}: edge target "${edge.to}" is not a node in this view`);
      assert.equal(typeof (edge.label ?? ''), 'string', `edge ${edge.from} -> ${edge.to} needs a string label`);
    }
  }
});

test('every node carries the full contract, and its doc link is a route the daemon serves', () => {
  for (const node of allNodes) {
    for (const field of ['id', 'view', 'lane', 'title', 'subtitle', 'command', 'gotcha', 'docLink']) {
      assert.equal(typeof node[field], 'string', `${node.id}.${field} must be a string`);
      assert.ok(node[field].trim().length > 0, `${node.id}.${field} must not be empty`);
    }
    assert.ok(Array.isArray(node.roles) && node.roles.length > 0, `${node.id} needs at least one role`);
    for (const role of node.roles) {
      assert.ok(WORKFLOW_ROLES.includes(role), `${node.id} uses unknown role "${role}"`);
    }
    assert.ok(
      WORKFLOW_ENFORCEMENT.includes(node.enforcement),
      `${node.id} enforcement must be enforced or advisory, got "${node.enforcement}"`,
    );
    assert.ok(Array.isArray(node.writes), `${node.id}.writes must be an array`);
    for (const field of node.writes) assert.equal(typeof field, 'string', `${node.id}.writes entries must be strings`);
    assert.ok(node.gotcha.length > 20, `${node.id}.gotcha must actually explain the failure mode`);
    assert.ok(WORKFLOW_DOC_LINKS.includes(node.docLink), `${node.id} links "${node.docLink}", which is not a served route`);
    if (node.liveMetricKey !== undefined) {
      assert.ok(typeof node.liveMetricKey === 'string' && node.liveMetricKey.length > 0, `${node.id}.liveMetricKey must be a non-empty string`);
    }
  }
});

test('role and enforcement helpers filter as documented', () => {
  const view = getWorkflowView('ecosystem');
  assert.equal(filterNodesByRole(view.nodes, 'all').length, view.nodes.length);
  assert.equal(filterNodesByRole(view.nodes, undefined).length, view.nodes.length);

  // "all" inside a node's roles means every actor, so the board matches a worker.
  const workerNodes = filterNodesByRole(view.nodes, 'worker').map((node) => node.id);
  assert.ok(workerNodes.includes('ecosystem-board'), 'a node with roles ["all"] must match any specific role');
  assert.ok(!workerNodes.includes('ecosystem-specs'), 'a planner/human-only node must not match the worker filter');
  assert.deepEqual(
    filterNodesByRole(view.nodes, 'Worker'),
    filterNodesByRole(view.nodes, 'worker'),
    'role matching should be case-insensitive',
  );

  assert.equal(filterNodesByEnforcement(view.nodes, 'all').length, view.nodes.length);
  const enforced = filterNodesByEnforcement(view.nodes, 'Daemon-enforced');
  assert.ok(enforced.length > 0 && enforced.every((node) => node.enforcement === 'enforced'));
  const advisory = filterNodesByEnforcement(view.nodes, 'Honor-system');
  assert.ok(advisory.length > 0 && advisory.every((node) => node.enforcement === 'advisory'));
  assert.equal(enforced.length + advisory.length, view.nodes.length);
  assert.equal(
    filterNodesByEnforcement(view.nodes, 'not-a-mode').length,
    view.nodes.length,
    'an unknown mode must not blank the diagram',
  );
  assert.deepEqual(filterNodesByRole(null, 'worker'), []);
  assert.deepEqual(filterNodesByEnforcement(undefined, 'enforced'), []);

  assert.equal(getWorkflowView('lifecycle').id, 'lifecycle');
  assert.equal(getWorkflowView('missing'), null);
});

test('the ecosystem view maps five surfaces and the flows between them', () => {
  const view = getWorkflowView('ecosystem');
  assert.equal(view.surfaces.length, 5, 'the truth map is five surfaces');
  const surfaceNodeIds = new Set(view.nodes.map((node) => node.id));
  for (const surface of view.surfaces) {
    assert.ok(surface.name && surface.owns && surface.readOnly, `surface "${surface.name}" needs owns and read-only text`);
    assert.ok(surfaceNodeIds.has(surface.nodeId), `surface "${surface.name}" points at a missing node`);
  }
  assert.equal(surfaceNodeIds.size, view.surfaces.length, 'each ecosystem node is one surface');

  const flows = view.edges.map((edge) => `${edge.from}->${edge.to}`);
  for (const required of [
    'ecosystem-gaps->ecosystem-planmap', // human curation only
    'ecosystem-planmap->ecosystem-board', // wave seeding
    'ecosystem-board->ecosystem-gaps', // done closes gap rows
    'ecosystem-board->ecosystem-planmap', // done updates plan status
    'ecosystem-planmap->ecosystem-specs', // spec header drift validation
    'ecosystem-specs->ecosystem-planmap', // ...and back the other way
  ]) {
    assert.ok(flows.includes(required), `ecosystem view is missing the ${required} flow`);
  }
});

test('the lifecycle view covers the full close-out sequence across its three swimlanes', () => {
  const view = getWorkflowView('lifecycle');
  assert.deepEqual(
    view.lanes.map((lane) => lane.name),
    ['Human / Planner', 'Worker Agent', 'Agora Daemon'],
  );
  const laneNames = new Set(view.lanes.map((lane) => lane.name));
  for (const node of view.nodes) assert.ok(laneNames.has(node.lane), `${node.id} sits in unknown lane "${node.lane}"`);

  const ids = new Set(view.nodes.map((node) => node.id));
  for (const step of [
    'lifecycle-pick-pet',
    'lifecycle-register',
    'lifecycle-inspect',
    'lifecycle-claim',
    'lifecycle-lock',
    'lifecycle-execute',
    'lifecycle-heartbeat',
    'lifecycle-checkpoint',
    'lifecycle-verify',
    'lifecycle-done',
    'lifecycle-unlock',
    'lifecycle-retire',
  ]) {
    assert.ok(ids.has(step), `lifecycle view is missing the ${step} step`);
  }

  // The state machine strip: happy path in order, plus the three side exits.
  assert.deepEqual(
    view.states.filter((state) => state.kind === 'primary').map((state) => state.id),
    ['open', 'claimed', 'in_progress', 'done'],
  );
  assert.deepEqual(
    view.states.filter((state) => state.kind === 'exit').map((state) => state.id),
    ['blocked', 'partial', 'reaped'],
  );
  assert.deepEqual(WORKFLOW_STATES.map((state) => state.id), view.states.map((state) => state.id));
});

test('the decisions view covers every documented failure fork', () => {
  const view = getWorkflowView('decisions');
  const ids = view.nodes.map((node) => node.id);
  assert.deepEqual(ids.sort(), [
    'decisions-build-vs-visual',
    'decisions-crash-recovery',
    'decisions-dirty-file',
    'decisions-lock-conflict',
    'decisions-owner-decision',
    'decisions-shared-server',
  ]);
  for (const lane of view.lanes) {
    assert.ok(
      view.nodes.some((node) => node.lane === lane.name),
      `decision lane "${lane.name}" has no fork in it`,
    );
  }
  // The two forks that resolve to another page must actually link there.
  assert.equal(view.nodes.find((node) => node.id === 'decisions-owner-decision').docLink, '/dashboard/decisions.html');
  assert.equal(view.nodes.find((node) => node.id === 'decisions-shared-server').docLink, '/dashboard/environments.html');
});

test('the hidden clocks strip lists every TTL the daemon runs on', () => {
  assert.deepEqual(
    WORKFLOW_TIMERS.map((timer) => timer.label),
    ['30s expiry sweep', '30m lock TTL & env staleness', '120m active-task reap horizon', '2h heartbeat-only drop'],
  );
  for (const timer of WORKFLOW_TIMERS) assert.ok(timer.detail.length > 20, `${timer.id} needs an explanation`);
});

test('workflow.html parses and exposes the containers the client binds to', () => {
  assert.equal(doc.doctype?.name, 'html');
  for (const id of ['diagram', 'inspector', 'timers', 'live-status', 'role-filter', 'enforcement-filter', 'view-title']) {
    assert.ok(doc.getElementById(id), `#${id} is missing from the page shell`);
  }
  assert.match(doc.getElementById('live-status').textContent, /Static reference mode — live overlay wires in next task/);

  // Navigation must reach every dashboard view, and claim the current one.
  const links = [...doc.querySelectorAll('header nav a')];
  assert.deepEqual(
    links.map((link) => link.getAttribute('href')),
    ['/', '/dashboard/environments.html', '/dashboard/decisions.html', '/dashboard/workflow.html', '/dashboard/wildkin.html'],
  );
  assert.equal(doc.querySelector('header nav a[aria-current="page"]').getAttribute('href'), '/dashboard/workflow.html');

  // The three view tabs must exist and start on the first view.
  const tabs = [...doc.querySelectorAll('.views button')];
  assert.deepEqual(tabs.map((tab) => tab.dataset.view), ['ecosystem', 'lifecycle', 'decisions']);
  assert.equal(tabs[0].getAttribute('aria-pressed'), 'true');

  // The two filters must offer exactly the values the data module understands,
  // so a renamed role cannot leave a select full of dead options.
  assert.deepEqual(
    [...doc.querySelectorAll('#role-filter option')].map((option) => option.value),
    [...WORKFLOW_ROLES],
  );
  assert.deepEqual(
    [...doc.querySelectorAll('#enforcement-filter option')].map((option) => option.textContent.trim()),
    ['All', WORKFLOW_ENFORCEMENT_LABELS.enforced, WORKFLOW_ENFORCEMENT_LABELS.advisory],
  );

  // The shared dark palette is a stated requirement, not an accident of taste.
  for (const declaration of ['--bg:#0e1117', '--surface:#161b22', '--border:#3a4456', '--text:#e6edf3', '--dim:#9aa7b4', '--accent:#58a6ff', '--amber:#efbc54']) {
    assert.ok(htmlSource.includes(declaration), `palette declaration ${declaration} is missing`);
  }

  assert.equal(doc.querySelector('script[type="module"]').getAttribute('src'), '/dashboard/workflow.mjs');
});
