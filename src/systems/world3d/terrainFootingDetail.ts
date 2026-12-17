/** Render the canonical walking surface close to accepted feet. The existing
 * coarse triangles remain the partition: shared edges refine by one geometric
 * rule, so stitched chunk borders still meet and no second heightfield overlaps.
 * This changes render buffers only, never the source grid or a body's height. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 11:52:35
 * Dependents: components/World3D/World3DScene.tsx, components/World3D/useFootingMeshes.ts, devtools/excavatedHome/ExcavatedVolumeReview.tsx, systems/world3d/bridgeApproachFooting.ts, systems/world3d/excavatedTerrainBoundary.ts, systems/world3d/footingMeshJob.ts, systems/world3d/roadGeometry.ts, systems/worldforge/bridge/groundRibbonBed.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { TerrainMesh } from './types';

export interface TerrainFootingDetail {
  centerX: number;
  centerZ: number;
  innerRadius: number;
  outerRadius: number;
  maxEdgeM: number;
  heightAt(xM: number, zM: number): number;
  /** Optional world-space union of source features. Zero preserves original
   * land; one uses the source height. Ordinary radial footing stays unchanged. */
  blendAt?(xM: number, zM: number): number;
}

type Point = { x: number; z: number };
type Vertex = Point & { baseY: number; y: number; color: [number, number, number]; normal: [number, number, number] };
type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };

export function footingDetailBounds(detail: TerrainFootingDetail): Bounds {
  return { minX: detail.centerX - detail.outerRadius, maxX: detail.centerX + detail.outerRadius,
    minZ: detail.centerZ - detail.outerRadius, maxZ: detail.centerZ + detail.outerRadius };
}

/** Admit the entire patch plus a chunk ring at once. Frontier skirts retain
 * their existing geometry; no refined edge can meet an unloaded neighbor. */
export function footingDetailReady(detail: TerrainFootingDetail, loadedKeys: ReadonlySet<string>, chunkSize: number): boolean {
  const bounds = footingDetailBounds(detail);
  for (let cx = Math.floor(bounds.minX / chunkSize) - 1; cx <= Math.floor(bounds.maxX / chunkSize) + 1; cx++) {
    for (let cy = Math.floor(bounds.minZ / chunkSize) - 1; cy <= Math.floor(bounds.maxZ / chunkSize) + 1; cy++) {
      if (!loadedKeys.has(`${cx}|${cy}`)) return false;
    }
  }
  return true;
}

/** Clip one convex source-face polygon without changing its plane. */
function clipPolygon<T extends Point>(points: T[], axis: 'x' | 'z', bound: number, sign: number,
  blend?: (a: T, b: T, t: number, hit: Point) => T): T[] {
  const out: T[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const pin = (p[axis] - bound) * sign >= 0, qin = (q[axis] - bound) * sign >= 0;
    if (pin) out.push(p);
    if (pin !== qin) {
      const t = (bound - p[axis]) / (q[axis] - p[axis]);
      const hit = { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t };
      hit[axis] = bound;
      out.push(blend ? blend(p, q, t, hit) : hit as T);
    }
  }
  return out;
}

/** Intersect the original faces with a finite detail grid. This preserves the
 * coarse partition and shared border cuts without recursive corner chains.
 * Source buffers and walking height stay untouched; the vertex cap still rejects
 * work that cannot fit, rather than publishing a coarse substitute. */
