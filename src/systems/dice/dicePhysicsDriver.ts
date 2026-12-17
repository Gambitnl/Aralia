/**
 * @file dicePhysicsDriver.ts — one authoritative dice-physics run, with
 * optional inert presentation (agora-f821.3 foundation slice).
 *
 * Owner ruling (Agora seq 18416, superseding the older D-G4
 * presentation-only framing in rollContract.ts): the 3D physics
 * simulation itself is authoritative for every rolled face. There is
 * exactly one simulation run per logical roll; rendering may observe
 * that same run, never re-roll or adjust it. This module is the
 * transport-level seam for that model:
 *
 *   - It drives the installed @3d-dice/dice-box physics worker through
 *     the same message protocol the visible tray uses (initBuffer /
 *     loadModels / addDie / stepSimulation -> updates), stepping it in
 *     fixed batches until the worker reports every die asleep.
 *   - It returns the settled transforms once. Faces are NOT derived
 *     here and never from timing or the observer: face selection stays
 *     with the existing Dice.getRollResult path (next integration slice).
 *   - An optional frame observer receives a bounded, read-only stream
 *     of the same run's transforms for replay/presentation. Observer
 *     latency, drops, or exceptions cannot affect the physics result:
 *     settle detection and transforms come only from worker updates.
 *
 * INTEGRATION BLOCKER (documented, not worked around here): dice-box
 * 1.1.4 does not expose its physics worker as a standalone entry point.
 * The worker script exists only as a private base64 blob inside
 * DiceBox (spawned by its internal `il()`), and DiceBox always builds
 * a Babylon world/renderer alongside it. Production wiring therefore
 * needs a transport factory that obtains that exact worker script
 * without vendoring or copying its code (build-time extraction from
 * the installed bundle, or an upstream export). This module takes the
 * transport by injection precisely so that question stays isolated:
 * no production caller is wired yet, and no display defaults are chosen.
 *
 * Wire protocol (verified against the installed bundle's worker):
 *   -> {action:'initBuffer', diceBuffer}      shared/transfer buffer
 *   -> {action:'init', width, height, options} -> {action:'init-complete'}
 *   -> {action:'loadModels', options:{colliders, meshName}}
 *   -> {action:'addDie', options:{sides, scale, id, theme, meshName, newStartPoint}}
 *   -> {action:'stepSimulation', diceBuffer}  (repeated; fixed 1/90 substeps
 *      inside the worker, settleTimeout per die)
 *   <- {action:'updates', diceBuffer}         [count, id,x,y,z,qx,qy,qz,qw]*, asleep sentinel x=-1
 *   -> {action:'clearDice'} / {action:'resumeSimulation', newStartPoint}
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 17/12/2026, 12:07:51
 * Dependents: None (Orphan)
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface DicePhysicsWorkerMessage {
  action: string;
  [key: string]: unknown;
}

/**
 * Injected transport to one physics worker endpoint. Implementations map
 * lifecycle (`init`) and port (`addDie`, `stepSimulation`, ...) messages
 * onto however they reach the worker; the driver does not care.
 */
export interface DicePhysicsTransport {
  postMessage(message: DicePhysicsWorkerMessage, transfer?: Transferable[]): void;
  setOnMessage(handler: ((message: DicePhysicsWorkerMessage) => void) | null): void;
  terminate?: () => void;
}

export interface DicePhysicsDieSpec {
  readonly id: number;
  readonly sides: number;
}

export interface DiceSettledTransform {
  readonly id: number;
  readonly position: readonly [number, number, number];
  readonly quaternion: readonly [number, number, number, number];
}

/** One updates frame, as offered to the optional observer. */
export interface DicePhysicsFrame {
  /** 1-based updates frame index within this roll. */
  readonly step: number;
  readonly transforms: readonly DiceSettledTransform[];
}

export interface DicePhysicsRollResult {
  readonly settled: boolean;
  /** Last valid transform per die (spec order); partial when unsettled. */
  readonly transforms: readonly DiceSettledTransform[];
  readonly stepsSent: number;
}

