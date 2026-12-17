/**
 * ============================================================================
 * BATCHED PROCEDURAL SHRUB & BUSH FIELD FOR WORLD3D
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * This component gathers all scattered bushes across every loaded terrain chunk
 * and draws them as batched, textured ProcThreeTree shrubs (Common Hazel,
 * Common Box, Satsuki Azalea, Common Heather, Big Sagebrush, Creosote Bush,
 * Brittlebush, Dwarf Birch, Labrador Tea, Buttonbush, Jungle Geranium, and
 * Sage-leaved Rockrose) instead of per-chunk flat-shaded spheres.
 *
 * WHY IT EXISTS:
 * Previously, every chunk rendered its bushes as basic low-poly spheres.
 * Batching across chunks by (species, shadow tier) keeps draw calls low while
 * giving every biome real branching, flowering, PBR-textured shrubs on both
 * WebGL and WebGPU.
 *
 * HOW IT CONNECTS:
 * - Mounted by: World3DScene.tsx inside the 'bushes' visibility layer.
 * - Resolves species from: procThreeTreeCatalog.ts & procThreeTreeAssetSource.ts.
 * - Uses PBR materials from: components/World3D/gpu/procVegetationMaterials.ts.
 * ============================================================================
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { VegetationScatter } from '@/systems/world3d/types';
import { getProcBushAsset } from '@/systems/worldforge/vegetation/procThreeTreeAssetSource';
import {
  resolveProcBushSpec,
  type ProcSpeciesSpec,
} from '@/systems/worldforge/vegetation/procThreeTreeCatalog';
import { getProcAssetMaterials } from '../gpu/procVegetationMaterials';

// ============================================================================
// TYPES & HASHING HELPERS
// ============================================================================

export interface BushChunkInput {
  scatter: VegetationScatter;
  offset: readonly [number, number, number];
  castShadow: boolean;
}

interface BushBatch {
  spec: ProcSpeciesSpec;
  castShadow: boolean;
  count: number;
  position: Float32Array;
  scale: Float32Array;
  rotation: Float32Array;
  tilt: Float32Array;
  tiltAxis: Float32Array;
  color: Float32Array;
}

/** Deterministic quantized-position hash (0..1) so bushes stay consistent across chunk reloads. */
function positionHash01(x: number, z: number): number {
  let h =
    Math.imul(Math.round(x * 8) + 374761393, 668265263)
    ^ Math.imul(Math.round(z * 8) + 1442695041, 1597334677);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 0xffffffff;
}

// ============================================================================
// CROSS-CHUNK BUSH BATCHING
// ============================================================================

interface BushAccumulator {
  spec: ProcSpeciesSpec;
  castShadow: boolean;
  position: number[];
  scale: number[];
  rotation: number[];
  tilt: number[];
  tiltAxis: number[];
  color: number[];
}

function buildBushBatches(inputs: readonly BushChunkInput[]): BushBatch[] {
  const accumulators = new Map<string, BushAccumulator>();

  for (const input of inputs) {
    const { scatter, offset, castShadow } = input;
    const count = scatter.positions.length / 3;
    const hasBiomes = Boolean(scatter.biomeCodes && scatter.biomeTable);

    for (let i = 0; i < count; i++) {
      const x = scatter.positions[i * 3] + offset[0];
      const y = scatter.positions[i * 3 + 1] + offset[1];
      const z = scatter.positions[i * 3 + 2] + offset[2];

      const biome = hasBiomes
        ? scatter.biomeTable![scatter.biomeCodes![i]]
        : undefined;
      const r = scatter.colors?.[i * 3];
      const g = scatter.colors?.[i * 3 + 1];
      const b = scatter.colors?.[i * 3 + 2];

      const spec = resolveProcBushSpec(biome, r, g, b, positionHash01(x, z));
      const key = `${spec.species}|${castShadow ? 'near' : 'far'}`;

      let acc = accumulators.get(key);
      if (!acc) {
        acc = {
          spec,
          castShadow,
          position: [],
          scale: [],
          rotation: [],
          tilt: [],
          tiltAxis: [],
          color: [],
        };
        accumulators.set(key, acc);
      }

      const asset = getProcBushAsset(spec);
      acc.position.push(x, y, z);
      acc.scale.push(scatter.scales[i] * asset.worldHeightM);
      acc.rotation.push(scatter.rotations[i]);
      acc.tilt.push(scatter.tilts?.[i] ?? 0);
      acc.tiltAxis.push(
        scatter.tiltAxes ? scatter.tiltAxes[i * 2] : 1,
        scatter.tiltAxes ? scatter.tiltAxes[i * 2 + 1] : 0,
      );
      if (r !== undefined && g !== undefined && b !== undefined) {
        acc.color.push(r, g, b);
      } else {
        acc.color.push(0.32, 0.50, 0.26);
      }
    }
  }

  const out: BushBatch[] = [];
  for (const acc of accumulators.values()) {
    const count = acc.scale.length;
    if (count === 0) continue;
    out.push({
      spec: acc.spec,
      castShadow: acc.castShadow,
      count,
      position: new Float32Array(acc.position),
      scale: new Float32Array(acc.scale),
      rotation: new Float32Array(acc.rotation),
      tilt: new Float32Array(acc.tilt),
      tiltAxis: new Float32Array(acc.tiltAxis),
      color: new Float32Array(acc.color),
    });
  }
  return out;
}

