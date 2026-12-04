/**
 * @file household.ts — lazy named household for one town building.
 *
 * "Who are they?" answered on demand. The population pass ({@link assignTownPopulation})
 * gives every home an occupant COUNT but no names — naming all 120k souls of a capital
 * eagerly is wasteful. Instead each building's household is generated lazily and
 * deterministically from the town seed + the building's stable `homeId`, so inspecting
 * a house always yields the same family, but unvisited houses cost nothing.
 * An explicit ancestry-lifespan-v1 request assigns coherent new founding ages
 * and records its household recipe. Omission preserves the original ages;
 * this generator never migrates an accepted family or admits a physical source.
 * Wealth is an explicit staffing input: the family stays byte-stable while a
 * wealthy home adds two deterministic, separately named live-in servants.
 *
 * Bridges to the whole-town roster/agent-sim: ancestry is drawn from the SAME
 * `TOWNSFOLK_RACES` distribution the roster uses, and occupations come from the
 * economy graph (proprietor/staff/labourer + workplace type) the population pass wires.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 03:41:09
 * Dependents: components/DesignPreview/steps/PreviewBlueprint.tsx, components/World3D/ResidentProfile.tsx, components/Worldforge/TownPlanView.tsx, systems/worldforge/bridge/buildingOccupancy.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/shopKeeperOccupancy.ts, systems/worldforge/interior/buildingSource.ts, systems/worldforge/interior/householdLayoutReferences.ts, systems/worldforge/interior/householdLayoutRevision.ts, systems/worldforge/interior/occupancy.ts, systems/worldforge/interior/residentAppearanceReconciliation.ts, systems/worldforge/roster/employment.ts, systems/worldforge/roster/generateTownRoster.ts, systems/worldforge/roster/types.ts, systems/worldforge/town/householdBrief.ts, systems/worldforge/townsim/householdNpc.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { rngFromPath, streamPath, type SeedPath } from '../seedPath';
import type { BuildingType } from './population';
import type { AgeBand } from '../roster/types';
import { TOWNSFOLK_RACES } from '../roster/family';
import type { BriefWealth } from '../interior/blueprintTypes';
import {lifespanForRace,childbearingWindow,residentAgeBand,residentElderAge} from '../townsim/lifespans';

/** Explicit new source only; omission preserves every historical draw. */
export type HouseholdAgePolicy='legacy-human'|'ancestry-lifespan-v1';

export interface HouseholdMember {
  /** A read-only life projection may carry its existing saved household key.
   * This does not assign a new identity or rewrite the original household. */
  memberId?: string;
  name: string;
  ageBand: AgeBand;
  age: number;
  /** Ancestry (a `raceGroups` name) — blood relatives share it; a married-in spouse may differ. */
  race: string;
  /** Role within the household for UI flavour. */
  role: 'head' | 'spouse' | 'child' | 'elder' | 'kin' | 'lodger' | 'servant';
  /** What they do — derived from the building's economy role (empty for children). */
  occupation: string;
}

/** Work context for the home, from the economy graph (population.assignWorkplaces). */
export interface HouseholdWork {
  role?: 'proprietor' | 'staff' | 'labourer';
  /** The workplace's building type (inn/smithy/…), when role is proprietor/staff. */
  workplaceType?: BuildingType;
}

export interface Household {
  /** Founding recipe metadata, not a migration or physical admission seal. */
  agePolicyRevision?:1;
  homeId: string;
  /** Family surname (the household is "the <surname>s"). */
  surname: string;
  /** Building type the family lives in (cottage/townhouse/tenement/farmstead). */
  dwelling: BuildingType;
  /** Bloodline ancestry of the household head. */
  ancestry: string;
  /** The head's trade — the household's public identity ("blacksmith", "farmer"). */
  occupation: string;
  members: HouseholdMember[];
  /** One-line description for tooltips ("The Ashbournes — a smith's household of 5"). */
  summary: string;
}

