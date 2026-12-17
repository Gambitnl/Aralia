/**
 * Keeps one resident's market trip and this business's existing goods together.
 * The physical controller reports accepted steps and arrivals; this module
 * never moves a person or infers arrival from a schedule or elapsed travel time.
 * Loading, setup, packing and unloading consume game time at their real sites.
 * Each transfer reuses moveBusinessStock, so a refused/stale trip cannot copy
 * shop goods into a stall. The economy reducer owns committing the result.
 * Live identity, capacity evidence, source/route admission and movement remain
 * the caller's required authorities; a saved receipt is not trade permission.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 07:27:11
 * Dependents: components/World3D/InteriorOccupants.tsx, components/World3D/residentMarketDetour.ts, components/World3D/useResidentMarketLife.ts, hooks/actions/handleMerchantInteraction.ts, state/reducers/economyReducer.ts, state/reducers/merchantTransactions.ts, systems/economy/businessAttendance.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {BusinessMarketPoint, BusinessMarketVisit, WorldBusiness, BusinessStockEntry} from '../../types/business';
import {ALL_ITEMS} from '../../data/items';
import {isCurrencyItemId} from '../../utils/character/coinPurseUtils';
import {moveBusinessStock, type BusinessStockAddress} from './businessStockLocations';

export const MARKET_LOAD_MS = 2 * 60_000;
export const MARKET_SETUP_MS = 3 * 60_000;
export const MARKET_PACK_MS = 2 * 60_000;
export const MARKET_UNLOAD_MS = 2 * 60_000;
const MIN_TRADE_MS = 10 * 60_000;
const ARRIVAL_M = .15;
const EPS = 1e-7;

export type BusinessMarketPlan = Pick<BusinessMarketVisit, 'worldSeed'|'day'|'holderMemberId'|'sourceId'
  |'sourceSignature'|'shopPosition'|'stallPosition'|'route'|'walkMetersPerSecond'|'body'
  |'capacityLb'|'personalLoadLb'|'load'|'closesAt'|'returnBy'> & {expectedOwnerId:string};
export type BusinessMarketResult = {ok:true;business:WorldBusiness} | {ok:false;reason:string};
export interface BusinessMarketObservation {
  position: BusinessMarketPoint;
  sourceSignature: string;
  /** Distance actually admitted by the shared walking owner since publication.
   * A clock jump never supplies this allowance. Publish at least once a second. */
  admittedTravelM: number;
  routeIndex?: number;
  /** Actual accepted body facing, never a proposed route heading. */
  facingY?: number;
}
export interface BusinessMarketDetour {
  sourceSignature:string;
  /** Accepted current feet through a clear, forward rejoin of the old route.
   * This is a walking proposal, not travel already performed. */
  points:BusinessMarketPoint[];
  rejoinIndex:number;
}

/** The admitted trip corridor stays the authority while avoiding a bystander.
 * Replanning must not grow permission into another building or private room. */
export function marketRouteContains(visit:BusinessMarketVisit,p:BusinessMarketPoint):boolean {
  const width=Math.max(.8,visit.body.radiusM*2);
  const source=visit.admittedRoute??visit.route;
  return finitePoint(p)&&source.some((b,i)=>{
    if(!i)return false;const a=source[i-1],dx=b.xM-a.xM,dz=b.zM-a.zM;
    const t=Math.max(0,Math.min(1,((p.xM-a.xM)*dx+(p.zM-a.zM)*dz)/(dx*dx+dz*dz||1)));
    return Math.hypot(p.xM-a.xM-t*dx,p.zM-a.zM-t*dz)<=width;
  });
}

/** Replace only future intermediate guidance. Identity, accepted feet, phase,
 * goods, deadlines and both real destinations remain unchanged. Live geometry
 * admission belongs to the existing navigator; every later step still walks. */
