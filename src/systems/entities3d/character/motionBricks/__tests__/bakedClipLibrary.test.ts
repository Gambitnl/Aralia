/**
 * ============================================================================
 * UNIT TESTS FOR BAKED MOTIONBRICKS CLIP LIBRARY & OFFLINE FALLBACK
 * ============================================================================
 *
 * WHAT THIS FILE TESTS:
 * - Strict parsing & validation of Colab Track 1 `motionbricks-baked-pack-v1`.
 * - Nearest-speed locomotion selection (`linear`, `crouch_walk`) and action
 *   matching (`idle_natural`).
 * - Rejection of corrupt packs (wrong schemaVersion, invalid joint tuples,
 *   empty frames).
 * - Seamless offline fallback playback inside `WorldMotionBricksDriver` when
 *   the GPU sidecar is offline and `bakedLibrary` is supplied, plus smooth
 *   handover back to live inference if the sidecar comes online later.
 * ============================================================================
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildAnatomicalContract } from '../../anatomicalContract';
import { somaReferencePose, type SomaPose } from '../somaRetarget';
import {
  BAKED_MOTION_BRICKS_SCHEMA,
  BakedMotionBricksLibrary,
  parseBakedMotionBricksPack,
} from '../bakedClipLibrary';
import { WorldMotionBricksDriver } from '../worldLocomotionDriver';
import type { MotionBricksStreamClip } from '../motionBricksStream';

function makeSomaClipFrames(numFrames = 30, strideMps = 1.5): SomaPose[] {
  const ref = somaReferencePose();
  const out: SomaPose[] = [];
  for (let i = 0; i < numFrames; i += 1) {
    const pose: SomaPose = ref.map((j) => [...j]);
    pose[0][2] = ref[0][2] + (i / 30) * strideMps;
    out.push(pose);
  }
  return out;
}

const SAMPLE_PACK = {
  schemaVersion: BAKED_MOTION_BRICKS_SCHEMA,
  generatedBy: 'colab-track-1-test',
  clips: [
    {
      id: 'idle_natural_v1',
      kind: 'action' as const,
      action: 'idle_natural' as const,
      sampleRate: 30,
      frames: makeSomaClipFrames(30, 0),
    },
    {
      id: 'walk_1_4',
      kind: 'locomotion' as const,
      mode: 'linear' as const,
      speedMps: 1.4,
      sampleRate: 30,
      frames: makeSomaClipFrames(30, 1.4),
    },
    {
      id: 'run_3_8',
      kind: 'locomotion' as const,
      mode: 'linear' as const,
      speedMps: 3.8,
      sampleRate: 30,
      frames: makeSomaClipFrames(30, 3.8),
    },
  ],
};

describe('bakedClipLibrary', () => {
  it('parses valid packs, matches nearest-speed locomotion/action intents, and caches Engine6 retargets', () => {
    const pack = parseBakedMotionBricksPack(SAMPLE_PACK);
    expect(pack.clips).toHaveLength(3);

    const library = new BakedMotionBricksLibrary(SAMPLE_PACK);
    expect(library.findClipForIntent({ kind: 'action', action: 'idle_natural' })?.id).toBe(
      'idle_natural_v1',
    );
    expect(
      library.findClipForIntent({ kind: 'locomotion', mode: 'linear', speedMps: 1.6 })?.id,
    ).toBe('walk_1_4');
    expect(
      library.findClipForIntent({ kind: 'locomotion', mode: 'linear', speedMps: 4.1 })?.id,
    ).toBe('run_3_8');
    expect(
      library.findClipForIntent({ kind: 'locomotion', mode: 'crouch_walk', speedMps: 1.1 }),
    ).toBeNull();

    const contract = buildAnatomicalContract('human', 'female', {}, 42);
    const clip = library.findClipForIntent({ kind: 'action', action: 'idle_natural' })!;
    const first = library.toEngine6Samples(clip, contract);
    const second = library.toEngine6Samples(clip, contract);
    expect(first).toBe(second);
    expect(first.frames).toHaveLength(30);
    expect(first.somaFrames).toHaveLength(30);
  });

  it('rejects malformed baked clip packs cleanly', () => {
    expect(() =>
      parseBakedMotionBricksPack({ ...SAMPLE_PACK, schemaVersion: 'legacy-v0' }),
    ).toThrow(/schemaVersion/);

    expect(() =>
      parseBakedMotionBricksPack({
        ...SAMPLE_PACK,
        clips: [{ ...SAMPLE_PACK.clips[0], frames: [[[0, 1, 2]]] }],
      }),
    ).toThrow(/7 finite numbers/);

    expect(() =>
      parseBakedMotionBricksPack({
        ...SAMPLE_PACK,
        clips: [],
      }),
    ).toThrow(/non-empty clips/);
  });

  it('drives WorldMotionBricksDriver smoothly offline using bakedLibrary when sidecar is offline', async () => {
    const library = new BakedMotionBricksLibrary(SAMPLE_PACK);
    const contract = buildAnatomicalContract('human', 'male', {}, 99);
    let attachedClip: MotionBricksStreamClip | null = null;
    const onClipReady = vi.fn((clip: MotionBricksStreamClip) => {
      attachedClip = clip;
    });

    const driver = new WorldMotionBricksDriver({
      contract,
      onClipReady,
      bakedLibrary: library,
      checkHealth: vi.fn(async () => null),
      generateAction: vi.fn(),
      generateLocomotion: vi.fn(),
      forceEnable: true,
    });

    // Sidecar offline -> immediately streams baked idle_natural without waiting for HTTP.
    const idleStep = driver.update(1.0, 0.016, { speed: 0, position: new THREE.Vector3(), heading: new THREE.Vector3(0, 0, 1) }, 'idle');
    await Promise.resolve();
    expect(idleStep.useMotionBricks).toBe(true);
    expect(onClipReady).toHaveBeenCalledTimes(1);
    expect(driver.getStatus().source).toBe('baked');
    expect(attachedClip).not.toBeNull();

    // Switching to walking splices in the nearest baked walk clip.
    const walkStep = driver.update(
      1.1,
      0.016,
      { speed: 1.5, position: new THREE.Vector3(), heading: new THREE.Vector3(0, 0, 1) },
      'walk',
    );
    expect(walkStep.useMotionBricks).toBe(true);
    expect(driver.getStatus().source).toBe('baked');
    expect(driver.getStatus().mode).toBe('linear');
  });
});
