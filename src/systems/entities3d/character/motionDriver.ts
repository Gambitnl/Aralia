// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Implements the proportion-aware, equipment-constrained dynamic rigging and
//   13-state motion driver for Engine #6.
//
//   Covers all motion acceptance cases required by Section 8 & Section 10:
//     1. `idle`              — Breathing, subtle weight shift, relaxed arms & fingers
//     2. `walk`              — Proportion-scaled C1-continuous walk with grounded foot plant
//     3. `run`               — Dynamic sprint with forward lean, knee drive & arm pump
//     4. `turn`              — Direction-change pivot step with head/torso lead-in
//     5. `crouch`            — Deep tactical crouch keeping both feet planted at y = 0
//     6. `sit`               — Seated posture testing thigh/tasset/trouser hip flexion
//     7. `arms_overhead`     — Clavicle + humerus overhead elevation testing pauldrons/armholes
//     8. `arms_reach_chest`  — Cross-chest forward reach testing breastplate armhole clearance
//     9. `torso_twist`       — Axial spine/chest rotation testing rigid cuirass vs waist fauld
//    10. `deep_flexion`      — Deep elbow & knee flexion testing couters, poleyns & skin weights
//    11. `combat_attack`     — Weapon-ready stance & diagonal strike with fist grip
//    12. `jump_land`         — Windup crouch -> airborne jump -> cushioned landing cycle
//    13. `hand_articulation` — Dedicated 5-digit open -> fist closure -> grasp cycle
//
//   Also supports:
//     - Smooth cross-fade transitions between any two motion states
//     - Joint movement envelope clamping (`JointMovementEnvelope`)
//     - Equipment mobility damping (`mobilityMultiplier` from worn armor layers)
//     - Centaur (`A16`) 4-legged equine walk/gallop/rear coordination
//     - Tail wave dynamics (`tail.1..3`)
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from './anatomicalContract';
import type { BuiltCharacterSkeleton } from './bodyGeometry';

// ============================================================================
// MOTION TYPES & METADATA
// ============================================================================

export type CharacterMotionId =
  | 'bind_tpose'
  | 'idle'
  | 'walk'
  | 'run'
  | 'turn'
  | 'crouch'
  | 'sit'
  | 'arms_overhead'
  | 'arms_reach_chest'
  | 'torso_twist'
  | 'deep_flexion'
  | 'combat_attack'
  | 'jump_land'
  | 'hand_articulation'
  | 'open_chest'
  | 'forge_hammer'
  | 'equip_weapon_rack'
  | 'crank_well'
  | 'warm_at_campfire'
  | 'motionbricks';

export const ALL_CHARACTER_MOTIONS: ReadonlyArray<{
  id: CharacterMotionId;
  label: string;
  description: string;
}> = [
  { id: 'idle', label: '1. Idle Breathing & Weight Shift', description: 'Relaxed standing stance with breathing, subtle weight shift, and natural finger curl.' },
  { id: 'walk', label: '2. Walk Cycle', description: 'Proportion-scaled stride with C1 Hermite foot arc and grounded stance plant.' },
  { id: 'run', label: '3. Run / Sprint Cycle', description: 'Forward-leaning run with vigorous knee drive, flight phase, and arm pump.' },
  { id: 'turn', label: '4. Turning / Direction Change', description: 'Stepped pivot turn with head/chest lead-in yaw and foot realignment.' },
  { id: 'crouch', label: '5. Crouching', description: 'Deep tactical squat with grounded soles and articulated knee/hip flexion.' },
  { id: 'sit', label: '6. Sitting', description: '90-degree hip and knee seated posture testing tassets, robes, and trousers.' },
  { id: 'arms_overhead', label: '7. Arms Raised Overhead', description: 'Full clavicle + shoulder elevation testing pauldron articulation and armhole cut.' },
  { id: 'arms_reach_chest', label: '8. Arms Reaching Forward / Across Chest', description: 'Cross-body forward reach testing anterior breastplate scye clearance.' },
  { id: 'torso_twist', label: '9. Torso Twist & Bend', description: 'Axial thoracic rotation proving rigid plate invariance vs. waist fauld articulation.' },
  { id: 'deep_flexion', label: '10. Deep Elbow & Knee Flexion', description: 'Simultaneous >115 deg elbow and knee flexion testing joint weights and poleyns.' },
  { id: 'combat_attack', label: '11. Weapon-Ready Stance & Attack', description: 'Martial guard stance transitioning into a torso-driven slash with closed weapon grip.' },
  { id: 'jump_land', label: '12. Jump & Cushioned Landing', description: 'Takeoff crouch, airborne extension, and shock-absorbing landing compression.' },
  { id: 'hand_articulation', label: '13. Hand Open / Fist / Grasp', description: 'Close-up 5-digit articulation cycling open spread, fist closure, and weapon grasp.' },
  { id: 'open_chest', label: '15. Loot & Open Treasure Chest', description: 'Kneels before a chest, grasps the front latch, lifts the hinged lid overhead, and inspects the hoard.' },
  { id: 'forge_hammer', label: '16. Blacksmith Anvil Hammering', description: 'Braces iron tongs with the left hand while driving rhythmic overhead war-hammer strikes onto the anvil face.' },
  { id: 'equip_weapon_rack', label: '17. Draw & Flourish from Weapon Rack', description: 'Reaches forward to grasp a weapon from the rack, steps back into an overhead diagonal flourish, and settles into guard.' },
  { id: 'crank_well', label: '18. Turn Wishing Well Winch Crank', description: 'Braces the well post with the left hand while cranking the iron winch handle in a 360-degree circle to haul the bucket.' },
  { id: 'warm_at_campfire', label: '19. Crouch & Warm Hands at Hearth', description: 'Drops into a low hearth crouch and extends both open palms toward the campfire with a gentle warming rub.' },
  { id: 'motionbricks', label: '14. MotionBricks Generated', description: 'Live generative motion from the local MotionBricks sidecar (requires the Python runtime).' },
  { id: 'bind_tpose', label: '0. Bind / Rest Pose', description: 'Unposed anatomical bind state for structural and symmetry inspection.' },
];

export type HandPoseMode = 'relaxed' | 'open' | 'fist' | 'grasp';

// Shared finger curl, spread, and thumb opposition angles per named hand pose.
// Stored at module scope so every motion evaluation reuses the same table.
const FINGER_CURL_MAP: Record<
  HandPoseMode,
  { prox: number; dist: number; spread: number; thumbOpp: number }
