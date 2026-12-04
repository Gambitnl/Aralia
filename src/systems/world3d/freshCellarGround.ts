/** Prepare ground for a genuinely absent prospective cellar. Survey the earth
 * removal before preparing mineral placement, then survey those additions.
 * The supplied world never contains the new building, so retained structures
 * stay protected without an ignore-building exception or temporary mutation.
 *
 * This is a detached ground preflight. It does not insert a structure, resolve
 * land rights, buy supplies, support accepted actors or admit a saved source.
 * Full building/approach, visible/live mounting and persistence remain required.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 09/11/2026, 14:43:15
 * Dependents: None (Orphan)
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { inspectGroundWaterFootprint } from '../worldforge/bridge/groundWaterSurfaceQuery';
import { siteOrientationFromQuad } from '../worldforge/bridge/sitePartTransform';
import { prepareLinedCellarVolume, type LinedCellarVolumeInput } from './linedCellarVolume';
import { prepareCellarFoundationMaterials } from './cellarFoundationMaterials';
import { surveyExcavatedWorldEdits, surveyCellarConstructionWorldEdits, type ExcavatedWorldEditInput } from './excavatedWorldConflicts';

export interface FreshCellarGroundInput extends Omit<LinedCellarVolumeInput, 'world' | 'buildingId' | 'prospectiveBuilding'> {
  world: ExcavatedWorldEditInput['world'];
  building: GroundWorld['buildings'][number];
  maxPlacementWork?: number;
  maxConflictWork?: number;
}

/** Refusal stages distinguish dry/source/geometry preparation from proof that
 * actual surrounding structures and surfaces can tolerate the proposed edits. */
export function prepareFreshCellarGround(input: FreshCellarGroundInput) {
  const ground = input.world.ground, building = input.building;
  if (ground.buildings.some(b => b.id === building.id)) return { ok: false as const, stage: 'freshness' as const, reason: 'already-established' };
  const conflictBudget = input.maxConflictWork ?? 2_000_000;
  if (!Number.isSafeInteger(conflictBudget) || conflictBudget < 1 || building.parts.length > conflictBudget)
    return { ok: false as const, stage: 'preparation' as const, reason: 'budget-exceeded' };
  const solids = building.parts.filter(p => p.cellarRole);
  if (!solids.length || solids.some(p => ![p.x, p.z, p.w, p.d, p.h, p.baseY].every(v => typeof v === 'number' && Number.isFinite(v))))
    return { ok: false as const, stage: 'preparation' as const, reason: 'invalid-input' };
  // Bound the complete physical cellar, including outward footing growth.
  // The existing triangle-area reader also catches narrow internal water
  // patches and unresolved ribbons that corner/center samples would miss.
  const minX = Math.min(...solids.map(p => p.x - p.w / 2)), maxX = Math.max(...solids.map(p => p.x + p.w / 2));
  const minZ = Math.min(...solids.map(p => p.z - p.d / 2)), maxZ = Math.max(...solids.map(p => p.z + p.d / 2));
  const orientation = siteOrientationFromQuad(building.cornersM);
  // site-local +Z can be reflected by frontage; symmetric bounds around the
  // site origin conservatively retain that complete footprint in either case.
  const halfX = Math.max(Math.abs(minX), Math.abs(maxX)), halfZ = Math.max(Math.abs(minZ), Math.abs(maxZ));
  const water = inspectGroundWaterFootprint(ground, { xM: building.xM, zM: building.zM },
    { minXM: -halfX, maxXM: halfX, minZM: -halfZ, maxZM: halfZ, yawRad: orientation.rotationY });
  if (water.status !== 'valid') return { ok: false as const, stage: 'water' as const, reason: 'unknown-water', water };
  if (water.surfaceY !== undefined) return { ok: false as const, stage: 'water' as const, reason: 'water-footprint', water };
  const preparation = { world: ground, source: input.source, plan: input.plan, buildingId: building.id,
    prospectiveBuilding: building, maxWork: input.maxWork, maxCutVoxels: input.maxCutVoxels };
  const cut = prepareLinedCellarVolume(preparation);
  if (!cut.ok) return { ...cut, stage: 'preparation' as const };
  const survey = { original: input.source, world: input.world, maxWork: input.maxConflictWork };
  const removal = surveyExcavatedWorldEdits({ ...survey, candidate: cut.candidate });
  if (!removal.ok) return { ok: false as const, stage: 'removal' as const, reason: removal.reason, failure: removal };
  const material = prepareCellarFoundationMaterials({ ...preparation, maxPlacementWork: input.maxPlacementWork });
  if (!material.ok) return { ...material, stage: 'materials' as const };
  // Recheck removal in the combined owner too; a detached result is not a
  // reusable authority token for later changes to its volume or world source.
  const construction = surveyCellarConstructionWorldEdits({ ...survey, excavation: cut.candidate, candidate: material.candidate });
  if (!construction.ok) return { ok: false as const, stage: construction.stage, reason: construction.failure.reason, failure: construction.failure };
  return { ok: true as const, scope: 'detached-fresh-cellar-ground' as const, buildingId: building.id,
    excavation: cut.candidate, candidate: material.candidate, survey: construction,
    work: { cut: cut.work, placement: material.placementWork }, water };
}
