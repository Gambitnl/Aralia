/** Actual production parts and doors must work beneath retained land. */
import { describe, expect, it } from 'vitest';
import { fillBubbleFromGround, groundSource } from '../../worldforge/terrain/groundVolumeFromWorld';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import type { ExcavatedLiveSource } from '../excavatedWalkingSurfaces';
import { columnSpans } from '../../worldforge/terrain/volumeSurface';
import { metersFromFeet, feetFromMeters } from '../../worldforge/units';
import { proposeInhabitedExcavatedSettlement } from '../../worldforge/town/inhabitedExcavatedSettlement';
import { excavateSettlementVolume } from '../../worldforge/town/excavateSettlementVolume';
import { prepareExcavatedHomeSites } from '../excavatedHomeSites';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { sampleGroundChunk } from '../../worldforge/bridge/groundChunkLoader';
import { buildSiteMeshes } from '../siteGeometry';
import { siteHasSurfaceRoof } from '../siteRoofPolicy';
import { metersToHeight } from '../config';
import { createMountedDeckWalkingSurfaces, resolveGroundWalk } from '../groundBuildingMotion';
import { siteDoorKey, siteOrientationFromQuad, sitePartScenePosition, doorPartForState } from '../../worldforge/bridge/sitePartTransform';
import { SLAB_FT } from '../buildingModels';
import { physicalResidentDoor } from '../../worldforge/bridge/residentDoorRoutes';
import { CONTAINER_KINDS } from '../../worldforge/interior/manifests';

function fixture() {
  const fill = fillBubbleFromGround(groundSource((_, z) => metersFromFeet(z < metersFromFeet(10) ? -10 : 8)),
    metersFromFeet(72), metersFromFeet(72), metersFromFeet(176), metersFromFeet(2),
    [{ substance: Material.Granite, depthM: Infinity }]);
  const outsideX = metersFromFeet(70), outsideZ = metersFromFeet(6);
  const floor = columnSpans(fill, Math.floor((outsideX - fill.originM[0]) / fill.cellM), Math.floor((outsideZ - fill.originM[2]) / fill.cellM))[0].floorY;
  const home = (buildingId: number) => ({ buildingId, type: 'cottage' as const, maxWidthFt: 80, maxDepthFt: 150,
    clearHeightFt: 10, body: { walkingWidthM: 1.2, heightM: 2 }, ageByTag: { 'child:0': 4, 'child:1': 10 },
    household: { homeId: `retained-home:${buildingId}`, trade: 'labourer', worksAtHome: false, wealth: 'common' as const,
      slots: [{ tag: 'head', role: 'head' as const, ageBand: 'adult' as const }, { tag: 'spouse', role: 'spouse' as const, ageBand: 'adult' as const },
        { tag: 'child:0', role: 'child' as const, ageBand: 'child' as const }, { tag: 'child:1', role: 'child' as const, ageBand: 'child' as const }] } });
  const groundSourceVolume = { ...fill, sourceKey: 'retained-cliff', revision: 'epoch:1' };
  const composed = proposeInhabitedExcavatedSettlement({ seedPath: 'wf:42/burg:3', siteSourceKey: 'retained-cliff',
    rockEnvelope: { x: 0, y: 20, width: 140, height: 120, bottomElevationFt: -40, topElevationFt: 20 },
    floorElevationFt: feetFromMeters(floor), passageWidthFt: 10, passageHeightFt: 10, rockMarginFt: 5,
    ground: groundSourceVolume, planOriginM: [0, 0, 0], homes: [home(7), home(9)], maxVoxelVisits: 1_000_000 });
  if (!composed.ok) throw new Error(JSON.stringify(composed));
  const cut = excavateSettlementVolume({ proposal: composed.proposal.settlement, ground: groundSourceVolume,
    planOriginM: [0, 0, 0], outsideFootM: [outsideX, floor, outsideZ], body: { radiusM: 0.6, heightM: 2 }, maxVoxelVisits: 1_000_000 });
  if (!cut.ok) throw new Error(JSON.stringify(cut));
  const ground = { cols: 1, rows: 1, heights: [metersToHeight(metersFromFeet(8))], biomeIds: ['plains'], buildings: [], props: [],
    rivers: [], roads: [], walls: [], waterBodies: [], decks: [], gatehouses: [], waterGates: [], towns: [] } as unknown as GroundWorld;
  const mount = { key: undefined as string | undefined };
  return { proposal: composed.proposal, candidate: cut.candidate, ground, original: groundSourceVolume, planOriginM: [0, 0, 0] as readonly [number, number, number], mount,
    siteRefs: new Map([[7, { id: 'existing-site:7', role: 'house' }], [9, { id: 'existing-site:9', role: 'house' }]]), mountedGeometryKey: () => mount.key };
}

