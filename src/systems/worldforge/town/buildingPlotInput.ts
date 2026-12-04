/**
 * Assemble the one canonical blueprint input shared by rendering, simulation
 * registration, and history compaction. Keeping household and architecture
 * identity here prevents a save replay from rebuilding a subtly different
 * base house than the one the player originally saw.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 09:44:12
 * Dependents: devtools/buildingIdentityLab/buildingIdentityLabModel.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/town/householdBuildingFit.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts, systems/worldforge/town/preparedHouseholdTown.ts, systems/worldforge/town/townBuildingVisit.ts, systems/worldforge/townsim/buildingHistoryCompaction.ts, systems/worldforge/townsim/townSimRegistration.ts
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BuildingSourceContext } from '../interior/buildingSource';
import type { TownPlan } from "../artifacts";
import type { BuildingEventHistory } from "../interior/blueprintTypes";
import type { InteriorPlotInput } from "../interior/generateInterior";
import type { SeedPath } from "../seedPath";
import {
  briefForPlot,
  householdPopulationForPlot,
  householdPopulationsForPlan,
  resolvePlotWealth,
} from "./householdBrief";
import type { StyleContext } from "../interior/blueprintTypes";
import type {TownSimState} from '../townsim/types';
import {currentHouseholdBrief} from './currentHouseholdBrief';
import {householdForPlot} from './householdBrief';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';
import {readCurrentHouseholdProgram,currentHouseholdDemandSignature} from './currentHouseholdProgram';

export interface BuildingPlotInputContext {
  cultureType: string;
  climate: StyleContext["climate"];
  eventLog?: BuildingEventHistory;
  retainedSource?: BuildingSourceContext;
  /** Explicit planning request after history, consumed by the existing site
   * fitter. It is not a retained building recipe or a saved-source migration.
   * Physical admission must persist and validate its complete final source. */
  currentHouseholdDemand?: {
    use:'fresh-source-proposal';
    /** A new proposal may select construction clearance explicitly. Omission
     * preserves the plot's existing recipe, then the historical v1 default. */
    layoutRecipe?:'household-demand-v1'|'household-demand-v2';
    state:Pick<TownSimState,'burgId'|'lastSimDay'|'villagers'|'buildingEvents'|'observedTownSource'|'buildingSources'|'residentPhysicalState'>;
  };
}

