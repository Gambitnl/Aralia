/** Install a detached cellar's below-floor foundation substances into its
 * reserved trenches. Natural ground and the original town remain unchanged.
 * Precise walls, slabs, doors and stairs stay with their existing part owner:
 * rounding those upward into coarse voxels would consume usable room space.
 *
 * This is a construction proposal, not a save edit or engineering approval.
 * Contact here means a complete placed voxel column meets retained hardpan or
 * rock. It does not establish load capacity, settlement, groundwater or drains.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 14:43:15
 * Dependents: systems/world3d/excavatedWorldConflicts.ts, systems/world3d/freshCellarGround.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { Material, VoxelVolume } from '../worldforge/terrain/voxelVolume';
import { siteOrientationFromQuad, sitePartScenePosition } from '../worldforge/bridge/sitePartTransform';
import { footprintDistance, type FootprintPoint } from '../worldforge/props/propFootprint';
import { groundSurfaceYM } from './groundSurfaceYM';
import { prepareLinedCellarVolume, type LinedCellarVolumeInput, type LinedCellarCandidate } from './linedCellarVolume';

export interface CellarFoundationCandidate extends Omit<LinedCellarCandidate, 'kind'> {
  kind: 'cellar-foundation-materials-v1';
  constructionMaterials: {
    placedByMaterial: Record<number, number>;
    /** Conservative voxel occupancy, not a bill of exact mesh quantities. */
    placedVolumeM3: number;
    contactColumns: number;
    /** Voxel approximations stay below this precise existing walking floor. */
    floorTopM: number;
  };
}
export type CellarFoundationResult = { ok: true; candidate: CellarFoundationCandidate; cutWork: number; placementWork: number } |
  { ok: false; reason: 'invalid-input' | 'source-mismatch' | 'unsupported-cellar' | 'outside-volume' | 'unsuitable-material' |
    'budget-exceeded' | 'unreserved-construction' | 'unsupported-bearing' };

/** The two bounded steps have separate budgets. The existing earth-cut limit
 * stays unchanged; placement charges its own volume copy and footprint tests. */
