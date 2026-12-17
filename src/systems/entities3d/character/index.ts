// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 24/11/2026, 18:08:39
 * Dependents: components/DesignPreview/steps/CharacterEngine6Studio.tsx, components/DesignPreview/steps/Engine6StudioInspector.tsx, components/DesignPreview/steps/Engine6StudioToolbar.tsx, components/DesignPreview/steps/engine6StudioConfig.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/assembleEntity.ts
 * Imports: 13 files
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
//   Provides the unified public entry point (`assembleProceduralCharacter`),
//   deterministic recipe serialization (`serializeCharacterRecipe` /
//   `deserializeCharacterRecipe`), LRU geometry caching, skin-weight heatmap
//   inspection, and interactive debug overlays (skeleton bones, anatomical
//   landmarks, collision capsules, and cross-section layer slices) for
//   Engine #6.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Zero-leak boundary module under `src/systems/entities3d/character/`.
//   Can be used directly by Aralia's `EntityForgeScene`, `PlayerAvatar`,
//   `OccupantFigure`, `crowdBake`, or imported standalone into external
//   Three.js studios.
// ============================================================================

import * as THREE from 'three';
import {
  type AnatomicalContract,
  type BiologicalSex,
  type CharacterBodyParameters,
  buildAnatomicalContract,
  sampleBodyCrossSection,
  sampleLayerCrossSection,
  GARMENT_LAYER_ORDER,
} from './anatomicalContract';
import {
  type BodyPaletteColors,
  type BuiltCharacterSkeleton,
  type CharacterBodyAssembly,
  buildCharacterBody,
  buildCharacterSkeleton,
} from './bodyGeometry';
import {
  type BuiltEquipmentPiece,
  type EquippedWardrobeAssembly,
  type LayeredOutfitPresetId,
  type SharedEquipmentId,
  LAYERED_OUTFIT_PRESETS,
  SHARED_EQUIPMENT_DEFINITIONS,
  equipCharacterWardrobe,
} from './equipmentEngine';
import {
  type CharacterMotionId,
  type ExternalMotionClip,
  type HandPoseMode,
  type MotionEvaluationResult,
  CharacterMotionController,
} from './motionDriver';
import {
  type CharacterAcceptanceFixture,
  type QualityGateReport,
  evaluateMeshQualityGates,
} from './acceptanceFixtures';
import { ClothGarment } from '../three/cloth/clothGarment';
import { capePanel } from '../three/cloth/garmentPanels';
import {
  SHOWCASE_SLUNG_GEAR_ITEMS,
  buildEngine6ClothColliders,
  buildExtraShowcaseGarments,
  buildSkinnedSlungGearMeshes,
  cloneClothShowcaseConfig,
  createDefaultClothShowcaseConfig,
  engine6BoneResolver,
  hasExtraShowcaseCloth,
  showcaseConfigSignature,
  type ClothShowcaseConfig,
  type SlungGearAssembly,
} from './showcaseClothAndGear';

export * from './anatomicalContract';
export * from './bodyGeometry';
export * from './skinDetailTexture';
export * from './equipmentEngine';
export * from './motionDriver';
export * from './motionBricks/somaRetarget';
export * from './motionBricks/footLockIk';
export * from './motionBricks/generatedClip';
export * from './motionBricks/motionBricksStream';
export * from './motionBricks/motionBricksClient';
export * from './motionBricks/stageProps';
export * from './acceptanceFixtures';
export * from './wildkinMetaHumanAdapter';
export * from './showcaseClothAndGear';

// ============================================================================
// ENGINE REQUEST, TIMING & HANDLE CONTRACTS
// ============================================================================

export interface CharacterDebugOverlayOptions {
  showSkeleton?: boolean;
  showLandmarks?: boolean;
  /** The anatomical contract's capsules (procedural bodies). */
  showColliders?: boolean;
  /** The fitted CLOTH collider shell — the shapes the garment solver tests
   * against, drawn as a grid over the body. Only handles that own cloth
   * colliders (the Wildkin M5 adapter) can answer it. */
  showColliderShell?: boolean;
  /** The EXACT shells: one lattice per drawn surface (the body skin, and each
   * garment as its own layer), sampled from that surface's own mesh, so the
   * grid lies on what is drawn instead of on a fitted approximation of it.
   * Only handles that own a skinned GLB (the Wildkin M5 adapter) can answer it. */
  showSkinShell?: boolean;
  showCrossSectionSlice?: boolean;
  crossSectionTorsoU?: number;
  wireframe?: boolean;
}

