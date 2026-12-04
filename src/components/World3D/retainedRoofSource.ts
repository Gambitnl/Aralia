/** Restore an existing source, never migrate one. Entry waits for complete
 * props before choosing between corrected and historical roof dressing. The
 * resident owner still validates people and receipts after this exact match.
 * No feet, routes, time, stock or saved fingerprint are changed here.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 18:36:11
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/worldGenCore.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import {sameResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import {CURRENT_TOWN_LAYOUT_REVISION} from '@/systems/worldforge/town/townLayoutRevision';
import type {WorldGenRequest} from './worldGenCore';
import {residentGroundSignature} from './residentWorldOwner';
import {residentSourceDigest} from './residentSourceDigest';

export interface RetainedResidentSources {
  tileX:number;tileY:number;sources:readonly ResidentPhysicalSource[];
}

/** Inputs come from the save's existing receipts. Missing projection flags
 * are deliberately irrelevant: both old and corrected saves may omit one.
 * A legacy match is permitted only when every nonhistory field also equals
 * the current generation, so this cannot recover unrelated world drift.
 */
export async function restoreRetainedRoofSource(input:{ground:GroundWorld;request:WorldGenRequest;
  retained:RetainedResidentSources;generateLegacy:()=>Promise<GroundWorld>}):Promise<{
    ground:GroundWorld;revision:1|2;
  }> {
  const {ground,request,retained}=input;
  if(!retained||!Array.isArray(retained.sources)||!retained.sources.length
    ||!Number.isSafeInteger(retained.tileX)||!Number.isSafeInteger(retained.tileY)
    ||request.terrainRevision===undefined||!ground.boundsFeet||!ground.artifactSeedPath)
    throw Error('The retained resident source needs an explicit complete frame. Your save was kept.');
  const frame={version:1 as const,worldSeed:request.wfSeed,cellId:request.entryCellId,
    tileX:retained.tileX,tileY:retained.tileY,terrainRevision:request.terrainRevision,
    artifactSeedPath:ground.artifactSeedPath,originFeet:{...ground.boundsFeet},
    extentMetersX:ground.extentMetersX,extentMetersZ:ground.extentMetersZ,
    layouts:Object.fromEntries(ground.rosters.map(r=>[r.burgId,
      request.townLife?.[r.burgId]?.layoutRevision??CURRENT_TOWN_LAYOUT_REVISION]))};
  const {layouts,...base}=frame,expected=retained.sources[0].signature,seen=new Set<number>();
  for(const source of retained.sources){
    if(seen.has(source.burgId)||!Object.hasOwn(layouts,source.burgId)
      ||!sameResidentPhysicalSource(source,{...base,burgId:source.burgId,
        layoutRevision:layouts[source.burgId],signature:expected}))
      throw Error('The saved resident source disagrees with the generated frame. Your save was kept.');
    seen.add(source.burgId);
  }
  if(await residentGroundSignature(ground,frame)===expected)
    return {ground,revision:request.roofHistoryRevision??2};
  // Explicit legacy preparations already name their projection. Do not turn a
  // failed preparation into an unrelated corrected-source search.
  if(request.roofHistoryRevision===1)
    throw Error('The explicit legacy projection does not reproduce the retained source. Your save was kept.');
  const legacy=await input.generateLegacy();
  const withoutHistory=(world:GroundWorld)=>({...world,buildings:world.buildings.map(b=>({...b,
    parts:b.parts.filter(p=>p.tag!=='building-history')}))});
  if(residentSourceDigest(withoutHistory(legacy))!==residentSourceDigest(withoutHistory(ground)))
    throw Error('The legacy candidate changes more than roof history. Your save was kept.');
  if(await residentGroundSignature(legacy,frame)!==expected)
    throw Error('Neither roof projection reproduces the retained resident source. Your save was kept.');
  return {ground:legacy,revision:1};
}
