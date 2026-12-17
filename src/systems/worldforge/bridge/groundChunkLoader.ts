/**
 * @file groundChunkLoader.ts â€” walking-scale ChunkData producer + loader for
 * Worldforge ground mode (slice 3b of Azgaar â†’ submap â†’ 3D world mode).
 *
 * KEY INSIGHT (replaces the planned coords.ts refactor): the world3d
 * geometry/bundle/streamer layers are SCALE-FREE â€” chunkGeometry spaces
 * vertices by CHUNK_WORLD_SIZE and maps height 0..100 â†’ meters via
 * heightToMeters; only chunkSampler's grid math bakes in the continent
 * METERS_PER_CELL (1024). So ground mode needs no core surgery: this module
 * samples chunks at GROUND scale (one LocalArtifact cell = 5 ft = 1.524 m)
 * and hands them to the SAME buildChunkBundle. The streamer, LOD and scene
 * consume the result unchanged.
 *
 * Coverage: a LocalArtifact spans 600 Ã— 1.524 m = 914.4 m â‰ˆ 7.14 chunks per
 * axis (CHUNK_WORLD_SIZE = 128 m). Vertices beyond the artifact clamp to its
 * edge values (flat continuation), mirroring chunkSampler's clamping.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 14/12/2026, 00:52:13
 * Dependents: components/Combat/InPlaceCombatScene.tsx, components/DesignPreview/steps/JudgeLandCompare.tsx, components/DesignPreview/steps/PreviewTown3D.tsx, components/DesignPreview/steps/landTerrainJob.ts, components/DesignPreview/steps/landTypeCensus.ts, components/World3D/DungeonEntrances.tsx, components/World3D/FarShells.tsx, components/World3D/GroundAgents.tsx, components/World3D/GroundFurnishingContext.ts, components/World3D/GroundMovePlane.tsx, components/World3D/GroundProps.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/NearbyBuildingDoor.tsx, components/World3D/NearbyFurnishing.tsx, components/World3D/PartyGroundActors.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/VolumeGroundBubble.tsx, components/World3D/WebGPUProbe.tsx, components/World3D/WebGPUProbeScene.tsx, components/World3D/World3DDemo.tsx, components/World3D/World3DScene.tsx, components/World3D/World3DWrapper.tsx, components/World3D/buildingEntranceAdmission.ts, components/World3D/canopyInterior.ts, components/World3D/combat/InPlaceCombatLayer.tsx, components/World3D/createGroundWorkerChunkLoader.ts, components/World3D/createVolumeBubbleClient.ts, components/World3D/createWorldGenClient.ts, components/World3D/crowdGroundMotion.ts, components/World3D/footingMeshWorker.ts, components/World3D/groundChunkWorker.ts, components/World3D/groundFootingRecovery.ts, components/World3D/groundPlacementInspection.ts, components/World3D/groundResidentInteraction.ts, components/World3D/groundSwimming.ts, components/World3D/groundWaterMovement.ts, components/World3D/hooks/useInPlaceCombatTransition.ts, components/World3D/hooks/useInteriorTransition.ts, components/World3D/hooks/useWorld3DDiscovery.ts, components/World3D/initialTownEntry.ts, components/World3D/measureEntranceResidents.ts, components/World3D/partyJourneyArrival.ts, components/World3D/physicalMerchantAccess.ts, components/World3D/playerCameraFrame.ts, components/World3D/publicBuildingDiscovery.ts, components/World3D/residentAgePolicyAdmission.ts, components/World3D/residentDoorApproach.ts, components/World3D/residentDoorUse.ts, components/World3D/residentInteriorMotion.ts, components/World3D/residentMarketDetour.ts, components/World3D/residentMovementEvidence.ts, components/World3D/residentStreetAccess.ts, components/World3D/residentStreetMotion.ts, components/World3D/residentStreetPlacement.ts, components/World3D/residentStreetProgress.ts, components/World3D/residentWorldOwner.ts, components/World3D/retainedRoofSource.ts, components/World3D/roofHistoryAdmission.ts, components/World3D/staffWorkplaceAdmission.ts, components/World3D/useBuildingEntranceReview.ts, components/World3D/useFootingMeshes.ts, components/World3D/useGroundKeyboardControls.ts, components/World3D/useResidentMarketLife.ts, components/World3D/volumeBubbleWorker.ts, components/World3D/water/riverWorldSite.ts, components/World3D/water/worldGroundHook.ts, components/World3D/worldGenCore.ts, components/Worldforge/AgentSim3DPreview.tsx, components/Worldforge/WorldforgeGroundDrilldown.tsx, devtools/excavatedHome/ExcavatedVolumeReview.tsx, systems/combat/worldScenario/liveSettlementEncounter.ts, systems/combat/worldScenario/statePatrolWorldEvent.ts, systems/combat/worldScenario/surfaceHostileContinuity.ts, systems/combat/worldScenario/surfaceHostileEncounter.ts, systems/combat/worldScenario/surfaceHostileTemplate.ts, systems/combat/worldScenario/travelAmbushBattlefield.ts, systems/combat/worldScenario/worldBattleScenario.ts, systems/gameplay/lodging.ts, systems/world3d/bridgePublicConnections.ts, systems/world3d/buildingReplacementClearance.ts, systems/world3d/excavatedGroundObservation.ts, systems/world3d/excavatedHomeSites.ts, systems/world3d/excavatedWalkingSurfaces.ts, systems/world3d/excavatedWorldConflicts.ts, systems/world3d/freshCellarGround.ts, systems/world3d/freshExcavationWorld.ts, systems/world3d/freshHouseholdWorld.ts, systems/world3d/groundBuildingMotion.ts, systems/world3d/groundInteriorRoute.ts, systems/world3d/groundSurfaceYM.ts, systems/world3d/householdGroundApproaches.ts, systems/world3d/linedCellarVolume.ts, systems/world3d/localeMapSource.ts, systems/world3d/roadStoneProposal.ts, systems/worldforge/bridge/bridgeLandingRoads.ts, systems/worldforge/bridge/buildingEntryApproach.ts, systems/worldforge/bridge/dungeonEntrances.ts, systems/worldforge/bridge/groundAgentMotion.ts, systems/worldforge/bridge/groundChunkMesh.ts, systems/worldforge/bridge/groundChunkWorkerCore.ts, systems/worldforge/bridge/groundHostiles.ts, systems/worldforge/bridge/groundProps.ts, systems/worldforge/bridge/groundRibbonBed.ts, systems/worldforge/bridge/groundWaterMovement.ts, systems/worldforge/bridge/groundWaterSurfaceQuery.ts, systems/worldforge/bridge/institutionOccupancy.ts, systems/worldforge/bridge/residentDoorRoutes.ts, systems/worldforge/bridge/staffOccupancy.ts, systems/worldforge/bridge/streamedSurface.ts, systems/worldforge/bridge/townVegetation.ts, systems/worldforge/bridge/waterfrontFoundations.ts, systems/worldforge/dungeon/world/dungeonEntryRuntime.ts, systems/worldforge/props/exteriorPropRevision.ts, systems/worldforge/props/freshPropClearance.ts, systems/worldforge/props/propGenerationSource.ts, systems/worldforge/props/propLandUse.ts, systems/worldforge/props/prospectivePropPlacement.ts, systems/worldforge/provenance/groundProvenance.ts, systems/worldforge/town/canopyTreeSurvey.ts, systems/worldforge/town/prepareHistoricalTownLoad.ts, systems/worldforge/town/townSurveySurface.ts, systems/worldforge/travel/localGroundJourney.ts, types/combat/actors.ts
 * Imports: 93 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {
  ChunkData,
  ChunkMeshBundle,
  VegetationScatter,
  LodTier,
  BuildingOccupantRender,
} from "../../world3d/types";
import type { SiteRoofPolicy } from '../../world3d/siteRoofPolicy';
import { buildGroundChunkMesh } from "./groundChunkMesh";
import { surfaceHeightAt } from '../../world3d/roadGeometry';
import { bridgeLandingRoads } from './bridgeLandingRoads';
import { bridgeApproachFootprint, proposeBridgeApproachProfile } from '../../world3d/bridgeApproachProfile';
import {
  WORLD3D_CONFIG,
  heightToMeters,
  metersToHeight,
  resolutionForLod,
} from "../../world3d/config";
import { BATTLE_MAP_ELEVATION_METERS_PER_UNIT } from "../../../config/mapConfig";
import { biomeColor } from "../../world3d/terrainColor";
import type {
  LocalArtifact,
  RegionArtifact,
  RegionCrossing,
  RegionTownSite,
  RegionMarker,
  RegionRoad,
} from "../artifacts";
import {
  ROAD_3D_TIERS,
  PATH_3D_KEEP_POINTS,
  PATH_3D_SKIP_POINTS,
} from "../travel/roadTunables";
import {
  localArtifactToWorldData,
  GROUND_METERS_PER_CELL,
} from "./groundWorldAdapter";
import {
  getCanonicalTownPlan,
  transformTownPlan,
  townSpanFtForBurg,
  CANON_TOWN_SPAN,
  getCanonicalTownWaterFeatures,
  canonicalTownSeedPath,
  canonicalArtifactTownForSiteFromAtlas,
} from "../town/canonicalTown";
import { CURRENT_TOWN_LAYOUT_REVISION, type TownLayoutRevision } from "../town/townLayoutRevision";
import { buildingPlanSignature, type BuildingSourcesByBurg } from '../interior/buildingSource';
import {readPreparedHouseholdTown,readFreshCurrentHouseholdLife} from '../town/preparedHouseholdTown';
import {residentSourceDigest} from '../residentSourceDigest';
import { BUILDING_LABEL } from "../town/buildingStyle";
import { occupancyScheduleForPlot } from "./buildingOccupancy";
import {
  householdMemberIdentity,
  householdForPlot,
  householdPopulationForPlot,
  householdPopulationsForPlan,
} from "../town/householdBrief";
import {
  blueprintForPlot,
  type InteriorPlotInput,
} from "../interior/generateInterior";
import { buildingShellHeightM } from "../interior/generateBuilding";
import { buildTownWaterBodies } from "../town/townWaterBodies";
import { STREET_MIN_WIDTH_M } from "../town/streetRibbons";
import type { AdaptedTownPlan } from "../town/townPlanAdapter";
import { waterRunsFromLevels, waterLevelsByCell, rasterizeChannel } from "./waterRegions";
import type { WaterRun } from "./waterRegions";
import { deriveHydrology } from "./terrainHydrology";
import {
  riverChannelSection,
  riverFlowDepthM,
  riverNormalFlowM3s,
  type RiverChannelSection,
} from "../region/riverChannel";
import type { TownPlan } from "../artifacts";
import {wallGateRuns, type WallRunPolicy} from './wallGateRuns';
import { featureIdentityKey } from "../local/featureIdentity";
import {
  buildInterior,
  DOOR_LEAF_COLOR,
  ENSEMBLE_PART_TAG,
  HISTORY_PART_TAG,
  MATERIAL_PART_TAG,
  MOTIF_PART_TAG,
  WEATHERING_PART_TAG,
  type SitePart,
  type OccupantBody,
  type OccupantFigure,
} from "./interiorParts";
import {
  siteOrientationFromQuad,
  worldOffsetToSiteLocal,
  sitePartLocalOffset,
  sitePartScenePosition,
} from "./sitePartTransform";
import { generateTownRoster } from "../roster/generateTownRoster";
import { residentAliveAt, householdResidentAliveAt, livingRosterAt, type TownLifeRegistry } from "../roster/agentLife";
import {
  occupantLocationAt,
  type ActivityKind,
} from "../roster/occupantSchedule";
import type { TownRoster, Occupant } from "../roster/types";
import { buildStreetGraph, frontDoorForPlot, type StreetGraph } from "../roster/agentPath";
import { residentDoorRoutes } from "./residentDoorRoutes";
import { keeperIndexIn, rowsWithKeeperAway, shopRowsWithKeeper, shopTakeoversAt } from "./shopKeeperOccupancy";
import type { HouseholdMember } from "../town/household";
import { institutionPlotForRole } from "../townsim/keyNpcs";
import { institutionWorkplaceRoster } from "../roster/institutionWorkplaces";
import { institutionDutyStation, institutionOccupancyBuildings } from "./institutionOccupancy";
import { staffOccupancyBuildings } from "./staffOccupancy";
import { planWaterfrontFoundation, waterfrontParts, type WaterfrontFoundation } from "./waterfrontFoundations";
import { addBuildingEntryApproaches } from "./buildingEntryApproach";
import { groundWaterMovementAt } from "./groundWaterMovement";
import { generateBody } from "../body/generateBody";
import type { BodyPlan } from "../body/types";
import { childSeedPath, rootSeedPath } from "../seedPath";
import {
  generateHiddenPlaces,
  type HiddenPlaceKind,
} from "../discovery/hiddenPlaces";
import type { Pt } from "../submap/submapEngine";
import { localWithDeltas } from "./groundDeltas";
import { groundArtifactSeedPath, groundShapesCutInto, replayGroundShapes } from "./groundRecord";
import type { GroundShape } from "../terrain/groundShapeProfile";
import type { WorldDelta } from "../delta/types";
import {
  getBurgNamer,
  getBridgeAtlas,
  getBurgCultureType,
} from "./legacySubmapBridge";
import {
  styleFamilyForCultureType,
  styledGatehouseForm,
  climateForBiomeId,
  type StyleFamily,
  type GatehouseForm,
} from "../town/architectureStyle";
import type {
  BuildingEnsemble,
  BuildingEventLogsByBurg,
} from "../interior/blueprintTypes";
import { buildingPlotInput } from "../town/buildingPlotInput";
import { SeededRandom } from "../../../utils/random/seededRandom";
import { generateBusinessName } from "../../economy/NpcBusinessManager";
import type { WorldBusiness } from "../../../types/business";
import { businessTypeForTownPlot, merchantPlotSeed } from "../townsim/townBusinessIdentity";
import type { RichNPC } from "../../../types/world";
import type {
  BattleMapBiome,
  BattleMapCrossing,
  BattleMapData,
  BattleMapTile,
  BattleMapTerrain,
  BattleMapDecoration,
  BattleMapSurface,
  BattleMapWorldOccupant,
  Position,
  TargetableMapObject,
} from "@/types/combat";
import { generateGroundHostiles } from "./groundHostiles";
import {
  buildGroundPropsInstrumented,
  freshBuildingPropUse,
  type FreshBuildingPropUse,
  groundPropsGateSummary,
  imprintPropOnTile,
  propFootprintRadiusM,
  PROPS_BY_ID,
} from "./groundProps";
import {
  makeGroundWorldProbe,
  runPropPlacementGate,
  summarizeGate,
} from "./propPlacementGate";
import { propSourceId, type PropInstance } from "../props/propSchema";
import { replayExteriorPropRevisions } from "../props/exteriorPropRevision";
import { placeFreshProps } from "../props/prospectivePropPlacement";
import { freezePropWindowSource, readPropWindowSource, propWindowKey, resolvePropGenerationRevision, type PropGenerationRevision, type PropWindowSource, type PropWindowSources } from "../props/propGenerationSource";
import type { EntranceKind } from "../dungeon/world/dungeonSites";
import { dungeonEntrancesForWindow } from "./dungeonEntrances";
// Canopy atmosphere (forests Task 11). BIOMES is pure data: its one import is
// a type-only binding (elided at build), so it is worker-safe here.
import { BIOMES } from "../../../data/biomes";
import { biomeIdForCell } from "../local/biomeForCell";
import { elevationCurveFt, WATER_LEVEL } from "../local/generateLocal";
import { wfBiomeIndexToName } from "../local/wfBiomeToLegacy";
import { biomeGrowsTrees } from "../vegetation/treeEnvironment";
import { forestKindForCell } from "../forests/forestKindForCell";
import type { ForestKind } from "../forests/forestClusters";
import {
  resolveTerrainTerraces,
  type TerrainTerraceReceipt,
} from "./terrainTerraces";
import { gradePlazaTerrainPads, retainPadEdges, PAD_WALL_HALF_WIDTH_M } from "./plazaTerrainPads";
import { terrainSourceFoundationGrid } from "../region/terrainSource";

/** GG-614: a churchyard keeps a gentle fall of at most this (degrees). The
 * gravestone surface gate allows 20; a hillside graveyard is graded gentle,
 * not flat. */
const CHURCHYARD_MAX_GRADE_DEG = 10;
import { attachRibbonBed } from "./groundRibbonBed";
import {
  resolveSnowLineFt,
  latitudeAtGraphY,
  SNOW_LINE_H,
  SNOW_RGB,
  SNOW_BAND,
} from "../mountains/mountainTunables";
import {
  settlementDefenseForBurg,
  type GroundSettlementDefense,
} from "./settlementDefense";
import { buildFarShells, farShellHeightAtM, FAR_SHELL_TUCK_M, type FarShells } from "./farShells";
import { FEET_PER_FMG_PIXEL } from "../adapter/atlasArtifact";
import {
  buildTownKeepOut,
  townClearance,
  type TownKeepOut,
} from "./townVegetationKeepOut";
import { buildTownVegetation, type FeetPt, type TownParcel } from "./townVegetation";
import {
  UNDERSTORY_SPECIES,
  type UnderstorySpecies,
} from "../vegetation/understoryMeshSource";

/** Feature kinds that render as understory rather than tree or bush. */
const UNDERSTORY_KINDS: ReadonlySet<string> = new Set<string>(UNDERSTORY_SPECIES);

/**
 * One chunk's understory instances. Separate from VegetationScatter because
 * every instance carries WHICH species it is: ferns, logs and saplings share a
 * placement pass but not a mesh, and the renderer buckets by species.
 */
export interface UnderstoryScatter {
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  colors: Float32Array;
  species: UnderstorySpecies[];
  count: number;
}

/** A polyline in ground world-meters with a uniform width (meters). */
export interface GroundPolyline {
  points: Array<{ x: number; z: number }>;
  widthM: number;
  /** Source role retained so tactical crops can distinguish routes from streets. */
  sourceKind?: "region-road" | "town-street" | "river";
  /** Stable Region route/river id when this run descends from one. */
  sourceId?: number;
  /** Optional tint (e.g. town-wall runs carry the style family's wallTint). */
  colorHex?: string;
  /**
   * Rivers only: drawn surface width at each point, meters (no bank overdraw).
   * Present where the ribbon draws a town's carved channel that is wider than
   * the region river; `widthM` stays the physical width for crossings.
   */
  surfaceWidthM?: number[];
  /** GG-613: a retaining wall's world-meter top and base at each point. */
  wallTopY?: number[];
  wallBaseY?: number[];
  /**
   * River-only surface height at every centerline point, in world meters.
   * This is computed once from the carved bed and shared by rendering and
   * crossing placement; roads and walls intentionally leave it absent.
   */
  waterlineY?: number[];
  /**
   * ONE WATER (2026-10-30, `region/riverChannel.ts`). Region rivers only: the
   * river's width at each point, meters (it grows downstream with the atlas
   * water count), and its fall there, m per m. The channel carve, the
   * waterline and the live river read these; `widthM` stays the mouth's.
   */
  widthAtM?: number[];
  slopeAt?: number[];
  /**
   * GG-536 (2026-11-01). Region rivers only: the flood level (bank top) at
   * each point, in this window's ground meters, from the region's grade
   * along the river's FULL course. The channel carve cuts from it, so two
   * windows that share a river cut the same bed at their seam.
   */
  floodAtM?: number[];
}

/** Least catchment for a terrain stream, m^2 (2026-10-27; see resolveGroundWater). */
const GROUND_STREAM_CATCHMENT_M2 = 50_000;
/** Least basin depth for terrain standing water, m (2026-10-27; see resolveGroundWater). */
const GROUND_LAKE_MIN_DEPTH_M = 0.5;

/**
 * Least catchment-to-pond area ratio for a lasting pond (2026-10-27, agora-257c).
 * A pond lasts when the rain its catchment sends in replaces what leaves it:
 *   c * P * (A_catch - A_pond) >= (E + S - P) * A_pond
 *   A_catch / A_pond >= 1 + (E + S - P) / (c * P)
 * Temperate values: rain P = 0.8 m/yr, open-water evaporation E = 0.9 m/yr,
 * seepage through a loam bed S = 0.7 m/yr, grassland runoff share c = 0.15:
 * 1 + 0.8 / 0.12 = 7.7. One value for every climate until the window carries
 * its own rain and heat.
 */
const GROUND_POND_CATCHMENT_RATIO = 8;

/**
 * The same balance on wetland ground, where the water table stands at the
 * surface: groundwater feeds a hollow, so seepage takes nothing (S = 0):
 * 1 + (0.9 - 0.8) / 0.12 = 1.8. Marsh hollows keep their pools.
 */
const GROUND_WETLAND_POND_CATCHMENT_RATIO = 2;

// Ground rivers use a deliberately modest constant depth for this first real
// surface slice. It places the water above the carved bed while keeping ford
// crowns partly submerged; discharge-scaled depth remains a separate look call.
export const GROUND_RIVER_CHANNEL_DEPTH_M = 0.5;

/**
 * Past the window, chunk ground sinks this far under the far shell (m), over
 * OUTSIDE_SINK_RAMP_M from the border: the shell draws the land out there.
 * 4 m clears the depth buffer's step at the load radius (about 0.6 m at 1 km).
 */
const OUTSIDE_SINK_M = 4;

/** How far a chunk vertex near still water sinks under that water's level, m (see POND HOLLOWS). */
const POND_HOLLOW_M = 0.6;
/** The least share of a vertex's grid footprint still water must cover before the vertex sinks (see POND HOLLOWS). */
const POND_HOLLOW_MIN_SHARE = 0.25;
const OUTSIDE_SINK_RAMP_M = 30;

/**
 * A river's surface stands this far under its lower bank. Same value as the
 * town channel's WATER_SURFACE_DROP_M, so a town reach and the region reach
 * beside it resolve to one waterline (agora-257c, 2026-10-27).
 */
const RIVER_FREEBOARD_M = 1.5;

/** The bank is read this far past the river's half width, meters (two cells). */
const RIVER_BANK_REACH_M = 2 * GROUND_METERS_PER_CELL;

// Water-biome cells are classified by their centers, while terrain triangles
// extend beyond those centers. One cell of overdraw per bank closes that edge
// without changing the physical river width used by crossings or the referee.
const RIVER_SURFACE_BANK_OVERDRAW_M = GROUND_METERS_PER_CELL;

/** A filled town water body (river channel / harbour apron), ground meters. */
export interface GroundWaterBody {
  pointsM: Array<{ x: number; z: number }>;
  /**
   * What this body IS. The three kinds cannot share a height rule: the sea is
   * flat at zero by definition, a lake is flat at its own elevation, and a
   * river surface DESCENDS along its course — it stands above sea level
   * everywhere but its mouth. One flat height for all three is what drew burg
   * Hajdured's river 15 m below the ground it runs through.
   */
  kind: "sea" | "lake" | "river";
  /**
   * Reference water height in world meters (set by the terrain-carve pass).
   * Flat for sea and lake. For a river this is its LOWEST point — the single
   * number decks and crossings reference — while the surface itself comes from
   * `centerlineM`.
   */
  surfaceY: number;
  /**
   * Rivers only: the ordered centerline with a resolved height per point. Chunk
   * clipping invents new polygon vertices, so a per-vertex height array cannot
   * survive it; the renderer projects each surviving vertex onto this line and
   * interpolates instead.
   */
  centerlineM?: Array<{ x: number; z: number; surfaceY: number }>;
  /**
   * Sea aprons only: the shoreline segment this apron extends from, in ground
   * meters. The apron's outer corners reach far offshore and sample ground that
   * says nothing about the waterline, so the height comes from here instead.
   */
  shoreEdgeM?: Array<{ x: number; z: number }>;
  /**
   * Rivers only: true when a region river runs along this channel. The region
   * ribbon then draws the water, so the body shapes the bed and places decks
   * but draws no sheet of its own (see `bindTownRiversToRibbons`).
   */
  drawnByRiverRibbon?: boolean;
}

/** A dock pier / bridge span deck (convex quad), ground meters. */
export interface GroundDeck {
  cornersM: Array<{ x: number; z: number }>;
  /** New village street span, identified separately from retained legacy decks. */
  bankConnectionBurgId?: number;
  /** Explicit bank-connected construction; never inferred for an established deck. */
  approachProfile?: import('../../world3d/bridgeApproachProfile').BridgeApproachProfile;
  /** Deck-top Y in world meters, just above the adjacent water (carve pass). */
  topY: number;
  /**
   * Civic role of the deck (TG5). Carried from the canonical plan's civic kind so
   * the 3D renderer can tint a weathered-timber quay distinctly from a lighter
   * bridge span — they must not share one identical slab material. Ford
   * crossings ride the same seam: `ford` is the wet gravel bar of the crossing
   * and `fordStone` its individual stepping stones (matching the 2D painter's
   * submerged-causeway-plus-stones language).
   */
  kind: "dock" | "bridge" | "ford" | "fordStone";
  /**
   * Style-family deck detailing (piling spacing / railing / bridge-arch rise),
   * stamped from the burg's architecture family so a coastal-timber quay and a
   * highland-stone bridge read differently in 3D.
   */
  detail?: { pilingSpacingM: number; railing: boolean; archRiseM: number };
  /** Links regional bridge geometry back to the crossing receipt. */
  sourceCrossingId?: string;
  /**
   * Optional per-deck tint override (0..1 RGB). Ford causeway strips use it to
   * darken as they submerge (wet→dry gradient) and stones to break the
   * rivet-line uniformity; absent decks fall back to their kind color.
   */
  color?: [number, number, number];
}

/** Ground-meter projection of one Region crossing receipt. */
export interface GroundCrossing {
  id: string;
  kind: "bridge" | "ford";
  xM: number;
  zM: number;
  roadDirection: { x: number; z: number };
  /** Unit river-flow heading in the same x/z frame as roadDirection. */
  riverDirection: { x: number; z: number };
  spanM: number;
  widthM: number;
  roadRouteId: number;
  riverId: number;
  roadSourceIndex?: number;
  riverSourceIndex?: number;
}

/** A roster person resolved to the plot center where their figure is rendered. */
export interface GroundOccupantSite {
  burgId: number;
  occupantId: number;
  name: string;
  xM: number;
  zM: number;
  /** Schedule activity at the bake hour (drives the close-range nameplate). */
  activity?: ActivityKind;
}

/**
 * Current resident position supplied to tactical extraction. Live callers may
 * add movement state from `allGroundAgentsAt`; legacy callers can continue to
 * use the static schedule-derived sites already carried by GroundWorld.
 */
export interface GroundOccupantProjectionInput extends GroundOccupantSite {
  moving?: boolean;
}

/** Player-facing label for a townsperson's current activity. */
const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  sleeping: "asleep",
  home: "at home",
  working: "working",
  out: "out & about",
};

/** An artifact feature in ground meters (world space, origin = artifact NW). */
export interface GroundFeature {
  /** Carried only for explicitly owned sources; old ground shapes stay exact. */
  ownerKey?: string;
  id: number;
  kind: string;
  xM: number;
  zM: number;
  /** Depth into a vegetation clump, 0 at a thicket's edge and 1 inside it.
   * Carried through from LocalFeature so the 3D scatter can size plants by
   * cohort position; absent for kinds that do not scatter through the clump
   * field. */
  dens?: number;
}

// ============================================================================
// Ground Hostile Creature definition
// ============================================================================
// This interface defines a hostile creature placed in the ground world. It
// holds coordinate positions in meters relative to the ground world's origin
// and the monster id matching standard bestiary entries (e.g. "Goblin").
// ============================================================================
/** A marker pack is one generated cohort. Broad zone spawns are independent
 * bodies, each with its own group; a zone is not a distant combat formation. */
export interface GroundHostileSourceGroup {
  kind: 'marker' | 'zone';
  key: string;
  memberIds: string[];
}

export interface GroundHostile {
  /** Additive for old transient packets; current generation always supplies it. */
  sourceGroup?: GroundHostileSourceGroup;
  id: string;
  name: string;
  xM: number;
  zM: number;
  monsterId: string;
}

/** Pre-extracted, chunk-samplable view of a LocalArtifact. */
/** SP4 hidden place placed in the 3D ground world (meters). */
export interface GroundHiddenSite {
  id: string;
  kind: HiddenPlaceKind;
  name: string;
  xM: number;
  zM: number;
  /** Proximity radius (meters) within which the player reveals it. */
  discoveryRadiusM: number;
}

/**
 * A world-grown dungeon ENTRANCE surfaced in the 3D ground world (Pillar 2,
 * Task 6). Each is a sealed door / mouth / stair the player can walk up to and
 * DISCOVER — the interior itself is Pillar 3 (no fake interiors here). The
 * entrance is anchored to a real {@link DungeonSite} (marker/temple/sewer/civ
 * origin) whose `sitePath` names the dungeon deterministically; the derived
 * name ("The Wrenfield Crypt") is resolved lazily at discovery time via
 * `generateDungeonForSite` (cached per sitePath) so world assembly stays cheap.
 */
export interface GroundDungeonEntrance {
  /** Stable per-window id (sitePath-derived) — the REVEAL_HIDDEN_SITE key. */
  id: string;
  /** The frozen site seed path (serialized) — names the dungeon on discovery. */
  sitePath: string;
  /** Atlas cell the site anchors to (for the map-pane pin, not the player's cell). */
  cellId: number;
  entranceKind: EntranceKind;
  /** Window-local ground meters (origin = artifact NW), like every ground piece. */
  xM: number;
  zM: number;
  /** Proximity radius (meters) within which the player discovers it. */
  discoveryRadiusM: number;
}

/**
 * Canopy atmosphere of the window's atlas cell (forests Task 11): what the 3D
 * scene needs to close the woods overhead — dimmer ambient light, pulled-in
 * fog. Resolved ONCE per window from the legacy biome def + named-forest kind;
 * the render-side modulation (fey dims less, haunted fog one step heavier)
 * lives in the scene, not here.
 */
export interface GroundCanopy {
  /** True by construction — a canopy only exists where the def says shade. */
  shade: boolean;
  /** Fog grade from the biome def ('light' when the def shades without fog). */
  fog: "light" | "medium" | "heavy";
  /** Named-forest kind of the cell; null inside anonymous/unnamed woods. */
  forestKind: ForestKind | null;
}

export interface GroundWorld {
  cols: number;
  rows: number;
  /** 0..100 heights (groundWorldAdapter domain), row-major. */
  heights: number[];
  /** The local artifact this ground was built for (the ground record's key; see groundRecord.ts). */
  artifactSeedPath?: string;
  /** The saved ground-shape edits replayed at build, oldest first (groundRecord.ts). */
  groundShapes?: readonly GroundShape[];
  biomeIds: string[];
  /** Total ground extent, world meters. */
  extentMetersX: number;
  extentMetersZ: number;
  /** The artifact's OWN placed features (trees/bushes/boulders…), meters. */
  features: GroundFeature[];
  /**
   * WAVE-1 beautification props (crates/stalls/barrels/boulders…), a SEPARATE
   * layer from `features` — each carries FULL combat-referee data via its catalog
   * def. Positions in ground meters (xM/zM). Deterministic per world+window.
   */
  props: PropInstance[];
  /** First observed exterior baseline. Present only for explicitly versioned new worlds. */
  propSource?: PropWindowSource;
  /** Hostile monsters placed deterministically on the ground map. */
  hostiles: GroundHostile[];
  /** SP4 hidden places (off-map, revealed by 3D proximity), ground meters. */
  hiddenSites: GroundHiddenSite[];
  /**
   * World-grown dungeon entrances inside this window (Pillar 2): sealed doors /
   * cave mouths / temple stairs / sewer grates the player discovers by 3D
   * proximity. Empty when no dungeon site falls in the window.
   */
  dungeonEntrances: GroundDungeonEntrance[];
  /** River/road centerlines crossing the artifact, ground meters. */
  rivers: GroundPolyline[];
  roads: GroundPolyline[];
  /** Optional for old fixtures/saves; current Region builds always provide it. */
  crossings?: GroundCrossing[];
  /** Town defensive wall rings (closed polylines), ground meters. */
  walls: GroundPolyline[];
  /**
   * GG-613: retaining walls at the edges of graded pads (squares, forecourts,
   * churchyards), ground meters, each with its own top and base. Kept apart
   * from `walls`, which is the town's defense ring; only the wall meshes draw
   * both. Optional: older worlds have none.
   */
  retainingWalls?: GroundPolyline[];
  /**
   * GG-613/GG-614: every pad the bake graded, in grading order (market
   * square, churchyards, other civic paving), so a later pass or a test can
   * read the same ground. Optional: older worlds have none.
   */
  gradedPads?: Array<{ pointsM: Array<{ x: number; z: number }>; maxGradeDeg?: number }>;
  /**
   * Town footprints wilderness vegetation must not grow inside, ground meters.
   * Optional because a world baked before this existed carries none, and the
   * vegetation builder treats "absent" as "no towns to avoid" rather than
   * failing. See bridge/townVegetationKeepOut.ts.
   */
  townKeepOuts?: TownKeepOut[];
  /** Town water bodies (rivers/harbour), filled flat surfaces, ground meters. */
  waterBodies: GroundWaterBody[];
  /**
   * Connected bodies of water taken from the biome grid, each with one flat
   * level. This is where a VISIBLE water surface comes from; `waterBodies`
   * above are the town's crude channel/apron quads, which shape the bed and
   * position decks but are the wrong shape to draw — an in-game look showed
   * them as 52 m wide slabs laid over the landscape.
   *
   * Optional because a world baked before this existed carries none, and the
   * renderer treats "absent" as "no water sheets" rather than failing.
   */
  waterRuns?: WaterRun[];
  /** Town dock/bridge deck slabs, ground meters. */
  decks: GroundDeck[];
  /**
   * Market squares (ground meters): the town plan's plaza polygons, paved in
   * flagstones by the road mesh. Optional: a world baked before 2026-10-28 has none.
   */
  plazas?: Array<{ pointsM: Array<{ x: number; z: number }> }>;
  /**
   * Where a river passes under the town wall (ground meters): a water gate is
   * built there (two bank towers, the wall over an opening, an iron grille).
   * Kept apart from `gatehouses`, which gameplay reads as road entrances.
   * Optional: a world baked before 2026-10-28 has none.
   */
  waterGates?: Array<{
    xM: number;
    zM: number;
    angleRad: number;
    gapHalfM: number;
    colorHex: string;
    burgId: number;
  }>;
  /** Town road-gate placements (ground meters) for gatehouse meshes (styled-architecture slice). */
  gatehouses: Array<{
    xM: number;
    zM: number;
    angleRad: number;
    gapHalfM: number;
    form: GatehouseForm;
    colorHex: string;
    burgId: number;
  }>;
  /** Town sites overlapping the artifact, center in ground meters. */
  towns: Array<{
    burgId: number;
    name: string;
    xM: number;
    zM: number;
    halfM: number;
  }>;
  /** State and regiment facts stationed in each visible generated settlement. */
  settlementDefenses?: GroundSettlementDefense[];
  /** Town-plan building plots (C3 generateTownPlan), centers in meters. */
  buildings: Array<{
    id: string;
    xM: number;
    zM: number;
    /** Exact mounted blueprint identity for retained-source observation. */
    blueprintSignature?: string;
    /** Plot footprint corners, ground meters (quad order from the plan). */
    cornersM: Array<{ x: number; z: number }>;
    /** Original canonical lot before setbacks. Only fresh prop sources request it. */
    propParcelM?: Array<{ x: number; z: number }>;
    /** Fresh-only furnishing facts from the exact mounted blueprint. */
    propUse?: FreshBuildingPropUse;
    /** Town-authored group identity used for terrain terrace negotiation. */
    ensemble?: BuildingEnsemble;
    /** Actual production pad datum after a viable attached row negotiates. */
    terrainTerrace?: TerrainTerraceReceipt;
    /** Elevation belongs to the structure, not the bed below it. */
    waterfront?: WaterfrontFoundation;
    /** Building height, meters (storeys × 3). */
    heightM: number;
    role: string;
    /** Architecture-style stamps (Task 7): absent on legacy/unstyled plans. */
    wallColorHex?: string;
    roofColorHex?: string;
    roofForm?: "gable" | "hip" | "steep" | "flat";
    /** The burg's style family builds chimneys. */
    chimney?: boolean;
    /** Interior wall envelope, meters (≤ plot; roofs/floors fit THIS). */
    wallWidthM: number;
    wallDepthM: number;
    /** L4 interior: walls + furnishings as site-local boxes (seamless). */
    parts: SitePart[];
    /** Explicit new excavated sites use their interior parts and rock cover. */
    roofPolicy?: SiteRoofPolicy;
    /** Solved roof group, site-local meters (BGv2 Task 5); undefined until a
     *  style resolves. When set, the renderer skips the legacy roof prism. */
    solvedRoof?: {
      positions: Float32Array;
      indices: Uint32Array;
      normals: Float32Array;
      colorHex: string;
    };
    /** Living-interiors live clock: length-24 window-lit / hearth-lit schedules,
     *  baked once; the renderer re-resolves them against the live game hour.
     *  Present only for populated plots. */
    litHours?: boolean[];
    hearthHours?: boolean[];
    /** Baked occupant render packets — the family, resolved live per hour.
     *  Present only for populated plots (replaces the old baked occupant boxes). */
    occupants?: BuildingOccupantRender[];
    /** Interior envelope in PLAN FEET (blueprint frame) — the frame occupant
     *  stations resolve in. Present only when `occupants` is. */
    interiorWidthFt?: number;
    interiorDepthFt?: number;
    /** Stable plan origin for occupants in asymmetrically extended buildings. */
    interiorOriginXFt?: number;
    interiorOriginYFt?: number;
    /** Canonical router door relative to the plot center, ground meters. */
    frontDoorOffsetX?: number;
    frontDoorOffsetZ?: number;
    name?: string;
    unlabeled?: boolean;
    labelRangeM?: number;
  }>;
  /** Occupant rosters per town (L4 — future UI/schedules consume these). */
  rosters: TownRoster[];
  /**
   * Roster occupants resolved to their current plot center. The figure boxes
   * already live inside building parts; these entries are marker-only labels.
   */
  occupants: GroundOccupantSite[];
  /**
   * Per-town plans (feet frame), paired with `rosters` by burgId. Together with
   * `boundsFeet` these are the inputs `groundTownAgentsAt` needs to animate
   * townsfolk walking the streets per-frame against the live clock.
   */
  townPlans?: Array<{ burgId: number; plan: TownPlan; streetGraph?: StreetGraph }>;
  /** Artifact window origin in town/plan FEET (`local.bounds`) for feet→meters. */
  boundsFeet?: { x: number; y: number };
  /**
   * Canopy atmosphere of the window's atlas cell (forests Task 11). Null when
   * the cell's biome def has no canopyShade — or when no anchor cell was given
   * (tests/legacy callers) — and the 3D scene then renders exactly the
   * pre-canopy lighting.
   */
  canopy?: GroundCanopy | null;
  /**
   * The FMG biome NAME this window's trees grow against (grown-tree wave), e.g.
   * `'Taiga'`. Resolved ONCE from the anchor atlas cell, the same cell the
   * canopy and snow line already come from.
   *
   * WHY THE ANCHOR CELL AND NOT `biomeIds`. The per-cell `biomeIds` grid is a
   * MATERIAL map — grassland / forest_floor / wetland / mountain / desert. It
   * cannot tell a taiga from a rainforest, because both are `grass` ground
   * under the material vocabulary. A local window is far smaller than one FMG
   * cell, so the anchor cell IS the window's biome; that is the same
   * assumption the canopy resolve makes.
   *
   * Absent when no anchor cell was given (tests, legacy callers) and when the
   * anchor biome grows no trees — Marine and Glacier, which are exactly the two
   * profiles with `treeDensity: 0`, so a window with no tree biome also has no
   * trees to grow.
   */
  treeBiome?: string;
  /**
   * Encoded-height snow line for this window (Task 10 MOUNTAINS), resolved ONCE
   * from the anchor cell's latitude band (spec §5). Ground vertices at/above it
   * blend toward snow in `sampleGroundChunk`. Absent (tests/legacy/anchor-less
   * builds) → the sampler uses the temperate baseline SNOW_LINE_H.
   */
  snowLineH?: number;
  /**
   * Far-distance terrain shells (2026-07-21): coarse static region + atlas
   * horizon ring meshes replacing the visible world edge. Present whenever the
   * window was built with a region; when absent the sampler keeps the legacy
   * edge-falloff drop + haze so old fixtures render unchanged.
   */
  farShells?: FarShells;
}

