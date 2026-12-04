/**
 * Cut a NEW, separately owned volume from a surveyed settlement proposal.
 * The supplied ground remains byte-identical. This is preparation for a new
 * source, never an edit or migration of an accepted campaign's terrain.
 *
 * Reuse the terrain volume, open-column spans and capsule collision owners.
 * Internal cavities must pass the original strict rock survey. A straight,
 * level access tunnel can then meet a supported outdoor column: only air
 * connected to the top of that retained column is allowed outside the rock.
 * Hidden cavities, water, missing floors and unknown coverage refuse.
 *
 * This cuts rough gallery/chamber shells. Blueprint partitions, doors, props,
 * utilities, stability, world admission and persistence remain separate; a
 * collision-probe route is not normal gameplay or permission to inhabit it.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 12:43:13
 * Dependents: components/World3D/preparedExcavatedBubble.ts, devtools/excavatedHome/ExcavatedVolumeReview.tsx, systems/world3d/excavatedHomeSites.ts, systems/world3d/excavatedTerrainBoundary.ts, systems/world3d/excavatedWalkingSurfaces.ts, systems/world3d/excavatedWorldConflicts.ts, systems/world3d/linedCellarVolume.ts
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { metersFromFeet } from '../units';
import { Material, VoxelVolume } from '../terrain/voxelVolume';
import { columnSpans } from '../terrain/volumeSurface';
import { capsuleOverlaps, moveCapsule, type CapsuleBody } from '../terrain/voxelCollide';
import type { ExcavatedSettlementProposal } from './excavatedSettlement';
import { surveyExcavatedSettlement, type ExcavatedGroundSource, type ExcavatedGroundSurveyResult } from './excavatedSettlementGround';
import { excavatedPlanFrame, isExcavatedQuarterTurn, type ExcavatedQuarterTurn } from './excavatedPlanFrame';

export interface ExcavationVolumeInput {
  proposal: ExcavatedSettlementProposal;
  ground: ExcavatedGroundSource;
  planOriginM: readonly [number, number, number];
  planQuarterTurns?: ExcavatedQuarterTurn;
  /** Feet of the body at the supported outdoor end of a level approach. */
  outsideFootM: readonly [number, number, number];
  body: CapsuleBody;
  maxVolumeCells?: number;
  maxVoxelVisits?: number;
  maxCutVoxels?: number;
}

/** Shared detached geometry for terrain, collision and conflict readers.
 * This contract carries no rock survey or construction/admission approval.
 * A lined cellar and an unlined rock gallery keep distinct preparation rules. */
export interface ExcavatedCavityGeometry {
  sourceKey: string;
  sourceRevision: string;
  /** Exact geometry/configuration binding, not a cryptographic certificate. */
  candidateKey: string;
  volume: VoxelVolume;
  originM: readonly [number, number, number];
  cellM: number;
  changedCells: number;
  removedByMaterial: Record<number, number>;
  removedVolumeM3: number;
}

export interface ExcavatedVolumeCandidate extends ExcavatedCavityGeometry {
  kind: 'excavated-cavity-candidate-v1';
  approach: { outsideFootM: readonly [number, number, number]; insideFootM: readonly [number, number, number] };
  /** Rough-shell capsule checks only: no doors, furnishings or access grant. */
  chamberRoutes: Array<{ buildingId: number; pointsM: Array<readonly [number, number, number]> }>;
  materialSurvey: Extract<ExcavatedGroundSurveyResult, { ok: true }>['survey'];
}

export type ExcavationVolumeResult =
  | { ok: true; candidate: ExcavatedVolumeCandidate }
  | { ok: false; reason: 'invalid-input' | 'budget-exceeded' | 'outside-volume' | 'unaligned-floor' | 'unsupported-approach' | 'unsuitable-approach-material' | 'blocked-entrance-probe' | 'blocked-chamber-probe' }
  | { ok: false; reason: 'interior-survey-refused'; detail: Exclude<ExcavatedGroundSurveyResult, { ok: true }> };

type Box = { min: number[]; max: number[] };
const rock = (m: Material) => m === Material.Granite || m === Material.Limestone || m === Material.Sandstone;