> = {
  open: { prox: -0.04, dist: 0.04, spread: 0.14, thumbOpp: -0.10 },
  relaxed: { prox: 0.22, dist: 0.28, spread: 0.05, thumbOpp: 0.12 },
  grasp: { prox: 0.48, dist: 0.58, spread: 0.02, thumbOpp: 0.28 },
  fist: { prox: 0.68, dist: 0.78, spread: -0.02, thumbOpp: 0.42 },
};

/**
 * Validates whether an untrusted string (such as a URL query value left over
 * from another Design Preview tab like Part Lab's `?hand=reference`) names a
 * supported Engine #6 5-digit hand pose. Returns undefined when invalid.
 */
export function parseHandPoseMode(value: unknown): HandPoseMode | undefined {
  if (typeof value !== 'string') return undefined;
  return Object.prototype.hasOwnProperty.call(FINGER_CURL_MAP, value)
    ? (value as HandPoseMode)
    : undefined;
}

export interface MotionEvaluationResult {
  motionId: CharacterMotionId;
  timeSec: number;
  hipOffsetY: number;
  lowestSoleY: number;
  maxBoneDisplacementM: number;
}

/**
 * A sampled motion clip supplied externally (e.g. MotionBricks-generated
 * frames retargeted onto the engine6 skeleton). Returning null from `sample`
 * falls back to the bind pose for that instant.
 */
export interface ExternalMotionClip {
  readonly durationSec: number;
  sample(timeSec: number): {
    rotations: Record<string, BoneEulerOffset>;
    /** Optional unit quaternions [x, y, z, w] per joint to avoid gimbal lock. */
    quaternions?: Record<string, [number, number, number, number]>;
    hipPositionOffset: [number, number, number];
  } | null;
}

// ============================================================================
// POSE EVALUATOR & DRIVER CLASS
// ============================================================================

interface BoneEulerOffset {
  rx: number;
  ry: number;
  rz: number;
}

// Reusable math temporaries for gimbal-free quaternion pose blending.
const _scratchEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _scratchTargetQuat = new THREE.Quaternion();
const _scratchPrevQuat = new THREE.Quaternion();

