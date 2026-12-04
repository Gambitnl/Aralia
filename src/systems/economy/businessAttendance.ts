/** Trade uses the building's existing proprietor routine, including retirement.
 * This reads the source household; it never moves or invents shop staff. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 07/11/2026, 16:56:13
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/counterKeeperContact.ts, components/World3D/libraryReadingAccess.ts, components/World3D/physicalMerchantAccess.ts, components/World3D/publicBuildingDiscovery.ts, components/World3D/workbenchAccess.ts, components/Worldforge/TownBuildingInspector.tsx, hooks/actions/handleMerchantInteraction.ts, hooks/useBusinessAttendance.ts, systems/travel/npcLocalDirections.ts, systems/worldforge/interior/libraryCollection.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GameState } from '../../types/state';
import type { WorldBusiness } from '../../types/business';
import type { TownBuildingVisit } from '../worldforge/town/townBuildingVisit';
import { householdResidentForKey, householdResidentLifeStatusAt, type TownLifeState } from '../worldforge/roster/agentLife';
import { householdMemberIdentity } from '../worldforge/town/householdBrief';
import { shopKeeperAt, type ShopLifeView } from '../worldforge/townsim/shopLife';
import { getGameDay } from '../../utils/core';
import {keeperHoursWithHouseholdMeal} from '../worldforge/roster/workHours';
import {businessTradingStock,type BusinessMarketStockRef} from './businessMarketVisit';
import {DAYS_PER_YEAR} from '../worldforge/townsim/constants';
import {lifespanForRace} from '../worldforge/townsim/lifespans';

export interface BusinessAttendance {
  open: boolean;
  hours: string;
  reason?: string;
}

export function attendanceForVisit(visit: TownBuildingVisit, hour: number, life?: TownLifeState & Pick<ShopLifeView, 'shops'>, day = 0): BusinessAttendance {
  const keeper = visit.household?.members[0];
  // NPC lives (2026-11-02): the town sim records who keeps each shop now. A
  // closed shop stays closed. A recorded heir or new keeper staffs the shop at
  // its posted hours even when the source proprietor has died. Saves without
  // shop records ('untracked') keep the established household check below.
  const shop = shopKeeperAt(life, visit.plot?.id, day);
  if (shop.status === 'closed') {
    return {open: false, hours: 'Closed', reason: 'This shop closed when its keeper died with no heir. Nobody has reopened it.'};
  }
  let lifeStatus = keeper ? householdResidentLifeStatusAt(life, householdMemberIdentity(visit.household!, 0), keeper.name, day, visit.household!.members.filter(m => m.name === keeper.name).length === 1) : 'untracked';
  if (shop.status === 'open' && lifeStatus !== 'alive' && lifeStatus !== 'untracked') lifeStatus = 'alive';
  if (lifeStatus === 'deceased') {
    // An inheritance receipt transfers its stated property, not an occupation.
    // Leave the saved business and stock intact until a real successor exists.
    return {open: false, hours: 'Unstaffed', reason: 'The proprietor has died. No successor is recorded to serve here.'};
  }
  if (lifeStatus === 'unresolved') return {open: false, hours: 'Unverified', reason: 'The keeper’s current identity could not be verified.'};
  if (lifeStatus === 'not-born') return {open: false, hours: 'Unstaffed', reason: 'No keeper is available to serve here.'};
  // A recorded but unavailable keeper cannot borrow the founder's living
  // counter row. Missing shop records keep the legacy path; unresolved ones
  // preserve their stock and ownership while withholding staffed service.
  if(shop.status==='unresolved')return {
    open:false,hours:'Unverified',reason:'The recorded keeper is unavailable. The shop’s staffing could not be verified.'};
  // A founding adult schedule is not permission for the saved current person
  // to work. Match the physical merchant gate's existing ancestry-specific
  // adulthood rule, including heirs and recorded keepers without shop records.
  // Read-only refusal leaves ownership, stock, biography and all routes intact.
  const currentKeeper=shop.status==='open'?shop.keeper:keeper&&visit.household&&life
    ?householdResidentForKey(life,householdMemberIdentity(visit.household,0),keeper.name,
      visit.household.members.filter(member=>member.name===keeper.name).length===1):undefined;
  if(currentKeeper){
    if(!Number.isFinite(day)||!Number.isFinite(currentKeeper.bornDay))return {
      open:false,hours:'Unverified',reason:'The keeper’s current age could not be verified.'};
    if((day-currentKeeper.bornDay)/DAYS_PER_YEAR<lifespanForRace(currentKeeper.race??keeper?.race??'Human').comingOfAge)return {
      open:false,hours:'Unstaffed',reason:'No adult proprietor is available to serve here.'};
  }
  const sourceHours = Array.from({ length: 24 }, (_, index) => index).filter(index =>
    visit.occupancy?.stationsByHour[index]?.some(station =>
      station.memberIndex === 0 && station.where === 'home' && station.activity === 'work'));
  const hours=shop.status==='open'&&keeper&&visit.household
    ?keeperHoursWithHouseholdMeal(sourceHours,householdMemberIdentity(visit.household,0),shop.keeper.householdMemberId).hours:sourceHours;
  const clock = (value: number) => `${String(value).padStart(2, '0')}:00`;
  const runs: string[] = [];
  for (let index = 0; index < hours.length; index++) {
    const start = hours[index];
    while (index + 1 < hours.length && hours[index + 1] === hours[index] + 1) index++;
    runs.push(`${clock(start)}–${clock(hours[index] + 1)}`);
  }
  const posted = runs.join(', ') || 'No staffed trading hours';
  const open = Boolean(visit.household) && hours.includes(((Math.floor(hour) % 24) + 24) % 24);
  return { open, hours: posted, ...(!open ? { reason: hours.length
    ? `The keeper is off duty. Trading hours: ${posted}.`
    : 'No keeper is scheduled to serve here.' } : {}) };
}

/** Legacy shops without a native plot keep their established availability.
 * A known native shop fails visibly when its real staffing cannot be verified. */
