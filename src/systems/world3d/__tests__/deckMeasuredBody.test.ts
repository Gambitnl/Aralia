import {describe,expect,it} from 'vitest';
import * as THREE from 'three';
import {createDeckSupportQueryFromMesh} from '../deckGeometry';
import {canGroundBodyTurn,createMountedDeckWalkingSurfaces,isGroundBodyClear,resolveGroundWalk} from '../groundBuildingMotion';
import type {GroundBodyFootprint,GroundWalkSurfaces} from '../groundBuildingMotion';
import type {GroundWorld} from '../../worldforge/bridge/groundChunkLoader';
import type {LoadedChunk} from '../types';
import {createPublicCorridorCoverage} from '../publicCorridorFootprint';

describe('published face overlap over a measured footprint',()=>{
  it('clips support to the current foot-height band on a slope without promoting overhead faces',()=>{
    const mesh={positions:new Float32Array([-2,0,-2,2,4,-2,-2,0,2]),indices:new Uint32Array([0,2,1])};
    const query=createDeckSupportQueryFromMesh(mesh),f={minXM:-.4,maxXM:.4,minZM:-.4,maxZM:.4,yawRad:0};
    const before=Array.from(mesh.positions),polygons=query.supportPolygonsAt({xM:-1,zM:-1,yM:1},f);
    expect(polygons.length).toBeGreaterThan(0);
    const xs=polygons.flat().map(p=>p.x);
    expect(Math.min(...xs)).toBeCloseTo(-1.3,6);expect(Math.max(...xs)).toBeCloseTo(-.78,6);
    expect(query.supportPolygonsAt({xM:-1,zM:-1,yM:0},f)).toEqual([]);
    expect(Array.from(mesh.positions)).toEqual(before);
    expect(()=>query.supportPolygonsAt({xM:-1,zM:-1,yM:NaN},f)).toThrow('Invalid support height');
  });
  it('finds an interior face missed by center/corners and honors asymmetric rotated bodies',()=>{
    const mesh={positions:new Float32Array([.04,5,-1.02,.06,5,-1.02,.04,5,-.98,.06,5,-.98]),
      indices:new Uint32Array([0,2,1,1,2,3])};
    const before={positions:Array.from(mesh.positions),indices:Array.from(mesh.indices)},query=createDeckSupportQueryFromMesh(mesh);
    const body={minXM:0,maxXM:2,minZM:-.1,maxZM:.1,yawRad:0};
    expect(query.maxSurfaceHeightOverFootprint({xM:0,zM:0},body)).toBeUndefined();
    expect(query.maxSurfaceHeightOverFootprint({xM:0,zM:0},{...body,yawRad:Math.PI/2})).toBe(5);
    expect(query.surfaceHeightsAt(0,0)).toEqual([]);
    expect({positions:Array.from(mesh.positions),indices:Array.from(mesh.indices)}).toEqual(before);
    expect(()=>query.maxSurfaceHeightOverFootprint({xM:0,zM:0},{...body,yawRad:NaN})).toThrow('Invalid surface footprint');
  });
  it('clips a sloped face before finding its maximum instead of taking a distant high vertex',()=>{
    const query=createDeckSupportQueryFromMesh({positions:new Float32Array([-2,0,-2,2,4,-2,-2,0,2]),
      indices:new Uint32Array([0,2,1])});
    const body={minXM:-.1,maxXM:.1,minZM:-.1,maxZM:.1,yawRad:0};
    expect(query.maxSurfaceHeightOverFootprint({xM:-1,zM:-1},body)).toBeCloseTo(1.1,8);
    expect(query.maxSurfaceHeightOverFootprint({xM:-1,zM:-1},{...body,marginM:.1})).toBeCloseTo(1.2,8);
    expect(query.maxSurfaceHeightOverFootprint({xM:3,zM:3},body)).toBeUndefined();
  });
});

