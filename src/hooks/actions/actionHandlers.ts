// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 28/10/2026, 12:04:05
 * Dependents: hooks/useGameActions.ts
 * Imports: 25 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { COMBAT_DIFFICULTY_LABEL, DEFAULT_COMBAT_DIFFICULTY, nextCombatDifficulty } from '../../config/combatConfig';
import { RULES_EDITION_LABEL, getRulesEdition, nextRulesEdition } from '../../config/rulesEdition';
import { applyCampaignDiceStream, getAllowSaveScum } from '../../config/saveScum';
/**
 * @file src/hooks/actions/actionHandlers.ts
 * Central registry builder for action handlers.
 *
 * Architectural note:
 * - This module is intentionally stateless; dependencies are injected from
 *   src/hooks/useGameActions.ts so we do not import hooks or global state here.
 * - Domain-specific handler implementations live in src/hooks/actions/handle*.ts.
 * - Dispatch types come from src/state/actionTypes, and core data shapes from src/types.
 */
import type { Dispatch } from 'react';
import type {
  Action,
  ActionType,
  EquipItemPayload,
  UnequipItemPayload,
  DropItemPayload,
  UseItemPayload,
  ShowEncounterModalPayload,
  StartBattleMapEncounterPayload,
  GameState,
  PlayerCharacter,
  Item,
  VillageActionContext,
  Quest,
  GoalStatus,
  HitPointDiceSpendMap,
  AddLocationResiduePayload,
  RemoveLocationResiduePayload,
  GossipUpdatePayload,
  DialogueSession,
  Location,
  Faction,
  RacialRestChoiceData,
} from '../../types';
import { GamePhase } from '../../types';
import type { AppAction } from '../../state/actionTypes';
import type { CastSpellPayload } from '../../types/actions';
import { formatDuration, getGameDay } from '../../utils/core';
import { ItemType } from '../../types/items';
import { generateId } from '../../utils/core/idGenerator';
import { resolveTownForLocation } from '../../systems/worldforge/townsim/chronicleForLocation';
import { selectTownNews } from '../../systems/worldforge/townsim/townNews';
import type { Lock, Puzzle } from '../../systems/puzzles/types.js';
import type {
  AddGeminiLogFn,
  AddMessageFn,
  GetCurrentLocationFn,
  GetCurrentNPCsFn,
  GetTileTooltipTextFn,
  LogDiscoveryFn,
  PlayPcmAudioFn,
} from './actionHandlerTypes';

// Movement and travel handlers are implemented in src/hooks/actions/handleMovement.ts.
// Observation handlers are implemented in src/hooks/actions/handleObservation.ts.
import { handleLookAround, handleAnalyzeSituation } from './handleObservation';
// NPC interaction handlers are implemented in src/hooks/actions/handleNpcInteraction.ts.
import { handleTalk, handleStartDialogue } from './handleNpcInteraction';
// Item interaction handlers are implemented in src/hooks/actions/handleItemInteraction.ts.
import { handleTakeItem, handleEquipItem, handleUnequipItem, handleUseItem, handleUseHealersKit, handleDropItem, handleHarvestResource, handleSearchArea } from './handleItemInteraction';
// Oracle/Gemini handlers are implemented in src/hooks/actions/handleOracle.ts and handleGeminiCustom.ts.
import { handleOracle } from './handleOracle';
import { handleTownRoutineEvents } from './handleWorldEvents';
import { handleGeminiCustom } from './handleGeminiCustom';
// Encounter handlers are implemented in src/hooks/actions/handleEncounter.ts.
import { handleGenerateEncounter, handleTriggerAiEncounter, handleShowEncounterModal, handleHideEncounterModal, handleStartBattleMapEncounter, handleEndBattle } from './handleEncounter';
// Resource and spell handlers are implemented in src/hooks/actions/handleResourceActions.ts.
import { handleRequestLodging, handleBookLodging } from './handleLodging';
import { restEnvironmentError } from '../../systems/gameplay/lodging';
import type { LodgingOffer, LodgingRestAdmission } from '../../types/rest';
import { handleCastSpell, handleUseLimitedAbility, handleTogglePreparedSpell, handleLongRest, handleShortRest } from './handleResourceActions';
// Merchant handlers are implemented in src/hooks/actions/handleMerchantInteraction.ts.
import { handleOpenDynamicMerchant, handleMerchantAction, validateMerchantTransaction } from './handleMerchantInteraction';
// System/UI handlers are implemented in src/hooks/actions/handleSystemAndUi.ts.
import {
  handleSaveGame,
  handleGoToMainMenu,
  handleToggleMap,
  handleToggleDevMenu,
  handleToggleDiscoveryLog,
  handleToggleGlossary,
  handleTogglePartyEditor,
  handleTogglePartyOverlay,
  handleToggleNpcTestModal,
  handleToggleLogbook,
  handleToggleGameGuide,
  handleToggleQuestLog,
} from './handleSystemAndUi';

