// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Translates character poses back and forth between MotionBricks' 30-joint
//   SOMA neural skeleton and Aralia's Engine #6 procedural character skeleton.
//
// WHY IT EXISTS:
//   MotionBricks thinks in NVIDIA's fixed SOMA human skeleton (a T-pose where
//   arms stick straight out sideways along +X and -X), while Engine #6 builds
//   characters of any race or stature in an I-pose (arms hanging straight down
//   along -Y, palms facing the hips). Converting poses directly without fixing
//   that 90-degree arm difference caused character arms to twist backward and
//   cross in an X through the chest. This file aligns the rest poses cleanly,
//   scales root motion to match each character's leg height, prevents arms
//   from clipping into wide chests/armor, and invokes foot-locking ground IK.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx` and `motionBricksStream.ts`
//   Depends on: `somaSkeletonData.ts` (SOMA bind transforms),
//              `anatomicalContract.ts` (Engine #6 joint hierarchy & sizes),
//              and `footLockIk.ts` (ground contact clamping & stance foot lock).
// ============================================================================

import * as THREE from 'three';
import { SOMA_SKELETON } from './somaSkeletonData';
import type { AnatomicalContract } from '../anatomicalContract';
import { applyPostRetargetCleanup, type QuaternionPoseFrame } from './footLockIk';
import type { MotionBricksPropPlacement } from './motionBricksClient';

// ============================================================================
// SKELETON CONSTANTS & REST-POSE ALIGNMENT
// ============================================================================
// SOMA's USD skeleton places legs straight down (-Y) like Engine #6, but puts
// arms horizontally along +X (left) and -X (right) with palms facing down (-Y).
// Engine #6 rests arms vertically along -Y with palms facing medially (-X/+X).
// Rotating left arm frames by Rz(-90 deg) and right arm frames by Rz(+90 deg)
// maps all three local axes (bone length, palm normal, thumb direction) exactly.
// ============================================================================

/** Legacy fixed root-position scale kept exported for backwards compatibility. */
export const SOMA_POSITION_SCALE = 1.2;

const SOMA_NAMES = SOMA_SKELETON.jointNames;
const SOMA_PARENTS = SOMA_SKELETON.parentIndices;
const SOMA_REF_LOCAL_POS: THREE.Vector3[] = SOMA_SKELETON.referenceLocal.map((t) =>
  new THREE.Vector3(t[0], t[1], t[2]),
);
const SOMA_REF_LOCAL_QUAT: THREE.Quaternion[] = SOMA_SKELETON.referenceLocal.map((t) =>
  new THREE.Quaternion(t[3], t[4], t[5], t[6]).normalize(),
);
const SOMA_REF_WORLD_POS: THREE.Vector3[] = SOMA_SKELETON.worldPos.map((p) =>
  new THREE.Vector3(p[0], p[1], p[2]),
);
const SOMA_REF_WORLD_QUAT: THREE.Quaternion[] = SOMA_SKELETON.worldQuat.map((q) =>
  new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize(),
);
const SOMA_INDEX = new Map(SOMA_NAMES.map((n, i) => [n, i]));
const SOMA_MODEL_SET = new Set(SOMA_SKELETON.modelJointNames);

const SOMA_HIPS_IDX = SOMA_INDEX.get('Hips')!;
const SOMA_SPINE1_IDX = SOMA_INDEX.get('Spine1')!;
const SOMA_SPINE2_IDX = SOMA_INDEX.get('Spine2')!;
const SOMA_CHEST_IDX = SOMA_INDEX.get('Chest')!;
const SOMA_NECK1_IDX = SOMA_INDEX.get('Neck1')!;
const SOMA_NECK2_IDX = SOMA_INDEX.get('Neck2')!;
const SOMA_LEFT_LEG_IDX = SOMA_INDEX.get('LeftLeg')!;

/** Height of SOMA's hip-socket (LeftLeg) joint above the ground in meters (~0.9293m). */
export const SOMA_LEG_HEIGHT_M = SOMA_REF_WORLD_POS[SOMA_LEFT_LEG_IDX]?.y ?? 0.9293;

