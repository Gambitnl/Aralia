import {describe, expect, it} from 'vitest';
import {getBridgeAtlas} from '../../bridge/legacySubmapBridge';
import {canonicalTownWaterAndDecks} from '../../bridge/groundChunkLoader';
import {generateRegionFromSource} from '../../region/terrainSource';
import {rootSeedPath} from '../../seedPath';
import {FEET_PER_FMG_PIXEL} from '../../adapter/atlasArtifact';
import {canonicalArtifactTownForSiteFromAtlas} from '../../town/canonicalTown';
import {pointInPolygon} from '../../submap/submapEngine';
import {createTownStreetSupport} from '../townStreetTerrain';
import {localTerrainEndpointRefusal} from '../localGroundJourney';

describe('canonical town water in local journey admission', () => {
  it('admits Hana’s real public bank, retains exact ground water, and preserves regional guards', () => {
    // This is the normally generated new-game source, not a replacement world
    // or a position installed into a save. It reproduces the rendered refusal.
    const seed = 1794095584964, cell = 2653, atlas = getBridgeAtlas(seed), burg = atlas.pack.burgs![13];
    const region = generateRegionFromSource(atlas, cell, rootSeedPath(seed), {
      feetPerPixel: FEET_PER_FMG_PIXEL, resolutionFt: 100, world: atlas, windowCenterPx: [burg.x, burg.y],
    }, 2);
    const site = region.townSites.find(site => site.burgId === 13)!;
    const plan = canonicalArtifactTownForSiteFromAtlas(atlas, seed, site, 2).plan;
    const support = createTownStreetSupport(seed, site, plan, 2);
    const feet: [number, number] = [3877139.5078289094, 2966457.0859072986];
    expect(localTerrainEndpointRefusal(feet, [region], 'departure')).toContain('river corridor');
    expect(support(feet)).toBe(true);
    expect(localTerrainEndpointRefusal(feet, [region], 'departure', () => true, support)).toBeNull();
    expect(localTerrainEndpointRefusal(feet, [region], 'departure', () => false, support)).toContain('leave the selected world area');
    const submerged = {...region, heightfield: {...region.heightfield, samples: new Float32Array(region.heightfield.samples.length).fill(0.1)}};
    expect(localTerrainEndpointRefusal(feet, [submerged], 'departure', () => true, support)).toContain('does not show a land departure');

    const ground = canonicalTownWaterAndDecks(seed, site, {x: 0, y: 0}, 2);
    const bridges = ground.decks.filter(deck => deck.kind === 'bridge');
    expect(bridges).toHaveLength(3);
    for (const bridge of bridges) {
      const center: [number, number] = [
        bridge.cornersM.reduce((sum, p) => sum + p.x, 0) / bridge.cornersM.length / .3048,
        bridge.cornersM.reduce((sum, p) => sum + p.z, 0) / bridge.cornersM.length / .3048,
      ];
      expect(support(center)).toBe(true);
      expect(localTerrainEndpointRefusal(center, [region], 'destination', () => true, support)).toBeNull();
    }
    let wetSamples = 0, dryStreetSamples = 0;
    for (let y = site.envelope.y; y < site.envelope.y + site.envelope.height; y += 10) {
      for (let x = site.envelope.x; x < site.envelope.x + site.envelope.width; x += 10) {
        const p: [number, number] = [x, y], meters: [number, number] = [x * .3048, y * .3048];
        const water = ground.waterBodies.some(body => pointInPolygon(meters, body.pointsM.map(q => [q.x, q.z])));
        const deck = ground.decks.some(body => pointInPolygon(meters, body.cornersM.map(q => [q.x, q.z])));
        if (water && !deck) { expect(support(p)).toBe(false); wetSamples++; }
        if (support(p) === true) { expect(water && !deck).toBe(false); dryStreetSamples++; }
      }
    }
    expect(wetSamples).toBeGreaterThan(10);
    expect(dryStreetSamples).toBeGreaterThan(10);
    expect(support([site.envelope.x - 5000, site.envelope.y - 5000])).toBeUndefined();
    expect(() => createTownStreetSupport(seed, site, {...plan, burgId: 99}, 2)).toThrow('sources do not match');
  }, 60000);
});
