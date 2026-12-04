// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Measures a character's 3D center of mass against their heels and nearby
//   seat colliders, and runs the backward fall -> ground bounce -> sit-up ->
//   stand-up recovery sequence if they try to sit on empty air.
//
// WHY IT EXISTS:
//   If a "sit" animation plays with no chair underneath, an unsupported
//   character hovers unnaturally. Isolating the balance check and recovery
//   choreography here keeps `stageProps.ts` focused on courtyard coordination.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Owned by: `StagePropsManager` in `stageProps.ts` (`gravityFall` field).
//   Depends on: `somaRetarget.ts` (`computeSomaPositionScale`),
//               `stagePropTypes.ts`, and `propCollisionMath.ts`.
// ============================================================================

import * as THREE from 'three';
import { computeSomaPositionScale } from './somaRetarget';
import { lerpNum, pointToPropLocalXZ, smooth01 } from './propCollisionMath';
import type {
  GravityBalancePhase,
  InteractivePropInstance,
  PropAttachableCharacter,
  StagePropsSnapshot,
} from './stagePropTypes';

// ============================================================================
// BODY MASS WEIGHTS & FLOOR RADII CONSTANTS
// ============================================================================
// Used to approximate the 3D center of mass and keep every bone (including
// relaxed or curled fingers) strictly above y = 0 while lying on the ground.
// ============================================================================

const COM_BONE_WEIGHTS: ReadonlyArray<readonly [string, number]> = [
  ['hips', 0.32],
  ['spine', 0.14],
  ['chest', 0.14],
  ['head', 0.08],
  ['thigh.L', 0.08],
  ['thigh.R', 0.08],
  ['shin.L', 0.03],
  ['shin.R', 0.03],
  ['foot.L', 0.01],
  ['foot.R', 0.01],
  ['upperArm.L', 0.025],
  ['upperArm.R', 0.025],
  ['foreArm.L', 0.015],
  ['foreArm.R', 0.015],
];

const SUPINE_FLOOR_BONE_RADII: ReadonlyArray<readonly [string, number]> = [
  ['hips', 0.095],
  ['spine', 0.10],
  ['chest', 0.115],
  ['head', 0.105],
  ['upperArm.L', 0.045],
  ['upperArm.R', 0.045],
  ['foreArm.L', 0.035],
  ['foreArm.R', 0.035],
  ['hand.L', 0.025],
  ['hand.R', 0.025],
  ['thigh.L', 0.065],
  ['thigh.R', 0.065],
  ['shin.L', 0.045],
  ['shin.R', 0.045],
  ['foot.L', 0.025],
  ['foot.R', 0.025],
  ['toe.L', 0.015],
  ['toe.R', 0.015],
];

// Private module scratch math objects so per-frame updates allocate zero garbage.
const _vComAccum = new THREE.Vector3();
const _vHipWorld = new THREE.Vector3();
const _vHeadWorld = new THREE.Vector3();
const _vFootLWorld = new THREE.Vector3();
const _vFootRWorld = new THREE.Vector3();
const _vTmpJoint = new THREE.Vector3();
const _vTargetWorld = new THREE.Vector3();
const _vHandFwd = new THREE.Vector3();
const _vYAxis = new THREE.Vector3(0, 1, 0);
const _qBodyWorld = new THREE.Quaternion();
const _qLimbParent = new THREE.Quaternion();
const _qFallTarget = new THREE.Quaternion();
const _qFallYaw = new THREE.Quaternion();
const _eulerFall = new THREE.Euler(0, 0, 0, 'XYZ');

// ============================================================================
// GRAVITY BALANCE & FALL RECOVERY CONTROLLER
// ============================================================================

export class CharacterGravityFallController {
  private centerOfMassWorld: [number, number, number] = [0, 0.9, 0];
  private comSupportMarginM = 0;
  private isSeatSupported = false;
  private gravityPhase: GravityBalancePhase = 'balanced';
  private gravityFallCount = 0;
  private gravityPhaseElapsedSec = 0;
  private fallStartHipWorld = new THREE.Vector3();
  private fallYaw = 0;
  private fallStartQuats = new Map<string, THREE.Quaternion>();
  private hasGravityOverrideStamp = false;
  private lastGravityHipY = 0;
  private lastGravityHipQuat = new THREE.Quaternion();

