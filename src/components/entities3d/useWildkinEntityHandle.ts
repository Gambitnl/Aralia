// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Provides `useWildkinEntityHandle`, a React hook that synchronously supplies
//   a procedural `fallbackHandle` on frame 0 and swaps in the async Wildkin M5
//   MetaHuman `EntityHandle` once the fitted GLB finishes loading.
//
// WHY IT EXISTS:
//   React Three Fiber components (`PlayerAvatar`, `Entity3D`, `OccupantFigure`,
//   `EntityModel`) expect an `EntityHandle` immediately at render time and clean
//   reference-counted disposal across React 18/19 StrictMode double-mounts.
//   Meanwhile creatures, beasts, `?wildkin=0` opt-outs, and mocked unit tests
//   must transparently stay on the procedural `fallbackHandle`.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `PlayerAvatar.tsx`, `Entity3D.tsx`, `OccupantFigure.tsx`, and
//              `EntityModel.tsx`.
//   Depends on: `wildkinGameBridge.ts` (`shouldUseWildkinForBlueprint`,
//               `assembleWildkinGameEntity`).
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import type * as THREE from 'three';
import type { EntityBlueprint } from '@/systems/entities3d/types';
import type { ClothEngine, EntityHandle } from '@/systems/entities3d/three/assembleEntity';
import {
  assembleWildkinGameEntity,
  shouldUseWildkinForBlueprint,
} from '@/systems/entities3d/character/wildkinGameBridge';
import { markLoadPhase } from '@/devtools/perf/loadFreezeTracker';

export interface UseWildkinEntityHandleOptions {
  blueprint: EntityBlueprint | null | undefined;
  fallbackHandle: EntityHandle | null;
  adaptMaterials?: (group: THREE.Group) => void;
  nearLod?: boolean;
  /** Set `false` to bypass Wildkin and force procedural `fallbackHandle` (e.g., wireframe/segment debug switches). */
  enabled?: boolean;
  /** Enables optional live MotionBricks neural locomotion when true (used only for the World3D player character). */
  enableMotionBricks?: boolean;
  /** Enables live NeDO simulated cape cloth for the hero avatar (keeps NPCs on fast skinned cloth). */
  enableLiveCloth?: boolean;
  /** Optional cloth solver override forwarded to Wildkin assembly. */
  clothEngine?: ClothEngine;
}

export interface UseWildkinEntityHandleResult {
  handle: EntityHandle | null;
  isWildkin: boolean;
  /** True while an eligible Wildkin GLB is loading and no Wildkin handle has resolved yet. */
  isWildkinLoading: boolean;
  wildkinId: string | null;
  classId: string | null;
}

/** Content signature for Wildkin-relevant blueprint fields so fresh parent object identities don't re-trigger GLB assembly. */
function wildkinBlueprintSignature(bp: EntityBlueprint | null | undefined): string {
  if (!bp) return '';
  const meta = bp.characterMeta;
  const equipped = meta?.equippedItems
    ? Object.entries(meta.equippedItems)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([slot, item]) => [slot, item?.id ?? null, item?.name ?? null])
    : null;
  return JSON.stringify({
    gait: bp.gait,
    frame: bp.frame,
    palette: bp.palette,
    parts: bp.parts.map((part) => [part.partId, part.anchor]),
    meta: meta
      ? {
          raceId: meta.raceId,
          classId: meta.classId,
          seed: meta.seed,
          sex: meta.sex,
          isCommoner: meta.isCommoner,
          appearance: meta.appearance,
          equipped,
        }
      : null,
  });
}

/**
 * Returns an active `EntityHandle` (procedural immediately, upgrading to the
 * styled Wildkin M5 MetaHuman model asynchronously when eligible, and keeping
 * the prior Wildkin visible until an updated equip/gear swap resolves).
 */
export function useWildkinEntityHandle({
  blueprint,
  fallbackHandle,
  adaptMaterials,
  nearLod = true,
  enabled = true,
  enableMotionBricks = false,
  enableLiveCloth = false,
  clothEngine,
}: UseWildkinEntityHandleOptions): UseWildkinEntityHandleResult {
  const [wildkinState, setWildkinState] = useState<{
    forBlueprint: EntityBlueprint;
    handle: EntityHandle;
  } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const currentRetainedRef = useRef<EntityHandle | null>(null);
  const blueprintRef = useRef(blueprint);
  blueprintRef.current = blueprint;

  const eligible = Boolean(enabled && blueprint && fallbackHandle && shouldUseWildkinForBlueprint(blueprint));
  const blueprintKey = eligible ? wildkinBlueprintSignature(blueprint) : '';

  useEffect(() => {
    const activeBlueprint = blueprintRef.current;
    if (!eligible || !activeBlueprint) {
      if (currentRetainedRef.current) {
        currentRetainedRef.current.release();
        currentRetainedRef.current = null;
      }
      setWildkinState(null);
      setLoadFailed(false);
      return;
    }

    let cancelled = false;
    setLoadFailed(false);
    const phaseDetail = activeBlueprint.characterMeta?.classId ?? activeBlueprint.characterMeta?.raceId;
    markLoadPhase('Wildkin model load', phaseDetail);

    assembleWildkinGameEntity(activeBlueprint, {
      adaptMaterials,
      nearLod,
      enableMotionBricks,
      enableLiveCloth,
      clothEngine,
    })
      .then((h) => {
        if (cancelled) {
          h.dispose();
          return;
        }
        markLoadPhase('Wildkin model ready', phaseDetail);
        h.retain();
        const prev = currentRetainedRef.current;
        currentRetainedRef.current = h;
        setWildkinState({ forBlueprint: activeBlueprint, handle: h });
        if (prev && prev !== h) {
          prev.release();
        }
      })
      .catch((err) => {
        if (!cancelled) {
          // Only reveal procedural fallback if Wildkin assembly actually fails.
          setLoadFailed(true);
          console.warn(
            `Wildkin model load skipped, keeping fallback: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      });

    return () => {
      cancelled = true;
    };
  // Key by content signature (`blueprintKey`) so unrelated parent re-renders don't restart 1,200-bone Wildkin GLB loads.
  }, [eligible, blueprintKey, adaptMaterials, nearLod, enableMotionBricks, enableLiveCloth, clothEngine]);

  // Release any active Wildkin handle cleanly on unmount.
  useEffect(() => {
    return () => {
      if (currentRetainedRef.current) {
        currentRetainedRef.current.release();
        currentRetainedRef.current = null;
      }
    };
  }, []);

  // Keep the most recent Wildkin handle on screen while a new equip/gear state builds
  // so changing an item in Character Sheet never flashes the procedural fallback.
  const activeWildkin = eligible ? (wildkinState?.handle ?? null) : null;

  const activeHandle = activeWildkin ?? fallbackHandle ?? null;
  const userData = activeWildkin?.group.userData as
    | { wildkinId?: string; wildkinClassId?: string }
    | undefined;

  const isWildkinLoading = eligible && !activeWildkin && !loadFailed;

  return {
    handle: activeHandle,
    isWildkin: Boolean(activeWildkin),
    isWildkinLoading,
    wildkinId: userData?.wildkinId ?? null,
    classId: userData?.wildkinClassId ?? blueprint?.characterMeta?.classId ?? null,
  };
}
