/**
 * This file proves the new Worldforge town roster pass behaves like a stable
 * game-system contract, not a one-off data sketch.
 *
 * It builds rosters from both a real generated town and a tiny hand-authored
 * town. The real town catches integration drift with the existing town and
 * interior generators; the synthetic town pins workshop and market behavior
 * that the current town generator does not always emit yet.
 *
 * Called by: Vitest when agents verify `src/systems/worldforge/roster/`.
 * Depends on: generateTownRoster, generateTownPlan, blueprintForPlot, seedPath.
 */

import { blueprintForPlot } from "../../interior/generateInterior";
import { rootSeedPath } from "../../seedPath";
import { generateTownPlan as generateEngineTown } from "../../town/townEngine";
import { toArtifactPlan } from "../../town/townPlanAdapter";
import type { RegionTownSite, TownPlan } from "../../artifacts";
import { WEALTHY_HOME_SERVANT_COUNT } from "../../town/household";
import {
  householdForPlot,
  householdMemberIdentity,
  householdPopulationForPlot,
  householdPopulationsForPlan,
} from "../../town/householdBrief";
import { generateTownRoster, houseBedroomCount } from "../generateTownRoster";

// ============================================================================
// Fixtures
// ============================================================================
// This section keeps test towns small and readable. The generated fixture copies
// the town-test pattern so roster tests exercise the same shape real Worldforge
// towns already produce.
// ============================================================================

const WORLD_SEED = 42;
const SEED_PATH = rootSeedPath(WORLD_SEED);

it('uses every existing named family member only for an explicitly prepared household home',()=>{
  const plan=syntheticPlan(),home=plan.plots.find(p=>p.id===10)!;
  home.pop={buildingType:'townhouse',residential:true,occupants:6,homeId:'prepared-family',district:'common'};
  home.householdLayoutRecipe='household-demand-v1';
  const population=householdPopulationForPlot(home)!;
  const household=householdForPlot(population,householdPopulationsForPlan(plan),SEED_PATH)!.household;
  const before=JSON.stringify(plan),roster=generateTownRoster(plan,SEED_PATH,{nameFor});
  const residents=roster.occupants.filter(o=>o.homePlotId===10);
  expect(residents.map(o=>o.householdMemberId)).toEqual(household.members.map((_,i)=>householdMemberIdentity(household,i)));
  expect(residents.map(o=>o.name)).toEqual(household.members.map(m=>m.name));
  expect(JSON.stringify(plan)).toBe(before);
});

function makeSite(
  envelopeSize: number,
  gateCount: number,
  burgId = 77,
): RegionTownSite {
  const envelope = {
    x: 10_000,
    y: 20_000,
    width: envelopeSize,
    height: envelopeSize,
  };
  const cx = envelope.x + envelope.width / 2;
  const cy = envelope.y + envelope.height / 2;
  const gates: RegionTownSite["gates"] = [];

  for (let i = 0; i < gateCount; i++) {
    const angle = (i / gateCount) * Math.PI * 2;
    gates.push([
      cx + Math.cos(angle) * (envelopeSize / 2),
      cy + Math.sin(angle) * (envelopeSize / 2),
    ]);
  }

  return { burgId, envelope, gates };
}

function generatedPlan(): TownPlan {
  // The owned Voronoi-ward generator (`townEngine`) + `toArtifactPlan` — the same
  // path live towns use, after the retired rect `generateTownPlan.ts`. The site
  // envelope becomes the generation footprint.
  const { envelope, burgId } = makeSite(2_000, 4);
  const footprint: Array<[number, number]> = [
    [envelope.x, envelope.y],
    [envelope.x + envelope.width, envelope.y],
    [envelope.x + envelope.width, envelope.y + envelope.height],
    [envelope.x, envelope.y + envelope.height],
  ];
  return toArtifactPlan(
    generateEngineTown(footprint, SEED_PATH, { population: 4000 }),
    burgId,
  ).plan;
}

