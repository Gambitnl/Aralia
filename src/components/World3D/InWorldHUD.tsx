/**
 * @file src/components/World3D/InWorldHUD.tsx
 * HUD container that overlays the 3D canvas without blocking R3F interaction.
 *
 * Mounts as a sibling of World3DScene inside World3DWrapper.
 * Only drawn control groups capture input; blank spacing keeps 3D interaction.
 *
 * Sub-components:
 * - HUDControlPanel: dropdown menu with "Open Map", "Exit to Menu"
 * - ViewModeToggle: switch between 3D/Atlas modes
 * - DebugHUD: dev-only technical readout (chunk count, FPS, coords, streamer
 *   stats) — hosted inside the "3D World View" title dropdown when dev mode is on.
 *   Its FPS comes from the shared performance session 'world3d', not a prop.
 * - Controls Hint: subtle bottom-center pill reminding players of WASD/hotkey controls
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 21:37:21
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 13 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useState, useRef, useEffect } from 'react';
import HUDControlPanel from './HUDControlPanel';
import ViewModeToggle from './ViewModeToggle';
import DebugHUD from './DebugHUD';
import type {ReadResidentMovementEvidence} from './residentMovementEvidence';
import World3DMinimap from './World3DMinimap';
import {compassPointForBearing} from './cameraHeading';
import { releaseCamera, useCameraHold } from './cameraHold';
import type { WorldData } from '../../services/worldSim/types';
import type { PlayerWorldPosition } from '../../types';
import type { WorldGenDiagnostics } from '../../types/world';
import type { CanonicalTownIdentity } from '../../systems/worldforge/artifacts';
import type { GroundFocus } from '../../systems/worldforge/leaf3d/atlasGroundDrilldown';
// GG-378: HUD buttons keep their inline glass style and get the shared keyboard focus ring.
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

interface InWorldHUDProps {
  /** Passed to the existing dev disclosure, never sampled by this container. */
  readResidentMovementEvidence?: ReadResidentMovementEvidence;
  /** Whether dev mode is enabled (controls DebugHUD visibility). */
  isDevModeEnabled: boolean;
  /** World source for the in-3D minimap (null hides it). */
  worldData?: WorldData | null;
  /** World generation provenance (primary vs fallback) for the DebugHUD. */
  worldGen?: WorldGenDiagnostics | null;
  /** Current chunk count loaded (for DebugHUD). */
  chunkCount?: number;
  /** Player world position (for DebugHUD and minimap). */
  playerPos?: PlayerWorldPosition | null;
  /** Rounded camera bearing from the ground scene; unavailable views hide it. */
  cameraBearingDegrees?: number | null;
  /** Streamer stats (for DebugHUD). */
  streamerStats?: {
    chunksLoaded: number;
    chunksUnloaded: number;
    pendingRequests: number;
  };
  /** Callback when "Open Map" is clicked — returns to atlas mode. */
  onOpenMap: () => void;
  /** Callback when "Exit to Menu" is clicked — returns to main menu. */
  onExitToMenu: () => void;
  /** Whether the walking-scale Locale map can be shown from Controls. */
  isLocaleMapAvailable?: boolean;
  /** Whether the Locale map is currently visible. */
  isLocaleMapOpen?: boolean;
  /** Toggle the Locale map without changing 3D mode or player position. */
  onToggleLocaleMap?: () => void;
  /** Open the dev-only Agent sim inspector from Controls. */
  onOpenAgentSim?: () => void;
  /** Open the dev-only Town history inspector from Controls. */
  onOpenTownHistory?: () => void;
  /** Whether we are currently in Ground/Village mode (vs Continent mode). */
  isGroundMode?: boolean;
  /** Callback to toggle between Ground and Continent views. */
  onToggleGroundMode?: () => void;
  /**
   * Pull the camera up to an overhead "Town Cell" framing of the whole town,
   * staying in 3D. Only provided in ground mode (otherwise the button hides).
   */
  onFrameTownCell?: () => void;
  /** Return the camera to current footing without moving the player. */
  onFramePlayer?: () => void;
  /**
   * Open the 2D Voronoi world map (modal over the 3D view) centered on the
   * player's town cell. Only provided in ground mode (otherwise hides).
   */
  onOpenCellMap?: () => void;
  /**
   * Open the 2D world map (modal over the 3D view) drilled straight to the
   * player's town PLAN — the detailed building/ward map of the town the player
   * is standing in. Only provided in ground mode (otherwise hides).
   */
  onOpenTownPlan?: () => void;
  /** Existing one-hour rest without abandoning the current ground position. */
  onShortRest?: () => void;
  /** Existing overnight recovery flow at the accepted ground position. */
  onLongRest?: () => void;
  /** Optional tool dock; kept in the same layout so it cannot cover navigation. */
  developerTools?: React.ReactNode;
  /** Retained Local entry focus; walking does not update it to current feet. */
  groundFocus?: GroundFocus | null;
  /** Atlas burg identity copied through Region and Local without renaming. */
  groundTownIdentity?: CanonicalTownIdentity | null;
}

