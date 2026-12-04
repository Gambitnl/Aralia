/** Choose an explicit cellar lining from the building's existing regional
 * construction and means. Brick plinths support local brickwork; stone-based
 * kits support masonry with the existing finish tier. A pile house needs its
 * own ground/water strategy and cannot silently become a dry cellar.
 *
 * This returns a detached blueprint, preserving the household, rooms, goods,
 * stairs and above-ground kit. It does not certify earth pressure, bearing,
 * waterproofing or drainage. Those remain site/construction admission checks.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 13:24:43
 * Dependents: systems/world3d/buildingModels.ts, systems/worldforge/interior/renderBlueprintSvg.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BlueprintPlan, CellarConstruction } from './blueprintTypes';
import { buildingPlanSignature } from './buildingPlanSignature';
import type { MeshBox } from '../../world3d/buildingModels';
import { applyClimateKitFitness, type ClimateClass } from '../town/architectureStyle';
import { CONSTRUCTION_KITS } from '../town/buildingMaterials';
import { fnv1a } from '../seedPath';

export type CellarConstructionResult = { ok: true; plan: BlueprintPlan } |
  { ok: false; reason: 'unsupported-cellar' | 'missing-style' | 'invalid-climate' | 'unsuitable-building-kit' | 'pile-foundation' | 'source-mismatch' };

export function prepareCellarConstruction(plan: BlueprintPlan, climate: ClimateClass): CellarConstructionResult {
  if (!['temperate', 'cold', 'arid', 'marsh'].includes(climate)) return { ok: false, reason: 'invalid-climate' };
  if (!plan.floors.some(f => f.level === -1) || plan.floors.some(f => f.level < -1)) return { ok: false, reason: 'unsupported-cellar' };
  const style = plan.styleResolved;
  if (!style || !Object.hasOwn(CONSTRUCTION_KITS, style.familyId)) return { ok: false, reason: 'missing-style' };
  const construction = style.construction;
  const familyKits = CONSTRUCTION_KITS[style.familyId as keyof typeof CONSTRUCTION_KITS];
  if (!familyKits.some(kit => kit.id === construction.kitId) && !(plan.type === 'keep' && construction.kitId === 'keep-ashlar'))
    return { ok: false, reason: 'unsuitable-building-kit' };
  if (!['fieldstone', 'battered-stone', 'brick-plinth', 'stone-piers', 'timber-piles'].includes(construction.foundation))
    return { ok: false, reason: 'unsuitable-building-kit' };
  // Reuse the existing climate policy without rerolling or replacing the
  // building's above-ground kit just to make this cellar proposal fit.
  if (JSON.stringify(applyClimateKitFitness(style.familyId as keyof typeof CONSTRUCTION_KITS, climate, style.finishTier, construction)) !== JSON.stringify(construction))
    return { ok: false, reason: 'unsuitable-building-kit' };
  if (construction.foundation === 'timber-piles') return { ok: false, reason: 'pile-foundation' };
  const { cellarConstruction: existing, ...base } = plan;
  // Bind retaining geometry, not mutable furnishings or condition history.
  // The original full-plan signature remains provenance; it grants no rights.
  const geometrySignature = 'cellar-shape-v1:' + fnv1a(JSON.stringify({ buildingId: base.buildingId, type: base.type,
    widthFt: base.widthFt, depthFt: base.depthFt, siteOriginFt: base.siteOriginFt, footprintCells: base.footprintCells,
    masses: base.masses, stairs: base.stairs, floors: base.floors.map(f => ({ level: f.level,
      rooms: f.rooms.map(r => r.cells), walls: f.walls, wallRuns: f.wallRuns, doors: f.doors, windows: f.windows })) })).toString(36);
  if (existing && !/^blueprint-v1:[a-z0-9]+$/.test(existing.sourcePlanSignature)) return { ok: false, reason: 'source-mismatch' };
  const brick = construction.foundation === 'brick-plinth';
  const existingStone = construction.wallMaterial === 'rubble-stone' || construction.wallMaterial === 'dressed-stone' || construction.wallMaterial === 'limewashed-stone';
  const material: CellarConstruction['wallMaterial'] = brick ? 'brick-masonry' : existingStone ? construction.wallMaterial as CellarConstruction['wallMaterial'] :
    style.finishTier === 'wealthy' ? 'limewashed-stone' : 'rubble-stone';
  const colors = { 'brick-masonry': '#a46d53', 'rubble-stone': '#847e70', 'dressed-stone': '#969184', 'limewashed-stone': '#cec8b8' };
  const profile: CellarConstruction = { recipe: 'lined-cellar-v1', sourcePlanSignature: existing?.sourcePlanSignature ?? buildingPlanSignature(base), geometrySignature,
    climate, familyId: style.familyId, kitId: construction.kitId, finishTier: style.finishTier,
    wallMaterial: material, floorMaterial: brick ? 'brick-paving' : 'stone-flags',
    wallColorHex: colors[material], floorColorHex: brick ? '#946247' : '#817b6e',
    wallThicknessFt: brick ? 1.5 : 2, footingDepthFt: 1, footingProjectionFt: .5, beddingDepthFt: .5 };
  if (existing && JSON.stringify(existing) !== JSON.stringify(profile)) return { ok: false, reason: 'source-mismatch' };
  return { ok: true, plan: existing ? plan : { ...plan, cellarConstruction: profile } };
}

/** An explicit saved recipe must reproduce exactly. Never discard it or
 * regenerate another profile after a plan, family or finish has changed. */