function syntheticPlan(): TownPlan {
  return {
    burgId: 314,
    streets: [
      {
        id: 1,
        centerline: [
          [0, 0],
          [260, 0],
        ],
        widthFt: 20,
      },
    ],
    plots: [
      {
        id: 10,
        role: "house",
        storeys: 1,
        footprint: [
          [0, 40],
          [60, 40],
          [60, 85],
          [0, 85],
        ],
      },
      {
        id: 11,
        role: "house",
        storeys: 1,
        footprint: [
          [90, 40],
          [150, 40],
          [150, 85],
          [90, 85],
        ],
      },
      {
        id: 20,
        role: "market",
        storeys: 2,
        footprint: [
          [30, -90],
          [110, -90],
          [110, -30],
          [30, -30],
        ],
      },
      {
        id: 30,
        role: "workshop",
        storeys: 1,
        footprint: [
          [170, 40],
          [230, 40],
          [230, 85],
          [170, 85],
        ],
      },
    ],
  };
}

/** Architecture wealth intentionally overrides an older common-pop stamp. */
function wealthySyntheticPlan(): TownPlan {
  const plan = syntheticPlan();
  const wealthyHome = plan.plots.find((plot) => plot.id === 10);
  if (!wealthyHome) throw new Error("Synthetic wealthy home is missing");

  wealthyHome.pop = {
    buildingType: "townhouse",
    residential: true,
    occupants: 4,
    homeId: "wealthy-home-10",
    district: "common",
  };
  wealthyHome.architecture = { wealth: "wealthy" } as never;
  return plan;
}

/** Architecture without population cannot invent a roster-only household. */
function architectureOnlyWealthyPlan(): TownPlan {
  const plan = syntheticPlan();
  const wealthyHome = plan.plots.find((plot) => plot.id === 10);
  if (!wealthyHome)
    throw new Error("Synthetic architecture-only home is missing");
  wealthyHome.architecture = { wealth: "wealthy" } as never;
  return plan;
}

const nameFor = (rng: { next(): number }): string =>
  `Name-${Math.floor(rng.next() * 10_000)}`;

// ============================================================================
// Shared Checks
// ============================================================================
// This section uses aggregate counters instead of per-occupant expect calls.
// That matches the Worldforge test convention for large generated structures.
// ============================================================================

function householdCounts(
  roster: ReturnType<typeof generateTownRoster>,
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const occupant of roster.occupants) {
    counts.set(occupant.homePlotId, (counts.get(occupant.homePlotId) ?? 0) + 1);
  }
  return counts;
}

function capacityForHouse(plan: TownPlan): Map<number, number> {
  const capacities = new Map<number, number>();
  for (const plot of plan.plots) {
    if (plot.role !== "house") continue;
    // Reuse the production bedroom count (all floors) so this check can't drift
    // from the roster's own capacity math the way a local copy silently did.
    const bedroomCount = houseBedroomCount(blueprintForPlot(plot, SEED_PATH));
    // Wealthy servants share their dedicated room and are additive to the
    // pre-existing family cap; this mirrors their late roster insertion.
    const servantCapacity =
      plot.pop?.district === "wealthy" ||
      plot.architecture?.wealth === "wealthy"
        ? WEALTHY_HOME_SERVANT_COUNT
        : 0;
    capacities.set(plot.id, 2 * bedroomCount + 1 + servantCapacity);
  }
  return capacities;
}

// ============================================================================
// Roster Behavior
// ============================================================================
// These tests define the public promise for the roster pass: deterministic
// people, valid housing, valid work assignments, and a frozen sample output.
// ============================================================================

it("is deterministic for a real generated town", () => {
  const plan = generatedPlan();
  const first = generateTownRoster(plan, SEED_PATH, { nameFor });
  const second = generateTownRoster(plan, SEED_PATH, { nameFor });

  expect(second).toEqual(first);
});

it("keeps every generated-town occupant in an existing house within bedroom capacity", () => {
  const plan = generatedPlan();
  const roster = generateTownRoster(plan, SEED_PATH, { nameFor });
  const houseIds = new Set(
    plan.plots.filter((plot) => plot.role === "house").map((plot) => plot.id),
  );
  const capacities = capacityForHouse(plan);
  const counts = householdCounts(roster);

  let invalidHome = 0;
  let overCapacity = 0;
  for (const occupant of roster.occupants) {
    if (!houseIds.has(occupant.homePlotId)) invalidHome++;
  }
  for (const [plotId, count] of counts) {
    if (count > (capacities.get(plotId) ?? 0)) overCapacity++;
  }

  expect(invalidHome).toBe(0);
  expect(overCapacity).toBe(0);
});

