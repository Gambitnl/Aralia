// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 17:21:30
 * Dependents: components/World3D/WorldDeveloperTools.tsx, components/World3D/water/riverLiveClient.ts, systems/world3d/river/riverLive.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { RiverSolverGrid } from './riverSolver';

export type WaterBrush = { x: number; z: number } & (
  | { kind: 'add'; shape: 'circle' | 'square' | 'strip'; radius: number; volume: number }
  | { kind: 'level'; delta: number }
);
export interface WaterChange { cells: number; volume: number; depth: number; nearEdge?: boolean }

interface Field {
  grid: RiverSolverGrid;
  h: Float64Array;
  bed: Float64Array;
  canDepositWater(c: number): boolean;
}

// Work on a copy. Invalid or partially off-grid stamps must leave the entire
// field unchanged. The live world's uniform spacing can grow during a flood.
export function planWaterBrush(field: Field, edit: WaterBrush) {
  const { grid: { nx, nz, dx, x0, z0, xEdges }, h } = field;
  const x = edit.x - x0, z = edit.z - z0;
  if (xEdges || !(x >= 0 && x < nx*dx && z >= 0 && z < nz*dx))
    throw Error('Outside the live river grid. Move closer to the player.');
  const center = Math.floor(z/dx)*nx + Math.floor(x/dx);
  const cells: number[] = [];
  if (edit.kind === 'level') {
    if (!(Math.abs(edit.delta) <= 3) || !edit.delta) throw Error('Drag up or down by up to 3 m.');
    // Four-way connectivity prevents a diagonal touch across a bank from
    // draining a second pond. Ignore traces left behind by a receding wave.
    const seen = new Uint8Array(h.length);
    const visit = (c: number) => {
      if (!seen[c] && h[c] > .01 && field.canDepositWater(c)) {
        seen[c] = 1;
        cells.push(c);
      }
    };
    visit(center);
    if (!cells.length) throw Error('Grab the wet part of the river or pool.');
    for (let k=0; k<cells.length; k++) {
      const c = cells[k];
      if (c%nx) visit(c-1);
      if (c%nx < nx-1) visit(c+1);
      if (c>=nx) visit(c-nx);
      if (c+nx<h.length) visit(c+nx);
    }
  } else {
    const r = edit.radius, rz = edit.shape === 'strip' ? r/4 : r;
    if (!(r >= 1 && r <= 20 && edit.volume > 0 && edit.volume <= 2000)
      || !['circle','square','strip'].includes(edit.shape)) throw Error('Invalid water brush.');
    if (x-r<0 || z-rz<0 || x+r>nx*dx || z+rz>nz*dx) throw Error('Move the whole brush inside the live grid.');
    for (let j=Math.floor((z-rz)/dx); j<Math.ceil((z+rz)/dx); j++) {
      for (let i=Math.floor((x-r)/dx); i<Math.ceil((x+r)/dx); i++) {
        const a = (i+.5)*dx-x, b = (j+.5)*dx-z;
        if (edit.shape === 'circle' ? a*a+b*b>r*r : Math.abs(a)>r || Math.abs(b)>rz) continue;
        if (!field.canDepositWater(j*nx+i)) throw Error('This stamp crosses a closed cell.');
        cells.push(j*nx+i);
      }
    }
  }
  // A narrow strip can fall between coarse cell centres. Its volume
  // still belongs to the clicked cell, subject to the same depth limit.
  if (!cells.length && field.canDepositWater(center)) cells.push(center);
  if (!cells.length) throw Error('This stamp crosses a closed cell.');
  const delta = edit.kind==='level' ? edit.delta : edit.volume/(cells.length*dx*dx);
  if (delta>3) throw Error('Over 3 m deep. Widen the brush or use less water.');
  const depth = h.slice();
  let volume = 0;
  for (const c of cells) {
    depth[c] = Math.max(0, h[c]+delta);
    volume += (depth[c]-h[c])*dx*dx;
  }
  const change: WaterChange = { volume, cells: cells.length, depth: depth[center] };
  if (volume > 0 && cells.some(c => Math.min(c%nx, nx-1-c%nx, Math.floor(c/nx), nz-1-Math.floor(c/nx))*dx < 12))
    change.nearEdge = true;
  return { depth, change };
}