/** Build the exact production input for one canonical artifact plot. */
export function buildingPlotInput(
  plan: TownPlan,
  plot: TownPlan["plots"][number],
  townSeed: SeedPath,
  context: BuildingPlotInputContext,
): InteriorPlotInput {
  const current = context.currentHouseholdDemand;
  if(current?.layoutRecipe!==undefined&&current.layoutRecipe!=='household-demand-v1'&&current.layoutRecipe!=='household-demand-v2')
    throw Error('The fresh household proposal uses an unsupported layout recipe.');
  if (current && (current.use !== 'fresh-source-proposal' || current.state.burgId !== plan.burgId
    || context.retainedSource || current.state.observedTownSource || current.state.buildingSources
    || current.state.residentPhysicalState))
    throw new Error('Current household demand requires a fresh matching town, without retained or admitted sources.');
  // A district shares one population context, but each property keeps its own
  // recorded past. Never drop those events or borrow another home's log while
  // relocating a fresh proposal. Folded history remains the complete record.
  const program = !context.retainedSource && plot.currentHouseholdProgram !== undefined
    ? readCurrentHouseholdProgram(plot.currentHouseholdProgram,
      {townSeed,burgId:plan.burgId,plotId:plot.id,homeId:plot.pop?.homeId??''}) : undefined;
  if(program && (!plot.pop?.residential||(plot.householdLayoutRecipe!=='household-demand-v1'&&plot.householdLayoutRecipe!=='household-demand-v2')
    ||(current?.layoutRecipe!==undefined&&current.layoutRecipe!==plot.householdLayoutRecipe)
    ||program.style.cultureType!==context.cultureType||program.style.climate!==context.climate))
    throw Error('A current household program requires its explicit residential plot recipe.');
  const liveEventLog = current ? current.state.buildingEvents?.[plot.id] : context.eventLog;
  // This fresh design retains its own property past. A newer live history needs
  // deliberate source reconciliation; never silently replace either record.
  if(program && ((context.eventLog!==undefined
    && residentSourceDigest(context.eventLog)!==residentSourceDigest(program.eventLog??null))
    ||(current && (currentHouseholdDemandSignature(current.state)!==program.demandSignature
      ||current.state.lastSimDay!==program.atDay
      ||residentSourceDigest(liveEventLog??null)!==residentSourceDigest(program.eventLog??null)))))
    throw Error('The current household program conflicts with the home\'s recorded history.');
  const eventLog = program ? program.eventLog : liveEventLog;
  if(current && context.eventLog !== undefined && context.eventLog !== eventLog
    && residentSourceDigest(context.eventLog) !== residentSourceDigest(eventLog ?? null))
    throw new Error('Current household demand conflicts with the home\'s recorded history.');
  // Enrich every population record with the same architecture-first wealth
  // decision used by roster staffing. Proprietor lookups can then carry the
  // owner's HOME wealth even when the workplace sits in another district.
  if (!context.retainedSource && plot.householdLayoutRecipe !== undefined
    && plot.householdLayoutRecipe !== 'household-demand-v1' && plot.householdLayoutRecipe !== 'household-demand-v2')
    throw Error('The fresh plot uses an unsupported household recipe.');
  const pops = householdPopulationsForPlan(plan);
  const plotPopulation = householdPopulationForPlot(plot);
  const original = context.retainedSource ? context.retainedSource.source.plan.household : plotPopulation
    ? briefForPlot(plotPopulation, pops, townSeed)
    : undefined;
  const resolved = current && plotPopulation?.residential
    ? householdForPlot(plotPopulation, pops, townSeed) : undefined;
  if (current && plotPopulation?.residential && !resolved)
    throw new Error('Current household demand requires the original home and property brief.');
  const currentBrief = current && resolved
    ? currentHouseholdBrief(resolved.household,current.state,resolved).brief : undefined;
  if(program && currentBrief && residentSourceDigest(currentBrief)!==residentSourceDigest(program.household))
    throw Error('The current household program conflicts with the current residents.');
  const household = program?.household ?? currentBrief ?? original;
  const wealth = resolvePlotWealth(plot);
  return {
    id: plot.id,
    footprint: plot.footprint,
    role: plot.role ?? "house",
    storeys: plot.storeys ?? 1,
    ...(plot.ensemble ? { ensemble: { ...plot.ensemble } } : {}),
    ...(plot.pop?.buildingType ? { buildingType: plot.pop.buildingType } : {}),
    ...(household ? { household } : {}),
    // Explicit plot preparation and rural sources select their own program.
    // An observed foundation remains the complete authority for an old home.
    ...(current && resolved ? {householdLayoutRecipe:current.layoutRecipe??plot.householdLayoutRecipe??'household-demand-v1' as const}
      : !context.retainedSource && plot.householdLayoutRecipe
      ? {householdLayoutRecipe:plot.householdLayoutRecipe}
      : !context.retainedSource && plan.ruralSources?.homesteads.sites.some(site=>site.plotId===plot.id)
        ? {householdLayoutRecipe:plan.ruralSources.layoutRecipe} : {}),
    style: program?.style ?? {
      cultureType: context.cultureType,
      climate: context.climate,
      wealth,
      ageBand: plot.architecture?.ageBand ?? "new",
      architecture: {
        settlementKey: `burg:${plan.burgId}`,
        districtKey: plot.architecture?.districtKey ?? `wealth:${wealth}`,
        buildingKey: plot.architecture?.buildingKey ?? `plot:${plot.id}`,
      },
    },
    ...(eventLog ? { eventLog } : {}),
    ...(context.retainedSource ? {retainedSource: context.retainedSource} : {}),
  };
}