export interface CharacterEngineRequest {
  raceId: string;
  sex?: BiologicalSex;
  seed?: number | string;
  bodyOverrides?: Partial<CharacterBodyParameters>;
  palette?: Partial<BodyPaletteColors>;
  outfitPreset?: LayeredOutfitPresetId;
  equipmentIds?: SharedEquipmentId[];
  initialMotion?: CharacterMotionId;
  handPose?: HandPoseMode;
  useCache?: boolean;
}

export interface CharacterGenerationTiming {
  contractMs: number;
  bodyGeometryMs: number;
  equipmentMs: number;
  totalMs: number;
  fromCache: boolean;
}

export interface ProceduralCharacterHandle {
  root: THREE.Group;
  contract: AnatomicalContract;
  rig: BuiltCharacterSkeleton;
  body: CharacterBodyAssembly;
  wardrobe: EquippedWardrobeAssembly;
  motionController: CharacterMotionController;
  timing: CharacterGenerationTiming;
  qualityReport: QualityGateReport;
  /** Equips a new set of equipment items and re-evaluates layer clearance locally. */
  setEquipment(itemIds: SharedEquipmentId[]): EquippedWardrobeAssembly;
  /** Applies one of the 6 layered outfit presets (or bare / plate showcase). */
  setOutfitPreset(presetId: LayeredOutfitPresetId): EquippedWardrobeAssembly;
  /** Switches the active motion clip with smooth cross-fading. */
  setMotion(motionId: CharacterMotionId, transitionSec?: number): void;
  /**
   * Attaches (or clears, with null) a sampled motion clip played while the
   * `'motionbricks'` motion is active. Does not switch motions by itself.
   */
  setExternalMotionClip(clip: ExternalMotionClip | null): void;
  /** Overrides 5-digit hand pose (`open` | `relaxed` | `fist` | `grasp`), optionally per side `(left, right)`. */
  setHandPose(mode?: HandPoseMode, rightMode?: HandPoseMode): void;
  /** Advances animation by `dtSec`. */
  tick(dtSec: number): MotionEvaluationResult;
  /** Seeks deterministically to `timeSec` for frame-by-frame scrubbing & capture. */
  setTime(timeSec: number): MotionEvaluationResult;
  /** Updates interactive debug overlays (skeleton, landmarks, colliders, cross-section slice). */
  setDebugOverlays(opts: CharacterDebugOverlayOptions): void;
  /** Highlights skin weights for `boneName` as a false-color heatmap (`null` restores PBR colors). */
  setWeightHeatmapBone(boneName: string | null): void;
  /** Exports a deterministic, reproducible JSON recipe for this character + outfit. */
  exportRecipeJson(): string;
  /** Releases GPU buffers and materials owned by this instance. */
  dispose(): void;
  /** Optional post-physics/collision hook to sync external skeletons (e.g. Wildkin M5). */
  syncExternalRig?: () => void;
  /** Toggle showcase cloth garments (`cloak`, `robe`, `hood`, `tabard`, `skirt`) and chest-skinned slung gear. */
  setClothShowcase?: (cfg: ClothShowcaseConfig) => void;
  /** Read active Multi-Garment Showcase & Slung Gear configuration. */
  getClothShowcase?: () => ClothShowcaseConfig;
  /** Returns active simulated cloth handles (`ClothGarment` / `JoltClothGarment` / NeDO) for inspection or 3D cloth tug. */
  getActiveClothHandles?: () => Array<{
    mesh: THREE.Mesh;
    readPositions(): Float32Array | null;
    stepBeforeRender?: () => void;
  }>;
}

// ============================================================================
// DETERMINISTIC LRU CACHE FOR BODY GEOMETRY & CONTRACTS
// ============================================================================

interface CachedWardrobeItemTemplate {
  pieceMeta: Omit<BuiltEquipmentPiece, 'mesh'>;
  geometry: THREE.BufferGeometry;
}

