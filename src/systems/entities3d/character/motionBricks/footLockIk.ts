// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Cleans up retargeted MotionBricks character animations after conversion so
//   characters never sink through the floor, float slightly above the ground
//   while standing/walking, or skate their planted feet across the floor.
//
// WHY IT EXISTS:
//   MotionBricks generates poses on NVIDIA's 30-joint SOMA human skeleton
//   (fixed proportions, 1.8m scale), whereas Aralia's Engine #6 builds
//   characters of every stature and race (from 3ft halflings to 8ft goliaths).
//   Even after retargeting joint angles and scaling hip travel, small height
//   differences or model rounding can cause feet to hover a couple centimeters
//   above the ground, dip below y = 0, or drift horizontally while planted.
//   This file solves those three problems with:
//     1. Ground-plane contact clamping & stance seating
//     2. Analytic 2-bone leg IK that pins planted feet to their touchdown spot
//     3. Gentle endpoint-preserving smoothing to reduce high-frequency jitter
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `somaRetarget.ts` (`somaFramesToEngine6PoseSamples`) after raw
//              SOMA-to-Engine6 rotation retargeting.
//   Depends on: `AnatomicalContract` (joint positions and hierarchy) and Three.js
//              quaternion math. Pure TypeScript; unit-testable without WebGL.
//
// READING GUIDE (WHERE TO FIND THINGS):
//   - Types & Configuration: frame structures and cleanup knobs (`PostRetargetCleanupOptions`).
//   - Hip-to-Toe Forward Kinematics: evaluates world positions of legs and soles per frame.
//   - Ground Contact Clamping: drops floating frames or lifts sunken soles to `y = 0`.
//   - Analytic 2-Bone Leg IK: pins planted feet to their touchdown spots so strides do not skate.
//   - Quaternion Smoothing: gentle 3-tap temporal filter keeping start/end poses anchored.
//   - Object-Aware Contact IK: steers hands/hips cleanly onto nearby furniture, chests, anvils, wells.
//   - Public Pipeline Entry: combines smoothing, contact IK, grounding, and foot-lock in order.
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from '../anatomicalContract';
import type { MotionBricksPropPlacement } from './motionBricksClient';

// ============================================================================
// TYPES & CONFIGURATION
// ============================================================================

/** One frame of Engine #6 joint poses represented cleanly with unit quaternions. */
export interface QuaternionPoseFrame {
  quats: Map<string, THREE.Quaternion>;
  hipPositionOffset: [number, number, number];
}

/** Tuning options for post-retarget grounding, foot locking, object IK, and smoothing. */
export interface PostRetargetCleanupOptions {
  /** Predicted [leftHeel, leftToe, rightHeel, rightToe] contacts (0..1) per frame. */
  footContacts?: readonly [number, number, number, number][];
  /** Lift floor-penetrating frames and gently seat planted feet onto y = 0. */
  enableGroundClamp?: boolean;
  /** Lock planted feet horizontally in world XZ using analytic 2-bone leg IK. */
  enableFootLock?: boolean;
  /** Light temporal filter (0..1) applied to interior frames to tame jitter. */
  smoothingStrength?: number;
  /** Active interactable object placement in SOMA meters for contact/clearance solving. */
  prop?: MotionBricksPropPlacement | null;
  /** Additional scene obstacles in SOMA meters for ground perimeter repulsion. */
  obstacles?: ReadonlyArray<MotionBricksPropPlacement>;
  /** Extra head-crown height in meters (e.g. helmet crest) for overhead beam clearance. */
  headClearanceExtraM?: number;
  /** SOMA-to-Engine6 position scale (`computeSomaPositionScale(contract)`). */
  somaPositionScale?: number;
}

interface LegChainNames {
  thigh: string;
  shin: string;
  foot: string;
  toe: string;
  heelIdx: number;
  toeIdx: number;
}

const LEFT_LEG: LegChainNames = {
  thigh: 'thigh.L',
  shin: 'shin.L',
  foot: 'foot.L',
  toe: 'toe.L',
  heelIdx: 0,
  toeIdx: 1,
};

const RIGHT_LEG: LegChainNames = {
  thigh: 'thigh.R',
  shin: 'shin.R',
  foot: 'foot.R',
  toe: 'toe.R',
  heelIdx: 2,
  toeIdx: 3,
};

// Reusable scratch math objects (single-threaded per frame batch).
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vU = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vFwd = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qDelta1 = new THREE.Quaternion();
const _qDelta2 = new THREE.Quaternion();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

// ============================================================================
// FORWARD KINEMATICS FOR HIP-TO-TOE CHAINS
// ============================================================================
// Computes world-space positions and orientations for the hips and both legs
// directly from the character's anatomical contract and a pose frame. Keeping
// this lightweight avoids allocating full Three.js Bone trees during retargeting.
// ============================================================================

interface LegWorldState {
  pHips: THREE.Vector3;
  qHips: THREE.Quaternion;
  pThigh: THREE.Vector3;
  qThigh: THREE.Quaternion;
  pKnee: THREE.Vector3;
  qShin: THREE.Quaternion;
  pAnkle: THREE.Vector3;
  qFoot: THREE.Quaternion;
  pToe: THREE.Vector3;
  restFootY: number;
  restToeY: number;
  thighOffset: THREE.Vector3;
  shinOffset: THREE.Vector3;
  footOffset: THREE.Vector3;
  toeOffset: THREE.Vector3;
}

function getLocalQuat(frame: QuaternionPoseFrame, name: string): THREE.Quaternion {
  return frame.quats.get(name) ?? new THREE.Quaternion();
}

function evaluateLegWorld(
  contract: AnatomicalContract,
  frame: QuaternionPoseFrame,
  leg: LegChainNames,
): LegWorldState | null {
  const hipsSpec = contract.jointMap['hips'];
  const thighSpec = contract.jointMap[leg.thigh];
  const shinSpec = contract.jointMap[leg.shin];
  const footSpec = contract.jointMap[leg.foot];
  const toeSpec = contract.jointMap[leg.toe];
  if (!hipsSpec || !thighSpec || !shinSpec || !footSpec || !toeSpec) {
    return null;
  }

  const pHips = new THREE.Vector3(
    hipsSpec.worldPos[0] + frame.hipPositionOffset[0],
    hipsSpec.worldPos[1] + frame.hipPositionOffset[1],
    hipsSpec.worldPos[2] + frame.hipPositionOffset[2],
  );
  const qHips = getLocalQuat(frame, 'hips').clone();

  const thighOffset = new THREE.Vector3(...thighSpec.localOffset);
  const shinOffset = new THREE.Vector3(...shinSpec.localOffset);
  const footOffset = new THREE.Vector3(...footSpec.localOffset);
  const toeOffset = new THREE.Vector3(...toeSpec.localOffset);

  const pThigh = pHips.clone().add(thighOffset.clone().applyQuaternion(qHips));
  const qThigh = qHips.clone().multiply(getLocalQuat(frame, leg.thigh));

  const pKnee = pThigh.clone().add(shinOffset.clone().applyQuaternion(qThigh));
  const qShin = qThigh.clone().multiply(getLocalQuat(frame, leg.shin));

  const pAnkle = pKnee.clone().add(footOffset.clone().applyQuaternion(qShin));
  const qFoot = qShin.clone().multiply(getLocalQuat(frame, leg.foot));

  const pToe = pAnkle.clone().add(toeOffset.clone().applyQuaternion(qFoot));

  return {
    pHips,
    qHips,
    pThigh,
    qThigh,
    pKnee,
    qShin,
    pAnkle,
    qFoot,
    pToe,
    restFootY: footSpec.worldPos[1],
    restToeY: toeSpec.worldPos[1],
    thighOffset,
    shinOffset,
    footOffset,
    toeOffset,
  };
}

// ============================================================================
// GROUND CONTACT CLAMPING & STANCE SEATING
// ============================================================================
// Measures how close the soles of both feet come to the floor on every frame.
// Never lets either heel or toe sink below y = 0, and gently pulls the hips
// down by a few centimeters when MotionBricks says a foot is firmly planted
// yet proportion differences left it slightly hovering.
// ============================================================================

function computeSoleClearance(state: LegWorldState): {
  heelClearance: number;
  toeClearance: number;
  minClearance: number;
} {
  // In bind pose, `foot` sits at `restFootY` above the floor and `toe` sits at
  // `restToeY` above the floor, so subtracting those offsets yields sole-to-floor height.
  const heelClearance = state.pAnkle.y - state.restFootY;
  const toeClearance = state.pToe.y - state.restToeY;
  return {
    heelClearance,
    toeClearance,
    minClearance: Math.min(heelClearance, toeClearance),
  };
}

function applyGroundPlaneEnforcement(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  footContacts?: readonly [number, number, number, number][],
): void {
  const n = frames.length;
  if (n === 0) return;

  const legHeight = contract.jointMap['thigh.L']?.worldPos[1] ?? contract.measurements.inseamM;
  const maxSeatPull = Math.max(0.03, legHeight * 0.11);

  // Measure the desired vertical adjustment on each frame before smoothing so the
  // character's hips never bob abruptly from single-frame contact transitions.
  const rawAdjust = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lState = evaluateLegWorld(contract, frames[i], LEFT_LEG);
    const rState = evaluateLegWorld(contract, frames[i], RIGHT_LEG);
    if (!lState || !rState) continue;

    const lClear = computeSoleClearance(lState).minClearance;
    const rClear = computeSoleClearance(rState).minClearance;
    const minClear = Math.min(lClear, rClear);

    // Compute how strongly MotionBricks believes at least one foot is planted.
    const fc = footContacts?.[i];
    const maxContact = fc ? Math.max(fc[0], fc[1], fc[2], fc[3]) : 0.7;

    if (minClear < 0) {
      // Floor penetration: always lift immediately so soles never sink below y = 0.
      rawAdjust[i] = -minClear;
    } else if (maxContact > 0.5 && minClear > 0.002 && minClear < maxSeatPull) {
      // Foot is supposed to be planted, so ease any small proportion hover down to zero.
      rawAdjust[i] = -minClear * smoothstep(0.5, 0.82, maxContact);
    }
  }

  // Smooth the vertical grounding shift over interior frames so downward seating
  // blends gently into and out of stance phases. Keep frame 0 and frame N-1 crisp
  // against floor penetration.
  const smoothed = new Float64Array(rawAdjust);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < n - 1; i++) {
      smoothed[i] = 0.25 * rawAdjust[i - 1] + 0.5 * rawAdjust[i] + 0.25 * rawAdjust[i + 1];
    }
    rawAdjust.set(smoothed);
  }

  for (let i = 0; i < n; i++) {
    // Keep endpoint downward seating mild so chunk splices remain seamless, while
    // strictly forbidding any floor penetration on every frame including endpoints.
    const endpointFactor = i === 0 || i === n - 1 ? 0.5 : 1.0;
    let deltaY = smoothed[i] < 0 ? smoothed[i] * endpointFactor : smoothed[i];
    frames[i].hipPositionOffset[1] += deltaY;

    // Final hard safety check: guarantee zero sole penetration after smoothing.
    const lState = evaluateLegWorld(contract, frames[i], LEFT_LEG);
    const rState = evaluateLegWorld(contract, frames[i], RIGHT_LEG);
    if (lState && rState) {
      const postMin = Math.min(
        computeSoleClearance(lState).minClearance,
        computeSoleClearance(rState).minClearance,
      );
      if (postMin < -0.001) {
        frames[i].hipPositionOffset[1] += -postMin;
      }
    }
  }
}