const FEET_TO_METERS = 0.3048;

// A road segment can cross an entire local river between two widely spaced
// Region vertices. Walking the segment at half-cell intervals guarantees that
// every visibly wet cell gets a chance to break the ribbon, while a short
// binary search places each new endpoint back at the wet/dry cell boundary.
const ROAD_WET_CLIP_SAMPLE_M = GROUND_METERS_PER_CELL / 2;
const ROAD_WET_CLIP_BOUNDARY_STEPS = 14;

type GroundRibbonPoint = { x: number; z: number };

/** Return the point a chosen fraction of the way along one straight run. */
function groundRibbonPointAt(
  start: GroundRibbonPoint,
  end: GroundRibbonPoint,
  t: number,
): GroundRibbonPoint {
  return {
    x: start.x + (end.x - start.x) * t,
    z: start.z + (end.z - start.z) * t,
  };
}

/**
 * Break one route into dry runs without adding a ribbon over wet cells.
 *
 * Source vertices remain intact. Only wet/dry transition points are inserted,
 * so land approaches preserve their authored shape and the renderer does not
 * inherit hundreds of temporary sampling points. A route with no wet sample
 * returns as one unchanged run.
 */
function splitRibbonAroundWetCells(
  points: GroundRibbonPoint[],
  isWet: (point: GroundRibbonPoint) => boolean,
): GroundRibbonPoint[][] {
  if (points.length < 2) return [];

  const runs: GroundRibbonPoint[][] = [];
  let activeRun: GroundRibbonPoint[] = [];
  const samePoint = (a: GroundRibbonPoint, b: GroundRibbonPoint): boolean =>
    Math.hypot(a.x - b.x, a.z - b.z) <= 1e-6;
  const append = (point: GroundRibbonPoint): void => {
    const last = activeRun[activeRun.length - 1];
    if (!last || !samePoint(last, point)) activeRun.push(point);
  };
  const finishRun = (): void => {
    if (
      activeRun.length >= 2 &&
      !samePoint(activeRun[0], activeRun[activeRun.length - 1])
    ) {
      runs.push(activeRun);
    }
    activeRun = [];
  };

  // Find every wet/dry transition inside each authored segment. The midpoint
  // of the resulting intervals decides whether that interval belongs to a
  // land approach or to the crossing deck's gap.
  for (let pointIndex = 1; pointIndex < points.length; pointIndex += 1) {
    const start = points[pointIndex - 1];
    const end = points[pointIndex];
    const lengthM = Math.hypot(end.x - start.x, end.z - start.z);
    const sampleCount = Math.max(
      1,
      Math.ceil(lengthM / ROAD_WET_CLIP_SAMPLE_M),
    );
    const boundaries = [0];
    let previousT = 0;
    let previousWet = isWet(start);

    for (let sampleIndex = 1; sampleIndex <= sampleCount; sampleIndex += 1) {
      const sampleT = sampleIndex / sampleCount;
      const sampleWet = isWet(groundRibbonPointAt(start, end, sampleT));
      if (sampleWet !== previousWet) {
        let lowT = previousT;
        let highT = sampleT;
        const lowWet = previousWet;

        // Refine the transition without changing which side owns the interval.
        for (let step = 0; step < ROAD_WET_CLIP_BOUNDARY_STEPS; step += 1) {
          const middleT = (lowT + highT) / 2;
          if (isWet(groundRibbonPointAt(start, end, middleT)) === lowWet) {
            lowT = middleT;
          } else {
            highT = middleT;
          }
        }
        // Keep the emitted endpoint on the proven dry side. A mathematical
        // midpoint can round into the wet cell and leave one final ribbon
        // vertex over water even though the adjoining interval was removed.
        boundaries.push(lowWet ? highT : lowT);
      }
      previousT = sampleT;
      previousWet = sampleWet;
    }
    boundaries.push(1);

    for (let intervalIndex = 1; intervalIndex < boundaries.length; intervalIndex += 1) {
      const startT = boundaries[intervalIndex - 1];
      const endT = boundaries[intervalIndex];
      const middle = groundRibbonPointAt(start, end, (startT + endT) / 2);
      if (isWet(middle)) {
        finishRun();
        continue;
      }

      const intervalStart = groundRibbonPointAt(start, end, startT);
      const intervalEnd = groundRibbonPointAt(start, end, endT);
      if (
        activeRun.length > 0 &&
        !samePoint(activeRun[activeRun.length - 1], intervalStart)
      ) {
        finishRun();
      }
      append(intervalStart);
      append(intervalEnd);
    }
  }
  finishRun();
  return runs;
}

/** Region polylines (feet, world space) → ground meters, kept if any point
 * lands inside the artifact window (fine clipping happens per chunk). Route
 * polylines carry `kind`, which sets the tier tint (ROAD_3D_TIERS) and breaks
 * faint paths into a keep/skip patch cycle so they read as broken wear-lines.
 * A supplied wet-crossing context removes only water-biome overlap inside an
 * authoritative crossing span, leaving the ford/bridge deck to carry the wet
 * gap. Rivers pass no `kind` and behave exactly as before. */
export function regionPolylinesToGround(
  lines: Array<{
    centerline: Array<[number, number]>;
    widthFt: number;
    kind?: RegionRoad["kind"];
    routeId?: number;
    riverId?: number;
    /** Region rivers: width per centerline point, ft, and fall, m per m (one water). */
    widthFtAt?: number[];
    slopeAt?: number[];
    /** Region rivers: flood level per centerline point, absolute local-elevation ft (GG-536). */
    floodFtAt?: number[];
  }>,
  local: LocalArtifact,
  sourceKind?: GroundPolyline["sourceKind"],
  wetClip?: Readonly<{
    crossings: RegionCrossing[];
    biomeIds: string[];
    cols: number;
    rows: number;
  }>,
): GroundPolyline[] {
  const { bounds } = local;
  const out: GroundPolyline[] = [];
  // The window's lowest elevation, ft: the datum of the ground's heights
  // (`localArtifactToWorldData` re-bases on it). Read once, on first need.
  let floorFt: number | undefined;
  const windowFloorFt = (): number => {
    if (floorFt === undefined) {
      floorFt = Number.POSITIVE_INFINITY;
      const elev = local.terrain.elevationFt;
      for (let i = 0; i < elev.length; i++) if (elev[i] < floorFt) floorFt = elev[i];
    }
    return floorFt;
  };
  const push = (
    pts: Array<{ x: number; z: number }>,
    widthFt: number,
    colorHex?: string,
    sourceId?: number,
    water?: { widthAtM: number[]; slopeAt: number[]; floodAtM?: number[] },
  ): void => {
    const extentX = bounds.width * FEET_TO_METERS;
    const extentZ = bounds.height * FEET_TO_METERS;
    const minX = -50;
    const minZ = -50;
    const maxX = extentX + 50;
    const maxZ = extentZ + 50;
    const inside = (p: { x: number; z: number }): boolean =>
      p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ;
    const segmentTouches = (
      a: { x: number; z: number },
      b: { x: number; z: number },
    ): boolean => {
      if (inside(a) || inside(b)) return true;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const crossesVertical = (x: number): boolean => {
        if (Math.abs(dx) <= 1e-9) return false;
        const t = (x - a.x) / dx;
        const z = a.z + dz * t;
        return t >= 0 && t <= 1 && z >= minZ && z <= maxZ;
      };
      const crossesHorizontal = (z: number): boolean => {
        if (Math.abs(dz) <= 1e-9) return false;
        const t = (z - a.z) / dz;
        const x = a.x + dx * t;
        return t >= 0 && t <= 1 && x >= minX && x <= maxX;
      };
      return (
        crossesVertical(minX) ||
        crossesVertical(maxX) ||
        crossesHorizontal(minZ) ||
        crossesHorizontal(maxZ)
      );
    };
    const touches =
      pts.some(inside) ||
      pts.slice(1).some((point, index) => segmentTouches(pts[index], point));
    if (touches && pts.length >= 2) {
      out.push({
        points: pts,
        widthM: Math.max(1, widthFt * FEET_TO_METERS),
        ...(sourceKind ? { sourceKind } : {}),
        ...(sourceId != null ? { sourceId } : {}),
        ...(colorHex ? { colorHex } : {}),
        ...(water ?? {}),
      });
    }
  };
  for (const line of lines) {
    const pts = line.centerline.map(([fx, fy]) => ({
      x: (fx - bounds.x) * FEET_TO_METERS,
      z: (fy - bounds.y) * FEET_TO_METERS,
    }));
    const colorHex = line.kind ? ROAD_3D_TIERS[line.kind].colorHex : undefined;
    const sourceId = line.routeId ?? line.riverId;

    // Only receipts for this exact source route may open a wet gap. The span
    // is projected once into local meters; unrelated water elsewhere along the
    // route remains visible because no authored crossing deck exists there.
    const routeCrossings =
      wetClip && line.routeId != null
        ? wetClip.crossings
            .filter((crossing) => crossing.roadRouteId === line.routeId)
            .map((crossing) => ({
              x: (crossing.point[0] - bounds.x) * FEET_TO_METERS,
              z: (crossing.point[1] - bounds.y) * FEET_TO_METERS,
              direction: {
                x: crossing.roadDirection[0],
                z: crossing.roadDirection[1],
              },
              halfSpanM: (crossing.spanFt * FEET_TO_METERS) / 2,
              halfWidthM:
                Math.max(crossing.widthFt, line.widthFt) * FEET_TO_METERS * 0.5 +
                GROUND_METERS_PER_CELL,
            }))
        : [];
    const isWetCrossingPoint = (point: GroundRibbonPoint): boolean => {
      if (!wetClip || routeCrossings.length === 0) return false;
      const insideCrossing = routeCrossings.some((crossing) => {
        const dx = point.x - crossing.x;
        const dz = point.z - crossing.z;
        const along = dx * crossing.direction.x + dz * crossing.direction.z;
        const across = dx * -crossing.direction.z + dz * crossing.direction.x;
        return (
          Math.abs(along) <= crossing.halfSpanM &&
          Math.abs(across) <= crossing.halfWidthM
        );
      });
      if (!insideCrossing) return false;

      // Match the nearest-cell rule already used by the ford deck builder, so
      // the road gap and the visible water tint cannot disagree at the banks.
      const col = Math.max(
        0,
        Math.min(wetClip.cols - 1, Math.round(point.x / GROUND_METERS_PER_CELL)),
      );
      const row = Math.max(
        0,
        Math.min(wetClip.rows - 1, Math.round(point.z / GROUND_METERS_PER_CELL)),
      );
      const biome = wetClip.biomeIds[row * wetClip.cols + col];
      return biome === "water" || biome === "ocean";
    };
    const landRuns =
      routeCrossings.length > 0
        ? splitRibbonAroundWetCells(pts, isWetCrossingPoint)
        : [pts];

    // Every surviving land run reuses the existing deterministic path patch
    // emitter. A crossing therefore adds a gap without replacing the style
    // rules that already make faint paths read as broken wear-lines.
    for (const landRun of landRuns) {
      if (line.kind === "path") {
      // Faint path: deterministic keep/skip cycle → broken wear-line patches.
        const cycle = PATH_3D_KEEP_POINTS + PATH_3D_SKIP_POINTS;
        for (let start = 0; start < landRun.length; start += cycle) {
          push(
            landRun.slice(start, start + PATH_3D_KEEP_POINTS),
            line.widthFt,
            colorHex,
            sourceId,
          );
        }
      } else {
        // A region river keeps every point (it has no crossing split), so its
        // per-point water rides along unchanged.
        // GG-536: the flood level comes in absolute feet; the ground's heights
        // stand on the window's lowest elevation (`localArtifactToWorldData`).
        const water =
          // Retained terrain has observed constant widths but no hydraulic
          // slope samples. Keep its existing legacy ribbon path; an empty
          // slope array cannot stand in for a measured per-point profile.
          line.widthFtAt?.length === line.centerline.length &&
          line.slopeAt?.length === line.centerline.length && landRun === pts
            ? {
                widthAtM: line.widthFtAt.map((w) => w * FEET_TO_METERS),
                slopeAt: line.slopeAt.slice(),
                ...(line.floodFtAt
                  ? { floodAtM: line.floodFtAt.map((ft) => (ft - windowFloorFt()) * FEET_TO_METERS) }
                  : {}),
              }
            : undefined;
        push(landRun, line.widthFt, colorHex, sourceId, water);
      }
    }
  }
  return out;
}

// ============================================================================
// Shared River Waterlines
// ============================================================================
// River surfaces, crossings, and future shoreline props must agree on one Y.
// These helpers derive that truth from the final carved ground grid, then make
// it queryable without storing functions on GroundWorld (which must remain safe
// to send across the staged worker boundary).
// ============================================================================

/** Sample the rendered ground surface, including the window-edge falloff.
 * `applyEdgeFalloff = false` mirrors a far-shell world (2026-07-21), where the
 * sampler no longer drops terrain at the border — decks and waterlines must
 * agree with whichever convention the terrain actually renders. */
function groundSurfaceMetersAt(
  heights: number[],
  cols: number,
  rows: number,
  x: number,
  z: number,
  applyEdgeFalloff = true,
): number {
  const encoded = sampleEncodedHeight(heights, cols, rows, x, z);
  const edgeT = applyEdgeFalloff
    ? edgeFalloffT(
        x,
        z,
        cols * GROUND_METERS_PER_CELL,
        rows * GROUND_METERS_PER_CELL,
      )
    : 0;
  return heightToMeters(Math.max(0, encoded - EDGE_DROP_H * edgeT));
}

/**
 * Stamp each regional river with a surface sample for every centerline point.
 * Adjacent uphill violations are pooled to their shared average (isotonic
 * smoothing), giving the smallest deterministic correction that guarantees the
 * resulting sequence never climbs while travelling downstream.
 */
export function computeGroundRiverWaterlines(
  rivers: GroundPolyline[],
  heights: number[],
  cols: number,
  rows: number,
  applyEdgeFalloff = true,
  /**
   * Least surface at a point, meters, or undefined. A town channel passes its
   * own falling surface here, so the ribbon that draws it stands at the town's
   * water and not 0.5 m above the town's deeper bed.
   */
  surfaceFloorAt?: (x: number, z: number) => number | undefined,
): GroundPolyline[] {
  return rivers.map((river) => {
    if (river.sourceKind !== "river" || river.points.length === 0) return river;

    // Only points inside the window can read real ground. A point outside reads
    // the CLAMPED edge row, which says nothing about the river there. The region
    // polyline runs far past the window (on tile 17,4: 64 points inside, 595
    // outside), so those edge samples outvoted the real bed in the pool below:
    // the town reach became one flat slab 4.7 m above a 0 m bed and above the
    // land beside it (agora-257c, 2026-10-27). Outside points now hold the
    // nearest pooled value inside. A river with no point inside (a segment that
    // only cuts a corner) keeps the old whole-line pool.
    const extentX = cols * GROUND_METERS_PER_CELL;
    const extentZ = rows * GROUND_METERS_PER_CELL;
    const insideWindow = river.points.map(
      (point) =>
        point.x >= 0 && point.z >= 0 && point.x <= extentX && point.z <= extentZ,
    );
    const anyInside = insideWindow.some(Boolean);
    const sampled = river.points
      .map((point, index) => ({ point, index }))
      .filter(({ index }) => !anyInside || insideWindow[index]);
    // A river fills its channel to RIVER_FREEBOARD_M under its LOWER bank, the
    // same rule the town channel uses, and keeps at least the constant depth
    // over its bed. With only bed + 0.5 m, a 26 m river lay as a thin film at
    // the floor of a 5 m channel, and it stepped 4 m where it left a town
    // (agora-257c, 2026-10-27). The banks are read one bank-reach past each
    // side of the river's half width, across the local flow direction.
    const surface = (x: number, z: number): number =>
      groundSurfaceMetersAt(heights, cols, rows, x, z, applyEdgeFalloff);
    const bankReachM = river.widthM / 2 + RIVER_BANK_REACH_M;
    const rawWaterlineY = sampled.map(({ point, index }) => {
      // ONE WATER (2026-10-30): a river that carries its water stands at its
      // NORMAL depth over the graded bed (`carveRiverChannelToGrade`): the
      // flow its width carries, in the channel its flood cut. A town reach
      // still keeps the town's own surface as its floor.
      if (river.widthAtM && river.slopeAt) {
        // The channel the carve cut, at the river's own width.
        const w = river.widthAtM[index];
        const section = riverChannelSection(w, river.slopeAt[index]);
        return Math.max(
          surface(point.x, point.z) + riverFlowDepthM(section, riverNormalFlowM3s(w)),
          surfaceFloorAt?.(point.x, point.z) ?? Number.NEGATIVE_INFINITY,
        );
      }
      const prev = river.points[Math.max(0, index - 1)];
      const next = river.points[Math.min(river.points.length - 1, index + 1)];
      const len = Math.hypot(next.x - prev.x, next.z - prev.z) || 1;
      const nx = -(next.z - prev.z) / len;
      const nz = (next.x - prev.x) / len;
      const lowerBank = Math.min(
        surface(point.x + nx * bankReachM, point.z + nz * bankReachM),
        surface(point.x - nx * bankReachM, point.z - nz * bankReachM),
      );
      return Math.max(
        surface(point.x, point.z) + GROUND_RIVER_CHANNEL_DEPTH_M,
        lowerBank - RIVER_FREEBOARD_M,
        surfaceFloorAt?.(point.x, point.z) ?? Number.NEGATIVE_INFINITY,
      );
    });

    // Rivers are authored source-to-mouth. Pool-adjacent-violators merges any
    // downstream rise into one flat reach instead of inventing an uphill flow.
    const blocks: Array<{
      start: number;
      end: number;
      total: number;
      count: number;
    }> = [];
    rawWaterlineY.forEach((height, index) => {
      blocks.push({ start: index, end: index, total: height, count: 1 });
      while (blocks.length >= 2) {
        const downstream = blocks[blocks.length - 1];
        const upstream = blocks[blocks.length - 2];
        if (
          upstream.total / upstream.count >=
          downstream.total / downstream.count
        )
          break;
        blocks.splice(blocks.length - 2, 2, {
          start: upstream.start,
          end: downstream.end,
          total: upstream.total + downstream.total,
          count: upstream.count + downstream.count,
        });
      }
    });

    const pooled = new Array<number>(rawWaterlineY.length);
    for (const block of blocks) {
      const pooledHeight = block.total / block.count;
      for (let index = block.start; index <= block.end; index += 1) {
        pooled[index] = pooledHeight;
      }
    }

    // Spread the pooled samples back over every point. An outside point holds
    // the last inside value upstream of it (the first one before any), so the
    // whole series stays non-increasing downstream.
    const waterlineY = new Array<number>(river.points.length);
    let next = 0;
    for (let index = 0; index < river.points.length; index += 1) {
      if (next < sampled.length && sampled[next].index === index) {
        waterlineY[index] = pooled[next];
        next += 1;
      } else {
        waterlineY[index] = pooled[Math.max(0, next - 1)];
      }
    }

    return { ...river, waterlineY };
  });
}

/**
 * Give each town river that a region river runs along ONE water sheet.
 *
 * The town plan's river channel is the region river clipped to the town (on
 * tiles 17,4 and 22,9 its centerline lies 0 m from the region polyline). Both
 * drew water: the town body at its own surface, a flat hydrology sheet over
 * its cells, and the region ribbon at the bed + 0.5 m, three sheets at three
 * heights on one river (agora-257c, 2026-10-27). Now the region ribbon draws
 * it. This marks each such body `drawnByRiverRibbon`, widens the ribbon to the
 * carved channel where the channel is wider, and returns the town's falling
 * surface as the ribbon's least waterline inside the channel. A town river
 * with no region river along it (a plan-only river) keeps its own sheet.
 *
 * Mutates the bodies (flag) and the rivers (`surfaceWidthM`).
 */
export function bindTownRiversToRibbons(
  rivers: GroundPolyline[],
  bodies: GroundWaterBody[],
): (x: number, z: number) => number | undefined {
  // A centerline point counts as ON a region river within this distance.
  const ON_RIVER_M = 3;
  const bound: GroundWaterBody[] = [];
  for (const body of bodies) {
    const line = body.centerlineM;
    if (body.kind !== "river" || !line?.length || body.pointsM.length < 3) continue;
    const river = rivers.find((r) => {
      if (r.sourceKind !== "river" || r.points.length < 2) return false;
      let on = 0;
      for (const p of line) {
        let best = Number.POSITIVE_INFINITY;
        for (let i = 1; i < r.points.length; i += 1) {
          best = Math.min(best, segmentProjection(p.x, p.z, r.points[i - 1], r.points[i]).distanceSq);
        }
        if (best <= ON_RIVER_M * ON_RIVER_M) on += 1;
      }
      return on >= line.length * 0.9;
    });
    if (!river) continue;
    body.drawnByRiverRibbon = true;
    bound.push(body);

    // The ring is the centerline offset left and right, so the channel's half
    // width is the median distance from a centerline point to the ring.
    const halves = line
      .map((p) => {
        let best = Number.POSITIVE_INFINITY;
        for (let i = 0; i < body.pointsM.length; i += 1) {
          const a = body.pointsM[i];
          const b = body.pointsM[(i + 1) % body.pointsM.length];
          best = Math.min(best, segmentProjection(p.x, p.z, a, b).distanceSq);
        }
        return Math.sqrt(best);
      })
      .sort((a, b) => a - b);
    // Inside the town the town's channel sets the width, wider or narrower: the
    // town plan placed its buildings, bridge spans and docks for that channel.
    // At the region width (26.6 m on 22,9 against a 12 m channel) the river
    // ran over a temple and past both bridge ends.
    const channelWidthM = 2 * halves[Math.floor(halves.length / 2)];
    // Outside the town the river keeps its own width at each point (one water, 2026-10-30).
    const widths = river.surfaceWidthM ?? (river.widthAtM ? river.widthAtM.slice() : river.points.map(() => river.widthM));
    river.points.forEach((p, i) => {
      if (pointInPolygonXZ(p.x, p.z, body.pointsM)) widths[i] = channelWidthM;
    });
    river.surfaceWidthM = widths;
  }
  return (x, z) => {
    for (const body of bound) {
      if (pointInPolygonXZ(x, z, body.pointsM)) {
        return centerlineSurfaceAtM(body.centerlineM!, x, z);
      }
    }
    return undefined;
  };
}

/** Find the nearest point on a segment and return its interpolation fraction. */
function segmentProjection(
  x: number,
  z: number,
  a: { x: number; z: number },
  b: { x: number; z: number },
): { distanceSq: number; t: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSq));
  const nearestX = a.x + dx * t;
  const nearestZ = a.z + dz * t;
  return {
    distanceSq: (x - nearestX) ** 2 + (z - nearestZ) ** 2,
    t,
  };
}

/** Resolve a river surface from already-stamped runs, if the point is wet. */
function riverWaterlineForRuns(
  rivers: GroundPolyline[],
  x: number,
  z: number,
): number | undefined {
  let nearestDistanceSq = Number.POSITIVE_INFINITY;
  let nearestWaterline: number | undefined;

  for (const river of rivers) {
    if (
      river.sourceKind !== "river" ||
      !river.waterlineY ||
      river.waterlineY.length !== river.points.length
    ) {
      continue;
    }

    for (let index = 1; index < river.points.length; index += 1) {
      // One water (2026-10-30): the river's own width at this segment.
      const surfaceHalfWidth = (river.widthAtM?.[index - 1] ?? river.widthM) / 2 + RIVER_SURFACE_BANK_OVERDRAW_M;
      const projection = segmentProjection(
        x,
        z,
        river.points[index - 1],
        river.points[index],
      );
      if (
        projection.distanceSq > surfaceHalfWidth * surfaceHalfWidth ||
        projection.distanceSq >= nearestDistanceSq
      ) {
        continue;
      }

      const upstream = river.waterlineY[index - 1];
      const downstream = river.waterlineY[index];
      nearestDistanceSq = projection.distanceSq;
      nearestWaterline = upstream + (downstream - upstream) * projection.t;
    }
  }

  return nearestWaterline;
}

/**
 * Query the exact surface rendered for a ground river at a world-meter point.
 * Returning undefined outside every wet corridor lets land callers keep their
 * terrain anchor and makes legacy GroundWorld fixtures degrade honestly.
 */
export function riverWaterlineAt(
  ground: Pick<GroundWorld, "rivers">,
  x: number,
  z: number,
): number | undefined {
  return riverWaterlineForRuns(ground.rivers, x, z);
}

/** Project Region crossing receipts into the same ground-meter frame as runs. */
export function regionCrossingsToGround(
  crossings: RegionCrossing[],
  local: LocalArtifact,
  roads: GroundPolyline[],
  rivers: GroundPolyline[],
): GroundCrossing[] {
  const extentX = local.bounds.width * FEET_TO_METERS;
  const extentZ = local.bounds.height * FEET_TO_METERS;

  const sourceIndexAt = (
    lines: GroundPolyline[],
    sourceId: number,
    point: { x: number; z: number },
  ): number | undefined => {
    let nearestIndex: number | undefined;
    let nearestDistanceSq = Number.POSITIVE_INFINITY;
    lines.forEach((line, index) => {
      if (line.sourceId !== sourceId) return;
      for (
        let pointIndex = 1;
        pointIndex < line.points.length;
        pointIndex += 1
      ) {
        const distanceSq = pointSegmentDistanceSq(
          point.x,
          point.z,
          line.points[pointIndex - 1],
          line.points[pointIndex],
        );
        if (distanceSq < nearestDistanceSq) {
          nearestDistanceSq = distanceSq;
          nearestIndex = index;
        }
      }
    });
    return nearestIndex;
  };

  return crossings.flatMap((crossing) => {
    const point = {
      x: (crossing.point[0] - local.bounds.x) * FEET_TO_METERS,
      z: (crossing.point[1] - local.bounds.y) * FEET_TO_METERS,
    };
    const spanM = crossing.spanFt * FEET_TO_METERS;
    const halfSpanM = spanM / 2;
    if (
      point.x + halfSpanM < 0 ||
      point.x - halfSpanM > extentX ||
      point.z + halfSpanM < 0 ||
      point.z - halfSpanM > extentZ
    )
      return [];

    const projected: GroundCrossing = {
      id: crossing.id,
      kind: crossing.kind,
      xM: point.x,
      zM: point.z,
      roadDirection: {
        x: crossing.roadDirection[0],
        z: crossing.roadDirection[1],
      },
      riverDirection: {
        x: crossing.riverDirection[0],
        z: crossing.riverDirection[1],
      },
      spanM,
      widthM: crossing.widthFt * FEET_TO_METERS,
      roadRouteId: crossing.roadRouteId,
      riverId: crossing.riverId,
    };
    const roadSourceIndex = sourceIndexAt(roads, crossing.roadRouteId, point);
    const riverSourceIndex = sourceIndexAt(rivers, crossing.riverId, point);
    if (roadSourceIndex != null) projected.roadSourceIndex = roadSourceIndex;
    if (riverSourceIndex != null) projected.riverSourceIndex = riverSourceIndex;
    return [projected];
  });
}

// Routes can share a corridor and therefore emit separate mechanics receipts
// for what is visually one river crossing. Two referee cells are enough to
// absorb harmless route-centerline drift without merging genuinely separate
// crossings farther along the same river.
const RENDER_CROSSING_GROUP_RADIUS_M = GROUND_METERS_PER_CELL * 2;

/**
 * Choose one visual representative for each same-river crossing cluster.
 *
 * GroundCrossing receipts remain untouched for movement and tactical facts;
 * only the deck builder consumes this smaller list. The first receipt anchors
 * each cluster so replacing it with a wider route cannot move the grouping
 * boundary for later receipts. Equal widths keep their original order, while a
 * strictly wider route supplies the visible ford or bridge treatment.
 */
function renderedCrossingRepresentatives(
  crossings: GroundCrossing[],
): GroundCrossing[] {
  const groups: Array<{
    anchor: GroundCrossing;
    representative: GroundCrossing;
  }> = [];

  // Compare only crossings on the same source river and close enough to read
  // as one shared corridor. Distinct crossings on that river keep their own
  // deck treatment even when several routes elsewhere share another crossing.
  for (const crossing of crossings) {
    const group = groups.find(
      ({ anchor }) =>
        anchor.riverId === crossing.riverId &&
        Math.hypot(anchor.xM - crossing.xM, anchor.zM - crossing.zM) <=
          RENDER_CROSSING_GROUP_RADIUS_M,
    );

    // A new river/location pair starts a new visual treatment group.
    if (!group) {
      groups.push({ anchor: crossing, representative: crossing });
      continue;
    }

    // The widest route owns the shared treatment so the rendered crossing
    // never narrows below any movement receipt that travels through it.
    if (crossing.widthM > group.representative.widthM) {
      group.representative = crossing;
    }
  }

  return groups.map(({ representative }) => representative);
}

/** Build physical 3D decks without collapsing the source mechanics receipts. */
function regionalBridgeDecks(
  crossings: GroundCrossing[],
  rivers: GroundPolyline[],
  heights: number[],
  cols: number,
  rows: number,
  biomeIds: string[],
  applyEdgeFalloff = true,
): GroundDeck[] {
  return renderedCrossingRepresentatives(crossings).flatMap((crossing) => {
    const along = crossing.roadDirection;
    const across = { x: -along.z, z: along.x };
    const halfSpan = crossing.spanM / 2;
    const halfWidth = crossing.widthM / 2;
    const at = (alongM: number, acrossM: number) => ({
      x: crossing.xM + along.x * alongM + across.x * acrossM,
      z: crossing.zM + along.z * alongM + across.z * acrossM,
    });
    const corner = (alongSign: number, acrossSign: number) =>
      at(halfSpan * alongSign, halfWidth * acrossSign);

    // Terrain still supplies dry landing heights, while the new shared river
    // query supplies the visible wet surface. Both use the same edge-falloff
    // convention, so crossings at the artifact boundary do not float.
    const surfaceYAt = (x: number, z: number) =>
      groundSurfaceMetersAt(heights, cols, rows, x, z, applyEdgeFalloff);
    const waterlineYAt = (x: number, z: number) =>
      riverWaterlineForRuns(rivers, x, z);

    if (crossing.kind === "ford") {
      // Nearest-cell water lookup (mirrors sampleGroundChunk's biome pick):
      // the VISIBLE wet zone is the water-biome tint, not any bed-depth rule,
      // so the causeway must span exactly what reads as water on screen.
      const isWaterAt = (x: number, z: number): boolean => {
        const col = Math.max(
          0,
          Math.min(cols - 1, Math.round(x / GROUND_METERS_PER_CELL)),
        );
        const row = Math.max(
          0,
          Math.min(rows - 1, Math.round(z / GROUND_METERS_PER_CELL)),
        );
        const biome = biomeIds[row * cols + col];
        return biome === "water" || biome === "ocean";
      };
      return fordCrossingDecks(
        crossing,
        at,
        halfSpan,
        surfaceYAt,
        waterlineYAt,
        isWaterAt,
      );
    }

    // Bridge deck: the roadway must MEET the dry landings at both ends —
    // spanFt bakes a landing into each end, so the highest terrain along the
    // full deck centerline is where a flat deck end has to rest. Anchoring to
    // that ceiling (plus the deck clearance) keeps the ends flush with the
    // banks while the arch clears the carved channel; anchoring to the water
    // or bed instead would strand the deck below its own road on any river
    // carved deeper than the clearance.
    let spanCeilY = Number.NEGATIVE_INFINITY;
    for (let i = -8; i <= 8; i += 1) {
      const p = at((i / 8) * halfSpan, 0);
      spanCeilY = Math.max(spanCeilY, surfaceYAt(p.x, p.z));
    }

    const crossingWaterlineY = waterlineYAt(crossing.xM, crossing.zM);
    return [
      {
        cornersM: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
        // Dry landings normally win. The waterline is a safety floor for a
        // steep/edge case so the bridge can never be buried by its own river.
        topY:
          Math.max(spanCeilY, crossingWaterlineY ?? Number.NEGATIVE_INFINITY) +
          DECK_CLEARANCE_M,
        kind: "bridge",
        detail: {
          pilingSpacingM: 4,
          railing: true,
          archRiseM: Math.min(4, crossing.spanM * 0.04),
        },
        sourceCrossingId: crossing.id,
      },
    ];
  });
}

// Ford look constants (3D twin of the 2D painter's submerged causeway): the
// gravel bar sits 0.35 m over the channel floor, which leaves its crown 0.15 m
// below the new 0.5 m water surface. Bed humps may lift individual strips into
// view, producing a readable shallow shoal rather than a dry bridge deck.
const FORD_BAR_PROUD_M = 0.35;
const FORD_BAR_MIN_HALF_WIDTH_M = 1.6; // never thinner than a footpath bar
const FORD_STONE_OFFSET_M = 0.9; // stone-line gap outside the bar edge
const FORD_STONE_STEP_M = 1.1; // base center-to-center stone spacing
// Hard cap per crossing. Counts marched steps, not emitted stones, so it must
// cover the longest span (~92 m at ~1.27 m average step) with headroom — a
// lower cap silently truncates the far end of the stone line.
const FORD_STONE_MAX = 96;
// Dry-approach length baked into each end of spanFt by deriveRegionCrossings
// (generateRegion CROSSING_LANDING_FT — not exported; kept in step manually).
const FORD_LANDING_M = 16 * FEET_TO_METERS;
// Causeway strip length along the span. Strips let the bar RIDE a rising bed
// instead of letting terrain wedges knife through one long flat slab, and give
// the coarse per-patch color variation the 2D painter gets from mottling.
const FORD_STRIP_LEN_M = 5;
// A strip's crown clears its own bed hump by at least this.
const FORD_BAR_BED_CLEAR_M = 0.08;
// Causeway strips and stones exist only where the bed is within this of the
// deepest channel point — a causeway on dry land is just a weird wall, and
// stepping stones on grass read as fence posts.
const FORD_WET_MARGIN_M = 1.0;
// Wet→dry sand for the causeway (a strip darkens as the bed rises toward its
// crown) and the stone base gray, jittered per stone against the rivet-line
// read. Dry sand matches deckGeometry's DECK_COLOR.ford fallback.
const FORD_DRY_SAND_RGB: [number, number, number] = [
  0xb3 / 255,
  0xa3 / 255,
  0x7d / 255,
];
const FORD_WET_SAND_RGB: [number, number, number] = [
  0x86 / 255,
  0x77 / 255,
  0x58 / 255,
];
const FORD_STONE_RGB: [number, number, number] = [
  0x5c / 255,
  0x55 / 255,
  0x4a / 255,
];

/** Linear blend of two 0..1 RGB triples, with a brightness jitter, clamped. */
function tintLerp(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
  brightness: number,
): [number, number, number] {
  const mix = (i: number) => (a[i] + (b[i] - a[i]) * t) * brightness;
  return [
    Math.min(1, Math.max(0, mix(0))),
    Math.min(1, Math.max(0, mix(1))),
    Math.min(1, Math.max(0, mix(2))),
  ];
}

/**
 * A ford's 3D body: a gravel causeway spanning the river at water level plus
 * a single-file line of stepping stones beside it. All pieces are ordinary
 * deck quads, so they ride the existing chunk clip → deck mesh path
 * untouched; irregularity comes from the crossing's route/river ids, keeping
 * the layout deterministic per world seed.
 *
 * The causeway is a chain of short strips. Each strip stands a low step above
 * the shared river waterline's implied channel floor, but also clears ITS OWN
 * bed hump, so a rising bed lifts the causeway in
 * steps instead of knifing through one long flat slab. Strips and stones
 * exist only in the WET zone — a spot is wet when its cell carries the water
 * biome (the tint the player actually sees; bed-depth-only gating left holes
 * over shallow-but-tinted stretches) or, for water-biome-free fixtures, when
 * its bed sits within FORD_WET_MARGIN_M of the channel floor. Dry landings
 * belong to the trail, not the ford. Strip color runs wet→dry: a strip whose
 * bed nearly reaches its crown is awash and darkens toward wet sand.
 *
 * A single center-point bed sample is NOT enough for the waterline: a
 * crossing can sit at the window edge where the center column is bank-height
 * while the wet channel runs a few meters over — the dense min keeps the
 * causeway on the water.
 */
