/** The fresh household recipe must reserve real service rooms and sleeping
 * capacity. Legacy inputs remain unchanged; a rejected lot is not a migration. */
import {describe,it,expect} from 'vitest';
import {generateBuilding} from '../generateBuilding';
import {rootSeedPath} from '../../seedPath';
import type {HouseholdBrief} from '../blueprintTypes';
import {ruralFamilyMissingBeds} from '../ruralFamilyLayout';
import {householdLivingGeometryIssues} from '../householdLivingPlan';
import {privateRoomDoorSpecs} from '../doors';
import {blueprintForPlot} from '../generateInterior';
import {captureObservedBuildingSource,buildingPlanSignature} from '../buildingSource';
import {generateHousehold} from '../../town/household';
import {briefFromHousehold} from '../../town/householdBrief';
import {canonicalTownSeedPath} from '../../town/canonicalTown';
import {stairDoorCells} from '../stairLayout';
import {footprintForLotProfile} from '../footprint';
import {planHouseholdDemandRooms} from '../program';

const household:HouseholdBrief={homeId:'b28',wealth:'common',trade:'shop hand',worksAtHome:false,slots:[
 {tag:'head',role:'head',ageBand:'adult'},{tag:'spouse',role:'spouse',ageBand:'adult'},
 ...Array.from({length:5},(_,i)=>({tag:'child:'+i,role:'child' as const,ageBand:'child' as const})),
 ...Array.from({length:2},(_,i)=>({tag:'servant:'+i,role:'servant' as const,ageBand:'adult' as const})),
]};
const input=(seed=1,size=40)=>({buildingId:28,type:'townhouse' as const,seedPath:rootSeedPath(seed),
 storeys:2,basement:false,maxWidthFt:size,maxDepthFt:size,household});
