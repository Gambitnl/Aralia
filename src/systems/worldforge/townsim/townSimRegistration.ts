/**
 * @file townSimRegistration.ts — Plan D: build a living-world sim state for a
 * REAL burg (not a demo town), so visiting a town registers it into the sim.
 *
 * Uses the SAME canonical town pipeline the 3D world renders from
 * (getCanonicalTownPlan → toArtifactPlan → generateTownRoster with the burg's
 * culture namer), so the chronicle is about this burg's real people. Then tags
 * key NPCs (Plan B), records lot-safe future growth options from each exact
 * production blueprint, and seeds the life-event sim at the current game day.
 * Registration is where town geometry and persisted simulation state coexist,
 * so future additions are fixed here rather than rerolled years later.
 *
 * Per the no-fallback directive, this does not swallow errors: it is only called
 * for real town tiles, where the canonical town generation already succeeds
 * (it's what renders the 3D town the player is entering).
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 04:40:51
 * Dependents: hooks/actions/handleWorldEvents.ts, state/reducers/worldReducer.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts
 * Imports: 23 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { SeededRandom } from '../../../utils/random/seededRandom';
import { getBridgeAtlas, getBurgNamer, getBurgCultureType } from '../bridge/legacySubmapBridge';
import { getCanonicalTownPlan, canonicalTownSeedPath } from '../town/canonicalTown';
import { toArtifactPlan } from '../town/townPlanAdapter';
import { generateTownRoster } from '../roster/generateTownRoster';
import {readObservedTownSourceSync,type TownSourceContent} from '../town/observedTownSource';
import {prepareHouseholdFoundingOrigin,readHouseholdFoundingOrigin,type PreparedHouseholdTown} from '../town/preparedHouseholdTown';
import { assignFamilies } from '../roster/family';
import { makeSeedPath, seedFromPath } from '../seedPath';
import { DAYS_PER_YEAR } from './constants';
import { assignKeyNpcs } from './keyNpcs';
import { initTownSimState } from './townSim';
import { fillShopsForSavedTown, seedShopsFromRoster } from './shopLife';
import { advanceTown } from './townSimRegistry';
import type { TownSimState } from './types';
import type { TownPlan } from '../artifacts';
import type { TownRoster } from '../roster/types';
import { blueprintForPlot } from '../interior/generateInterior';
import { planBuildingExtensionCandidates } from '../interior/buildingExtensions';
import type { SeedPath } from '../seedPath';
import { climateForBiomeId } from '../town/architectureStyle';
import type { StyleContext } from '../interior/blueprintTypes';
import { buildingPlotInput } from '../town/buildingPlotInput';
import { CURRENT_TOWN_LAYOUT_REVISION, type TownLayoutRevision } from '../town/townLayoutRevision';

/**
 * Years of history simulated BEFORE the player's first visit, so a town arrives
 * with a populated recent chronicle (deaths, marriages, successions, festivals)
 * instead of an empty one. The generated roster therefore seeds the town as it
 * stood ~BACKSTORY_YEARS ago; the sim then evolves it forward to the present.
 */
const BACKSTORY_YEARS = 3;

/** Snap the real lot edges to the five-foot blueprint grid. */
function lotEnvelope(plot: TownPlan['plots'][number]): {
  maxWidthFt: number;
  maxDepthFt: number;
} {
  const [c0, c1, , c3] = plot.footprint;
  return {
    maxWidthFt: Math.max(10, Math.floor(Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) / 5) * 5),
    maxDepthFt: Math.max(10, Math.floor(Math.hypot(c3[0] - c0[0], c3[1] - c0[1]) / 5) * 5),
  };
}

/**
 * Precompute a bounded future-growth vocabulary while canonical lot geometry
 * is available. The live sim stores these outcomes and never regenerates them.
 */
export function buildingEvolutionForTown(
  plan: TownPlan,
  seedPath: SeedPath,
  styleBase: Pick<StyleContext, 'cultureType' | 'climate'>,
): NonNullable<TownSimState['buildingEvolution']> {
  const result: NonNullable<TownSimState['buildingEvolution']> = {};
  for (const plot of plan.plots) {
    const basePlan = blueprintForPlot(
      buildingPlotInput(plan, plot, seedPath, styleBase),
      seedPath,
    );
    const limits = lotEnvelope(plot);
    const extensionCandidates = planBuildingExtensionCandidates(basePlan, {
      ...limits,
      roofForm: basePlan.styleResolved?.roofForm ?? plot.roofForm,
      districtKey: plot.architecture?.districtKey ?? `plot:${plot.id}`,
    });
    if (extensionCandidates.length === 0) continue;
    result[plot.id] = {
      districtKey: plot.architecture?.districtKey ?? `plot:${plot.id}`,
      roofForm: plot.roofForm ?? extensionCandidates[0].roofForm,
      extensionCandidates,
    };
  }
  return result;
}

