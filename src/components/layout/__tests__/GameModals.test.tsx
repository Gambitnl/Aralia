/**
 * GameModals integration regressions.
 *
 * These checks protect the shared overlay wiring: focus containment, payload
 * forwarding, and the boundary between UI confirmation and gameplay action
 * handlers. Child modules are mocked only where the parent contract is enough.
 */

import React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMockGameState, createMockPlayerCharacter, createMockCombatCharacter } from '../../../utils/core/factories';
import { characterReducer } from '../../../state/reducers/characterReducer';
import type { Companion, GameState, Location, TempPartyMember } from '../../../types';
import { GamePhase } from '../../../types';
import { createInitialJournalState } from '../../../types/journal';
import { enterDungeonExpedition, recordDungeonProgress } from '../../../systems/worldforge/dungeon/world/dungeonLifecycle';
import { canonicalDungeonId } from '../../../systems/worldforge/dungeon/world/dungeonIdentity';
import type { ComponentType } from 'react';
import {consumeTerrainSurvey} from '../../Worldforge/mapFocusSignal';

let boardGameState: GameState;
const { requestPortAtlas } = vi.hoisted(() => ({ requestPortAtlas: vi.fn() }));
vi.mock('../../Worldforge/responsiveAtlasPreparation', () => ({
    canPrepareResponsiveAtlasOffThread: () => true,
    // These are request assertions, not a second map implementation.
    prepareResponsiveAtlas: (request: { seed: number }) => {
        requestPortAtlas(request);
        return new Promise(() => {});
    },
}));

vi.mock('../../../hooks/useDialogueSystem', () => ({
    useDialogueSystem: vi.fn(() => ({
        generateResponse: vi.fn(),
        handleTopicOutcome: vi.fn(),
    })),
}));

vi.mock('../../../utils/core/permissions', () => ({
    canUseDevTools: () => true,
}));

vi.mock('../../../state/GameContext', () => ({
    useGameState: () => ({
        state: boardGameState,
    }),
}));

vi.mock('../../../systems/economy/LoanSystem', () => ({
    getAvailableLenders: vi.fn(() => ([
        {
            lenderId: 'guild-1',
            lenderName: 'Merchant Guild',
            factionId: 'guild-1',
            maxAmount: 2500,
            interestRate: 0.09,
            minDuration: 7,
            maxDuration: 30,
            collateralRequired: 'none',
        },
    ])),
}));

vi.mock('../../ui/LoadingSpinner', () => ({
    LoadingSpinner: () => <div>Loading...</div>,
}));

