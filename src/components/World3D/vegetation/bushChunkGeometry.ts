// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 13:29:45
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import * as THREE from 'three';
import type { VegetationScatter } from '@/systems/world3d/types';
import { syncVegetationInstanceMatrices } from '../vegetationInstanceMatrices';

// Three r172 includes each InstancedMesh UUID in the WebGPU program key.
// The small, static bush spheres can share a program by baking their transforms
// into a chunk mesh instead. Keep dense scatters instanced to bound memory.
const MAX_BAKED_BUSHES = 128;
const sphere = new THREE.SphereGeometry(1, 6, 4);

/** Retain chunk-local positions, original triangle order, palette and tilt. */
export function bushChunkGeometry(scatter: VegetationScatter): THREE.BufferGeometry | null {
  const count = scatter.positions.length / 3;
  if (!count || count > MAX_BAKED_BUSHES) return null;
  const source = sphere.getAttribute('position');
  const normal = sphere.getAttribute('normal');
  const indices = sphere.index!;
  const positions = new THREE.BufferAttribute(new Float32Array(count * source.count * 3), 3);
  const colors = new THREE.BufferAttribute(new Float32Array(positions.array.length), 3);
  const normals = new THREE.BufferAttribute(new Float32Array(positions.array.length), 3);
  const triangles = new Uint16Array(count * indices.count);
  const vertex = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();

  // Reuse the instance writer so the renderer paths agree on grounding,
  // slope lean, rotation, scale and the sRGB-to-linear conversion.
  syncVegetationInstanceMatrices({
    instanceMatrix: { needsUpdate: false },
    setMatrixAt(i, matrix) {
      const base = i * source.count;
      normalMatrix.getNormalMatrix(matrix);
      for (let j = 0; j < source.count; j++) {
        vertex.fromBufferAttribute(source, j).applyMatrix4(matrix);
        positions.setXYZ(base + j, vertex.x, vertex.y, vertex.z);
        vertex.fromBufferAttribute(normal, j).applyNormalMatrix(normalMatrix);
        normals.setXYZ(base + j, vertex.x, vertex.y, vertex.z);
      }
      for (let j = 0; j < indices.count; j++) {
        triangles[i * indices.count + j] = base + indices.getX(j);
      }
    },
    setColorAt(i, color) {
      for (let j = 0; j < source.count; j++) {
        colors.setXYZ(i * source.count + j, color.r, color.g, color.b);
      }
    },
  }, scatter, { current: null }, 'bush');

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colors);
  geometry.setAttribute('normal', normals);
  geometry.setIndex(new THREE.BufferAttribute(triangles, 1));
  geometry.computeBoundingSphere();
  return geometry;
}
