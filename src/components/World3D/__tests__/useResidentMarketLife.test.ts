/** Real household readers exercise source forwarding and contact freshness.
 * Physical admission is isolated here; these tests never grant a trip, move
 * an actor, change goods, or substitute for native route/arrival verification. */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {renderHook} from '@testing-library/react';
import type {GameState} from '../../../types/state';
import type {GroundWorld} from '../../../systems/worldforge/bridge/groundChunkLoader';
import type {ActorBody} from '../actorPersonalSpace';
import type {PhysicalMerchantContact} from '../physicalMerchantAccess';
import type {ReadResidentPick} from '../groundResidentInteraction';
import type {BusinessMarketVisit} from '../../../types/business';
import {beginBusinessMarketVisit,type BusinessMarketDetour} from '../../../systems/economy/businessMarketVisit';
import {townBuildingVisit} from '../../../systems/worldforge/town/townBuildingVisit';
import * as townVisits from '../../../systems/worldforge/town/townBuildingVisit';
import {householdMemberIdentity} from '../../../systems/worldforge/town/householdBrief';
import {DAYS_PER_YEAR} from '../../../systems/worldforge/townsim/constants';
import {getGameDay} from '../../../utils/core';
import {useResidentMarketLife} from '../useResidentMarketLife';

const {validate}=vi.hoisted(()=>({validate:vi.fn((..._args:unknown[])=>undefined as string|undefined)}));
vi.mock('../physicalMerchantAccess',()=>({physicalMerchantIdentityError:validate}));

function fixture(){
  const worldSeed=1793146029630,burgId=10,homePlotId=2,plotId=48;
  const home=townBuildingVisit(worldSeed,burgId,homePlotId,undefined,undefined,1).household!;
  const memberId=householdMemberIdentity(home,0),head=home.members[0];
  const gameTime=new Date('0351-01-01T09:00:00Z');
  const person={occupantId:9001,householdMemberId:memberId,name:head.name,race:'Goliath',homePlotId,
    bornDay:getGameDay(gameTime)-35*DAYS_PER_YEAR+1};
  const state={worldSeed,gameTime,townSim:{[burgId]:{layoutRevision:1,villagers:{9001:person}}},
    generatedNpcs:{keeper:{id:'keeper'}},worldBusinesses:{shop:{id:'shop',burgId,plotId,ownerType:'npc',ownerId:'keeper'}}} as unknown as GameState;
  const ground={boundsFeet:{},rosters:[{burgId,occupants:[{id:9001,name:person.name,householdMemberId:memberId,
    homePlotId,workPlotId:plotId,ageBand:'adult',occupation:'artisan'}]}],townPlans:[{burgId,plan:{civicGrounds:[]}}]} as unknown as GroundWorld;
  const read:ReadResidentPick=()=>({memberId,siteId:`wf-plot-${burgId}-${plotId}`,activity:'work',streetOwned:false,
    pose:{xM:0,yM:0,zM:0},transform:{groupX:0,groupZ:0,surfaceY:0,rotationY:0,doorZSign:-1}});
  return {state,groundRef:{current:ground},burgId,read};
}

function resumableTrip(state:GameState):BusinessMarketVisit {
  return {id:'resumed',day:getGameDay(state.gameTime),worldSeed:state.worldSeed,sourceId:'stall',phase:'outbound',
    sourceSignature:JSON.stringify([1,'stall',[]])} as BusinessMarketVisit;
}
function activeFixture(){
  const data=fixture();
  data.state.worldBusinesses.shop={...data.state.worldBusinesses.shop,marketVisit:resumableTrip(data.state)};
  return data;
}

