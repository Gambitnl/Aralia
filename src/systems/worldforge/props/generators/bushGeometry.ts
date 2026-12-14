// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 21/07/2026, 14:21:02
 * Dependents: components/World3D/GroundProps.tsx, components/World3D/WebGPUProbeScene.tsx
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * @file bushGeometry.ts — owned, seeded bush/shrub geometry.
 *
 * Replaces the single icosphere blob in GroundProps (world-props slice 1):
 * 2–3 overlapping low-detail icospheres, each displaced by seeded value noise
 * so the canopy reads as a lumpy foliage clump rather than a geometric ball.
 * Lobes are offset around the base and squashed vertically. Non-indexed +
 * recomputed normals for the flat-shaded look of the streamed world.
 *
 * Deterministic from the seed.
 */
import { fbm3, makeRng } from './proceduralNoise';
import {
  computeFlatNormals, expandIndexed, icosahedronGeometry, type PlainGeometry, type Vec3,
} from './plainGeometry';

export interface BushOptions {
  /** Overall canopy radius in meters (default 0.55, matching the old prop). */
  radius?: number;
}

function makeLobe(
  noiseSeed: number,
  radius: number,
  offset: Vec3,
  squashY: number,
): number[] {
  const geo = icosahedronGeometry(radius, 1);
  const pos = [...geo.positions];
  for (let i = 0; i < pos.length; i += 3) {
    const len = Math.hypot(pos[i], pos[i + 1], pos[i + 2]) || 1;
    const dx = pos[i] / len, dy = pos[i + 1] / len, dz = pos[i + 2] / len;
    const n = fbm3(noiseSeed, dx * 2.3 + 5.1, dy * 2.3 + 9.7, dz * 2.3 + 2.9, 2);
    const r = radius * (1 + n * 0.32);
    pos[i] = dx * r + offset[0];
    pos[i + 1] = dy * r * squashY + offset[1];
    pos[i + 2] = dz * r + offset[2];
  }
  return expandIndexed({ positions: pos, normals: geo.normals, indices: geo.indices }).positions;
}

export function createBushGeometry(seed: number, opts: BushOptions = {}): PlainGeometry {
  const radius = opts.radius ?? 0.55;
  const rng = makeRng(seed ^ 0xb0511);
  const lobes = 2 + (rng() < 0.6 ? 1 : 0);

  const parts: number[][] = [];
  for (let l = 0; l < lobes; l++) {
    const noiseSeed = Math.floor(rng() * 0xffffff);
    const lobeR = radius * (l === 0 ? 1 : 0.55 + rng() * 0.3);
    const ang = rng() * Math.PI * 2;
    const dist = l === 0 ? 0 : radius * (0.45 + rng() * 0.35);
    const offset: Vec3 = [
      Math.cos(ang) * dist,
      lobeR * 0.15 + rng() * radius * 0.15,
      Math.sin(ang) * dist,
    ];
    parts.push(makeLobe(noiseSeed, lobeR, offset, 0.75 + rng() * 0.2));
  }

  let total = 0;
  for (const p of parts) total += p.length;
  const merged: number[] = new Array(total);
  let at = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) merged[at + i] = p[i];
    at += p.length;
  }
  return { positions: merged, normals: computeFlatNormals(merged) };
}