it("assigns market and workshop workers from valid adult households", () => {
  const plan = syntheticPlan();
  const roster = generateTownRoster(plan, SEED_PATH, { nameFor });
  const ids = new Set<number>();
  const homeHouseIds = new Set(
    plan.plots.filter((plot) => plot.role === "house").map((plot) => plot.id),
  );
  const marketIds = new Set(
    plan.plots.filter((plot) => plot.role === "market").map((plot) => plot.id),
  );
  const workshopIds = new Set(
    plan.plots
      .filter((plot) => plot.role === "workshop")
      .map((plot) => plot.id),
  );

  let duplicateIds = 0;
  let invalidHomes = 0;
  let invalidWorkers = 0;
  let marketShopkeepers = 0;
  let workshopArtisans = 0;
  for (const occupant of roster.occupants) {
    if (ids.has(occupant.id)) duplicateIds++;
    ids.add(occupant.id);
    if (!homeHouseIds.has(occupant.homePlotId)) invalidHomes++;
    if (occupant.workPlotId !== undefined && occupant.ageBand !== "adult")
      invalidWorkers++;
    if (
      occupant.workPlotId !== undefined &&
      !marketIds.has(occupant.workPlotId) &&
      !workshopIds.has(occupant.workPlotId)
    )
      invalidWorkers++;
    if (
      occupant.occupation === "shopkeeper" &&
      marketIds.has(occupant.workPlotId ?? -1)
    )
      marketShopkeepers++;
    if (
      occupant.occupation === "artisan" &&
      workshopIds.has(occupant.workPlotId ?? -1)
    )
      workshopArtisans++;
  }

  expect(duplicateIds).toBe(0);
  expect(invalidHomes).toBe(0);
  expect(invalidWorkers).toBe(0);
  expect(marketShopkeepers).toBeGreaterThanOrEqual(marketIds.size);
  expect(workshopArtisans).toBeGreaterThanOrEqual(workshopIds.size);
});

it("keeps every household anchored by at least one adult", () => {
  const roster = generateTownRoster(syntheticPlan(), SEED_PATH, { nameFor });
  const adultCounts = new Map<number, number>();
  const allHomes = new Set<number>();
  for (const occupant of roster.occupants) {
    allHomes.add(occupant.homePlotId);
    if (occupant.ageBand === "adult") {
      adultCounts.set(
        occupant.homePlotId,
        (adultCounts.get(occupant.homePlotId) ?? 0) + 1,
      );
    }
  }

  let missingAdults = 0;
  for (const homePlotId of allHomes) {
    if ((adultCounts.get(homePlotId) ?? 0) < 1) missingAdults++;
  }

  expect(missingAdults).toBe(0);
});

it("uses one deterministic named household population for roster and interior joins", () => {
  const plan = wealthySyntheticPlan();
  const first = generateTownRoster(plan, SEED_PATH, {
    nameFor,
  });
  const second = generateTownRoster(plan, SEED_PATH, {
    nameFor,
  });
  const populations = householdPopulationsForPlan(plan);
  const population = householdPopulationForPlot(
    plan.plots.find((plot) => plot.id === 10)!,
  )!;
  const household = householdForPlot(
    population,
    populations,
    SEED_PATH,
  )!.household;
  const namedMembers = household.members
    .map((member, memberIndex) => ({
      name: member.name,
      householdMemberId: householdMemberIdentity(household, memberIndex),
      role: member.role,
    }));
  const rosterMembers = first.occupants.filter(
    (occupant) =>
      occupant.homePlotId === 10 && occupant.householdMemberId !== undefined,
  );

  // Every joined roster slot matches one real scheduled body, while the roster
  // count remains bounded by bedroom capacity instead of adopting the larger
  // town-census count.
  const canonicalByKey = new Map(
    namedMembers.map((member) => [member.householdMemberId, member.name]),
  );
  expect(rosterMembers.length).toBeGreaterThan(0);
  expect(
    rosterMembers.every(
      (member) =>
        canonicalByKey.get(member.householdMemberId!) === member.name,
    ),
  ).toBe(true);
  expect(
    new Set(rosterMembers.map((member) => member.householdMemberId)).size,
  ).toBe(rosterMembers.length);
  expect(namedMembers.filter(({ role }) => role === "servant")).toHaveLength(
    WEALTHY_HOME_SERVANT_COUNT,
  );
  expect(second).toEqual(first);
});