function fordCrossingDecks(
  crossing: GroundCrossing,
  at: (alongM: number, acrossM: number) => { x: number; z: number },
  halfSpan: number,
  surfaceYAt: (x: number, z: number) => number,
  waterlineYAt: (x: number, z: number) => number | undefined,
  isWaterAt: (x: number, z: number) => boolean,
): GroundDeck[] {
  const seed = crossing.roadRouteId * 131071 + crossing.riverId * 8209;
  const barHalfWidth = Math.max(
    crossing.widthM * 0.6,
    FORD_BAR_MIN_HALF_WIDTH_M,
  );

  // Preserve the deepest-bed scan as a legacy fallback for fixtures/saves that
  // predate waterlineY. Current worlds replace it with the shared river query.
  const landingTrimM = Math.min(halfSpan * 0.4, FORD_LANDING_M);
  let channelFloorY = Number.POSITIVE_INFINITY;
  const sampleHalf = halfSpan - landingTrimM;
  for (let i = -8; i <= 8; i += 1) {
    const p = at((i / 8) * sampleHalf, 0);
    channelFloorY = Math.min(channelFloorY, surfaceYAt(p.x, p.z));
  }
  const sharedWaterlineY =
    waterlineYAt(crossing.xM, crossing.zM) ??
    channelFloorY + GROUND_RIVER_CHANNEL_DEPTH_M;
  const sharedChannelFloorY = sharedWaterlineY - GROUND_RIVER_CHANNEL_DEPTH_M;

  const decks: GroundDeck[] = [];

  // Causeway strips.
  const stripCount = Math.max(1, Math.ceil(crossing.spanM / FORD_STRIP_LEN_M));
  const stripLen = crossing.spanM / stripCount;
  for (let s = 0; s < stripCount; s += 1) {
    const a0 = -halfSpan + s * stripLen;
    const a1 = a0 + stripLen;
    let bedMin = Number.POSITIVE_INFINITY;
    let bedMax = Number.NEGATIVE_INFINITY;
    let touchesWater = false;
    for (const alongM of [a0, (a0 + a1) / 2, a1]) {
      const p = at(alongM, 0);
      const y = surfaceYAt(p.x, p.z);
      bedMin = Math.min(bedMin, y);
      bedMax = Math.max(bedMax, y);
      if (isWaterAt(p.x, p.z)) touchesWater = true;
    }
    // Dry landing — the trail's job, not the causeway's.
    if (!touchesWater && bedMin > sharedChannelFloorY + FORD_WET_MARGIN_M)
      continue;

    const topY = Math.max(
      sharedChannelFloorY + FORD_BAR_PROUD_M,
      bedMax + FORD_BAR_BED_CLEAR_M,
    );
    // 0 = full crown standing over deep water (dry sand), 1 = bed at the
    // crown (awash, wet sand). Small per-strip brightness jitter breaks the
    // single-flat-quad read the same way the 2D painter's mottling does.
    const wetness = Math.min(
      1,
      Math.max(0, 1 - (topY - bedMax) / FORD_BAR_PROUD_M),
    );
    decks.push({
      cornersM: [
        at(a0, -barHalfWidth),
        at(a1, -barHalfWidth),
        at(a1, barHalfWidth),
        at(a0, barHalfWidth),
      ],
      topY,
      kind: "ford",
      color: tintLerp(
        FORD_DRY_SAND_RGB,
        FORD_WET_SAND_RGB,
        wetness,
        0.96 + fhash01(seed + 300 + s, 17) * 0.08,
      ),
      sourceCrossingId: crossing.id,
    });
  }
  // Nothing wet along the whole span → no visible river to ford here.
  if (decks.length === 0) return [];

  // Stepping stones: irregular sizes, drunk spacing, ~1 in 5 washed away —
  // mirrors the 2D painter's stone line. Side of the bar is a deterministic
  // coin flip (Ground carries no flow direction to call "upstream"). Stones
  // exist only in the wet zone — on dry bank they read as fence posts.
  const side = fhash01(seed, 41) < 0.5 ? -1 : 1;
  let alongM = -halfSpan + 0.6;
  let stoneIdx = 0;
  while (alongM < halfSpan - 0.6 && stoneIdx < FORD_STONE_MAX) {
    stoneIdx += 1;
    const step = FORD_STONE_STEP_M * (0.75 + fhash01(seed + stoneIdx, 7) * 0.8);
    if (fhash01(seed + stoneIdx, 6) >= 0.2) {
      const acrossM =
        side *
        (barHalfWidth +
          FORD_STONE_OFFSET_M +
          (fhash01(seed + stoneIdx, 9) - 0.5) * 1.2);
      const center = at(alongM, acrossM);
      const bedY = surfaceYAt(center.x, center.z);
      if (
        !isWaterAt(center.x, center.z) &&
        bedY > sharedChannelFloorY + FORD_WET_MARGIN_M
      ) {
        alongM += step;
        continue;
      }
      const radius = 0.2 + fhash01(seed + stoneIdx, 10) * 0.25;
      const rot = fhash01(seed + stoneIdx, 12) * Math.PI * 2;
      const cornersM = [0, 1, 2, 3, 4].map((k) => {
        const ang = rot + (k / 5) * Math.PI * 2;
        const r = radius * (0.75 + fhash01(seed + stoneIdx * 5 + k, 13) * 0.5);
        return {
          x: center.x + Math.cos(ang) * r,
          z: center.z + Math.sin(ang) * r,
        };
      });
      decks.push({
        cornersM,
        // Stones clear both their own bed and the visible surface, so their
        // tops remain legible while the lower body reads as submerged.
        topY: Math.max(
          bedY + 0.35 + fhash01(seed + stoneIdx, 14) * 0.2,
          (waterlineYAt(center.x, center.z) ?? sharedWaterlineY) +
            0.04 +
            fhash01(seed + stoneIdx, 14) * 0.1,
        ),
        kind: "fordStone",
        color: tintLerp(
          FORD_STONE_RGB,
          FORD_STONE_RGB,
          0,
          0.85 + fhash01(seed + stoneIdx, 15) * 0.3,
        ),
        sourceCrossingId: crossing.id,
      });
    }
    alongM += step;
  }

  return decks;
}

/**
 * Non-hostile atlas marker types (FMG `markers-generator`) that read as
 * discoverable off-map LANDMARKS, mapped to a `HiddenPlaceKind`. Hostile
 * marker types (brigands/pirates/dungeons/caves/…monsters/rifts/burials) are
 * intentionally absent — those already drive `generateGroundHostiles`, so a
 * dungeon/cave becomes a hostile spawn rather than a passive discovery site.
 *
 * This is the anchor that makes a revealed hidden place trace back to a real
 * worldmap fact (PV2): each site here BEGINS as a marker the atlas already
 * knows, not a per-window random point.
 */
/** Player-facing label per hidden-place kind (mirrors hiddenPlaces' KIND_NAME,
 * kept local to avoid a cross-module export just for marker-derived sites). */
const HIDDEN_KIND_NAME: Record<HiddenPlaceKind, string> = {
  ruin: "Ruins",
  cave: "Cave",
  shrine: "Shrine",
  camp: "Camp",
  grove: "Hidden Grove",
  wreck: "Wreck",
};

const MARKER_KIND_MAP: Record<string, HiddenPlaceKind> = {
  ruins: "ruin",
  statues: "ruin",
  battlefields: "ruin",
  libraries: "ruin",
  "sacred-mountains": "shrine",
  "sacred-forests": "grove",
  "sacred-pineries": "grove",
  "sacred-palm-groves": "grove",
  "hot-springs": "shrine",
  "water-sources": "grove",
  waterfalls: "grove",
  volcanoes: "cave",
  mines: "cave",
  portals: "shrine",
  lighthouses: "wreck",
  canoes: "wreck",
  inns: "camp",
  fairs: "camp",
  circuses: "camp",
  jousts: "camp",
  migration: "camp",
  // Forests campaign (T8b): forest POI markers (forestsPass) surface as
  // proximity discoveries through the existing kinds — no new machinery.
  "hunter-camp": "camp",
  "hermit-hollow": "camp",
  "forest-shrine": "shrine",
  "beast-den": "cave",
};

/**
 * Anchor hidden discovery sites to real atlas marker FACTS (PV2). Each
 * non-hostile region marker inside the local window (with a small margin)
 * becomes a `GroundHiddenSite` positioned at the marker's feet→meters spot,
 * so a place the player reveals by 3D proximity is a location the worldmap
 * actually carries — not a per-window random point.
 *
 * Deterministic: positions come straight from marker coords; the per-site
 * discovery radius is fixed. Returns at most one site per eligible marker,
 * preserving region marker order (itself deterministic from the seed path).
 */
function markerDerivedHiddenSites(
  markers: RegionMarker[] | undefined,
  local: LocalArtifact,
  discoveryRadiusFt: number,
): GroundHiddenSite[] {
  if (!markers?.length) return [];
  const { bounds } = local;
  const extentXM = bounds.width * FEET_TO_METERS;
  const extentZM = bounds.height * FEET_TO_METERS;
  // Accept markers a little outside the window so an off-screen-but-near
  // landmark still seeds a reachable discovery (matches the hostile margin).
  const MARGIN_M = 50;
  const out: GroundHiddenSite[] = [];
  let n = 0;
  for (const m of markers) {
    const kind = MARKER_KIND_MAP[m.type];
    if (!kind) continue; // hostile or non-discoverable marker — skip
    const xM = (m.x - bounds.x) * FEET_TO_METERS;
    const zM = (m.y - bounds.y) * FEET_TO_METERS;
    if (xM < -MARGIN_M || xM > extentXM + MARGIN_M) continue;
    if (zM < -MARGIN_M || zM > extentZM + MARGIN_M) continue;
    out.push({
      id: `wf-hidden-marker-${m.type}-${n++}`,
      kind,
      name: HIDDEN_KIND_NAME[kind],
      xM,
      zM,
      discoveryRadiusM: discoveryRadiusFt * FEET_TO_METERS,
    });
  }
  return out;
}

/**
 * Pure canopy resolution (forests Task 11): the window's legacy biome def +
 * named-forest kind → the `GroundWorld.canopy` payload, or null when the def
 * carries no canopyShade (open land, grassland, water). A def that shades
 * without naming a fog grade defaults to 'light'. Kept pure (defs passed in)
 * so it tests without the bridge atlas; production passes `BIOMES`.
 */
export function resolveCanopy(
  legacyBiomeId: string | undefined,
  forestKind: ForestKind | null,
  biomes: Record<
    string,
    {
      visibilityModifiers?: {
        fog?: "light" | "medium" | "heavy";
        canopyShade?: boolean;
      };
    }
  >,
): GroundCanopy | null {
  const vis = legacyBiomeId
    ? biomes[legacyBiomeId]?.visibilityModifiers
    : undefined;
  if (!vis?.canopyShade) return null;
  return { shade: true, fog: vis.fog ?? "light", forestKind };
}

/**
 * Latitude (degrees) of an anchor atlas cell, or `null` when the pack carries
 * no map coordinates. The bridge half of the snow-line seam (Task 10): it
 * reads the anchor cell's graph-y + the pack's `mapCoordinates` off the same
 * per-seed atlas cache the canopy seam uses, then defers the actual math to the
 * pure `latitudeAtGraphY` (unit-tested without the bridge).
 */
function anchorLatitudeDeg(seed: number, cellId: number): number | null {
  const atlas = getBridgeAtlas(seed);
  const p = atlas.pack.cells.p[cellId];
  if (!p) return null;
  return latitudeAtGraphY(p[1], atlas.graphHeight, atlas.mapCoordinates);
}

export interface MakeGroundWorldOptions {
  /** Detached fresh qualification only. The Local and ordinary physical
   * builders use the same prepared plot data. Never combine this with saved
   * people, goods, observed foundations, history or world edits. It is not an
   * observed source or permission to adopt a changed town into a campaign. */
  preparedHouseholdTown?: import('../town/preparedHouseholdTown').PreparedHouseholdTown;
  /** Explicit detached post-history qualification. The complete assembled
   * source and its original fresh census must agree; saved world inputs remain
   * refused. This supplies current people, never authorizes source admission. */
  freshCurrentHouseholdLife?: {use:'fresh-current-household-life-v1';state:import('../townsim/types').TownSimState};
  /** Exact base town facts used by this generation, before deltas/history.
   * Detached metadata travels beside GroundWorld: adding it to the physical
   * payload would invalidate existing resident source hashes without moving
   * a single wall. This callback grants no save or arrival authority. */
  onTownSource?: (source: import('../town/observedTownSource').TownSourceContent) => void;
  /** In-game hour 0–23: working adults stand at their work plot during
   * business hours (8–18), at home otherwise. Default noon. */
  hour?: number;
  /** Saved world deltas (B6/B7 plot edits) — replayed onto each town plan
   * before buildings/interiors/rosters derive from it, so the 3D village
   * reflects player edits. */
  deltas?: WorldDelta[];
  worldBusinesses?: Record<string, WorldBusiness>;
  generatedNpcs?: Record<string, RichNPC>;
  /** Sparse save-side building events, grouped by burg and canonical plot id. */
  buildingEventLogs?: BuildingEventLogsByBurg;
  buildingSources?: BuildingSourcesByBurg;
  /** Missing means the unchanged legacy placement recipe, including old saves. */
  propGenerationRevision?: PropGenerationRevision;
  propSources?: PropWindowSources;
  townLife?: TownLifeRegistry;
  /** Source-qualified staff room projection. Absent preserves the established
   * saved resident fingerprint. Live adoption must first admit a source
   * transition retaining accepted feet; this is not a clock or attendance flag. */
  staffOccupancyRevision?: 1;
  /** Explicit ancestry-aware age candidate. Omission reproduces historical
   * human-band rosters/stations exactly; this option never admits a source or
   * edits the campaign. Its changed bodies/routes need separate qualification. */
  residentAgePolicyRevision?: 1;
  /** Compatibility-only history projection. Revision 1 reproduces the old
   * endpoint trim so an exact saved source can be qualified before repair.
   * Omission uses corrected geometry; this input never admits a live source. */
  roofHistoryRevision?: import('./buildingHistoryParts').RoofHistoryProjectionRevision;
  day?: number;
  /**
   * Staged 3D world entry (Stage A): skip the WAVE-1 props pass so terrain +
   * town assemble as fast as possible. A world built this way has `props: []`
   * and is otherwise identical to a full build; the props are added afterward by
   * a separate `computeGroundProps` call (Stage B). Default false = full build.
   */
  skipProps?: boolean;
  /**
   * Atlas cell the window anchors on (worldGenCore's entry cell). Enables the
   * per-window canopy resolution (forests Task 11); omitted (tests, legacy
   * callers) → `canopy: null`, behavior unchanged.
   */
  anchorCellId?: number;
}

/**
 * The WAVE-1 props pass, factored out so it can run on its own (staged 3D entry
 * Stage B) OR inside `makeGroundWorld` (full build). Both routes call THIS, so
 * the staged props are byte-identical to the full-build props. Pure and
 * deterministic per world + window.
 */
export function computeGroundProps(
  world: GroundWorld,
  seed: number,
  region?: RegionArtifact,
  opts: MakeGroundWorldOptions = {},
): PropInstance[] {
  const revision = resolvePropGenerationRevision(opts.propGenerationRevision);
  if (revision === 2) {
    if (opts.anchorCellId === undefined) throw Error('Versioned props require their atlas cell address');
    const key = propWindowKey(world, seed, opts.anchorCellId);
    const source = opts.propSources?.[key];
    if (source !== undefined) {
      // Read established property before invoking any generator. Changed room
      // information cannot reroll a saved yard, even if fresh placement fails.
      const props = readPropWindowSource(world, seed, opts.anchorCellId, source);
      world.propSource = structuredClone(source);
      return replayExteriorPropRevisions(world, props, opts.buildingSources);
    }
  }
  const build = buildGroundPropsInstrumented(
    world,
    seed,
    region?.seedPath,
    opts.worldBusinesses,
    undefined,
    revision === 2,
  );
  // Instrumentation, not decoration. A surface gate that considered NOTHING is a
  // gate that never read the ground, and this line is how that shows up in the
  // running game instead of hiding behind props that all look level.
  const summary = groundPropsGateSummary();
  if (summary) console.info(summary);
  // Same numbers, machine-readable, for the live browser proof. Set on both the
  // window and the worker global, because a ground window builds in either.
  (globalThis as unknown as { __araliaPropGate?: unknown }).__araliaPropGate = {
    summary,
    considered: build.gateStats.total.considered,
    kept: build.gateStats.total.kept,
    rejected: build.gateStats.total.rejected,
    byReason: build.gateStats.total.byReason,
    byPass: build.gateStats.byPass,
    placementSurface: build.placementSurface,
    placement: build.placement
      ? {
          seated: build.placement.report.passedCount,
          total: build.placement.report.outcomes.length,
          unfixed: build.placement.failureLines.length,
          iterations: build.placement.report.totalIterations,
          failureLines: build.placement.failureLines.slice(0, 20),
        }
      : null,
  };
  // Accepted exterior corrections replay only after the original prop baseline
  // and terrain gates exist. A mismatch is explicit, never a fresh reroll.
  let props = build.props;
  if (revision === 2) {
    const probe = makeGroundWorldProbe(world);
    if (!probe) throw Error('Versioned props require a measured ground surface');
    const placement = placeFreshProps(world, props, probe);
    world.propSource = freezePropWindowSource(world, seed, opts.anchorCellId!, placement.props, placement.report);
    props = placement.props;
    // The nominal legacy gate above describes the original candidates. This
    // separate report describes actual-model clearance and support admission.
    (globalThis as unknown as { __araliaFreshPropPlacement?: unknown }).__araliaFreshPropPlacement = placement.report;
  }
  return replayExteriorPropRevisions(world, props, opts.buildingSources);
}

export function makeGroundWorld(
  local: LocalArtifact,
  seed: number,
  region?: RegionArtifact,
  opts: MakeGroundWorldOptions = {},
): GroundWorld {
  const preparing = opts.preparedHouseholdTown;
  const requestedLife=opts.freshCurrentHouseholdLife;
  let currentLife:ReturnType<typeof readFreshCurrentHouseholdLife>|undefined;
  if(requestedLife&&!preparing)throw Error('Fresh current life requires its complete household source.');
  if (preparing) {
    const saved = [opts.townLife,opts.buildingSources,opts.buildingEventLogs,opts.worldBusinesses,opts.generatedNpcs];
    if (preparing.kind !== 'fresh-household-town-v1' || preparing.content.worldSeed !== seed
      || saved.some(value => value && Object.keys(value).length > 0) || opts.deltas?.length)
      throw Error('Fresh household preparation cannot replace retained world state.');
    if (local.townPlan?.burgId !== preparing.content.burgId
      || residentSourceDigest(local.townPlan) !== residentSourceDigest(preparing.content.adapted.plan)
      || region?.townSites?.filter(t => t.burgId === preparing.content.burgId).length !== 1)
      throw Error('The fresh household Local and Ground sources disagree.');
    const hasCurrentPrograms=preparing.content.adapted.plan.plots.some(p=>p.currentHouseholdProgram!==undefined);
    if(hasCurrentPrograms||requestedLife){
      if(!requestedLife||requestedLife.use!=='fresh-current-household-life-v1')
        throw Error('A current household source requires its matching fresh life.');
      currentLife=readFreshCurrentHouseholdLife(preparing,requestedLife.state);
      if(opts.day!==undefined&&opts.day!==currentLife.state.lastSimDay
        ||opts.residentAgePolicyRevision!==undefined&&opts.residentAgePolicyRevision!==1)
        throw Error('The fresh current household clock or age policy differs.');
      const state=currentLife.state;
      // Reuse normal complete-population occupancy with a detached, checked
      // life projection. External saved-world inputs were refused above.
      opts={...opts,day:state.lastSimDay,residentAgePolicyRevision:1,
        townLife:{[state.burgId]:{canonicalPopulation:true,layoutRevision:state.layoutRevision,
          villagers:state.villagers,shops:state.shops,residentAgePolicyRevision:1}},
        buildingEventLogs:{[state.burgId]:state.buildingEvents??{}}};
    }
  }
  // Validate before building anything. Missing provenance keeps the established
  // height-node recipe; retained profiles explicitly preserve the older mask.
  const foundationGrid = terrainSourceFoundationGrid(region?.terrainSourceRevision);
  // The anchor cell's biome decides whether this window's `grass` ground is
  // open meadow or a forest FLOOR (leaf litter). Resolved here rather than in
  // the adapter because only the bridge knows the atlas; without an anchor
  // (tests, legacy paths) the adapter keeps its meadow-green default.
  const wd = localArtifactToWorldData(
    local,
    seed,
    opts.anchorCellId != null ? biomeIdForCell(seed, opts.anchorCellId) : undefined,
  );
  const townContent = groundTowns(
    local,
    region,
    opts.hour ?? 12,
    opts.deltas ?? [],
    seed,
    opts,
    wd.gridSize.cols,
    wd.gridSize.rows,
    currentLife?.base,
  );
  if (preparing && preparing.plans.some(plan => !townContent.buildings.some(building =>
    building.id === `wf-plot-${preparing.content.burgId}-${plan.plotId}` && building.blueprintSignature === plan.planSignature)))
    throw Error('The physical window did not build every prepared household.');
  dropInlandSeaAprons(
    townContent.planWaterBodies,
    local.terrain.elevationFt,
    wd.gridSize.cols,
    wd.gridSize.rows,
  );

  // Each makeGroundWorld call receives a freshly allocated height array from
  // localArtifactToWorldData. Flattening mutates only that per-call array, so
  // the LocalArtifact terrain and any future makeGroundWorld calls stay clean.
  // GG-593: the market square and the civic forecourts get a gentle pad first
  // (at most 5 degrees), so their stalls and pieces pass the prop surface gate
  // on a hillside. The building pads come after, so a hall or weigh house in a
  // square stands on the graded paving and every house keeps a level floor.
  // GG-614: the churchyards are graded right after the market square, so a
  // churchyard and its forecourt share one plane.
  // GG-613: then every pad edge that steps more than PAD_WALL_STEP_M gets a
  // retaining wall, and a street that meets such an edge a 1 in 8 ramp.
  const padInputs = townContent.planGradePads;
  const naturalHeights = wd.heights.slice();
  const padReceipts = gradePlazaTerrainPads(
    wd.heights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    GROUND_METERS_PER_CELL,
    padInputs,
  );
  const padEdges = retainPadEdges(
    wd.heights,
    naturalHeights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    GROUND_METERS_PER_CELL,
    padInputs,
    padReceipts,
    townContent.planStreets.map((s) => ({ points: s.points, widthM: s.widthM })),
  );
  const retainingWalls: GroundPolyline[] = padEdges.walls.map((w) => ({
    points: w.points,
    widthM: PAD_WALL_HALF_WIDTH_M * 2,
    wallTopY: w.topY,
    wallBaseY: w.baseY,
  }));
  flattenBuildingTerrainPads(
    wd.heights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    townContent.buildings,
    foundationGrid,
  );

  // Carve a shallow basin under each town water body (so the flat water surface
  // reads with a shoreline) and resolve each body's surfaceY + deck's topY from
  // the surrounding shore height. Building footprint cells are protected, so
  // waterfront plots keep their level pads (buildings win over water).
  // The region rivers, in ground meters. Read here (and reused below) so a
  // town river that runs along one takes that river's channel depth.
  const riverLines = region
    ? regionPolylinesToGround(region.rivers, local, "river")
    : [];
  carveTownWaterBasins(
    wd.heights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    townContent.planWaterBodies,
    townContent.planDecks,
    townContent.buildings,
    riverLines,
    region?.terrainSourceRevision === 5 ? townContent.planStreets : undefined,
  );

  const features: GroundFeature[] = local.features.map((f) => ({
    id: f.id,
    ...(f.ownerKey !== undefined ? { ownerKey: f.ownerKey } : {}),
    kind: f.kind,
    xM: (f.x - local.bounds.x) * FEET_TO_METERS,
    zM: (f.y - local.bounds.y) * FEET_TO_METERS,
    dens: f.dens,
  }));

  /* Town planting, appended after the wild features.
   *
   * Ids continue past the last wild feature rather than restarting, because
   * `buildGroundVegetation` hashes the id to decide who survives the town
   * margin, and two features sharing an id would be rolled as one plant.
   *
   * This runs even though the keep-out has just cleared the same ground, and
   * that ordering is the whole design: the wilderness is removed because it
   * grew there by accident, and the town's trees are put back because somebody
   * planted them.
   */
  const maxWildId = features.reduce((m, f) => (f.id > m ? f.id : m), 0);
  features.push(
    ...buildTownVegetation(
      townContent.townParcels,
      local.bounds.x,
      local.bounds.y,
      FEET_TO_METERS,
      seed,
      maxWildId + 1,
    ),
  );
  // GG-569: the trees of a sacred grove stand one by one where the town plan
  // put them. They reuse the `townTree` kind, so the same tree renderer draws
  // them and the town keep-out leaves them in place.
  let civicTreeId = features.reduce((m, f) => (f.id > m ? f.id : m), 0) + 1;
  for (const [fx, fy] of townContent.civicTrees) {
    features.push({
      id: civicTreeId++,
      kind: "townTree",
      xM: (fx - local.bounds.x) * FEET_TO_METERS,
      zM: (fy - local.bounds.y) * FEET_TO_METERS,
      dens: 0.9,
    });
  }

  const extentX = wd.gridSize.cols * GROUND_METERS_PER_CELL;
  const extentZ = wd.gridSize.rows * GROUND_METERS_PER_CELL;
  const centerX = extentX / 2;
  const centerZ = extentZ / 2;

  // Derive hostile spawns from region markers/zones (HOSTILE-1).
  // Pure, deterministic, seeded. Empty when the window has no hostile
  // context — peaceful tiles spawn nothing (hard rule: no fallback hostiles).
  const hostiles: GroundHostile[] = generateGroundHostiles(
    region?.markers,
    region?.zones,
    seed,
    local.bounds.x,
    local.bounds.y,
    local.bounds.width,
    local.bounds.height,
  );

  // SP4 discovery (PV2): hidden/discovery places should BE real off-map
  // locations of the world, not spatially-random per local. So we ANCHOR them
  // to atlas FACTS first — each non-hostile region marker inside this window
  // becomes a discovery site at the marker's real position (a ruin/shrine/cave
  // the worldmap already knows). Only if there aren't enough markers to reach
  // the target count do we TOP UP with the seeded `generateHiddenPlaces`
  // scatter, keeping the discovery loop populated where the map is sparse.
  // Both halves are deterministic; markers come first so a revealed site
  // traces to a worldmap fact, with seeded scatter only as filler.
  const HIDDEN_COUNT = 6;
  const HIDDEN_RADIUS_FT = 250;
  const hiddenSites: GroundHiddenSite[] = markerDerivedHiddenSites(
    region?.markers,
    local,
    HIDDEN_RADIUS_FT,
  ).slice(0, HIDDEN_COUNT);

  // Top up with seeded scatter only if markers didn't fill the quota.
  const topUpNeeded = HIDDEN_COUNT - hiddenSites.length;
  if (topUpNeeded > 0) {
    const boundsPoly: Pt[] = [
      [local.bounds.x, local.bounds.y],
      [local.bounds.x + local.bounds.width, local.bounds.y],
      [
        local.bounds.x + local.bounds.width,
        local.bounds.y + local.bounds.height,
      ],
      [local.bounds.x, local.bounds.y + local.bounds.height],
    ];
    const hiddenSeed = childSeedPath(
      rootSeedPath(seed),
      `hidden:${Math.round(local.bounds.x)}:${Math.round(local.bounds.y)}`,
    );
    const scattered = generateHiddenPlaces(boundsPoly, hiddenSeed, {
      count: topUpNeeded,
      discoveryRadius: HIDDEN_RADIUS_FT, // feet
    }).map((hp) => ({
      id: hp.id,
      kind: hp.kind,
      name: hp.name,
      xM: (hp.position[0] - local.bounds.x) * FEET_TO_METERS,
      zM: (hp.position[1] - local.bounds.y) * FEET_TO_METERS,
      discoveryRadiusM: hp.discoveryRadius * FEET_TO_METERS,
    }));
    hiddenSites.push(...scattered);
  }

  // Pillar 2 (Task 6): world-grown dungeon ENTRANCES inside this window. The
  // dungeon-flavored FMG markers that used to feed surface hostiles now surface
  // as sealed doors here (the seam fix — groundHostiles skips those types), and
  // temple/sewer/civ sites surface the same way. Pure clip-and-rebase over the
  // seed's cached site list; empty when no site falls in the window.
  const dungeonEntrances = dungeonEntrancesForWindow(seed, local);

  // Canopy atmosphere (forests Task 11): resolved ONCE per window from the
  // anchor cell. Both cell lookups ride the bridge's per-seed atlas cache the
  // caller already warmed by resolving this window; without an anchor cell
  // (tests, legacy paths) the canopy is null and nothing downstream changes.
  const canopy =
    opts.anchorCellId != null
      ? resolveCanopy(
          biomeIdForCell(seed, opts.anchorCellId),
          forestKindForCell(seed, opts.anchorCellId),
          BIOMES,
        )
      : null;

  // The window's TREE BIOME (grown-tree wave): the anchor cell's FMG biome
  // name, which is what `vegetation/treeEnvironment.ts` keys on. Same atlas
  // cell and same per-seed atlas cache the canopy resolve just used.
  //
  // A biome that grows no tree (Marine, Glacier) is left undefined rather than
  // substituted. Those are exactly the two profiles with `treeDensity: 0` in
  // generateLocal, so such a window has no trees for it to answer for.
  let treeBiome: string | undefined;
  if (opts.anchorCellId != null) {
    const atlas = getBridgeAtlas(seed);
    const index = (atlas.pack.cells as unknown as { biome?: ArrayLike<number> })
      .biome?.[opts.anchorCellId];
    const name = wfBiomeIndexToName(index);
    treeBiome = name != null && biomeGrowsTrees(name) ? name : undefined;
  }

  // Snow line (Task 10 MOUNTAINS, reworked 2026-07-21): resolved ONCE per
  // window from the anchor cell's atlas latitude (spec §5's 3-band table) as
  // ABSOLUTE local-elevation feet, then converted to this window's RELATIVE
  // encoded units — the adapter re-bases heights so the window's lowest point
  // sits at 0, and the old pack-h threshold compared against those re-based
  // heights could never fire (a window needed ~990 m of internal relief).
  // A window entirely below the snow line yields a threshold above 100 (no
  // snow); a summit window yields a low threshold (caps). Without an anchor
  // (tests/legacy) the old temperate pack-h baseline threads through unchanged.
  // Window floor in absolute local-elevation feet — the adapter's re-basing
  // datum. Shared by the snow-line conversion and the far shells.
  let baseElevFt = Infinity;
  {
    const elev = local.terrain.elevationFt;
    for (let i = 0; i < elev.length; i++) {
      if (elev[i] < baseElevFt) baseElevFt = elev[i];
    }
  }
  const anchorLat =
    opts.anchorCellId != null ? anchorLatitudeDeg(seed, opts.anchorCellId) : null;
  let snowLineH: number = SNOW_LINE_H;
  if (opts.anchorCellId != null) {
    const snowLineFt = resolveSnowLineFt(anchorLat);
    const heightDomainM =
      WORLD3D_CONFIG.MAX_TERRAIN_HEIGHT_M * WORLD3D_CONFIG.VERTICAL_EXAGGERATION;
    snowLineH =
      (((snowLineFt - baseElevFt) * FEET_TO_METERS) / heightDomainM) * 100;
  }

  // Convert the two Region networks first, then bind their crossing receipts
  // to exact Ground run indexes. Regional bridge decks and tactical crossings
  // now descend from this one relationship instead of matching visual overlap.
  // A region window gets far shells (built below), which retire the sampler's
  // edge falloff — waterlines and decks must share that convention.
  // `riverLines` (the region rivers in ground meters) were read above, before
  // the town basins.
  // One sheet per town river: the region ribbon draws a channel it runs along,
  // at the town's own falling surface (see bindTownRiversToRibbons).
  const townRiverSurfaceAt = bindTownRiversToRibbons(
    riverLines,
    townContent.planWaterBodies,
  );
  if (region?.terrainSourceRevision === 5 && townContent.planWaterBodies.length) {
    const { cols, rows } = wd.gridSize;
    const natural = (x: number,z: number) => heightToMeters(sampleEncodedHeight(naturalHeights,cols,rows,x,z));
    const bodies = townContent.planWaterBodies.map(body => ({
      body, reach: body.drawnByRiverRibbon ? boundRegionChannel(body, riverLines)?.river.widthM : undefined,
    }));
    for (const b of townContent.buildings) {
      // Reject remote bodies once per plot. Dry land behind a ridge does
      // not become waterfront merely because it lies below the river.
      const nearby = bodies.filter(({body,reach}) => {
        const radius = Math.hypot(b.wallWidthM,b.wallDepthM)/2 + 2*(reach ?? 0);
        return pointInPolygonXZ(b.xM,b.zM,body.pointsM) || body.pointsM.some((p,i,ring) =>
          segmentProjection(b.xM,b.zM,p,ring[(i+1)%ring.length]).distanceSq <= radius*radius);
      });
      if (!nearby.length) continue;
      const normalWater = (x: number,z: number) => {
        let highest = -Infinity;
        for (const {body,reach} of nearby) {
          const line = body.centerlineM;
          if (pointInPolygonXZ(x,z,body.pointsM)) {
            highest = Math.max(highest, line?.length ? centerlineSurfaceAtM(line,x,z) : body.surfaceY);
          } else if (line && reach) {
            let best = (reach*2)**2, level = -Infinity;
            for (let i=1;i<line.length;i++) {
              const a=line[i-1], c=line[i], {distanceSq,t}=segmentProjection(x,z,a,c);
              if (distanceSq >= best) continue;
              best=distanceSq;
              level=a.surfaceY+(c.surfaceY-a.surfaceY)*t;
              // A cellar can need sealing even on a dry bank. A low
              // ground-floor bearing needs an open path to normal water.
              if (natural(x,z) > level) continue;
              const n=Math.ceil(Math.sqrt(best)/GROUND_METERS_PER_CELL);
              for (let k=1;k<n;k++) {
                if (natural(x+(a.x+(c.x-a.x)*t-x)*k/n,z+(a.z+(c.z-a.z)*t-z)*k/n) > level) {
                  level=-Infinity;
                  break;
                }
              }
            }
            highest=Math.max(highest,level);
          }
        }
        return Number.isFinite(highest) ? highest : undefined;
      };
      const padY = heightToMeters(sampleEncodedHeight(wd.heights,cols,rows,b.xM,b.zM));
      const foundation = planWaterfrontFoundation(b,padY,natural,normalWater);
      if (!foundation) continue;
      b.waterfront = foundation;
      if (foundation.piles && !foundation.cellar) {
        for (const idx of buildingFootprintCells(cols,rows,b.cornersM,"height-sample")) {
          wd.heights[idx] = naturalHeights[idx];
        }
      }
    }
  }
  carveRiverBedsDownhill(
    riverLines,
    wd.heights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    townContent.buildings,
  );
  const regionRivers = computeGroundRiverWaterlines(
    riverLines,
    wd.heights,
    wd.gridSize.cols,
    wd.gridSize.rows,
    region == null,
    townRiverSurfaceAt,
  );
  const regionRoads = region
    ? regionPolylinesToGround(region.roads, local, "region-road", {
        crossings: region.crossings ?? [],
        biomeIds: wd.biomeIds,
        cols: wd.gridSize.cols,
        rows: wd.gridSize.rows,
      })
    : [];
  const roads = [...regionRoads, ...townContent.planStreets];
  const crossings = region
    ? regionCrossingsToGround(
        region.crossings ?? [],
        local,
        regionRoads,
        regionRivers,
      )
    : [];
  // A town bridge or dock over a ribbon-drawn channel clears the ribbon's water,
  // which is the one waterline there now; the town surface it was first set
  // from can stand up to 0.6 m lower (agora-257c, 2026-10-27).
  for (const deck of townContent.planDecks) {
    if (deck.cornersM.length < 3) continue;
    const cx = deck.cornersM.reduce((s, p) => s + p.x, 0) / deck.cornersM.length;
    const cz = deck.cornersM.reduce((s, p) => s + p.z, 0) / deck.cornersM.length;
    const waterline = riverWaterlineForRuns(regionRivers, cx, cz);
    if (waterline !== undefined) deck.topY = waterline + DECK_CLEARANCE_M;
    // A flat deck seated on the higher bank can leave a cliff at the other
    // end. Build the new crossing's ramps from the carved terrain, keeping
    // the same mesh for walking and rendering. Existing decks keep their fit.
    if (deck.bankConnectionBurgId !== undefined) {
      const proposal = proposeBridgeApproachProfile({
        cornersM: deck.cornersM, topY: deck.topY,
        sourceKey: `${local.seedPath}/burg:${deck.bankConnectionBurgId}/bank-connection`,
        sourceRevision: "1",
        heightAt: (x, z) => heightToMeters(sampleEncodedHeight(wd.heights, wd.gridSize.cols, wd.gridSize.rows, x, z)),
      });
      if (proposal.ok) {
        deck.approachProfile = proposal.profile;
        continue;
      }
    }
    fitTownDeckToBanks(deck, wd.heights, wd.gridSize.cols, wd.gridSize.rows, townContent.buildings);
  }
  const decks = [
    ...townContent.planDecks,
    ...regionalBridgeDecks(
      crossings,
      regionRivers,
      wd.heights,
      wd.gridSize.cols,
      wd.gridSize.rows,
      wd.biomeIds,
      region == null,
    ),
  ];
  raiseFordBars(decks, wd.heights, wd.gridSize.cols, wd.gridSize.rows);
  // THE GROUND RECORD (agora-257c, 2026-10-29, GG-533): the saved ground-shape
  // edits (holes, trenches, walls a spell or a tool cut) replay onto the
  // finished height grid, after every carve, in the order they were made. A
  // live edit runs the same cut on the same grid (groundRecord.ts editGround),
  // so a reload rebuilds the land the player left.
  const recordGrid = { cols: wd.gridSize.cols, rows: wd.gridSize.rows, heights: wd.heights };
  replayGroundShapes(recordGrid, opts.deltas ?? [], local.seedPath);

  // Far-distance shells (2026-07-21): the region ring + atlas horizon ring
  // that replace the visible world edge. Built only when a region exists (the
  // game entry paths always have one; minimal test fixtures keep the legacy
  // edge-falloff look). The horizon needs the atlas's regular grid heightmap;
  // a pack without one (crafted worlds) gets the region ring alone.
  let farShells: FarShells | undefined;
  if (region) {
    const atlas = getBridgeAtlas(seed);
    const grid = (atlas as unknown as {
      grid?: { cellsX?: number; cellsY?: number; cells?: { h?: ArrayLike<number> } };
    }).grid;
    const horizonSource =
      grid?.cells?.h != null && grid.cellsX && grid.cellsY
        ? {
            gridH: grid.cells.h,
            cellsX: grid.cellsX,
            cellsY: grid.cellsY,
            graphWidth: atlas.graphWidth,
            graphHeight: atlas.graphHeight,
            feetPerPixel: FEET_PER_FMG_PIXEL,
          }
        : null;
    farShells = buildFarShells(
      region,
      local,
      baseElevFt,
      anchorLat,
      wd.heights,
      wd.gridSize.cols,
      wd.gridSize.rows,
      horizonSource,
      windowMeanGroundColor(wd.biomeIds, wd.heights),
    );
  }

  const world: GroundWorld = {
    cols: wd.gridSize.cols,
    rows: wd.gridSize.rows,
    heights: wd.heights,
    // The record's facts as data, so they survive the world-gen worker's copy
    // (groundRecord.ts GroundHeightGrid; 2026-10-29, GG-533).
    artifactSeedPath: local.seedPath,
    groundShapes: [...groundShapesCutInto(recordGrid)],
    biomeIds: wd.biomeIds,
    extentMetersX: extentX,
    extentMetersZ: extentZ,
    features,
    props: [], // filled below once the world view is assembled
    hostiles,
    hiddenSites,
    dungeonEntrances,
    rivers: regionRivers,
    // Region routes + the town plan's own streets ride the same ribbon path.
    roads,
    crossings,
    walls: townContent.planWalls,
    ...(retainingWalls.length ? { retainingWalls } : {}),
    ...(padInputs.length ? { gradedPads: padInputs } : {}),
    waterBodies: townContent.planWaterBodies,
    waterRuns: waterRunsFromLevels(
      dropRoofedWater(
        resolveGroundWater(
          wd.gridSize.cols,
          wd.gridSize.rows,
          wd.heights,
          townContent.planWaterBodies,
          wd.biomeIds,
        ),
        townContent.buildings,
        wd.gridSize.cols,
        wd.gridSize.rows,
      ),
      wd.gridSize.cols,
      GROUND_METERS_PER_CELL,
    ),
    decks,
    gatehouses: townContent.planGatehouses,
    waterGates: townContent.planWaterGates,
    plazas: townContent.planPlazas,
    towns: townContent.towns,
    settlementDefenses: townContent.settlementDefenses,
    buildings: townContent.buildings,
    rosters: townContent.rosters,
    occupants: townContent.occupants,
    townPlans: townContent.townPlans,
    townKeepOuts: townContent.townKeepOuts,
    boundsFeet: { x: local.bounds.x, y: local.bounds.y },
    canopy,
    treeBiome,
    snowLineH,
    farShells,
  };

  for (const b of world.buildings) {
    if (b.waterfront) b.parts = b.parts.concat(waterfrontParts(b, (x,z) => groundSurfaceY(world,x,z)));
  }
  // Real entry treads connect the finished street grade to the existing floor.
  // The source foundations, doors and terrain remain intact. The common dry
  // support query refuses wet or unresolved ground rather than inventing a bridge.
  world.buildings = addBuildingEntryApproaches(
    world.buildings,
    (x, z) => groundSurfaceY(world, x, z),
    (x, z) => groundWaterMovementAt(world, { xM: x, zM: z, yM: groundSurfaceY(world, x, z) }, {}).mode === 'dry',
  );

  // WAVE-1 props: deterministic dressing (market stalls, dock crates, wilderness
  // cover) derived from the assembled world's own plots/decks/roads/biomes. Rooted
  // at the region's seed path when present so props share the town's identity.
  // Staged 3D entry: Stage A skips this so terrain + town appear fast; Stage B
  // fills props in via computeGroundProps (the SAME call), keeping them identical.
  world.props = opts.skipProps
    ? []
    : computeGroundProps(world, seed, region, opts);

  return world;
}

