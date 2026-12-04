/** Actual roof projection, source hashing, collision/support and reducer
 * history checks. Controlled worker replies are not a native daily-cycle proof.
 */
import {describe,it,expect,vi} from 'vitest';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types/core';
import {generateBuilding} from '@/systems/worldforge/interior/generateBuilding';
import {rootSeedPath} from '@/systems/worldforge/seedPath';
import {buildInterior} from '@/systems/worldforge/bridge/interiorParts';
import {buildingPlanSignature} from '@/systems/worldforge/interior/buildingSource';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {admitResidentPhysicalState,readResidentPhysicalState,validResidentSourceHistory,
  type ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {townReducer} from '@/state/reducers/townReducer';
import {residentGroundSignature} from '../residentWorldOwner';
import {prepareRoofHistory,admitRoofHistory,type PreparedRoofHistory,type RoofHistoryAdmissionSample} from '../roofHistoryAdmission';
import type {WorldGenRequest} from '../worldGenCore';

async function fixture(support=false){
  const plan=structuredClone(generateBuilding({buildingId:7,type:'shop',seedPath:rootSeedPath(42),maxWidthFt:30,maxDepthFt:30,
    ensemble:{blockKey:'fixture',kind:'detached',partyWallLeft:false,partyWallRight:false,eaveStoreys:2,
      lotProfile:'full-envelope',ensembleSignature:'rectangular-roof-fixture'},
    style:{cultureType:'River',climate:'temperate',wealth:'common',ageBand:'aged'}}));
  plan.roof={...plan.roof!,ridges:[{x1:0,y1:0,x2:10,y2:0,zFt:2}],
    planes:[{pts:[[10,0,2],[10,0,2],[15,0,0],[15,5,0]]}]};
  delete plan.liveHistory;
  plan.backstory={ageBand:'ancient',phases:plan.masses.map(()=>0),wear:['sagging-ridge'],historySignature:'endpoint-fixture',
    features:[{kind:'sagging-ridge',ridgeIndex:0,deflectionFt:.5,colorHex:'#7d6a3e'}]};
  const plot={id:7,role:'house' as const,buildingType:'shop' as const,storeys:2,
    footprint:[[0,0],[30,0],[30,30],[0,30]] as [number,number][],household:plan.household};
  const height=6.096,parts=(revision:1|2)=>buildInterior(plot,rootSeedPath(17),height,[],false,false,plan,revision).parts;
  const ground={cols:2,rows:2,heights:[0,0,0,0],biomeIds:['plains','plains','plains','plains'],
    artifactSeedPath:'wf:17/cell:4529/local:source',boundsFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],rivers:[],decks:[],
    gatehouses:[],towns:[],occupants:[],rosters:[{burgId:379,occupants:[]}],
    buildings:[{id:'wf-plot-379-7',xM:24,zM:24,heightM:height,wallWidthM:plan.widthFt*.3048,wallDepthM:plan.depthFt*.3048,
      cornersM:[{x:19,z:19},{x:29,z:19},{x:29,z:29},{x:19,z:29}],parts:parts(1),blueprintSignature:buildingPlanSignature(plan)}]} as unknown as GroundWorld;
  const candidate={...ground,buildings:[{...ground.buildings[0],parts:parts(2)}]};
  if(support)ground.buildings[0].parts.push({tag:'building-history',historyKind:'sagging-ridge',walkSurface:'floor',x:0,z:0,w:2,d:2,h:.2,baseY:1,colorHex:'#987654'});
  const frame={version:1 as const,worldSeed:17,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,
    artifactSeedPath:ground.artifactSeedPath!,originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,layouts:{379:2 as const}};
  const signature=await residentGroundSignature(ground,frame),{layouts,...base}=frame;
  const source={...base,burgId:379,layoutRevision:2 as const,signature};
  let state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,worldforgeTerrainRevision:2,
    gameTime:new Date('0351-01-01T08:00:00Z'),party:[createMockPlayerCharacter({id:'hero'})],
    playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:5,yM:0,zM:5,yawRad:0},worldBusinesses:{},
    townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:2,chronicle:{burgId:379,events:[],nextEventId:1},
      villagers:{1:{occupantId:1,householdMemberId:'b7:head',name:'Ned',race:'Human',bornDay:-100,
        parentIds:[],childIds:[],homePlotId:7,wealth:12}},buildingDoors:{7:{unchanged:true}}}}});
  const batch:ResidentPhysicalBatch={burgId:379,source,expectedRevision:0,observedAt:state.gameTime.toISOString(),positions:[
    {occupantId:1,memberId:'b7:head',xM:40,yM:0,zM:40,yawRad:.7,observedAt:state.gameTime.toISOString(),
      blocked:true,turnBlocked:true,streetRoute:{sourceKey:'original-route',nextWaypointIndex:1}}]};
  const initial=admitResidentPhysicalState(state,batch);if(initial.kind!=='accepted')throw Error('Missing initial receipt');
  state={...state,...initial.patch};
  const request:WorldGenRequest={wfSeed:17,terrainRevision:2,entryCellId:4529,hour:8,roofHistoryRevision:1};
  const generate=vi.fn(async(r:WorldGenRequest)=>structuredClone(r.roofHistoryRevision===1?ground:candidate));
  const sample:RoofHistoryAdmissionSample={ground,sampledAtMs:100,nowMs:110,stillForMs:1200,pendingRoute:false,
    batches:[{...batch,expectedRevision:1}],bodies:[
      {id:'player',xM:5,yM:0,zM:5,heightM:1.967,footprint:{minXM:-.534,maxXM:.534,minZM:-.922,maxZM:.518,yawRad:0}},
      {id:'379:b7:head',xM:40,yM:0,zM:40,heightM:1.8,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:.7}}]};
  return {state,ground,candidate,frame,signature,generate,sample,input:{state,ground,frame,sourceSignature:signature,request}};
}
async function prepared(support=false){const f=await fixture(support),proof=await prepareRoofHistory(f.input,{generate:f.generate});
  if(proof.kind!=='ready')throw Error(proof.reason);return {...f,proof};}

