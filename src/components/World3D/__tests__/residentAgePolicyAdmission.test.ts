/** Source-review tests exercise preservation and refusal, not native movement
 * or model dimensions. Measurement orchestration uses a scoped instrument so
 * a fake body cannot become a serializable admission authority. */
import {afterEach,describe,expect,it,vi} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {GamePhase} from '@/types/core';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {admitResidentPhysicalState,readResidentPhysicalState,validResidentSourceHistory,type ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {residentGroundSignature} from '../residentWorldOwner';
import {EntranceResidentMeasurements} from '../measureEntranceResidents';
import {prepareResidentAgePolicy,measureResidentAgePolicyBodies,readResidentAgePolicyBodies,admitResidentAgePolicy,type ResidentAgePolicyAdmissionSample} from '../residentAgePolicyAdmission';
import type {WorldGenRequest} from '../worldGenCore';
import {townReducer} from '@/state/reducers/townReducer';

afterEach(()=>vi.restoreAllMocks());
async function fixture(){
  const people=[{id:1,name:'Ned',householdMemberId:'b7:head',race:'Dwarf',ageBand:'adult',homePlotId:7,workPlotId:8,retired:false},
    {id:2,name:'Ned',householdMemberId:'b7:child:0',race:'Beastfolk',ageBand:'child',homePlotId:7}];
  const packets=people.map(p=>({...p,burgId:379,stationsByHour:Array(24).fill(null)}));
  const ground={cols:2,rows:2,heights:[0,0,0,0],biomeIds:['plains','plains','plains','plains'],
    features:[],roads:[],walls:[],waterBodies:[],rivers:[],decks:[],gatehouses:[],towns:[],occupants:[],
    extentMetersX:64,extentMetersZ:64,boundsFeet:{x:0,y:0},artifactSeedPath:'world:17/fixture',
    props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],townPlans:[],rosters:[{burgId:379,occupants:people}],
    buildings:[{id:'wf-plot-379-7',xM:52,zM:52,heightM:6,wallWidthM:7.62,wallDepthM:6.096,cornersM:[{x:48,z:49},{x:56,z:49},{x:56,z:55},{x:48,z:55}],parts:[],occupants:packets,interiorWidthFt:25,interiorDepthFt:20,interiorOriginXFt:12.5,interiorOriginYFt:10}]} as unknown as GroundWorld;
  const candidate=structuredClone(ground);candidate.rosters[0].occupants[0].ageBand='child';candidate.rosters[0].occupants[1].ageBand='adult';
  candidate.buildings[0].occupants![0].ageBand='child';candidate.buildings[0].occupants![1].ageBand='adult';
  delete candidate.buildings[0].interiorOriginXFt;delete candidate.buildings[0].interiorOriginYFt;
  const frame={version:1 as const,worldSeed:17,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,artifactSeedPath:ground.artifactSeedPath!,
    originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,layouts:{379:2 as const}};
  const signature=await residentGroundSignature(ground,frame),{layouts,...base}=frame,source={...base,burgId:379,layoutRevision:2 as const,signature};
  let state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,worldforgeTerrainRevision:2,gameTime:new Date('0351-01-01T08:00:00Z'),
    party:[createMockPlayerCharacter({id:'hero'})],playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:5,yM:0,zM:5,yawRad:0},
    worldBusinesses:{},townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:3,chronicle:{burgId:379,events:[],nextEventId:1},villagers:{
      1:{occupantId:1,householdMemberId:'b7:head',name:'Ned',race:'Dwarf',bornDay:-100,parentIds:[],childIds:[],homePlotId:7,wealth:12},
      2:{occupantId:2,householdMemberId:'b7:child:0',name:'Ned',race:'Beastfolk',bornDay:-50,parentIds:[],childIds:[],homePlotId:7,wealth:2}}}}});
  const batch:ResidentPhysicalBatch={burgId:379,source,expectedRevision:0,observedAt:state.gameTime.toISOString(),positions:people.map((p,i)=>({
    occupantId:p.id,memberId:p.householdMemberId,xM:30+i*3,yM:0,zM:30,yawRad:.7,observedAt:state.gameTime.toISOString(),blocked:true,
    streetRoute:{sourceKey:'original-'+i,nextWaypointIndex:i}}))};
  const initial=admitResidentPhysicalState(state,batch);if(initial.kind!=='accepted')throw Error('Missing initial receipt');state={...state,...initial.patch};
  const request:WorldGenRequest={wfSeed:17,terrainRevision:2,entryCellId:4529,hour:8,townLife:{379:{...state.townSim[379],canonicalPopulation:true}}};
  const generate=vi.fn(async(r:WorldGenRequest)=>structuredClone((r.residentAgePolicyRevision===1||r.townLife?.[379]?.residentAgePolicyRevision===1)?candidate:ground));
  return {state,ground,candidate,frame,signature,batch,generate,input:{state,ground,frame,sourceSignature:signature,request}};
}
async function prepared(){const f=await fixture(),proof=await prepareResidentAgePolicy(f.input,{generate:f.generate});
  if(proof.kind!=='ready')throw Error(proof.reason);return {...f,proof};}

