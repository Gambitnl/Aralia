/** Fresh household sources must reach normal physical builders without
 * pretending a proposed town has already been observed or saved. */
import {describe,it,expect} from 'vitest';
import {getBridgeAtlas} from '../../bridge/legacySubmapBridge';
import {getCanonicalTownPlan,canonicalArtifactTownForSiteFromAtlas,canonicalTownSeedPath,
 transformTownPlan,townSpanFtForBurg,CANON_TOWN_SPAN} from '../canonicalTown';
import {toArtifactPlan} from '../townPlanAdapter';
import {buildingPlotInput} from '../buildingPlotInput';
import {climateForBiomeId} from '../architectureStyle';
import {proposeHouseholdDistrict,type HouseholdDistrictRequest} from '../householdDistrictSites';
import {prepareHouseholdTown,readPreparedHouseholdTown} from '../preparedHouseholdTown';
import {buildingPlanSignature} from '../../interior/buildingSource';
import {blueprintForPlot} from '../../interior/generateInterior';

function setup(){
 const worldSeed=20261108,burgId=856,atlas=getBridgeAtlas(worldSeed),burg=atlas.pack.burgs![burgId];
 const site={burgId,envelope:{x:1000,y:2000,width:500,height:500},gates:[]};
 const culture=atlas.pack.cultures![burg.culture!].type!,climate=climateForBiomeId(atlas.pack.cells.biome![burg.cell]);
 const normalized=structuredClone(getCanonicalTownPlan(atlas,worldSeed,burgId,2));
 const adapted=structuredClone(canonicalArtifactTownForSiteFromAtlas(atlas,worldSeed,site,2,{retainPropParcels:true}));
 return {worldSeed,burgId,site,normalized,adapted,scale:townSpanFtForBurg(atlas,burgId)/CANON_TOWN_SPAN,
  seedPath:canonicalTownSeedPath(worldSeed,burgId),context:{cultureType:culture,climate}};
}
function preparation(){
 const data=setup(),base={worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2 as const,
  site:data.site,normalized:data.normalized,adapted:data.adapted};
 const request:HouseholdDistrictRequest={use:'fresh-source-proposal',sourceKey:'fresh-physical:856:ward1',wardIndex:1,
  source:transformTownPlan(data.normalized,data.scale,1250,2250),town:data.adapted.plan,seedPath:data.seedPath,
  context:data.context,frontSetbackFt:5,unusedCandidates:'withdraw'};
 const proposal=proposeHouseholdDistrict(request);if(proposal.status!=='proposal')throw Error(JSON.stringify(proposal));
 return {data,base,request,proposal,prepared:prepareHouseholdTown(base,request,proposal,data.scale)};
}

