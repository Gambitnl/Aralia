/** A town layout revision chooses its deterministic streets, lots and founding
 * population inputs. It does not freeze life events or grant a save migration.
 * New generation uses revision 2, including the approved eight town-look rules.
 * Revision 1 is an explicit compatibility reader for the retained earlier town.
 * Revision3 is an explicit rural household/field candidate; it does not yet
 * provide playable farm buildings or change the revision2 default.
 * Revision5 is an explicit joined-wall candidate. It retains revision2 town
 * facts and carries its wall traversal policy in normalized/adapted sources.
 * Save/caller admission must be wired and verified separately before adoption. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 17:11:05
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/retainedRoofSource.ts, components/Worldforge/AtlasDemo.tsx, components/Worldforge/surveyBrowsingState.ts, hooks/actions/handleWorldEvents.ts, hooks/app/useAppAtlasRuntime.ts, hooks/useTownCrierAnnouncements.ts, services/saveLoad/loadHistoricalTownSource.ts, systems/world3d/freshHouseholdWorld.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/legacySubmapBridge.ts, systems/worldforge/leaf3d/atlasGroundRestore.ts, systems/worldforge/leaf3d/atlasSurveyArtifacts.ts, systems/worldforge/town/canonicalTown.ts, systems/worldforge/town/historicalTownLayout.ts, systems/worldforge/town/historicalTownLoadContract.ts, systems/worldforge/town/observedTownSource.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts, systems/worldforge/town/townBuildingVisit.ts, systems/worldforge/town/townSurveySurface.ts, systems/worldforge/townsim/residentPhysicalState.ts, systems/worldforge/townsim/townSimRegistration.ts, systems/worldforge/townsim/types.ts, systems/worldforge/travel/townStreetTerrain.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export const CURRENT_TOWN_LAYOUT_REVISION = 2 as const;
/** Explicit candidate: unchanged revision-2 town facts with joined wall seams.
 * Older recipes remain reproducible; normal new-game adoption is not implied. */
export const JOINED_WALL_TOWN_LAYOUT_REVISION = 5 as const;
/** Before the October 31 road-scale change, streets used the cell affine.
 * Keep that complete input recipe separate from reader1's protected fixture. */
export const CELL_AFFINE_TOWN_LAYOUT_REVISION = 4 as const;
export const HISTORICAL_TOWN_LAYOUT_REVISIONS = [1, CURRENT_TOWN_LAYOUT_REVISION, CELL_AFFINE_TOWN_LAYOUT_REVISION] as const;
/** Explicit candidate only: rural household/field source facts; never the default. */
export const RURAL_HOUSEHOLD_TOWN_LAYOUT_REVISION = 3 as const;
export type TownLayoutRevision = 1 | typeof CURRENT_TOWN_LAYOUT_REVISION | typeof RURAL_HOUSEHOLD_TOWN_LAYOUT_REVISION | typeof CELL_AFFINE_TOWN_LAYOUT_REVISION | typeof JOINED_WALL_TOWN_LAYOUT_REVISION;

/** Read-only selection projected from the existing TownSim registry. This is
 * not another save store; terrain readers need layout metadata, not people. */
export type TownLayoutStates = Readonly<Record<number, {
  readonly layoutRevision?: TownLayoutRevision;
  /** Optional exact observed facts, held in TownSim. Absent keeps legacy recipes. */
  readonly observedTownSource?: import('./observedTownSource').ObservedTownSource;
}>>;

/** An unknown saved revision must not silently receive a different town. */
export function requireTownLayoutRevision(value: unknown): TownLayoutRevision {
  if (value === 1 || value === CURRENT_TOWN_LAYOUT_REVISION || value === RURAL_HOUSEHOLD_TOWN_LAYOUT_REVISION || value === CELL_AFFINE_TOWN_LAYOUT_REVISION || value === JOINED_WALL_TOWN_LAYOUT_REVISION) return value;
  throw new Error('This town uses an unsupported layout revision.');
}