describe('ancestry source preparation',()=>{
  it('reproduces the original and permits only the explicit candidate without changing source inputs, saved feet or history',async()=>{
    const f=await fixture(),before=structuredClone(f.state),request=structuredClone(f.input.request),ground=structuredClone(f.ground);
    const p=await prepareResidentAgePolicy(f.input,{generate:f.generate});expect(p.kind).toBe('ready');
    if(p.kind!=='ready')throw Error(p.reason);
    expect(p.changedMembers).toEqual(['379:b7:head','379:b7:child:0']);expect(p.targetSignature).not.toBe(p.sourceSignature);
    expect(f.generate.mock.calls.map(([r])=>r.residentAgePolicyRevision)).toEqual([undefined,1,undefined]);
    expect(f.generate.mock.calls[2][0].townLife![379].residentAgePolicyRevision).toBe(1);
    expect(f.state).toEqual(before);expect(f.input.request).toEqual(request);expect(f.ground).toEqual(ground);
  });
  it.each(['props','furniture','home','job','retired','name','race','id','census','packet','origin','permissions','missing-body','duplicate-packet','baseline','no-change'])
    ('refuses a %s contradiction instead of calling it an age correction',async(kind)=>{
      const f=await fixture(),bad=structuredClone(f.candidate);
      if(kind==='props')bad.props.push({defId:'new-stock'} as never);
      else if(kind==='furniture')bad.buildings[0].parts.push({tag:'floor',x:9} as never);
      else if(kind==='home')bad.rosters[0].occupants[0].homePlotId++;
      else if(kind==='job')bad.rosters[0].occupants[0].workPlotId=bad.rosters[0].occupants[0].workPlotId!+1;
      else if(kind==='retired')bad.rosters[0].occupants[0].retired=true;
      else if(kind==='name')bad.rosters[0].occupants[0].name='Replacement';
      else if(kind==='race')(bad.rosters[0].occupants[0] as unknown as {race:string}).race='Elf';
      else if(kind==='id')bad.rosters[0].occupants[0].id++;
      else if(kind==='census')bad.rosters[0].occupants.pop();
      else if(kind==='packet')bad.buildings[0].occupants![0].race='Elf';
      else if(kind==='origin')bad.buildings[0].interiorOriginXFt=13;
      else if(kind==='permissions')bad.buildings[0].occupants![0].privateDoorAccess={profile:'private-room-leaves-v1',memberId:'somebody-else',doors:[],routeRooms:[],routeStairs:[]};
      else if(kind==='missing-body')bad.buildings[0].occupants!.shift();
      else if(kind==='duplicate-packet')bad.buildings[0].occupants!.push({...bad.buildings[0].occupants![0]});
      const p=await prepareResidentAgePolicy(f.input,{generate:async r=>kind==='baseline'?bad:r.residentAgePolicyRevision===1?(kind==='no-change'?f.ground:bad):f.ground});
      expect(p.kind).toBe('refused');
    });
  it('preserves unchanged generated rows without inventing household identities, and refuses an unjoined age change',async()=>{
    for(const changed of [false,true]){const f=await fixture(),person={id:90,name:'Historical row',ageBand:'adult' as const,homePlotId:9,occupation:'resident' as const};
      f.ground.rosters[0].occupants.push({...person});f.candidate.rosters[0].occupants.push({...person,ageBand:changed?'child':'adult'});
      const signature=await residentGroundSignature(f.ground,f.frame);f.input.sourceSignature=signature;
      const physical=f.state.townSim[379].residentPhysicalState!;physical.source.signature=signature;
      const p=await prepareResidentAgePolicy(f.input,{generate:async r=>structuredClone((r.residentAgePolicyRevision||r.townLife?.[379]?.residentAgePolicyRevision)?f.candidate:f.ground)});
      expect(p.kind).toBe(changed?'refused':'ready');
    }
  });
  it('requires accepted source receipts and rejects replay/entry-only options',async()=>{
    const f=await fixture();delete f.state.townSim[379].residentPhysicalState;
    expect((await prepareResidentAgePolicy(f.input,{generate:f.generate})).kind).toBe('refused');expect(f.generate).not.toHaveBeenCalled();
    const g=await fixture();g.input.request.residentAgePolicyRevision=1;
    expect((await prepareResidentAgePolicy(g.input,{generate:g.generate})).kind).toBe('refused');
    delete g.input.request.residentAgePolicyRevision;g.input.request.retainedResidentSources={tileX:4529,tileY:0,sources:[]};
    expect((await prepareResidentAgePolicy(g.input,{generate:g.generate})).kind).toBe('refused');expect(g.generate).not.toHaveBeenCalled();
  });
  it('refuses cancellation and an original source changed while a worker yields',async()=>{
    const f=await fixture(),controller=new AbortController();controller.abort();
    expect((await prepareResidentAgePolicy(f.input,{generate:f.generate,signal:controller.signal})).kind).toBe('refused');
    expect(f.generate).not.toHaveBeenCalled();
    const g=await fixture();const result=await prepareResidentAgePolicy(g.input,{generate:async r=>{if(r.residentAgePolicyRevision)g.ground.props.push({defId:'late'} as never);return structuredClone(r.residentAgePolicyRevision?g.candidate:g.ground);}});
    expect(result.kind).toBe('refused');
  });
});