export function replanBusinessMarketVisit(business:WorldBusiness,id:string,revision:number,now:number,
  proposal:BusinessMarketDetour):BusinessMarketResult {
  const visit=business.marketVisit;
  if(!visit||!validBusinessMarketVisit(visit)||visit.id!==id||visit.revision!==revision||visit.ownerId!==business.ownerId)return {ok:false,reason:'stale'};
  const direction=visit.phase==='outbound'?1:visit.phase==='inbound'?-1:0,index=visit.routeIndex,rejoin=proposal.rejoinIndex;
  if(!direction||index===0||index===visit.route.length-1)return {ok:false,reason:'destination'};
  if(!Number.isFinite(now)||now<visit.lastObservedAt||proposal.sourceSignature!==visit.sourceSignature
    ||!Number.isInteger(rejoin)||rejoin<0||rejoin>=visit.route.length||(rejoin-index)*direction<=0
    ||!Array.isArray(proposal.points)||proposal.points.length<2||proposal.points.length>512
    ||!proposal.points.every(p=>finitePoint(p)&&marketRouteContains(visit,p))
    ||distance(proposal.points[0],visit.position)>EPS||distance(proposal.points.at(-1)!,visit.route[rejoin])>EPS)
    return {ok:false,reason:'detour'};
  const points=proposal.points.map(p=>({...p}));
  const route=direction===1?[...visit.route.slice(0,index),...points,...visit.route.slice(rejoin+1)]
    :[...visit.route.slice(0,rejoin),...points.reverse(),...visit.route.slice(index+1)];
  const routeIndex=direction===1?index+1:rejoin+points.length-2;
  if(route.length>512||distance(route[0],visit.shopPosition)>EPS||distance(route.at(-1)!,visit.stallPosition)>EPS)
    return {ok:false,reason:'detour'};
  return {ok:true,business:{...business,marketVisit:{...visit,route,routeIndex,
    admittedRoute:(visit.admittedRoute??visit.route).map(p=>({...p})),revision:visit.revision+1}}};
}
const finitePoint = (p: BusinessMarketPoint) => p && [p.xM,p.yM,p.zM].every(Number.isFinite);
const distance = (a:BusinessMarketPoint,b:BusinessMarketPoint) => Math.hypot(a.xM-b.xM,a.yM-b.yM,a.zM-b.zM);
const count = (n:number) => Number.isSafeInteger(n) && n>=0;
const fail = (reason:string):BusinessMarketResult => ({ok:false,reason});
const empty = (stock: WorldBusiness['stock']) => Array.isArray(stock) && stock.every(line=>line && count(line.quantity) && line.quantity===0);

/** A window selects one real store. It never copies the stall onto the shop
 * shelf or turns a saved market phase into permission for remote trading. The
 * caller must separately recheck its live physical keeper contact. */
export interface BusinessMarketStockRef {stockLocationId?:string;marketVisitId?:string}
export function businessTradingStock(business:WorldBusiness,ref:BusinessMarketStockRef|undefined,
  worldSeed:number,now:number):BusinessStockEntry[]|undefined {
  const visit=business.marketVisit;
  if(!ref?.stockLocationId&&!ref?.marketVisitId)return visit&&visit.phase!=='complete'?undefined:business.stock;
  if(!visit||!validBusinessMarketVisit(visit)||visit.id!==ref.marketVisitId||visit.worldSeed!==worldSeed
    ||visit.ownerId!==business.ownerId||visit.phase!=='trading'||!Number.isFinite(now)
    ||now<visit.phaseStartedAt||now>=visit.closesAt||ref.stockLocationId!==visit.stallLocationId)return undefined;
  const location=business.stockLocations?.[visit.stallLocationId];
  return location?.kind==='market_stall'&&location.holderMemberId===visit.holderMemberId&&location.sourceId===visit.sourceId?location.stock:undefined;
}
export function withBusinessTradingStock(business:WorldBusiness,ref:BusinessMarketStockRef|undefined,stock:BusinessStockEntry[]):WorldBusiness {
  if(!ref?.stockLocationId)return {...business,stock};
  const location=business.stockLocations![ref.stockLocationId];
  return {...business,stockLocations:{...business.stockLocations,[ref.stockLocationId]:{...location,stock}}};
}
/** This portable counter accepts only the compact goods admitted in its load,
 * and only while their return load still fits the same keeper. Refusal happens
 * before the party is paid, so packing cannot strand an oversized purchase. */
