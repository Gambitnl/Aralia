/** Carry a copied, source-aligned bed window beside
 * ChunkData, so water coverage/depth does not depend on terrain LOD. Existing
 * source heights own the bed; river widths, positions and waterlines are inputs
 * from the existing clipper. Native polygon lakes now share a source-conforming
 * terrain policy; legacy packets retain their existing displayed-bed rule. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 11:52:35
 * Dependents: systems/world3d/chunkBundle.ts, systems/world3d/waterGeometry.ts, systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {ChunkData,TerrainMesh} from '../../world3d/types';
import {refineTerrainForFooting} from '../../world3d/terrainFootingDetail';
import type {GroundWorld} from './groundChunkLoader';
import {GROUND_METERS_PER_CELL} from './groundWorldAdapter';
import {WORLD3D_CONFIG,heightToMeters} from '../../world3d/config';
export interface RibbonBedPatch {
 kind:'ground-ribbon-bed-v1';cx:number;cy:number;
 sourceCols:number;sourceRows:number;spacingM:number;
 originCol:number;originRow:number;cols:number;rows:number;
 source:{artifactSeedPath:string|null;groundShapesJson:string};
 /** Float64 preserves the original JS encoded-height values at wet/dry ties.
  * This buffer is a COPY: worker transfer must never detach source terrain. */
 heights:Float64Array;
}
type CandidateChunk=ChunkData;
const M=WORLD3D_CONFIG.METERS_PER_CELL;
const qualified=(r:ChunkData['rivers'][number])=>r.waterlineY?.length===r.points.length&&r.waterlineY.every(Number.isFinite);

export function attachRibbonBed(ground:GroundWorld,data:ChunkData):CandidateChunk {
 // Native production declares its path even when there is no river. Missing
 // native samples cannot masquerade as a legacy continent or dry chunk.
 const source={artifactSeedPath:ground.artifactSeedPath??null,groundShapesJson:JSON.stringify(ground.groundShapes??[])};
 const tiles=lakeTerrainTiles(ground,data);
 const native:CandidateChunk={...data,groundRibbonMode:'native-source-bed-v1',groundRibbonSource:source,groundLakeTerrainTiles:tiles};
 if(data.rivers.some(r=>!qualified(r)))throw Error('Native river waterline unavailable');
 const ribbons=data.rivers.filter(qualified);if(!ribbons.length&&!tiles.length)return native;
 if(!Number.isSafeInteger(ground.cols)||ground.cols<2||!Number.isSafeInteger(ground.rows)||ground.rows<2||ground.heights.length!==ground.cols*ground.rows)throw Error('Invalid source bed dimensions');
 // Polygon terrain consumes the same copied source window as water. Include
 // the chunk plus the existing one-cell sample halo, never the whole world.
 const size=WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
 let minX=tiles.length?data.cx*size-GROUND_METERS_PER_CELL:Infinity,minZ=tiles.length?data.cy*size-GROUND_METERS_PER_CELL:Infinity;
 let maxX=tiles.length?(data.cx+1)*size+GROUND_METERS_PER_CELL:-Infinity,maxZ=tiles.length?(data.cy+1)*size+GROUND_METERS_PER_CELL:-Infinity;
 for(const r of ribbons){const radius=Math.max(...r.width.map(w=>w*M/2));if(!Number.isFinite(radius)||radius<0)throw Error('Invalid authored ribbon width');for(const p of r.points){if(!Number.isFinite(p.x)||!Number.isFinite(p.y))throw Error('Invalid authored ribbon point');minX=Math.min(minX,p.x*M-radius);maxX=Math.max(maxX,p.x*M+radius);minZ=Math.min(minZ,p.y*M-radius);maxZ=Math.max(maxZ,p.y*M+radius);}}
 const clamp=(v:number,max:number)=>Math.max(0,Math.min(max,v));
 const originCol=clamp(Math.floor(minX/GROUND_METERS_PER_CELL),ground.cols-1),originRow=clamp(Math.floor(minZ/GROUND_METERS_PER_CELL),ground.rows-1);
 const cols=clamp(Math.floor(maxX/GROUND_METERS_PER_CELL)+1,ground.cols-1)-originCol+1,rows=clamp(Math.floor(maxZ/GROUND_METERS_PER_CELL)+1,ground.rows-1)-originRow+1;
 // Refuse an unexpectedly unbounded packet rather than silently truncating it.
 // This is a per-chunk safety fence, not a whole-world transport budget.
 if(!Number.isSafeInteger(cols*rows)||cols*rows>1_000_000)throw Error('Source bed packet exceeds per-chunk capacity');
 const heights=new Float64Array(cols*rows);
 for(let z=0;z<rows;z++)for(let x=0;x<cols;x++){const h=ground.heights[(originRow+z)*ground.cols+originCol+x];if(!Number.isFinite(h))throw Error('Nonfinite source bed');heights[z*cols+x]=h;}
 return {...native,groundRibbonBed:{kind:'ground-ribbon-bed-v1',cx:data.cx,cy:data.cy,sourceCols:ground.cols,sourceRows:ground.rows,spacingM:GROUND_METERS_PER_CELL,originCol,originRow,cols,rows,heights,source:{...source}}};
}

