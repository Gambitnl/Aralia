// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Defines the 13 canonical Wildkin M5 3D visual class kits (plus a commoner
//   NPC fallback) and resolves live-game character class + equipped items into
//   concrete garment visibility, palette colors, cloth showcase toggles, and
//   dual-hand held prop choices.
//
// WHY IT EXISTS:
//   `CLASS_STARTING_EQUIPMENT` describes gameplay items (`id`, slot, stats),
//   while Wildkin M5 uses layered garment visibility (`tunic`, `belt`, `pants`,
//   `leftBoot`, `rightBoot`), cloth garments (`cloak`, `robe`, `hood`, `tabard`,
//   `skirt`), slung gear (`quiver`, `lute`, `back_shield`), and right/left hand
//   meshes. Keeping this bridge pure data allows Character Creator, World3D, and
//   BattleMap to agree without pulling Three.js into React UI form bundles.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `wildkinGameBridge.ts` (assembly + styling) and UI/tests.
//   Depends on: type-only imports from `showcaseClothAndGear.ts`,
//               `heldWeapons.ts`, `motionDriver.ts`, and `src/types`.
// ============================================================================

import type { EquipmentSlotType, Item } from '@/types';
import type { HeldWeaponMeshType } from './motionBricks/heldWeapons';
import type { HandPoseMode } from './motionDriver';
import type { ClothShowcaseConfig } from './showcaseClothAndGear';

// ============================================================================
// VISUAL KIT CONTRACT & HELPERS
// ============================================================================

export interface WildkinGarmentVisibility {
  tunic: boolean;
  belt: boolean;
  pants: boolean;
  leftBoot: boolean;
  rightBoot: boolean;
}

export interface WildkinClassPalette {
  /** Base shirt/tunic tint. */
  tunic: string;
  /** Trousers/leggings tint. */
  pants: string;
  /** Belt strap and buckle tint. */
  belt: string;
  /** Boots tint. */
  boots: string;
  /** Primary cloth showcase tint (cloak, hood, skirt). */
  cloak: string;
  /** Secondary cloth accent (robe / tabard / trim). */
  tabard: string;
}

export type WildkinArmorTier = 'none' | 'light' | 'medium' | 'heavy';
export type WildkinHeadgearKind = 'none' | 'hood' | 'cap' | 'coif' | 'helmet';

export interface WildkinClassVisualKit {
  classId: string;
  label: string;
  armorTier: WildkinArmorTier;
  headgear: WildkinHeadgearKind;
  garmentVisibility: WildkinGarmentVisibility;
  clothShowcase: ClothShowcaseConfig;
  palette: WildkinClassPalette;
  rightHand: HeldWeaponMeshType | 'none';
  leftHand: HeldWeaponMeshType | 'none';
  defaultHandPose: HandPoseMode;
}

/** Build a clean ClothShowcaseConfig without runtime Three.js dependencies. */
function makeShowcase(
  garments: Partial<ClothShowcaseConfig['garments']>,
  slungGear: Partial<ClothShowcaseConfig['slungGear']> = {},
): ClothShowcaseConfig {
  return {
    garments: {
      cloak: false,
      robe: false,
      hood: false,
      tabard: false,
      skirt: false,
      ...garments,
    },
    slungGear: {
      quiver: false,
      lute: false,
      back_shield: false,
      ...slungGear,
    },
  };
}

// ============================================================================
// COMMONER NPC KIT + 13 PLAYABLE CLASS KITS
// ============================================================================

/** Understated villager kit for unarmed townsfolk / strangers without a class kit. */
export const WILDKIN_COMMONER_KIT: WildkinClassVisualKit = {
  classId: 'commoner',
  label: 'Commoner',
  armorTier: 'none',
  headgear: 'none',
  garmentVisibility: {
    tunic: true,
    belt: true,
    pants: true,
    leftBoot: true,
    rightBoot: true,
  },
  clothShowcase: makeShowcase({}),
  palette: {
    tunic: '#8a7a64',
    pants: '#4e4238',
    belt: '#3b2b1e',
    boots: '#3d2e24',
    cloak: '#5c5044',
    tabard: '#786855',
  },
  rightHand: 'none',
  leftHand: 'none',
  defaultHandPose: 'relaxed',
};

