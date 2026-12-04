/**
 * Builds the player-facing contents of a real town building from the same
 * blueprint, named household, and saved history used by the 3D world.
 * No preview presets or replacement families are generated here.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 08/11/2026, 16:49:26
 * Dependents: components/World3D/counterKeeperContact.ts, components/World3D/physicalMerchantAccess.ts, components/World3D/residentStreetAccess.ts, components/World3D/residentWorldOwner.ts, components/World3D/useResidentMarketLife.ts, components/Worldforge/townBuildingVisit.ts, systems/economy/businessAttendance.ts, systems/gameplay/lodging.ts, systems/travel/npcLocalDirections.ts, systems/worldforge/interior/libraryCollection.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts
 * Imports: 17 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// Moved from components/Worldforge/townBuildingVisit.ts on 2026-11-02 (GG-587): systems/ code
// may not import components/ (lint rule C11). The old path re-exports it.

import {readObservedTownSourceSync} from './observedTownSource';
import { getBridgeAtlas, getBurgCultureType } from '../bridge/legacySubmapBridge';
import { canonicalTownSeedPath, canonicalArtifactTownForSiteFromAtlas } from './canonicalTown';
import { climateForBiomeId } from './architectureStyle';
import { buildingPlotInput } from './buildingPlotInput';
import { readObservedBuildingSource, type ObservedBuildingSource } from '../interior/buildingSource';
import { blueprintForPlot } from '../interior/generateInterior';
import { householdForPlot, householdPopulationForPlot, householdPopulationsForPlan } from './householdBrief';
import { containerManifests } from '../interior/manifests';
import { computeOccupancy } from '../interior/occupancy';
import { publicHouseWorkRoleForOwner } from '../roster/workHours';
import type { BuildingEventHistory } from '../interior/blueprintTypes';
import { childSeedPath } from '../seedPath';
import {CURRENT_TOWN_LAYOUT_REVISION,type TownLayoutRevision} from './townLayoutRevision';
import {householdFromTownLife} from '../bridge/buildingOccupancy';
import type {TownLifeState} from '../roster/agentLife';
import type {TownPlan} from '../artifacts';

function townBuildingContext(worldSeed: number, burgId: number, layoutRevision?: TownLayoutRevision, mountedPlan?: TownPlan, observedTownSource?:unknown) {
  if(mountedPlan&&mountedPlan.burgId!==burgId)throw new Error('The mounted town plan does not match this settlement.');
  const atlas = getBridgeAtlas(worldSeed);
  const burg = atlas.pack.burgs?.[burgId];
  if (!burg || burg.removed || burg.cell == null) throw new Error('This settlement is unavailable.');
  const cultureType = getBurgCultureType(worldSeed, burgId);
  const biomeId = atlas.pack.cells.biome?.[burg.cell];
  if (biomeId === undefined) throw new Error('The settlement climate is unavailable.');
  // Standalone choices retain their established origin. A source-bound reader
  // may instead reuse the exact placed plan that produced the mounted shell;
  // another placement/fitting pass is not evidence of the same room layout.
  const observed=observedTownSource!==undefined?readObservedTownSourceSync(observedTownSource,
    {worldSeed,burgId,layoutRevision:layoutRevision??CURRENT_TOWN_LAYOUT_REVISION}):undefined;
  if(observed&&observed.status!=='ready')throw Error('The retained building town source is unavailable. Original evidence was preserved.');
  const artifact = mountedPlan ?? (observed?.status==='ready'?observed.source.adapted.plan:undefined) ?? canonicalArtifactTownForSiteFromAtlas(atlas, worldSeed, {
    burgId, envelope: { x: 0, y: 0, width: 0, height: 0 }, gates: [],
  }, layoutRevision).plan;
  return { atlas, burg, cultureType, artifact, biomeId };
}

/** Known saved revisions keep visits and map choices on the generated town.
 * Missing historical revisions retain the prior default until source admission;
 * passing a revision does not authorize migration or replace observed interiors. */