describe('explicit fresh household town preparation',()=>{
 it('retains detached chosen heights through prepared source and JSON without changing the base',()=>{
  // Build the base once; an unrelated row proposal is not needed for this test.
  const data=setup(),base={worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2 as const,
   site:data.site,normalized:data.normalized,adapted:data.adapted};
  const request:HouseholdDistrictRequest={use:'fresh-source-proposal',sourceKey:'fresh-physical:856:ward1',wardIndex:1,
   source:transformTownPlan(data.normalized,data.scale,1250,2250),town:data.adapted.plan,seedPath:data.seedPath,
   context:data.context,frontSetbackFt:5,unusedCandidates:'withdraw'};
  request.parcelLayout={recipe:'detached-household-parcels-v1',homeEnvelopes:
   base.adapted.plan.plots.filter(p=>[13,14,15].includes(p.id)).map(p=>({plotId:p.id,
    sizes:[{widthFt:30,depthFt:45},{widthFt:40,depthFt:45},{widthFt:40,depthFt:60}]}))};
  const before=JSON.stringify({base,request}),proposal=proposeHouseholdDistrict(request);
  expect(proposal.status).toBe('proposal');if(proposal.status!=='proposal')throw Error(JSON.stringify(proposal));
  const prepared=prepareHouseholdTown(base,request,proposal,data.scale);
  const read=readPreparedHouseholdTown(JSON.parse(JSON.stringify(prepared)),base);
  expect(read.plans).toHaveLength(3);
  for(const planned of read.plans){
   const plot=read.content.adapted.plan.plots.find(p=>p.id===planned.plotId)!;
   const original=base.adapted.plan.plots.find(p=>p.id===planned.plotId)!;
   expect(plot.storeys).toBe(original.storeys);
   expect(plot.ensemble).toMatchObject({kind:'detached',heightRecipe:'household-site-v1',eaveStoreys:original.storeys});
   const input=buildingPlotInput(read.content.adapted.plan,plot,data.seedPath,data.context);
   expect(buildingPlanSignature(blueprintForPlot(input,data.seedPath))).toBe(planned.planSignature);
  }
  expect(JSON.stringify({base,request})).toBe(before);
 });

 it('prepares the complete actual household programs in the real Region-site frame without changing the source',()=>{
  const {data,base,request,proposal,prepared}=preparation(),before=JSON.stringify({base,request,proposal});
  const read=readPreparedHouseholdTown(prepared,base);
  expect(read.plans.map(p=>p.plotId)).toEqual([13,14,15]);
  expect(read.content.normalized.plots).toEqual(read.content.normalized.wards.flatMap(w=>w.plots));
  for(const planned of read.plans){
   const plot=read.content.adapted.plan.plots.find(p=>p.id===planned.plotId)!;
   const input=buildingPlotInput(read.content.adapted.plan,plot,data.seedPath,data.context);
   expect(buildingPlanSignature(blueprintForPlot(input,data.seedPath))).toBe(planned.planSignature);
   expect(plot.footprint).toEqual(proposal.allocation.assignments.find(a=>a.plotId===planned.plotId)!.fit.input.footprint);
   expect(plot.pop).toEqual(base.adapted.plan.plots.find(p=>p.id===plot.id)!.pop);
  }
  read.content.adapted.plan.plots[0].footprint[0][0]+=1;
  expect(JSON.stringify({base,request,proposal})).toBe(before);
  expect(prepared.content.adapted.plan.plots[0].footprint).toEqual(base.adapted.plan.plots[0].footprint);
  expect('provenance' in prepared).toBe(false);expect('observedAt' in prepared).toBe(false);
 });
 it('refuses drifted prepared data or another source placement',()=>{
  const {prepared,base}=preparation();const changed=structuredClone(prepared);
  changed.content.adapted.plan.plots[13].footprint[0][0]+=1;
  expect(()=>readPreparedHouseholdTown(changed,base)).toThrow('does not match');
  const other=structuredClone(base);other.site.envelope.x+=100;
  expect(()=>readPreparedHouseholdTown(prepared,other)).toThrow('does not match');
 });
 it('carries an explicit household recipe through the ordinary adapter and blueprint input',()=>{
  const data=setup(),plot=data.normalized.plots.find(p=>p.homeId==='b13')!;
  Object.assign(plot,{householdLayoutRecipe:'household-demand-v1'});
  const town=toArtifactPlan(transformTownPlan(data.normalized,data.scale,1250,2250),data.burgId).plan;
  const adapted=town.plots.find(p=>p.pop?.homeId==='b13')!;
  expect(adapted).toMatchObject({householdLayoutRecipe:'household-demand-v1'});
  expect(buildingPlotInput(town,adapted,data.seedPath,data.context).householdLayoutRecipe).toBe('household-demand-v1');
  expect(town.plots.filter(p=>p.pop?.homeId!=='b13').every(p=>!('householdLayoutRecipe' in p))).toBe(true);
 });
});

