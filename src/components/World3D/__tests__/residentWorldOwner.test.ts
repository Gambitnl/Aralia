/** Exercises the real mounted-owner contract with disposable town fixtures.
 * Hash mutations represent source incompatibility, not native bridge proof. */
import {describe,it,expect,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {createResidentWorldOwner,residentGroundSignature,qualifyResidentStreetHistory} from '../residentWorldOwner';
import {admitResidentPhysicalState,transitionResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import {captureResidentPhysicalGameState,registerResidentPhysicalCapture} from '@/services/saveLoad/residentPhysicalCapture';

function fixture(){
  vi.stubGlobal('crypto',webcrypto);
  let state=createMockGameState({worldSeed:17,worldforgeTerrainRevision:2,
    party:[createMockPlayerCharacter({id:'hero'})],gameTime:new Date('0351-01-01T08:00:00Z'),
    playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:45,yM:2,zM:46},
    townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:2,chronicle:{burgId:379,events:[],nextEventId:1},
      villagers:{1:{occupantId:1,householdMemberId:'b201:head',name:'Ned',race:'human',bornDay:-100,
        parentIds:[],childIds:[],homePlotId:201,wealth:12}}}},worldBusinesses:{}});
  const ground={artifactSeedPath:'wf:17/cell:4529/source',boundsFeet:{x:100,y:200},cols:2,rows:2,
    heights:[0,0,0,0],extentMetersX:100,extentMetersZ:100,props:[],buildings:[{parts:[{type:'door',x:1}]}],
    rosters:[{burgId:379,occupants:[{id:1,householdMemberId:'b201:head',name:'Ned',homePlotId:201}]}],
    townPlans:[{burgId:379,streetGraph:{plotEntrances:new Map([[201,{x:1,y:2}]])}}]} as unknown as GroundWorld;
  const frame={version:1 as const,worldSeed:17,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,
    artifactSeedPath:ground.artifactSeedPath!,originFeet:{...ground.boundsFeet!},extentMetersX:100,extentMetersZ:100,
    layouts:{379:2 as const}};
  return {ground,frame,get state(){return state;},set state(next){state=next;},
    owner:()=>createResidentWorldOwner(frame,'hero',()=>state)};
}
const key='379:b201:head',pose={xM:1,yM:3,zM:2,yawRad:.5};

async function producerFixture(){
  const {generateTownPlan}=await import('@/systems/worldforge/town/townEngine');
  const {toArtifactPlan}=await import('@/systems/worldforge/town/townPlanAdapter');
  const {styleFamilyForCultureType}=await import('@/systems/worldforge/town/architectureStyle');
  const {rootSeedPath}=await import('@/systems/worldforge/seedPath');
  const normalized=generateTownPlan([[0,0],[1000,0],[1000,1000],[0,1000]],rootSeedPath(17),{population:80});
  const family=styleFamilyForCultureType('Generic');
  return {worldSeed:17,burgId:379,layoutRevision:2 as const,
    site:{burgId:379,envelope:{x:0,y:0,width:1000,height:1000},gates:[]},normalized,
    adapted:{...toArtifactPlan(normalized,379,family,'temperate'),family}};
}

