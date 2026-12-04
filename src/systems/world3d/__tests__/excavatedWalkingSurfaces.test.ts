/** Boundary protocol proof using real voxel columns, canonical height sampling,
 * mounted deck queries and the ordinary walker. This is not habitation or a
 * source-admission certificate: no campaign, household or geology is generated. */
import { describe, expect, it } from 'vitest';
import { createExcavatedWalkingSurfaces, type ExcavatedExteriorSource, type ExcavatedLiveSource } from '../excavatedWalkingSurfaces';
import { createMountedDeckWalkingSurfaces, resolveGroundWalk, groundWalkHeight, isGroundFootingSupported, isGroundFootprintSupported, groundBodyFootprintPolygon } from '../groundBuildingMotion';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import type { ExcavatedVolumeCandidate } from '../../worldforge/town/excavateSettlementVolume';
import { groundSurfaceY, type GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { GROUND_METERS_PER_CELL as step } from '../../worldforge/bridge/groundWorldAdapter';
import { metersToHeight } from '../config';
import type { LoadedChunk, TerrainMesh } from '../types';

function fixture(options: { bridge?: boolean; height?: number; ridge?: boolean } = {}) {
  const ground = { cols: 32, rows: 32, heights: new Array(1024).fill(metersToHeight(options.height ?? 0)), buildings: [], props: [] } as unknown as GroundWorld;
  if (options.ridge) ground.heights[11 * 32 + 10] = metersToHeight(.3);
  const p: number[] = [], indices: number[] = [];
  for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) {
    p.push(x * step, groundSurfaceY(ground, x * step, z * step), z * step);
    if (x < 31 && z < 31) { const a = z * 32 + x; indices.push(a, a + 32, a + 1, a + 1, a + 32, a + 33); }
  }
  const terrain: TerrainMesh = { positions: new Float32Array(p), indices: new Uint32Array(indices), normals: new Float32Array(p.length), colors: new Float32Array(p.length) };
  const decks = options.bridge ? { positions: new Float32Array([0, 4, 0, 40, 4, 0, 0, 4, 40, 40, 4, 40]),
    indices: new Uint32Array([0, 2, 1, 1, 2, 3]), slabTopIndices: new Uint32Array([0, 2, 1, 1, 2, 3]) } : undefined;
  const loaded = [{ cx: 0, cy: 0, lod: 'full', bundle: { terrain, decks } }] as unknown as LoadedChunk[];
  const mounted = createMountedDeckWalkingSurfaces(); mounted.updateLoaded(loaded);
  const volume = new VoxelVolume(8), originM = [15.5, -2, 15.5] as const;
  for (let y = 0; y < 2; y++) for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) volume.set(x, y, z, Material.Granite);
  const key = JSON.stringify({ source: ['boundary-fixture', 'epoch:1'], origin: originM, step: 1 });
  const candidate = { kind: 'excavated-cavity-candidate-v1', sourceKey: 'boundary-fixture', sourceRevision: 'epoch:1', candidateKey: key,
    volume, originM, cellM: 1 } as ExcavatedVolumeCandidate;
  const state = { key: key as string | undefined, live: { volume: VoxelVolume.fromSnapshot(volume.snapshot()), originM, cellM: 1,
    cellsPerEdge: 8, cellsY: 8, sourceKey: candidate.sourceKey, sourceRevision: candidate.sourceRevision, candidateKey: key, meshRecipe: 'excavated-worked-v1' } as ExcavatedLiveSource | undefined,
    exterior: { ground, sourceKey: candidate.sourceKey, sourceRevision: candidate.sourceRevision, surfaces: mounted } as ExcavatedExteriorSource | undefined };
  const surfaces = createExcavatedWalkingSurfaces(candidate, () => state.key, () => state.live, () => state.exterior);
  return { ground, candidate, state, surfaces, mounted, loaded };
}

