/**
 * Tests DivineFavorPanel rendering and its UI toggle reducer wiring.
 *
 * Verifies:
 * 1. Empty state when no deities are discovered or have non-zero favor.
 * 2. Rendering of discovered deities and non-zero favor entries with rank badges and history.
 * 3. TOGGLE_DIVINE_FAVOR flips isDivineFavorVisible in uiReducer.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DivineFavorPanel } from '../DivineFavorPanel';
import { uiReducer } from '../../../state/reducers/uiReducer';
import type { GameState } from '../../../types';

let mockState: Partial<GameState> = {};

vi.mock('../../../state/GameContext', () => ({
  useGameState: () => ({
    state: mockState,
    dispatch: vi.fn(),
  }),
}));

vi.mock('../../ui/WindowFrame', () => ({
  WindowFrame: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-label={title}>
      {children}
    </section>
  ),
}));

describe('DivineFavorPanel', () => {
  it('renders the silent-gods empty state when no deities are discovered or active', () => {
    mockState = {
      religion: {
        discoveredDeities: [],
        divineFavor: {
          pelor: { score: 0, rank: 'Neutral', consecutiveDaysPrayed: 0, history: [], blessings: [] },
        },
        activeBlessings: [],
      },
    };

    render(<DivineFavorPanel isOpen={true} onClose={vi.fn()} />);
    expect(screen.getByText(/The gods are silent/i)).toBeDefined();
  });

  it('renders discovered and non-zero favor deities with rank, score, and history', () => {
    mockState = {
      religion: {
        discoveredDeities: ['pelor'],
        divineFavor: {
          pelor: {
            score: 45,
            rank: 'Devotee',
            consecutiveDaysPrayed: 2,
            history: [{ timestamp: 1, change: 15, reason: 'Offered alms at dawn' }],
            blessings: [],
          },
          moradin: {
            score: -30,
            rank: 'Shunned',
            consecutiveDaysPrayed: 0,
            history: [],
            blessings: [],
          },
        },
        activeBlessings: [],
      },
    };

    render(<DivineFavorPanel isOpen={true} onClose={vi.fn()} />);
    expect(screen.getByText('Pelor')).toBeDefined();
    expect(screen.getByText('Devotee')).toBeDefined();
    expect(screen.getByText('Current Favor: 45')).toBeDefined();
    expect(screen.getByText('Offered alms at dawn')).toBeDefined();

    // Non-zero favor deity appears even if not in discoveredDeities
    expect(screen.getByText('Moradin')).toBeDefined();
    expect(screen.getByText('Shunned')).toBeDefined();
    expect(screen.getByText('Current Favor: -30')).toBeDefined();
  });

  it('toggles isDivineFavorVisible in uiReducer', () => {
    const base = { isDivineFavorVisible: false, isDevMenuVisible: true } as GameState;
    const opened = uiReducer(base, { type: 'TOGGLE_DIVINE_FAVOR' });
    expect(opened.isDivineFavorVisible).toBe(true);
    expect(opened.isDevMenuVisible).toBe(false);

    const closed = uiReducer({ ...base, ...opened }, { type: 'TOGGLE_DIVINE_FAVOR' });
    expect(closed.isDivineFavorVisible).toBe(false);
  });
});
