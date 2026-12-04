import {describe, expect, it} from 'vitest';
import {getBridgeAtlas} from '../../../systems/worldforge/bridge/legacySubmapBridge';
import {generateRegionFromSource} from '../../../systems/worldforge/region/terrainSource';
import {generateLocal, elevationCurveFt, WATER_LEVEL} from '../../../systems/worldforge/local/generateLocal';
import {FEET_PER_FMG_PIXEL} from '../../../systems/worldforge/adapter/atlasArtifact';
import {rootSeedPath} from '../../../systems/worldforge/seedPath';
import {canonicalArtifactTownForSiteFromAtlas} from '../../../systems/worldforge/town/canonicalTown';
import {readTownSurveySurface} from '../../../systems/worldforge/town/townSurveySurface';
import {drawLocalFeatures,rasterizeLocalTerrain} from '../localDraw';
import {pointInPolygon} from '../../../systems/worldforge/submap/submapEngine';

describe('Local cartography reads the physical town channel', () => {
  it('keeps the canonical town name above foreground foliage without changing source facts',()=>{
    const seed=1794095584964,atlas=getBridgeAtlas(seed),burg=atlas.pack.burgs![13];
    const region=generateRegionFromSource(atlas,2653,rootSeedPath(seed),{
      feetPerPixel:FEET_PER_FMG_PIXEL,resolutionFt:100,world:atlas,windowCenterPx:[burg.x,burg.y],
    },2);
    const generated=generateLocal(region,{x:3877200,y:2966400},region.seedPath,{biomeId:6});
    const site=region.townSites.find(site=>site.burgId===13)!;
    const local={...generated,townPlan:canonicalArtifactTownForSiteFromAtlas(atlas,seed,site,2).plan};
    const before=JSON.stringify({features:local.features,plan:local.townPlan});
    const calls:Array<{kind:'fill'|'label';value:string}>=[];
    const context:Partial<CanvasRenderingContext2D>={
      fillStyle:'',beginPath(){},moveTo(){},lineTo(){},closePath(){},stroke(){},arc(){},ellipse(){},
      fill(){calls.push({kind:'fill',value:String(this.fillStyle)});},
      fillText(text){calls.push({kind:'label',value:text});},
    };
    drawLocalFeatures(context as CanvasRenderingContext2D,local,{scale:.2,offsetX:0,offsetY:0});
    const treeFill=calls.map((call,i)=>call.kind==='fill'&&call.value==='#2d5a27'?i:-1).filter(i=>i>=0);
    expect(treeFill.length).toBeGreaterThan(0);
    const label=calls.findIndex(call=>call.kind==='label'&&call.value==='Bagoldberg');
    expect(label).toBeGreaterThan(treeFill[treeFill.length-1]);
    expect(JSON.stringify({features:local.features,plan:local.townPlan})).toBe(before);
  },60000);
  it('reconciles the real Bagoldberg river banks without changing coast or source arrays', () => {
    const seed=1794095584964,atlas=getBridgeAtlas(seed),burg=atlas.pack.burgs![13];
    const region=generateRegionFromSource(atlas,2653,rootSeedPath(seed),{
      feetPerPixel:FEET_PER_FMG_PIXEL,resolutionFt:100,world:atlas,windowCenterPx:[burg.x,burg.y],
    },2);
    const generated=generateLocal(region,{x:3877200,y:2966400},region.seedPath,{biomeId:6});
    const site=region.townSites.find(site=>site.burgId===13)!;
    const local={...generated,townPlan:canonicalArtifactTownForSiteFromAtlas(atlas,seed,site,2).plan};
    const materials=local.terrain.materialIndex.slice(),elevations=local.terrain.elevationFt.slice();
    const surface=readTownSurveySurface(seed,site,2,region);
    const original=rasterizeLocalTerrain(local);
    // The original renderer ignores this source and paints the wider regional
    // band. The changed display must remain a projection, never a new artifact.
    const projected=rasterizeLocalTerrain(local,undefined,surface);
    const sourceWater=surface.waterBodies.map(body=>body.pointsM.map(p=>[p.x,p.z] as [number,number]));
    let changedBanks=0,preservedSea=0,preservedOutside=0;
    const {widthCells:width,heightCells:height}=local.terrain;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x,offset=i*4,px=local.bounds.x+(x+.5)*5,py=local.bounds.y+(y+.5)*5;
      const changed=original.data[offset]!==projected.data[offset]||original.data[offset+1]!==projected.data[offset+1]||original.data[offset+2]!==projected.data[offset+2];
      const outside=px<surface.bounds.x||py<surface.bounds.y||px>surface.bounds.x+surface.bounds.width||py>surface.bounds.y+surface.bounds.height;
      if(outside){expect(changed).toBe(false);preservedOutside++;}
      if(elevations[i]<=elevationCurveFt(WATER_LEVEL)){expect(changed).toBe(false);preservedSea++;}
      if(changed&&local.terrain.materials[materials[i]]==='water'){
        // A bank can lose its regional blue only where the unchanged ground
        // producer's actual water footprints leave dry land.
        expect(sourceWater.some(polygon=>pointInPolygon([px*.3048,py*.3048],polygon))).toBe(false);
        expect(projected.data[offset]).toBeGreaterThan(projected.data[offset+2]);
        changedBanks++;
      }
    }
    expect(changedBanks).toBeGreaterThan(10);
    expect(preservedSea).toBeGreaterThan(10);
    expect(preservedOutside).toBeGreaterThan(1000);
    expect(surface.decks.filter(deck=>deck.kind==='bridge')).toHaveLength(3);
    expect(local.terrain.materialIndex).toEqual(materials);
    expect(local.terrain.elevationFt).toEqual(elevations);
    expect(rasterizeLocalTerrain(local).data).toEqual(original.data);
  },60000);
});