describe('roof-history atomic source admission',()=>{
  it('retains every protected state group, exact feet and original route history through the root reducer and JSON reload',async()=>{
    const f=await prepared(),before=structuredClone(f.state),request=JSON.stringify(f.input.request),{appReducer}=await import('@/state/appState');
    const action={type:'ADMIT_ROOF_HISTORY' as const,payload:{prepared:f.proof,sample:f.sample}};
    const next=appReducer(f.state,action),read=next.townSim[379].residentPhysicalState!;
    expect(f.proof.removed).toBe(15);expect(f.proof.buildingIds).toEqual(['wf-plot-379-7']);
    expect(read.source.signature).toBe(f.proof.targetSignature);
    expect(read.sourceTransitions![0].cause).toEqual({kind:'roof-history',revision:2,burgIds:[379],buildingIds:['wf-plot-379-7']});
    expect(read.sourceTransitions![0].previous).toEqual(before.townSim[379].residentPhysicalState);
    expect(read.positions['b7:head']).toEqual({...before.townSim[379].residentPhysicalState!.positions['b7:head'],observedSourceSignature:f.signature});
    expect({...next,townSim:null}).toEqual({...before,townSim:null});
    expect({...next.townSim[379],residentPhysicalState:null}).toEqual({...before.townSim[379],residentPhysicalState:null});
    const loaded=JSON.parse(JSON.stringify(next));expect(readResidentPhysicalState(loaded.townSim[379],read.source).status).toBe('ready');
    expect(validResidentSourceHistory(loaded.townSim[379].residentPhysicalState)).toBe(true);
    expect(f.state).toEqual(before);expect(JSON.stringify(f.input.request)).toBe(request);
  });
  it('permits pure repeated reducer evaluation but refuses a later replay and serialized proof',async()=>{
    const f=await prepared(),a=admitRoofHistory(f.state,f.proof,f.sample),b=admitRoofHistory(f.state,f.proof,f.sample);
    expect(a.kind).toBe('admitted');expect(b).toEqual(a);
    if(a.kind!=='admitted')throw Error(a.reason);
    expect(admitRoofHistory({...f.state,...a.patch},f.proof,f.sample).kind).toBe('refused');
    expect(townReducer(f.state,{type:'ADMIT_ROOF_HISTORY',payload:{prepared:JSON.parse(JSON.stringify(f.proof)),sample:f.sample}})).toEqual({});
  });
  it.each(['stale','moving','route','missing-person','duplicate-body','wrong-feet','wrong-facing','invalid-body','missing-batch','duplicate-batch','stale-revision'])
    ('refuses a %s sample without a partial capture',async(kind)=>{
      const f=await prepared(),s={...f.sample,bodies:f.sample.bodies.map(b=>structuredClone(b)),batches:f.sample.batches.map(b=>structuredClone(b))};
      if(kind==='stale')s.nowMs=601;
      else if(kind==='moving')s.stillForMs=999;
      else if(kind==='route')s.pendingRoute=true;
      else if(kind==='missing-person')s.bodies=s.bodies.slice(0,1);
      else if(kind==='duplicate-body')s.bodies[1]={...s.bodies[0]};
      else if(kind==='wrong-feet')s.bodies[1].xM+=1;
      else if(kind==='wrong-facing')s.bodies[1].footprint.yawRad+=.1;
      else if(kind==='invalid-body')s.bodies[1].heightM=NaN;
      else if(kind==='missing-batch')s.batches=[];
      else if(kind==='duplicate-batch')s.batches.push(s.batches[0]);
      else s.batches[0].expectedRevision=0;
      const before=structuredClone(f.state);
      expect(townReducer(f.state,{type:'ADMIT_ROOF_HISTORY',payload:{prepared:f.proof,sample:s}})).toEqual({});
      expect(f.state).toEqual(before);
    });
  it('refuses a removed history piece with a conflicting support declaration',async()=>{
    const f=await fixture(true),result=await prepareRoofHistory(f.input,{generate:f.generate});
    expect(result.kind).toBe('refused');if(result.kind!=='refused')throw Error('Unexpected admission');
    expect(result.reason).toContain('support or interaction');
  });
  it('refuses changed property, party or mounted geometry after preparation',async()=>{
    const f=await prepared();
    expect(admitRoofHistory({...f.state,gold:f.state.gold+1},f.proof,f.sample).kind).toBe('admitted');
    const changed=structuredClone(f.state);changed.party[0].name='Changed body owner';
    expect(admitRoofHistory(changed,f.proof,f.sample).kind).toBe('refused');
    const property=structuredClone(f.state);property.townSim[379].buildingDoors![7].unchanged=false;
    expect(admitRoofHistory(property,f.proof,f.sample).kind).toBe('refused');
    f.ground.buildings[0].parts[0].x+=1;
    expect(admitRoofHistory(f.state,f.proof,f.sample).kind).toBe('refused');
  });
  it.each(['props','furniture','roster','new-history','modified-history','no-change','baseline'])('refuses a %s worker contradiction',async(kind)=>{
    const f=await fixture(),bad=structuredClone(f.candidate);
    if(kind==='props')bad.props.push({defId:'extra'} as never);
    else if(kind==='furniture')bad.buildings[0].parts.find(p=>p.tag!=='building-history')!.x+=1;
    else if(kind==='roster')bad.rosters[0].burgId=380;
    else if(kind==='new-history')bad.buildings[0].parts.push({tag:'building-history',x:999} as never);
    else if(kind==='modified-history')bad.buildings[0].parts.find(p=>p.tag==='building-history')!.x+=1;
    const result=await prepareRoofHistory(f.input,{generate:async r=>kind==='baseline'?bad:
      r.roofHistoryRevision===1?f.ground:kind==='no-change'?f.ground:bad});
    expect(result.kind).toBe('refused');
  });
  it('refuses an entry-only restore gate or a preparation that already uses corrected geometry',async()=>{
    const f=await fixture();
    expect((await prepareRoofHistory({...f.input,request:{...f.input.request,roofHistoryRevision:2}},{generate:f.generate})).kind).toBe('refused');
    expect((await prepareRoofHistory({...f.input,request:{...f.input.request,retainedResidentSources:{tileX:4529,tileY:0,sources:[]}}},{generate:f.generate})).kind).toBe('refused');
    expect(f.generate).not.toHaveBeenCalled();
  });
});