export function marketStockAcceptanceError(business:WorldBusiness,ref:BusinessMarketStockRef|undefined,
  itemId:string,worldSeed:number,now:number):string|null {
  if(!ref?.stockLocationId)return null;
  const stock=businessTradingStock(business,ref,worldSeed,now),visit=business.marketVisit!,item=ALL_ITEMS[itemId];
  if(!stock)return 'This stall is no longer trading.';
  if(!visit.load.some(l=>l.itemId===itemId)||!item||typeof item.weight!=='number'||!Number.isFinite(item.weight))
    return 'The keeper cannot carry that item back from this stall. Offer it at the shop instead.';
  const carried=business.stockLocations?.[visit.loadLocationId]?.stock??[];
  let weight=visit.personalLoadLb+item.weight;
  for(const line of [...stock,...carried]){
    const catalog=ALL_ITEMS[line.itemId];
    if(typeof catalog?.weight!=='number'||!Number.isFinite(catalog.weight))return 'The return load cannot be verified.';
    weight+=catalog.weight*line.quantity;
  }
  return weight>visit.capacityLb?'The keeper cannot carry any more goods home.':null;
}
export function validBusinessMarketVisit(visit:BusinessMarketVisit):boolean {
  const body=visit?.body,box=body?.footprint;
  return !!visit&&typeof visit.id==='string'&&visit.id.length>0&&typeof visit.ownerId==='string'&&visit.ownerId.length>0
    &&typeof visit.holderMemberId==='string'&&visit.holderMemberId.length>0&&Number.isSafeInteger(visit.worldSeed)&&Number.isSafeInteger(visit.day)
    &&['loading','outbound','setting_up','trading','packing','inbound','unloading','complete','held'].includes(visit.phase)
    &&count(visit.revision)&&visit.revision<Number.MAX_SAFE_INTEGER&&count(visit.routeIndex)
    &&Array.isArray(visit.route)&&visit.route.length>=2&&visit.route.length<=512&&visit.route.every(finitePoint)
    &&finitePoint(visit.shopPosition)&&finitePoint(visit.stallPosition)
    &&(visit.admittedRoute===undefined||Array.isArray(visit.admittedRoute)&&visit.admittedRoute.length>=2&&visit.admittedRoute.length<=512
      &&visit.admittedRoute.every(finitePoint)&&distance(visit.admittedRoute[0],visit.shopPosition)<=EPS&&distance(visit.admittedRoute.at(-1)!,visit.stallPosition)<=EPS)
    &&visit.routeIndex<visit.route.length&&finitePoint(visit.position)&&finitePoint(visit.shopPosition)&&finitePoint(visit.stallPosition)
    &&(visit.facingY===undefined||Number.isFinite(visit.facingY))
    &&[visit.startedAt,visit.phaseStartedAt,visit.lastObservedAt,visit.closesAt,visit.returnBy].every(Number.isFinite)
    &&visit.phaseStartedAt>=visit.startedAt&&visit.lastObservedAt>=visit.phaseStartedAt
    &&Number.isFinite(visit.walkMetersPerSecond)&&visit.walkMetersPerSecond>0
    &&Number.isFinite(visit.capacityLb)&&visit.capacityLb>0&&Number.isFinite(visit.personalLoadLb)&&visit.personalLoadLb>=0
    &&visit.closesAt>visit.startedAt&&visit.returnBy>visit.closesAt
    &&typeof visit.sourceSignature==='string'&&visit.sourceSignature.length>0&&/^burg:\d+:ward:\d+:stall:\d+$/.test(visit.sourceId)
    &&typeof visit.loadLocationId==='string'&&typeof visit.stallLocationId==='string'&&visit.loadLocationId!==visit.stallLocationId
    &&Array.isArray(visit.load)&&visit.load.length>0&&visit.load.every(l=>l&&typeof l.itemId==='string'&&count(l.quantity)&&l.quantity>0&&count(l.shelfQuantity)&&l.shelfQuantity>=l.quantity)
    &&new Set(visit.load.map(l=>l.itemId)).size===visit.load.length
    &&!!body&&[body.radiusM,body.heightM].every(n=>Number.isFinite(n)&&n>0)
    &&Number.isFinite(body.marginM??0)&&(body.marginM??0)>=0
    &&(!box||[box.minXM,box.maxXM,box.minZM,box.maxZM,box.yawRad].every(Number.isFinite)&&box.minXM<box.maxXM&&box.minZM<box.maxZM)
    &&distance(visit.route[0],visit.shopPosition)<=EPS&&distance(visit.route.at(-1)!,visit.stallPosition)<=EPS;
}

