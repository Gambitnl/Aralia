// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 18:57:37
 * Dependents: components/Worldforge/AtlasDemo.tsx
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useRef, useEffect, useState } from "react";
import {elevationCurveFt, WATER_LEVEL} from "../../systems/worldforge/local/generateLocal";
import { ZoomIn, ZoomOut, Maximize, ArrowLeft } from "lucide-react";
import {regionalAreaAt,regionalPointFacts,type RegionalGeography} from '../../systems/worldforge/region/regionalGeography';
import { drawRegion, drawRegionalAtlasLabels, computeRegionFitView } from "./regionDraw";
import type { RegionArtifact } from "../../systems/worldforge/artifacts";
import { drawOverlay, type OverlayMarker } from "./overlay";
// GG-378: shared button style and control roles.
import { BTN_FOCUS_VISIBLE } from "../../styles/buttonStyles";
import { readMapViewport, rememberMapViewport, type MapViewportMemory } from './mapViewportMemory';
import SurveyBoundary from './SurveyBoundary';
import {localSurveyRefusal, localSurveyWindow, type SurveyBoundaryPoints} from '../../systems/worldforge/local/localSurveyWindow';
import {getCleanNumber} from './atlasDraw';


export interface RegionMapViewProps {
  geography?: RegionalGeography;
  /** Canonical atlas-cell boundary in global feet; other visible land is context. */
  parentCellBoundary?: SurveyBoundaryPoints;
  /** Host-owned browsing context retained while a child Local is open. */
  viewMemory?: MapViewportMemory<RegionView>;
  region: RegionArtifact;
  width?: number;
  height?: number;
  onAscend: () => void;
  /** Reopen the retained inspected child, without generating or traveling. */
  onRevisitLocal?: () => void;
  markers?: OverlayMarker[];
  /**
   * Click-to-descend into the L2 LOCAL layer (zoom chain step 3). Called
   * with the clicked point in FEET (region/world space) when the pointer
   * travels < 5 px between down and up (i.e., a click, not a pan).
   */
  onDescend?: (xFt: number, yFt: number) => void;
  /** Anchor cell's atlas biome color — see RegionDrawOptions.biomeColor. */
  biomeColor?: string;
}

interface RegionView {
  offsetX: number;
  offsetY: number;
  scale: number;
}

// WF-G4: the offscreen cache is rendered ONCE per region at a fixed
// resolution and blitted with scaling. The previous cache was sized
// bounds.width × view.scale — at the initial scale of 1 that meant a
// 25,000+ px canvas, silently exceeding the browser's canvas area cap and
// blitting nothing (black view). A fixed-resolution cache can never exceed
// the cap, at any zoom level.
const CACHE_MAX_SIDE = 2048;

interface RegionCacheView {
  geography?: RegionalGeography;
  artifact: RegionArtifact;
  biomeColor?: string;
}

/**
 * L1 map readout placement. On cramped map panes the global Worldforge
 * controls occupy the top-left corner, so this chip moves below them without
 * changing the desktop placement.
 */
export const regionMapInfoChipClassName =
  "absolute top-40 left-2 right-2 z-10 bg-gray-900/80 backdrop-blur-md px-3 py-2 rounded-lg border border-gray-800 pointer-events-none select-none font-mono sm:top-20 sm:left-4 sm:right-auto";

