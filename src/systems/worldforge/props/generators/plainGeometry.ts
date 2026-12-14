/**
 * @file plainGeometry.ts — three.js-free geometry primitives and math.
 *
 * WHY THIS EXISTS
 * The prop generators and tree generator built THREE.BufferGeometry objects
 * directly. Because town-generation code that runs in the always-loaded
 * bundle imports those generators, three.js (558 KB gzip) was preloaded on
 * first page load even though the menu never renders 3D. These plain-data
 * equivalents (positions/indices arrays + the same transforms) let the
 * generators stay three-free; only the lazy renderer wraps plain geometry
 * back into THREE.BufferGeometry (see components/World3D/plainGeometryAdapter).
 *
 * COMPATIBILITY CONTRACT
 * Primitive vertex layouts and transform conventions intentionally mirror
 * three.js (Box/Cylinder/Sphere/Icosahedron generation, Euler 'XYZ' order,
 * Quaternion multiply/premultiply, Matrix4 compose/column-major layout,
 * sRGB→linear vertex colors), so plain output renders identically to the
 * three.js-built geometry it replaces. plainGeometry.test.ts verifies the
 * layouts/normals/colors against three.js itself.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
/** Column-major 4x4, same layout as THREE.Matrix4.elements. */
export type Mat4 = number[];

export interface IndexedGeometry {
  positions: number[];
  /** Per-vertex normals (three.js layouts), same length as positions. */
  normals: number[];
  indices: number[];
}

export interface PlainGeometry {
  positions: number[];
  normals: number[];
  colors?: number[];
}

// ── color ────────────────────────────────────────────────────────────────────

/** three.js Color.set('#rrggbb') with color management: sRGB → linear-srgb. */
export function hexToLinearRgb(hex: string): Vec3 {
  let r: number, g: number, b: number;
  const m = /^#([0-9a-f]{6})$/i.exec(hex) ?? /^#([0-9a-f]{3})$/i.exec(hex);
  if (m && m[1].length === 6) {
    r = parseInt(m[1].slice(0, 2), 16) / 255;
    g = parseInt(m[1].slice(2, 4), 16) / 255;
    b = parseInt(m[1].slice(4, 6), 16) / 255;
  } else if (m) {
    r = parseInt(m[1][0] + m[1][0], 16) / 255;
    g = parseInt(m[1][1] + m[1][1], 16) / 255;
    b = parseInt(m[1][2] + m[1][2], 16) / 255;
  } else {
    throw new Error(`Unsupported color: ${hex}`);
  }
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [lin(r), lin(g), lin(b)];
}

// ── primitives (indexed, three.js-compatible layouts) ───────────────────────

export function boxGeometry(w: number, h: number, d: number): IndexedGeometry {
  const x = w / 2, y = h / 2, z = d / 2;
  // 24 corner vertices, outward CCW winding per face (three BoxGeometry order).
  const defs: { verts: Vec3[]; normal: Vec3 }[] = [
    // +x
    { verts: [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]], normal: [1, 0, 0] },
    // -x
    { verts: [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]], normal: [-1, 0, 0] },
    // +y
    { verts: [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]], normal: [0, 1, 0] },
    // -y
    { verts: [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]], normal: [0, -1, 0] },
    // +z
    { verts: [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]], normal: [0, 0, 1] },
    // -z
    { verts: [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]], normal: [0, 0, -1] },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  defs.forEach(({ verts, normal }) => {
    verts.forEach((v) => {
      positions.push(v[0], v[1], v[2]);
      normals.push(normal[0], normal[1], normal[2]);
    });
  });
  for (let f = 0; f < 6; f++) {
    const a = f * 4;
    indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }
  return { positions, normals, indices };
}

export function cylinderGeometry(
  radiusTop: number, radiusBottom: number, height: number,
  radialSegments: number, heightSegments = 1, openEnded = false,
): IndexedGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const slope = (radiusBottom - radiusTop) / height;
  // Torso (three.js CylinderGeometry.generateTorso layout).
  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const y = -v * height + height / 2;
    const radius = v * (radiusBottom - radiusTop) + radiusTop;
    for (let ix = 0; ix <= radialSegments; ix++) {
      const theta = (ix / radialSegments) * Math.PI * 2;
      positions.push(radius * Math.sin(theta), y, radius * Math.cos(theta));
      const nl = Math.hypot(Math.sin(theta), slope, Math.cos(theta)) || 1;
      normals.push(Math.sin(theta) / nl, slope / nl, Math.cos(theta) / nl);
    }
  }
  for (let iy = 0; iy < heightSegments; iy++) {
    for (let ix = 0; ix < radialSegments; ix++) {
      const a = ix + (radialSegments + 1) * iy;
      const b = a + radialSegments + 1;
      const c = b + 1;
      const d = a + 1;
      // three.js skips the degenerate triangle at a zero-radius ring
      // (cone apex / inverted-cone base), keeping the other one.
      if (radiusTop > 0 || iy !== 0) indices.push(a, b, d);
      if (radiusBottom > 0 || iy !== heightSegments - 1) indices.push(b, c, d);
    }
  }
  // three.js emits a cap only when its own radius is nonzero.
  if (!openEnded) {
    const addCap = (top: boolean) => {
      const radius = top ? radiusTop : radiusBottom;
      const y = top ? height / 2 : -height / 2;
      const ny = top ? 1 : -1;
      const center = positions.length / 3;
      positions.push(0, y, 0);
      normals.push(0, ny, 0);
      const start = positions.length / 3;
      for (let ix = 0; ix <= radialSegments; ix++) {
        const theta = (ix / radialSegments) * Math.PI * 2;
        positions.push(radius * Math.sin(theta), y, radius * Math.cos(theta));
        normals.push(0, ny, 0);
      }
      for (let ix = 0; ix < radialSegments; ix++) {
        const a = start + ix;
        const b = start + ix + 1;
        if (top) indices.push(center, a, b);
        else indices.push(center, b, a);
      }
    };
    if (radiusTop > 0) addCap(true);
    if (radiusBottom > 0) addCap(false);
  }
  return { positions, normals, indices };
}

