// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 03/11/2026, 17:10:53
 * Dependents: commands/effects/EnhanceAbilityCommand.ts, commands/effects/SummoningCommand.ts, components/BattleMap/dungeon/Dungeon3DPreview.tsx, components/BattleMap/dungeon/DungeonPartyFigure.tsx, components/DesignPreview/steps/classes/classesDomainModel.ts, components/DesignPreview/steps/classes/subclasses/artificer/AlchemistDemo.tsx, components/DesignPreview/steps/classes/subclasses/artificer/ArmorerDemo.tsx, components/DesignPreview/steps/classes/subclasses/barbarian/BerserkerDemo.tsx, components/DesignPreview/steps/classes/subclasses/bard/CollegeOfLoreDemo.tsx, components/DesignPreview/steps/classes/subclasses/bard/CollegeOfValorDemo.tsx, components/DesignPreview/steps/classes/subclasses/cleric/LifeDomainDemo.tsx, components/DesignPreview/steps/classes/subclasses/cleric/LightDomainDemo.tsx, components/DesignPreview/steps/classes/subclasses/druid/CircleOfTheLandDemo.tsx, components/DesignPreview/steps/classes/subclasses/druid/CircleOfTheMoonDemo.tsx, components/DesignPreview/steps/classes/subclasses/fighter/BattleMasterDemo.tsx, components/DesignPreview/steps/classes/subclasses/monk/WarriorOfShadowDemo.tsx, components/DesignPreview/steps/classes/subclasses/monk/WarriorOfTheOpenHandDemo.tsx, components/DesignPreview/steps/classes/subclasses/paladin/OathOfDevotionDemo.tsx, components/DesignPreview/steps/classes/subclasses/paladin/OathOfVengeanceDemo.tsx, components/DesignPreview/steps/classes/subclasses/ranger/BeastMasterDemo.tsx, components/DesignPreview/steps/classes/subclasses/ranger/HunterDemo.tsx, components/DesignPreview/steps/classes/subclasses/rogue/AssassinDemo.tsx, components/DesignPreview/steps/classes/subclasses/rogue/ThiefDemo.tsx, components/DesignPreview/steps/classes/subclasses/sorcerer/DraconicSorceryDemo.tsx, components/DesignPreview/steps/classes/subclasses/sorcerer/WildMagicSorceryDemo.tsx, components/DesignPreview/steps/classes/subclasses/warlock/ArchfeyPatronDemo.tsx, components/DesignPreview/steps/classes/subclasses/warlock/FiendPatronDemo.tsx, components/DesignPreview/steps/classes/subclasses/wizard/AbjurerDemo.tsx, components/DesignPreview/steps/classes/subclasses/wizard/EvokerDemo.tsx, components/DesignPreview/steps/raceDomain/leaves/draconbloodDragonbornRaceLeaf.tsx, components/DesignPreview/steps/scenarioControls/fallingGroundImpactScenarioControls.ts, components/DesignPreview/steps/spells/shieldScenario.tsx, components/World3D/GroundCarriedTorch.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/World3DDemo.tsx, components/World3D/groundLocomotion.ts, components/World3D/useGroundKeyboardControls.ts, components/puzzles/LockpickingModal.tsx, data/classes/classFeatureProgression.ts, data/classes/subclasses.ts, data/classes/tierOneFeatures.ts, hooks/combat/useSummons.ts, systems/companions/companionWhereabouts.ts, systems/crafting/craftingService.ts, systems/crime/SmugglingSystem.ts, systems/crime/fencing/FenceSystem.ts, systems/entities3d/recipeFromCharacter.ts, systems/gameplay/spellPreparation.ts, systems/healing/healersKit.ts, systems/party/authoredCompanionCapabilities.ts, systems/party/npcToPartyMember.ts, systems/party/partyConstants.ts, systems/party/recruitTypes.ts, systems/party/restoreAuthoredCompanionBuild.ts, systems/puzzles/arcaneGlyphSystem.ts, systems/puzzles/characterAbilityBridge.ts, systems/puzzles/dialogueBridge.ts, systems/puzzles/lockSystem.ts, systems/puzzles/mechanism.ts, systems/puzzles/pressurePlateSystem.ts, systems/puzzles/secretDoorSystem.ts, systems/travel/TravelCalculations.ts, systems/travel/forcedMarch.ts, types/index.ts, utils/character/checkUtils.ts, utils/character/skillModifierUtils.ts, utils/combat/archfeyUtils.ts, utils/combat/battleMasterUtils.ts, utils/combat/circleOfTheLandUtils.ts, utils/combat/circleOfTheMoonUtils.ts, utils/combat/collegeOfLoreUtils.ts, utils/combat/lightDomainUtils.ts, utils/combat/oathOfDevotionUtils.ts, utils/combat/oathOfVengeanceUtils.ts, utils/combat/shadowMonkUtils.ts, utils/combat/wildMagicUtils.ts, utils/sandbox/quickCharacterGenerator.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { DamageType, SpellSchool } from './spells.js';