describe('market household contact freshness',()=>{
  beforeEach(()=>validate.mockClear());
  it('does not rebuild dormant dawn contacts but still binds a resumed visit at dawn',()=>{
    const {state,groundRef,burgId,read}=fixture(),dispatch=vi.fn(),liveRead=vi.fn(read);
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    const build=vi.spyOn(townVisits,'townBuildingVisit');
    validate.mockReturnValue('unavailable contact');
    try{
      for(let i=0;i<5;i++)result.current.prepare(burgId,liveRead,{} as ActorBody);
      expect(liveRead).toHaveBeenCalledTimes(5); // Existing reader side effects remain.
      expect(build.mock.calls.length).toBe(0);
      expect(validate.mock.calls.length).toBe(0);
      const visit=resumableTrip(state),shop=state.worldBusinesses.shop;
      rerender({state:{...state,worldBusinesses:{shop:{...shop,marketVisit:{...visit,phase:'complete'}}}}});
      result.current.prepare(burgId,liveRead,{} as ActorBody);
      expect(build.mock.calls.length).toBe(0);
      expect(validate.mock.calls.length).toBe(0);
      validate.mockReturnValue(undefined);
      rerender({state:{...state,worldBusinesses:{shop:{...shop,marketVisit:visit}}}});
      result.current.prepare(burgId,liveRead,{} as ActorBody);
      expect(build.mock.calls.length).toBe(2);
      expect(validate.mock.calls.length).toBe(1);
      const contact=validate.mock.lastCall?.[1] as PhysicalMerchantContact;
      const nextRead=vi.fn(read);
      result.current.prepare(burgId,nextRead,{} as ActorBody);
      expect(contact.read).toBe(nextRead);
      expect(build.mock.calls.length).toBe(2);
      expect(result.current.permitted(visit)).toBe(true);
      expect(dispatch).not.toHaveBeenCalled();
    }finally{build.mockRestore();validate.mockReturnValue(undefined);}
  });

  it('builds a new contact only during its existing afternoon work window',()=>{
    const {state,groundRef,burgId,read}=fixture(),dispatch=vi.fn();
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    const build=vi.spyOn(townVisits,'townBuildingVisit');
    try{
      rerender({state:{...state,gameTime:new Date('0351-01-01T14:30:00Z')}});
      const notAtWork:ReadResidentPick=()=>({...read()!,activity:'home'});
      result.current.prepare(burgId,notAtWork,{} as ActorBody);
      expect(build.mock.calls.length).toBe(0);
      result.current.prepare(burgId,read,{} as ActorBody);
      expect(build.mock.calls.length).toBe(2);
      expect(dispatch).not.toHaveBeenCalled();
    }finally{build.mockRestore();}
  });

  it('revalidates the same resident after canonical ancestry changes without starting a market trip',()=>{
    const {state,groundRef,burgId,read}=activeFixture(),dispatch=vi.fn(),before=JSON.stringify(state);
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    result.current.prepare(burgId,read,{} as ActorBody);
    const first=validate.mock.lastCall?.[1] as PhysicalMerchantContact;
    expect(first.visit.household?.members[0]).toMatchObject({name:state.townSim[burgId].villagers[9001].name,race:'Goliath'});
    const town=state.townSim[burgId];
    const next={...state,townSim:{[burgId]:{...town,villagers:{9001:{...town.villagers[9001],race:'Dwarf'}}}}};
    rerender({state:next});result.current.prepare(burgId,read,{} as ActorBody);
    const refreshed=validate.mock.lastCall?.[1] as PhysicalMerchantContact;
    expect(refreshed.visit.household?.members[0].race).toBe('Dwarf');
    expect(validate).toHaveBeenCalledTimes(2);expect(dispatch).not.toHaveBeenCalled();
    expect(JSON.stringify(state)).toBe(before);
  });

  it('refreshes the visit on the next day even with the same town reference',()=>{
    const {state,groundRef,burgId,read}=activeFixture(),dispatch=vi.fn();
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    result.current.prepare(burgId,read,{} as ActorBody);
    expect((validate.mock.lastCall?.[1] as PhysicalMerchantContact).visit.household?.members[0].age).toBe(34);
    rerender({state:{...state,gameTime:new Date('0351-01-02T09:00:00Z')}});
    result.current.prepare(burgId,read,{} as ActorBody);
    expect((validate.mock.lastCall?.[1] as PhysicalMerchantContact).visit.household?.members[0].age).toBe(35);
    expect(validate).toHaveBeenCalledTimes(2);expect(dispatch).not.toHaveBeenCalled();
  });

  it('holds progress and goods publication until a changed household is revalidated',()=>{
    const {state,groundRef,burgId,read}=fixture(),dispatch=vi.fn();
    const trip={id:'trip',worldSeed:state.worldSeed,sourceId:'stall',phase:'outbound',
      sourceSignature:JSON.stringify([1,'stall',[]])} as BusinessMarketVisit;
    state.worldBusinesses.shop={...state.worldBusinesses.shop,marketVisit:trip};
    const before=JSON.stringify(state);
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    result.current.prepare(burgId,read,{} as ActorBody);
    const town=state.townSim[burgId];
    const next={...state,townSim:{[burgId]:{...town,villagers:{9001:{...town.villagers[9001],race:'Dwarf'}}}}};
    rerender({state:next});
    expect(result.current.permitted(trip)).toBe(false);
    expect(result.current.publish(trip,{xM:0,yM:0,zM:0},0,0)).toBe(false);
    expect(result.current.replan(trip,{} as BusinessMarketDetour)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
  });

  it('keeps the existing contact across unrelated town updates',()=>{
    const {state,groundRef,burgId,read}=activeFixture(),dispatch=vi.fn();
    const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),{initialProps:{state}});
    result.current.prepare(burgId,read,{} as ActorBody);
    rerender({state:{...state,townSim:{[burgId]:{...state.townSim[burgId],prosperity:80}}}});
    result.current.prepare(burgId,read,{} as ActorBody);
    expect(validate).toHaveBeenCalledTimes(1);expect(dispatch).not.toHaveBeenCalled();
  });
});