export function prepareCellarFoundationMaterials(input: LinedCellarVolumeInput & { maxPlacementWork?: number }): CellarFoundationResult {
  const budget = input.maxPlacementWork ?? 2_000_000;
  if (!Number.isSafeInteger(budget) || budget < 1) return { ok: false, reason: 'invalid-input' };
  if (!input.plan.cellarConstruction) return { ok: false, reason: 'unsupported-cellar' };
  const cut = prepareLinedCellarVolume(input);
  if (!cut.ok) return cut;
  const base = cut.candidate, { volume: earth, cellM: step, originM } = base;
  const n = earth.cells, ny = earth.cellsY, building = input.prospectiveBuilding ?? input.world.buildings.find(b => b.id === input.buildingId)!;
  const datum = (building.waterfront?.baseY ?? groundSurfaceYM(input.world, building.xM, building.zM));
  const frame = { ...siteOrientationFromQuad(building.cornersM), groupX: building.xM, groupZ: building.zM, surfaceY: datum };
  const floors = building.parts.filter(p => p.cellarRole === 'floor');
  const floorTopM = Math.min(...floors.map(p => datum + (p.baseY ?? 0) + p.h));
  if (!Number.isFinite(floorTopM)) return { ok: false, reason: 'unsupported-cellar' };
  const topRow = Math.floor((floorTopM - originM[1] + 1e-8) / step);
  const parts = building.parts.filter(p => p.cellarRole === 'bedding' || p.cellarRole === 'footing');
  const placements = parts.map(p => {
    const polygon: FootprintPoint[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
      const q = sitePartScenePosition({ x: p.x + sx * p.w / 2, z: p.z + sz * p.d / 2, h: 0 }, frame);
      return { x: q.x, z: q.z };
    });
    const material = p.cellarRole === 'bedding' ? Material.PackedGravel :
      input.plan.cellarConstruction!.wallMaterial === 'brick-masonry' ? Material.BrickMasonry : Material.StoneMasonry;
    return { polygon, material,
      minX: Math.max(1, Math.floor((Math.min(...polygon.map(q => q.x)) - originM[0]) / step) - 1),
      maxX: Math.min(n - 2, Math.floor((Math.max(...polygon.map(q => q.x)) - originM[0]) / step)),
      minZ: Math.max(1, Math.floor((Math.min(...polygon.map(q => q.z)) - originM[2]) / step) - 1),
      maxZ: Math.min(n - 2, Math.floor((Math.max(...polygon.map(q => q.z)) - originM[2]) / step)),
      low: Math.floor((datum + p.baseY! - originM[1]) / step),
      high: Math.min(topRow, Math.ceil((datum + p.baseY! + p.h - originM[1] - 1e-8) / step)) };
  });
  if (placements.some(p => p.low < 1 || p.high >= ny || p.high <= p.low)) return { ok: false, reason: 'outside-volume' };
  // A small tile must not scan the entire surrounding volume. Charge and visit
  // only its conservative horizontal bounds, including edge-touching cells.
  const placementWork = n * n * ny + placements.reduce((sum, p) =>
    sum + (p.maxX - p.minX + 1) * (p.maxZ - p.minZ + 1) * (1 + p.high - p.low), 0);
  if (!Number.isSafeInteger(placementWork) || placementWork > budget) return { ok: false, reason: 'budget-exceeded' };
  const fill = new Map<number, Material>(), bottoms = new Map<number, number>();
  for (const p of placements) for (let z = p.minZ; z <= p.maxZ; z++) for (let x = p.minX; x <= p.maxX; x++) {
    const x0 = originM[0] + x * step, z0 = originM[2] + z * step;
    const square = [{ x: x0, z: z0 }, { x: x0 + step, z: z0 }, { x: x0 + step, z: z0 + step }, { x: x0, z: z0 + step }];
    if (footprintDistance(square, p.polygon) <= 1e-8) {
      for (let y = p.low; y < p.high; y++) {
        if (earth.get(x, y, z) !== Material.Air) return { ok: false, reason: 'unreserved-construction' };
        const index = (y * n + z) * n + x, existing = fill.get(index);
        // In an intersecting coarse cell, the load-bearing footing takes
        // precedence over adjacent bedding. Neither changes the precise parts.
        if (existing === undefined || p.material !== Material.PackedGravel) fill.set(index, p.material);
        const column = z * n + x;
        bottoms.set(column, Math.min(bottoms.get(column) ?? ny, y));
      }
    }
  }
  if (!fill.size) return { ok: false, reason: 'unsupported-cellar' };
  // Require retained mineral ground below every installed column. Unknown,
  // hollow, loose, organic or wet ground cannot be promoted to firm bearing.
  // This is a geometric/material contact test, not a load/stress calculation.
  for (const [column, y] of bottoms) {
    const m = earth.get(column % n, y - 1, Math.floor(column / n));
    if (![Material.Hardpan, Material.Limestone, Material.Sandstone, Material.Granite].includes(m))
      return { ok: false, reason: 'unsupported-bearing' };
  }
  const volume = VoxelVolume.fromSnapshot(earth.snapshot()), placedByMaterial: Record<number, number> = {};
  let additionalChanges = 0;
  for (const [index, material] of fill) {
    const x = index % n, y = Math.floor(index / (n * n)), z = Math.floor(index / n) % n;
    if (input.source.volume.get(x, y, z) === Material.Air) additionalChanges++;
    volume.set(x, y, z, material);
    placedByMaterial[material] = (placedByMaterial[material] ?? 0) + 1;
  }
  return { ok: true, cutWork: cut.work, placementWork, candidate: { ...base, kind: 'cellar-foundation-materials-v1', volume,
    changedCells: base.changedCells + additionalChanges,
    // Retain the shared terrain-boundary identity fields at their established
    // level; adding construction must not masquerade as an unrelated source.
    candidateKey: JSON.stringify({ ...JSON.parse(base.candidateKey), recipe: 'cellar-foundation-materials-v1', placements, floorTopM }),
    constructionMaterials: { placedByMaterial, placedVolumeM3: fill.size * step ** 3, contactColumns: bottoms.size, floorTopM } } };
}