export interface DicePhysicsDriverOptions {
  readonly transport: DicePhysicsTransport;
  /** Worker init payload (width/height/origin/assetPath/theme...). Passed through verbatim. */
  readonly init: {
    readonly width: number;
    readonly height: number;
    readonly origin?: string;
    readonly assetPath: string;
    readonly theme?: string;
    /** Required: the worker derives throw force/mass from scale with no safe default (DiceBox always passes it). */
    readonly scale: number;
    readonly gravity?: number;
    readonly throwForce?: number;
  };
  /** Collider geometry entries + mesh name, as produced for the worker's loadModels message. */
  readonly colliders: readonly unknown[];
  readonly meshName?: string;
  /** Optional inert presentation tap. Exceptions are swallowed; drops/delays cannot affect the result. */
  readonly observer?: (frame: DicePhysicsFrame) => void;
  /** stepSimulation messages per batch (default 100). */
  readonly stepBatchSize?: number;
  /** Safety bound on fixed steps per roll (default 5000). */
  readonly maxSteps?: number;
  /** Shared transform buffer length in floats (default 8000, mirroring the tray world). */
  readonly bufferFloats?: number;
  /** Bounded wait for the worker init handshake (default 30000). */
  readonly initTimeoutMs?: number;
}

export interface DicePhysicsDriver {
  /** Resolves once the worker init handshake completed. */
  ready(): Promise<void>;
  roll(dice: readonly DicePhysicsDieSpec[]): Promise<DicePhysicsRollResult>;
  dispose(): void;
}

const STRIDE = 8;
const DEFAULT_STEP_BATCH = 100;
const DEFAULT_MAX_STEPS = 5000;
const DEFAULT_BUFFER_FLOATS = 8000;
const DEFAULT_INIT_TIMEOUT_MS = 30000;

