import { describe, expect, it } from 'vitest';
import {
  buildSiteChunkExteriorBatch,
  canBatchExteriorSite,
  prepareChunkSiteExteriors,
  type World3DSite,
} from '../siteChunkBatch';

function makeBlueprintSite(id: string, overrides: Partial<World3DSite> = {}): World3DSite {
  return {
    id,
    kind: 'town',
    role: 'house',
    localX: 10,
    localZ: 20,
    surfaceY: 3,
    radius: 6,
    boxWidth: 8,
    boxDepth: 6,
    boxHeight: 4,
    rotationY: Math.PI / 4,
    doorZSign: -1,
    colorHex: '#b09a72',
    parts: [
      {
        tag: 'exterior',
        baseY: 0,
        h: 3.5,
        w: 8,
        d: 0.3,
        x: 0,
        z: -2.85,
        colorHex: '#d4c8b4',
      },
      {
        tag: 'facade',
        lightRole: 'window',
        baseY: 1,
        h: 1,
        w: 1,
        d: 0.35,
        x: 1,
        z: -2.85,
        colorHex: '#2f3a4d',
      },
      {
        tag: 'motif',
        baseY: 3.4,
        h: 0.2,
        w: 8.2,
        d: 0.4,
        x: 0,
        z: -2.9,
        colorHex: '#5c4938',
      },
    ],
    solvedRoof: {
      positions: new Float32Array([
        -4, 4, -3,
        4, 4, -3,
        0, 6, 0,
      ]),
      normals: new Float32Array([
        0, 0.7, -0.7,
        0, 0.7, -0.7,
        0, 0.7, -0.7,
      ]),
      indices: new Uint16Array([0, 1, 2]),
      colorHex: '#7a4a32',
      roofCovering: 'slate',
    },
    ...overrides,
  } as World3DSite;
}

describe('siteChunkBatch', () => {
  it('accepts blueprint exterior sites and rejects markerOnly or un-parted cubes', () => {
    const valid = makeBlueprintSite('site-1');
    expect(canBatchExteriorSite(valid)).toBe(true);
    expect(canBatchExteriorSite({ ...valid, markerOnly: true })).toBe(false);
    expect(canBatchExteriorSite({ ...valid, parts: undefined })).toBe(false);
    expect(canBatchExteriorSite({ ...valid, boxWidth: undefined })).toBe(false);
  });

  it('merges non-excluded sites cleanly and honors z-flipped roofs with finite geometry', () => {
    const s1 = makeBlueprintSite('site-a', { localX: 5, localZ: 8, doorZSign: -1 });
    const s2 = makeBlueprintSite('site-b', { localX: -12, localZ: 14, doorZSign: 1, rotationY: -Math.PI / 3 });
    const s3 = makeBlueprintSite('site-excluded', { localX: 0, localZ: 0 });

    const prepared = prepareChunkSiteExteriors([s1, s2, s3]);
    expect(prepared.sites).toHaveLength(3);

    const excluded = new Set(['site-excluded']);
    const batch = buildSiteChunkExteriorBatch(prepared, excluded, 18);

    expect(batch.walls.length).toBeGreaterThanOrEqual(1);
    const totalWallVerts = batch.walls.reduce((sum, w) => sum + w.geometry.getAttribute('position').count, 0);
    // Each site has 1 exterior box (36 verts) -> 2 batched sites = 72 verts.
    expect(totalWallVerts).toBe(72);

    expect(batch.detail).not.toBeNull();
    expect(batch.detail!.getAttribute('position').count).toBe(72);

    expect(batch.glass.length).toBe(1);
    expect(batch.glass[0].geometry.getAttribute('position').count).toBe(72);

    expect(batch.roofs.length).toBe(1);
    // 2 triangles total -> 6 non-indexed vertices.
    expect(batch.roofs[0].geometry.getAttribute('position').count).toBe(6);

    for (const attrName of ['position', 'normal', 'uv'] as const) {
      const arr = batch.roofs[0].geometry.getAttribute(attrName).array;
      for (let i = 0; i < arr.length; i++) {
        expect(Number.isFinite(arr[i])).toBe(true);
      }
    }

    batch.dispose();
    prepared.dispose();
  });
});
