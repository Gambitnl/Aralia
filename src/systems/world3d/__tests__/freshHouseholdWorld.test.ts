/** Qualification uses ordinary physical production and a detached fresh
 * source. No saved campaign, renderer, teleported player or fake observation. */
import {beforeAll,describe,it,expect} from 'vitest';
import {prepareFreshHouseholdWorld} from '../freshHouseholdWorld';
import {makeGroundWorld} from '../../worldforge/bridge/groundChunkLoader';
import {getBridgeAtlas,getWorldforgeLocalForCell} from '../../worldforge/bridge/legacySubmapBridge';
import {siteDoorKey,siteOrientationFromQuad,sitePartScenePosition} from '../../worldforge/bridge/sitePartTransform';
import {blueprintSiteOrigin} from '../../worldforge/interior/blueprintTypes';
import {groundSurfaceYM} from '../groundSurfaceYM';
import {groundProposalSupportHeight,resolveGroundWalk} from '../groundBuildingMotion';

describe('fresh household physical preparation',()=>{
 let result:ReturnType<typeof prepareFreshHouseholdWorld>;
 beforeAll(()=>{result=prepareFreshHouseholdWorld({worldSeed:20261108,burgId:856,wardIndex:1,
  sourceKey:'physical-fixture:Loueiras:ward1',terrainRevision:2,frontSetbackFt:5,unusedCandidates:'withdraw'});},120000); // full fresh-world preparation; exceeded 60s hook cap on loaded CI (run 49675936523)
 it('builds every complete fitted home through ordinary terrain, interior and resident production',()=>{
  expect(result.status).toBe('prepared');if(result.status!=='prepared')throw Error(JSON.stringify(result));
  expect(result.local.townPlan).toEqual(result.prepared.content.adapted.plan);
  const plan=result.world.townPlans?.find(t=>t.burgId===856)?.plan;
  for(const expected of result.prepared.plans){
   expect(plan?.plots.find(p=>p.id===expected.plotId)?.householdLayoutRecipe).toBe('household-demand-v1');
   const building=result.world.buildings.find(b=>b.id===`wf-plot-856-${expected.plotId}`);
   expect(building?.blueprintSignature).toBe(expected.planSignature);
   expect(building?.parts.length).toBeGreaterThan(0);
  }
  expect('observedAt' in result.prepared).toBe(false);
 });
 it('rejects saved household or building state rather than replacing an established source',()=>{
  if(result.status!=='prepared')throw Error('No prepared world');
  const prepared=result;
  for(const saved of [{townLife:{856:{}}},{buildingSources:{856:{}}},{buildingEventLogs:{856:{}}},{deltas:[{}]}]){
   const before=JSON.stringify(saved);
   expect(()=>makeGroundWorld(prepared.local,20261108,prepared.region,{...saved,preparedHouseholdTown:prepared.prepared} as Parameters<typeof makeGroundWorld>[3]))
    .toThrow('cannot replace retained world state');
   expect(JSON.stringify(saved)).toBe(before);
  }
 });
 it('uses the actual closed/open leaves and terrain support for a 1.2 m square doorway passage',()=>{
  if(result.status!=='prepared')throw Error('No prepared world');
  // A measured-size fixture exercises real generated geometry. It is not a
  // current player model, a live door operation or a private-entry permission.
  for(const a of result.district.allocation.assignments){
   const b=result.world.buildings.find(b=>b.id===`wf-plot-856-${a.plotId}`)!;
   const plan=a.fit.plan,front=plan.frontage!,origin=blueprintSiteOrigin(plan);
   const entryIndex=plan.floors.find(f=>f.level===0)!.doors.findIndex(d=>d.isEntry);
   const leaf=b.parts.find(p=>p.door?.level===0&&p.door.index===entryIndex)!;
   const frame={...siteOrientationFromQuad(b.cornersM),groupX:b.xM,groupZ:b.zM,surfaceY:0};
   const at=(depth:number)=>{const p=sitePartScenePosition({x:(front.entryX-origin.x)*.3048,
    z:(front.entryY+depth-origin.y)*.3048,h:0},frame);return {xM:p.x,zM:p.z};};
   const inside=at(1/.3048),outside=at(-1/.3048),open=new Set([siteDoorKey(b.id,leaf)]);
   const y=groundProposalSupportHeight(result.world,{...inside,yM:groundSurfaceYM(result.world,inside.xM,inside.zM)},open);
   expect(y).not.toBeNull();if(y===null)throw Error('Missing actual entry support');
   const body={minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:frame.rotationY};
   const closed=resolveGroundWalk(result.world,{...inside,yM:y},outside,new Set(),undefined,2,Math.SQRT2*.6,body);
   const passed=resolveGroundWalk(result.world,{...inside,yM:y},outside,open,undefined,2,Math.SQRT2*.6,body);
   expect(closed.blocked).toBe(true);expect(passed.blocked).toBe(false);
   expect(Math.hypot(passed.xM-outside.xM,passed.zM-outside.zM)).toBeLessThan(.001);
  }
 });
 it('leaves the cached normal Local source unchanged',()=>{
  if(result.status!=='prepared')throw Error('No prepared world');
  const burg=getBridgeAtlas(20261108).pack.burgs![856];
  const cached=getWorldforgeLocalForCell(20261108,burg.cell,{terrainRevision:2,centerPx:[burg.x,burg.y]});
  expect(cached.local.townPlan?.plots.every(p=>p.householdLayoutRecipe===undefined)).toBe(true);
  expect(cached.local).not.toBe(result.local);
 });
});
