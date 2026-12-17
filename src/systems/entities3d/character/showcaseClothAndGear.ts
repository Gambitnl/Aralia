/**
 * @file showcaseClothAndGear.ts — Multi-Garment Cloth Showcase & Chest-Skinned Slung Gear
 *
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   1. Defines toggleable simulated cloth garments (`cloak`, `robe`, `hood`,
 *      `tabard`, `skirt`) and chest-skinned slung back gear (`quiver`, `lute`,
 *      `back_shield`), plus quick archetype presets (`ranger`, `archmage`,
 *      `paladin`, `bard`).
 *   2. Builds merged, vertex-colored PBR `SkinnedMesh` props (`buildSkinnedSlungGearMeshes`)
 *      weighted cleanly to the character's chest spine bone so Live 3D SDF and
 *      Jolt Surface colliders naturally drape flowing cloth OVER carried gear
 *      with real Coulomb friction.
 *   3. Builds extra simulated `ClothGarment` layers (`robe`, `hood`, `tabard`,
 *      `skirt`) on BOTH Wildkin M5 MetaHumans and Engine #6 Procedural characters,
 *      with automatic inner/outer layer ordering so multi-garment stacks don't
 *      clip through each other or the body.
 *
 * WHY IT EXISTS:
 *   Previously only the Wildkin cloak was wired to live cloth in Entity Forge,
 *   while `robePanel`, `hoodPanel`, `tabardPanel`, and `skirtPanel` already
 *   existed in `garmentPanels.ts`. Putting the shared showcase builder here
 *   keeps `wildkinMetaHumanAdapter.ts` and `CharacterEngine6Studio.tsx` lean and
 *   gives both character paths one unified showcase API.
 * ============================================================================
 */

import * as THREE from 'three';
import {
  bipedClothColliders,
  defaultClothMargins,
  type ClothCollider,
} from '../three/cloth/bodyColliders';
import { ClothGarment } from '../three/cloth/clothGarment';
import { JoltClothGarment } from '../three/cloth/joltClothGarment';
import { NedoClothGarment } from '../three/cloth/nedoClothGarment';
import type { ClothEngine } from '../three/assembleEntity';
import type { ClothSdfColliderSet } from '../three/cloth/sdfColliders';
import {
  hoodPanel,
  robePanel,
  skirtPanel,
  tabardPanel,
  type ClothPanel,
} from '../three/cloth/garmentPanels';
import {
  BIPED_BONE_PARENT,
  type BipedBoneName,
  type BipedRestPose,
} from '../three/skeletonBuilder';
import { toonMaterial } from '../three/toon';
import type { AnatomicalContract } from './anatomicalContract';

// ============================================================================
// SECTION 1: SHOWCASE CONFIGURATION TYPES & ARCHETYPE PRESETS
// ============================================================================

export type ShowcaseClothGarmentId = 'cloak' | 'robe' | 'hood' | 'tabard' | 'skirt';
export type ShowcaseSlungGearId = 'quiver' | 'lute' | 'back_shield';
export type ShowcasePresetId = 'cloak_only' | 'ranger' | 'archmage' | 'paladin' | 'bard';

export interface ClothShowcaseConfig {
  garments: Record<ShowcaseClothGarmentId, boolean>;
  slungGear: Record<ShowcaseSlungGearId, boolean>;
}

export const SHOWCASE_GARMENT_ITEMS: ReadonlyArray<{
  id: ShowcaseClothGarmentId;
  label: string;
  layer: 'inner' | 'outer';
}> = [
  { id: 'cloak', label: 'Cloak', layer: 'outer' },
  { id: 'robe', label: 'Wizard Robe', layer: 'inner' },
  { id: 'hood', label: 'Hood', layer: 'outer' },
  { id: 'tabard', label: 'Tabard', layer: 'inner' },
  { id: 'skirt', label: 'Skirt', layer: 'inner' },
];

export const SHOWCASE_SLUNG_GEAR_ITEMS: ReadonlyArray<{
  id: ShowcaseSlungGearId;
  label: string;
}> = [
  { id: 'quiver', label: 'Quiver' },
  { id: 'lute', label: 'Lute' },
  { id: 'back_shield', label: 'Back-Shield' },
];

