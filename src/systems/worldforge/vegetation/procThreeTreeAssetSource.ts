/**
 * ============================================================================
 * PROCTHREETREE GEOMETRY & PROCEDURAL PBR ASSET SOURCE
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * This file turns a ProcThreeTree species recipe into ready-to-instance 3D
 * meshes and procedural PBR textures (albedo color, surface normal map, and
 * combined occlusion/roughness/metalness map) normalized into Aralia's unit frame.
 *
 * WHY IT EXISTS:
 * Raw ProcThreeTree models can be 60,000–250,000 triangles and come in native
 * world metres with separate wood/foliage meshes. World3D needs compact,
 * deterministic, cached assets (typically 3,000–8,000 triangles for trees and
 * 6–1,000 triangles for understory plants) standing at y = 0..1 so instanced
 * batches can scale every plant accurately by its real height.
 *
 * HOW IT CONNECTS:
 * - Reads species recipes from: procThreeTreeCatalog.ts
 * - Calls into vendored runtime: vendor/proc-three-tree/src/{rules,grow,maps,lod,growth}.js
 * - Consumed by: VegetationTreeField.tsx, VegetationBushField.tsx,
 *   UnderstoryField.tsx, and SideBySideTrees.tsx.
 * ============================================================================
 */

import * as THREE from 'three';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vendored MIT JS library without TypeScript declarations
import { rules } from '../../../../vendor/proc-three-tree/src/rules.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vendored MIT JS library without TypeScript declarations
import { grow } from '../../../../vendor/proc-three-tree/src/grow.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vendored MIT JS library without TypeScript declarations
import { generateMaps } from '../../../../vendor/proc-three-tree/src/maps.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vendored MIT JS library without TypeScript declarations
import { createMeshLOD } from '../../../../vendor/proc-three-tree/src/lod.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — vendored MIT JS library without TypeScript declarations
import { growthParameters } from '../../../../vendor/proc-three-tree/src/growth.js';
import {
  resolveProcTreeSpec,
  type ProcSpeciesSpec,
} from './procThreeTreeCatalog';

// ============================================================================
// PUBLIC TYPES & CONSTANTS
// ============================================================================

/** Default texture resolution for World3D instanced assets (fast startup + low VRAM). */
export const WORLD_PROC_TEXTURE_RES = 256;

/** Higher texture resolution used when inspecting hero specimens in Design Preview. */
export const PREVIEW_PROC_TEXTURE_RES = 512;

export interface ProcPbrMaps {
  albedo: THREE.DataTexture;
  normal: THREE.DataTexture;
  orm: THREE.DataTexture;
}

export interface ProcVegetationAsset {
  /** Stable cache key identifying species, habit, seed, LOD, and texture size. */
  key: string;
  species: string;
  /** Wood/bark geometry normalized to the unit frame (y = 0..1), or null for herbaceous plants. */
  wood: THREE.BufferGeometry | null;
  /** Foliage/flower/nature geometry normalized to the unit frame (y = 0..1), or null if bare. */
  foliage: THREE.BufferGeometry | null;
  barkMaps: ProcPbrMaps | null;
  leafMaps: ProcPbrMaps | null;
  /** True physical height in metres measured from the raw grown mesh before normalization. */
  measuredHeightM: number;
  /** World-space height in metres after applying the catalog spec's clamps and heightScale. */
  worldHeightM: number;
  /** Combined triangle count across wood and foliage after LOD reduction. */
  triangles: number;
  /** True when the foliage albedo texture contains transparent cutout pixels requiring alphaTest. */
  foliageHasAlphaCutout: boolean;
  dispose(): void;
}

// ============================================================================
// INTERNAL CACHE & GEOMETRY HELPERS
// ============================================================================

const ASSET_CACHE = new Map<string, ProcVegetationAsset>();

/** Disposes a BufferGeometry if present. */
function disposeGeo(geo: THREE.BufferGeometry | null | undefined): void {
  geo?.dispose();
}

/** Disposes all three PBR textures in a map bundle. */
function disposeMaps(maps: ProcPbrMaps | null | undefined): void {
  if (!maps) return;
  maps.albedo.dispose();
  maps.normal.dispose();
  maps.orm.dispose();
}

/**
 * Checks whether a generated RGBA albedo texture actually uses alpha transparency.
 * Leaf cards and cutouts do (alpha < 250); solid 3D mushrooms/moss/logs do not,
 * allowing them to skip alphaTest discard in the shader.
 */
function hasAlphaCutout(albedo: THREE.DataTexture): boolean {
  const data = albedo.image?.data as Uint8Array | Uint8ClampedArray | undefined;
  if (!data) return false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) return true;
  }
  return false;
}

/**
 * Strips ProcThreeTree-only custom vertex attributes (joint, youngSkin, wind)
 * and ensures uv1 exists so Three.js aoMap sampling works identically on WebGL & WebGPU.
 */