export function refineTerrainForFooting(mesh: TerrainMesh, origin: Point, detail: TerrainFootingDetail): TerrainMesh {
  if (![detail.centerX, detail.centerZ, detail.innerRadius, detail.outerRadius, detail.maxEdgeM].every(Number.isFinite)
    || detail.innerRadius < 0 || detail.outerRadius <= detail.innerRadius || detail.maxEdgeM <= 0) throw Error('Invalid footing detail bounds');
  const bounds = footingDetailBounds(detail), count = mesh.positions.length / 3;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = mesh.positions[i * 3] + origin.x, z = mesh.positions[i * 3 + 2] + origin.z;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const overlap = maxX >= bounds.minX && minX <= bounds.maxX && maxZ >= bounds.minZ && minZ <= bounds.maxZ;
  // The four partition lines must agree on adjacent chunks even outside the
  // patch. Their exterior faces retain exactly the original affine surface.
  const crossesLine = [bounds.minX, bounds.maxX].some(x => x >= minX && x <= maxX)
    || [bounds.minZ, bounds.maxZ].some(z => z >= minZ && z <= maxZ);
  if (!overlap && !crossesLine) return mesh;
  const cells = Math.ceil((detail.outerRadius * 2) / (detail.maxEdgeM / Math.SQRT2));
  if (count > 250000 || !Number.isSafeInteger(cells) || cells > 250000) throw Error('Footing detail exceeds bounded mesh budget');
  const step = detail.outerRadius * 2 / cells;
  const gridX = Array.from({ length: cells + 1 }, (_, i) => i === cells ? bounds.maxX : bounds.minX + i * step);
  const gridZ = Array.from({ length: cells + 1 }, (_, i) => i === cells ? bounds.maxZ : bounds.minZ + i * step);
  const planes = [['x', bounds.minX, 1], ['x', bounds.maxX, -1], ['z', bounds.minZ, 1], ['z', bounds.maxZ, -1]] as const;
  const vertices: Vertex[] = [], indices: number[] = [], topVertices = new Set<number>();
  const renderHeight = (x: number, z: number, baseY: number) => {
    const radius = Math.max(Math.abs(x - detail.centerX), Math.abs(z - detail.centerZ));
    if (radius >= detail.outerRadius) return baseY;
    const t = Math.max(0, Math.min(1, (detail.outerRadius - radius) / (detail.outerRadius - detail.innerRadius)));
    const blend = detail.blendAt ? detail.blendAt(x, z) : t * t * (3 - 2 * t);
    if (!Number.isFinite(blend) || blend < 0 || blend > 1) throw Error('Invalid canonical terrain blend');
    if (blend === 0) return baseY;
    const canonicalY = detail.heightAt(x, z);
    if (!Number.isFinite(canonicalY)) throw Error('Nonfinite canonical footing surface');
    return baseY + (canonicalY - baseY) * blend;
  };
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]], p = mesh.positions;
    if ((p[b * 3] - p[a * 3]) * (p[c * 3 + 2] - p[a * 3 + 2]) - (p[b * 3 + 2] - p[a * 3 + 2]) * (p[c * 3] - p[a * 3]) < -1e-10) {
      topVertices.add(a); topVertices.add(b); topVertices.add(c);
    }
  }
  for (let i = 0; i < count; i++) {
    const x = mesh.positions[i * 3] + origin.x, z = mesh.positions[i * 3 + 2] + origin.z, baseY = mesh.positions[i * 3 + 1];
    vertices.push({ x, z, baseY, y: topVertices.has(i) ? renderHeight(x, z, baseY) : baseY,
      color: [mesh.colors[i * 3], mesh.colors[i * 3 + 1], mesh.colors[i * 3 + 2]],
      normal: [mesh.normals[i * 3], mesh.normals[i * 3 + 1], mesh.normals[i * 3 + 2]] });
  }
  const localPoint = (p: Point): Point => ({ x: Math.fround(Number((p.x - origin.x).toFixed(9))) + origin.x,
    z: Math.fround(Number((p.z - origin.z).toFixed(9))) + origin.z });
  const key = (p: Point) => (p.x - origin.x) + '|' + (p.z - origin.z);
  const cache = new Map<string, number>();
  for (const i of topVertices) cache.set(key(vertices[i]), i);
  let work = 0;
  const ids: number[] = [];
  for (let f = 0; f < mesh.indices.length; f += 3) {
    const faceIds = [mesh.indices[f], mesh.indices[f + 1], mesh.indices[f + 2]];
    const [a, b, c] = faceIds.map(i => vertices[i]);
    const area = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
    if (area >= -1e-12) { indices.push(...faceIds); continue; }
    const vertexAt = (point: Point): number => {
      const p = localPoint(point), k = key(p), old = cache.get(k);
      if (old != null) return old;
      if (vertices.length >= 250000) throw Error('Footing detail exceeds bounded mesh budget');
      const wb = ((p.x - a.x) * (c.z - a.z) - (p.z - a.z) * (c.x - a.x)) / area;
      const wc = ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / area;
      const wa = 1 - wb - wc, baseY = a.baseY * wa + b.baseY * wb + c.baseY * wc;
      const index = vertices.length;
      vertices.push({ ...p, baseY, y: renderHeight(p.x, p.z, baseY),
        color: a.color.map((v, i) => v * wa + b.color[i] * wb + c.color[i] * wc) as Vertex['color'],
        normal: a.normal.map((v, i) => v * wa + b.normal[i] * wb + c.normal[i] * wc) as Vertex['normal'] });
      cache.set(k, index); return index;
    };
    const emit = (polygon: Point[]) => {
      // Clipped polygons have few vertices. Reuse this build-local list,
      // keeping the same first-visit order and every vertexAt call.
      ids.length = 0;
      for (const point of polygon) {
        const id = vertexAt(point);
        if (!ids.includes(id)) ids.push(id);
      }
      if (ids.length < 3) return;
      const p = vertices[ids[0]];
      let signed = 0;
      for (let i = 1; i + 1 < ids.length; i++) {
        const q = vertices[ids[i]], r = vertices[ids[i + 1]];
        signed += (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
      }
      if (Math.abs(signed) < 1e-12) return;
      if (signed > 0) ids.reverse();
      if (ids.length === 3) { indices.push(...ids); return; }
      if (detail.blendAt) {
        // A broad source-water union must keep its sampling detail without
        // spending one extra center per clipped cell. These pieces are convex:
        // remove only nondegenerate ears, retaining every boundary cut and a
        // nonzero remaining polygon. Ordinary footing keeps its original fan.
        let remaining = -Math.abs(signed);
        while (ids.length > 3) {
          let found = false;
          for (let i = 0; i < ids.length; i++) {
            if (++work > 2000000) throw Error('Footing detail exceeds bounded mesh budget');
            const a = ids[(i + ids.length - 1) % ids.length], b = ids[i], c = ids[(i + 1) % ids.length];
            const p = vertices[a], q = vertices[b], r = vertices[c];
            const cross = (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
            if (cross >= -1e-12 || remaining - cross >= -1e-12) continue;
            indices.push(a, b, c); remaining -= cross; ids.splice(i, 1); found = true; break;
          }
          if (!found) throw Error('Source terrain boundary triangulation unavailable');
        }
        indices.push(...ids); return;
      }
      // An interior fan retains every collinear boundary cut, so neighboring
      // pieces share whole edges rather than hanging grid vertices.
      const center = vertexAt({ x: ids.reduce((s, i) => s + vertices[i].x, 0) / ids.length,
        z: ids.reduce((s, i) => s + vertices[i].z, 0) / ids.length });
      for (let i = 0; i < ids.length; i++) {
        const u = ids[i], v = ids[(i + 1) % ids.length];
        if (center === u || center === v) continue;
        const p = vertices[center], q = vertices[u], r = vertices[v];
        const cross = (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
        if (cross < -1e-12) indices.push(center, u, v);
        else if (cross > 1e-12) indices.push(center, v, u);
      }
    };
    const boundaryCuts = (polygon: Point[]): Point[] => {
      const out: Point[] = [];
      for (let i = 0; i < polygon.length; i++) {
        const p = polygon[i], q = polygon[(i + 1) % polygon.length];
        const cuts: Array<{ t: number; p: Point }> = [{ t: 0, p }];
        if (Math.abs(p.x - q.x) < 1e-8 && [bounds.minX, bounds.maxX].some(x => Math.abs(x - p.x) < 1e-8) && p.z !== q.z) {
          for (const z of gridZ) { const t = (z - p.z) / (q.z - p.z); if (t > 1e-10 && t < 1 - 1e-10) cuts.push({ t, p: { x: p.x, z } }); }
        }
        if (Math.abs(p.z - q.z) < 1e-8 && [bounds.minZ, bounds.maxZ].some(z => Math.abs(z - p.z) < 1e-8) && p.x !== q.x) {
          for (const x of gridX) { const t = (x - p.x) / (q.x - p.x); if (t > 1e-10 && t < 1 - 1e-10) cuts.push({ t, p: { x, z: p.z } }); }
        }
        cuts.sort((u, v) => u.t - v.t); out.push(...cuts.map(c => c.p));
      }
      return out;
    };
    let inside: Point[] = [a, b, c];
    for (const [axis, bound, sign] of planes) {
      emit(boundaryCuts(clipPolygon(inside, axis, bound, -sign)));
      inside = clipPolygon(inside, axis, bound, sign);
      if (inside.length < 3) break;
    }
    if (inside.length < 3) continue;
    const x0 = Math.max(0, Math.floor((Math.min(...inside.map(p => p.x)) - bounds.minX) / step));
    const x1 = Math.min(cells - 1, Math.floor((Math.max(...inside.map(p => p.x)) - bounds.minX) / step));
    const z0 = Math.max(0, Math.floor((Math.min(...inside.map(p => p.z)) - bounds.minZ) / step));
    const z1 = Math.min(cells - 1, Math.floor((Math.max(...inside.map(p => p.z)) - bounds.minZ) / step));
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      if (++work > 2000000) throw Error('Footing detail exceeds bounded mesh budget');
      let cell = clipPolygon(inside, 'x', gridX[x], 1);
      cell = clipPolygon(cell, 'x', gridX[x + 1], -1);
      cell = clipPolygon(cell, 'z', gridZ[z], 1);
      cell = clipPolygon(cell, 'z', gridZ[z + 1], -1);
      emit(cell);
    }
  }

  const positions = new Float32Array(vertices.length * 3), colors = new Float32Array(vertices.length * 3), normals = new Float32Array(vertices.length * 3);
  vertices.forEach((v, i) => { positions.set([v.x - origin.x, v.y, v.z - origin.z], i * 3); colors.set(v.color, i * 3); });
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const vertex of [a, b, c]) { normals[vertex] += nx; normals[vertex + 1] += ny; normals[vertex + 2] += nz; }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const vertex = vertices[i / 3];
    const radius = Math.max(Math.abs(vertex.x - detail.centerX), Math.abs(vertex.z - detail.centerZ));
    // Unchanged land keeps its original shading too. Within the canonical
    // core, sample its continuous slope so long transition faces cannot bias
    // the near-foot normal. The annulus uses the actual blended mesh faces.
    const featureBlend = detail.blendAt?.(vertex.x, vertex.z);
    if (featureBlend !== undefined && (!Number.isFinite(featureBlend) || featureBlend < 0 || featureBlend > 1)) throw Error('Invalid canonical terrain blend');
    if (radius >= detail.outerRadius || featureBlend === 0 || (i / 3 < count && !topVertices.has(i / 3))) { normals.set(vertex.normal, i); continue; }
    if (featureBlend === 1 || (featureBlend === undefined && radius < detail.innerRadius)) {
      const h = Math.min(.05, detail.maxEdgeM / 4);
      const dx = detail.heightAt(vertex.x + h, vertex.z) - detail.heightAt(vertex.x - h, vertex.z);
      const dz = detail.heightAt(vertex.x, vertex.z + h) - detail.heightAt(vertex.x, vertex.z - h);
      if (!Number.isFinite(dx) || !Number.isFinite(dz)) throw Error('Nonfinite canonical footing normal');
      normals.set([-dx, h * 2, -dz], i);
    }
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length; normals[i + 1] /= length; normals[i + 2] /= length;
  }
  return { ...mesh, positions, colors, normals, indices: new Uint32Array(indices) };
}

