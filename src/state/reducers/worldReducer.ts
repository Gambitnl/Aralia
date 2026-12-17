/**
 * @file src/state/reducers/worldReducer.ts
 * A slice reducer that handles world-related state changes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 05/11/2026, 11:29:02
 * Dependents: state/appState.ts
 * Imports: 34 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { GameState } from "../../types";
import { advanceWorldTimedEffects } from "../../utils/spells/worldTimedEffects";
import { withLegacyWeatherBridge } from "../../types/environment";
import { AppAction } from "../actionTypes";
import { publishSpokenNpcReply } from "../../systems/social/npcDialogueMemory";
import { reserveLodging } from '../../systems/gameplay/lodging';
import { LOCATIONS } from "../../data/world/locations";
import { NPCS } from "../../data/world/npcs";
import { appendAdventureLogEntry } from "../../systems/adventureLog/adventureLog";
import { getTimeOfDay, getGameDay } from "../../utils/core";
import { groundPosToLocaleFeet } from "../../systems/worldforge/local/localePosition";
import { biomeIdForCell } from "../../systems/worldforge/local/biomeForCell";
import { nearBurgIdsForCell } from "../../systems/worldforge/local/burgProximity";
import { advanceRegistry } from "../../systems/worldforge/townsim/townSimRegistry";
import { raidPressureForBurg } from "../../systems/worldforge/dungeon/world/raidPressure";
import {
  buildTownSimStateForBurg,
  buildingEvolutionForBurg,
  shopsForSavedBurg,
} from "../../systems/worldforge/townsim/townSimRegistration";
import { resolveTownSituation } from "../../systems/worldforge/townsim/townSituation";
import { resolveHelpTownsfolk } from "../../systems/social/npcLifeReactions";
import { processWorldEvents } from "../../systems/world/WorldEventManager";
import { UnderdarkMechanics } from "../../systems/underdark/UnderdarkMechanics";
import { DEFAULT_WEATHER } from "../../systems/environment/EnvironmentSystem";
import { updateWeather } from "../../systems/environment/WeatherSystem";
import { ritualReducer } from "./ritualReducer";
import { resolveDungeonObject } from "../../systems/worldforge/dungeon/world/dungeonObjectResolution";
import { addHistoryEvent, createEmptyHistory } from "../../utils/world";
import {
  processAllStrongholds,
  strongholdSummariesToMessages,
} from "../../services/strongholdService";
import { processAllBusinesses } from "../../systems/economy/BusinessSimulation";
import { processAllInvestments } from "../../systems/economy/InvestmentManager";
import { processAllNpcBusinesses } from "../../systems/economy/NpcBusinessManager";
import { processPlayerBusinessManagement } from "../../systems/economy/BusinessManagement";
import { SeededRandom } from "@/utils/random";
import { resolveOpeningThreatSceneAfterCombat } from "@/systems/combat/worldScenario/openingThreatOutcome";
import {
  atlasGroundPositionForAddress,
  normalizeDiscoveredHiddenSite,
  discoveredSiteIdentity,
} from "@/systems/worldforge/leaf3d/atlasGroundContinuity";
import {
  completeDungeonExpedition,
  enterDungeonExpedition,
  recordDungeonProgress,
  retreatDungeonExpedition,
} from "@/systems/worldforge/dungeon/world/dungeonLifecycle";

/** Distance-LOD radius in atlas GRAPH units: tracked towns within this of the
 *  player's cell tick daily; farther towns catch up on approach (identical
 *  result, deferred work). Perf-only; ≈ the player's town neighbourhood. */
const NEAR_SIM_GRAPH_RADIUS = 720;

const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;
const MILLIS_PER_HOUR = 60 * 60 * 1000;
const MILLIS_PER_MINUTE = 60 * 1000;

const hashStringToSeed = (value: string): number => {
  let hash = 2166136261;

  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
};

const parseShelfLifeMillis = (shelfLife?: string): number | null => {
  if (!shelfLife) return null;

  const match =
    /^(\d+(?:\.\d+)?)\s*(minute|minutes|hour|hours|day|days)$/i.exec(
      shelfLife.trim(),
    );
  if (!match) return null;

  const quantity = Number(match[1]);
  const unit = match[2].toLowerCase();

  if (!Number.isFinite(quantity) || quantity <= 0) return null;
  if (unit.startsWith("minute")) return quantity * MILLIS_PER_MINUTE;
  if (unit.startsWith("hour")) return quantity * MILLIS_PER_HOUR;
  if (unit.startsWith("day")) return quantity * MILLIS_PER_DAY;

  return null;
};

const removeExpiredPerishableInventory = (
  inventory: GameState["inventory"],
  currentTime: Date,
): GameState["inventory"] => {
  const currentTimeMs = currentTime.getTime();

  return inventory.filter((item) => {
    if (!item.perishable) return true;

    const shelfLifeMillis = parseShelfLifeMillis(item.shelfLife);
    if (item.acquiredAt === undefined || shelfLifeMillis === null) return true;

    return item.acquiredAt + shelfLifeMillis > currentTimeMs;
  });
};