/**
 * Flatten building plots directly into the encoded terrain grid.
 *
 * Buildings, their interior parts, and occupant markers all ask the same
 * GroundWorld for surface height later in the loader. Leveling this one height
 * array keeps every consumer in agreement without adding building-specific
 * exceptions to the chunk sampler or renderer.
 */
function flattenBuildingTerrainPads(
  heights: number[],
  cols: number,
  rows: number,
  buildings: GroundWorld["buildings"],
  gridLocation: "cell-center" | "height-sample",
): void {
  // Pad heights are sampled from the original terrain before any plot changes.
  // This avoids construction order affecting nearby buildings.
  const originalHeights = heights.slice();
  const footprintPads = new Map<number, number>();
  const skirtPads = new Map<number, number[]>();

  // Sample every unmodified centroid first, then negotiate attached rows as a
  // group. Detached, courtyard, legacy, singleton, and overly steep groups
  // resolve to their exact historical sample.
  const rawPads = buildings.flatMap((building, order) => {
    if (building.cornersM.length < 3) return [];
    const centroid = {
      x:
        building.cornersM.reduce((sum, corner) => sum + corner.x, 0) /
        building.cornersM.length,
      z:
        building.cornersM.reduce((sum, corner) => sum + corner.z, 0) /
        building.cornersM.length,
    };
    return [
      {
        id: building.id,
        rawHeightEncoded: sampleEncodedHeight(
          originalHeights,
          cols,
          rows,
          centroid.x,
          centroid.z,
        ),
        order,
        blockKey: building.ensemble?.blockKey,
        ensembleKind: building.ensemble?.kind,
      },
    ];
  });
  const resolvedPads = resolveTerrainTerraces(rawPads);

  for (const building of buildings) {
    if (building.cornersM.length < 3) continue;

    // The pure resolver keeps the value in the terrain's encoded 0..100 domain.
    const resolved = resolvedPads.get(building.id);
    if (!resolved) continue;
    const padHeight = resolved.padHeightEncoded;
    building.terrainTerrace = resolved.terrace;
    const footprintIndexes = buildingFootprintCells(
      cols,
      rows,
      building.cornersM,
      gridLocation,
    );
    const footprintSet = new Set(footprintIndexes);

    // Current sources align soil to integer height nodes. Retained sources
    // preserve the original center-index mask and its saved terrain support.
    // Neither recipe changes the building datums or authored part geometry.
    for (const index of footprintIndexes) {
      footprintPads.set(index, padHeight);
    }

    // A one-cell ring around the plot is blended halfway toward the pad. The
    // ring softens the join to the natural slope without widening the actual
    // level building footprint.
    for (const index of footprintIndexes) {
      const col = index % cols;
      const row = Math.floor(index / cols);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const neighborCol = col + dx;
          const neighborRow = row + dz;
          if (
            neighborCol < 0 ||
            neighborCol >= cols ||
            neighborRow < 0 ||
            neighborRow >= rows
          )
            continue;
          const neighborIndex = neighborRow * cols + neighborCol;
          if (footprintSet.has(neighborIndex)) continue;
          const pads = skirtPads.get(neighborIndex) ?? [];
          pads.push(padHeight);
          skirtPads.set(neighborIndex, pads);
        }
      }
    }
  }

  // Footprints win over skirts so a neighboring building cannot slope another
  // building's interior. Overlapping skirt pads average their target height,
  // keeping the result deterministic if close plots share a transition cell.
  for (const [index, padHeight] of footprintPads) {
    heights[index] = padHeight;
  }
  for (const [index, padHeights] of skirtPads) {
    if (footprintPads.has(index)) continue;
    const averagePadHeight =
      padHeights.reduce((sum, height) => sum + height, 0) / padHeights.length;
    heights[index] =
      originalHeights[index] +
      (averagePadHeight - originalHeights[index]) * 0.5;
  }
}

/** Encoded-height drops (0..100 domain) that shape town water + its banks. */
// Water depths are authored in METERS. They used to be encoded-height units,
// which the ×VERTICAL_EXAGGERATION conversion multiplied by 18: a "shallow"
// 1.5-unit surface drop became 27 m and the 4-unit bed became a 72 m pit. Any
// town standing lower than 27 m then clamped its water to absolute sea level,
// which is what opened a 15 m chasm through burg Hajdured.
const WATER_SURFACE_DROP_M = 1.5; // water surface sits this far below its shore
const WATER_BED_DROP_M = 4; // carved bed sits this far below the water surface
const DECK_CLEARANCE_M = 0.4; // deck top stands this far above the water

/**
 * Walkable head clearance (meters) for the 2D combat-patch extractor (IN guard).
 * An interior part only blocks a floor tile if it intrudes BELOW this height — so
 * overhead parts (the door lintel at baseY 2.1, the ceiling slab near the shell
 * top, upper-floor slabs) clear a walker's head and never block the tile beneath
 * them. ~6.2 ft: above a tall figure, below a normal storey.
 */
const COMBAT_HEAD_CLEARANCE_M = 1.9;

/** Even-odd point-in-polygon on the X/Z plane (handles concave channels). */
function pointInPolygonXZ(
  px: number,
  pz: number,
  poly: Array<{ x: number; z: number }>,
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (
      a.z > pz !== b.z > pz &&
      px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Grid cell indices whose centers fall inside a (possibly concave) polygon. */
function polygonCellIndices(
  cols: number,
  rows: number,
  poly: Array<{ x: number; z: number }>,
): number[] {
  if (poly.length < 3) return [];
  const minCol = Math.max(
    0,
    Math.floor(Math.min(...poly.map((p) => p.x)) / GROUND_METERS_PER_CELL) - 1,
  );
  const maxCol = Math.min(
    cols - 1,
    Math.ceil(Math.max(...poly.map((p) => p.x)) / GROUND_METERS_PER_CELL) + 1,
  );
  const minRow = Math.max(
    0,
    Math.floor(Math.min(...poly.map((p) => p.z)) / GROUND_METERS_PER_CELL) - 1,
  );
  const maxRow = Math.min(
    rows - 1,
    Math.ceil(Math.max(...poly.map((p) => p.z)) / GROUND_METERS_PER_CELL) + 1,
  );
  const out: number[] = [];
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      const cxm = (col + 0.5) * GROUND_METERS_PER_CELL;
      const czm = (row + 0.5) * GROUND_METERS_PER_CELL;
      if (pointInPolygonXZ(cxm, czm, poly)) out.push(row * cols + col);
    }
  }
  return out;
}

/**
 * Cut each region river's bed so it never rises downstream inside the window.
 *
 * A river erodes its bed downhill. The beds it gets here do not: the town carve
 * cuts its reach down to the town water, and the region channel past the town
 * stays higher (on 17,4 a 2.1 m sill below the town). The waterline rule then
 * pooled the town water up over the sill and over its own bridges. Walking each
 * river source to mouth, every grid cell within the river's half width is cut
 * down to the lowest bed seen so far. Lower only; building pads stay; points
 * outside the window do not count (they read only the clamped edge).
 * agora-257c, 2026-10-27.
 */
export function carveRiverBedsDownhill(
  rivers: GroundPolyline[],
  heights: number[],
  cols: number,
  rows: number,
  buildings: GroundWorld["buildings"],
): void {
  const protectedCells = new Set<number>();
  for (const b of buildings) {
    if (b.cornersM.length < 3 || (b.waterfront?.piles && !b.waterfront.cellar)) continue;
    for (const idx of buildingFootprintCells(cols, rows, b.cornersM)) protectedCells.add(idx);
  }
  const extentX = cols * GROUND_METERS_PER_CELL;
  const extentZ = rows * GROUND_METERS_PER_CELL;
  for (const river of rivers) {
    if (river.sourceKind !== "river") continue;
    // ONE WATER (2026-10-30): a region river that carries its water cuts its
    // channel to grade first; the floor pass below then flattens only the
    // channel's bottom, so the banks keep their slope.
    const sections = river.widthAtM && river.slopeAt
      ? carveRiverChannelToGrade(river, heights, cols, rows, protectedCells)
      : null;
    let floorEnc = Number.POSITIVE_INFINITY;
    for (let i = 0; i < river.points.length; i += 1) {
      const p = river.points[i];
      if (p.x < 0 || p.z < 0 || p.x > extentX || p.z > extentZ) continue;
      // The drawn width (a town's channel inside a town), else the channel's
      // bottom, at least one cell either side so the bilinear read at the
      // centerline sees carved ground. Outside a town, `surfaceWidthM` holds
      // the river's own width (`bindTownRiversToRibbons`), which is not a
      // floor width when the channel is graded.
      const drawnM = river.surfaceWidthM?.[i];
      const townSetsWidth = drawnM != null && !(river.widthAtM && drawnM === river.widthAtM[i]);
      const halfM = Math.max(
        (townSetsWidth ? drawnM : sections ? sections[i].bottomWidthM : drawnM ?? river.widthM) / 2,
        GROUND_METERS_PER_CELL,
      );
      // GG-536: a river with a region grade flattens its bottom to the graded
      // bed at this point, which already never rises downstream. The running
      // lowest bed seen in THIS window would differ between two windows (a
      // seam step) and carried any deeper town pool on down the river.
      floorEnc = river.floodAtM && sections
        ? metersToHeight(river.floodAtM[i] - sections[i].depthM)
        : Math.min(floorEnc, sampleEncodedHeight(heights, cols, rows, p.x, p.z));
      // Cut the stretch from the previous point to this one, so a sill between
      // two sparse points cannot survive.
      const q = river.points[Math.max(0, i - 1)];
      const minC = Math.max(0, Math.floor((Math.min(p.x, q.x) - halfM) / GROUND_METERS_PER_CELL));
      const maxC = Math.min(cols - 1, Math.ceil((Math.max(p.x, q.x) + halfM) / GROUND_METERS_PER_CELL));
      const minR = Math.max(0, Math.floor((Math.min(p.z, q.z) - halfM) / GROUND_METERS_PER_CELL));
      const maxR = Math.min(rows - 1, Math.ceil((Math.max(p.z, q.z) + halfM) / GROUND_METERS_PER_CELL));
      for (let r = minR; r <= maxR; r += 1) {
        for (let c = minC; c <= maxC; c += 1) {
          const idx = r * cols + c;
          if (heights[idx] <= floorEnc || protectedCells.has(idx)) continue;
          const { distanceSq } = segmentProjection(
            c * GROUND_METERS_PER_CELL,
            r * GROUND_METERS_PER_CELL,
            q,
            p,
          );
          if (distanceSq <= halfM * halfM) heights[idx] = floorEnc;
        }
      }
    }
  }
}

/**
 * ONE WATER (agora-257c, 2026-10-30): cut a region river's channel to the
 * shape its water needs (`region/riverChannel.ts`). Remy: "the complexity
 * lies in the co-play between landscape and water quantity."
 *
 * - THE FLOOD LEVEL at each point is the lower bank (the ground one bank
 *   reach past the river's half width, before the cut), but it falls at
 *   least at the river's own grade from the point upstream of it. The bank
 *   rule alone left flat stretches, and the live river's free outflow edge
 *   drains a flat bed (the water runs off toward the edge's critical depth).
 * - THE BED is the flood level less the channel's depth, and it never rises
 *   downstream (nor falls slower than the grade).
 * - THE CUT: the bottom at the bed, then the banks rise at their repose angle
 *   to the flood level and on for one more channel depth, so a high bank
 *   meets the channel on a slope and not a wall. Lower only; building pads
 *   stay. Points outside the window do not count (they read only the clamped
 *   edge row).
 *
 * Returns each point's channel section; the floor pass and the waterline read
 * them. Each window grades its own reach from its first point inside: two
 * windows can disagree by the grade's start at their seam (GG-536).
 */
function carveRiverChannelToGrade(
  river: GroundPolyline,
  heights: number[],
  cols: number,
  rows: number,
  protectedCells: ReadonlySet<number>,
): RiverChannelSection[] {
  // The river's own width, in a town too: the town plan spans its bridges
  // for it (`townEngine` `waterWidth`). The town's 3D water body is capped
  // narrower (`TOWN_RIVER_MAX_HALF_WIDTH_FT`, 12 m), and a 12 m channel cannot
  // pass a 35 m river's normal flow (Sinzheim, 2026-10-30: 4.4 m of water in
  // a 3.8 m V); that cap is GG-538's to replace.
  const widthAt = river.widthAtM!;
  const slopeAt = river.slopeAt!;
  const pts = river.points;
  const sections = pts.map((_, i) => riverChannelSection(widthAt[i], slopeAt[i]));
  const extentX = cols * GROUND_METERS_PER_CELL;
  const extentZ = rows * GROUND_METERS_PER_CELL;
  const inside = pts.map((p) => p.x >= 0 && p.z >= 0 && p.x <= extentX && p.z <= extentZ);
  const surfaceM = (x: number, z: number): number =>
    heightToMeters(sampleEncodedHeight(heights, cols, rows, x, z));
  const bed = new Array<number>(pts.length).fill(Number.NaN);
  let prevFlood = Number.NaN;
  let prev = -1;
  for (let i = 0; i < pts.length; i += 1) {
    if (!inside[i]) continue;
    const p = pts[i];
    const before = pts[Math.max(0, i - 1)];
    const after = pts[Math.min(pts.length - 1, i + 1)];
    const len = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const nx = -(after.z - before.z) / len;
    const nz = (after.x - before.x) / len;
    // GG-536 (2026-11-01): a region river carries its flood level from the
    // grade along its FULL course, so every window cuts the same bed at a
    // shared point. That grade already falls downstream at the atlas grade,
    // so the per-window chain below (which started at each window's first
    // point and stepped at the seams) is only for lines without it.
    if (river.floodAtM) {
      bed[i] = river.floodAtM[i] - sections[i].depthM;
      prev = i;
      continue;
    }
    const reach = widthAt[i] / 2 + RIVER_BANK_REACH_M;
    let flood = Math.min(
      surfaceM(p.x + nx * reach, p.z + nz * reach),
      surfaceM(p.x - nx * reach, p.z - nz * reach),
    );
    let b = flood - sections[i].depthM;
    if (prev >= 0) {
      const fall = slopeAt[i] * Math.hypot(p.x - pts[prev].x, p.z - pts[prev].z);
      flood = Math.min(flood, prevFlood - fall);
      b = Math.min(flood - sections[i].depthM, bed[prev] - fall);
    }
    bed[i] = b;
    prevFlood = flood;
    prev = i;
  }
  for (let a = 0; a < pts.length - 1; a += 1) {
    const z = a + 1;
    if (!inside[a] || !inside[z]) continue;
    const p = pts[a];
    const q = pts[z];
    const reachOf = (s: RiverChannelSection) => s.topWidthM / 2 + s.depthM * s.run;
    const maxReach = Math.max(reachOf(sections[a]), reachOf(sections[z]));
    const minC = Math.max(0, Math.floor((Math.min(p.x, q.x) - maxReach) / GROUND_METERS_PER_CELL));
    const maxC = Math.min(cols - 1, Math.ceil((Math.max(p.x, q.x) + maxReach) / GROUND_METERS_PER_CELL));
    const minR = Math.max(0, Math.floor((Math.min(p.z, q.z) - maxReach) / GROUND_METERS_PER_CELL));
    const maxR = Math.min(rows - 1, Math.ceil((Math.max(p.z, q.z) + maxReach) / GROUND_METERS_PER_CELL));
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        const idx = r * cols + c;
        if (protectedCells.has(idx)) continue;
        const { distanceSq, t } = segmentProjection(c * GROUND_METERS_PER_CELL, r * GROUND_METERS_PER_CELL, p, q);
        const s = t < 0.5 ? sections[a] : sections[z];
        const d = Math.sqrt(distanceSq);
        if (d > reachOf(s)) continue;
        const bedHere = bed[a] + (bed[z] - bed[a]) * t;
        const target = metersToHeight(bedHere + Math.max(0, d - s.bottomWidthM / 2) / s.run);
        if (heights[idx] > target) heights[idx] = target;
      }
    }
  }
  return sections;
}

/**
 * Remove each town "sea" apron that has no sea under it.
 *
 * A coastal town's plan lays a flat sea apron along the coast it inherits
 * from the atlas. The window's own terrain decides where the sea is: the local
 * generator makes a cell sea when it lies below the atlas sea level
 * (`WATER_LEVEL`). On tiles 12,6, 17,4 and 22,9 no cell under any apron does,
 * yet the aprons carved basins 4 m deep and filled them: on 12,6 two inland
 * "seas" (the 4.7 m closed basin) striped through a grassland. An apron now
 * stays only when at least SEA_APRON_MIN_SHARE of its cells lie below sea
 * level; a river carved below sea level under one corner does not count.
 * Mutates `bodies`. agora-257c, 2026-10-27.
 */
export function dropInlandSeaAprons(
  bodies: GroundWaterBody[],
  elevationFt: ArrayLike<number>,
  cols: number,
  rows: number,
): void {
  const seaLevelFt = elevationCurveFt(WATER_LEVEL);
  for (let i = bodies.length - 1; i >= 0; i -= 1) {
    const body = bodies[i];
    if (body.kind !== "sea") continue;
    const cells = polygonCellIndices(cols, rows, body.pointsM);
    const sea = cells.filter((idx) => elevationFt[idx] < seaLevelFt).length;
    if (cells.length === 0 || sea < cells.length * SEA_APRON_MIN_SHARE) {
      bodies.splice(i, 1);
    }
  }
}

/** Least share of a sea apron's cells that must lie below sea level. */
const SEA_APRON_MIN_SHARE = 0.25;

/** A town dock keeps this share of its length, from its landward end. */
const DOCK_REACH_SHARE = 0.4;

/**
 * Seat a town bridge on its banks, and turn a town dock into a pier.
 *
 * Measured on tile 17,4 (agora-257c, 2026-10-28): every town deck spanned its
 * 12 to 15 m channel bank to bank, and its top (water + 0.4 m, about 1 m) lay
 * 0.3 to 2 m BELOW the ground at its ends. The bridges sat down in the channel
 * ("dead in the water", Remy) and the docks read as more bridges. Now:
 *   - a bridge's top is the higher of its two end grounds, and never less than
 *     its water clearance, so the street runs onto it without a step;
 *   - a dock keeps DOCK_REACH_SHARE of its length from the end nearest a
 *     building (its landward end), so it reaches out from one bank, and its top
 *     meets that bank.
 * The deck is a quad whose long axis crosses the channel. Mutates `deck`.
 */
function fitTownDeckToBanks(
  deck: GroundDeck,
  heights: number[],
  cols: number,
  rows: number,
  buildings: GroundWorld["buildings"],
): void {
  if (deck.cornersM.length !== 4 || (deck.kind !== "bridge" && deck.kind !== "dock")) return;
  const groundM = (p: { x: number; z: number }): number =>
    heightToMeters(sampleEncodedHeight(heights, cols, rows, p.x, p.z));
  const [a, b, c, d] = deck.cornersM;
  // Short edges are the deck's two ends; their midpoints sit on the banks.
  const ab = Math.hypot(b.x - a.x, b.z - a.z);
  const bc = Math.hypot(c.x - b.x, c.z - b.z);
  const ends: Array<[{ x: number; z: number }, { x: number; z: number }]> =
    ab < bc ? [[a, b], [c, d]] : [[b, c], [d, a]];
  const mid = (e: [{ x: number; z: number }, { x: number; z: number }]) => ({
    x: (e[0].x + e[1].x) / 2,
    z: (e[0].z + e[1].z) / 2,
  });
  const m0 = mid(ends[0]);
  const m1 = mid(ends[1]);
  if (deck.kind === "bridge") {
    deck.topY = Math.max(deck.topY, groundM(m0), groundM(m1));
    return;
  }
  // Dock: the landward end is the one nearer a building.
  const nearest = (p: { x: number; z: number }): number =>
    buildings.reduce((best, bd) => Math.min(best, Math.hypot(bd.xM - p.x, bd.zM - p.z)), Number.POSITIVE_INFINITY);
  const [land, sea] = nearest(m0) <= nearest(m1) ? [ends[0], ends[1]] : [ends[1], ends[0]];
  const t = DOCK_REACH_SHARE;
  const toward = (p: { x: number; z: number }, q: { x: number; z: number }) => ({
    x: p.x + (q.x - p.x) * t,
    z: p.z + (q.z - p.z) * t,
  });
  // The sea end's corners pair with the land end's corners on the same side.
  const reach0 = toward(land[0], sea[1]);
  const reach1 = toward(land[1], sea[0]);
  deck.cornersM = [land[0], land[1], reach1, reach0];
  deck.topY = Math.max(deck.topY, groundM(mid(land)));
}

/** A ford strip's crown stands this far over the gravel bar under it, meters. */
const FORD_BAR_COVER_M = 0.25;
/** A stepping stone's top stands this far over the bed under it, meters. */
const FORD_STONE_PROUD_M = 0.35;

/**
 * Raise the riverbed into a gravel bar under each ford strip and stone.
 *
 * A ford is a riffle: the bed rises and the water runs shallow over it. The
 * strips are set from the waterline, and since the waterline fills the channel
 * to its bank (agora-257c, 2026-10-27) a deep channel left them floating up to
 * 5 m over the real bed with nothing under them. The bed under each strip now
 * rises to just below its crown, and under each stone to below its top. Raise
 * only: a bar never cuts the ground. The waterline is already set, so the water
 * runs shallow over the bar.
 */
export function raiseFordBars(
  decks: GroundDeck[],
  heights: number[],
  cols: number,
  rows: number,
): void {
  const nearestCell = (x: number, z: number): number =>
    Math.max(0, Math.min(rows - 1, Math.round(z / GROUND_METERS_PER_CELL))) * cols +
    Math.max(0, Math.min(cols - 1, Math.round(x / GROUND_METERS_PER_CELL)));
  const raise = (idx: number, toM: number): void => {
    heights[idx] = Math.max(heights[idx], metersToHeight(toM));
  };
  // Strips first (at least 3.2 m wide, so their own cell centers cover them).
  for (const deck of decks) {
    if (deck.kind !== "ford" || deck.cornersM.length < 3) continue;
    const toM = deck.topY - FORD_BAR_COVER_M;
    for (const idx of polygonCellIndices(cols, rows, deck.cornersM)) raise(idx, toM);
  }
  // Then stones. A stone on the bar's shoulder rests ON the bar: its top
  // rises to stand FORD_STONE_PROUD_M over whatever ground is under it.
  for (const deck of decks) {
    if (deck.cornersM.length < 3) continue;
    if (deck.kind === "fordStone") {
      // The four cells the ground's bilinear read blends at the stone, so the
      // ground under the stone is the raised height, not a mix with the deep bed.
      const cx = deck.cornersM.reduce((s, p) => s + p.x, 0) / deck.cornersM.length;
      const cz = deck.cornersM.reduce((s, p) => s + p.z, 0) / deck.cornersM.length;
      const c0 = Math.floor(cx / GROUND_METERS_PER_CELL);
      const r0 = Math.floor(cz / GROUND_METERS_PER_CELL);
      for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        raise(
          nearestCell((c0 + dc) * GROUND_METERS_PER_CELL, (r0 + dr) * GROUND_METERS_PER_CELL),
          deck.topY - FORD_STONE_PROUD_M,
        );
      }
      const groundM = heightToMeters(sampleEncodedHeight(heights, cols, rows, cx, cz));
      deck.topY = Math.max(deck.topY, groundM + FORD_STONE_PROUD_M);
    }
  }
  // Two stones on a sloped bank share ground cells, so a later stone's raise
  // can lift the ground under an earlier one (one water, 2026-10-30: the
  // channel's banks now slope at repose, where the old floor was flat). Seat
  // every stone once more over the final ground.
  for (const deck of decks) {
    if (deck.kind !== "fordStone" || deck.cornersM.length < 3) continue;
    const cx = deck.cornersM.reduce((s, p) => s + p.x, 0) / deck.cornersM.length;
    const cz = deck.cornersM.reduce((s, p) => s + p.z, 0) / deck.cornersM.length;
    const groundM = heightToMeters(sampleEncodedHeight(heights, cols, rows, cx, cz));
    deck.topY = Math.max(deck.topY, groundM + FORD_STONE_PROUD_M);
  }
}

/**
 * Surface height of a town river at a point, meters: the point projects onto
 * the nearest centerline segment and the height is read between its two ends.
 * Same rule as `waterSurfaceYAt` in waterGeometry.ts, in ground meters.
 */
function centerlineSurfaceAtM(
  line: ReadonlyArray<{ x: number; z: number; surfaceY: number }>,
  x: number,
  z: number,
): number {
  if (line.length === 1) return line[0].surfaceY;
  let bestD2 = Number.POSITIVE_INFINITY;
  let bestY = line[0].surfaceY;
  for (let i = 0; i < line.length - 1; i += 1) {
    const a = line[i];
    const b = line[i + 1];
    const { distanceSq, t } = segmentProjection(x, z, a, b);
    if (distanceSq < bestD2) {
      bestD2 = distanceSq;
      bestY = a.surfaceY + (b.surfaceY - a.surfaceY) * t;
    }
  }
  return bestY;
}

/**
 * Carve a shallow basin under each town water body (so the flat surface reads
 * with a shoreline) and resolve every body's surfaceY + deck's topY from the
 * surrounding shore height. Mutates `heights` (lowering only) and the Y fields.
 */
function carveTownWaterBasins(
  heights: number[],
  cols: number,
  rows: number,
  waterBodies: GroundWaterBody[],
  decks: GroundDeck[],
  buildings: GroundWorld["buildings"],
  regionRivers: readonly GroundPolyline[] = [],
  valleyStreets?: readonly GroundPolyline[],
): void {
  // NOTE: this pass shapes the BED and places decks. It deliberately does not
  // decide where water is — the carved channel changes the terrain, and
  // `deriveHydrology` then reads that terrain to work out what fills with water.
  const original = heights.slice();
  const centroidOf = (pts: Array<{ x: number; z: number }>) => ({
    x: pts.reduce((s, p) => s + p.x, 0) / (pts.length || 1),
    z: pts.reduce((s, p) => s + p.z, 0) / (pts.length || 1),
  });

  // Building footprint cells are off-limits to carving — their level pads win,
  // so a waterfront plot never sinks into the carved channel beside it.
  const protectedCells = new Set<number>();
  for (const b of buildings) {
    if (b.cornersM.length < 3) continue;
    for (const idx of buildingFootprintCells(cols, rows, b.cornersM, valleyStreets ? "height-sample" : "cell-center"))
      protectedCells.add(idx);
  }

  const defaultSurfaceDropEnc = metersToHeight(WATER_SURFACE_DROP_M);
  const defaultBedDropEnc = metersToHeight(WATER_BED_DROP_M);
  // One centroid sample cannot describe a polygon that spans real relief — a
  // harbour apron reaches 40% of the town's width. Take the lowest sample
  // around the ring so the surface never floats above ground on the low side.
  const lowestShoreEnc = (pts: Array<{ x: number; z: number }>): number => {
    let lowest = sampleEncodedHeight(original, cols, rows, ...(() => {
      const c = centroidOf(pts);
      return [c.x, c.z] as const;
    })());
    for (const p of pts) {
      lowest = Math.min(lowest, sampleEncodedHeight(original, cols, rows, p.x, p.z));
    }
    return lowest;
  };

  for (const body of waterBodies) {
    if (body.pointsM.length < 3) continue;

    // TOWNS BUILD DOWN TO THE RIVER (2026-11-01). A town river that runs along
    // a region river is that river: its channel is as deep as the river's
    // flood depth (`riverChannelSection`, about 1.7 m for Fapolis's 22 m³/s),
    // not the fixed 1.5 m surface drop plus 4 m bed (5.5 m) that walled every
    // town river in. The never-rise-downstream floor then carried the 5.5 m
    // cut on past the town. The surface stands at half that depth. Town
    // streams with no region river keep the fixed drops.
    const binding = body.kind === "river" ? boundRegionChannel(body, regionRivers) : undefined;
    const regionDepthM = binding?.depthM;
    const river = binding?.river;
    if (valleyStreets && river?.floodAtM && river.widthAtM && river.slopeAt && body.centerlineM?.length) {
      // The Region already carved the valley. The middle of its channel
      // is bed, so treating it as shore and subtracting another depth cuts
      // a trench with square ends. Use normal flow on the same grade as
      // the regional channel. Its one detailed bed is cut below by
      // carveRiverBedsDownhill, still respecting foundations and crossings.
      const course = river.points.map((point, i) => {
        const width = river.widthAtM![i];
        const section = riverChannelSection(width, river.slopeAt![i]);
        const depth = riverFlowDepthM(section, riverNormalFlowM3s(width));
        return { ...point, surfaceY: river.floodAtM![i] - section.depthM + depth };
      });
      let level = Infinity;
      for (const p of body.centerlineM) {
        level = Math.min(level, centerlineSurfaceAtM(course, p.x, p.z));
        p.surfaceY = level;
      }
      body.surfaceY = level;
      gradeRiversideStreets(heights, cols, rows, valleyStreets, protectedCells, body, river.widthM);
      continue;
    }
    const surfaceDropEnc = regionDepthM != null
      ? metersToHeight(Math.min(WATER_SURFACE_DROP_M, regionDepthM / 2))
      : defaultSurfaceDropEnc;
    const bedDropEnc = regionDepthM != null
      ? metersToHeight(regionDepthM) - surfaceDropEnc
      : defaultBedDropEnc;

    if (body.kind === "sea") {
      // NOT zero. "Sea level is zero" holds in the world frame, but these
      // heights are the town artifact's LOCAL 0..100 grid, where one burg's
      // shore sits at ~16 m — pinning the apron to zero buried it 16 m under its
      // own beach (measured in-game: water quads at worldY 0 beneath terrain at
      // 16.4). Take the waterline from the shore edge the apron extends from,
      // never from its offshore corners, which sample ground far from the water.
      const shore = body.shoreEdgeM?.length ? body.shoreEdgeM : body.pointsM;
      let shoreEnc = Infinity;
      for (const p of shore) {
        shoreEnc = Math.min(shoreEnc, sampleEncodedHeight(original, cols, rows, p.x, p.z));
      }
      body.surfaceY = heightToMeters(Math.max(0, shoreEnc - surfaceDropEnc));
    } else if (body.kind === "river" && body.centerlineM?.length) {
      // A river descends. Resolve a height per centerline point from the land it
      // runs through, then force the series non-increasing downstream so the
      // surface can never flow uphill on an interpolation wobble.
      let ceiling = Infinity;
      for (const p of body.centerlineM) {
        const shoreEnc = sampleEncodedHeight(original, cols, rows, p.x, p.z);
        // THE WINDOW FLOOR IS NOT A LIMIT (agora-257c, 2026-10-28). The window's
        // lowest ground is encoded 0, and the surface and bed used to clamp to
        // it: on 17,4 the lower town reach got surface 0.5 m over a bed at 0,
        // a half-meter skin of water. An encoded height below 0 is an ordinary
        // number to heightToMeters and the mesh (the ground floor is -120 m),
        // so the water now stands WATER_SURFACE_DROP_M below its shore and the
        // bed WATER_BED_DROP_M below that, at the floor as everywhere else.
        ceiling = Math.min(ceiling, shoreEnc - surfaceDropEnc);
        p.surfaceY = heightToMeters(ceiling);
      }
      body.surfaceY = body.centerlineM.reduce((lo, p) => Math.min(lo, p.surfaceY), Infinity);
    } else {
      // Lake: one flat surface, at its OWN elevation rather than sea level.
      // No clamp at the window floor (see the river case above).
      body.surfaceY = heightToMeters(lowestShoreEnc(body.pointsM) - surfaceDropEnc);
    }

    // Carve the bed under the body so the surface reads with a shoreline. The
    // reference is the body's own resolved water height, not a re-sampled shore,
    // so bed and surface can never disagree.
    //
    // A river's bed descends with its surface. It used to take ONE bed from
    // `body.surfaceY`, which is the LOWEST centerline surface, so the whole town
    // reach was cut flat to the outlet's level: on tile 22,9 a 12 m wide slot
    // with 9-12 m walls under a surface that fell 7 m (agora-257c, 2026-10-27).
    // A river cell now takes the surface of the centerline point it projects to.
    const line = body.kind === "river" ? body.centerlineM : undefined;
    // The bed may go below the window floor (encoded 0): see the river case above.
    const flatBedEnc = metersToHeight(body.surfaceY) - bedDropEnc;
    const bedEncAt = (idx: number): number =>
      line?.length
        ? metersToHeight(
            centerlineSurfaceAtM(
              line,
              (idx % cols) * GROUND_METERS_PER_CELL,
              Math.floor(idx / cols) * GROUND_METERS_PER_CELL,
            ),
          ) - bedDropEnc
        : flatBedEnc;
    const carveCell = (idx: number): void => {
      if (protectedCells.has(idx)) return; // buildings win — keep their level pad
      heights[idx] = Math.min(heights[idx], bedEncAt(idx)); // lower only — never raise land
    };
    for (const idx of polygonCellIndices(cols, rows, body.pointsM)) carveCell(idx);

    // The channel ring is a plain left/right offset of the centerline with no
    // END CAPS, so the first and last centerline points sit exactly ON the ring
    // boundary and point-in-polygon leaves their cells uncarved — the river tail
    // keeps a lip of land standing above its own surface.
    //
    // Stamping only the containing cell is not enough: height is read back with
    // BILINEAR interpolation, so an uncarved neighbor drags the sampled surface
    // above the water again. Carve the 3x3 block around each centerline cell to
    // give the interpolation carved ground on every side.
    if (body.centerlineM) {
      for (const p of body.centerlineM) {
        const cx = Math.floor(p.x / GROUND_METERS_PER_CELL);
        const cy = Math.floor(p.z / GROUND_METERS_PER_CELL);
        for (let dy = -1; dy <= 1; dy++) {
          const yy = cy + dy;
          if (yy < 0 || yy >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = cx + dx;
            if (xx < 0 || xx >= cols) continue;
            carveCell(yy * cols + xx);
          }
        }
      }
    }
  }

  // A deck spans water, so it must clear the water it spans rather than a shore
  // sample that can disagree with the resolved water height.
  for (const deck of decks) {
    if (deck.cornersM.length < 3) continue;
    const c = centroidOf(deck.cornersM);
    // A river's `surfaceY` is its LOWEST point, so a bridge upstream took the
    // outlet's height and sat under its own water (on 22,9 the surface falls
    // 7 m through the town). Read the river's surface at the deck instead.
    let nearest: { d2: number; y: number } | null = null;
    for (const body of waterBodies) {
      const line = body.kind === "river" ? body.centerlineM : undefined;
      const y = line?.length ? centerlineSurfaceAtM(line, c.x, c.z) : body.surfaceY;
      for (const p of body.pointsM) {
        const d2 = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
        if (!nearest || d2 < nearest.d2) nearest = { d2, y };
      }
    }
    const waterY = nearest
      ? nearest.y
      : heightToMeters(
          Math.max(0, sampleEncodedHeight(original, cols, rows, c.x, c.z) - defaultSurfaceDropEnc),
        );
    deck.topY = waterY + DECK_CLEARANCE_M;
  }
}

/** Give a riverside street a dry roadbed at normal flow. Only fill low
 * spots under the paving and taper the shoulders down at 1 in 4. A flood
 * can still cover it. The bridge crosses the unfilled channel, and the
 * street cannot move a foundation or raise the rest of the floodplain. */
function gradeRiversideStreets(
  heights: number[], cols: number, rows: number, streets: readonly GroundPolyline[],
  foundations: ReadonlySet<number>, body: GroundWaterBody, widthM: number,
): void {
  const line = body.centerlineM!;
  const step = GROUND_METERS_PER_CELL;
  const clearanceM = 0.35;
  const shoulderM = 4;
  for (const street of streets) {
    const half = street.widthM / 2;
    const reach = half + shoulderM;
    for (let i = 1; i < street.points.length; i++) {
      const a = street.points[i - 1], b = street.points[i];
      const minC = Math.max(0, Math.ceil((Math.min(a.x, b.x) - reach) / step));
      const maxC = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + reach) / step));
      const minR = Math.max(0, Math.ceil((Math.min(a.z, b.z) - reach) / step));
      const maxR = Math.min(rows - 1, Math.floor((Math.max(a.z, b.z) + reach) / step));
      for (let r = minR; r <= maxR; r++) for (let c = minC; c <= maxC; c++) {
        const idx = r * cols + c;
        if (foundations.has(idx)) continue;
        const x = c * step, z = r * step;
        const distance = Math.sqrt(segmentProjection(x, z, a, b).distanceSq);
        if (distance > reach || pointInPolygonXZ(x, z, body.pointsM)) continue;
        // Limit the influence to this river valley, including its side slopes.
        if (!line.some((p, j) => j > 0 &&
          segmentProjection(x, z, line[j-1], p).distanceSq < (2 * widthM) ** 2)) continue;
        const target = centerlineSurfaceAtM(line, x, z) + clearanceM - Math.max(0, distance - half) / 4;
        heights[idx] = Math.max(heights[idx], metersToHeight(target));
      }
    }
  }
}

