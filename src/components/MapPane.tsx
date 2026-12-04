/**
 * @file MapPane.tsx
 * World map modal surface. Worldforge native renderers (SVG/canvas) are the sole
 * cartography system. The Azgaar iframe has been retired (2026-06-24).
 * A funded land/ferry destination pick opens a cancellable journey review;
 * only explicit departure hands its unchanged route effects to gameplay.
 *
 * Grid retirement (agora-608b): the pane takes NO `MapData`. It renders the
 * cell-native Worldforge atlas (`getBridgeAtlas(worldSeed)`), resolves every pick
 * by cellId, and hands travel / 3D-entry callbacks a `WorldCellView`. The old
 * claim that it receives a legacy grid and reads it through a geography adapter
 * was already false when the adapter was deleted; the contract type now says so.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 00:29:42
 * Dependents: components/layout/GameModals.tsx
 * Imports: 65 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GameState } from '../types/state';
import { learnedCompanionDestinations } from '../systems/companions/companionGoalDestinations';
import { learnedLibraryDestinations } from '../systems/travel/learnedLibraryDestinations';
import { townMapPosition } from '../systems/worldforge/town/townMapPosition';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { WorldCellView } from '../types';
import type { Item } from '@/types/items';
import {
  daysOfFood,
  daysOfWater,
  foodRangeDays,
  tripDaysFromMinutes,
  tripDaysAndRemainder,
  provisionStatusMulti,
  type RationMode,
} from '@/systems/travel/provisioning';
import { formatProvisionLine } from '@/systems/travel/travelReadout';
import { decideTravelProvision } from '@/systems/travel/travelProvisionDecision';
import { forage } from '@/systems/travel/forage';
import { cellTraits, findCellAtPoint, type AtlasSvgModel } from './Worldforge/atlasSvg';
import { wfBiomeIndexToLegacyId } from '@/systems/worldforge/local/wfBiomeToLegacy';
import { SeededRandom } from '@/utils/random';
import type { TravelMeta, TravelProvisionEffect } from '@/types/travelMeta';
import { BIOMES } from '../constants';
import { WindowFrame } from './ui/WindowFrame';
import { WINDOW_KEYS } from '../styles/uiIds';
import oldPaperBg from '../assets/images/old-paper.svg';
import type { PlayerWorldPosition, DiscoveredHiddenSite } from '../types';
import AtlasSvgView from './Worldforge/AtlasSvgView';
import type { CellTraits } from './Worldforge/atlasSvg';
import {
  canPrepareResponsiveAtlasOffThread,
  prepareResponsiveAtlas,
  prepareResponsiveAtlasOnCurrentThread,
  responsiveAtlasPreparationKey,
} from './Worldforge/responsiveAtlasPreparation';
import { dungeonStatesForWorld } from '../systems/worldforge/dungeon/world/dungeonStates';
import SubmapSvgView from './Worldforge/SubmapSvgView';
import TownPlanView from './Worldforge/TownPlanView';
import TownBuildingInspector from './Worldforge/TownBuildingInspector';
import { townBuildingChoices } from './Worldforge/townBuildingVisit';
import type { BuildingEventHistory } from '../systems/worldforge/interior/blueprintTypes';
import type { TownLifeState } from '../systems/worldforge/roster/agentLife';
import NeighbourhoodSvgView from './Worldforge/NeighbourhoodSvgView';
import { consumeMapDrillToPlayerTown,consumeMapDrillToGroundLocale,subscribeGroundLocaleMap,pendingExplicitMapOpening,type GroundLocaleMapRequest } from './Worldforge/mapFocusSignal';
import {closeGroundReaderBrowsing,groundReaderBrowsingKey,groundReaderFrameKey,readGroundReaderBrowsing,rememberGroundReaderCamera,
  retainRejectedGroundReaderBrowsing,surveyBrowsingScopeForState,writeGroundReaderBrowsing,type SurveyBrowsingScope,type SurveyCamera} from './Worldforge/surveyBrowsingState';
import type {MapViewportMemory} from './Worldforge/mapViewportMemory';
import LocaleMovePane from './World3D/LocaleMovePane';
import { atlasCellToSubmapContext } from '@/systems/worldforge/submap/l0Adapter';
import { buildAtlasNeighbourhood, type AtlasNeighbourhood } from '@/systems/worldforge/submap/neighbourhood';
import { generateSubmap, submapCellToChildContext, polygonBounds, pointInPolygon, type SubmapModel, type SubmapParentContext, type Pt } from '@/systems/worldforge/submap/submapEngine';
import { type TownPlan } from '@/systems/worldforge/town/townEngine';
import { getCanonicalTownPlan, getCanonicalTownWaterFeatures, getCanonicalTownPersonality } from '@/systems/worldforge/town/canonicalTown';
import { rootSeedPath } from '@/systems/worldforge/seedPath';
import { spreadColocatedPoints, entry3DAnchorForCell } from '@/systems/worldforge/local/gridAtlasBridge';
import { describeCell } from '@/systems/worldforge/cellInfo';
import type { Entry3DAnchor } from '@/types/state';
import { getBurgCultureType } from '@/systems/worldforge/bridge/legacySubmapBridge';
import { styleFamilyForCultureType } from '@/systems/worldforge/town/architectureStyle';
import { buildAtlasTravelGraph, atlasMilesPerUnit, nearestLandCell, transportMobility, buildNavInfoFn } from '@/systems/worldforge/travel/atlasTravelGraph';
import { getSeasonalTravelCostMultiplier } from '@/systems/time/seasonContract';
import { deriveNavDrift, routeHasFaintPath } from '@/systems/travel/navDrift';
import { rollTripEvent, bestPartyCheckTotal, type TripEventPartyMember } from '@/systems/travel/tripEvents';
import { biomeIdForCell } from '@/systems/worldforge/local/biomeForCell';
import { namedForestOnRoute } from '@/systems/worldforge/forests/forestKindForCell';
import { passNameOnRoute } from '@/systems/worldforge/mountains/rangeForCell';
import { buildMultiModalAtlasGraph, routeSeaDanger } from '@/systems/worldforge/travel/multiModalAtlasGraph';
import { buildSubmapTravelGraph } from '@/systems/worldforge/travel/submapTravelGraph';
import { planRoutesFrom, routeHaltIndex, transportSpeedMph } from '@/systems/travel/routePlanning';
import { exhaustedSpeedMph, partyExhaustionLevel, readTravelFatigue, planForcedMarch } from '@/systems/travel/forcedMarch';
import type { RoutePlan } from '@/systems/travel/routePlanning';
import { segmentRoute } from '@/systems/travel/multiModalRoute';
import type { MultiModalRoute, TenderOptions } from '@/systems/travel/multiModalRoute';
import { dockSizeForPort, dockClassForShipSize } from '@/systems/travel/dockTiers';
import { availableTransports } from '@/systems/travel/availableTransports';
import { rollTravelEncounter, rollSeaEncounter } from '@/systems/travel/travelEncounter';
import { pickTravelEncounterMonsters } from '@/systems/travel/travelEncounterMonsters';
import { formatTravelTime, ferryFare } from '@/systems/travel/travelReadout';
import type { FmgWorldResult } from '@/systems/worldforge/fmg/generateWorld';
import { discoveredSiteBelongsToWorld } from '@/systems/worldforge/leaf3d/atlasGroundContinuity';
import { shipTravelAvailability, shipVoyageFromDestination } from '@/systems/worldforge/travel/shipEmbark';
import { shipSpeedMph } from '@/utils/naval/navalUtils';
import type { Ship } from '@/types/naval';
import { generateWorldSeed } from '@/utils/random/generateWorldSeed';

// The shared 600 by 400 frame minimum leaves this control-heavy surface with
// barely a strip of map. Keep a useful desktop map viewport while still letting
// WindowFrame clamp down to the available width and height on small screens.
const WORLD_MAP_MINIMUM_WINDOW_SIZE = { width: 840, height: 640 } as const;

import type { LodgingReservation } from '../types/rest';

interface MapPaneProps {
  /** Exact accepted ground state for the current-town marker; absent in previews. */
  groundState?: GameState;
  getTownBusinessName?: (burgId: number, plotId: number) => string | undefined;
  getTownLodging?: (burgId: number, plotId: number) => LodgingReservation | undefined;
  /** Local building actions remain owned by the normal gameplay action handler. */
  onTownKeeperAction?: (burgId: number, plotId: number, kind: 'talk' | 'shop' | 'lodging') => void;
  getTownBuildingHistory?: (burgId: number, plotId: number) => BuildingEventHistory | undefined;
  getTownLife?: (burgId: number) => TownLifeState | undefined;
  // Grid retirement: MapPane no longer takes mapData — it renders the cell-native
  // atlas (getBridgeAtlas(worldSeed)) and uses MAP_GRID_SIZE for legacy tx,ty
  // bookkeeping. worldSeed is the world identity.
  worldSeed?: number;
  onTileClick: (x: number, y: number, cell: WorldCellView, travelMeta?: TravelMeta) => void;
  /** When set, clicking a discovered cell in Enter 3D mode starts streamed world entry. */
  onEnter3DAtCell?: (x: number, y: number, cell: WorldCellView, anchor?: Entry3DAnchor, resumeCurrentPosition?: boolean) => string | void;
  /** Last known 3D position — draws AtlasPlayerMarker on the Worldforge atlas. */
  playerWorldPos?: PlayerWorldPosition | null;
  /** SP4 discovered hidden places — pinned on the World Forge atlas. */
  discoveredHiddenSites?: DiscoveredHiddenSite[];
  /**
   * Pillar 2, Task 8 (living ecology): frozen site paths of cleared dungeons
   * (state.clearedDungeons). Drives the danger overlay's dungeon term — every
   * UNCLEARED site bumps the danger around its cell. Omit → all sites uncleared.
   */
  clearedDungeonPaths?: string[];
  onClose: () => void;
  allowTravel?: boolean;
  /** Inspect source terrain through the existing cartographer; never travel. */
  onInspectTerrain?:(cellId:number,sourceBurgId?:number)=>void;
  /** Show Enter 3D interaction mode (PLAYING phase atlas click-to-travel). */
  allow3DEntry?: boolean;
  showGenerationControls?: boolean;
  canRegenerateWorld?: boolean;
  generationLockedReason?: string | null;
  onRegenerateWorld?: (seed?: number) => void;
  /**
   * Optional maritime proof/generation flag. Default-off preserves the frozen
   * FMG world topology; proof harnesses can enable it to test generated island
   * harbor reachability without changing normal gameplay saves yet.
   */
  enableIslandHarbors?: boolean;
  /**
   * Shared party inventory — feeds the travel-mode provisioning rings + readout
   * (how far current rations/water reach). Omit to hide the provisioning UI.
   */
  provisionInventory?: Item[];
  /** Number of party members consuming rations/water (provisioning consumers). */
  partySize?: number;
  /**
   * The party's spendable gold (`gameState.gold`) — used to gate hired-ferry
   * travel (travel G15). When a sea crossing's fare exceeds this, the ferry pick
   * is rejected with an "insufficient gold" cue instead of a free trip. Omit → 0.
   */
  partyGold?: number;
  /** Best forager's Survival modifier (Wis mod + proficiency) — for the forage choice. */
  partySurvivalModifier?: number;
  /**
   * Real party travel modes; a horse is offered only when a member is mounted.
   * GameModals binds this to `gameState.party`, so the full member objects are
   * already here — trip-event skill checks read their optional check fields
   * (ability scores, skill proficiencies, proficiency bonus) off the SAME
   * array; transport-only callers stay valid because those fields are optional.
   */
  transportParty?: Array<{ transportMode?: 'foot' | 'mounted'; conditions?: string[] } & TripEventPartyMember>;
  /** Persisted atlas cells reached by this party, derived from discovery entries. */
  exploredCellIds?: number[];
  /**
   * The player's currently active owned ship. When provided and the ship is
   * docked at the player's current port, the 'Ship (owned)' sea-travel option
   * becomes selectable. Omit (or pass null) when no active ship is available.
   */
  activeShip?: Ship | null;
  /**
   * Called instead of onTileClick when the player commits a port→port voyage in
   * an owned ship. It notifies the caller that a voyage was committed (with the
   * destination port burg id and the sea-miles distance) so the caller can start
   * the voyage and open the voyage UI. No teleport happens for ship travel.
   */
  onSetSail?: (destinationBurgId: number, seaMiles: number, danger: number) => void;
  /**
   * The player's canonical atlas cell (`gameState.playerCell.cellId`) — the
   * source-of-truth Voronoi cell they occupy. When present it drives the
   * "you are here" pin EXACTLY, instead of reverse-deriving the cell from the
   * coarse 30×20 grid tile. This matters at spawn: a chosen start town's exact
   * cell is carried here, so the pin sits ON the town rather than drifting to a
   * neighbouring cell (the grid-center round-trip rounds ~16 fine cells per grid
   * square to whichever is nearest the square's centre). After grid movement the
   * id is re-derived from the tile via the same mapping the pin would have used,
   * so there is no post-spawn regression. Omit ⇒ fall back to the grid round-trip.
   */
  playerAtlasCellId?: number | null;
  /**
   * The in-world clock (`gameState.gameTime`). Season contract (G3): travel
   * route planning multiplies edge minutes by the current season's
   * travelCostMultiplier (winter routes take 1.5x as long). Omit ⇒ neutral 1x
   * (main-menu previews and tests plan season-free).
   */
  gameTime?: Date | null;
  /** Accumulated travel minutes carried forward toward the next whole-day ration deduction (GG-471). */
  travelMinutesRemainder?: number;
}

interface PreparedMapPaneProps extends MapPaneProps {
  /** Canonical atlas returned by the responsive worker and bridge cache. */
  preparedAtlas: FmgWorldResult;
  /** Pure SVG model built beside the atlas in that same worker. */
  preparedAtlasModel: AtlasSvgModel;
}

type WorldMapInteractionMode = 'pan' | 'travel' | 'enter3d';
type SeaPreference = 'none' | 'ferry' | 'ship';

// The town-drill effect depends on exploration identity. A fresh default array
// on each render would rebuild that effect forever when no discoveries exist.
const EMPTY_EXPLORED_CELLS: number[] = [];

/**
 * Each drill tier renders fit-to-view, but the SP1 engine + clipping degrade at
 * sub-unit coordinate scales (a sub-cell of a sub-cell is tiny in graph units →
 * sliver/degenerate Voronoi cells, near-empty local tiers). Normalize every tier's
 * context to a canonical span before generating so each tier has healthy geometry,
 * independent of how deep the drill is. Position is irrelevant (fit-to-view).
 */
/** localStorage flag: has the player seen the one-time underprovisioned-travel risk explainer? */
const PROVISION_RISK_INFO_KEY = 'aralia.travel.provisionRiskInfo.v1';

const DRILL_CANON_SPAN = 1000;
function normalizeCtxScale(ctx: SubmapParentContext): SubmapParentContext {
  const b = polygonBounds(ctx.polygon);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const k = DRILL_CANON_SPAN / (Math.max(b.maxX - b.minX, b.maxY - b.minY) || 1);
  const sc = (p: Pt): Pt => [(p[0] - cx) * k + cx, (p[1] - cy) * k + cy];
  return {
    ...ctx,
    polygon: ctx.polygon.map(sc),
    features: ctx.features?.map((f) => ({ ...f, x: (f.x - cx) * k + cx, y: (f.y - cy) * k + cy })),
    polylines: ctx.polylines?.map((pl) => ({ ...pl, points: pl.points.map(sc) })),
    // Neighbour centroids live in the context's own frame, so they scale with
    // the polygon — otherwise the deeper tier's blend points the wrong way.
    neighbourBiomes: ctx.neighbourBiomes?.map((n) => ({ ...n, centroid: sc(n.centroid) })),
  };
}

/**
 * The sub-cell index a player occupies within a submap tier. The player spawns
 * at the burg, which the submap engine places (Bomnogorvan contract), so the
 * burg sub-cell is the player's sub-cell. With no burg, fall back to the sub-cell
 * at the tier's centroid. Frame-safe (model-internal indices, not raw coords).
 */
