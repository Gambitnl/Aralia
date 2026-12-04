// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 01:39:23
 * Dependents: components/Worldforge/AgentSim3DPreview.tsx, components/Worldforge/AgentSimPreview.tsx, components/Worldforge/LivingWorldPreview.tsx, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/townsim/registerBurgMerchants.ts, systems/worldforge/townsim/townSimRegistration.ts
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { TownPlan } from "../artifacts";
import {appendRuralHouseholds} from './ruralHouseholds';
import {publicHouseWorkRoleForOwner} from './workHours';
import { assignEmployment } from './employment';
import type { Household, HouseholdMember } from '../town/household';
import { blueprintForPlot } from "../interior/generateInterior";
import type { BlueprintPlan, RoomPurpose } from "../interior/blueprintTypes";
import {
  childSeedPath,
  rngFromPath,
  streamPath,
  type SeedPath,
} from "../seedPath";
import {
  householdForPlot,
  householdMemberIdentity,
  householdPopulationForPlot,
  householdPopulationsForPlan,
} from "../town/householdBrief";
import type {
  AgeBand,
  Occupant,
  Occupation,
  TownPlot,
  TownRoster,
} from "./types";

/**
 * This file turns a generated Worldforge town plan into the people who live
 * and work there.
 *
 * The town generator owns streets and building plots. The canonical building
 * blueprint owns bedroom counts for each house. This roster pass sits between them:
 * every house receives a household sized to its bedrooms, and adult residents
 * are assigned to nearby market or workshop jobs. Names are injected so the
 * later FMG culture-name bridge can plug in without changing roster logic.
 *
 * Called by: future Worldforge ground/interior agent placement.
 * Depends on: TownPlan, blueprintForPlot, and seedPath deterministic streams.
 */

// ============================================================================
// Public Options
// ============================================================================
// The roster is deterministic, but culture-specific name generation is not part
// of this slice. Tests and future bridges provide a seeded callback here.
// ============================================================================

export interface GenerateTownRosterOptions {
  nameFor: (rng: { next(): number }) => string;
  /** Fitted homes by default; the explicit urban scope below includes all homes. */
  foundingAgePolicy?:'ancestry-lifespan-v1';
  /** Explicit new urban genesis: retain every source family, even before its
   * current home has been resized. This is population input, not a fit claim.
   * Omission retains the original fitted-home-only policy. */
  foundingHouseholdScope?:'urban-residential-v1';
}

// ============================================================================
// Internal Records
// ============================================================================
// This section tracks the mutable bookkeeping needed while building the pure
// output. The bookkeeping never leaves this file.
// ============================================================================

interface HousePlan {
  plot: TownPlot;
  capacity: number;
  centroid: [number, number];
}

interface WorkerNeed {
  plot: TownPlot;
  occupation: Extract<Occupation, "shopkeeper" | "artisan">;
  centroid: [number, number];
}

/** The canonical named-household fields copied onto a roster resident. */
interface NamedHouseholdIdentity {
  name: string;
  householdMemberId: string;
  retired?: boolean;
}

// ============================================================================
// Main Generator
// ============================================================================
// This section creates households first, then layers work assignments over the
// adult population. Population-backed houses bind their existing capacity-
// bounded roster slots to the exact named household that occupies the interior;
// they do not widen the street population to the town-scale census count.
// Stable ids come from insertion order: houses are sorted by plot id, occupants
// are created in household order, emergency workers follow, and servants close
// the roster without renaming or re-identifying the existing population.
// ============================================================================

