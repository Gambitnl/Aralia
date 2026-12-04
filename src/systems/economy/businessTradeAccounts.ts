/** Actual shop payments belong to the business that delivered or received the
 * goods. These accounts begin with the first recorded settlement; they are not
 * an opening cash balance, profit, simulated customers or permission to spend.
 * Owner keys reuse saved household identity so a successor cannot inherit the
 * previous resident's personal trade totals merely by keeping the same shop id.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 03:23:40
 * Dependents: components/Trade/MerchantModal.tsx, hooks/actions/handleMerchantInteraction.ts, state/reducers/merchantTransactions.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BusinessTradeAccount, WorldBusiness } from '../../types/business';

function ownerIdentity(business: Pick<WorldBusiness, 'ownerId' | 'burgId'>, owner: unknown) {
  const identity = (owner as {worldforgeHousehold?: {burgId?: unknown; memberId?: unknown}} | undefined)?.worldforgeHousehold;
  const resident = identity && Number.isSafeInteger(identity.burgId) && identity.burgId === business.burgId
    && typeof identity.memberId === 'string' && identity.memberId.length > 0
    ? {burgId: identity.burgId as number, memberId: identity.memberId} : undefined;
  return {key: resident ? `household:${resident.burgId}:${resident.memberId}` : `npc:${business.ownerId}`, resident};
}

function validAccount(account: BusinessTradeAccount) {
  return [account.receivedCopper, account.paidCopper, account.unitsSold, account.unitsBought]
    .every(value => Number.isSafeInteger(value) && value >= 0);
}

function belongsToOwner(account: BusinessTradeAccount, ownerId: string, resident?: {burgId: number; memberId: string}) {
  return resident ? account.resident?.burgId === resident.burgId && account.resident.memberId === resident.memberId
    : !account.resident && account.ownerId === ownerId;
}

/** Read only the current owner's recorded dealings with the party. Old saves
 * have no account, and changing proprietor never manufactures prior earnings. */
export function currentBusinessTradeAccount(business: WorldBusiness, owner: unknown): BusinessTradeAccount | undefined {
  const {key, resident} = ownerIdentity(business, owner);
  const account = business.tradeAccounts?.[key];
  return account && validAccount(account) && belongsToOwner(account, business.ownerId, resident) ? account : undefined;
}

/** Called inside the existing atomic goods/coin settlement, after stock and
 * funds admission. A refused or overflowing account refuses the whole trade.
 * Missing legacy clock data stays unknown rather than borrowing wall time. */
export function settleBusinessTrade(business: WorldBusiness, owner: unknown, servedById: string | undefined,
  itemId: string, amountGp: number, direction: 'sale' | 'purchase', time: Date | undefined): WorldBusiness | null {
  const amountCopper = Math.round(amountGp * 100);
  if (!business.ownerId || !itemId || !Number.isFinite(amountGp) || amountGp < 0
    || !Number.isSafeInteger(amountCopper)) return null;
  const {key, resident} = ownerIdentity(business, owner);
  const previous = business.tradeAccounts?.[key];
  if (previous && (!validAccount(previous) || !belongsToOwner(previous, business.ownerId, resident))) return null;
  const account: BusinessTradeAccount = {
    ownerId: business.ownerId, ...(resident ? {resident} : {}),
    receivedCopper: (previous?.receivedCopper ?? 0) + (direction === 'sale' ? amountCopper : 0),
    paidCopper: (previous?.paidCopper ?? 0) + (direction === 'purchase' ? amountCopper : 0),
    unitsSold: (previous?.unitsSold ?? 0) + (direction === 'sale' ? 1 : 0),
    unitsBought: (previous?.unitsBought ?? 0) + (direction === 'purchase' ? 1 : 0),
    lastTrade: {itemId, direction, amountCopper, servedById: servedById ?? null,
      at: time instanceof Date && Number.isFinite(time.getTime()) ? time.toISOString() : null},
  };
  if (!validAccount(account)) return null;
  return {...business, tradeAccounts: {...business.tradeAccounts, [key]: account}};
}