import {prepareHouseholdFoundingOrigin,readHouseholdFoundingOrigin} from '../preparedHouseholdTown';
import {buildTownSimStateForBurg} from '../../townsim/townSimRegistration';
import {generateTownRoster} from '../../roster/generateTownRoster';
import {DAYS_PER_YEAR} from '../../townsim/constants';
import {ageOf} from '../../townsim/townSim';
import {advanceTown} from '../../townsim/townSimRegistry';
import {compactTownBuildingHistories} from '../../townsim/buildingHistoryCompaction';
import {applyHistory,isBuildingHistoryJournal,buildingHistoryEventCount} from '../../interior/buildingEventHistory';
import type {TownSimState} from '../../townsim/types';
import {currentHouseholdBrief} from '../currentHouseholdBrief';

describe('chosen household origin through normal backstory',()=>{
 it('keeps the v1 origin exact and retains an explicit v2 urban scope across JSON',()=>{
  const {data,base,prepared}=preparation(),day=-1095;
  const old=prepareHouseholdFoundingOrigin(prepared,base,day);
  const complete=prepareHouseholdFoundingOrigin(prepared,base,day,'urban-residential-v1');
  expect(old.kind).toBe('household-founding-v1');expect(old).not.toHaveProperty('householdScope');
  expect(complete).toMatchObject({kind:'household-founding-v2',householdScope:'urban-residential-v1'});
  const identity={worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2 as const};
  expect(readHouseholdFoundingOrigin(JSON.parse(JSON.stringify(old)),identity)).toEqual(old);
  expect(readHouseholdFoundingOrigin(JSON.parse(JSON.stringify(complete)),identity)).toEqual(complete);
  expect(()=>readHouseholdFoundingOrigin({...complete,householdScope:'unknown'} as never,identity)).toThrow(/inconsistent/);
  expect(()=>readHouseholdFoundingOrigin({...old,kind:'household-founding-v2'} as never,identity)).toThrow(/inconsistent/);
  expect(prepareHouseholdFoundingOrigin(prepared,base,day)).toEqual(old);
 });

 it('provides complete real urban household identities and ages before and after ordinary history',()=>{
  const {data,base,prepared}=preparation(),before=JSON.stringify({base,prepared});
  const state=buildTownSimStateForBurg(data.worldSeed,data.burgId,0,2,
   {householdFounding:{source:prepared,base,householdScope:'urban-residential-v1'}});
  expect(state.householdFounding?.kind).toBe('household-founding-v2');expect(state.lastSimDay).toBe(0);
  expect(state.chronicle.events.length).toBeGreaterThan(0);
  const plan=prepared.content.adapted.plan,pops=householdPopulationsForPlan(plan);
  const people=Object.values(state.villagers);
  expect(people.every(p=>p.householdMemberId&&p.agePolicy==='ancestry-lifespan-v1')).toBe(true);
  expect(new Set(people.map(p=>p.householdMemberId)).size).toBe(people.length);
  const homes=plan.plots.filter(p=>p.pop?.residential);
  expect(homes.length).toBeGreaterThan(prepared.plans.length);
  for(const home of homes){
   const source=householdForPlot(householdPopulationForPlot(home)!,pops,data.seedPath,'ancestry-lifespan-v1')!;
   const current=currentHouseholdBrief(source.household,state,source);
   const living=people.filter(p=>p.homePlotId===home.id&&p.bornDay<=0&&(p.diedDay===undefined||p.diedDay>0));
   expect(current.household.members.map(p=>p.memberId).sort()).toEqual(living.map(p=>p.householdMemberId).sort());
   expect(current.brief.bedroomGroups!.flat()).toHaveLength(living.length);
  }
  const born=people.filter(p=>p.bornDay>state.householdFounding!.day);
  expect(born.length).toBeGreaterThan(0);
  // The key records the birth home; a later family move must not rewrite it.
  for(const child of born){
   expect(child.householdMemberId).toMatch(new RegExp(`^b[0-9]+:child:${child.occupantId}$`));
   const birthHome=child.householdMemberId!.split(':')[0];
   expect(homes.some(home=>home.pop!.homeId===birthHome)).toBe(true);
  }
  const restored=JSON.parse(JSON.stringify(state));
  expect(advanceTown(advanceTown(restored,data.worldSeed,60),data.worldSeed,120))
   .toEqual(advanceTown(state,data.worldSeed,120));
  expect(JSON.stringify({base,prepared})).toBe(before);
 });
 it('retains the exact selected source and ages through all three ordinary history years',()=>{
  const {data,base,prepared}=preparation(),before=JSON.stringify({base,prepared}),currentDay=0;
  const state=buildTownSimStateForBurg(data.worldSeed,data.burgId,currentDay,2,{householdFounding:{source:prepared,base}});
  expect(state.householdFounding?.kind).toBe('household-founding-v1');
  const origin=readHouseholdFoundingOrigin(state.householdFounding!,{worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2});
  expect(origin.day).toBe(-3*DAYS_PER_YEAR);expect(state.lastSimDay).toBe(currentDay);
  expect(origin.source.content).toEqual(prepared.content);
  expect(state.observedTownSource).toBeUndefined();expect(state.residentPhysicalState).toBeUndefined();
  const roster=generateTownRoster(prepared.content.adapted.plan,data.seedPath,{nameFor:()=> 'unused',foundingAgePolicy:'ancestry-lifespan-v1'});
  for(const person of roster.occupants.filter(o=>o.foundingHousehold)){
   const v=Object.values(state.villagers).find(v=>v.householdMemberId===person.householdMemberId)!;
   expect(v).toBeDefined();expect(v.bornDay).toBe(origin.day-person.foundingHousehold!.member.age*DAYS_PER_YEAR);
   expect(ageOf(v,currentDay)).toBe(person.foundingHousehold!.member.age+3);
  }
  expect(state.chronicle.events.length).toBeGreaterThan(0);expect(JSON.stringify({base,prepared})).toBe(before);
 });
 it('preserves the chosen origin across JSON and chunked subsequent simulation',()=>{
  const {data,base,prepared}=preparation();
  const initial=buildTownSimStateForBurg(data.worldSeed,data.burgId,0,2,{householdFounding:{source:prepared,base}});
  expect(initial.householdFounding?.kind).toBe('household-founding-v1');
  const restored=JSON.parse(JSON.stringify(initial)) as TownSimState;
  const full=advanceTown(initial,data.worldSeed,120),chunks=advanceTown(advanceTown(restored,data.worldSeed,60),data.worldSeed,120);
  expect(chunks).toEqual(full);expect(full.householdFounding).toEqual(initial.householdFounding);
 });
 it('rejects a damaged or mismatched source instead of rebuilding a different town',()=>{
  const {data,base,prepared}=preparation();
  const damaged=structuredClone(prepared);damaged.content.adapted.plan.plots[0].footprint[0][0]++;
  expect(()=>buildTownSimStateForBurg(data.worldSeed,data.burgId,0,2,{householdFounding:{source:damaged,base}})).toThrow();
  const origin=prepareHouseholdFoundingOrigin(prepared,base,-3*DAYS_PER_YEAR);
  const identity={worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2 as const};
  expect(readHouseholdFoundingOrigin(JSON.parse(JSON.stringify(origin)),identity)).toEqual(origin);
  expect(()=>readHouseholdFoundingOrigin({...origin,day:0},identity)).toThrow();
  expect(()=>readHouseholdFoundingOrigin(origin,{...identity,burgId:data.burgId+1})).toThrow();
 });
 it('folds building history against the chosen fitted plan rather than a reconstructed canonical lot',()=>{
  const {data,base,prepared}=preparation(),origin=prepareHouseholdFoundingOrigin(prepared,base,-1095);
  const events=Array.from({length:24},(_,i)=>i%2?{day:i+1,kind:'reoccupation' as const}:{day:i+1,kind:'abandonment' as const,payload:{boardedFraction:.5}});
  const state:TownSimState={burgId:data.burgId,layoutRevision:2,householdFounding:origin,villagers:{},
   chronicle:{burgId:data.burgId,events:[],nextEventId:1},lastSimDay:100,nextVillagerId:1,buildingEvents:{13:events}};
  const plan=prepared.content.adapted.plan,plot=plan.plots.find(p=>p.id===13)!;
  const building=blueprintForPlot(buildingPlotInput(plan,plot,data.seedPath,data.context),data.seedPath);
  const compacted=compactTownBuildingHistories(state,data.worldSeed),history=compacted.buildingEvents![13];
  expect(isBuildingHistoryJournal(history)).toBe(true);
  const {eventLog:foldedLog,...folded}=applyHistory(building,history),
   {eventLog:fullLog,...full}=applyHistory(building,events);
  // Raw and folded event encodings differ; every other building field must
  // replay exactly, with all 24 historical events still represented.
  expect(folded).toEqual(full);
  expect(buildingHistoryEventCount(foldedLog)).toBe(24);expect(buildingHistoryEventCount(fullLog)).toBe(24);
  expect(compacted.householdFounding).toEqual(origin);
 });
});

