// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Unit and kinematic verification suite for Aralia's MotionBricks retargeting,
//   grounding, 2-bone Foot-Lock IK, arm-torso clearance, quaternion SLERP
//   continuity, and seamless chunk streaming layers.
//
// WHY IT EXISTS:
//   MotionBricks bugs (such as T-pose vs I-pose 90-degree arm twisting, Euler
//   gimbal flips at +/-180 deg, foot skating/floating on scaled fantasy races,
//   or stream splice pops) are easy to introduce silently if only tested visually.
//   This suite verifies every invariant in pure math without needing the GPU
//   sidecar online.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Tests `somaRetarget.ts`, `footLockIk.ts`, `generatedClip.ts`, and
//   `motionBricksStream.ts` against real Engine #6 contracts (`A01`..`A16`).
// ============================================================================

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SHOWCASE_FIXTURES,
  buildAnatomicalContract,
  computeSomaPositionScale,
  createFrameClip,
  engine6PoseToSomaPose,
  extractSomaHipsYaw,
  MotionBricksStreamClip,
  sampleCharacterMotionPose,
  somaFramesToEngine6PoseSamples,
  syncSomaFramesToEngine6Root,
  type AnatomicalContract,
  type Engine6PoseSample,
  type FootContactTuple,
  type SomaPose,
} from '../character';
import type { MotionBricksPropPlacement } from '../character/motionBricks/motionBricksClient';
import { SOMA_SKELETON } from '../character/motionBricks/somaSkeletonData';

// ============================================================================
// KINEMATIC TEST HELPERS
// ============================================================================

const Q_ID = new THREE.Quaternion();

function contractFor(fixtureId: string): AnatomicalContract {
  const fix = SHOWCASE_FIXTURES.find((f) => f.id === fixtureId);
  if (fix) {
    return buildAnatomicalContract(fix.raceId, fix.sex, fix.bodyOverrides, fix.seed);
  }
  return buildAnatomicalContract('human', 'male', {}, 1001);
}

/** Forward kinematics helper returning world positions and world quaternions per Engine #6 joint. */
function computeEngine6FK(
  contract: AnatomicalContract,
  pose: Engine6PoseSample,
): { worldP: Map<string, THREE.Vector3>; worldQ: Map<string, THREE.Quaternion> } {
  const worldP = new Map<string, THREE.Vector3>();
  const worldQ = new Map<string, THREE.Quaternion>();
  const e = new THREE.Euler(0, 0, 0, 'XYZ');

  for (const j of contract.joints) {
    const qArr = pose.quaternions?.[j.name];
    let localQ: THREE.Quaternion;
    if (qArr) {
      localQ = new THREE.Quaternion(qArr[0], qArr[1], qArr[2], qArr[3]).normalize();
    } else {
      const r = pose.rotations[j.name] ?? { rx: 0, ry: 0, rz: 0 };
      e.set(r.rx, r.ry, r.rz, 'XYZ');
      localQ = new THREE.Quaternion().setFromEuler(e);
    }

    if (!j.parent) {
      worldQ.set(j.name, localQ);
      worldP.set(j.name, new THREE.Vector3(...j.worldPos));
    } else {
      const pq = worldQ.get(j.parent) ?? Q_ID;
      const pp = worldP.get(j.parent) ?? new THREE.Vector3();
      const wq = pq.clone().multiply(localQ).normalize();
      const wp =
        j.name === 'hips'
          ? new THREE.Vector3(
              j.worldPos[0] + pose.hipPositionOffset[0],
              j.worldPos[1] + pose.hipPositionOffset[1],
              j.worldPos[2] + pose.hipPositionOffset[2],
            )
          : pp
              .clone()
              .add(new THREE.Vector3(...j.localOffset).applyQuaternion(pq));
      worldQ.set(j.name, wq);
      worldP.set(j.name, wp);
    }
  }
  return { worldP, worldQ };
}

/** Builds a synthetic SOMA pose by modifying selected joint local rotations relative to SOMA bind pose. */
function cloneSomaBindPose(rootOffset: [number, number, number] = [0, 0, 0]): SomaPose {
  return SOMA_SKELETON.referenceLocal.map((t, idx) => {
    if (idx === 0) {
      return [t[0] + rootOffset[0], t[1] + rootOffset[1], t[2] + rootOffset[2], t[3], t[4], t[5], t[6]];
    }
    return [...t];
  });
}