const RegionMapView: React.FC<RegionMapViewProps> = ({
  region,
  geography,
  width = 960,
  height = 540,
  onAscend,
  onRevisitLocal,
  markers = [],
  onDescend,
  biomeColor,
  viewMemory,
  parentCellBoundary,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheViewRef = useRef<RegionCacheView | null>(null);

  // View state: scale and offsets in pixels. Lazily initialized to the
  // fitted view (WF-G4) — the old `scale: 1` initial state meant the first
  // paint rendered the region at 1 px per FOOT before the reset effect ran.
  const [view, setView] = useState<RegionView>(() =>
    readMapViewport(viewMemory, width, height) ?? computeRegionFitView(region.bounds, width, height)
  );

  // Track hover coordinates for NPC tooltips
  const [hoverPos, setHoverPos] = useState<{ x?: number; y?: number }>({});
  const preview = onDescend && hoverPos.x != null && hoverPos.y != null ? {
    bounds: localSurveyWindow(region.bounds.x + (hoverPos.x - view.offsetX) / view.scale, region.bounds.y + (hoverPos.y - view.offsetY) / view.scale),
    refusal: localSurveyRefusal(region.bounds, region.bounds.x + (hoverPos.x - view.offsetX) / view.scale, region.bounds.y + (hoverPos.y - view.offsetY) / view.scale, parentCellBoundary),
  } : undefined;

  const hoverFeet=hoverPos.x!=null&&hoverPos.y!=null?{
    x:region.bounds.x+(hoverPos.x-view.offsetX)/view.scale,
    y:region.bounds.y+(hoverPos.y-view.offsetY)/view.scale}:undefined;
  const inspectedArea=geography&&hoverFeet?regionalAreaAt(geography,hoverFeet.x,hoverFeet.y):undefined;
  const inspectedTerrain=hoverFeet?regionalPointFacts(region,hoverFeet.x,hoverFeet.y):null;
  // Translate only the displayed datum; terrain samples and accepted feet stay intact.
  const relativeElevationFt=inspectedTerrain?Math.round(inspectedTerrain.elevationFt-elevationCurveFt(WATER_LEVEL)):null;
  const elevationDescription=relativeElevationFt===null?'':relativeElevationFt===0?'At sea level':
    `${Math.abs(relativeElevationFt).toLocaleString()} ft ${relativeElevationFt<0?'below':'above'} sea level`;

  const isDraggingRef = useRef(false);
  const lastPointerPos = useRef({ x: 0, y: 0 });

  // Store the fitted initial scale as a ref to establish the floor threshold for auto-ascent
  const initialScaleRef = useRef(1);

  const viewRef = useRef(view);
  // The same feet convention as Local: this ruler follows map zoom, while
  // north stays up independently of the party's ground-camera heading.
  const scaleFeet=getCleanNumber(100/view.scale);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const resetView = () => {
    // Fit to 95% of canvas size to preserve padding (pure helper, WF-G4)
    const fitted = computeRegionFitView(region.bounds, width, height);
    initialScaleRef.current = fitted.scale;
    setView(fitted);
  };

  useEffect(() => {
    const fitted = computeRegionFitView(region.bounds, width, height);
    initialScaleRef.current = fitted.scale;
    setView(readMapViewport(viewMemory, width, height) ?? fitted);
  }, [region, width, height, viewMemory]);

  useEffect(() => {
    rememberMapViewport(viewMemory, view, width, height);
  }, [viewMemory, view, width, height]);

  // Pointer drag panning (+ click detection for descend)
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Capture can throw for non-standard pointers (and synthetic test
    // events) — drag/click bookkeeping must not depend on it succeeding.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch { /* uncaptured pointers still pan via move events */ }
    isDraggingRef.current = true;
    lastPointerPos.current = { x: e.clientX, y: e.clientY };
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Record current mouse cursor coordinate relative to the canvas bounding box
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setHoverPos({ x: mx, y: my });

    if (!isDraggingRef.current) return;
    const dx = e.clientX - lastPointerPos.current.x;
    const dy = e.clientY - lastPointerPos.current.y;

    setView((v) => ({
      ...v,
      offsetX: v.offsetX + dx,
      offsetY: v.offsetY + dy,
    }));

    lastPointerPos.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerLeave = () => {
    setHoverPos({});
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDraggingRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch { /* pointer was never captured */ }
      isDraggingRef.current = false;
    }

    // Click (not pan) → descend into the local layer at the clicked point
    if (onDescend && pointerDownPos.current) {
      const travel = Math.hypot(
        e.clientX - pointerDownPos.current.x,
        e.clientY - pointerDownPos.current.y
      );
      if (travel < 5) {
        const rect = e.currentTarget.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const v = viewRef.current;
        const xFt = region.bounds.x + (mx - v.offsetX) / v.scale;
        const yFt = region.bounds.y + (my - v.offsetY) / v.scale;
        // Only inside the region window
        if (
          xFt >= region.bounds.x && xFt <= region.bounds.x + region.bounds.width &&
          yFt >= region.bounds.y && yFt <= region.bounds.y + region.bounds.height
        ) {
          onDescend(xFt, yFt);
        }
      }
    }
    pointerDownPos.current = null;
  };

  // Keyboard accessibility: Escape ascends
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // One Escape belongs to this Atlas tier, not the global gameplay menu.
      // An open trade/dialog review keeps its own dismissal priority.
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      onAscend();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onAscend]);

  // Mouse wheel scroll zoom with auto-ascent on floor threshold boundary
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();

      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const zoomFactor = 1.15;
      const isZoomIn = e.deltaY < 0;

      const currentView = viewRef.current;
      const nextScale = isZoomIn
        ? currentView.scale * zoomFactor
        : currentView.scale / zoomFactor;

      // Auto-ascent check: if zooming out past floor (85% of fitted initial scale)
      const floorThreshold = initialScaleRef.current * 0.85;
      if (!isZoomIn && nextScale < floorThreshold) {
        onAscend();
        return;
      }

      const boundedScale = Math.min(Math.max(floorThreshold * 0.99, nextScale), 30);
      const scaleRatio = boundedScale / currentView.scale;

      setView({
        scale: boundedScale,
        offsetX: mx - (mx - currentView.offsetX) * scaleRatio,
        offsetY: my - (my - currentView.offsetY) * scaleRatio,
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [onAscend]);

  // Render redraw with caching
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const regionWidth = region.bounds.width;
    const regionHeight = region.bounds.height;
    if (!(regionWidth > 0) || !(regionHeight > 0)) return; // degenerate guard (WF-G4)

    // WF-G4: cache is rendered once per region at a FIXED resolution
    // (≤ CACHE_MAX_SIDE per side), then blitted with scaling. Zoom/pan never
    // re-rasterizes and the cache can never exceed the browser canvas cap.
    const cacheValid =
      cacheCanvasRef.current &&
      cacheViewRef.current &&
      // Region paths name the atlas cell, not its exact survey window or
      // delivered terrain. A fresh artifact must supply its own raster.
      cacheViewRef.current.artifact === region &&
      cacheViewRef.current.biomeColor === biomeColor &&
      cacheViewRef.current.geography === geography;

    if (!cacheValid) {
      if (!cacheCanvasRef.current) {
        cacheCanvasRef.current = document.createElement("canvas");
      }
      const cacheCanvas = cacheCanvasRef.current;
      const cacheScale = Math.min(CACHE_MAX_SIDE / regionWidth, CACHE_MAX_SIDE / regionHeight);
      cacheCanvas.width = Math.max(1, Math.round(regionWidth * cacheScale));
      cacheCanvas.height = Math.max(1, Math.round(regionHeight * cacheScale));

      const cacheCtx = cacheCanvas.getContext("2d");
      if (cacheCtx) {
        drawRegion(cacheCtx, region, {
          width: cacheCanvas.width,
          height: cacheCanvas.height,
          scale: cacheScale,
          offsetX: 0,
          offsetY: 0,
          biomeColor,
          geography,
        });
        cacheViewRef.current = { artifact: region, biomeColor, geography };
      }
    }

    ctx.clearRect(0, 0, width, height);
    const cache = cacheCanvasRef.current;
    if (cache && cache.width > 0 && cache.height > 0) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        cache,
        0, 0, cache.width, cache.height,
        view.offsetX, view.offsetY,
        regionWidth * view.scale, regionHeight * view.scale
      );
    }

    // Names stay crisp and reveal more route detail as the camera approaches.
    if(geography)drawRegionalAtlasLabels(ctx,region,view.scale,view.offsetX,view.offsetY,width,height,geography);
    // Render live markers overlay above cached region heightfield
    if (markers.length > 0) {
      drawOverlay(
        ctx,
        markers,
        {
          scale: view.scale,
          offsetX: view.offsetX,
          offsetY: view.offsetY,
          mouseX: hoverPos.x,
          mouseY: hoverPos.y,
        },
        region.bounds
      );
    }
  }, [region, view, width, height, markers, hoverPos, biomeColor, geography]);

  const zoomAtCenter = (zoomIn: boolean) => {
    const cx = width / 2;
    const cy = height / 2;
    const zoomFactor = 1.25;
    const currentView = view;
    const nextScale = zoomIn
      ? currentView.scale * zoomFactor
      : currentView.scale / zoomFactor;

    const floorThreshold = initialScaleRef.current * 0.85;
    if (!zoomIn && nextScale < floorThreshold) {
      onAscend();
      return;
    }

    const boundedScale = Math.min(Math.max(floorThreshold * 0.99, nextScale), 30);
    const scaleRatio = boundedScale / currentView.scale;

    setView({
      scale: boundedScale,
      offsetX: cx - (cx - currentView.offsetX) * scaleRatio,
      offsetY: cy - (cy - currentView.offsetY) * scaleRatio,
    });
  };

  return (
    <div
      ref={containerRef}
      className="relative flex flex-col items-center justify-center bg-gray-950 border border-gray-800 rounded-xl overflow-hidden shadow-2xl transition-all duration-300 hover:border-gray-700"
      style={{ width, height }}
    >
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        className="cursor-grab active:cursor-grabbing block"
      />

      {/* The host retains this exact child. This deliberate map action is
          separate from selecting a new Local or reviewing a physical walk. */}
      {onRevisitLocal&&<button type="button" onClick={onRevisitLocal}
        className={BTN_FOCUS_VISIBLE+' absolute bottom-16 left-4 z-20 min-h-11 max-w-[calc(100%-6rem)] rounded-lg border border-indigo-400/40 bg-gray-950/95 px-3 py-2 text-xs font-semibold text-indigo-100 hover:bg-indigo-950'}
        title="Reopen the exact Local area you inspected. Your party does not move.">Reopen inspected Local</button>}

      {/* Floating Info Overlay (Left) */}
      <SurveyBoundary boundary={parentCellBoundary} bounds={region.bounds} view={view} width={width} height={height} preview={preview}/>
      <div className={regionMapInfoChipClassName}>
        <div className="mb-2 text-xs font-semibold text-gray-100">↑ N · North is up</div>
        <div className="text-xs text-gray-400">
          Region Size: <span className="text-white font-bold">{Math.round(region.bounds.width).toLocaleString()} × {Math.round(region.bounds.height).toLocaleString()} ft</span>
        </div>
        <div className="text-[10px] text-gray-400 mt-0.5">
          {geography?'Regional atlas · finer terrain areas':`Terrain survey · ${region.heightfield.resolutionFt} ft samples`}
        </div>
        {parentCellBoundary && <div className="mt-1 text-[10px] text-amber-100">Dashed line: world-cell boundary; terrain beyond is context.</div>}
        {preview && <div className={`mt-1 max-w-72 text-[10px] ${preview.refusal ? 'text-red-300' : 'text-amber-100'}`}>
          {preview.refusal ?? 'Preview: 3,000 × 3,000 ft Local area'}
        </div>}
        <div data-testid="region-map-scale" aria-label={`Map distance: ${scaleFeet.toLocaleString()} feet`} className="mt-2 text-gray-100" style={{width:scaleFeet*view.scale}}>
          <div className="h-2 border-x border-b border-gray-100"/>
          <div className="mt-1 flex justify-between gap-4 text-[10px]"><span>0</span><span>{scaleFeet.toLocaleString()} ft</span></div>
        </div>
      </div>

      {/* A retained-child button needs its own row below the phone detail card. */}
      {geography&&<div className={`absolute ${onRevisitLocal?'bottom-32':'bottom-20'} left-4 right-20 z-10 max-w-60 sm:bottom-auto sm:left-auto sm:right-4 sm:top-20 rounded-lg border border-slate-700 bg-slate-950/90 p-3 text-xs text-slate-200 pointer-events-none`} data-testid="region-geography-detail">
        <div className="font-semibold text-amber-100">{inspectedTerrain?.water?'Water':inspectedArea?.biomeName??'Regional geography'}</div>
        {inspectedArea&&<div className="mt-1 text-slate-400">{inspectedArea.burgName??'Terrain area'} · world cell {inspectedArea.parentCellId}</div>}
        {!!inspectedArea?.landscapes?.length&&<div className="mt-1 text-emerald-100">{inspectedArea.landscapes.map(place=>place.name).join(' · ')}</div>}
        {inspectedArea?.terrainSetting&&<div className="mt-1">Surrounding country: {inspectedArea.terrainSetting.heightClass}<span className="hidden sm:inline">{inspectedArea.terrainSetting.landforms.length>0?` · ${inspectedArea.terrainSetting.landforms.join(', ')}`:''}</span></div>}
        {inspectedTerrain&&!inspectedTerrain.water&&<div className="mt-1">Terrain: {elevationDescription}</div>}
        {inspectedArea&&<div className="mt-1">{[inspectedArea.roadIds.length?'Mapped road':null,inspectedArea.riverIds.length?'River course':null].filter(Boolean).join(' · ')||'No mapped road or river in this area'}</div>}
        <div className="mt-2 text-[10px] leading-relaxed text-slate-400">Blue: water · tan: roads · white dots: towns<br/>Contours: terrain relief · symbols: habitat<br/>Hover to inspect; click to view a Local area.</div>
      </div>}
      <div className="absolute bottom-4 left-4 z-10 bg-gray-900/80 backdrop-blur-md px-3 py-1.5 rounded-lg border border-gray-800 text-[10px] text-gray-400 font-mono select-none">
        Press <span className="text-indigo-400 font-bold bg-gray-950 px-1 py-0.5 rounded border border-gray-800">ESC</span> or zoom out past floor to ascend
      </div>

      {/* Zoom Controls Overlay (Right). These are touch targets in cramped
          map panes, so keep icon-only controls at the shared 44px floor. */}
      <div className="absolute bottom-4 right-4 z-10 flex flex-col gap-2 bg-gray-900/80 backdrop-blur-md p-1.5 rounded-lg border border-gray-800 shadow-lg">
        <button
          type="button"
          onClick={() => zoomAtCenter(true)}
          className={`${BTN_FOCUS_VISIBLE} flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-gray-800 text-gray-300 hover:text-white rounded transition-all active:scale-95`}
          title="Zoom In"
        >
          <ZoomIn size={18} />
        </button>
        <button
          type="button"
          onClick={resetView}
          className={`${BTN_FOCUS_VISIBLE} flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-gray-800 text-gray-300 hover:text-white rounded transition-all active:scale-95`}
          title="Reset View"
        >
          <Maximize size={18} />
        </button>
        <button
          type="button"
          onClick={() => zoomAtCenter(false)}
          className={`${BTN_FOCUS_VISIBLE} flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-gray-800 text-gray-300 hover:text-white rounded transition-all active:scale-95`}
          title="Zoom Out"
        >
          <ZoomOut size={18} />
        </button>
      </div>
    </div>
  );
};

export default React.memo(RegionMapView);
