import test from 'node:test';
import assert from 'node:assert/strict';
import { ownGameplayObservation } from './ownedGameplayObservation.mjs';

test('a timed-out observer leaves the same owned page and stage available to a fresh observer', async () => {
  const page = { visible: 'Attack', closed: false };
  let closes = 0;
  const owner = ownGameplayObservation({
    ownerId: 'disposable-browser', initialStage: 'combat/turn-2', lifetimeMs: 2000,
    closeOwned() { closes++; page.closed = true; },
  });
  let firstSignal;
  try {
    const first = await owner.observe(({ signal }) => {
      firstSignal = signal;
      return new Promise(() => {});
    }, 10);
    assert.equal(first.status, 'timeout');
    assert.equal(first.receipt.stage, 'combat/turn-2');
    assert.equal(firstSignal.aborted, true);
    assert.equal(page.closed, false);
    const second = await owner.observe(() => page.visible, 100);
    assert.equal(second.status, 'ok');
    assert.equal(second.value, 'Attack');
    assert.deepEqual(second.receipt, first.receipt);
  } finally { await owner.close(); }
  await owner.close();
  assert.equal(closes, 1);
});

test('rejects stale observation after a verified stage transition', async () => {
  const owner = ownGameplayObservation({
    ownerId: 'disposable-browser', initialStage: 'before', lifetimeMs: 1000, closeOwned() {},
  });
  try {
    let finish;
    const ongoing = owner.observe(() => new Promise(resolve => { finish = resolve; }), 100);
    await Promise.resolve();
    owner.checkpoint('verified-after');
    finish('stale-control');
    const result = await ongoing;
    assert.equal(result.status, 'stage-changed');
    assert.equal(result.receipt.stage, 'verified-after');
    assert.equal(Object.hasOwn(result, 'value'), false);
  } finally { await owner.close(); }
});

test('deadline alone cleans up only the owned browser and prevents later callbacks', async () => {
  const peer = { closed: false };
  let finishClosed;
  const closed = new Promise(resolve => { finishClosed = resolve; });
  const owner = ownGameplayObservation({
    ownerId: 'disposable-browser', initialStage: 'menu', lifetimeMs: 10, closeOwned: finishClosed,
  });
  await closed;
  assert.equal(peer.closed, false);
  assert.equal(owner.receipt().terminalReason, 'deadline');
  assert.equal((await owner.observe(() => assert.fail('closed observer ran'), 100)).status, 'closed');
});