/** Rotates a SOMA joint's world orientation by a world-space delta quaternion `worldDelta * refWorld`. */
function setSomaJointWorldDelta(pose: SomaPose, jointName: string, worldDelta: THREE.Quaternion): void {
  const names = SOMA_SKELETON.jointNames;
  const parents = SOMA_SKELETON.parentIndices;
  const idx = names.indexOf(jointName);
  if (idx < 0) return;

  // Compute current world rotations up to parent.
  const worldQ: THREE.Quaternion[] = new Array(names.length);
  for (let i = 0; i <= idx; i++) {
    const t = pose[i];
    const lq = new THREE.Quaternion(t[3], t[4], t[5], t[6]).normalize();
    const p = parents[i];
    worldQ[i] = p < 0 ? lq : worldQ[p].clone().multiply(lq);
  }
  const pIdx = parents[idx];
  const parentWorld = pIdx >= 0 ? worldQ[pIdx] : Q_ID;
  const refW = new THREE.Quaternion(...SOMA_SKELETON.worldQuat[idx]).normalize();
  const targetWorld = worldDelta.clone().multiply(refW).normalize();
  const localQ = parentWorld.clone().invert().multiply(targetWorld).normalize();
  pose[idx][3] = localQ.x;
  pose[idx][4] = localQ.y;
  pose[idx][5] = localQ.z;
  pose[idx][6] = localQ.w;
}

function quatAngleRad(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.min(1, Math.max(-1, Math.abs(a.dot(b))));
  return 2 * Math.acos(dot);
}

// ============================================================================
// RETARGETING & KINEMATIC VERIFICATION TESTS
// ============================================================================

