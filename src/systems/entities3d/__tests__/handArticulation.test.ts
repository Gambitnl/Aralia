// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Verifies hand rigging, 3-axis forearm/wrist alignment, true thumb opposition,
//   continuous `hand_articulation` cycling, per-hand L/R independence, and
//   MotionBricks finger articulation across BOTH Engine #6 Procedural models and
//   Wildkin M5 MetaHuman GLB skeletons (`wildkin-male-3817-fitted.glb` & female).
//
// WHY IT EXISTS:
//   Previously:
//     1) Wildkin M5 wrist & forearm bones used 1-axis chord alignment (~20 deg twist error).
//     2) M5 thumb opposition rotated `metacarpal1` (index metacarpal!) instead of `finger1-1..3`.
//     3) `hand_articulation` was frozen/ignored on M5 and snapped discretely on Engine #6.
//     4) MotionBricks external clips bypassed procedural finger poses on Engine #6 rigs.
//     5) Wielding 1H weapons forced uniform poses instead of independent L/R hand states.
//   Running these mathematical & kinematic checks in Node catches regressions without WebGL.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyM5HandCurlWeights,
  assembleProceduralCharacter,
  clearCharacterEngineCache,
  computeM5ThreeAxisRestQuat,
  computeMotionHandWeights,
  type ExternalMotionClip,
  type HandPoseMode,
  type HandPoseWeights,
} from '../character';
import { canonicalM5Name } from '../character/wildkinCloth';

// The fitted M5 GLBs live in the gitignored character-atelier assets, so a
// fresh CI checkout does not have them. Skip (don't fail) when absent.
const MALE_GLB = 'public/assets/character-atelier/wildkin-male-3817-fitted.glb';
const FEMALE_GLB = 'public/assets/character-atelier/wildkin-female-3817-fitted.glb';
const HAS_M5_GLBS = fs.existsSync(MALE_GLB) && fs.existsSync(FEMALE_GLB);

interface ParsedGlbNode {
  name?: string;
  children?: number[];
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  matrix?: number[];
}

interface ParsedGlbSkeleton {
  root: THREE.Group;
  byName: Map<string, THREE.Object3D>;
  bindLocalQuats: Map<string, [number, number, number, number]>;
}

/**
 * Parses only the JSON scene graph from a binary GLB so real 163-joint M5
 * hierarchies can be verified directly in headless Node tests without DOM/Image APIs.
 */
function parseGlbSkeleton(relPath: string): ParsedGlbSkeleton {
  const buf = fs.readFileSync(path.resolve(process.cwd(), relPath));
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)) as { nodes: ParsedGlbNode[] };

  const objects = gltf.nodes.map((node, idx) => {
    const obj = new THREE.Object3D();
    obj.name = node.name || `node_${idx}`;
    if (node.translation) obj.position.fromArray(node.translation);
    if (node.rotation) obj.quaternion.fromArray(node.rotation);
    if (node.scale) obj.scale.fromArray(node.scale);
    if (node.matrix) {
      const m = new THREE.Matrix4().fromArray(node.matrix);
      m.decompose(obj.position, obj.quaternion, obj.scale);
    }
    return obj;
  });

  const hasParent = new Set<number>();
  gltf.nodes.forEach((node, idx) => {
    for (const childIdx of node.children ?? []) {
      objects[idx].add(objects[childIdx]);
      hasParent.add(childIdx);
    }
  });

  const root = new THREE.Group();
  objects.forEach((obj, idx) => {
    if (!hasParent.has(idx)) root.add(obj);
  });
  root.updateMatrixWorld(true);

  const byName = new Map<string, THREE.Object3D>();
  const bindLocalQuats = new Map<string, [number, number, number, number]>();
  root.traverse((obj) => {
    if (!obj.name) return;
    const cname = canonicalM5Name(obj.name);
    byName.set(cname, obj);
    bindLocalQuats.set(cname, [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w]);
  });

  return { root, byName, bindLocalQuats };
}

function weightsFor(mode: HandPoseMode): HandPoseWeights {
  return {
    open: mode === 'open' ? 1 : 0,
    relaxed: mode === 'relaxed' ? 1 : 0,
    grasp: mode === 'grasp' ? 1 : 0,
    fist: mode === 'fist' ? 1 : 0,
  };
}

function quatAngleDeg(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const dot = Math.min(1, Math.max(-1, Math.abs(a.dot(b))));
  return ((2 * Math.acos(dot)) * 180) / Math.PI;
}

