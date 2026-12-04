// @vitest-environment node
/** Indexed batch clearance must agree with the existing full structural scan,
 * including rotated/asymmetric bodies, low slabs and wide fallback geometry. */
import { describe, expect, it } from 'vitest';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { metersToHeight } from '../config';
import { createGroundStructuralSurvey, groundStructuralBoxClear } from '../groundBuildingMotion';

function world(): GroundWorld {
  return { cols: 80, rows: 80, heights: new Array(6400).fill(metersToHeight(4)), props: [], buildings: [0, .73, 1.4].map((yaw, i) => {
    const xM = 25 + i * 22, zM = 35 + i * 8, c = Math.cos(yaw), s = Math.sin(yaw);
    return { id: 'retained-' + i, xM, zM,
      cornersM: [[-10, -10], [10, -10], [10, 10], [-10, 10]].map(([x,z]) => ({x:xM+x*c-z*s,z:zM+x*s+z*c})),
      parts: [
        ...Array.from({length:144},(_,j)=>({x:(j%12-6)*1.6,z:(Math.floor(j/12)-6)*1.6,w:1.5,d:1.5,h:.1,baseY:-2,colorHex:'#888',walkSurface:'floor' as const})),
        {x:0,z:0,w:.15,d:15,h:3,baseY:0,colorHex:'#888'},
        // Wide parts must keep the index's complete-query fallback.
        {x:8,z:0,w:30,d:1,h:.1,baseY:2,colorHex:'#888',walkSurface:'floor' as const},
      ] };
  }) } as unknown as GroundWorld;
}

describe('bounded structural batch query', () => {
  it('matches the full original strict query across measured poses and orientations', () => {
    const g = world(), q = createGroundStructuralSurvey(g, 2_000_000); if (!q.ok) throw Error(q.reason);
    expect(q.work).toBeLessThan(2_000_000); let count = 0;
    for (const xM of [16, 24.9, 25, 25.15, 35, 47, 52, 65, 75]) for (const zM of [27, 35, 43, 50])
      for (const yM of [1.9, 2.05, 4, 6.05]) for (const yawRad of [0, .8]) {
        const f = { minXM: -.7, maxXM: .3, minZM: -.2, maxZM: .9, yawRad }, point = { xM, yM, zM };
        const r = q.check(point, 1.7, f, 100_000);
        expect(r.budgetExceeded).toBeUndefined();
        expect(r.clear).toBe(groundStructuralBoxClear(g, point, 1.7, f)); count++;
      }
    expect(count).toBe(288);
  });
  it('refuses source/query budgets and malformed geometry rather than skipping an unchecked obstacle', () => {
    const g = world();
    expect(createGroundStructuralSurvey(g, 1)).toEqual({ ok: false, reason: 'budget-exceeded' });
    const q = createGroundStructuralSurvey(g, 2_000_000); if (!q.ok) throw Error(q.reason);
    expect(q.check({xM:500,yM:4,zM:500},2,{minXM:-.5,maxXM:.5,minZM:-.5,maxZM:.5,yawRad:0},1))
      .toMatchObject({ clear: false, budgetExceeded: true });
    const malformed = world(); malformed.buildings[2].parts[0].h = NaN;
    expect(createGroundStructuralSurvey(malformed, 2_000_000)).toEqual({ok:false,reason:'invalid-geometry'});
  });
});
