/** Propose a small stone surface over a wet public-road depression.
 * The existing ford-stone mesh supplies both drawing and walking support.
 * This does not alter terrain, admit construction into a save, or grant access.
 * Callers must still prove complete routes, real bodies and hydraulic behavior.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 08:07:07
 * Dependents: components/World3D/World3DDemo.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundDeck, GroundWorld} from '../worldforge/bridge/groundChunkLoader';
import {groundArtifactSeedPath} from '../worldforge/bridge/groundRecord';
import {inspectGroundWater} from '../worldforge/bridge/groundWaterSurfaceQuery';
import {footprintDistance} from '../worldforge/props/propFootprint';
import {groundSurfaceYM} from './groundSurfaceYM';
import {DECK_THICK_M} from './deckGeometry';

export interface RoadStoneRequest {
  sourceKey:string; sourceRevision:string;
  xM:number; zM:number; lengthM:number; widthM:number; yawRad:number; topY:number;
}
export type RoadStoneProposal = {ok:true; deck:GroundDeck; sourceKey:string; sourceRevision:string}
  | {ok:false; reason:string};

/** Bounds intentionally describe a small repair proposal, not a replacement
 * road generator. A larger or suspended structure needs its own engineering.
 * Samples include every edge and the interior; checking only the center would
 * miss a private foundation, an unsupported corner or a submerged edge.
 */
export function proposeRoadStone(ground:GroundWorld,request:RoadStoneRequest):RoadStoneProposal {
  const {xM,zM,lengthM,widthM,yawRad,topY}=request;
  if(![xM,zM,lengthM,widthM,yawRad,topY].every(Number.isFinite)
    ||lengthM<.6||widthM<.6||lengthM>4||widthM>4)return {ok:false,reason:'invalid-size-or-position'};
  if(!request.sourceKey||groundArtifactSeedPath(ground)!==request.sourceKey||!request.sourceRevision.trim())
    return {ok:false,reason:'unknown-source'};
  const c=Math.cos(yawRad),s=Math.sin(yawRad);
  const at=(a:number,b:number)=>({x:xM+c*a-s*b,z:zM+s*a+c*b});
  const cornersM=[at(-lengthM/2,-widthM/2),at(lengthM/2,-widthM/2),at(lengthM/2,widthM/2),at(-lengthM/2,widthM/2)];
  if(ground.buildings.some(b=>footprintDistance(cornersM,b.cornersM)<.6))return {ok:false,reason:'occupied-footprint'};
  const onRoad=(p:{x:number;z:number})=>ground.roads.some(r=>r.points.slice(1).some((b,i)=>{
    const a=r.points[i],dx=b.x-a.x,dz=b.z-a.z;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/(dx*dx+dz*dz||1)));
    return Number.isFinite(r.widthM)&&r.widthM>0&&Math.hypot(p.x-a.x-t*dx,p.z-a.z-t*dz)<=r.widthM/2;
  }));
  const nx=Math.ceil(lengthM/.25),nz=Math.ceil(widthM/.25);
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){
    const p=at(lengthM*(i/nx-.5),widthM*(j/nz-.5));
    if(!onRoad(p))return {ok:false,reason:'outside-public-road'};
    const groundY=groundSurfaceYM(ground,p.x,p.z);
    // Use the mesh's own slab thickness. Changing the renderer cannot silently
    // leave this proposal floating above the bed with an invented foundation.
    if(!Number.isFinite(groundY)||topY-DECK_THICK_M>groundY-.02)return {ok:false,reason:'unsupported-foundation'};
    const water=inspectGroundWater(ground,p.x,p.z);
    if(water.status!=='valid')return {ok:false,reason:'unknown-water'};
    if(water.surfaceY!==undefined&&(!Number.isFinite(water.surfaceY)||topY<water.surfaceY+.05))
      return {ok:false,reason:'submerged-surface'};
  }
  return {ok:true,deck:{kind:'fordStone',cornersM,topY},sourceKey:request.sourceKey,sourceRevision:request.sourceRevision};
}
