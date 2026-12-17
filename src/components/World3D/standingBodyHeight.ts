/** Measure the assembled standing figure above its own feet for doorway and
 * ceiling clearance. Equipped gear counts; the projected ground shadow does
 * not. Measure once before gait animation, so walking cannot bob under a beam. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 23:14:29
 * Dependents: components/World3D/OccupantFigure.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/measureEntranceResidents.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import * as THREE from 'three';
import type { ActorFootprint } from './actorPersonalSpace';
export interface StandingBodyFootprint extends ActorFootprint {radiusM:number}

// Reusable scratch math objects for synchronous bounds measurement so polling
// multiple villagers never allocates temporary Matrix4 / Box3 / Vector3 objects.
const _skinVertex = new THREE.Vector3();
const _feetPos = new THREE.Vector3();
const _worldScale = new THREE.Vector3();
const _inverse = new THREE.Matrix4();
const _relative = new THREE.Matrix4();
const _localBounds = new THREE.Box3();
const _worldBounds = new THREE.Box3();
const _part = new THREE.Box3();
const _worldPart = new THREE.Box3();

/**
 * Compute a SkinnedMesh bounding box quickly enough for multi-part Wildkin rigs.
 * Wildkin bodies contain dozens of smaller `< 1,024`-vertex sub-meshes sharing
 * one 1,304-bone skeleton; updating the skeleton ONCE per traversal (via
 * `updatedSkeletons`) and striding ~96 vertices above 128 keeps indoor bounds
 * checks well under 1 ms while keeping compact test meshes bit-exact.
 */
function computeFastSkinnedBoundingBox(
  skin: THREE.SkinnedMesh,
  updatedSkeletons: Set<THREE.Skeleton>,
): THREE.Box3 | null {
  const pos = skin.geometry?.getAttribute('position');
  if (!pos || pos.count === 0) return null;
  if (skin.skeleton && !updatedSkeletons.has(skin.skeleton)) {
    skin.skeleton.update();
    updatedSkeletons.add(skin.skeleton);
  }
  if (pos.count <= 128) {
    skin.computeBoundingBox();
    return skin.boundingBox ?? null;
  }
  const box = skin.boundingBox ?? new THREE.Box3();
  box.makeEmpty();
  const step = Math.max(1, Math.floor(pos.count / 96));
  for (let i = 0; i < pos.count; i += step) {
    _skinVertex.fromBufferAttribute(pos, i);
    skin.applyBoneTransform(i, _skinVertex);
    box.expandByPoint(_skinVertex);
  }
  if ((pos.count - 1) % step !== 0) {
    _skinVertex.fromBufferAttribute(pos, pos.count - 1);
    skin.applyBoneTransform(pos.count - 1, _skinVertex);
    box.expandByPoint(_skinVertex);
  }
  if (!box.isEmpty()) box.expandByScalar(0.015);
  skin.boundingBox = box;
  return box;
}

/**
 * Expand a world-space Box3 with one mesh's fast bounds without running
 * Three.js's full per-vertex CPU skinning on dense (>128-vertex) Wildkin
 * parts. Updates each shared skeleton at most once per traversal via
 * `updatedSkeletons`, and keeps compact meshes (<=128 vertices) bit-exact.
 */
export function expandMeshWorldBounds(
  mesh: THREE.Mesh,
  target: THREE.Box3,
  updatedSkeletons: Set<THREE.Skeleton>,
  refreshSkinBounds = true,
): void {
  // World-space simulated cloth meshes sit at identity matrix; skip them so origin-based
  // geometry bounds never distort world-space bounds checks when the figure is far from origin.
  if (mesh.userData?.clothGarment) return;
  const skin = mesh as THREE.SkinnedMesh;
  let box: THREE.Box3 | null;
  if (skin.isSkinnedMesh) {
    // Prime once after the first real pose or refresh strided skin bounds when
    // tracking animated limbs; reuse cached boxes on stationary frames.
    box = (refreshSkinBounds || !skin.boundingBox)
      ? computeFastSkinnedBoundingBox(skin, updatedSkeletons)
      : skin.boundingBox;
  } else {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box = mesh.geometry.boundingBox;
  }
  if (!box || box.isEmpty()) return;
  target.union(_worldPart.copy(box).applyMatrix4(mesh.matrixWorld));
}

/**
 * Measure both the actor-local footprint and world standing height in ONE scene
 * traversal. Previously `measureStandingBodyEnvelope` ran `standingBodyFootprint`
 * and `standingBodyHeight` back-to-back, causing `THREE.Box3.setFromObject` to
 * skin every Wildkin vertex twice per measurement.
 */