function readBoneQuaternion(
  pose: {
    rotations: Record<string, BoneEulerOffset>;
    quaternions?: Record<string, [number, number, number, number]>;
  },
  boneName: string,
  out: THREE.Quaternion,
): void {
  const q = pose.quaternions?.[boneName];
  if (q) {
    out.set(q[0], q[1], q[2], q[3]);
    if (out.lengthSq() > 1e-10) {
      out.normalize();
    } else {
      out.identity();
    }
    return;
  }
  const r = pose.rotations[boneName] || { rx: 0, ry: 0, rz: 0 };
  _scratchEuler.set(r.rx, r.ry, r.rz, 'XYZ');
  out.setFromEuler(_scratchEuler);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Evaluates a target pose map (`boneName -> { rx, ry, rz }`) and hip translation
 * `[dx, dy, dz]` for any `CharacterMotionId` at `timeSec`.
 */
export function sampleCharacterMotionPose(
  contract: AnatomicalContract,
  motionId: CharacterMotionId,
  timeSec: number,
  mobilityMultiplier = 1.0,
  handPoseOverride?: HandPoseMode,
): {
  rotations: Record<string, BoneEulerOffset>;
  hipPositionOffset: [number, number, number];
} {
  const rotations: Record<string, BoneEulerOffset> = {};
  const setRot = (name: string, rx: number, ry: number, rz: number) => {
    const spec = contract.jointMap[name];
    if (spec) {
      const env = spec.envelope;
      rotations[name] = {
        rx: clamp(rx, env.minRx, env.maxRx),
        ry: clamp(ry, env.minRy, env.maxRy),
        rz: clamp(rz, env.minRz, env.maxRz),
      };
    } else {
      rotations[name] = { rx, ry, rz };
    }
  };

  const H = contract.measurements.heightM;
  const isCentaur = contract.bodyPlan === 'centaur';
  const mob = clamp(mobilityMultiplier, 0.60, 1.0);
  // Seed-derived phase offset only for idle breathing in crowds; deterministic when timeSec is fixed
  const phase = timeSec * Math.PI * 2;

  let hipDx = 0;
  let hipDy = 0;
  let hipDz = 0;
  // Normalize the optional override once so unrecognized values (e.g. `?hand=reference`
  // carried across Design Preview tabs) fall back to the motion's natural hand pose.
  const handOverride = parseHandPoseMode(handPoseOverride);
  let handMode: HandPoseMode = handOverride || 'relaxed';

  switch (motionId) {
    case 'bind_tpose': {
      handMode = handOverride || 'open';
      break;
    }

    case 'idle': {
      const breath = Math.sin(phase * 0.45);
      const shift = Math.sin(phase * 0.22);
      hipDx = shift * H * 0.008;
      hipDy = -Math.abs(shift) * H * 0.003;
      setRot('hips', 0.02, shift * 0.04, -shift * 0.03);
      setRot('spine', 0.02 + breath * 0.018, -shift * 0.02, shift * 0.02);
      setRot('chest', 0.03 + breath * 0.025, -shift * 0.02, 0);
      setRot('neck', -0.02, shift * 0.04, 0);
      setRot('head', -0.02 - breath * 0.015, shift * 0.05, 0);
      // Natural relaxed arm hang with slight elbow bend
      setRot('clavicle.L', 0, 0, -0.04);
      setRot('clavicle.R', 0, 0, 0.04);
      setRot('upperArm.L', 0.06 + breath * 0.02, 0.08, 0.10);
      setRot('upperArm.R', 0.06 + breath * 0.02, -0.08, -0.10);
      setRot('foreArm.L', -0.22 - breath * 0.02, -0.15, 0);
      setRot('foreArm.R', -0.22 - breath * 0.02, 0.15, 0);
      setRot('thigh.L', -0.04 + shift * 0.03, 0, shift * 0.03);
      setRot('thigh.R', -0.04 - shift * 0.03, 0, shift * 0.03);
      setRot('shin.L', 0.08 - shift * 0.04, 0, 0);
      setRot('shin.R', 0.08 + shift * 0.04, 0, 0);
      setRot('foot.L', -0.04, 0, 0);
      setRot('foot.R', -0.04, 0, 0);
      break;
    }

    case 'walk': {
      // C1-continuous Hermite walk cycle (`Wildkin` C1 stance principle)
      const w = phase * 0.95;
      const sinW = Math.sin(w);
      const cosW = Math.cos(w);
      const stride = 0.52 * mob;

      const liftL = Math.max(0, cosW);
      const liftR = Math.max(0, -cosW);
      hipDy = -H * 0.014 * (1 - Math.abs(sinW));
      hipDx = sinW * H * 0.010;

      setRot('hips', 0.04, -sinW * 0.08, cosW * 0.04);
      setRot('spine', 0.04, sinW * 0.06, -cosW * 0.03);
      setRot('chest', 0.05, sinW * 0.10, 0);
      setRot('head', -0.04, -sinW * 0.06, 0);

      // Legs: hip swing + knee flexion during swing + stance ankle compensation
      setRot('thigh.L', -sinW * stride - liftL * 0.18, 0, 0);
      setRot('thigh.R', sinW * stride - liftR * 0.18, 0, 0);
      setRot('shin.L', 0.12 + liftL * 0.68 + Math.max(0, -sinW) * 0.14, 0, 0);
      setRot('shin.R', 0.12 + liftR * 0.68 + Math.max(0, sinW) * 0.14, 0, 0);
      setRot('foot.L', sinW * 0.24 - liftL * 0.22, 0, 0);
      setRot('foot.R', -sinW * 0.24 - liftR * 0.22, 0, 0);

      // Counter-swinging arms
      setRot('upperArm.L', sinW * 0.38 * mob, 0, 0.08);
      setRot('upperArm.R', -sinW * 0.38 * mob, 0, -0.08);
      setRot('foreArm.L', -0.32 - Math.max(0, -sinW) * 0.25, 0, 0);
      setRot('foreArm.R', -0.32 - Math.max(0, sinW) * 0.25, 0, 0);

      if (isCentaur) {
        setRot('hindThigh.L', sinW * stride * 0.9, 0, 0);
        setRot('hindThigh.R', -sinW * stride * 0.9, 0, 0);
        setRot('hindShin.L', 0.18 + liftR * 0.55, 0, 0);
        setRot('hindShin.R', 0.18 + liftL * 0.55, 0, 0);
      }
      break;
    }

    case 'run': {
      const w = phase * 1.55;
      const sinW = Math.sin(w);
      const cosW = Math.cos(w);
      const stride = 0.88 * mob;
      const liftL = Math.max(0, cosW);
      const liftR = Math.max(0, -cosW);

      hipDy = Math.abs(sinW) * H * 0.025 - H * 0.022;
      setRot('hips', 0.14, -sinW * 0.14, cosW * 0.06);
      setRot('spine', 0.12, sinW * 0.10, 0);
      setRot('chest', 0.14, sinW * 0.14, 0);
      setRot('head', -0.18, -sinW * 0.08, 0);

      setRot('thigh.L', -sinW * stride - liftL * 0.32, 0, 0);
      setRot('thigh.R', sinW * stride - liftR * 0.32, 0, 0);
      setRot('shin.L', 0.22 + liftL * 1.15, 0, 0);
      setRot('shin.R', 0.22 + liftR * 1.15, 0, 0);
      setRot('foot.L', sinW * 0.35 - liftL * 0.30, 0, 0);
      setRot('foot.R', -sinW * 0.35 - liftR * 0.30, 0, 0);

      setRot('upperArm.L', sinW * 0.72 * mob, 0, 0.12);
      setRot('upperArm.R', -sinW * 0.72 * mob, 0, -0.12);
      setRot('foreArm.L', -1.05 - Math.max(0, -sinW) * 0.35, 0, 0);
      setRot('foreArm.R', -1.05 - Math.max(0, sinW) * 0.35, 0, 0);
      handMode = handOverride || 'fist';

      if (isCentaur) {
        setRot('hindThigh.L', cosW * stride * 0.95, 0, 0);
        setRot('hindThigh.R', -cosW * stride * 0.95, 0, 0);
        setRot('hindShin.L', 0.25 + Math.max(0, -sinW) * 0.85, 0, 0);
        setRot('hindShin.R', 0.25 + Math.max(0, sinW) * 0.85, 0, 0);
      }
      break;
    }

    case 'turn': {
      const yaw = Math.sin(phase * 0.55) * 0.65;
      const step = Math.abs(Math.cos(phase * 0.55));
      hipDy = -step * H * 0.012;
      setRot('hips', 0.04, yaw * 0.45, 0);
      setRot('spine', 0.04, yaw * 0.30, 0);
      setRot('chest', 0.05, yaw * 0.35, 0);
      setRot('head', -0.02, yaw * 0.45, 0);
      setRot('thigh.L', -step * 0.28, yaw * 0.15, 0.05);
      setRot('thigh.R', -step * 0.18, -yaw * 0.15, -0.05);
      setRot('shin.L', step * 0.48, 0, 0);
      setRot('shin.R', step * 0.32, 0, 0);
      setRot('foot.L', -step * 0.20, 0, 0);
      setRot('foot.R', -step * 0.14, 0, 0);
      setRot('upperArm.L', 0.12, 0, 0.15);
      setRot('upperArm.R', 0.12, 0, -0.15);
      setRot('foreArm.L', -0.45, 0, 0);
      setRot('foreArm.R', -0.45, 0, 0);
      break;
    }

    case 'crouch': {
      const pulse = 0.85 + 0.15 * Math.sin(phase * 0.5);
      const depth = pulse * mob;
      hipDy = -H * (isCentaur ? 0.135 : 0.155) * depth;
      setRot('hips', (isCentaur ? 0.10 : 0.28) * depth, 0, 0);
      setRot('spine', 0.22 * depth, 0, 0);
      setRot('chest', 0.16 * depth, 0, 0);
      setRot('neck', -0.24 * depth, 0, 0);
      setRot('head', -0.22 * depth, 0, 0);

      if (isCentaur) {
        // Quadruped equine crouch: forelegs and hindlegs fold beneath the barrel
        setRot('thigh.L', 0.36 * depth, 0, 0.04);
        setRot('thigh.R', 0.36 * depth, 0, -0.04);
        setRot('shin.L', 1.12 * depth, 0, 0);
        setRot('shin.R', 1.12 * depth, 0, 0);
        setRot('foot.L', -0.45 * depth, 0, 0);
        setRot('foot.R', -0.45 * depth, 0, 0);
        setRot('hindThigh.L', -0.62 * depth, 0, 0);
        setRot('hindThigh.R', -0.62 * depth, 0, 0);
        setRot('hindShin.L', 1.18 * depth, 0, 0);
        setRot('hindShin.R', 1.18 * depth, 0, 0);
      } else {
        setRot('thigh.L', -1.08 * depth, 0.08, 0.06);
        setRot('thigh.R', -1.08 * depth, -0.08, -0.06);
        setRot('shin.L', 1.48 * depth, 0, 0);
        setRot('shin.R', 1.48 * depth, 0, 0);
        setRot('foot.L', -0.40 * depth, 0, 0);
        setRot('foot.R', -0.40 * depth, 0, 0);
      }

      setRot('upperArm.L', -0.35 * depth, 0, 0.18);
      setRot('upperArm.R', -0.35 * depth, 0, -0.18);
      setRot('foreArm.L', -0.85 * depth, 0, 0);
      setRot('foreArm.R', -0.85 * depth, 0, 0);
      break;
    }

    case 'sit': {
      hipDy = -H * (isCentaur ? 0.34 : 0.21);
      hipDz = isCentaur ? -H * 0.02 : -H * 0.04;
      setRot('hips', isCentaur ? -0.06 : -0.08, 0, 0);
      setRot('spine', 0.06, 0, 0);
      setRot('chest', 0.08, 0, 0);
      setRot('head', 0.04, Math.sin(phase * 0.3) * 0.08, 0);

      if (isCentaur) {
        // Grounded quadruped equine couchant posture:
        // Forelegs fold back under chest (carpus flexed, hooves tucked under brisket)
        setRot('thigh.L', -0.88, 0, 0.06);
        setRot('thigh.R', -0.88, 0, -0.06);
        setRot('shin.L', 1.95, 0, 0);
        setRot('shin.R', 1.95, 0, 0);
        setRot('foot.L', -1.02, 0, 0);
        setRot('foot.R', -1.02, 0, 0);
        // Hindlegs fold alongside croup and flank (hock flexed forward, stifle bent)
        setRot('hindThigh.L', 1.08, 0, 0.22);
        setRot('hindThigh.R', 1.08, 0, -0.22);
        setRot('hindShin.L', -1.88, 0, 0);
        setRot('hindShin.R', -1.88, 0, 0);
        setRot('hindFoot.L', 0.85, 0, 0);
        setRot('hindFoot.R', 0.85, 0, 0);
      } else {
        setRot('thigh.L', -1.42, 0.06, 0.05);
        setRot('thigh.R', -1.42, -0.06, -0.05);
        setRot('shin.L', 1.46, 0, 0);
        setRot('shin.R', 1.46, 0, 0);
        setRot('foot.L', -0.04, 0, 0);
        setRot('foot.R', -0.04, 0, 0);
      }

      // Hands resting near lap/thighs
      setRot('upperArm.L', -0.28, 0.15, 0.08);
      setRot('upperArm.R', -0.28, -0.15, -0.08);
      setRot('foreArm.L', -0.68, -0.35, 0);
      setRot('foreArm.R', -0.68, 0.35, 0);
      break;
    }

    case 'arms_overhead': {
      const wave = 0.88 + 0.12 * Math.sin(phase * 0.6);
      setRot('spine', -0.05 * wave, 0, 0);
      setRot('chest', -0.08 * wave, 0, 0);
      setRot('clavicle.L', 0, 0, 0.24 * wave * mob);
      setRot('clavicle.R', 0, 0, -0.24 * wave * mob);
      // Forward pitch (-rx) raises the vertical rest arm straight up overhead!
      setRot('upperArm.L', -2.62 * wave * mob, 0, 0.18);
      setRot('upperArm.R', -2.62 * wave * mob, 0, -0.18);
      setRot('foreArm.L', -0.24 * wave, 0, 0);
      setRot('foreArm.R', -0.24 * wave, 0, 0);
      handMode = handOverride || 'open';
      break;
    }

    case 'arms_reach_chest': {
      const reach = 0.85 + 0.15 * Math.sin(phase * 0.6);
      setRot('chest', 0.06, 0, 0);
      setRot('clavicle.L', 0, 0.18 * reach, 0);
      setRot('clavicle.R', 0, -0.18 * reach, 0);
      // Forward elevation (-rx) + inward adduction (-rz for L, +rz for R) across the breastplate
      setRot('upperArm.L', -1.35 * reach, 0.35, -0.32 * reach * mob);
      setRot('upperArm.R', -1.35 * reach, -0.35, 0.32 * reach * mob);
      setRot('foreArm.L', -0.58 * reach, -0.25, 0);
      setRot('foreArm.R', -0.58 * reach, 0.25, 0);
      handMode = handOverride || 'grasp';
      break;
    }

    case 'torso_twist': {
      const twist = Math.sin(phase * 0.65) * mob;
      const sideBend = Math.cos(phase * 0.65) * 0.18 * mob;
      setRot('hips', 0, twist * 0.18, 0);
      setRot('spine', 0.08, twist * 0.38, sideBend);
      setRot('chest', 0.06, twist * 0.44, sideBend * 0.8);
      setRot('neck', 0, twist * 0.25, -sideBend * 0.5);
      setRot('head', 0, twist * 0.30, 0);
      setRot('upperArm.L', -0.25, 0, 0.22);
      setRot('upperArm.R', -0.25, 0, -0.22);
      setRot('foreArm.L', -0.65, 0, 0);
      setRot('foreArm.R', -0.65, 0, 0);
      break;
    }

    case 'deep_flexion': {
      const flex = (0.82 + 0.18 * Math.sin(phase * 0.6)) * mob;
      hipDy = -H * 0.18 * flex;
      setRot('hips', 0.18 * flex, 0, 0);
      setRot('spine', 0.14 * flex, 0, 0);
      // Deep >115 deg knee and elbow flexion
      setRot('thigh.L', -1.25 * flex, 0, 0.06);
      setRot('thigh.R', -1.25 * flex, 0, -0.06);
      setRot('shin.L', 2.05 * flex, 0, 0);
      setRot('shin.R', 2.05 * flex, 0, 0);
      setRot('foot.L', -0.62 * flex, 0, 0);
      setRot('foot.R', -0.62 * flex, 0, 0);
      setRot('upperArm.L', -0.65 * flex, 0, 0.16);
      setRot('upperArm.R', -0.65 * flex, 0, -0.16);
      setRot('foreArm.L', -2.12 * flex, 0, 0);
      setRot('foreArm.R', -2.12 * flex, 0, 0);
      handMode = handOverride || 'fist';
      break;
    }

    case 'combat_attack': {
      // Windup -> diagonal slash -> guard recovery
      const swing = Math.sin(phase * 0.85);
      const strike = Math.max(0, swing);
      hipDy = -H * 0.045;
      hipDz = strike * H * 0.035;
      setRot('hips', 0.10, -0.25 + strike * 0.55, 0);
      setRot('spine', 0.12, -0.20 + strike * 0.48, 0);
      setRot('chest', 0.14, -0.25 + strike * 0.62, 0);
      setRot('head', -0.10, 0.20 - strike * 0.45, 0);
      setRot('jaw', strike * 0.28, 0, 0);

      // Lunge stance legs
      setRot('thigh.L', -0.45 - strike * 0.25, 0.12, 0.08);
      setRot('thigh.R', 0.22 + strike * 0.18, -0.18, -0.08);
      setRot('shin.L', 0.52 + strike * 0.28, 0, 0);
      setRot('shin.R', 0.24, 0, 0);
      setRot('foot.L', -0.12, 0, 0);
      setRot('foot.R', -0.22, 0, 0);

      // Right arm weapon slash, left arm shield/balance guard
      setRot('upperArm.R', -1.85 + strike * 1.45, -0.35 + strike * 0.65, -0.28);
      setRot('foreArm.R', -1.15 + strike * 0.75, 0, 0);
      setRot('hand.R', 0.25 * strike, 0, 0);

      setRot('upperArm.L', -0.78, 0.35, 0.25);
      setRot('foreArm.L', -1.10, -0.25, 0);
      handMode = handOverride || 'grasp';
      break;
    }

    case 'jump_land': {
      // Normalized cycle u in [0, 1): 0..0.30 takeoff crouch, 0.30..0.72 airborne, 0.72..1.0 cushioned landing
      const u = ((timeSec * 0.65) % 1 + 1) % 1;
      if (u < 0.30) {
        const c = Math.sin((u / 0.30) * Math.PI);
        hipDy = -H * 0.13 * c;
        setRot('hips', 0.22 * c, 0, 0);
        setRot('thigh.L', -0.92 * c, 0, 0);
        setRot('thigh.R', -0.92 * c, 0, 0);
        setRot('shin.L', 1.35 * c, 0, 0);
        setRot('shin.R', 1.35 * c, 0, 0);
        setRot('foot.L', -0.42 * c, 0, 0);
        setRot('foot.R', -0.42 * c, 0, 0);
        setRot('upperArm.L', 0.45 * c, 0, 0.12);
        setRot('upperArm.R', 0.45 * c, 0, -0.12);
      } else if (u < 0.72) {
        const air = Math.sin(((u - 0.30) / 0.42) * Math.PI);
        hipDy = H * 0.16 * air;
        setRot('hips', -0.08 * air, 0, 0);
        setRot('thigh.L', -0.35 * air, 0, 0.06);
        setRot('thigh.R', -0.15 * air, 0, -0.06);
        setRot('shin.L', 0.55 * air, 0, 0);
        setRot('shin.R', 0.25 * air, 0, 0);
        setRot('foot.L', 0.35 * air, 0, 0);
        setRot('foot.R', 0.35 * air, 0, 0);
        setRot('upperArm.L', -1.65 * air, 0, 0.22);
        setRot('upperArm.R', -1.65 * air, 0, -0.22);
        setRot('foreArm.L', -0.45 * air, 0, 0);
        setRot('foreArm.R', -0.45 * air, 0, 0);
      } else {
        const land = Math.sin(((u - 0.72) / 0.28) * Math.PI);
        hipDy = -H * 0.15 * land;
        setRot('hips', 0.25 * land, 0, 0);
        setRot('spine', 0.18 * land, 0, 0);
        setRot('thigh.L', -1.02 * land, 0, 0.05);
        setRot('thigh.R', -1.02 * land, 0, -0.05);
        setRot('shin.L', 1.45 * land, 0, 0);
        setRot('shin.R', 1.45 * land, 0, 0);
        setRot('foot.L', -0.42 * land, 0, 0);
        setRot('foot.R', -0.42 * land, 0, 0);
        setRot('upperArm.L', -0.35 * land, 0, 0.25);
        setRot('upperArm.R', -0.35 * land, 0, -0.25);
        setRot('foreArm.L', -0.75 * land, 0, 0);
        setRot('foreArm.R', -0.75 * land, 0, 0);
      }
      break;
    }

    case 'hand_articulation': {
      // Elevate forearms forward toward camera and angle wrists so palm + 5 digits are clearly visible
      setRot('upperArm.L', -0.48, 0.22, 0.14);
      setRot('upperArm.R', -0.48, -0.22, -0.14);
      setRot('foreArm.L', -1.08, -0.32, 0);
      setRot('foreArm.R', -1.08, 0.32, 0);
      setRot('hand.L', 0.12, 0.38, -0.12);
      setRot('hand.R', 0.12, -0.38, 0.12);
      const handCycle = ((timeSec * 0.5) % 1 + 1) % 1;
      if (handOverride) {
        handMode = handOverride;
      } else if (handCycle < 0.33) {
        handMode = 'open';
      } else if (handCycle < 0.66) {
        handMode = 'fist';
      } else {
        handMode = 'grasp';
      }
      break;
    }

    case 'open_chest': {
      // 3-beat chest looting sequence over a 2.6s loop: deep kneel -> grasp front latch -> lift lid -> inspect hoard.
      const u = ((timeSec / 2.6) % 1 + 1) % 1;
      const smooth = (x: number) => {
        const c = clamp(x, 0, 1);
        return c * c * (3 - 2 * c);
      };
      const crouchAmt = u < 0.85 ? smooth(Math.min(1, u / 0.22)) : smooth(1 - (u - 0.85) / 0.15);
      hipDy = -H * (isCentaur ? 0.14 : 0.195) * crouchAmt * mob;
      setRot('hips', (isCentaur ? 0.10 : 0.24) * crouchAmt, 0, 0);
      if (!isCentaur) {
        setRot('thigh.L', -1.16 * crouchAmt, 0.08, 0.06);
        setRot('thigh.R', -1.16 * crouchAmt, -0.08, -0.06);
        setRot('shin.L', 1.72 * crouchAmt, 0, 0);
        setRot('shin.R', 1.72 * crouchAmt, 0, 0);
        setRot('foot.L', -0.50 * crouchAmt, 0, 0);
        setRot('foot.R', -0.50 * crouchAmt, 0, 0);
      }

      if (u < 0.35) {
        const k = smooth(u / 0.35);
        setRot('spine', lerp(0.10, 0.36, k), 0, 0);
        setRot('chest', lerp(0.08, 0.28, k), 0, 0);
        setRot('neck', lerp(-0.04, -0.20, k), 0, 0);
        setRot('head', lerp(0.0, 0.08, k), 0, 0);
        setRot('upperArm.L', lerp(-0.35, -1.18, k), 0.16, -0.08);
        setRot('upperArm.R', lerp(-0.35, -1.18, k), -0.16, 0.08);
        setRot('foreArm.L', lerp(-0.45, -0.38, k), 0, 0);
        setRot('foreArm.R', lerp(-0.45, -0.38, k), 0, 0);
        handMode = handOverride || 'grasp';
      } else if (u < 0.72) {
        const k = smooth((u - 0.35) / 0.37);
        setRot('spine', lerp(0.32, 0.14, k), 0, 0);
        setRot('chest', lerp(0.26, 0.12, k), 0, 0);
        setRot('neck', lerp(-0.18, -0.10, k), 0, 0);
        setRot('head', lerp(0.06, -0.06, k), 0, 0);
        setRot('upperArm.L', lerp(-1.08, -2.05, k), 0.12, 0.10);
        setRot('upperArm.R', lerp(-1.08, -2.05, k), -0.12, -0.10);
        setRot('foreArm.L', lerp(-0.62, -0.42, k), 0, 0);
        setRot('foreArm.R', lerp(-0.62, -0.42, k), 0, 0);
        handMode = handOverride || (k < 0.5 ? 'grasp' : 'open');
      } else {
        const k = smooth((u - 0.72) / 0.28);
        const awe = Math.sin(k * Math.PI);
        setRot('spine', 0.20, -0.08 * awe, 0);
        setRot('chest', 0.18, -0.10 * awe, 0);
        setRot('head', 0.18 * awe, 0.08 * awe, 0);
        setRot('jaw', 0.14 * awe, 0, 0);
        setRot('upperArm.L', lerp(-1.55, -1.12, k), 0.18, 0.08);
        setRot('foreArm.L', lerp(-0.55, -0.78, k), -0.15, 0);
        setRot('upperArm.R', lerp(-1.45, -0.82, k), -0.22, -0.12);
        setRot('foreArm.R', lerp(-0.52, -1.15, k), 0.22, 0);
        handMode = handOverride || 'open';
      }
      break;
    }

    case 'forge_hammer': {
      // Rhythmic overhead hammer blows onto the heated billet (~1.25s period).
      const u = ((timeSec / 1.25) % 1 + 1) % 1;
      // Curve peaks windup high around u=0.45 and drives rapidly down onto anvil at u=0.68.
      const strikeDrive =
        u < 0.45
          ? Math.sin((u / 0.45) * (Math.PI * 0.5)) // lift hammer back
          : u < 0.70
            ? Math.cos(((u - 0.45) / 0.25) * (Math.PI * 0.5)) // crisp accelerating down-swing
            : -0.22 * Math.sin(((u - 0.70) / 0.30) * Math.PI); // rebound absorb on anvil face
      const impactBlend = 1 - Math.abs(strikeDrive);

      hipDy = -H * 0.042;
      setRot('hips', 0.08, -0.12 + (1 - strikeDrive) * 0.18, 0);
      setRot('spine', 0.14 + (1 - strikeDrive) * 0.14, -0.10 + (1 - strikeDrive) * 0.18, 0);
      setRot('chest', 0.12 + (1 - strikeDrive) * 0.16, -0.12 + (1 - strikeDrive) * 0.24, 0);
      setRot('neck', -0.10, 0.06, 0);
      setRot('head', 0.12, 0.05, 0);

      // Wide balanced smith stance.
      if (!isCentaur) {
        setRot('thigh.L', -0.34, 0.10, 0.08);
        setRot('thigh.R', 0.14, -0.14, -0.08);
        setRot('shin.L', 0.44, 0, 0);
        setRot('shin.R', 0.22, 0, 0);
        setRot('foot.L', -0.12, 0, 0);
        setRot('foot.R', -0.18, 0, 0);
      }

      // Left hand holds heavy iron tongs steadily over the anvil face.
      setRot('clavicle.L', 0, 0.12, 0.04);
      setRot('upperArm.L', -0.86 - 0.06 * impactBlend, 0.22, 0.06);
      setRot('foreArm.L', -0.72, -0.18, 0);

      // Right arm swings war-hammer cleanly overhead -> sharp anvil impact.
      setRot('clavicle.R', 0, -0.12 * strikeDrive, -0.12 * Math.max(0, strikeDrive));
      setRot('upperArm.R', -1.05 - 1.38 * strikeDrive * mob, -0.18 * strikeDrive, -0.16);
      setRot('foreArm.R', -0.68 - 0.62 * Math.max(0, strikeDrive), 0, 0);
      setRot('hand.R', 0.18 - 0.36 * Math.max(0, strikeDrive), 0, 0);
      handMode = handOverride || 'grasp';
      break;
    }

    case 'equip_weapon_rack': {
      // 3-beat draw -> overhead diagonal flourish -> guard settle (~2.4s loop).
      const u = ((timeSec / 2.4) % 1 + 1) % 1;
      const smooth = (x: number) => {
        const c = clamp(x, 0, 1);
        return c * c * (3 - 2 * c);
      };

      if (u < 0.38) {
        const k = smooth(u / 0.38);
        hipDy = -H * 0.03 * k;
        hipDz = H * 0.04 * k;
        setRot('hips', 0.06 * k, -0.14 * k, 0);
        setRot('spine', 0.12 * k, -0.10 * k, 0);
        setRot('chest', 0.14 * k, -0.12 * k, 0);
        setRot('head', -0.06 * k, 0.12 * k, 0);
        if (!isCentaur) {
          setRot('thigh.L', -0.28 * k, 0.06, 0.05);
          setRot('thigh.R', 0.12 * k, -0.08, -0.05);
          setRot('shin.L', 0.36 * k, 0, 0);
          setRot('shin.R', 0.16 * k, 0, 0);
        }
        setRot('upperArm.R', lerp(-0.35, -1.48, k), -0.12, -0.08);
        setRot('foreArm.R', lerp(-0.42, -0.32, k), 0, 0);
        setRot('upperArm.L', -0.45 * k, 0.14, 0.12);
        setRot('foreArm.L', -0.58, 0, 0);
      } else if (u < 0.74) {
        const k = smooth((u - 0.38) / 0.36);
        const arc = Math.sin(k * Math.PI);
        hipDy = -H * 0.045;
        hipDz = lerp(H * 0.04, -H * 0.02, k);
        setRot('hips', 0.08, lerp(-0.14, 0.24, k), 0);
        setRot('spine', 0.10, lerp(-0.10, 0.28, k), 0);
        setRot('chest', 0.12, lerp(-0.12, 0.36, k), 0);
        setRot('head', -0.08, lerp(0.12, -0.26, k), 0);
        if (!isCentaur) {
          setRot('thigh.L', -0.42, 0.10, 0.07);
          setRot('thigh.R', 0.20, -0.14, -0.07);
          setRot('shin.L', 0.50, 0, 0);
          setRot('shin.R', 0.24, 0, 0);
        }
        setRot('upperArm.R', -1.48 - 1.05 * arc * mob + 0.85 * k, -0.28 * arc, -0.32 * mob);
        setRot('foreArm.R', -0.35 - 0.55 * k, 0.25 * arc, 0);
        setRot('hand.R', 0.25 * arc, 0, 0);
        setRot('upperArm.L', -0.74, 0.28, 0.22);
        setRot('foreArm.L', -0.95, -0.20, 0);
      } else {
        hipDy = -H * 0.04;
        setRot('hips', 0.08, 0.20, 0);
        setRot('spine', 0.08, 0.18, 0);
        setRot('chest', 0.10, 0.24, 0);
        setRot('head', -0.06, -0.18, 0);
        if (!isCentaur) {
          setRot('thigh.L', -0.36, 0.08, 0.06);
          setRot('thigh.R', 0.18, -0.12, -0.06);
          setRot('shin.L', 0.44, 0, 0);
          setRot('shin.R', 0.22, 0, 0);
        }
        setRot('upperArm.R', -0.92, -0.16, -0.18);
        setRot('foreArm.R', -0.98, 0, 0);
        setRot('upperArm.L', -0.78, 0.30, 0.22);
        setRot('foreArm.L', -1.04, -0.22, 0);
      }
      handMode = handOverride || 'grasp';
      break;
    }

    case 'crank_well': {
      // Smooth 360-degree iron winch crank rotation while bracing the stone well post.
      const theta = phase * 0.9;
      const sT = Math.sin(theta);
      const cT = Math.cos(theta);
      hipDy = -H * 0.032;
      hipDz = cT * H * 0.015;
      setRot('hips', 0.06, -0.12 + 0.08 * cT, 0);
      setRot('spine', 0.12 + 0.06 * sT, 0.14 * cT, 0.05 * sT);
      setRot('chest', 0.10 + 0.08 * sT, 0.18 * cT, 0.04 * sT);
      setRot('head', 0.04, -0.08, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.24, 0.08, 0.06);
        setRot('thigh.R', 0.10, -0.10, -0.06);
        setRot('shin.L', 0.34, 0, 0);
        setRot('shin.R', 0.18, 0, 0);
        setRot('foot.L', -0.10, 0, 0);
        setRot('foot.R', -0.12, 0, 0);
      }

      // Left arm braces against the timber roof post for leverage.
      setRot('upperArm.L', -0.82, 0.24, 0.12);
      setRot('foreArm.L', -0.68, -0.16, 0);

      // Right arm drives a continuous cranking circle in the sagittal plane.
      setRot('upperArm.R', -1.06 + 0.40 * sT * mob, -0.18 - 0.10 * cT, -0.14 + 0.12 * cT);
      setRot('foreArm.R', -0.76 - 0.36 * cT * mob, 0, 0);
      setRot('hand.R', 0.12 * sT, 0, 0);
      handMode = handOverride || 'grasp';
      break;
    }

    case 'warm_at_campfire': {
      // Low crouch beside the hearth with gentle bilateral hand warming rubs.
      const sway = Math.sin(phase * 0.55);
      const rub = Math.sin(phase * 1.45);
      hipDy = -H * (isCentaur ? 0.135 : 0.162);
      setRot('hips', isCentaur ? 0.08 : 0.26, sway * 0.05, 0);
      setRot('spine', 0.20, sway * 0.04, 0);
      setRot('chest', 0.14, sway * 0.04, 0);
      setRot('neck', -0.18, 0, 0);
      setRot('head', -0.16, sway * 0.08, 0);

      if (isCentaur) {
        setRot('thigh.L', 0.36, 0, 0.04);
        setRot('thigh.R', 0.36, 0, -0.04);
        setRot('shin.L', 1.12, 0, 0);
        setRot('shin.R', 1.12, 0, 0);
        setRot('foot.L', -0.45, 0, 0);
        setRot('foot.R', -0.45, 0, 0);
      } else {
        setRot('thigh.L', -1.14, 0.10, 0.07);
        setRot('thigh.R', -1.14, -0.10, -0.07);
        setRot('shin.L', 1.60, 0, 0);
        setRot('shin.R', 1.60, 0, 0);
        setRot('foot.L', -0.44, 0, 0);
        setRot('foot.R', -0.44, 0, 0);
      }

      // Extended open palms toward the warm fire with gentle alternating rub.
      setRot('upperArm.L', -0.94 + 0.06 * rub, 0.22, -0.12);
      setRot('upperArm.R', -0.94 - 0.06 * rub, -0.22, 0.12);
      setRot('foreArm.L', -0.78 + 0.08 * rub, -0.25, 0);
      setRot('foreArm.R', -0.78 - 0.08 * rub, 0.25, 0);
      setRot('hand.L', -0.14 + 0.10 * rub, 0.18, 0);
      setRot('hand.R', -0.14 - 0.10 * rub, -0.18, 0);
      handMode = handOverride || 'open';
      break;
    }
  }

  // Apply 5-Digit Hand Articulation (`Thumb`, `Index`, `Middle`, `Ring`, `Pinky`)
  // Because the rest palm faces medially (-X for L, +X for R) and digits point down (-Y)
  // arrayed along Z (+Z anterior thumb/index -> -Z posterior pinky):
  //   - Flexion/curl into the palm is rotation around Z (`rz = -sx * curl`)
  //   - Finger splay/abduction along Z is rotation around X (`rx = -spread * spreadMul`)
  // Guard with a relaxed fallback in case an unvalidated pose reaches this lookup.
  const fPose = FINGER_CURL_MAP[handMode] ?? FINGER_CURL_MAP.relaxed;
  const fingerList: ReadonlyArray<{ id: string; spreadMul: number; curlMul: number }> = [
    { id: 'Thumb', spreadMul: -0.6, curlMul: 0.55 },
    { id: 'Index', spreadMul: -0.75, curlMul: 0.92 },
    { id: 'Middle', spreadMul: 0.0, curlMul: 1.0 },
    { id: 'Ring', spreadMul: 0.65, curlMul: 1.05 },
    { id: 'Pinky', spreadMul: 1.20, curlMul: 1.10 },
  ];

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    for (const f of fingerList) {
      const p1 = `finger${f.id}1.${side}`;
      const p2 = `finger${f.id}2.${side}`;
      if (f.id === 'Thumb') {
        // Positive rx pitches the downward (-Y) thumb toward the index/middle fingers (-Z),
        // while -sx * curl bends it medially across the palm
        setRot(p1, fPose.prox * 0.48, -sx * fPose.thumbOpp * 0.5, -sx * fPose.prox * f.curlMul);
        setRot(p2, fPose.dist * 0.35, 0, -sx * fPose.dist * 0.55);
      } else {
        setRot(p1, -fPose.spread * f.spreadMul, 0, -sx * fPose.prox * f.curlMul);
        setRot(p2, 0, 0, -sx * fPose.dist * f.curlMul);
      }
    }
  }

  // Secondary Tail Sway (`tail.1..3`)
  if (contract.jointMap['tail.1']) {
    const tailWave = Math.sin(phase * 0.65);
    const tailCos = Math.cos(phase * 0.65);
    setRot('tail.1', 0.18 + Math.abs(tailWave) * 0.08, tailWave * 0.28, 0);
    setRot('tail.2', 0.14, tailCos * 0.34, 0);
    setRot('tail.3', 0.10, (tailWave + tailCos) * 0.25, 0);
  }

  return {
    rotations,
    hipPositionOffset: [hipDx, hipDy, hipDz],
  };
}

