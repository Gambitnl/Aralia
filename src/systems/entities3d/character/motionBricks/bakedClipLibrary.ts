/**
 * ============================================================================
 * COLAB GPU FACTORY — BAKED MOTIONBRICKS CLIP PACK LOADER
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Loads, validates, and indexes pre-generated `motionbricks-baked-pack-v1`
 * 77-joint SOMA animation packs exported by Colab Track 1 (`01_motionbricks_
 * clip_factory.ipynb`), and retargets any selected clip onto a character's
 * `AnatomicalContract` via `somaFramesToEngine6PoseSamples()` +
 * `syncSomaFramesToEngine6Root()`.
 *
 * WHY IT EXISTS:
 * Running the MotionBricks GPU neural sidecar locally requires Python + CUDA on
 * port 8791. Baking seam-blended SOMA loops in Colab once lets players and CI
 * get neural locomotion and idle animations even when the local sidecar is off.
 *
 * HOW IT CONNECTS:
 * - Consumed optionally by `WorldMotionBricksDriver` (`worldLocomotionDriver.ts`).
 * - Reuses `somaFramesToEngine6PoseSamples` & `syncSomaFramesToEngine6Root`
 *   from `./somaRetarget`.
 * ============================================================================
 */

import type { AnatomicalContract } from '../anatomicalContract';
import type { MotionBricksActionName, MotionBricksLocomotionMode } from './motionBricksClient';
import type { FootContactTuple, StreamChunkInput } from './motionBricksStream';
import {
  somaFramesToEngine6PoseSamples,
  syncSomaFramesToEngine6Root,
  type SomaPose,
} from './somaRetarget';

export const BAKED_MOTION_BRICKS_SCHEMA = 'motionbricks-baked-pack-v1';

export interface BakedMotionBricksClip {
  id: string;
  kind: 'locomotion' | 'action';
  mode?: MotionBricksLocomotionMode;
  action?: MotionBricksActionName;
  speedMps?: number;
  sampleRate: number;
  loopSeamless?: boolean;
  transitionEarlyFrames?: number;
  footContacts?: FootContactTuple[];
  frames: SomaPose[];
}

export interface BakedMotionBricksPack {
  schemaVersion: typeof BAKED_MOTION_BRICKS_SCHEMA;
  generatedBy?: string;
  clips: BakedMotionBricksClip[];
}

export type BakedClipIntentQuery =
  | { kind: 'action'; action: MotionBricksActionName }
  | { kind: 'locomotion'; mode: MotionBricksLocomotionMode; speedMps: number };

// ============================================================================
// Pack Parser & Validation
// ============================================================================

/**
 * Parses and strictly validates a Colab-exported MotionBricks baked clip pack,
 * ensuring finite 7-float joint transforms (`[x,y,z,qx,qy,qz,qw]`) on every frame.
 */
