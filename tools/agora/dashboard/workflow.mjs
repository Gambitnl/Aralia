/**
 * @file Browser client for the Workflow visualizer.
 *
 * WHAT IT DOES
 * Renders the static workflow map from ./workflow-data.mjs and keeps exactly
 * three pieces of UI state: which view is shown, what the two filters say, and
 * which node is selected. Nothing is fetched and nothing is persisted, so a
 * reload always lands on a truthful static page.
 *
 * WHY DIMMING INSTEAD OF HIDING
 * The role and enforcement controls dim non-matching steps rather than removing
 * them. Deleting a step would also delete the connectors running through it, and
 * a flow diagram with invisible holes misleads worse than a dimmed one. The
 * matched count is printed so the filter still answers "how many steps apply to
 * me" at a glance.
 */
import {
  WORKFLOW_VIEWS,
  WORKFLOW_ENFORCEMENT_LABELS,
  WORKFLOW_ROLE_LABELS,
  WORKFLOW_TIMERS,
  filterNodesByEnforcement,
  filterNodesByRole,
  getWorkflowView,
} from './workflow-data.mjs';

const $ = (id) => document.getElementById(id);

/** Escape everything that reaches innerHTML; node text is authored, not trusted. */
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const roleLabel = (role) => WORKFLOW_ROLE_LABELS[role] || role;
const enforcementLabel = (value) => WORKFLOW_ENFORCEMENT_LABELS[value] || value;

/** The page's whole memory: a bad reload must not leave a half-applied filter. */
const state = { viewId: 'ecosystem', role: 'all', enforcement: 'all', selectedId: null };

function currentView() {
  return getWorkflowView(state.viewId) || WORKFLOW_VIEWS[0];
}

// ---------------------------------------------------------------------------
// Diagram
// ---------------------------------------------------------------------------

/**
 * Group the view's steps into lanes. A view may declare its lanes (with a
 * one-line explanation of who owns them); when it does not, the lane order is
 * taken from the node list so the diagram still matches the data order.
 */
function laneGroups(view) {
  const declared = view.lanes?.map((lane) => ({ name: lane.name, blurb: lane.blurb })) || [];
  const names = declared.length ? declared.map((lane) => lane.name) : [...new Set(view.nodes.map((node) => node.lane))];
  return names.map((name) => {
    const lane = declared.find((entry) => entry.name === name);
    const surface = view.surfaces?.find((entry) => entry.name === name) || null;
    return { name, blurb: lane?.blurb || '', surface, nodes: view.nodes.filter((node) => node.lane === name) };
  });
}

/** Label the arrow between two adjacent steps when the data has exactly that edge. */
function connectorLabel(view, fromId, toId) {
  const edge = view.edges.find((candidate) => candidate.from === fromId && candidate.to === toId);
  return edge?.label || '';
}

function nodeMarkup(node, { dimmed }) {
  return `<button type="button" class="node" data-node-id="${esc(node.id)}" data-enforcement="${esc(node.enforcement)}"
    data-dimmed="${dimmed}" aria-pressed="${state.selectedId === node.id}">
    <strong>${esc(node.title)}</strong>
    <span class="meta">${esc(node.subtitle)}</span>
  </button>`;
}

function laneMarkup(view, lane, dimmedIds) {
  const steps = lane.nodes
    .map((node, index) => {
      const previous = lane.nodes[index - 1];
      const connector = previous
        ? `<div class="connector">${esc(connectorLabel(view, previous.id, node.id))}</div>`
        : '';
      return connector + nodeMarkup(node, { dimmed: dimmedIds.has(node.id) });
    })
    .join('');

  const surface = lane.surface
    ? `<p class="owns"><strong>Owns</strong> ${esc(lane.surface.owns)}</p>
       <p class="projection"><strong>Projection only</strong> ${esc(lane.surface.readOnly)}</p>`
    : '';

  return `<article class="lane">
    <h3>${esc(lane.name)}<span class="meta">${lane.nodes.length} step${lane.nodes.length === 1 ? '' : 's'}</span></h3>
    ${lane.blurb ? `<p class="meta">${esc(lane.blurb)}</p>` : ''}
    ${surface}
    ${steps || '<p class="empty">No steps in this lane.</p>'}
  </article>`;
}

/**
 * Task state machine strip. Primary states read left to right; the side exits sit
 * underneath because blocked / partial / reaped are where unfinished work
 * actually ends, and they deserve to be visible rather than implied.
 */
function statesMarkup(states) {
  if (!states?.length) return '';
  const primary = states.filter((entry) => entry.kind !== 'exit');
  const exits = states.filter((entry) => entry.kind === 'exit');
  const chain = primary
    .map((entry) => `<span class="state" data-kind="primary" title="${esc(entry.detail)}">${esc(entry.label)}</span>`)
    .join('<span class="state-arrow">&rarr;</span>');
  const side = exits
    .map((entry) => `<span class="state" data-kind="exit" title="${esc(entry.detail)}">${esc(entry.label)}</span>`)
    .join('');
  return `<div class="states" aria-label="Task state machine">${chain}
      ${exits.length ? `<span class="state-arrow">side exits</span>${side}` : ''}
    </div>`;
}

function edgesMarkup(view) {
  if (!view.edges.length) return '';
  const titleOf = (id) => view.nodes.find((node) => node.id === id)?.title || id;
  const rows = view.edges
    .map((edge) => `<div class="edge">${esc(titleOf(edge.from))} &rarr; ${esc(titleOf(edge.to))}${edge.label ? ` &middot; ${esc(edge.label)}` : ''}</div>`)
    .join('');
  return `<div class="edges"><h3>Directional flows (${view.edges.length})</h3>${rows}</div>`;
}

