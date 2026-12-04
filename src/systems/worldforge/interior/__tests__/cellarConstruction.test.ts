/** Explicit material proposals preserve prior sources and household layouts.
 * This does not approve bearing, drainage, source migration or live mounting. */
import { describe, expect, it } from 'vitest';
import { generateBuilding } from '../generateBuilding';
import { buildingPlanSignature } from '../buildingSource';
import { prepareCellarConstruction, requireCellarConstruction } from '../cellarConstruction';
import { rootSeedPath } from '../../seedPath';
import { resolveBuildingConstruction, type ArchitectureFamilyId } from '../../town/buildingMaterials';
import type { BlueprintPlan, BriefWealth, ConstructionKitId } from '../blueprintTypes';

function base(wealth: BriefWealth = 'common', cultureType = 'Generic'): BlueprintPlan {
  return generateBuilding({ buildingId: 6, type: 'cottage', seedPath: rootSeedPath(7), storeys: 1, basement: true,
    maxWidthFt: 60, maxDepthFt: 80, style: { cultureType, climate: 'temperate', wealth, ageBand: 'old' } });
}
function withKit(plan: BlueprintPlan, kitId: ConstructionKitId): BlueprintPlan {
  const style = plan.styleResolved!;
  // Ask the existing kit owner for complete real kits; do not fabricate a
  // hybrid roof/wall/foundation merely to exercise the cellar selector.
  for (let i = 0; i < 100; i++) {
    const construction = resolveBuildingConstruction({ familyId: style.familyId as ArchitectureFamilyId,
      wealth: style.finishTier, standaloneKey: 'cellar-kit-' + i });
    if (construction.kitId === kitId) return { ...plan, styleResolved: { ...style, construction } };
  }
  throw Error('Fixture could not find the requested regional kit');
}
describe('explicit cellar construction choices', () => {
  it('uses modest rubble and a wealthier finish without changing the surface kit or rooms', () => {
    for (const wealth of ['poor', 'wealthy'] as const) {
      const plan = withKit(base(wealth), 'temperate-frame-thatch'), before = structuredClone(plan), signature = buildingPlanSignature(plan);
      const result = prepareCellarConstruction(plan, 'temperate');
      expect(result.ok).toBe(true); if (!result.ok) throw Error(result.reason);
      expect(result.plan.cellarConstruction).toMatchObject({ wallMaterial: wealth === 'poor' ? 'rubble-stone' : 'limewashed-stone',
        floorMaterial: 'stone-flags', sourcePlanSignature: signature });
      expect(result.plan.styleResolved).toEqual(plan.styleResolved);
      expect(result.plan.floors).toEqual(plan.floors); expect(result.plan.stairs).toEqual(plan.stairs);
      expect(plan).toEqual(before); expect(plan.cellarConstruction).toBeUndefined();
      expect(buildingPlanSignature(result.plan)).not.toBe(signature);
    }
  });
  it('uses local brick where the regional kit already builds brick foundations', () => {
    const plan = withKit(base('common', 'River'), 'river-timber-tile'), result = prepareCellarConstruction(plan, 'temperate');
    expect(result.ok).toBe(true); if (!result.ok) throw Error(result.reason);
    expect(result.plan.cellarConstruction).toMatchObject({ familyId: 'riverHalfTimber', wallMaterial: 'brick-masonry', floorMaterial: 'brick-paving' });
    expect(result.plan.styleResolved!.construction.wallMaterial).toBe('timber-plaster');
  });
  it('retains the stone tradition already selected by a highland kit', () => {
    const plan = withKit(base('wealthy', 'Highland'), 'highland-ashlar-slate'), result = prepareCellarConstruction(plan, 'temperate');
    expect(result.ok).toBe(true); if (!result.ok) throw Error(result.reason);
    expect(result.plan.cellarConstruction!.wallMaterial).toBe('dressed-stone');
  });
  it('does not convert a pile house or silently remap an unsuitable surface kit', () => {
    const plan = withKit(base('common', 'Naval'), 'coastal-tarred-board-shingle');
    expect(prepareCellarConstruction(plan, 'temperate')).toEqual({ ok: false, reason: 'pile-foundation' });
    expect(prepareCellarConstruction(plan, 'arid')).toEqual({ ok: false, reason: 'unsuitable-building-kit' });
  });
  it('survives JSON and refuses source or recipe tampering instead of regenerating it', () => {
    const result = prepareCellarConstruction(withKit(base(), 'temperate-frame-thatch'), 'temperate');
    if (!result.ok) throw Error(result.reason);
    const restored = JSON.parse(JSON.stringify(result.plan)) as BlueprintPlan;
    expect(requireCellarConstruction(restored)).toEqual(result.plan.cellarConstruction);
    expect(prepareCellarConstruction(restored, 'temperate')).toEqual({ ok: true, plan: restored });
    const condition = structuredClone(restored);
    condition.floors[0].furnishings = [];
    if (condition.styleResolved?.weathering) condition.styleResolved.weathering.coverage *= .9;
    expect(requireCellarConstruction(condition)).toEqual(restored.cellarConstruction);
    restored.widthFt += 5;
    expect(() => requireCellarConstruction(restored)).toThrow('no longer matches');
    const tampered = structuredClone(result.plan); tampered.cellarConstruction!.footingDepthFt = 0;
    expect(() => requireCellarConstruction(tampered)).toThrow('no longer matches');
  });
  it('requires an actual cellar, known style and explicit climate', () => {
    const plan = base();
    expect(requireCellarConstruction(plan)).toBeUndefined();
    expect(prepareCellarConstruction({ ...plan, floors: plan.floors.filter(f => f.level >= 0) }, 'temperate'))
      .toEqual({ ok: false, reason: 'unsupported-cellar' });
    expect(prepareCellarConstruction({ ...plan, styleResolved: undefined }, 'temperate')).toEqual({ ok: false, reason: 'missing-style' });
    expect(prepareCellarConstruction(plan, undefined as never)).toEqual({ ok: false, reason: 'invalid-climate' });
  });
});