// ============================================================================
// ANALYTIC 2-BONE LEG IK FOR FOOT-LOCKING
// ============================================================================
// Detects when each foot is planted (using MotionBricks' predicted foot-contact
// signals when available, or kinematic sole height + speed otherwise), anchors
// that foot's contact point on the floor, and bends the thigh/knee cleanly via
// law-of-cosines 2-bone IK so the foot stays planted instead of skating.
// ============================================================================

function computeKinematicContact(
  prevState: LegWorldState | null,
  currState: LegWorldState,
  legHeight: number,
): { heel: number; toe: number } {
  const clear = computeSoleClearance(currState);
  const heightThresh = Math.max(0.025, legHeight * 0.045);
  const heelLow = 1 - smoothstep(0.004, heightThresh, Math.max(0, clear.heelClearance));
  const toeLow = 1 - smoothstep(0.004, heightThresh, Math.max(0, clear.toeClearance));
  if (!prevState) {
    return { heel: heelLow * 0.8, toe: toeLow * 0.8 };
  }
  const heelSpeed = Math.hypot(
    currState.pAnkle.x - prevState.pAnkle.x,
    currState.pAnkle.z - prevState.pAnkle.z,
  );
  const toeSpeed = Math.hypot(
    currState.pToe.x - prevState.pToe.x,
    currState.pToe.z - prevState.pToe.z,
  );
  // 30 Hz frames: 0.025m/frame ~ 0.75 m/s slip threshold.
  const speedLimit = Math.max(0.02, legHeight * 0.032);
  const heelStill = 1 - smoothstep(speedLimit * 0.25, speedLimit, heelSpeed);
  const toeStill = 1 - smoothstep(speedLimit * 0.25, speedLimit, toeSpeed);
  return {
    heel: heelLow * heelStill,
    toe: toeLow * toeStill,
  };
}

