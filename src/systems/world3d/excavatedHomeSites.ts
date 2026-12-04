/**
 * Fit the existing canonical interior parts into a NEW excavation candidate.
 * No second furniture, door, inventory or walking engine lives here. The site
 * frame is the composer's proper quarter-turn; part elevations use the same
 * below-datum coordinates already supported by basement parts. Both render
 * and walking can therefore keep their existing heightfield-root transform
 * while the finished room stands at its actual underground elevation.
 *
 * The returned world is detached preparation, never a save migration or an
 * access grant. The caller must mount the matching cut terrain and suppress
 * its uncut heightfield AND legacy above-ground roof in that region before
 * native admission is possible. The prepared sites use their parts only.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 04:30:31
 * Dependents: devtools/excavatedHome/ExcavatedVolumeReview.tsx
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { groundSurfaceY } from '../worldforge/bridge/groundChunkLoader';
import { buildInteriorParts } from '../worldforge/bridge/interiorParts';
import { blueprintSiteOrigin } from '../worldforge/interior/blueprintTypes';
import { buildingPlanSignature } from '../worldforge/interior/buildingSource';
import { containerManifests } from '../worldforge/interior/manifests';
import { childSeedPath } from '../worldforge/seedPath';
import { metersFromFeet } from '../worldforge/units';
import type { InhabitedExcavatedResult } from '../worldforge/town/inhabitedExcavatedSettlement';
import type { ExcavatedVolumeCandidate } from '../worldforge/town/excavateSettlementVolume';
import { createExcavatedWalkingSurfaces, type ExcavatedLiveSource, type ExcavatedExteriorSource } from './excavatedWalkingSurfaces';
import { surveyExcavatedWorldEdits, type ExcavatedWorldEditInput } from './excavatedWorldConflicts';
import { excavatedPlanFrame, type ExcavatedQuarterTurn } from '../worldforge/town/excavatedPlanFrame';

type Proposal = Extract<InhabitedExcavatedResult, { ok: true }>['proposal'];
export interface ExcavatedHomeSiteInput {
  proposal: Proposal;
  candidate: ExcavatedVolumeCandidate;
  ground: GroundWorld;
  planOriginM: readonly [number, number, number];
  planQuarterTurns?: ExcavatedQuarterTurn;
  /** Caller-owned identities. Missing or already established sites refuse. */
  siteRefs: ReadonlyMap<number, { id: string; role: string }>;
  /** Complete receipt after cavity, these exact home parts and the local
   * heightfield replacement commit. A test probe's receipt is not admission. */
  mountedGeometryKey: () => string | undefined;
  /** Runtime callers must use the worker-returned editing owner. Missing or
   * mismatched source refuses support even if the home receipt still matches. */
  liveSource?: () => ExcavatedLiveSource | null | undefined;
  /** Same canonical heightfield and mounted deck owner outside the volume. */
  exteriorSource?: () => ExcavatedExteriorSource | null | undefined;
  /** Required when preparing into a populated world. The original volume and
   * mounted geometry are observations of that same world before the edit.
   * Empty detached design fixtures may remain explicitly unchecked. */
  worldEditSource?: Pick<ExcavatedWorldEditInput, 'original' | 'maxWork'> & { surfaces: ExcavatedWorldEditInput['world']['surfaces'] };
}

