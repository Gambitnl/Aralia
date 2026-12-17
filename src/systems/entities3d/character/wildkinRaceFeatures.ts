// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 14:29:21
 * Dependents: systems/entities3d/character/wildkinGameBridge.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Applies per-race anatomical fitting, chromatic skin/eye tinting, hairless-
//   species toggles, armor material surface finishes + shoulder pauldrons,
//   fitted headgear (helmet, coif, cap), and 3D racial appendages (pointed
//   ears, horns, beard, tusks, tail, crest, halo, wings) onto any Wildkin M5
//   MetaHuman clone (`WildkinCharacterHandle`).
//
// WHY IT EXISTS:
//   Wildkin M5 templates arrive as human-proportioned base GLBs, while Aralia
//   supports 28+ species families (Dwarf, Elf, Tiefling, Dragonborn, Orc,
//   Halfling, Goliath, Genasi, Aasimar, etc.) and variable armor tiers.
//   Mounting anatomical appendages directly onto M5's canonical Engine #6 driver
//   bones (`head`, `chest`, `hips`, `upperArm.L/R`) guarantees identical bone
//   orientation (`+Y` up, `+Z` forward, `+X` left) across both Male and
//   Female models and keeps every race/class visual fit cohesive.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `wildkinGameBridge.ts` (`assembleWildkinGameEntity`).
//   Depends on: `EntityBlueprint`, `WildkinClassVisualKit`, and `WildkinCharacterHandle`.
// ============================================================================

import * as THREE from 'three';
import { canonicalM5Name } from './wildkinCloth';
import { sculptWildkinTail, sculptWildkinHorns, sculptBeard, sculptClovenLeg, sculptWildkinHead, sculptWildkinTorso, sculptWildkinWings } from './wildkinSpeciesAnatomy';
import type { EntityBlueprint } from '../types';
import type { WildkinClassVisualKit } from './wildkinClassKitData';
import type { WildkinCharacterHandle } from './wildkinMetaHumanAdapter';

// ============================================================================
// PER-CLONE MATERIAL ISOLATION & CHROMATIC SKIN / ARMOR STYLING
// ============================================================================

function ensureClonedMaterials(
  mesh: THREE.Mesh,
  ownedMaterials: Set<THREE.Material>,
): THREE.MeshStandardMaterial[] {
  const cloneOne = (mat: THREE.Material): THREE.Material => {
    const cloned = mat.userData?.__wildkinInstanceCloned ? mat : mat.clone();
    cloned.userData = { ...(cloned.userData ?? {}), __wildkinInstanceCloned: true };
    ownedMaterials.add(cloned);
    return cloned;
  };
  if (Array.isArray(mesh.material)) {
    mesh.material = mesh.material.map(cloneOne);
    return mesh.material as THREE.MeshStandardMaterial[];
  }
  if (mesh.material) {
    mesh.material = cloneOne(mesh.material);
    return [mesh.material as THREE.MeshStandardMaterial];
  }
  return [];
}

/** Detect strongly non-human hues (green/red/blue/purple/gold/stone) so Dragonborn, Tiefling & Orc skins read vividly. */
function isChromaticSkin(hex: string): boolean {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  const isWarmFleshHue = hsl.h >= 0.04 && hsl.h <= 0.12 && hsl.l > 0.36;
  return !isWarmFleshHue || hsl.s > 0.62;
}

// Wildkin's three hand-authored recipe centres (src/core/dwarf.js,
// gnome.js and goliath.js). Keep the values with the game so a clone
// does not need the separate authoring repo or a second race registry.
const fittedBuilds = {
  dwarf: { legs: .62, torso: .78, head: 1, width: 1.22, shoulders: 1.06, headWidth: 1.1, headDepth: 1.03 },
  gnome: { legs: .46, torso: .65, head: 1.18, width: .8, shoulders: .95, headWidth: 1.22, headDepth: 1.15 },
  goliath: { legs: 1, torso: 1.04, head: .94, width: 1.3, shoulders: 1.12, headWidth: 1.1, headDepth: 1.06 },
};