export const SHOWCASE_PRESETS: ReadonlyArray<{
  id: ShowcasePresetId;
  label: string;
  config: ClothShowcaseConfig;
}> = [
  {
    id: 'cloak_only',
    label: 'Cloak Only',
    config: {
      garments: { cloak: true, robe: false, hood: false, tabard: false, skirt: false },
      slungGear: { quiver: false, lute: false, back_shield: false },
    },
  },
  {
    id: 'ranger',
    label: 'Ranger',
    config: {
      garments: { cloak: true, robe: false, hood: true, tabard: false, skirt: false },
      slungGear: { quiver: true, lute: false, back_shield: false },
    },
  },
  {
    id: 'archmage',
    label: 'Archmage',
    config: {
      garments: { cloak: true, robe: true, hood: true, tabard: false, skirt: false },
      slungGear: { quiver: false, lute: false, back_shield: false },
    },
  },
  {
    id: 'paladin',
    label: 'Paladin',
    config: {
      garments: { cloak: true, robe: false, hood: false, tabard: true, skirt: false },
      slungGear: { quiver: false, lute: false, back_shield: true },
    },
  },
  {
    id: 'bard',
    label: 'Bard',
    config: {
      garments: { cloak: true, robe: false, hood: false, tabard: false, skirt: true },
      slungGear: { quiver: false, lute: true, back_shield: false },
    },
  },
];

export function createDefaultClothShowcaseConfig(cloakEnabled = false): ClothShowcaseConfig {
  return {
    garments: {
      cloak: cloakEnabled,
      robe: false,
      hood: false,
      tabard: false,
      skirt: false,
    },
    slungGear: {
      quiver: false,
      lute: false,
      back_shield: false,
    },
  };
}

export function cloneClothShowcaseConfig(cfg: ClothShowcaseConfig): ClothShowcaseConfig {
  return {
    garments: { ...cfg.garments },
    slungGear: { ...cfg.slungGear },
  };
}

export function getShowcasePresetConfig(presetId: ShowcasePresetId): ClothShowcaseConfig {
  const found = SHOWCASE_PRESETS.find((p) => p.id === presetId);
  return cloneClothShowcaseConfig(found ? found.config : createDefaultClothShowcaseConfig(true));
}

export function showcaseConfigSignature(cfg: ClothShowcaseConfig): string {
  const g = SHOWCASE_GARMENT_ITEMS.map((i) => `${i.id}:${cfg.garments[i.id] ? 1 : 0}`).join(',');
  const s = SHOWCASE_SLUNG_GEAR_ITEMS.map((i) => `${i.id}:${cfg.slungGear[i.id] ? 1 : 0}`).join(',');
  return `${g}|${s}`;
}

export function hasExtraShowcaseCloth(cfg: ClothShowcaseConfig): boolean {
  return Boolean(
    cfg.garments.robe || cfg.garments.hood || cfg.garments.tabard || cfg.garments.skirt,
  );
}

// ============================================================================
// SECTION 2: ENGINE #6 BONE RESOLVER & CLOTH COLLIDER FITTER
// ============================================================================

const ENGINE6_BONE_NAMES: Partial<Record<BipedBoneName, string>> = {
  root: 'hips',
  pelvis: 'hips',
  chest: 'chest',
  neck: 'neck',
  head: 'head',
  clavicleL: 'clavicle.L',
  upperArmL: 'upperArm.L',
  foreArmL: 'foreArm.L',
  handL: 'hand.L',
  clavicleR: 'clavicle.R',
  upperArmR: 'upperArm.R',
  foreArmR: 'foreArm.R',
  handR: 'hand.R',
  thighL: 'thigh.L',
  shinL: 'shin.L',
  footL: 'foot.L',
  thighR: 'thigh.R',
  shinR: 'shin.R',
  footR: 'foot.R',
};

/** Maps shared cloth `BipedBoneName` keys onto Engine #6 procedural skeleton bone names. */
export function engine6BoneResolver(name: BipedBoneName): string {
  return ENGINE6_BONE_NAMES[name] ?? name;
}

