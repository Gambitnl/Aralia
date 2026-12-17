/**
 * Driver logic against a scripted fake transport.
 *
 * The fake implements only the wire protocol (init handshake, then one
 * updates frame per stepSimulation with canned transforms and a scripted
 * settle step). It is NOT a physics simulation and produces no faces:
 * it exists to prove the driver's batching, settle detection, sentinel
 * handling, and observer inertness. Real physics parity was proven
 * separately against the installed worker (agora-f821.3 scratch proof).
 */
import { describe, expect, it } from 'vitest';
import {
  createDicePhysicsDriver,
  type DicePhysicsFrame,
  type DicePhysicsTransport,
  type DicePhysicsWorkerMessage,
} from '../dicePhysicsDriver';

interface ScriptedDie {
  id: number;
  /** steps (1-based) at which this die falls asleep */
  settleStep: number;
  /** transform emitted on the last active step */
  final: [number, number, number, number, number, number, number];
}

class FakeTransport implements DicePhysicsTransport {
  readonly sent: DicePhysicsWorkerMessage[] = [];
  private handler: ((m: DicePhysicsWorkerMessage) => void) | null = null;
  private step = 0;
  private dice = new Map<number, ScriptedDie>();
  private rollIndex = 0;
  private readonly rolls: readonly (readonly ScriptedDie[])[];

  constructor(
    script: readonly ScriptedDie[] | readonly (readonly ScriptedDie[])[],
    private readonly flags: { silentInit?: boolean; silentSteps?: boolean } = {},
  ) {
    this.rolls = Array.isArray(script[0]) ? (script as readonly (readonly ScriptedDie[])[]) : [script as readonly ScriptedDie[]];
  }

  private get script(): readonly ScriptedDie[] {
    return this.rolls[Math.min(this.rollIndex, this.rolls.length - 1)];
  }

  setOnMessage(handler: ((m: DicePhysicsWorkerMessage) => void) | null): void {
    this.handler = handler;
  }

  terminate(): void {}

  postMessage(message: DicePhysicsWorkerMessage): void {
    this.sent.push(message);
    if (message.action === 'init') {
      if (!this.flags.silentInit) queueMicrotask(() => this.handler?.({ action: 'init-complete' }));
      return;
    }
    if (message.action === 'clearDice') {
      this.step = 0;
      this.dice.clear();
      this.rollIndex += 1;
      return;
    }
    if (message.action === 'addDie') {
      const opts = message.options as { id: number };
      const spec = this.script.find((s) => s.id === opts.id);
      if (spec) this.dice.set(spec.id, spec);
      return;
    }
    if (message.action === 'stepSimulation') {
      if (this.flags.silentSteps) return;
      this.step += 1;
      const buffer = new Float32Array(64);
      let slot = 0;
      let active = 0;
      for (const die of this.dice.values()) {
        const base = slot * 8 + 1;
        buffer[base] = die.id;
        if (this.step >= die.settleStep) {
          buffer[base + 1] = -1; // asleep sentinel at x
          buffer[base + 2] = die.final[1];
          buffer[base + 3] = die.final[2];
          buffer[base + 4] = die.final[3];
          buffer[base + 5] = die.final[4];
          buffer[base + 6] = die.final[5];
          buffer[base + 7] = die.final[6];
        } else {
          active += 1;
          buffer[base + 1] = die.final[0];
          buffer[base + 2] = die.final[1];
          buffer[base + 3] = die.final[2];
          buffer[base + 4] = die.final[3];
          buffer[base + 5] = die.final[4];
          buffer[base + 6] = die.final[5];
          buffer[base + 7] = die.final[6];
        }
        slot += 1;
      }
      buffer[0] = active;
      const frame = buffer.slice(); // per-step snapshot, like a transferred buffer
      queueMicrotask(() => this.handler?.({ action: 'updates', diceBuffer: frame.buffer }));
    }
  }
}

const makeDriver = (transport: DicePhysicsTransport, extra: { observer?: (f: DicePhysicsFrame) => void } = {}) =>
  createDicePhysicsDriver({
    transport,
    init: { width: 800, height: 600, assetPath: 'assets/', scale: 13.5, gravity: 3, throwForce: 11 },
    colliders: [],
    ...extra,
  });

const D20_FINAL: ScriptedDie = {
  id: 1,
  settleStep: 3,
  // [x, y, z, qx, qy, qz, qw] as written into buffer slots base+1..base+7 by the fake;
  // sentinel step overwrites x with -1, so the driver must keep the step-2 snapshot.
  final: [2.5, 1.25, -0.5, 0.1, 0.2, 0.3, 0.9],
};