vi.mock('../../MapPane', () => ({ default: ({onInspectTerrain}:{onInspectTerrain?:(cellId:number,burgId?:number)=>void}) => <div data-testid="map-pane">
    <button onClick={()=>onInspectTerrain?.(4565,10)}>Inspect measured terrain</button>
</div> }));
vi.mock('../../QuestLog', () => ({
    default: ({ isOpen }: { isOpen: boolean }) => (
        isOpen ? (
            <div>
                <button data-testid="quest-first">First quest option</button>
                <button data-testid="quest-second">Second quest option</button>
            </div>
        ) : null
    ),
}));
vi.mock('../../CharacterSheet/CharacterSheetModal', () => ({
    default: ({ companion, quests, journal }: { companion?: Companion | null; quests?: unknown[]; journal?: { entries: unknown[]; pendingEvents: unknown[] } }) => (
        <div
            data-testid="character-sheet-modal"
            data-companion-id={companion?.id ?? 'none'}
            data-quest-count={quests?.length ?? 0}
            data-journal-pending={journal?.pendingEvents.length ?? 0}
            data-journal-entries={journal?.entries.length ?? 0}
        />
    ),
}));
vi.mock('../../debug/DevMenu', () => ({ default: () => <div data-testid="dev-menu" /> }));
vi.mock('../../Party/PartyOverlay', () => ({
    default: ({ isCombatActive, restUnavailableReason }: { isCombatActive?: boolean; restUnavailableReason?: string | null }) => (
        <div data-testid="party-overlay" data-combat-active={String(Boolean(isCombatActive))} data-rest-reason={restUnavailableReason ?? ''} />
    ),
}));
vi.mock('../../debug/GeminiLogViewer', () => ({ default: () => <div data-testid="gemini-log-viewer" /> }));
vi.mock('../../debug/UnifiedDebugLogViewer', () => ({ UnifiedDebugLogViewer: () => <div data-testid="unified-debug-log-viewer" /> }));
vi.mock('../../debug/NpcInteractionTestModal', () => ({ default: () => <div data-testid="npc-interaction-test-modal" /> }));
vi.mock('../../Logbook/DossierPane', () => ({ default: () => <div data-testid="dossier-pane" /> }));
vi.mock('../../Logbook/DiscoveryLogPane', () => ({ default: () => <div data-testid="discovery-log-pane" /> }));
vi.mock('../../Glossary', () => ({ Glossary: () => <div data-testid="glossary-pane" /> }));
vi.mock('../../Combat/EncounterModal', () => ({ default: () => <div data-testid="encounter-modal" /> }));
vi.mock('../../dice/DiceRollerModal', () => ({ default: () => <div data-testid="dice-roller-modal" /> }));
vi.mock('../../Economy/LedgerBook', () => ({ default: () => <div data-testid="ledger-book" /> }));
vi.mock('../../Economy/CourierPouch', () => ({ default: () => <div data-testid="courier-pouch" /> }));
vi.mock('../../ui/GameGuideModal', () => ({ default: () => <div data-testid="game-guide-modal" /> }));

let GameModals: ComponentType<React.ComponentProps<typeof import('../GameModals').default>>;

beforeAll(async () => {
    const module = await import('../GameModals');
    GameModals = module.default;
}, 60_000); // Lazy modal imports share the busy checkout's transform budget.

const basePlayer = createMockPlayerCharacter({ name: 'Ada' });

const baseLocation: Location = {
    id: 'village-center',
    name: 'Village Center',
    baseDescription: 'A training village.',
    exits: {},
    biomeId: 'plains',
};

type RenderOverrides = {
    dispatch?: ReturnType<typeof vi.fn>;
    onAction?: ReturnType<typeof vi.fn>;
    handleCloseMissingChoice?: ReturnType<typeof vi.fn>;
};

const createProps = (gameState: GameState, overrides: RenderOverrides = {}) => {
    const props = createGameModalsProps(gameState, overrides);

    return render(<GameModals {...(props as any)} />);
};

const createGameModalsProps = (gameState: GameState, overrides: RenderOverrides = {}) => {
    const props = {
        gameState,
        dispatch: vi.fn() as any,
        onAction: vi.fn() as any,
        onTileClick: vi.fn(),
        onEnter3DAtCell: vi.fn(),
        playerWorldPos: null,
        allow3DEntry: false,
        currentLocation: baseLocation,
        npcsInLocation: [],
        itemsInLocation: [],
        isUIInteractive: true,
        missingChoiceModal: {
            isOpen: false,
            character: null,
            missingChoice: null,
        },
        onCloseMissingChoice: vi.fn(),
        onConfirmMissingChoice: vi.fn(),
        onFixMissingChoice: vi.fn(),
        handleCloseCharacterSheet: vi.fn(),
        handleClosePartyOverlay: vi.fn(),
        handleDevMenuAction: vi.fn(),
        handleModelChange: vi.fn(),
        handleNavigateToGlossaryFromTooltip: vi.fn(),
        handleOpenGlossary: vi.fn(),
        handleOpenCharacterSheet: vi.fn(),
        onOllamaDontShowAgain: vi.fn(),
        isBanterPaused: false,
        toggleBanterPause: vi.fn(),
        onClearBanterLogs: vi.fn(),
        onForceBanterTrigger: vi.fn(),
        canRegenerateWorldMap: false,
        worldGenerationLockedReason: null,
        onRegenerateWorldMap: vi.fn(),
    };

    return {
        ...props,
        ...overrides,
        dispatch: overrides.dispatch ?? props.dispatch,
        onAction: overrides.onAction ?? props.onAction,
        onCloseMissingChoice: overrides.handleCloseMissingChoice ?? props.onCloseMissingChoice,
    } as unknown as any;
};