import type { ActiveEffect, StatusEffect } from './effects.js';
import type { AbilityScoreName, AbilityScores, CharacterStats, Skill } from './core.js';
import type { EquipmentSlotType, Item } from './items.js';
import type { RaceVisualSpec } from './visuals.js';
import type { FamilyMember } from './world.js';
import type { EntityAppearance } from '../systems/entities3d/types.js';
import type { Language } from './languages.js';
import type { TerrainMovementPolicy, TerrainMovementPolicyId } from '../utils/combat/movementUtils.js';

/**
 * ARCHITECTURAL CONTEXT:
 * This file contains the 'Core Domain Types' for characters. It defines 
 * the structure of Players, Classes, Races, and Feats.
 *
 * Recent updates align the system with '2024 Rulebook' mechanics. Many 
 * feats now scale with 'Proficiency Bonus' rather than using fixed numbers. 
 * The `benefits` structure within the `Feat` interface has been expanded 
 * with flags like `initiativeBonusProficiency` and `luckyPoints` to 
 * support these dynamic scaling rules in the combat and check modules.
 * 
 * @file src/types/character.ts
 */

export type { AbilityScores, AbilityScoreName } from './core.js';

// -----------------------------------------------------------------------------
// Racial data
// -----------------------------------------------------------------------------
export interface RacialAbilityBonus {
  // Use 'Any' for flexible ASI choices that are resolved in character creation.
  ability: AbilityScoreName | 'Any';
  bonus: number;
  choiceCount?: number;
}

export type ElvenLineageType = 'drow' | 'high_elf' | 'wood_elf';

export interface ElvenLineageBenefit {
  level: number;
  description?: string;
  cantripId?: string;
  spellId?: string;
  speedIncrease?: number;
  darkvisionRange?: number;
  canSwapCantrip?: boolean;
  swappableCantripSource?: 'wizard';
}

export interface ElvenLineage {
  id: ElvenLineageType;
  name: string;
  description: string;
  benefits: ElvenLineageBenefit[];
}

export type GnomeSubraceType = 'forest_gnome' | 'rock_gnome' | 'deep_gnome';

export interface GnomeSubrace {
  id: GnomeSubraceType;
  name: string;
  description: string;
  traits: string[];
  grantedCantrip?: { id: string; spellcastingAbilitySource: 'subrace_choice' };
  grantedSpell?: {
    id: string;
    spellcastingAbilitySource: 'subrace_choice';
    usesDescription: string;
    level: number;
  };
  superiorDarkvision?: boolean;
}

export type GiantAncestryType = 'Cloud' | 'Fire' | 'Frost' | 'Hill' | 'Stone' | 'Storm';

export interface GiantAncestryBenefit {
  id: GiantAncestryType;
  name: string;
  description: string;
}

export type FiendishLegacyType = 'abyssal' | 'chthonic' | 'infernal';

export interface FiendishLegacy {
  id: FiendishLegacyType;
  name: string;
  description: string;
  level1Benefit: {
    resistanceType: string;
    cantripId: string;
  };
  level3SpellId: string;
  level5SpellId: string;
}

export type RacialSpellCastingMethod = 'at_will' | 'once_per_long_rest' | 'once_per_short_rest';

export interface RacialSpell {
  minLevel: number;
  spellId: string;
  /**
   * How this racial spell can be cast.
   */
  castingMethod?: RacialSpellCastingMethod;
  /**
   * Which ability score applies to this racial spell.
   * Use 'subrace_choice' when the player-selected ability should be used.
   */
  spellAbility?: AbilityScoreName | 'subrace_choice';
  /**
   * Optional level cap when casting without explicit upcast support.
   */
  maxCastLevel?: number;
  /**
   * Whether this racial spell can be cast using higher-level spell slots.
   */
  upcastable?: boolean;
  /**
   * Whether the spell participates in standard prepared spell limits.
   * If false, it is treated as always prepared.
   */
  countsAsPrepared?: boolean;
}

