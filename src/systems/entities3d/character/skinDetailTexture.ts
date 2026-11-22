// ============================================================================
// Procedural skin detail texture for Engine #6.
//
// The body is a single vertex-colored SkinnedMesh; flat per-vertex albedo reads
// as smooth plastic up close. This module generates ONE shared 256x256
// DataTexture of subtle value noise — soft mottling plus fine pore grain —
// used as both `map` (albedo modulation, ~ +/-7%) and `roughnessMap`
// (micro-variation). DataTexture keeps it DOM-free so vitest/node builds work.
// ============================================================================

import * as THREE from 'three';

const TEX_SIZE = 256;

// Deterministic hash -> [0,1). Same stream every build, no Math.random.
function hash2(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Bilinear value noise on a `cell`-spaced grid over [0,size). */
function valueNoise(u: number, v: number, cells: number, seed: number): number {
  const x = u * cells;
  const y = v * cells;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const i00 = hash2(x0 % cells, y0 % cells, seed);
  const i10 = hash2((x0 + 1) % cells, y0 % cells, seed);
  const i01 = hash2(x0 % cells, (y0 + 1) % cells, seed);
  const i11 = hash2((x0 + 1) % cells, (y0 + 1) % cells, seed);
  return (
    i00 * (1 - fx) * (1 - fy) +
    i10 * fx * (1 - fy) +
    i01 * (1 - fx) * fy +
    i11 * fx * fy
  );
}

let cached: { albedo: THREE.DataTexture; roughness: THREE.DataTexture } | null = null;

/**
 * Returns the shared skin detail textures. `albedo` is a mid-gray modulation
 * map (mean ~0.95) and `roughness` a near-white variation map so both can be
 * reused by every character regardless of skin tone.
 */
export function getSkinDetailTextures(): {
  albedo: THREE.DataTexture;
  roughness: THREE.DataTexture;
} {
  if (cached) return cached;

  const albedoData = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  const roughData = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);

  for (let y = 0; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x / TEX_SIZE;
      const v = y / TEX_SIZE;
      const i = (y * TEX_SIZE + x) * 4;

      // Three octaves: broad mottling, medium patches, fine grain.
      const mottle =
        valueNoise(u, v, 5, 11) * 0.55 +
        valueNoise(u, v, 13, 23) * 0.30 +
        valueNoise(u, v, 31, 37) * 0.15;
      // Fine pore speckle, uncorrelated with the mottle.
      const grain = hash2(x, y, 53);
      // Albedo modulation centered on ~0.95, range roughly 0.86..1.04.
      const a = 0.95 + (mottle - 0.5) * 0.14 + (grain - 0.5) * 0.05;
      const av = Math.max(0, Math.min(255, Math.round(a * 255)));
      albedoData[i] = av;
      albedoData[i + 1] = av;
      albedoData[i + 2] = av;
      albedoData[i + 3] = 255;

      // Roughness variation centered ~1.0 (material.roughness is the base).
      const r = 1.0 + (mottle - 0.5) * 0.16 + (grain - 0.5) * 0.08;
      const rv = Math.max(0, Math.min(255, Math.round(r * 255)));
      roughData[i] = rv;
      roughData[i + 1] = rv;
      roughData[i + 2] = rv;
      roughData[i + 3] = 255;
    }
  }

  const albedo = new THREE.DataTexture(albedoData, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat);
  albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
  albedo.magFilter = THREE.LinearFilter;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.generateMipmaps = true;
  albedo.needsUpdate = true;

  const roughness = new THREE.DataTexture(roughData, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat);
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.magFilter = THREE.LinearFilter;
  roughness.minFilter = THREE.LinearMipmapLinearFilter;
  roughness.generateMipmaps = true;
  roughness.needsUpdate = true;

  cached = { albedo, roughness };
  return cached;
}

let cachedFur: { albedo: THREE.DataTexture; roughness: THREE.DataTexture } | null = null;

/**
 * Fur-flow detail textures for muzzled beast races: anisotropic value noise
 * stretched along V (the body-length axis of the loft UVs) reads as guard-hair
 * streaks over a soft underfur mottle. Same mid-gray/near-white convention as
 * the skin set so it can replace `map`/`roughnessMap` wholesale.
 */
export function getFurDetailTextures(): {
  albedo: THREE.DataTexture;
  roughness: THREE.DataTexture;
} {
  if (cachedFur) return cachedFur;

  const albedoData = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  const roughData = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);

  for (let y = 0; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x / TEX_SIZE;
      const v = y / TEX_SIZE;
      const i = (y * TEX_SIZE + x) * 4;

      // Guard-hair streaks: high frequency along V, low across U.
      const streak =
        valueNoise(u * 5, v * 26, 7, 71) * 0.6 +
        valueNoise(u * 11, v * 60, 13, 83) * 0.4;
      // Soft underfur patches + fine grain.
      const underfur =
        valueNoise(u, v, 4, 97) * 0.6 + valueNoise(u, v, 12, 101) * 0.4;
      const grain = hash2(x, y, 113);

      const a = 0.95 + (streak - 0.5) * 0.13 + (underfur - 0.5) * 0.09 + (grain - 0.5) * 0.05;
      const av = Math.max(0, Math.min(255, Math.round(a * 255)));
      albedoData[i] = av;
      albedoData[i + 1] = av;
      albedoData[i + 2] = av;
      albedoData[i + 3] = 255;

      // Fur is rougher and more varied than skin.
      const r = 1.0 + (streak - 0.5) * 0.22 + (underfur - 0.5) * 0.14 + (grain - 0.5) * 0.1;
      const rv = Math.max(0, Math.min(255, Math.round(r * 255)));
      roughData[i] = rv;
      roughData[i + 1] = rv;
      roughData[i + 2] = rv;
      roughData[i + 3] = 255;
    }
  }

  const albedo = new THREE.DataTexture(albedoData, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat);
  albedo.wrapS = albedo.wrapT = THREE.RepeatWrapping;
  albedo.magFilter = THREE.LinearFilter;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.generateMipmaps = true;
  albedo.needsUpdate = true;

  const roughness = new THREE.DataTexture(roughData, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat);
  roughness.wrapS = roughness.wrapT = THREE.RepeatWrapping;
  roughness.magFilter = THREE.LinearFilter;
  roughness.minFilter = THREE.LinearMipmapLinearFilter;
  roughness.generateMipmaps = true;
  roughness.needsUpdate = true;

  cachedFur = { albedo, roughness };
  return cachedFur;
}

/**
 * Low-frequency skin mottling in roughly [-1, 1]. `u`/`v` are texture-space
 * coordinates (any scale); `seed` decorrelates characters.
 */
export function skinBlotch(u: number, v: number, seed: number): number {
  return (valueNoise(u, v, 6, seed) - 0.5) * 2;
}

/**
 * Sparse freckle field in [0, 1]. `u`/`v` are expected in [0, 1]; ~22% of the
 * quantized cells carry a soft dot that fades toward cell edges.
 */
export function skinFreckle(u: number, v: number, seed: number): number {
  const gu = u * 22;
  const gv = v * 22;
  const cu = Math.floor(gu);
  const cv = Math.floor(gv);
  const h = hash2(cu, cv, seed);
  if (h < 0.78) return 0;
  const d = Math.hypot(gu - cu - 0.5, gv - cv - 0.5);
  return Math.max(0, 1 - d / 0.42) * ((h - 0.78) / 0.22);
}