/**
 * The region river a town river runs along and its flood depth in meters, or
 * undefined for a town stream with no region river. A town river is bound by
 * the same rule as `bindTownRiversToRibbons`: nine tenths of its centerline
 * lie within 3 m of the region river's line. The depth is the river's
 * channel section (`riverChannelSection`) at the region point nearest the
 * town river's middle.
 */
function boundRegionChannel(body: GroundWaterBody, rivers: readonly GroundPolyline[]): { river: GroundPolyline; depthM: number } | undefined {
  const line = body.centerlineM;
  if (!line?.length) return undefined;
  const ON_RIVER_M = 3;
  for (const r of rivers) {
    if (r.sourceKind !== "river" || r.points.length < 2 || !r.widthAtM || !r.slopeAt) continue;
    let on = 0;
    for (const p of line) {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 1; i < r.points.length; i += 1) {
        best = Math.min(best, segmentProjection(p.x, p.z, r.points[i - 1], r.points[i]).distanceSq);
      }
      if (best <= ON_RIVER_M * ON_RIVER_M) on += 1;
    }
    if (on < line.length * 0.9) continue;
    const mid = line[Math.floor(line.length / 2)];
    let nearest = 0;
    let nearestSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < r.points.length; i += 1) {
      const dSq = (r.points[i].x - mid.x) ** 2 + (r.points[i].z - mid.z) ** 2;
      if (dSq < nearestSq) { nearestSq = dSq; nearest = i; }
    }
    return { river: r, depthM: riverChannelSection(r.widthAtM[nearest], r.slopeAt[nearest]).depthM };
  }
  return undefined;
}

/**
 * Split a closed wall ring (open vertex list, in ground meters) into OPEN runs
 * that skip a span of each gate's own radius `gapHalfM` around the gate point.
 * Gates are both river water-gates (TG7 — the river passes through an arch gap
 * instead of clipping solid stone) and road gatehouses (streets enter through
 * an opening instead of dead-ending into the rampart). The ring is densified so
 * a gate landing mid-segment (the common case — the ring is a sparse scaled
 * footprint) still carves a clean gap. The source policy selects whether an
 * ungated closing seam stays joined; old sources retain their original runs.
 */
function splitWallRingAtGates(
  ring: Array<{ x: number; z: number }>,
  gates: Array<{ x: number; z: number; gapHalfM: number }>,
  policy: WallRunPolicy = 'legacy-v1',
): Array<Array<{ x: number; z: number }>> {
  // One tested implementation retains the original traversal as an explicit
  // policy. Only a source carrying the new policy may join the unwanted seam.
  return wallGateRuns(ring, gates, policy);
}

/** Yaw of the wall at the ring point nearest to `p` (segment direction). */
function wallTangentAt(
  ring: Array<{ x: number; z: number }>,
  p: { x: number; z: number },
): number {
  let best = 0,
    bestD = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    const mx = (a.x + b.x) / 2,
      mz = (a.z + b.z) / 2;
    const d = (mx - p.x) ** 2 + (mz - p.z) ** 2;
    if (d < bestD) {
      bestD = d;
      best = Math.atan2(b.z - a.z, b.x - a.x);
    }
  }
  return best;
}

/** True when the closed ring passes within `r` meters of point `p`. */
function ringPassesWithin(
  ring: Array<{ x: number; z: number }>,
  p: { x: number; z: number },
  r: number,
): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x,
      dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
    if (Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z) <= r) return true;
  }
  return false;
}

/**
 * The bailey curtain walls of a town plan's civic grounds (GG-569), in
 * window meters: each ring, and a gate at each gatehouse the plan placed.
 * The gate opening is half the gatehouse's long side, at least 3 m.
 */
function civicBaileyRings(
  plan: TownPlan,
  boundsXFt: number,
  boundsYFt: number,
): Array<{
  ringM: Array<{ x: number; z: number }>;
  gatesM: Array<{ x: number; z: number; gapHalfM: number }>;
}> {
  const out: ReturnType<typeof civicBaileyRings> = [];
  for (const g of plan.civicGrounds ?? []) {
    const wall = g.features.find((f) => f.kind === "curtain-wall");
    if (!wall || wall.polygon.length < 3) continue;
    const ringM = wall.polygon.map(([fx, fy]) => ({
      x: (fx - boundsXFt) * FEET_TO_METERS,
      z: (fy - boundsYFt) * FEET_TO_METERS,
    }));
    const gatesM = g.features
      .filter((f) => f.kind === "gatehouse" && f.polygon.length >= 3)
      .map((f) => {
        const n = f.polygon.length;
        let longest = 0;
        for (let i = 0; i < n; i++) {
          const [ax, ay] = f.polygon[i],
            [bx, by] = f.polygon[(i + 1) % n];
          longest = Math.max(longest, Math.hypot(bx - ax, by - ay));
        }
        return {
          x: (f.polygon.reduce((s, p) => s + p[0], 0) / n - boundsXFt) * FEET_TO_METERS,
          z: (f.polygon.reduce((s, p) => s + p[1], 0) / n - boundsYFt) * FEET_TO_METERS,
          gapHalfM: Math.max(3, (longest / 2) * FEET_TO_METERS),
        };
      });
    out.push({ ringM, gatesM });
  }
  return out;
}

function buildingFootprintCells(
  cols: number,
  rows: number,
  corners: Array<{ x: number; z: number }>,
  gridLocation: "cell-center" | "height-sample" = "cell-center",
): number[] {
  // Water and other cell-coverage callers retain their existing center test.
  // Pad construction opts into the node locations used by both the continuous
  // height query and rendered chunks; this is not a wider collision allowance.
  const offset = gridLocation === "height-sample" ? 0 : 0.5;
  // The bounds trim the scan to the plot's neighborhood; the quad test below
  // remains the source of truth for rotated or skewed footprints.
  const minCol = Math.max(
    0,
    Math.floor(
      Math.min(...corners.map((corner) => corner.x)) / GROUND_METERS_PER_CELL,
    ) - 1,
  );
  const maxCol = Math.min(
    cols - 1,
    Math.ceil(
      Math.max(...corners.map((corner) => corner.x)) / GROUND_METERS_PER_CELL,
    ) + 1,
  );
  const minRow = Math.max(
    0,
    Math.floor(
      Math.min(...corners.map((corner) => corner.z)) / GROUND_METERS_PER_CELL,
    ) - 1,
  );
  const maxRow = Math.min(
    rows - 1,
    Math.ceil(
      Math.max(...corners.map((corner) => corner.z)) / GROUND_METERS_PER_CELL,
    ) + 1,
  );
  const indexes: number[] = [];

  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      const center = {
        x: (col + offset) * GROUND_METERS_PER_CELL,
        z: (row + offset) * GROUND_METERS_PER_CELL,
      };
      if (pointInsideConvexQuad(center, corners))
        indexes.push(row * cols + col);
    }
  }

  return indexes;
}

function pointInsideConvexQuad(
  point: { x: number; z: number },
  corners: Array<{ x: number; z: number }>,
): boolean {
  // Generated plot corners form convex quads. A point inside the plot stays on
  // the same side of every directed edge.
  let sign = 0;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const cross = (b.x - a.x) * (point.z - a.z) - (b.z - a.z) * (point.x - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    const nextSign = Math.sign(cross);
    if (sign !== 0 && nextSign !== sign) return false;
    sign = nextSign;
  }
  return true;
}

function sampleEncodedHeight(
  heights: number[],
  cols: number,
  rows: number,
  wxM: number,
  wzM: number,
): number {
  // This mirrors groundSurfaceY's encoded-grid interpolation but intentionally
  // stops before heightToMeters because terrain pads are stored in 0..100.
  const clampX = (v: number) => Math.max(0, Math.min(cols - 1, v));
  const clampY = (v: number) => Math.max(0, Math.min(rows - 1, v));
  const gx = clampX(wxM / GROUND_METERS_PER_CELL);
  const gy = clampY(wzM / GROUND_METERS_PER_CELL);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = clampX(x0 + 1);
  const y1 = clampY(y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const h = (xx: number, yy: number) => heights[yy * cols + xx] ?? 0;
  const top = h(x0, y0) * (1 - fx) + h(x1, y0) * fx;
  const bottom = h(x0, y1) * (1 - fx) + h(x1, y1) * fx;
  return top * (1 - fy) + bottom * fy;
}

/**
 * Project a parametric BodyPlan (feet, BODY-1) into the renderer's OccupantBody
 * (meters + hex). Torso box depth derives from the chest girth treated as a
 * circumference (girth / π), so a stockier build reads as a deeper figure.
 */
function bodyPlanToOccupantBody(plan: BodyPlan): OccupantBody {
  const p = plan.proportions;
  return {
    heightM: p.height * FEET_TO_METERS,
    shoulderWidthM: p.shoulderWidth * FEET_TO_METERS,
    depthM: (p.torsoGirth / Math.PI) * FEET_TO_METERS,
    headSizeM: p.headSize * FEET_TO_METERS,
    skinToneHex: plan.skinToneHex,
    clothingHex: plan.clothingPrimaryHex,
  };
}

/**
 * The canonical artifact town (plots + streets + walls) for a burg's
 * RegionTownSite — the SINGLE place the live pipeline derives a town's plot IDs.
 *
 * Generated once in the normalized frame (`getCanonicalTownPlan`, shared with
 * the 2D map drill), then scaled by population and placed at the burg's region
 * envelope. `groundTowns` (geometry + roster) AND `World3DWrapper`
 * (business/NPC pre-registration) both call THIS, so the plot IDs they key off
 * (`biz_burg_<id>_plot_<plotId>`) always refer to the same buildings — the
 * earlier divergence (registration ran the retired rect generator while the
 * renderer ran the canonical one) produced mismatched IDs and unbound shops.
 */
export function canonicalArtifactTownForSite(
  worldSeed: number,
  site: RegionTownSite,
  layoutRevision: TownLayoutRevision = CURRENT_TOWN_LAYOUT_REVISION,
  options: Parameters<typeof canonicalArtifactTownForSiteFromAtlas>[4] = {},
): AdaptedTownPlan & { family: StyleFamily } {
  // Keep the historical public wrapper for registration and tests, but make
  // the Atlas-accepting town module the one implementation. Native Local
  // generation can now call that same implementation with its retained Atlas.
  return canonicalArtifactTownForSiteFromAtlas(
    getBridgeAtlas(worldSeed),
    worldSeed,
    site,
    layoutRevision,
    options,
  );
}

/**
 * Town water bodies (filled surfaces) + dock/bridge deck quads for a site, in
 * ground meters. Derived from the SAME canonical plan + inherited water that
 * seated the 2D docks/bridges, transformed with the SAME placement as the town —
 * so the rendered water sits exactly under the piers. Surface/top Y are filled
 * later by the terrain-carve pass (heights aren't known here).
 */
export function canonicalTownWaterAndDecks(
  worldSeed: number,
  site: RegionTownSite,
  bounds: { x: number; y: number },
  layoutRevision: TownLayoutRevision = CURRENT_TOWN_LAYOUT_REVISION,
  observedTownSource?: unknown,
): {
  waterBodies: GroundWaterBody[];
  decks: GroundDeck[];
  plazas: Array<{ pointsM: Array<{ x: number; z: number }> }>;
  /** GG-614: every pad to grade, in grading order: the market square, then
   * each churchyard's whole grounds (graded, left as grass), then the other
   * civic paving. A pad keeps the nodes an earlier pad graded, so a
   * churchyard and its forecourt share one plane. */
  gradePads: Array<{ pointsM: Array<{ x: number; z: number }>; maxGradeDeg?: number }>;
} {
  if(observedTownSource!==undefined)canonicalArtifactTownForSite(worldSeed,site,layoutRevision,{observedTownSource});
  const townAtlas = getBridgeAtlas(worldSeed);
  const enginePlan = getCanonicalTownPlan(townAtlas, worldSeed, site.burgId, layoutRevision,observedTownSource);
  const spanFt = townSpanFtForBurg(townAtlas, site.burgId);
  const placeScale = spanFt / CANON_TOWN_SPAN;
  const placeDx = site.envelope.x + site.envelope.width / 2;
  const placeDy = site.envelope.y + site.envelope.height / 2;
  const feetPlan = transformTownPlan(enginePlan, placeScale, placeDx, placeDy);

  const toM = (fx: number, fy: number) => ({
    x: (fx - bounds.x) * FEET_TO_METERS,
    z: (fy - bounds.y) * FEET_TO_METERS,
  });
  const toFeet = (line: Array<[number, number]>): Array<[number, number]> =>
    line.map(([x, y]) => [x * placeScale + placeDx, y * placeScale + placeDy]);

  // Footprint centroid (feet) → the inland reference for outward apron direction.
  const fp = feetPlan.footprint;
  const centroid: [number, number] = [
    fp.reduce((s, p) => s + p[0], 0) / (fp.length || 1),
    fp.reduce((s, p) => s + p[1], 0) / (fp.length || 1),
  ];

  const wf = getCanonicalTownWaterFeatures(townAtlas, site.burgId, worldSeed);
  const bodiesFt = buildTownWaterBodies({
    rivers: wf.rivers.map(toFeet),
    coast: wf.coast.map(toFeet),
    centroid,
    // 3% of the town's span PER SIDE scales with the settlement, so a large
    // burg got a 50 m river through its middle — the slabs Remy circled. A
    // river's width has nothing to do with how big the town beside it is, so
    // the share is capped at a river-sized channel.
    channelHalfWidth: Math.min(spanFt * 0.03, TOWN_RIVER_MAX_HALF_WIDTH_FT),
    apronDepth: spanFt * 0.4,
  });
  // Heights stay 0 here; carveTownWaterBasins resolves them from the shore.
  const waterBodies: GroundWaterBody[] = bodiesFt.map((body) => ({
    pointsM: body.points.map(([fx, fy]) => toM(fx, fy)),
    kind: body.kind,
    surfaceY: 0,
    ...(body.kind === "river" && body.centerline
      ? {
          centerlineM: body.centerline.map(([fx, fy]) => {
            const m = toM(fx, fy);
            return { x: m.x, z: m.z, surfaceY: 0 };
          }),
        }
      : {}),
    ...(body.shoreEdge
      ? { shoreEdgeM: body.shoreEdge.map(([fx, fy]) => toM(fx, fy)) }
      : {}),
  }));

  // The burg's architecture family (same resolution as canonicalArtifactTownForSite)
  // supplies the deck detailing — pilings/railings/arch — for docks AND bridges;
  // the renderer decides what applies per kind.
  const family = styleFamilyForCultureType(
    getBurgCultureType(worldSeed, site.burgId),
  );
  const decks: GroundDeck[] = [];
  // The market square's own polygon (agora-257c, 2026-10-28): only its ring of
  // plaza-tier streets reached the bake, so the square's middle was bare floor.
  const plazas: Array<{ pointsM: Array<{ x: number; z: number }> }> = [];
  let marketPads = 0;
  for (const c of feetPlan.civic) {
    if (c.kind === "plaza" && c.polygon.length >= 3) {
      plazas.push({ pointsM: c.polygon.map(([fx, fy]) => toM(fx, fy)) });
      marketPads++;
      continue;
    }
    if (c.kind !== "dock" && c.kind !== "bridge") continue;
    // Preserve the civic kind end-to-end (TG5) — it tints the deck downstream.
    decks.push({
      cornersM: c.polygon.map(([fx, fy]) => toM(fx, fy)),
      topY: 0,
      kind: c.kind,
      ...(c.bankConnection ? { bankConnectionBurgId: site.burgId } : {}),
      detail: family.deckDetail,
    });
  }
  // CIVIC GROUNDS IN 3D (GG-569). The paved parts of a temple's, keep's or
  // citadel's grounds (its forecourt, a cloister walk, a hall yard, the
  // passage through a gatehouse) are flagstone the way the market square is,
  // and a sacred pool is a small lake the water carve gives a bed. They come
  // after the market, so the market stays the first plaza.
  for (const g of feetPlan.civicGrounds ?? []) {
    if (g.forecourt.length >= 3) plazas.push({ pointsM: g.forecourt.map(([fx, fy]) => toM(fx, fy)) });
    for (const f of g.features) {
      if (f.polygon.length < 3) continue;
      if (f.kind === "cloister-walk" || f.kind === "yard" || f.kind === "gatehouse") {
        plazas.push({ pointsM: f.polygon.map(([fx, fy]) => toM(fx, fy)) });
      } else if (f.kind === "pool") {
        waterBodies.push({ pointsM: f.polygon.map(([fx, fy]) => toM(fx, fy)), kind: "lake", surfaceY: 0 });
      }
    }
  }
  // GG-614: a churchyard's grounds are graded as one gentle pad (left as
  // grass), so its graves stand. It is graded before the forecourt: graded
  // apart, the two planes met in a step that ran through a row of graves.
  const churchyards: Array<{ pointsM: Array<{ x: number; z: number }>; maxGradeDeg: number }> = [];
  for (const g of feetPlan.civicGrounds ?? []) {
    if (g.setPiece === "churchyard" && g.grounds.length >= 3) {
      churchyards.push({ pointsM: g.grounds.map(([fx, fy]) => toM(fx, fy)), maxGradeDeg: CHURCHYARD_MAX_GRADE_DEG });
    }
  }
  const gradePads = [...plazas.slice(0, marketPads), ...churchyards, ...plazas.slice(marketPads)];
  return { waterBodies, decks, plazas, gradePads };
}

/**
 * Town content for the ground window: the site marker (label + keep box),
 * and — the C3 payoff — the town's GENERATED plan: streets become road
 * ribbons, plots become building boxes. Deterministic via the region's
 * seed path, so the 3D town matches the 2D town plan exactly.
 */
function groundTowns(
  local: LocalArtifact,
  region: RegionArtifact | undefined,
  hour: number,
  deltas: WorldDelta[],
  worldSeed: number,
  opts: MakeGroundWorldOptions = {},
  gridCols = 0,
  gridRows = 0,
  freshCurrentBase?:import('../town/observedTownSource').TownSourceContent,
): {
  towns: GroundWorld["towns"];
  buildings: GroundWorld["buildings"];
  planStreets: GroundPolyline[];
  planWalls: GroundPolyline[];
  planWaterBodies: GroundWaterBody[];
  planDecks: GroundDeck[];
  planGatehouses: GroundWorld["gatehouses"];
  planWaterGates: NonNullable<GroundWorld["waterGates"]>;
  planPlazas: NonNullable<GroundWorld["plazas"]>;
  /** GG-614: every pad to grade, in grading order (see canonicalTownWaterAndDecks). */
  planGradePads: Array<{ pointsM: Array<{ x: number; z: number }>; maxGradeDeg?: number }>;
  settlementDefenses: GroundSettlementDefense[];
  rosters: TownRoster[];
  occupants: GroundOccupantSite[];
  townPlans: Array<{ burgId: number; plan: TownPlan; streetGraph?: StreetGraph }>;
  townKeepOuts: TownKeepOut[];
  townParcels: TownParcel[];
  /** Trees of a sacred grove (GG-569), feet: planted one by one, not by parcel. */
  civicTrees: FeetPt[];
} {
  const exX = local.bounds.width * FEET_TO_METERS;
  const exZ = local.bounds.height * FEET_TO_METERS;

  const towns: GroundWorld["towns"] = [];
  const buildings: GroundWorld["buildings"] = [];
  const planStreets: GroundPolyline[] = [];
  const planWalls: GroundPolyline[] = [];
  const planWaterBodies: GroundWaterBody[] = [];
  const planDecks: GroundDeck[] = [];
  const planGatehouses: GroundWorld["gatehouses"] = [];
  const planWaterGates: NonNullable<GroundWorld["waterGates"]> = [];
  const planPlazas: NonNullable<GroundWorld["plazas"]> = [];
  const planGradePads: Array<{ pointsM: Array<{ x: number; z: number }>; maxGradeDeg?: number }> = [];
  const settlementDefenses: GroundSettlementDefense[] = [];
  const rosters: TownRoster[] = [];
  const occupants: GroundOccupantSite[] = [];
  const townPlans: Array<{ burgId: number; plan: TownPlan; streetGraph?: StreetGraph }> = [];
  const townKeepOuts: TownKeepOut[] = [];
  const townParcels: TownParcel[] = [];
  const civicTrees: FeetPt[] = [];

  for (const t of region?.townSites ?? []) {
    const xM =
      (t.envelope.x + t.envelope.width / 2 - local.bounds.x) * FEET_TO_METERS;
    const zM =
      (t.envelope.y + t.envelope.height / 2 - local.bounds.y) * FEET_TO_METERS;
    const halfM =
      (Math.max(t.envelope.width, t.envelope.height) / 2) * FEET_TO_METERS;
    if (xM < -halfM || xM > exX + halfM || zM < -halfM || zM > exZ + halfM)
      continue;

    // Ground displays the Region site's Atlas-owned identity. The canonical
    // adapter below centralizes the legacy fallback, so current generation
    // never asks 3D to rediscover a second name from a separate world lookup.
    // Lots, streets, people and their supporting water/decks must all read
    // the same saved source selection. Unversioned callers still have the
    // prior default behavior until admission is integrated; this worker does
    // not resolve or persist a missing save revision.
    const layoutRevision = opts.townLife?.[t.burgId]?.layoutRevision;
    const preparedValue = opts.preparedHouseholdTown?.content.burgId === t.burgId ? opts.preparedHouseholdTown : undefined;
    const currentBase=freshCurrentBase?.burgId===t.burgId?freshCurrentBase:undefined;
    const originalAdapted = currentBase?.adapted ?? canonicalArtifactTownForSite(worldSeed, t, layoutRevision,
      {...(opts.propGenerationRevision === 2 || preparedValue ? {retainPropParcels: true} : {}),
        observedTownSource:opts.townLife?.[t.burgId]?.observedTownSource});
    const prepared = preparedValue ? readPreparedHouseholdTown(preparedValue, currentBase ?? {
      worldSeed,burgId:t.burgId,layoutRevision:layoutRevision ?? CURRENT_TOWN_LAYOUT_REVISION,site:t,
      normalized:getCanonicalTownPlan(getBridgeAtlas(worldSeed),worldSeed,t.burgId,layoutRevision),adapted:originalAdapted,
    }) : undefined;
    const adapted = prepared?.content.adapted ?? originalAdapted;
    if (opts.onTownSource) {
      // The adapter just read this same cached normalized plan. Copy both now,
      // before downstream edits, so capture cannot rerun a runtime-sensitive
      // layout or mutate the actual town, its Region site or generator cache.
      opts.onTownSource(structuredClone(prepared ? prepared.content : {worldSeed,burgId:t.burgId,
        layoutRevision:layoutRevision ?? CURRENT_TOWN_LAYOUT_REVISION,site:opts.townLife?.[t.burgId]?.observedTownSource?.site??t,
        normalized:getCanonicalTownPlan(getBridgeAtlas(worldSeed),worldSeed,t.burgId,layoutRevision,opts.townLife?.[t.burgId]?.observedTownSource),adapted}));
    }
    const burgName = adapted.plan.identity?.name ?? `Burg ${t.burgId}`;
    towns.push({ burgId: t.burgId, name: burgName, xM, zM, halfM });

    // Keep the controlling state and stationed regiments beside the same town
    // geometry. Combat can later choose a patrol from these facts without
    // asking the renderer to infer guards from walls or gatehouse decoration.
    const settlementDefense = settlementDefenseForBurg(worldSeed, t.burgId);
    if (settlementDefense) settlementDefenses.push(settlementDefense);

    // CANONICAL town (Worldforge Option B): the SAME (atlas, burgId) plan the
    // 2D map drill renders — generated once in the normalized frame, then
    // scaled by population and placed into THIS town's envelope so the 3D town
    // is the same place. Shared with World3DWrapper's business/NPC registration
    // via `canonicalArtifactTownForSite`, so plot IDs never diverge.
    // Town water (filled surfaces) + dock/bridge decks from the SAME canonical
    // plan/water — surface/top Y filled by the terrain-carve pass below.
    const wd = canonicalTownWaterAndDecks(worldSeed, t, local.bounds, layoutRevision,opts.townLife?.[t.burgId]?.observedTownSource);
    planWaterBodies.push(...wd.waterBodies);
    planDecks.push(...wd.decks);
    planPlazas.push(...wd.plazas);
    planGradePads.push(...wd.gradePads);
    // Player edits replay over the regenerated plan (GROUND-DELTA-1): a
    // modified plot changes its interior, a removed one vanishes, an added
    // building appears — deterministic base + delta layer (decision #14).
    const basePlan = adapted.plan;
    const plan = deltas.length
      ? (localWithDeltas(local, basePlan, deltas).townPlan ?? basePlan)
      : basePlan;
    const townBuildingStart = buildings.length;
    for (const s of plan.streets) {
      planStreets.push({
        points: s.centerline.map(([fx, fy]) => ({
          x: (fx - local.bounds.x) * FEET_TO_METERS,
          z: (fy - local.bounds.y) * FEET_TO_METERS,
        })),
        // Shared street-width floor (single source: streetRibbons.STREET_MIN_WIDTH_M):
        // thinner ribbons vanish against grass at walking scale (Remy shot-1
        // review) — a village lane reads at ~8 ft.
        widthM: Math.max(STREET_MIN_WIDTH_M, s.widthFt * FEET_TO_METERS),
        sourceKind: "town-street",
        // Street tier tint (avenue/street/lane) → vertex-colored ribbon in 3D.
        colorHex: s.colorHex,
      });
    }
    // Defensive wall ring → ground polyline runs (3D renders each as an extruded
    // barrier). The ring is in region feet after the transform. Two gate kinds
    // break the ring into open runs: TG7 water-gates (an inherited river crosses
    // the ring — the river passes through an arch gap instead of clipping solid
    // stone) and ROAD gatehouses (streets enter through an opening instead of
    // dead-ending into the rampart).
    // GG-569: the bailey rings and gates of the civic grounds, found first so
    // that a bailey gate against the town wall also opens the town ring.
    const baileys = civicBaileyRings(adapted.plan, local.bounds.x, local.bounds.y);
    const townGatesM: Array<{ x: number; z: number; gapHalfM: number }> = [];
    if (adapted.walls.ring.length >= 3) {
      const ringM = adapted.walls.ring.map(([fx, fy]) => ({
        x: (fx - local.bounds.x) * FEET_TO_METERS,
        z: (fy - local.bounds.y) * FEET_TO_METERS,
      }));
      // Water-gate gap: the river channel's own half width plus a shoulder.
      // It was spanFt * 0.04 per side, which ignored the channel's cap
      // (TOWN_RIVER_MAX_HALF_WIDTH_FT): a large town left a hole several times
      // the 12 m channel in its wall (agora-257c, 2026-10-28).
      const spanFt = townSpanFtForBurg(getBridgeAtlas(worldSeed), t.burgId);
      const waterGapHalfM = Math.max(
        3,
        Math.min(spanFt * 0.03, TOWN_RIVER_MAX_HALF_WIDTH_FT) * FEET_TO_METERS + WATER_GATE_SHOULDER_M,
      );
      const gatesM = (adapted.walls.waterGates ?? []).map(([fx, fy]) => ({
        x: (fx - local.bounds.x) * FEET_TO_METERS,
        z: (fy - local.bounds.y) * FEET_TO_METERS,
        gapHalfM: waterGapHalfM,
      }));
      const roadGatesM = (adapted.walls.gatehouses ?? []).map(([fx, fy]) => ({
        x: (fx - local.bounds.x) * FEET_TO_METERS,
        z: (fy - local.bounds.y) * FEET_TO_METERS,
        gapHalfM: 4, // street ribbons are >= 2.5 m; 4 m half-gap clears them with shoulder
      }));
      townGatesM.push(...gatesM, ...roadGatesM);
      // A gatehouse opens every wall it stands in. A bailey gate that the town
      // ring passes through also opens the ring; its gatehouse fills the gap.
      const baileyGatesHere = baileys
        .flatMap((b) => b.gatesM)
        .filter((g) => ringPassesWithin(ringM, g, g.gapHalfM));
      const allGates = [...gatesM, ...roadGatesM, ...baileyGatesHere];
      if (allGates.length === 0) {
        ringM.push(ringM[0]); // no gate — keep the ring closed
        planWalls.push({
          points: ringM,
          widthM: 1.2,
          colorHex: adapted.family.wallTint,
        });
      } else {
        for (const run of splitWallRingAtGates(ringM, allGates, adapted.walls.runPolicy)) {
          if (run.length >= 2)
            planWalls.push({
              points: run,
              widthM: 1.2,
              colorHex: adapted.family.wallTint,
            });
        }
      }
      // A water gate at each river crossing: the wall runs on over the water.
      for (const g of gatesM) {
        planWaterGates.push({
          xM: g.x,
          zM: g.z,
          angleRad: wallTangentAt(ringM, g),
          gapHalfM: g.gapHalfM,
          colorHex: adapted.family.wallTint,
          burgId: t.burgId,
        });
      }
      // Record each road gate as a gatehouse placement (mesh task consumes
      // these): position + wall yaw + styled form from the burg's family.
      for (const [gi, g] of roadGatesM.entries()) {
        planGatehouses.push({
          xM: g.x,
          zM: g.z,
          angleRad: wallTangentAt(ringM, g),
          gapHalfM: g.gapHalfM,
          form: styledGatehouseForm(adapted.family, gi, t.burgId),
          colorHex: adapted.family.wallTint,
          burgId: t.burgId,
        });
      }
    }

    // GG-569: a bailey's curtain wall runs round its civic grounds. It reuses
    // the town ring's wall runs and gatehouse forms, so the 3D wall and gate
    // meshes draw it with no new renderer. The gatehouse opens the wall where
    // the approach passes through, as a road gate opens the town ring.
    const townGateCount = (adapted.walls.gatehouses ?? []).length;
    let baileyGateIndex = 0;
    for (const { ringM, gatesM } of baileys) {
      // A town gate or water gate in this curtain wall opens it too.
      const openings = [...gatesM, ...townGatesM.filter((g) => ringPassesWithin(ringM, g, g.gapHalfM))];
      if (openings.length === 0) {
        planWalls.push({ points: [...ringM, ringM[0]], widthM: 1.2, colorHex: adapted.family.wallTint });
        continue;
      }
      for (const run of splitWallRingAtGates(ringM, openings, adapted.walls.runPolicy)) {
        if (run.length >= 2) planWalls.push({ points: run, widthM: 1.2, colorHex: adapted.family.wallTint });
      }
      for (const gate of gatesM) {
        planGatehouses.push({
          xM: gate.x,
          zM: gate.z,
          angleRad: wallTangentAt(ringM, gate),
          gapHalfM: gate.gapHalfM,
          form: styledGatehouseForm(adapted.family, townGateCount + baileyGateIndex++, t.burgId),
          colorHex: adapted.family.wallTint,
          burgId: t.burgId,
        });
      }
    }

    /* The town's footprint, so wilderness plants stop growing through it.
     *
     * Built from the wall ring when there is one and from a hull of the plan's
     * own plot corners and street vertices when there is not. Both are read
     * here, at the one place the complete plan and the unsplit ring are in
     * scope — `ground.walls` further down has already been broken into runs at
     * the gates, and a ring with gaps in it cannot be tested for inside-ness.
     */
    const keepOut = buildTownKeepOut(
      t.burgId,
      adapted.walls.ring.length >= 3
        ? adapted.walls.ring.map(([fx, fy]) => ({
            x: (fx - local.bounds.x) * FEET_TO_METERS,
            z: (fy - local.bounds.y) * FEET_TO_METERS,
          }))
        : null,
      [
        ...plan.plots.flatMap((p) =>
          p.footprint.map(([fx, fy]) => ({
            x: (fx - local.bounds.x) * FEET_TO_METERS,
            z: (fy - local.bounds.y) * FEET_TO_METERS,
          })),
        ),
        ...plan.streets.flatMap((s) =>
          s.centerline.map(([fx, fy]) => ({
            x: (fx - local.bounds.x) * FEET_TO_METERS,
            z: (fy - local.bounds.y) * FEET_TO_METERS,
          })),
        ),
      ],
      TREE_TOWN_MARGIN_M,
    );
    if (keepOut) townKeepOuts.push(keepOut);

    /* The town's own planting ground. Kinds carry the meaning — an orchard is
     * rows of fruit trees, a paddock is grazed bare — so the parcels go through
     * untouched and townVegetation.ts decides what stands on each. */
    for (const parcel of adapted.openLand) {
      if (parcel.polygon.length >= 3) {
        townParcels.push({ polygon: parcel.polygon as FeetPt[], kind: parcel.kind });
      }
    }
    // GG-569: each tree of a sacred grove stands where the plan put it.
    for (const g of adapted.plan.civicGrounds ?? []) {
      for (const f of g.features) {
        if (f.kind !== "tree" || f.polygon.length < 3) continue;
        civicTrees.push([f.polygon.reduce((s, p) => s + p[0], 0) / f.polygon.length, f.polygon.reduce((s, p) => s + p[1], 0) / f.polygon.length]);
      }
    }

    // Occupants live where the floor plans say they can (ROSTER-1), and
    // stand at work during business hours (time-of-day v0).
    // Culture-true names from the burg's culture (FMG Markov chains under a
    // scoped PRNG swap in getBurgNamer). No-fallback directive (2026-06-15):
    // getBurgNamer throws if the culture can't resolve — no syllable substitute.
    const nameFor = getBurgNamer(worldSeed, t.burgId);
    // The roster and lazy household must share the canonical TOWN seed. The
    // former region seed made roster servant names independent from the named
    // people whose schedules and bodies were generated below.
    const townSeed = canonicalTownSeedPath(worldSeed, t.burgId);
    const retainedSourceFor = (plotId: number) => {
      const source = opts.buildingSources?.[t.burgId]?.[plotId];
      return source ? {worldSeed, burgId: t.burgId, source} : undefined;
    };
    const generatedRoster = generateTownRoster(plan, townSeed, { nameFor });
    const canonicalLife=opts.townLife?.[t.burgId];
    // A code update cannot silently change the world's retained body/schedule
    // fingerprint. Only an explicit candidate asks for the corrected policy.
    const ageBandPolicy = (opts.residentAgePolicyRevision ?? canonicalLife?.residentAgePolicyRevision) === 1 ? 'ancestry' as const : 'legacy-human' as const;
    // The normal committed town owns its people, not a new generator's array
    // indices or extra children. Sparse legacy life overlays remain filters;
    // only an explicit complete snapshot replaces the visual population.
    const roster = canonicalLife?.canonicalPopulation
      ?livingRosterAt({burgId:t.burgId,villagers:canonicalLife.villagers},generatedRoster,opts.day??0,ageBandPolicy)
      :generatedRoster;
    const householdNames = new Map<number, string[]>();
    if (opts.townLife?.[t.burgId]) {
      const populations = householdPopulationsForPlan(plan);
      for (const plot of plan.plots) {
        const population = householdPopulationForPlot(plot);
        const home = population?.residential ? householdForPlot(population, populations, townSeed)?.household : undefined;
        if (home) householdNames.set(plot.id, home.members.map(member => member.name));
      }
    }

    // Sub-five-foot sliver plots are intentionally omitted from the ground
    // building bake below because they cover no terrain tile. Remove only their
    // newly named servants here so the roster cannot claim a servant whose home
    // has no live body or nameplate surface. Existing generic roster residents
    // retain their historical behavior outside this servant repair.
    const renderablePlotIds = new Set(
      plan.plots
        .filter((plot) => {
          if (gridCols <= 0 || gridRows <= 0) return true;
          const cornersM = plot.footprint.map(([fx, fy]) => ({
            x: (fx - local.bounds.x) * FEET_TO_METERS,
            z: (fy - local.bounds.y) * FEET_TO_METERS,
          }));
          return (
            buildingFootprintCells(gridCols, gridRows, cornersM).length > 0
          );
        })
        .map((plot) => plot.id),
    );
    // NPC lives (GG-595 item 4, 2026-11-02): the sim may name a new shop
    // keeper (an heir, or a reopening). Record each shop's founding keeper and
    // working hours from the canonical roster BEFORE the life filter below can
    // drop a dead founder; shopKeeperOccupancy.ts then joins the sim keeper.
    const shopFounders = new Map<number, { founder: Occupant; hours: number[] }>();
    for (const plot of plan.plots) {
      if (plot.role !== 'market' && plot.role !== 'workshop') continue;
      const founder = roster.occupants.find((o) => o.workPlotId === plot.id);
      if (!founder) continue;
      const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => occupantLocationAt(founder, h).activity === 'working');
      shopFounders.set(plot.id, { founder, hours });
    }
    const shopTakeovers = shopTakeoversAt(opts.townLife?.[t.burgId], shopFounders, opts.day ?? 0);
    roster.occupants = roster.occupants.filter(
      (occupant) =>
        (occupant.householdMemberId === undefined || renderablePlotIds.has(occupant.homePlotId)) &&
        residentAliveAt(opts.townLife?.[t.burgId], occupant, opts.day ?? 0,
          householdNames.has(occupant.homePlotId)
            ? householdNames.get(occupant.homePlotId)!.filter(name => name === occupant.name).length === 1
            : roster.occupants.filter(other => other.homePlotId === occupant.homePlotId && other.name === occupant.name).length === 1),
    );

    // Post-process the roster: map each shopkeeper/artisan to the business owner name
    for (const o of roster.occupants) {
      if (o.workPlotId !== undefined) {
        const bizId = `biz_burg_${t.burgId}_plot_${o.workPlotId}`;
        const npcId = `npc_burg_${t.burgId}_plot_${o.workPlotId}`;
        let ownerNpc = opts.generatedNpcs?.[npcId];
        if (!ownerNpc) {
          const biz = opts.worldBusinesses?.[bizId];
          if (biz) {
            ownerNpc = opts.generatedNpcs?.[biz.ownerId];
          }
        }
        if (ownerNpc) {
          // The save-state business owner remains authoritative for a worker's
          // public name. The stable household key does not change, and the live
          // body below reads this same roster row, so both layers adopt the name
          // together instead of splitting owner identity from the interior.
          o.name = ownerNpc.name;
        } else {
          // Fallback deterministic name generation if not in state
          const seedValue = worldSeed + t.burgId + o.workPlotId;
          const rng = new SeededRandom(seedValue);
          const pPlot = plan.plots.find((pl) => pl.id === o.workPlotId);
          if (pPlot) {
            const tempNpcName = o.name || nameFor(rng);
            o.name = tempNpcName;
          }
        }
      }
    }

    // The sim's new keeper works the shop: the street motion walks them there
    // at the shop's hours. An heir who lives above the shop works at home.
    for (const takeover of shopTakeovers.values()) {
      const keeper = roster.occupants.find((o) => takeover.keeper.householdMemberId
        ? o.householdMemberId === takeover.keeper.householdMemberId
        : o.id === takeover.keeper.occupantId);
      if (!keeper) continue;
      keeper.workPlotId = takeover.plotId;
      keeper.occupation = shopFounders.get(takeover.plotId)!.founder.occupation;
      // A saved adult successor keeps their own family role and home. Carry
      // the real business's qualified evening duty too; a child/kin tag is
      // not a reason to leave their public-house counter unattended at supper.
      keeper.publicHouseWorkRole = shopFounders.get(takeover.plotId)!.founder.publicHouseWorkRole;
      delete keeper.retired;
    }

    // Founding-household briefs (BGv2 Task 11): each building generates FROM the
    // family the town names for it. The town seed MUST match the one the 2D
    // tooltips key households on — canonicalTownSeedPath(worldSeed, burgId), the
    // same seed getCanonicalTownPlan feeds generateTownPlan (population pass) —
    // so the family in the 3D house IS the tooltip family. `pops` is the set of
    // population-tagged plots briefForPlot resolves workplace/proprietor
    // cross-references against; unpopulated towns carry no `pop`, so it is empty
    // and every building generates briefless exactly as before.
    const pops = householdPopulationsForPlan(plan);
    // A keeper from another household carries their home identity to the shop
    // counter: the same member record (race, age) and the same body seed.
    const outsideKeeperHome = new Map<number, { member: HouseholdMember; householdMemberId: string; seedKey: string }>();
    for (const takeover of shopTakeovers.values()) {
      const homePlot = plan.plots.find((pl) => pl.id === takeover.keeper.homePlotId);
      const population = homePlot ? householdPopulationForPlot(homePlot) : undefined;
      const home = population ? householdForPlot(population, pops, townSeed)?.household : undefined;
      const index = home ? keeperIndexIn(home, takeover.keeper) : undefined;
      if (!home || index === undefined || !homePlot) continue;
      outsideKeeperHome.set(takeover.plotId, {
        member: home.members[index],
        householdMemberId: householdMemberIdentity(home, index),
        seedKey: `member:${homePlot.id}:${index}`,
      });
    }
    // Keep the established frontage preference while fitting source interiors.
    // The final graph below uses their actual door leaves once every building
    // is available; street motion and room arrival then share that one graph.
    const streetGraph = buildStreetGraph(plan);

    // Architecture style context (BGv2 Task 7): the burg-level half of every
    // plot's StyleContext, resolved ONCE per town. cultureType is the SAME FMG
    // culture the styled EXTERIOR path already uses (getBurgCultureType, the
    // source feeding styleFamilyForCultureType at canonicalArtifactTownForSite),
    // so the solved-roof family matches the 2D map's family. climate comes from
    // the burg's own cell biome (atlas.pack.cells.biome[burg.cell]) mapped
    // through the closed BIOME_TO_CLIMATE table. Both throw on an unresolvable
    // burg / unknown biome (no-fallback). The per-plot wealth + ageBand are
    // folded in inside the plot loop. Populated towns always have a resolvable
    // burg + biome; this is the one real path, no style-less shortcut for them.
    const styleAtlas = getBridgeAtlas(worldSeed);
    const styleBurg = styleAtlas.pack.burgs?.[t.burgId] as
      { cell?: number } | undefined;
    const burgCultureType = getBurgCultureType(worldSeed, t.burgId);
    const burgBiomeId =
      styleBurg?.cell !== undefined
        ? styleAtlas.pack.cells.biome?.[styleBurg.cell]
        : undefined;
    if (burgBiomeId === undefined) {
      throw new Error(
        `groundChunkLoader: cannot resolve biome for burg ${t.burgId} in world ${worldSeed} ` +
          `(cell ${styleBurg?.cell ?? "none"}) — required for the building StyleContext.`,
      );
    }
    const burgClimate = climateForBiomeId(burgBiomeId);

    // A saved office is not a business or a new person. Qualify its actual
    // public station before deriving a civic destination; the current holder
    // comes from saved succession, never another founding proximity draw.
    const institutionPlans = new Map<number, ReturnType<typeof blueprintForPlot>>();
    // Staff destinations use these same fitted/retained plans as the shell and
    // household packets. Employment never grants a freshly generated room.
    const workplacePlans = new Map<number, ReturnType<typeof blueprintForPlot>>();
    const dutyPlot = institutionPlotForRole(plan, 'priest');
    const life = opts.townLife?.[t.burgId];
    if (dutyPlot && life && Object.values(life.villagers).some(person => person.role === 'priest')) {
      const input = buildingPlotInput(plan, dutyPlot, townSeed, {
        cultureType: burgCultureType, climate: burgClimate,
        eventLog: opts.buildingEventLogs?.[t.burgId]?.[dutyPlot.id],
        retainedSource: retainedSourceFor(dutyPlot.id),
      });
      const dutyPlan = blueprintForPlot(input, townSeed);
      if (institutionDutyStation(dutyPlan)) institutionPlans.set(dutyPlot.id, dutyPlan);
    }
    // The source library/home link already supplies the librarian's interior
    // packet. Qualify its actual public study desk before joining that duty to
    // street travel; otherwise closing can pop the same person straight home.
    for (const library of plan.plots) {
      if (library.role !== 'civic' || library.pop?.buildingType !== 'library'
        || !library.pop.proprietorHomeId) continue;
      const input = buildingPlotInput(plan, library, townSeed, {
        cultureType: burgCultureType, climate: burgClimate,
        eventLog: opts.buildingEventLogs?.[t.burgId]?.[library.id],
        retainedSource: retainedSourceFor(library.id),
      });
      const libraryPlan = blueprintForPlot(input, townSeed);
      if (institutionDutyStation(libraryPlan, 'librarian')) institutionPlans.set(library.id, libraryPlan);
    }
    const civicRoster = institutionWorkplaceRoster(plan, roster, life, opts.day ?? 0, new Set(institutionPlans.keys()));
    roster.occupants = civicRoster.occupants;

    // Named household servants carry one stable bridge key. Index them once so
    // the live-body bake can reuse the exact roster id and full name that later
    // become the close-range marker/nameplate site.
    const rosterByHouseholdMember = new Map(
      roster.occupants
        .filter((occupant) => occupant.householdMemberId !== undefined)
        .map((occupant) => [occupant.householdMemberId!, occupant] as const),
    );

    rosters.push(roster);
    const byPlot = new Map<
      number,
      Array<
        Occupant & {
          atWork: boolean;
          resolvedPlotId: number;
          activity: ActivityKind;
        }
      >
    >();
    for (const o of roster.occupants) {
      // Place via the CANONICAL schedule (`occupantLocationAt`) — the same source
      // of truth the 2D agent-sim uses — so the 3D scene and the overlay never
      // disagree about where someone is (was a cruder, divergent `isAtWork`).
      const block = occupantLocationAt(o, hour);
      const placeAt = block.plotId;
      const atWork = block.activity === "working";
      byPlot.set(placeAt, [
        ...(byPlot.get(placeAt) ?? []),
        { ...o, atWork, resolvedPlotId: placeAt, activity: block.activity },
      ]);
    }

    for (const p of plan.plots) {
      const cx = p.footprint.reduce((a, q) => a + q[0], 0) / p.footprint.length;
      const cy = p.footprint.reduce((a, q) => a + q[1], 0) / p.footprint.length;
      const xM = (cx - local.bounds.x) * FEET_TO_METERS;
      const zM = (cy - local.bounds.y) * FEET_TO_METERS;
      const frontDoor = frontDoorForPlot(streetGraph, p.id);
      const cornersM = p.footprint.map(([fx, fy]) => ({
        x: (fx - local.bounds.x) * FEET_TO_METERS,
        z: (fy - local.bounds.y) * FEET_TO_METERS,
      }));
      // Skip plots that cover no ground tile (sub-5ft slivers): they can't get a
      // level pad, so they'd render as ungrounded boxes. Every kept building is
      // guaranteed a pad (invariant the terrain-pad pass relies on).
      if (
        gridCols > 0 &&
        gridRows > 0 &&
        buildingFootprintCells(gridCols, gridRows, cornersM).length === 0
      )
        continue;
      const retainedPlan = retainedSourceFor(p.id)?.source.plan;
      const heightM = buildingShellHeightM(retainedPlan
        ? Math.max(...retainedPlan.floors.map(floor => floor.level)) + 1 : p.storeys ?? 1);

      const isBiz = p.role === "market" || p.role === "workshop";
      let bizName: string | undefined;

      if (isBiz) {
        const bizId = `biz_burg_${t.burgId}_plot_${p.id}`;
        const biz = opts.worldBusinesses?.[bizId];
        if (biz) {
          bizName = biz.name;
        } else {
          // Fallback deterministic name generation if not in state. Uses
          // registration's avalanche plot seed (merchantPlotSeed) so the
          // fallback label is the name registration will assign; the old
          // plain-sum seed diverged after registration switched mixing.
          const rng = new SeededRandom(merchantPlotSeed(worldSeed, t.burgId, p.id));
          // Reuse registration's fitted-use rule: a paid inn must keep its inn name.
          const bizType = businessTypeForTownPlot(p.role, p.id, p.pop?.buildingType);
          bizName = generateBusinessName(bizType, rng);
        }
      }

      // The same byPlot map that feeds figure placement also feeds
      // nameplates, so home/work resolution cannot drift between systems.
      for (const occupant of byPlot.get(p.id) ?? []) {
        occupants.push({
          burgId: t.burgId,
          occupantId: occupant.id,
          name: occupant.name,
          xM,
          zM,
          activity: occupant.activity,
        });
      }

      // v2 (BGv2 Task 11): when the population pass tagged this plot, carry its
      // concrete building type (WINS over the role mapping) and its founding
      // household brief so the interior is designed for the real family. A plot
      // with no `pop` (unpopulated town) yields no type override and no brief —
      // briefless generation, byte-identical to before.
      // Rendering and save compaction share this exact household/style input;
      // otherwise a folded history could target a different canonical house.
      const plotInput: InteriorPlotInput = buildingPlotInput(
        plan,
        p,
        townSeed,
        {
          cultureType: burgCultureType,
          climate: burgClimate,
          eventLog: opts.buildingEventLogs?.[t.burgId]?.[p.id],
          retainedSource: retainedSourceFor(p.id),
        },
      );
      // Carry this building's resolved architecture-first wealth beside its
      // population record. The full set above lets a proprietor workplace use
      // the owner's HOME wealth instead of its own cross-district stamp.
      const plotPopulation = householdPopulationForPlot(p);
      // Resolve the canonical plan exactly once at the building-load boundary.
      // Occupancy and 3D projection below receive this same object, so neither
      // consumer rebuilds household/style/history digest keys for a memo hit.
      const blueprint = blueprintForPlot(plotInput, townSeed);
      const expectedPrepared = prepared?.plans.find(plan => plan.plotId === p.id);
      if (expectedPrepared && buildingPlanSignature(blueprint) !== expectedPrepared.planSignature)
        throw Error('The physical household program differs from its complete fresh fit.');
      workplacePlans.set(p.id, blueprint);
      // Name civic landmarks from the exact fitted (or retained) interior use.
      // A broad civic plot may contain a library or school. These existing
      // nameplates and door labels grant no entry, service or NPC meeting;
      // trade names still win, and private homes keep their unnamed behavior.
      const civicName = blueprint.type === "temple" ? "Temple"
        : blueprint.type === "library" || blueprint.type === "school"
          || blueprint.type === "shrine" || blueprint.type === "guildhall" || blueprint.type === "civic"
          ? BUILDING_LABEL[blueprint.type] : undefined;
      // LIVING interiors — live clock: a populated building bakes its OWN
      // family's FULL 24-hour schedule (which hours the windows glow, the hearth
      // is lit, and where each member stands every hour) instead of a single
      // entry-hour snapshot. The renderer re-resolves this against the live game
      // clock, so windows light at dusk and members move room-to-room without a
      // re-enter. It resolves the SAME household briefForPlot designs the house
      // for, so the family in the house IS the family the house was built for.
      // Unpopulated plots (no `p.pop`) fall back to the roster figures (the
      // agent-sim commuters), byte-identical to before.
      const schedule = plotPopulation
        ? occupancyScheduleForPlot(
            plotPopulation,
            pops,
            plotInput,
            townSeed,
            townSeed,
            blueprint,
            {life:opts.townLife?.[t.burgId],day:opts.day??0,ageBandPolicy},
          )
        : undefined;
      // Per-member render packets: reuse the EXACT body pipeline the old inline
      // bake used, keyed on the same stable per-member seed so a family's bodies
      // stay constant. Occupation is already resolved on the schedule.
      // NPC lives (GG-595 item 4): the sim keeper takes this shop's counter,
      // and stands away from any other packet at those hours.
      let scheduleRows = schedule?.occupants ?? [];
      let outsideKeeperRow: { row: (typeof scheduleRows)[number]; home: { member: HouseholdMember; householdMemberId: string; seedKey: string } } | undefined;
      if (schedule) {
        for (const takeover of shopTakeovers.values()) {
          if (takeover.plotId === p.id) {
            const keeperIndex = keeperIndexIn(schedule.household, takeover.keeper);
            const home = outsideKeeperHome.get(p.id);
            if (keeperIndex === undefined && !home) continue; // no body to draw: leave the packet as it is
            const outsideIndex = Math.max(schedule.household.members.length, ...scheduleRows.map((r) => r.memberIndex + 1));
            const next = shopRowsWithKeeper(scheduleRows, takeover, keeperIndex, outsideIndex);
            scheduleRows = next.rows;
            if (next.outsideRow && home) outsideKeeperRow = { row: next.outsideRow, home };
          } else {
            scheduleRows = rowsWithKeeperAway(scheduleRows, schedule.household, takeover);
          }
        }
      }
      const occupantsRender: BuildingOccupantRender[] | undefined = schedule
        ? scheduleRows.filter(o => {
            if(canonicalLife?.canonicalPopulation&&!o.visitor){
              const member=outsideKeeperRow?.row===o?outsideKeeperRow.home.member:schedule.household.members[o.memberIndex];
              const key=outsideKeeperRow?.row===o?outsideKeeperRow.home.householdMemberId
                :member?householdMemberIdentity(schedule.household,o.memberIndex):undefined;
              // A source-only family slot is not an extra saved resident.
              // Unknown/unkeyed records do not gain a synthetic live body.
              if(!key||!rosterByHouseholdMember.has(key))return false;
            }
            if (outsideKeeperRow?.row === o) return true; // the sim's current keeper is alive
            const member = schedule.household.members[o.memberIndex];
            return !member || householdResidentAliveAt(opts.townLife?.[t.burgId],
              householdMemberIdentity(schedule.household, o.memberIndex), member.name, opts.day ?? 0, schedule.household.members.filter(m => m.name === member.name).length === 1);
          }).map((o) => {
            const outside = outsideKeeperRow?.row === o ? outsideKeeperRow.home : undefined;
            const member = outside?.member ?? schedule.household.members[o.memberIndex];
            const householdMemberId = outside
              ? outside.householdMemberId
              : member
                ? householdMemberIdentity(schedule.household, o.memberIndex)
                : undefined;
            const rosterMember = householdMemberId
              ? rosterByHouseholdMember.get(householdMemberId)
              : undefined;
            const occLike = {
              // Canonical named members reuse the roster id/name that feeds
              // their marker nameplate; other family bodies retain the older
              // deterministic plot/member identity until family unification.
              id: rosterMember?.id ?? p.id * 100 + o.memberIndex,
              name: plotInput.retainedSource ? (member?.name ?? o.name) : (rosterMember?.name ?? member?.name ?? o.name),
              // AgeBand-typed for generateBody: mirror the old inline bake
              // (member.ageBand, 'adult' when a member slot is missing).
              ageBand: rosterMember?.ageBand ?? member?.ageBand ?? "adult",
              homePlotId: p.id,
              occupation: o.occupation,
            };
            return {
              burgId: t.burgId,
              id: occLike.id,
              name: occLike.name,
              ...(householdMemberId ? { householdMemberId } : {}),
              ageBand: rosterMember?.ageBand ?? o.ageBand,
              // Ancestry group — the entity renderer turns it into a real body
              ...(member?.race ? { race: member.race } : {}),
              body: bodyPlanToOccupantBody(
                generateBody(
                  occLike,
                  childSeedPath(townSeed, outside?.seedKey ?? `member:${p.id}:${o.memberIndex}`),
                ),
              ),
              stationsByHour: o.stationsByHour,
              ...(o.privateDoorAccess?{privateDoorAccess:o.privateDoorAccess}:{}),
              // The household timetable owns both home and workplace rooms.
              // Street movement holds the same identity only while commuting;
              // the measured arrival delay prevents a premature room handoff.
              ...(rosterMember
                ? {
                    // Workstations are real interior destinations. Street ownership
                    // lasts only until the measured commute reaches this doorway.
                    interiorOwnedByHour: o.stationsByHour.map(
                      (station) =>
                        station !== null &&
                        station.activity !== "out",
                    ),
                  }
                : {}),
            };
          })
        : undefined;
      // Occupant bodies are baked live now, so populated plots inject NO figure
      // boxes into the static parts (pass an empty roster). Unpopulated plots
      // still bake the roster figures (agent-sim commuters), unchanged — each
      // gets a parametric body (BODY-1) from its own seed path.
      // NPC lives (GG-600): staff and day labour (`employment`) are not baked
      // here. A storehouse with 20 labourers at the bake hour would otherwise
      // hold 20 static boxes all day and night; the street crowd draws their
      // walk, and a staff room packet is a later step.
      const occFigures: OccupantFigure[] = schedule
        ? []
        : (byPlot.get(p.id) ?? []).filter((o) => !(o.atWork && o.employment && o.workPlotId === undefined)).map((o) => ({
            id: o.id,
            ageBand: o.ageBand,
            atWork: o.atWork,
            body: bodyPlanToOccupantBody(
              generateBody(o, childSeedPath(region!.seedPath, `occ:${o.id}`)),
            ),
          }));
      // Wall envelope (≤ plot footprint) AND seamless interior parts (L4) from
      // the SAME canonical blueprint already used for occupancy. The canonical
      // TOWN seed is essential here:
      // plot ids restart at zero in every burg, so the former region seed made
      // plot 7 in two same-region towns generate the same bones. Town-scoped
      // seeds keep each burg's buildings distinct and also match the household
      // and occupancy paths above. The envelope still sizes roofs/floors so
      // eaves do not float past the walls. Supplying the plan prevents this
      // second projection from rebuilding the generator's memo digest key.
      // Window/hearth parts are now tagged with lightRole and the renderer
      // decides emissive live from the schedule — buildInterior no longer paints
      // lit flags, so pass false/false.
      const interior = buildInterior(
        plotInput,
        townSeed,
        heightM,
        occFigures,
        false,
        false,
        blueprint,
        opts.roofHistoryRevision,
      );
      // Interior envelope in PLAN FEET (blueprint frame): the frame occupant
      // stations resolve in. envelope.wallWidthM equals blueprint.widthFt times
      // FEET_TO_METERS, so dividing recovers the exact plan-feet frame.
      const interiorWidthFt = interior.envelope.wallWidthM / FEET_TO_METERS;
      const interiorDepthFt = interior.envelope.wallDepthM / FEET_TO_METERS;
      buildings.push({
        id: `wf-plot-${t.burgId}-${p.id}`,
        blueprintSignature: buildingPlanSignature(blueprint),
        ...(opts.propGenerationRevision === 2 ? {propUse: freshBuildingPropUse(blueprint)} : {}),
        xM,
        zM,
        cornersM,
        ...((opts.propGenerationRevision === 2 || prepared) && adapted.propParcels?.some(parcel=>parcel.plotId===p.id)
          ? {propParcelM: adapted.propParcels.find(parcel=>parcel.plotId===p.id)!.polygon.map(([x,y])=>({
              x:(x-local.bounds.x)*FEET_TO_METERS,z:(y-local.bounds.y)*FEET_TO_METERS,
            }))} : {}),
        ...(p.ensemble ? { ensemble: { ...p.ensemble } } : {}),
        heightM,
        role: p.role ?? "house",
        // Style stamps from the canonical plan plot (architectureStyle slice);
        // the family flag says whether this burg's buildings get chimneys.
        wallColorHex: p.wallColorHex,
        roofColorHex: p.roofColorHex,
        roofForm: p.roofForm,
        chimney: adapted.family.chimneys,
        wallWidthM: interior.envelope.wallWidthM,
        wallDepthM: interior.envelope.wallDepthM,
        name: bizName ?? civicName,
        unlabeled: !isBiz && !civicName,
        labelRangeM: 20,
        ...(frontDoor
          ? {
              frontDoorOffsetX: (frontDoor[0] - cx) * FEET_TO_METERS,
              frontDoorOffsetZ: (frontDoor[1] - cy) * FEET_TO_METERS,
            }
          : {}),
        parts: interior.parts,
        // Solved roof (BGv2 Task 5): undefined unless the blueprint resolved a
        // style — then the renderer draws it and skips the legacy roof prism.
        solvedRoof: interior.roof,
        // Living-interiors live clock: carry the baked 24-hour schedule +
        // occupant packets + plan-feet frame. Populated plots only.
        ...(schedule
          ? {
              litHours: schedule.litHours,
              hearthHours: schedule.hearthHours,
              occupants: occupantsRender,
              interiorWidthFt,
              interiorDepthFt,
              ...(interior.envelope.siteOriginXFt !== undefined
                ? {
                    interiorOriginXFt: interior.envelope.siteOriginXFt,
                    interiorOriginYFt: interior.envelope.siteOriginYFt,
                  }
                : {}),
            }
          : {}),
      });
    }
    // Fitting can offset a leaf or shrink its shell relative to the plot. Route
    // to that rendered leaf without moving the town's source roads or walls.
    const civicBuildings = institutionOccupancyBuildings(t.burgId, roster, buildings.slice(townBuildingStart), institutionPlans);
    const staffedBuildings = (opts.staffOccupancyRevision ?? opts.townLife?.[t.burgId]?.staffOccupancyRevision) === 1
      ? staffOccupancyBuildings(t.burgId, roster, civicBuildings, workplacePlans) : civicBuildings;
    const routed = residentDoorRoutes(plan, t.burgId, staffedBuildings, roster, local.bounds);
    buildings.splice(townBuildingStart, routed.buildings.length, ...routed.buildings);
    townPlans.push({burgId: t.burgId, plan, streetGraph: routed.streetGraph});
  }

  return {
    towns,
    buildings,
    planStreets,
    planWalls,
    planWaterBodies,
    planDecks,
    planGatehouses,
    planWaterGates,
    planPlazas,
    planGradePads,
    settlementDefenses,
    rosters,
    occupants,
    townPlans,
    townKeepOuts,
    townParcels,
    civicTrees,
  };
}