const Q_IDENTITY = new THREE.Quaternion();
const Q_NEG90_Z = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(0, 0, 1),
  -Math.PI / 2,
);
const Q_POS90_Z = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(0, 0, 1),
  Math.PI / 2,
);

/**
 * Per-SOMA-joint rotation mapping SOMA T-pose world axes into Engine #6 I-pose
 * world axes. Identity for torso/head/clavicles/legs; +-90 deg around Z for arms.
 */
const SOMA_TO_E6_REST_ALIGN: THREE.Quaternion[] = SOMA_NAMES.map((name) => {
  if (name === 'LeftArm' || name === 'LeftForeArm' || name === 'LeftHand') {
    return Q_NEG90_Z.clone();
  }
  if (name === 'RightArm' || name === 'RightForeArm' || name === 'RightHand') {
    return Q_POS90_Z.clone();
  }
  return Q_IDENTITY.clone();
});

const SOMA_TO_E6_REST_ALIGN_INV: THREE.Quaternion[] = SOMA_TO_E6_REST_ALIGN.map((q) =>
  q.clone().invert(),
);

/** SOMA joint name -> Engine6 bone name, for joints the retarget drives. */
const SOMA_TO_BONE: Record<string, string> = {
  Hips: 'hips',
  Spine1: 'spine',
  Chest: 'chest',
  Neck2: 'neck',
  Head: 'head',
  Jaw: 'jaw',
  LeftShoulder: 'clavicle.L',
  LeftArm: 'upperArm.L',
  LeftForeArm: 'foreArm.L',
  LeftHand: 'hand.L',
  RightShoulder: 'clavicle.R',
  RightArm: 'upperArm.R',
  RightForeArm: 'foreArm.R',
  RightHand: 'hand.R',
  LeftLeg: 'thigh.L',
  LeftShin: 'shin.L',
  LeftFoot: 'foot.L',
  LeftToeBase: 'toe.L',
  RightLeg: 'thigh.R',
  RightShin: 'shin.R',
  RightFoot: 'foot.R',
  RightToeBase: 'toe.R',
};

/**
 * Model joints whose ancestor chain reaches the root through model joints only.
 * Finger-end joints hang off non-model finger bones, so they keep their reference
 * local transform.
 */
const EFFECTIVE_MODEL_INDICES: number[] = (() => {
  const out: number[] = [];
  for (const name of SOMA_SKELETON.modelJointNames) {
    const idx = SOMA_INDEX.get(name);
    if (idx === undefined) continue;
    let p = SOMA_PARENTS[idx];
    let effective = true;
    while (p >= 0) {
      if (!SOMA_MODEL_SET.has(SOMA_NAMES[p])) {
        effective = false;
        break;
      }
      p = SOMA_PARENTS[p];
    }
    if (effective) out.push(idx);
  }
  return out;
})();

const EFFECTIVE_MODEL_SET = new Set(EFFECTIVE_MODEL_INDICES);

// Reusable scratch objects (module runs single-threaded per frame).
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

// ============================================================================
// PUBLIC TYPES & PROPORTION SCALING
// ============================================================================

export interface Engine6PoseSample {
  rotations: Record<string, { rx: number; ry: number; rz: number }>;
  /** Optional unit quaternions [x, y, z, w] per joint; avoids gimbal lock when present. */
  quaternions?: Record<string, [number, number, number, number]>;
  hipPositionOffset: [number, number, number];
}

/** One SOMA pose: 77 joints x [px, py, pz, qx, qy, qz, qw] local transforms. */
export type SomaPose = number[][];

export interface RetargetedFrame extends Engine6PoseSample {
  /** Exact local unit quaternions [x, y, z, w] per driven bone for gimbal-free SLERP. */
  quaternions: Record<string, [number, number, number, number]>;
}