/** Distinctive M5 starting silhouettes for every playable class in Aralia. */
export const WILDKIN_CLASS_KITS: Record<string, WildkinClassVisualKit> = {
  barbarian: {
    classId: 'barbarian',
    label: 'Barbarian',
    armorTier: 'none',
    headgear: 'none',
    // Bare torso showcases sculpted physique while fur/hide cloak + greataxe anchor silhouette.
    garmentVisibility: { tunic: false, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true }),
    palette: {
      tunic: '#5a3228',
      pants: '#4a3525',
      belt: '#3d2416',
      boots: '#362115',
      cloak: '#5e2b20',
      tabard: '#7a3526',
    },
    rightHand: 'axe',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  bard: {
    classId: 'bard',
    label: 'Bard',
    armorTier: 'light',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true }, { lute: true }),
    palette: {
      tunic: '#78223d',
      pants: '#30253a',
      belt: '#54351c',
      boots: '#3e261a',
      cloak: '#5b1b30',
      tabard: '#b88c3a',
    },
    rightHand: 'sword',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  cleric: {
    classId: 'cleric',
    label: 'Cleric',
    armorTier: 'medium',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ tabard: true }),
    palette: {
      tunic: '#8f98a6',
      pants: '#3a4252',
      belt: '#52402c',
      boots: '#3d3128',
      cloak: '#2a4269',
      tabard: '#d9d5c5',
    },
    rightHand: 'hammer',
    leftHand: 'buckler',
    defaultHandPose: 'grasp',
  },
  druid: {
    classId: 'druid',
    label: 'Druid',
    armorTier: 'light',
    headgear: 'hood',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, hood: true }),
    palette: {
      tunic: '#4a5a38',
      pants: '#423628',
      belt: '#4a331d',
      boots: '#3b2b1d',
      cloak: '#2f4526',
      tabard: '#6b7d4e',
    },
    rightHand: 'axe',
    leftHand: 'buckler',
    defaultHandPose: 'grasp',
  },
  fighter: {
    classId: 'fighter',
    label: 'Fighter',
    armorTier: 'heavy',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true }, { back_shield: true }),
    palette: {
      tunic: '#5c6370',
      pants: '#363b45',
      belt: '#4a2e1d',
      boots: '#434a54',
      cloak: '#6e2323',
      tabard: '#8a3535',
    },
    rightHand: 'sword',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  monk: {
    classId: 'monk',
    label: 'Monk',
    armorTier: 'none',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ tabard: true }),
    palette: {
      tunic: '#b06f2b',
      pants: '#3d3024',
      belt: '#4d2b18',
      boots: '#3b281c',
      cloak: '#8c521c',
      tabard: '#cc8f3d',
    },
    rightHand: 'staff',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  paladin: {
    classId: 'paladin',
    label: 'Paladin',
    armorTier: 'heavy',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, tabard: true }),
    palette: {
      tunic: '#8c94a3',
      pants: '#373e4d',
      belt: '#573c22',
      boots: '#525966',
      cloak: '#1f3e6e',
      tabard: '#e6dec8',
    },
    rightHand: 'sword',
    leftHand: 'buckler',
    defaultHandPose: 'grasp',
  },
  ranger: {
    classId: 'ranger',
    label: 'Ranger',
    armorTier: 'light',
    headgear: 'hood',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, hood: true }, { quiver: true }),
    palette: {
      tunic: '#3b4f36',
      pants: '#403428',
      belt: '#4a311e',
      boots: '#3a291c',
      cloak: '#263824',
      tabard: '#526b48',
    },
    rightHand: 'sword',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  rogue: {
    classId: 'rogue',
    label: 'Rogue',
    armorTier: 'light',
    headgear: 'hood',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, hood: true }, { quiver: true }),
    palette: {
      tunic: '#2d3038',
      pants: '#23262e',
      belt: '#36271e',
      boots: '#242124',
      cloak: '#1f2229',
      tabard: '#4f262c',
    },
    rightHand: 'sword',
    leftHand: 'none',
    defaultHandPose: 'grasp',
  },
  sorcerer: {
    classId: 'sorcerer',
    label: 'Sorcerer',
    armorTier: 'none',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, tabard: true }),
    palette: {
      tunic: '#691e27',
      pants: '#281f26',
      belt: '#4d2b24',
      boots: '#2b2024',
      cloak: '#4a141c',
      tabard: '#9e2b36',
    },
    rightHand: 'staff',
    leftHand: 'arcane_orb',
    defaultHandPose: 'grasp',
  },
  warlock: {
    classId: 'warlock',
    label: 'Warlock',
    armorTier: 'light',
    headgear: 'hood',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, hood: true, tabard: true }),
    palette: {
      tunic: '#382447',
      pants: '#211c29',
      belt: '#382633',
      boots: '#231c29',
      cloak: '#261733',
      tabard: '#54356e',
    },
    rightHand: 'arcane_wand',
    leftHand: 'arcane_orb',
    defaultHandPose: 'grasp',
  },
  wizard: {
    classId: 'wizard',
    label: 'Wizard',
    armorTier: 'none',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true, tabard: true }),
    palette: {
      tunic: '#24345c',
      pants: '#22283d',
      belt: '#4a3826',
      boots: '#2d2622',
      cloak: '#1b2847',
      tabard: '#3a538f',
    },
    rightHand: 'staff',
    leftHand: 'spellbook',
    defaultHandPose: 'grasp',
  },
  artificer: {
    classId: 'artificer',
    label: 'Artificer',
    armorTier: 'light',
    headgear: 'none',
    garmentVisibility: { tunic: true, belt: true, pants: true, leftBoot: true, rightBoot: true },
    clothShowcase: makeShowcase({ cloak: true }),
    palette: {
      tunic: '#5c4230',
      pants: '#33312e',
      belt: '#47301e',
      boots: '#3d2a1e',
      cloak: '#2d4f52',
      tabard: '#9c6c38',
    },
    rightHand: 'bow',
    leftHand: 'potion_flask',
    defaultHandPose: 'grasp',
  },
};

