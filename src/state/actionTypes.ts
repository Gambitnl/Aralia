/**
 * ARCHITECTURAL CONTEXT:
 * This file is the 'Action Registry'—the central definition of every
 * state change that can occur in Aralia. It powers the Redux-like
 * dispatch system.
 *
 * Recent updates introduce 'Full Party Initialization' support. While
 * `SET_PARTY_COMPOSITION` uses templates (ID + class ID) to build
 * characters, the new `SET_FULL_PARTY` action accepts pre-calculated
 * `PlayerCharacter` objects. This is critical for the 'Premade Party'
 * system where characters have deep history, specific gear, and
 * non-standard stats that shouldn't be overridden by a template generator.
 *
 * @file src/state/actionTypes.ts
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 19:34:18
 * Dependents: components/CharacterCreator/CharacterCreator.tsx, components/CharacterCreator/FeatSelection.tsx, components/Combat/useSpellGroundEdits.ts, components/ConversationPanel/CompanionGoalDestinationChoices.tsx, components/ConversationPanel/CompanionGoalWorkChoices.tsx, components/ConversationPanel/CompanionPreparationChoices.tsx, components/ConversationPanel/CompanionRumorChoices.tsx, components/ConversationPanel/CompanionTravelChoices.tsx, components/ConversationPanel/ConversationPanel.tsx, components/World3D/useBuildingEntranceReview.ts, components/World3D/useResidentAgePolicyReview.ts, components/World3D/useResidentMarketLife.ts, components/World3D/useRoofHistoryAdmission.ts, components/World3D/useStaffWorkplaceAdmission.ts, components/gameEntry/OpeningSituationGate.tsx, components/layout/AppShell.tsx, components/layout/DebugModals.tsx, components/layout/GameModals.tsx, components/puzzles/PuzzleRuntimeModal.tsx, components/screens/AppPhaseContent.tsx, components/screens/CharacterCreatorScreen.tsx, components/ui/GameGuideModal.tsx, components/ui/NotificationSystem.tsx, hooks/actions/actionHandlers.ts, hooks/actions/handleEncounter.ts, hooks/actions/handleGeminiCustom.ts, hooks/actions/handleItemInteraction.ts, hooks/actions/handleLodging.ts, hooks/actions/handleMerchantInteraction.ts, hooks/actions/handleNpcInteraction.ts, hooks/actions/handleObservation.ts, hooks/actions/handleOracle.ts, hooks/actions/handleResourceActions.ts, hooks/actions/handleSystemAndUi.ts, hooks/actions/handleWorldEvents.ts, hooks/app/useAppAmbientDialogue.ts, hooks/app/useAppAtlasEntry.ts, hooks/app/useAppAtlasRuntime.ts, hooks/app/useAppCharacterEntry.ts, hooks/app/useAppDeveloperCombatFixtures.ts, hooks/app/useAppDeveloperMenu.ts, hooks/app/useAppDeveloperProbe.ts, hooks/app/useAppLoadingWatchdog.ts, hooks/app/useAppPhaseClock.ts, hooks/app/useAppPreferences.ts, hooks/app/useAppTravelActions.ts, hooks/app/useAppWorldGeneration.ts, hooks/useChronicleRumorsSync.ts, hooks/useCompanionBanter.ts, hooks/useConversation.ts, hooks/useDialogueSystem.ts, hooks/useDungeonRumorsSync.ts, hooks/useGameActions.ts, hooks/useGameHotkeys.ts, hooks/useGameInitialization.ts, hooks/useHistorySync.ts, hooks/useKnownPortsSync.ts, hooks/useOllamaCheck.ts, hooks/useOllamaLogBridge.ts, hooks/useOpeningSituation.ts, hooks/useOverheardGossip.ts, hooks/useSeaEncounter.ts, hooks/useTownCrierAnnouncements.ts, hooks/useTownMerchantRegistration.ts, hooks/useTownSimRegistration.ts, hooks/useVoyageArrival.ts, state/GameContext.tsx, state/actions/crimeActions.ts, state/appState.ts, state/craftingActionContract.ts, state/reducers/characterReducer.ts, state/reducers/companionReducer.ts, state/reducers/conversationReducer.ts, state/reducers/craftingReducer.ts, state/reducers/crimeReducer.ts, state/reducers/dialogueReducer.ts, state/reducers/economyReducer.ts, state/reducers/encounterReducer.ts, state/reducers/factReducer.ts, state/reducers/gameEntryReducer.ts, state/reducers/identityReducer.ts, state/reducers/journalReducer.ts, state/reducers/legacyReducer.ts, state/reducers/logReducer.ts, state/reducers/merchantTransactions.ts, state/reducers/navalReducer.ts, state/reducers/npcReducer.ts, state/reducers/questReducer.ts, state/reducers/religionReducer.ts, state/reducers/ritualReducer.ts, state/reducers/townReducer.ts, state/reducers/uiReducer.ts, state/reducers/worldReducer.ts, systems/combat/startBattleMapEncounter.ts, systems/crafting/batchCrafting.ts, systems/crafting/craftingEngine.ts, systems/intent/runIntentFlow.ts, systems/intent/startThreatCombat.ts, systems/memory/actionMemoryMatrix.ts, systems/religion/CombatReligionAdapter.ts, systems/religion/TempleSystem.ts, systems/travel/applyProvision.ts, systems/worldforge/dungeon/world/dungeonCombatResolution.ts, types/index.ts, utils/combat/battleEndActions.ts, utils/context/entityIntegrationUtils.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { ObservedBuildingSource } from '../systems/worldforge/interior/buildingSource';
import type { LodgingOffer, LodgingRestAdmission } from '../types/rest';
import {
  GameState,
  GamePhase,
  GameMessage,
  PlayerCharacter,
  Item,
  // Grid retirement (agora-608b): the `MapData` import is gone — no action
  // payload has carried the legacy tile grid since it left GameState.
  TempPartyMember,
  StartGameSuccessPayload,
  Action,
  SuspicionLevel,
  GeminiLogEntry,
  GoalStatus,
  KnownFact,
  GossipUpdatePayload,
  AddLocationResiduePayload,
  RemoveLocationResiduePayload,
  EconomyState,
  Quest,
  DiscoveryEntry,
  CrimeType,
  StrongholdType,
  StaffRole,
  MissionType,
  GuildJob,
  HeistIntel,
  NPC,
  Faction,
  Location,
  VillageActionContext,
  VillagePersonality,
  RichNPC,
  HitPointDicePool,
  LevelUpChoices,
  PlayerWorldPosition,
  PlayerGroundPosition,
  Entry3DAnchor,
  DiscoveredHiddenSite,
  WorldViewMode,
  MapSurface,
  WorldHistory,
} from "../types/index.js";
import type { Puzzle } from "../systems/puzzles/types.js";
import type { RecruitPayload } from "../systems/party/recruitTypes.js";
import { RitualState } from "../types/rituals.js";
import type {
  CombatEnemySnapshotEntry,
  CombatPartySnapshotEntry,
} from "../types/combat.js";
/**
 * A disturbance fed into INTERRUPT_RITUAL. Mirrors the arguments of
 * `RitualManager.checkRitualInterrupt(ritual, type, value, conditionName)`.
 */