// Shared handler type: a pure function of action + injected context.
export type ActionHandler = (action: Action) => Promise<void> | void;

// ============================================================================
// Shared Pre-Execution Action Validator Layer (action-system-refactor G4)
// ============================================================================
// Optional pre-execution validators let the action orchestrator reject invalid
// player actions consistently before handler side effects run. Any action type
// without a registered validator runs its handler directly as before.
// ============================================================================
export type ActionValidationResult =
  | { valid: true }
  | { valid: false; message: string; notificationType?: 'warning' | 'error' | 'info' };

export type ActionValidator = (action: Action) => ActionValidationResult | Promise<ActionValidationResult>;

// Context is injected by useGameActions to keep this module decoupled from hooks.
export interface ActionHandlerContext {
  gameState: GameState;
  dispatch: Dispatch<AppAction>;
  addMessage: AddMessageFn;
  playPcmAudio: PlayPcmAudioFn;
  getCurrentLocation: GetCurrentLocationFn;
  getCurrentNPCs: GetCurrentNPCsFn;
  getTileTooltipText: GetTileTooltipTextFn;
  addGeminiLog: AddGeminiLogFn;
  logDiscovery: LogDiscoveryFn;
  playerCharacter: PlayerCharacter | undefined;
  playerContext: string;
  generalActionContext: string;
}

/**
 * Builds a handler registry so useGameActions can route by action.type.
 * The registry is strictly typed against ActionType to ensure all actions are handled.
 */