/** Options controlling post-retarget cleanup, grounding, and arm clearance. */
export interface SomaRetargetOptions {
  /** Predicted [leftHeel, leftToe, rightHeel, rightToe] contacts (0..1) per frame. */
  footContacts?: readonly [number, number, number, number][];
  /** Lift floor-penetrating soles and seat planted stance feet onto y = 0. Default true. */
  enableGroundClamp?: boolean;
  /** Lock planted feet horizontally via analytic 2-bone leg IK. Default true. */
  enableFootLock?: boolean;
  /** Gently push arms out when they clip inside wide torsos or armor. Default true. */
  enableArmClearance?: boolean;
  /** Extra outward clearance in meters when heavy chest/shoulder armor is worn. */
  armClearanceExtraM?: number;
  /** Interior-frame temporal smoothing strength (0..1). Default 0.25. */
  smoothingStrength?: number;
  /** Active interactable object placement in SOMA meters for contact/clearance solving. */
  prop?: MotionBricksPropPlacement | null;
  /** Additional scene obstacles in SOMA meters for ground perimeter repulsion. */
  obstacles?: ReadonlyArray<MotionBricksPropPlacement>;
  /** Extra head-crown height in meters (e.g. helmet crest) for overhead beam clearance. */
  headClearanceExtraM?: number;
}

const SOMA_HIPS_REF_WORLD_INV = SOMA_REF_WORLD_QUAT[SOMA_HIPS_IDX].clone().invert();

/**
 * Computes how much to scale root translations between Engine #6 and SOMA so
 * characters of any race or stature (Halfling to Goliath) stride naturally with
 * their actual leg length rather than a hardcoded 1.2x multiplier.
 */
export function computeSomaPositionScale(contract: AnatomicalContract): number {
  const e6LegHeight =
    contract.jointMap['thigh.L']?.worldPos[1] ?? contract.measurements.inseamM;
  const safeLeg = Math.max(0.25, e6LegHeight);
  return Math.max(0.4, Math.min(3.0, SOMA_LEG_HEIGHT_M / safeLeg));
}

/**
 * Extracts Engine #6 facing yaw in radians (0 = +Z, +pi/2 = +X) from a 77-joint
 * SOMA pose by removing SOMA's USD Hips bind orientation first.
 */
export function extractSomaHipsYaw(pose: SomaPose | undefined): number {
  if (!pose?.[SOMA_HIPS_IDX]) return 0;
  const [, , , qx, qy, qz, qw] = pose[SOMA_HIPS_IDX];
  const qWorld = new THREE.Quaternion();
  sanitizeQuaternion(qx, qy, qz, qw, qWorld);
  const qDelta = qWorld.multiply(SOMA_HIPS_REF_WORLD_INV).normalize();
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(qDelta);
  return Math.atan2(fwd.x, fwd.z);
}

function sanitizeQuaternion(x: number, y: number, z: number, w: number, out: THREE.Quaternion): THREE.Quaternion {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
    return out.set(0, 0, 0, 1);
  }
  const lenSq = x * x + y * y + z * z + w * w;
  if (lenSq < 1e-10) {
    return out.set(0, 0, 0, 1);
  }
  const invLen = 1 / Math.sqrt(lenSq);
  return out.set(x * invLen, y * invLen, z * invLen, w * invLen);
}

// ============================================================================
// ENGINE6 FORWARD KINEMATICS HELPERS
// ============================================================================
// Evaluates world-space bone orientations and hip position for an Engine #6
// pose sample, preferring exact quaternions when provided.
// ============================================================================

/**
 * Computes world quaternions for every Engine #6 joint given a pose sample,
 * plus the world position of the hips joint (used as the SOMA root offset).
 */
