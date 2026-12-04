/** Fast recipe-boundary checks. Actual generation is covered separately by
 * the integration cases; this fixture makes biome and cache mistakes visible. */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {FmgWorldResult} from '../../fmg/generateWorld';
import {FEET_PER_FMG_PIXEL as F} from '../../adapter/atlasArtifact';
import {createSpatialFeatureSource} from '../spatialFeatureSource';
import {featureIdentityKey} from '../featureIdentity';
import {buildAtlasGroundDrilldown,restorableGroundFocusesForLocal} from '../../leaf3d/atlasGroundDrilldown';
import type {LocalArtifact,RegionArtifact} from '../../artifacts';
const calls=vi.hoisted(()=>({region:vi.fn(),local:vi.fn()}));
vi.mock('../../region/terrainSource',async original=>({...await original<typeof import('../../region/terrainSource')>(),
 generateRegionFromSource:calls.region}));
vi.mock('../generateLocal',async original=>({...await original<typeof import('../generateLocal')>(),generateLocal:calls.local}));
function world():FmgWorldResult {
  return {pack:{cells:{p:[[500/F,1500/F],[2500/F,1500/F]],biome:[6,4],v:[[0,1,2,3],[1,4,5,2]]},
    vertices:{p:[[0,0],[1500/F,0],[1500/F,3000/F],[0,3000/F],[6000/F,0],[6000/F,3000/F]]}}} as unknown as FmgWorldResult;
}
beforeEach(()=>{
 calls.region.mockReset().mockImplementation((_world,cell,_seed,opts)=>({seedPath:'cell:'+cell,opts}));
 calls.local.mockReset().mockImplementation((_region,center,_seed,opts)=>({features:[
  {id:opts.biomeId===6?7:8,kind:opts.biomeId===6?'tree':'bush',x:center.x-500,y:center.y},
  {id:opts.biomeId===4?7:8,kind:opts.biomeId===6?'tree':'bush',x:center.x+500,y:center.y},
 ]}));
});
const bounds={x:500,y:1400,width:2000,height:200};
function retained(){
 const local:LocalArtifact={layer:'local',schemaVersion:1,seedPath:'wf:42/cell:0/local:1500-1500',bounds:{...bounds},
  terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array([10]),materialIndex:new Uint8Array([0]),materials:['grass']},
  features:[{id:77,kind:'tree',x:1100,y:1500,dens:.3},{id:88,kind:'bush',x:1900,y:1500,dens:.4}]};
 const region={layer:'region',schemaVersion:1,seedPath:'wf:42/cell:0',bounds:{x:0,y:0,width:6000,height:3000}} as RegionArtifact;
 return {terrainRevision:2 as const,drilldown:buildAtlasGroundDrilldown({worldSeed:42,atlasCellId:0,region,local,focus:restorableGroundFocusesForLocal(local)[0]})};
}
describe('spatial feature recipe boundaries',()=>{
 it('uses each point biome and keeps equal numeric ids distinct across profiles',()=>{
  const atlas=world(),before=JSON.stringify(atlas),source=createSpatialFeatureSource(atlas,42,2);
  const out=source.project(bounds);
  expect(out.features.map(f=>[f.id,f.kind,f.x])).toEqual([[7,'bush',2000],[7,'tree',1000]]);
  expect(new Set(out.features.map(featureIdentityKey)).size).toBe(2);
  expect(out.featureOwners).toHaveLength(2);
  expect(calls.region.mock.calls[0][3]).toMatchObject({applySettlementFloor:false,windowCenterPx:[1500/F,1500/F]});
  expect(calls.local.mock.calls.map(c=>c[3].biomeId)).toEqual([4,6]);
  expect(JSON.stringify(atlas)).toBe(before);
 });
 it('keeps a shared point identical across differently centered crops',()=>{
  const source=createSpatialFeatureSource(world(),42,2),a=source.project(bounds);
  const b=source.project({...bounds,x:900,width:1300});
  expect(b.features).toEqual(a.features);
  expect(calls.local).toHaveBeenCalledTimes(2);
 });
 it('does not let edits to a returned view poison its next visit',()=>{
  const source=createSpatialFeatureSource(world(),42,2),first=source.project(bounds),expected=structuredClone(first);
  first.features[0].x=-100;first.featureOwners.length=0;
  expect(source.project(bounds)).toEqual(expected);
 });
 it('reproduces source after cache eviction and does not prepare an extra tile at an exact edge',()=>{
  const source=createSpatialFeatureSource(world(),42,2,{maxCachedTiles:1});
  const before=source.project(bounds);
  source.project({x:3000,y:0,width:3000,height:3000});
  expect(calls.region).toHaveBeenCalledTimes(2);
  expect(source.project(bounds)).toEqual(before);
  expect(calls.region).toHaveBeenCalledTimes(3);
 });
 it('namespaces full world identity and explicit terrain source',()=>{
  const keys=(seed:number,revision:1|2)=>createSpatialFeatureSource(world(),seed,revision).project(bounds).featureOwners;
  expect(keys(42,2)).not.toEqual(keys(42+2**32,2));
  expect(keys(42,1)).not.toEqual(keys(42,2));
 });
 it.each([NaN,Infinity,-1])('refuses invalid world identity %s',seed=>{
  expect(()=>createSpatialFeatureSource(world(),seed,2)).toThrow(/world identity/);
 });
 it.each([{...bounds,width:0},{...bounds,x:NaN},{...bounds,height:-1}])('refuses invalid view bounds %#',b=>{
  const source=createSpatialFeatureSource(world(),42,2);
  expect(()=>source.project(b)).toThrow(/finite positive/);expect(calls.region).not.toHaveBeenCalled();
 });
 it('does not silently replace an unknown biome with a default forest',()=>{
  const atlas=world();atlas.pack.cells.biome![0]=99;
  expect(()=>createSpatialFeatureSource(atlas,42,2)).toThrow(/unsupported feature biome/);
 });
 it('preserves an exact retained frame and its input while masking new tile scenery',()=>{
  const old=retained(),before=JSON.stringify(old),source=createSpatialFeatureSource(world(),42,2,{retained:[old]});
  const out=source.project(bounds);
  expect(out.features.map(({ownerKey:_,...f})=>f)).toEqual(old.drilldown.local.features);
  expect(out.features.every(f=>f.ownerKey?.startsWith('wf-retained-feature:v1:'))).toBe(true);
  expect(JSON.stringify(old)).toBe(before);
 });
 it('coalesces identical retained facts without replacing their first owner',()=>{
  const a=retained(),b=structuredClone(a);
  const first=createSpatialFeatureSource(world(),42,2,{retained:[a]}).project(bounds);
  expect(createSpatialFeatureSource(world(),42,2,{retained:[a,b]}).project(bounds)).toEqual(first);
 });
 it('refuses disagreeing old sources instead of choosing one or rewriting either',()=>{
  const a=retained(),b=structuredClone(a);b.drilldown.local.features[0].x+=1;
  const before=JSON.stringify([a,b]);
  expect(()=>createSpatialFeatureSource(world(),42,2,{retained:[a,b]})).toThrow(/disagree in their overlap/);
  expect(JSON.stringify([a,b])).toBe(before);
 });
 it('replays an old edit on its original source before projection without changing the record',()=>{
  const old=retained(),edit={id:'old-removal',schemaVersion:1,opVersion:1,artifactSeedPath:old.drilldown.localSeedPath,
   entityKey:'feature:77',sequence:1,operation:{kind:'remove-feature' as const,featureId:77}};
  const before=JSON.stringify({old,edit}),out=createSpatialFeatureSource(world(),42,2,{retained:[old],legacyDeltas:[edit]}).project(bounds);
  expect(out.features.map(f=>f.id)).toEqual([88]);expect(JSON.stringify({old,edit})).toBe(before);
 });
 it('refuses a foreign retained receipt even when its truncated world seed would collide',()=>{
  expect(()=>createSpatialFeatureSource(world(),42+2**32,2,{retained:[retained()]})).toThrow(/another world/);
 });
});
