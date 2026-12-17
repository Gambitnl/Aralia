/**
 * @file worldLocomotionDriver.ts
 *
 * This file connects Aralia's live World3D player character to the optional local
 * MotionBricks neural animation server (running on 127.0.0.1:8791).
 *
 * Why it exists: MotionBricks previously only ran inside the Design Preview studio.
 * When a player walks, sprints, crouches, or stands idle in the real 3D world, this
 * controller silently asks the sidecar for natural motion chunks in the background,
 * retargets them onto the character's Wildkin body, and feeds them to the animation
 * driver without taking away terrain, collision, water, or steering ownership from
 * PlayerAvatar. Whenever the sidecar is offline, mid-disconnect, or overridden by a
 * game emote/action (like swimming or casting a spell), it falls back cleanly to the
 * built-in procedural walk/run/idle loops with zero hitching or console errors.
 *
 * Called by: `wildkinGameBridge.ts` (for the player's Wildkin M5 character in World3D)
 * Depends on: `motionBricksClient.ts`, `motionBricksStream.ts`, `somaRetarget.ts`,
 *             and `motionDriver.ts`
 */

import type { AnatomicalContract } from '../anatomicalContract';
import { noteWorld3DGameplaySpike } from '@/devtools/perf/world3dLivePerf';
import {
  type CharacterMotionId,
  sampleCharacterMotionPose,
} from '../motionDriver';
import type { LocomotionState } from '../../three/gaits/poseUtils';
import {
  type MotionBricksActionName,
  type MotionBricksLocomotionMode,
  MotionBricksUnavailableError,
  checkMotionBricksHealth,
  generateMotionBricksAction,
  generateMotionBricksLocomotion,
} from './motionBricksClient';
import { MotionBricksStreamClip } from './motionBricksStream';
import {
  computeSomaPositionScale,
  engine6PoseToSomaPose,
  somaFramesToEngine6PoseSamples,
  syncSomaFramesToEngine6Root,
  type SomaPose,
} from './somaRetarget';
import type { BakedMotionBricksLibrary } from './bakedClipLibrary';

// ============================================================================
// Feature Flag & Live Telemetry Types
// ============================================================================
// Lets players or tests opt out of live neural locomotion via `?motionbricks=0`
// and exposes a read-only snapshot for debug overlays and automated tests.
// ============================================================================

/** Returns `false` when running headless/SSR or when `?motionbricks=0` disables neural locomotion. */
export function isMotionBricksWorldEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('motionbricks') === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export interface WorldMotionBricksStatus {
  enabled: boolean;
  sidecarOnline: boolean;
  active: boolean;
  source?: 'live' | 'baked' | 'procedural';
  mode: string;
  speedMps: number;
  chunkCount: number;
  runwaySec: number;
  lastLatencyMs: number | null;
  lastError: string | null;
}

export interface WorldMotionBricksDriverOptions {
  contract: AnatomicalContract;
  onClipReady: (clip: MotionBricksStreamClip) => void;
  bakedLibrary?: BakedMotionBricksLibrary | null;
  checkHealth?: typeof checkMotionBricksHealth;
  generateLocomotion?: typeof generateMotionBricksLocomotion;
  generateAction?: typeof generateMotionBricksAction;
  nowMs?: () => number;
  healthRetryMs?: number;
  prefetchRunwaySec?: number;
  armClearanceExtraM?: number;
  forceEnable?: boolean;
}

type WorldMotionIntent =
  | { kind: 'suspended' }
  | { kind: 'action'; action: MotionBricksActionName; seedMotion: CharacterMotionId }
  | {
      kind: 'locomotion';
      mode: MotionBricksLocomotionMode;
      speedMps: number;
      seedMotion: CharacterMotionId;
    };

// ============================================================================
// Constants & Intent Mapping
// ============================================================================
// Translates World3D player speed and RPG gestures into either a MotionBricks
// locomotion/action request or a "suspended" signal so procedural RPG actions
// take priority cleanly without fighting neural locomotion.
// ============================================================================

