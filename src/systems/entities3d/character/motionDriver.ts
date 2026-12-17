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
//
// READING GUIDE (WHERE TO FIND THINGS):
//   - Motion Types & Metadata: `CharacterMotionId`, UI list `ALL_CHARACTER_MOTIONS`, `HandPoseMode`.
//   - Hand Pose Weights & Fingers: `FINGER_CURL_MAP`, `computeMotionHandWeights` (independent L/R
//     hands & smoothstep cycling), and `applyProceduralFingersToPose` (also used on MotionBricks).
//   - Pose Evaluator (`sampleCharacterMotionPose`): per-motion joint curves for motions 0..19.
//   - Stateful Driver (`CharacterMotionController`): cross-fade blending, exponential hand smoothing,
//     and `getActiveHandWeights()` read by Wildkin M5 skeletons.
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
  | 'spell_cast'
  | 'bow_shoot'
  | 'shield_block'
  | 'dodge_evade'
  | 'stealth_sneak'
  | 'swim_tread'
  | 'climb_ladder'
  | 'drink_potion'
  | 'play_lute'
  | 'read_spellbook'
  | 'emote_wave'
  | 'emote_bow'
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
  { id: 'spell_cast', label: '20. Channeled Spellcast & Release', description: 'Gathers arcane energy at the chest, raises both hands to charge, and unleashes a forward dual-palm spell thrust.' },
  { id: 'bow_shoot', label: '21. Bow Draw, Aim & Loose', description: 'Side-angled archer stance: nocks an arrow, draws cleanly to the cheek, holds aim, and looses with follow-through.' },
  { id: 'shield_block', label: '22. Shield Guard, Block & Riposte', description: 'Braces behind an angled shield, absorbs a heavy impact recoil, and counters with a crisp weapon riposte.' },
  { id: 'dodge_evade', label: '23. Combat Sidestep & Evade', description: 'Drops into a low tactical weave, sidesteps sharply out of the strike lane, and recovers into combat guard.' },
  { id: 'stealth_sneak', label: '24. Stealth Sneak & Crouch-Walk', description: 'Low crouched sneaking gait with careful foot placement and alert head scan.' },
  { id: 'swim_tread', label: '25. Swimming Breaststroke / Tread', description: 'Buoyant forward pitch with sweeping breaststroke arms and alternating kicks.' },
  { id: 'climb_ladder', label: '26. Ladder Climb (Hand-over-Hand)', description: 'Upright contralateral hand-over-hand reach paired with alternating high-step rungs.' },
  { id: 'drink_potion', label: '27. Uncork & Drink Potion', description: 'Lifts an alchemist flask smoothly to the lips, tilts back for a sip, and lowers it to rest.' },
  { id: 'play_lute', label: '28. Bard Lute Strumming', description: 'Cradles a wooden lute on the left arm while rhythmically strumming chords with the right hand.' },
  { id: 'read_spellbook', label: '29. Study Open Spellbook', description: 'Holds an open tome in the left palm while tracing arcane runes and turning pages with the right.' },
  { id: 'emote_wave', label: '30. Friendly Wave Emote', description: 'Raises the right arm beside the head with an open palm for a cheerful greeting wave.' },
  { id: 'emote_bow', label: '31. Courtly Formal Bow', description: 'Performs a graceful forward bow at the waist with sweeping courtly arm gestures.' },
  { id: 'motionbricks', label: '14. MotionBricks Generated', description: 'Live generative motion from the local MotionBricks sidecar (requires the Python runtime).' },
  { id: 'bind_tpose', label: '0. Bind / Rest Pose', description: 'Unposed anatomical bind state for structural and symmetry inspection.' },
];

export type HandPoseMode = 'relaxed' | 'open' | 'fist' | 'grasp';

/**
 * Blended weights across the four canonical hand poses, always summing to 1.0.
 * Smooth interpolation between poses uses these weights instead of discrete snaps
 * so both Engine #6 procedural rigs and docked MetaHuman M5 fingers articulate smoothly.
 */
export interface HandPoseWeights {
  open: number;
  relaxed: number;
  grasp: number;
  fist: number;
}

/** Independent target or blended hand weights for left (`L`) and right (`R`) hands. */
export interface HandPosePair {
  left: HandPoseWeights;
  right: HandPoseWeights;
}

/** Optional per-hand manual overrides used when holding one-handed weapons vs empty off-hand. */
export interface HandPoseOverridePair {
  left?: HandPoseMode;
  right?: HandPoseMode;
}

// Shared finger curl, spread, and thumb opposition angles per named hand pose
// for Engine #6 procedural rigs (2-segment digits with [-1.65, 1.65] rad proximal
// and [-2.40, 2.40] rad combined PIP+DIP distal non-thumb envelopes).
// Values are calibrated so `fist` curls all fingers >210 deg flush into the palm and
// `grasp` forms an anatomical ~120 deg weapon/haft wrap with real thumb opposition.
const FINGER_CURL_MAP: Record<
  HandPoseMode,
  { prox: number; dist: number; spread: number; thumbOpp: number; thumbFlex: number }
> = {
  open: { prox: -0.06, dist: -0.02, spread: 0.16, thumbOpp: -0.14, thumbFlex: -0.08 },
  relaxed: { prox: 0.28, dist: 0.38, spread: 0.04, thumbOpp: 0.18, thumbFlex: 0.24 },
  grasp: { prox: 0.92, dist: 1.16, spread: -0.02, thumbOpp: 0.60, thumbFlex: 0.78 },
  fist: { prox: 1.54, dist: 2.22, spread: -0.06, thumbOpp: 0.75, thumbFlex: 0.86 },
};

const HAND_POSE_MODES: ReadonlyArray<HandPoseMode> = ['open', 'relaxed', 'grasp', 'fist'];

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

function weightsForMode(mode: HandPoseMode): HandPoseWeights {
  return {
    open: mode === 'open' ? 1 : 0,
    relaxed: mode === 'relaxed' ? 1 : 0,
    grasp: mode === 'grasp' ? 1 : 0,
    fist: mode === 'fist' ? 1 : 0,
  };
}

function blendHandWeights(a: HandPoseMode, b: HandPoseMode, t: number): HandPoseWeights {
  const u = clamp(t, 0, 1);
  const wa = weightsForMode(a);
  const wb = weightsForMode(b);
  return {
    open: wa.open * (1 - u) + wb.open * u,
    relaxed: wa.relaxed * (1 - u) + wb.relaxed * u,
    grasp: wa.grasp * (1 - u) + wb.grasp * u,
    fist: wa.fist * (1 - u) + wb.fist * u,
  };
}

function cloneWeights(w: HandPoseWeights): HandPoseWeights {
  return { open: w.open, relaxed: w.relaxed, grasp: w.grasp, fist: w.fist };
}

function mixWeights(a: HandPoseWeights, b: HandPoseWeights, t: number): HandPoseWeights {
  const u = clamp(t, 0, 1);
  return {
    open: a.open + (b.open - a.open) * u,
    relaxed: a.relaxed + (b.relaxed - a.relaxed) * u,
    grasp: a.grasp + (b.grasp - a.grasp) * u,
    fist: a.fist + (b.fist - a.fist) * u,
  };
}

const FINGER_LIST: ReadonlyArray<{ id: string; spreadMul: number; curlMul: number }> = [
  { id: 'Thumb', spreadMul: -0.6, curlMul: 0.72 },
  { id: 'Index', spreadMul: -0.75, curlMul: 0.97 },
  { id: 'Middle', spreadMul: 0.0, curlMul: 1.0 },
  { id: 'Ring', spreadMul: 0.65, curlMul: 1.02 },
  { id: 'Pinky', spreadMul: 1.20, curlMul: 1.04 },
];

/**
 * Writes blended 5-digit procedural finger rotations onto a pose `rotations` map
 * for both `L` and `R` hands independently using normalized `HandPosePair` weights.
 * Shared by procedural clips and MotionBricks clips so neural SOMA body animations
 * keep natural weapon grips and finger articulation on Engine #6 rigs.
 */
