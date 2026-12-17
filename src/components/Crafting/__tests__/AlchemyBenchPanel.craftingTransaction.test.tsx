import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlchemyBenchPanel } from '../AlchemyBenchPanel';
import { ALL_ITEMS } from '../../../data/items';
import { ALL_RECIPES, type CraftingRecipe } from '../../../systems/crafting/alchemyRecipes';
import { createInitialCraftingState } from '../../../types/crafting';
import { characterReducer } from '../../../state/reducers/characterReducer';
import type { GameState } from '../../../types';

const useGameStateMock = vi.fn();

vi.mock('../../../state/GameContext', () => ({
  useGameState: () => useGameStateMock(),
}));

vi.mock('../AlchemyBenchPanel.css', () => ({}));

vi.mock('../../../systems/dice/rollers', () => ({
  rollDice: vi.fn(() => 15),
}));

const missingOutputRecipe: CraftingRecipe = {
  id: 'missing_output_salve_fixture',
  name: 'Missing Output Salve',
  description: 'Fixture recipe whose output item has no catalog definition.',
  rarity: 'common',
  craftingDC: 10,
  craftingDays: 1,
  goldCost: 25,
  ingredients: [{ itemId: 'cats_tongue', quantity: 2, name: "Cat's Tongue" }],
  outputItemId: 'missing_output_salve_item',
  outputQuantity: 1,
  toolRequired: 'herbalism_kit',
  category: 'potion',
};

function makeBenchState(inventory: GameState['inventory'], gold: number, knownRecipes: string[]) {
  return {
    party: [],
    inventory,
    gold,
    crafting: {
      ...createInitialCraftingState(['Herbalism Kit']),
      knownRecipes,
    },
  };
}

function resourceActions(dispatched: { type: string; payload?: unknown }[]) {
  return dispatched.filter((action) =>
    ['REMOVE_ITEM', 'MODIFY_GOLD', 'ADVANCE_TIME', 'ADD_ITEM'].includes(action.type)
  );
}

function applyResourceActions(
  initial: { inventory: GameState['inventory']; gold: number },
  actions: { type: string; payload?: unknown }[]
) {
  let state = initial as unknown as GameState;
  for (const action of actions) {
    if (action.type === 'REMOVE_ITEM' || action.type === 'MODIFY_GOLD' || action.type === 'ADD_ITEM') {
      state = { ...state, ...characterReducer(state, action as Parameters<typeof characterReducer>[1]) };
    }
  }
  return state;
}

describe('AlchemyBenchPanel crafting transaction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    const index = ALL_RECIPES.findIndex((recipe) => recipe.id === missingOutputRecipe.id);
    if (index >= 0) {
      ALL_RECIPES.splice(index, 1);
    }
    vi.useRealTimers();
  });

  it('crafts a real reachable recipe and grants its output exactly once', () => {
    const dispatch = vi.fn();
    const inventory = [
      { ...ALL_ITEMS['cats_tongue'], quantity: 2 },
      { ...ALL_ITEMS['red_amanita'], quantity: 1 },
    ];
    useGameStateMock.mockReturnValue({
      state: makeBenchState(inventory, 30, ['healing_salve']),
      dispatch,
    });

    render(<AlchemyBenchPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Healing Salve/i }));
    fireEvent.click(screen.getByRole('button', { name: /Craft 1x Healing Salve/i }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    const dispatched = dispatch.mock.calls.map(([action]) => action);
    const actions = resourceActions(dispatched);
    expect(actions).toEqual([
      { type: 'REMOVE_ITEM', payload: { itemId: 'cats_tongue', count: 2 } },
      { type: 'REMOVE_ITEM', payload: { itemId: 'red_amanita', count: 1 } },
      { type: 'MODIFY_GOLD', payload: { amount: -25 } },
      { type: 'ADVANCE_TIME', payload: { seconds: 28800 } },
      { type: 'ADD_ITEM', payload: { itemId: 'healing_salve', count: 1 } },
    ]);

    const state = applyResourceActions({ inventory, gold: 30 }, actions);
    expect(state.inventory).toHaveLength(1);
    expect(state.inventory[0].name).toBe('Healing Salve');
    expect(state.gold).toBe(5);
  });

  it('does not deduct materials, gold or time when the output cannot be granted', () => {
    ALL_RECIPES.push(missingOutputRecipe);
    const dispatch = vi.fn();
    const inventory = [{ ...ALL_ITEMS['cats_tongue'], quantity: 2 }];
    useGameStateMock.mockReturnValue({
      state: makeBenchState(inventory, 30, [missingOutputRecipe.id]),
      dispatch,
    });

    render(<AlchemyBenchPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: /Missing Output Salve/i }));
    fireEvent.click(screen.getByRole('button', { name: /Craft 1x Missing Output Salve/i }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    const dispatched = dispatch.mock.calls.map(([action]) => action);
    expect(resourceActions(dispatched)).toEqual([]);
    expect(dispatched.some((action) => action.type === 'UPDATE_CRAFTING_STATS')).toBe(false);
    expect(dispatched.some((action) => action.type === 'ADD_CRAFTING_XP')).toBe(false);
    expect(screen.getByText(/Cannot craft/i)).toBeInTheDocument();

    const state = applyResourceActions({ inventory, gold: 30 }, resourceActions(dispatched));
    expect(state.inventory).toHaveLength(1);
    expect(state.inventory[0].quantity).toBe(2);
    expect(state.gold).toBe(30);
  });
});