export interface RacialSpellGrant {
  sourceRaceId: string;
  sourceRaceName?: string;
  minLevel: number;
  spellId: string;
  castingMethod: RacialSpellCastingMethod;
  spellAbility?: AbilityScoreName | 'subrace_choice';
  maxCastLevel?: number;
  upcastable?: boolean;
  countsAsPrepared: boolean;
  traitName?: string;
}

export type DraconicAncestorType =
  | 'Black'
  | 'Blue'
  | 'Brass'
  | 'Bronze'
  | 'Copper'
  | 'Gold'
  | 'Green'
  | 'Red'
  | 'Silver'
  | 'White';
export type DraconicDamageType =
  | 'Acid'
  | 'Lightning'
  | 'Fire'
  | 'Poison'
  | 'Cold';

export interface DraconicAncestryInfo {
  type: DraconicAncestorType;
  damageType: DraconicDamageType;
}

/**
 * A comprehensive type that bundles all race-related data, including lineages,
 * subraces, and other unique racial choices. This provides a single, strongly-typed
 * source for all non-core race data.
 */
export interface RaceDataBundle {
  dragonbornAncestries: Record<DraconicAncestorType, DraconicAncestryInfo>;
  goliathGiantAncestries: GiantAncestryBenefit[];
  tieflingLegacies: FiendishLegacy[];
  gnomeSubraces: GnomeSubrace[];
}

export interface Race {
  id: string;
  name: string;
  description: string;
  abilityBonuses?: RacialAbilityBonus[];
  traits: string[];
  /** The parent race group this race belongs to (e.g., 'dwarf' for Hill Dwarf, Mountain Dwarf, etc.) */
  baseRace?: string;
  /** Structured exemption from the -10 ft speed penalty when wearing heavy armor below its Strength requirement (GG-168). */
  ignoresHeavyArmorSpeedPenalty?: boolean;
  /** Whether this race can be selected directly without choosing a subrace. Defaults to true if omitted. */
  isSelectableAsBase?: boolean;
  elvenLineages?: ElvenLineage[];
  gnomeSubraces?: GnomeSubrace[];
  giantAncestryChoices?: GiantAncestryBenefit[];
  fiendishLegacies?: FiendishLegacy[];
  /** @deprecated Use visual.illustrationPath instead */
  imageUrl?: string;
  visual?: RaceVisualSpec;
  racialSpellChoice?: {
    traitName: string;
    traitDescription: string;
  };
  spellsOfTheMark?: { minLevel: number; spells: string[] }[];
  knownSpells?: RacialSpell[];
  modernizationStatus?: 'official_2024' | 'modified_legacy';
  languages?: Language[];
  restChoices?: any;
  /** Authored minimum for a completed long rest; ordinary parties still wait for their slowest eligible member. */
  longRestHours?: number;
}


// -----------------------------------------------------------------------------
// Class and feature data
// -----------------------------------------------------------------------------
export interface ClassFeature {
  id: string;
  name: string;
  description: string;
  levelAvailable: number;
}

export interface FightingStyle extends ClassFeature { }

export interface DivineOrderOption {
  id: 'Protector' | 'Thaumaturge';
  name: string;
  description: string;
}

export interface PrimalOrderOption {
  id: 'Magician' | 'Warden';
  name: string;
  description: string;
}

export interface WarlockPatronOption {
  id: string;
  name: string;
  description: string;
}

export type ArmorProficiencyLevel = 'unarmored' | 'light' | 'medium' | 'heavy';

export interface Class {
  id: string;
  name: string;
  description: string;
  hitDie: number;
  primaryAbility: AbilityScoreName[];
  savingThrowProficiencies: AbilityScoreName[];
  skillProficienciesAvailable: string[];
  numberOfSkillProficiencies: number;
  armorProficiencies: string[];
  weaponProficiencies: string[];
  weaponMasterySlots?: number;
  startingEquipment?: string[];
  features: ClassFeature[];
  fightingStyles?: FightingStyle[];
  divineOrders?: DivineOrderOption[];
  primalOrders?: PrimalOrderOption[];
  warlockPatrons?: WarlockPatronOption[];
  spellcasting?: {
    ability: AbilityScoreName;
    knownCantrips: number;
    knownSpellsL1: number;
    spellList: string[];
  };
  statRecommendationFocus?: AbilityScoreName[];
  statRecommendationDetails?: string;
  recommendedPointBuyPriorities?: AbilityScoreName[];
  /** Optional subclass data for specialized casters (e.g., Eldritch Knight) */
  subclass?: {
    id: string;
    name: string;
  };
}

