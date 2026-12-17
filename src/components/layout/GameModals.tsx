/**
 * ARCHITECTURAL CONTEXT:
 * This component is the 'Modal Manager' for the Aralia RPG. It centralizes 
 * conditional rendering for all overlays (Map, Quest Log, Submap, Character Sheets).
 *
 * By extracting modal state management from App.tsx, we keep the main render 
 * loop lean and ensure a consistent stacking order (via z-index).
 *
 * Most components are lazy-loaded to optimize initial bundle size, as many 
 * modals (like Trade or Heist) are only accessed after significant gameplay.
 * 
 * @file src/components/layout/GameModals.tsx
 *
 * 2026-03-24 note:
 * The shared DevMenu modal now also carries the real Dev Mode toggle state so the
 * main-menu "Dev Menu" entry and the in-game Dev Mode controls no longer feel like
 * two disconnected systems. This file is the bridge that feeds that shared modal
 * the current flag and the reducer action that changes it.
 *
 * 2026-03-25 note:
 * The old main-menu "Quick Start (Dev)" button is now folded into that same shared
 * modal, so we also pass the current game phase down. The modal decides whether the
 * quick-start action should appear instead of the main menu rendering a separate
 * developer-only launch button.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 05:24:53
 * Dependents: components/layout/AppShell.tsx
 * Imports: 64 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { partyProvisionInventory } from '@/systems/travel/partyProvisions';
import { merchantTypeForBusiness } from '../ActionPane/useActionGeneration';
import { getPartyFundsGp } from '../../systems/economy/partyFunds';
import { getAbilityModifierValue } from '../../utils/character/statUtils';
import { GameState, Action, Location, NPC, Item, PlayerCharacter, MissingChoice, WorldCellView, GamePhase } from '../../types';
import { AppAction } from '../../state/actionTypes';
import { getRulesEdition } from '../../config/rulesEdition';
import { getPlanarRestPreview } from '../../systems/planar/rest';
import { STARTER_SHIP_COST } from '../../state/reducers/navalReducer';
import { NPCS } from '../../data/world/npcs';
import { canUseDevTools, getGameDay } from '../../utils/core';
import { householdNpcAliveAt, householdNpcLifeStatusAt } from '../../systems/worldforge/townsim/householdNpc';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { useDialogueSystem } from '../../hooks/useDialogueSystem';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useModalOrchestration, type ModalEntry } from '../../hooks/useModalOrchestration';
import { useKnownPortsSync } from '../../hooks/useKnownPortsSync';
import { useChronicleRumorsSync } from '../../hooks/useChronicleRumorsSync';
import { useDungeonRumorsSync } from '../../hooks/useDungeonRumorsSync';
import { useTownSimRegistration } from '../../hooks/useTownSimRegistration';
import { useTownMerchantRegistration } from '../../hooks/useTownMerchantRegistration';
import { useVoyageArrival } from '../../hooks/useVoyageArrival';
import { useSeaEncounter } from '../../hooks/useSeaEncounter';

import ErrorBoundary from '../ui/ErrorBoundary';
import DebugModals from './DebugModals';
import {requestTerrainSurvey} from '../Worldforge/mapFocusSignal';

// Lazy load heavy/conditional components to improve initial bundle size
const MapPane = lazy(() => import('../MapPane'));
const QuestLog = lazy(() => import('../QuestLog'));
const NoticeBoard = lazy(() => import('../Town/NoticeBoard'));
const Broadsheet = lazy(() => import('../Town/Broadsheet'));
const CharacterSheetModal = lazy(() => import('../CharacterSheet/CharacterSheetModal'));
const PartyOverlay = lazy(() => import('../Party/PartyOverlay'));
// Relocated from Glossary folder for better architectural separation
const DossierPane = lazy(() => import('../Logbook/DossierPane'));
const DiscoveryLogPane = lazy(() => import('../Logbook/DiscoveryLogPane'));
// Glossary exports a named component from its index barrel
const Glossary = lazy(() => import('../Glossary').then(module => ({ default: module.Glossary })));
const EncounterModal = lazy(() => import('../Combat/EncounterModal'));
const MerchantModal = lazy(() => import('../Trade/MerchantModal'));
const GameGuideModal = lazy(() => import('../ui/GameGuideModal'));
const MissingChoiceModal = lazy(() => import('../ui/MissingChoiceModal'));
const TempleModal = lazy(() => import('../Religion/TempleModal'));
const DivineFavorPanel = lazy(() => import('../Religion/DivineFavorPanel').then(module => ({ default: module.DivineFavorPanel })));
const OrganizationDashboard = lazy(() => import('../Organization/OrganizationDashboard'));
import { createOrganization } from '../../services/organizationService';
// Verified 2026-09-09: DialogueInterface.tsx exports ONLY `export const DialogueInterface` (no default export),
// so the `.then(module => ({ default: module.DialogueInterface }))` shim below is required and correct.
// Preserved as a note rather than deleted: if that module ever gains a default export, this shim must be dropped.
const DialogueInterface = lazy(() => import('../Dialogue/DialogueInterface').then(module => ({ default: module.DialogueInterface })));
const ThievesGuildInterface = lazy(() => import('../Crime/ThievesGuild/ThievesGuildInterface'));
const ThievesGuildSafehouse = lazy(() => import('../Crime/ThievesGuild/ThievesGuildSafehouse').then(module => ({ default: module.ThievesGuildSafehouse })));
const HeistPlanningModal = lazy(() => import('../Crime/ThievesGuild/HeistPlanningModal').then(module => ({ default: module.HeistPlanningModal })));
const ShipPane = lazy(() => import('../Naval/ShipPane').then(module => ({ default: module.ShipPane })));
const LockpickingModal = lazy(() => import('../puzzles/LockpickingModal'));
const PuzzleRuntimeModal = lazy(() => import('../puzzles/PuzzleRuntimeModal'));
const DiceRollerModal = lazy(() => import('../dice/DiceRollerModal'));
import {lodgingRestError, propertyRestError, restEnvironmentError} from '../../systems/gameplay/lodging';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
const LodgingModal = lazy(() => import('../ui/LodgingModal'));
const LongRestModal = lazy(() => import('../ui/LongRestModal'));
const RestModal = lazy(() => import('../ui/RestModal'));
const OllamaDependencyModal = lazy(() => import('../ui/OllamaDependencyModal').then(module => ({ default: module.OllamaDependencyModal })));
const TradeRouteDashboard = lazy(() => import('../Trade/TradeRouteDashboard'));
const InvestmentBoard = lazy(() => import('../Economy/InvestmentBoard'));
const LedgerBook = lazy(() => import('../Economy/LedgerBook'));
const CourierPouch = lazy(() => import('../Economy/CourierPouch'));
const CommerceDesk = lazy(() => import('../Economy/CommerceDesk'));
const SalvageModal = lazy(() => import('../Crafting/SalvageModal'));
const BankModal = lazy(() => import('../Economy/BankModal'));
const RealEstateModal = lazy(() => import('../Economy/RealEstateModal'));
const ShopModal = lazy(() => import('../Economy/ShopModal'));
const TradeRouteModal = lazy(() => import('../Economy/TradeRouteModal'));

interface GameModalsProps {
    gameState: GameState;
    dispatch: React.Dispatch<AppAction>;
    onAction: (action: Action) => void | Promise<void>;
    onTileClick: (x: number, y: number, cell: WorldCellView, travelMeta?: import('../../types/travelMeta').TravelMeta) => void;
    onEnter3DAtCell?: (x: number, y: number, cell: WorldCellView) => void;
    playerWorldPos?: GameState['playerWorldPos'];
    allow3DEntry?: boolean;
    currentLocation: Location;
    npcsInLocation: NPC[];
    itemsInLocation: Item[];
    isUIInteractive: boolean;
    missingChoiceModal: {
        isOpen: boolean;
        character: PlayerCharacter | null;
        missingChoice: MissingChoice | null;
    };
    onCloseMissingChoice: () => void;
    onConfirmMissingChoice: (choiceId: string, extraData?: unknown) => void;
    onFixMissingChoice: (character: PlayerCharacter, missing: MissingChoice) => void;
    handleCloseCharacterSheet: () => void;
    handleClosePartyOverlay: () => void;
    handleDismissMember?: (id: string) => void;
    handleDevMenuAction: (action: string) => void;
    handleModelChange: (model: string | null) => void;
    handleNavigateToGlossaryFromTooltip: (termId: string) => void;
    handleOpenGlossary: (initialTermId?: string) => void;
    handleOpenCharacterSheet: (character: PlayerCharacter, initialTab?: 'overview' | 'spellbook') => void;
    characterSheetInitialTab?: 'overview' | 'spellbook';
    onOllamaDontShowAgain?: (value: boolean) => void;
    isBanterPaused?: boolean;
    toggleBanterPause?: () => void;
    onForceBanterTrigger?: () => void;
    onClearBanterLogs?: () => void;
    canRegenerateWorldMap: boolean;
    worldGenerationLockedReason: string | null;
    onRegenerateWorldMap: (seed?: number) => void;
}

const GameModals: React.FC<GameModalsProps> = ({
    gameState,
    dispatch,
    onAction,
    onTileClick,
    onEnter3DAtCell,
    playerWorldPos,
    allow3DEntry = false,
    currentLocation,
    npcsInLocation,
    itemsInLocation,
    isUIInteractive: _isUIInteractive,
    missingChoiceModal,
    onCloseMissingChoice,
    onConfirmMissingChoice,
    onFixMissingChoice,
    handleCloseCharacterSheet,
    handleClosePartyOverlay,
    handleDismissMember,
    handleDevMenuAction,
    handleModelChange,
    handleNavigateToGlossaryFromTooltip,
    handleOpenGlossary,
    handleOpenCharacterSheet,
    characterSheetInitialTab = 'overview',
    onOllamaDontShowAgain,
    isBanterPaused,
    toggleBanterPause,
    onClearBanterLogs,
    onForceBanterTrigger,
    canRegenerateWorldMap,
    worldGenerationLockedReason,
    onRegenerateWorldMap,
}) => {

    const shortRestPreview = getPlanarRestPreview(gameState, 'short');
    const longRestPreview = getPlanarRestPreview(gameState, 'long');
    const [restPlaceError, setRestPlaceError] = useState<string | null>('Checking the resting place…');
    const [partyRestEnvironmentError, setPartyRestEnvironmentError] = useState<string | null>('Checking the resting place…');
    const [waitPlaceError, setWaitPlaceError] = useState<string | null>('Checking the waiting place…');
    useEffect(() => {
      if (!gameState.isLongRestModalVisible && !gameState.isShortRestModalVisible && !gameState.isPartyOverlayVisible) return;
      let cancelled = false;
      setRestPlaceError('Checking the resting place…');
      setPartyRestEnvironmentError('Checking the resting place…');
      setWaitPlaceError('Checking the waiting place…');
      const check = (async () => {
        const environmentError = await restEnvironmentError(gameState);
        if (!cancelled) {setWaitPlaceError(environmentError); setPartyRestEnvironmentError(environmentError); }
        if (environmentError || gameState.isShortRestModalVisible || !gameState.isLongRestModalVisible) return environmentError;
        return gameState.lodgingRestAdmission ? lodgingRestError(gameState, gameState.lodgingRestAdmission) : propertyRestError(gameState);
      })();
      void check.then(error => {if (!cancelled) setRestPlaceError(error);})
        .catch(() => {if (!cancelled) {setPartyRestEnvironmentError('The resting place could not be verified. Close the roster and return to your current location.'); setRestPlaceError('The resting place could not be verified. Close this dialog and return to your current location.'); setWaitPlaceError('The waiting place could not be verified.');}});
      return () => {cancelled = true;};
    }, [gameState.isLongRestModalVisible, gameState.isShortRestModalVisible, gameState.isPartyOverlayVisible, gameState.worldSeed, gameState.playerCell, gameState.dungeonExpeditions, gameState.gameTime, gameState.lodgingRestAdmission, gameState.atlasGroundAddress,
      gameState.playerGroundPos, gameState.party, gameState.lodgingReservations]);

    const { generateResponse, handleTopicOutcome, inviteToParty } = useDialogueSystem(gameState, dispatch, onAction);

    // Naval: populate knownPorts from the FMG world pack once per seed.
    // Idempotent — does nothing if knownPorts is already populated.
    // The closed main menu has only a temporary seed, even while a save is
    // being read. An explicit map or an admitted world keeps the normal path.
    const portsSeed = gameState.phase === GamePhase.MAIN_MENU && !gameState.isMapVisible
        ? null : gameState.worldSeed;
    useKnownPortsSync(portsSeed, gameState.naval.knownPorts, dispatch);

    // Living-world: register the town the player is in (any arrival, 2D or 3D) so
    // it starts accruing a persisted chronicle. Runs before the rumor sync so the
    // town is tracked by the time rumors are mined from it.
    useTownSimRegistration(gameState, dispatch);
    // Living-world: populate the town with interactable shop/tavern keepers on any
    // arrival (2D map travel as well as 3D entry), so a town reached by the map is
    // a living place with merchants to talk to and shops to browse — not an empty
    // shell. Uses the same plot-keyed ids as the 3D bake, so the keepers are the
    // SAME in both views (identical-towns invariant).
    useTownMerchantRegistration(gameState, dispatch);
    // Living-world: while in a tracked town, its substantial recent chronicle news
    // becomes WorldRumors the TavernGossipSystem surfaces for purchase. Idempotent
    // — the ADD_RUMORS reducer dedups by stable rumor id.
    useChronicleRumorsSync(gameState, dispatch);
    // Living-world (Pillar 2, Task 7): while in a tracked town, every world-grown
    // dungeon within earshot of that town contributes its rumor hooks as
    // WorldRumors the TavernGossipSystem surfaces — same ADD_RUMORS channel as
    // chronicle news, idempotent via stable dungeon-rumor ids.
    useDungeonRumorsSync(gameState, dispatch);

    // Naval: relocate the player to the destination port tile when a voyage docks.
    // Idempotent — clears currentVoyage after dispatch so it cannot re-fire.
    useVoyageArrival({
      worldSeed: gameState.worldSeed,
      currentVoyage: gameState.naval.currentVoyage,
      dispatch,
    });

    // Naval (Plan 3D): a hostile day-at-sea roll starts a battle-map fight.
    useSeaEncounter({
      pendingSeaEncounter: gameState.naval.pendingSeaEncounter,
      dispatch,
    });

    // ---------------------------------------------------------------------
    // Shared overlay orchestration (GG-20 contract). One ordered registry
    // replaces the three previously hand-maintained lists — the fallback Escape
    // priority chain, the scroll-lock boolean, and the scroll-lock key — that had
    // to agree with each other by inspection. Array order IS the Escape priority:
    // index 0 is the topmost modal and is dismissed first. Modals with no `close`
    // bind their own Escape in the child and only join the background scroll lock.
    // See src/hooks/useModalOrchestration.ts.
    // ---------------------------------------------------------------------
    const modalEntries: ModalEntry[] = [
        // Escape-closeable + scroll-locking, topmost-first.
        { id: 'missing-choice', isOpen: missingChoiceModal.isOpen, close: onCloseMissingChoice, locksBackgroundScroll: true },
        { id: 'game-guide', isOpen: gameState.isGameGuideVisible, close: () => onAction({ type: 'TOGGLE_GAME_GUIDE', label: 'Close Game Guide' }), locksBackgroundScroll: true },
        { id: 'ollama', isOpen: gameState.isOllamaDependencyModalVisible, close: () => dispatch({ type: 'HIDE_OLLAMA_DEPENDENCY_MODAL' }), locksBackgroundScroll: false },
        { id: 'encounter', isOpen: gameState.isEncounterModalVisible, close: () => dispatch({ type: 'HIDE_ENCOUNTER_MODAL' }), locksBackgroundScroll: true },
        { id: 'lockpicking', isOpen: gameState.isLockpickingModalVisible, close: () => dispatch({ type: 'CLOSE_LOCKPICKING_MODAL' }), locksBackgroundScroll: false },
        { id: 'puzzle-runtime', isOpen: gameState.isPuzzleRuntimeVisible, close: () => dispatch({ type: 'CLOSE_PUZZLE_RUNTIME' }), locksBackgroundScroll: false },
        { id: 'dice-roller', isOpen: gameState.isDiceRollerVisible, close: () => dispatch({ type: 'TOGGLE_DICE_ROLLER' }), locksBackgroundScroll: true },
        { id: 'glossary', isOpen: gameState.isGlossaryVisible, close: () => handleOpenGlossary(), locksBackgroundScroll: true },
        { id: 'quest-log', isOpen: gameState.isQuestLogVisible, close: () => dispatch({ type: 'TOGGLE_QUEST_LOG' }), locksBackgroundScroll: true },
        { id: 'notice-board', isOpen: gameState.isNoticeBoardVisible, close: () => dispatch({ type: 'SET_NOTICE_BOARD_VISIBLE', payload: false }), locksBackgroundScroll: true },
        { id: 'broadsheet', isOpen: gameState.isBroadsheetVisible, close: () => dispatch({ type: 'SET_BROADSHEET_VISIBLE', payload: false }), locksBackgroundScroll: true },
        { id: 'investment', isOpen: gameState.isInvestmentBoardVisible, close: () => dispatch({ type: 'TOGGLE_INVESTMENT_BOARD' }), locksBackgroundScroll: true },
        { id: 'trade-route', isOpen: gameState.isTradeRouteDashboardVisible, close: () => dispatch({ type: 'TOGGLE_TRADE_ROUTE_DASHBOARD' }), locksBackgroundScroll: false },
        { id: 'courier', isOpen: gameState.isCourierPouchVisible, close: () => dispatch({ type: 'TOGGLE_COURIER_POUCH' }), locksBackgroundScroll: true },
        { id: 'ledger', isOpen: gameState.isEconomyLedgerVisible, close: () => dispatch({ type: 'TOGGLE_ECONOMY_LEDGER' }), locksBackgroundScroll: true },
        { id: 'commerce', isOpen: gameState.isCommerceDeskVisible, close: () => dispatch({ type: 'TOGGLE_COMMERCE_DESK' }), locksBackgroundScroll: true },
        { id: 'salvage', isOpen: Boolean(gameState.isSalvageModalVisible), close: () => dispatch({ type: 'TOGGLE_SALVAGE_MODAL' }), locksBackgroundScroll: true },
        { id: 'bank', isOpen: Boolean(gameState.isBankModalVisible), close: () => dispatch({ type: 'TOGGLE_BANK_MODAL' }), locksBackgroundScroll: true },
        { id: 'real-estate', isOpen: Boolean(gameState.isRealEstateModalVisible), close: () => dispatch({ type: 'TOGGLE_REAL_ESTATE_MODAL' }), locksBackgroundScroll: true },
        { id: 'shop', isOpen: Boolean(gameState.isShopModalVisible), close: () => dispatch({ type: 'TOGGLE_SHOP_MODAL' }), locksBackgroundScroll: true },
        { id: 'trade-route-modal', isOpen: Boolean(gameState.isTradeRouteModalVisible), close: () => dispatch({ type: 'TOGGLE_TRADE_ROUTE_MODAL' }), locksBackgroundScroll: false },
        { id: 'map', isOpen: gameState.isMapVisible, close: () => onAction({ type: 'toggle_map', label: 'Close Map' }), locksBackgroundScroll: true },
        // ----- UI-2 Escape audit (2026-09-09) -----
        // Every overlay below was mounted by this file (or by DebugModals, which
        // reads the same gameState flags) but had NO Escape route at all: it was
        // either absent from this registry entirely, or present with only a
        // scroll-lock entry while its child bound nothing. Each one was checked
        // for a child Escape binding before being given a fallback `close`, so
        // none of these dismisses two overlays with one key.
        // Ordering is nesting order: a modal opened FROM another must sit above
        // it, so Escape peels the stack one layer at a time.
        { id: 'character-sheet', isOpen: gameState.characterSheetModal.isOpen, close: handleCloseCharacterSheet, locksBackgroundScroll: true },
        // Both rest dialogs open FROM the Party Overlay and handle Escape
        // themselves (ModalDialog's focus trap). They carry no fallback close,
        // but their position still matters: sitting above the Party Overlay is
        // what tells the shared handler to stand down while one of them is up,
        // instead of closing the overlay underneath them.
        { id: 'lodging', isOpen: Boolean(gameState.lodgingOffer), locksBackgroundScroll: true },
        { id: 'long-rest', isOpen: Boolean(gameState.isLongRestModalVisible), locksBackgroundScroll: true },
        { id: 'short-rest', isOpen: Boolean(gameState.isShortRestModalVisible), locksBackgroundScroll: true },
        // Party Overlay is the parent of the character sheet and of both rest
        // dialogs, so it must come after all three.
        { id: 'party', isOpen: gameState.isPartyOverlayVisible, close: handleClosePartyOverlay, locksBackgroundScroll: true },
        // Heist Planning is deliberately NOT Escape-closeable: its only close
        // action is ABORT_HEIST, which throws away the planned job. A stray
        // Escape must not cost the player a heist; the window's ✕ stays the
        // single, deliberate way out. It sits here, above the guild surfaces it
        // is planned from, so that while it is up Escape does not reach past it
        // and close the Thieves Guild interface underneath.
        { id: 'heist-planning', isOpen: gameState.activeHeist?.phase === 'Planning', locksBackgroundScroll: true },
        { id: 'thieves-guild-safehouse', isOpen: Boolean(gameState.isThievesGuildSafehouseVisible && gameState.thievesGuild), close: () => dispatch({ type: 'TOGGLE_THIEVES_GUILD_SAFEHOUSE' }), locksBackgroundScroll: true },
        { id: 'divine-favor', isOpen: Boolean(gameState.isDivineFavorVisible), close: () => dispatch({ type: 'TOGGLE_DIVINE_FAVOR' }), locksBackgroundScroll: true },
        { id: 'organization-dashboard', isOpen: Boolean(gameState.isOrganizationDashboardVisible), close: () => dispatch({ type: 'TOGGLE_ORGANIZATION_DASHBOARD' }), locksBackgroundScroll: true },
        { id: 'thieves-guild', isOpen: gameState.isThievesGuildVisible, close: () => dispatch({ type: 'TOGGLE_THIEVES_GUILD' }), locksBackgroundScroll: true },
        { id: 'dialogue', isOpen: Boolean(gameState.isDialogueInterfaceOpen && gameState.activeDialogueSession), close: () => dispatch({ type: 'END_DIALOGUE_SESSION' }), locksBackgroundScroll: true },
        { id: 'naval-dashboard', isOpen: gameState.isNavalDashboardVisible, close: () => dispatch({ type: 'TOGGLE_NAVAL_DASHBOARD' }), locksBackgroundScroll: true },
        // Dev tools. They are reachable only behind canUseDevTools(), but a
        // developer is still a user and these were the last overlays a player
        // build could strand open.
        { id: 'party-editor', isOpen: Boolean(gameState.isPartyEditorVisible && canUseDevTools()), close: () => dispatch({ type: 'TOGGLE_PARTY_EDITOR_MODAL' }), locksBackgroundScroll: true },
        { id: 'noble-house-list', isOpen: Boolean(gameState.isNobleHouseListVisible), close: () => dispatch({ type: 'TOGGLE_NOBLE_HOUSE_LIST' }), locksBackgroundScroll: true },
        { id: 'gemini-log', isOpen: Boolean(gameState.isGeminiLogViewerVisible), close: () => dispatch({ type: 'TOGGLE_GEMINI_LOG_VIEWER' }), locksBackgroundScroll: true },
        { id: 'unified-log', isOpen: Boolean(gameState.isUnifiedLogViewerVisible), close: () => dispatch({ type: 'TOGGLE_UNIFIED_LOG_VIEWER' }), locksBackgroundScroll: true },
        { id: 'npc-test', isOpen: gameState.isNpcTestModalVisible, close: () => dispatch({ type: 'TOGGLE_NPC_TEST_MODAL' }), locksBackgroundScroll: true },
        // Scroll-lock-only (own Escape in child, or intentionally no fallback close).
        // These bind Escape themselves and must not also appear in the fallback
        // chain — DevMenu, DossierPane and DiscoveryLogPane each install their
        // own `window` keydown listener. They are bottom-of-stack surfaces, so
        // unlike the rest dialogs above their position carries no extra meaning.
        { id: 'dev-menu', isOpen: Boolean(gameState.isDevMenuVisible && canUseDevTools()), locksBackgroundScroll: true },
        { id: 'dossier', isOpen: gameState.isLogbookVisible, locksBackgroundScroll: true },
        { id: 'discovery', isOpen: gameState.isDiscoveryLogVisible, locksBackgroundScroll: true },
    ];
    useModalOrchestration(modalEntries);

    // Best forager's Survival modifier (Wis mod + proficiency bonus if the party
    // member lists Survival among their proficient skills) — drives the travel
    // "Forage en route" biome-yield roll. Max across the party (best forager leads).
    // Active player organization for OrganizationDashboard (GG-695). If none has been
    // founded yet, provide a stable starter guild record that persists on first edit.
    const activeOrganization = useMemo(() => {
        const orgs = gameState.organizations ?? {};
        if (gameState.activeOrganizationId && orgs[gameState.activeOrganizationId]) {
            return orgs[gameState.activeOrganizationId];
        }
        const existing = Object.values(orgs)[0];
        if (existing) return existing;
        return createOrganization(
            "Adventurers' Guild",
            'guild',
            gameState.party[0]?.id ?? 'player',
            gameState.currentLocationId,
        );
    }, [gameState.activeOrganizationId, gameState.organizations, gameState.party, gameState.currentLocationId]);

    const travelSupplies = useMemo(() => partyProvisionInventory(gameState), [gameState.inventory, gameState.companions, gameState.party]);
    const partySurvivalModifier = useMemo(() => {
        // Preserve an honestly weak party: starting at zero silently upgrades
        // every all-negative-Wisdom group to an average forager/navigator.
        let best = Number.NEGATIVE_INFINITY;
        for (const pc of gameState.party) {
            const wisMod = getAbilityModifierValue(pc.finalAbilityScores?.Wisdom ?? pc.abilityScores?.Wisdom ?? 10);
            const proficient = pc.skills?.some(s => s.id === 'survival') ?? false;
            const mod = wisMod + (proficient ? (pc.proficiencyBonus ?? 2) : 0);
            if (mod > best) best = mod;
        }
        return Number.isFinite(best) ? best : 0;
    }, [gameState.party]);

    // Cell discovery is stored in the existing durable Logbook entries. This
    // projection gives MapPane a compact set without inventing a second save
    // collection that could drift from the player's journal.
    const exploredCellIds = useMemo(() => gameState.discoveryLog.flatMap((entry) =>
        entry.flags
            .filter((flag) => flag.key === 'cellId' && typeof flag.value === 'number')
            .map((flag) => flag.value as number)
    ), [gameState.discoveryLog]);

    // Grid retirement: the world map is the atlas from worldSeed; visibility is
    // the sole gate (no mapData grid to require).
    const isMapModalOpen = gameState.isMapVisible;
    const previousMapOpenRef = useRef(isMapModalOpen);
    const mapReturnScrollRef = useRef({ x: 0, y: 0 });

    useEffect(() => {
        const wasMapOpen = previousMapOpenRef.current;

        if (isMapModalOpen && !wasMapOpen) {
            // WindowFrame is fixed, but focus and pointer work inside the map can
            // still move the underlying mobile page; closing should return the
            // player to the play surface position they had before opening it.
            mapReturnScrollRef.current = { x: window.scrollX, y: window.scrollY };
        }

        if (!isMapModalOpen && wasMapOpen) {
            const { x, y } = mapReturnScrollRef.current;
            requestAnimationFrame(() => window.scrollTo(x, y));
        }

        previousMapOpenRef.current = isMapModalOpen;
    }, [isMapModalOpen]);

    const isQuestLogModalOpen = gameState.isQuestLogVisible;
    const isCharacterSheetModalOpen = gameState.characterSheetModal.isOpen;
    const isPartyOverlayModalOpen = gameState.isPartyOverlayVisible;
    const isDossierModalOpen = gameState.isLogbookVisible;
    const isDiscoveryLogModalOpen = gameState.isDiscoveryLogVisible;
    const isGlossaryModalOpen = gameState.isGlossaryVisible;
    const isEncounterModalOpen = gameState.isEncounterModalVisible;
    const isDiceRollerModalOpen = gameState.isDiceRollerVisible;
    const isInvestmentBoardModalOpen = gameState.isInvestmentBoardVisible;
    const isCombatActive = gameState.phase === GamePhase.COMBAT || gameState.phase === GamePhase.BATTLE_MAP_DEMO;
    // Pending source encounters can exist during exploration. They still block
    // rest, but the roster must not tell the player they are taking combat turns.
    const partyRestUnavailableReason = partyRestEnvironmentError
        || (gameState.currentEnemies?.length ? 'Resolve or leave the pending encounter before resting.' : null);

    const mapPaneFocusRef = useFocusTrap<HTMLDivElement>(isMapModalOpen);
    const questLogFocusRef = useFocusTrap<HTMLDivElement>(isQuestLogModalOpen);
    const characterSheetFocusRef = useFocusTrap<HTMLDivElement>(isCharacterSheetModalOpen);
    const partyOverlayFocusRef = useFocusTrap<HTMLDivElement>(isPartyOverlayModalOpen);
    const dossierPaneFocusRef = useFocusTrap<HTMLDivElement>(isDossierModalOpen);
    const discoveryLogFocusRef = useFocusTrap<HTMLDivElement>(isDiscoveryLogModalOpen);
    const glossaryFocusRef = useFocusTrap<HTMLDivElement>(isGlossaryModalOpen);
    const encounterModalFocusRef = useFocusTrap<HTMLDivElement>(isEncounterModalOpen);
    const diceRollerFocusRef = useFocusTrap<HTMLDivElement>(isDiceRollerModalOpen);
    const investmentBoardFocusRef = useFocusTrap<HTMLDivElement>(isInvestmentBoardModalOpen);

    return (
        // NO AnimatePresence wrapper — retired 2026-07-02. Its exit tracking
        // proved unreliable here: it retained an unmounted (keyed!) modal in
        // the DOM forever (Long Rest — state flag false, modal still on
        // screen), and it was the source of the long-standing "same key"
        // warning flood. Modals animate their own entrance; on close they now
        // unmount immediately and honestly.
        <>
            {/* World Map Overlay */}
            {isMapModalOpen && (
                <div key="map" ref={mapPaneFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error displaying the World Map.">
                            <MapPane
                                groundState={gameState}
                                onInspectTerrain={(cellId,sourceBurgId)=>{
                                  // This switches only the inspection surface. The existing
                                  // cartographer owns measured Region/Local generation and
                                  // reviewed travel; accepted feet and discoveries stay put.
                                  requestTerrainSurvey({worldSeed:gameState.worldSeed??0,cellId,sourceBurgId});
                                  dispatch({type:'SET_MAP_SURFACE',payload:'worldforge'});
                                  dispatch({type:'SET_WORLD_VIEW_MODE',payload:'atlas'});
                                  onAction({type:'toggle_map',label:'Inspect terrain'});
                                }}
                                getTownBusinessName={(burgId, plotId) => gameState.worldBusinesses?.['biz_burg_' + burgId + '_plot_' + plotId]?.name}
                                getTownLodging={(burgId, plotId) => [...(gameState.lodgingReservations ?? [])].reverse().find(stay => stay.worldSeed === gameState.worldSeed && stay.burgId === burgId && stay.plotId === plotId)}
                                getTownBuildingHistory={(burgId, plotId) => gameState.townSim?.[burgId]?.buildingEvents?.[plotId]}
                                getTownLife={(burgId) => gameState.townSim?.[burgId]}
                                onTownKeeperAction={(burgId, plotId, kind) => {
                                    // Reuse the registered keeper and normal talk/trade handlers.
                                    // Looking at a floor plan never creates a replacement NPC.
                                    const npcId = `npc_burg_${burgId}_plot_${plotId}`;
                                    const business = gameState.worldBusinesses?.[`biz_burg_${burgId}_plot_${plotId}`];
                                    if (!business || !gameState.generatedNpcs?.[npcId]) {
                                        dispatch({ type: 'ADD_NOTIFICATION', payload: { message: 'The keeper is not available yet.', type: 'info' } });
                                        return;
                                    }
                                    if (!householdNpcAliveAt(gameState.generatedNpcs[npcId], gameState.townSim, getGameDay(gameState.gameTime))) {
                                        dispatch({type: 'ADD_NOTIFICATION', payload: {message: householdNpcLifeStatusAt(gameState.generatedNpcs[npcId], gameState.townSim, getGameDay(gameState.gameTime)) === 'deceased' ? 'The proprietor has died. No successor is recorded to serve here.' : 'The keeper’s current identity could not be verified.', type: 'info'}});
                                        return;
                                    }
                                    dispatch({ type: 'TOGGLE_MAP_VISIBILITY' });
                                    onAction(kind === 'lodging'
                                        ? { type: 'REQUEST_LODGING', label: `Ask about guest beds — ${business.name}`, payload: {businessId: business.id} }
                                        : kind === 'talk'
                                        ? { type: 'talk', label: 'Talk to keeper', targetId: npcId, payload: { targetNpcId: npcId } }
                                        : { type: 'OPEN_DYNAMIC_MERCHANT', label: `Browse Goods — ${business.name}`, payload: { merchantType: merchantTypeForBusiness(business.businessType), buildingId: npcId, seedKey: business.id } });
                                }}
                                worldSeed={gameState.worldSeed}
                                onTileClick={onTileClick}
                                onEnter3DAtCell={onEnter3DAtCell}
                                travelMinutesRemainder={gameState.travelMinutesRemainder}
                                playerWorldPos={playerWorldPos}
                                playerAtlasCellId={gameState.playerCell?.cellId ?? null}
                                gameTime={gameState.gameTime}
                                allow3DEntry={allow3DEntry}
                                onClose={() => onAction({ type: 'toggle_map', label: 'Close Map' })}
                                discoveredHiddenSites={gameState.discoveredHiddenSites}
                                clearedDungeonPaths={gameState.clearedDungeons}
                                allowTravel={gameState.phase === GamePhase.PLAYING}
                                showGenerationControls={gameState.phase === GamePhase.MAIN_MENU}
                                canRegenerateWorld={canRegenerateWorldMap}
                                generationLockedReason={worldGenerationLockedReason}
                                onRegenerateWorld={onRegenerateWorldMap}
                                provisionInventory={travelSupplies}
                                partySize={gameState.party.length}
                                partyGold={gameState.gold}
                                partySurvivalModifier={partySurvivalModifier}
                                transportParty={gameState.party}
                                exploredCellIds={exploredCellIds}
                                activeShip={
                                    gameState.naval.playerShips.find(
                                        s => s.id === gameState.naval.activeShipId
                                    ) ?? null
                                }
                                onSetSail={(destinationBurgId, seaMiles, danger) => {
                                    // Don't start a new voyage while one is already at sea —
                                    // a double-click or re-navigation must not overwrite it.
                                    if (gameState.naval.currentVoyage) return;
                                    dispatch({
                                        type: 'NAVAL_START_VOYAGE',
                                        payload: {
                                            destinationId: String(destinationBurgId),
                                            distance: seaMiles,
                                            danger,
                                        },
                                    });
                                    dispatch({ type: 'TOGGLE_NAVAL_DASHBOARD' });
                                }}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Quest Log Overlay */}
            {isQuestLogModalOpen && (
                <div key="questlog" ref={questLogFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Quest Log.">
                            <QuestLog
                                isOpen={gameState.isQuestLogVisible}
                                onClose={() => dispatch({ type: 'TOGGLE_QUEST_LOG' })}
                                quests={gameState.questLog}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Town Notice Board Overlay (living-world news; reads town live from gameState) */}
            {gameState.isNoticeBoardVisible && (
                <div key="noticeboard">
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Notice Board.">
                            <NoticeBoard />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Town Broadsheet Overlay (living-world newspaper; reads town live from gameState) */}
            {gameState.isBroadsheetVisible && (
                <div key="broadsheet">
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Broadsheet.">
                            <Broadsheet />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Grid retirement: the legacy submap 3D modal (30x20 grid, compass moves)
                is removed. The streamed cell-native world renders via worldViewMode +
                TransitionController. */}

            {/* Character Sheet Modal */}
            {isCharacterSheetModalOpen && gameState.characterSheetModal.character && (
                <div key="charsheet" ref={characterSheetFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error displaying Character Sheet.">
                            <CharacterSheetModal
                                isOpen={gameState.characterSheetModal.isOpen}
                                character={gameState.characterSheetModal.character}
                                companion={gameState.characterSheetModal.character?.id ? gameState.companions[gameState.characterSheetModal.character.id] : null}
                                inventory={gameState.inventory}
                                gold={gameState.gold}
                                onClose={handleCloseCharacterSheet}
                                onAction={onAction}
                                onNavigateToGlossary={handleNavigateToGlossaryFromTooltip}
                                party={gameState.party}
                                rulesEdition={getRulesEdition(gameState)}
                                quests={gameState.questLog}
                                journal={gameState.journal}
                                initialTab={characterSheetInitialTab}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Developer Tools Menu, dev overlays, Party Editor, log viewers, NPC test modal,
                and Noble House List — extracted to DebugModals (GG-20). */}
            <DebugModals
                gameState={gameState}
                dispatch={dispatch}
                onAction={onAction}
                handleDevMenuAction={handleDevMenuAction}
                handleModelChange={handleModelChange}
                isBanterPaused={isBanterPaused}
                toggleBanterPause={toggleBanterPause}
                onClearBanterLogs={onClearBanterLogs}
                onForceBanterTrigger={onForceBanterTrigger}
            />

            {/* Party Overview Overlay */}
            {isPartyOverlayModalOpen && (
                <div key="party" ref={partyOverlayFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error displaying Party Overlay.">
                            <PartyOverlay
                                isOpen={gameState.isPartyOverlayVisible}
                                onClose={handleClosePartyOverlay}
                                party={gameState.party}
                                companions={gameState.companions}
                                onViewCharacterSheet={handleOpenCharacterSheet}
                                onFixMissingChoice={onFixMissingChoice}
                                onDismissMember={handleDismissMember}
                                onLongRest={() => dispatch({ type: 'TOGGLE_LONG_REST_MODAL' })}
                                onShortRest={() => dispatch({ type: 'TOGGLE_SHORT_REST_MODAL' })}
                                shortRestTracker={gameState.shortRestTracker}
                                isCombatActive={isCombatActive}
                                restUnavailableReason={partyRestUnavailableReason}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Short Rest Modal */}
            {gameState.isShortRestModalVisible && (
                <Suspense key="shortrest" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Short Rest Modal.">
                        <RestModal
                            isOpen={gameState.isShortRestModalVisible}
                            locationError={restPlaceError || shortRestPreview.blockReason}
                            party={gameState.party}
                            gameTime={gameState.gameTime}
                            shortRestTracker={gameState.shortRestTracker}
                            onClose={() => dispatch({ type: 'TOGGLE_SHORT_REST_MODAL' })}
                            onConfirm={async (spend) => {
                                // RestModal owns its close callback. Toggling here too
                                // reopened the completed dialog immediately.
                                await onAction({ type: 'SHORT_REST', label: 'Short Rest', payload: { hitPointDiceSpend: spend } });
                            }}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Character Logbook (Journal) */}
            {isDossierModalOpen && (
                <div key="dossier" ref={dossierPaneFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Character Logbook.">
                            <DossierPane
                                isOpen={gameState.isLogbookVisible}
                                onClose={() => onAction({ type: 'TOGGLE_LOGBOOK', label: 'Close Logbook' })}
                                metNpcIds={gameState.metNpcIds}
                                npcMemory={gameState.npcMemory}
                                allNpcs={NPCS}
                                companions={gameState.companions}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Discovery Log (Exploration Journal) */}
            {isDiscoveryLogModalOpen && (
                <div key="discoverylog" ref={discoveryLogFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Discovery Journal.">
                            <DiscoveryLogPane
                                isOpen={gameState.isDiscoveryLogVisible}
                                entries={gameState.discoveryLog}
                                unreadCount={gameState.unreadDiscoveryCount}
                                onClose={() => dispatch({ type: 'TOGGLE_DISCOVERY_LOG_VISIBILITY' })}
                                onMarkRead={(entryId) => dispatch({ type: 'MARK_DISCOVERY_READ', payload: { entryId } })}
                                onMarkAllRead={() => dispatch({ type: 'MARK_ALL_DISCOVERIES_READ' })}
                                npcMemory={gameState.npcMemory}
                                allNpcs={NPCS}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Glossary (Compendium) */}
            {isGlossaryModalOpen && (
                <div key="glossary" ref={glossaryFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Glossary.">
                            <Glossary
                                isOpen={gameState.isGlossaryVisible}
                                onClose={handleOpenGlossary}
                                initialTermId={gameState.selectedGlossaryTermForModal}
                                isDevModeEnabled={gameState.isDevModeEnabled}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Combat Encounter Generation Modal */}
            {isEncounterModalOpen && (
                <div key="encounter" ref={encounterModalFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Encounter Modal.">
                            <EncounterModal
                                isOpen={gameState.isEncounterModalVisible}
                                onClose={() => dispatch({ type: 'HIDE_ENCOUNTER_MODAL' })}
                                encounter={gameState.generatedEncounter}
                                sources={gameState.encounterSources}
                                error={gameState.encounterError}
                                isLoading={gameState.isLoading}
                                onAction={onAction}
                                partyUsed={gameState.tempParty || undefined}
                                onRequestAiGeneration={() => dispatch({ type: 'TRIGGER_AI_ENCOUNTER' })}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Merchant / Trading Interface */}
            {gameState.merchantModal.isOpen && (
                <Suspense key="merchant" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Merchant Interface.">
                        <MerchantModal
                            isOpen={gameState.merchantModal.isOpen}
                            merchantName={gameState.merchantModal.merchantName}
                            merchantInventory={gameState.merchantModal.merchantInventory}
                            playerInventory={gameState.inventory}
                            playerGold={gameState.gold}
                            onClose={() => dispatch({ type: 'CLOSE_MERCHANT' })}
                            onAction={onAction}
                            regionId={currentLocation.regionId}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Temple / Religion Interface */}
            {gameState.templeModal?.isOpen && gameState.templeModal.temple && (
                <Suspense key="temple" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Temple Interface.">
                        <TempleModal
                            isOpen={gameState.templeModal.isOpen}
                            temple={gameState.templeModal.temple}
                            playerGold={gameState.gold}
                            onClose={() => dispatch({ type: 'CLOSE_TEMPLE' })}
                            onAction={onAction}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Divine Favor / Pantheon Panel */}
            {gameState.isDivineFavorVisible && (
                <Suspense key="divine-favor" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Divine Favor Panel.">
                        <DivineFavorPanel
                            isOpen={gameState.isDivineFavorVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_DIVINE_FAVOR' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Organization Management Dashboard (GG-695) */}
            {gameState.isOrganizationDashboardVisible && (
                <Suspense key="organization-dashboard" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Organization Dashboard.">
                        <OrganizationDashboard
                            initialOrganization={activeOrganization}
                            onUpdate={(updatedOrg) => dispatch({ type: 'UPDATE_ORGANIZATION', payload: updatedOrg })}
                            onClose={() => dispatch({ type: 'TOGGLE_ORGANIZATION_DASHBOARD' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Game Guide (AI Assistant) Modal */}
            {gameState.isGameGuideVisible && (
                <Suspense key="gameguide" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Game Guide.">
                        <GameGuideModal
                            isOpen={gameState.isGameGuideVisible}
                            onClose={() => onAction({ type: 'TOGGLE_GAME_GUIDE', label: 'Close Game Guide' })}
                            gameContext={`Current Location: ${currentLocation.name}. Game Time: ${gameState.gameTime.toLocaleString()}.`}
                            devModelOverride={gameState.devModelOverride}
                            onAction={dispatch}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Missing Choice Modal (Level Up / Character Options) */}
            {missingChoiceModal.isOpen && missingChoiceModal.character && missingChoiceModal.missingChoice && (
                <Suspense key="missingchoice" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Selection Modal.">
                        <MissingChoiceModal
                            isOpen={missingChoiceModal.isOpen}
                            characterName={missingChoiceModal.character.name}
                            missingChoice={missingChoiceModal.missingChoice}
                            onClose={onCloseMissingChoice}
                            onConfirm={onConfirmMissingChoice}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Dialogue Interface (Conversation) */}
            {gameState.isDialogueInterfaceOpen && gameState.activeDialogueSession && gameState.party[0] && (NPCS[gameState.activeDialogueSession.npcId] || gameState.generatedNpcs?.[gameState.activeDialogueSession.npcId]) && (
                <Suspense key="dialogue" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Conversation.">
                        <DialogueInterface
                            isOpen={gameState.isDialogueInterfaceOpen}
                            session={gameState.activeDialogueSession}
                            gameState={gameState}
                            npc={(NPCS[gameState.activeDialogueSession.npcId] || gameState.generatedNpcs?.[gameState.activeDialogueSession.npcId])!}
                            playerCharacter={gameState.party[0]}
                            onClose={() => dispatch({ type: 'END_DIALOGUE_SESSION' })}
                            onUpdateSession={(newSession) => dispatch({ type: 'UPDATE_DIALOGUE_SESSION', payload: { session: newSession } })}
                            onTopicOutcome={handleTopicOutcome}
                            onGenerateResponse={generateResponse}
                            onInvite={inviteToParty}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Thieves Guild Interface */}
            {gameState.isThievesGuildVisible && (
                <Suspense key="thievesguild" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Thieves Guild Interface.">
                        <ThievesGuildInterface
                            onClose={() => dispatch({ type: 'TOGGLE_THIEVES_GUILD' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Thieves Guild Safehouse */}
            {gameState.isThievesGuildSafehouseVisible && gameState.thievesGuild && (
                <Suspense key="safehouse" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Safehouse.">
                        <ThievesGuildSafehouse
                            membership={gameState.thievesGuild}
                            onUseService={(serviceId, cost, description) => dispatch({ type: 'USE_GUILD_SERVICE', payload: { serviceId, cost, description } })}
                            onClose={() => dispatch({ type: 'TOGGLE_THIEVES_GUILD_SAFEHOUSE' })}
                            inventory={gameState.inventory}
                            player={gameState.party[0]}
                            locationId={gameState.currentLocationId}
                            fence={gameState.fences?.[gameState.currentLocationId]}
                            onSellFencedItem={(payload) => dispatch({ type: 'SELL_FENCED_ITEM', payload })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Heist Planning Modal */}
            {gameState.activeHeist && gameState.activeHeist.phase === 'Planning' && (
                <Suspense key="heist" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Heist Planning.">
                        <HeistPlanningModal
                            plan={gameState.activeHeist}
                            onSelectApproach={(approach) => {
                                dispatch({ type: 'SELECT_HEIST_APPROACH', payload: { approachType: approach.type } });
                            }}
                            onStartHeist={() => dispatch({ type: 'ADVANCE_HEIST_PHASE' })}
                            onClose={() => dispatch({ type: 'ABORT_HEIST' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Naval Dashboard */}
            {gameState.isNavalDashboardVisible && (() => {
                // The naval system (playerShips + activeShipId) is the sole source of truth.
                const displayShip = gameState.naval.playerShips.find(
                    s => s.id === gameState.naval.activeShipId
                ) ?? null;
                return displayShip ? (
                    <Suspense key="naval" fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Captain's Dashboard.">
                            <ShipPane
                                ship={displayShip}
                                onClose={() => dispatch({ type: 'TOGGLE_NAVAL_DASHBOARD' })}
                                voyage={gameState.naval.currentVoyage}
                                onAdvanceDay={() => {
                                    const SECONDS_PER_SEA_DAY = 86400; // one sea-day = 24h
                                    // Advance voyage first, then tick the world daily loop by one sea-day
                                    // (cosmetic order; both are separate reducer slices).
                                    dispatch({ type: 'NAVAL_ADVANCE_VOYAGE' });
                                    dispatch({ type: 'ADVANCE_TIME', payload: { seconds: SECONDS_PER_SEA_DAY } });
                                }}
                            />
                        </ErrorBoundary>
                    </Suspense>
                ) : (
                    <div key="naval" className="fixed inset-0 z-[var(--z-index-modal-background)] flex items-center justify-center bg-black/80">
                        <div className="bg-gray-800 p-6 rounded border border-sky-600 text-center shadow-xl max-w-md">
                            <h2 className="text-xl font-bold text-sky-300 mb-2">No Active Ship</h2>
                            <p className="text-gray-300 mb-2">You don't yet command a vessel.</p>
                            <p className="text-gray-400 text-sm mb-4">
                                A seaworthy sloop can be acquired at the harbor for{' '}
                                <span className="text-amber-300 font-semibold">{STARTER_SHIP_COST} gp</span>.
                            </p>
                            {(() => {
                                const canAfford = gameState.gold >= STARTER_SHIP_COST;
                                return (
                                    <div className="flex items-center justify-center gap-3">
                                        <Button
                                            onClick={() => dispatch({ type: 'NAVAL_PURCHASE_STARTER_SHIP' })}
                                            disabled={!canAfford}
                                            title={canAfford ? undefined : `You need ${STARTER_SHIP_COST} gp (you have ${gameState.gold} gp).`}
                                            type="button" variant="primary"
                                        >
                                            Acquire a Sloop ({STARTER_SHIP_COST} gp)
                                        </Button>
                                        <Button
                                            onClick={() => dispatch({ type: 'TOGGLE_NAVAL_DASHBOARD' })}
                                            type="button" variant="secondary"
                                        >
                                            Close
                                        </Button>
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                );
            })()}

            {/* Lockpicking Modal (Dev Tool / Puzzle System) */}
            {gameState.isLockpickingModalVisible && gameState.activeLock && gameState.party[0] && (
                <Suspense key="lockpicking" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Lockpicking Interface.">
                        <LockpickingModal
                            isOpen={gameState.isLockpickingModalVisible}
                            onClose={() => dispatch({ type: 'CLOSE_LOCKPICKING_MODAL' })}
                            lock={gameState.activeLock}
                            character={gameState.party[0]}
                            inventory={gameState.inventory}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Puzzle Runtime Modal (Puzzles-owned gameplay surface) */}
            {gameState.isPuzzleRuntimeVisible && gameState.activePuzzle && gameState.party[0] && (
                <Suspense key="puzzle-runtime" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Puzzle Interface.">
                        <PuzzleRuntimeModal
                            isOpen={gameState.isPuzzleRuntimeVisible}
                            onClose={() => dispatch({ type: 'CLOSE_PUZZLE_RUNTIME' })}
                            puzzle={gameState.activePuzzle}
                            character={gameState.party[0]}
                            dispatch={dispatch}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* 3D Dice Roller Modal */}
            {isDiceRollerModalOpen && (
                <div key="diceroller" ref={diceRollerFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Dice Roller.">
                            <DiceRollerModal
                                isOpen={gameState.isDiceRollerVisible}
                                onClose={() => dispatch({ type: 'TOGGLE_DICE_ROLLER' })}
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Ollama Dependency Modal.
                Suppressed while the opening-situation gate is showing its own
                surface (generating / model-unavailable): during entry the gate
                owns the Ollama messaging, so showing this general explainer too
                produced two stacked windows. It resumes for all other Ollama use. */}
            {gameState.isOllamaDependencyModalVisible
                && gameState.gameEntry?.status !== 'generating'
                && gameState.gameEntry?.status !== 'model-unavailable' && (
                <Suspense key="ollama" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Ollama Dependency Modal.">
                        <OllamaDependencyModal
                            isOpen={gameState.isOllamaDependencyModalVisible}
                            onClose={() => dispatch({ type: 'HIDE_OLLAMA_DEPENDENCY_MODAL' })}
                            onDontShowAgain={onOllamaDontShowAgain || (() => { })}
                            isDevModeEnabled={gameState.isDevModeEnabled}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Investment Board */}
            {gameState.isInvestmentBoardVisible && (
                <div key="investment" ref={investmentBoardFocusRef} tabIndex={-1}>
                    <Suspense fallback={<LoadingSpinner />}>
                        <ErrorBoundary fallbackMessage="Error in Investment Board.">
                            <InvestmentBoard
                                isOpen={gameState.isInvestmentBoardVisible}
                                onClose={() => dispatch({ type: 'TOGGLE_INVESTMENT_BOARD' })}
                                onInvestInCaravan={(routeId, amount) =>
                                    dispatch({ type: 'INVEST_IN_CARAVAN', payload: { tradeRouteId: routeId, goldAmount: amount } })
                                }
                                onTakeLoan={(offer, amount, duration) =>
                                    dispatch({
                                        type: 'TAKE_LOAN',
                                        payload: {
                                            lenderId: offer.lenderId,
                                            factionId: offer.factionId,
                                            amount,
                                            interestRate: offer.interestRate,
                                            durationDays: duration,
                                        },
                                    })
                                }
                            />
                        </ErrorBoundary>
                    </Suspense>
                </div>
            )}

            {/* Trade Route Dashboard */}
            {gameState.isTradeRouteDashboardVisible && (
                <Suspense key="traderoute" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Trade Route Dashboard.">
                        <TradeRouteDashboard
                            tradeRoutes={gameState.economy.tradeRoutes}
                            marketEvents={gameState.economy.marketEvents}
                            onClose={() => dispatch({ type: 'TOGGLE_TRADE_ROUTE_DASHBOARD' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Ledger Book */}
            {gameState.isEconomyLedgerVisible && (
                <Suspense key="ledger" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Ledger Book.">
                        <LedgerBook
                            isOpen={gameState.isEconomyLedgerVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_ECONOMY_LEDGER' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Courier Pouch */}
            {gameState.isCourierPouchVisible && (
                <Suspense key="courier" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Courier Pouch.">
                        <CourierPouch
                            isOpen={gameState.isCourierPouchVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_COURIER_POUCH' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Commerce Desk — dedicated non-debug home for businesses, trade, ventures, couriers (E-G1) */}
            {gameState.isCommerceDeskVisible && (
                <Suspense key="commerce" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Commerce Desk.">
                        <CommerceDesk
                            isOpen={gameState.isCommerceDeskVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_COMMERCE_DESK' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Salvage Modal — equipment breakdown workshop interface */}
            {gameState.isSalvageModalVisible && (
                <Suspense key="salvage" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Salvage Modal.">
                        <SalvageModal
                            onClose={() => dispatch({ type: 'TOGGLE_SALVAGE_MODAL' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Bank Modal — loans, credit, and investments */}
            {gameState.isBankModalVisible && (
                <Suspense key="bank" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Bank Modal.">
                        <BankModal
                            isOpen={gameState.isBankModalVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_BANK_MODAL' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Real Estate Modal — property deeds and commercial management */}
            {gameState.isRealEstateModalVisible && (
                <Suspense key="real-estate" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Real Estate Modal.">
                        <RealEstateModal
                            isOpen={gameState.isRealEstateModalVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_REAL_ESTATE_MODAL' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Shop Modal — merchant trading and wares */}
            {gameState.isShopModalVisible && (
                <Suspense key="shop" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Shop Modal.">
                        <ShopModal
                            isOpen={gameState.isShopModalVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_SHOP_MODAL' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

            {/* Trade Route Modal — caravan logistics and market intelligence */}
            {gameState.isTradeRouteModalVisible && (
                <Suspense key="trade-route-modal" fallback={<LoadingSpinner />}>
                    <ErrorBoundary fallbackMessage="Error in Trade Route Modal.">
                        <TradeRouteModal
                            isOpen={gameState.isTradeRouteModalVisible}
                            onClose={() => dispatch({ type: 'TOGGLE_TRADE_ROUTE_MODAL' })}
                        />
                    </ErrorBoundary>
                </Suspense>
            )}

        {gameState.lodgingOffer && <Suspense key="lodging" fallback={<LoadingSpinner />}>
            <LodgingModal offer={gameState.lodgingOffer.offer} gold={getPartyFundsGp(gameState)} error={gameState.lodgingOffer.error}
                onClose={() => dispatch({type: 'SHOW_LODGING_OFFER', payload: null})}
                onConfirm={async () => { await onAction({type: 'BOOK_LODGING', label: 'Reserve guest beds', payload: {offer: gameState.lodgingOffer!.offer}}); }} />
        </Suspense>}

        {/* Long Rest Modal */}
        {gameState.isLongRestModalVisible && (
            <Suspense key="longrest" fallback={<LoadingSpinner />}>
                <ErrorBoundary fallbackMessage="Error in Long Rest Modal.">
                    <LongRestModal
                        isOpen={gameState.isLongRestModalVisible}
                        party={gameState.party}
                        companions={gameState.companions}
                        inventory={gameState.inventory}
                        gameTime={gameState.gameTime}
                        lastLongRestAt={gameState.lastLongRestAt}
                        locationError={restPlaceError || longRestPreview.blockReason}
                        restWarning={longRestPreview.warning}
                        lodgingName={gameState.lodgingRestAdmission ? gameState.lodgingReservations?.find(stay => stay.id === gameState.lodgingRestAdmission?.reservationId)?.businessName : undefined}
                        waitLocationError={waitPlaceError}
                        onWait={async (seconds) => { const error = await restEnvironmentError(gameState); if (error) throw new Error(error); await onAction({type: 'wait', label: 'Wait here', payload: {seconds}} as Action); }}
                        rulesEdition={getRulesEdition(gameState)}
                        onClose={() => dispatch({ type: 'TOGGLE_LONG_REST_MODAL' })}
                        onConfirm={async (choices) => {
                            // Route confirmation through the same gameplay
                            // pipeline as every other Action Pane command. A
                            // direct reducer dispatch restores resources but
                            // skips planar rules, overnight world work, journal
                            // rollover, and the promised eight-hour advance.
                            // LongRestModal closes itself after this callback,
                            // so the action must not toggle the modal a second time.
                            await onAction({
                                type: 'LONG_REST',
                                label: 'Long Rest',
                                payload: { racialRestChoices: choices, lodgingRestAdmission: gameState.lodgingRestAdmission ?? undefined },
                            } as unknown as Action);
                        }}
                    />
                </ErrorBoundary>
            </Suspense>
        )}
        </>
    );
};

export default GameModals;
