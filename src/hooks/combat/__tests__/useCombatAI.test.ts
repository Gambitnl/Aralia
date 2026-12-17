/**
 * These tests protect the combat AI turn loop.
 *
 * The hook schedules enemy and auto-controlled ally turns with timers, so small
 * state-machine changes can accidentally double-plan actions or skip the turn
 * cap. The mocked planner below lets the tests prove the hook waits for async
 * abilities and stops after the bounded move/action sequence.
 */
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useCombatAI } from '../useCombatAI';
import { CombatCharacter, BattleMapData, CombatAction } from '../../../types/combat';
import { AI_THINKING_DELAY_MS } from '../../../config/combatConfig';
import { AIConfigProvider } from '../../../context/AIConfigContext';

const mockEvaluateCombatTurn = vi.fn();

vi.mock('../../../utils/combat/combatAI', () => ({
  evaluateCombatTurn: (...args: unknown[]) => mockEvaluateCombatTurn(...args)
}));

const mockCharacter: CombatCharacter = {
  id: 'goblin',
  name: 'Goblin',
  team: 'enemy',
  currentHP: 10,
  maxHP: 10,
  level: 1 as const,
  class: {
    id: 'fighter',
    name: 'Fighter',
    description: '',
    hitDie: 10,
    primaryAbility: ['Strength'],
    savingThrowProficiencies: [],
    skillProficienciesAvailable: [],
    numberOfSkillProficiencies: 0,
    armorProficiencies: [],
    weaponProficiencies: [],
    features: []
  } as any,
  stats: {
    strength: 10,
    dexterity: 10,
    constitution: 10,
    intelligence: 10,
    wisdom: 10,
    charisma: 10,
    baseInitiative: 0,
    speed: 30,
    cr: '1/8'
  },
  armorClass: 10,
  initiative: 1,
  abilities: [
    {
      id: 'goblin-fire',
      name: 'Fire Bolt',
      description: 'A simple ranged attack.',
      type: 'attack',
      target: 'enemy',
      cost: { type: 'action' },
      cooldown: null,
      range: 120,
      effects: [],
      targeting: 'single_enemy',
      // Keep the mocked evaluator authoritative for action choice.
      icon: 'bolt',
      isSignature: true,
      isProficient: true,
      isRecharging: false,
      usesRemaining: null,
      maxUses: null,
      rangeDisplay: null,
      rangeType: 'spell'
    } as any
  ] as any,
  actionEconomy: {
    action: { used: false, remaining: 1 },
    bonusAction: { used: false, remaining: 1 },
    movement: { used: 0, total: 30 },
    reaction: { used: false, remaining: 1 },
    freeActions: 0,
    legendary: { used: 0, total: 0 }
  },
  statusEffects: [],
  conditions: [],
  position: { x: 0, y: 0 }
};

const playerTarget: CombatCharacter = {
  ...mockCharacter,
  id: 'hero',
  name: 'Hero',
  team: 'player',
  position: { x: 2, y: 0 },
  initiative: 2
};

const mockMapData: BattleMapData = {
  dimensions: { width: 4, height: 4 },
  tiles: new Map(
    Array.from({ length: 4 }, (_, x) =>
      Array.from({ length: 4 }, (_, y) => ({ x, y })).map(({ x, y }) => ({
        id: `${x}-${y}`,
        coordinates: { x, y },
        terrain: 'floor' as const,
        elevation: 0,
        movementCost: 1,
        blocksMovement: false,
        blocksLoS: false,
        decoration: null,
        effects: []
      }))
    ).flat().map(tile => [tile.id, tile])
  ),
  theme: 'forest',
  seed: 1
};

const abilityAction: CombatAction = {
  id: 'goblin-ability',
  characterId: mockCharacter.id,
  type: 'ability',
  abilityId: 'goblin-fire',
  targetPosition: playerTarget.position,
  targetCharacterIds: [playerTarget.id],
  cost: { type: 'action' },
  timestamp: 1
};

const endTurnAction: CombatAction = {
  id: 'goblin-end',
  characterId: mockCharacter.id,
  type: 'end_turn',
  cost: { type: 'free' },
  timestamp: 2
};

const moveAction: CombatAction = {
  id: 'goblin-move',
  characterId: mockCharacter.id,
  type: 'move',
  targetPosition: { x: 1, y: 0 },
  cost: { type: 'movement-only' },
  timestamp: 3
};