export interface RitualEvent {
  type: "damage" | "movement" | "condition";
  /** Magnitude of the disturbance (damage taken, feet moved). */
  value?: number;
  /** Condition name when type is "condition" (e.g. "Incapacitated"). */
  conditionName?: string;
  /** The affected combatant, when known. */
  targetId?: string;
}
import {
  CreateAliasPayload,
  EquipDisguisePayload,
  LearnSecretPayload,
  ApplyLeveragePayload,
} from "./payloads/identityPayloads.js";
import { DialogueSession } from "../types/dialogue.js";
import type { RulesEdition } from "../config/rulesEdition.js";
import { WorldHistoryEvent } from "../types/history.js";
import { CrewRole, ShipType } from "../types/naval.js";
import type { WorldDelta } from "../systems/worldforge/delta/types.js";
import type { WorldforgeEncounterReceipt } from "../systems/combat/worldScenario/worldforgeEncounterReceipt.js";
import type { DungeonIdentity } from "../systems/worldforge/dungeon/world/deriveIdentity.js";
import type { DungeonProgressPatch } from "../systems/worldforge/dungeon/world/dungeonLifecycle.js";
import type { AtlasGroundAddress } from "../systems/worldforge/leaf3d/atlasGroundDrilldown.js";
import {
  CastSpellPayload,
  EquipItemPayload,
  UnequipItemPayload,
  UseItemPayload,
  DropItemPayload,
  ShowEncounterModalPayload,
  StartBattleMapEncounterPayload,
} from "../types/actions.js";

/**
 * Alchemy/crafting recipe categories. Mirrors the `category` union on
 * `CraftingRecipe` (systems/crafting/alchemyRecipes.ts) so the
 * `UPDATE_CRAFTING_STATS` payload rejects typos at compile time.
 */
export type CraftingCategory =
  "potion" | "oil" | "poison" | "bomb" | "utility" | "ink";

