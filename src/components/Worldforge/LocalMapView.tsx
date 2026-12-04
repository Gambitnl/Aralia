// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 18:57:37
 * Dependents: components/World3D/LocaleMovePane.tsx, components/Worldforge/AtlasDemo.tsx
 * Imports: 13 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useRef, useEffect, useState } from "react";
import {elevationCurveFt, WATER_LEVEL} from "../../systems/worldforge/local/generateLocal";
import { ZoomIn, ZoomOut, Maximize, Footprints } from "lucide-react";
import {localGeographicPoint,type LocalGeography} from '../../systems/worldforge/local/localGeography';
import { drawLocalFeatures, drawLocalGeographicAreas, rasterizeLocalAtlasTerrain, rasterizeLocalTerrain } from "./localDraw";
import { computeRegionFitView } from "./regionDraw";
import type { LocalArtifact, TownPlan } from "../../systems/worldforge/artifacts";
import { groundFocusesForLocal, type GroundFocus } from "../../systems/worldforge/leaf3d/atlasGroundDrilldown";
import { drawOverlay, type OverlayMarker } from "./overlay";
import { getCleanNumber } from "./atlasDraw";
// GG-378: shared button style and control roles.
import { BTN_FOCUS_VISIBLE } from "../../styles/buttonStyles";
import { readMapViewport, rememberMapViewport, type MapViewportMemory } from './mapViewportMemory';
import SurveyBoundary from './SurveyBoundary';
import type {SurveyBoundaryPoints} from '../../systems/worldforge/local/localSurveyWindow';
import type {TownSurveySurface} from '../../systems/worldforge/town/townSurveySurface';

/**
 * Interactive viewport for the L2 LOCAL layer (3,000 ft / 600×600 5-ft
 * cells) — the third step of the Worldforge zoom chain (Atlas → Region →
 * LOCAL) and the visual quality bar for replacing the legacy Submap
 * (Remy's 2026-06-11 focus). Mirrors RegionMapView's interaction grammar:
 * drag-pan, wheel zoom toward cursor, zoom-out-past-floor or Esc to ascend.
 *
 * Terrain caching: the artifact rasterizes ONCE per delivered artifact into a
 * native-resolution (600×600) offscreen canvas; pans/zooms blit it scaled.
 * Feature glyphs redraw at view scale each frame so they stay crisp.
 */

export interface LocalMapViewProps {
  /** Whole-parent finer areas and attributes read from this exact Local source. */
  geography?:LocalGeography;
  /** Canonical town water/decks; a display projection that never edits this Local. */
  townSurface?: TownSurveySurface;
  /** Source-cell boundary, distinct from the square Local survey window. */
  parentCellBoundary?: SurveyBoundaryPoints;
  /** Host-owned browsing context retained during Ground inspection. */
  viewMemory?: MapViewportMemory<LocalView>;
  local: LocalArtifact;
  /** Exact built town plans for the ground survey; no regeneration occurs. */
  townPlans?: readonly TownPlan[];
  /** Select a point for inspection. This never commits walking itself. */
  onSelectPoint?: (xFt: number, yFt: number) => void;
  width?: number;
  height?: number;
  onAscend: () => void;
  /** Atlas biome hue — carries the L0→L1→L2 coherence chain (localDraw). */
  biomeColor?: string;
  onEnterGround?: (focus: GroundFocus) => void;
  /** Live play reviews a walk; the standalone cartographer previews Ground. */
  reviewGroundTravel?: boolean;
  /** Exact-feet discoveries belonging to this canonical world/Local. */
  markers?: OverlayMarker[];
}

/**
 * L2 map readout placement. The Worldforge shell owns the top-left mobile
 * controls, so the local identity chip drops below that stack on phone widths
 * while preserving the original top-left position on desktop.
 */
export const localMapInfoChipClassName =
  "absolute top-40 left-2 right-2 z-10 bg-gray-900/80 backdrop-blur-md px-3 py-2 rounded-lg border border-gray-800 pointer-events-none select-none font-mono sm:top-20 sm:left-4 sm:right-auto";

interface LocalView {
  offsetX: number;
  offsetY: number;
  scale: number;
}

