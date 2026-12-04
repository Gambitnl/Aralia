// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 28/10/2026, 13:17:07
 * Dependents: components/Combat/BattlefieldSourceGap.tsx, hooks/actions/actionHandlers.ts, hooks/actions/handleNpcInteraction.ts, hooks/actions/handleResourceActions.ts, systems/combat/fightInPlace/activeGroundCombatSession.ts, systems/combat/fightInPlace/authoredTownWatchSourceGap.ts, systems/combat/unsupportedBattlefieldSources.ts, systems/travel/partyMeal.ts, systems/worldforge/dungeon/world/dungeonCombat.ts, types/index.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { EquipmentSlotType, Item } from './items.js';
import type { LodgingOffer } from './rest';
import { Monster, Location, VillageActionContext, DiscoveryResidue, GoalStatus, GossipUpdatePayload } from './world.js';
import { Quest } from './quests.js';
import { TempPartyMember, PlayerCharacter, HitPointDiceSpendMap, LevelUpChoices } from './character.js';
import { Faction } from './factions.js';
import { DialogueSession } from './dialogue.js';
import type { Lock, Puzzle } from '../systems/puzzles/types.js';
import type {
  BattleMapData,
  CombatCharacter,
  WorldforgeCombatantSource,
} from './combat.js';

// -----------------------------------------------------------------------------
// Actions & payloads
// -----------------------------------------------------------------------------

export interface CastSpellSource {
  type: 'racial';
  /**
   * If true, and no racial resource is available, allow falling back to spell slots.
   * Useful for traits that can alternatively be cast with class spell slots.
   */
  allowSlotFallback?: boolean;
}

export interface CastSpellPayload {
  characterId: string;
  spellLevel: number;
  spellId?: string;
  castSource?: CastSpellSource;
  materialComponentItemIdToConsume?: string;
  /**
   * Present when the cast comes from the spellbook OUTSIDE combat.
   * The CAST_SPELL handler then applies the spell's out-of-combat effects
   * (healing, buffs) to the named party member after deducting the slot.
   */
  outOfCombat?: { targetCharacterId: string;
    /** Explicit contained-water choice, tied to the exact reviewed owned item. */
    water?: {mode:'create'|'destroy';inventoryIndex:number;sourceItem:Item;castId:string};
    /** Reviewed own held object; another person's equipment is never inferred. */
    light?: {slot:'MainHand'|'OffHand';sourceItem:Item;castId:string;color:string};
  };
}

