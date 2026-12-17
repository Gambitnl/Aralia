// @vitest-environment node
/** Keep river coverage stable when the camera changes terrain detail. These
 * tests use the real sampler, builder, raycast and movement/rest consumers;
 * fixture terrain never enters a campaign or replaces an earned position. */
import {describe, expect, it} from 'vitest';
import * as THREE from 'three';
import {sampleGroundChunk, groundSurfaceY, type GroundWorld} from '../groundChunkLoader';
import {buildWaterMesh} from '../../../world3d/waterGeometry';
import {buildChunkBundle} from '../../../world3d/chunkBundle';
import {metersToHeight, WORLD3D_CONFIG} from '../../../world3d/config';
import {GROUND_METERS_PER_CELL} from '../groundWorldAdapter';
import {ribbonBedHeightAt, validateRibbonBed} from '../groundRibbonBed';
import {inspectGroundWater,inspectGroundWaterFootprint} from '../groundWaterSurfaceQuery';
import {groundWaterMovementAt} from '../groundWaterMovement';
import {submergedRestError} from '../../../gameplay/lodging';

function source(center=64, half=1.6):GroundWorld {
  const cols=129,rows=129;
  return {cols,rows,heights:Array.from({length:cols*rows},(_,i)=>metersToHeight(Math.abs(Math.floor(i/cols)*GROUND_METERS_PER_CELL-center)<half?-2:6)),
    biomeIds:Array(cols*rows).fill('plains'),extentMetersX:cols*GROUND_METERS_PER_CELL,extentMetersZ:rows*GROUND_METERS_PER_CELL,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[],
    rivers:[{sourceKind:'river',points:[{x:12,z:center},{x:116,z:center}],widthM:8,surfaceWidthM:[8,8],waterlineY:[2,2]}]};
}
function ray(w:ReturnType<typeof buildWaterMesh>,x:number,z:number):number|undefined {
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(w.positions,3));g.setIndex(new THREE.BufferAttribute(w.indices,1));
  const m=new THREE.Mesh(g,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));m.updateMatrixWorld(true);
  try{return new THREE.Raycaster(new THREE.Vector3(x,100,z),new THREE.Vector3(0,-1,0)).intersectObject(m)[0]?.point.y;}
  finally{g.dispose();m.material.dispose();}
}
describe('native ribbon source-bed contract',()=>{
  for(const center of [60.96,64,67.056])for(const half of [1.6,4,8])it(`retains the ${center}/${half} channel across supported and diagnostic LODs`,()=>{
    const g=source(center,half),before=JSON.stringify(g);
    const meshes=[2,5,9,17,33].map(r=>buildWaterMesh(sampleGroundChunk(g,0,0,r)));
    for(const mesh of meshes){expect(mesh.positions).toEqual(meshes[0].positions);expect(mesh.indices).toEqual(meshes[0].indices);expect(mesh.colors).toEqual(meshes[0].colors);expect(ray(mesh,64,center)).toBe(2);}
    expect(inspectGroundWater(g,64,center)).toEqual({status:'valid',surfaceY:2});expect(JSON.stringify(g)).toBe(before);
  });
  it('copies transferable Float64 samples without detaching source or display terrain',()=>{
    const g=source(),before=JSON.stringify(g),data=sampleGroundChunk(g,0,0,2),display=data.heights.buffer,bed=data.groundRibbonBed!.heights;
    const received=structuredClone(data,{transfer:[bed.buffer]});
    expect(bed.byteLength).toBe(0);expect(display.byteLength).toBeGreaterThan(0);validateRibbonBed(received);
    const m=WORLD3D_CONFIG.METERS_PER_CELL;
    expect(ribbonBedHeightAt(received,64/m,64/m,()=>NaN)).toBe(groundSurfaceY(g,64,64));
    expect(ray(buildWaterMesh(received),64,64)).toBe(2);expect(JSON.stringify(g)).toBe(before);
  });
  const invalid:[string,(d:ReturnType<typeof sampleGroundChunk>)=>void][]=[
    ['missing bed',d=>{delete d.groundRibbonBed;}],['missing mode',d=>{delete d.groundRibbonMode;}],
    ['wrong chunk',d=>{d.groundRibbonBed!.cx++;}],['wrong spacing',d=>{d.groundRibbonBed!.spacingM=2;}],
    ['nonfinite bed',d=>{d.groundRibbonBed!.heights[0]=NaN;}],['short buffer',d=>{d.groundRibbonBed!.heights=new Float64Array(1);}],
    ['wrong source',d=>{d.groundRibbonBed!.source.artifactSeedPath='wrong';}],['legacy with native bed',d=>{d.groundRibbonMode='legacy-continent';}],
    ['outside source',d=>{d.groundRibbonBed!.originCol=129;}],
  ];
  for(const [name,change] of invalid)it(`refuses ${name} before water construction`,()=>{const d=sampleGroundChunk(source(),0,0,2);change(d);expect(()=>buildWaterMesh(d)).toThrow();});
  it('keeps unknown native water unavailable through movement and ordinary rest',()=>{
    const g=source();delete g.rivers[0].waterlineY;
    expect(inspectGroundWater(g,64,64)).toMatchObject({status:'unavailable'});
    expect(groundWaterMovementAt(g,{xM:64,zM:64,yM:-2},{mouthHeightM:1.5})).toMatchObject({mode:'blocked',reason:'unknown-water'});
    expect(submergedRestError(g,{xM:64,zM:64,yM:-2})).toContain('could not be verified');
  });
  it('keeps malformed native bed unavailable rather than granting passage or rest',()=>{
    const g=source();g.heights.fill(NaN);
    expect(inspectGroundWater(g,64,64)).toMatchObject({status:'unavailable'});
    expect(groundWaterMovementAt(g,{xM:64,zM:64,yM:-2},{mouthHeightM:1.5})).toMatchObject({mode:'blocked',reason:'unknown-water'});
    expect(submergedRestError(g,{xM:64,zM:64,yM:-2})).toContain('could not be verified');
  });
});

