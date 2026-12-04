/** Reproduce a front-wall stair contact with actual furnished parts and the
 * ordinary walking solver. The explicit construction recipe moves the shaft;
 * it cannot shrink the body, walls, household or established source to pass.
 * Flat fixture terrain is not native gameplay or a real cellar excavation. */
import {describe,it,expect} from 'vitest';
import {generateBuilding,HouseholdDemandRefusal} from '../generateBuilding';
import {rootSeedPath} from '../../seedPath';
import type {HouseholdBrief} from '../blueprintTypes';
import {blueprintSiteOrigin} from '../blueprintTypes';
import {buildInteriorParts} from '../../bridge/interiorParts';
import {siteDoorKey,siteOrientationFromQuad,sitePartScenePosition} from '../../bridge/sitePartTransform';
import type {GroundWorld} from '../../bridge/groundChunkLoader';
import {resolveGroundWalk} from '../../../world3d/groundBuildingMotion';
import {createExcavatedWalkingSurfaces} from '../../../world3d/excavatedWalkingSurfaces';
import {Material,VoxelVolume} from '../../terrain/voxelVolume';
import type {ExcavatedVolumeCandidate} from '../../town/excavateSettlementVolume';
import {ruralFamilyMissingBeds} from '../ruralFamilyLayout';
import {householdLivingGeometryIssues} from '../householdLivingPlan';
import {buildingPlanSignature} from '../buildingSource';

const family:HouseholdBrief={homeId:'stair-family',wealth:'wealthy',trade:'inn servant',worksAtHome:false,
 slots:[{tag:'head',role:'head',ageBand:'adult'},{tag:'spouse',role:'spouse',ageBand:'adult'},
 {tag:'child:0',role:'child',ageBand:'adult'},{tag:'child:1',role:'child',ageBand:'child'},
 {tag:'servant:0',role:'servant',ageBand:'adult'},{tag:'servant:1',role:'servant',ageBand:'adult'},
 {tag:'lodger:0',role:'lodger',ageBand:'adult'},{tag:'lodger:1',role:'lodger',ageBand:'adult'}],
 bedroomGroups:[['head','spouse'],['servant:0','lodger:0'],['servant:1','lodger:1'],['child:0'],['child:1']]};
const input=(recipe:'household-demand-v1'|'household-demand-v2',basement:boolean)=>({
 buildingId:6,type:'cottage' as const,seedPath:rootSeedPath(7),storeys:2,basement,maxWidthFt:40,maxDepthFt:40,
 household:family,householdLayoutRecipe:recipe,style:{cultureType:'Generic',climate:'marsh' as const,
 wealth:'wealthy' as const,ageBand:'new' as const,architecture:{settlementKey:'fixture',districtKey:'fixture',buildingKey:'fixture'}}});