export function generateTownRoster(
  plan: TownPlan,
  seedPath: SeedPath,
  opts: GenerateTownRosterOptions,
): TownRoster {
  if(opts.foundingAgePolicy!==undefined&&opts.foundingAgePolicy!=='ancestry-lifespan-v1')
    throw Error('Unsupported founding household policy.');
  if(opts.foundingHouseholdScope!==undefined
    &&(opts.foundingHouseholdScope!=='urban-residential-v1'||!opts.foundingAgePolicy))
    throw Error('A complete urban founding scope requires an explicit ancestry age policy.');
  const completeUrban=opts.foundingHouseholdScope==='urban-residential-v1';
  const freshHouseholds=new Map<number,Household>();
  const rosterPath = childSeedPath(seedPath, `roster:${plan.burgId}`);
  const houses = plan.plots
    .filter((plot) => completeUrban ? plot.pop?.residential === true : plot.role === "house")
    .map((plot) => ({
      plot,
      // A small existing shell is a housing deficit, not permission to omit
      // half the family. The new complete cohort bypasses the old bedroom cap.
      capacity: completeUrban ? 0 : capacityForHouse(plot, seedPath),
      centroid: centroidOf(plot),
    }))
    .sort((a, b) => a.plot.id - b.plot.id);
  const occupants: Occupant[] = [];
  const householdCounts = new Map<number, number>();
  const householdPopulations = householdPopulationsForPlan(plan);
  // Roster id -> named household member, read by the employment pass below.
  const namedMembers = new Map<number, HouseholdMember>();
  let nextId = 1;

  for (const house of houses) {
    // Preserve the historical capacity/count draws exactly. The town census can
    // be much larger than the enterable blueprint, so replacing this bounded
    // roster with every census member would overfill hundreds of real houses.
    const householdRng = rngFromPath(
      streamPath(rosterPath, `household:${house.plot.id}`),
    );
    // Bind as many existing slots as possible to the canonical named household.
    // Any surplus legacy slot remains generic; servants are reconciled below.
    const population = householdPopulationForPlot(house.plot);
    if(completeUrban&&(!Number.isSafeInteger(population?.occupants)||!(population!.occupants!>0)
      ||population?.homeId!==`b${house.plot.id}`))
      throw Error('Complete urban founding requires a positive census and canonical home-to-plot identity.');
    const namedHousehold = population
      ? householdForPlot(population, householdPopulations, seedPath,
        opts.foundingAgePolicy&&(completeUrban||(house.plot.householdLayoutRecipe==='household-demand-v1'||house.plot.householdLayoutRecipe==='household-demand-v2'))?opts.foundingAgePolicy:'legacy-human')
      : undefined;
    // A fitted source already sized its home for these people. The explicit
    // complete urban cohort instead supplies all families BEFORE resizing;
    // neither path may draw another partial family from the bedroom cap.
    // Untagged towns keep their original capacity/count/age RNG sequence.
    const preparedFamily = completeUrban || house.plot.householdLayoutRecipe === 'household-demand-v1' || house.plot.householdLayoutRecipe === 'household-demand-v2';
    if (preparedFamily && !namedHousehold) throw Error('The prepared home has no founding household.');
    if(preparedFamily&&opts.foundingAgePolicy)freshHouseholds.set(house.plot.id,namedHousehold!.household);
    const householdSize = preparedFamily ? namedHousehold!.household.members.length : chooseHouseholdSize(house.capacity, householdRng);
    const ageBands = preparedFamily ? namedHousehold!.household.members.map(member => member.ageBand) : chooseAgeBands(householdSize, householdRng);

    for (const [memberIndex, ageBand] of ageBands.entries()) {
      const namedMember = namedHousehold?.household.members[memberIndex];
      if (namedMember && namedHousehold) namedMembers.set(nextId, namedMember);
      occupants.push(
        createOccupant(
          nextId,
          namedMember?.ageBand ?? ageBand,
          house.plot.id,
          "resident",
          undefined,
          rosterPath,
          opts,
          namedMember && namedHousehold
            ? {
                name: namedMember.name,
                retired: /^retired\b/i.test(namedMember.occupation ?? ''),
                householdMemberId: householdMemberIdentity(
                  namedHousehold.household,
                  memberIndex,
                ),
              }
            : undefined,
        ),
      );
      nextId++;
    }

    householdCounts.set(house.plot.id, householdSize);
  }

  const workerNeeds = plan.plots
    .filter((plot) => plot.role === "market" || plot.role === "workshop")
    .map<WorkerNeed>((plot) => ({
      plot,
      occupation: plot.role === "market" ? "shopkeeper" : "artisan",
      centroid: centroidOf(plot),
    }))
    .sort((a, b) => a.plot.id - b.plot.id);

  // The economy already knows which family owns each workplace. Reserve those
  // heads before proximity fills unowned jobs, or an early nearby smithy can
  // steal the keeper of a later shop and split work from the household's trade.
  for (const need of workerNeeds) {
    const homeId = need.plot.pop?.proprietorHomeId;
    const owner = homeId && occupants.find(o => o.householdMemberId === `${homeId}:head` && o.workPlotId === undefined);
    if (owner) {
      owner.workPlotId = need.plot.id; owner.occupation = need.occupation;
      // Only the already joined proprietor gets evening hospitality hours.
      // Nearby fallback workers keep their own existing day-shift behavior.
      const role = publicHouseWorkRoleForOwner(need.plot.pop, homeId);
      if (role) owner.publicHouseWorkRole = role;
    }
  }
  for (const need of workerNeeds) {
    if (occupants.some(o => o.workPlotId === need.plot.id)) continue;
    const worker =
      findNearestAvailableAdult(occupants, need, houses) ??
      createOverflowWorker(
        need,
        houses,
        householdCounts,
        nextId,
        rosterPath,
        opts,
      );

    if (!worker) continue;

    if (worker.id === nextId) {
      occupants.push(worker);
      householdCounts.set(
        worker.homePlotId,
        (householdCounts.get(worker.homePlotId) ?? 0) + 1,
      );
      nextId++;
    }

    worker.workPlotId = need.plot.id;
    worker.occupation = need.occupation;
  }

  // Compatibility guard for a partially populated house: append only canonical
  // servants that were not already inserted with the full named household.
  // Current population-backed houses take the main path above, so this loop is
  // normally a no-op; retaining it protects older/custom plan shapes without
  // ever creating a duplicate member key.
  for (const house of houses) {
    const population = householdPopulationForPlot(house.plot);
    if (!population) continue;
    const resolved = householdForPlot(
      population,
      householdPopulations,
      seedPath,
      opts.foundingAgePolicy&&(completeUrban||(house.plot.householdLayoutRecipe==='household-demand-v1'||house.plot.householdLayoutRecipe==='household-demand-v2'))?opts.foundingAgePolicy:'legacy-human',
    );
    if (!resolved || resolved.wealth !== "wealthy") continue;

    for (const [memberIndex, member] of resolved.household.members.entries()) {
      if (member.role !== "servant") continue;
      const householdMemberId = householdMemberIdentity(
        resolved.household,
        memberIndex,
      );
      if (
        occupants.some(
          (occupant) => occupant.householdMemberId === householdMemberId,
        )
      ) {
        continue;
      }
      occupants.push(
        createOccupant(
          nextId,
          "adult",
          house.plot.id,
          "resident",
          undefined,
          rosterPath,
          opts,
          {
            name: member.name,
            householdMemberId,
          },
        ),
      );
      nextId++;
    }
  }

  // NPC lives (GG-600): earners take the town engine's home-to-work links.
  // This runs after every id is fixed and draws no random numbers, so names,
  // ids, keepers and servants stay exactly as they were.
  assignEmployment(plan, occupants, namedMembers);

  if(opts.foundingAgePolicy&&!freshHouseholds.size)throw Error(completeUrban
    ?'Complete urban founding requires populated source households.'
    :'A fresh founding policy requires fitted household homes.');
  // Keep every member's exact source through the existing kinship/life seam.
  // Expected IDs make a missing child or mixed extra worker a refusal rather
  // than quietly publishing a partial or invented family.
  for(const [plotId,household]of freshHouseholds){
    const expectedMemberIds=household.members.map((_,i)=>householdMemberIdentity(household,i));
    const rows=occupants.filter(o=>o.homePlotId===plotId);
    if(rows.length!==expectedMemberIds.length||rows.some(o=>!o.householdMemberId||!expectedMemberIds.includes(o.householdMemberId)))
      throw Error('The fitted founding household is incomplete.');
    for(const row of rows){
      const member=household.members[expectedMemberIds.indexOf(row.householdMemberId!)];
      row.foundingHousehold={homeId:household.homeId,agePolicy:'ancestry-lifespan-v1',
        member:{...member},expectedMemberIds:[...expectedMemberIds]};
    }
  }
  return {
    burgId: plan.burgId,
    // Append only after urban capacity, jobs and servants are finalized. Farm
    // sources cannot consume those RNG streams or recruit an existing worker.
    occupants:appendRuralHouseholds(plan,seedPath,occupants),
  };
}

