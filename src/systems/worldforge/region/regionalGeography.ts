/**
 * Finer map areas belong to real atlas cells, rather than to the camera window.
 * The existing FMG Voronoi engine subdivides each whole parent once. Surveys
 * crop that shared geography and read their existing measured terrain and routes.
 * This companion never changes a RegionArtifact, ground source or saved world.
 * Biome symbols describe habitat; they do not claim individual ground trees.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 19:15:14
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/RegionMapView.tsx, components/Worldforge/regionDraw.ts, systems/worldforge/local/localGeography.ts
 * Imports: 7 files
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
import {generateSubmap,clipPolygon,clipPolylineToPolygon,pointInPolygon,polygonBounds,polygonCentroid,type Pt} from '../submap/submapEngine';
import {atlasCellToSubmapContext} from '../submap/l0Adapter';
import {elevationCurveFt} from '../local/generateLocal';
import {heightClassOf,regionProfileFor,type HeightClass,type GeomorphOperator} from './regionCompositeField';

/** The existing generator's surrounding-country setting, not a claim that a
 * particular dune or ridge has been surveyed at the pointer. */
export interface TerrainSetting {heightClass:HeightClass;landforms:string[];}
const LANDFORM_NAMES:Record<GeomorphOperator,string>={peak:'ridges',dune:'dunes',terrace:'stepped ground',erosion:'drainage valleys',interfluve:'rolling divides'};
export function regionalTerrainSetting(biomeId:number,atlasHeight:number):TerrainSetting {
  const profile=regionProfileFor(biomeId,atlasHeight);
  return {heightClass:heightClassOf(atlasHeight),landforms:(Object.keys(profile.operatorWeights) as GeomorphOperator[])
    .filter(key=>(profile.operatorWeights[key]??0)>0).map(key=>LANDFORM_NAMES[key])};
}

/** A named landscape already present on the world atlas. Membership belongs
 * to the complete world cell, not to an individually surveyed tree or summit. */
export interface InheritedLandscape {kind:'forest'|'range';sourceId:number;name:string;}

export interface RegionalArea {
  id:string;
  parentCellId:number;
  polygon:Pt[];
  /** The whole polygon remains stable; this second ring is only its survey crop. */
  visiblePolygon:Pt[];
  center:Pt;
  neighbours:string[];
  biomeId:number;
  biomeName:string;
  terrainSetting?:TerrainSetting;
  landscapes?:readonly InheritedLandscape[];
  color:string;
  burgId?:number;
  burgName?:string;
  /** Original atlas anchor in feet, kept independently of the polygon centroid. */
  townAnchor?:Pt;
  roadIds:number[];
  riverIds:number[];
}
export interface RegionalGeography {
  revision:1;
  worldSeed:number;
  areas:RegionalArea[];
  biomes:FmgAtlasResult['biomesData'];
}

/** Fixed density in feet, independent of camera, selected cell and survey size.
 * Full decimal world identity is kept: the old root helper truncates to 32 bits. */