/** Throws on inconsistent preparation; never overwrites an established site. */
export function prepareExcavatedHomeSites(input: ExcavatedHomeSiteInput) {
  const { proposal, candidate, ground, planOriginM, siteRefs } = input;
  const key = JSON.parse(candidate.candidateKey);
  const quarterTurns = input.planQuarterTurns ?? 0, worldFrame = excavatedPlanFrame(planOriginM, quarterTurns);
  if (![...planOriginM].every(Number.isFinite) || proposal.homes.length === 0 || proposal.homes.length > 64 ||
      candidate.sourceKey !== proposal.materialSurvey.sourceKey || candidate.sourceRevision !== proposal.materialSurvey.revision ||
      key.source?.[0] !== candidate.sourceKey || key.source?.[1] !== candidate.sourceRevision ||
      JSON.stringify(key.planOriginM) !== JSON.stringify(planOriginM) || (key.planQuarterTurns ?? 0) !== quarterTurns ||
      (proposal.materialSurvey.planQuarterTurns ?? 0) !== quarterTurns ||
      JSON.stringify(key.spaces) !== JSON.stringify(proposal.settlement.spaces) ||
      JSON.stringify(key.entrance) !== JSON.stringify(proposal.settlement.entrance) ||
      JSON.stringify(key.connections) !== JSON.stringify(proposal.settlement.connections) ||
      JSON.stringify(key.buildings) !== JSON.stringify(proposal.settlement.buildings)) throw new Error('Excavated home/cavity source mismatch');
  const ids = new Set(ground.buildings.map(b => b.id));
  const populated = [ground.buildings, ground.props, ground.roads, ground.decks, ground.walls, ground.retainingWalls,
    ground.features, ground.hiddenSites, ground.dungeonEntrances].some(rows => (rows?.length ?? 0) > 0);
  if (populated && !input.worldEditSource) throw new Error('Excavated world-edit source required for existing property and routes');
  const worldEditSurvey = input.worldEditSource ? surveyExcavatedWorldEdits({
    original: input.worldEditSource.original, candidate, maxWork: input.worldEditSource.maxWork,
    world: { ground, sourceKey: candidate.sourceKey, revision: candidate.sourceRevision, surfaces: input.worldEditSource.surfaces },
  }) : undefined;
  if (worldEditSurvey && !worldEditSurvey.ok) throw new Error(`Excavated world edit refused: ${worldEditSurvey.reason}`);
  const sites = proposal.homes.map(placed => {
    const ref = siteRefs.get(placed.buildingId), id = ref?.id, { plan } = placed.home, { frame } = placed;
    if (!id || !ref?.role || ids.has(id)) throw new Error('Excavated site identity missing or already established');
    ids.add(id);
    const axes = [frame.xAxis.x, frame.xAxis.y, frame.depthAxis.x, frame.depthAxis.y];
    if (!axes.every(v => v === 0 || Math.abs(v) === 1) ||
        frame.xAxis.x ** 2 + frame.xAxis.y ** 2 !== 1 || frame.depthAxis.x ** 2 + frame.depthAxis.y ** 2 !== 1 ||
        frame.xAxis.x * frame.depthAxis.y - frame.xAxis.y * frame.depthAxis.x !== 1 ||
        !plan.household || plan.household.homeId !== placed.identityKey || plan.buildingId !== placed.buildingId ||
        plan.floors.length !== 1 || plan.floors[0].level !== 0 || plan.roof || plan.stairs.length) throw new Error('Unsupported excavated home frame or program');
    const worldPoint = (x: number, y: number) => {
      const p = worldFrame.point(frame.originFt.x + x * frame.xAxis.x + y * frame.depthAxis.x, 0,
        frame.originFt.y + x * frame.xAxis.y + y * frame.depthAxis.y);
      return { x: p[0], z: p[2] };
    };
    const origin = blueprintSiteOrigin(plan), center = worldPoint(origin.x, origin.y);
    const datum = groundSurfaceY(ground, center.x, center.z);
    const structuralBaseYM = planOriginM[1] + metersFromFeet(frame.originFt.elevationFt);
    if (![center.x, center.z, datum, structuralBaseYM].every(Number.isFinite)) throw new Error('Invalid excavated structural datum');
    const footprint: Array<[number, number]> = [[0, 0], [plan.widthFt, 0], [plan.widthFt, plan.depthFt], [0, plan.depthFt]];
    const binding = proposal.settlement.buildings.find(b => b.buildingId === placed.buildingId && b.identityKey === placed.identityKey && b.spaceId === placed.spaceId);
    const chamber = proposal.settlement.spaces.find(s => s.id === placed.spaceId && s.kind === 'chamber');
    const opening = proposal.settlement.connections.find(c => c.to === placed.spaceId)?.opening;
    const entry = plan.floors[0].doors.find(d => d.isEntry);
    const planPoint = (x: number, y: number) => [frame.originFt.x + x * frame.xAxis.x + y * frame.depthAxis.x,
      frame.originFt.y + x * frame.xAxis.y + y * frame.depthAxis.y];
    if (!binding || !chamber || !opening || !entry || frame.originFt.elevationFt !== chamber.floorElevationFt ||
        placed.home.clearHeightFt > chamber.clearHeightFt || placed.home.body.heightM > key.body.heightM ||
        placed.home.body.walkingWidthM > key.body.radiusM * 2 + 1e-7 ||
        footprint.some(([x, y]) => { const p = planPoint(x, y), b = chamber.bounds;
          return p[0] < b.x - 1e-7 || p[0] > b.x + b.width + 1e-7 || p[1] < b.y - 1e-7 || p[1] > b.y + b.height + 1e-7; }) ||
        Math.hypot(...planPoint(entry.x, entry.y).map((v, a) => v - [opening.x, opening.y][a])) > 1e-7 ||
        entry.clearWidthFt !== opening.widthFt) throw new Error('Excavated home does not match its chamber opening');
    const parts = buildInteriorParts({ id: placed.buildingId, footprint, role: ref.role, storeys: 1, household: plan.household },
      binding.seedPath, metersFromFeet(placed.home.clearHeightFt), [], plan)
      .map(part => ({ ...part, baseY: (part.baseY ?? 0) + structuralBaseYM - datum }));
    const building: GroundWorld['buildings'][number] = {
      id, xM: center.x, zM: center.z, cornersM: footprint.map(([x, y]) => worldPoint(x, y)),
      blueprintSignature: buildingPlanSignature(plan), heightM: metersFromFeet(placed.home.clearHeightFt), role: ref.role,
      roofPolicy: 'excavated-parts-only-v1',
      wallWidthM: metersFromFeet(plan.widthFt), wallDepthM: metersFromFeet(plan.depthFt), parts,
      interiorWidthFt: plan.widthFt, interiorDepthFt: plan.depthFt,
      frontDoorOffsetX: worldPoint(entry.x, entry.y).x - center.x,
      frontDoorOffsetZ: worldPoint(entry.x, entry.y).z - center.z,
    };
    // The initial goods use the same named stream as the production shelf
    // display. These are preparation data, never an overwrite of owned stock.
    const manifests = containerManifests(plan, plan.household, childSeedPath(binding.seedPath, `interior:${placed.buildingId}`));
    return { building, manifests, homeId: placed.identityKey, buildingId: placed.buildingId, structuralBaseYM, rootDatumYM: datum };
  });
  const geometryKey = JSON.stringify({ cavity: candidate.candidateKey, sites: sites.map(site => ({
    id: site.building.id, blueprint: site.building.blueprintSignature, rootDatumYM: site.rootDatumYM,
    xM: site.building.xM, zM: site.building.zM, cornersM: site.building.cornersM, roofPolicy: site.building.roofPolicy,
    structuralBaseYM: site.structuralBaseYM, parts: site.building.parts,
  })) });
  const exterior = input.exteriorSource ? () => {
    const source = input.exteriorSource?.();
    return source && source.ground.heights === ground.heights && source.ground.cols === ground.cols && source.ground.rows === ground.rows ? source : undefined;
  } : undefined;
  return {
    candidateKey: candidate.candidateKey,
    geometryKey,
    renderPolicy: 'excavated-parts-only-v1' as const,
    // A missing survey is visible to the eventual admission owner. Detached
    // empty-world preparation is not permission to bypass world admission.
    worldEditSurvey,
    world: { ...ground, buildings: [...ground.buildings, ...sites.map(site => site.building)] },
    sites,
    surfaces: createExcavatedWalkingSurfaces(candidate, () => input.mountedGeometryKey() === geometryKey ? candidate.candidateKey : undefined, input.liveSource, exterior),
  };
}
