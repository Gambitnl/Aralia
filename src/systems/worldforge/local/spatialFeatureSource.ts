/** Explicit opt-in source for shared wilderness detail. A fixed global tile
 * owns its recipe; the inspecting parent never chooses its plants. Existing
 * generateLocal recipes, saved frames and live arrival remain unchanged.
 * Retained overlays are detached; physical-source admission remains required
 * before gameplay adoption. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 08/11/2026, 12:24:35
 * Dependents: None (Orphan)
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {FmgWorldResult} from '../fmg/generateWorld';
import type {BoundsFt} from '../units';
import type {LocalFeature} from '../artifacts';
import {FEET_PER_FMG_PIXEL} from '../adapter/atlasArtifact';
import {generateRegionFromSource,requireTerrainSourceRevision,type TerrainSourceRevision} from '../region/terrainSource';
import {worldCellAtPoint} from '../provenance/worldCell';
import {rootSeedPath} from '../seedPath';
import {generateLocal} from './generateLocal';
import {WINDOW_FT,windowKey,windowOrigin} from './localeWindow';
import {atlasGroundAddressFromDrilldown,type AtlasGroundDrilldown} from '../leaf3d/atlasGroundDrilldown';
import {applyDeltas} from '../delta/applyDeltas';
import type {WorldDelta} from '../delta/types';

export const SPATIAL_FEATURE_SOURCE_VERSION=1 as const;
export interface SpatialFeatureProjection {
  version:typeof SPATIAL_FEATURE_SOURCE_VERSION;
  features:LocalFeature[];
  featureOwners:string[];
}
export interface SpatialFeatureSourceOptions {
  maxCachedTiles?:number;
  /** Ordered, already-qualified original receipts. Admission must retain this
   * order; appending an identical source cannot replace an existing owner. */
  retained?:readonly {drilldown:AtlasGroundDrilldown;terrainRevision:TerrainSourceRevision}[];
  /** Original unowned feature edits replay against their original artifact
   * before cropping. Owned version2 edits replay on the composed Local later. */
  legacyDeltas?:readonly WorldDelta[];
}
const inside=(b:BoundsFt,f:{x:number;y:number})=>f.x>=b.x&&f.x<b.x+b.width&&f.y>=b.y&&f.y<b.y+b.height;
function overlap(a:BoundsFt,b:BoundsFt):BoundsFt|null {
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y),width=Math.min(a.x+a.width,b.x+b.width)-x,
    height=Math.min(a.y+a.height,b.y+b.height)-y;
  return width>0&&height>0?{x,y,width,height}:null;
}
function canonical(value:unknown):unknown {
  if(value===null||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(canonical);
  if(Object.getPrototypeOf(value)!==Object.prototype)throw Error('Retained feature payload needs an explicit source reader.');
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical((value as Record<string,unknown>)[key])]));
}
function prepareRetained(worldSeed:number,revision:TerrainSourceRevision,options:SpatialFeatureSourceOptions){
  const sources=(options.retained??[]).map(input=>{
    // Reuse the normal exact-receipt guard. This validates lineage, not a new
    // gameplay arrival or permission to change a resident's physical source.
    const address=atlasGroundAddressFromDrilldown(input.drilldown),local=input.drilldown.local;
    if(address.worldSeed!==worldSeed||input.terrainRevision!==revision)throw Error('Retained features belong to another world or terrain source.');
    if(![local.bounds.x,local.bounds.y,local.bounds.width,local.bounds.height].every(Number.isFinite)
      ||local.bounds.width<=0||local.bounds.height<=0)throw Error('Retained feature bounds are unsupported.');
    const edits=(options.legacyDeltas??[]).filter(d=>d.featureOwnerKey===undefined
      &&['remove-feature','set-feature-state','add-feature'].includes(d.operation.kind));
    const replay=applyDeltas(local,edits);
    if(replay.warnings.length)throw Error('Retained feature edits need source resolution; original records are unchanged.');
    const features=structuredClone(replay.artifact.features),bounds={...local.bounds};
    if(features.some(f=>f.ownerKey!==undefined||!Number.isSafeInteger(f.id)||!Number.isFinite(f.x)||!Number.isFinite(f.y)||!inside(bounds,f))
      ||new Set(features.map(f=>f.id)).size!==features.length)throw Error('Retained features need an explicit source reader; originals are unchanged.');
    const ownerKey='wf-retained-feature:v1:'+JSON.stringify([worldSeed,revision,address.atlasCellId,
      address.regionAnchorBurgId??null,address.regionSeedPath,address.regionBounds,address.localSeedPath,address.localBounds]);
    return {bounds,features,ownerKey};
  });
  // Contradictory historical frames cannot both describe one place. Preserve
  // them and refuse a composite instead of choosing a preferred-looking scene.
  for(let i=0;i<sources.length;i++)for(let j=0;j<i;j++){
    const shared=overlap(sources[i].bounds,sources[j].bounds);if(!shared)continue;
    const rows=(s:typeof sources[number])=>s.features.filter(f=>inside(shared,f)).sort((a,b)=>a.id-b.id).map(canonical);
    if(JSON.stringify(rows(sources[i]))!==JSON.stringify(rows(sources[j])))throw Error('Retained feature sources disagree in their overlap; originals are unchanged.');
  }
  return sources;
}