function rail(x=0,z=.4,yaw=0){
  const geometry=new THREE.BoxGeometry(2,2,.1);geometry.rotateY(yaw);geometry.translate(x,1,z);
  return {positions:geometry.attributes.position.array as Float32Array,indices:Uint32Array.from(geometry.index!.array)};
}
const footprint:GroundBodyFootprint={minXM:-.4,maxXM:.4,minZM:-.2,maxZM:.2,yawRad:0};
const point={xM:0,zM:0,yM:0};
const radius=Math.hypot(.4,.2);
const ground=()=>({cols:1,rows:1,heights:[0],buildings:[]} as unknown as GroundWorld);
function mounted(mesh=rail(),cx=0){
  const surfaces=createMountedDeckWalkingSurfaces();
  surfaces.updateLoaded([{cx,cy:0,lod:'full',bundle:{decks:mesh}} as LoadedChunk]);
  return surfaces;
}
describe('actual measured body against mounted deck triangles',()=>{
  it('keeps real space beside a rail instead of expanding body depth to its corner radius',()=>{
    const query=createDeckSupportQueryFromMesh(rail());
    expect(query.intersectsBody(point,radius,1.6)).toBe(true);
    expect(query.intersectsOrientedBody(point,footprint,1.6)).toBe(false);
    expect(query.intersectsOrientedBody(point,{...footprint,yawRad:Math.PI/2},1.6)).toBe(true);
  });
  it('uses the same oriented triangle test on a rotated rail',()=>{
    const yaw=Math.PI/4,query=createDeckSupportQueryFromMesh(rail(Math.sin(yaw)*.4,Math.cos(yaw)*.4,yaw));
    expect(query.intersectsOrientedBody(point,{...footprint,yawRad:yaw},1.6)).toBe(false);
    expect(query.intersectsOrientedBody(point,{...footprint,yawRad:yaw+Math.PI/2},1.6)).toBe(true);
  });
  it('keeps asymmetric forward gear centered around the actual feet',()=>{
    const geometry=new THREE.BoxGeometry(.1,2,2);geometry.translate(.8,1,0);
    const query=createDeckSupportQueryFromMesh({positions:geometry.attributes.position.array as Float32Array,indices:Uint32Array.from(geometry.index!.array)});
    const gear={minXM:.1,maxXM:.7,minZM:-.15,maxZM:.15,yawRad:0};
    expect(query.intersectsOrientedBody(point,gear,1.6)).toBe(false);
    expect(query.intersectsOrientedBody({...point,xM:.1},gear,1.6)).toBe(true);
  });
  it('fails closed for malformed body bounds and preserves the legacy query',()=>{
    const query=createDeckSupportQueryFromMesh(rail());
    expect(query.intersectsOrientedBody(point,{...footprint,maxXM:NaN},1.6)).toBe(true);
    expect(query.intersectsOrientedBody(point,{...footprint,maxXM:-.4},1.6)).toBe(true);
    expect(query.intersectsOrientedBody(point,{...footprint,marginM:-1},1.6)).toBe(true);
    expect(query.intersectsBody(point,.3,1.6)).toBe(false);
    expect(query.intersectsBody(point,radius,1.6)).toBe(true);
  });
  it('walks with measured clearance while preserving square-proxy callers and accepted feet',()=>{
    const g=ground(),surfaces=mounted(),from=Object.freeze({...point,xM:-.5}),to={...point,xM:.5};
    expect(isGroundBodyClear(g,from,1.6,footprint,undefined,surfaces)).toBe(true);
    expect(resolveGroundWalk(g,from,to,undefined,surfaces,1.6,radius).blocked).toBe(true);
    const reached=resolveGroundWalk(g,from,to,undefined,surfaces,1.6,radius,footprint);
    expect(reached).toMatchObject({zM:to.zM,yM:to.yM,blocked:false});
    expect(reached.xM).toBeCloseTo(to.xM,12);
    expect(from).toEqual({...point,xM:-.5});
  });
  it('checks the swept turn before a shoulder can rotate into the same rail',()=>{
    const g=ground(),surfaces=mounted();
    expect(isGroundBodyClear(g,point,1.6,footprint,undefined,surfaces)).toBe(true);
    expect(canGroundBodyTurn(g,point,1.6,footprint,0,undefined,surfaces)).toBe(true);
    expect(canGroundBodyTurn(g,point,1.6,footprint,Math.PI/2,undefined,surfaces)).toBe(false);
  });
  it('refuses an intermediate corner strike even when both end facings are clear',()=>{
    const geometry=new THREE.BoxGeometry(.025,2,.025);geometry.translate(.28,1,-.28);
    const surfaces=mounted({positions:geometry.attributes.position.array as Float32Array,indices:Uint32Array.from(geometry.index!.array)});
    const g=ground();
    expect(isGroundBodyClear(g,point,1.6,footprint,undefined,surfaces)).toBe(true);
    expect(isGroundBodyClear(g,point,1.6,{...footprint,yawRad:Math.PI/2},undefined,surfaces)).toBe(true);
    expect(canGroundBodyTurn(g,point,1.6,footprint,Math.PI/2,undefined,surfaces)).toBe(false);
  });
  it('preserves a public boundary throughout a turn even without mounted deck geometry',()=>{
    const box=(x0:number,z0:number,x1:number,z1:number)=>[{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
    const coverage=createPublicCorridorCoverage([box(-.4,-.2,.4,.2),box(-.2,-.4,.2,.4)])!;
    const allowed=(f:GroundBodyFootprint)=>{
      const c=Math.cos(f.yawRad),s=Math.sin(f.yawRad),m=f.marginM??0;
      return coverage.contains([[f.minXM-m,f.minZM-m],[f.maxXM+m,f.minZM-m],[f.maxXM+m,f.maxZM+m],[f.minXM-m,f.maxZM+m]]
        .map(([x,z])=>({x:x*c+z*s,z:-x*s+z*c})));
    };
    expect(allowed(footprint)).toBe(true);
    expect(allowed({...footprint,yawRad:Math.PI/2})).toBe(true);
    expect(canGroundBodyTurn(ground(),point,1.6,footprint,Math.PI/2)).toBe(true);
    expect(canGroundBodyTurn(ground(),point,1.6,footprint,Math.PI/2,undefined,undefined,allowed)).toBe(false);
  });
  it('checks geometry across a neighboring chunk and retains conservative custom surfaces',()=>{
    const surfaces=mounted(rail(.2,1.4),1),p={xM:127.95,zM:1,yM:0};
    expect(surfaces.intersectsOrientedBody!(p,footprint,1.6)).toBe(false);
    expect(surfaces.intersectsOrientedBody!(p,{...footprint,yawRad:Math.PI/2},1.6)).toBe(true);
    const old:GroundWalkSurfaces={surfaceHeightsAt:()=>[],intersectsBody:()=>true};
    expect(isGroundBodyClear(ground(),point,1.6,footprint,undefined,old)).toBe(false);
  });
});