describe('Engine #6 & Wildkin M5 5-Digit Hand Rigging, Opposition & Articulation', () => {
  beforeEach(() => {
    clearCharacterEngineCache();
  });

  it.skipIf(!HAS_M5_GLBS)('aligns Wildkin M5 Male & Female wrist and forearm bones across all 3 palm axes within <0.5 deg', () => {
    for (const glbRel of [
      'public/assets/character-atelier/wildkin-male-3817-fitted.glb',
      'public/assets/character-atelier/wildkin-female-3817-fitted.glb',
    ]) {
      const skel = parseGlbSkeleton(glbRel);
      const wPos = (name: string) => skel.byName.get(name)!.getWorldPosition(new THREE.Vector3());
      const wQuat = (name: string) => skel.byName.get(name)!.getWorldQuaternion(new THREE.Quaternion());

      for (const side of ['L', 'R'] as const) {
        const sx = side === 'L' ? 1 : -1;
        const ulnToRad = wPos(`finger2-1.${side}`).sub(wPos(`finger5-1.${side}`));

        for (const [bName, childName] of [
          [`lowerarm01.${side}`, `wrist.${side}`],
          [`wrist.${side}`, `finger3-1.${side}`],
        ] as const) {
          const bindW = wQuat(bName);
          const chord = wPos(childName).sub(wPos(bName)).normalize();
          const restI = computeM5ThreeAxisRestQuat(side, chord, ulnToRad, bindW);

          // Applying `qPose * restI` for identity pose must rotate bind world quat so that
          // chord maps to (0,-1,0), radial axis maps to (0,0,1), and palm normal to (-sx,0,0).
          const alignDelta = restI.clone().multiply(bindW.clone().invert()).normalize();
          const rotatedDistal = chord.clone().applyQuaternion(alignDelta);
          const rotatedRadial = ulnToRad.clone().applyQuaternion(alignDelta);
          rotatedRadial.y = 0; // check yaw twist around bone axis
          const radTwistDeg = Math.abs((Math.atan2(rotatedRadial.x, rotatedRadial.z) * 180) / Math.PI);

          expect(rotatedDistal.y).toBeLessThan(-0.999);
          expect(radTwistDeg).toBeLessThan(0.5);

          // Verify cross-check with expected medial palm sign (-sx * X)
          const palmExpected = new THREE.Vector3(-sx, 0, 0);
          const palmBind = new THREE.Vector3()
            .crossVectors(side === 'L' ? chord : ulnToRad, side === 'L' ? ulnToRad : chord)
            .normalize();
          const rotatedPalm = palmBind.clone().applyQuaternion(alignDelta);
          expect(rotatedPalm.dot(palmExpected)).toBeGreaterThan(0.999);
        }
      }
    }
  });

  it.skipIf(!HAS_M5_GLBS)('keeps M5 index metacarpal1 undistorted while driving symmetric thumb opposition and wider open fan', () => {
    for (const glbRel of [
      'public/assets/character-atelier/wildkin-male-3817-fitted.glb',
      'public/assets/character-atelier/wildkin-female-3817-fitted.glb',
    ]) {
      const skel = parseGlbSkeleton(glbRel);
      const getBone = (n: string) => skel.byName.get(n);
      const getBind = (n: string) => skel.bindLocalQuats.get(n);
      const wPos = (n: string) => skel.byName.get(n)!.getWorldPosition(new THREE.Vector3());

      for (const side of ['L', 'R'] as const) {
        const ulnToRad = wPos(`finger2-1.${side}`).sub(wPos(`finger5-1.${side}`));
        const chord = wPos(`finger3-1.${side}`).sub(wPos(`wrist.${side}`));
        const bindWrist = skel.byName.get(`wrist.${side}`)!.getWorldQuaternion(new THREE.Quaternion());
        const restI = computeM5ThreeAxisRestQuat(side, chord, ulnToRad, bindWrist);
        const qAlignFull = restI.clone().multiply(bindWrist.clone().invert()).normalize();

        const measureTipInHandFrame = (d: number) => {
          skel.root.updateMatrixWorld(true);
          const pWr = wPos(`wrist.${side}`);
          const b3 = skel.byName.get(`finger${d}-3.${side}`)!;
          const p3 = wPos(`finger${d}-3.${side}`);
          const p2 = wPos(`finger${d}-2.${side}`);
          const segLen = p3.distanceTo(p2) * 0.72;
          const yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(b3.getWorldQuaternion(new THREE.Quaternion()));
          return p3.addScaledVector(yAxis, segLen).sub(pWr).applyQuaternion(qAlignFull);
        };

        const meta1Bind = new THREE.Quaternion(...getBind(`metacarpal1.${side}`)!);
        const meta2Bind = new THREE.Quaternion(...getBind(`metacarpal2.${side}`)!);

        applyM5HandCurlWeights(side, weightsFor('open'), getBone, getBind);
        const openIdxToPinky = measureTipInHandFrame(2).distanceTo(measureTipInHandFrame(5));
        const thumbOpen = measureTipInHandFrame(1);

        applyM5HandCurlWeights(side, weightsFor('grasp'), getBone, getBind);
        const thumbGrasp = measureTipInHandFrame(1);
        const indexGrasp = measureTipInHandFrame(2);

        applyM5HandCurlWeights(side, weightsFor('fist'), getBone, getBind);
        const fistIdxToPinky = measureTipInHandFrame(2).distanceTo(measureTipInHandFrame(5));
        const thumbFist = measureTipInHandFrame(1);
        const midFist = measureTipInHandFrame(3);

        // Index & middle metacarpals stay un-twisted across every pose; only actual thumb moves.
        expect(quatAngleDeg(getBone(`metacarpal1.${side}`)!.quaternion, meta1Bind)).toBeLessThan(0.01);
        expect(quatAngleDeg(getBone(`metacarpal2.${side}`)!.quaternion, meta2Bind)).toBeLessThan(0.01);

        // Finger fan must open wider in `open` than when clenched in `fist`.
        expect(openIdxToPinky).toBeGreaterThan(fistIdxToPinky + 0.025);

        // Thumb tip opposes steadily ulnar-ward (-Z in hand frame) from open -> grasp -> fist
        // symmetrically on both left and right hands, closing tightly with index in `grasp`.
        expect(thumbOpen.z).toBeGreaterThan(thumbGrasp.z + 0.04);
        expect(thumbGrasp.z).toBeGreaterThan(thumbFist.z + 0.01);
        expect(thumbGrasp.distanceTo(indexGrasp)).toBeLessThan(0.025);
        // Middle fingertip curls tightly toward wrist pocket in `fist`.
        expect(midFist.y).toBeGreaterThan(-0.085);
      }
    }
  });

  it('smoothly cycles hand_articulation over time without discrete snaps', () => {
    const samples = [0, 1.0, 2.0, 3.0].map((t) => computeMotionHandWeights('hand_articulation', t).left);
    expect(samples[0].open).toBeCloseTo(1, 3);
    expect(samples[1].relaxed).toBeCloseTo(1, 3);
    expect(samples[2].grasp).toBeCloseTo(1, 3);
    expect(samples[3].fist).toBeCloseTo(1, 3);

    // Mid-segment t=1.5 blends smoothly between relaxed (0.5) and grasp (0.5).
    const mid = computeMotionHandWeights('hand_articulation', 1.5).left;
    expect(mid.relaxed).toBeCloseTo(0.5, 3);
    expect(mid.grasp).toBeCloseTo(0.5, 3);
  });

  it('supports independent per-hand L/R overrides and clean restoration to Auto motion control', () => {
    const handle = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'male',
      seed: 1001,
      initialMotion: 'hand_articulation',
      useCache: false,
    });

    handle.setHandPose('relaxed', 'grasp');
    handle.setTime(0.0);
    const idxL = handle.rig.boneByName.get('fingerIndex1.L')!;
    const idxR = handle.rig.boneByName.get('fingerIndex1.R')!;
    const thumbR = handle.rig.boneByName.get('fingerThumb1.R')!;
    expect(Math.abs(idxR.rotation.z)).toBeGreaterThan(Math.abs(idxL.rotation.z) + 0.4);
    expect(Math.abs(thumbR.rotation.z)).toBeGreaterThan(0.4);

    // Passing `undefined` restores live `hand_articulation` open vs fist progression.
    handle.setHandPose(undefined);
    handle.setTime(0.0);
    const openCurlZ = Math.abs(idxL.rotation.z);
    handle.setTime(3.0);
    const fistCurlZ = Math.abs(idxL.rotation.z);
    expect(fistCurlZ).toBeGreaterThan(openCurlZ + 0.9);
    handle.dispose();
  });

  it('applies 5-digit procedural finger curls onto Engine #6 rigs when playing MotionBricks external clips', () => {
    const handle = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'male',
      seed: 1001,
      initialMotion: 'idle',
      useCache: false,
    });

    const mockSidedClip: ExternalMotionClip = {
      durationSec: 2.0,
      sample: () => ({
        rotations: {
          hips: { rx: 0.05, ry: 0.1, rz: 0 },
          chest: { rx: 0.08, ry: -0.05, rz: 0 },
        },
        hipPositionOffset: [0, 0, 0],
      }),
    };

    handle.setExternalMotionClip(mockSidedClip);
    handle.setMotion('motionbricks', 0.01);
    handle.setHandPose('relaxed', 'grasp');
    handle.setTime(0.4);

    const fMidL = handle.rig.boneByName.get('fingerMiddle1.L')!;
    const fMidR = handle.rig.boneByName.get('fingerMiddle1.R')!;
    const fThumbR = handle.rig.boneByName.get('fingerThumb1.R')!;

    // Finger bones must NOT remain at identity (0, 0, 0) during MotionBricks playback.
    expect(Math.abs(fMidL.rotation.z)).toBeGreaterThan(0.2);
    expect(Math.abs(fMidR.rotation.z)).toBeGreaterThan(0.8);
    expect(Math.abs(fThumbR.rotation.x)).toBeGreaterThan(0.4);
    handle.dispose();
  });
});
