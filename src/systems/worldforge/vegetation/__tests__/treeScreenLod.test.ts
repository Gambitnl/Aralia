import { describe, it, expect } from 'vitest';
import {
  screenHeightPercent,
  selectTreeScreenLod,
  treeComplexity,
  treeScreenLodMask,
  treeScreenLodPlan,
  TREE_SCREEN_LOD_FAR_PERCENT,
  TREE_SCREEN_LOD_FLOOR_PERCENT,
} from '../treeScreenLod';

/** `1 / tan(fovY / 2)` for a 60 degree vertical field of view. */
const SCALE_60 = 1 / Math.tan((60 * Math.PI) / 180 / 2);

const cameraAt = (x: number, y: number, z: number) => ({
  x, y, z, projectionScale: SCALE_60,
});

describe('screenHeightPercent', () => {
  it('projects a height the way the reference does', () => {
    // 7 m at 100 m through a 60 degree lens: 7 * 1.7321 * 100 / 200 = 6.06%.
    expect(screenHeightPercent(7, 100, SCALE_60)).toBeCloseTo(6.062, 2);
  });

  it('halves when the tree is twice as far away', () => {
    const near = screenHeightPercent(9, 50, SCALE_60);
    const far = screenHeightPercent(9, 100, SCALE_60);
    expect(far).toBeCloseTo(near / 2, 6);
  });

  it('goes to infinity at zero distance instead of dividing by zero', () => {
    expect(screenHeightPercent(7, 0, SCALE_60)).toBe(Infinity);
    expect(screenHeightPercent(0, 0, SCALE_60)).toBe(0);
  });
});

describe('treeComplexity', () => {
  it('is 1 at the reference unit and flattens the extremes', () => {
    expect(treeComplexity(100_000)).toBeCloseTo(1, 6);
    expect(treeComplexity(1_000)).toBe(0.7);
    expect(treeComplexity(50_000_000)).toBe(1.35);
  });

  it('falls back to 1 for missing counts', () => {
    expect(treeComplexity(0)).toBe(1);
    expect(treeComplexity(Number.NaN)).toBe(1);
  });
});

describe('treeScreenLodPlan', () => {
  it('plans one floor switch when the only geometry is the full mesh', () => {
    const plan = treeScreenLodPlan(12_000);
    expect(plan.thresholds).toEqual([TREE_SCREEN_LOD_FLOOR_PERCENT]);
    expect(plan.levels.map((l) => l.detail)).toEqual(['full', 'none']);
  });

  it('plans reduced levels from near to far when meshes exist', () => {
    const plan = treeScreenLodPlan(100_000, { meshLevels: 3 });
    // Two mesh switches then the floor, all descending.
    expect(plan.thresholds).toHaveLength(3);
    expect(plan.thresholds[0]).toBe(Math.round(58));
    expect(plan.thresholds[1]).toBe(TREE_SCREEN_LOD_FAR_PERCENT);
    expect(plan.thresholds[2]).toBe(TREE_SCREEN_LOD_FLOOR_PERCENT);
    for (let i = 1; i < plan.thresholds.length; i++) {
      expect(plan.thresholds[i]).toBeLessThan(plan.thresholds[i - 1]);
    }
    expect(plan.levels).toHaveLength(4);
  });

  it('scales the near switch by complexity', () => {
    const small = treeScreenLodPlan(1_000, { meshLevels: 2 });
    const large = treeScreenLodPlan(50_000_000, { meshLevels: 2 });
    expect(small.thresholds[0]).toBe(Math.round(58 * 0.7));
    expect(large.thresholds[0]).toBe(Math.round(58 * 1.35));
  });

  it('keeps the floor below the far mesh switch', () => {
    const plan = treeScreenLodPlan(10_000, { meshLevels: 2, floorPercent: 40 });
    expect(plan.thresholds.at(-1)).toBeLessThan(TREE_SCREEN_LOD_FAR_PERCENT);
  });

  it('omits the floor when culling is off', () => {
    const plan = treeScreenLodPlan(10_000, { cull: false });
    expect(plan.thresholds).toEqual([]);
    expect(plan.levels).toEqual([{ level: 0, detail: 'full' }]);
    expect(plan.floorPercent).toBe(0);
  });
});

