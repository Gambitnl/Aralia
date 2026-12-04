/**
 * This component hosts the playable Atlas/Region/Local survey hierarchy and
 * the standalone cartographer's generation controls.
 *
 * It provides inputs for configuring world seed, heightmap template, and cell density,
 * Standalone controls can generate a world. Embedded play reuses the journey's
 * canonical source and never regenerates it. Exact inspected frames and cameras
 * survive returns and tab reloads as UI preferences, separate from accepted feet,
 * gameplay saves and actual travel. Region/Local rebuilding uses the same recipes
 * for explicit selection and preference restoration.
 *
 * Called by: PlayingScreen's Atlas view, the dev sandbox and survey proof rigs.
 * Depends on:
 *   - generateAtlas.ts (L0 atlas generator)
 *   - generateRegion.ts (L1 region generator)
 *   - regionDraw.ts (pure L1 region renderer)
 *   - AtlasSvgView.tsx (canonical interactive L0 viewport)
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 18:25:07
 * Dependents: components/screens/PlayingScreen.tsx
 * Imports: 33 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Sparkles, Dices, Settings, Activity, Layers, Map, ArrowLeft, Info, HelpCircle, Menu, PanelLeftClose, MapPin } from "lucide-react";
import { generateFmgAtlas, type FmgAtlasResult } from "../../systems/worldforge/fmg/generateAtlas";
import { generateFmgWorld } from "../../systems/worldforge/fmg/generateWorld";
import { heightmapTemplates } from "../../systems/worldforge/fmg/heightmap-templates";
import {CURRENT_TERRAIN_REVISION} from "../../systems/worldforge/region/terrainSource";
import {createAtlasSurveyRegion,createAtlasSurveyLocal,atlasSurveyCellBoundary} from '../../systems/worldforge/leaf3d/atlasSurveyArtifacts';
import {CURRENT_TOWN_LAYOUT_REVISION} from '../../systems/worldforge/town/townLayoutRevision';
import {readSurveyBrowsing,writeSurveyBrowsing,restoreSurveyBrowsing,retainRejectedSurveyBrowsing,surveyBrowsingKey,surveyViewportKey,
  type SurveyBrowsingScope,type SurveyBrowsingState,type AtlasCamera,type SurveyCamera} from './surveyBrowsingState';
import {localSurveyRefusal, type SurveyBoundaryPoints} from "../../systems/worldforge/local/localSurveyWindow";
import {readTownSurveySurface} from "../../systems/worldforge/town/townSurveySurface";
import { FEET_PER_FMG_PIXEL } from "../../systems/worldforge/adapter/atlasArtifact";
import type { LocalArtifact, RegionArtifact } from "../../systems/worldforge/artifacts";
import type { AtlasOverlayMode } from "./atlasDraw";
import AtlasSvgView from "./AtlasSvgView";
import RegionMapView from "./RegionMapView";
import {buildLocalGeography} from '../../systems/worldforge/local/localGeography';
import {buildRegionalGeography} from '../../systems/worldforge/region/regionalGeography';
import LocalMapView from "./LocalMapView";
import type { MapViewportMemory } from "./mapViewportMemory";
import WorldforgeGroundDrilldown from "./WorldforgeGroundDrilldown";
import CellInfoPanel from "./CellInfoPanel";
import { describeCell } from "../../systems/worldforge/cellInfo";
import { type OverlayMarker } from "./overlay";
import {
  worldforgeSeedString,
} from "../../systems/worldforge/bridge/legacySubmapBridge";
import { useOffThreadBridgeAtlas } from "./useOffThreadBridgeAtlas";
import {
  artifactsForAtlasGroundDrilldown,
  buildAtlasGroundDrilldown,
  type AtlasGroundDrilldown,
  type GroundFocus,
} from "../../systems/worldforge/leaf3d/atlasGroundDrilldown";
import {consumeTerrainSurvey,subscribeTerrainSurvey,type TerrainSurveyRequest} from './mapFocusSignal';
import { useOptionalGameState } from "../../state/GameContext";
import { acceptedGroundPoint, quoteLocalGroundJourney, type LocalJourneyQuote } from "../../systems/worldforge/travel/localGroundJourney";
import { LocalJourneyPreview } from "./LocalJourneyPreview";
// GG-378: shared button style and control roles.
import { Button } from "../ui/Button";
import { BTN_FOCUS_VISIBLE } from "../../styles/buttonStyles";
import type { DiscoveredHiddenSite } from "../../types/state";
import { discoveredSiteBelongsToWorld } from "../../systems/worldforge/leaf3d/atlasGroundContinuity";

// ============================================================================
// L1 Region Viewport Sub-Component
// ============================================================================
// Draws the refined local region and listens for global ESC presses to ascend.
// ============================================================================

// RegionViewport was removed and replaced by the zoomable/pannable RegionMapView component.

// ============================================================================
// Main Dashboard Component
// ============================================================================

/**
 * Convert the measured Worldforge workspace into a canvas size. Width follows
 * the real container so phone viewports do not receive a 480px-wide canvas that
 * spills offscreen; height keeps a small floor so hidden/initial measurements
 * still produce a drawable surface.
 */
export function measureAtlasDemoMapSize(rect: { width: number; height: number }): { width: number; height: number } {
  return {
    width: Math.max(1, Math.floor(rect.width)),
    height: Math.max(260, Math.floor(rect.height)),
  };
}

/**
 * Shared breadcrumb overlay classes. Phone layouts need explicit left and
 * right bounds plus wrapping because local-view coordinates can be longer than
 * the available map width; desktop keeps the original compact top-right strip.
 */
export const atlasDemoBreadcrumbClassName =
  "absolute top-20 left-2 right-2 z-20 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1 px-3 py-2 bg-gray-900/85 backdrop-blur-md border border-gray-800 rounded-lg text-xs select-none shadow-xl sm:top-3 sm:left-auto sm:right-3 sm:max-w-[calc(100%-1.5rem)] sm:flex-row sm:items-center sm:gap-4";

export const atlasDemoBreadcrumbIdentityClassName =
  "flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 font-mono text-gray-400";

export const atlasDemoBreadcrumbHintClassName =
  "flex max-w-full items-start gap-1.5 text-[10px] text-gray-500 sm:items-center";

/**
 * Keep the Atlas Options drawer clear of the Map/Globe switcher, zoom controls,
 * and Find Me button in world-map mode while preserving top-left anchoring in
 * Region/Local views that do not render those controls.
 */
export function atlasDemoOptionsSectionClassName(
  viewMode: 'atlas' | 'region' | 'local' | 'ground',
): string {
  const position =
    viewMode === 'atlas'
      ? 'top-2 left-36 right-2 sm:top-2 sm:left-48 sm:right-auto'
      : 'top-2 left-2 right-2 sm:top-3 sm:left-3 sm:right-auto';
  return `absolute ${position} z-30 flex max-h-[calc(100%-1rem)] flex-col gap-2 pointer-events-none sm:w-80 sm:max-h-[calc(100%-1.5rem)]`;
}

/**
 * Offset the top-right hierarchy breadcrumb strip clear of the Atlas Layers Menu
 * button in world-map mode, preserving existing phone and Region/Local layouts.
 */
export function atlasDemoBreadcrumbPlacementClassName(
  viewMode: 'atlas' | 'region' | 'local' | 'ground',
  embeddedInGame: boolean,
): string {
  const parts = [atlasDemoBreadcrumbClassName];
  if (viewMode === 'atlas') parts.push('sm:right-28');
  if (embeddedInGame && viewMode === 'atlas') parts.push('max-sm:left-28 max-sm:top-28');
  return parts.join(' ');
}

export interface AtlasHierarchyCrumb {
  tier: 'world' | 'cell' | 'region' | 'local' | 'town' | 'ground';
  label: string;
  current: boolean;
}

/**
 * Build the visible hierarchy from the artifacts currently retained by Atlas.
 * The list is additive rather than hard-coded to a terminal depth: future site,
 * building, room, and interior tiers can append crumbs without redefining the
 * existing World -> Cell -> Region -> Local -> Town -> Ground contract.
 */