/** Plan admission creates only empty counted stores. The normal physical
 * origin, actual adult keeper and measured load must be verified before call. */
export function beginBusinessMarketVisit(business:WorldBusiness,plan:BusinessMarketPlan,now:number):BusinessMarketResult {
  if(business.ownerType!=='npc'||!business.ownerId||business.ownerId!==plan.expectedOwnerId
    ||!Number.isSafeInteger(business.burgId)||!Number.isSafeInteger(business.plotId)
    ||!Number.isSafeInteger(plan.worldSeed)||!Number.isSafeInteger(plan.day)
    ||!plan.holderMemberId?.trim()||!plan.sourceSignature?.trim()) return fail('owner');
  const feature=/^burg:(\d+):ward:(\d+):stall:(\d+)$/.exec(plan.sourceId);
  if(!feature||Number(feature[1])!==business.burgId
    ||plan.sourceId!==`burg:${Number(feature[1])}:ward:${Number(feature[2])}:stall:${Number(feature[3])}`)return fail('source');
  const previous=business.marketVisit;
  if(previous&&(previous.phase!=='complete'||previous.day===plan.day))return fail('already-planned');
  if(!Number.isFinite(now)||!Number.isFinite(plan.closesAt)||!Number.isFinite(plan.returnBy)
    ||!finitePoint(plan.shopPosition)||!finitePoint(plan.stallPosition)
    ||!Array.isArray(plan.route)||plan.route.length<2||plan.route.length>512
    ||!plan.route.every(finitePoint)||distance(plan.route[0],plan.shopPosition)>EPS
    ||distance(plan.route.at(-1)!,plan.stallPosition)>EPS
    ||!Number.isFinite(plan.walkMetersPerSecond)||plan.walkMetersPerSecond<=0)return fail('route');
  const walkMs=plan.route.slice(1).reduce((sum,p,i)=>sum+distance(plan.route[i],p),0)/plan.walkMetersPerSecond*1000;
  if(!(walkMs>0)||now+MARKET_LOAD_MS+walkMs+MARKET_SETUP_MS+MIN_TRADE_MS>plan.closesAt
    ||plan.closesAt+MARKET_PACK_MS+walkMs+MARKET_UNLOAD_MS>plan.returnBy)return fail('time');
  const {body}=plan;
  if(!body||![body.radiusM,body.heightM].every(n=>Number.isFinite(n)&&n>0)
    ||!Number.isFinite(body.marginM??0)||(body.marginM??0)<0)return fail('body');
  const box=body.footprint;
  if(box&&(![box.minXM,box.maxXM,box.minZM,box.maxZM,box.yawRad].every(Number.isFinite)
    ||box.minXM>=box.maxXM||box.minZM>=box.maxZM))return fail('body');
  if(!Number.isFinite(plan.capacityLb)||plan.capacityLb<=0
    ||!Number.isFinite(plan.personalLoadLb)||plan.personalLoadLb<0
    ||!Array.isArray(plan.load)||!plan.load.length)return fail('capacity');
  const selected=new Set<string>();let weight=plan.personalLoadLb;
  for(const line of plan.load){
    const item=ALL_ITEMS[line.itemId],shelf=business.stock?.find(s=>s.itemId===line.itemId);
    if(selected.has(line.itemId)||isCurrencyItemId(line.itemId)||!item||item.type==='service'
      ||typeof item.weight!=='number'||!Number.isFinite(item.weight)||item.weight<0||!count(line.quantity)||line.quantity===0
      ||!count(line.shelfQuantity)||line.shelfQuantity<line.quantity||shelf?.quantity!==line.shelfQuantity)return fail('stock');
    selected.add(line.itemId);weight+=item.weight*line.quantity;
  }
  if(!Number.isFinite(weight)||weight>plan.capacityLb+EPS)return fail('capacity');
  const loadLocationId=`market-load:${business.burgId}:${plan.holderMemberId}`;
  const stallLocationId=`market-stall:${plan.sourceId}`;
  const residentSource=`resident:${business.burgId}:${plan.holderMemberId}`;
  for(const [id,kind,source] of [[loadLocationId,'carried',residentSource],[stallLocationId,'market_stall',plan.sourceId]] as const){
    const old=business.stockLocations?.[id];
    if(old&&(old.kind!==kind||old.holderMemberId!==plan.holderMemberId||old.sourceId!==source||!empty(old.stock)))return fail('occupied-store');
  }
  // Owned copies keep later proposal/controller mutation out of the save.
  const visit:BusinessMarketVisit={id:`${business.id}:${plan.day}:${plan.holderMemberId}:${plan.sourceId}`,
    worldSeed:plan.worldSeed,day:plan.day,ownerId:business.ownerId,holderMemberId:plan.holderMemberId,
    sourceId:plan.sourceId,sourceSignature:plan.sourceSignature,loadLocationId,stallLocationId,
    phase:'loading',startedAt:now,phaseStartedAt:now,lastObservedAt:now,closesAt:plan.closesAt,returnBy:plan.returnBy,
    revision:0,routeIndex:0,position:{...plan.shopPosition},shopPosition:{...plan.shopPosition},stallPosition:{...plan.stallPosition},
    ...(box?{facingY:box.yawRad}:{}),
    route:plan.route.map(p=>({...p})),walkMetersPerSecond:plan.walkMetersPerSecond,
    body:{...body,...(box?{footprint:{...box}}:{})},capacityLb:plan.capacityLb,personalLoadLb:plan.personalLoadLb,
    load:plan.load.map(line=>({...line}))};
  const proposed={...business,marketVisit:visit,stockLocations:{...business.stockLocations,
    [loadLocationId]:{kind:'carried' as const,holderMemberId:visit.holderMemberId,sourceId:residentSource,
      stock:business.stockLocations?.[loadLocationId]?.stock.map(line=>({...line}))??[]},
    [stallLocationId]:{kind:'market_stall' as const,holderMemberId:visit.holderMemberId,sourceId:visit.sourceId,
      stock:business.stockLocations?.[stallLocationId]?.stock.map(line=>({...line}))??[]}}};
  // Validate the complete stores without committing the proposed debit. Real
  // loading still happens only after the keeper spends the time at the shop.
  const probe=transfer(proposed,visit,{kind:'shop'},{kind:'location',id:loadLocationId},true);
  return probe.ok?{ok:true,business:proposed}:probe;
}

