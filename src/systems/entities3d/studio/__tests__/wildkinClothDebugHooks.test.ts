/**
 * @file wildkinClothDebugHooks.test.ts — Unit tests for tracked Wildkin cloth
 * debug start-line hooks (`GG-687`).
 */
import { describe, expect, it, vi } from 'vitest';
import { createWildkinClothDebugHooks } from '../wildkinClothDebugHooks';
import type { ProceduralCharacterHandle } from '../../character';

describe('wildkinClothDebugHooks (GG-687)', () => {
  it('writes pausedRef synchronously before invoking React state setter', () => {
    const pausedRef = { current: false };
    const order: string[] = [];
    const hooks = createWildkinClothDebugHooks({
      getHandles: () => [],
      pausedRef,
      setPausedState: (p) => {
        order.push(`state:${p}:ref:${pausedRef.current}`);
      },
    });

    hooks.setPaused(true);
    expect(pausedRef.current).toBe(true);
    expect(order).toEqual(['state:true:ref:true']);

    hooks.setPaused(false);
    expect(pausedRef.current).toBe(false);
    expect(order).toEqual(['state:true:ref:true', 'state:false:ref:false']);
  });

  it('rebuilds every Wildkin handle via resetWildkinCloth and filters non-Wildkin handles', () => {
    const resetClothCape = vi.fn(() => true);
    const fakeWildkin = {
      wildkinMetaHumanId: 'male_3817',
      resetClothCape,
      getClothCapeInfo: () => ({ enabled: true, active: true, points: 752, rows: 47, cols: 16, worn: 'tunic:1', builds: 1, error: null, coverage: null, claspSeat: null, shell: null, skinShell: null }),
      getClothCapeReadout: () => ({ name: 'cloth:wildkin-cape:male_3817', active: true, points: 752, worn: 'tunic:1', builds: 1, clearance: null, first: [0, 1.3, 0], pinDrift: 0, hem: [0, 0.2, 0], clasps: [] }),
    } as unknown as ProceduralCharacterHandle;
    const fakeProcedural = {} as unknown as ProceduralCharacterHandle;

    const hooks = createWildkinClothDebugHooks({
      getHandles: () => [fakeProcedural, fakeWildkin],
      pausedRef: { current: false },
      setPausedState: () => {},
    });

    expect(hooks.resetWildkinCloth()).toBe(1);
    expect(resetClothCape).toHaveBeenCalledTimes(1);
    expect(hooks.getWildkinClothCapeInfo()?.points).toBe(752);
    expect(hooks.getWildkinClothReadout()).toHaveLength(1);
  });
});