export function atlasHierarchyCrumbs(input: {
  viewMode: 'atlas' | 'region' | 'local' | 'ground';
  selectedCellId: number | null;
  local: LocalArtifact | null;
  groundFocus?: GroundFocus | null;
}): AtlasHierarchyCrumb[] {
  const { viewMode, selectedCellId, local, groundFocus } = input;
  const crumbs: AtlasHierarchyCrumb[] = [
    { tier: 'world', label: 'World', current: viewMode === 'atlas' },
  ];
  if (selectedCellId === null) return crumbs;

  crumbs.push(
    { tier: 'cell', label: `Cell #${selectedCellId}`, current: false },
    { tier: 'region', label: 'Region', current: viewMode === 'region' },
  );
  if (!local || viewMode === 'region' || viewMode === 'atlas') return crumbs;

  crumbs.push({ tier: 'local', label: 'Local', current: viewMode === 'local' && !local.townPlan });
  if (local.townPlan) {
    crumbs.push({
      tier: 'town',
      label: local.townPlan.identity?.name ?? `Town ${local.townPlan.burgId}`,
      current: viewMode === 'local',
    });
  }
  if (viewMode === 'ground') {
    crumbs.push({
      tier: 'ground',
      label: groundFocus ? `Ground: ${groundFocus.label}` : 'Ground',
      current: true,
    });
  }
  return crumbs;
}

interface AtlasDemoProps {
  /** Bind the atlas to the active run instead of exposing the standalone generator. */
  embeddedInGame?: boolean;
  /** Canonical game seed used by start selection, travel, 3D, and persistence. */
  worldSeed?: number;
  /** Hand the exact selected hierarchy to PLAYING's established ground scene. */
  onEnterPlayingGround?: (drilldown: AtlasGroundDrilldown, reviewed?: LocalJourneyQuote) => void;
  /** Transient receipt used to restore the same Local after PLAYING ground closes. */
  groundReturnReceipt?: AtlasGroundDrilldown | null;
  /** Persistent hidden places discovered through the exact PLAYING Local. */
  discoveredHiddenSites?: DiscoveredHiddenSite[];
}

/**
 * Project versioned ground discoveries into the native Atlas overlay space.
 * Exact absolute feet work unchanged on L0, Region, and Local canvases because
 * their shared overlay renderer owns the feet-to-screen conversion.
 */
export function atlasDiscoveryMarkersForWorld(
  sites: DiscoveredHiddenSite[],
  worldSeed: number,
): OverlayMarker[] {
  return sites.flatMap((site) => {
    if (!site.atlasGround || !discoveredSiteBelongsToWorld(site, worldSeed)) return [];
    return [{
      kind: 'quest' as const,
      x: site.atlasGround.xFt,
      y: site.atlasGround.yFt,
      label: site.name ? `Discovered: ${site.name}` : 'Discovered hidden place',
    }];
  });
}

/**
 * Resolve the exact Atlas hierarchy represented by a PLAYING return receipt.
 * This pure boundary makes object identity and the one-level Local return rule
 * deterministic enough to test without mounting the full FMG canvas.
 */
export function atlasHierarchyForGroundReturn(drilldown: AtlasGroundDrilldown | null | undefined): {
  viewMode: "atlas" | "local";
  selectedCellId: number | null;
  regionArtifact: RegionArtifact | null;
  localArtifact: LocalArtifact | null;
} {
  if (!drilldown) {
    return {
      viewMode: "atlas",
      selectedCellId: null,
      regionArtifact: null,
      localArtifact: null,
    };
  }

  const { region, local } = artifactsForAtlasGroundDrilldown(drilldown);
  return {
    viewMode: drilldown.returnTarget.tier,
    selectedCellId: drilldown.returnTarget.atlasCellId,
    regionArtifact: region,
    localArtifact: local,
  };
}

