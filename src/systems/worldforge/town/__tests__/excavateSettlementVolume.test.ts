/** A real volume opening must retain roofs, original terrain and supported feet. */
import { describe, expect, it, vi } from 'vitest';
import { feetFromMeters, metersFromFeet } from '../../units';
import { fillBubbleFromGround, groundSource } from '../../terrain/groundVolumeFromWorld';
import { Material, VoxelVolume } from '../../terrain/voxelVolume';
import { columnSpans } from '../../terrain/volumeSurface';
import { meshCellRange } from '../../terrain/surfaceNets';
import { meshExcavatedVolume } from '../../terrain/excavatedVolumeMesh';
import { createDeckSupportQueryFromMesh } from '../../../world3d/deckGeometry';
import { proposeExcavatedSettlement } from '../excavatedSettlement';
import { excavateSettlementVolume, type ExcavationVolumeInput } from '../excavateSettlementVolume';
import { createExcavatedWalkingSurfaces } from '../../../world3d/excavatedWalkingSurfaces';
import { resolveGroundWalk } from '../../../world3d/groundBuildingMotion';
import { metersToHeight } from '../../../world3d/config';
import type { GroundWorld } from '../../bridge/groundChunkLoader';

function fixture(twoHomes = false, seed = 42): ExcavationVolumeInput {
  const fill = fillBubbleFromGround(groundSource((_, z) => metersFromFeet(z < metersFromFeet(10) ? -10 : 8)),
    metersFromFeet(twoHomes ? 40 : 24), metersFromFeet(twoHomes ? 40 : 24), metersFromFeet(twoHomes ? 96 : 64), metersFromFeet(1),
    [{ substance: Material.Granite, depthM: Infinity }]);
  const outsideX = metersFromFeet(45), outsideZ = metersFromFeet(6);
  const x = Math.floor((outsideX - fill.originM[0]) / fill.cellM), z = Math.floor((outsideZ - fill.originM[2]) / fill.cellM);
  // Derive the floor from the retained volume, not the analytic heightfield:
  // filling quantizes its top, and accepted feet must use the actual surface.
  const floor = columnSpans(fill, x, z)[0].floorY;
  const generated = proposeExcavatedSettlement({ seedPath: `wf:${seed}/mountain:1`, siteSourceKey: 'cliff-fixture',
    rockEnvelope: { x: 0, y: 20, width: 90, height: 80, bottomElevationFt: -30, topElevationFt: 20 },
    floorElevationFt: feetFromMeters(floor), passageWidthFt: 10, passageHeightFt: 10, rockMarginFt: 5,
    buildings: [{ buildingId: 7, identityKey: 'same-home', widthFt: 20, depthFt: 20, clearHeightFt: 10 },
      ...(twoHomes ? [{ buildingId: 8, identityKey: 'other-home', widthFt: 20, depthFt: 15, clearHeightFt: 10 }] : [])] });
  if (!generated.ok) throw new Error(generated.reason);
  return { proposal: generated.proposal, ground: { ...fill, sourceKey: 'cliff-fixture', revision: 'source:1' },
    planOriginM: [0, 0, 0], outsideFootM: [outsideX, floor, outsideZ], body: { radiusM: 0.6, heightM: 2 },
    maxVolumeCells: 1_000_000, maxVoxelVisits: 1_000_000, maxCutVoxels: 250_000 };
}

function candidateFor(input = fixture()) {
  const result = excavateSettlementVolume(input);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.candidate;
}