import {householdFromTownLife} from '../../bridge/buildingOccupancy';
import {householdForPlot,householdPopulationForPlot,householdPopulationsForPlan} from '../householdBrief';

it('keeps backstory-born source members identifiable in their current households',()=>{
 const {data,base,prepared}=preparation();
 const state=buildTownSimStateForBurg(data.worldSeed,data.burgId,0,2,{householdFounding:{source:prepared,base}});
 const born=Object.values(state.villagers).filter(v=>v.agePolicy==='ancestry-lifespan-v1'&&v.bornDay>state.householdFounding!.day);
 // This fixed production seed exercises real births during ordinary backstory.
 expect(born.length).toBeGreaterThan(0);
 const restored=JSON.parse(JSON.stringify(state)) as TownSimState,plan=prepared.content.adapted.plan,pops=householdPopulationsForPlan(plan);
 for(const child of born){
  expect(child.householdMemberId).toMatch(new RegExp(':child:'+child.occupantId+'$'));
  expect(restored.villagers[child.occupantId].householdMemberId).toBe(child.householdMemberId);
  const plot=plan.plots.find(p=>p.id===child.homePlotId)!;
  const generated=householdForPlot(householdPopulationForPlot(plot)!,pops,data.seedPath,'ancestry-lifespan-v1')!.household;
  const current=householdFromTownLife(generated,{canonicalPopulation:true,villagers:restored.villagers},0);
  expect(current.members.some(m=>m.memberId===child.householdMemberId)).toBe(true);
  if(child.parentIds.some(id=>restored.villagers[id]?.homePlotId===child.homePlotId))
   expect(current.members.find(m=>m.memberId===child.householdMemberId)?.role).toBe('child');
 }
});