export function applyProceduralFingersToPose(
  contract: AnatomicalContract,
  rotations: Record<string, BoneEulerOffset>,
  handWeights: HandPosePair,
): void {
  const setFingerRot = (name: string, rx: number, ry: number, rz: number) => {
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

  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const w = side === 'L' ? handWeights.left : handWeights.right;
    const sum = Math.max(1e-6, w.open + w.relaxed + w.grasp + w.fist);
    let prox = 0;
    let dist = 0;
    let spread = 0;
    let thumbOpp = 0;
    let thumbFlex = 0;
    for (const mode of HAND_POSE_MODES) {
      const weight = (w[mode] ?? 0) / sum;
      const preset = FINGER_CURL_MAP[mode];
      prox += preset.prox * weight;
      dist += preset.dist * weight;
      spread += preset.spread * weight;
      thumbOpp += preset.thumbOpp * weight;
      thumbFlex += preset.thumbFlex * weight;
    }

    for (const f of FINGER_LIST) {
      const p1 = `finger${f.id}1.${side}`;
      const p2 = `finger${f.id}2.${side}`;
      if (f.id === 'Thumb') {
        // Positive rx sweeps the downward (-Y) thumb ulnar-ward (-Z) over the curled index/middle
        // phalanges, -sx * ry pronates its pad, and opposite sign on p2.rz prevents the tip from
        // flaring out perpendicular to the palm.
        setFingerRot(p1, thumbFlex * 0.56, -sx * thumbOpp * 0.20, -sx * thumbFlex * 0.56);
        setFingerRot(p2, thumbFlex * 0.78, 0, sx * thumbFlex * 0.10);
      } else {
        setFingerRot(p1, -spread * f.spreadMul, 0, -sx * prox * f.curlMul);
        setFingerRot(p2, 0, 0, -sx * dist * f.curlMul);
      }
    }
  }
}

/**
 * Computes normalized left and right hand pose weights for any motion, timestamp,
 * and optional per-hand overrides. Keeps `hand_articulation` smoothly cycling
 * `open -> relaxed -> grasp -> fist -> open` and assigns realistic per-hand defaults
 * (e.g., right-hand weapon grip with relaxed free left hand in sword stances).
 */
