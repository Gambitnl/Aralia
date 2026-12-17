// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 13:12:34
 * Dependents: components/World3D/vegetation/VegetationTreeField.tsx
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import * as THREE from 'three';
import type { TreeBatch } from '@/systems/worldforge/vegetation/treeBatching';

// Bound the extra submissions even when streaming an entire forest. Keep the
// existing single mesh for small batches and for the near shadow casters.
const MIN_TREES_PER_DRAW = 48;
const MAX_GROUPS = 16;

/**
 * Split only the draw order. Positions, tints and source references still
 * share their original index. A null index list means draw in source order.
 * Each resulting InstancedMesh has its own bounds, so Three can reject it
 * independently for the player and the river mirror without per-frame uploads.
 */
export function treeDrawGroups(
  { count, castShadow, position }: Pick<TreeBatch, 'count' | 'castShadow' | 'position'>,
  visible?: Uint8Array | null,
): (number[] | null)[] {
  /*
   * `visible` is the per-tree screen-height LOD mask (treeScreenLod.ts): 1 keeps
   * a tree, 0 cuts it. A mask turns the group into explicit index lists even
   * where the old path returned null, because "draw in source order" cannot
   * express a hole. Without a mask every behaviour below is unchanged.
   */
  if (!visible && (castShadow || count < 2 * MIN_TREES_PER_DRAW)) return [null];

  const keep = (i: number): boolean => !visible || visible[i] === 1;
  const seeds: number[] = [];
  for (let i = 0; i < count; i++) if (keep(i)) seeds.push(i);

  // Every tree in this batch is cut. No mesh at all is the honest answer.
  if (seeds.length === 0) return [];

  if (castShadow || count < 2 * MIN_TREES_PER_DRAW) return [seeds];

  const groups: number[][] = [];
  function partition(indices: number[], budget: number): void {
    if (budget === 1 || indices.length < 2 * MIN_TREES_PER_DRAW) {
      groups.push(indices);
      return;
    }
    // A median along the wider horizontal extent keeps clusters local without
    // creating a draw call for every sparsely populated chunk at the edges.
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const i of indices) {
      const x = position[3 * i], z = position[3 * i + 2];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const axis = maxX - minX >= maxZ - minZ ? 0 : 2;
    indices.sort((a, b) => position[3 * a + axis] - position[3 * b + axis]);
    const mid = Math.floor(indices.length / 2);
    partition(indices.slice(0, mid), budget / 2);
    partition(indices.slice(mid), budget / 2);
  }
  partition(seeds, MAX_GROUPS);
  return groups;
}

type TreeDrawData = Pick<TreeBatch, 'count' | 'position' | 'rotation' | 'scale' | 'color'>;

/**
 * Three r172 keys InstancedMesh programs by mesh UUID. Use named geometry
 * attributes for non-shadow WebGPU groves so a newly visible group can
 * reuse the first group's shader. Keep the same matrix writer, sphere and
 * raycasts as the regular InstancedMesh path.
 */
export function createTreeGrove(base: THREE.BufferGeometry, material: THREE.Material, capacity: number) {
  const instances = new THREE.InstancedMesh(base, material, capacity);
  const geometry = new THREE.InstancedBufferGeometry();
  // Each geometry owns its GPU buffers. Reuse the CPU arrays, but give
  // Three separate handles so disposal cannot delete a sibling's buffers.
  if (base.index) geometry.setIndex(new THREE.BufferAttribute(base.index.array, 1));
  for (const [name, attr] of Object.entries(base.attributes)) {
    geometry.setAttribute(name, new THREE.BufferAttribute(attr.array, attr.itemSize, attr.normalized));
  }
  const matrices = new THREE.InstancedInterleavedBuffer(instances.instanceMatrix.array as Float32Array, 16);
  for (let i = 0; i < 4; i++) {
    geometry.setAttribute(`treeMatrix${i}`, new THREE.InterleavedBufferAttribute(matrices, 4, i * 4));
  }
  const mesh = new THREE.Mesh(geometry, material);
  mesh.raycast = (raycaster, hits) => {
    instances.matrixWorld.copy(mesh.matrixWorld);
    const start = hits.length;
    instances.raycast(raycaster, hits);
    for (let i = start; i < hits.length; i++) hits[i].object = mesh;
  };
  return {
    mesh,
    update(batch: TreeDrawData, indices: readonly number[] | null, mask?: Uint8Array | null) {
      updateTreeDrawMesh(instances, batch, indices, mask);
      matrices.needsUpdate = true;
      if (instances.instanceColor && !geometry.hasAttribute('treeTint')) {
        geometry.setAttribute('treeTint', instances.instanceColor);
      }
      geometry.instanceCount = instances.count;
      geometry.boundingSphere = instances.boundingSphere;
      mesh.visible = instances.visible;
    },
    dispose() {
      geometry.dispose();
      instances.dispose();
    },
  };
}

/**
 * Compact visible trees into the front of a fixed-capacity grove. The draw
 * count and bounds follow the LOD mask, but its WebGPU program and buffers
 * survive camera motion. Keep the transform and tint on the same source index.
 */
export function updateTreeDrawMesh(
  mesh: THREE.InstancedMesh,
  batch: TreeDrawData,
  indices: readonly number[] | null,
  mask?: Uint8Array | null,
): void {
  const matrix = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const axis = new THREE.Vector3(0, 1, 0);
  const position = new THREE.Vector3();
  const scaleV = new THREE.Vector3();
  const color = new THREE.Color();
  // Keep the transform and foliage tint tied to the same original tree.
  let slot = 0;
  const capacity = indices?.length ?? batch.count;
  for (let i = 0; i < capacity; i++) {
    const n = indices ? indices[i] : i;
    if (mask && !mask[n]) continue;
    position.set(batch.position[n * 3], batch.position[n * 3 + 1], batch.position[n * 3 + 2]);
    rotation.setFromAxisAngle(axis, batch.rotation[n]);
    const s = batch.scale[n];
    scaleV.set(s, s, s);
    matrix.compose(position, rotation, scaleV);
    mesh.setMatrixAt(slot, matrix);
    if (batch.color) {
      // Palette floats are authored sRGB (see vegetationInstanceMatrices).
      color.setRGB(
        batch.color[n * 3],
        batch.color[n * 3 + 1],
        batch.color[n * 3 + 2],
        THREE.SRGBColorSpace,
      );
      mesh.setColorAt(slot, color);
    }
    slot++;
  }
  // Three r172 treats count zero as one in the WebGPU draw path. Hide
  // empty groups explicitly, while retaining their allocated storage.
  mesh.count = slot;
  mesh.visible = slot > 0;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}
