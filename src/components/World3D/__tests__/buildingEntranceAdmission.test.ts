/** Controlled worker results exercise the real source reader, parts projector,
 * fingerprint, collision/body gate and atomic saved-state transaction. They
 * are not a production-browser replay or a played furnished route.
 */
import {afterEach,describe,expect,it,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types/core';
import {generateBuilding} from '@/systems/worldforge/interior/generateBuilding';
import {rootSeedPath} from '@/systems/worldforge/seedPath';
import {canonicalTownSeedPath} from '@/systems/worldforge/town/canonicalTown';
import {buildInterior} from '@/systems/worldforge/bridge/interiorParts';
import type {InteriorPlotInput} from '@/systems/worldforge/interior/generateInterior';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {captureObservedBuildingSource,buildingPlanSignature,readObservedBuildingSource} from '@/systems/worldforge/interior/buildingSource';
import {proposeBuildingEntrance} from '@/systems/worldforge/interior/buildingEntrance';
import {admitResidentPhysicalState,readResidentPhysicalState,type ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {residentGroundSignature} from '../residentWorldOwner';
import {prepareBuildingEntrance,admitBuildingEntrance,type EntranceAdmissionSample,type PreparedBuildingEntrance} from '../buildingEntranceAdmission';
import type {WorldGenRequest} from '../worldGenCore';

afterEach(()=>vi.unstubAllGlobals());
async function fixture(){
  vi.stubGlobal('crypto',webcrypto);
  const plan=generateBuilding({buildingId:7,type:'shop',seedPath:rootSeedPath(42),maxWidthFt:30,maxDepthFt:30,
    ensemble:{blockKey:'fixture',kind:'detached',partyWallLeft:false,partyWallRight:false,eaveStoreys:2,
      lotProfile:'full-envelope',ensembleSignature:'rectangular-opening-fixture'},
    style:{cultureType:'River',climate:'temperate',wealth:'common',ageBand:'aged'}});
  const plot:InteriorPlotInput={id:7,role:'house',buildingType:'shop',storeys:2,
    footprint:[[0,0],[30,0],[30,30],[0,30]],household:plan.household};
  const seed=canonicalTownSeedPath(17,379),height=6.096;
  const parts=buildInterior(plot,seed,height,[],false,false,plan).parts;
  const ground={cols:2,rows:2,heights:[0,0,0,0],biomeIds:['plains','plains','plains','plains'],
    artifactSeedPath:'wf:17/cell:4529/local:source',boundsFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],rivers:[],decks:[],
    gatehouses:[],towns:[],occupants:[],rosters:[{burgId:379,occupants:[]}],
    buildings:[{id:'wf-plot-379-7',xM:24,zM:24,heightM:height,wallWidthM:plan.widthFt*.3048,wallDepthM:plan.depthFt*.3048,
      cornersM:[{x:19,z:19},{x:29,z:19},{x:29,z:29},{x:19,z:29}],parts,blueprintSignature:buildingPlanSignature(plan)}]} as unknown as GroundWorld;
  const frame={version:1 as const,worldSeed:17,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,
    artifactSeedPath:ground.artifactSeedPath!,originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,layouts:{379:2 as const}};
  const signature=await residentGroundSignature(ground,frame),{layouts,...base}=frame;
  const physicalSource={...base,burgId:379,layoutRevision:2 as const,signature};
  let state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,worldforgeTerrainRevision:2,
    gameTime:new Date('0351-01-01T08:00:00.000Z'),party:[createMockPlayerCharacter({id:'hero'})],
    playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:5,yM:0,zM:5},worldBusinesses:{},
    townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:3,chronicle:{burgId:379,events:[],nextEventId:1},
      villagers:{1:{occupantId:1,householdMemberId:'b7:head',name:'Ned',race:'Human',bornDay:-100,
        parentIds:[],childIds:[2],homePlotId:7,wealth:12},2:{occupantId:2,householdMemberId:'b7:child:0',name:'Kit',race:'Human',bornDay:-10,
        parentIds:[1],childIds:[],homePlotId:7,wealth:0}},buildingDoors:{7:{unchanged:true}}}}});
  const source=captureObservedBuildingSource({worldSeed:17,burgId:379,plotId:7,cellId:4529,observedAt:state.gameTime.toISOString(),
    position:{...state.playerGroundPos!,yM:0},site:{xM:24,zM:24,surfaceY:0,rotationY:0,doorZSign:-1},
    historySignature:'null',plan,workplaceOnly:true,manifests:[]},buildingPlanSignature(plan));
  state.townSim[379].buildingSources={7:source};
  const batch:ResidentPhysicalBatch={burgId:379,source:physicalSource,expectedRevision:0,observedAt:state.gameTime.toISOString(),
    positions:[{occupantId:1,memberId:'b7:head',xM:40,yM:0,zM:40,yawRad:.7,observedAt:state.gameTime.toISOString(),
      blocked:true,turnBlocked:true,streetRoute:{sourceKey:'original-route',nextWaypointIndex:1}}]};
  const admission=admitResidentPhysicalState(state,batch);if(admission.kind!=='accepted')throw Error('Missing initial receipt');
  state={...state,...admission.patch};
  const measured={id:'player',heightM:1.967,footprint:{minXM:-.534,maxXM:.534,minZM:-.922,maxZM:.518}};
  const proposal=proposeBuildingEntrance(plan,{level:0,doorIndex:plan.floors.find(f=>f.level===0)!.doors.findIndex(d=>d.isEntry),storeyHeightFt:10,bodies:[measured]});
  if(!proposal.ok)throw Error(proposal.reason);
  const request:WorldGenRequest={wfSeed:17,terrainRevision:2,entryCellId:4529,hour:8,buildingSources:{379:{7:source}}};
  const generate=vi.fn(async(req:WorldGenRequest)=>{
    const copy=structuredClone(ground),retained=req.buildingSources![379][7];
    if(retained.entranceRevision){
      const revised=readObservedBuildingSource({worldSeed:17,burgId:379,source:retained},7).plan;
      copy.buildings[0]={...copy.buildings[0],parts:buildInterior(plot,seed,height,[],false,false,revised).parts,
        blueprintSignature:buildingPlanSignature(revised)};
    }
    return copy;
  });
  const input={state,ground,frame,sourceSignature:signature,burgId:379,plotId:7,request,proposal:proposal.proposal};
  const sample:EntranceAdmissionSample={ground,sampledAtMs:100,nowMs:110,stillForMs:1200,pendingRoute:false,
    batches:[{...batch,expectedRevision:1}],bodies:[{...measured,xM:5,yM:0,zM:5,footprint:{...measured.footprint,yawRad:0}},
      {id:'379:b7:head',xM:40,yM:0,zM:40,heightM:1.8,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:.7}}]};
  return {input,generate,sample};
}
async function prepared(){
  const f=await fixture(),proof=await prepareBuildingEntrance(f.input,{generate:f.generate});
  if(proof.kind!=='ready')throw Error(proof.reason);
  return {...f,proof};
}

