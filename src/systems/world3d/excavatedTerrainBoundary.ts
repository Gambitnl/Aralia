/** Observe an excavation's unchanged outer columns for the existing terrain
 * refiner. This owns no volume or world state, never edits an accepted source,
 * and grants neither construction nor movement admission. Runtime source edits
 * must invalidate the observation/mount receipts and prepare it again.
 *
 * This first join is for an ordinary heightfield exterior: contiguous material
 * from the volume bottom to one open-air floor. Hidden cavities, floating
 * layers, fluid columns or a closed top need their own neighboring volume
 * strategy; they must not be silently sealed by a heightfield join. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 03:18:48
 * Dependents: devtools/excavatedHome/ExcavatedVolumeReview.tsx
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { ExcavatedCavityGeometry } from '../worldforge/town/excavateSettlementVolume';
import { Material } from '../worldforge/terrain/voxelVolume';
import { substance } from '../worldforge/terrain/materials';
import type { TerrainBoundarySide, TerrainVolumeReplacement } from './terrainFootingDetail';

export function prepareExcavatedTerrainBoundary(candidate: ExcavatedCavityGeometry, geometryKey: string, maxVoxelVisits = 250000):
  { ok: true; replacement: TerrainVolumeReplacement; voxelVisits: number } |
  { ok: false; reason: 'invalid-input' | 'source-mismatch' | 'budget-exceeded' | 'perimeter-not-heightfield' | 'unsuitable-perimeter-material' } {
  const { volume, originM, cellM, candidateKey, sourceKey, sourceRevision } = candidate;
  const n = volume.cells, ny = volume.cellsY;
  if (!geometryKey || !candidateKey || !sourceKey || !sourceRevision || ![...originM, cellM].every(Number.isFinite) || cellM <= 0 ||
      ![n, ny, maxVoxelVisits].every(Number.isSafeInteger) || n < 1 || ny < 2 || maxVoxelVisits < 1) return { ok: false, reason: 'invalid-input' };
  let key: { source?: string[]; origin?: number[]; step?: number };
  try { key = JSON.parse(candidateKey); } catch { return { ok: false, reason: 'invalid-input' }; }
  if (!key || typeof key !== 'object') return { ok: false, reason: 'invalid-input' };
  if (key.source?.[0] !== sourceKey || key.source?.[1] !== sourceRevision || key.step !== cellM ||
    JSON.stringify(key.origin) !== JSON.stringify(originM)) return { ok: false, reason: 'source-mismatch' };
  if (n > 4096) return { ok: false, reason: 'budget-exceeded' };
  const visits = 4 * n * ny;
  if (!Number.isSafeInteger(visits) || visits > maxVoxelVisits) return { ok: false, reason: 'budget-exceeded' };
  const tops = {} as Record<TerrainBoundarySide, Float64Array>, colors = {} as Record<TerrainBoundarySide, Float32Array>;
  for (const side of ['west', 'east', 'north', 'south'] as const) {
    tops[side] = new Float64Array(n); colors[side] = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = side === 'west' ? 0 : side === 'east' ? n - 1 : i;
      const z = side === 'north' ? 0 : side === 'south' ? n - 1 : i;
      let air = false, count = 0, top = Material.Air;
      for (let y = 0; y < ny; y++) {
        const m = volume.get(x, y, z);
        if (m === Material.Air) { air = true; continue; }
        if (air) return { ok: false, reason: 'perimeter-not-heightfield' };
        let state: string;
        try { state = substance(m).state; } catch { return { ok: false, reason: 'unsuitable-perimeter-material' }; }
        if (state === 'liquid' || state === 'gas') return { ok: false, reason: 'unsuitable-perimeter-material' };
        count++; top = m;
      }
      if (!count || !air) return { ok: false, reason: 'perimeter-not-heightfield' };
      tops[side][i] = originM[1] + count * cellM;
      colors[side].set(substance(top).rgb, i * 3);
    }
  }
  return { ok: true, voxelVisits: visits, replacement: { key: geometryKey,
    bounds: { minX: originM[0], maxX: originM[0] + n * cellM, minZ: originM[2], maxZ: originM[2] + n * cellM },
    boundary: { recipe: 'voxel-heightfield-edge-v1', candidateKey, sourceKey, sourceRevision, cellM, tops, colors } } };
}