export function validateRibbonBed(data:CandidateChunk):void {
 if(data.groundRibbonMode==='legacy-continent'){if(data.groundRibbonBed||data.groundLakeTerrainTiles!==undefined)throw Error('Legacy path contains native bed');return;}
 if(data.groundRibbonMode!=='native-source-bed-v1'||!data.groundRibbonSource)throw Error('Water source mode unavailable');
 if(data.rivers.some(r=>!qualified(r)))throw Error('Native river waterline unavailable');
 const tiles=data.groundLakeTerrainTiles;
 if(tiles!==undefined&&(!Array.isArray(tiles)||tiles.length>100||tiles.some(t=>!Number.isSafeInteger(t.x)||!Number.isSafeInteger(t.z))||new Set(tiles.map(t=>t.x+'|'+t.z)).size!==tiles.length))throw Error('Invalid native lake terrain tiles');
 const p=data.groundRibbonBed;if(!p){if(data.rivers.length||tiles?.length)throw Error('Native water bed unavailable');return;}
 if(!data.groundRibbonSource||p.source?.artifactSeedPath!==data.groundRibbonSource.artifactSeedPath||p.source?.groundShapesJson!==data.groundRibbonSource.groundShapesJson)throw Error('Mismatched source record labels');
 if(p.cols*p.rows>1_000_000)throw Error('Source bed packet exceeds per-chunk capacity');
 if(p.kind!=='ground-ribbon-bed-v1'||p.cx!==data.cx||p.cy!==data.cy||p.spacingM!==GROUND_METERS_PER_CELL||![p.cols,p.rows,p.sourceCols,p.sourceRows].every(n=>Number.isSafeInteger(n)&&n>0)||![p.originCol,p.originRow].every(n=>Number.isSafeInteger(n)&&n>=0)||p.originCol+p.cols>p.sourceCols||p.originRow+p.rows>p.sourceRows||!(p.heights instanceof Float64Array)||p.heights.length!==p.cols*p.rows||!p.heights.every(Number.isFinite))throw Error('Invalid or mismatched source bed packet');
}

export function ribbonBedHeightAt(data:CandidateChunk,gx:number,gz:number,fallback:()=>number):number {
 const p=data.groundRibbonBed;if(!p)return fallback();
 // Beyond the actual source window, the existing far-shell/edge-drop sampler
 // retains ownership. A clamped copy must not invent a continued canonical bed.
 if(gx*M<0||gz*M<0||gx*M>(p.sourceCols-1)*p.spacingM||gz*M>(p.sourceRows-1)*p.spacingM)return fallback();
 const x=Math.max(0,Math.min(p.sourceCols-1,gx*M/p.spacingM)),z=Math.max(0,Math.min(p.sourceRows-1,gz*M/p.spacingM));
 const x0=Math.floor(x),z0=Math.floor(z),x1=Math.min(p.sourceCols-1,x0+1),z1=Math.min(p.sourceRows-1,z0+1),tx=x-x0,tz=z-z0;
 const h=(c:number,r:number)=>{const i=c-p.originCol,j=r-p.originRow;if(i<0||j<0||i>=p.cols||j>=p.rows)throw Error('Ribbon vertex escapes source bed packet');const value=p.heights[j*p.cols+i];if(!Number.isFinite(value))throw Error('Invalid source bed sample');return value;};
 return heightToMeters((h(x0,z0)*(1-tx)+h(x1,z0)*tx)*(1-tz)+(h(x0,z1)*(1-tx)+h(x1,z1)*tx)*tz);
}

/** Source-feature tiles are world-aligned, including the still-water cell runs.
 * Neighboring display chunks select the same tiles at a shared border. Bounds
 * propose terrain detail only; water admission still reads emitted triangles. */