/**
 * Fits shared `ClothCollider`s directly onto an Engine #6 procedural character's
 * bind-pose `SkinnedMesh` so Multi-Garment Showcase works identically on all
 * 116 procedural races as well as Wildkin M5.
 */
export function buildEngine6ClothColliders(
  bodyMesh: THREE.SkinnedMesh,
  contract: AnatomicalContract,
): ClothCollider[] {
  const h = contract.measurements.heightM;
  const byName = new Map(bodyMesh.skeleton.bones.map((b, i) => [b.name, i]));
  const inv = new THREE.Matrix4();
  const bindPos = (boneName: string, fallback: [number, number, number]): [number, number, number] => {
    const idx = byName.get(boneName);
    if (idx !== undefined) {
      inv.copy(bodyMesh.skeleton.boneInverses[idx]).invert();
      const v = new THREE.Vector3().setFromMatrixPosition(inv);
      return [v.x, v.y, v.z];
    }
    return fallback;
  };

  const hips = bindPos('hips', contract.jointMap['hips']?.worldPos ?? [0, h * 0.52, 0]);
  const spine = bindPos('spine', contract.jointMap['spine']?.worldPos ?? [0, h * 0.62, 0]);
  const chest = bindPos('chest', contract.jointMap['chest']?.worldPos ?? [0, h * 0.74, 0]);
  const neck = bindPos('neck', contract.jointMap['neck']?.worldPos ?? [0, h * 0.84, 0]);
  const head = bindPos('head', contract.jointMap['head']?.worldPos ?? [0, h * 0.91, 0]);
  const shL = bindPos('upperArm.L', contract.jointMap['upperArm.L']?.worldPos ?? [-h * 0.14, chest[1], 0]);
  const elL = bindPos('foreArm.L', contract.jointMap['foreArm.L']?.worldPos ?? [-h * 0.15, h * 0.58, 0]);
  const wrL = bindPos('hand.L', contract.jointMap['hand.L']?.worldPos ?? [-h * 0.15, h * 0.45, 0]);
  const shR = bindPos('upperArm.R', contract.jointMap['upperArm.R']?.worldPos ?? [h * 0.14, chest[1], 0]);
  const elR = bindPos('foreArm.R', contract.jointMap['foreArm.R']?.worldPos ?? [h * 0.15, h * 0.58, 0]);
  const wrR = bindPos('hand.R', contract.jointMap['hand.R']?.worldPos ?? [h * 0.15, h * 0.45, 0]);
  const thL = bindPos('thigh.L', contract.jointMap['thigh.L']?.worldPos ?? [-h * 0.06, hips[1] - 0.03, 0]);
  const knL = bindPos('shin.L', contract.jointMap['shin.L']?.worldPos ?? [-h * 0.06, h * 0.27, 0]);
  const akL = bindPos('foot.L', contract.jointMap['foot.L']?.worldPos ?? [-h * 0.06, h * 0.04, 0]);
  const thR = bindPos('thigh.R', contract.jointMap['thigh.R']?.worldPos ?? [h * 0.06, hips[1] - 0.03, 0]);
  const knR = bindPos('shin.R', contract.jointMap['shin.R']?.worldPos ?? [h * 0.06, h * 0.27, 0]);
  const akR = bindPos('foot.R', contract.jointMap['foot.R']?.worldPos ?? [h * 0.06, h * 0.04, 0]);

  const restPose: BipedRestPose = {
    segments: [
      { id: 'torso.pelvis', bone: 'pelvis', a: hips, b: spine, r0: h * 0.08, r1: h * 0.075 },
      { id: 'torso.chest', bone: 'chest', a: spine, b: neck, r0: h * 0.075, r1: h * 0.09 },
      { id: 'neck', bone: 'neck', a: neck, b: head, r0: h * 0.038, r1: h * 0.036 },
      { id: 'armL.upper', bone: 'upperArmL', a: shL, b: elL, r0: h * 0.034, r1: h * 0.028 },
      { id: 'armL.fore', bone: 'foreArmL', a: elL, b: wrL, r0: h * 0.028, r1: h * 0.022 },
      { id: 'armR.upper', bone: 'upperArmR', a: shR, b: elR, r0: h * 0.034, r1: h * 0.028 },
      { id: 'armR.fore', bone: 'foreArmR', a: elR, b: wrR, r0: h * 0.028, r1: h * 0.022 },
      { id: 'handL.palm', bone: 'handL', a: wrL, b: [wrL[0], wrL[1] - h * 0.06, wrL[2]], r0: h * 0.022, r1: h * 0.018 },
      { id: 'handR.palm', bone: 'handR', a: wrR, b: [wrR[0], wrR[1] - h * 0.06, wrR[2]], r0: h * 0.022, r1: h * 0.018 },
      { id: 'legL.thigh', bone: 'thighL', a: thL, b: knL, r0: h * 0.056, r1: h * 0.042 },
      { id: 'legL.shin', bone: 'shinL', a: knL, b: akL, r0: h * 0.042, r1: h * 0.030 },
      { id: 'footL', bone: 'footL', a: akL, b: [akL[0], Math.max(0.01, akL[1] - h * 0.02), akL[2] + h * 0.09], r0: h * 0.036, r1: h * 0.028 },
      { id: 'legR.thigh', bone: 'thighR', a: thR, b: knR, r0: h * 0.056, r1: h * 0.042 },
      { id: 'legR.shin', bone: 'shinR', a: knR, b: akR, r0: h * 0.042, r1: h * 0.030 },
      { id: 'footR', bone: 'footR', a: akR, b: [akR[0], Math.max(0.01, akR[1] - h * 0.02), akR[2] + h * 0.09], r0: h * 0.036, r1: h * 0.028 },
    ],
    balls: [
      { id: 'head', bone: 'head', center: [head[0], head[1] + h * 0.05, head[2]], r: h * 0.072 },
      { id: 'deltoidL', bone: 'clavicleL', center: shL, r: h * 0.042 },
      { id: 'deltoidR', bone: 'clavicleR', center: shR, r: h * 0.042 },
    ],
  };

  const hipsIdx = byName.get('hips') ?? 0;
  const handLIdx = byName.get('hand.L') ?? hipsIdx;
  const handRIdx = byName.get('hand.R') ?? hipsIdx;
  const boneIndex = new Map<BipedBoneName, number>();
  for (const biped of Object.keys(BIPED_BONE_PARENT) as BipedBoneName[]) {
    const mapped = ENGINE6_BONE_NAMES[biped];
    if (mapped !== undefined && byName.has(mapped)) {
      boneIndex.set(biped, byName.get(mapped)!);
    } else if (biped.startsWith('thumbL') || biped.startsWith('fingerL')) {
      boneIndex.set(biped, handLIdx);
    } else if (biped.startsWith('thumbR') || biped.startsWith('fingerR')) {
      boneIndex.set(biped, handRIdx);
    } else {
      boneIndex.set(biped, hipsIdx);
    }
  }
  const cover = new Map<number, BipedBoneName>();
  const spineIdx = byName.get('spine');
  if (spineIdx !== undefined) {
    cover.set(spineIdx, 'chest');
  }
  const pseudoFrame = {
    heightFt: contract.params.statureFt,
    bulk: contract.params.build,
    limbLengthFt: contract.measurements.inseamM / 0.3048,
    shoulderWidthFt: Math.max(1.0, Math.hypot(shR[0] - shL[0], shR[2] - shL[2]) / 0.3048),
    headScale: 1,
  } as unknown as Parameters<typeof bipedClothColliders>[0];

  const margins = defaultClothMargins(h);
  return bipedClothColliders(pseudoFrame, restPose, boneIndex, bodyMesh.geometry, margins, cover);
}