  /** Clears active fall recovery state (such as when switching animations or teleporting). */
  reset(): void {
    this.gravityPhase = 'balanced';
    this.gravityPhaseElapsedSec = 0;
    this.fallStartQuats.clear();
    this.hasGravityOverrideStamp = false;
  }

  /** Returns the current center-of-mass and fall recovery status for HUD/tests. */
  getTelemetry(): Pick<
    StagePropsSnapshot,
    | 'centerOfMassWorld'
    | 'comSupportMarginM'
    | 'isSeatSupported'
    | 'gravityPhase'
    | 'gravityFallCount'
    | 'gravityPhaseElapsedSec'
  > {
    return {
      centerOfMassWorld: [...this.centerOfMassWorld] as [number, number, number],
      comSupportMarginM: this.comSupportMarginM,
      isSeatSupported: this.isSeatSupported,
      gravityPhase: this.gravityPhase,
      gravityFallCount: this.gravityFallCount,
      gravityPhaseElapsedSec: +this.gravityPhaseElapsedSec.toFixed(3),
    };
  }

  /** Evaluates the character's 3D Center of Mass, heel-line margin, and seat support. */
  evaluateCenterOfMassAndSupport(
    host: PropAttachableCharacter & { root: THREE.Group },
    props: ReadonlyArray<InteractivePropInstance>,
  ): {
    comWorld: THREE.Vector3;
    charYaw: number;
    comSupportMarginM: number;
    anklesForwardOfHipsM: number;
    headForwardOfHipsM: number;
    hipWorldY: number;
    lowestFootY: number;
    isSeatSupported: boolean;
  } {
    host.root.updateMatrixWorld(true);
    const posScale = computeSomaPositionScale(host.contract);
    const s = 1 / posScale;

    let totalW = 0;
    _vComAccum.set(0, 0, 0);
    for (const [bName, weight] of COM_BONE_WEIGHTS) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      b.getWorldPosition(_vTmpJoint);
      _vComAccum.addScaledVector(_vTmpJoint, weight);
      totalW += weight;
    }

    const hipsBone = host.rig.boneByName.get('hips');
    if (hipsBone) {
      hipsBone.getWorldPosition(_vHipWorld);
      hipsBone.getWorldQuaternion(_qBodyWorld);
    } else {
      _vHipWorld.set(0, host.contract.measurements.inseamM, 0);
      _qBodyWorld.identity();
    }
    if (totalW > 1e-4) {
      _vComAccum.divideScalar(totalW);
    } else {
      _vComAccum.copy(_vHipWorld);
    }

    _vHandFwd.set(0, 0, 1).applyQuaternion(_qBodyWorld);
    const fwdLenXZ = Math.hypot(_vHandFwd.x, _vHandFwd.z);
    const fx = fwdLenXZ > 1e-4 ? _vHandFwd.x / fwdLenXZ : 0;
    const fz = fwdLenXZ > 1e-4 ? _vHandFwd.z / fwdLenXZ : 1;
    const charYaw = Math.atan2(fx, fz);

    const hipProj = _vHipWorld.x * fx + _vHipWorld.z * fz;
    const comProj = _vComAccum.x * fx + _vComAccum.z * fz;

    let headProj = hipProj;
    const headBone = host.rig.boneByName.get('head');
    if (headBone) {
      headBone.getWorldPosition(_vHeadWorld);
      headProj = _vHeadWorld.x * fx + _vHeadWorld.z * fz;
    }