export function computeEngine6WorldPose(
  contract: AnatomicalContract,
  pose: Engine6PoseSample,
): { worldQuat: Map<string, THREE.Quaternion>; hipsWorldPos: THREE.Vector3 } {
  const worldQuat = new Map<string, THREE.Quaternion>();
  const worldPos = new Map<string, THREE.Vector3>();
  const hipsSpec = contract.jointMap['hips'];
  const restHip = hipsSpec ? hipsSpec.worldPos : [0, contract.measurements.inseamM, 0];
  const hipWorld = new THREE.Vector3(
    restHip[0] + pose.hipPositionOffset[0],
    restHip[1] + pose.hipPositionOffset[1],
    restHip[2] + pose.hipPositionOffset[2],
  );

  for (const j of contract.joints) {
    const qArr = pose.quaternions?.[j.name];
    const localQ = new THREE.Quaternion();
    if (qArr) {
      sanitizeQuaternion(qArr[0], qArr[1], qArr[2], qArr[3], localQ);
    } else {
      const r = pose.rotations[j.name] ?? { rx: 0, ry: 0, rz: 0 };
      _e.set(r.rx, r.ry, r.rz, 'XYZ');
      localQ.setFromEuler(_e);
    }

    let worldQ: THREE.Quaternion;
    let worldP: THREE.Vector3;
    if (!j.parent) {
      worldQ = localQ;
      worldP = new THREE.Vector3(...j.worldPos);
    } else {
      const pq = worldQuat.get(j.parent)!;
      const pp = worldPos.get(j.parent)!;
      worldQ = pq.clone().multiply(localQ);
      worldP = pp
        .clone()
        .add(_v.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]).applyQuaternion(pq));
    }
    if (j.name === 'hips') worldP = hipWorld;
    worldQuat.set(j.name, worldQ);
    worldPos.set(j.name, worldP);
  }
  return { worldQuat, hipsWorldPos: worldPos.get('hips') ?? hipWorld };
}

// ============================================================================
// ENGINE6 POSE -> SOMA POSE (CONTEXT & TARGET GENERATION)
// ============================================================================
// Converts Engine #6 poses into 77-joint SOMA local transforms so MotionBricks
// understands the character's current pose/velocity as context or targets.
// Interpolates intermediate Spine2 and Neck1 links smoothly between neighbors.
// ============================================================================

/**
 * Converts an Engine #6 pose sample into a full 77-joint SOMA local pose.
 * Accounts for T-pose arm alignment, dynamic leg-height scaling, and smooth
 * intermediate spine/neck distribution.
 */
export function engine6PoseToSomaPose(
  contract: AnatomicalContract,
  pose: Engine6PoseSample,
): SomaPose {
  const { worldQuat: worldQ, hipsWorldPos } = computeEngine6WorldPose(contract, pose);
  const hipsRestPos = contract.jointMap['hips']!.worldPos;
  const posScale = computeSomaPositionScale(contract);

  const desiredWorldQ: THREE.Quaternion[] = new Array(SOMA_NAMES.length);
  const desiredWorldP: THREE.Vector3[] = new Array(SOMA_NAMES.length);

  for (let i = 0; i < SOMA_NAMES.length; i++) {
    const name = SOMA_NAMES[i];
    const boneName = SOMA_TO_BONE[name];
    const parent = SOMA_PARENTS[i];
    const parentWorldQ = parent >= 0 ? desiredWorldQ[parent] : null;

    if (boneName && EFFECTIVE_MODEL_SET.has(i) && worldQ.has(boneName)) {
      // Carry Engine #6's world orientation through the T-to-I rest alignment
      // and onto SOMA's rest world orientation: qSoma = qE6 * align * qSomaRest.
      const eq = worldQ.get(boneName)!;
      desiredWorldQ[i] = eq
        .clone()
        .multiply(SOMA_TO_E6_REST_ALIGN[i])
        .multiply(SOMA_REF_WORLD_QUAT[i]);

      if (i === SOMA_HIPS_IDX) {
        desiredWorldP[i] = new THREE.Vector3(
          SOMA_REF_WORLD_POS[i].x + (hipsWorldPos.x - hipsRestPos[0]) * posScale,
          SOMA_REF_WORLD_POS[i].y + (hipsWorldPos.y - hipsRestPos[1]) * posScale,
          SOMA_REF_WORLD_POS[i].z + (hipsWorldPos.z - hipsRestPos[2]) * posScale,
        );
      } else {
        desiredWorldP[i] = SOMA_REF_WORLD_POS[i].clone();
      }
    } else if (i === SOMA_SPINE2_IDX && worldQ.has('spine') && worldQ.has('chest')) {
      // Split lumbar/thoracic curvature smoothly across SOMA's Spine2 bridge joint.
      const midDelta = worldQ.get('spine')!.clone().slerp(worldQ.get('chest')!, 0.5);
      desiredWorldQ[i] = midDelta.multiply(SOMA_REF_WORLD_QUAT[i]);
      desiredWorldP[i] = desiredWorldP[parent]
        .clone()
        .add(_v.copy(SOMA_REF_LOCAL_POS[i]).applyQuaternion(parentWorldQ!));
    } else if (i === SOMA_NECK1_IDX && worldQ.has('chest') && worldQ.has('neck')) {
      // Split lower-neck bend smoothly across SOMA's Neck1 bridge joint.
      const midDelta = worldQ.get('chest')!.clone().slerp(worldQ.get('neck')!, 0.5);
      desiredWorldQ[i] = midDelta.multiply(SOMA_REF_WORLD_QUAT[i]);
      desiredWorldP[i] = desiredWorldP[parent]
        .clone()
        .add(_v.copy(SOMA_REF_LOCAL_POS[i]).applyQuaternion(parentWorldQ!));
    } else {
      // Unmapped joint: preserve SOMA's reference local transform under its posed parent.
      desiredWorldQ[i] = parentWorldQ
        ? parentWorldQ.clone().multiply(SOMA_REF_LOCAL_QUAT[i])
        : SOMA_REF_LOCAL_QUAT[i].clone();
      desiredWorldP[i] = parentWorldQ
        ? desiredWorldP[parent]
            .clone()
            .add(_v.copy(SOMA_REF_LOCAL_POS[i]).applyQuaternion(parentWorldQ))
        : SOMA_REF_LOCAL_POS[i].clone();
    }
  }

  // Convert desired world transforms back to parent-relative local transforms.
  const out: SomaPose = new Array(SOMA_NAMES.length);
  for (let i = 0; i < SOMA_NAMES.length; i++) {
    const parent = SOMA_PARENTS[i];
    let localQ: THREE.Quaternion;
    let localP: THREE.Vector3;
    if (parent < 0) {
      localQ = desiredWorldQ[i].clone().normalize();
      localP = desiredWorldP[i].clone();
    } else {
      localQ = desiredWorldQ[parent]
        .clone()
        .invert()
        .multiply(desiredWorldQ[i])
        .normalize();
      localP = i === SOMA_HIPS_IDX ? desiredWorldP[i].clone() : SOMA_REF_LOCAL_POS[i].clone();
    }
    out[i] = [localP.x, localP.y, localP.z, localQ.x, localQ.y, localQ.z, localQ.w];
  }
  return out;
}

