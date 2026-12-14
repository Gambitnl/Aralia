import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  boxGeometry, computeFlatNormals, composeMatrix, coneGeometry, cylinderGeometry,
  expandIndexed, hexToLinearRgb, icosahedronGeometry, multiplyMatrices,
  normalMatrix3, quaternionAxisAngle, quaternionFromEulerXYZ, quaternionMultiply,
  rotationMatrixXYZ, sphereGeometry,
} from '../plainGeometry';

function sortedRounded(values: number[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < values.length; i += 3) {
    out.push([values[i], values[i + 1], values[i + 2]]
      .map((v) => (v.toFixed(5) === '-0.00000' ? '0.00000' : v.toFixed(5))).join(','));
  }
  return out.sort();
}

function threeSoupPositions(geo: THREE.BufferGeometry): number[] {
  const flat = geo.index ? geo.toNonIndexed() : geo;
  return Array.from(flat.getAttribute('position').array as ArrayLike<number>);
}

function expectSameNormals(plainNormals: number[], threeGeo: THREE.BufferGeometry) {
  const flat = threeGeo.index ? threeGeo.toNonIndexed() : threeGeo;
  const threeNormals = Array.from(flat.getAttribute('normal').array as ArrayLike<number>);
  expect([...new Set(sortedRounded(plainNormals))]).toEqual([...new Set(sortedRounded(threeNormals))]);
}

function expectSamePositions(plain: { positions: number[] }, threeGeo: THREE.BufferGeometry) {
  const plainSoup = threeSoupPositions(threeGeo);
  // Same tessellation size, and the same set of surface points. Multiplicity
  // at degenerate points (cone apex, sphere poles/seam) may differ from
  // three.js's index patterns without any visual difference — those
  // triangles are zero-area — so compare unique sets plus total counts.
  expect(plain.positions.length).toEqual(plainSoup.length);
  expect([...new Set(sortedRounded(plain.positions))]).toEqual([...new Set(sortedRounded(plainSoup))]);
}

describe('plainGeometry primitives match three.js', () => {
  it('box positions and flat normals', () => {
    const plain = expandIndexed(boxGeometry(2, 3, 4));
    const three = new THREE.BoxGeometry(2, 3, 4).toNonIndexed();
    three.computeVertexNormals();
    expectSamePositions(plain, three);
    const plainNormals = computeFlatNormals(plain.positions);
    const threeNormals = Array.from(three.getAttribute('normal').array as ArrayLike<number>);
    expect(sortedRounded(plainNormals)).toEqual(sortedRounded(threeNormals));
  });

  it('cylinder (closed and open) positions and normals', () => {
    const closed = cylinderGeometry(0.3, 0.5, 1.2, 9, 4);
    expectSamePositions(expandIndexed(closed), new THREE.CylinderGeometry(0.3, 0.5, 1.2, 9, 4));
    const expandedNormals: number[] = [];
    for (const i of closed.indices) expandedNormals.push(closed.normals[i * 3], closed.normals[i * 3 + 1], closed.normals[i * 3 + 2]);
    expectSameNormals(expandedNormals, new THREE.CylinderGeometry(0.3, 0.5, 1.2, 9, 4));
    expectSamePositions(expandIndexed(cylinderGeometry(0.1, 0.4, 2, 7, 3, true)), new THREE.CylinderGeometry(0.1, 0.4, 2, 7, 3, true));
  });

  it('cone positions', () => {
    expectSamePositions(expandIndexed(coneGeometry(0.6, 1.1, 7)), new THREE.ConeGeometry(0.6, 1.1, 7));
  });

  it('sphere positions and normals', () => {
    const sph = sphereGeometry(0.5, 8, 6);
    expectSamePositions(expandIndexed(sph), new THREE.SphereGeometry(0.5, 8, 6));
    const expandedNormals: number[] = [];
    for (const i of sph.indices) expandedNormals.push(sph.normals[i * 3], sph.normals[i * 3 + 1], sph.normals[i * 3 + 2]);
    expectSameNormals(expandedNormals, new THREE.SphereGeometry(0.5, 8, 6));
  });

  it('icosahedron positions at details 0-2', () => {
    for (const detail of [0, 1, 2]) {
      expectSamePositions(expandIndexed(icosahedronGeometry(0.7, detail)), new THREE.IcosahedronGeometry(0.7, detail));
    }
  });

  it('icosahedron flat normals point outward', () => {
    const soup = expandIndexed(icosahedronGeometry(1, 1)).positions;
    const normals = computeFlatNormals(soup);
    for (let i = 0; i < soup.length; i += 9) {
      const cx = (soup[i] + soup[i + 3] + soup[i + 6]) / 3;
      const cy = (soup[i + 1] + soup[i + 4] + soup[i + 7]) / 3;
      const cz = (soup[i + 2] + soup[i + 5] + soup[i + 8]) / 3;
      const dot = cx * normals[i] + cy * normals[i + 1] + cz * normals[i + 2];
      expect(dot).toBeGreaterThan(0);
    }
  });
});

