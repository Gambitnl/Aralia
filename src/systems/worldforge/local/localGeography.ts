/**
 * A Local map elaborates the real regional areas with smaller Voronoi areas.
 * Topology belongs to whole parent polygons, not the currently visible crop.
 * Attributes describe the delivered Local samples and actual object records.
 * Nothing here generates terrain, plants, buildings, discoveries or travel.
 * These are cartographic identities, not replacement saved physics identities.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 19:15:14
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/LocalMapView.tsx, components/Worldforge/localDraw.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {LocalArtifact,LocalFeature,TerrainMaterial} from '../artifacts';
import type {RegionalGeography,TerrainSetting,InheritedLandscape} from '../region/regionalGeography';
import {buildSurveyContours,type SurveyContour} from '../region/surveyContours';
import {clipPolygon,generateSubmap,pointInPolygon,polygonBounds,type Pt} from '../submap/submapEngine';
import type {TownSurveySurface} from '../town/townSurveySurface';
import {createTownRiverMapMaterial} from '../town/townSurveyMaterial';

export interface LocalGeographicArea {
  id:string;
  parentAreaId:string;
  parentWorldCellId:number;
  polygon:Pt[];
  visiblePolygon:Pt[];
  neighbours:string[];
  biomeName:string;
  terrainSetting?:TerrainSetting;
  landscapes?:readonly InheritedLandscape[];
  biomeColor:string;
  /** Only this visible survey contributes these counts, never unseen scenery. */
  partial:boolean;
  sampleCount:number;
  materialCounts:Partial<Record<TerrainMaterial,number>>;
  featureCounts:Partial<Record<LocalFeature['kind'],number>>;
  elevationRangeFt?:{min:number;max:number};
}
export interface LocalGeography {
  revision:1;
  worldSeed:number;
  source:LocalArtifact;
  areas:LocalGeographicArea[];
  /** One owning area per delivered terrain sample; -1 honestly means unknown. */
  sampleAreas:Int32Array;
  /** The same display-only town channel projection used by the existing map. */
  displayMaterials:TerrainMaterial[];
  townSurface?:TownSurveySurface;
  focusParentAreaId?:string;
  contourIntervalFt:number;
  contours:SurveyContour[];
}

function polygonArea(poly:Pt[]):number {
  const origin=poly[0];if(!origin)return 0;
  let twice=0;
  poly.forEach((p,i)=>{const q=poly[(i+1)%poly.length];twice+=(p[0]-origin[0])*(q[1]-origin[1])-(q[0]-origin[0])*(p[1]-origin[1]);});
  return Math.abs(twice)/2;
}