export const ALL_WILDKIN_CLASS_KIT_IDS: ReadonlyArray<string> = Object.keys(WILDKIN_CLASS_KITS);

// ============================================================================
// ITEM-TO-VISUAL RESOLUTION
// ============================================================================

/** Map a game item id/category to the closest Wildkin held-prop mesh type. */
export function mapGameItemToWildkinProp(item: Pick<Item, 'id' | 'name' | 'type'> | undefined): HeldWeaponMeshType | 'none' {
  if (!item) return 'none';
  const id = item.id.toLowerCase();

  if (id.includes('shield') || id.includes('buckler')) return 'buckler';
  if (id.includes('spellbook')) return 'spellbook';
  if (id.includes('instrument') || id.includes('lute')) return 'lute';
  if (id.includes('potion') || id.includes('vial')) return 'potion_flask';
  if (id.includes('arcane_focus') || id.includes('druidic_focus') || id.includes('wand')) return 'arcane_wand';
  if (id.includes('orb')) return 'arcane_orb';
  if (id.includes('bow') || id.includes('crossbow')) return 'bow';
  if (id.includes('staff') || id.includes('spear') || id.includes('pike') || id.includes('trident') || id.includes('glaive')) {
    return 'staff';
  }
  if (id.includes('axe') || id.includes('sickle') || id.includes('halberd')) return 'axe';
  if (
    id.includes('hammer') ||
    id.includes('mace') ||
    id.includes('flail') ||
    id.includes('club') ||
    id.includes('maul') ||
    id.includes('morningstar')
  ) {
    return 'hammer';
  }
  if (
    id.includes('sword') ||
    id.includes('rapier') ||
    id.includes('scimitar') ||
    id.includes('dagger') ||
    item.type === 'weapon'
  ) {
    return 'sword';
  }
  return 'none';
}

function mapTorsoItemToArmorTier(item: Item | undefined): WildkinArmorTier {
  if (!item) return 'none';
  const cat = ('armorCategory' in item && typeof item.armorCategory === 'string'
    ? item.armorCategory.toLowerCase()
    : '');
  if (cat === 'heavy') return 'heavy';
  if (cat === 'medium') return 'medium';
  if (cat === 'light') return 'light';
  const id = item.id.toLowerCase();
  if (id.includes('plate') || id.includes('splint') || id.includes('chain_mail') || id.includes('ring_mail')) return 'heavy';
  if (id.includes('chain_shirt') || id.includes('scale') || id.includes('breastplate') || id.includes('hide')) return 'medium';
  if (id.includes('leather') || id.includes('padded')) return 'light';
  return 'light';
}

function mapHeadItemToHeadgear(item: Item | undefined): WildkinHeadgearKind {
  if (!item) return 'none';
  const hay = `${item.id} ${item.name}`.toLowerCase();
  if (hay.includes('hood') || hay.includes('cowl')) return 'hood';
  if (hay.includes('coif')) return 'coif';
  if (hay.includes('helmet') || hay.includes('helm') || hay.includes('barbute')) return 'helmet';
  return 'cap';
}

export interface ResolveWildkinVisualKitInput {
  classId?: string;
  equippedItems?: Partial<Record<EquipmentSlotType, Item | undefined>> | null;
  isCommoner?: boolean;
  /** When `true`, `equippedItems` is treated as authoritative live equipment even if slots were unequipped down to `{}`. */
  isLiveEquipped?: boolean;
}

