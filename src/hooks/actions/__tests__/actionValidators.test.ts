/**
 * Focused tests for the shared pre-execution Action Validator layer (action-system-refactor G4).
 *
 * Verifies that buildActionValidators enforces shared preconditions (attunement cap,
 * malformed merchant transactions) before action handlers run.
 */
import { describe, it, expect } from 'vitest';
import { buildActionValidators } from '../actionHandlers';
import type { GameState } from '../../../types/state';
import type { Action } from '../../../types/actions';

// Build a minimal GameState fixture with just the slices the validators inspect.
function makeState(overrides: Partial<GameState> = {}): GameState {
  return {
    party: [
      {
        id: 'hero-1',
        name: 'Aria',
        equippedItems: {},
      },
    ],
    inventory: [],
    gold: 100,
    ...overrides,
  } as unknown as GameState;
}

describe('buildActionValidators (action-system-refactor G4)', () => {
  it('blocks ATTUNE_ITEM when a character is already attuned to 3 items', async () => {
    const attunedItem = (id: string) => ({
      id,
      name: `Relic ${id}`,
      requiresAttunement: true,
      isAttuned: true,
      attunedCharacterId: 'hero-1',
    });

    const gameState = makeState({
      inventory: [attunedItem('r1'), attunedItem('r2'), attunedItem('r3')] as GameState['inventory'],
    });

    const validators = buildActionValidators({ gameState });
    const result = await validators.ATTUNE_ITEM!({
      type: 'ATTUNE_ITEM',
      label: 'Attune',
      payload: { characterId: 'hero-1', itemId: 'r4' },
    } as Action);

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.message).toMatch(/maximum of 3 items/i);
    }
  });

  it('allows ATTUNE_ITEM when a character has fewer than 3 attuned items', async () => {
    const gameState = makeState({ inventory: [] });
    const validators = buildActionValidators({ gameState });
    const result = await validators.ATTUNE_ITEM!({
      type: 'ATTUNE_ITEM',
      label: 'Attune',
      payload: { characterId: 'hero-1', itemId: 'r1' },
    } as Action);

    expect(result).toEqual({ valid: true });
  });

  it('rejects SELL_ITEM when the item is not in inventory', async () => {
    const gameState = makeState({ inventory: [] });
    const validators = buildActionValidators({ gameState });
    const result = await validators.SELL_ITEM!({
      type: 'SELL_ITEM',
      label: 'Sell',
      payload: {
        merchantId: 'shop-1',
        transaction: { sell: { itemId: 'missing-sword', value: 15 } },
      },
    } as unknown as Action);

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.message).toMatch(/not found in inventory/i);
    }
  });

  it('rejects BUY_ITEM with a negative cost', async () => {
    const gameState = makeState();
    const validators = buildActionValidators({ gameState });
    const result = await validators.BUY_ITEM!({
      type: 'BUY_ITEM',
      label: 'Buy',
      payload: {
        merchantId: 'shop-1',
        transaction: { buy: { item: { id: 'potion', name: 'Potion' }, cost: -5 } },
      },
    } as unknown as Action);

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.message).toMatch(/invalid purchase cost/i);
    }
  });
});