export const resolveBiomeId = (state: GameState): string => {
  const staticLocation = LOCATIONS[state.currentLocationId];
  if (staticLocation?.biomeId) return staticLocation.biomeId;

  // Cell-native: the biome is the player's canonical atlas cell's biome.
  // (Stage 6: the legacy coord_X_Y → mapData.tiles grid lookup is removed.)
  if (state.playerCell?.cellId != null) {
    const cellBiome = biomeIdForCell(state.worldSeed, state.playerCell.cellId);
    if (cellBiome) return cellBiome;
  }
  return "plains";
};

export function worldReducer(
  state: GameState,
  action: AppAction,
): Partial<GameState> {
  switch (action.type) {
    case 'DUNGEON_OBJECT_INTERACTED':
      return resolveDungeonObject(state,action.payload);
    case 'RESERVE_LODGING':
      return reserveLodging(state, action.payload);
    case "SET_PLAYER_GROUND_POS": {
      // Ground mode reports camera anchors in tile-local meters. Store them in
      // their own field so atlas/world travel never consumes them as continent
      // meters from playerWorldPos.
      const nextPosition = action.payload.position;

      // Null is the explicit clear signal for stale ground anchors after leaving
      // or invalidating a tile-scoped ground view. The cell presence outlives a
      // transient ground-anchor clear, so playerCell is left untouched here.
      if (nextPosition === null) {
        return { playerGroundPos: null, atlasGroundPosition: null };
      }

      // A departed scene may report one last footfall while travel unmounts
      // it. Cell-native feet belong only to the current cell; ignoring that
      // stale report preserves the earned destination and its unset arrival.
      // Legacy named/grid callers keep their existing coordinate contract.
      if (state.playerCell && state.currentLocationId === `cell_${state.playerCell.cellId}` &&
          (nextPosition.tileX !== state.playerCell.cellId || nextPosition.tileY !== 0)) return {};

      // GRID-RETIRE: BA-3 — Stage 3 makes `playerGroundPos` the single live
      // Locale movement state shared by the 3D ground view (which dispatches
      // this action as the camera walks) and the 2D Locale view (which dispatches
      // it on click-to-move). Mirror it into the canonical presence as continuous
      // Locale FEET so both views stay in sync through one reducer. The feet mirror
      // is a derived shadow of `playerGroundPos` (removed at Stage 6 when the cell
      // becomes the sole truth). No-op when no cell is recorded yet (honest
      // "unknown" — the mirror never invents a cell).
      const slice: Partial<GameState> = {
        playerGroundPos: { ...nextPosition },
        // Native Atlas play enriches the established Classic position instead
        // of changing its shape. Out-of-bounds meters fail closed to null; the
        // next mount then returns to the selected focus rather than another Local.
        atlasGroundPosition: state.atlasGroundAddress
          ? atlasGroundPositionForAddress(
              state.atlasGroundAddress,
              nextPosition.xM,
              nextPosition.zM,
            )
          : null,
      };
      if (state.playerCell) {
        slice.playerCell = {
          ...state.playerCell,
          localeCoords: groundPosToLocaleFeet(nextPosition),
        };
      }
      return slice;
    }

    case "LOCALE_CROSS_TO_CELL": {
      // Stage 5 (seamless edges): walking off a Locale edge re-anchors the
      // canonical cell to the neighbour. Seat the player at the new Locale's entry
      // feet and DROP the old cell's ground anchor (null = honest "unknown until
      // the new cell's ground session reports a position", mirroring how the travel
      // arrival resets feet on a cell change). The cell is the live continuous mover
      // here; compass/grid stay untouched until Stage 6. No clock cost / encounter —
      // this is movement, not a travel commit.
      const { cellId, enterFeet } = action.payload;
      return {
        playerCell: {
          cellId,
          localeCoords: { x: enterFeet.x, y: enterFeet.y },
        },
        playerGroundPos: null,
        atlasGroundPosition: null,
      };
    }

    case "REVEAL_HIDDEN_SITE": {
      // SP4 discovery: record a hidden place the player revealed by 3D proximity.
      // Versioned Atlas records are normalized here before storage; malformed or
      // future provenance is rejected rather than becoming a cross-world pin.
      // Legacy Classic records remain valid and keep their original shape.
      const candidate = normalizeDiscoveredHiddenSite(action.payload);
      if (!candidate) return {};
      const discovered = state.discoveredHiddenSites ?? [];
      if (discovered.some((s) => discoveredSiteIdentity(s) === discoveredSiteIdentity(candidate))) return {};
      return { discoveredHiddenSites: [...discovered, candidate] };
    }

    case "DUNGEON_CLEARED": {
      // Pillar 2, Task 8: record a dungeon site the party has cleared. Deduped by
      // sitePath so re-triggering the clear is idempotent and saves don't grow —
      // exactly the REVEAL_HIDDEN_SITE persistence pattern.
      const cleared = state.clearedDungeons ?? [];
      if (cleared.includes(action.payload.sitePath)) return {};
      return { clearedDungeons: [...cleared, action.payload.sitePath] };
    }

    case "DUNGEON_ENTERED": {
      // The live entry boundary has already resolved this receipt to a real world site. Persist the
      // same receipt/source here and advance only visit metadata on re-entry. The lifecycle
      // refuses recapturing older expeditions; completed and collected content survives.
      const ledger = state.dungeonExpeditions ?? {};
      const identity = action.payload.identity;
      if (action.payload.source && action.payload.source.worldSeed!==state.worldSeed) return {};
      return {
        dungeonExpeditions: {
          ...ledger,
          [identity.dungeonId]: enterDungeonExpedition(identity, ledger[identity.dungeonId],action.payload.source),
        },
        dungeonCombatReturn: null,
      };
    }

    case "DUNGEON_PROGRESS_RECORDED": {
      // No progress record may exist before canonical entry. This prevents future room systems from
      // creating detached treasure, route, encounter, or objective state under an invented key.
      const ledger = state.dungeonExpeditions ?? {};
      const current = ledger[action.payload.dungeonId];
      if (!current) return {};
      const landing = action.payload.progress.activeVisit;
      const resume = state.dungeonCombatReturn;
      // The exact battle landing must be saved before consuming its transient return.
      // Otherwise a later reload would rewind legitimate exploration to the fight.
      const consumedReturn = landing && resume && resume.rootIdentity.dungeonId === current.identity.dungeonId &&
        landing.depth === resume.depth && landing.returnContext.worldSeed === resume.returnContext.worldSeed &&
        landing.playerCell.x === resume.playerCell.x && landing.playerCell.y === resume.playerCell.y;
      const legacyHP = consumedReturn && typeof resume.enemyHP === 'number' && current.progress.encounterHitPoints?.[resume.encounterId] === undefined
        ? {[resume.encounterId]: resume.enemyHP} : undefined;
      return {
        ...(consumedReturn ? {dungeonCombatReturn:null} : {}),
        dungeonExpeditions: {
          ...ledger,
          [action.payload.dungeonId]: recordDungeonProgress(current, {
            ...action.payload.progress,
            ...(legacyHP ? {encounterHitPoints:{...legacyHP,...action.payload.progress.encounterHitPoints}} : {}),
          }),
        },
      };
    }

    case "DUNGEON_RETREATED": {
      // Returning to the world closes the active visit but never clears durable dungeon progress.
      const ledger = state.dungeonExpeditions ?? {};
      const current = ledger[action.payload.dungeonId];
      if (!current) return {};
      return {
        dungeonExpeditions: {
          ...ledger,
          [action.payload.dungeonId]: retreatDungeonExpedition(current),
        },
        dungeonCombatReturn: null,
      };
    }

    case "DUNGEON_COMPLETED": {
      // Completion requires a previously entered receipt. The same atomic transition also feeds
      // the existing ecology contract, so a completed dungeon is genuinely cleared for danger,
      // raid-pressure, and rumor consumers instead of creating two competing truths.
      const ledger = state.dungeonExpeditions ?? {};
      const current = ledger[action.payload.dungeonId];
      if (!current) return {};
      const cleared = state.clearedDungeons ?? [];
      const sitePath = current.identity.seedPath;
      return {
        dungeonExpeditions: {
          ...ledger,
          [action.payload.dungeonId]: completeDungeonExpedition(current),
        },
        clearedDungeons: cleared.includes(sitePath) ? cleared : [...cleared, sitePath],
      };
    }

    case "APPLY_WORLDFORGE_DELTA": {
      const currentDeltas = state.worldforgeDeltas ?? [];

      // Deltas can be replayed by load/generation bridges, so the id is treated
      // as the stable event key. Returning the same array for duplicates keeps
      // replay idempotent and avoids accidental save growth.
      if (currentDeltas.some((delta) => delta.id === action.payload.delta.id)) {
        return { worldforgeDeltas: currentDeltas };
      }

      // Append instead of sorting so the saved log preserves the exact causal
      // order in which gameplay systems accepted the edits.
      return {
        worldforgeDeltas: [...currentDeltas, action.payload.delta],
      };
    }

    case "RESOLVE_WORLDFORGE_OPENING_SCENE": {
      const openingSnapshots = action.payload.finalEnemyState.filter(
        (snapshot) =>
          snapshot.worldSource?.kind === "worldforge-opening-threat",
      );

      // Other encounter classes pass through untouched. Once any opening-scene
      // identity is present, however, mixing it with anonymous or unrelated
      // enemies is a hard source mismatch rather than a partial reconciliation.
      if (openingSnapshots.length === 0) return {};
      const appendSourceGap = (detail: string): Partial<GameState> => ({
        messages: [
          ...state.messages,
          {
            id: state.gameTime.getTime() + state.messages.length + 1,
            text: `WorldForge outcome source gap: ${detail}`,
            sender: "system",
            timestamp: new Date(state.gameTime),
          },
        ],
      });
      if (openingSnapshots.length !== action.payload.finalEnemyState.length) {
        return appendSourceGap(
          "one combat mixed opening-scene creatures with unrelated enemy identities",
        );
      }

      const sceneIds = new Set(
        openingSnapshots.map((snapshot) =>
          snapshot.worldSource?.kind === "worldforge-opening-threat"
            ? snapshot.worldSource.sceneReceiptId
            : "",
        ),
      );
      if (sceneIds.size !== 1) {
        return appendSourceGap(
          "final enemy snapshots refer to more than one opening scene",
        );
      }
      const sceneId = [...sceneIds][0]!;
      const currentReceipts = state.worldforgeEncounterReceipts ?? [];
      const receiptIndex = currentReceipts.findIndex(
        (receipt) => receipt.id === sceneId,
      );
      const receipt = currentReceipts[receiptIndex];
      if (
        !receipt ||
        receipt.kind !== "opening-threat-scene" ||
        receipt.policyVersion !== "opening-threat-scene-v2"
      ) {
        return appendSourceGap(
          `final combat identities refer to missing current scene ${sceneId}`,
        );
      }
      if (!state.extractedBattleMap) {
        return appendSourceGap(
          `opening scene ${sceneId} ended after its WorldForge tactical map was lost`,
        );
      }

      const reconciliation = resolveOpeningThreatSceneAfterCombat(
        receipt,
        state.extractedBattleMap,
        openingSnapshots,
        action.payload.result,
        state.gameTime.getTime(),
      );
      if (reconciliation.status !== "ready") {
        return appendSourceGap(reconciliation.detail);
      }
      if (reconciliation.receipt === receipt) return {};

      // Replace the same historical event in place. The encounter chronology
      // remains stable while the once-unresolved scene gains its final state.
      const resolvedReceipts = [...currentReceipts];
      resolvedReceipts[receiptIndex] = reconciliation.receipt;
      return { worldforgeEncounterReceipts: resolvedReceipts };
    }

    case "RECORD_WORLDFORGE_ENCOUNTER": {
      const currentReceipts = state.worldforgeEncounterReceipts ?? [];

      // React effects and movement callbacks can observe the same event during
      // one render boundary. The deterministic event id is the durable receipt
      // key, so duplicate dispatches keep the original chronology unchanged.
      const existingReceiptIndex = currentReceipts.findIndex(
        (receipt) => receipt.id === action.payload.receipt.id,
      );
      if (existingReceiptIndex >= 0) {
        const existingReceipt = currentReceipts[existingReceiptIndex];
        const incomingReceipt = action.payload.receipt;

        // Opening v2 adds a persistent physical activity site, later saves add
        // terrain imprints, and combat completion adds one immutable outcome.
        // Replace only a matching incomplete contract in place so upgrades keep
        // event chronology; complete duplicate receipts remain idempotent.
        if (
          existingReceipt?.kind === "opening-threat-scene" &&
          incomingReceipt.kind === "opening-threat-scene" &&
          incomingReceipt.policyVersion === "opening-threat-scene-v2" &&
          (existingReceipt.policyVersion === "opening-threat-scene-v1" ||
            (existingReceipt.policyVersion === "opening-threat-scene-v2" &&
              !existingReceipt.terrainImprints?.length &&
              Boolean(incomingReceipt.terrainImprints?.length)) ||
            (existingReceipt.policyVersion === "opening-threat-scene-v2" &&
              !existingReceipt.resolution &&
              Boolean(incomingReceipt.resolution)))
        ) {
          const upgradedReceipts = [...currentReceipts];
          upgradedReceipts[existingReceiptIndex] = incomingReceipt;
          return { worldforgeEncounterReceipts: upgradedReceipts };
        }

        return { worldforgeEncounterReceipts: currentReceipts };
      }

      return {
        worldforgeEncounterReceipts: [
          ...currentReceipts,
          action.payload.receipt,
        ],
      };
    }

    case "SET_LAST_NPC_INTERACTION":
      // Only explicit delivered-reply publications create conversation history.
      // Display-only/generated callers retain their existing behavior.
      if (action.payload.dialogue) return publishSpokenNpcReply(state,action.payload.npcId,action.payload.response,action.payload.dialogue);
      return {
        lastInteractedNpcId: (action.payload as { npcId: string | null }).npcId,
        lastNpcResponse: (action.payload as { response: string | null })
          .response,
      };

    case "RESET_NPC_INTERACTION_CONTEXT":
      return {
        lastInteractedNpcId: null,
        lastNpcResponse: null,
      };

    case "SET_GEMINI_ACTIONS":
      return {
        geminiGeneratedActions:
          action.payload as GameState["geminiGeneratedActions"],
      };

    case "TOWNSIM_REGISTER_BURG": {
      // Plan D: the player has entered a town — start (or keep) tracking its
      // living-world history. Idempotent: a town is built once, then advanced by
      // the ADVANCE_TIME daily loop. Its history begins at the current game day.
      const { burgId } = action.payload;
      const registry = state.townSim ?? {}; // legacy saves may lack townSim
      if (registry[burgId]) {
        const existing = registry[burgId];
        // 2026-11-04 (GG-595 follow-up 1): a saved town can also lack shop
        // records (saved before 2026-11-02). Each missing part is filled on its
        // own; a town that has both returns no change, as before.
        if (existing.buildingEvolution && existing.shops) return {};
        // An unversioned saved town may predate today's streets and lot IDs.
        // Keep its people/history intact until source admission resolves that
        // layout; never attach growth geometry or shop plots from an unrelated
        // new town.
        if (existing.layoutRevision === undefined) return {};
        // Old saves already own their people and history. Hydrate only the
        // immutable lot-safe growth briefs and the shop records that did not
        // exist in that schema. The shop fill reads the saved villagers, so an
        // heir keeps a dead founder's shop; it writes no chronicle events.
        return {
          townSim: {
            ...registry,
            [burgId]: {
              ...existing,
              buildingEvolution: existing.buildingEvolution ?? buildingEvolutionForBurg(
                state.worldSeed,
                burgId,
                existing.layoutRevision,
              ),
              shops: existing.shops ?? shopsForSavedBurg(
                state.worldSeed,
                burgId,
                existing,
                existing.layoutRevision,
                getGameDay(state.gameTime),
              ),
            },
          },
        };
      }
      const currentDay = getGameDay(state.gameTime);
      const townState = buildTownSimStateForBurg(
        state.worldSeed,
        burgId,
        currentDay,
      );
      return { townSim: { ...registry, [burgId]: townState } };
    }

    case "HELP_TOWNSFOLK": {
      // NPC lives (2026-11-02): the player pays a resident's accepted help
      // request. The pure transaction charges the gift, raises the resident's
      // sim wealth and appends a player_intervention receipt in one step. The
      // quest and town slices run later in the same pipeline and read that
      // receipt to complete the quest and record the deed.
      const result = resolveHelpTownsfolk(state, action.payload.npcId, action.payload.questId);
      if (result.status !== "resolved") return {};
      return {
        townSim: { ...(state.townSim ?? {}), [result.burgId]: result.town },
        gold: result.gold,
        messages: [
          ...state.messages,
          {
            id: state.gameTime.getTime() + state.messages.length + 1,
            text: result.outcome.summary,
            sender: "system",
            timestamp: new Date(state.gameTime),
          },
        ],
      };
    }

    case "RESOLVE_TOWN_SITUATION": {
      // The chronicle is the canonical write boundary. Gold and prosperity are
      // returned by the same pure transaction, so an invalid or replayed action
      // cannot charge the player without also recording the town outcome.
      const registry = state.townSim ?? {};
      const town = registry[action.payload.burgId];
      if (!town) return {};

      const result = resolveTownSituation(town, {
        sourceEventId: action.payload.sourceEventId,
        resolutionId: action.payload.resolutionId,
        currentDay: getGameDay(state.gameTime),
        currentGold: state.gold,
        actorName: state.party[0]?.name?.trim() || "The adventurer",
      });
      if (result.status !== "resolved" || !result.outcome) return {};

      return {
        townSim: {
          ...registry,
          [action.payload.burgId]: result.town,
        },
        gold: result.gold,
        messages: [
          ...state.messages,
          {
            id: state.gameTime.getTime() + state.messages.length + 1,
            text: result.outcome.summary,
            sender: "system",
            timestamp: new Date(state.gameTime),
          },
        ],
      };
    }

    case "ADVANCE_TIME": {
      // RALPH: The Chronos Loop.
      // Advancing time isn't just updating a clock; it triggers a chain reaction:
      // 1. Ritual Progression: Some spells tick down per second.
      // 2. Underdark Survival: Sanity/Light levels decay.
      // 3. World Events: If a day passes, Factions gain power and Trade Routes fluctuate.
      const oldTime = state.gameTime;
      const newTime = new Date(oldTime.getTime());
      // In-world elapsed time is UTC; a host's DST overlap must not change it.
      newTime.setUTCSeconds(newTime.getUTCSeconds() + action.payload.seconds);

      // Normalize rest tracking in case older states omitted the tracker.
      const currentRestTracker = state.shortRestTracker ?? {
        restsTakenToday: 0,
        lastRestDay: getGameDay(oldTime),
        lastRestEndedAtMs: null,
      };

      // Check if a day has passed
      const oldDay = getGameDay(oldTime);
      const newDay = getGameDay(newTime);
      const daysPassed = newDay - oldDay;

      // RALPH: Pipeline Logic.
      // We start with a base update (the time itself) and then pass it through sub-handlers.
      let nextState: GameState = {
        ...state, gameTime: newTime,
        // Walking, waiting, rest and combat's existing round callback all pass
        // this clock boundary. Expire only explicitly timed spell records;
        // permanent conditions, injuries and other world consequences remain.
        party: advanceWorldTimedEffects(state.party, state.messages, newTime),
      };

      // 1. Ritual Advancement
      // We apply the ritualReducer directly to our accumulating nextState.
      nextState = { ...nextState, ...ritualReducer(nextState, action) };

      // 2. Underdark Mechanics
      // Processes light decay and sanity.
      const { underdark: newUnderdark, messages: underdarkMessages } =
        UnderdarkMechanics.processTime(nextState, action.payload.seconds);
      nextState = {
        ...nextState,
        underdark: newUnderdark,
        messages: [...nextState.messages, ...underdarkMessages],
      };

      if (daysPassed > 0) {
        // 3. Daily Environment Simulation
        const biomeId = resolveBiomeId(nextState);
        let nextWeather = nextState.environment || DEFAULT_WEATHER;

        for (let dayOffset = 0; dayOffset < daysPassed; dayOffset++) {
          const dayProgressTime = new Date(
            newTime.getTime() - (daysPassed - dayOffset - 1) * MILLIS_PER_DAY,
          );
          const weatherSeed = hashStringToSeed(
            [
              nextState.worldSeed,
              biomeId,
              dayProgressTime.toISOString(),
              nextWeather.precipitation,
              nextWeather.temperature,
              nextWeather.wind.direction,
              nextWeather.wind.speed,
            ].join("|"),
          );
          nextWeather = updateWeather(
            nextWeather,
            biomeId,
            getTimeOfDay(dayProgressTime),
            new SeededRandom(weatherSeed),
          );
        }

        nextState = {
          ...nextState,
          // Reattach the legacy label bridge so older narrative consumers keep
          // seeing a string while the reducer still owns the canonical weather state.
          environment: withLegacyWeatherBridge(nextWeather),
        };

        // 4. Daily World Simulation
        // Reset daily short rest counts when the in-game day ticks over.
        if (newDay !== currentRestTracker.lastRestDay) {
          nextState = {
            ...nextState,
            shortRestTracker: {
              ...currentRestTracker,
              restsTakenToday: 0,
              lastRestDay: newDay,
            },
          };
        }

        const { state: simulatedWorldState, logs: worldLogs } =
          processWorldEvents(nextState, daysPassed);

        // Preserve the full daily simulation result so economy, rumors, history,
        // couriers, and other world-owned fields survive the reducer boundary.
        // Messages are appended separately because this reducer already owns the
        // time-step log stream.
        nextState = {
          ...nextState,
          ...simulatedWorldState,
          messages: [...nextState.messages, ...worldLogs],
        };

        // 4b. Living-world town sim: advance tracked towns' multi-day history up
        // to the new day. Distance-LOD (cell-native): only towns within
        // NEAR_SIM_GRAPH_RADIUS of the player's canonical cell tick each day; far
        // towns catch up identically on approach (per-day re-seeding makes
        // batch == daily). With no cell yet, advance all (conservative, correct).
        // No-op until a town is first tracked. (Stage 6: grid coord LOD removed.)
        if (nextState.townSim && Object.keys(nextState.townSim).length > 0) {
          const nearBurgIds =
            nextState.playerCell?.cellId != null
              ? nearBurgIdsForCell(
                  nextState.worldSeed,
                  nextState.playerCell.cellId,
                  NEAR_SIM_GRAPH_RADIUS,
                )
              : undefined;
          // Pillar 2, Task 8 (living ecology): feed each ticking town its raid
          // pressure from uncleared dungeons, so a beset burg occasionally frets
          // in its chronicle. Cheap (plan-free site distance) + cached per seed;
          // cleared dungeons drop out of the signal.
          const clearedSet = new Set(nextState.clearedDungeons ?? []);
          const raidPressureFor = (burgId: number): number =>
            raidPressureForBurg(nextState.worldSeed, burgId, clearedSet);
          nextState = {
            ...nextState,
            townSim: advanceRegistry(
              nextState.townSim,
              nextState.worldSeed,
              newDay,
              nearBurgIds,
              raidPressureFor,
            ),
          };
        }

        // 5. Stronghold Daily Processing
        if (
          nextState.strongholds &&
          Object.keys(nextState.strongholds).length > 0
        ) {
          const { updatedStrongholds, summaries } = processAllStrongholds(
            nextState.strongholds,
          );
          const strongholdMessages = strongholdSummariesToMessages(
            summaries,
            newTime,
          );
          nextState = {
            ...nextState,
            strongholds: updatedStrongholds,
            messages: [...nextState.messages, ...strongholdMessages],
          };
        }

        // 6. Business Daily Processing
        const currentBusinesses = nextState.businesses;
        const currentStrongholds = nextState.strongholds;
        if (
          currentBusinesses &&
          Object.keys(currentBusinesses).length > 0 &&
          currentStrongholds
        ) {
          const businessRng = new SeededRandom(state.worldSeed + newDay + 7777);
          let bizState = {
            businesses: currentBusinesses,
            strongholds: currentStrongholds,
          };
          for (let d = 0; d < daysPassed; d++) {
            const bizResult = processAllBusinesses(
              bizState.businesses,
              bizState.strongholds,
              nextState.economy,
              nextState.factions,
              newDay - daysPassed + d + 1,
              businessRng,
            );
            bizState = {
              businesses: bizResult.businesses,
              strongholds: bizResult.strongholds,
            };
          }
          nextState = {
            ...nextState,
            businesses: bizState.businesses,
            strongholds: bizState.strongholds,
          };
        }

        // 6b. NPC World Business Daily Processing
        // Simulates NPC-owned businesses: revenue, costs, price adjustments, financial pressure.
        // Bankrupt businesses (pressure > 90 for 30+ unprofitable days) are removed and their
        // NPC owner's businessId is cleared so they can be re-generated as merchants without shops.
        //
        // ECON-WIRE-1 (SPEC §8): Town-claimed businesses (burgId/plotId set by World3DWrapper)
        // flow through this same loop because they are registered as ownerType === 'npc' with a
        // valid npcOwnerProfile. No parallel abstraction is needed — the existing daily sim is
        // the single consumer. See src/systems/worldforge/bridge/townEconomy.ts for helpers and
        // src/systems/worldforge/bridge/__tests__/townEconomy.test.ts for regression coverage.
        const currentWorldBusinesses = nextState.worldBusinesses;
        if (
          currentWorldBusinesses &&
          Object.keys(currentWorldBusinesses).length > 0
        ) {
          const npcBizRng = new SeededRandom(state.worldSeed + newDay + 8888);
          let wbState = currentWorldBusinesses;
          for (let d = 0; d < daysPassed; d++) {
            const wbResult = processAllNpcBusinesses(
              wbState,
              nextState.economy,
              nextState.factions,
              newDay - daysPassed + d + 1,
              npcBizRng,
            );
            wbState = wbResult.worldBusinesses;
            // Clear businessId on NPCs whose businesses closed
            if (wbResult.closedBusinessIds.length > 0) {
              const updatedNpcs = { ...nextState.generatedNpcs };
              for (const closedId of wbResult.closedBusinessIds) {
                for (const [npcKey, npc] of Object.entries(updatedNpcs)) {
                  if (npc.businessId === closedId) {
                    updatedNpcs[npcKey] = { ...npc, businessId: undefined };
                  }
                }
              }
              nextState = { ...nextState, generatedNpcs: updatedNpcs };
            }
          }
          nextState = { ...nextState, worldBusinesses: wbState };
        }

        // 6c. Player-owned World Business Management (decay, events, ramp-up)
        // Processes management decay (reputation/satisfaction loss without visits or a manager),
        // random business events (theft, festivals, competitor changes), and customer ramp-up
        // caps for newly founded businesses. Events generate courier messages for the player.
        const wbAfterNpc = nextState.worldBusinesses;
        if (
          wbAfterNpc &&
          Object.values(wbAfterNpc).some((b) => b.ownerType === "player")
        ) {
          const mgmtRng = new SeededRandom(state.worldSeed + newDay + 6666);
          let mgmtWb = wbAfterNpc;
          for (let d = 0; d < daysPassed; d++) {
            const mgmtResult = processPlayerBusinessManagement(
              mgmtWb,
              nextState.economy,
              newDay - daysPassed + d + 1,
              mgmtRng,
            );
            mgmtWb = mgmtResult.worldBusinesses;
            // Convert events to courier messages
            for (const evt of mgmtResult.events) {
              const urgency = evt.type === "negative" ? 0 : 1; // Negative events = immediate
              const courier = {
                id: `courier_evt_${evt.id}`,
                sourceRegionId: nextState.currentLocationId || "unknown",
                deliveryDay: newDay + urgency,
                messageText: `[${evt.name}] ${evt.description}`,
                accuracy: 1,
                type: "business_report" as const,
              };
              nextState = {
                ...nextState,
                pendingCouriers: [
                  ...(nextState.pendingCouriers || []),
                  courier,
                ],
              };
            }
          }
          nextState = { ...nextState, worldBusinesses: mgmtWb };
        }

        // 7. Investment Daily Processing (Caravans, Loans, Speculation)
        const currentInvestments = nextState.playerInvestments;
        if (currentInvestments && currentInvestments.length > 0) {
          const investRng = new SeededRandom(state.worldSeed + newDay + 9999);
          let investState = currentInvestments;
          for (let d = 0; d < daysPassed; d++) {
            const investResult = processAllInvestments(
              investState,
              nextState.economy,
              newDay - daysPassed + d + 1,
              investRng,
            );
            investState = investResult.investments;
            for (const logText of investResult.logs) {
              nextState = {
                ...nextState,
                messages: [
                  ...nextState.messages,
                  {
                    id: Date.now() + investRng.next(),
                    text: logText,
                    sender: "system",
                    timestamp: newTime,
                  },
                ],
              };
            }
          }
          nextState = { ...nextState, playerInvestments: investState };
        }
      }

      // Spell-created food uses the same world clock as travel, rests, and
      // exploration. Keep the cleanup here so Goodberry-style perishables expire
      // from durable inventory without adding a parallel spell-specific timer.
      nextState = {
        ...nextState,
        inventory: removeExpiredPerishableInventory(
          nextState.inventory,
          newTime,
        ),
      };

      // Return ONLY the fields that changed to satisfy the slice reducer contract
      // Actually, since we produced a full state, we could return it all,
      // but Partial<GameState> is expected.
      return nextState;
    }

    case "SHORT_REST": {
      const restPayload = action.payload as
        { shortRestTracker?: GameState["shortRestTracker"] } | undefined;
      // Update party-level rest pacing if the handler supplied it.
      return restPayload?.shortRestTracker
        ? { shortRestTracker: restPayload.shortRestTracker }
        : {};
    }

    case "ADD_MET_NPC": {
      const { npcId } = action.payload;
      if (state.metNpcIds.includes(npcId)) {
        return {}; // Already met, no state change
      }
      const metName =
        NPCS[npcId]?.name ||
        state.generatedNpcs?.[npcId]?.name ||
        state.dynamicNPCs?.[npcId]?.name ||
        "someone new";
      return {
        metNpcIds: [...state.metNpcIds, npcId],
        ...appendAdventureLogEntry(state, {
          kind: "met-npc",
          summary: `Met ${metName}.`,
          npcIds: [npcId],
        }),
      };
    }

    case "ADD_LOCATION_RESIDUE": {
      const { locationId, residue } = action.payload;
      return {
        locationResidues: {
          ...state.locationResidues,
          [locationId]: residue,
        },
      };
    }

    case "REMOVE_LOCATION_RESIDUE": {
      const { locationId } = action.payload;
      const newResidues = { ...state.locationResidues };
      delete newResidues[locationId];
      return {
        locationResidues: newResidues,
      };
    }

    case "LINK_NPC_TO_LOCATION": {
      // AI-created NPCs (Linker path) need a home: put the new id on the
      // location's roster. Dynamic locations are edited in place; a static
      // location gets a dynamicLocations override seeded from its authored
      // shape, which is what `{...LOCATIONS, ...dynamicLocations}` consumers
      // (e.g. fact propagation) already read.
      const { locationId, npcId } = action.payload;
      const existing = state.dynamicLocations?.[locationId] ?? LOCATIONS[locationId];
      if (!existing) return {};
      if (existing.npcIds?.includes(npcId)) return {};
      return {
        dynamicLocations: {
          ...(state.dynamicLocations ?? {}),
          [locationId]: {
            ...existing,
            npcIds: [...(existing.npcIds ?? []), npcId],
          },
        },
      };
    }

    case "REGISTER_DYNAMIC_ENTITY": {
      // Discriminated union handling without ts-ignore
      if (action.payload.entityType === "location") {
        return {
          dynamicLocations: {
            ...state.dynamicLocations,
            [action.payload.entity.id]: action.payload.entity,
          },
        };
      } else if (action.payload.entityType === "faction") {
        return {
          factions: {
            ...state.factions,
            [action.payload.entity.id]: action.payload.entity,
          },
        };
      } else if (action.payload.entityType === "npc") {
        return {
          dynamicNPCs: {
            ...(state.dynamicNPCs || {}),
            [action.payload.entity.id]: action.payload.entity,
          },
        };
      }
      return {};
    }

    case "ADD_RUMORS": {
      // Append chronicle-sourced (or any) rumors, deduped BY ID so re-running the
      // living-world sync on the same town news never grows activeRumors. Stable
      // rumor ids make this idempotent across repeated dispatches.
      const existing = state.activeRumors ?? [];
      const existingIds = new Set(existing.map((r) => r.id));
      const newOnes = action.payload.rumors.filter(
        (r) => !existingIds.has(r.id),
      );
      // Dungeon legends are derived offers. Refresh their source wording without
      // renewing first-seen dates or rewriting paid notes and NPC memories.
      const incoming = new Map(action.payload.rumors.map((r) => [r.id, r]));
      let refreshed = false;
      const current = existing.map((rumor) => {
        const source = incoming.get(rumor.id);
        if (rumor.id.startsWith('dungeon-') && rumor.type === 'event' &&
            source?.type === 'event' && source.locationId === rumor.locationId &&
            source.text !== rumor.text) {
          refreshed = true;
          return { ...rumor, text: source.text };
        }
        return rumor;
      });
      if (newOnes.length === 0 && !refreshed) return {};
      return { activeRumors: [...current, ...newOnes] };
    }

    case "ADD_WORLD_HISTORY_EVENT": {
      const currentHistory = state.worldHistory || createEmptyHistory();
      const updatedHistory = addHistoryEvent(
        currentHistory,
        action.payload.event,
      );
      return {
        worldHistory: updatedHistory,
      };
    }

    default:
      return {};
  }
}