interface CachedWardrobeTemplate {
  items: CachedWardrobeItemTemplate[];
  totalTriangles: number;
  mobilityMultiplier: number;
  activeLayersByZone: EquippedWardrobeAssembly['activeLayersByZone'];
}

interface CachedBodyTemplate {
  contract: AnatomicalContract;
  geometry: THREE.BufferGeometry;
  baseColors: Float32Array;
  qualityReport: QualityGateReport;
  wardrobeTemplates: Map<string, CachedWardrobeTemplate>;
}

const MAX_BODY_CACHE_ENTRIES = 64;
const bodyTemplateCache = new Map<string, CachedBodyTemplate>();

export function getCharacterCacheKey(req: CharacterEngineRequest): string {
  return JSON.stringify({
    v: 'e6-heads-v3',
    r: (req.raceId || 'human').toLowerCase(),
    s: req.sex || 'male',
    seed: req.seed ?? 'default',
    b: req.bodyOverrides || {},
    p: req.palette || {},
  });
}

export function clearCharacterEngineCache(): void {
  for (const entry of bodyTemplateCache.values()) {
    entry.geometry.dispose();
    for (const wt of entry.wardrobeTemplates.values()) {
      for (const item of wt.items) {
        item.geometry.dispose();
      }
    }
  }
  bodyTemplateCache.clear();
}

export function getCharacterEngineCacheStats(): { size: number; maxEntries: number } {
  return { size: bodyTemplateCache.size, maxEntries: MAX_BODY_CACHE_ENTRIES };
}

// ============================================================================
// DEBUG OVERLAY BUILDER (SKELETON, LANDMARKS, COLLIDERS, LAYER SLICE)
// ============================================================================

function rebuildDebugOverlays(
  debugGroup: THREE.Group,
  contract: AnatomicalContract,
  rig: BuiltCharacterSkeleton,
  opts: CharacterDebugOverlayOptions,
): void {
  while (debugGroup.children.length > 0) {
    const child = debugGroup.children[0];
    debugGroup.remove(child);
  }

  // 1. Skeleton Bone Axes & Joint Hierarchy Lines
  if (opts.showSkeleton) {
    const pts: number[] = [];
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    for (const j of contract.joints) {
      if (!j.parent) continue;
      const bChild = rig.boneByName.get(j.name);
      const bParent = rig.boneByName.get(j.parent);
      if (bChild && bParent) {
        bParent.getWorldPosition(tmpA);
        bChild.getWorldPosition(tmpB);
        pts.push(tmpA.x, tmpA.y, tmpA.z, tmpB.x, tmpB.y, tmpB.z);
      }
    }
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    const lines = new THREE.LineSegments(lineGeom, lineMat);
    lines.renderOrder = 999;
    debugGroup.add(lines);
  }

  // 2. Authoritative Anatomical Landmarks
  if (opts.showLandmarks) {
    const sphereGeom = new THREE.SphereGeometry(contract.measurements.heightM * 0.008, 8, 6);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      depthTest: false,
    });
    for (const [key, val] of Object.entries(contract.landmarks)) {
      if (Array.isArray(val) && val.length === 3 && typeof val[0] === 'number') {
        const marker = new THREE.Mesh(sphereGeom, sphereMat);
        marker.position.set(val[0], val[1], val[2]);
        marker.name = `landmark:${key}`;
        marker.renderOrder = 1000;
        debugGroup.add(marker);
      }
    }
  }

  // 3. Derived Collision Capsules
  if (opts.showColliders) {
    const wireMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      wireframe: true,
      transparent: true,
      opacity: 0.55,
    });
    for (const cap of contract.colliders) {
      const len = Math.hypot(
        cap.b[0] - cap.a[0],
        cap.b[1] - cap.a[1],
        cap.b[2] - cap.a[2],
      );
      const cGeom = new THREE.CapsuleGeometry(cap.radius, Math.max(0.01, len), 4, 10);
      const cMesh = new THREE.Mesh(cGeom, wireMat);
      cMesh.position.set(
        (cap.a[0] + cap.b[0]) * 0.5,
        (cap.a[1] + cap.b[1]) * 0.5,
        (cap.a[2] + cap.b[2]) * 0.5,
      );
      debugGroup.add(cMesh);
    }
  }

  // 4. Cross-Section Layer Clearance Slice Ring (`skin` -> `undergarment` -> `padding` -> `mail` -> `plate` -> `outer`)
  if (opts.showCrossSectionSlice) {
    const uSlice = opts.crossSectionTorsoU ?? 0.68; // Default across chest/bust peak
    const hipBottomY = contract.landmarks.pubicSymphysis[1] - contract.measurements.heightM * 0.014;
    const neckBaseY = contract.jointMap['neck'].worldPos[1];
    const sliceY = hipBottomY + uSlice * (neckBaseY - hipBottomY);

    const layerColors: Record<string, number> = {
      skin: 0xf97316,
      undergarment: 0xfef08a,
      padding: 0xa855f7,
      mail: 0x38bdf8,
      plate: 0x22c55e,
      outer: 0xef4444,
    };

    const SEGS = 48;
    for (const layer of GARMENT_LAYER_ORDER) {
      const pts: number[] = [];
      for (let s = 0; s <= SEGS; s++) {
        const theta = (s / SEGS) * Math.PI * 2;
        const pt =
          layer === 'skin'
            ? sampleBodyCrossSection(contract, 'torso', uSlice, theta)
            : sampleLayerCrossSection(contract, 'torso', uSlice, theta, layer, 0.004, 0.92);
        pts.push(pt.x, sliceY, pt.z);
      }
      const lGeom = new THREE.BufferGeometry();
      lGeom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const lMat = new THREE.LineBasicMaterial({
        color: layerColors[layer] || 0xffffff,
        depthTest: false,
      });
      const loop = new THREE.Line(lGeom, lMat);
      loop.renderOrder = 1001;
      debugGroup.add(loop);
    }
  }
}

