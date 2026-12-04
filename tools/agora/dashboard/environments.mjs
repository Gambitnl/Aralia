// Read-only projection of the daemon registry. No browser/game automation and
// no localStorage ownership mirror: failures keep the last result visibly stale.
const $ = id => document.getElementById(id);
const esc = value => String(value ?? 'unknown').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const at = value => value ? new Date(value).toISOString() : 'unknown';
const fields = pairs => `<dl>${pairs.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${value}</dd>`).join('')}</dl>`;
const person = agent => agent ? `<a href="/?agent=${encodeURIComponent(agent.id)}">${esc(agent.handle)}</a><br><code>${esc(agent.id)}</code><br>Session <code>${esc(agent.sessionId)}</code><br>Model ${esc(agent.model)}` : 'Unknown — no confirmed server owner';
let rows = [];
function render() {
  const query = $('filter').value.trim().toLowerCase();
  // An owner's release must not hide somebody else's protected browser use.
  const shown = rows.filter(row => ($('history').checked || !row.releasedAt || row.uses.some(use => !use.releasedAt)) && JSON.stringify(row).toLowerCase().includes(query));
  $('environments').innerHTML = shown.map(row => `<article id="${esc(row.id)}" class="${row.conflicts.length ? 'conflict' : ''}">
    <div class="heading"><h2><a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.url)}</a></h2><span class="badge">${esc(row.machine)}</span><span class="badge">${esc(row.mode)}</span></div>
    <p>${esc(row.purpose)}</p>
    ${row.conflicts.length ? `<p class="warning">Possible listener/ownership conflict — verify before using: ${row.conflicts.map(id => `<a href="#${esc(id)}">${esc(id)}</a>`).join(', ')}</p>` : ''}
    <div class="grid"><section><h3>Server declaration</h3>${fields([
      ['Owner', person(row.owner)], ['Owner harness', esc(row.ownerHarness)], ['Freshness', esc(row.ownerFreshness)], ['Repository', esc(row.repo)],
      ['Process', esc(row.pid === null ? 'Unknown' : `PID ${row.pid} · started ${row.processStartedAt}`)],
      ['Source cut', esc(row.sourceCut)], ['Origin / base', `${esc(row.origin)}<br>${esc(row.basePath)}`],
      ['Confirmed', at(row.ownerConfirmedAt)], ['Declared by', person(row.declaredBy)],
    ])}</section><section><h3>Agents using this environment</h3>${row.uses.length ? row.uses.map(use => `<div class="use">${fields([
      ['Actor', person(use.agent)], ['Actual harness', esc(use.harness)], ['Freshness', esc(use.freshness)],
      ['Tasks', use.tasks.map(task => `<a href="/?task=${encodeURIComponent(task.id)}">${esc(task.id)} · ${esc(task.title)}</a> (${esc(task.state)})${task.campaignId ? ` · campaign ${esc(task.campaignId)}` : ''}`).join('<br>') || 'No task declared'],
      ['Browser / save', `${esc(use.browserLabel)} / ${esc(use.saveLane)}`], ['Protection', esc(use.protection)], ['Refresh', esc(use.refreshPermission)],
      ['Native/GPU handoff', esc(use.handoff)], ['Browser source', esc(use.loadedSource)], ['Updated', at(use.updatedAt)], ['Note', esc(use.note)],
    ])}</div>`).join('') : '<p class="dim">No browser/task users registered. This does not prove the server is idle.</p>'}</section></div>
    <details><summary>Reported observations (${row.observations.length}) and history (${row.history.length})</summary><p class="dim">Reported evidence, not continuous daemon probes. Compare time, reporter and revision. HTTP liveness never qualifies browser source.</p>${row.observations.map(observation => `<p>${esc(observation.kind)}: ${esc(observation.result)} · ${esc(at(observation.at))} · ${esc(observation.reporter.handle)} · ${observation.currentRevision ? 'current declared revision' : 'OLD process/source revision'}<br>${esc(observation.evidence)}</p>`).join('') || '<p>Process, HTTP and source observations unknown.</p>'}<pre>${esc(JSON.stringify(row.history, null, 2))}</pre><code>Environment ${esc(row.id)} · revision ${esc(row.revision)}</code></details>
  </article>`).join('') || '<p>No matching registered environments. Unregistered servers may still be running.</p>';
}
let loading = false;
async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const response = await fetch('/environments', { cache:'no-store', signal:AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}; the daemon may need its Environments upgrade`);
    const data = await response.json();
    if (!Array.isArray(data.environments)) throw new Error('Registry response unavailable');
    rows = data.environments;
    $('status').removeAttribute('data-error');
    $('status').textContent = `${rows.length} declarations · fetched ${at(Date.now())} · updates every 15 seconds. Unregistered listeners are not discovered automatically.`;
    render();
  } catch (error) {
    $('status').setAttribute('data-error', '');
    $('status').textContent = `Registry UNAVAILABLE: ${error.message}. ${rows.length ? 'Last result below is stale; do not use it as current ownership proof.' : 'No current ownership inventory is available.'}`;
  } finally { loading = false; }
}
$('filter').addEventListener('input', render);
$('history').addEventListener('change', render);
$('refresh').addEventListener('click', refresh);
refresh();
setInterval(refresh, 15000);
