/**
 * Compose furnished underground homes into the existing excavated gallery.
 * Home dimensions are measured AFTER furnishing; neither the town reservation
 * nor a later rotation may shrink a home or discard a resident. Stable home
 * identities and named seed paths are retained. A retained-volume material
 * survey is required, but its success still cannot authorize habitation.
 *
 * This is new-generation proposal data only. Excavation meshes, physical
 * portals/utilities, source adoption and normal play/reload remain separate.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 04:30:31
 * Dependents: devtools/excavatedHome/ExcavatedVolumeReview.tsx, systems/world3d/excavatedHomeSites.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { childSeedPath } from '../seedPath';
import type { ExcavatedQuarterTurn } from './excavatedPlanFrame';
import { proposeExcavatedHome, type ExcavatedHomeInput, type ExcavatedHomeProposal, type ExcavatedHomeResult } from '../interior/excavatedHome';
import { proposeExcavatedSettlement, type ExcavatedSettlementInput, type ExcavatedSettlementProposal, type ExcavatedSettlementResult } from './excavatedSettlement';
import { surveyExcavatedSettlement, type ExcavatedGroundSource, type ExcavatedGroundSurveyResult } from './excavatedSettlementGround';

export interface InhabitedExcavatedInput extends Omit<ExcavatedSettlementInput, 'buildings'> {
  homes: readonly Omit<ExcavatedHomeInput, 'seedPath'>[];
  ground: ExcavatedGroundSource;
  planOriginM: readonly [number, number, number];
  planQuarterTurns?: ExcavatedQuarterTurn;
  maxVoxelVisits?: number;
}

export interface ExcavatedHomePlacement {
  buildingId: number;
  identityKey: string;
  spaceId: string;
  home: ExcavatedHomeProposal;
  /** Proper quarter-turn, never a reflection. Local home x/y -> town x/y. */
  frame: { originFt: { x: number; y: number; elevationFt: number }; xAxis: { x: number; y: number }; depthAxis: { x: number; y: number } };
}

export type InhabitedExcavatedResult =
  | { ok: true; proposal: { status: 'proposal'; settlement: ExcavatedSettlementProposal; homes: ExcavatedHomePlacement[];
    materialSurvey: Extract<ExcavatedGroundSurveyResult, { ok: true }>['survey'] } }
  | { ok: false; reason: 'home-refused'; buildingId: number; detail: Exclude<ExcavatedHomeResult, { ok: true }> }
  | { ok: false; reason: 'site-refused'; detail: Exclude<ExcavatedSettlementResult, { ok: true }> }
  | { ok: false; reason: 'ground-refused'; detail: Exclude<ExcavatedGroundSurveyResult, { ok: true }> };

/** Entire proposal succeeds or every supplied identity stays at its caller. */
export function proposeInhabitedExcavatedSettlement(input: InhabitedExcavatedInput): InhabitedExcavatedResult {
  const homes: ExcavatedHomeProposal[] = [];
  let passageWidthFt = input.passageWidthFt;
  let passageHeightFt = input.passageHeightFt;
  for (const request of [...input.homes].sort((a, b) => a.buildingId - b.buildingId)) {
    const result = proposeExcavatedHome({ ...request, seedPath: childSeedPath(input.seedPath, `building:${request.buildingId}`) });
    if (!result.ok) return { ok: false, reason: 'home-refused', buildingId: request.buildingId, detail: result };
    homes.push(result.proposal);
    const { plan } = result.proposal;
    const entry = plan.floors[0].doors.find(door => door.isEntry)!;
    // A door centered on one five-foot cell can be offset from a ten-foot
    // home's spine center. Widen the gallery branch to contain the COMPLETE
    // actual opening rather than pretending it is centered or shifting rooms.
    passageWidthFt = Math.max(passageWidthFt, 2 * Math.abs(entry.x - plan.widthFt / 2) + entry.clearWidthFt!);
    passageHeightFt = Math.max(passageHeightFt, Math.ceil((request.body.heightM + 0.3) / 0.3048 * 2) / 2);
  }
  const site = proposeExcavatedSettlement({ ...input, passageWidthFt, passageHeightFt, buildings: homes.map(home => ({
    buildingId: home.plan.buildingId, identityKey: home.plan.household!.homeId,
    // Gallery branches enter east/west; homes face min-y in their own frame.
    widthFt: home.plan.depthFt, depthFt: home.plan.widthFt, clearHeightFt: home.clearHeightFt,
  })) });
  if (!site.ok) return { ok: false, reason: 'site-refused', detail: site };
  const placements: ExcavatedHomePlacement[] = homes.map(home => {
    const binding = site.proposal.buildings.find(b => b.buildingId === home.plan.buildingId)!;
    const space = site.proposal.spaces.find(s => s.id === binding.spaceId)!;
    const opening = site.proposal.connections.find(c => c.to === space.id)!;
    const left = opening.opening.x > space.bounds.x;
    const frame: ExcavatedHomePlacement['frame'] = {
      originFt: { x: left ? space.bounds.x + space.bounds.width : space.bounds.x,
        y: left ? space.bounds.y : space.bounds.y + space.bounds.height, elevationFt: space.floorElevationFt },
      xAxis: { x: 0, y: left ? 1 : -1 }, depthAxis: { x: left ? -1 : 1, y: 0 },
    };
    const entry = home.plan.floors[0].doors.find(door => door.isEntry)!;
    opening.opening.y = frame.originFt.y + entry.x * frame.xAxis.y;
    opening.opening.widthFt = entry.clearWidthFt!;
    return { buildingId: binding.buildingId, identityKey: binding.identityKey, spaceId: space.id, home, frame };
  });
  const survey = surveyExcavatedSettlement({ proposal: site.proposal, ground: input.ground,
    planOriginM: input.planOriginM, planQuarterTurns: input.planQuarterTurns, maxVoxelVisits: input.maxVoxelVisits });
  if (!survey.ok) return { ok: false, reason: 'ground-refused', detail: survey };
  return { ok: true, proposal: { status: 'proposal', settlement: site.proposal, homes: placements, materialSurvey: survey.survey } };
}
