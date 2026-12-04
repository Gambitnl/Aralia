// @vitest-environment node
/** Rotated geometry protocol fixtures; no constructed or inhabited world claim. */
import { describe, expect, it } from 'vitest';
import { excavatedPlanFrame, type ExcavatedQuarterTurn } from '../excavatedPlanFrame';
import { Material, VoxelVolume } from '../../terrain/voxelVolume';
import { proposeInhabitedExcavatedSettlement } from '../inhabitedExcavatedSettlement';
import { excavateSettlementVolume } from '../excavateSettlementVolume';
import { prepareExcavatedHomeSites } from '../../../world3d/excavatedHomeSites';
import { metersToHeight } from '../../../world3d/config';
import { resolveGroundWalk } from '../../../world3d/groundBuildingMotion';
import { siteDoorKey, siteOrientationFromQuad, sitePartScenePosition } from '../../bridge/sitePartTransform';
import type { GroundWorld } from '../../bridge/groundChunkLoader';

const origins = [[20, 0, 20], [20, 0, 60], [60, 0, 60], [60, 0, 20]] as const;
function fixture(q: ExcavatedQuarterTurn) {
  const frame = excavatedPlanFrame(origins[q], q), volume = new VoxelVolume(80, 48);
  for (let z = 0; z < 80; z++) for (let x = 0; x < 80; x++) {
    const plan = frame.inverseMeters([x + .5, 0, z + .5]), top = plan[2] >= 3.048 ? 24 : 16;
    for (let y = 0; y < top; y++) volume.set(x, y, z, Material.Granite);
  }
  const ground = { volume, originM: [0, -16, 0] as const, cellM: 1, cellHM: 1, sourceKey: 'turned-cliff', revision: 'fixture:1' };
  const input = { seedPath: 'wf:42/turn:home', siteSourceKey: ground.sourceKey,
    rockEnvelope: { x: 0, y: 20, width: 140, height: 120, bottomElevationFt: -30, topElevationFt: 30 },
    floorElevationFt: 0, passageWidthFt: 10, passageHeightFt: 10, rockMarginFt: 5,
    planOriginM: origins[q], planQuarterTurns: q, ground, maxVoxelVisits: 1_000_000,
    homes: [{ buildingId: 7, type: 'cottage' as const, maxWidthFt: 80, maxDepthFt: 150, clearHeightFt: 10,
      body: { walkingWidthM: 1.2, heightM: 2 }, ageByTag: { 'child:0': 4, 'child:1': 10 }, household: { homeId: 'turned-family', trade: 'miner', worksAtHome: false, wealth: 'common' as const,
        slots: [{ tag: 'head', role: 'head' as const, ageBand: 'adult' as const }, { tag: 'spouse', role: 'spouse' as const, ageBand: 'adult' as const },
          { tag: 'child:0', role: 'child' as const, ageBand: 'child' as const }, { tag: 'child:1', role: 'child' as const, ageBand: 'child' as const }] } }] };
  return { input, frame, ground };
}
describe('one excavation plan frame across geometry owners', () => {
  it('uses exact proper axes, inverse points and ordered bounds for all four orientations', () => {
    for (const q of [0, 1, 2, 3] as const) {
      const f = excavatedPlanFrame([123.25, -4, 82.5], q), x = f.offsetMeters(1, 0, 0), z = f.offsetMeters(0, 0, 1);
      expect(x[0] * z[2] - x[2] * z[0]).toBe(1);
      f.inverseMeters(f.point(10, 5, 20)).forEach((v, i) => expect(v).toBeCloseTo([3.048, 1.524, 6.096][i], 12));
      const b = f.boundsFeet([0, 0, 0], [10, 10, 20]);
      expect(b.min.every((v, i) => v <= b.max[i])).toBe(true);
    }
    expect(() => excavatedPlanFrame([0, 0, 0], 4 as never)).toThrow('Invalid excavation plan frame');
  });
  it.each([0, 1, 2, 3] as const)('keeps surveyed/cut rock, routes and the actual furnished door coherent at turn %i', q => {
    const { input, frame, ground } = fixture(q), original = ground.volume.snapshot();
    const layout = proposeInhabitedExcavatedSettlement(input);
    expect(layout.ok, JSON.stringify(layout.ok ? 'proposal' : layout)).toBe(true);
    if (!layout.ok) throw Error(layout.reason);
    const cut = excavateSettlementVolume({ proposal: layout.proposal.settlement, ground, planOriginM: input.planOriginM,
      planQuarterTurns: q, outsideFootM: frame.point(70, 0, 6), body: { radiusM: .6, heightM: 2 }, maxVoxelVisits: 1_000_000 });
    expect(cut.ok, JSON.stringify(cut.ok ? 'cut' : cut)).toBe(true);
    if (!cut.ok) throw Error(cut.reason);
    expect(ground.volume.snapshot()).toEqual(original);
    expect(JSON.parse(cut.candidate.candidateKey).planQuarterTurns).toBe(q || undefined);
    const world = { cols: 1, rows: 1, heights: [metersToHeight(8)], buildings: [], props: [] } as unknown as GroundWorld;
    let mounted: string | undefined;
    const prepared = prepareExcavatedHomeSites({ proposal: layout.proposal, candidate: cut.candidate, ground: world,
      planOriginM: input.planOriginM, planQuarterTurns: q, siteRefs: new Map([[7, { id: 'turned-site', role: 'house' }]]), mountedGeometryKey: () => mounted });
    mounted = prepared.geometryKey;
    const site = prepared.sites[0], placed = layout.proposal.homes[0], b = site.building;
    expect(placed.home.plan.household!.slots).toHaveLength(4);
    expect(site.manifests.every(m => m.ownerHomeId === 'turned-family')).toBe(true);
    // Production door metadata uses its source index rather than inventing a
    // second entrance marker for this rotated fixture.
    const entryIndex = placed.home.plan.floors[0].doors.findIndex(d => d.isEntry);
    const door = b.parts.find(p => p.door?.index === entryIndex)!;
    const center = sitePartScenePosition(door, { ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM, surfaceY: site.rootDatumYM });
    const inward = frame.offsetMeters(placed.frame.depthAxis.x, 0, placed.frame.depthAxis.y);
    const from = { xM: center.x - inward[0] * .9, yM: site.structuralBaseYM, zM: center.z - inward[2] * .9 };
    const to = { xM: center.x + inward[0] * 1.2, zM: center.z + inward[2] * 1.2 };
    expect(resolveGroundWalk(prepared.world, from, to, new Set(), prepared.surfaces, 2, .6).blocked).toBe(true);
    const passed = resolveGroundWalk(prepared.world, from, to, new Set([siteDoorKey(b.id, door)]), prepared.surfaces, 2, .6);
    expect(passed.blocked).toBe(false); expect(passed.xM).toBeCloseTo(to.xM, 6); expect(passed.zM).toBeCloseTo(to.zM, 6);
    expect(b.parts.some(p => p.door?.privateRoomId !== undefined)).toBe(true);
    if (q) expect(() => prepareExcavatedHomeSites({ proposal: layout.proposal, candidate: cut.candidate, ground: world,
      planOriginM: input.planOriginM, siteRefs: new Map([[7, { id: 'turned-site', role: 'house' }]]), mountedGeometryKey: () => mounted })).toThrow('source mismatch');
  });
});