describe('producer observations at the normal save boundary',()=>{
  it('retains the first supplied pair only with the real settled hash and admitted resident batch',async()=>{
    const f=fixture(),input=await producerFixture(),before=JSON.stringify(f.state);
    const owner=createResidentWorldOwner(f.frame,'hero',()=>f.state,[input]);
    expect(owner.capture(f.state).kind).toBe('blocked');
    await owner.settle(f.ground);
    owner.ledger.accept(key,pose);
    const snapshot=owner.capture(f.state);
    expect(snapshot.kind).toBe('ready');
    if(snapshot.kind!=='ready')throw Error('capture');
    const observed=snapshot.townSources![0];
    expect(observed.physicalSource.signature).toBe(await residentGroundSignature(f.ground,f.frame));
    expect(observed.normalized).toEqual(input.normalized);
    expect(observed.adapted).toEqual(input.adapted);
    expect(JSON.stringify(f.state)).toBe(before);
    const stop=registerResidentPhysicalCapture(owner);
    try{
      f.state=captureResidentPhysicalGameState(f.state);
      const first=f.state.townSim[379].observedTownSource!;
      expect(first.signature).toBe(observed.signature);
      expect(f.state.playerGroundPos).toEqual(JSON.parse(before).playerGroundPos);
      expect(f.state.townSim[379].villagers).toEqual(JSON.parse(before).townSim[379].villagers);
      // Consumer mutation and later stationary saves cannot rewrite first facts.
      const firstBytes=JSON.stringify(first);
      snapshot.townSources![0].adapted.plan.plots[0].id+=9999;
      expect(captureResidentPhysicalGameState(f.state).townSim[379].observedTownSource).toBe(first);
      expect(JSON.stringify(f.state.townSim[379].observedTownSource)).toBe(firstBytes);
    }finally{stop();owner.retire();}
  });
  it('refuses changed first geometry, preserves the original state and blocks a retired producer',async()=>{
    const f=fixture(),input=await producerFixture();
    const first=createResidentWorldOwner(f.frame,'hero',()=>f.state,[input]);
    await first.settle(f.ground);first.ledger.accept(key,pose);
    let stop=registerResidentPhysicalCapture(first);
    f.state=captureResidentPhysicalGameState(f.state);stop();first.retire();
    const before=JSON.stringify(f.state);
    input.adapted.plan.plots[0].footprint[0][0]+=1;
    const next=createResidentWorldOwner(f.frame,'hero',()=>f.state,[input]);
    await next.settle(f.ground);
    stop=registerResidentPhysicalCapture(next);
    try{
      expect(()=>captureResidentPhysicalGameState(f.state)).toThrow(/retained town geometry conflicts/);
      expect(JSON.stringify(f.state)).toBe(before);
      next.retire();
      expect(()=>captureResidentPhysicalGameState(f.state)).toThrow();
      expect(JSON.stringify(f.state)).toBe(before);
    }finally{stop();}
  });
});