    const footL = host.rig.boneByName.get('foot.L');
    const footR = host.rig.boneByName.get('foot.R');
    let minHeelProj = hipProj;
    let lowestFootY = Infinity;
    if (footL && footR) {
      footL.getWorldPosition(_vFootLWorld);
      footR.getWorldPosition(_vFootRWorld);
      minHeelProj = Math.min(
        _vFootLWorld.x * fx + _vFootLWorld.z * fz,
        _vFootRWorld.x * fx + _vFootRWorld.z * fz,
      );
      lowestFootY = Math.min(_vFootLWorld.y, _vFootRWorld.y) - 0.055 * s;
    } else {
      lowestFootY = Math.max(
        0,
        _vHipWorld.y - (host.contract.jointMap['hips']?.worldPos[1] ?? 0.9 * s),
      );
    }
    for (const tName of ['toe.L', 'toe.R'] as const) {
      const tb = host.rig.boneByName.get(tName);
      if (!tb) continue;
      tb.getWorldPosition(_vTmpJoint);
      lowestFootY = Math.min(lowestFootY, _vTmpJoint.y - 0.015 * s);
    }
    lowestFootY = Math.max(0, Number.isFinite(lowestFootY) ? lowestFootY : 0);

    // Check whether hips or center of mass sit over a chair/seat top collider.
    let isSeatSupported = false;
    for (const prop of props) {
      const ps = prop.scaleFactor;
      for (const box of prop.colliders) {
        if (!box.supportsTopSurface) continue;
        if (_vHipWorld.y < box.maxY - 0.14 * ps || _vHipWorld.y > box.maxY + 0.36 * ps) continue;
        const hipLoc = pointToPropLocalXZ(prop, _vHipWorld.x, _vHipWorld.z);
        const comLoc = pointToPropLocalXZ(prop, _vComAccum.x, _vComAccum.z);
        const padX = box.halfExtentsXZ[0] + 0.24 * ps;
        const padZ = box.halfExtentsXZ[1] + 0.24 * ps;
        const hipOver =
          Math.abs(hipLoc.lx - box.centerXZ[0]) <= padX &&
          Math.abs(hipLoc.lz - box.centerXZ[1]) <= padZ;
        const comOver =
          Math.abs(comLoc.lx - box.centerXZ[0]) <= padX &&
          Math.abs(comLoc.lz - box.centerXZ[1]) <= padZ;
        if (hipOver || comOver) {
          isSeatSupported = true;
          break;
        }
      }
      if (isSeatSupported) break;
    }

