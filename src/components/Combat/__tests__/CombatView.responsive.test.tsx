/**
 * @file CombatView.responsive.test.tsx
 * Focused layout coverage for the active combat shell on cramped screens.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SpellContext from '../../../context/SpellContext';
import { Ability, CombatLogEntry } from '../../../types/combat';
import CombatView from '../CombatView';

const combatants = vi.hoisted(() => {
  const makeCharacter = (id: string, name: string, team: 'player' | 'enemy') => ({
    id,
    name,
    team,
    level: 1,
    maxHP: 10,
    currentHP: 10,
    position: { x: 0, y: 0 },
    stats: {
      strength: 10,
      dexterity: 10,
      constitution: 10,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
      speed: 30,
      baseInitiative: 0,
    },
    actionEconomy: {
      action: { used: false },
      bonusAction: { used: false },
      reaction: { used: false },
      movement: { used: 0, total: 30 },
    },
    abilities: [],
    inventory: [],
    conditions: [],
    statusEffects: [],
  });

  return {
    player: makeCharacter('player-1', 'Dev Player', 'player'),
    enemy: makeCharacter('enemy-1', 'Goblin', 'enemy'),
  };
});

const combatOutcome = vi.hoisted(() => ({
  battleState: 'active' as 'active' | 'victory' | 'defeat',
  rewards: null as null | { gold: number; xp: number; items: Array<{ name: string }> },
  forceOutcome: vi.fn(),
}));

const abilityTargeting = vi.hoisted(() => ({
  targetingMode: false,
  selectedAbility: null as Ability | null,
  cancelTargeting: vi.fn(),
}));

// Most layout tests exercise a valid source-backed encounter. Individual tests
// can remove this map to prove the production shell fails closed instead of
// inheriting the old procedural fallback.
const gameContext = vi.hoisted(() => {
  const worldBattleMap = {
    dimensions: { width: 8, height: 8 },
    tiles: new Map(),
    theme: 'forest',
    seed: 42,
  };
  return {
    worldBattleMap,
    extractedBattleMap: worldBattleMap as unknown,
    battlefieldSourceGap: null as null | {
      code: string;
      encounterLabel: string;
      locationLabel: string;
      missingSourceFacts: string[];
      detail: string;
    },
    dispatch: vi.fn(),
  };
});

const combatAI = vi.hoisted(() => ({ useCombatAI: vi.fn() }));
const initiativeEntry = vi.hoisted(() => ({ startsEmpty: false, roll: vi.fn(), clear: vi.fn() }));
const fightPlace = vi.hoisted(() => ({ current: null as null | { settlementName?: string } }));
const resolvedLog = vi.hoisted(() => ({ entries: [] as CombatLogEntry[], emit: null as null | ((entry: CombatLogEntry) => void) }));

const targetingAbility: Ability = {
  id: 'fire-bolt',
  name: 'Fire Bolt',
  description: 'Hurl a mote of fire at a creature within range.',
  type: 'spell',
  cost: { type: 'action' },
  targeting: 'single_enemy',
  range: 24,
  effects: [],
};

// Heavy combat children are mocked so the test exercises CombatView's layout
// rails without loading the full tactical grid, 3D renderer, or log widgets.
vi.mock('../../BattleMap/BattleMap', () => ({ default: () => <div data-testid="mock-battle-map" /> }));
vi.mock('../../BattleMap/BattleMap3D', () => ({ default: () => <div data-testid="mock-battle-map-3d" /> }));
vi.mock('../InPlaceCombatScene', () => ({ default: () => <div data-testid="mock-in-place-combat" /> }));
vi.mock('../../BattleMap/PartyDisplay', () => ({ default: () => <div data-testid="mock-party-display" /> }));
vi.mock('../../BattleMap/InitiativeTracker', () => ({ default: () => <div data-testid="mock-initiative-tracker" /> }));
vi.mock('../../BattleMap/ActionEconomyBar', () => ({ default: () => <div data-testid="mock-action-economy" /> }));
vi.mock('../../BattleMap/AbilityPalette', () => ({
  default: ({ onSelectAbility }: { onSelectAbility: (ability: { id: string; name: string }) => void }) => (
    <button type="button" data-testid="mock-ability-palette" onClick={() => onSelectAbility({ id: 'unarmed-strike', name: 'Unarmed Strike' })}>
      Select ability
    </button>
  ),
}));
vi.mock('../../BattleMap/CombatLog', () => ({ default: () => <div data-testid="mock-combat-log" /> }));
vi.mock('../../BattleMap/AISpellInputModal', () => ({ default: () => <div data-testid="mock-ai-spell-input" /> }));
vi.mock('../../BattleMap/CombatCharacterInspector', () => ({ CombatCharacterInspector: () => <div data-testid="mock-inspector" /> }));
vi.mock('../../CharacterSheet/CharacterSheetModal', () => ({ default: () => <div data-testid="mock-character-sheet" /> }));
vi.mock('../MaplessTerrainSummary', () => ({ default: () => <div data-testid="mock-mapless-summary" /> }));
vi.mock('../ReactionPrompt', () => ({ ReactionPrompt: () => <div data-testid="mock-reaction-prompt" /> }));
vi.mock('../../Crafting/CreatureHarvestPanel', () => ({
  CreatureHarvestPanel: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="mock-harvest-panel"><button onClick={onClose}>Close harvesting</button></div>
  ),
}));

vi.mock('../../../state/GameContext', () => ({
  useGameState: () => ({
    state: {
      extractedBattleMap: gameContext.extractedBattleMap,
      battlefieldSourceGap: gameContext.battlefieldSourceGap,
    },
    dispatch: gameContext.dispatch,
  }),
}));

vi.mock('../../../hooks/useBattleMapGeneration', () => ({
  generateWorldBattleSetup: (mapData: unknown) => ({
    mapData,
    positionedCharacters: [combatants.player, combatants.enemy],
  }),
  generateProceduralSandboxBattleSetup: () => ({
    mapData: gameContext.worldBattleMap,
    positionedCharacters: [combatants.player, combatants.enemy],
  }),
}));

vi.mock('../../../utils/combat', () => ({
  createPlayerCombatCharacter: () => combatants.player,
}));

function useInitiativeFixture() {
  const [order, setOrder] = React.useState<string[]>(() => initiativeEntry.startsEmpty
    ? [] : [combatants.player.id, combatants.enemy.id]);
  return {
    turnState: { turnOrder: order, currentCharacterId: order[0] },
    initializeCombat: () => {
      initiativeEntry.roll();
      setOrder([combatants.player.id, combatants.enemy.id]);
    },
  };
}

vi.mock('../../../hooks/combat/useTurnManager', () => ({
  useTurnManager: () => ({
    ...useInitiativeFixture(),
    getCurrentCharacter: () => combatants.player,
    isCharacterTurn: (id: string) => id === combatants.player.id,
    endTurn: vi.fn(),
    executeAction: vi.fn(),
    skipToCharacter: vi.fn(),
    canAffordAction: () => true,
    // Edge-of-map escape (9B). This layout suite fights in the middle of the
    // board, so the referee refuses and no Escape button is drawn — the escape
    // behavior itself is proven in useTurnManager.edgeEscape.test.ts.
    canEscapeFromCombat: () => ({
      available: false,
      code: 'not-at-edge' as const,
      reason: 'not at the edge',
      tilesFromEdge: 5,
      movementCostFeet: 30,
      contested: false,
    }),
    escapeFromCombat: vi.fn(),
    addDamageNumber: vi.fn(),
    reactiveTriggers: [],
    setReactiveTriggers: vi.fn(),
    activeLightSources: [],
    setActiveLightSources: vi.fn(),
    addSpellZone: vi.fn(),
    spellZones: [],
    setSpellZones: vi.fn(),
    addScheduledSpellEffect: vi.fn(),
    addMovementDebuff: vi.fn(),
    addSpellMovementVisual: vi.fn(),
    addSpellDeliveryVisual: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useAbilitySystem', () => ({
  useAbilitySystem: (options: {onLogEntry?: (entry: CombatLogEntry) => void}) => {
    resolvedLog.emit = options.onLogEntry ?? null;
    return {
    targetingMode: abilityTargeting.targetingMode,
    selectedAbility: abilityTargeting.selectedAbility,
    startTargeting: vi.fn(),
    cancelTargeting: abilityTargeting.cancelTargeting,
    executeAbility: vi.fn(),
    requestReaction: vi.fn(),
    pendingReaction: null,
  };
  },
}));

vi.mock('../../../hooks/combat/useCombatLog', () => ({
  useCombatLog: () => {
    const [logs, setLogs] = React.useState(resolvedLog.entries);
    const addLogEntry = React.useCallback((entry: CombatLogEntry) => setLogs(previous => [...previous, entry]), []);
    return {logs, addLogEntry};
  },
}));

vi.mock('../../../hooks/combat/useCombatMessaging', () => ({
  useCombatMessaging: () => ({
    messages: [],
    addMessage: vi.fn(),
    clearMessages: initiativeEntry.clear,
  }),
}));

vi.mock('../../../hooks/combat/useCombatAI', () => combatAI);
vi.mock('../../../hooks/combat/useCombatOutcome', () => ({
  useCombatOutcome: () => combatOutcome,
}));
vi.mock('../../../systems/religion/CombatReligionAdapter', () => ({
  CombatReligionAdapter: { processLogEntry: vi.fn() },
}));
vi.mock('../../../utils/combat/combatLogToMessageAdapter', () => ({
  convertLogEntryToMessage: () => ({ id: 'message-1', text: 'Log entry' }),
}));
vi.mock('../../../systems/combat/fightInPlace/fightInPlaceHandoff', () => ({
  getFightInPlaceHandoff: () => fightPlace.current,
  clearFightInPlaceHandoff: vi.fn(),
}));

describe('CombatView responsive layout', () => {
  beforeEach(() => {
    // JSDOM does not implement element scrolling, but CombatView resets its
    // scroll position on mount in real browsers.
    localStorage.clear();
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    combatOutcome.battleState = 'active';
    combatOutcome.rewards = null;
    combatOutcome.forceOutcome.mockClear();
    abilityTargeting.targetingMode = false;
    abilityTargeting.selectedAbility = null;
    abilityTargeting.cancelTargeting.mockClear();
    gameContext.extractedBattleMap = gameContext.worldBattleMap;
    gameContext.battlefieldSourceGap = null;
    gameContext.dispatch.mockClear();
    combatAI.useCombatAI.mockClear();
    initiativeEntry.startsEmpty = false;
    initiativeEntry.roll.mockClear();
    initiativeEntry.clear.mockClear();
    fightPlace.current = null;
    resolvedLog.entries = [];
    resolvedLog.emit = null;
    combatants.player.currentHP = 10;
  });

  it('uses the verified settlement in the toolbar even when changing to 2D', async () => {
    fightPlace.current = { settlementName: 'Felmen' };
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView party={[{ id: 'hero', name: 'Hero' } as any]}
          enemies={[combatants.enemy] as any} biome="forest" onBattleEnd={vi.fn()} />
      </SpellContext.Provider>,
    );
    expect(await screen.findByText('Felmen')).toBeVisible();
    expect(screen.queryByText(/Forest/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2D View/ }));
    expect(screen.getByText('Felmen')).toBeVisible();
  });

  it('keeps the existing terrain label for encounters with no verified settlement', () => {
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView party={[{ id: 'hero', name: 'Hero' } as any]}
          enemies={[combatants.enemy] as any} biome="forest" onBattleEnd={vi.fn()} />
      </SpellContext.Provider>,
    );
    expect(screen.getByText(/Forest/)).toBeVisible();
  });

  it('initializes one source-backed turn order per fight under StrictMode effect replay', () => {
    initiativeEntry.startsEmpty = true;
    const battle = (
      <React.StrictMode>
        <SpellContext.Provider value={{} as any}>
          <CombatView party={[{ id: 'hero', name: 'Hero' } as any]}
            enemies={[combatants.enemy] as any} biome="forest" onRoundElapsed={vi.fn()} onBattleEnd={vi.fn()} />
        </SpellContext.Provider>
      </React.StrictMode>
    );
    // A real source-missing encounter remains uninitialized.
    gameContext.extractedBattleMap = null;
    render(battle).unmount();
    expect(initiativeEntry.roll).not.toHaveBeenCalled();
    expect(initiativeEntry.clear).not.toHaveBeenCalled();

    gameContext.extractedBattleMap = gameContext.worldBattleMap;
    render(battle).unmount();
    expect(initiativeEntry.roll).toHaveBeenCalledTimes(1);
    expect(initiativeEntry.clear).toHaveBeenCalledTimes(1);

    // A different fight gets a fresh mount after returning from exploration.
    render(battle);
    expect(initiativeEntry.roll).toHaveBeenCalledTimes(2);
    expect(initiativeEntry.clear).toHaveBeenCalledTimes(2);
  });

  it('lets mobile combat rails expand in the page while desktop keeps bounded rail scrolling', () => {
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    const rosterRail = screen.getByTestId('combat-roster-rail');
    const commandRail = screen.getByTestId('combat-command-rail');

    for (const rail of [rosterRail, commandRail]) {
      expect(rail).toHaveClass('max-h-none');
      expect(rail).toHaveClass('overflow-visible');
      // Desktop rails begin at lg since the 3-column layout survives down to 1024px.
      expect(rail).toHaveClass('lg:overflow-y-auto');
      expect(rail).toHaveClass('lg:max-h-none');
    }
  });

  it('keeps combat toolbar actions at mobile touch-target height', () => {
    // The toolbar is the player's primary combat command row. A cramped rendered
    // playtest found these actions at 34px tall, so the shared combat button
    // base now carries the 44px floor.
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    // Source-authoritative production combat cannot replace its location with
    // a rerolled arena. That command belongs only to BattleMapDemo's sandbox.
    expect(screen.queryByRole('button', { name: /New Map/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /End Turn/i })).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: /3D View/i })).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: /End Battle/i })).toHaveClass('min-h-11');
  });

  it('withholds combat when the encounter has no WorldForge battlefield source', () => {
    gameContext.extractedBattleMap = null;

    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    expect(screen.getByTestId('battlefield-source-gap')).toHaveTextContent('WorldForge tactical projection');
    expect(screen.getByTestId('battlefield-source-gap')).toHaveTextContent('Missing');
    expect(screen.getByTestId('battlefield-source-gap')).toHaveTextContent('Procedural production fallback');
    expect(screen.getByTestId('battlefield-source-gap')).toHaveTextContent('Withheld');
    expect(screen.queryByTestId('mock-battle-map')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-initiative-tracker')).not.toBeInTheDocument();
    expect(combatAI.useCombatAI).toHaveBeenLastCalledWith(expect.objectContaining({ characters: [] }));

    fireEvent.click(screen.getByRole('button', { name: 'Return to world' }));
    expect(gameContext.dispatch).toHaveBeenCalledWith({ type: 'END_BATTLE' });
  });

  it('renders the exact authored-town source gap without an enemy roster', () => {
    gameContext.extractedBattleMap = null;
    gameContext.battlefieldSourceGap = {
      code: 'authored-town-watch-no-worldforge-location',
      encounterLabel: 'Wanted watch confrontation',
      locationLabel: 'Authored town "oakhaven"',
      missingSourceFacts: [
        'WorldForge cell',
        'settlement site',
        'tactical terrain projection',
      ],
      detail: 'Town Guard belongs to an authored town with no canonical WorldForge mapping.',
    };

    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    const gap = screen.getByTestId('battlefield-source-gap');
    expect(gap).toHaveAttribute('data-source-gap-code', 'authored-town-watch-no-worldforge-location');
    expect(gap).toHaveTextContent('Wanted watch confrontation');
    expect(gap).toHaveTextContent('Authored town "oakhaven"');
    expect(gap).toHaveTextContent('WorldForge cell, settlement site, tactical terrain projection');
    expect(gap).toHaveTextContent('Enemy roster');
    expect(gap).toHaveTextContent('Not fabricated');
    expect(screen.queryByTestId('mock-battle-map')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-initiative-tracker')).not.toBeInTheDocument();
    expect(combatAI.useCombatAI).toHaveBeenLastCalledWith(expect.objectContaining({ characters: [] }));
  });

  it('lets the player independently hide and restore both combat rails', () => {
    // Rail visibility is deliberately user-controlled: hiding the roster must
    // not also remove abilities, and either panel can be restored immediately.
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    const rosterRail = screen.getByTestId('combat-roster-rail');
    const commandRail = screen.getByTestId('combat-command-rail');
    const rosterToggle = screen.getByRole('button', { name: 'Hide combat roster' });
    const commandToggle = screen.getByRole('button', { name: 'Hide combat commands' });

    fireEvent.click(rosterToggle);
    expect(rosterRail).toHaveClass('hidden');
    expect(commandRail).not.toHaveClass('hidden');
    expect(screen.getByRole('button', { name: 'Show combat roster' })).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(commandToggle);
    expect(commandRail).toHaveClass('hidden');
    expect(screen.getAllByRole('button', { name: 'Show combat commands' })
      .find(button => button.hasAttribute('aria-pressed')))
      .toHaveAttribute('aria-pressed', 'false');

    // The collapsed rail still leaves a small turn HUD beside the battlefield,
    // so map-focus mode cannot hide the actor, resource state, or End Turn.
    const compactTurnStrip = screen.getByTestId('compact-turn-strip');
    expect(compactTurnStrip).toHaveTextContent('Dev Player');
    expect(compactTurnStrip).toHaveTextContent('Your turn');
    expect(screen.getByLabelText('Action ready')).toBeInTheDocument();
    expect(screen.getByLabelText('30 feet of movement remaining')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "End Dev Player's turn" })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Show combat roster' }));
    fireEvent.click(within(compactTurnStrip).getByRole('button', { name: 'Show combat commands' }));
    expect(rosterRail).not.toHaveClass('hidden');
    expect(commandRail).not.toHaveClass('hidden');
    expect(screen.queryByTestId('compact-turn-strip')).not.toBeInTheDocument();
  });

  it('restores the last rail layout when combat remounts', () => {
    // A later encounter should reopen in the player's deliberate map-focus
    // layout rather than forcing both side panels open every time.
    const firstCombat = render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide combat commands' }));
    expect(screen.getByTestId('combat-command-rail')).toHaveClass('hidden');
    firstCombat.unmount();

    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    expect(screen.getByTestId('combat-command-rail')).toHaveClass('hidden');
    expect(screen.getByTestId('compact-turn-strip')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Show combat commands' })
      .find(button => button.hasAttribute('aria-pressed')))
      .toHaveAttribute('aria-pressed', 'false');
  });

  it('resizes desktop rails from the keyboard and resets the panel layout', () => {
    // The separator is keyboard-operable even though it only becomes visible at
    // the desktop breakpoint. Its value and grid variable update together.
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    const grid = screen.getByTestId('combat-layout-grid');
    const rosterHandle = screen.getByRole('separator', { name: 'Resize combat roster' });
    const resetPanels = screen.getByRole('button', { name: 'Reset combat panels' });

    expect(rosterHandle).toHaveAttribute('aria-valuenow', '230');
    expect(resetPanels).toBeDisabled();

    fireEvent.keyDown(rosterHandle, { key: 'ArrowRight' });
    expect(rosterHandle).toHaveAttribute('aria-valuenow', '238');
    expect(grid.style.getPropertyValue('--combat-roster-width')).toContain('238px');
    expect(resetPanels).toBeEnabled();

    fireEvent.click(resetPanels);
    expect(rosterHandle).toHaveAttribute('aria-valuenow', '230');
    expect(grid.style.getPropertyValue('--combat-roster-width')).toContain('230px');
    expect(resetPanels).toBeDisabled();
  });

  it('keeps targeting intent and cancellation visible after switching map renderers', () => {
    abilityTargeting.targetingMode = true;
    abilityTargeting.selectedAbility = targetingAbility;

    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    expect(screen.getByTestId('combat-targeting-hud')).toHaveTextContent('Choose an enemy');

    fireEvent.click(screen.getByRole('button', { name: /3D View/i }));
    expect(screen.getByTestId('combat-targeting-hud')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(abilityTargeting.cancelTargeting).toHaveBeenCalledTimes(1);
  });

  it('returns compact combat players to the battlefield after selecting an ability', () => {
    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    vi.mocked(Element.prototype.scrollIntoView).mockClear();

    screen.getByTestId('mock-ability-palette').click();

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({
      block: 'start',
    }));
  });

  it.each(['victory', 'defeat'] as const)('stops turn guidance and AI when the outcome is %s', (outcome) => {
    combatOutcome.battleState = outcome;
    combatOutcome.rewards = { gold: 100, xp: 100, items: [] };
    if (outcome === 'defeat') combatants.player.currentHP = 0;
    const finalEvent: CombatLogEntry = { id: 'last-resolved-hit', timestamp: 1, type: 'action',
      message: 'Ghoul attacks Dev Player. Rolled 15 + 4 = 19 vs AC 13. HIT!' };

    render(
      <SpellContext.Provider value={{} as any}>
        <CombatView
          party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]}
          biome="forest"
          onBattleEnd={vi.fn()}
        />
      </SpellContext.Provider>,
    );

    act(() => resolvedLog.emit?.(finalEvent));
    expect(screen.getByTestId('combat-outcome-modal')).toHaveClass('fixed');
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    expect(screen.queryByText('Your turn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mock-action-economy')).not.toBeInTheDocument();
    expect(combatAI.useCombatAI).toHaveBeenLastCalledWith(expect.objectContaining({ characters: [] }));
    expect(screen.getByRole('button', { name: /End Turn/ })).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByText(/Rolled 15 \+ 4 = 19 vs AC 13/)).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('list', { name: 'Party condition' }))
      .toHaveTextContent(outcome === 'defeat' ? '0/10 HP — incapacitated' : '10/10 HP — conscious');

    const dialogButtons = within(screen.getByRole('dialog')).getAllByRole('button');
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    // The final event arrives after the dialog mounts. Its new summary is now
    // first in tab order; inserting it must not steal the existing focus.
    const first = within(screen.getByRole('dialog')).getByText('Final combat events');
    first.focus();
    const last = dialogButtons[dialogButtons.length - 1];
    expect(first).toHaveFocus();
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();

    const tacticalShortcut = vi.fn();
    window.addEventListener('keydown', tacticalShortcut);
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    window.removeEventListener('keydown', tacticalShortcut);
    expect(tacticalShortcut).not.toHaveBeenCalled();
  });

  it('accepts only this attempt’s events and exact final actors, preserving older encounter history separately', () => {
    resolvedLog.entries = [{ id: 'old-attempt', timestamp: 1, type: 'action', message: 'Earlier recovered attempt.' }];
    combatOutcome.battleState = 'defeat';
    combatants.player.currentHP = 0;
    const ended = vi.fn();
    render(<SpellContext.Provider value={{} as any}>
      <CombatView party={[{ id: 'party-1', name: 'Dev Player' } as any]}
        enemies={[combatants.enemy as any]} biome="forest" onBattleEnd={ended} />
    </SpellContext.Provider>);
    const finalEvent: CombatLogEntry = { id: 'new-attempt', timestamp: 2, type: 'damage', message: 'Goblin hits Dev Player for 10 damage.' };
    act(() => resolvedLog.emit?.(finalEvent));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('Earlier recovered attempt.')).not.toBeInTheDocument();
    expect(within(dialog).getByText(finalEvent.message)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', {name: /^Return to Title$/}));
    const review = ended.mock.calls[0][4];
    expect(review.result).toBe('defeat');
    expect(review.events).toEqual([finalEvent]);
    expect(review.party[0]).toMatchObject({id: combatants.player.id, currentHP: 0, maxHP: 10});
    expect(review.enemies[0]).toMatchObject({id: combatants.enemy.id, name: 'Goblin', currentHP: 10});
  });

  it('keeps focus in the frontmost dialog across harvest open and close', () => {
    const originalName = combatants.enemy.name;
    combatants.enemy.name = 'Giant Poisonous Snake';
    combatOutcome.battleState = 'victory';
    combatOutcome.rewards = { gold: 10, xp: 10, items: [] };
    try {
      render(<SpellContext.Provider value={{} as any}>
        <CombatView party={[{ id: 'party-1', name: 'Dev Player' } as any]}
          enemies={[combatants.enemy as any]} biome="forest" onBattleEnd={vi.fn()} />
      </SpellContext.Provider>);
      fireEvent.click(screen.getByRole('button', { name: /Harvest Creature Parts/ }));
      const frontDialog = screen.getByRole('dialog', { name: 'Harvest defeated creature' });
      const close = within(frontDialog).getByRole('button', { name: 'Close harvesting' });
      expect(close).toHaveFocus();
      fireEvent.keyDown(close, { key: 'Tab' });
      expect(close).toHaveFocus();
      fireEvent.click(close);
      expect(screen.queryByRole('dialog', { name: 'Harvest defeated creature' })).not.toBeInTheDocument();
      expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    } finally {
      combatants.enemy.name = originalName;
    }
  });
});