// ============================================================================
// SECTION 3: CHEST-SKINNED SLUNG GEAR MESH BUILDER (QUIVER, LUTE, BACK-SHIELD)
// ============================================================================

interface ColoredPart {
  geom: THREE.BufferGeometry;
  color: string;
}

/** Merges transformed primitive parts into one chest-weighted `SkinnedMesh` so
 * Live 3D SDF & Jolt colliders automatically see every triangle of carried gear. */
function buildChestWeightedSkinnedMesh(
  parts: readonly ColoredPart[],
  bodyMesh: THREE.SkinnedMesh,
  chestBoneIndex: number,
  name: string,
): THREE.SkinnedMesh {
  const nonIndexed = parts.map((p) => {
    const g = p.geom.index ? p.geom.toNonIndexed() : p.geom.clone();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    p.geom.dispose();
    return { g, color: new THREE.Color(p.color) };
  });

  let totalVerts = 0;
  for (const entry of nonIndexed) {
    totalVerts += entry.g.getAttribute('position').count;
  }

  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);
  const siArr = new Uint16Array(totalVerts * 4);
  const swArr = new Float32Array(totalVerts * 4);

  let cursor = 0;
  for (const entry of nonIndexed) {
    const pAttr = entry.g.getAttribute('position');
    const nAttr = entry.g.getAttribute('normal');
    const count = pAttr.count;
    for (let i = 0; i < count; i++) {
      const vi = cursor + i;
      const o3 = vi * 3;
      const o4 = vi * 4;
      posArr[o3] = pAttr.getX(i);
      posArr[o3 + 1] = pAttr.getY(i);
      posArr[o3 + 2] = pAttr.getZ(i);
      normArr[o3] = nAttr.getX(i);
      normArr[o3 + 1] = nAttr.getY(i);
      normArr[o3 + 2] = nAttr.getZ(i);
      colArr[o3] = entry.color.r;
      colArr[o3 + 1] = entry.color.g;
      colArr[o3 + 2] = entry.color.b;
      siArr[o4] = chestBoneIndex;
      swArr[o4] = 1;
    }
    cursor += count;
    entry.g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  merged.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(siArr, 4));
  merged.setAttribute('skinWeight', new THREE.BufferAttribute(swArr, 4));
  merged.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.22,
  });
  const mesh = new THREE.SkinnedMesh(merged, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(bodyMesh.skeleton, bodyMesh.bindMatrix);
  return mesh;
}

