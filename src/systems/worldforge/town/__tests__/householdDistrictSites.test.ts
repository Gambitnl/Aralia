/** A fresh district must use real source land and retain its entire named
 * demand. These are source/capacity checks, not native terrain or passage QA. */
import {describe,it,expect} from 'vitest';
import {getBridgeAtlas} from '../../bridge/legacySubmapBridge';
import {getCanonicalTownPlan,canonicalArtifactTownForSiteFromAtlas,canonicalTownSeedPath,transformTownPlan,
 townSpanFtForBurg,CANON_TOWN_SPAN} from '../canonicalTown';
import {climateForBiomeId} from '../architectureStyle';
import {proposeHouseholdDistrict,proposeStreetFacingHouseholdDistrict,type HouseholdDistrictRequest} from '../householdDistrictSites';
import {toArtifactPlan} from '../townPlanAdapter';
import {buildingPlanSignature} from '../../interior/buildingSource';
import {blueprintForPlot} from '../../interior/generateInterior';
import {ruralFamilyMissingBeds} from '../../interior/ruralFamilyLayout';
import earcut from 'earcut';
import {roadCorridorPolygons} from '../../../world3d/publicCorridorFootprint';
import {proposeHouseholdSiteApproaches,type HouseholdSiteApproachRequest} from '../householdSiteApproaches';
import {footprintDistance} from '../../props/propFootprint';

function setup():HouseholdDistrictRequest {
 const worldSeed=20261108,burgId=856,atlas=getBridgeAtlas(worldSeed),burg=atlas.pack.burgs?.[burgId];
 if(!burg)throw Error('Missing canonical burg');
 const culture=burg.culture===undefined?undefined:atlas.pack.cultures?.[burg.culture],biome=atlas.pack.cells.biome?.[burg.cell];
 if(!culture?.type||biome===undefined)throw Error('Missing canonical culture or biome');
 return {use:'fresh-source-proposal',sourceKey:'fixture:actual-Loueiras:ward1',wardIndex:1,
  source:structuredClone(transformTownPlan(getCanonicalTownPlan(atlas,worldSeed,burgId,2),townSpanFtForBurg(atlas,burgId)/CANON_TOWN_SPAN)),
  town:structuredClone(canonicalArtifactTownForSiteFromAtlas(atlas,worldSeed,{burgId,envelope:{x:0,y:0,width:0,height:0},gates:[]},2).plan),
  seedPath:canonicalTownSeedPath(worldSeed,burgId),
  context:{cultureType:culture.type,climate:climateForBiomeId(biome)}};
}
/** An authored land/street fixture isolates frontage geometry. Its household
 * demand remains the actual source family; this is not native-world proof. */
function streetFixture():HouseholdDistrictRequest&{frontage:NonNullable<HouseholdDistrictRequest['frontage']>} {
 const input=setup(),source=input.source,old=source.wards[1],family=structuredClone(old.plots.find(p=>p.homeId==='b13')!);
 const rect=(x:number,z:number,w:number,d:number):[number,number][]=>[[x,z],[x+w,z],[x+w,z+d],[x,z+d]];
 family.polygon=rect(10,5,30,30);
 source.wards=[{...old,polygon:rect(0,0,200,100),block:rect(5,5,190,90),plots:[family]}];
 source.plots=[family];source.civic=[];source.civicGrounds=[];source.courtyards=[];source.farmsteads=[];
 source.streetNetwork=[{centerline:[[0,0],[200,0]],width:10,tier:'lane',role:'ward'}];
 return {...input,wardIndex:0,sourceKey:'authored-street:actual-family-b13',source,
  town:toArtifactPlan(source,input.town.burgId).plan,frontage:{publicStreetIds:[0],maxSetbackFt:12}};
}