/** No writes occur until all source/material/budget checks have succeeded. */
export function excavateSettlementVolume(input: ExcavationVolumeInput): ExcavationVolumeResult {
  const { ground, proposal, body, planOriginM, outsideFootM } = input;
  const volumeCells = ground.volume.cells * ground.volume.cells * ground.volume.cellsY;
  const volumeBudget = input.maxVolumeCells ?? 2_000_000;
  const visitBudget = input.maxVoxelVisits ?? 500_000;
  const cutBudget = input.maxCutVoxels ?? 250_000;
  const entrance = proposal.spaces.find(s => s.id === proposal.entranceSpaceId);
  const quarterTurns = input.planQuarterTurns ?? 0;
  if (!isExcavatedQuarterTurn(quarterTurns) || !entrance || entrance.kind !== 'passage' || ![...planOriginM, ...outsideFootM, body.radiusM, body.heightM].every(Number.isFinite) ||
      body.radiusM <= 0 || body.heightM < 2 * body.radiusM || ground.cellHM !== ground.cellM ||
      ![volumeBudget, visitBudget, cutBudget].every(v => Number.isSafeInteger(v) && v > 0)) return { ok: false, reason: 'invalid-input' };
  if (volumeCells > volumeBudget) return { ok: false, reason: 'budget-exceeded' };
  const survey = surveyExcavatedSettlement({ proposal, ground, planOriginM, planQuarterTurns: quarterTurns, maxVoxelVisits: visitBudget });
  if (!survey.ok) return { ok: false, reason: 'interior-survey-refused', detail: survey };
  const step = ground.cellM;
  const frame = excavatedPlanFrame(planOriginM, quarterTurns), point = frame.point;
  const entry = point(proposal.entrance.x, proposal.entrance.elevationFt, proposal.entrance.y);
  const floorIndex = (entry[1] - ground.originM[1]) / step;
  if (Math.abs(floorIndex - Math.round(floorIndex)) > 1e-7 || proposal.spaces.some(s => Math.abs(point(0, s.floorElevationFt, 0)[1] - entry[1]) > 1e-7)) {
    return { ok: false, reason: 'unaligned-floor' };
  }
  const width = metersFromFeet(entrance.bounds.width), height = metersFromFeet(entrance.clearHeightFt);
  const outside = frame.inverseMeters(outsideFootM), entranceX = metersFromFeet(proposal.entrance.x), entranceZ = metersFromFeet(proposal.entrance.y);
  if (width < body.radiusM * 2 || height < body.heightM + 0.3 || Math.abs(outside[0] - entranceX) > 1e-7 ||
      Math.abs(outsideFootM[1] - entry[1]) > 1e-7 || outside[2] > entranceZ - body.radiusM - step || entranceZ - outside[2] > 30) {
    return { ok: false, reason: 'unsupported-approach' };
  }
  const limits = [ground.volume.cells, ground.volume.cellsY, ground.volume.cells];
  const boxes: Box[] = [];
  const cellBox = (min: readonly number[], max: readonly number[], keepFloor = false): Box => ({
    min: min.map((v, a) => a === 1 && keepFloor ? Math.round((v - ground.originM[a]) / step) : Math.floor((v - ground.originM[a]) / step)),
    max: max.map((v, a) => Math.ceil((v - ground.originM[a]) / step)),
  });
  const within = (box: Box) => [...box.min, ...box.max].every(Number.isSafeInteger) && box.min.every(v => v >= 0) && box.max.every((v, a) => v <= limits[a]);
  for (const space of proposal.spaces) {
    const b = space.bounds;
    const world = frame.boundsFeet([b.x, space.floorElevationFt, b.y], [b.x + b.width, space.floorElevationFt + space.clearHeightFt, b.y + b.height]);
    const box = cellBox(world.min, world.max, true);
    if (!within(box)) return { ok: false, reason: 'outside-volume' };
    boxes.push(box);
  }
  const approachWorld = frame.boundsMeters([entranceX - width / 2, metersFromFeet(proposal.entrance.elevationFt), outside[2] - body.radiusM - step],
    [entranceX + width / 2, metersFromFeet(proposal.entrance.elevationFt) + height, entranceZ + step]);
  // Keep the existing zero-turn arithmetic and cut planes exactly. Rotated
  // approaches use the same ordered world bounds, never negative box extents.
  const approachMin = quarterTurns ? approachWorld.min : [entry[0] - width / 2, entry[1], outsideFootM[2] - body.radiusM - step];
  const approachMax = quarterTurns ? approachWorld.max : [entry[0] + width / 2, entry[1] + height, entry[2] + step];
  const approach = cellBox(approachMin, approachMax, true);
  const margin = metersFromFeet(proposal.rockMarginFt);
  const shell = cellBox(approachMin.map(v => v - margin), approachMax.map(v => v + margin));
  if (!within(shell)) return { ok: false, reason: 'outside-volume' };
  const count = (box: Box) => box.max.reduce((total, v, a) => total * (v - box.min[a]), 1);
  const visits = survey.survey.voxelVisits + count(shell) + boxes.reduce((total, b) => total + count(b), 0) + count(approach);
  if (!Number.isSafeInteger(visits) || visits > visitBudget) return { ok: false, reason: 'budget-exceeded' };
  const outdoor = new Map<number, boolean>();
  const isOutdoor = (x: number, z: number) => {
    const key = z * ground.volume.cells + x;
    // Original dry hardpan/gravel can support an unchanged outdoor stance.
    // Neither is accepted as an unlined cave roof or newly exposed wall;
    // source stability and the full body contact check remain separate gates.
    if (!outdoor.has(key)) outdoor.set(key, columnSpans(ground, x, z).some(s => s.ceilY === Infinity && Math.abs(s.floorY - entry[1]) < 1e-7 &&
      (rock(s.floorMaterial) || s.floorMaterial === Material.Hardpan || s.floorMaterial === Material.Gravel)));
    return outdoor.get(key)!;
  };
  const ox = Math.floor((outsideFootM[0] - ground.originM[0]) / step), oz = Math.floor((outsideFootM[2] - ground.originM[2]) / step);
  if (!isOutdoor(ox, oz) || capsuleOverlaps(ground, outsideFootM, body)) return { ok: false, reason: 'unsupported-approach' };
  for (let y = shell.min[1]; y < shell.max[1]; y++) for (let z = shell.min[2]; z < shell.max[2]; z++) for (let x = shell.min[0]; x < shell.max[0]; x++) {
    const material = ground.volume.get(x, y, z);
    if (rock(material)) continue;
    if ((material === Material.Hardpan || material === Material.Gravel) && y < Math.round(floorIndex) && isOutdoor(x, z)) continue;
    if (material === Material.Air && y >= Math.round(floorIndex) && isOutdoor(x, z)) continue;
    return { ok: false, reason: 'unsuitable-approach-material' };
  }
  boxes.push(approach);
  const cut = new Set<number>();
  const n = ground.volume.cells;
  for (const box of boxes) for (let y = box.min[1]; y < box.max[1]; y++) for (let z = box.min[2]; z < box.max[2]; z++) for (let x = box.min[0]; x < box.max[0]; x++) {
    cut.add((y * n + z) * n + x);
    if (cut.size > cutBudget) return { ok: false, reason: 'budget-exceeded' };
  }
  // A detached candidate owns this snapshot and all later edits. The original
  // volume is not handed to a second live editor or changed behind saved feet.
  const volume = VoxelVolume.fromSnapshot(ground.volume.snapshot());
  const removedByMaterial: Record<number, number> = {};
  let changedCells = 0;
  for (const key of cut) {
    const x = key % n, z = Math.floor(key / n) % n, y = Math.floor(key / (n * n));
    const material = volume.get(x, y, z);
    if (material === Material.Air) continue;
    removedByMaterial[material] = (removedByMaterial[material] ?? 0) + 1;
    volume.set(x, y, z, Material.Air); changedCells++;
  }
  const inward = frame.offsetMeters(0, 0, body.radiusM + step);
  const insideFootM = entry.map((v, a) => v + inward[a]) as [number, number, number];
  const target = { ...ground, volume };
  const probe = moveCapsule(target, outsideFootM, body, insideFootM.map((v, a) => v - outsideFootM[a]) as [number, number, number], { stepHeightM: 0.22 });
  if (probe.blocked || Math.hypot(...probe.positionM.map((v, i) => v - insideFootM[i])) > 1e-7) return { ok: false, reason: 'blocked-entrance-probe' };
  const chamberRoutes: ExcavatedVolumeCandidate['chamberRoutes'] = [];
  for (const binding of proposal.buildings) {
    const chamber = proposal.spaces.find(s => s.id === binding.spaceId && s.kind === 'chamber');
    const connection = proposal.connections.find(c => c.to === binding.spaceId && c.traversal === 'walk');
    const branch = proposal.spaces.find(s => s.id === connection?.from && s.kind === 'passage');
    if (!chamber || !branch || !proposal.connections.some(c => c.from === entrance.id && c.to === branch.id && c.traversal === 'walk')) {
      return { ok: false, reason: 'blocked-chamber-probe' };
    }
    // Follow the spine and branch before turning into the chamber. A direct
    // diagonal from the entrance could cut through retained separating rock.
    const midZ = branch.bounds.y + branch.bounds.height / 2;
    const midX = chamber.bounds.x + chamber.bounds.width / 2;
    const pointsM = [insideFootM,
      point(proposal.entrance.x, chamber.floorElevationFt, midZ),
      point(midX, chamber.floorElevationFt, midZ),
      point(midX, chamber.floorElevationFt, chamber.bounds.y + chamber.bounds.height / 2),
    ] as Array<readonly [number, number, number]>;
    for (let i = 1; i < pointsM.length; i++) {
      const from = pointsM[i - 1], to = pointsM[i];
      const moved = moveCapsule(target, from, body, to.map((v, a) => v - from[a]) as [number, number, number], { stepHeightM: 0.22 });
      if (moved.blocked || Math.hypot(...moved.positionM.map((v, a) => v - to[a])) > 1e-7) return { ok: false, reason: 'blocked-chamber-probe' };
    }
    chamberRoutes.push({ buildingId: binding.buildingId, pointsM });
  }
  return { ok: true, candidate: {
    kind: 'excavated-cavity-candidate-v1', sourceKey: ground.sourceKey, sourceRevision: ground.revision,
    candidateKey: JSON.stringify({ source: [ground.sourceKey, ground.revision], origin: ground.originM, planOriginM, ...(quarterTurns ? { planQuarterTurns: quarterTurns } : {}), step,
      spaces: proposal.spaces, entrance: proposal.entrance, connections: proposal.connections, buildings: proposal.buildings, outsideFootM, body }),
    volume, originM: [...ground.originM], cellM: step, changedCells, removedByMaterial,
    removedVolumeM3: changedCells * step ** 3, approach: { outsideFootM: [...outsideFootM], insideFootM }, chamberRoutes, materialSurvey: survey.survey,
  } };
}