/** Transforms a temporary local group of meshes into bind space ready for `buildChestWeightedSkinnedMesh`. */
function bakeGroupParts(group: THREE.Group): ColoredPart[] {
  group.updateMatrixWorld(true);
  const parts: ColoredPart[] = [];
  group.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrixWorld);
    const hex = (m.userData as { colorHex?: string }).colorHex ?? '#6b472b';
    parts.push({ geom: g, color: hex });
  });
  return parts;
}

function makeSubMesh(geom: THREE.BufferGeometry, colorHex: string): THREE.Mesh {
  const m = new THREE.Mesh(geom);
  m.userData.colorHex = colorHex;
  return m;
}

/** Computes the bind-space rear face Z and mid-chest Y of `torso.chest` so slung
 * gear seats flush behind the upper back before the cape lays over top of it. */
function chestBackAnchorBindSpace(
  colliders: readonly ClothCollider[],
  heightM: number,
): { backZ: number; midY: number; chestX: number } {
  const chest = colliders.find((c) => c.id === 'torso.chest');
  if (!chest) {
    return { backZ: -0.095 * heightM, midY: 0.72 * heightM, chestX: 0 };
  }
  const midY = 0.5 * (chest.a[1] + chest.b[1]);
  const chestX = 0.5 * (chest.a[0] + chest.b[0]);
  const maxHz = Math.max(...chest.hz);
  const minCz = Math.min(...chest.cz);
  const backZ = 0.5 * (chest.a[2] + chest.b[2]) + minCz - maxHz;
  return { backZ, midY, chestX };
}

export interface SlungGearAssembly {
  meshes: THREE.SkinnedMesh[];
  dispose(): void;
}

/**
 * Builds chest-weighted `SkinnedMesh` back gear (`quiver`, `lute`, `back_shield`)
 * in bind space so Live 3D SDF & Jolt colliders deform and collide capes cleanly over them.
 */