describe('mounted resident inspection',()=>{
  it('lends route access only to this qualified generation and exact resident',async()=>{
    const f=fixture(),owner=f.owner();
    expect(owner.readStreetAccess(379,'b201:head')).toBeNull();
    await owner.settle(f.ground);
    const first=owner.readStreetAccess(379,'b201:head');
    expect(first).not.toBeNull();
    expect(owner.readStreetAccess(379,'unjoined')).toBeNull();
    expect(owner.readStreetAccess(379,'b201:head')).toBe(first);
    f.state={...f.state,townSim:{...f.state.townSim,379:{...f.state.townSim[379]}}};
    expect(owner.readStreetAccess(379,'b201:head')).toBe(first);
    owner.retire();
    expect(owner.readStreetAccess(379,'b201:head')).toBeNull();
  });
  it('stops the old generation at commit and hydrates old-source observations without retagging their routes',async()=>{
    const f=fixture(),oldOwner=f.owner();await oldOwner.settle(f.ground);
    oldOwner.ledger.accept(key,pose,{blocked:true,turnBlocked:true,streetRoute:{sourceKey:'original-raw-route',nextWaypointIndex:1}});
    const capture=oldOwner.capture(f.state);if(capture.kind!=='ready')throw Error('Missing old capture');
    const admitted=admitResidentPhysicalState(f.state,capture.batches[0]);
    if(admitted.kind!=='accepted')throw Error('Missing old admission');
    f.state={...f.state,...admitted.patch,gameTime:new Date('0351-01-01T08:01:00.000Z')};
    const old=structuredClone(f.state.townSim[379].residentPhysicalState!);
    // This fixture changes a hashed part to exercise ownership only. It does
    // not qualify building geometry, clearance or actual source admission.
    const candidate=structuredClone(f.ground);
    (candidate.buildings[0].parts[0] as unknown as {x:number}).x=2;
    const source={...capture.batches[0].source,signature:await residentGroundSignature(candidate,f.frame)};
    const changed=transitionResidentPhysicalSource(f.state.townSim[379],source,
      {kind:'building-entrance',burgId:379,plotId:201,sourcePlanSignature:'blueprint-v1:old',planSignature:'blueprint-v1:new'},f.state.gameTime.toISOString());
    f.state={...f.state,townSim:{...f.state.townSim,379:{...f.state.townSim[379],residentPhysicalState:changed}}};
    expect(oldOwner.readObservation()).toBeNull();
    oldOwner.ledger.accept(key,{...pose,xM:99});
    expect(oldOwner.ledger.read(key)).toEqual(pose);
    expect(oldOwner.capture(f.state).kind).toBe('blocked');
    const owner=f.owner();await owner.settle(candidate);
    expect(owner.readObservation()).toMatchObject({sourceIdentity:source.signature,compatibleRouteSources:{379:[old.source.signature]}});
    expect(await owner.retainHistoricalSource(f.ground)).toBe(true);
    expect(await owner.retainHistoricalSource(candidate)).toBe(false);
    expect(owner.ledger.readReceipt(key)).toMatchObject({pose,blocked:true,turnBlocked:true,
      streetRoute:{sourceKey:'original-raw-route',nextWaypointIndex:1},
      observation:{sourceIdentity:old.source.signature,observedAt:old.positions['b201:head'].observedAt}});
    const held=owner.capture(f.state);if(held.kind!=='ready')throw Error('Missing held capture');
    expect(held.batches[0].positions[0].observedSourceSignature).toBe(old.source.signature);
    expect(admitResidentPhysicalState(f.state,held.batches[0])).toEqual({kind:'unchanged'});
    owner.ledger.accept(key,{...pose,xM:pose.xM+.1});
    const moved=owner.capture(f.state);if(moved.kind!=='ready')throw Error('Missing current capture');
    expect(moved.batches[0].positions[0].observedSourceSignature).toBeUndefined();
    const update=admitResidentPhysicalState(f.state,moved.batches[0]);
    expect(update.kind).toBe('accepted');if(update.kind!=='accepted')throw Error('Missing current admission');
    expect(update.patch.townSim![379].residentPhysicalState!.sourceTransitions![0].previous).toEqual(old);
  });

  it('copies the actual plan, roster and dated ledger without seeding missing positions or changing saved state',async()=>{
    const f=fixture(),owner=f.owner();
    f.ground.townPlans![0].plan={burgId:379,streets:[],plots:[{id:201,role:'residential',storeys:1,footprint:[[100,200],[110,200],[110,210],[100,210]]}]};
    const before=JSON.stringify(f.state);
    expect(owner.inspect(f.state)).toMatchObject({kind:'unavailable'});
    await owner.settle(f.ground);
    const initial=owner.inspect(f.state);expect(initial.kind).toBe('ready');
    if(initial.kind!=='ready')throw new Error('Expected the actual mounted source');
    expect(initial.towns[0].positions).toEqual([]);
    owner.ledger.accept(key,pose,{blocked:true,streetRoute:{sourceKey:'street',nextWaypointIndex:1}});
    const observed=owner.inspect(f.state);if(observed.kind!=='ready')throw new Error('Expected observed resident');
    expect(observed.towns[0].positions[0]).toMatchObject({...pose,memberId:'b201:head',blocked:true,
      observedAt:'0351-01-01T08:00:00.000Z',streetRoute:{nextWaypointIndex:1}});
    observed.towns[0].positions[0].xM=99;observed.towns[0].positions[0].streetRoute!.nextWaypointIndex=9;
    observed.towns[0].plan.plots[0].footprint[0][0]=999;observed.towns[0].roster.occupants[0].name='Changed copy';
    expect(owner.ledger.read(key)).toEqual(pose);expect(f.ground.townPlans![0].plan.plots[0].footprint[0][0]).toBe(100);
    expect(f.ground.rosters[0].occupants[0].name).toBe('Ned');expect(JSON.stringify(f.state)).toBe(before);
    f.state={...f.state,gameTime:new Date('0351-01-01T09:00:00Z')};
    const later=owner.inspect(f.state);if(later.kind!=='ready')throw new Error('Expected unchanged source');
    expect(later.observedAt).toBe('0351-01-01T09:00:00.000Z');
    expect(later.towns[0].positions[0].observedAt).toBe('0351-01-01T08:00:00.000Z');
    expect(later.towns[0].positions[0].streetRoute!.nextWaypointIndex).toBe(1);
    owner.retire();expect(owner.inspect(f.state)).toMatchObject({kind:'unavailable'});
  });
  it('withholds a mismatched plan and changed canonical identity rather than rendering a substitute',async()=>{
    const f=fixture(),owner=f.owner();await owner.settle(f.ground);
    expect(owner.inspect(f.state)).toMatchObject({kind:'unavailable'});
    f.state={...f.state,townSim:{...f.state.townSim,379:{...f.state.townSim![379],villagers:{}}}};
    expect(owner.inspect(f.state)).toMatchObject({kind:'unavailable'});
    expect(owner.ledger.snapshot()).toEqual([]);
  });
});

