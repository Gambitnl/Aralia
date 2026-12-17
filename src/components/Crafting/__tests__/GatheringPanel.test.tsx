import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatheringPanel } from '../GatheringPanel';
import { PlayerCharacter } from '../../../types';
import { attemptIdentification, attemptHarvest } from '../../../systems/crafting/gatheringSystem';
import { getResourcesForBiome } from '../../../systems/crafting/gatheringData';

const useGameStateMock = vi.fn();

vi.mock('../../../state/GameContext', () => ({
  useGameState: () => useGameStateMock(),
}));

vi.mock('../GatheringPanel.css', () => ({}));

vi.mock('../../../systems/dice/rollers', () => ({
  rollDice: vi.fn(() => 15),
}));

vi.mock('../../../systems/crafting/gatheringSystem', () => ({
  attemptIdentification: vi.fn(() => ({
    success: true,
    roll: 18,
    identifiedResources: [],
    message: 'identified',
  })),
  attemptHarvest: vi.fn(() => ({
    success: true,
    roll: 18,
    yield: 1,
    yieldMessage: 'harvested',
    resource: { id: 'herb', name: 'Herb', rarity: 'common', identifyDC: 10, harvestDC: 10, baseYield: '1', locations: ['Forest'] },
  })),
}));

const makeCharacter = (id: string, name: string): PlayerCharacter => ({
  id,
  name,
  level: 5,
  proficiencyBonus: 3,
  abilityScores: {
    Strength: 10,
    Dexterity: 12,
    Constitution: 12,
    Intelligence: 16,
    Wisdom: 12,
    Charisma: 8,
  },
  finalAbilityScores: {
    Strength: 10,
    Dexterity: 12,
    Constitution: 12,
    Intelligence: 16,
    Wisdom: 12,
    Charisma: 8,
  },
  skills: [{ id: 'nature', name: 'Nature', ability: 'Intelligence' }],
  toolProficiencies: ['Herbalism Kit'],
  race: { id: 'human', name: 'Human', description: '', traits: [] },
  class: {
    id: 'wizard',
    name: 'Wizard',
    description: '',
    hitDie: 6,
    primaryAbility: ['Intelligence'],
    savingThrowProficiencies: [],
    skillProficienciesAvailable: [],
    numberOfSkillProficiencies: 0,
    armorProficiencies: [],
    weaponProficiencies: [],
    features: [],
  },
  statusEffects: [],
  hp: 10,
  maxHp: 10,
  armorClass: 10,
  speed: 30,
  darkvisionRange: 0,
  transportMode: 'foot',
  equippedItems: {},
});

