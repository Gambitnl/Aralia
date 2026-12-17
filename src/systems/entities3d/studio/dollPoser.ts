/**
 * @file dollPoser.ts — Interactive "Doll Poser" 2-bone IK + 3D grab-handle controller
 * for Entity Forge (`CharacterEngine6Studio.tsx`).
 *
 * ============================================================================
 * FILE HEADER
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Lets the user grab a character's hands, feet, torso, or head directly in
 *   the 3D viewport (or adjust limb sliders / quick test poses in the sidebar)
 *   and move the character like an articulated doll while the cloth cloak
 *   continues simulating and colliding in real time.
 *
 * WHY IT EXISTS:
 *   Testing how a cloak drapes, wraps, or collides against a raised arm, a
 *   backward-kicked leg, or a twisted torso used to require waiting for a full
 *   motion clip to hit the right frame. This module layers non-destructive
 *   2-bone IK targets and joint Euler offsets onto the canonical Engine #6
 *   driver skeleton (`rig.boneByName`) right before `syncExternalRig()`, so it
 *   works identically on Wildkin M5 MetaHumans and all 116 procedural races.
 *
 * HOW IT WORKS:
 *   1. Before applying overrides each frame, it snapshots (while playing) or
 *      restores (while paused) the driver skeleton's base quaternions so
 *      offsets never accumulate across paused frames.
 *   2. Applies sidebar/preset Euler offsets (`pitch`, `roll`, `yaw` in degrees)
 *      to torso, head, shoulders, elbows, hips, and knees.
 *   3. For any grabbed limb (`hand.L`, `hand.R`, `foot.L`, `foot.R`) with an
 *      active world-space IK target, runs an analytic 2-bone IK solver
 *      (`solveTwoBoneLimbIK`) with anatomically natural elbow/knee bend poles.
 *   4. Renders 6 bright, depth-independent 3D grab spheres on the live bone
 *      positions and handles pointer hover + camera-plane raycast dragging.
 * ============================================================================
 */

import * as THREE from 'three';
import type { ProceduralCharacterHandle } from '../character';
import { setClothGrab } from '../three/cloth/clothSystem';

export type DollHandleId = 'hand.L' | 'hand.R' | 'foot.L' | 'foot.R' | 'chest' | 'head';

export type DollJointKey =
  | 'upperArm.L'
  | 'foreArm.L'
  | 'upperArm.R'
  | 'foreArm.R'
  | 'thigh.L'
  | 'shin.L'
  | 'thigh.R'
  | 'shin.R'
  | 'chest'
  | 'head';

export interface DollJointEulerDeg {
  pitch: number; // X-axis (forward/back swing in degrees)
  yaw: number;   // Y-axis (twist in degrees)
  roll: number;  // Z-axis (side raise/abduction in degrees)
}

export type DollGrabMode = 'limbs' | 'cloak';

export interface DollPoserState {
  enabled: boolean;
  /** Whether pointer drags in 3D manipulate articulated limbs or tug cloth directly. */
  grabMode: DollGrabMode;
  /** World-space IK target overrides created by grabbing & dragging a hand/foot sphere. */
  ikTargets: Partial<Record<'hand.L' | 'hand.R' | 'foot.L' | 'foot.R', [number, number, number]>>;
  /** Per-joint Euler angle offsets (degrees) layered on top of the current pose. */
  jointAngles: Partial<Record<DollJointKey, DollJointEulerDeg>>;
  /** Currently selected handle/joint for highlighting in the UI. */
  selectedHandle: DollHandleId | null;
}

export interface SavedDollPose {
  id: string;
  name: string;
  createdAt: number;
  ikTargets: DollPoserState['ikTargets'];
  jointAngles: DollPoserState['jointAngles'];
}

const SAVED_POSES_STORAGE_KEY = 'aralia.engine6.dollPoser.savedPoses.v1';

/** Loads user-saved Doll Poser snapshots from `localStorage` safely. */
export function loadSavedDollPoses(): SavedDollPose[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(SAVED_POSES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedDollPose[]) : [];
  } catch {
    return [];
  }
}

