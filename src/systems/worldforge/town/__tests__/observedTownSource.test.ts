/** Source-contract checks only. Physical fingerprints are explicit fixtures;
 * these tests do not claim a native observation, save migration or arrival. */
import {CURRENT_TERRAIN_REVISION} from '../../region/terrainRevisions';
import {JOINED_WALL_TOWN_LAYOUT_REVISION} from '../townLayoutRevision';
import {webcrypto} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {generateTownPlan} from '../townEngine';
import {toArtifactPlan} from '../townPlanAdapter';
import {styleFamilyForCultureType} from '../architectureStyle';
import {rootSeedPath} from '../../seedPath';
import {getBridgeAtlas} from '../../bridge/legacySubmapBridge';
import {getCanonicalTownPlan,canonicalArtifactTownForSiteFromAtlas} from '../canonicalTown';
import {restoreAtlasGroundDrilldown} from '../../leaf3d/atlasGroundRestore';
import type {ResidentPhysicalSource} from '../../townsim/residentPhysicalState';
import {captureObservedTownSource,readObservedTownSource,readObservedTownSourceSync,townSourceSignature,
  type TownSourceContent,type TownSourceMountProof} from '../observedTownSource';

const identity={worldSeed:42,burgId:13,layoutRevision:2 as const};
const physical:ResidentPhysicalSource={version:1,...identity,cellId:2653,tileX:2653,tileY:0,terrainRevision:2,
 artifactSeedPath:'wf:42/cell:2653/local:1500-1500',originFeet:{x:0,y:0},extentMetersX:914.4,extentMetersZ:914.4,signature:'a'.repeat(64)};
let content:TownSourceContent,proof:TownSourceMountProof;
const fixture=()=>structuredClone(content),mount=()=>structuredClone(proof);
const capture=(value=fixture(),evidence=mount())=>captureObservedTownSource(value,'0351-01-01T07:37:41.000Z',evidence);
beforeAll(async()=>{
 vi.stubGlobal('crypto',webcrypto);
 const normalized=generateTownPlan([[0,0],[1000,0],[1000,1000],[0,1000]],rootSeedPath(42),{population:80});
 const family=styleFamilyForCultureType('Generic'),adapted={...toArtifactPlan(normalized,13,family,'temperate',{retainPropParcels:true}),family};
 content={...identity,site:{burgId:13,envelope:{x:0,y:0,width:1000,height:1000},gates:[]},normalized,adapted};
 proof={physicalSource:physical,normalizedSignature:await townSourceSignature(normalized),adaptedSignature:await townSourceSignature(adapted)};
},60000);
afterAll(()=>vi.unstubAllGlobals());

