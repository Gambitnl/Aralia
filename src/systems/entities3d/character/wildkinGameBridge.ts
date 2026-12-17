// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 14:29:20
 * Dependents: components/entities3d/useWildkinEntityHandle.ts
 * Imports: 12 files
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
//   Bridges Wildkin M5 MetaHuman characters (previously exclusive to Character
//   Engine #6 Studio) into Aralia's live-game `EntityHandle` contract used by
//   World3D (`PlayerAvatar`, `PartyGroundActors`, `SceneCast`, `OccupantFigure`),
//   Character Creator (`Entity3D`), and BattleMap (`EntityModel`).
//
// WHY IT EXISTS:
//   The live game mounts procedural characters synchronously via `EntityHandle`
//   (`group`, `update(t, dt, loco)`, `retain()`, `release()`, `pose.anchors`,
//   `mouthLine` depth checks, and optional WebGPU node-material adaptation).
//   This bridge translates `EntityBlueprint.characterMeta` into an M5 male or
//   female clone styled for its D&D class starting kit and equipped gear, with
//   Jolt XPBD cloth + palm-seated held weapons working on both WebGPU & WebGL.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `useWildkinEntityHandle.ts`.
//   Depends on: `wildkinMetaHumanAdapter.ts`, `wildkinClassKitData.ts`,
//               `heldWeapons.ts`, and `EntityHandle` (`assembleEntity.ts`).
// ============================================================================

import * as THREE from 'three';
import {
  ANCHORS,
  heightM,
  type Anchor,
  type EntityAppearance,
  type EntityBlueprint,
  type HumanoidCharacterMeta,
} from '../types';
import type { ClothEngine, EntityHandle } from '../three/assembleEntity';
import type { BipedRpgGesture, LocomotionState, Pose, PoseAnchor } from '../three/gaits/poseUtils';
import {
  assembleWildkinMetaHumanCharacter,
  preloadWildkinMetaHumanTemplate,
  WILDKIN_METAHUMAN_CATALOG,
  type WildkinCharacterHandle,
  type WildkinMetaHumanId,
} from './wildkinMetaHumanAdapter';
import type { CharacterMotionId } from './motionDriver';
import {
  isMotionBricksWorldEnabled,
  WorldMotionBricksDriver,
  type WorldMotionBricksStatus,
} from './motionBricks/worldLocomotionDriver';
import { attachDualHandProps, clearHeldProps } from './motionBricks/heldWeapons';
import { resolveWildkinVisualKit, type WildkinClassVisualKit } from './wildkinClassKitData';
import { fitWildkinLowerBody, fitWildkinSkin } from './wildkinLowerBody';
import { wildkinHeadKind } from './wildkinSpeciesAnatomy';
import { canonicalM5Name, WILDKIN_CAPE_NECKLINE, wildkinBoneResolver, wildkinClothColliders } from './wildkinCloth';
import { WILDKIN_EQUIPMENT_PIECES } from './wildkinMetaHumanAdapter';
import { applyWildkinRaceAppearance, wildkinBuild } from './wildkinRaceFeatures';
import { markSkinMaterial } from '../three/skinVeins';
import {
  capePanel,
  hoodPanel,
  robePanel,
  skirtPanel,
  tabardPanel,
  type ClothPanel,
} from '../three/cloth/garmentPanels';

// ============================================================================
// FEATURE TOGGLE & DETERMINISTIC IDENTITY RESOLUTION
// ============================================================================

export type ResolvedWildkinId = Exclude<WildkinMetaHumanId, 'none'>;

/**
 * Returns `true` when Wildkin M5 models are enabled for live-game humanoids.
 * Passing `?wildkin=0` or `?avatar=legacy` restores procedural legacy rigs.
 */
export function isWildkinEnabledInGame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('wildkin') === '0') return false;
    if (params.get('avatar')?.toLowerCase() === 'legacy') return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Returns `true` when an `EntityBlueprint` represents a live humanoid eligible
 * for Wildkin M5 rendering (beasts, dragons, and planned creatures
 * return `false` and continue using `assembleEntity`).
 */
export function shouldUseWildkinForBlueprint(blueprint: EntityBlueprint | null | undefined): boolean {
  if (!isWildkinEnabledInGame()) return false;
  if (!blueprint?.characterMeta) return false;
  const { raceId } = blueprint.characterMeta;
  return blueprint.gait === 'biped' ||
    (blueprint.gait === 'quad' && raceId === 'centaur') ||
    (blueprint.gait === 'hopper' && raceId === 'plasmoid');
}

function hashSeedParity(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2;
}

/**
 * Chooses `'wildkin_male_3817'` or `'wildkin_female_3817'` from explicit
 * character sex/gender metadata, falling back deterministically on seed hash.
 */
export function resolveWildkinId(meta: Pick<HumanoidCharacterMeta, 'sex' | 'seed' | 'appearance'>): ResolvedWildkinId {
  const explicit = meta.sex ?? meta.appearance?.sex;
  if (explicit === 'female') return 'wildkin_female_3817';
  if (explicit === 'male') return 'wildkin_male_3817';
  return hashSeedParity(meta.seed) === 1 ? 'wildkin_female_3817' : 'wildkin_male_3817';
}

let preloadPromise: Promise<void> | null = null;

