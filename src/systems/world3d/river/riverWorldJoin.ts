// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 17:21:30
 * Dependents: components/World3D/World3DScene.tsx, components/World3D/water/riverWorldSite.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {corridorCenterAt} from './riverWorldBed';
import type {RiverSolverGrid} from './riverSolver';

interface Join {
  origin:{x:number;z:number};
  yaw:number;
  x0:number;
  x1:number;
  corridor?:{course:ReadonlyArray<readonly [number,number]>;halfM:number};
}
export type RiverEnds = readonly [number|null,number|null];

// The sheet has vertices at cell centres. Its last wet cross section, not
// the outer edge of the simulation domain, is the geometric boundary.
// Median excludes thin high bank cells and preserves each end's own slope.
export function riverEndLevels(grid:RiverSolverGrid,surface:Float32Array,datum:number,cut:Join):RiverEnds {
  const {nx,nz,dx,z0}=grid;
  const level=(i:number,x:number)=>{
    if(!cut.corridor)return null;
    const center=corridorCenterAt(cut.corridor.course,x);
    const ys:number[]=[];
    for(let j=0;j<nz;j++){
      const y=surface[j*nx+i];
      if(Number.isFinite(y) && Math.abs(z0+(j+.5)*dx-center)<cut.corridor.halfM)ys.push(y);
    }
    if(!ys.length)return null;
    ys.sort((a,b)=>a-b);
    return datum+ys[Math.floor(ys.length/2)];
  };
  return [level(0,cut.x0),level(nx-1,cut.x1)];
}

// Build once per chunk/reach. Only the narrow strips at the endpoints are
// updated when a water picture arrives. Never mutate the shared source mesh.
export function riverJoinVertices(positions:Float32Array,flow:Float32Array|undefined,x:number,z:number,cut:Join) {
  const vertices:{at:number;end:0|1;weight:number}[]=[];
  if(!flow || !cut.corridor)return vertices;
  const c=Math.cos(cut.yaw),s=Math.sin(cut.yaw);
  for(let i=0;i<positions.length/3;i++){
    if(!flow[i*2]&&!flow[i*2+1])continue;
    const rx=positions[i*3]+x-cut.origin.x,rz=positions[i*3+2]+z-cut.origin.z;
    const lx=c*rx+s*rz,lz=c*rz-s*rx;
    const end=lx<(cut.x0+cut.x1)/2 ? 0 : 1;
    const edge=end===0?cut.x0:cut.x1;
    const distance=Math.abs(lx-edge);
    if(distance>=60 || Math.abs(lz-corridorCenterAt(cut.corridor.course,lx))>cut.corridor.halfM)continue;
    // Fully match the crossing triangles (ribbon rows spaced at most 2 m).
    const t=Math.max(0,(distance-4)/56);
    vertices.push({at:i*3+1,end,weight:1-t*t*(3-2*t)});
  }
  return vertices;
}
