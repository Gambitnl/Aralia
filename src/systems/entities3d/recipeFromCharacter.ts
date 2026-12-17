/**
 * @file recipeFromCharacter.ts — a real character sheet → entity recipe.
 *
 * Maps the character's race id, class id, and equipped items so the player
 * (or a rich NPC) renders with the gear they actually wear instead of the
 * generic class kit. Slots without a visual mapping are simply not shown.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 31/10/2026, 09:55:22
 * Dependents: components/BattleMap/dungeon/DungeonPartyFigure.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/World3DDemo.tsx, components/World3D/World3DWrapper.tsx, components/World3D/initialTownEntry.ts, components/World3D/partyJourneyArrival.ts, systems/companions/companionWhereabouts.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { PlayerCharacter } from '../../types/character';
import type { RichNPC } from '../../types/world';
import type { Item } from '../../types/items';
import type { EntityRecipe, PartInstance } from './types';

function weaponPart(item: Item): PartInstance {
  const name = item.name.toLowerCase();
  const category = ('category' in item && typeof item.category === 'string' ? item.category : '').toLowerCase();
  if (category.includes('ranged') || /\b(bow|crossbow|sling)\b/.test(name)) {
    return { partId: 'bowMain', anchor: 'handL' };
  }
  if (/axe/.test(name)) return { partId: 'axeMain', anchor: 'handR' };
  if (/mace|hammer|club|morningstar|flail|pick/.test(name)) return { partId: 'maceMain', anchor: 'handR' };
  if (/dagger|sickle|dart|knife/.test(name)) return { partId: 'daggerMain', anchor: 'handR' };
  if (/staff|spear|trident|pike|glaive|halberd|lance|pole/.test(name)) return { partId: 'staffMain', anchor: 'handR' };
  return { partId: 'swordMain', anchor: 'handR' };
}

function armorCategoryOf(item: Item | undefined): string {
  return item && 'armorCategory' in item && typeof item.armorCategory === 'string'
    ? item.armorCategory
    : '';
}

/**
 * Canonical 8 D&D 5e armor visual types (GG-625) resolved from an equipped
 * torso item's name/id and `armorCategory`.
 */
export type ArmorVisualType =
  | 'plate'
  | 'chain'
  | 'half_plate'
  | 'scale'
  | 'studded_leather'
  | 'leather'
  | 'padded'
  | 'hide';

/** Map any equipped torso armor item to one of the 8 distinct armor types. */
export function resolveArmorVisualType(item: Item | undefined): ArmorVisualType | null {
  if (!item) return null;
  const cat = armorCategoryOf(item);
  const text = `${item.id ?? ''} ${item.name ?? ''}`.toLowerCase();
  if (/half[\s_-]?plate|breastplate/.test(text)) return 'half_plate';
  if (/plate|splint/.test(text)) return 'plate';
  if (/chain|ring[\s_-]?mail/.test(text)) return 'chain';
  if (/scale/.test(text)) return 'scale';
  if (/studded/.test(text)) return 'studded_leather';
  if (/padded|gambeson|quilted/.test(text)) return 'padded';
  if (/hide|pelt|fur/.test(text)) return 'hide';
  if (/leather/.test(text)) return 'leather';
  if (cat === 'Heavy') return 'plate';
  if (cat === 'Medium') return 'half_plate';
  if (cat === 'Light') return 'leather';
  return null;
}

const ARMOR_PART_BY_TYPE: Record<ArmorVisualType, string> = {
  plate: 'armorPlate',
  chain: 'armorChain',
  half_plate: 'armorHalfPlate',
  scale: 'armorScale',
  studded_leather: 'armorStuddedLeather',
  leather: 'armorLeather',
  padded: 'armorPadded',
  hide: 'armorHide',
};

/** Visible gear from the equipped-items slot map. */
export function gearFromEquippedItems(
  equippedItems: PlayerCharacter['equippedItems'] | undefined,
): PartInstance[] {
  if (!equippedItems) return [];
  const gear: PartInstance[] = [];
  const main = equippedItems.MainHand;
  if (main) gear.push(weaponPart(main));
  const off = equippedItems.OffHand;
  if (off) {
    if (armorCategoryOf(off) === 'Shield') {
      gear.push({ partId: 'shieldOff', anchor: 'handL' });
    } else if (off.type === 'weapon') {
      gear.push({ partId: 'daggerOff', anchor: 'handL' });
    }
  }
  const torsoItem = equippedItems.Torso;
  const torsoCategory = armorCategoryOf(torsoItem);
  const armorType = resolveArmorVisualType(torsoItem);
  if (armorType) {
    gear.push({ partId: ARMOR_PART_BY_TYPE[armorType], anchor: 'chest' });
    if (armorType === 'plate' || armorType === 'chain' || armorType === 'half_plate' || armorType === 'scale') {
      gear.push({ partId: 'pauldrons', anchor: 'chest' });
    }
    if (torsoCategory === 'Heavy' || armorType === 'plate') {
      gear.push({ partId: 'helmet', anchor: 'head' });
    }
  } else if (torsoCategory === 'Light') {
    gear.push({ partId: 'capeCloak', anchor: 'back' });
  }
  if (equippedItems.Head && !gear.some((g) => g.anchor === 'head')) {
    const headName = equippedItems.Head.name.toLowerCase();
    const headPart = /hood|cowl/.test(headName) ? 'hoodUp' : /hat|cap/.test(headName) ? 'hatWide' : 'helmet';
    gear.push({ partId: headPart, anchor: 'head' });
  }
  if (equippedItems.Cloak && !gear.some((g) => g.partId === 'capeCloak')) {
    gear.push({ partId: 'capeCloak', anchor: 'back' });
  }
  return gear;
}

/** Build the recipe for a real character. Seed defaults to the character id. */
export function recipeFromCharacter(pc: PlayerCharacter, seed?: string): EntityRecipe {
  const gear = gearFromEquippedItems(pc.equippedItems);
  const explicitSex =
    pc.appearance?.sex ??
    (pc as { sex?: 'male' | 'female' }).sex ??
    (pc.visuals?.gender === 'Female' ? 'female' : pc.visuals?.gender === 'Male' ? 'male' : undefined);
  const appearance =
    pc.appearance || explicitSex
      ? { ...(pc.appearance ?? {}), ...(explicitSex ? { sex: explicitSex } : {}) }
      : undefined;

  return {
    kind: 'humanoid',
    raceId: pc.race.id,
    classId: pc.class.id,
    seed: seed ?? `pc:${pc.id ?? pc.name}`,
    // Empty hands are a real equipment choice. Omitting this override would
    // restore the class kit, so a stowed staff could still block a low doorway.
    gearOverride: gear,
    equippedItems: pc.equippedItems,
    // race appearance customizer (2026-11-05): the player's chosen look rides
    // the recipe; an older save without one renders exactly as before
    ...(appearance ? { appearance } : {}),
  };
}

/** Keep a known person's species across world and party representations.
 * Authored identity supplies the missing race in legacy companion shells;
 * unspecified older NPCs retain their existing human fallback. */
export function recipeFromRichNpc(npc: RichNPC, authoredRaceId?: string): EntityRecipe {
  const gear = gearFromEquippedItems(npc.equippedItems);
  return {
    kind: 'humanoid',
    raceId: (authoredRaceId || npc.biography.raceId || 'human').trim().toLowerCase().replace(/\s+/g, '_'),
    classId: npc.biography.classId,
    seed: `npc:${npc.id}`,
    ...(gear.length > 0 ? { gearOverride: gear } : {}),
    ...(npc.equippedItems ? { equippedItems: npc.equippedItems } : {}),
  };
}