it("does not create roster-only servants for architecture without population", () => {
  const ordinary = generateTownRoster(syntheticPlan(), SEED_PATH, { nameFor });
  const architectureOnly = generateTownRoster(
    architectureOnlyWealthyPlan(),
    SEED_PATH,
    { nameFor },
  );

  expect(architectureOnly).toEqual(ordinary);
  expect(
    architectureOnly.occupants.some((occupant) => occupant.householdMemberId),
  ).toBe(false);
});

it("matches the frozen roster golden for a tiny mixed-use town", () => {
  const roster = generateTownRoster(syntheticPlan(), SEED_PATH, { nameFor });

  expect(roster).toMatchSnapshot("synthetic-roster-golden");
});

import {assignFamilies} from '../family';
import {initTownSimState,ageOf} from '../../townsim/townSim';
import {livingRosterAt} from '../agentLife';
import {residentAgeBand} from '../../townsim/lifespans';

function freshNamedFixture(){
 const plan=syntheticPlan(),home=plan.plots.find(p=>p.id===10)!;
 home.pop={buildingType:'townhouse',residential:true,occupants:6,homeId:'prepared-family',district:'common'};
 home.householdLayoutRecipe='household-demand-v1';
 return {plan,home};
}
describe('explicit fitted founding source through registration',()=>{
 it('retains complete new urban families independently of the old shell capacity, including mixed home/work plots',()=>{
  const plan=syntheticPlan();
  for(const plot of plan.plots.filter(p=>[10,11,20].includes(p.id))){
   plot.pop={homeId:`b${plot.id}`,residential:true,occupants:plot.id===10?6:4,
    buildingType:plot.id===20?'shop':'townhouse',district:'common'};
   // Deliberately too small to claim a furnished fit. Population is the input
   // that later land/building planning must accommodate, never a bed-cap draw.
   if(plot.id===10)plot.footprint=[[0,0],[10,0],[10,10],[0,10]];
  }
  const before=JSON.stringify(plan),policy='ancestry-lifespan-v1' as const;
  const roster=generateTownRoster(plan,SEED_PATH,{nameFor,foundingAgePolicy:policy,foundingHouseholdScope:'urban-residential-v1'});
  const families=assignFamilies(roster.occupants,SEED_PATH),life=initTownSimState(plan.burgId,roster,families,new Map(),0);
  for(const home of plan.plots.filter(p=>p.pop?.residential)){
   const expected=householdForPlot(householdPopulationForPlot(home)!,householdPopulationsForPlan(plan),SEED_PATH,policy)!.household;
   const people=roster.occupants.filter(p=>p.homePlotId===home.id);
   expect(people.map(p=>p.householdMemberId)).toEqual(expected.members.map((_,i)=>householdMemberIdentity(expected,i)));
   expect(people.map(p=>p.foundingHousehold?.member)).toEqual(expected.members);
   for(const person of people){
    const saved=life.villagers[person.id];expect(saved.agePolicy).toBe(policy);
    expect(ageOf(saved,0)).toBe(person.foundingHousehold!.member.age);
    if(saved.spouseId!==undefined){
     expect(life.villagers[saved.spouseId].spouseId).toBe(saved.occupantId);
     expect(residentAgeBand(ageOf(saved,0),saved.race,policy)).not.toBe('child');
    }
   }
  }
  expect(roster.occupants.every(p=>p.foundingHousehold)).toBe(true);
  expect(JSON.stringify(plan)).toBe(before);
 });

 it('refuses a complete urban scope without policy or canonical home identity',()=>{
  expect(()=>generateTownRoster(syntheticPlan(),SEED_PATH,{nameFor,foundingHouseholdScope:'urban-residential-v1'}))
   .toThrow(/explicit ancestry/);
  const {plan}=freshNamedFixture();
  expect(()=>generateTownRoster(plan,SEED_PATH,{nameFor,foundingAgePolicy:'ancestry-lifespan-v1',foundingHouseholdScope:'urban-residential-v1'}))
   .toThrow(/home-to-plot/);
  plan.plots.find(p=>p.id===10)!.pop!.homeId='b10';
  for(const occupants of [0,-1,1.5,Infinity]){
   plan.plots.find(p=>p.id===10)!.pop!.occupants=occupants;
   expect(()=>generateTownRoster(plan,SEED_PATH,{nameFor,foundingAgePolicy:'ancestry-lifespan-v1',foundingHouseholdScope:'urban-residential-v1'}))
    .toThrow(/positive census/);
  }
 });
 it('uses the same member facts for roster, kinship, birth dates and later life after JSON reload',()=>{
  const {plan,home}=freshNamedFixture(),before=JSON.stringify(plan),policy='ancestry-lifespan-v1' as const;
  const expected=householdForPlot(householdPopulationForPlot(home)!,householdPopulationsForPlan(plan),SEED_PATH,policy)!.household;
  const roster=generateTownRoster(plan,SEED_PATH,{nameFor,foundingAgePolicy:policy});
  const selected=roster.occupants.filter(o=>o.homePlotId===10);
  expect(selected).toHaveLength(expected.members.length);
  expect(selected.map(o=>o.foundingHousehold?.member)).toEqual(expected.members);
  const families=assignFamilies(roster.occupants,SEED_PATH),startDay=321;
  const legacy=generateTownRoster(plan,SEED_PATH,{nameFor}),legacyFamilies=assignFamilies(legacy.occupants,SEED_PATH);
  for(const o of roster.occupants.filter(o=>!o.foundingHousehold))expect(families.get(o.id)).toEqual(legacyFamilies.get(o.id));
  const state=initTownSimState(plan.burgId,roster,families,new Map(),startDay);
  const restored=JSON.parse(JSON.stringify(state)) as typeof state;
  const mismatched=new Map(families);mismatched.set(selected[0].id,{...families.get(selected[0].id)!,age:0});
  expect(()=>initTownSimState(plan.burgId,roster,mismatched,new Map(),startDay)).toThrow(/founding/i);
  for(const person of selected){
   const member=person.foundingHousehold!.member,v=restored.villagers[person.id];
   expect(v.agePolicy).toBe(policy);expect(ageOf(v,startDay)).toBe(member.age);expect(v.race).toBe(member.race);
   expect(families.get(person.id)?.age).toBe(member.age);
   if(member.role==='servant'||member.role==='lodger'||member.role==='kin'){
    expect(v.spouseId).toBeUndefined();expect(v.parentIds).toEqual([]);
   }
   if(member.role==='child'){
    expect(v.parentIds).toEqual(selected.filter(p=>['head','spouse'].includes(p.foundingHousehold!.member.role)).map(p=>p.id));
    for(const parent of v.parentIds)expect(restored.villagers[parent].childIds).toContain(person.id);
   }
  }
  const projected=livingRosterAt(restored,roster,startDay,'legacy-human');
  for(const p of selected)expect(projected.occupants.find(o=>o.id===p.id)?.ageBand)
   .toBe(residentAgeBand(ageOf(restored.villagers[p.id],startDay),restored.villagers[p.id].race,policy));
  expect(JSON.stringify(plan)).toBe(before);
 });
 it('refuses an incomplete, renamed, duplicate-key or chronologically altered claimed family',()=>{
  const {plan}=freshNamedFixture(),roster=generateTownRoster(plan,SEED_PATH,{nameFor,foundingAgePolicy:'ancestry-lifespan-v1'});
  const selected=roster.occupants.filter(o=>o.foundingHousehold);
  expect(selected.length).toBeGreaterThan(1);
  expect(()=>assignFamilies(roster.occupants.filter(o=>o.id!==selected[0].id),SEED_PATH)).toThrow(/founding/i);
  for(const mutate of [
   (people:typeof roster.occupants)=>{people.find(o=>o.foundingHousehold)!.name='Wrong person';},
   (people:typeof roster.occupants)=>{const rows=people.filter(o=>o.foundingHousehold);rows[1].householdMemberId=rows[0].householdMemberId;},
   (people:typeof roster.occupants)=>{people.find(o=>o.foundingHousehold?.member.role==='head')!.foundingHousehold!.member.age=0;},
  ]){
   const people=structuredClone(roster.occupants);mutate(people);
   expect(()=>assignFamilies(people,SEED_PATH)).toThrow(/founding/i);
  }
 });
 it('requires a fitted source before opting into complete named founding facts',()=>{
  expect(()=>generateTownRoster(syntheticPlan(),SEED_PATH,{nameFor,foundingAgePolicy:'ancestry-lifespan-v1'})).toThrow(/fitted/i);
 });
});