export type AppAction =
  | { type: "SET_GAME_PHASE"; payload: GamePhase }
  | { type: "SET_AUTO_SAVE_ENABLED"; payload: boolean }
  | { type: "SET_COMBAT_DIFFICULTY"; payload: "easy" | "normal" | "hard" }
  | { type: "SET_RULES_EDITION"; payload: RulesEdition }
  | { type: "SET_ALLOW_SAVE_SCUM"; payload: boolean }
  | { type: "SET_DICE_SAVE_COUNTER"; payload: number }
  | { type: "ABANDON_RUN" }
  | {
      type: "START_NEW_GAME_SETUP";
      payload: {
        dynamicLocationItemIds: Record<string, string[]>;
        worldSeed: number;
      };
    }
  | {
      type: "START_GAME_FOR_DUMMY";
      payload: {
        dynamicLocationItemIds: Record<string, string[]>;
        generatedParty: PlayerCharacter[];
        worldSeed: number;
        initialInventory: Item[];
        worldHistory?: WorldHistory;
      };
    }
  | { type: "START_GAME_SUCCESS"; payload: StartGameSuccessPayload }
  | { type: "LOAD_GAME_SUCCESS"; payload: GameState }
  | {
      type: "SET_LOADING";
      payload: { isLoading: boolean; message?: string | null };
    }
  | { type: "SET_IMAGE_LOADING"; payload: boolean }
  | { type: "SET_ERROR"; payload: string | null }
  | { type: "ADD_MESSAGE"; payload: GameMessage }
  // `destinationCell` (Stage 4, cell-native world): a Travel-mode atlas pick carries
  // the EXACT destination cell + its 3D-entry anchor so arrival lands that cell (not
  // the lossy tile reverse-derive), resets Locale feet, and frames the destination
  // town on a later Enter-3D. Optional ⇒ legacy compass/static moves are unaffected.
  | {
      type: "MOVE_PLAYER";
      payload: {
        newLocationId: string;
        activeDynamicNpcIds: string[] | null;
        destinationCell?: { cellId: number; anchor: Entry3DAnchor };
        /** Actual reached time for the journal; ADVANCE_TIME still owns clock changes. */
        arrivalGameTime?: string;
        /** Qualified destination source; no body position or travel outcome is supplied. */
        townArrivalSource?: import('../systems/worldforge/town/historicalTownLoadContract').HistoricalTownArrivalReceipt;
        sharedJourney?: { seconds: number; route: import('../types/travelMeta').TravelRouteLineage };
      };
    }
  | {
      type: "APPLY_TAKE_ITEM_UPDATE";
      payload: {
        item: Item;
        locationId: string;
        discoveryEntry: DiscoveryEntry;
      };
    }
  // Places foraged items onto a (typically procedural coord_) tile and, by the
  // mere presence of the key, marks that tile as already searched so it cannot be
  // re-foraged for fresh loot. See systems/exploration/forage.ts.
  | {
      type: "PLACE_AREA_ITEMS";
      payload: { locationId: string; itemIds: string[] };
    }
  | { type: "TOGGLE_MAP_VISIBILITY" }
  | { type: "TOGGLE_MINIMAP_VISIBILITY" }
  | { type: "TOGGLE_THREE_D_VISIBILITY" }
  | { type: "SET_WORLD_SEED"; payload: number }
  | {
      type: "INITIALIZE_DUMMY_PLAYER_STATE";
      payload: {
        worldSeed: number;
        dynamicLocationItemIds: Record<string, string[]>;
        initialLocationDescription: string;
        initialActiveDynamicNpcIds: string[] | null;
        initialInventory: Item[];
      };
    }
  | { type: "SET_GEMINI_ACTIONS"; payload: Action[] | null }
  | { type: "OPEN_CHARACTER_SHEET"; payload: PlayerCharacter }
  | { type: "CLOSE_CHARACTER_SHEET" }
  | {
      type: "SET_LAST_NPC_INTERACTION";
      payload: { npcId: string | null; response: string | null; dialogue?: import("../types/memory").NpcDialoguePublication };
    }
  | { type: "RESET_NPC_INTERACTION_CONTEXT" }
  | { type: "ADVANCE_TIME"; payload: { seconds: number } }
  | { type: "TOWNSIM_REGISTER_BURG"; payload: { burgId: number } }
  | { type: "RETAIN_OBSERVED_BUILDING_SOURCE"; payload: ObservedBuildingSource }
  | { type: "RETAIN_SAVED_TOWN_CAPTURE"; payload: import("../systems/worldforge/town/townSourceCustody").SavedTownCapture }
  | { type: "RECORD_RESIDENT_PHYSICAL_STATE"; payload: import("../systems/worldforge/townsim/residentPhysicalState").ResidentPhysicalBatch }
  | { type: "ADMIT_STAFF_WORKPLACES"; payload: {
      prepared: import("../components/World3D/staffWorkplaceAdmission").PreparedStaffWorkplaces;
      sample: import("../components/World3D/staffWorkplaceAdmission").StaffWorkplaceSample;
    } }
  | { type: "ADMIT_RESIDENT_AGE_POLICY"; payload: {
      prepared: import("../components/World3D/residentAgePolicyAdmission").PreparedResidentAgePolicy;
      measured: import("../components/World3D/residentAgePolicyAdmission").MeasuredResidentAgePolicy;
      sample: import("../components/World3D/residentAgePolicyAdmission").ResidentAgePolicyAdmissionSample;
    } }
  | { type: "ADMIT_ROOF_HISTORY"; payload: {
      prepared: import("../components/World3D/roofHistoryAdmission").PreparedRoofHistory;
      sample: import("../components/World3D/roofHistoryAdmission").RoofHistoryAdmissionSample;
    } }
  | { type: "ADMIT_BUILDING_ENTRANCE"; payload: {
      prepared: import("../components/World3D/buildingEntranceAdmission").PreparedBuildingEntrance;
      sample: import("../components/World3D/buildingEntranceAdmission").EntranceAdmissionSample;
    } }
  | { type: "ADMIT_BUILDING_LAYOUT_REPAIR"; payload: {burgId: number; plotId: number; sourceSignature: string} }
  | { type: "ADMIT_GUEST_CIRCULATION_REPAIR"; payload: {burgId: number; plotId: number; sourceSignature: string; mountedSignature: string} }
  | { type: "ADMIT_HOUSEHOLD_LAYOUT_REVISION"; payload: {burgId: number; plotId: number; sourceSignature: string; mountedSignature: string} }
  | { type: "ADMIT_EXTERIOR_PROP_REVISION"; payload: { receipt: import("../systems/worldforge/props/exteriorPropRevision").ExteriorPropRevision; ground: import("../systems/worldforge/bridge/groundChunkLoader").GroundWorld } }
  | { type: "SET_TOWN_BUILDING_DOOR"; payload: { burgId: number; plotId: number; doorId: string; open: boolean } }
  // One Unbroken Day: one action crosses the root reducer so the canonical
  // town outcome and the player's knowledge of it are applied together.
  | {
      type: "RESOLVE_TOWN_SITUATION";
      payload: {
        burgId: number;
        sourceEventId: number;
        resolutionId: import("../systems/worldforge/townsim/townSituation.js").TownSituationResolutionId;
      };
    }
  // NPC lives (2026-11-02): pay an accepted townsfolk help request. One action
  // charges the gift, raises the resident's sim wealth, appends the town receipt,
  // completes the quest and records the deed as town talk.
  | { type: "HELP_TOWNSFOLK"; payload: { npcId: string; questId: string } }
  | { type: "SET_DEV_MODE_ENABLED"; payload: boolean }
  | { type: "TOGGLE_DEV_MENU" }
  | { type: "TOGGLE_PARTY_EDITOR_MODAL" }
  | { type: "TOGGLE_PARTY_OVERLAY" }
  | { type: "TOGGLE_GEMINI_LOG_VIEWER" }
  | { type: "TOGGLE_NPC_TEST_MODAL" }
  | { type: "TOGGLE_NOBLE_HOUSE_LIST" }
  // Discovery Journal Actions
  | { type: "ADD_DISCOVERY_ENTRY"; payload: Partial<DiscoveryEntry> }
  | { type: "MARK_DISCOVERY_READ"; payload: { entryId: string } }
  | { type: "MARK_ALL_DISCOVERIES_READ" }
  | { type: "TOGGLE_DISCOVERY_LOG_VISIBILITY" }
  | { type: "TOGGLE_GLOSSARY_VISIBILITY"; payload?: { initialTermId?: string } }
  | { type: "SET_GLOSSARY_TERM_FOR_MODAL"; payload: string }
  | { type: "CLEAR_GLOSSARY_TERM_FOR_MODAL" }
  | {
      type: "UPDATE_QUEST_IN_DISCOVERY_LOG";
      payload: { questId: string; newStatus: string; newContent?: string };
    }
  | { type: "CLEAR_DISCOVERY_LOG" }
  // Item Interaction Actions
  | { type: "EQUIP_ITEM"; payload: EquipItemPayload }
  | { type: "UNEQUIP_ITEM"; payload: UnequipItemPayload }
  | { type: "USE_ITEM"; payload: UseItemPayload }
  /**
   * Result of one Healer's Kit Utilize action, already resolved by
   * src/systems/healing/healersKit.ts. The handler rolls, the reducer applies:
   * it decrements the kit's uses (discarding a spent kit), marks the target
   * Stable, applies the Hit Die healing and writes back the spent dice pools.
   */
  | {
      type: "APPLY_HEALERS_KIT";
      payload: {
        kitItemId: string;
        kitUsesRemaining: number;
        targetCharacterId: string;
        stabilized: boolean;
        healing: number;
        hitPointDice?: HitPointDicePool[];
      };
    }
  | { type: "DROP_ITEM"; payload: DropItemPayload }
  | { type: "AUTO_EQUIP"; payload: { characterId: string } }
  // Merchant Actions
  | {
      type: "OPEN_MERCHANT";
      payload: {
        /** Merchant NPC id, when this shop is backed by a generated NPC. */
        merchantId?: string;
        /** Reference to a mounted body reader, never the reader itself. */
        physicalContactId?: string;
        stockLocationId?: string;
        marketVisitId?: string;
        merchantName: string;
        inventory: Item[];
        initialTab?: 'gossip';
        economy?: EconomyState;
      };
    }
  | { type: "CLOSE_MERCHANT" }
  | { type: "BUY_ITEM"; payload: { item: Item; cost: number } }
  | { type: "SELL_ITEM"; payload: { itemId: string; value: number; inventoryIndex?: number; inventoryItem?: Item } }
  // Fence sales are not ordinary merchant sales. They still remove an item and
  // pay gold, but they also create a small crime-system heat footprint.
  | {
      type: "SELL_FENCED_ITEM";
      payload: {
        itemId: string;
        value: number;
        locationId: string;
        heatGenerated: number;
      };
    }
  | { type: "ATTUNE_ITEM"; payload: { characterId: string; itemId: string } }
  | { type: "UNATTUNE_ITEM"; payload: { characterId: string; itemId: string } }
  | { type: "TOGGLE_ITEM_JUNK"; payload: { itemId: string } }
  /**
   * Persist an item's container assignment on the item itself (`Item.containerId`).
   * `containerId` names the CONTAINER ITEM's id; `null` returns the item to the
   * root backpack. Before this action the character sheet held the assignment in
   * local component state only, so stowing an item was forgotten on unmount and
   * never reached a save (agora-17eb).
   */
  | {
      type: "MOVE_ITEM_TO_CONTAINER";
      payload: { itemId: string; containerId: string | null; inventoryIndex?: number; sourceItem?: Item };
    }
  | {
      type: "SELL_ALL_JUNK";
      payload: { items: { itemId: string; value: number }[] };
    }
  | {
      type: "OPEN_TEMPLE";
      payload: {
        villageContext: VillageActionContext & {
          personality?: VillagePersonality;
        };
      };
    }
  | { type: "CLOSE_TEMPLE" }
  // Encounter Actions
  | { type: "GENERATE_ENCOUNTER" }
  /** Fired from within the modal when the user first opens the AI tab. Keeps modal open, starts loading. */
  | { type: "TRIGGER_AI_ENCOUNTER" }
  | {
      type: "SHOW_ENCOUNTER_MODAL";
      payload: { encounterData: ShowEncounterModalPayload };
    }
  | { type: "HIDE_ENCOUNTER_MODAL" }
  // Battle Map Actions
  | { type: "SETUP_BATTLE_MAP_DEMO" }
  | {
      type: "START_BATTLE_MAP_ENCOUNTER";
      payload: { startBattleMapEncounterData: StartBattleMapEncounterPayload };
    }
  /** Reconcile source-authored enemy outcomes before END_BATTLE clears the map and roster. */
  | {
      type: "RESOLVE_WORLDFORGE_OPENING_SCENE";
      payload: {
        result: "victory" | "defeat";
        finalEnemyState: CombatEnemySnapshotEntry[];
      };
    }
  | {
      type: "END_BATTLE";
      payload?: {
        /** Freeze the accepted public review before the tactical screen is removed. */
        outcomeReview?: import("../types/combatOutcome").CombatOutcomeReview;
        /** Validated source key prevents replayed dungeon victories awarding loot twice. */
        dungeonEncounterId?: string;
        rewards?: { gold: number; items: Item[]; xp: number };
        finalPartyState?: CombatPartySnapshotEntry[];
        /**
         * Every enemy token as combat left it. An entry at 0 HP is a combatant
         * the party KILLED, which is how post-combat consequences tell a lethal
         * fight from a beating — the town watch reaction reads it to charge
         * murder instead of assault (agora-31fa).
         */
        finalEnemyState?: CombatEnemySnapshotEntry[];
      };
    }
  // Party Editor
  | { type: "TOGGLE_PARTY_EDITOR_MODAL" }
  | { type: "SET_PARTY_COMPOSITION"; payload: TempPartyMember[] }
  // WHAT CHANGED: Added SET_FULL_PARTY action type.
  // WHY IT CHANGED: To support 'True Deep Cloning' of premade characters.
  // Unlike templates, these characters arrive as fully realized objects.
  // This action allows the state to bypass the 'Character Generator'
  // and inject a complete party snapshot directly into the store.
  | { type: "SET_FULL_PARTY"; payload: PlayerCharacter[] }
  | { type: "ADD_GENERATED_CHARACTER"; payload: PlayerCharacter }
  // Resource Management Actions
  | { type: "ADD_ITEM"; payload: { itemId: string; count?: number } }
  // Appends a fully-formed bespoke Item instance to inventory (unlike ADD_ITEM,
  // which is registry-keyed and cannot carry custom fields like readableContent).
  | { type: "GIVE_ITEM"; payload: { item: Item } }
  // Opens a readable inventory item (a Book carrying readableContent). For the
  // takeable broadsheet keepsake this surfaces the frozen snapshot in the
  // broadsheet modal even after the player has left the town.
  | { type: "READ_ITEM"; payload: { itemId: string } }
  | { type: "ADD_SPELL_CREATED_ITEMS"; payload: { items: Item[] } }
  | { type: "REMOVE_ITEM"; payload: { itemId: string; count?: number } }
  | { type: "MODIFY_GOLD"; payload: { amount: number } }
  | { type: "GRANT_EXPERIENCE"; payload: { amount: number } }
  | {
      type: "MODIFY_PARTY_HEALTH";
      payload: { amount: number; characterIds?: string[] };
    }
  | { type: "CAST_SPELL"; payload: CastSpellPayload }
  // Persist a spell/ability StatusEffect onto a party member OUTSIDE combat.
  // The combat engine only mutates CombatState snapshots, so out-of-combat
  // casts (e.g. the opening-standoff pre-roll buff offer) need this bridge.
  | {
      type: "APPLY_CHARACTER_STATUS_EFFECT";
      payload: {
        characterId: string;
        statusEffect: import("../types/effects.js").StatusEffect;
      };
    }
  | {
      type: "USE_LIMITED_ABILITY";
      payload: { characterId: string; abilityId: string };
    }
  | {
      type: "TOGGLE_PREPARED_SPELL";
      payload: { characterId: string; spellId: string; spellLevels?: Record<string, number>; resetPlan?: boolean };
    }
  | {
      type: "LONG_REST";
      payload?: {
        lodgingRestAdmission?: LodgingRestAdmission;
        deniedCharacterIds?: string[];
        racialRestChoices?: Record<
          string,
          Record<string, import("../types/character.js").RacialRestChoiceData>
        >;
      };
    }
  | { type: "TOGGLE_LONG_REST_MODAL" }
  | { type: "SHOW_LODGING_OFFER"; payload: { offer: LodgingOffer; error?: string } | null }
  | { type: "RESERVE_LODGING"; payload: LodgingOffer }
  | { type: "OPEN_LODGING_REST"; payload: LodgingRestAdmission }
  | { type: "TOGGLE_SHORT_REST_MODAL" }
  // Short rest updates can include healing, Hit Dice pool adjustments, and party-level rest tracking.
  | {
      type: "SHORT_REST";
      payload?: {
        healingByCharacterId?: Record<string, number>;
        hitPointDiceUpdates?: Record<string, HitPointDicePool[]>;
        shortRestTracker?: GameState["shortRestTracker"];
      };
    }
  // Religion Actions
  | { type: "PRAY"; payload: { deityId: string; offering?: number } }
  | { type: "TRIGGER_DEITY_ACTION"; payload: { trigger: string } }
  // NPC Memory Actions
  | {
      type: "UPDATE_NPC_DISPOSITION";
      payload: { npcId: string; amount: number };
    }
  | { type: "ADD_NPC_KNOWN_FACT"; payload: { npcId: string; fact: KnownFact } }
  | {
      type: "UPDATE_NPC_SUSPICION";
      payload: { npcId: string; newLevel: SuspicionLevel };
    }
  | {
      type: "UPDATE_NPC_GOAL_STATUS";
      payload: { npcId: string; goalId: string; newStatus: GoalStatus };
    }
  | { type: "REGISTER_GENERATED_NPC"; payload: { npc: RichNPC } }
  | { type: "PROCESS_GOSSIP_UPDATES"; payload: GossipUpdatePayload }
  | {
      type: "UPDATE_NPC_INTERACTION_TIMESTAMP";
      payload: { npcId: string; timestamp: number };
    }
  | { type: "BATCH_UPDATE_NPC_MEMORY"; payload: GameState["npcMemory"] }
  // NPC Grudge & Bond System (src/systems/social/npcEmotionalMemory.ts).
  // Emotional markers live alongside knownFacts/goals on the same NpcMemory entry,
  // so they are recorded and pruned through the same npcReducer slice.
  | {
      type: "RECORD_NPC_EMOTIONAL_MARKER";
      payload: {
        npcId: string;
        marker: import("../systems/social/npcEmotionalMemory").EmotionalMarker;
      };
    }
  | { type: "PRUNE_NPC_EMOTIONAL_MARKERS"; payload: { gameDay: number } }
  // NPC Reaction Memory (src/systems/social/npcWitnessMemory.ts).
  // What an NPC saw or was told the player did. Recorded on the same NpcMemory
  // entry as emotional markers, because the act and the feeling it caused have
  // to survive together for a later encounter to read either one.
  | {
      type: "RECORD_NPC_WITNESSED_ACT";
      payload: {
        npcId: string;
        act: import("../systems/social/npcWitnessMemory").WitnessedAct;
      };
    }
  | { type: "PRUNE_NPC_WITNESSED_ACTS"; payload: { gameDay: number } }
  // Character Logbook Actions
  | { type: "TOGGLE_LOGBOOK" }
  | { type: "ADD_MET_NPC"; payload: { npcId: string } }
  // Gemini Log
  | { type: "ADD_GEMINI_LOG_ENTRY"; payload: GeminiLogEntry }
  | {
      type: "ADD_OLLAMA_LOG_ENTRY";
      payload: import("../types/index.js").OllamaLogEntry;
    }
  | {
      type: "UPDATE_OLLAMA_LOG_ENTRY";
      payload: {
        id: string;
        response: string;
        model?: string;
        isError?: boolean;
      };
    }
  | { type: "TOGGLE_OLLAMA_LOG_VIEWER" }
  | { type: "TOGGLE_UNIFIED_LOG_VIEWER" }
  | {
      type: "ADD_BANTER_DEBUG_LOG";
      payload: {
        timestamp: Date;
        check: string;
        result: boolean | string;
        details?: string;
      };
    }
  | { type: "CLEAR_BANTER_DEBUG_LOG" }
  | { type: "SET_RATE_LIMIT_ERROR_FLAG" }
  | { type: "SET_DEV_MODEL_OVERRIDE"; payload: string | null }
  // World State Actions
  | { type: "ADD_LOCATION_RESIDUE"; payload: AddLocationResiduePayload }
  | { type: "REMOVE_LOCATION_RESIDUE"; payload: RemoveLocationResiduePayload }
  | {
      type: "REGISTER_DYNAMIC_ENTITY";
      payload:
        | { entityType: "location"; entity: Location }
        | { entityType: "faction"; entity: Faction }
        | { entityType: "npc"; entity: NPC };
    }
  // Links a (usually AI-created) NPC to a location's roster and seeds a neutral
  // player relationship for it. worldReducer writes the location's npcIds;
  // npcReducer seeds the NpcMemory entry. Both run for this action.
  | {
      type: "LINK_NPC_TO_LOCATION";
      payload: { locationId: string; npcId: string };
    }
  | { type: "ADD_WORLD_HISTORY_EVENT"; payload: { event: WorldHistoryEvent } }
  // Living-world chronicle → tavern-gossip bridge: substantial recent town news
  // becomes WorldRumors the TavernGossipSystem already surfaces. The reducer
  // dedups by rumor id, so re-firing the sync is safe.
  | {
      type: "ADD_RUMORS";
      payload: { rumors: import("../types/world.js").WorldRumor[] };
    }
  // Worldforge deltas are append-only save records. Replaying the same delta can
  // happen during generation/load handoffs, so reducers treat the id as the
  // durable de-duplication key.
  | { type: "APPLY_WORLDFORGE_DELTA"; payload: { delta: WorldDelta } }
  // Generated encounter receipts are narrative event history, not terrain
  // deltas. Recording them prevents a deterministic patrol from firing again
  // when the player returns to the same ground scene after combat.
  | {
      type: "RECORD_WORLDFORGE_ENCOUNTER";
      payload: { receipt: WorldforgeEncounterReceipt };
    }
  // Ground positions are tile-local meter anchors for village ground mode. They
  // intentionally do not reuse playerWorldPos because that field uses continent meters.
  | {
      type: "SET_PLAYER_GROUND_POS";
      payload: { position: PlayerGroundPosition | null };
    }
  // Stage 5 (seamless edges): the player walked off the current Locale's edge into
  // an adjacent atlas cell. Re-anchor the canonical cell to the neighbour and seat
  // the player at the entry feet of the new Locale (the opposite edge). The stale
  // playerGroundPos (tied to the old cell) is cleared; the new ground session
  // re-establishes it. NOT a travel commit — no clock cost, no encounter.
  | {
      type: "LOCALE_CROSS_TO_CELL";
      payload: { cellId: number; enterFeet: { x: number; y: number } };
    }
  // SP4 discovery: mark a hidden off-map place revealed (deduped by id).
  | { type: "REVEAL_HIDDEN_SITE"; payload: DiscoveredHiddenSite }
  // Pillar 2, Task 8 (living ecology): mark a dungeon site cleared (deduped by
  // sitePath). Cleared sites stop feeding the danger overlay + raid pressure.
  | { type: "DUNGEON_CLEARED"; payload: { sitePath: string } }
  // Dungeon lifecycle state is keyed by the canonical world-entrance receipt. Entry and retreat
  // are wired today; progress and completion are ready for the future playable-interaction lane
  // but require that lane to supply stable authored ids and an authoritative completion rule.
  | { type: "DUNGEON_ENTERED"; payload: { identity: DungeonIdentity; source?: import("../systems/worldforge/dungeon/world/dungeonSource").DungeonSource } }
  | {
      type: "DUNGEON_PROGRESS_RECORDED";
      payload: { dungeonId: string; progress: DungeonProgressPatch };
    }
  | { type: "DUNGEON_RETREATED"; payload: { dungeonId: string } }
  /** Source-object reach and inventory settlement are validated together by the world owner. */
  | { type: "DUNGEON_OBJECT_INTERACTED"; payload: { dungeonId: string; objectId: string; intent: 'examine' | 'collect' | 'light_torch'; inventoryIndex?: number } }
  | { type: "DUNGEON_COMPLETED"; payload: { dungeonId: string } }
  // Gemini Intelligence Action
  | { type: "ANALYZE_SITUATION" }
  // Dynamic Actions
  | { type: "OPEN_DYNAMIC_MERCHANT" }
  | { type: "HARVEST_RESOURCE" }
  // Game Guide
  | { type: "TOGGLE_GAME_GUIDE" }
  // Ollama Dependency Modal
  | { type: "SHOW_OLLAMA_DEPENDENCY_MODAL" }
  | { type: "HIDE_OLLAMA_DEPENDENCY_MODAL" }
  // Character Update Actions
  | {
      type: "UPDATE_CHARACTER_CHOICE";
      payload: {
        characterId: string;
        choiceType: string;
        choiceId: string;
        secondaryValue?: {
          choices?: LevelUpChoices;
          xpGained?: number;
          isCantrip?: boolean;
        };
      };
    }
  // Quest Actions
  | { type: "OFFER_QUEST"; payload: Quest }
  | { type: "ABANDON_QUEST"; payload: { questId: string; reason: string } }
  | { type: "ACCEPT_QUEST"; payload: Quest }
  | {
      type: "UPDATE_QUEST_OBJECTIVE";
      payload: { questId: string; objectiveId: string; isCompleted: boolean };
    }
  | { type: "COMPLETE_QUEST"; payload: { questId: string } }
  // Travel-provisioning conditions (e.g. 'starving', 'fatigued') applied party-wide
  | { type: "SET_PARTY_CONDITION"; payload: { condition: string } }
  | { type: "CLEAR_PARTY_CONDITION"; payload: { condition: string } }
  // Individual character conditions (e.g. forced march 'exhaustion' on failed Constitution save)
  | { type: "SET_CHARACTER_CONDITION"; payload: { characterId: string; condition: string } }
  | { type: "CLEAR_CHARACTER_CONDITION"; payload: { characterId: string; condition: string } }
  // GG-471: Track elapsed travel minutes toward the next whole-day ration deduction
  | { type: "SET_TRAVEL_MINUTES_REMAINDER"; payload: { minutes: number } }
  | { type: "RECORD_TRAVEL_FATIGUE"; payload: { minutes: number; restCompletedAt: string | null } }
  // Companion Actions
  | { type: "RECORD_COMPANION_POSITION"; payload: { companionId: string; worldSeed: number; locationId: string; position: { xM: number; yM: number; zM: number }; trail?: Array<{ xM: number; yM: number; zM: number }> } }
  | { type: "COMPANION_GOAL_WORK_CHOICE"; payload: { companionId: string; choice: import("../types/companions.js").CompanionGoalWorkChoice } }
  | { type: "DISCUSS_COMPANION_DESTINATION"; payload: import("../types/companions.js").CompanionGoalDestinationSelection }
  | { type: "DISCUSS_COMPANION_RUMOR"; payload: import("../types/companions.js").CompanionRumorSelection }
  | { type: "COMPANION_TRAVEL_CHOICE"; payload: { companionId: string; choice: import("../types/companions.js").CompanionTravelChoice } }
  | { type: "COMPANION_PREPARATION_CHOICE"; payload: { companionId: string; choice: import("../types/companions.js").CompanionPreparationChoice } }
  | {
      type: "UPDATE_COMPANION_APPROVAL";
      payload: {
        companionId: string;
        change: number;
        reason: string;
        source?: string;
      };
    }
  | {
      type: "ADJUST_COMPANION_LOYALTY";
      payload: { companionId: string; delta: number };
    }
  | {
      type: "COMPANION_DESERT";
      payload: { companionId: string; reason?: string };
    }
  | {
      type: "ADD_COMPANION_REACTION";
      payload: { companionId: string; reaction: string };
    }
  | {
      type: "ADD_COMPANION_MEMORY";
      payload: {
        companionId: string;
        memory: import("../types/companions.js").CompanionMemory;
      };
    }
  | {
      type: "ADD_DISCOVERED_FACT";
      payload: {
        companionId: string;
        fact: import("../types/companions.js").DiscoveredFact;
      };
    }
  | {
      type: "ARCHIVE_BANTER";
      payload: import("../types/companions.js").BanterMoment;
    }
  | {
      type: "UPDATE_BANTER_COOLDOWN";
      payload: { banterId: string; timestamp: number };
    }
  // Party Recruitment Actions
  | { type: "RECORD_COMPANION_ARRIVALS"; payload: { worldSeed: number; locationId: string; arrivals: Array<{ companionId: string; journeyId: string; position: { xM: number; yM: number; zM: number } }> } }
  | { type: "SPEND_TRAVEL_PROVISIONS"; payload: { rations: number; water: number; destinationCellId?: number } }
  | { type: "RECRUIT_COMPANION"; payload: RecruitPayload }
  | { type: "DISMISS_PARTY_MEMBER"; payload: { memberId: string } }
  // Notification Actions
  | {
      type: "ADD_NOTIFICATION";
      payload: {
        id?: string;
        type: "success" | "error" | "info" | "warning";
        message: string;
        duration?: number;
      };
    }
  | { type: "REMOVE_NOTIFICATION"; payload: { id: string } }
  // Temple/Religion Actions (legacy scaffolding until temple flow is fully typed)
  | {
      type: "USE_TEMPLE_SERVICE";
      payload: {
        templeId: string;
        deityId: string;
        serviceId?: string;
        cost: number;
        effect: unknown;
      };
    }
  | { type: "REMOVE_GOLD"; payload: number }
  | {
      type: "HEAL_CHARACTER";
      payload: { characterId?: string; amount: number };
    }
  // Quest UI Actions
  | { type: "TOGGLE_QUEST_LOG" }
  // Town notice board visibility (living-world news modal)
  | { type: "SET_NOTICE_BOARD_VISIBLE"; payload: boolean }
  // Town broadsheet visibility (living-world newspaper modal)
  | { type: "SET_BROADSHEET_VISIBLE"; payload: boolean; readingPlace?: GameState["broadsheetReadingPlace"] }
  // Notoriety Actions
  | {
      type: "COMMIT_CRIME";
      payload: {
        type: CrimeType;
        locationId: string;
        severity: number;
        witnessed: boolean;
      };
    }
  | { type: "LOWER_HEAT"; payload: { amount: number; locationId?: string } }
  | {
      type: "INCREMENT_LOCAL_HEAT";
      payload: { locationId: string; amount: number };
    }
  // Thieves Guild Actions
  | { type: "TOGGLE_THIEVES_GUILD" }
  | { type: "TOGGLE_THIEVES_GUILD_SAFEHOUSE" }
  | { type: "JOIN_GUILD"; payload: { guildId: string } }
  | { type: "ACCEPT_GUILD_JOB"; payload: { job: GuildJob } }
  | {
      type: "COMPLETE_GUILD_JOB";
      payload: {
        jobId: string;
        success: boolean;
        rewardGold: number;
        rewardRep: number;
      };
    }
  | { type: "ABANDON_GUILD_JOB"; payload: { jobId: string } }
  | {
      type: "USE_GUILD_SERVICE";
      payload: { serviceId: string; cost: number; description: string };
    }
  | { type: "SET_AVAILABLE_GUILD_JOBS"; payload: { jobs: GuildJob[] } }
  // Heist Actions
  | {
      type: "START_HEIST_PLANNING";
      payload: {
        targetLocationId: string;
        leaderId: string;
        guildJobId?: string;
      };
    }
  | { type: "ADD_HEIST_INTEL"; payload: { intel: HeistIntel } }
  | { type: "SELECT_HEIST_APPROACH"; payload: { approachType: string } }
  | { type: "ADVANCE_HEIST_PHASE" }
  | {
      type: "PERFORM_HEIST_ACTION";
      payload: {
        actionDifficulty: number;
        description: string;
        success: boolean;
        alertChange: number;
        skillCheckResult?: string;
      };
    }
  | { type: "ABORT_HEIST" }
  // Identity & Intrigue Actions
  | { type: "CREATE_ALIAS"; payload: CreateAliasPayload }
  | { type: "EQUIP_DISGUISE"; payload: EquipDisguisePayload }
  | { type: "REMOVE_DISGUISE" }
  | { type: "LEARN_SECRET"; payload: LearnSecretPayload }
  | { type: "APPLY_LEVERAGE"; payload: ApplyLeveragePayload }
  // Castellan: Legacy & Stronghold Actions
  | { type: "INIT_LEGACY"; payload: { familyName?: string } }
  | {
      type: "ADD_LEGACY_TITLE";
      payload: { title: string; description: string; grantedBy?: string };
    }
  | {
      type: "ADD_LEGACY_MONUMENT";
      payload: {
        name: string;
        description: string;
        locationId: string;
        cost: number;
      };
    }
  | {
      type: "REGISTER_HEIR";
      payload: {
        name: string;
        relation: string;
        age: number;
        heirClass?: string;
      };
    }
  | {
      type: "FOUND_STRONGHOLD";
      payload: { name: string; type: StrongholdType; locationId: string };
    }
  | {
      type: "RECRUIT_STAFF";
      payload: { strongholdId: string; name: string; role: StaffRole };
    }
  | { type: "FIRE_STAFF"; payload: { strongholdId: string; staffId: string } }
  | {
      type: "PURCHASE_UPGRADE";
      payload: { strongholdId: string; upgradeId: string };
    }
  | {
      type: "START_STRONGHOLD_MISSION";
      payload: {
        strongholdId: string;
        staffId: string;
        type: MissionType;
        difficulty: number;
        description: string;
      };
    }
  // Dialogue Actions
  | { type: "START_DIALOGUE_SESSION"; payload: { npcId: string; contactStatus?: 'first-meeting' | 'returning' } }
  | { type: "UPDATE_DIALOGUE_SESSION"; payload: { session: DialogueSession } }
  | {
      type: "DISCUSS_TOPIC";
      payload: { topicId: string; npcId: string; date: number };
    }
  | { type: "END_DIALOGUE_SESSION" }
  // World fact store (DIAL-002/DIAL-004): durable cross-NPC unlock knowledge.
  // Dispatched by dialogue outcomes (and any future system granting the player
  // world knowledge); handled by factReducer.
  | {
      type: "LEARN_WORLD_FACT";
      payload: { fact: import("../types/facts.js").LearnWorldFactInput };
    }
  // Unlock-flag registry (DIAL-004). These are the boolean half of the SAME
  // durable store LEARN_WORLD_FACT writes (GameState.worldFacts) — flags live
  // under the reserved `unlock:` key namespace, so no second state slice and no
  // save migration. Dispatched by dialogue `set_flag` effects (see
  // `unlockActionsFromDialogueEffects`) and by any system granting a permanent
  // unlock; handled by factReducer.
  | {
      type: "SET_UNLOCK_FLAG";
      payload: { flag: string } & import("../systems/dialogue/unlockRegistry.js").SetUnlockFlagOptions;
    }
  // Clearing is scoped to the `unlock:` namespace only; ordinary world facts
  // stay permanent. Used for timed/revocable access and debug resets.
  | {
      type: "CLEAR_UNLOCK_FLAG";
      payload: { flag: string };
    }
  // Ritual Actions
  | { type: "START_RITUAL"; payload: RitualState }
  // Ritual advancement now accepts seconds, minutes, or rounds so whichever
  // system is driving time can hand off its native unit without local guesswork.
  | {
      type: "ADVANCE_RITUAL";
      payload: { seconds?: number; minutes?: number; rounds?: number };
    }
  | { type: "INTERRUPT_RITUAL"; payload: { event: RitualEvent } }
  | {
      type: "COMPLETE_RITUAL";
      payload?: { result?: { [key: string]: unknown } };
    }
  // Naval Actions
  | { type: "NAVAL_INITIALIZE_FLEET" }
  | {
      type: "NAVAL_PURCHASE_STARTER_SHIP";
      payload?: { name?: string; type?: ShipType; cost?: number };
    }
  | {
      type: "NAVAL_START_VOYAGE";
      payload: { destinationId: string; distance: number; danger?: number };
    }
  | { type: "NAVAL_ADVANCE_VOYAGE" }
  | { type: "NAVAL_RECRUIT_CREW"; payload: { role: CrewRole } }
  | { type: "NAVAL_REPAIR_SHIP"; payload: { amount: number; cost: number } }
  | { type: "NAVAL_SET_ACTIVE_SHIP"; payload: { shipId: string } }
  | { type: "NAVAL_SET_KNOWN_PORTS"; payload: { ports: string[] } }
  | { type: "NAVAL_CLEAR_VOYAGE" }
  | { type: "NAVAL_CLEAR_SEA_ENCOUNTER" }
  | { type: "TOGGLE_NAVAL_DASHBOARD" }
  | { type: "TOGGLE_TRADE_ROUTE_DASHBOARD" }
  | { type: "TOGGLE_INVESTMENT_BOARD" }
  | { type: "TOGGLE_COMMERCE_DESK" }
  | { type: "TOGGLE_SALVAGE_MODAL" }
  | { type: "TOGGLE_BANK_MODAL" }
  | { type: "TOGGLE_REAL_ESTATE_MODAL" }
  | { type: "TOGGLE_SHOP_MODAL" }
  | { type: "TOGGLE_TRADE_ROUTE_MODAL" }
  // Economy & Investment Actions
  | {
      type: "INVEST_IN_CARAVAN";
      payload: { tradeRouteId: string; goldAmount: number };
    }
  | { type: "COLLECT_INVESTMENT"; payload: { investmentId: string } }
  | {
      type: "TAKE_LOAN";
      payload: {
        lenderId: string;
        factionId?: string;
        amount: number;
        interestRate: number;
        durationDays: number;
      };
    }
  | { type: "REPAY_LOAN"; payload: { investmentId: string; amount: number } }
  | {
      type: "SPECULATE_ON_GOODS";
      payload: {
        goodCategory: string;
        quantity: number;
        regionId: string;
        buyPrice: number;
      };
    }
  | {
      type: "SELL_SPECULATION";
      payload: { investmentId: string; regionId: string };
    }
  | { type: "TOGGLE_ECONOMY_LEDGER" }
  | { type: "TOGGLE_COURIER_POUCH" }
  // Business Actions
  | {
      type: "FOUND_BUSINESS";
      payload: {
        strongholdId: string;
        businessType: import("../types/business.js").BusinessType;
      };
    }
  | {
      type: "SET_BUSINESS_PRICES";
      payload: { businessId: string; priceMultiplier: number };
    }
  | {
      type: "SIGN_SUPPLY_CONTRACT";
      payload: {
        businessId: string;
        contract: import("../types/business.js").SupplyContract;
      };
    }
  | {
      type: "CANCEL_SUPPLY_CONTRACT";
      payload: { businessId: string; contractId: string };
    }
  // World Business Actions (NPC-owned & acquisition)
  | {
      type: "REGISTER_WORLD_BUSINESS";
      payload: { business: import("../types/business.js").WorldBusiness };
    }
  | {
      type: "BEGIN_BUSINESS_MARKET_VISIT";
      payload: { businessId: string; plan: import("../systems/economy/businessMarketVisit").BusinessMarketPlan; observedAt: number };
    }
  | {
      type: "ADVANCE_BUSINESS_MARKET_VISIT";
      payload: { businessId: string; visitId: string; revision: number;
        observation: import("../systems/economy/businessMarketVisit").BusinessMarketObservation; observedAt: number };
    }
  | {
      type: "REPLAN_BUSINESS_MARKET_VISIT";
      payload: { businessId: string; visitId: string; revision: number;
        proposal: import("../systems/economy/businessMarketVisit").BusinessMarketDetour; observedAt: number };
    }
  | {
      type: "DEBIT_BUSINESS_STOCK";
      payload: { businessId: string; itemId: string; quantity?: number };
    }
  | {
      type: "PURCHASE_BUSINESS";
      payload: { businessId: string; negotiatedPrice: number };
    }
  | {
      type: "COERCE_BUSINESS_SALE";
      payload: { businessId: string; discountPercent: number };
    }
  | {
      type: "CREATE_PARTNERSHIP";
      payload: {
        businessId: string;
        investmentAmount: number;
        playerSharePercent: number;
      };
    }
  | {
      type: "BUYOUT_PARTNER";
      payload: { businessId: string; buyoutPrice: number };
    }
  | {
      type: "ACCEPT_FACTION_GRANT";
      payload: {
        factionId: string;
        locationId: string;
        businessType: import("../types/business.js").BusinessType;
      };
    }
  | {
      type: "FOUND_STANDALONE_BUSINESS";
      payload: {
        locationId: string;
        businessType: import("../types/business.js").BusinessType;
      };
    }
  | { type: "ASSIGN_MANAGER"; payload: { businessId: string; npcId: string } }
  | { type: "REMOVE_MANAGER"; payload: { businessId: string } }
  | { type: "MANAGE_BUSINESS"; payload: { businessId: string } }
  | { type: "DISSOLVE_PARTNERSHIP"; payload: { businessId: string } }
  // Crafting Actions
  | { type: "INIT_CRAFTING_STATE"; payload: { toolProficiencies: string[] } }
  | { type: "LEARN_RECIPE"; payload: { recipeId: string } }
  | { type: "ADD_CRAFTING_XP"; payload: { amount: number } }
  | {
      type: "UPDATE_CRAFTING_STATS";
      payload: {
        quality: import("../types/crafting.js").CraftingQuality;
        category: CraftingCategory;
        isNat20: boolean;
      };
    }
  | { type: "UNLOCK_ACHIEVEMENT"; payload: { achievementId: string } }
  | { type: "SET_CRAFTING_LOCATION"; payload: { locationId: string } }
  // Interactive Conversation Actions
  | {
      type: "START_CONVERSATION";
      payload: {
        companionIds: string[];
        initialMessage?: import("../types/conversation.js").ConversationMessage;
        initialMessages?: import("../types/conversation.js").ConversationMessage[];
        kind?: "companion" | "situation";
        npcParticipants?: import("../types/conversation.js").ConversationNpcParticipant[];
      };
    }
  // Opening-situation entry actions (GAME-ENTRY-SITUATION)
  | { type: "BEGIN_OPENING_SITUATION" }
  | {
      type: "RESOLVE_OPENING_SITUATION";
      payload: import("../systems/gameEntry/types.js").OpeningSituation;
    }
  | { type: "FAIL_OPENING_SITUATION"; payload: string }
  // Lets the player dismiss a failed generated opening and continue normal play
  // without creating a fake fallback situation.
  | { type: "SKIP_OPENING_SITUATION" }
  | { type: "RESET_OPENING_SITUATION" }
  // Opening-scene illustration lifecycle (async, fire-and-forget; never blocks play).
  | { type: "SCENE_IMAGE_REQUEST_START" }
  | { type: "SCENE_IMAGE_REQUEST_SUCCESS"; payload: { url: string } }
  | { type: "SCENE_IMAGE_REQUEST_ERROR"; payload: { error: string } }
  | {
      type: "INITIALIZE_COMPANION_WORLD_PRESENCE";
      payload: { activities: import("../types/companions.js").CompanionPublicActivity[]; npcs: import("../types/world.js").RichNPC[] };
    }
  | {
      type: "PLACE_SITUATION_NPCS";
      payload: { npcs: import("../types/world.js").RichNPC[] };
    }
  | {
      type: "ADD_CONVERSATION_MESSAGE";
      payload: import("../types/conversation.js").ConversationMessage;
    }
  | { type: "SET_CONVERSATION_PENDING"; payload: boolean }
  | { type: "END_CONVERSATION" }
  // Lockpicking Modal Actions
  | { type: "TOGGLE_LOCKPICKING_MODAL" }
  | {
      type: "OPEN_LOCKPICKING_MODAL";
      payload: import("../systems/puzzles/types.js").Lock;
    }
  | { type: "CLOSE_LOCKPICKING_MODAL" }
  // Puzzle Runtime Modal Actions
  | { type: "OPEN_PUZZLE_RUNTIME"; payload: Puzzle }
  | { type: "CLOSE_PUZZLE_RUNTIME" }
  // Advances the active puzzle immutably through the reducer pipeline instead
  // of mutating state.activePuzzle in place inside PuzzleRuntimeModal (WF-G231).
  | { type: "PUZZLE_ATTEMPT"; payload: { puzzleId: string; input: string } }
  // Dice Roller Actions
  | { type: "TOGGLE_DICE_ROLLER" }
  | { type: "TOGGLE_DIVINE_FAVOR" }
  | { type: "TOGGLE_ORGANIZATION_DASHBOARD" }
  | { type: "UPDATE_ORGANIZATION"; payload: import('../types/organizations').Organization }
  | { type: "SET_VISUAL_DICE_ENABLED"; payload: boolean }
  | { type: "RESTART_WITH_PROCEDURAL_PARTY"; payload: PlayerCharacter[] }
  // Journal Actions
  | { type: "INIT_JOURNAL_STATE" }
  // The runtime producer can send a lightweight prompt; the reducer fills the
  // rest from the live journal state so queued quest events stay attached to
  // the visible entry that is actually created in play.
  | {
      type: "ADD_JOURNAL_ENTRY";
      payload: Partial<import("../types/journal.js").JournalEntry>;
    }
  | {
      type: "UPDATE_JOURNAL_ENTRY";
      payload: {
        entryId: string;
        updates: Partial<import("../types/journal.js").JournalEntry>;
      };
    }
  | {
      type: "LOG_JOURNAL_EVENT";
      payload: import("../types/journal.js").JournalEvent;
    }
  | { type: "CLEAR_PENDING_EVENTS" }
  | { type: "INCREMENT_SESSION" }
  // 3D World Transition (world-3d-ui)
  | { type: "SET_PLAYER_WORLD_POS"; payload: PlayerWorldPosition }
  | { type: "CLEAR_PLAYER_WORLD_POS" }
  | { type: "SET_ENTRY_3D_ANCHOR"; payload: Entry3DAnchor }
  | { type: "CLEAR_ENTRY_3D_ANCHOR" }
  // Native Atlas descent stores only its compact deterministic address. The
  // object-rich runtime receipt remains App-owned and never enters save JSON.
  | { type: "SET_ATLAS_GROUND_ADDRESS"; payload: AtlasGroundAddress | null }
  | { type: "SET_WORLD_VIEW_MODE"; payload: WorldViewMode }
  | { type: "SET_MAP_SURFACE"; payload: MapSurface };