/**
 * Resolve the visual kit for a character by combining their class silhouette
 * with any actually equipped gear slots (weapons, shields, armor, cloaks, boots, belt, head).
 */
export function resolveWildkinVisualKit({
  classId,
  equippedItems,
  isCommoner = false,
  isLiveEquipped = false,
}: ResolveWildkinVisualKitInput): WildkinClassVisualKit {
  const base = isCommoner
    ? WILDKIN_COMMONER_KIT
    : (WILDKIN_CLASS_KITS[classId?.toLowerCase() ?? ''] ?? WILDKIN_CLASS_KITS.fighter);

  // Clone nested objects so callers never mutate the shared kit catalog.
  const resolved: WildkinClassVisualKit = {
    ...base,
    garmentVisibility: { ...base.garmentVisibility },
    clothShowcase: {
      garments: { ...base.clothShowcase.garments },
      slungGear: { ...base.clothShowcase.slungGear },
    },
    palette: { ...base.palette },
  };

  if (!equippedItems) return resolved;
  const hasAnyEquippedSlot = Object.values(equippedItems).some(Boolean);
  if (!hasAnyEquippedSlot && !isLiveEquipped) return resolved;

  const mainItem = equippedItems.MainHand;
  const offItem = equippedItems.OffHand;
  const mappedRight = mapGameItemToWildkinProp(mainItem);
  const mappedLeft = mapGameItemToWildkinProp(offItem);

  // Bows sit cleanly in hand.L while an arrow nocks in hand.R unless offhand is explicitly occupied.
  if (mappedRight === 'bow' && mappedLeft === 'none') {
    resolved.rightHand = 'arrow';
    resolved.leftHand = 'bow';
  } else {
    resolved.rightHand = mappedRight;
    // Preserve iconic caster/alchemist offhand focuses only while a MainHand weapon is still equipped
    // and OffHand is not explicitly holding another item; unequipping MainHand drops to empty hands.
    const preserveIconicFocus =
      mappedRight !== 'none' &&
      mappedLeft === 'none' &&
      (base.leftHand === 'spellbook' || base.leftHand === 'arcane_orb' || base.leftHand === 'potion_flask');
    resolved.leftHand = mappedLeft !== 'none' ? mappedLeft : preserveIconicFocus ? base.leftHand : 'none';
  }

  // Strictly reflect equip/unequip state of torso armor, belt, boots, cloak, and headgear.
  const torsoTier = mapTorsoItemToArmorTier(equippedItems.Torso);
  resolved.armorTier = torsoTier;
  if (torsoTier === 'none') {
    resolved.garmentVisibility.tunic = base.classId === 'barbarian' ? false : true;
    // Strip metallic tints and heraldic surcoat/tabard when armored classes take off their torso armor.
    if (base.armorTier === 'heavy' || base.armorTier === 'medium') {
      resolved.palette.tunic = '#787266';
      resolved.clothShowcase.garments.tabard = false;
    }
  } else {
    resolved.garmentVisibility.tunic = true;
  }

  resolved.clothShowcase.garments.cloak = Boolean(equippedItems.Cloak);
  resolved.garmentVisibility.belt = Boolean(equippedItems.Belt);
  const hasBoots = Boolean(equippedItems.Feet);
  resolved.garmentVisibility.leftBoot = hasBoots;
  resolved.garmentVisibility.rightBoot = hasBoots;
  if (equippedItems.Feet) {
    const fid = equippedItems.Feet.id.toLowerCase();
    if (fid.includes('steel')) resolved.palette.boots = '#6e7682';
    else if (fid.includes('studded')) resolved.palette.boots = '#4a3728';
  }

  const cloakHasAttachedHood = Boolean(equippedItems.Cloak) && base.clothShowcase.garments.hood;
  const headKind = equippedItems.Head ? mapHeadItemToHeadgear(equippedItems.Head) : (cloakHasAttachedHood ? 'hood' : 'none');
  resolved.headgear = headKind;
  resolved.clothShowcase.garments.hood = equippedItems.Head ? headKind === 'hood' : cloakHasAttachedHood;

  // Avoid duplicating shields on back + forearm simultaneously.
  if (resolved.leftHand === 'buckler') {
    resolved.clothShowcase.slungGear.back_shield = false;
  }

  resolved.defaultHandPose =
    resolved.rightHand === 'none' && resolved.leftHand === 'none' ? 'relaxed' : 'grasp';

  return resolved;
}
