/** A design-time census must survive ordinary plot input without acquiring
 * live-state, ownership, migration or founding authority. */
import {describe,it,expect} from 'vitest';
import {prepareCurrentHouseholdProgram,readCurrentHouseholdProgram,currentHouseholdDemandSignature,
 type CurrentHouseholdProgram} from '../currentHouseholdProgram';
import {buildingPlotInput} from '../buildingPlotInput';
import {residentSourceDigest} from '../../../../components/World3D/residentSourceDigest';
import type {TownPlan} from '../../artifacts';
const seed='wf:7',context={cultureType:'Generic',climate:'temperate' as const};
function fixture(){
 const state={burgId:8,lastSimDay:0,villagers:{
  1:{occupantId:1,householdMemberId:'b9:child:1',name:'Moved resident',race:'Human',
   bornDay:-30*365,parentIds:[],childIds:[],homePlotId:1,wealth:50}},
  buildingEvents:{1:[{day:-1,kind:'fire-damage' as const,payload:{incidentId:'home1:fire',severity:1 as const}}]}};
 const program=prepareCurrentHouseholdProgram({kind:'current-household-program-v1',townSeed:seed,burgId:8,
  plotId:1,homeId:'b1',atDay:0,sourceKey:'fresh:ward',baseSignature:'base',demandSignature:currentHouseholdDemandSignature(state),
  residents:[{occupantId:1,memberId:'b9:child:1',slotTag:'b9:child:1'}],
  household:{homeId:'b1',trade:'labourer',worksAtHome:false,wealth:'common',
   slots:[{tag:'b9:child:1',role:'lodger',ageBand:'adult'}],bedroomGroups:[['b9:child:1']]},
  style:{...context,wealth:'common',ageBand:'aged',architecture:{settlementKey:'burg:8',districtKey:'district:0',buildingKey:'plot:1'}},
  eventLog:state.buildingEvents[1]});
 const town:TownPlan={burgId:8,streets:[],plots:[{id:1,role:'house',storeys:2,
  footprint:[[0,0],[40,0],[40,60],[0,60]],householdLayoutRecipe:'household-demand-v1',
  currentHouseholdProgram:program,pop:{homeId:'b1',residential:true,occupants:4,buildingType:'townhouse',district:'common'}}]};
 return{state,program,town,identity:{townSeed:seed,burgId:8,plotId:1,homeId:'b1'}};
}
const reseal=(p:CurrentHouseholdProgram)=>{const{signature,...body}=p;return{...body,signature:residentSourceDigest(body)};};
describe('versioned current household program',()=>{
 it('retains moved member keys and exact property history after JSON with detached results',()=>{
  const{program,identity,town}=fixture(),before=JSON.stringify(town);
  const read=readCurrentHouseholdProgram(JSON.parse(JSON.stringify(program)),identity);
  expect(read).toEqual(program);expect(read).not.toHaveProperty('villagers');expect(read).not.toHaveProperty('ownership');
  const input=buildingPlotInput(town,town.plots[0],seed,context);
  expect(input.household).toEqual(program.household);expect(input.eventLog).toEqual(program.eventLog);
  input.household!.slots[0].tag='changed';
  expect(JSON.stringify(town)).toBe(before);
 });
 for(const change of [{townSeed:'wf:8'},{burgId:9},{plotId:2},{homeId:'b2'}])
  it('refuses a program bound to another identity '+JSON.stringify(change),()=>{
   const{program,identity}=fixture();expect(()=>readCurrentHouseholdProgram(program,{...identity,...change})).toThrow(/inconsistent/);
  });
 it('detects changed data before it can become ordinary blueprint input',()=>{
  const{program,town}=fixture();program.household.wealth='wealthy';
  expect(()=>buildingPlotInput(town,town.plots[0],seed,context)).toThrow(/inconsistent/);
 });
 for(const change of ['mode','duplicate-member','slot-key','missing-group','role','mutable-life','unknown-household-field','day'] as const)
  it('refuses invalid resealed semantics '+change,()=>{
   const{program,identity}=fixture(),p=structuredClone(program);
   if(change==='mode')p.kind='future' as never;
   if(change==='duplicate-member'){
    p.residents.push({...p.residents[0],slotTag:'second'});
    p.household.slots.push({tag:'second',role:'lodger',ageBand:'adult'});
    p.household.bedroomGroups!.push(['second']);
   }
   if(change==='slot-key')p.residents[0].memberId='b2:head';
   if(change==='missing-group')p.household.bedroomGroups=[];
   if(change==='role')p.household.slots[0].role='unknown' as never;
   if(change==='mutable-life')Object.assign(p,{villagers:{private:'not a source field'}});
   if(change==='unknown-household-field')Object.assign(p.household,{inventory:['not a brief']});
   if(change==='day')p.atDay=NaN;
   expect(()=>readCurrentHouseholdProgram(reseal(p),identity)).toThrow();
  });
 it('keeps the explicit construction recipe after JSON without changing the resident program',()=>{
  const{town,program}=fixture();town.plots[0].householdLayoutRecipe='household-demand-v2';
  const restored=JSON.parse(JSON.stringify(town)) as TownPlan;
  const input=buildingPlotInput(restored,restored.plots[0],seed,context);
  expect(input.householdLayoutRecipe).toBe('household-demand-v2');
  expect(input.household).toEqual(program.household);expect(input.eventLog).toEqual(program.eventLog);
 });
 it('refuses an unknown construction version rather than selecting the default',()=>{
  const{town}=fixture();town.plots[0].householdLayoutRecipe='future' as never;
  expect(()=>buildingPlotInput(town,town.plots[0],seed,context)).toThrow();
 });
 it('requires the explicit residential program recipe',()=>{
  const{town}=fixture();town.plots[0].householdLayoutRecipe=undefined;
  expect(()=>buildingPlotInput(town,town.plots[0],seed,context)).toThrow(/residential plot recipe/);
 });
 it('refuses an explicitly malformed null program instead of rebuilding founders',()=>{
  const{town}=fixture();town.plots[0].currentHouseholdProgram=null as never;
  expect(()=>buildingPlotInput(town,town.plots[0],seed,context)).toThrow(/inconsistent/);
 });
 it('keeps qualified construction age and architecture identity when the adapted plot varies',()=>{
  const{town,program}=fixture();
  const before=buildingPlotInput(town,town.plots[0],seed,context);
  town.plots[0].architecture={...town.plots[0].architecture,ageBand:'new',districtKey:'different'} as never;
  expect(buildingPlotInput(town,town.plots[0],seed,context).style).toEqual(before.style);
  expect(before.style).toEqual(program.style);expect(before.style!.ageBand).toBe('aged');
 });
 it('refuses a conflicting culture instead of silently dressing the preserved program again',()=>{
  const{town}=fixture();
  expect(()=>buildingPlotInput(town,town.plots[0],seed,{...context,cultureType:'Different'})).toThrow(/residential plot recipe/);
 });
 it('refuses a newer or another property event log instead of discarding either history',()=>{
  const{town}=fixture();
  expect(()=>buildingPlotInput(town,town.plots[0],seed,{...context,eventLog:[]})).toThrow(/recorded history/);
 });
 it('refuses a changed live identity even if the sleeping brief would have the same shape',()=>{
  const{town,state}=fixture();state.villagers[1].householdMemberId='b9:child:2';
  expect(()=>buildingPlotInput(town,town.plots[0],seed,{...context,currentHouseholdDemand:{use:'fresh-source-proposal',state}})).toThrow(/recorded history/);
 });
 it('keeps program omission on the unchanged founding input path',()=>{
  const{town}=fixture();delete town.plots[0].currentHouseholdProgram;delete town.plots[0].householdLayoutRecipe;
  const first=buildingPlotInput(town,town.plots[0],seed,context);
  expect(first.household!.slots).toHaveLength(4);expect(first.eventLog).toBeUndefined();
  expect(first).toEqual(buildingPlotInput(JSON.parse(JSON.stringify(town)),town.plots[0],seed,context));
 });
});