/**
 * Stateful motion controller that drives a `BuiltCharacterSkeleton` and supports
 * smooth cross-fade blending when switching between any two `CharacterMotionId`s.
 */
export class CharacterMotionController {
  private currentMotion: CharacterMotionId = 'idle';
  private previousMotion: CharacterMotionId = 'idle';
  private transitionElapsed = 1.0;
  private transitionDuration = 0.22;
  private handPoseOverride?: HandPoseMode;
  private restHipPos: [number, number, number];
  private externalClip: ExternalMotionClip | null = null;

  /**
   * Attaches a sampled clip used whenever `currentMotion`/`previousMotion` is
   * `'motionbricks'`. Pass null to detach (the motion then falls back to the
   * bind pose plus procedural finger/tail articulation).
   */
  setExternalClip(clip: ExternalMotionClip | null): void {
    this.externalClip = clip;
  }

  private samplePose(
    motionId: CharacterMotionId,
    timeSec: number,
  ): {
    rotations: Record<string, BoneEulerOffset>;
    quaternions?: Record<string, [number, number, number, number]>;
    hipPositionOffset: [number, number, number];
  } {
    if (motionId === 'motionbricks' && this.externalClip) {
      return (
        this.externalClip.sample(timeSec) ??
        sampleCharacterMotionPose(this.contract, 'bind_tpose', timeSec, this.mobilityMultiplier)
      );
    }
    return sampleCharacterMotionPose(
      this.contract,
      motionId,
      timeSec,
      this.mobilityMultiplier,
      this.handPoseOverride,
    );
  }