/** Eagerly warms both Wildkin M5 GLB templates into memory when entering 3D scenes. */
export function preloadWildkinTemplates(): Promise<void> {
  if (!preloadPromise) {
    preloadPromise = Promise.all([
      preloadWildkinMetaHumanTemplate('wildkin_male_3817'),
      preloadWildkinMetaHumanTemplate('wildkin_female_3817'),
    ])
      .then(() => undefined)
      .catch((err) => {
        preloadPromise = null;
        throw err;
      });
  }
  return preloadPromise;
}

// ============================================================================
// PER-INSTANCE MATERIAL ISOLATION & CLASS STYLING
// ============================================================================

function cloneAndTintMeshMaterial(
  mesh: THREE.Mesh,
  targetHex: string,
  brightnessLift: number,
  ownedMaterials: Set<THREE.Material>,
): void {
  const apply = (mat: THREE.Material): THREE.Material => {
    const cloned = mat.userData?.__wildkinInstanceCloned ? mat : mat.clone();
    cloned.userData = { ...(cloned.userData ?? {}), __wildkinInstanceCloned: true };
    ownedMaterials.add(cloned);

    const std = cloned as THREE.MeshStandardMaterial | THREE.MeshToonMaterial;
    if (std && 'color' in std && std.color instanceof THREE.Color) {
      const tint = new THREE.Color(targetHex);
      if (brightnessLift > 0) {
        tint.lerp(new THREE.Color('#ffffff'), brightnessLift);
      }
      std.color.copy(tint);
    }
    return cloned;
  };

  if (Array.isArray(mesh.material)) {
    mesh.material = mesh.material.map(apply);
  } else if (mesh.material) {
    mesh.material = apply(mesh.material);
  }
}

function applyWildkinStyling(
  root: THREE.Object3D,
  kit: WildkinClassVisualKit,
  appearance: EntityAppearance | undefined,
  ownedMaterials: Set<THREE.Material>,
): void {
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const name = canonicalM5Name(mesh.name);

    if (name === 'Viking tunic') {
      cloneAndTintMeshMaterial(mesh, kit.palette.tunic, 0.58, ownedMaterials);
    } else if (name === 'Viking pants') {
      cloneAndTintMeshMaterial(mesh, kit.palette.pants, 0.48, ownedMaterials);
    } else if (name === 'Belt and clasp') {
      cloneAndTintMeshMaterial(mesh, kit.palette.belt, 0.45, ownedMaterials);
    } else if (name === 'Left boot' || name === 'Right boot') {
      cloneAndTintMeshMaterial(mesh, kit.palette.boots, 0.48, ownedMaterials);
    } else if ((name === 'Removable hair' || name === 'Fitted eyebrows') && appearance?.hairHex) {
      cloneAndTintMeshMaterial(mesh, appearance.hairHex, 0.42, ownedMaterials);
    } else if (name.startsWith('cloth:wildkin-cape:')) {
      // Preserve authentic cloth richness (no linear white-wash), compute a darkened inner lining tint,
      // and opt into scene-lit WebGPU PBR shading so the cape matches World3D sunlight and shadows.
      cloneAndTintMeshMaterial(mesh, kit.palette.cloak, 0, ownedMaterials);
      const liningHex = `#${new THREE.Color(kit.palette.cloak).multiplyScalar(0.45).getHexString()}`;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m) m.userData = { ...(m.userData ?? {}), liningHex, useLitClothNode: true };
      }
    } else if (
      name === 'cloth:game:cape' ||
      name === 'cloth:game:hood' ||
      name === 'cloth:game:skirt' ||
      name === 'cloth:showcase:hood' ||
      name === 'cloth:showcase:skirt'
    ) {
      cloneAndTintMeshMaterial(mesh, kit.palette.cloak, 0.14, ownedMaterials);
    } else if (
      name === 'cloth:game:robe' ||
      name === 'cloth:game:tabard' ||
      name === 'cloth:showcase:robe' ||
      name === 'cloth:showcase:tabard'
    ) {
      cloneAndTintMeshMaterial(mesh, kit.palette.tabard, 0.14, ownedMaterials);
    }
  });
}

// ============================================================================
// LOCOMOTION & ANCHOR ADAPTER
// ============================================================================

const GESTURE_TO_MOTION: Record<BipedRpgGesture, CharacterMotionId> = {
  wave: 'emote_wave',
  wave_both: 'emote_wave',
  spell_cast: 'spell_cast',
  bow_shoot: 'bow_shoot',
  shield_block: 'shield_block',
  dodge_evade: 'dodge_evade',
  stealth_sneak: 'stealth_sneak',
  swim_tread: 'swim_tread',
  drink_potion: 'drink_potion',
  play_lute: 'play_lute',
  read_spellbook: 'read_spellbook',
  emote_bow: 'emote_bow',
};

function resolveMotionFromLocomotion(loco?: LocomotionState): CharacterMotionId {
  if (loco?.gesture && GESTURE_TO_MOTION[loco.gesture]) {
    return GESTURE_TO_MOTION[loco.gesture];
  }
  const speed = loco?.speed ?? 0;
  // Base 30 ft pace is 1.524 m/s walking and 3.048 m/s sprinting. A 3.2 m/s
  // boundary sat above a base sprint, so default-speed characters never
  // reached the run cycle. 2.2 matches the procedural lane boundary and sits
  // between the walk and run cycle speeds.
  if (speed > 2.2) return 'run';
  if (speed > 0.16) return 'walk';
  return 'idle';
}