describe('mounted resident world owner',()=>{
  it('refuses a retained body ancestry conflict without choosing which saved record to rewrite',async()=>{
    const f=fixture(),original=JSON.stringify(f.state);
    f.ground.buildings[0].occupants=[{burgId:379,id:1,householdMemberId:'b201:head',name:'Ned',race:'Aasimar'} as never];
    const owner=f.owner();await owner.settle(f.ground);
    expect(owner.readObservation()).toBeNull();
    expect(owner.capture(f.state)).toMatchObject({kind:'blocked',message:expect.stringContaining('appearance')});
    expect(owner.ledger.snapshot()).toEqual([]);expect(JSON.stringify(f.state)).toBe(original);
  });
  it('holds accepted feet if later canonical person facts no longer match the same mounted body',async()=>{
    const f=fixture();f.ground.buildings[0].occupants=[{burgId:379,id:1,householdMemberId:'b201:head',name:'Ned',race:'human'} as never];
    const owner=f.owner();await owner.settle(f.ground);owner.ledger.accept(key,pose);
    const town=f.state.townSim![379];f.state={...f.state,townSim:{...f.state.townSim,379:{...town,
      villagers:{...town.villagers,1:{...town.villagers[1],race:'Goliath'}}}}};
    expect(owner.readObservation()).toBeNull();owner.ledger.accept(key,{...pose,xM:99});
    expect(owner.ledger.read(key)).toEqual(pose);
    expect(owner.capture(f.state)).toMatchObject({kind:'blocked'});
  });
  it('withholds initial placement until complete props are hashed, then saves actual accepted feet',async()=>{
    const f=fixture(),owner=f.owner(),stop=registerResidentPhysicalCapture(owner);
    try{
      expect(owner.readObservation()).toBeNull();owner.ledger.accept(key,pose);
      expect(owner.ledger.read(key)).toBeUndefined();
      expect(()=>captureResidentPhysicalGameState(f.state)).toThrow('waiting');
      await owner.settle(f.ground);
      owner.ledger.accept(key,pose,{blocked:true,streetRoute:{sourceKey:'actual-bend',nextWaypointIndex:1}});
      const saved=captureResidentPhysicalGameState(f.state);
      expect(saved.townSim![379].residentPhysicalState!.positions['b201:head']).toMatchObject({...pose,blocked:true,
        observedAt:'0351-01-01T08:00:00.000Z',streetRoute:{nextWaypointIndex:1}});
      expect(f.state.townSim![379].residentPhysicalState).toBeUndefined();
    }finally{stop();owner.retire();}
  });
  it('restores exact feet, facing, cursor and original observation before a resumed actor frame',async()=>{
    const f=fixture(),first=f.owner();await first.settle(f.ground);
    first.ledger.accept(key,pose,{blocked:true,streetRoute:{sourceKey:'bend',nextWaypointIndex:1}});
    const batch=first.capture(f.state);expect(batch.kind).toBe('ready');if(batch.kind!=='ready')throw Error();
    const admission=admitResidentPhysicalState(f.state,batch.batches[0]);if(admission.kind!=='accepted')throw Error();
    f.state={...f.state,...admission.patch,gameTime:new Date('0351-01-01T09:00:00Z')};
    const reloaded=f.owner();expect(reloaded.readObservation()).toBeNull();
    await reloaded.settle(structuredClone(f.ground));
    expect(reloaded.ledger.readReceipt(key)).toEqual(first.ledger.readReceipt(key));
    expect(reloaded.readObservation()!.observedAt).toBe('0351-01-01T09:00:00.000Z');
    // Snapshotting at a later hour must not redated an unseen person's feet.
    const captured=reloaded.capture(f.state);if(captured.kind!=='ready')throw Error();
    expect(captured.batches[0].positions[0].observedAt).toBe('0351-01-01T08:00:00.000Z');
  });
  it('refuses changed geometry and keeps the complete old saved town untouched',async()=>{
    const f=fixture(),first=f.owner();await first.settle(f.ground);first.ledger.accept(key,pose);
    const stop=registerResidentPhysicalCapture(first);f.state=captureResidentPhysicalGameState(f.state);stop();
    const original=JSON.stringify(f.state.townSim),changed=structuredClone(f.ground);
    changed.heights[0]=.01;
    const next=f.owner();await next.settle(changed);
    expect(next.readObservation()).toBeNull();expect(next.ledger.snapshot()).toEqual([]);
    expect(next.capture(f.state)).toMatchObject({kind:'blocked',message:expect.stringContaining('does not match')});
    expect(JSON.stringify(f.state.townSim)).toBe(original);
  });
  it('binds Map entrances, prop solids, door parts and ordered roster provenance',async()=>{
    const f=fixture(),baseline=await residentGroundSignature(f.ground,f.frame);
    for(const change of [
      (g:GroundWorld)=>{g.townPlans![0].streetGraph!.plotEntrances.set(201,{x:9} as never);},
      (g:GroundWorld)=>{g.props.push({id:'new-solid',xM:1} as never);},
      (g:GroundWorld)=>{(g.buildings[0].parts[0] as unknown as {x:number}).x=2;},
      (g:GroundWorld)=>{g.rosters[0].occupants[0].name='Successor';},
      (g:GroundWorld)=>{g.rosters[0].occupants[0].homePlotId=202;},
    ]){const changed=structuredClone(f.ground);change(changed);expect(await residentGroundSignature(changed,f.frame)).not.toBe(baseline);}
    expect(await residentGroundSignature(structuredClone(f.ground),f.frame)).toBe(baseline);
    const later=structuredClone(f.ground);
    later.occupants=[{burgId:379,occupantId:1,name:'Ned',xM:88,zM:42,activity:'out'}];
    expect(await residentGroundSignature(later,f.frame)).toBe(baseline);
  });
  it('waits for normal town registration and retires without admitting a late digest',async()=>{
    const f=fixture(),town=f.state.townSim;f.state={...f.state,townSim:{}};
    const owner=f.owner();await owner.settle(f.ground);expect(owner.readObservation()).toBeNull();
    f.state={...f.state,townSim:town};expect(owner.readObservation()).not.toBeNull();
    const pending=f.owner(),settled=pending.settle(f.ground);pending.retire();await settled;
    expect(pending.readObservation()).toBeNull();
  });
});


