/** Actual families must all fit, even when an early household can use the only
 * site suitable for another. A refused proposal never becomes partial housing. */
import {describe,it,expect,vi} from 'vitest';
import type {TownPlan} from '../../artifacts';
import {rootSeedPath} from '../../seedPath';
import {proposeHouseholdSiteAllocation,type HouseholdSiteAllocationInput,type HouseholdAllocationSite} from '../householdBuildingFit';
import {buildingPlanSignature} from '../../interior/buildingSource';
import {blueprintForPlot} from '../../interior/generateInterior';
import * as interior from '../../interior/generateInterior';
import {packBlockRows,MIN_HOUSE_CORNER_DEG} from '../townLots';
import {ruralFamilyMissingBeds} from '../../interior/ruralFamilyLayout';
import {householdLivingGeometryIssues} from '../../interior/householdLivingPlan';
const quad=(x:number,y:number,w:number,h:number):[number,number][]=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const site=(id:string,x:number,w:number,h:number):HouseholdAllocationSite=>({id,footprint:quad(x,10,w,h),storeys:2,
 ensemble:{kind:'row',blockKey:'new-block',partyWallLeft:false,partyWallRight:false,eaveStoreys:2,
  lotProfile:'full-envelope',ensembleSignature:'new-block:'+id}});