describe('explicit household-demand-v1 generation',()=>{
 for(const sizes of [[2,2,...Array(9).fill(1)],[2,2,2,...Array(8).fill(1)]])for(const basement of [false,true])
  it('fits a wide current single-floor family of '+sizes.reduce((a,b)=>a+b,0)+' through a real front passage with basement '+basement,()=>{
   const slots:HouseholdBrief['slots']=[],groups:string[][]=[];let adult=0,child=0;
   for(const size of sizes){const group:string[]=[];for(let i=0;i<size;i++){
    const tag=size===2?'lodger:'+adult++:'child:'+child++;group.push(tag);
    slots.push({tag,role:size===2?'lodger':'child',ageBand:size===2?'adult':'child'});
   }groups.push(group);}
   const family:HouseholdBrief={homeId:'wide-current',slots,bedroomGroups:groups,wealth:'wealthy',trade:'labourer',worksAtHome:false};
   const before=JSON.stringify(family),plan=generateBuilding({...input(7,100),maxDepthFt:60,storeys:1,basement,
    household:family,householdLayoutRecipe:'household-demand-v1'});
   expect(plan.floors.map(f=>f.level)).toEqual(basement?[-1,0]:[0]);
   expect(plan.frontage).toMatchObject({side:'minY',entryX:5,entryY:0});
   expect(ruralFamilyMissingBeds(plan)).toBe(0);expect(householdLivingGeometryIssues(plan)).toEqual([]);
   const ground=plan.floors.find(f=>f.level===0)!;
   expect(ground.rooms.filter(r=>r.forSlot).map(r=>r.forSlot!.split(',')).sort()).toEqual([...groups].sort());
   for(const purpose of ['kitchen','solar','counting-room'])expect(ground.rooms.some(r=>r.purpose===purpose)).toBe(true);
   for(const floor of plan.floors){
    const cells=floor.rooms.flatMap(r=>r.cells.map(c=>c.cx+':'+c.cy));
    expect(new Set(cells).size).toBe(plan.footprintCells.length);
    const passage=floor.rooms.find(r=>r.isCorridor)!;
    for(let cy=0;cy<12;cy++)for(let cx=0;cx<2;cx++)expect(passage.cells).toContainEqual({cx,cy});
   }
   expect(plan.stairs).toHaveLength(basement?1:0);
   if(basement){expect(plan.stairs[0].fromLevel).toBe(-1);expect(plan.floors[0].rooms.every(r=>!r.forSlot)).toBe(true);}
   expect(JSON.stringify(family)).toBe(before);
  });

 for(const sizes of [[2,1,1,1,1,1],[2,2,...Array(9).fill(1)],[2,2,2,...Array(8).fill(1)]])for(const basement of [false,true])
  it('fits a current single-floor wealthy household of '+sizes.reduce((a,b)=>a+b,0)+' with basement '+basement+' without adding a floor',()=>{
   let adult=0,child=0;
   const slots:HouseholdBrief['slots']=[],groups:string[][]=[];
   for(const size of sizes){const group:string[]=[];
    for(let i=0;i<size;i++){
     const tag=size===2?'lodger:'+adult++:'child:'+child++;
     slots.push({tag,role:size===2?'lodger':'child',ageBand:size===2?'adult':'child'});group.push(tag);
    }
    groups.push(group);
   }
   const family:HouseholdBrief={homeId:'large-current',slots,bedroomGroups:groups,wealth:'wealthy',trade:'labourer',worksAtHome:false};
   const before=JSON.stringify(family),plan=generateBuilding({...input(7,60),maxDepthFt:90,storeys:1,basement,
    household:family,householdLayoutRecipe:'household-demand-v1'});
   expect(plan.floors.map(f=>f.level)).toEqual(basement?[-1,0]:[0]);expect(plan.stairs).toHaveLength(basement?1:0);
   expect(ruralFamilyMissingBeds(plan)).toBe(0);expect(householdLivingGeometryIssues(plan)).toEqual([]);
   const ground=plan.floors.find(f=>f.level===0)!;
   expect(ground.rooms.filter(r=>r.forSlot).map(r=>r.forSlot!.split(',')).sort()).toEqual([...groups].sort());
   expect(ground.rooms.some(r=>r.purpose==='kitchen')).toBe(true);
   expect(ground.rooms.some(r=>r.purpose==='solar')).toBe(true);
   expect(ground.rooms.some(r=>r.purpose==='counting-room')).toBe(true);
   if(basement){expect(plan.stairs[0].fromLevel).toBe(-1);expect(plan.floors[0].rooms.every(r=>!r.forSlot)).toBe(true);}
   expect(JSON.stringify(family)).toBe(before);
  });
 for(const profile of ['left-return','right-return','rear-court'] as const)for(const people of [3,5])for(const seed of [2,7])it('keeps '+profile+' for '+people+' people at seed '+seed,()=>{
  const family={...household,slots:household.slots.slice(0,people)};
  const p=generateBuilding({...input(seed,40),maxDepthFt:60,household:family,householdLayoutRecipe:'household-demand-v1',
   ensemble:{kind:'row',blockKey:'profile-test',partyWallLeft:true,partyWallRight:true,eaveStoreys:2,
    lotProfile:profile,ensembleSignature:'profile-test'}});
  const expected=footprintForLotProfile(profile,8,12).cells.map(c=>c.cx+':'+c.cy).sort();
  expect(p.footprintCells.map(c=>c.cx+':'+c.cy).sort()).toEqual(expected);
  expect(expected.length).toBeLessThan(8*12);
  for(const floor of p.floors){
   const occupied=floor.rooms.flatMap(r=>r.cells.map(c=>c.cx+':'+c.cy));
   expect(occupied.sort()).toEqual(expected);expect(new Set(occupied).size).toBe(occupied.length);
   for(const room of floor.rooms)expect(room.cells).toContainEqual(room.anchor);
  }
  expect(p.household).toEqual(family);expect(ruralFamilyMissingBeds(p)).toBe(0);
  expect(householdLivingGeometryIssues(p)).toEqual([]);expect(privateRoomDoorSpecs(p)).toHaveLength(1+Math.ceil((people-2)/2));
 });
 it('refuses a footprint that leaves a room in disconnected pieces',()=>{
  const family={...household,slots:household.slots.slice(0,3)};
  const footprint=footprintForLotProfile('full-envelope',8,12).cells.filter(c=>!(c.cx===1&&c.cy>=2));
  expect(planHouseholdDemandRooms(8,12,2,false,family,[{slotTags:['head','spouse']},{slotTags:['child:0']}],['kitchen'],footprint)).toBeUndefined();
 });
 it('refuses a return wing that cuts away the allocated rear stair shaft',()=>{
  expect(()=>generateBuilding({...input(1,15),maxDepthFt:70,storeys:3,householdLayoutRecipe:'household-demand-v1',
   ensemble:{kind:'row',blockKey:'cut-stair',partyWallLeft:true,partyWallRight:true,eaveStoreys:3,
    lotProfile:'right-return',ensembleSignature:'cut-stair'}})).toThrow(/shared-circulation program/);
 });
 for(const seed of [2,11,29])it('uses wider frontage to fit two adults at twenty-foot depth, seed '+seed,()=>{
  const family={...household,wealth:'poor' as const,slots:household.slots.slice(0,2)};
  const p=generateBuilding({...input(seed,30),maxDepthFt:20,storeys:1,household:family,householdLayoutRecipe:'household-demand-v1'});
  expect(p.widthFt).toBe(30);expect(p.depthFt).toBe(20);expect(p.stairs).toEqual([]);
  expect(p.floors).toHaveLength(1);expect(ruralFamilyMissingBeds(p)).toBe(0);
  expect(householdLivingGeometryIssues(p)).toEqual([]);expect(privateRoomDoorSpecs(p)).toHaveLength(1);
 });
 for(const seed of [3,9,23])it('fits two adults in a smaller one-floor home at seed '+seed,()=>{
  const family={...household,wealth:'poor' as const,slots:household.slots.slice(0,2)};
  const p=generateBuilding({...input(seed,25),storeys:1,household:family,householdLayoutRecipe:'household-demand-v1'});
  expect(p.widthFt*p.depthFt).toBe(625);expect(p.floors).toHaveLength(1);expect(p.stairs).toEqual([]);
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
  expect(privateRoomDoorSpecs(p)).toHaveLength(1);
 });
 for(const seed of [1,7,19])it('fits a small poor family on one allocated floor at seed '+seed,()=>{
  const family={...household,wealth:'poor' as const,slots:household.slots.slice(0,3)};
  const p=generateBuilding({...input(seed,30),storeys:1,household:family,householdLayoutRecipe:'household-demand-v1'});
  expect(p.floors.map(f=>f.level)).toEqual([0]);expect(p.stairs).toEqual([]);
  expect(p.widthFt).toBe(30);expect(p.depthFt).toBe(30);expect(p.household).toEqual(family);
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
  expect(privateRoomDoorSpecs(p)).toHaveLength(2);
  const floor=p.floors[0],cells=floor.rooms.flatMap(r=>r.cells.map(c=>c.cx+':'+c.cy));
  expect(cells.length).toBe(p.footprintCells.length);expect(new Set(cells).size).toBe(cells.length);
  expect(floor.rooms.some(r=>r.purpose==='kitchen')).toBe(true);
 });
 it('fits the nine-person family behind a fifteen-foot frontage without private-through stairs',()=>{
  const p=generateBuilding({...input(1,15),maxDepthFt:70,storeys:3,householdLayoutRecipe:'household-demand-v1'});
  expect(p.widthFt).toBe(15);expect(p.depthFt).toBe(70);
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
  expect(privateRoomDoorSpecs(p)).toHaveLength(5);
  expect(p.household).toEqual(household);
  for(const floor of p.floors){
   const shaft=new Set(p.stairs.flatMap(s=>s.layout?.shaftCells??[]).map(c=>c.cx+':'+c.cy));
   for(const door of floor.doors)for(const c of stairDoorCells(door))expect(shaft.has(c.cx+':'+c.cy)).toBe(false);
  }
 });
 for(const width of [20,25])it('fits deeper homes at '+width+' feet without widening their site',()=>{
  const p=generateBuilding({...input(2,width),maxDepthFt:60,storeys:3,basement:true,householdLayoutRecipe:'household-demand-v1'});
  expect(p.widthFt).toBe(width);expect(p.depthFt).toBe(60);
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
  for(const floor of p.floors){
   const cells=floor.rooms.flatMap(r=>r.cells.map(c=>c.cx+':'+c.cy));
   expect(cells.length).toBe(p.footprintCells.length);expect(new Set(cells).size).toBe(cells.length);
  }
 });
 it('keeps a smaller household viable on a narrow two-storey site',()=>{
  const p=generateBuilding({...input(3,15),maxDepthFt:50,household:{...household,slots:household.slots.slice(0,3)},householdLayoutRecipe:'household-demand-v1'});
  expect(p.floors).toHaveLength(2);expect(ruralFamilyMissingBeds(p)).toBe(0);
  expect(householdLivingGeometryIssues(p)).toEqual([]);
  const ground=p.floors.find(f=>f.level===0)!,kitchen=ground.rooms.find(r=>r.purpose==='kitchen')!;
  expect(ground.furnishings.filter(p=>p.roomId===kitchen.id).map(p=>p.kind)).toEqual(expect.arrayContaining(['hearth','table']));
 });
 it('refuses a narrow shop program whose room cannot own street frontage',()=>{
  expect(()=>generateBuilding({...input(1,15),maxDepthFt:90,storeys:3,
   household:{...household,trade:'shopkeeper',worksAtHome:true},householdLayoutRecipe:'household-demand-v1'})).toThrow(/could not fit/);
 });
 it('provides brewing equipment and a real underground cellar instead of a ground-floor label',()=>{
  const base={...input(4),household:{...household,slots:household.slots.slice(0,3),trade:'taverner',worksAtHome:true},householdLayoutRecipe:'household-demand-v1' as const};
  expect(()=>generateBuilding({...base,basement:false})).toThrow(/could not fit/);
  const p=generateBuilding({...base,basement:true});
  const ground=p.floors.find(f=>f.level===0)!,cellarFloor=p.floors.find(f=>f.level===-1)!;
  expect(ground.rooms.some(r=>r.purpose==='cellar')).toBe(false);
  const brewery=ground.rooms.find(r=>r.purpose==='brewhouse')!,cellar=cellarFloor.rooms.find(r=>r.purpose==='cellar')!;
  expect(ground.furnishings.filter(p=>p.roomId===brewery.id).map(p=>p.kind)).toEqual(expect.arrayContaining(['workbench','barrel']));
  expect(cellarFloor.furnishings.filter(p=>p.roomId===cellar.id&&p.kind==='barrel').length).toBeGreaterThanOrEqual(2);
  expect(householdLivingGeometryIssues(p)).toEqual([]);
 });
 it('retains required servant quarters and all nine named sleeping claims',()=>{
  const p=generateBuilding({...input(),householdLayoutRecipe:'household-demand-v1'});
  expect(p.household).toEqual(household);expect(ruralFamilyMissingBeds(p)).toBe(0);
  const rooms=p.floors.flatMap(f=>f.rooms);
  expect(rooms.some(r=>r.purpose==='kitchen')).toBe(true);
  expect(rooms.find(r=>r.purpose==='servant-room')?.forSlot?.split(',').sort()).toEqual(['servant:0','servant:1']);
  expect(rooms.flatMap(r=>r.forSlot?.split(',')??[]).sort()).toEqual(household.slots.map(s=>s.tag).sort());
  expect(p.widthFt).toBeLessThanOrEqual(40);expect(p.depthFt).toBeLessThanOrEqual(40);
  expect(householdLivingGeometryIssues(p)).toEqual([]);
  expect(privateRoomDoorSpecs(p)).toHaveLength(5);
  expect(generateBuilding({...input(),householdLayoutRecipe:'household-demand-v1'})).toBe(p);
 });
 for(const seed of [2,5,11])it('retains the family and fine physical fit across seed '+seed,()=>{
  const p=generateBuilding({...input(seed),basement:true,householdLayoutRecipe:'household-demand-v1'});
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
  const cells=new Set(p.footprintCells.map(c=>c.cx+':'+c.cy));
  for(const floor of p.floors){
   const owned=floor.rooms.flatMap(r=>r.cells.map(c=>c.cx+':'+c.cy));
   expect(new Set(owned).size).toBe(owned.length);expect(new Set(owned)).toEqual(cells);
  }
  expect(p.floors.find(f=>f.level===-1)?.rooms.some(r=>r.forSlot)).toBe(false);
 });
 it('retains required wealth and home-work rooms within a larger allocated site',()=>{
  const p=generateBuilding({...input(2),maxDepthFt:60,
   household:{...household,wealth:'wealthy',trade:'merchant',worksAtHome:true},householdLayoutRecipe:'household-demand-v1'});
  const purposes=p.floors.find(f=>f.level===0)!.rooms.map(r=>r.purpose);
  expect(purposes).toEqual(expect.arrayContaining(['kitchen','servant-room','solar','counting-room']));
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
 });
 it('keeps a working shop on the street and its stock next door',()=>{
  const p=generateBuilding({...input(3),maxDepthFt:60,
   household:{...household,trade:'shopkeeper',worksAtHome:true},householdLayoutRecipe:'household-demand-v1'});
  const ground=p.floors.find(f=>f.level===0)!,shop=ground.rooms.find(r=>r.purpose==='shopfront')!,stock=ground.rooms.find(r=>r.purpose==='stockroom')!;
  expect(shop.cells.some(c=>c.cy===0)).toBe(true);
  expect(shop.cells.some(c=>stock.cells.some(s=>Math.abs(c.cx-s.cx)+Math.abs(c.cy-s.cy)===1))).toBe(true);
  expect(householdLivingGeometryIssues(p)).toEqual([]);
 });
 for(const children of [1,3,5])it('fits '+(children+2)+' residents without forcing the nine-person envelope',()=>{
  const smaller={...household,slots:household.slots.filter(s=>s.role!=='servant'&&(!s.tag.startsWith('child:')||Number(s.tag.split(':')[1])<children))};
  const p=generateBuilding({...input(7,30),household:smaller,householdLayoutRecipe:'household-demand-v1'});
  expect(p.widthFt).toBe(30);expect(p.depthFt).toBe(30);
  expect(ruralFamilyMissingBeds(p)).toBe(0);expect(householdLivingGeometryIssues(p)).toEqual([]);
 });
 it('refuses huge or nonresident building programs before unbounded fitting',()=>{
  expect(()=>generateBuilding({...input(),maxWidthFt:10000,maxDepthFt:10000,householdLayoutRecipe:'household-demand-v1'})).toThrow(/budget/);
  expect(()=>generateBuilding({...input(),type:'keep',householdLayoutRecipe:'household-demand-v1'})).toThrow(/resident household and lot/);
 });
 it('uses the existing plot adapter and bypasses a new request for retained sources',()=>{
  const seed=canonicalTownSeedPath(42,702),family=generateHousehold(seed,'b28',7,'townhouse');
  const base={id:28,footprint:[[0,0],[40,0],[40,40],[0,40]] as [number,number][],role:'house',
   buildingType:'townhouse' as const,storeys:2,household:briefFromHousehold(family,{wealth:'common',worksAtHome:false})};
  const legacy=blueprintForPlot(base,seed),snapshot=JSON.stringify(legacy);
  const source=captureObservedBuildingSource({worldSeed:42,burgId:702,plotId:28,cellId:1,
   observedAt:'0351-01-07T00:11:23.000Z',position:{tileX:1,tileY:0,xM:4,zM:4,yM:0},
   site:{xM:4,zM:4,surfaceY:0,rotationY:0,doorZSign:-1},historySignature:'[]',plan:legacy,
   household:family,workplaceOnly:false,manifests:[]},buildingPlanSignature(legacy));
  const loaded=blueprintForPlot({...base,householdLayoutRecipe:'household-demand-v1',retainedSource:{worldSeed:42,burgId:702,source}},seed);
  expect(JSON.stringify(loaded)).toBe(snapshot);
  const fresh=blueprintForPlot({...base,householdLayoutRecipe:'household-demand-v1'},seed);
  expect(ruralFamilyMissingBeds(fresh)).toBe(0);expect(householdLivingGeometryIssues(fresh)).toEqual([]);
 });
 it('refuses an undersized family lot rather than claiming the missing beds fit',()=>{
  expect(()=>generateBuilding({...input(1,15),householdLayoutRecipe:'household-demand-v1'})).toThrow(/household demand.*fit/i);
 });
 it('keeps legacy plans and their memo identity unchanged across a new-recipe attempt',()=>{
  const before=generateBuilding(input(5,15)),snapshot=JSON.stringify(before);
  expect(()=>generateBuilding({...input(5,15),householdLayoutRecipe:'household-demand-v1'})).toThrow();
  expect(generateBuilding(input(5,15))).toBe(before);expect(JSON.stringify(before)).toBe(snapshot);
 });
 it('requires an explicit resident household and allocated site bounds',()=>{
  expect(()=>generateBuilding({...input(),household:undefined,householdLayoutRecipe:'household-demand-v1'})).toThrow(/resident household and lot/i);
  expect(()=>generateBuilding({...input(),maxWidthFt:undefined,householdLayoutRecipe:'household-demand-v1'})).toThrow(/resident household and lot/i);
  expect(()=>generateBuilding({...input(),household:{...household,residential:false},householdLayoutRecipe:'household-demand-v1'})).toThrow(/resident household and lot/i);
 });
});

