/**
 * Tests FenceSystem wiring inside ThievesGuildSafehouse (GG-696).
 *
 * Verifies that non-currency inventory items are appraised by FenceSystem and
 * clicking "Fence (X gp)" dispatches SELL_FENCED_ITEM payload with gold earned
 * and heat generated.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThievesGuildSafehouse } from '../ThievesGuildSafehouse';
import type { Fence, GuildMembership } from '../../../../types/crime';
import type { Item, PlayerCharacter } from '../../../../types';

vi.mock('../../../ui/WindowFrame', () => ({
  WindowFrame: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-label={title}>
      {children}
    </section>
  ),
}));

const membership: GuildMembership = {
  memberId: 'player',
  guildId: 'shadow_hands',
  rank: 2,
  reputation: 40,
  completedJobs: 3,
  activeJobs: [],
  availableJobs: [],
  joinedDate: 1,
};

const fence: Fence = {
  id: 'fence-1',
  npcId: 'npc-fence',
  locationId: 'cevana',
  gold: 1000,
  acceptedCategories: ['treasure', 'weapon', 'valuable'],
  cut: 0.3,
};

const player = {
  id: 'player',
  name: 'Vex',
  skills: [],
  finalAbilityScores: {
    Strength: 10,
    Dexterity: 14,
    Constitution: 10,
    Intelligence: 12,
    Wisdom: 10,
    Charisma: 12,
  },
} as unknown as PlayerCharacter;

const stolenGoblet = {
  id: 'goblet-silver',
  name: 'Silver Goblet',
  type: 'treasure',
  cost: '100 gp',
  costInGp: 100,
  weight: 1,
  description: 'A finely engraved goblet.',
} as unknown as Item;

describe('ThievesGuildSafehouse FenceSystem wiring', () => {
  it('appraises inventory items via FenceSystem and invokes onSellFencedItem on click', () => {
    const onSellFencedItem = vi.fn();

    render(
      <ThievesGuildSafehouse
        membership={membership}
        onUseService={vi.fn()}
        onClose={vi.fn()}
        inventory={[stolenGoblet]}
        player={player}
        locationId="cevana"
        fence={fence}
        onSellFencedItem={onSellFencedItem}
      />,
    );

    expect(screen.getByText('Safehouse Fence')).toBeDefined();
    expect(screen.getByText('Silver Goblet')).toBeDefined();

    const fenceBtn = screen.getByRole('button', { name: /Fence \(\d+ gp\)/i });
    fireEvent.click(fenceBtn);

    expect(onSellFencedItem).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 'goblet-silver',
        locationId: 'cevana',
        value: expect.any(Number),
        heatGenerated: expect.any(Number),
      }),
    );
  });
});