function playerSubCellIndex(model: SubmapModel): number | null {
  if (model.cells.length === 0) return null;
  if (model.burgCellIndex != null) return model.burgCellIndex;
  const b = polygonBounds(model.boundary);
  const c: Pt = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  const idx = model.cells.findIndex((cell) => pointInPolygon(c, cell.polygon));
  return idx >= 0 ? idx : 0;
}

// Grid retirement: the legacy "project mapData.tiles through the geography snapshot"
// read adapter is removed — MapPane reads atlas cells directly (synthCellTile).

// Grid retirement: a click/travel target built from an atlas CELL (its biome) —
// replaces reading the legacy 30x20 mapData.tiles.
// agora-608b: this now returns a cell-native `WorldCellView` that CARRIES its
// `cellId` instead of a `MapTile` that threw the cell identity away and left
// x,y at 0. Downstream handlers no longer have to recover the cell from
// travelMeta/Entry3DAnchor. The x,y are still carried as display bookkeeping for
// the still-present coord_X_Y interface, and the unchecked cast is gone.
function synthCellTile(
  atlas: { pack: { cells: { biome?: ArrayLike<number> } } },
  cellId: number,
  x: number,
  y: number,
  discovered = true,
): WorldCellView {
  // Callers now choose the knowledge flag: travel targets may be unknown until
  // arrival, while 3D entry is gated by the party's persisted explored cells.
  const biomeIdx = (atlas.pack.cells as unknown as { biome?: ArrayLike<number> }).biome?.[cellId];
  return { cellId, x, y, biomeId: wfBiomeIndexToLegacyId(biomeIdx), discovered, isPlayerCurrent: false };
}