describe('retained volume and mounted exterior support', () => {
  it('refuses a real bottomless voxel column hidden between all five old footprint probes',()=>{
    const f=fixture(),at={xM:19.5,zM:19.5,yM:0};
    const body={minXM:-1.7,maxXM:1.7,minZM:-1.7,maxZM:1.7,yawRad:0};
    expect(isGroundFootprintSupported(f.ground,at,body,undefined,f.surfaces)).toBe(true);
    for(let y=0;y<2;y++)f.state.live!.volume.set(3,y,3,Material.Air);
    const before=f.state.live!.volume.snapshot(),heights=[...f.ground.heights];
    for(const p of [at,...groundBodyFootprintPolygon(at,body)!.map(p=>({xM:p.x,zM:p.z,yM:0}))])
      expect(isGroundFootingSupported(f.ground,p,undefined,f.surfaces)).toBe(true);
    expect(isGroundFootprintSupported(f.ground,at,body,undefined,f.surfaces)).toBe(false);
    expect(f.state.live!.volume.snapshot()).toEqual(before);expect(f.ground.heights).toEqual(heights);
  });
  it('combines real volume floors with canonical exterior and the matching mounted bridge layer',()=>{
    const f=fixture({bridge:true}),body={minXM:-.6,maxXM:.6,minZM:-.4,maxZM:.4,yawRad:Math.PI/4};
    for(const [xM,zM] of [[15.7,19.5],[23.3,19.5],[19.5,15.7],[19.5,23.3]])
      expect(isGroundFootprintSupported(f.ground,{xM,zM,yM:0},body,undefined,f.surfaces)).toBe(true);
    const at={xM:19.5,zM:19.5,yM:4};
    expect(isGroundFootprintSupported(f.ground,at,body,undefined,f.surfaces)).toBe(true);
    expect(isGroundFootprintSupported(f.ground,{...at,yM:2},body,undefined,f.surfaces)).toBe(false);
    f.state.live=undefined;
    expect(isGroundFootprintSupported(f.ground,at,body,undefined,f.surfaces)).toBe(false);
    expect(groundWalkHeight(f.ground,at,undefined,f.surfaces)).toBe(4);
  });
  it('walks a full-width body both ways across all four sides without changing original source bytes', () => {
    const f = fixture(), beforeGround = [...f.ground.heights], beforeVolume = f.candidate.volume.snapshot();
    const routes = [[16.7, 19.5, 14.3, 19.5], [22.3, 19.5, 24.7, 19.5], [19.5, 16.7, 19.5, 14.3], [19.5, 22.3, 19.5, 24.7]];
    for (const [x, z, tx, tz] of routes) for (const radius of [.6, .7]) {
      const outward = resolveGroundWalk(f.ground, { xM: x, yM: 0, zM: z }, { xM: tx, zM: tz }, new Set(), f.surfaces, 2, radius);
      expect(outward.blocked).toBe(false); expect(outward.xM).toBeCloseTo(tx, 6); expect(outward.zM).toBeCloseTo(tz, 6); expect(outward.yM).toBeCloseTo(0, 7);
      const inward = resolveGroundWalk(f.ground, outward, { xM: x, zM: z }, new Set(), f.surfaces, 2, radius);
      expect(inward.blocked).toBe(false); expect(inward.xM).toBeCloseTo(x, 6); expect(inward.zM).toBeCloseTo(z, 6); expect(inward.yM).toBeCloseTo(0, 7);
    }
    expect(f.ground.heights).toEqual(beforeGround);
    expect(f.candidate.volume.snapshot()).toEqual(beforeVolume);
  });
  it('refuses unknown or stale exterior/source state while preserving accepted straddling feet', () => {
    const f = fixture(), from = { xM: 15.7, yM: 0, zM: 19.5 }, to = { xM: 15.6, zM: 19.5 }, good = f.state.exterior!;
    const refuse = () => expect(resolveGroundWalk(f.ground, from, to, new Set(), f.surfaces, 2, .6)).toMatchObject({ ...from, blocked: true });
    for (const exterior of [undefined, { ...good, sourceRevision: 'stale' }, { ...good, sourceKey: 'other-world' },
      { ...good, surfaces: createMountedDeckWalkingSurfaces() }, { ...good, surfaces: { ...good.surfaces, supportReadyAt: undefined } },
      { ...good, ground: { ...good.ground, heights: undefined as never } }, { ...good, ground: { ...good.ground, cols: 2, rows: 2, heights: [0, 0, 0, 0] } }]) {
      f.state.exterior = exterior; refuse();
    }
    f.state.exterior = good; f.state.key = undefined; refuse();
    f.state.key = f.candidate.candidateKey; f.state.live = undefined; refuse();
    expect(groundWalkHeight(f.ground, from, new Set(), f.surfaces)).toBe(0);
    expect(isGroundFootingSupported(f.ground, from, new Set(), f.surfaces)).toBe(false);
  });
  it('does not promote a body beneath a real mounted bridge, but blocks its underside and voxel solids', () => {
    const f = fixture({ bridge: true }), from = { xM: 16.7, yM: 0, zM: 19.5 }, target = { xM: 14.3, zM: 19.5 };
    expect(f.surfaces.surfaceHeightsAt(target.xM, target.zM)).toContain(4);
    const under = resolveGroundWalk(f.ground, from, target, new Set(), f.surfaces, 2, .6);
    expect(under.blocked).toBe(false); expect(under.yM).toBeCloseTo(0, 7);
    const center = { xM: 19.5, zM: 19.5 }, next = { xM: 19.6, zM: 19.5 };
    expect(f.surfaces.surfaceHeightsAt(center.xM, center.zM)).toContain(4);
    expect(resolveGroundWalk(f.ground, { ...center, yM: 0 }, next, new Set(), f.surfaces, 2, .6)).toMatchObject({ yM: 0, blocked: false });
    expect(resolveGroundWalk(f.ground, { ...center, yM: 4 }, next, new Set(), f.surfaces, 1.8, .6)).toMatchObject({ yM: 4, blocked: false });
    expect(resolveGroundWalk(f.ground, { ...center, yM: 0 }, next, new Set(), f.surfaces, 5, .6)).toMatchObject({ ...center, yM: 0, blocked: true });
    expect(resolveGroundWalk(f.ground, from, target, new Set(), f.surfaces, 5, .6).blocked).toBe(true);
    f.state.live!.volume.set(0, 3, 4, Material.Granite);
    expect(resolveGroundWalk(f.ground, from, target, new Set(), f.surfaces, 2, .6).blocked).toBe(true);
  });
  it('keeps the original heightfield out of the replaced footprint and refuses a buried exterior', () => {
    const near = fixture({ height: .1 }), from = { xM: 19.5, yM: 0, zM: 19.5 };
    const inside = resolveGroundWalk(near.ground, from, { xM: 19.6, zM: 19.5 }, new Set(), near.surfaces, 2, .6);
    expect(inside.blocked).toBe(false); expect(inside.yM).toBe(0); // no phantom 0.1 m floor
    expect(groundWalkHeight(near.ground, from, new Set(), near.surfaces)).toBe(0);
    expect(() => groundWalkHeight(near.ground, { xM: from.xM, zM: from.zM }, new Set(), near.surfaces)).toThrow('explicit arrival height');
    expect(resolveGroundWalk(near.ground, from, from, new Set(), near.surfaces)).toMatchObject(from);
    const high = fixture({ height: 1 }), edge = { xM: 15.7, yM: 0, zM: 19.5 };
    expect(resolveGroundWalk(high.ground, edge, { xM: 15.6, zM: 19.5 }, new Set(), high.surfaces, 2, .6)).toMatchObject({ ...edge, blocked: true });
    expect(high.surfaces.intersectsBody({ xM: 15.7, yM: 5, zM: 19.5 }, .6, 2)).toBe(true); // retained vertical unknown
  });
  it('checks crossed bilinear grid vertices, not just body corners, and bounds excessive queries', () => {
    const f = fixture({ ridge: true }), z = 11 * step, body = { xM: 15.8, yM: .22, zM: z };
    for (const x of [15.2, 15.5]) for (const cz of [z - .6, z + .6]) expect(groundSurfaceY(f.ground, x, cz)).toBeLessThan(.22);
    expect(groundSurfaceY(f.ground, 10 * step, z)).toBeCloseTo(.3, 7);
    expect(f.surfaces.intersectsBody(body, .6, 1.78)).toBe(true);
    expect(f.surfaces.intersectsBody(body, 1e20, 1.78)).toBe(true);
    const valid = fixture(), e = valid.state.exterior!;
    e.ground.heights[11 * 32 + 10] = NaN;
    expect(valid.surfaces.intersectsBody(body, .6, 1.78)).toBe(true);
  });
  it('retains full mounted exterior through a camera LOD downgrade and keeps detached probes closed', () => {
    const f = fixture(), from = { xM: 16.7, yM: 0, zM: 19.5 }, to = { xM: 14.3, zM: 19.5 };
    f.mounted.updateLoaded(f.loaded.map(c => ({ ...c, lod: 'low' })));
    expect(resolveGroundWalk(f.ground, from, to, new Set(), f.surfaces, 2, .6).blocked).toBe(false);
    const detached = createExcavatedWalkingSurfaces(f.candidate, () => f.candidate.candidateKey, undefined, () => f.state.exterior);
    expect(detached.intersectsBody({ xM: 15.7, yM: .22, zM: 19.5 }, .6, 1.78)).toBe(true);
  });
});
