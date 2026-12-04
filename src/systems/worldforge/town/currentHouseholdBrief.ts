/**
 * Plan sleeping rooms from the people who live here now, after town history.
 * Existing identity and occupancy readers remain the authority for people.
 * This fresh design request does not replace a saved house, transfer goods,
 * settle tenure, or assert that a proposed building has been physically visited.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 05:25:57
 * Dependents: systems/worldforge/town/buildingPlotInput.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {HouseholdBrief} from '../interior/blueprintTypes';
import {householdFromTownLife} from '../bridge/buildingOccupancy';
import {briefFromHousehold, householdMemberSlot} from './householdBrief';
import type {Household} from './household';
import type {TownSimState} from '../townsim/types';

// This first current-household policy permits close-age siblings to share.
// It deliberately does not equate a long-lived ancestry's entire childhood
// with one sleeping group. Cultural exceptions need an explicit later policy.
const MAX_SHARED_SIBLING_AGE_GAP_YEARS = 6;

/** Keep the property's existing means and work brief. Personal wealth alone
 * does not buy land, move an employer, or transfer ownership to a new resident.
 * Current employment and tenure still need their separate source joins. */
export function currentHouseholdBrief(
  founding: Household,
  state: Pick<TownSimState, 'villagers' | 'lastSimDay'>,
  options: {wealth: HouseholdBrief['wealth']; worksAtHome: boolean},
): {household: Household; brief: HouseholdBrief} {
  const plotMatch = /^b([0-9]+)$/.exec(founding.homeId);
  if (!plotMatch || !Number.isSafeInteger(state.lastSimDay))
    throw new Error('Current household demand requires a known urban home and simulation day.');
  const day = state.lastSimDay, plotId = Number(plotMatch[1]);
  const people = Object.values(state.villagers);
  const ids = new Set<number>(), keys = new Set<string>();
  for (const person of people) {
    if (!Number.isSafeInteger(person.occupantId) || ids.has(person.occupantId))
      throw new Error('Current household demand requires unique person identities.');
    ids.add(person.occupantId);
    if (person.householdMemberId) {
      if (keys.has(person.householdMemberId)) throw new Error('Current household demand repeats a member identity.');
      keys.add(person.householdMemberId);
    }
  }
  const residents = people.filter(person => person.homePlotId === plotId && person.bornDay <= day
    && (person.diedDay === undefined || person.diedDay > day)).sort((a,b) => a.occupantId-b.occupantId);
  // The older occupancy view may deliberately leave an unkeyed newcomer out.
  // A new room program must refuse rather than turn that omission into capacity.
  if (residents.some(person => !person.householdMemberId))
    throw new Error('Current household demand has an unresolved resident identity.');
  const household = householdFromTownLife(founding, {canonicalPopulation:true, villagers:state.villagers}, day);
  if (household.members.length !== residents.length
    || household.members.some((member,i) => member.memberId !== residents[i].householdMemberId))
    throw new Error('Current household demand does not match the complete resident projection.');
  const brief = briefFromHousehold(household, options);
  const tags = household.members.map((_,i) => householdMemberSlot(household,i));
  const assigned = new Set<number>(), groups: string[][] = [];
  const byId = new Map(residents.map((person,i) => [person.occupantId,i]));
  const adult = (i:number) => household.members[i].ageBand !== 'child';
  // Only reciprocal, co-resident adult spouses share as a couple. Role names
  // such as "head", "child" or "lodger" do not establish a partnership.
  for (let i=0;i<residents.length;i++) {
    const spouseId = residents[i].spouseId;
    const other = spouseId === undefined ? undefined : byId.get(spouseId);
    if (other === undefined) continue;
    if (other === i || residents[other].spouseId !== residents[i].occupantId || !adult(i) || !adult(other))
      throw new Error('Current household demand has inconsistent resident spouse facts.');
    if (!assigned.has(i)) {
      groups.push([tags[i], tags[other]]); assigned.add(i); assigned.add(other);
    }
  }
  // Two young siblings may share in an ordinary or poor home; wealthy homes
  // reserve individual rooms. Adult children and unrelated lodgers remain
  // separate. Culture-specific sharing exceptions need a separate explicit rule.
  for (let i=0;i<residents.length;i++) {
    if (assigned.has(i)) continue;
    const group = [tags[i]]; assigned.add(i);
    if (!adult(i) && options.wealth !== 'wealthy') {
      const siblings = residents.map((person,j) => ({person,j,
        ageGap:Math.abs(household.members[i].age-household.members[j].age)}))
        .filter(({person,j,ageGap}) => j>i && !assigned.has(j) && !adult(j)
          && ageGap <= MAX_SHARED_SIBLING_AGE_GAP_YEARS
          && person.parentIds.some(id => residents[i].parentIds.includes(id) && ids.has(id)))
        .sort((a,b) => a.ageGap-b.ageGap || a.person.occupantId-b.person.occupantId);
      const sibling = siblings[0]?.j ?? -1;
      if (sibling !== -1) {group.push(tags[sibling]); assigned.add(sibling);}
    }
    groups.push(group);
  }
  return {household, brief:{...brief, bedroomGroups:groups}};
}
