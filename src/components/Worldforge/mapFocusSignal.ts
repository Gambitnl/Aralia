/**
 * @file mapFocusSignal.ts
 * One-shot, cross-tree signal: "the next time the world-map (MapPane →
 * AtlasSvgView) opens, center it on the player's cell instead of the default
 * fit-to-world view."
 *
 * Why a module singleton rather than game state: the request is transient UI
 * intent with no place in the persisted save, and the map modal MOUNTS FRESH
 * each time it opens (GameModals renders it conditionally), so a
 * consume-on-mount flag is sufficient and avoids threading a nonce through
 * App → GameModals → MapPane → AtlasSvgView (and the factory/reducer churn that
 * a new GameState field would require). ES module singletons are shared across
 * the bundle, so the 3D HUD (which sets it) and AtlasSvgView (which consumes it)
 * see the same flag even though they live in different lazy chunks.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 05:24:53
 * Dependents: components/ActionPane/index.tsx, components/MapPane.tsx, components/World3D/World3DWrapper.tsx, components/Worldforge/AtlasDemo.tsx, components/Worldforge/AtlasSvgView.tsx, components/layout/GameModals.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {LocaleMapSource} from '../../systems/world3d/localeMapSource';
import type {MapViewportMemory} from './mapViewportMemory';

/** A current-ground inspector shares the already-built Local with the paused
 * World Map owner. The callback only queues a confirmed walk in its originating
 * live session; consuming this UI request never calls it or adopts a position.
 * Nothing here belongs in a save. The walking owner rejects stale sessions. */
export interface GroundLocaleMapRequest {
  worldSeed:number;
  cellId:number;
  source:LocaleMapSource;
  viewMemory?:MapViewportMemory<{scale:number;offsetX:number;offsetY:number}>;
  requestWalk:(feetX:number,feetY:number)=>string|void;
  /** Restoring UI may rebind a fresh live session, but cannot override a newer
   * explicit map opening or fabricate the source named by this frame key. */
  restoration?:{frameKey:string};
}
let pendingGroundLocale:GroundLocaleMapRequest|null=null;
const groundLocaleEvent='aralia:ground-locale-map-request';

/** Open an existing cartographer survey from an explicitly selected map area.
 * This is a camera/inspection request, never an arrival or ground-entry receipt. */
export interface TerrainSurveyRequest {
  worldSeed:number;
  cellId:number;
  sourceBurgId?:number;
}
const terrainSurveyEvent='aralia:terrain-survey-request';
let pendingTerrainSurvey:TerrainSurveyRequest|null=null;

export function requestTerrainSurvey(request:TerrainSurveyRequest):void {
  pendingTerrainSurvey=request;
  // The cartographer may already be mounted behind another map. Notify it
  // through the same transient UI intent, without changing saved geography.
  if(typeof window!=='undefined')window.dispatchEvent(new Event(terrainSurveyEvent));
}

export function consumeTerrainSurvey():TerrainSurveyRequest|null {
  const request=pendingTerrainSurvey;pendingTerrainSurvey=null;return request;
}

export function subscribeTerrainSurvey(listener:()=>void):()=>void {
  if(typeof window==='undefined')return ()=>{};
  window.addEventListener(terrainSurveyEvent,listener);
  return ()=>window.removeEventListener(terrainSurveyEvent,listener);
}

/** The latest explicit opening intent wins over an unconsumed town/camera hint. */
export function requestMapDrillToGroundLocale(request:GroundLocaleMapRequest):void {
  if(request.restoration&&pendingExplicitMapOpening()!==null)return;
  pendingGroundLocale=request;
  pendingCenterOnPlayer=false;pendingDrillToPlayerTown=false;pendingDrillBurgId=null;
  // After full reload the saved map can mount before ground finishes loading.
  // Notify that existing map when its fresh source becomes available too.
  if(typeof window!=='undefined')window.dispatchEvent(new Event(groundLocaleEvent));
}

export function consumeMapDrillToGroundLocale():GroundLocaleMapRequest|null {
  const request=pendingGroundLocale;pendingGroundLocale=null;return request;
}

export function subscribeGroundLocaleMap(listener:()=>void):()=>void {
  if(typeof window==='undefined')return ()=>{};
  window.addEventListener(groundLocaleEvent,listener);
  return ()=>window.removeEventListener(groundLocaleEvent,listener);
}

/** Read intent without consuming it. Automatic reader restoration yields to
 * explicit player navigation; a newer restored session can replace an older
 * restored capability whose ground owner has since gone away. */
export function pendingExplicitMapOpening():'reader'|'town'|'center'|'terrain'|null {
  if(pendingGroundLocale&&!pendingGroundLocale.restoration)return 'reader';
  if(pendingDrillToPlayerTown)return 'town';
  if(pendingCenterOnPlayer)return 'center';
  if(pendingTerrainSurvey)return 'terrain';
  return null;
}

let pendingCenterOnPlayer = false;

/** Ask the next map open to center on the player's cell. */
export function requestMapCenterOnPlayer(): void {
  pendingGroundLocale = null;
  pendingCenterOnPlayer = true;
}

/** Read-and-clear the request. Returns true at most once per request. */
export function consumeMapCenterOnPlayer(): boolean {
  const wanted = pendingCenterOnPlayer;
  pendingCenterOnPlayer = false;
  return wanted;
}

let pendingDrillToPlayerTown = false;
let pendingDrillBurgId: number | null = null;

/**
 * Ask the next map open to drill straight to a town plan (World ▸ Region ▸
 * Town), rather than the default fit-to-world atlas. Same one-shot
 * module-singleton rationale as {@link requestMapCenterOnPlayer}: the 3D HUD
 * sets it, MapPane consumes it on its fresh mount.
 *
 * `burgId` is the FMG burg the player's 3D world is showing — the town to drill
 * to. It must be passed explicitly because the player often stands in an atlas
 * cell ADJACENT to the town's own cell (the ground-world window spans several
 * cells), so the town can't be re-derived from the player's cell alone.
 */
export function requestMapDrillToPlayerTown(burgId: number | null = null): void {
  pendingGroundLocale = null;
  pendingDrillToPlayerTown = true;
  pendingDrillBurgId = burgId;
}

/** Read-and-clear the drill-to-town request. `wanted` is true at most once per request. */
export function consumeMapDrillToPlayerTown(): { wanted: boolean; burgId: number | null } {
  const wanted = pendingDrillToPlayerTown;
  const burgId = pendingDrillBurgId;
  pendingDrillToPlayerTown = false;
  pendingDrillBurgId = null;
  return { wanted, burgId };
}