// -----------------------------------------------------------------------------
// Feat system
// -----------------------------------------------------------------------------
export type MagicInitiateSource =
  | 'bard'
  | 'cleric'
  | 'druid'
  | 'sorcerer'
  | 'warlock'
  | 'wizard';

/**
 * Configuration for a spell choice requirement in a feat.
 * Supports filtering by level, school, and attack type.
 */
export interface FeatSpellRequirement {
  /** How many spells must be chosen */
  count: number;
  /** Spell level (0 = cantrip, 1 = 1st level, etc.) */
  level: number;
  /** Filter by spell school(s) */
  schools?: SpellSchool[];
  /** Only spells that require an attack roll */
  requiresAttack?: boolean;
  /** Description shown to user explaining what they can pick */
  description: string;
}

/**
 * A spell automatically granted by a feat, with usage restrictions.
 */
export interface FeatGrantedSpell {
  /** The spell ID (must match spell data) */
  spellId: string;
  /** How often the spell can be cast */
  castingMethod: 'at_will' | 'once_per_long_rest' | 'once_per_short_rest';
  /** Special notes about modifications (e.g., "Range extended to 60 ft") */
  specialNotes?: string;
}

/**
 * Spell-related benefits for a feat.
 */
export interface FeatSpellBenefits {
  /** For Magic Initiate: which class spell lists can be chosen from */
  selectableSpellSource?: MagicInitiateSource[];
  /** Spells that require player choice */
  spellChoices?: FeatSpellRequirement[];
  /** Spells automatically granted (no choice needed) */
  grantedSpells?: FeatGrantedSpell[];
}

export interface Feat {
  id: string;
  name: string;
  description: string;
  prerequisites?: {
    minLevel?: number;
    abilityScores?: Partial<AbilityScores>;
    raceId?: string;
    classId?: string;
    requiresFightingStyle?: boolean; // For Fighting Style feats
    /**
     * Set to true if this feat requires the Spellcasting or Pact Magic class feature.
     * Maps to D&D 2024 prerequisites (e.g. War Caster, Elemental Adept).
     */
    requiresSpellcasting?: boolean;
  };
  benefits?: {
    abilityScoreIncrease?: Partial<AbilityScores>;
    // If abilityScoreIncrease is empty object {}, it means "select one" - options defined in selectableAbilityScores
    selectableAbilityScores?: AbilityScoreName[]; // Which abilities can be chosen for ASI

    // Skill proficiency options
    skillProficiencies?: string[];
    /** Number of skills player must choose (e.g., Skilled = 3). */
    selectableSkillCount?: number;

    // Saving throw proficiency options
    savingThrowProficiencies?: AbilityScoreName[];
    /** If true, saving throw proficiency matches the selected ability score (for Resilient feat). */
    savingThrowLinkedToAbility?: boolean;

    /** Damage types player can choose from (e.g., Elemental Adept). */
    selectableDamageTypes?: string[];

    speedIncrease?: number;
    initiativeBonus?: number;
    // WHAT CHANGED: Added several proficiency-scaling flags (Lucky, Alert, etc.).
    // WHY IT CHANGED: The 2024 D&D rules shift many bonuses to scale with 
    // Proficiency Bonus. By adding these flags here, the skill-check and 
    // combat calculators can dynamically adjust bonuses as characters 
    // level up, rather than requiring manual stat updates on every level.
    /** Alert (2024): Initiative bonus scales with Proficiency Bonus instead of a fixed value. */
    initiativeBonusProficiency?: boolean;
    hpMaxIncreasePerLevel?: number;
    resistance?: string[];
    /** Heavy Armor Master (2024): Nonmagical physical damage reduction equals Proficiency Bonus. */
    damageReductionProficiency?: boolean;
    /** Great Weapon Master (2024): Add Proficiency Bonus to damage on every Heavy weapon hit. */
    heavyWeaponProficiencyBonus?: boolean;
    /** Lucky (2024): Creates a Luck Points pool = Proficiency Bonus, resets on Long Rest. */
    luckyPoints?: boolean;
    /**
     * Healer (2024): using a Healer's Kit to stabilize or tend a creature lets
     * that creature immediately spend one Hit Point Die, rerolling a 1.
     * Resolved in src/systems/healing/healersKit.ts.
     */
    healersKitMastery?: boolean;
    // Spell-granting benefits for feats like Magic Initiate, Fey-Touched, etc.
    spellBenefits?: FeatSpellBenefits;
  };
}