describe('current household programs through ordinary physical sources',()=>{
 it('preserves current residents and property history through preparation, adapter, JSON and ordinary input',()=>{
  const data=setup(),base={worldSeed:data.worldSeed,burgId:data.burgId,layoutRevision:2 as const,
   site:data.site,normalized:data.normalized,adapted:data.adapted};
  // An authored post-history census on actual source land exercises a moved
  // stable identity and a property event. It is not a witnessed life event.
  const villagers=Object.fromEntries([13,14,15].map(id=>[id,{occupantId:id,householdMemberId:'b'+id+':head',
   name:'Current '+id,race:'Human',bornDay:-30*365,parentIds:[],childIds:[],homePlotId:id,wealth:50}]));
  villagers[14].householdMemberId='b9:child:14';
  const state={burgId:data.burgId,lastSimDay:0,villagers,buildingEvents:{
   14:[{day:-1,kind:'fire-damage' as const,payload:{incidentId:'property14:fire',severity:1 as const}}]}};
  const request:HouseholdDistrictRequest={use:'fresh-source-proposal',sourceKey:'current-program:ward1',wardIndex:1,
   source:transformTownPlan(data.normalized,data.scale,1250,2250),town:data.adapted.plan,seedPath:data.seedPath,
   context:{...data.context,currentHouseholdDemand:{use:'fresh-source-proposal',state}},
   frontSetbackFt:5,unusedCandidates:'withdraw',lotDepthsFt:[45,80]};
  const before=JSON.stringify({base,request}),proposal=proposeHouseholdDistrict(request);
  expect(proposal.status).toBe('proposal');if(proposal.status!=='proposal')throw Error(JSON.stringify(proposal));
  const prepared=prepareHouseholdTown(base,request,proposal,data.scale);
  const restored=readPreparedHouseholdTown(JSON.parse(JSON.stringify(prepared)),base);
  const e=base.site.envelope;
  const adapted=toArtifactPlan(transformTownPlan(restored.content.normalized,data.scale,e.x+e.width/2,e.y+e.height/2),data.burgId,undefined,data.context.climate).plan;
  for(const assignment of proposal.allocation.assignments){
   const plot=restored.content.adapted.plan.plots.find(p=>p.id===assignment.plotId)!;
   const input=buildingPlotInput(restored.content.adapted.plan,plot,data.seedPath,data.context);
   expect(input.household).toEqual(assignment.fit.input.household);
   expect(input.eventLog).toEqual(assignment.fit.input.eventLog);
   expect(buildingPlanSignature(blueprintForPlot(input,data.seedPath))).toBe(assignment.fit.planSignature);
   const again=adapted.plots.find(p=>p.id===plot.id)!;
   const next=buildingPlotInput(adapted,again,data.seedPath,data.context);
   expect(next.household).toEqual(input.household);expect(next.style).toEqual(input.style);
   expect(buildingPlanSignature(blueprintForPlot(next,data.seedPath))).toBe(assignment.fit.planSignature);
   expect(plot.currentHouseholdProgram!.residents[0].memberId).toBe(villagers[plot.id].householdMemberId);
  }
  expect(JSON.stringify({base,request})).toBe(before);
  expect(()=>prepareHouseholdFoundingOrigin(restored,base,-1095)).toThrow(/current household|founding/i);
 });
});