export function requireCellarConstruction(plan: BlueprintPlan): CellarConstruction | undefined {
  if (!plan.cellarConstruction) return undefined;
  const checked = prepareCellarConstruction(plan, plan.cellarConstruction.climate);
  if (!checked.ok || checked.plan !== plan) throw Error('Cellar construction no longer matches its source blueprint');
  return plan.cellarConstruction;
}

/** One physical recipe in plan feet, shared by all mesh/part readers. Growing
 * retaining walls outward preserves rooms and door widths; supporting mineral
 * beds stay below the old slabs and never fill stair holes. This specifies
 * construction geometry, not an engineering or site-suitability approval. */
export function cellarConstructionBoxes(profile: CellarConstruction, boxes: readonly MeshBox[], baseZ: number, storeyFt: number): MeshBox[] {
  return boxes.flatMap(original => {
    if (original.kind === 'floor') {
      return [{ ...original, kind: 'foundation' as const, z0: original.z0 - profile.beddingDepthFt,
        h: profile.beddingDepthFt, cellarRole: 'bedding' as const, cellarMaterial: 'gravel' as const },
      { ...original, cellarRole: 'floor' as const, cellarMaterial: profile.floorMaterial }];
    }
    if (original.wallKind !== 'outer') return [original];
    const nx = original.nx ?? 0, ny = original.ny ?? 0;
    if (Math.abs(nx) + Math.abs(ny) !== 1) throw Error('Cellar lining needs the canonical outward wall normal');
    const oldThickness = nx ? original.w : original.d;
    const thickness = Math.max(oldThickness, profile.wallThicknessFt, storeyFt * .2), grow = thickness - oldThickness;
    const wall: MeshBox = { ...original, x: original.x + nx * grow / 2, y: original.y + ny * grow / 2,
      w: nx ? thickness : original.w, d: ny ? thickness : original.d,
      cellarRole: 'lining-wall', cellarMaterial: profile.wallMaterial };
    if (Math.abs(wall.z0 - baseZ) > 1e-7) return [wall];
    return [{ ...wall, kind: 'foundation' as const, w: wall.w + profile.footingProjectionFt * 2,
      d: wall.d + profile.footingProjectionFt * 2, h: profile.footingDepthFt, z0: baseZ - profile.footingDepthFt,
      cellarRole: 'footing' as const }, wall];
  });
}