describe('furnished underground site preparation', () => {
  it('requires a checked original world before adding homes among established routes', () => {
    const input = fixture();
    input.ground.roads.push({ points: [{ x: 100, z: 100 }, { x: 110, z: 100 }], widthM: 2 });
    expect(() => prepareExcavatedHomeSites(input)).toThrow('world-edit source required');
    const surfaces = { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false };
    const prepared = prepareExcavatedHomeSites({ ...input, worldEditSource: { original: input.original, surfaces } });
    expect(prepared.worldEditSurvey).toMatchObject({ ok: true, removedCells: input.candidate.changedCells });
    expect(prepared.world.roads).toBe(input.ground.roads);
    const stale = { ...input.original, revision: 'another-epoch' };
    expect(() => prepareExcavatedHomeSites({ ...input, worldEditSource: { original: stale, surfaces } })).toThrow('source-mismatch');
  });
  it('uses canonical part identities and proper frames while leaving original world and plans unchanged', () => {
    const input = fixture(), before = JSON.stringify(input.proposal), oldWorld = structuredClone(input.ground);
    const prepared = prepareExcavatedHomeSites(input);
    expect(prepared.surfaces.supportReadyAt!(input.candidate.approach.outsideFootM[0], input.candidate.approach.outsideFootM[2])).toBe(false);
    input.mount.key = prepared.geometryKey;
    expect(prepared.surfaces.supportReadyAt!(input.candidate.approach.outsideFootM[0], input.candidate.approach.outsideFootM[2])).toBe(true);
    expect(prepared.renderPolicy).toBe('excavated-parts-only-v1');
    expect(input.ground).toEqual(oldWorld);
    expect(JSON.stringify(input.proposal)).toBe(before);
    expect(prepared.world.buildings).toHaveLength(2);
    const projected = buildSiteMeshes(sampleGroundChunk(prepared.world, 0, 0, 4));
    expect(projected).toHaveLength(2);
    expect(projected.every(s => !siteHasSurfaceRoof(s))).toBe(true);
    expect(prepared.sites.map(s => s.homeId)).toEqual(['retained-home:7', 'retained-home:9']);
    for (const site of prepared.sites) {
      const placed = input.proposal.homes.find(h => h.buildingId === site.buildingId)!;
      const floor = placed.home.plan.floors[0], b = site.building;
      expect(b.roofPolicy).toBe('excavated-parts-only-v1');
      const t = { ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM, surfaceY: site.rootDatumYM };
      expect(t.doorZSign).toBe(-1);
      expect(b.parts.filter(p => p.furnishing)).toHaveLength(floor.furnishings.length);
      expect(b.parts.filter(p => p.door?.privateRoomId !== undefined)).toHaveLength(floor.rooms.filter(r => r.forSlot).length);
      expect(site.manifests).toHaveLength(floor.furnishings.filter(p => CONTAINER_KINDS.has(p.kind)).length);
      expect(site.manifests.every(m => m.ownerHomeId === site.homeId)).toBe(true);
      const residentDoor = physicalResidentDoor(b)!;
      expect(residentDoor.x).toBeCloseTo(b.frontDoorOffsetX!, 6);
      expect(residentDoor.z).toBeCloseTo(b.frontDoorOffsetZ!, 6);
      for (const part of b.parts.filter(p => p.furnishing)) {
        const furnishing = floor.furnishings[part.furnishing!.index];
        expect(part.furnishing!.kind).toBe(furnishing.kind);
        const p = sitePartScenePosition(part, t), f = placed.frame;
        expect(p.x).toBeCloseTo(metersFromFeet(f.originFt.x + furnishing.x * f.xAxis.x + furnishing.y * f.depthAxis.x), 6);
        expect(p.z).toBeCloseTo(metersFromFeet(f.originFt.y + furnishing.x * f.xAxis.y + furnishing.y * f.depthAxis.y), 6);
        expect(p.y - part.h / 2).toBeCloseTo(site.structuralBaseYM, 6);
        if (part.shelfDisplay) {
          expect(part.shelfDisplay.ownerHomeId).toBe(site.homeId);
          expect(part.shelfDisplay.entries).toEqual(site.manifests.find(m => m.level === part.furnishing!.level && m.furnishingIndex === part.furnishing!.index)!.entries);
        }
      }
    }
  });

  it('blocks the closed entry and walks the real open leaf onto the lower finished floor on both sides', () => {
    const input = fixture(), prepared = prepareExcavatedHomeSites(input);
    input.mount.key = prepared.geometryKey;
    for (const site of prepared.sites) {
      const placed = input.proposal.homes.find(h => h.buildingId === site.buildingId)!, b = site.building;
      const entryIndex = placed.home.plan.floors[0].doors.findIndex(d => d.isEntry);
      const leaf = b.parts.find(p => p.door?.index === entryIndex)!;
      const t = { ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM, surfaceY: site.rootDatumYM };
      const center = sitePartScenePosition(leaf, t), inward = placed.frame.depthAxis;
      const from = { xM: center.x - inward.x * 0.9, yM: site.structuralBaseYM, zM: center.z - inward.y * 0.9 };
      const to = { xM: center.x + inward.x * 1.2, zM: center.z + inward.y * 1.2 };
      const closed = resolveGroundWalk(prepared.world, from, to, new Set(), prepared.surfaces, 2, 0.6);
      expect(closed.blocked).toBe(true);
      const openKeys = new Set([siteDoorKey(b.id, leaf)]);
      const open = resolveGroundWalk(prepared.world, from, to, openKeys, prepared.surfaces, 2, 0.6);
      expect(open.blocked).toBe(false);
      expect(open.xM).toBeCloseTo(to.xM, 6);
      expect(open.zM).toBeCloseTo(to.zM, 6);
      expect(open.yM).toBeCloseTo(site.structuralBaseYM + metersFromFeet(SLAB_FT), 6);
      expect(doorPartForState(leaf, true).door?.id).toBe(leaf.door!.id);
      expect(site.rootDatumYM - open.yM).toBeGreaterThan(2);
      // A reachable bedroom is still private. The fixture explicitly opens
      // one source leaf for a geometry probe; no player entitlement follows.
      for (const privateLeaf of b.parts.filter(p => p.door?.privateRoomId !== undefined)) {
        const sourceDoor = placed.home.plan.floors[0].doors[privateLeaf.door!.index];
        const doorCenter = sitePartScenePosition(privateLeaf, t), f = placed.frame;
        const normal = { x: sourceDoor.openDir.nx * f.xAxis.x + sourceDoor.openDir.ny * f.depthAxis.x,
          z: sourceDoor.openDir.nx * f.xAxis.y + sourceDoor.openDir.ny * f.depthAxis.y };
        const approach = { xM: doorCenter.x - normal.x * 0.9, zM: doorCenter.z - normal.z * 0.9, yM: open.yM };
        const arrived = resolveGroundWalk(prepared.world, open, approach, openKeys, prepared.surfaces, 2, 0.6);
        expect(arrived.blocked).toBe(false);
        expect(arrived.xM).toBeCloseTo(approach.xM, 6);
        expect(arrived.zM).toBeCloseTo(approach.zM, 6);
        const inside = { xM: doorCenter.x + normal.x * 1.5, zM: doorCenter.z + normal.z * 1.5 };
        expect(resolveGroundWalk(prepared.world, arrived, inside, openKeys, prepared.surfaces, 2, 0.6).blocked).toBe(true);
        const thisOpen = new Set([...openKeys, siteDoorKey(b.id, privateLeaf)]);
        const entered = resolveGroundWalk(prepared.world, arrived, inside, thisOpen, prepared.surfaces, 2, 0.6);
        expect(entered.blocked).toBe(false);
        expect(entered.xM).toBeCloseTo(inside.xM, 6);
        expect(entered.zM).toBeCloseTo(inside.zM, 6);
        expect(entered.yM).toBeCloseTo(open.yM, 6);
      }
    }
  });

  it('binds support and solids to the returned live owner only while both matching mounts remain', () => {
    const input = fixture(), c = input.candidate, [xM, yM, zM] = c.approach.outsideFootM;
    let live: ExcavatedLiveSource | undefined;
    const prepared = prepareExcavatedHomeSites({ ...input, liveSource: () => live });
    input.mount.key = prepared.geometryKey;
    const surfaces = prepared.surfaces, from = { xM, yM, zM }, to = { xM, zM: zM + 0.1 };
    expect(surfaces.supportReadyAt!(xM, zM)).toBe(false);
    expect(resolveGroundWalk(prepared.world, from, to, new Set(), surfaces, 2, 0.6)).toMatchObject({ ...from, blocked: true });
    live = { volume: VoxelVolume.fromSnapshot(c.volume.snapshot()), originM: [...c.originM], cellM: c.cellM,
      cellsPerEdge: c.volume.cells, cellsY: c.volume.cellsY, candidateKey: c.candidateKey, sourceKey: c.sourceKey,
      sourceRevision: c.sourceRevision, meshRecipe: 'excavated-worked-v1' };
    expect(surfaces.supportReadyAt!(xM, zM)).toBe(true);
    expect(surfaces.surfaceHeightsAt(xM, zM)).toContain(yM);
    const passed = resolveGroundWalk(prepared.world, from, to, new Set(), surfaces, 2, 0.6);
    expect(passed.blocked).toBe(false); expect(passed.zM).toBeCloseTo(to.zM, 6);
    const at = [xM, yM + 1, zM].map((v, axis) => Math.floor((v - c.originM[axis]) / c.cellM));
    expect(c.volume.get(at[0], at[1], at[2])).toBe(Material.Air);
    live.volume.set(at[0], at[1], at[2], Material.Granite);
    expect(surfaces.intersectsBody({ xM, yM: yM + 0.1, zM }, 0.6, 1.9)).toBe(true);
    expect(resolveGroundWalk(prepared.world, from, to, new Set(), surfaces, 2, 0.6).blocked).toBe(true);
    expect(c.volume.get(at[0], at[1], at[2])).toBe(Material.Air);
    live.volume.set(at[0], at[1], at[2], Material.Air);
    const good = live;
    for (const changed of [{ ...good, sourceRevision: 'stale' }, { ...good, candidateKey: 'stale' },
      { ...good, meshRecipe: undefined }, { ...good, originM: [good.originM[0] + 1, good.originM[1], good.originM[2]] as const },
      { ...good, cellsY: good.cellsY + 8 }]) {
      live = changed; expect(surfaces.supportReadyAt!(xM, zM)).toBe(false);
      expect(surfaces.surfaceHeightsAt(xM, zM)).toEqual([]);
      expect(surfaces.intersectsBody({ xM, yM, zM }, 0.6, 2)).toBe(true);
    }
    live = good; input.mount.key = 'stale-home';
    expect(surfaces.supportReadyAt!(xM, zM)).toBe(false);
    input.mount.key = prepared.geometryKey; expect(surfaces.supportReadyAt!(xM, zM)).toBe(true);
    live = undefined; expect(surfaces.supportReadyAt!(xM, zM)).toBe(false);
    expect(resolveGroundWalk(prepared.world, from, to, new Set(), surfaces, 2, 0.6)).toMatchObject({ ...from, blocked: true });
  });

  it('requires the exterior owner to share the furnished source heightfield identity', () => {
    const input = fixture();
    input.ground = { ...input.ground, cols: 64, rows: 64, heights: new Array(4096).fill(metersToHeight(metersFromFeet(8))) };
    const h = metersFromFeet(8), terrain = { positions: new Float32Array([0, h, 0, 128, h, 0, 0, h, 128, 128, h, 128]),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]), normals: new Float32Array(12), colors: new Float32Array(12) };
    const mounted = createMountedDeckWalkingSurfaces();
    mounted.updateLoaded([{ cx: 0, cy: 0, lod: 'full', bundle: { terrain } }] as unknown as Parameters<typeof mounted.updateLoaded>[0]);
    const c = input.candidate, live = { volume: VoxelVolume.fromSnapshot(c.volume.snapshot()), originM: c.originM, cellM: c.cellM, cellsPerEdge: c.volume.cells, cellsY: c.volume.cellsY,
      candidateKey: c.candidateKey, sourceKey: c.sourceKey, sourceRevision: c.sourceRevision, meshRecipe: 'excavated-worked-v1' };
    const exterior = { ground: input.ground, sourceKey: c.sourceKey, sourceRevision: c.sourceRevision, surfaces: mounted };
    const prepared = prepareExcavatedHomeSites({ ...input, liveSource: () => live, exteriorSource: () => exterior });
    input.mount.key = prepared.geometryKey;
    // This point is outside the volume, on the source's known plateau.
    expect(prepared.surfaces.supportReadyAt!(60, 60)).toBe(true);
    exterior.ground = { ...input.ground, heights: input.ground.heights.slice() };
    expect(prepared.surfaces.supportReadyAt!(60, 60)).toBe(false);
    exterior.ground = input.ground; expect(prepared.surfaces.supportReadyAt!(60, 60)).toBe(true);
    input.mount.key = undefined; expect(prepared.surfaces.supportReadyAt!(60, 60)).toBe(false);
  });

  it('refuses stale source frames, duplicate sites and displaced entrances without replacing accepted buildings', () => {
    const input = fixture();
    input.planOriginM = [1, 0, 0];
    expect(() => prepareExcavatedHomeSites(input)).toThrow('source mismatch');
    input.planOriginM = [0, 0, 0];
    input.siteRefs.set(9, { id: 'existing-site:7', role: 'house' });
    expect(() => prepareExcavatedHomeSites(input)).toThrow('already established');
    input.siteRefs.set(9, { id: 'existing-site:9', role: 'house' });
    input.proposal.homes[0].frame.originFt.x += 1;
    expect(() => prepareExcavatedHomeSites(input)).toThrow('chamber opening');
    expect(input.ground.buildings).toEqual([]);
  });
});