  constructor(
    public readonly contract: AnatomicalContract,
    public readonly rig: BuiltCharacterSkeleton,
    public mobilityMultiplier = 1.0,
  ) {
    const hipSpec = contract.jointMap['hips'];
    this.restHipPos = hipSpec ? [...hipSpec.localOffset] : [0, contract.measurements.inseamM, 0];
  }

  setMotion(nextMotion: CharacterMotionId, transitionDuration = 0.22): void {
    if (nextMotion !== this.currentMotion) {
      this.previousMotion = this.currentMotion;
      this.currentMotion = nextMotion;
      this.transitionDuration = Math.max(0.01, transitionDuration);
      this.transitionElapsed = 0;
    }
  }

  getMotion(): CharacterMotionId {
    return this.currentMotion;
  }

  setHandPoseOverride(mode?: HandPoseMode): void {
    // Discard unknown pose strings so runtime calls cannot poison motion sampling.
    this.handPoseOverride = parseHandPoseMode(mode);
  }

  /**
   * Evaluates and applies the pose at `timeSec` (with `dtSec` advancing any
   * active cross-fade transition) using shortest-arc quaternion SLERP so
   * turns and cross-fades never suffer Euler gimbal spin, then updates world matrices.
   */
  applyAtTime(timeSec: number, dtSec = 0.016): MotionEvaluationResult {
    this.transitionElapsed += Math.max(0, dtSec);
    const blend = Math.min(1, this.transitionElapsed / this.transitionDuration);
    // Ease cross-fade progress with smoothstep so transitions start and settle smoothly.
    const smoothBlend = blend * blend * (3 - 2 * blend);

    const targetPose = this.samplePose(this.currentMotion, timeSec);

    const prevPose =
      blend < 0.999 ? this.samplePose(this.previousMotion, timeSec) : null;

    let maxBoneDisplacementM = 0;

    for (const jSpec of this.contract.joints) {
      const bone = this.rig.boneByName.get(jSpec.name);
      if (!bone) continue;

      if (prevPose) {
        readBoneQuaternion(prevPose, jSpec.name, _scratchPrevQuat);
        readBoneQuaternion(targetPose, jSpec.name, _scratchTargetQuat);
        bone.quaternion.slerpQuaternions(_scratchPrevQuat, _scratchTargetQuat, smoothBlend);
      } else {
        readBoneQuaternion(targetPose, jSpec.name, _scratchTargetQuat);
        bone.quaternion.copy(_scratchTargetQuat);
      }
    }

    const hipsBone = this.rig.boneByName.get('hips');
    let hipOffsetY = targetPose.hipPositionOffset[1];
    if (hipsBone) {
      const dx = prevPose
        ? lerp(prevPose.hipPositionOffset[0], targetPose.hipPositionOffset[0], smoothBlend)
        : targetPose.hipPositionOffset[0];
      const dy = prevPose
        ? lerp(prevPose.hipPositionOffset[1], targetPose.hipPositionOffset[1], smoothBlend)
        : targetPose.hipPositionOffset[1];
      const dz = prevPose
        ? lerp(prevPose.hipPositionOffset[2], targetPose.hipPositionOffset[2], smoothBlend)
        : targetPose.hipPositionOffset[2];
      hipOffsetY = dy;
      hipsBone.position.set(
        this.restHipPos[0] + dx,
        this.restHipPos[1] + dy,
        this.restHipPos[2] + dz,
      );
    }

    this.rig.rootBone.updateMatrixWorld(true);
    this.rig.skeleton.update();

    // Measure actual world-space bone displacement vs bind rest positions
    const tmpVec = new THREE.Vector3();
    let lowestSoleY = Infinity;
    for (const jSpec of this.contract.joints) {
      const bone = this.rig.boneByName.get(jSpec.name);
      if (!bone) continue;
      bone.getWorldPosition(tmpVec);
      const disp = Math.hypot(
        tmpVec.x - jSpec.worldPos[0],
        tmpVec.y - jSpec.worldPos[1],
        tmpVec.z - jSpec.worldPos[2],
      );
      if (disp > maxBoneDisplacementM) {
        maxBoneDisplacementM = disp;
      }
      if (jSpec.name === 'toe.L' || jSpec.name === 'toe.R' || jSpec.name === 'hindHoof.L' || jSpec.name === 'hindHoof.R') {
        lowestSoleY = Math.min(lowestSoleY, tmpVec.y);
      }
    }

    return {
      motionId: this.currentMotion,
      timeSec,
      hipOffsetY,
      lowestSoleY: Number.isFinite(lowestSoleY) ? lowestSoleY : 0,
      maxBoneDisplacementM,
    };
  }
}