// ============================================================================
// Household Sizing
// ============================================================================
// This section makes each house population agree with the room-packing pass.
// The bedroom cap is strict because interiors and visible occupants must not
// disagree when agents are later placed into rooms.
// ============================================================================

/**
 * These purposes all represented sleeping capacity in the retired six-role
 * InteriorPlan adapter. Keeping the exact closed set preserves household sizes
 * while reading the richer room purpose directly from the blueprint.
 */
const BEDROOM_PURPOSES = new Set<RoomPurpose>([
  "bedroom",
  "guest-room",
  "private-room",
  "solar",
  "servant-room",
]);

/** Count every above-ground sleeping room in the canonical blueprint. */
export function houseBedroomCount(plan: BlueprintPlan): number {
  return plan.floors
    .filter((floor) => floor.level >= 0)
    .reduce(
      (total, floor) =>
        total +
        floor.rooms.filter((room) => BEDROOM_PURPOSES.has(room.purpose)).length,
      0,
    );
}

function capacityForHouse(plot: TownPlot, seedPath: SeedPath): number {
  // Both explicit construction versions were sized against a named family.
  // Do not render a briefless v2 house to guess that already known capacity.
  if (plot.householdLayoutRecipe === 'household-demand-v1' || plot.householdLayoutRecipe === 'household-demand-v2') {
    if (!plot.pop?.residential || !Number.isSafeInteger(plot.pop.occupants) || !(plot.pop.occupants! > 0))
      throw Error('The prepared home has no founding household.');
    return plot.pop.occupants!;
  }
  // Briefless by design (BGv2 Task 11): the roster runs BEFORE households exist
  // — this bedroom count is an INPUT to sizing the household, so there is no
  // brief to pass yet. The 3D bake (groundChunkLoader) is where the founding
  // brief threads back in, after households are known.
  const bedroomCount = houseBedroomCount(blueprintForPlot(plot, seedPath));
  return Math.max(1, 2 * bedroomCount + 1);
}