/** Native polygon water and its displayed bed must survive the same LOD change.
 * The real packet/bundle/query owners are exercised; no fixture enters a save. */
function lakeSource(centerX=64.39,centerZ=64.13,dry=false):GroundWorld {
 const g=source();g.rivers=[];
 g.heights=Array.from({length:g.cols*g.rows},(_,i)=>metersToHeight(!dry&&Math.abs((i%g.cols)*GROUND_METERS_PER_CELL-centerX)<4.5&&Math.abs(Math.floor(i/g.cols)*GROUND_METERS_PER_CELL-centerZ)<4.5?-2:6));
 g.waterBodies=[{kind:'lake',surfaceY:2,pointsM:[{x:centerX-3,z:centerZ-3},{x:centerX+3,z:centerZ-3},{x:centerX+3,z:centerZ+3},{x:centerX-3,z:centerZ+3}]}];
 return g;
}
function renderHit(mesh:{positions:Float32Array;indices:Uint32Array},cx:number,cy:number,x:number,z:number):number|undefined {
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(mesh.positions,3));geometry.setIndex(new THREE.BufferAttribute(mesh.indices,1));
 const material=new THREE.MeshBasicMaterial({side:THREE.FrontSide}),object=new THREE.Mesh(geometry,material);
 object.position.set(cx*128,0,cy*128);object.updateMatrixWorld(true);
 try{return new THREE.Raycaster(new THREE.Vector3(x,100,z),new THREE.Vector3(0,-1,0)).intersectObject(object)[0]?.point.y;}
 finally{geometry.dispose();material.dispose();}
}
describe('continuous riverbank terrain', () => {
 it('carries the bed and both banks in one terrain across a mixed-detail border', () => {
  const g=source(65.532,4);
  g.rivers[0].points[1].x=175;
  const left=buildChunkBundle(sampleGroundChunk(g,0,0,17)).terrain;
  const right=buildChunkBundle(sampleGroundChunk(g,1,0,5)).terrain;
  for (const z of [57.5,60.9,62.2,65.532,68.7,70.2,73.4]) {
   const expected=groundSurfaceY(g,128,z);
   expect(renderHit(left,0,0,128,z)).toBeCloseTo(expected,3);
   expect(renderHit(right,1,0,128,z)).toBeCloseTo(expected,3);
  }
 }, 15000);
});