function renderDiagram() {
  const view = currentView();
  $('view-title').textContent = view.title;

  // Recompute both match sets on every render: the selects are the only inputs.
  const dimmedIds = new Set(
    view.nodes
      .filter(
        (node) =>
          !filterNodesByRole([node], state.role).length || !filterNodesByEnforcement([node], state.enforcement).length,
      )
      .map((node) => node.id),
  );

  const matched = view.nodes.length - dimmedIds.size;
  $('diagram').innerHTML = `
    <p class="dim">${esc(view.blurb)}</p>
    <p class="meta" id="match-summary">${matched} of ${view.nodes.length} steps match the current filters.</p>
    <div class="lanes" data-layout="${view.surfaces ? 'side-by-side' : 'lanes'}">${laneGroups(view).map((lane) => laneMarkup(view, lane, dimmedIds)).join('')}</div>
    ${statesMarkup(view.states)}
    ${edgesMarkup(view)}`;
}

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

function renderInspector() {
  const view = currentView();
  const node = view.nodes.find((candidate) => candidate.id === state.selectedId) || null;
  const inspector = $('inspector');

  if (!node) {
    inspector.innerHTML =
      '<h2>Node inspector</h2><p class="empty">Select a step to see its exact command, the fields it writes, whether the daemon enforces it, and the failure mode that makes it matter.</p>';
    return;
  }

  const writes = node.writes.length
    ? node.writes.map((field) => `<code>${esc(field)}</code>`).join(' ')
    : 'no Agora fields &mdash; read-only step';

  inspector.innerHTML = `
    <h2>${esc(node.title)}</h2>
    <p class="dim">${esc(node.subtitle)}</p>
    <p><span class="badge" data-enforcement="${esc(node.enforcement)}">${esc(enforcementLabel(node.enforcement))}</span>
       <span class="badge">${esc(node.lane)}</span></p>
    <div class="command">
      <code id="inspector-command">${esc(node.command)}</code>
      <button type="button" id="copy-command">Copy</button>
    </div>
    <dl>
      <dt>Roles</dt><dd>${node.roles.map((role) => esc(roleLabel(role))).join(', ')}</dd>
      <dt>Writes</dt><dd>${writes}</dd>
      <dt>Doc</dt><dd><a href="${esc(node.docLink)}">${esc(node.docLink)}</a></dd>
    </dl>
    <div class="gotcha"><strong>Main gotcha</strong><p>${esc(node.gotcha)}</p></div>`;
}

/**
 * Copy feedback. The clipboard API is missing on http origins and inside some
 * embedded browsers, so a failure says so instead of pretending to have copied.
 * The label always returns to "Copy" on the same timer.
 */
async function copyCommand(button) {
  const text = $('inspector-command')?.textContent || '';
  const restore = () => {
    button.textContent = 'Copy';
  };
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed — select the text';
  }
  setTimeout(restore, 1600);
}

// ---------------------------------------------------------------------------
// View / selection wiring
// ---------------------------------------------------------------------------

function setView(viewId) {
  if (!getWorkflowView(viewId)) return;
  state.viewId = viewId;
  state.selectedId = null;
  for (const button of document.querySelectorAll('.views button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === viewId));
  }
  renderDiagram();
  renderInspector();
  // The hash makes a shared link land on the same view without a server change.
  history.replaceState(null, '', `#${viewId}`);
}

function selectNode(nodeId) {
  state.selectedId = state.selectedId === nodeId ? null : nodeId;
  renderDiagram();
  renderInspector();
  if (state.selectedId) $('inspector').focus?.();
}

function renderTimers() {
  $('timers').innerHTML =
    `<h2>Hidden clocks &amp; TTLs &mdash; they run whether or not anyone is watching</h2>` +
    WORKFLOW_TIMERS.map(
      (timer) => `<article class="timer"><strong>${esc(timer.label)}</strong><p>${esc(timer.detail)}</p></article>`,
    ).join('');
}

const initialView = location.hash.replace('#', '');
if (getWorkflowView(initialView)) state.viewId = initialView;

for (const button of document.querySelectorAll('.views button')) {
  button.setAttribute('aria-pressed', String(button.dataset.view === state.viewId));
  button.addEventListener('click', () => setView(button.dataset.view));
}

$('role-filter').addEventListener('change', (event) => {
  state.role = event.target.value;
  renderDiagram();
});
$('enforcement-filter').addEventListener('change', (event) => {
  state.enforcement = event.target.value;
  renderDiagram();
});

// One delegated handler covers every node, including ones re-rendered later.
$('diagram').addEventListener('click', (event) => {
  const node = event.target.closest('.node');
  if (node) selectNode(node.dataset.nodeId);
});
// Enter / Space are explicit here as well as native to <button>: the selection is
// part of the page's contract, not an accident of the element choice.
$('diagram').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const node = event.target.closest('.node');
  if (!node) return;
  event.preventDefault();
  selectNode(node.dataset.nodeId);
});
$('inspector').addEventListener('click', (event) => {
  if (event.target.id === 'copy-command') copyCommand(event.target);
});

window.addEventListener('hashchange', () => {
  const viewId = location.hash.replace('#', '');
  if (getWorkflowView(viewId) && viewId !== state.viewId) setView(viewId);
});

renderTimers();
renderDiagram();
renderInspector();
