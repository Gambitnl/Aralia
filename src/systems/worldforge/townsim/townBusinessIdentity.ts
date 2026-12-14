/** The town plan's fitted use determines both registration and ground labels.
 * Sharing the existing rule keeps an inn recognizable without changing its
 * saved keeper, stock, payment, plot identity or physical building. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 14/12/2026, 18:06:32
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts, systems/worldforge/townsim/registerBurgMerchants.ts, systems/worldforge/townsim/shopLife.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BusinessType } from '../../../types/business';
import type { BuildingType } from '../interior/blueprintTypes';

/**
 * Derive a well-mixed 32-bit seed from worldSeed, burgId, and plotId.
 *
 * Park-Miller LCGs (`SeededRandom`) leave consecutive seeds like `seed + 1`
 * and `seed + 2` in nearly the same first-draw bucket, causing every shop in
 * a town to roll the exact same adjective. Avalanche-mixing all 53 seed bits
 * gives each shop its own independent starting stream.
 *
 * Shared by registration and the ground-view fallback label so an
 * unregistered building already shows the name registration will assign.
 * (Moved here from registerBurgMerchants 2026-12-14: the ground fallback in
 * groundChunkLoader kept the old `worldSeed + burgId + plotId` sum seed
 * after registration switched to avalanche mixing, so fallback labels
 * diverged from registered names.)
 */
export function merchantPlotSeed(worldSeed: number, burgId: number, plotId: number): number {
  const truncated = Math.trunc(worldSeed);
  const low = truncated >>> 0;
  const high = Math.floor(truncated / 4294967296) >>> 0;
  let hash = (low ^ Math.imul(high, 0x27d4eb2d) ^ Math.imul(burgId | 0, 0x9e3779b1) ^ Math.imul(plotId | 0, 0x85ebca6b)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return (hash % 2147483646) + 1;
}

/** New shops on either entry surface respect explicit fitted use; briefless towns keep the old draw. */
export function businessTypeForTownPlot(role: string, plotId: number, fittedType?: BuildingType): BusinessType {
  const types: BusinessType[] = role === 'market'
    ? ['general_store', 'tavern', 'apothecary', 'trading_company', 'enchanter_shop']
    : ['smithy', 'mine', 'farm', 'trading_company'];
  const index = Math.abs(Math.imul(plotId + 17, 2654435761) >>> 8) % types.length;
  const selected = types[index];
  // The canonical inn and forge already have rooms, furnishings and households.
  // A separate plot hash must not turn their new business into another trade.
  // Generic workshops/storehouses do not identify a specialty, so keep their draw.
  if (fittedType === 'inn' || fittedType === 'tavern') return 'tavern';
  if (fittedType === 'smithy') return 'smithy';
  if (fittedType === 'shop' && !['general_store', 'apothecary', 'trading_company', 'enchanter_shop'].includes(selected)) {
    return 'general_store';
  }
  return selected;
}