const PreparedMapPane: React.FC<PreparedMapPaneProps> = ({
  onTownKeeperAction,
  getTownBuildingHistory,
  getTownLife,
  getTownBusinessName,
  getTownLodging,
  // Grid retirement: mapData is no longer read by MapPane (atlas + MAP_GRID_SIZE
  // bookkeeping replaced every tile/gridSize use). Prop kept on the interface
  // until App stops passing it in the coord_X_Y/save cut.
  worldSeed,
  onTileClick,
  onEnter3DAtCell,
  playerWorldPos = null,
  groundState,
  discoveredHiddenSites = [],
  clearedDungeonPaths,
  onClose,
  allowTravel = true,
  onInspectTerrain,
  allow3DEntry = false,
  showGenerationControls = false,
  canRegenerateWorld = false,
  generationLockedReason = null,
  onRegenerateWorld,
  enableIslandHarbors = false,
  provisionInventory = [],
  partySize = 0,
  partyGold = 0,
  partySurvivalModifier = 0,
  transportParty = [],
  exploredCellIds = EMPTY_EXPLORED_CELLS,
  activeShip = null,
  onSetSail,
  playerAtlasCellId = null,
  gameTime = null,
  travelMinutesRemainder = 0,
  preparedAtlas: worldforgeAtlas,
  preparedAtlasModel,
}) => {
  // Geometry and building choices share the town's saved selection. The
  // canonical state wins; the existing life callback also supports inspectors.
  const layoutRevisionForBurg = useCallback((burgId: number) =>
    groundState?.townSim?.[burgId]?.layoutRevision ?? getTownLife?.(burgId)?.layoutRevision,
  [groundState?.townSim, getTownLife]);
  const observedSourceForBurg=useCallback((burgId:number)=>
    groundState?.townSim?.[burgId]?groundState.townSim[burgId].observedTownSource:getTownLife?.(burgId)?.observedTownSource,
  [groundState?.townSim,getTownLife]);
  // Grid retirement: MapPane is fully cell-native — it renders the atlas
  // (getBridgeAtlas(worldSeed)) and resolves picks by cellId. The onTileClick/
  // onEnter3DAtCell x,y args it hands back are vestigial (App uses the cellId).
  // Pre-game world-generation PREVIEW: the generation controls are shown but there
  // is no player to travel/enter-3D with. In this context the map is a pure world
  // viewer — there's no "me" to find, so the player marker + Find Me are meaningless
  // (WG1/WG4). Distinguish it from the in-game World Map so the chrome reads right.
  const isPreviewOnly = showGenerationControls && !allowTravel && !allow3DEntry;
  const [interactionMode, setInteractionMode] = useState<WorldMapInteractionMode>(allowTravel ? 'travel' : 'pan');
  // The map opens in Travel mode for an in-game player (WM8). Until the player
  // manually picks a mode, auto-default follows `allowTravel` even if it settles a
  // frame after mount (so a late phase flip doesn't leave the map stuck in Pan with
  // the travel/provisioning affordances hidden behind a switch they never make).
  const userPickedModeRef = useRef(false);
  // A brief, self-clearing notice for actions that would otherwise be silent no-ops
  // (clicking a non-drillable cell in Explore, or an unreachable/ocean cell in
  // Travel) — closes the feedback loop (WM6/WM9).
  const [mapNotice, setMapNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showMapNotice = useCallback((text: string, durationMs = 2600) => {
    setMapNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setMapNotice(null), durationMs);
  }, []);
  useEffect(() => () => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current); }, []);
  // An underprovisioned travel pick awaiting the player's choice (turn back /
  // half-rations / forage / push on). Holds the route geometry so a push-on can
  // halt at the last sustainable point.
  const [pendingTravel, setPendingTravel] = useState<{
    cellId: number;
    route: RoutePlan;
    // Keep the already-reviewed delay effects through supply choices. Costs
    // and clock must describe that same journey, rather than rerolling it.
    totalSeconds: number;
    navDrift?: TravelMeta['navDrift'];
    tripEvent?: TravelMeta['tripEvent'];
    encounterMessage?: string | null;
    encounter?: NonNullable<TravelMeta['encounter']>;
    /** Hired-ferry fare (gp) to deduct on a FULL-completion commit (travel G15). */
    ferryFareGp?: number;
  } | null>(null);
  // A destination pick is planning, even with enough supplies. Retain the exact
  // existing seeded effects so review/cancel cannot spend time or reroll events.
  const [pendingJourneyReview, setPendingJourneyReview] = useState<{
    cellId: number; tile: WorldCellView; route: RoutePlan; meta: TravelMeta; label: string;
    inputs: string; transportLabel: string; preference: string; terrain: string; encounterChance: number;
  } | null>(null);
  // One-time explainer: the FIRST time the player tries to set out underprovisioned
  // we teach the risk (halt-short, starvation, companion fallout) + the mitigations,
  // then never show it again (persisted). Subsequent shortfalls jump straight to the
  // choice panel.
  const [riskInfoDismissed, setRiskInfoDismissed] = useState<boolean>(() => {
    try { return localStorage.getItem(PROVISION_RISK_INFO_KEY) === '1'; } catch { return false; }
  });
  const dismissRiskInfo = useCallback(() => {
    try { localStorage.setItem(PROVISION_RISK_INFO_KEY, '1'); } catch { /* ignore */ }
    setRiskInfoDismissed(true);
  }, []);
  const [showPrecisionOverlay, setShowPrecisionOverlay] = useState(true);
  const [seedInput, setSeedInput] = useState('');

  const worldforgeViewportRef = useRef<HTMLDivElement>(null);
  const [worldforgeViewportSize, setWorldforgeViewportSize] = useState({ width: 960, height: 540 });

  // Grid retirement: the world seed is the one passed in (always set in the
  // cell-native flow). The old `deriveWorldSeed(mapData)` fallback hashed the
  // legacy 30x20 mapData.tiles grid — removed; null seed is an honest 0.
  const worldforgeSeed = worldSeed ?? 0;
  const [groundLocaleInspection,setGroundLocaleInspection]=useState<GroundLocaleMapRequest|null>(null);
  const readerAddressIdentity=JSON.stringify(groundState?.atlasGroundAddress??null);
  const readerScope=useMemo(()=>surveyBrowsingScopeForState(groundState,worldforgeSeed),
    [worldforgeSeed,groundState?.worldSeed,groundState?.party?.[0]?.id,groundState?.worldforgeTerrainRevision,readerAddressIdentity]);
  const readerScopeKey=readerScope?groundReaderBrowsingKey(readerScope):null;
  const readerStorage=useMemo(()=>{try{return window.sessionStorage;}catch{return null;}},[]);
  const initialMapOpening=useRef(pendingExplicitMapOpening());
  const readerBootKey=useRef<string|null|undefined>(undefined);
  const [readerCheckedScope,setReaderCheckedScope]=useState<string|null|undefined>(undefined);
  const [readerRestorePending,setReaderRestorePending]=useState(false);
  const [readerNotice,setReaderNotice]=useState<string|null>(null);
  const readerCamera=useRef<{scope:SurveyBrowsingScope;frameKey:string;memory:MapViewportMemory<SurveyCamera>}|null>(null);
  const flushReaderCamera=useCallback(()=>{
    const held=readerCamera.current;
    if(readerStorage&&held)rememberGroundReaderCamera(readerStorage,held.scope,held.frameKey,held.memory);
  },[readerStorage]);
  const leaveReader=useCallback(()=>{
    flushReaderCamera();
    if(readerStorage&&readerScope)closeGroundReaderBrowsing(readerStorage,readerScope);
    setReaderRestorePending(false);setGroundLocaleInspection(null);
  },[flushReaderCamera,readerStorage,readerScope]);
  const closeMap=useCallback(()=>{leaveReader();onClose();},[leaveReader,onClose]);
  useLayoutEffect(()=>{
    // Read opening intent once per journey. StrictMode replays effects after
    // the fresh source has already opened the reader and saved its UI intent;
    // rereading that new preference would hide the live reader behind a wait
    // for a second source publication. No geography or party state is restored here.
    if(readerBootKey.current===readerScopeKey)return;
    readerBootKey.current=readerScopeKey;
    setReaderCheckedScope(readerScopeKey);
    if(!readerScope||!readerStorage)return;
    const stored=readGroundReaderBrowsing(readerStorage,readerScope);
    const explicit=initialMapOpening.current;
    if(explicit&&explicit!=='reader')closeGroundReaderBrowsing(readerStorage,readerScope);
    else if(!explicit&&groundState?.worldViewMode==='3d'&&stored.status==='ready'&&stored.state.showReader){
      // A restored reader waits for the actual loaded ground. A saved UI
      // preference is never permission to rebuild or select another scene.
      setReaderRestorePending(true);userPickedModeRef.current=true;setInteractionMode('pan');
    }
  },[readerScopeKey,readerScope,readerStorage,groundState?.worldViewMode]);
  useEffect(()=>{
    window.addEventListener('pagehide',flushReaderCamera);
    return()=>{window.removeEventListener('pagehide',flushReaderCamera);flushReaderCamera();};
  },[flushReaderCamera]);
  const readerMode=!!groundLocaleInspection||readerRestorePending;
  const viewportLayout=readerMode?'local-reader':'world-map';
  const [measuredViewportLayout,setMeasuredViewportLayout]=useState<string|null>(null);
  useEffect(()=>{
    const consume=()=>{
      const request=consumeMapDrillToGroundLocale();
      if(request&&request.worldSeed===worldforgeSeed&&groundState?.worldSeed===request.worldSeed&&groundState.playerCell?.cellId===request.cellId){
        const frameKey=groundReaderFrameKey(request.cellId,request.source,groundState.townSim);
        const stored=readerStorage&&readerScope?readGroundReaderBrowsing(readerStorage,readerScope):null;
        // A normal return to World map can win while ground is loading. Its
        // late restoration is obsolete UI intent, not a source mismatch.
        if(request.restoration&&stored?.status==='ready'&&!stored.state.showReader)return;
        if(request.restoration&&(!frameKey||frameKey!==request.restoration.frameKey||stored?.status!=='ready'
          ||!stored.state.showReader||stored.state.frameKey!==frameKey)){
          if(readerStorage&&readerScope)retainRejectedGroundReaderBrowsing(readerStorage,readerScope);
          setReaderRestorePending(false);
          setReaderNotice('The saved Local survey could not be matched to the loaded ground. Your position is unchanged.');
          return;
        }
        const memory=request.viewMemory??{};
        if(!memory.view&&stored?.status==='ready'&&stored.state.frameKey===frameKey&&stored.state.camera){
          Object.assign(memory,{...stored.state.camera,view:{...stored.state.camera.view!}});
        }
        if(frameKey&&readerStorage&&readerScope){
          writeGroundReaderBrowsing(readerStorage,{version:1,scope:readerScope,frameKey,showReader:true,camera:memory});
          readerCamera.current={scope:readerScope,frameKey,memory};
        }
        setGroundLocaleInspection({...request,viewMemory:memory});setReaderRestorePending(false);setReaderNotice(null);
        userPickedModeRef.current=true;setInteractionMode('pan');
      }
    };
    // A full reload can mount this paused map before ground finishes loading.
    // Consume an existing request once, then accept its fresh source later too.
    const stop=subscribeGroundLocaleMap(consume);consume();return stop;
  },[worldforgeSeed,groundState?.worldSeed,groundState?.playerCell?.cellId,groundState?.townSim,readerScope,readerStorage]);

  // Native Worldforge SVG render-port (SP0). The outer MapPane prepares this
  // exact canonical atlas in a worker, then installs it in getBridgeAtlas's
  // shared cache before this gameplay surface mounts. The 2D map, travel, exact
  // cell entry, and 3D therefore still read one world rather than parallel data.

  useEffect(() => {
    const viewport = worldforgeViewportRef.current;
    if (!viewport) return;

    const measureViewport = () => {
      const rect = viewport.getBoundingClientRect();
      const nextSize = {
        // Phone-sized WindowFrames can leave less than 320px for the atlas body.
        // Respect the real width so AtlasSvgView controls stay inside the map
        // viewport instead of overflowing and clipping against the frame.
        width: Math.max(1, Math.floor(rect.width)),
        height: Math.max(240, Math.floor(rect.height)),
      };

      // The native atlas renderer needs numeric SVG dimensions for pointer math.
      // Measuring the actual panel keeps it fitted to resized WindowFrame space.
      setWorldforgeViewportSize((currentSize) => (
        currentSize.width === nextSize.width && currentSize.height === nextSize.height
          ? currentSize
          : nextSize
      ));
      setMeasuredViewportLayout(viewportLayout);
    };

    measureViewport();

    const observer = new ResizeObserver(measureViewport);
    observer.observe(viewport);

    return () => observer.disconnect();
  }, [viewportLayout]);


  useEffect(() => {
    if (!allowTravel && interactionMode === 'travel') {
      setInteractionMode('pan');
    }
    if (!allow3DEntry && interactionMode === 'enter3d') {
      setInteractionMode('pan');
    }
    // WM8: snap to Travel as soon as it becomes allowed, but only while the player
    // hasn't deliberately chosen a mode yet — so an in-game map always opens with
    // the travel + provisioning UI visible, even if `allowTravel` settles late.
    if (allowTravel && interactionMode === 'pan' && !userPickedModeRef.current) {
      setInteractionMode('travel');
    }
  }, [allow3DEntry, allowTravel, interactionMode]);

  useEffect(() => {
    setSeedInput(String(worldforgeSeed));
  }, [worldforgeSeed]);


  // The atlas Voronoi cell the player currently occupies (their grid cell mapped
  // back through the grid↔atlas bridge). Drives the centered marker + the drill
  // player sub-cell highlight.
  const playerAtlasCell = useMemo(() => {
    // Cell-native: the player's atlas cell IS the canonical playerCell.cellId
    // (Stage 6: no grid-tile -> atlas-cell round-trip).
    return playerAtlasCellId ?? null;
  }, [playerAtlasCellId]);

  // "You are here" marker for the native World Forge atlas: centered on the
  // player's actual VORONOI CELL (the atlas cell's site) rather than the coarse
  // grid-cell-center projection — so the indicator sits inside the cell the
  // player occupies, not adrift near a coastline.
  //
  // PIN FIDELITY: when the canonical `playerAtlasCellId` (source of truth) is
  // known, anchor on THAT cell's site directly. At spawn this is the chosen start
  // town's EXACT cell, so the pin lands on the town instead of drifting ~1 cell
  // to a neighbour (the 30×20 grid buckets ~16 fine cells per square and the
  // grid-center round-trip rounds to whichever is nearest the square's centre).
  // Only fall back to the grid round-trip when no canonical cell / site exists.
  const worldforgeMarker = useMemo(() => {
    if (!worldforgeAtlas || playerAtlasCellId == null) return null;
    // Cell-native: anchor on the player's canonical atlas cell site (Stage 6: the
    // grid-tile round-trip fallback is removed).
    const site = worldforgeAtlas.pack.cells.p?.[playerAtlasCellId];
    return site ? { x: site[0], y: site[1] } : null;
  }, [worldforgeAtlas, playerAtlasCellId]);

  // The FMG burg id of the port at the player's current atlas cell, or null if
  // the player is not standing at a port. Used as the embark-gate check for
  // owned-ship travel: the ship must be docked at this exact burg.
  const playerPortBurgId = useMemo((): number | null => {
    if (!worldforgeAtlas || playerAtlasCell == null) return null;
    const pack = worldforgeAtlas.pack as unknown as {
      cells: { burg?: ArrayLike<number> };
      burgs?: Array<{ cell?: number; port?: number } | undefined>;
    };
    const burgId = pack.cells.burg?.[playerAtlasCell];
    if (!burgId) return null;
    const burg = pack.burgs?.[burgId];
    return burg?.port ? burgId : null;
  }, [worldforgeAtlas, playerAtlasCell]);

  // Travel mode: a single-source fastest-route field from the player's atlas cell
  // (computed ONCE per origin, on foot for now), so hovering any cell reconstructs
  // a route instantly for the preview line + readout. Null outside travel mode.
  // Transport picker: the player chooses per trip; the route field rebuilds with
  // the chosen speed + mobility (foot/horse today; ownership-gating arrives when
  // the party is threaded in). Walking + riding horse are the modeled choices.
  const transportChoices = useMemo(() => availableTransports(transportParty), [transportParty]);
  const [transportId, setTransportId] = useState('walking');
  const [routePreference, setRoutePreference] = useState<'fastest' | 'cautious'>('fastest');
  const [seaPref, setSeaPref] = useState<SeaPreference>('none');
  const selectedTransport = transportChoices.find((t) => t.id === transportId) ?? transportChoices[0];
  useEffect(() => {
    // If a loaded party no longer owns the selected mode, fall back honestly to
    // walking instead of retaining a phantom horse in local component state.
    if (!transportChoices.some((choice) => choice.id === transportId)) setTransportId('walking');
  }, [transportChoices, transportId]);

  // Season contract (G3): the current season's travel-time multiplier as a
  // plain number. Route-field memos depend on THIS (not the ticking Date), so
  // the Dijkstra fields only recompute when the season actually flips.
  const seasonTravelMultiplier = gameTime ? getSeasonalTravelCostMultiplier(gameTime) : 1;

  // ── Exhaustion's travel cost (travel G1) ──────────────────────────────────
  // A forced march that bites leaves the party carrying the 'exhaustion'
  // condition; 5e docks −5 ft of speed per exhaustion level. Previously that
  // toll stopped at the condition chip: routes were still priced at the rested
  // walking speed, so a worn-out party arrived just as fast. This memo applies
  // the penalty ONCE, and the three route fields below read it instead of the
  // raw transport speed. A rested party (level 0) gets the identical number it
  // got before, so nothing changes for the common case.
  const partyTravelSpeedMph = useMemo(() => exhaustedSpeedMph(
    transportSpeedMph(selectedTransport.option),
    partyExhaustionLevel(transportParty),
  ), [selectedTransport, transportParty]);

  // Changed feet, packs, party, season or route controls require a new review.
  // Compare values because optional array props can be recreated by callers.
  // Full gameplay reads the saved, unwrapped fatigue ledger. Standalone map
  // previews retain their explicitly supplied carry without claiming a save.
  const travelFatigue = groundState ? readTravelFatigue(groundState) : { known: true as const, minutes: travelMinutesRemainder };
  const fatigueKey = JSON.stringify(travelFatigue);
  const journeyReviewInputs = JSON.stringify([worldforgeSeed, playerAtlasCell, fatigueKey,
    groundState?.playerGroundPos, transportId, routePreference, seaPref,
    seasonTravelMultiplier, partyTravelSpeedMph, provisionInventory, partyGold,
    partySize, travelMinutesRemainder, partySurvivalModifier, transportParty]);
  useEffect(() => { setPendingJourneyReview(null); setPendingTravel(null); }, [journeyReviewInputs, interactionMode]);

  const travelField = useMemo(() => {
    if (interactionMode !== 'travel' || !worldforgeAtlas || playerAtlasCell == null) return null;
    const graph = buildAtlasTravelGraph(worldforgeAtlas, { mobility: transportMobility(selectedTransport.option) });
    // Snap the origin to land if the player's mapped cell reads as sea/coastal,
    // so a land route can be planned from a coastal start.
    const origin = nearestLandCell(worldforgeAtlas, playerAtlasCell);
    return planRoutesFrom(graph, origin, {
      milesPerUnit: atlasMilesPerUnit(worldforgeAtlas),
      speedMph: partyTravelSpeedMph,
      timeCostMultiplier: seasonTravelMultiplier,
      preference: routePreference,
    });
  }, [interactionMode, worldforgeAtlas, playerAtlasCell, selectedTransport, partyTravelSpeedMph, seasonTravelMultiplier, routePreference]);
  const planAtlasRoute = useCallback((toCell: number) => travelField?.to(toCell) ?? null, [travelField]);

  // Provisioning rings (R1): the contour of cells reachable before the binding
  // resource runs out. The travel field already holds minutes-from-player to every
  // cell, so a horizon is just the cell set whose trip-days fit a resource's range.
  // Food and water draw as separate labeled rings only when their horizons differ
  // (E1: two resources); otherwise one binding "supply reach" ring.
  const FOOD_RING_COLOR = '#eab308';
  const WATER_RING_COLOR = '#38bdf8';
  const provisionRings = useMemo<Array<{ cellIds: number[]; color: string; label?: string }>>(() => {
    if (interactionMode !== 'travel' || !travelField || partySize <= 0) return [];
    const foodRange = foodRangeDays(daysOfFood(provisionInventory), partySize, 'full');
    const waterRange = foodRangeDays(daysOfWater(provisionInventory), partySize, 'full');
    // Cells within a given travel-day range, read off the single-source field.
    const cellsWithin = (range: number): number[] => {
      if (!Number.isFinite(range)) return [];
      const out: number[] = [];
      for (const [cell, minutes] of travelField.dist) {
        if (tripDaysFromMinutes(minutes, travelMinutesRemainder) <= range) out.push(cell);
      }
      return out;
    };
    const haveFood = Number.isFinite(foodRange);
    const haveWater = Number.isFinite(waterRange);
    // PRV3: at a 0-day horizon (no provisions) the "ring" collapses to the player's
    // own cell — a meaningless dot that reads like a render bug. Suppress every ring
    // when the binding horizon is 0; the explicit "No provisions" cue (below) carries
    // the message instead.
    const bindingHorizon = Math.min(haveFood ? foodRange : Infinity, haveWater ? waterRange : Infinity);
    if (Number.isFinite(bindingHorizon) && bindingHorizon <= 0) return [];
    // Both resources tracked and their horizons differ → two labeled rings.
    if (haveFood && haveWater && foodRange !== waterRange) {
      return [
        { cellIds: cellsWithin(foodRange), color: FOOD_RING_COLOR, label: `Food reach (${foodRange}d)` },
        { cellIds: cellsWithin(waterRange), color: WATER_RING_COLOR, label: `Water reach (${waterRange}d)` },
      ];
    }
    // Otherwise one ring at the binding (smaller) horizon, colored by what binds.
    const binding = bindingHorizon;
    if (!Number.isFinite(binding)) return [];
    const waterBinds = haveWater && waterRange <= (haveFood ? foodRange : Infinity);
    return [{
      cellIds: cellsWithin(binding),
      color: waterBinds ? WATER_RING_COLOR : FOOD_RING_COLOR,
      label: `Supply reach (${binding}d)`,
    }];
  }, [interactionMode, travelField, partySize, provisionInventory]);

  // Keep the nonblocking starter-travel notice established by agora-db71.32.
  // Report the actual depleted resource instead of promising free travel:
  // route review and the existing commit path still own costs and shortages.
  const missingProvisionMessage = useMemo(() => {
    if (interactionMode !== 'travel' || partySize <= 0) return null;
    const foodMissing = daysOfFood(provisionInventory) <= 0;
    const waterMissing = daysOfWater(provisionInventory) <= 0;
    if (foodMissing && waterMissing) return 'No food or water carried';
    if (foodMissing) return 'No food carried';
    if (waterMissing) return 'No water carried';
    return null;
  }, [interactionMode, partySize, provisionInventory]);

  // Provisions readout line for the hovered route: "Food: 6 days" / "Water: 2
  // days · short 1 day", colored by severity, with the binding resource labeled.
  const provisionLineForMinutes = useCallback((minutes: number): { text: string; color: string } | null => {
    if (partySize <= 0) return null;
    const status = provisionStatusMulti({
      tripDays: tripDaysFromMinutes(minutes, travelMinutesRemainder),
      consumers: partySize,
      mode: 'full',
      supplies: [
        { resource: 'food', days: daysOfFood(provisionInventory) },
        { resource: 'water', days: daysOfWater(provisionInventory) },
      ],
    });
    const line = formatProvisionLine(status);
    return { text: line.text, color: line.color };
  }, [partySize, provisionInventory]);

  // Maritime travel mode: when the player hires a ferry or sails an owned ship,
  // build one mixed graph that can walk to a port, cross sea, and walk away from
  // the destination harbor. This stays separate from `travelField` so "No sea
  // travel" preserves the original land-only route behavior.
  const travelMmField = useMemo(() => {
    if (interactionMode !== 'travel' || seaPref === 'none' || !worldforgeAtlas || playerAtlasCell == null) return null;
    let seaOption: { kind: 'ferry' | 'ship'; speedMph: number };
    if (seaPref === 'ship' && activeShip) {
      seaOption = { kind: 'ship', speedMph: shipSpeedMph(activeShip) };
    } else {
      seaOption = { kind: 'ferry', speedMph: 8 };
    }
    const graph = buildMultiModalAtlasGraph(worldforgeAtlas, {
      landSpeedMph: partyTravelSpeedMph,
      sea: seaOption,
    });
    const origin = nearestLandCell(worldforgeAtlas, playerAtlasCell);
    return planRoutesFrom(graph, origin, {
      milesPerUnit: atlasMilesPerUnit(worldforgeAtlas),
      speedMph: partyTravelSpeedMph,
      timeCostMultiplier: seasonTravelMultiplier,
      preference: routePreference,
    });
  }, [interactionMode, seaPref, worldforgeAtlas, playerAtlasCell, selectedTransport, partyTravelSpeedMph, activeShip, seasonTravelMultiplier, routePreference]);

  const isAtlasLandCell = useCallback((cell: number): boolean => {
    const height = (worldforgeAtlas?.pack as unknown as { cells?: { h?: ArrayLike<number> } } | undefined)
      ?.cells?.h?.[cell] ?? 0;
    return height >= 20;
  }, [worldforgeAtlas]);

  // Travel G14: dock size at an atlas cell, DERIVED from the burg already there
  // (population + capital flag) — never a baked field, so the frozen atlas is
  // untouched. A cell with no burg reads as a small anchorage.
  const atlasDockSizeOf = useCallback((cell: number) => {
    const pack = worldforgeAtlas?.pack as unknown as {
      cells?: { burg?: ArrayLike<number> };
      burgs?: Array<{ population?: number; capital?: number } | undefined>;
    } | undefined;
    const burgId = pack?.cells?.burg?.[cell];
    return dockSizeForPort(burgId ? pack?.burgs?.[burgId] : undefined);
  }, [worldforgeAtlas]);

  const planAtlasMultiModal = useCallback((toCell: number) => {
    if (!worldforgeAtlas) return null;
    const plan = travelMmField?.to(toCell);
    if (!plan) return null;
    // Travel G14: only an owned ship can be too large to berth. A hired ferry is
    // a small craft that lands anywhere, so it needs no tender leg.
    const tender: TenderOptions | undefined =
      seaPref === 'ship' && activeShip
        ? { vehicleDockClass: dockClassForShipSize(activeShip.size), dockSizeOf: atlasDockSizeOf }
        : undefined;
    return segmentRoute(
      plan,
      (cell) => (isAtlasLandCell(cell) ? 'land' : 'sea'),
      atlasMilesPerUnit(worldforgeAtlas),
      tender ? { tender } : undefined,
    );
  }, [travelMmField, isAtlasLandCell, worldforgeAtlas, seaPref, activeShip, atlasDockSizeOf]);

  const planSelectedAtlasRoute = useCallback((toCell: number) => {
    return travelMmField?.to(toCell) ?? planAtlasRoute(toCell);
  }, [travelMmField, planAtlasRoute]);

  /**
   * Roll the consequence for the route that will ACTUALLY be committed. Keeping
   * this in one callback prevents the underprovisioned resolver from dropping a
   * hostile roll—or announcing the original full route after halting early.
   */
  const encounterMetaForRoute = useCallback((route: RoutePlan): Pick<TravelMeta, 'encounter' | 'encounterMessage'> => {
    if (!worldforgeAtlas || route.cells.length <= 1 || route.minutes <= 0) return {};
    const seed = rootSeedPath(worldforgeSeed);
    const hasSeaLeg = route.cells.some((cell) => !isAtlasLandCell(cell));
    if (hasSeaLeg) {
      const seaDanger = routeSeaDanger(worldforgeAtlas, route.cells);
      const seaRoll = rollSeaEncounter(route, (cell) => !isAtlasLandCell(cell), seaDanger, seed);
      if (seaRoll.encounter && seaRoll.outcome) {
        return {
          encounter: seaRoll.outcome.hostile
            ? {
                kind: 'sea-hostile',
                monsters: seaRoll.outcome.monsters ?? [],
                routeCells: [...route.cells],
              }
            : undefined,
          encounterMessage: `After ${formatTravelTime(route.minutes)} at sea — ${seaRoll.outcome.summary}`,
        };
      }
      return { encounterMessage: `You sail for ${formatTravelTime(route.minutes)} and reach harbour without incident.` };
    }

    const roll = rollTravelEncounter(route, seed);
    return {
      encounter: roll.encounter
        ? {
            kind: 'land-route-ambush',
            monsters: pickTravelEncounterMonsters(route, seed),
            routeCells: [...route.cells],
          }
        : undefined,
      encounterMessage: roll.encounter
        ? `After ${formatTravelTime(route.minutes)} on the road, danger finds you — an encounter!`
        : `No hostile encounter along the planned ${formatTravelTime(route.minutes)} leg.`,
    };
  }, [isAtlasLandCell, worldforgeAtlas, worldforgeSeed]);

  // Travel G15: fare a HIRED ferry charges for a previewed route's sea legs, for
  // the hover readout. Only hired ferries pay — an owned ship (seaPref 'ship')
  // sails for free — so this returns null unless the ferry option is selected.
  const ferryFareForRoute = useCallback((route: MultiModalRoute): number | null => {
    if (seaPref !== 'ferry') return null;
    const fare = ferryFare(route);
    return fare > 0 ? fare : null;
  }, [seaPref]);

  // Per-cell getting-lost info (DC + cause), built once per atlas: it precomputes
  // the route-cell tiers, so hover previews and trip commits share one build.
  const navInfoOf = useMemo(
    () => (worldforgeAtlas ? buildNavInfoFn(worldforgeAtlas) : null),
    [worldforgeAtlas],
  );

  // Faint-path warning for the hover readout: does the previewed LAND route cross
  // a faint forest path? AtlasSvgView calls this with the hovered route (the same
  // direction planRoute/ferryFareForRoute already flow) so the player is warned
  // BEFORE committing to a trip whose trail can fade and get the party lost.
  const faintPathForRoute = useCallback(
    (route: RoutePlan): boolean => (navInfoOf ? routeHasFaintPath(navInfoOf, route.cells) : false),
    [navInfoOf],
  );

  // Forest name for the hover readout: which named forest does the previewed
  // LAND route cross (largest wins)? Flows the same direction faintPathForRoute
  // does, so the readout names the wood ahead ("through the Angshire
  // Wraithwood") BEFORE the player commits to the trip.
  const forestNameForRoute = useCallback(
    (route: RoutePlan): string | null => (worldforgeAtlas ? namedForestOnRoute(worldforgeAtlas.pack, route.cells) : null),
    [worldforgeAtlas],
  );

  // Pass name for the hover readout: which named mountain pass does the
  // previewed LAND route crest FIRST? Same flow as forestNameForRoute (memo
  // over the atlas, so pack.passes is read through the one cached world).
  // The readout says "via Ironteeth Pass" BEFORE the player commits; when a
  // route has both a pass and a named forest, formatRouteSummary keeps only
  // the pass clause (one flavor clause max — travelReadout owns that rule).
  const passNameForRoute = useCallback(
    (route: RoutePlan): string | null => (worldforgeAtlas ? passNameOnRoute(worldforgeAtlas.pack, route.cells) : null),
    [worldforgeAtlas],
  );

  // Atlas pins: place each discovered hidden place at the Voronoi SITE of its
  // canonical atlas cell (grid retirement: cell-native — the site stores `cellId`
  // directly; no grid↔atlas bridge). The optional sub-cell offset nudges the pin
  // off the exact site toward where the place actually sits inside its cell.
  // Directions are retained knowledge, independently of the speaker's presence.
  // Viewing their general cell changes only this map's local UI state.
  const learnedDirections = useMemo(() => learnedCompanionDestinations(groundState), [groundState]);
  const learnedLibraryTowns = useMemo(() => groundState?.worldSeed === worldforgeSeed
    ? learnedLibraryDestinations(groundState) : [], [groundState, worldforgeSeed]);
  const [learnedAreaFocus, setLearnedAreaFocus] = useState<{cellId:number;token:number}|null>(null);
  const worldforgeDiscoveryPins = useMemo(() => {
    if (!worldforgeAtlas) return [];
    const cells = worldforgeAtlas.pack.cells as unknown as { p?: ArrayLike<[number, number]> };
    // Nudge by a fraction of a typical cell span (sub-cell offsets are −0.5..0.5).
    const span = (worldforgeAtlas.graphWidth || 960) / 100;
    const pins: { x: number; y: number; label?: string }[] = [];
    for (const s of discoveredHiddenSites) {
      // New Atlas pins are bound to one world seed. Classic legacy records have
      // no provenance and deliberately retain their prior visibility behavior.
      if (!discoveredSiteBelongsToWorld(s, worldforgeSeed)) continue;
      const site = s.cellId >= 0 ? cells.p?.[s.cellId] : undefined;
      if (!site) continue;
      const offX = s.offsetX ?? 0;
      const offY = s.offsetY ?? 0;
      pins.push({ x: site[0] + offX * span, y: site[1] + offY * span, label: s.name });
    }
    // Several sites in one cell snap to the same Voronoi site — fan them out so
    // each discovered place stays individually visible/clickable on the atlas.
    return spreadColocatedPoints(pins);
  }, [worldforgeAtlas, discoveredHiddenSites]);

  // Pillar 2, Task 8 (living ecology): dungeon-site states for the danger
  // overlay — every UNCLEARED site bumps the danger around its cell so the map
  // visibly reacts to nearby uncleared dungeons. Only the real world atlas (not
  // the pre-game preview) has enumerable sites; a null seed yields none.
  const worldforgeDungeonSites = useMemo(() => {
    if (!worldforgeAtlas || worldforgeSeed === 0) return undefined;
    return dungeonStatesForWorld(worldforgeSeed, clearedDungeonPaths);
  }, [worldforgeAtlas, worldforgeSeed, clearedDungeonPaths]);

  // Native-atlas cell pick → map the cell centroid to the legacy grid tile and
  // route to Enter-3D (preferred) or Travel to maintain travel contracts.
  // SP2 tiered drill-down: clicking a World Forge cell descends into its submap
  // (SP1 engine), and clicking a sub-cell recurses (world → region → local → …).
  // A stack of {model, ctx} tiers; "Ascend" pops back up. Reset on view/seed change.
  const SUBMAP_COUNT = 160;
  // A drill tier is a Voronoi submap, a generated SP-T town plan (the deepest 2D
  // tier), or — at the region tier — a neighbourhood (focus cell + atlas
  // neighbours with fog-of-war). For a neighbourhood tier, `model`/`ctx` are the
  // focus cell's submap so deeper drilling flows through the same handler.
  type DrillTier = { ctx: SubmapParentContext; model?: SubmapModel; town?: TownPlan; neighbourhood?: AtlasNeighbourhood;
    /** Sub-cell index the player occupies in this tier (drill player indicator), or null if the player isn't on this drill path. */
    playerCellIndex?: number | null;
    /** FMG burg id for a town tier — resolves the culture-type architecture style family. */
    burgId?: number };
  const [submapStack, setSubmapStack] = useState<DrillTier[]>([]);
  // Each source path keeps its own browsing camera while a child is open.
  // This transient map memory never changes a save, accepted feet or travel.
  type DrillView = {x: number; y: number; k: number};
  const atlasViewMemory = useMemo<MapViewportMemory<DrillView>>(() => ({}), [worldforgeSeed]);
  const drillViewMemories = useMemo(() => new Map<string, MapViewportMemory<DrillView>>(), [worldforgeSeed]);
  const drillViewMemory = (path: string) => {
    let memory = drillViewMemories.get(path);
    if (!memory) { memory = {}; drillViewMemories.set(path, memory); }
    return memory;
  };
  const topDrillPath = submapStack[submapStack.length - 1]?.ctx.seedPath;

  const townDrillAppliedRef = useRef(false);
  useEffect(() => {
    townDrillAppliedRef.current = false;
    setSubmapStack([]);
  }, [worldforgeSeed]);

  // Cell-native (Stage 6): land cells are explorable on the atlas. The legacy
  // grid-tile fog (mapData.tiles[].discovered via a proportional projection) is
  // removed; the owned atlas is the world view and drives the drill neighbourhood.
  const exploredCellSet = useMemo(() => new Set(exploredCellIds), [exploredCellIds]);
  const isExploredCell = useCallback((cellId: number): boolean => {
    if (!worldforgeAtlas || (worldforgeAtlas.pack.cells.h?.[cellId] ?? 0) < 20) return false;
    // The current location is always known. Every other polygon must have a
    // persisted arrival discovery; land height alone is geography, not memory.
    return cellId === playerAtlasCell || exploredCellSet.has(cellId);
  }, [exploredCellSet, playerAtlasCell, worldforgeAtlas]);

  // Build a region-tier neighbourhood centered on an atlas cell.
  const buildNeighbourTier = useCallback((cellId: number): DrillTier | null => {
    if (!worldforgeAtlas) return null;
    const nbh = buildAtlasNeighbourhood(worldforgeAtlas, cellId, isExploredCell, rootSeedPath(worldforgeSeed), { submapCount: SUBMAP_COUNT });
    if (nbh.cells.length === 0) return null;
    const focusModel = nbh.cells.find((c) => c.isFocus)?.model;
    // If this region IS the player's atlas cell, mark the sub-cell they occupy.
    const playerCellIndex = cellId === playerAtlasCell && focusModel ? playerSubCellIndex(focusModel) : null;
    return { ctx: nbh.focusCtx, model: focusModel, neighbourhood: nbh, playerCellIndex };
  }, [worldforgeAtlas, worldforgeSeed, isExploredCell, playerAtlasCell]);

  const handleAtlasDrill = useCallback((info: CellTraits) => {
    if (!isExploredCell(info.i)) {
      showMapNotice('That region is still unexplored — travel there before descending into its local map.');
      return;
    }
    const tier = buildNeighbourTier(info.i);
    if (tier) {
      setSubmapStack([tier]);
      return;
    }
    // WM6: clicking a non-drillable cell (open water / edge / empty region) used to
    // do nothing silently — give an explicit cue so Explore doesn't feel broken.
    showMapNotice("Nothing to explore here — try a cell on land.");
  }, [buildNeighbourTier, isExploredCell, showMapNotice]);

  // Build the drill stack [Region, Town] that lands directly on a burg's town
  // plan — the same two tiers a manual World → cell → burg drill produces,
  // assembled from the existing helpers so the result is byte-identical. Drills
  // to the burg's OWN atlas cell (`pack.burgs[burgId].cell`), NOT the player's
  // cell: the player commonly stands in a cell adjacent to the town's, since the
  // 3D ground window spans several atlas cells. Returns null if the burg can't
  // be resolved to a settled cell.
  const buildTownDrillStack = useCallback((burgId: number): DrillTier[] | null => {
    if (!worldforgeAtlas) return null;
    const pack = worldforgeAtlas.pack as unknown as { burgs?: Array<{ cell?: number } | undefined> };
    const burgCell = pack.burgs?.[burgId]?.cell;
    if (burgCell == null) return null;
    const regionTier = buildNeighbourTier(burgCell);
    if (!regionTier || !regionTier.model) return null;
    // Prefer the model's own burg index; fall back to the matching burg subcell,
    // then to any burg subcell (a one-burg focus cell has exactly one).
    let burgIdx = regionTier.model.burgCellIndex ?? -1;
    if (burgIdx < 0) burgIdx = regionTier.model.cells.findIndex((c) => c.feature?.kind === 'burg' && c.feature.id === burgId);
    if (burgIdx < 0) burgIdx = regionTier.model.cells.findIndex((c) => c.feature?.kind === 'burg' && c.feature.id != null);
    if (burgIdx < 0) return null;
    const cell = regionTier.model.cells[burgIdx];
    if (!cell || cell.feature?.kind !== 'burg' || cell.feature.id == null) return null;
    const childCtx = normalizeCtxScale(submapCellToChildContext(cell, regionTier.ctx, regionTier.model.cells));
    if (childCtx.polygon.length < 3) return null;
    const town = getCanonicalTownPlan(worldforgeAtlas, worldforgeSeed, cell.feature.id, layoutRevisionForBurg(cell.feature.id),observedSourceForBurg(cell.feature.id));
    return [regionTier, { ctx: childCtx, town, playerCellIndex: 0, burgId: cell.feature.id }];
  }, [worldforgeAtlas, worldforgeSeed, buildNeighbourTier, layoutRevisionForBurg,observedSourceForBurg]);

  // One-shot: when the 3D HUD's "Town Plan" button opens the map, drill straight
  // to the 3D world's town instead of the fit-to-world atlas. Mirrors AtlasSvgView's
  // consumeMapCenterOnPlayer mount-consume; MapPane mounts fresh per map open, so
  // we capture the flag (+ target burg) once, then seed the stack as soon as the
  // atlas is ready (runs after the [worldforgeSeed] reset above, so it isn't clobbered).
  // Capture the one-shot request exactly once per mount. The guard + "never
  // re-apply null" matters under React StrictMode, whose double-invoke would
  // otherwise consume the (already-cleared) signal a second time and wipe the
  // captured burg. We deliberately do NOT clear the target on success: the
  // sibling [worldforgeSeed] reset effect re-runs on StrictMode's second pass
  // and empties the stack, so the drill effect must be free to re-seed it. The
  // target only changes on a real remount (a fresh map open), where refs reset.
  const wantDrillBurgRef = useRef<number | null>(null);
  const drillConsumedRef = useRef(false);
  useEffect(() => {
    if (drillConsumedRef.current) return;
    drillConsumedRef.current = true;
    const req = consumeMapDrillToPlayerTown();
    if (req.wanted) wantDrillBurgRef.current = req.burgId;
  }, []);
  useEffect(() => {
    const burgId = wantDrillBurgRef.current;
    if (burgId == null || !worldforgeAtlas || townDrillAppliedRef.current) return;
    const stack = buildTownDrillStack(burgId);
    if (stack) {
      // Town Plan chooses the opening view once. Live clock/exploration updates
      // must not pull the player's later regional browsing back into town.
      // The world reset above also resets this guard for StrictMode's replay.
      townDrillAppliedRef.current = true;
      setSubmapStack(stack);
    }
  }, [worldforgeAtlas, buildTownDrillStack]);

  // Click a neighbour in the neighbourhood view → recenter on it, but only if
  // explored (unexplored cells stay grey/info-only until physically traveled to).
  const handleRecenter = useCallback((cellId: number) => {
    if (!isExploredCell(cellId)) return;
    const tier = buildNeighbourTier(cellId);
    if (tier) setSubmapStack((stack) => [...stack.slice(0, -1), tier]);
  }, [buildNeighbourTier, isExploredCell]);

  // Worldforge cell pick routes by interaction mode:
  // Explore (pan) drills into the recursive submap.
  // Travel / Enter-3D resolve the cell to its legacy grid tile for movement contracts.
  const handleWorldforgePick = useCallback((info: CellTraits) => {
    if (interactionMode === 'pan') { handleAtlasDrill(info); return; }
    if (!worldforgeAtlas) return;
    const p = worldforgeAtlas.pack.cells.p?.[info.i];
    if (!p) return;
    // Grid retirement: the click is cell-native. The onTileClick/onEnter3DAtCell
    // x,y args are vestigial bookkeeping (App resolves the location from the
    // destinationCell/anchor cellId, never from x,y), so pass 0,0.
    if (interactionMode === 'enter3d' && allow3DEntry && onEnter3DAtCell) {
      // Cell-native entry: carry the EXACT clicked cell (burg-centered when the
      // cell is settled, so the Locale frames the town instead of wilderness).
      const anchor = entry3DAnchorForCell(worldforgeAtlas, info.i);
      const refusal = onEnter3DAtCell(
        0,
        0,
        synthCellTile(worldforgeAtlas, anchor.cellId, 0, 0, isExploredCell(anchor.cellId)),
        anchor,
      );
      if (typeof refusal === 'string') showMapNotice(refusal, 8000);
      return;
    }
    const tile = synthCellTile(worldforgeAtlas, info.i, 0, 0);
    if (interactionMode === 'travel' && allowTravel) {
      // ── Ship voyage branch ────────────────────────────────────────────────
      // When the player is sailing an owned ship, clicking the map picks a
      // destination port. The ship must already be at the player's current port
      // (embark gate). If the destination is not a port, reject honestly.
      if (seaPref === 'ship') {
        const mmRoute = planAtlasMultiModal(info.i);
        if (!mmRoute) { showMapNotice("Can't sail there — no route from your port."); return; }
        const voyage = shipVoyageFromDestination(
          info.i,
          worldforgeAtlas.pack,
          mmRoute,
        );
        if (!voyage) {
          // Destination is not a port — reject without teleporting (WM9 cue).
          showMapNotice("That isn't a port — pick a harbour to sail to.");
          return;
        }
        if (onSetSail) {
          onSetSail(voyage.destinationBurgId, voyage.seaMiles, voyage.danger);
        }
        return;
      }
      if (!travelFatigue.known) { showMapNotice(travelFatigue.reason, 8000); return; }
      // ── Ordinary land/ferry travel ────────────────────────────────────────
      // Resolve the planned route to the picked cell → real trip duration + a
      // pre-rolled "danger on the road" encounter, handed to the world-move
      // contract so the game clock advances by travel time, not a flat hour.
      // Sea cells are transit edges, never destinations. Multimodal routing
      // already constrains land/sea transfers to ports; snapping a clicked lane
      // ashore here would bypass that conservation rule.
      if (!isAtlasLandCell(info.i)) {
        showMapNotice("Choose a land or port destination — ferry lanes are transit, not destinations.");
        return;
      }
      const route = planSelectedAtlasRoute(info.i);
      if (!route) {
        // WM9: no land/ferry route to the picked cell (unreachable / across open
        // water). The hover readout already reads "No route to here"; mirror it on
        // click with a brief cue instead of a silent no-op.
        showMapNotice("Can't travel there — no route.");
        return;
      }
      // ── Ferry fare (travel G15) ───────────────────────────────────────────
      // A HIRED ferry charges a fare for its sea legs. Compute it from the
      // multimodal route (which separates sea miles) and gate affordability
      // BEFORE the provisioning flow: an unaffordable crossing is rejected
      // honestly instead of teleporting for free. Owned ships pay no fare and
      // never reach here (the seaPref==='ship' branch returns above); an all-land
      // ferry-mode trip has no sea miles, so fare is 0 and nothing is charged.
      const ferryRoute = seaPref === 'ferry' ? planAtlasMultiModal(info.i) : null;
      const ferryFareGp = ferryRoute ? ferryFare(ferryRoute) : 0;
      if (ferryFareGp > 0 && partyGold < ferryFareGp) {
        showMapNotice(`Not enough gold for the ferry — the fare is ${ferryFareGp} gp.`);
        return;
      }
      // ── Encounter roll (travel G16) ───────────────────────────────────────
      // A committed trip's danger follows its medium. All-land trips keep the
      // road-ambush table exactly as before. A trip that crosses any sea cell
      // (a hired ferry) rolls the SEA table instead, scaled by the route's sea
      // danger tier (lane/coastal/open) — maritime travel is its own gameplay,
      // not a reskinned land ambush. Owned-ship voyages never reach here: they
      // commit through onSetSail above and resolve day-by-day at sea (Naval).
      const hasSeaLeg = route.cells.some((c) => !isAtlasLandCell(c));
      const { encounter, encounterMessage } = encounterMetaForRoute(route);
      // Cell-native arrival (Stage 4): carry the EXACT destination cell + its 3D-entry
      // anchor so arrival lands that cell (not the lossy tx/ty reverse-derive), resets
      // Locale feet, and frames the destination town on a later Enter-3D. The tx/ty
      // above stay lossy bookkeeping only. Reuses the protected Stage-1 helpers; no new
      // mapping, no cell→tile→cell round-trip.
      const destCellId = info.i;
      const destinationCell = {
        cellId: destCellId,
        anchor: entry3DAnchorForCell(worldforgeAtlas, info.i),
        // Name the destination when it's a burg so arrival reads "Traveled to
        // <Town>." instead of the anti-immersive "Traveled to a new place."
        name: describeCell(worldforgeAtlas, destCellId)?.burg?.name,
      };
      // ── Navigation drift (travel G2) ──────────────────────────────────────
      // An OFF-ROAD land trip risks getting lost (DMG p.111): a failed Survival
      // check vs the route's governing navigation DC drifts the party a wrong
      // heading and burns extra hours. Sea trips never roll (you don't get "lost"
      // following a ferry lane); the road exemption lives inside deriveNavDrift
      // (an all-maintained route grades to DC 0 → no roll). Seeded by (worldSeed,
      // destination cell) so a given world + trip always reproduces the same
      // lost/not-lost + drift — the party still ARRIVES at destinationCell (the
      // drift is time-only, never a wrong-cell teleport).
      const navDrift = hasSeaLeg
        ? undefined
        : deriveNavDrift(
            // Reuse the per-atlas memo; non-null under the atlas guard above
            // (the ?? fallback only satisfies narrowing).
            navInfoOf ?? buildNavInfoFn(worldforgeAtlas),
            route.cells,
            route.points,
            partySurvivalModifier,
            new SeededRandom((worldforgeSeed ?? 0) + destCellId * 6271 + 29),
          );
      // ── Trip event (mountains spec §3) ────────────────────────────────────
      // ONE seeded travel event per committed LAND trip — the roll that finally
      // fires the dormant biome pools (mountain, forest_haunted, …) in real
      // play. Land only, like navDrift: you don't meet a rockslide on a ferry.
      // ONE SeededRandom instance (worldSeed, destination cell — its own prime
      // stream, distinct from navDrift's) feeds the whole roll: chance gate,
      // pool pick, then the party's check d20, so a given world + trip always
      // reproduces the same event and resolution. The check reads the party's
      // best member for the event's skill straight off transportParty (bound
      // to gameState.party — the same array the survival modifier reads).
      const tripRng = new SeededRandom((worldforgeSeed ?? 0) + destCellId * 9973 + 41);
      const tripEvent = hasSeaLeg
        ? undefined
        : rollTripEvent(
            route.cells,
            (c) => biomeIdForCell(worldforgeSeed ?? 0, c),
            (skill) => bestPartyCheckTotal(transportParty, skill, tripRng),
            tripRng,
          );
      // Charge the same rounded route plus delays that the travel executor
      // advances. A navigation setback still uses food and water on the road.
      const tripSeconds = Math.max(0, Math.round(route.minutes * 60));
      const delaySeconds = (navDrift?.lost ? Math.max(0, Math.round(navDrift.extraSeconds)) : 0)
        + Math.max(0, Math.round(tripEvent?.extraSeconds ?? 0));
      const totalSeconds = tripSeconds + delaySeconds;
      const { days: tripDays, remainderMinutes } = tripDaysAndRemainder(totalSeconds / 60, travelMinutesRemainder);
      const decision = decideTravelProvision({
        foodDays: daysOfFood(provisionInventory),
        waterDays: daysOfWater(provisionInventory),
        partySize,
        tripDays,
        mode: 'full',
      });
      // Ungated/in-range trips still need an explicit departure. Review the
      // existing metadata; cancellation never reaches the gameplay executor.
      if (partySize <= 0 || decision.status.inRange) {
        const provision: TravelProvisionEffect | undefined = partySize > 0
          ? { rationsToSpend: decision.rationsToSpend, waterToSpend: decision.waterToSpend, remainderMinutes }
          : undefined;
        // Terrain danger is the route's highest rating, not its encounter chance.
        // Reuse the same pure seeded calculation as the committed consequence;
        // show only its probability, never the already-resolved future outcome.
        // A sea encounter can also be nonhostile, so the label stays neutral.
        const encounterChance = hasSeaLeg
          ? rollSeaEncounter(route, cell => !isAtlasLandCell(cell), routeSeaDanger(worldforgeAtlas, route.cells), rootSeedPath(worldforgeSeed)).chance
          : rollTravelEncounter(route, rootSeedPath(worldforgeSeed)).chance;
        const forcedMarch = planForcedMarch(travelFatigue.minutes, totalSeconds);
        setPendingTravel(null);
        setPendingJourneyReview({ cellId: info.i, tile, route,
          meta: { seconds: tripSeconds, routeLineage: { fromCellId: route.cells[0], intendedCellId: info.i, cells: [...route.cells] }, encounterMessage, encounter, provision, destinationCell, ...(ferryFareGp > 0 ? { ferryFareGp } : {}), ...(forcedMarch ? { forcedMarch } : {}), ...(navDrift ? { navDrift } : {}), ...(tripEvent ? { tripEvent } : {}) },
          label: destinationCell.name ?? `Cell #${info.i}`, inputs: journeyReviewInputs,
          transportLabel: selectedTransport.label,
          preference: routePreference === 'cautious' ? 'Favor safer ground' : 'Fastest route', encounterChance,
          terrain: [...new Set(route.cells.map(cell => cellTraits(worldforgeAtlas, cell).biome).filter(Boolean))].join(' → '),
        });
        return;
      }
      // Underprovisioned → open the choice flow instead of moving. Carry the fare
      // so it's deducted on a full-completion commit after the choice resolves.
      setPendingJourneyReview(null);
      setPendingTravel({
        cellId: info.i,
        route,
        totalSeconds, navDrift, tripEvent,
        encounterMessage,
        encounter,
        ...(ferryFareGp > 0 ? { ferryFareGp } : {}),
      });
    }
  }, [interactionMode, handleAtlasDrill, worldforgeAtlas, allow3DEntry, onEnter3DAtCell, allowTravel, onTileClick, planSelectedAtlasRoute, planAtlasMultiModal, worldforgeSeed, provisionInventory, partySize, partyGold, partySurvivalModifier, transportParty, navInfoOf, seaPref, onSetSail, showMapNotice, isAtlasLandCell, isExploredCell, encounterMetaForRoute, journeyReviewInputs, selectedTransport, routePreference, fatigueKey]);

  // ── Underprovisioned travel choice resolution ──────────────────────────────
  // Exact route cells and cumulative edge minutes resolve a partial stop; no
  // graph-point interpolation or nearest-land rewrite changes the itinerary.
  // Resolve the player's choice on an underprovisioned trip. `half`/`push` commit
  // immediately; `forage` first rolls the biome-yield forage loop (extra food-days
  // + time cost + a possible tainted/wasted outcome) and then commits. If supplies
  // (after foraging/half-rations) still don't cover the trip, the party PUSHES ON
  // and auto-halts at the last time-paid land cell on the route, arriving starving.
  const resolvePendingTravel = useCallback((choice: 'half' | 'push' | 'forage') => {
    const pt = pendingTravel;
    if (!pt || !worldforgeAtlas) return;
    if (!travelFatigue.known) { showMapNotice(travelFatigue.reason, 8000); setPendingTravel(null); return; }
    const foodDays = daysOfFood(provisionInventory);
    const waterDays = daysOfWater(provisionInventory);
    const mode: RationMode = choice === 'half' ? 'half' : 'full';

    let forageFoodDays = 0;
    let extraSeconds = 0;
    const extraConditions: string[] = [];
    let forageNote: string | null = null;
    if (choice === 'forage') {
      const biome = cellTraits(worldforgeAtlas, pt.cellId).biome ?? 'Grassland';
      const rng = new SeededRandom((worldforgeSeed ?? 0) + pt.cellId * 7919 + 13);
      const out = forage({ resource: 'food', biome, partySize, survivalModifier: partySurvivalModifier }, rng);
      forageFoodDays = out.resourceDaysGained;
      extraSeconds += out.timeCostMinutes * 60;
      if (out.hazard === 'tainted') {
        extraConditions.push('poisoned');
        forageNote = 'You forage as you travel, but some of what you gather is tainted — the party falls ill.';
      } else if (out.hazard === 'wasted') {
        forageNote = 'You spend time foraging but return nearly empty-handed.';
      } else if (forageFoodDays > 0) {
        forageNote = `You forage along the way, gathering about ${forageFoodDays} day${forageFoodDays === 1 ? '' : 's'} of food.`;
      }
    }

    // Foraging time belongs to the supply choice too. Retain original route
    // delays, while adding only the actual new time spent gathering food.
    const { days: tripDays, remainderMinutes } = tripDaysAndRemainder((pt.totalSeconds + extraSeconds) / 60, travelMinutesRemainder);
    const decision = decideTravelProvision({ foodDays, waterDays, partySize, tripDays, mode, forageFoodDays });

    if (decision.status.inRange) {
      const conditions = [...(mode === 'half' ? ['fatigued'] : []), ...extraConditions];
      const provision: TravelProvisionEffect = {
        rationsToSpend: decision.rationsToSpend,
        waterToSpend: decision.waterToSpend,
        remainderMinutes,
        ...(conditions.length ? { conditions } : {}),
        note: forageNote,
      };
      const target = synthCellTile(worldforgeAtlas, pt.cellId, 0, 0); // cell-synthesized tile (Stage 6)
      // Cell-native arrival (Stage 4): the trip completes at the destination cell, so
      // carry it intact (same as the ungated commit). A partial-stop below uses
      // the route's exact intermediate cell and never re-derives through a lossy
      // graph point or legacy tile.
      const destinationCell = {
        cellId: pt.cellId,
        anchor: entry3DAnchorForCell(worldforgeAtlas, pt.cellId),
      };
      // Full-completion commit → deduct the hired-ferry fare (travel G15). A
      // partial-stop halt (below) never crosses to the destination, so it isn't
      // charged.
      const fullSeconds = Math.round(pt.route.minutes * 60 + extraSeconds);
      const fullForcedMarch = planForcedMarch(travelFatigue.minutes, pt.totalSeconds + extraSeconds);
      // Supply choices keep the original route's exact event and navigation
      // results. A partial halt below still omits effects beyond that halt.
      const fullRoute = pt.route;
      const fullNavDrift = pt.navDrift;
      const fullTripEvent = pt.tripEvent;
      if (target) onTileClick(0, 0, target, {
        seconds: fullSeconds,
        routeLineage: { fromCellId: fullRoute.cells[0], intendedCellId: pt.cellId, cells: [...fullRoute.cells] },
        provision,
        destinationCell,
        encounterMessage: pt.encounterMessage,
        encounter: pt.encounter,
        ...(pt.ferryFareGp ? { ferryFareGp: pt.ferryFareGp } : {}),
        ...(fullForcedMarch ? { forcedMarch: fullForcedMarch } : {}),
        ...(fullNavDrift ? { navDrift: fullNavDrift } : {}),
        ...(fullTripEvent ? { tripEvent: fullTripEvent } : {}),
      });
      setPendingTravel(null);
      return;
    }

    // Still short → partial-stop at the last sustainable point along the route.
    const haltIndex = routeHaltIndex(
      pt.route,
      Math.max(0, decision.sustainableDays * 24 * 60 - travelMinutesRemainder - extraSeconds / 60),
      isAtlasLandCell,
    );
    const haltCellId = haltIndex >= 0 ? pt.route.cells[haltIndex] : undefined;
    if (haltCellId == null) { setPendingTravel(null); return; }
    const targetTile = synthCellTile(worldforgeAtlas, haltCellId, 0, 0);
    const elapsedMinutes = pt.route.cumulativeMinutes?.[haltIndex]
      ?? (pt.route.cells.length <= 1 ? 0 : pt.route.minutes * (haltIndex / (pt.route.cells.length - 1)));
    const haltSeconds = Math.round(elapsedMinutes * 60 + extraSeconds);
    const { remainderMinutes: haltRemainder } = tripDaysAndRemainder(haltSeconds / 60, travelMinutesRemainder);
    const provision: TravelProvisionEffect = {
      rationsToSpend: decision.rationsToSpend,
      waterToSpend: decision.waterToSpend,
      remainderMinutes: haltRemainder,
      conditions: ['starving', ...extraConditions],
      companionLoyaltyDelta: -15,
      note: `${forageNote ? forageNote + ' ' : ''}Your supplies run out on the road. The party halts, starving.`,
    };
    // Cell-native halt (grid retirement): the wilderness arrival id is derived
    // from destinationCell, so the halt MUST carry the halt point's cell or the
    // move dead-ends in the "current world map area" no-op branch.
    const haltCell = {
      cellId: haltCellId,
      anchor: entry3DAnchorForCell(worldforgeAtlas, haltCellId),
    };
    const haltForcedMarch = planForcedMarch(travelFatigue.minutes, haltSeconds);
    const haltRoute = planSelectedAtlasRoute(haltCellId);
    const haltEncounter = haltRoute ? encounterMetaForRoute(haltRoute) : {};
    onTileClick(0, 0, targetTile, {
      seconds: haltSeconds,
      routeLineage: { fromCellId: pt.route.cells[0], intendedCellId: pt.cellId, cells: [...pt.route.cells] },
      provision,
      destinationCell: haltCell,
      ...haltEncounter,
      ...(haltForcedMarch ? { forcedMarch: haltForcedMarch } : {}),
    });
    setPendingTravel(null);
  }, [pendingTravel, worldforgeAtlas, provisionInventory, partySize, partySurvivalModifier, transportParty, navInfoOf, worldforgeSeed, onTileClick, isAtlasLandCell, planSelectedAtlasRoute, encounterMetaForRoute, travelMinutesRemainder, fatigueKey, showMapNotice]);

  // Display status for the pending choice panel (binding resource + shortfall).
  const pendingStatus = useMemo(() => {
    if (!pendingTravel) return null;
    return decideTravelProvision({
      foodDays: daysOfFood(provisionInventory),
      waterDays: daysOfWater(provisionInventory),
      partySize,
      tripDays: tripDaysFromMinutes(pendingTravel.totalSeconds / 60, travelMinutesRemainder),
      mode: 'full',
    }).status;
  }, [pendingTravel, provisionInventory, partySize, travelMinutesRemainder]);

  // Display the same rounded duration used by the supply and fatigue quote;
  // the event outcome remains hidden until this journey is actually committed.
  const reviewedMeta = pendingJourneyReview?.meta;
  const reviewedDelaySeconds = (reviewedMeta?.navDrift?.lost
    ? Math.max(0, Math.round(reviewedMeta.navDrift.extraSeconds)) : 0)
    + Math.max(0, Math.round(reviewedMeta?.tripEvent?.extraSeconds ?? 0));
  const reviewedTotalSeconds = (reviewedMeta?.seconds ?? 0) + reviewedDelaySeconds;

  // These display submaps are not a georeferenced journey receipt. Ask the
  // gameplay authority about initial entry at the real Atlas cell; a live body
  // must resume explicitly or take the reviewed Atlas journey path.
  const handleEnter3DHere = useCallback(() => {
    if (!worldforgeAtlas || !onEnter3DAtCell) return;
    const cellId = submapStack[0]?.neighbourhood?.focusCellId;
    if (cellId == null) return;
    // Cell-native entry: the focus cell IS a real atlas cell — anchor on it
    // directly (burg-centered if settled) for initial current-area entry. The
    // x,y args are vestigial bookkeeping (App uses the anchor cellId), so pass 0,0.
    const anchor = entry3DAnchorForCell(worldforgeAtlas, cellId);
    // The gameplay authority can refuse a focus reset without closing this map.
    // Keep the reason visible here; the message log is behind the modal.
    const refusal = onEnter3DAtCell(0, 0, synthCellTile(worldforgeAtlas, cellId, 0, 0, isExploredCell(cellId)), anchor);
    if (typeof refusal === 'string') showMapNotice(refusal, 8000);
  }, [worldforgeAtlas, onEnter3DAtCell, submapStack, isExploredCell, showMapNotice]);

  // Explicit body resume, distinct from selecting a fresh focus in the map. Uses
  // the same canonical playerAtlasCell as the "Find Me" marker, so the entry
  // point always matches where the map says you are.
  const handleEnter3DAtPlayer = useCallback(() => {
    if (!worldforgeAtlas || !onEnter3DAtCell || playerAtlasCell == null) return;
    const anchor = entry3DAnchorForCell(worldforgeAtlas, playerAtlasCell);
    const refusal = onEnter3DAtCell(0, 0, synthCellTile(worldforgeAtlas, anchor.cellId, 0, 0, true), anchor, true);
    if (typeof refusal === 'string') showMapNotice(refusal, 8000);
  }, [worldforgeAtlas, onEnter3DAtCell, playerAtlasCell, showMapNotice]);

  const handleSubmapDrill = useCallback((siteIndex: number) => {
    setSubmapStack((stack) => {
      // Cap drill depth at L3 (Locale 1): World → Region → Local → Locale 1 (stop).
      // L3 is the leaf rung — drill into a burg here for the town, or Enter 3D.
      if (stack.length >= 3) return stack;

      const top = stack[stack.length - 1];
      if (!top || !top.model) return stack; // town tiers are leaves — no deeper drill
      const cellIdx = top.model.cells.findIndex((c) => c.siteIndex === siteIndex);
      const cell = top.model.cells[cellIdx];
      if (!cell) return stack;
      // The drill stays on the player's path only if they drilled INTO the very
      // sub-cell they occupy. Then the child's player sub-cell is re-derived.
      const onPlayerPath = top.playerCellIndex != null && cellIdx === top.playerCellIndex;
      // The parent submap's own cells are the child's adjacency source, so the
      // deeper tier blends toward its neighbouring sub-biomes too.
      const childRaw = submapCellToChildContext(cell, top.ctx, top.model.cells);
      if (childRaw.polygon.length < 3) return stack;
      // Normalize the sub-cell to a canonical span so each tier has healthy
      // geometry (a sub-cell is tiny → sliver wards/cells otherwise). Fit-to-view
      // means absolute scale is irrelevant to display.
      const childCtx = normalizeCtxScale(childRaw);
      // Settled (burg) cell → bottom out into the CANONICAL town plan, keyed by
      // (atlas, burgId), so the 2D town is byte-identical to the 3D ground town
      // for the same burg (Worldforge Option B). The burgId rides on the leaf
      // feature (l0Adapter sets it from the FMG burg).
      if (cell.feature?.kind === 'burg' && cell.feature.id != null) {
        const town = getCanonicalTownPlan(worldforgeAtlas, worldforgeSeed, cell.feature.id, layoutRevisionForBurg(cell.feature.id),observedSourceForBurg(cell.feature.id));
        return [...stack, { ctx: childCtx, town, playerCellIndex: onPlayerPath ? 0 : null, burgId: cell.feature.id }];
      }
      const childModel = generateSubmap(childCtx, { count: SUBMAP_COUNT });
      return [...stack, { model: childModel, ctx: childCtx, playerCellIndex: onPlayerPath ? playerSubCellIndex(childModel) : null }];
    });
  }, [worldforgeAtlas, worldforgeSeed, layoutRevisionForBurg,observedSourceForBurg]);

  const handleAscend = useCallback(() => setSubmapStack((stack) => stack.slice(0, -1)), []);
  // Pop the drill stack to a given depth (0 = back to the atlas / World tier).
  const handleAscendTo = useCallback((depth: number) => {
    setSubmapStack((stack) => (depth <= 0 ? [] : stack.slice(0, depth)));
  }, []);

  // Human tier name by drill depth (1-based): region → local → then locale.
  const tierName = (depth: number): string =>
    depth === 1 ? 'Region' : depth === 2 ? 'Local' : `Locale ${depth - 2}`;

  // Architecture style family for the town at the top of the drill stack — same
  // resolution the 3D ground bake uses (culture TYPE → family), so the 2D map
  // paints the SAME buildings the SAME colors as the 3D town for this burg.
  const topTownBurgId = submapStack[submapStack.length - 1]?.burgId;
  const [inspectedBuilding, setInspectedBuilding] = useState<{ burgId: number; plotId: number } | null>(null);
  // Closing the floor plan must uncover the selected destination, not erase it.
  // This presentation state never grants movement, entry or a keeper service.
  const [buildingDetailsOpen, setBuildingDetailsOpen] = useState(true);
  // On a phone, inspection controls can cover the entire plan. Returning from
  // details folds those controls away while keeping the destination and map.
  const [townMapToolsOpen, setTownMapToolsOpen] = useState(true);
  const [onlyLodgingBuildings, setOnlyLodgingBuildings] = useState(false);
  useEffect(() => {setOnlyLodgingBuildings(false);}, [topTownBurgId]);
  const localBuildingChoices = useMemo(() => {
    // Inspect belongings only in the settlement the player currently occupies.
    if (topTownBurgId == null || !worldforgeAtlas || !onTownKeeperAction) return [];
    const burg = worldforgeAtlas.pack.burgs?.[topTownBurgId];
    if (burg?.cell !== playerAtlasCell) return [];
    return townBuildingChoices(worldforgeSeed, topTownBurgId, layoutRevisionForBurg(topTownBurgId),observedSourceForBurg(topTownBurgId));
  }, [topTownBurgId, worldforgeAtlas, onTownKeeperAction, playerAtlasCell, worldforgeSeed, layoutRevisionForBurg,observedSourceForBurg]);
  // Shared business names do not identify a unique destination. Keep every
  // saved name and source plot, and distinguish only colliding menu labels by
  // the same one-based building number already used for unnamed houses.
  const localBuildingLabels = useMemo(() => {
    const labels = localBuildingChoices.map(building => {
      const name = topTownBurgId == null ? undefined : getTownBusinessName?.(topTownBurgId, building.id);
      return {id: building.id, label: (name ?? (building.role + ' ' + (building.id + 1)))
        + (building.buildingType ? ' · ' + building.buildingType.replaceAll('-', ' ') : '')};
    });
    const counts = new Map<string, number>();
    for (const {label} of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    return new Map(labels.map(({id, label}) => [id, counts.get(label)! > 1 ? label + ' · building ' + (id + 1) : label]));
  }, [localBuildingChoices, topTownBurgId, getTownBusinessName]);
  const topTownStyleFamily = useMemo(() => {
    if (topTownBurgId == null) return undefined;
    return styleFamilyForCultureType(getBurgCultureType(worldforgeSeed, topTownBurgId));
  }, [topTownBurgId, worldforgeSeed]);

  // The burg's inherited water in the plan's normalized frame — the SAME
  // polylines the generator seated docks/bridges against, so the 2D drill
  // finally shows the river those structures sit on (previously invisible).
  const topTownWater = useMemo(() => {
    if (topTownBurgId == null || !worldforgeAtlas) return undefined;
    const wf = getCanonicalTownWaterFeatures(worldforgeAtlas, topTownBurgId, worldforgeSeed);
    // Rivers and coast are kept APART: a river is a channel drawn as a wide
    // ribbon at its own width, a coast is a shoreline drawn as a thin edge.
    // Merging them made the shoreline render as a river stub with a rounded cap.
    return { rivers: wf.rivers, coast: wf.coast, riverWidth: wf.riverWidthCanon };
  }, [topTownBurgId, worldforgeAtlas, worldforgeSeed]);

  // The burg's SETTLEMENT FLAVOR — tagline, cultural signature, encounter hooks —
  // derived from the same burg the plan above was generated from. Until this
  // wiring the authored profiles in `villagePersonalityProfiles` had exactly one
  // caller, the retired 2D village generator, so no player ever read a line of
  // them (deepdive village-generator-vs-worldforge-town.md finding 7).
  const topTownPersonality = useMemo(() => {
    if (topTownBurgId == null || !worldforgeAtlas) return undefined;
    return getCanonicalTownPersonality(worldforgeAtlas, worldforgeSeed, topTownBurgId, layoutRevisionForBurg(topTownBurgId)).profile;
  }, [topTownBurgId, worldforgeAtlas, worldforgeSeed, layoutRevisionForBurg]);

  // Submap-tier travel: a route field over the drilled tier's Voronoi cells from
  // the player's sub-cell, so the same route preview works inside the drill.
  const submapTravelField = useMemo(() => {
    if (interactionMode !== 'travel') return null;
    const top = submapStack[submapStack.length - 1];
    if (!top?.model || top.playerCellIndex == null) return null;
    return planRoutesFrom(buildSubmapTravelGraph(top.model), top.playerCellIndex, {
      milesPerUnit: 0.02, // ~20 miles across a normalized region tier
      speedMph: partyTravelSpeedMph,
      timeCostMultiplier: seasonTravelMultiplier,
      preference: routePreference,
    });
  }, [interactionMode, submapStack, selectedTransport, partyTravelSpeedMph, seasonTravelMultiplier, routePreference]);
  const planSubmapRoute = useCallback((idx: number) => submapTravelField?.to(idx) ?? null, [submapTravelField]);

  const prepareAndRegenerate = useCallback((nextSeed: number) => {
    // Prepare before publishing the new seed. Several established seed-change
    // effects synchronously read getBridgeAtlas; installing the worker result
    // first keeps those consumers exact while preventing a duplicate main-thread
    // generation stall.
    void prepareResponsiveAtlas({
      seed: nextSeed,
      clearedDungeonPaths: clearedDungeonPaths ? [...clearedDungeonPaths] : undefined,
    }).then(
      () => onRegenerateWorld?.(nextSeed),
      (error: unknown) => showMapNotice(
        `World generation failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }, [clearedDungeonPaths, onRegenerateWorld, showMapNotice]);

  const handleRegenerateWithSeed = useCallback(() => {
    // Locked previews can still be reached from deep links or old UI state.
    // Keep the handler defensive so a disabled-looking control can never
    // regenerate a world behind an active run or existing save.
    if (!canRegenerateWorld) return;
    if (!onRegenerateWorld) return;
    const parsedSeed = Number.parseInt(seedInput.trim(), 10);
    const nextSeed = Number.isFinite(parsedSeed) && Math.abs(parsedSeed) > 0
      ? Math.abs(parsedSeed)
      : generateWorldSeed();
    prepareAndRegenerate(nextSeed);
  }, [canRegenerateWorld, onRegenerateWorld, prepareAndRegenerate, seedInput]);

  const handleRerollSeed = useCallback(() => {
    // Match the same player-facing lock as the Apply Seed button. This preserves
    // preview browsing while preventing a locked reroll from doing hidden work.
    if (!canRegenerateWorld) return;
    if (!onRegenerateWorld) return;
    prepareAndRegenerate(generateWorldSeed());
  }, [canRegenerateWorld, onRegenerateWorld, prepareAndRegenerate]);

  // The world map toolbar is often used inside a narrow WindowFrame. Keep all
  // mode, transport, and generation controls at a real touch target size.
  const toolbarButtonClass = 'min-h-11 px-3 py-2 rounded';
  const toolbarSelectClass = 'min-h-11 px-3 py-2 rounded bg-gray-700 text-gray-100 border border-gray-500';
  const toolbarInputClass = 'min-h-11 w-40 rounded border border-gray-500 px-3 py-2 text-gray-900';

  return (
    <WindowFrame
      title={readerMode ? 'Local Survey' : isPreviewOnly ? 'World Preview' : 'World Map'}
      onClose={closeMap}
      storageKey={WINDOW_KEYS.WORLD_MAP}
      minimumSize={WORLD_MAP_MINIMUM_WINDOW_SIZE}
    >
      <div
        className="bg-gray-800 p-4 md:p-6 flex h-full w-full flex-col overflow-y-auto scrollable-content"
        style={{ backgroundImage: `url(${oldPaperBg})`, backgroundSize: 'cover' }}
      >
        {!readerMode && (learnedDirections.length > 0 || learnedLibraryTowns.length > 0) && !isPreviewOnly && (
          <section aria-label="Learned directions" className="mb-4 flex flex-wrap items-center gap-4 rounded border border-amber-700 bg-slate-900/95 px-4 py-3 text-base text-slate-100">
            <div><strong className="text-amber-200">Learned directions</strong><p className="text-sm text-slate-300">Places learned from conversations and written accounts.</p></div>
            {/* Written accounts locate the named town, through the existing
                camera-only area focus. Travel retains its separate review. */}
            {learnedLibraryTowns.map(direction => (
              <button key={direction.key} type="button"
                className="rounded border border-amber-600 bg-slate-800 px-4 py-2 text-left hover:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
                onClick={() => {setSubmapStack([]);setLearnedAreaFocus(previous=>({cellId:direction.cellId,token:(previous?.token??0)+1}));}}>
                <span className="block font-semibold">View town: {direction.name}</span>
                <span className="block text-sm text-slate-300">{direction.sourceName} · Municipal register</span>
              </button>
            ))}
            {learnedDirections.map(direction => (
              <button key={direction.companionId+':'+direction.goalId} type="button"
                className="rounded border border-amber-600 bg-slate-800 px-4 py-2 text-left hover:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
                onClick={() => {setSubmapStack([]);setLearnedAreaFocus(previous=>({cellId:direction.cellId,token:(previous?.token??0)+1}));}}>
                <span className="block font-semibold">View area: {direction.name}</span>
                <span className="block text-sm text-slate-300">{direction.companionName} · near {direction.nearbyBurgName}</span>
              </button>
            ))}
          </section>
        )}
        {readerNotice&&<p role="status" className="mb-3 text-sm text-amber-200">{readerNotice}</p>}
        {!readerMode && <div className="mb-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => { setGroundLocaleInspection(null); userPickedModeRef.current = true; setInteractionMode('pan'); }}
              className={`${toolbarButtonClass} ${interactionMode === 'pan' ? 'bg-emerald-700 text-white' : 'bg-gray-600 text-gray-100'}`}
              type="button"
              title="Click a cell to drill into its submap"
            >
              Explore
            </button>
            {allowTravel && (
              <button
                onClick={() => { setGroundLocaleInspection(null); userPickedModeRef.current = true; setInteractionMode('travel'); }}
                className={`${toolbarButtonClass} ${interactionMode === 'travel' ? 'bg-amber-700 text-white' : 'bg-gray-600 text-gray-100'}`}
                type="button"
              >
                Travel
              </button>
            )}
            {allowTravel && interactionMode === 'travel' && (
              <select
                value={transportId}
                onChange={(e) => setTransportId(e.target.value)}
                className={toolbarSelectClass}
                title="Transport for this trip — affects travel time"
                aria-label="Transport"
              >
                {transportChoices.map((t) => (
                  <option key={t.id} value={t.id}>{t.label}</option>
                ))}
              </select>
            )}
            {allowTravel && interactionMode === 'travel' && (
              <select
                value={routePreference}
                onChange={(event) => { setRoutePreference(event.target.value === 'cautious' ? 'cautious' : 'fastest'); setPendingTravel(null); }}
                className={toolbarSelectClass}
                aria-label="Route preference"
                title="Compare time, danger and supplies before setting out"
              >
                <option value="fastest">Fastest route</option>
                <option value="cautious">Favor safer ground</option>
              </select>
            )}
            {allowTravel && interactionMode === 'travel' && (
              <select
                data-testid="travel-sea-pref"
                value={seaPref}
                onChange={(e) => setSeaPref(e.target.value as SeaPreference)}
                className={toolbarSelectClass}
                title="Sea travel: hire a ferry or sail your own ship"
                aria-label="Sea travel"
              >
                <option value="none">No sea travel</option>
                <option value="ferry">Ferry (hired)</option>
                {(() => {
                  const embark = shipTravelAvailability(activeShip, playerPortBurgId);
                  return (
                    <option
                      value="ship"
                      disabled={!embark.available}
                      title={embark.reason ?? undefined}
                      data-testid="sea-pref-ship-option"
                    >
                      {embark.available ? 'Ship (owned)' : `Ship (owned) — ${embark.reason}`}
                    </option>
                  );
                })()}
              </select>
            )}
            {allowTravel && interactionMode === 'travel' && missingProvisionMessage && (
              <span
                data-testid="travel-no-provisions"
                role="status"
                className="inline-flex min-h-11 items-center px-3 py-2 rounded bg-amber-900/60 text-amber-100 border border-amber-600 font-semibold"
                title="Food or water is depleted. Check the route's supply readout before setting out."
              >
                {missingProvisionMessage}
              </span>
            )}
            {allow3DEntry && (
              <button
                onClick={() => { userPickedModeRef.current = true; setInteractionMode('enter3d'); }}
                className={`${toolbarButtonClass} ${interactionMode === 'enter3d' ? 'bg-rose-700 text-white' : 'bg-gray-600 text-gray-100'}`}
                type="button"
                title="Click a discovered cell to enter the streamed 3D world there"
              >
                Enter 3D
              </button>
            )}
            {allow3DEntry && onEnter3DAtCell && (
              <button
                onClick={handleEnter3DAtPlayer}
                disabled={playerAtlasCell == null}
                className={playerAtlasCell != null
                  ? `${toolbarButtonClass} bg-rose-900 text-rose-100 hover:bg-rose-800`
                  : `${toolbarButtonClass} bg-gray-700 text-gray-400 cursor-not-allowed`}
                type="button"
                title={playerAtlasCell != null
                  ? 'Enter the streamed 3D world at your current position'
                  : 'Your map position is unknown — travel via the map (or Enter 3D at a cell) once to establish it'}
                data-testid="enter-3d-at-player"
              >
                3D at My Location
              </button>
            )}
            {(allowTravel && interactionMode === 'travel') || (allow3DEntry && interactionMode === 'enter3d') ? (
              <button
                onClick={() => setShowPrecisionOverlay(current => !current)}
                className={`${toolbarButtonClass} ${showPrecisionOverlay ? 'bg-cyan-800 text-white' : 'bg-gray-600 text-gray-100'}`}
                type="button"
                title="Show cell targeting overlays for precise travel"
              >
                Precision
              </button>
            ) : null}
            {showGenerationControls && (
              <span className="ml-2 text-gray-800">Seed: {worldforgeSeed}</span>
            )}
          </div>

          {showGenerationControls && (
            <div className="flex items-center gap-2 flex-wrap">
              <label htmlFor="world-seed-input" className="text-gray-800 font-semibold">
                World Seed
              </label>
              <input
                id="world-seed-input"
                type="number"
                value={seedInput}
                onChange={(event) => setSeedInput(event.target.value)}
                readOnly={!canRegenerateWorld}
                aria-readonly={!canRegenerateWorld}
                title={canRegenerateWorld ? 'World seed to generate' : generationLockedReason || 'Generation is currently locked'}
                className={`${toolbarInputClass} ${canRegenerateWorld ? 'bg-white/90' : 'bg-gray-200 text-gray-600 cursor-not-allowed'}`}
              />
              <button
                onClick={handleRegenerateWithSeed}
                disabled={!canRegenerateWorld}
                className={`${toolbarButtonClass} text-white ${canRegenerateWorld ? 'bg-indigo-700 hover:bg-indigo-600' : 'bg-gray-500 cursor-not-allowed opacity-70'}`}
                type="button"
                title={canRegenerateWorld ? 'Generate world using this seed' : generationLockedReason || 'Generation is currently locked'}
              >
                Apply Seed
              </button>
              <button
                onClick={handleRerollSeed}
                disabled={!canRegenerateWorld}
                className={`${toolbarButtonClass} text-white ${canRegenerateWorld ? 'bg-violet-700 hover:bg-violet-600' : 'bg-gray-500 cursor-not-allowed opacity-70'}`}
                type="button"
                title={canRegenerateWorld ? 'Generate a fresh random world seed' : generationLockedReason || 'Generation is currently locked'}
              >
                Reroll World
              </button>
              {!canRegenerateWorld && generationLockedReason && (
                <span className="text-amber-700">{generationLockedReason}</span>
              )}
            </div>
          )}
        </div>}

        <div
          ref={worldforgeViewportRef}
          className="relative min-h-[220px] flex-grow overflow-hidden rounded bg-slate-950 border border-slate-700 md:min-h-0"
          data-testid="worldforge-map-viewport"
          data-world-seed={worldforgeSeed}
          data-island-harbors-enabled={enableIslandHarbors ? 'true' : 'false'}
        >
            {readerCheckedScope!==readerScopeKey ? <div role="status" className="p-4 text-sm text-slate-100">Opening map…</div>
            : readerRestorePending ? <div className="p-4 text-slate-100">
              <p role="status">Restoring Local survey…</p>
              <p className="mt-2 text-sm">Waiting for your saved ground source. Your position is unchanged.</p>
              <button type="button" className="mt-3 min-h-11 rounded border border-slate-500 px-4 py-2" onClick={leaveReader}>World map</button>
            </div> : !worldforgeAtlas ? (
              <div className="text-slate-100 text-sm">Forging world…</div>
            ) : groundLocaleInspection && groundLocaleInspection.worldSeed===worldforgeSeed ? (
              measuredViewportLayout!==viewportLayout ? <div role="status" className="p-4 text-sm text-slate-100">Opening Local survey…</div> :
              <LocaleMovePane source={groundLocaleInspection.source}
                localeExtent={{cols:groundLocaleInspection.source.local.terrain.widthCells,rows:groundLocaleInspection.source.local.terrain.heightCells}}
                groundPos={groundState?.playerGroundPos??null} width={worldforgeViewportSize.width} height={worldforgeViewportSize.height}
                viewMemory={groundLocaleInspection.viewMemory} onClose={leaveReader} backLabel="World map"
                onMoveTo={(feetX,feetY)=>{const refusal=groundLocaleInspection.requestWalk(feetX,feetY);if(typeof refusal==='string')return refusal;closeMap();}}/>
            ) : submapStack.length > 0 ? (
              <>
                {submapStack[submapStack.length - 1].town ? (
                  <TownPlanView
                    plan={submapStack[submapStack.length - 1].town!}
                    partyPosition={townMapPosition(groundState, worldforgeSeed, topTownBurgId)}
                    width={worldforgeViewportSize.width}
                    height={worldforgeViewportSize.height}
                    prefsScope={worldforgeSeed}
                    styleFamily={topTownStyleFamily}
                    settlementKey={topTownBurgId == null ? undefined : `burg:${topTownBurgId}`}
                    water={topTownWater?.rivers}
                    coast={topTownWater?.coast}
                    riverWidth={topTownWater?.riverWidth}
                    personality={topTownPersonality}
                    selectedPlotId={inspectedBuilding?.burgId === topTownBurgId ? inspectedBuilding?.plotId : undefined}
                    selectedPlotLabel={inspectedBuilding && inspectedBuilding.burgId === topTownBurgId ? localBuildingLabels.get(inspectedBuilding.plotId) : undefined}
                    onSelectPlot={localBuildingChoices.length && topTownBurgId != null ? (plotId) => {setInspectedBuilding({ burgId: topTownBurgId, plotId }); setBuildingDetailsOpen(true);} : undefined}
                  />
                ) : submapStack[submapStack.length - 1].neighbourhood ? (
                  <NeighbourhoodSvgView
                    key={topDrillPath}
                    viewMemory={drillViewMemory(topDrillPath!)}
                    neighbourhood={submapStack[submapStack.length - 1].neighbourhood!}
                    width={worldforgeViewportSize.width}
                    height={worldforgeViewportSize.height}
                    playerCellId={playerAtlasCell}
                    playerCellIndex={submapStack[submapStack.length - 1].playerCellIndex ?? null}
                    prefsScope={worldforgeSeed}
                    onPickCell={handleSubmapDrill}
                    onPickNeighbour={handleRecenter}
                  />
                ) : (
                  <SubmapSvgView
                    key={topDrillPath}
                    viewMemory={drillViewMemory(topDrillPath!)}
                    model={submapStack[submapStack.length - 1].model!}
                    width={worldforgeViewportSize.width}
                    height={worldforgeViewportSize.height}
                    onPickCell={handleSubmapDrill}
                    playerCellIndex={submapStack[submapStack.length - 1].playerCellIndex ?? null}
                    prefsScope={worldforgeSeed}
                    travelActive={interactionMode === 'travel'}
                    planRoute={planSubmapRoute}
                    transportLabel={selectedTransport.readoutLabel}
                  />
                )}
                <div className="absolute top-2 left-2 flex max-w-[calc(100%-1rem)] flex-col gap-1 z-[2]">
                  {topTownBurgId != null && <button type="button" aria-expanded={townMapToolsOpen}
                    className="min-h-11 self-start rounded border border-slate-600 bg-slate-900/95 px-3 py-2 text-xs text-sky-200"
                    onClick={() => setTownMapToolsOpen(open => !open)}>{townMapToolsOpen ? 'Hide town map tools' : 'Show town map tools'}</button>}
                  {topTownBurgId != null && !townMapToolsOpen && inspectedBuilding?.burgId === topTownBurgId && <button type="button" aria-label="Building details"
                    className="min-h-11 max-w-full self-start rounded border border-sky-600 bg-slate-950/95 px-3 py-2 text-left text-xs text-sky-200"
                    onClick={() => setBuildingDetailsOpen(true)}>{localBuildingLabels.get(inspectedBuilding.plotId)}</button>}
                  <div hidden={topTownBurgId != null && !townMapToolsOpen} className={topTownBurgId != null && !townMapToolsOpen ? '' : 'contents'}>
                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      onClick={handleAscend}
                      className="min-h-11 px-3 py-2 rounded bg-slate-800/90 text-slate-100 text-xs border border-slate-600 hover:bg-slate-700"
                      type="button"
                    >
                      ◀ Ascend
                    </button>
                    {allow3DEntry && onEnter3DAtCell
                      && submapStack[0]?.neighbourhood
                      && isExploredCell(submapStack[0].neighbourhood!.focusCellId) && (
                      <button
                        onClick={handleEnter3DHere}
                        className="min-h-11 px-3 py-2 rounded bg-rose-700 text-white text-xs border border-rose-900 hover:bg-rose-600"
                        type="button"
                        title="Enter your current area in 3D. Use 3D at My Location to return to a saved position."
                      >
                        Enter current area in 3D
                      </button>
                    )}
                    {/* Breadcrumb: World ▸ Region ▸ Local … — click a crumb to ascend to it. */}
                    <nav className="flex items-center gap-1 px-2 py-1 rounded bg-black/60 text-xs" aria-label="Submap tier path">
                      <button
                        type="button"
                        onClick={() => handleAscendTo(0)}
                        className="min-h-11 px-2 py-2 text-sky-300 hover:underline"
                      >
                        World
                      </button>
                      {submapStack.map((tier, i) => {
                        const depth = i + 1;
                        const isLast = depth === submapStack.length;
                        const burg = tier.town
                          ? tier.ctx.features?.find((f) => f.kind === 'burg')?.name
                          : tier.model && tier.model.burgCellIndex != null
                            ? tier.model.cells[tier.model.burgCellIndex]?.feature?.name
                            : undefined;
                        const label = tier.town
                          ? `Town${burg ? ` · ${burg}` : ''}`
                          : burg ? `${tierName(depth)} · ${burg}` : tierName(depth);
                        return (
                          <span key={depth} className="flex items-center gap-0.5">
                            <span className="text-slate-500">▸</span>
                            {isLast ? (
                              <span className="text-slate-100 font-medium">{label}</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleAscendTo(depth)}
                                className="min-h-11 px-2 py-2 text-sky-300 hover:underline"
                              >
                                {label}
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </nav>
                  </div>
                  {onInspectTerrain && submapStack[0]?.neighbourhood && <div className="max-w-full rounded border border-slate-600 bg-slate-950/95 p-2 text-xs text-slate-100">
                    <p>{topTownBurgId==null
                      ? 'Area sketch · smaller polygons are illustrative. Survey terrain for measured distances and ground features.'
                      : 'Town plan · survey terrain to see this settlement in its measured regional landscape.'}</p>
                    <button type="button" className={toolbarButtonClass+' mt-1 border border-sky-500 bg-sky-950 text-sky-100'} onClick={()=>{
                      const sourceBurgId=topTownBurgId??undefined;
                      const burgCell=sourceBurgId===undefined?undefined:worldforgeAtlas?.pack.burgs?.[sourceBurgId]?.cell;
                      onInspectTerrain(burgCell??submapStack[0].neighbourhood!.focusCellId,sourceBurgId);
                    }}>Survey terrain</button>
                  </div>}
                  {localBuildingChoices.length > 0 && topTownBurgId != null && <div className="flex max-w-full flex-wrap items-end gap-2 rounded bg-slate-950/95 p-2 text-xs text-slate-100">
                    <label className="flex min-w-0 max-w-full flex-col gap-1 sm:flex-row sm:items-center">Inspect a building
                    <select aria-label="Inspect a building" className="max-w-full min-h-11 rounded border border-slate-500 bg-slate-800 p-2 sm:ml-2" value={inspectedBuilding?.burgId === topTownBurgId ? inspectedBuilding.plotId : ''} onChange={(event) => {
                      setInspectedBuilding(event.target.value === '' ? null : {burgId: topTownBurgId, plotId: Number(event.target.value)});
                      setBuildingDetailsOpen(true);
                    }}>
                      <option value="">Choose a building</option>
                      {localBuildingChoices.filter(building => !onlyLodgingBuildings || building.buildingType === 'inn' || building.buildingType === 'tavern').map(building =>
                        <option key={building.id} value={building.id}>{localBuildingLabels.get(building.id)}</option>)}
                    </select>
                    </label>
                    {inspectedBuilding?.burgId === topTownBurgId && !buildingDetailsOpen && <button type="button"
                      className="min-h-11 rounded border border-sky-600 px-3 py-2 text-sky-200 hover:bg-slate-800"
                      onClick={() => setBuildingDetailsOpen(true)}>Building details</button>}
                    <button type="button" aria-pressed={onlyLodgingBuildings} className="min-h-11 rounded border border-sky-600 px-3 py-2 text-sky-200 hover:bg-slate-800"
                      onClick={() => {setOnlyLodgingBuildings(current => !current); setInspectedBuilding(null);}}>
                      {onlyLodgingBuildings ? 'Show all buildings' : 'Find inns and taverns'}
                    </button>
                    {onlyLodgingBuildings && !localBuildingChoices.some(building => building.buildingType === 'inn' || building.buildingType === 'tavern') &&
                      <p className="w-full">No inn or tavern buildings are listed here.</p>}
                  </div>}
                  <span className="px-2 py-1 rounded bg-black/60 text-slate-200 text-xs self-start">
                    {submapStack[submapStack.length - 1].town
                      ? 'Town plan — pan/zoom to explore'
                      : `${submapStack[submapStack.length - 1].model?.biome ?? 'Unknown biome'} — click a cell to drill deeper`}
                  </span>
                  </div>
                </div>
              </>
            ) : (
              <AtlasSvgView
                viewMemory={atlasViewMemory}
                atlas={worldforgeAtlas}
                preparedModel={preparedAtlasModel}
                width={worldforgeViewportSize.width}
                height={worldforgeViewportSize.height}
                /* WG4: in the pre-game generation preview there is no player — pass a
                   null marker so neither the "you are here" indicator nor the "Find Me"
                   control (gated on `marker` in AtlasSvgView) appears. */
                marker={isPreviewOnly ? null : worldforgeMarker}
                markers={worldforgeDiscoveryPins}
                areaFocus={learnedAreaFocus}
                onPickCell={handleWorldforgePick}
                travelActive={interactionMode === 'travel'}
                reviewedDestination={pendingJourneyReview ? {cellId: pendingJourneyReview.cellId, name: pendingJourneyReview.label} : null}
                travelActionLabel={seaPref === 'ship' ? undefined : 'Review journey →'}
                planRoute={planAtlasRoute}
                planMultiModalRoute={planAtlasMultiModal}
                ferryFareForRoute={ferryFareForRoute}
                faintPathForRoute={faintPathForRoute}
                forestNameForRoute={forestNameForRoute}
                passNameForRoute={passNameForRoute}
                transportLabel={selectedTransport.readoutLabel}
                provisionRings={provisionRings}
                provisionLineForMinutes={provisionLineForMinutes}
                prefsScope={worldforgeSeed}
                dungeonSites={worldforgeDungeonSites}
              />
            )}
            {/* Keep map controls available for actual route comparisons. This is
                a review, not a modal that blocks changing transport or terrain preference. */}
            {pendingJourneyReview && <section aria-label={`Review journey to ${pendingJourneyReview.label}`}
              data-testid="world-journey-review"
              className="absolute bottom-4 right-4 z-20 max-h-[70%] w-[min(480px,94%)] overflow-auto rounded-xl border border-amber-700 bg-stone-950 p-5 text-stone-100 shadow-2xl">
              <h2 className="text-xl font-semibold text-amber-200">Journey to {pendingJourneyReview.label}</h2>
              <p className="mt-2">{pendingJourneyReview.transportLabel} · {pendingJourneyReview.preference}</p>
              <p className="mt-2 text-sm text-stone-300">{pendingJourneyReview.terrain}</p>
              <dl className="my-4 grid grid-cols-2 gap-2 text-sm">
                <dt>Distance</dt><dd>{(pendingJourneyReview.route.miles * 1.609344).toFixed(2)} km</dd>
                <dt>Route time</dt><dd>{formatTravelTime(Math.ceil(pendingJourneyReview.meta.seconds / 60))}</dd>
                <dt>Navigation and delays</dt><dd>{formatTravelTime(Math.ceil(reviewedDelaySeconds / 60))}</dd>
                <dt>Total travel time</dt><dd>{formatTravelTime(Math.ceil(reviewedTotalSeconds / 60))}</dd>
                {travelFatigue.known && <><dt>Travel since long rest</dt><dd>{formatTravelTime(Math.floor(travelFatigue.minutes + reviewedTotalSeconds / 60))}</dd></>}
                <dt>Food / water spent</dt><dd>{pendingJourneyReview.meta.provision?.rationsToSpend ?? 0} / {pendingJourneyReview.meta.provision?.waterToSpend ?? 0}</dd>
                <dt>Carried food / water days</dt><dd>{daysOfFood(provisionInventory)} / {daysOfWater(provisionInventory)}</dd>
                {/* Read the quoted carry-forward amount; do not recalculate costs
                    or promise that a partial day is free on the next leg. */}
                {pendingJourneyReview.meta.provision?.remainderMinutes != null && <>
                  <dt>Partial travel day after this leg</dt><dd>{formatTravelTime(Math.floor(pendingJourneyReview.meta.provision.remainderMinutes))} / 24h</dd>
                </>}
                <dt>Highest terrain danger</dt><dd>{Math.round(pendingJourneyReview.route.danger * 100)}%</dd>
                <dt>Encounter chance</dt><dd data-testid="journey-encounter-chance">{(pendingJourneyReview.encounterChance * 100).toFixed(1)}%</dd>
                {(pendingJourneyReview.meta.ferryFareGp ?? 0) > 0 && <><dt>Ferry fare</dt><dd>{pendingJourneyReview.meta.ferryFareGp} GP</dd></>}
              </dl>
              <p className="text-sm text-stone-300">Food and water are charged for each completed 24 hours of travel. Partial travel days carry into later legs.</p>
              <p className="text-sm text-stone-300">The total includes navigation and delays. Encounter chance applies to this whole leg; terrain danger is its highest terrain rating. The journey log records what happens. Selecting or canceling this review leaves your position and supplies unchanged.</p>
              {pendingJourneyReview.meta.forcedMarch && <p className="mt-3 text-amber-300">This journey risks exhaustion from a forced march. New hourly Constitution checks: {pendingJourneyReview.meta.forcedMarch.checks?.map(check => 'DC ' + check.saveDC).join(', ') ?? 'DC ' + pendingJourneyReview.meta.forcedMarch.saveDC}. Travel since your last long rest carries into this leg.</p>}
              <div className="mt-4 flex justify-end gap-3">
                <button type="button" className={`${toolbarButtonClass} border border-stone-600 bg-stone-800`}
                  onClick={() => setPendingJourneyReview(null)}>Stay here</button>
                <button type="button" className={`${toolbarButtonClass} bg-amber-700 text-white`}
                  disabled={pendingJourneyReview.inputs !== journeyReviewInputs}
                  onClick={() => {
                    if (pendingJourneyReview.inputs !== journeyReviewInputs) return;
                    const journey = pendingJourneyReview; setPendingJourneyReview(null);
                    onTileClick(0, 0, journey.tile, journey.meta);
                  }}>Set out</button>
              </div>
            </section>}
            {/* One-time risk explainer — shown the FIRST time the player would set
                out underprovisioned, before the choice panel. Teaches the stakes +
                the ways to go farther, then never appears again. */}
            {pendingTravel && pendingStatus && !riskInfoDismissed ? (
              <div
                data-testid="travel-provision-risk-info"
                style={{
                  position: 'absolute', bottom: 14, left: '50%', transform: 'translateX(-50%)',
                  width: 'min(460px, 94%)', background: 'rgba(15,30,45,0.98)',
                  border: '1px solid #eab308', borderRadius: 8, padding: '14px 16px',
                  fontFamily: 'sans-serif', color: '#e2e8f0', boxShadow: '0 6px 24px rgba(0,0,0,0.6)', zIndex: 21,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6, color: '#fde047' }}>
                  ⚠️ Traveling beyond your supplies
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5, marginBottom: 10 }}>
                  Every day on the road, each traveler eats <strong>one ration</strong> and drinks <strong>one day of water</strong>.
                  This destination lies farther than your supplies can carry you.
                  <br />
                  If you set out anyway and take no action to find more along the way, your party will march until the
                  food or water runs out, then <strong>halt short of where you were headed</strong> — stranded and
                  <strong> starving</strong>. Starvation wears the party down and erodes companion loyalty; pushed far
                  enough, a companion may <strong>abandon you</strong>.
                  <br />
                  To travel farther safely: <strong>carry more rations and water</strong>, set out on
                  <strong> half rations</strong> (slower, wearying), or <strong>forage en route</strong> (an uncertain
                  survival gamble).
                </div>
                <button
                  type="button"
                  data-testid="prov-risk-info-ack"
                  onClick={dismissRiskInfo}
                  style={{ width: '100%', minHeight: 44, padding: '8px 12px', cursor: 'pointer', background: '#eab308', color: '#1c1409', border: 'none', borderRadius: 5, fontSize: 12, fontWeight: 700 }}
                >
                  Got it — show my options
                </button>
              </div>
            ) : null}
            {/* Underprovisioned travel choice — an inline panel over the atlas
                (not a separate modal), consistent with the travel readout. */}
            {pendingTravel && pendingStatus && riskInfoDismissed ? (
              <div
                data-testid="travel-provision-choice"
                style={{
                  position: 'absolute', bottom: 14, left: '50%', transform: 'translateX(-50%)',
                  width: 'min(420px, 92%)', background: 'rgba(15,30,45,0.96)',
                  border: `1px solid ${pendingStatus.severity === 'major' ? '#ef4444' : '#eab308'}`,
                  borderRadius: 8, padding: '12px 14px', fontFamily: 'sans-serif', color: '#e2e8f0',
                  boxShadow: '0 6px 20px rgba(0,0,0,0.5)', zIndex: 20,
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 4, color: pendingStatus.severity === 'major' ? '#fca5a5' : '#fde047' }}>
                  {pendingStatus.severity === 'major' ? 'You do not have nearly enough supplies.' : "You're a little short on supplies."}
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginBottom: 10 }}>
                  {pendingStatus.binding === 'water' ? 'Water' : 'Food'} runs out {pendingStatus.shortfallDays} day{pendingStatus.shortfallDays === 1 ? '' : 's'} before you'd arrive. Press on and you'll halt short, starving.
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button type="button" data-testid="prov-turn-back" onClick={() => setPendingTravel(null)}
                    style={{ flex: '1 1 auto', minHeight: 44, padding: '8px 12px', cursor: 'pointer', background: '#1e293b', color: '#e2e8f0', border: '1px solid #475569', borderRadius: 5, fontSize: 12, fontWeight: 600 }}>
                    Turn back
                  </button>
                  <button type="button" data-testid="prov-half" onClick={() => resolvePendingTravel('half')}
                    style={{ flex: '1 1 auto', minHeight: 44, padding: '8px 12px', cursor: 'pointer', background: '#1e293b', color: '#e2e8f0', border: '1px solid #475569', borderRadius: 5, fontSize: 12, fontWeight: 600 }}>
                    Half rations
                  </button>
                  <button type="button" data-testid="prov-forage" onClick={() => resolvePendingTravel('forage')}
                    style={{ flex: '1 1 auto', minHeight: 44, padding: '8px 12px', cursor: 'pointer', background: '#1e293b', color: '#e2e8f0', border: '1px solid #475569', borderRadius: 5, fontSize: 12, fontWeight: 600 }}>
                    Forage en route
                  </button>
                  <button type="button" data-testid="prov-push" onClick={() => resolvePendingTravel('push')}
                    style={{ flex: '1 1 auto', minHeight: 44, padding: '8px 12px', cursor: 'pointer', background: '#7f1d1d', color: '#fee2e2', border: '1px solid #b91c1c', borderRadius: 5, fontSize: 12, fontWeight: 700 }}>
                    Push on
                  </button>
                </div>
              </div>
            ) : null}
            {/* WM6/WM9: brief, self-clearing cue for clicks that would otherwise be
                silent no-ops (non-drillable cell in Explore, unreachable/ocean cell
                in Travel). Sits top-center, clear of the drill chrome + choice panels. */}
            {buildingDetailsOpen && inspectedBuilding && inspectedBuilding.burgId === topTownBurgId && localBuildingChoices.length > 0 && <TownBuildingInspector
              key={`${inspectedBuilding.burgId}:${inspectedBuilding.plotId}`}
              worldSeed={worldforgeSeed}
              burgId={inspectedBuilding.burgId}
              plotId={inspectedBuilding.plotId}
              hour={gameTime ? new Date(gameTime).getUTCHours() : 12}
              gameTime={gameTime ?? undefined}
              businessName={getTownBusinessName?.(inspectedBuilding.burgId, inspectedBuilding.plotId)}
              reservation={getTownLodging?.(inspectedBuilding.burgId, inspectedBuilding.plotId)}
              eventLog={getTownBuildingHistory?.(inspectedBuilding.burgId, inspectedBuilding.plotId)}
              retainedSource={groundState?.townSim?.[inspectedBuilding.burgId]?.buildingSources?.[inspectedBuilding.plotId]}
              life={getTownLife?.(inspectedBuilding.burgId)}
              onClose={() => {setBuildingDetailsOpen(false); setTownMapToolsOpen(false);}}
              onKeeperAction={(kind) => onTownKeeperAction?.(inspectedBuilding.burgId, inspectedBuilding.plotId, kind)}
            />}
            {mapNotice ? (
              <div
                data-testid="map-action-notice"
                role="status"
                aria-live="polite"
                style={{
                  position: 'absolute', top: 14, left: '50%', transform: 'translateX(-50%)',
                  maxWidth: 'min(360px, 90%)', background: 'rgba(15,23,42,0.95)',
                  border: '1px solid #475569', borderRadius: 8, padding: '8px 14px',
                  fontFamily: 'sans-serif', fontSize: 12, color: '#e2e8f0', textAlign: 'center',
                  boxShadow: '0 6px 20px rgba(0,0,0,0.5)', zIndex: 22, pointerEvents: 'none',
                }}
              >
                {mapNotice}
              </div>
            ) : null}
          </div>

        {/* WG3: the helper line previously rendered gray-700 on a near-black panel
            (~1.6:1, far below WCAG AA). Give it its own dark pill + light text so it
            reads at AA-passing contrast regardless of the parchment/panel behind it. */}
        <p
          className="text-xs text-center mt-2 mx-auto max-w-3xl rounded bg-black/70 px-3 py-1.5 text-slate-100"
        >
          {readerMode
            ? 'Local survey: time and movement are held while you inspect. Walk here closes the map and requests ordinary walking to the selected point.'
            : allowTravel || allow3DEntry
            ? 'World map: use Pan/Zoom to explore. Click a cell to inspect its submap. Choose and review a route in Travel to move the party. 3D at My Location returns to your accepted location.'
            : 'World preview: use Pan/Zoom and layer controls to inspect world generation before starting a game. Click cells to drill deeper.'}
        </p>
      </div>
    </WindowFrame>
  );
};

// ============================================================================
// Responsive atlas preparation shell
// ============================================================================
// The shell keeps the floating map responsive while generation and SVG path
// merging run in a worker. Worker failures are shown instead of falling back to
// a multi-second main-thread freeze. Non-worker test environments retain a
// synchronous path so existing component contracts remain directly testable.
// ============================================================================

interface MapPanePreparationState {
  key: string;
  prepared: { atlas: FmgWorldResult; model: AtlasSvgModel } | null;
  error: string | null;
}

const MapPane: React.FC<MapPaneProps> = (props) => {
  const worldforgeSeed = props.worldSeed ?? 0;
  const request = useMemo(() => ({
    seed: worldforgeSeed,
    clearedDungeonPaths: props.clearedDungeonPaths
      ? [...props.clearedDungeonPaths]
      : undefined,
  }), [worldforgeSeed, props.clearedDungeonPaths]);
  const preparationKey = responsiveAtlasPreparationKey(
    request.seed,
    request.clearedDungeonPaths,
  );

  const [preparation, setPreparation] = useState<MapPanePreparationState>(() => ({
    key: preparationKey,
    prepared: canPrepareResponsiveAtlasOffThread()
      ? null
      : prepareResponsiveAtlasOnCurrentThread(request),
    error: null,
  }));

  useEffect(() => {
    if (!canPrepareResponsiveAtlasOffThread()) return;

    let cancelled = false;
    prepareResponsiveAtlas(request).then(
      (prepared) => {
        if (!cancelled) setPreparation({ key: preparationKey, prepared, error: null });
      },
      (error: unknown) => {
        if (!cancelled) {
          setPreparation({
            key: preparationKey,
            prepared: null,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => { cancelled = true; };
  }, [preparationKey, request]);

  const currentPreparation = preparation.key === preparationKey
    ? preparation
    : { key: preparationKey, prepared: null, error: null };
  if (currentPreparation.prepared) {
    return (
      <PreparedMapPane
        {...props}
        preparedAtlas={currentPreparation.prepared.atlas}
        preparedAtlasModel={currentPreparation.prepared.model}
      />
    );
  }

  const isPreviewOnly = props.showGenerationControls
    && props.allowTravel === false
    && !props.allow3DEntry;
  return (
    <WindowFrame
      title={isPreviewOnly ? 'World Preview' : 'World Map'}
      onClose={props.onClose}
      storageKey={WINDOW_KEYS.WORLD_MAP}
      minimumSize={WORLD_MAP_MINIMUM_WINDOW_SIZE}
    >
      <div
        data-testid="atlas-preparation-status"
        role="status"
        aria-live="polite"
        className="flex h-full items-center justify-center bg-slate-900 p-8 text-center text-slate-100"
      >
        {currentPreparation.error ? (
          <div>
            <p className="font-semibold text-red-300">The world atlas could not be prepared.</p>
            <p className="mt-2 max-w-xl text-sm text-slate-300">{currentPreparation.error}</p>
          </div>
        ) : (
          <div>
            <p className="font-semibold text-amber-300">Preparing the world atlas…</p>
            <p className="mt-2 text-sm text-slate-300">Geography and map paths are being built without freezing this window.</p>
          </div>
        )}
      </div>
    </WindowFrame>
  );
};

export default MapPane;