// ============================================================================
// INSTANCED MESH RENDERER
// ============================================================================

const BushPartMesh: React.FC<{
  batch: BushBatch;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  part: 'wood' | 'foliage';
}> = ({ batch, geometry, material, part }) => {
  const ref = useRef<THREE.InstancedMesh>(null);

  // Populate instance matrices and colors in useLayoutEffect so WebGPU sees
  // valid instanceColor buffers on the very first rendered frame.
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const tiltQuat = new THREE.Quaternion();
    const tiltAxis = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const color = new THREE.Color();

    for (let i = 0; i < batch.count; i++) {
      rotation.setFromAxisAngle(yAxis, batch.rotation[i]);
      const tilt = batch.tilt[i];
      if (tilt !== 0) {
        tiltAxis.set(batch.tiltAxis[i * 2], 0, batch.tiltAxis[i * 2 + 1]).normalize();
        // Negative tilt matches vegetationInstanceMatrices.ts slope-conforming convention.
        tiltQuat.setFromAxisAngle(tiltAxis, -tilt);
        rotation.premultiply(tiltQuat);
      }

      const s = batch.scale[i];
      // Slight ground sink (-0.02 * s) keeps shrub root collars seated on slopes.
      pos.set(batch.position[i * 3], batch.position[i * 3 + 1] - 0.02 * s, batch.position[i * 3 + 2]);
      scl.set(s, s, s);
      matrix.compose(pos, rotation, scl);
      mesh.setMatrixAt(i, matrix);

      color.setRGB(
        batch.color[i * 3],
        batch.color[i * 3 + 1],
        batch.color[i * 3 + 2],
        THREE.SRGBColorSpace,
      );
      mesh.setColorAt(i, color);
    }

    mesh.count = batch.count;
    mesh.visible = batch.count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [batch]);

  if (batch.count === 0) return null;
  return (
    // Module-cached ProcThreeTree geometry & materials are shared across batches,
    // so `dispose={null}` keeps R3F unmount from destroying live sibling buffers.
    <instancedMesh
      name={`world3d:bushes:${batch.spec.species}:${part}${batch.castShadow ? ':shadow' : ''}`}
      ref={ref}
      args={[geometry, material, batch.count]}
      dispose={null}
      // Foliage leaf cards stay out of the directional shadow map to avoid
      // alpha-tested shadow overhead; woody shrub stems retain close shadows.
      castShadow={batch.castShadow && part === 'wood'}
      receiveShadow
    />
  );
};

// ============================================================================
// SCENE-ROOT COMPONENT
// ============================================================================

export const VegetationBushField: React.FC<{ inputs: readonly BushChunkInput[] }> = React.memo(({ inputs }) => {
  const signature = inputs
    .map((i) => `${i.scatter.cacheKey}@${i.offset.join(',')}${i.castShadow ? '+s' : ''}`)
    .join('|');

  const batches = useMemo(
    () => buildBushBatches(inputs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );

  // Publish dev telemetry so captures and perf audits can inspect active shrub species.
  useEffect(() => {
    (window as unknown as { __wf3dBushes?: unknown }).__wf3dBushes = {
      source: 'proc',
      batches: batches.map((b) => ({
        species: b.spec.species,
        count: b.count,
        castShadow: b.castShadow,
        tris: getProcBushAsset(b.spec).triangles,
      })),
    };
  }, [batches]);

  return (
    <>
      {batches.map((b) => {
        const asset = getProcBushAsset(b.spec);
        const mats = getProcAssetMaterials(asset);
        const baseKey = `${b.spec.species}|${b.castShadow ? 'near' : 'far'}|${b.count}`;
        return (
          <React.Fragment key={baseKey}>
            {asset.wood && mats.wood && (
              <BushPartMesh
                batch={b}
                geometry={asset.wood}
                material={mats.wood}
                part="wood"
              />
            )}
            {asset.foliage && mats.foliage && (
              <BushPartMesh
                batch={b}
                geometry={asset.foliage}
                material={mats.foliage}
                part="foliage"
              />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
});

export default VegetationBushField;
