/** Qualifies a reached proprietor for the normal business inventory reader.
 * It reads the existing body picker, household, roster, shop succession and
 * attendance owners. It neither moves people nor creates staff or stock.
 * Market loading reuses its identity checks; the trading branch additionally
 * requires the same keeper at the current civic counter. Carrying capacity
 * and route admission remain owned by the resident's trip controller. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 04:54:01
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/useResidentMarketLife.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GameState } from '../../types/state';
import type { GroundWorld } from '../../systems/worldforge/bridge/groundChunkLoader';
import type { TownBuildingVisit } from '../../systems/worldforge/town/townBuildingVisit';
import { attendanceForVisit } from '../../systems/economy/businessAttendance';
import { shopKeeperAt } from '../../systems/worldforge/townsim/shopLife';
import { lifespanForRace } from '../../systems/worldforge/townsim/lifespans';
import { DAYS_PER_YEAR } from '../../systems/worldforge/townsim/constants';
import { householdMemberIdentity } from '../../systems/worldforge/town/householdBrief';
import { getGameDay } from '../../utils/core';
import { residentReachError, type ReadResidentPick, type ResidentPick } from './groundResidentInteraction';
import type { AvatarFootfall } from './groundFurnishingInteraction';

export interface PhysicalMerchantContact {
  ground: GroundWorld;
  visit: TownBuildingVisit;
  spaceVisit: TownBuildingVisit;
  burgId: number;
  memberIndex: number;
  npcId: string;
  read: ReadResidentPick;
}

/** Shared identity qualification for shop service and the same keeper's goods
 * trip. This grants neither attendance nor player reach: those remain separate
 * physical checks, so identifying a carrier cannot open an unattended shop. */
export function physicalMerchantIdentityError(state: GameState, contact: PhysicalMerchantContact,
  currentGround: GroundWorld | null, pick: ResidentPick | null = contact.read()): string | null {
  if (currentGround !== contact.ground) return 'This town view has changed. Meet the keeper again.';
  const npc = state.generatedNpcs?.[contact.npcId];
  const business = npc?.businessId ? state.worldBusinesses?.[npc.businessId] : undefined;
  const member = contact.visit.household?.members[contact.memberIndex];
  const identity = npc as typeof npc & {worldforgeHousehold?: {burgId: number; memberId: string}};
  const expectedSite = business && `wf-plot-${contact.burgId}-${business.plotId}`;
  if (!npc || !business || !member || !pick || !contact.visit.household
    || business.ownerId !== npc.id || business.ownerType !== 'npc'
    || business.burgId !== contact.burgId || business.locationId !== state.currentLocationId
    || business.plotId !== contact.spaceVisit.plot?.id || pick.siteId !== expectedSite
    || !contact.spaceVisit.isBusiness
    || identity.worldforgeHousehold?.burgId !== contact.burgId
    || identity.worldforgeHousehold.memberId !== pick.memberId
    || householdMemberIdentity(contact.visit.household, contact.memberIndex) !== pick.memberId) {
    return 'This resident is not serving at this business. Meet its keeper at work.';
  }
  const life = state.townSim?.[contact.burgId], day = getGameDay(state.gameTime);
  const shop = shopKeeperAt(life, business.plotId, day);
  // Roster numbers may drift; the saved keeper and live body must share the
  // same unique household key. Neither a namesake nor a family helper inherits
  // permission to run a shop merely by standing near its counter.
  const workers = currentGround?.rosters?.filter(roster => roster.burgId === contact.burgId)
    .flatMap(roster => roster.occupants.filter(person => person.householdMemberId === pick.memberId)) ?? [];
  if (!Number.isFinite(day) || shop.status !== 'open' || shop.keeper.householdMemberId !== pick.memberId
    || shop.keeper.name !== npc.name || workers.length !== 1
    || workers[0].name !== npc.name || workers[0].workPlotId !== business.plotId
    || workers[0].homePlotId !== shop.keeper.homePlotId) return 'The keeper’s current identity could not be verified.';
  const person = life!.villagers[shop.keeper.occupantId];
  if (!person || !Number.isFinite(person.bornDay)
    || (day - person.bornDay) / DAYS_PER_YEAR < lifespanForRace(person.race).comingOfAge
    || member.ageBand === 'child' || workers[0].ageBand === 'child' || workers[0].retired
    || /^retired\b/i.test(member.occupation ?? '')) return 'This resident is not an active adult proprietor.';
  return null;
}

/** Re-read after async attendance work too: a previously reached body is not
 * permission to browse an absent keeper or another person's current shop. */
export function physicalMerchantAccessError(state: GameState, contact: PhysicalMerchantContact,
  currentGround: GroundWorld | null, player: {ground: GroundWorld | null; pose: AvatarFootfall; at: number} | null,
  now: number, openDoors?: ReadonlySet<string>): string | null {
  const pick=contact.read(),identityError=physicalMerchantIdentityError(state,contact,currentGround,pick);
  if(identityError)return identityError;
  const npc=state.generatedNpcs[contact.npcId],business=state.worldBusinesses[npc.businessId!],visit=business.marketVisit;
  if(visit&&visit.phase!=='complete'){
    const nowGame=state.gameTime.getTime(),town=currentGround?.townPlans?.find(t=>t.burgId===business.burgId);
    if(visit.phase!=='trading'||visit.worldSeed!==state.worldSeed||visit.ownerId!==business.ownerId
      ||visit.holderMemberId!==pick?.memberId||pick?.marketStall?.sourceId!==visit.sourceId||pick.marketStall.visitId!==visit.id
      ||nowGame<visit.phaseStartedAt||nowGame>=visit.closesAt||!town
      ||visit.sourceSignature!==JSON.stringify([state.townSim?.[contact.burgId]?.layoutRevision,visit.sourceId,town.plan.civicGrounds])
      ||Math.hypot(pick.pose.xM-visit.stallPosition.xM,pick.pose.yM-visit.stallPosition.yM,pick.pose.zM-visit.stallPosition.zM)>.2)
      return 'The keeper is not serving at their market counter.';
    const actual=player?.ground===currentGround&&Number.isFinite(now)&&now>=player.at&&now-player.at<500?player.pose:null;
    return residentReachError(contact.visit,pick,actual,{ground:currentGround!,openDoors,spaceVisit:contact.spaceVisit});
  }
  if(!pick||pick.streetOwned||pick.activity!=='work')return 'This resident is not serving at this business. Meet its keeper at work.';
  const life=state.townSim?.[contact.burgId],day=getGameDay(state.gameTime);
  const attendance = attendanceForVisit(contact.spaceVisit, state.gameTime.getUTCHours(), life, day);
  if (!attendance.open) return attendance.reason ?? 'The keeper is off duty.';
  const actual = player?.ground === currentGround && Number.isFinite(now) && now >= player.at && now - player.at < 500
    ? player.pose : null;
  return residentReachError(contact.visit, pick, actual, {ground: currentGround!, openDoors, spaceVisit: contact.spaceVisit});
}
