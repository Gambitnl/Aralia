import { describe, expect, it } from 'vitest';
import { createGroundGenerationDependencyTrace, shouldTraceGroundGeneration, type GroundGenerationDependencies } from '../groundGenerationDependencyTrace';

const base: GroundGenerationDependencies = {
  'location': 'NEVER_PRINT_LOCATION',
  'world-seed': 789654123,
  'terrain-revision': 4,
  'ground-mode': true,
  'phase': 'playing',
  'entry-anchor': { note: 'NEVER_PRINT_ANCHOR' },
  'building-event-history': 'NEVER_PRINT_HISTORY',
  'building-repair': '',
  'resident-source-transition': 'NEVER_PRINT_SOURCE',
  'town-life-recipe': 'NEVER_PRINT_RECIPE',
  'town-life-day': 9,
  'retained-atlas-selection': { note: 'NEVER_PRINT_ATLAS' },
  'world-position-setter': () => {},
  'atlas-cell': 123456,
};

describe('labels-only ground generation trace', () => {
  it('is off by default and requires both DEV build and enabled developer mode', () => {
    expect(shouldTraceGroundGeneration(true, true, null)).toBe(false);
    expect(shouldTraceGroundGeneration(true, true, '0')).toBe(false);
    expect(shouldTraceGroundGeneration(false, true, '1')).toBe(false);
    expect(shouldTraceGroundGeneration(true, false, '1')).toBe(false);
    expect(shouldTraceGroundGeneration(true, true, '1')).toBe(true);
  });

  it('identifies same-deps effect replay and exact one/two input changes without showing inputs', () => {
    const trace = createGroundGenerationDependencyTrace();
    const phaseChange = { ...base, phase: 'NEVER_PRINT_PHASE' };
    const sourceChange = { ...phaseChange, 'town-life-recipe': 'NEVER_PRINT_NEW_RECIPE',
      'resident-source-transition': 'NEVER_PRINT_NEW_SOURCE' };
    const receipts = [trace.record(base, 5.2), trace.record({ ...base }, 6),
      trace.record(phaseChange, 8), trace.record(sourceChange, 10)];
    expect(receipts).toEqual([
      { attempt: 1, atMs: 5, kind: 'initial', changedLabels: [] },
      { attempt: 2, atMs: 6, kind: 'effect-replay', changedLabels: [] },
      { attempt: 3, atMs: 8, kind: 'dependencies-changed', changedLabels: ['phase'] },
      { attempt: 4, atMs: 10, kind: 'dependencies-changed', changedLabels: ['resident-source-transition', 'town-life-recipe'] },
    ]);
    const text = JSON.stringify(receipts);
    for (const raw of ['NEVER_PRINT', '789654123', '123456']) expect(text).not.toContain(raw);
    expect(createGroundGenerationDependencyTrace().record(sourceChange, 11)?.kind).toBe('initial');
  });

  it('distinguishes existing roster, shops and first observed source from town registration and removal', () => {
    const trace = createGroundGenerationDependencyTrace();
    const recipe = (towns: object) => ({ ...base, 'town-life-recipe': JSON.stringify(towns) });
    const town = { canonicalPopulation: true, layoutRevision: 2, villagers: { PRIVATE_RESIDENT: { name: 'PRIVATE_NAME' } } };
    trace.record(recipe({}), 1);
    expect(trace.record(recipe({ PRIVATE_TOWN: town }), 2)?.townLifeChangedLabels).toEqual(['town-registered']);
    const shops = { ...town, shops: { PRIVATE_PLOT: { keeperId: 'PRIVATE_RESIDENT', sinceDay: 0 } } };
    expect(trace.record(recipe({ PRIVATE_TOWN: shops }), 3)?.townLifeChangedLabels).toEqual(['shop-tenure']);
    const observed = { ...shops, observedTownSource: { signature: 'PRIVATE_SIGNATURE' } };
    const sealed = trace.record(recipe({ PRIVATE_TOWN: observed }), 4);
    expect(sealed?.townLifeChangedLabels).toEqual(['first-observed-source']);
    const transitioned = { ...observed, observedTownSource: { signature: 'PRIVATE_NEW_SEAL' },
      villagers: { PRIVATE_NEW_RESIDENT: { name: 'PRIVATE_NEW_NAME' } }, staffOccupancyRevision: 1 };
    const changed = trace.record(recipe({ PRIVATE_TOWN: transitioned }), 5);
    expect(changed?.townLifeChangedLabels).toEqual(['retained-observed-source', 'staff-occupancy-policy', 'resident-roster']);
    expect(JSON.stringify([sealed, changed])).not.toContain('PRIVATE_');
    expect(trace.record(recipe({}), 6)?.townLifeChangedLabels).toEqual(['town-removed']);
  });

  it('does not exceed 24 receipts per mount or read any inputs after reaching the cap', () => {
    const trace = createGroundGenerationDependencyTrace();
    for (let i = 1; i <= 24; i++) expect(trace.record(base, i)?.attempt).toBe(i);
    const poisoned = new Proxy(base, { get() { throw new Error('must never read after cap'); } });
    expect(trace.record(poisoned, 25)).toBeNull();
    expect(trace.record(poisoned, 26)).toBeNull();
  });
});
