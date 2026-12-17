import { parseA2H, parseA2HReply } from './a2h-feed.mjs';

export function describeDecisionEvidence(taskId, messages, agents) {
  const roles = new Map(agents.map(({ id, role }) => [id, role]));
  const known = new Set(['worker', 'orchestrator', 'master']);
  const questions = messages.filter(m => Number.isSafeInteger(m.seq) && m.seq > 0
    && known.has(roles.get(m.from)) && parseA2H(m.body)?.need === 'decision'
    && parseA2H(m.body)?.ref === taskId);
  const latest = questions.reduce((a, m) => !a || m.seq > a.seq ? m : a, null);
  const limit = 'The retained feed and current role list cannot establish absence or tie a message to the current block.';
  if (!latest) return 'No verified linked question found in the records checked. ' + limit;
  const reply = messages.filter(m => Number.isSafeInteger(m.seq) && m.seq > latest.seq
    && roles.get(m.from) === 'human' && parseA2HReply(m.body)?.ref === taskId
    && parseA2HReply(m.body)?.seq === latest.seq)
    .reduce((a, m) => !a || m.seq > a.seq ? m : a, null);
  return 'Verified linked question #' + latest.seq + (reply
    ? '; linked human reply #' + reply.seq + '. A reply is not necessarily a decision. '
    : '; no verified reply to that question found in the records checked. ') + limit;
}

export async function readDecisionEvidence(url, { signal, fetchImpl = globalThis.fetch, maxBytes = 8 * 1024 * 1024 } = {}) {
  const response = await fetchImpl(url, { cache: 'no-store', signal, redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Evidence unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0, json = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new Error('Evidence exceeds the review limit');
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally { void reader.cancel().catch(() => {}); }
}
