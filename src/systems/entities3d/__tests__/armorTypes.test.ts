/**
 * @file armorTypes.test.ts — Unit tests for all 8 D&D 5e armor types driven by
 * `equippedItems` (`GG-625`) plus cloth-part assembly compatibility (`GG-623`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { registerAllParts } from '../parts';
import { gearFromEquippedItems, resolveArmorVisualType, type ArmorVisualType } from '../recipeFromCharacter';
import { generateEntityBlueprint } from '../generateEntityBlueprint';
import { assembleEntity, gameBodyOptions, gameGarmentOptions } from '../three/assembleEntity';
import { bakeCrowdArchetype } from '../three/crowdBake';
import type { Item } from '../../../types/items';

describe('equippedItems 8 armor types (GG-625)', () => {
  beforeAll(() => registerAllParts());

  const cases: Array<{ name: string; category: string; expectedType: ArmorVisualType; expectedPart: string }> = [
    { name: 'Plate Armor', category: 'Heavy', expectedType: 'plate', expectedPart: 'armorPlate' },
    { name: 'Chain Mail', category: 'Heavy', expectedType: 'chain', expectedPart: 'armorChain' },
    { name: 'Half Plate', category: 'Medium', expectedType: 'half_plate', expectedPart: 'armorHalfPlate' },
    { name: 'Breastplate', category: 'Medium', expectedType: 'half_plate', expectedPart: 'armorHalfPlate' },
    { name: 'Scale Mail', category: 'Medium', expectedType: 'scale', expectedPart: 'armorScale' },
    { name: 'Studded Leather', category: 'Light', expectedType: 'studded_leather', expectedPart: 'armorStuddedLeather' },
    { name: 'Leather Armor', category: 'Light', expectedType: 'leather', expectedPart: 'armorLeather' },
    { name: 'Padded Armor', category: 'Light', expectedType: 'padded', expectedPart: 'armorPadded' },
    { name: 'Hide Armor', category: 'Medium', expectedType: 'hide', expectedPart: 'armorHide' },
  ];

  it.each(cases)('maps $name ($category) to $expectedType ($expectedPart) and assembles cleanly', ({ name, category, expectedType, expectedPart }) => {
    const item = { id: name.toLowerCase().replace(/\s+/g, '_'), name, type: 'armor', armorCategory: category } as unknown as Item;
    expect(resolveArmorVisualType(item)).toBe(expectedType);

    const gear = gearFromEquippedItems({ Torso: item });
    expect(gear.map((g) => g.partId)).toContain(expectedPart);

    const bp = generateEntityBlueprint({
      kind: 'humanoid',
      raceId: 'human',
      classId: 'fighter',
      seed: `armor-${expectedType}`,
      gearOverride: gear,
    });
    const handle = assembleEntity(bp, gameBodyOptions(bp));
    expect(handle.stats().triangles).toBeGreaterThan(200);
    handle.dispose();
  });

  it('assembles all 6 cloth garment part ids in cloth mode without throwing', () => {
    const bp = generateEntityBlueprint({
      kind: 'humanoid',
      raceId: 'human',
      classId: 'paladin',
      seed: 'all-6-cloth',
      gearOverride: [
        { partId: 'capeCloak', anchor: 'back' },
        { partId: 'robeSkirt', anchor: 'hips' },
        { partId: 'skirtCloth', anchor: 'hips' },
        { partId: 'tabardCloth', anchor: 'chest' },
        { partId: 'hoodUp', anchor: 'head' },
        { partId: 'looseSleeves', anchor: 'chest' },
        { partId: 'looseTrousers', anchor: 'hips' },
        { partId: 'quiverBack', anchor: 'back' },
      ],
    });
    const handle = assembleEntity(bp, { ...gameBodyOptions(bp), garments: 'cloth' });
    const clothMeshes: string[] = [];
    handle.group.traverse((o) => {
      if (o.name.startsWith('cloth:')) clothMeshes.push(o.name);
    });
    // cape + robe + skirt + front/back tabard + hood + L/R sleeves + L/R trousers = 10 ClothGarment meshes
    expect(clothMeshes.length).toBe(10);
    handle.dispose();
  });

  it('selects live GPU cloth only for near WebGL2 bipeds and keeps far crowd/WebGPU rigid (GG-627)', () => {
    const cloaked = generateEntityBlueprint({
      kind: 'humanoid',
      raceId: 'human',
      classId: 'paladin',
      seed: 'lod-test',
    });
    expect(gameGarmentOptions(cloaked, { nearLod: true, webGpu: false }).garments).toBe('cloth');
    expect(gameGarmentOptions(cloaked, { nearLod: false, webGpu: false }).garments).toBeUndefined();
    expect(gameGarmentOptions(cloaked, { nearLod: true, webGpu: true }).garments).toBeUndefined();

    // Far crowd LOD bakes static walk-cycle phases cleanly with new armor + cloth fallbacks
    const plateItem = { id: 'plate', name: 'Plate Armor', type: 'armor', armorCategory: 'Heavy' } as unknown as Item;
    const plateBp = generateEntityBlueprint({
      kind: 'humanoid',
      raceId: 'human',
      classId: 'fighter',
      seed: 'crowd-plate',
      gearOverride: gearFromEquippedItems({ Torso: plateItem }),
    });
    const baked = bakeCrowdArchetype(plateBp);
    expect(baked.geometries.length).toBeGreaterThan(1);
    for (const g of baked.geometries) g.dispose();
  });
});