function prepareRenderAttributes(geo: THREE.BufferGeometry): void {
  const keep = new Set(['position', 'normal', 'uv', 'uv1', 'color']);
  for (const name of Object.keys(geo.attributes)) {
    if (!keep.has(name)) geo.deleteAttribute(name);
  }
  const pos = geo.getAttribute('position');
  if (!geo.getAttribute('color') && pos) {
    const ones = new Float32Array(pos.count * 3);
    ones.fill(1);
    geo.setAttribute('color', new THREE.BufferAttribute(ones, 3));
  }
  const uv = geo.getAttribute('uv');
  if (uv && !geo.getAttribute('uv1')) {
    // Give `uv1` its own BufferAttribute handle so WebGPU backend disposal of
    // one attribute cannot invalidate the other's GPU buffer prematurely.
    geo.setAttribute('uv1', uv.clone());
  }
}

/**
 * Computes a shared unit-frame transform from the raw wood + foliage meshes:
 * - Vertical bounds [minY, maxY] come from both meshes together so crowns stay
 *   aligned on top of trunks and total height normalizes to exactly 1.0.
 * - Horizontal center (cx, cz) comes from the trunk foot when wood exists so
 *   leaning or asymmetric trees stay rooted at (0, 0, 0) instead of floating.
 */
function computeUnitFrameTransform(
  wood: THREE.BufferGeometry | null,
  foliage: THREE.BufferGeometry | null,
): { cx: number; minY: number; cz: number; spanY: number } {
  const box = new THREE.Box3();
  if (wood) {
    wood.computeBoundingBox();
    if (wood.boundingBox) box.union(wood.boundingBox);
  }
  if (foliage) {
    foliage.computeBoundingBox();
    if (foliage.boundingBox) box.union(foliage.boundingBox);
  }
  if (box.isEmpty()) {
    return { cx: 0, minY: 0, cz: 0, spanY: 1 };
  }

  const minY = box.min.y;
  const maxY = box.max.y;
  const spanY = Math.max(1e-4, maxY - minY);

  // Anchor horizontally on the trunk base (lowest 5% of wood vertices) if wood exists.
  let cx = (box.min.x + box.max.x) * 0.5;
  let cz = (box.min.z + box.max.z) * 0.5;
  if (wood) {
    const pos = wood.getAttribute('position');
    if (pos && pos.count > 0) {
      const footCutoff = minY + spanY * 0.05;
      let sx = 0;
      let sz = 0;
      let n = 0;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) <= footCutoff) {
          sx += pos.getX(i);
          sz += pos.getZ(i);
          n++;
        }
      }
      if (n > 0) {
        cx = sx / n;
        cz = sz / n;
      }
    }
  }

  return { cx, minY, cz, spanY };
}

/** Translates and uniformly scales a geometry into the shared y = 0..1 unit frame. */
function applyUnitFrame(
  geo: THREE.BufferGeometry,
  frame: { cx: number; minY: number; cz: number; spanY: number },
): void {
  const pos = geo.getAttribute('position');
  if (!pos) return;
  const invSpan = 1 / frame.spanY;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(
      i,
      (pos.getX(i) - frame.cx) * invSpan,
      (pos.getY(i) - frame.minY) * invSpan,
      (pos.getZ(i) - frame.cz) * invSpan,
    );
  }
  pos.needsUpdate = true;
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

/** Computes world height in metres from raw measured height and spec constraints. */
function resolveWorldHeightM(spec: ProcSpeciesSpec, measuredHeightM: number): number {
  let h = measuredHeightM * (spec.heightScale ?? 1);
  if (spec.minHeightM !== undefined) h = Math.max(spec.minHeightM, h);
  if (spec.maxHeightM !== undefined) h = Math.min(spec.maxHeightM, h);
  return h;
}

// ============================================================================
// CORE PROCEDURAL ASSET BUILDER
// ============================================================================

/**
 * Generates (or returns from cache) a unit-frame ProcThreeTree geometry + PBR
 * texture bundle for the given species specification.
 */
