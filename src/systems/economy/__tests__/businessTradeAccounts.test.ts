/** Real payments are recorded once, for the resident who owned the shop.
 * These checks deliberately distinguish receipts from unknown opening cash,
 * simulated daily customers and a successor's separate personal account. */
import {describe, expect, it} from 'vitest';
import {currentBusinessTradeAccount, settleBusinessTrade} from '../businessTradeAccounts';
import type {WorldBusiness} from '../../../types/business';

const time = new Date('0351-01-01T13:05:00Z');
const owner = {worldforgeHousehold: {burgId: 511, memberId: 'b50:head'}};
const shop = () => ({id:'shop', ownerId:'keeper', burgId:511, stock:[{itemId:'torch', quantity:29}]}) as WorldBusiness;

describe('actual business trade accounts', () => {
  it('starts at the first actual settlement, in copper, without backfilling earlier stock or income', () => {
    const before=shop(), after=settleBusinessTrade(before,owner,'keeper','torch',.01,'sale',time)!;
    expect(before.tradeAccounts).toBeUndefined();
    expect(currentBusinessTradeAccount(after,owner)).toEqual({ownerId:'keeper',resident:{burgId:511,memberId:'b50:head'},
      receivedCopper:1,paidCopper:0,unitsSold:1,unitsBought:0,
      lastTrade:{itemId:'torch',direction:'sale',amountCopper:1,servedById:'keeper',at:time.toISOString()}});
    expect(after.stock).toBe(before.stock);
    expect('gold' in after).toBe(false);
  });
  it('records both legs of a resale cycle without calling gross receipts profit', () => {
    const sold=settleBusinessTrade(shop(),owner,'clerk','torch',.01,'sale',time)!;
    const bought=settleBusinessTrade(sold,owner,'clerk','torch',.01,'purchase',time)!;
    expect(currentBusinessTradeAccount(bought,owner)).toMatchObject({receivedCopper:1,paidCopper:1,unitsSold:1,unitsBought:1,
      lastTrade:{servedById:'clerk',direction:'purchase'}});
    expect(currentBusinessTradeAccount(sold,owner)?.paidCopper).toBe(0);
  });
  it('keeps a successor separate even when the generated merchant id is reused', () => {
    const previous=settleBusinessTrade(shop(),owner,'keeper','rations',.5,'sale',time)!;
    const heir={worldforgeHousehold:{burgId:511,memberId:'b50:heir'}};
    expect(currentBusinessTradeAccount(previous,heir)).toBeUndefined();
    const next=settleBusinessTrade(previous,heir,'keeper','torch',.01,'sale',time)!;
    expect(currentBusinessTradeAccount(next,owner)?.receivedCopper).toBe(50);
    expect(currentBusinessTradeAccount(next,heir)?.receivedCopper).toBe(1);
    expect(Object.keys(next.tradeAccounts!)).toHaveLength(2);
  });
  it('preserves a plain saved receipt across serialization and uses no wall time for a missing legacy clock', () => {
    const result=settleBusinessTrade(shop(),undefined,undefined,'torch',.01,'sale',undefined)!;
    const restored=JSON.parse(JSON.stringify(result)) as WorldBusiness;
    expect(currentBusinessTradeAccount(restored,undefined)).toEqual(currentBusinessTradeAccount(result,undefined));
    expect(currentBusinessTradeAccount(restored,undefined)?.lastTrade).toMatchObject({at:null,servedById:null});
  });
  it('refuses another resident account stored under the current owner key instead of relabeling their earnings', () => {
    const before=settleBusinessTrade(shop(),owner,'keeper','torch',.01,'sale',time)!;
    const key=Object.keys(before.tradeAccounts!)[0];
    const displaced={...before,tradeAccounts:{[key]:{...before.tradeAccounts![key],resident:{burgId:511,memberId:'b50:heir'}}}};
    expect(currentBusinessTradeAccount(displaced,owner)).toBeUndefined();
    expect(settleBusinessTrade(displaced,owner,'keeper','torch',.01,'sale',time)).toBeNull();
    expect(displaced.tradeAccounts[key].resident.memberId).toBe('b50:heir');
  });
  it.each([NaN,Infinity,-.01,Number.MAX_SAFE_INTEGER])('refuses invalid money %s',amount=>{
    expect(settleBusinessTrade(shop(),owner,'keeper','torch',amount,'sale',time)).toBeNull();
  });
  it('refuses a damaged or overflowing account without modifying the existing owner record', () => {
    const before=settleBusinessTrade(shop(),owner,'keeper','torch',.01,'sale',time)!;
    const key=Object.keys(before.tradeAccounts!)[0], account=before.tradeAccounts![key];
    const overflow={...before,tradeAccounts:{[key]:{...account,receivedCopper:Number.MAX_SAFE_INTEGER}}};
    expect(settleBusinessTrade(overflow,owner,'keeper','torch',.01,'sale',time)).toBeNull();
    expect(overflow.tradeAccounts[key].receivedCopper).toBe(Number.MAX_SAFE_INTEGER);
    const damaged={...before,tradeAccounts:{[key]:{...account,paidCopper:NaN}}};
    expect(settleBusinessTrade(damaged,owner,'keeper','torch',.01,'sale',time)).toBeNull();
  });
});