/**
 * Crafting bench action contract (ui-features:G3).
 *
 * WHAT: derived views over `AppAction` naming the exact actions the alchemy
 * bench is allowed to dispatch. `CraftingReducerAction` is the six crafting-owned
 * actions handled by `craftingReducer`; `CraftingSideEffectAction` is the four
 * inventory/economy/time actions that `generateCraftingActions` and
 * `generateBatchCraftActions` emit for the bench to forward.
 *
 * WHY: those two generators return `{ type: string; payload: unknown }[]`, so
 * `AlchemyBenchPanel` had to widen every element with a cast before dispatching.
 * The cast silenced the union: a renamed payload field (`count` -> `quantity`)
 * or a misspelled action type compiled clean and was then silently dropped by the
 * reducer at runtime. Naming the subset here gives the panel, the generators and
 * the contract test one declared shape to check against. The matching runtime
 * guard lives in `src/state/craftingActionContract.ts` so this module stays
 * type-only.
 *
 * PRESERVED: nothing is narrowed or removed from `AppAction`. These are derived
 * views, so a future crafting action added to the union above only needs its type
 * name listed here to join the contract.
 */
export type CraftingReducerAction = Extract<
  AppAction,
  {
    type:
      | "INIT_CRAFTING_STATE"
      | "LEARN_RECIPE"
      | "ADD_CRAFTING_XP"
      | "UPDATE_CRAFTING_STATS"
      | "UNLOCK_ACHIEVEMENT"
      | "SET_CRAFTING_LOCATION";
  }
>;

/**
 * Non-crafting actions the crafting engines emit as part of a craft: material
 * consumption, gold cost, elapsed time, and the produced item.
 */
export type CraftingSideEffectAction = Extract<
  AppAction,
  { type: "ADD_ITEM" | "REMOVE_ITEM" | "MODIFY_GOLD" | "ADVANCE_TIME" }
>;

/** Every action shape the alchemy bench may dispatch. */
export type CraftingBenchAction =
  | CraftingReducerAction
  | CraftingSideEffectAction;