/**
 * THE DRAWN GROUND OVER A GROUND EDIT (agora-257c, 2026-10-29, GG-533). A spell
 * or a tool cuts its shape into the world's one ground (groundRecord.ts), whose
 * grid holds a value every 1.524 m. The drawn terrain holds one every 8 m, so a
 * 3 m hole fell between its vertices and did not show. The fix reuses the
 * footing patch: the coarse faces are cut into a finer grid over the edit's box,
 * whose heights come from the ground itself, and they ease back to the coarse
 * faces over GROUND_EDIT_BLEND_M past the box. The ground grid stays the only
 * height source, so the land drawn, the land walked and the river's bed agree.
 */
/** How far past an edit's box the drawn ground eases back to the coarse faces, m: one coarse lattice step, so the ease ends where no coarse face reaches a vertex inside the box. */
export const GROUND_EDIT_BLEND_M = 8;

/** The footing-style patch that draws one edited box from the ground (`heightAt`), at most `maxEdgeM` per triangle edge. */
export function groundEditDetail(
  box: { x0: number; z0: number; x1: number; z1: number }, maxEdgeM: number,
  heightAt: (xM: number, zM: number) => number,
): TerrainFootingDetail {
  const innerRadius = Math.max(box.x1 - box.x0, box.z1 - box.z0) / 2;
  return {
    centerX: (box.x0 + box.x1) / 2, centerZ: (box.z0 + box.z1) / 2,
    innerRadius, outerRadius: innerRadius + GROUND_EDIT_BLEND_M, maxEdgeM, heightAt,
  };
}