/** SOMA reference pose, useful as a neutral fallback context. */
export function somaReferencePose(): SomaPose {
  return SOMA_SKELETON.referenceLocal.map((t) => [...t]);
}

// ============================================================================
// TORSO / ARMOR ARM-CLEARANCE GUARD
// ============================================================================
// Broad races (Orc, Goliath, Dwarf) and heavily armored outfits (plate cuirass)
// have thicker chests than SOMA's slim actor. If a swinging arm dips inside the
// character's torso/armor cylinder while alongside the ribs, this pass nudges
// the shoulder outward just enough to avoid mesh penetration without touching
// intentional front/chest reaches or clear arm swings.
// ============================================================================

function applyArmTorsoClearance(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  extraClearanceM: number,
): void {
  const n = frames.length;
  if (n === 0) return;

  const hipsSpec = contract.jointMap['hips'];
  const spineSpec = contract.jointMap['spine'];
  const chestSpec = contract.jointMap['chest'];
  if (!hipsSpec || !spineSpec || !chestSpec) return;

  // Compute elliptical torso boundary around the chest/waist. Chosen so neutral
  // hanging arms just clear the ribcage (`~0.203m` on A01 vs `0.208m` shoulder)
  // while inward-dipping arms or plate-armored chests get gently nudged clear.
  const torsoHalfX =
    0.5 * Math.max(contract.measurements.chestWidthM, contract.measurements.waistWidthM) +
    contract.measurements.wristRadiusM * 0.45 +
    0.004 +
    Math.max(0, extraClearanceM);
  const torsoHalfZ =
    0.5 * Math.max(contract.measurements.chestDepthM, contract.measurements.waistDepthM) +
    contract.measurements.wristRadiusM * 0.45 +
    0.004 +
    Math.max(0, extraClearanceM);
  const torsoCenterZ = 0.012;

  const sides = [
    { side: 'L' as const, sx: 1 },
    { side: 'R' as const, sx: -1 },
  ];

  // Store desired lateral abduction angle per frame & side, then smooth across frames
  // so pushing out near the ribs never causes sudden shoulder pops.
  const rawPush: [Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n)];

  for (let i = 0; i < n; i++) {
    const f = frames[i];
    const worldP = new Map<string, THREE.Vector3>();
    const worldQ = new Map<string, THREE.Quaternion>();

    for (const j of contract.joints) {
      const lq = f.quats.get(j.name) ?? Q_IDENTITY;
      if (!j.parent) {
        worldQ.set(j.name, lq.clone());
        worldP.set(j.name, new THREE.Vector3(...j.worldPos));
      } else {
        const pq = worldQ.get(j.parent)!;
        const pp = worldP.get(j.parent)!;
        const wq = pq.clone().multiply(lq);
        const wp =
          j.name === 'hips'
            ? new THREE.Vector3(
                j.worldPos[0] + f.hipPositionOffset[0],
                j.worldPos[1] + f.hipPositionOffset[1],
                j.worldPos[2] + f.hipPositionOffset[2],
              )
            : pp
                .clone()
                .add(_v.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]).applyQuaternion(pq));
        worldQ.set(j.name, wq);
        worldP.set(j.name, wp);
      }
    }

    const chestP = worldP.get('chest')!;
    const chestQInv = worldQ.get('chest')!.clone().invert();
    const hipLocalY = worldP.get('hips')!.clone().sub(chestP).applyQuaternion(chestQInv).y;

    for (let sIdx = 0; sIdx < sides.length; sIdx++) {
      const { side, sx } = sides[sIdx];
      const shP = worldP.get(`upperArm.${side}`);
      const elP = worldP.get(`foreArm.${side}`);
      const haP = worldP.get(`hand.${side}`);
      if (!shP || !elP || !haP) continue;

      let neededAngle = 0;
      for (const limbP of [elP, haP]) {
        const local = limbP.clone().sub(chestP).applyQuaternion(chestQInv);
        // Only check points vertically overlapping the ribcage/waist zone.
        if (local.y < hipLocalY - 0.08 || local.y > 0.14) continue;

        const nx = local.x / torsoHalfX;
        const nz = (local.z - torsoCenterZ) / torsoHalfZ;
        const radialSq = nx * nx + nz * nz;
        if (radialSq >= 1.0) continue;

        // Compute how far outward along sx*X is needed to reach the torso boundary.
        const maxZTerm = Math.max(0, 1 - nz * nz);
        const reqX = sx * torsoHalfX * Math.sqrt(maxZTerm);
        const penX = (reqX - local.x) * sx;
        if (penX <= 0.002) continue;

        const armReach = Math.max(0.18, limbP.distanceTo(shP));
        const angle = Math.atan2(penX, armReach);
        if (angle > neededAngle) neededAngle = angle;
      }

      rawPush[sIdx][i] = Math.min(0.45, neededAngle);
    }
  }

  // Smooth push angles over neighboring frames, preserving exact endpoints.
  for (let sIdx = 0; sIdx < sides.length; sIdx++) {
    const arr = rawPush[sIdx];
    const tmp = new Float64Array(arr);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < n - 1; i++) {
        tmp[i] = 0.25 * arr[i - 1] + 0.5 * arr[i] + 0.25 * arr[i + 1];
      }
      arr.set(tmp);
    }

    const { side, sx } = sides[sIdx];
    const upperName = `upperArm.${side}`;
    for (let i = 0; i < n; i++) {
      const push = arr[i];
      if (push <= 1e-4) continue;
      const qOrig = frames[i].quats.get(upperName);
      if (!qOrig) continue;
      // Rotate upperArm outward around character Z in clavicle space: +push for L, -push for R.
      _q.setFromAxisAngle(_v.set(0, 0, 1), sx * push);
      frames[i].quats.set(upperName, _q.clone().multiply(qOrig).normalize());
    }
  }
}

