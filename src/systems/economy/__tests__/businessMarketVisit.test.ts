/** Checks the conserved trip that the live resident controller commits.
 * These fixtures cannot qualify a physical route or prove played behaviour;
 * they catch duplicated goods, stale saves and clock-based false arrivals. */
import {describe,expect,it} from 'vitest';
import type {WorldBusiness} from '../../../types/business';
import {beginBusinessMarketVisit,advanceBusinessMarketVisit,MARKET_LOAD_MS,MARKET_SETUP_MS,
  MARKET_PACK_MS,MARKET_UNLOAD_MS,type BusinessMarketPlan,type BusinessMarketResult} from '../businessMarketVisit';
import {businessTradingStock,withBusinessTradingStock,marketStockAcceptanceError,validBusinessMarketVisit,replanBusinessMarketVisit,marketRouteContains} from '../businessMarketVisit';

const point=(xM:number)=>({xM,yM:3,zM:4});
const now=-51_000_000_000_000; // The existing campaign calendar predates 1970.
const business=():WorldBusiness=>({id:'shop',name:'Bright Market',locationId:'cell_1378',ownerId:'aldric',ownerType:'npc',
  burgId:511,plotId:31,stock:[{itemId:'torch',quantity:29,priceOverride:.01}],businessType:'general_store',
  daysSinceManaged:0,managerEfficiency:60,metrics:{customerSatisfaction:70,reputation:60,competitorPressure:10,supplyChainHealth:60,staffEfficiency:50},
  supplyContracts:[],dailyCustomers:11,priceMultiplier:1,competitorIds:[],lastDailyReport:{day:1,revenue:0,costs:0,profit:0,
    customersSatisfied:0,customersLost:0,supplyIssues:[],competitorActions:[],staffIssues:[]}});
const plan=():BusinessMarketPlan=>({expectedOwnerId:'aldric',worldSeed:1793990476270,day:123,holderMemberId:'b50:head',
  sourceId:'burg:511:ward:2:stall:0',sourceSignature:'layout2-stall0',shopPosition:point(0),stallPosition:point(2),
  route:[point(0),point(1),point(2)],walkMetersPerSecond:1,body:{radiusM:.45,heightM:1.8},capacityLb:30,personalLoadLb:5,
  load:[{itemId:'torch',quantity:3,shelfQuantity:29}],closesAt:now+3_600_000,returnBy:now+7_200_000});
const accepted=(r:BusinessMarketResult)=>{expect(r.ok).toBe(true);if(!r.ok)throw Error(r.reason);return r.business;};
const begin=()=>accepted(beginBusinessMarketVisit(business(),plan(),now));
function step(b:WorldBusiness,time:number,x=b.marketVisit!.position.xM,index=b.marketVisit!.routeIndex,travel=0){
  const v=b.marketVisit!;
  return advanceBusinessMarketVisit(b,v.id,v.revision,time,{position:point(x),sourceSignature:v.sourceSignature,routeIndex:index,admittedTravelM:travel});
}
const total=(b:WorldBusiness)=>[b.stock!,...Object.values(b.stockLocations??{}).map(l=>l.stock)].flat()
  .filter(l=>l.itemId==='torch').reduce((n,l)=>n+l.quantity,0);
function reachStall(){
  let b=accepted(step(begin(),now+MARKET_LOAD_MS));
  b=accepted(step(b,now+MARKET_LOAD_MS+1000,1,1,1));
  return accepted(step(b,now+MARKET_LOAD_MS+2000,2,2,1));
}