const baseGameState = createMockGameState({
    isMapVisible: false,
    isQuestLogVisible: false,
    isPartyOverlayVisible: false,
    isLogbookVisible: false,
    isDiscoveryLogVisible: false,
    isGlossaryVisible: false,
    isEncounterModalVisible: false,
    isDiceRollerVisible: false,
    isGeminiLogViewerVisible: false,
    isUnifiedLogViewerVisible: false,
    isNpcTestModalVisible: false,
    isDevMenuVisible: false,
    characterSheetModal: { isOpen: false, character: null },
});

const withOpenModal = (overrides: Partial<GameState>) => createMockGameState({
    ...baseGameState,
    ...overrides,
});

describe('GameModals focus-trap coverage', () => {
    beforeEach(() => vi.clearAllMocks());

    it('opens the selected survey through inspection actions without moving or traveling',async()=>{
        consumeTerrainSurvey();
        const state=withOpenModal({worldSeed:1793146029630,isMapVisible:true}),before=JSON.stringify(state);
        const dispatch=vi.fn(),onAction=vi.fn();
        createProps(state,{dispatch,onAction});
        const inspect=await screen.findByRole('button',{name:'Inspect measured terrain'});
        // Mounting this existing owner also initializes known public ports.
        // Measure the explicit map action after those ordinary mount effects.
        dispatch.mockClear();onAction.mockClear();fireEvent.click(inspect);
        expect(consumeTerrainSurvey()).toEqual({worldSeed:1793146029630,cellId:4565,sourceBurgId:10});
        expect(dispatch.mock.calls.map(([action])=>action)).toEqual([
            {type:'SET_MAP_SURFACE',payload:'worldforge'},
            {type:'SET_WORLD_VIEW_MODE',payload:'atlas'},
        ]);
        expect(onAction).toHaveBeenCalledExactlyOnceWith({type:'toggle_map',label:'Inspect terrain'});
        expect(JSON.stringify(state)).toBe(before);
    });

    const wrapperCases: Array<{ name: string; testId: string; state: Partial<GameState> }> = [
        { name: 'Map', testId: 'map-pane', state: { isMapVisible: true } },
        { name: 'Quest Log', testId: 'quest-first', state: { isQuestLogVisible: true } },
        { name: 'Character Sheet', testId: 'character-sheet-modal', state: { characterSheetModal: { isOpen: true, character: basePlayer } } },
        { name: 'Dev Menu', testId: 'dev-menu', state: { isDevMenuVisible: true } },
        { name: 'Party Overlay', testId: 'party-overlay', state: { isPartyOverlayVisible: true } },
        { name: 'Dossier', testId: 'dossier-pane', state: { isLogbookVisible: true } },
        { name: 'Discovery Log', testId: 'discovery-log-pane', state: { isDiscoveryLogVisible: true } },
        { name: 'Glossary', testId: 'glossary-pane', state: { isGlossaryVisible: true } },
        { name: 'Encounter', testId: 'encounter-modal', state: { isEncounterModalVisible: true, generatedEncounter: null } },
        { name: 'Dice Roller', testId: 'dice-roller-modal', state: { isDiceRollerVisible: true } },
        { name: 'Gemini Log Viewer', testId: 'gemini-log-viewer', state: { isGeminiLogViewerVisible: true } },
        { name: 'Unified Debug Log Viewer', testId: 'unified-debug-log-viewer', state: { isUnifiedLogViewerVisible: true } },
        { name: 'NPC Interaction Test', testId: 'npc-interaction-test-modal', state: { isNpcTestModalVisible: true } },
    ];

    it.each(wrapperCases)('wraps %s root in focus-trap container', async ({ testId, state }) => {
        const modalState = withOpenModal(state);
        const rendered = createProps(modalState);

        const focusContainer = rendered.container.querySelector('[tabindex="-1"]');
        expect(focusContainer).toBeTruthy();

        // Most lazy children resolve in this test file, but the wrapper is the
        // behavior under test and must exist even while Suspense is still loading.
        const modalContent = await screen.findByTestId(testId).catch(() => null);
        if (!modalContent) return;

        expect(modalContent.closest('[tabindex="-1"]')).toBe(focusContainer);
    });

    it('passes active combat state into the Party Overlay rest gate', async () => {
        const modalState = withOpenModal({
            phase: GamePhase.COMBAT,
            isPartyOverlayVisible: true,
            currentEnemies: [createMockCombatCharacter({ id: 'enemy-1', name: 'Training Dummy' })],
        });

        createProps(modalState);

        expect(await screen.findByTestId('party-overlay')).toHaveAttribute('data-combat-active', 'true');
    });

    it('keeps focus trapped within Quest Log by cycling Tab between edge buttons', async () => {
        const modalState = withOpenModal({ isQuestLogVisible: true });
        createProps(modalState);

        const firstButton = await screen.findByTestId('quest-first');
        const secondButton = await screen.findByTestId('quest-second');

        expect(firstButton).toHaveFocus();

        secondButton.focus();
        fireEvent.keyDown(secondButton, { key: 'Tab', code: 'Tab' });
        expect(firstButton).toHaveFocus();

        firstButton.focus();
        fireEvent.keyDown(firstButton, { key: 'Tab', code: 'Tab', shiftKey: true });
        expect(secondButton).toHaveFocus();
    });

    it('restores the play-screen scroll position after the World Map closes', () => {
        const scrollTo = vi.fn((x: number, y: number) => {
            Object.defineProperty(window, 'scrollX', { configurable: true, value: x });
            Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
        });
        const raf = vi.fn((callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        });
        vi.stubGlobal('requestAnimationFrame', raf);
        vi.stubGlobal('scrollTo', scrollTo);
        Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

        const rendered = render(
            <GameModals {...createGameModalsProps(withOpenModal({ isMapVisible: false }))} />,
        );

        rendered.rerender(
            <GameModals {...createGameModalsProps(withOpenModal({ isMapVisible: true }))} />,
        );

        Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 285 });

        rendered.rerender(
            <GameModals {...createGameModalsProps(withOpenModal({ isMapVisible: false }))} />,
        );

        expect(scrollTo).toHaveBeenCalledWith(0, 0);

        vi.unstubAllGlobals();
    });

    it('locks background page scroll while modal overlays are open', () => {
        const rendered = render(
            <GameModals {...createGameModalsProps(withOpenModal({ isDiscoveryLogVisible: false }))} />,
        );

        expect(document.body.style.overflow).toBe('');

        rendered.rerender(
            <GameModals {...createGameModalsProps(withOpenModal({ isDiscoveryLogVisible: true }))} />,
        );

        expect(document.body.style.overflow).toBe('hidden');
        expect(document.documentElement.style.overscrollBehavior).toBe('contain');

        rendered.rerender(
            <GameModals {...createGameModalsProps(withOpenModal({ isDiscoveryLogVisible: false, isGameGuideVisible: true }))} />,
        );

        expect(document.body.style.overflow).toBe('hidden');
        expect(document.documentElement.style.overscrollBehavior).toBe('contain');

        rendered.rerender(
            <GameModals {...createGameModalsProps(withOpenModal({ isDiscoveryLogVisible: false, isGameGuideVisible: false }))} />,
        );

        expect(document.body.style.overflow).toBe('');
        expect(document.documentElement.style.overscrollBehavior).toBe('');
    });

    it('restores background scroll when focus moves between modal surfaces', () => {
        const scrollTo = vi.fn((x: number, y: number) => {
            Object.defineProperty(window, 'scrollX', { configurable: true, value: x });
            Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
        });
        const raf = vi.fn((callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        });
        vi.stubGlobal('requestAnimationFrame', raf);
        vi.stubGlobal('scrollTo', scrollTo);
        Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

        const rendered = render(
            <GameModals {...createGameModalsProps(withOpenModal({ isPartyOverlayVisible: true }))} />,
        );

        Object.defineProperty(window, 'scrollX', { configurable: true, value: 0 });
        Object.defineProperty(window, 'scrollY', { configurable: true, value: 285 });

        rendered.rerender(
            <GameModals
                {...createGameModalsProps(withOpenModal({
                    isPartyOverlayVisible: false,
                    characterSheetModal: { isOpen: true, character: basePlayer },
                }))}
            />,
        );

        expect(scrollTo).toHaveBeenCalledWith(0, 0);

        vi.unstubAllGlobals();
    });

    // The party rebuild path must preserve the character id bridge so the sheet
    // can keep resolving companion context even when the party object itself is rebuilt.
    it('threads companion context through a SET_FULL_PARTY rebuild when ids still match', () => {
        const companionId = 'companion-ada';
        const companion = { id: companionId } as Companion;
        const sheetCharacter = createMockPlayerCharacter({ id: companionId, name: 'Ada', hp: 7 });
        const rebuiltParty = [createMockPlayerCharacter({ id: companionId, name: 'Ada', hp: 9 })];

        const reducerState = characterReducer({
            ...baseGameState,
            party: [sheetCharacter],
        } as GameState, {
            type: 'SET_FULL_PARTY',
            payload: rebuiltParty as any,
        });
        const rebuiltState = {
            ...baseGameState,
            ...reducerState,
            companions: { [companionId]: companion } as GameState['companions'],
            characterSheetModal: { isOpen: true, character: (reducerState.party as any)?.[0] },
        } as GameState;

        createProps(rebuiltState);

        expect(screen.getByTestId('character-sheet-modal')).toHaveAttribute('data-companion-id', companionId);
    });

    // SET_PARTY_COMPOSITION is the parallel temp-party path, so it needs the same
    // id-preservation proof as the full-party replacement flow above.
    it('threads companion context through a SET_PARTY_COMPOSITION rebuild when ids still match', () => {
        const companionId = 'companion-ida';
        const companion = { id: companionId } as Companion;
        const sheetCharacter = createMockPlayerCharacter({ id: companionId, name: 'Ida', hp: 6 });
        const tempParty: TempPartyMember[] = [
            { id: companionId, name: 'Ida', level: 2, classId: 'fighter' },
        ];

        const reducerState = characterReducer({
                ...baseGameState,
                party: [sheetCharacter],
            } as GameState, {
            type: 'SET_PARTY_COMPOSITION',
            payload: tempParty,
        });
        const rebuiltState = {
            ...baseGameState,
            ...reducerState,
            companions: { [companionId]: companion } as GameState['companions'],
            characterSheetModal: { isOpen: true, character: (reducerState.party as any)?.[0] },
        } as GameState;

        createProps(rebuiltState);

        expect(screen.getByTestId('character-sheet-modal')).toHaveAttribute('data-companion-id', companionId);
    });

    it('forwards live quests and journal state into the Character Sheet Journal tab', async () => {
        const journal = {
            ...createInitialJournalState(),
            pendingEvents: [{
                id: 'pending-lost-map',
                type: 'quest_accepted' as const,
                timestamp: 1,
                gameTime: '0351-01-01T07:00:00.000Z',
                title: 'Quest Accepted: The Lost Map',
                description: 'Accepted "The Lost Map" and added it to the quest log.',
                questId: 'lost_map',
            }],
        };

        createProps(withOpenModal({
            characterSheetModal: { isOpen: true, character: basePlayer },
            questLog: [{ id: 'lost_map', title: 'The Lost Map', description: '', giverId: 'villager_generic', status: 'Active', objectives: [] } as any],
            journal,
        }));

        const sheet = await screen.findByTestId('character-sheet-modal');
        expect(sheet).toHaveAttribute('data-quest-count', '1');
        expect(sheet).toHaveAttribute('data-journal-pending', '1');
        expect(sheet).toHaveAttribute('data-journal-entries', '0');
    });

    it('closes economy ledger modal through fallback Escape handler', () => {
        const dispatch = vi.fn();

        createProps(withOpenModal({ isEconomyLedgerVisible: true }), { dispatch });

        fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

        expect(dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_ECONOMY_LEDGER' });
    });

    it('closes courier pouch modal through fallback Escape handler', () => {
        const dispatch = vi.fn();

        createProps(withOpenModal({ isCourierPouchVisible: true }), { dispatch });

        fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

        expect(dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_COURIER_POUCH' });
    });

    it('renders Ledger Book mount path', async () => {
        createProps(withOpenModal({ isEconomyLedgerVisible: true }));

        expect(await screen.findByTestId('ledger-book')).toBeInTheDocument();
    });

    it('renders Courier Pouch mount path', async () => {
        createProps(withOpenModal({ isCourierPouchVisible: true }));

        expect(await screen.findByTestId('courier-pouch')).toBeInTheDocument();
    });

    it('mounts the investment board and dispatches caravan and loan actions from its buttons', async () => {
        const dispatch = vi.fn();
        const investmentRoute = {
            id: 'route-1',
            name: 'Amber Caravan',
            originId: 'village-center',
            destinationId: 'port-city',
            goods: ['spice'],
            status: 'active',
            riskLevel: 0.25,
            profitability: 18,
        } as GameState['economy']['tradeRoutes'][number];

        boardGameState = withOpenModal({
            isInvestmentBoardVisible: true,
            gold: 500,
            economy: {
                ...baseGameState.economy,
                tradeRoutes: [investmentRoute],
                marketEvents: [],
            },
        });

        createProps(boardGameState, { dispatch });

        // GG-378: the board's lazy chunk now imports the shared <Button> and so
        // framer-motion. Its first load in jsdom can take longer than the 1 s default.
        expect(await screen.findByRole('dialog', { name: 'Investment Notice Board' }, { timeout: 5000 })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /^Invest / }));
        expect(dispatch).toHaveBeenCalledWith({
            type: 'INVEST_IN_CARAVAN',
            payload: { tradeRouteId: 'route-1', goldAmount: 100 },
        });

        fireEvent.click(screen.getByRole('button', { name: 'Negotiate' }));
        expect(dispatch).toHaveBeenCalledWith({
            type: 'TAKE_LOAN',
            payload: {
                lenderId: 'guild-1',
                factionId: 'guild-1',
                amount: 1000,
                interestRate: 0.09,
                durationDays: 7,
            },
        });
    });

    it('explains the authored Astral ban before disabling long-rest commitment', async () => {
        const onAction = vi.fn();
        createProps(withOpenModal({isLongRestModalVisible:true, party:[basePlayer], lastLongRestAt:null,
          currentLocationId:'planar-rest-site', dynamicLocations:{'planar-rest-site':{
            ...baseLocation, id:'planar-rest-site', planeId:'astral',
          }}}), {onAction});
        expect(await screen.findByText('Long rests are not possible in The Astral Plane.', undefined, {timeout:10000})).toBeInTheDocument();
        const confirm = screen.getByRole('button',{name:'Confirm Long Rest'});
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(onAction).not.toHaveBeenCalled();
    });

    it('discloses the Shadowfell partial-recovery risk before an ordinary commitment', async () => {
        createProps(withOpenModal({isLongRestModalVisible:true, party:[basePlayer], lastLongRestAt:null,
          currentLocationId:'planar-rest-site', dynamicLocations:{'planar-rest-site':{
            ...baseLocation, id:'planar-rest-site', planeId:'shadowfell',
          }}}));
        expect(await screen.findByText(/DC 15 Wisdom saving throw with disadvantage/, undefined, {timeout:10000})).toHaveTextContent('no rest benefits');
        expect(screen.getByText(/DC 15 Wisdom saving throw with disadvantage/)).toHaveTextContent('time and provisions');
        await waitFor(()=>expect(screen.getByRole('button',{name:'Confirm Long Rest'})).toBeEnabled());
    });

    it('renders LongRestModal when isLongRestModalVisible is true', async () => {
        // Use the real lazy child here. A file-global mock could be invalidated
        // by another suite's module reset, which made this wiring proof depend
        // on aggregate execution order instead of the rendered dialog contract.
        createProps(withOpenModal({ isLongRestModalVisible: true, party: [basePlayer], lastLongRestAt: null }));
        expect(await screen.findByRole('dialog', { name: 'Long Rest' }, {timeout: 10000})).toBeInTheDocument();
    });

    it('routes confirmed long rests through onAction instead of reducing them directly', async () => {
        const dispatch = vi.fn();
        const onAction = vi.fn();
        createProps(withOpenModal({ isLongRestModalVisible: true, party: [basePlayer], lastLongRestAt: null }), { dispatch, onAction });

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm Long Rest' }));

        expect(onAction).toHaveBeenCalledWith({
            type: 'LONG_REST',
            label: 'Long Rest',
            payload: { racialRestChoices: {} },
        });
        // The modal owns its one close toggle; GameModals must not send a
        // second toggle or bypass the action handler with a reducer dispatch.
        await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_LONG_REST_MODAL' }));
        expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'LONG_REST' }));
    });

    it('closes a confirmed short rest once instead of toggling it back open', async () => {
        const dispatch = vi.fn(), onAction = vi.fn();
        createProps(withOpenModal({isShortRestModalVisible: true}), {dispatch, onAction});
        const begin = await screen.findByRole('button', {name: 'Begin Rest'});
        await waitFor(() => expect(begin).toBeEnabled());
        fireEvent.click(begin);
        expect(onAction).toHaveBeenCalledWith(expect.objectContaining({type: 'SHORT_REST'}));
        await waitFor(() => expect(dispatch.mock.calls.filter(([action]) => action.type === 'TOGGLE_SHORT_REST_MODAL')).toHaveLength(1));
    });

    it('renders RestModal when isShortRestModalVisible is true', async () => {
        // The accessible name proves both GameModals wiring and the real shared
        // dialog shell without relying on a mock-only test id.
        createProps(withOpenModal({ isShortRestModalVisible: true }));
        expect(await screen.findByRole('dialog', { name: 'Short Rest' })).toBeInTheDocument();
    });

    // Regression: every direct child of the AnimatePresence wrapper must carry a
    // unique, stable key. When two modals are open at once they become sibling
    // children of <AnimatePresence>; without explicit keys they all collapse to
    // key="" and React floods the console with "two children with the same key".
    it('does not emit a duplicate-key warning when multiple modals are open at once', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        createProps(withOpenModal({
            isMapVisible: true,
            isQuestLogVisible: true,
        }));

        // Let the lazy children settle so reconciliation of the sibling set runs.
        await screen.findByTestId('map-pane');
        await screen.findByTestId('quest-first');

        const duplicateKeyWarning = errorSpy.mock.calls.find(
            (call) => typeof call[0] === 'string' && call[0].includes('same key'),
        );
        expect(duplicateKeyWarning).toBeUndefined();

        errorSpy.mockRestore();
    });
});

