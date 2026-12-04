/** Planning must fit the same actual family, means, site and allowed floors
 * the existing runtime input bridge uses. Refused land never removes people. */
import {describe,it,expect,vi} from 'vitest';
import type {TownPlan} from '../../artifacts';
import {fitHouseholdBuildingPlot,householdParcelInteriorsOverlap} from '../householdBuildingFit';
import {buildingPlotInput} from '../buildingPlotInput';
import {householdForPlot,householdPopulationForPlot,householdPopulationsForPlan} from '../householdBrief';
import {rootSeedPath} from '../../seedPath';
import {blueprintForPlot} from '../../interior/generateInterior';
import * as interior from '../../interior/generateInterior';
import {buildingPlanSignature,captureObservedBuildingSource} from '../../interior/buildingSource';
import {HouseholdDemandRefusal,generateBuilding} from '../../interior/generateBuilding';
import {ruralFamilyMissingBeds} from '../../interior/ruralFamilyLayout';
import {householdLivingGeometryIssues} from '../../interior/householdLivingPlan';
import type {LivingVillager} from '../../townsim/types';
import type {BuildingEventHistory} from '../../interior/blueprintTypes';
import {buildingHistoryEventCount,snapshotBuildingHistory} from '../../interior/buildingEventHistory';
const context={cultureType:'Generic',climate:'temperate' as const};
const seed=rootSeedPath(7);
const town=():TownPlan=>({burgId:8,streets:[],plots:[{
 id:1,role:'house',storeys:2,footprint:[[0,0],[40,0],[40,50],[0,50]],
 pop:{homeId:'b-actual',residential:true,occupants:4,buildingType:'townhouse',district:'common'},
}]});

