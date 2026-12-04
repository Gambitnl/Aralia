/** Check actual ground-foot sampling independently of entry cells and camera. */
import { describe, expect, it } from 'vitest';
import { ambientBiomeAtFoot } from '../ambientGroundBiome';

describe('ambient ground biome', () => {
  const ground = { cols: 2, rows: 2, biomeIds: ['plains', 'forest_temperate', 'desert_sand', 'wetland_marsh'] };
  it('changes sound terrain as the actual foot crosses ground samples', () => {
    expect(ambientBiomeAtFoot(ground, { x: 0, z: 0 })).toBe('plains');
    expect(ambientBiomeAtFoot(ground, { x: 1.524, z: 0 })).toBe('forest_temperate');
    expect(ambientBiomeAtFoot(ground, { x: 1.524, z: 1.524 })).toBe('wetland_marsh');
  });
  it('clamps finite edge coordinates to the mounted ground', () => {
    expect(ambientBiomeAtFoot(ground, { x: -10, z: 200 })).toBe('desert_sand');
  });
  it('returns no foot biome while ground or the real foot is unavailable', () => {
    expect(ambientBiomeAtFoot(null, { x: 0, z: 0 })).toBeNull();
    expect(ambientBiomeAtFoot(ground, null)).toBeNull();
    expect(ambientBiomeAtFoot(ground, { x: Number.NaN, z: 0 })).toBeNull();
    expect(ambientBiomeAtFoot({ cols: 0, rows: 0, biomeIds: [] }, { x: 0, z: 0 })).toBeNull();
  });
});
