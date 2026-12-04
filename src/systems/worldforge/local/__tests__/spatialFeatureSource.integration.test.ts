/** Real canonical world/Region/Local generation. These are source checks,
 * never a new profile adoption, native scene or replacement for gameplay proof. */
import {createHash} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {getBridgeAtlas} from '../../bridge/legacySubmapBridge';
import {FEET_PER_FMG_PIXEL as F} from '../../adapter/atlasArtifact';
import {worldCellAtPoint} from '../../provenance/worldCell';
import {createSpatialFeatureSource} from '../spatialFeatureSource';
import {featureIdentityKey} from '../featureIdentity';
import type {SpatialFeatureProjection} from '../spatialFeatureSource';
import {restoreAtlasGroundDrilldown} from '../../leaf3d/atlasGroundRestore';

const seed=1794095584964;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sourceHash=(atlas:ReturnType<typeof getBridgeAtlas>)=>hash(JSON.parse(JSON.stringify(atlas,(key,value)=>key==='q'?undefined:value)));
function shared(view:SpatialFeatureProjection,b:{x:number;y:number;width:number;height:number}) {
  return view.features.filter(f=>f.x>=b.x&&f.x<b.x+b.width&&f.y>=b.y&&f.y<b.y+b.height)
    .map(f=>[featureIdentityKey(f),f.kind,f.x,f.y,f.dens]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
}
function ownerBiome(key:string):number {
  expect(key.startsWith('wf-feature-source:v1:')).toBe(true);
  return JSON.parse(key.slice('wf-feature-source:v1:'.length))[5];
}

describe('canonical spatial feature generation',()=>{
 it('generates nonempty new detail in the existing inland cell3033 with point-correct biomes',()=>{
  const atlas=getBridgeAtlas(seed),before=sourceHash(atlas),biomes=atlas.pack.cells.biome;
  if(!biomes)throw Error('Missing real biome source');
  const point=atlas.pack.cells.p[3033];expect(atlas.pack.cells.h[3033]).toBeGreaterThanOrEqual(20);
  const view=createSpatialFeatureSource(atlas,seed,2).project({x:point[0]*F-1500,y:point[1]*F-1500,width:3000,height:3000});
  expect(view.features.length).toBeGreaterThan(0);
  for(const f of view.features.filter((_,i)=>i%100===0)){
    expect(ownerBiome(f.ownerKey!)).toBe(biomes[worldCellAtPoint(atlas.pack,f.x/F,f.y/F)]);
  }
  expect(sourceHash(atlas)).toBe(before);
 },60000);
 it('retains the same plants through overlapping return, revisit and a cold producer',()=>{
  const atlas=getBridgeAtlas(seed),before=sourceHash(atlas),biomes=atlas.pack.cells.biome;
  if(!biomes)throw Error('Missing real biome source');
  // Exact source metadata from the retained Hana case; no private save file,
  // character fixture, forced feet or independently chosen showcase location.
  const restored=restoreAtlasGroundDrilldown({schemaVersion:1,regionAnchorBurgId:13,worldSeed:seed,atlasCellId:2653,
    regionSeedPath:'wf:3094222532/cell:2653',regionBounds:{x:3864700,y:2953900,width:25000,height:25000},
    localSeedPath:'wf:3094222532/cell:2653/local:3877200-2966400',
    localBounds:{x:3875699.855274244,y:2964899.9275816833,width:3000,height:3000},
    focus:{kind:'town',id:13,xFt:3876927.889922573,yFt:2966630.371749211},returnTier:'local'},seed,{13:{layoutRevision:2}},2);
  if(restored.status!=='ready')throw Error('Retained native source did not restore: '+restored.status);
  const legacy=restored.drilldown,legacyBefore=hash(legacy.local),retained=[{drilldown:legacy,terrainRevision:2 as const}];
  expect(legacyBefore).toBe('372f0da7c764f37a9239af43cb2840a4fcad5078059dde0500e9730656bf643f');
  const source=createSpatialFeatureSource(atlas,seed,2,{retained});
  const a={...legacy.local.bounds},b={...a,x:a.x+250};
  const first=source.project(a),second=source.project(b),overlap={...b,width:2750};
  const rowsA=shared(first,overlap),rowsB=shared(second,overlap);
  expect(rowsA.length).toBeGreaterThan(0);
  expect(rowsB.length).toBe(rowsA.length);expect(hash(rowsB)).toBe(hash(rowsA));
  expect(hash(source.project(a))).toBe(hash(first));
  expect(hash(createSpatialFeatureSource(atlas,seed,2,{retained}).project(b))).toBe(hash(second));
  expect(hash(first.features.map(({ownerKey:_,...f})=>f))).toBe(hash(legacy.local.features));
  expect(hash(legacy.local)).toBe(legacyBefore);
  expect(new Set(second.features.map(featureIdentityKey)).size).toBe(second.features.length);
  expect(second.features.every(f=>second.featureOwners.includes(f.ownerKey!))).toBe(true);
  for(const f of second.features.filter((_,i)=>i%100===0)){
    if(f.ownerKey!.startsWith('wf-retained-feature:'))continue;
    const cell=worldCellAtPoint(atlas.pack,f.x/F,f.y/F);
    expect(ownerBiome(f.ownerKey!)).toBe(biomes[cell]);
  }
  expect(sourceHash(atlas)).toBe(before);
 },60000);
 it('declares both sides of an actual coastal biome edge without borrowing the inspecting parent biome',()=>{
  const atlas=getBridgeAtlas(seed),before=sourceHash(atlas),biomes=atlas.pack.cells.biome;
  if(!biomes)throw Error('Missing real biome source');
  const cell=Array.from(atlas.pack.cells.i).find(i=>atlas.pack.cells.h[i]>=20&&atlas.pack.cells.c[i].some(j=>
    atlas.pack.cells.h[j]<20&&biomes[i]!==biomes[j]
    &&atlas.pack.cells.v[i].filter(v=>atlas.pack.cells.v[j].includes(v)).length>=2))!;
  expect(cell).toBeDefined();
  const other=atlas.pack.cells.c[cell].find(j=>atlas.pack.cells.h[j]<20&&biomes[cell]!==biomes[j]
    &&atlas.pack.cells.v[cell].filter(v=>atlas.pack.cells.v[j].includes(v)).length>=2)!;
  const points=atlas.pack.cells.v[cell].filter(v=>atlas.pack.cells.v[other].includes(v)).slice(0,2).map(v=>atlas.pack.vertices.p[v]);
  const center={x:(points[0][0]+points[1][0])/2*F,y:(points[0][1]+points[1][1])/2*F};
  const view=createSpatialFeatureSource(atlas,seed,2).project({x:center.x-1500,y:center.y-1500,width:3000,height:3000});
  const declared=view.featureOwners.map(ownerBiome);
  expect(declared).toContain(biomes[cell]);expect(declared).toContain(biomes[other]);
  for(const f of view.features){
    const owner=worldCellAtPoint(atlas.pack,f.x/F,f.y/F);
    expect(ownerBiome(f.ownerKey!)).toBe(biomes[owner]);
  }
  expect(sourceHash(atlas)).toBe(before);
 },60000);
});
