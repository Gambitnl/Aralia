/** Connect proposed bridge construction to the public streets already authored
 * by its town. These are bounded virtual body traces, not actor movement or
 * construction/save admission. A dry, clear route grants no private access.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 07:09:35
 * Dependents: components/World3D/World3DDemo.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {sampleGroundChunk, type GroundDeck, type GroundWorld} from '../worldforge/bridge/groundChunkLoader';
import {footprintRouteDistance, pointInsideFootprint} from '../worldforge/props/propFootprint';
import {groundWaterMovementAt} from '../worldforge/bridge/groundWaterMovement';
import {buildDeckMesh} from './deckGeometry';
import {createMountedDeckWalkingSurfaces, groundWalkHeight, isGroundBodyClear, resolveGroundWalk, type GroundBodyFootprint} from './groundBuildingMotion';
import {bridgeApproachFootprint} from './bridgeApproachProfile';
import type {BridgeConstructionCandidate} from './bridgeConstructionFit';
import {resolutionForLod, WORLD3D_CONFIG} from './config';
import type {LoadedChunk} from './types';

type Point={x:number;z:number};
export interface BridgeConnectionBody {standingHeightM:number;radiusM:number;footprint?:GroundBodyFootprint}
export type BridgePublicConnectionCheck={ok:true;starts:{xM:number;zM:number;yM:number}[]}|{ok:false;reason:string;point?:{xM:number;zM:number;yM:number};depthM?:number;error?:string};

/** Keep the actual street bend, plus two adjacent segments at either end.
 * A segment crossing the quad counts even without an interior road vertex.
 * A street merely grazing one bank is not a bank-to-bank connection. */
export function bridgeStreetConnections(corners:readonly Point[],roads:GroundWorld['roads']):Point[][] {
  if(corners.length!==4||!corners.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.z)))return [];
  const length=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.z-a.z);
  const a=length(corners[0],corners[1])>=length(corners[1],corners[2])?[corners[0],corners[1]]:[corners[1],corners[2]];
  const span=length(a[0],a[1]);if(span<1)return [];
  const along=(p:Point)=>((p.x-a[0].x)*(a[1].x-a[0].x)+(p.z-a[0].z)*(a[1].z-a[0].z))/(span*span);
  const paths:Point[][]=[];
  for(const road of roads){
    if(road.points.length<2||!road.points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.z)))continue;
    let start=-1;
    const finish=(last:number)=>{
      const points=road.points.slice(Math.max(0,start-2),Math.min(road.points.length,last+4));
      if(points.length>64)return;
      const ts=points.map(along);
      if(Math.min(...ts)>.25||Math.max(...ts)<.75)return;
      paths.push(points.map(p=>({...p})));
    };
    for(let i=0;i<road.points.length-1;i++){
      const hit=footprintRouteDistance(corners,road.points[i],road.points[i+1])<=1e-8;
      if(hit&&start<0)start=i;
      if(!hit&&start>=0){finish(i-1);start=-1;}
    }
    if(start>=0)finish(road.points.length-2);
  }
  return paths;
}

/** A street that joins through a bridge's side needs supported fill there.
 * Source road points choose sides; no race, household or occupation guesses
 * replace the actual spatial connection. End-cap-only streets keep v1. */
export function bridgeStreetSideLandings(corners:readonly Point[],paths:readonly Point[][])
  : [{left:boolean;right:boolean},{left:boolean;right:boolean}] {
  if(corners.length!==4||!corners.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.z)))return [{left:false,right:false},{left:false,right:false}];
  const length=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.z-a.z);
  const [a,b]=length(corners[0],corners[1])>=length(corners[1],corners[2])
    ? [[corners[0],corners[1]],[corners[3],corners[2]]] : [[corners[1],corners[2]],[corners[0],corners[3]]];
  const span=length(a[0],a[1]),width=length(a[0],b[0]);
  const sides:[{left:boolean;right:boolean},{left:boolean;right:boolean}]=[{left:false,right:false},{left:false,right:false}];
  for(const p of paths.flat()){
    const t=((p.x-a[0].x)*(a[1].x-a[0].x)+(p.z-a[0].z)*(a[1].z-a[0].z))/(span*span);
    const cross=((p.x-a[0].x)*(b[0].x-a[0].x)+(p.z-a[0].z)*(b[0].z-a[0].z))/width;
    if(t<0||t>1)continue;
    const end=t<.5?0:1;
    // A road vertex may sit exactly on the edge before its next segment turns
    // sideways. Its source boundary contact still needs the side connection.
    if(cross<=1e-8)sides[end].left=true;if(cross>=width-1e-8)sides[end].right=true;
  }
  return sides;
}

/** Trace every 4 cm with unchanged buildings, closed doors, candidate deck
 * solids and source water. Starting on a private floor or the riverbed cannot
 * qualify a public bridge. Refuse unknown water, wet feet and oversized windows
 * rather than inventing swimming, support or an unbounded world load. */
