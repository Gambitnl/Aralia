/**
 * ============================================================================
 * PROCTHREETREE PBR MATERIALS FOR WEBGL & WEBGPU
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * This file builds and caches Three.js PBR materials (albedo texture, normal
 * map, ambient occlusion, roughness, and alpha-cutout foliage) for ProcThreeTree
 * assets on both WebGL (`?gpu=0`) and WebGPU (`?gpu=1`).
 *
 * WHY IT EXISTS:
 * World3D runs on two rendering backends that handle instancing and color
 * tinting differently:
 * 1. WebGL uses MeshStandardMaterial with a small GLSL vertex-shader patch so
 *    each instance's chunk biome color gently harmonizes with the species' own
 *    authored bark/leaf textures instead of crushing them dark.
 * 2. WebGPU (Three r172) ignores onBeforeCompile and requires a TSL
 *    NodeMaterial subclass that reads either `treeMatrix0..3` + `treeTint`
 *    (non-shadow tree groves) or `InstancedMesh` buffers (shadow casters,
 *    shrubs, and understory).
 *
 * HOW IT CONNECTS:
 * - Reads PBR map bundles from: systems/worldforge/vegetation/procThreeTreeAssetSource.ts
 * - Uses TSL instancing helpers from: components/World3D/gpu/instanceNodes.ts
 * - Consumed by: VegetationTreeField.tsx, VegetationBushField.tsx,
 *   UnderstoryField.tsx, and SideBySideTrees.tsx.
 * ============================================================================
 */

import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute,
  clamp,
  diffuseColor,
  dot,
  float,
  instance,
  mat4,
  materialAlphaTest,
  materialColor,
  materialOpacity,
  max as tslMax,
  mix,
  normalLocal,
  positionLocal,
  transformNormal,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import type { ProcPbrMaps, ProcVegetationAsset } from '@/systems/worldforge/vegetation/procThreeTreeAssetSource';
import type { TslNode } from '@/types/tslNode';
import { adoptInstanceNodes, makeInstanceColorNode } from './instanceNodes';
import { isWebGpuWorldEnabled } from '../webgpuWorldFlag';

type N = TslNode;

// ============================================================================
// TINT HARMONIZATION CONSTANTS
// ============================================================================
// ProcThreeTree species already have rich authored colors (white birch bark,
// red maple leaves, pink cherry blossoms, red Fly Agaric caps). Blending a
// clamped, luminance-normalized chunk tint keeps each species distinct while
// letting regional biomes softly unify the forest palette.
// ============================================================================

const WOOD_TINT_BLEND = 0.12;
const FOLIAGE_TINT_BLEND = 0.28;
const FOLIAGE_ALPHA_TEST = 0.43;

// ============================================================================
// WEBGPU TEXTURE COMPATIBILITY HELPER
// ============================================================================

/**
 * Three r172's WebGPUBackend checks `texture.generateMipmaps` rather than
 * uploading custom `DataTexture.mipmaps` arrays for non-compressed textures.
 * When running on WebGPU, switch foliage textures to GPU-generated mipmaps
 * so sampling remains sharp and validation-clean.
 */
function prepareMapsForBackend(maps: ProcPbrMaps, useWebGpu: boolean): ProcPbrMaps {
  if (!useWebGpu) return maps;
  for (const tex of [maps.albedo, maps.normal, maps.orm]) {
    if (tex.mipmaps && tex.mipmaps.length > 0) {
      tex.mipmaps = [];
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
    }
  }
  return maps;
}

// ============================================================================
// WEBGPU TSL NODE MATERIAL
// ============================================================================

class ProcVegetationNodeMaterial extends MeshStandardNodeMaterial {
  tintBlend: number;
  private _instanceColorNode: N = null;

  constructor(tintBlend: number) {
    super();
    this.tintBlend = tintBlend;
  }

  copy(source: this): this {
    super.copy(source);
    this.tintBlend = source.tintBlend;
    return this;
  }