// Deterministic name material. Kept self-contained so a household never needs the
// heavy FMG culture namer; varied enough that adjacent homes read distinct.
const GIVEN_M = ['Aldric', 'Bram', 'Cale', 'Doran', 'Edmund', 'Faelan', 'Garrick', 'Hew', 'Ivo', 'Joss', 'Ksiv', 'Loran', 'Marek', 'Ned', 'Oswin', 'Pell', 'Roban', 'Sten', 'Tomas', 'Ulric', 'Wat'];
const GIVEN_F = ['Adela', 'Bryn', 'Cora', 'Della', 'Edith', 'Fenna', 'Gwen', 'Hilda', 'Isolde', 'Jora', 'Katla', 'Lys', 'Mara', 'Nessa', 'Orla', 'Petra', 'Rosa', 'Senna', 'Talia', 'Ysolde'];
const GIVEN_C = ['Tib', 'Wren', 'Pip', 'Lark', 'Robin', 'Sela', 'Cob', 'Maddy', 'Fen', 'Bess', 'Dob', 'Nan'];
const SUR_A = ['Ash', 'Brook', 'Black', 'Cole', 'Dun', 'Fair', 'Green', 'Hart', 'Iron', 'Marsh', 'Oak', 'Stone', 'Thorn', 'West', 'White', 'Wood'];
const SUR_B = ['bourne', 'croft', 'down', 'field', 'ford', 'hall', 'ham', 'hill', 'ley', 'mill', 'smith', 'stead', 'ton', 'well', 'wick', 'wright'];

const AGE_RANGE: Record<AgeBand, [number, number]> = { child: [3, 15], adult: [19, 56], elder: [58, 86] };

/** Wealthy homes employ two live-in servants; other wealth tiers employ none. */
export const WEALTHY_HOME_SERVANT_COUNT = 2;

// Trade nouns by workplace type — the proprietor's title and a staffer's role.
const PROPRIETOR_TRADE: Partial<Record<BuildingType, string>> = {
  inn: 'innkeeper', tavern: 'taverner', shop: 'shopkeeper', smithy: 'blacksmith', workshop: 'master artisan', civic: 'town official',
  library: 'librarian', guildhall: 'guildmaster', school: 'schoolmaster', barracks: 'watch captain',
  windmill: 'miller', lumbermill: 'sawyer', bakery: 'baker', shrine: 'shrine-keeper',
};
const STAFF_TRADE: Partial<Record<BuildingType, string>> = {
  inn: 'inn servant', tavern: 'serving-hand', shop: 'shop hand', smithy: "smith's apprentice", workshop: 'journeyman', civic: 'clerk',
  library: 'copyist', guildhall: 'guild clerk', school: 'usher', barracks: 'town guard',
  windmill: "miller's hand", lumbermill: 'mill-hand', bakery: "baker's hand", shrine: 'acolyte',
};

interface Rng { next(): number }
const pick = <T>(rng: Rng, arr: readonly T[]): T => arr[Math.floor(rng.next() * arr.length)] ?? arr[0];
const ageIn = (rng: Rng, band: AgeBand): number => {
  const [lo, hi] = AGE_RANGE[band];
  return lo + Math.floor(rng.next() * (hi - lo + 1));
};

/** The head's trade from dwelling + economy role. */
function headOccupation(dwelling: BuildingType, work?: HouseholdWork): string {
  if (dwelling === 'farmstead') return 'farmer';
  if (work?.role === 'proprietor' && work.workplaceType) return PROPRIETOR_TRADE[work.workplaceType] ?? 'tradesfolk';
  if (work?.role === 'staff' && work.workplaceType) return STAFF_TRADE[work.workplaceType] ?? 'labourer';
  return 'labourer';
}

/**
 * Generate (lazily) the named household living in one building. `occupants` is the
 * resident count from {@link assignTownPopulation}; `dwelling` its building type;
 * `work` the economy role (so the head gets a real trade); `wealth` decides
 * whether two live-in servants join the named household. Deterministic per
 * (town seed, homeId, wealth).
 */