describe('existing body measurement ownership',()=>{
  it('measures both source recipes and keeps duplicate names distinct; copied proofs carry no authority',async()=>{
    const f=await prepared(),calls:GroundWorld[]=[];
    vi.spyOn(EntranceResidentMeasurements.prototype,'measure').mockImplementation(async(g,bs)=>{calls.push(g);return new Map(bs.flatMap(b=>b.positions.map(p=>[
      `${b.burgId}:${p.memberId}`,{heightM:g.buildings[0].occupants!.find(o=>o.id===p.occupantId)!.ageBand==='child'?1:2,minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2}] as const)));});
    const m=await measureResidentAgePolicyBodies(f.proof,[f.batch],new AbortController().signal);
    expect(calls).toHaveLength(2);expect(calls[0]).toBe(f.ground);expect(calls[1]).not.toBe(f.ground);
    const read=readResidentAgePolicyBodies(f.proof,m,[f.batch])!;expect(read.before.get('379:b7:head')!.heightM).toBe(2);expect(read.after.get('379:b7:head')!.heightM).toBe(1);
    expect(read.after.get('379:b7:child:0')!.heightM).toBe(2);read.after.get('379:b7:head')!.heightM=99;
    expect(readResidentAgePolicyBodies(f.proof,m,[f.batch])!.after.get('379:b7:head')!.heightM).toBe(1);
    expect(readResidentAgePolicyBodies(f.proof,JSON.parse(JSON.stringify(m)),[f.batch])).toBeNull();
    expect(readResidentAgePolicyBodies(JSON.parse(JSON.stringify(f.proof)),m,[f.batch])).toBeNull();
    await expect(measureResidentAgePolicyBodies(JSON.parse(JSON.stringify(f.proof)),[f.batch],new AbortController().signal)).rejects.toThrow('unavailable');
    const wrongFrame=structuredClone(f.batch);wrongFrame.source.tileX++;
    expect(readResidentAgePolicyBodies(f.proof,m,[wrongFrame])).toBeNull();
    expect(readResidentAgePolicyBodies(f.proof,m,[f.batch,f.batch])).toBeNull();
    f.ground.props.push({defId:'changed-after-measurement'} as never);
    expect(readResidentAgePolicyBodies(f.proof,m,[f.batch])).toBeNull();
  });
  it('propagates missing real model frames and refuses another source before measuring',async()=>{
    const f=await prepared(),spy=vi.spyOn(EntranceResidentMeasurements.prototype,'measure').mockRejectedValue(Error('Missing actual crowd frames'));
    await expect(measureResidentAgePolicyBodies(f.proof,[f.batch],new AbortController().signal)).rejects.toThrow('Missing actual crowd frames');
    spy.mockClear();const batch=structuredClone(f.batch);batch.source.signature='wrong';
    await expect(measureResidentAgePolicyBodies(f.proof,[batch],new AbortController().signal)).rejects.toThrow('different resident source');expect(spy).not.toHaveBeenCalled();
  });
});