function solveTwoBoneLegIk(
  contract: AnatomicalContract,
  frame: QuaternionPoseFrame,
  leg: LegChainNames,
  state: LegWorldState,
  targetAnkleWorld: THREE.Vector3,
  targetFootWorldQuat: THREE.Quaternion,
  ikWeight: number,
): void {
  if (ikWeight <= 1e-4) return;

  const v1 = _vA.subVectors(state.pKnee, state.pThigh);
  const v2 = _vB.subVectors(state.pAnkle, state.pKnee);
  const len1 = v1.length();
  const len2 = v2.length();
  if (len1 < 1e-4 || len2 < 1e-4) return;

  // Direction from hip socket to desired ankle target, clamped inside safe reach
  // so knees never hyperextend straight or snap violently.
  const toTarget = _vC.subVectors(targetAnkleWorld, state.pThigh);
  const rawDist = toTarget.length();
  if (rawDist < 1e-4) return;
  const minDist = Math.abs(len1 - len2) + 0.02;
  const maxDist = (len1 + len2) * 0.996;
  const dist = clamp(rawDist, minDist, maxDist);
  _vU.copy(toTarget).divideScalar(rawDist);

  // Build an anatomical forward knee pole vector from the pelvis facing so
  // human knees always bend forward (+Z in character frame), never backward.
  _vFwd.set(0, 0, 1).applyQuaternion(state.qHips);
  _vFwd.addScaledVector(_vU, -_vFwd.dot(_vU));
  if (_vFwd.lengthSq() < 1e-6) {
    _vFwd.set(0, 0, 1);
    _vFwd.addScaledVector(_vU, -_vFwd.dot(_vU));
  }
  _vFwd.normalize();

  // Preserve natural lateral knee turnout from the FK pose when the leg is
  // already bent forward, while pulling any backward-bent knee cleanly forward.
  const fkKneeBend = _vD.copy(v1).addScaledVector(_vU, -v1.dot(_vU));
  const fkBendLen = fkKneeBend.length();
  if (fkBendLen > 0.025 && fkKneeBend.dot(_vFwd) > 0) {
    fkKneeBend.divideScalar(fkBendLen);
    _vPole.copy(fkKneeBend).multiplyScalar(0.75).addScaledVector(_vFwd, 0.25).normalize();
  } else {
    _vPole.copy(_vFwd);
  }

  // Law of cosines finds the exact knee triangle angle and world knee position.
  const cosAlpha = clamp((len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const pKneeNew = new THREE.Vector3()
    .copy(state.pThigh)
    .addScaledVector(_vU, len1 * cosAlpha)
    .addScaledVector(_vPole, len1 * sinAlpha);
  const pAnkleNew = new THREE.Vector3().copy(state.pThigh).addScaledVector(_vU, dist);

  // Compute the thigh's new world orientation using a minimal-twist shortest-arc
  // delta, then carry the knee and shin vector along to find where the shin points
  // before the knee joint adjusts.
  const v1New = _vB.subVectors(pKneeNew, state.pThigh);
  _qDelta1.setFromUnitVectors(_vA.copy(v1).normalize(), v1New.normalize());
  const qThighNew = _qDelta1.clone().multiply(state.qThigh);

  const qShinMid = _qDelta1.clone().multiply(state.qShin);
  const v2Mid = _vA.copy(state.footOffset).applyQuaternion(qShinMid);
  const v2New = _vB.subVectors(pAnkleNew, pKneeNew);
  if (v2Mid.lengthSq() < 1e-8 || v2New.lengthSq() < 1e-8) return;
  _qDelta2.setFromUnitVectors(v2Mid.normalize(), v2New.normalize());
  const qShinNew = _qDelta2.clone().multiply(qShinMid);

  // Convert solved world orientations back to parent-relative local quaternions
  // and blend with the original FK pose using `ikWeight`.
  const newLocalThigh = state.qHips.clone().invert().multiply(qThighNew).normalize();
  const newLocalShin = qThighNew.clone().invert().multiply(qShinNew).normalize();
  const newLocalFoot = qShinNew.clone().invert().multiply(targetFootWorldQuat).normalize();

  const origThigh = getLocalQuat(frame, leg.thigh);
  const origShin = getLocalQuat(frame, leg.shin);
  const origFoot = getLocalQuat(frame, leg.foot);

  // Enforce knee hinge sanity: Engine #6's shin bends with positive X rotation
  // (minRx = 0 for bipeds). Clamp backward hyperextension before blending.
  const shinSpec = contract.jointMap[leg.shin];
  if (shinSpec && contract.bodyPlan === 'biped') {
    const e = new THREE.Euler().setFromQuaternion(newLocalShin, 'XYZ');
    const minShinRx = Math.max(0, shinSpec.envelope.minRx);
    if (e.x < minShinRx) {
      e.x = minShinRx;
      newLocalShin.setFromEuler(e);
    }
  }

  _qA.copy(origThigh).slerp(newLocalThigh, ikWeight).normalize();
  _qB.copy(origShin).slerp(newLocalShin, ikWeight).normalize();
  const blendedFoot = origFoot.clone().slerp(newLocalFoot, ikWeight).normalize();

  frame.quats.set(leg.thigh, _qA.clone());
  frame.quats.set(leg.shin, _qB.clone());
  frame.quats.set(leg.foot, blendedFoot);
}

function lockSingleLegStance(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  leg: LegChainNames,
  footContacts?: readonly [number, number, number, number][],
): void {
  const n = frames.length;
  if (n < 3) return;

  const legHeight = contract.jointMap['thigh.L']?.worldPos[1] ?? contract.measurements.inseamM;
  const maxPullXZ = Math.max(0.08, legHeight * 0.22);
  const gateHi = Math.max(0.12, legHeight * 0.15);

  // Evaluate FK states and per-contact (heel / toe) stance confidences.
  const states: (LegWorldState | null)[] = new Array(n);
  const heelC = new Float64Array(n);
  const toeC = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const st = evaluateLegWorld(contract, frames[i], leg);
    states[i] = st;
    if (!st) continue;

    const kin = computeKinematicContact(i > 0 ? states[i - 1] : null, st, legHeight);
    const fc = footContacts?.[i];
    if (fc) {
      // Gate heel and toe independently by their own sole clearance so heel lift
      // during toe-off does not erase toe lock (and vice versa on heel strike).
      const clear = computeSoleClearance(st);
      const heelGate = 1 - smoothstep(0.05, gateHi, Math.max(0, clear.heelClearance));
      const toeGate = 1 - smoothstep(0.05, gateHi, Math.max(0, clear.toeClearance));
      heelC[i] = fc[leg.heelIdx] * heelGate;
      toeC[i] = fc[leg.toeIdx] * toeGate;
    } else {
      heelC[i] = kin.heel;
      toeC[i] = kin.toe;
    }
  }

  // Dual-anchor foot locking: pin heel at heel-down and independently latch toe
  // at toe-down so rolling from heel strike -> flat stance -> toe push-off
  // pivots smoothly forward instead of pulling the toe back to the heel anchor.
  let heelActive = false;
  let heelAnchorX = 0;
  let heelAnchorZ = 0;
  let toeActive = false;
  let toeAnchorX = 0;
  let toeAnchorZ = 0;
  let lastDx = 0;
  let lastDz = 0;
  let releaseCountdown = 0;
  const flatFootQuat = new THREE.Quaternion();
  let hasFlatQuat = false;

  for (let f = 0; f < n; f++) {
    const st = states[f];
    if (!st) {
      heelActive = false;
      toeActive = false;
      hasFlatQuat = false;
      releaseCountdown = 0;
      continue;
    }

    const wHeel = smoothstep(0.45, 0.62, heelC[f]);
    const wToe = smoothstep(0.45, 0.62, toeC[f]);

    if (wHeel > 0 && !heelActive) {
      // Initialize heel anchor at current world position (including any active
      // toe-lock shift so double-support transitions have zero pop).
      heelAnchorX = st.pAnkle.x + (toeActive ? lastDx : 0);
      heelAnchorZ = st.pAnkle.z + (toeActive ? lastDz : 0);
      heelActive = true;
    } else if (wHeel <= 0) {
      heelActive = false;
    }

    if (wToe > 0 && !toeActive) {
      toeAnchorX = st.pToe.x + (heelActive ? lastDx : 0);
      toeAnchorZ = st.pToe.z + (heelActive ? lastDz : 0);
      toeActive = true;
    } else if (wToe <= 0) {
      toeActive = false;
    }

    let dx = 0;
    let dz = 0;
    let ikWeight = 0;

    if (wHeel > 0 || wToe > 0) {
      const dxHeel = heelAnchorX - st.pAnkle.x;
      const dzHeel = heelAnchorZ - st.pAnkle.z;
      const dxToe = toeAnchorX - st.pToe.x;
      const dzToe = toeAnchorZ - st.pToe.z;
      const wSum = wHeel + wToe;
      dx = (wHeel * dxHeel + wToe * dxToe) / wSum;
      dz = (wHeel * dzHeel + wToe * dzToe) / wSum;

      const pullLen = Math.hypot(dx, dz);
      if (pullLen > maxPullXZ) {
        const s = maxPullXZ / pullLen;
        dx *= s;
        dz *= s;
      }

      ikWeight = clamp(Math.max(wHeel, wToe), 0, 1);
      lastDx = dx;
      lastDz = dz;
      releaseCountdown = 2;

      if (wHeel > 0.5 && wToe > 0.5) {
        if (!hasFlatQuat) {
          flatFootQuat.copy(st.qFoot);
          hasFlatQuat = true;
        }
      } else {
        hasFlatQuat = false;
      }
    } else if (releaseCountdown > 0) {
      const factor = releaseCountdown === 2 ? 0.5 : 0.15;
      dx = lastDx * factor;
      dz = lastDz * factor;
      ikWeight = factor;
      releaseCountdown--;
      hasFlatQuat = false;
    } else {
      lastDx = 0;
      lastDz = 0;
      hasFlatQuat = false;
      continue;
    }

    // Vertically seat planted soles toward y = 0 without ever dipping below the floor.
    const clear = computeSoleClearance(st);
    let targetAnkleY = st.pAnkle.y;
    const maxC = Math.max(heelC[f], toeC[f]);
    if ((wHeel > 0 || wToe > 0) && maxC > 0.60 && clear.minClearance > 0 && clear.minClearance < 0.045) {
      targetAnkleY -= clear.minClearance * smoothstep(0.60, 0.88, maxC);
    }
    if (clear.minClearance < 0) {
      targetAnkleY += -clear.minClearance;
    }

    const targetAnkle = new THREE.Vector3(st.pAnkle.x + dx, targetAnkleY, st.pAnkle.z + dz);
    const flatAlpha = hasFlatQuat ? 0.28 * Math.min(wHeel, wToe) : 0;
    const targetFootQ = st.qFoot.clone().slerp(flatFootQuat, flatAlpha).normalize();

    solveTwoBoneLegIk(contract, frames[f], leg, st, targetAnkle, targetFootQ, ikWeight);
  }
}

// ============================================================================
// ENDPOINT-PRESERVING QUATERNION SMOOTHING
// ============================================================================
// Applies a very gentle 3-tap spherical filter ([0.15, 0.70, 0.15] scaled by
// `strength`) to interior frames `1 .. N-2`, taming high-frequency neural noise
// while keeping frames `0` and `N-1` exact for chunk-boundary continuity.
// ============================================================================

function applyEndpointPreservingSmoothing(
  frames: QuaternionPoseFrame[],
  strength: number,
): void {
  const n = frames.length;
  const s = clamp(strength, 0, 1);
  if (n < 3 || s <= 1e-4) return;

  const boneNames = Array.from(frames[0].quats.keys());
  const nextQuats: Map<string, THREE.Quaternion>[] = frames.map((f) => {
    const m = new Map<string, THREE.Quaternion>();
    for (const [k, q] of f.quats) m.set(k, q.clone());
    return m;
  });

  const qMid = new THREE.Quaternion();
  const qAvg = new THREE.Quaternion();
  const neighborWeight = 0.5 * s;

  for (let i = 1; i < n - 1; i++) {
    for (const name of boneNames) {
      const qPrev = frames[i - 1].quats.get(name);
      const qCurr = frames[i].quats.get(name);
      const qNext = frames[i + 1].quats.get(name);
      if (!qPrev || !qCurr || !qNext) continue;

      // Align neighbor hemispheres so slerp always takes the shortest path.
      const qp = qCurr.dot(qPrev) < 0 ? _qA.set(-qPrev.x, -qPrev.y, -qPrev.z, -qPrev.w) : _qA.copy(qPrev);
      const qn = qCurr.dot(qNext) < 0 ? _qB.set(-qNext.x, -qNext.y, -qNext.z, -qNext.w) : _qB.copy(qNext);

      qMid.copy(qp).slerp(qn, 0.5);
      qAvg.copy(qCurr).slerp(qMid, neighborWeight).normalize();
      nextQuats[i].set(name, qAvg.clone());
    }
  }

  for (let i = 1; i < n - 1; i++) {
    frames[i].quats = nextQuats[i];
  }
}

// ============================================================================
// OBJECT-AWARE SPATIAL & CONTACT IK SOLVER
// ============================================================================
// Keeps MotionBricks animations physically coherent with solid stage props and
// obstacles across all stylized character races:
//   - Chair: aligns seated pelvis flush onto the seat pad without backrest
//     clipping, and keeps standing/turning feet clear of the front seat apron.
//   - Crate (0.5m) & Vault Palisade (0.75m): guarantees minimum sole clearance
//     above the top surface, repels grounded stance outside walls, and solves
//     analytic 2-bone arm IK onto the vault top rail.
//   - Overhead Archway: pitches spine/chest/neck forward and lowers hips so the
//     character's crown (including helmets) clears `clearance_y` underneath the
//     beam while repelling from side pillars.
//   - Courtyard Obstacles: softly guides grounded walks around non-active props.
// ============================================================================

interface ScaledPropBox {
  kind: MotionBricksPropPlacement['kind'];
  px: number;
  pz: number;
  yaw: number;
  cosY: number;
  sinY: number;
  halfW: number;
  heightY: number;
  halfD: number;
  clearanceY: number;
}

function toScaledPropBox(prop: MotionBricksPropPlacement, invScale: number): ScaledPropBox {
  const yaw = prop.yaw ?? 0;
  return {
    kind: prop.kind,
    px: prop.position[0] * invScale,
    pz: prop.position[2] * invScale,
    yaw,
    cosY: Math.cos(yaw),
    sinY: Math.sin(yaw),
    halfW: prop.dimensions[0] * 0.5 * invScale,
    heightY: prop.dimensions[1] * invScale,
    halfD: prop.dimensions[2] * 0.5 * invScale,
    clearanceY: (prop.clearance_y ?? 1.45) * invScale,
  };
}

function worldToPropLocalXZ(box: ScaledPropBox, x: number, z: number): { lx: number; lz: number } {
  const dx = x - box.px;
  const dz = z - box.pz;
  return {
    lx: dx * box.cosY - dz * box.sinY,
    lz: dx * box.sinY + dz * box.cosY,
  };
}

function propLocalDeltaToWorldXZ(box: ScaledPropBox, dlx: number, dlz: number): { dx: number; dz: number } {
  return {
    dx: dlx * box.cosY + dlz * box.sinY,
    dz: -dlx * box.sinY + dlz * box.cosY,
  };
}

/** Smoothly propagates non-negative clearance peaks into lead-in/lead-out ramps without lowering the peak. */
function smoothEnvelope(raw: Float64Array, passes = 4): Float64Array {
  const n = raw.length;
  const out = new Float64Array(raw);
  if (n < 3) return out;
  const tmp = new Float64Array(n);
  for (let p = 0; p < passes; p++) {
    tmp[0] = Math.max(raw[0], 0.75 * out[0] + 0.25 * out[1]);
    for (let i = 1; i < n - 1; i++) {
      tmp[i] = Math.max(raw[i], 0.25 * out[i - 1] + 0.5 * out[i] + 0.25 * out[i + 1]);
    }
    tmp[n - 1] = Math.max(raw[n - 1], 0.25 * out[n - 2] + 0.75 * out[n - 1]);
    out.set(tmp);
  }
  return out;
}

/** Evaluates full-body Engine #6 world positions and quaternions for one quaternion frame. */
function evaluateJointWorlds(
  contract: AnatomicalContract,
  frame: QuaternionPoseFrame,
): { worldP: Map<string, THREE.Vector3>; worldQ: Map<string, THREE.Quaternion> } {
  const worldP = new Map<string, THREE.Vector3>();
  const worldQ = new Map<string, THREE.Quaternion>();

  for (const j of contract.joints) {
    const lq = frame.quats.get(j.name) ?? new THREE.Quaternion();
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
              j.worldPos[0] + frame.hipPositionOffset[0],
              j.worldPos[1] + frame.hipPositionOffset[1],
              j.worldPos[2] + frame.hipPositionOffset[2],
            )
          : pp
              .clone()
              .add(_vA.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]).applyQuaternion(pq));
      worldQ.set(j.name, wq);
      worldP.set(j.name, wp);
    }
  }
  return { worldP, worldQ };
}

