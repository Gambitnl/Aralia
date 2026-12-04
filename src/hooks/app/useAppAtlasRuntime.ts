/** Retains exact Atlas receipts and restores saved addresses through the canonical pipeline. Rejected addresses stay preserved with accepted feet while Atlas prevents a different ground fallback from mounting. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 04/11/2026, 21:37:49
 * Dependents: App.tsx, components/screens/AppPhaseContent.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useState, useMemo, useEffect, useRef } from "react";
import type { Dispatch } from "react";
import type { GameState } from "../../types/state";
import type { AppAction } from "../../state/actionTypes";
import { atlasGroundAddressFromDrilldown, type AtlasGroundDrilldown } from "../../systems/worldforge/leaf3d/atlasGroundDrilldown";
import { restoreAtlasGroundDrilldown } from "../../systems/worldforge/leaf3d/atlasGroundRestore";
import { CURRENT_TOWN_LAYOUT_REVISION, type TownLayoutStates } from "../../systems/worldforge/town/townLayoutRevision";
import { CURRENT_TERRAIN_REVISION } from "../../systems/worldforge/region/terrainSource";

export function useAppAtlasRuntime(gameState: GameState, dispatch: Dispatch<AppAction>) {
  // The object-rich receipt remains transient even though Wave 2 now saves its
  // compact address. A fresh Atlas descent keeps the exact retained objects;
  // reload reconstructs equivalent objects through the canonical pipeline.
  const [atlasGroundDrilldown, setAtlasGroundDrilldown] =
    useState<AtlasGroundDrilldown | null>(null);

  // Derive a small stable cache input from the authoritative town records.
  // Gossip, wealth and daily life must not regenerate this saved terrain.
  const selectionRef=useRef<TownLayoutStates>({});
  const entries=Object.entries(gameState.townSim??{}).filter(([,town])=>town.layoutRevision!==undefined||town.observedTownSource!==undefined);
  // Keep exact observation objects without serializing megabytes on every
  // render. Life updates reuse the projection; replacing a source object, even
  // with the same claimed seal, forces the guarded restore reader to recheck it.
  if(Object.keys(selectionRef.current).length!==entries.length||entries.some(([id,town])=>
    selectionRef.current[Number(id)]?.layoutRevision!==town.layoutRevision||
    selectionRef.current[Number(id)]?.observedTownSource!==town.observedTownSource)){
    selectionRef.current=Object.fromEntries(entries.map(([id,town])=>[id,{
      ...(town.layoutRevision!==undefined?{layoutRevision:town.layoutRevision}:{}),
      ...(town.observedTownSource!==undefined?{observedTownSource:town.observedTownSource}:{})}]));
  }
  const townLayouts=selectionRef.current;
  const atlasGroundRuntime = useMemo(() => {
    // Wave 1 object identity wins during the live descent. This also avoids an
    // unnecessary regeneration between the address dispatch and 3D mounting.
    // Live cartographer receipts use current generation. A selected older
    // town instead needs revision-aware reconstruction before address checks;
    // do not retain a current receipt merely because the address is equal.
    // Retained foundation profiles also need their source-tagged Region rebuilt.
    // The same address alone cannot authorize today's foundation mask.
    const olderSelection = Object.values(townLayouts).some(town =>
      town.observedTownSource !== undefined || town.layoutRevision !== undefined && town.layoutRevision !== CURRENT_TOWN_LAYOUT_REVISION);
    if (atlasGroundDrilldown && gameState.atlasGroundAddress && !olderSelection && (gameState.worldforgeTerrainRevision ?? CURRENT_TERRAIN_REVISION) === CURRENT_TERRAIN_REVISION) {
      const transientAddress = atlasGroundAddressFromDrilldown(atlasGroundDrilldown);
      // Loading another slot can replace reducer state without remounting App.
      // Keep Wave 1 object identity only when it belongs to the active address;
      // otherwise reconstruct the newly loaded slot instead of leaking objects.
      if (
        JSON.stringify(transientAddress) ===
        JSON.stringify(gameState.atlasGroundAddress)
      ) {
        return { drilldown: atlasGroundDrilldown, rejected: false };
      }
    }

    const restored = restoreAtlasGroundDrilldown(
      gameState.atlasGroundAddress,
      gameState.worldSeed,
      townLayouts,
      gameState.worldforgeTerrainRevision,
    );
    return {
      drilldown: restored.status === "ready" ? restored.drilldown : null,
      rejected: restored.status === "rejected",
    };
  }, [atlasGroundDrilldown, gameState.atlasGroundAddress, gameState.worldSeed, gameState.worldforgeTerrainRevision, townLayouts]);

  // A rejected source address cannot authorize another Local. Keep its exact
  // evidence and accepted feet for recovery; selecting a map is not permission
  // to erase them or respawn at a cell center. Atlas is the safe inspection view.
  const rejectedNotice = useRef<string | null>(null);
  useEffect(() => {
    if (!atlasGroundRuntime.rejected) { rejectedNotice.current = null; return; }
    dispatch({ type: "SET_MAP_SURFACE", payload: "worldforge" });
    if (gameState.worldViewMode === "3d") {
      dispatch({ type: "SET_WORLD_VIEW_MODE", payload: "atlas" });
    }
    const evidence = JSON.stringify(gameState.atlasGroundAddress);
    if (rejectedNotice.current === evidence) return;
    rejectedNotice.current = evidence;
    dispatch({
      type: "ADD_NOTIFICATION",
      payload: {
        type: "warning",
        message: "Your saved Atlas terrain could not be restored. Your saved location is preserved; ground entry needs source recovery.",
      },
    });
  }, [atlasGroundRuntime.rejected, dispatch, gameState.worldViewMode, gameState.atlasGroundAddress]);

  const activeAtlasGroundDrilldown = atlasGroundRuntime.drilldown;
  const safeWorldViewMode =
    atlasGroundRuntime.rejected && gameState.worldViewMode === "3d"
      ? "atlas"
      : gameState.worldViewMode;

  return { setAtlasGroundDrilldown, activeAtlasGroundDrilldown, safeWorldViewMode };
}