it.each([undefined,'urban-residential-v1'] as const)('keeps explicit founding policy separate from physical observations: %s',async householdScope=>{
 const {foundingTownRosterForBurg}=await import('../../townsim/townSimRegistration');
 const {generateTownRoster}=await import('../../roster/generateTownRoster');
 const {getBurgNamer}=await import('../../bridge/legacySubmapBridge');
 const {prepareHouseholdFoundingOrigin}=await import('../preparedHouseholdTown');
 const {data,base,prepared}=preparation();
 const origin=prepareHouseholdFoundingOrigin(prepared,base,-1095,householdScope),town={householdFounding:origin};
 const before=JSON.stringify(town);
 const expected=generateTownRoster(origin.source.content.adapted.plan,data.seedPath,{nameFor:getBurgNamer(data.worldSeed,data.burgId),
  foundingAgePolicy:origin.agePolicy,...(householdScope?{foundingHouseholdScope:householdScope}:{})});
 expect(foundingTownRosterForBurg(data.worldSeed,data.burgId,2,town)).toEqual(expected);
 expect(JSON.stringify(town)).toBe(before);
 const changed=structuredClone(town);changed.householdFounding.signature='changed';const changedBefore=JSON.stringify(changed);
 expect(()=>foundingTownRosterForBurg(data.worldSeed,data.burgId,2,changed)).toThrow(/founding source/);
 expect(JSON.stringify(changed)).toBe(changedBefore);
});
