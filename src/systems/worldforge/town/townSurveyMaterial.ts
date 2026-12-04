/** Pure map material projection from already-read town footprints. Keeping
 * authoring out of this module preserves the standalone Node drawing tools;
 * the game supplies its canonical ground footprints through a separate reader.
 * No source array, water mesh, save or accepted position is changed here. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 02:49:02
 * Dependents: components/Worldforge/localDraw.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TerrainMaterial} from '../artifacts';
import type {TownSurveySurface} from './townSurveySurface';
import {pointInPolygon} from '../submap/submapEngine';
import {elevationCurveFt, WATER_LEVEL} from '../local/generateLocal';

/** A display-only material reader. Sea/low shore samples and all terrain outside
 * the town keep their original pixels. Only the inherited regional river band
 * inside the source town is reconciled to its actual channel footprint. Ground
 * admission still uses its own water/support authority, never these map colors. */
export function createTownRiverMapMaterial(surface: TownSurveySurface) {
  const shore = elevationCurveFt(WATER_LEVEL), reach = surface.riverInfluenceM;
  const rivers = surface.waterBodies.filter(body => body.kind === 'river').map(body => ({
    polygon:body.pointsM.map(p => [p.x,p.z] as [number,number]), line:body.centerlineM ?? [],
    minX:Math.min(...body.pointsM.map(p=>p.x))-reach, maxX:Math.max(...body.pointsM.map(p=>p.x))+reach,
    minY:Math.min(...body.pointsM.map(p=>p.z))-reach, maxY:Math.max(...body.pointsM.map(p=>p.z))+reach,
  }));
  const otherWater = surface.waterBodies.filter(body=>body.kind!=='river').map(body=>body.pointsM.map(p=>[p.x,p.z] as [number,number]));
  return (xFt:number,yFt:number,elevationFt:number,material:TerrainMaterial):TerrainMaterial => {
    const bounds=surface.bounds;
    if(elevationFt<=shore||xFt<bounds.x||yFt<bounds.y||xFt>bounds.x+bounds.width||yFt>bounds.y+bounds.height)return material;
    if(surface.areas&&!surface.areas.some(area=>xFt>=area.x&&yFt>=area.y&&xFt<=area.x+area.width&&yFt<=area.y+area.height))return material;
    const point:[number,number]=[xFt*.3048,yFt*.3048];
    let bank=false;
    for(const river of rivers){
      if(point[0]<river.minX||point[0]>river.maxX||point[1]<river.minY||point[1]>river.maxY)continue;
      if(pointInPolygon(point,river.polygon))return 'water';
      if(material!=='water')continue;
      for(let i=1;i<river.line.length;i++){
        const a=river.line[i-1],b=river.line[i],dx=b.x-a.x,dy=b.z-a.z;
        const t=Math.max(0,Math.min(1,((point[0]-a.x)*dx+(point[1]-a.z)*dy)/(dx*dx+dy*dy||1)));
        if(Math.hypot(point[0]-a.x-t*dx,point[1]-a.z-t*dy)<=reach){bank=true;break;}
      }
    }
    return bank&&!otherWater.some(polygon=>pointInPolygon(point,polygon))?'dirt':material;
  };
}