describe('GatheringPanel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses the selected character from the character sheet when resolving gathering checks', () => {
    const lead = makeCharacter('party-lead', 'Party Lead');
    const selected = makeCharacter('sheet-hero', 'Sheet Hero');
    const dispatch = vi.fn();

    useGameStateMock.mockReturnValue({
      state: {
        currentLocationId: 'forest_glade',
        party: [lead],
        characterSheetModal: { isOpen: true, character: selected },
      },
      dispatch,
    });

    render(<GatheringPanel />);

    fireEvent.click(screen.getByRole('button', { name: /Search for Flora/i }));

    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(attemptIdentification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sheet-hero', name: 'Sheet Hero' }),
      'Forest',
      1
    );
  });

  it('uses the authored location biome instead of parsing the location id (cave_entrance is Mountain)', () => {
    const lead = makeCharacter('party-lead', 'Party Lead');
    const dispatch = vi.fn();

    useGameStateMock.mockReturnValue({
      state: {
        currentLocationId: 'cave_entrance',
        worldSeed: 12345,
        playerCell: null,
        dynamicLocations: {},
        party: [lead],
        characterSheetModal: { isOpen: false, character: null },
      },
      dispatch,
    });

    render(<GatheringPanel />);

    expect(screen.getByText('Mountain')).toBeTruthy();
    expect(getResourcesForBiome('Mountain').map((resource) => resource.id)).toContain('wolfsbane');
    expect(getResourcesForBiome('Underdark').map((resource) => resource.id)).not.toContain('wolfsbane');

    fireEvent.click(screen.getByRole('button', { name: /Search for Flora/i }));
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(attemptIdentification).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'party-lead' }),
      'Mountain',
      1
    );
  });

  it('stores harvested reagents under their catalog id so alchemy counts and consumes them', async () => {
    const lead = makeCharacter('party-lead', 'Party Lead');
    const rowanBerry = {
      id: 'rowan_berry',
      name: 'Rowan Berry',
      rarity: 'common',
      identifyDC: 10,
      harvestDC: 5,
      baseYield: '3d6',
      locations: ['Grassland', 'Forest'],
    };
    vi.mocked(attemptIdentification).mockReturnValueOnce({
      success: true,
      roll: 18,
      identifiedResources: [rowanBerry],
      message: 'identified',
    } as never);
    vi.mocked(attemptHarvest).mockReturnValueOnce({
      success: true,
      roll: 18,
      yield: 2,
      yieldMessage: 'harvested',
      resource: rowanBerry,
    } as never);
    const dispatch = vi.fn();

    useGameStateMock.mockReturnValue({
      state: {
        currentLocationId: 'forest_glade',
        party: [lead],
        characterSheetModal: { isOpen: false, character: null },
      },
      dispatch,
    });

    render(<GatheringPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Search for Flora/i }));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByRole('button', { name: /Rowan Berry/i }));
    fireEvent.click(screen.getByRole('button', { name: /Harvest/i }));
    act(() => {
      vi.advanceTimersByTime(500);
    });

    const actions = dispatch.mock.calls.map(([action]) => action);
    expect(actions).toContainEqual({
      type: 'GIVE_ITEM',
      payload: {
        item: expect.objectContaining({ id: 'rowan_berry', name: 'Rowan Berry', quantity: 2 }),
      },
    });
    expect(actions.some((action) => action.type === 'ADD_ITEM')).toBe(false);

    const { characterReducer } = await import('../../../state/reducers/characterReducer');
    const { attemptCrafting, checkRecipeCraftability, generateCraftingActions } = await import(
      '../../../systems/crafting/craftingEngine'
    );
    const { getRecipeById } = await import('../../../systems/crafting/alchemyRecipes');

    let state = { inventory: [], gold: 30 } as unknown as import('../../../types/state').GameState;
    for (const action of actions) {
      if (action.type === 'GIVE_ITEM') {
        state = { ...state, ...characterReducer(state, action) };
      }
    }

    expect(state.inventory.map((item) => item.id)).toEqual(['rowan_berry']);
    expect(state.inventory[0].quantity).toBe(2);

    const antitoxin = getRecipeById('antitoxin');
    expect(antitoxin).toBeDefined();
    const craftability = checkRecipeCraftability(
      antitoxin!,
      state.inventory,
      state.gold,
      ['Herbalism Kit'],
      new Set(['antitoxin'])
    );
    expect(craftability.canCraft).toBe(true);
    expect(craftability.ingredientStatuses).toEqual([
      expect.objectContaining({
        itemId: 'rowan_berry',
        available: 2,
        required: 2,
        isSatisfied: true,
      }),
    ]);

    const result = attemptCrafting(antitoxin!, 0, state.inventory, state.gold);
    expect(result.success).toBe(true);
    const craftActions = generateCraftingActions(antitoxin!, result);
    expect(craftActions.map((action) => action.type)).toEqual([
      'REMOVE_ITEM',
      'MODIFY_GOLD',
      'ADVANCE_TIME',
      'ADD_ITEM',
    ]);

    for (const action of craftActions) {
      if (action.type === 'REMOVE_ITEM' || action.type === 'MODIFY_GOLD' || action.type === 'ADD_ITEM') {
        state = { ...state, ...characterReducer(state, action) };
      }
    }

    expect(state.inventory.some((item) => item.id === 'rowan_berry')).toBe(false);
    expect(state.inventory.filter((item) => item.name === 'Antitoxin')).toHaveLength(1);
    expect(state.gold).toBe(5);
  }, 60000);

  it('refuses to harvest a reachable resource with no catalog item definition', () => {
    const lead = makeCharacter('party-lead', 'Party Lead');
    const singingNettle = {
      id: 'singing_nettle',
      name: 'Singing Nettle',
      rarity: 'uncommon',
      identifyDC: 15,
      harvestDC: 15,
      baseYield: '2d4',
      locations: ['Swamp', 'Mountain', 'Forest'],
    };
    vi.mocked(attemptIdentification).mockReturnValueOnce({
      success: true,
      roll: 18,
      identifiedResources: [singingNettle],
      message: 'identified',
    } as never);
    const dispatch = vi.fn();

    useGameStateMock.mockReturnValue({
      state: {
        currentLocationId: 'forest_path',
        party: [lead],
        characterSheetModal: { isOpen: false, character: null },
      },
      dispatch,
    });

    render(<GatheringPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Search for Flora/i }));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByRole('button', { name: /Singing Nettle/i }));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('no item definition in the catalog');
    const harvestButton = screen.getByRole('button', { name: /Harvest/i }) as HTMLButtonElement;
    expect(harvestButton.disabled).toBe(true);
    fireEvent.click(harvestButton);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(attemptHarvest).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.queryByText(/Harvest Success/i)).toBeNull();
    expect(screen.queryByText(/Harvest Log/i)).toBeNull();
  });
});
