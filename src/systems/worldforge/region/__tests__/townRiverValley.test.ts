import { expect, it } from 'vitest';
import { getBridgeAtlas, getWorldforgeLocalForCell } from '../../bridge/legacySubmapBridge';
import { bridgeLandingRoads } from '../../bridge/bridgeLandingRoads';
import { makeGroundWorld, groundSurfaceY } from '../../bridge/groundChunkLoader';

it('keeps both Saracos banks down at the regional floodplain through the town', () => {
  const seed = 194298718, cell = 5673;
  const burg = getBridgeAtlas(seed).pack.burgs![639];
  const { local, region } = getWorldforgeLocalForCell(seed, cell, { centerPx: [burg.x, burg.y] });
  const g = makeGroundWorld(local, seed, region, { anchorCellId: cell, hour: 12 });
  const river = g.rivers[0];
  // Cross the old envelope boundary (z≈210 m), both ends of the town
  // channel and the bridge. The floodplain extends one river width past
  // the bank. Sample both sides on the final ground used for walking.
  const stations = river.points.flatMap((p, i) => p.z > 120 && p.z < 780 ? [i] : []);
  expect(stations.length).toBeGreaterThan(40);
  expect(region.terrainSourceRevision).toBe(5);
  for (const i of stations) {
    const { x, z } = river.points[i];
    const flood = river.floodAtM![i];
    for (const dx of [-20, 20]) {
      expect(groundSurfaceY(g, x + dx, z)).toBeLessThan(flood + 0.75);
    }
    // A second town-only excavation used to drop this bed by another
    // full channel depth. The river in this lowland is about 1.33 m deep.
    expect(groundSurfaceY(g, x, z)).toBeGreaterThan(flood - 2);
    expect(groundSurfaceY(g, x, z)).toBeLessThan(flood - 1);
  }
  const water = g.waterBodies.find(body => body.kind === 'river')!;
  expect(water.surfaceY).toBeCloseTo(1.51, 1);
  const raised = g.buildings.filter(b => b.waterfront?.piles);
  expect(raised.map(b => b.id).sort()).toEqual(['wf-plot-639-10','wf-plot-639-9']);
  for (const b of raised) {
    expect(b.waterfront?.cellar).toBeDefined();
    expect(b.parts.some(p => p.tag === 'entry-approach' && p.walkSurface)).toBe(true);
    expect(b.parts.some(p => p.walkSurface === 'floor' && (p.baseY ?? 0)<-2)).toBe(true);
  }
  for (const home of g.buildings) {
    expect(groundSurfaceY(g, home.xM, home.zM), home.id).toBeGreaterThan(water.surfaceY);
  }
  const bridge = g.decks.find(deck => deck.kind === 'bridge')!;
  expect(Math.min(...bridge.approachProfile!.endHeightsM)).toBeGreaterThan(water.surfaceY);

  const streets = bridgeLandingRoads(g.roads, g.decks).filter(r => r.sourceKind === 'town-street');
  expect(streets.length).toBeGreaterThan(0);
  for (const street of streets) {
    for (let i = 1; i < street.points.length; i++) {
      const a = street.points[i-1], b = street.points[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z)));
      for (let j = 0; j <= steps; j++) {
        const x = a.x + (b.x - a.x) * j / steps, z = a.z + (b.z - a.z) * j / steps;
        expect(groundSurfaceY(g, x, z), `street at ${x}, ${z}`).toBeGreaterThan(water.surfaceY);
      }
    }
  }

  // The same seed remains replayable on the old plateau, even after
  // caching its new terrain. No legacy feet or layouts get migrated.
  const old = getWorldforgeLocalForCell(seed, cell, { centerPx: [burg.x, burg.y], terrainRevision: 2 });
  const retained = makeGroundWorld(old.local, seed, old.region, { anchorCellId: cell, hour: 12 });
  const entry = river.points.find(p => p.z > 200 && p.z < 205)!;
  expect(groundSurfaceY(retained, entry.x - 20, entry.z)).toBeGreaterThan(7);
  expect(groundSurfaceY(retained, entry.x + 20, entry.z)).toBeGreaterThan(7);
}, 90000);