function viewOf(buffer: unknown): Float32Array | null {
  if (buffer instanceof Float32Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Float32Array(buffer);
  if (buffer instanceof SharedArrayBuffer) return new Float32Array(buffer);
  return null;
}

export function createDicePhysicsDriver(options: DicePhysicsDriverOptions): DicePhysicsDriver {
  const { transport } = options;
  const stepBatchSize = Math.max(1, Math.floor(options.stepBatchSize ?? DEFAULT_STEP_BATCH));
  const maxSteps = Math.max(1, Math.floor(options.maxSteps ?? DEFAULT_MAX_STEPS));
  const bufferFloats = Math.max(STRIDE + 1, Math.floor(options.bufferFloats ?? DEFAULT_BUFFER_FLOATS));
  const diceBuffer = new Float32Array(bufferFloats);

  let disposed = false;
  let initPromise: Promise<void> | null = null;

  let hasRolled = false;

  const ensureInit = (): Promise<void> => {
    initPromise ??= (async () => {
      const initTimeoutMs = Math.max(1, Math.floor(options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const initComplete = new Promise<void>((resolve, reject) => {
        const previous = pendingHandler;
        pendingHandler = (message) => {
          if (message.action === 'init-complete') resolve();
          previous?.(message);
        };
        timer = setTimeout(() => {
          pendingHandler = null;
          reject(new Error(`Dice physics worker did not initialize within ${initTimeoutMs}ms.`));
        }, initTimeoutMs);
      });
      transport.postMessage({ action: 'initBuffer', diceBuffer });
      transport.postMessage({
        action: 'init',
        width: options.init.width,
        height: options.init.height,
        options: {
          origin: options.init.origin ?? '',
          assetPath: options.init.assetPath,
          ...(options.init.theme !== undefined ? { theme: options.init.theme } : {}),
          ...(options.init.scale !== undefined ? { scale: options.init.scale } : {}),
          ...(options.init.gravity !== undefined ? { gravity: options.init.gravity } : {}),
          ...(options.init.throwForce !== undefined ? { throwForce: options.init.throwForce } : {}),
        },
      });
      await initComplete;
      if (timer) clearTimeout(timer);
      pendingHandler = rollHandler;
      transport.postMessage({
        action: 'loadModels',
        options: { colliders: options.colliders, meshName: options.meshName ?? 'default' },
      });
    })();
    return initPromise;
  };

  let pendingHandler: ((message: DicePhysicsWorkerMessage) => void) | null = null;
  let rollHandler: ((message: DicePhysicsWorkerMessage) => void) | null = null;
  transport.setOnMessage((message) => {
    if (pendingHandler) pendingHandler(message);
  });

  const runRoll = async (dice: readonly DicePhysicsDieSpec[]): Promise<DicePhysicsRollResult> => {
    await ensureInit();
    const lastById = new Map<number, DiceSettledTransform>();
    let received = 0;
    let lastCount = -1;
    let sawActive = false;
    let frameStep = 0;
    let stepsSent = 0;
    let wake: (() => void) | null = null;

    rollHandler = (message) => {
      if (message.action !== 'updates') return;
      const view = viewOf(message.diceBuffer);
      if (!view) return;
      received += 1;
      lastCount = view[0];
      if (view[0] > 0) sawActive = true;
      const transforms: DiceSettledTransform[] = [];
      for (let base = 1; base + STRIDE - 1 < view.length; base += STRIDE) {
        const id = view[base];
        if (!id || view[base + 1] === -1) continue; // asleep sentinel at x
        const transform: DiceSettledTransform = {
          id,
          position: [view[base + 1], view[base + 2], view[base + 3]],
          quaternion: [view[base + 4], view[base + 5], view[base + 6], view[base + 7]],
        };
        lastById.set(id, transform);
        transforms.push(transform);
      }
      if (options.observer) {
        frameStep += 1;
        try {
          options.observer({ step: frameStep, transforms });
        } catch {
          // Presentation is inert by contract: never let it break physics.
        }
      }
      wake?.();
    };
    pendingHandler = rollHandler;

    try {
      if (hasRolled) {
        // Sequential independence: clear settled bodies from the previous
        // roll and restart the worker loop before adding new dice, so no
        // stale transforms or stopped-simulation state can leak across rolls.
        transport.postMessage({ action: 'clearDice' });
        transport.postMessage({ action: 'resumeSimulation', newStartPoint: false });
      }
      hasRolled = true;
      if (disposed) throw new Error('Dice physics driver was disposed during a roll.');
      dice.forEach((die, index) => {
        transport.postMessage({
          action: 'addDie',
          options: {
            sides: die.sides,
            scale: options.init.scale,
            id: die.id,
            theme: options.init.theme ?? 'default',
            meshName: options.meshName ?? 'default',
            newStartPoint: index === 0,
          },
        });
      });

      let settled = false;
      while (!settled && stepsSent < maxSteps) {
        if (disposed) throw new Error('Dice physics driver was disposed during a roll.');
        const batch = Math.min(stepBatchSize, maxSteps - stepsSent);
        const receivedBefore = received;
        for (let i = 0; i < batch; i++) {
          transport.postMessage({ action: 'stepSimulation', diceBuffer });
        }
        stepsSent += batch;
        // Wait until this batch's updates have all been folded in. The
        // worker posts exactly one updates message per stepSimulation.
        while (!settled && received - receivedBefore < batch) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            setTimeout(resolve, 50);
          });
          if (disposed) throw new Error('Dice physics driver was disposed during a roll.');
          if (sawActive && lastCount === 0 && received - receivedBefore >= batch) settled = true;
        }
        if (sawActive && lastCount === 0) settled = true;
      }

      return {
        settled,
        transforms: dice.flatMap((die) => {
          const t = lastById.get(die.id);
          return t ? [t] : [];
        }),
        stepsSent,
      };
    } finally {
      if (pendingHandler === rollHandler) pendingHandler = null;
      rollHandler = null;
    }
  };

  let rollChain: Promise<unknown> = Promise.resolve();

  return {
    ready: () => ensureInit(),
    roll: (dice) => {
      if (disposed) return Promise.reject(new Error('Dice physics driver has been disposed.'));
      const run = rollChain.then(() => runRoll(dice));
      rollChain = run.catch(() => undefined);
      return run;
    },
    dispose: () => {
      disposed = true;
      pendingHandler = null;
      rollHandler = null;
      transport.setOnMessage(null);
      transport.terminate?.();
    },
  };
}