export type ActionType =
  | 'move'
  | 'look_around'
  | 'talk'
  | 'take_item'
  | 'USE_ITEM'
  | 'USE_HEALERS_KIT'
  | 'custom'
  | 'ask_oracle'
  | 'toggle_map'
  | 'toggle_three_d'
  | 'toggle_auto_save'
  | 'cycle_combat_difficulty'
  | 'cycle_rules_edition'
  | 'toggle_save_scum'
  | 'gemini_custom_action'
  | 'save_game'
  | 'go_to_main_menu'
  | 'toggle_dev_menu'
  | 'toggle_party_editor'
  | 'toggle_party_overlay'
  | 'toggle_gemini_log_viewer'
  | 'TOGGLE_NPC_TEST_MODAL'
  | 'TOGGLE_DISCOVERY_LOG'
  | 'TOGGLE_GLOSSARY_VISIBILITY'
  | 'TOGGLE_LOGBOOK'
  | 'TOGGLE_COMMERCE_DESK'
  | 'TOGGLE_INVESTMENT_BOARD'
  | 'TOGGLE_TRADE_ROUTE_DASHBOARD'
  | 'TOGGLE_SALVAGE_MODAL'
  | 'TOGGLE_BANK_MODAL'
  | 'TOGGLE_REAL_ESTATE_MODAL'
  | 'TOGGLE_SHOP_MODAL'
  | 'TOGGLE_TRADE_ROUTE_MODAL'
  | 'ADD_MET_NPC'
  | 'EQUIP_ITEM'
  | 'UNEQUIP_ITEM'
  | 'DROP_ITEM'
  | 'SET_LOADING'
  | 'GENERATE_ENCOUNTER'
  | 'TRIGGER_AI_ENCOUNTER'
  | 'SHOW_ENCOUNTER_MODAL'
  | 'HIDE_ENCOUNTER_MODAL'
  | 'START_BATTLE_MAP_ENCOUNTER'
  | 'END_BATTLE'
  | 'CAST_SPELL'
  | 'USE_LIMITED_ABILITY'
  | 'LONG_REST'
  | 'REQUEST_LODGING'
  | 'BOOK_LODGING'
  | 'TOGGLE_LONG_REST_MODAL'
  | 'TOGGLE_SHORT_REST_MODAL'
  | 'SHORT_REST'
  | 'TOGGLE_PREPARED_SPELL'
  | 'UPDATE_NPC_GOAL_STATUS'
  | 'PROCESS_GOSSIP_UPDATES'
  | 'ADD_LOCATION_RESIDUE'
  | 'REMOVE_LOCATION_RESIDUE'
  | 'QUICK_TRAVEL'
  | 'OPEN_MERCHANT'
  | 'CLOSE_MERCHANT'
  | 'BUY_ITEM'
  | 'SELL_ITEM'
  | 'OPEN_DYNAMIC_MERCHANT' // New
  | 'OPEN_TEMPLE' // New
  | 'CLOSE_TEMPLE' // New
  | 'USE_TEMPLE_SERVICE' // New
  | 'OPEN_LOCKPICKING_MODAL'
  | 'OPEN_PUZZLE_RUNTIME'
  | 'PUZZLE_ATTEMPT'
  | 'HARVEST_RESOURCE' // New
  | 'SEARCH_AREA' // Wilderness forage on procedural coord_ tiles
  | 'BARTER_ITEMS' // New
  | 'HAGGLE_ITEM' // New
  | 'ANALYZE_SITUATION'
  | 'wait'
  | 'TOGGLE_GAME_GUIDE'
  | 'UPDATE_CHARACTER_CHOICE'
  | 'ACCEPT_QUEST'
  | 'UPDATE_QUEST_OBJECTIVE'
  | 'COMPLETE_QUEST'
  | 'TOGGLE_QUEST_LOG'
  | 'TOGGLE_CHARACTER_SHEET'
  | 'PRAY'
  | 'AUTO_EQUIP'
  | 'TOGGLE_THIEVES_GUILD'
  | 'REGISTER_DYNAMIC_ENTITY'
  | 'ATTUNE_ITEM'
  | 'UNATTUNE_ITEM'
  | 'TOGGLE_ITEM_JUNK'
  | 'MOVE_ITEM_TO_CONTAINER'
  | 'SELL_ALL_JUNK'
  | 'START_DIALOGUE_SESSION'
  | 'UPDATE_DIALOGUE_SESSION'
  | 'END_DIALOGUE_SESSION'
  | 'SET_DEV_MODE_ENABLED'
  // Town notice board (opens the living-world news modal for the tracked town)
  | 'OPEN_NOTICE_BOARD'
  // Town broadsheet (opens the living-world newspaper for the tracked town)
  | 'OPEN_BROADSHEET'
  // Take a frozen broadsheet keepsake into inventory (snapshots the tracked town's news)
  | 'TAKE_BROADSHEET'
  // Read a readable inventory item (Book with readableContent) — opens its snapshot
  | 'READ_ITEM';

/**
 * Metadata for actions to control UI behavior like loading spinners.
 */
export interface ActionMetadata {
  /** If true, this action is a UI toggle and should NOT trigger the global loading spinner. */
  isUiToggle?: boolean;
  /** If true, the handler for this action manages its own loading state. */
  managesLoading?: boolean;
}

/**
 * Registry of action behavior metadata.
 */