const DEFAULT_HEALTH_RETRY_MS = 8000;
const DEFAULT_PREFETCH_RUNWAY_SEC = 0.75;
const SPEED_SPLICE_THRESHOLD_MPS = 0.65;
const MIN_RUNWAY_FOR_PLAYBACK_SEC = 0.05;
const SPLICE_LEAD_SEC = 0.04;

// RPG actions and water swimming remain owned by procedural Engine #6 clips.
const SUSPENDED_GESTURES = new Set<NonNullable<LocomotionState['gesture']>>([
  'swim_tread',
  'spell_cast',
  'bow_shoot',
  'shield_block',
  'dodge_evade',
  'drink_potion',
  'play_lute',
  'read_spellbook',
  'wave',
  'wave_both',
  'emote_bow',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function classifyWorldIntent(
  loco: LocomotionState | undefined,
  proceduralMotion: CharacterMotionId,
): WorldMotionIntent {
  // Hand control back to procedural animation whenever swimming or an RPG emote/ability plays.
  if (
    (loco?.gesture && SUSPENDED_GESTURES.has(loco.gesture)) ||
    (proceduralMotion !== 'idle' &&
      proceduralMotion !== 'walk' &&
      proceduralMotion !== 'run' &&
      proceduralMotion !== 'stealth_sneak')
  ) {
    return { kind: 'suspended' };
  }

  const speed = Number.isFinite(loco?.speed) ? Math.max(0, loco?.speed ?? 0) : 0;

  // Stealth sneak uses MotionBricks crouch locomotion when moving and crouch idle when still.
  if (loco?.gesture === 'stealth_sneak' || proceduralMotion === 'stealth_sneak') {
    if (speed > 0.16) {
      return {
        kind: 'locomotion',
        mode: 'crouch_walk',
        speedMps: clamp(speed, 0.7, 1.8),
        seedMotion: 'stealth_sneak',
      };
    }
    return {
      kind: 'action',
      action: 'crouch_idle',
      seedMotion: 'crouch',
    };
  }

  // Standard walking/sprinting maps onto linear blend-space locomotion; standing triggers idle.
  if (speed > 0.16) {
    return {
      kind: 'locomotion',
      mode: 'linear',
      speedMps: clamp(speed, 0.9, 4.6),
      seedMotion: speed > 2.2 ? 'run' : 'walk', // matches wildkinGameBridge run boundary (base sprint 3.048 m/s)
    };
  }

  return {
    kind: 'action',
    action: 'idle_natural',
    seedMotion: 'idle',
  };
}

function doesIntentRequireSplice(
  prev: WorldMotionIntent | null,
  next: WorldMotionIntent,
): boolean {
  if (!prev || prev.kind === 'suspended' || next.kind === 'suspended') {
    return prev?.kind !== next.kind;
  }
  if (prev.kind !== next.kind) return true;
  if (prev.kind === 'action' && next.kind === 'action') {
    return prev.action !== next.action;
  }
  if (prev.kind === 'locomotion' && next.kind === 'locomotion') {
    if (prev.mode !== next.mode) return true;
    return Math.abs(prev.speedMps - next.speedMps) >= SPEED_SPLICE_THRESHOLD_MPS;
  }
  return false;
}

// ============================================================================
// Streaming World3D MotionBricks Controller
// ============================================================================
// Runs alongside PlayerAvatar's frame loop:
//   1. Lazily checks sidecar health (and retries periodically when offline)
//   2. Seeds or splices motion chunks cleanly anchored to `playheadSec`
//   3. Prefetches follow-on chunks before buffered runway dries up
//   4. Reports `useMotionBricks: false` whenever fallback is needed
// ============================================================================

export class WorldMotionBricksDriver {
  private readonly contract: AnatomicalContract;
  private readonly onClipReady: (clip: MotionBricksStreamClip) => void;
  private readonly bakedLibrary: BakedMotionBricksLibrary | null;
  private readonly checkHealthFn: typeof checkMotionBricksHealth;
  private readonly generateLocomotionFn: typeof generateMotionBricksLocomotion;
  private readonly generateActionFn: typeof generateMotionBricksAction;
  private readonly nowMsFn: () => number;
  private readonly healthRetryMs: number;
  private readonly prefetchRunwaySec: number;
  private readonly armClearanceExtraM: number;
  private readonly enabled: boolean;

  private readonly stream: MotionBricksStreamClip;
  private clipAttached = false;
  private sidecarOnline = false;
  private healthInFlight = false;
  private lastHealthCheckMs = -Infinity;

  private busy = false;
  private pendingSplice = false;
  private consecutiveFailures = 0;
  private disposed = false;
  private activeSource: 'live' | 'baked' = 'live';

  private latestPlayheadSec = 0;
  private streamStartTimeSec: number | null = null;
  private activeIntent: WorldMotionIntent | null = null;
  private latestIntent: WorldMotionIntent = { kind: 'action', action: 'idle_natural', seedMotion: 'idle' };
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;

  constructor(options: WorldMotionBricksDriverOptions) {
    this.contract = options.contract;
    this.onClipReady = options.onClipReady;
    this.bakedLibrary = options.bakedLibrary ?? null;
    this.checkHealthFn = options.checkHealth ?? checkMotionBricksHealth;
    this.generateLocomotionFn = options.generateLocomotion ?? generateMotionBricksLocomotion;
    this.generateActionFn = options.generateAction ?? generateMotionBricksAction;
    this.nowMsFn =
      options.nowMs ??
      (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.healthRetryMs = options.healthRetryMs ?? DEFAULT_HEALTH_RETRY_MS;
    this.prefetchRunwaySec = options.prefetchRunwaySec ?? DEFAULT_PREFETCH_RUNWAY_SEC;
    this.armClearanceExtraM = options.armClearanceExtraM ?? 0.025;
    this.enabled = options.forceEnable ? true : isMotionBricksWorldEnabled();

    // Always run in-place stabilization because PlayerAvatar owns terrain position and yaw.
    this.stream = new MotionBricksStreamClip({ inPlace: true });
  }

  /**
   * Advances neural streaming state by one frame and tells the Wildkin bridge
   * whether MotionBricks currently has valid frames ready at `playheadSec`.
   */
  update(
    playheadSec: number,
    _dtSec: number,
    loco: LocomotionState | undefined,
    proceduralMotion: CharacterMotionId,
  ): { useMotionBricks: boolean } {
    if (this.disposed || !this.enabled) {
      return { useMotionBricks: false };
    }

    this.latestPlayheadSec = Math.max(0, playheadSec);
    const nextIntent = classifyWorldIntent(loco, proceduralMotion);
    this.latestIntent = nextIntent;

    // Suspend cleanly during swimming/spells/emotes and drop old chunks so
    // resuming afterward always seeds a fresh chunk aligned to the current time.
    if (nextIntent.kind === 'suspended') {
      if (this.stream.chunkCount > 0 || this.activeIntent !== null) {
        this.stream.reset();
        this.streamStartTimeSec = null;
        this.activeIntent = null;
        this.pendingSplice = false;
      }
      return { useMotionBricks: false };
    }

    // Check sidecar health lazily and re-probe periodically if currently offline.
    // When a Colab-baked clip pack is provided, serve offline neural clips from
    // memory until the local GPU sidecar comes back online.
    if (!this.sidecarOnline) {
      this.maybeProbeHealth();
      if (this.bakedLibrary) {
        this.stream.pruneBefore(this.latestPlayheadSec, 4.0);
        this.pumpBakedFallback(nextIntent);
      }
      return { useMotionBricks: this.canSampleStream() };
    }

    this.stream.pruneBefore(this.latestPlayheadSec, 4.0);
    const remaining = this.stream.getTimeRemainingSec(this.latestPlayheadSec);

    // Seed initial stream, recover from drained runway, splice on state change, or prefetch early.
    if (this.stream.chunkCount === 0 || !this.canSampleStream() || this.activeSource !== 'live') {
      if (!this.busy) {
        void this.fetchAndAppendChunk(nextIntent, true);
      }
    } else if (doesIntentRequireSplice(this.activeIntent, nextIntent)) {
      if (this.busy) {
        this.pendingSplice = true;
      } else {
        void this.fetchAndSpliceChunk(nextIntent);
      }
    } else if (remaining < this.prefetchRunwaySec && !this.busy) {
      void this.fetchAndAppendChunk(nextIntent, false);
    }

    return { useMotionBricks: this.canSampleStream() };
  }

  /** Returns a telemetry snapshot for player inspection hooks or HUD overlays. */
  getStatus(): WorldMotionBricksStatus {
    const modeLabel =
      this.latestIntent.kind === 'locomotion'
        ? this.latestIntent.mode
        : this.latestIntent.kind === 'action'
          ? this.latestIntent.action
          : 'suspended';
    const speedMps =
      this.latestIntent.kind === 'locomotion' ? this.latestIntent.speedMps : 0;

    const isActive = this.canSampleStream();
    return {
      enabled: this.enabled,
      sidecarOnline: this.sidecarOnline,
      active: isActive,
      source: isActive ? this.activeSource : 'procedural',
      mode: modeLabel,
      speedMps,
      chunkCount: this.stream.chunkCount,
      runwaySec:
        this.stream.chunkCount > 0
          ? Number(this.stream.getTimeRemainingSec(this.latestPlayheadSec).toFixed(2))
          : 0,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
    };
  }

  /** Stops streaming and marks the driver disposed so late network responses are ignored. */
  dispose(): void {
    this.disposed = true;
    this.pendingSplice = false;
    this.stream.reset();
    this.streamStartTimeSec = null;
    this.activeIntent = null;
  }

  private canSampleStream(): boolean {
    if (this.disposed || this.latestIntent.kind === 'suspended') return false;
    if (this.stream.chunkCount === 0 || this.streamStartTimeSec === null) return false;
    if (this.latestPlayheadSec < this.streamStartTimeSec - 0.05) return false;
    return this.stream.getTimeRemainingSec(this.latestPlayheadSec) > MIN_RUNWAY_FOR_PLAYBACK_SEC;
  }

  private maybeProbeHealth(): void {
    if (this.healthInFlight || this.disposed) return;
    const now = this.nowMsFn();
    if (now - this.lastHealthCheckMs < this.healthRetryMs) return;

    this.lastHealthCheckMs = now;
    this.healthInFlight = true;
    void this.checkHealthFn()
      .then((health) => {
        if (this.disposed) return;
        if (health?.ok) {
          this.sidecarOnline = true;
          this.consecutiveFailures = 0;
          this.lastError = null;
        }
      })
      .catch(() => {
        // Keep sidecarOnline=false and wait until the next retry window.
      })
      .finally(() => {
        this.healthInFlight = false;
      });
  }

  private buildProceduralContext(
    seedMotion: CharacterMotionId,
    atTimeSec: number,
  ): SomaPose[] {
    // Sample 4 frames at 30 Hz ending at `atTimeSec` so the sidecar sees realistic velocity.
    const dt = 1 / 30;
    const ctx: SomaPose[] = [];
    for (const back of [3, 2, 1, 0]) {
      const sample = sampleCharacterMotionPose(
        this.contract,
        seedMotion,
        Math.max(0, atTimeSec - back * dt),
        1.0,
      );
      ctx.push(engine6PoseToSomaPose(this.contract, sample));
    }
    return ctx;
  }

  private ensureClipAttached(): void {
    if (!this.clipAttached && !this.disposed) {
      this.clipAttached = true;
      this.onClipReady(this.stream);
    }
  }

  private retargetFrames(
    rawSomaFrames: SomaPose[],
    footContacts?: [number, number, number, number][],
  ) {
    const t0 = this.nowMsFn();
    const frames = somaFramesToEngine6PoseSamples(this.contract, rawSomaFrames, {
      footContacts,
      enableGroundClamp: true,
      enableFootLock: true,
      enableArmClearance: true,
      armClearanceExtraM: this.armClearanceExtraM,
    });
    const somaFrames = syncSomaFramesToEngine6Root(this.contract, rawSomaFrames, frames);
    const elapsed = this.nowMsFn() - t0;
    if (elapsed >= 2) {
      noteWorld3DGameplaySpike('MotionBricks retarget', elapsed);
    }
    return { frames, somaFrames };
  }

  private async requestSidecarChunk(
    intent: Exclude<WorldMotionIntent, { kind: 'suspended' }>,
    context: SomaPose[],
  ) {
    const posScale = computeSomaPositionScale(this.contract);
    const lastPose = context[context.length - 1];
    const rootPos: [number, number] = [lastPose?.[0]?.[0] ?? 0, lastPose?.[0]?.[2] ?? 0];

    const startedMs = this.nowMsFn();
    if (intent.kind === 'locomotion') {
      // Scale World3D meter/sec speed into SOMA's 1.8m coordinate frame while heading forward (+Z).
      const somaSpeed = clamp(intent.speedMps * posScale, 0.8, 4.8);
      const res = await this.generateLocomotionFn({
        context,
        mode: intent.mode,
        speed: somaSpeed,
        position: rootPos,
        heading: 0,
        facing: 0,
        allowedTokenCounts: [8, 10, 12],
        correctGeneratedDiff: true,
      });
      this.lastLatencyMs = Math.round(this.nowMsFn() - startedMs);
      return res;
    }

    const res = await this.generateActionFn({
      context,
      action: intent.action,
      position: rootPos,
      heading: 0,
      speed: 1.0,
      correctGeneratedDiff: true,
    });
    this.lastLatencyMs = Math.round(this.nowMsFn() - startedMs);
    return res;
  }

  /**
   * Feeds cached Colab-baked SOMA clips into the monotonic playback stream when
   * the live GPU sidecar is offline, keeping loop runway topped up smoothly.
   */
  private pumpBakedFallback(
    intent: Exclude<WorldMotionIntent, { kind: 'suspended' }>,
  ): void {
    if (!this.bakedLibrary || this.disposed) return;

    const clip = this.bakedLibrary.findClipForIntent(
      intent.kind === 'locomotion'
        ? { kind: 'locomotion', mode: intent.mode, speedMps: intent.speedMps }
        : { kind: 'action', action: intent.action },
    );
    if (!clip) return;

    const remaining = this.stream.getTimeRemainingSec(this.latestPlayheadSec);
    const needsSwitch = doesIntentRequireSplice(this.activeIntent, intent);
    const needsSeed = this.stream.chunkCount === 0 || !this.canSampleStream();

    if (!needsSeed && !needsSwitch && remaining >= this.prefetchRunwaySec) {
      return;
    }

    const bakedChunk = this.bakedLibrary.toEngine6Samples(
      clip,
      this.contract,
      this.armClearanceExtraM,
    );
    if (bakedChunk.frames.length === 0) return;

    if (needsSeed || this.latestPlayheadSec > this.stream.durationSec - 0.04) {
      const anchorSec = this.latestPlayheadSec;
      this.stream.reset();
      this.streamStartTimeSec = anchorSec;
      this.stream.appendChunk(bakedChunk, anchorSec);
    } else if (needsSwitch) {
      const cutSec = Math.min(this.stream.durationSec, this.latestPlayheadSec + SPLICE_LEAD_SEC);
      this.stream.spliceFromTime(cutSec, bakedChunk);
    } else {
      this.stream.appendChunk(bakedChunk);
    }

    this.activeIntent = intent;
    this.activeSource = 'baked';
    this.ensureClipAttached();
  }

  private handleRequestFailure(err: unknown): void {
    this.lastError = err instanceof Error ? err.message : String(err);
    this.consecutiveFailures += 1;

    // Immediately drop offline if unreachable, or after two consecutive runtime failures.
    if (err instanceof MotionBricksUnavailableError || this.consecutiveFailures >= 2) {
      this.sidecarOnline = false;
      this.lastHealthCheckMs = this.nowMsFn();
    }
  }

  private async fetchAndAppendChunk(
    intent: Exclude<WorldMotionIntent, { kind: 'suspended' }>,
    isFreshSeed: boolean,
  ): Promise<void> {
    if (this.disposed || this.busy) return;
    this.busy = true;

    try {
      const liveContext = !isFreshSeed ? this.stream.getNextChunkContext() : null;
      const context =
        liveContext ?? this.buildProceduralContext(intent.seedMotion, this.latestPlayheadSec);

      const res = await this.requestSidecarChunk(intent, context);
      if (this.disposed || this.latestIntent.kind === 'suspended') return;

      const synced = this.retargetFrames(res.frames, res.foot_contacts);
      if (synced.frames.length === 0) return;

      // Re-anchor fresh seeds (or caught-up streams) to the current monotonic playhead
      // so the clip never inserts a chunk back in the past at t = 0.
      const needsReanchor =
        isFreshSeed ||
        this.stream.chunkCount === 0 ||
        this.latestPlayheadSec > this.stream.durationSec - 0.04;

      if (needsReanchor) {
        const anchorSec = this.latestPlayheadSec;
        this.stream.reset();
        this.streamStartTimeSec = anchorSec;
        this.stream.appendChunk(
          {
            frames: synced.frames,
            somaFrames: synced.somaFrames,
            footContacts: res.foot_contacts,
            sampleRate: res.sample_rate,
            transitionEarlyFrames: res.transition_early_by_frames ?? 2,
          },
          anchorSec,
        );
      } else {
        this.stream.appendChunk({
          frames: synced.frames,
          somaFrames: synced.somaFrames,
          footContacts: res.foot_contacts,
          sampleRate: res.sample_rate,
          transitionEarlyFrames: res.transition_early_by_frames ?? 2,
        });
      }

      this.activeIntent = intent;
      this.activeSource = 'live';
      this.consecutiveFailures = 0;
      this.lastError = null;
      this.ensureClipAttached();
    } catch (err) {
      if (!this.disposed) {
        this.handleRequestFailure(err);
      }
    } finally {
      this.busy = false;
      // If movement/idle changed while waiting on this chunk, immediately splice to catch up.
      if (
        !this.disposed &&
        this.pendingSplice &&
        this.sidecarOnline &&
        this.latestIntent.kind !== 'suspended' &&
        doesIntentRequireSplice(this.activeIntent, this.latestIntent)
      ) {
        this.pendingSplice = false;
        void this.fetchAndSpliceChunk(this.latestIntent);
      } else {
        this.pendingSplice = false;
      }
    }
  }

  private async fetchAndSpliceChunk(
    intent: Exclude<WorldMotionIntent, { kind: 'suspended' }>,
  ): Promise<void> {
    if (this.disposed || this.busy) return;
    this.busy = true;
    this.pendingSplice = false;

    try {
      const liveContext = this.stream.getLiveSomaContext(this.latestPlayheadSec);
      const context =
        liveContext ?? this.buildProceduralContext(intent.seedMotion, this.latestPlayheadSec);

      const res = await this.requestSidecarChunk(intent, context);
      if (this.disposed || this.latestIntent.kind === 'suspended') return;

      const synced = this.retargetFrames(res.frames, res.foot_contacts);
      if (synced.frames.length === 0) return;

      if (this.latestPlayheadSec > this.stream.durationSec - 0.04) {
        const anchorSec = this.latestPlayheadSec;
        this.stream.reset();
        this.streamStartTimeSec = anchorSec;
        this.stream.appendChunk(
          {
            frames: synced.frames,
            somaFrames: synced.somaFrames,
            footContacts: res.foot_contacts,
            sampleRate: res.sample_rate,
            transitionEarlyFrames: res.transition_early_by_frames ?? 2,
          },
          anchorSec,
        );
      } else {
        const cutSec = Math.min(this.stream.durationSec, this.latestPlayheadSec + SPLICE_LEAD_SEC);
        this.stream.spliceFromTime(cutSec, {
          frames: synced.frames,
          somaFrames: synced.somaFrames,
          footContacts: res.foot_contacts,
          sampleRate: res.sample_rate,
          transitionEarlyFrames: res.transition_early_by_frames ?? 2,
        });
      }

      this.activeIntent = intent;
      this.activeSource = 'live';
      this.consecutiveFailures = 0;
      this.lastError = null;
      this.ensureClipAttached();
    } catch (err) {
      if (!this.disposed) {
        this.handleRequestFailure(err);
      }
    } finally {
      this.busy = false;
      if (
        !this.disposed &&
        this.pendingSplice &&
        this.sidecarOnline &&
        this.latestIntent.kind !== 'suspended' &&
        doesIntentRequireSplice(this.activeIntent, this.latestIntent)
      ) {
        this.pendingSplice = false;
        void this.fetchAndSpliceChunk(this.latestIntent);
      } else {
        this.pendingSplice = false;
      }
    }
  }
}