export function coneGeometry(radius: number, height: number, radialSegments: number, heightSegments = 1, openEnded = false): IndexedGeometry {
  return cylinderGeometry(0, radius, height, radialSegments, heightSegments, openEnded);
}

export function sphereGeometry(radius: number, widthSegments: number, heightSegments: number): IndexedGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= heightSegments; iy++) {
    const theta = (iy / heightSegments) * Math.PI;
    for (let ix = 0; ix <= widthSegments; ix++) {
      const phi = (ix / widthSegments) * Math.PI * 2;
      const x = -radius * Math.cos(phi) * Math.sin(theta);
      const y = radius * Math.cos(theta);
      const z = radius * Math.sin(phi) * Math.sin(theta);
      positions.push(x, y, z);
      normals.push(x / radius, y / radius, z / radius);
    }
  }
  for (let iy = 0; iy < heightSegments; iy++) {
    for (let ix = 0; ix < widthSegments; ix++) {
      const a = ix + (widthSegments + 1) * iy;
      const b = a + widthSegments + 1;
      const c = b + 1;
      const d = a + 1;
      // three.js skips the degenerate pole triangles.
      if (iy !== 0) indices.push(a, b, d);
      if (iy !== heightSegments - 1) indices.push(b, c, d);
    }
  }
  return { positions, normals, indices };
}

const ICOSA_VERTICES: Vec3[] = ((): Vec3[] => {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3[] = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  return raw.map(([x, y, z]) => {
    const len = Math.hypot(x, y, z);
    return [x / len, y / len, z / len];
  });
})();

const ICOSA_FACES: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

/** Icosahedron matching three.js PolyhedronGeometry positions (detail = subdivisions). */
export function icosahedronGeometry(radius: number, detail: number): IndexedGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const vertexMap = new Map<string, number>();
  const vertexIndex = (p: Vec3): number => {
    const key = `${p[0].toFixed(7)},${p[1].toFixed(7)},${p[2].toFixed(7)}`;
    const hit = vertexMap.get(key);
    if (hit !== undefined) return hit;
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    normals.push(p[0] / radius, p[1] / radius, p[2] / radius);
    vertexMap.set(key, idx);
    return idx;
  };
  const project = (p: Vec3): Vec3 => {
    const len = Math.hypot(p[0], p[1], p[2]) || 1;
    return [(p[0] / len) * radius, (p[1] / len) * radius, (p[2] / len) * radius];
  };
  // three.js PolyhedronGeometry: each face subdivided into a barycentric
  // grid with (detail + 1) segments per edge, every vertex projected to radius.
  const n = detail + 1;
  for (const [ia, ib, ic] of ICOSA_FACES) {
    const A = ICOSA_VERTICES[ia], B = ICOSA_VERTICES[ib], C = ICOSA_VERTICES[ic];
    const grid: number[][] = [];
    for (let i = 0; i <= n; i++) {
      grid.push([]);
      for (let j = 0; j <= n - i; j++) {
        const u = i / n, v = j / n;
        const p = project([
          A[0] + (B[0] - A[0]) * u + (C[0] - A[0]) * v,
          A[1] + (B[1] - A[1]) * u + (C[1] - A[1]) * v,
          A[2] + (B[2] - A[2]) * u + (C[2] - A[2]) * v,
        ]);
        grid[i].push(vertexIndex(p));
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        indices.push(grid[i][j], grid[i + 1][j], grid[i][j + 1]);
        if (j < n - i - 1) indices.push(grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]);
      }
    }
  }
  return { positions, normals, indices };
}