function measureBodyBounds(
  root: THREE.Object3D | null | undefined,
  refreshSkinBounds: boolean,
): { footprint: StandingBodyFootprint; heightM?: number } | undefined {
  if (!root) return undefined;
  // Refresh ancestors first, then descend so attached SkinnedMesh instances
  // receive up-to-date bind matrices and bone world transforms.
  root.updateWorldMatrix(true, false);
  root.updateMatrixWorld(true);
  _inverse.copy(root.matrixWorld).invert();
  _localBounds.makeEmpty();
  _worldBounds.makeEmpty();
  const updatedSkeletons = new Set<THREE.Skeleton>();

  root.traverseVisible(object => {
    const mesh = object as THREE.Mesh;
    // Skip blob shadows and world-space simulated cloth garments so neither inflates actor collision bounds.
    if (!mesh.isMesh || mesh.name === 'blobShadow' || mesh.userData?.clothGarment) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!materials.some(material => material?.visible && material.opacity > 0)) return;
    const skin = mesh as THREE.SkinnedMesh;
    if (skin.isSkinnedMesh) {
      // Prime once after the first real pose or refresh strided skin bounds when
      // tracking animated limbs; reuse cached boxes on stationary frames.
      const box = (refreshSkinBounds || !skin.boundingBox)
        ? computeFastSkinnedBoundingBox(skin, updatedSkeletons)
        : skin.boundingBox;
      if (!box) return;
      _part.copy(box);
    } else {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (!mesh.geometry.boundingBox) return;
      _part.copy(mesh.geometry.boundingBox);
    }
    // Measure horizontal footprint in the figure's own axes so turning doesn't
    // inflate personal space, and reuse the same box for world-space height.
    const heightPart = skin.isSkinnedMesh
      ? skin.boundingBox!
      : mesh.geometry.boundingBox!;
    _worldBounds.union(_worldPart.copy(heightPart).applyMatrix4(mesh.matrixWorld));
    _relative.copy(_inverse).multiply(mesh.matrixWorld);
    _localBounds.union(_part.applyMatrix4(_relative));
  });

  if (_localBounds.isEmpty()) return undefined;
  root.getWorldPosition(_feetPos);
  const rawHeight = _worldBounds.isEmpty() ? NaN : _worldBounds.max.y - _feetPos.y;
  const heightM = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : undefined;

  root.getWorldScale(_worldScale);
  const sx = Math.abs(_worldScale.x);
  const sy = Math.abs(_worldScale.y);
  const sz = Math.abs(_worldScale.z);
  void sy;
  const x = Math.max(Math.abs(_localBounds.min.x), Math.abs(_localBounds.max.x)) * sx;
  const z = Math.max(Math.abs(_localBounds.min.z), Math.abs(_localBounds.max.z)) * sz;
  const radius = Math.hypot(x, z);
  if (!Number.isFinite(radius) || radius <= 0) return undefined;
  return {
    footprint: {
      radiusM: radius,
      minXM: _localBounds.min.x * sx,
      maxXM: _localBounds.max.x * sx,
      minZM: _localBounds.min.z * sz,
      maxZM: _localBounds.max.z * sz,
      yawRad: Math.atan2(root.matrixWorld.elements[8], root.matrixWorld.elements[10]),
    },
    heightM,
  };
}

export function standingBodyHeight(root: THREE.Object3D | null | undefined): number | undefined {
  return measureBodyBounds(root, false)?.heightM;
}

/** Horizontal standing envelope around the actual feet, including asymmetric
 * anatomy and gear. The projected shadow and hidden meshes are not people. */
export function standingBodyFootprint(root: THREE.Object3D | null | undefined, refreshSkinBounds=false): StandingBodyFootprint | undefined {
  return measureBodyBounds(root, refreshSkinBounds)?.footprint;
}

/** A resident's observed animation envelope. It grows during this model's
 * lifetime; returning to idle cannot make a previously measured limb vanish
 * from collision. This is sampled anatomy, not permission for a new pose. */
export interface StandingBodyEnvelope {radiusM:number;heightM:number;footprint:StandingBodyFootprint}

/** Refresh animated skin vertices before retaining the resident envelope.
 * Reusing SkinnedMesh.boundingBox leaves a walking resident with its idle
 * clearance forever. Runs in one pass via `measureBodyBounds`. */
export function measureStandingBodyEnvelope(root:THREE.Object3D|null|undefined,previous?:StandingBodyEnvelope):StandingBodyEnvelope|undefined {
  const measured = measureBodyBounds(root, true);
  if (!measured || measured.heightM === undefined) return undefined;
  const current = measured.footprint;
  const height = measured.heightM;
  const old=previous?.footprint;
  const footprint:StandingBodyFootprint={...current,
    minXM:Math.min(old?.minXM??current.minXM,current.minXM),maxXM:Math.max(old?.maxXM??current.maxXM,current.maxXM),
    minZM:Math.min(old?.minZM??current.minZM,current.minZM),maxZM:Math.max(old?.maxZM??current.maxZM,current.maxZM)};
  // Different frames may supply the widest X and Z. The radius must cover
  // their retained box together, rather than just the largest prior radius.
  const radiusM=Math.max(previous?.radiusM??0,current.radiusM,
    Math.hypot(Math.max(Math.abs(footprint.minXM),Math.abs(footprint.maxXM)),Math.max(Math.abs(footprint.minZM),Math.abs(footprint.maxZM))));
  footprint.radiusM=radiusM;
  return {radiusM,heightM:Math.max(previous?.heightM??0,height),footprint};
}

/** Compatibility radius retains the full measured circumcircle. The actor
 * solver may also use the measured box to avoid blocking its empty margins. */
export function standingBodyRadius(root:THREE.Object3D|null|undefined,refreshSkinBounds=false):number|undefined {return standingBodyFootprint(root,refreshSkinBounds)?.radiusM;}
