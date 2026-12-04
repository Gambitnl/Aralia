/** Authored two-ward source fixtures exercise complete assembly/refusal.
 * Actual 17-home CPU production is retained separately as bounded proof. */
import {beforeAll,describe,it,expect} from 'vitest';
import {serialize} from 'node:v8';
import {getBridgeAtlas,getWorldforgeLocalForCell} from '../../bridge/legacySubmapBridge';
import {getCanonicalTownPlan,canonicalArtifactTownForSiteFromAtlas,canonicalTownSeedPath,transformTownPlan} from '../canonicalTown';
import {toArtifactPlan} from '../townPlanAdapter';
import {proposeHouseholdDistrict,type HouseholdDistrictRequest} from '../householdDistrictSites';
import {prepareHouseholdTown,prepareHouseholdFoundingOrigin,assembleCurrentHouseholdTown,
 readPreparedHouseholdTown,readFreshCurrentHouseholdLife,type PreparedHouseholdTown} from '../preparedHouseholdTown';
import type {TownSimState} from '../../townsim/types';
import type {TownSourceContent} from '../observedTownSource';
import {residentSourceDigest} from '../../../../components/World3D/residentSourceDigest';
import {makeGroundWorld} from '../../bridge/groundChunkLoader';
const rect=(x:number,y:number,w:number,d:number):[number,number][]=>[[x,y],[x+w,y],[x+w,y+d],[x,y+d]];
function fixture(recipe:'household-demand-v1'|'household-demand-v2'='household-demand-v1',frameOrigin:readonly[number,number]=[0,0],climate:HouseholdDistrictRequest['context']['climate']='temperate'){
 const worldSeed=20261108,burgId=856,atlas=getBridgeAtlas(worldSeed),site={burgId,envelope:{x:frameOrigin[0],y:frameOrigin[1],width:400,height:200},gates:[]};
 const normalized=structuredClone(getCanonicalTownPlan(atlas,worldSeed,burgId,2));
 const family=canonicalArtifactTownForSiteFromAtlas(atlas,worldSeed,site,2).family;
 normalized.wards=normalized.wards.slice(0,2).map((ward,i)=>{
  const plot=structuredClone(ward.plots.find(p=>p.residential)!);
  Object.assign(plot,{homeId:'b'+i,polygon:rect(i?50:-160,-50,40,60),shape:'rect',residential:true,
   occupants:3,buildingType:'townhouse',district:'common',workRole:'labourer',workplaceId:undefined,
   ensemble:{kind:'detached',blockKey:'authored:'+i,partyWallLeft:false,partyWallRight:false,eaveStoreys:2,
    heightRecipe:'household-site-v1',lotProfile:'full-envelope',ensembleSignature:'authored:'+i}});
  return{...ward,wealth:'common' as const,civic:undefined,polygon:rect(i?25:-185,-85,160,170),
   block:rect(i?30:-180,-80,150,160),plots:[plot]};
 });
 normalized.plots=normalized.wards.flatMap(w=>w.plots);normalized.civic=[];normalized.civicGrounds=[];
 normalized.farmsteads=[];normalized.courtyards=[];normalized.streetNetwork=[];normalized.streets=[];
 const feet=transformTownPlan(normalized,1,frameOrigin[0]+200,frameOrigin[1]+100),adapted={...toArtifactPlan(feet,burgId,family,climate,{retainPropParcels:true}),family};
 let base:TownSourceContent={worldSeed,burgId,layoutRevision:2 as const,site,normalized,adapted};
 let sourceFeet=feet,town=adapted.plan;
 const seedPath=canonicalTownSeedPath(worldSeed,burgId);
 const request=(wardIndex:number):HouseholdDistrictRequest=>({use:'fresh-source-proposal',sourceKey:'authored:ward:'+wardIndex,
  wardIndex,source:sourceFeet,town,seedPath,context:{cultureType:'Generic',climate},
  parcelLayout:{recipe:'detached-household-parcels-v1',homeEnvelopes:[{plotId:wardIndex,sizes:[{widthFt:40,depthFt:60}]}]},
  maxFitChecks:64,frontSetbackFt:5});
 const initial=request(0),founding=proposeHouseholdDistrict(initial);
 if(founding.status!=='proposal')throw Error(JSON.stringify(founding));
 const origin=prepareHouseholdFoundingOrigin(prepareHouseholdTown(base,initial,founding,1),base,-1095,'urban-residential-v1');
 // Current preparation starts from the deliberately selected founding source.
 base=origin.source.content;sourceFeet=transformTownPlan(base.normalized,1,frameOrigin[0]+200,frameOrigin[1]+100);town=base.adapted.plan;
 const state:TownSimState={burgId,layoutRevision:2,lastSimDay:0,nextVillagerId:4,
  householdFounding:origin,chronicle:{burgId,events:[],nextEventId:1},villagers:{
   1:{occupantId:1,householdMemberId:'b0:head',name:'Current head',race:'Human',bornDay:-30*365,homePlotId:0,parentIds:[],childIds:[2],wealth:50},
   2:{occupantId:2,householdMemberId:'b0:child:2',name:'Current child',race:'Human',bornDay:-365,homePlotId:0,parentIds:[1],childIds:[],wealth:0},
   3:{occupantId:3,householdMemberId:'b9:child:3',name:'Moved adult',race:'Human',bornDay:-25*365,homePlotId:1,parentIds:[],childIds:[],wealth:50},
  }};
 const shards=[0,1].map(i=>{const r=request(i);r.context.currentHouseholdDemand={use:'fresh-source-proposal',state,...(recipe==='household-demand-v2'?{layoutRecipe:recipe}:{})};
  const p=proposeHouseholdDistrict(r);if(p.status!=='proposal')throw Error(JSON.stringify(p));
  return prepareHouseholdTown(base,r,p,1);});
 return{base,state,shards,joint:assembleCurrentHouseholdTown(base,shards,'authored:joint')};
}
const reseal=(p:PreparedHouseholdTown)=>{const{signature,...body}=p;return{...body,signature:residentSourceDigest(body)};};
describe('joint current household town source',()=>{
 let f:ReturnType<typeof fixture>;
 beforeAll(()=>{f=fixture();});
 it('combines every ward deterministically and retains original packets and exact life',()=>{
  const before=structuredClone(f);
  expect(assembleCurrentHouseholdTown(f.base,[...f.shards].reverse(),'authored:joint')).toEqual(f.joint);
  expect(f.joint.plans.map(p=>p.plotId)).toEqual([0,1]);
  expect(f.joint.assembly?.districts).toHaveLength(2);
  const restored=readPreparedHouseholdTown(JSON.parse(JSON.stringify(f.joint)),f.base);
  expect(readFreshCurrentHouseholdLife(restored,f.state).state).toEqual(f.state);
  expect(f).toEqual(before);
 });
 it('retains explicit construction v2 through complete preparation, JSON and current life',()=>{
  const v2=fixture('household-demand-v2'),before=structuredClone(v2);
  const restored=readPreparedHouseholdTown(JSON.parse(JSON.stringify(v2.joint)),v2.base);
  expect(restored.content.adapted.plan.plots.every(p=>p.householdLayoutRecipe==='household-demand-v2')).toBe(true);
  expect(restored.content.normalized.plots.every(p=>p.householdLayoutRecipe==='household-demand-v2')).toBe(true);
  expect(readFreshCurrentHouseholdLife(restored,v2.state).state).toEqual(v2.state);
  expect(v2.state.householdFounding!.source.content.adapted.plan.plots.some(p=>p.householdLayoutRecipe==='household-demand-v1')).toBe(true);
  expect(v2).toEqual(before);
 });
 it('builds the explicit current v2 source through ordinary resident and physical production',()=>{
  const atlas=getBridgeAtlas(20261108),burg=atlas.pack.burgs![856];
  const cached=getWorldforgeLocalForCell(20261108,burg.cell,{terrainRevision:2,centerPx:[burg.x,burg.y]});
  const cacheBefore=serialize(cached).toString('hex'),local=structuredClone(cached.local),region=structuredClone(cached.region);
  // The authored source must be inside this actual physical window. The
  // production coverage guard correctly refuses an off-window fixture.
  const v2=fixture('household-demand-v2',[local.bounds.x+300,local.bounds.y+300],'marsh'),before=structuredClone(v2);
  region.townSites=[structuredClone(v2.joint.content.site)];
  local.townPlan=structuredClone(v2.joint.content.adapted.plan);
  const world=makeGroundWorld(local,20261108,region,{anchorCellId:cached.anchorCellId,propGenerationRevision:2,
   preparedHouseholdTown:v2.joint,freshCurrentHouseholdLife:{use:'fresh-current-household-life-v1',state:v2.state}});
  for(const p of v2.joint.plans){
   const b=world.buildings.find(b=>b.id===`wf-plot-856-${p.plotId}`);
   expect(b?.blueprintSignature).toBe(p.planSignature);expect(b?.parts.length).toBeGreaterThan(0);
   const people=Object.values(v2.state.villagers).filter(v=>v.homePlotId===p.plotId);
   expect(b?.occupants?.map(o=>[o.householdMemberId,o.name,o.race]).sort())
    .toEqual(people.map(o=>[o.householdMemberId,o.name,o.race]).sort());
  }
  expect(v2).toEqual(before);
  // Byte comparison preserves typed arrays and explicit undefined fields
  // without comparing native and test-environment clone prototypes.
  expect(serialize(cached).toString('hex')).toBe(cacheBefore);
 },60000);
 it('refuses a resealed downgrade of an established current v2 proposal',()=>{
  const v2=fixture('household-demand-v2'),changed=structuredClone(v2.joint);
  changed.content.adapted.plan.plots[0].householdLayoutRecipe='household-demand-v1';
  changed.content.normalized.plots[0].householdLayoutRecipe='household-demand-v1';
  expect(()=>readPreparedHouseholdTown(reseal(changed),v2.base)).toThrow();
 });
 it('refuses an omitted ward and duplicated ward instead of publishing a partial town',()=>{
  for(const shards of [f.shards.slice(0,1),[f.shards[0],f.shards[0]]])
   expect(()=>assembleCurrentHouseholdTown(f.base,shards,'incomplete')).toThrow();
 });
 it('refuses unrelated source changes even when the child packet is resealed',()=>{
  const changed=structuredClone(f.shards);changed[0].content.adapted.openLand=[];
  // Ensure this is actually a change even when the source has no open land.
  changed[0].content.site.envelope.x+=1;changed[0]=reseal(changed[0]);
  expect(()=>assembleCurrentHouseholdTown(f.base,changed,'changed')).toThrow();
 });
 it('refuses resealed joint parcel expansion beyond its ward',()=>{
  const changed=structuredClone(f.joint),parcel=changed.content.adapted.propParcels!.find(p=>p.plotId===0)!;
  parcel.polygon=parcel.polygon.map(([x,z])=>[x-1000,z]);
  expect(()=>readPreparedHouseholdTown(reseal(changed),f.base)).toThrow();
 });
 it('refuses changed census identity, day and source before accepting fresh life',()=>{
  for(const change of ['identity','day','source'] as const){
   const state=structuredClone(f.state);
   if(change==='identity')state.villagers[1].householdMemberId='b0:different';
   if(change==='day')state.lastSimDay++;
   if(change==='source')state.burgId++;
   expect(()=>readFreshCurrentHouseholdLife(f.joint,state)).toThrow();
  }
 });
 for(const key of ['observedTownSource','buildingSources','residentPhysicalState','buildingDoors','staffOccupancyRevision','residentAgePolicyRevision'] as const)
  it('refuses retained or admitted '+key+' instead of treating it as fresh',()=>{
   const state=structuredClone(f.state);Object.assign(state,{[key]:key==='buildingDoors'?{0:{door:true}}:key.endsWith('Revision')?1:{}});
   expect(()=>readFreshCurrentHouseholdLife(f.joint,state)).toThrow();
  });
 it('refuses current physical generation without the explicit life input before touching the local world',()=>{
  const local={townPlan:f.joint.content.adapted.plan} as Parameters<typeof makeGroundWorld>[0];
  const region={townSites:[f.joint.content.site]} as Parameters<typeof makeGroundWorld>[2];
  expect(()=>makeGroundWorld(local,20261108,region,{preparedHouseholdTown:f.joint})).toThrow(/matching fresh life/);
  expect(()=>makeGroundWorld(local,20261108,undefined,{freshCurrentHouseholdLife:{use:'fresh-current-household-life-v1',state:f.state}})).toThrow(/complete household source/);
 });
});