export function buildLocalGeography(region:RegionalGeography,local:LocalArtifact,townSurface?:TownSurveySurface):LocalGeography {
  const b=local.bounds,t=local.terrain;
  const crop:Pt[]=[[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]];
  const areas:LocalGeographicArea[]=[];
  const center:Pt=[b.x+b.width/2,b.y+b.height/2];
  let focusParentAreaId:string|undefined;
  for(const parent of region.areas) {
    const visibleParent=clipPolygon(parent.polygon,crop);
    if(visibleParent.length<3)continue;
    if(pointInPolygon(center,parent.polygon))focusParentAreaId=parent.id;
    const box=polygonBounds(parent.polygon),ox=(box.minX+box.maxX)/2,oy=(box.minY+box.maxY)/2;
    // FMG rounds Voronoi vertices to whole generation units. Local cells are
    // only about300ft across, so a unit must remain one foot rather than the
    // Region's100ft unit; otherwise rounding can collapse fine cells entirely.
    const inward=([x,y]:Pt):Pt=>[x-ox,y-oy];
    const outward=([x,y]:Pt):Pt=>[x+ox,y+oy];
    const path=`${parent.id}/local-voronoi:1`;
    const anchor=parent.townAnchor?inward(parent.townAnchor):undefined;
    const model=generateSubmap({polygon:parent.polygon.map(inward),seedPath:path,
      features:anchor?[{kind:'burg',x:anchor[0],y:anchor[1],id:parent.burgId,name:parent.burgName}]:[],
    },{count:Math.max(8,Math.min(1024,Math.ceil(polygonArea(parent.polygon)/(300*300))))});
    const kept=new Set(model.cells.map(cell=>cell.siteIndex));
    const key=(index:number)=>`${path}/area:${index}`;
    for(const cell of model.cells) {
      const polygon=cell.polygon.map(outward),visiblePolygon=clipPolygon(polygon,crop);
      if(visiblePolygon.length<3||polygonArea(visiblePolygon)<1e-6)continue;
      areas.push({id:key(cell.siteIndex),parentAreaId:parent.id,parentWorldCellId:parent.parentCellId,
        polygon,visiblePolygon,neighbours:cell.neighbours.filter(n=>kept.has(n)).map(key),
        biomeName:parent.biomeName,biomeColor:parent.color,terrainSetting:parent.terrainSetting,landscapes:parent.landscapes,partial:polygonArea(visiblePolygon)<polygonArea(polygon)*.999999,
        sampleCount:0,materialCounts:{},featureCounts:{}});
    }
  }
  const sampleAreas=new Int32Array(t.widthCells*t.heightCells).fill(-1);
  const project=townSurface?createTownRiverMapMaterial(townSurface):undefined;
  const displayMaterials:TerrainMaterial[]=Array.from(t.materialIndex,(material,i)=>{
    const original=t.materials[material],x=b.x+(i%t.widthCells+.5)*b.width/t.widthCells,
      y=b.y+(Math.floor(i/t.widthCells)+.5)*b.height/t.heightCells;
    return project?project(x,y,t.elevationFt[i],original):original;
  });
  // Search each small polygon's sample rectangle, rather than comparing every
  // terrain point with every area. Existing sample positions remain unchanged.
  areas.forEach((area,areaIndex)=>{
    const box=polygonBounds(area.visiblePolygon);
    const firstX=Math.max(0,Math.floor((box.minX-b.x)*t.widthCells/b.width));
    const lastX=Math.min(t.widthCells-1,Math.floor((box.maxX-b.x)*t.widthCells/b.width));
    const firstY=Math.max(0,Math.floor((box.minY-b.y)*t.heightCells/b.height));
    const lastY=Math.min(t.heightCells-1,Math.floor((box.maxY-b.y)*t.heightCells/b.height));
    for(let row=firstY;row<=lastY;row++)for(let col=firstX;col<=lastX;col++) {
      const index=row*t.widthCells+col;
      if(sampleAreas[index]!==-1)continue;
      const point:Pt=[b.x+(col+.5)*b.width/t.widthCells,b.y+(row+.5)*b.height/t.heightCells];
      if(!pointInPolygon(point,area.visiblePolygon))continue;
      sampleAreas[index]=areaIndex;area.sampleCount++;
      const material=displayMaterials[index],height=t.elevationFt[index];
      area.materialCounts[material]=(area.materialCounts[material]??0)+1;
      if(area.elevationRangeFt){area.elevationRangeFt.min=Math.min(area.elevationRangeFt.min,height);area.elevationRangeFt.max=Math.max(area.elevationRangeFt.max,height);}else area.elevationRangeFt={min:height,max:height};
    }
  });
  for(const feature of local.features) {
    const area=areas.find(area=>pointInPolygon([feature.x,feature.y],area.visiblePolygon));
    if(area)area.featureCounts[feature.kind]=(area.featureCounts[feature.kind]??0)+1;
  }
  const contourIntervalFt=20;
  // Local samples are cell centers; Region samples are grid nodes. Preserve
  // that half-cell transform instead of moving either source onto a new grid.
  const dx=b.width/t.widthCells,dy=b.height/t.heightCells;
  const contours=buildSurveyContours({columns:t.widthCells,rows:t.heightCells,
    x:b.x+dx/2,y:b.y+dy/2,spacingXFt:dx,spacingYFt:dy,
    sampleFt:(column,row)=>displayMaterials[row*t.widthCells+column]==='water'?null:t.elevationFt[row*t.widthCells+column],
  },contourIntervalFt,4);
  return {revision:1,worldSeed:region.worldSeed,source:local,areas,sampleAreas,displayMaterials,townSurface,focusParentAreaId,contourIntervalFt,contours};
}

/** Inspect actual drawn geometry before describing the underlying terrain.
 * A building or bridge above grass/water is still the selected map feature;
 * identifying it grants neither entrance permission nor a movement request. */
function siteAt(map:LocalGeography,x:number,y:number):{
  kind:string;role?:string;storeys?:number;plotId?:number;widthFt?:number;buildingKey?:string;
}|undefined {
  const point:Pt=[x,y];
  for(const plot of map.source.townPlan?.plots??[])if(pointInPolygon(point,plot.footprint))
    return {kind:'building',role:plot.role,storeys:plot.storeys,plotId:plot.id,buildingKey:plot.architecture?.buildingKey};
  for(const deck of map.townSurface?.decks??[])if(pointInPolygon([x*.3048,y*.3048],deck.cornersM.map(p=>[p.x,p.z] as Pt)))
    return {kind:deck.kind};
  for(const street of map.source.townPlan?.streets??[])for(let i=1;i<street.centerline.length;i++){
    const a=street.centerline[i-1],b=street.centerline[i],dx=b[0]-a[0],dy=b[1]-a[1];
    const fraction=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));
    if(Math.hypot(x-a[0]-fraction*dx,y-a[1]-fraction*dy)<=street.widthFt/2)return {kind:'street',widthFt:street.widthFt};
  }
  return undefined;
}

/** The inspected sample is terrain, not a standing-height or walkability claim.
 * Retain both physical material and the existing town display reconciliation. */
export function localGeographicPoint(map:LocalGeography,x:number,y:number) {
  const {bounds:b,terrain:t}=map.source;
  if(x<b.x||y<b.y||x>=b.x+b.width||y>=b.y+b.height)return null;
  const col=Math.floor((x-b.x)*t.widthCells/b.width),row=Math.floor((y-b.y)*t.heightCells/b.height),index=row*t.widthCells+col;
  return {area:map.areas[map.sampleAreas[index]],elevationFt:t.elevationFt[index],
    physicalMaterial:t.materials[t.materialIndex[index]],displayMaterial:map.displayMaterials[index],site:siteAt(map,x,y)};
}