/** Refine one chunk's mesh for several patches in order (the player's footing, then each edit). */
export function refineTerrainForDetails(mesh: TerrainMesh, origin: Point, details: readonly TerrainFootingDetail[]): TerrainMesh {
  let out = mesh;
  for (const detail of details) out = refineTerrainForFooting(out, origin, detail);
  return out;
}

/** A render request from an already mounted volume owner. The key identifies
 * that exact replacement, not a permission, saved-source migration or geology
 * certificate. Absent requests leave established terrain byte-for-byte alone. */
export type TerrainBoundarySide = 'west' | 'east' | 'north' | 'south';
/** Read-only observation of the retained volume's outer solid columns.
 * Heights are exact voxel planes; colors use their registered substances. */
export interface TerrainVolumeBoundaryProfile {
  recipe: 'voxel-heightfield-edge-v1';
  candidateKey: string; sourceKey: string; sourceRevision: string; cellM: number;
  tops: Record<TerrainBoundarySide, Float64Array>;
  colors: Record<TerrainBoundarySide, Float32Array>;
}

export interface TerrainVolumeReplacement {
  key: string;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Optional exact heightfield-to-volume join; absent preserves the old cut. */
  boundary?: TerrainVolumeBoundaryProfile;
}

/** Remove only the exact rectangular footprint covered by replacement volume
 * geometry. Reuse the footing refiner's face-plane partition, interpolating
 * the original face's height/color/normal at each cut. No heightfield value is
 * lowered and no entire coarse face is dropped around a small opening.
 *
 * An explicit retained edge profile adds only the vertical seam between these
 * actual faces and the voxel planes; it does not invent a ramp.
 * The source-admission owner must verify the volume/heightfield boundary and
 * clear conflicting roads/props before authorizing normal movement. */
