/** Check whether replacing one building introduces an obstacle into accepted
 * bodies. Widening an opening can also widen its leaf and overhead frame, so
 * unchanged floors or a smaller wall are not enough to preserve occupied space.
 *
 * This is a physical preflight for deliberate source admission. Its caller must
 * supply the authoritative accepted identities and their measured bodies. It
 * does not admit a source, move anyone, reset a route, grant access or qualify
 * furnished routes, door sweeps, camera comfort or save/reload continuity.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 19:15:50
 * Dependents: None (Orphan)
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '../worldforge/bridge/groundChunkLoader';
import {buildingsFor, isValidGroundBodyFootprint, type GroundBodyFootprint} from './groundBuildingMotion';
import {sweepActorBoxes, type ActorBody} from './actorPersonalSpace';

export interface AcceptedBuildingBody {
  id: string;
  xM: number; yM: number; zM: number;
  heightM: number;
  footprint: GroundBodyFootprint;
}
type Box = {x0: number; x1: number; y0: number; y1: number; z0: number; z1: number};
type CollisionBuilding = ReturnType<typeof buildingsFor>[number];
type Solid = CollisionBuilding['solids'][number];
export type BuildingReplacementClearance =
  | {ok: true; checkedIds: string[]; addedBoxes: number}
  | {ok: false; reason: 'different-world' | 'different-building' | 'changed-support'
      | 'missing-or-invalid-body' | 'invalid-geometry' | 'comparison-budget' | 'occupied-addition'; blockers?: string[]};

// Remove the legacy proxy padding before comparing actual timber/masonry.
// Measured bodies supply their own shape and margin through the shared SAT.
function solidBox(s: Solid): Box {
  return {x0: s.x-s.hx+.3, x1: s.x+s.hx-.3, y0: s.bottom, y1: s.top,
    z0: s.z-s.hz+.3, z1: s.z+s.hz-.3};
}
function subtract(a: Box, b: Box): Box[] {
  const x0=Math.max(a.x0,b.x0), x1=Math.min(a.x1,b.x1), y0=Math.max(a.y0,b.y0),
    y1=Math.min(a.y1,b.y1), z0=Math.max(a.z0,b.z0), z1=Math.min(a.z1,b.z1);
  if(x1<=x0 || y1<=y0 || z1<=z0) return [a];
  return [{...a,x1:x0}, {...a,x0:x1}, {...a,x0,x1,y1:y0}, {...a,x0,x1,y0:y1},
    {x0,x1,y0,y1,z0:a.z0,z1:z0}, {x0,x1,y0,y1,z0:z1,z1:a.z1}]
    .filter(b=>b.x1>b.x0 && b.y1>b.y0 && b.z1>b.z0);
}
function validSolid(s: Solid): boolean {
  return [s.x,s.z,s.hx,s.hz,s.bottom,s.top].every(Number.isFinite)
    && s.hx>.3 && s.hz>.3 && s.top>s.bottom;
}
/** Walking treats low supports as shin obstacles and permits small step-ups.
 * A former low slab cannot excuse a new torso-height leaf in the same volume.
 * These conservative height differences cover both production contact rules:
 * support low-body cutoff .45m versus ordinary .08m; stair step .22m versus .08m.
 */
function dominates(old: Solid, next: Solid): boolean {
  const extra = old.support && !next.support ? .37
    : old.stair && !next.stair && !next.support ? .14 : 0;
  return !old.tactical && old.bottom<=next.bottom && old.top>=next.top+extra;
}
function obstacle(box: Box, building: CollisionBuilding): ActorBody {
  const x=(box.x0+box.x1)/2, z=(box.z0+box.z1)/2,
    hx=(box.x1-box.x0)/2, hz=(box.z1-box.z0)/2,
    c=Math.cos(building.yaw), s=Math.sin(building.yaw);
  return {xM:building.x+x*c+z*s, zM:building.z-x*s+z*c, yM:box.y0,
    heightM:box.y1-box.y0, radiusM:Math.hypot(hx,hz),
    footprint:{minXM:-hx,maxXM:hx,minZM:-hz,maxZM:hz,yawRad:building.yaw}};
}

/** Refuse unrelated source changes rather than extrapolating a one-building
 * proof to different terrain, decks, props or people. Both grounds must be
 * immutable copies sharing their unchanged inputs, as the proposal owner builds
 * them. Required IDs come from accepted state, not from the visible mesh list.
 */