/** Only already-counted goods move. Packing includes goods actually sold back
 * to this stall; empty shelves and price overrides are retained by the owner. */
function transfer(business:WorldBusiness,visit:BusinessMarketVisit,from:BusinessStockAddress,to:BusinessStockAddress,
  loading=false):BusinessMarketResult {
  const source=from.kind==='shop'?business.stock:business.stockLocations?.[from.id]?.stock;
  const destination=to.kind==='shop'?business.stock:business.stockLocations?.[to.id]?.stock;
  if(!source||!destination)return fail('store');
  const lines=loading?visit.load.map(line=>({itemId:line.itemId,quantity:line.quantity,
    expectedSourceQuantity:line.shelfQuantity,expectedDestinationQuantity:destination.find(s=>s.itemId===line.itemId)?.quantity??0}))
    :source.filter(line=>line.quantity>0).map(line=>({itemId:line.itemId,quantity:line.quantity,
      expectedSourceQuantity:line.quantity,expectedDestinationQuantity:destination.find(s=>s.itemId===line.itemId)?.quantity??0}));
  if(!lines.length)return {ok:true,business};
  if(to.kind==='location'&&to.id===visit.loadLocationId){
    // A bought-back item is real too. Never pack more than this admitted
    // carrier can bring home; the goods stay at their existing store on refusal.
    let weight=visit.personalLoadLb;
    for(const line of [...destination,...lines]){
      const item=ALL_ITEMS[line.itemId];
      if(!item||typeof item.weight!=='number'||!Number.isFinite(item.weight)||item.weight<0)return fail('capacity');
      weight+=item.weight*line.quantity;
    }
    if(!Number.isFinite(weight)||weight>visit.capacityLb+EPS)return fail('capacity');
  }
  const moved=moveBusinessStock(business,{expectedOwnerId:visit.ownerId,holderMemberId:visit.holderMemberId,from,to,lines});
  return moved.ok?moved:fail(`stock-${moved.reason}`);
}

