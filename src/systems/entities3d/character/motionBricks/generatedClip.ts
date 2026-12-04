// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Plays back a sequence of retargeted 30 Hz MotionBricks poses as a smooth,
//   frame-rate-independent `ExternalMotionClip` for Engine #6.
//
// WHY IT EXISTS:
//   MotionBricks generates poses at 30 frames per second, while the Three.js
//   viewport runs at 60-144 fps (or pauses for scrubbing). Interpolating raw
//   Euler angles linearly causes sudden flips around +-180 degrees during turns
//   and choppy velocity corners at 30 Hz boundaries. This file upgrades frame
//   playback to:
//     - Shortest-arc quaternion SLERP for smooth, gimbal-free joint rotations
//     - Cubic Catmull-Rom spline interpolation for smooth hip trajectories
//     - Optional `loopStartFrame` so an intro transition leads into a seamless loop
//     - Optional `inPlace` treadmill mode so locomotion stays centered for inspection
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx` and `motionBricksStream.ts`
//   Depends on: `motionDriver.ts` (`ExternalMotionClip`), `somaRetarget.ts`, Three.js
// ============================================================================

import * as THREE from 'three';
import type { ExternalMotionClip } from '../motionDriver';
import type { Engine6PoseSample } from './somaRetarget';

// ============================================================================
// INTERPOLATION HELPERS (QUATERNION SLERP & CATMULL-ROM ROOT)
// ============================================================================

const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _qOut = new THREE.Quaternion();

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

function sampleCatmullRomOffset(
  offsets: readonly [number, number, number][],
  f0: number,
  f1: number,
  f2: number,
  f3: number,
  u: number,
): [number, number, number] {
  const a = offsets[f0];
  const b = offsets[f1];
  const c = offsets[f2];
  const d = offsets[f3];
  return [
    catmullRom1D(a[0], b[0], c[0], d[0], u),
    catmullRom1D(a[1], b[1], c[1], d[1], u),
    catmullRom1D(a[2], b[2], c[2], d[2], u),
  ];
}

/**
 * Extracts a zero-bias horizontal travel trend using reflection-padded smoothing
 * so subtracting it keeps natural left/right hip sway while removing net XZ drift.
 */
export function computeInPlaceHipOffsets(
  frames: readonly Engine6PoseSample[],
  radius = 10,
): [number, number, number][] {
  const n = frames.length;
  if (n === 0) return [];
  if (n === 1) {
    return [[0, frames[0].hipPositionOffset[1], 0]];
  }

  const getPadded = (idx: number, axis: 0 | 2): number => {
    if (idx < 0) {
      const mirror = Math.min(n - 1, -idx);
      return 2 * frames[0].hipPositionOffset[axis] - frames[mirror].hipPositionOffset[axis];
    }
    if (idx >= n) {
      const mirror = Math.max(0, n - 1 - (idx - (n - 1)));
      return 2 * frames[n - 1].hipPositionOffset[axis] - frames[mirror].hipPositionOffset[axis];
    }
    return frames[idx].hipPositionOffset[axis];
  };

  const trendX = new Float64Array(n);
  const trendZ = new Float64Array(n);
  const win = 2 * radius + 1;
  for (let i = 0; i < n; i++) {
    let sx = 0;
    let sz = 0;
    for (let k = -radius; k <= radius; k++) {
      sx += getPadded(i + k, 0);
      sz += getPadded(i + k, 2);
    }
    trendX[i] = sx / win;
    trendZ[i] = sz / win;
  }

  return frames.map((f, i) => [
    f.hipPositionOffset[0] - trendX[i],
    f.hipPositionOffset[1],
    f.hipPositionOffset[2] - trendZ[i],
  ]);
}

// ============================================================================
// CLIP CACHE & FRAME CLIP BUILDER
// ============================================================================

export interface CreateFrameClipOptions {
  /** Frame index where looping restarts after playing an intro transition once. */
  loopStartFrame?: number;
  /** Cancel horizontal root travel so the character walks in place on the origin. */
  inPlace?: boolean;
  /**
   * Optional smooth SLERP crossfade duration (seconds) appended when wrapping
   * from the last frame back to `loopStartFrame`. Eliminates hard loop snaps on
   * one-shot actions (`jump_0_5m`, `duck_under`, `sit_stand`) while leaving
   * pre-looped idle clips (`loopStartFrame > 0`) untouched.
   */
  loopCrossfadeSec?: number;
}

export interface FrameMotionClip extends ExternalMotionClip {
  /** Toggle treadmill/in-place root stabilization without rebuilding the clip. */
  setInPlace(enabled: boolean): void;
}

function buildFrameQuatCache(
  frames: readonly Engine6PoseSample[],
): Map<string, THREE.Quaternion>[] {
  const prevByBone = new Map<string, THREE.Quaternion>();
  return frames.map((frame) => {
    const map = new Map<string, THREE.Quaternion>();
    const names = new Set([
      ...Object.keys(frame.rotations),
      ...(frame.quaternions ? Object.keys(frame.quaternions) : []),
    ]);
    for (const name of names) {
      const qArr = frame.quaternions?.[name];
      const q = new THREE.Quaternion();
      if (qArr) {
        q.set(qArr[0], qArr[1], qArr[2], qArr[3]).normalize();
      } else {
        const r = frame.rotations[name];
        _euler.set(r.rx, r.ry, r.rz, 'XYZ');
        q.setFromEuler(_euler);
      }
      // Keep neighboring keyframes on the same quaternion hemisphere for shortest SLERP.
      const prev = prevByBone.get(name);
      if (prev && prev.dot(q) < 0) {
        q.set(-q.x, -q.y, -q.z, -q.w);
      }
      prevByBone.set(name, q.clone());
      map.set(name, q);
    }
    return map;
  });
}

/**
 * Builds an `ExternalMotionClip` from retargeted per-frame pose samples using
 * shortest-arc quaternion SLERP and Catmull-Rom root interpolation.
 * `loop=false` holds the final frame once the clip ends; `loopStartFrame` lets
 * a transition segment play once before looping the trailing cycle.
 */
export function createFrameClip(
  frames: readonly Engine6PoseSample[],
  sampleRate = 30,
  loop = false,
  basePose?: (timeSec: number) => Engine6PoseSample | null,
  options: CreateFrameClipOptions = {},
): FrameMotionClip {
  if (frames.length === 0) {
    return {
      durationSec: 0,
      sample: () => null,
      setInPlace: () => {},
    };
  }

  const dt = 1 / sampleRate;
  const maxTime = Math.max(0, (frames.length - 1) * dt);
  const loopStartFrame = Math.max(
    0,
    Math.min(frames.length - 2, options.loopStartFrame ?? 0),
  );
  // Auto-enable a 0.48s smooth SLERP return crossfade on looping one-shot clips
  // (`loopStartFrame === 0`) so they never hard-snap from end frame to frame 0.
  const loopCrossfadeSec =
    loop
      ? Math.max(0, options.loopCrossfadeSec ?? (loopStartFrame === 0 && frames.length > 8 ? 0.48 : 0))
      : 0;
  const durationSec = Math.max(dt, maxTime + loopCrossfadeSec);
  let useInPlace = Boolean(options.inPlace);

  const quatCache = buildFrameQuatCache(frames);
  const rawOffsets = frames.map((f) => f.hipPositionOffset);
  const inPlaceOffsets = computeInPlaceHipOffsets(frames);
  const boneNames = Array.from(quatCache[0].keys());

  const sample = (timeSec: number) => {
    if (frames.length === 1) {
      const single = frames[0];
      return {
        rotations: { ...single.rotations },
        quaternions: single.quaternions ? { ...single.quaternions } : undefined,
        hipPositionOffset: useInPlace
          ? ([0, single.hipPositionOffset[1], 0] as [number, number, number])
          : single.hipPositionOffset,
      };
    }

    let f: number;
    let next: number;
    let u: number;
    let fPrev: number;
    let fNext2: number;
    let inCrossfade = false;

    if (loop) {
      const loopStartTime = loopStartFrame * dt;
      const loopSpan = Math.max(dt, maxTime - loopStartTime + loopCrossfadeSec);
      let effectiveTime = Math.max(0, timeSec);
      if (effectiveTime >= loopStartTime) {
        effectiveTime =
          loopStartTime + (((effectiveTime - loopStartTime) % loopSpan) + loopSpan) % loopSpan;
      }
      if (loopCrossfadeSec > 0 && effectiveTime > maxTime) {
        // Smooth C1 Hermite crossfade from final frame back to `loopStartFrame`.
        inCrossfade = true;
        const rawU = Math.max(0, Math.min(1, (effectiveTime - maxTime) / loopCrossfadeSec));
        u = rawU * rawU * (3 - 2 * rawU);
        f = frames.length - 1;
        next = loopStartFrame;
        fPrev = f;
        fNext2 = next;
      } else {
        const exactFrame = effectiveTime / dt;
        f = Math.min(frames.length - 1, Math.floor(exactFrame));
        u = exactFrame - f;
        if (f >= frames.length - 1) {
          f = frames.length - 1;
          next = loopStartFrame;
          u = 0;
        } else {
          next = f + 1;
        }
        fPrev = f > loopStartFrame ? f - 1 : Math.max(0, f - 1);
        fNext2 = next + 1 < frames.length ? next + 1 : next;
      }
    } else {
      const clampedTime = Math.max(0, Math.min(timeSec, maxTime));
      const exactFrame = clampedTime / dt;
      f = Math.min(frames.length - 1, Math.floor(exactFrame));
      next = Math.min(frames.length - 1, f + 1);
      u = f === next ? 0 : exactFrame - f;
      fPrev = Math.max(0, f - 1);
      fNext2 = Math.min(frames.length - 1, next + 1);
    }

    // Start from the procedural base pose (finger curl, tail sway, race extras)
    // when provided, then overwrite every SOMA-driven bone using quaternion SLERP.
    const base = basePose?.(timeSec) ?? null;
    const rotations: Engine6PoseSample['rotations'] = base ? { ...base.rotations } : {};
    const quaternions: Record<string, [number, number, number, number]> = {};

    const qaMap = quatCache[f];
    const qbMap = quatCache[next];

    for (const name of boneNames) {
      const qa = qaMap.get(name);
      if (!qa) continue;
      const qb = qbMap.get(name) ?? qa;

      // Ensure shortest-path arc even across loop wrap boundaries.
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

    const activeOffsets = useInPlace ? inPlaceOffsets : rawOffsets;
    const hipPositionOffset: [number, number, number] = inCrossfade
      ? [
          activeOffsets[f][0] + (activeOffsets[next][0] - activeOffsets[f][0]) * u,
          activeOffsets[f][1] + (activeOffsets[next][1] - activeOffsets[f][1]) * u,
          activeOffsets[f][2] + (activeOffsets[next][2] - activeOffsets[f][2]) * u,
        ]
      : sampleCatmullRomOffset(activeOffsets, fPrev, f, next, fNext2, u);
    return {
      rotations,
      quaternions,
      hipPositionOffset,
    };
  };

  return {
    durationSec,
    sample,
    setInPlace(enabled: boolean) {
      useInPlace = enabled;
    },
  };
}
