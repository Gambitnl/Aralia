/** A reached shop counter can introduce its actual keeper. Posted opening
 * hours alone never supply a body: absent, travelling or duplicate residents
 * cannot serve. The selected reader still goes through the ordinary resident
 * reach/identity checks and, later, the existing physical merchant lease. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 01:56:39
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { TownBuildingVisit } from '../../systems/worldforge/town/townBuildingVisit';
import type { TownLifeState } from '../../systems/worldforge/roster/agentLife';
import { shopKeeperAt, type ShopLifeView } from '../../systems/worldforge/townsim/shopLife';
import { attendanceForVisit } from '../../systems/economy/businessAttendance';
import { getGameDay } from '../../utils/core';
import type { ReadResidentPick } from './groundResidentInteraction';

export function counterKeeperReader(visit: TownBuildingVisit, burgId: number,
  life: (TownLifeState & Pick<ShopLifeView, 'shops'>) | undefined, gameTime: Date,
  readers: Iterable<ReadResidentPick>): {reader: ReadResidentPick} | {error: string} {
  if (!visit.isBusiness) return {error: 'This counter is not a trading business.'};
  const day = getGameDay(gameTime);
  const attendance = attendanceForVisit(visit, gameTime.getUTCHours(), life, day);
  if (!attendance.open) return {error: attendance.reason ?? 'The keeper is off duty.'};
  const shop = shopKeeperAt(life, visit.plot.id, day);
  if (shop.status !== 'open') return {error: 'The keeper’s current identity could not be verified.'};
  const memberId = shop.keeper.householdMemberId;
  if (!memberId) return {error: 'The keeper’s current identity could not be verified.'};
  // Count every live appearance of this identity before choosing a workplace.
  // Choosing the first of two bodies would conceal a continuity contradiction.
  // Household keys are local to a town; a neighboring burg may also have b50.
  const matches = Array.from(readers, reader => ({reader, pick: reader()}))
    .filter(({pick}) => pick !== null && pick.memberId === memberId
      && /^wf-plot-(\d+)-\d+$/.exec(pick.siteId)?.[1] === String(burgId));
  if (matches.length > 1) return {error: 'The keeper’s current location could not be verified.'};
  const match = matches[0];
  if (!match?.pick || match.pick.siteId !== `wf-plot-${burgId}-${visit.plot.id}`
    || match.pick.streetOwned || match.pick.activity !== 'work') {
    return {error: 'The keeper is not at this counter. Meet them after they arrive for work.'};
  }
  return {reader: match.reader};
}
