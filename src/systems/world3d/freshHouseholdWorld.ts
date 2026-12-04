/** Build an isolated NEW household candidate through ordinary Region, Local
 * and Ground production. Cached artifacts are copied; no observed receipt,
 * player, save, history, possession or accepted resident is supplied or edited.
 * This prepares real geometry for qualification, not source/gameplay admission.
 * Surface households use this path; canopy and excavated topologies keep their
 * own terrain/access owners rather than being flattened onto these parcels. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 09/11/2026, 01:39:23
 * Dependents: None (Orphan)
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {getBridgeAtlas,getWorldforgeLocalForCell} from '../worldforge/bridge/legacySubmapBridge';
import {makeGroundWorld} from '../worldforge/bridge/groundChunkLoader';
import {requireTerrainSourceRevision,type TerrainSourceRevision} from '../worldforge/region/terrainSource';
import {canonicalArtifactTownForSiteFromAtlas,getCanonicalTownPlan,townSpanFtForBurg,
 CANON_TOWN_SPAN,transformTownPlan,canonicalTownSeedPath} from '../worldforge/town/canonicalTown';
import {CURRENT_TOWN_LAYOUT_REVISION} from '../worldforge/town/townLayoutRevision';
import {climateForBiomeId} from '../worldforge/town/architectureStyle';
import {proposeHouseholdDistrict,type HouseholdDistrictRequest} from '../worldforge/town/householdDistrictSites';
import {prepareHouseholdTown} from '../worldforge/town/preparedHouseholdTown';
import {groundArtifactSeedPath} from '../worldforge/bridge/groundRecord';

export interface FreshHouseholdWorldInput {
 worldSeed:number;burgId:number;wardIndex:number;sourceKey:string;
 terrainRevision:TerrainSourceRevision;
 /** These land-planning decisions are explicit; withdrawal is not access. */
 frontSetbackFt:number;unusedCandidates:'reserve'|'withdraw';maxFitChecks?:number;
}

export function prepareFreshHouseholdWorld(input:FreshHouseholdWorldInput){
 const terrainRevision=requireTerrainSourceRevision(input.terrainRevision);
 if(!Number.isSafeInteger(input.worldSeed)||!Number.isSafeInteger(input.burgId)||input.burgId<0
  ||!Number.isSafeInteger(input.wardIndex)||input.wardIndex<0||!input.sourceKey?.trim())
  throw Error('Invalid fresh household world address.');
 const atlas=getBridgeAtlas(input.worldSeed),burg=atlas.pack.burgs?.[input.burgId];
 if(!burg||burg.removed||!burg.i||![burg.x,burg.y].every(Number.isFinite))
  throw Error('The requested fresh household burg is unavailable.');
 const cached=getWorldforgeLocalForCell(input.worldSeed,burg.cell,{terrainRevision,centerPx:[burg.x,burg.y]});
 const local=structuredClone(cached.local),region=structuredClone(cached.region);
 const sites=region.townSites.filter(s=>s.burgId===input.burgId);
 // Existing regional recipes 1/2 deliberately retain their untagged artifact
 // shape. The explicit fresh request selected their cache/generator above;
 // unlike a legacy save, this is not an inferred historical recipe choice.
 if(sites.length!==1||region.terrainSourceRevision!==undefined&&region.terrainSourceRevision!==terrainRevision)
  throw Error('The fresh household Region does not contain its requested source.');
 const site=sites[0],layoutRevision=CURRENT_TOWN_LAYOUT_REVISION;
 const normalized=getCanonicalTownPlan(atlas,input.worldSeed,input.burgId,layoutRevision);
 const adapted=canonicalArtifactTownForSiteFromAtlas(atlas,input.worldSeed,site,layoutRevision,{retainPropParcels:true});
 const scale=townSpanFtForBurg(atlas,input.burgId)/CANON_TOWN_SPAN;
 const culture=atlas.pack.cultures?.[burg.culture??0],biome=atlas.pack.cells.biome?.[burg.cell];
 if(!culture?.type||biome===undefined)throw Error('The fresh household culture or biome is unavailable.');
 const request:HouseholdDistrictRequest={use:'fresh-source-proposal',sourceKey:input.sourceKey,wardIndex:input.wardIndex,
  source:transformTownPlan(normalized,scale,site.envelope.x+site.envelope.width/2,site.envelope.y+site.envelope.height/2),
  town:adapted.plan,seedPath:canonicalTownSeedPath(input.worldSeed,input.burgId),
  context:{cultureType:culture.type,climate:climateForBiomeId(biome)},frontSetbackFt:input.frontSetbackFt,
  unusedCandidates:input.unusedCandidates,...(input.maxFitChecks===undefined?{}:{maxFitChecks:input.maxFitChecks})};
 const district=proposeHouseholdDistrict(request);
 if(district.status!=='proposal')return {status:'refused' as const,reason:'district' as const,district};
 const prepared=prepareHouseholdTown({worldSeed:input.worldSeed,burgId:input.burgId,layoutRevision,site,normalized,adapted},request,district,scale);
 // The detached Local and the normal physical builder consume one identical
 // plan. No bridge cache or parallel reconstruction becomes the source of truth.
 local.townPlan=structuredClone(prepared.content.adapted.plan);
 // Use the existing measured-model prop owner for this fresh qualification.
 // A clear route cannot be certified by silently ignoring legacy proxy props.
 const world=makeGroundWorld(local,input.worldSeed,region,{anchorCellId:cached.anchorCellId,
  propGenerationRevision:2,preparedHouseholdTown:prepared});
 const artifactSeedPath=groundArtifactSeedPath(world);
 if(!artifactSeedPath||artifactSeedPath!==local.seedPath)throw Error('The fresh household artifact changed during physical production.');
 return {status:'prepared' as const,world,local,region,district,prepared,terrainRevision,artifactSeedPath};
}