export async function businessAttendance(state: Pick<GameState, 'worldSeed' | 'gameTime' | 'townSim'>,
  business: WorldBusiness,stockRef?:BusinessMarketStockRef): Promise<BusinessAttendance | undefined> {
  if (business.burgId == null || business.plotId == null || state.worldSeed == null) return undefined;
  if(stockRef?.stockLocationId||stockRef?.marketVisitId){
    const open=businessTradingStock(business,stockRef,state.worldSeed,new Date(state.gameTime).getTime())!==undefined;
    return {open,hours:'Afternoon market · closes16:30',...(!open?{reason:'This stall is not ready for trading or has closed.'}:{})};
  }
  // The same keeper cannot serve the shop while carrying its goods elsewhere.
  // A saved stall phase alone grants no market service: that needs a freshly
  // reached live keeper through the physical contact owner.
  if(business.marketVisit&&business.marketVisit.phase!=='complete')return {
    open:false,hours:'Keeper on market duty',reason:'The proprietor is preparing or running their market stall. Meet them where they are working.'};
  try {
    const { townBuildingVisit } = await import('../worldforge/town/townBuildingVisit');
    const life=state.townSim?.[business.burgId];
    // The normal town registry is complete. Read the same current household
    // as the rendered counter so a fresh adult template cannot staff a saved
    // child's shop or refill an empty household. Observed sources keep their
    // separate reconciliation boundary in the shared visit reader.
    const visit = townBuildingVisit(state.worldSeed, business.burgId, business.plotId,
      state.townSim?.[business.burgId]?.buildingEvents?.[business.plotId],
      state.townSim?.[business.burgId]?.buildingSources?.[business.plotId], state.townSim?.[business.burgId]?.layoutRevision,
      life?{life:{...life,canonicalPopulation:true},day:getGameDay(state.gameTime)}:undefined);
    return attendanceForVisit(visit, new Date(state.gameTime).getUTCHours(), state.townSim?.[business.burgId], getGameDay(state.gameTime));
  } catch {
    return { open: false, hours: 'Unverified', reason: 'The shop’s staffing could not be verified. Try again after returning to town.' };
  }
}