export function generateHousehold(
  townSeed: SeedPath,
  homeId: string,
  occupants: number,
  dwelling: BuildingType = 'cottage',
  work?: HouseholdWork,
  wealth: BriefWealth = 'common',
  agePolicy:HouseholdAgePolicy='legacy-human',
): Household {
  if(agePolicy!=='legacy-human'&&agePolicy!=='ancestry-lifespan-v1')throw Error('Unsupported founding household age policy.');
  const rng = rngFromPath(streamPath(townSeed, `home:${homeId}`));
  const surname = pick(rng, SUR_A) + pick(rng, SUR_B);
  const ancestry = pick(rng, TOWNSFOLK_RACES);
  const occupation = headOccupation(dwelling, work);
  const n = Math.max(1, occupants);
  const members: HouseholdMember[] = [];

  // Tenements hold several unrelated households crammed in; cottages/townhouses/
  // farmsteads hold one family. We name one representative family + lodgers.
  const head: HouseholdMember = {
    name: `${pick(rng, rng.next() < 0.5 ? GIVEN_M : GIVEN_F)} ${surname}`,
    ageBand: n >= 2 && rng.next() < 0.18 ? 'elder' : 'adult',
    age: 0, race: ancestry, role: 'head', occupation: '',
  };
  head.age = ageIn(rng, head.ageBand);
  head.occupation = head.ageBand === 'elder' ? `retired ${occupation}` : occupation;
  members.push(head);

  let remaining = n - 1;
  // A spouse for most multi-person homes (may have married in from another ancestry).
  if (remaining > 0 && rng.next() < 0.78) {
    const sp: HouseholdMember = {
      name: `${pick(rng, rng.next() < 0.5 ? GIVEN_M : GIVEN_F)} ${surname}`,
      ageBand: head.ageBand === 'elder' ? 'elder' : 'adult', age: 0,
      race: rng.next() < 0.12 ? pick(rng, TOWNSFOLK_RACES) : ancestry,
      role: 'spouse', occupation: 'keeps the household',
    };
    sp.age = ageIn(rng, sp.ageBand);
    members.push(sp); remaining--;
  }
  // Children fill the next slots, then any extra adults are kin/lodgers.
  const kids = dwelling === 'tenement' ? Math.min(remaining, 1 + Math.floor(rng.next() * 2)) : remaining;
  for (let i = 0; i < remaining; i++) {
    if (i < kids) {
      members.push({ name: `${pick(rng, GIVEN_C)} ${surname}`, ageBand: 'child', age: ageIn(rng, 'child'), race: ancestry, role: 'child', occupation: '' });
    } else {
      const lodger = dwelling === 'tenement';
      const isElder = rng.next() < 0.25;
      members.push({
        name: `${pick(rng, rng.next() < 0.5 ? GIVEN_M : GIVEN_F)} ${lodger ? pick(rng, SUR_A) + pick(rng, SUR_B) : surname}`,
        ageBand: isElder ? 'elder' : 'adult',
        age: ageIn(rng, isElder ? 'elder' : 'adult'),
        race: lodger ? pick(rng, TOWNSFOLK_RACES) : ancestry,
        role: lodger ? 'lodger' : (isElder ? 'elder' : 'kin'),
        occupation: isElder ? 'retired' : lodger ? 'lodger' : 'helps the household',
      });
    }
  }

  // Wealthy households receive two real adult servants after the family has
  // been generated. Their isolated stream preserves every pre-existing family
  // name and age while giving staff stable identities of their own.
  const servantCount = wealth === 'wealthy' ? WEALTHY_HOME_SERVANT_COUNT : 0;
  const servantRng = rngFromPath(streamPath(townSeed, `home:${homeId}:servants`));
  for (let i = 0; i < servantCount; i++) {
    const servantSurname = pick(servantRng, SUR_A) + pick(servantRng, SUR_B);
    members.push({
      name: `${pick(servantRng, servantRng.next() < 0.5 ? GIVEN_M : GIVEN_F)} ${servantSurname}`,
      ageBand: 'adult',
      age: ageIn(servantRng, 'adult'),
      race: pick(servantRng, TOWNSFOLK_RACES),
      role: 'servant',
      occupation: 'household servant',
    });
  }

  const kidCount = members.filter((m) => m.role === 'child').length;
  const trade = dwelling === 'farmstead' ? 'farming' : `${occupation}'s`;
  const article = /^[aeiou]/i.test(trade) ? 'an' : 'a';
  const staffing = servantCount > 0
    ? `, with ${servantCount} household servants`
    : '';
  const summary =
    n === 1
      ? servantCount > 0
        ? `${head.name}, ${occupation}, lives here${staffing}`
        : `${head.name}, ${occupation}, lives here alone`
      : dwelling === 'tenement'
        ? `${n} lodgers crammed into a tenement${staffing}`
        : `The ${surname}s — ${article} ${trade} household of ${n}${kidCount ? `, ${kidCount} child${kidCount > 1 ? 'ren' : ''}` : ''}${staffing}`;

  const household:Household={homeId,surname,dwelling,ancestry,occupation,members,summary};
  if(agePolicy==='ancestry-lifespan-v1')assignFreshHouseholdAges(household,townSeed);
  return household;
}

