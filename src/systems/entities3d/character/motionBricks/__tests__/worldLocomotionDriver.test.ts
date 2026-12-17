/**
 * @file worldLocomotionDriver.test.ts
 *
 * Tests `WorldMotionBricksDriver` in pure TypeScript without needing a real GPU or
 * running Python sidecar process. Verifies offline fallback, non-zero playhead clock
 * anchoring, mid-stride walk/sprint/crouch splicing, proactive chunk prefetching,
 * RPG emote suspension, disconnect/reconnect recovery, and clean disposal.
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildAnatomicalContract } from '../../anatomicalContract';
import type { LocomotionState } from '../../../three/gaits/poseUtils';
import { MotionBricksUnavailableError } from '../motionBricksClient';
import type { MotionBricksStreamClip } from '../motionBricksStream';
import { somaReferencePose, type SomaPose } from '../somaRetarget';
import { WorldMotionBricksDriver } from '../worldLocomotionDriver';

// ============================================================================
// Synthetic SOMA Motion Helpers
// ============================================================================
// Builds valid 30-frame 77-joint SOMA clips advancing forward along +Z so every
// unit test exercises real retargeting and stream splicing without network calls.
// ============================================================================

function makeFakeSomaFrames(
  numFrames = 30,
  startZ = 0,
  strideMetersPerSec = 1.5,
): SomaPose[] {
  const ref = somaReferencePose();
  const out: SomaPose[] = [];
  for (let i = 0; i < numFrames; i++) {
    const pose: SomaPose = ref.map((j) => [...j]);
    // Advance Hips slightly along +Z across the 1-second chunk.
    pose[0][2] = ref[0][2] + startZ + (i / 30) * strideMetersPerSec;
    out.push(pose);
  }
  return out;
}

function makeLoco(speed: number, gesture?: LocomotionState['gesture']): LocomotionState {
  return {
    speed,
    position: new THREE.Vector3(0, 0, 0),
    heading: new THREE.Vector3(0, 0, 1),
    gesture,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

// ============================================================================
// Driver Behavior Suite
// ============================================================================

describe('WorldMotionBricksDriver', () => {
  it('stays procedural when sidecar is offline and retries health only after healthRetryMs', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 42);
    let now = 1000;
    const checkHealth = vi.fn(async () => null);
    const generateAction = vi.fn();
    const generateLocomotion = vi.fn();
    const onClipReady = vi.fn();

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady,
      checkHealth,
      generateAction,
      generateLocomotion,
      nowMs: () => now,
      healthRetryMs: 8000,
      forceEnable: true,
    });

    // First frame probes health and stays procedural.
    const r1 = driver.update(1.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(r1.useMotionBricks).toBe(false);
    expect(checkHealth).toHaveBeenCalledTimes(1);

    // Frames within the 8-second cooldown do not spam `/health`.
    now = 5000;
    const r2 = driver.update(1.1, 0.016, makeLoco(1.5), 'walk');
    await flushMicrotasks();
    expect(r2.useMotionBricks).toBe(false);
    expect(checkHealth).toHaveBeenCalledTimes(1);

    // Once `healthRetryMs` elapses, the driver probes health again.
    now = 9500;
    driver.update(1.2, 0.016, makeLoco(1.5), 'walk');
    await flushMicrotasks();
    expect(checkHealth).toHaveBeenCalledTimes(2);
    expect(onClipReady).not.toHaveBeenCalled();
    expect(driver.getStatus().sidecarOnline).toBe(false);
    expect(driver.getStatus().active).toBe(false);
  });

  it('anchors the initial chunk to a non-zero playheadSec and samples valid bone transforms', async () => {
    const contract = buildAnatomicalContract('human', 'female', {}, 77);
    let attachedClip: MotionBricksStreamClip | null = null;
    let now = 0;

    const checkHealth = vi.fn(async () => ({ ok: true, joints: 77, sample_rate: 30 }));
    const generateAction = vi.fn(async () => {
      const frames = makeFakeSomaFrames(30, 0, 0);
      return {
        num_frames: frames.length,
        sample_rate: 30,
        frames,
        foot_contacts: frames.map(() => [1, 1, 1, 1] as [number, number, number, number]),
        transition_early_by_frames: 2,
      };
    });

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady: (clip) => {
        attachedClip = clip;
      },
      checkHealth,
      generateAction,
      generateLocomotion: vi.fn(),
      nowMs: () => now,
      forceEnable: true,
    });

    // Frame 1 at playhead 12.5s triggers health check.
    expect(driver.update(12.5, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(false);
    await flushMicrotasks();
    expect(driver.getStatus().sidecarOnline).toBe(true);

    // Frame 2 at playhead 12.52s sees sidecar online and requests the initial idle chunk.
    expect(driver.update(12.52, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(false);
    await flushMicrotasks();

    expect(generateAction).toHaveBeenCalledTimes(1);
    expect(attachedClip).not.toBeNull();

    // Verify chunk anchored cleanly around 12.52s so playback starts immediately without jumping back to t=0.
    const nextRes = driver.update(12.55, 0.016, makeLoco(0), 'idle');
    expect(nextRes.useMotionBricks).toBe(true);

    const sample = attachedClip!.sample(12.55);
    expect(sample).not.toBeNull();
    for (const q of Object.values(sample!.quaternions ?? {})) {
      for (const v of q) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
    expect(sample!.hipPositionOffset.every((n) => Number.isFinite(n))).toBe(true);
  });

  it('splices mid-stride across idle -> walk -> sprint -> crouch transitions', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 12);
    const locoCalls: Array<{ mode?: string; speed?: number }> = [];
    const actionCalls: Array<{ action: string }> = [];

    const checkHealth = vi.fn(async () => ({ ok: true, joints: 77, sample_rate: 30 }));
    const generateAction = vi.fn(async (req: { action: string }) => {
      actionCalls.push({ action: req.action });
      const frames = makeFakeSomaFrames(30, 0, 0);
      return {
        num_frames: frames.length,
        sample_rate: 30,
        frames,
        foot_contacts: frames.map(() => [1, 1, 1, 1] as [number, number, number, number]),
        transition_early_by_frames: 2,
      };
    });
    const generateLocomotion = vi.fn(async (req: { mode?: string; speed?: number; context: SomaPose[] }) => {
      locoCalls.push({ mode: req.mode, speed: req.speed });
      const lastZ = req.context[req.context.length - 1]?.[0]?.[2] ?? 0;
      const frames = makeFakeSomaFrames(36, lastZ, req.speed ?? 1.5);
      return {
        num_frames: frames.length,
        sample_rate: 30,
        frames,
        foot_contacts: frames.map(() => [1, 0, 1, 0] as [number, number, number, number]),
        transition_early_by_frames: 2,
        phase: 0,
        clip_duration: 1.2,
      };
    });

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady: vi.fn(),
      checkHealth,
      generateAction,
      generateLocomotion,
      forceEnable: true,
    });

    // Bring online and seed initial idle chunk.
    driver.update(5.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    driver.update(5.02, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(actionCalls.map((c) => c.action)).toEqual(['idle_natural']);

    // Walk at 1.5 m/s triggers an immediate linear locomotion splice.
    driver.update(5.05, 0.016, makeLoco(1.5), 'walk');
    await flushMicrotasks();
    expect(locoCalls.length).toBe(1);
    expect(locoCalls[0].mode).toBe('linear');

    // Sprinting (> 0.65 m/s speed increase) splices to faster locomotion.
    driver.update(5.1, 0.016, makeLoco(3.8), 'run');
    await flushMicrotasks();
    expect(locoCalls.length).toBe(2);
    expect(locoCalls[1].mode).toBe('linear');
    expect(locoCalls[1].speed).toBeGreaterThan(locoCalls[0].speed!);

    // Stealth sneak while moving switches mode to `crouch_walk`.
    driver.update(5.15, 0.016, makeLoco(1.1, 'stealth_sneak'), 'stealth_sneak');
    await flushMicrotasks();
    expect(locoCalls.length).toBe(3);
    expect(locoCalls[2].mode).toBe('crouch_walk');

    // Stopping in stealth splices to `crouch_idle`.
    driver.update(5.2, 0.016, makeLoco(0, 'stealth_sneak'), 'stealth_sneak');
    await flushMicrotasks();
    expect(actionCalls.map((c) => c.action)).toEqual(['idle_natural', 'crouch_idle']);
  });

  it('proactively prefetches follow-on chunks before buffered runway runs out', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 99);
    let calls = 0;

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady: vi.fn(),
      checkHealth: vi.fn(async () => ({ ok: true, joints: 77, sample_rate: 30 })),
      generateAction: vi.fn(),
      generateLocomotion: vi.fn(async (req) => {
        calls++;
        const startZ = req.context[req.context.length - 1]?.[0]?.[2] ?? 0;
        const frames = makeFakeSomaFrames(30, startZ, 1.5); // 27/30 = 0.9s handoff
        return {
          num_frames: frames.length,
          sample_rate: 30,
          frames,
          foot_contacts: frames.map(() => [1, 0, 1, 0] as [number, number, number, number]),
          transition_early_by_frames: 2,
          phase: 0,
          clip_duration: 1.0,
        };
      }),
      prefetchRunwaySec: 0.65,
      forceEnable: true,
    });

    driver.update(2.0, 0.016, makeLoco(1.5), 'walk');
    await flushMicrotasks();
    driver.update(2.02, 0.016, makeLoco(1.5), 'walk');
    await flushMicrotasks();
    expect(calls).toBe(1);

    // Advance into the chunk so remaining runway drops below 0.65s -> triggers background prefetch.
    const step = driver.update(2.4, 0.016, makeLoco(1.5), 'walk');
    expect(step.useMotionBricks).toBe(true);
    await flushMicrotasks();
    expect(calls).toBe(2);
    expect(driver.getStatus().chunkCount).toBe(2);
  });

  it('suspends for swimming or spellcasting emotes and cleanly resumes afterward', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 55);
    const generateAction = vi.fn(async () => {
      const frames = makeFakeSomaFrames(30, 0, 0);
      return {
        num_frames: frames.length,
        sample_rate: 30,
        frames,
        transition_early_by_frames: 2,
      };
    });

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady: vi.fn(),
      checkHealth: vi.fn(async () => ({ ok: true, joints: 77, sample_rate: 30 })),
      generateAction,
      generateLocomotion: vi.fn(),
      forceEnable: true,
    });

    // Establish active neural idle.
    driver.update(1.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    driver.update(1.02, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(driver.update(1.05, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(true);

    // Entering water swimming or casting an emote suspends MotionBricks cleanly.
    const swimRes = driver.update(1.1, 0.016, makeLoco(1.2, 'swim_tread'), 'swim_tread');
    expect(swimRes.useMotionBricks).toBe(false);
    expect(driver.getStatus().mode).toBe('suspended');
    expect(driver.getStatus().chunkCount).toBe(0);

    const spellRes = driver.update(1.5, 0.016, makeLoco(0, 'spell_cast'), 'spell_cast');
    expect(spellRes.useMotionBricks).toBe(false);

    // Returning to land idle seeds a new chunk anchored to the post-emote playhead (3.0s).
    driver.update(3.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(generateAction).toHaveBeenCalledTimes(2);
    expect(driver.update(3.02, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(true);
  });

  it('falls back gracefully on mid-session disconnect and reconnects when health returns', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 88);
    let now = 0;
    let failRequests = false;
    let onlineHealth = true;

    const generateAction = vi.fn(async () => {
      if (failRequests) {
        throw new MotionBricksUnavailableError('sidecar down');
      }
      const frames = makeFakeSomaFrames(30, 0, 0);
      return {
        num_frames: frames.length,
        sample_rate: 30,
        frames,
        transition_early_by_frames: 2,
      };
    });

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady: vi.fn(),
      checkHealth: vi.fn(async () => (onlineHealth ? { ok: true, joints: 77, sample_rate: 30 } : null)),
      generateAction,
      generateLocomotion: vi.fn(),
      nowMs: () => now,
      healthRetryMs: 5000,
      prefetchRunwaySec: 0.5,
      forceEnable: true,
    });

    driver.update(1.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    driver.update(1.02, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(driver.update(1.05, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(true);

    // Sidecar shuts down right as prefetch begins.
    failRequests = true;
    onlineHealth = false;
    now = 500;
    // Still plays remaining buffered frames smoothly until runway drains!
    const whileBuffered = driver.update(1.5, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(whileBuffered.useMotionBricks).toBe(true);
    expect(driver.getStatus().sidecarOnline).toBe(false);

    // Once buffered runway finishes at t=2.0s, smoothly falls back to procedural without stalling.
    const drained = driver.update(2.0, 0.016, makeLoco(0), 'idle');
    expect(drained.useMotionBricks).toBe(false);

    // Sidecar comes back later -> health probe succeeds after retry interval and re-enables neural motion.
    onlineHealth = true;
    failRequests = false;
    now = 6000;
    driver.update(6.0, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(driver.getStatus().sidecarOnline).toBe(true);

    driver.update(6.02, 0.016, makeLoco(0), 'idle');
    await flushMicrotasks();
    expect(driver.update(6.05, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(true);
  });

  it('ignores late in-flight responses cleanly after dispose()', async () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 91);
    let resolveHealth!: (v: { ok: boolean; joints: number; sample_rate: number } | null) => void;
    const onClipReady = vi.fn();

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady,
      checkHealth: vi.fn(
        () =>
          new Promise<{ ok: boolean; joints: number; sample_rate: number } | null>((resolve) => {
            resolveHealth = resolve;
          }),
      ),
      generateAction: vi.fn(),
      generateLocomotion: vi.fn(),
      forceEnable: true,
    });

    driver.update(1.0, 0.016, makeLoco(0), 'idle');
    driver.dispose();
    resolveHealth({ ok: true, joints: 77, sample_rate: 30 });
    await flushMicrotasks();

    expect(driver.update(1.1, 0.016, makeLoco(0), 'idle').useMotionBricks).toBe(false);
    expect(onClipReady).not.toHaveBeenCalled();
  });
});
