/**
 * Prepare an explicit, reviewable correction when a retained building describes
 * a different ancestry for an otherwise exactly joined saved resident.
 *
 * This is proposal data only. It does not choose an authority automatically,
 * append a save receipt, rebuild a body, or admit movement. Production admission
 * still needs measured new-body clearance at unchanged player/NPC poses, market
 * acknowledgements and coherent render/examination/NPC readers. Keeping this
 * separate prevents a matching fingerprint from becoming permission to migrate.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 15:29:52
 * Dependents: None (Orphan)
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TownLifeState} from '../roster/agentLife';
import type {Household} from '../town/household';
import {householdMemberIdentity} from '../town/householdBrief';
import type {BuildingEventHistory} from './blueprintTypes';
import {readObservedBuildingSource, type BuildingSourceContext} from './buildingSource';

export interface ResidentAppearanceFacts {
  memberId: string;
  occupantId: number;
  name: string;
  homePlotId: number;
  bornDay: number;
  beforeRace: string;
  afterRace: string;
}

export interface ResidentAppearanceProposal {
  version: 1;
  recipe: 'saved-resident-appearance-v1';
  /** Explicit caller policy, never inferred from either fingerprint. */
  authority: 'canonical-town-resident';
  worldSeed: number;
  burgId: number;
  plotId: number;
  sourceObservedAt: string;
  sourceSignature: string;
  changes: ResidentAppearanceFacts[];
}

export interface ResidentAppearanceContext {
  worldSeed: number;
  burgId: number;
  life: TownLifeState;
  day: number;
  history?: BuildingEventHistory;
}

const refuse = (): never => { throw new Error('The retained resident appearance needs an exact source and saved-person join.'); };

async function sourceSignature(context: BuildingSourceContext): Promise<string> {
  // Full observed data includes goods, references, accepted source position and
  // already admitted corrections. The proposal itself is not attached to it.
  const bytes = new TextEncoder().encode(JSON.stringify(context));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function householdAndFacts(source: BuildingSourceContext, current: ResidentAppearanceContext,
  memberIds: readonly string[]): {household: Household; changes: ResidentAppearanceFacts[]} {
  if (current.worldSeed !== source.worldSeed || current.burgId !== source.burgId
    || !current.life.canonicalPopulation || !Number.isSafeInteger(current.day)
    || !memberIds.length || new Set(memberIds).size !== memberIds.length) refuse();
  const resolved = readObservedBuildingSource(source, source.source.plotId, current.history);
  const household = resolved.household;
  if (!household) return refuse();
  const home = /^b([0-9]+)$/.exec(household.homeId);
  // Custom/farm homes need their existing home-identity owner's admission;
  // proximity, array indices and name-only legacy aliases cannot supply it.
  if (!home) return refuse();
  const homePlotId = Number(home[1]);
  const changes = memberIds.map(memberId => {
    const members = household.members.map((member, index) => ({member, key: householdMemberIdentity(household, index)}))
      .filter(entry => entry.key === memberId);
    const people = Object.entries(current.life.villagers).filter(([, person]) => person.householdMemberId === memberId);
    if (members.length !== 1 || people.length !== 1) return refuse();
    const member = members[0].member, [recordKey, person] = people[0];
    if (String(person.occupantId) !== recordKey || !Number.isSafeInteger(person.occupantId)
      || person.name !== member.name || person.homePlotId !== homePlotId
      || !Number.isFinite(person.bornDay) || person.bornDay > current.day
      || person.diedDay !== undefined && person.diedDay <= current.day
      || !person.race?.trim() || !member.race?.trim() || person.race === member.race) return refuse();
    return {memberId, occupantId: person.occupantId, name: person.name, homePlotId,
      bornDay: person.bornDay, beforeRace: member.race, afterRace: person.race};
  });
  return {household, changes};
}

/** Caller explicitly nominates the saved-resident policy and exact people.
 * Neither an absent source nor a different family can become a correction. */
export async function proposeResidentAppearanceReconciliation(source: BuildingSourceContext,
  current: ResidentAppearanceContext, memberIds: readonly string[],
  authority: ResidentAppearanceProposal['authority']): Promise<ResidentAppearanceProposal> {
  if (authority !== 'canonical-town-resident') return refuse();
  const {changes} = householdAndFacts(source, current, memberIds);
  return {version: 1, recipe: 'saved-resident-appearance-v1', authority,
    worldSeed: source.worldSeed, burgId: source.burgId, plotId: source.source.plotId,
    sourceObservedAt: source.source.observedAt, sourceSignature: await sourceSignature(source), changes};
}

/** Read-only preview, not a production source reader or admission receipt.
 * Validation binds every changed fact again; JSON persistence alone grants no
 * fit, movement, room claim, family change, life event, meeting or permission. */
export async function previewResidentAppearanceReconciliation(source: BuildingSourceContext,
  current: ResidentAppearanceContext, proposal: ResidentAppearanceProposal): Promise<Household> {
  const expected = await proposeResidentAppearanceReconciliation(source, current,
    proposal.changes.map(change => change.memberId), proposal.authority);
  if (JSON.stringify(expected) !== JSON.stringify(proposal)) return refuse();
  const {household} = householdAndFacts(source, current, proposal.changes.map(change => change.memberId));
  const copy = structuredClone(household);
  const changes = new Map(proposal.changes.map(change => [change.memberId, change]));
  copy.members.forEach((member, index) => {
    const change = changes.get(householdMemberIdentity(copy, index));
    if (!change) return;
    member.race = change.afterRace;
    if (member.role === 'head') copy.ancestry = change.afterRace;
  });
  return copy;
}