describe('selectTreeScreenLod', () => {
  const plan = treeScreenLodPlan(10_000);

  it('draws a tree that covers the screen and skips a sub-pixel one', () => {
    expect(selectTreeScreenLod(plan, 100)).toBe(0);
    expect(selectTreeScreenLod(plan, 0.2)).toBe(1);
  });

  it('holds a level through the hysteresis band', () => {
    // 1.5% floor with 8% hysteresis: the way back up starts at 1.62%.
    expect(selectTreeScreenLod(plan, 1.58, 1)).toBe(1);
    expect(selectTreeScreenLod(plan, 1.7, 1)).toBe(0);
  });

  it('steps up as soon as the height drops below the switch', () => {
    expect(selectTreeScreenLod(plan, 1.49, 0)).toBe(1);
  });

  it('respects a custom band', () => {
    const wide = treeScreenLodPlan(10_000, { hysteresis: 30 });
    expect(selectTreeScreenLod(wide, 1.9, 1)).toBe(1);
    expect(selectTreeScreenLod(wide, 2.0, 1)).toBe(0);
  });

  it('keeps the previous level for a non-finite height', () => {
    expect(selectTreeScreenLod(plan, Number.NaN, 1)).toBe(1);
  });
});

describe('treeScreenLodMask', () => {
  /** Three trees in a row along +X, all 7 m tall. */
  const trees = {
    position: new Float32Array([0, 0, 0, 100, 0, 0, 450, 0, 0]),
    scale: new Float32Array([7, 7, 7]),
    count: 3,
  };

  it('keeps near trees and drops the ones under the floor', () => {
    const plan = treeScreenLodPlan(12_000);
    const mask = treeScreenLodMask(trees, plan, cameraAt(-100, 0, 0));
    // 7 m at 100 m is 6.06%; at 200 m it is 3.03%; at 550 m it is 1.10%.
    expect(Array.from(mask)).toEqual([1, 1, 0]);
  });

  it('cuts the far end of a straight row and keeps the near end', () => {
    const plan = treeScreenLodPlan(12_000);
    const mask = treeScreenLodMask(trees, plan, cameraAt(0, 0, 0));
    expect(Array.from(mask)).toEqual([1, 1, 0]);
  });

  it('honours a carried previous level through the hysteresis band', () => {
    const plan = treeScreenLodPlan(12_000);
    // 7 m at 383.6 m is 1.58% of the screen: above the 1.5% floor but inside
    // the 8% band, so the answer depends on where the tree came from.
    const edge = {
      position: new Float32Array([0, 0, 0]),
      scale: new Float32Array([7]),
      count: 1,
    };
    const cam = cameraAt(-383.6, 0, 0);
    const fresh = treeScreenLodMask(edge, plan, cam, new Uint8Array([0]));
    const hidden = treeScreenLodMask(edge, plan, cam, new Uint8Array([1]));
    expect(fresh[0]).toBe(1);
    expect(hidden[0]).toBe(0);
    // Well under the floor neither history saves the tree.
    const gone = treeScreenLodMask(edge, plan, cameraAt(-500, 0, 0), new Uint8Array([0]));
    expect(gone[0]).toBe(0);
  });

  it('does not hide anything when the plan has no floor level', () => {
    const plan = treeScreenLodPlan(12_000, { cull: false });
    const mask = treeScreenLodMask(trees, plan, cameraAt(0, 0, 0));
    expect(Array.from(mask)).toEqual([1, 1, 1]);
  });

  it('is deterministic for the same inputs', () => {
    const plan = treeScreenLodPlan(12_000);
    const a = treeScreenLodMask(trees, plan, cameraAt(-100, 0, 0));
    const b = treeScreenLodMask(trees, plan, cameraAt(-100, 0, 0));
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});