// These small, real flat-ground cases verify the atomic orchestration and
// contact gates. Model dimensions are instrumented here; the separate actual
// recorded-recipe measurements qualify dimensions, not native scene contact.
async function measuredFixture(){
  const f=await prepared();
  vi.spyOn(EntranceResidentMeasurements.prototype,'measure').mockImplementation(async(_g,bs)=>new Map(bs.flatMap(b=>b.positions.map(p=>[
    b.burgId+':'+p.memberId,{heightM:1.8,minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2}] as const))));
  const measured=await measureResidentAgePolicyBodies(f.proof,[f.batch],new AbortController().signal);
  const player={id:'player',xM:5,yM:0,zM:5,heightM:1.8,footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0}};
  const bodies=[player,...f.batch.positions.map(p=>({id:'379:'+p.memberId,xM:p.xM,yM:p.yM,zM:p.zM,heightM:1.8,
    footprint:{minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:p.yawRad!}}))];
  const sample:ResidentAgePolicyAdmissionSample={ground:f.ground,batches:[{...f.batch,expectedRevision:1}],bodies,
    sampledAtMs:100,nowMs:110,stillForMs:1200,pendingRoute:false,
    walkSurfaces:{surfaceHeightsAt:()=>[0],supportReadyAt:()=>true,intersectsBody:()=>false,intersectsOrientedBody:()=>false},
    mountedBodies:new Map(bodies.map(b=>[b.id==='player'?'player':'resident:'+b.id,{...b,radiusM:Math.hypot(.3,.2)}]))};
  return {...f,measured,sample};
}
describe('atomic persisted age-policy source admission',()=>{
  it('identifies the unsupported household member when names repeat, without changing saved people',async()=>{
    const f=await measuredFixture(),before=structuredClone(f.state);
    f.sample.walkSurfaces.supportReadyAt=x=>x!==f.batch.positions[1].xM;
    const result=admitResidentAgePolicy(f.state,f.proof,f.measured,f.sample);
    expect(result).toEqual({kind:'refused',reason:'A candidate body lacks current clear mounted support. Person: Ned (379:b7:child:0).'});
    expect(f.state).toEqual(before);
  });
  it('names both stable household identities in a contact refusal instead of conflating duplicate names',async()=>{
    const f=await measuredFixture(),before=structuredClone(f.state),x=f.sample.batches[0].positions[0].xM;
    f.sample.batches[0].positions[1].xM=x;f.sample.bodies[2].xM=x;
    f.sample.mountedBodies.get('resident:379:b7:child:0')!.xM=x;
    const result=admitResidentAgePolicy(f.state,f.proof,f.measured,f.sample);
    expect(result).toEqual({kind:'refused',reason:'A candidate body contacts another current or proposed person. People: Ned (379:b7:head) and Ned (379:b7:child:0).'});
    expect(f.state).toEqual(before);
  });
  it('retains all other state, every accepted foot and original cursor while flag and honest source history commit together',async()=>{
    const f=await measuredFixture(),before=structuredClone(f.state),{appReducer}=await import('@/state/appState');
    const next=appReducer(f.state,{type:'ADMIT_RESIDENT_AGE_POLICY',payload:{prepared:f.proof,measured:f.measured,sample:f.sample}});
    expect(next.townSim[379].residentAgePolicyRevision).toBe(1);
    const ledger=next.townSim[379].residentPhysicalState!;expect(ledger.source.signature).toBe(f.proof.targetSignature);
    expect(ledger.sourceTransitions![0].cause).toEqual({kind:'resident-age-policy',revision:1,burgIds:[379]});
    expect(ledger.sourceTransitions![0].previous).toEqual(before.townSim[379].residentPhysicalState);
    for(const [id,p]of Object.entries(before.townSim[379].residentPhysicalState!.positions))
      expect(ledger.positions[id]).toEqual({...p,observedSourceSignature:f.signature});
    expect({...next,townSim:null}).toEqual({...before,townSim:null});
    expect({...next.townSim[379],residentPhysicalState:null,residentAgePolicyRevision:null})
      .toEqual({...before.townSim[379],residentPhysicalState:null,residentAgePolicyRevision:null});
    const loaded=JSON.parse(JSON.stringify(next));expect(validResidentSourceHistory(loaded.townSim[379].residentPhysicalState)).toBe(true);
    expect(readResidentPhysicalState(loaded.townSim[379],ledger.source).status).toBe('ready');expect(f.state).toEqual(before);
    expect(admitResidentAgePolicy(f.state,f.proof,f.measured,f.sample).kind).toBe('admitted');
    expect(admitResidentAgePolicy(next,f.proof,f.measured,f.sample).kind).toBe('refused');
  });
  it.each(['stale','moving','route','missing-person','duplicate-body','wrong-feet','wrong-facing','shrunk-body','missing-batch','duplicate-batch','stale-revision','unready-support','unsupported','mounted-wall','missing-current-player','current-foot-mismatch','invalid-current-body','current-neighbor-contact','proposed-neighbor-contact','serialized-model','serialized-preparation'])
    ('refuses %s with no partial capture or policy patch',async kind=>{
      const f=await measuredFixture(),before=structuredClone(f.state),s={...f.sample,bodies:f.sample.bodies.map(b=>structuredClone(b)),
        batches:f.sample.batches.map(b=>structuredClone(b)),walkSurfaces:{...f.sample.walkSurfaces},mountedBodies:new Map([...f.sample.mountedBodies].map(([id,b])=>[id,structuredClone(b)]))};
      let proof=f.proof,measured=f.measured;
      if(kind==='stale')s.nowMs=601;else if(kind==='moving')s.stillForMs=999;else if(kind==='route')s.pendingRoute=true;
      else if(kind==='missing-person')s.bodies.pop();else if(kind==='duplicate-body')s.bodies[1]={...s.bodies[0]};
      else if(kind==='wrong-feet')s.bodies[1].xM++;else if(kind==='wrong-facing')s.bodies[1].footprint.yawRad+=.1;
      else if(kind==='shrunk-body')s.bodies[1].footprint.maxXM=.2;
      else if(kind==='missing-batch')s.batches=[];else if(kind==='duplicate-batch')s.batches.push(s.batches[0]);else if(kind==='stale-revision')s.batches[0].expectedRevision=0;
      else if(kind==='unready-support')s.walkSurfaces.supportReadyAt=()=>false;
      else if(kind==='unsupported'){s.walkSurfaces.replacesTerrainAt=()=>true;s.walkSurfaces.surfaceHeightsAt=()=>[];}
      else if(kind==='mounted-wall')s.walkSurfaces.intersectsOrientedBody=()=>true;
      else if(kind==='missing-current-player')s.mountedBodies.delete('player');
      else if(kind==='current-foot-mismatch')s.mountedBodies.get('resident:379:b7:head')!.xM++;
      else if(kind==='invalid-current-body')s.mountedBodies.get('resident:379:b7:head')!.radiusM=NaN;
      else if(kind==='current-neighbor-contact')s.mountedBodies.set('unjoined-obstacle',{...s.mountedBodies.get('resident:379:b7:head')!});
      else if(kind==='proposed-neighbor-contact'){
        s.batches[0].positions[1].xM=s.batches[0].positions[0].xM;s.bodies[2].xM=s.bodies[1].xM;
        s.mountedBodies.get('resident:379:b7:child:0')!.xM=s.bodies[1].xM;
      }else if(kind==='serialized-model')measured=JSON.parse(JSON.stringify(measured));else proof=JSON.parse(JSON.stringify(proof));
      expect(townReducer(f.state,{type:'ADMIT_RESIDENT_AGE_POLICY',payload:{prepared:proof,measured,sample:s}})).toEqual({});expect(f.state).toEqual(before);
    });
  it('compares actual player bounds without treating extra measurement metadata as a different shape',async()=>{
    const f=await measuredFixture();Object.assign(f.sample.mountedBodies.get('player')!.footprint!,{radiusM:Math.hypot(.3,.2)});
    expect(admitResidentAgePolicy(f.state,f.proof,f.measured,f.sample).kind).toBe('admitted');
  });
  it('uses and preserves current door state after asynchronous model review',async()=>{
    const f=await measuredFixture(),latest=structuredClone(f.state);
    latest.townSim[379].buildingDoors={7:{front:true}};
    const result=admitResidentAgePolicy(latest,f.proof,f.measured,f.sample);
    expect(result.kind).toBe('admitted');if(result.kind==='admitted')expect(result.patch.townSim![379].buildingDoors).toEqual({7:{front:true}});
  });
  it('refuses when a save-shaped request cannot reproduce the candidate',async()=>{
    const f=await fixture(),result=await prepareResidentAgePolicy(f.input,{generate:async r=>structuredClone(r.residentAgePolicyRevision===1?f.candidate:f.ground)});
    expect(result.kind).toBe('refused');if(result.kind==='refused')expect(result.reason).toContain('saved age policy');
  });
});