/** Analytic 2-bone arm IK planting a vaulting palm cleanly onto a target world point. */
function solveTwoBoneArmIk(
  contract: AnatomicalContract,
  frame: QuaternionPoseFrame,
  side: 'L' | 'R',
  targetHandWorld: THREE.Vector3,
  ikWeight: number,
): void {
  if (ikWeight <= 1e-4) return;
  const upperName = `upperArm.${side}`;
  const foreName = `foreArm.${side}`;
  const handName = `hand.${side}`;
  const parentName = contract.jointMap[upperName]?.parent;
  if (!parentName) return;

  const { worldP, worldQ } = evaluateJointWorlds(contract, frame);
  const pUpper = worldP.get(upperName);
  const pFore = worldP.get(foreName);
  const pHand = worldP.get(handName);
  const qUpper = worldQ.get(upperName);
  const qFore = worldQ.get(foreName);
  const qParent = worldQ.get(parentName);
  const qHips = worldQ.get('hips');
  if (!pUpper || !pFore || !pHand || !qUpper || !qFore || !qParent || !qHips) return;

  const v1 = new THREE.Vector3().subVectors(pFore, pUpper);
  const v2 = new THREE.Vector3().subVectors(pHand, pFore);
  const len1 = v1.length();
  const len2 = v2.length();
  if (len1 < 1e-4 || len2 < 1e-4) return;

  const toTarget = new THREE.Vector3().subVectors(targetHandWorld, pUpper);
  const rawDist = toTarget.length();
  if (rawDist < 1e-4) return;
  const dist = clamp(rawDist, Math.abs(len1 - len2) + 0.02, (len1 + len2) * 0.992);
  const uDir = toTarget.clone().divideScalar(rawDist);

  // Anatomical elbow pole points backward and slightly outward from torso.
  const poleHint = new THREE.Vector3(side === 'L' ? 0.32 : -0.32, -0.15, -0.92).applyQuaternion(qHips);
  poleHint.addScaledVector(uDir, -poleHint.dot(uDir));
  if (poleHint.lengthSq() < 1e-6) {
    poleHint.set(side === 'L' ? 1 : -1, 0, -1);
    poleHint.addScaledVector(uDir, -poleHint.dot(uDir));
  }
  poleHint.normalize();

  const fkElbowBend = v1.clone().addScaledVector(uDir, -v1.dot(uDir));
  const fkLen = fkElbowBend.length();
  const pole =
    fkLen > 0.025 && fkElbowBend.dot(poleHint) > 0
      ? fkElbowBend.divideScalar(fkLen).multiplyScalar(0.55).addScaledVector(poleHint, 0.45).normalize()
      : poleHint;

  const cosAlpha = clamp((len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  const pElbowNew = pUpper.clone().addScaledVector(uDir, len1 * cosAlpha).addScaledVector(pole, len1 * sinAlpha);
  const pHandNew = pUpper.clone().addScaledVector(uDir, dist);

  const qDelta1 = new THREE.Quaternion().setFromUnitVectors(v1.clone().normalize(), pElbowNew.clone().sub(pUpper).normalize());
  const qUpperNew = qDelta1.clone().multiply(qUpper);
  const qForeMid = qDelta1.clone().multiply(qFore);

  const handOffset = new THREE.Vector3(...(contract.jointMap[handName]?.localOffset ?? [0, -len2, 0]));
  const v2Mid = handOffset.applyQuaternion(qForeMid);
  const v2New = pHandNew.clone().sub(pElbowNew);
  if (v2Mid.lengthSq() < 1e-8 || v2New.lengthSq() < 1e-8) return;
  const qDelta2 = new THREE.Quaternion().setFromUnitVectors(v2Mid.normalize(), v2New.normalize());
  const qForeNew = qDelta2.clone().multiply(qForeMid);

  const newLocalUpper = qParent.clone().invert().multiply(qUpperNew).normalize();
  const newLocalFore = qUpperNew.clone().invert().multiply(qForeNew).normalize();

  frame.quats.set(upperName, getLocalQuat(frame, upperName).clone().slerp(newLocalUpper, ikWeight).normalize());
  frame.quats.set(foreName, getLocalQuat(frame, foreName).clone().slerp(newLocalFore, ikWeight).normalize());
}

/** Rotates an Engine #6 local bone quaternion in place by `rxDelta` radians around local X. */
function applyLocalPitchDelta(frame: QuaternionPoseFrame, boneName: string, rxDelta: number): void {
  if (Math.abs(rxDelta) <= 1e-5) return;
  const orig = frame.quats.get(boneName);
  if (!orig) return;
  const qPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rxDelta);
  frame.quats.set(boneName, orig.clone().multiply(qPitch).normalize());
}

interface PropSubVolume {
  propBox: ScaledPropBox;
  part:
    | 'solid_box'
    | 'seat_base'
    | 'backrest'
    | 'pillar_left'
    | 'pillar_right'
    | 'overhead_beam'
    | 'dummy_column'
    | 'dummy_base'
    | 'dummy_arms'
    | 'vault_plinth'
    | 'chest_body'
    | 'chest_lid'
    | 'anvil_block'
    | 'weapon_rack_frame'
    | 'well_curb'
    | 'well_post'
    | 'well_roof'
    | 'campfire_hearth'
    | 'campfire_core';
  centerLx: number;
  centerLz: number;
  halfW: number;
  halfD: number;
  minY: number;
  maxY: number;
  supportsTopSurface: boolean;
}

interface SweepBoxResult {
  blocked: boolean;
  lx: number;
  lz: number;
  nx: number;
  nz: number;
  penetration: number;
}

function expandPropToSubVolumes(box: ScaledPropBox, invScale: number): PropSubVolume[] {
  switch (box.kind) {
    case 'chair':
      return [
        {
          propBox: box,
          part: 'seat_base',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW + 0.02 * invScale,
          halfD: box.halfD + 0.03 * invScale,
          minY: 0,
          maxY: box.heightY,
          supportsTopSurface: true,
        },
        {
          propBox: box,
          part: 'backrest',
          centerLx: 0,
          centerLz: -box.halfD * 0.90,
          halfW: box.halfW + 0.015 * invScale,
          halfD: Math.max(0.055 * invScale, box.halfD * 0.28),
          minY: box.heightY,
          maxY: box.heightY + 0.44 * invScale,
          supportsTopSurface: false,
        },
      ];
    case 'archway_beam': {
      const pillarHalfW = 0.16 * invScale;
      const pillarHalfD = Math.max(0.16 * invScale, box.halfD * 0.5);
      const spanX = box.halfW + 0.095 * invScale;
      const topY = box.clearanceY + box.heightY;
      return [
        {
          propBox: box,
          part: 'pillar_left',
          centerLx: -spanX,
          centerLz: 0,
          halfW: pillarHalfW,
          halfD: pillarHalfD,
          minY: 0,
          maxY: topY,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'pillar_right',
          centerLx: spanX,
          centerLz: 0,
          halfW: pillarHalfW,
          halfD: pillarHalfD,
          minY: 0,
          maxY: topY,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'overhead_beam',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW + 0.22 * invScale,
          halfD: box.halfD,
          minY: box.clearanceY,
          maxY: topY,
          supportsTopSurface: false,
        },
      ];
    }
    case 'training_dummy':
      return [
        {
          propBox: box,
          part: 'dummy_base',
          centerLx: 0,
          centerLz: 0,
          halfW: 0.32 * invScale,
          halfD: 0.32 * invScale,
          minY: 0,
          maxY: 0.14 * invScale,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'dummy_column',
          centerLx: 0,
          centerLz: 0,
          halfW: 0.24 * invScale,
          halfD: 0.26 * invScale,
          minY: 0,
          maxY: box.heightY,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'dummy_arms',
          centerLx: 0,
          centerLz: 0,
          halfW: 0.46 * invScale,
          halfD: 0.085 * invScale,
          minY: 1.22 * invScale,
          maxY: 1.40 * invScale,
          supportsTopSurface: false,
        },
      ];
    case 'vault_wall_0_75m':
      return [
        {
          propBox: box,
          part: 'solid_box',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW,
          halfD: box.halfD,
          minY: 0,
          maxY: box.heightY,
          supportsTopSurface: true,
        },
        {
          propBox: box,
          part: 'vault_plinth',
          centerLx: -box.halfW * 2 * 0.34,
          centerLz: 0,
          halfW: 0.16 * invScale,
          halfD: box.halfD * 1.62,
          minY: 0,
          maxY: 0.17 * invScale,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'vault_plinth',
          centerLx: box.halfW * 2 * 0.34,
          centerLz: 0,
          halfW: 0.16 * invScale,
          halfD: box.halfD * 1.62,
          minY: 0,
          maxY: 0.17 * invScale,
          supportsTopSurface: false,
        },
      ];
    case 'treasure_chest':
      return [
        {
          propBox: box,
          part: 'chest_body',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW + 0.015 * invScale,
          halfD: box.halfD + 0.028 * invScale,
          minY: 0,
          maxY: box.heightY * 0.66,
          supportsTopSurface: true,
        },
        {
          propBox: box,
          part: 'chest_lid',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW + 0.015 * invScale,
          halfD: box.halfD + 0.02 * invScale,
          minY: box.heightY * 0.64,
          maxY: box.heightY,
          supportsTopSurface: false,
        },
      ];
    case 'anvil_forge':
      return [
        {
          propBox: box,
          part: 'anvil_block',
          centerLx: 0.06 * invScale,
          centerLz: 0,
          halfW: box.halfW * 1.18,
          halfD: box.halfD * 0.80,
          minY: 0,
          maxY: box.heightY + 0.035 * invScale,
          supportsTopSurface: true,
        },
      ];
    case 'weapon_rack':
      return [
        {
          propBox: box,
          part: 'weapon_rack_frame',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW,
          halfD: box.halfD + 0.045 * invScale,
          minY: 0,
          maxY: box.heightY,
          supportsTopSurface: false,
        },
      ];
    case 'water_well': {
      const wellRadius = Math.min(box.halfW, box.halfD) * 0.88;
      const postX = wellRadius * 0.88;
      return [
        {
          propBox: box,
          part: 'well_curb',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW * 1.02,
          halfD: box.halfD * 1.02,
          minY: 0,
          maxY: box.heightY * 0.49,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'well_post',
          centerLx: -postX,
          centerLz: 0,
          halfW: 0.065 * invScale,
          halfD: 0.065 * invScale,
          minY: box.heightY * 0.43,
          maxY: box.heightY - 0.12 * invScale,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'well_post',
          centerLx: postX,
          centerLz: 0,
          halfW: 0.065 * invScale,
          halfD: 0.065 * invScale,
          minY: box.heightY * 0.43,
          maxY: box.heightY - 0.12 * invScale,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'well_roof',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW * 1.05,
          halfD: box.halfD * 1.05,
          minY: box.heightY * 0.72,
          maxY: box.heightY,
          supportsTopSurface: false,
        },
      ];
    }
    case 'campfire_hearth':
      return [
        {
          propBox: box,
          part: 'campfire_hearth',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW * 1.02,
          halfD: box.halfD * 1.02,
          minY: 0,
          maxY: 0.34 * invScale,
          supportsTopSurface: false,
        },
        {
          propBox: box,
          part: 'campfire_core',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW * 0.42,
          halfD: box.halfD * 0.42,
          minY: 0.25 * invScale,
          maxY: box.heightY,
          supportsTopSurface: false,
        },
      ];
    case 'crate_0_5m':
    default:
      return [
        {
          propBox: box,
          part: 'solid_box',
          centerLx: 0,
          centerLz: 0,
          halfW: box.halfW + 0.01 * invScale,
          halfD: box.halfD + 0.01 * invScale,
          minY: 0,
          maxY: box.heightY,
          supportsTopSurface: true,
        },
      ];
  }
}

/** Sweeps `(prevLx, prevLz) -> (candLx, candLz)` against an axis-aligned local box `[cx +- rx] x [cz +- rz]`. */
function sweepSegmentAgainstBoxXZ(
  prevLx: number,
  prevLz: number,
  candLx: number,
  candLz: number,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
): SweepBoxResult {
  const plx = prevLx - cx;
  const plz = prevLz - cz;
  const clx = candLx - cx;
  const clz = candLz - cz;

  // If the previous frame already resided inside the box, push out toward the previous entry quadrant.
  if (Math.abs(plx) < rx && Math.abs(plz) < rz) {
    const px = rx - Math.abs(plx);
    const pz = rz - Math.abs(plz);
    if (px <= pz) {
      const signX = plx >= 0 ? 1 : -1;
      const targetLx = cx + signX * (rx + 1e-4);
      return {
        blocked: true,
        lx: targetLx,
        lz: candLz,
        nx: signX,
        nz: 0,
        penetration: Math.max(0.005, Math.abs(targetLx - candLx)),
      };
    }
    const signZ = plz >= 0 ? 1 : -1;
    const targetLz = cz + signZ * (rz + 1e-4);
    return {
      blocked: true,
      lx: candLx,
      lz: targetLz,
      nx: 0,
      nz: signZ,
      penetration: Math.max(0.005, Math.abs(targetLz - candLz)),
    };
  }

  const dx = clx - plx;
  const dz = clz - plz;
  let tx0 = -Infinity;
  let tx1 = Infinity;
  if (Math.abs(dx) < 1e-8) {
    if (plx < -rx || plx > rx) {
      return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
    }
  } else {
    const a = (-rx - plx) / dx;
    const b = (rx - plx) / dx;
    tx0 = Math.min(a, b);
    tx1 = Math.max(a, b);
  }

  let tz0 = -Infinity;
  let tz1 = Infinity;
  if (Math.abs(dz) < 1e-8) {
    if (plz < -rz || plz > rz) {
      return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
    }
  } else {
    const a = (-rz - plz) / dz;
    const b = (rz - plz) / dz;
    tz0 = Math.min(a, b);
    tz1 = Math.max(a, b);
  }

  const tEnter = Math.max(tx0, tz0);
  const tExit = Math.min(tx1, tz1);
  if (tEnter <= tExit && tEnter >= -1e-5 && tEnter <= 1) {
    if (tx0 >= tz0) {
      const signX = dx > 1e-6 ? -1 : dx < -1e-6 ? 1 : plx >= 0 ? 1 : -1;
      const resolvedLx = cx + signX * (rx + 1e-4);
      return {
        blocked: true,
        lx: resolvedLx,
        lz: candLz,
        nx: signX,
        nz: 0,
        penetration: Math.max(0.005, Math.abs(candLx - resolvedLx)),
      };
    }
    const signZ = dz > 1e-6 ? -1 : dz < -1e-6 ? 1 : plz >= 0 ? 1 : -1;
    const resolvedLz = cz + signZ * (rz + 1e-4);
    return {
      blocked: true,
      lx: candLx,
      lz: resolvedLz,
      nx: 0,
      nz: signZ,
      penetration: Math.max(0.005, Math.abs(candLz - resolvedLz)),
    };
  }

  // Defensive fallback if candidate ended strictly inside due to float rounding.
  if (Math.abs(clx) < rx && Math.abs(clz) < rz) {
    const penX = rx - Math.abs(clx);
    const penZ = rz - Math.abs(clz);
    if (penX <= penZ) {
      const signX = plx >= 0 ? 1 : -1;
      const resolvedLx = cx + signX * (rx + 1e-4);
      return { blocked: true, lx: resolvedLx, lz: candLz, nx: signX, nz: 0, penetration: penX };
    }
    const signZ = plz >= 0 ? 1 : -1;
    const resolvedLz = cz + signZ * (rz + 1e-4);
    return { blocked: true, lx: candLx, lz: resolvedLz, nx: 0, nz: signZ, penetration: penZ };
  }

  return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
}

function isSamePropBox(a: ScaledPropBox, b: ScaledPropBox): boolean {
  return a.kind === b.kind && Math.hypot(a.px - b.px, a.pz - b.pz) < 0.25;
}

/** Applies hip-height, pelvis, torso flexion, and obstacle repulsion before ground/foot-lock IK. */
function applyPreIkObjectAwareness(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  options: PostRetargetCleanupOptions,
): void {
  const n = frames.length;
  if (n === 0) return;

  const invScale = 1 / Math.max(0.25, options.somaPositionScale ?? 1);
  const activeBox = options.prop ? toScaledPropBox(options.prop, invScale) : null;
  const obstacleBoxes = (options.obstacles ?? [])
    .map((o) => toScaledPropBox(o, invScale))
    .filter((o) => !activeBox || !isSamePropBox(o, activeBox));

  const hipSpec = contract.jointMap['hips'];
  const restHipY = hipSpec?.worldPos[1] ?? contract.measurements.inseamM;

  if (activeBox?.kind === 'chair') {
    const rawSeatShiftY = new Float64Array(n);
    // Keep seated pelvis high enough for fitted Wildkin Viking tunic hems to rest cleanly on the seat slab.
    const desiredSeatedHipY = activeBox.heightY + Math.max(0.138 * invScale, restHipY * 0.16);
    for (let i = 0; i < n; i++) {
      const hipX = (hipSpec?.worldPos[0] ?? 0) + frames[i].hipPositionOffset[0];
      const hipY = restHipY + frames[i].hipPositionOffset[1];
      const hipZ = (hipSpec?.worldPos[2] ?? 0) + frames[i].hipPositionOffset[2];
      const loc = worldToPropLocalXZ(activeBox, hipX, hipZ);
      const distXZ = Math.hypot(loc.lx, loc.lz);
      if (distXZ <= 0.32 * invScale && hipY < restHipY - 0.14 * invScale) {
        const wSeat =
          smoothstep(0.32 * invScale, 0.16 * invScale, distXZ) *
          smoothstep(restHipY - 0.14 * invScale, desiredSeatedHipY + 0.08 * invScale, hipY);
        rawSeatShiftY[i] = (desiredSeatedHipY - hipY) * wSeat;
        if (loc.lz < -0.04 * invScale) {
          const pushFwd = propLocalDeltaToWorldXZ(activeBox, 0, -0.04 * invScale - loc.lz);
          frames[i].hipPositionOffset[0] += pushFwd.dx * wSeat;
          frames[i].hipPositionOffset[2] += pushFwd.dz * wSeat;
        }
      }
    }
    const tmpSeat = new Float64Array(rawSeatShiftY);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 1; i < n - 1; i++) {
        tmpSeat[i] = 0.25 * rawSeatShiftY[i - 1] + 0.5 * rawSeatShiftY[i] + 0.25 * rawSeatShiftY[i + 1];
      }
      rawSeatShiftY.set(tmpSeat);
    }
    for (let i = 0; i < n; i++) {
      frames[i].hipPositionOffset[1] += rawSeatShiftY[i];
    }
  } else if (activeBox && (activeBox.kind === 'crate_0_5m' || activeBox.kind === 'vault_wall_0_75m')) {
    const rawLiftY = new Float64Array(n);
    const minTopClear = activeBox.heightY + 0.045 * invScale;
    const measureOverBoxMin = (frame: QuaternionPoseFrame): number => {
      const lSt = evaluateLegWorld(contract, frame, LEFT_LEG);
      const rSt = evaluateLegWorld(contract, frame, RIGHT_LEG);
      if (!lSt || !rSt) return Infinity;
      let minOver = Infinity;
      for (const legSt of [lSt, rSt]) {
        const c = computeSoleClearance(legSt);
        for (const pt of [
          { p: legSt.pAnkle, clear: c.heelClearance },
          { p: legSt.pToe, clear: c.toeClearance },
        ]) {
          const loc = worldToPropLocalXZ(activeBox, pt.p.x, pt.p.z);
          if (Math.abs(loc.lx) < activeBox.halfW + 0.04 * invScale && Math.abs(loc.lz) < activeBox.halfD + 0.05 * invScale) {
            if (pt.clear > 0.14 * invScale && pt.clear < minTopClear) {
              minOver = Math.min(minOver, pt.clear);
            }
          }
        }
      }
      return minOver;
    };

    for (let i = 0; i < n; i++) {
      let minOverBox = measureOverBoxMin(frames[i]);
      if (activeBox.kind === 'vault_wall_0_75m' && minOverBox < minTopClear) {
        // Tuck knees athletically over the higher vault rail so shoulders stay within arm reach.
        const deficit = minTopClear - minOverBox;
        const tuck = clamp(Math.sqrt(deficit / Math.max(0.25, restHipY)) * 1.55, 0, 1.35);
        applyLocalPitchDelta(frames[i], 'thigh.L', -tuck);
        applyLocalPitchDelta(frames[i], 'thigh.R', -tuck);
        applyLocalPitchDelta(frames[i], 'shin.L', tuck * 1.65);
        applyLocalPitchDelta(frames[i], 'shin.R', tuck * 1.65);
        minOverBox = measureOverBoxMin(frames[i]);
      }

      if (minOverBox < minTopClear) {
        const needed = minTopClear - minOverBox;
        rawLiftY[i] = activeBox.kind === 'vault_wall_0_75m' ? Math.min(0.12 * invScale, needed) : needed;
      }

      const lSt = evaluateLegWorld(contract, frames[i], LEFT_LEG);
      const rSt = evaluateLegWorld(contract, frames[i], RIGHT_LEG);
      if (!lSt || !rSt) continue;

      // Guard non-airborne stance feet from clipping into vertical front/back faces.
      const lMin = computeSoleClearance(lSt).minClearance;
      const rMin = computeSoleClearance(rSt).minClearance;
      if (Math.min(lMin, rMin) < activeBox.heightY * 0.65) {
        for (const legSt of [lSt, rSt]) {
          if (computeSoleClearance(legSt).minClearance > activeBox.heightY * 0.75) continue;
          for (const pt of [legSt.pAnkle, legSt.pToe]) {
            const loc = worldToPropLocalXZ(activeBox, pt.x, pt.z);
            const wallX = activeBox.halfW + 0.05 * invScale;
            const wallZ = activeBox.halfD + 0.05 * invScale;
            if (Math.abs(loc.lx) < wallX && Math.abs(loc.lz) < wallZ) {
              const penZ = wallZ - Math.abs(loc.lz);
              const signZ = loc.lz >= 0 ? 1 : -1;
              const delta = propLocalDeltaToWorldXZ(activeBox, 0, signZ * penZ);
              frames[i].hipPositionOffset[0] += delta.dx;
              frames[i].hipPositionOffset[2] += delta.dz;
              break;
            }
          }
        }
      }
    }

    const envLift = smoothEnvelope(rawLiftY, 4);
    for (let i = 0; i < n; i++) {
      frames[i].hipPositionOffset[1] += envLift[i];
    }
  } else if (activeBox?.kind === 'archway_beam') {
    const restHeadY = contract.jointMap['head']?.worldPos[1] ?? contract.measurements.heightM * 0.91;
    const crownOffset =
      Math.max(0.09, contract.measurements.heightM - restHeadY) + (options.headClearanceExtraM ?? 0.02);
    const safeCeilingY = activeBox.clearanceY - 0.05 * invScale;
    const rawExcess = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHead = worldP.get('head');
      if (!pHead) continue;
      const loc = worldToPropLocalXZ(activeBox, pHead.x, pHead.z);
      if (Math.abs(loc.lx) < activeBox.halfW - 0.08 * invScale && Math.abs(loc.lz) < activeBox.halfD + 0.24 * invScale) {
        const crownY = pHead.y + crownOffset;
        if (crownY > safeCeilingY) {
          rawExcess[i] = crownY - safeCeilingY;
        }
      }

      // Repel pelvis horizontally away from the archway's two outer stone/timber pillars.
      const hipX = (hipSpec?.worldPos[0] ?? 0) + frames[i].hipPositionOffset[0];
      const hipZ = (hipSpec?.worldPos[2] ?? 0) + frames[i].hipPositionOffset[2];
      const hipLoc = worldToPropLocalXZ(activeBox, hipX, hipZ);
      if (Math.abs(hipLoc.lz) < activeBox.halfD + 0.14 * invScale) {
        for (const sideSign of [-1, 1]) {
          const postX = sideSign * (activeBox.halfW - 0.14 * invScale);
          const dxP = hipLoc.lx - postX;
          const dzP = hipLoc.lz;
          const distP = Math.hypot(dxP, dzP);
          const minDist = 0.22 * invScale;
          if (distP < minDist) {
            const pushLen = minDist - distP;
            const nx = distP > 1e-4 ? dxP / distP : -sideSign;
            const nz = distP > 1e-4 ? dzP / distP : 0;
            const delta = propLocalDeltaToWorldXZ(activeBox, nx * pushLen, nz * pushLen);
            frames[i].hipPositionOffset[0] += delta.dx;
            frames[i].hipPositionOffset[2] += delta.dz;
          }
        }
      }
    }

    const envExcess = smoothEnvelope(rawExcess, 5);
    const rawDropY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (envExcess[i] <= 1e-4) continue;
      const bendTotal = clamp(envExcess[i] * 1.1, 0, 0.44);
      applyLocalPitchDelta(frames[i], 'spine', bendTotal * 0.55);
      applyLocalPitchDelta(frames[i], 'chest', bendTotal * 0.45);
      applyLocalPitchDelta(frames[i], 'neck', -bendTotal * 0.22);

      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHead = worldP.get('head');
      if (pHead) {
        const postCrown = pHead.y + crownOffset;
        if (postCrown > safeCeilingY) {
          rawDropY[i] = postCrown - safeCeilingY;
        }
      }
    }
    const envDropY = smoothEnvelope(rawDropY, 4);
    for (let i = 0; i < n; i++) {
      if (envDropY[i] > 1e-4) {
        frames[i].hipPositionOffset[1] -= envDropY[i];
        // Flex knees proportionally when lowering hips under an overhead beam so
        // floor clamping does not push upright straight-legged soles (and head) right back up.
        const kneeFlex = clamp(Math.sqrt(envDropY[i] / Math.max(0.25, restHipY)) * 1.65, 0, 1.38);
        applyLocalPitchDelta(frames[i], 'thigh.L', -kneeFlex);
        applyLocalPitchDelta(frames[i], 'thigh.R', -kneeFlex);
        applyLocalPitchDelta(frames[i], 'shin.L', kneeFlex * 1.82);
        applyLocalPitchDelta(frames[i], 'shin.R', kneeFlex * 1.82);
        applyLocalPitchDelta(frames[i], 'foot.L', -kneeFlex * 0.72);
        applyLocalPitchDelta(frames[i], 'foot.R', -kneeFlex * 0.72);

        const lAfter = evaluateLegWorld(contract, frames[i], LEFT_LEG);
        const rAfter = evaluateLegWorld(contract, frames[i], RIGHT_LEG);
        if (lAfter && rAfter) {
          const minSole = Math.min(computeSoleClearance(lAfter).minClearance, computeSoleClearance(rAfter).minClearance);
          if (minSole < 0) {
            frames[i].hipPositionOffset[1] += -minSole;
          }
        }
        const { worldP: postP } = evaluateJointWorlds(contract, frames[i]);
        const pHeadPost = postP.get('head');
        if (pHeadPost && pHeadPost.y + crownOffset > safeCeilingY) {
          const remDrop = pHeadPost.y + crownOffset - safeCeilingY;
          const extraBend = clamp(remDrop * 1.4, 0, 0.36);
          applyLocalPitchDelta(frames[i], 'spine', extraBend * 0.55);
          applyLocalPitchDelta(frames[i], 'chest', extraBend * 0.45);
        }
      }
    }
  }

  const restHeadY = contract.jointMap['head']?.worldPos[1] ?? contract.measurements.heightM * 0.91;
  const crownOffset =
    Math.max(0.09, contract.measurements.heightM - restHeadY) + (options.headClearanceExtraM ?? 0.02);

  // Enforce sequential swept anti-passthrough on non-active courtyard obstacles
  // (plus hard pillar/backrest barriers on active props) so walking trajectories
  // never tunnel through solid volumes even across fast frame steps.
  const solidSubs: Array<{ sub: PropSubVolume; activePropPart: boolean }> = [];
  if (activeBox) {
    for (const sub of expandPropToSubVolumes(activeBox, invScale)) {
      if (sub.part === 'pillar_left' || sub.part === 'pillar_right') {
        solidSubs.push({ sub, activePropPart: true });
      }
    }
  }
  for (const ob of obstacleBoxes) {
    for (const sub of expandPropToSubVolumes(ob, invScale)) {
      solidSubs.push({ sub, activePropPart: false });
    }
  }

  if (solidSubs.length > 0) {
    const pad = Math.max(0.23 * invScale, contract.measurements.chestDepthM * 0.68);
    const hipRestX = hipSpec?.worldPos[0] ?? 0;
    const hipRestZ = hipSpec?.worldPos[2] ?? 0;
    let prevRawX = hipRestX + frames[0].hipPositionOffset[0];
    let prevRawZ = hipRestZ + frames[0].hipPositionOffset[2];
    let prevResolvedX = prevRawX;
    let prevResolvedZ = prevRawZ;

    for (let i = 0; i < n; i++) {
      const rawX = hipRestX + frames[i].hipPositionOffset[0];
      const rawZ = hipRestZ + frames[i].hipPositionOffset[2];
      let candX = i === 0 ? rawX : prevResolvedX + (rawX - prevRawX);
      let candZ = i === 0 ? rawZ : prevResolvedZ + (rawZ - prevRawZ);
      prevRawX = rawX;
      prevRawZ = rawZ;

      frames[i].hipPositionOffset[0] = candX - hipRestX;
      frames[i].hipPositionOffset[2] = candZ - hipRestZ;

      const lSt = evaluateLegWorld(contract, frames[i], LEFT_LEG);
      const rSt = evaluateLegWorld(contract, frames[i], RIGHT_LEG);
      const minClear =
        lSt && rSt
          ? Math.min(computeSoleClearance(lSt).minClearance, computeSoleClearance(rSt).minClearance)
          : 0;
      const hipYNow = restHipY + frames[i].hipPositionOffset[1];

      for (let pass = 0; pass < 2; pass++) {
        for (const entry of solidSubs) {
          const { sub, activePropPart } = entry;
          const ob = sub.propBox;

          // Allow intentional chair seating from the front while blocking backrest walk-through.
          if (activePropPart && sub.part === 'backrest') {
            const loc = worldToPropLocalXZ(ob, candX, candZ);
            if (hipYNow < restHipY - 0.12 * invScale && loc.lz >= -0.08 * invScale) {
              continue;
            }
          }

          if (sub.part === 'overhead_beam') {
            const prevLoc = worldToPropLocalXZ(ob, prevResolvedX, prevResolvedZ);
            const candLoc = worldToPropLocalXZ(ob, candX, candZ);
            const halfBeamZ = sub.halfD + pad;
            const inBeamLane =
              Math.abs(candLoc.lx) < sub.halfW &&
              (Math.abs(candLoc.lz) < halfBeamZ ||
                (Math.abs(prevLoc.lz) >= halfBeamZ &&
                  ((prevLoc.lz <= -halfBeamZ && candLoc.lz >= halfBeamZ) ||
                    (prevLoc.lz >= halfBeamZ && candLoc.lz <= -halfBeamZ))));
            if (!inBeamLane) continue;

            const { worldP } = evaluateJointWorlds(contract, frames[i]);
            const pHead = worldP.get('head');
            const safeCeilingY = sub.minY - 0.03 * invScale;
            if (pHead && pHead.y + crownOffset > safeCeilingY) {
              const excess = pHead.y + crownOffset - safeCeilingY;
              const maxDuckDrop = Math.max(0.28 * invScale, restHipY * 0.45);
              if (excess <= maxDuckDrop + 0.14 * invScale) {
                const bend = clamp(excess * 1.1, 0, 0.44);
                applyLocalPitchDelta(frames[i], 'spine', bend * 0.55);
                applyLocalPitchDelta(frames[i], 'chest', bend * 0.45);
                applyLocalPitchDelta(frames[i], 'neck', -bend * 0.22);
                const { worldP: wp2 } = evaluateJointWorlds(contract, frames[i]);
                const pH2 = wp2.get('head');
                const rem = pH2 ? Math.max(0, pH2.y + crownOffset - safeCeilingY) : excess;
                if (rem > 1e-4) {
                  frames[i].hipPositionOffset[1] -= rem;
                  const kFlex = clamp(Math.sqrt(rem / Math.max(0.25, restHipY)) * 1.65, 0, 1.38);
                  applyLocalPitchDelta(frames[i], 'thigh.L', -kFlex);
                  applyLocalPitchDelta(frames[i], 'thigh.R', -kFlex);
                  applyLocalPitchDelta(frames[i], 'shin.L', kFlex * 1.82);
                  applyLocalPitchDelta(frames[i], 'shin.R', kFlex * 1.82);
                  applyLocalPitchDelta(frames[i], 'foot.L', -kFlex * 0.72);
                  applyLocalPitchDelta(frames[i], 'foot.R', -kFlex * 0.72);
                }
              } else {
                const sweep = sweepSegmentAgainstBoxXZ(
                  prevLoc.lx,
                  prevLoc.lz,
                  candLoc.lx,
                  candLoc.lz,
                  sub.centerLx,
                  sub.centerLz,
                  sub.halfW,
                  halfBeamZ,
                );
                if (sweep.blocked) {
                  const delta = propLocalDeltaToWorldXZ(ob, sweep.lx - candLoc.lx, sweep.lz - candLoc.lz);
                  candX += delta.dx;
                  candZ += delta.dz;
                  frames[i].hipPositionOffset[0] = candX - hipRestX;
                  frames[i].hipPositionOffset[2] = candZ - hipRestZ;
                }
              }
            }
            continue;
          }

          if (minClear > sub.maxY - 0.03 * invScale && sub.supportsTopSurface) {
            continue;
          }
          if (minClear > sub.maxY + 0.05 * invScale) {
            continue;
          }

          const prevLoc = worldToPropLocalXZ(ob, prevResolvedX, prevResolvedZ);
          const candLoc = worldToPropLocalXZ(ob, candX, candZ);
          const subPad = sub.part === 'backrest' ? Math.max(0.14 * invScale, pad * 0.75) : pad;
          const sweep = sweepSegmentAgainstBoxXZ(
            prevLoc.lx,
            prevLoc.lz,
            candLoc.lx,
            candLoc.lz,
            sub.centerLx,
            sub.centerLz,
            sub.halfW + subPad,
            sub.halfD + subPad,
          );
          if (sweep.blocked) {
            const delta = propLocalDeltaToWorldXZ(ob, sweep.lx - candLoc.lx, sweep.lz - candLoc.lz);
            candX += delta.dx;
            candZ += delta.dz;
            frames[i].hipPositionOffset[0] = candX - hipRestX;
            frames[i].hipPositionOffset[2] = candZ - hipRestZ;
          }
        }
      }

      prevResolvedX = candX;
      prevResolvedZ = candZ;
    }
  }
}