// ============================================================================
// SOMA FRAMES -> ENGINE6 POSE SAMPLES (GENERATED MOTION PLAYBACK)
// ============================================================================
// Converts a sequence of 30 Hz SOMA frames into Engine #6 local quaternions,
// Euler angles, and scaled root offsets, then runs arm clearance and foot-lock
// grounding so playback is physically grounded and gimbal-free.
// ============================================================================

function somaPoseToWorldQuats(pose: SomaPose, worldQ: THREE.Quaternion[]): void {
  for (let i = 0; i < SOMA_NAMES.length; i++) {
    const t = pose[i];
    if (!t || t.length < 7) {
      _q.set(0, 0, 0, 1);
    } else {
      sanitizeQuaternion(t[3], t[4], t[5], t[6], _q);
    }
    const parent = SOMA_PARENTS[i];
    if (parent < 0) {
      worldQ[i] = _q.clone();
    } else {
      worldQ[i] = worldQ[parent].clone().multiply(_q).normalize();
    }
  }
}

/**
 * Retargets a sequence of SOMA poses (local transforms, 30 Hz) into Engine #6
 * pose samples with exact quaternion tracks, arm-torso clearance, ground plane
 * clamping, and 2-bone foot-locking IK.
 */
export function somaFramesToEngine6PoseSamples(
  contract: AnatomicalContract,
  frames: SomaPose[],
  options: SomaRetargetOptions = {},
): RetargetedFrame[] {
  if (frames.length === 0) return [];

  const e6Names = contract.joints.map((j) => j.name);
  const e6Index = new Map(e6Names.map((n, i) => [n, i]));
  const e6ParentIdx = contract.joints.map((j) => (j.parent ? e6Index.get(j.parent)! : -1));

  // Map each driven Engine #6 bone to its corresponding SOMA joint index.
  const e6ToSomaIdx = new Array<number>(e6Names.length).fill(-1);
  for (const [somaName, boneName] of Object.entries(SOMA_TO_BONE)) {
    const sIdx = SOMA_INDEX.get(somaName);
    const bIdx = e6Index.get(boneName);
    if (sIdx !== undefined && bIdx !== undefined) e6ToSomaIdx[bIdx] = sIdx;
  }

  const somaHipsRest = SOMA_REF_WORLD_POS[SOMA_HIPS_IDX];
  const posScale = computeSomaPositionScale(contract);
  const somaRefWorldInv = SOMA_REF_WORLD_QUAT.map((q) => q.clone().invert());

  const worldQ = new Array<THREE.Quaternion>(SOMA_NAMES.length);
  const desiredWorldQ = new Array<THREE.Quaternion>(e6Names.length);
  const qFrames: QuaternionPoseFrame[] = [];

  // Step 1: Convert each SOMA frame into Engine #6 local unit quaternions.
  for (const frame of frames) {
    somaPoseToWorldQuats(frame, worldQ);

    for (let i = 0; i < e6Names.length; i++) {
      const sIdx = e6ToSomaIdx[i];
      if (sIdx >= 0) {
        // World-space rotation delta from SOMA rest, followed by inverse T-to-I align:
        // desiredWorldQ[e6] = W_soma(t) * W_soma_rest^-1 * align^-1.
        desiredWorldQ[i] = worldQ[sIdx]
          .clone()
          .multiply(somaRefWorldInv[sIdx])
          .multiply(SOMA_TO_E6_REST_ALIGN_INV[sIdx])
          .normalize();
      } else {
        const p = e6ParentIdx[i];
        desiredWorldQ[i] = p >= 0 ? desiredWorldQ[p].clone() : new THREE.Quaternion();
      }
    }

    const quats = new Map<string, THREE.Quaternion>();
    for (let i = 0; i < e6Names.length; i++) {
      if (e6ToSomaIdx[i] < 0) continue;
      const p = e6ParentIdx[i];
      const localQ =
        p < 0
          ? desiredWorldQ[i].clone().normalize()
          : desiredWorldQ[p]
              .clone()
              .invert()
              .multiply(desiredWorldQ[i])
              .normalize();
      quats.set(e6Names[i], localQ);
    }

    const hipsT = frame[SOMA_HIPS_IDX];
    const hx = hipsT && Number.isFinite(hipsT[0]) ? hipsT[0] : somaHipsRest.x;
    const hy = hipsT && Number.isFinite(hipsT[1]) ? hipsT[1] : somaHipsRest.y;
    const hz = hipsT && Number.isFinite(hipsT[2]) ? hipsT[2] : somaHipsRest.z;

    // SOMA root offsets live on the 1.8m SOMA skeleton; divide by `posScale` to
    // convert back into this character's leg-height scale.
    qFrames.push({
      quats,
      hipPositionOffset: [
        (hx - somaHipsRest.x) / posScale,
        (hy - somaHipsRest.y) / posScale,
        (hz - somaHipsRest.z) / posScale,
      ],
    });
  }

  // Step 2: Keep arms outside wide chests/cuirasses if requested (default on).
  if (options.enableArmClearance ?? true) {
    applyArmTorsoClearance(contract, qFrames, options.armClearanceExtraM ?? 0);
  }

  // Step 3: Apply gentle temporal smoothing, object-aware contact/clearance IK,
  // sole ground clamping, and 2-bone foot-lock IK.
  applyPostRetargetCleanup(contract, qFrames, {
    footContacts: options.footContacts,
    enableGroundClamp: options.enableGroundClamp ?? true,
    enableFootLock: options.enableFootLock ?? true,
    smoothingStrength: options.smoothingStrength ?? 0.25,
    prop: options.prop,
    obstacles: options.obstacles,
    headClearanceExtraM: options.headClearanceExtraM,
    somaPositionScale: posScale,
  });

  // Step 4: Enforce hemisphere sign continuity across consecutive frames so SLERP
  // never takes the long 360-degree path, then serialize both quaternions & Eulers.
  const prevByBone = new Map<string, THREE.Quaternion>();
  const out: RetargetedFrame[] = [];

  for (const qf of qFrames) {
    const rotations: Record<string, { rx: number; ry: number; rz: number }> = {};
    const quaternions: Record<string, [number, number, number, number]> = {};

    for (const [name, q] of qf.quats) {
      q.normalize();
      const prev = prevByBone.get(name);
      if (prev && prev.dot(q) < 0) {
        q.set(-q.x, -q.y, -q.z, -q.w);
      }
      prevByBone.set(name, q.clone());

      quaternions[name] = [q.x, q.y, q.z, q.w];
      _e.setFromQuaternion(q, 'XYZ');
      rotations[name] = { rx: _e.x, ry: _e.y, rz: _e.z };
    }

    out.push({
      rotations,
      quaternions,
      hipPositionOffset: [
        qf.hipPositionOffset[0],
        qf.hipPositionOffset[1],
        qf.hipPositionOffset[2],
      ],
    });
  }

  return out;
}

