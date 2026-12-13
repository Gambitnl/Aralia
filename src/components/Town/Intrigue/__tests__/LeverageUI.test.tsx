/**
 * Tests LeverageUI standalone and its wiring inside RumorMill.
 *
 * Verifies:
 * 1. Empty state when the player knows no secrets.
 * 2. Selecting a secret, target faction, and leverage goal dispatches APPLY_LEVERAGE.
 * 3. Switching to the "Apply Leverage" tab inside RumorMill renders LeverageUI with state data.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LeverageUI } from '../LeverageUI';
import { RumorMill } from '../RumorMill';
import type { Faction, GameState } from '../../../../types';
import type { Secret } from '../../../../types/identity';

const sampleSecret: Secret = {
  id: 'sec-ledger',
  subjectId: 'guild-merchants',
  content: 'The harbormaster skims tariff silver from the southern docks.',
  value: 7,
  verified: true,
  knownBy: [],
  tags: ['criminal', 'financial'],
};

const sampleFaction: Faction = {
  id: 'guild-merchants',
  name: 'Merchants Guild',
  description: 'Controls the harbor trade.',
  type: 'GUILD',
  colors: { primary: '#d97706', secondary: '#78350f' },
  ranks: [],
  allies: [],
  enemies: [],
  rivals: [],
  relationships: {},
  values: [],
  hates: [],
  power: 60,
  assets: [],
  treasury: 500,
  taxRate: 0.1,
  controlledRegionIds: [],
  controlledRouteIds: [],
  economicPolicy: 'mercantile',
  tradeGoodPriorities: [],
};

let mockGameState: Partial<GameState> = {};

vi.mock('../../../../state/GameContext', () => ({
  useGameState: () => ({
    state: mockGameState,
    dispatch: vi.fn(),
  }),
}));

describe('LeverageUI and RumorMill wiring', () => {
  it('shows guidance when no secrets are known', () => {
    render(
      <LeverageUI
        knownSecrets={[]}
        factions={{ [sampleFaction.id]: sampleFaction }}
        factionStandings={{}}
        onAction={vi.fn()}
        messages={[]}
      />,
    );
    expect(screen.getByText(/You know no secrets to leverage/i)).toBeDefined();
  });

  it('dispatches APPLY_LEVERAGE with selected secret, faction, and goal', () => {
    const onAction = vi.fn();
    render(
      <LeverageUI
        knownSecrets={[sampleSecret]}
        factions={{ [sampleFaction.id]: sampleFaction }}
        factionStandings={{ [sampleFaction.id]: 15 }}
        onAction={onAction}
        messages={[{ text: 'Prior result', sender: 'system' }]}
      />,
    );

    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0], { target: { value: sampleSecret.id } });
    fireEvent.change(selects[1], { target: { value: sampleFaction.id } });

    fireEvent.click(screen.getByRole('button', { name: /Call in a Favor/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply Leverage$/i }));

    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_LEVERAGE',
        payload: {
          secretId: sampleSecret.id,
          targetId: sampleFaction.id,
          goal: 'favor',
        },
      }),
    );
  });

  it('opens LeverageUI from the Apply Leverage tab inside RumorMill', () => {
    const onAction = vi.fn();
    mockGameState = {
      gameTime: new Date('2026-01-01T12:00:00Z'),
      companions: {},
      activeRumors: [],
      factions: { [sampleFaction.id]: sampleFaction },
      playerFactionStandings: { [sampleFaction.id]: { factionId: sampleFaction.id, publicStanding: 10, secretStanding: 10, rankId: 'outsider', favorsOwed: 0, renown: 0, history: [] } },
      messages: [],
      playerIdentity: {
        characterId: 'player',
        trueIdentity: {
          id: 'true',
          name: 'Hero',
          type: 'true',
          fame: 100,
          history: '',
        },
        activeDisguise: null,
        currentPersonaId: 'true',
        aliases: [],
        knownSecrets: [sampleSecret],
        exposedSecrets: [],
      },
    };

    render(
      <RumorMill
        merchantName="Innkeeper"
        playerGold={50}
        playerInventory={[]}
        onAction={onAction}
      />,
    );

    const leverageTab = screen.getByRole('tab', { name: /Apply Leverage \(1\)/i });
    fireEvent.click(leverageTab);

    expect(screen.getByText(/Use a known secret to gain advantage over a faction/i)).toBeDefined();
  });
});
