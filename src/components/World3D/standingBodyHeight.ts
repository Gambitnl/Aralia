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

export function standingBodyHeight(root: THREE.Object3D | null | undefined): number | undefined {
  if (!root) return undefined;
  root.updateWorldMatrix(true, true);
  const feetY = root.getWorldPosition(new THREE.Vector3()).y;
  const bounds = new THREE.Box3();
  root.traverseVisible(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || mesh.name === 'blobShadow') return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.some(material => material?.visible && material.opacity > 0)) {
      bounds.union(new THREE.Box3().setFromObject(mesh));
    }
  });
  const height = bounds.max.y - feetY;
  return Number.isFinite(height) && height > 0 ? height : undefined;
}

/** Horizontal standing envelope around the actual feet, including asymmetric
 * anatomy and gear. The projected shadow and hidden meshes are not people. */
export function standingBodyFootprint(root: THREE.Object3D | null | undefined, refreshSkinBounds=false): StandingBodyFootprint | undefined {
  if (!root) return undefined;
  // Refresh ancestors, then use the renderer's update path so attached
  // SkinnedMesh instances also update their bind-matrix inverse.
  root.updateWorldMatrix(true, false);
  root.updateMatrixWorld(true);
  const inverse=new THREE.Matrix4().copy(root.matrixWorld).invert(),relative=new THREE.Matrix4();
  const bounds=new THREE.Box3(),part=new THREE.Box3();
  root.traverseVisible(object=>{
    const mesh=object as THREE.Mesh;
    if(!mesh.isMesh||mesh.name==='blobShadow')return;
    const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
    if(!materials.some(material=>material?.visible&&material.opacity>0))return;
    const skin=mesh as THREE.SkinnedMesh;
    if(skin.isSkinnedMesh){
      // Prime once after the first real pose. Later samples reuse that standing
      // skin envelope; they do not reskin every vertex on every render frame.
      if(refreshSkinBounds||!skin.boundingBox)skin.computeBoundingBox();
      if(!skin.boundingBox)return;
      part.copy(skin.boundingBox);
    }else{
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
      if(!mesh.geometry.boundingBox)return;
      part.copy(mesh.geometry.boundingBox);
    }
    // Measure in the figure's own axes. A world-axis box grows when it turns,
    // which would incorrectly make personal space expand with facing.
    bounds.union(part.applyMatrix4(relative.copy(inverse).multiply(mesh.matrixWorld)));
  });
  if(bounds.isEmpty())return undefined;
  const scale=root.getWorldScale(new THREE.Vector3());
  const x=Math.max(Math.abs(bounds.min.x),Math.abs(bounds.max.x))*Math.abs(scale.x);
  const z=Math.max(Math.abs(bounds.min.z),Math.abs(bounds.max.z))*Math.abs(scale.z);
  const radius=Math.hypot(x,z);
  if(!Number.isFinite(radius)||radius<=0)return undefined;
  return {radiusM:radius,minXM:bounds.min.x*Math.abs(scale.x),maxXM:bounds.max.x*Math.abs(scale.x),minZM:bounds.min.z*Math.abs(scale.z),maxZM:bounds.max.z*Math.abs(scale.z),yawRad:Math.atan2(root.matrixWorld.elements[8],root.matrixWorld.elements[10])};
}

/** A resident's observed animation envelope. It grows during this model's
 * lifetime; returning to idle cannot make a previously measured limb vanish
 * from collision. This is sampled anatomy, not permission for a new pose. */
export interface StandingBodyEnvelope {radiusM:number;heightM:number;footprint:StandingBodyFootprint}

/** Refresh animated skin vertices before retaining the resident envelope.
 * Reusing SkinnedMesh.boundingBox leaves a walking resident with its idle
 * clearance forever. Keep the existing standing-only helpers' defaults for
 * callers that deliberately measure once, such as player setup. */
export function measureStandingBodyEnvelope(root:THREE.Object3D|null|undefined,previous?:StandingBodyEnvelope):StandingBodyEnvelope|undefined {
  const current=standingBodyFootprint(root,true),height=standingBodyHeight(root);
  if(!current||height===undefined)return undefined;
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
