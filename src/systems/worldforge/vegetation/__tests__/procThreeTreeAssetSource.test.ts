import { afterAll, describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { TREE_BIOME_KEYS } from '../treeEnvironment';
import { GROWN_VARIANTS_PER_BIOME } from '../grownTreeVariants';
import { buildGrownTreeBatches } from '../treeBatching';
import {
  PROC_BIOME_TREES,
  PROC_BUSH_SPECIES,
  PROC_PREVIEW_CATALOG,
  PROC_UNDERSTORY_POOLS,
  resolveProcBushSpec,
  resolveProcTreeSpec,
  resolveProcUnderstorySpec,
  type ProcSpeciesSpec,
} from '../procThreeTreeCatalog';
import {
  buildOrGetProcAsset,
  clearProcVegetationCache,
  getProcTreeAsset,
  procTreeHeightM,
} from '../procThreeTreeAssetSource';

function assertFiniteAttr(geo: THREE.BufferGeometry, name: string): void {
  const attr = geo.getAttribute(name);
  expect(attr, `attribute ${name} should exist`).toBeDefined();
  const arr = attr.array;
  let badIndex = -1;
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) {
      badIndex = i;
      break;
    }
  }
  expect(badIndex, `${name} had non-finite value at ${badIndex}`).toBe(-1);
}

describe('procThreeTreeCatalog & procThreeTreeAssetSource', () => {
  afterAll(() => {
    clearProcVegetationCache();
  });

  it('maps every TREE_BIOME_KEYS entry to 4 distinct tree species and rejects treeless biomes', () => {
    for (const biome of TREE_BIOME_KEYS) {
      const names = new Set<string>();
      for (let v = 0; v < GROWN_VARIANTS_PER_BIOME; v++) {
        const spec = resolveProcTreeSpec(biome, v);
        names.add(spec.species);
      }
      expect(names.size, `biome "${biome}" should have 4 distinct species`).toBe(4);
    }

    for (const treeless of ['Marine', 'Glacier', 'ocean', 'water']) {
      expect(() => resolveProcTreeSpec(treeless, 0)).toThrow();
    }
  });

  it('resolves diverse bush specs by biome or scatter palette color', () => {
    const temperate = new Set([0, 0.4, 0.8].map((m) => resolveProcBushSpec('forest', 0.2, 0.4, 0.2, m).species));
    expect(temperate.size).toBeGreaterThanOrEqual(2);

    const desert = new Set([0, 0.4, 0.8].map((m) => resolveProcBushSpec(undefined, 0.55, 0.50, 0.22, m).species));
    expect(desert.size).toBeGreaterThanOrEqual(2);
  });

  it('builds normalized unit-frame geometry, uv1, and PBR maps for every catalog species', { timeout: 60000 }, () => {
    const uniqueSpecs = new Map<string, ProcSpeciesSpec>();
    const add = (spec: ProcSpeciesSpec) => {
      const k = `${spec.species}|${spec.habit ?? 'natural'}|${spec.seed}|${spec.lodFactor}`;
      if (!uniqueSpecs.has(k)) uniqueSpecs.set(k, spec);
    };

    for (const list of Object.values(PROC_BIOME_TREES)) list.forEach(add);
    Object.values(PROC_BUSH_SPECIES).forEach(add);
    for (const list of Object.values(PROC_UNDERSTORY_POOLS)) list.forEach(add);
    PROC_PREVIEW_CATALOG.forEach(add);

    for (const spec of uniqueSpecs.values()) {
      const asset = buildOrGetProcAsset(spec, 128);
      expect(asset.triangles).toBeGreaterThan(0);
      expect(asset.triangles).toBeLessThanOrEqual(12000);
      expect(asset.measuredHeightM).toBeGreaterThan(0.02);
      expect(asset.worldHeightM).toBeGreaterThan(0.1);
      expect(asset.wood !== null || asset.foliage !== null).toBe(true);

      let minY = Infinity;
      let maxY = -Infinity;
      for (const part of [asset.wood, asset.foliage]) {
        if (!part) continue;
        assertFiniteAttr(part, 'position');
        assertFiniteAttr(part, 'normal');
        assertFiniteAttr(part, 'uv');
        assertFiniteAttr(part, 'uv1');
        assertFiniteAttr(part, 'color');
        part.computeBoundingBox();
        minY = Math.min(minY, part.boundingBox!.min.y);
        maxY = Math.max(maxY, part.boundingBox!.max.y);
      }
      expect(minY).toBeCloseTo(0, 3);
      expect(maxY).toBeCloseTo(1, 3);

      if (asset.wood) {
        expect(asset.barkMaps).not.toBeNull();
        expect(asset.barkMaps!.albedo.image.width).toBeGreaterThan(0);
        expect(asset.barkMaps!.normal.image.width).toBeGreaterThan(0);
        expect(asset.barkMaps!.orm.image.width).toBeGreaterThan(0);
      }
      if (asset.foliage) {
        expect(asset.leafMaps).not.toBeNull();
        expect(asset.leafMaps!.albedo.image.width).toBeGreaterThan(0);
        expect(asset.leafMaps!.normal.image.width).toBeGreaterThan(0);
        expect(asset.leafMaps!.orm.image.width).toBeGreaterThan(0);
      }
    }
  });

  it('produces deterministic geometry across cache clears and resolves understory pools', () => {
    clearProcVegetationCache();
    const first = getProcTreeAsset('Taiga', 0);
    const firstPos = new Float32Array(first.wood!.getAttribute('position').array as Float32Array);
    const firstIdx = new Uint16Array(first.wood!.index!.array as Uint16Array);

    clearProcVegetationCache();
    const second = getProcTreeAsset('Taiga', 0);
    const secondPos = second.wood!.getAttribute('position').array as Float32Array;
    const secondIdx = second.wood!.index!.array as Uint16Array;

    expect(Array.from(secondPos)).toEqual(Array.from(firstPos));
    expect(Array.from(secondIdx)).toEqual(Array.from(firstIdx));

    expect(resolveProcUnderstorySpec('fern', 0).category).toBe('fern');
    expect(resolveProcUnderstorySpec('fern', 4).category).toBe('wildflower');
    expect(resolveProcUnderstorySpec('fern', 8).category).toBe('forestFloor');
    expect(resolveProcUnderstorySpec('sapling', 0).habit).toBe('sapling');
    expect(resolveProcUnderstorySpec('log', 0).category).toBe('forestFloor');
  });

  it('supports custom heightResolver in buildGrownTreeBatches', () => {
    const batches = buildGrownTreeBatches(
      [
        {
          scatter: {
            positions: new Float32Array([1, 0, 1, 5, 0, 5]),
            scales: new Float32Array([1, 1]),
            rotations: new Float32Array([0, 1]),
            biomeCodes: new Uint8Array([0, 0]),
            biomeTable: ['Taiga'],
            cacheKey: 'taiga-test',
          },
          offset: [0, 0, 0],
          castShadow: false,
        },
      ],
      procTreeHeightM,
    );

    expect(batches.length).toBeGreaterThan(0);
    for (const b of batches) {
      const expectedH = procTreeHeightM(b.biome, b.variant);
      for (const s of b.scale) {
        expect(s).toBeCloseTo(expectedH, 4);
      }
    }
  });
});