/** Encoded-height bilinear sample at world meters → true meters via heightToMeters. */
export function groundSurfaceY(
  ground: GroundWorld,
  wxM: number,
  wzM: number,
): number {
  const { cols, rows, heights: H } = ground;
  const clampX = (v: number) => Math.max(0, Math.min(cols - 1, v));
  const clampY = (v: number) => Math.max(0, Math.min(rows - 1, v));
  const gx = clampX(wxM / GROUND_METERS_PER_CELL);
  const gy = clampY(wzM / GROUND_METERS_PER_CELL);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = clampX(x0 + 1);
  const y1 = clampY(y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const h = (xx: number, yy: number) => H[yy * cols + xx] ?? 0;
  const enc =
    (h(x0, y0) * (1 - fx) + h(x1, y0) * fx) * (1 - fy) +
    (h(x0, y1) * (1 - fx) + h(x1, y1) * fx) * fy;
  return heightToMeters(enc);
}

/**
 * Per-occupant work hours (schedules v2): start 7–9, end 16–19, seeded by
 * occupant id — shops open and close staggered instead of the whole town
 * teleporting between home and work at 8:00 sharp.
 */
export function isAtWork(occupantId: number, hour: number): boolean {
  const start = 7 + ((Math.imul(occupantId + 11, 2654435761) >>> 8) % 3);
  const end = 16 + ((Math.imul(occupantId + 29, 2246822519) >>> 8) % 4);
  return hour >= start && hour < end;
}

/** Deterministic 0..1 from a feature id (scale/rotation jitter). */
function fhash01(id: number, salt: number): number {
  let h = Math.imul(id + 374761393, 668265263) ^ (salt | 0);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 0xffffffff;
}

/**
 * How much a plant grows between a thicket's edge and its middle. 0.35 means a
 * fully-enclosed individual is about a third larger than the same plant on the
 * margin — enough to read as a size gradient across a stand without turning
 * the clump centers into a separate species.
 */
const DENS_SCALE_LIFT = 0.35;

/**
 * How far past a town's edge the woods keep thinning, in meters.
 *
 * Trees get the wider skirt because a mature crown overhangs its trunk by
 * several meters, so a tree standing exactly on the wall line still puts
 * branches over the rampart. Bushes get a narrow one on purpose — scrub
 * crowding the foot of a wall is right, and clearing it leaves the town
 * sitting on a suspiciously mown apron.
 */
const TREE_TOWN_MARGIN_M = 14;
const BUSH_TOWN_MARGIN_M = 5;

/**
 * Ground-mode vegetation = the artifact's OWN tree/bush features inside the
 * chunk (chunk-local positions), replacing the generic per-vertex scatter —
 * which both honors the deterministic feature placement (delta-layer ids!)
 * and removes the lattice-row banding the scatter produced.
 */
export function buildGroundVegetation(
  ground: GroundWorld,
  cx: number,
  cy: number,
  treeSourceKey?: string,
): {
  trees: VegetationScatter;
  bushes: VegetationScatter;
  understory: UnderstoryScatter;
} {
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const minX = cx * S;
  const minZ = cy * S;
  if (treeSourceKey !== undefined && (typeof treeSourceKey !== 'string' || !treeSourceKey.trim()))
    throw new Error('Tree source key must be a nonempty string');
  // Carry declared identity after the same keep-out filters as drawing. Existing
  // callers omit it and retain the original payload and cache key.
  const tRefs: import('../../world3d/types').VegetationSourceRef[] = [];
  const tPos: number[] = [];
  const tScl: number[] = [];
  const tRot: number[] = [];
  const tCol: number[] = [];
  const bPos: number[] = [];
  const bScl: number[] = [];
  const bRot: number[] = [];
  const bCol: number[] = [];
  const uPos: number[] = [];
  const uScl: number[] = [];
  const uRot: number[] = [];
  const uCol: number[] = [];
  const uSpecies: UnderstorySpecies[] = [];

  /* The window's tree biome, carried onto every tree instance (grown-tree
   * wave). One code per instance, indexing a one-entry table: within a window
   * the biome is constant, because a local window is smaller than the FMG cell
   * that names it. The channel is per instance anyway so the renderer reads
   * every scatter the same way, whichever loader built it.
   *
   * Undefined tree biome = no channel. The grown renderer then fails loudly on
   * these trees instead of inventing a biome for them. */
  const treeBiome = ground.treeBiome;

  // Species palettes (tree-variety dispatch, 2026-06-12): 3 green variants
  // per kind picked by id hash — deterministic, instanced-friendly.
  //
  // WARNING: this palette is the SAME three greens in every biome on the map.
  // It is a tint, not a biome signal, and the old species classifier read it as
  // one. See treeInstancePartition.ts.
  const TREE_PALETTE: Array<[number, number, number]> = [
    [0.12, 0.3, 0.17],
    [0.18, 0.42, 0.25],
    [0.24, 0.48, 0.23],
  ];
  /* Understory greens sit DARKER and yellower than the canopy's.
   *
   * A forest floor is lit by whatever the canopy leaked, so ground cover that
   * matches the crowns above it reads as a mirror rather than as shade. The
   * yellow shift is the leaf litter and dead frond showing through the live
   * growth, which is most of what separates a floor from a hedge. */
  const UNDERSTORY_PALETTE: Array<[number, number, number]> = [
    [0.20, 0.30, 0.13],
    [0.26, 0.38, 0.17],
    [0.31, 0.35, 0.15],
  ];
  const BUSH_PALETTE: Array<[number, number, number]> = [
    [0.29, 0.42, 0.16],
    [0.35, 0.5, 0.25],
    [0.24, 0.55, 0.22],
  ];

  const keepOuts = ground.townKeepOuts ?? [];
  for (const f of ground.features) {
    // `townTree`/`townBush` are the town's OWN planting (bridge/townVegetation.ts).
    // They render as trees and bushes but skip the keep-out below, because that
    // filter exists to delete plants the wilderness put inside a settlement by
    // accident — which is the opposite of what these are.
    const town = f.kind === "townTree" || f.kind === "townBush";
    const isTree = f.kind === "tree" || f.kind === "townTree";
    const under = UNDERSTORY_KINDS.has(f.kind);
    if (!isTree && !under && f.kind !== "bush" && f.kind !== "townBush") continue;
    if (f.xM < minX || f.xM >= minX + S || f.zM < minZ || f.zM >= minZ + S)
      continue;

    /* Towns clear their own ground.
     *
     * The wilderness scatter has never known towns exist — it refuses water,
     * paving and rock and nothing else — so any candidate that landed on a
     * town's grass was placed, and a live look at Hafting found trees standing
     * among the roofs. Filtering here rather than in the scatter is deliberate:
     * generateLocal runs before any town plan exists, and the feature ids it
     * hands out are what the delta layer keys off, so removing features there
     * would renumber a player's edits.
     *
     * The test is a survival ROLL against a hashed id, not a hard cut, so the
     * woods feather toward the settlement rather than ending on a contour.
     * Hashing the id keeps it deterministic and independent of chunk order.
     */
    if (keepOuts.length && !town) {
      const margin = isTree ? TREE_TOWN_MARGIN_M : BUSH_TOWN_MARGIN_M;
      const clear = townClearance(f.xM, f.zM, keepOuts, margin);
      if (clear <= 0) continue;
      if (clear < 1 && fhash01(f.id, 41) > clear) continue;
    }

    const surfaceY = groundSurfaceY(ground, f.xM, f.zM);
    const rot = fhash01(f.id, 11) * Math.PI * 2;
    // Cohort sizing: a plant's scale rides its depth into the clump, so the
    // biggest individuals stand mid-thicket and seedlings ring the margin.
    // Without this every plant draws its size from the same distribution and a
    // thicket is a crowd of identically-sized adults, which reads as planted.
    // `dens` is absent on pre-clump-field artifacts and on any feature placed
    // outside the vegetation streams, and 0 there keeps the old size band.
    const dens = f.dens ?? 0;
    if (under) {
      /* Understory rides `dens` harder than the canopy does. A fern at the
       * ragged edge of a thicket really is a seedling and one in the middle is
       * waist high, and that spread is most of what stops a ground layer
       * reading as a decal repeated across the floor. */
      uPos.push(f.xM - minX, surfaceY, f.zM - minZ);
      uScl.push((0.55 + fhash01(f.id, 7) * 0.5) * (1 + 0.8 * dens));
      uRot.push(rot);
      uSpecies.push(f.kind as UnderstorySpecies);
      const uc = UNDERSTORY_PALETTE[Math.floor(fhash01(f.id, 23) * 3)];
      uCol.push(uc[0], uc[1], uc[2]);
    } else if (isTree) {
      tPos.push(f.xM - minX, surfaceY, f.zM - minZ);
      if (treeSourceKey !== undefined) tRefs.push({ sourceKey: treeSourceKey, featureKey: featureIdentityKey(f) });
      /* A planted tree is a narrower size band than a wild one. An orchard of
       * mixed saplings and giants is not an orchard, and the whole read of the
       * rows depends on the trees matching each other. */
      tScl.push(
        town
          ? (0.85 + fhash01(f.id, 7) * 0.35) * (1 + DENS_SCALE_LIFT * dens)
          : (0.7 + fhash01(f.id, 7) * 1.1) * (1 + DENS_SCALE_LIFT * dens),
      );
      tRot.push(rot);
      const tc = TREE_PALETTE[Math.floor(fhash01(f.id, 23) * 3)];
      tCol.push(tc[0], tc[1], tc[2]);
    } else {
      bPos.push(f.xM - minX, surfaceY, f.zM - minZ);
      bScl.push((0.35 + fhash01(f.id, 7) * 0.25) * (1 + DENS_SCALE_LIFT * dens));
      bRot.push(rot);
      const bc = BUSH_PALETTE[Math.floor(fhash01(f.id, 23) * 3)];
      bCol.push(bc[0], bc[1], bc[2]);
    }
  }

  return {
    understory: {
      positions: new Float32Array(uPos),
      scales: new Float32Array(uScl),
      rotations: new Float32Array(uRot),
      colors: new Float32Array(uCol),
      species: uSpecies.slice(),
      count: uScl.length,
    },
    trees: {
      positions: new Float32Array(tPos),
      scales: new Float32Array(tScl),
      rotations: new Float32Array(tRot),
      colors: new Float32Array(tCol),
      ...(treeBiome
        ? {
            biomeCodes: new Uint8Array(tScl.length),
            biomeTable: [treeBiome],
          }
        : {}),
      // `gv2` marks the biome channel: a key minted before it existed means a
      // payload without one, and must not be reused as if it had one.
      ...(treeSourceKey !== undefined ? { sourceRefs: tRefs } : {}),
      cacheKey: `ground-tree|gv2|${treeBiome ?? "none"}|${cx}|${cy}|${tPos.length}${treeSourceKey !== undefined ? '|source:' + JSON.stringify(tRefs) : ''}`,
    },
    bushes: {
      positions: new Float32Array(bPos),
      scales: new Float32Array(bScl),
      rotations: new Float32Array(bRot),
      colors: new Float32Array(bCol),
      cacheKey: `ground-bush|${cx}|${cy}|${bPos.length}`,
    },
  };
}

/**
 * Edge treatment shared by terrain sampling and ford decks: chunks beyond the
 * artifact window would otherwise extend the clamped border heights as an
 * infinite plateau. Instead terrain eases downward (and tints toward haze)
 * over EDGE_FALL_M past the border, so the detail window reads as land
 * falling away toward the horizon. `edgeFalloffT` is the eased 0..1 factor;
 * anything sampling heights for geometry that can sit outside the window
 * (ford bars/stones) must apply the SAME drop or it floats over the falloff.
 */
const EDGE_FALL_M = 256;
const EDGE_DROP_H = 14;

/**
 * Trodden town earth. Warm, desaturated, and clearly browner than any grass
 * biome, so the pale street ribbons laid over it read as PAVING rather than as
 * lighter grass. Deliberately NOT the street tint — ground and paving must
 * separate, which is the same rule the 2D map and the 3D minimap follow.
 */
// Reflectance of dry trodden loam, about 0.2 (agora-257c, 2026-10-28). It was
// [0.42, 0.36, 0.27], about 0.38: brighter than any bare earth outdoors, so the
// wards between the streets read as large flat pale sheets.
const TOWN_FLOOR_RGB: [number, number, number] = [0.23, 0.195, 0.145];

/** How far past the town ring the bare ground fades back to wild biome. */
const TOWN_FLOOR_FEATHER_M = 26;

/**
 * How completely the town overrides its biome. Below 1 so a town on moor,
 * marsh or red desert keeps a trace of where it stands instead of every
 * settlement in the world sharing one identical brown.
 */
const TOWN_FLOOR_STRENGTH = 0.88;

function edgeFalloffT(
  worldX: number,
  worldZ: number,
  extentX: number,
  extentZ: number,
): number {
  const ox = Math.max(0, -worldX, worldX - extentX);
  const oz = Math.max(0, -worldZ, worldZ - extentZ);
  if (ox <= 0 && oz <= 0) return 0;
  const t = Math.min(1, Math.hypot(ox, oz) / EDGE_FALL_M);
  return t * (2 - t);
}

/**
 * Ground-mode steepness → [0,1], CALIBRATED to agree with chunkGeometry's
 * normal-derived `1 − n·up` convention on a linear ramp.
 *
 * The mesh reads slope off the flat-shaded vertex normal: for a plane of world
 * gradient G (rise-meters / run-meters), `ny = 1/√(1+G²)` so its convention is
 * `slope01 = 1 − cos(atan(G))`. Here we approximate that with a linear
 * `min(1, G·SLOPE01_SCALE)`; picking SLOPE01_SCALE ≈ 1 − 1/√2 makes the two
 * match at a 45° ramp (G = 1) and stay within ±0.1 across the ~30–60° band
 * where the rock blend actually acts. See groundChunkLoader.test.ts.
 */
const SLOPE01_SCALE = 0.2929;

/**
 * Per-vertex steepness in [0,1] from the chunk's own encoded-height grid
 * (Task 10 MOUNTAINS — re-enables the written-but-bypassed slope→rock blend in
 * ground mode). Central finite difference of neighbor heights, converted to a
 * world-space rise/run so it is resolution-independent, then scaled to the
 * mesh's `1 − ny` convention (SLOPE01_SCALE). Edge vertices lack a neighbor on
 * one side; the index clamp degrades those to a (halved) one-sided difference —
 * a slight under-read of slope exactly where chunk skirts already hide the seam.
 */
export function groundSlope01(
  heights: Float32Array,
  i: number,
  j: number,
  resolution: number,
): number {
  if (resolution < 2) return 0;
  const spacingM = WORLD3D_CONFIG.CHUNK_WORLD_SIZE / (resolution - 1);
  const mPerH = heightToMeters(1) - heightToMeters(0); // heightToMeters is linear
  const at = (ii: number, jj: number): number => {
    const ci = ii < 0 ? 0 : ii >= resolution ? resolution - 1 : ii;
    const cj = jj < 0 ? 0 : jj >= resolution ? resolution - 1 : jj;
    return heights[cj * resolution + ci];
  };
  const run = 2 * spacingM;
  const gx = ((at(i + 1, j) - at(i - 1, j)) * mPerH) / run;
  const gz = ((at(i, j + 1) - at(i, j - 1)) * mPerH) / run;
  const grad = Math.hypot(gx, gz); // world rise/run, dimensionless
  return Math.min(1, grad * SLOPE01_SCALE);
}

/**
 * Sample one chunk of ground terrain: vertex (i, j) sits at world meters
 * (cxÂ·S + i/(resâˆ’1)Â·S), mapped to fractional artifact cells at 1.524 m per
 * cell, with bilinear height interpolation and nearest-cell biomes.
 */
export function sampleGroundChunk(
  ground: GroundWorld,
  cx: number,
  cy: number,
  resolution: number,
): ChunkData {
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const { cols, rows, heights: H, biomeIds } = ground;

  const clampX = (v: number) => Math.max(0, Math.min(cols - 1, v));
  const clampY = (v: number) => Math.max(0, Math.min(rows - 1, v));
  const h = (xx: number, yy: number) => H[yy * cols + xx] ?? 0;

  const HAZE_RGB: [number, number, number] = [0.64, 0.67, 0.64];
  // The town's own rings, reused as the bare-ground mask (see the town-floor
  // blend in pass 2). Empty for a window with no settlement in it.
  const townFloors = ground.townKeepOuts ?? [];
  const extentX = cols * GROUND_METERS_PER_CELL;
  const extentZ = rows * GROUND_METERS_PER_CELL;

  const heights = new Float32Array(resolution * resolution);
  const outBiomes: string[] = new Array(resolution * resolution);
  const biomeColors = new Float32Array(resolution * resolution * 3);
  // Per-vertex edge falloff, carried to the color pass for the haze blend.
  const edgeTs = new Float32Array(resolution * resolution);
  // Per-vertex still-water wetness (1 under a pool, 0.5 at its margin), for
  // the color pass: a pool lies on a mud bed inside a band of wet soil.
  const wets = new Float32Array(resolution * resolution);
  const stillLevels = stillWaterLevels(ground);
  // Snow line for this window (Task 10), resolved once in makeGroundWorld;
  // anchor-less/legacy builds fall back to the temperate baseline.
  const snowLineH = ground.snowLineH ?? SNOW_LINE_H;

  // Pass 1: heights + biomes + edge falloff. Colors follow in a second pass so
  // per-vertex SLOPE can read the finished neighbor heights (central difference).
  for (let j = 0; j < resolution; j++) {
    const tz = resolution === 1 ? 0 : j / (resolution - 1);
    const worldZ = (cy + tz) * S;
    const gy = clampY(worldZ / GROUND_METERS_PER_CELL);
    for (let i = 0; i < resolution; i++) {
      const txr = resolution === 1 ? 0 : i / (resolution - 1);
      const worldX = (cx + txr) * S;
      const gx = clampX(worldX / GROUND_METERS_PER_CELL);

      // Bilinear height over the 5-ft cell grid
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const x1 = clampX(x0 + 1);
      const y1 = clampY(y0 + 1);
      const fx = gx - x0;
      const fy = gy - y0;
      const top = h(x0, y0) * (1 - fx) + h(x1, y0) * fx;
      const bot = h(x0, y1) * (1 - fx) + h(x1, y1) * fx;
      let height = top * (1 - fy) + bot * fy;

      // PAST THE WINDOW (2026-10-27, agora-257c): the clamped read above
      // repeats the border row, so with far shells every chunk past the
      // window was a flat plateau lying over the shell ("large flat
      // polygons"). Take the shell's own surface there, lifted by its tuck:
      // at the border the shell is the window height minus the tuck, so the
      // ground stays continuous, and beyond it the ground follows the region.
      //
      // THEN UNDER THE SHELL (2026-10-28): lifted by the tuck all the way out,
      // this ground lay 0.7 m over the shell 500 to 1000 m from the camera,
      // closer than the depth buffer can tell apart there, and the two
      // z-fought as a dark noisy band along the horizon (Remy's walk). Past
      // the border the ground now sinks OUTSIDE_SINK_M under the shell over
      // OUTSIDE_SINK_RAMP_M, so the shell alone draws the land beyond.
      if (ground.farShells && (worldX < 0 || worldZ < 0 || worldX > extentX || worldZ > extentZ)) {
        const outsideM = Math.hypot(
          Math.max(-worldX, 0, worldX - extentX),
          Math.max(-worldZ, 0, worldZ - extentZ),
        );
        const sink = Math.min(1, outsideM / OUTSIDE_SINK_RAMP_M) * (OUTSIDE_SINK_M + FAR_SHELL_TUCK_M);
        height = metersToHeight(farShellHeightAtM(ground.farShells.region, worldX, worldZ) + FAR_SHELL_TUCK_M - sink);
      }

      // Out-of-window falloff (eased) — 0 inside the artifact, 1 at
      // EDGE_FALL_M past its border. With far shells the world CONTINUES past
      // the border (the region ring is seam-blended to these exact edge
      // heights), so the drop is retired; legacy shell-less worlds keep it.
      const edgeT = ground.farShells
        ? 0
        : edgeFalloffT(worldX, worldZ, extentX, extentZ);
      if (edgeT > 0) {
        height = Math.max(0, height - EDGE_DROP_H * edgeT);
      }

      // POND HOLLOWS (agora-257c, 2026-10-28). A chunk vertex stands every
      // 8 m or more, a pond's outline is traced on the 1.5 m grid, and a
      // coarse triangle between two dry vertices ran straight across a pond
      // as a ridge: still water read as flat pale sheets with straight cut
      // edges (Remy's walk). A vertex now looks across its own share of the
      // grid (half a vertex spacing each way); if still water covers at least
      // POND_HOLLOW_MIN_SHARE of it, the vertex sinks POND_HOLLOW_M under that
      // water. The coarse ground then stays under the pond across its whole
      // outline, and the water's own contour draws the shore at every LOD.
      // The share keeps a puddle from sinking a crater: with any wet cell, a
      // 3 m pool on 12,6 sat in a dark 16 m hollow of mud.
      let hollow = false;
      if (stillLevels) {
        const reach = Math.ceil(S / Math.max(1, resolution - 1) / 2 / GROUND_METERS_PER_CELL);
        const cx0 = Math.round(gx), cy0 = Math.round(gy);
        let lowest = Number.POSITIVE_INFINITY;
        let wetCells = 0;
        for (let dy = -reach; dy <= reach; dy++) {
          for (let dx = -reach; dx <= reach; dx++) {
            const level = stillLevels[clampY(cy0 + dy) * cols + clampX(cx0 + dx)];
            if (Number.isNaN(level)) continue;
            wetCells += 1;
            if (level < lowest) lowest = level;
          }
        }
        const share = wetCells / ((2 * reach + 1) * (2 * reach + 1));
        const floor = lowest - metersToHeight(POND_HOLLOW_M);
        if (share >= POND_HOLLOW_MIN_SHARE && floor < height) {
          height = floor;
          hollow = true;
        }
      }

      const idx = j * resolution + i;
      heights[idx] = height;
      edgeTs[idx] = edgeT;

      const bx = Math.round(gx);
      const by = Math.round(gy);
      const biomeId = biomeIds[clampY(by) * cols + clampX(bx)] ?? "plains";
      outBiomes[idx] = biomeId;
      if (stillLevels) {
        // Under water when a nearby height point's still-water level stands
        // over this vertex; at the margin when one stands within a cell of it.
        let wet = 0;
        for (let dy = -1; dy <= 1 && wet < 1; dy++) {
          for (let dx = -1; dx <= 1 && wet < 1; dx++) {
            const level = stillLevels[clampY(by + dy) * cols + clampX(bx + dx)];
            if (Number.isNaN(level)) continue;
            if (dx === 0 && dy === 0 && level > height) wet = 1;
            else wet = Math.max(wet, 0.5);
          }
        }
        // A pond hollow is wet ground even where its own cell is dry.
        wets[idx] = hollow ? Math.max(wet, 0.5) : wet;
      }
    }
  }

  // Pass 2: per-vertex tint. Uses the RAW encoded height (the relief-shading
  // unit-bug fix — was `height / 100`, which collapsed the shade swing to ~2%)
  // and the ground-mode slope (re-enabling the written slope→rock blend), then
  // caps high country with snow, and finally fades the window edge to haze.
  for (let j = 0; j < resolution; j++) {
    for (let i = 0; i < resolution; i++) {
      const idx = j * resolution + i;
      const height = heights[idx];
      const slope01 = groundSlope01(heights, i, j, resolution);
      // THE RIVER HALO (2026-10-27, agora-257c): a `water` cell's ground took
      // the water-biome BLUE, and the GPU blends vertex colors across each
      // triangle, so blue spread 8 m (near) to 32 m (far chunks) past every
      // river bank on every tile. The water meshes draw the water; the ground
      // under and beside it is a wet riverbed, so it takes that color here.
      const vertexBiome = outBiomes[idx] === "water" ? "riverbed" : outBiomes[idx];
      let [r, g, b] = biomeColor(vertexBiome, height, slope01);
      // STILL WATER'S BED (agora-257c, 2026-10-28): a pool lay on bright grass,
      // so the water read as a pale sheet on a lawn ("weird water spots").
      // Under a pool the ground is the same wet silt as a river bed; at its
      // margin, half way to it.
      const wet = wets[idx];
      if (wet > 0) {
        const [br, bg, bb] = biomeColor("riverbed", height, slope01);
        r += (br - r) * wet;
        g += (bg - g) * wet;
        b += (bb - b) * wet;
      }

      // Snow cap: blend toward SNOW_RGB above the (latitude-banded) snow line.
      // Steep faces shed snow (2026-07-21): scale the blend down with slope so
      // crags and cliff walls stay rock — a summit window above the line reads
      // as snowfields broken by dark faces, not a featureless white blanket.
      if (height >= snowLineH) {
        // slope01 is ~0.29 at 45° (SLOPE01_SCALE), so ×3.2 zeroes snow there:
        // gentle fields stay white, 25°+ faces break through as rock.
        const shed = Math.max(0, 1 - slope01 * 3.2);
        const t = Math.min(1, (height - snowLineH) / SNOW_BAND) * shed;
        r += (SNOW_RGB[0] - r) * t;
        g += (SNOW_RGB[1] - g) * t;
        b += (SNOW_RGB[2] - b) * t;
      }

      // TOWN FLOOR (2026-08-24, Remy: "what's all that GREEN bleeding through").
      //
      // A town's ground was whatever biome it stood on — pasture. Measured on
      // Hafting, 49.4% of the floor inside the built radius had NOTHING painted
      // on it: street ribbons covered 30%, buildings 21%, and the rest rendered
      // as bright meadow grass between the houses. That is not only wrong in
      // itself; it is why the streets stopped reading. Every one of them was
      // present in the bake (0 of 89 dropped), but a pale ribbon with vivid
      // grass on both sides has nothing to separate it from its surroundings,
      // so the network broke into disconnected strips.
      //
      // Feet wear ground bare. Inside the town the biome tint blends toward
      // trodden earth, feathering out over TOWN_FLOOR_FEATHER_M so the town does
      // not end on a hard contour. `townClearance` returns 0 inside the ring and
      // ramps to 1 across the margin, so `1 - clearance` is the town mask — the
      // same ring the vegetation keep-out already uses, so bare ground and
      // cleared trees can never disagree about where the town is.
      if (townFloors.length > 0) {
        const tz2 = resolution === 1 ? 0 : j / (resolution - 1);
        const tx2 = resolution === 1 ? 0 : i / (resolution - 1);
        const wx = (cx + tx2) * S;
        const wz = (cy + tz2) * S;
        const townT = 1 - townClearance(wx, wz, townFloors, TOWN_FLOOR_FEATHER_M);
        if (townT > 0) {
          const t = townT * TOWN_FLOOR_STRENGTH;
          r += (TOWN_FLOOR_RGB[0] - r) * t;
          g += (TOWN_FLOOR_RGB[1] - g) * t;
          b += (TOWN_FLOOR_RGB[2] - b) * t;
        }
      }

      // Window edge → haze (atmospheric fade of the falling-away horizon).
      const edgeT = edgeTs[idx];
      if (edgeT > 0) {
        const hz = edgeT * 0.65;
        r += (HAZE_RGB[0] - r) * hz;
        g += (HAZE_RGB[1] - g) * hz;
        b += (HAZE_RGB[2] - b) * hz;
      }
      biomeColors[idx * 3] = r;
      biomeColors[idx * 3 + 1] = g;
      biomeColors[idx * 3 + 2] = b;
    }
  }

  // A level floor can overhang the coarser triangle mesh on a sloping
  // bank. Fit the existing plinths down to both terrain representations,
  // leaving the saved building, floor datum and door openings unchanged.
  const drawnParts = (b: GroundWorld["buildings"][number]): SitePart[] => {
    if (!b.parts?.length || b.cornersM.length !== 4 || b.waterfront?.piles) return b.parts;
    const stone = b.parts.find(p => p.materialDetailKind === "foundation");
    if (!stone) return b.parts;
    const frame = {
      ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM,
      surfaceY: b.waterfront?.baseY ?? groundSurfaceY(ground, b.xM, b.zM),
    };
    const grid = { cx, cy, resolution, heights };
    const footings: SitePart[] = [];
    const parts = b.parts.map(p => {
      const wall = p.tag === "exterior" && !p.cellarRole;
      if ((!wall && p.materialDetailKind !== "foundation") || (p.baseY ?? 0) !== 0) return p;
      let low = frame.surfaceY;
      const steps = Math.max(1, Math.ceil(Math.max(p.w, p.d) / .75));
      for (let i=0;i<=steps;i++) for (const edge of [-.5,.5]) {
        const f = i / steps - .5;
        const {x,z} = sitePartScenePosition({
          x: p.x+p.w*(p.w>=p.d ? f : edge), z: p.z+p.d*(p.w>=p.d ? edge : f), h: 0,
        },frame);
        low = Math.min(low,groundSurfaceY(ground,x,z),surfaceHeightAt(grid,x/WORLD3D_CONFIG.METERS_PER_CELL,z/WORLD3D_CONFIG.METERS_PER_CELL));
      }
      const depth = frame.surfaceY-low+.12;
      if (wall) {
        // The narrow facing stones stop short of the corner timbers.
        // Support the wall itself too, without filling a cellar or an entry.
        if (depth > .14) footings.push({...stone, x:p.x, z:p.z, w:p.w, d:p.d, baseY:-depth, h:depth});
        return p;
      }
      return {...p,baseY:-depth,h:p.h+depth};
    });
    return parts.concat(footings);
  };

  // The resident receipt covers the complete source layout. Fit the
  // drawing and its walk surfaces together here, leaving that source intact.
  const villageSpans = ground.decks.filter(d => d.bankConnectionBurgId !== undefined);
  const drawingRoads = villageSpans.length ? bridgeLandingRoads(ground.roads,villageSpans) : ground.roads;

  // The display grid stays coarse; water receives its own copied fine bed.
  return attachRibbonBed(ground, {
    cx,
    cy,
    resolution,
    heights,
    biomeIds: outBiomes,
    biomeColors,
    rivers: ground.rivers.flatMap((r) => clipGroundPolylineToChunk(r, cx, cy)),
    roads: drawingRoads.flatMap((r) => clipGroundPolylineToChunk(r, cx, cy)),
    plazas: (ground.plazas ?? []).flatMap((p) => {
      const clipped = clipPolygonToChunk(p.pointsM, cx, cy);
      return clipped.length >= 3 ? [{ points: clipped.map((q) => pseudoGrid(q.x, q.z)) }] : [];
    }),
    walls: [...ground.walls, ...(ground.retainingWalls ?? [])].flatMap((w) => clipGroundPolylineToChunk(w, cx, cy)),
    // Water comes from two sources, because neither covers the other:
    //   - the LAND (waterRuns): hollows that fill and streams that collect,
    //     worked out by hydrology from the terrain itself;
    //   - the TOWN PLAN (waterBodies): the river the 2D town plan draws, with
    //     its bridges. Hydrology cannot invent that river — a town window is
    //     small and flat, so flow never builds up — and dropping these quads
    //     left burg Epicea with a river on its map and none in the world.
    // The quads' width is now capped (TOWN_RIVER_MAX_HALF_WIDTH_FT); their old
    // town-span share is what made the 52 m slabs.
    lakes: [
      ...waterRegionLakesForChunk(ground, cx, cy),
      ...ground.waterBodies.flatMap((b) => {
        // The region ribbon draws this channel; a second sheet here would
        // stand at another height on the same river.
        if (b.drawnByRiverRibbon) return [];
        const clipped = clipPolygonToChunk(b.pointsM, cx, cy);
        if (clipped.length < 3) return [];
        // The centerline is NOT clipped: a chunk can hold a slice of channel
        // whose nearest centerline points lie in the neighbouring chunk, and
        // dropping them would step the water height at every chunk seam.
        const centerline = b.centerlineM?.map((p) => {
          const g = pseudoGrid(p.x, p.z);
          return { x: g.x, y: g.y, surfaceY: p.surfaceY };
        });
        // The body's fill samples (2026-10-30): see townWaterFill.
        const fill = townWaterFill(ground, clipped);
        return [
          {
            points: fill.points.map((p) => pseudoGrid(p.x, p.z)),
            bedY: fill.bedY,
            interior: fill.interior.map((p) => pseudoGrid(p.x, p.z)),
            interiorBedY: fill.interiorBedY,
            surfaceY: b.surfaceY,
            kind: b.kind,
            ...(centerline?.length ? { centerline } : {}),
          },
        ];
      }),
    ],
    decks: ground.decks.flatMap((d) => {
      // A constructed approach may enter a neighboring chunk before the span.
      // Keep its source frame intact and clip the finished construction there.
      const footprint = d.approachProfile ? bridgeApproachFootprint(d.approachProfile) : d.cornersM;
      const clipped = clipPolygonToChunk(footprint, cx, cy);
      // A shortened dock on the cliff next to a village span can stop
      // before reaching water. Reject it in the mesh and collision data.
      // These small-boat allowances are a visual placement rule only.
      if (clipped.length >= 3 && d.kind === "dock" && d.cornersM.length === 4 && villageSpans.length) {
        const [, , a, b] = d.cornersM;
        // A deep tip alone does not make a berth. Keep a small boat's
        // width clear of the entire span, including the space between piers.
        const berthWidthM = 2;
        if (villageSpans.some(span => [a,b].some(tip =>
          pointInPolygonXZ(tip.x, tip.z, span.cornersM) ||
          span.cornersM.some((p,i,ring) =>
            segmentProjection(tip.x, tip.z, p, ring[(i+1) % ring.length]).distanceSq < berthWidthM ** 2)
        ))) return [];
        const x = (a.x+b.x)/2, z = (a.z+b.z)/2;
        if (villageSpans.some(s => s.cornersM.some(p => Math.hypot(p.x-x,p.z-z) < 16))) {
          const water = riverWaterlineForRuns(ground.rivers, x, z);
          if (water === undefined || d.topY-water > .8 || d.topY <= water || water-groundSurfaceY(ground,x,z) < .6) return [];
        }
      }
      // Carry the deck kind (TG5) and any per-deck tint through so the
      // geometry can color each deck (ford wet/dry strips, stone jitter).
      return clipped.length >= 3
        ? [
            {
              points: clipped.map((p) => pseudoGrid(p.x, p.z)),
              // Keep one authored bridge frame across clipped chunks. The mesh
              // clips finished faces; source corners, height and style stay intact.
              ...(d.kind === 'bridge' ? { sourcePoints: d.cornersM.map((p) => pseudoGrid(p.x, p.z)) } : {}),
              topY: d.topY,
              kind: d.kind,
              ...(d.approachProfile ? { approachProfile: d.approachProfile } : {}),
              detail: d.detail,
              color: d.color,
            },
          ]
        : [];
    }),
    // Road-gate gatehouses whose center falls in this chunk (sampler
    // convention, same as sites). Positions ride the pseudo-grid trick; the
    // meters→grid conversion is a UNIFORM scale (÷ METERS_PER_CELL on both
    // axes), so angleRad passes through unchanged.
    gatehouses: [
      ...ground.gatehouses
        .filter((g) => inChunk(g.xM, g.zM, cx, cy))
        .map((g) => ({
          ...pseudoGrid(g.xM, g.zM),
          angleRad: g.angleRad,
          gapHalfM: g.gapHalfM,
          form: g.form,
          colorHex: g.colorHex,
        })),
      // Water gates ride the same render list as their own form.
      ...(ground.waterGates ?? [])
        .filter((g) => inChunk(g.xM, g.zM, cx, cy))
        .map((g) => ({
          ...pseudoGrid(g.xM, g.zM),
          angleRad: g.angleRad,
          gapHalfM: g.gapHalfM,
          form: "waterGate" as const,
          colorHex: g.colorHex,
        })),
    ],
    // Sites whose center falls in this chunk (sampler convention):
    // town markers (label + keep box) and the town plan's building plots
    // as small 'ruin' boxes. Positions ride the pseudo-grid trick.
    sites: [
      ...ground.towns
        .filter((t) => inChunk(t.xM, t.zM, cx, cy))
        .map((t) => ({
          id: `wf-town-${t.burgId}`,
          kind: "town" as const,
          // Nameplates prefer `name` over the "Town - <id>" fallback text.
          name: t.name,
          position: pseudoGrid(t.xM, t.zM),
          footprint: [],
          walled: false,
          population: undefined,
          surfaceY: groundSurfaceY(ground, t.xM, t.zM),
          // The plot buildings ARE the town at this scale — keep the
          // nameplate, drop the population-scaled marker cube.
          markerOnly: true,
        })),
      ...ground.buildings
        .filter((b) => inChunk(b.xM, b.zM, cx, cy))
        .map((b) => ({
          id: b.id,
          kind: "ruin" as const,
          position: pseudoGrid(b.xM, b.zM),
          // 4-corner footprint → siteGeometry builds the oriented box
          // sized by the plot's true edges (pseudo-grid like everything)
          footprint: b.cornersM.map((c) => pseudoGrid(c.x, c.z)),
          walled: false,
          population: undefined,
          surfaceY: b.waterfront?.baseY ?? groundSurfaceY(ground, b.xM, b.zM),
          heightM: b.heightM,
          role: b.role,
          colorHex:
            b.wallColorHex ?? (b.role === "market" ? "#c8923f" : "#b09a72"), // legacy-compat for unstyled producers, not a style fallback
          roofForm: b.roofForm,
          roofColorHex: b.roofColorHex,
          chimney: b.chimney,
          // One label per settlement (the town marker) — not one per house.
          unlabeled: b.unlabeled ?? true,
          name: b.name,
          labelRangeM: b.labelRangeM ?? 20,
          // Seamless interior parts (meters, site-local) — when present the
          // renderer builds walls instead of a solid box.
          parts: drawnParts(b),
          wallWidthM: b.wallWidthM,
          wallDepthM: b.wallDepthM,
          // Solved roof (BGv2 Task 5): present only when the plan resolved a
          // style; when set, the renderer draws it and skips the legacy prism.
          solvedRoof: b.solvedRoof,
          ...(b.roofPolicy ? { roofPolicy: b.roofPolicy } : {}),
          // Living-interiors live clock: carry the baked schedule + occupant
          // packets + plan-feet frame through to the render side (undefined for
          // unpopulated plots).
          litHours: b.litHours,
          hearthHours: b.hearthHours,
          occupants: b.occupants,
          interiorWidthFt: b.interiorWidthFt,
          interiorDepthFt: b.interiorDepthFt,
          interiorOriginXFt: b.interiorOriginXFt,
          interiorOriginYFt: b.interiorOriginYFt,
          frontDoorOffsetX: b.frontDoorOffsetX,
          frontDoorOffsetZ: b.frontDoorOffsetZ,
        })),
      // Mapped occupants (NPCs): these show where keepers or townsfolk are
      // standing inside their buildings during working/home hours. We guard this
      // with a fallback to an empty array in case the ground data was mocked
      // without rosters.
      ...(ground.occupants || [])
        .filter((o) => inChunk(o.xM, o.zM, cx, cy))
        .map((o) => ({
          id: `wf-occ-${o.burgId}-${o.occupantId}`,
          kind: "landmark" as const,
          position: pseudoGrid(o.xM, o.zM),
          footprint: [],
          walled: false,
          population: undefined,
          surfaceY: groundSurfaceY(ground, o.xM, o.zM),
          // Occupant bodies are already rendered as interior parts. This
          // marker carries only the close-range roster nameplate — enriched with
          // the person's current activity (from the unified schedule) so walking
          // up reads e.g. "Mara Fen · asleep".
          markerOnly: true,
          name: o.activity
            ? `${o.name} · ${ACTIVITY_LABEL[o.activity]}`
            : o.name,
          labelRangeM: 12,
        })),
      // Mapped hostiles: these render as high-contrast red boxes on the
      // ground map and carry nameplates so the player can spot them easily.
      // We guard this with a fallback to an empty array so tests modeling
      // older or simpler ground worlds without hostile placements don't crash.
      ...(ground.hostiles || [])
        .filter((h) => inChunk(h.xM, h.zM, cx, cy))
        .map((h) => ({
          id: h.id,
          kind: "monster" as const,
          position: pseudoGrid(h.xM, h.zM),
          footprint: [],
          walled: false,
          surfaceY: groundSurfaceY(ground, h.xM, h.zM),
          name: h.name,
          labelRangeM: 15,
        })),
    ],
  });
}

function inChunk(xM: number, zM: number, cx: number, cy: number): boolean {
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  return xM >= cx * S && xM < (cx + 1) * S && zM >= cy * S && zM < (cy + 1) * S;
}

/**
 * The water sheets for one chunk, built from the ground world's wet cells.
 *
 * Each body's rows are merged into runs, clipped to the chunk rectangle, and
 * emitted as flat quads at that body's single level — so one lake reads as one
 * surface even where it crosses chunk boundaries.
 */
function waterRegionLakesForChunk(
  ground: GroundWorld,
  cx: number,
  cy: number,
): NonNullable<ChunkData["lakes"]> {
  // STILL WATER BY ITS SHORELINE (agora-257c, 2026-10-28). Pools were laid as
  // row runs of whole grid cells, so a pool's outline was a staircase of
  // squares; where the drawn ground could not hide it, a wetland pool on 17,4
  // read as a hard-edged blue blot (Remy: "weird water spots"). Each grid
  // square that touches still water is now cut along the line where the water
  // level meets the ground (marching squares, interpolated on each edge), so
  // the shore follows the land and the depth reaches 0 exactly on it.
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const m = GROUND_METERS_PER_CELL;
  const { cols, rows, heights } = ground;
  const levels = stillWaterLevels(ground);
  const out: NonNullable<ChunkData["lakes"]> = [];
  if (!levels) return out;
  // Squares whose CENTER lies in this chunk (each square is drawn once).
  const c0 = Math.max(0, Math.floor((cx * S) / m - 0.5));
  const c1 = Math.min(cols - 2, Math.ceil(((cx + 1) * S) / m - 0.5));
  const r0 = Math.max(0, Math.floor((cy * S) / m - 0.5));
  const r1 = Math.min(rows - 2, Math.ceil(((cy + 1) * S) / m - 0.5));
  const inChunkSquare = (c: number, r: number): boolean => {
    const x = (c + 0.5) * m, z = (r + 0.5) * m;
    return x >= cx * S && x < (cx + 1) * S && z >= cy * S && z < (cy + 1) * S;
  };
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      if (!inChunkSquare(c, r)) continue;
      // Corners in walk order, each with its height and its water level.
      const corners: Array<[number, number]> = [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]];
      let level = Number.NEGATIVE_INFINITY;
      for (const [cc, rr] of corners) {
        const l = levels[rr * cols + cc];
        if (!Number.isNaN(l)) level = Math.max(level, l);
      }
      if (level === Number.NEGATIVE_INFINITY) continue;
      const levelM = heightToMeters(level);
      const d = corners.map(([cc, rr]) => levelM - heightToMeters(heights[rr * cols + cc]));
      if (d.every((v) => v <= 0)) continue;
      const points: Array<{ x: number; y: number }> = [];
      const bedY: number[] = [];
      for (let k = 0; k < 4; k += 1) {
        const [ac, ar] = corners[k];
        const [bc, br] = corners[(k + 1) % 4];
        if (d[k] > 0) {
          points.push(pseudoGrid(ac * m, ar * m));
          bedY.push(levelM - d[k]);
        }
        // The shore crosses this edge: the point where depth is exactly 0.
        if ((d[k] > 0) !== (d[(k + 1) % 4] > 0)) {
          const t = d[k] / (d[k] - d[(k + 1) % 4]);
          points.push(pseudoGrid((ac + (bc - ac) * t) * m, (ar + (br - ar) * t) * m));
          bedY.push(levelM);
        }
      }
      if (points.length >= 3) out.push({ points, surfaceY: levelM, kind: "lake", bedY });
    }
  }
  return out;
}

