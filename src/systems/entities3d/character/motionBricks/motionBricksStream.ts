// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Manages continuous, glitch-free streaming playback of MotionBricks neural
//   animation chunks on a single monotonic timeline.
//
// WHY IT EXISTS:
//   Each MotionBricks inference call generates roughly 1 to 2 seconds of
//   motion. Previously, the studio waited until a clip hit its end, then reset
//   playback back to t = 0 and looped from frame 0 while the next chunk was
//   fetching — causing visible pops, backward jumps, and rapid duplicate API
//   requests. This stream fixes all of that by:
//     - Keeping playback on a continuous forward clock with zero t = 0 resets
//     - Exposing remaining runway so the studio prefetches the next chunk early
//     - Sampling exact 4-frame SOMA context from the live playhead when switching
//       speed, steering, or locomotion modes mid-stride
//     - Blending smoothly across chunk seams with quaternion SLERP
//     - Providing live foot-contact telemetry and smooth root tracking for cameras
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx`
//   Depends on: `motionDriver.ts` (`ExternalMotionClip`), `somaRetarget.ts`,
//              `generatedClip.ts` (Catmull-Rom / in-place offset helpers), Three.js
// ============================================================================

import * as THREE from 'three';
import type { ExternalMotionClip } from '../motionDriver';
import { computeInPlaceHipOffsets } from './generatedClip';
import type { Engine6PoseSample, RetargetedFrame, SomaPose } from './somaRetarget';

// ============================================================================
// TYPES & INTERPOLATION HELPERS
// ============================================================================

export type FootContactTuple = [number, number, number, number];

export interface StreamChunkInput {
  /** Retargeted Engine #6 frames for this chunk (30 Hz). */
  frames: RetargetedFrame[];
  /** Raw 77-joint SOMA poses from the sidecar so future chunks can chain cleanly. */
  somaFrames: SomaPose[];
  /** Optional [leftHeel, leftToe, rightHeel, rightToe] contacts (0..1) per frame. */
  footContacts?: FootContactTuple[];
  /** Sample rate in Hz (default 30). */
  sampleRate?: number;
  /** Frames before the end of this chunk where the next chunk takes over. */
  transitionEarlyFrames?: number;
}

interface InternalChunk {
  id: number;
  startTimeSec: number;
  handOffFrameIdx: number;
  endTimeSec: number;
  tailEndTimeSec: number;
  sampleRate: number;
  dt: number;
  frames: RetargetedFrame[];
  somaFrames: SomaPose[];
  footContacts?: FootContactTuple[];
  quats: Map<string, THREE.Quaternion>[];
  boneNames: string[];
  rawOffsets: [number, number, number][];
  inPlaceOffsets: [number, number, number][];
}

const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _qOut = new THREE.Quaternion();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function buildChunkQuatCache(frames: readonly RetargetedFrame[]): {
  quats: Map<string, THREE.Quaternion>[];
  boneNames: string[];
} {
  const prevByBone = new Map<string, THREE.Quaternion>();
  const boneSet = new Set<string>();
  const quats = frames.map((frame) => {
    const map = new Map<string, THREE.Quaternion>();
    for (const [name, qArr] of Object.entries(frame.quaternions)) {
      boneSet.add(name);
      const q = new THREE.Quaternion(qArr[0], qArr[1], qArr[2], qArr[3]).normalize();
      const prev = prevByBone.get(name);
      if (prev && prev.dot(q) < 0) {
        q.set(-q.x, -q.y, -q.z, -q.w);
      }
      prevByBone.set(name, q.clone());
      map.set(name, q);
    }
    return map;
  });
  return { quats, boneNames: Array.from(boneSet) };
}

function slerpSomaPose(a: SomaPose, b: SomaPose, u: number): SomaPose {
  const out: SomaPose = new Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const ta = a[i];
    const tb = b[i] ?? ta;
    const px = ta[0] + (tb[0] - ta[0]) * u;
    const py = ta[1] + (tb[1] - ta[1]) * u;
    const pz = ta[2] + (tb[2] - ta[2]) * u;

    _qA.set(ta[3], ta[4], ta[5], ta[6]).normalize();
    _qB.set(tb[3], tb[4], tb[5], tb[6]).normalize();
    if (_qA.dot(_qB) < 0) {
      _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
    }
    _qA.slerp(_qB, u).normalize();
    out[i] = [px, py, pz, _qA.x, _qA.y, _qA.z, _qA.w];
  }
  return out;
}

// ============================================================================
// STREAMING MOTION CLIP CONTROLLER
// ============================================================================

/**
 * Continuous streaming `ExternalMotionClip` that splices incoming generated
 * MotionBricks chunks seamlessly along a monotonic clock, supports proactive
 * prefetching, live mid-stride re-targeting, and in-place treadmill inspection.
 */
export class MotionBricksStreamClip implements ExternalMotionClip {
  private chunks: InternalChunk[] = [];
  private nextChunkId = 1;
  private inPlace = false;
  private basePose?: (timeSec: number) => Engine6PoseSample | null;

  constructor(options?: {
    inPlace?: boolean;
    basePose?: (timeSec: number) => Engine6PoseSample | null;
  }) {
    this.inPlace = Boolean(options?.inPlace);
    this.basePose = options?.basePose;
  }

  /** Nominal total buffered duration from t = 0 to the end of the last queued chunk. */
  get durationSec(): number {
    if (this.chunks.length === 0) return 0;
    return this.chunks[this.chunks.length - 1].endTimeSec;
  }

  /** Number of chunks currently retained in the stream buffer. */
  get chunkCount(): number {
    return this.chunks.length;
  }

  /** Returns true when treadmill / in-place stabilization is enabled. */
  get isInPlace(): boolean {
    return this.inPlace;
  }

  /** Updates the optional procedural base pose callback (used for fingers/tail). */
  setBasePose(basePose?: (timeSec: number) => Engine6PoseSample | null): void {
    this.basePose = basePose;
  }

  /** Toggles in-place treadmill mode without interrupting or resetting playback. */
  setInPlace(enabled: boolean): void {
    this.inPlace = Boolean(enabled);
  }

  /** Clears all queued chunks (used when switching to a completely new preset). */
  reset(): void {
    this.chunks = [];
  }

  /**
   * Appends a newly generated chunk seamlessly onto the end of the stream,
   * starting at the previous chunk's handoff point (or at `startTimeSec` when
   * starting fresh or catching up after a brief delay).
   */
  appendChunk(input: StreamChunkInput, startTimeSecOverride?: number): void {
    if (input.frames.length === 0 || input.somaFrames.length === 0) return;

    const sampleRate = input.sampleRate ?? 30;
    const dt = 1 / sampleRate;
    const n = input.frames.length;
    const early = clamp(input.transitionEarlyFrames ?? 0, 0, Math.max(0, n - 2));
    const handOffFrameIdx = Math.max(1, n - 1 - early);

    const prev = this.chunks[this.chunks.length - 1];
    const startTimeSec =
      startTimeSecOverride !== undefined
        ? startTimeSecOverride
        : prev
          ? prev.endTimeSec
          : 0;
    const endTimeSec = startTimeSec + handOffFrameIdx * dt;
    const tailEndTimeSec = startTimeSec + (n - 1) * dt;

    const { quats, boneNames } = buildChunkQuatCache(input.frames);
    const rawOffsets = input.frames.map((f) => f.hipPositionOffset);
    const inPlaceOffsets = computeInPlaceHipOffsets(input.frames);

    this.chunks.push({
      id: this.nextChunkId++,
      startTimeSec,
      handOffFrameIdx,
      endTimeSec,
      tailEndTimeSec,
      sampleRate,
      dt,
      frames: input.frames,
      somaFrames: input.somaFrames,
      footContacts: input.footContacts,
      quats,
      boneNames,
      rawOffsets,
      inPlaceOffsets,
    });

    // Recompute smoothed in-place trend across the last two chunks together so
    // treadmill stabilization has zero discontinuity across the splice boundary.
    this.recomputeTailInPlaceOffsets();
  }

  /**
   * Discards any queued future chunks beyond `cutTimeSec` and schedules a new
   * chunk starting right at `cutTimeSec`. Used when steering or mode changes
   * mid-stride so the character reacts right away from its live pose.
   */
  spliceFromTime(cutTimeSec: number, input: StreamChunkInput): void {
    const safeCut = Math.max(0, cutTimeSec);
    // Keep only chunks that overlap or precede `safeCut`, and shorten the active
    // chunk's handoff boundary (both time and frame index) so blending and
    // in-place overlap smoothing align cleanly on the cut frame.
    const kept: InternalChunk[] = [];
    for (const c of this.chunks) {
      if (c.startTimeSec < safeCut) {
        if (c.endTimeSec > safeCut) {
          c.endTimeSec = safeCut;
          c.handOffFrameIdx = clamp(
            Math.round((safeCut - c.startTimeSec) / c.dt),
            1,
            Math.max(1, c.frames.length - 1),
          );
        }
        kept.push(c);
      }
    }
    this.chunks = kept;
    this.appendChunk(input, safeCut);
  }

  /** Drops old played chunks that are several seconds behind the playhead. */
  pruneBefore(playheadSec: number, keepHistorySec = 4.0): void {
    const cutoff = playheadSec - keepHistorySec;
    while (this.chunks.length > 2 && this.chunks[0].tailEndTimeSec < cutoff) {
      this.chunks.shift();
    }
  }

  /** Seconds of scheduled motion left before reaching the last chunk's handoff point. */
  getTimeRemainingSec(playheadSec: number): number {
    if (this.chunks.length === 0) return 0;
    const last = this.chunks[this.chunks.length - 1];
    return Math.max(0, last.endTimeSec - playheadSec);
  }

  /**
   * Returns the 4 SOMA context poses at the end of the currently queued stream
   * so the next background chunk can be prefetched seamlessly before the seam.
   */
  getNextChunkContext(): SomaPose[] | null {
    const last = this.chunks[this.chunks.length - 1];
    if (!last) return null;
    return this.sampleFourSomaPosesAtTime(last.endTimeSec);
  }

  /**
   * Returns the 4 most recent SOMA poses at 30 Hz leading right up to `playheadSec`
   * (matching NVIDIA's MotionRecorder pattern) for immediate mode/direction changes.
   */
  getLiveSomaContext(playheadSec: number): SomaPose[] | null {
    if (this.chunks.length === 0) return null;
    return this.sampleFourSomaPosesAtTime(playheadSec);
  }

  /** Returns the character's latest SOMA root (Hips) XZ position and heading in meters. */
  getLatestSomaRootXZ(): { x: number; z: number } | null {
    const last = this.chunks[this.chunks.length - 1];
    if (!last) return null;
    const pose = last.somaFrames[Math.min(last.somaFrames.length - 1, last.handOffFrameIdx)];
    if (!pose?.[0]) return null;
    return { x: pose[0][0], z: pose[0][2] };
  }

  /** Returns the interpolated Engine #6 root offset [dx, dy, dz] at `playheadSec`. */
  getRootOffsetAt(playheadSec: number): [number, number, number] | null {
    const sample = this.sample(playheadSec);
    return sample ? sample.hipPositionOffset : null;
  }

  /** Returns interpolated [leftHeel, leftToe, rightHeel, rightToe] contacts at `playheadSec`. */
  getFootContactsAt(playheadSec: number): FootContactTuple | null {
    const hit = this.findChunkForTime(playheadSec);
    if (!hit || !hit.chunk.footContacts || hit.chunk.footContacts.length === 0) return null;
    const { chunk, localTime } = hit;
    const fc = chunk.footContacts!;
    const exact = clamp(localTime / chunk.dt, 0, fc.length - 1);
    const f = Math.floor(exact);
    const next = Math.min(fc.length - 1, f + 1);
    const u = exact - f;
    const a = fc[f];
    const b = fc[next];
    return [
      a[0] + (b[0] - a[0]) * u,
      a[1] + (b[1] - a[1]) * u,
      a[2] + (b[2] - a[2]) * u,
      a[3] + (b[3] - a[3]) * u,
    ];
  }

  /** Samples the active chunk (plus a brief 2-frame seam micro-blend) at `timeSec`. */
  sample(timeSec: number): Engine6PoseSample | null {
    if (this.chunks.length === 0) return null;

    const hit = this.findChunkForTime(timeSec);
    if (!hit) return null;

    const { chunk, index, localTime } = hit;
    const primary = this.sampleChunk(chunk, localTime);

    // Within 2 frames (0.067s) after entering a new chunk, micro-blend from the
    // previous chunk's overlapping tail so any tiny IK differences dissolve smoothly.
    const seamBlendWindowSec = chunk.dt * 2;
    if (index > 0 && localTime < seamBlendWindowSec) {
      const prevChunk = this.chunks[index - 1];
      const prevLocalTime = timeSec - prevChunk.startTimeSec;
      if (prevLocalTime >= 0 && prevLocalTime <= prevChunk.tailEndTimeSec - prevChunk.startTimeSec) {
        const prevPose = this.sampleChunk(prevChunk, prevLocalTime);
        const alpha = clamp(localTime / seamBlendWindowSec, 0, 1);
        const smoothAlpha = alpha * alpha * (3 - 2 * alpha);
        const blended = this.blendEngine6Samples(prevPose, primary, smoothAlpha);
        return this.mergeBasePose(blended, timeSec);
      }
    }

    return this.mergeBasePose(primary, timeSec);
  }

  private recomputeTailInPlaceOffsets(): void {
    const count = this.chunks.length;
    if (count < 2) return;
    const prev = this.chunks[count - 2];
    const curr = this.chunks[count - 1];

    // Stitch the overlapping window of `prev` + `curr` so the moving-average
    // horizontal drift filter glides cleanly across the handoff frame on both
    // sides of the seam.
    const overlapStart = Math.max(0, prev.handOffFrameIdx - 12);
    const prevSlice = prev.frames.slice(overlapStart, prev.handOffFrameIdx);
    const combined = [...prevSlice, ...curr.frames];
    const combinedInPlace = computeInPlaceHipOffsets(combined);
    const offset = prevSlice.length;
    for (let i = 0; i < prevSlice.length; i++) {
      prev.inPlaceOffsets[overlapStart + i] = combinedInPlace[i];
    }
    for (let i = 0; i < curr.frames.length; i++) {
      curr.inPlaceOffsets[i] = combinedInPlace[offset + i];
    }
  }

  private sampleFourSomaPosesAtTime(timeSec: number): SomaPose[] {
    const dt = 1 / 30;
    return [3, 2, 1, 0].map((back) => this.sampleSomaAtTime(Math.max(0, timeSec - back * dt)));
  }

  private sampleSomaAtTime(timeSec: number): SomaPose {
    const hit = this.findChunkForTime(timeSec);
    if (!hit) {
      const first = this.chunks[0];
      return first.somaFrames[0];
    }
    const { chunk, localTime } = hit;
    const exact = clamp(localTime / chunk.dt, 0, chunk.somaFrames.length - 1);
    const f = Math.floor(exact);
    const next = Math.min(chunk.somaFrames.length - 1, f + 1);
    const u = exact - f;
    return slerpSomaPose(chunk.somaFrames[f], chunk.somaFrames[next], u);
  }

  private findChunkForTime(
    timeSec: number,
  ): { chunk: InternalChunk; index: number; localTime: number } | null {
    if (this.chunks.length === 0) return null;
    const t = Math.max(0, timeSec);

    // Search backwards so active playback finds the newest chunk first.
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const c = this.chunks[i];
      if (t >= c.startTimeSec) {
        const maxSpan =
          i === this.chunks.length - 1
            ? c.tailEndTimeSec - c.startTimeSec
            : c.endTimeSec - c.startTimeSec;
        return {
          chunk: c,
          index: i,
          localTime: clamp(t - c.startTimeSec, 0, Math.max(0, maxSpan)),
        };
      }
    }

    return { chunk: this.chunks[0], index: 0, localTime: 0 };
  }

  private sampleChunk(chunk: InternalChunk, localTimeSec: number): RetargetedFrame {
    const n = chunk.frames.length;
    if (n === 1) {
      return {
        rotations: { ...chunk.frames[0].rotations },
        quaternions: { ...chunk.frames[0].quaternions },
        hipPositionOffset: this.inPlace
          ? ([0, chunk.frames[0].hipPositionOffset[1], 0] as [number, number, number])
          : [...chunk.frames[0].hipPositionOffset],
      };
    }

    const exact = clamp(localTimeSec / chunk.dt, 0, n - 1);
    const f = Math.min(n - 1, Math.floor(exact));
    const next = Math.min(n - 1, f + 1);
    const u = f === next ? 0 : exact - f;

    const qaMap = chunk.quats[f];
    const qbMap = chunk.quats[next];
    const rotations: Record<string, { rx: number; ry: number; rz: number }> = {};
    const quaternions: Record<string, [number, number, number, number]> = {};

    for (const name of chunk.boneNames) {
      const qa = qaMap.get(name);
      if (!qa) continue;
      const qb = qbMap.get(name) ?? qa;
      if (qa.dot(qb) < 0) {
        _qOut.set(-qb.x, -qb.y, -qb.z, -qb.w);
        _qOut.slerpQuaternions(qa, _qOut, u);
      } else {
        _qOut.slerpQuaternions(qa, qb, u);
      }
      _qOut.normalize();
      quaternions[name] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
      _euler.setFromQuaternion(_qOut, 'XYZ');
      rotations[name] = { rx: _euler.x, ry: _euler.y, rz: _euler.z };
    }

    const offsets = this.inPlace ? chunk.inPlaceOffsets : chunk.rawOffsets;
    const f0 = Math.max(0, f - 1);
    const f3 = Math.min(n - 1, next + 1);
    const p0 = offsets[f0];
    const p1 = offsets[f];
    const p2 = offsets[next];
    const p3 = offsets[f3];

    return {
      rotations,
      quaternions,
      hipPositionOffset: [
        catmullRom1D(p0[0], p1[0], p2[0], p3[0], u),
        catmullRom1D(p0[1], p1[1], p2[1], p3[1], u),
        catmullRom1D(p0[2], p1[2], p2[2], p3[2], u),
      ],
    };
  }

  private blendEngine6Samples(
    a: RetargetedFrame,
    b: RetargetedFrame,
    alpha: number,
  ): RetargetedFrame {
    const rotations: Record<string, { rx: number; ry: number; rz: number }> = {};
    const quaternions: Record<string, [number, number, number, number]> = {};
    const names = new Set([...Object.keys(a.quaternions), ...Object.keys(b.quaternions)]);

    for (const name of names) {
      const qaArr = a.quaternions[name];
      const qbArr = b.quaternions[name];
      if (qaArr && qbArr) {
        _qA.set(qaArr[0], qaArr[1], qaArr[2], qaArr[3]).normalize();
        _qB.set(qbArr[0], qbArr[1], qbArr[2], qbArr[3]).normalize();
        if (_qA.dot(_qB) < 0) _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
        _qOut.slerpQuaternions(_qA, _qB, alpha).normalize();
      } else {
        const src = qaArr ?? qbArr!;
        _qOut.set(src[0], src[1], src[2], src[3]).normalize();
      }
      quaternions[name] = [_qOut.x, _qOut.y, _qOut.z, _qOut.w];
      _euler.setFromQuaternion(_qOut, 'XYZ');
      rotations[name] = { rx: _euler.x, ry: _euler.y, rz: _euler.z };
    }

    _pA.set(a.hipPositionOffset[0], a.hipPositionOffset[1], a.hipPositionOffset[2]);
    _pB.set(b.hipPositionOffset[0], b.hipPositionOffset[1], b.hipPositionOffset[2]);
    _pA.lerp(_pB, alpha);

    return {
      rotations,
      quaternions,
      hipPositionOffset: [_pA.x, _pA.y, _pA.z],
    };
  }

  private mergeBasePose(sample: RetargetedFrame, timeSec: number): Engine6PoseSample {
    const base = this.basePose?.(timeSec) ?? null;
    if (!base) return sample;
    const mergedRot = { ...base.rotations, ...sample.rotations };
    const mergedQuat: Record<string, [number, number, number, number]> = {};
    for (const [name, r] of Object.entries(base.rotations)) {
      if (sample.quaternions[name]) continue;
      _euler.set(r.rx, r.ry, r.rz, 'XYZ');
      _qA.setFromEuler(_euler);
      mergedQuat[name] = [_qA.x, _qA.y, _qA.z, _qA.w];
    }
    Object.assign(mergedQuat, sample.quaternions);
    return {
      rotations: mergedRot,
      quaternions: mergedQuat,
      hipPositionOffset: sample.hipPositionOffset,
    };
  }
}