export function inspectBridgePublicConnections(ground:GroundWorld,deck:GroundDeck,candidate:BridgeConstructionCandidate,
  body:BridgeConnectionBody):BridgePublicConnectionCheck {
  if(!ground.decks.includes(deck)||![body.standingHeightM,body.radiusM].every(v=>Number.isFinite(v)&&v>0))return {ok:false,reason:'invalid-body-or-source'};
  const paths=bridgeStreetConnections(deck.cornersM,ground.roads);if(!paths.length)return {ok:false,reason:'no-public-connection'};
  const world={...ground,decks:ground.decks.map(d=>d===deck?{...d,cornersM:candidate.cornersM,approachProfile:candidate.profile}:d)};
  const bounds=[...paths.flat(),...bridgeApproachFootprint(candidate.profile)],s=WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const x0=Math.floor(Math.min(...bounds.map(p=>p.x))/s),x1=Math.floor(Math.max(...bounds.map(p=>p.x))/s);
  const z0=Math.floor(Math.min(...bounds.map(p=>p.z))/s),z1=Math.floor(Math.max(...bounds.map(p=>p.z))/s);
  if((x1-x0+1)*(z1-z0+1)>16)return {ok:false,reason:'connection-window-budget'};
  const chunks:LoadedChunk[]=[];
  try {
    for(let cy=z0;cy<=z1;cy++)for(let cx=x0;cx<=x1;cx++)chunks.push({cx,cy,lod:'full',bundle:{
      decks:buildDeckMesh(sampleGroundChunk(world,cx,cy,resolutionForLod('full')))}} as LoadedChunk);
  } catch(error){return {ok:false,reason:'source-mesh-unavailable',error:String(error)};}
  const surfaces=createMountedDeckWalkingSurfaces();surfaces.updateLoaded(chunks);
  const refusalAt=(p:{xM:number;zM:number;yM:number}):Exclude<BridgePublicConnectionCheck,{ok:true}>|undefined=>{
    if(world.buildings.some(b=>pointInsideFootprint({x:p.xM,z:p.zM},b.cornersM)))return {ok:false,reason:'private-floor',point:p};
    const water=groundWaterMovementAt(world,p,{standingHeightM:body.standingHeightM});
    if(water.mode!=='dry')return {ok:false,reason:water.reason==='unknown-water'?'unknown-water':'wet-feet',point:p,depthM:water.depthM};
  };
  type Foot={xM:number;zM:number;yM:number};
  const trace=(points:Point[],from:Foot):{ok:true;foot:Foot}|Exclude<BridgePublicConnectionCheck,{ok:true}>=>{
    let pose={...from};
    for(const target of points.slice(1)){
      const start={...pose},dx=target.x-start.xM,dz=target.z-start.zM,n=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.04));
      for(let step=1;step<=n;step++){
        const point={xM:start.xM+dx*step/n,zM:start.zM+dz*step/n};
        const next=resolveGroundWalk(world,pose,point,undefined,surfaces,body.standingHeightM,body.radiusM,body.footprint);
        if(next.blocked||Math.hypot(next.xM-point.xM,next.zM-point.zM)>1e-6)return {ok:false,reason:next.blockedReason??'walk-refused',point:next};
        const refusal=refusalAt(next);if(refusal)return refusal;
        pose=next;
      }
    }
    return {ok:true,foot:pose};
  };
  const starts:Foot[]=[];
  for(const path of paths){
    const first=path[0],point={xM:first.x,zM:first.z};
    // This is a NEW construction survey, not recovery of accepted feet. A
    // context endpoint can itself be on another bridge. Enumerate its actual
    // supported dry layers; never assume a terrain seed proves that public
    // road is underwater, or apply the selected height to an existing actor.
    const heights=[groundWalkHeight(world,point,undefined,surfaces),...surfaces.surfaceHeightsAt(first.x,first.z)]
      .filter((y,i,a)=>Number.isFinite(y)&&a.findIndex(v=>Math.abs(v-y)<1e-6)===i);
    let accepted=false,last:Exclude<BridgePublicConnectionCheck,{ok:true}>={ok:false,reason:'no-clear-dry-stance'};
    for(const yM of heights){
      const start={...point,yM},refusal=refusalAt(start);
      if(refusal){last=refusal;continue;}
      const footprint=body.footprint??{minXM:-body.radiusM,maxXM:body.radiusM,minZM:-body.radiusM,maxZM:body.radiusM,yawRad:0};
      if(!isGroundBodyClear(world,start,body.standingHeightM,footprint,undefined,surfaces))continue;
      const forward=trace(path,start);if(!forward.ok){last=forward;continue;}
      // Reverse from the layer actually reached, rather than inventing a
      // second fresh ground stance beneath an overhead road at the far end.
      const reverse=trace([...path].reverse(),forward.foot);if(!reverse.ok){last=reverse;continue;}
      if(Math.abs(reverse.foot.yM-yM)>.025){last={ok:false,reason:'different-return-layer',point:reverse.foot};continue;}
      starts.push(start);accepted=true;break;
    }
    if(!accepted)return last;
  }
  return {ok:true,starts};
}

export function bridgePublicConnectionsFit(ground:GroundWorld,deck:GroundDeck,candidate:BridgeConstructionCandidate,
  body:BridgeConnectionBody):boolean {
  return inspectBridgePublicConnections(ground,deck,candidate,body).ok;
}
