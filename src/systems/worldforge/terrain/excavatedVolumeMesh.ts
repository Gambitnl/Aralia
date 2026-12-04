/**
 * Planar worked-rock surface for a detached excavation candidate.
 *
 * Surface nets remain the natural-rock renderer. Their averaged crossings do
 * not lie on voxel box faces, so they cannot stand in for the exact floor and
 * wall planes used by the current excavation/capsule contract. This bounded
 * alternative merges coplanar, same-material faces without moving a floor or
 * rounding away a doorway. It reads the existing volume; it owns no terrain.
 * Mounting and world admission still belong to the caller. This plain shell
 * is not a finished material treatment, stability check or furnished home.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 01:52:39
 * Dependents: systems/worldforge/terrain/volumeBubbleCore.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { Material } from './voxelVolume';
import type { SurfaceTarget } from './volumeSurface';
import { substance } from './materials';

/** Half-open SOLID-cell ownership; neighbors are still read across the seam. */
export interface ExcavatedMeshRange { min: readonly [number, number, number]; max: readonly [number, number, number] }

export interface ExcavatedVolumeMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** One source material per quad, in emission order. */
  materials: Uint8Array;
  colors: Float32Array;
  triangles: number;
}

/** Refuse oversized work before visiting cells; never return a partial shell. */
export function meshExcavatedVolume(target: SurfaceTarget, maxCellVisits = 8_000_000, maxQuads = 250_000, range?: ExcavatedMeshRange):
  { ok: true; mesh: ExcavatedVolumeMesh } | { ok: false; reason: 'invalid-input' | 'budget-exceeded' } {
  const { volume, cellM, originM } = target;
  if (![cellM, ...originM].every(Number.isFinite) || cellM <= 0 || (target.cellHM ?? cellM) !== cellM ||
      ![maxCellVisits, maxQuads].every(v => Number.isSafeInteger(v) && v > 0)) return { ok: false, reason: 'invalid-input' };
  const dims = [volume.cells, volume.cellsY, volume.cells];
  const lo = range?.min ?? [0, 0, 0], hi = range?.max ?? dims;
  if (![...lo, ...hi].every(Number.isSafeInteger) || lo.some((v, a) => v < 0 || v >= hi[a]) || hi.some((v, a) => v > dims[a])) {
    return { ok: false, reason: 'invalid-input' };
  }
  const size = hi.map((v, a) => v - lo[a]);
  // Two reads at every plane sample, including the six outer boundaries.
  const visits = 2 * size.reduce((sum, length, axis) => sum + (length + 1) * size[(axis + 1) % 3] * size[(axis + 2) % 3], 0);
  if (!Number.isSafeInteger(visits) || visits > maxCellVisits) return { ok: false, reason: 'budget-exceeded' };
  const positions: number[] = [], normals: number[] = [], indices: number[] = [], materials: number[] = [], colors: number[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3, width = size[u], height = size[v];
    const mask = new Int16Array(width * height);
    const p = [0, 0, 0];
    for (let plane = lo[axis]; plane <= hi[axis]; plane++) {
      for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        p[u] = lo[u] + i; p[v] = lo[v] + j; p[axis] = plane - 1;
        const before = plane === 0 ? Material.Air : volume.get(p[0], p[1], p[2]);
        p[axis] = plane;
        const after = plane === dims[axis] ? Material.Air : volume.get(p[0], p[1], p[2]);
        // A face belongs only to its solid voxel. Adjacent slabs read each
        // other but neither invent an internal wall nor emit the same face.
        mask[j * width + i] = before !== Material.Air && after === Material.Air && plane > lo[axis] ? before
          : before === Material.Air && after !== Material.Air && plane < hi[axis] ? -after : 0;
      }
      for (let j = 0; j < height; j++) for (let i = 0; i < width;) {
        const material = mask[j * width + i];
        if (!material) { i++; continue; }
        let w = 1, h = 1;
        while (i + w < width && mask[j * width + i + w] === material) w++;
        rows: while (j + h < height) {
          for (let k = 0; k < w; k++) if (mask[(j + h) * width + i + k] !== material) break rows;
          h++;
        }
        if (materials.length >= maxQuads) return { ok: false, reason: 'budget-exceeded' };
        const base = positions.length / 3, sign = Math.sign(material);
        for (const [du, dv] of [[0, 0], [w, 0], [w, h], [0, h]]) {
          p[axis] = plane; p[u] = lo[u] + i + du; p[v] = lo[v] + j + dv;
          positions.push(...p.map((value, a) => originM[a] + value * cellM));
          normals.push(...[0, 1, 2].map(a => a === axis ? sign : 0));
          colors.push(...substance(Math.abs(material)).rgb);
        }
        indices.push(...(sign > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map(k => base + k));
        materials.push(Math.abs(material));
        for (let y = 0; y < h; y++) mask.fill(0, (j + y) * width + i, (j + y) * width + i + w);
        i += w;
      }
    }
  }
  return { ok: true, mesh: { positions: new Float32Array(positions), normals: new Float32Array(normals),
    indices: new Uint32Array(indices), materials: new Uint8Array(materials), colors: new Float32Array(colors), triangles: indices.length / 3 } };
}