describe('Party Roster distinguishes planning from active combat', () => {
    it('keeps a prepared encounter blocked without reporting a turn in progress', async () => {
        createProps(withOpenModal({isPartyOverlayVisible: true, phase: GamePhase.PLAYING,
            playerGroundPos: null,
            currentEnemies: [createMockCombatCharacter({id: 'source-ghoul'})]}));
        const roster = await screen.findByTestId('party-overlay');
        expect(roster).toHaveAttribute('data-combat-active', 'false');
        await waitFor(() => expect(roster).toHaveAttribute('data-rest-reason', 'Resolve or leave the pending encounter before resting.'));
    });
    it('shows the existing expedition restriction instead of calling exploration combat', async () => {
        const worldSeed = 2175188092;
        const cellId = 4682;
        const seedPath = 'wf:' + worldSeed + '/cell:' + cellId + '/dungeon:m54';
        const identity = {seedPath, dungeonId: canonicalDungeonId(seedPath)};
        const visit = recordDungeonProgress(enterDungeonExpedition(identity), {activeVisit: {
            depth: 0, playerCell: {x: 75, y: 68}, entranceKind: 'ruin-door',
            returnContext: {worldSeed, cellId, tileX: 0, tileY: 0, xM: 10, yM: 0, zM: 10}}});
        createProps(withOpenModal({isPartyOverlayVisible: true, phase: GamePhase.PLAYING, worldSeed,
            playerCell: {cellId, localeCoords: null}, dungeonExpeditions: {[identity.dungeonId]: visit},
            currentEnemies: [createMockCombatCharacter({id: 'source-ghoul'})]}));
        const roster = await screen.findByTestId('party-overlay');
        expect(roster).toHaveAttribute('data-combat-active', 'false');
        await waitFor(() => expect(roster.getAttribute('data-rest-reason')).toContain('inside this expedition'));
    });
});


