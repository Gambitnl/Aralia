/** Select the saved world's regional and foundation recipe without changing its town layout,
 * people or position. An absent legacy field is unresolved during admission;
 * ordinary new generation uses the current default. Cache callers must include
 * this explicit selection rather than infer it from a town or the save's age. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 14/12/2026, 00:29:06
 * Dependents: components/World3D/World3DDemo.tsx, components/World3D/World3DScene.tsx, components/World3D/worldGenCore.ts, components/Worldforge/AtlasDemo.tsx, components/Worldforge/surveyBrowsingState.ts, hooks/app/useAppAtlasRuntime.ts, services/saveLoad/loadHistoricalTownSource.ts, services/saveLoad/saveLoadCore.ts, systems/world3d/freshExcavationWorld.ts, systems/world3d/freshHouseholdWorld.ts, systems/worldforge/artifacts.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/legacySubmapBridge.ts, systems/worldforge/leaf3d/atlasGroundRestore.ts, systems/worldforge/leaf3d/atlasSurveyArtifacts.ts, systems/worldforge/local/spatialFeatureSource.ts, systems/worldforge/town/historicalTownLoadContract.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts, systems/worldforge/townsim/residentPhysicalState.ts, systems/worldforge/travel/localGroundJourney.ts, types/state.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {generateRegion,type GenerateRegionOptions} from './generateRegion';
import {generateRegion as generateRegionV1} from './generateRegionV1';

import { CURRENT_TERRAIN_REVISION, TERRAIN_SOURCE_REVISIONS, type TerrainSourceRevision } from './terrainRevisions';
export { CURRENT_TERRAIN_REVISION, TERRAIN_SOURCE_REVISIONS, type TerrainSourceRevision };

export function requireTerrainSourceRevision(value:unknown):TerrainSourceRevision {
  for (const revision of TERRAIN_SOURCE_REVISIONS) if (revision === value) return revision;
  throw Error('This world uses an unsupported terrain source revision.');
}

/** Preserve old cache keys while preventing a retained foundation source from
 * borrowing another Region/Local. This changes no generation seed path. */
export function terrainSourceCacheTag(revision:TerrainSourceRevision=CURRENT_TERRAIN_REVISION):string {
  const source=requireTerrainSourceRevision(revision);
  return source===1?'/terrain:pre-oct30':source===2?'':`/terrain:profile:${source}`;
}

/** The pad mask is source geometry, never permission to move a saved body. */
export function terrainSourceFoundationGrid(revision:TerrainSourceRevision=CURRENT_TERRAIN_REVISION):'cell-center'|'height-sample' {
  const source=requireTerrainSourceRevision(revision);
  return source===3||source===4?'cell-center':'height-sample';
}

export function generateRegionFromSource(
  atlas:Parameters<typeof generateRegion>[0],cell:number,seed:Parameters<typeof generateRegion>[2],
  options:GenerateRegionOptions,revision:TerrainSourceRevision=CURRENT_TERRAIN_REVISION,
):ReturnType<typeof generateRegion> {
  const source=requireTerrainSourceRevision(revision);
  const region=source===1||source===3
    ? generateRegionV1(atlas,cell,seed,options)
    : generateRegion(atlas,cell,seed,{...options, legacyTownGrading: source === 2 || source === 4});
  // Existing artifacts retain their exact shape. New historical profiles carry
  // additive provenance through the normal worker, Atlas and rest build paths.
  return source>=3?{...region,terrainSourceRevision:source}:region;
}
