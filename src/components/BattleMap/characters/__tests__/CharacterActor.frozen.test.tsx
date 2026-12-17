/**
 * @file CharacterActor.frozen.test.tsx
 * Pins CharacterActor's Frozen ice encasement + pose-hold wiring
 * (task agora-f821.4). The ice must appear for a living Frozen combatant, stay
 * absent for other conditions, clear at 0 HP with the death animation winning,
 * and disappear when the condition exits.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import CharacterActor from '../CharacterActor';
import type { CombatCharacter } from '../../../../types/combat';

vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
}));

vi.mock('@react-three/drei', () => ({
  Html: ({ children }: { children: React.ReactNode }) => <div data-testid="mock-html">{children}</div>,
}));

// Probe the two seams CharacterActor drives: the body pose hold and the ice block.
vi.mock('../characterActor/EntityModel', () => ({
  EntityModel: ({ animState, holdPose }: { animState: string; holdPose?: boolean }) => (
    <div
      data-testid="entity-model-probe"
      data-anim-state={animState}
      data-hold-pose={holdPose ? 'true' : 'false'}
    />
  ),
}));

vi.mock('../characterActor/FrozenIceBlock', () => ({
  FrozenIceBlock: ({ frame }: { frame: { heightFt: number } }) => (
    <div data-testid="frozen-ice-probe" data-height-ft={frame.heightFt} />
  ),
}));

const buildCharacter = (overrides: Partial<CombatCharacter> = {}): CombatCharacter =>
  ({
    id: 'actor-1',
    name: 'Target',
    class: { id: 'fighter', name: 'Fighter' } as CombatCharacter['class'],
    position: { x: 1, y: 1 },
    currentHP: 18,
    maxHP: 18,
    initiative: 10,
    team: 'enemy',
    abilities: [],
    conditions: [],
    statusEffects: [],
    stats: {
      strength: 14,
      dexterity: 12,
      constitution: 14,
      intelligence: 8,
      wisdom: 10,
      charisma: 10,
      speed: 30,
      baseInitiative: 0,
    } as CombatCharacter['stats'],
    actionEconomy: {
      action: {},
      bonusAction: {},
      reaction: {},
      movement: {},
    },
    ...overrides,
  }) as unknown as CombatCharacter;

const renderActor = (character: CombatCharacter) =>
  render(
    <CharacterActor
      character={character}
      allCharacters={[character]}
      tileElevation={0}
      isSelected={false}
      isTurn={false}
      isTargetable={false}
      targetingMode={false}
      onClick={() => undefined}
      activeCharacterId={null}
    />,
  );

describe('CharacterActor Frozen 3D visual', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mounts the ice block and holds the body pose while Frozen, keeping the chip', () => {
    renderActor(
      buildCharacter({
        conditions: [{ name: 'Frozen', duration: { type: 'permanent' }, appliedTurn: 0 }],
      }),
    );

    expect(screen.getByTestId('frozen-ice-probe')).toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'true');
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-anim-state', 'idle');
    // The existing condition chip remains the name readout alongside the ice.
    expect(screen.getByTestId('condition-badge-Frozen')).toHaveTextContent('FZ');
  });

  it('also reads Frozen from statusEffects', () => {
    renderActor(
      buildCharacter({
        statusEffects: [{ id: 's1', name: 'Frozen', type: 'debuff', duration: 2 } as CombatCharacter['statusEffects'][number]],
      }),
    );

    expect(screen.getByTestId('frozen-ice-probe')).toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'true');
  });

  it('does not show ice for other conditions or an unafflicted actor', () => {
    renderActor(
      buildCharacter({
        conditions: [{ name: 'Poisoned', duration: { type: 'permanent' }, appliedTurn: 0 }],
      }),
    );
    expect(screen.queryByTestId('frozen-ice-probe')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'false');
  });

  it('keeps 0 HP death precedence: no ice, death animation, no pose hold', () => {
    renderActor(
      buildCharacter({
        currentHP: 0,
        conditions: [{ name: 'Frozen', duration: { type: 'permanent' }, appliedTurn: 0 }],
      }),
    );

    expect(screen.queryByTestId('frozen-ice-probe')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-anim-state', 'death');
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'false');
  });

  it('clears the ice and releases the pose hold when Frozen exits', () => {
    const frozen = buildCharacter({
      conditions: [{ name: 'Frozen', duration: { type: 'permanent' }, appliedTurn: 0 }],
    });
    const { rerender } = renderActor(frozen);
    expect(screen.getByTestId('frozen-ice-probe')).toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'true');

    const thawed = buildCharacter({ conditions: [] });
    rerender(
      <CharacterActor
        character={thawed}
        allCharacters={[thawed]}
        tileElevation={0}
        isSelected={false}
        isTurn={false}
        isTargetable={false}
        targetingMode={false}
        onClick={() => undefined}
        activeCharacterId={null}
      />,
    );

    expect(screen.queryByTestId('frozen-ice-probe')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-hold-pose', 'false');
    expect(screen.getByTestId('entity-model-probe')).toHaveAttribute('data-anim-state', 'idle');
  });
});