const LAKE_TILE_M=GROUND_METERS_PER_CELL*16;
const LAKE_INNER_M=LAKE_TILE_M/2;
const LAKE_OUTER_M=LAKE_INNER_M+GROUND_METERS_PER_CELL*2;
export interface GroundLakeTerrainTile {x:number;z:number}
function lakeTerrainTiles(ground:GroundWorld,data:ChunkData):GroundLakeTerrainTile[] {
 const size=WORLD3D_CONFIG.CHUNK_WORLD_SIZE,minX=data.cx*size,minZ=data.cy*size;
 const keys=new Map<string,GroundLakeTerrainTile>();
 const add=(a:number,b:number,c:number,d:number)=>{
  if(![a,b,c,d].every(Number.isFinite)||a>b||c>d)throw Error('Invalid native water feature bounds');
  if(b<minX-LAKE_OUTER_M||a>minX+size+LAKE_OUTER_M||d<minZ-LAKE_OUTER_M||c>minZ+size+LAKE_OUTER_M)return;
  const x0=Math.max(Math.floor(a/LAKE_TILE_M),Math.floor((minX-LAKE_OUTER_M)/LAKE_TILE_M));
  const x1=Math.min(Math.floor(b/LAKE_TILE_M),Math.floor((minX+size+LAKE_OUTER_M)/LAKE_TILE_M));
  const z0=Math.max(Math.floor(c/LAKE_TILE_M),Math.floor((minZ-LAKE_OUTER_M)/LAKE_TILE_M));
  const z1=Math.min(Math.floor(d/LAKE_TILE_M),Math.floor((minZ+size+LAKE_OUTER_M)/LAKE_TILE_M));
  if(![x0,x1,z0,z1].every(Number.isSafeInteger))throw Error('Native water feature grid unavailable');
  for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
   const cx=(x+.5)*LAKE_TILE_M,cz=(z+.5)*LAKE_TILE_M;
   if(cx+LAKE_OUTER_M<=minX||cx-LAKE_OUTER_M>=minX+size||cz+LAKE_OUTER_M<=minZ||cz-LAKE_OUTER_M>=minZ+size)continue;
   keys.set(x+'|'+z,{x,z});if(keys.size>100)throw Error('Native lake terrain exceeds per-chunk tile capacity');
  }
 };
 for(const body of ground.waterBodies??[]){
  if(body.drawnByRiverRibbon||body.kind==='sea')continue;
  const xs=body.pointsM.map(p=>p.x),zs=body.pointsM.map(p=>p.z);
  if(!xs.length)throw Error('Native water feature unavailable');
  add(Math.min(...xs),Math.max(...xs),Math.min(...zs),Math.max(...zs));
 }
 for(const run of ground.waterRuns??[]){
  if(!Number.isFinite(run.surfaceEnc))throw Error('Native still-water level unavailable');
  // A wet sample also affects its adjacent source cells. Include their real
  // terrain, not only the strip's row center, before selecting shared tiles.
  const h=GROUND_METERS_PER_CELL;
  add(run.minX-h,run.maxX+h,run.minZ-h,run.maxZ+h);
 }
 return [...keys.values()].sort((a,b)=>a.x-b.x||a.z-b.z);
}

/** Replace the existing terrain mesh in one bounded refinement pass. The
 * packet's copied bed owns heights and the same world-space tile union owns
 * blending on both sides of a chunk seam. No second terrain sheet is added. */
export function refineNativeLakeTerrain(data:ChunkData,mesh:TerrainMesh):TerrainMesh {
 const tiles=data.groundLakeTerrainTiles;if(!tiles?.length)return mesh;
 validateRibbonBed(data);
 const bed=data.groundRibbonBed!,size=WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
 const origin={x:data.cx*size,z:data.cy*size};
 const centers=tiles.map(t=>({x:(t.x+.5)*LAKE_TILE_M,z:(t.z+.5)*LAKE_TILE_M}));
 const loX=Math.max(origin.x,Math.min(...centers.map(p=>p.x-LAKE_OUTER_M)));
 const hiX=Math.min(origin.x+size,Math.max(...centers.map(p=>p.x+LAKE_OUTER_M)));
 const loZ=Math.max(origin.z,Math.min(...centers.map(p=>p.z-LAKE_OUTER_M)));
 const hiZ=Math.min(origin.z+size,Math.max(...centers.map(p=>p.z+LAKE_OUTER_M)));
 // Half-source-cell sampling retains every native grid line and is finer
 // than all current display LODs. Quarter-cell overlay intersections exceeded
 // the existing mesh cap on broad lakes; the physical source stays unchanged.
 const step=GROUND_METERS_PER_CELL/2;
 const ix=Math.floor(loX/step),iz=Math.floor(loZ/step);
 const cells=Math.max(Math.ceil(hiX/step)-ix,Math.ceil(hiZ/step)-iz);
 if(cells<=0)return mesh;
 const side=cells*step,radius=side/2;
 const maxX=(bed.sourceCols-1)*bed.spacingM,maxZ=(bed.sourceRows-1)*bed.spacingM;
 const blendAt=(x:number,z:number)=>{
  if(x<0||z<0||x>maxX||z>maxZ)return 0;
  let result=0;
  for(const p of centers){
   const r=Math.max(Math.abs(x-p.x),Math.abs(z-p.z));
   const t=Math.max(0,Math.min(1,(LAKE_OUTER_M-r)/(LAKE_OUTER_M-LAKE_INNER_M)));
   result=Math.max(result,t*t*(3-2*t));
  }return result;
 };
 const clamp=(v:number,hi:number)=>Math.max(0,Math.min(hi,v));
 return refineTerrainForFooting(mesh,origin,{
  centerX:ix*step+radius,centerZ:iz*step+radius,innerRadius:0,outerRadius:radius,
  // A tiny arithmetic guard keeps the declared world lattice from gaining an
  // extra cell through ceil roundoff. The resulting step is still side/cells.
  maxEdgeM:step*Math.SQRT2*(1+1e-12),blendAt,
  heightAt:(x,z)=>ribbonBedHeightAt(data,clamp(x,maxX)/M,clamp(z,maxZ)/M,()=>{throw Error('Native lake terrain bed unavailable');}),
 });
}
