/**
 * @file rockGeometry.ts — owned, seeded procedural rock/boulder geometry.
 *
 * Replaces GroundProps' jittered-icosahedron blobs (world-props plan-map:
 * owned rock/prop generators, slice 1). No new dependencies: a plain
 * icosahedron displaced by our own seeded 3D value noise
 * (proceduralNoise.ts), plus 1–2 "scrape" planes that flatten random facets so
 * the rock reads angular instead of potato-round. Output is NON-indexed with
 * recomputed normals → true flat-shaded facets.
 *
 * Deterministic: same seed → byte-identical position/normal buffers
 * (unit-tested in __tests__/rockGeometry.test.ts).
 */
import { fbm3, makeRng } from './proceduralNoise';
import {
  computeFlatNormals, expandIndexed, icosahedronGeometry, type PlainGeometry,
} from './plainGeometry';

export interface RockOptions {
  /** Base radius in meters (default 0.5 — GroundProps scales per size class). */
  radius?: number;
  /** Icosphere subdivision (1–2; default 2). */
  detail?: number;
}

/**
 * Build one seeded rock. Pipeline:
 *  1. Icosahedron(radius, detail) — indexed, shared vertices, so noise
 *     displacement keeps the surface watertight.
 *  2. Displace each vertex radially by 2–3 octaves of seeded value noise
 *     (low-frequency lumps + mid-frequency crags), with a mild per-axis
 *     squash so no rock is a sphere.
 *  3. Scrape: 1–2 random planes; vertices beyond the plane get projected back
 *     onto it → flat facets (fresh-fracture look).
 *  4. Expand to non-indexed + flat normals → hard-edged flat facets.
 */
export function createRockGeometry(seed: number, opts: RockOptions = {}): PlainGeometry {
  const radius = opts.radius ?? 0.5;
  const detail = Math.max(1, Math.min(2, opts.detail ?? 2));
  const rng = makeRng(seed);

  const geo = icosahedronGeometry(radius, detail);
  const pos = [...geo.positions];

  // Per-rock shape parameters (all seed-derived).
  const noiseSeed = Math.floor(rng() * 0xffffff);
  const freq = 1.6 + rng() * 1.2; // base noise frequency (relative to radius)
  const amp = radius * (0.28 + rng() * 0.14); // displacement amplitude
  const squash: [number, number, number] = [
    0.85 + rng() * 0.4,
    0.6 + rng() * 0.35, // rocks sit lower than they are wide
    0.85 + rng() * 0.4,
  ];

  for (let i = 0; i < pos.length; i += 3) {
    const len = Math.hypot(pos[i], pos[i + 1], pos[i + 2]) || 1;
    const dx = pos[i] / len, dy = pos[i + 1] / len, dz = pos[i + 2] / len;
    const n = fbm3(noiseSeed, dx * freq + 7.3, dy * freq + 3.1, dz * freq + 11.7, 3);
    const r = radius + n * amp;
    pos[i] = dx * r * squash[0];
    pos[i + 1] = dy * r * squash[1];
    pos[i + 2] = dz * r * squash[2];
  }

  // Scrape planes: flatten everything beyond a random plane through the rock.
  const scrapes = 1 + (rng() < 0.55 ? 1 : 0);
  for (let s = 0; s < scrapes; s++) {
    let nx = rng() * 2 - 1, ny = rng() * 2 - 1, nz = rng() * 2 - 1;
    if (nx * nx + ny * ny + nz * nz < 1e-6) { nx = 0; ny = 1; nz = 0; }
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const planeD = radius * (0.45 + rng() * 0.3); // distance of plane from center
    for (let i = 0; i < pos.length; i += 3) {
      const d = pos[i] * nx + pos[i + 1] * ny + pos[i + 2] * nz;
      if (d > planeD) {
        const push = planeD - d;
        pos[i] += nx * push;
        pos[i + 1] += ny * push;
        pos[i + 2] += nz * push;
      }
    }
  }

  const soup = expandIndexed({ positions: pos, normals: geo.normals, indices: geo.indices }).positions;
  return { positions: soup, normals: computeFlatNormals(soup) };
}
