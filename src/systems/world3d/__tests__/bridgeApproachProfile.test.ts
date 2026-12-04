/** Construction and walking use the same mesh; legacy decks remain unchanged. */
import { describe, expect, it } from 'vitest';
import { bridgeApproachFootprint, bridgeApproachProfileMatches, buildBridgeApproachGeometry, proposeBridgeApproachProfile } from '../bridgeApproachProfile';
import { buildDeckMesh } from '../deckGeometry';
import { createMountedDeckWalkingSurfaces, groundWalkHeight, resolveGroundWalk } from '../groundBuildingMotion';
import { metersToHeight, WORLD3D_CONFIG } from '../config';
import { groundSurfaceYM } from '../groundSurfaceYM';
import type { ChunkData, LoadedChunk } from '../types';
import {sampleGroundChunk, type GroundWorld} from '../../worldforge/bridge/groundChunkLoader';

const corners = [{x:20,z:10},{x:40,z:10},{x:40,z:18},{x:20,z:18}];
const request = {cornersM:corners,topY:1,sourceKey:'test-source',sourceRevision:'test-epoch',heightAt:()=>0};
const data = (): ChunkData => ({cx:0,cy:0,resolution:2,heights:new Float32Array(4),biomeIds:['plains','plains','plains','plains'],
  rivers:[],roads:[],sites:[],decks:[{points:corners.map(p=>({x:p.x/WORLD3D_CONFIG.METERS_PER_CELL,y:p.z/WORLD3D_CONFIG.METERS_PER_CELL})),
    topY:1,kind:'bridge',detail:{pilingSpacingM:3,railing:true,archRiseM:.8}}]} as ChunkData);