function climb(recipe:'household-demand-v1'|'household-demand-v2',basement:boolean,angle:number,
 options:{storeys?:number;widthFt?:number;depthFt?:number;fromLevel?:number;cellarFixture?:boolean;returnTrip?:boolean}={}){
 const storeys=options.storeys??2,width=options.widthFt??40,depth=options.depthFt??40,fromLevel=options.fromLevel??0;
 const request={...input(recipe,basement),storeys,maxWidthFt:width,maxDepthFt:depth},plan=generateBuilding(request),origin=blueprintSiteOrigin(plan);
 const footprint=([[0,0],[width,0],[width,depth],[0,depth]] as [number,number][]).map(([x,z]):[number,number]=>
  [80+x*Math.cos(angle)-z*Math.sin(angle),80+x*Math.sin(angle)+z*Math.cos(angle)]);
 const plot={id:6,footprint,role:'house',storeys,buildingType:'cottage' as const,household:family,householdLayoutRecipe:recipe,style:request.style};
 const parts=buildInteriorParts(plot,rootSeedPath(7),storeys*3.048,[],plan),cornersM=footprint.map(([x,z])=>({x:x*.3048,z:z*.3048}));
 const b={id:'family',xM:(cornersM[0].x+cornersM[2].x)/2,zM:(cornersM[0].z+cornersM[2].z)/2,
  cornersM,parts,heightM:storeys*3.048,wallWidthM:plan.widthFt*.3048,wallDepthM:plan.depthFt*.3048,role:'house'};
 const ground={cols:64,rows:64,heights:new Float32Array(4096),buildings:[b],props:[]} as unknown as GroundWorld;
 // Use the real excavation walking owner around an authored structural
 // fixture. Its synthetic matched key is not a mounted renderer receipt.
 // Keep the heightfield datum at zero so the building foundation stays put.
 const volume=options.cellarFixture?new VoxelVolume(64):undefined;
 if(volume)for(let z=0;z<64;z++)for(let x=0;x<64;x++)volume.set(x,0,z,Material.Granite);
 const candidate=volume?{kind:'excavated-cavity-candidate-v1',sourceKey:'cellar-structure-fixture',sourceRevision:'1',
  candidateKey:buildingPlanSignature(plan)+':'+angle,volume,originM:[0,-4.048,0] as const,cellM:1} as ExcavatedVolumeCandidate:undefined;
 const surfaces=candidate?createExcavatedWalkingSurfaces(candidate,()=>candidate.candidateKey):undefined;
 const volumeBefore=volume?.snapshot();
 const frame={...siteOrientationFromQuad(cornersM),groupX:b.xM,groupZ:b.zM,surfaceY:0};
 const at=(x:number,z:number,yM:number)=>{const p=sitePartScenePosition({x:(x-origin.x)*.3048,z:(z-origin.y)*.3048,h:0},frame);return{xM:p.x,zM:p.z,yM};};
 const entryIndex=plan.floors.find(f=>f.level===0)!.doors.findIndex(d=>d.isEntry);
 const open=new Set(parts.filter(p=>p.door&&p.door.privateRoomId===undefined&&!(p.door.level===0&&p.door.index===entryIndex)).map(p=>siteDoorKey(b.id,p)));
 const stair=plan.stairs.find(s=>s.fromLevel===fromLevel)!.layout!;
 const xy=(run:number,across:number)=>({x:stair.origin.x+stair.runDir.dx*run+stair.acrossDir.dx*across,
  z:stair.origin.y+stair.runDir.dy*run+stair.acrossDir.dy*across});
 const points=[xy(-2.5,2.5),xy(stair.flightRunFt+stair.landingDepthFt/2,2.5),
  xy(stair.flightRunFt+stair.landingDepthFt/2,7.5),xy(-2.5,7.5)];
 const tops=[...new Set(parts.filter(p=>p.walkSurface==='floor').map(p=>(p.baseY??0)+p.h))].sort((a,b)=>a-b);
 // Begin just inside the real entry, with its leaf closed after entry.
 // The path includes the shared approach, both flights and the turn landing.
 const levels=plan.floors.map(f=>f.level).sort((a,b)=>a-b),lowerY=tops[levels.indexOf(fromLevel)];
 let pose=fromLevel===0?at(plan.frontage!.entryX,plan.frontage!.entryY+1/.3048,lowerY):at(points[0].x,points[0].z,lowerY),blocked=false;
 const before=JSON.stringify({family,plan,parts}),body={minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:frame.rotationY};
 const route=options.returnTrip?[...points,...points.slice(0,-1).reverse()]:points;
 for(const p of route){
  const target=at(p.x,p.z,pose.yM),from={...pose},n=Math.ceil(Math.hypot(target.xM-from.xM,target.zM-from.zM)/.04);
  for(let k=1;k<=n;k++){
   const q={xM:from.xM+(target.xM-from.xM)*k/n,zM:from.zM+(target.zM-from.zM)*k/n};
   const moved=resolveGroundWalk(ground,pose,q,open,surfaces,2,Math.SQRT2*.6,body);
   if(moved.blocked||Math.hypot(moved.xM-q.xM,moved.zM-q.zM)>.001){blocked=true;break;}
   pose={xM:moved.xM,zM:moved.zM,yM:moved.yM};
  }if(blocked)break;
 }
 expect(JSON.stringify({family,plan,parts})).toBe(before);
 expect(volume?.snapshot()).toEqual(volumeBefore);
 return{blocked,pose,upperY:tops[levels.indexOf(fromLevel+1)],lowerY,plan,parts};
}
describe('explicit fresh construction stair setback',()=>{
 for(const [widthFt,depthFt] of [[60,80],[100,50]])for(const angle of [0,.73])
  it('makes a single-floor cellar round trip in an isolated geometry fixture '+widthFt+'/'+depthFt+' at '+angle,()=>{
   // A synthetic cavity uses the existing volume walking owner to isolate
   // furnished shaft/portal geometry. This is not a production terrain cut,
   // geology survey or native mounted-source admission.
   const next=climb('household-demand-v2',true,angle,{storeys:1,widthFt,depthFt,
    fromLevel:-1,cellarFixture:true,returnTrip:true});
   expect(next.blocked).toBe(false);expect(next.pose.yM).toBeCloseTo(next.lowerY,6);
   expect(next.plan.floors.map(f=>f.level)).toEqual([-1,0]);
   expect(next.plan.household).toEqual(family);
   expect(ruralFamilyMissingBeds(next.plan)).toBe(0);expect(householdLivingGeometryIssues(next.plan)).toEqual([]);
   expect(next.plan.floors.flatMap(f=>f.rooms.filter(r=>r.forSlot).flatMap(r=>r.forSlot!.split(','))).sort())
    .toEqual(family.slots.map(s=>s.tag).sort());
  });
 it('keeps a modest one-floor house without inventing a stair or widening its lot',()=>{
  const small:HouseholdBrief={...family,wealth:'poor',trade:'farm hand',slots:[...family.slots.slice(0,2),family.slots[3]],
   bedroomGroups:[['head','spouse'],['child:1']]};
  const request={...input('household-demand-v1',false),storeys:1,maxWidthFt:25,maxDepthFt:40,
   household:small,style:{...input('household-demand-v1',false).style,wealth:'poor' as const}};
  const old=generateBuilding(request),next=generateBuilding({...request,householdLayoutRecipe:'household-demand-v2'});
  expect(next).toEqual(old);expect(next.stairs).toEqual([]);expect(next.widthFt).toBe(25);
  expect(next.floors.map(f=>f.level)).toEqual([0]);expect(ruralFamilyMissingBeds(next)).toBe(0);
 });
 for(const angle of [0,.73])for(const basement of [false,true])it('climbs real furnished stairs, angle '+angle+', cellar '+basement,()=>{
  const old=climb('household-demand-v1',basement,angle),next=climb('household-demand-v2',basement,angle);
  expect(old.blocked).toBe(true);
  expect(next.blocked).toBe(false);expect(next.pose.yM).toBeCloseTo(next.upperY,6);
  expect(next.plan.floors.map(f=>f.level)).toEqual(old.plan.floors.map(f=>f.level));
  expect(next.plan.household).toEqual(old.plan.household);
  expect(ruralFamilyMissingBeds(next.plan)).toBe(0);expect(householdLivingGeometryIssues(next.plan)).toEqual([]);
  expect(next.plan.floors.flatMap(f=>f.rooms.filter(r=>r.forSlot).map(r=>r.forSlot)).sort())
   .toEqual(old.plan.floors.flatMap(f=>f.rooms.filter(r=>r.forSlot).map(r=>r.forSlot)).sort());
  // Walls retain their physical depth; the source plan makes room around them.
  expect(next.parts.filter(p=>!p.door&&p.d===.38).length).toBeGreaterThan(0);
  expect(buildingPlanSignature(generateBuilding(input('household-demand-v1',basement)))).toBe(buildingPlanSignature(old.plan));
 });
 it('refuses unsupported narrow multi-floor topology without changing v1',()=>{
  for(const override of [{maxWidthFt:25}]){
   expect(()=>generateBuilding({...input('household-demand-v2',false),...override})).toThrow(HouseholdDemandRefusal);
  }
 });
});