describe('actual household site fitting',()=>{
 it('keeps each home\'s own history when a district shares one current-population context',()=>{
  const source=town();source.plots[0].pop!.homeId='b1';
  source.plots.push({...structuredClone(source.plots[0]),id:2,
   footprint:[[80,0],[120,0],[120,50],[80,50]],pop:{...source.plots[0].pop!,homeId:'b2'}});
  const history:Record<number,BuildingEventHistory>={
   1:[{day:-2,kind:'fire-damage',payload:{incidentId:'home1:fire',severity:1}}],
   2:[{day:-2,kind:'fire-damage',payload:{incidentId:'home2:first',severity:1}},
      {day:-1,kind:'fire-damage',payload:{incidentId:'home2:second',severity:1}}],
  };
  const villagers=Object.fromEntries([1,2].map(id=>[id,{occupantId:id,householdMemberId:`b${id}:head`,
   name:'Current '+id,race:'Human',bornDay:-30*365,parentIds:[],childIds:[],homePlotId:id,wealth:50}]));
  const state={burgId:8,lastSimDay:0,villagers,buildingEvents:history};
  const current={...context,currentHouseholdDemand:{use:'fresh-source-proposal' as const,state}};
  const before=JSON.stringify({source,state});
  for(const id of [1,2]){
   const fit=fitHouseholdBuildingPlot(source,id,seed,current);
   expect(fit.status).toBe('fitted');if(fit.status!=='fitted')throw Error(JSON.stringify(fit));
   expect(fit.input.eventLog).toEqual(history[id]);expect(fit.plan.eventLog).toEqual(history[id]);
   expect(buildingHistoryEventCount(fit.plan.eventLog)).toBe(id);
   expect(fit.plan.liveHistory?.eventsApplied).toBe(id);
  }
  expect(()=>buildingPlotInput(source,source.plots[0],seed,{...current,eventLog:history[2]})).toThrow(/recorded history/);
  expect(buildingPlotInput(source,source.plots[0],seed,{...current,eventLog:JSON.parse(JSON.stringify(history[1]))}).eventLog)
   .toEqual(history[1]);
  expect(JSON.stringify({source,state})).toBe(before);
  expect(buildingPlotInput(source,source.plots[0],seed,context).eventLog).toBeUndefined();
 });

 it('retains the complete folded history record and refuses an unrecorded override',()=>{
  const source=town();source.plots[0].pop!.homeId='b1';
  const events:BuildingEventHistory=[{day:-1,kind:'fire-damage',payload:{incidentId:'folded:1',severity:1}}];
  const original=blueprintForPlot({...buildingPlotInput(source,source.plots[0],seed,context),eventLog:events},seed);
  const folded=snapshotBuildingHistory(original,events);
  const state={burgId:8,lastSimDay:0,villagers:{1:{occupantId:1,householdMemberId:'b1:head',name:'Current',race:'Human',
   bornDay:-30*365,parentIds:[],childIds:[],homePlotId:1,wealth:50}},buildingEvents:{1:folded}};
  const current={...context,currentHouseholdDemand:{use:'fresh-source-proposal' as const,state}};
  const fit=fitHouseholdBuildingPlot(source,1,seed,current);
  expect(fit.status).toBe('fitted');if(fit.status!=='fitted')throw Error(JSON.stringify(fit));
  expect(fit.input.eventLog).toEqual(folded);expect(fit.plan.eventLog).toEqual(folded);
  expect(fit.plan.liveHistory?.eventsApplied).toBe(1);
  expect(()=>buildingPlotInput(source,source.plots[0],seed,{...current,eventLog:[]})).toThrow(/recorded history/);
 });
 it('fits current residents rather than regenerating the founding four-person household',()=>{
  const source=town();source.plots[0].pop!.homeId='b1';
  const person=(id:number,over:Partial<LivingVillager>={}):LivingVillager=>({occupantId:id,
   householdMemberId:'b1:lodger:'+id,name:'Current '+id,race:'Human',bornDay:-30*365,
   parentIds:[],childIds:[],homePlotId:1,wealth:50,...over});
  const villagers=Object.fromEntries([
   person(1,{spouseId:2}),person(2,{spouseId:1}),person(3,{bornDay:-365,parentIds:[1,2]}),
  ].map(p=>[p.occupantId,p]));
  const state={burgId:8,lastSimDay:0,villagers};
  const proposed={...context,currentHouseholdDemand:{use:'fresh-source-proposal' as const,state}};
  const before=JSON.stringify({source,state});
  const fit=fitHouseholdBuildingPlot(source,1,seed,proposed);
  expect(fit.status).toBe('fitted');expect(fit.input.household?.slots).toHaveLength(3);
  expect(fit.input.household?.bedroomGroups).toEqual([['lodger:1','lodger:2'],['lodger:3']]);
  if(fit.status==='fitted'){
   expect(ruralFamilyMissingBeds(fit.plan)).toBe(0);expect(householdLivingGeometryIssues(fit.plan)).toEqual([]);
  }
  expect(JSON.stringify({source,state})).toBe(before);
  expect(buildingPlotInput(source,source.plots[0],seed,context).household?.slots).toHaveLength(4);
  expect(()=>buildingPlotInput(source,source.plots[0],seed,{...proposed,
   currentHouseholdDemand:{use:'fresh-source-proposal',state:{...state,burgId:99}}})).toThrow(/fresh matching town/);
  for(const retained of ['observedTownSource','buildingSources','residentPhysicalState'] as const)
   expect(()=>buildingPlotInput(source,source.plots[0],seed,{...proposed,
    currentHouseholdDemand:{use:'fresh-source-proposal',state:{...state,[retained]:{}} as never}})).toThrow(/retained or admitted/);
 });
 it('fits the canonical named family and reproduces its exact production plan',()=>{
  const source=town(),before=JSON.stringify(source),plot=source.plots[0];
  const family=householdForPlot(householdPopulationForPlot(plot)!,householdPopulationsForPlan(source),seed)!;
  const fit=fitHouseholdBuildingPlot(source,plot.id,seed,context);
  expect(fit.status).toBe('fitted');if(fit.status!=='fitted')throw Error(JSON.stringify(fit));
  expect(fit.input.household).toEqual(buildingPlotInput(source,plot,seed,context).household);
  expect(fit.plan.household?.slots).toHaveLength(family.household.members.length);
  expect(ruralFamilyMissingBeds(fit.plan)).toBe(0);expect(householdLivingGeometryIssues(fit.plan)).toEqual([]);
  expect(fit.planSignature).toBe(buildingPlanSignature(blueprintForPlot(fit.input,seed)));
  expect(JSON.stringify(source)).toBe(before);
 });
 it('refuses a real family on a shallow site without dropping people or adding stories',()=>{
  const source=town();source.plots[0].footprint=[[0,0],[15,0],[15,15],[0,15]];source.plots[0].storeys=1;
  const before=JSON.stringify(source),fit=fitHouseholdBuildingPlot(source,1,seed,context);
  expect(fit.status).toBe('refused');if(fit.status!=='refused')throw Error('Expected refusal');
  expect(fit.reason).toBe('room-program');expect(fit.input.storeys).toBe(1);
  expect(fit.input.household?.slots).toHaveLength(4);expect(JSON.stringify(source)).toBe(before);
 });
 it('keeps the same family and local fit when the rectangular site is rotated and translated',()=>{
  const source=town(),before=fitHouseholdBuildingPlot(source,1,seed,context),angle=.71;
  source.plots[0].footprint=source.plots[0].footprint.map(([x,y])=>
   [127+x*Math.cos(angle)-y*Math.sin(angle),-33+x*Math.sin(angle)+y*Math.cos(angle)]);
  const after=fitHouseholdBuildingPlot(source,1,seed,context);
  expect(before.status).toBe('fitted');expect(after.status).toBe('fitted');
  if(before.status==='fitted'&&after.status==='fitted')expect(after.planSignature).toBe(before.planSignature);
 });
 it('uses architecture-first wealth and its real live-in staff',()=>{
  const source=town();source.plots[0].architecture={wealth:'wealthy'} as never;
  source.plots[0].footprint=[[0,0],[60,0],[60,60],[0,60]];
  const fit=fitHouseholdBuildingPlot(source,1,seed,context);
  expect(fit.input.household?.wealth).toBe('wealthy');expect(fit.input.style?.wealth).toBe('wealthy');
  expect(fit.input.household?.slots.filter(s=>s.role==='servant').map(s=>s.tag)).toEqual(['servant:0','servant:1']);
  expect(fit.input.household?.slots).toHaveLength(6);
  expect(fit.status).toBe('fitted');
  if(fit.status==='fitted')expect(ruralFamilyMissingBeds(fit.plan)).toBe(0);
 });
 it('fits the actual family without filling its authored rear court',()=>{
  const source=town();source.plots[0].ensemble={kind:'row',blockKey:'court:actual',partyWallLeft:true,
   partyWallRight:true,eaveStoreys:2,lotProfile:'rear-court',ensembleSignature:'court-receipt'};
  const before=JSON.stringify(source),fit=fitHouseholdBuildingPlot(source,1,seed,context);
  expect(fit.status).toBe('fitted');expect(fit.input.ensemble).toEqual(source.plots[0].ensemble);
  if(fit.status==='fitted'){
   expect(fit.plan.footprintCells.length).toBeLessThan(8*10);
   expect(ruralFamilyMissingBeds(fit.plan)).toBe(0);expect(householdLivingGeometryIssues(fit.plan)).toEqual([]);
  }
  expect(JSON.stringify(source)).toBe(before);
 });
 it('keeps an actual proprietor family at home instead of adding its beds to a workplace',()=>{
  const source=town(),home=source.plots[0];home.pop={...home.pop!,workRole:'proprietor',workplaceId:'b-shop'};
  source.plots.push({id:2,role:'shop',storeys:2,footprint:[[80,0],[120,0],[120,50],[80,50]],
   pop:{homeId:'b-shop',residential:false,occupants:0,buildingType:'shop',district:'common',proprietorHomeId:home.pop.homeId}});
  const fit=fitHouseholdBuildingPlot(source,2,seed,context);
  expect(fit.status).toBe('not-residential');expect(fit.input.household?.homeId).toBe(home.pop.homeId);
  expect(fit.input.household?.residential).toBe(false);expect(fit.input.household?.worksAtHome).toBe(true);
 });
 it('does not qualify a skewed or undersized site through its rectangular envelope',()=>{
  for(const footprint of [[[0,0],[40,0],[50,50],[0,50]],[[0,0],[9,0],[9,50],[0,50]]] as [number,number][][]){
   const source=town();source.plots[0].footprint=footprint;
   expect(fitHouseholdBuildingPlot(source,1,seed,context).status).toBe('unsupported-site');
  }
 });
 it('protects an observed building from a fresh-fit request',()=>{
  const source=town(),plot=source.plots[0],input=buildingPlotInput(source,plot,seed,context),plan=blueprintForPlot(input,seed);
  const named=householdForPlot(householdPopulationForPlot(plot)!,householdPopulationsForPlan(source),seed)!.household;
  const retained=captureObservedBuildingSource({worldSeed:7,burgId:8,plotId:1,cellId:1,
   observedAt:'0351-01-07T00:00:00.000Z',position:{tileX:0,tileY:0,xM:1,zM:1,yM:0},
   site:{xM:1,zM:1,surfaceY:0,rotationY:0,doorZSign:-1},historySignature:'[]',plan,household:named,
   workplaceOnly:false,manifests:[]},buildingPlanSignature(plan));
  const snapshot=JSON.stringify(retained),fit=fitHouseholdBuildingPlot(source,1,seed,
   {...context,retainedSource:{worldSeed:7,burgId:8,source:retained}});
  expect(fit.status).toBe('retained-source');expect(JSON.stringify(retained)).toBe(snapshot);
  expect(fit.input.household).toEqual(plan.household);
 });
 it('distinguishes bounded refusals from unrelated generator errors',()=>{
  expect(()=>generateBuilding({buildingId:1,type:'townhouse',seedPath:seed,maxWidthFt:15,maxDepthFt:15,
   householdLayoutRecipe:'household-demand-v1'})).toThrow(HouseholdDemandRefusal);
  const generation=vi.spyOn(interior,'blueprintForPlot').mockImplementationOnce(()=>{throw new Error('generator defect');});
  try{expect(()=>fitHouseholdBuildingPlot(town(),1,seed,context)).toThrow('generator defect');}
  finally{generation.mockRestore();}
 });
 it('rejects ambiguous plot identities instead of fitting an arbitrary family',()=>{
  const source=town();source.plots.push({...source.plots[0]});
  expect(()=>fitHouseholdBuildingPlot(source,1,seed,context)).toThrow(/one canonical plot/);
  expect(()=>fitHouseholdBuildingPlot(source,99,seed,context)).toThrow(/one canonical plot/);
 });
});