/** Expand indexed geometry to a non-indexed triangle soup. */
export function expandIndexed(geom: IndexedGeometry): { positions: number[] } {
  const positions: number[] = [];
  if (geom.indices.length) {
    for (const i of geom.indices) positions.push(geom.positions[i * 3], geom.positions[i * 3 + 1], geom.positions[i * 3 + 2]);
  } else {
    positions.push(...geom.positions);
  }
  return { positions };
}

/** Flat normals for a non-indexed triangle soup (three computeVertexNormals equivalent). */
export function computeFlatNormals(positions: number[]): number[] {
  const normals = new Array<number>(positions.length).fill(0);
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2];
    const bx = positions[i + 3] - ax, by = positions[i + 4] - ay, bz = positions[i + 5] - az;
    const cx = positions[i + 6] - ax, cy = positions[i + 7] - ay, cz = positions[i + 8] - az;
    let nx = by * cz - bz * cy;
    let ny = bz * cx - bx * cz;
    let nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) { nx /= len; ny /= len; nz /= len; } else { nx = 0; ny = 0; nz = 0; }
    for (let k = 0; k < 3; k++) { normals[i + k * 3] = nx; normals[i + k * 3 + 1] = ny; normals[i + k * 3 + 2] = nz; }
  }
  return normals;
}

// ── transforms (three.js conventions) ────────────────────────────────────────

/** Column-major rotation matrix for Euler order 'XYZ' (three makeRotationFromEuler). */
export function rotationMatrixXYZ(x: number, y: number, z: number): Mat4 {
  const c1 = Math.cos(x), c2 = Math.cos(y), c3 = Math.cos(z);
  const s1 = Math.sin(x), s2 = Math.sin(y), s3 = Math.sin(z);
  return [
    c2 * c3, c1 * s3 + c3 * s1 * s2, s1 * s3 - c1 * c3 * s2, 0,
    -c2 * s3, c1 * c3 - s1 * s2 * s3, s1 * c3 + c1 * s2 * s3, 0,
    s2, -c2 * s1, c1 * c2, 0,
    0, 0, 0, 1,
  ];
}

/** three.js Quaternion.setFromEuler with order 'XYZ'. */
export function quaternionFromEulerXYZ(x: number, y: number, z: number): Quat {
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

export function quaternionAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** three.js a.multiply(b): the Hamilton product a⊗b (b applied first). */
export function quaternionMultiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quaternionInvert(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function applyQuaternionToPoint(q: Quat, p: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const ix = qw * p[0] + qy * p[2] - qz * p[1];
  const iy = qw * p[1] + qz * p[0] - qx * p[2];
  const iz = qw * p[2] + qx * p[1] - qy * p[0];
  const iw = -qx * p[0] - qy * p[1] - qz * p[2];
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/** three.js Matrix4.compose(position, quaternion, scale), column-major elements. */
export function composeMatrix(position: Vec3, quat: Quat, scale: Vec3): Mat4 {
  const [x, y, z, w] = quat;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = scale;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    position[0], position[1], position[2], 1,
  ];
}

export function translationMatrix(position: Vec3): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, position[0], position[1], position[2], 1];
}

/** Column-major product a*b (b applied first), matching THREE.Matrix4.multiplyMatrices. */
export function multiplyMatrices(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function applyMatrixToPoint(m: Mat4, p: Vec3): Vec3 {
  const x = p[0], y = p[1], z = p[2];
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  const invW = w !== 0 && w !== 1 ? 1 / w : 1;
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) * invW,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) * invW,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) * invW,
  ];
}

/** Inverse-transpose 3x3 of the upper-left of m, as 9 column-major values (three Matrix3.getNormalMatrix). */
export function normalMatrix3(m: Mat4): number[] {
  const a = m[0], b = m[4], c = m[8];
  const d = m[1], e = m[5], f = m[9];
  const g = m[2], h = m[6], i = m[10];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (det === 0) return [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const invDet = 1 / det;
  // Column-major elements of the inverse-transpose (rows of the inverse,
  // transposed): [X00, X10, X20, X01, X11, X21, X02, X12, X22] * invDet.
  return [
    (e * i - f * h) * invDet, (c * h - b * i) * invDet, (b * f - c * e) * invDet,
    (f * g - d * i) * invDet, (a * i - c * g) * invDet, (c * d - a * f) * invDet,
    (d * h - e * g) * invDet, (b * g - a * h) * invDet, (a * e - b * d) * invDet,
  ];
}

export function applyMatrix3ToDirection(m3: number[], v: Vec3): Vec3 {
  return [
    m3[0] * v[0] + m3[3] * v[1] + m3[6] * v[2],
    m3[1] * v[0] + m3[4] * v[1] + m3[7] * v[2],
    m3[2] * v[0] + m3[5] * v[1] + m3[8] * v[2],
  ];
}

/** Transform an indexed geometry's positions by a matrix (returns new positions array). */
export function transformPositions(positions: number[], m: Mat4): number[] {
  const out = new Array<number>(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const p = applyMatrixToPoint(m, [positions[i], positions[i + 1], positions[i + 2]]);
    out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2];
  }
  return out;
}