export interface FeatPrerequisiteContext {
  level: number;
  abilityScores: AbilityScores;
  raceId?: string;
  classId?: string;
  knownFeats?: string[];
  hasFightingStyle?: boolean; // Whether character's class has Fighting Style feature
  /**
   * Set to true if the character has the ability to cast spells (via class Spellcasting/Pact Magic).
   * Used to validate spellcasting-requiring feats.
   */
  hasSpellcasting?: boolean;
}

export interface FeatChoice {
  selectedAbilityScore?: AbilityScoreName;
  selectedSpells?: string[];
  selectedCantrips?: string[];        // Cantrips chosen for spell-granting feats
  selectedLeveledSpells?: string[];   // Leveled spells chosen for spell-granting feats
  selectedSpellSource?: MagicInitiateSource | string; // Class source for Magic Initiate (allow string until UI restricts)
  selectedSkills?: string[];
  selectedWeapons?: string[];
  selectedTools?: string[];
  selectedDamageType?: string;
  [key: string]: unknown; // Allow for future choice types
}

export interface LevelUpChoices {
  // Optional class selection for multiclass level-ups (determines hit die gains).
  classId?: string;
  abilityScoreIncreases?: Partial<AbilityScores>;
  featId?: string;
  /** Subclass chosen at the level-3 milestone (id from SUBCLASSES[classId]). */
  subclassId?: string;
  /**
   * Cantrips the player chose to learn this level (spell ids). Only applied up
   * to the class's derived cantrip capacity; never auto-picked. Absent means the
   * player has not chosen yet and the allowance should be surfaced instead.
   */
  selectedCantrips?: string[];
  /**
   * Leveled spells the player chose to learn this level, for known-casters that
   * add to a fixed spells-known list (spell ids). Never auto-picked.
   */
  selectedKnownSpells?: string[];
  featChoices?: {
    // Store choices made for feats during level-up (e.g., selected ability score, spells, etc.)
    [featId: string]: FeatChoice;
  };
}

// -----------------------------------------------------------------------------
// Spellcasting resources
// -----------------------------------------------------------------------------
export interface ResourceVial {
  current: number;
  max: number;
}

export type SpellSlots = Record<`level_${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`, ResourceVial>;

/** Saved choices for the next eligible rest; never the currently castable list. */
export interface SpellPreparationPlan {
  basePreparedSpells: string[];
  preparedSpells: string[];
  spellLevels: Record<string, number>;
  rulesEdition: import('../config/rulesEdition').RulesEdition;
}

export interface SpellbookData {
  knownSpells: string[];
  preparedSpells: string[];
  cantrips: string[];
  racialSpellGrants?: RacialSpellGrant[];
  preparationPlan?: SpellPreparationPlan;
}

export type ResetCondition = 'short_rest' | 'long_rest' | 'daily' | 'combat';

export interface LimitedUseAbility {
  name: string;
  current: number;
  max: number | 'proficiency_bonus' | 'charisma_mod' | 'strength_mod' | 'dexterity_mod' | 'constitution_mod' | 'intelligence_mod' | 'wisdom_mod';
  resetOn: ResetCondition;
}

export type LimitedUses = Record<string, LimitedUseAbility>;

export type HitDieSize = 6 | 8 | 10 | 12;

export interface HitPointDicePool {
  die: HitDieSize;
  current: number;
  max: number;
}

// Short-rest spend selections by die size (per character).
export type HitPointDiceSpend = Partial<Record<HitDieSize, number>>;
// Short-rest spend selections keyed by character id.
export type HitPointDiceSpendMap = Record<string, HitPointDiceSpend>;

export interface RacialSelectionData {
  choiceId?: string;
  /** Explicit Small/Medium choice for species such as Changeling. */
  size?: 'Small' | 'Medium';
  spellAbility?: AbilityScoreName;
  skillIds?: string[];
  toolIds?: string[];
  selectedSpellIds?: string[];
}

