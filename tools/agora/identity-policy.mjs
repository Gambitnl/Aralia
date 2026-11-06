/**
 * This file defines the registration provenance Agora requires before an AI
 * agent may enter Presence. The store and CLI share these pure rules so a
 * client-side preflight can never promise a weaker contract than the daemon.
 *
 * Called by: store.mjs, server.mjs, client-runtime.mjs, and identity-policy.test.mjs
 * Depends on: no runtime state; inputs are registration fields only
 */

// ============================================================================
// Task/Thread Identity Gate
// ============================================================================
// Humans using the dashboard do not have a Codex task id. Elevated fleet roles
// always need traceable provenance, while workers are gated when their declared
// runtime, model, or conventional handle identifies them as Codex.
// ============================================================================

export function normalizeThreadId(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function registrationThreadRequirement({ handle, model, type, role } = {}) {
  const normalizedRole = String(role || 'worker').trim().toLowerCase();
  if (normalizedRole === 'human') return null;
  if (normalizedRole === 'orchestrator' || normalizedRole === 'master') return 'orchestrator';

  const normalizedType = String(type || '').trim().toLowerCase();
  const normalizedModel = String(model || '').trim().toLowerCase();
  const normalizedHandle = String(handle || '').trim().toLowerCase();
  const codexRuntime = normalizedType.includes('codex');
  const codexModel = normalizedModel.includes('codex') || /^gpt(?:[-./]|$)/.test(normalizedModel);
  const codexHandle = /^codex(?:[-._/]|$)/.test(normalizedHandle);
  return codexRuntime || codexModel || codexHandle ? 'codex' : null;
}

export function validateRegistrationThreadIdentity(registration = {}) {
  const requirement = registrationThreadRequirement(registration);
  const sessionId = normalizeThreadId(registration.sessionId);
  if (!requirement || sessionId) return { ok: true, required: Boolean(requirement), requirement, sessionId };
  return {
    ok: false,
    required: true,
    requirement,
    sessionId: '',
    error: `task/thread id is required as sessionId for ${requirement} registration; pass --session <id>`,
  };
}

// ============================================================================
// Model Declaration Gate (fleet sheet q5, ruled 2026-09-22, acted on 2026-11-06)
// ============================================================================
// Every worker, orchestrator and master must say which model it runs. Before
// this gate, nothing checked, so the Presence roster showed blank model cells
// and nobody could tell which lane did which work. Remy picked "reject at the
// daemon" over a fallback patch: the daemon's register route refuses a blank
// model, and the CLI mirrors the same rule as a preflight.
//
// A program that is not an AI declares its own program name, as the watchdog
// already does with `node-watchdog`. Only the `human` role is exempt, because a
// person at the dashboard runs no model.
//
// The gate is NOT in store.registerAgent. In-process callers (unit fixtures and
// journal replay) never pass through registration as a live agent, and the
// register route is the one door every real agent must use.
// ============================================================================

// The exemption matches the store's role rule exactly: store.registerAgent
// turns any role outside its list (including "Human") into "worker", so only
// the literal "human" may skip the model, or a typo would slip past the gate.
export function registrationModelRequired({ role } = {}) {
  return role !== 'human';
}

export function validateRegistrationModel(registration = {}) {
  const model = typeof registration.model === 'string' ? registration.model.trim() : '';
  if (model || !registrationModelRequired(registration)) return { ok: true, model };
  const role = ['orchestrator', 'master'].includes(registration.role) ? registration.role : 'worker';
  return {
    ok: false,
    model: '',
    error: `model is required for ${role} registration; pass --model <id> (or set AGORA_MODEL). A program with no AI model declares its own name, like node-watchdog`,
  };
}
