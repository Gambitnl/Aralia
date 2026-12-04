/** Proposed outdoor use is distinct from actual household authentication,
 * indoor permission, physical passage and save admission. Real furnished
 * allocation supplies the household/parcel geometry for these policy checks. */
import {describe,it,expect} from 'vitest';
import {rootSeedPath} from '../../seedPath';
import {proposeHouseholdSiteAllocation,type HouseholdSiteAllocationInput} from '../householdBuildingFit';
import {proposeHouseholdApproachLand,compileHouseholdApproachLand,type HouseholdApproachLandPolicy} from '../householdApproachLand';
import type {HouseholdDistrictProposal} from '../householdDistrictSites';
const quad=(x:number,z:number,w:number,h:number):[number,number][]=>[[x,z],[x+w,z],[x+w,z+h],[x,z+h]];
function fixture(){
 const input:HouseholdSiteAllocationInput={use:'fresh-source-proposal',sourceKey:'fresh-land',
  town:{burgId:8,streets:[{id:9,centerline:[[0,-10],[150,-10]],widthFt:10}],plots:[
   {id:1,role:'house',storeys:2,footprint:quad(0,0,40,50),
    pop:{homeId:'b-common',residential:true,occupants:3,buildingType:'townhouse',district:'common'}},
   {id:2,role:'workshop',storeys:1,footprint:quad(100,60,10,10)},
  ]},plotIds:[1],sites:[{id:'parcel',footprint:quad(10,10,60,60),storeys:2,
   ensemble:{kind:'row',blockKey:'new',eaveStoreys:2,partyWallLeft:false,partyWallRight:false,
    lotProfile:'full-envelope',ensembleSignature:'fresh-parcel'},envelopeSizes:[{widthFt:30,depthFt:30}]}],
  boundary:quad(0,0,160,100),seedPath:rootSeedPath(7),context:{cultureType:'Generic',climate:'temperate'}};
 const allocation=proposeHouseholdSiteAllocation(input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
 return {status:'proposal',sourceKey:input.sourceKey,wardIndex:0,checks:allocation.checks,lotWidthFt:60,input,allocation} as Extract<HouseholdDistrictProposal,{status:'proposal'}>;
}
const policy:HouseholdApproachLandPolicy={unassignedWardLand:'town-commons',publicStreetIds:[9]};
function prepare(district=fixture()){
 const result=proposeHouseholdApproachLand(district,policy);if(result.status!=='proposal')throw Error(JSON.stringify(result));
 const reader=compileHouseholdApproachLand(result.land);if(!reader)throw Error('No source reader');
 return {...result,reader,district};
}
const body=(x:number,z:number)=>quad(x-.25,z-.25,.5,.5);
describe('explicit fresh household approach land',()=>{
 it('separates town commons, actual public road and household yard without changing source inputs',()=>{
  const district=fixture(),before=JSON.stringify(district),{land,reader}=prepare(district);
  expect(land.households.map(h=>[h.plotId,h.homeId,h.siteId])).toEqual([[1,'b-common','parcel']]);
  expect(reader.inspect(body(80,50))).toEqual({allowed:true});
  expect(reader.inspect(body(80,-10))).toEqual({allowed:true});
  expect(reader.inspect(body(65,65))).toEqual({allowed:false,reason:'private-yard'});
  expect(reader.inspect(body(65,65),{burgId:8,homeId:'b-common'})).toEqual({allowed:true});
  expect(JSON.stringify(district)).toBe(before);
 });
 it('keeps a neighbor workplace protected even for the household',()=>{
  const {reader}=prepare();
  expect(reader.inspect(body(105,65),{burgId:8,homeId:'b-common'})).toEqual({allowed:false,reason:'reserved'});
 });
 it('does not turn yard ownership into indoor room or door permission',()=>{
  const {reader}=prepare();
  expect(reader.inspect(body(20,20),{burgId:8,homeId:'b-common'})).toEqual({allowed:false,reason:'interior'});
 });
 it('uses complete body coverage across commons and its own parcel',()=>{
  const {reader}=prepare(),hull=quad(69.8,64.8,.4,.4);
  expect(reader.inspect(hull)).toMatchObject({allowed:false,reason:'private-yard'});
  expect(reader.inspect(hull,{burgId:8,homeId:'b-common'})).toEqual({allowed:true});
  expect(reader.inspect(hull,{burgId:9,homeId:'b-common'})).toMatchObject({allowed:false,reason:'private-yard'});
 });
 it('preserves a thin private strip crossing an otherwise clear body',()=>{
  const d=fixture();d.input.reserved=[quad(79.9,0,.1,100)];
  const {reader}=prepare(d);expect(reader.inspect(body(80,50))).toEqual({allowed:false,reason:'reserved'});
 });
 it('preserves unassigned candidate parcels until the actual proposal withdraws them',()=>{
  const d=fixture();d.input.sites=[...d.input.sites,{...d.input.sites[0],id:'unused',footprint:quad(110,10,30,30)}];
  d.allocation.unusedSiteIds=['unused'];const {reader}=prepare(d);
  expect(reader.inspect(body(115,15))).toEqual({allowed:false,reason:'reserved'});
 });
 it('protects source courts instead of allocating their rim to commons',()=>{
  const d=fixture();d.input.town.courtyards=[{id:'court',center:[100,20],radiusFt:8} as never];
  expect(prepare(d).reader.inspect(body(100,20))).toEqual({allowed:false,reason:'reserved'});
 });
 it('refuses absent, unsupported or duplicate public policy rather than guessing rights',()=>{
  const d=fixture();
  expect(proposeHouseholdApproachLand(d,undefined as never)).toMatchObject({status:'refused',reason:'policy'});
  expect(proposeHouseholdApproachLand(d,{...policy,unassignedWardLand:'public-by-default'} as never)).toMatchObject({status:'refused',reason:'policy'});
  expect(proposeHouseholdApproachLand(d,{...policy,publicStreetIds:[9,9]})).toMatchObject({status:'refused',reason:'policy'});
  expect(proposeHouseholdApproachLand(d,{...policy,publicStreetIds:[999]})).toMatchObject({status:'refused',reason:'source'});
 });
 it('refuses retained history and incomplete household allocation',()=>{
  const d=fixture();d.input.context={...d.input.context,retainedSource:{} as never};
  expect(proposeHouseholdApproachLand(d,policy)).toMatchObject({status:'refused',reason:'retained-source'});
  const missing=fixture();missing.allocation.assignments=[];
  expect(proposeHouseholdApproachLand(missing,policy)).toMatchObject({status:'refused',reason:'source'});
 });
 it('refuses a mutated land packet instead of accepting a copied permission claim',()=>{
  const {land}=prepare();land.households[0].homeId='another-home';
  expect(compileHouseholdApproachLand(land)).toBeNull();
 });
 it('preserves valid collinear ward edges rather than inferring land from a hull',()=>{
  const d=fixture();d.input.boundary=[[0,0],[80,0],[160,0],[160,100],[0,100]];
  expect(prepare(d).reader.inspect(body(80,50))).toEqual({allowed:true});
 });
 it('does not retain stray campaign fields in its source policy',()=>{
  const d=fixture(),result=proposeHouseholdApproachLand(d,{...policy,acceptedCampaign:{never:'copy'}} as HouseholdApproachLandPolicy);
  expect(result.status).toBe('proposal');if(result.status==='proposal')expect(result.land.policy).toEqual(policy);
 });
});

describe('large-world source frame',()=>{
 it('preserves common and private claims after translating the actual fitted source',()=>{
  const d=fixture(),shift=(p:[number,number]):[number,number]=>[p[0]+9000000,p[1]+3600000];
  d.input.boundary=d.input.boundary.map(shift);
  d.input.sites=d.input.sites.map(s=>({...s,footprint:s.footprint.map(shift)}));
  d.input.town.plots=d.input.town.plots.map(p=>({...p,footprint:p.footprint.map(shift)}));
  d.input.town.streets=d.input.town.streets.map(s=>({...s,centerline:s.centerline.map(shift)}));
  for(const a of d.allocation.assignments)a.fit.input={...a.fit.input,footprint:a.fit.input.footprint.map(shift)};
  const {reader}=prepare(d);
  expect(reader.inspect(body(9000080,3600050))).toEqual({allowed:true});
  expect(reader.inspect(body(9000065,3600065))).toMatchObject({allowed:false,reason:'private-yard'});
  expect(reader.inspect(body(9000065,3600065),{burgId:8,homeId:'b-common'})).toEqual({allowed:true});
 });
});

describe('compiled land snapshot',()=>{
 it('keeps its source identity and geometry detached from later caller mutation',()=>{
  const {land,reader}=prepare(),signature=land.signature;
  land.origin[0]+=500;land.burgId=99;land.households[0].homeId='wrong';
  expect(reader.sourceKey).toBe('fresh-land');expect(reader.signature).toBe(signature);
  expect(reader.inspect(body(65,65),{burgId:8,homeId:'b-common'})).toEqual({allowed:true});
  expect(reader.inspect(body(65,65))).toMatchObject({allowed:false,reason:'private-yard'});
 });
});