/** Saves or updates a named pose snapshot in `localStorage` and returns the full updated list. */
export function saveDollPoseSnapshot(name: string, state: DollPoserState): SavedDollPose[] {
  const cleanName = name.trim() || `Pose ${new Date().toLocaleTimeString()}`;
  const existing = loadSavedDollPoses();
  const nextEntry: SavedDollPose = {
    id: `pose_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    createdAt: Date.now(),
    ikTargets: JSON.parse(JSON.stringify(state.ikTargets ?? {})),
    jointAngles: JSON.parse(JSON.stringify(state.jointAngles ?? {})),
  };
  const updated = [nextEntry, ...existing.filter((p) => p.name !== cleanName)].slice(0, 16);
  try {
    window.localStorage?.setItem(SAVED_POSES_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors cleanly.
  }
  return updated;
}

/** Deletes a saved pose snapshot from `localStorage` by id. */
export function deleteSavedDollPose(id: string): SavedDollPose[] {
  const updated = loadSavedDollPoses().filter((p) => p.id !== id);
  try {
    window.localStorage?.setItem(SAVED_POSES_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors cleanly.
  }
  return updated;
}

export type DollPresetId = 'reset' | 'arms_back' | 'high_kick' | 't_pose' | 'hero_twist';

export const DOLL_HANDLE_META: Record<
  DollHandleId,
  { label: string; colorHex: number; hoverHex: number; radius: number }
> = {
  'hand.L': { label: 'Left Hand', colorHex: 0x38bdf8, hoverHex: 0xbae6fd, radius: 0.044 },
  'hand.R': { label: 'Right Hand', colorHex: 0x38bdf8, hoverHex: 0xbae6fd, radius: 0.044 },
  'foot.L': { label: 'Left Foot', colorHex: 0x34d399, hoverHex: 0xa7f3d0, radius: 0.048 },
  'foot.R': { label: 'Right Foot', colorHex: 0x34d399, hoverHex: 0xa7f3d0, radius: 0.048 },
  chest: { label: 'Torso', colorHex: 0xfbbf24, hoverHex: 0xfef08a, radius: 0.052 },
  head: { label: 'Head', colorHex: 0xf472b6, hoverHex: 0xfbcfe8, radius: 0.046 },
};

export function createInitialDollPoserState(): DollPoserState {
  return {
    enabled: false,
    grabMode: 'limbs',
    ikTargets: {},
    jointAngles: {},
    selectedHandle: null,
  };
}

/** One-click test poses built specifically to test cloak interaction. */
export function buildDollPresetState(preset: DollPresetId, enabled = true, grabMode: DollGrabMode = 'limbs'): DollPoserState {
  const base: DollPoserState = {
    enabled,
    grabMode,
    ikTargets: {},
    jointAngles: {},
    selectedHandle: null,
  };
  switch (preset) {
    case 'reset':
      return base;
    case 'arms_back':
      base.jointAngles = {
        'upperArm.L': { pitch: 52, yaw: 0, roll: 18 },
        'foreArm.L': { pitch: -28, yaw: 0, roll: 0 },
        'upperArm.R': { pitch: 52, yaw: 0, roll: -18 },
        'foreArm.R': { pitch: -28, yaw: 0, roll: 0 },
        chest: { pitch: -8, yaw: 0, roll: 0 },
      };
      return base;
    case 'high_kick':
      base.jointAngles = {
        'thigh.L': { pitch: 65, yaw: 0, roll: 8 },
        'shin.L': { pitch: 38, yaw: 0, roll: 0 },
        'upperArm.L': { pitch: -35, yaw: 0, roll: 30 },
        'upperArm.R': { pitch: 30, yaw: 0, roll: -25 },
        chest: { pitch: -14, yaw: -12, roll: 0 },
      };
      return base;
    case 't_pose':
      base.jointAngles = {
        'upperArm.L': { pitch: 0, yaw: 0, roll: 82 },
        'upperArm.R': { pitch: 0, yaw: 0, roll: -82 },
      };
      return base;
    case 'hero_twist':
      base.jointAngles = {
        chest: { pitch: -6, yaw: 32, roll: 4 },
        head: { pitch: 0, yaw: -22, roll: 0 },
        'upperArm.R': { pitch: -68, yaw: -15, roll: -48 },
        'foreArm.R': { pitch: -55, yaw: 0, roll: 0 },
        'upperArm.L': { pitch: 42, yaw: 0, roll: 24 },
        'foreArm.L': { pitch: -22, yaw: 0, roll: 0 },
        'thigh.L': { pitch: 28, yaw: 0, roll: 10 },
        'shin.L': { pitch: 26, yaw: 0, roll: 0 },
      };
      return base;
  }
}

// Reusable scratch objects to keep per-frame IK allocations at zero.
const _pRoot = new THREE.Vector3();
const _pMid = new THREE.Vector3();
const _pEnd = new THREE.Vector3();
const _pTarget = new THREE.Vector3();
const _vToTarget = new THREE.Vector3();
const _vBone1 = new THREE.Vector3();
const _vBone2 = new THREE.Vector3();
const _vDesired1 = new THREE.Vector3();
const _vDesired2 = new THREE.Vector3();
const _vPole = new THREE.Vector3();
const _vBendDir = new THREE.Vector3();
const _vSide = new THREE.Vector3();
const _qDelta = new THREE.Quaternion();
const _qParentW = new THREE.Quaternion();
const _qBoneW = new THREE.Quaternion();
const _qEuler = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

const DEG2RAD = Math.PI / 180;

/**
 * Analytic 2-bone IK solver operating directly in world space on a 3-bone chain
 * (`rootBone -> midBone -> endBone`, e.g., `upperArm.L -> foreArm.L -> hand.L`
 * or `thigh.L -> shin.L -> foot.L`).
 *
 * Keeps bone lengths exact, clamps reach softly at 99.5% of total limb length
 * to prevent singular snapping, and bends the elbow/knee toward `poleDirWorld`.
 */
export function solveTwoBoneLimbIK(
  rootBone: THREE.Bone,
  midBone: THREE.Bone,
  endBone: THREE.Bone,
  targetWorld: THREE.Vector3,
  poleDirWorld: THREE.Vector3,
): void {
  rootBone.updateWorldMatrix(true, true);
  rootBone.getWorldPosition(_pRoot);
  midBone.getWorldPosition(_pMid);
  endBone.getWorldPosition(_pEnd);

  const L1 = _pRoot.distanceTo(_pMid);
  const L2 = _pMid.distanceTo(_pEnd);
  if (L1 < 1e-4 || L2 < 1e-4) return;

  _vToTarget.subVectors(targetWorld, _pRoot);
  const rawDist = _vToTarget.length();
  const minDist = Math.abs(L1 - L2) + 0.01;
  const maxDist = (L1 + L2) * 0.995;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist < 1e-5) return;
  _vToTarget.divideScalar(rawDist);

  // Law of cosines for the upper-bone bend angle off the target ray.
  const cosAngle = Math.max(-1, Math.min(1, (L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist)));
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));

  // Project pole direction perpendicular to the target ray to define the bend plane.
  _vPole.copy(poleDirWorld);
  const poleDot = _vPole.dot(_vToTarget);
  _vBendDir.copy(_vPole).addScaledVector(_vToTarget, -poleDot);
  if (_vBendDir.lengthSq() < 1e-6) {
    _vSide.set(0, 0, 1).cross(_vToTarget);
    if (_vSide.lengthSq() < 1e-6) _vSide.set(1, 0, 0).cross(_vToTarget);
    _vBendDir.copy(_vSide).normalize();
  } else {
    _vBendDir.normalize();
  }

  // Desired world direction for the upper bone (`root -> mid`).
  _vDesired1
    .copy(_vToTarget)
    .multiplyScalar(cosAngle)
    .addScaledVector(_vBendDir, sinAngle)
    .normalize();

  // Rotate `rootBone` so its current `root -> mid` chord matches `_vDesired1`.
  _vBone1.subVectors(_pMid, _pRoot).normalize();
  _qDelta.setFromUnitVectors(_vBone1, _vDesired1);
  rootBone.getWorldQuaternion(_qBoneW);
  _qBoneW.premultiply(_qDelta);
  if (rootBone.parent) {
    rootBone.parent.getWorldQuaternion(_qParentW);
    rootBone.quaternion.copy(_qParentW.invert().multiply(_qBoneW)).normalize();
  } else {
    rootBone.quaternion.copy(_qBoneW).normalize();
  }

  // Recompute world positions after upper-bone rotation, then aim `mid -> end` at target.
  rootBone.updateWorldMatrix(false, true);
  midBone.getWorldPosition(_pMid);
  endBone.getWorldPosition(_pEnd);

  _vBone2.subVectors(_pEnd, _pMid).normalize();
  _pTarget.copy(_pRoot).addScaledVector(_vToTarget, dist);
  _vDesired2.subVectors(_pTarget, _pMid);
  if (_vDesired2.lengthSq() < 1e-8) return;
  _vDesired2.normalize();

  _qDelta.setFromUnitVectors(_vBone2, _vDesired2);
  midBone.getWorldQuaternion(_qBoneW);
  _qBoneW.premultiply(_qDelta);
  if (midBone.parent) {
    midBone.parent.getWorldQuaternion(_qParentW);
    midBone.quaternion.copy(_qParentW.invert().multiply(_qBoneW)).normalize();
  } else {
    midBone.quaternion.copy(_qBoneW).normalize();
  }
  midBone.updateWorldMatrix(false, true);
}

const LIMB_CHAINS: Record<
  'hand.L' | 'hand.R' | 'foot.L' | 'foot.R',
  { root: string; mid: string; end: string; poleLocal: [number, number, number] }
> = {
  // Elbows bend backward & slightly outward; knees bend forward.
  'hand.L': { root: 'upperArm.L', mid: 'foreArm.L', end: 'hand.L', poleLocal: [0.35, -0.1, -1] },
  'hand.R': { root: 'upperArm.R', mid: 'foreArm.R', end: 'hand.R', poleLocal: [-0.35, -0.1, -1] },
  'foot.L': { root: 'thigh.L', mid: 'shin.L', end: 'foot.L', poleLocal: [0.15, 0.1, 1] },
  'foot.R': { root: 'thigh.R', mid: 'shin.R', end: 'foot.R', poleLocal: [-0.15, 0.1, 1] },
};

const ALL_DOLL_BONES: readonly string[] = [
  'hips',
  'spine',
  'chest',
  'neck',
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
  'thigh.R',
  'shin.R',
  'foot.R',
];

/**
 * Manages base-pose snapshots, live Doll Poser application onto a character
 * handle, and the 6 interactive 3D grab spheres in the Three.js scene.
 */
export class DollPoserController {
  readonly group = new THREE.Group();
  private readonly handleMeshes = new Map<DollHandleId, THREE.Mesh>();
  private readonly baseQuats = new WeakMap<ProceduralCharacterHandle, Map<string, THREE.Quaternion>>();
  // Smoothed per-limb world IK targets so fast mouse drags never teleport a limb
  // 20 cm through a cloth sheet in a single frame (capped at ~1.8 m/s @ 60 fps).
  private readonly smoothedIk = new Map<'hand.L' | 'hand.R' | 'foot.L' | 'foot.R', THREE.Vector3>();

  private hoveredId: DollHandleId | null = null;
  private draggingId: DollHandleId | null = null;
  private readonly dragPlane = new THREE.Plane();
  private readonly dragOffset = new THREE.Vector3();
  private readonly dragStartPointer = new THREE.Vector2();
  private dragStartEuler: DollJointEulerDeg = { pitch: 0, yaw: 0, roll: 0 };
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();

  // Direct 3D Cloak Grab & Tug gizmo state (Doll Poser 2.0)
  private clothTugActive = false;
  private readonly clothAnchor = new THREE.Vector3();
  private readonly clothTarget = new THREE.Vector3();
  private readonly clothRadius = 0.22;
  private readonly clothTugSphere: THREE.Mesh;
  private readonly clothTugLine: THREE.Line;
  private readonly clothTugLinePos = new Float32Array(6);

  constructor() {
    this.group.name = 'doll_poser_handles';
    this.group.visible = false;

    const geo = new THREE.SphereGeometry(1, 20, 16);
    for (const [id, meta] of Object.entries(DOLL_HANDLE_META) as [
      DollHandleId,
      (typeof DOLL_HANDLE_META)[DollHandleId],
    ][]) {
      const mat = new THREE.MeshStandardMaterial({
        color: meta.colorHex,
        emissive: meta.colorHex,
        emissiveIntensity: 0.45,
        roughness: 0.25,
        metalness: 0.1,
        transparent: true,
        opacity: 0.88,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `doll_handle:${id}`;
      mesh.userData.dollHandleId = id;
      mesh.scale.setScalar(meta.radius);
      mesh.renderOrder = 999;
      this.group.add(mesh);
      this.handleMeshes.set(id, mesh);
    }

    const tugSphereMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0xf97316,
      emissiveIntensity: 0.9,
      roughness: 0.2,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    this.clothTugSphere = new THREE.Mesh(geo, tugSphereMat);
    this.clothTugSphere.name = 'doll_cloth_tug_sphere';
    this.clothTugSphere.scale.setScalar(0.036);
    this.clothTugSphere.renderOrder = 1000;
    this.clothTugSphere.visible = false;
    this.group.add(this.clothTugSphere);

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.clothTugLinePos, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xfdba74,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.clothTugLine = new THREE.Line(lineGeo, lineMat);
    this.clothTugLine.name = 'doll_cloth_tug_line';
    this.clothTugLine.renderOrder = 1000;
    this.clothTugLine.visible = false;
    this.group.add(this.clothTugLine);
  }

  /** Capture the character's current un-overridden bone rotations (call right after `tick()`). */
  captureBasePose(handle: ProceduralCharacterHandle): void {
    let map = this.baseQuats.get(handle);
    if (!map) {
      map = new Map();
      this.baseQuats.set(handle, map);
    }
    for (const name of ALL_DOLL_BONES) {
      const bone = handle.rig.boneByName.get(name);
      if (!bone) continue;
      let q = map.get(name);
      if (!q) {
        q = new THREE.Quaternion();
        map.set(name, q);
      }
      q.copy(bone.quaternion);
    }
  }

  /** Restore the captured base pose before re-applying Doll Poser overrides (prevents paused drift). */
  restoreBasePose(handle: ProceduralCharacterHandle): void {
    const map = this.baseQuats.get(handle);
    if (!map) {
      this.captureBasePose(handle);
      return;
    }
    for (const [name, q] of map.entries()) {
      const bone = handle.rig.boneByName.get(name);
      if (bone) bone.quaternion.copy(q);
    }
  }

  /** Clear cached base poses when the character is rebuilt or motion changes. */
  clearBasePose(handle?: ProceduralCharacterHandle): void {
    if (handle) {
      this.baseQuats.delete(handle);
    }
  }

  /**
   * Apply Doll Poser joint angles and 2-bone IK targets onto `handle.rig`,
   * then sync the 3D grab spheres to the resulting world bone positions.
   */
  apply(handle: ProceduralCharacterHandle | undefined, state: DollPoserState, isPlaying: boolean): void {
    this.group.visible = state.enabled && Boolean(handle);
    if (!handle) return;

    const hasAnyOverride =
      Object.keys(state.ikTargets).length > 0 || Object.keys(state.jointAngles).length > 0;

    if (isPlaying) {
      this.captureBasePose(handle);
    } else if (state.enabled || hasAnyOverride) {
      this.restoreBasePose(handle);
    }

    if (state.enabled && hasAnyOverride) {
      // 1. Layer explicit Euler angle overrides (sidebar sliders, presets, or chest/head drag).
      for (const [boneName, deg] of Object.entries(state.jointAngles) as [
        DollJointKey,
        DollJointEulerDeg | undefined,
      ][]) {
        if (!deg) continue;
        if (Math.abs(deg.pitch) < 1e-4 && Math.abs(deg.yaw) < 1e-4 && Math.abs(deg.roll) < 1e-4) {
          continue;
        }
        const bone = handle.rig.boneByName.get(boneName);
        if (!bone) continue;
        _euler.set(deg.pitch * DEG2RAD, deg.yaw * DEG2RAD, deg.roll * DEG2RAD, 'YXZ');
        _qEuler.setFromEuler(_euler);
        bone.quaternion.multiply(_qEuler).normalize();
      }

      handle.rig.rootBone.updateMatrixWorld(true);

      // Extract character facing basis so elbow/knee pole vectors rotate with the character.
      const hipsBone = handle.rig.boneByName.get('hips');
      const hipsQuat = hipsBone ? hipsBone.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();

      // 2. Solve 2-bone IK for any hand/foot currently pinned to a dragged world target,
      //    slew-rate limited to 3.0 cm/frame (~1.8 m/s at 60 fps) so cloth solvers can
      //    physically sweep & carry the cloak around the limb without 1-frame teleporting.
      const maxIkStep = 0.030;
      for (const limbId of ['hand.L', 'hand.R', 'foot.L', 'foot.R'] as const) {
        const targetArr = state.ikTargets[limbId];
        if (!targetArr) {
          this.smoothedIk.delete(limbId);
          continue;
        }
        const chain = LIMB_CHAINS[limbId];
        const rootBone = handle.rig.boneByName.get(chain.root);
        const midBone = handle.rig.boneByName.get(chain.mid);
        const endBone = handle.rig.boneByName.get(chain.end);
        if (!rootBone || !midBone || !endBone) continue;
        let cur = this.smoothedIk.get(limbId);
        if (!cur) {
          cur = endBone.getWorldPosition(new THREE.Vector3());
          this.smoothedIk.set(limbId, cur);
        }
        _pTarget.set(targetArr[0], targetArr[1], targetArr[2]);
        const deltaLen = cur.distanceTo(_pTarget);
        if (deltaLen > maxIkStep) {
          cur.lerp(_pTarget, maxIkStep / deltaLen);
        } else {
          cur.copy(_pTarget);
        }
        _vPole.set(chain.poleLocal[0], chain.poleLocal[1], chain.poleLocal[2]).applyQuaternion(hipsQuat).normalize();
        solveTwoBoneLimbIK(rootBone, midBone, endBone, cur, _vPole);
      }

      handle.rig.rootBone.updateMatrixWorld(true);
    }

    // 3. Position & style the 6 3D grab spheres (only shown in 'limbs' grabMode;
    //    in 'cloak' grabMode only the active orange cloth-tug gizmo is shown).
    if (state.enabled) {
      const showLimbSpheres = state.grabMode === 'limbs';
      handle.rig.rootBone.updateMatrixWorld(true);
      for (const [id, mesh] of this.handleMeshes.entries()) {
        const bone = handle.rig.boneByName.get(id);
        if (!bone || !showLimbSpheres) {
          mesh.visible = false;
          continue;
        }
        mesh.visible = true;
        bone.getWorldPosition(mesh.position);
        const meta = DOLL_HANDLE_META[id];
        const isActive = this.draggingId === id || state.selectedHandle === id;
        const isHover = this.hoveredId === id;
        const hasPin =
          (id === 'hand.L' || id === 'hand.R' || id === 'foot.L' || id === 'foot.R') &&
          Boolean(state.ikTargets[id]);
        const scaleMult = isActive ? 1.38 : isHover ? 1.24 : hasPin ? 1.12 : 1.0;
        mesh.scale.setScalar(meta.radius * scaleMult);
        const mat = mesh.material as THREE.MeshStandardMaterial;
        mat.color.setHex(isActive || isHover ? meta.hoverHex : meta.colorHex);
        mat.emissive.setHex(isActive || isHover ? meta.hoverHex : meta.colorHex);
        mat.emissiveIntensity = isActive ? 0.95 : isHover ? 0.72 : hasPin ? 0.65 : 0.42;
      }
    }
  }

  /** Returns the handle under the pointer (if any) for cursor feedback and click capture. */
  pickHandle(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
  ): DollHandleId | null {
    if (!this.group.visible) return null;
    const rect = domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, camera);
    const meshes = Array.from(this.handleMeshes.values()).filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.dollHandleId as DollHandleId) ?? null;
  }

  get isDragging(): boolean {
    return this.draggingId !== null;
  }

  get activeDragId(): DollHandleId | null {
    return this.draggingId;
  }

  setHovered(id: DollHandleId | null): void {
    this.hoveredId = id;
  }

  /** Begin dragging a grabbed handle in the camera's view plane. */
  beginDrag(
    id: DollHandleId,
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    state: DollPoserState,
  ): boolean {
    const mesh = this.handleMeshes.get(id);
    if (!mesh || !mesh.visible) return false;
    this.draggingId = id;
    this.dragStartPointer.set(clientX, clientY);

    if (id === 'chest' || id === 'head') {
      const cur = state.jointAngles[id];
      this.dragStartEuler = cur ? { ...cur } : { pitch: 0, yaw: 0, roll: 0 };
      return true;
    }

    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    this.dragPlane.setFromNormalAndCoplanarPoint(camDir.negate(), mesh.position);

    const rect = domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, camera);
    if (this.raycaster.ray.intersectPlane(this.dragPlane, this.hitPoint)) {
      this.dragOffset.subVectors(mesh.position, this.hitPoint);
    } else {
      this.dragOffset.set(0, 0, 0);
    }
    return true;
  }

  /** Update the dragged limb IK target (or chest/head bend) on pointer move. */
  updateDrag(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    state: DollPoserState,
  ): DollPoserState | null {
    const id = this.draggingId;
    if (!id) return null;

    if (id === 'chest' || id === 'head') {
      const dx = clientX - this.dragStartPointer.x;
      const dy = clientY - this.dragStartPointer.y;
      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      const nextEuler: DollJointEulerDeg = {
        pitch: clamp(Math.round(this.dragStartEuler.pitch + dy * 0.4), -55, 65),
        yaw: clamp(Math.round(this.dragStartEuler.yaw + dx * 0.45), -70, 70),
        roll: this.dragStartEuler.roll,
      };
      return {
        ...state,
        selectedHandle: id,
        jointAngles: { ...state.jointAngles, [id]: nextEuler },
      };
    }

    const rect = domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, camera);
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, this.hitPoint)) return null;
    this.hitPoint.add(this.dragOffset);
    // Keep feet/hands from dragging below the ground floor (`y >= 0.04`).
    this.hitPoint.y = Math.max(0.04, this.hitPoint.y);

    return {
      ...state,
      selectedHandle: id,
      ikTargets: {
        ...state.ikTargets,
        [id]: [this.hitPoint.x, this.hitPoint.y, this.hitPoint.z],
      },
    };
  }

  endDrag(): void {
    this.draggingId = null;
  }

  get isTuggingCloth(): boolean {
    return this.clothTugActive;
  }

  /**
   * Raycasts against live cloth vertex clouds (`readPositions()`) across both GPU Sim
   * and Jolt WASM garments, anchoring a 3D tug sphere if the pointer clicks within 11 cm of fabric.
   */
  beginClothTug(
    clientX: number,
    clientY: number,
    domElement: HTMLElement,
    camera: THREE.Camera,
    handle: ProceduralCharacterHandle | undefined,
  ): boolean {
    const clothHandles = handle?.getActiveClothHandles?.() ?? [];
    if (clothHandles.length === 0) return false;
    const rect = domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, camera);

    const ray = this.raycaster.ray;
    const maxTubeSq = 0.11 * 0.11;
    const v = new THREE.Vector3();
    let bestRayDist = Infinity;
    let found = false;

    for (const ch of clothHandles) {
      if (!ch.mesh.visible) continue;
      const pts = ch.readPositions();
      if (!pts) continue;
      for (let i = 0; i < pts.length; i += 3) {
        v.set(pts[i], pts[i + 1], pts[i + 2]);
        if (ray.distanceSqToPoint(v) <= maxTubeSq) {
          const along = ray.origin.distanceTo(v);
          if (along < bestRayDist) {
            bestRayDist = along;
            this.clothAnchor.copy(v);
            found = true;
          }
        }
      }
    }
    if (!found) return false;

    this.clothTarget.copy(this.clothAnchor);
    this.clothTugActive = true;
    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    this.dragPlane.setFromNormalAndCoplanarPoint(camDir.negate(), this.clothAnchor);
    this.syncClothTugGizmo();
    setClothGrab({
      anchor: [this.clothAnchor.x, this.clothAnchor.y, this.clothAnchor.z],
      target: [this.clothTarget.x, this.clothTarget.y, this.clothTarget.z],
      radius: this.clothRadius,
      strength: 0.92,
    });
    return true;
  }

  /** Programmatic/UI helper for scripted cloth tug testing at an explicit 3D anchor & pull target. */
  setProgrammaticClothTug(anchor: [number, number, number], target: [number, number, number]): void {
    this.clothAnchor.set(anchor[0], anchor[1], anchor[2]);
    this.clothTarget.set(target[0], target[1], target[2]);
    this.clothTugActive = true;
    this.syncClothTugGizmo();
    setClothGrab({
      anchor,
      target,
      radius: this.clothRadius,
      strength: 0.92,
    });
  }

  /** Updates the 3D cloth-tug target as the user drags across the camera plane. */
  updateClothTug(clientX: number, clientY: number, domElement: HTMLElement, camera: THREE.Camera): void {
    if (!this.clothTugActive) return;
    const rect = domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
      -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, camera);
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, this.hitPoint)) return;
    this.hitPoint.y = Math.max(0.05, this.hitPoint.y);
    this.clothTarget.copy(this.hitPoint);
    // Advance anchor gently behind target so sustained pulls carry fabric fluidly through space.
    this.clothAnchor.lerp(this.clothTarget, 0.22);
    this.syncClothTugGizmo();
    setClothGrab({
      anchor: [this.clothAnchor.x, this.clothAnchor.y, this.clothAnchor.z],
      target: [this.clothTarget.x, this.clothTarget.y, this.clothTarget.z],
      radius: this.clothRadius,
      strength: 0.92,
    });
  }

  /** Releases the grabbed fabric back to gravity, elasticity, and wind. */
  endClothTug(): void {
    if (!this.clothTugActive) return;
    this.clothTugActive = false;
    this.clothTugSphere.visible = false;
    this.clothTugLine.visible = false;
    setClothGrab(null);
  }

  private syncClothTugGizmo(): void {
    this.clothTugSphere.position.copy(this.clothTarget);
    this.clothTugSphere.visible = this.clothTugActive;
    this.clothTugLinePos[0] = this.clothAnchor.x;
    this.clothTugLinePos[1] = this.clothAnchor.y;
    this.clothTugLinePos[2] = this.clothAnchor.z;
    this.clothTugLinePos[3] = this.clothTarget.x;
    this.clothTugLinePos[4] = this.clothTarget.y;
    this.clothTugLinePos[5] = this.clothTarget.z;
    (this.clothTugLine.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.clothTugLine.visible = this.clothTugActive;
  }

  dispose(): void {
    this.endClothTug();
    for (const mesh of this.handleMeshes.values()) {
      (mesh.material as THREE.Material).dispose();
    }
    const first = this.handleMeshes.values().next().value as THREE.Mesh | undefined;
    first?.geometry.dispose();
    (this.clothTugSphere.material as THREE.Material).dispose();
    this.clothTugLine.geometry.dispose();
    (this.clothTugLine.material as THREE.Material).dispose();
    this.handleMeshes.clear();
  }
}
