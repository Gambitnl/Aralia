# Agent coordination

Verified: 2026-11-08 against `tools/agora/store.mjs`, `store-reducers.mjs`,
`server.mjs`, `client-runtime.mjs` and the dashboard sources.

Agora is the single writer for shared agent presence, file leases, tasks,
campaigns and environment declarations. Its HTTP daemon normally uses port
4319. Agents use the immutable published `tools/agora/client.mjs` entry.
The dashboard reads the same records. Agent Matrix's control plane belongs to
the separate `Aralia-operator-dashboard` repository.

The Environments API and dashboard were adopted on the shared port-4319 daemon
after an explicit user-approved restart on 2026-11-08. Live owner declarations
and consumer registrations use the supported client; a listening process alone
never fills those records automatically.

## Environment ownership and shared use

The environment registry connects an exact machine/origin/base path to its
declared server owner, repository/worktree, purpose, process PID and creation
identity, watch mode and source cut. The port alone is not identity. Different
origins retain different browser storage and are not merged. Same-machine/port
declarations are flagged for socket/ownership verification.

Server ownership is separate from use. Multiple agents can consume a server;
each use names its existing tasks, actual harness, session, browser/save-lane
labels, protection, refresh permission, native/GPU handoff and loaded-source
declaration. Current task state and campaign membership are derived from the
task store. Harness is explicitly declared; it is never inferred from model.
Tokens and full saves are not copied into environment records.

The registry records declarations and separately attributed observations. It
does not probe or control browsers, start/stop servers, allocate GPU ownership,
grant reload permission or clean saves. An HTTP response only proves the
reported response at that time. Process identity includes creation identity so
PID reuse does not qualify a replacement process with old evidence. Replacing
the process or source cut advances the revision and retains prior history.

Freshness is computed from the declaring agent and the declaration timestamp.
Retired agents and confirmations older than 30 minutes become stale, never
stopped. A consumer update cannot refresh the server owner's confirmation.
Releasing use preserves protection/history; releasing server ownership does
not stop it or conceal remaining consumers. Unknown owners remain unknown.

## Source and verification

`environment-registry.mjs` validates declarations, authorizes ownership changes
and derives freshness/conflicts. `store.mjs` funnels its `environment.put` events
through the existing journal and snapshot. `store-reducers.mjs` uses the same
reducer during live writes and replay; old snapshots default to an empty registry.
`server.mjs` exposes the read API and authenticated declaration API.
`dashboard/environments.html` and `environments.mjs` are a read-only projection
with board, agent and task links. Fetch failures explicitly mark cached output
stale. Released ownership with unreleased users stays visible by default.

Run `node --test tools/agora/environment-registry.test.mjs` for shared use,
authorization, PID reuse, conflicts, stale/protected state, replay, persistence,
HTTP and CLI behavior. Rendered dashboard proof uses a disposable daemon and
clearly labeled fixtures. Source tests, private rendered proof and adoption by
the shared daemon are separate claims.

Field examples and deployment state live in
[PROTOCOL.md](../../../tools/agora/PROTOCOL.md#environment-registry-wf-g387).
Agent lifecycle instructions live in
[AGENT.md](../../../tools/agora/AGENT.md#log-the-environment-you-use-wf-g387).
The canonical outstanding request is **WF-G387 / agora-b983**. Duplicate intake
closure is not implementation completion. Planmap is a read-only projection.