// ============================================================================
// MAIN ENGINE ASSEMBLY ENTRY POINT
// ============================================================================

/**
 * Assembles a complete procedural 3D character from a `CharacterEngineRequest`
 * or `CharacterAcceptanceFixture`, returning a live `ProceduralCharacterHandle`.
 */
export function assembleProceduralCharacter(
  req: CharacterEngineRequest,
): ProceduralCharacterHandle {
  const t0 = performance.now();
  const sex: BiologicalSex = req.sex || 'male';
  const seed = req.seed ?? 1001;
  const cacheKey = getCharacterCacheKey(req);

  let contract: AnatomicalContract;
  let body: CharacterBodyAssembly;
  let baseBodyColors: Float32Array;
  let fromCache = false;

  const tContract0 = performance.now();
  const cached = req.useCache !== false ? bodyTemplateCache.get(cacheKey) : undefined;

  if (cached) {
    fromCache = true;
    contract = buildAnatomicalContract(req.raceId, sex, req.bodyOverrides, seed);
    const clonedGeom = cached.geometry.clone();
    baseBodyColors = new Float32Array(cached.baseColors);
    const contractMs = performance.now() - tContract0;

    const tBody0 = performance.now();
    const rig = buildCharacterSkeleton(contract);
    const bodyMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: contract.raceSpec.surfacePbr.roughness,
      metalness: contract.raceSpec.surfacePbr.metalness,
    });
    bodyMaterial.name = `engine6.skin.${contract.raceId}`;
    const bodyMesh = new THREE.SkinnedMesh(clonedGeom, bodyMaterial);
    bodyMesh.name = 'engine6:characterBody';
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyMesh.add(rig.rootBone);
    bodyMesh.updateMatrixWorld(true);
    rig.skeleton.calculateInverses();
    bodyMesh.bind(rig.skeleton);
    const vertexCount = clonedGeom.getAttribute('position').count;
    const triangleCount = clonedGeom.index ? clonedGeom.index.count / 3 : vertexCount / 3;
    body = {
      contract,
      rig,
      bodyMesh,
      bodyMaterial,
      vertexCount,
      triangleCount,
    };
    const bodyGeometryMs = performance.now() - tBody0;

    return finalizeCharacterHandle(
      req,
      contract,
      body,
      baseBodyColors,
      t0,
      contractMs,
      bodyGeometryMs,
      fromCache,
      cached.qualityReport,
      cached,
    );
  }

  contract = buildAnatomicalContract(req.raceId, sex, req.bodyOverrides, seed);
  const contractMs = performance.now() - tContract0;

  const tBody0 = performance.now();
  body = buildCharacterBody(contract, req.palette);
  const colAttr = body.bodyMesh.geometry.getAttribute('color');
  baseBodyColors = new Float32Array(colAttr.array as Float32Array);
  const computedQuality = evaluateMeshQualityGates(
    body.bodyMesh.geometry,
    body.rig.boneIndexByName,
    contract.measurements.heightM,
  );

  let cacheEntry: CachedBodyTemplate | undefined;
  if (req.useCache !== false) {
    if (bodyTemplateCache.size >= MAX_BODY_CACHE_ENTRIES) {
      const oldestKey = bodyTemplateCache.keys().next().value;
      if (oldestKey) {
        const old = bodyTemplateCache.get(oldestKey);
        old?.geometry.dispose();
        if (old) {
          for (const wt of old.wardrobeTemplates.values()) {
            for (const item of wt.items) item.geometry.dispose();
          }
        }
        bodyTemplateCache.delete(oldestKey);
      }
    }
    cacheEntry = {
      contract,
      geometry: body.bodyMesh.geometry.clone(),
      baseColors: new Float32Array(baseBodyColors),
      qualityReport: computedQuality,
      wardrobeTemplates: new Map(),
    };
    bodyTemplateCache.set(cacheKey, cacheEntry);
  }
  const bodyGeometryMs = performance.now() - tBody0;

  return finalizeCharacterHandle(
    req,
    contract,
    body,
    baseBodyColors,
    t0,
    contractMs,
    bodyGeometryMs,
    fromCache,
    computedQuality,
    cacheEntry,
  );
}