// Racial rest choices are selected during rest resolution instead of initial
// character creation. Keep this shape intentionally permissive so species
// features can store a selected option plus optional spell/ability/tool payloads
// without forcing every rest-powered feature into a separate character field.
export interface RacialRestChoiceData {
  /** Only proficiencies actually added by this rest. Empty lists preserve pre-existing training on replacement. */
  trainingGrants?: { skillIds: string[]; toolIds: string[]; weaponIds: string[] };
  choiceId?: string;
  optionId?: string;
  spellAbility?: AbilityScoreName;
  skillIds?: string[];
  toolIds?: string[];
  weaponIds?: string[];
  selectedSpellIds?: string[];
  season?: string;
}

export type TransportMode = 'foot' | 'mounted';

export interface RacialBreathWeapon {
  areaShape: 'cone' | 'line';
  areaSize: number;
  saveAbility: AbilityScoreName;
  damageDice: string;
  damageType: string;
  scaling: { level: number; dice: string }[];
}

// -----------------------------------------------------------------------------
// Characters
// -----------------------------------------------------------------------------
export interface PlayerCharacter {
  /** Versioned recovery of an authored recruit's discarded met-NPC mechanics.
   * Saved once so later gear changes or injuries never restore that old build. */
  retainedNpcBuild?: { version: 1; npcId: string };
  /** Once-only authored class choices; never a resource-refill instruction. */
  authoredCapabilities?: { version: 1; profileId: string };
  id: string;
  name: string;
  /**
   * Preview-only capability switches. These never come from campaign saves or
   * character creation; Design Preview uses them to make a disposable playtest
   * character inspectable without weakening ordinary resource rules.
   */
  devPlaytest?: {
    unlimitedSpellSlots: boolean;
  };
  soul?: any; // CompanionSoul; - defined as any to avoid circular deps
  age?: number;
  ageSizeOverride?: 'Tiny' | 'Small' | 'Medium' | 'Large' | 'Huge' | 'Gargantuan';
  background?: string; // Background ID
  level?: number;
  xp?: number;
  /** The subclass chosen at level 3 (id from SUBCLASSES[class.id]). */
  subclassId?: string;
  /**
   * Hunter's Prey (Hunter ranger, level 3): which of Colossus Slayer, Giant
   * Killer, and Horde Breaker this ranger took. The option is a level-3 choice
   * the player makes once, so it lives on the persistent character and is
   * projected onto `CombatCharacter.hunterPreyChoice` by
   * `createPlayerCombatCharacter`. Without it the Hunter riders in
   * `utils/combat/hunterUtils` can never pass their `wrong_choice` gate.
   */
  hunterPreyChoice?: 'colossus_slayer' | 'giant_killer' | 'horde_breaker';
  /**
   * Primal Companion (Beast Master ranger, level 3): the beast form this ranger
   * summons. Held here for the same reason as `hunterPreyChoice` — it is a
   * persistent choice, and `utils/combat/beastMasterUtils.bindPrimalBeast`
   * needs it when the companion token is built.
   */
  primalBeastForm?: 'land' | 'sea' | 'sky';
  /**
   * Starting gold handed off from character creation to the new game (class
   * package + background coin). Consumed by START_GAME_SUCCESS to seed
   * state.gold, then stripped — it is not persisted on the live character.
   */
  startingGold?: number;
  proficiencyBonus?: number;
  race: Race;
  class: Class;
  modifiers?: {
    advantage: string[];
    disadvantage: string[];
    bonuses: string[];
    baseArmorClass?: number;
    acBonus?: number;
    reachBonus?: number;
    powerfulBuild?: boolean;
    unendingBreath?: boolean;
    languages?: string[];
    skillProficiencies?: string[];
    weaponProficiencies?: string[];
    armorProficiencies?: string[];
    initiativeBonus?: number;
    initiativeProficiency?: boolean;
    ignoreDifficultTerrain?: boolean;
    terrainPolicyId?: TerrainMovementPolicyId;
    terrainPolicy?: TerrainMovementPolicy;
    breathWeapon?: RacialBreathWeapon;
    reactions?: any[]; // Using any[] for now to avoid complex circular dependencies with RacialReaction
    savageAttacks?: boolean;
  };
  /**
   * Legacy multiclass/backup class list used by older systems (puzzles/skill checks).
   */
  classes?: Class[];
  /**
   * Optional class-level breakdown used for multiclass features (e.g., Hit Dice pools).
   * When absent, systems assume the full level belongs to `class`.
   */
  classLevels?: Record<string, number>;
  abilityScores: AbilityScores;
  finalAbilityScores: AbilityScores;
  /**
   * Legacy statline kept for puzzle/lock/plate systems that still rely on lowercase ability keys.
   */
  stats?: CharacterStats;
  skills: Skill[];
  toolProficiencies?: string[];
  savingThrowProficiencies?: AbilityScoreName[];
  weaponProficiencies?: string[];
  armorProficiencies?: string[];
  feats?: string[]; // IDs of selected feats
  initiativeBonus?: number;
  initiativeProficiency?: boolean;
  ignoreDifficultTerrain?: boolean;
  terrainPolicyId?: TerrainMovementPolicyId;
  terrainPolicy?: TerrainMovementPolicy;
  hp: number;
  maxHp: number;
  tempHP?: number;
  heroicInspiration?: boolean;
  isFlying?: boolean;
  /**
   * Hit Point Dice (Hit Dice) available for spending during Short Rests.
   * 2024 rules: a character has 1 at level 1 and gains 1 each level thereafter.
   * Long Rests restore all spent Hit Point Dice.
   */
  hitPointDice?: HitPointDicePool[];
  armorClass: number;
  speed: number;
  darkvisionRange: number;
  selectedWeaponMasteries?: string[];
  transportMode: TransportMode;
  spellcastingAbility?: 'intelligence' | 'wisdom' | 'charisma';
  spellSlots?: SpellSlots;
  spellbook?: SpellbookData;
  resistances?: DamageType[];
  immunities?: DamageType[];
  vulnerabilities?: DamageType[];
  limitedUses?: LimitedUses;
  activeEffects?: ActiveEffect[]; // For temporary spell effects (e.g. Shield, Mage Armor)
  statusEffects: StatusEffect[]; // Required for status effects
  conditions?: string[];
  selectedFightingStyle?: FightingStyle;
  selectedDivineOrder?: 'Protector' | 'Thaumaturge';
  selectedDruidOrder?: 'Magician' | 'Warden';
  selectedWarlockPatron?: string;
  racialSelections?: Record<string, RacialSelectionData>;
  racialRestChoices?: Record<string, RacialRestChoiceData>;
  featChoices?: {
    // Store choices made for feats (e.g., selected ability score, spells, etc.)
    [featId: string]: FeatChoice;
  };
  equippedItems: Partial<Record<EquipmentSlotType, Item>>;
  /** Text description of character appearance for AI portrait generation */
  visualDescription?: string;
  /** URL (local path or https URL) for an AI-generated character portrait */
  portraitUrl?: string;
  /** Visual customization for layered sprites */
  visuals?: {
    gender: 'Male' | 'Female';
    skinColor: number;
    hairStyle?: string;
    clothingStyle?: string;
    pantsStyle?: string;
    bootsStyle?: string;
  };
  /** The player's chosen 3D look (race appearance customizer, 2026-11-05):
   * skin, eye and hair colors, height and build inside the species band, and
   * the hair, beard and horn builds. Read by recipeFromCharacter for every
   * 3D body of this character. Absent on older saves and on NPCs. */
  appearance?: EntityAppearance;
  /** Rich NPC data from the NPC generator for party members with full biography details */
  richNpcData?: {
    /** Character age based on race-appropriate ranges */
    age: number;
    /** Family members generated for the character */
    family: FamilyMember[];
    /** Full physical description text from NPC generator */
    physicalDescription: string;
    /** Background ID for the character */
    backgroundId: string;
  };
}

export interface TempPartyMember {
  id: string;
  name: string;
  level: number;
  classId: string;
}

export interface SelectableClass {
  id: string;
  name: string;
  description: string;
}

// --- NEW INTERFACE FOR MISSING CHOICES ---
export interface MissingChoiceOption {
  id: string;
  label: string;
  description?: string;
  [key: string]: unknown;
}

export interface MissingChoice {
  id: string; // Unique ID of the choice type (e.g., 'dragonborn_ancestry')
  label: string; // Display label (e.g., "Draconic Ancestry")
  description: string;
  type: 'race' | 'class'; // Source of the missing choice
  options: MissingChoiceOption[];
}