const ANCHOR_TO_BONE: Partial<Record<Anchor, string>> = {
  head: 'head',
  browL: 'head',
  browR: 'head',
  earL: 'head',
  earR: 'head',
  jaw: 'jaw',
  crown: 'head',
  chest: 'chest',
  back: 'chest',
  hips: 'hips',
  handL: 'hand.L',
  handR: 'hand.R',
  hipL: 'thigh.L',
  hipR: 'thigh.R',
};

// ============================================================================
// BONE-SKINNED PBR CLOTH PANELS (CROSS-RENDERER WEBGPU + WEBGL)
// ============================================================================

/**
 * Converts a `ClothPanel` rest grid into a hardware-skinned `THREE.SkinnedMesh`
 * bound directly to the M5 character's skeleton. Unlike world-space Jolt cloth
 * (used in Studio at origin), skinned PBR cloth moves, scales, and rotates with
 * actors anywhere in World3D, Character Creator, and BattleMap at ~0.02 ms
 * with native WebGPU + WebGL `MeshStandardMaterial` shading.
 */
function buildSkinnedPanelMesh(
  panel: ClothPanel,
  bodyMesh: THREE.SkinnedMesh,
  colorHex: string,
  meshName: string,
  ownedGeometries: Set<THREE.BufferGeometry>,
  ownedMaterials: Set<THREE.Material>,
): THREE.SkinnedMesh {
  const { rows, cols, wrap, rest } = panel;
  const vertCount = rows * cols;
  const colSteps = wrap ? cols : cols - 1;

  const indices: number[] = [];
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c < colSteps; c++) {
      const c1 = (c + 1) % cols;
      const a = r * cols + c;
      const b = r * cols + c1;
      const d = (r + 1) * cols + c;
      const e = (r + 1) * cols + c1;
      indices.push(a, b, d, b, e, d);
    }
  }

  const resolveBone = wildkinBoneResolver(bodyMesh);
  const indexOf = (name: 'chest' | 'pelvis' | 'head' | 'thighL' | 'thighR'): number => {
    const resolved = resolveBone(name);
    const idx = bodyMesh.skeleton.bones.findIndex((b) => b.name === resolved);
    return idx >= 0 ? idx : 0;
  };
  const chestIdx = indexOf('chest');
  const pelvisIdx = indexOf('pelvis');
  const headIdx = indexOf('head');
  const thighLIdx = indexOf('thighL');
  const thighRIdx = indexOf('thighR');

  const skinIndices = new Uint16Array(vertCount * 4);
  const skinWeights = new Float32Array(vertCount * 4);

  for (let r = 0; r < rows; r++) {
    const t = rows > 1 ? r / (rows - 1) : 0;
    for (let c = 0; c < cols; c++) {
      const v = r * cols + c;
      const x = rest[v * 3];
      let b0 = chestIdx;
      let w0 = 1;
      let b1 = chestIdx;
      let w1 = 0;

      if (panel.kind === 'hood') {
        b0 = headIdx;
        w0 = 1 - THREE.MathUtils.smoothstep(t, .7, 1);
        b1 = chestIdx;
        w1 = 1 - w0;
      } else if (panel.kind === 'robe' || panel.kind === 'skirt') {
        const legIdx = x >= 0 ? thighLIdx : thighRIdx;
        b0 = pelvisIdx;
        w0 = Math.max(0.25, 1 - t * 0.75);
        b1 = legIdx;
        w1 = 1 - w0;
      } else {
        // cape / tabard: anchor shoulders on chest and blend down smoothly to pelvis.
        b0 = chestIdx;
        w0 = Math.max(0.45, 1 - t * 0.55);
        b1 = pelvisIdx;
        w1 = 1 - w0;
      }

      skinIndices[v * 4] = b0;
      skinIndices[v * 4 + 1] = b1;
      skinWeights[v * 4] = w0;
      skinWeights[v * 4 + 1] = w1;
    }
  }

  const positions = new Float32Array(rest);
  if (panel.kind === 'tabard') {
    for (let r = 0; r < rows; r++) {
      const t = rows > 1 ? r / (rows - 1) : 0;
      const waistPinch = 1 - 0.12 * Math.sin(Math.min(1, t * 1.45) * Math.PI);
      for (let c = 0; c < cols; c++) {
        const v = r * cols + c;
        const u = cols > 1 ? Math.abs((c / (cols - 1)) * 2 - 1) : 0;
        positions[v * 3] *= waistPinch;
        const z = positions[v * 3 + 2];
        // Push upper chest/torso rows OUTWARD in front of Viking tunic/chainmail so the chest never Z-fights
        // through the tabard, while keeping a fitted waist/skirt drape below.
        const outPush = t < 0.72 ? 0.026 : 0.01;
        positions[v * 3 + 2] = z + Math.sign(z || 1) * outPush;
        // Pointed heraldic chevron hem along bottom third.
        if (t > 0.72) {
          const hemPull = (t - 0.72) / 0.28;
          positions[v * 3 + 1] += u * 0.048 * hemPull;
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    roughness: 0.78,
    metalness: 0.04,
    side: THREE.DoubleSide,
    polygonOffset: panel.kind === 'tabard',
    polygonOffsetFactor: panel.kind === 'tabard' ? -1 : 0,
  });

  ownedGeometries.add(geo);
  ownedMaterials.add(mat);

  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.name = meshName;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.bind(bodyMesh.skeleton, bodyMesh.bindMatrix);
  return mesh;
}

function buildGameSkinnedClothMeshes(
  m5Handle: WildkinCharacterHandle,
  heightMVal: number,
  kit: WildkinClassVisualKit,
  ownedGeometries: Set<THREE.BufferGeometry>,
  ownedMaterials: Set<THREE.Material>,
  hasTail: boolean,
): THREE.SkinnedMesh[] {
  const { garments } = kit.clothShowcase;
  if (!garments.cloak && !garments.robe && !garments.hood && !garments.tabard && !garments.skirt) {
    return [];
  }
  const bodyMesh = m5Handle.body.bodyMesh as THREE.SkinnedMesh | undefined;
  if (!bodyMesh?.isSkinnedMesh) return [];

  // Collect currently visible fitted M5 garments so cloak/robe cuts clear worn tunics/pants.
  const vis = m5Handle.getWildkinPieceVisibility();
  const visiblePieceNames = new Set(
    WILDKIN_EQUIPMENT_PIECES.filter((p) => p.id !== 'hair' && p.id !== 'eyebrows' && vis[p.id]).map(
      (p) => p.meshName,
    ),
  );
  const wornMeshes: THREE.SkinnedMesh[] = [];
  m5Handle.root.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (sm.isSkinnedMesh && visiblePieceNames.has(canonicalM5Name(sm.name))) {
      wornMeshes.push(sm);
    }
  });

  // Fit panels inside neutral bind A-pose so vertices start in clean bind space.
  m5Handle.setMotion('bind_tpose', 0);
  m5Handle.setTime(0);
  m5Handle.root.updateMatrixWorld(true);

  const out: THREE.SkinnedMesh[] = [];
  const colliders = wildkinClothColliders(bodyMesh, heightMVal, wornMeshes, 'spill');
  const innerActive = Boolean(garments.robe || garments.skirt || garments.tabard);
  const waistCols = colliders.map((c) =>
    c.id === 'torso.pelvis' || c.id === 'legL.thigh' || c.id === 'legR.thigh'
      ? {
          ...c,
          b: c.id === 'torso.pelvis' ? ([c.b[0], c.b[1] - 0.04, c.b[2]] as [number, number, number]) : c.b,
          hx: c.hx.map((v) => v + 0.006),
          hz: c.hz.map((v) => v + 0.006),
        }
      : c,
  );
  const outerCols = colliders.map((c) => {
    if (c.id === 'head' || c.id === 'neck') {
      return {
        ...c,
        b: [c.b[0], c.b[1] + (c.id === 'head' ? 0.016 : 0), c.b[2]] as [number, number, number],
        hx: c.hx.map((v) => v + 0.02),
        hz: c.hz.map((v) => v + 0.02),
      };
    }
    if (innerActive && (c.id.startsWith('torso.') || c.id.startsWith('leg'))) {
      return { ...c, hx: c.hx.map((v) => v + 0.008), hz: c.hz.map((v) => v + 0.008) };
    }
    return c;
  });

  if (garments.robe) {
    const panel = robePanel(waistCols, heightMVal, { length: 'ankle', flare: 1.16, spacingFactor: 0.032 });
    out.push(buildSkinnedPanelMesh(panel, bodyMesh, kit.palette.tabard, 'cloth:game:robe', ownedGeometries, ownedMaterials));
  }
  if (garments.skirt && !garments.robe) {
    const panel = skirtPanel(waistCols, heightMVal, { length: 'knee', flare: 1.14, spacingFactor: 0.03 });
    out.push(buildSkinnedPanelMesh(panel, bodyMesh, kit.palette.cloak, 'cloth:game:skirt', ownedGeometries, ownedMaterials));
  }
  if (garments.tabard) {
    const front = tabardPanel(outerCols, heightMVal, { side: 'front', length: 'knee', spacingFactor: 0.028 });
    const back = tabardPanel(outerCols, heightMVal, { side: 'back', length: 'knee', spacingFactor: 0.028 });
    out.push(buildSkinnedPanelMesh(front, bodyMesh, kit.palette.tabard, 'cloth:game:tabard', ownedGeometries, ownedMaterials));
    out.push(buildSkinnedPanelMesh(back, bodyMesh, kit.palette.tabard, 'cloth:game:tabard', ownedGeometries, ownedMaterials));
  }
  if (garments.hood) {
    const panel = hoodPanel(outerCols, heightMVal, { spacingFactor: 0.026 });
    // Keep room for the back of the skull. The same head bone scales
    // both the hood and the fitted skin, including on Gnomes.
    for (let i = 0; i < panel.rest.length; i += 3) {
      panel.rest[i] *= .69;
      const side = panel.rest[i] / heightMVal;
      const crown = THREE.MathUtils.smoothstep(panel.rest[i + 1] / heightMVal, .945, 1.03);
      panel.rest[i + 1] -= heightMVal * crown * (.009 + 4 * side * side);
      // Bring the rear edge down onto the shoulders. The end of the
      // generic simulation panel is free and would hang behind the neck.
      const back = THREE.MathUtils.smoothstep(Math.floor(i / (3 * panel.cols)) / (panel.rows - 1), .74, 1);
      panel.rest[i + 1] = THREE.MathUtils.lerp(panel.rest[i + 1], .797 * heightMVal, back);
      panel.rest[i + 2] = THREE.MathUtils.lerp(.87 * panel.rest[i + 2] - .008 * heightMVal, -.052 * heightMVal, back);
    }
    out.push(buildSkinnedPanelMesh(panel, bodyMesh, kit.palette.cloak, 'cloth:game:hood', ownedGeometries, ownedMaterials));
  }
  if (garments.cloak) {
    const panel = capePanel(outerCols, heightMVal, {
      length: hasTail ? 'hip' : 'calf',
      neckline: WILDKIN_CAPE_NECKLINE,
      followBack: true,
      spacingFactor: 0.022,
      hemSpread: 1.55,
      wrapAngle: 1.15,
      slack: 1.0,
    });
    // The pinned collar follows the tunic. Below the ribs let the cloth
    // trail behind the walking legs. A mantle ends above the tail root.
    const H = heightMVal;
    const stride = new Float32Array(panel.rest.length);
    const sprint = new Float32Array(panel.rest.length);
    for (let i = 0; i < panel.rest.length; i += 3) {
      const t = Math.floor(i / (3 * panel.cols)) / (panel.rows - 1);
      if (hasTail) panel.rest[i + 1] = THREE.MathUtils.lerp(panel.rest[i + 1], .572 * H, t * t);
      const drop = Math.max(0, .68 - panel.rest[i + 1] / H);
      const fold = .008 * Math.cos(8 * Math.PI * ((i / 3) % panel.cols) / (panel.cols - 1));
      const drape = H * (.084 + .14 * drop + .18 * drop * drop + fold);
      const z = panel.rest[i + 2];
      panel.rest[i + 2] = THREE.MathUtils.lerp(z, Math.min(z, -drape), THREE.MathUtils.smoothstep(drop, 0, .09));
      // At a sprint the lifted heel can reach half a body height behind
      // the hips. Lift the hem as it swings out, keeping the collar fixed.
      const bend = THREE.MathUtils.smoothstep(drop, 0, .12);
      stride[i + 1] = H * bend * drop * .11;
      stride[i + 2] = -H * bend * (.025 + .33 * drop);
      sprint[i + 1] = H * bend * drop * (.35 + .21 * drop);
      sprint[i + 2] = -H * bend * (.034 + .65 * drop);
    }
    const cape = buildSkinnedPanelMesh(panel, bodyMesh, kit.palette.cloak, 'cloth:game:cape', ownedGeometries, ownedMaterials);
    cape.geometry.morphTargetsRelative = true;
    cape.geometry.morphAttributes.position = [new THREE.BufferAttribute(stride, 3), new THREE.BufferAttribute(sprint, 3)];
    cape.updateMorphTargets();
    cape.geometry.computeBoundingSphere();
    out.push(cape);
  }

  for (const m of out) m5Handle.root.add(m);
  m5Handle.setMotion('idle', 0);
  m5Handle.tick(0);
  return out;
}

