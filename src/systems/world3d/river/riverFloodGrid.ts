// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 18:28:44
 * Dependents: components/World3D/water/riverWorldSite.ts, systems/world3d/river/riverWorker.ts, systems/world3d/river/riverWorldBed.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { RiverWorldCarry } from './riverWorldBed';

type Grid = RiverWorldCarry['grid'];

// Keep the fine town until a wave needs the surrounding terrain. The final
// pass spends the same cell budget mostly across the floodplain. Extending
// the inlet indefinitely would just sample the loaded world's clamped rim.
export function nextFloodGrid(g: Grid): Grid | null {
  if (g.dx >= 2) return null;
  const nx = g.dx === 1 ? 420 : g.nx;
  const nz = g.dx === 1 ? 448 : g.nz;
  const dx = g.dx * 2;
  const padX = (nx - g.nx / 2) / 2;
  const padZ = (nz - g.nz / 2) / 2;
  if (![padX, padZ].every(n => Number.isInteger(n) && n >= 0)) throw Error('Unaligned river expansion');
  return { x0: g.x0 - padX * dx, z0: g.z0 - padZ * dx, dx, nx, nz };
}

// Use the undisturbed channel as the reference at the inlet and outlet.
// A river normally crosses those edges. A pulse higher than that reference
// or a newly wet bank needs more space, even with no camera/player motion.
export function floodWatch(g: Grid, initial: Float64Array, channel?: { offset: Float32Array; halfWidth: number; depth: number }) {
  const { nx, nz, dx } = g;
  const cells: number[] = [];
  const margin = Math.ceil(12 / dx);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const d = Math.min(i, nx - 1 - i, j, nz - 1 - j);
      if (d <= margin) cells.push(j * nx + i);
    }
  }
  // The inlet jets and the wet perimeter settle after cold start. Treat
  // those as ordinary channel flow, without suppressing a dry-bank breach.
  const limit = Float32Array.from(cells, c => {
    if (channel && Math.abs(channel.offset[c]) < channel.halfWidth + 4)
      return Math.max(initial[c] + .5, 2 * channel.depth);
    return initial[c] + (initial[c] > .01 ? .25 : .04);
  });
  return (depth: Float64Array) => cells.some((c, i) => depth[c] > limit[i]);
}

/** Compare the inventory before either worker takes another step. The new
 * part of an existing river contributes its own initial channel volume. */
export function floodBalance(old: RiverWorldCarry, grid: Grid, depth: Float64Array) {
  const x = (old.grid.x0 - grid.x0) / grid.dx;
  const z = (old.grid.z0 - grid.z0) / grid.dx;
  let carried = 0, admitted = 0;
  for (let j = 0; j < grid.nz; j++) for (let i = 0; i < grid.nx; i++) {
    const volume = depth[j * grid.nx + i] * grid.dx ** 2;
    if (i >= x && i < x + old.grid.nx/2 && j >= z && j < z + old.grid.nz/2) carried += volume;
    else admitted += volume;
  }
  const before = old.h.reduce((sum,h) => sum + h, 0) * old.grid.dx ** 2;
  if (!Number.isFinite(carried + admitted) || Math.abs(carried - before) > Math.max(1e-6, before * 1e-9))
    throw Error('The receiving river rejected part of the flood.');
  return { before, carried, admitted };
}

// A growing flood retains its frame. Each group of four old columns of
// water owns precisely one new cell. Sum the conserved quantities before
// deriving velocity. This also overwrites cold channel water in dry holes.
export function carryFlood(
  old: RiverWorldCarry, grid: Grid, bed: ArrayLike<number>,
  out: { h: Float64Array; u: Float64Array; v: Float64Array },
): number {
  const { nx, nz, dx, x0, z0 } = old.grid;
  const i0 = (x0 - grid.x0) / grid.dx;
  const j0 = (z0 - grid.z0) / grid.dx;
  if (grid.dx !== dx * 2 || nx % 2 || nz % 2 || !Number.isInteger(i0) || !Number.isInteger(j0)
    || i0 < 0 || j0 < 0 || i0 + nx / 2 > grid.nx || j0 + nz / 2 > grid.nz)
    throw Error('The receiving grid must contain the entire flood.');
  const sum = (a: Float32Array, c: number) => a[c] + a[c+1] + a[c+nx] + a[c+nx+1];
  for (let j = 0; j < nz; j += 2) {
    for (let i = 0; i < nx; i += 2) {
      const c = j * nx + i;
      const k = (j0 + j/2) * grid.nx + i0 + i/2;
      const h = sum(old.h, c);
      if (h > 0 && !Number.isFinite(bed[k])) throw Error('Missing ground under transferred water.');
      out.h[k] = h / 4;
      out.u[k] = h > 0 ? sum(old.hu, c) / h : 0;
      out.v[k] = h > 0 ? sum(old.hv, c) / h : 0;
    }
  }
  return nx * nz / 4;
}