export function wildkinBuild(bp: EntityBlueprint) {
  const race = bp.characterMeta?.raceId ?? '';
  const shape = race === 'duergar' || /(^|_)dwarf$/.test(race) ? fittedBuilds.dwarf
    : /(^|_)gnome$/.test(race) ? fittedBuilds.gnome
    : /(^|_)goliath$/.test(race) ? fittedBuilds.goliath : undefined;
  const bulk = Number.isFinite(bp.frame.bulk) ? bp.frame.bulk : 1;
  const head = THREE.MathUtils.clamp(bp.frame.headScale ?? 1, .9, 1.3);
  if (!shape) {
    return {
      x: THREE.MathUtils.clamp(1 + (bulk - 1) * .34, .88, 1.18),
      z: THREE.MathUtils.clamp(1 + (bulk - 1) * .28, .9, 1.15),
      head,
    };
  }
  // raceBuild.js normalizes the leg, torso and head bands back to the
  // requested height. The exported rigs have fixed limb lengths, so apply
  // that ratio to girth and skull size while preserving their foot contacts.
  const height = .51 * shape.legs + .33 * shape.torso + .16 * shape.head;
  // The short rig already has a reduced stature. Limit the second widening
  // so its arms and head keep their silhouettes beside the torso.
  const girth = shape.width * THREE.MathUtils.clamp(1 + (bulk - 1) * .2, .93, 1.07) / height;
  const width = shape === fittedBuilds.dwarf ? Math.min(1.44, girth) : girth;
  const x = width * (1 + (shape.shoulders - 1) * .5);
  const z = width;
  const skull = Math.cbrt(shape.head * shape.headWidth * shape.headDepth / (x * z)) / height;
  return { x, z, head: THREE.MathUtils.clamp(skull, .88, 1.55) };
}

function trackAsset(
  obj: THREE.Object3D,
  ownedGeometries: Set<THREE.BufferGeometry>,
  ownedMaterials: Set<THREE.Material>,
): void {
  obj.traverse((node) => {
    const m = node as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.receiveShadow = true;
    if (m.geometry) ownedGeometries.add(m.geometry);
    if (Array.isArray(m.material)) {
      for (const mat of m.material) ownedMaterials.add(mat);
    } else if (m.material) {
      ownedMaterials.add(m.material);
    }
  });
}

// ============================================================================
// RACIAL ANATOMY + FITTED HEADGEAR / PAULDRON BUILDERS
// ============================================================================

function buildTusksGroup(scale: number, chinRelY: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'wildkin:race:tusks';
  const mat = new THREE.MeshStandardMaterial({ color: '#f7eed7', roughness: 0.35, metalness: 0.05 });
  const geo = new THREE.ConeGeometry(0.01 * scale, 0.044 * scale, 7);
  for (const side of [-1, 1] as const) {
    const tusk = new THREE.Mesh(geo, mat);
    tusk.position.set(side * 0.023 * scale, chinRelY + 0.034 * scale, 0.084 * scale);
    tusk.rotation.z = -side * 0.24;
    tusk.rotation.x = 0.28;
    g.add(tusk);
  }
  return g;
}

function buildCrestGroup(accentHex: string, scale: number, crownRelY: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'wildkin:race:crest';
  const mat = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.48, metalness: 0.18 });
  for (let i = 0; i < 4; i++) {
    // Seat each base in the skull, then sweep the tips towards the nape.
    const fin = new THREE.Mesh(new THREE.ConeGeometry(.021 * scale, (.109 - i * .007) * scale, 8), mat);
    fin.position.set(0, crownRelY - (.023 + i * .009) * scale, (.068 - i * .026) * scale);
    fin.rotation.x = -.25 - i * .18;
    fin.translateY(.035 * scale);
    g.add(fin);
  }
  return g;
}

function buildHaloGroup(scale: number, crownRelY: number): THREE.Group {
  const g = new THREE.Group();
  g.name = 'wildkin:race:halo';
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffd97a',
    emissive: '#f59e0b',
    emissiveIntensity: 0.75,
    metalness: 0.7,
    roughness: 0.25,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.092 * scale, 0.009 * scale, 8, 24), mat);
  ring.position.set(0, crownRelY + 0.068 * scale, -0.012 * scale);
  ring.rotation.x = Math.PI * 0.45;
  g.add(ring);
  return g;
}