// ============================================================================
// ASSEMBLER ENTRY POINT
// ============================================================================

export interface WildkinGameAssemblyOptions {
  /** Optional material adapter (e.g., `adaptWorldEntityForWebGpu`) applied after all gear & cloth attach. */
  adaptMaterials?: (group: THREE.Group) => void;
  /** Near-camera hero/party actors get simulated cloth; far NPCs stay on fast skinned panels. */
  nearLod?: boolean;
  /** Enables optional live MotionBricks neural locomotion for this character (reserved for the World3D player). */
  enableMotionBricks?: boolean;
  /** Enables live NeDO WebGPU simulated cape + clasps + collar cord (reserved for the player character). */
  enableLiveCloth?: boolean;
  /** Overrides which cloth engine builds live cloth when `enableLiveCloth` is active. */
  clothEngine?: ClothEngine;
}

/**
 * Assembles a Wildkin M5 MetaHuman wrapped inside an `EntityHandle` compatible
 * with `PlayerAvatar`, `Entity3D`, `OccupantFigure`, and `EntityModel`.
 */
export async function assembleWildkinGameEntity(
  blueprint: EntityBlueprint,
  options: WildkinGameAssemblyOptions = {},
): Promise<EntityHandle> {
  const meta: HumanoidCharacterMeta = blueprint.characterMeta ?? {
    raceId: 'human',
    classId: 'fighter',
    seed: blueprint.label || 'wildkin',
  };

  const wildkinId = resolveWildkinId(meta);
  const kit = resolveWildkinVisualKit({
    classId: meta.classId,
    equippedItems: meta.equippedItems,
    isCommoner: meta.isCommoner,
    isLiveEquipped: meta.equippedItems !== undefined,
  });

  // Player avatars on World3D opt into live NeDO (WebGPU) outer cape simulation, while keeping
  // fitted GLB tunics and trousers rigidly skinned to preserve town FPS.
  const resolvedClothEngine: ClothEngine =
    options.clothEngine ?? (options.enableLiveCloth ? 'nedo' : 'jolt');
  const m5Handle: WildkinCharacterHandle = await assembleWildkinMetaHumanCharacter(wildkinId, {
    initialMotion: 'idle',
    handPose: kit.defaultHandPose,
    clothCape: false,
    clothEngine: resolvedClothEngine,
    enableNedoFittedClothes: false,
    // Disable LiveSdf and live mesh grid in World3D so moving players use exact bone-local
    // 3D SDF bricks (< 0.05 ms, zero trailing ghost SDF or JFA readback stall).
    enableNedoLiveSdf: false,
    skipNedoLiveMeshGrid: true,
    nedoMaxIterations: 4,
  });

  // Apply class garment visibility before building cloth colliders so cape & cloak
  // clearance respects e.g. shirtless male Barbarian while keeping female heroes covered.
  const catalogSpec = WILDKIN_METAHUMAN_CATALOG[wildkinId];
  const customHead = wildkinHeadKind(blueprint) !== 'human';
  const customLegs = meta.raceId === 'centaur' || meta.raceId === 'plasmoid';
  const hoofed = meta.raceId === 'satyr' || meta.raceId === 'minotaur';
  const hasTail = blueprint.parts.some(p => p.partId === 'tailThick' || p.partId === 'tailThin');
  const crownOccupied = blueprint.parts.some(p => p.partId.startsWith('horns') || p.partId === 'crest');
  const occupiedBack = meta.raceId === 'tortle' || blueprint.parts.some(
    p => p.partId === 'wingsMembrane' || p.partId === 'wingsFeathered',
  );
  // Fitted human boots, hoods and long panels cannot conform to a different
  // skeleton. Keep the equipped items intact and filter just their visuals.
  const coverWaist = !kit.garmentVisibility.tunic && (catalogSpec.sex === 'female' || customLegs);
  const effectiveKit: WildkinClassVisualKit = {
    ...kit,
    palette: coverWaist ? { ...kit.palette, tunic: '#5e3d28' } : kit.palette,
    garmentVisibility: {
      ...kit.garmentVisibility,
      ...(coverWaist && { tunic: true }),
      ...(customLegs && { pants: false }),
      ...((customLegs || hoofed) && { leftBoot: false, rightBoot: false }),
    },
    clothShowcase: {
      ...kit.clothShowcase,
      ...(occupiedBack && { slungGear: { quiver: false, lute: false, back_shield: false } }),
      garments: {
        ...kit.clothShowcase.garments,
        ...((customHead || crownOccupied) && { hood: false }),
        ...(customLegs && { robe: false, skirt: false, tabard: false }),
        ...((occupiedBack || customLegs) && { cloak: false }),
      },
    },
  };

  m5Handle.setWildkinPieceVisibility('tunic', effectiveKit.garmentVisibility.tunic);
  m5Handle.setWildkinPieceVisibility('belt', effectiveKit.garmentVisibility.belt);
  m5Handle.setWildkinPieceVisibility('pants', effectiveKit.garmentVisibility.pants);
  m5Handle.setWildkinPieceVisibility('leftBoot', effectiveKit.garmentVisibility.leftBoot);
  m5Handle.setWildkinPieceVisibility('rightBoot', effectiveKit.garmentVisibility.rightBoot);

  // Apply stature and build scaling before constructing live cloth so LRA rest lengths match the scaled race.
  const targetHeightM = Math.max(0.75, heightM(blueprint.frame));
  const statureScale = targetHeightM / catalogSpec.heightM;
  const { x: bulkScaleX, z: bulkScaleZ } = wildkinBuild(blueprint);
  m5Handle.root.scale.set(statureScale * bulkScaleX, statureScale, statureScale * bulkScaleZ);
  m5Handle.root.updateMatrixWorld(true);

  const useLiveClothCape = Boolean(
    options.enableLiveCloth && effectiveKit.clothShowcase.garments.cloak && !hasTail,
  );

  // Commoners skip showcase gear; the local player mounts the real Wildkin NeDO simulated cape + clasps + cord,
  // while companions/NPCs keep fast cross-renderer SkinnedMesh panels to protect frame time.
  m5Handle.setClothShowcase({
    garments: { cloak: useLiveClothCape, robe: false, hood: false, tabard: false, skirt: false },
    slungGear: effectiveKit.clothShowcase.slungGear,
  });

  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const ownedMaterials = new Set<THREE.Material>();
  const skinnedKit = useLiveClothCape
    ? {
        ...effectiveKit,
        clothShowcase: {
          ...effectiveKit.clothShowcase,
          garments: { ...effectiveKit.clothShowcase.garments, cloak: false },
        },
      }
    : effectiveKit;
  const panels = buildGameSkinnedClothMeshes(m5Handle, catalogSpec.heightM, skinnedKit, ownedGeometries, ownedMaterials, hasTail);
  const trail = panels.find(p => p.name === 'cloth:game:cape')?.morphTargetInfluences;

  attachDualHandProps(m5Handle, effectiveKit.rightHand, effectiveKit.leftHand);

  applyWildkinStyling(m5Handle.root, effectiveKit, meta.appearance, ownedMaterials);
  applyWildkinRaceAppearance(m5Handle, blueprint, effectiveKit, ownedGeometries, ownedMaterials);

  // The M5 body skin is its own mesh/material (separate from tunic, pants,
  // belt, boots and hair). Tag only that material so Poisoned veins land on
  // exposed skin and never on the equipped armor/clothing.
  const wildkinBodyMesh = m5Handle.body.bodyMesh as THREE.Mesh | undefined;
  if (wildkinBodyMesh) {
    const bodyMaterials = Array.isArray(wildkinBodyMesh.material)
      ? wildkinBodyMesh.material
      : [wildkinBodyMesh.material];
    for (const mat of bodyMaterials) if (mat) markSkinMaterial(mat);
  }

  if (hoofed) {
    // Crop only the instance's trouser legs. Keep the original weights,
    // waistband and the shared GLB intact for the next human wearer.
    m5Handle.root.traverse(node => {
      const mesh = node as THREE.SkinnedMesh;
      if (!mesh.isSkinnedMesh || canonicalM5Name(mesh.name) !== 'Viking pants') return;
      const index = mesh.geometry.index;
      if (!index) return;
      const cropped = mesh.geometry.clone();
      const positions = cropped.getAttribute('position');
      const kept: number[] = [];
      const cuff = .256 * catalogSpec.heightM;
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
        if (Math.max(positions.getY(a), positions.getY(b), positions.getY(c)) > cuff) kept.push(a, b, c);
      }
      // Pull the last crossing row up to one cuff line. Dropping every
      // crossing triangle leaves a sawtooth edge as the knees bend.
      for (const i of kept) {
        if (positions.getY(i) < cuff) positions.setY(i, cuff);
      }
      mesh.geometry = cropped.setIndex(kept);
      cropped.computeVertexNormals();
      ownedGeometries.add(mesh.geometry);
    });
  }
  const ear = blueprint.parts.find(p => p.partId === 'earsPointed' || p.partId === 'earsLong');
  const earLength = !ear || effectiveKit.clothShowcase.garments.hood ? 0
    : ear.partId === 'earsLong' ? 1.35
    : typeof ear.params?.lengthScale === 'number' ? ear.params.lengthScale : 1;
  fitWildkinSkin(m5Handle, customHead, customLegs, ownedGeometries, hoofed, {
    earLength,
    boots: effectiveKit.garmentVisibility.leftBoot && effectiveKit.garmentVisibility.rightBoot,
  });
  const lower = fitWildkinLowerBody(m5Handle, meta, blueprint.palette.skinHex, ownedGeometries, ownedMaterials);
  let lowerTime = 0;
  lower?.advance('idle', 0, 0, true);

  // Wrap M5 root inside an outer Group so blueprint race stature and racial bulk shape M5
  // (Halfling small, Dwarf sturdy, Elf tall & slender, Goliath broad) while keeping weapons un-stretched.
  const outerGroup = new THREE.Group();
  outerGroup.name = `entity:wildkin:${wildkinId}:${meta.classId}`;

  if (Math.abs(bulkScaleX - 1) > 0.01 || Math.abs(bulkScaleZ - 1) > 0.01) {
    // The adapter bakes fresh back accessories into each actor's bind
    // space. Preserve their aspect ratio about the mount while the body
    // widens, so circular decorations stay circular on broad builds.
    for (const child of m5Handle.root.children) {
      if (!(child instanceof THREE.SkinnedMesh) || !child.name.startsWith('showcase:gear:')) continue;
      const geo = child.geometry;
      geo.computeBoundingBox();
      const centre = geo.boundingBox!.getCenter(new THREE.Vector3());
      geo.translate(-centre.x, 0, -centre.z);
      geo.scale(1 / bulkScaleX, 1, 1 / bulkScaleZ);
      geo.translate(centre.x, 0, centre.z);
    }
    for (const handBoneName of ['hand.R', 'hand.L'] as const) {
      const handBone = m5Handle.rig.boneByName.get(handBoneName);
      if (!handBone) continue;
      for (const child of handBone.children) {
        if (child.name.startsWith('engine6:heldProp:')) {
          child.scale.set(1 / bulkScaleX, 1, 1 / bulkScaleZ);
        }
      }
    }
  }

  outerGroup.add(m5Handle.root);

  // PlayerAvatar reads `mouthLine` position for drowning/wading water-depth probes.
  const mouthLine = new THREE.Object3D();
  mouthLine.name = 'mouthLine';
  mouthLine.position.set(0, targetHeightM * 0.875, 0);
  outerGroup.add(mouthLine);

  // Annotate metadata so debug overlays and Playwright tests can verify the active Wildkin class kit.
  outerGroup.userData.wildkinId = wildkinId;
  outerGroup.userData.wildkinRaceId = meta.raceId;
  outerGroup.userData.wildkinClassId = kit.classId;
  outerGroup.userData.isWildkin = true;

  // Convert toon materials (like JoltClothGarment cloak/tabard) when mounted in a WebGPU world.
  options.adaptMaterials?.(outerGroup);

  const poseAnchors = Object.fromEntries(
    ANCHORS.map((a) => [a, { pos: new THREE.Vector3(0, targetHeightM * 0.5, 0), quat: new THREE.Quaternion() }]),
  ) as Record<Anchor, PoseAnchor>;
  const pose: Pose = { anchors: poseAnchors };

  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const invOuterMat = new THREE.Matrix4();
  const invOuterQuat = new THREE.Quaternion();

  const syncPoseAnchors = (): void => {
    // Update ancestors first so parent World3D translation reaches every skeleton bone before cloth steps.
    outerGroup.updateWorldMatrix(true, true);
    invOuterMat.copy(outerGroup.matrixWorld).invert();
    outerGroup.getWorldQuaternion(invOuterQuat).invert();

    for (const anchor of ANCHORS) {
      const boneName = ANCHOR_TO_BONE[anchor];
      if (!boneName) continue;
      const bone = m5Handle.rig.boneByName.get(boneName);
      if (!bone) continue;
      bone.getWorldPosition(tmpPos).applyMatrix4(invOuterMat);
      bone.getWorldQuaternion(tmpQuat).premultiply(invOuterQuat);
      poseAnchors[anchor].pos.copy(tmpPos);
      poseAnchors[anchor].quat.copy(tmpQuat);
    }
  };

  // Run an initial zero-dt tick so idle bind transforms & anchors are populated before frame 0 renders.
  const initialTick = m5Handle.tick(0);
  syncPoseAnchors();

  // Only the live World3D biped player character connects to the optional local MotionBricks
  // sidecar; companions, NPCs, and non-biped bodies stay strictly on fast procedural gaits.
  const mbDriver =
    options.enableMotionBricks &&
    blueprint.gait === 'biped' &&
    !customLegs &&
    isMotionBricksWorldEnabled()
      ? new WorldMotionBricksDriver({
          contract: m5Handle.contract,
          onClipReady: (clip) => m5Handle.setExternalMotionClip(clip),
        })
      : null;

  let currentMotion: CharacterMotionId = 'idle';
  let playheadSec = initialTick.timeSec;
  let refCount = 0;
  let disposed = false;
  let pendingRelease = false;

  const performDispose = (): void => {
    if (disposed) return;
    disposed = true;
    mbDriver?.dispose();
    m5Handle.setExternalMotionClip(null);
    lower?.dispose();
    clearHeldProps(m5Handle);
    for (const boneName of ['head', 'chest', 'hips', 'upperArm.L', 'upperArm.R', 'foot.L', 'foot.R', 'shin.L', 'shin.R'] as const) {
      const b = m5Handle.rig.boneByName.get(boneName);
      if (!b) continue;
      for (let i = b.children.length - 1; i >= 0; i--) {
        const ch = b.children[i];
        if (ch.name.startsWith('wildkin:')) {
          b.remove(ch);
        }
      }
    }
    for (const geo of ownedGeometries) {
      geo.dispose();
    }
    ownedGeometries.clear();
    for (const mat of ownedMaterials) {
      mat.dispose();
    }
    ownedMaterials.clear();
    m5Handle.dispose();
  };

  const handle: EntityHandle = {
    group: outerGroup,
    blueprint,
    pose,

    update(_t: number, dt: number, loco?: LocomotionState): void {
      if (disposed) return;
      const step = Math.min(Math.max(dt, 0), 0.1);
      const proceduralMotion = resolveMotionFromLocomotion(loco);

      // Ask the optional MotionBricks streaming controller whether neural animation
      // chunks are currently buffered and valid at the active playhead time.
      const mbStep = mbDriver?.update(playheadSec, step, loco, proceduralMotion);
      if (mbDriver) {
        const status: WorldMotionBricksStatus = mbDriver.getStatus();
        outerGroup.userData.motionBricksStatus = status;
      }

      // Cross-fade into neural MotionBricks when ready, or smoothly back to the procedural gait.
      const desired: CharacterMotionId = mbStep?.useMotionBricks ? 'motionbricks' : proceduralMotion;
      if (desired !== currentMotion) {
        currentMotion = desired;
        m5Handle.setMotion(desired, desired === 'motionbricks' ? 0.22 : 0.18);
      }

      if (trail) {
        // Drive cloak wind from the procedural gait speed even while MotionBricks animates the body.
        const mix = 1 - Math.exp(-step * 22);
        trail[0] = THREE.MathUtils.lerp(trail[0], proceduralMotion === 'walk' ? 1 : 0, mix);
        trail[1] = THREE.MathUtils.lerp(trail[1], proceduralMotion === 'run' ? 1 : 0, mix);
      }
      playheadSec = m5Handle.tick(step).timeSec;
      lowerTime += step;
      lower?.advance(proceduralMotion, lowerTime, step, false);
      syncPoseAnchors();
      if (useLiveClothCape) {
        // Step NeDO cloth explicitly after matrices update for 0-frame lag under WebGPURenderer.
        for (const cloth of m5Handle.getActiveClothHandles()) {
          if (cloth.mesh.visible && 'stepBeforeRender' in cloth && typeof cloth.stepBeforeRender === 'function') {
            cloth.stepBeforeRender();
          }
        }
        outerGroup.userData.nedoClothTelemetry = m5Handle.getNedoTelemetry?.() ?? null;
      }
    },

    setGaitPhase(phase: number): void {
      if (disposed) return;
      lowerTime = phase * 1.2;
      playheadSec = m5Handle.setTime(lowerTime).timeSec;
      lower?.advance(currentMotion === 'motionbricks' ? 'walk' : currentMotion, lowerTime, 0, true);
      syncPoseAnchors();
    },

    retain(): void {
      refCount += 1;
      pendingRelease = false;
    },

    release(): void {
      refCount = Math.max(0, refCount - 1);
      if (refCount === 0 && !pendingRelease) {
        pendingRelease = true;
        queueMicrotask(() => {
          if (pendingRelease && refCount === 0) {
            performDispose();
          }
        });
      }
    },

    dispose(): void {
      refCount = 0;
      pendingRelease = false;
      performDispose();
    },

    stats() {
      const m5Triangles =
        (m5Handle.body.triangleCount ?? 0) + (m5Handle.wardrobe?.totalTriangles ?? 0);
      return {
        segments: m5Handle.rig.bones.length,
        triangles: m5Triangles,
        renderMode: 'solid' as const,
      };
    },
  };

  return handle;
}