export const ACTION_METADATA: Partial<Record<ActionType, ActionMetadata>> = {
  toggle_map: { isUiToggle: true },
  TOGGLE_LONG_REST_MODAL: { isUiToggle: true },
  REQUEST_LODGING: { managesLoading: true },
  BOOK_LODGING: { managesLoading: true },
  TOGGLE_SHORT_REST_MODAL: { isUiToggle: true },
  toggle_three_d: { isUiToggle: true },
  toggle_auto_save: { isUiToggle: true },
  cycle_combat_difficulty: { isUiToggle: true },
  cycle_rules_edition: { isUiToggle: true },
  toggle_save_scum: { isUiToggle: true },
  toggle_dev_menu: { isUiToggle: true },
  toggle_gemini_log_viewer: { isUiToggle: true },
  TOGGLE_DISCOVERY_LOG: { isUiToggle: true },
  TOGGLE_GLOSSARY_VISIBILITY: { isUiToggle: true },
  HIDE_ENCOUNTER_MODAL: { isUiToggle: true },
  SHOW_ENCOUNTER_MODAL: { isUiToggle: true },
  toggle_party_editor: { isUiToggle: true },
  toggle_party_overlay: { isUiToggle: true },
  TOGGLE_NPC_TEST_MODAL: { isUiToggle: true },
  TOGGLE_LOGBOOK: { isUiToggle: true },
  TOGGLE_COMMERCE_DESK: { isUiToggle: true },
  TOGGLE_INVESTMENT_BOARD: { isUiToggle: true },
  TOGGLE_TRADE_ROUTE_DASHBOARD: { isUiToggle: true },
  TOGGLE_SALVAGE_MODAL: { isUiToggle: true },
  TOGGLE_BANK_MODAL: { isUiToggle: true },
  TOGGLE_REAL_ESTATE_MODAL: { isUiToggle: true },
  TOGGLE_SHOP_MODAL: { isUiToggle: true },
  TOGGLE_TRADE_ROUTE_MODAL: { isUiToggle: true },
  CLOSE_MERCHANT: { isUiToggle: true },
  BUY_ITEM: { isUiToggle: true },
  SELL_ITEM: { isUiToggle: true },
  TOGGLE_GAME_GUIDE: { isUiToggle: true },
  TOGGLE_QUEST_LOG: { isUiToggle: true },
  TOGGLE_CHARACTER_SHEET: { isUiToggle: true },
  SET_DEV_MODE_ENABLED: { isUiToggle: true },
  OPEN_LOCKPICKING_MODAL: { isUiToggle: true },
  OPEN_PUZZLE_RUNTIME: { isUiToggle: true },
  PUZZLE_ATTEMPT: { isUiToggle: true },
  UPDATE_QUEST_OBJECTIVE: { isUiToggle: true },
  UPDATE_NPC_GOAL_STATUS: { isUiToggle: true },
  UPDATE_CHARACTER_CHOICE: { isUiToggle: true },
  ATTUNE_ITEM: { isUiToggle: true },
  UNATTUNE_ITEM: { isUiToggle: true },
  TOGGLE_ITEM_JUNK: { isUiToggle: true },
  MOVE_ITEM_TO_CONTAINER: { isUiToggle: true },
  SELL_ALL_JUNK: { isUiToggle: true },
  // Actions that manage their own loading state
  save_game: { managesLoading: true },
  GENERATE_ENCOUNTER: { managesLoading: true },
  OPEN_MERCHANT: { managesLoading: true },
  OPEN_DYNAMIC_MERCHANT: { managesLoading: true },
  // Synchronous equipment reducers leave loading cleanup to the shared action boundary.
  EQUIP_ITEM: { managesLoading: false },
  UNEQUIP_ITEM: { managesLoading: false },
  DROP_ITEM: { managesLoading: true },
  // Item settlement is synchronous; the common action boundary releases the controls.
  USE_ITEM: { managesLoading: false },
  HARVEST_RESOURCE: { managesLoading: true },
  BARTER_ITEMS: { managesLoading: true },
  // Negotiation awaits attendance but owns no separate spinner lifecycle.
  HAGGLE_ITEM: { managesLoading: false },
};

export interface MerchantActionPayload {
  merchantId?: string; // Optional for some local contexts
  interactorId?: string; // Which party member is talking
  strategy?: 'persuade' | 'intimidate' | 'insight' | 'appraise' | 'barter' | 'deceive' | 'lore_check';
  priceMultiplier?: number; // Applied to item cost after successful haggle

  transaction?: {
    buy?: { item: Item; cost: number; quantity?: number };
    sell?: { itemId: string; value: number; quantity?: number; inventoryIndex?: number; inventoryItem?: Item };
    barter?: { offeredItemIds: string[]; requestedItemIds: string[]; goldOffset: number };
  };
}

