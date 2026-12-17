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

export type HeldWeaponMeshType =
  | 'sword'
  | 'axe'
  | 'staff'
  | 'buckler'
  | 'hammer'
  | 'bow'
  | 'arrow'
  | 'arcane_wand'
  | 'arcane_orb'
  | 'potion_flask'
  | 'lute'
  | 'spellbook';

/** Builds a standalone PBR weapon/shield/RPG-prop mesh scaled to the character's arm size. */
export function buildHeldWeaponMesh(
  weapon: HeldWeaponMeshType,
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
  } else if (weapon === 'buckler') {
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
  } else if (weapon === 'bow') {
    // Recurve longbow seated in hand.L: bow limbs span the palm's thumb/ulnar axis (Z)
    // so pitching upperArm.L forward stands the bow vertically facing the target (-Y distal).
    const halfSpan = 0.62 * s;
    const bowCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.05 * s, -halfSpan),
      new THREE.Vector3(0, -0.055 * s, -halfSpan * 0.52),
      new THREE.Vector3(0, -0.095 * s, -0.10 * s),
      new THREE.Vector3(0, -0.095 * s, 0.10 * s),
      new THREE.Vector3(0, -0.055 * s, halfSpan * 0.52),
      new THREE.Vector3(0, 0.05 * s, halfSpan),
    ]);
    const stave = new THREE.Mesh(
      bucket.trackGeom(new THREE.TubeGeometry(bowCurve, 28, 0.014 * s, 8, false)),
      oakMat,
    );
    const grip = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.019 * s, 0.019 * s, 0.14 * s, 10)),
      leatherMat,
    );
    grip.rotation.x = Math.PI / 2;
    grip.position.set(0, -0.095 * s, 0);

    const hornCapA = new THREE.Mesh(
      bucket.trackGeom(new THREE.ConeGeometry(0.016 * s, 0.05 * s, 8)),
      brassMat,
    );
    hornCapA.rotation.x = Math.PI / 2;
    hornCapA.position.set(0, 0.05 * s, halfSpan + 0.015 * s);
    const hornCapB = hornCapA.clone();
    hornCapB.rotation.x = -Math.PI / 2;
    hornCapB.position.set(0, 0.05 * s, -(halfSpan + 0.015 * s));

    const stringMat = bucket.makeMat({ color: '#e5e0d5', roughness: 0.5, metalness: 0.05 });
    const bowstring = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.0028 * s, 0.0028 * s, halfSpan * 2.0, 6)),
      stringMat,
    );
    bowstring.rotation.x = Math.PI / 2;
    bowstring.position.set(0, 0.05 * s, 0);

    root.add(stave, grip, hornCapA, hornCapB, bowstring);
    root.position.set(-wr * 0.65, -hl * 0.45, 0.01 * s);
  } else if (weapon === 'arrow') {
    // Oak arrow shaft with steel broadhead & crimson fletching gripped in hand.R.
    const fletchMat = bucket.makeMat({ color: '#b91c1c', roughness: 0.65, metalness: 0.05 });
    const len = 0.76 * s;
    const shaft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.006 * s, 0.006 * s, len, 8)),
      oakMat,
    );
    shaft.position.y = len * 0.36;
    const head = new THREE.Mesh(
      bucket.trackGeom(new THREE.ConeGeometry(0.016 * s, 0.065 * s, 4)),
      steelMat,
    );
    head.position.y = len * 0.86 + 0.03 * s;
    const fletch = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.032 * s, 0.085 * s, 0.004 * s)),
      fletchMat,
    );
    fletch.position.y = -0.02 * s;
    const fletch2 = fletch.clone();
    fletch2.rotation.y = Math.PI / 2;

    root.add(shaft, head, fletch, fletch2);
    root.position.set(wr * 0.60, -hl * 0.52, 0.01 * s);
    root.rotation.set(Math.PI * 0.48, 0, 0);
  } else if (weapon === 'arcane_wand') {
    // Tapered mage wand with glowing cyan crystal tip mounted in hand.R palm.
    const ebonyMat = bucket.makeMat({ color: '#2b2024', roughness: 0.55, metalness: 0.15 });
    const crystalMat = bucket.makeMat({
      color: '#7dd3fc',
      emissive: '#0ea5e9',
      emissiveIntensity: 1.5,
      roughness: 0.15,
      metalness: 0.25,
    });
    const rod = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.008 * s, 0.015 * s, 0.40 * s, 10)),
      ebonyMat,
    );
    rod.position.y = 0.14 * s;
    const collar = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.016 * s, 0.026 * s, 10)),
      brassMat,
    );
    collar.position.y = 0.33 * s;
    const gem = new THREE.Mesh(
      bucket.trackGeom(new THREE.OctahedronGeometry(0.028 * s, 0)),
      crystalMat,
    );
    gem.scale.y = 1.45;
    gem.position.y = 0.375 * s;

    root.add(rod, collar, gem);
    root.position.set(wr * 0.62, -hl * 0.52, 0.01 * s);
    root.rotation.set(Math.PI * 0.40, 0, 0);
  } else if (weapon === 'arcane_orb') {
    // Floating luminous rune orb & tilted containment ring hovering off the open left palm.
    const coreMat = bucket.makeMat({
      color: '#bae6fd',
      emissive: '#38bdf8',
      emissiveIntensity: 1.65,
      roughness: 0.12,
      metalness: 0.1,
    });
    const runeMat = bucket.makeMat({
      color: '#d8b4fe',
      emissive: '#a855f7',
      emissiveIntensity: 1.35,
      roughness: 0.2,
      metalness: 0.3,
    });
    const orb = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.068 * s, 16, 12)),
      coreMat,
    );
    const ring1 = new THREE.Mesh(
      bucket.trackGeom(new THREE.TorusGeometry(0.095 * s, 0.008 * s, 8, 24)),
      runeMat,
    );
    ring1.rotation.set(0.65, 0.35, 0);
    const ring2 = ring1.clone();
    ring2.rotation.set(-0.75, 0.85, 0.3);

    root.add(orb, ring1, ring2);
    root.position.set(-wr * 1.9, -hl * 0.55, 0.02 * s);
  } else if (weapon === 'potion_flask') {
    // Round ruby alchemist flask with brass neck collar and cork stopper in hand.R.
    const elixirMat = bucket.makeMat({
      color: '#fb7185',
      emissive: '#e11d48',
      emissiveIntensity: 0.85,
      roughness: 0.15,
      metalness: 0.1,
    });
    const corkMat = bucket.makeMat({ color: '#b48a5a', roughness: 0.85, metalness: 0.02 });
    const bulb = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.048 * s, 14, 12)),
      elixirMat,
    );
    bulb.position.y = -0.025 * s;
    const neck = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.015 * s, 0.018 * s, 0.055 * s, 10)),
      elixirMat,
    );
    neck.position.y = 0.032 * s;
    const rim = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.021 * s, 0.021 * s, 0.016 * s, 10)),
      brassMat,
    );
    rim.position.y = 0.058 * s;
    const cork = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.013 * s, 0.011 * s, 0.024 * s, 8)),
      corkMat,
    );
    cork.position.y = 0.072 * s;

    root.add(bulb, neck, rim, cork);
    // Bottle neck points toward thumb (+Z) so flexing the elbow raises the mouth toward the lips.
    root.position.set(wr * 0.72, -hl * 0.56, 0.01 * s);
    root.rotation.set(Math.PI * 0.45, 0, 0);
  } else if (weapon === 'lute') {
    // Varnished pear-bowl wooden lute held in hand.L and cradled across the chest.
    const bowlMat = bucket.makeMat({ color: '#7c3f1d', roughness: 0.48, metalness: 0.06 });
    const topMat = bucket.makeMat({ color: '#d6a468', roughness: 0.56, metalness: 0.04 });
    const holeMat = bucket.makeMat({ color: '#1f130d', roughness: 0.9, metalness: 0.02 });

    const bodyGroup = new THREE.Group();
    // Anchor neck midpoint directly at (0, 0, 0) so hand.L always grips the neck cleanly.
    const neck = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.042 * s, 0.36 * s, 0.024 * s)),
      bowlMat,
    );
    const pegbox = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.046 * s, 0.095 * s, 0.022 * s)),
      darkSteelMat,
    );
    pegbox.position.set(0, 0.22 * s, -0.022 * s);
    pegbox.rotation.x = -0.45;

    const bowl = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.145 * s, 16, 12)),
      bowlMat,
    );
    bowl.scale.set(0.92, 1.24, 0.52);
    bowl.position.set(0, -0.31 * s, -0.056 * s);

    const face = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.125 * s, 0.125 * s, 0.016 * s, 18)),
      topMat,
    );
    face.rotation.x = Math.PI / 2;
    face.scale.set(1.0, 1.0, 1.24);
    face.position.set(0, -0.31 * s, 0.012 * s);

    const hole = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.038 * s, 0.038 * s, 0.02 * s, 14)),
      holeMat,
    );
    hole.rotation.x = Math.PI / 2;
    hole.position.set(0, -0.29 * s, 0.014 * s);

    bodyGroup.add(bowl, face, hole, neck, pegbox);
    // Angle -Y (soundbox) across front of chest toward strumming hand.R while +Z faces forward.
    bodyGroup.rotation.set(-0.55, -0.45, Math.PI * 0.86);
    root.add(bodyGroup);
    root.position.set(-wr * 0.65, -hl * 0.45, 0);
  } else {
    // Open leather-bound spellbook seated on hand.L open palm with luminous rune page.
    const coverMat = bucket.makeMat({ color: '#5b1d24', roughness: 0.72, metalness: 0.10 });
    const pageMat = bucket.makeMat({ color: '#efe5c8', roughness: 0.88, metalness: 0.02 });
    const runePageMat = bucket.makeMat({
      color: '#7dd3fc',
      emissive: '#0284c7',
      emissiveIntensity: 1.2,
      roughness: 0.3,
      metalness: 0.1,
    });

    const book = new THREE.Group();
    const coverL = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.14 * s, 0.012 * s, 0.21 * s)),
      coverMat,
    );
    coverL.position.set(-0.068 * s, 0.008 * s, 0);
    coverL.rotation.z = -0.22;
    const coverR = coverL.clone();
    coverR.position.set(0.068 * s, 0.008 * s, 0);
    coverR.rotation.z = 0.22;

    const pagesL = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.125 * s, 0.024 * s, 0.19 * s)),
      pageMat,
    );
    pagesL.position.set(-0.064 * s, 0.022 * s, 0);
    pagesL.rotation.z = -0.22;
    const pagesR = pagesL.clone();
    pagesR.position.set(0.064 * s, 0.022 * s, 0);
    pagesR.rotation.z = 0.22;

    const runeRing = new THREE.Mesh(
      bucket.trackGeom(new THREE.RingGeometry(0.025 * s, 0.036 * s, 16)),
      runePageMat,
    );
    runeRing.rotation.x = -Math.PI / 2;
    runeRing.rotation.y = -0.22;
    runeRing.position.set(0.062 * s, 0.036 * s, 0);

    book.add(coverL, coverR, pagesL, pagesR, runeRing);
    // Orient open pages upward/toward face when hand.L lifts in read_spellbook.
    book.rotation.set(0.25, 0, Math.PI * 0.5);
    root.add(book);
    root.position.set(-wr * 1.4, -hl * 0.55, 0.02 * s);
  }

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return root;
}