const AtlasDemo: React.FC<AtlasDemoProps> = ({
  embeddedInGame = false,
  worldSeed,
  onEnterPlayingGround,
  groundReturnReceipt,
  discoveredHiddenSites = [],
}) => {
  const gameContext = useOptionalGameState();
  const leaderId=gameContext?.state.party[0]?.id;
  const acceptedAddress=JSON.stringify(gameContext?.state.atlasGroundAddress??null);
  const terrainRevision=gameContext?.state.worldforgeTerrainRevision??CURRENT_TERRAIN_REVISION;
  const browsingScope=useMemo<SurveyBrowsingScope|null>(()=>embeddedInGame&&worldSeed!=null&&leaderId&&gameContext?.state.worldSeed===worldSeed
    ?{worldSeed,leaderId,terrainRevision,acceptedAddress}:null,[embeddedInGame,worldSeed,leaderId,terrainRevision,acceptedAddress,gameContext?.state.worldSeed]);
  const browsingKey=browsingScope?surveyBrowsingKey(browsingScope):null;
  const browsingStorage=useMemo(()=>{try{return browsingKey&&typeof window!=='undefined'?window.sessionStorage:null;}catch{return null;}},[browsingKey]);
  const browsingSnapshot=useMemo(()=>({current:null as SurveyBrowsingState|null,canWrite:!!browsingStorage}),[browsingKey,browsingStorage]);
  const browsingBootKey=useRef<string|null>(null);
  const [browsingReadyKey,setBrowsingReadyKey]=useState<string|null>(null);
  const browsingReady=browsingKey===null||browsingReadyKey===browsingKey;
  const [pendingJourney, setPendingJourney] = useState<{ drilldown: AtlasGroundDrilldown; quote: LocalJourneyQuote } | null>(null);
  // TransitionController unmounts Atlas while 3D owns the viewport. Seed the
  // remounted cartographer from the transient receipt so return opens the exact
  // retained Local rather than silently resetting to the Atlas root.
  const initialHierarchy = atlasHierarchyForGroundReturn(
    embeddedInGame ? groundReturnReceipt : null,
  );
  // Navigation & View Mode — the full zoom chain: L0 atlas → L1 region → L2 local
  const [viewMode, setViewMode] = useState<"atlas" | "region" | "local" | "ground">(
    initialHierarchy.viewMode,
  );
  const [selectedCellId, setSelectedCellId] = useState<number | null>(
    initialHierarchy.selectedCellId,
  );
  // Cell selected for inspection on the atlas (drives the CellInfoPanel). Kept
  // distinct from selectedCellId, which tracks the descended region cell.
  const [inspectCellId, setInspectCellId] = useState<number | null>(null);
  const [regionAnchorBurgId, setRegionAnchorBurgId] = useState<number | undefined>(groundReturnReceipt?.regionAnchorBurgId);
  const [regionArtifact, setRegionArtifact] = useState<RegionArtifact | null>(
    initialHierarchy.regionArtifact,
  );
  const [localArtifact, setLocalArtifact] = useState<LocalArtifact | null>(
    initialHierarchy.localArtifact,
  );
  const [isGeneratingLocal, setIsGeneratingLocal] = useState<boolean>(false);
  // Cameras are keyed by exact source windows, not fresh artifact objects.
  // The same immutable source can be rebuilt on revisit without losing its view.
  const viewportCache=useMemo(()=>new globalThis.Map<string,MapViewportMemory<unknown>>(),[worldSeed,browsingKey]);
  const localRecipes=useRef(new WeakMap<LocalArtifact,number>());
  function localRecipe(local:LocalArtifact):number|undefined {
    if(!local.townPlan)return undefined;
    let revision=localRecipes.current.get(local);
    if(revision===undefined){revision=gameContext?.state.townSim?.[local.townPlan.burgId]?.layoutRevision??CURRENT_TOWN_LAYOUT_REVISION;localRecipes.current.set(local,revision);}
    return revision;
  }
  function memoryFor<T>(key:string|null):MapViewportMemory<T>{
    if(key===null)return {};
    let memory=viewportCache.get(key);if(!memory)memory={};
    // Access order keeps recent children when the tab cache reaches its limit.
    viewportCache.delete(key);viewportCache.set(key,memory);
    if(viewportCache.size>24)viewportCache.delete(viewportCache.keys().next().value!);
    return memory as MapViewportMemory<T>;
  }
  const regionMemoryKey=(region:RegionArtifact,anchor?:number)=>surveyViewportKey('region',region.seedPath,region.bounds,anchor);
  const localMemoryKey=(local:LocalArtifact,region:RegionArtifact,anchor?:number)=>regionMemoryKey(region,anchor)+'|'+surveyViewportKey('local',local.seedPath,local.bounds)
    +'|town:'+String(local.townPlan?.burgId??'none')+':'+String(localRecipe(local)??'none');
  const atlasViewMemory=memoryFor<AtlasCamera>('atlas');
  const regionViewMemory=memoryFor<SurveyCamera>(regionArtifact?regionMemoryKey(regionArtifact,regionAnchorBurgId):null);
  const localViewMemory=memoryFor<SurveyCamera>(localArtifact&&regionArtifact?localMemoryKey(localArtifact,regionArtifact,regionAnchorBurgId):null);
  const [groundDrilldown, setGroundDrilldown] = useState<AtlasGroundDrilldown | null>(null);

  // Generation configurations
  // The standalone harness keeps its editable demo seed. In live play, reuse
  // the exact bridge atlas that selected the starting town and anchors travel;
  // generating a parallel `world-42` here displayed a different world.
  const canonicalGameSeed = embeddedInGame && worldSeed != null ? worldforgeSeedString(worldSeed) : null;
  const [seed, setSeed] = useState<string>(canonicalGameSeed ?? "world-42");
  const [template, setTemplate] = useState<string>("continents");
  const [cellsDesired, setCellsDesired] = useState<number>(10000);

  // Render options (L0 viewport)
  const [showScaleBar, setShowScaleBar] = useState<boolean>(true);
  const [showGraticule, setShowGraticule] = useState<boolean>(false);
  // The atlas base tint can show only one cell-owned domain at a time. The
  // radio keeps state/culture/religion/province colors mutually exclusive,
  // while markers, zones and military remain independent detail layers above.
  const [overlayMode, setOverlayMode] = useState<AtlasOverlayMode>("political");
  // Detail-density layers (2026-06-11): the ported Markers/Zones/Military
  // data finally drawn. Markers + zones default ON — they are the "Azgaar
  // richness" Remy asked after; military badges are opt-in (72 diamonds
  // clutter the fit zoom).
  const [showMarkers, setShowMarkers] = useState<boolean>(true);
  const [showZones, setShowZones] = useState<boolean>(true);
  const [showMilitary, setShowMilitary] = useState<boolean>(false);
  // Voronoi cell mesh (Azgaar "Cells" layer): thin edges on every cell so the
  // individual cells the map is built from are visible. Default off (clutter at
  // fit zoom); most useful when browsing/selecting cells at depth.
  const [showCells, setShowCells] = useState<boolean>(false);
  // Travel mode: forces the cell mesh on and highlights the cell under the
  // cursor (parity with the Azgaar world map's Travel button).
  const [travelMode, setTravelMode] = useState<boolean>(false);
  const [showDemoOverlay, setShowDemoOverlay] = useState<boolean>(false);
  const [demoTime, setDemoTime] = useState<number>(0);

  // Telemetry & progress
  // In a game run the atlas is the canonical getBridgeAtlas(worldSeed) world.
  // GG-555 (2026-11-01): useOffThreadBridgeAtlas returns it at once when the
  // run already built it (the normal case), and otherwise builds it in the
  // atlas worker, so opening the map can never freeze the page for ~4.5 s.
  const gameAtlas = useOffThreadBridgeAtlas(embeddedInGame && worldSeed != null ? worldSeed : null);
  const [atlas, setAtlas] = useState<FmgAtlasResult | null>(() => gameAtlas.atlas);
  useEffect(() => {
    if (gameAtlas.atlas) setAtlas(gameAtlas.atlas);
  }, [gameAtlas.atlas]);
  // The game world is still in the worker: show the generation overlay.
  const awaitingGameAtlas = embeddedInGame && worldSeed != null && !atlas;
  const [genTimeMs, setGenTimeMs] = useState<number>(0);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isGeneratingRegion, setIsGeneratingRegion] = useState<boolean>(false);
  
  // Hover & selection notifications
  const [hintMessage, setHintMessage] = useState<string | null>(null);

  // Autofit viewport (Remy, 2026-06-11): the map canvas tracks the available
  // window space instead of a fixed 960×540. Measured via ResizeObserver on
  // the workspace element; the options panel floats OVER the map (Azgaar
  // style) so the canvas gets the full area.
  const workspaceRef = useRef<HTMLElement | null>(null);
  const [mapSize, setMapSize] = useState<{ width: number; height: number }>({ width: 960, height: 540 });
  const [measuredSurveyTier,setMeasuredSurveyTier]=useState<string|null>(null);
  // Gameplay starts with the map controls visible: the expanded explanation
  // covers Find Me. Options remains available; the standalone cartographer
  // keeps its expanded desktop guidance and collapsed phone sheet.
  const [panelOpen, setPanelOpen] = useState<boolean>(() =>
    !embeddedInGame && (typeof window === "undefined" || window.innerWidth >= 640)
  );

  useLayoutEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setMapSize(measureAtlasDemoMapSize(rect));
      setMeasuredSurveyTier(viewMode);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  // requestAnimationFrame loop to tick time for marker movements
  useEffect(() => {
    if (!showDemoOverlay) return;

    let animId: number;
    const tick = () => {
      setDemoTime((t) => t + 0.035); // smooth tick increments
      animId = requestAnimationFrame(tick);
    };
    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [showDemoOverlay]);

  // Generates animated mock entities centered on the first land cell
  const getDemoMarkers = (): OverlayMarker[] => {
    if (!showDemoOverlay || !atlas) return [];

    // Find the first land cell to anchor our demo markers
    const cellsN = atlas.pack.cells.h.length;
    let anchorCellId = 0;
    for (let i = 0; i < cellsN; i++) {
      if (atlas.pack.cells.h[i] >= 20) {
        anchorCellId = i;
        break;
      }
    }

    const p = atlas.pack.cells.p[anchorCellId];
    if (!p) return [];

    const baseX = p[0] * FEET_PER_FMG_PIXEL;
    const baseY = p[1] * FEET_PER_FMG_PIXEL;

    // WF-G4: marker offsets are REAL feet at entity scale, not FMG-pixel
    // multiples. The old offsets (10–45 px × ~9,842 ft/px ≈ 100k–440k ft)
    // could never appear inside a 25,000 ft region window. Entities that
    // share a cell now cluster to one point at atlas zoom — which is the
    // honest "live overlay" reading — and spread out in the region view.
    // Party moves in a circle
    const radius = 6_000;
    const partyX = baseX + radius * Math.cos(demoTime);
    const partyY = baseY + radius * Math.sin(demoTime);
    const partyFacing = demoTime + Math.PI / 2; // tangent facing direction

    return [
      {
        kind: "party",
        x: partyX,
        y: partyY,
        label: "Party",
        facing: partyFacing,
      },
      {
        kind: "npc",
        x: baseX - 5_000,
        y: baseY - 3_500,
        label: "Merchant Remy",
      },
      {
        kind: "npc",
        x: baseX + 5_500,
        y: baseY - 2_000,
        label: "Guard Sha'ek Mindfa'ek",
      },
      {
        kind: "npc",
        x: baseX - 2_000,
        y: baseY + 5_500,
        label: "Scholar Lucan",
      },
      {
        kind: "quest",
        x: baseX + 1_500,
        y: baseY + 3_000,
        label: "Explore the Ruins",
      },
    ];
  };

  const discoveryMarkers = worldSeed != null
    ? atlasDiscoveryMarkersForWorld(discoveredHiddenSites, worldSeed)
    : [];
  const demoMarkers = [...getDemoMarkers(), ...discoveryMarkers];

  // Atlas-coherence: the descended region tints with the SAME biome color
  // the atlas shows at the clicked cell (drawRegion options.biomeColor).
  // Live wayfinding uses the same canonical cell site as MapPane. Supplying
  // the existing player marker also enables AtlasSvgView's normal Find Me
  // control. Demo entities remain separate and never stand in for the party.
  // The cell polygon and the square survey are different boundaries. Keep
  // the source polygon visible without clipping away legitimate town context.
  const parentCellBoundary = useMemo<SurveyBoundaryPoints | undefined>(() => {
    if (!atlas || selectedCellId == null) return undefined;
    return atlasSurveyCellBoundary(atlas,selectedCellId);
  }, [atlas, selectedCellId]);
  // This refines the actual measured survey, while the separate Area Sketch
  // remains illustrative. No generated physical artifact or accepted source changes.
  const regionalGeography=useMemo(()=>atlas&&regionArtifact
    ?buildRegionalGeography(atlas,worldSeed??(parseInt(seed.replace(/\D/g,''))||42),regionArtifact):undefined,
    [atlas,worldSeed,seed,regionArtifact]);
  const inspectedTownBurgId = localArtifact?.townPlan?.burgId;
  const inspectedTownLayout = inspectedTownBurgId == null ? undefined : gameContext?.state.townSim?.[inspectedTownBurgId]?.layoutRevision;
  const inspectedTownSource=inspectedTownBurgId==null?undefined:gameContext?.state.townSim?.[inspectedTownBurgId]?.observedTownSource;
  const townSurface = useMemo(() => {
    // Only a canonical game atlas can use the canonical ground producer.
    // Custom standalone worlds retain their own renderer rather than borrowing
    // an unrelated bridge world's burg with the same numeric id.
    if (!embeddedInGame || worldSeed == null || !regionArtifact || inspectedTownBurgId == null) return undefined;
    const site = regionArtifact.townSites.find(site => site.burgId === inspectedTownBurgId);
    return site ? readTownSurveySurface(worldSeed, site, inspectedTownLayout, regionArtifact,inspectedTownSource) : undefined;
  }, [embeddedInGame, worldSeed, regionArtifact, inspectedTownBurgId, inspectedTownLayout,inspectedTownSource]);
  const localGeography=useMemo(()=>regionalGeography&&localArtifact
    ?buildLocalGeography(regionalGeography,localArtifact,townSurface):undefined,
    [regionalGeography,localArtifact,townSurface]);
  const playerAtlasCellId = embeddedInGame ? gameContext?.state.playerCell?.cellId : undefined;
  const playerAtlasMarker = useMemo(() => {
    if (!atlas || playerAtlasCellId == null) return null;
    const site = atlas.pack.cells.p?.[playerAtlasCellId];
    return site ? { x: site[0], y: site[1] } : null;
  }, [atlas, playerAtlasCellId]);

  // Region and Local show the same accepted feet used by journey review.
  // Inspecting another cell/world never relocates the party or reveals a site.
  // The existing overlay owns the feet-to-canvas conversion and party symbol.
  const groundPartyMarker = useMemo<OverlayMarker | null>(() => {
    const state = gameContext?.state;
    if (!embeddedInGame || !state || worldSeed == null || state.worldSeed !== worldSeed ||
        selectedCellId !== state.playerCell?.cellId) return null;
    const point = acceptedGroundPoint(state);
    return point?.every(Number.isFinite)
      ? { kind: "party", x: point[0], y: point[1], label: "Your position" }
      : null;
  }, [embeddedInGame, worldSeed, selectedCellId, gameContext?.state.worldSeed,
    gameContext?.state.playerCell?.cellId, gameContext?.state.playerGroundPos,
    gameContext?.state.entry3DAnchor, gameContext?.state.atlasGroundAddress]);
  const localMarkers = groundPartyMarker ? [...discoveryMarkers, groundPartyMarker] : discoveryMarkers;
  const regionMarkers = groundPartyMarker ? [...demoMarkers, groundPartyMarker] : demoMarkers;

  const anchorBiomeColor = useMemo(() => {
    if (!atlas || selectedCellId === null) return undefined;
    const biome = (atlas.pack.cells as unknown as { biome?: ArrayLike<number> }).biome?.[selectedCellId];
    if (biome == null) return undefined;
    const colors = (atlas as unknown as { biomesData?: { color?: string[] } }).biomesData?.color;
    return colors?.[Number(biome)];
  }, [atlas, selectedCellId]);

  const randomizeSeed = () => {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let randomSeed = "";
    for (let i = 0; i < 8; i++) {
      randomSeed += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setSeed(randomSeed);
    // Ascend back if randomizing a new seed
    handleAscend();
  };

  // Run world generation
  const handleGenerate = () => {
    setIsGenerating(true);
    handleAscend(); // Clear region artifact
    setTimeout(() => {
      const t0 = performance.now();
      try {
        const options = {
          width: 960,
          height: 540,
          cellsDesired,
          template,
        };
        // ALWAYS generate the full world (2026-06-11, Remy's detail-density
        // question): the atlas-only fast path starved every layer below —
        // descended regions had no burgs/routes to inherit, so town sites
        // and roads were empty by construction. ~1 s extra, paid once.
        const result = generateFmgWorld(seed, options);
        const t1 = performance.now();
        delete atlasViewMemory.view;
        setAtlas(result);
        setGenTimeMs(t1 - t0);
      } catch (err) {
        console.error("Error generating FMG world/atlas:", err);
      } finally {
        setIsGenerating(false);
      }
    }, 50);
  };

  // Trigger world civilization generation when a generated overlay is selected,
  // if a caller ever supplies an atlas-only artifact. The demo normally uses
  // generateFmgWorld already, but this keeps the old lazy-generation safety net.
  useEffect(() => {
    if (atlas && !atlas.pack.states) {
      setIsGenerating(true);
      setTimeout(() => {
        const t0 = performance.now();
        try {
          const result = generateFmgWorld(seed, {
            width: 960,
            height: 540,
            cellsDesired,
            template,
          });
          const t1 = performance.now();
          setAtlas(result);
          setGenTimeMs(t1 - t0);
        } catch (err) {
          console.error("Error generating FMG world dynamically:", err);
        } finally {
          setIsGenerating(false);
        }
      }, 50);
    }
  }, [atlas, seed, cellsDesired, template]);

  // Click handler to descend into region (L0 -> L1)
  const handleCellClick = (cellId: number, sourceBurgId?: number) => {
    if (!atlas) return;
    const height = atlas.pack.cells.h[cellId];
    if (height < 20) {
      // Water cell selection blocked
      setHintMessage("Water cell clicked. Please select a land cell to descend.");
      setTimeout(() => setHintMessage(null), 3000);
      return;
    }

    setIsGeneratingRegion(true);
    setTimeout(() => {
      try {
        const seedNum = embeddedInGame && worldSeed != null
          ? worldSeed : parseInt(seed.replace(/\D/g, "")) || 42;
        const regionData=createAtlasSurveyRegion(atlas,seedNum,cellId,{sourceBurgId,
          terrainRevision:embeddedInGame?gameContext?.state.worldforgeTerrainRevision:undefined});
        setRegionAnchorBurgId(sourceBurgId);
        setRegionArtifact(regionData);
        // A new Region survey replaces only the inspected child lineage.
        // Keep cached cameras and App's accepted ground receipt untouched.
        setLocalArtifact(null);
        setGroundDrilldown(null);
        setSelectedCellId(cellId);
        setInspectCellId(null); // descending supersedes the inspect panel
        setViewMode("region");
      } catch (err) {
        console.error("Error generating L1 region:", err);
      } finally {
        setIsGeneratingRegion(false);
      }
    }, 50);
  };

  // Descend region → L2 local: click point (feet) anchors a 3,000 ft window
  const handleRegionDescend = (xFt: number, yFt: number) => {
    if (!regionArtifact || selectedCellId === null) return;
    // Refuse new unsurveyed/foreign-center windows; never snap their center or
    // change historical saved-window reconstruction to disguise missing terrain.
    const refusal = localSurveyRefusal(regionArtifact.bounds, xFt, yFt, parentCellBoundary);
    if (refusal) { setHintMessage(refusal); return; }
    setHintMessage(null);

    setIsGeneratingLocal(true);
    setTimeout(() => {
      try {
        if(!atlas)throw Error('The source atlas is unavailable.');
        const canonicalWorldSeed=worldSeed??(parseInt(seed.replace(/\D/g,''))||42);
        const localData=createAtlasSurveyLocal(atlas,canonicalWorldSeed,selectedCellId,regionArtifact,{x:xFt,y:yFt},embeddedInGame?gameContext?.state.townSim:undefined);
        if(localData.townPlan)localRecipes.current.set(localData,gameContext?.state.townSim?.[localData.townPlan.burgId]?.layoutRevision??CURRENT_TOWN_LAYOUT_REVISION);
        setLocalArtifact(localData);
        setViewMode("local");
      } catch (err) {
        console.error("Error generating L2 local area:", err);
      } finally {
        setIsGeneratingLocal(false);
      }
    }, 50);
  };

  const pendingTerrainSurvey=useRef<TerrainSurveyRequest|null>(null);
  const [terrainSurveyTick,setTerrainSurveyTick]=useState(0);
  useEffect(()=>{
    if(!embeddedInGame)return;
    const receive=()=>{const request=consumeTerrainSurvey();if(request){pendingTerrainSurvey.current=request;setTerrainSurveyTick(t=>t+1);}};
    const unsubscribe=subscribeTerrainSurvey(receive);receive();return unsubscribe;
  },[embeddedInGame]);
  useEffect(()=>{
    const request=pendingTerrainSurvey.current;
    // During a world change, the old display atlas can remain in component
    // state until the worker finishes. It cannot satisfy a new-world request.
    if(!request||!atlas||atlas!==gameAtlas.atlas)return;
    pendingTerrainSurvey.current=null;
    if(!embeddedInGame||request.worldSeed!==worldSeed)return;
    if(!Number.isInteger(request.cellId)||!atlas.pack.cells.p[request.cellId]||!(atlas.pack.cells.h[request.cellId]>=20)){
      setHintMessage('This area has no land survey. Your position is unchanged.');return;
    }
    // Enter the same source-owned Region used by a normal cell/town survey.
    // No ground focus, walking callback or gameplay dispatch runs here.
    // A new explicit inspection always wins over stored browsing preferences.
    if(browsingKey){browsingBootKey.current=browsingKey;setBrowsingReadyKey(browsingKey);}
    setPendingJourney(null);setInspectCellId(null);
    handleCellClick(request.cellId,request.sourceBurgId);
  },[atlas,gameAtlas.atlas,worldSeed,embeddedInGame,terrainSurveyTick,browsingKey]);

  useEffect(()=>{
    if(!browsingScope||!browsingKey||browsingBootKey.current===browsingKey||!atlas||atlas!==gameAtlas.atlas||pendingTerrainSurvey.current)return;
    browsingBootKey.current=browsingKey;
    const fallback=atlasHierarchyForGroundReturn(groundReturnReceipt?.worldSeed===worldSeed?groundReturnReceipt:null);
    let hierarchy:ReturnType<typeof restoreSurveyBrowsing>={tier:fallback.viewMode,cellId:fallback.selectedCellId,sourceBurgId:groundReturnReceipt?.regionAnchorBurgId,region:fallback.regionArtifact,local:fallback.localArtifact};
    try{
      if(browsingStorage){
        const read=readSurveyBrowsing(browsingStorage,browsingScope);browsingSnapshot.canWrite=read.canWrite;
        if(read.status==='rejected')setHintMessage('The saved map view is unavailable. Your location is unchanged.');
        if(read.status==='ready'){
          try{
            hierarchy=restoreSurveyBrowsing(atlas,read.state,gameContext?.state.townSim);
            if(hierarchy.local?.townPlan&&read.state.local?.town)localRecipes.current.set(hierarchy.local,read.state.local.town.layoutRevision);
            for(const entry of read.state.visitedCameras??[])viewportCache.set(entry.key,entry.camera);
            if(read.state.atlasCamera)viewportCache.set('atlas',read.state.atlasCamera);
            if(hierarchy.region&&read.state.regionCamera)viewportCache.set(regionMemoryKey(hierarchy.region,hierarchy.sourceBurgId),read.state.regionCamera);
            if(hierarchy.local&&hierarchy.region&&read.state.localCamera)viewportCache.set(localMemoryKey(hierarchy.local,hierarchy.region,hierarchy.sourceBurgId),read.state.localCamera);
          }catch{
            browsingSnapshot.canWrite=retainRejectedSurveyBrowsing(browsingStorage,browsingScope);
            setHintMessage('The saved map view no longer matches this area. Your location is unchanged.');
          }
        }
      }
    }finally{
      // Only UI state changes here. Accepted ground/party state stays in App.
      setViewMode(hierarchy.tier);setSelectedCellId(hierarchy.cellId);setRegionAnchorBurgId(hierarchy.sourceBurgId);
      setRegionArtifact(hierarchy.region);setLocalArtifact(hierarchy.local);setBrowsingReadyKey(browsingKey);
    }
  },[browsingScope,browsingKey,browsingStorage,browsingSnapshot,atlas,gameAtlas.atlas,groundReturnReceipt,worldSeed]);

  // Keep the exact inspected child while showing its parent. Reopening it
  // must not depend on another approximate screen click or change party feet.
  // A new Region/world selection still clears this child through its owner.
  const handleLocalAscend = () => {
    setViewMode("region");
  };

  const handleEnterGround = (focus: GroundFocus) => {
    if (!regionArtifact || !localArtifact || selectedCellId === null) return;
    const canonicalWorldSeed = worldSeed ?? (parseInt(seed.replace(/\D/g, "")) || 42);
    const drilldown = buildAtlasGroundDrilldown({
      worldSeed: canonicalWorldSeed,
      regionAnchorBurgId,
      atlasCellId: selectedCellId,
      region: regionArtifact,
      local: localArtifact,
      focus,
    });

    // Live play has one gameplay-complete ground authority: App's PLAYING
    // World3DWrapper. The standalone cartographer keeps its diagnostic host,
    // but embedded Atlas never mounts that incomplete parallel scene.
    if (embeddedInGame) {
      // Fail closed if a future embedded caller forgets the PLAYING boundary.
      // Falling through would quietly resurrect the gameplay-incomplete host.
      if (!onEnterPlayingGround) {
        setHintMessage("PLAYING ground entry is unavailable. Return to the Atlas and try again.");
        return;
      }
      if (!gameContext) { setHintMessage('The current party is unavailable. Return to your ground position.'); return; }
      setHintMessage('Surveying the route through land and crossings…');
      // Paint the survey status before the bounded source-terrain calculation.
      window.setTimeout(() => {
        try {
          const quote = quoteLocalGroundJourney(gameContext.state, drilldown);
          setPendingJourney({ drilldown, quote });
          setHintMessage('');
        } catch (error) { setHintMessage(error instanceof Error ? error.message : 'No local route is available.'); }
      }, 50);
      return;
    }

    setGroundDrilldown(drilldown);
    setViewMode("ground");
  };

  const handleGroundAscend = () => {
    setViewMode("local");
    setGroundDrilldown(null);
  };

  // Ascend back to the canonical L0 world map. The SVG renderer owns its own
  // fit and pan state, so returning no longer revives the canvas-only zoom handoff.
  const handleAscend = () => {
    setViewMode("atlas");
    setSelectedCellId(null);
    setRegionAnchorBurgId(undefined);
    setInspectCellId(null);
    setRegionArtifact(null);
    setLocalArtifact(null);
    setGroundDrilldown(null);
  };

  useEffect(() => {
    // Live runs already own a canonical, cached atlas. Regeneration belongs to
    // the standalone cartographer and pre-run setup, never an active journey.
    if (embeddedInGame) return;
    handleGenerate();
  }, []);

  useLayoutEffect(()=>{
    // Capture only committed UI. Mutable camera holders keep later pan/zoom
    // available to pagehide without dispatching gameplay or saving a position.
    if(!browsingScope||!browsingReady||isGeneratingRegion||isGeneratingLocal||viewMode==='ground')return;
    browsingSnapshot.current={version:1,scope:browsingScope,tier:viewMode,
      ...(viewMode!=='atlas'&&regionArtifact&&selectedCellId!==null?{region:{cellId:selectedCellId,sourceBurgId:regionAnchorBurgId,seedPath:regionArtifact.seedPath,bounds:regionArtifact.bounds}}:{}),
      ...((viewMode==='local'||viewMode==='region')&&localArtifact?{local:{seedPath:localArtifact.seedPath,bounds:localArtifact.bounds,
        ...(localArtifact.townPlan?{town:{burgId:localArtifact.townPlan.burgId,layoutRevision:localRecipe(localArtifact)!}}:{})}}:{}),
      atlasCamera:atlasViewMemory,regionCamera:regionViewMemory,localCamera:localViewMemory,
      visitedCameras:Array.from(viewportCache,([key,camera])=>({key,camera:camera as MapViewportMemory<AtlasCamera|SurveyCamera>}))};
  },[browsingScope,browsingReady,isGeneratingRegion,isGeneratingLocal,viewMode,regionArtifact,localArtifact,selectedCellId,regionAnchorBurgId,atlasViewMemory,regionViewMemory,localViewMemory,browsingSnapshot]);
  useEffect(()=>{
    const flush=()=>{if(browsingStorage&&browsingSnapshot.canWrite&&browsingSnapshot.current)writeSurveyBrowsing(browsingStorage,browsingSnapshot.current);};
    window.addEventListener('pagehide',flush);return()=>{flush();window.removeEventListener('pagehide',flush);};
  },[browsingStorage,browsingSnapshot]);
  useEffect(()=>{if(browsingStorage&&browsingSnapshot.canWrite&&browsingSnapshot.current)writeSurveyBrowsing(browsingStorage,browsingSnapshot.current);},
    [browsingStorage,browsingSnapshot,browsingReady,viewMode,regionArtifact,localArtifact]);

  const hierarchyCrumbs = atlasHierarchyCrumbs({
    viewMode,
    selectedCellId,
    local: localArtifact,
    groundFocus: groundDrilldown?.focus,
  });

  return (
    <div className="relative min-h-screen bg-gray-950 text-gray-100 flex flex-col font-sans selection:bg-indigo-500 selection:text-white">
      {pendingJourney && <LocalJourneyPreview quote={pendingJourney.quote}
        onCancel={() => setPendingJourney(null)}
        onConfirm={() => { const journey = pendingJourney; setPendingJourney(null); onEnterPlayingGround?.(journey.drilldown, journey.quote); }} />}
      {/* Header Bar: on phone widths, stack the title and readouts while reserving room for the floating surface toggle. */}
      <header className={`sticky top-0 z-20 flex flex-col gap-3 border-b border-gray-900 bg-gray-950/80 px-4 py-4 backdrop-blur-md sm:flex-row sm:items-center sm:justify-between sm:px-6 ${embeddedInGame?'pr-60 sm:pr-96':'pr-28'}`}>
        <div className="flex min-w-0 items-center gap-3">
          <div className={`${embeddedInGame?'hidden sm:block':''} bg-indigo-600/20 text-indigo-400 p-2 rounded-lg border border-indigo-500/30`}>
            <Map size={20} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {!embeddedInGame && viewMode !== "atlas" && (
                <span className="text-xs font-mono font-bold bg-indigo-900/60 text-indigo-300 px-2 py-0.5 rounded border border-indigo-700/40">
                  {viewMode === "region" ? "L1 REGION" : viewMode === "local" ? "L2 LOCAL" : "L3 GROUND"}
                </span>
              )}
              <h1 className="text-lg font-bold leading-tight bg-gradient-to-r from-white via-gray-200 to-gray-400 bg-clip-text text-transparent">
                {embeddedInGame ? (viewMode==='region'?'Regional map':viewMode==='local'?'Local map':viewMode==='ground'?'Ground preview':'World map') : "Worldforge Atlas Cartographer"}
              </h1>
            </div>
            <p className="text-xs text-gray-500">
              {viewMode === "atlas"
                ? embeddedInGame
                  ? "The canonical atlas for this journey"
                  : "Procedural World Generation & Interactive Render Harness"
                : (regionAnchorBurgId !== undefined ? `Town survey in Cell #${selectedCellId}` : `Cell-center survey in Cell #${selectedCellId}`)}
            </p>
          </div>
        </div>

        {/* Readout Strip */}
        <div className={`${embeddedInGame?'hidden':'flex'} w-full max-w-full flex-wrap items-center gap-3 rounded-lg border border-gray-800/60 bg-gray-900/40 px-3 py-1.5 sm:w-auto sm:flex-nowrap sm:gap-6 sm:px-4`}>
          {viewMode === "atlas" ? (
            atlas && (
              <>
                <div className="flex items-center gap-2">
                  <Activity size={14} className="text-emerald-400" />
                  <div className="text-xs">
                    <span className="text-gray-500 mr-1">Gen Time:</span>
                    <span className="font-mono font-bold text-emerald-400">{genTimeMs.toFixed(1)}ms</span>
                  </div>
                </div>
                <div className="hidden h-4 w-[1px] bg-gray-800 sm:block" />
                <div className="flex items-center gap-2">
                  <Layers size={14} className="text-blue-400" />
                  <div className="text-xs">
                    <span className="text-gray-500 mr-1">Cells:</span>
                    <span className="font-mono font-bold text-blue-400">
                      {atlas.pack.cells.h.length.toLocaleString()}
                    </span>
                  </div>
                </div>
                <div className="hidden h-4 w-[1px] bg-gray-800 sm:block" />
                <div className="flex items-center gap-2">
                  <Sparkles size={14} className="text-purple-400" />
                  <div className="text-xs">
                    <span className="text-gray-500 mr-1">Rivers:</span>
                    <span className="font-mono font-bold text-purple-400">
                      {atlas.pack.rivers?.length ?? 0}
                    </span>
                  </div>
                </div>
                {atlas.pack.states && (
                  <>
                    <div className="hidden h-4 w-[1px] bg-gray-800 sm:block" />
                    <div className="flex items-center gap-2">
                      <div className="text-xs">
                        <span className="text-gray-500 mr-1">States:</span>
                        <span className="font-mono font-bold text-indigo-400">
                          {atlas.pack.states.filter((s) => s && s.i > 0 && !s.removed).length}
                        </span>
                      </div>
                    </div>
                    <div className="hidden h-4 w-[1px] bg-gray-800 sm:block" />
                    <div className="flex items-center gap-2">
                      <div className="text-xs">
                        <span className="text-gray-500 mr-1">Burgs:</span>
                        <span className="font-mono font-bold text-rose-400">
                          {atlas.pack.burgs ? atlas.pack.burgs.filter((b) => b && (b.i ?? 0) > 0 && !b.removed).length : 0}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </>
            )
          ) : (
            regionArtifact && (
              <>
                <div className="flex items-center gap-2">
                  <Layers size={14} className="text-blue-400" />
                  <div className="text-xs">
                    <span className="text-gray-500 mr-1">Grid Area:</span>
                    <span className="font-mono font-bold text-blue-400">
                      {regionArtifact.heightfield.width} × {regionArtifact.heightfield.height}
                    </span>
                  </div>
                </div>
                <div className="hidden h-4 w-[1px] bg-gray-800 sm:block" />
                <div className="flex items-center gap-2">
                  <Sparkles size={14} className="text-purple-400" />
                  <div className="text-xs">
                    <span className="text-gray-500 mr-1">River Channels:</span>
                    <span className="font-mono font-bold text-purple-400">
                      {regionArtifact.rivers?.length ?? 0}
                    </span>
                  </div>
                </div>
              </>
            )
          )}
        </div>
      </header>

      {/* Main Workspace Layout — the map fills the window; controls float
          over it Azgaar-style (Remy, 2026-06-11) */}
      <main ref={workspaceRef} className="flex-1 relative bg-gray-950 overflow-hidden">
        {!browsingReady||measuredSurveyTier!==viewMode?<div role="status" className="p-4 text-sm text-gray-300">Opening map view…</div>:<>
        {/* Foldable Options Panel — pinned top-left INSIDE the viewport */}
        <section className={atlasDemoOptionsSectionClassName(viewMode)}>
          <button
            type="button"
            onClick={() => setPanelOpen((o) => !o)}
            className={`${BTN_FOCUS_VISIBLE} pointer-events-auto self-start flex min-h-11 items-center gap-2 bg-gray-900/85 backdrop-blur-md border border-gray-800 hover:border-gray-700 text-gray-300 hover:text-white px-3 py-2 rounded-lg shadow-xl transition-all active:scale-95`}
            title={panelOpen ? "Collapse options" : "Expand options"}
          >
            {panelOpen ? <PanelLeftClose size={16} /> : <Menu size={16} />}
            <span className="text-xs font-bold tracking-wide">{panelOpen ? "HIDE OPTIONS" : "OPTIONS"}</span>
          </button>

          {panelOpen && (
            <div className="pointer-events-auto flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 pb-16 sm:pb-1">
          {viewMode === "atlas" ? (
            <>
              {/* L0 generation is a standalone harness capability. Active runs
                  must keep the same world used by spawn, travel, saves, and 3D. */}
              {!embeddedInGame && (
              <div className="bg-gray-900/85 backdrop-blur-md border border-gray-800 rounded-xl p-3 flex flex-col gap-2 shadow-xl sm:p-5 sm:gap-4">
                <div className="flex items-center gap-2 border-b border-gray-800 pb-2 sm:pb-3">
                  <Settings size={16} className="text-indigo-400" />
                  <h2 className="text-sm font-bold tracking-wide text-gray-300">WORLD GENERATOR</h2>
                </div>

                <div className="flex flex-col gap-1 sm:gap-1.5">
                  <label htmlFor="seedInput" className="text-xs font-semibold text-gray-400">World Seed</label>
                  <div className="flex gap-2">
                    <input
                      id="seedInput"
                      type="text"
                      value={seed}
                      onChange={(e) => setSeed(e.target.value)}
                      className="min-h-11 flex-1 bg-gray-950 border border-gray-800 rounded-lg px-3 py-2 text-sm font-mono text-indigo-300 focus:outline-none focus:border-indigo-500 transition-colors"
                      placeholder="Enter seed..."
                    />
                    <button
                      type="button"
                      onClick={randomizeSeed}
                      className={`${BTN_FOCUS_VISIBLE} flex min-h-11 min-w-11 items-center justify-center bg-gray-800 border border-gray-700 hover:bg-gray-700 text-gray-300 hover:text-white p-2 rounded-lg transition-all active:scale-95`}
                      title="Randomize Seed"
                    >
                      <Dices size={16} />
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-1 sm:gap-1.5">
                  <label htmlFor="templateSelect" className="text-xs font-semibold text-gray-400">Heightmap Template</label>
                  <select
                    id="templateSelect"
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                    className="min-h-11 bg-gray-950 border border-gray-800 rounded-lg px-3 py-2 text-sm text-gray-300 focus:outline-none focus:border-indigo-500 transition-colors cursor-pointer"
                  >
                    {Object.entries(heightmapTemplates).map(([key, t]) => (
                      <option key={key} value={key}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1 sm:gap-1.5">
                  <span className="text-xs font-semibold text-gray-400">Cell Density</span>
                  <div className="grid grid-cols-2 gap-2 bg-gray-950 p-1 rounded-lg border border-gray-800">
                    <button
                      type="button"
                      onClick={() => setCellsDesired(1000)}
                      className={`${BTN_FOCUS_VISIBLE} min-h-11 py-2 text-xs font-mono font-bold rounded-md transition-all ${
                        cellsDesired === 1000
                          ? "bg-indigo-600 text-white shadow-md"
                          : "text-gray-500 hover:text-gray-300 hover:bg-gray-900/50"
                      }`}
                    >
                      1K Cells
                    </button>
                    <button
                      type="button"
                      onClick={() => setCellsDesired(10000)}
                      className={`${BTN_FOCUS_VISIBLE} min-h-11 py-2 text-xs font-mono font-bold rounded-md transition-all ${
                        cellsDesired === 10000
                          ? "bg-indigo-600 text-white shadow-md"
                          : "text-gray-500 hover:text-gray-300 hover:bg-gray-900/50"
                      }`}
                    >
                      10K Cells
                    </button>
                  </div>
                </div>

                <Button
                  type="button"
                  onClick={handleGenerate}
                  disabled={isGenerating}
                  variant="primary" className="w-full min-h-11 mt-1 sm:mt-2"
                >
                  <span className="flex items-center justify-center gap-2">{isGenerating ? (
                    <>
                      <div className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Generating...
                    </>
                  ) : (
                    <>
                      <Sparkles size={16} />
                      Generate World
                    </>
                  )}</span>
                </Button>
              </div>
              )}

              {/* The canonical SVG map owns its visible layer preferences and
                  persists them by world seed. Keep the former canvas switches
                  outside the rendered and accessibility trees; the isolated
                  reference code remains for now so this route retirement does
                  not erase optional cartography ideas without a separate audit. */}
              <div className="bg-gray-900/85 backdrop-blur-md border border-gray-800 rounded-xl p-4 text-xs leading-relaxed text-gray-300 shadow-xl">
                <div className="flex items-center gap-2 font-semibold text-indigo-300">
                  <Layers size={16} />
                  CANONICAL MAP OPTIONS
                </div>
                <p className="mt-2 text-gray-400">
                  Use the controls on the SVG map. Its seed-scoped preferences
                  are shared with World Generation and the in-game MapPane.
                </p>
              </div>
              <div className="hidden" aria-hidden="true">
                <div className="flex items-center gap-2 border-b border-gray-800 pb-3">
                  <Layers size={16} className="text-indigo-400" />
                  <h2 className="text-sm font-bold tracking-wide text-gray-300">CARTOGRAPHY OPTIONS</h2>
                </div>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Scale Bar
                    </span>
                    <span className="text-[10px] text-gray-500">Alternating miles & feet bar</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showScaleBar}
                      onChange={(e) => setShowScaleBar(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Cells
                    </span>
                    <span className="text-[10px] text-gray-500">Voronoi cell mesh — the cells you click to inspect</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showCells}
                      onChange={(e) => setShowCells(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Graticule Grid
                    </span>
                    <span className="text-[10px] text-gray-500">Latitude & longitude grid lines</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showGraticule}
                      onChange={(e) => setShowGraticule(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <div className="flex flex-col gap-2 py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300">Atlas Cell Tint</span>
                    <span className="text-[10px] text-gray-500">State, culture, religion or province ownership</span>
                  </div>
                  <div className="grid grid-cols-4 gap-1 bg-gray-950 p-1 rounded-lg border border-gray-800">
                    {([
                      ["political", "State"],
                      ["culture", "Culture"],
                      ["religion", "Faith"],
                      ["province", "Province"],
                    ] as Array<[AtlasOverlayMode, string]>).map(([mode, label]) => (
                      <label
                        key={mode}
                        className={`cursor-pointer rounded-md px-2 py-1 text-center text-[10px] font-semibold transition-all ${
                          overlayMode === mode
                            ? "bg-indigo-600 text-white shadow-md"
                            : "text-gray-500 hover:bg-gray-900/50 hover:text-gray-300"
                        }`}
                      >
                        <input
                          type="radio"
                          name="atlasOverlayMode"
                          value={mode}
                          checked={overlayMode === mode}
                          onChange={() => setOverlayMode(mode)}
                          className="sr-only"
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </div>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Markers
                    </span>
                    <span className="text-[10px] text-gray-500">Points of interest: volcanoes, mines, inns, dungeons…</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showMarkers}
                      onChange={(e) => setShowMarkers(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Zones
                    </span>
                    <span className="text-[10px] text-gray-500">Invasions, plagues, eruptions & other live events</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showZones}
                      onChange={(e) => setShowZones(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Military
                    </span>
                    <span className="text-[10px] text-gray-500">State regiments & fleets (state-colored badges)</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showMilitary}
                      onChange={(e) => setShowMilitary(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>

                <label className="flex items-center justify-between cursor-pointer group py-1">
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-gray-300 group-hover:text-white transition-colors">
                      Display Demo Overlay
                    </span>
                    <span className="text-[10px] text-gray-500">Pulsing party, NPCs & quest markers</span>
                  </div>
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={showDemoOverlay}
                      onChange={(e) => setShowDemoOverlay(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-8 h-4 bg-gray-950 rounded-full border border-gray-800 peer-checked:bg-indigo-600 transition-colors after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:bg-gray-400 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
                  </div>
                </label>
              </div>
            </>
          ) : (
            /* The hierarchy panel changes with the active tier so ground never
                masquerades as a region while the same artifacts remain mounted. */
            <div className="bg-gray-900/85 backdrop-blur-md border border-gray-800 rounded-xl p-5 flex flex-col gap-4 shadow-xl">
              <div className="flex items-center gap-2 border-b border-gray-800 pb-3">
                <ArrowLeft size={16} className="text-indigo-400 cursor-pointer" onClick={viewMode === "ground" ? handleGroundAscend : viewMode === "local" ? handleLocalAscend : handleAscend} />
                <h2 className="text-sm font-bold tracking-wide text-gray-300">
                  {viewMode === "region" ? "REGION VIEW" : viewMode === "local" ? "LOCAL MAP" : "GROUND 3D"}
                </h2>
              </div>

              <div className="flex flex-col gap-3 font-sans text-xs text-gray-400 leading-relaxed bg-gray-950/40 p-3.5 rounded-lg border border-gray-800/40">
                <div className="flex items-center gap-2 text-indigo-300 font-semibold mb-1">
                  <Info size={14} />
                  <span>{viewMode === "ground" ? "Exact Artifact Continuity" : viewMode === "local" ? "Playable Local Artifact" : "Sub-Cell Geography"}</span>
                </div>
                {viewMode === "ground" && groundDrilldown ? (
                  <>
                    <p>You are standing at <strong className="text-amber-200">{groundDrilldown.focus.label}</strong>, selected from Atlas cell <strong>#{selectedCellId}</strong>.</p>
                    <p>The scene is streaming the same Local artifact shown one level up. Its seed lineage and selected feet coordinates remain preserved for return navigation.</p>
                  </>
                ) : viewMode === "local" && localArtifact ? (
                  <>
                    <p>This 3,000 × 3,000 ft map is the shared L2 artifact for both cartography and ground 3D.</p>
                    <p>Choose a town or site below; entering 3D keeps this map in memory so return restores the same place.</p>
                  </>
                ) : (
                  <>
                    <p>This regional atlas elaborates <strong>World Cell #{selectedCellId}</strong> with finer Voronoi terrain areas.</p>
                    <p>The areas inherit their parent habitat. Contours, water, roads and town sites read the existing measured survey; inspecting them does not regenerate physical terrain or move the party.</p>
                    <p>Solid dark bands indicate refined river banks width-scaled by local upstream flux.</p>
                  </>
                )}
              </div>

              <Button
                type="button"
                onClick={viewMode === "ground" ? handleGroundAscend : viewMode === "local" ? handleLocalAscend : handleAscend}
                variant="secondary" className="w-full mt-2"
              >
                <span className="flex items-center justify-center gap-2"><ArrowLeft size={16} />
                {viewMode === "ground" ? "Return to Local Map" : viewMode === "local" ? "Ascend to Region" : "Ascend to World Map"}</span>
              </Button>
            </div>
          )}
            </div>
          )}
        </section>

        {/* Viewport Area — fills the workspace; panels float above */}
        <section className="absolute inset-0">
          {/* Progress / Loading Overlay */}
          {(isGenerating || awaitingGameAtlas || isGeneratingRegion || isGeneratingLocal) && (
            <div className="absolute inset-0 bg-gray-950/80 backdrop-blur-sm flex flex-col items-center justify-center gap-4 z-10">
              <div className="h-10 w-10 border-4 border-indigo-600/30 border-t-indigo-500 rounded-full animate-spin shadow-lg shadow-indigo-500/20" />
              <div className="flex flex-col items-center">
                <p className="text-sm font-bold text-gray-200">
                  {isGenerating || awaitingGameAtlas
                    ? "Forging World Geometry..."
                    : isGeneratingRegion
                    ? "Interpolating Local Region..."
                    : "Detailing Local Area..."}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {isGenerating || awaitingGameAtlas
                    ? gameAtlas.error
                      ? `The world did not build: ${gameAtlas.error}`
                      : "Running heightmap templates and hydraulic erosion"
                    : isGeneratingRegion
                    ? "Computing IDW cell weights and relief noise"
                    : "Upsampling terrain to 5 ft cells and placing features"}
                </p>
              </div>
            </div>
          )}

          {/* Breadcrumb Navigation Strip — floats top-right over the map */}
          {atlas && (
            // The world map's phone controls need their own left column.
            // Keep the hierarchy below zoom buttons and clear of Find Me;
            // Region and Local retain their existing artifact readout layout.
            <div className={atlasDemoBreadcrumbPlacementClassName(viewMode, embeddedInGame)}>
              <nav className={atlasDemoBreadcrumbIdentityClassName} aria-label="World hierarchy">
                <span className="text-[10px] uppercase tracking-wider text-slate-500">Hierarchy</span>
                {hierarchyCrumbs.map((crumb, index) => (
                  <React.Fragment key={`${crumb.tier}:${crumb.label}`}>
                    {index > 0 && <span className="text-gray-600" aria-hidden="true">&rsaquo;</span>}
                    <span
                      data-tier={crumb.tier}
                      aria-current={crumb.current ? 'location' : undefined}
                      className={crumb.current
                        ? "rounded bg-indigo-500/20 px-1.5 py-0.5 font-semibold text-indigo-200 ring-1 ring-indigo-400/40"
                        : "text-slate-400"}
                    >
                      {crumb.label}
                    </span>
                  </React.Fragment>
                ))}
                <span className="basis-full text-[10px] text-slate-500">
                  Seed {seed}
                  {localArtifact&&(viewMode==='local'||viewMode==='ground')
                    ? ` · X ${Math.round(localArtifact.bounds.x + localArtifact.bounds.width / 2).toLocaleString()} ft · Y ${Math.round(localArtifact.bounds.y + localArtifact.bounds.height / 2).toLocaleString()} ft`
                    : ''}
                </span>
              </nav>
              <div className={atlasDemoBreadcrumbHintClassName}>
                <HelpCircle size={12} className="mt-0.5 shrink-0 sm:mt-0" />
                <span className="min-w-0">
                  {viewMode === "atlas"
                    ? "Select a land cell, then use its details card to descend"
                    : viewMode === "region"
                    ? "Inspect a 3,000 ft area with 5 ft detail; Esc returns"
                    : viewMode === "local"
                    ? (embeddedInGame ? "Choose a destination to review travel on foot" : "Choose a town or site to preview Ground")
                    : "Ground renders this Local artifact; Esc returns to its map"}
                </span>
              </div>
            </div>
          )}

          {/* Toast/Hint popup */}
          {hintMessage && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 bg-indigo-900 border border-indigo-700 text-indigo-100 text-xs px-4 py-2 rounded-lg shadow-xl animate-bounce">
              {hintMessage}
            </div>
          )}

          {/* This retained hierarchy uses SVG travel emphasis only as an
              inspection aid. Actual travel still belongs to MapPane, preserving
              the established gameplay and provisioning contracts. */}
          {viewMode === "atlas" && atlas && (
            <button
              type="button"
              data-testid="worldforge-travel-toggle"
              aria-pressed={travelMode}
              onClick={() => setTravelMode((t) => !t)}
              className={`${BTN_FOCUS_VISIBLE} absolute top-3 left-1/2 -translate-x-1/2 z-20 flex min-h-11 items-center gap-2 px-4 py-2 rounded-full text-xs font-bold shadow-xl transition-all active:scale-95 border ${
                travelMode
                  ? "bg-rose-600 hover:bg-rose-500 text-white border-rose-400"
                  : "bg-gray-900/85 backdrop-blur-md hover:bg-gray-800 text-gray-200 border-gray-700"
              }`}
              title="Travel mode: show the cell mesh and highlight the cell under the cursor"
            >
              <MapPin size={14} />
              {travelMode ? "Travel: ON" : "Travel"}
            </button>
          )}

          {/* Cell inspection panel — floats top-right (below the breadcrumb)
              whenever a cell is selected on the atlas. */}
          {viewMode === "atlas" && atlas && inspectCellId != null && (
            <div className="absolute top-16 right-3 z-20">
              <CellInfoPanel
                info={describeCell(atlas, inspectCellId)}
                onClose={() => setInspectCellId(null)}
                onDescend={handleCellClick}
                onSurveyTown={handleCellClick}
              />
            </div>
          )}

          {/* L0 now uses the same SVG renderer as World Generation and MapPane.
              Region, Local, and Ground remain the established artifact chain. */}
          <div className="w-full h-full flex items-center justify-center">
            {viewMode === "atlas" ? (
              atlas ? (
                <AtlasSvgView
                  atlas={atlas}
                  viewMemory={atlasViewMemory}
                  width={mapSize.width}
                  height={mapSize.height}
                  prefsScope={embeddedInGame && worldSeed != null ? worldSeed : seed}
                  marker={playerAtlasMarker}
                  travelActive={travelMode}
                  onPickCell={(info) => setInspectCellId(info.i)}
                  markers={showMarkers ? demoMarkers.map((marker) => ({
                    // Overlay positions are retained in absolute feet for the
                    // deeper canvas tiers. SVG L0 consumes graph coordinates,
                    // so adapt only at this renderer boundary.
                    x: marker.x / FEET_PER_FMG_PIXEL,
                    y: marker.y / FEET_PER_FMG_PIXEL,
                    label: marker.label,
                  })) : []}
                />
              ) : (
                <div className="flex flex-col items-center justify-center text-gray-500 gap-2">
                  <Activity className="animate-pulse text-indigo-500/40" size={32} />
                  <p className="text-sm">Click "Generate World" to start rendering</p>
                </div>
              )
            ) : viewMode === "region" ? (
              regionArtifact && (
                <RegionMapView
                  region={regionArtifact}
                  geography={regionalGeography}
                  parentCellBoundary={parentCellBoundary}
                  viewMemory={regionViewMemory}
                  width={mapSize.width}
                  height={mapSize.height}
                  onAscend={handleAscend}
                  onRevisitLocal={localArtifact?()=>setViewMode('local'):undefined}
                  markers={regionMarkers}
                  onDescend={handleRegionDescend}
                  biomeColor={anchorBiomeColor}
                />
              )
            ) : viewMode === "local" ? (
              localArtifact && (
                <LocalMapView
                  local={localArtifact}
                  geography={localGeography}
                  townSurface={townSurface}
                  parentCellBoundary={parentCellBoundary}
                  viewMemory={localViewMemory}
                  width={mapSize.width}
                  height={mapSize.height}
                  onAscend={handleLocalAscend}
                  biomeColor={anchorBiomeColor}
                  onEnterGround={handleEnterGround}
                  reviewGroundTravel={embeddedInGame}
                  markers={localMarkers}
                />
              )
            ) : (
              groundDrilldown && localArtifact && regionArtifact && (
                <WorldforgeGroundDrilldown
                  drilldown={groundDrilldown}
                  onAscend={handleGroundAscend}
                />
              )
            )}
          </div>
        </section>
        </>}
      </main>
    </div>
  );
};

export default AtlasDemo;
