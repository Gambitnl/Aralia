import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createTreeGrove, treeDrawGroups, updateTreeDrawMesh } from '../vegetation/treeDrawGroups';
import { mirrorCameraInPlane } from '../water/riverMirrorCamera';

function forest(count: number, castShadow = false) {
  const position = new Float32Array(count * 3);
  // Interleave four groves in source order, including trees behind the viewer.
  for (let i = 0; i < count; i++) {
    position.set([(i % 2 ? 18 : -18) + i % 9, i % 7, (i % 4 < 2 ? 80 : -80) + i % 11], 3 * i);
  }
  return { position, count, castShadow };
}

describe('tree draw groups', () => {
  it('changes visible members without rebuilding programs or losing tints and bounds', () => {
    const batch = {
      count: 3, rotation: new Float32Array(3), scale: new Float32Array([1, 1, 1]),
      position: new Float32Array([0, 0, 0, 20, 0, 0, 40, 0, 0]),
      color: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    };
    const material = new THREE.MeshStandardMaterial();
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, batch.count);
    const version = material.version;
    const update = (...mask: number[]) => updateTreeDrawMesh(mesh, batch, [2, 0, 1], new Uint8Array(mask));
    update(0, 1, 0);
    const matrices = mesh.instanceMatrix, colors = mesh.instanceColor;
    expect(mesh.count).toBe(1);
    expect(mesh.boundingSphere?.center.x).toBe(20);
    update(0, 0, 0);
    expect(mesh.visible).toBe(false);
    expect(mesh.count).toBe(0);
    update(1, 1, 1);
    expect(mesh.visible).toBe(true);
    expect(mesh.count).toBe(3);
    expect(mesh.instanceMatrix).toBe(matrices);
    expect(mesh.instanceColor).toBe(colors);
    expect(material.version).toBe(version);
    expect(mesh.boundingSphere!.containsPoint(new THREE.Vector3(40, 0, 0))).toBe(true);
    const matrix = new THREE.Matrix4(), color = new THREE.Color();
    mesh.getMatrixAt(0, matrix);
    mesh.getColorAt(0, color);
    expect(matrix.elements[12]).toBe(40);
    expect(color.getHex()).toBe(0x0000ff);
    update(1, 0, 0);
    expect(mesh.boundingSphere!.radius).toBeLessThan(1);
    expect(mesh.boundingSphere?.center.x).toBe(0);
    mesh.geometry.dispose();
    mesh.dispose();
    material.dispose();
  });

  it('binds distinct transforms and tints to the shared WebGPU layout and tracks visible bounds', () => {
    const base = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const a = createTreeGrove(base, material, 2), b = createTreeGrove(base, material, 2);
    const batch = {
      count: 2, position: new Float32Array([3, 0, 0, 8, 0, 0]),
      rotation: new Float32Array([0, Math.PI / 2]), scale: new Float32Array([1, 2]),
      color: new Float32Array([1, 0, 0, 0, 1, 0]),
    };
    a.update(batch, null, new Uint8Array([0, 0]));
    expect(a.mesh.visible).toBe(false);
    a.update(batch, null, new Uint8Array([1, 0]));
    b.update(batch, [1, 0]);
    const g = a.mesh.geometry, other = b.mesh.geometry;
    expect(g.instanceCount).toBe(1);
    expect(other.instanceCount).toBe(2);
    expect(g.getAttribute('treeMatrix3').getX(0)).toBe(3);
    expect(other.getAttribute('treeMatrix3').getX(0)).toBe(8);
    expect(other.getAttribute('treeMatrix0').getZ(0)).toBeCloseTo(-2);
    expect(g.getAttribute('treeTint').getX(0)).toBe(1);
    expect(other.getAttribute('treeTint').getY(0)).toBe(1);
    expect(g.boundingSphere?.center.x).toBe(3);
    const ray = new THREE.Raycaster(new THREE.Vector3(8, 0, 4), new THREE.Vector3(0, 0, -1));
    expect(ray.intersectObject(a.mesh)).toHaveLength(0);
    a.update(batch, null);
    expect(ray.intersectObject(a.mesh)[0]?.object).toBe(a.mesh);
    expect(ray.intersectObject(a.mesh)[0]?.instanceId).toBe(1);
    a.dispose();
    b.dispose();
    base.dispose();
    material.dispose();
  });

  it('keeps shadow casters and small draws intact', () => {
    expect(treeDrawGroups(forest(1200, true))).toEqual([null]);
    expect(treeDrawGroups(forest(40))).toEqual([null]);
  });

  it('bounds submissions and keeps every source index exactly once', () => {
    const input = forest(3301);
    const before = input.position.slice();
    const groups = treeDrawGroups(input);
    expect(groups.length).toBeLessThanOrEqual(16);
    expect(groups).toEqual(treeDrawGroups(input));
    expect(input.position).toEqual(before);
    expect(groups.flat().sort((a, b) => a! - b!)).toEqual(Array.from({ length: input.count }, (_, i) => i));
  });

  it('drops masked trees and keeps the surviving source indices in order', () => {
    const input = forest(1200, true);
    const visible = new Uint8Array(input.count).fill(1);
    for (let i = 0; i < input.count; i++) if (i % 3 === 0) visible[i] = 0;
    const [group] = treeDrawGroups(input, visible);
    expect(group).not.toBeNull();
    expect(group!.length).toBe(input.count - Math.ceil(input.count / 3));
    for (const i of group!) expect(visible[i]).toBe(1);
    // Source order is preserved, so each transform still pairs with its tint.
    expect([...group!].sort((a, b) => a - b)).toEqual(group);
  });

  it('returns no mesh when the mask cuts every tree', () => {
    const input = forest(200);
    expect(treeDrawGroups(input, new Uint8Array(input.count))).toEqual([]);
  });

  it('still splits a large masked draw under the submission cap', () => {
    const input = forest(3301);
    const visible = new Uint8Array(input.count).fill(1);
    for (let i = 0; i < input.count; i += 2) visible[i] = 0;
    const groups = treeDrawGroups(input, visible);
    expect(groups.length).toBeLessThanOrEqual(16);
    expect(groups.flat().sort((a, b) => a! - b!)).toEqual(
      Array.from({ length: input.count }, (_, i) => i).filter((i) => visible[i] === 1),
    );
  });

  it('leaves the unmasked layout exactly as it was', () => {
    const input = forest(1200);
    expect(treeDrawGroups(input, null)).toEqual(treeDrawGroups(input));
  });

  it('rejects off-camera groves while retaining each visible tree in either camera', () => {
    const input = forest(401);
    const geometry = new THREE.BoxGeometry(4, 18, 4).translate(0, 9, 0);
    geometry.computeBoundingSphere();
    const transforms = Array.from({ length: input.count }, (_, i) =>
      new THREE.Matrix4().makeScale(1 + i % 3, 1 + i % 3, 1 + i % 3)
        .setPosition(new THREE.Vector3().fromArray(input.position, i * 3)));
    const groups = treeDrawGroups(input).map(indices => {
      const mesh = new THREE.InstancedMesh(geometry, undefined, indices!.length);
      indices!.forEach((i, j) => mesh.setMatrixAt(j, transforms[i]));
      mesh.computeBoundingSphere();
      return { mesh, indices: indices! };
    });
    const main = new THREE.PerspectiveCamera(52, 1.5, 0.1, 1000);
    const mirror = main.clone();
    for (const z of [-80, 80]) {
      main.position.set(0, 12, 0);
      main.lookAt(0, 0, z);
      main.updateMatrixWorld();
      mirrorCameraInPlane(main, mirror, new THREE.Matrix4(), 0, false);
      for (const camera of [main, mirror]) {
        const view = new THREE.Frustum().setFromProjectionMatrix(
          new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        );
        const drawn = new Set(groups.filter(g => view.intersectsObject(g.mesh)).flatMap(g => g.indices));
        expect(drawn.size).toBeGreaterThan(0);
        expect(drawn.size).toBeLessThan(input.count * 0.6);
        for (const [i, matrix] of transforms.entries()) {
          if (view.intersectsSphere(geometry.boundingSphere!.clone().applyMatrix4(matrix))) {
            expect(drawn.has(i)).toBe(true);
          }
        }
      }
    }
  });
});