/** Only newly requested households enter this recipe. Names, ancestry, work,
 * membership and RNG of the retained generator above remain unchanged.
 * Birth ages for both parents stay inside the existing fertility windows;
 * this does not invent adoption or alter an accepted family's genealogy. */
function assignFreshHouseholdAges(household:Household,townSeed:SeedPath):void {
 const rng=rngFromPath(streamPath(townSeed,`home:${household.homeId}:ancestry-ages:v1`));
 const parents=household.members.filter(m=>m.role==='head'||m.role==='spouse');
 const children=household.members.filter(m=>m.role==='child');
 const draw=(lo:number,hi:number):number=>{
  lo=Math.ceil(lo);hi=Math.floor(hi);
  if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo>hi)throw Error('The founding household has no coherent age range.');
  return lo+Math.floor(rng.next()*(hi-lo+1));
 };
 if(children.length){
  // A mixed-ancestry couple shares one calendar. Restrict the children's
  // spread to the shorter parent window instead of scaling each family
  // member independently and accidentally placing a child before a birth.
  const spread=Math.floor(Math.min(...parents.map(p=>{
   const w=childbearingWindow(p.race);return w.max-w.min;
  })));
  for(const child of children){
   const adultAt=lifespanForRace(child.race).comingOfAge;
   const hi=Math.min(adultAt-1,spread,...parents.map(p=>{
    const life=lifespanForRace(p.race);return life.maxAge-life.comingOfAge-1;
   }));
   child.age=draw(Math.min(3,hi),hi);
  }
 }
 const oldest=Math.max(0,...children.map(m=>m.age)),youngest=children.length?Math.min(...children.map(m=>m.age)):0;
 for(const member of household.members){
  const life=lifespanForRace(member.race),elderAt=residentElderAge(member.race);
  if(member.role!=='child'){
   let lo=member.ageBand==='elder'?elderAt:life.comingOfAge,
    hi=member.ageBand==='elder'?life.maxAge-1:elderAt-1;
   if(children.length&&parents.includes(member)){
    const fertility=childbearingWindow(member.race),minParent=fertility.min+oldest,
     maxParent=Math.min(life.maxAge-1,fertility.max+youngest);
    // Chronology takes precedence over a legacy drawn elder label. Explicit
    // retirement/work status remains independent of a biological age band.
    if(Math.ceil(Math.max(lo,minParent))<=Math.floor(Math.min(hi,maxParent))){
     lo=Math.max(lo,minParent);hi=Math.min(hi,maxParent);
    }else {lo=minParent;hi=maxParent;}
   }
   member.age=draw(lo,hi);
  }
  member.ageBand=residentAgeBand(member.age,member.race,'ancestry-lifespan-v1');
 }
 household.agePolicyRevision=1;
}