describe('complete fresh districts on actual ward land',()=>{
 it('tries explicit bounded row depths without expanding the ward or changing its families',()=>{
  const input=setup();input.frontSetbackFt=5;input.unusedCandidates='withdraw';input.lotDepthsFt=[45,80];
  const before=JSON.stringify(input),result=proposeHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.lotDepthFt).toBe(45);
  expect(result.allocation.assignments.map(a=>a.plotId).sort((a,b)=>a-b)).toEqual([13,14,15]);
  expect(result.input.boundary).toEqual(input.source.wards[input.wardIndex].polygon);
  for(const assignment of result.allocation.assignments){
   const parcel=result.input.sites.find(s=>s.id===assignment.siteId)!.footprint;
   expect(Math.hypot(parcel[3][0]-parcel[0][0],parcel[3][1]-parcel[0][1])).toBeLessThanOrEqual(45+1e-6);
   expect(ruralFamilyMissingBeds(assignment.fit.plan)).toBe(0);
  }
  expect(JSON.stringify(input)).toBe(before);
  const original=proposeHouseholdDistrict({...input,lotDepthsFt:undefined});
  expect(original.status).toBe('proposal');expect(original).not.toHaveProperty('lotDepthFt');
 });

 for(const depths of [[],[24],[121],[45,45],[NaN],[25,30,35,40,45,50,55]])
  it('refuses an invalid or unbounded row-depth offer '+JSON.stringify(depths),()=>{
   const input=setup(),before=JSON.stringify(input);
   const result=proposeHouseholdDistrict({...input,lotDepthsFt:depths});
   expect(result.status).toBe('refused');if(result.status==='refused')expect(result.reason).toBe('budget');
   expect(JSON.stringify(input)).toBe(before);
  });
 it('explicitly withdraws only unused fresh candidates while preserving every occupied parcel and source',()=>{
  const input=setup();input.frontSetbackFt=5;input.unusedCandidates='withdraw';
  const before=JSON.stringify(input),result=proposeHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.input.sites).toHaveLength(3);
  expect(result.withdrawnSiteIds).toHaveLength(2);expect(result.allocation.unusedSiteIds).toEqual([]);
  expect(result.input.sites.map(s=>s.id).sort()).toEqual(result.allocation.assignments.map(a=>a.siteId).sort());
  expect(result.input.reserved).toEqual(input.source.wards.filter((_,i)=>i!==input.wardIndex).map(w=>w.block));
  expect(JSON.stringify(input)).toBe(before);
 });
 it('connects the complete actual ward with an explicit entrance yard and finalized candidate bank',()=>{
  const request=setup();request.frontSetbackFt=5;request.unusedCandidates='withdraw';
  const before=JSON.stringify(request),district=proposeHouseholdDistrict(request);
  if(district.status!=='proposal')throw Error(JSON.stringify(district));
  const boundary=district.input.boundary,indices=earcut(boundary.flat());
  const triangles=Array.from({length:indices.length/3},(_,i)=>indices.slice(i*3,i*3+3).map(j=>boundary[j]));
  const roads=district.input.town.streets.filter(s=>[0,2].includes(s.id));
  const strips=roadCorridorPolygons(roads.map(s=>({widthM:s.widthFt*.3048,
   points:s.centerline.map(([x,z])=>({x:x*.3048,z:z*.3048}))})))!;
  // This is explicit diagnostic land and a 1.2 m circular body fixture, not
  // lawful land, actual player support, operating doors or native walking.
  const approach:HouseholdSiteApproachRequest={input:district.input,allocation:district.allocation,
   landBoundary:boundary,landRegions:[...triangles,...strips.map(p=>p.map(v=>[v.x/.3048,v.z/.3048] as [number,number]))],
   publicStreetIds:[0,2],bodySourceKey:'geometry-fixture-1.2m-no-physical-admission',radiusFt:.6/.3048,heightFt:2/.3048,widthFt:8,
   pointClear:()=>true,segmentClear:()=>true,entryGeometryClear:()=>true,sourceStillCurrent:()=>true};
  const result=proposeHouseholdSiteApproaches(approach);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.paths.map(p=>p.plotId)).toEqual([13,14,15]);expect(result.paths.every(p=>p.widthFt===8)).toBe(true);
  expect(proposeHouseholdSiteApproaches({...approach,pointClear:()=>false})).toMatchObject({status:'refused',unplacedPlotIds:[13,14,15]});
  expect(JSON.stringify(request)).toBe(before);
 });
 it('keeps unused alternatives reserved unless withdrawal is explicitly requested',()=>{
  const input=setup();input.frontSetbackFt=5;const result=proposeHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.input.sites).toHaveLength(5);expect(result.allocation.unusedSiteIds).toHaveLength(2);
  expect(result.withdrawnSiteIds).toBeUndefined();
 });
 it('refuses invalid planning policies and an impossible yard without falling back to whole parcels',()=>{
  for(const change of [{frontSetbackFt:-5},{frontSetbackFt:2.5},{unusedCandidates:'unknown'}]){
   const input={...setup(),...change} as HouseholdDistrictRequest;
   expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'land',unplacedPlotIds:[13,14,15]});
  }
  expect(proposeHouseholdDistrict({...setup(),frontSetbackFt:500})).toMatchObject({status:'refused',reason:'no-complete-fit',unplacedPlotIds:[13,14,15]});
 });
 it('fits a complete actual family on an authored source-street frontage',()=>{
  const input=streetFixture(),before=JSON.stringify(input),result=proposeStreetFacingHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.frontageStreetIds).toEqual([0]);expect(result.allocation.assignments).toHaveLength(1);
  expect(result.allocation.assignments[0].homeId).toBe('b13');
  for(const site of result.input.sites){expect(site.footprint[0][1]).toBeCloseTo(5);expect(site.footprint[1][1]).toBeCloseTo(5);}
  expect(JSON.stringify(input)).toBe(before);
 });
 it.each([{ids:[999]},{ids:[0,0]},{ids:[-1]}])('refuses invalid designated street ids $ids',({ids})=>{
  const input=streetFixture();input.frontage.publicStreetIds=ids;
  expect(proposeStreetFacingHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'frontage'});
 });
 it('accepts reversed densified source street pieces without changing public selection',()=>{
  const input=streetFixture();input.source.streetNetwork[0].centerline=[[200,0],[100,0],[0,0]];
  input.town=toArtifactPlan(input.source,input.town.burgId).plan;
  expect(proposeStreetFacingHouseholdDistrict(input)).toMatchObject({status:'proposal',frontageStreetIds:[0]});
 });
 it('never spans a private frontage gap between two selected street pieces',()=>{
  const input=streetFixture(),road=input.source.streetNetwork[0];
  input.source.streetNetwork=[{...road,centerline:[[0,0],[80,0]]},{...road,centerline:[[120,0],[200,0]]}];
  input.town=toArtifactPlan(input.source,input.town.burgId).plan;input.frontage.publicStreetIds=[1,0];
  const result=proposeStreetFacingHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.frontageStreetIds).toEqual([0,1]);
  for(const site of result.input.sites){const xs=site.footprint.slice(0,2).map(p=>p[0]);
   expect(Math.max(...xs)<=80+1e-6||Math.min(...xs)>=120-1e-6).toBe(true);}
 });
 it('refuses forged artifact streets instead of treating them as public source geometry',()=>{
  const input=streetFixture();input.town.streets[0].centerline[0][1]+=1;
  expect(proposeStreetFacingHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'frontage'});
 });
 it('does not silently use the capacity-only strategy when required frontage is missing',()=>{
  const input=streetFixture();delete (input as HouseholdDistrictRequest).frontage;
  expect(proposeStreetFacingHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'frontage'});
 });
 it('retains all real ward families when the old rear-facing capacity layout is refused',()=>{
  const input=setup();input.frontage={publicStreetIds:[2],maxSetbackFt:12};
  expect(proposeStreetFacingHouseholdDistrict({...input,frontage:input.frontage})).toMatchObject({status:'refused',unplacedPlotIds:[13,14,15],unplacedHomeIds:['b13','b14','b15']});
 });
 it('refuses an explicit frontage request without any designated source street',()=>{
  const input=setup();input.frontage={publicStreetIds:[],maxSetbackFt:12};
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'frontage',unplacedPlotIds:[13,14,15]});
 });
 it('fits every family of the selected actual ward without rewriting its source',()=>{
  const input=setup(),before=JSON.stringify(input),result=proposeHouseholdDistrict(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.allocation.assignments.map(a=>a.plotId)).toEqual([13,14,15]);
  expect(result.input.plotIds).toEqual([13,14,15]);expect(result.input.boundary).toEqual(input.source.wards[1].polygon);
  expect(result.input.reserved).toHaveLength(input.source.wards.length-1);
  expect(result.input.sites.every(s=>s.ensemble.blockKey.startsWith(input.sourceKey+'/1/'))).toBe(true);
  for(const a of result.allocation.assignments){
   const old=input.town.plots.find(p=>p.id===a.plotId)!;
   expect(a.homeId).toBe(old.pop!.homeId);expect(a.fit.input.storeys).toBe(old.storeys);
   expect(a.fit.input.household!.homeId).toBe(old.pop!.homeId);
   expect(ruralFamilyMissingBeds(a.fit.plan)).toBe(0);
   expect(buildingPlanSignature(blueprintForPlot(a.fit.input,input.seedPath))).toBe(a.fit.planSignature);
  }
  // The first cut jumped from 30x30 straight to the full 30x70 parcel for
  // this four-person family. Intermediate depths must keep its complete
  // program while leaving more land as yard; this is not a universal minimum.
  const family=result.allocation.assignments.find(a=>a.plotId===15)!;
  expect(family.fit.input.household!.slots).toHaveLength(4);
  expect(family.fit.plan.footprintCells.length*25*2).toBeLessThan(3900);
  expect(JSON.stringify(input)).toBe(before);
 });
 it('canonicalizes offered cut order without changing its complete match',()=>{
  const input=setup(),before=proposeHouseholdDistrict(input);
  expect(proposeHouseholdDistrict({...input,lotWidthsFt:[65,35,50]})).toEqual(before);
 });
 it('keeps a missing artifact family in the refused home census',()=>{
  const input=setup();input.town.plots=input.town.plots.filter(p=>p.id!==14);
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'source',unplacedHomeIds:['b13','b14','b15']});
 });
 it('refuses another coordinate frame instead of treating equal home ids as geometry identity',()=>{
  const input=setup(),p=input.town.plots.find(p=>p.id===13)!;p.footprint=p.footprint.map(([x,z])=>[x+10000,z]);
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'source'});
 });
 it('preserves workplace joins between the source census and artifact',()=>{
  const input=setup();input.town.plots.find(p=>p.id===13)!.pop!.workplaceId='different-workplace';
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'source'});
 });
 it('refuses an artifact that invents a different floor allowance',()=>{
  const input=setup();input.town.plots.find(p=>p.id===13)!.storeys=1;
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'source'});
 });
 it('refuses a mixed-floor ward without assigning the majority height to its families',()=>{
  const input=setup();input.wardIndex=2;
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'unsupported-district',
   unplacedPlotIds:[17,18,19,20,21,22]});
 });
 // Retaining valid touching parcels runs the full bounded furnished search.
 // Measured at 8.6 seconds twice locally; 15 s was exceeded on loaded Linux
  // CI (runs 49279180437, 49343912208), so this case gets the 60 s lane cap.
 it('keeps curved-row parcel collisions from invalidating an otherwise well-formed source job',()=>{
  const input=setup();input.wardIndex=3;
  const result=proposeHouseholdDistrict(input);
  expect(result.status==='proposal'||result.reason!=='land').toBe(true);
  if(result.status==='refused')expect(result.unplacedPlotIds).toEqual([26,27,28]);
 },60000);
 it('reserves another ward private yard even where it has no building',()=>{
  const input=setup();input.source.wards[0].block=structuredClone(input.source.wards[1].block);
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'no-complete-fit',unplacedPlotIds:[13,14,15]});
 });
 it('shares one fitting budget across alternative cuts and never returns a lucky partial match',()=>{
  const input=setup();input.maxFitChecks=1;
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'budget',checks:1,unplacedPlotIds:[13,14,15]});
 });
 it('refuses retained source requests before proposing new land',()=>{
  const input=setup();input.context.retainedSource={} as NonNullable<typeof input.context.retainedSource>;
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'retained-source',checks:0});
 });
 it('requires actual population evidence instead of inventing a settlement scale',()=>{
  const input=setup();input.source.demographics=undefined;
  expect(proposeHouseholdDistrict(input)).toMatchObject({status:'refused',reason:'source'});
 });
});

