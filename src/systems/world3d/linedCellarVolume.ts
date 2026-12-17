/** Prepare a detached earth cut around an ordinary furnished cellar, in its
 * actual building frame. It reuses canonical material volumes and shared
 * excavation readers; it never relabels soil as an unlined rock gallery.
 *
 * The supplied world, blueprint, parts and source remain unchanged. Existing
 * slabs/walls/stairs reserve the intended lining, but this cut is not a lining
 * strength, footing, drainage, conflict, mounted-source or save admission.
 * Fresh construction must stage it before inserting the new structure. The
 * generic retained-world conflict owner still protects its entire footprint.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 14:43:15
 * Dependents: systems/world3d/cellarFoundationMaterials.ts, systems/world3d/excavatedWorldConflicts.ts, systems/world3d/freshCellarGround.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { siteOrientationFromQuad, sitePartScenePosition } from '../worldforge/bridge/sitePartTransform';
import { blueprintSiteOrigin, type BlueprintPlan } from '../worldforge/interior/blueprintTypes';
import { buildingPlanSignature } from '../worldforge/interior/buildingSource';
import { requireCellarConstruction } from '../worldforge/interior/cellarConstruction';
import type { ExcavatedGroundSource } from '../worldforge/town/excavatedSettlementGround';
import type { ExcavatedCavityGeometry } from '../worldforge/town/excavateSettlementVolume';
import { Material, VoxelVolume } from '../worldforge/terrain/voxelVolume';
import { footprintDistance, type FootprintPoint } from '../worldforge/props/propFootprint';
import { checkCanonicalExcavatedGround } from './excavatedGroundObservation';
import { groundSurfaceYM } from './groundSurfaceYM';

export interface LinedCellarCandidate extends ExcavatedCavityGeometry {
  kind: 'lined-cellar-excavation-v1';
  buildingId: string;
  blueprintSignature: string;
  /** Exact supplied parts, including existing lining/slabs and furnishings.
   * No ownership, room access or carried/stored item is changed by the cut. */
  constructionKey: string;
}
export interface LinedCellarVolumeInput {
  world: GroundWorld;
  source: ExcavatedGroundSource;
  buildingId: string;
  plan: BlueprintPlan;
  /** New construction can describe a building before insertion. Its ID must
   * be absent from this world; this never exempts an established footprint. */
  prospectiveBuilding?: GroundWorld['buildings'][number];
  maxWork?: number;
  maxCutVoxels?: number;
}
export type LinedCellarVolumeResult = { ok: true; candidate: LinedCellarCandidate; work: number } |
  { ok: false; reason: 'invalid-input' | 'source-mismatch' | 'unsupported-cellar' | 'outside-volume' | 'unsuitable-material' | 'budget-exceeded' };

/** Remove whole intersecting voxels conservatively. A rotated cut follows
 * individual floor/shaft polygons rather than clearing the site's broad AABB.
 * The actual slab supplies the precise walking height after voxel rounding. */