function chooseHouseholdSize(
  capacity: number,
  rng: { next(): number },
): number {
  const weightedSizes = [1, 2, 2, 3, 3, 3, 4, 4, 5, 6];
  const picked =
    weightedSizes[Math.floor(rng.next() * weightedSizes.length)] ?? 3;
  return Math.max(1, Math.min(capacity, picked));
}

function chooseAgeBands(size: number, rng: { next(): number }): AgeBand[] {
  const ages: AgeBand[] = ["adult"];

  while (ages.length < size) {
    const roll = rng.next();
    if (roll < 0.55) {
      ages.push("adult");
    } else if (roll < 0.82) {
      ages.push("child");
    } else {
      ages.push("elder");
    }
  }

  return ages;
}

// ============================================================================
// Worker Assignment
// ============================================================================
// This section assigns one adult worker per market or workshop. Existing adults
// are preferred and sorted by walking-distance proxy: home centroid to work
// plot centroid. If every adult is already busy, a new adult worker is placed
// into the nearest house that still has bedroom capacity.
// ============================================================================

function findNearestAvailableAdult(
  occupants: Occupant[],
  need: WorkerNeed,
  houses: HousePlan[],
): Occupant | undefined {
  const houseById = new Map(houses.map((house) => [house.plot.id, house]));

  return occupants
    .filter(
      (occupant) =>
        occupant.ageBand === "adult" && occupant.workPlotId === undefined,
    )
    .map((occupant) => ({
      occupant,
      distance: distance(
        houseById.get(occupant.homePlotId)?.centroid,
        need.centroid,
      ),
    }))
    .sort((a, b) => a.distance - b.distance || a.occupant.id - b.occupant.id)[0]
    ?.occupant;
}

function createOverflowWorker(
  need: WorkerNeed,
  houses: HousePlan[],
  householdCounts: Map<number, number>,
  id: number,
  rosterPath: SeedPath,
  opts: GenerateTownRosterOptions,
): Occupant | undefined {
  const house = houses
    .filter(
      (candidate) =>
        (householdCounts.get(candidate.plot.id) ?? 0) < candidate.capacity,
    )
    .map((candidate) => ({
      house: candidate,
      distance: distance(candidate.centroid, need.centroid),
    }))
    .sort(
      (a, b) => a.distance - b.distance || a.house.plot.id - b.house.plot.id,
    )[0]?.house;

  if (!house) return undefined;

  return createOccupant(
    id,
    "adult",
    house.plot.id,
    need.occupation,
    need.plot.id,
    rosterPath,
    opts,
  );
}

// ============================================================================
// Occupant Creation
// ============================================================================
// This section centralizes names and stable ids. Each occupant gets an isolated
// name stream so future age or worker-assignment draws do not rename people.
// ============================================================================

function createOccupant(
  id: number,
  ageBand: AgeBand,
  homePlotId: number,
  occupation: Occupation,
  workPlotId: number | undefined,
  rosterPath: SeedPath,
  opts: GenerateTownRosterOptions,
  namedHousehold?: NamedHouseholdIdentity,
): Occupant {
  const nameRng = rngFromPath(streamPath(rosterPath, `name:${id}`));
  const occupant: Occupant = {
    id,
    name: namedHousehold?.name ?? opts.nameFor(nameRng),
    ageBand,
    homePlotId,
    occupation,
  };

  // Only people sourced from the named-household pipeline carry this bridge
  // key. Ordinary roster residents retain their byte-compatible shape.
  if (namedHousehold) {
    occupant.householdMemberId = namedHousehold.householdMemberId;
    // Retain the owner's existing job link/NPC id for stock and memory joins.
    // Retirement changes daily attendance, not ownership or identity.
    if (namedHousehold.retired) occupant.retired = true;
  }

  if (workPlotId !== undefined) {
    occupant.workPlotId = workPlotId;
  }

  return occupant;
}

// ============================================================================
// Geometry Helpers
// ============================================================================
// This section keeps the distance preference independent from any renderer. A
// simple footprint centroid is enough for assigning nearby shopkeepers because
// towns already place plots beside their streets.
// ============================================================================

function centroidOf(plot: TownPlot): [number, number] {
  const total = plot.footprint.reduce(
    (sum, point) => [sum[0] + point[0], sum[1] + point[1]] as [number, number],
    [0, 0] as [number, number],
  );
  return [total[0] / plot.footprint.length, total[1] / plot.footprint.length];
}

function distance(
  a: [number, number] | undefined,
  b: [number, number],
): number {
  if (!a) return Number.POSITIVE_INFINITY;
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