describe('paired native polygon water and source terrain',()=>{
 it('exposes a lake between coarse vertices and keeps emitted water identical across display LODs',()=>{
  const g=lakeSource(),before=JSON.stringify(g),meshes=[2,17,65,129].map(r=>buildChunkBundle(sampleGroundChunk(g,0,0,r)));
  expect(meshes[0].water).toBeDefined();
  for(const bundle of meshes){
   expect(bundle.water?.positions).toEqual(meshes[0].water!.positions);expect(bundle.water?.indices).toEqual(meshes[0].water!.indices);
   expect(renderHit(bundle.water!,0,0,64.39,64.13)).toBeCloseTo(2,5);
   expect(renderHit(bundle.terrain,0,0,64.39,64.13)).toBeLessThan(2);
   expect(bundle.terrain.positions.length/3).toBeLessThanOrEqual(250000);
   expect(renderHit(bundle.terrain,0,0,100,100)).toBeCloseTo(6,5);
  }
  expect(inspectGroundWater(g,64.39,64.13)).toEqual({status:'valid',surfaceY:2});
  expect(groundWaterMovementAt(g,{xM:64.39,zM:64.13,yM:-2},{mouthHeightM:1.5})).toMatchObject({mode:'blocked',reason:'deep-water'});
  expect(JSON.stringify(g)).toBe(before);
 });
 it('does not flood a source polygon whose bed is above its water level',()=>{
  const g=lakeSource(64.39,64.13,true),before=JSON.stringify(g);
  for(const r of [2,17,65,129]){
   const b=buildChunkBundle(sampleGroundChunk(g,0,0,r));expect(b.water?.indices.length??0).toBe(0);
   expect(renderHit(b.terrain,0,0,64.39,64.13)).toBeCloseTo(6,5);
  }
  expect(inspectGroundWater(g,64.39,64.13)).toEqual({status:'valid'});
  expect(JSON.stringify(g)).toBe(before);
 });
 it('keeps lake water and the source terrain edge continuous across mixed LOD chunk borders',()=>{
  const g=lakeSource(128,64.13),before=JSON.stringify(g);
  for(const [leftLOD,rightLOD]of [[2,129],[129,2],[17,33]]){
   const left=buildChunkBundle(sampleGroundChunk(g,0,0,leftLOD)),right=buildChunkBundle(sampleGroundChunk(g,1,0,rightLOD));
   for(const z of [60.4,62,64.13,66,68]){
    const a=renderHit(left.terrain,0,0,128,z),b=renderHit(right.terrain,1,0,128,z);
    expect(a).toBeDefined();expect(b).toBeDefined();expect(a!).toBeCloseTo(b!,4);
   }
   expect(renderHit(left.water!,0,0,127.99,64.13)).toBeCloseTo(2,5);
   expect(renderHit(right.water!,1,0,128.01,64.13)).toBeCloseTo(2,5);
  }
  expect(inspectGroundWater(g,127.99,64.13)).toEqual({status:'valid',surfaceY:2});
  expect(inspectGroundWater(g,128.01,64.13)).toEqual({status:'valid',surfaceY:2});
  expect(JSON.stringify(g)).toBe(before);
 });
});

