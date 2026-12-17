/**
 * @file frozenVisual.test.ts
 * Pins the shared 3D Frozen read and ice-block bounds (task agora-f821.4).
 */
import { describe, expect, it } from 'vitest';
import { FT_TO_M, heightM, type Frame } from '@/systems/entities3d/types';
import { frozenIceBounds, isFrozenCombatant, type FrozenActorLike } from '../characterActor/frozenVisual';

const actor = (overrides: Partial<FrozenActorLike> = {}): FrozenActorLike => ({
  currentHP: 20,
  conditions: [],
  statusEffects: [],
  ...overrides,
});

const frame = (overrides: Partial<Frame> = {}): Frame => ({
  heightFt: 6,
  bulk: 1,
  headScale: 1,
  limbLengthFt: 2.88,
  armLengthFt: 2.52,
  shoulderWidthFt: 1.44,
  stanceWidthFt: 0.84,
  ...overrides,
});

describe('isFrozenCombatant', () => {
  it('reads Frozen from conditions and statusEffects, case-insensitively', () => {
    expect(isFrozenCombatant(actor({ conditions: [{ name: 'Frozen' }] }))).toBe(true);
    expect(isFrozenCombatant(actor({ statusEffects: [{ name: 'frozen' }] }))).toBe(true);
    expect(isFrozenCombatant({ currentHP: 12, statusEffects: [{ name: '  FROZEN ' }] })).toBe(true);
  });

  it('does not treat other or near-miss condition names as Frozen', () => {
    expect(isFrozenCombatant(actor({ conditions: [{ name: 'Poisoned' }] }))).toBe(false);
    expect(isFrozenCombatant(actor({ conditions: [{ name: 'Chilled' }] }))).toBe(false);
    expect(isFrozenCombatant(actor({ conditions: [{ name: 'Deeply Frozen' }] }))).toBe(false);
    expect(isFrozenCombatant(actor())).toBe(false);
  });

  it('keeps 0 HP defeat precedence even when Frozen is present', () => {
    expect(
      isFrozenCombatant(
        actor({
          currentHP: 0,
          conditions: [{ name: 'Frozen' }],
          statusEffects: [{ name: 'Frozen' }],
        }),
      ),
    ).toBe(false);
  });
});

describe('frozenIceBounds', () => {
  it('clears the body height and shoulders and rests on the ground plane', () => {
    const f = frame();
    const bounds = frozenIceBounds(f);
    expect(bounds.height).toBeGreaterThan(heightM(f));
    expect(bounds.width).toBeGreaterThan(f.shoulderWidthFt * FT_TO_M);
    expect(bounds.depth).toBeGreaterThan(0);
    expect(bounds.centerY).toBe(bounds.height / 2);
    expect(bounds.height / 2).toBeGreaterThan(heightM(f) / 2);
  });

  it('scales the encasement with the generated frame', () => {
    const medium = frozenIceBounds(frame({ heightFt: 6 }));
    const huge = frozenIceBounds(frame({ heightFt: 15, bulk: 1.6, shoulderWidthFt: 6 }));
    expect(huge.height).toBeGreaterThan(medium.height);
    expect(huge.width).toBeGreaterThan(medium.width);
    expect(huge.depth).toBeGreaterThan(medium.depth);
  });
});
