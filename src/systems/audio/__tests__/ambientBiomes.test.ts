/** Check that the existing biome catalog selects the approved loop set. */
import { describe, expect, it } from 'vitest';
import { BIOMES } from '../../../data/biomes';
import { AMBIENT_FAMILIES, ambientFamilyForBiome, ambientLoopUrl } from '../ambientBiomes';

describe('ambient biome routing', () => {
  it('covers every family in the catalog without a per-variant sound list', () => {
    const ordinary = Object.values(BIOMES).filter(biome => biome.family !== 'special');
    expect(ordinary.length).toBeGreaterThan(40);
    for (const biome of ordinary) expect(ambientFamilyForBiome(biome.id)).toBe(biome.family);
    expect(AMBIENT_FAMILIES).toHaveLength(11);
  });
  it('routes ocean and underground special biomes', () => {
    expect(ambientFamilyForBiome('ocean')).toBe('coastal');
    expect(ambientFamilyForBiome('cave')).toBe('cave');
    expect(ambientFamilyForBiome('dungeon')).toBe('cave');
    expect(ambientFamilyForBiome('unknown future terrain')).toBe('plains');
  });
  it('keeps loop requests under the served app base', () => {
    expect(ambientLoopUrl('forest', '/Aralia/')).toBe('/Aralia/assets/audio/ambient/forest.ogg');
    expect(ambientLoopUrl('cave', '/Aralia')).toBe('/Aralia/assets/audio/ambient/cave.ogg');
    expect(ambientLoopUrl('coastal', '/')).toBe('/assets/audio/ambient/coastal.ogg');
  });
});