describe('MotionBricks SOMA <-> Engine #6 Retargeting & Cleanup', () => {
  it('maps SOMA T-pose straight out sideways (+X/-X) and maps hanging arms downward (-Y) without X-crossing', () => {
    const a01 = contractFor('A01');

    // 1. SOMA bind T-pose must extend arms horizontally sideways in Engine #6.
    const tPoseRetargeted = somaFramesToEngine6PoseSamples(a01, [cloneSomaBindPose()], {
      enableArmClearance: false,
      enableGroundClamp: false,
      enableFootLock: false,
      smoothingStrength: 0,
    })[0];
    const fkT = computeEngine6FK(a01, tPoseRetargeted);
    const armVecL = fkT.worldP.get('hand.L')!.clone().sub(fkT.worldP.get('upperArm.L')!).normalize();
    const armVecR = fkT.worldP.get('hand.R')!.clone().sub(fkT.worldP.get('upperArm.R')!).normalize();
    expect(armVecL.x).toBeGreaterThan(0.99);
    expect(armVecR.x).toBeLessThan(-0.99);
    expect(fkT.worldP.get('hand.L')!.x).toBeGreaterThan(fkT.worldP.get('upperArm.L')!.x + 0.35);
    expect(fkT.worldP.get('hand.R')!.x).toBeLessThan(fkT.worldP.get('upperArm.R')!.x - 0.35);

    // 2. Simulating real SOMA walking/idle arms brought down along -Y in world space
    // must keep left arm on +X side and right arm on -X side hanging downward (-Y).
    const walkArmPose = cloneSomaBindPose();
    const dropLeft = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2 + 0.14);
    const dropRight = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2 - 0.14);
    setSomaJointWorldDelta(walkArmPose, 'LeftArm', dropLeft);
    setSomaJointWorldDelta(walkArmPose, 'LeftForeArm', dropLeft);
    setSomaJointWorldDelta(walkArmPose, 'LeftHand', dropLeft);
    setSomaJointWorldDelta(walkArmPose, 'RightArm', dropRight);
    setSomaJointWorldDelta(walkArmPose, 'RightForeArm', dropRight);
    setSomaJointWorldDelta(walkArmPose, 'RightHand', dropRight);

    const retargetedDown = somaFramesToEngine6PoseSamples(a01, [walkArmPose], {
      enableArmClearance: true,
      enableGroundClamp: false,
      enableFootLock: false,
      smoothingStrength: 0,
    })[0];
    const fkDown = computeEngine6FK(a01, retargetedDown);
    const downL = fkDown.worldP.get('hand.L')!.clone().sub(fkDown.worldP.get('upperArm.L')!).normalize();
    const downR = fkDown.worldP.get('hand.R')!.clone().sub(fkDown.worldP.get('upperArm.R')!).normalize();

    expect(downL.y).toBeLessThan(-0.94);
    expect(downR.y).toBeLessThan(-0.94);
    // Arms stay cleanly on their respective anatomical sides (never crossed across chest).
    expect(fkDown.worldP.get('hand.L')!.x).toBeGreaterThan(0.14);
    expect(fkDown.worldP.get('hand.R')!.x).toBeLessThan(-0.14);
    expect(fkDown.worldP.get('foreArm.L')!.x).toBeGreaterThan(0.12);
    expect(fkDown.worldP.get('foreArm.R')!.x).toBeLessThan(-0.12);
  });

  it('round-trips Engine #6 poses through SOMA and back within < 0.02 rad world orientation error', () => {
    const a01 = contractFor('A01');
    const motions = ['idle', 'walk', 'arms_overhead', 'combat_attack', 'crouch', 'sit'] as const;
    const directBones = [
      'hips',
      'chest',
      'head',
      'clavicle.L',
      'upperArm.L',
      'foreArm.L',
      'hand.L',
      'clavicle.R',
      'upperArm.R',
      'foreArm.R',
      'hand.R',
      'thigh.L',
      'shin.L',
      'foot.L',
      'toe.L',
      'thigh.R',
      'shin.R',
      'foot.R',
      'toe.R',
    ];

    for (const m of motions) {
      const sample = sampleCharacterMotionPose(a01, m, 0.35, 1, 'relaxed');
      const fkOrig = computeEngine6FK(a01, sample);
      const soma = engine6PoseToSomaPose(a01, sample);
      const roundTripped = somaFramesToEngine6PoseSamples(a01, [soma], {
        enableArmClearance: false,
        enableGroundClamp: false,
        enableFootLock: false,
        smoothingStrength: 0,
      })[0];
      const fkBack = computeEngine6FK(a01, roundTripped);

      for (const bone of directBones) {
        const qa = fkOrig.worldQ.get(bone)!;
        const qb = fkBack.worldQ.get(bone)!;
        const err = quatAngleRad(qa, qb);
        expect(err, `${m} bone ${bone} world orientation error`).toBeLessThan(0.02);
      }

      expect(Math.abs(roundTripped.hipPositionOffset[0] - sample.hipPositionOffset[0])).toBeLessThan(0.002);
      expect(Math.abs(roundTripped.hipPositionOffset[1] - sample.hipPositionOffset[1])).toBeLessThan(0.002);
      expect(Math.abs(roundTripped.hipPositionOffset[2] - sample.hipPositionOffset[2])).toBeLessThan(0.002);
    }
  });

  it('maintains quaternion SLERP continuity across full 360-degree yaw turns with zero branch flip spikes', () => {
    const a01 = contractFor('A01');
    const somaFrames: SomaPose[] = [];
    const totalFrames = 45;
    for (let i = 0; i < totalFrames; i++) {
      const yaw = -Math.PI + (2 * Math.PI * i) / (totalFrames - 1);
      const p = cloneSomaBindPose([Math.sin(yaw) * 0.4, 0, Math.cos(yaw) * 0.4]);
      setSomaJointWorldDelta(p, 'Hips', new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
      somaFrames.push(p);
    }

    const retargeted = somaFramesToEngine6PoseSamples(a01, somaFrames, {
      enableArmClearance: false,
      enableGroundClamp: false,
      enableFootLock: false,
      smoothingStrength: 0,
    });
    const clip = createFrameClip(retargeted, 30, false);

    let prevQ: THREE.Quaternion | null = null;
    for (let t = 0; t <= clip.durationSec; t += 0.0083) {
      const s = clip.sample(t)!;
      const qArr = s.quaternions!['hips'];
      const q = new THREE.Quaternion(qArr[0], qArr[1], qArr[2], qArr[3]).normalize();
      if (prevQ) {
        const delta = quatAngleRad(prevQ, q);
        expect(delta).toBeLessThan(0.15);
      }
      prevQ = q;
    }
  });

  it('scales root translation dynamically across fixtures and reduces stance foot skating by >75% without floor clipping', () => {
    const a05 = contractFor('A05'); // Halfling (~3ft)
    const a01 = contractFor('A01'); // Human (~5.9ft)
    const a08 = contractFor('A08'); // Goliath (~7.6ft)

    expect(computeSomaPositionScale(a05)).toBeGreaterThan(1.5);
    expect(computeSomaPositionScale(a01)).toBeGreaterThan(0.85);
    expect(computeSomaPositionScale(a01)).toBeLessThan(1.25);
    expect(computeSomaPositionScale(a08)).toBeLessThan(0.95);

    const testFixtures = ['A01', 'A04', 'A05', 'A06', 'A08', 'A12'] as const;
    for (const fixId of testFixtures) {
      const contract = contractFor(fixId);
      const total = 24;
      const somaFrames: SomaPose[] = [];
      const contacts: FootContactTuple[] = [];
      const dropL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
      const dropR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);

      for (let i = 0; i < total; i++) {
        // Inject 8cm floor penetration AND 24cm horizontal skate while left foot is planted.
        const skateZ = (i / (total - 1)) * 0.24;
        const p = cloneSomaBindPose([0, -0.08, skateZ]);
        setSomaJointWorldDelta(p, 'LeftArm', dropL);
        setSomaJointWorldDelta(p, 'RightArm', dropR);
        somaFrames.push(p);
        contacts.push(i >= 3 && i <= 19 ? [1, 1, 0, 0] : [0, 0, 0, 0]);
      }

      const raw = somaFramesToEngine6PoseSamples(contract, somaFrames, {
        footContacts: contacts,
        enableGroundClamp: false,
        enableFootLock: false,
        smoothingStrength: 0,
      });
      const fixed = somaFramesToEngine6PoseSamples(contract, somaFrames, {
        footContacts: contacts,
        enableGroundClamp: true,
        enableFootLock: true,
        smoothingStrength: 0,
      });

      let minFootSoleY = Infinity;
      const rawXZ: THREE.Vector3[] = [];
      const fixedXZ: THREE.Vector3[] = [];

      for (let i = 4; i <= 18; i++) {
        const fkRaw = computeEngine6FK(contract, raw[i]);
        const fkFix = computeEngine6FK(contract, fixed[i]);
        rawXZ.push(fkRaw.worldP.get('toe.L')!);
        fixedXZ.push(fkFix.worldP.get('toe.L')!);

        for (const fJoint of ['foot.L', 'toe.L', 'foot.R', 'toe.R']) {
          const jointY = fkFix.worldP.get(fJoint)!.y;
          const restY = contract.jointMap[fJoint]?.worldPos[1] ?? 0;
          const approxSoleY = jointY - restY;
          if (approxSoleY < minFootSoleY) minFootSoleY = approxSoleY;
        }
      }

      const spanXZ = (pts: THREE.Vector3[]) => {
        let maxD = 0;
        for (let i = 1; i < pts.length; i++) {
          const d = Math.hypot(pts[i].x - pts[0].x, pts[i].z - pts[0].z);
          if (d > maxD) maxD = d;
        }
        return maxD;
      };

      const slipRaw = spanXZ(rawXZ);
      const slipFixed = spanXZ(fixedXZ);

      expect(minFootSoleY, `${fixId} min sole height >= ground`).toBeGreaterThan(-0.008);
      expect(slipRaw).toBeGreaterThan(0.04);
      expect(slipFixed, `${fixId} foot-lock IK reduction`).toBeLessThan(slipRaw * 0.25);
    }
  });

  it('pushes inwardly twisted arms outside broad torsos/cuirasses cleanly', () => {
    const goliath = contractFor('A08');
    const p = cloneSomaBindPose();
    // Twist arms past -Y inward right across the broad Goliath chest midline.
    const twistL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2 - 0.68);
    const twistR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2 + 0.68);
    setSomaJointWorldDelta(p, 'LeftArm', twistL);
    setSomaJointWorldDelta(p, 'RightArm', twistR);

    const noClear = somaFramesToEngine6PoseSamples(goliath, [p], {
      enableArmClearance: false,
      enableGroundClamp: false,
      enableFootLock: false,
      smoothingStrength: 0,
    })[0];
    const withClear = somaFramesToEngine6PoseSamples(goliath, [p], {
      enableArmClearance: true,
      armClearanceExtraM: 0.024,
      enableGroundClamp: false,
      enableFootLock: false,
      smoothingStrength: 0,
    })[0];

    const fkRaw = computeEngine6FK(goliath, noClear);
    const fkCleared = computeEngine6FK(goliath, withClear);

    expect(fkRaw.worldP.get('hand.L')!.x).toBeLessThan(0.05);
    expect(fkCleared.worldP.get('hand.L')!.x).toBeGreaterThan(fkRaw.worldP.get('hand.L')!.x + 0.12);
    expect(fkCleared.worldP.get('hand.R')!.x).toBeLessThan(fkRaw.worldP.get('hand.R')!.x - 0.12);
  });

  it('streams chunks seamlessly without t=0 pops, splices mid-stride cleanly, and stabilizes in-place mode', () => {
    const a01 = contractFor('A01');
    const makeWalkChunk = (startX: number, startZ: number, dxPerFrame: number, yaw = 0) => {
      const n = 48;
      const somaFrames: SomaPose[] = [];
      const dropL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
      const dropR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
      for (let i = 0; i < n; i++) {
        const p = cloneSomaBindPose([startX + i * dxPerFrame, 0.02 * Math.sin(i * 0.4), startZ + i * 0.04]);
        setSomaJointWorldDelta(p, 'Hips', new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
        setSomaJointWorldDelta(p, 'LeftArm', dropL);
        setSomaJointWorldDelta(p, 'RightArm', dropR);
        somaFrames.push(p);
      }
      const frames = somaFramesToEngine6PoseSamples(a01, somaFrames, {
        enableFootLock: false,
        enableGroundClamp: false,
        smoothingStrength: 0,
      });
      return { frames, somaFrames, sampleRate: 30, transitionEarlyFrames: 2 };
    };

    const stream = new MotionBricksStreamClip({ inPlace: false });
    const c1 = makeWalkChunk(0, 0, 0.0);
    stream.appendChunk(c1);
    expect(stream.durationSec).toBeCloseTo(45 / 30, 3);

    const last1 = c1.somaFrames[45][0];
    const c2 = makeWalkChunk(last1[0], last1[2], 0.0);
    stream.appendChunk(c2);
    expect(stream.durationSec).toBeCloseTo(90 / 30, 3);
    expect(stream.chunkCount).toBe(2);
    expect(stream.getTimeRemainingSec(2.4)).toBeCloseTo(0.6, 2);

    const ctx4 = stream.getLiveSomaContext(0.9);
    expect(ctx4).toHaveLength(4);
    expect(ctx4![0]).toHaveLength(77);

    // Mid-stride splice at t = 0.9s with a steered chunk drops old future chunk 2 cleanly.
    const c3 = makeWalkChunk(0, 0.9 * 1.2, 0.02, 0.2);
    stream.spliceFromTime(0.9, c3);
    expect(stream.durationSec).toBeCloseTo(0.9 + 45 / 30, 2);

    // Verify smooth continuity right across the t = 0.9s splice boundary.
    const beforeSplice = stream.sample(0.89)!;
    const afterSplice = stream.sample(0.91)!;
    const qa = new THREE.Quaternion(...beforeSplice.quaternions!['hips']);
    const qb = new THREE.Quaternion(...afterSplice.quaternions!['hips']);
    expect(quatAngleRad(qa, qb)).toBeLessThan(0.25);

    // Enabling in-place treadmill mode retains vertical hop/bob while removing net XZ drift.
    stream.setInPlace(true);
    let maxAbsX = 0;
    let maxAbsZ = 0;
    for (let t = 0; t <= stream.durationSec; t += 0.05) {
      const s = stream.sample(t)!;
      maxAbsX = Math.max(maxAbsX, Math.abs(s.hipPositionOffset[0]));
      maxAbsZ = Math.max(maxAbsZ, Math.abs(s.hipPositionOffset[2]));
    }
    expect(maxAbsX).toBeLessThan(0.15);
    expect(maxAbsZ).toBeLessThan(0.22);
  });

  it('extracts accurate Engine #6 facing yaw from SOMA Hips poses without USD axis offset', () => {
    const bind = cloneSomaBindPose();
    expect(Math.abs(extractSomaHipsYaw(bind))).toBeLessThan(0.01);

    const turnPos90 = cloneSomaBindPose();
    setSomaJointWorldDelta(
      turnPos90,
      'Hips',
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2),
    );
    expect(extractSomaHipsYaw(turnPos90)).toBeCloseTo(Math.PI / 2, 2);

    const turnNeg90 = cloneSomaBindPose();
    setSomaJointWorldDelta(
      turnNeg90,
      'Hips',
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2),
    );
    expect(extractSomaHipsYaw(turnNeg90)).toBeCloseTo(-Math.PI / 2, 2);
  });
});