function buildHeadgearGroup(
  kind: 'helmet' | 'coif' | 'cap',
  scale: number,
  eyeRelY: number,
  crownRelY: number,
): THREE.Group {
  const g = new THREE.Group();
  g.name = `wildkin:headgear:${kind}`;
  const isSteel = kind === 'helmet';
  const isCoif = kind === 'coif';
  const mat = new THREE.MeshStandardMaterial({
    color: isSteel ? '#9aa3b0' : isCoif ? '#68707d' : '#5e3c24',
    metalness: isSteel ? 0.82 : isCoif ? 0.68 : 0.1,
    roughness: isSteel ? 0.28 : isCoif ? 0.46 : 0.72,
  });

  const midY = (eyeRelY + crownRelY) * 0.5;
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.108 * scale, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58), mat);
  dome.position.set(0, midY + 0.015 * scale, -0.002 * scale);
  dome.scale.set(0.95, 1.08, 1.08);
  g.add(dome);

  if (isSteel) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.106 * scale, 0.108 * scale, 0.032 * scale, 16, 1, true), mat);
    band.position.set(0, eyeRelY + 0.018 * scale, -0.002 * scale);
    const nasal = new THREE.Mesh(new THREE.BoxGeometry(0.016 * scale, 0.056 * scale, 0.014 * scale), mat);
    nasal.position.set(0, eyeRelY + 0.002 * scale, 0.105 * scale);
    g.add(band, nasal);
  }
  return g;
}

function buildPauldronMesh(side: -1 | 1, scale: number, metalHex: string): THREE.Group {
  const g = new THREE.Group();
  g.name = `wildkin:armor:pauldron:${side > 0 ? 'L' : 'R'}`;
  const steelMat = new THREE.MeshStandardMaterial({
    color: metalHex,
    metalness: 0.78,
    roughness: 0.32,
    side: THREE.DoubleSide,
  });
  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(0.088 * scale, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54),
    steelMat,
  );
  cap.position.set(side * 0.018 * scale, 0.012 * scale, 0);
  cap.rotation.z = -side * 0.65;
  cap.scale.set(1.05, 0.86, 1.08);

  const rimMat = new THREE.MeshStandardMaterial({
    color: '#c9a24a',
    metalness: 0.82,
    roughness: 0.3,
  });
  const trim = new THREE.Mesh(new THREE.TorusGeometry(0.084 * scale, 0.007 * scale, 6, 16), rimMat);
  trim.rotation.x = Math.PI / 2;
  trim.position.set(side * 0.012 * scale, -0.012 * scale, 0);
  g.add(cap, trim);
  return g;
}

// ============================================================================
// PUBLIC ENTRY POINT
// ============================================================================

/**
 * Applies racial skin/eye colors, hair visibility, bone-attached racial parts
 * (ears, horns, tusks, beard, tail, crest, halo, wings), headgear, and armor
 * surface finish/pauldrons onto an assembled Wildkin M5 character handle.
 */