/** Stable building choices for the local map's keyboard-accessible selector. */
export function townBuildingChoices(worldSeed: number, burgId: number, layoutRevision?: TownLayoutRevision,observedTownSource?:unknown) {
  // Fitted use helps travelers find rooms even when a trade name describes
  // another service. Keep the canonical plot, household and blueprint intact.
  return townBuildingContext(worldSeed, burgId, layoutRevision,undefined,observedTownSource).artifact.plots.map((plot) => ({
    id: plot.id, role: plot.role,
    ...(plot.pop?.buildingType ? {buildingType: plot.pop.buildingType} : {}),
  }));
}

export function townBuildingVisit(worldSeed: number, burgId: number, plotId: number, eventLog?: BuildingEventHistory, source?: ObservedBuildingSource, layoutRevision?: TownLayoutRevision,
  lifeContext?: {life?: TownLifeState; day: number}, mountedPlan?: TownPlan) {
  // Supplying this input grants no source adoption, room access or movement.
  // Physical callers must still match the returned complete blueprint against
  // their admitted mounted signature. Default inspection remains unchanged.
  const { burg, cultureType, artifact, biomeId } = townBuildingContext(worldSeed, burgId, layoutRevision, mountedPlan,lifeContext?.life?.observedTownSource);
  const plot = artifact.plots.find((candidate) => candidate.id === plotId);
  if (!plot) throw new Error('This building is unavailable.');
  const seed = canonicalTownSeedPath(worldSeed, burgId);
  const input = buildingPlotInput(artifact, plot, seed, {
    cultureType,
    climate: climateForBiomeId(biomeId),
    eventLog,
  });
  const retained = source ? readObservedBuildingSource({worldSeed, burgId, source}, plotId, eventLog, seed) : undefined;
  const plan = retained?.plan ?? blueprintForPlot(input, seed);
  const population = householdPopulationForPlot(plot);
  const resolvedHome = retained ? (retained.household ? {household: retained.household,
    worksAtHome: retained.plan.household?.worksAtHome ?? false} : undefined)
    : population ? householdForPlot(population, householdPopulationsForPlan(artifact), seed) : undefined;
  // A new physical observation must describe the same saved people as the
  // rendered household. Reuse its canonical projection, preserving sparse
  // member keys, instead of freezing a fresh generator's extra children or
  // ancestry into the save. Existing observations keep their separate explicit
  // reconciliation boundary; the plan and owned manifests remain untouched.
  const home = resolvedHome && !retained && lifeContext?.life?.canonicalPopulation
    ? {...resolvedHome, household: householdFromTownLife(resolvedHome.household, lifeContext.life, lifeContext.day)}
    : resolvedHome;
  // Keep the proprietor family for identity and owned goods, while matching the
  // live bridge's distinction between a separate business and the real home.
  const workplaceOnly = retained?.workplaceOnly ?? Boolean(population && !population.residential);
  // Player-facing services must use the same recorded owner and evening shift
  // as the rendered counter. A public room alone cannot invent a night keeper.
  const workplace = population?.residential
    ? artifact.plots.find(candidate => candidate.pop?.homeId === population.workplaceId)?.pop : population;
  const occupancy = home ? computeOccupancy(plan, home.household, {
    worksAtHome: home.worksAtHome, workplaceOnly,
    publicHouseWorkRole: publicHouseWorkRoleForOwner(workplace, home.household.homeId),
  }) : undefined;
  return {
    townName: burg.name,
    plot,
    plan,
    household: home?.household,
    workplaceOnly,
    occupancy,
    // Each building owns its goods stream; two chests in different houses must
    // not share contents merely because their furnishing indexes match.
    manifests: retained ? retained.manifests : input.household ? containerManifests(plan, input.household, childSeedPath(seed, `interior:${plot.id}`)) : [],
    isBusiness: plot.role === 'market' || plot.role === 'workshop',
  };
}

export type TownBuildingVisit = ReturnType<typeof townBuildingVisit>;
