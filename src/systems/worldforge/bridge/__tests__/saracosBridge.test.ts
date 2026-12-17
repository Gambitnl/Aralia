import { expect, it } from 'vitest';
import { getBridgeAtlas, getWorldforgeLocalForCell } from '../legacySubmapBridge';
import { makeGroundWorld, groundSurfaceY, sampleGroundChunk } from '../groundChunkLoader';
import { getCanonicalTownPlan } from '../../town/canonicalTown';
import { createMountedDeckWalkingSurfaces, resolveGroundWalk } from '../../../world3d/groundBuildingMotion';
import { bridgeLandingRoads } from '../bridgeLandingRoads';
import { buildDeckMesh } from '../../../world3d/deckGeometry';
import { buildRoadMesh, buildRoadVergeMesh } from '../../../world3d/roadGeometry';
import { WORLD3D_CONFIG } from '../../../world3d/config';
import { worldToChunk } from '../../../world3d/coords';
import type { LoadedChunk } from '../../../world3d/types';
import { routeAlongStreets } from '../../roster/agentPath';

it('fits Saracos to its banks without drawing the road through the river or crowding the bridge with a dock', () => {
  const seed = 194298718, id = 639, cell = 5673;
  const atlas = getBridgeAtlas(seed), burg = atlas.pack.burgs![id];
  const plan = getCanonicalTownPlan(atlas, seed, id);
  const { local, region } = getWorldforgeLocalForCell(seed, cell, { centerPx: [burg.x, burg.y] });
  const g = makeGroundWorld(local, seed, region, { anchorCellId: cell, hour: 12 });
  expect(g.decks.filter(d => d.kind === 'bridge')).toHaveLength(1);
  expect(g.decks.filter(d => d.kind === 'dock')).toHaveLength(1);
  const bridge = g.decks.find(d => d.kind === 'bridge')!;
  // A saved civic dock still belongs to the town plan. The shortened
  // pier has less than a metre of clearance beside the bridge.
  expect(plan.civic.some(c => c.kind === 'dock')).toBe(true);
  const [a,b,c,d] = bridge.cornersM;
  const mid = (p: typeof a, q: typeof a) => ({x:(p.x+q.x)/2,z:(p.z+q.z)/2});
  const westEnd = mid(a,d), eastEnd = mid(b,c);
  const dx = eastEnd.x-westEnd.x, dz = eastEnd.z-westEnd.z, span = Math.hypot(dx,dz);
  const along = (p: typeof a) => ((p.x-westEnd.x)*dx+(p.z-westEnd.z)*dz)/span;
  const across = (p: typeof a) => ((p.x-westEnd.x)*dz-(p.z-westEnd.z)*dx)/span;
  const runs = bridgeLandingRoads(g.roads,g.decks);
  const dock = g.decks.find(d => d.kind === 'dock')!;
  const bank = worldToChunk(dock.cornersM[0].x,dock.cornersM[0].z);
  expect(sampleGroundChunk(g,bank.cx,bank.cy,32).decks?.some(d => d.kind === 'dock')).toBe(false);
  expect(g.roads.some(r => r.points.some(p => Math.abs(along(p)-span/2)<1 && Math.abs(across(p))<.1))).toBe(true);
  for (const r of runs) for (const p of r.points) {
    if (Math.abs(across(p))<4) expect(along(p)<.01 || along(p)>span-.01).toBe(true);
  }
  const approach = runs.find(r => Math.hypot(r.points[0].x-westEnd.x,r.points[0].z-westEnd.z)<.01)!;
  expect(across(approach.points[1])).toBeCloseTo(0,4);
  expect(along(approach.points[1])).toBeLessThan(-.9);

  // The rendered foundation follows this sloped bank, while the
  // original plan and the height of its top course remain unchanged.
  for (const id of ['wf-plot-639-10', 'wf-plot-639-31']) {
    const home = g.buildings.find(b => b.id === id)!;
    const cellAtHouse = worldToChunk(home.xM, home.zM);
    const site = sampleGroundChunk(g,cellAtHouse.cx,cellAtHouse.cy,WORLD3D_CONFIG.HEIGHTFIELD_RESOLUTION).sites.find(s => s.id === home.id)!;
    const plinth = home.parts.findIndex(p => p.materialDetailKind === 'foundation');
    const fitted = site.parts![plinth];
    expect(home.parts[plinth].baseY).toBe(0);
    if (id === 'wf-plot-639-10') {
      // Water reaches one corner. A solid plinth all the way down would
      // bury the timber piles that now support this raised floor.
      expect(site.surfaceY).toBeCloseTo(home.waterfront!.baseY);
      expect(home.waterfront?.piles).toBe(true);
      expect(site.parts!.filter(p => p.w === .3 && p.d === .3 && (p.baseY ?? 0) < -.24).length).toBeGreaterThanOrEqual(4);
      expect(fitted.baseY).toBe(0);
    } else {
      expect(fitted.baseY).toBeLessThan(0);
    }
    expect(fitted.baseY!+fitted.h).toBeCloseTo(home.parts[plinth].h);
  }
  // A road can have perfectly dry centerline points and still overhang
  // a landing. Inspect the final clipped road and both verges as well.
  const data = sampleGroundChunk(g,bank.cx,bank.cy,32);
  const x0 = bank.cx*WORLD3D_CONFIG.CHUNK_WORLD_SIZE, z0 = bank.cy*WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const half = Math.hypot(a.x-d.x,a.z-d.z)/2;
  const paving = buildRoadMesh(data);
  for (const mesh of [paving, buildRoadVergeMesh(data)]) {
    const isPaving = mesh === paving;
    expect(mesh.indices.length).toBeGreaterThan(0);
    let intrusions = 0;
    let approachCount = 0, belowRoad = 0;
    for (let i=0;i<mesh.positions.length;i+=3) {
      const p = {x:x0+mesh.positions[i],z:z0+mesh.positions[i+2]};
      if (Math.abs(across(p)) < half && along(p) < -2.01 && along(p) > -5) {
        approachCount++;
        if (mesh.positions[i+1] < groundSurfaceY(g,p.x,p.z) - .001) belowRoad++;
      }
      if (Math.abs(across(p)) < half-.002 && along(p) > -1.998 && along(p) < span+1.998) intrusions++;
    }
    expect(intrusions).toBe(0);
    expect(belowRoad).toBe(0);
    if (isPaving) expect(approachCount).toBeGreaterThan(0);
  }

  const chunks = bridge.cornersM.map(p => worldToChunk(p.x, p.z));
  const surfaces = createMountedDeckWalkingSurfaces();
  const loaded: LoadedChunk[] = [];
  for (let cx = Math.min(...chunks.map(c => c.cx)); cx <= Math.max(...chunks.map(c => c.cx)); cx++) {
    for (let cy = Math.min(...chunks.map(c => c.cy)); cy <= Math.max(...chunks.map(c => c.cy)); cy++) {
      loaded.push({ cx, cy, lod: 'full', bundle: { decks: buildDeckMesh(sampleGroundChunk(g, cx, cy, 32)) } } as LoadedChunk);
    }
  }
  surfaces.updateLoaded(loaded);
  expect(bridge.approachProfile).toBeDefined();
  // Every arch joint has a wall from the actual slab height to its
  // one-metre coping. A level box centered on the strip fails this check.
  const mesh = loaded[0].bundle.decks!;
  for (let i=1;i<8;i++) {
    const t = i/8;
    const [y0,y1] = bridge.approachProfile!.endHeightsM;
    const y = y0+(y1-y0)*t+bridge.detail!.archRiseM*4*t*(1-t);
    const ys: number[] = [];
    for (let j=0;j<mesh.positions.length;j+=3) {
      const p = {x:x0+mesh.positions[j], z:z0+mesh.positions[j+2]};
      if (Math.abs(along(p)-span*t)<.001 && Math.abs(across(p))>half+.1) ys.push(mesh.positions[j+1]);
    }
    for (const h of [y,y+1]) expect(ys.some(v => Math.abs(v-h)<.001)).toBe(true);
  }
  const town = g.townPlans!.find(t => t.burgId === id)!;
  // The regional roads (279 and 293) end at the first and third streets.
  // Request the resident path without a straight-line fallback, then walk
  // precisely that route over the same clipped meshes the player sees.
  const [west, , east] = town.plan.streets;
  const pathFt = routeAlongStreets(town.streetGraph!, west.centerline[0], east.centerline[0], { straightFallback: false });
  expect(pathFt.length).toBeGreaterThan(2);
  const route = pathFt.map(([x, y]) => ({ xM: (x - local.bounds.x) * 0.3048, zM: (y - local.bounds.y) * 0.3048 }));
  expect(plan.streetNetwork.at(-1)?.role).toBe('through');
  for (const path of [route, [...route].reverse()]) {
    let pose = { ...path[0], yM: groundSurfaceY(g, path[0].xM, path[0].zM) };
    for (const target of path.slice(1)) {
      const walk = resolveGroundWalk(g, pose, target, undefined, surfaces);
      expect(walk.blocked).toBe(false);
      expect(walk.xM).toBeCloseTo(target.xM);
      expect(walk.zM).toBeCloseTo(target.zM);
      pose = walk;
    }
  }
}, 90000);