/** Applies post-leg-IK hand rail pinning on vault walls and front-apron foot protection on chairs. */
function applyPostIkObjectContacts(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  options: PostRetargetCleanupOptions,
): void {
  const n = frames.length;
  if (n === 0) return;

  const invScale = 1 / Math.max(0.25, options.somaPositionScale ?? 1);
  const activeBox = options.prop ? toScaledPropBox(options.prop, invScale) : null;
  const obstacleBoxes = (options.obstacles ?? [])
    .map((o) => toScaledPropBox(o, invScale))
    .filter((o) => !activeBox || !isSamePropBox(o, activeBox));
  const restHipY = contract.jointMap['hips']?.worldPos[1] ?? contract.measurements.inseamM;

  if (activeBox?.kind === 'vault_wall_0_75m') {
    const box = activeBox;
    const targetHandY = box.heightY + Math.max(0.025, contract.measurements.wristRadiusM * 1.15);
    const armReach = Math.max(0.45, contract.measurements.armSpanM * 0.45);
    for (let i = 0; i < n; i++) {
      let { worldP } = evaluateJointWorlds(contract, frames[i]);
      let pHip = worldP.get('hips');
      let pL = worldP.get('hand.L');
      let pR = worldP.get('hand.R');
      if (!pHip || !pL || !pR) continue;
      const hipLoc = worldToPropLocalXZ(box, pHip.x, pHip.z);
      if (Math.abs(hipLoc.lz) > 0.44 * invScale || Math.abs(hipLoc.lx) > box.halfW + 0.35 * invScale) continue;
      if (pHip.y < restHipY * 0.88) continue;

      const lLoc = worldToPropLocalXZ(box, pL.x, pL.z);
      const rLoc = worldToPropLocalXZ(box, pR.x, pR.z);
      const lDist = Math.hypot(lLoc.lz, pL.y - targetHandY);
      const rDist = Math.hypot(rLoc.lz, pR.y - targetHandY);
      const side: 'L' | 'R' = lDist <= rDist ? 'L' : 'R';
      const handLoc = side === 'L' ? lLoc : rLoc;
      let shoulderPos = worldP.get(`upperArm.${side}`);
      const elbowPos = worldP.get(`foreArm.${side}`);
      const handPos = side === 'L' ? pL : pR;
      const segArmLen =
        shoulderPos && elbowPos
          ? shoulderPos.distanceTo(elbowPos) + elbowPos.distanceTo(handPos)
          : armReach * 0.82;
      const shoulderLoc = shoulderPos ? worldToPropLocalXZ(box, shoulderPos.x, shoulderPos.z) : hipLoc;
      const baseLx = shoulderLoc.lx + clamp(handLoc.lx - shoulderLoc.lx, -0.10 * invScale, 0.10 * invScale);
      const contactLocalX = clamp(baseLx, -box.halfW + 0.14 * invScale, box.halfW - 0.14 * invScale);
      const worldOffset = propLocalDeltaToWorldXZ(box, contactLocalX, 0);
      const targetHandWorld = new THREE.Vector3(
        box.px + worldOffset.dx,
        targetHandY,
        box.pz + worldOffset.dz,
      );

      const w =
        smoothstep(0.44 * invScale, 0.18 * invScale, Math.abs(hipLoc.lz)) *
        smoothstep(restHipY * 0.84, restHipY * 1.02, pHip.y);
      if (w <= 1e-4) continue;

      if (shoulderPos && shoulderPos.distanceTo(targetHandWorld) > segArmLen * 0.94 && shoulderLoc.lz <= 0.04 * invScale) {
        const reachGap = shoulderPos.distanceTo(targetHandWorld) - segArmLen * 0.88;
        const vaultLean = clamp(reachGap * 0.85, 0, 0.38) * w;
        applyLocalPitchDelta(frames[i], 'spine', vaultLean * 0.55);
        applyLocalPitchDelta(frames[i], 'chest', vaultLean * 0.45);
        ({ worldP } = evaluateJointWorlds(contract, frames[i]));
        pHip = worldP.get('hips');
        shoulderPos = worldP.get(`upperArm.${side}`);
      }

      if (
        pHip &&
        shoulderPos &&
        (shoulderPos.y - targetHandY > segArmLen * 0.82 || shoulderPos.distanceTo(targetHandWorld) > segArmLen * 0.90)
      ) {
        const excessY = Math.max(0, Math.min(0.28 * invScale, (shoulderPos.y - targetHandY - segArmLen * 0.80) * w));
        if (excessY > 1e-4) {
          frames[i].hipPositionOffset[1] -= excessY;
          const extraTuck = clamp(excessY * 1.5, 0, 0.55);
          applyLocalPitchDelta(frames[i], 'thigh.L', -extraTuck);
          applyLocalPitchDelta(frames[i], 'thigh.R', -extraTuck);
          applyLocalPitchDelta(frames[i], 'shin.L', extraTuck * 1.65);
          applyLocalPitchDelta(frames[i], 'shin.R', extraTuck * 1.65);
          ({ worldP } = evaluateJointWorlds(contract, frames[i]));
          pHip = worldP.get('hips');
          shoulderPos = worldP.get(`upperArm.${side}`);
        }
      }

      if (!pHip || (shoulderPos && shoulderPos.distanceTo(targetHandWorld) > Math.max(armReach, segArmLen) * 1.55)) {
        continue;
      }

      solveTwoBoneArmIk(contract, frames[i], side, targetHandWorld, w * 0.98);
    }
  } else if (activeBox?.kind === 'chair') {
    const box = activeBox;
    const safeFrontZ = box.halfD + 0.04 * invScale;
    const legs = [LEFT_LEG, RIGHT_LEG] as const;
    for (let i = 0; i < n; i++) {
      for (const leg of legs) {
        const st = evaluateLegWorld(contract, frames[i], leg);
        if (!st) continue;
        const c = computeSoleClearance(st);
        if (c.minClearance > box.heightY - 0.02 * invScale) continue;
        const ankLoc = worldToPropLocalXZ(box, st.pAnkle.x, st.pAnkle.z);
        const toeLoc = worldToPropLocalXZ(box, st.pToe.x, st.pToe.z);
        const inApronAnkle = Math.abs(ankLoc.lx) < box.halfW + 0.04 * invScale && ankLoc.lz > -0.06 * invScale && ankLoc.lz < safeFrontZ;
        const inApronToe = Math.abs(toeLoc.lx) < box.halfW + 0.04 * invScale && toeLoc.lz > -0.06 * invScale && toeLoc.lz < safeFrontZ;
        if (inApronAnkle || inApronToe) {
          const pushZ = safeFrontZ - Math.min(ankLoc.lz, toeLoc.lz);
          const worldDelta = propLocalDeltaToWorldXZ(box, 0, Math.max(0, pushZ));
          const targetAnkle = new THREE.Vector3(
            st.pAnkle.x + worldDelta.dx,
            st.pAnkle.y,
            st.pAnkle.z + worldDelta.dz,
          );
          solveTwoBoneLegIk(contract, frames[i], leg, st, targetAnkle, st.qFoot.clone(), 0.85);
        }
      }
    }
  } else if (activeBox?.kind === 'treasure_chest') {
    const box = activeBox;
    for (let i = 0; i < n; i++) {
      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHip = worldP.get('hips');
      if (!pHip) continue;
      const hipLoc = worldToPropLocalXZ(box, pHip.x, pHip.z);
      if (hipLoc.lz < 0.22 * invScale || hipLoc.lz > 1.15 * invScale || Math.abs(hipLoc.lx) > box.halfW + 0.45 * invScale) {
        continue;
      }
      for (const side of ['L', 'R'] as const) {
        const pHand = worldP.get(`hand.${side}`);
        if (!pHand) continue;
        const hLoc = worldToPropLocalXZ(box, pHand.x, pHand.z);
        const w =
          smoothstep(box.halfD + 0.48 * invScale, box.halfD + 0.10 * invScale, hLoc.lz) *
          smoothstep(box.heightY + 0.52 * invScale, box.heightY + 0.14 * invScale, pHand.y);
        if (w <= 1e-4) continue;
        const targetLx = clamp(hLoc.lx, -box.halfW * 0.48, box.halfW * 0.48);
        const off = propLocalDeltaToWorldXZ(box, targetLx, box.halfD + 0.025 * invScale);
        const target = new THREE.Vector3(box.px + off.dx, box.heightY * 0.66, box.pz + off.dz);
        solveTwoBoneArmIk(contract, frames[i], side, target, w * 0.92);
      }
    }
  } else if (activeBox?.kind === 'anvil_forge') {
    const box = activeBox;
    for (let i = 0; i < n; i++) {
      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHip = worldP.get('hips');
      const pL = worldP.get('hand.L');
      if (!pHip || !pL) continue;
      const hipLoc = worldToPropLocalXZ(box, pHip.x, pHip.z);
      if (hipLoc.lz < 0.30 * invScale || hipLoc.lz > 1.25 * invScale || Math.abs(hipLoc.lx) > box.halfW + 0.45 * invScale) {
        continue;
      }
      const lLoc = worldToPropLocalXZ(box, pL.x, pL.z);
      const w =
        smoothstep(box.halfD + 0.38 * invScale, box.halfD + 0.02 * invScale, lLoc.lz) *
        smoothstep(1.25 * invScale, 0.72 * invScale, pHip.y);
      if (w <= 1e-4) continue;
      const off = propLocalDeltaToWorldXZ(box, -0.08 * invScale, box.halfD * 0.42);
      const target = new THREE.Vector3(box.px + off.dx, box.heightY + 0.085 * invScale, box.pz + off.dz);
      solveTwoBoneArmIk(contract, frames[i], 'L', target, w * 0.72);
    }
  } else if (activeBox?.kind === 'weapon_rack') {
    const box = activeBox;
    for (let i = 0; i < n; i++) {
      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHip = worldP.get('hips');
      const pR = worldP.get('hand.R');
      if (!pHip || !pR) continue;
      const hipLoc = worldToPropLocalXZ(box, pHip.x, pHip.z);
      if (hipLoc.lz < 0.34 * invScale || hipLoc.lz > 1.25 * invScale || Math.abs(hipLoc.lx) > box.halfW + 0.45 * invScale) {
        continue;
      }
      const rLoc = worldToPropLocalXZ(box, pR.x, pR.z);
      const w =
        smoothstep(box.halfD + 0.36 * invScale, box.halfD + 0.04 * invScale, rLoc.lz) *
        smoothstep(box.heightY * 0.38, box.heightY * 0.65, pR.y);
      if (w <= 1e-4) continue;
      const off = propLocalDeltaToWorldXZ(box, 0.08 * invScale, box.halfD + 0.04 * invScale);
      const target = new THREE.Vector3(box.px + off.dx, box.heightY * 0.72, box.pz + off.dz);
      solveTwoBoneArmIk(contract, frames[i], 'R', target, w * 0.76);
    }
  } else if (activeBox?.kind === 'water_well') {
    const box = activeBox;
    for (let i = 0; i < n; i++) {
      const { worldP } = evaluateJointWorlds(contract, frames[i]);
      const pHip = worldP.get('hips');
      const pL = worldP.get('hand.L');
      const pR = worldP.get('hand.R');
      if (!pHip) continue;
      const hipLoc = worldToPropLocalXZ(box, pHip.x, pHip.z);
      if (hipLoc.lz < 0.40 * invScale || hipLoc.lz > 1.35 * invScale || Math.abs(hipLoc.lx) > box.halfW + 0.45 * invScale) {
        continue;
      }
      if (pL) {
        const lLoc = worldToPropLocalXZ(box, pL.x, pL.z);
        const wL = smoothstep(box.halfD + 0.38 * invScale, box.halfD * 0.3, lLoc.lz);
        if (wL > 1e-4) {
          const offL = propLocalDeltaToWorldXZ(box, -box.halfW * 0.88, box.halfD * 0.22);
          const tL = new THREE.Vector3(box.px + offL.dx, box.heightY * 0.62, box.pz + offL.dz);
          solveTwoBoneArmIk(contract, frames[i], 'L', tL, wL * 0.65);
        }
      }
      if (pR) {
        const rLoc = worldToPropLocalXZ(box, pR.x, pR.z);
        const wR =
          smoothstep(box.halfD + 0.38 * invScale, box.halfD * 0.25, rLoc.lz) *
          smoothstep(box.heightY * 0.38, box.heightY * 0.60, pR.y);
        if (wR > 1e-4) {
          const offR = propLocalDeltaToWorldXZ(box, box.halfW * 0.96, box.halfD * 0.18);
          const clampedY = clamp(pR.y, box.heightY * 0.54, box.heightY * 0.76);
          const tR = new THREE.Vector3(box.px + offR.dx, clampedY, box.pz + offR.dz);
          solveTwoBoneArmIk(contract, frames[i], 'R', tR, wR * 0.74);
        }
      }
    }
  }

  // Clamp grounded ankles and toes out of every solid obstacle sub-volume via 2-bone leg IK
  // so planted feet never poke through crate, pillar, dummy, or chair walls when pelvis stops.
  if (obstacleBoxes.length > 0) {
    const footSubs = obstacleBoxes.flatMap((ob) =>
      expandPropToSubVolumes(ob, invScale).filter(
        (sub) => sub.part !== 'overhead_beam' && sub.part !== 'well_roof',
      ),
    );
    const legs = [LEFT_LEG, RIGHT_LEG] as const;
    const footPad = 0.068 * invScale;
    for (let i = 0; i < n; i++) {
      for (const leg of legs) {
        for (const sub of footSubs) {
          const st = evaluateLegWorld(contract, frames[i], leg);
          if (!st) break;
          const c = computeSoleClearance(st);
          if (c.minClearance > sub.maxY - 0.03 * invScale) continue;

          const ob = sub.propBox;
          const ankLoc = worldToPropLocalXZ(ob, st.pAnkle.x, st.pAnkle.z);
          const toeLoc = worldToPropLocalXZ(ob, st.pToe.x, st.pToe.z);
          const rx = sub.halfW + footPad;
          const rz = sub.halfD + footPad;

          const ankIn = Math.abs(ankLoc.lx - sub.centerLx) < rx && Math.abs(ankLoc.lz - sub.centerLz) < rz;
          const toeIn = Math.abs(toeLoc.lx - sub.centerLx) < rx && Math.abs(toeLoc.lz - sub.centerLz) < rz;
          if (!ankIn && !toeIn) continue;

          const hipLoc = worldToPropLocalXZ(ob, st.pHips.x, st.pHips.z);
          const probeX = toeIn && !ankIn ? toeLoc.lx : ankLoc.lx;
          const probeZ = toeIn && !ankIn ? toeLoc.lz : ankLoc.lz;
          const hx = hipLoc.lx - sub.centerLx;
          const hz = hipLoc.lz - sub.centerLz;
          let dlx = 0;
          let dlz = 0;
          if (Math.abs(hx) / rx >= Math.abs(hz) / rz) {
            const signX = hx >= 0 ? 1 : -1;
            dlx = sub.centerLx + signX * rx - probeX;
          } else {
            const signZ = hz >= 0 ? 1 : -1;
            dlz = sub.centerLz + signZ * rz - probeZ;
          }
          const worldDelta = propLocalDeltaToWorldXZ(ob, dlx, dlz);
          const targetAnkle = new THREE.Vector3(
            st.pAnkle.x + worldDelta.dx,
            st.pAnkle.y,
            st.pAnkle.z + worldDelta.dz,
          );
          solveTwoBoneLegIk(contract, frames[i], leg, st, targetAnkle, st.qFoot.clone(), 0.88);
        }
      }
    }
  }
}

