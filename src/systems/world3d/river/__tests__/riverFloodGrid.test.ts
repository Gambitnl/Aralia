import { describe, expect, it } from 'vitest';
import { RIVER_GRID } from '../riverReach';
import { RiverFlowSolver } from '../riverSolver';
import { carryRiverWater, type RiverWorldCarry } from '../riverWorldBed';
import { floodBalance, floodWatch, nextFloodGrid } from '../riverFloodGrid';

const frame = { x: 470, z: 310, yaw: 1.14, datum: -1 };
function field(grid = RIVER_GRID): RiverWorldCarry {
  const values = () => new Float32Array(grid.nx * grid.nz);
  return { frame, grid, h: values(), hu: values(), hv: values(), bed: values() };
}

describe('live river expansion', () => {
  it('distinguishes steady flow from a passing surge and newly inundated banks', () => {
    const { nx, nz } = RIVER_GRID;
    const h = new Float64Array(nx*nz);
    const outlet = nx*(nz/2)-1;
    h[outlet] = .7;
    const watch = floodWatch(RIVER_GRID, h);
    expect(watch(h)).toBe(false);
    h[outlet] += .5;
    expect(watch(h)).toBe(true);
    h[outlet] = .7;
    h[nx*10+350] = .1;
    expect(watch(h)).toBe(true);
  });

  it('ignores normal wetting of previously dry inlet cells', () => {
    const h = new Float64Array(RIVER_GRID.nx * RIVER_GRID.nz);
    const watch = floodWatch(RIVER_GRID, h, {offset:new Float32Array(h.length), halfWidth:10, depth:.7});
    h[0]=.9;
    expect(watch(h)).toBe(false);
    h[0]=2;
    expect(watch(h)).toBe(true);
  });

  it('preserves both horizontal momenta and dry patches while admitting new channel water', () => {
    const a = field();
    const g = nextFloodGrid(a.grid)!;
    const c = g.nx*g.nz/4 + g.nx/4;
    const n = g.nx*g.nz;
    const out = { h: new Float64Array(n).fill(1), u: new Float64Array(n), v: new Float64Array(n) };
    a.h[0]=1; a.h[1]=3; a.hu[0]=2; a.hu[1]=6; a.hv[1]=-3;
    const bed = new Float64Array(n).fill(2);
    expect(carryRiverWater(a, frame, g, bed, out)).toBe(49000);
    expect([out.h[c], out.u[c], out.v[c]]).toEqual([1, 2, -.75]);
    expect(out.h[c+1]).toBe(0);
    expect(out.h[0]).toBe(1);
    expect(floodBalance(a,g,out.h)).toEqual({before:1,carried:1,admitted:n-49000});
    out.h[c]=0;
    expect(()=>floodBalance(a,g,out.h)).toThrow(/rejected/);
    expect(()=>carryRiverWater(a, {...frame,yaw:0}, g, bed, out)).toThrow(/frame/);
    expect(()=>carryRiverWater(a, frame, {...g,x0:g.x0+.5}, bed, out)).toThrow(/entire/);
  });

  it('carries a 147,000 cubic metre flood through both expansions and across the former edge', () => {
    let a = field();
    a.h.fill(3);
    for (const dx of [1,2]) {
      const g = nextFloodGrid(a.grid)!;
      expect(g.dx).toBe(dx);
      const n = g.nx*g.nz;
      const out = { h: new Float64Array(n), u: new Float64Array(n), v: new Float64Array(n) };
      const bed = new Float64Array(n);
      // One high bank at the old north edge, open floodplain on the other side.
      const north = (a.grid.z0-g.z0)/dx;
      const south = g.nz-north;
      bed.fill(10, (north-1)*g.nx, north*g.nx);
      carryRiverWater(a,frame,g,bed,out);
      const solver = new RiverFlowSolver({
        grid:g, bed, manning:new Float32Array(n).fill(.04), dischargeM3S:0,
        inflow:[], inflowDir:[1,0], inflowSpeedMS:0, outflowEdge:'east',
      }, new Float64Array(n).fill(100));
      solver.setState(out.h,out.u,out.v);
      expect(solver.volume()).toBeCloseTo(147000,5);
      if (dx===1) {
        solver.refreshWaveSpeed();
        for (let i=0;i<12;i++) solver.step();
        expect(solver.h[south*g.nx+g.nx/2]).toBeGreaterThan(.1);
        expect(solver.h[(north-1)*g.nx+g.nx/2]).toBe(0);
        expect(solver.h[g.nx*g.nz/2+3*g.nx/4]).toBeGreaterThan(.1);
        expect(solver.volume()).toBeCloseTo(147000,4);
      }
      a = field(g);
      a.h.set(out.h);
    }
    expect(nextFloodGrid(a.grid)).toBeNull();
  });
});