describe('dicePhysicsDriver', () => {
  it('handshakes init, then loadModels, then addDie, in order', async () => {
    const transport = new FakeTransport([D20_FINAL]);
    const driver = makeDriver(transport);
    await driver.ready();
    const actions = transport.sent.map((m) => m.action);
    expect(actions).toEqual(['initBuffer', 'init', 'loadModels']);
    driver.dispose();
  });

  it('settles and returns the last valid transform per die (sentinel-aware)', async () => {
    const transport = new FakeTransport([D20_FINAL]);
    const driver = makeDriver(transport);
    const result = await driver.roll([{ id: 1, sides: 20 }]);
    expect(result.settled).toBe(true);
    expect(result.transforms).toEqual([{
      id: 1,
      position: [2.5, 1.25, -0.5],
      quaternion: [Math.fround(0.1), Math.fround(0.2), Math.fround(0.3), Math.fround(0.9)],
    }]);
    expect(result.stepsSent).toBeGreaterThanOrEqual(3);
    driver.dispose();
  });

  it('observer attached, dropping, or throwing never changes the result', async () => {
    const runWith = async (observer?: (f: DicePhysicsFrame) => void) => {
      const transport = new FakeTransport([D20_FINAL]);
      const driver = makeDriver(transport, observer ? { observer } : {});
      const result = await driver.roll([{ id: 1, sides: 20 }]);
      driver.dispose();
      return result;
    };
    const bare = await runWith();
    const seen: DicePhysicsFrame[] = [];
    const observed = await runWith((f) => { if (f.step % 3 !== 2) seen.push(f); });
    const throwing = await runWith(() => { throw new Error('presenter exploded'); });
    expect(observed).toEqual(bare);
    expect(throwing).toEqual(bare);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((f) => f.step % 3 !== 2)).toBe(true);
  });

  it('waits for every die: settled only when the buffer count reaches zero', async () => {
    const fast: ScriptedDie = { id: 1, settleStep: 2, final: [1, 1, 1, 0, 0, 0, 1] };
    const slow: ScriptedDie = { id: 2, settleStep: 5, final: [2, 2, 2, 0, 0, 0, 1] };
    const transport = new FakeTransport([fast, slow]);
    const driver = makeDriver(transport);
    const result = await driver.roll([
      { id: 1, sides: 20 },
      { id: 2, sides: 6 },
    ]);
    expect(result.settled).toBe(true);
    expect(result.transforms.map((t) => t.id)).toEqual([1, 2]);
    expect(result.transforms[1].position).toEqual([2, 2, 2]);
    driver.dispose();
  });

  it('reports settled:false with last transforms when maxSteps is exhausted', async () => {
    const never: ScriptedDie = { id: 1, settleStep: Number.POSITIVE_INFINITY, final: [3, 3, 3, 0, 0, 0, 1] };
    const transport = new FakeTransport([never]);
    const driver = createDicePhysicsDriver({
      transport,
      init: { width: 800, height: 600, assetPath: 'assets/', scale: 13.5 },
      colliders: [],
      maxSteps: 250,
      stepBatchSize: 100,
    });
    const result = await driver.roll([{ id: 1, sides: 20 }]);
    expect(result.settled).toBe(false);
    expect(result.stepsSent).toBe(250);
    expect(result.transforms).toEqual([{
      id: 1,
      position: [3, 3, 3],
      quaternion: [0, 0, 0, 1],
    }]);
    driver.dispose();
  });

  it('rejects within initTimeoutMs when the worker never completes init', async () => {
    const transport = new FakeTransport([D20_FINAL], { silentInit: true });
    const driver = createDicePhysicsDriver({
      transport,
      init: { width: 800, height: 600, assetPath: 'assets/', scale: 13.5 },
      colliders: [],
      initTimeoutMs: 30,
    });
    await expect(driver.ready()).rejects.toThrow(/did not initialize within 30ms/);
    driver.dispose();
  });

  it('sequential rolls on one worker are independent (clear+resume between rolls)', async () => {
    const first: ScriptedDie = { id: 1, settleStep: 2, final: [1, 0, 0, 0, 0, 0, 1] };
    const second: ScriptedDie = { id: 1, settleStep: 2, final: [9, 9, 9, 0, 0, 0, 1] };
    const transport = new FakeTransport([[first], [second]]);
    const driver = makeDriver(transport);
    const r1 = await driver.roll([{ id: 1, sides: 20 }]);
    const r2 = await driver.roll([{ id: 1, sides: 20 }]);
    expect(r1.transforms[0].position).toEqual([1, 0, 0]);
    expect(r2.transforms).toEqual([{
      id: 1,
      position: [9, 9, 9],
      quaternion: [0, 0, 0, 1],
    }]);
    const actions = transport.sent.map((m) => m.action);
    const clearAt = actions.indexOf('clearDice');
    const secondAddAt = actions.lastIndexOf('addDie');
    const resumeAt = actions.indexOf('resumeSimulation');
    expect(clearAt).toBeGreaterThan(-1);
    expect(resumeAt).toBeGreaterThan(clearAt);
    expect(secondAddAt).toBeGreaterThan(resumeAt);
    driver.dispose();
  });

  it('rejects promptly when disposed mid-roll instead of hanging', async () => {
    const transport = new FakeTransport([D20_FINAL], { silentSteps: true });
    const driver = makeDriver(transport);
    const pending = driver.roll([{ id: 1, sides: 20 }]);
    await new Promise((r) => setTimeout(r, 20));
    driver.dispose();
    await expect(pending).rejects.toThrow(/disposed during a roll/);
  });
});
