/** New outdoor connections use the selected complete home's real entry and
 * preserve reserved neighbors. Source geometry is not native walking proof. */
import {describe,it,expect,vi} from 'vitest';
import {rootSeedPath} from '../../seedPath';
import {buildingPlanSignature} from '../../interior/buildingSource';
import {buildInteriorParts} from '../../bridge/interiorParts';
import {siteOrientationFromQuad,sitePartScenePosition} from '../../bridge/sitePartTransform';
import {proposeHouseholdSiteAllocation,type HouseholdSiteAllocationInput} from '../householdBuildingFit';
import {proposeHouseholdSiteApproaches,householdSiteApproachSteps,type HouseholdSiteApproachRequest} from '../householdSiteApproaches';
const quad=(x:number,y:number,w:number,h:number):[number,number][]=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
function setup():HouseholdSiteApproachRequest {
 const input:HouseholdSiteAllocationInput={use:'fresh-source-proposal',sourceKey:'fresh-block',
  town:{burgId:8,streets:[{id:9,centerline:[[0,-10],[150,-10]],widthFt:10}],plots:[
   {id:1,role:'house',storeys:2,footprint:quad(0,0,40,50),
    pop:{homeId:'b-common',residential:true,occupants:3,buildingType:'townhouse',district:'common'}},
  ]},plotIds:[1],sites:[{id:'parcel',footprint:quad(10,10,60,60),storeys:2,
   ensemble:{kind:'row',blockKey:'new',eaveStoreys:2,partyWallLeft:false,partyWallRight:false,
    lotProfile:'full-envelope',ensembleSignature:'fresh-parcel'},
   envelopeSizes:[{widthFt:30,depthFt:30}]}],boundary:quad(0,0,160,100),
  seedPath:rootSeedPath(7),context:{cultureType:'Generic',climate:'temperate'}};
 const allocation=proposeHouseholdSiteAllocation(input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
 return {input,allocation,landBoundary:quad(-20,-20,200,150),publicStreetIds:[9],bodySourceKey:'measured-source-fixture',
  radiusFt:1.95,heightFt:6,widthFt:4,pointClear:()=>true,segmentClear:()=>true,entryGeometryClear:()=>true,sourceStillCurrent:()=>true};
}
describe('fresh household approaches',()=>{
 it('joins explicit household land to the full existing road width across their internal boundary',()=>{
  const request=setup();request.landBoundary=quad(0,-10,150,110);
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'route'});
  request.landRegions=[request.landBoundary,quad(0,-15,150,10)];
  const before=JSON.stringify(request.landRegions),result=proposeHouseholdSiteApproaches(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.paths[0].points.at(-1)![1]).toBe(-10);
  expect(JSON.stringify(request.landRegions)).toBe(before);
 });
 it('refuses a thin private gap between land pieces even with clear centerline callbacks',()=>{
  const request=setup();request.landBoundary=quad(0,-9.9,150,110);
  request.landRegions=[request.landBoundary,quad(0,-15,150,5)];request.maxExpanded=100;
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',unplacedPlotIds:[1]});
 });
 it('keeps physical admission and reserved private land authoritative inside a land union',()=>{
  const request=setup();request.landRegions=[request.landBoundary];request.pointClear=()=>false;
  expect(proposeHouseholdSiteApproaches(request).status).toBe('refused');
  request.pointClear=()=>true;request.input.reserved=[quad(-20,-3,200,2)];request.maxExpanded=100;
  expect(proposeHouseholdSiteApproaches(request).status).toBe('refused');
 });
 it('refuses empty or concave land pieces instead of filling their missing ground',()=>{
  const request=setup();request.landRegions=[];
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'land',checks:0});
  request.landRegions=[[[0,0],[100,0],[40,40],[100,100],[0,100]]];
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'land',checks:0});
 });
 it('matches the actual rendered entry leaf when a fractional parcel contains a snapped smaller plan',()=>{
  const request=setup();request.input.sites=[{...request.input.sites[0],footprint:quad(10,10,61,61),envelopeSizes:undefined}];
  const allocation=proposeHouseholdSiteAllocation(request.input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
  request.allocation=allocation;const fit=allocation.assignments[0].fit;
  const ground=fit.plan.floors.find(f=>f.level===0)!,entryIndex=ground.doors.findIndex(d=>d.isEntry);
  const leaf=buildInteriorParts(fit.input,request.input.seedPath,6,[],fit.plan).find(p=>p.door?.level===0&&p.door.index===entryIndex)!;
  const corners=fit.input.footprint.map(([x,z])=>({x:x*.3048,z:z*.3048}));
  const point=sitePartScenePosition(leaf,{...siteOrientationFromQuad(corners),groupX:40.5*.3048,groupZ:40.5*.3048,surfaceY:0});
  const result=proposeHouseholdSiteApproaches(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.paths[0].door[0]).toBeCloseTo(point.x/.3048,8);
  expect(result.paths[0].door[1]).toBeCloseTo(point.z/.3048,8);
 });
 it('connects the selected blueprint entrance rather than the old parcel midpoint',()=>{
  const request=setup(),before=JSON.stringify({input:request.input,allocation:request.allocation});
  const result=proposeHouseholdSiteApproaches(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  const path=result.paths[0],front=request.allocation.assignments[0].fit.plan.frontage!;
  expect(path.door[0]).toBeCloseTo(10+front.entryX,8);expect(path.door[1]).toBeCloseTo(10,8);expect(path.door[0]).not.toBe(40);
  expect(path.points[0]).toEqual(path.door);expect(path.points.at(-1)![0]).toBeCloseTo(path.outside[0],8);
  expect(path.points.at(-1)![1]).toBe(-10);
  expect(path.streetId).toBe(9);expect(path.widthFt).toBe(4);
  expect(result.bodySourceKey).toBe(request.bodySourceKey);expect(result.heightFt).toBe(6);
  expect(JSON.stringify({input:request.input,allocation:request.allocation})).toBe(before);
 });
 it('requires the actual portal and terrain admissions rather than waiving a failed callback',()=>{
  for(const owner of ['entryGeometryClear','pointClear','segmentClear'] as const){
   const request=setup();request[owner]=()=>false;
   expect(proposeHouseholdSiteApproaches(request).status).toBe('refused');
  }
 });
 it('does not cross a neighboring reserved parcel even when it has no assigned home',()=>{
  const request=setup();request.input.sites[0].footprint=quad(10,30,60,60);
  request.input.sites=[...request.input.sites,{...request.input.sites[0],id:'unused-private',footprint:quad(1,1,158,10)}];
  const allocation=proposeHouseholdSiteAllocation(request.input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
  request.allocation=allocation;request.landBoundary=quad(0,-20,160,150);
  const result=proposeHouseholdSiteApproaches(request);
  expect(result).toMatchObject({status:'refused',unplacedPlotIds:[1]});
  expect('paths' in result).toBe(false);
 });
 it('finds an admitted detour around reserved land when the wider land source permits it',()=>{
  const request=setup();request.input.sites[0].footprint=quad(10,30,60,60);
  request.input.sites=[...request.input.sites,{...request.input.sites[0],id:'unused-private',footprint:quad(1,1,158,10)}];
  const allocation=proposeHouseholdSiteAllocation(request.input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
  request.allocation=allocation;
  const result=proposeHouseholdSiteApproaches(request);
  expect(result.status).toBe('proposal');if(result.status!=='proposal')throw Error(JSON.stringify(result));
  expect(result.paths[0].points.some(p=>p[0]<-1||p[0]>161)).toBe(true);
 });
 it('uses full route width and refuses a centerline whose sides leave admitted land',()=>{
  const request=setup();request.landBoundary=quad(0,-10,150,100);
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'route'});
 });
 it('retains the whole census on its shared clearance budget',()=>{
  const request=setup();request.maxChecks=1;
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'budget',checks:1,unplacedPlotIds:[1]});
 });
 it('does not treat every street or a narrower road as an authorized full-width junction',()=>{
  const request=setup();request.publicStreetIds=[99];
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'source'});
  request.publicStreetIds=[9];request.input.town.streets[0].widthFt=3;
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'route'});
 });
 it('keeps retained homes and mismatched source/census packets out of fresh routing',()=>{
  const request=setup();request.input.context.retainedSource={} as never;
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'retained-source',checks:0});
  delete request.input.context.retainedSource;request.allocation.sourceKey='different';
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'source',checks:0});
 });
 it('refuses a changed parcel or household binding instead of routing an old fit as the new home',()=>{
  const changed=setup();changed.input.sites[0].footprint=quad(100,10,60,60);
  expect(proposeHouseholdSiteApproaches(changed)).toMatchObject({status:'refused',reason:'source',checks:0});
  const household=setup();household.allocation.assignments[0].homeId='someone-else';
  expect(proposeHouseholdSiteApproaches(household)).toMatchObject({status:'refused',reason:'source',checks:0});
 });
 it('retains both homes when a later entrance refuses after the first route succeeds',()=>{
  const request=setup();request.input.town.plots.push({id:2,role:'house',storeys:2,footprint:quad(80,0,40,50),
   pop:{homeId:'b-other',residential:true,occupants:3,buildingType:'townhouse',district:'common'}});
  request.input.plotIds=[1,2];request.input.sites=[...request.input.sites,{...request.input.sites[0],id:'second',footprint:quad(90,10,60,60)}];
  const allocation=proposeHouseholdSiteAllocation(request.input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
  request.allocation=allocation;request.entryGeometryClear=plotId=>plotId===1;
  const result=proposeHouseholdSiteApproaches(request);
  expect(result).toMatchObject({status:'refused',reason:'entrance',unplacedPlotIds:[1,2]});
  expect(result.checks).toBeGreaterThan(1);expect('paths' in result).toBe(false);
 });
 it('projects a rotated selected entrance and admits its full-width turn without extra square corners',()=>{
  const request=setup();request.widthFt=8;
  const before=proposeHouseholdSiteApproaches(request),angle=.71;
  if(before.status!=='proposal')throw Error(JSON.stringify(before));
  const rotate=([x,y]:[number,number]):[number,number]=>[300+x*Math.cos(angle)-y*Math.sin(angle),
   -100+x*Math.sin(angle)+y*Math.cos(angle)];
  request.input.sites=request.input.sites.map(s=>({...s,footprint:s.footprint.map(rotate)}));
  request.input.boundary=request.input.boundary.map(rotate);request.landBoundary=request.landBoundary.map(rotate);
  request.input.town.streets=request.input.town.streets.map(s=>({...s,centerline:s.centerline.map(rotate)}));
  const allocation=proposeHouseholdSiteAllocation(request.input);if(allocation.status!=='proposal')throw Error(JSON.stringify(allocation));
  request.allocation=allocation;const after=proposeHouseholdSiteApproaches(request);
  expect(after.status).toBe('proposal');if(after.status!=='proposal')throw Error(JSON.stringify(after));
  const expected=rotate(before.paths[0].door);
  expect(after.paths[0].door[0]).toBeCloseTo(expected[0],8);expect(after.paths[0].door[1]).toBeCloseTo(expected[1],8);
  expect(after.paths[0].widthFt).toBe(8);expect(after.paths[0].entryWidthFt).toBe(4.5);
 });
 it('preserves an explicit blueprint origin and refuses mass that it places outside the reserved parcel',()=>{
  const request=setup(),before=proposeHouseholdSiteApproaches(request),a=request.allocation.assignments[0];
  if(before.status!=='proposal')throw Error(JSON.stringify(before));
  const plan={...a.fit.plan,siteOriginFt:{x:10,y:10}};
  request.allocation.assignments[0]={...a,fit:{...a.fit,plan,planSignature:buildingPlanSignature(plan)}};
  const after=proposeHouseholdSiteApproaches(request);
  expect(after.status).toBe('proposal');if(after.status!=='proposal')throw Error(JSON.stringify(after));
  expect(after.paths[0].door[0]).toBeCloseTo(before.paths[0].door[0]+5,8);
  expect(after.paths[0].door[1]).toBeCloseTo(before.paths[0].door[1]+5,8);
  const outside={...plan,siteOriginFt:{x:20,y:20}};
  request.allocation.assignments[0]={...a,fit:{...a.fit,plan:outside,planSignature:buildingPlanSignature(outside)}};
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'land',checks:0});
 });
 it('keeps source and proposed points intact when a diagnostic callback mutates its local arguments',()=>{
  const request=setup(),before=proposeHouseholdSiteApproaches(request);
  request.entryGeometryClear=(_id,door,outside)=>{door[0]=999;outside[0]=999;return true;};
  request.pointClear=p=>{p[0]=999;return true;};request.segmentClear=(a,b)=>{a[0]=999;b[0]=999;return true;};
  expect(proposeHouseholdSiteApproaches(request)).toEqual(before);
 });
 it('refuses a stale blueprint signature instead of accepting its old entry position',()=>{
  const request=setup();request.allocation.assignments[0].fit={...request.allocation.assignments[0].fit,planSignature:'stale'};
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'source',checks:0});
 });
 it('rejects missing body provenance, width shrinking and unbounded route jobs',()=>{
  for(const change of [{bodySourceKey:''},{heightFt:0},{radiusFt:NaN},{widthFt:3},{maxChecks:32769},{maxExpanded:8001}]){
   expect(proposeHouseholdSiteApproaches({...setup(),...change})).toMatchObject({status:'refused',reason:'body',checks:0});
  }
 });
 it('can be serviced in source work slices and preserves callback failures',()=>{
  const request=setup(),steps=householdSiteApproachSteps(request);
  expect(steps.next().done).toBe(false);
  let next=steps.next();while(!next.done)next=steps.next();
  expect(next.value.status).toBe('proposal');
  request.entryGeometryClear=vi.fn(()=>{throw Error('source owner failed');});
  expect(()=>proposeHouseholdSiteApproaches(request)).toThrow('source owner failed');
 });
 it('refuses the complete proposal if the source changes between work slices or during a clearance callback',()=>{
  const request=setup();let current=true;request.sourceStillCurrent=()=>current;
  const steps=householdSiteApproachSteps(request);expect(steps.next().done).toBe(false);current=false;
  const stopped=steps.next();expect(stopped.done).toBe(true);
  expect(stopped.value).toMatchObject({status:'refused',reason:'source',checks:0,unplacedPlotIds:[1]});
  current=true;request.entryGeometryClear=()=>{current=false;return true;};
  expect(proposeHouseholdSiteApproaches(request)).toMatchObject({status:'refused',reason:'source',checks:1});
  for(const failAt of [6,8,10]){
   const transient=setup();let reads=0;
   transient.sourceStillCurrent=()=>++reads!==failAt;
   expect(proposeHouseholdSiteApproaches(transient)).toMatchObject({status:'refused',reason:'source'});
  }
 });
});