function instantiateCachedWardrobe(
  template: CachedWardrobeTemplate,
  rig: BuiltCharacterSkeleton,
): EquippedWardrobeAssembly {
  const group = new THREE.Group();
  group.name = 'engine6:wardrobe';
  const items: BuiltEquipmentPiece[] = [];

  for (const tplItem of template.items) {
    const def = SHARED_EQUIPMENT_DEFINITIONS[tplItem.pieceMeta.id];
    const geom = tplItem.geometry.clone();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: def.pbr.roughness,
      metalness: def.pbr.metalness,
      side: THREE.DoubleSide,
    });
    material.name = `engine6.gear.${def.id}`;
    const mesh = new THREE.SkinnedMesh(geom, material);
    mesh.name = `engine6:gear:${def.id}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.bind(rig.skeleton);
    group.add(mesh);
    items.push({
      ...tplItem.pieceMeta,
      mesh,
    });
  }

  return {
    group,
    items,
    totalTriangles: template.totalTriangles,
    mobilityMultiplier: template.mobilityMultiplier,
    activeLayersByZone: template.activeLayersByZone,
  };
}

function finalizeCharacterHandle(
  req: CharacterEngineRequest,
  contract: AnatomicalContract,
  body: CharacterBodyAssembly,
  baseBodyColors: Float32Array,
  t0: number,
  contractMs: number,
  bodyGeometryMs: number,
  fromCache: boolean,
  qualityReport: QualityGateReport,
  cacheEntry?: CachedBodyTemplate,
): ProceduralCharacterHandle {
  // Skinned meshes translate far from their bind-pose bounding sphere during
  // root-motion locomotion and jumps; disable frustum culling so armor and body
  // pieces never disappear mid-stride or mid-air.
  const disableSkinnedFrustumCulling = (obj: THREE.Object3D) => {
    obj.traverse((child) => {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
        child.frustumCulled = false;
      }
    });
  };

  const root = new THREE.Group();
  root.name = `engine6:character:${contract.raceId}:${contract.sex}`;
  disableSkinnedFrustumCulling(body.bodyMesh);
  root.add(body.bodyMesh);

  // Determine initial equipment list from `equipmentIds` or `outfitPreset`
  const presetId: LayeredOutfitPresetId = req.outfitPreset || 'plate_showcase';
  const initialEquipment: SharedEquipmentId[] =
    req.equipmentIds ?? LAYERED_OUTFIT_PRESETS[presetId]?.items ?? [];

  const tEq0 = performance.now();
  let currentEquipmentIds: SharedEquipmentId[] = [...initialEquipment];
  const eqKey = [...currentEquipmentIds].sort().join(',');
  let wardrobe: EquippedWardrobeAssembly;
  const cachedWt = cacheEntry?.wardrobeTemplates.get(eqKey);
  if (cachedWt) {
    wardrobe = instantiateCachedWardrobe(cachedWt, body.rig);
  } else {
    wardrobe = equipCharacterWardrobe(contract, body.rig, currentEquipmentIds);
    if (cacheEntry) {
      cacheEntry.wardrobeTemplates.set(eqKey, {
        items: wardrobe.items.map(({ mesh, ...pieceMeta }) => ({
          pieceMeta,
          geometry: mesh.geometry.clone(),
        })),
        totalTriangles: wardrobe.totalTriangles,
        mobilityMultiplier: wardrobe.mobilityMultiplier,
        activeLayersByZone: wardrobe.activeLayersByZone,
      });
    }
  }
  disableSkinnedFrustumCulling(wardrobe.group);
  root.add(wardrobe.group);
  const equipmentMs = performance.now() - tEq0;

  const debugGroup = new THREE.Group();
  debugGroup.name = 'engine6:debugOverlays';
  root.add(debugGroup);

  const motionController = new CharacterMotionController(
    contract,
    body.rig,
    wardrobe.mobilityMultiplier,
  );
  if (req.handPose) {
    motionController.setHandPoseOverride(req.handPose);
  }
  const initialMotion: CharacterMotionId = req.initialMotion || 'idle';
  motionController.setMotion(initialMotion, 0.01);
  motionController.applyAtTime(0, 0.02);

  let elapsedSec = 0;
  let currentDebugOpts: CharacterDebugOverlayOptions = {};

  // Multi-Garment Cloth Showcase & Slung Gear state for procedural biped characters.
  let showcaseConfig = createDefaultClothShowcaseConfig(false);
  let showcaseSig = showcaseConfigSignature(showcaseConfig);
  let slungGearAssembly: SlungGearAssembly | null = null;
  let showcaseGarments: ClothGarment[] = [];

  const clearProceduralShowcase = () => {
    for (const g of showcaseGarments) {
      root.remove(g.mesh);
      g.dispose();
    }
    showcaseGarments = [];
    if (slungGearAssembly) {
      for (const m of slungGearAssembly.meshes) root.remove(m);
      slungGearAssembly.dispose();
      slungGearAssembly = null;
    }
  };

  /** Temporarily reset driver bones to neutral bind pose while cutting & seeding cloth panels. */
  const withProceduralBindPose = <T>(fn: () => T): T => {
    const savedPos = body.rig.bones.map((b) => b.position.clone());
    const savedQuat = body.rig.bones.map((b) => b.quaternion.clone());
    try {
      for (const j of contract.joints) {
        const b = body.rig.boneByName.get(j.name);
        if (b) {
          b.position.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]);
          b.quaternion.identity();
        }
      }
      root.updateMatrixWorld(true);
      return fn();
    } finally {
      body.rig.bones.forEach((b, idx) => {
        b.position.copy(savedPos[idx]);
        b.quaternion.copy(savedQuat[idx]);
      });
      root.updateMatrixWorld(true);
    }
  };

  const timing: CharacterGenerationTiming = {
    contractMs,
    bodyGeometryMs,
    equipmentMs,
    totalMs: performance.now() - t0,
    fromCache,
  };

  const disposeGroupMeshes = (grp: THREE.Group) => {
    grp.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry?.dispose();
        if (Array.isArray(m.material)) {
          m.material.forEach((mat) => mat.dispose());
        } else {
          m.material?.dispose();
        }
      }
    });
  };

  const handle: ProceduralCharacterHandle = {
    root,
    contract,
    rig: body.rig,
    body,
    wardrobe,
    motionController,
    timing,
    qualityReport,

    setEquipment(itemIds: SharedEquipmentId[]): EquippedWardrobeAssembly {
      root.remove(wardrobe.group);
      disposeGroupMeshes(wardrobe.group);
      currentEquipmentIds = [...itemIds];
      wardrobe = equipCharacterWardrobe(contract, body.rig, currentEquipmentIds);
      handle.wardrobe = wardrobe;
      motionController.mobilityMultiplier = wardrobe.mobilityMultiplier;
      disableSkinnedFrustumCulling(wardrobe.group);
      root.add(wardrobe.group);
      if (
        currentDebugOpts.showColliders ||
        currentDebugOpts.showCrossSectionSlice ||
        currentDebugOpts.showSkeleton ||
        currentDebugOpts.showLandmarks
      ) {
        rebuildDebugOverlays(debugGroup, contract, body.rig, currentDebugOpts);
      }
      return wardrobe;
    },

    setOutfitPreset(nextPreset: LayeredOutfitPresetId): EquippedWardrobeAssembly {
      const items = LAYERED_OUTFIT_PRESETS[nextPreset]?.items ?? [];
      return handle.setEquipment(items);
    },

    setMotion(motionId: CharacterMotionId, transitionSec = 0.22): void {
      motionController.setMotion(motionId, transitionSec);
    },

    setExternalMotionClip(clip: ExternalMotionClip | null): void {
      motionController.setExternalClip(clip);
    },

    setHandPose(mode?: HandPoseMode, rightMode?: HandPoseMode): void {
      if (arguments.length <= 1) {
        motionController.setHandPoseOverride(mode);
      } else {
        motionController.setHandPoseOverride(mode, rightMode);
      }
      motionController.applyAtTime(elapsedSec, 0.25);
    },

    tick(dtSec: number): MotionEvaluationResult {
      elapsedSec += dtSec;
      const res = motionController.applyAtTime(elapsedSec, dtSec);
      if (currentDebugOpts.showSkeleton) {
        rebuildDebugOverlays(debugGroup, contract, body.rig, currentDebugOpts);
      }
      return res;
    },

    setTime(timeSec: number): MotionEvaluationResult {
      elapsedSec = timeSec;
      const res = motionController.applyAtTime(timeSec, 0.25);
      if (currentDebugOpts.showSkeleton) {
        rebuildDebugOverlays(debugGroup, contract, body.rig, currentDebugOpts);
      }
      return res;
    },

    setDebugOverlays(opts: CharacterDebugOverlayOptions): void {
      currentDebugOpts = { ...currentDebugOpts, ...opts };
      body.bodyMaterial.wireframe = Boolean(currentDebugOpts.wireframe);
      for (const item of wardrobe.items) {
        (item.mesh.material as THREE.MeshStandardMaterial).wireframe = Boolean(
          currentDebugOpts.wireframe,
        );
      }
      rebuildDebugOverlays(debugGroup, contract, body.rig, currentDebugOpts);
    },

    setWeightHeatmapBone(boneName: string | null): void {
      const colAttr = body.bodyMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
      if (!boneName) {
        colAttr.array.set(baseBodyColors);
        colAttr.needsUpdate = true;
        return;
      }
      const targetIdx = body.rig.boneIndexByName.get(boneName) ?? -1;
      const si = body.bodyMesh.geometry.getAttribute('skinIndex');
      const sw = body.bodyMesh.geometry.getAttribute('skinWeight');
      for (let i = 0; i < colAttr.count; i++) {
        let w = 0;
        if (si.getX(i) === targetIdx) w += sw.getX(i);
        if (si.getY(i) === targetIdx) w += sw.getY(i);
        if (si.getZ(i) === targetIdx) w += sw.getZ(i);
        if (si.getW(i) === targetIdx) w += sw.getW(i);
        // Heatmap ramp: deep blue (0) -> cyan (0.25) -> green (0.5) -> yellow (0.75) -> bright red (1.0)
        const r = Math.max(0, Math.min(1, (w - 0.35) * 2.2));
        const g = Math.max(0, Math.min(1, 1 - Math.abs(w - 0.5) * 2.2));
        const b = Math.max(0, Math.min(1, (0.65 - w) * 2.0));
        colAttr.setXYZ(i, r, g, b);
      }
      colAttr.needsUpdate = true;
    },

    exportRecipeJson(): string {
      return JSON.stringify(
        {
          schema: 'aralia-engine6-character-recipe/1',
          raceId: contract.raceId,
          sex: contract.sex,
          seed: contract.seed,
          bodyPlan: contract.bodyPlan,
          params: contract.params,
          equipmentIds: currentEquipmentIds,
          motionId: motionController.getMotion(),
        },
        null,
        2,
      );
    },

    dispose(): void {
      clearProceduralShowcase();
      disposeGroupMeshes(wardrobe.group);
      disposeGroupMeshes(debugGroup);
      body.bodyMesh.geometry.dispose();
      body.bodyMaterial.dispose();
    },

    getClothShowcase(): ClothShowcaseConfig {
      return cloneClothShowcaseConfig(showcaseConfig);
    },

    getActiveClothHandles() {
      return showcaseGarments;
    },

    setClothShowcase(nextCfg: ClothShowcaseConfig): void {
      const nextSig = showcaseConfigSignature(nextCfg);
      if (nextSig === showcaseSig) return;
      showcaseSig = nextSig;
      showcaseConfig = cloneClothShowcaseConfig(nextCfg);
      clearProceduralShowcase();

      if (contract.bodyPlan !== 'biped' || !body.bodyMesh.isSkinnedMesh) return;
      const anyCloth = showcaseConfig.garments.cloak || hasExtraShowcaseCloth(showcaseConfig);
      const activeGearIds = SHOWCASE_SLUNG_GEAR_ITEMS
        .filter((item) => showcaseConfig.slungGear[item.id])
        .map((item) => item.id);
      if (!anyCloth && activeGearIds.length === 0) return;

      withProceduralBindPose(() => {
        const hM = contract.measurements.heightM;
        const colliders = buildEngine6ClothColliders(body.bodyMesh, contract);
        const chestIdx = body.rig.boneIndexByName.get('chest') ?? 0;

        slungGearAssembly = buildSkinnedSlungGearMeshes(
          activeGearIds,
          body.bodyMesh,
          chestIdx,
          hM,
          colliders,
        );
        for (const m of slungGearAssembly.meshes) root.add(m);

        const colliderMeshes: THREE.SkinnedMesh[] = [body.bodyMesh, ...slungGearAssembly.meshes];
        for (const item of wardrobe.items) {
          if ((item.mesh as THREE.SkinnedMesh).isSkinnedMesh) {
            colliderMeshes.push(item.mesh as THREE.SkinnedMesh);
          }
        }

        const innerActive = Boolean(
          showcaseConfig.garments.robe || showcaseConfig.garments.skirt || showcaseConfig.garments.tabard,
        );
        if (showcaseConfig.garments.cloak) {
          const capeCols = innerActive
            ? colliders.map((c) =>
                c.id.startsWith('torso.') || c.id.startsWith('leg')
                  ? { ...c, hx: c.hx.map((v) => v + 0.005), hz: c.hz.map((v) => v + 0.005) }
                  : c,
              )
            : colliders;
          const cloakGarment = new ClothGarment(
            capePanel(capeCols, hM, { length: 'calf', hemSpread: 1.55, slack: 1.12, spacingFactor: 0.022 }),
            body.bodyMesh,
            capeCols,
            root,
            {
              colorHex: '#5c2f33',
              liningHex: '#31181b',
              colliderMeshes,
              liveClothMargin: innerActive ? 0.011 : 0.006,
              boneNameOf: engine6BoneResolver,
            },
          );
          cloakGarment.mesh.name = 'cloth:showcase:cloak';
          cloakGarment.mesh.renderOrder = 2;
          cloakGarment.mesh.castShadow = true;
          root.add(cloakGarment.mesh);
          showcaseGarments.push(cloakGarment);
        }

        const extras = buildExtraShowcaseGarments(showcaseConfig, {
          bodyMesh: body.bodyMesh,
          colliders,
          colliderMeshes,
          ground: root,
          heightM: hM,
          boneNameOf: engine6BoneResolver,
        });
        for (const g of extras) {
          root.add(g.mesh);
          showcaseGarments.push(g);
        }
      });
    },
  };

  return handle;
}

/** Convenience helper to assemble any `CharacterAcceptanceFixture` directly. */
export function assembleAcceptanceFixture(
  fixture: CharacterAcceptanceFixture,
  overrideEquipment?: SharedEquipmentId[],
): ProceduralCharacterHandle {
  return assembleProceduralCharacter({
    raceId: fixture.raceId,
    sex: fixture.sex,
    seed: fixture.seed,
    bodyOverrides: fixture.bodyOverrides,
    palette: fixture.palette,
    outfitPreset: fixture.defaultOutfit,
    equipmentIds: overrideEquipment ?? fixture.defaultEquipment,
  });
}