/**
 * Rebuild only immutable growth briefs for a previously saved burg. This is
 * intentionally separate from full registration so migration never replaces
 * its villagers, prosperity, chronicle, or existing building history.
 */
export function buildingEvolutionForBurg(
  worldSeed: number,
  burgId: number,
  layoutRevision: TownLayoutRevision,
): NonNullable<TownSimState['buildingEvolution']> {
  const atlas = getBridgeAtlas(worldSeed);
  const enginePlan = getCanonicalTownPlan(atlas, worldSeed, burgId, layoutRevision);
  const { plan } = toArtifactPlan(enginePlan, burgId);
  const burg = atlas.pack.burgs?.[burgId] as { cell?: number } | undefined;
  const biomeId = burg?.cell !== undefined ? atlas.pack.cells.biome?.[burg.cell] : undefined;
  if (biomeId === undefined) {
    throw new Error(
      `townSimRegistration: cannot resolve biome for burg ${burgId} in world ${worldSeed}`,
    );
  }
  return buildingEvolutionForTown(plan, canonicalTownSeedPath(worldSeed, burgId), {
    cultureType: getBurgCultureType(worldSeed, burgId),
    climate: climateForBiomeId(biomeId),
  });
}

/**
 * Shop records for a previously saved burg that has none (2026-11-04, GG-595
 * follow-up 1). Like buildingEvolutionForBurg, this rebuilds only the missing
 * part from the saved layout revision. The saved villagers, chronicle and
 * history are read, never replaced. See fillShopsForSavedTown for the rules.
 */
export function shopsForSavedBurg(
  worldSeed: number,
  burgId: number,
  town: Pick<TownSimState, 'villagers'>,
  layoutRevision: TownLayoutRevision,
  day: number,
): NonNullable<TownSimState['shops']> {
  const atlas = getBridgeAtlas(worldSeed);
  const enginePlan = getCanonicalTownPlan(atlas, worldSeed, burgId, layoutRevision);
  const { plan } = toArtifactPlan(enginePlan, burgId);
  const roster = generateTownRoster(plan, canonicalTownSeedPath(worldSeed, burgId), {
    nameFor: getBurgNamer(worldSeed, burgId),
  });
  return fillShopsForSavedTown(plan, roster, town, day);
}

/**
 * The canonical occupant roster for a burg — the SAME roster the 3D town and
 * the living-world sim are built from (getCanonicalTownPlan → toArtifactPlan →
 * generateTownRoster with the burg's culture namer), so any consumer asking
 * "who lives here?" gets one deterministic answer.
 *
 * Extracted so the world-event lane can read occupant routines
 * (`roster/occupantSchedule`) without rebuilding a whole TownSimState.
 */
export function townRosterForBurg(
  worldSeed: number,
  burgId: number,
  layoutRevision: TownLayoutRevision = CURRENT_TOWN_LAYOUT_REVISION,
  observedTownSource?:unknown,
): TownRoster {
  const atlas = getBridgeAtlas(worldSeed);
  const observed=observedTownSource!==undefined?readObservedTownSourceSync(observedTownSource,{worldSeed,burgId,layoutRevision}):undefined;
  if(observed&&observed.status!=='ready')throw Error('The retained founding town source is unavailable.');
  // This reads the supplied town plan only. Historical founder identity uses
  // foundingTownRosterForBurg below; a physical plan can have a different roster.
  const plan=observed?.status==='ready'?observed.source.adapted.plan:
    toArtifactPlan(getCanonicalTownPlan(atlas, worldSeed, burgId, layoutRevision),burgId).plan;
  const nameFor = getBurgNamer(worldSeed, burgId);
  return generateTownRoster(plan, canonicalTownSeedPath(worldSeed, burgId), { nameFor });
}

/** Read the original founding cohort, separately from a later physical plan.
 * Ordinary towns were founded from the origin-centered normalized adaptation.
 * Reusing translated physical lots can change bedroom capacity and shift every
 * later person ID. Explicit household genesis instead owns its recorded plan,
 * age policy and scope. No living person, source receipt or saved foot changes;
 * the historical qualifier must still compare people and all physical joins. */