/**
 * Synchronizes raw SOMA Hips XZ translations back to the collision-resolved
 * Engine #6 root offsets so subsequent streamed chunks chain seamlessly from
 * the blocked/slid world position instead of restarting inside an obstacle.
 */
export function syncSomaFramesToEngine6Root(
  contract: AnatomicalContract,
  somaFrames: readonly SomaPose[],
  engine6Frames: readonly RetargetedFrame[],
): SomaPose[] {
  if (somaFrames.length === 0 || engine6Frames.length === 0) {
    return somaFrames.map((pose) => pose.map((joint) => [...joint]));
  }
  const somaHipsRest = SOMA_REF_WORLD_POS[SOMA_HIPS_IDX];
  const posScale = computeSomaPositionScale(contract);
  const count = Math.min(somaFrames.length, engine6Frames.length);
  return somaFrames.map((pose, idx) => {
    const cloned: SomaPose = pose.map((joint) => [...joint]);
    if (idx < count && cloned[SOMA_HIPS_IDX]) {
      const off = engine6Frames[idx].hipPositionOffset;
      cloned[SOMA_HIPS_IDX][0] = somaHipsRest.x + off[0] * posScale;
      cloned[SOMA_HIPS_IDX][2] = somaHipsRest.z + off[2] * posScale;
    }
    return cloned;
  });
}