export function terrainOutsideVolume(mesh: TerrainMesh, origin: Point, replacement?: TerrainVolumeReplacement): TerrainMesh {
  if (!replacement) return mesh;
  const b = replacement.bounds;
  if (!replacement.key || ![origin.x, origin.z, b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite)
    || b.minX >= b.maxX || b.minZ >= b.maxZ) throw Error('Invalid volume terrain replacement');
  if (replacement.boundary) checkedBoundary(replacement);
  type CutVertex = Point & { y: number; color: number[]; normal: number[] };
  const planes = [['x', b.minX, 1], ['x', b.maxX, -1], ['z', b.minZ, 1], ['z', b.maxZ, -1]] as const;
  const cut = <T extends Omit<TerrainMesh, 'skirts'>>(source: T): T => {
    if (!source.indices.length) return source;
    const count = source.positions.length / 3;
    if (count > 250000 || source.indices.length > 1500000) throw Error('Volume terrain replacement exceeds mesh budget');
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < source.positions.length; i += 3) {
      minX = Math.min(minX, source.positions[i] + origin.x); maxX = Math.max(maxX, source.positions[i] + origin.x);
      minZ = Math.min(minZ, source.positions[i + 2] + origin.z); maxZ = Math.max(maxZ, source.positions[i + 2] + origin.z);
    }
    if (maxX < b.minX || minX > b.maxX || maxZ < b.minZ || minZ > b.maxZ) return source;
    const positions = Array.from(source.positions), colors = Array.from(source.colors), normals = Array.from(source.normals), indices: number[] = [];
    const vertex = (i: number): CutVertex => ({ x: source.positions[i * 3] + origin.x, y: source.positions[i * 3 + 1],
      z: source.positions[i * 3 + 2] + origin.z, color: Array.from(source.colors.subarray(i * 3, i * 3 + 3)),
      normal: Array.from(source.normals.subarray(i * 3, i * 3 + 3)) });
    const blend = (a: CutVertex, c: CutVertex, t: number, hit: Point): CutVertex => ({ ...hit, y: a.y + (c.y - a.y) * t,
      color: a.color.map((v, i) => v + (c.color[i] - v) * t), normal: a.normal.map((v, i) => v + (c.normal[i] - v) * t) });
    const area3 = (p: CutVertex, q: CutVertex, r: CutVertex) => Math.hypot(
      (q.y - p.y) * (r.z - p.z) - (q.z - p.z) * (r.y - p.y),
      (q.z - p.z) * (r.x - p.x) - (q.x - p.x) * (r.z - p.z),
      (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
    const hasArea = (poly: CutVertex[]) => poly.length > 2 && poly.slice(2).some((v, i) => area3(poly[0], poly[i + 1], v) > 1e-10);
    const emit = (poly: CutVertex[]) => {
      if (!hasArea(poly)) return;
      if (positions.length / 3 + poly.length > 250000 || indices.length + poly.length * 3 > 1500000) throw Error('Volume terrain replacement exceeds mesh budget');
      const first = positions.length / 3;
      for (const v of poly) {
        positions.push(v.x - origin.x, v.y, v.z - origin.z); colors.push(...v.color); normals.push(...v.normal);
      }
      for (let i = 1; i + 1 < poly.length; i++) if (area3(poly[0], poly[i], poly[i + 1]) > 1e-10) indices.push(first, first + i, first + i + 1);
    };
    let changed = false;
    for (let f = 0; f < source.indices.length; f += 3) {
      const ids = Array.from(source.indices.subarray(f, f + 3));
      let inside = ids.map(vertex);
      const outside: CutVertex[][] = [];
      for (const [axis, bound, sign] of planes) {
        outside.push(clipPolygon(inside, axis, bound, -sign, blend));
        inside = clipPolygon(inside, axis, bound, sign, blend);
      }
      if (!hasArea(inside)) { indices.push(...ids); continue; }
      changed = true;
      for (const poly of outside) emit(poly);
    }
    return changed ? { ...source, positions: new Float32Array(positions), colors: new Float32Array(colors),
      normals: new Float32Array(normals), indices: new Uint32Array(indices) } : source;
  };
  const surface = cut(mesh);
  let out = surface;
  if (mesh.skirts) {
    const skirts = { north: cut(mesh.skirts.north), east: cut(mesh.skirts.east), south: cut(mesh.skirts.south), west: cut(mesh.skirts.west) };
    if (surface !== mesh || !Object.keys(skirts).every(edge => skirts[edge as keyof typeof skirts] === mesh.skirts![edge as keyof typeof skirts])) out = { ...surface, skirts };
  }
  if (!replacement.boundary) return out;
  const seam = buildTerrainVolumeSeam(mesh, origin, replacement).mesh;
  if (!seam.indices.length) return out;
  const count = out.positions.length / 3;
  if (count + seam.positions.length / 3 > 250000 || out.indices.length + seam.indices.length > 1500000) throw Error('Volume terrain replacement exceeds mesh budget');
  const append = (a: Float32Array, c: Float32Array) => { const result = new Float32Array(a.length + c.length); result.set(a); result.set(c, a.length); return result; };
  const indices = new Uint32Array(out.indices.length + seam.indices.length); indices.set(out.indices);
  for (let i = 0; i < seam.indices.length; i++) indices[out.indices.length + i] = count + seam.indices[i];
  return { ...out, positions: append(out.positions, seam.positions), normals: append(out.normals, seam.normals), colors: append(out.colors, seam.colors), indices };
}

/** A replacement acknowledgement waits for every intersected full-detail chunk.
 * This is a render receipt only. Missing/culled/coarse chunks keep movement
 * admission pending rather than interpreting absent terrain as a safe hole. */
export function terrainReplacementChunksReady(replacement: TerrainVolumeReplacement, chunks: readonly { cx: number; cy: number; lod: string }[], chunkSize: number): boolean {
  const b = replacement.bounds;
  if (!(chunkSize > 0) || !Number.isFinite(chunkSize) || ![b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite)
    || b.minX >= b.maxX || b.minZ >= b.maxZ || !replacement.key) return false;
  const x0 = Math.floor(b.minX / chunkSize), x1 = Math.ceil(b.maxX / chunkSize) - 1;
  const z0 = Math.floor(b.minZ / chunkSize), z1 = Math.ceil(b.maxZ / chunkSize) - 1;
  if (![x0, x1, z0, z1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (z1 - z0 + 1) > 4096) return false;
  const full = new Set(chunks.filter(c => c.lod === 'full').map(c => `${c.cx}:${c.cy}`));
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (!full.has(`${x}:${z}`)) return false;
  return true;
}

export type TerrainBoundaryCoverage = Record<TerrainBoundarySide, Array<readonly [number, number]>>;
export interface TerrainVolumeSeam {
  replacementKey: string;
  candidateKey: string;
  mesh: TerrainMesh;
  /** Absolute X along north/south, Z along west/east. Not a walking receipt. */
  coverage: TerrainBoundaryCoverage;
  maxHeightDifferenceM: number;
}

function checkedBoundary(replacement: TerrainVolumeReplacement): TerrainVolumeBoundaryProfile {
  const p = replacement.boundary, b = replacement.bounds;
  if (!replacement.key || !p || p.recipe !== 'voxel-heightfield-edge-v1' || !p.sourceKey || !p.sourceRevision ||
    !Number.isFinite(p.cellM) || p.cellM <= 0 || ![b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite)) throw Error('Invalid volume boundary profile');
  const n = p.tops?.west?.length;
  if (!Number.isSafeInteger(n) || n < 1 || n > 4096 || Math.abs(b.maxX - b.minX - n * p.cellM) > 1e-7 ||
    Math.abs(b.maxZ - b.minZ - n * p.cellM) > 1e-7) throw Error('Invalid volume boundary frame');
  let key: { source?: string[]; origin?: number[]; step?: number };
  try { key = JSON.parse(p.candidateKey); } catch { throw Error('Invalid volume boundary identity'); }
  if (!key || typeof key !== 'object') throw Error('Invalid volume boundary identity');
  if (key.source?.[0] !== p.sourceKey || key.source?.[1] !== p.sourceRevision || key.step !== p.cellM ||
    key.origin?.[0] !== b.minX || key.origin?.[2] !== b.minZ) throw Error('Mismatched volume boundary identity');
  for (const side of ['west', 'east', 'north', 'south'] as const) {
    const h = p.tops?.[side], c = p.colors?.[side];
    if (!ArrayBuffer.isView(h) || !ArrayBuffer.isView(c) || h.length !== n || c.length !== n * 3 ||
      !h.every(Number.isFinite) || !c.every(Number.isFinite)) throw Error('Invalid volume boundary samples');
  }
  return p;
}

/** Stitch the ACTUAL exterior triangle edge to exact voxel-column tops. Each
 * source face keeps its own affine height/color. Split at source cell edges
 * and height crossings so a change of which side is higher cannot fold a quad
 * over itself. Only faces with area outside the footprint own a seam; adjacent
 * triangles/chunks therefore do not duplicate walls on their shared border.
 *
 * This closes render geometry. Movement, slope, source conflicts, construction
 * and fresh-world admission remain separate checks against the same source. */
export function buildTerrainVolumeSeam(source: TerrainMesh, origin: Point, replacement: TerrainVolumeReplacement): TerrainVolumeSeam {
  const p = checkedBoundary(replacement), b = replacement.bounds;
  if (![origin.x, origin.z].every(Number.isFinite) || source.positions.length % 3 || source.indices.length % 3 ||
    source.positions.length / 3 > 250000 || source.indices.length > 1500000 || source.normals.length !== source.positions.length ||
    source.colors.length !== source.positions.length) throw Error('Invalid or excessive boundary source mesh');
  const coverage: TerrainBoundaryCoverage = { west: [], east: [], north: [], south: [] };
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
  let work = 0, maxHeightDifferenceM = 0;
  type V = { x: number; y: number; z: number; color: number[] };
  const at = (i: number): V => {
    if (!Number.isSafeInteger(i) || i < 0 || i * 3 + 2 >= source.positions.length) throw Error('Invalid boundary source index');
    const out = { x: source.positions[i * 3] + origin.x, y: source.positions[i * 3 + 1], z: source.positions[i * 3 + 2] + origin.z,
      color: Array.from(source.colors.subarray(i * 3, i * 3 + 3)) };
    if (![out.x, out.y, out.z, ...out.color].every(Number.isFinite)) throw Error('Nonfinite boundary source face');
    return out;
  };
  const mix = (a: V, c: V, t: number): V => ({ x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t,
    z: a.z + (c.z - a.z) * t, color: a.color.map((v, i) => v + (c.color[i] - v) * t) });
  for (let f = 0; f < source.indices.length; f += 3) {
    const tri = [at(source.indices[f]), at(source.indices[f + 1]), at(source.indices[f + 2])];
    const [a, c, d] = tri;
    if (Math.abs((c.x - a.x) * (d.z - a.z) - (c.z - a.z) * (d.x - a.x)) < 1e-10) continue;
    for (const side of ['west', 'east', 'north', 'south'] as const) {
      const axis = side === 'west' || side === 'east' ? 'x' : 'z', along = axis === 'x' ? 'z' : 'x';
      const low = side === 'west' || side === 'north', plane = axis === 'x' ? (low ? b.minX : b.maxX) : (low ? b.minZ : b.maxZ);
      const start = axis === 'x' ? b.minZ : b.minX, end = axis === 'x' ? b.maxZ : b.maxX;
      const outward = low ? -1 : 1;
      if (!tri.some(v => (v[axis] - plane) * outward > 1e-9)) continue;
      const hits: V[] = [];
      for (let j = 0; j < 3; j++) {
        const u = tri[j], v = tri[(j + 1) % 3], du = u[axis] - plane, dv = v[axis] - plane;
        if (Math.abs(du) < 1e-9) hits.push(u);
        if ((du < 0 && dv > 0) || (du > 0 && dv < 0)) { const hit = mix(u, v, du / (du - dv)); hit[axis] = plane; hits.push(hit); }
      }
      if (hits.length < 2) continue;
      hits.sort((u, v) => u[along] - v[along]);
      const u = hits[0], v = hits[hits.length - 1], length = v[along] - u[along];
      const lo = Math.max(start, u[along]), hi = Math.min(end, v[along]);
      if (length < 1e-9 || hi - lo < 1e-9) continue;
      const oldAt = (s: number) => mix(u, v, (s - u[along]) / length);
      const first = Math.max(0, Math.floor((lo - start) / p.cellM)), last = Math.min(p.tops[side].length - 1, Math.ceil((hi - start) / p.cellM) - 1);
      for (let cell = first; cell <= last; cell++) {
        if (++work > 250000) throw Error('Volume boundary exceeds segment budget');
        const l = Math.max(lo, start + cell * p.cellM), r = Math.min(hi, start + (cell + 1) * p.cellM), top = p.tops[side][cell];
        if (r - l < 1e-9) continue;
        coverage[side].push([l, r]);
        const left = oldAt(l), right = oldAt(r);
        maxHeightDifferenceM = Math.max(maxHeightDifferenceM, Math.abs(left.y - top), Math.abs(right.y - top));
        const splits = [l, r];
        if ((left.y - top) * (right.y - top) < 0) splits.splice(1, 0, l + (r - l) * (top - left.y) / (right.y - left.y));
        for (let part = 0; part + 1 < splits.length; part++) {
          const q = oldAt(splits[part]), t = oldAt(splits[part + 1]);
          const direction = Math.sign((q.y + t.y) / 2 - top);
          if (!direction || Math.max(Math.abs(q.y - top), Math.abs(t.y - top)) < 1e-8) continue;
          if (positions.length / 3 + 4 > 250000) throw Error('Volume boundary exceeds mesh budget');
          const nx = axis === 'x' ? -outward * direction : 0, nz = axis === 'z' ? -outward * direction : 0;
          const vs = [[q.x, q.y, q.z], [t.x, t.y, t.z], [t.x, top, t.z], [q.x, top, q.z]], offset = positions.length / 3;
          for (const point of vs) { positions.push(point[0] - origin.x, point[1], point[2] - origin.z); normals.push(nx, 0, nz); }
          colors.push(...q.color, ...t.color, ...p.colors[side].subarray(cell * 3, cell * 3 + 3), ...p.colors[side].subarray(cell * 3, cell * 3 + 3));
          for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) {
            const x = vs[j][0] - vs[i][0], y = vs[j][1] - vs[i][1], z = vs[j][2] - vs[i][2];
            const xx = vs[k][0] - vs[i][0], yy = vs[k][1] - vs[i][1], zz = vs[k][2] - vs[i][2];
            const crossX = y * zz - z * yy, crossZ = x * yy - y * xx, dot = crossX * nx + crossZ * nz;
            if (Math.abs(dot) < 1e-10) continue;
            if (dot > 0) indices.push(offset + i, offset + j, offset + k); else indices.push(offset + i, offset + k, offset + j);
          }
        }
      }
    }
  }
  return { replacementKey: replacement.key, candidateKey: p.candidateKey, mesh: { positions: new Float32Array(positions), normals: new Float32Array(normals), colors: new Float32Array(colors), indices: new Uint32Array(indices) }, coverage, maxHeightDifferenceM };
}

/** All four edge intervals must be covered exactly once by actual retained
 * exterior faces. Missing chunks, gaps and duplicate/overlapping mesh owners
 * refuse. This is geometric coverage, never a body route or source grant. */
export function terrainVolumeBoundaryCovered(replacement: TerrainVolumeReplacement, reports: readonly TerrainVolumeSeam[]): boolean {
  if (!replacement.boundary || reports.length > 256) return false;
  const profile = checkedBoundary(replacement);
  if (reports.some(r => r.replacementKey !== replacement.key || r.candidateKey !== profile.candidateKey)) return false;
  const b = replacement.bounds; let count = 0;
  for (const side of ['west', 'east', 'north', 'south'] as const) {
    // Bound the aggregate BEFORE flatMap copies report arrays. Each report
    // can be valid individually while their combined work is too large.
    for (const report of reports) { count += report.coverage[side].length; if (count > 250000) return false; }
    const spans = reports.flatMap(r => r.coverage[side]);
    spans.sort((a, c) => a[0] - c[0]);
    let cursor = side === 'west' || side === 'east' ? b.minZ : b.minX;
    const end = side === 'west' || side === 'east' ? b.maxZ : b.maxX;
    for (const [lo, hi] of spans) {
      if (![lo, hi].every(Number.isFinite) || hi <= lo || Math.abs(lo - cursor) > 1e-7 || hi > end + 1e-7) return false;
      cursor = hi;
    }
    if (Math.abs(cursor - end) > 1e-7) return false;
  }
  return true;
}
