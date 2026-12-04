// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Builds medieval handheld weapon and shield meshes (`sword`, `axe`, `staff`,
//   `hammer`, and off-hand `buckler`), attaches them into Engine #6's right
//   and left hand sockets, and reports height-scaled combat reach distances.
//
// WHY IT EXISTS:
//   Keeping weapon construction and hand-socket mounting separate from
//   courtyard architecture props makes it clear where grip offsets live without
//   digging through stage furniture or collision code.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx`, `wildkinMetaHumanAdapter.ts`
//              (via grip alignment against `hand.R`/`hand.L`), and
//              `stageProps.ts` (re-exported for all existing callers).
//   Depends on: `AnatomicalContract`, `computeSomaPositionScale`,
//               `stagePropTypes.ts`, and `stagePropMeshes.ts` (material/dispose).
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from '../anatomicalContract';
import { computeSomaPositionScale } from './somaRetarget';
import { createResourceBucket, disposeObjectTree } from './stagePropMeshes';
import type { HeldPropId, PropAttachableCharacter, WeaponReachSpec } from './stagePropTypes';

// ============================================================================
// HELD WEAPON & BUCKLER SOCKET ATTACHMENT
// ============================================================================
// Builds PBR medieval weapons scaled to the character's stature and seats
// them inside Engine #6's `hand.R` palm hollow (and `hand.L` for the buckler).
// ============================================================================

const HELD_PROP_NODE_R = 'engine6:heldProp:R';
const HELD_PROP_NODE_L = 'engine6:heldProp:L';

/** Builds a standalone PBR weapon/shield mesh scaled to the character's arm size. */
export function buildHeldWeaponMesh(
  weapon: 'sword' | 'axe' | 'staff' | 'buckler' | 'hammer',
  contract: AnatomicalContract,
): THREE.Group {
  const bucket = createResourceBucket();
  const s = contract.measurements.heightM / 1.75;
  const wr = contract.measurements.wristRadiusM;
  const hl = contract.measurements.handLengthM;
  const root = new THREE.Group();
  root.name = `engine6:weapon:${weapon}`;

  const steelMat = bucket.makeMat({ color: '#c4cdd6', roughness: 0.28, metalness: 0.88 });
  const darkSteelMat = bucket.makeMat({ color: '#56606b', roughness: 0.42, metalness: 0.80 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.82 });
  const leatherMat = bucket.makeMat({ color: '#422c1b', roughness: 0.78, metalness: 0.08 });
  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.78, metalness: 0.04 });

  if (weapon === 'sword') {
    const grip = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.017 * s, 0.016 * s, 0.16 * s, 10)),
      leatherMat,
    );
    const pommel = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.026 * s, 0.026 * s, 0.024 * s, 12)),
      brassMat,
    );
    pommel.rotation.z = Math.PI / 2;
    pommel.position.y = -0.092 * s;

    const guard = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.19 * s, 0.024 * s, 0.036 * s)),
      brassMat,
    );
    guard.position.y = 0.092 * s;

    const bladeH = 0.78 * s;
    const blade = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.046 * s, bladeH, 0.014 * s)),
      steelMat,
    );
    blade.position.y = 0.092 * s + bladeH * 0.5;

    const tip = new THREE.Mesh(
      bucket.trackGeom(new THREE.ConeGeometry(0.024 * s, 0.10 * s, 4)),
      steelMat,
    );
    tip.rotation.y = Math.PI / 4;
    tip.scale.z = 0.35;
    tip.position.y = 0.092 * s + bladeH + 0.05 * s;

    root.add(grip, pommel, guard, blade, tip);
    // Align grip inside the right palm hollow (+X medial, -Y distal, pointing blade +Z forward).
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    root.rotation.set(Math.PI / 2, 0, 0);
  } else if (weapon === 'axe') {
    const haftLen = 0.86 * s;
    const haft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.019 * s, 0.022 * s, haftLen, 10)),
      oakMat,
    );
    haft.position.y = 0.24 * s;

    const cheek = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.038 * s, 0.15 * s, 0.16 * s)),
      darkSteelMat,
    );
    cheek.position.set(0, 0.58 * s, -0.065 * s);

    const bladeEdge = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.014 * s, 0.22 * s, 0.09 * s)),
      steelMat,
    );
    bladeEdge.position.set(0, 0.58 * s, -0.145 * s);

    const cap = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.024 * s, 0.024 * s, 0.03 * s, 10)),
      brassMat,
    );
    cap.position.y = 0.685 * s;

    root.add(haft, cheek, bladeEdge, cap);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    // Slight upward tilt keeps the axe blade oriented forward-up in hand.R.
    root.rotation.set(Math.PI * 0.44, 0, 0);
  } else if (weapon === 'hammer') {
    const haftLen = 0.68 * s;
    const haft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.019 * s, 0.022 * s, haftLen, 10)),
      oakMat,
    );
    haft.position.y = 0.19 * s;
    const gripWrap = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.021 * s, 0.021 * s, 0.16 * s, 10)),
      leatherMat,
    );
    const collar = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.025 * s, 0.025 * s, 0.03 * s, 10)),
      brassMat,
    );
    collar.position.y = 0.42 * s;
    const headBlock = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.068 * s, 0.088 * s, 0.16 * s)),
      darkSteelMat,
    );
    headBlock.position.y = 0.48 * s;
    const strikeFace = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.072 * s, 0.094 * s, 0.028 * s)),
      brassMat,
    );
    strikeFace.position.set(0, 0.48 * s, -0.078 * s);

    root.add(haft, gripWrap, collar, headBlock, strikeFace);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    root.rotation.set(Math.PI * 0.45, 0, 0);
  } else if (weapon === 'staff') {
    const staffLen = 1.62 * s;
    const shaft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.019 * s, staffLen, 10)),
      oakMat,
    );
    shaft.position.y = 0.12 * s;

    const ferruleGeom = bucket.trackGeom(
      new THREE.CylinderGeometry(0.022 * s, 0.022 * s, 0.055 * s, 10),
    );
    const topCap = new THREE.Mesh(ferruleGeom, brassMat);
    topCap.position.y = 0.12 * s + staffLen * 0.5;
    const botCap = new THREE.Mesh(ferruleGeom, darkSteelMat);
    botCap.position.y = 0.12 * s - staffLen * 0.5;
    const gripBand = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.021 * s, 0.021 * s, 0.20 * s, 10)),
      leatherMat,
    );

    root.add(shaft, topCap, botCap, gripBand);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    // Upright diagonal carry so the quarterstaff rises past the shoulder cleanly.
    root.rotation.set(Math.PI * 0.16, 0, 0);
  } else {
    // Round iron-rimmed wooden buckler mounted onto the dorsal (+X) side of hand.L.
    const r = 0.21 * s;
    const disc = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(r, r, 0.024 * s, 20)),
      oakMat,
    );
    const rim = new THREE.Mesh(
      bucket.trackGeom(new THREE.TorusGeometry(r, 0.016 * s, 8, 24)),
      darkSteelMat,
    );
    rim.rotation.x = Math.PI / 2;
    const boss = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.052 * s, 12, 8)),
      brassMat,
    );
    boss.scale.y = 0.55;
    boss.position.y = 0.014 * s;
    root.add(disc, rim, boss);

    // On hand.L, dorsal exterior faces +X. Rotate disc +Y -> +X via -pi/2 around Z.
    root.position.set(wr * 1.15, -hl * 0.38, 0.0);
    root.rotation.set(0, 0, -Math.PI / 2);
  }

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return root;
}