/**
 * The still-water level at each ground height point (encoded units; NaN where
 * dry), rebuilt once per world from its row runs. A run covers the points
 * from minX / m to maxX / m - 1 on row minZ / m (waterRunsFromLevels).
 */
const stillWaterLevelCache = new WeakMap<GroundWorld, Float32Array | null>();
function stillWaterLevels(ground: GroundWorld): Float32Array | null {
  const cached = stillWaterLevelCache.get(ground);
  if (cached !== undefined) return cached;
  const runs = ground.waterRuns ?? [];
  let levels: Float32Array | null = null;
  if (runs.length > 0) {
    const m = GROUND_METERS_PER_CELL;
    levels = new Float32Array(ground.cols * ground.rows).fill(Number.NaN);
    for (const run of runs) {
      const row = Math.round(run.minZ / m);
      const from = Math.round(run.minX / m);
      const to = Math.round(run.maxX / m);
      if (row < 0 || row >= ground.rows) continue;
      for (let col = Math.max(0, from); col < Math.min(ground.cols, to); col += 1) {
        levels[row * ground.cols + col] = run.surfaceEnc;
      }
    }
  }
  stillWaterLevelCache.set(ground, levels);
  return levels;
}


/** How wide a town river runs, each side of its centerline. */
const TOWN_RIVER_HALF_WIDTH_M = 3;

/** A water gate's gap reaches this far past the river channel's edge, m. */
const WATER_GATE_SHOULDER_M = 1;

/** Cap on a town river's half-width, in feet (~6 m, so a ~12 m river). */
const TOWN_RIVER_MAX_HALF_WIDTH_FT = 20;

/**
 * The window's mean ground color (2026-10-27, agora-257c): the same per-cell
 * tint the streamed ground's vertices take, averaged over every eighth cell
 * (row-major), water left out. The far shells' low land takes it so the shell
 * beside the streamed ground matches it.
 */
function windowMeanGroundColor(biomeIds: readonly string[], heights: readonly number[]): [number, number, number] | undefined {
  let r = 0, g = 0, b = 0, n = 0;
  for (let k = 0; k < biomeIds.length; k += 8) {
    const id = biomeIds[k];
    if (!id || id === "water" || id === "ocean") continue;
    const [cr, cg, cb] = biomeColor(id, heights[k] ?? 0);
    r += cr; g += cg; b += cb; n += 1;
  }
  return n > 0 ? [r / n, g / n, b / n] : undefined;
}

/**
 * Where the water is, and how high — the land and the map together.
 *
 * Two sources, because neither alone is right:
 *   - The LAND decides standing water. Hollows fill to the height they would
 *     spill at, so a lake's flat surface falls out of the terrain rather than
 *     out of a rule, and flow accumulation finds streams where water collects.
 *   - The MAP decides a town's river course. Flow accumulation cannot find it
 *     inside a small, flat town window — switching to hydrology alone left burg
 *     Hajdured with a few ponds and no river, which is not what its atlas says.
 *     So the course is taken from the authored centerline.
 *
 * Height always comes from the land: a river cell sits just below the bank
 * beside it, which descends with the valley. That is what keeps the surface out
 * of the hillside — an earlier flat-level-per-body rule buried it under 13 m.
 */
/**
 * A building's floor is under its roof: the rain on a roof runs off to the
 * street, so no pond or stream stands on a footprint cell (2026-11-01). The
 * level settlement floor (towns build down to the river) left a market pad in
 * the Legium window 0.9 m below its neighbors' terraces, and the pond rule
 * filled it with 0.5 m of water inside the market. Removes those cells only;
 * water beside a building is unchanged.
 */
function dropRoofedWater(
  water: Map<number, number>,
  buildings: GroundWorld["buildings"],
  cols: number,
  rows: number,
): Map<number, number> {
  for (const b of buildings) {
    if (b.cornersM.length < 3) continue;
    if (b.waterfront?.piles && !b.waterfront.cellar) continue;
    // The water map is keyed by height samples, as the pads are leveled.
    for (const idx of buildingFootprintCells(cols, rows, b.cornersM, "height-sample")) water.delete(idx);
  }
  return water;
}

function resolveGroundWater(
  cols: number,
  rows: number,
  heights: number[],
  waterBodies: GroundWaterBody[],
  /** The window's biome per cell: its `water` cells (the authored river) drain the land. */
  biomeIds?: readonly string[],
): Map<number, number> {
  // PHYSICAL LIMITS FOR TERRAIN WATER (2026-10-27, agora-257c). The defaults
  // made a "river" of any cell draining 60 cells (about 140 m^2 of land) and a
  // "lake" of any hollow deeper than 1e-9: every chunk of every tile carried
  // about 1,000 water vertices, flat blue floods lay beside the rivers, and
  // stair-step pieces lined the banks. A stream now needs a catchment of 5 ha,
  // and standing water a basin at least 0.5 m deep.
  const hydrology = deriveHydrology({
    cols,
    rows,
    heights,
    riverThreshold: Math.round(GROUND_STREAM_CATCHMENT_M2 / (GROUND_METERS_PER_CELL * GROUND_METERS_PER_CELL)),
    lakeMinDepthEnc: metersToHeight(GROUND_LAKE_MIN_DEPTH_M),
    lakeCatchmentRatio: biomeIds
      ? Float32Array.from(biomeIds, (b) =>
          b === "wetland" ? GROUND_WETLAND_POND_CATCHMENT_RATIO : GROUND_POND_CATCHMENT_RATIO,
        )
      : GROUND_POND_CATCHMENT_RATIO,
    // The authored river's cells are outlets: the region carves its trench as
    // a chain of pits (up to 16 m deep on gx=17, gy=4), and filled to their
    // spill height they spread flat lakes over the valley beside the river.
    outlets: biomeIds ? Uint8Array.from(biomeIds, (b) => (b === "water" ? 1 : 0)) : undefined,
  });
  const water = new Map(hydrology.water);

  // Authored river courses, rasterized from their centerlines.
  const riverCells = new Set<number>();
  for (const body of waterBodies) {
    if (body.kind !== "river" || !body.centerlineM?.length) continue;
    // A ribbon-drawn channel gets no flat hydrology sheet: one connected body
    // takes ONE level, which cannot follow a river that falls through a town.
    if (body.drawnByRiverRibbon) continue;
    for (const idx of rasterizeChannel(
      body.centerlineM,
      TOWN_RIVER_HALF_WIDTH_M,
      cols,
      rows,
      GROUND_METERS_PER_CELL,
    )) {
      riverCells.add(idx);
    }
  }

  if (riverCells.size > 0) {
    // Resolve their heights from the banks. A synthetic wet grid lets the same
    // tested rule serve both sources.
    const wetGrid = new Array<string>(cols * rows).fill("grassland");
    for (const idx of riverCells) wetGrid[idx] = "water";
    const levels = waterLevelsByCell({
      cols,
      rows,
      biomeIds: wetGrid,
      heights,
      surfaceDropEnc: metersToHeight(WATER_SURFACE_DROP_M),
    });
    for (const [idx, level] of levels) water.set(idx, level);
  }

  return water;
}

/**
 * The fill samples of one chunk's slice of a town water body (2026-10-30).
 *
 * WHY. A town river channel arrived as its clipped outline only, and the water
 * sheet was the outline's triangulation: every vertex on the shore, where the
 * water is about 0 m deep. The depth-driven look (opacity and color per vertex)
 * then spread the shore's pale, see-through tone over the whole channel, as
 * long wedges between outline vertices; the bed, the bridge posts and the
 * bank showed through as ghosts, and a flat sheet stood over any bank lower
 * than the water. Sampled inside, the channel goes deep and dark where the bed
 * is deep, the shore fades where the bed meets the water, and a triangle over
 * dry ground can be dropped.
 *
 * WHAT. The outline split every GROUND_METERS_PER_CELL (the neighbor chunk
 * splits the shared clip edge at the same points, so the seam stays closed),
 * plus every ground grid point inside it that is not within 0.3 m of the
 * outline, each with the fine bed under it (groundSurfaceY, which carries every
 * ground edit).
 */
function townWaterFill(
  ground: GroundWorld,
  ring: Array<{ x: number; z: number }>,
): {
  points: Array<{ x: number; z: number }>;
  bedY: number[];
  interior: Array<{ x: number; z: number }>;
  interiorBedY: number[];
} {
  const m = GROUND_METERS_PER_CELL;
  const points: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const k = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / m));
    for (let j = 0; j < k; j += 1) points.push({ x: a.x + ((b.x - a.x) * j) / k, z: a.z + ((b.z - a.z) * j) / k });
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const inside = (x: number, z: number): boolean => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i], b = ring[j];
      if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
    }
    return hit;
  };
  const nearOutline = (x: number, z: number): boolean => {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const ex = b.x - a.x, ez = b.z - a.z, len2 = ex * ex + ez * ez;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / len2)) : 0;
      if (Math.hypot(x - a.x - ex * t, z - a.z - ez * t) < 0.3) return true;
    }
    return false;
  };
  const interior: Array<{ x: number; z: number }> = [];
  for (let c = Math.ceil(minX / m); c * m <= maxX; c += 1) {
    for (let r = Math.ceil(minZ / m); r * m <= maxZ; r += 1) {
      const x = c * m, z = r * m;
      if (inside(x, z) && !nearOutline(x, z)) interior.push({ x, z });
    }
  }
  return {
    points,
    bedY: points.map((p) => groundSurfaceY(ground, p.x, p.z)),
    interior,
    interiorBedY: interior.map((p) => groundSurfaceY(ground, p.x, p.z)),
  };
}

function pseudoGrid(xM: number, zM: number): { x: number; y: number } {
  return {
    x: xM / WORLD3D_CONFIG.METERS_PER_CELL,
    y: zM / WORLD3D_CONFIG.METERS_PER_CELL,
  };
}

/**
 * Sutherland–Hodgman clip of a (meters) polygon to the chunk rectangle. The
 * clip region is convex (the chunk box), so this is exact for any subject
 * polygon; returns the clipped ring (meters) or [] if nothing survives.
 */
function clipPolygonToChunk(
  poly: Array<{ x: number; z: number }>,
  cx: number,
  cy: number,
): Array<{ x: number; z: number }> {
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const minX = cx * S,
    minZ = cy * S,
    maxX = minX + S,
    maxZ = minZ + S;
  type P = { x: number; z: number };
  // inside-tests + intersection per rectangle edge (left, right, top, bottom).
  const clipEdge = (
    input: P[],
    inside: (p: P) => boolean,
    intersect: (a: P, b: P) => P,
  ): P[] => {
    const out: P[] = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const curIn = inside(cur);
      const prevIn = inside(prev);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
    }
    return out;
  };
  const lerpX = (a: P, b: P, x: number): P => ({
    x,
    z: a.z + (b.z - a.z) * ((x - a.x) / (b.x - a.x)),
  });
  const lerpZ = (a: P, b: P, z: number): P => ({
    x: a.x + (b.x - a.x) * ((z - a.z) / (b.z - a.z)),
    z,
  });
  let ring: P[] = poly.map((p) => ({ x: p.x, z: p.z }));
  ring = clipEdge(
    ring,
    (p) => p.x >= minX,
    (a, b) => lerpX(a, b, minX),
  );
  if (ring.length < 3) return [];
  ring = clipEdge(
    ring,
    (p) => p.x <= maxX,
    (a, b) => lerpX(a, b, maxX),
  );
  if (ring.length < 3) return [];
  ring = clipEdge(
    ring,
    (p) => p.z >= minZ,
    (a, b) => lerpZ(a, b, minZ),
  );
  if (ring.length < 3) return [];
  ring = clipEdge(
    ring,
    (p) => p.z <= maxZ,
    (a, b) => lerpZ(a, b, maxZ),
  );
  return ring.length >= 3 ? ring : [];
}

/**
 * Clip a ground polyline (world meters) to a chunk and convert to the
 * builders' expected shape. UNIT TRICK: road/water geometry compute
 * `point·METERS_PER_CELL − chunkOrigin` and `width·METERS_PER_CELL`, so
 * emitting points as meters ÷ METERS_PER_CELL (pseudo-grid) makes the
 * continent-scale builders produce TRUE ground meters — same reasoning as
 * the terrain path, no core changes.
 */
