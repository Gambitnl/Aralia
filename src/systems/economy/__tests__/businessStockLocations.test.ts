/** Conservation and refusal proofs for a business's shop/load/stall stores.
 * Fixtures test the inventory transaction only, not a played carrier journey,
 * admitted stall, physical capacity or an autonomous economic transaction. */
import { describe, expect, it } from 'vitest';
import type { WorldBusiness } from '../../../types/business';
import { moveBusinessStock, type BusinessStockMove } from '../businessStockLocations';

const shop = { kind: 'shop' } as const;
const load = { kind: 'location', id: 'load' } as const;
const stall = { kind: 'location', id: 'stall' } as const;
const business = (): WorldBusiness => ({
  id: 'biz_burg_511_plot_31', name: 'The Bright Market', locationId: 'cell_1378',
  ownerId: 'npc_burg_511_plot_31', ownerType: 'npc', burgId: 511, plotId: 31,
  stock: [{ itemId: 'rations', quantity: 11, priceOverride: .5 }, { itemId: 'water-day', quantity: 19 }],
  stockLocations: {
    load: { kind: 'carried', sourceId: 'b50:head', holderMemberId: 'b50:head', stock: [] },
    stall: { kind: 'market_stall', sourceId: 'prop:market-stall:100:200:0', holderMemberId: 'b50:head', stock: [] },
  },
  daysSinceManaged: 0, managerEfficiency: 61, businessType: 'general_store',
  metrics: { customerSatisfaction: 70, reputation: 66, competitorPressure: 16, supplyChainHealth: 65, staffEfficiency: 49 },
  supplyContracts: [], dailyCustomers: 11, priceMultiplier: .9964249776177341, competitorIds: [],
  lastDailyReport: { day: 1, revenue: 0, costs: 0, profit: 0, customersSatisfied: 0, customersLost: 0,
    supplyIssues: [], competitorActions: [], staffIssues: [] },
});
const request = (over: Partial<BusinessStockMove> = {}): BusinessStockMove => ({
  expectedOwnerId: 'npc_burg_511_plot_31', holderMemberId: 'b50:head', from: shop, to: load,
  lines: [{ itemId: 'rations', quantity: 3, expectedSourceQuantity: 11, expectedDestinationQuantity: 0 }], ...over,
});
const total = (b: WorldBusiness, id: string) => [b.stock ?? [], ...Object.values(b.stockLocations ?? {}).map(l => l.stock)]
  .flat().filter(line => line.itemId === id).reduce((sum, line) => sum + line.quantity, 0);

describe('business stock locations', () => {
  it('conserves the original goods and exact price through load, setup, packing and return', () => {
    const original = business(), before = structuredClone(original);
    let current = original;
    for (const [from, to, sourceQuantity, destinationQuantity] of [
      [shop, load, 11, 0], [load, stall, 3, 0], [stall, load, 3, 0], [load, shop, 3, 8],
    ] as const) {
      const result = moveBusinessStock(current, request({ from, to,
        lines: [{ itemId: 'rations', quantity: 3, expectedSourceQuantity: sourceQuantity, expectedDestinationQuantity: destinationQuantity }] }));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.reason);
      current = result.business;
      expect(total(current, 'rations')).toBe(11);
      expect(total(current, 'water-day')).toBe(19);
      for (const line of [current.stock!, ...Object.values(current.stockLocations!).map(l => l.stock)].flat()) {
        if (line.itemId === 'rations') expect(line.priceOverride).toBe(.5);
      }
      expect(current.ownerId).toBe(original.ownerId);
      expect(current.lastDailyReport).toEqual(original.lastDailyReport);
      expect(current.priceMultiplier).toBe(original.priceMultiplier);
    }
    expect(current.stock).toEqual(original.stock);
    expect(original).toEqual(before);
  });

  it('refuses replay after JSON round-trip and does not move a second load', () => {
    const first = moveBusinessStock(business(), request());
    if (!first.ok) throw new Error(first.reason);
    const loaded = JSON.parse(JSON.stringify(first.business)) as WorldBusiness;
    const before = structuredClone(loaded);
    expect(moveBusinessStock(loaded, request())).toEqual({ ok: false, reason: 'stale' });
    expect(loaded).toEqual(before);
    expect(total(loaded, 'rations')).toBe(11);
  });

  it('does not refill unknown legacy shelves or create unadmitted locations', () => {
    const b = business(); delete b.stockLocations;
    expect(moveBusinessStock(b, request())).toEqual({ ok: false, reason: 'location' });
    const unknown = business(); delete unknown.stock;
    expect(moveBusinessStock(unknown, request())).toEqual({ ok: false, reason: 'location' });
    expect(b.stockLocations).toBeUndefined();
    expect(unknown.stock).toBeUndefined();
  });

  it('refuses another holder, a changed owner and a same-store request', () => {
    expect(moveBusinessStock(business(), request({ holderMemberId: 'b50:child:0' }))).toEqual({ ok: false, reason: 'location' });
    expect(moveBusinessStock(business(), request({ expectedOwnerId: 'different-owner' }))).toEqual({ ok: false, reason: 'owner' });
    expect(moveBusinessStock(business(), request({ to: shop }))).toEqual({ ok: false, reason: 'location' });
  });

  it.each([0, -1, .5, NaN, Infinity, Number.MAX_SAFE_INTEGER])('refuses an invalid or unavailable load of %s', quantity => {
    const b = business(), before = structuredClone(b);
    expect(moveBusinessStock(b, request({ lines: [{ ...request().lines[0], quantity }] })).ok).toBe(false);
    expect(b).toEqual(before);
  });

  it('settles multiple goods atomically and refuses duplicate lines or currency', () => {
    const b = business(), before = structuredClone(b);
    const ration = request().lines[0];
    const unavailable = { itemId: 'water-day', quantity: 20, expectedSourceQuantity: 19, expectedDestinationQuantity: 0 };
    expect(moveBusinessStock(b, request({ lines: [ration, unavailable] }))).toEqual({ ok: false, reason: 'quantity' });
    expect(moveBusinessStock(b, request({ lines: [ration, ration] }))).toEqual({ ok: false, reason: 'quantity' });
    expect(moveBusinessStock(b, request({ lines: [{ ...ration, itemId: 'gold_piece' }] }))).toEqual({ ok: false, reason: 'quantity' });
    expect(b).toEqual(before);
    const result = moveBusinessStock(b, request({ lines: [ration, { ...unavailable, quantity: 2 }] }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.business.stockLocations!.load.stock).toEqual([
      { itemId: 'rations', quantity: 3, priceOverride: .5 }, { itemId: 'water-day', quantity: 2 },
    ]);
  });

  it('refuses stale destination counts, mismatched prices and malformed persisted stock', () => {
    const b = business();
    b.stockLocations!.load.stock = [{ itemId: 'rations', quantity: 1, priceOverride: .6 }];
    expect(moveBusinessStock(b, request())).toEqual({ ok: false, reason: 'stale' });
    expect(moveBusinessStock(b, request({ lines: [{ ...request().lines[0], expectedDestinationQuantity: 1 }] })))
      .toEqual({ ok: false, reason: 'price' });
    b.stock!.push({ itemId: 'rations', quantity: 1 });
    expect(moveBusinessStock(b, request())).toEqual({ ok: false, reason: 'stock' });
  });
});