function setup():HouseholdSiteAllocationInput {
 const town:TownPlan={burgId:8,streets:[],plots:[
  {id:1,role:'house',storeys:2,footprint:quad(0,0,40,50),
   pop:{homeId:'b-common',residential:true,occupants:3,buildingType:'townhouse',district:'common'}},
  {id:2,role:'house',storeys:2,footprint:quad(50,0,60,60),
   pop:{homeId:'b-rich',residential:true,occupants:4,buildingType:'townhouse',district:'wealthy'}},
 ]};
 return {use:'fresh-source-proposal',sourceKey:'new-block-source',town,plotIds:[1,2],
  sites:[site('a-large',10,60,60),site('z-small',100,30,30)],boundary:quad(0,0,200,100),
  seedPath:rootSeedPath(7),context:{cultureType:'Generic',climate:'temperate'}};
}
describe('complete household site allocation',()=>{
 it('reserves an explicitly requested entrance yard inside the same household parcel',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:30,depthFt:30}];input.sites[0].frontSetbackFt=5;
  const before=JSON.stringify(input),result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.assignments[0].fit.input.footprint).toEqual(quad(10,15,30,30));
  expect(result.assignments[0].parcelFootprint).toEqual(input.sites[0].footprint);
  expect(result.assignments[0].homeId).toBe('b-common');
  expect(JSON.stringify(input)).toBe(before);
 });
 it('refuses an envelope whose requested yard would extend its home beyond the parcel',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:30,depthFt:60}];input.sites[0].frontSetbackFt=5;
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'no-complete-fit',checks:0,unplacedPlotIds:[1]});
 });
 it('rejects malformed or implicit whole-parcel entrance-yard requests',()=>{
  for(const setback of [-5,2.5,NaN]){
   const input=setup();input.sites[0].envelopeSizes=[{widthFt:30,depthFt:30}];input.sites[0].frontSetbackFt=setback;
   expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  }
  const input=setup();input.sites[0].frontSetbackFt=5;
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
 });
 it('fits a smaller complete home inside its declared parcel without changing the family or source',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:60,depthFt:60},{widthFt:30,depthFt:30}];
  const before=JSON.stringify(input),result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  const a=result.assignments[0];
  expect([a.fit.plan.widthFt,a.fit.plan.depthFt]).toEqual([30,30]);
  expect(a.parcelFootprint).toEqual(input.sites[0].footprint);
  expect(a.fit.input.footprint).toEqual(quad(10,10,30,30));
  expect(a.fit.input.household?.slots).toHaveLength(3);expect(a.fit.input.storeys).toBe(2);
  expect(ruralFamilyMissingBeds(a.fit.plan)).toBe(0);expect(householdLivingGeometryIssues(a.fit.plan)).toEqual([]);
  expect(a.fit.planSignature).toBe(buildingPlanSignature(blueprintForPlot(a.fit.input,input.seedPath)));
  expect(JSON.stringify(input)).toBe(before);
 });
 it('keeps authored courts and deterministic results when envelope choices are reordered',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].ensemble.lotProfile='rear-court';
  input.sites[0].envelopeSizes=[{widthFt:60,depthFt:60},{widthFt:40,depthFt:50},{widthFt:30,depthFt:30}];
  const a=proposeHouseholdSiteAllocation(input);
  input.sites[0].envelopeSizes=[...input.sites[0].envelopeSizes].reverse();
  expect(proposeHouseholdSiteAllocation(input)).toEqual(a);
  expect(a.status).toBe('proposal');if(a.status!=='proposal')throw Error(JSON.stringify(a));
  const fit=a.assignments[0].fit;
  expect(fit.input.ensemble?.lotProfile).toBe('rear-court');
  expect(fit.plan.footprintCells.length*25).toBeLessThan(fit.plan.widthFt*fit.plan.depthFt);
 });
 it('retains the complete census if the envelope budget ends after an earlier successful fit',()=>{
  const input=setup();input.maxFitChecks=1;input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:30,depthFt:30},{widthFt:60,depthFt:60}];
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'search-budget',checks:1,unplacedPlotIds:[1]});
 });
 it('retains the selected local fit and parcel containment under rotation and translation',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:60,depthFt:60},{widthFt:30,depthFt:30}];
  input.sites[0].frontSetbackFt=5;
  const local=proposeHouseholdSiteAllocation(input),angle=.71;
  const rotate=([x,y]:[number,number]):[number,number]=>[400+x*Math.cos(angle)-y*Math.sin(angle),
   -170+x*Math.sin(angle)+y*Math.cos(angle)];
  input.sites[0].footprint=input.sites[0].footprint.map(rotate);input.boundary=input.boundary.map(rotate);
  const before=JSON.stringify(input),rotated=proposeHouseholdSiteAllocation(input);
  expect(local.status).toBe('proposal');expect(rotated.status).toBe('proposal');
  if(local.status!=='proposal'||rotated.status!=='proposal')throw Error('Expected both proposals');
  expect(rotated.assignments[0].fit.planSignature).toBe(local.assignments[0].fit.planSignature);
  expect(rotated.assignments[0].parcelFootprint).toEqual(input.sites[0].footprint);
  const actual=rotated.assignments[0].fit.input.footprint,expected=local.assignments[0].fit.input.footprint.map(rotate);
  for(let i=0;i<4;i++){expect(actual[i][0]).toBeCloseTo(expected[i][0],8);expect(actual[i][1]).toBeCloseTo(expected[i][1],8);}
  expect(JSON.stringify(input)).toBe(before);
 });
 it('does not fall back to filling a parcel when the explicitly offered envelopes cannot fit',()=>{
  const input=setup();for(const s of input.sites)s.envelopeSizes=[{widthFt:10,depthFt:10}];
  const result=proposeHouseholdSiteAllocation(input);
  expect(result).toMatchObject({status:'refused',reason:'no-complete-fit',unplacedPlotIds:[1,2]});
  expect('assignments' in result).toBe(false);
 });
 it('rejects malformed, duplicate and unbounded envelope jobs before generation',()=>{
  for(const sizes of [[],[{widthFt:NaN,depthFt:30}],[{widthFt:0,depthFt:30}],
   [{widthFt:31,depthFt:30}],[{widthFt:30,depthFt:30},{widthFt:30,depthFt:30}],
   Array.from({length:17},(_,i)=>({widthFt:10+i*5,depthFt:30}))]){
   const input=setup();input.sites[0].envelopeSizes=sizes;
   expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  }
  const outside=setup();for(const s of outside.sites)s.envelopeSizes=[{widthFt:100,depthFt:100}];
  expect(proposeHouseholdSiteAllocation(outside)).toMatchObject({status:'refused',reason:'no-complete-fit',checks:0});
 });
 it('clears shared walls across the space left by a smaller building even when its parcels touch',()=>{
  const input=setup();input.sites=[site('a-small',10,60,60),site('z-rich',70,60,60)];
  input.sites[0].envelopeSizes=[{widthFt:30,depthFt:30}];input.sites[1].envelopeSizes=[{widthFt:60,depthFt:60}];
  input.sites[0].ensemble.partyWallRight=true;input.sites[1].ensemble.partyWallLeft=true;
  const result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.assignments[0].siteId).toBe('a-small');expect(result.assignments[1].siteId).toBe('z-rich');
  expect(result.assignments[0].fit.input.ensemble?.partyWallRight).toBe(false);
  expect(result.assignments[1].fit.input.ensemble?.partyWallLeft).toBe(false);
  for(const a of result.assignments)expect(a.fit.planSignature).toBe(buildingPlanSignature(blueprintForPlot(a.fit.input,input.seedPath)));
 });
 it('moves the flexible tentative match so the wealthy household gets its only fitted site',()=>{
  const input=setup(),before=JSON.stringify(input),result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.assignments.map(a=>[a.plotId,a.homeId,a.siteId])).toEqual([[1,'b-common','z-small'],[2,'b-rich','a-large']]);
  for(const a of result.assignments){
   expect(a.fit.planSignature).toBe(buildingPlanSignature(blueprintForPlot(a.fit.input,input.seedPath)));
   expect(a.fit.input.storeys).toBe(input.town.plots.find(p=>p.id===a.plotId)!.storeys);
   expect(a.fit.input.ensemble).toEqual(input.sites.find(s=>s.id===a.siteId)!.ensemble);
  }
  expect(result.assignments[1].fit.input.household?.slots.filter(s=>s.role==='servant')).toHaveLength(2);
  expect(JSON.stringify(input)).toBe(before);
 });
 it('is deterministic when source request and site enumeration are reversed',()=>{
  const input=setup(),a=proposeHouseholdSiteAllocation(input);
  expect(proposeHouseholdSiteAllocation({...input,plotIds:[...input.plotIds].reverse(),sites:[...input.sites].reverse()})).toEqual(a);
 });
 it('retains every request when sites are insufficient',()=>{
  const input=setup();input.sites=input.sites.slice(0,1);
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'no-complete-fit',unplacedPlotIds:[1,2]});
 });
 it('allows shared parcel boundaries while keeping the interiors separate',()=>{
  const input=setup();input.sites=[site('a-large',10,60,60),site('z-small',70,30,30)];
  expect(proposeHouseholdSiteAllocation(input).status).toBe('proposal');
 });
 it('clears empty-parcel masonry references and refits the actual occupied sides',()=>{
  for(const adjacent of [false,true]){
   const input=setup();input.sites=[site('a-large',10,60,60),site('z-small',adjacent?70:100,30,30)];
   for(const s of input.sites){s.ensemble.partyWallLeft=true;s.ensemble.partyWallRight=true;}
   const before=JSON.stringify(input),result=proposeHouseholdSiteAllocation(input);
   expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
   const small=result.assignments.find(a=>a.siteId==='z-small')!,large=result.assignments.find(a=>a.siteId==='a-large')!;
   expect([small.fit.input.ensemble!.partyWallLeft,small.fit.input.ensemble!.partyWallRight]).toEqual([adjacent,false]);
   expect([large.fit.input.ensemble!.partyWallLeft,large.fit.input.ensemble!.partyWallRight]).toEqual([false,adjacent]);
   for(const a of result.assignments)expect(a.fit.planSignature).toBe(buildingPlanSignature(blueprintForPlot(a.fit.input,input.seedPath)));
   expect(JSON.stringify(input)).toBe(before);
  }
 });
 it('retains every request if occupied-neighbour refitting exhausts the same job budget',()=>{
  const input=setup();input.maxFitChecks=4;
  for(const s of input.sites){s.ensemble.partyWallLeft=true;s.ensemble.partyWallRight=true;}
  const result=proposeHouseholdSiteAllocation(input);
  expect(result).toMatchObject({status:'refused',reason:'search-budget',checks:4,unplacedPlotIds:[1,2]});
  expect('assignments' in result).toBe(false);
 });
 it('refuses duplicate identities and bounds aggregate population before lazy household generation',()=>{
  const duplicate=setup();duplicate.town.plots[1].pop!.homeId=duplicate.town.plots[0].pop!.homeId;
  expect(proposeHouseholdSiteAllocation(duplicate)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  for(const occupants of [Infinity,NaN,1.5]){
   const input=setup();input.town.plots[0].pop!.occupants=occupants;
   expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  }
  const aggregate=setup();aggregate.town.plots[0].pop!.occupants=1000000;
  expect(proposeHouseholdSiteAllocation(aggregate)).toMatchObject({status:'refused',reason:'search-budget',checks:0,unplacedPlotIds:[1,2]});
 });
 it('reports a search limit without publishing the already matched household',()=>{
  const result=proposeHouseholdSiteAllocation({...setup(),maxFitChecks:1});
  expect(result).toMatchObject({status:'refused',reason:'search-budget',checks:1,unplacedPlotIds:[1,2]});
  expect('assignments' in result).toBe(false);
 });
 it('never invents a floor to rescue a pairing',()=>{
  const input=setup();input.town.plots[1].storeys=1;
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'no-complete-fit',unplacedPlotIds:[1,2]});
 });
 it('refuses overlapping parcels, reserved ground and an outside site',()=>{
  for(const sites of [[site('a',10,60,60),site('b',20,30,30)],[site('a',190,60,60),site('b',100,30,30)]]){
   expect(proposeHouseholdSiteAllocation({...setup(),sites})).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  }
  expect(proposeHouseholdSiteAllocation({...setup(),reserved:[quad(20,20,10,10)]})).toMatchObject({status:'refused',reason:'invalid-input'});
 });
 it('protects unselected buildings, street ribbons and shared courts',()=>{
  for(const kind of ['building','street','court']){
   const input=setup();
   if(kind==='building')input.town.plots.push({id:3,role:'shop',storeys:1,footprint:quad(20,20,10,10)});
   if(kind==='street')input.town.streets.push({id:0,centerline:[[0,30],[200,30]],widthFt:10});
   if(kind==='court')input.town.courtyards=[{id:'court',blockKey:'old',center:[40,40],radiusFt:15,
    districtKey:'old',wealth:'common',amenity:'well' as never,courtyardSignature:'old'}];
   expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'invalid-input',checks:0});
  }
 });
 it('keeps retained homes outside fresh allocation',()=>{
  const input=setup();input.context.retainedSource={} as never;
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'retained-source',checks:0});
 });
 it('surfaces unexpected generator failures',()=>{
  const generation=vi.spyOn(interior,'blueprintForPlot').mockImplementationOnce(()=>{throw new Error('generation broke');});
  try{expect(()=>proposeHouseholdSiteAllocation(setup())).toThrow('generation broke');}finally{generation.mockRestore();}
 });
 it('matches actual generated families onto sites cut by the existing row packer',()=>{
  const input=setup();input.boundary=quad(0,0,220,220);input.maxFitChecks=256;
  input.reserved=[quad(85,85,50,50)];
  const lots=packBlockRows(quad(5,5,210,210),rootSeedPath(42),{lotWidth:30,minLotWidth:15,maxLotWidth:40,maxDepth:70,
   snap:5,alleyChance:.1,alleyWidth:5,minHouseWidth:12,minCornerDeg:MIN_HOUSE_CORNER_DEG});
  input.sites=lots.map((lot,i)=>({...site('lot:'+String(i).padStart(3,'0'),0,30,60),footprint:lot.polygon,
   ensemble:{...site('unused',0,30,60).ensemble,lotProfile:(['full-envelope','left-return','right-return','rear-court'] as const)[i%4]}}));
  const result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.assignments).toHaveLength(2);expect(new Set(result.assignments.map(a=>a.siteId)).size).toBe(2);
  expect(result.assignments.map(a=>a.homeId)).toEqual(['b-common','b-rich']);
 });
});

describe('explicit detached household side yards',()=>{
 it('reserves both side yards inside the same parcel without changing household ownership',()=>{
  const input=setup();input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];input.sites=input.sites.slice(0,1);
  input.sites[0].envelopeSizes=[{widthFt:30,depthFt:30}];input.sites[0].frontSetbackFt=5;input.sites[0].sideSetbackFt=5;
  const before=JSON.stringify(input),result=proposeHouseholdSiteAllocation(input);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.assignments[0].fit.input.footprint).toEqual(quad(15,15,30,30));
  expect(result.assignments[0].parcelFootprint).toEqual(input.sites[0].footprint);
  expect(result.assignments[0].homeId).toBe('b-common');expect(JSON.stringify(input)).toBe(before);
 });
 it('refuses a building that would consume its declared opposite side yard',()=>{
  const input=setup();input.sites=input.sites.slice(0,1);input.town.plots=input.town.plots.slice(0,1);input.plotIds=[1];
  input.sites[0].envelopeSizes=[{widthFt:60,depthFt:30}];input.sites[0].sideSetbackFt=5;
  expect(proposeHouseholdSiteAllocation(input)).toMatchObject({status:'refused',reason:'no-complete-fit'});
 });
});