function clipGroundPolylineToChunk(
  line: GroundPolyline,
  cx: number,
  cy: number,
): Array<{
  points: { x: number; y: number }[];
  width: number[];
  waterlineY?: number[];
  colorHex?: string;
  alongM?: number[];
  wallTopY?: number[];
  wallBaseY?: number[];
}> {
  const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const M = WORLD3D_CONFIG.METERS_PER_CELL;
  const minX = cx * S;
  const minZ = cy * S;
  const maxX = minX + S;
  const maxZ = minZ + S;
  const inside = (p: { x: number; z: number }) =>
    p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ;

  // Segment-walk clip: inside points pass through; boundary crossings add
  // intersection points (incl. both-endpoints-outside pass-throughs).
  const out: Array<{ x: number; z: number; waterlineY?: number; widthM?: number; alongM: number; topY?: number; baseY?: number }> = [];
  const push = (p: { x: number; z: number; waterlineY?: number; widthM?: number; alongM: number; topY?: number; baseY?: number }) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 1e-6 || Math.abs(last.z - p.z) > 1e-6)
      out.push(p);
  };
  const edgeHits = (
    a: { x: number; z: number },
    b: { x: number; z: number },
  ) => {
    const hits: Array<{ t: number; x: number; z: number }> = [];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const tryEdge = (t: number) => {
      if (t <= 0 || t >= 1 || !Number.isFinite(t)) return;
      const x = a.x + dx * t;
      const z = a.z + dz * t;
      if (
        x >= minX - 1e-6 &&
        x <= maxX + 1e-6 &&
        z >= minZ - 1e-6 &&
        z <= maxZ + 1e-6
      ) {
        hits.push({ t, x, z });
      }
    };
    if (dx !== 0) {
      tryEdge((minX - a.x) / dx);
      tryEdge((maxX - a.x) / dx);
    }
    if (dz !== 0) {
      tryEdge((minZ - a.z) / dz);
      tryEdge((maxZ - a.z) / dz);
    }
    hits.sort((p, q) => p.t - q.t);
    return hits;
  };

  // Distance from the line's own start, so a road's stones and ruts run on
  // across chunk seams (ClippedPolyline.alongM).
  let alongAt = 0;
  for (let i = 0; i < line.points.length; i++) {
    const p = line.points[i];
    if (i > 0) alongAt += Math.hypot(p.x - line.points[i - 1].x, p.z - line.points[i - 1].z);
    const pointWaterlineY = line.waterlineY?.[i];
    // A town channel's width, else the river's own width here (one water, 2026-10-30).
    const pointWidthM = line.surfaceWidthM?.[i] ?? line.widthAtM?.[i];
    if (inside(p)) push({ ...p, waterlineY: pointWaterlineY, widthM: pointWidthM, alongM: alongAt, topY: line.wallTopY?.[i], baseY: line.wallBaseY?.[i] });
    if (i < line.points.length - 1) {
      for (const h of edgeHits(p, line.points[i + 1])) {
        const nextWaterlineY = line.waterlineY?.[i + 1];
        const waterlineY =
          pointWaterlineY == null || nextWaterlineY == null
            ? undefined
            : pointWaterlineY + (nextWaterlineY - pointWaterlineY) * h.t;
        const nextWidthM = line.surfaceWidthM?.[i + 1] ?? line.widthAtM?.[i + 1];
        const widthM =
          pointWidthM == null || nextWidthM == null
            ? undefined
            : pointWidthM + (nextWidthM - pointWidthM) * h.t;
        const segM = Math.hypot(line.points[i + 1].x - p.x, line.points[i + 1].z - p.z);
        const lerp = (v?: number[]) => (v?.[i] == null || v[i + 1] == null ? undefined : v[i] + (v[i + 1] - v[i]) * h.t);
        push({ x: h.x, z: h.z, waterlineY, widthM, alongM: alongAt + segM * h.t, topY: lerp(line.wallTopY), baseY: lerp(line.wallBaseY) });
      }
    }
  }

  if (out.length < 2) return [];
  const clippedWaterlineY =
    line.waterlineY && out.every((point) => point.waterlineY != null)
      ? out.map((point) => Number(point.waterlineY))
      : undefined;
  return [
    {
      points: out.map((p) => ({ x: p.x / M, y: p.z / M })),
      // The render surface extends one classified cell past each bank so the
      // water-biome terrain cannot peek out as a blue dry fringe. Physical
      // crossing/referee widths remain unchanged on GroundWorld.
      // A town channel wider than the river sets its own surface width.
      width: out.map(
        (point) =>
          ((point.widthM ?? line.widthM) +
            (line.sourceKind === "river"
              ? RIVER_SURFACE_BANK_OVERDRAW_M * 2
              : 0)) /
          M,
      ),
      ...(clippedWaterlineY ? { waterlineY: clippedWaterlineY } : {}),
      alongM: out.map((p) => p.alongM),
      // GG-613: a retaining wall's own top and base ride through to the mesh.
      ...(line.wallTopY && line.wallBaseY && out.every((p) => p.topY != null && p.baseY != null)
        ? { wallTopY: out.map((p) => p.topY!), wallBaseY: out.map((p) => p.baseY!) }
        : {}),
      // Style-family tint (e.g. wall runs) rides through so wallGeometry can
      // vertex-color the extruded barrier per town.
      colorHex: line.colorHex,
    },
  ];
}

/**
 * Inline (main-thread) chunk loader for ground mode â€” same shape as the
 * demo's WorldData loader: (cx, cy) â†’ ChunkMeshBundle promise.
 */
export function createGroundChunkLoader(
  local: LocalArtifact,
  seed: number,
  region?: RegionArtifact,
  opts: MakeGroundWorldOptions & { treeSourceKey?: string } = {},
) {
  const ground = makeGroundWorld(local, seed, region, opts);
  return {
    ground,
    loader: buildGroundLoaderFromWorld(ground, opts),
  };
}

/**
 * Build the per-chunk mesh loader for an ALREADY-assembled GroundWorld.
 *
 * Split out of `createGroundChunkLoader` for staged 3D entry: a worker assembles
 * the `ground` data (which crosses the worker boundary as plain structured-clone
 * data) and the main thread rebuilds this cheap closure from it. The closure
 * captures only `ground`; both `sampleGroundChunk` and `buildGroundVegetation`
 * are pure functions of it, so a rebuilt loader is identical to the one
 * `createGroundChunkLoader` returns.
 */
export function buildGroundLoaderFromWorld(
  ground: GroundWorld,
  options: { treeSourceKey?: string } = {},
): (cx: number, cy: number, lod?: LodTier) => Promise<ChunkMeshBundle> {
  const treeSourceKey = options.treeSourceKey;
  if (treeSourceKey !== undefined && (typeof treeSourceKey !== 'string' || !treeSourceKey.trim()))
    throw new Error('Tree source key must be a nonempty string');
  // Snapshot the declaration once; changing caller options cannot relabel a source.
  // Inline and worker APIs share the same pure mesh assembly and samplers.
  // Calling the leaf directly avoids importing the worker wrapper back here.
  // Honors the requested LOD tier's resolution (W3D-G10 / T7): distant chunks
  // build coarser, near ones stay full-detail.
  return async (
    cx: number,
    cy: number,
    lod?: LodTier,
  ): Promise<ChunkMeshBundle> =>
    buildGroundChunkMesh(ground, {
      cx,
      cy,
      resolution: resolutionForLod(lod),
      ...(treeSourceKey !== undefined ? { treeSourceKey } : {}),
    }, { sampleGroundChunk, buildGroundVegetation });
}

// ============================================================================
// Terrain Patch Extraction
// ============================================================================
// This function extracts a 40x30 local region centered at the player's world
// meters position (playerX, playerZ) from the GroundWorld object. It samples
// elevations, determines biomes, detects obstacle collisions (features), and
// maps buildings/seamless interiors directly onto the BattleMap 3D tiles.
// ============================================================================

/** Squared distance from one world point to a finite polyline segment. */
function pointSegmentDistanceSq(
  px: number,
  pz: number,
  a: { x: number; z: number },
  b: { x: number; z: number },
): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz;
  if (lengthSq <= 1e-9) return (px - a.x) ** 2 + (pz - a.z) ** 2;

  const t = Math.max(
    0,
    Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lengthSq),
  );
  const nearestX = a.x + dx * t;
  const nearestZ = a.z + dz * t;
  return (px - nearestX) ** 2 + (pz - nearestZ) ** 2;
}

/**
 * Resolve the WorldForge road footprint intersecting a five-foot referee cell.
 *
 * The half-cell diagonal expands the centerline radius just enough to include
 * cells touched at a corner. This avoids diagonal one-cell holes while keeping
 * the road width authored by the source run, not by the battle-map painter.
 */
function worldforgeRoadSurfaceAt(
  roads: GroundPolyline[],
  wx: number,
  wz: number,
): BattleMapSurface | undefined {
  const tileReachM = GROUND_METERS_PER_CELL * Math.SQRT1_2;

  for (let sourceIndex = 0; sourceIndex < roads.length; sourceIndex += 1) {
    const road = roads[sourceIndex];
    const hitRadiusM = Math.max(0, road.widthM / 2) + tileReachM;
    const hitRadiusSq = hitRadiusM * hitRadiusM;

    for (let pointIndex = 1; pointIndex < road.points.length; pointIndex += 1) {
      if (
        pointSegmentDistanceSq(
          wx,
          wz,
          road.points[pointIndex - 1],
          road.points[pointIndex],
        ) <= hitRadiusSq
      ) {
        return {
          kind: "road",
          source: "worldforge-road",
          sourceRole:
            road.sourceKind === "region-road"
              ? "regional-route"
              : road.sourceKind === "town-street"
                ? "town-street"
                : "unclassified",
          sourceIndex,
          widthMeters: road.widthM,
        };
      }
    }
  }

  return undefined;
}

/** Resolve a source crossing footprint touching one five-foot referee cell. */
function worldforgeCrossingAt(
  crossings: GroundCrossing[],
  wx: number,
  wz: number,
): BattleMapCrossing | undefined {
  const tileReachM = GROUND_METERS_PER_CELL * Math.SQRT1_2;

  for (const crossing of crossings) {
    const dx = wx - crossing.xM;
    const dz = wz - crossing.zM;
    const along = dx * crossing.roadDirection.x + dz * crossing.roadDirection.z;
    const across =
      dx * -crossing.roadDirection.z + dz * crossing.roadDirection.x;
    if (
      Math.abs(along) <= crossing.spanM / 2 + tileReachM &&
      Math.abs(across) <= crossing.widthM / 2 + tileReachM
    ) {
      return {
        kind: crossing.kind,
        source: "worldforge-crossing",
        sourceCrossingId: crossing.id,
        ...(crossing.roadSourceIndex == null
          ? {}
          : { roadSourceIndex: crossing.roadSourceIndex }),
        ...(crossing.riverSourceIndex == null
          ? {}
          : { riverSourceIndex: crossing.riverSourceIndex }),
        roadDirection: {
          x: crossing.roadDirection.x,
          y: crossing.roadDirection.z,
        },
        riverDirection: {
          x: crossing.riverDirection.x,
          y: crossing.riverDirection.z,
        },
        centerWorldMeters: { x: crossing.xM, z: crossing.zM },
        spanMeters: crossing.spanM,
        widthMeters: crossing.widthM,
      };
    }
  }

  return undefined;
}

// ============================================================================
// WorldForge Object Targets
// ============================================================================
// The tactical grid already paints natural features and catalog props. This
// section publishes those same source objects to spell targeting exactly once
// per source fact, preserving their world identity instead of guessing later
// from every decorated or material-bearing cell they happen to cover.
// ============================================================================

type TacticalNaturalFeatureKind = "tree" | "bush" | "boulder";

const NATURAL_FEATURE_TARGET_FACTS: Record<
  TacticalNaturalFeatureKind,
  {
    name: string;
    decoration: Exclude<BattleMapDecoration, null>;
    size: string;
    footprintRadiusM: number;
    blocksMovement: boolean;
    blocksLoS: boolean;
  }
> = {
  tree: {
    name: "Tree",
    decoration: "tree",
    size: "Large",
    footprintRadiusM: 1.2,
    blocksMovement: true,
    blocksLoS: true,
  },
  bush: {
    name: "Bush",
    decoration: "bush",
    size: "Small",
    footprintRadiusM: 0.8,
    blocksMovement: false,
    blocksLoS: false,
  },
  boulder: {
    name: "Boulder",
    decoration: "boulder",
    size: "Medium",
    footprintRadiusM: 1,
    blocksMovement: true,
    blocksLoS: true,
  },
};

const PROP_OBJECT_SIZE: Record<"S" | "M" | "L", string> = {
  S: "Small",
  M: "Medium",
  L: "Large",
};

/** Return the typed natural-feature facts only for kinds combat currently paints. */
function naturalFeatureTargetFacts(kind: string) {
  return NATURAL_FEATURE_TARGET_FACTS[kind as TacticalNaturalFeatureKind];
}

/**
 * Snap one source anchor to its nearest referee cell. A footprint may touch the
 * crop while its center sits just beyond the edge, so those objects clamp to the
 * edge cell rather than disappearing from targeting while still affecting it.
 */
function tacticalPositionForWorldAnchor(
  worldX: number,
  worldZ: number,
  playerX: number,
  playerZ: number,
  width: number,
  height: number,
  footprintRadiusM: number,
): Position | null {
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);
  const exactX = centerX + (worldX - playerX) / GROUND_METERS_PER_CELL;
  const exactY = centerY + (worldZ - playerZ) / GROUND_METERS_PER_CELL;
  const footprintCells = footprintRadiusM / GROUND_METERS_PER_CELL;

  // Refuse objects whose full footprint lies beyond the tactical crop.
  if (
    exactX < -0.5 - footprintCells ||
    exactX > width - 0.5 + footprintCells ||
    exactY < -0.5 - footprintCells ||
    exactY > height - 0.5 + footprintCells
  ) {
    return null;
  }

  return {
    x: Math.max(0, Math.min(width - 1, Math.round(exactX))),
    y: Math.max(0, Math.min(height - 1, Math.round(exactY))),
  };
}

/**
 * Find the painted cell that actually represents a natural source object.
 * Route/building precedence can deliberately erase a stale tree, so a source
 * feature only becomes targetable when at least one cell still draws it.
 */
function representedNaturalFeaturePosition(
  feature: GroundFeature,
  facts: (typeof NATURAL_FEATURE_TARGET_FACTS)[TacticalNaturalFeatureKind],
  playerX: number,
  playerZ: number,
  width: number,
  height: number,
  tiles: Map<string, BattleMapTile>,
): Position | null {
  const snapped = tacticalPositionForWorldAnchor(
    feature.xM,
    feature.zM,
    playerX,
    playerZ,
    width,
    height,
    facts.footprintRadiusM,
  );
  if (!snapped) return null;

  let nearest: { position: Position; distance: number } | null = null;
  for (
    let y = Math.max(0, snapped.y - 2);
    y <= Math.min(height - 1, snapped.y + 2);
    y += 1
  ) {
    for (
      let x = Math.max(0, snapped.x - 2);
      x <= Math.min(width - 1, snapped.x + 2);
      x += 1
    ) {
      const tile = tiles.get(`${x}-${y}`);
      if (tile?.decoration !== facts.decoration) continue;
      const wx = playerX + (x - Math.floor(width / 2)) * GROUND_METERS_PER_CELL;
      const wz =
        playerZ + (y - Math.floor(height / 2)) * GROUND_METERS_PER_CELL;
      const distance = Math.hypot(wx - feature.xM, wz - feature.zM);
      if (
        distance <= facts.footprintRadiusM &&
        (!nearest || distance < nearest.distance)
      ) {
        nearest = { position: { x, y }, distance };
      }
    }
  }
  return nearest?.position ?? null;
}

/** Build the explicit spell-target registry from represented source objects. */
function projectWorldforgeTargetableObjects(
  ground: GroundWorld,
  playerX: number,
  playerZ: number,
  width: number,
  height: number,
  tiles: Map<string, BattleMapTile>,
): TargetableMapObject[] {
  const objects: TargetableMapObject[] = [];

  // Natural features have complete mobility facts: generated vegetation is
  // rooted and generated boulders are part of the terrain, never loose loot.
  for (const feature of ground.features) {
    const facts = naturalFeatureTargetFacts(feature.kind);
    if (!facts) continue;
    const position = representedNaturalFeaturePosition(
      feature,
      facts,
      playerX,
      playerZ,
      width,
      height,
      tiles,
    );
    if (!position) continue;
    const sourceId = featureIdentityKey(feature);
    objects.push({
      id: `worldforge-${sourceId}`,
      name: facts.name,
      position,
      size: facts.size,
      isWornOrCarried: false,
      isMagical: false,
      isFixedToSurface: true,
      source: {
        kind: "worldforge-feature",
        sourceId,
        sourceKind: feature.kind,
        worldMeters: { x: feature.xM, z: feature.zM },
      },
    });
  }

  // Catalog props now publish their full target-fact envelope straight from the
  // definition: mobility (loose vs fixed), an authored weight, and a real
  // magical flag. Movement/telekinesis spells can stop treating props as
  // unknown-conservative and apply their pound limits honestly.
  for (const prop of ground.props) {
    const definition = PROPS_BY_ID.get(prop.defId);
    if (!definition) continue;
    const footprintRadiusM = propFootprintRadiusM(definition);
    const position = tacticalPositionForWorldAnchor(
      prop.xM,
      prop.zM,
      playerX,
      playerZ,
      width,
      height,
      footprintRadiusM,
    );
    if (!position) continue;
    // An admitted yard repair moves the object, not its durable identity.
    // Unmoved generated props retain their original coordinate address.
    const sourceId = propSourceId(prop);
    objects.push({
      id: `worldforge-${sourceId}`,
      name: definition.name,
      position,
      size: PROP_OBJECT_SIZE[definition.sizeClass],
      isWornOrCarried: false,
      isMagical: definition.isMagical,
      isFixedToSurface: definition.isFixedToSurface,
      weightPounds: definition.weightPounds,
      source: {
        kind: "worldforge-prop",
        sourceId,
        sourceKind: prop.defId,
        worldMeters: { x: prop.xM, z: prop.zM },
      },
    });
  }

  return objects;
}

/**
 * Project every named resident whose current source position touches the crop.
 * Multiple household members may share one cell; the map retains each identity
 * and lets the renderer cluster them instead of throwing away people here.
 */
function projectWorldforgeOccupants(
  occupants: readonly GroundOccupantProjectionInput[],
  playerX: number,
  playerZ: number,
  width: number,
  height: number,
  tiles: Map<string, BattleMapTile>,
): BattleMapWorldOccupant[] {
  const projected: BattleMapWorldOccupant[] = [];
  for (const occupant of occupants) {
    const sourcePosition = tacticalPositionForWorldAnchor(
      occupant.xM,
      occupant.zM,
      playerX,
      playerZ,
      width,
      height,
      0,
    );
    if (!sourcePosition) continue;

    // A meter-accurate resident can round onto a wall or blocking prop when the
    // five-foot referee grid discretizes a doorway or narrow interior. Keep the
    // exact source meters for provenance, but place the ambient marker on the
    // nearest legal cell so combatants never reserve an impossible location.
    const sourceTile = tiles.get(`${sourcePosition.x}-${sourcePosition.y}`);
    let position = sourcePosition;
    if (sourceTile?.blocksMovement) {
      let bestDistanceSq = Number.POSITIVE_INFINITY;
      for (const tile of tiles.values()) {
        if (tile.blocksMovement) continue;
        const dx = tile.coordinates.x - sourcePosition.x;
        const dy = tile.coordinates.y - sourcePosition.y;
        const distanceSq = dx * dx + dy * dy;
        if (
          distanceSq < bestDistanceSq ||
          (distanceSq === bestDistanceSq &&
            (tile.coordinates.y < position.y ||
              (tile.coordinates.y === position.y &&
                tile.coordinates.x < position.x)))
        ) {
          bestDistanceSq = distanceSq;
          position = tile.coordinates;
        }
      }
    }
    projected.push({
      id: `worldforge-occupant:${occupant.burgId}:${occupant.occupantId}`,
      name: occupant.name,
      position,
      activity: occupant.activity ?? "unknown",
      moving: occupant.moving ?? false,
      source: {
        kind: "worldforge-occupant",
        burgId: occupant.burgId,
        occupantId: occupant.occupantId,
        worldMeters: { x: occupant.xM, z: occupant.zM },
      },
    });
  }
  return projected;
}

/**
 * How far the water-surface fallback will look for a bank, in ground cells.
 *
 * Only used when a wet tile has no resolved run over it. Eight cells is ~12 m —
 * wide enough to find the shore of a town river or a small pond from its middle,
 * narrow enough that an open sea tile finds nothing and keeps its own reading
 * instead of inventing a surface from a coastline hundreds of meters away.
 */
const WATER_SURFACE_BANK_SEARCH_CELLS = 8;

/**
 * The WATER SURFACE height in world meters at a point, or null when the point
 * has no water over it.
 *
 * Why this exists: `groundSurfaceY` samples the terrain heightfield, which under
 * water is the SEABED. A referee tile that reports the bed is telling the player
 * a river bottom is the floor they are standing on — elevation deltas, cover
 * math, and the 2D height readout all then describe a drained channel. Water
 * tiles must report the sheet the player would swim on.
 *
 * Two sources, in the order they are trustworthy:
 *   1. `ground.waterRuns` — the resolved per-body surface the renderer draws.
 *      This is the SAME number the 3D water quad uses, so the referee grid and
 *      the visible sheet agree by construction.
 *   2. A bank-derived fallback, for a world baked before `waterRuns` existed (the
 *      field is optional) or a wet cell the run pass did not cover. It mirrors
 *      `findWaterRegions`' rule — a body sits `WATER_SURFACE_DROP_M` below the
 *      LOWEST land around it — but reads only a bounded neighborhood instead of
 *      flood-filling the whole grid per tile.
 *
 * Returns null rather than guessing when neither source answers; the caller then
 * keeps the terrain reading, which is still the best fact available.
 */
function groundWaterSurfaceY(
  ground: GroundWorld,
  wxM: number,
  wzM: number,
): number | null {
  for (const run of ground.waterRuns ?? []) {
    if (
      wxM >= run.minX &&
      wxM < run.maxX &&
      wzM >= run.minZ &&
      wzM < run.maxZ
    ) {
      return heightToMeters(run.surfaceEnc);
    }
  }

  // Bank fallback. Scan a bounded square of the biome grid for the lowest DRY
  // cell; the spill point of the body is that bank minus the surface drop.
  const { cols, rows, heights, biomeIds } = ground;
  const cx = Math.round(wxM / GROUND_METERS_PER_CELL);
  const cy = Math.round(wzM / GROUND_METERS_PER_CELL);
  let lowestBankEnc = Number.POSITIVE_INFINITY;
  for (
    let dy = -WATER_SURFACE_BANK_SEARCH_CELLS;
    dy <= WATER_SURFACE_BANK_SEARCH_CELLS;
    dy++
  ) {
    const yy = cy + dy;
    if (yy < 0 || yy >= rows) continue;
    for (
      let dx = -WATER_SURFACE_BANK_SEARCH_CELLS;
      dx <= WATER_SURFACE_BANK_SEARCH_CELLS;
      dx++
    ) {
      const xx = cx + dx;
      if (xx < 0 || xx >= cols) continue;
      const idx = yy * cols + xx;
      const biome = biomeIds[idx];
      if (biome === "water" || biome === "ocean") continue;
      const enc = heights[idx];
      if (typeof enc !== "number") continue;
      if (enc < lowestBankEnc) lowestBankEnc = enc;
    }
  }
  if (!Number.isFinite(lowestBankEnc)) return null;

  return heightToMeters(
    Math.max(0, lowestBankEnc - metersToHeight(WATER_SURFACE_DROP_M)),
  );
}

/** Optional extraction facts beyond the referee patch dimensions. */
export interface ExtractLocalTerrainPatchOptions {
  width?: number;
  height?: number;
  /** Current live-clock residents; static GroundWorld sites remain the fallback. */
  occupants?: readonly GroundOccupantProjectionInput[];
}

export function extractLocalTerrainPatch(
  ground: GroundWorld,
  playerX: number,
  playerZ: number,
  biome: BattleMapBiome,
  seed: number,
  // Fight-in-place slice 1: the referee patch is CONTEXT-SIZED at extraction
  // (fip--referee-patch-sizing subspec). Dense town fights keep the compact
  // 40×30 default (200×150 ft); open/ranged encounters extract larger — up to
  // ~120×120 cells (600×600 ft) so longbow + spell ranges fit. Referee data
  // stays tiny at any size; the 2D board pans/zooms. The player always sits at
  // the geometric center tile, so callers may pass any positive dimensions.
  options?: ExtractLocalTerrainPatchOptions,
): BattleMapData {
  const width = options?.width ?? 40;
  const height = options?.height ?? 30;
  const tiles = new Map<string, BattleMapTile>();

  // The player is placed at the center tile of the BattleMap. For the default
  // 40×30 patch this is (20, 15) — the historic center — and it scales with any
  // context-sized patch so the fight always frames the player's spot.
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);

  // ── Placement gate, BATTLEMAP profile ──────────────────────────────────────
  // The battle map is the surface where a floating crate is a referee bug, not
  // a cosmetic one: the player stands five feet from it. It therefore runs the
  // STRICTEST profile — 1.5 in contact tolerance, 0.75 contact ratio — while
  // the town and region profiles stay loose. The three never become uniform.
  //
  // `throwOnFailure` is wired and OFF, with a measured reason. Aralia renders
  // ground at 12x vertical exaggeration (world3d/config VERTICAL_EXAGGERATION),
  // so an ordinary town street reads as a 7 degree grade and wilderness relief
  // steepens in proportion. The prop catalog's tilt caps are authored for REAL
  // grades — a crate leans at most 3 degrees, a bush at most 12 — so a natural
  // scatter prop on exaggerated relief cannot meet a 1.5 in bar however it is
  // posed. Measured on seed 42: a town crop seats 184 of 194, a wilderness crop
  // 79 of 118. Turning the throw on today aborts every wilderness encounter, so
  // the failures are REPORTED loudly with their real numbers and the
  // exaggeration-versus-tilt-cap conflict goes to the catalog owner. Nothing is
  // hidden: the console line and `__araliaBattlemapGate` carry the full count.
  //
  // Ground co-deformation is off for the same evidence-led reason. Pads are
  // legal on a battle map, but in a dense dockside cluster each pad un-seats its
  // neighbors: measured 181 of 194 seated with pads, 184 of 194 without.
  const cropMarginM = GROUND_METERS_PER_CELL * 2;
  const cropMinX = playerX - (centerX + 2) * GROUND_METERS_PER_CELL - cropMarginM;
  const cropMaxX = playerX + (width - centerX + 1) * GROUND_METERS_PER_CELL + cropMarginM;
  const cropMinZ = playerZ - (centerY + 2) * GROUND_METERS_PER_CELL - cropMarginM;
  const cropMaxZ = playerZ + (height - centerY + 1) * GROUND_METERS_PER_CELL + cropMarginM;
  const cropProps = (ground.props ?? []).filter(
    (p) =>
      p.xM >= cropMinX && p.xM <= cropMaxX && p.zM >= cropMinZ && p.zM <= cropMaxZ,
  );
  const battleProbe = makeGroundWorldProbe(ground);
  const battleGate = runPropPlacementGate(cropProps, battleProbe, {
    surface: "battlemap",
    groundMutable: false,
    throwOnFailure: false,
  });
  const battlePads = battleGate.patchedSurface;
  const battleGateLine = summarizeGate("battlemap", battleGate.result);
  if (battleGate.result) {
    console.info(battleGateLine);
    (globalThis as unknown as { __araliaBattlemapGate?: unknown }).__araliaBattlemapGate = {
      summary: battleGateLine,
      seated: battleGate.result.report.passedCount,
      total: battleGate.result.report.outcomes.length,
      pads: battleGate.result.report.patches.length,
      iterations: battleGate.result.report.totalIterations,
    };
  }

  for (let ty = 0; ty < height; ty++) {
    for (let tx = 0; tx < width; tx++) {
      const tileId = `${tx}-${ty}`;

      // Compute the absolute ground world meters coordinates for this tile.
      // One tile in a BattleMap corresponds to 5 feet (1.524 meters).
      const dx = (tx - centerX) * GROUND_METERS_PER_CELL;
      const dz = (ty - centerY) * GROUND_METERS_PER_CELL;
      const wx = playerX + dx;
      const wz = playerZ + dz;

      // 1. Elevation calculation: Sample the ground surface height in meters,
      // then convert it back to the BattleMap's internal elevation units.
      // BattleMap stores relief in renderer units, so divide by the shared
      // metres-per-unit constant. TerrainMesh and the 2D player readout both
      // import this contract instead of repeating a magic 0.3 value.
      // Ground pads the battle-map gate laid are baked in HERE, so the tile the
      // referee reads is the same ground the corrected props stand on.
      const padDeltaM = battlePads
        ? battlePads.deltaAt(wx / FEET_TO_METERS, wz / FEET_TO_METERS) * FEET_TO_METERS
        : 0;
      const realHeightM = groundSurfaceY(ground, wx, wz) + padDeltaM;
      // `elevation` is `let` because a WET tile corrects it below (step 2b) to
      // the water surface. The dry reading is kept as the fallback and as the
      // bed reference the correction never drops beneath.
      let elevation = realHeightM / BATTLE_MAP_ELEVATION_METERS_PER_UNIT;

      // 2. Biome lookup: Sample the nearest biome from the GroundWorld grid.
      const bx = Math.max(
        0,
        Math.min(ground.cols - 1, Math.round(wx / GROUND_METERS_PER_CELL)),
      );
      const by = Math.max(
        0,
        Math.min(ground.rows - 1, Math.round(wz / GROUND_METERS_PER_CELL)),
      );
      const groundBiome = ground.biomeIds[by * ground.cols + bx] ?? "plains";

      // Map GroundWorld biome to a valid BattleMapTerrain value
      let terrain: BattleMapTerrain = "grass";
      if (groundBiome === "ocean" || groundBiome === "water") {
        terrain = "water";
      } else if (groundBiome === "desert") {
        terrain = "sand";
      } else if (groundBiome === "swamp" || groundBiome === "wetland") {
        terrain = "mud";
      } else if (groundBiome === "mountain" || groundBiome === "tundra") {
        terrain = "rock";
      }

      // 2b. WATER SURFACE correction. Step 1 sampled the heightfield, which under
      // water is the SEABED — so a river tile used to report the channel bottom
      // as the referee's floor height. A wet tile must carry the surface the
      // player would swim on, the same sheet the 3D renderer draws.
      //
      // Kept as a MAX against the bed reading: a resolved surface should always
      // stand above its bed, and if a stale or coarse source ever says otherwise
      // the tile falls back to the terrain rather than reporting a floor that
      // sits inside the ground. The dry branch is untouched, so land tiles keep
      // exactly the elevation they had before this correction existed.
      if (terrain === "water") {
        const waterSurfaceM = groundWaterSurfaceY(ground, wx, wz);
        if (waterSurfaceM !== null) {
          elevation = Math.max(
            elevation,
            waterSurfaceM / BATTLE_MAP_ELEVATION_METERS_PER_UNIT,
          );
        }
      }

      // Roads are source-backed surfaces laid over the base material. Ordinary
      // water suppresses them; only a Region-authored crossing receipt may
      // continue the route and make those cells traversable.
      const candidateCrossing = worldforgeCrossingAt(
        ground.crossings ?? [],
        wx,
        wz,
      );
      const candidateRoadSurface =
        terrain === "water" && !candidateCrossing
          ? undefined
          : worldforgeRoadSurfaceAt(ground.roads, wx, wz);

      // Initialize default properties for the tile
      let blocksMovement = terrain === "water";
      let blocksLoS = false;
      let decoration: BattleMapDecoration = null;

      // 3. Natural obstacles: Check if this tile overlaps any trees, bushes, or boulders
      // within reasonable collision ranges.
      if (!candidateRoadSurface && !candidateCrossing) {
        for (const f of ground.features) {
          const dist = Math.hypot(wx - f.xM, wz - f.zM);
          const featureFacts = naturalFeatureTargetFacts(f.kind);
          if (!featureFacts || dist >= featureFacts.footprintRadiusM) continue;
          decoration = featureFacts.decoration;
          if (featureFacts.blocksMovement) blocksMovement = true;
          if (featureFacts.blocksLoS) blocksLoS = true;
        }
      }

      // 3b. WAVE-1 props: a placed prop whose footprint covers this tile imprints
      // its FULL referee data (blocksMovement / blocksLoS / cover / material +
      // thickness / a fitting decoration). This is where a crate is BORN combat-
      // legible. We stage the referee flags on the tile below (after building the
      // base tile) via imprintPropOnTile so a prop can also raise cover/material
      // fields the natural-obstacle pass above doesn't set.

      // 4. Buildings and interior parts: If the tile overlaps a building plot footprint,
      // it becomes a floor tile. If it overlaps a wall part, it blocks movement and LoS.
      for (const b of ground.buildings) {
        if (b.cornersM.length < 3) continue;

        // Perform the convex polygon point-in-polygon check
        if (pointInsideConvexQuad({ x: wx, z: wz }, b.cornersM)) {
          // Inside a building boundary: make it a floor tile and remove nature decorations.
          terrain = "floor";
          blocksMovement = false;
          blocksLoS = false;
          decoration = null;

          // Convert world coords to building-local coordinate space to check
          // walls and furniture. The yaw + street-face sign come from the ONE
          // shared convention (siteOrientationFromQuad) the renderer uses, and
          // the world->local inverse (worldOffsetToSiteLocal) is the exact
          // inverse of the render yaw — so `lz` lands in the SAME render-local
          // frame the renderer draws each part in. See sitePartTransform.ts.
          const { rotationY, doorZSign } = siteOrientationFromQuad(b.cornersM);
          const { lx, lz } = worldOffsetToSiteLocal(
            wx - b.xM,
            wz - b.zM,
            rotationY,
          );

          // Iterate through interior parts (walls and furniture)
          for (const p of b.parts) {
            // Role motifs, material courses/shutters, weathering, and permanent-
            // history evidence are exterior presentation dressing. They may
            // overlap the shell, but none may turn a valid floor cell into a
            // blocked tactical tile or alter line of sight.
            if (
              p.tag === MOTIF_PART_TAG ||
              p.tag === MATERIAL_PART_TAG ||
              p.tag === WEATHERING_PART_TAG ||
              p.tag === ENSEMBLE_PART_TAG ||
              p.tag === HISTORY_PART_TAG
            )
              continue;

            // The part's render-local center: sitePartLocalOffset applies the
            // SAME -doorZSign z-flip the renderer draws with, so the walkability
            // band matches the drawn cells (not their mirror through the origin).
            const off = sitePartLocalOffset(p, doorZSign);
            // Add a small 0.1m tolerance buffer to ensure adjacent cells align cleanly
            const inX =
              lx >= off.x - p.w / 2 - 0.1 && lx <= off.x + p.w / 2 + 0.1;
            const inZ =
              lz >= off.z - p.d / 2 - 0.1 && lz <= off.z + p.d / 2 + 0.1;

            // IN guard: only parts that intrude into the walkable band below head
            // height block the floor tile. Overhead parts — the door lintel
            // (baseY 2.1), the flat ceiling slab (baseY near the shell top), and
            // upper-floor slabs — sit entirely above the walker and must NOT block
            // the tile beneath them, or the new dressing would seal the doorway.
            const partBaseY = p.baseY ?? 0;
            // Below-grade parts (basement walls/stairs top out AT the ground
            // slab, baseY = -storeyHeight) sit entirely under the walker and
            // must not block the ground tile above them — require the part's
            // TOP to rise above the floor as well as its base to sit below
            // head height.
            const intrudesWalkBand =
              partBaseY < COMBAT_HEAD_CLEARANCE_M && partBaseY + p.h > 0.05;
            // The door leaf fills the entry gap but is the door itself — a doorway
            // must stay passable in tactical combat, so it never blocks movement.
            const isDoorLeaf = p.colorHex === DOOR_LEAF_COLOR;

            if (inX && inZ && p.h > 0.5 && intrudesWalkBand && !isDoorLeaf) {
              blocksMovement = true;
              // Check if this part has a wall-colored hex code to determine LoS blocking
              const isWall =
                p.colorHex === "#cfc7b8" ||
                p.colorHex === "#c8923f" ||
                p.colorHex === "#b09a72";
              if (isWall) {
                terrain = "wall";
                blocksLoS = true;
              }
            }
          }
        }
      }

      // Structures retain precedence where a coarse source road footprint and
      // a building overlap. Open road cells remain clear and normal-cost; props
      // imprint afterward and may still obstruct a road when that obstruction
      // is itself a source-world fact.
      const surface =
        candidateRoadSurface && terrain !== "floor" && terrain !== "wall"
          ? candidateRoadSurface
          : undefined;
      if (surface) {
        decoration = null;
        blocksMovement = false;
        blocksLoS = false;
      }

      // A crossing is independently source-authored and may therefore make
      // base water traversable. Structures retain precedence; explicit props
      // still imprint afterward and can obstruct the deck when the world says so.
      const crossing =
        candidateCrossing && terrain !== "floor" && terrain !== "wall"
          ? candidateCrossing
          : undefined;
      if (crossing) {
        decoration = null;
        blocksMovement = false;
        blocksLoS = false;
      }

      const tile: BattleMapTile = {
        id: tileId,
        coordinates: { x: tx, y: ty },
        terrain,
        elevation,
        movementCost: blocksMovement ? 0 : crossing?.kind === "ford" ? 2 : 1,
        blocksLoS,
        blocksMovement,
        decoration,
        surface,
        crossing,
        effects: [],
      };

      // Prop imprint (step 3b): stamp referee data from any WAVE-1 prop covering
      // this tile. Runs AFTER the building pass so a plot's floor doesn't erase a
      // prop's block/cover, and props inside a building (crate on a shop floor)
      // still read as cover. A building WALL already set material, so the guard in
      // imprintPropOnTile keeps the heavier structural material.
      for (const prop of ground.props || []) {
        imprintPropOnTile(tile, prop, wx, wz);
      }

      tiles.set(tileId, tile);
    }
  }

  // Publish one spell-target record per represented source object after the
  // grid is complete, so deliberate road/building precedence is respected.
  const targetableObjects = projectWorldforgeTargetableObjects(
    ground,
    playerX,
    playerZ,
    width,
    height,
    tiles,
  );
  // Scenario harnesses and live 3D handoffs can supply fractional-clock agent
  // positions. Older callers still receive the schedule-derived Ground sites,
  // so production maps do not silently lose resident identity.
  const worldOccupants = projectWorldforgeOccupants(
    options?.occupants ?? ground.occupants,
    playerX,
    playerZ,
    width,
    height,
    tiles,
  );

  // GG-533 step 3 (2026-10-29): the patch names the world ground it shows, so
  // a spell that moves earth on it cuts the same change into that ground's
  // record and saves it (spellGroundEdits.ts). A ground built without its
  // artifact known (a test fixture) gives a patch without it.
  const artifactSeedPath = groundArtifactSeedPath(ground);
  return {
    dimensions: { width, height },
    tiles,
    targetableObjects,
    worldOccupants,
    theme: biome,
    seed,
    ...(artifactSeedPath ? { worldGround: { artifactSeedPath, anchorWorldMeters: { x: playerX, z: playerZ } } } : {}),
  };
}