describe('fresh household parcel boundaries in world coordinates',()=>{
 const rect=(x:number,z:number,w:number,d:number):[number,number][]=>[[x,z],[x+w,z],[x+w,z+d],[x,z+d]];
 const move=(p:[number,number][],x:number,z:number)=>p.map(([a,b])=>[a+x,b+z] as [number,number]);
 for(const [name,b,overlap] of [
  ['shared side',rect(40,0,30,50),false],
  ['shared corner',rect(40,50,30,50),false],
  ['separate yard',rect(41,0,30,50),false],
  ['real narrow overlap',rect(39.99,0,30,50),true],
  ['contained home',rect(10,10,20,20),true],
 ] as const)it('keeps '+name+' consistent before and after world translation',()=>{
  const a=rect(0,0,40,50),before=JSON.stringify([a,b]);
  for(const [x,z] of [[0,0],[9035489.037224531,3671343.697435413],[-9035489,-3671343]])
   expect(householdParcelInteriorsOverlap(move(a,x,z),move([...b],x,z))).toBe(overlap);
  expect(JSON.stringify([a,b])).toBe(before);
 });
 it('keeps measured touching rotated parcels instead of rejecting cancellation dust',()=>{
  const a: [number,number][]=[[9035493.392561646,3671507.3875921173],[9035466.374482859,3671472.788901297],[9035496.046222642,3671449.6182730384],[9035523.06430143,3671484.216963859]],b:[number,number][]=[[9035466.374482859,3671472.788901297],[9035439.356404072,3671438.190210476],[9035471.021979107,3671413.4625985106],[9035498.040057894,3671448.0612893314]];
  const before=JSON.stringify([a,b]),[x,z]=a[0];
  expect(householdParcelInteriorsOverlap(a,b)).toBe(false);
  expect(householdParcelInteriorsOverlap(move(a,-x,-z),move(b,-x,-z))).toBe(false);
  // A small genuine inward shift must still reserve the other household's land.
  const dx=a[0][0]-a[1][0],dz=a[0][1]-a[1][1];
  const length=Math.hypot(dx,dz);
  expect(householdParcelInteriorsOverlap(a,move(b,dx/length*.01,dz/length*.01))).toBe(true);
  expect(JSON.stringify([a,b])).toBe(before);
 });
});
