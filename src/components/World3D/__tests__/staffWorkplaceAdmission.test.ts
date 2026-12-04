/** Controlled worker worlds test the actual hash/projection/reducer boundary.
 * They prove retained identity/feet and refusal, not a played shift or passage.
 */
import {afterEach,describe,it,expect,vi} from 'vitest';
import React from 'react';
import {fireEvent,render} from '@testing-library/react';
import {webcrypto} from 'node:crypto';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types/core';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {BlueprintPlan} from '@/systems/worldforge/interior/blueprintTypes';
import type {TownRoster,Occupant} from '@/systems/worldforge/roster/types';
import {staffOccupancyBuildings} from '@/systems/worldforge/bridge/staffOccupancy';
import {admitResidentPhysicalState,readResidentPhysicalState,transitionResidentPhysicalSource,type ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {townReducer} from '@/state/reducers/townReducer';
import {residentGroundSignature} from '../residentWorldOwner';
import {prepareStaffWorkplaces,admitStaffWorkplaces,type PreparedStaffWorkplaces} from '../staffWorkplaceAdmission';
import type {WorldGenRequest} from '../worldGenCore';

afterEach(()=>vi.unstubAllGlobals());
async function fixture(){
 vi.stubGlobal('crypto',webcrypto);
 const plan={widthFt:30,depthFt:20,stairs:[],floors:[{level:0,rooms:[{id:1,purpose:'kitchen',area:600,anchor:{cx:3,cy:2},cells:Array.from({length:24},(_,i)=>({cx:i%6,cy:Math.floor(i/6)}))}],
  furnishings:[{kind:'table',roomId:1,x:15,y:5,rotation:0}],doors:[{a:-1,b:1,x:15,y:20,axis:'x',isEntry:true,openDir:{nx:0,ny:-1},swingInto:1}]}]} as unknown as BlueprintPlan;
 const person={id:31,name:'Edmund Stonewright',householdMemberId:'b26:head',homePlotId:26,ageBand:'adult',occupation:'resident',employment:{plotId:11,role:'staff'}} as Occupant;
 const body={sourceRecipe:'unchanged-test-body'};
 // Anatomy is an opaque source recipe here; the separate body tests and live
 // actor own its measured envelope. Admission must preserve these bytes.
 const homePacket={burgId:677,id:31,name:person.name,householdMemberId:person.householdMemberId,ageBand:'adult',race:'Elf',body,
  stationsByHour:Array.from({length:24},(_,h)=>h>=8&&h<18&&h!==13?null:{xFt:5,yFt:5,level:0,activity:h<7?'sleeping':'meal'}),
  privateDoorAccess:{profile:'private-room-leaves-v1',memberId:person.householdMemberId,doors:[]}} as unknown as NonNullable<GroundWorld['buildings'][number]['occupants']>[number];
 const building=(id:number,xM:number)=>({id:`wf-plot-677-${id}`,xM,zM:30,heightM:3,role:'inn',wallWidthM:9.144,wallDepthM:6.096,cornersM:[],parts:[
  {x:0,z:0,w:9.144,d:6.096,h:.1,colorHex:'#654',walkSurface:'floor'},
  {x:0,z:-1.524,w:2,d:1,h:1,colorHex:'#654',furnishing:{level:0,roomId:1,index:0,kind:'table'}},
  {x:0,z:3.048,w:1,d:.1,h:2,colorHex:'#654',door:{id:'entry',level:0,index:0,axis:'x',swingX:0,swingZ:1}}]}) as GroundWorld['buildings'][number];
 const roster={burgId:677,occupants:[person]} as TownRoster;
 const before={cols:2,rows:2,heights:[0,0,0,0],biomeIds:['plains','plains','plains','plains'],artifactSeedPath:'wf:17/cell:4529/local:source',
  boundsFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,features:[],props:[],rosters:[roster],buildings:[{...building(26,10),occupants:[homePacket]},building(11,30)]} as unknown as GroundWorld;
 const after={...before,buildings:staffOccupancyBuildings(677,roster,before.buildings,new Map([[11,plan]]))};
 const frame={version:1 as const,worldSeed:17,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,artifactSeedPath:before.artifactSeedPath!,originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,layouts:{677:2 as const}};
 const signature=await residentGroundSignature(before,frame),{layouts,...base}=frame,source={...base,burgId:677,layoutRevision:2 as const,signature};
 let state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,worldforgeTerrainRevision:2,gameTime:new Date('0351-01-01T08:48:21.000Z'),
  party:[createMockPlayerCharacter({id:'hero'})],playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:5,yM:0,zM:5},gold:9,
  townSim:{677:{burgId:677,layoutRevision:2,villagers:{31:{occupantId:31,name:person.name,householdMemberId:person.householdMemberId,race:'Elf',homePlotId:26,bornDay:-30*365}},
    chronicle:{events:[]},lastSimDay:0,nextVillagerId:32,prosperity:0} as never}});
 const batch:ResidentPhysicalBatch={burgId:677,source,expectedRevision:0,observedAt:new Date(state.gameTime).toISOString(),positions:[{occupantId:31,memberId:'b26:head',xM:20,yM:0,zM:20,yawRad:1,observedAt:new Date(state.gameTime).toISOString(),streetRoute:{sourceKey:'original-complete-route',nextWaypointIndex:27},blocked:false}]};
 const initial=admitResidentPhysicalState(state,batch);if(initial.kind!=='accepted')throw Error('Fixture initial source refused');state={...state,...initial.patch};
 const request={wfSeed:17,entryCellId:4529,hour:8,terrainRevision:2} as WorldGenRequest;
 const input={state,ground:before,frame,sourceSignature:signature,request};
 const sample={ground:before,batches:[{...batch,expectedRevision:1}]};
 const generate=vi.fn(async(r:WorldGenRequest)=>r.staffOccupancyRevision===1?after:before);
 return {input,state,before,after,frame,source,sample,generate};
}
async function prepared(f:Awaited<ReturnType<typeof fixture>>){const result=await prepareStaffWorkplaces(f.input,{generate:f.generate});if(result.kind!=='ready')throw Error(result.reason);return result;}