describe('historical route context uses the actual complete archived source',()=>{
  it('requires exact archived hash and frame, not a supplied history string',async()=>{
    const f=fixture(),owner=f.owner();await owner.settle(f.ground);owner.ledger.accept(key,pose);const inspection=owner.capture(f.state);
    if(inspection.kind!=='ready')throw Error('No source');
    const source=inspection.batches[0].source,observation={...owner.readObservation()!,compatibleRouteSources:{379:[source.signature]}};
    const before=JSON.stringify(f.state);
    expect(await qualifyResidentStreetHistory(observation,f.ground,[source],f.frame)).toBe(true);
    expect(await qualifyResidentStreetHistory({...observation,compatibleRouteSources:undefined},f.ground,[source],f.frame)).toBe(false);
    const forged=structuredClone(f.ground);(forged.buildings[0].parts[0] as unknown as {x:number}).x=99;
    expect(await qualifyResidentStreetHistory(observation,forged,[source],f.frame)).toBe(false);
    expect(await qualifyResidentStreetHistory(observation,f.ground,[{...source,signature:'0'.repeat(64)}],f.frame)).toBe(false);
    expect(await qualifyResidentStreetHistory(observation,{...f.ground,boundsFeet:{x:0,y:0}},[source],f.frame)).toBe(false);
    expect(JSON.stringify(f.state)).toBe(before);owner.retire();
    expect(await owner.retainHistoricalSource(f.ground)).toBe(false);
  });
});


