/**
 * Moves already owned business goods between shop shelves, a carried load and
 * an admitted market stall. All legs use WorldBusiness stock entries, keeping
 * prices and ownership with the original business instead of minting a second
 * shop or copying its inventory into scenery.
 *
 * This is the atomic inventory step, not a movement or permission grant.
 * The eventual gameplay action must verify the living operator, physical
 * arrival, carrying capacity and source/site admission before calling it.
 * No current caller registers locations or activates stall commerce yet.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 06/11/2026, 23:13:29
 * Dependents: None (Orphan)
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BusinessStockEntry, WorldBusiness } from '../../types/business';
import { isCurrencyItemId } from '../../utils/character/coinPurseUtils';

export type BusinessStockAddress = { kind: 'shop' } | { kind: 'location'; id: string };
export interface BusinessStockMove {
  expectedOwnerId: string;
  holderMemberId: string;
  from: BusinessStockAddress;
  to: BusinessStockAddress;
  lines: Array<{
    itemId: string;
    quantity: number;
    /** Compare both ends with the stock seen when this request was prepared.
     * A repeated/stale request refuses; it cannot silently move a second load. */
    expectedSourceQuantity: number;
    expectedDestinationQuantity: number;
  }>;
}
export type BusinessStockMoveResult =
  | { ok: true; business: WorldBusiness }
  | { ok: false; reason: 'owner' | 'location' | 'stock' | 'quantity' | 'stale' | 'price' };

const count = (value: number) => Number.isSafeInteger(value) && value >= 0;

function stockAt(business: WorldBusiness, address: BusinessStockAddress, holder: string) {
  if (address.kind === 'shop') return business.stock;
  const location = business.stockLocations && Object.hasOwn(business.stockLocations, address.id)
    ? business.stockLocations[address.id] : undefined;
  // Missing destinations refuse. This helper cannot summon a stall, recruit
  // another household member or turn an unrelated prop into owned storage.
  return location && (location.kind === 'carried' || location.kind === 'market_stall')
    && typeof location.sourceId === 'string' && location.sourceId.trim()
    && location.holderMemberId === holder ? location.stock : undefined;
}

function validStock(stock: BusinessStockEntry[]) {
  const ids = new Set<string>();
  return stock.every(line => {
    if (!line || typeof line.itemId !== 'string' || !line.itemId || ids.has(line.itemId) || !count(line.quantity)
      || (line.priceOverride !== undefined && (!Number.isFinite(line.priceOverride) || line.priceOverride < 0))) return false;
    ids.add(line.itemId);
    return true;
  });
}

/** All requested lines settle together or nothing changes. No stock backfill,
 * producer, income, expense, sale, delivery history or NPC memory is invented.
 * Private household containers are outside this business-owned contract. */
export function moveBusinessStock(business: WorldBusiness, move: BusinessStockMove): BusinessStockMoveResult {
  if (!move.expectedOwnerId || move.expectedOwnerId !== business.ownerId) return { ok: false, reason: 'owner' };
  if (!move.holderMemberId.trim() || (move.from.kind === move.to.kind
    && (move.from.kind === 'shop' || (move.to.kind === 'location' && move.from.id === move.to.id)))) {
    return { ok: false, reason: 'location' };
  }
  const source = stockAt(business, move.from, move.holderMemberId);
  const destination = stockAt(business, move.to, move.holderMemberId);
  // An explicitly empty stock array is valid. An absent array is unknown,
  // not an invitation to generate goods or repair a legacy save silently.
  if (!Array.isArray(source) || !Array.isArray(destination)) return { ok: false, reason: 'location' };
  if (!validStock(source) || !validStock(destination)) return { ok: false, reason: 'stock' };
  if (!move.lines.length) return { ok: false, reason: 'quantity' };
  const seen = new Set<string>();
  for (const line of move.lines) {
    if (!line.itemId || isCurrencyItemId(line.itemId) || seen.has(line.itemId)
      || !count(line.quantity) || line.quantity === 0
      || !count(line.expectedSourceQuantity) || !count(line.expectedDestinationQuantity)) {
      return { ok: false, reason: 'quantity' };
    }
    seen.add(line.itemId);
    const from = source.find(entry => entry.itemId === line.itemId);
    const to = destination.find(entry => entry.itemId === line.itemId);
    if ((from?.quantity ?? 0) !== line.expectedSourceQuantity
      || (to?.quantity ?? 0) !== line.expectedDestinationQuantity) return { ok: false, reason: 'stale' };
    if (!from || from.quantity < line.quantity || !count((to?.quantity ?? 0) + line.quantity)) {
      return { ok: false, reason: 'quantity' };
    }
    // A fixed override is part of the owned line. Mixing differently priced
    // lots would silently reprice goods; retain both stores and refuse it.
    if (to && from.priceOverride !== to.priceOverride) return { ok: false, reason: 'price' };
  }

  const nextSource = source.map(entry => {
    const line = move.lines.find(request => request.itemId === entry.itemId);
    return line ? { ...entry, quantity: entry.quantity - line.quantity } : { ...entry };
  });
  const nextDestination = destination.map(entry => ({ ...entry }));
  for (const line of move.lines) {
    const existing = nextDestination.find(entry => entry.itemId === line.itemId);
    if (existing) existing.quantity += line.quantity;
    else nextDestination.push({ ...source.find(entry => entry.itemId === line.itemId)!, quantity: line.quantity });
  }
  let revised = { ...business };
  const install = (address: BusinessStockAddress, stock: BusinessStockEntry[]) => {
    if (address.kind === 'shop') revised = { ...revised, stock };
    else revised = { ...revised, stockLocations: { ...revised.stockLocations,
      [address.id]: { ...revised.stockLocations![address.id], stock } } };
  };
  install(move.from, nextSource);
  install(move.to, nextDestination);
  return { ok: true, business: revised };
}
