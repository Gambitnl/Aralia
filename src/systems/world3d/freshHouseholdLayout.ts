/** Prepare one complete NEW surface-household layout in a CPU worker.
 * World, explicit initial land policy and physical routes succeed together;
 * refusal publishes no partial world. This is proposed source data only.
 * Household authentication, indoor permissions, source adoption and ordinary
 * operated doors remain with their existing gameplay owners. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 03:07:05
 * Dependents: components/World3D/prepareFreshHouseholdWorld.ts, components/World3D/worldGenWorker.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {prepareFreshHouseholdWorld,type FreshHouseholdWorldInput} from './freshHouseholdWorld';
import {proposeHouseholdApproachLand,type HouseholdApproachLandPolicy,type ProposedHouseholdLand} from '../worldforge/town/householdApproachLand';
import {proposeGroundHouseholdApproaches,type GroundHouseholdApproachRequest} from './householdGroundApproaches';
import {isValidGroundBodyFootprint} from './groundBuildingMotion';
import {siteDoorKey} from '../worldforge/bridge/sitePartTransform';
import type {HouseholdSiteApproaches} from '../worldforge/town/householdSiteApproaches';
export type FreshHouseholdLayoutStage='world'|'land'|'approaches';
export interface FreshHouseholdLayoutInput {
 spatialModel:'surface-ward';
 world:FreshHouseholdWorldInput;
 landPolicy:HouseholdApproachLandPolicy;
 clearanceBody:GroundHouseholdApproachRequest['body'];
 widthFt:number;
 /** A layout-study leaf assumption is explicit, never applied to a live game. */
 entryState:'closed'|'layout-study-open-entries';
 maxApproachChecks?:number;maxExpanded?:number;maxPhysicalChecks?:number;
}
type World=Extract<ReturnType<typeof prepareFreshHouseholdWorld>,{status:'prepared'}>;
export type FreshHouseholdLayoutResult=
 |{status:'prepared';kind:'fresh-household-layout-v1';candidate:World;land:ProposedHouseholdLand;
   approaches:Extract<HouseholdSiteApproaches,{status:'proposal'}>;physicalChecks:number;
   clearanceBody:FreshHouseholdLayoutInput['clearanceBody'];entryState:FreshHouseholdLayoutInput['entryState'];
   assumedOpenDoorKeys:string[]}
 |{status:'refused';phase:'input'|'world'|'land'|'approaches';reason:string;unplacedPlotIds?:number[]};

export function prepareFreshHouseholdLayout(input:FreshHouseholdLayoutInput,
 onStage?:(stage:FreshHouseholdLayoutStage)=>void):FreshHouseholdLayoutResult{
 const refuse=(phase:Extract<FreshHouseholdLayoutResult,{status:'refused'}>['phase'],reason:string,
  unplacedPlotIds?:number[]):FreshHouseholdLayoutResult=>({status:'refused',phase,reason,
   ...(unplacedPlotIds?{unplacedPlotIds}: {})});
 if(!input||input.spatialModel!=='surface-ward')return refuse('input','unsupported-spatial-model');
 if(!input.landPolicy||input.landPolicy.unassignedWardLand!=='town-commons'
  ||!Array.isArray(input.landPolicy.publicStreetIds)||!input.landPolicy.publicStreetIds.length)
  return refuse('input','explicit-land-policy-required');
 const body=input.clearanceBody;
 if(!body||!body.sourceKey?.trim()||!Number.isFinite(body.heightM)||body.heightM<=0
  ||!isValidGroundBodyFootprint(body.footprint)||body.footprint.yawRad!==0
  ||!Number.isFinite(input.widthFt)||input.widthFt<=0)return refuse('input','invalid-clearance-body');
 if(input.entryState!=='closed'&&input.entryState!=='layout-study-open-entries')
  return refuse('input','explicit-entry-state-required');
 onStage?.('world');
 const made=prepareFreshHouseholdWorld(input.world);
 if(made.status!=='prepared')return refuse('world',made.reason,made.district.unplacedPlotIds);
 onStage?.('land');
 const proposed=proposeHouseholdApproachLand(made.district,input.landPolicy);
 if(proposed.status!=='proposal')return refuse('land',proposed.reason);
 onStage?.('approaches');
 const assumedOpenDoorKeys:string[]=[];
 if(input.entryState==='layout-study-open-entries'){
  for(const assignment of made.district.allocation.assignments){
   const building=made.world.buildings.find(b=>b.id===`wf-plot-${input.world.burgId}-${assignment.plotId}`),
    floor=assignment.fit.plan.floors.find(f=>f.level===0),index=floor?.doors.findIndex(d=>d.isEntry)??-1,
    part=building?.parts.find(p=>p.door?.level===0&&p.door.index===index);
   if(!building||index<0||!part)return refuse('approaches','missing-entry-leaf');
   assumedOpenDoorKeys.push(siteDoorKey(building.id,part));
  }
 }
 const land=proposed.land,result=proposeGroundHouseholdApproaches({input:made.district.input,allocation:made.district.allocation,
  ground:made.world,local:made.local,landBoundary:land.boundary,landRegions:land.planningRegions,
  publicStreetIds:land.policy.publicStreetIds,body, widthFt:input.widthFt,
  openDoors:new Set(assumedOpenDoorKeys),sourceStillCurrent:()=>true,
  ...(input.maxApproachChecks===undefined?{}:{maxChecks:input.maxApproachChecks}),
  ...(input.maxExpanded===undefined?{}:{maxExpanded:input.maxExpanded}),
  ...(input.maxPhysicalChecks===undefined?{}:{maxPhysicalChecks:input.maxPhysicalChecks})});
 // The candidate is private to this synchronous worker job, not a current
 // gameplay source. Abort terminates its worker; no live epoch is fabricated.
 if(result.approaches.status!=='proposal')return refuse('approaches',result.approaches.reason,result.approaches.unplacedPlotIds);
 return {status:'prepared',kind:'fresh-household-layout-v1',candidate:made,land,approaches:result.approaches,
  physicalChecks:result.physicalChecks,clearanceBody:JSON.parse(JSON.stringify(body)),
  entryState:input.entryState,assumedOpenDoorKeys:assumedOpenDoorKeys.sort()};
}