export function computeMotionHandWeights(
  motionId: CharacterMotionId,
  timeSec: number,
  overrides?: HandPoseMode | HandPoseOverridePair,
): HandPosePair {
  let ovL: HandPoseMode | undefined;
  let ovR: HandPoseMode | undefined;
  if (typeof overrides === 'string') {
    const parsed = parseHandPoseMode(overrides);
    ovL = parsed;
    ovR = parsed;
  } else if (overrides && typeof overrides === 'object') {
    ovL = parseHandPoseMode(overrides.left);
    ovR = parseHandPoseMode(overrides.right);
  }

  let leftWeights: HandPoseWeights;
  let rightWeights: HandPoseWeights;

  const smoothstep01 = (x: number) => {
    const c = clamp(x, 0, 1);
    return c * c * (3 - 2 * c);
  };

  if (motionId === 'hand_articulation') {
    // Continuous 4-second cycle across all 4 landmarks so inspection views show fluid finger motion.
    const cycle = (((timeSec / 4.0) % 1) + 1) % 1;
    const seq: ReadonlyArray<HandPoseMode> = ['open', 'relaxed', 'grasp', 'fist', 'open'];
    const segFloat = cycle * 4;
    const segIdx = Math.min(3, Math.floor(segFloat));
    const localT = smoothstep01(segFloat - segIdx);
    const w = blendHandWeights(seq[segIdx], seq[segIdx + 1], localT);
    leftWeights = w;
    rightWeights = cloneWeights(w);
  } else if (motionId === 'open_chest') {
    // Smooth 4.2s hand cycle matching the body loop: relaxed -> grasp latch -> release open -> relaxed.
    const u = (((timeSec / 4.2) % 1) + 1) % 1;
    const w =
      u < 0.16
        ? blendHandWeights('relaxed', 'grasp', smoothstep01(u / 0.16))
        : u < 0.48
          ? weightsForMode('grasp')
          : u < 0.60
            ? blendHandWeights('grasp', 'open', smoothstep01((u - 0.48) / 0.12))
            : u < 0.80
              ? weightsForMode('open')
              : blendHandWeights('open', 'relaxed', smoothstep01((u - 0.80) / 0.20));
    leftWeights = w;
    rightWeights = cloneWeights(w);
  } else if (motionId === 'stealth_sneak') {
    // Partially curled alert hands (60% relaxed, 40% grasp) while prowling.
    leftWeights = blendHandWeights('relaxed', 'grasp', 0.4);
    rightWeights = blendHandWeights('relaxed', 'grasp', 0.4);
  } else if (motionId === 'play_lute') {
    // Left hand grips the lute neck while right hand stays loose/open for strumming.
    leftWeights = weightsForMode('grasp');
    rightWeights = blendHandWeights('relaxed', 'open', 0.4);
  } else if (motionId === 'read_spellbook') {
    // Left palm stays flat open to cradle the tome; right hand traces runes lightly.
    leftWeights = weightsForMode('open');
    rightWeights = blendHandWeights('open', 'relaxed', 0.5);
  } else if (motionId === 'emote_bow') {
    // Graceful soft open-relaxed fingers during the bow sweep.
    leftWeights = blendHandWeights('relaxed', 'open', 0.4);
    rightWeights = blendHandWeights('relaxed', 'open', 0.4);
  } else {
    let defL: HandPoseMode = 'relaxed';
    let defR: HandPoseMode = 'relaxed';
    switch (motionId) {
      case 'bind_tpose':
      case 'arms_overhead':
      case 'warm_at_campfire':
      case 'spell_cast':
      case 'swim_tread':
        defL = 'open';
        defR = 'open';
        break;
      case 'emote_wave':
        defL = 'relaxed';
        defR = 'open';
        break;
      case 'run':
      case 'deep_flexion':
      case 'dodge_evade':
        defL = 'fist';
        defR = 'fist';
        break;
      case 'arms_reach_chest':
      case 'forge_hammer':
      case 'bow_shoot':
      case 'shield_block':
      case 'climb_ladder':
        defL = 'grasp';
        defR = 'grasp';
        break;
      case 'combat_attack':
      case 'equip_weapon_rack':
      case 'crank_well':
      case 'drink_potion':
        // Right hand grips primary tool/weapon/flask; empty left stays naturally relaxed unless buckler-overridden.
        defL = 'relaxed';
        defR = 'grasp';
        break;
      default:
        break;
    }
    leftWeights = weightsForMode(defL);
    rightWeights = weightsForMode(defR);
  }

  return {
    left: ovL ? weightsForMode(ovL) : leftWeights,
    right: ovR ? weightsForMode(ovR) : rightWeights,
  };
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
  handPoseOverride?: HandPoseMode | HandPoseOverridePair,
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

  switch (motionId) {
    case 'bind_tpose': {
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
      // Smooth athletic sprint cadence (~0.72s stride cycle) with C1-softened knee tuck
      // so fast playback never exhibits a sharp shin snap at lift-off.
      const w = phase * 1.38;
      const sinW = Math.sin(w);
      const cosW = Math.cos(w);
      const stride = 0.86 * mob;
      const liftL = Math.max(0, cosW);
      const liftR = Math.max(0, -cosW);
      const tuckL = liftL * liftL * (3 - 2 * liftL);
      const tuckR = liftR * liftR * (3 - 2 * liftR);

      hipDy = Math.abs(sinW) * H * 0.025 - H * 0.022;
      setRot('hips', 0.14, -sinW * 0.14, cosW * 0.06);
      setRot('spine', 0.12, sinW * 0.10, 0);
      setRot('chest', 0.14, sinW * 0.14, 0);
      setRot('head', -0.18, -sinW * 0.08, 0);

      setRot('thigh.L', -sinW * stride - tuckL * 0.30, 0, 0);
      setRot('thigh.R', sinW * stride - tuckR * 0.30, 0, 0);
      setRot('shin.L', 0.22 + tuckL * 1.08, 0, 0);
      setRot('shin.R', 0.22 + tuckR * 1.08, 0, 0);
      setRot('foot.L', sinW * 0.35 - tuckL * 0.28, 0, 0);
      setRot('foot.R', -sinW * 0.35 - tuckR * 0.28, 0, 0);

      setRot('upperArm.L', sinW * 0.72 * mob, 0, 0.12);
      setRot('upperArm.R', -sinW * 0.72 * mob, 0, -0.12);
      setRot('foreArm.L', -1.05 - Math.max(0, -sinW) * 0.35, 0, 0);
      setRot('foreArm.R', -1.05 - Math.max(0, sinW) * 0.35, 0, 0);

      if (isCentaur) {
        setRot('hindThigh.L', cosW * stride * 0.95, 0, 0);
        setRot('hindThigh.R', -cosW * stride * 0.95, 0, 0);
        setRot('hindShin.L', 0.25 + Math.max(0, -sinW) * 0.85, 0, 0);
        setRot('hindShin.R', 0.25 + Math.max(0, sinW) * 0.85, 0, 0);
      }
      break;
    }

    case 'turn': {
      // Deliberate 2.8s stepped pivot turn left -> center -> right -> center.
      const yaw = Math.sin(phase * 0.35) * 0.65;
      const step = Math.abs(Math.cos(phase * 0.35));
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
      const pulse = 0.86 + 0.14 * Math.sin(phase * 0.35);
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
      const wave = 0.88 + 0.12 * Math.sin(phase * 0.35);
      setRot('spine', -0.05 * wave, 0, 0);
      setRot('chest', -0.08 * wave, 0, 0);
      setRot('clavicle.L', 0, 0, 0.24 * wave * mob);
      setRot('clavicle.R', 0, 0, -0.24 * wave * mob);
      // Forward pitch (-rx) raises the vertical rest arm straight up overhead!
      setRot('upperArm.L', -2.62 * wave * mob, 0, 0.18);
      setRot('upperArm.R', -2.62 * wave * mob, 0, -0.18);
      setRot('foreArm.L', -0.24 * wave, 0, 0);
      setRot('foreArm.R', -0.24 * wave, 0, 0);
      break;
    }

    case 'arms_reach_chest': {
      const reach = 0.86 + 0.14 * Math.sin(phase * 0.35);
      setRot('chest', 0.06, 0, 0);
      setRot('clavicle.L', 0, 0.18 * reach, 0);
      setRot('clavicle.R', 0, -0.18 * reach, 0);
      // Forward elevation (-rx) + inward adduction (-rz for L, +rz for R) across the breastplate
      setRot('upperArm.L', -1.35 * reach, 0.35, -0.32 * reach * mob);
      setRot('upperArm.R', -1.35 * reach, -0.35, 0.32 * reach * mob);
      setRot('foreArm.L', -0.58 * reach, -0.25, 0);
      setRot('foreArm.R', -0.58 * reach, 0.25, 0);
      break;
    }

    case 'torso_twist': {
      const twist = Math.sin(phase * 0.38) * mob;
      const sideBend = Math.cos(phase * 0.38) * 0.18 * mob;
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
      const flex = (0.84 + 0.16 * Math.sin(phase * 0.35)) * mob;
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
      break;
    }

    case 'combat_attack': {
      // Smooth 3.2s 2-strike martial phrase: ready guard -> overhead diagonal slash
      // -> reverse horizontal backhand -> calm guard recovery & breath.
      // Every boundary is C1-continuous with exact `u = 0` === `u = 1` loop closure.
      const u = ((timeSec / 3.2) % 1 + 1) % 1;
      const bell = (a: number, b: number) => {
        if (u <= a || u >= b) return 0;
        const t = (u - a) / (b - a);
        const s = Math.sin(t * Math.PI);
        return s * s;
      };
      const slash1 = bell(0.06, 0.42);
      const slash2 = bell(0.42, 0.76);
      const breath = Math.sin(u * Math.PI * 2) * 0.5 + 0.5;
      const drive = slash1 + slash2;

      hipDy = -H * (0.044 + 0.012 * drive + 0.003 * breath);
      hipDz = (slash1 * 0.040 + slash2 * 0.025) * H;
      setRot('hips', 0.10 + 0.05 * drive, -0.18 + slash1 * 0.52 - slash2 * 0.36, 0);
      setRot('spine', 0.12 + 0.06 * drive, -0.15 + slash1 * 0.44 - slash2 * 0.34, 0);
      setRot('chest', 0.12 + 0.08 * drive + 0.02 * breath, -0.18 + slash1 * 0.58 - slash2 * 0.44, 0);
      setRot('head', -0.10, 0.16 - slash1 * 0.42 + slash2 * 0.32, 0);
      setRot('jaw', Math.max(slash1, slash2) * 0.22, 0, 0);

      // Balanced martial lunge stance
      setRot('thigh.L', -0.44 - drive * 0.18, 0.12, 0.08);
      setRot('thigh.R', 0.22 + drive * 0.14, -0.18, -0.08);
      setRot('shin.L', 0.50 + drive * 0.20, 0, 0);
      setRot('shin.R', 0.24 + drive * 0.08, 0, 0);
      setRot('foot.L', -0.12, 0, 0);
      setRot('foot.R', -0.22, 0, 0);

      // Right arm: guard -> high overhead diagonal cleave -> cross-body backhand -> guard
      setRot(
        'upperArm.R',
        -1.08 - slash1 * 0.85 * mob + slash2 * 0.45 * mob,
        -0.18 + slash1 * 0.58 - slash2 * 0.55,
        -0.22 - slash1 * 0.22 - slash2 * 0.35,
      );
      setRot('foreArm.R', -1.02 + slash1 * 0.58 + slash2 * 0.42, 0, 0);
      setRot('hand.R', 0.18 * (slash1 - slash2), 0, 0);

      // Left arm: balanced shield/off-hand guard
      setRot('upperArm.L', -0.76 - 0.12 * slash2, 0.34 + 0.14 * slash1, 0.24 + 0.08 * slash2);
      setRot('foreArm.L', -1.08 + 0.15 * slash1, -0.24, 0);
      break;
    }

    case 'jump_land': {
      // Smooth 2.6s athletic jump cycle with C1-continuous squared-sine envelopes
      // and a calm upright settle beat (`0.82..1.0`) so it never snaps at seams.
      const u = ((timeSec / 2.6) % 1 + 1) % 1;
      const bell = (a: number, b: number) => {
        if (u <= a || u >= b) return 0;
        const s = Math.sin(((u - a) / (b - a)) * Math.PI);
        return s * s;
      };
      const c = bell(0.02, 0.28);
      const air = bell(0.28, 0.62);
      const land = bell(0.62, 0.86);

      hipDy = -H * 0.13 * c + H * 0.16 * air - H * 0.14 * land;
      setRot('hips', 0.22 * c - 0.08 * air + 0.24 * land, 0, 0);
      setRot('spine', 0.14 * c - 0.05 * air + 0.18 * land, 0, 0);
      setRot('thigh.L', -0.90 * c - 0.36 * air - 0.96 * land, 0, 0.05 * (air + land));
      setRot('thigh.R', -0.90 * c - 0.16 * air - 0.96 * land, 0, -0.05 * (air + land));
      setRot('shin.L', 1.32 * c + 0.54 * air + 1.40 * land, 0, 0);
      setRot('shin.R', 1.32 * c + 0.24 * air + 1.40 * land, 0, 0);
      setRot('foot.L', -0.40 * c + 0.32 * air - 0.40 * land, 0, 0);
      setRot('foot.R', -0.40 * c + 0.32 * air - 0.40 * land, 0, 0);
      setRot('upperArm.L', 0.42 * c - 1.55 * air - 0.32 * land, 0, 0.12 + 0.12 * (air + land));
      setRot('upperArm.R', 0.42 * c - 1.55 * air - 0.32 * land, 0, -0.12 - 0.12 * (air + land));
      setRot('foreArm.L', -0.30 * c - 0.45 * air - 0.70 * land, 0, 0);
      setRot('foreArm.R', -0.30 * c - 0.45 * air - 0.70 * land, 0, 0);
      break;
    }

    case 'hand_articulation': {
      // Elevate forearms forward with neutral/supinated yaw so palms, thumbs, and all 5 fingers
      // open cleanly toward the front 3/4 inspection camera instead of twisting downward.
      setRot('upperArm.L', -0.52, 0.26, 0.16);
      setRot('upperArm.R', -0.52, -0.26, -0.16);
      setRot('foreArm.L', -1.06, 0.18, 0);
      setRot('foreArm.R', -1.06, -0.18, 0);
      setRot('hand.L', -0.06, 0.44, -0.10);
      setRot('hand.R', -0.06, -0.44, 0.10);
      break;
    }

    case 'open_chest': {
      // Smooth 4.2s 4-beat chest looting sequence with exact u=0 === u=1 return:
      // 0..0.24 kneel & reach -> 0.24..0.52 lift lid -> 0.52..0.76 inspect hoard -> 0.76..1.0 stand up smoothly.
      const u = ((timeSec / 4.2) % 1 + 1) % 1;
      const smooth = (x: number) => {
        const c = clamp(x, 0, 1);
        return c * c * (3 - 2 * c);
      };
      const crouchAmt = u < 0.76 ? smooth(u / 0.22) : smooth(1 - (u - 0.76) / 0.24);
      hipDy = -H * (isCentaur ? 0.14 : 0.195) * crouchAmt * mob;
      setRot('hips', (isCentaur ? 0.10 : 0.24) * crouchAmt, 0, 0);
      if (!isCentaur) {
        setRot('thigh.L', -1.16 * crouchAmt, 0.08 * crouchAmt, 0.06 * crouchAmt);
        setRot('thigh.R', -1.16 * crouchAmt, -0.08 * crouchAmt, -0.06 * crouchAmt);
        setRot('shin.L', 1.72 * crouchAmt, 0, 0);
        setRot('shin.R', 1.72 * crouchAmt, 0, 0);
        setRot('foot.L', -0.50 * crouchAmt, 0, 0);
        setRot('foot.R', -0.50 * crouchAmt, 0, 0);
      }

      // Continuous piecewise-Hermite upper body so every phase boundary matches identically.
      let spX = 0.04, chX = 0.04, nkX = -0.02, hdX = 0, hdY = 0, jawX = 0;
      let uLX = -0.22, uLY = 0.10, uLZ = 0.06, fLX = -0.35;
      let uRX = -0.22, uRY = -0.10, uRZ = -0.06, fRX = -0.35;
      if (u < 0.24) {
        const k = smooth(u / 0.24);
        spX = lerp(0.04, 0.34, k); chX = lerp(0.04, 0.28, k); nkX = lerp(-0.02, -0.18, k); hdX = lerp(0, 0.08, k);
        uLX = lerp(-0.22, -1.15, k); uLY = lerp(0.10, 0.16, k); uLZ = lerp(0.06, -0.08, k); fLX = lerp(-0.35, -0.42, k);
        uRX = lerp(-0.22, -1.15, k); uRY = lerp(-0.10, -0.16, k); uRZ = lerp(-0.06, 0.08, k); fRX = lerp(-0.35, -0.42, k);
      } else if (u < 0.52) {
        const k = smooth((u - 0.24) / 0.28);
        spX = lerp(0.34, 0.16, k); chX = lerp(0.28, 0.14, k); nkX = lerp(-0.18, -0.10, k); hdX = lerp(0.08, -0.04, k);
        uLX = lerp(-1.15, -1.92, k); uLY = lerp(0.16, 0.12, k); uLZ = lerp(-0.08, 0.10, k); fLX = lerp(-0.42, -0.48, k);
        uRX = lerp(-1.15, -1.92, k); uRY = lerp(-0.16, -0.12, k); uRZ = lerp(0.08, -0.10, k); fRX = lerp(-0.42, -0.48, k);
      } else if (u < 0.76) {
        const k = smooth((u - 0.52) / 0.24);
        const awe = Math.sin(k * Math.PI);
        spX = lerp(0.16, 0.20, k); chX = lerp(0.14, 0.18, k); nkX = -0.10; hdX = lerp(-0.04, 0.12, k); hdY = 0.10 * awe; jawX = 0.14 * awe;
        uLX = lerp(-1.92, -1.05, k); uLY = lerp(0.12, 0.18, k); uLZ = lerp(0.10, 0.08, k); fLX = lerp(-0.48, -0.78, k);
        uRX = lerp(-1.92, -0.88, k); uRY = lerp(-0.12, -0.20, k); uRZ = lerp(-0.10, -0.10, k); fRX = lerp(-0.48, -0.96, k);
      } else {
        const k = smooth((u - 0.76) / 0.24);
        spX = lerp(0.20, 0.04, k); chX = lerp(0.18, 0.04, k); nkX = lerp(-0.10, -0.02, k); hdX = lerp(0.12, 0, k);
        uLX = lerp(-1.05, -0.22, k); uLY = lerp(0.18, 0.10, k); uLZ = lerp(0.08, 0.06, k); fLX = lerp(-0.78, -0.35, k);
        uRX = lerp(-0.88, -0.22, k); uRY = lerp(-0.20, -0.10, k); uRZ = lerp(-0.10, -0.06, k); fRX = lerp(-0.96, -0.35, k);
      }
      setRot('spine', spX, 0, 0);
      setRot('chest', chX, 0, 0);
      setRot('neck', nkX, 0, 0);
      setRot('head', hdX, hdY, 0);
      setRot('jaw', jawX, 0, 0);
      setRot('upperArm.L', uLX, uLY, uLZ);
      setRot('foreArm.L', fLX, 0, 0);
      setRot('upperArm.R', uRX, uRY, uRZ);
      setRot('foreArm.R', fRX, 0, 0);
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
      break;
    }

    case 'equip_weapon_rack': {
      // Smooth 4.0s 4-beat draw -> overhead diagonal flourish -> hold guard -> smooth return to u=0.
      const u = ((timeSec / 4.0) % 1 + 1) % 1;
      const smooth = (x: number) => {
        const c = clamp(x, 0, 1);
        return c * c * (3 - 2 * c);
      };

      let hY = 0, hZ = 0;
      let hipRx = 0, hipRy = 0, spRx = 0, spRy = 0, chRx = 0, chRy = 0, hdRx = 0, hdRy = 0;
      let thL = 0, thR = 0, shL = 0, shR = 0;
      let uRX = -0.30, uRY = -0.10, uRZ = -0.08, fRX = -0.40, hdR = 0;
      let uLX = -0.24, uLY = 0.12, uLZ = 0.10, fLX = -0.45;

      if (u < 0.28) {
        const k = smooth(u / 0.28);
        hY = -H * 0.03 * k; hZ = H * 0.04 * k;
        hipRx = 0.06 * k; hipRy = -0.14 * k; spRx = 0.12 * k; spRy = -0.10 * k; chRx = 0.14 * k; chRy = -0.12 * k; hdRx = -0.06 * k; hdRy = 0.12 * k;
        thL = -0.28 * k; thR = 0.12 * k; shL = 0.36 * k; shR = 0.16 * k;
        uRX = lerp(-0.30, -1.48, k); uRY = lerp(-0.10, -0.12, k); uRZ = -0.08; fRX = lerp(-0.40, -0.34, k);
        uLX = lerp(-0.24, -0.48, k); uLY = lerp(0.12, 0.18, k); uLZ = lerp(0.10, 0.14, k); fLX = lerp(-0.45, -0.62, k);
      } else if (u < 0.58) {
        const k = smooth((u - 0.28) / 0.30);
        const arc = Math.sin(k * Math.PI);
        hY = lerp(-H * 0.03, -H * 0.042, k); hZ = lerp(H * 0.04, -H * 0.015, k);
        hipRx = lerp(0.06, 0.08, k); hipRy = lerp(-0.14, 0.20, k);
        spRx = lerp(0.12, 0.09, k); spRy = lerp(-0.10, 0.20, k);
        chRx = lerp(0.14, 0.10, k); chRy = lerp(-0.12, 0.26, k);
        hdRx = lerp(-0.06, -0.06, k); hdRy = lerp(0.12, -0.20, k);
        thL = lerp(-0.28, -0.38, k); thR = lerp(0.12, 0.18, k); shL = lerp(0.36, 0.46, k); shR = lerp(0.16, 0.22, k);
        uRX = lerp(-1.48, -0.92, k) - 0.95 * arc * mob; uRY = lerp(-0.12, -0.16, k) - 0.22 * arc; uRZ = lerp(-0.08, -0.18, k) - 0.24 * arc * mob;
        fRX = lerp(-0.34, -0.96, k); hdR = 0.22 * arc;
        uLX = lerp(-0.48, -0.76, k); uLY = lerp(0.18, 0.28, k); uLZ = lerp(0.14, 0.22, k); fLX = lerp(-0.62, -1.00, k);
      } else if (u < 0.78) {
        const k = smooth((u - 0.58) / 0.20);
        const breathe = Math.sin(k * Math.PI) * 0.025;
        hY = -H * 0.042; hZ = -H * 0.015;
        hipRx = 0.08; hipRy = 0.20; spRx = 0.09; spRy = 0.20; chRx = 0.10 + breathe; chRy = 0.26; hdRx = -0.06; hdRy = -0.20;
        thL = -0.38; thR = 0.18; shL = 0.46; shR = 0.22;
        uRX = -0.92; uRY = -0.16; uRZ = -0.18; fRX = -0.96;
        uLX = -0.76; uLY = 0.28; uLZ = 0.22; fLX = -1.00;
      } else {
        const k = smooth((u - 0.78) / 0.22);
        hY = lerp(-H * 0.042, 0, k); hZ = lerp(-H * 0.015, 0, k);
        hipRx = lerp(0.08, 0, k); hipRy = lerp(0.20, 0, k);
        spRx = lerp(0.09, 0, k); spRy = lerp(0.20, 0, k);
        chRx = lerp(0.10, 0, k); chRy = lerp(0.26, 0, k);
        hdRx = lerp(-0.06, 0, k); hdRy = lerp(-0.20, 0, k);
        thL = lerp(-0.38, 0, k); thR = lerp(0.18, 0, k); shL = lerp(0.46, 0, k); shR = lerp(0.22, 0, k);
        uRX = lerp(-0.92, -0.30, k); uRY = lerp(-0.16, -0.10, k); uRZ = lerp(-0.18, -0.08, k); fRX = lerp(-0.96, -0.40, k);
        uLX = lerp(-0.76, -0.24, k); uLY = lerp(0.28, 0.12, k); uLZ = lerp(0.22, 0.10, k); fLX = lerp(-1.00, -0.45, k);
      }

      hipDy = hY; hipDz = hZ;
      setRot('hips', hipRx, hipRy, 0);
      setRot('spine', spRx, spRy, 0);
      setRot('chest', chRx, chRy, 0);
      setRot('head', hdRx, hdRy, 0);
      if (!isCentaur) {
        setRot('thigh.L', thL, 0.06, 0.05);
        setRot('thigh.R', thR, -0.08, -0.05);
        setRot('shin.L', shL, 0, 0);
        setRot('shin.R', shR, 0, 0);
      }
      setRot('upperArm.R', uRX, uRY, uRZ);
      setRot('foreArm.R', fRX, 0, 0);
      setRot('hand.R', hdR, 0, 0);
      setRot('upperArm.L', uLX, uLY, uLZ);
      setRot('foreArm.L', fLX, 0, 0);
      break;
    }

    case 'crank_well': {
      // Smooth 2.0s heavy 360-degree iron winch crank rotation while bracing the well post.
      const theta = phase * 0.5;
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
      break;
    }

    case 'warm_at_campfire': {
      // Low crouch beside the hearth with a calm 3.2s breathing sway and palm-warming rub.
      const sway = Math.sin(phase * 0.3125);
      const rub = Math.sin(phase * 0.9375);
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
      break;
    }

    case 'spell_cast': {
      // 4.0s Channeled Spellcast & Release: gather arcane energy -> raise & charge ->
      // dramatic forward dual-palm release thrust -> recoil & settle back to ready stance.
      const u = ((timeSec / 4.0) % 1 + 1) % 1;
      const bell = (a: number, b: number) => {
        if (u <= a || u >= b) return 0;
        const s = Math.sin(((u - a) / (b - a)) * Math.PI);
        return s * s;
      };
      const gather = bell(0.04, 0.42);
      const charge = bell(0.28, 0.62);
      const release = bell(0.56, 0.86);
      const tremor = charge * Math.sin(u * Math.PI * 16) * 0.04;

      hipDy = -H * (0.032 + 0.024 * gather - 0.014 * charge + 0.022 * release);
      hipDz = (-0.02 * charge + 0.045 * release) * H;
      setRot('hips', 0.06 + 0.08 * gather - 0.06 * charge + 0.10 * release, 0, 0);
      setRot('spine', 0.06 + 0.10 * gather - 0.12 * charge + 0.14 * release, 0, tremor);
      setRot('chest', 0.06 + 0.08 * gather - 0.14 * charge + 0.16 * release, 0, -tremor);
      setRot('neck', -0.04 - 0.08 * charge + 0.06 * release, 0, 0);
      setRot('head', -0.06 * charge + 0.04 * release, 0, 0);
      setRot('jaw', 0.18 * charge + 0.24 * release, 0, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.28 - 0.14 * release, 0.08, 0.06);
        setRot('thigh.R', 0.14 + 0.12 * release, -0.08, -0.06);
        setRot('shin.L', 0.34 + 0.18 * release, 0, 0);
        setRot('shin.R', 0.20 + 0.10 * release, 0, 0);
        setRot('foot.L', -0.10, 0, 0);
        setRot('foot.R', -0.14, 0, 0);
      }

      setRot('clavicle.L', 0, 0.16 * release, 0.16 * charge);
      setRot('clavicle.R', 0, -0.16 * release, -0.16 * charge);
      setRot(
        'upperArm.L',
        -0.45 - 0.65 * gather - 1.55 * charge * mob - 1.05 * release * mob,
        0.22 * gather + 0.14 * release,
        0.16 + 0.36 * charge - 0.14 * release + tremor,
      );
      setRot(
        'upperArm.R',
        -0.45 - 0.65 * gather - 1.55 * charge * mob - 1.05 * release * mob,
        -0.22 * gather - 0.14 * release,
        -0.16 - 0.36 * charge + 0.14 * release - tremor,
      );
      setRot('foreArm.L', -0.58 - 0.55 * gather - 0.25 * charge + 0.46 * release, -0.18 * gather, 0);
      setRot('foreArm.R', -0.58 - 0.55 * gather - 0.25 * charge + 0.46 * release, 0.18 * gather, 0);
      setRot('hand.L', -0.35 * release + 0.18 * charge, 0.20 * gather, 0);
      setRot('hand.R', -0.35 * release + 0.18 * charge, -0.20 * gather, 0);
      break;
    }

    case 'bow_shoot': {
      // 4.0s Bow Draw, Aim & Loose: side-angled archer stance -> raise bow & nock ->
      // steady full draw to cheek -> hold aim -> crisp release & follow-through -> relax.
      const u = ((timeSec / 4.0) % 1 + 1) % 1;
      const smooth = (x: number) => {
        const c = clamp(x, 0, 1);
        return c * c * (3 - 2 * c);
      };
      const raise = u < 0.22 ? smooth(u / 0.22) : u < 0.78 ? 1 : smooth(1 - (u - 0.78) / 0.22);
      const draw =
        u < 0.20 ? 0
          : u < 0.46 ? smooth((u - 0.20) / 0.26)
            : u < 0.66 ? 1
              : u < 0.74 ? smooth(1 - (u - 0.66) / 0.08)
                : 0;
      const recoil = u >= 0.66 && u <= 0.84 ? Math.sin(((u - 0.66) / 0.18) * Math.PI) : 0;

      hipDy = -H * (0.030 + 0.014 * raise);
      // Turn body ~55 deg sideways so left bow arm aims straight forward (+Z).
      setRot('hips', 0.05 * raise, -0.62 * raise, 0);
      setRot('spine', 0.04 * raise, -0.24 * raise - 0.08 * draw, 0);
      setRot('chest', 0.04 * raise, -0.20 * raise - 0.12 * draw + 0.08 * recoil, 0);
      setRot('neck', 0, 0.45 * raise, 0);
      setRot('head', -0.02 * raise, 0.56 * raise, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.26 * raise, 0.18 * raise, 0.10 * raise);
        setRot('thigh.R', 0.16 * raise, -0.22 * raise, -0.10 * raise);
        setRot('shin.L', 0.34 * raise, 0, 0);
        setRot('shin.R', 0.24 * raise, 0, 0);
      }

      // Left arm extends straight out holding the bow; right arm draws string to cheek then recoils back.
      setRot('clavicle.L', 0, 0.16 * raise, 0.08 * raise);
      setRot('upperArm.L', -1.48 * raise * mob, 0.12 * raise, 0.85 * raise * mob);
      setRot('foreArm.L', -0.14 * raise, 0, 0);

      setRot('clavicle.R', 0, -0.18 * draw, -0.10 * draw);
      setRot(
        'upperArm.R',
        -1.35 * raise * mob + 0.25 * draw - 0.18 * recoil,
        -0.45 * raise - 0.35 * draw,
        -0.25 * raise - 0.95 * draw * mob - 0.22 * recoil,
      );
      setRot('foreArm.R', -0.45 * raise - 1.38 * draw * mob - 0.25 * recoil, 0, 0);
      break;
    }

    case 'shield_block': {
      // 3.6s Shield Guard, Heavy Block & Counter Riposte: braced shield forward ->
      // absorb heavy impact recoil -> crisp right-arm counter thrust -> reset guard.
      const u = ((timeSec / 3.6) % 1 + 1) % 1;
      const bell = (a: number, b: number) => {
        if (u <= a || u >= b) return 0;
        const s = Math.sin(((u - a) / (b - a)) * Math.PI);
        return s * s;
      };
      const blockHit = bell(0.14, 0.42);
      const riposte = bell(0.48, 0.82);

      hipDy = -H * (0.048 + 0.026 * blockHit + 0.016 * riposte);
      hipDz = (-0.035 * blockHit + 0.045 * riposte) * H;
      setRot('hips', 0.10 + 0.08 * blockHit + 0.06 * riposte, 0.24 - 0.18 * blockHit - 0.46 * riposte, 0);
      setRot('spine', 0.10 + 0.10 * blockHit + 0.08 * riposte, 0.18 - 0.14 * blockHit - 0.36 * riposte, -0.08 * blockHit);
      setRot('chest', 0.10 + 0.12 * blockHit + 0.08 * riposte, 0.22 - 0.16 * blockHit - 0.42 * riposte, -0.10 * blockHit);
      setRot('head', -0.08, -0.22 + 0.14 * blockHit + 0.32 * riposte, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.44 - 0.16 * blockHit - 0.12 * riposte, 0.14, 0.08);
        setRot('thigh.R', 0.22 + 0.10 * blockHit + 0.14 * riposte, -0.16, -0.08);
        setRot('shin.L', 0.54 + 0.20 * blockHit + 0.14 * riposte, 0, 0);
        setRot('shin.R', 0.28 + 0.14 * blockHit, 0, 0);
      }

      // Left arm braces shield across torso, hunkering down on impact then opening slightly for riposte.
      setRot('upperArm.L', -1.08 - 0.24 * blockHit + 0.22 * riposte, 0.48 + 0.14 * blockHit, 0.26 - 0.12 * blockHit + 0.14 * riposte);
      setRot('foreArm.L', -1.32 - 0.18 * blockHit + 0.24 * riposte, -0.30, 0);

      // Right arm holds weapon coiled behind shield then drives straight forward on riposte.
      setRot('upperArm.R', -0.68 + 0.22 * blockHit - 0.88 * riposte * mob, -0.22 + 0.28 * riposte, -0.24 - 0.12 * blockHit + 0.10 * riposte);
      setRot('foreArm.R', -1.18 - 0.12 * blockHit + 0.82 * riposte * mob, 0, 0);
      break;
    }

    case 'dodge_evade': {
      // 3.2s Combat Sidestep & Evade: ready stance -> low tactical dip & lateral weave
      // left -> balanced center pass -> quick weave right -> recover ready stance.
      const u = ((timeSec / 3.2) % 1 + 1) % 1;
      const sway = Math.sin(u * Math.PI * 2);
      const dip = sway * sway;

      hipDx = sway * H * 0.12;
      hipDy = -H * (0.040 + 0.095 * dip * mob);
      setRot('hips', 0.12 + 0.18 * dip, -sway * 0.28, -sway * 0.14);
      setRot('spine', 0.14 + 0.14 * dip, -sway * 0.22, -sway * 0.16);
      setRot('chest', 0.12 + 0.10 * dip, -sway * 0.20, -sway * 0.14);
      setRot('neck', -0.10 * dip, sway * 0.18, sway * 0.10);
      setRot('head', -0.12 * dip, sway * 0.28, sway * 0.12);

      if (!isCentaur) {
        setRot('thigh.L', -0.42 - 0.46 * dip, 0.12, 0.16 + Math.max(0, sway) * 0.22);
        setRot('thigh.R', -0.42 - 0.46 * dip, -0.12, -0.16 - Math.max(0, -sway) * 0.22);
        setRot('shin.L', 0.56 + 0.72 * dip, 0, 0);
        setRot('shin.R', 0.56 + 0.72 * dip, 0, 0);
        setRot('foot.L', -0.16 - 0.22 * dip, 0, 0);
        setRot('foot.R', -0.16 - 0.22 * dip, 0, 0);
      }

      setRot('upperArm.L', -0.72 - 0.28 * dip, 0.26, 0.28 + 0.16 * dip);
      setRot('upperArm.R', -0.72 - 0.28 * dip, -0.26, -0.28 - 0.16 * dip);
      setRot('foreArm.L', -1.16 - 0.22 * dip, -0.20, 0);
      setRot('foreArm.R', -1.16 - 0.22 * dip, 0.20, 0);
      break;
    }

    // ------------------------------------------------------------------------
    // RPG MOTION PACK 2 — EXPLORATION, CAMP & SOCIAL (24..31)
    // All 8 motions use pure harmonics or symmetric smoothstep bells so
    // pose(0) === pose(T) with zero velocity seam pops on loop restart.
    // ------------------------------------------------------------------------

    case 'stealth_sneak': {
      // 1.9s Crouched Stealth Sneak: lowered center of mass, cautious forward hunch,
      // slow high-knee foot placements with toe-first ankle pitch, and watchful head scan.
      const u = ((timeSec / 1.9) % 1 + 1) % 1;
      const g = u * Math.PI * 2;
      const sl = Math.sin(g);
      const sr = Math.sin(g + Math.PI);
      const liftL = Math.max(0, Math.cos(g));
      const liftR = Math.max(0, Math.cos(g + Math.PI));

      hipDx = Math.sin(g) * H * 0.022;
      hipDy = -H * (0.145 + 0.014 * Math.cos(g * 2)) * mob;
      setRot('hips', 0.18, Math.sin(g) * 0.10, Math.sin(g) * 0.04);
      setRot('spine', 0.20, -Math.sin(g) * 0.08, 0);
      setRot('chest', 0.16, -Math.sin(g) * 0.12, 0);
      setRot('neck', -0.14, Math.sin(g) * 0.12, 0);
      setRot('head', -0.18, Math.sin(g) * 0.20, Math.sin(g * 2) * 0.03);

      if (!isCentaur) {
        setRot('thigh.L', -0.68 - 0.34 * sl * mob, 0.06, 0.08);
        setRot('thigh.R', -0.68 - 0.34 * sr * mob, -0.06, -0.08);
        setRot('shin.L', 0.96 + 0.42 * liftL * mob, 0, 0);
        setRot('shin.R', 0.96 + 0.42 * liftR * mob, 0, 0);
        setRot('foot.L', -0.26 + 0.18 * sl, 0, 0);
        setRot('foot.R', -0.26 + 0.18 * sr, 0, 0);
      }

      // Arms poised low & slightly wide for silent balance.
      setRot('upperArm.L', -0.42 + 0.20 * sr, 0.12, 0.32);
      setRot('upperArm.R', -0.42 + 0.20 * sl, -0.12, -0.32);
      setRot('foreArm.L', -0.88 - 0.16 * liftR, -0.15, 0);
      setRot('foreArm.R', -0.88 - 0.16 * liftL, 0.15, 0);
      break;
    }

    case 'swim_tread': {
      // 1.9s Breaststroke / Swim Tread: buoyant forward tilt, chin-up head posture,
      // sweeping symmetrical breaststroke arms, and alternating flutter/frog leg kicks.
      const u = ((timeSec / 1.9) % 1 + 1) % 1;
      const g = u * Math.PI * 2;
      const strokeSin = Math.sin(g);
      const strokeCos = Math.cos(g);

      hipDy = -H * 0.03 + H * 0.038 * strokeCos;
      hipDz = Math.sin(g) * H * 0.035;
      setRot('hips', 0.46 + 0.06 * strokeCos, 0, Math.sin(g) * 0.04);
      setRot('spine', 0.18 + 0.05 * strokeSin, 0, 0);
      setRot('chest', 0.16 - 0.05 * strokeCos, 0, 0);
      setRot('neck', -0.22, 0, 0);
      setRot('head', -0.36 + 0.06 * strokeCos, Math.sin(g) * 0.05, 0);

      if (!isCentaur) {
        const kickL = Math.sin(g * 2);
        const kickR = Math.sin(g * 2 + Math.PI);
        setRot('thigh.L', -0.24 + 0.30 * kickL * mob, 0, 0.10 + 0.08 * Math.max(0, -strokeCos));
        setRot('thigh.R', -0.24 + 0.30 * kickR * mob, 0, -0.10 - 0.08 * Math.max(0, -strokeCos));
        setRot('shin.L', 0.42 + 0.40 * Math.max(0, kickL), 0, 0);
        setRot('shin.R', 0.42 + 0.40 * Math.max(0, kickR), 0, 0);
        setRot('foot.L', 0.35 + 0.15 * kickL, 0, 0);
        setRot('foot.R', 0.35 + 0.15 * kickR, 0, 0);
      }

      // Breaststroke sweep: reach forward -> sweep outward -> tuck back toward chest.
      const pitchArm = -1.25 + 0.48 * strokeCos;
      const abductArm = 0.62 + 0.56 * Math.max(0, -strokeSin);
      const elbowBend = -0.35 - 0.95 * Math.max(0, strokeSin);
      setRot('upperArm.L', pitchArm, 0.18 * strokeCos, abductArm);
      setRot('upperArm.R', pitchArm, -0.18 * strokeCos, -abductArm);
      setRot('foreArm.L', elbowBend, 0, 0);
      setRot('foreArm.R', elbowBend, 0, 0);
      break;
    }

    case 'climb_ladder': {
      // 1.9s Hand-over-Hand Ladder Climb: upright posture looking slightly up at next rung,
      // contralateral high arm reaches paired with opposite knee drives.
      const u = ((timeSec / 1.9) % 1 + 1) % 1;
      const g = u * Math.PI * 2;
      const armLWave = Math.sin(g);
      const armRWave = Math.sin(g + Math.PI);
      const legLWave = armRWave; // Opposite leg climbs with each hand
      const legRWave = armLWave;

      hipDx = Math.sin(g) * H * 0.024;
      hipDy = -H * 0.035 + Math.cos(g * 2) * H * 0.018;
      setRot('hips', 0.10, -Math.sin(g) * 0.09, Math.sin(g) * 0.04);
      setRot('spine', 0.08, Math.sin(g) * 0.06, 0);
      setRot('chest', 0.06, Math.sin(g) * 0.12, -Math.sin(g) * 0.04);
      setRot('neck', -0.08, 0, 0);
      setRot('head', -0.18, Math.sin(g) * 0.06, 0);

      if (!isCentaur) {
        const kneeL = 0.5 + 0.5 * legLWave;
        const kneeR = 0.5 + 0.5 * legRWave;
        setRot('thigh.L', -0.18 - 0.78 * kneeL * mob, 0, 0.08);
        setRot('thigh.R', -0.18 - 0.78 * kneeR * mob, 0, -0.08);
        setRot('shin.L', 0.24 + 0.86 * kneeL * mob, 0, 0);
        setRot('shin.R', 0.24 + 0.86 * kneeR * mob, 0, 0);
        setRot('foot.L', -0.12 - 0.14 * kneeL, 0, 0);
        setRot('foot.R', -0.12 - 0.14 * kneeR, 0, 0);
      }

      const reachL = 0.5 + 0.5 * armLWave;
      const reachR = 0.5 + 0.5 * armRWave;
      setRot('clavicle.L', 0, 0, 0.08 * reachL);
      setRot('clavicle.R', 0, 0, -0.08 * reachR);
      setRot('upperArm.L', -0.68 - 1.15 * reachL * mob, 0.12, 0.14);
      setRot('upperArm.R', -0.68 - 1.15 * reachR * mob, -0.12, -0.14);
      setRot('foreArm.L', -1.20 + 0.55 * reachL, 0, 0);
      setRot('foreArm.R', -1.20 + 0.55 * reachR, 0, 0);
      break;
    }

    case 'drink_potion': {
      // 2.8s Uncork & Drink Potion: smoothstep bell envelope brings right-hand flask
      // cleanly from hip up to lips, tilts head back for a sip, and returns seamlessly.
      const u = ((timeSec / 2.8) % 1 + 1) % 1;
      const ss = (a: number, b: number) => {
        const t = clamp((u - a) / Math.max(1e-5, b - a), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const lift = ss(0.06, 0.30) * (1 - ss(0.70, 0.94));
      const sip = ss(0.32, 0.46) * (1 - ss(0.56, 0.70));
      const breath = Math.sin(u * Math.PI * 2);

      hipDy = -H * 0.008 * (1 + 0.4 * lift);
      setRot('hips', 0.02 * breath, -0.08 * lift, 0);
      setRot('spine', -0.04 * sip + 0.02 * breath, -0.06 * lift, 0);
      setRot('chest', -0.08 * sip + 0.02 * breath, -0.08 * lift, 0);
      setRot('neck', -0.12 * sip, 0.05 * lift, 0);
      setRot('head', -0.26 * sip + 0.02 * breath, 0.06 * lift, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.06, 0.04, 0.05);
        setRot('thigh.R', 0.04, -0.04, -0.05);
        setRot('shin.L', 0.10, 0, 0);
        setRot('shin.R', 0.08, 0, 0);
      }

      // Left arm rests calmly near belt/pouch.
      setRot('upperArm.L', -0.10 + 0.08 * lift, 0.10, 0.12);
      setRot('foreArm.L', -0.35 - 0.12 * lift, 0, 0);

      // Right arm lifts flask to chin height and tips slightly to pour.
      setRot('upperArm.R', -0.22 - 0.78 * lift * mob, -0.28 * lift, -0.14 - 0.12 * lift);
      setRot('foreArm.R', -0.38 - 1.32 * lift * mob - 0.18 * sip, 0.18 * lift, 0);
      setRot('hand.R', -0.22 * sip, 0, 0);
      break;
    }

    case 'play_lute': {
      // 2.2s Bard Lute Strumming: relaxed hip sway, rhythmic knee bounce & head nod,
      // left arm cradling the neck forward-left while right hand strums over the chest.
      const u = ((timeSec / 2.2) % 1 + 1) % 1;
      const g = u * Math.PI * 2;
      const sway = Math.sin(g);
      const bounce = Math.sin(g * 2);
      const strum = Math.sin(g * 4) + 0.35 * Math.sin(g * 8);

      hipDx = sway * H * 0.018;
      hipDy = -H * 0.014 + bounce * H * 0.008;
      setRot('hips', 0.04, 0.12 + sway * 0.06, sway * 0.04);
      setRot('spine', 0.04, 0.06, -sway * 0.04);
      setRot('chest', 0.04, 0.08 + sway * 0.05, -sway * 0.03);
      setRot('head', 0.10 + 0.06 * bounce, -0.16 + sway * 0.08, sway * 0.06);

      if (!isCentaur) {
        setRot('thigh.L', -0.10 + 0.04 * bounce, 0.08, 0.06);
        setRot('thigh.R', -0.06 + 0.04 * bounce, -0.08, -0.06);
        setRot('shin.L', 0.16 + 0.06 * bounce, 0, 0);
        setRot('shin.R', 0.12 + 0.06 * bounce, 0, 0);
      }

      // Left arm cradles lute neck at 45° across torso; right hand strums over rosette.
      setRot('upperArm.L', -0.58, 0.34, 0.24);
      setRot('foreArm.L', -1.24, -0.22, 0);
      setRot('upperArm.R', -0.44, -0.42, -0.16);
      setRot('foreArm.R', -1.16 + 0.22 * strum * mob, 0.28, 0);
      setRot('hand.R', 0.14 * strum, 0, 0);
      break;
    }

    case 'read_spellbook': {
      // 3.2s Study Open Spellbook: steady scholarly stance, gaze angled down at book
      // held in left palm, right hand tracing runes with a periodic page turn gesture.
      const u = ((timeSec / 3.2) % 1 + 1) % 1;
      const g = u * Math.PI * 2;
      const ss = (a: number, b: number) => {
        const t = clamp((u - a) / Math.max(1e-5, b - a), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const pageTurn = ss(0.54, 0.70) * (1 - ss(0.70, 0.88));
      const scan = Math.sin(g);

      hipDy = -H * 0.008 + Math.sin(g) * H * 0.003;
      setRot('hips', 0.02, 0.06, 0);
      setRot('spine', 0.06, 0.04, 0);
      setRot('chest', 0.06, 0.04, 0);
      setRot('neck', 0.12, -0.05, 0);
      setRot('head', 0.24 + 0.03 * Math.cos(g), 0.10 * scan, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.05, 0.04, 0.04);
        setRot('thigh.R', 0.04, -0.04, -0.04);
        setRot('shin.L', 0.09, 0, 0);
        setRot('shin.R', 0.06, 0, 0);
      }

      // Left arm cradles open tome steadily in front of chest.
      setRot('upperArm.L', -0.52, 0.36, 0.14);
      setRot('foreArm.L', -1.28, -0.25, 0);
      // Right hand hovers over pages, tracing lines then lifting cleanly to turn a page.
      setRot('upperArm.R', -0.46 - 0.16 * pageTurn, -0.38 + 0.12 * scan, -0.14 - 0.08 * pageTurn);
      setRot('foreArm.R', -1.22 + 0.16 * pageTurn, 0.24 + 0.14 * scan, 0);
      setRot('hand.R', 0.12 * Math.sin(g * 2) - 0.24 * pageTurn, 0, 0);
      break;
    }

    case 'emote_wave': {
      // 2.4s Friendly Wave Emote: smoothstep arm raise beside head with open palm,
      // cheerful 3-beat forearm wave, and symmetric return to relaxed stance.
      const u = ((timeSec / 2.4) % 1 + 1) % 1;
      const ss = (a: number, b: number) => {
        const t = clamp((u - a) / Math.max(1e-5, b - a), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const raise = ss(0.05, 0.25) * (1 - ss(0.75, 0.95));
      const waveOsc = Math.sin(u * Math.PI * 6) * raise;
      const breath = Math.sin(u * Math.PI * 2);

      hipDy = -H * 0.008 + breath * H * 0.004;
      setRot('hips', 0.02, -0.06 * raise, 0.04 * raise);
      setRot('spine', -0.02 * raise, -0.04 * raise, -0.06 * raise);
      setRot('chest', -0.04 * raise, -0.06 * raise, -0.06 * raise);
      setRot('head', -0.04 * raise, 0.08 * raise, 0.10 * raise);

      if (!isCentaur) {
        setRot('thigh.L', -0.05, 0.04, 0.05);
        setRot('thigh.R', 0.04, -0.04, -0.05);
        setRot('shin.L', 0.08, 0, 0);
        setRot('shin.R', 0.06, 0, 0);
      }

      setRot('upperArm.L', -0.08 + 0.04 * breath, 0.08, 0.12);
      setRot('foreArm.L', -0.26, 0, 0);

      // Right arm lifts high beside shoulder & waves side-to-side.
      setRot('clavicle.R', 0, 0, -0.14 * raise);
      setRot('upperArm.R', -0.45 * raise, -0.20 * raise, -0.12 - 2.02 * raise * mob);
      setRot('foreArm.R', -0.26 - 0.88 * raise + 0.36 * waveOsc, 0, 0);
      setRot('hand.R', 0, 0, 0.22 * waveOsc);
      break;
    }

    case 'emote_bow': {
      // 2.8s Courtly Formal Bow: deep respectful waist bow, right arm sweeping gracefully
      // across the abdomen, left arm trailing back with poise, and seamless upright recovery.
      const u = ((timeSec / 2.8) % 1 + 1) % 1;
      const ss = (a: number, b: number) => {
        const t = clamp((u - a) / Math.max(1e-5, b - a), 0, 1);
        return t * t * (3 - 2 * t);
      };
      const bow = ss(0.08, 0.34) * (1 - ss(0.66, 0.92));

      hipDy = -H * 0.028 * bow;
      hipDz = -H * 0.03 * bow;
      setRot('hips', 0.18 * bow, 0, 0);
      setRot('spine', 0.42 * bow * mob, 0, 0);
      setRot('chest', 0.44 * bow * mob, 0, 0);
      setRot('neck', 0.14 * bow, 0, 0);
      setRot('head', 0.22 * bow, 0, 0);

      if (!isCentaur) {
        setRot('thigh.L', -0.20 * bow, 0.06, 0.05);
        setRot('thigh.R', -0.10 * bow, -0.06, -0.05);
        setRot('shin.L', 0.24 * bow, 0, 0);
        setRot('shin.R', 0.14 * bow, 0, 0);
      }

      // Left arm sweeps softly outward-back; right arm draws gracefully across the waist.
      setRot('upperArm.L', 0.32 * bow, 0.16 * bow, 0.10 + 0.32 * bow);
      setRot('foreArm.L', -0.22 - 0.28 * bow, 0, 0);
      setRot('upperArm.R', -0.48 * bow, -0.45 * bow, -0.12 - 0.18 * bow);
      setRot('foreArm.R', -0.24 - 1.10 * bow, 0.35 * bow, 0);
      break;
    }
  }

  // Apply blended 5-digit Hand Articulation (`Thumb`, `Index`, `Middle`, `Ring`, `Pinky`) per side.
  const handWeights = computeMotionHandWeights(motionId, timeSec, handPoseOverride);
  applyProceduralFingersToPose(contract, rotations, handWeights);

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
  private handPoseOverrideL?: HandPoseMode;
  private handPoseOverrideR?: HandPoseMode;
  private activeHandWeights: HandPosePair = {
    left: weightsForMode('relaxed'),
    right: weightsForMode('relaxed'),
  };
  private hasSampledHands = false;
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
    const overrides: HandPoseOverridePair = {
      left: this.handPoseOverrideL,
      right: this.handPoseOverrideR,
    };
    if (motionId === 'motionbricks' && this.externalClip) {
      const ext = this.externalClip.sample(timeSec);
      if (ext) {
        // SOMA tracks 30 body joints and leaves Engine #6 finger bones unpopulated;
        // overlay our blended per-hand finger curls cleanly onto a shallow clone so
        // procedural characters keep weapon grips and natural hands during MotionBricks.
        const rotations = { ...ext.rotations };
        applyProceduralFingersToPose(this.contract, rotations, this.activeHandWeights);
        return {
          rotations,
          quaternions: ext.quaternions,
          hipPositionOffset: ext.hipPositionOffset,
        };
      }
      return sampleCharacterMotionPose(
        this.contract,
        'bind_tpose',
        timeSec,
        this.mobilityMultiplier,
        overrides,
      );
    }
    const pose = sampleCharacterMotionPose(
      this.contract,
      motionId,
      timeSec,
      this.mobilityMultiplier,
      overrides,
    );
    // Re-apply the controller's exponentially damped `activeHandWeights` so runtime
    // procedural hand transitions blend smoothly just like MotionBricks & M5 hands
    // (while explicit `setTime` / `setHandPose` calls with dtSec >= 0.20 snap directly).
    applyProceduralFingersToPose(this.contract, pose.rotations, this.activeHandWeights);
    return pose;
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

  setHandPoseOverride(mode?: HandPoseMode, rightMode?: HandPoseMode): void {
    // Discard unknown pose strings so runtime calls cannot poison motion sampling.
    // Single-argument calls apply uniformly to both hands; two arguments control L and R independently.
    const parsedL = parseHandPoseMode(mode);
    const parsedR = arguments.length <= 1 ? parsedL : parseHandPoseMode(rightMode);
    this.handPoseOverrideL = parsedL;
    this.handPoseOverrideR = parsedR;
  }

  /**
   * Exposes the controller's live smoothed per-hand pose weights so docked external
   * skeletons (such as Wildkin M5) mirror `hand_articulation`, smooth transitions,
   * and independent weapon grips identically to Engine #6 procedural rigs.
   */
  getActiveHandWeights(): HandPosePair {
    return {
      left: cloneWeights(this.activeHandWeights.left),
      right: cloneWeights(this.activeHandWeights.right),
    };
  }

  /**
   * Evaluates and applies the pose at `timeSec` (with `dtSec` advancing any
   * active cross-fade transition) using shortest-arc quaternion SLERP so
   * turns and cross-fades never suffer Euler gimbal spin, then updates world matrices.
   */
  /**
   * Applies the pose at `timeSec` with NO cross-fade: the target pose is
   * written exactly, whatever motion blend and hand-weight smoothing the
   * controller was carrying.
   *
   * WHY (2026-12-04, GG-686). `setTime` is a SCRUB — a jump to a time — not a
   * transition, and the rendered cloth checks anchor their whole window on it
   * (`setTimeSec(0)` in `wildkinClothClearance.mjs`). `applyAtTime` advances
   * `transitionElapsed` by its `dtSec`, so the pose it wrote depended on how
   * far a previous `setMotion` cross-fade had got, which the page's load
   * history chose. The cloth is then cut from its rest drape on that pose's
   * chest matrix (`ClothSystem.upload` → `initMatrix`), so a load-order change
   * moved the rebuilt sheet's first frame. Forcing the blend to complete here
   * makes the anchored frame a function of `timeSec` alone.
   *
   * It does NOT change how motion plays back: `tick`/`setTime` still advance
   * normally and `setMotion` still cross-fades from the pose on screen.
   */
  snapToTime(timeSec: number): MotionEvaluationResult {
    this.previousMotion = this.currentMotion;
    this.transitionElapsed = this.transitionDuration;
    // dtSec 0 also snaps the procedural hand weights (`applyAtTime` branch).
    return this.applyAtTime(timeSec, 0);
  }

  applyAtTime(timeSec: number, dtSec = 0.016): MotionEvaluationResult {
    this.transitionElapsed += Math.max(0, dtSec);
    const blend = Math.min(1, this.transitionElapsed / this.transitionDuration);
    // Ease cross-fade progress with smoothstep so transitions start and settle smoothly.
    const smoothBlend = blend * blend * (3 - 2 * blend);

    const targetHands = computeMotionHandWeights(this.currentMotion, timeSec, {
      left: this.handPoseOverrideL,
      right: this.handPoseOverrideR,
    });
    if (
      !this.hasSampledHands ||
      dtSec <= 0 ||
      dtSec >= 0.20 ||
      this.currentMotion === 'bind_tpose'
    ) {
      this.activeHandWeights = {
        left: cloneWeights(targetHands.left),
        right: cloneWeights(targetHands.right),
      };
      this.hasSampledHands = true;
    } else {
      const alpha = 1 - Math.exp(-14 * dtSec);
      this.activeHandWeights = {
        left: mixWeights(this.activeHandWeights.left, targetHands.left, alpha),
        right: mixWeights(this.activeHandWeights.right, targetHands.right, alpha),
      };
    }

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