export function buildActionHandlers({
  gameState,
  dispatch,
  addMessage,
  playPcmAudio,
  getCurrentLocation,
  getCurrentNPCs,
  getTileTooltipText,
  addGeminiLog,
  logDiscovery,
  playerCharacter,
  playerContext,
  generalActionContext,
}: ActionHandlerContext): Record<ActionType, ActionHandler> {

  const handlers: Record<ActionType, ActionHandler> = {
    // Grid retirement: the legacy 30x20 exploration movers (handleMovement.ts) are
    // deleted. Overland navigation is the cell-native World Map (atlas fast-travel);
    // settlement entry is Enter-3D. The grid-based move/quick-travel action types are
    // retained as no-ops for ActionType completeness until the action union is fully
    // pruned in a later step. The legacy 2D-village actions (ENTER_VILLAGE / APPROACH /
    // OBSERVE) were removed with the retired village view (grid-retire slice 1b).
    move: async () => {},
    QUICK_TRAVEL: async () => {},

    // Observation and situational analysis (handleObservation.ts).
    look_around: async (_action) => {
      await handleLookAround({ gameState, dispatch, addMessage, addGeminiLog, generalActionContext, getTileTooltipText });
    },
    ANALYZE_SITUATION: async (_action) => {
      await handleAnalyzeSituation({ gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },

    // NPC dialogue and narrative AI (handleNpcInteraction.ts, handleOracle.ts, handleGeminiCustom.ts).
    talk: async (action) => {
      await handleTalk({ action, gameState, dispatch, addMessage, addGeminiLog, playPcmAudio, playerContext, generalActionContext });
    },
    ask_oracle: async (action) => {
      await handleOracle({ action, gameState, dispatch, addMessage, addGeminiLog, playPcmAudio, generalActionContext });
    },
    gemini_custom_action: async (action) => {
      await handleGeminiCustom({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext, getCurrentLocation, getCurrentNPCs });
    },

    // Item interactions and inventory changes (handleItemInteraction.ts).
    take_item: async (action) => {
      // The registry is keyed by ActionType but typed against the whole Action
      // union, so narrow on the discriminant here. The guard is unreachable in
      // practice (dispatch routes by `action.type`); it exists so the handler
      // can take a precisely typed action instead of casting its payload.
      if (action.type !== 'take_item') return;
      await handleTakeItem({ action, gameState, dispatch, addMessage });
    },
    EQUIP_ITEM: (action) => {
      handleEquipItem(dispatch, action.payload as EquipItemPayload);
    },
    UNEQUIP_ITEM: (action) => {
      handleUnequipItem(dispatch, action.payload as UnequipItemPayload);
    },
    // Align item-use action names with reducer/action contracts used by character state.
    USE_ITEM: (action) => {
      handleUseItem(dispatch, action.payload as UseItemPayload, {gameState, addMessage});
    },
    // Healer's Kit Utilize action: stabilize a dying ally and, for a character
    // with the Healer feat, let that ally spend one Hit Die (rerolling a 1).
    USE_HEALERS_KIT: (action) => {
      if (action.type !== 'USE_HEALERS_KIT') return;
      handleUseHealersKit({ payload: action.payload, gameState, dispatch, addMessage });
    },
    DROP_ITEM: (action) => {
      handleDropItem(dispatch, action.payload as DropItemPayload);
    },
    AUTO_EQUIP: (action) => {
      dispatch({ type: 'AUTO_EQUIP', payload: action.payload as { characterId: string } });
    },
    ATTUNE_ITEM: (action) => {
      const payload = action.payload as { characterId: string; itemId: string };
      const char = gameState.party.find(c => c.id === payload.characterId);
      if (char) {
        const equippedAttuned = Object.values(char.equippedItems).filter(i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id).length;
        const invAttuned = gameState.inventory.filter(i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id).length;
        const otherEquipped = gameState.party.reduce((acc, m) => m.id === char.id ? acc : acc + Object.values(m.equippedItems).filter(i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id).length, 0);
        if (equippedAttuned + invAttuned + otherEquipped >= 3) {
          addMessage(`${char.name} is already attuned to the maximum of 3 items.`, 'system');
          return;
        }
        
        let item = Object.values(char.equippedItems).find(i => i && i.id === payload.itemId);
        if (!item) {
          item = gameState.inventory.find(i => i.id === payload.itemId);
        }
        dispatch({ type: 'ATTUNE_ITEM', payload });
        addMessage(`${char.name} attuned to ${item ? item.name : 'the item'}.`, 'system');
      }
    },
    UNATTUNE_ITEM: (action) => {
      const payload = action.payload as { characterId: string; itemId: string };
      const char = gameState.party.find(c => c.id === payload.characterId);
      let item = char ? Object.values(char.equippedItems).find(i => i && i.id === payload.itemId) : undefined;
      if (!item) {
        item = gameState.inventory.find(i => i.id === payload.itemId);
      }
      dispatch({ type: 'UNATTUNE_ITEM', payload });
      addMessage(`${char ? char.name : 'You'} broke attunement to ${item ? item.name : 'the item'}.`, 'system');
    },
    TOGGLE_ITEM_JUNK: (action) => {
      dispatch({ type: 'TOGGLE_ITEM_JUNK', payload: action.payload as { itemId: string } });
    },
    MOVE_ITEM_TO_CONTAINER: (action) => {
      dispatch({
        type: 'MOVE_ITEM_TO_CONTAINER',
        payload: action.payload as { itemId: string; containerId: string | null },
      });
    },
    SELL_ALL_JUNK: (action) => {
      const payload = action.payload as { items: { itemId: string; value: number }[] };
      dispatch({ type: 'SELL_ALL_JUNK', payload });
      const totalGold = payload.items.reduce((sum, item) => sum + item.value, 0);
      addMessage(`You sold ${payload.items.length} junk items for ${totalGold.toFixed(2)} gold.`, 'system');
    },
    HARVEST_RESOURCE: async (action) => {
      if (action.type !== 'HARVEST_RESOURCE') return;
      await handleHarvestResource({ action, gameState, dispatch, addMessage, addGeminiLog });
    },
    SEARCH_AREA: async (_action) => {
      await handleSearchArea({ gameState, dispatch, addMessage });
    },

    // Encounter and combat flow (handleEncounter.ts).
    GENERATE_ENCOUNTER: () => {
      handleGenerateEncounter({ gameState, dispatch });
    },
    TRIGGER_AI_ENCOUNTER: async () => {
      await handleTriggerAiEncounter({ gameState, dispatch });
    },
    SHOW_ENCOUNTER_MODAL: (action) => {
      handleShowEncounterModal(dispatch, (action.payload as { encounterData: ShowEncounterModalPayload }).encounterData);
    },
    HIDE_ENCOUNTER_MODAL: () => {
      handleHideEncounterModal(dispatch);
    },
    START_BATTLE_MAP_ENCOUNTER: async (action) => {
      await handleStartBattleMapEncounter(dispatch, (action.payload as { startBattleMapEncounterData: StartBattleMapEncounterPayload }).startBattleMapEncounterData);
    },
    END_BATTLE: () => {
      handleEndBattle(dispatch);
    },

    // Spellcasting and resource management (handleResourceActions.ts).
    // CAST_SPELL triggers the spell casting lifecycle asynchronously, validating material component requirements.
    CAST_SPELL: async (action) => {
      await handleCastSpell(dispatch, action.payload as CastSpellPayload, gameState, addMessage);
    },
    USE_LIMITED_ABILITY: (action) => {
      handleUseLimitedAbility(dispatch, action.payload as { characterId: string; abilityId: string });
    },
    TOGGLE_PREPARED_SPELL: async (action) => {
      await handleTogglePreparedSpell(dispatch, action.payload as { characterId: string; spellId: string; resetPlan?: boolean }, gameState, addMessage);
    },
    REQUEST_LODGING: async (action) => {
      await handleRequestLodging({gameState, dispatch, addMessage}, (action.payload as {businessId: string}).businessId);
    },
    BOOK_LODGING: async (action) => {
      await handleBookLodging({gameState, dispatch, addMessage}, (action.payload as {offer: LodgingOffer}).offer);
    },
    LONG_REST: async (action) => {
      // Preserve modal-authored racial choices while routing the rest through
      // the full gameplay handler instead of reducing it as a partial rest.
      const restPayload = action.payload as {
        racialRestChoices?: Record<string, Record<string, RacialRestChoiceData>>;
        lodgingRestAdmission?: LodgingRestAdmission;
      } | undefined;
      await handleLongRest({
        gameState,
        dispatch,
        addMessage,
        addGeminiLog,
        racialRestChoices: restPayload?.racialRestChoices,
        lodgingRestAdmission: restPayload?.lodgingRestAdmission,
      });
    },
    // The HUD "Long Rest" button opens the confirm modal (GameModals renders it
    // off the uiReducer flag). Without this route the button fell through to
    // "Action type ... not recognized" — a dead rest button in the play screen.
    TOGGLE_LONG_REST_MODAL: () => {
      dispatch({ type: 'TOGGLE_LONG_REST_MODAL' });
    },
    TOGGLE_SHORT_REST_MODAL: () => {
      dispatch({ type: 'TOGGLE_SHORT_REST_MODAL' });
    },
    SHORT_REST: async (action) => {
      const environmentError = await restEnvironmentError(gameState);
      if (environmentError) {addMessage(environmentError, 'system'); return;}
      // The short-rest UI supplies a spend map keyed by character id, which we pass to the handler.
      const restPayload = action.payload as { hitPointDiceSpend?: HitPointDiceSpendMap } | undefined;
      handleShortRest({ gameState, dispatch, addMessage, hitPointDiceSpend: restPayload?.hitPointDiceSpend });
    },
    wait: async (action) => {
      const environmentError = await restEnvironmentError(gameState);
      if (environmentError) {addMessage(environmentError, 'system'); return;}
      const seconds = Number((action.payload as { seconds?: number } | undefined)?.seconds ?? 0);
      if (seconds > 0) {
        const durationString = formatDuration(seconds);
        addMessage(`You wait for ${durationString}. Time passes.`, 'system');
        dispatch({ type: 'ADVANCE_TIME', payload: { seconds } });
        // World-time advanced: let the town's occupant routines move with it.
        // `gameState.gameTime` is still the pre-advance clock here, so the
        // handler is told where the clock ARRIVED and how far it came.
        void handleTownRoutineEvents(
          { ...gameState, gameTime: new Date(gameState.gameTime.getTime() + seconds * 1000) },
          dispatch,
          { hoursAdvanced: seconds / 3600 },
        );
      }
    },

    // System/UI actions (handleSystemAndUi.ts) and persistence (handleSaveGame/handleGoToMainMenu).
    save_game: async () => {
      await handleSaveGame({ gameState, dispatch, addMessage });
    },
    go_to_main_menu: async () => {
      await handleGoToMainMenu({ gameState, dispatch, addMessage });
    },
    toggle_map: () => {
      handleToggleMap(dispatch);
    },
    toggle_three_d: () => {
      // PLAYING: streamed world via worldViewMode (W3DUI-21/22). Other phases: legacy ThreeDModal.
      if (gameState.phase === GamePhase.PLAYING) {
        // Grid retirement: 3D entry is cell-native; the streamed ground frames
        // itself from the entry anchor. No grid-cell->world-meters seeding.
        dispatch({ type: 'SET_WORLD_VIEW_MODE', payload: '3d' });
        if (gameState.isMapVisible) {
          dispatch({ type: 'TOGGLE_MAP_VISIBILITY' });
        }
        return;
      }
      dispatch({ type: 'TOGGLE_THREE_D_VISIBILITY' });
    },
    toggle_auto_save: () => {
      const current = gameState.autoSaveEnabled ?? true;
      const next = !current;
      dispatch({ type: 'SET_AUTO_SAVE_ENABLED', payload: next });
      addMessage(`Auto-save ${next ? 'enabled' : 'disabled'}.`, 'system');
    },
    cycle_combat_difficulty: () => {
      const current = gameState.combatDifficulty ?? DEFAULT_COMBAT_DIFFICULTY;
      const next = nextCombatDifficulty(current);
      dispatch({ type: 'SET_COMBAT_DIFFICULTY', payload: next });
      addMessage(`Enemy turn pace set to ${COMBAT_DIFFICULTY_LABEL[next]}. Combat rules and enemy decisions stay the same.`, 'system');
    },
    cycle_rules_edition: () => {
      const next = nextRulesEdition(getRulesEdition(gameState));
      dispatch({ type: 'SET_RULES_EDITION', payload: next });
      addMessage(`Rules edition set to the ${RULES_EDITION_LABEL[next]}.`, 'system');
    },
    toggle_save_scum: () => {
      const next = !getAllowSaveScum(gameState);
      dispatch({ type: 'SET_ALLOW_SAVE_SCUM', payload: next });
      // Turning replay ON mid-campaign has to take effect now, not only at the
      // next load, or the rest of this session keeps rolling from the clock
      // seed and the setting would be a lie until the player reloads.
      applyCampaignDiceStream({ ...gameState, allowSaveScum: next });
      addMessage(
        next
          ? 'Save-scumming allowed: reloading a save rerolls the dice.'
          : 'Save-scumming blocked: reloading a save replays the same dice.',
        'system',
      );
    },
    TOGGLE_DISCOVERY_LOG: () => {
      handleToggleDiscoveryLog(dispatch);
    },
    PUZZLE_ATTEMPT: (action) => {
      dispatch(action as unknown as AppAction);
    },
    TOGGLE_LOGBOOK: () => {
      handleToggleLogbook(dispatch);
    },
    TOGGLE_GLOSSARY_VISIBILITY: (action) => {
      handleToggleGlossary(dispatch, (action.payload as { initialTermId?: string })?.initialTermId);
    },
    toggle_dev_menu: () => {
      handleToggleDevMenu(dispatch);
    },
    toggle_party_editor: () => {
      handleTogglePartyEditor(dispatch);
    },
    toggle_party_overlay: () => {
      handleTogglePartyOverlay(dispatch);
    },
    TOGGLE_NPC_TEST_MODAL: () => {
      handleToggleNpcTestModal(dispatch);
    },
    TOGGLE_GAME_GUIDE: () => {
      handleToggleGameGuide(dispatch);
    },
    TOGGLE_QUEST_LOG: () => {
      handleToggleQuestLog(dispatch);
    },
    // Open or close the lead adventurer's character sheet from HUD buttons.
    TOGGLE_CHARACTER_SHEET: () => {
      if (gameState.characterSheetModal?.isOpen) {
        dispatch({ type: 'CLOSE_CHARACTER_SHEET' });
      } else if (gameState.party.length > 0) {
        dispatch({ type: 'OPEN_CHARACTER_SHEET', payload: gameState.party[0] });
      }
    },
    TOGGLE_COMMERCE_DESK: () => {
      // Commerce Desk — dedicated non-debug home for businesses, trade routes,
      // ventures, and courier intel (economy E-G1).
      dispatch({ type: 'TOGGLE_COMMERCE_DESK' });
    },
    TOGGLE_INVESTMENT_BOARD: () => {
      dispatch({ type: 'TOGGLE_INVESTMENT_BOARD' });
    },
    TOGGLE_TRADE_ROUTE_DASHBOARD: () => {
      dispatch({ type: 'TOGGLE_TRADE_ROUTE_DASHBOARD' });
    },
    TOGGLE_SALVAGE_MODAL: () => {
      dispatch({ type: 'TOGGLE_SALVAGE_MODAL' });
    },
    TOGGLE_BANK_MODAL: () => {
      dispatch({ type: 'TOGGLE_BANK_MODAL' });
    },
    TOGGLE_REAL_ESTATE_MODAL: () => {
      dispatch({ type: 'TOGGLE_REAL_ESTATE_MODAL' });
    },
    TOGGLE_SHOP_MODAL: () => {
      dispatch({ type: 'TOGGLE_SHOP_MODAL' });
    },
    TOGGLE_TRADE_ROUTE_MODAL: () => {
      dispatch({ type: 'TOGGLE_TRADE_ROUTE_MODAL' });
    },
    OPEN_NOTICE_BOARD: () => {
      // Open the living-world town news modal; the modal computes its own news
      // live from gameState, so no payload is snapshotted here.
      dispatch({ type: 'SET_NOTICE_BOARD_VISIBLE', payload: true });
    },
    OPEN_BROADSHEET: () => {
      // Open the living-world town newspaper modal; the modal computes its own
      // news live from gameState, so no payload is snapshotted here.
      dispatch({ type: 'SET_BROADSHEET_VISIBLE', payload: true });
    },
    TAKE_BROADSHEET: () => {
      // Freeze the tracked town's current news into a physical broadsheet the
      // player can pocket and read later (even after leaving). Mirrors the
      // gating the in-town broadsheet/notice-board actions use.
      const town = resolveTownForLocation({
    ground: gameState,
        // GRID-RETIRE: BA-2 — prefer the canonical cell.
        cellId: gameState.playerCell?.cellId ?? null,
        currentLocationId: gameState.currentLocationId,
        worldSeed: gameState.worldSeed,
        townSim: gameState.townSim,
        gameTime: gameState.gameTime,
      });
      if (!town) return;

      const day = gameState.gameTime instanceof Date ? getGameDay(gameState.gameTime) : 0;
      const townName = gameState.dynamicLocations?.[gameState.currentLocationId]?.name ?? 'a nearby town';
      // Store ALL tiers; the broadsheet modal re-splits by prominence on read.
      const news = selectTownNews(town, day, { max: 24 });
      // Don't hand the player a blank keepsake — nothing worth printing yet.
      if (news.length === 0) {
        addMessage('There are no broadsheets worth taking — no news to report.', 'system');
        return;
      }
      const snapshot = { townName, day, news };

      const item: Item = {
        id: `broadsheet_${day}_${generateId()}`,
        name: `Broadsheet — ${townName}, Day ${day}`,
        description: `A printed broadsheet from ${townName}, dated Day ${day}. The news it carries is frozen in ink.`,
        type: ItemType.Book,
        readableContent: JSON.stringify(snapshot),
      };

      dispatch({ type: 'GIVE_ITEM', payload: { item } });
      addMessage('You pocket a broadsheet.', 'system');
    },
    READ_ITEM: (action) => {
      // Open the readable item's frozen snapshot (e.g. a broadsheet keepsake).
      dispatch({ type: 'READ_ITEM', payload: action.payload as { itemId: string } });
    },
    SET_DEV_MODE_ENABLED: (action) => {
      dispatch({ type: 'SET_DEV_MODE_ENABLED', payload: (action.payload as { enabled: boolean }).enabled });
    },

    // Merchant actions.
    OPEN_MERCHANT: (action) => {
      dispatch({ type: 'OPEN_MERCHANT', payload: action.payload as { merchantName: string; inventory: Item[] } });
    },
    CLOSE_MERCHANT: () => {
      dispatch({ type: 'CLOSE_MERCHANT' });
    },
    OPEN_DYNAMIC_MERCHANT: async (action) => {
      await handleOpenDynamicMerchant({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },
    BUY_ITEM: async (action) => {
      await handleMerchantAction({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },
    SELL_ITEM: async (action) => {
      await handleMerchantAction({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },
    BARTER_ITEMS: async (action) => {
      await handleMerchantAction({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },
    HAGGLE_ITEM: async (action) => {
      await handleMerchantAction({ action, gameState, dispatch, addMessage, addGeminiLog, generalActionContext });
    },
    OPEN_LOCKPICKING_MODAL: (action) => {
      dispatch({ type: 'OPEN_LOCKPICKING_MODAL', payload: action.payload as Lock });
    },
    OPEN_PUZZLE_RUNTIME: (action) => {
      dispatch({ type: 'OPEN_PUZZLE_RUNTIME', payload: action.payload as Puzzle });
    },

    // Custom and narrative actions.
    // This handler focuses on village-context actions (integration prompts) and
    // generic custom actions. The legacy explicit village action types
    // (EXIT_VILLAGE / VISIT_GENERAL_STORE / VISIT_BLACKSMITH) were removed with the
    // retired 2D village view (grid-retire slice 1b).
    custom: (action) => {
      // Handle village context actions with integration prompts.
      const payload = action.payload as { villageContext?: VillageActionContext };
      if (payload?.villageContext) {
        const villageContext = payload.villageContext;
        const detailText = villageContext.description || `You take in the details of the ${villageContext.buildingType ?? 'building'}.`;
        addMessage(detailText, 'system');
        if (villageContext.integrationPrompt) {
          addGeminiLog('villageContext', villageContext.integrationPrompt, detailText);
        }
        return;
      }

      // Generic custom actions without a richer context payload. These come from
      // flavor affordances (e.g. a town building's "Examine") rather than the
      // AI "Suggested Actions", which carry their own `gemini_custom_action`
      // type and route to handleGeminiCustom. Render an in-world line keyed off
      // the verb in the label instead of a debug-style "Custom action:" echo.
      const label = action.label?.trim() || 'the surroundings';
      if (/^(examine|inspect|look|study|read)/i.test(label)) {
        addMessage(`You take a closer look — ${label}.`, 'system');
      } else if (/^(visit|enter|approach|browse|speak|talk)/i.test(label)) {
        addMessage(`You make your way to ${label}.`, 'system');
      } else {
        addMessage(`You turn your attention to ${label}.`, 'system');
      }
    },

    // Minimal inline dispatches.
    ADD_MET_NPC: (action) => {
      const payload = action.payload as { npcId: string };
      if (payload?.npcId) {
        dispatch({ type: 'ADD_MET_NPC', payload: { npcId: payload.npcId } });
      }
    },
    ADD_LOCATION_RESIDUE: (action) => {
      if (action.type !== 'ADD_LOCATION_RESIDUE') return;
      dispatch({ type: 'ADD_LOCATION_RESIDUE', payload: action.payload });
    },
    REMOVE_LOCATION_RESIDUE: (action) => {
      if (action.type !== 'REMOVE_LOCATION_RESIDUE') return;
      dispatch({ type: 'REMOVE_LOCATION_RESIDUE', payload: action.payload });
    },
    UPDATE_NPC_GOAL_STATUS: (action) => {
      const payload = action.payload as { npcId: string; goalId: string; status: GoalStatus };
      dispatch({ type: 'UPDATE_NPC_GOAL_STATUS', payload: { npcId: payload.npcId, goalId: payload.goalId, newStatus: payload.status } });
    },
    PROCESS_GOSSIP_UPDATES: (action) => {
      dispatch({ type: 'PROCESS_GOSSIP_UPDATES', payload: action.payload as GossipUpdatePayload });
    },
    OPEN_TEMPLE: (action) => {
      dispatch({ type: 'OPEN_TEMPLE', payload: action.payload as { villageContext: VillageActionContext } });
    },
    CLOSE_TEMPLE: () => {
      dispatch({ type: 'CLOSE_TEMPLE' });
    },
    USE_TEMPLE_SERVICE: (action) => {
      const payload = action.payload as { templeId: string; deityId: string; cost: number; effect: unknown };
      dispatch({ type: 'USE_TEMPLE_SERVICE', payload });
    },
    UPDATE_CHARACTER_CHOICE: (action) => {
      if (action.type !== 'UPDATE_CHARACTER_CHOICE') return;
      dispatch({ type: 'UPDATE_CHARACTER_CHOICE', payload: action.payload });
    },
    ACCEPT_QUEST: (action) => {
      dispatch({ type: 'ACCEPT_QUEST', payload: action.payload as Quest });
    },
    UPDATE_QUEST_OBJECTIVE: (action) => {
      dispatch({ type: 'UPDATE_QUEST_OBJECTIVE', payload: action.payload as { questId: string; objectiveId: string; isCompleted: boolean } });
    },
    COMPLETE_QUEST: (action) => {
      dispatch({ type: 'COMPLETE_QUEST', payload: action.payload as { questId: string } });
    },
    PRAY: (action) => {
      if (action.type !== 'PRAY') return;
      dispatch({ type: 'PRAY', payload: action.payload });
    },
    TOGGLE_THIEVES_GUILD: () => {
      dispatch({ type: 'TOGGLE_THIEVES_GUILD' });
    },
    REGISTER_DYNAMIC_ENTITY: (action) => {
      if (action.type !== 'REGISTER_DYNAMIC_ENTITY') return;
      dispatch({ type: 'REGISTER_DYNAMIC_ENTITY', payload: action.payload });
    },
    START_DIALOGUE_SESSION: async (action) => {
      await handleStartDialogue({ action, gameState, dispatch, addMessage, addGeminiLog, playPcmAudio, playerContext, generalActionContext });
    },
    UPDATE_DIALOGUE_SESSION: (action) => {
      if (action.type !== 'UPDATE_DIALOGUE_SESSION') return;
      // BUG FIX exposed by removing the cast: this used to unwrap `.session` and
      // dispatch the bare DialogueSession, but dialogueReducer destructures
      // `action.payload.session`, so the reducer always stored `undefined` and
      // silently cleared the active dialogue. Pass the payload through intact.
      dispatch({ type: 'UPDATE_DIALOGUE_SESSION', payload: action.payload });
    },
    END_DIALOGUE_SESSION: () => {
      dispatch({ type: 'END_DIALOGUE_SESSION' });
    },
    toggle_gemini_log_viewer: () => {
      dispatch({ type: 'TOGGLE_GEMINI_LOG_VIEWER' });
    },
    SET_LOADING: (action) => {
      dispatch({ type: 'SET_LOADING', payload: action.payload as { isLoading: boolean; message?: string | null } });
    },
  };

  return handlers;
}

// ============================================================================
// Action Validator Registry (action-system-refactor G4)
// ============================================================================
// Builds an optional map of pre-execution validators keyed by ActionType.
// useGameActions checks this registry before invoking the matching handler so
// shared preconditions (attunement cap, empty broadsheets, malformed merchant
// transactions) are enforced in one place rather than duplicated per handler.
// ============================================================================
export function buildActionValidators({
  gameState,
}: Pick<ActionHandlerContext, 'gameState'>): Partial<Record<ActionType, ActionValidator>> {
  return {
    // Reject attunement before mutating state if the character is already at the 3-item cap.
    ATTUNE_ITEM: (action) => {
      const payload = action.payload as { characterId?: string; itemId?: string } | undefined;
      const char = payload?.characterId
        ? gameState.party.find(c => c.id === payload.characterId)
        : undefined;
      if (!char) return { valid: true };

      const equippedAttuned = Object.values(char.equippedItems).filter(
        i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id
      ).length;
      const invAttuned = gameState.inventory.filter(
        i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id
      ).length;
      const otherEquipped = gameState.party.reduce(
        (acc, m) =>
          m.id === char.id
            ? acc
            : acc + Object.values(m.equippedItems).filter(
                i => i && i.requiresAttunement && i.isAttuned && i.attunedCharacterId === char.id
              ).length,
        0
      );

      if (equippedAttuned + invAttuned + otherEquipped >= 3) {
        return {
          valid: false,
          message: `${char.name} is already attuned to the maximum of 3 items.`,
        };
      }
      return { valid: true };
    },

    // Reject taking a broadsheet when the current town has no printable news yet.
    TAKE_BROADSHEET: () => {
      const town = resolveTownForLocation({
        ground: gameState,
        cellId: gameState.playerCell?.cellId ?? null,
        currentLocationId: gameState.currentLocationId,
        worldSeed: gameState.worldSeed,
        townSim: gameState.townSim,
        gameTime: gameState.gameTime,
      });
      if (!town) return { valid: true };
      const day = gameState.gameTime instanceof Date ? getGameDay(gameState.gameTime) : 0;
      const news = selectTownNews(town, day, { max: 24 });
      if (news.length === 0) {
        return {
          valid: false,
          message: 'There are no broadsheets worth taking — no news to report.',
        };
      }
      return { valid: true };
    },

    // Preflight merchant buy payloads for structurally invalid inputs (missing item or
    // negative cost). Price-multiplier and shop-ledger settlement stay inside handleMerchantAction.
    BUY_ITEM: (action) => {
      const payload = action.payload as {
        item?: Item;
        cost?: number;
        transaction?: { buy?: { item?: Item; cost?: number } };
      } | undefined;
      const buy = payload?.transaction?.buy ?? (payload?.item || payload?.cost !== undefined ? payload : undefined);
      if (!buy) return { valid: true };
      if (!buy.item) return { valid: false, message: 'No item specified for purchase.' };
      if (typeof buy.cost !== 'number' || !Number.isFinite(buy.cost) || buy.cost < 0) {
        return { valid: false, message: 'Invalid purchase cost.' };
      }
      return { valid: true };
    },

    // Preflight merchant sell payloads using the shared validateMerchantTransaction helper.
    SELL_ITEM: (action) => {
      const payload = action.payload as {
        itemId?: string;
        value?: number;
        transaction?: { sell?: { itemId?: string; value?: number } };
      } | undefined;
      const sell = payload?.transaction?.sell ?? (payload?.itemId || payload?.value !== undefined ? payload : undefined);
      if (!sell) return { valid: true };
      const result = validateMerchantTransaction('sell', sell, gameState);
      if (!result.valid) {
        return { valid: false, message: result.error || 'Sale failed.' };
      }
      return { valid: true };
    },
  };
}