describe('fresh household land-use preservation',()=>{
 function input():HouseholdDistrictRequest {
  const request=streetFixture();request.source.openLand=[];
  request.town=toArtifactPlan(request.source,request.town.burgId).plan;
  request.landUsePolicy='preserve-open-land-v1';return request;
 }
 const parcel=(x:number,width:number)=>({kind:'orchard' as const,source:'ward' as const,
  polygon:[[x,0],[x+width,0],[x+width,100],[x,100]] as [number,number][]});
 it('fits a family beside its retained orchard rather than occupying its land',()=>{
  const request=input();request.source.openLand=[parcel(100,100)];
  const before=JSON.stringify(request),result=proposeHouseholdDistrict(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.allocation.assignments.map(a=>a.homeId)).toEqual(['b13']);
  const orchard=request.source.openLand[0].polygon.map(([x,z])=>({x,z}));
  for(const site of result.input.sites)expect(footprintDistance(site.footprint.map(([x,z])=>({x,z})),orchard)).toBeGreaterThan(0);
  expect(JSON.stringify(request)).toBe(before);
 });
 it('refuses complete housing capacity when productive land occupies every frontage',()=>{
  const request=input();request.source.openLand=[parcel(0,200)];
  const before=JSON.stringify(request);
  expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'no-complete-fit'});
  expect(JSON.stringify(request)).toBe(before);
  // Earlier capacity-only requests retain their exact behavior. This is a
  // deliberately selected new policy, not a silent replan of saved households.
  delete request.landUsePolicy;
  expect(proposeHouseholdDistrict(request).status).toBe('proposal');
 });
 it.each(['yard','garden','paddock','ruin'] as const)('also preserves existing %s uses',kind=>{
  const request=input();request.source.openLand=[{...parcel(0,200),kind}];
  expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'no-complete-fit'});
 });
 it('refuses unknown land policies instead of ignoring them',()=>{
  const request=input();request.landUsePolicy='clear-orchard' as HouseholdDistrictRequest['landUsePolicy'];
  expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'land'});
 });
});