export function checkBuildingReplacementClearance(input: {
  before: GroundWorld; after: GroundWorld; buildingId: string;
  openDoors: ReadonlySet<string>; requiredIds: readonly string[];
  bodies: readonly AcceptedBuildingBody[];
}): BuildingReplacementClearance {
  const {before,after,buildingId,openDoors,requiredIds,bodies}=input;
  const keys=new Set([...Object.keys(before),...Object.keys(after)]);
  for(const key of keys) if(key!=='buildings'
    && (before as unknown as Record<string,unknown>)[key] !== (after as unknown as Record<string,unknown>)[key])
    return {ok:false,reason:'different-world'};
  const oldSites=before.buildings, newSites=after.buildings;
  const index=oldSites.findIndex(b=>b.id===buildingId);
  if(index<0 || oldSites.length!==newSites.length
    || oldSites.filter(b=>b.id===buildingId).length!==1 || newSites.filter(b=>b.id===buildingId).length!==1
    || newSites[index].id!==buildingId || oldSites.some((b,i)=>i!==index && b!==newSites[i]))
    return {ok:false,reason:'different-building'};
  const a=oldSites[index], b=newSites[index];
  for(const key of new Set([...Object.keys(a),...Object.keys(b)]))
    if(key!=='parts' && key!=='blueprintSignature'
      && (a as unknown as Record<string,unknown>)[key] !== (b as unknown as Record<string,unknown>)[key])
      return {ok:false,reason:'different-building'};
  if(!requiredIds.length || new Set(requiredIds).size!==requiredIds.length || bodies.length!==requiredIds.length
    || new Set(bodies.map(b=>b.id)).size!==bodies.length
    || requiredIds.some(id=>typeof id!=='string' || !id.trim() || !bodies.some(b=>b.id===id))
    || bodies.some(b=>![b.xM,b.yM,b.zM,b.heightM].every(Number.isFinite) || b.heightM<=0
      || !isValidGroundBodyFootprint(b.footprint))) return {ok:false,reason:'missing-or-invalid-body'};
  // The collision owner filters malformed footprint-less buildings. Locate by
  // the unchanged source order only after proving every source has that frame.
  if(oldSites.some(b=>b.cornersM.length<4) || newSites.some(b=>b.cornersM.length<4))
    return {ok:false,reason:'invalid-geometry'};
  const old=buildingsFor(before,openDoors)[index], next=buildingsFor(after,openDoors)[index];
  if(![old.x,old.z,old.yaw,next.x,next.z,next.yaw].every(Number.isFinite)
    || old.x!==next.x || old.z!==next.z || old.yaw!==next.yaw
    || !old.solids.every(validSolid) || !next.solids.every(validSolid)) return {ok:false,reason:'invalid-geometry'};
  if(JSON.stringify(old.supports)!==JSON.stringify(next.supports)) return {ok:false,reason:'changed-support'};
  const additions: Box[]=[];
  let comparisons=0;
  for(const solid of next.solids){
    if(solid.tactical) continue;
    let remaining=[solidBox(solid)];
    for(const previous of old.solids){
      if(!dominates(previous,solid)) continue;
      comparisons+=remaining.length;
      if(comparisons>100000 || additions.length+remaining.length>10000) return {ok:false,reason:'comparison-budget'};
      remaining=remaining.flatMap(box=>subtract(box,solidBox(previous)));
      if(!remaining.length) break;
    }
    additions.push(...remaining);
    if(additions.length>10000) return {ok:false,reason:'comparison-budget'};
  }
  const obstacles=additions.map(box=>obstacle(box,next)), blockers: string[]=[];
  for(const measured of bodies){
    const f=measured.footprint, body: ActorBody={...measured,
      radiusM:Math.hypot(Math.max(Math.abs(f.minXM),Math.abs(f.maxXM)),Math.max(Math.abs(f.minZM),Math.abs(f.maxZM))),
      marginM:f.marginM??0};
    if(obstacles.some(other=>{
      if(other.yM>=body.yM+body.heightM || other.yM+other.heightM<=body.yM) return false;
      const contact=sweepActorBoxes(body,body,body,other);
      return !contact || contact.inside && contact.depth>1e-8;
    })) blockers.push(measured.id);
  }
  return blockers.length ? {ok:false,reason:'occupied-addition',blockers}
    : {ok:true,checkedIds:[...requiredIds],addedBoxes:additions.length};
}