export function parseBakedMotionBricksPack(input: unknown): BakedMotionBricksPack {
  if (!input || typeof input !== 'object') {
    throw new Error('bakedClipLibrary: pack must be an object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schemaVersion !== BAKED_MOTION_BRICKS_SCHEMA) {
    throw new Error(
      `bakedClipLibrary: invalid schemaVersion "${String(obj.schemaVersion)}" (expected "${BAKED_MOTION_BRICKS_SCHEMA}")`,
    );
  }
  if (!Array.isArray(obj.clips) || obj.clips.length === 0) {
    throw new Error('bakedClipLibrary: pack must contain a non-empty clips array');
  }

  const parsedClips: BakedMotionBricksClip[] = obj.clips.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new Error(`bakedClipLibrary: clips[${idx}] must be an object`);
    }
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== 'string' || !c.id.trim()) {
      throw new Error(`bakedClipLibrary: clips[${idx}] missing non-empty id`);
    }
    if (c.kind !== 'locomotion' && c.kind !== 'action') {
      throw new Error(`bakedClipLibrary: clip "${c.id}" has invalid kind "${String(c.kind)}"`);
    }
    if (typeof c.sampleRate !== 'number' || !Number.isFinite(c.sampleRate) || c.sampleRate <= 0) {
      throw new Error(`bakedClipLibrary: clip "${c.id}" must have positive sampleRate`);
    }
    if (!Array.isArray(c.frames) || c.frames.length === 0) {
      throw new Error(`bakedClipLibrary: clip "${c.id}" must have non-empty frames`);
    }

    const frames: SomaPose[] = c.frames.map((rawFrame, fIdx) => {
      if (!Array.isArray(rawFrame) || rawFrame.length === 0) {
        throw new Error(`bakedClipLibrary: clip "${c.id}" frame ${fIdx} is empty`);
      }
      return rawFrame.map((rawJoint, jIdx) => {
        if (
          !Array.isArray(rawJoint) ||
          rawJoint.length !== 7 ||
          !rawJoint.every((n) => typeof n === 'number' && Number.isFinite(n))
        ) {
          throw new Error(
            `bakedClipLibrary: clip "${c.id}" frame ${fIdx} joint ${jIdx} must have 7 finite numbers`,
          );
        }
        return [...(rawJoint as number[])];
      });
    });

    const footContacts = Array.isArray(c.footContacts)
      ? c.footContacts.map((fc, fIdx) => {
          if (
            !Array.isArray(fc) ||
            fc.length !== 4 ||
            !fc.every((n) => typeof n === 'number' && Number.isFinite(n))
          ) {
            throw new Error(
              `bakedClipLibrary: clip "${c.id}" footContacts[${fIdx}] must have 4 finite numbers`,
            );
          }
          return [fc[0], fc[1], fc[2], fc[3]] as FootContactTuple;
        })
      : undefined;

    return {
      id: c.id.trim(),
      kind: c.kind,
      mode: typeof c.mode === 'string' ? (c.mode as MotionBricksLocomotionMode) : undefined,
      action: typeof c.action === 'string' ? (c.action as MotionBricksActionName) : undefined,
      speedMps:
        typeof c.speedMps === 'number' && Number.isFinite(c.speedMps) ? c.speedMps : undefined,
      sampleRate: c.sampleRate,
      loopSeamless: typeof c.loopSeamless === 'boolean' ? c.loopSeamless : true,
      transitionEarlyFrames:
        typeof c.transitionEarlyFrames === 'number' && Number.isFinite(c.transitionEarlyFrames)
          ? Math.max(0, Math.round(c.transitionEarlyFrames))
          : 2,
      footContacts,
      frames,
    };
  });

  return {
    schemaVersion: BAKED_MOTION_BRICKS_SCHEMA,
    generatedBy: typeof obj.generatedBy === 'string' ? obj.generatedBy : undefined,
    clips: parsedClips,
  };
}

// ============================================================================
// Runtime Clip Selector & Retargeter
// ============================================================================

/**
 * Holds a validated Colab clip pack and caches per-contract Engine #6 retargets
 * so offline playback swaps clips with zero repeated retarget work per loop.
 */
export class BakedMotionBricksLibrary {
  readonly pack: BakedMotionBricksPack;
  private readonly cache = new Map<string, StreamChunkInput>();

  constructor(packInput: unknown) {
    this.pack = parseBakedMotionBricksPack(packInput);
  }

  /**
   * Finds the best matching baked clip for the player's current intent: exact
   * action name for actions, or matching locomotion mode ordered by nearest
   * authored speed (`speedMps`).
   */
  findClipForIntent(query: BakedClipIntentQuery): BakedMotionBricksClip | null {
    if (query.kind === 'action') {
      return (
        this.pack.clips.find((c) => c.kind === 'action' && c.action === query.action) ?? null
      );
    }

    const candidates = this.pack.clips.filter(
      (c) => c.kind === 'locomotion' && c.mode === query.mode,
    );
    if (candidates.length === 0) return null;

    let best = candidates[0];
    let bestDiff = Math.abs((best.speedMps ?? query.speedMps) - query.speedMps);
    for (let i = 1; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      const diff = Math.abs((candidate.speedMps ?? query.speedMps) - query.speedMps);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return best;
  }

  /**
   * Retargets `clip` onto `contract` once and caches the resulting
   * `StreamChunkInput` so looping offline chunks reuses the solved bone curves.
   */
  toEngine6Samples(
    clip: BakedMotionBricksClip,
    contract: AnatomicalContract,
    armClearanceExtraM = 0.025,
  ): StreamChunkInput {
    const cacheKey = `${clip.id}|${contract.raceId}|${contract.sex}|${contract.seed}|${armClearanceExtraM.toFixed(4)}`;
    const existing = this.cache.get(cacheKey);
    if (existing) return existing;

    const frames = somaFramesToEngine6PoseSamples(contract, clip.frames, {
      footContacts: clip.footContacts,
      enableGroundClamp: true,
      enableFootLock: true,
      enableArmClearance: true,
      armClearanceExtraM,
    });
    const somaFrames = syncSomaFramesToEngine6Root(contract, clip.frames, frames);

    const chunk: StreamChunkInput = {
      frames,
      somaFrames,
      footContacts: clip.footContacts,
      sampleRate: clip.sampleRate,
      transitionEarlyFrames: clip.transitionEarlyFrames ?? 2,
    };
    this.cache.set(cacheKey, chunk);
    return chunk;
  }
}
