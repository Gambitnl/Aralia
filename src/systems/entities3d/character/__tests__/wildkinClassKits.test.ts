import { describe, it, expect, afterEach } from 'vitest';
import {
  ALL_WILDKIN_CLASS_KIT_IDS,
  WILDKIN_CLASS_KITS,
  WILDKIN_COMMONER_KIT,
  resolveWildkinVisualKit,
} from '../wildkinClassKitData';
import {
  isWildkinEnabledInGame,
  resolveWildkinId,
  shouldUseWildkinForBlueprint,
} from '../wildkinGameBridge';
import { generateEntityBlueprint } from '../../generateEntityBlueprint';
import { recipeFromCharacter } from '../../recipeFromCharacter';
import { ALL_ITEMS } from '@/data/items';
import { ItemType } from '@/types/items';
import { ALL_RACES_DATA } from '@/data/races';
import { CLASSES_DATA } from '@/data/classes';
import { CLASS_STARTING_EQUIPMENT } from '@/data/classes/startingEquipment';
import type { PlayerCharacter } from '@/types/character';

const EXPECTED_CLASSES = Object.keys(CLASS_STARTING_EQUIPMENT);

describe('Wildkin Class Kits & Bridge Routing', () => {
  const originalSearch = window.location.search;

  afterEach(() => {
    window.history.replaceState({}, '', originalSearch || '/');
  });

  it('defines distinct visual kits for all 13 playable classes plus commoner', () => {
    expect(ALL_WILDKIN_CLASS_KIT_IDS).toHaveLength(13);
    for (const classId of EXPECTED_CLASSES) {
      const kit = WILDKIN_CLASS_KITS[classId];
      expect(kit, `Missing Wildkin visual kit for class '${classId}'`).toBeDefined();
      expect(kit.classId).toBe(classId);
      expect(kit.palette.tunic).toMatch(/^#[0-9a-f]{6}$/i);
      expect(kit.palette.cloak).toMatch(/^#[0-9a-f]{6}$/i);
    }

    // Barbarian leaves upper torso bare while wizard vests up with cloak + tabard + staff + spellbook.
    expect(WILDKIN_CLASS_KITS.barbarian.garmentVisibility.tunic).toBe(false);
    expect(WILDKIN_CLASS_KITS.barbarian.rightHand).toBe('axe');
    expect(WILDKIN_CLASS_KITS.wizard.clothShowcase.garments.tabard).toBe(true);
    expect(WILDKIN_CLASS_KITS.wizard.clothShowcase.garments.cloak).toBe(true);
    expect(WILDKIN_CLASS_KITS.wizard.rightHand).toBe('staff');
    expect(WILDKIN_CLASS_KITS.wizard.leftHand).toBe('spellbook');
    expect(WILDKIN_COMMONER_KIT.rightHand).toBe('none');
    expect(WILDKIN_COMMONER_KIT.clothShowcase.garments.cloak).toBe(false);
  });

  it('resolves commoner kits cleanly and reacts dynamically to equippedItems', () => {
    const commoner = resolveWildkinVisualKit({ classId: 'fighter', isCommoner: true });
    expect(commoner.classId).toBe('commoner');
    expect(commoner.rightHand).toBe('none');
    expect(commoner.clothShowcase.garments.cloak).toBe(false);

    // Previewing without live equipped items (`equippedItems: undefined`) preserves class default silhouettes.
    const defaultPaladin = resolveWildkinVisualKit({ classId: 'paladin', equippedItems: undefined });
    expect(defaultPaladin.rightHand).toBe('sword');
    expect(defaultPaladin.leftHand).toBe('buckler');
    expect(defaultPaladin.armorTier).toBe('heavy');
    expect(defaultPaladin.clothShowcase.garments.cloak).toBe(true);

    // Live unequipping (`isLiveEquipped: true`, `equippedItems: {}`) visibly strips weapons, armor, helm, cloak, belt, boots.
    const barePaladin = resolveWildkinVisualKit({
      classId: 'paladin',
      equippedItems: {},
      isLiveEquipped: true,
    });
    expect(barePaladin.rightHand).toBe('none');
    expect(barePaladin.leftHand).toBe('none');
    expect(barePaladin.armorTier).toBe('none');
    expect(barePaladin.headgear).toBe('none');
    expect(barePaladin.clothShowcase.garments.cloak).toBe(false);
    expect(barePaladin.garmentVisibility.belt).toBe(false);
    expect(barePaladin.garmentVisibility.leftBoot).toBe(false);
    expect(barePaladin.garmentVisibility.rightBoot).toBe(false);

    // Equipping a longbow mounts bow in L and arrow in R; equipping a belt shows the waist belt.
    const archerRanger = resolveWildkinVisualKit({
      classId: 'ranger',
      equippedItems: {
        MainHand: ALL_ITEMS['longbow'],
        Belt: ALL_ITEMS['leather_belt'],
      },
      isLiveEquipped: true,
    });
    expect(archerRanger.leftHand).toBe('bow');
    expect(archerRanger.rightHand).toBe('arrow');
    expect(archerRanger.garmentVisibility.belt).toBe(true);

    // Live armor, headgear, cloak, boots, weapon & buckler slots map cleanly and suppress redundant back_shield.
    const paladinWithBuckler = resolveWildkinVisualKit({
      classId: 'paladin',
      equippedItems: {
        MainHand: ALL_ITEMS['mace'],
        OffHand: ALL_ITEMS['shield_std'],
        Torso: ALL_ITEMS['chain_mail'],
        Head: ALL_ITEMS['steel_helmet'] ?? { id: 'steel_helmet', name: 'Steel Helmet', type: ItemType.Armor, weight: 4, value: 30, description: 'Helm' },
        Cloak: ALL_ITEMS['travelers_cloak'],
        Feet: { id: 'iron_boots', name: 'Iron Boots', type: ItemType.Armor, weight: 3, value: 15, description: 'Boots' },
      },
      isLiveEquipped: true,
    });
    expect(paladinWithBuckler.rightHand).toBe('hammer');
    expect(paladinWithBuckler.leftHand).toBe('buckler');
    expect(paladinWithBuckler.armorTier).toBe('heavy');
    expect(paladinWithBuckler.headgear).toBe('helmet');
    expect(paladinWithBuckler.clothShowcase.garments.cloak).toBe(true);
    expect(paladinWithBuckler.garmentVisibility.leftBoot).toBe(true);
    expect(paladinWithBuckler.clothShowcase.slungGear.back_shield).toBe(false);

    const mediumRogue = resolveWildkinVisualKit({
      classId: 'rogue',
      equippedItems: {
        Torso: ALL_ITEMS['scale_mail'],
        Head: { id: 'leather_hood', name: 'Ranger Hood', type: ItemType.Armor, weight: 1, value: 5, description: 'Hood' },
      },
      isLiveEquipped: true,
    });
    expect(mediumRogue.armorTier).toBe('medium');
    expect(mediumRogue.headgear).toBe('hood');
    expect(mediumRogue.clothShowcase.garments.hood).toBe(true);
  });

  it('resolves male/female Wildkin ids from sex and deterministically from seed', () => {
    expect(resolveWildkinId({ sex: 'male', seed: 'any' })).toBe('wildkin_male_3817');
    expect(resolveWildkinId({ sex: 'female', seed: 'any' })).toBe('wildkin_female_3817');
    expect(resolveWildkinId({ appearance: { sex: 'female' }, seed: 'ignored' })).toBe('wildkin_female_3817');

    const a = resolveWildkinId({ seed: 'npc:tavern_keeper' });
    const b = resolveWildkinId({ seed: 'npc:tavern_keeper' });
    expect(a).toBe(b);
    expect(['wildkin_male_3817', 'wildkin_female_3817']).toContain(a);
  });

  it('routes humanoid blueprints to Wildkin by default, respects ?wildkin=0, and leaves creatures on assembleEntity', () => {
    const pc = {
      id: 'hero-1',
      name: 'Lyra',
      race: ALL_RACES_DATA['human'],
      class: CLASSES_DATA['wizard'],
      visuals: { gender: 'Female', skinColor: 1 },
      equippedItems: { MainHand: ALL_ITEMS['quarterstaff'] },
    } as unknown as PlayerCharacter;

    const humanoidBp = generateEntityBlueprint(recipeFromCharacter(pc));
    expect(humanoidBp.characterMeta?.sex).toBe('female');
    expect(humanoidBp.characterMeta?.classId).toBe('wizard');
    expect(shouldUseWildkinForBlueprint(humanoidBp)).toBe(true);

    const wolfBp = generateEntityBlueprint({
      kind: 'creature',
      creatureType: 'Beast',
      size: 'Medium',
      seed: 'wolf-1',
      cues: ['wolf'],
    });
    expect(wolfBp.characterMeta).toBeUndefined();
    expect(shouldUseWildkinForBlueprint(wolfBp)).toBe(false);

    window.history.replaceState({}, '', '?wildkin=0');
    expect(isWildkinEnabledInGame()).toBe(false);
    expect(shouldUseWildkinForBlueprint(humanoidBp)).toBe(false);

    window.history.replaceState({}, '', '?avatar=legacy');
    expect(isWildkinEnabledInGame()).toBe(false);
  });
});