it('validates routes only for matching live identities and refuses duplicate valid visits',()=>{
  const {state,groundRef,burgId,read}=fixture(),dispatch=vi.fn();
  const memberId=read()!.memberId;
  const start={xM:0,yM:0,zM:0},end={xM:2,yM:0,zM:0};
  const admitted=beginBusinessMarketVisit({...state.worldBusinesses.shop,stock:[{itemId:'torch',quantity:1,priceOverride:1}]},{
    expectedOwnerId:'keeper',worldSeed:state.worldSeed,day:getGameDay(state.gameTime),holderMemberId:memberId,
    sourceId:'burg:10:ward:2:stall:0',sourceSignature:'layout1-stall0',shopPosition:start,stallPosition:end,
    route:[start,end],walkMetersPerSecond:1,body:{radiusM:.45,heightM:1.8},capacityLb:30,personalLoadLb:5,
    load:[{itemId:'torch',quantity:1,shelfQuantity:1}],closesAt:state.gameTime.getTime()+3600000,returnBy:state.gameTime.getTime()+7200000,
  },state.gameTime.getTime());
  if(!admitted.ok) throw new Error(admitted.reason);
  const business=admitted.business,visit=business.marketVisit!;
  const route=vi.fn(()=>visit.route);
  const unrelated=(patch:Partial<BusinessMarketVisit>)=>({...visit,...patch,get route(){return route();}});
  const seed=state.worldSeed;
  const worldBusinesses={
    shop:business,
    otherMember:{...business,marketVisit:unrelated({holderMemberId:'other'})},
    otherSeed:{...business,marketVisit:unrelated({worldSeed:seed+1})},
    otherOwner:{...business,marketVisit:unrelated({ownerId:'former-keeper'})},
    otherBurg:{...business,burgId:burgId+1,marketVisit:unrelated({})},
    completed:{...business,marketVisit:unrelated({phase:'complete'})},
    invalidMatch:{...business,marketVisit:{...visit,route:[]}},
  };
  const {result,rerender}=renderHook(({state})=>useResidentMarketLife(state,dispatch,groundRef,undefined,false),
    {initialProps:{state:{...state,worldBusinesses}}});
  expect(result.current.read(burgId,memberId)).toBe(visit);
  const unmatchedRouteTouches=route.mock.calls.length;
  rerender({state:{...state,worldBusinesses:{...worldBusinesses,duplicate:{...business,marketVisit:{...visit}}}}});
  expect(result.current.read(burgId,memberId)).toBeNull();
  expect(result.current.read(undefined,memberId)).toBeNull();
  expect(dispatch).not.toHaveBeenCalled();
  expect(unmatchedRouteTouches).toBe(0);
  expect(route).not.toHaveBeenCalled();
});