describe('retained staff workplace source admission',()=>{
 it('survives actual StrictMode reducer replay without consuming the prepared proof before commit',async()=>{
  const f=await fixture(),proof=await prepared(f),{appReducer}=await import('@/state/appState');
  const action={type:'ADMIT_STAFF_WORKPLACES' as const,payload:{prepared:proof,sample:f.sample}};
  function Harness(){const [state,dispatch]=React.useReducer(appReducer,f.state);
   return React.createElement('button',{onClick:()=>dispatch(action)},String(state.townSim[677].staffOccupancyRevision??'pending'));
  }
  const view=render(React.createElement(React.StrictMode,null,React.createElement(Harness)));
  try{fireEvent.click(view.getByRole('button',{name:'pending'}));
   expect(view.getByRole('button').textContent).toBe('1');
   // Once committed, the revision/context guard still refuses a replay.
   const first=appReducer(f.state,action);
   expect(admitStaffWorkplaces(first,proof,f.sample).kind).toBe('refused');
  }finally{view.unmount();}
 });
 it('passes the real root reducer and checksum save/load while retaining the workplace recipe and source history',async()=>{
  const f=await fixture(),proof=await prepared(f),{appReducer}=await import('@/state/appState');
  const next=appReducer(f.state,{type:'ADMIT_STAFF_WORKPLACES',payload:{prepared:proof,sample:f.sample}});
  expect(next.townSim[677].staffOccupancyRevision).toBe(1);
  const {saveGame,loadGame,refreshSaveSlotIndex}=await import('@/services/saveLoadService');
  const {setIndexedDbAvailable}=await import('@/services/saveLoad/saveLoadHelpers');
  // Disposable jsdom storage, never the campaign's browser/profile.
  localStorage.clear();sessionStorage.clear();setIndexedDbAvailable(false);refreshSaveSlotIndex();
  const slot='staff-workplace-source-transaction';
  expect((await saveGame(next,slot)).success).toBe(true);
  const loaded=await loadGame(slot);expect(loaded.success).toBe(true);
  expect(loaded.data!.townSim[677]).toEqual(next.townSim[677]);
  expect(loaded.data!.playerGroundPos).toEqual(f.state.playerGroundPos);
  expect(readResidentPhysicalState(loaded.data!.townSim[677],next.townSim[677].residentPhysicalState!.source).status).toBe('ready');
 });
 it('atomically retains the revision, exact original feet/routes and old source history through normal reducer and JSON reload',async()=>{
  const f=await fixture(),before=JSON.stringify(f.state),proof=await prepared(f);
  const patch=townReducer(f.state,{type:'ADMIT_STAFF_WORKPLACES',payload:{prepared:proof,sample:f.sample}}),next={...f.state,...patch};
  expect(Object.keys(patch)).toEqual(['townSim']);expect(next.townSim[677].staffOccupancyRevision).toBe(1);
  const old=f.state.townSim[677].residentPhysicalState!,physical=next.townSim[677].residentPhysicalState!;
  expect(physical.source.signature).toBe(proof.targetSignature);expect(physical.sourceTransitions![0].previous).toEqual(old);
  expect(physical.positions['b26:head']).toEqual({...old.positions['b26:head'],observedSourceSignature:f.source.signature});
  expect(physical.positions['b26:head'].streetRoute).toEqual(old.positions['b26:head'].streetRoute);
  const loaded=JSON.parse(JSON.stringify(next));
  expect(readResidentPhysicalState(loaded.townSim[677],physical.source).status).toBe('ready');
  expect(loaded.townSim[677].staffOccupancyRevision).toBe(1);expect(JSON.stringify(f.state)).toBe(before);
  for(const key of ['gold','inventory','party','playerGroundPos','gameTime','worldBusinesses','npcMemory'] as const)expect(next[key]).toBe(f.state[key]);
  expect(admitStaffWorkplaces(next,proof,f.sample).kind).toBe('refused');
 });
 it('captures a newly accepted physical step without advancing the route or restoring earlier feet',async()=>{
  const f=await fixture(),proof=await prepared(f),sample=structuredClone(f.sample);
  sample.ground=f.before;sample.batches[0].positions[0].xM=21;
  const result=admitStaffWorkplaces(f.state,proof,sample);expect(result.kind).toBe('admitted');
  if(result.kind==='admitted'){
   expect(result.patch.townSim![677].residentPhysicalState!.positions['b26:head'].xM).toBe(21);
   expect(result.patch.townSim![677].residentPhysicalState!.positions['b26:head'].streetRoute?.nextWaypointIndex).toBe(27);
  }
 });
 it.each(['geometry','props','roster','body','private','off-shift','no-furniture','no-floor','home-life'])(
  'refuses a worker candidate that changes %s',async issue=>{
   const f=await fixture(),bad=structuredClone(f.after),p=bad.buildings[1].occupants![0];
   if(issue==='geometry')bad.buildings[1].xM++;
   if(issue==='props')bad.props.push({id:'invented'} as never);
   if(issue==='roster')bad.rosters[0].occupants[0].name='Different';
   if(issue==='body')p.name='Different';
   if(issue==='private')p.privateDoorAccess=f.before.buildings[0].occupants![0].privateDoorAccess;
   if(issue==='off-shift'){p.stationsByHour[0]=p.stationsByHour[9];p.interiorOwnedByHour![0]=true;}
   if(issue==='no-furniture')p.stationsByHour[9]!.pose!.faceFt!.xFt=30;
   if(issue==='no-floor'){p.stationsByHour[9]!.xFt=30;p.stationsByHour[9]!.pose!.faceFt!.xFt=30;}
   if(issue==='home-life')bad.buildings[0].occupants![0].stationsByHour[0]=null;
   const original=JSON.stringify(f.state),result=await prepareStaffWorkplaces(f.input,{generate:async r=>r.staffOccupancyRevision===1?bad:f.before});
   expect(result.kind).toBe('refused');expect(JSON.stringify(f.state)).toBe(original);
  });
 it('refuses an unreproducible old source, fabricated proof, missing capture and stale state',async()=>{
  const f=await fixture(),wrong=structuredClone(f.before);wrong.buildings[0].xM++;
  expect((await prepareStaffWorkplaces(f.input,{generate:async()=>wrong})).kind).toBe('refused');
  const proof=await prepared(f);
  expect(admitStaffWorkplaces(f.state,JSON.parse(JSON.stringify(proof)),f.sample).kind).toBe('refused');
  expect(admitStaffWorkplaces(f.state,proof,{ground:f.before,batches:[]}).kind).toBe('refused');
  const stale={...f.state,worldBusinesses:{fake:{} as never}};
  expect(admitStaffWorkplaces(stale,proof,f.sample).kind).toBe('refused');
  expect(admitStaffWorkplaces(f.state,proof,{...f.sample,batches:[...f.sample.batches,...f.sample.batches]}).kind).toBe('refused');
  expect(Object.isFrozen(proof)).toBe(true);expect(Object.isFrozen(proof.burgIds)).toBe(true);
 });
 it('waits for an active goods trip rather than replacing its source mid-delivery',async()=>{
  const f=await fixture();f.input.state={...f.state,worldBusinesses:{shop:{burgId:677,marketVisit:{phase:'outbound'}} as never}};
  expect((await prepareStaffWorkplaces(f.input,{generate:f.generate})).kind).toBe('refused');
  expect(f.generate).not.toHaveBeenCalled();
 });
 it('preserves an earlier entrance transition and oldest unseen observations through workplace adoption',async()=>{
  const f=await fixture(),town=f.state.townSim[677],old=structuredClone(town.residentPhysicalState!);
  old.source.signature='1'.repeat(64);
  const transitioned=transitionResidentPhysicalSource({...town,residentPhysicalState:old},f.source,
   {kind:'building-entrance',burgId:677,plotId:11,sourcePlanSignature:'blueprint-v1:old',planSignature:'blueprint-v1:new'},new Date(f.state.gameTime).toISOString());
  f.state={...f.state,townSim:{...f.state.townSim,677:{...town,residentPhysicalState:transitioned}}};f.input.state=f.state;
  const proof=await prepared(f),sample={ground:f.before,batches:[{...f.sample.batches[0],expectedRevision:transitioned.revision,
   positions:Object.values(transitioned.positions)}]};
  const result=admitStaffWorkplaces(f.state,proof,sample);expect(result.kind).toBe('admitted');
  if(result.kind!=='admitted')return;
  const next=result.patch.townSim![677],loaded=JSON.parse(JSON.stringify(next));
  expect(loaded.residentPhysicalState.sourceTransitions.map((h:{cause:{kind:string}})=>h.cause.kind)).toEqual(['building-entrance','staff-workplaces']);
  expect(loaded.residentPhysicalState.positions['b26:head'].observedSourceSignature).toBe('1'.repeat(64));
  expect(readResidentPhysicalState(loaded,next.residentPhysicalState!.source).status).toBe('ready');
  loaded.residentPhysicalState.sourceTransitions[1].cause.burgIds=[];
  expect(readResidentPhysicalState(loaded,next.residentPhysicalState!.source).status).toBe('incompatible');
 });
});