describe('plainGeometry math matches three.js', () => {
  it('hex colors convert to linear like THREE.Color', () => {
    for (const hex of ['#8a6a48', '#3d3f42', '#2b2b2b', '#a58a63']) {
      const c = new THREE.Color(hex);
      const plain = hexToLinearRgb(hex);
      expect(plain[0]).toBeCloseTo(c.r, 6);
      expect(plain[1]).toBeCloseTo(c.g, 6);
      expect(plain[2]).toBeCloseTo(c.b, 6);
    }
  });

  it('rotationMatrixXYZ matches makeRotationFromEuler', () => {
    const three = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.3, -0.7, 1.1));
    const plain = rotationMatrixXYZ(0.3, -0.7, 1.1);
    plain.forEach((v, i) => expect(v).toBeCloseTo(three.elements[i], 12));
  });

  it('quaternionFromEulerXYZ matches Quaternion.setFromEuler', () => {
    const three = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.7, 1.1));
    const plain = quaternionFromEulerXYZ(0.3, -0.7, 1.1);
    expect(plain[0]).toBeCloseTo(three.x, 12);
    expect(plain[1]).toBeCloseTo(three.y, 12);
    expect(plain[2]).toBeCloseTo(three.z, 12);
    expect(plain[3]).toBeCloseTo(three.w, 12);
  });

  it('quaternion axis-angle and multiply match three', () => {
    const a3 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 2, 3).normalize(), 0.7);
    const a = quaternionAxisAngle([1 / Math.sqrt(14), 2 / Math.sqrt(14), 3 / Math.sqrt(14)], 0.7);
    expect(a[0]).toBeCloseTo(a3.x, 12);
    expect(a[3]).toBeCloseTo(a3.w, 12);
    const b3 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.9, -0.4));
    const b = quaternionFromEulerXYZ(0.2, 0.9, -0.4);
    const prod3 = a3.clone().multiply(b3);
    const prod = quaternionMultiply(a, b);
    expect(prod[0]).toBeCloseTo(prod3.x, 12);
    expect(prod[1]).toBeCloseTo(prod3.y, 12);
    expect(prod[2]).toBeCloseTo(prod3.z, 12);
    expect(prod[3]).toBeCloseTo(prod3.w, 12);
  });

  it('composeMatrix matches Matrix4.compose', () => {
    const q3 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -1.2, 0.9));
    const m3 = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), q3, new THREE.Vector3(2, 0.5, 1.5));
    const plain = composeMatrix([1, 2, 3], [q3.x, q3.y, q3.z, q3.w], [2, 0.5, 1.5]);
    plain.forEach((v, i) => expect(v).toBeCloseTo(m3.elements[i], 12));
  });

  it('multiplyMatrices matches Matrix4.multiplyMatrices', () => {
    const a3 = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.1, 0.2, 0.3)).setPosition(1, 2, 3);
    const b3 = new THREE.Matrix4().compose(new THREE.Vector3(-1, 0.5, 2), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.6, 0.4, 0.8)), new THREE.Vector3(1, 2, 1));
    const expected = new THREE.Matrix4().multiplyMatrices(a3, b3);
    const plain = multiplyMatrices(Array.from(a3.elements), Array.from(b3.elements));
    plain.forEach((v, i) => expect(v).toBeCloseTo(expected.elements[i], 12));
  });

  it('normalMatrix3 matches Matrix3.getNormalMatrix', () => {
    const m3 = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, -0.3, 1.2)), new THREE.Vector3(2, 0.5, 1.5));
    const expected = new THREE.Matrix3().getNormalMatrix(m3);
    const plain = normalMatrix3(Array.from(m3.elements));
    plain.forEach((v, i) => expect(v).toBeCloseTo(expected.elements[i], 12));
  });
});
