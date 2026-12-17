import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bushChunkGeometry } from '../vegetation/bushChunkGeometry';
import { syncVegetationInstanceMatrices } from '../vegetationInstanceMatrices';

describe('WebGPU bush chunk geometry', () => {
  it('matches each original transformed sphere, triangle and linear tint', () => {
    const scatter = {
      cacheKey: 'sloped-patch',
      positions: new Float32Array([14, 2, -10, -5, 6, 12]),
      scales: new Float32Array([0.75, 1.4]),
      rotations: new Float32Array([0.6, 2]),
      tilts: new Float32Array([0.35, 0]),
      tiltAxes: new Float32Array([1, 1, 0, 0]),
      colors: new Float32Array([0.7, 0.3, 0.2, 0.25, 0.5, 0.25]),
    };
    const sphere = new THREE.SphereGeometry(1, 6, 4);
    const original = new THREE.InstancedMesh(sphere, new THREE.MeshStandardMaterial(), 2);
    syncVegetationInstanceMatrices(original, scatter, { current: null }, 'bush');
    const baked = bushChunkGeometry(scatter)!;
    expect(baked.index!.count).toBe(2 * sphere.index!.count);
    expect(baked.boundingSphere).toBeTruthy();
    for (let i = 0; i < original.count; i++) {
      const matrix = new THREE.Matrix4();
      original.getMatrixAt(i, matrix);
      const color = new THREE.Color();
      original.getColorAt(i, color);
      const expected = sphere.clone().applyMatrix4(matrix);
      const verts = expected.attributes.position.count;
      for (let j = 0; j < verts; j++) {
        const slot = i * verts + j;
        for (const attr of ['position', 'normal']) {
          const actual = new THREE.Vector3().fromBufferAttribute(baked.attributes[attr], slot);
          const target = new THREE.Vector3().fromBufferAttribute(expected.attributes[attr], j);
          expect(actual.distanceTo(target)).toBeLessThan(0.00001);
        }
        expect(new THREE.Color().fromBufferAttribute(baked.attributes.color as THREE.BufferAttribute, slot)).toEqual(color);
      }
      for (let j = 0; j < sphere.index!.count; j++) {
        expect(baked.index!.getX(i * sphere.index!.count + j)).toBe(i * verts + sphere.index!.getX(j));
      }
    }
  });

  it('skips empty chunks and leaves dense scatters on the instanced path', () => {
    for (const n of [0, 129]) {
      expect(bushChunkGeometry({
        cacheKey: 'other', positions: new Float32Array(n * 3),
        rotations: new Float32Array(n), scales: new Float32Array(n),
      })).toBeNull();
    }
  });
});