export function buildSkinnedSlungGearMeshes(
  activeGear: readonly ShowcaseSlungGearId[],
  bodyMesh: THREE.SkinnedMesh,
  chestBoneIndex: number,
  heightM: number,
  colliders: readonly ClothCollider[],
): SlungGearAssembly {
  if (activeGear.length === 0) {
    return { meshes: [], dispose: () => {} };
  }
  const s = heightM / 1.75;
  const { backZ, midY, chestX } = chestBackAnchorBindSpace(colliders, heightM);
  const meshes: THREE.SkinnedMesh[] = [];

  for (const gearId of activeGear) {
    const tmp = new THREE.Group();

    if (gearId === 'quiver') {
      // Diagonal leather quiver + brass rims + 5 protruding fletched arrows over right shoulder.
      const g = new THREE.Group();
      g.position.set(chestX + 0.04 * s, midY + 0.02 * s, backZ - 0.048 * s);
      g.rotation.z = -0.36;

      const body = makeSubMesh(new THREE.CylinderGeometry(0.052 * s, 0.040 * s, 0.44 * s, 12), '#54321c');
      const rimTop = makeSubMesh(new THREE.CylinderGeometry(0.056 * s, 0.055 * s, 0.028 * s, 12), '#c9a24a');
      rimTop.position.y = 0.21 * s;
      const rimBot = makeSubMesh(new THREE.CylinderGeometry(0.043 * s, 0.042 * s, 0.032 * s, 12), '#c9a24a');
      rimBot.position.y = -0.21 * s;
      g.add(body, rimTop, rimBot);

      for (let a = 0; a < 5; a++) {
        const ang = (a / 5) * Math.PI * 2;
        const rx = Math.cos(ang) * 0.024 * s;
        const rz = Math.sin(ang) * 0.024 * s;
        const shaft = makeSubMesh(new THREE.CylinderGeometry(0.005 * s, 0.005 * s, 0.24 * s, 6), '#9e7346');
        shaft.position.set(rx, 0.30 * s, rz);
        const fletch = makeSubMesh(new THREE.BoxGeometry(0.026 * s, 0.06 * s, 0.004 * s), '#b91c1c');
        fletch.position.set(rx, 0.39 * s, rz);
        fletch.rotation.y = ang;
        g.add(shaft, fletch);
      }
      tmp.add(g);
      meshes.push(buildChestWeightedSkinnedMesh(bakeGroupParts(tmp), bodyMesh, chestBoneIndex, 'showcase:gear:quiver'));
    } else if (gearId === 'lute') {
      // Acoustic wooden lute slung diagonally across back behind the left shoulder.
      const g = new THREE.Group();
      g.position.set(chestX - 0.03 * s, midY - 0.01 * s, backZ - 0.068 * s);
      g.rotation.set(0.06, 0, 0.42);

      const bowl = makeSubMesh(new THREE.SphereGeometry(0.145 * s, 16, 12), '#7c3f1d');
      bowl.scale.set(0.92, 1.24, 0.52);
      const top = makeSubMesh(new THREE.CylinderGeometry(0.125 * s, 0.125 * s, 0.018 * s, 18), '#d6a468');
      top.rotation.x = Math.PI / 2;
      top.scale.set(1.0, 1.0, 1.24);
      top.position.z = -0.056 * s;
      const hole = makeSubMesh(new THREE.CylinderGeometry(0.038 * s, 0.038 * s, 0.02 * s, 14), '#1f130d');
      hole.rotation.x = Math.PI / 2;
      hole.position.set(0, 0.02 * s, -0.058 * s);
      const neck = makeSubMesh(new THREE.BoxGeometry(0.042 * s, 0.36 * s, 0.024 * s), '#633015');
      neck.position.set(0, 0.29 * s, -0.035 * s);
      const pegbox = makeSubMesh(new THREE.BoxGeometry(0.048 * s, 0.095 * s, 0.024 * s), '#2e221d');
      pegbox.position.set(0, 0.48 * s, -0.015 * s);
      pegbox.rotation.x = 0.40;
      g.add(bowl, top, hole, neck, pegbox);
      tmp.add(g);
      meshes.push(buildChestWeightedSkinnedMesh(bakeGroupParts(tmp), bodyMesh, chestBoneIndex, 'showcase:gear:lute'));
    } else if (gearId === 'back_shield') {
      // Iron-rimmed heraldic round shield strapped flush across the upper back.
      const g = new THREE.Group();
      const offsetZ = activeGear.includes('quiver') || activeGear.includes('lute') ? -0.105 * s : -0.048 * s;
      g.position.set(chestX, midY + 0.01 * s, backZ + offsetZ);

      const disc = makeSubMesh(new THREE.CylinderGeometry(0.26 * s, 0.26 * s, 0.028 * s, 22), '#5c3c22');
      disc.rotation.x = Math.PI / 2;
      const rim = makeSubMesh(new THREE.TorusGeometry(0.26 * s, 0.018 * s, 8, 24), '#6b7280');
      const boss = makeSubMesh(new THREE.SphereGeometry(0.068 * s, 14, 10), '#d4a64a');
      boss.scale.z = 0.55;
      boss.position.z = -0.020 * s;
      const bar = makeSubMesh(new THREE.BoxGeometry(0.46 * s, 0.045 * s, 0.032 * s), '#991b1b');
      g.add(disc, rim, boss, bar);
      tmp.add(g);
      meshes.push(
        buildChestWeightedSkinnedMesh(bakeGroupParts(tmp), bodyMesh, chestBoneIndex, 'showcase:gear:back_shield'),
      );
    }
  }

  return {
    meshes,
    dispose() {
      for (const m of meshes) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    },
  };
}