const LocalMapView: React.FC<LocalMapViewProps> = ({
  local,
  geography,
  width = 960,
  height = 540,
  onAscend,
  biomeColor,
  viewMemory,
  onEnterGround,
  reviewGroundTravel = false,
  markers = [],
  parentCellBoundary,
  townSurface,
  townPlans,
  onSelectPoint,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainCacheRef = useRef<{ artifact: LocalArtifact; biomeColor?: string; townSurface?: TownSurveySurface; geography?:LocalGeography; canvas: HTMLCanvasElement } | null>(null);

  const [view, setView] = useState<LocalView>(() =>
    readMapViewport(viewMemory, width, height) ?? computeRegionFitView(local.bounds, width, height)
  );

  const [hoverPoint,setHoverPoint]=useState<{x:number;y:number}|null>(null);
  const inspected=geography&&hoverPoint?localGeographicPoint(geography,hoverPoint.x,hoverPoint.y):null;
  // Translate only the displayed datum; terrain samples and accepted feet stay intact.
  const relativeElevationFt=inspected?Math.round(inspected.elevationFt-elevationCurveFt(WATER_LEVEL)):null;
  const elevationDescription=relativeElevationFt===null?'':relativeElevationFt===0?'At sea level':
    `${Math.abs(relativeElevationFt).toLocaleString()} ft ${relativeElevationFt<0?'below':'above'} sea level`;
  const isDraggingRef = useRef(false);
  const lastPointerPos = useRef({ x: 0, y: 0 });
  const initialScaleRef = useRef(1);
  const pointerGesture = useRef<{x:number;y:number;id:number;select:boolean;dragged:boolean}|null>(null);
  const viewRef = useRef(view);
  // Local coordinates are feet, with north at the top. Reuse the atlas's
  // readable distance steps, but derive the bar from this live Local zoom.
  // Panning and inspecting the ruler never change the party's accepted feet.
  const scaleFeet = getCleanNumber((onSelectPoint ? 80 : 120) / view.scale);
  const scalePixels = scaleFeet * view.scale;
  const townIdentity = local.townPlan?.identity;
  // Phone surveys keep destinations in a deliberate disclosure, leaving the
  // ruler and zoom controls reachable while the player is only inspecting.
  const GroundActions=width<640?'details':'div';
  const townRelationships = townIdentity
    ? [
        townIdentity.settlementType,
        townIdentity.hasRoadAccess ? 'road-linked' : null,
        townIdentity.hasRiverAccess ? 'river-linked' : null,
        townIdentity.isCoastal ? 'coastal' : null,
      ].filter((label): label is string => label !== null)
    : [];
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const resetView = () => {
    const fitted = computeRegionFitView(local.bounds, width, height);
    initialScaleRef.current = fitted.scale;
    setView(fitted);
  };

  useEffect(() => {
    const fitted = computeRegionFitView(local.bounds, width, height);
    initialScaleRef.current = fitted.scale;
    setView(readMapViewport(viewMemory, width, height) ?? fitted);
  }, [local, width, height, viewMemory]);

  useEffect(() => {
    rememberMapViewport(viewMemory, view, width, height);
  }, [viewMemory, view, width, height]);

  // Esc ascends (back to the region view)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Own Atlas ascent before global gameplay shortcuts, while leaving an
      // open trade/dialog review in charge of its own dismissal.
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      onAscend();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [onAscend]);

  // The survey may select a point, but a drag, canceled gesture, secondary
  // pointer or wheel never becomes a point selection or a movement request.
  useEffect(()=>{const cancel=()=>{pointerGesture.current=null;isDraggingRef.current=false;};window.addEventListener('blur',cancel);return()=>window.removeEventListener('blur',cancel);},[]);
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* optional capture */ }
    pointerGesture.current={x:e.clientX,y:e.clientY,id:e.pointerId,select:e.button===0&&e.isPrimary!==false,dragged:false};
    isDraggingRef.current=true;lastPointerPos.current={x:e.clientX,y:e.clientY};
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if(geography){const rect=e.currentTarget.getBoundingClientRect(),current=viewRef.current;
      setHoverPoint({x:local.bounds.x+(e.clientX-rect.left-current.offsetX)/current.scale,
        y:local.bounds.y+(e.clientY-rect.top-current.offsetY)/current.scale});}
    if(!isDraggingRef.current)return;
    const gesture=pointerGesture.current;
    if(gesture&&Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>4)gesture.dragged=true;
    if(onSelectPoint&&gesture&&!gesture.dragged)return;
    const dx=e.clientX-lastPointerPos.current.x,dy=e.clientY-lastPointerPos.current.y;
    setView(v=>({...v,offsetX:v.offsetX+dx,offsetY:v.offsetY+dy}));lastPointerPos.current={x:e.clientX,y:e.clientY};
  };
  const endPointer=(e:React.PointerEvent<HTMLCanvasElement>,cancel=false)=>{
    const gesture=pointerGesture.current;pointerGesture.current=null;isDraggingRef.current=false;
    try{e.currentTarget.releasePointerCapture(e.pointerId);}catch{/* optional capture */}
    if(cancel||!gesture||gesture.id!==e.pointerId||!gesture.select||gesture.dragged||!onSelectPoint)return;
    const rect=e.currentTarget.getBoundingClientRect();if(!(rect.width>0&&rect.height>0))return;
    const v=viewRef.current,x=local.bounds.x+((e.clientX-rect.left)*width/rect.width-v.offsetX)/v.scale,
      y=local.bounds.y+((e.clientY-rect.top)*height/rect.height-v.offsetY)/v.scale;
    if([x,y].every(Number.isFinite)&&x>=local.bounds.x&&y>=local.bounds.y&&x<=local.bounds.x+local.bounds.width&&y<=local.bounds.y+local.bounds.height)onSelectPoint(x,y);
  };
  const handlePointerUp=(e:React.PointerEvent<HTMLCanvasElement>)=>endPointer(e);

  // Wheel zoom with auto-ascent on the floor threshold (RegionMapView grammar)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if(pointerGesture.current)pointerGesture.current.select=false;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const zoomFactor = 1.15;
      const isZoomIn = e.deltaY < 0;
      const currentView = viewRef.current;
      const nextScale = isZoomIn
        ? currentView.scale * zoomFactor
        : currentView.scale / zoomFactor;

      const floorThreshold = initialScaleRef.current * 0.85;
      if (!isZoomIn && nextScale < floorThreshold) {
        onAscend();
        return;
      }

      // Ceiling: ~4 px per FOOT (≈20 px per 5-ft cell) — plenty for
      // inspecting individual cells without runaway blit sizes.
      const boundedScale = Math.min(Math.max(floorThreshold * 0.99, nextScale), 4);
      const scaleRatio = boundedScale / currentView.scale;

      setView({
        scale: boundedScale,
        offsetX: mx - (mx - currentView.offsetX) * scaleRatio,
        offsetY: my - (my - currentView.offsetY) * scaleRatio,
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [onAscend]);

  // Render: cached native-res terrain blit + live feature glyphs
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // (Re)build the terrain cache once per artifact (+ biome tint)
    if (
      !terrainCacheRef.current ||
      // Rounded Local paths can alias fractional frames, and a revised
      // artifact can carry different terrain under the same path. Keep the
      // cache tied to the immutable delivered source, not its name alone.
      terrainCacheRef.current.artifact !== local ||
      terrainCacheRef.current.biomeColor !== biomeColor ||
      terrainCacheRef.current.townSurface !== townSurface ||
      terrainCacheRef.current.geography !== geography
    ) {
      const stage = document.createElement("canvas");
      stage.width = local.terrain.widthCells;
      stage.height = local.terrain.heightCells;
      const stageCtx = stage.getContext("2d");
      if (stageCtx) {
        stageCtx.putImageData(geography?rasterizeLocalAtlasTerrain(local,geography):rasterizeLocalTerrain(local, biomeColor, townSurface), 0, 0);
        terrainCacheRef.current = { artifact: local, biomeColor, townSurface, geography, canvas: stage };
      }
    }

    ctx.fillStyle = "#0c1824";
    ctx.fillRect(0, 0, width, height);

    const cache = terrainCacheRef.current;
    if (cache) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        cache.canvas,
        0, 0, cache.canvas.width, cache.canvas.height,
        view.offsetX, view.offsetY,
        local.bounds.width * view.scale, local.bounds.height * view.scale
      );
    }

    if(geography)drawLocalGeographicAreas(ctx,local,geography,view);
    // Features draw at view scale so glyphs stay crisp when zoomed
    drawLocalFeatures(ctx, local, {
      scale: view.scale,
      offsetX: view.offsetX,
      offsetY: view.offsetY,
    }, townSurface, townPlans,{atlasStyle:!!geography});
    // Gate labels match entry choices and identify actual passages, rather than
    // turning an arbitrary street endpoint into a presumed opening in the wall.
    for (const [index, [x, y]] of ((townPlans ?? (local.townPlan ? [local.townPlan] : [])).flatMap(plan=>plan.gates ?? [])).entries()) {
      const px = view.offsetX + (x - local.bounds.x) * view.scale;
      const py = view.offsetY + (y - local.bounds.y) * view.scale;
      ctx.fillStyle = '#fef3c7';
      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 2;
      ctx.fillRect(px - 4, py - 4, 8, 8);
      ctx.strokeRect(px - 4, py - 4, 8, 8);
      ctx.font = 'bold 12px sans-serif';
      ctx.strokeText(`Gate ${index + 1}`, px + 7, py - 7);
      ctx.fillText(`Gate ${index + 1}`, px + 7, py - 7);
    }
    // Persistent discoveries share the same absolute-feet coordinate space as
    // Local features, so the overlay lands on the precise ground source.
    drawOverlay(ctx, markers, {
      scale: view.scale,
      offsetX: view.offsetX,
      offsetY: view.offsetY,
    }, local.bounds);
  }, [local, view, width, height, biomeColor, markers, townSurface, townPlans, geography]);

  const zoomAtCenter = (zoomIn: boolean) => {
    const cx = width / 2;
    const cy = height / 2;
    const zoomFactor = 1.25;
    const currentView = view;
    const nextScale = zoomIn ? currentView.scale * zoomFactor : currentView.scale / zoomFactor;

    const floorThreshold = initialScaleRef.current * 0.85;
    if (!zoomIn && nextScale < floorThreshold) {
      onAscend();
      return;
    }

    const boundedScale = Math.min(Math.max(floorThreshold * 0.99, nextScale), 4);
    const scaleRatio = boundedScale / currentView.scale;
    setView({
      scale: boundedScale,
      offsetX: cx - (cx - currentView.offsetX) * scaleRatio,
      offsetY: cy - (cy - currentView.offsetY) * scaleRatio,
    });
  };

  return (
    <div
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
        onPointerLeave={()=>setHoverPoint(null)}
        onPointerCancel={e=>endPointer(e,true)}
        data-testid="local-survey-surface"
        aria-label={onSelectPoint ? "Local survey: select a destination" : "Local survey map"}
        className="cursor-grab active:cursor-grabbing block"
      />

      {/* Info chip — L2 identity */}
      <SurveyBoundary boundary={parentCellBoundary} bounds={local.bounds} view={view} width={width} height={height}/>
      {!onSelectPoint && <div className={localMapInfoChipClassName+(width<640?' !top-48':'')}>
        {local.townPlan && (
          <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-bold text-amber-100">
              {townIdentity?.name ?? `Town ${local.townPlan.burgId}`}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-amber-400/80">
              {townIdentity
                ? `${townIdentity.sourceKind} #${townIdentity.sourceId}`
                : `burg #${local.townPlan.burgId}`}
            </span>
          </div>
        )}
        <div className="text-xs text-gray-400">
          Local Area: <span className="text-white font-bold">{Math.round(local.bounds.width).toLocaleString()} × {Math.round(local.bounds.height).toLocaleString()} ft</span>
        </div>
        <div className="text-[10px] text-gray-400 mt-0.5">
          {geography?`Finer terrain areas · ${geography.contourIntervalFt} ft contours`:`Grid: ${local.terrain.widthCells}×${local.terrain.heightCells} @ 5 ft | Features: ${local.features.length}`}
        </div>
        {townIdentity && (
          <div className="mt-1 text-[10px] capitalize text-sky-200/80">
            Biome #{townIdentity.biomeId} / {townRelationships.join(' / ')}
          </div>
        )}
        {parentCellBoundary && <div className="mt-1 text-[10px] text-amber-100">Dashed line: world-cell boundary; terrain beyond is context.</div>}
      </div>}

      {geography&&!onSelectPoint&&<div className="absolute bottom-44 left-4 right-20 z-10 max-w-64 rounded-lg border border-slate-700 bg-slate-950/90 p-3 text-xs text-slate-200 pointer-events-none sm:bottom-auto sm:left-auto sm:right-4 sm:top-20" data-testid="local-geography-detail">
        <div className="font-semibold capitalize text-amber-100">{inspected?.site?(inspected.site.role??inspected.site.kind).replaceAll('_',' '):inspected?.displayMaterial??'Local geography'}</div>
        {inspected?.site?.storeys!=null&&<div className="mt-1">{inspected.site.storeys} {inspected.site.storeys===1?'floor':'floors'} · mapped building footprint</div>}
        {inspected?.site?.widthFt!=null&&<div className="mt-1">Street width: {inspected.site.widthFt.toLocaleString()} ft</div>}
        <div className="mt-1">{inspected?`Terrain: ${elevationDescription}`:'Hover to inspect terrain and mapped objects.'}</div>
        {!!inspected?.area?.landscapes?.length&&<div className="mt-1 text-emerald-100">{inspected.area.landscapes.map(place=>place.name).join(' · ')}</div>}
        {inspected?.area?.terrainSetting&&<div className="mt-1">Surrounding country: {inspected.area.terrainSetting.heightClass}<span className="hidden sm:inline">{inspected.area.terrainSetting.landforms.length>0?` · ${inspected.area.terrainSetting.landforms.join(', ')}`:''}</span></div>}
        {inspected?.area?.elevationRangeFt&&<div className="mt-1">Relief in this visible area: {Math.round(inspected.area.elevationRangeFt.max-inspected.area.elevationRangeFt.min).toLocaleString()} ft</div>}
        {inspected?.area&&<><div className="mt-1 text-slate-400">{inspected.area.biomeName} · world cell {inspected.area.parentWorldCellId}</div>
          <div className="mt-1">{inspected.area.featureCounts.tree??0} trees · {inspected.area.featureCounts.boulder??0} boulders in this visible area</div>
          {inspected.area.partial&&<div className="mt-1 text-[10px] text-slate-400">Area continues outside this view.</div>}</>}
        <div className="mt-2 hidden text-[10px] text-slate-400 sm:block">Contours: {geography.contourIntervalFt} ft land-height steps. Areas refine the regional atlas. Inspecting never commits a walk.</div>
      </div>}
      {!onSelectPoint && width>=640 && <div className="absolute bottom-4 left-4 z-10 bg-gray-900/80 backdrop-blur-md px-3 py-1.5 rounded-lg border border-gray-800 text-[10px] text-gray-400 font-mono select-none">
        Press <span className="text-indigo-400 font-bold bg-gray-950 px-1 py-0.5 rounded border border-gray-800">ESC</span> or zoom out past floor to ascend
      </div>}

      {!onSelectPoint && onEnterGround && (
        <GroundActions className={`absolute z-20 rounded-xl border border-amber-400/30 bg-gray-950/90 p-2 shadow-xl backdrop-blur ${width<640?'bottom-28 left-2 right-24':'bottom-20 left-4 max-w-[70%]'}`}>
          {width<640&&<summary className={BTN_FOCUS_VISIBLE+' min-h-11 cursor-pointer rounded px-2 py-3 text-xs font-semibold text-amber-100'}>{reviewGroundTravel?'Review walk destinations':'Ground previews'}</summary>}
          <div className="flex flex-wrap gap-2">
          {groundFocusesForLocal(local).map((focus) => (
            <button
              key={`${focus.kind}:${String(focus.id)}:${focus.xFt}:${focus.yFt}`}
              type="button"
              onClick={() => onEnterGround(focus)}
              aria-label={reviewGroundTravel ? `Review walk to ${focus.label}` : `Enter ${focus.label} on Ground`}
              className={`${BTN_FOCUS_VISIBLE} flex min-h-11 items-center gap-2 rounded-lg border border-amber-300/40 bg-amber-950/80 px-3 text-xs font-semibold text-amber-100 hover:bg-amber-900`}
            >
              <Footprints size={16} />
              <span className="flex flex-col items-start leading-tight">
                <span>{reviewGroundTravel ? 'Review walk' : 'Enter Ground'}</span>
                <span className="text-[10px] font-normal text-amber-200/80">{focus.label}</span>
              </span>
            </button>
          ))}
          </div>
        </GroundActions>
      )}

      {/* Orientation belongs to the inspected map, not the camera heading. */}
      <div data-testid="local-map-wayfinding" className={`pointer-events-none absolute z-10 rounded-lg border border-gray-700 bg-gray-950/90 px-3 py-2 text-xs text-gray-100 shadow-lg ${onSelectPoint ? (width<480?'top-36 left-2':'top-20 left-2') : "bottom-6 left-1/2 -translate-x-1/2"}`}>
        <div className="mb-2 text-center font-semibold">↑ N · North is up</div>
        <div data-testid="local-map-scale" aria-label={`Map distance: ${scaleFeet.toLocaleString()} feet`} style={{ width: scalePixels }}>
          <div className="h-2 border-x border-b border-gray-100" />
          <div className="mt-1 flex justify-between gap-4 font-mono text-[10px]"><span>0</span><span>{scaleFeet.toLocaleString()} ft</span></div>
        </div>
      </div>

      {/* Zoom controls. Keep icon-only map controls at the shared 44px target
          size so cramped panes remain usable without changing map behavior. */}
      <div className={`absolute right-4 z-10 flex gap-2 bg-gray-900/80 backdrop-blur-md p-1.5 rounded-lg border border-gray-800 shadow-lg ${onSelectPoint ? (width<480?'top-20 flex-row':'top-2 flex-row') : "bottom-4 flex-col"}`}>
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
          title="Recenter / Fit Map"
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

export default React.memo(LocalMapView);