  setupPosition(builder: N): N {
    const object = builder.object;
    this._instanceColorNode = null;

    // Path 1: non-shadow WebGPU tree groves supply explicit matrix/tint vertex attributes
    // so multiple spatial groups share a single compiled shader program.
    if (builder.geometry.hasAttribute('treeMatrix0')) {
      const matrix: N = mat4(
        attribute('treeMatrix0', 'vec4'),
        attribute('treeMatrix1', 'vec4'),
        attribute('treeMatrix2', 'vec4'),
        attribute('treeMatrix3', 'vec4'),
      );
      (positionLocal as N).assign(matrix.mul(positionLocal).xyz);
      (normalLocal as N).assign(transformNormal(normalLocal, matrix));
      if (builder.geometry.hasAttribute('treeTint')) {
        this._instanceColorNode = attribute('treeTint', 'vec3');
      }
      return positionLocal;
    }

    // Path 2: standard InstancedMesh (shadow-casting trees, shrubs, and understory).
    const instanced =
      object?.isInstancedMesh === true
      && object.instanceMatrix
      && object.instanceMatrix.isInstancedBufferAttribute === true;
    if (!instanced) return super.setupPosition(builder);

    const color = makeInstanceColorNode(object);
    this._instanceColorNode = color ? color.node : null;
    const inst: N = instance(object.instanceMatrix.count, object.instanceMatrix, object.instanceColor);
    adoptInstanceNodes(inst, null, color);
    inst.append();

    if (this.positionNode !== null) {
      (positionLocal as N).assign((this.positionNode as N).context({ isPositionNodeInput: true }));
    }
    return positionLocal;
  }

  setupDiffuseColor(builder: N): void {
    const { geometry } = builder;
    // materialColor already multiplies material.color by texture(material.map) RGBA.
    let colorNode: N = this.colorNode ? vec4(this.colorNode) : vec4(materialColor);

    let vColor: N = vec3(1.0);
    if (this.vertexColors === true && geometry.hasAttribute('color')) {
      vColor = vColor.mul(attribute('color', 'vec3'));
    }
    if (this._instanceColorNode !== null && this.tintBlend > 0) {
      const tint: N = this._instanceColorNode;
      const tintLuma: N = tslMax(dot(tint, vec3(0.2126, 0.7152, 0.0722)), 0.08);
      const tintHue: N = clamp(tint.div(tintLuma), vec3(0.45), vec3(1.45));
      const lumaLift: N = mix(float(1.0), clamp(tintLuma.mul(2.1), float(0.78), float(1.14)), float(0.35));
      vColor = vColor.mul(mix(vec3(1.0), tintHue.mul(lumaLift), float(this.tintBlend)));
    }

    const interpolated: N = varying(vColor, 'vAraliaProcVegColor');
    colorNode = vec4(colorNode.xyz.mul(interpolated), colorNode.a);

    (diffuseColor as N).assign(colorNode);
    const opacityNode: N = this.opacityNode ? float(this.opacityNode) : materialOpacity;
    (diffuseColor as N).a.assign((diffuseColor as N).a.mul(opacityNode));

    if (this.alphaTestNode !== null || this.alphaTest > 0) {
      const alphaTestNode: N = this.alphaTestNode !== null ? float(this.alphaTestNode) : materialAlphaTest;
      (diffuseColor as N).a.lessThanEqual(alphaTestNode).discard();
    }
    if (this.transparent === false && this.blending === THREE.NormalBlending && this.alphaToCoverage === false) {
      (diffuseColor as N).a.assign(1.0);
    }
  }
}

// ============================================================================
// WEBGL STANDARD PBR MATERIAL
// ============================================================================

