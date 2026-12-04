/**
 * Tests RelationshipsPane standalone and its wiring inside DossierPane.
 *
 * Verifies:
 * 1. Empty state when no companions are known.
 * 2. Companion cards render when companions are provided.
 * 3. Switching to the "Companions" tab in DossierPane displays RelationshipsPane.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RelationshipsPane } from '../RelationshipsPane';
import DossierPane from '../../Logbook/DossierPane';
import type { Companion } from '../../../types/companions';

vi.mock('../../ui/WindowFrame', () => ({
  WindowFrame: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-label={title}>
      {children}
    </section>
  ),
}));

const sampleCompanion: Companion = {
  id: 'comp-lyra',
  identity: {
    id: 'comp-lyra',
    name: 'Lyra Vale',
    race: 'Half-Elf',
    class: 'Ranger',
    background: 'Outlander',
    sex: 'Female',
    age: 28,
    physicalDescription: 'Weathered cloak and keen green eyes.',
    avatarUrl: '',
  },
  personality: {
    openness: 60,
    conscientiousness: 70,
    extraversion: 45,
    agreeableness: 65,
    neuroticism: 30,
    values: ['Freedom', 'Loyalty'],
    fears: ['Betrayal'],
    quirks: ['Whittles arrows at camp'],
  },
  goals: [],
  relationships: {
    player: {
      targetId: 'player',
      level: 'friend',
      approval: 35,
      history: [],
      unlocks: [],
    },
  },
  loyalty: 75,
  approvalHistory: [],
  memories: [],
  discoveredFacts: [],
  progression: {
    level: 3,
    xp: 900,
    unlockedPerks: [],
    questStage: 0,
  },
};

describe('RelationshipsPane and DossierPane wiring', () => {
  it('shows empty state when no companions exist', () => {
    render(<RelationshipsPane companions={{}} />);
    expect(screen.getByText(/You have not met any potential companions yet/i)).toBeDefined();
  });

  it('renders companion cards when companions are provided', () => {
    render(<RelationshipsPane companions={{ [sampleCompanion.id]: sampleCompanion }} />);
    expect(screen.getByText('Relationships')).toBeDefined();
    expect(screen.getByText('Lyra Vale')).toBeDefined();
  });

  it('switches to Companions tab inside DossierPane', () => {
    render(
      <DossierPane
        isOpen={true}
        onClose={vi.fn()}
        metNpcIds={[]}
        npcMemory={{}}
        allNpcs={{}}
        companions={{ [sampleCompanion.id]: sampleCompanion }}
      />,
    );

    const companionsTab = screen.getByRole('tab', { name: /Companions \(1\)/i });
    fireEvent.click(companionsTab);
    expect(screen.getByText('Lyra Vale')).toBeDefined();
  });
});