describe('production-qualified entrance admission',()=>{
  it('qualifies baseline then candidate and atomically retains the original source, people and raw route history',async()=>{
    const f=await prepared(),before=structuredClone(f.input.state),request=JSON.stringify(f.input.request);
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(f.generate.mock.calls[0][0].buildingSources![379][7].entranceRevision).toBeUndefined();
    expect(f.generate.mock.calls[1][0].buildingSources![379][7].entranceRevision).toBeDefined();
    const result=admitBuildingEntrance(f.input.state,f.proof,f.sample);
    expect(result.kind).toBe('admitted');if(result.kind!=='admitted')throw Error(result.reason);
    expect(Object.keys(result.patch)).toEqual(['townSim']);
    const state={...f.input.state,...result.patch},town=state.townSim[379],record=town.buildingSources![7];
    const {entranceRevision,...observation}=record;
    expect(observation).toEqual(before.townSim[379].buildingSources![7]);
    expect(entranceRevision!.position).toEqual(before.playerGroundPos);
    expect(town.villagers).toEqual(before.townSim[379].villagers);expect(town.buildingDoors).toEqual(before.townSim[379].buildingDoors);
    expect(town.residentPhysicalState!.sourceTransitions![0].previous).toEqual(before.townSim[379].residentPhysicalState);
    expect(town.residentPhysicalState!.positions['b7:head']).toMatchObject({...before.townSim[379].residentPhysicalState!.positions['b7:head'],
      observedSourceSignature:f.proof.sourceSignature});
    const loaded=JSON.parse(JSON.stringify(state));
    expect(readResidentPhysicalState(loaded.townSim[379],town.residentPhysicalState!.source).status).toBe('ready');
    expect(buildingPlanSignature(readObservedBuildingSource({worldSeed:17,burgId:379,source:loaded.townSim[379].buildingSources[7]},7).plan))
      .toBe(entranceRevision!.planSignature);
    expect(f.input.state).toEqual(before);expect(JSON.stringify(f.input.request)).toBe(request);
    expect(admitBuildingEntrance(state,f.proof,f.sample).kind).toBe('refused');
  });

  it('passes the real root reducer and ordinary checksum save/load without losing original observations',async()=>{
    const f=await prepared(),{appReducer}=await import('@/state/appState');
    const state=appReducer(f.input.state,{type:'ADMIT_BUILDING_ENTRANCE',payload:{prepared:f.proof,sample:f.sample}});
    expect(state.townSim[379].buildingSources![7].entranceRevision).toBeDefined();
    const {saveGame,loadGame,refreshSaveSlotIndex}=await import('@/services/saveLoadService');
    const {setIndexedDbAvailable}=await import('@/services/saveLoad/saveLoadHelpers');
    // Disposable jsdom storage only; never the campaign in the in-app browser.
    localStorage.clear();sessionStorage.clear();setIndexedDbAvailable(false);refreshSaveSlotIndex();
    const slot='entrance-source-transaction';
    const saved=await saveGame(state,slot);expect(saved.success,saved.message).toBe(true);
    const loaded=await loadGame(slot);expect(loaded.success).toBe(true);
    expect(loaded.data!.townSim[379]).toEqual(state.townSim[379]);
    expect(loaded.data!.playerGroundPos).toEqual(f.input.state.playerGroundPos);
    expect(readResidentPhysicalState(loaded.data!.townSim[379],state.townSim[379].residentPhysicalState!.source).status).toBe('ready');
  });

  it.each(['baseline','other-building-data','missing-revision'] as const)('refuses %s instead of blessing another generated source',async kind=>{
    const f=await fixture();let calls=0;
    const generate=async(req:WorldGenRequest)=>{const g=await f.generate(req);calls++;
      if(kind==='baseline'||kind==='other-building-data'&&calls===2)g.heights[0]=1;
      if(kind==='missing-revision'&&calls===2)return structuredClone(f.input.ground);
      return g;
    };
    expect((await prepareBuildingEntrance(f.input,{generate})).kind).toBe('refused');
    expect(f.input.state.townSim[379].buildingSources![7].entranceRevision).toBeUndefined();
  });

  it.each(['old-sample','moving','route','inside','missing-body','yaw','stale-capture','changed-people','wrong-ground','forged'] as const) ('refuses %s without partially accepting captured feet or source changes',async kind=>{
      const f=await prepared(),state=structuredClone(f.input.state),sample={...f.sample,bodies:f.sample.bodies.map(b=>structuredClone(b)),batches:structuredClone(f.sample.batches)};
      let proof=f.proof;
      if(kind==='old-sample')sample.nowMs=1000;
      if(kind==='moving')sample.stillForMs=999;
      if(kind==='route')sample.pendingRoute=true;
      if(kind==='inside')state.playerGroundPos={tileX:4529,tileY:0,xM:24,yM:0,zM:24};
      if(kind==='missing-body')sample.bodies.pop();
      if(kind==='yaw')sample.bodies[1].footprint.yawRad=0;
      if(kind==='stale-capture')sample.batches[0].expectedRevision=0;
      if(kind==='changed-people')state.townSim[379].villagers[1].race='Elf';
      if(kind==='wrong-ground')sample.ground=structuredClone(sample.ground);
      if(kind==='forged')proof=JSON.parse(JSON.stringify(proof)) as PreparedBuildingEntrance;
      const before=structuredClone(state);
      expect(admitBuildingEntrance(state,proof,sample).kind).toBe('refused');
      expect(state).toEqual(before);
    });

  it('requires a newly observed existing resident body even though the preparation already completed',async()=>{
    const f=await prepared(),position={occupantId:2,memberId:'b7:child:0',xM:42,yM:0,zM:42,yawRad:0,
      observedAt:f.input.state.gameTime.toISOString()};
    const update=admitResidentPhysicalState(f.input.state,{...f.sample.batches[0],positions:[position]});
    if(update.kind!=='accepted')throw Error('Missing newly observed resident');
    const state={...f.input.state,...update.patch},saved=state.townSim[379].residentPhysicalState!;
    const sample={...f.sample,batches:[{...f.sample.batches[0],expectedRevision:saved.revision,positions:Object.values(saved.positions)}]};
    expect(admitBuildingEntrance(state,f.proof,sample).kind).toBe('refused');
    const complete={...sample,bodies:[...sample.bodies,{id:'379:b7:child:0',xM:42,yM:0,zM:42,heightM:1,
      footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}}]};
    const result=admitBuildingEntrance(state,f.proof,complete);
    expect(result.kind).toBe('admitted');if(result.kind==='admitted')expect(result.checkedIds).toHaveLength(3);
  });
});