    return {
      comWorld: _vComAccum.clone(),
      charYaw,
      comSupportMarginM: comProj - minHeelProj,
      anklesForwardOfHipsM: minHeelProj - hipProj,
      headForwardOfHipsM: headProj - hipProj,
      hipWorldY: _vHipWorld.y,
      lowestFootY,
      isSeatSupported,
    };
  }

  /**
   * Simulates physical gravity balance: if a character attempts to sit "on air"
   * without an underlying seat collider (CoM behind heels), topples backward onto
   * their back and animates a full sit-up -> crouch -> stand-up recovery.
   */
  resolve(
    host: PropAttachableCharacter & { root: THREE.Group },
    props: ReadonlyArray<InteractivePropInstance>,
    dtSec: number,
  ): { resolvedRootXZ?: { x: number; z: number } } {
    const hipsBone = host.rig.boneByName.get('hips');
    if (!hipsBone || host.contract.bodyPlan === 'centaur') {
      const evalRes = this.evaluateCenterOfMassAndSupport(host, props);
      this.centerOfMassWorld = [
        +evalRes.comWorld.x.toFixed(3),
        +evalRes.comWorld.y.toFixed(3),
        +evalRes.comWorld.z.toFixed(3),
      ];
      this.comSupportMarginM = +evalRes.comSupportMarginM.toFixed(3);
      this.isSeatSupported = evalRes.isSeatSupported;
      return {};
    }

    const posScale = computeSomaPositionScale(host.contract);
    const s = 1 / posScale;
    const restHipY = host.contract.jointMap['hips']?.worldPos[1] ?? host.contract.measurements.inseamM;

    host.root.updateMatrixWorld(true);
    hipsBone.getWorldPosition(_vHipWorld);
    const poseDrivenExternally =
      !this.hasGravityOverrideStamp ||
      Math.abs(_vHipWorld.y - this.lastGravityHipY) > 0.015 * s ||
      Math.abs(hipsBone.quaternion.dot(this.lastGravityHipQuat)) < 0.9995;

    const metrics = this.evaluateCenterOfMassAndSupport(host, props);
    const isInputUnsupportedSit =
      metrics.hipWorldY < restHipY * 0.80 &&
      metrics.lowestFootY < 0.16 * s &&
      !metrics.isSeatSupported &&
      metrics.anklesForwardOfHipsM > 0.12 * s &&
      metrics.headForwardOfHipsM < 0.10 * s &&
      metrics.comSupportMarginM < -0.055 * s;

    if (
      metrics.isSeatSupported &&
      this.gravityPhase !== 'falling_backwards' &&
      this.gravityPhase !== 'supine_ground' &&
      this.gravityPhase !== 'getting_up'
    ) {
      if (metrics.hipWorldY < restHipY * 0.84) {
        this.gravityPhase = 'seat_supported';
        this.gravityPhaseElapsedSec = 0;
        this.hasGravityOverrideStamp = false;
      } else if (this.gravityPhase === 'seat_supported') {
        this.gravityPhase = 'balanced';
        this.hasGravityOverrideStamp = false;
      }
    } else if (this.gravityPhase === 'seat_supported') {
      if (isInputUnsupportedSit) {
        this.gravityPhase = 'falling_backwards';
        this.gravityFallCount += 1;
        this.gravityPhaseElapsedSec = 0;
        this.fallStartHipWorld.copy(_vHipWorld);
        this.fallYaw = metrics.charYaw;
        this.fallStartQuats.clear();
        for (const [bName, bone] of host.rig.boneByName) {
          this.fallStartQuats.set(bName, bone.quaternion.clone());
        }
      } else if (!metrics.isSeatSupported) {
        this.gravityPhase = 'balanced';
      }
    } else if (this.gravityPhase === 'balanced') {
      if (isInputUnsupportedSit) {
        this.gravityPhase = 'falling_backwards';
        this.gravityFallCount += 1;
        this.gravityPhaseElapsedSec = 0;
        this.fallStartHipWorld.copy(_vHipWorld);
        this.fallYaw = metrics.charYaw;
        this.fallStartQuats.clear();
        for (const [bName, bone] of host.rig.boneByName) {
          this.fallStartQuats.set(bName, bone.quaternion.clone());
        }
      }
    } else if (this.gravityPhase === 'recovered_standing') {
      if (metrics.isSeatSupported || (poseDrivenExternally && !isInputUnsupportedSit)) {
        this.gravityPhase =
          metrics.isSeatSupported && metrics.hipWorldY < restHipY * 0.84
            ? 'seat_supported'
            : 'balanced';
        this.gravityPhaseElapsedSec = 0;
        this.hasGravityOverrideStamp = false;
      }
    }

    const isRecovering =
      this.gravityPhase === 'falling_backwards' ||
      this.gravityPhase === 'supine_ground' ||
      this.gravityPhase === 'getting_up' ||
      this.gravityPhase === 'recovered_standing';

    if (!isRecovering) {
      this.centerOfMassWorld = [
        +metrics.comWorld.x.toFixed(3),
        +metrics.comWorld.y.toFixed(3),
        +metrics.comWorld.z.toFixed(3),
      ];
      this.comSupportMarginM = +metrics.comSupportMarginM.toFixed(3);
      this.isSeatSupported = metrics.isSeatSupported;
      return {};
    }

    if (dtSec > 0 && this.gravityPhase !== 'recovered_standing') {
      this.gravityPhaseElapsedSec += dtSec;
    }
    const t = this.gravityPhaseElapsedSec;

    if (t < 0.55) {
      this.gravityPhase = 'falling_backwards';
    } else if (t < 1.25) {
      this.gravityPhase = 'supine_ground';
    } else if (t < 2.85) {
      this.gravityPhase = 'getting_up';
    } else {
      this.gravityPhase = 'recovered_standing';
    }

    const fwdX = Math.sin(this.fallYaw);
    const fwdZ = Math.cos(this.fallYaw);

    let hipY = restHipY;
    let backDistM = 0;
    let bounceY = 0;
    let hipsRx = 0;
    let spineRx = 0;
    let chestRx = 0;
    let neckRx = 0;
    let headRx = 0;
    let thighRx = 0;
    let thighRz = 0.03;
    let shinRx = 0;
    let footRx = 0;
    let armRx = 0.08;
    let armRz = 0.14;
    let foreArmRx = -0.18;

    if (t < 0.55) {
      const u1 = smooth01(t / 0.55);
      const uGrav = Math.min(1, (t / 0.55) * (t / 0.55));
      hipY = lerpNum(this.fallStartHipWorld.y, 0.115 * s, uGrav);
      backDistM = 0.42 * s * u1;
      hipsRx = lerpNum(-0.12, -1.50, u1);
      spineRx = lerpNum(0.06, 0.22, u1);
      chestRx = lerpNum(0.08, 0.20, u1);
      neckRx = lerpNum(0.04, 0.36, u1);
      headRx = lerpNum(0.04, 0.18, u1);
      thighRx = lerpNum(-1.42, -0.65, u1);
      thighRz = lerpNum(0.05, 0.09, u1);
      shinRx = lerpNum(1.46, 0.85, u1);
      footRx = lerpNum(-0.04, -0.12, u1);
      armRx = lerpNum(-0.28, -0.85 + 0.60 * u1, u1);
      armRz = lerpNum(0.12, 0.42, u1);
      foreArmRx = lerpNum(-0.68, -0.55, u1);
    } else if (t < 1.25) {
      const u2 = Math.max(0, Math.min(1, (t - 0.55) / 0.70));
      bounceY = 0.04 * s * Math.exp(-6 * u2) * Math.abs(Math.sin(u2 * Math.PI * 2.5));
      hipY = 0.115 * s + bounceY;
      backDistM = 0.42 * s + 0.03 * s * smooth01(Math.min(1, u2 * 2));
      hipsRx = -1.52;
      spineRx = lerpNum(0.22, 0.12, smooth01(u2));
      chestRx = lerpNum(0.20, 0.10, smooth01(u2));
      neckRx = lerpNum(0.36, 0.28, smooth01(u2));
      headRx = lerpNum(0.18, 0.12, smooth01(u2));
      if (u2 < 0.45) {
        const k = smooth01(u2 / 0.45);
        thighRx = lerpNum(-0.65, -0.58, k);
        shinRx = lerpNum(0.85, 0.82, k);
        footRx = -0.12;
      } else {
        const k = smooth01((u2 - 0.45) / 0.55);
        thighRx = lerpNum(-0.58, -0.28, k);
        shinRx = lerpNum(0.82, 0.52, k);
        footRx = lerpNum(-0.12, -0.15, k);
      }
      thighRz = 0.09;
      armRx = lerpNum(-0.25, 0.18, smooth01(Math.min(1, u2 * 2.2)));
      armRz = lerpNum(0.42, 0.52, smooth01(u2));
      foreArmRx = lerpNum(-0.55, -0.22, smooth01(u2));
    } else if (t < 1.72) {
      // Sub-phase 3A: Sit-up crunch, hands bracing on ground beside hips & knee tuck.
      const u3a = smooth01((t - 1.25) / 0.47);
      hipY = lerpNum(0.115 * s, 0.13 * s, u3a);
      backDistM = 0.45 * s;
      hipsRx = lerpNum(-1.52, -0.35, u3a);
      spineRx = lerpNum(0.12, 0.34, u3a);
      chestRx = lerpNum(0.10, 0.26, u3a);
      neckRx = lerpNum(0.28, 0.12, u3a);
      headRx = lerpNum(0.12, 0.04, u3a);
      thighRx = lerpNum(-0.28, -1.15, u3a);
      thighRz = lerpNum(0.09, 0.08, u3a);
      shinRx = lerpNum(0.52, 1.88, u3a);
      footRx = lerpNum(-0.15, -0.52, u3a);
      armRx = lerpNum(0.18, 0.52, u3a);
      armRz = lerpNum(0.52, 0.26, u3a);
      foreArmRx = lerpNum(-0.22, -0.70, u3a);
    } else if (t < 2.20) {
      // Sub-phase 3B: Push off hands and shift CoM forward over feet into deep crouch.
      const u3b = smooth01((t - 1.72) / 0.48);
      hipY = lerpNum(0.13 * s, restHipY * 0.62, u3b);
      backDistM = lerpNum(0.45 * s, 0.16 * s, u3b);
      hipsRx = lerpNum(-0.35, 0.28, u3b);
      spineRx = lerpNum(0.34, 0.22, u3b);
      chestRx = lerpNum(0.26, 0.16, u3b);
      neckRx = lerpNum(0.12, -0.22, u3b);
      headRx = lerpNum(0.04, -0.18, u3b);
      thighRx = lerpNum(-1.15, -1.08, u3b);
      thighRz = 0.07;
      shinRx = lerpNum(1.88, 1.48, u3b);
      footRx = lerpNum(-0.52, -0.40, u3b);
      armRx = lerpNum(0.52, -0.35, u3b);
      armRz = lerpNum(0.26, 0.18, u3b);
      foreArmRx = lerpNum(-0.70, -0.82, u3b);
    } else if (t < 2.85) {
      // Sub-phase 3C: Smooth stand-up extension to upright balanced stance.
      const u3c = smooth01((t - 2.20) / 0.65);
      hipY = lerpNum(restHipY * 0.62, restHipY, u3c);
      backDistM = lerpNum(0.16 * s, 0.08 * s, u3c);
      hipsRx = lerpNum(0.28, 0.02, u3c);
      spineRx = lerpNum(0.22, 0.02, u3c);
      chestRx = lerpNum(0.16, 0.02, u3c);
      neckRx = lerpNum(-0.22, -0.02, u3c);
      headRx = lerpNum(-0.18, -0.02, u3c);
      thighRx = lerpNum(-1.08, -0.04, u3c);
      thighRz = lerpNum(0.07, 0.03, u3c);
      shinRx = lerpNum(1.48, 0.06, u3c);
      footRx = lerpNum(-0.40, -0.02, u3c);
      armRx = lerpNum(-0.35, 0.08, u3c);
      armRz = lerpNum(0.18, 0.14, u3c);
      foreArmRx = lerpNum(-0.82, -0.22, u3c);
    } else {
      // Phase 4: Hold upright recovered stance while unsupported-sit clip stays active.
      const sway = Math.sin((t - 2.85) * 1.8) * 0.012;
      hipY = restHipY;
      backDistM = 0.08 * s;
      hipsRx = 0.02;
      spineRx = 0.02 + sway;
      chestRx = 0.02 + sway * 0.6;
      neckRx = -0.02;
      headRx = -0.02;
      thighRx = -0.04;
      thighRz = 0.03;
      shinRx = 0.06;
      footRx = -0.02;
      armRx = 0.08;
      armRz = 0.14;
      foreArmRx = -0.22;
    }

    const targetHipWorldX = this.fallStartHipWorld.x - fwdX * backDistM;
    const targetHipWorldZ = this.fallStartHipWorld.z - fwdZ * backDistM;
    _vTargetWorld.set(targetHipWorldX, hipY, targetHipWorldZ);
    if (hipsBone.parent) {
      hipsBone.parent.worldToLocal(_vTargetWorld);
    }
    hipsBone.position.copy(_vTargetWorld);

    _qFallYaw.setFromAxisAngle(_vYAxis, this.fallYaw);
    _eulerFall.set(hipsRx, 0, 0, 'XYZ');
    _qFallTarget.setFromEuler(_eulerFall);
    _qBodyWorld.multiplyQuaternions(_qFallYaw, _qFallTarget);
    if (hipsBone.parent) {
      hipsBone.parent.getWorldQuaternion(_qLimbParent);
      _qBodyWorld.premultiply(_qLimbParent.invert()).normalize();
    }
    const blendIn = smooth01(t / 0.12);
    const startHipsQ = this.fallStartQuats.get('hips');
    if (t < 0.12 && startHipsQ) {
      hipsBone.quaternion.slerpQuaternions(startHipsQ, _qBodyWorld, blendIn).normalize();
    } else {
      hipsBone.quaternion.copy(_qBodyWorld);
    }

    const jointTargets: ReadonlyArray<readonly [string, number, number]> = [
      ['spine', spineRx, 0],
      ['chest', chestRx, 0],
      ['neck', neckRx, 0],
      ['head', headRx, 0],
      ['thigh.L', thighRx, thighRz],
      ['thigh.R', thighRx, -thighRz],
      ['shin.L', shinRx, 0],
      ['shin.R', shinRx, 0],
      ['foot.L', footRx, 0],
      ['foot.R', footRx, 0],
      ['upperArm.L', armRx, armRz],
      ['upperArm.R', armRx, -armRz],
      ['foreArm.L', foreArmRx, 0],
      ['foreArm.R', foreArmRx, 0],
    ];

    for (const [bName, rx, rz] of jointTargets) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      _eulerFall.set(rx, 0, rz, 'XYZ');
      _qFallTarget.setFromEuler(_eulerFall);
      const q0 = this.fallStartQuats.get(bName);
      if (t < 0.12 && q0) {
        b.quaternion.slerpQuaternions(q0, _qFallTarget, blendIn).normalize();
      } else {
        b.quaternion.copy(_qFallTarget);
      }
    }

    // Two-sided floor clearance pass so backs/heads/limbs never sink under y = 0 or hover supine.
    host.root.updateMatrixWorld(true);
    let minClear = Infinity;
    for (const [bName, radius] of SUPINE_FLOOR_BONE_RADII) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      b.getWorldPosition(_vTmpJoint);
      minClear = Math.min(minClear, _vTmpJoint.y - radius * s);
    }
    // Also keep every distal/peripheral bone (especially articulated fingers & fingertips)
    // strictly above the ground plane so relaxed or curled hands never sink below y = 0.
    for (const [bName, b] of host.rig.boneByName) {
      b.getWorldPosition(_vTmpJoint);
      const minRadius = bName.startsWith('finger') ? 0.008 : 0.004;
      minClear = Math.min(minClear, _vTmpJoint.y - minRadius * s);
    }
    if (Number.isFinite(minClear)) {
      let yAdjust = 0;
      if (minClear < 0) {
        yAdjust = -minClear;
      } else if (this.gravityPhase === 'supine_ground' && minClear > bounceY + 0.015 * s) {
        yAdjust = -(minClear - bounceY);
      }
      if (Math.abs(yAdjust) > 1e-5) {
        hipsBone.getWorldPosition(_vHipWorld);
        _vTargetWorld.set(_vHipWorld.x, _vHipWorld.y + yAdjust, _vHipWorld.z);
        if (hipsBone.parent) {
          hipsBone.parent.worldToLocal(_vTargetWorld);
        }
        hipsBone.position.copy(_vTargetWorld);
      }
    }

    host.root.updateMatrixWorld(true);
    hipsBone.getWorldPosition(_vHipWorld);
    this.hasGravityOverrideStamp = true;
    this.lastGravityHipY = _vHipWorld.y;
    this.lastGravityHipQuat.copy(hipsBone.quaternion);
    const resolvedRootXZ = {
      x: _vHipWorld.x - (host.contract.jointMap['hips']?.worldPos[0] ?? 0),
      z: _vHipWorld.z - (host.contract.jointMap['hips']?.worldPos[2] ?? 0),
    };
    host.rig.skeleton?.update();

    const postMetrics = this.evaluateCenterOfMassAndSupport(host, props);
    this.centerOfMassWorld = [
      +postMetrics.comWorld.x.toFixed(3),
      +postMetrics.comWorld.y.toFixed(3),
      +postMetrics.comWorld.z.toFixed(3),
    ];
    this.comSupportMarginM = +postMetrics.comSupportMarginM.toFixed(3);
    this.isSeatSupported = postMetrics.isSeatSupported;
    return { resolvedRootXZ };
  }
}