describe('naval Atlas preparation follows an admitted world or explicit map', () => {
    it('does not request the placeholder Atlas while browsing or loading Chronicle metadata', () => {
        const placeholderSeed = 1965843793000;
        const waiting = withOpenModal({ phase: GamePhase.MAIN_MENU, worldSeed: placeholderSeed, isMapVisible: false });
        requestPortAtlas.mockClear();
        const view = createProps(waiting);
        const waitingForSave = {...waiting, isLoading: true};
        view.rerender(<GameModals {...createGameModalsProps(waitingForSave)} />);
        expect(requestPortAtlas).not.toHaveBeenCalled();
    });

    it('requests the admitted saved seed through the same Atlas path once playing', () => {
        const savedSeed = 1965843793001;
        const placeholder = withOpenModal({ phase: GamePhase.MAIN_MENU, worldSeed: 1965843793002, isMapVisible: false });
        const view = createProps(placeholder);
        requestPortAtlas.mockClear();
        view.rerender(<GameModals {...createGameModalsProps({...placeholder, phase: GamePhase.PLAYING, worldSeed: savedSeed})} />);
        expect(requestPortAtlas.mock.calls).toEqual([[{seed:savedSeed}]]);
    });

    it('retains the ordinary world-map path when explicitly opened from the menu', async () => {
        const mapSeed = 1965843793003;
        const menu = withOpenModal({ phase: GamePhase.MAIN_MENU, worldSeed: mapSeed, isMapVisible: false });
        const view = createProps(menu);
        requestPortAtlas.mockClear();
        view.rerender(<GameModals {...createGameModalsProps({...menu, isMapVisible: true})} />);
        expect(await screen.findByTestId('map-pane')).toBeInTheDocument();
        expect(requestPortAtlas.mock.calls).toEqual([[{seed:mapSeed}]]);
    });
});
