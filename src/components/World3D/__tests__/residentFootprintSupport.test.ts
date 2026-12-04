/** Footing is an area/layer query, independent of access or accepted movement.
 * A tiny replaced-terrain hole can hide between all five old support samples. */
import {describe,expect,it} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {groundBodyFootprintPolygon,groundWalkHeight,isGroundFootingSupported,isGroundFootprintSupported,createMountedDeckWalkingSurfaces,type GroundWalkSurfaces} from '../groundBuildingMotion';
import {metersToHeight} from '@/systems/world3d/config';
import {GROUND_METERS_PER_CELL as step} from '@/systems/worldforge/bridge/groundWorldAdapter';
import type {LoadedChunk} from '@/systems/world3d/types';
import {placeNewResidentStreetBody} from '../residentStreetPlacement';

function ground():GroundWorld{return {cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),
  extentMetersX:48,extentMetersZ:48,features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],rivers:[],roads:[],
  walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[]};}
const body={standingHeightM:1.8,radiusM:.5,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}};
const pose={xM:20,zM:20,yM:0,yawRad:0};
const hole=[{x:20.13,z:20.05},{x:20.17,z:20.05},{x:20.17,z:20.15},{x:20.13,z:20.15}];
const rect=(x0:number,z0:number,x1:number,z1:number)=>[{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
const support=(regions:ReturnType<typeof rect>[],terrainReplacements:ReturnType<typeof rect>[]=[]):GroundWalkSurfaces=>({
  surfaceHeightsAt:()=>[],intersectsBody:()=>false,
  footprintSupportAt:()=>({regions,terrainReplacements}),
});

describe('measured footprint footing',()=>{
  it('refuses a replacement hole between the center and corners rather than accepting a phantom terrain floor',()=>{
    const surfaces={replacesTerrainAt:(x:number,z:number)=>x>20.13&&x<20.17&&z>20.05&&z<20.15,
      surfaceHeightsAt:()=>[],intersectsBody:()=>false,
      footprintSupportAt:()=>({regions:[],terrainReplacements:[hole]})} as GroundWalkSurfaces;
    expect(placeNewResidentStreetBody(ground(),pose,body,undefined,undefined,surfaces))
      .toMatchObject({kind:'refused',reason:'initial-footprint-unsupported'});
  });

  it('accepts a real replacement floor and adjoining pieces, while retaining a tiny interior gap',()=>{
    const g=ground(),f=body.footprint,removed=rect(19,19,21,21),before=JSON.stringify({g,pose,f,removed});
    expect(isGroundFootprintSupported(g,pose,f,undefined,support([removed],[removed]))).toBe(true);
    expect(isGroundFootprintSupported(g,pose,f,undefined,support([rect(19,19,20,21),rect(20,19,21,21)],[removed]))).toBe(true);
    expect(isGroundFootprintSupported(g,pose,f,undefined,support([rect(19,19,20.13,21),rect(20.17,19,21,21)],[removed]))).toBe(false);
    expect(JSON.stringify({g,pose,f,removed})).toBe(before);
  });

  it('refuses missing, pending or malformed replacement area evidence',()=>{
    const g=ground(),base={surfaceHeightsAt:()=>[],intersectsBody:()=>false,replacesTerrainAt:()=>false};
    for(const surfaces of [base,{...base,footprintSupportAt:()=>null},
      {...base,footprintSupportAt:()=>({regions:[rect(NaN,0,1,1)],terrainReplacements:[]})}])
      expect(isGroundFootprintSupported(g,pose,body.footprint,undefined,surfaces)).toBe(false);
    expect(isGroundFootprintSupported(g,pose,{...body.footprint,yawRad:NaN})).toBe(false);
    expect(isGroundFootprintSupported(g,pose,{...body.footprint,maxXM:1e20})).toBe(false);
  });

  it('keeps canonical bilinear terrain, checking an interior grid peak missed by all five probes',()=>{
    const g=ground();g.heights[10*32+10]=metersToHeight(.5);
    const at={xM:10.5*step,zM:10.5*step,yM:0},f={minXM:-.9*step,maxXM:.9*step,minZM:-.9*step,maxZM:.9*step,yawRad:0};
    const before=[...g.heights];
    for(const p of [at,...groundBodyFootprintPolygon(at,f)!.map(p=>({xM:p.x,zM:p.z,yM:0}))])
      expect(isGroundFootingSupported(g,p)).toBe(true);
    expect(isGroundFootprintSupported(g,at,f)).toBe(false);
    expect(g.heights).toEqual(before);
  });

  it('checks the quadratic extremum along a rotated edge instead of only grid-cell clipped vertices',()=>{
    const g=ground();g.heights[11*32+11]=metersToHeight(.8);
    const at={xM:10.5*step,zM:10.5*step,yM:0},f={minXM:-.4*Math.SQRT2*step,maxXM:.4*Math.SQRT2*step,
      minZM:-.1*Math.SQRT2*step,maxZM:.1*Math.SQRT2*step,yawRad:Math.PI/4};
    for(const p of [at,...groundBodyFootprintPolygon(at,f)!.map(p=>({xM:p.x,zM:p.z,yM:0}))])
      expect(isGroundFootingSupported(g,p)).toBe(true);
    expect(isGroundFootprintSupported(g,at,f)).toBe(false);
    expect(isGroundFootprintSupported(g,{...at,yM:.1},f)).toBe(true);
  });

  it('does not certify clamped edges, missing grid values or unknown support providers as terrain',()=>{
    const g=ground();
    expect(isGroundFootprintSupported(g,{...pose,xM:.1},body.footprint)).toBe(false);
    g.heights[13*32+13]=NaN;
    expect(isGroundFootprintSupported(g,pose,body.footprint)).toBe(false);
    expect(isGroundFootprintSupported({...ground(),cols:1,rows:1,heights:[0]},pose,body.footprint)).toBe(false);
  });

  it('unites actual mounted triangles and terrain at the current layer without lifting a body to an overhead deck',()=>{
    const g=ground(),surfaces=createMountedDeckWalkingSurfaces();
    const mesh={positions:new Float32Array([19,2,19,21,2,19,19,2,21,21,2,21]),indices:new Uint32Array([0,2,1,1,2,3])};
    surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:mesh}} as LoadedChunk]);
    const before=Array.from(mesh.positions);
    expect(isGroundFootprintSupported(g,pose,body.footprint,undefined,surfaces)).toBe(true);
    expect(isGroundFootprintSupported(g,{...pose,yM:2},body.footprint,undefined,surfaces)).toBe(true);
    expect(isGroundFootprintSupported(g,{...pose,yM:1},body.footprint,undefined,surfaces)).toBe(false);
    expect(groundWalkHeight(g,{...pose,yM:1},undefined,surfaces)).toBe(1);
    expect(Array.from(mesh.positions)).toEqual(before);
    // A partial current-layer deck must not fill the missing half using far-below soil.
    surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:{...mesh,
      positions:new Float32Array([19,2,19,20,2,19,19,2,21,20,2,21])}}} as LoadedChunk]);
    expect(isGroundFootprintSupported(g,{...pose,yM:2},body.footprint,undefined,surfaces)).toBe(false);
    expect(isGroundFootprintSupported(g,pose,body.footprint,undefined,surfaces)).toBe(true);
  });

  it('uses known terrain only for the uncovered part of a body straddling a real deck at the world edge',()=>{
    const g=ground(),surfaces=createMountedDeckWalkingSurfaces();
    surfaces.updateLoaded([{cx:0,cy:0,lod:'full',bundle:{decks:{
      positions:new Float32Array([-1,.2,19,0,.2,19,-1,.2,21,0,.2,21]),indices:new Uint32Array([0,2,1,1,2,3]),
    }}} as LoadedChunk]);
    expect(isGroundFootprintSupported(g,{...pose,xM:.2,yM:.2},body.footprint,undefined,surfaces)).toBe(true);
    expect(isGroundFootprintSupported(g,{...pose,xM:-1.1,yM:.2},body.footprint,undefined,surfaces)).toBe(false);
  });

  it('uses actual building walking slabs at the current height without filling structural holes or tactical-only floors',()=>{
    const g=ground(),floor={x:0,z:0,w:2,d:2,h:.1,baseY:1.9,colorHex:'#aaaaaa',walkSurface:'floor' as const};
    g.buildings=[{id:'floor',xM:20,zM:20,cornersM:rect(19,19,21,21),parts:[floor],heightM:3,role:'home',wallWidthM:2,wallDepthM:2}];
    const before=JSON.stringify(g),at={...pose,yM:2};
    expect(isGroundFootprintSupported(g,at,body.footprint)).toBe(true);
    expect(isGroundFootprintSupported(g,{...at,yM:1},body.footprint)).toBe(false);
    const cut={...g,buildings:[{...g.buildings[0],parts:[{...floor,x:-.7,w:.6},{...floor,x:.7,w:.6}]}]};
    expect(isGroundFootprintSupported(cut,at,body.footprint)).toBe(false);
    const tactical={...g,buildings:[{...g.buildings[0],parts:[{...floor,renderRole:'tactical-only' as const}]}]};
    expect(isGroundFootprintSupported(tactical,at,body.footprint)).toBe(false);
    expect(JSON.stringify(g)).toBe(before);
  });

  it('refuses nonfinite building floor heights instead of treating their projected polygon as support',()=>{
    for(const baseY of [NaN,Infinity,-Infinity]){
      const g=ground();g.buildings=[{id:'unknown-floor',xM:20,zM:20,cornersM:rect(19,19,21,21),
        heightM:3,role:'home',wallWidthM:2,wallDepthM:2,
        parts:[{x:0,z:0,w:2,d:2,h:.1,baseY,colorHex:'#aaaaaa',walkSurface:'floor'}]}];
      expect(isGroundFootprintSupported(g,{...pose,yM:2},body.footprint)).toBe(false);
    }
  });
});
