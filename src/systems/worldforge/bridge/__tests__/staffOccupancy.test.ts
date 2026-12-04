/** Employment must lead to a real station of the same resident, preserve home
 * life and keeper ownership, and refuse unsupported capacity rather than stack.
 */
import {describe,it,expect} from 'vitest';
import {staffOccupancyBuildings} from '../staffOccupancy';
import {occupantLocationAt} from '../../roster/occupantSchedule';
import type {BlueprintPlan} from '../../interior/blueprintTypes';
import type {TownRoster,Occupant} from '../../roster/types';
import type {GroundWorld} from '../groundChunkLoader';

type Building=GroundWorld['buildings'][number];
function fixture(){
 const plan={widthFt:30,depthFt:20,stairs:[],floors:[{level:0,
  rooms:[{id:1,purpose:'kitchen',area:600,anchor:{cx:3,cy:2},cells:Array.from({length:24},(_,i)=>({cx:i%6,cy:Math.floor(i/6)}))}],
  furnishings:[{kind:'table',roomId:1,x:15,y:5,rotation:0},{kind:'shelf',roomId:1,x:24,y:5,rotation:0}],
  doors:[{a:-1,b:1,x:15,y:20,axis:'x',isEntry:true,openDir:{nx:0,ny:-1},swingInto:1}]}]} as unknown as BlueprintPlan;
 const worker={id:31,name:'Edmund Stonewright',householdMemberId:'b26:head',homePlotId:26,ageBand:'adult',occupation:'resident',employment:{plotId:11,role:'staff'}} as Occupant;
 const body={sourceRecipe:'original'};
 const homePacket={burgId:677,id:31,name:worker.name,householdMemberId:worker.householdMemberId,ageBand:'adult',body,
  stationsByHour:Array.from({length:24},(_,h)=>({xFt:5,yFt:5,level:0,activity:h<7?'sleeping':'meal'})),
  privateDoorAccess:{profile:'private-room-leaves-v1',memberId:worker.householdMemberId,doors:[]}} as unknown as NonNullable<Building['occupants']>[number];
 const b=(id:number)=>({id:`wf-plot-677-${id}`,xM:id,zM:0,heightM:3,role:'house',wallWidthM:9.144,wallDepthM:6.096,cornersM:[],parts:[{x:0,z:0,w:1,d:.1,h:2,colorHex:'#654',door:{id:'entry',level:0,index:0,axis:'x',swingX:0,swingZ:1}}]}) as Building;
 const home={...b(26),occupants:[homePacket]},work={...b(11),role:'inn'},unrelated=b(99);
 return {plan,worker,roster:{burgId:677,occupants:[worker]} as TownRoster,buildings:[home,work,unrelated],body,homePacket};
}
describe('staff physical workplace destinations',()=>{
 it('reuses source person/body, keeps off-duty home life and never grants keeper ownership',()=>{
  const f=fixture(),before=JSON.stringify(f),out=staffOccupancyBuildings(677,f.roster,f.buildings,new Map([[11,f.plan]]));
  const work=out[1].occupants!.find(o=>o.id===31)!;
  expect(work).toMatchObject({id:31,name:f.worker.name,householdMemberId:'b26:head'});
  expect(work.body).toBe(f.body);expect(work.privateDoorAccess).toBeUndefined();
  for(let h=0;h<24;h++){
   const duty=occupantLocationAt(f.worker,h).activity==='working';
   expect(work.stationsByHour[h]!==null).toBe(duty);
   expect(out[0].occupants![0].stationsByHour[h]).toBe(duty?null:f.homePacket.stationsByHour[h]);
  }
  expect(work.stationsByHour[9]?.pose?.use?.kind).toBe('table');
  expect(out[2]).toBe(f.buildings[2]);expect(out[1].parts).toBe(f.buildings[1].parts);
  expect(f.worker.workPlotId).toBeUndefined();expect(JSON.stringify(f)).toBe(before);
 });
 it('keeps simultaneous staff at different real pieces and reserves the keeper place',()=>{
  const f=fixture(),second={...f.worker,id:32,name:'Katla Ironstead',homePlotId:27,householdMemberId:'b27:head'};
  const secondHome={...f.buildings[0],id:'wf-plot-677-27',occupants:[{...f.homePacket,id:32,name:second.name,householdMemberId:second.householdMemberId}]};
  f.roster.occupants.push(second);f.buildings.push(secondHome);
  const keeper={...f.homePacket,id:3,name:'Keeper',householdMemberId:'b4:head',stationsByHour:Array.from({length:24},()=>({xFt:7,yFt:10,level:0,activity:'work' as const}))};
  f.buildings[1].occupants=[keeper];
  const out=staffOccupancyBuildings(677,f.roster,f.buildings,new Map([[11,f.plan]]));
  expect(out[1].occupants![0]).toBe(keeper);
  const [a,b]=out[1].occupants!.slice(1).map(o=>o.stationsByHour[9]!);
  expect(a.pose?.use?.kind).toBe('table');expect(b.pose?.use?.kind).toBe('shelf');
  expect(Math.hypot(a.xFt-b.xFt,a.yFt-b.yFt)).toBeGreaterThanOrEqual(2.5);
  for(const s of [a,b])expect(Math.hypot(s.xFt-7,s.yFt-10)).toBeGreaterThanOrEqual(2.5);
 });
 it.each(['child','retired','elder','proprietor','keeper','missing-member','wrong-name','no-entry','private','no-piece','packed'])(
  'retains the waiting fallback for %s instead of fabricating attendance',issue=>{
   const f=fixture();
   if(issue==='child'||issue==='elder')f.worker.ageBand=issue;
   if(issue==='retired')f.worker.retired=true;
   if(issue==='proprietor')f.worker.employment!.role='proprietor';
   if(issue==='keeper')f.worker.workPlotId=11;
   if(issue==='missing-member')delete f.worker.householdMemberId;
   if(issue==='wrong-name')f.buildings[0].occupants![0]={...f.homePacket,name:'Someone else'};
   if(issue==='no-entry')f.plan.floors[0].doors=[];
   if(issue==='private')f.plan.floors[0].rooms[0].purpose='bedroom';
   if(issue==='no-piece')f.plan.floors[0].furnishings=[];
   if(issue==='packed')f.plan.floors[0].rooms[0].cells=[];
   const before=JSON.stringify(f);
   expect(staffOccupancyBuildings(677,f.roster,f.buildings,new Map([[11,f.plan]]))).toBe(f.buildings);
   expect(JSON.stringify(f)).toBe(before);
 });
 it('does not double-join an already projected worker or take an occupied piece',()=>{
  const f=fixture(),plans=new Map([[11,f.plan]]),out=staffOccupancyBuildings(677,f.roster,f.buildings,plans);
  expect(staffOccupancyBuildings(677,f.roster,out,plans)).toBe(out);
  const occupied={...f.homePacket,id:3,householdMemberId:'b4:head',stationsByHour:Array.from({length:24},()=>({xFt:14,yFt:8,level:0,activity:'work' as const,pose:{pose:'work-at' as const,use:{kind:'table',xFt:15,yFt:5,rotation:0 as const}}}))};
  f.buildings[1].occupants=[occupied];
  expect(staffOccupancyBuildings(677,f.roster,f.buildings,plans)[1].occupants![1].stationsByHour[9]?.pose?.use?.kind).toBe('shelf');
 });
});
