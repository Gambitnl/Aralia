/**
 * Survey the actual material volume around a proposed underground settlement.
 * A rectangular rock envelope alone cannot establish that a chamber is buried
 * in rock: it could contain a river, an existing cavity or loose soil.
 *
 * This reads Aralia's existing VoxelVolume without excavating it. It checks
 * every voxel touched by each cavity and its requested surrounding margin,
 * rather than interpolating a few heightfield samples across unseen ground.
 * Only the three existing rock substances qualify for this unlined strategy.
 * Burrows in soil will need their own lining/support strategy.
 *
 * A passing survey is NOT structural, drainage, portal, ventilation or gameplay
 * admission. The entrance still needs a deliberate opening and surface route.
 * This is an immediate observation of the supplied source revision, not a
 * saved certificate that remains valid after the terrain changes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 04:30:31
 * Dependents: systems/world3d/excavatedGroundObservation.ts, systems/world3d/excavatedWorldConflicts.ts, systems/worldforge/town/excavateSettlementVolume.ts, systems/worldforge/town/inhabitedExcavatedSettlement.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BubbleFill } from '../terrain/groundVolumeFromWorld';
import { Material } from '../terrain/voxelVolume';
import { excavatedPlanFrame, isExcavatedQuarterTurn, type ExcavatedQuarterTurn } from './excavatedPlanFrame';
import type { ExcavatedSettlementProposal } from './excavatedSettlement';

export interface ExcavatedGroundSource extends Pick<BubbleFill, 'volume' | 'originM' | 'cellM' | 'cellHM'> {
  sourceKey: string;
  /** The caller must bind this to its retained volume epoch, not atlas age. */
  revision: string;
}

export interface ExcavatedGroundSurveyInput {
  proposal: ExcavatedSettlementProposal;
  ground: ExcavatedGroundSource;
  /** World-meter origin; optional proper quarter-turn maps plan x/y into X/Z.
   * Elevation feet always map to world Y. */
  planOriginM: readonly [number, number, number];
  planQuarterTurns?: ExcavatedQuarterTurn;
  /** Total voxel visits, including overlap. Refusal never becomes sparse sampling. */
  maxVoxelVisits?: number;
}

type CellBox = { lo: number[]; hi: number[] };
export type ExcavatedGroundSurveyResult =
  | { ok: true; survey: {
    kind: 'excavated-material-survey-v1'; sourceKey: string; revision: string; planQuarterTurns?: ExcavatedQuarterTurn;
    voxelVisits: number; uniqueVoxels: number; rockVoxels: Record<number, number>;
  } }
  | { ok: false; reason: 'invalid-input' | 'source-mismatch' | 'outside-volume' | 'budget-exceeded' }
  | { ok: false; reason: 'unsuitable-material'; cell: readonly [number, number, number]; material: Material };

/** Read-only and all-or-nothing. No terrain, identities or save data are changed. */
export function surveyExcavatedSettlement(input: ExcavatedGroundSurveyInput): ExcavatedGroundSurveyResult {
  const { proposal, ground, planOriginM } = input;
  const budget = input.maxVoxelVisits ?? 250_000;
  const quarterTurns = input.planQuarterTurns ?? 0;
  if (!isExcavatedQuarterTurn(quarterTurns) || !ground.sourceKey || !ground.revision || !proposal.spaces.length || proposal.spaces.length > 2048 ||
      !Number.isSafeInteger(budget) || budget <= 0 ||
      ![...planOriginM, ...ground.originM, ground.cellM, ground.cellHM, proposal.rockMarginFt].every(Number.isFinite) ||
      ground.cellM <= 0 || ground.cellHM <= 0 || proposal.rockMarginFt <= 0) {
    return { ok: false, reason: 'invalid-input' };
  }
  if (proposal.siteSourceKey !== ground.sourceKey) return { ok: false, reason: 'source-mismatch' };
  const frame = excavatedPlanFrame(planOriginM, quarterTurns);
  const steps = [ground.cellM, ground.cellHM, ground.cellM];
  const limits = [ground.volume.cells, ground.volume.cellsY, ground.volume.cells];
  const margin = proposal.rockMarginFt;
  const boxes: CellBox[] = [];
  let visits = 0;
  for (const space of proposal.spaces) {
    const b = space.bounds;
    if (![b.x, b.y, b.width, b.height, space.floorElevationFt, space.clearHeightFt].every(Number.isFinite) ||
        b.width <= 0 || b.height <= 0 || space.clearHeightFt <= 0 || space.kind === 'platform') {
      return { ok: false, reason: 'invalid-input' };
    }
    const offsets = frame.offsetBoundsFeet([b.x - margin, space.floorElevationFt - margin, b.y - margin],
      [b.x + b.width + margin, space.floorElevationFt + space.clearHeightFt + margin, b.y + b.height + margin]);
    const lower = offsets.min, upper = offsets.max;
    // Include every voxel whose volume intersects the requested shell. A tiny
    // sliver of water or air at an unsnapped boundary must not be rounded away.
    const bound = (v: number, axis: number, upperBound: boolean): number => {
      const step = steps[axis];
      const local = v;
      const at = ((planOriginM[axis] - ground.originM[axis]) + local) / step;
      const error = 32 * Number.EPSILON * Math.max(1, Math.abs(planOriginM[axis] / step),
        Math.abs(ground.originM[axis] / step), Math.abs(local / step));
      // A translated voxel plane can land a few floating-point units either
      // side of its integer. Include BOTH touching voxels in that uncertainty
      // band; snapping inward could hide a thin unsupported roof or wet seam.
      if (!Number.isFinite(error) || error >= 0.25) return NaN;
      const plane = Math.round(at);
      if (Math.abs(at - plane) <= error) return plane + (upperBound ? 1 : -1);
      return upperBound ? Math.ceil(at) : Math.floor(at);
    };
    const lo = lower.map((v, axis) => bound(v, axis, false));
    const hi = upper.map((v, axis) => bound(v, axis, true));
    if (![...lo, ...hi].every(Number.isSafeInteger)) return { ok: false, reason: 'invalid-input' };
    if (lo.some(v => v < 0) || hi.some((v, axis) => v > limits[axis])) return { ok: false, reason: 'outside-volume' };
    visits += hi.reduce((count, v, axis) => count * (v - lo[axis]), 1);
    if (!Number.isSafeInteger(visits) || visits > budget) return { ok: false, reason: 'budget-exceeded' };
    boxes.push({ lo, hi });
  }
  const seen = new Set<number>();
  const rockVoxels: Record<number, number> = {};
  for (const { lo, hi } of boxes) {
    for (let y = lo[1]; y < hi[1]; y++) for (let z = lo[2]; z < hi[2]; z++) for (let x = lo[0]; x < hi[0]; x++) {
      const key = (y * ground.volume.cells + z) * ground.volume.cells + x;
      if (seen.has(key)) continue;
      seen.add(key);
      const material = ground.volume.get(x, y, z);
      if (material !== Material.Limestone && material !== Material.Sandstone && material !== Material.Granite) {
        return { ok: false, reason: 'unsuitable-material', cell: [x, y, z], material };
      }
      rockVoxels[material] = (rockVoxels[material] ?? 0) + 1;
    }
  }
  return { ok: true, survey: { kind: 'excavated-material-survey-v1', sourceKey: ground.sourceKey,
    revision: ground.revision, ...(quarterTurns ? { planQuarterTurns: quarterTurns } : {}), voxelVisits: visits, uniqueVoxels: seen.size, rockVoxels } };
}