/** Resolves `auto` held-prop mode into a concrete weapon or RPG prop for the current motion. */
export function resolveEffectiveHeldProp(
  mode: HeldPropId,
  presetId: string,
): Exclude<HeldPropId, 'auto'> {
  if (mode !== 'auto') return mode;
  if (presetId === 'forge_hammer') return 'hammer';
  if (presetId === 'bow_shoot') return 'bow_arrow';
  if (presetId === 'spell_cast') return 'arcane_focus';
  if (presetId === 'shield_block') return 'sword_buckler';
  if (presetId === 'drink_potion') return 'potion_flask';
  if (presetId === 'play_lute') return 'lute_prop';
  if (presetId === 'read_spellbook') return 'spellbook_prop';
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

/** Attaches the resolved held weapon or RPG prop cleanly to `hand.R` and/or `hand.L`. */
export function attachHeldPropsToCharacter(
  handle: PropAttachableCharacter,
  propId: Exclude<HeldPropId, 'auto'>,
): void {
  clearHeldProps(handle);
  if (propId === 'none') return;

  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');

  if (propId === 'bow_arrow') {
    if (handL) {
      const bow = buildHeldWeaponMesh('bow', handle.contract);
      bow.name = HELD_PROP_NODE_L;
      handL.add(bow);
    }
    if (handR) {
      const arrow = buildHeldWeaponMesh('arrow', handle.contract);
      arrow.name = HELD_PROP_NODE_R;
      handR.add(arrow);
    }
    return;
  }

  if (propId === 'arcane_focus') {
    if (handR) {
      const wand = buildHeldWeaponMesh('arcane_wand', handle.contract);
      wand.name = HELD_PROP_NODE_R;
      handR.add(wand);
    }
    if (handL) {
      const orb = buildHeldWeaponMesh('arcane_orb', handle.contract);
      orb.name = HELD_PROP_NODE_L;
      handL.add(orb);
    }
    return;
  }

  if (propId === 'lute_prop') {
    if (handL) {
      const lute = buildHeldWeaponMesh('lute', handle.contract);
      lute.name = HELD_PROP_NODE_L;
      handL.add(lute);
    }
    return;
  }

  if (propId === 'spellbook_prop') {
    if (handL) {
      const book = buildHeldWeaponMesh('spellbook', handle.contract);
      book.name = HELD_PROP_NODE_L;
      handL.add(book);
    }
    return;
  }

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

/**
 * Attaches independent right-hand and left-hand weapon/shield/focus meshes onto
 * `hand.R` and `hand.L` for live-game class starting kits and dynamic equipped gear.
 */
export function attachDualHandProps(
  handle: PropAttachableCharacter,
  rightItem: HeldWeaponMeshType | 'none',
  leftItem: HeldWeaponMeshType | 'none',
): void {
  clearHeldProps(handle);
  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');

  if (rightItem !== 'none' && handR) {
    const meshR = buildHeldWeaponMesh(rightItem, handle.contract);
    meshR.name = HELD_PROP_NODE_R;
    handR.add(meshR);
  }
  if (leftItem !== 'none' && handL) {
    const meshL = buildHeldWeaponMesh(leftItem, handle.contract);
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
    case 'potion_flask':
    case 'lute_prop':
    case 'spellbook_prop':
    case 'arcane_focus':
      return {
        tipReachFromHandM: 0.12 * s,
        strikeHitRadiusM: 0.36 * s,
        minStandoffM: 0.68 * s,
        optimalStandoffM: 0.82 * s,
      };
    case 'bow_arrow':
      return {
        tipReachFromHandM: 0.25 * s,
        strikeHitRadiusM: 0.42 * s,
        minStandoffM: 0.84 * s,
        optimalStandoffM: 1.00 * s,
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
