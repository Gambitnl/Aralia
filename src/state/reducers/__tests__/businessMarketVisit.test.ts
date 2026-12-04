/** Reducer-level proof that a physical trip publication commits its goods
 * atomically, refuses old world/time observations and cannot double-book a
 * civic counter. Native path following and save/reload remain separate proof. */
import {describe,expect,it} from 'vitest';
import {economyReducer} from '../economyReducer';
import type {GameState} from '../../../types/state';
import type {WorldBusiness} from '../../../types/business';
import type {AppAction} from '../../actionTypes';
import type {BusinessMarketPlan} from '../../../systems/economy/businessMarketVisit';
import {getGameDay} from '../../../utils/core';
const gameTime=new Date('0351-01-01T14:05:00Z'),now=gameTime.getTime();
const point=(xM:number)=>({xM,yM:0,zM:0});
const state=()=>({worldSeed:123,gameTime,currentLocationId:'cell_1',worldBusinesses:{shop:{id:'shop',ownerId:'keeper',ownerType:'npc',
  locationId:'cell_1',burgId:5,plotId:3,stock:[{itemId:'torch',quantity:9}]}}}) as unknown as GameState;
const plan=():BusinessMarketPlan=>({expectedOwnerId:'keeper',worldSeed:123,day:getGameDay(gameTime),holderMemberId:'b2:head',
  sourceId:'burg:5:ward:0:stall:0',sourceSignature:'layout2',shopPosition:point(0),stallPosition:point(1),route:[point(0),point(1)],
  body:{radiusM:.5,heightM:1.8},walkMetersPerSecond:1,capacityLb:40,personalLoadLb:5,load:[{itemId:'torch',quantity:2,shelfQuantity:9}],
  closesAt:now+3_600_000,returnBy:now+7_200_000});
const begin=():AppAction=>({type:'BEGIN_BUSINESS_MARKET_VISIT',payload:{businessId:'shop',plan:plan(),observedAt:now}});
describe('market visit economy commits',()=>{
  it('commits guidance only at current accepted feet and rejects replay or stale time/location',()=>{
    let s=state();s={...s,...economyReducer(s,begin())};
    const old=s.worldBusinesses.shop,visit={...old.marketVisit!,phase:'inbound' as const,position:point(.8),routeIndex:1,
      route:[point(0),point(.5),point(1)]};
    s={...s,worldBusinesses:{shop:{...old,marketVisit:visit}}};
    const action:AppAction={type:'REPLAN_BUSINESS_MARKET_VISIT',payload:{businessId:'shop',visitId:visit.id,revision:visit.revision,
      observedAt:now,proposal:{sourceSignature:'layout2',points:[visit.position,{...point(.4),zM:.8},point(0)],rejoinIndex:0}}};
    const changed=economyReducer(s,action),next={...s,...changed};
    expect(next.worldBusinesses.shop.marketVisit?.revision).toBe(visit.revision+1);
    expect(next.worldBusinesses.shop.marketVisit?.position).toEqual(visit.position);
    expect(next.worldBusinesses.shop.marketVisit?.phase).toBe('inbound');
    expect(next.worldBusinesses.shop.stock).toBe(old.stock);expect(next.worldBusinesses.shop.stockLocations).toBe(old.stockLocations);
    expect(economyReducer(next,action)).toEqual({});
    expect(economyReducer({...s,gameTime:new Date(now+1001)},action)).toEqual({});
    expect(economyReducer({...s,currentLocationId:'other-cell'},action)).toEqual({});
  });
  it('accepts a current physical step overtaken by one passive tick, but refuses a larger clock jump',()=>{
    let s=state();s={...s,...economyReducer(s,begin()),gameTime:new Date(now+120000)};
    const loading=s.worldBusinesses.shop.marketVisit!;
    s={...s,...economyReducer(s,{type:'ADVANCE_BUSINESS_MARKET_VISIT',payload:{businessId:'shop',visitId:loading.id,revision:loading.revision,
      observedAt:s.gameTime.getTime(),observation:{position:point(0),sourceSignature:'layout2',admittedTravelM:0}}})};
    const outbound=s.worldBusinesses.shop.marketVisit!,observedAt=s.gameTime.getTime();
    const action:AppAction={type:'ADVANCE_BUSINESS_MARKET_VISIT',payload:{businessId:'shop',visitId:outbound.id,revision:outbound.revision,
      observedAt,observation:{position:point(.1),routeIndex:1,sourceSignature:'layout2',admittedTravelM:.1}}};
    const accepted=economyReducer({...s,gameTime:new Date(observedAt+1000)},action);
    expect(accepted.worldBusinesses?.shop.marketVisit?.position.xM).toBe(.1);
    expect(accepted.worldBusinesses?.shop.stock![0].quantity).toBe(7);
    expect(economyReducer({...s,gameTime:new Date(observedAt+1001)},action)).toEqual({});
  });
  it('loads the same goods once and rejects a replayed publication',()=>{
    let s=state();s={...s,...economyReducer(s,begin())};const v=s.worldBusinesses.shop.marketVisit!;
    expect(v.phase).toBe('loading');expect(s.worldBusinesses.shop.stock![0].quantity).toBe(9);
    s={...s,gameTime:new Date(now+120000)};
    const action:AppAction={type:'ADVANCE_BUSINESS_MARKET_VISIT',payload:{businessId:'shop',visitId:v.id,revision:v.revision,
      observedAt:s.gameTime.getTime(),observation:{position:point(0),sourceSignature:'layout2',admittedTravelM:0}}};
    s={...s,...economyReducer(s,action)};
    expect(s.worldBusinesses.shop.stock![0].quantity).toBe(7);
    expect(s.worldBusinesses.shop.marketVisit!.phase).toBe('outbound');expect(economyReducer(s,action)).toEqual({});
  });
  it('refuses another world, stale clock and an already reserved civic booth',()=>{
    const s=state(),otherWorld=begin() as Extract<AppAction,{type:'BEGIN_BUSINESS_MARKET_VISIT'}>;
    otherWorld.payload.plan.worldSeed=999;expect(economyReducer(s,otherWorld)).toEqual({});
    expect(economyReducer({...s,gameTime:new Date(now+1000)},begin())).toEqual({});
    const first={...s,...economyReducer(s,begin())};
    first.worldBusinesses.other={...first.worldBusinesses.shop,id:'other',marketVisit:undefined} as WorldBusiness;
    const action=begin() as Extract<AppAction,{type:'BEGIN_BUSINESS_MARKET_VISIT'}>;action.payload.businessId='other';
    expect(economyReducer(first,action)).toEqual({});
  });
});