export function foundingTownRosterForBurg(worldSeed:number,burgId:number,layoutRevision:TownLayoutRevision,
 town:Pick<TownSimState,'householdFounding'|'observedTownSource'>):TownRoster {
 const atlas=getBridgeAtlas(worldSeed);
 const observed=town.observedTownSource!==undefined?readObservedTownSourceSync(town.observedTownSource,{worldSeed,burgId,layoutRevision}):undefined;
 if(observed&&observed.status!=='ready')throw Error('The retained founding town source is unavailable.');
 const origin=town.householdFounding===undefined?undefined:
  readHouseholdFoundingOrigin(town.householdFounding,{worldSeed,burgId,layoutRevision});
 const normalized=observed?.status==='ready'?observed.source.normalized:
  getCanonicalTownPlan(atlas,worldSeed,burgId,layoutRevision);
 const plan=origin?.source.content.adapted.plan??toArtifactPlan(normalized,burgId).plan;
 return generateTownRoster(plan,canonicalTownSeedPath(worldSeed,burgId),{nameFor:getBurgNamer(worldSeed,burgId),
  ...(origin?{foundingAgePolicy:origin.agePolicy,
   ...(origin.kind==='household-founding-v2'?{foundingHouseholdScope:origin.householdScope}:{})}:{})});
}

/**
 * Build the TownSimState for a burg, current as of `currentDay`. The town is
 * seeded BACKSTORY_YEARS in the past and simulated forward to `currentDay` so it
 * arrives with real recent history. Deterministic from (worldSeed, burgId): the
 * per-(burg,day) re-seeding in advanceTown makes the backfill reproducible.
 */
/** Explicit caller-owned fresh source only; normal/saved callers omit it. */
export interface FreshHouseholdTownRegistration {
 householdFounding:{source:PreparedHouseholdTown;base:TownSourceContent;
  /** Explicit complete urban population before history; omitted = original v1. */
  householdScope?:'urban-residential-v1'};
}
export function buildTownSimStateForBurg(
  worldSeed: number,
  burgId: number,
  currentDay: number,
  layoutRevision: TownLayoutRevision = CURRENT_TOWN_LAYOUT_REVISION,
  fresh?:FreshHouseholdTownRegistration,
): TownSimState {
  if(fresh!==undefined&&!fresh?.householdFounding)throw Error('An explicit fresh founding source is required.');
  const householdFounding=fresh?prepareHouseholdFoundingOrigin(fresh.householdFounding.source,
    fresh.householdFounding.base,currentDay-BACKSTORY_YEARS*DAYS_PER_YEAR,fresh.householdFounding.householdScope):undefined;
  if(householdFounding)readHouseholdFoundingOrigin(householdFounding,{worldSeed,burgId,layoutRevision});
  const atlas = getBridgeAtlas(worldSeed);
  const plan=householdFounding?.source.content.adapted.plan
    ??toArtifactPlan(getCanonicalTownPlan(atlas,worldSeed,burgId,layoutRevision),burgId).plan;

  const seedPath = canonicalTownSeedPath(worldSeed, burgId);
  const nameFor = getBurgNamer(worldSeed, burgId);
  const roster = generateTownRoster(plan, seedPath, { nameFor,
    ...(householdFounding?{foundingAgePolicy:householdFounding.agePolicy,
      ...(householdFounding.kind==='household-founding-v2'?{foundingHouseholdScope:householdFounding.householdScope}:{})}:{}) });

  const families = assignFamilies(
    roster.occupants,
    makeSeedPath(worldSeed, `burg:${burgId}`, 's:family'),
  );
  const keyRng = new SeededRandom(
    seedFromPath(makeSeedPath(worldSeed, `burg:${burgId}`, 's:keynpc')),
  );
  const keyRoles = assignKeyNpcs(plan, roster, { rng: keyRng });
  const burg = atlas.pack.burgs?.[burgId] as { cell?: number } | undefined;
  const biomeId = burg?.cell !== undefined ? atlas.pack.cells.biome?.[burg.cell] : undefined;
  if (biomeId === undefined) {
    throw new Error(
      `townSimRegistration: cannot resolve biome for burg ${burgId} in world ${worldSeed}`,
    );
  }
  const buildingEvolution = buildingEvolutionForTown(plan, seedPath, householdFounding?.source.context ?? {
    cultureType: getBurgCultureType(worldSeed, burgId),
    climate: climateForBiomeId(biomeId),
  });

  // Seed in the past (roster ages reflect the town then), then simulate forward
  // to the present so the chronicle is already populated on arrival.
  const seeded = initTownSimState(
    burgId,
    roster,
    families,
    keyRoles,
    currentDay - BACKSTORY_YEARS * DAYS_PER_YEAR,
    buildingEvolution,
  );
  // Record the exact founding layout before backfill can compact any building
  // history. Older saves are never assigned a revision by this fresh-town path.
  // Shop keepers are seeded from the same roster, so the backfill can already
  // pass, close and reopen shops (NPC lives, shopLife.ts).
  const shops = seedShopsFromRoster(plan, roster, seeded.lastSimDay);
  return advanceTown({ ...seeded, layoutRevision, shops,
    ...(householdFounding?{householdFounding}:{}) }, worldSeed, currentDay);
}
