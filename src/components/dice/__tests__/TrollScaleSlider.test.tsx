/**
 * Tests the whimsical TrollScaleSlider component and its opt-in toggle inside
 * DiceRollerModal.
 *
 * Ensures players can increment, decrement, and clamp dice scale values via the
 * troll slider, and that switching from the classic D20 slider to the troll
 * slider inside DiceRollerModal forwards scale changes to the 3D dice box.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TrollScaleSlider } from '../TrollScaleSlider';
import { DiceRollerModal } from '../DiceRollerModal';

const mockUpdateScale = vi.fn();

vi.mock('../../../hooks/useDiceBox', () => ({
  useDiceBox: () => ({
    isReady: true,
    isRolling: false,
    lastResult: null,
    error: null,
    roll: vi.fn(),
    clear: vi.fn(),
    resize: vi.fn(),
    updateScale: mockUpdateScale,
  }),
}));

vi.mock('../../ui/WindowFrame', () => ({
  WindowFrame: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section role="dialog" aria-modal="true" aria-label={title}>
      {children}
    </section>
  ),
}));

describe('TrollScaleSlider', () => {
  it('increments and decrements within min/max bounds', () => {
    const onChange = vi.fn();
    render(<TrollScaleSlider value={10} min={5} max={20} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Increase dice size' }));
    expect(onChange).toHaveBeenCalledWith(11);

    fireEvent.click(screen.getByRole('button', { name: 'Decrease dice size' }));
    expect(onChange).toHaveBeenCalledWith(9);
  });

  it('disables buttons at min and max limits', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TrollScaleSlider value={5} min={5} max={20} onChange={onChange} />);
    expect((screen.getByRole('button', { name: 'Decrease dice size' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Increase dice size' }) as HTMLButtonElement).disabled).toBe(false);

    rerender(<TrollScaleSlider value={20} min={5} max={20} onChange={onChange} />);
    expect((screen.getByRole('button', { name: 'Increase dice size' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Decrease dice size' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('toggles into DiceRollerModal and forwards scale updates to the dice box', () => {
    mockUpdateScale.mockClear();
    render(<DiceRollerModal isOpen={true} onClose={vi.fn()} />);

    // Classic slider is shown by default; clicking "Whimsical Slider" swaps in TrollScaleSlider.
    expect(screen.queryByRole('button', { name: 'Increase dice size' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Whimsical Slider' }));

    const increaseBtn = screen.getByRole('button', { name: 'Increase dice size' });
    fireEvent.click(increaseBtn);
    expect(mockUpdateScale).toHaveBeenCalledWith(11);

    // Clicking "Classic Slider" switches back cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Classic Slider' }));
    expect(screen.queryByRole('button', { name: 'Increase dice size' })).toBeNull();
  });
});