// ============================================================================
// PUBLIC PIPELINE ENTRY POINT
// ============================================================================
// Runs smoothing, object-aware contact/clearance solving, grounding, foot-lock IK,
// and final hand/apron contacts in sequence, skipping biped-only leg IK on centaurs.
// ============================================================================

/**
 * Cleans up retargeted quaternion frames in place: enforces object clearances,
 * ground contact, pins planted feet via 2-bone leg IK, pins vault hands via
 * 2-bone arm IK, and lightly filters interior jitter without touching endpoints.
 */
export function applyPostRetargetCleanup(
  contract: AnatomicalContract,
  frames: QuaternionPoseFrame[],
  options: PostRetargetCleanupOptions = {},
): void {
  if (frames.length === 0) return;

  const enableGroundClamp = options.enableGroundClamp ?? true;
  const enableFootLock = options.enableFootLock ?? true;
  const smoothingStrength = options.smoothingStrength ?? 0.25;

  if (smoothingStrength > 1e-4) {
    applyEndpointPreservingSmoothing(frames, smoothingStrength);
  }

  // Foot-locking IK and biped sole grounding apply to humanoids and digitigrade
  // bipeds; centaur quadrupeds skip biped leg locking cleanly.
  if (contract.bodyPlan !== 'centaur') {
    applyPreIkObjectAwareness(contract, frames, options);
    if (enableGroundClamp) {
      applyGroundPlaneEnforcement(contract, frames, options.footContacts);
    }
    if (enableFootLock) {
      lockSingleLegStance(contract, frames, LEFT_LEG, options.footContacts);
      lockSingleLegStance(contract, frames, RIGHT_LEG, options.footContacts);
    }
    applyPostIkObjectContacts(contract, frames, options);
    if (enableGroundClamp) {
      // Final floor-penetration safety clamp after IK bent knees or adjustments.
      for (const frame of frames) {
        const lState = evaluateLegWorld(contract, frame, LEFT_LEG);
        const rState = evaluateLegWorld(contract, frame, RIGHT_LEG);
        if (lState && rState) {
          const minC = Math.min(
            computeSoleClearance(lState).minClearance,
            computeSoleClearance(rState).minClearance,
          );
          if (minC < -0.001) {
            frame.hipPositionOffset[1] += -minC;
          }
        }
      }
    }
  }
}
