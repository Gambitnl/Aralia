/** Gives live building meshes one physical examination route through the game. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 18:25:15
 * Dependents: components/World3D/BuildingDoor.tsx, components/World3D/GroundAgents.tsx, components/World3D/InteriorLights.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/NearbyBuildingDoor.tsx, components/World3D/NearbyFurnishing.tsx, components/World3D/World3DScene.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { createContext, createElement, useLayoutEffect, useMemo, useRef, type ContextType, type PropsWithChildren } from 'react';
import type { SceneOrigin } from '../../systems/world3d/sceneOrigin';
import type { FurnishingPick } from './groundFurnishingInteraction';
import type { ReadResidentPick } from './groundResidentInteraction';
import type { GroundDoorStore } from './groundDoorStore';
import type { GroundWorld } from '../../systems/worldforge/bridge/groundChunkLoader';

export const GroundFurnishingContext = createContext<{
  origin: SceneOrigin;
  onSelect?: (pick: FurnishingPick) => void;
  /** Transient focus from the already-reached list; it grants no interaction. */
  focusedFurnishingId?: string | null;
  /** Door picks reuse the same physical part receipt and actual-body gate. */
  onDoor?: (pick: FurnishingPick) => void;
  /** Developer review of a reached entrance; does not open it or grant access. */
  onReviewEntrance?: (pick: FurnishingPick) => void;
  /** A named resident's current body and canonical household identity. */
  onResident?: (read: ReadResidentPick) => void;
  /** Mounted bodies lend their existing live picker to reached counters.
   * Registration grants no meeting, service, stock or movement. */
  registerResident?: (read: ReadResidentPick, ground: GroundWorld | null) => () => void;
  /** Live open doors and resident door users (GG-580). A store, not a value:
   * a door change must not make a new context value, because every building
   * reads this context. Leaves subscribe to their own key. */
  doors?: GroundDoorStore;
  /** Goods trips reuse the mounted resident body and shared walking owner. */
  marketLife?: import('./useResidentMarketLife').ResidentMarketLife;
  /** Read-only source fingerprint and UTC game clock from the existing live
   * source/save owner. Absence admits no new source-bound street journey. */
  residentLife?: {readObservation:()=>import('@/systems/worldforge/bridge/groundAgentMotion').ResidentStreetObservation|null;
    /** One existing cooperative route allowance for both drawing models. */
    planningBudget?:import('./residentInteriorMotion').ResidentPlanningFrameBudget;
    /** Qualified room policy for the existing street planner. A missing hook
     * grants no detour through private or unresolved building interiors. */
    readStreetAccess?:(burgId:number,memberId:string)=>ReturnType<typeof import('./residentStreetAccess').createResidentStreetAccess>};
} | null>(null);

/** Optional measured candidate for clock-driven building redraws. Only callback
 * identity is stabilized. A click still runs the owner's latest committed
 * handler, with its original current-body, state and permission checks.
 * Updating the ref in layout keeps suspended/abandoned renders from publishing
 * handlers. Callback availability and every non-action context field still
 * invalidate consumers when their real meaning changes. */
export function StableGroundFurnishingProvider({value,children}:PropsWithChildren<{value:NonNullable<ContextType<typeof GroundFurnishingContext>>}>) {
  const committed=useRef(value);
  useLayoutEffect(()=>{committed.current=value;},[value]);
  const hasSelect=!!value.onSelect,hasDoor=!!value.onDoor,hasReview=!!value.onReviewEntrance,hasResident=!!value.onResident;
  const onSelect=useMemo(()=>hasSelect ? (pick:FurnishingPick)=>committed.current.onSelect?.(pick) : undefined,[hasSelect]);
  const onDoor=useMemo(()=>hasDoor ? (pick:FurnishingPick)=>committed.current.onDoor?.(pick) : undefined,[hasDoor]);
  const onReviewEntrance=useMemo(()=>hasReview ? (pick:FurnishingPick)=>committed.current.onReviewEntrance?.(pick) : undefined,[hasReview]);
  const onResident=useMemo(()=>hasResident ? (read:ReadResidentPick)=>committed.current.onResident?.(read) : undefined,[hasResident]);
  // Keep this list aligned with the context's non-action fields. Source,
  // presence, focus and subscription ownership must never be cached away.
  const stableValue=useMemo(()=>({...value,onSelect,onDoor,onReviewEntrance,onResident}),[
    value.origin,value.focusedFurnishingId,value.registerResident,value.doors,value.marketLife,value.residentLife,
    onSelect,onDoor,onReviewEntrance,onResident,
  ]);
  return createElement(GroundFurnishingContext.Provider,{value:stableValue},children);
}