describe('useCombatAI', () => {
  const mockExecuteAction = vi.fn().mockResolvedValue(true);
  const mockEndTurn = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    mockEvaluateCombatTurn.mockReset();
    mockExecuteAction.mockClear();
    mockEndTurn.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('treats auto-controlled allies as AI turns and stops after the third planned action', async () => {
    const autoAlly: CombatCharacter = {
      ...mockCharacter,
      id: 'ally-bot',
      name: 'Ally Bot',
      team: 'player'
    };

    mockEvaluateCombatTurn
      .mockReturnValueOnce(moveAction)
      .mockReturnValueOnce({ ...abilityAction, characterId: autoAlly.id })
      .mockReturnValueOnce({ ...abilityAction, characterId: autoAlly.id })
      .mockReturnValue({ ...endTurnAction, characterId: autoAlly.id });

    const mockExecuteAbility = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() => useCombatAI({
      difficulty: 'easy',
      characters: [autoAlly, playerTarget],
      mapData: mockMapData,
      currentCharacterId: autoAlly.id,
      executeAction: mockExecuteAction,
      executeAbility: mockExecuteAbility,
      endTurn: mockEndTurn,
      autoCharacters: new Set([autoAlly.id])
    }));

    const advanceAiTurn = async () => {
      act(() => {
        vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy);
      });

      await act(async () => {
        await Promise.resolve();
      });
    };

    await advanceAiTurn();
    await advanceAiTurn();
    await advanceAiTurn();
    await advanceAiTurn();

    expect(mockExecuteAction).toHaveBeenCalledTimes(1);
    expect(mockExecuteAbility).toHaveBeenCalledTimes(2);
    expect(mockEndTurn).toHaveBeenCalled();
    expect(result.current.aiState).toBe('done');
  });

  it('waits for async executeAbility before transitioning into the next AI action', async () => {
    let resolveAbility = () => {};
    const mockExecuteAbility = vi.fn(() => new Promise<void>((resolve) => {
      resolveAbility = resolve;
    }));

    mockEvaluateCombatTurn
      .mockReturnValueOnce(abilityAction)
      .mockReturnValueOnce(endTurnAction);

    const { result } = renderHook(() => useCombatAI({
      difficulty: 'easy',
      characters: [mockCharacter, playerTarget],
      mapData: mockMapData,
      currentCharacterId: mockCharacter.id,
      executeAction: mockExecuteAction,
      executeAbility: mockExecuteAbility,
      endTurn: mockEndTurn,
      autoCharacters: new Set()
    }));

    expect(result.current.aiState).toBe('idle');

    act(() => {
      vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(1);
    expect(mockExecuteAbility).toHaveBeenCalledTimes(1);
    expect(mockEndTurn).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy * 3);
    });

    await act(async () => {
      await Promise.resolve();
    });

    // executeAbility is awaited, so the second planning pass is blocked while
    // the action promise is unresolved.
    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(1);
    expect(mockExecuteAbility).toHaveBeenCalledTimes(1);
    expect(mockEndTurn).not.toHaveBeenCalled();

    act(() => {
      resolveAbility();
    });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(2);
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
  });


  it('lets consecutive enemies each finish exactly once without an intervening human turn', async () => {
    const second = { ...mockCharacter, id: 'enemy-second' };
    const props = {
      difficulty: 'easy' as const, characters: [mockCharacter, second, playerTarget], mapData: mockMapData,
      executeAction: mockExecuteAction, executeAbility: vi.fn(), endTurn: mockEndTurn, autoCharacters: new Set<string>(),
    };
    mockEvaluateCombatTurn.mockReturnValue(endTurnAction);
    const { rerender, result } = renderHook(({ id }) => useCombatAI({ ...props, currentCharacterId: id }), {
      initialProps: { id: mockCharacter.id },
    });
    const tick = async () => { await act(async () => { await vi.runOnlyPendingTimersAsync(); }); };
    await tick();
    expect(result.current.aiState).toBe('done');
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
    rerender({ id: second.id });
    await tick(); await tick();
    expect(mockEvaluateCombatTurn.mock.calls.map(([actor]) => actor.id)).toEqual([mockCharacter.id, second.id]);
    expect(mockEndTurn).toHaveBeenCalledTimes(2);
    rerender({ id: playerTarget.id });
    await tick();
    expect(result.current.aiState).toBe('idle');
    expect(mockEndTurn).toHaveBeenCalledTimes(2);
  });

  it('does not let a pending action from the old owner end the new enemy turn', async () => {
    const second = { ...mockCharacter, id: 'enemy-second' };
    let resolveOld!: (result: boolean) => void;
    const executeAction = vi.fn().mockImplementationOnce(() => new Promise<boolean>(resolve => { resolveOld = resolve; }));
    mockEvaluateCombatTurn.mockImplementation(actor => actor.id === mockCharacter.id ? moveAction : endTurnAction);
    const props = {
      difficulty: 'easy' as const, characters: [mockCharacter, second, playerTarget], mapData: mockMapData,
      executeAction, executeAbility: vi.fn(), endTurn: mockEndTurn, autoCharacters: new Set<string>(),
    };
    const { rerender } = renderHook(({ id }) => useCombatAI({ ...props, currentCharacterId: id }), {
      initialProps: { id: mockCharacter.id },
    });
    const tick = async () => { await act(async () => { await vi.runOnlyPendingTimersAsync(); }); };
    await tick();
    expect(executeAction).toHaveBeenCalledTimes(1);
    rerender({ id: second.id });
    await tick();
    expect(mockEvaluateCombatTurn.mock.calls.map(([actor]) => actor.id)).toEqual([mockCharacter.id, second.id]);
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
    await act(async () => { resolveOld(false); });
    await tick();
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
    expect(executeAction).toHaveBeenCalledTimes(1);
  });

  it('does not plan another action when cost publication rerenders during an awaited attack', async () => {
    let publishCost = () => {};
    let finishAttack = () => {};
    const executeAbility = vi.fn(() => {
      publishCost();
      return new Promise<void>(resolve => { finishAttack = resolve; });
    });
    mockEvaluateCombatTurn.mockReturnValueOnce(abilityAction).mockReturnValue(endTurnAction);
    const { result } = renderHook(() => {
      const [characters, setCharacters] = React.useState([mockCharacter, playerTarget]);
      publishCost = () => setCharacters(previous => previous.map(actor => actor.id === mockCharacter.id
        ? { ...actor, actionEconomy: { ...actor.actionEconomy, action: { used: true, remaining: 0 } } }
        : actor));
      return useCombatAI({ difficulty: 'easy', characters, mapData: mockMapData,
        currentCharacterId: mockCharacter.id, executeAction: mockExecuteAction,
        executeAbility, endTurn: mockEndTurn, autoCharacters: new Set() });
    });
    act(() => { vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy); });
    await act(async () => { await Promise.resolve(); });
    expect(executeAbility).toHaveBeenCalledTimes(1);
    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(1);
    expect(mockEndTurn).not.toHaveBeenCalled();
    await act(async () => { finishAttack(); await Promise.resolve(); });
    act(() => { vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy); });
    await act(async () => { await Promise.resolve(); });
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
    expect(result.current.aiState).toBe('done');
  });

  it('reads the thinking delay from AIConfigContext instead of the difficulty table', async () => {
    const customDelay = 4000;
    // 4000ms is far outside the 500/1000/1500 difficulty table, so only the
    // provider value can be what the hook waits for.
    expect(Object.values(AI_THINKING_DELAY_MS)).not.toContain(customDelay);

    mockEvaluateCombatTurn.mockReturnValue(endTurnAction);
    const mockExecuteAbility = vi.fn().mockResolvedValue(undefined);

    const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(
      AIConfigProvider,
      { value: { thinkingDelayMs: { easy: customDelay, normal: customDelay, hard: customDelay } } },
      children
    );

    renderHook(() => useCombatAI({
      difficulty: 'easy',
      characters: [mockCharacter, playerTarget],
      mapData: mockMapData,
      currentCharacterId: mockCharacter.id,
      executeAction: mockExecuteAction,
      executeAbility: mockExecuteAbility,
      endTurn: mockEndTurn,
      autoCharacters: new Set()
    }), { wrapper });

    // The old hardcoded easy delay has fully elapsed and nothing has planned.
    act(() => {
      vi.advanceTimersByTime(AI_THINKING_DELAY_MS.easy);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockEvaluateCombatTurn).not.toHaveBeenCalled();

    // Reaching the provider's delay starts the turn.
    act(() => {
      vi.advanceTimersByTime(customDelay - AI_THINKING_DELAY_MS.easy);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(1);
    expect(mockEndTurn).toHaveBeenCalledTimes(1);
  });

  it('lets a per-monster override beat the difficulty delay for that creature only', async () => {
    const monsterDelay = 7000;
    mockEvaluateCombatTurn.mockReturnValue(endTurnAction);
    const mockExecuteAbility = vi.fn().mockResolvedValue(undefined);

    const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(
      AIConfigProvider,
      { value: { perMonsterOverrides: { [mockCharacter.id]: monsterDelay } } },
      children
    );

    renderHook(() => useCombatAI({
      difficulty: 'easy',
      characters: [mockCharacter, playerTarget],
      mapData: mockMapData,
      currentCharacterId: mockCharacter.id,
      executeAction: mockExecuteAction,
      executeAbility: mockExecuteAbility,
      endTurn: mockEndTurn,
      autoCharacters: new Set()
    }), { wrapper });

    act(() => {
      vi.advanceTimersByTime(AI_THINKING_DELAY_MS.hard);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockEvaluateCombatTurn).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(monsterDelay - AI_THINKING_DELAY_MS.hard);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockEvaluateCombatTurn).toHaveBeenCalledTimes(1);
  });
});
