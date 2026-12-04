/** The cartographer's existing recipes, shared by explicit inspection and UI
 * view restoration. These functions produce maps; they grant no arrival,
 * discovery, ground receipt or permission to move a saved party. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 07:20:58
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/surveyBrowsingState.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {FmgAtlasResult} from '../fmg/generateAtlas';
import type {RegionArtifact} from '../artifacts';
import {FEET_PER_FMG_PIXEL} from '../adapter/atlasArtifact';
import {rootSeedPath} from '../seedPath';
import {generateRegionFromSource,type TerrainSourceRevision} from '../region/terrainSource';
import {generateLocal} from '../local/generateLocal';
import {canonicalTownSiteForLocal} from '../bridge/legacySubmapBridge';
import {canonicalArtifactTownForSiteFromAtlas} from '../town/canonicalTown';
import type {TownLayoutStates} from '../town/townLayoutRevision';
import {localSurveyRefusal,type SurveyBoundaryPoints} from '../local/localSurveyWindow';
import {atlasRegionSurveyCenter} from './atlasRegionSurvey';

export function atlasSurveyCellBoundary(atlas:FmgAtlasResult,cellId:number):SurveyBoundaryPoints|undefined {
  const points=(atlas.pack.cells.v[cellId]??[]).flatMap(vertex=>{
    const point=atlas.pack.vertices.p[vertex];
    return point?[[point[0]*FEET_PER_FMG_PIXEL,point[1]*FEET_PER_FMG_PIXEL] as const]:[];
  });
  return points.length>=3?points:undefined;
}

export function createAtlasSurveyRegion(atlas:FmgAtlasResult,worldSeed:number,cellId:number,
  options:{sourceBurgId?:number;terrainRevision?:TerrainSourceRevision}={}) {
  if(!Number.isSafeInteger(worldSeed)||!Number.isInteger(cellId)||!atlas.pack.cells.p[cellId]||!(atlas.pack.cells.h[cellId]>=20))
    throw Error('This area has no land survey. Your position is unchanged.');
  return generateRegionFromSource(atlas,cellId,rootSeedPath(worldSeed),{
    feetPerPixel:FEET_PER_FMG_PIXEL,resolutionFt:100,
    world:(atlas.pack as unknown as {states?:unknown[]}).states
      ?atlas as Parameters<typeof generateRegionFromSource>[3]['world']:undefined,
    windowCenterPx:atlasRegionSurveyCenter(atlas,cellId,options.sourceBurgId),
  },options.terrainRevision);
}

export function createAtlasSurveyLocal(atlas:FmgAtlasResult,worldSeed:number,cellId:number,region:RegionArtifact,
  center:{x:number;y:number},layouts?:TownLayoutStates) {
  const refusal=localSurveyRefusal(region.bounds,center.x,center.y,atlasSurveyCellBoundary(atlas,cellId));
  if(refusal)throw Error(refusal);
  const biomeId=Number((atlas.pack.cells as unknown as {biome?:ArrayLike<number>}).biome?.[cellId]??6);
  const local=generateLocal(region,center,region.seedPath,{biomeId});
  const site=canonicalTownSiteForLocal(region,local);
  return site?{...local,townPlan:canonicalArtifactTownForSiteFromAtlas(atlas,worldSeed,site,layouts?.[site.burgId]?.layoutRevision,
    {observedTownSource:layouts?.[site.burgId]?.observedTownSource}).plan}:local;
}