describe('explicit detached household parcel layout',()=>{
 function input():HouseholdDistrictRequest {
  const request=streetFixture(),first=request.source.wards[0].plots[0];
  first.ensemble={...first.ensemble!,kind:'row',eaveStoreys:2};
  const second=structuredClone(first);
  second.homeId='b-new-neighbor';second.ensemble={...second.ensemble!,eaveStoreys:1};second.polygon=second.polygon.map(([x,z])=>[x+70,z]);
  request.source.wards[0].plots.push(second);request.source.plots.push(second);
  request.town=toArtifactPlan(request.source,request.town.burgId).plan;
  request.parcelLayout={recipe:'detached-household-parcels-v1',homeEnvelopes:request.town.plots.map(p=>({plotId:p.id,
   sizes:[{widthFt:40,depthFt:60}]})),maxPlacementChecks:10000};
  request.maxFitChecks=64;request.frontSetbackFt=5;return request;
 }

 describe('geometry-cached parcel search',()=>{
  function cached(){
   const request=input();request.parcelLayout!.searchRecipe='geometry-cached-v1';return request;
  }
  it('keeps duplicate geometric offers as separate fully fitted households',()=>{
   const request=cached(),before=JSON.stringify(request),result=proposeHouseholdDistrict(request);
   expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
   expect(result.searchRecipe).toBe('geometry-cached-v1');
   expect(result.collisionChecks).toBeGreaterThan(0);expect(result.candidateChecks).toBeGreaterThanOrEqual(result.collisionChecks!);
   expect(result.uniqueRectangles).toBeGreaterThan(1);
   expect(new Set(result.allocation.assignments.map(a=>a.homeId)).size).toBe(2);
   expect(new Set(result.allocation.assignments.map(a=>a.siteId)).size).toBe(2);
   for(const a of result.allocation.assignments){
    expect(a.fit.input.storeys).toBe(request.town.plots.find(p=>p.id===a.plotId)!.storeys);
    expect(ruralFamilyMissingBeds(a.fit.plan)).toBe(0);
   }
   expect(JSON.stringify(request)).toBe(before);
  });
  it('keeps cache state local to one job and deterministic across JSON/offer order',()=>{
   const request=cached(),first=proposeHouseholdDistrict(request);
   expect(proposeHouseholdDistrict(request)).toEqual(first);
   const restored=JSON.parse(JSON.stringify(request)) as HouseholdDistrictRequest;
   restored.parcelLayout!.homeEnvelopes=[...restored.parcelLayout!.homeEnvelopes].reverse();
   expect(JSON.stringify(proposeHouseholdDistrict(restored))).toBe(JSON.stringify(first));
  });
  for(const field of ['maxPlacementChecks','maxCollisionChecks','maxCandidateChecks'] as const)
   it('refuses the complete job when '+field+' exhausts without a partial allocation',()=>{
    const request=cached();request.parcelLayout![field]=1;
    const result=proposeHouseholdDistrict(request);
    expect(result).toMatchObject({status:'refused',reason:'budget',searchRecipe:'geometry-cached-v1'});
    expect(result).not.toHaveProperty('allocation');
    if(result.status==='refused')expect(result.unplacedPlotIds).toHaveLength(2);
    if(field==='maxCollisionChecks')expect(result.collisionChecks).toBe(1);
    if(field==='maxCandidateChecks')expect(result.candidateChecks).toBe(1);
   });
  for(const [field,value]of [['maxCollisionChecks',0],['maxCollisionChecks',1000001],['maxCollisionChecks',1.5],
    ['maxCandidateChecks',0],['maxCandidateChecks',5000001],['maxCandidateChecks',NaN]] as const)
   it('refuses an invalid '+field+' '+value+' before generation',()=>{
    const request=cached();request.parcelLayout![field]=value;
    expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'budget',checks:0});
   });
  it('refuses an unsupported search recipe without silently selecting the old search',()=>{
   const request=cached();request.parcelLayout!.searchRecipe='future' as NonNullable<HouseholdDistrictRequest['parcelLayout']>['searchRecipe'];
   expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'budget',checks:0});
  });
  it('does not ignore collision knobs when the cached search was not explicitly selected',()=>{
   const request=input();request.parcelLayout!.maxCollisionChecks=10;
   expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'budget',checks:0});
  });
 });

 it('fits complete mixed original heights with explicit side yards instead of party walls',()=>{
  const request=input(),before=JSON.stringify(request);
  expect([...new Set(request.town.plots.map(p=>p.storeys))].sort()).toEqual([1,2]);
  const result=proposeHouseholdDistrict(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.parcelLayoutRecipe).toBe('detached-household-parcels-v1');
  expect(result).not.toHaveProperty('lotWidthFt');
  expect(result.allocation.assignments).toHaveLength(2);
  for(const a of result.allocation.assignments){
   const home=request.town.plots.find(p=>p.id===a.plotId)!,site=result.input.sites.find(s=>s.id===a.siteId)!;
   expect(a.fit.input.storeys).toBe(home.storeys);expect(ruralFamilyMissingBeds(a.fit.plan)).toBe(0);
   expect(site.sideSetbackFt).toBe(5);expect(site.frontSetbackFt).toBe(5);
   expect(a.fit.input.ensemble).toMatchObject({kind:'detached',partyWallLeft:false,partyWallRight:false});
   expect(a.fit.input.ensemble?.heightRecipe).toBe('household-site-v1');
   expect(a.parcelFootprint).toEqual(site.footprint);
   expect(Math.hypot(a.fit.input.footprint[0][0]-site.footprint[0][0],a.fit.input.footprint[0][1]-site.footprint[0][1])).toBeCloseTo(Math.sqrt(50),5);
  }
  expect(JSON.stringify(request)).toBe(before);
 });
 it('canonicalizes offer enumeration without changing the complete proposal',()=>{
  const request=input(),first=proposeHouseholdDistrict(request);
  request.parcelLayout!.homeEnvelopes=[...request.parcelLayout!.homeEnvelopes].reverse();
  expect(proposeHouseholdDistrict(request)).toEqual(first);
 });
 it('refuses a null household offer without losing the census or throwing',()=>{
  const request=input();request.parcelLayout!.homeEnvelopes=[null,...request.parcelLayout!.homeEnvelopes.slice(1)] as unknown as NonNullable<HouseholdDistrictRequest['parcelLayout']>['homeEnvelopes'];
  expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'budget'});
 });
 it('retains the entire census when a family has no envelope offer',()=>{
  const request=input();request.parcelLayout!.homeEnvelopes=request.parcelLayout!.homeEnvelopes.slice(0,1);
  const result=proposeHouseholdDistrict(request);expect(result).toMatchObject({status:'refused',reason:'budget'});
  if(result.status==='refused')expect(result.unplacedPlotIds).toHaveLength(2);
 });
 it('refuses a bounded placement search without publishing its partial family',()=>{
  const request=input();request.parcelLayout!.maxPlacementChecks=1;
  const result=proposeHouseholdDistrict(request);expect(result).toMatchObject({status:'refused',reason:'budget'});
  expect(result).not.toHaveProperty('allocation');
 });
 for(const sizes of [[{widthFt:12.5,depthFt:60}],[{widthFt:40,depthFt:60},{widthFt:40,depthFt:60}],[]])
  it('refuses malformed or duplicate offered envelopes '+JSON.stringify(sizes),()=>{
   const request=input();request.parcelLayout!.homeEnvelopes[0].sizes=sizes;
   expect(proposeHouseholdDistrict(request)).toMatchObject({status:'refused',reason:'budget'});
  });
});
