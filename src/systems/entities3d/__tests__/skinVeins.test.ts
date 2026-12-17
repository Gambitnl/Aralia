/**
 * @file skinVeins.test.ts
 * Pins the narrow Poisoned skin-vein appearance (agora-0519.53):
 * one shared recipe, explicit skin-only material tagging, WebGPU uniforms on
 * skin materials only, and WebGL/WebGPU scene wiring. The actual vein picture
 * still needs rendered review; these checks guard the contract around it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, type Material } from 'three';
import {
  POISON_SKIN_VEINS,
  isSkinMaterial,
  markSkinMaterial,
  skinVeinAppearanceFor,
  skinVeinVertexGate,
} from '../three/skinVeins';
import { toonMaterial } from '../three/toon';
import {
  setEntityDeathFade,
  setEntitySkinVeins,
  swapEntityMaterialsForGpu,
} from '../three/gpu/gpuMaterialSwap';
import {
  CONDITION_TINT_STRENGTH_UNIFORM_KEY,
  SKIN_VEIN_DARK_UNIFORM_KEY,
  SKIN_VEIN_GREEN_UNIFORM_KEY,
  SKIN_VEIN_PURPLE_UNIFORM_KEY,
  SKIN_VEIN_STRENGTH_UNIFORM_KEY,
} from '../three/gpu/toonNodes';
import {
  ACTOR_SHADING_DEFEATED,
  resolveActorBodyShading,
} from '@/components/BattleMap/characters/actorStatusShading';
import type { CombatCharacter } from '@/types/combat';

function meshWith(material: Material): Mesh {
  return new Mesh(new BoxGeometry(1, 1, 1), material);
}

function actor(overrides: Partial<CombatCharacter> = {}): CombatCharacter {
  return {
    id: 'actor-1',
    name: 'Test Subject',
    currentHP: 20,
    maxHP: 20,
    conditions: [],
    statusEffects: [],
    ...overrides,
  } as unknown as CombatCharacter;
}

const named = (name: string) => [{ name }] as unknown as CombatCharacter['conditions'];

describe('shared Poisoned skin-vein recipe', () => {
  it('resolves only for Poisoned and stays subtle', () => {
    expect(POISON_SKIN_VEINS.conditionKey).toBe('poisoned');
    expect(skinVeinAppearanceFor('Poisoned')).toBe(POISON_SKIN_VEINS);
    expect(skinVeinAppearanceFor('poisoned')).toBe(POISON_SKIN_VEINS);
    expect(skinVeinAppearanceFor('ignited')).toBeNull();
    expect(skinVeinAppearanceFor('frozen')).toBeNull();
    expect(skinVeinAppearanceFor(null)).toBeNull();
    expect(POISON_SKIN_VEINS.strength).toBeGreaterThan(0);
    expect(POISON_SKIN_VEINS.strength).toBeLessThanOrEqual(1);
    expect(POISON_SKIN_VEINS.scale).toBeGreaterThan(0);
    expect(POISON_SKIN_VEINS.width).toBeGreaterThan(0);
  });

  it('tags skin materials explicitly and keeps vertex gating opt-in', () => {
    const plain = toonMaterial('#c68b65');
    expect(isSkinMaterial(plain)).toBe(false);
    expect(skinVeinVertexGate(plain)).toBe(false);

    markSkinMaterial(plain);
    expect(isSkinMaterial(plain)).toBe(true);
    expect(skinVeinVertexGate(plain)).toBe(false);

    const bodyWithClothes = markSkinMaterial(toonMaterial('#c68b65'), { vertexGate: true });
    expect(isSkinMaterial(bodyWithClothes)).toBe(true);
    expect(skinVeinVertexGate(bodyWithClothes)).toBe(true);
  });
});

describe('WebGPU skin-only vein uniforms', () => {
  it('gives skin materials vein uniforms and leaves armor/gear without them', () => {
    const root = new Group();
    const skin = markSkinMaterial(toonMaterial('#ff0000'));
    const armor = toonMaterial('#888888');
    root.add(meshWith(skin));
    root.add(meshWith(armor));

    const result = swapEntityMaterialsForGpu(root);
    expect(result.skipped).toEqual([]);

    const skinData = ((root.children[0] as Mesh).material as Material).userData;
    const armorData = ((root.children[1] as Mesh).material as Material).userData;

    expect(skinData[SKIN_VEIN_STRENGTH_UNIFORM_KEY].value).toBe(0);
    expect(skinData[SKIN_VEIN_PURPLE_UNIFORM_KEY]).toBeDefined();
    expect(skinData[SKIN_VEIN_GREEN_UNIFORM_KEY]).toBeDefined();
    expect(skinData[SKIN_VEIN_DARK_UNIFORM_KEY]).toBeDefined();
    expect(skinData[CONDITION_TINT_STRENGTH_UNIFORM_KEY]).toBeDefined();
    expect(armorData[SKIN_VEIN_STRENGTH_UNIFORM_KEY]).toBeUndefined();

    expect(setEntitySkinVeins(root, POISON_SKIN_VEINS.strength)).toBe(1);
    expect(skinData[SKIN_VEIN_STRENGTH_UNIFORM_KEY].value).toBe(POISON_SKIN_VEINS.strength);
    expect(armorData[SKIN_VEIN_STRENGTH_UNIFORM_KEY]).toBeUndefined();

    // Expiry clears the cue; the death fade still works on the same materials.
    expect(setEntitySkinVeins(root, 0)).toBe(1);
    expect(skinData[SKIN_VEIN_STRENGTH_UNIFORM_KEY].value).toBe(0);
    expect(setEntitySkinVeins(root, 4)).toBe(1);
    expect(skinData[SKIN_VEIN_STRENGTH_UNIFORM_KEY].value).toBe(1);
    expect(setEntitySkinVeins(root, -2)).toBe(1);
    expect(skinData[SKIN_VEIN_STRENGTH_UNIFORM_KEY].value).toBe(0);
    expect(setEntityDeathFade(root, 1)).toBe(2);
  });
});

describe('actor status shading drives Poisoned veins', () => {
  it('attaches the shared recipe for living Poisoned actors only', () => {
    expect(resolveActorBodyShading(actor({ conditions: named('Poisoned') })).skinVeins).toBe(
      POISON_SKIN_VEINS,
    );
    expect(resolveActorBodyShading(actor({ conditions: named('Frozen') })).skinVeins).toBeNull();
    expect(resolveActorBodyShading(actor({ conditions: named('Prone') })).skinVeins).toBeNull();
    expect(resolveActorBodyShading(actor()).skinVeins).toBeNull();
  });

  it('clears veins on expiry and keeps 0 HP defeat priority', () => {
    const poisoned = actor({ conditions: named('Poisoned') });
    expect(resolveActorBodyShading(poisoned).skinVeins).toBe(POISON_SKIN_VEINS);
    expect(resolveActorBodyShading(actor({ conditions: [] })).skinVeins).toBeNull();

    const dead = resolveActorBodyShading(
      actor({ currentHP: 0, conditions: named('Poisoned') }),
    );
    expect(dead).toEqual(ACTOR_SHADING_DEFEATED);
    expect(dead.skinVeins).toBeNull();
  });
});

describe('renderer wiring guards', () => {
  const read = (rel: string): string => readFileSync(resolve(__dirname, rel), 'utf8');

  it('WebGL patches only skin-tagged materials and writes live vein uniforms', () => {
    const source = read('../../../components/BattleMap/characters/useFresnelRim.ts');
    expect(source).toContain('isSkinMaterial(mat)');
    expect(source).toContain('uActorVeinSkin');
    expect(source).toContain('uActorVeinStrength');
    expect(source).toContain('vAraliaSkinPos');
    expect(source).toContain('araliaVeinMask');
    // Late async Wildkin M5 swaps must get patched without a per-frame traverse.
    expect(source).toContain('patchedChildRef');
  });

  it('WebGPU scene applies vein strength on the swapped root and on condition changes', () => {
    const source = read('../../../components/BattleMap/BattleMap3DGpuScene.tsx');
    const start = source.indexOf('const adaptMaterials = useCallback');
    const end = source.indexOf('}, []);', start);
    const adapter = source.slice(start, end);
    expect(adapter).toContain('setEntitySkinVeins(root');
    expect(adapter.indexOf('setEntitySkinVeins(root')).toBeGreaterThan(
      adapter.indexOf('adaptEntityForWebGpu(root)'),
    );
    expect(source).toContain('setEntitySkinVeins(\n      bodyRootRef.current');
    expect(source).toContain('}, [alive, blueprint, dominantCondition]);');
  });

  it('tags skin materials at their creation sites, not by guessing at render time', () => {
    expect(read('../three/skinnedBody.ts')).toContain('markSkinMaterial(toonMaterial');
    expect(read('../three/assembleEntity.ts')).toContain('markSkinMaterial(toonMaterial(palette.skinHex))');
    expect(read('../character/wildkinGameBridge.ts')).toContain('markSkinMaterial(mat)');
  });
});