export interface EquipItemPayload {
  itemId: string;
  characterId: string;
  /** The clicked owned source; legacy ID-only callers keep their existing selection. */
  inventoryIndex?: number;
  /** Reject a stale row after another action has replaced or shifted its source. */
  inventoryItem?: Item;
}
export interface UnequipItemPayload {
  slot: EquipmentSlotType;
  characterId: string;
}
export interface UseItemPayload {
  itemId: string;
  characterId: string;
  inventoryIndex?: number;
  light?: { action: 'extinguish'; sourceId: string };
  /** Explicit one-bundle opening; the raw source reference rejects stale or
   * repeated clicks even when another identical sealed unit remains. */
  unpack?: { sourceItem: Item; openingId: string };
  /** Explicitly confirmed coupled meal; references reject stale selected sources. */
  meal?: { rationIndex: number; rationItem: Item; waterIndex: number; waterItem: Item; partyIds: string[] };
}
/**
 * Utilize action with a Healer's Kit. The user spends one of the kit's ten
 * uses; the target is the creature being stabilized or tended. Resolution
 * lives in src/systems/healing/healersKit.ts.
 */
export interface UseHealersKitPayload {
  /** Character taking the Utilize action. */
  userCharacterId: string;
  /** Creature being stabilized or tended. */
  targetCharacterId: string;
}

export interface DropItemPayload {
  itemId: string;
  characterId: string;
}

export interface AddLocationResiduePayload {
  locationId: string;
  residue: DiscoveryResidue;
}

export interface RemoveLocationResiduePayload {
  locationId: string;
}

export interface SetLoadingPayload {
  isLoading: boolean;
  message?: string | null;
}

export interface QuestOffer {
  /**
   * Minimal dialogue-to-quest handoff payload.
   *
   * Dialogue outcomes only name the quest they are offering; action handlers
   * resolve that id through the existing quest registry so NPC dialogue does
   * not have to duplicate full quest objects or invent a second quest shape.
   */
  questId: string;
}

export interface GroundingChunk {
  web: {
    uri: string;
    title: string;
  };
}

export interface ShowEncounterModalPayload {
  encounter?: Monster[];
  sources?: GroundingChunk[];
  error?: string;
  partyUsed?: TempPartyMember[];
}

/**
 * Structured explanation for a production encounter that cannot supply its
 * real WorldForge battlefield. The action boundary carries this record into
 * CombatView so the fail-closed screen can name the exact encounter and source
 * facts that are missing instead of showing a generic placeless-combat error.
 */
export interface BattlefieldSourceGapReason {
  /** Stable diagnostic code for inventory, tests, and deterministic fixtures. */
  code: string;
  /** Player-readable encounter class, such as a wanted watch confrontation. */
  encounterLabel: string;
  /** The authored location that needs a canonical WorldForge mapping. */
  locationLabel: string;
  /** Source facts required before tactical play can start honestly. */
  missingSourceFacts: string[];
  /** Complete human-readable reason; must never suggest substitute terrain. */
  detail: string;
}

export interface StartBattleMapEncounterPayload {
  monsters: Monster[];
  /**
   * Declares that production combat is intentionally withheld. A source-gap
   * payload is mutually exclusive with monsters, prepared combatants, source
   * identities, and extracted terrain; the encounter launcher enforces that
   * invariant before dispatch.
   */
  sourceGap?: BattlefieldSourceGapReason;
  /**
   * Combat-ready enemy instances can be prepared by the action layer so the
   * root reducer does not need to import the full combat utility stack during
   * the main-menu startup path.
   */
  combatants?: CombatCharacter[];
  /**
   * Optional source identities in the same flattened order as the encounter
   * roster. The encounter bridge attaches them after bestiary construction so
   * generated-world roles and positions survive into combat diagnostics.
   */
  combatantWorldSources?: WorldforgeCombatantSource[];
  /**
   * Tactical projection of the encounter's real WorldForge location. The field
   * remains optional at the action boundary so incomplete encounter classes can
   * reach the visible source-gap state, but production CombatView never replaces
   * an omission with procedural terrain.
   */
  extractedBattleMap?: BattleMapData;
}

export interface QuickTravelPayload {
  destination: { x: number; y: number };
  durationSeconds: number;
  orderedPath?: Array<{ x: number; y: number }>;
  stepDurationsSeconds?: number[];
  encounterChancePerStep?: number;
  stepDelayMs?: number;
}