describe('business market visit',()=>{
  it.each(['outbound','inbound'] as const)('replans only future %s guidance without assigning movement, goods or arrival',phase=>{
    const original=begin(),v={...original.marketVisit!,phase,route:[point(0),point(1),point(2),point(3)],stallPosition:point(3),
      routeIndex:phase==='outbound'?1:2,position:point(phase==='outbound'?.5:2.5)};
    const b={...original,marketVisit:v},rejoinIndex=phase==='outbound'?2:1;
    const points=[v.position,{...point(1.5),zM:4.7},v.route[rejoinIndex]];
    const result=accepted(replanBusinessMarketVisit(b,v.id,v.revision,now,{sourceSignature:v.sourceSignature,rejoinIndex,points}));
    expect(result.marketVisit!.position).toEqual(v.position);expect(result.marketVisit!.phase).toBe(phase);
    expect(result.stock).toBe(b.stock);expect(result.stockLocations).toBe(b.stockLocations);
    expect(result.marketVisit!.phaseStartedAt).toBe(v.phaseStartedAt);expect(result.marketVisit!.lastObservedAt).toBe(v.lastObservedAt);
    expect(result.marketVisit!.route[0]).toEqual(v.shopPosition);expect(result.marketVisit!.route.at(-1)).toEqual(v.stallPosition);
    expect(result.marketVisit!.admittedRoute).toEqual(v.route);expect(result.marketVisit!.revision).toBe(v.revision+1);
    const direction=phase==='outbound'?1:-1;
    expect(result.marketVisit!.route[result.marketVisit!.routeIndex-direction]).toEqual(v.position);
    expect(validBusinessMarketVisit(JSON.parse(JSON.stringify(result.marketVisit)))).toBe(true);
    const next=result.marketVisit!;
    expect(advanceBusinessMarketVisit(result,next.id,next.revision,now,{position:next.route[next.routeIndex],
      routeIndex:next.routeIndex,sourceSignature:next.sourceSignature,admittedTravelM:0}).ok).toBe(false);
    // Detouring near the edge never widens the original source corridor.
    expect(marketRouteContains(result.marketVisit!,{...point(1.5),zM:5.5})).toBe(false);
    points[1].xM=999;expect(result.marketVisit!.route.some(p=>p.xM===999)).toBe(false);
    expect(b.marketVisit).toBe(v);
  });
  it('refuses stale, backward, relocated, outside-corridor and destination replans',()=>{
    const b=accepted(step(begin(),now+MARKET_LOAD_MS)),v=b.marketVisit!,proposal={sourceSignature:v.sourceSignature,rejoinIndex:2,points:[v.position,point(2)]};
    const call=(p=proposal,source=b,rev=v.revision)=>replanBusinessMarketVisit(source,v.id,rev,now+MARKET_LOAD_MS,p);
    expect(call(proposal,b,v.revision+1).ok).toBe(false);
    for(const p of [{...proposal,sourceSignature:'other'}, {...proposal,rejoinIndex:0},
      {...proposal,points:[point(.1),point(2)]},{...proposal,points:[v.position,{...point(1),zM:6},point(2)]},
      {...proposal,points:[v.position,point(Infinity),point(2)]}])expect(call(p).ok).toBe(false);
    expect(call(proposal,{...b,marketVisit:{...v,routeIndex:2}}).ok).toBe(false);
    expect(call(proposal,{...b,marketVisit:{...v,phase:'trading'}}).ok).toBe(false);
    expect(total(b)).toBe(29);
  });
  it('retains accepted facing through JSON without moving feet, goods or an older unknown facing',()=>{
    const original=begin(),visit=original.marketVisit!;
    expect(visit.facingY).toBeUndefined();
    const old=accepted(step(original,now));expect(old.marketVisit!.facingY).toBeUndefined();
    const turned=accepted(advanceBusinessMarketVisit(original,visit.id,visit.revision,now,
      {position:visit.position,sourceSignature:visit.sourceSignature,admittedTravelM:0,facingY:1.2}));
    const loaded=JSON.parse(JSON.stringify(turned)) as WorldBusiness;
    expect(validBusinessMarketVisit(loaded.marketVisit!)).toBe(true);
    expect(loaded.marketVisit!.facingY).toBe(1.2);expect(loaded.marketVisit!.position).toEqual(visit.position);
    expect(loaded.marketVisit!.routeIndex).toBe(visit.routeIndex);expect(loaded.marketVisit!.phase).toBe('loading');
    expect(loaded.stock).toEqual(original.stock);expect(loaded.stockLocations).toEqual(original.stockLocations);
    expect(accepted(step(loaded,now)).marketVisit!.facingY).toBe(1.2);
    for(const facingY of [NaN,Infinity,-Infinity]){
      expect(advanceBusinessMarketVisit(loaded,loaded.marketVisit!.id,loaded.marketVisit!.revision,now,
        {position:visit.position,sourceSignature:visit.sourceSignature,admittedTravelM:0,facingY}).ok).toBe(false);
      expect(validBusinessMarketVisit({...loaded.marketVisit!,facingY})).toBe(false);
    }
  });
  it('captures the actual measured preparation facing for a new trip',()=>{
    const p=plan();p.body.footprint={minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:.7};
    const b=accepted(beginBusinessMarketVisit(business(),p,now));
    expect(b.marketVisit!.facingY).toBe(.7);expect(b.stock![0].quantity).toBe(29);
  });
  it('loads, sets up, packs and returns the same goods without changing money or identity',()=>{
    const original=business(),snapshot=structuredClone(original);
    let b=accepted(beginBusinessMarketVisit(original,plan(),now));
    expect(b.stock).toEqual(original.stock);expect(b.marketVisit!.phase).toBe('loading');
    b=accepted(step(b,now+MARKET_LOAD_MS));
    expect(b.stock![0].quantity).toBe(26);expect(b.marketVisit!.phase).toBe('outbound');
    b=accepted(step(b,now+MARKET_LOAD_MS+1000,1,1,1));
    b=accepted(step(b,now+MARKET_LOAD_MS+2000,2,2,1));
    expect(b.marketVisit!.phase).toBe('setting_up');
    b=accepted(step(b,now+MARKET_LOAD_MS+2000+MARKET_SETUP_MS));
    expect(b.marketVisit!.phase).toBe('trading');
    expect(b.stockLocations![b.marketVisit!.stallLocationId].stock[0]).toEqual({itemId:'torch',quantity:3,priceOverride:.01});
    b=accepted(step(b,plan().closesAt));expect(b.marketVisit!.phase).toBe('packing');
    b=accepted(step(b,plan().closesAt+MARKET_PACK_MS));
    expect(b.marketVisit!.phase).toBe('inbound');
    b=accepted(step(b,plan().closesAt+MARKET_PACK_MS+1000,1,1,1));
    b=accepted(step(b,plan().closesAt+MARKET_PACK_MS+2000,0,0,1));
    expect(b.marketVisit!.phase).toBe('unloading');
    b=accepted(step(b,plan().closesAt+MARKET_PACK_MS+2000+MARKET_UNLOAD_MS));
    expect(b.marketVisit!.phase).toBe('complete');expect(total(b)).toBe(29);
    expect(b.stock).toEqual(original.stock);expect(b.ownerId).toBe(original.ownerId);
    expect(b.lastDailyReport).toEqual(original.lastDailyReport);expect(b.tradeAccounts).toBeUndefined();
    expect(original).toEqual(snapshot);
  });
  it('does not turn a time jump into travel or stall stock',()=>{
    const b=accepted(step(begin(),now+MARKET_LOAD_MS));
    const held=accepted(step(b,plan().closesAt));
    expect(held.marketVisit!.position).toEqual(point(0));expect(held.marketVisit!.phase).toBe('outbound');
    expect(held.stockLocations![held.marketVisit!.stallLocationId].stock).toEqual([]);
    expect(step(held,plan().closesAt+1000,2,2,0).ok).toBe(false);
  });
  it('keeps a late physical arrival closed and brings the carried load home',()=>{
    let b=reachStall();b=accepted(step(b,plan().closesAt+MARKET_SETUP_MS));
    expect(b.marketVisit!.phase).toBe('inbound');
    expect(b.stockLocations![b.marketVisit!.stallLocationId].stock).toEqual([]);expect(total(b)).toBe(29);
  });
  it.each([[10 * 60_000 - 1, 'inbound'], [10 * 60_000, 'trading']] as const)(
    'with %i ms remaining at observed setup, changes to %s without losing goods',
    (remaining, phase) => {
      const arrived=reachStall(), v=arrived.marketVisit!;
      const b=accepted(step(arrived,plan().closesAt-remaining));
      expect(b.marketVisit!.phase).toBe(phase);
      expect(b.stockLocations![v.stallLocationId].stock).toHaveLength(phase==='trading'?1:0);
      expect(b.stockLocations![v.loadLocationId].stock.reduce((quantity, line) => quantity + line.quantity, 0)).toBe(phase==='inbound'?3:0);
      expect(total(b)).toBe(29);
    },
  );

  it('refuses replay and a different keeper after JSON reload',()=>{
    const b=begin(),v=b.marketVisit!,loaded=JSON.parse(JSON.stringify(accepted(step(b,now+MARKET_LOAD_MS)))) as WorldBusiness;
    const before=structuredClone(loaded);
    expect(advanceBusinessMarketVisit(loaded,v.id,v.revision,now+MARKET_LOAD_MS,{position:point(0),sourceSignature:v.sourceSignature,admittedTravelM:0}).ok).toBe(false);
    expect(step({...loaded,ownerId:'heir'},now+MARKET_LOAD_MS+1000).ok).toBe(false);
    expect(loaded).toEqual(before);expect(total(loaded)).toBe(29);
  });
  it('does not duplicate or overwrite occupied carried stores',()=>{
    const b=begin();expect(beginBusinessMarketVisit(b,plan(),now).ok).toBe(false);
    delete b.marketVisit;b.stockLocations![`market-load:511:b50:head`].stock=[{itemId:'torch',quantity:1}];
    expect(beginBusinessMarketVisit(b,plan(),now).ok).toBe(false);
  });
  it('refuses a load changed by a real shop transaction during preparation',()=>{
    const b=begin();b.stock![0].quantity=28;const before=structuredClone(b);
    expect(step(b,now+MARKET_LOAD_MS).ok).toBe(false);expect(b).toEqual(before);
  });
  it.each(['capacity','source','time','body'] as const)('refuses invalid %s admission without touching shelves',kind=>{
    const b=business(),p=plan();
    if(kind==='capacity')p.capacityLb=6;
    if(kind==='source')p.sourceId='burg:999:ward:2:stall:0';
    if(kind==='time')p.returnBy=p.closesAt;
    if(kind==='body')p.body.radiusM=0;
    expect(beginBusinessMarketVisit(b,p,now).ok).toBe(false);expect(total(b)).toBe(29);expect(b.marketVisit).toBeUndefined();
  });
  it('refuses skipped waypoints and stale source geometry',()=>{
    const b=accepted(step(begin(),now+MARKET_LOAD_MS)),v=b.marketVisit!;
    expect(step(b,now+MARKET_LOAD_MS+1000,0,2,0).ok).toBe(false);
    expect(advanceBusinessMarketVisit(b,v.id,v.revision,now+MARKET_LOAD_MS+1000,{position:point(0),sourceSignature:'layout3',admittedTravelM:0}).ok).toBe(false);
  });
  it('exposes only the attended phase and selected store, keeping shop shelves separate',()=>{
    let b=reachStall();const v=b.marketVisit!,ref={stockLocationId:v.stallLocationId,marketVisitId:v.id};
    expect(businessTradingStock(b,ref,v.worldSeed,b.marketVisit!.lastObservedAt)).toBeUndefined();
    b=accepted(step(b,b.marketVisit!.lastObservedAt+MARKET_SETUP_MS));
    const stock=businessTradingStock(b,ref,v.worldSeed,b.marketVisit!.lastObservedAt)!;
    expect(stock[0].quantity).toBe(3);expect(businessTradingStock(b,undefined,v.worldSeed,b.marketVisit!.lastObservedAt)).toBeUndefined();
    const sold=withBusinessTradingStock(b,ref,[{...stock[0],quantity:2}]);
    expect(sold.stock![0].quantity).toBe(26);expect(total(sold)).toBe(28);
    expect(businessTradingStock(sold,{...ref,marketVisitId:'old-visit'},v.worldSeed,b.marketVisit!.lastObservedAt)).toBeUndefined();
    expect(businessTradingStock(sold,ref,v.worldSeed,plan().closesAt)).toBeUndefined();
  });
  it('refuses unfamiliar or overloaded return goods before a stall pays for them',()=>{
    let b=reachStall();b=accepted(step(b,b.marketVisit!.lastObservedAt+MARKET_SETUP_MS));
    const v=b.marketVisit!,ref={stockLocationId:v.stallLocationId,marketVisitId:v.id};
    expect(marketStockAcceptanceError(b,ref,'torch',v.worldSeed,v.lastObservedAt)).toBeNull();
    expect(marketStockAcceptanceError(b,ref,'club',v.worldSeed,v.lastObservedAt)).toContain('shop instead');
    b={...b,marketVisit:{...v,capacityLb:8}};
    expect(marketStockAcceptanceError(b,ref,'torch',v.worldSeed,v.lastObservedAt)).toContain('cannot carry');
  });
});