export function buildRegionalGeography(atlas:FmgAtlasResult,worldSeed:number,region:RegionArtifact):RegionalGeography {
  if(!Number.isSafeInteger(worldSeed))throw Error('Regional geography needs the complete world seed');
  const b=region.bounds;
  const crop:Pt[]=[[b.x,b.y],[b.x+b.width,b.y],[b.x+b.width,b.y+b.height],[b.x,b.y+b.height]];
  const areas:RegionalArea[]=[];
  for(let parent=0;parent<atlas.pack.cells.h.length;parent++) {
    const polygon:Pt[]=(atlas.pack.cells.v[parent]??[]).flatMap(v=>{
      const p=atlas.pack.vertices.p[v];return p?[[p[0]*FEET_PER_FMG_PIXEL,p[1]*FEET_PER_FMG_PIXEL] as Pt]:[];
    });
    if(polygon.length<3)continue;
    const box=polygonBounds(polygon);
    if(box.maxX<b.x||box.minX>b.x+b.width||box.maxY<b.y||box.minY>b.y+b.height)continue;
    if(clipPolygon(polygon,crop).length<3)continue;
    const context=atlasCellToSubmapContext(atlas,parent,`wf-full:${worldSeed}/regional-voronoi:1`);
    const origin:Pt=[(box.minX+box.maxX)/2,(box.minY+box.maxY)/2];
    // Work close to zero so global million-foot coordinates cannot degrade
    // Delaunay precision. Restore original boundaries without snapping them.
    const inward=([x,y]:Pt):Pt=>[(x-origin[0])/100,(y-origin[1])/100];
    const outward=([x,y]:Pt):Pt=>[x*100+origin[0],y*100+origin[1]];
    let twiceArea=0;
    polygon.forEach((p,i)=>{const q=polygon[(i+1)%polygon.length];twiceArea+=(p[0]-origin[0])*(q[1]-origin[1])-(q[0]-origin[0])*(p[1]-origin[1]);});
    const count=Math.max(8,Math.min(4096,Math.ceil(Math.abs(twiceArea)/2/(2400*2400))));
    const model=generateSubmap({...context,polygon:polygon.map(inward),
      // Only real inherited anchors enter the subdivision. Do not use the
      // illustrative engine's random sub-biomes or its approximate rivers.
      biome:undefined,polylines:[],features:context.features?.map(f=>{
        const [x,y]=inward([f.x*FEET_PER_FMG_PIXEL,f.y*FEET_PER_FMG_PIXEL]);return {...f,x,y};
      })},{count});
    const kept=new Set(model.cells.map(cell=>cell.siteIndex));
    const key=(index:number)=>`${context.seedPath}/area:${index}`;
    const biomeId=Number(atlas.pack.cells.biome?.[parent]??0);
    // Read the existing named-world memberships. Do not create a forest,
    // mountain, discovery or replacement physical feature at finer zoom.
    const landscapes:InheritedLandscape[]=[
      ...(atlas.pack.forests??[]).filter(f=>f.cells.includes(parent)&&f.name).map(f=>({kind:'forest' as const,sourceId:f.i,name:f.name})),
      ...(atlas.pack.ranges??[]).filter(r=>r.cells.includes(parent)&&r.name).map(r=>({kind:'range' as const,sourceId:r.i,name:r.name})),
    ];
    for(const cell of model.cells) {
      const full=cell.polygon.map(outward);
      const visible=clipPolygon(full,crop);
      if(visible.length<3)continue;
      areas.push({id:key(cell.siteIndex),parentCellId:parent,polygon:full,visiblePolygon:visible,
        center:polygonCentroid(full),neighbours:cell.neighbours.filter(n=>kept.has(n)).map(key),
        biomeId,biomeName:atlas.biomesData.name[biomeId]??'Unknown habitat',landscapes,
        terrainSetting:regionalTerrainSetting(biomeId,atlas.pack.cells.h[parent]/100),color:atlas.biomesData.color[biomeId]??'#888888',
        ...(cell.feature?.kind==='burg'?{burgId:cell.feature.id,burgName:cell.feature.name,
          townAnchor:context.features?.filter(f=>f.kind==='burg'&&f.id===cell.feature?.id).map(f=>[f.x*FEET_PER_FMG_PIXEL,f.y*FEET_PER_FMG_PIXEL] as Pt)[0]}:{}),
        roadIds:region.roads.filter(road=>clipPolylineToPolygon(road.centerline,full).length>0).map(road=>road.routeId),
        riverIds:region.rivers.filter(river=>clipPolylineToPolygon(river.centerline,full).length>0).map(river=>river.riverId),
      });
    }
  }
  return {revision:1,worldSeed,areas,biomes:atlas.biomesData};
}

/** This reads the retained survey at the inspected point. It never guesses a
 * height outside the delivered sample grid or changes the accepted position. */
export function regionalPointFacts(region:RegionArtifact,x:number,y:number) {
  const {bounds:b,heightfield:h}=region;
  const cx=(x-b.x)/h.resolutionFt,cy=(y-b.y)/h.resolutionFt;
  if(cx<0||cy<0||cx>h.width-1||cy>h.height-1)return null;
  const c=Math.floor(cx),r=Math.floor(cy),c1=Math.min(c+1,h.width-1),r1=Math.min(r+1,h.height-1);
  const blend=(a:number,b:number,t:number)=>a+(b-a)*t;
  const height=blend(blend(h.samples[r*h.width+c],h.samples[r*h.width+c1],cx-c),
    blend(h.samples[r1*h.width+c],h.samples[r1*h.width+c1],cx-c),cy-r);
  return {height,elevationFt:elevationCurveFt(height),water:height<0.2};
}

export function regionalAreaAt(geography:RegionalGeography,x:number,y:number):RegionalArea|undefined {
  return geography.areas.find(area=>pointInPolygon([x,y],area.visiblePolygon));
}