export interface StartGameSuccessPayload {
  character: PlayerCharacter;
  dynamicLocationItemIds: Record<string, string[]>;
  initialLocationDescription: string;
  // The logical location id the player spawns at — the WF-derived spawn tile's
  // own `locationId`, or its `coord_<x>_<y>` id. Lets the engine report where the
  // player actually stands (matching the relocated world marker) instead of the
  // generic legacy 'clearing'. Omitted by dev/skip flows ⇒ falls back to it.
  initialLocationId?: string;
  initialActiveDynamicNpcIds: string[] | null;
  startingInventory: Item[];
  worldHistory?: import('./history.js').WorldHistory;
  // The seed used to generate this game's world. Passed explicitly so the seed
  // stored in game state is guaranteed to match the one used to build mapData
  // and worldHistory, rather than relying on a separately-set state field.
  worldSeed?: number;
  // The town the player chose at Start Point Selection (name + region), so the
  // opening scene + home town reflect the choice. Omitted by dev/skip flows.
  startTownName?: string;
  startTownRegion?: string;
  // Cell-native 3D entry anchor (chosen burg's cell + pixel position), set
  // atomically with the spawn so the first 3D entry frames the town. Null/omitted
  // ⇒ no exact anchor (dev/skip flows fall back to the legacy tile entry).
  entry3DAnchor?: import('./state.js').Entry3DAnchor | null;
  // Canonical player presence (cell-native world, Stage 2): the chosen spawn's
  // atlas cell + Locale position, threaded atomically with the spawn so the source
  // of truth agrees with `entry3DAnchor` from frame one. Omitted ⇒ the reducer
  // derives the cell from `initialLocationId` (with a null Locale position; feet
  // come from the ground session).
  playerCell?: import('./state.js').PlayerCell | null;
}

