import test from 'node:test';
import assert from 'node:assert/strict';
import { describeDecisionEvidence, readDecisionEvidence } from './decision-evidence-view.mjs';

test('partial feed only describes proven exact task, role and sequence matches', () => {
  const agents = [{ id: 'a', role: 'worker' }, { id: 'h', role: 'human' }];
  const q = { from: 'a', seq: 4, body: 'A2H need=decision ref=t\nChoice?' };
  const reply = (from, ref, seq) => ({ from, seq: 8, body: 'A2H-REPLY seq=' + seq + ' ref=' + ref + '\nWhich choice?' });
  assert.match(describeDecisionEvidence('t', [], agents), /No verified.*cannot establish absence/);
  assert.match(describeDecisionEvidence('t', [{ ...q, from: 'expired' }], agents), /No verified linked question/);
  assert.match(describeDecisionEvidence('t', [q, reply('a','t',4), reply('h','tt',4), reply('h','t',3)], agents), /#4; no verified reply/);
  assert.match(describeDecisionEvidence('t', [q, reply('h','t',4)], agents), /#4; linked human reply #8.*not necessarily a decision/);
});

test('read-only evidence is bounded and invalid response is not empty success', async () => {
  const fetchImpl = async (_, options) => { assert.equal(options.method, undefined); return new Response('{"messages":[]}'); };
  assert.deepEqual(await readDecisionEvidence('/messages', { fetchImpl }), { messages: [] });
  await assert.rejects(readDecisionEvidence('/messages', { fetchImpl, maxBytes: 3 }), /review limit/);
});