/** Resolves `auto` held-prop mode into a concrete weapon for the current preset. */
export function resolveEffectiveHeldProp(
  mode: HeldPropId,
  presetId: string,
): Exclude<HeldPropId, 'auto'> {
  if (mode !== 'auto') return mode;
  if (presetId === 'forge_hammer') return 'hammer';
  if (
    presetId === 'combat_attack' ||
    presetId === 'combat_quickstep' ||
    presetId === 'equip_weapon_rack'
  ) {
    return 'sword';
  }
  return 'none';
}

/** Removes and disposes any attached weapon/buckler meshes from `hand.R` & `hand.L`. */
export function clearHeldProps(handle: PropAttachableCharacter): void {
  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');
  for (const [bone, nodeName] of [
    [handR, HELD_PROP_NODE_R],
    [handL, HELD_PROP_NODE_L],
  ] as const) {
    if (!bone) continue;
    const existing = bone.getObjectByName(nodeName);
    if (existing) {
      bone.remove(existing);
      disposeObjectTree(existing);
    }
  }
}

/** Attaches the resolved held weapon (and off-hand buckler) cleanly to the character's hands. */
export function attachHeldPropsToCharacter(
  handle: PropAttachableCharacter,
  propId: Exclude<HeldPropId, 'auto'>,
): void {
  clearHeldProps(handle);
  if (propId === 'none') return;

  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');
  if (handR) {
    const mainKind = propId === 'sword_buckler' ? 'sword' : propId;
    const meshR = buildHeldWeaponMesh(mainKind, handle.contract);
    meshR.name = HELD_PROP_NODE_R;
    handR.add(meshR);
  }
  if (propId === 'sword_buckler' && handL) {
    const meshL = buildHeldWeaponMesh('buckler', handle.contract);
    meshL.name = HELD_PROP_NODE_L;
    handL.add(meshL);
  }
}

// ============================================================================
// WEAPON REACH & STANDOFF CALCULATOR
// ============================================================================

/**
 * Computes weapon tip reach, collision radius, and optimal dummy combat standoffs
 * scaled proportionally to the character's stature.
 */
export function resolveWeaponReachM(
  weapon: Exclude<HeldPropId, 'auto'>,
  contract: AnatomicalContract,
): WeaponReachSpec {
  const s = 1 / computeSomaPositionScale(contract);
  switch (weapon) {
    case 'none':
      return {
        tipReachFromHandM: 0.10 * s,
        strikeHitRadiusM: 0.36 * s,
        minStandoffM: 0.68 * s,
        optimalStandoffM: 0.82 * s,
      };
    case 'hammer':
      return {
        tipReachFromHandM: 0.44 * s,
        strikeHitRadiusM: 0.45 * s,
        minStandoffM: 0.78 * s,
        optimalStandoffM: 0.92 * s,
      };
    case 'axe':
      return {
        tipReachFromHandM: 0.52 * s,
        strikeHitRadiusM: 0.48 * s,
        minStandoffM: 0.86 * s,
        optimalStandoffM: 1.00 * s,
      };
    case 'staff':
      return {
        tipReachFromHandM: 0.78 * s,
        strikeHitRadiusM: 0.56 * s,
        minStandoffM: 1.08 * s,
        optimalStandoffM: 1.24 * s,
      };
    case 'sword':
    case 'sword_buckler':
    default:
      return {
        tipReachFromHandM: 0.60 * s,
        strikeHitRadiusM: 0.52 * s,
        minStandoffM: 0.94 * s,
        optimalStandoffM: 1.08 * s,
      };
  }
}
