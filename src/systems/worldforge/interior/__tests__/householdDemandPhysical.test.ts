/** A room-plan aperture can fit a body on paper while its real open leaf
 * still blocks it. Use production parts and the ordinary walking solver on
 * explicitly flat test terrain. This is not native play or door permission. */
import {describe,it,expect} from 'vitest';
import {generateBuilding} from '../generateBuilding';
import type {InteriorPlotInput} from '../generateInterior';
import {rootSeedPath} from '../../seedPath';
import {buildInteriorParts} from '../../bridge/interiorParts';
import {siteDoorKey,siteOrientationFromQuad,sitePartScenePosition} from '../../bridge/sitePartTransform';
import type {GroundWorld} from '../../bridge/groundChunkLoader';
import {groundProposalSupportHeight,resolveGroundWalk,isGroundFootprintSupported} from '../../../world3d/groundBuildingMotion';

describe('fresh household entrance with its physical leaf',()=>{
 for(const angle of [0,.73])it('passes the declared 1.2m body at orientation '+angle,()=>{
  const seed=rootSeedPath(7),household={homeId:'physical-family',wealth:'poor' as const,trade:'farm hand',worksAtHome:false,
   slots:[{tag:'head',role:'head' as const,ageBand:'adult' as const},{tag:'spouse',role:'spouse' as const,ageBand:'adult' as const},
    {tag:'child:0',role:'child' as const,ageBand:'child' as const}]};
  const plan=generateBuilding({buildingId:1,type:'townhouse',seedPath:seed,storeys:1,basement:false,
   maxWidthFt:30,maxDepthFt:30,household,householdLayoutRecipe:'household-demand-v1'});
  const footprint=([[0,0],[30,0],[30,30],[0,30]] as [number,number][])
   .map(([x,z]):[number,number]=>[80+x*Math.cos(angle)-z*Math.sin(angle),80+x*Math.sin(angle)+z*Math.cos(angle)]);
  const input:InteriorPlotInput={id:1,footprint,role:'house',buildingType:'townhouse',storeys:1,household,householdLayoutRecipe:'household-demand-v1'};
  const cornersM=footprint.map(([x,z])=>({x:x*.3048,z:z*.3048}));
  const parts=buildInteriorParts(input,seed,3,[],plan),entryIndex=plan.floors[0].doors.findIndex(d=>d.isEntry);
  const leaf=parts.find(p=>p.door?.level===0&&p.door.index===entryIndex)!;
  const building={id:'family',xM:(cornersM[0].x+cornersM[2].x)/2,zM:(cornersM[0].z+cornersM[2].z)/2,
   cornersM,parts,heightM:3,wallWidthM:plan.widthFt*.3048,wallDepthM:plan.depthFt*.3048,role:'house'};
  const ground={cols:64,rows:64,heights:new Float32Array(4096),buildings:[building],props:[]} as unknown as GroundWorld;
  const orientation=siteOrientationFromQuad(cornersM),frame={...orientation,groupX:building.xM,groupZ:building.zM,surfaceY:0};
  const at=(part:typeof leaf)=>{const p=sitePartScenePosition(part,frame);return {xM:p.x,zM:p.z};};
  const door=at(leaf),outside=at({...leaf,z:leaf.z-1.524}),open=new Set([siteDoorKey(building.id,leaf)]),closed=new Set<string>();
  const body={minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:orientation.rotationY};
  const from={...outside,yM:groundProposalSupportHeight(ground,{...outside,yM:0},open)!};
  const before=JSON.stringify({plan,parts}),closedResult=resolveGroundWalk(ground,from,door,closed,undefined,1.8,.6,body);
  expect(closedResult.blocked).toBe(true);
  const entered=resolveGroundWalk(ground,from,door,open,undefined,1.8,.6,body);
  expect(entered.blocked).toBe(false);
  expect(Math.hypot(entered.xM-door.xM,entered.zM-door.zM)).toBeLessThan(.001);
  expect(isGroundFootprintSupported(ground,entered,body,open)).toBe(true);
  const exited=resolveGroundWalk(ground,entered,outside,open,undefined,1.8,.6,body);
  expect(exited.blocked).toBe(false);
  expect(Math.hypot(exited.xM-outside.xM,exited.zM-outside.zM)).toBeLessThan(.001);
  expect(JSON.stringify({plan,parts})).toBe(before);expect(closed.size).toBe(0);expect(open.size).toBe(1);
 });
});