export function applyWildkinRaceAppearance(
  m5Handle: WildkinCharacterHandle,
  blueprint: EntityBlueprint,
  kit: WildkinClassVisualKit,
  ownedGeometries: Set<THREE.BufferGeometry>,
  ownedMaterials: Set<THREE.Material>,
): void {
  const scale = m5Handle.contract.measurements.heightM / 1.75;
  const skinHex = blueprint.palette.skinHex;
  const eyeHex = blueprint.palette.eyeHex;
  const hairHex = blueprint.palette.hairHex;
  const head = sculptWildkinHead(blueprint, scale);
  const hasHair = Boolean(hairHex) && !head;
  const chromatic = isChromaticSkin(skinHex);

  const hideHairForHeadwear =
    kit.clothShowcase.garments.hood || kit.headgear === 'helmet' || kit.headgear === 'coif';

  // Ensure M5 adapter piece flags also hide hair/eyebrows across every animation frame (e.g. Dragonborn).
  m5Handle.setWildkinPieceVisibility('hair', hasHair && !hideHairForHeadwear);
  m5Handle.setWildkinPieceVisibility('eyebrows', hasHair);

  const bodyMesh = m5Handle.body.bodyMesh as THREE.Mesh | undefined;
  m5Handle.root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;

    if (mesh === bodyMesh) {
      const mats = ensureClonedMaterials(mesh, ownedMaterials);
      for (const std of mats) {
        if (std.color instanceof THREE.Color) {
          // The baked human diffuse texture would put a flesh-coloured band
          // between a custom skull and its torso and turn grey hands pink.
          if (head) {
            std.map = null;
            std.color.set(head.name === 'wildkin:race:construct' ? '#626971' : skinHex);
            if (head.name === 'wildkin:race:construct') std.metalness = .65;
            if (head.name === 'wildkin:race:slime') std.roughness = .2;
            continue;
          }
          const tint = new THREE.Color('#ffffff').lerp(new THREE.Color(skinHex), chromatic ? 0.86 : 0.45);
          std.color.copy(tint);
        }
      }
      return;
    }

    const name = canonicalM5Name(mesh.name);
    if (name === 'Eyes' || mesh.name === 'mesh_1') {
      if (head) {
        mesh.visible = false;
        return;
      }
      const mats = ensureClonedMaterials(mesh, ownedMaterials);
      for (const std of mats) {
        if (std.color instanceof THREE.Color) {
          std.color.copy(new THREE.Color('#ffffff').lerp(new THREE.Color(eyeHex), 0.3));
        }
      }
      return;
    }

    if (name === 'Removable hair') {
      mesh.visible = hasHair && !hideHairForHeadwear;
      return;
    }

    if (name === 'Fitted eyebrows') {
      mesh.visible = hasHair;
      return;
    }

    if (name === 'Viking tunic') {
      const mats = ensureClonedMaterials(mesh, ownedMaterials);
      for (const std of mats) {
        if (kit.armorTier === 'heavy') {
          std.metalness = 0.62;
          std.roughness = 0.36;
        } else if (kit.armorTier === 'medium') {
          std.metalness = 0.35;
          std.roughness = 0.52;
        } else if (kit.armorTier === 'light') {
          std.metalness = 0.08;
          std.roughness = 0.68;
        } else {
          std.metalness = 0.02;
          std.roughness = 0.86;
        }
      }
    }
  });

  // Compute landmarks relative to M5 driver `head` bone (+Y up, +Z forward, +X left).
  const headBone = m5Handle.rig.boneByName.get('head');
  const hipsBone = m5Handle.rig.boneByName.get('hips');
  const chestBone = m5Handle.rig.boneByName.get('chest');

  // Measured in the two fitted GLBs relative to the driver bone. The general
  // anatomical contract describes a different head shape and eye line.
  const female = m5Handle.wildkinMetaHumanId === 'wildkin_female_3817';
  const eyeRelY = female ? .032 : .038;
  const crownRelY = female ? .13 : .142;
  const chinRelY = female ? -.063 : -.068;
  const jawFront = female ? .121 : .158;

  const partIds = new Set(blueprint.parts.map((p) => p.partId));

  if (headBone) {
    // M5 skins and the driver sockets live on different skeletons. The
    // character owns both bone trees, while the GLB geometry stays shared.
    const headScale = wildkinBuild(blueprint).head;
    const fittedHead = m5Handle.body.bodyMesh.skeleton.getBoneByName('head');
    if (fittedHead && !head) fittedHead.scale.multiplyScalar(headScale);
    if (head) {
      trackAsset(head, ownedGeometries, ownedMaterials);
      headBone.add(head);
    }

    for (const hornStyle of ['hornsCurved', 'hornsStraight', 'hornsRam'] as const) {
      // The bull skull carries its own wide ivory horns.
      if (partIds.has(hornStyle) && blueprint.characterMeta?.raceId !== 'minotaur') {
        const horns = sculptWildkinHorns(hornStyle, chromatic ? '#2d2424' : '#3a2d28', scale, crownRelY);
        trackAsset(horns, ownedGeometries, ownedMaterials);
        headBone.add(horns);
        break;
      }
    }

    if (!head && (partIds.has('beardMesh') || partIds.has('beardField'))) {
      const beard = sculptBeard(hairHex ?? '#4a3222', scale, chinRelY, jawFront);
      trackAsset(beard, ownedGeometries, ownedMaterials);
      headBone.add(beard);
    }

    if (!head && partIds.has('tuskJaw')) {
      const tusks = buildTusksGroup(scale, chinRelY);
      tusks.position.z = jawFront - .081 * scale;
      trackAsset(tusks, ownedGeometries, ownedMaterials);
      headBone.add(tusks);
    }

    if (partIds.has('crest')) {
      const crest = buildCrestGroup(chromatic ? skinHex : '#c97b3a', scale, crownRelY);
      trackAsset(crest, ownedGeometries, ownedMaterials);
      headBone.add(crest);
    }

    if (partIds.has('halo')) {
      const halo = buildHaloGroup(scale, crownRelY);
      trackAsset(halo, ownedGeometries, ownedMaterials);
      headBone.add(halo);
    }

    if (!head && (kit.headgear === 'helmet' || kit.headgear === 'coif' || kit.headgear === 'cap')) {
      const helm = buildHeadgearGroup(kit.headgear, scale, eyeRelY, crownRelY);
      trackAsset(helm, ownedGeometries, ownedMaterials);
      headBone.add(helm);
    }
    for (const child of headBone.children) {
      if (!child.name.startsWith('wildkin:')) continue;
      child.position.multiplyScalar(headScale);
      child.scale.multiplyScalar(headScale);
    }
  }

  if (chestBone) {
    const torso = sculptWildkinTorso(blueprint, scale);
    if (torso) {
      trackAsset(torso, ownedGeometries, ownedMaterials);
      chestBone.add(torso);
    }
  }

  if (blueprint.characterMeta?.raceId === 'satyr' || blueprint.characterMeta?.raceId === 'minotaur') {
    for (const section of ['foot','shin'] as const) {
      for (const side of ['L','R']) {
        const joint = m5Handle.rig.boneByName.get(section + '.' + side);
        if (!joint) continue;
        const piece = sculptClovenLeg(skinHex, scale, section);
        trackAsset(piece, ownedGeometries, ownedMaterials);
        joint.add(piece);
      }
    }
  }

  if (hipsBone && blueprint.characterMeta?.raceId !== 'centaur' && (partIds.has('tailThick') || partIds.has('tailThin'))) {
    const tail = sculptWildkinTail(skinHex, partIds.has('tailThick'), scale);
    if (blueprint.characterMeta?.raceId === 'satyr') tail.scale.multiply(new THREE.Vector3(1, .35, .48));
    trackAsset(tail, ownedGeometries, ownedMaterials);
    hipsBone.add(tail);
  }

  if (chestBone && (partIds.has('wingsFeathered') || partIds.has('wingsMembrane'))) {
    const wings = sculptWildkinWings(partIds.has('wingsFeathered'), skinHex, scale);
    trackAsset(wings, ownedGeometries, ownedMaterials);
    chestBone.add(wings);
  }

  // Heavy plate/chainmail armor fits curved steel pauldrons onto upperArm.L/R so unequipping Torso visibly removes them.
  if (kit.armorTier === 'heavy' && kit.garmentVisibility.tunic) {
    const armL = m5Handle.rig.boneByName.get('upperArm.L');
    const armR = m5Handle.rig.boneByName.get('upperArm.R');
    if (armL) {
      const pL = buildPauldronMesh(1, scale, blueprint.palette.metalHex || '#9aa3b0');
      trackAsset(pL, ownedGeometries, ownedMaterials);
      armL.add(pL);
    }
    if (armR) {
      const pR = buildPauldronMesh(-1, scale, blueprint.palette.metalHex || '#9aa3b0');
      trackAsset(pR, ownedGeometries, ownedMaterials);
      armR.add(pR);
    }
  }
}