export function buildOrGetProcAsset(
  spec: ProcSpeciesSpec,
  textureResolution = WORLD_PROC_TEXTURE_RES,
): ProcVegetationAsset {
  const habit = spec.habit ?? 'natural';
  const key = `${spec.species}|${habit}|${spec.seed}|${spec.lodFactor}|${textureResolution}`;
  const cached = ASSET_CACHE.get(key);
  if (cached) return cached;

  // Build recipe without barkResolution so card/nature assets pass rules() validation;
  // `resolution` automatically governs both bark and leaf textures in ProcThreeTree.
  const recipeInput: Record<string, unknown> = {
    species: spec.species,
    seed: spec.seed,
    resolution: textureResolution,
  };
  if (habit !== 'natural') {
    recipeInput.habit = habit;
  }

  const recipe = rules(recipeInput);
  const params = growthParameters(recipe);
  const grown = grow(recipe) as {
    wood: THREE.BufferGeometry;
    foliage: THREE.BufferGeometry;
    leaves: number;
  };

  let woodRaw: THREE.BufferGeometry = grown.wood;
  let foliageRaw: THREE.BufferGeometry = grown.foliage;

  // Apply ProcThreeTree's grid-based mesh LOD reduction when requested and supported.
  // Card plants (ferns/wildflowers) are already 6 triangles and stay untouched.
  if (
    spec.lodFactor > 0
    && spec.lodFactor < 1
    && !recipe.planes
    && (woodRaw as unknown as { lodGrids?: unknown }).lodGrids
  ) {
    const tempWoodMesh = new THREE.Mesh(woodRaw);
    const tempFoliageMesh = new THREE.Mesh(foliageRaw);
    const fakeTree = {
      name: spec.species,
      recipe,
      parameters: params,
      stats: {
        leaves: grown.leaves,
        triangles: ((woodRaw.index?.count ?? 0) + (foliageRaw.index?.count ?? 0)) / 3,
      },
      maps: {},
      children: [tempWoodMesh, tempFoliageMesh],
    };
    const lodGroup = createMeshLOD(fakeTree, spec.lodFactor) as THREE.Group;
    const lodWood = (lodGroup.children[0] as THREE.Mesh).geometry;
    const lodFoliage = (lodGroup.children[1] as THREE.Mesh).geometry;
    // Dispose the high-poly source geometries now that reduced LOD buffers exist.
    woodRaw.dispose();
    foliageRaw.dispose();
    woodRaw = lodWood;
    foliageRaw = lodFoliage;
  }

  // Keep only non-empty geometry channels.
  const wood = woodRaw.index && woodRaw.index.count > 0 ? woodRaw : null;
  if (!wood) disposeGeo(woodRaw);
  const foliage = foliageRaw.index && foliageRaw.index.count > 0 ? foliageRaw : null;
  if (!foliage) disposeGeo(foliageRaw);

  // Measure real botanical height and normalize both parts into one shared unit frame.
  const frame = computeUnitFrameTransform(wood, foliage);
  const measuredHeightM = frame.spanY;
  const worldHeightM = resolveWorldHeightM(spec, measuredHeightM);

  if (wood) {
    prepareRenderAttributes(wood);
    applyUnitFrame(wood, frame);
  }
  if (foliage) {
    prepareRenderAttributes(foliage);
    applyUnitFrame(foliage, frame);
  }

  // Synthesize procedural PBR maps only for the channels that actually have triangles.
  const barkMaps = wood ? (generateMaps(recipe, 'bark') as ProcPbrMaps) : null;
  const leafMaps = foliage ? (generateMaps(recipe, 'leaf') as ProcPbrMaps) : null;
  const foliageHasAlphaCutout = leafMaps ? hasAlphaCutout(leafMaps.albedo) : false;

  const triangles =
    ((wood?.index?.count ?? 0) + (foliage?.index?.count ?? 0)) / 3;

  const asset: ProcVegetationAsset = {
    key,
    species: spec.species,
    wood,
    foliage,
    barkMaps,
    leafMaps,
    measuredHeightM,
    worldHeightM,
    triangles,
    foliageHasAlphaCutout,
    dispose() {
      disposeGeo(wood);
      disposeGeo(foliage);
      disposeMaps(barkMaps);
      disposeMaps(leafMaps);
    },
  };

  ASSET_CACHE.set(key, asset);
  return asset;
}

// ============================================================================
// CONVENIENCE LOOKUPS FOR WORLD3D LAYERS & PREVIEW
// ============================================================================

/** Returns the cached ProcThreeTree PBR asset for a (biome, variant) tree slot. */
export function getProcTreeAsset(biome: string, variant: number): ProcVegetationAsset {
  return buildOrGetProcAsset(resolveProcTreeSpec(biome, variant), WORLD_PROC_TEXTURE_RES);
}

/**
 * Returns the world-space height in metres for a (biome, variant) ProcThreeTree tree.
 * Passed to buildGrownTreeBatches(..., procTreeHeightM) so tree instances scale accurately.
 */
export function procTreeHeightM(biome: string, variant: number): number {
  return getProcTreeAsset(biome, variant).worldHeightM;
}

/** Returns the cached ProcThreeTree PBR asset for a shrub/bush spec. */
export function getProcBushAsset(spec: ProcSpeciesSpec): ProcVegetationAsset {
  return buildOrGetProcAsset(spec, WORLD_PROC_TEXTURE_RES);
}

/** Returns the cached ProcThreeTree PBR asset for an understory spec. */
export function getProcUnderstoryAsset(spec: ProcSpeciesSpec): ProcVegetationAsset {
  return buildOrGetProcAsset(spec, WORLD_PROC_TEXTURE_RES);
}

/** Clears all cached geometries and procedural textures (used by automated tests). */
export function clearProcVegetationCache(): void {
  for (const asset of ASSET_CACHE.values()) {
    asset.dispose();
  }
  ASSET_CACHE.clear();
}