export function prepareLinedCellarVolume(input: LinedCellarVolumeInput): LinedCellarVolumeResult {
  const { world, source, plan } = input, budget = input.maxWork ?? 2_000_000, cutBudget = input.maxCutVoxels ?? 250_000;
  const step = source.cellM, n = source.volume.cells, ny = source.volume.cellsY;
  if (![budget, cutBudget, n, ny].every(Number.isSafeInteger) || budget < 1 || cutBudget < 1 || n < 8 || ny < 8 ||
      ![step, ...source.originM].every(Number.isFinite) || step <= 0 || step > 0.5 || source.cellHM !== step)
    return { ok: false, reason: 'invalid-input' };
  const cells = n * n * ny;
  if (!Number.isSafeInteger(cells) || cells > budget) return { ok: false, reason: 'budget-exceeded' };
  const observed = checkCanonicalExcavatedGround(source, world, budget - cells);
  if (observed.state === 'budget-exceeded') return { ok: false, reason: 'budget-exceeded' };
  if (observed.state !== 'current') return { ok: false, reason: 'source-mismatch' };
  if (input.prospectiveBuilding && (input.prospectiveBuilding.id !== input.buildingId || world.buildings.some(b => b.id === input.buildingId)))
    return { ok: false, reason: 'source-mismatch' };
  const building = input.prospectiveBuilding ?? world.buildings.find(b => b.id === input.buildingId), cellar = plan.floors.find(f => f.level === -1);
  if (!building || building.blueprintSignature !== buildingPlanSignature(plan)) return { ok: false, reason: 'source-mismatch' };
  const stairs = plan.stairs.filter(s => s.fromLevel === -1);
  if (!cellar || plan.floors.some(f => f.level < -1) || !plan.floors.some(f => f.level === 0) || !stairs.length ||
      stairs.some(s => s.layout?.kind !== 'return' || !s.layout.shaftCells.length ||
        s.layout.shaftCells.some(c => !Number.isSafeInteger(c.cx) || !Number.isSafeInteger(c.cy))))
    return { ok: false, reason: 'unsupported-cellar' };
  const floors = building.parts.filter(p => p.walkSurface === 'floor'), levels = plan.floors.map(f => f.level).sort((a, b) => a - b);
  const tops = [...new Set(floors.map(p => (p.baseY ?? 0) + p.h))].sort((a, b) => a - b);
  if (tops.length !== levels.length || !tops.every(Number.isFinite)) return { ok: false, reason: 'unsupported-cellar' };
  const datum = (building.waterfront?.baseY ?? groundSurfaceYM(world, building.xM, building.zM)), relativeTop = tops[levels.indexOf(-1)];
  const orientation = siteOrientationFromQuad(building.cornersM), frame = { ...orientation, groupX: building.xM, groupZ: building.zM, surfaceY: datum };
  if (![datum, frame.rotationY, frame.doorZSign, building.xM, building.zM].every(Number.isFinite)) return { ok: false, reason: 'invalid-input' };
  const origin = blueprintSiteOrigin(plan), polygons: FootprintPoint[][] = [];
  const addRect = (x0: number, z0: number, x1: number, z1: number) => polygons.push(
    [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => {
      const p = sitePartScenePosition({ x, z, h: 0 }, frame); return { x: p.x, z: p.z };
    }));
  // Explicit mineral construction needs room below the old slab too. Keep
  // these trenches bounded by actual footing/bedding boxes; clearing an entire
  // lower floor would unnecessarily remove the retained bearing ground.
  // The result is still an empty cut: it does not pack gravel or install stone.
  const trenches: { polygon: FootprintPoint[]; bottomM: number; topM: number }[] = [];
  if (plan.cellarConstruction) {
    try { requireCellarConstruction(plan); } catch { return { ok: false, reason: 'source-mismatch' }; }
    for (const p of building.parts) if (p.cellarRole === 'footing' || p.cellarRole === 'bedding') {
      if (![p.x, p.z, p.w, p.d, p.h, p.baseY].every(v => typeof v === 'number' && Number.isFinite(v)) ||
          p.w <= 0 || p.d <= 0 || p.h <= 0 || p.baseY! >= 0)
        return { ok: false, reason: 'invalid-input' };
      addRect(p.x - p.w / 2, p.z - p.d / 2, p.x + p.w / 2, p.z + p.d / 2);
      trenches.push({ polygon: polygons.pop()!, bottomM: datum + p.baseY!, topM: datum + p.baseY! + p.h });
    }
    if (!trenches.some(t => t.topM > t.bottomM) ||
        !building.parts.some(p => p.cellarRole === 'footing') || !building.parts.some(p => p.cellarRole === 'bedding'))
      return { ok: false, reason: 'unsupported-cellar' };
  }
  // Actual cellar plates and wall footprints also reserve lining thickness.
  // Furnishings must not enlarge the earth cut merely by standing outside it.
  for (const p of building.parts) if ((p.baseY ?? 0) < 0 && !p.furnishing && !p.door &&
      (p.walkSurface === 'floor' && Math.abs((p.baseY ?? 0) + p.h - relativeTop) < 1e-7 || p.tag === 'exterior' || p.tag === 'cellar-seal')) {
    if (![p.x, p.z, p.w, p.d, p.h].every(Number.isFinite) || p.w <= 0 || p.d <= 0 || p.h <= 0)
      return { ok: false, reason: 'invalid-input' };
    addRect(p.x - p.w / 2, p.z - p.d / 2, p.x + p.w / 2, p.z + p.d / 2);
  }
  for (const stair of stairs) for (const c of stair.layout!.shaftCells) {
    addRect((c.cx * 5 - origin.x) * .3048, (c.cy * 5 - origin.y) * .3048,
      ((c.cx + 1) * 5 - origin.x) * .3048, ((c.cy + 1) * 5 - origin.y) * .3048);
  }
  if (!polygons.length) return { ok: false, reason: 'unsupported-cellar' };
  const minX = source.originM[0], minZ = source.originM[2], maxX = minX + n * step, maxZ = minZ + n * step;
  // Keep a complete unchanged boundary ring for the existing mesh/heightfield
  // seam owner. Clipped lining or a cut at the volume edge must refuse.
  if ([...polygons, ...trenches.map(t => t.polygon)].some(p => p.some(q => q.x <= minX + step || q.x >= maxX - step || q.z <= minZ + step || q.z >= maxZ - step)))
    return { ok: false, reason: 'outside-volume' };
  const floor = Math.floor((datum + relativeTop - source.originM[1]) / step);
  if (floor < 1 || floor >= ny - 1) return { ok: false, reason: 'outside-volume' };
  if (trenches.some(t => t.bottomM < source.originM[1] + step || t.topM > source.originM[1] + (ny - 1) * step))
    return { ok: false, reason: 'outside-volume' };
  // Bedding follows its slab footprint and footings already occur in the
  // retaining-wall envelope. Query each identical horizontal polygon once,
  // while preserving separate vertical trench intervals. The bounded work
  // charge counts these expensive polygon/voxel tests, not duplicate labels.
  const keyedRooms = polygons.map(p => ({ key: JSON.stringify(p), polygon: p }));
  const keyedTrenches = trenches.map(t => ({ ...t, key: JSON.stringify(t.polygon) }));
  const footprints = new Map([...keyedRooms, ...keyedTrenches].map(p => [p.key, p.polygon]));
  const work = observed.work + cells + n * n * footprints.size;
  if (!Number.isSafeInteger(work) || work > budget) return { ok: false, reason: 'budget-exceeded' };
  const cut: number[] = [], removedByMaterial: Record<number, number> = {};
  for (let z = 1; z < n - 1; z++) for (let x = 1; x < n - 1; x++) {
    const x0 = minX + x * step, z0 = minZ + z * step;
    const voxel = [{ x: x0, z: z0 }, { x: x0 + step, z: z0 }, { x: x0 + step, z: z0 + step }, { x: x0, z: z0 + step }];
    const touches = new Map<string, boolean>();
    const intersects = (p: { key: string; polygon: FootprintPoint[] }) => {
      if (!touches.has(p.key)) touches.set(p.key, footprintDistance(voxel, p.polygon) <= 1e-8);
      return touches.get(p.key)!;
    };
    const roomColumn = keyedRooms.some(intersects);
    const localTrenches = keyedTrenches.filter(intersects);
    if (!roomColumn && !localTrenches.length) continue;
    const bottom = Math.min(roomColumn ? floor : ny, ...localTrenches.map(t => Math.floor((t.bottomM - source.originM[1]) / step)));
    for (let y = bottom; y < ny; y++) {
      const y0 = source.originM[1] + y * step;
      if (!(roomColumn && y >= floor) && !localTrenches.some(t => y0 < t.topM && y0 + step > t.bottomM)) continue;
      const m = source.volume.get(x, y, z);
      if (m === Material.Air) continue;
      if (m === Material.Water || m === Material.Ice || m === Material.Snow || m === Material.Peat || m === Material.Permafrost || m === Material.TestPan ||
          m === Material.StoneMasonry || m === Material.BrickMasonry || m === Material.PackedGravel)
        return { ok: false, reason: 'unsuitable-material' };
      cut.push((y * n + z) * n + x);
      if (cut.length > cutBudget) return { ok: false, reason: 'budget-exceeded' };
      removedByMaterial[m] = (removedByMaterial[m] ?? 0) + 1;
    }
  }
  // No mutation until every selected voxel/material and cut budget passed.
  const volume = VoxelVolume.fromSnapshot(source.volume.snapshot());
  for (const index of cut) volume.set(index % n, Math.floor(index / (n * n)), Math.floor(index / n) % n, Material.Air);
  const blueprintSignature = buildingPlanSignature(plan), constructionKey = JSON.stringify({ id: building.id, blueprintSignature,
    frame, parts: building.parts });
  return { ok: true, work, candidate: { kind: 'lined-cellar-excavation-v1', buildingId: building.id, blueprintSignature, constructionKey,
    sourceKey: source.sourceKey, sourceRevision: source.revision,
    candidateKey: JSON.stringify({ source: [source.sourceKey, source.revision], origin: source.originM, step, recipe: 'lined-cellar-excavation-v1', constructionKey }),
    volume, originM: [...source.originM] as [number, number, number], cellM: step,
    changedCells: cut.length, removedByMaterial, removedVolumeM3: cut.length * step ** 3 } };
}