/** No selected cell, camera or party state is accepted by this producer.
 * Its bounded cache contains derived tiles only, never saved world authority. */
export function createSpatialFeatureSource(atlas:FmgWorldResult,worldSeed:number,terrainRevision:TerrainSourceRevision,
  options:SpatialFeatureSourceOptions={}) {
  if(!Number.isSafeInteger(worldSeed)||worldSeed<0)throw Error('A full valid world identity is required for feature ownership.');
  const revision=requireTerrainSourceRevision(terrainRevision),capacity=options.maxCachedTiles??16;
  if(!Number.isSafeInteger(capacity)||capacity<1)throw Error('Feature cache capacity must be a positive integer.');
  const retained=prepareRetained(worldSeed,revision,options);
  const cells=atlas.pack.cells;
  // A containing Voronoi polygon must intersect the tile's rectangle. Its
  // bounding box is a conservative filter: extra candidates are harmless;
  // filtering by corner samples alone would miss narrow cells/biome islands.
  const cellBounds=cells.p.flatMap((point,id)=>{
    if(!point)return [];
    const vertices=(cells.v[id]??[]).map(v=>atlas.pack.vertices.p[v]).filter(p=>p&&p.every(Number.isFinite));
    if(!vertices.length)return [];
    const biome=Number(cells.biome?.[id]);
    if(!Number.isInteger(biome)||biome<0||biome>12)throw Error('This atlas has an unsupported feature biome.');
    return [{id,biome,minX:Math.min(...vertices.map(p=>p[0]))*FEET_PER_FMG_PIXEL,
      maxX:Math.max(...vertices.map(p=>p[0]))*FEET_PER_FMG_PIXEL,
      minY:Math.min(...vertices.map(p=>p[1]))*FEET_PER_FMG_PIXEL,maxY:Math.max(...vertices.map(p=>p[1]))*FEET_PER_FMG_PIXEL}];
  });
  if(!cellBounds.length)throw Error('This atlas has no spatial feature source.');
  const extent={minX:Math.min(...cellBounds.map(c=>c.minX)),maxX:Math.max(...cellBounds.map(c=>c.maxX)),
    minY:Math.min(...cellBounds.map(c=>c.minY)),maxY:Math.max(...cellBounds.map(c=>c.maxY))};
  type Tile={features:LocalFeature[];owners:string[]};
  const cache=new Map<string,Tile>();
  function tile(col:number,row:number):Tile {
    const key=windowKey(col,row),held=cache.get(key);
    if(held){cache.delete(key);cache.set(key,held);return held;}
    const origin=windowOrigin(col,row),center={x:origin.x+WINDOW_FT/2,y:origin.y+WINDOW_FT/2};
    const candidates=cellBounds.filter(c=>c.minX<=origin.x+WINDOW_FT&&c.maxX>=origin.x
      &&c.minY<=origin.y+WINDOW_FT&&c.maxY>=origin.y);
    const result:Tile={features:[],owners:[]};
    if(candidates.length){
      const anchor=worldCellAtPoint(atlas.pack,center.x/FEET_PER_FMG_PIXEL,center.y/FEET_PER_FMG_PIXEL);
      const region=generateRegionFromSource(atlas,anchor,rootSeedPath(worldSeed),{
        feetPerPixel:FEET_PER_FMG_PIXEL,resolutionFt:100,world:atlas,
        windowCenterPx:[center.x/FEET_PER_FMG_PIXEL,center.y/FEET_PER_FMG_PIXEL],
        // A tile center is not a settlement. Never manufacture dry ground here.
        applySettlementFloor:false,
      },revision);
      const ids=candidates.map(c=>c.id);
      for(const biome of [...new Set(candidates.map(c=>c.biome))].sort((a,b)=>a-b)){
        // This explicit recipe namespace includes the full world identity,
        // terrain source, fixed tile and biome profile. Keep version1 frozen;
        // any future placement change needs another explicit source version.
        const ownerKey='wf-feature-source:v1:'+JSON.stringify([worldSeed,revision,col,row,anchor,biome]);
        result.owners.push(ownerKey);
        const local=generateLocal(region,center,region.seedPath,{biomeId:biome});
        for(const f of local.features){
          if(f.x<extent.minX||f.x>=extent.maxX||f.y<extent.minY||f.y>=extent.maxY)continue;
          const cell=worldCellAtPoint(atlas.pack,f.x/FEET_PER_FMG_PIXEL,f.y/FEET_PER_FMG_PIXEL,ids);
          if(cell>=0&&Number(cells.biome?.[cell])===biome)result.features.push({...f,ownerKey});
        }
      }
    }
    cache.set(key,result);
    while(cache.size>capacity)cache.delete(cache.keys().next().value!);
    return result;
  }
  return {
    project(bounds:BoundsFt):SpatialFeatureProjection {
      const endX=bounds.x+bounds.width,endY=bounds.y+bounds.height;
      if(![bounds.x,bounds.y,bounds.width,bounds.height,endX,endY].every(Number.isFinite)
        ||bounds.width<=0||bounds.height<=0||endX<=bounds.x||endY<=bounds.y)throw Error('Choose a finite positive feature window.');
      const features:LocalFeature[]=[],owners:string[]=[];
      for(let i=0;i<retained.length;i++){
        const source=retained[i];if(!overlap(source.bounds,bounds))continue;
        owners.push(source.ownerKey);
        for(const f of source.features)if(inside(bounds,f)&&!retained.slice(0,i).some(earlier=>inside(earlier.bounds,f)))
          features.push({...f,ownerKey:source.ownerKey});
      }
      const firstCol=Math.floor(bounds.x/WINDOW_FT),lastCol=Math.ceil(endX/WINDOW_FT)-1;
      const firstRow=Math.floor(bounds.y/WINDOW_FT),lastRow=Math.ceil(endY/WINDOW_FT)-1;
      for(let row=firstRow;row<=lastRow;row++)for(let col=firstCol;col<=lastCol;col++){
        const source=tile(col,row);owners.push(...source.owners);
        for(const f of source.features)if(inside(bounds,f)&&!retained.some(old=>inside(old.bounds,f)))features.push(f);
      }
      // A caller may edit its detached artifact. Never let that edit poison a
      // later visit's cached recipe, including nested feature payloads.
      return {version:SPATIAL_FEATURE_SOURCE_VERSION,features:structuredClone(features),featureOwners:[...new Set(owners)]};
    },
  };
}