// ============================================================================
// SECTION 4: MULTI-GARMENT CLOTH LAYER STACK BUILDER
// ============================================================================

const GARMENT_COLORS: Record<
  Exclude<ShowcaseClothGarmentId, 'cloak'>,
  { outer: string; lining: string }
> = {
  robe: { outer: '#27365e', lining: '#161f38' },
  hood: { outer: '#6d252b', lining: '#381317' },
  tabard: { outer: '#b58932', lining: '#594216' },
  skirt: { outer: '#2c4a38', lining: '#182b20' },
};

export interface ExtraClothBuildOptions {
  bodyMesh: THREE.SkinnedMesh;
  colliders: readonly ClothCollider[];
  colliderMeshes: readonly THREE.SkinnedMesh[];
  ground: THREE.Object3D;
  heightM: number;
  boneNameOf: (name: BipedBoneName) => string;
  clothEngine?: ClothEngine;
  sdfColliders?: ClothSdfColliderSet | null;
}

/**
 * Builds the requested extra simulated garments (`robe`, `hood`, `tabard`, `skirt`)
 * using shared panel cuts in `garmentPanels.ts` and routes them through the
 * active cloth engine (`gpu`, `jolt`, or `nedo`) against worn outfit + slung gear.
 */
export function buildExtraShowcaseGarments(
  cfg: ClothShowcaseConfig,
  opts: ExtraClothBuildOptions,
): Array<ClothGarment | JoltClothGarment | NedoClothGarment> {
  const { bodyMesh, colliders, colliderMeshes, ground, heightM, boneNameOf, clothEngine, sdfColliders } = opts;
  const specs: Array<{ panel: ClothPanel; colorHex: string; liningHex: string; layerCols: ClothCollider[] }> = [];

  const innerActive = Boolean(cfg.garments.robe || cfg.garments.skirt || cfg.garments.tabard);
  const waistClearCols = colliders.map((c) =>
    c.id === 'torso.pelvis' || c.id === 'legL.thigh' || c.id === 'legR.thigh'
      ? { ...c, hx: c.hx.map((v) => v + 0.018), hz: c.hz.map((v) => v + 0.018) }
      : c,
  );
  const outerCols = colliders.map((c) => {
    if (c.id === 'head' || c.id === 'neck') {
      const topPad = c.id === 'head' ? 0.016 : 0;
      return {
        ...c,
        b: [c.b[0], c.b[1] + topPad, c.b[2]] as [number, number, number],
        hx: c.hx.map((v) => v + (c.id === 'head' ? 0.018 : 0.010)),
        hz: c.hz.map((v) => v + (c.id === 'head' ? 0.018 : 0.010)),
      };
    }
    if (innerActive && (c.id.startsWith('torso.') || c.id.startsWith('leg'))) {
      return { ...c, hx: c.hx.map((v) => v + 0.006), hz: c.hz.map((v) => v + 0.006) };
    }
    return c;
  });

  if (cfg.garments.robe) {
    specs.push({
      panel: robePanel(waistClearCols, heightM, { length: 'ankle', flare: 1.72, spacingFactor: 0.030 }),
      colorHex: GARMENT_COLORS.robe.outer,
      liningHex: GARMENT_COLORS.robe.lining,
      layerCols: waistClearCols,
    });
  }
  if (cfg.garments.skirt && !cfg.garments.robe) {
    specs.push({
      panel: skirtPanel(waistClearCols, heightM, { length: 'knee', flare: 1.56, spacingFactor: 0.028 }),
      colorHex: GARMENT_COLORS.skirt.outer,
      liningHex: GARMENT_COLORS.skirt.lining,
      layerCols: waistClearCols,
    });
  }
  if (cfg.garments.tabard) {
    // Tabard hangs clean in front and back without colliding through inner waist tubes.
    const tabCols = innerActive
      ? colliders.map((c) =>
          c.id.startsWith('torso.') || c.id.startsWith('leg')
            ? { ...c, hx: c.hx.map((v) => v + 0.005), hz: c.hz.map((v) => v + 0.005) }
            : c,
        )
      : [...colliders];
    specs.push({
      panel: tabardPanel(tabCols, heightM, { side: 'front', length: 'knee', spacingFactor: 0.026 }),
      colorHex: GARMENT_COLORS.tabard.outer,
      liningHex: GARMENT_COLORS.tabard.lining,
      layerCols: tabCols,
    });
    specs.push({
      panel: tabardPanel(tabCols, heightM, { side: 'back', length: 'knee', spacingFactor: 0.026 }),
      colorHex: GARMENT_COLORS.tabard.outer,
      liningHex: GARMENT_COLORS.tabard.lining,
      layerCols: tabCols,
    });
  }
  if (cfg.garments.hood) {
    specs.push({
      panel: hoodPanel(outerCols, heightM, { spacingFactor: 0.024 }),
      colorHex: GARMENT_COLORS.hood.outer,
      liningHex: GARMENT_COLORS.hood.lining,
      layerCols: outerCols,
    });
  }

  const innerColliderMeshes = colliderMeshes.filter((m) => !m.name.startsWith('showcase:gear:'));
  const out: Array<ClothGarment | JoltClothGarment | NedoClothGarment> = [];
  for (const s of specs) {
    const isOuter = (s.panel.layer ?? 0) >= 1;
    const isWrapLower = s.panel.kind === 'robe' || s.panel.kind === 'skirt';
    const isInnerTorsoPanel = s.panel.kind === 'tabard';
    const baseMargin = Math.max(0.0052, 0.0032 * heightM);
    const garmentOpts = {
      colorHex: s.colorHex,
      liningHex: s.liningHex,
      sdfColliders: sdfColliders ?? null,
      // Tabard hangs tight against armor inside slung back gear (back_shield/quiver) and cape.
      colliderMeshes: isInnerTorsoPanel ? innerColliderMeshes : colliderMeshes,
      liveClothMargin: baseMargin + (isWrapLower ? 0.008 : isOuter && innerActive ? 0.006 : 0),
      boneNameOf,
    };
    const garment =
      clothEngine === 'nedo'
        ? new NedoClothGarment(s.panel, bodyMesh, s.layerCols, ground, {
            ...garmentOpts,
            substepsOverride: 1,
            maxIterations: 4,
            skipLiveMeshGrid: true,
          })
        : clothEngine === 'jolt'
          ? new JoltClothGarment(s.panel, bodyMesh, s.layerCols, ground, garmentOpts)
          : new ClothGarment(s.panel, bodyMesh, s.layerCols, ground, garmentOpts);
    garment.mesh.name = `cloth:showcase:${s.panel.kind}`;
    garment.mesh.renderOrder = s.panel.layer ?? 0;
    garment.mesh.castShadow = true;
    out.push(garment);
  }
  return out;
}

/** Small convenience material helper referenced by callers inspecting showcase toon shaders. */
export function showcasePanelMaterial(hex: string): THREE.MeshToonMaterial {
  return toonMaterial(hex);
}