describe('detached settlement excavation', () => {
  it('renders all six exact solid boundaries with outward winding and retained material identities', () => {
    const volume = new VoxelVolume(8, 16);
    volume.set(0, 0, 0, Material.Granite);
    volume.set(1, 0, 0, Material.Limestone);
    const target = { volume, originM: [10, -2, 20] as const, cellM: 0.5 };
    const result = meshExcavatedVolume(target);
    if (!result.ok) throw new Error(result.reason);
    const m = result.mesh;
    expect(new Set(m.materials)).toEqual(new Set([Material.Granite, Material.Limestone]));
    expect(m.materials).toHaveLength(10); // Shared solid face is hidden; distinct substances are not merged.
    const directions = new Set<string>();
    for (let i = 0; i < m.indices.length; i += 3) {
      const a = m.indices[i] * 3, b = m.indices[i + 1] * 3, c = m.indices[i + 2] * 3;
      const ab = [0, 1, 2].map(k => m.positions[b + k] - m.positions[a + k]);
      const ac = [0, 1, 2].map(k => m.positions[c + k] - m.positions[a + k]);
      const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
      const normal = Array.from(m.normals.slice(a, a + 3));
      expect(cross.reduce((sum, value, k) => sum + value * normal[k], 0)).toBeGreaterThan(0);
      directions.add(normal.join(','));
    }
    expect(directions.size).toBe(6);
    for (let axis = 0; axis < 3; axis++) {
      const coordinates = Array.from(m.positions).filter((_, i) => i % 3 === axis);
      expect(Math.min(...coordinates)).toBe(target.originM[axis]);
      expect(Math.max(...coordinates)).toBe(target.originM[axis] + (axis === 0 ? 1 : 0.5));
    }
    const get = vi.spyOn(volume, 'get');
    expect(meshExcavatedVolume(target, 1)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(get).not.toHaveBeenCalled();
    expect(meshExcavatedVolume(target, 100_000, 1)).toEqual({ ok: false, reason: 'budget-exceeded' });
  });

  it('cuts an actual exterior-to-gallery opening while retaining original source bytes and rock above', () => {
    const input = fixture(), before = input.ground.volume.snapshot();
    const candidate = candidateFor(input);
    expect(candidate.volume).not.toBe(input.ground.volume);
    expect(input.ground.volume.snapshot()).toEqual(before);
    expect(candidate.changedCells).toBeGreaterThan(0);
    expect(candidate.removedByMaterial[Material.Granite]).toBe(candidate.changedCells);
    expect(candidate.removedVolumeM3).toBe(candidate.changedCells * input.ground.cellM ** 3);
    const x = Math.floor((metersFromFeet(45) - candidate.originM[0]) / candidate.cellM);
    const z = Math.floor((metersFromFeet(30) - candidate.originM[2]) / candidate.cellM);
    const spans = columnSpans(candidate, x, z);
    expect(spans).toHaveLength(2);
    expect(spans[0].ceilY).toBe(Infinity);
    expect(spans[1].floorY).toBeCloseTo(input.outsideFootM[1], 8);
    expect(spans[1].ceilY).toBeGreaterThan(spans[1].floorY + input.body.heightM);
    const mesh = meshCellRange(candidate.volume, candidate.cellM, candidate.originM, () => [0.3, 0.3, 0.3]);
    expect(mesh.triangles).toBeGreaterThan(0);
    expect([...mesh.positions].every(Number.isFinite)).toBe(true);
    // Natural-rock smoothing is intentionally preserved, but does not satisfy
    // this exact worked-floor contract. Keep the distinction observable.
    const smoothed = createDeckSupportQueryFromMesh(mesh).surfaceHeightsAt(metersFromFeet(45), metersFromFeet(30));
    expect(smoothed.some(y => Math.abs(y - spans[1].floorY) < 1e-5)).toBe(false);
    const exact = meshExcavatedVolume(candidate);
    if (!exact.ok) throw new Error(exact.reason);
    const drawn = createDeckSupportQueryFromMesh(exact.mesh).surfaceHeightsAt(metersFromFeet(45), metersFromFeet(30));
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toBeCloseTo(spans[1].floorY, 5);
    expect(drawn[1]).toBeCloseTo(spans[0].floorY, 5);
    expect(exact.mesh.triangles).toBeLessThan(mesh.triangles);
    expect(input.ground.volume.snapshot()).toEqual(before);
    // Both branch sides and changed ordering must remain physical, not just
    // the first left-hand chamber from one attractive seed.
    const sides = new Set<number>();
    for (const seed of [41, 42, 43]) {
      const varied = fixture(true, seed), excavated = candidateFor(varied);
      expect(excavated.chamberRoutes.map(route => route.buildingId).sort()).toEqual([7, 8]);
      for (const route of excavated.chamberRoutes) {
        sides.add(Math.sign(route.pointsM.at(-1)![0] - varied.outsideFootM[0]));
      }
      expect(varied.proposal.buildings.map(building => building.identityKey).sort()).toEqual(['other-home', 'same-home']);
    }
    expect(sides).toEqual(new Set([-1, 1]));
  });

  it('feeds lower floors and solid ceilings into the existing supported-walking solver', () => {
    const input = fixture(), candidate = candidateFor(input);
    let mounted: string | undefined = candidate.candidateKey;
    const walking = createExcavatedWalkingSurfaces(candidate, () => mounted);
    const from = { xM: input.outsideFootM[0], yM: input.outsideFootM[1], zM: input.outsideFootM[2] };
    const to = { xM: candidate.approach.insideFootM[0], zM: candidate.approach.insideFootM[2] };
    const ground = { cols: 1, rows: 1, heights: [metersToHeight(20)], buildings: [] } as unknown as GroundWorld;
    const moved = resolveGroundWalk(ground, from, to, new Set(), walking, input.body.heightM, input.body.radiusM);
    expect(moved.blocked).toBe(false);
    expect(moved.yM).toBeCloseTo(from.yM, 8);
    expect(moved.zM).toBeCloseTo(to.zM, 8);
    const floors = walking.surfaceHeightsAt(to.xM, to.zM);
    expect(floors.length).toBe(2);
    expect(walking.intersectsBody({ ...to, yM: from.yM + 0.22 }, 0.6, 2)).toBe(false);
    expect(walking.intersectsBody({ ...to, yM: from.yM + 2.5 }, 0.6, 2)).toBe(true);
    expect(walking.intersectsBody({ ...to, xM: Infinity, yM: from.yM }, 0.6, 2)).toBe(true);
    expect(walking.intersectsBody({ ...to, yM: NaN }, 0.6, 2)).toBe(true);
    expect(walking.intersectsBody({ ...to, yM: from.yM }, -1, 2)).toBe(true);
    expect(candidate.chamberRoutes.map(route => route.buildingId)).toEqual([7]);
    const geometry = meshExcavatedVolume(candidate);
    if (!geometry.ok) throw new Error(geometry.reason);
    const drawn = createDeckSupportQueryFromMesh(geometry.mesh);
    for (const route of candidate.chamberRoutes) {
      let accepted = { xM: route.pointsM[0][0], yM: route.pointsM[0][1], zM: route.pointsM[0][2] };
      for (const p of route.pointsM.slice(1)) {
        const next = resolveGroundWalk(ground, accepted, { xM: p[0], zM: p[2] }, new Set(), walking, input.body.heightM, input.body.radiusM);
        expect(next.blocked).toBe(false);
        expect(next.xM).toBeCloseTo(p[0], 6);
        expect(next.yM).toBeCloseTo(p[1], 6);
        expect(next.zM).toBeCloseTo(p[2], 6);
        expect(drawn.surfaceHeightsAt(next.xM, next.zM).some(y => Math.abs(y - next.yM) < 1e-5)).toBe(true);
        expect(drawn.intersectsBody(next, input.body.radiusM, input.body.heightM)).toBe(false);
        accepted = next;
      }
    }
    mounted = undefined;
    expect(walking.surfaceHeightsAt(to.xM, to.zM)).toEqual([]);
    expect(walking.supportReadyAt!(to.xM, to.zM)).toBe(false);
    expect(walking.intersectsBody({ ...to, yM: from.yM }, 0.6, 2)).toBe(true);
  });

  it.each([Material.Air, Material.Water])('refuses a hidden approach defect made of material%s', material => {
    const input = fixture(), g = input.ground;
    const p = [input.outsideFootM[0], input.outsideFootM[1] + 1, metersFromFeet(12)];
    const c = p.map((v, a) => Math.floor((v - g.originM[a]) / g.cellM));
    g.volume.set(c[0], c[1], c[2], material);
    const before = g.volume.snapshot();
    expect(excavateSettlementVolume(input)).toMatchObject({ ok: false, reason: 'unsuitable-approach-material' });
    expect(g.volume.snapshot()).toEqual(before);
  });

  it.each([Material.Hardpan, Material.Gravel])('retains original outdoor material%s but rejects it as an unlined wall or ceiling', material => {
    const input = fixture(), g = input.ground;
    const floor = Math.round((input.outsideFootM[1] - g.originM[1]) / g.cellM);
    for (let z = 0; z < g.volume.cells; z++) for (let x = 0; x < g.volume.cells; x++) {
      const spans = columnSpans(g, x, z);
      if (spans[0]?.floorY === input.outsideFootM[1]) g.volume.set(x, floor - 1, z, material);
    }
    const before = g.volume.snapshot(), result = excavateSettlementVolume(input);
    expect(result.ok).toBe(true); expect(g.volume.snapshot()).toEqual(before);
    if (result.ok) expect(result.candidate.removedByMaterial[material]).toBeUndefined();
    const p = [input.outsideFootM[0], input.outsideFootM[1] + 1, metersFromFeet(12)];
    const c = p.map((v, a) => Math.floor((v - g.originM[a]) / g.cellM));
    g.volume.set(c[0], c[1], c[2], material);
    expect(excavateSettlementVolume(input)).toMatchObject({ ok: false, reason: 'unsuitable-approach-material' });
  });

  it('refuses budgets before allocating a new source, and refuses unsupported floors rather than snapping', () => {
    const input = fixture();
    const snapshot = vi.spyOn(input.ground.volume, 'snapshot');
    input.maxVolumeCells = 1;
    expect(excavateSettlementVolume(input)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(snapshot).not.toHaveBeenCalled();
    input.maxVolumeCells = 1_000_000;
    input.proposal.entrance.elevationFt += 0.2;
    for (const space of input.proposal.spaces) space.floorElevationFt += 0.2;
    expect(excavateSettlementVolume(input)).toEqual({ ok: false, reason: 'unaligned-floor' });
    expect(snapshot).not.toHaveBeenCalled();
  });
});