async function ageHistoryFixture(){
  const f=fixture(),first=f.owner();await first.settle(f.ground);
  const oldSignature=await residentGroundSignature(f.ground,f.frame);
  first.ledger.accept(key,pose,{streetRoute:{sourceKey:JSON.stringify([1,oldSignature,379,'b201:head','0351-01-01T08:00:00Z',201,201,[]]),nextWaypointIndex:1}});
  const capture=first.capture(f.state);if(capture.kind!=='ready')throw Error('capture');
  const kept=admitResidentPhysicalState(f.state,capture.batches[0]);if(kept.kind!=='accepted')throw Error('capture');f.state={...f.state,...kept.patch};first.retire();
  const candidate=structuredClone(f.ground);candidate.rosters[0].occupants[0].ageBand='child';const signature=await residentGroundSignature(candidate,f.frame);
  const {transitionResidentPhysicalSource}=await import('@/systems/worldforge/townsim/residentPhysicalState');
  const town=f.state.townSim[379];town.residentPhysicalState=transitionResidentPhysicalSource(town,{...town.residentPhysicalState!.source,signature},
    {kind:'resident-age-policy',revision:1,burgIds:[379]},'0351-01-01T08:01:00Z');town.residentAgePolicyRevision=1;
  f.state={...JSON.parse(JSON.stringify(f.state)),gameTime:new Date('0351-01-01T08:02:00Z')};
  return{f,candidate,signature,oldSignature};
}
describe('normal age-policy owner reload holds historical routes',()=>{
  it('holds capture and movement until the complete archive qualifies, then retains every original foot and cursor',async()=>{
    const {f,candidate,signature,oldSignature}=await ageHistoryFixture(),before=JSON.stringify(f.state),owner=f.owner();
    let release!:(g:GroundWorld)=>void;const loader=vi.fn(()=>new Promise<GroundWorld>(resolve=>release=resolve));
    const {settleResidentWorldWithHistory}=await import('../residentHistoricalSource');
    const request={wfSeed:17,entryCellId:4529,terrainRevision:2 as const,hour:8,
      townLife:{379:{layoutRevision:2 as const,residentAgePolicyRevision:1 as const,villagers:f.state.townSim[379].villagers}}};
    const settling=settleResidentWorldWithHistory(owner,candidate,request,()=>f.state,async(r,signal)=>{
      expect(signal.aborted).toBe(false);expect(r.townLife![379]).not.toHaveProperty('residentAgePolicyRevision');return loader();
    },new AbortController().signal);
    await vi.waitFor(()=>expect(loader).toHaveBeenCalledTimes(1));
    expect(owner.readObservation()).toBeNull();expect(owner.capture(f.state).kind).toBe('blocked');
    release(structuredClone(f.ground));await settling;
    expect(owner.readObservation()!.sourceIdentity).toBe(signature);
    expect(owner.ledger.readReceipt(key)!.pose).toEqual(pose);
    expect(owner.ledger.readReceipt(key)!.observation!.sourceIdentity).toBe(oldSignature);
    expect(owner.ledger.readReceipt(key)!.streetRoute!.nextWaypointIndex).toBe(1);
    expect(owner.capture(f.state).kind).toBe('ready');expect(JSON.stringify(f.state)).toBe(before);
  });
  it.each(['missing','wrong','retired'])('refuses a %s archive without replacing saved people',async kind=>{
    const {f,candidate}=await ageHistoryFixture(),before=JSON.stringify(f.state),owner=f.owner();
    const load=async()=>{if(kind==='retired')owner.retire();const g=structuredClone(f.ground);if(kind==='wrong')g.heights[0]++;return g;};
    await expect(owner.settle(candidate,kind==='missing'?undefined:{loadHistoricalSource:load})).rejects.toThrow();
    expect(owner.readObservation()).toBeNull();expect(owner.capture(f.state).kind).toBe('blocked');expect(JSON.stringify(f.state)).toBe(before);
  });
});
