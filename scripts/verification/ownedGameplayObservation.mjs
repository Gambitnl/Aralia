/**
 * WF-G363: pair a long-lived, explicitly owned browser/page with disposable
 * read-only observers. Keep this lease in the owner process (never the
 * observation command); owner exit is not a supported reconnect path.
 *
 * The caller must launch a fresh profile/context and pass only its close
 * function. Never wrap an existing user/peer tab. Record a stage after
 * checking normal visible UI, not immediately after clicking. Before a
 * later mutation, verify the returned stage and re-inspect visible controls;
 * this helper exposes no action retry, force click, or developer simulation.
 */
export function ownGameplayObservation({ ownerId, initialStage, closeOwned, lifetimeMs }) {
  const validDuration = value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
  if (typeof ownerId !== 'string' || !ownerId ||
    typeof initialStage !== 'string' || !initialStage ||
    typeof closeOwned !== 'function' || !validDuration(lifetimeMs)) {
    throw new TypeError('Expected an owned session, stage, explicit cleanup and bounded lifetime');
  }
  let stage = initialStage;
  let revision = 0;
  let closePromise;
  let terminalReason;
  const receipt = () => ({ ownerId, stage, revision, closed: Boolean(closePromise), terminalReason });

  function close(reason = 'explicit') {
    if (!closePromise) {
      terminalReason = reason;
      clearTimeout(deadline);
      closePromise = Promise.resolve().then(() => closeOwned());
    }
    return closePromise;
  }

  const deadline = setTimeout(() => {
    // close() still exposes any cleanup failure to the owner; do not generate
    // an unhandled rejection when the deadline fires without a waiter.
    void close('deadline').catch(() => {});
  }, lifetimeMs);

  function checkpoint(verifiedStage) {
    if (closePromise) throw new Error('Owned gameplay lease has closed');
    if (typeof verifiedStage !== 'string' || !verifiedStage) throw new TypeError('Expected a verified stage');
    stage = verifiedStage;
    revision++;
    return receipt();
  }

  async function observe(readOnly, timeoutMs) {
    if (closePromise) return { status: 'closed', receipt: receipt() };
    if (typeof readOnly !== 'function' || !validDuration(timeoutMs)) {
      throw new TypeError('Expected a read-only observation and bounded timeout');
    }
    const before = receipt();
    const controller = new AbortController();
    let timer;
    try {
      const completed = Promise.resolve().then(() => readOnly({ signal: controller.signal, receipt: before }))
        .then(value => ({ status: 'ok', value }), error => ({ status: 'error', error }));
      const bounded = new Promise(resolve => {
        timer = setTimeout(() => {
          resolve({ status: 'timeout' });
          controller.abort();
        }, timeoutMs);
      });
      const result = await Promise.race([completed, bounded]);
      const current = receipt();
      if (current.closed) return { status: 'closed', receipt: current };
      if (current.revision !== before.revision) return { status: 'stage-changed', receipt: current };
      return { ...result, receipt: current };
    } finally {
      clearTimeout(timer);
    }
  }

  return { receipt, observe, checkpoint, close };
}