describe('paired polygon source refusal and variation',()=>{
 it('keeps incomplete polygon bed or malformed paired metadata unavailable',()=>{
  for(const change of [
   (d:ReturnType<typeof sampleGroundChunk>)=>{delete d.groundRibbonBed;},
   (d:ReturnType<typeof sampleGroundChunk>)=>{delete d.lakes![0].bedY;},
   (d:ReturnType<typeof sampleGroundChunk>)=>{d.groundLakeTerrainTiles!.push({...d.groundLakeTerrainTiles![0]});},
   (d:ReturnType<typeof sampleGroundChunk>)=>{d.groundRibbonMode='legacy-continent';delete d.groundRibbonBed;},
  ]){
   const data=sampleGroundChunk(lakeSource(),0,0,2);change(data);
   expect(()=>buildWaterMesh(data)).toThrow();
  }
 });
 it('retains an interior wet patch missed by the measured rectangle center and corners',()=>{
  const g=lakeSource(),x=64.39,z=64.13;
  g.waterBodies[0].pointsM=[{x:x+.2,z:z+.2},{x:x+.4,z:z+.2},{x:x+.4,z:z+.4},{x:x+.2,z:z+.4}];
  for(const [dx,dz]of [[0,0],[-.6,-.6],[-.6,.6],[.6,-.6],[.6,.6]])expect(inspectGroundWater(g,x+dx,z+dz)).toEqual({status:'valid'});
  expect(inspectGroundWaterFootprint(g,{xM:x,zM:z},{minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:0})).toEqual({status:'valid',surfaceY:2});
 });
 it('pairs hydrology cell lakes as well as planned town polygons',()=>{
  const g=lakeSource();g.waterBodies=[];
  const m=GROUND_METERS_PER_CELL;
  g.waterRuns=[{minX:42*m,maxX:44*m,minZ:42*m,maxZ:43*m,surfaceEnc:metersToHeight(2)}];
  const x=42.25*m,z=42.25*m,before=JSON.stringify(g);
  for(const resolution of [2,129]){
   const b=buildChunkBundle(sampleGroundChunk(g,0,0,resolution));
   expect(renderHit(b.water!,0,0,x,z)).toBeCloseTo(2,5);expect(renderHit(b.terrain,0,0,x,z)).toBeLessThan(2);
  }
  expect(inspectGroundWater(g,x,z)).toEqual({status:'valid',surfaceY:2});expect(JSON.stringify(g)).toBe(before);
 });
 it('keeps distinct immutable source edits separate from the warm original water cache',()=>{
  const original=lakeSource();expect(inspectGroundWater(original,64.39,64.13)).toEqual({status:'valid',surfaceY:2});
  const raised={...original,heights:original.heights.map(()=>metersToHeight(6))},before=JSON.stringify(original);
  expect(inspectGroundWater(raised,64.39,64.13)).toEqual({status:'valid'});
  const b=buildChunkBundle(sampleGroundChunk(raised,0,0,2));expect(b.water?.indices.length??0).toBe(0);
  expect(renderHit(b.terrain,0,0,64.39,64.13)).toBeCloseTo(6,5);expect(JSON.stringify(original)).toBe(before);
 });
 it('keeps a broad lake inside the existing terrain mesh capacity at coarse and fine LODs',()=>{
  const g=lakeSource();g.heights.fill(metersToHeight(-2));
  g.waterBodies[0].pointsM=[{x:1,z:1},{x:127,z:1},{x:127,z:127},{x:1,z:127}];
  const before=JSON.stringify(g);
  for(const resolution of [2,129]){
   const b=buildChunkBundle(sampleGroundChunk(g,0,0,resolution));
   expect(b.terrain.positions.length/3).toBeLessThanOrEqual(250000);
   expect(renderHit(b.water!,0,0,64,64)).toBeCloseTo(2,5);expect(renderHit(b.terrain,0,0,64,64)).toBeCloseTo(-2,5);
  }
  expect(JSON.stringify(g)).toBe(before);
 });
 it('keeps road and verge vertices overhanging a watered chunk border inside the copied bed packet',()=>{
  const m=GROUND_METERS_PER_CELL;
  const g=source(118,4);
  g.cols=200;g.rows=200;
  g.heights=Array.from({length:g.cols*g.rows},(_,i)=>metersToHeight(Math.abs(Math.floor(i/g.cols)*m-118)<4?-2:6));
  g.biomeIds=Array(g.cols*g.rows).fill('plains');
  g.extentMetersX=g.cols*m;g.extentMetersZ=g.rows*m;
  // Route a road straight across chunk 0's eastern edge (x=128) with a wide ribbon
  // so mitered corners and dirt verges overhang past the standard 1-cell border halo.
  g.roads=[{points:[{x:110,z:118},{x:138,z:118}],widthM:5,surfaceWidthM:[5,5],colorHex:'#5a4b3c'}];
  const bundle=buildChunkBundle(sampleGroundChunk(g,0,0,17));
  expect(bundle.terrain.positions.length).toBeGreaterThan(0);
  expect(bundle.roads?.indices.length??0).toBeGreaterThan(0);
 });
});