/**
 * Top-left title pill. With dev mode off it is the plain "3D World View" label.
 * With dev mode on it becomes a disclosure button (same interaction pattern as
 * the Controls dropdown) whose panel hosts the DebugHUD technical readout —
 * the debug overlay no longer floats permanently over the scene.
 */
const WorldViewTitle: React.FC<{
  isDevModeEnabled: boolean;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}> = ({ isDevModeEnabled, title, subtitle, children }) => {
  const [isOpen, setIsOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  const pillStyle: React.CSSProperties = {
    fontSize: '14px',
    fontWeight: 600,
    color: '#ffffff',
    backgroundColor: 'rgba(15, 23, 33, 0.66)',
    padding: '4px 10px',
    borderRadius: '6px',
    textShadow: '0 1px 2px rgba(0, 0, 0, 0.9)',
    fontFamily: 'Outfit, sans-serif',
  };

  const titleContent = (
    <span
      data-testid="hud-ground-place"
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}
    >
      <span>{title}</span>
      {subtitle ? (
        <span style={{ fontSize: '10px', fontWeight: 500, color: '#cbd5e1' }}>
          {subtitle}
        </span>
      ) : null}
    </span>
  );

  if (!isDevModeEnabled) {
    return <div style={pillStyle}>{titleContent}</div>;
  }

  return (
    <div ref={panelRef} style={{ position: 'relative' }}>
      <button className={BTN_FOCUS_VISIBLE}
        type="button"
        data-testid="hud-world-view-info"
        onClick={() => setIsOpen(!isOpen)}
        title="Technical details (dev mode)"
        style={{
          ...pillStyle,
          border: '1px solid var(--border-color, #3a4a5a)',
          cursor: 'pointer',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {titleContent}
          <span aria-hidden="true">{isOpen ? '▲' : '▼'}</span>
        </span>
      </button>
      {isOpen && (
        <div
          data-testid="hud-world-view-info-panel"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            marginTop: '4px',
            zIndex: 1000,
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
};

const InWorldHUD: React.FC<InWorldHUDProps> = ({
  isDevModeEnabled,
  readResidentMovementEvidence,
  worldData,
  worldGen,
  chunkCount,
  playerPos,
  cameraBearingDegrees,
  streamerStats,
  onOpenMap,
  onExitToMenu,
  isLocaleMapAvailable,
  isLocaleMapOpen,
  onToggleLocaleMap,
  onOpenAgentSim,
  onOpenTownHistory,
  isGroundMode = false,
  onToggleGroundMode,
  onFrameTownCell,
  onFramePlayer,
  onOpenCellMap,
  onOpenTownPlan,
  onShortRest,
  onLongRest,
  developerTools,
  groundFocus,
  groundTownIdentity,
}) => {
  const cameraHold = useCameraHold();
  const groundRelationship = groundTownIdentity
    ? [
        groundTownIdentity.settlementType,
        groundTownIdentity.hasRoadAccess ? 'road-linked' : null,
        groundTownIdentity.hasRiverAccess ? 'river-linked' : null,
        groundTownIdentity.isCoastal ? 'coastal' : null,
      ].filter((label): label is string => label !== null).join(' / ')
    : null;
  const groundSubtitle = groundFocus
    ? groundTownIdentity
      ? `Ground / ${groundRelationship} / biome #${groundTownIdentity.biomeId} / ${groundTownIdentity.sourceKind} #${groundTownIdentity.sourceId}`
      : `Ground / ${groundFocus.kind} #${String(groundFocus.id)}`
    : undefined;

  return (
    <div
      data-testid="world-3d-hud"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 10,
        pointerEvents: 'none',
      }}
    >
      {/* Fenna's nameplate can overlap this row in a close interior view.
          Only the drawn title/control groups own input; empty spacing yields
          to the scene without changing the controls or resident reach rules. */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '8px 56px 8px 12px',
          position: 'relative',
          zIndex: 30,
          pointerEvents: 'none',
        }}
      >
        <div style={{ pointerEvents: 'auto' }}>
          <WorldViewTitle
            isDevModeEnabled={isDevModeEnabled}
            // Preserve the source name while making its role explicit: this is
            // the entry anchor, not a live claim that the player is still there.
            title={groundFocus ? `Entry: ${groundFocus.label}` : '3D World View'}
            subtitle={groundSubtitle}
          >
            <DebugHUD
              readResidentMovementEvidence={readResidentMovementEvidence}
              chunkCount={chunkCount ?? 0}
              playerPos={playerPos ?? null}
              streamerStats={streamerStats}
              worldGen={worldGen}
            />
          </WorldViewTitle>
        </div>
        <div style={{ pointerEvents: 'auto' }}>
          <HUDControlPanel
            onOpenMap={onOpenMap}
            onExitToMenu={onExitToMenu}
            isLocaleMapAvailable={isLocaleMapAvailable}
            isLocaleMapOpen={isLocaleMapOpen}
            onToggleLocaleMap={onToggleLocaleMap}
            isDevModeEnabled={isDevModeEnabled}
            onOpenAgentSim={onOpenAgentSim}
            onOpenTownHistory={onOpenTownHistory}
          />
        </div>
      </div>

      {/* The inspector and navigation share a wrapping row rather than
          competing absolute overlays. Keep the scene interactive in the gaps. */}
      <div data-testid="hud-top-dock" style={{
        position: 'absolute', top: '52px', left: '12px', right: '12px',
        display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '8px',
        pointerEvents: 'none',
      }}>
        <div
          role="group"
          aria-label="World view and rest controls"
          style={{
          flex: '1 1 min(100%, 26rem)',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'flex-end',
          gap: '8px',
          alignItems: 'center',
          pointerEvents: 'auto',
        }}
      >
        {isGroundMode && onFrameTownCell && (
          <button className={BTN_FOCUS_VISIBLE}
            type="button"
            data-testid="hud-frame-town-cell"
            onClick={onFrameTownCell}
            title="Zoom out to the town cell — overhead view of the whole town, stays in 3D"
            style={{
              padding: '6px 12px',
              fontSize: '12px',
              fontFamily: 'Outfit, sans-serif',
              fontWeight: 600,
              color: 'var(--text-primary, #e8e8e8)',
              backgroundColor: 'var(--bg-surface-alt, #1e2e3e)',
              border: '1px solid var(--border-color, #3a4a5a)',
              borderRadius: '4px',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
              transition: 'all 0.2s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-active, #3a5a7a)';
              e.currentTarget.style.borderColor = 'var(--text-secondary, #8a9aaa)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-alt, #1e2e3e)';
              e.currentTarget.style.borderColor = 'var(--border-color, #3a4a5a)';
            }}
          >
            ⤢ Town Cell
          </button>
        )}
        {isGroundMode && onFramePlayer && <button type="button" onClick={onFramePlayer} data-testid="hud-frame-player"
          className={`${BTN_FOCUS_VISIBLE} rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 shadow-lg hover:bg-slate-700`}
          title="Bring the camera back to your current position without moving you">To Player</button>}
        {isGroundMode && onOpenCellMap && (
          <button className={BTN_FOCUS_VISIBLE}
            type="button"
            data-testid="hud-open-cell-map"
            onClick={onOpenCellMap}
            title="Open the 2D world map centered on this town's cell — overlays the 3D view"
            style={{
              padding: '6px 12px',
              fontSize: '12px',
              fontFamily: 'Outfit, sans-serif',
              fontWeight: 600,
              color: 'var(--text-primary, #e8e8e8)',
              backgroundColor: 'var(--bg-surface-alt, #1e2e3e)',
              border: '1px solid var(--border-color, #3a4a5a)',
              borderRadius: '4px',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
              transition: 'all 0.2s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-active, #3a5a7a)';
              e.currentTarget.style.borderColor = 'var(--text-secondary, #8a9aaa)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-alt, #1e2e3e)';
              e.currentTarget.style.borderColor = 'var(--border-color, #3a4a5a)';
            }}
          >
            🗺 Cell Map
          </button>
        )}
        {isGroundMode && onOpenTownPlan && (
          <button className={BTN_FOCUS_VISIBLE}
            type="button"
            data-testid="hud-open-town-plan"
            onClick={onOpenTownPlan}
            title="Open the detailed town plan — the building/ward map of the town you're standing in (overlays the 3D view)"
            style={{
              padding: '6px 12px',
              fontSize: '12px',
              fontFamily: 'Outfit, sans-serif',
              fontWeight: 600,
              color: 'var(--text-primary, #e8e8e8)',
              backgroundColor: 'var(--bg-surface-alt, #1e2e3e)',
              border: '1px solid var(--border-color, #3a4a5a)',
              borderRadius: '4px',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
              transition: 'all 0.2s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-active, #3a5a7a)';
              e.currentTarget.style.borderColor = 'var(--text-secondary, #8a9aaa)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-alt, #1e2e3e)';
              e.currentTarget.style.borderColor = 'var(--border-color, #3a4a5a)';
            }}
          >
            🏘 Town Plan
          </button>
        )}
        {onToggleGroundMode && (
          <button className={BTN_FOCUS_VISIBLE}
            type="button"
            data-testid="hud-toggle-ground-mode"
            // Cell-native play has no continent streamer to ascend into.
            // Reuse its real map modal; legacy two-scale callers keep theirs.
            onClick={isGroundMode && onOpenCellMap && !worldData ? onOpenCellMap : onToggleGroundMode}
            title={
              isGroundMode && onOpenCellMap && !worldData
                ? 'Open the world map at your location without moving your character'
                : isGroundMode
                ? 'Zoom out to the continent view — stays in 3D'
                : 'Zoom in to the village on foot — stays in 3D'
            }
            style={{
              padding: '6px 12px',
              fontSize: '12px',
              fontFamily: 'Outfit, sans-serif',
              fontWeight: 600,
              color: 'var(--text-primary, #e8e8e8)',
              backgroundColor: 'var(--bg-surface-alt, #1e2e3e)',
              border: '1px solid var(--border-color, #3a4a5a)',
              borderRadius: '4px',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
              transition: 'all 0.2s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-active, #3a5a7a)';
              e.currentTarget.style.borderColor = 'var(--text-secondary, #8a9aaa)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-alt, #1e2e3e)';
              e.currentTarget.style.borderColor = 'var(--border-color, #3a4a5a)';
            }}
          >
            {isGroundMode && onOpenCellMap && !worldData ? 'World Map' : isGroundMode ? 'Ascend to Continent' : 'Enter Village'}
          </button>
        )}
        <ViewModeToggle onOpenMap={onOpenMap} />
        {isGroundMode && onShortRest && <button type="button" onClick={onShortRest} data-testid="hud-short-rest"
          className={`${BTN_FOCUS_VISIBLE} rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 shadow-lg hover:bg-slate-700`}
          title="Rest for an hour without leaving your location">Short Rest</button>}
        {isGroundMode && onLongRest && <button type="button" onClick={onLongRest} data-testid="hud-long-rest"
          className={`${BTN_FOCUS_VISIBLE} rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 shadow-lg hover:bg-slate-700`}
          title="Review an eight-hour rest and recovery before committing">Long Rest</button>}
        </div>
        {developerTools && <div style={{ order: -1, maxWidth: '100%', pointerEvents: 'auto' }}>{developerTools}</div>}
      </div>

      {/* THE CAMERA HOLD (2026-10-30, cameraHold.ts): a probe that holds the
          camera says so here, with who holds it and one press to give the
          camera back. Remy: "an indicator somewhere that the camera is locked". */}
      {cameraHold && (
        <div data-testid="hud-camera-hold" role="status"
          className="absolute bottom-28 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-500/80 bg-amber-950/90 px-3 py-1.5 text-xs font-semibold text-amber-100 shadow-lg sm:bottom-24"
          style={{pointerEvents:'auto'}} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
          <span aria-hidden="true">🔒</span>
          <span>Camera held by {cameraHold.note}. Your camera controls are off.</span>
          <button type="button" data-testid="hud-camera-release" onClick={() => releaseCamera()}
            className={`${BTN_FOCUS_VISIBLE} rounded-full border border-amber-400 bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-amber-950 hover:bg-amber-400`}
            title="Give the camera back to your controls">Release camera</button>
        </div>
      )}

      {/* Ground north is map north. This read-only view bearing stays separate
          from the retained entry label, the actual body and movement controls.
          Clicks on the badge stay in the HUD instead of selecting ground. */}
      {isGroundMode && typeof cameraBearingDegrees === 'number' && Number.isFinite(cameraBearingDegrees) && (
        <div data-testid="hud-compass" role="img"
          aria-label={`View direction: ${compassPointForBearing(cameraBearingDegrees)}, ${cameraBearingDegrees} degrees`}
          className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full border border-slate-600 bg-slate-950/90 px-3 py-1.5 text-xs font-medium text-sky-100 shadow-lg sm:bottom-14"
          style={{pointerEvents:'auto'}} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
          <span data-testid="hud-compass-north" aria-hidden="true" className="inline-block text-base leading-none"
            style={{transform:`rotate(${-cameraBearingDegrees}deg)`}}>↑</span>
          <span className="tabular-nums">View {compassPointForBearing(cameraBearingDegrees)} · {cameraBearingDegrees}°</span>
        </div>
      )}

      {/* Bottom Center: Exploration Controls Hint Bar */}
      <div
        data-testid="hud-controls-hint"
        className="hidden sm:flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-slate-950/85 border border-slate-700/60 shadow-xl backdrop-blur-sm text-xs font-medium text-slate-200"
        style={{
          position: 'absolute',
          bottom: '16px',
          left: '50%',
          transform: 'translateX(-50%)',
          pointerEvents: 'none',
          zIndex: 10,
        }}
      >
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">WASD</kbd>
          <span className="text-slate-300 text-[11px]">Move</span>
        </span>
        <span className="text-slate-600">·</span>
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">Shift</kbd>
          <span className="text-slate-300 text-[11px]">Sprint</span>
        </span>
        <span className="text-slate-600">·</span>
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">M</kbd>
          <span className="text-slate-300 text-[11px]">Map</span>
        </span>
        <span className="text-slate-600">·</span>
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">C</kbd>
          <span className="text-slate-300 text-[11px]">Character</span>
        </span>
        <span className="text-slate-600">·</span>
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">Q</kbd>
          <span className="text-slate-300 text-[11px]">Quests</span>
        </span>
        <span className="text-slate-600">·</span>
        <span className="flex items-center gap-1">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] border border-slate-700">Esc</kbd>
          <span className="text-slate-300 text-[11px]">Menu</span>
        </span>
      </div>

      {/* Bottom left: in-3D minimap (deferred Plan 4 UX) */}
      <div
        style={{
          position: 'absolute',
          bottom: '12px',
          left: '12px',
          pointerEvents: 'none',
        }}
      >
        <World3DMinimap worldData={worldData ?? null} playerWorldPos={playerPos ?? null} />
      </div>

    </div>
  );
};

export default InWorldHUD;
