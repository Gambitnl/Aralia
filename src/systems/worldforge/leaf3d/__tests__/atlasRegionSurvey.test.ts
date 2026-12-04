/** Source-town inspection must keep its authored place and restore old addresses unchanged. */
import {describe,expect,it} from 'vitest';
import {getBridgeAtlas,canonicalTownSiteForLocal} from '../../bridge/legacySubmapBridge';
import {generateRegionFromSource} from '../../region/terrainSource';
import {generateLocal} from '../../local/generateLocal';
import {canonicalArtifactTownForSiteFromAtlas} from '../../town/canonicalTown';
import {FEET_PER_FMG_PIXEL} from '../../adapter/atlasArtifact';
import {rootSeedPath} from '../../seedPath';
import {atlasRegionSurveyCenter} from '../atlasRegionSurvey';
import {atlasGroundAddressFromDrilldown,buildAtlasGroundDrilldown,groundFocusesForLocal,normalizeAtlasGroundAddress} from '../atlasGroundDrilldown';
import {restoreAtlasGroundDrilldown} from '../atlasGroundRestore';

describe('explicit source-town survey',()=>{
  it('keeps Bagoldberg in its selected window and reconstructs the same town address after JSON reload',()=>{
    const seed=1794095584964,cellId=2653,atlas=getBridgeAtlas(seed);
    const burgId=atlas.pack.cells.burg![cellId];
    const burg=atlas.pack.burgs![burgId];
    expect(burg.name).toBe('Bagoldberg');
    expect(atlasRegionSurveyCenter(atlas,cellId)).toBeUndefined();
    expect(atlasRegionSurveyCenter(atlas,cellId,burgId)).toEqual([burg.x,burg.y]);
    expect(()=>atlasRegionSurveyCenter(atlas,cellId+1,burgId)).toThrow(/selected atlas cell/);
    const region=generateRegionFromSource(atlas,cellId,rootSeedPath(seed),{
      feetPerPixel:FEET_PER_FMG_PIXEL,resolutionFt:100,world:atlas,
      windowCenterPx:atlasRegionSurveyCenter(atlas,cellId,burgId),
    },2);
    const raw=generateLocal(region,{x:burg.x*FEET_PER_FMG_PIXEL,y:burg.y*FEET_PER_FMG_PIXEL},region.seedPath,{biomeId:atlas.pack.cells.biome![cellId]});
    const townSite=canonicalTownSiteForLocal(region,raw);
    expect(townSite?.burgId).toBe(burgId);
    const local={...raw,townPlan:canonicalArtifactTownForSiteFromAtlas(atlas,seed,townSite!).plan};
    const focus=groundFocusesForLocal(local)[0];
    const address=atlasGroundAddressFromDrilldown(buildAtlasGroundDrilldown({worldSeed:seed,atlasCellId:cellId,region,local,focus,regionAnchorBurgId:burgId}));
    const restored=restoreAtlasGroundDrilldown(JSON.parse(JSON.stringify(address)),seed,undefined,2);
    expect(restored.status).toBe('ready');
    if(restored.status==='ready'){
      expect(restored.address).toEqual(address);
      expect(restored.drilldown.regionAnchorBurgId).toBe(burgId);
      expect(restored.drilldown.local.townPlan?.identity?.name).toBe('Bagoldberg');
      expect(restored.drilldown.local.terrain.elevationFt).toEqual(local.terrain.elevationFt);
    }
    // Removing the explicit source anchor must never silently move this saved
    // window to a cell center, even though that cell belongs to the same town.
    expect(restoreAtlasGroundDrilldown({...address,regionAnchorBurgId:undefined},seed,undefined,2).status).toBe('rejected');
    expect(normalizeAtlasGroundAddress({...address,regionAnchorBurgId:-1})).toBeNull();
    expect(restoreAtlasGroundDrilldown({...address,regionAnchorBurgId:burgId+1},seed,undefined,2).status).toBe('rejected');
  },60000);
});
