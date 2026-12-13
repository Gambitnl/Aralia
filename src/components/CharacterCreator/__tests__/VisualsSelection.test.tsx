import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import VisualsSelection from '../VisualsSelection';
import { CharacterVisualConfig } from '../../../services/CharacterAssetService';
import { Race } from '../../../types';
import type { EntityAppearance } from '../../../systems/entities3d/types';
import { ALL_RACES_DATA } from '../../../data/races';

/**
 * Tests for the Appearance step (race appearance customizer, 2026-11-05).
 *
 * The step's rows come from the race: skin, eye and hair swatches, hair,
 * beard and horn cyclers, height and build sliders. A hairless race shows no
 * hair rows; a horned race shows the horn row. Every pick lands on
 * onAppearanceChange; the skin pick also keeps the legacy sprite skin index
 * in step. The 3D preview is lazy and mocked here (no WebGL in jsdom).
 */

vi.mock('../AppearancePreview3D', () => ({
  default: ({ blueprint }: { blueprint: { label: string } }) => <div data-testid="preview-mock">{blueprint.label}</div>,
}));

const mockVisuals: CharacterVisualConfig = {
  gender: 'Male',
  skinColor: 1,
  hairStyle: 'Hair1',
  hairColor: '#3b2518',
  clothing: 'Shirt',
};

const human = ALL_RACES_DATA.human as Race;
const tiefling = ALL_RACES_DATA.infernal_tiefling as Race;
const dragonborn = ALL_RACES_DATA.red_dragonborn as Race;

/** A complete human look, so the first-visit fill effect has nothing to add. */
const humanLook: EntityAppearance = {
  skinHex: '#c68642',
  eyeHex: '#3b2f2a',
  hairHex: '#3b2314',
  height: 0.5,
  build: 0.5,
  hairStyle: 'short',
  beard: 'none',
};

function renderStep(overrides: Partial<React.ComponentProps<typeof VisualsSelection>> = {}) {
  const props = {
    visuals: mockVisuals,
    onVisualsChange: vi.fn(),
    appearance: humanLook,
    onAppearanceChange: vi.fn(),
    selectedRace: human,
    selectedClass: null,
    onNext: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(<VisualsSelection {...props} />);
  return props;
}

describe('VisualsSelection (appearance step)', () => {
  it('renders the race-derived rows and the 3D preview, and toggles gender', async () => {
    const props = renderStep();
    expect(screen.getByText('Customize Appearance')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-skin')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-eyes')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-hair-color')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-hair-style')).toHaveTextContent('Short');
    expect(screen.getByTestId('appearance-beard')).toHaveTextContent('Clean shaven');
    expect(screen.queryByTestId('appearance-horns')).toBeNull();
    expect(screen.getByTestId('appearance-height')).toBeInTheDocument();
    expect(screen.getByTestId('appearance-build')).toBeInTheDocument();
    // the preview is React.lazy: it resolves after the Suspense fallback
    expect(await screen.findByTestId('preview-mock')).toHaveTextContent('Human Fighter');

    fireEvent.click(screen.getByRole('button', { name: 'Female' }));
    expect(props.onVisualsChange).toHaveBeenCalledWith({ gender: 'Female', hairStyle: 'Hair1', clothing: 'Corset' });
  });

  it('a skin pick sets the look and keeps the sprite skin index in step', () => {
    const props = renderStep();
    fireEvent.click(screen.getByRole('button', { name: 'Skin #8d5524' }));
    expect(props.onAppearanceChange).toHaveBeenCalledWith({ skinHex: '#8d5524' });
    // #8d5524 (luminance 0.38) sits nearest sprite tone 4 (#865E42, 0.40)
    expect(props.onVisualsChange).toHaveBeenCalledWith({ skinColor: 4 });
  });

  it('cycles the hair style and moves the height slider', () => {
    const props = renderStep();
    fireEvent.click(screen.getByRole('button', { name: 'Next Hair' }));
    expect(props.onAppearanceChange).toHaveBeenCalledWith({ hairStyle: 'long' });
    fireEvent.change(screen.getByRole('slider', { name: 'Height' }), { target: { value: '100' } });
    expect(props.onAppearanceChange).toHaveBeenCalledWith({ height: 1 });
  });

  it('shows the horn row for a tiefling and no hair rows for a dragonborn', () => {
    const { unmount } = render(
      <VisualsSelection
        visuals={mockVisuals}
        onVisualsChange={vi.fn()}
        appearance={{ ...humanLook, horns: 'ram' }}
        onAppearanceChange={vi.fn()}
        selectedRace={tiefling}
        selectedClass={null}
        onNext={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByTestId('appearance-horns')).toHaveTextContent('Ram horns');
    unmount();

    render(
      <VisualsSelection
        visuals={mockVisuals}
        onVisualsChange={vi.fn()}
        appearance={{ skinHex: '#a2382e', eyeHex: '#c9a227', height: 0.5, build: 0.5 }}
        onAppearanceChange={vi.fn()}
        selectedRace={dragonborn}
        selectedClass={null}
        onNext={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('appearance-hair-color')).toBeNull();
    expect(screen.queryByTestId('appearance-hair-style')).toBeNull();
    expect(screen.queryByTestId('appearance-beard')).toBeNull();
    expect(screen.queryByTestId('appearance-horns')).toBeNull();
  });

  it('fills every offered field on the first visit for a race', () => {
    const props = renderStep({ appearance: {} });
    expect(props.onAppearanceChange).toHaveBeenCalledTimes(1);
    const fill = (props.onAppearanceChange as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as EntityAppearance;
    expect(fill.skinHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(fill.eyeHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(fill.hairHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(fill.height).toBeGreaterThanOrEqual(0);
    expect(fill.height).toBeLessThanOrEqual(1);
    expect(fill.hairStyle).toBe('bald');
    expect(fill.beard).toBe('none');
  });

  it('randomizes a full look inside the race options', () => {
    const props = renderStep();
    fireEvent.click(screen.getByRole('button', { name: /Randomize/i }));
    expect(props.onAppearanceChange).toHaveBeenCalledTimes(1);
    const look = (props.onAppearanceChange as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as EntityAppearance;
    expect(look.skinHex).toMatch(/^#[0-9a-f]{6}$/i);
    expect(['bald', 'short', 'long', 'ponytail', 'topknot', 'mohawk']).toContain(look.hairStyle);
    const sprite = (props.onVisualsChange as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(['Male', 'Female']).toContain(sprite.gender);
    expect([1, 2, 3, 4, 5]).toContain(sprite.skinColor);
  });

  it('calls onNext and onBack', () => {
    const props = renderStep();
    // the step layout draws Next and Back in its header and footer; one click each
    fireEvent.click(screen.getAllByRole('button', { name: /^Next$/i })[0]);
    expect(props.onNext).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: /^Back$/i })[0]);
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});
