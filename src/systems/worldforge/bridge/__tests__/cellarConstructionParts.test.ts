/** Actual supporting parts, not decorative foundation trim or engineering
 * approval. Render/mount, ground/water suitability and gameplay remain separate. */
import { describe, expect, it } from 'vitest';
import { generateBuilding } from '../../interior/generateBuilding';
import { prepareCellarConstruction } from '../../interior/cellarConstruction';
import { buildInteriorParts } from '../interiorParts';
import { rootSeedPath } from '../../seedPath';
import { buildBuildingMeshData } from '../../../world3d/buildingModels';
import { buildingSceneModel } from '../../../world3d/buildingSceneModel';

function fixture() {
  const plan = generateBuilding({ buildingId: 6, type: 'cottage', seedPath: rootSeedPath(7), storeys: 2, basement: true,
    maxWidthFt: 60, maxDepthFt: 80, style: { cultureType: 'Generic', climate: 'temperate', wealth: 'common', ageBand: 'old' } });
  const plot = { id: 6, role: 'house', storeys: 2, buildingType: 'cottage' as const,
    footprint: [[0, 0], [60, 0], [60, 80], [0, 80]] as [number, number][] };
  const result = prepareCellarConstruction(plan, 'temperate'); if (!result.ok) throw Error(result.reason);
  return { plan, lined: result.plan, bake: (p = plan) => buildInteriorParts(plot, rootSeedPath(7), 6.096, [], p) };
}
describe('explicit cellar physical construction', () => {
  it('keeps omitted plans exact and changes no above-ground, door, stair or furniture geometry', () => {
    const f = fixture(), before = structuredClone(f.plan), original = f.bake(), next = f.bake(f.lined);
    expect(f.bake()).toEqual(original); expect(f.plan).toEqual(before);
    expect(original.some(p => p.cellarRole)).toBe(false);
    expect(next.filter(p => (p.baseY ?? 0) >= 0)).toEqual(original.filter(p => (p.baseY ?? 0) >= 0));
    const protectedParts = (parts: typeof original) => parts.filter(p => p.door || p.furnishing || p.stairSolid);
    expect(protectedParts(next)).toEqual(protectedParts(original));
    const slabs = (parts: typeof original) => parts.filter(p => p.walkSurface === 'floor').map(p => [p.x, p.z, p.w, p.d, p.baseY ?? 0, p.h]);
    expect(slabs(next)).toEqual(slabs(original));
  });
  it('builds real outward lining walls, footings and bedding below unchanged slab tops', () => {
    const f = fixture(), original = f.bake(), next = f.bake(f.lined);
    const walls = original.filter(p => p.tag === 'exterior' && (p.baseY ?? 0) < 0), lined = next.filter(p => p.cellarRole === 'lining-wall');
    expect(lined.length).toBe(walls.length); expect(lined.length).toBeGreaterThan(0);
    lined.forEach((p, i) => {
      const old = walls[i], dx = p.x - old.x, dz = p.z - old.z;
      expect(p.wallMaterial).toBe(f.lined.cellarConstruction!.wallMaterial);
      if (Math.abs(dx) > 1e-8) expect(p.x - Math.sign(dx) * p.w / 2).toBeCloseTo(old.x - Math.sign(dx) * old.w / 2, 9);
      if (Math.abs(dz) > 1e-8) expect(p.z - Math.sign(dz) * p.d / 2).toBeCloseTo(old.z - Math.sign(dz) * old.d / 2, 9);
      expect(Math.abs(dx) + Math.abs(dz)).toBeGreaterThan(0);
    });
    const footings = next.filter(p => p.cellarRole === 'footing'), bedding = next.filter(p => p.cellarRole === 'bedding');
    expect(footings.length).toBeGreaterThan(0); expect(bedding.length).toBeGreaterThan(0);
    for (const p of footings) { expect(p.tag).toBe('exterior'); expect((p.baseY ?? 0) + p.h).toBeCloseTo(-3.048, 9); }
    for (const p of bedding) { expect(p.cellarMaterial).toBe('gravel'); expect((p.baseY ?? 0) + p.h).toBeCloseTo(-3.048, 9); }
    expect(next.filter(p => p.cellarRole === 'floor').every(p => p.cellarMaterial === f.lined.cellarConstruction!.floorMaterial)).toBe(true);
    const canonical = buildBuildingMeshData(f.lined).floors.find(f => f.level === -1)!.boxes;
    expect(canonical.filter(b => b.cellarRole === 'footing')).toHaveLength(footings.length);
    expect(canonical.filter(b => b.cellarRole === 'bedding')).toHaveLength(bedding.length);
    const scene = buildingSceneModel(f.lined, { upToLevel: -1, hour: 12 });
    expect(scene.boxes.filter(b => b.cellarRole === 'lining-wall')).toHaveLength(lined.length);
    expect(scene.boxes.filter(b => b.cellarRole === 'lining-wall').every(b => b.color === f.lined.cellarConstruction!.wallColorHex)).toBe(true);
    expect(scene.materialTextures!.cellarWall).not.toBe(scene.materialTextures!.wall);
  });
  it('refuses a changed explicit recipe at the ordinary bake boundary', () => {
    const f = fixture(), altered = structuredClone(f.lined); altered.cellarConstruction!.wallThicknessFt = .1;
    expect(() => f.bake(altered)).toThrow('Cellar construction no longer matches');
  });
});