describe('observed town source',()=>{
 it.each([2 as const,JOINED_WALL_TOWN_LAYOUT_REVISION])('round-trips current terrain with supported layout %d',async layout=>{
  const value=fixture(),evidence=mount();
  value.layoutRevision=layout;
  evidence.physicalSource.layoutRevision=value.layoutRevision;
  evidence.physicalSource.terrainRevision=CURRENT_TERRAIN_REVISION;
  const saved=await capture(value,evidence),read=readObservedTownSourceSync(JSON.parse(JSON.stringify(saved)),value);
  expect(read.status).toBe('ready');
  expect(saved.physicalSource).toEqual(evidence.physicalSource);
  Object.assign(evidence.physicalSource,{terrainRevision:999});
  await expect(capture(value,evidence)).rejects.toThrow(/another physical source/);
 });
 it('round-trips the exact normalized and adapted facts, preserving flat plot aliases',async()=>{
  expect(content.adapted.plan.plots.length).toBeGreaterThan(0);
  const before=JSON.stringify({content,proof}),saved=await capture(),bytes=JSON.stringify(saved);
  const read=await readObservedTownSource(JSON.parse(bytes),identity);expect(read.status).toBe('ready');
  if(read.status!=='ready')throw Error(read.status==='rejected'?read.reason:'Original observation was absent');
  expect(JSON.stringify(read.source)).toBe(bytes);
  expect(read.source.normalized).toEqual(content.normalized);expect(read.source.adapted).toEqual(content.adapted);
  expect(read.source.normalized.plots[0]).toBe(read.source.normalized.wards.flatMap(w=>w.plots)[0]);
  expect(JSON.stringify({content,proof})).toBe(before);
 });
 it('detaches nested geometry and mounted provenance in both directions',async()=>{
  const value=fixture(),evidence=mount(),saved=await capture(value,evidence),before=JSON.stringify(saved);
  value.adapted.plan.plots[0].footprint[0][0]+=100;evidence.physicalSource.originFeet.x+=100;
  expect(JSON.stringify(saved)).toBe(before);
  const read=await readObservedTownSource(saved,identity);if(read.status!=='ready')throw Error('Reader refused');
  read.source.normalized.wards[0].polygon[0][0]+=10;
  expect(JSON.stringify(saved)).toBe(before);
 });
 it('snapshots capture and read inputs before asynchronous hashing',async()=>{
  const value=fixture(),evidence=mount(),pending=capture(value,evidence);
  value.adapted.plan.plots[0].footprint[0][0]+=100;evidence.adaptedSignature='wrong';
  const saved=await pending;expect(saved.adapted).toEqual(content.adapted);
  const bytes=JSON.stringify(saved),reading=readObservedTownSource(saved,identity);
  saved.adapted.plan.plots[0].footprint[0][0]+=100;
  const read=await reading;expect(read.status).toBe('ready');
  if(read.status==='ready')expect(JSON.stringify(read.source)).toBe(bytes);
 });
 it('requires hashes of the actual supplied normalized and adapted generation',async()=>{
  const wrong=mount();wrong.adaptedSignature='b'.repeat(64);
  await expect(capture(fixture(),wrong)).rejects.toThrow(/mounted town source differs/);
  const value=fixture();value.normalized.wards[0].polygon[0][0]+=1;
  await expect(capture(value)).rejects.toThrow(/mounted town source differs/);
 });
 it.each(['worldSeed','burgId','layoutRevision'] as const)('refuses a different physical %s',async key=>{
  const wrong=mount();Object.assign(wrong.physicalSource,{[key]:key==='layoutRevision'?1:99});
  await expect(capture(fixture(),wrong)).rejects.toThrow(/another physical source/);
 });
 it.each([
  {...identity,worldSeed:42+2**32},{...identity,burgId:14},{...identity,layoutRevision:1 as const},
 ])('refuses another full world, burg or layout without changing the original',async expected=>{
  const saved=await capture(),before=JSON.stringify(saved),read=await readObservedTownSource(saved,expected);
  expect(read.status).toBe('rejected');expect(JSON.stringify(saved)).toBe(before);
 });
 it('distinguishes absence from an unsupported or changed original',async()=>{
  expect(await readObservedTownSource(undefined,identity)).toEqual({status:'absent'});
  const saved=await capture();
  for(const changed of [null,{},'recipe', {...saved,version:2},{...saved,unknownReaderField:true}].slice(1))
   expect((await readObservedTownSource(changed,identity)).status).toBe('rejected');
  const changed=structuredClone(saved);changed.adapted.plan.plots[0].footprint[0][0]+=1;
  const bytes=JSON.stringify(changed);expect((await readObservedTownSource(changed,identity)).status).toBe('rejected');
  expect(JSON.stringify(changed)).toBe(bytes);
 });
 it('refuses nonfinite data, duplicate plot ids and detached flat-plot disagreement',async()=>{
  const invalid=fixture();invalid.site.envelope.x=NaN;await expect(capture(invalid)).rejects.toThrow(/invalid/);
  const duplicate=fixture();duplicate.adapted.plan.plots.push(structuredClone(duplicate.adapted.plan.plots[0]));
  await expect(capture(duplicate)).rejects.toThrow(/plot identity/);
  const split=JSON.parse(JSON.stringify(content)) as TownSourceContent;split.normalized.plots[0].polygon[0][0]+=1;
  await expect(capture(split)).rejects.toThrow(/flat plots disagree/);
 });
 it('does not let object property ordering change source identity',async()=>{
  const saved=await capture(),reordered=Object.fromEntries(Object.entries(saved).reverse());
  expect((await readObservedTownSource(reordered,identity)).status).toBe('ready');
  expect(await townSourceSignature({a:1,b:[2,3]})).toBe(await townSourceSignature({b:[2,3],a:1}));
  await expect(townSourceSignature({bad:Infinity})).rejects.toThrow(/unsupported/);
 });
 it('refuses unsupported capture fields, sparse arrays and cycles before creating evidence',async()=>{
  await expect(capture({...fixture(),futureField:true} as TownSourceContent)).rejects.toThrow(/explicit data reader/);
  await expect(townSourceSignature(new Array(2))).rejects.toThrow(/unsupported/);
  const cycle:Record<string,unknown>={};cycle.self=cycle;
  await expect(townSourceSignature(cycle)).rejects.toThrow(/unsupported/);
 });
 it('uses the same guarded source synchronously before a generator can choose a recipe',async()=>{
  const saved=await capture(),read=readObservedTownSourceSync(saved,identity);
  expect(read).toEqual(await readObservedTownSource(saved,identity));
  expect(readObservedTownSourceSync(saved,{...identity,worldSeed:42+2**32}).status).toBe('rejected');
  const changed=structuredClone(saved);changed.adapted.plan.plots[0].footprint[0][0]+=1;
  expect(readObservedTownSourceSync(changed,identity).status).toBe('rejected');
 });
 it('canonical readers reuse both retained frames without adapting again or contaminating recipe caches',async()=>{
  const saved=await capture(),atlas=getBridgeAtlas(identity.worldSeed),before=JSON.stringify(saved);
  const recipe=getCanonicalTownPlan(atlas,identity.worldSeed,identity.burgId,2),recipeBefore=JSON.stringify(recipe);
  const normalized=getCanonicalTownPlan(atlas,identity.worldSeed,identity.burgId,2,saved);
  const adapted=canonicalArtifactTownForSiteFromAtlas(atlas,identity.worldSeed,saved.site,2,{observedTownSource:saved});
  expect(normalized).toEqual(saved.normalized);expect(adapted).toEqual(saved.adapted);
  expect(normalized).not.toBe(saved.normalized);expect(adapted).not.toBe(saved.adapted);
  normalized.footprint[0][0]+=1;adapted.plan.plots[0].id+=10000;
  expect(JSON.stringify(saved)).toBe(before);
  expect(getCanonicalTownPlan(atlas,identity.worldSeed,identity.burgId,2)).toBe(recipe);
  expect(JSON.stringify(recipe)).toBe(recipeBefore);
 });
 it('building choices and founding readers use retained plots rather than the current recipe',async()=>{
  const {townBuildingChoices}=await import('../townBuildingVisit');
  const {townRosterForBurg}=await import('../../townsim/townSimRegistration');
  const saved=await capture(),before=JSON.stringify(saved);
  expect(townBuildingChoices(identity.worldSeed,identity.burgId,2,saved).map(plot=>plot.id))
   .toEqual(saved.adapted.plan.plots.map(plot=>plot.id));
  const roster=townRosterForBurg(identity.worldSeed,identity.burgId,2,saved);
  expect(roster.occupants.length).toBeGreaterThan(0);
  const homes=new Set(saved.adapted.plan.plots.map(plot=>plot.id));
  expect(roster.occupants.every(person=>homes.has(person.homePlotId))).toBe(true);
  const changed=structuredClone(saved);changed.adapted.plan.plots[0].id+=99999;
  expect(()=>townBuildingChoices(identity.worldSeed,identity.burgId,2,changed)).toThrow(/source is unavailable/);
  expect(()=>townRosterForBurg(identity.worldSeed,identity.burgId,2,changed)).toThrow(/source is unavailable/);
  expect(JSON.stringify(saved)).toBe(before);
 });
 it('a warmed canonical cache never masks a corrupt record or relocates retained feet',async()=>{
  const saved=await capture(),atlas=getBridgeAtlas(identity.worldSeed);
  getCanonicalTownPlan(atlas,identity.worldSeed,identity.burgId,2);
  const changed=structuredClone(saved);changed.adapted.plan.plots[0].footprint[0][0]+=1;
  const before=JSON.stringify(changed);
  expect(()=>getCanonicalTownPlan(atlas,identity.worldSeed,identity.burgId,2,changed)).toThrow(/source has changed/);
  expect(()=>canonicalArtifactTownForSiteFromAtlas(atlas,identity.worldSeed,saved.site,2,{observedTownSource:changed})).toThrow(/source has changed/);
  const elsewhere={...saved.site,envelope:{...saved.site.envelope,x:saved.site.envelope.x+1}};
  expect(()=>canonicalArtifactTownForSiteFromAtlas(atlas,identity.worldSeed,elsewhere,2,{observedTownSource:saved})).toThrow(/another placement/);
  expect(JSON.stringify(changed)).toBe(before);
 });
 it('retains the actual Bagoldberg recipe including parcel, wall and normalized source facts',async()=>{
  // Real geometry; deliberately synthetic mounted fingerprint. This checks
  // portable source data, not admission of Hana's accepted native source.
  const worldSeed=1794095584964,atlas=getBridgeAtlas(worldSeed);
  const r=restoreAtlasGroundDrilldown({schemaVersion:1,regionAnchorBurgId:13,worldSeed,atlasCellId:2653,
   regionSeedPath:'wf:3094222532/cell:2653',regionBounds:{x:3864700,y:2953900,width:25000,height:25000},
   localSeedPath:'wf:3094222532/cell:2653/local:3877200-2966400',localBounds:{x:3875699.855274244,y:2964899.9275816833,width:3000,height:3000},
   focus:{kind:'town',id:13,xFt:3876927.889922573,yFt:2966630.371749211},returnTier:'local'},worldSeed,{13:{layoutRevision:2}},2);
  if(r.status!=='ready')throw Error('Actual retained recipe was refused');
  const site=r.drilldown.region.townSites.find(s=>s.burgId===13)!;
  const normalized=getCanonicalTownPlan(atlas,worldSeed,13,2),adapted=canonicalArtifactTownForSiteFromAtlas(atlas,worldSeed,site,2,{retainPropParcels:true});
  const actual={...identity,worldSeed,site,normalized,adapted},before=JSON.stringify(actual);
  expect(normalized.wards).toHaveLength(39);expect(adapted.plan.plots).toHaveLength(289);
  expect(adapted.propParcels!.length).toBeGreaterThan(0);expect(adapted.walls.gatehouses.length).toBeGreaterThan(0);
  const receipt=await captureObservedTownSource(actual,'0351-01-01T07:37:41.000Z',{
   physicalSource:{...physical,worldSeed,artifactSeedPath:r.drilldown.local.seedPath,originFeet:{x:r.drilldown.local.bounds.x,y:r.drilldown.local.bounds.y}},
   normalizedSignature:await townSourceSignature(normalized),adaptedSignature:await townSourceSignature(adapted)});
  // Original WebCrypto fixture digests, retained before the synchronous
  // reader reused the existing streaming SHA writer. No recipe is reselected.
  expect(receipt.normalizedSignature).toBe('a654bfdad77a6a6ace4416586683868a033ba4735d8cd51294d051343f90c692');
  expect(receipt.adaptedSignature).toBe('c5cadf6759e01559dec1c182b377538b580111ad0bfc11840f90ec056b6fe287');
  const read=await readObservedTownSource(JSON.parse(JSON.stringify(receipt)),{...identity,worldSeed});
  expect(read.status).toBe('ready');if(read.status!=='ready')throw Error('Original source was lost');
  expect(read.source.normalized).toEqual(normalized);expect(read.source.adapted).toEqual(adapted);
  const {atlasGroundAddressFromDrilldown}=await import('../../leaf3d/atlasGroundDrilldown');
  const {getWorldforgeLocalForCell}=await import('../../bridge/legacySubmapBridge');
  const address=atlasGroundAddressFromDrilldown(r.drilldown),layouts={13:{layoutRevision:2 as const,observedTownSource:receipt}};
  const restored=restoreAtlasGroundDrilldown(address,worldSeed,layouts,2);
  expect(restored.status).toBe('ready');
  if(restored.status==='ready')expect(restored.drilldown.local.townPlan).toEqual(receipt.adapted.plan);
  const burg=atlas.pack.burgs![13]!;
  const options={centerPx:[burg.x,burg.y] as const,townLayouts:layouts,terrainRevision:2 as const};
  const first=getWorldforgeLocalForCell(worldSeed,2653,options);
  expect(first.local.townPlan).toEqual(receipt.adapted.plan);
  expect(getWorldforgeLocalForCell(worldSeed,2653,options).local).toBe(first.local);
  const changed=structuredClone(receipt);changed.adapted.plan.plots[0].footprint[0][0]+=1;
  const invalid={13:{layoutRevision:2 as const,observedTownSource:changed}};
  expect(restoreAtlasGroundDrilldown(address,worldSeed,invalid,2).status).toBe('rejected');
  // Same seal and warmed Local key: corruption still refuses before reuse.
  expect(()=>getWorldforgeLocalForCell(worldSeed,2653,{...options,townLayouts:invalid})).toThrow(/source has changed/);
  expect(JSON.stringify(actual)).toBe(before);
 },60000);
});
