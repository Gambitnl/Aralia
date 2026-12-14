/**
 * @file partBuilder.ts — shared assembler for owned multi-part prop geometry.
 *
 * The WAVE-1 generators (rock/log/bush) are single-material blobs; the town
 * props (gravestones, lantern posts, statues, anvils…) are COMPOSED shapes
 * with several material tones. Rather than per-part meshes (which would break
 * InstancedMesh batching in GroundProps), each generator merges its parts into
 * ONE non-indexed plain geometry with a baked per-vertex `color` array —
 * one InstancedMesh per (def, variant) with `vertexColors` renders the lot.
 * The lazy renderer wraps the plain result back into a THREE.BufferGeometry
 * (see components/World3D/plainGeometryAdapter).
 *
 * This builder is deliberately three.js-free: town-generation code in the
 * always-loaded bundle uses these generators, and importing three here put
 * the whole engine (558 KB gzip) on the first page load. The plain values
 * (positions, linear-space colors, flat normals recomputed at build) match
 * what the previous THREE.BufferGeometry pipeline produced.
 *
 * Conventions:
 *  - Unit frame: geometry origin at the GROUND CONTACT point (y = 0 is the
 *    ground), so GroundProps places with yLift = 0.
 *  - Deterministic: generators drive all jitter from makeRng(seed); the
 *    builder itself is pure.
 *  - Flat-shaded: everything is non-indexed + computeVertexNormals so facets
 *    read hard-edged like the rest of the streamed world.
 */
import {
  boxGeometry, composeMatrix, computeFlatNormals, cylinderGeometry, hexToLinearRgb,
  quaternionFromEulerXYZ, sphereGeometry, transformPositions,
  type IndexedGeometry, type PlainGeometry, type Vec3,
} from './plainGeometry';

export class PartBuilder {
  private positions: number[] = [];
  private colors: number[] = [];
  private readonly colorCache = new Map<string, Vec3>();

  private colorOf(hex: string): Vec3 {
    let hit = this.colorCache.get(hex);
    if (!hit) {
      hit = hexToLinearRgb(hex);
      this.colorCache.set(hex, hit);
    }
    return hit;
  }

  private addTransformed(geom: IndexedGeometry, color: string, matrix: number[]): void {
    const transformed = transformPositions(geom.positions, matrix);
    const [r, g, b] = this.colorOf(color);
    const indices = geom.indices.length ? geom.indices : geom.positions.map((_, i) => i / 3 | 0);
    for (const idx of indices) {
      this.positions.push(transformed[idx * 3], transformed[idx * 3 + 1], transformed[idx * 3 + 2]);
      this.colors.push(r, g, b);
    }
  }

  /**
   * Merge a primitive into the build. Transform order: rotation (XYZ euler)
   * then translation, matching the previous three.js Matrix4 pipeline.
   */
  add(
    geo: IndexedGeometry,
    color: string,
    position: Vec3 = [0, 0, 0],
    rotation: Vec3 = [0, 0, 0],
  ): void {
    const matrix = composeMatrix(position, quaternionFromEulerXYZ(rotation[0], rotation[1], rotation[2]), [1, 1, 1]);
    this.addTransformed(geo, color, matrix);
  }

  addBox(
    w: number, h: number, d: number,
    color: string,
    position: Vec3,
    rotation: Vec3 = [0, 0, 0],
  ): void {
    this.add(boxGeometry(w, h, d), color, position, rotation);
  }

  addCylinder(
    radiusTop: number, radiusBottom: number, height: number, segments: number,
    color: string,
    position: Vec3,
    rotation: Vec3 = [0, 0, 0],
  ): void {
    this.add(cylinderGeometry(radiusTop, radiusBottom, height, segments), color, position, rotation);
  }

  addSphere(
    radius: number, color: string,
    position: Vec3,
    widthSegs = 6, heightSegs = 5,
    scale: Vec3 = [1, 1, 1],
  ): void {
    const matrix = composeMatrix(position, [0, 0, 0, 1], scale);
    this.addTransformed(sphereGeometry(radius, widthSegs, heightSegs), color, matrix);
  }

  /** Finish: one flat-shaded vertex-colored plain geometry, ground-origin. */
  build(): PlainGeometry {
    return {
      positions: this.positions,
      normals: computeFlatNormals(this.positions),
      colors: this.colors,
    };
  }
}

// ── Shared town-prop palette (matches GroundProps' flat tones) ───────────────
export const P = {
  WOOD: '#8a6a48',
  WOOD_DARK: '#6e5238',
  WOOD_PALE: '#a58a63',
  STONE: '#8d8d86',
  STONE_DARK: '#6f6f68',
  STONE_PALE: '#a3a29a',
  IRON: '#3d3f42',
  STRAW: '#c9a94e',
  CANVAS: '#d8cfb6',
  EMBER: '#d96b2f',
  GLOW: '#e8c96a',
  BRONZE: '#7a6a4a',
} as const;