function makeWebGlProcMaterial(
  maps: ProcPbrMaps,
  tintBlend: number,
  alphaTest: number,
  roughness: number,
  cacheTag: string,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    map: maps.albedo,
    normalMap: maps.normal,
    roughnessMap: maps.orm,
    aoMap: maps.orm,
    aoMapIntensity: 0.75,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness,
    metalness: 0,
    alphaTest,
  });

  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <color_vertex>',
      /* glsl */`
      vColor = vec3( 1.0 );
      #ifdef USE_COLOR
        vColor *= color;
      #endif
      #ifdef USE_INSTANCING_COLOR
        vec3 pTint = instanceColor.xyz;
        float pLuma = max( dot( pTint, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.08 );
        vec3 pHue = clamp( pTint / pLuma, vec3( 0.45 ), vec3( 1.45 ) );
        float pLift = mix( 1.0, clamp( pLuma * 2.1, 0.78, 1.14 ), 0.35 );
        vColor.xyz *= mix( vec3( 1.0 ), pHue * pLift, ${tintBlend.toFixed(2)} );
      #endif
      `,
    );
  };
  mat.customProgramCacheKey = () => cacheTag;
  return mat;
}

function makeWebGpuProcMaterial(
  maps: ProcPbrMaps,
  tintBlend: number,
  alphaTest: number,
  roughness: number,
): MeshStandardNodeMaterial {
  const prepared = prepareMapsForBackend(maps, true);
  const mat = new ProcVegetationNodeMaterial(tintBlend);
  mat.color.set('#ffffff');
  mat.map = prepared.albedo;
  mat.normalMap = prepared.normal;
  mat.roughnessMap = prepared.orm;
  mat.aoMap = prepared.orm;
  mat.aoMapIntensity = 0.75;
  mat.vertexColors = true;
  mat.side = THREE.DoubleSide;
  mat.roughness = roughness;
  mat.metalness = 0;
  mat.alphaTest = alphaTest;
  return mat;
}

// ============================================================================
// MATERIAL CACHE & PUBLIC FACTORY
// ============================================================================

export interface ProcMaterialPair {
  wood: THREE.Material | null;
  foliage: THREE.Material | null;
}

const MATERIAL_CACHE = new Map<string, ProcMaterialPair>();

/**
 * Builds or retrieves cached WebGL/WebGPU PBR materials for an asset's wood
 * and foliage channels. Single-mesh preview viewers can pass `forceWebGl: true`
 * when rendering inside an auxiliary WebGLRenderer (like SideBySideTrees).
 */
export function getProcAssetMaterials(
  asset: ProcVegetationAsset,
  options: { forceWebGl?: boolean } = {},
): ProcMaterialPair {
  const useWebGpu = !options.forceWebGl && isWebGpuWorldEnabled();
  const cacheKey = `${asset.key}|${useWebGpu ? 'webgpu' : 'webgl'}`;
  const hit = MATERIAL_CACHE.get(cacheKey);
  if (hit) return hit;

  const wood = asset.barkMaps && asset.wood
    ? (useWebGpu
        ? makeWebGpuProcMaterial(asset.barkMaps, WOOD_TINT_BLEND, 0, 0.92)
        : makeWebGlProcMaterial(asset.barkMaps, WOOD_TINT_BLEND, 0, 0.92, 'aralia-proc-wood-v1'))
    : null;

  const alphaTest = asset.foliageHasAlphaCutout ? FOLIAGE_ALPHA_TEST : 0;
  const foliage = asset.leafMaps && asset.foliage
    ? (useWebGpu
        ? makeWebGpuProcMaterial(asset.leafMaps, FOLIAGE_TINT_BLEND, alphaTest, 0.85)
        : makeWebGlProcMaterial(
            asset.leafMaps,
            FOLIAGE_TINT_BLEND,
            alphaTest,
            0.85,
            alphaTest > 0 ? 'aralia-proc-foliage-cutout-v1' : 'aralia-proc-foliage-solid-v1',
          ))
    : null;

  const pair: ProcMaterialPair = { wood, foliage };
  MATERIAL_CACHE.set(cacheKey, pair);
  return pair;
}

/** Disposes all cached ProcThreeTree PBR materials (for test teardown). */
export function clearProcMaterialCache(): void {
  for (const pair of MATERIAL_CACHE.values()) {
    pair.wood?.dispose();
    pair.foliage?.dispose();
  }
  MATERIAL_CACHE.clear();
}