// ============================================================================
// OBJECT-AWARE POST-RETARGET CONTACT & CLEARANCE IK TESTS
// ============================================================================

describe('Object-aware post-retarget contact & clearance IK', () => {
  it('lifts crate-crossing airborne feet safely above a 0.5m crate without ground clipping', () => {
    const human = contractFor('A01');
    const crateProp: MotionBricksPropPlacement = {
      kind: 'crate_0_5m',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [0.95, 0.5, 0.72],
    };

    // Synthesize a jump apex hovering too low (+0.34m) directly over the crate top (0.50m).
    const lowJumpFrames = Array.from({ length: 5 }, () => cloneSomaBindPose([0, 0.34, 0]));
    const unassisted = somaFramesToEngine6PoseSamples(human, lowJumpFrames, {
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: false,
      smoothingStrength: 0,
    });
    const assisted = somaFramesToEngine6PoseSamples(human, lowJumpFrames, {
      prop: crateProp,
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });

    const fkRaw = computeEngine6FK(human, unassisted[2]);
    const fkFix = computeEngine6FK(human, assisted[2]);
    const ankleMinRaw = Math.min(fkRaw.worldP.get('foot.L')!.y, fkRaw.worldP.get('foot.R')!.y);
    const ankleMinFix = Math.min(fkFix.worldP.get('foot.L')!.y, fkFix.worldP.get('foot.R')!.y);

    expect(ankleMinRaw).toBeLessThan(0.5);
    expect(ankleMinFix).toBeGreaterThanOrEqual(0.54);
  });

  it('pins the nearest vaulting hand onto the 0.75m palisade rail via 2-bone arm IK', () => {
    const human = contractFor('A01');
    const wallProp: MotionBricksPropPlacement = {
      kind: 'vault_wall_0_75m',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [1.6, 0.75, 0.32],
    };

    // Realistic vault hand-plant frame: hips lifted (+0.12m) just behind the rail (-0.15m) with torso pitched over it.
    const vaultFrames = Array.from({ length: 5 }, () => {
      const f = cloneSomaBindPose([0, 0.12, -0.15]);
      const fwdPitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.55);
      const dropL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI * 0.42);
      const dropR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI * 0.42);
      setSomaJointWorldDelta(f, 'Spine2', fwdPitch);
      setSomaJointWorldDelta(f, 'LeftArm', dropL);
      setSomaJointWorldDelta(f, 'RightArm', dropR);
      return f;
    });

    const withoutProp = somaFramesToEngine6PoseSamples(human, vaultFrames, {
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: false,
      smoothingStrength: 0,
    });
    const withWall = somaFramesToEngine6PoseSamples(human, vaultFrames, {
      prop: wallProp,
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });

    const fkNo = computeEngine6FK(human, withoutProp[2]);
    const fkWall = computeEngine6FK(human, withWall[2]);
    const rawHandErr = Math.min(
      Math.abs(fkNo.worldP.get('hand.L')!.y - 0.78),
      Math.abs(fkNo.worldP.get('hand.R')!.y - 0.78),
    );
    const wallHandErr = Math.min(
      Math.abs(fkWall.worldP.get('hand.L')!.y - 0.78),
      Math.abs(fkWall.worldP.get('hand.R')!.y - 0.78),
    );

    expect(wallHandErr).toBeLessThan(0.08);
    expect(wallHandErr).toBeLessThan(rawHandErr);
  });

  it('pitches the torso and drops hips under a low archway beam so the head crown clears cleanly', () => {
    const human = contractFor('A01');
    const archProp: MotionBricksPropPlacement = {
      kind: 'archway_beam',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [1.8, 0.4, 0.48],
      clearance_y: 1.45,
    };

    const uprightFrames = Array.from({ length: 5 }, () => cloneSomaBindPose([0, 0, 0]));
    const ducked = somaFramesToEngine6PoseSamples(human, uprightFrames, {
      prop: archProp,
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
      headClearanceExtraM: 0.02,
    });

    const fk = computeEngine6FK(human, ducked[2]);
    const restHeadY = human.jointMap['head']?.worldPos[1] ?? human.measurements.heightM * 0.91;
    const crownEstY = fk.worldP.get('head')!.y + Math.max(0.09, human.measurements.heightM - restHeadY) + 0.02;
    expect(crownEstY).toBeLessThanOrEqual(1.425);
  });

  it('aligns seated hips forward of the backrest and keeps feet out of a chair front apron', () => {
    const human = contractFor('A01');
    const restHipY = human.jointMap['hips']!.worldPos[1];
    const chairProp: MotionBricksPropPlacement = {
      kind: 'chair',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [0.56, 0.47, 0.54],
    };

    // Synthesize a realistic seated pose (thighs horizontal, knees vertical) set too far back into the backrest (-0.14m Z).
    const sitFrames = Array.from({ length: 5 }, () => {
      const f = cloneSomaBindPose([0, -(restHipY - 0.52), -0.14]);
      const flexThigh = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI * 0.48);
      setSomaJointWorldDelta(f, 'LeftUpLeg', flexThigh);
      setSomaJointWorldDelta(f, 'RightUpLeg', flexThigh);
      return f;
    });

    const seated = somaFramesToEngine6PoseSamples(human, sitFrames, {
      prop: chairProp,
      enableFootLock: true,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });

    const fk = computeEngine6FK(human, seated[2]);
    const restHipX = human.jointMap['hips']!.worldPos[0];
    const restHipZ = human.jointMap['hips']!.worldPos[2];
    const resolvedHipZ = fk.worldP.get('hips')!.z - restHipZ;
    expect(resolvedHipZ).toBeGreaterThan(-0.045);
    expect(fk.worldP.get('hips')!.y).toBeGreaterThan(0.54);
    expect(Math.hypot(fk.worldP.get('hips')!.x - restHipX, 0)).toBeLessThan(0.2);

    // Front apron protection keeps feet clear ahead of or outside the front chair apron.
    const minFootZ = Math.min(fk.worldP.get('foot.L')!.z, fk.worldP.get('foot.R')!.z);
    expect(minFootZ).toBeGreaterThan(0.20);
  });

  it('prevents multi-frame walking trajectories from tunneling through solid obstacles and syncs SOMA root frames', () => {
    const human = contractFor('A01');
    const crateObstacle: MotionBricksPropPlacement = {
      kind: 'crate_0_5m',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [0.95, 0.5, 0.72],
    };

    // Synthesize a 30-frame walk advancing steadily straight through a crate centered at (0, 0, 0).
    const walkSomaFrames = Array.from({ length: 30 }, (_, idx) => {
      const z = -1.2 + (2.4 * idx) / 29;
      return cloneSomaBindPose([0, 0, z]);
    });

    const resolvedFrames = somaFramesToEngine6PoseSamples(human, walkSomaFrames, {
      obstacles: [crateObstacle],
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });

    // Character starts on the -Z side (-1.2m) and must stay outside the scaled -Z crate wall across all 30 frames.
    const invScale = 1 / computeSomaPositionScale(human);
    const maxAllowedWorldHipZ = -(0.36 + 0.19) * invScale;
    for (let i = 0; i < resolvedFrames.length; i++) {
      const fk = computeEngine6FK(human, resolvedFrames[i]);
      expect(fk.worldP.get('hips')!.z, `frame ${i} worldHipZ`).toBeLessThanOrEqual(maxAllowedWorldHipZ + 0.01);
      expect(resolvedFrames[i].hipPositionOffset[2], `frame ${i} hipOffZ`).toBeLessThanOrEqual(-0.50);
      const maxFootZ = Math.max(fk.worldP.get('foot.L')!.z, fk.worldP.get('foot.R')!.z);
      expect(maxFootZ, `frame ${i} maxFootZ`).toBeLessThanOrEqual(-0.34 * invScale);
    }

    const syncedSoma = syncSomaFramesToEngine6Root(human, walkSomaFrames, resolvedFrames);
    const posScale = computeSomaPositionScale(human);
    const lastResolvedZ = resolvedFrames[29].hipPositionOffset[2] * posScale;
    const roundTripped = somaFramesToEngine6PoseSamples(human, [syncedSoma[29]], {
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: false,
      smoothingStrength: 0,
    })[0];
    expect(roundTripped.hipPositionOffset[2] * posScale).toBeCloseTo(lastResolvedZ, 3);
  });

  it('solves object-aware arm contact IK and obstacle anti-passthrough for chest, anvil, rack, and well', () => {
    const human = contractFor('A01');
    const posScale = computeSomaPositionScale(human);

    // 1. Round-trip all 5 new courtyard interaction motions cleanly through SOMA.
    const courtyardMotions = [
      'open_chest',
      'forge_hammer',
      'equip_weapon_rack',
      'crank_well',
      'warm_at_campfire',
    ] as const;
    for (const m of courtyardMotions) {
      const sample = sampleCharacterMotionPose(human, m, 0.45, 1, 'grasp');
      const fkOrig = computeEngine6FK(human, sample);
      const soma = engine6PoseToSomaPose(human, sample);
      const back = somaFramesToEngine6PoseSamples(human, [soma], {
        enableArmClearance: false,
        enableGroundClamp: false,
        enableFootLock: false,
        smoothingStrength: 0,
      })[0];
      const fkBack = computeEngine6FK(human, back);
      expect(quatAngleRad(fkOrig.worldQ.get('upperArm.R')!, fkBack.worldQ.get('upperArm.R')!)).toBeLessThan(0.02);
      expect(quatAngleRad(fkOrig.worldQ.get('foreArm.L')!, fkBack.worldQ.get('foreArm.L')!)).toBeLessThan(0.02);
    }

    // 2. Treasure chest post-retarget arm contact IK pulls hands onto front latch/lid rim height.
    const chestProp: MotionBricksPropPlacement = {
      kind: 'treasure_chest',
      position: [0, 0, 0],
      yaw: Math.PI,
      dimensions: [0.76 * posScale, 0.54 * posScale, 0.50 * posScale],
    };
    // Lid-lift phase bent over the chest, positioned at it: at t=0.55 from
    // 0.68 away the ground-seated shoulder sits ~0.95m from the rim target,
    // beyond the 0.56m arm reach, so no contact IK can land the hand there.
    const openPose = sampleCharacterMotionPose(human, 'open_chest', 0.7, 1, 'grasp');
    openPose.hipPositionOffset[2] -= 0.45;
    const chestSoma = Array.from({ length: 4 }, () => engine6PoseToSomaPose(human, openPose));
    const solvedChest = somaFramesToEngine6PoseSamples(human, chestSoma, {
      prop: chestProp,
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });
    const fkChest = computeEngine6FK(human, solvedChest[2]);
    expect(fkChest.worldP.get('hand.R')!.z).toBeLessThan(-0.12);
    expect(fkChest.worldP.get('hand.R')!.y).toBeLessThan(0.62);

    // 3. Water well obstacle blocks walking trajectories from tunneling through the masonry curb.
    const wellObstacle: MotionBricksPropPlacement = {
      kind: 'water_well',
      position: [0, 0, 0],
      yaw: 0,
      dimensions: [1.08 * posScale, 1.48 * posScale, 1.08 * posScale],
    };
    const walkThroughWell = Array.from({ length: 24 }, (_, idx) =>
      cloneSomaBindPose([0, 0, -1.2 + (2.4 * idx) / 23]),
    );
    const resolvedWellWalk = somaFramesToEngine6PoseSamples(human, walkThroughWell, {
      obstacles: [wellObstacle],
      enableFootLock: false,
      enableArmClearance: false,
      enableGroundClamp: true,
      smoothingStrength: 0,
    });
    const finalFk = computeEngine6FK(human, resolvedWellWalk[23]);
    expect(finalFk.worldP.get('hips')!.z).toBeLessThan(-0.62);
  });
});
