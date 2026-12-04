/** Contours interpolate delivered terrain samples. Region and Local share this
 * geometry, so finer map detail never invents a hill, moves a shore or changes
 * physical heights. A missing/wet corner leaves a gap instead of bridging it.
 * Coordinates and contour levels stay in world feet, independent of the camera.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 19:15:14
 * Dependents: components/Worldforge/regionDraw.ts, systems/worldforge/local/localGeography.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {Pt} from '../submap/submapEngine';

export interface SurveyContourGrid {
  columns:number;
  rows:number;
  x:number;
  y:number;
  spacingXFt:number;
  spacingYFt:number;
  /** Null means water, unavailable terrain or a deliberately excluded sample. */
  sampleFt:(column:number,row:number)=>number|null;
}
export interface SurveyContour {
  elevationFt:number;
  segments:Array<[Pt,Pt]>;
}

export function buildSurveyContours(grid:SurveyContourGrid,intervalFt:number,step=1):SurveyContour[] {
  if(!Number.isFinite(intervalFt)||intervalFt<=0||!Number.isSafeInteger(step)||step<1)
    throw Error('Contours need a positive interval and whole sample step.');
  const levels=new Map<number,SurveyContour['segments']>();
  const point=(column:number,row:number):[number,number,number]|null=>{
    const height=grid.sampleFt(column,row);
    return height==null||!Number.isFinite(height)?null:
      [grid.x+column*grid.spacingXFt,grid.y+row*grid.spacingYFt,height];
  };
  for(let row=0;row<grid.rows-1;row+=step)for(let column=0;column<grid.columns-1;column+=step){
    // Include the last strip even when the sampling stride does not divide it.
    const right=Math.min(column+step,grid.columns-1),bottom=Math.min(row+step,grid.rows-1);
    // A coarse stride must not draw across a small wet/unknown patch between
    // its corners. Leave a conservative gap along the actual delivered mask.
    let complete=true;
    for(let r=row;r<=bottom&&complete;r++)for(let c=column;c<=right;c++){
      const height=grid.sampleFt(c,r);if(height==null||!Number.isFinite(height)){complete=false;break;}
    }
    if(!complete)continue;
    const a=point(column,row),b=point(right,row),c=point(right,bottom),d=point(column,bottom);
    for(const corners of [[a,b,c],[a,c,d]]){
      if(corners.some(p=>p===null))continue;
      const triangle=corners as Array<[number,number,number]>;
      const low=Math.min(...triangle.map(p=>p[2])),high=Math.max(...triangle.map(p=>p[2]));
      if(!Number.isSafeInteger(Math.ceil(low/intervalFt))||!Number.isSafeInteger(Math.floor(high/intervalFt)))
        throw Error('Contour levels exceed supported world-foot precision.');
      // Equality belongs to the upper side. A flat triangle creates no line.
      for(let index=Math.ceil(low/intervalFt);index*intervalFt<=high;index++){
        const level=index*intervalFt,hits:Pt[]=[];
        triangle.forEach((p,i)=>{
          const q=triangle[(i+1)%3];
          if((p[2]<level)===(q[2]<level))return;
          const t=(level-p[2])/(q[2]-p[2]);
          hits.push([p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])]);
        });
        if(hits.length!==2||Math.hypot(hits[0][0]-hits[1][0],hits[0][1]-hits[1][1])<1e-8)continue;
        if(!levels.has(level))levels.set(level,[]);
        levels.get(level)!.push([hits[0],hits[1]]);
      }
    }
  }
  return [...levels].sort(([a],[b])=>a-b).map(([elevationFt,segments])=>({elevationFt,segments}));
}
