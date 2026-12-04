import {describe, expect, it} from 'vitest';
import {wallGateRuns, type WallRingPoint, type WallRunPolicy} from '../wallGateRuns';

const square = [{x:0,z:0},{x:40,z:0},{x:40,z:40},{x:0,z:40}];
const east = {x:40,z:20,gapHalfM:4};
const length = (runs: WallRingPoint[][]) => runs.reduce((total, run) => total + run.slice(1)
  .reduce((n, p, i) => n + Math.hypot(p.x-run[i].x, p.z-run[i].z), 0), 0);

describe('versioned wall-ring gate traversal', () => {
  it('refuses an unknown runtime policy rather than changing retained geometry', () => {
    expect(() => wallGateRuns(square,[east],'future-version' as WallRunPolicy))
      .toThrow('Unsupported wall-run source policy');
  });
  it('joins the arbitrary starting corner and leaves only the intended gate', () => {
    const runs = wallGateRuns(square, [east], 'closed-seam-v2');
    expect(runs).toHaveLength(1);
    expect(runs[0][0]).toEqual({x:40,z:25});
    expect(runs[0].at(-1)).toEqual({x:40,z:15});
    expect(length(runs)).toBe(150);
    expect(runs[0]).toContainEqual({x:0,z:0});
    expect(runs[0]).toContainEqual({x:0,z:1});
  });

  it('retains the original extra seam when explicitly reproducing legacy geometry', () => {
    const runs = wallGateRuns(square, [east], 'legacy-v1');
    expect(runs).toHaveLength(2);
    expect(runs.map(run => [run[0],run.at(-1)])).toEqual([
      [{x:0,z:0},{x:40,z:15}], [{x:40,z:25},{x:0,z:1}],
    ]);
    expect(length(runs)).toBe(149);
  });

  it('does not depend on which corner starts the polygon or its winding', () => {
    for (const ring of [square, [...square].reverse()]) {
      for (let offset=0; offset<ring.length; offset++) {
        const rotated = [...ring.slice(offset), ...ring.slice(0,offset)];
        const runs = wallGateRuns(rotated,[east],'closed-seam-v2');
        expect(runs).toHaveLength(1);
        expect(length(runs)).toBe(150);
      }
    }
  });

  it('keeps a gate on the original corner open without inventing another gap', () => {
    const runs = wallGateRuns(square,[{x:0,z:0,gapHalfM:4}],'closed-seam-v2');
    expect(runs).toHaveLength(1);
    expect(runs[0][0]).toEqual({x:5,z:0});
    expect(runs[0].at(-1)).toEqual({x:0,z:5});
    expect(length(runs)).toBe(150);
  });

  it('preserves separate road, water and bailey openings, including overlaps', () => {
    const gates = [east,{x:0,z:20,gapHalfM:4},{x:20,z:40,gapHalfM:4}];
    const runs = wallGateRuns(square,gates,'closed-seam-v2');
    expect(runs).toHaveLength(3);
    expect(length(runs)).toBe(130);
    for (const p of runs.flat()) for (const gate of gates) {
      expect(Math.hypot(p.x-gate.x,p.z-gate.z)).toBeGreaterThan(gate.gapHalfM);
    }
    expect(wallGateRuns(square,[east,east],'closed-seam-v2')).toEqual(
      wallGateRuns(square,[east],'closed-seam-v2'));
  });

  it('preserves closed ungated rings and rings missed by all gate footprints', () => {
    for (const policy of ['legacy-v1','closed-seam-v2'] as const) {
      expect(wallGateRuns(square,[],policy)).toEqual([[...square,square[0]]]);
      expect(wallGateRuns(square,[{x:100,z:100,gapHalfM:4}],policy))
        .toEqual([[...square,square[0]]]);
    }
  });

  it('handles complete gate coverage and leaves source inputs untouched', () => {
    const ring = structuredClone(square), gates = [east];
    const before = structuredClone({ring,gates});
    wallGateRuns(ring,gates,'closed-seam-v2');
    expect({ring,gates}).toEqual(before);
    expect(wallGateRuns(square,[{x:20,z:20,gapHalfM:100}],'closed-seam-v2')).toEqual([]);
    expect(wallGateRuns(square.slice(0,2),[east],'closed-seam-v2')).toEqual([square.slice(0,2)]);
  });
});