/** A phase change and its goods transfer share one reducer commit. Supported
 * accepted steps, not elapsed travel time, supply position. A blocked walker
 * can wait indefinitely without setting up or opening an unattended stall. */
export function advanceBusinessMarketVisit(business:WorldBusiness,id:string,revision:number,now:number,
  observation:BusinessMarketObservation):BusinessMarketResult {
  const visit=business.marketVisit;
  if(!visit||!validBusinessMarketVisit(visit)||visit.id!==id||visit.revision!==revision||visit.ownerId!==business.ownerId)return fail('stale');
  if(visit.phase==='held'||visit.phase==='complete')return fail('inactive');
  if(!Number.isFinite(now)||now<visit.lastObservedAt||observation.sourceSignature!==visit.sourceSignature
    ||!finitePoint(observation.position)||!Number.isFinite(observation.admittedTravelM)||observation.admittedTravelM<0
    ||observation.facingY!==undefined&&!Number.isFinite(observation.facingY)
    ||observation.admittedTravelM>visit.walkMetersPerSecond+EPS
    ||distance(visit.position,observation.position)>observation.admittedTravelM+EPS)return fail('physical-step');
  const index=observation.routeIndex??visit.routeIndex,oldIndex=visit.routeIndex;
  const direction=visit.phase==='outbound'?1:visit.phase==='inbound'?-1:0;
  if(!count(index)||index>=visit.route.length||index!==oldIndex&&(index!==oldIndex+direction
    ||direction===0||Math.min(distance(visit.position,visit.route[oldIndex]),distance(observation.position,visit.route[oldIndex]))>ARRIVAL_M))return fail('route-step');
  const point={xM:observation.position.xM,yM:observation.position.yM,zM:observation.position.zM},atShop=distance(point,visit.shopPosition)<=ARRIVAL_M,
    atStall=distance(point,visit.stallPosition)<=ARRIVAL_M,elapsed=now-visit.phaseStartedAt;
  let phase:BusinessMarketVisit['phase']=visit.phase,settled=business;
  let move:BusinessMarketResult|undefined;
  if(phase==='loading'&&atShop&&elapsed>=MARKET_LOAD_MS){
    // If too little trading time remains, keep all goods on their shop shelves.
    if(now+MARKET_SETUP_MS+MIN_TRADE_MS>=visit.closesAt)phase='complete';
    else{move=transfer(business,visit,{kind:'shop'},{kind:'location',id:visit.loadLocationId},true);phase='outbound';}
  }else if(phase==='outbound'&&atStall&&index===visit.route.length-1)phase='setting_up';
  else if(phase==='setting_up'&&atStall&&elapsed>=MARKET_SETUP_MS){
    if(visit.closesAt-now<MIN_TRADE_MS)phase='inbound';
    else{move=transfer(business,visit,{kind:'location',id:visit.loadLocationId},{kind:'location',id:visit.stallLocationId});phase='trading';}
  }else if(phase==='trading'&&now>=visit.closesAt)phase='packing';
  else if(phase==='packing'&&atStall&&elapsed>=MARKET_PACK_MS){
    move=transfer(business,visit,{kind:'location',id:visit.stallLocationId},{kind:'location',id:visit.loadLocationId});phase='inbound';
  }else if(phase==='inbound'&&atShop&&index===0)phase='unloading';
  else if(phase==='unloading'&&atShop&&elapsed>=MARKET_UNLOAD_MS){
    move=transfer(business,visit,{kind:'location',id:visit.loadLocationId},{kind:'shop'});phase='complete';
  }
  if(move){if(!move.ok)return move;settled=move.business;}
  const routeIndex=phase!==visit.phase&&phase==='outbound'?1
    :phase!==visit.phase&&phase==='inbound'?visit.route.length-2:index;
  const facingY=observation.facingY??visit.facingY;
  const changed=phase!==visit.phase||routeIndex!==oldIndex||distance(point,visit.position)>EPS||now!==visit.lastObservedAt||facingY!==visit.facingY;
  return {ok:true,business:changed?{...settled,marketVisit:{...visit,phase,position:point,lastObservedAt:now,
    ...(facingY===undefined?{}:{facingY}),
    routeIndex,phaseStartedAt:phase===visit.phase?visit.phaseStartedAt:now,revision:visit.revision+1}}:business};
}