export type Action =
  | { type: 'move'; payload: { query?: string; geminiPrompt?: string }; label?: string; targetId?: string }
  | { type: 'look_around'; payload?: { query?: string }; label?: string }
  | { type: 'talk'; payload: { targetNpcId?: string; query?: string; isEgregious?: boolean; questOffer?: QuestOffer; recruitOffer?: { targetNpcId: string; autoAccept?: boolean } }; label?: string; targetId?: string }
  | { type: 'take_item'; payload: { itemId: string }; label?: string; targetId?: string }
  // Keep item-use actions on the reducer-facing uppercase contract used by the item state flow.
  | { type: 'USE_ITEM'; payload: UseItemPayload; label?: string }
  | { type: 'USE_HEALERS_KIT'; payload: UseHealersKitPayload; label?: string }
  | { type: 'custom'; payload?: { villageContext?: VillageActionContext }; label?: string }
  | { type: 'ask_oracle'; payload: { query: string }; label?: string }
  | { type: 'toggle_map'; payload?: never; label?: string }
  | { type: 'toggle_three_d'; payload?: never; label?: string }
  | { type: 'toggle_auto_save'; payload?: never; label?: string }
  | { type: 'cycle_combat_difficulty'; payload?: never; label?: string }
  | { type: 'cycle_rules_edition'; payload?: never; label?: string }
  | { type: 'toggle_save_scum'; payload?: never; label?: string }
  | { type: 'gemini_custom_action'; payload: { query?: string; geminiPrompt?: string; check?: string; targetNpcId?: string; eventResidue?: unknown; isEgregious?: boolean }; label?: string }
  | { type: 'save_game'; payload?: never; label?: string }
  | { type: 'go_to_main_menu'; payload?: never; label?: string }
  | { type: 'toggle_dev_menu'; payload?: never; label?: string }
  | { type: 'toggle_party_editor'; payload?: never; label?: string }
  | { type: 'toggle_party_overlay'; payload?: never; label?: string }
  | { type: 'toggle_gemini_log_viewer'; payload?: never; label?: string }
  | { type: 'TOGGLE_NPC_TEST_MODAL'; payload?: never; label?: string }
  | { type: 'TOGGLE_DISCOVERY_LOG'; payload?: never; label?: string }
  | { type: 'TOGGLE_GLOSSARY_VISIBILITY'; payload?: { initialTermId?: string }; label?: string }
  | { type: 'TOGGLE_LOGBOOK'; payload?: never; label?: string }
  | { type: 'TOGGLE_COMMERCE_DESK'; payload?: never; label?: string }
  | { type: 'ADD_MET_NPC'; payload: { npcId: string }; label?: string }
  | { type: 'EQUIP_ITEM'; payload: EquipItemPayload; label?: string }
  | { type: 'UNEQUIP_ITEM'; payload: UnequipItemPayload; label?: string }
  | { type: 'DROP_ITEM'; payload: DropItemPayload; label?: string }
  | { type: 'SET_LOADING'; payload: SetLoadingPayload; label?: string }
  | { type: 'GENERATE_ENCOUNTER'; payload?: never; label?: string }
  | { type: 'SHOW_ENCOUNTER_MODAL'; payload?: { encounterData: ShowEncounterModalPayload }; label?: string }
  | { type: 'HIDE_ENCOUNTER_MODAL'; payload?: never; label?: string }
  | { type: 'START_BATTLE_MAP_ENCOUNTER'; payload?: { startBattleMapEncounterData: StartBattleMapEncounterPayload }; label?: string }
  | { type: 'END_BATTLE'; payload?: never; label?: string }
  | { type: 'CAST_SPELL'; payload: CastSpellPayload; label?: string }
  | { type: 'USE_LIMITED_ABILITY'; payload: { characterId: string; abilityId: string }; label?: string }
  | { type: 'LONG_REST'; payload?: never; label?: string }
  | { type: 'REQUEST_LODGING'; payload: { businessId: string }; label?: string }
  | { type: 'BOOK_LODGING'; payload: { offer: LodgingOffer }; label?: string }
  | { type: 'TOGGLE_LONG_REST_MODAL'; payload?: never; label?: string }
  | { type: 'TOGGLE_SHORT_REST_MODAL'; payload?: never; label?: string }
  | { type: 'SHORT_REST'; payload?: { hitPointDiceSpend?: HitPointDiceSpendMap }; label?: string }
  | { type: 'TOGGLE_PREPARED_SPELL'; payload: { characterId: string; spellId: string; resetPlan?: boolean }; label?: string }
  | { type: 'UPDATE_NPC_GOAL_STATUS'; payload: { npcId: string; goalId: string; status: GoalStatus }; label?: string }
  | { type: 'PROCESS_GOSSIP_UPDATES'; payload: GossipUpdatePayload; label?: string }
  | { type: 'ADD_LOCATION_RESIDUE'; payload: AddLocationResiduePayload; label?: string }
  | { type: 'REMOVE_LOCATION_RESIDUE'; payload: RemoveLocationResiduePayload; label?: string }
  | { type: 'QUICK_TRAVEL'; payload: { quickTravel: QuickTravelPayload }; label?: string }
  | { type: 'OPEN_MERCHANT'; payload: { merchantId?: string; physicalContactId?: string; stockLocationId?: string; marketVisitId?: string; merchantName: string; inventory: Item[]; economy?: import('./economy.js').EconomyState }; label?: string }
  | { type: 'CLOSE_MERCHANT'; payload?: unknown; label?: string }
  | { type: 'BUY_ITEM'; payload: MerchantActionPayload; label?: string }
  | { type: 'SELL_ITEM'; payload: MerchantActionPayload; label?: string }
  | { type: 'BARTER_ITEMS'; payload: MerchantActionPayload; label?: string }
  | { type: 'HAGGLE_ITEM'; payload: MerchantActionPayload; label?: string }
  // A reached 3D keeper supplies a live contact reader for async admission only;
  // this callback is never stored in the campaign or merchant window. An opaque
  // reference binds later transactions to the same mounted contact reader.
  | { type: 'OPEN_DYNAMIC_MERCHANT'; payload: { merchantType: string; villageContext?: VillageActionContext; buildingId?: string; seedKey?: string; hire?: boolean; initialTab?: 'gossip'; checkPhysicalAccess?: () => string | null; physicalContactId?: string; stockLocationId?: string; marketVisitId?: string }; label?: string }
  | { type: 'OPEN_TEMPLE'; payload: { villageContext: VillageActionContext }; label?: string }
  | { type: 'CLOSE_TEMPLE'; payload?: never; label?: string }
  | { type: 'USE_TEMPLE_SERVICE'; payload: { templeId: string; deityId: string; serviceId?: string; cost: number; effect: unknown }; label?: string }
  | { type: 'OPEN_LOCKPICKING_MODAL'; payload: Lock; label?: string }
  | { type: 'OPEN_PUZZLE_RUNTIME'; payload: Puzzle; label?: string }
  | { type: 'PUZZLE_ATTEMPT'; payload: { puzzleId: string; input: string }; label?: string }
  | { type: 'HARVEST_RESOURCE'; payload: { harvestContext?: string; skillCheck?: { skill: string; dc: number } }; label?: string }
  | { type: 'SEARCH_AREA'; payload?: never; label?: string }
  | { type: 'ANALYZE_SITUATION'; payload?: never; label?: string }
  | { type: 'wait'; payload?: { seconds?: number }; label?: string }
  | { type: 'TOGGLE_GAME_GUIDE'; payload?: never; label?: string }
  // `secondaryValue` was `unknown`, which is why the handler had to cast before
  // dispatching. It now names the same optional level-up carrier the reducer
  // already accepts (AppAction UPDATE_CHARACTER_CHOICE), so the payload crosses
  // the action boundary unchanged. Still optional: choice types that carry no
  // extra data keep working.
  | {
      type: 'UPDATE_CHARACTER_CHOICE';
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
      label?: string;
    }
  | { type: 'ACCEPT_QUEST'; payload: Quest; label?: string }
  | { type: 'UPDATE_QUEST_OBJECTIVE'; payload: { questId: string; objectiveId: string; isCompleted: boolean }; label?: string }
  | { type: 'COMPLETE_QUEST'; payload: { questId: string }; label?: string }
  | { type: 'TOGGLE_QUEST_LOG'; payload?: never; label?: string }
  | { type: 'TOGGLE_CHARACTER_SHEET'; payload?: never; label?: string }
  | { type: 'PRAY'; payload: { deityId: string; offering?: number }; label?: string }
  | { type: 'AUTO_EQUIP'; payload: { characterId: string }; label?: string }
  | { type: 'ATTUNE_ITEM'; payload: { characterId: string; itemId: string }; label?: string }
  | { type: 'UNATTUNE_ITEM'; payload: { characterId: string; itemId: string }; label?: string }
  | { type: 'TOGGLE_ITEM_JUNK'; payload: { itemId: string }; label?: string }
  /**
   * Stow an inventory item inside a carried container (or back into the root
   * backpack with `containerId: null`). `containerId` is the CONTAINER ITEM's
   * own id, which ADD_ITEM makes unique per instance, so the assignment
   * survives a save/load instead of living only in the sheet's local state.
   */
  | { type: 'MOVE_ITEM_TO_CONTAINER'; payload: { itemId: string; containerId: string | null; inventoryIndex?: number; sourceItem?: Item }; label?: string }
  | { type: 'SELL_ALL_JUNK'; payload: { items: { itemId: string; value: number }[] }; label?: string }
  | { type: 'TOGGLE_THIEVES_GUILD'; payload?: never; label?: string }
  // Discriminated on `entityType` so a handler can hand this payload straight to
  // the reducer without widening it. The previous shape paired a union of tags
  // with a union of entities, which allowed impossible combinations and forced
  // the dispatch site to cast. The `npc` branch is added to match the reducer's
  // existing contract (worldReducer already registers dynamic NPCs), so the
  // action boundary no longer under-describes what the state layer accepts.
  | {
      type: 'REGISTER_DYNAMIC_ENTITY';
      payload:
        | { entityType: 'location'; entity: Location }
        | { entityType: 'faction'; entity: Faction }
        | { entityType: 'npc'; entity: import('./world.js').NPC };
      label?: string;
    }
  | { type: 'START_DIALOGUE_SESSION'; payload: { npcId: string }; label?: string }
  | { type: 'UPDATE_DIALOGUE_SESSION'; payload: { session: DialogueSession }; label?: string }
  | { type: 'END_DIALOGUE_SESSION'; payload?: never; label?: string }
  | { type: 'SET_DEV_MODE_ENABLED'; payload: { enabled: boolean }; label?: string }
  | { type: 'OPEN_NOTICE_BOARD'; payload?: never; label?: string }
  | { type: 'OPEN_BROADSHEET'; payload?: never; label?: string }
  | { type: 'TAKE_BROADSHEET'; payload?: never; label?: string }
  | { type: 'READ_ITEM'; payload: { itemId: string }; label?: string };