describe('source-owned bank-connected bridge approaches',()=>{
  it('transports a side-only landing into a chunk containing none of the old span or straight approach',()=>{
    const shifted=corners.map(p=>({x:p.x,z:p.z+120}));
    const p=proposeBridgeApproachProfile({...request,cornersM:shifted,sideLandings:[{left:true,right:false},{left:true,right:false}]});
    if(!p.ok)throw Error(p.reason);
    const deck={kind:'bridge' as const,cornersM:shifted,topY:1};
    const ground={cols:4,rows:4,heights:new Array(16).fill(0),biomeIds:new Array(16).fill('plains'),extentMetersX:256,extentMetersZ:256,
      features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],rivers:[],roads:[],walls:[],waterBodies:[],
      decks:[deck],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[]} as GroundWorld;
    expect(sampleGroundChunk(ground,0,0,17).decks).toHaveLength(0);
    const packet=sampleGroundChunk({...ground,decks:[{...deck,approachProfile:p.profile}]},0,0,17);
    expect(packet.decks).toHaveLength(1);expect(packet.decks![0].approachProfile).toEqual(p.profile);
    const mesh=buildDeckMesh(packet);expect(mesh.indices.length).toBeGreaterThan(0);
    for(let i=2;i<mesh.positions.length;i+=3)expect(mesh.positions[i]).toBeLessThanOrEqual(128);
  });
  it('supports lateral street entry in both directions through one closed fill mesh',()=>{
    const legacy=proposeBridgeApproachProfile(request);if(!legacy.ok)throw Error(legacy.reason);
    const side=proposeBridgeApproachProfile({...request,sideLandings:[{left:true,right:false},{left:true,right:false}]});
    expect(side.ok).toBe(true);if(!side.ok)throw Error(side.reason);
    expect(side.profile.kind).toBe('bank-connected-bridge-v2');
    const makeSurfaces=(profile:typeof side.profile)=>{const d=data();d.decks![0].approachProfile=profile;
      const surfaces=createMountedDeckWalkingSurfaces();surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:buildDeckMesh(d)}} as LoadedChunk]);return surfaces;};
    const oldSurfaces=makeSurfaces(legacy.profile),surfaces=makeSurfaces(side.profile);
    const ground={cols:1,rows:1,heights:[0],buildings:[]} as unknown as GroundWorld;
    expect(resolveGroundWalk(ground,{xM:18,zM:6,yM:0},{xM:18,zM:14},undefined,oldSurfaces).blocked).toBe(true);
    for(const [from,to]of [[6,14],[14,6]]){
      const yM=Math.max(0,...surfaces.surfaceHeightsAt(18,from));
      const walk=resolveGroundWalk(ground,{xM:18,zM:from,yM},{xM:18,zM:to},undefined,surfaces);
      expect(walk.blocked).toBe(false);expect(walk.zM).toBeCloseTo(to);
    }
    const mesh=buildBridgeApproachGeometry(side.profile,{x:0,z:0},[.5,.4,.3]);
    const edges=new Map<string,number>();
    const key=(i:number)=>Array.from(mesh.positions.slice(i*3,i*3+3)).map(v=>v.toFixed(5)).join(',');
    for(let i=0;i<mesh.indices.length;i+=3)for(let e=0;e<3;e++){
      const edge=[key(mesh.indices[i+e]),key(mesh.indices[i+(e+1)%3])].sort().join('|');edges.set(edge,(edges.get(edge)??0)+1);
    }
    expect([...edges.values()].every(n=>n===2)).toBe(true);
    // The former z=10 retaining face must not survive inside the side landing.
    const hiddenWalls=[];
    for(let i=0;i<mesh.indices.length;i+=3){const ids=Array.from(mesh.indices.slice(i,i+3)),points=ids.map(n=>Array.from(mesh.positions.slice(n*3,n*3+3)));
      if(points.every(p=>p[0]<19.99&&Math.abs(p[2]-10)<1e-6)&&Math.max(...points.map(p=>p[1]))-Math.min(...points.map(p=>p[1]))>.01)hiddenWalls.push(ids);
    }
    expect(hiddenWalls).toEqual([]);
  });

  it('rejects unknown, over-budget and malformed side-bank profiles without altering the original',()=>{
    const base=proposeBridgeApproachProfile(request);if(!base.ok)throw Error(base.reason);
    const before=JSON.stringify(base.profile);
    const side=proposeBridgeApproachProfile({...request,sideLandings:[{left:true,right:false},{left:false,right:false}]});
    if(!side.ok)throw Error(side.reason);
    const malformed=structuredClone(side.profile);malformed.acrossM![0][0]=NaN;
    expect(bridgeApproachProfileMatches(malformed,corners,1)).toBe(false);
    expect(()=>buildBridgeApproachGeometry(malformed,{x:0,z:0},[.5,.4,.3])).toThrow();
    const missing=structuredClone(side.profile);missing.acrossM![0]=undefined as unknown as number[];
    expect(bridgeApproachProfileMatches(missing,corners,1)).toBe(false);
    expect(proposeBridgeApproachProfile({...request,heightAt:(_x,z)=>z<10?NaN:0,
      sideLandings:[{left:true,right:false},{left:false,right:false}]})).toMatchObject({ok:false,reason:'unknown-side-bank'});
    expect(proposeBridgeApproachProfile({...request,topY:2,sideLandings:[{left:true,right:false},{left:false,right:false}]})).toMatchObject({ok:false,reason:'side-bank-beyond-construction-budget'});
    expect(JSON.stringify(base.profile)).toBe(before);
  });
  it('walks both ways between banks through the real arch without changing saved heights',()=>{
    const proposal=proposeBridgeApproachProfile(request);
    expect(proposal.ok).toBe(true);if(!proposal.ok)throw Error(proposal.reason);
    const original=data(),before=JSON.stringify(original);
    const legacy=buildDeckMesh(original);
    const changed=data();changed.decks![0].approachProfile=proposal.profile;
    const surfaces=createMountedDeckWalkingSurfaces();
    surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:buildDeckMesh(changed)}} as LoadedChunk]);
    const ground={cols:1,rows:1,heights:[0],buildings:[]} as unknown as GroundWorld;
    for(const [from,to]of [[14,46],[46,14]]){
      const start={xM:from,zM:14,yM:0};
      const walk=resolveGroundWalk(ground,start,{xM:to,zM:14},undefined,surfaces);
      expect(walk.blocked).toBe(false);expect(walk.xM).toBeCloseTo(to);expect(walk.yM).toBeCloseTo(0);
    }
    expect(groundWalkHeight(ground,{xM:30,zM:14,yM:1.8},undefined,surfaces)).toBe(1.8);
    expect(JSON.stringify(original)).toBe(before);
    expect(buildDeckMesh(original)).toEqual(legacy);
    expect(bridgeApproachFootprint(proposal.profile)[0].x).toBeLessThan(18);
  });

  it('authors closed support instead of a collision-free visual ramp',()=>{
    const p=proposeBridgeApproachProfile(request);if(!p.ok)throw Error(p.reason);
    const mesh=buildBridgeApproachGeometry(p.profile,{x:0,z:0},[.5,.4,.3]);
    expect(mesh.indices.length).toBeGreaterThan(0);
    expect(Array.from(mesh.normals).every(Number.isFinite)).toBe(true);
    const edges=new Map<string,number>();
    const key=(i:number)=>Array.from(mesh.positions.slice(i*3,i*3+3)).map(v=>v.toFixed(5)).join(',');
    for(let i=0;i<mesh.indices.length;i+=3)for(let e=0;e<3;e++){
      const a=key(mesh.indices[i+e]),b=key(mesh.indices[i+(e+1)%3]);
      const edge=[a,b].sort().join('|');edges.set(edge,(edges.get(edge)??0)+1);
    }
    expect([...edges.values()].every(n=>n===2)).toBe(true);
  });

  it('connects different measured bank heights through the same arch and skirts',()=>{
    const ground={cols:65,rows:1,heights:Array.from({length:65},(_,i)=>metersToHeight(Math.max(0,(i*1.524-20)*.1))),buildings:[]} as unknown as GroundWorld;
    const p=proposeBridgeApproachProfile({...request,heightAt:(x,z)=>groundSurfaceYM(ground,x,z)});if(!p.ok)throw Error(p.reason);
    expect(p.profile.endHeightsM[0]).toBe(1);expect(p.profile.endHeightsM[1]).toBeCloseTo(2);
    const d=data();d.decks![0].approachProfile=p.profile;
    const surfaces=createMountedDeckWalkingSurfaces();surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:buildDeckMesh(d)}} as LoadedChunk]);
    for(const [from,to]of [[14,46],[46,14]]){
      const start={xM:from,zM:14,yM:groundWalkHeight(ground,{xM:from,zM:14},undefined,surfaces)};
      const walked=resolveGroundWalk(ground,start,{xM:to,zM:14},undefined,surfaces);
      expect(walked.blocked).toBe(false);expect(walked.xM).toBeCloseTo(to);
      expect(walked.yM).toBeCloseTo(groundSurfaceYM(ground,to,14));
    }
  });

  it('clips an approach into a chunk containing none of the original span',()=>{
    const c=corners.map(p=>({...p,x:p.x+110}));
    const p=proposeBridgeApproachProfile({...request,cornersM:c});if(!p.ok)throw Error(p.reason);
    const d=data();d.decks![0].points=[{x:127/WORLD3D_CONFIG.METERS_PER_CELL,y:10/WORLD3D_CONFIG.METERS_PER_CELL},
      {x:128/WORLD3D_CONFIG.METERS_PER_CELL,y:10/WORLD3D_CONFIG.METERS_PER_CELL},
      {x:128/WORLD3D_CONFIG.METERS_PER_CELL,y:18/WORLD3D_CONFIG.METERS_PER_CELL},
      {x:127/WORLD3D_CONFIG.METERS_PER_CELL,y:18/WORLD3D_CONFIG.METERS_PER_CELL}];
    d.decks![0].sourcePoints=c.map(p=>({x:p.x/WORLD3D_CONFIG.METERS_PER_CELL,y:p.z/WORLD3D_CONFIG.METERS_PER_CELL}));
    d.decks![0].approachProfile=p.profile;
    const mesh=buildDeckMesh(d);
    expect(mesh.positions.length).toBeGreaterThan(0);
    for(let i=0;i<mesh.positions.length;i+=3)expect(mesh.positions[i]).toBeLessThanOrEqual(128);
    const surfaces=createMountedDeckWalkingSurfaces();surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:mesh}} as LoadedChunk]);
    expect(surfaces.surfaceHeightsAt(127.8,14).length).toBeGreaterThan(0);
  });

  it('refuses source mismatch, unbounded sampling and buried joins',()=>{
    const p=proposeBridgeApproachProfile(request);if(!p.ok)throw Error(p.reason);
    expect(bridgeApproachProfileMatches(p.profile,corners,2)).toBe(false);
    expect(bridgeApproachProfileMatches(p.profile,corners.map(p=>({...p,x:p.x+1})),1)).toBe(false);
    expect(bridgeApproachProfileMatches({...p.profile,ends:[null,null] as never},corners,1)).toBe(false);
    const higherBank=proposeBridgeApproachProfile({...request,heightAt:()=>2});
    expect(higherBank.ok).toBe(true);
    if(higherBank.ok)expect(higherBank.profile.endHeightsM).toEqual([2,2]);
    expect(proposeBridgeApproachProfile({...request,heightAt:()=>NaN})).toMatchObject({ok:false,reason:'unknown-bank'});
    expect(proposeBridgeApproachProfile({...request,topY:20})).toMatchObject({ok:false,reason:'bank-beyond-construction-budget'});
    const wrong=data();wrong.decks![0].approachProfile={...p.profile,topY:2};
    expect(()=>buildDeckMesh(wrong)).toThrow('does not match');
  });

  it('keeps an accepted below-bridge pose instead of promoting it to the highest surface',()=>{
    const p=proposeBridgeApproachProfile({...request,topY:5});if(!p.ok)throw Error(p.reason);
    const d=data();d.decks![0].topY=5;d.decks![0].approachProfile=p.profile;
    const surfaces=createMountedDeckWalkingSurfaces();
    surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:buildDeckMesh(d)}} as LoadedChunk]);
    const ground={cols:1,rows:1,heights:[0],buildings:[]} as unknown as GroundWorld;
    const foot={xM:30,zM:14,yM:0};
    expect(groundWalkHeight(ground,foot,undefined,surfaces)).toBe(0);
    expect(resolveGroundWalk(ground,foot,{xM:31,zM:14},undefined,surfaces)).toMatchObject({yM:0,blocked:false});
  });
});
