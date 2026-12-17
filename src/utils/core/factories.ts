/**
 * ARCHITECTURAL CONTEXT:
 * This file is the central test-fixture factory (`src/utils/core/factories.ts`).
 * It builds complete, type-valid mock instances of `Spell`, `Faction`,
 * `CommandContext`, `PlayerCharacter`, `GameState`, `CombatCharacter`,
 * `CombatState`, `Item`, `Quest`, `Monster`, and `GameMessage` with defensive
 * fallbacks so unit tests only have to specify the fields under test.
 *
 * Recent updates:
 * - Restored `initialGameState` parity in `createMockGameState` (GG-182): the
 *   5 modal visibility booleans (`isSalvageModalVisible`, `isBankModalVisible`,
 *   `isRealEstateModalVisible`, `isShopModalVisible`, `isTradeRouteModalVisible`)
 *   and `worldforgeTerrainRevision: CURRENT_TERRAIN_REVISION` are initialized in both normal and
 *   fallback returns so `factories.test.ts` key-parity assertions pass.
 *
 * @file src/utils/core/factories.ts
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 14/12/2026, 00:29:06
 * Dependents: components/DesignPreview/steps/PreviewCombatScenarios.tsx, components/DesignPreview/steps/PreviewEconCraft.tsx, components/DesignPreview/steps/scenarioControls/areaEffectScenarioControls.ts, components/DesignPreview/steps/scenarioControls/counterspellNestedReactionsScenarioControls.ts, components/DesignPreview/steps/scenarioControls/dispelMagicCleanupScenarioControls.ts, components/DesignPreview/steps/scenarioControls/forcedMovementScenarioControls.ts, components/DesignPreview/steps/scenarioControls/spellSlotsUpcastingScenarioControls.ts, components/DesignPreview/steps/scenarioControls/sustainActionsOngoingControlScenarioControls.ts, components/DesignPreview/steps/scenarioControls/teleportationOccupiedSpacesScenarioControls.ts, utils/core/index.ts
 * Imports: 14 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  Spell,
  SpellSchool,
  SpellRarity,
  SpellAttackType,
  DamageEffect,
  DamageType
} from '@/types/spells';

import { CURRENT_TERRAIN_REVISION } from '../../systems/worldforge/region/terrainRevisions';
import { getGameEpoch, getGameDay } from '@/utils/core/timeUtils';
import { createEmptyWorldFactStore } from '../../systems/facts/worldFactStore';
import { DEFAULT_RULES_EDITION } from '../../config/rulesEdition';
import { DEFAULT_ALLOW_SAVE_SCUM, INITIAL_DICE_SAVE_COUNTER } from '../../config/saveScum';
import {
  GameState,
  GamePhase,
  PlayerCharacter,
  CombatCharacter,
  Item,
  GameMessage,
  Monster,
  AbilityScores,
  Race,
  Class,
  TransportMode,
  CombatState,
  QuestStatus,
  ItemType,
  Faction
} from '@/types/index';
import type { Quest, QuestDefinition } from '@/types/quests';
import type { SpellSlots } from '@/types/combat';
import { adaptQuestDefinitionToQuest } from '@/systems/quests/questAdapter';

import {
  TurnState
} from '@/types/combat';

import { CommandContext } from '@/commands/base/SpellCommand';
import { v4 as uuidv4 } from 'uuid';
import { buildHitPointDicePools } from '@/utils/character';
import { createEmptyHistory } from '../world/historyUtils';
import { INITIAL_GAME_ENTRY_STATE } from '@/systems/gameEntry/types';

/**
 * [Warden] Hardened factories against failures in uuid generation or time utilities.
 * Also ensures that returned objects are valid even if overrides are malformed.
 */

// Helper to safely generate a UUID, falling back to random string if it fails
const safeUuid = (): string => {
  try {
    return uuidv4();
  } catch (e) {
    console.error("Warden: uuidv4 failed, using fallback", e);
    return `fallback-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }
};

/**
 * Creates a mock Spell object with sensible defaults.
 * @param overrides Partial<Spell> to override default values.
 * @returns A complete Spell object.
 */
export function createMockSpell(overrides: Partial<Spell> = {}): Spell {
  try {
    const defaultDamageEffect: DamageEffect = {
      type: "DAMAGE",
      trigger: { type: "immediate" },
      condition: { type: "hit" },
      description: "Mock damage effect.",
      damage: { dice: "1d8", type: DamageType.Fire }
    };

    const defaultTargeting = {
      type: "single",
      range: 60,
      maxTargets: 1,
      validTargets: ["creatures"],
      lineOfSight: true,
      // SpellValidator expects areaOfEffect on all targeting payloads.
      areaOfEffect: { shape: "Sphere", size: 0 },
      filter: {
        // Targeting filters have grown into several explicit subfamilies so
        // spell tests can exercise willingness, object gates, communication
        // prerequisites, ability thresholds, and self/other restrictions without
        // hiding those mechanics behind prose. The factory uses neutral values
        // so individual tests only override the rule they care about.
        willing: "not_applicable",
        objectEligibility: {
          wornOrCarried: "not_applicable",
          magicalStatus: "not_applicable",
          fixedToSurface: "not_applicable",
          maxSize: "not_applicable",
          maxWeightPounds: "not_applicable",
          maxWeightScaling: "not_applicable",
        },
        communicationPrerequisites: {
          canHearCaster: "not_applicable",
          canUnderstandCaster: "not_applicable",
          canSeeCaster: "not_applicable",
        },
        abilityThreshold: {
          ability: "not_applicable",
          operator: "not_applicable",
          value: "not_applicable",
        },
        selfRelation: "not_applicable",
        creatureTypes: [],
        excludeCreatureTypes: [],
        sizes: [],
        alignments: [],
        hasCondition: [],
        isNativeToPlane: false,
      },
    } as unknown as Spell['targeting'];

    return {
      id: `spell-${safeUuid()}`,
      name: "Mock Spell",
      aliases: [],
      level: 1,
      school: "Evocation" as SpellSchool,
      source: "core",
      legacy: false,
      classes: ["Wizard"],
      subClasses: [],
      subClassesVerification: "unverified",
      description: "A mock spell for testing.",
      ritual: false,
      rarity: "common" as SpellRarity,
      attackType: "ranged" as SpellAttackType,

      castingTime: {
        value: 1,
        unit: "action",
        combatCost: {
          type: "action",
          condition: ""
        },
        explorationCost: {
          value: 0,
          unit: "minute"
        }
      },

      range: {
        type: "ranged",
        distance: 60
      },

      components: {
        verbal: true,
        somatic: true,
        material: false,
        materialDescription: "",
        materialCost: 0,
        isConsumed: false
      },

      duration: {
        type: "instantaneous",
        value: 0,
        unit: "round",
        concentration: false
      },

      targeting: defaultTargeting,

      effects: [defaultDamageEffect],

      arbitrationType: "mechanical",
      aiContext: {
        prompt: "",
        playerInputRequired: false
      },
      higherLevels: "",
      tags: [],

      ...overrides
    };
  } catch (error) {
    console.error("Warden: createMockSpell failed", error);
    // Return a bare-minimum safe object to prevent downstream crashes
    return {
      id: "error-spell",
      name: "Error Spell",
      level: 0,
      school: "Universal" as SpellSchool,
      classes: [],
      subClasses: [],
      subClassesVerification: "unverified",
      description: "Failed to create spell.",
      ritual: false,
      rarity: "common",
      attackType: "ranged",
      castingTime: { value: 1, unit: "action" },
      range: { type: "ranged", distance: 0 },
      components: { verbal: false, somatic: false, material: false },
      duration: { type: "instantaneous", concentration: false },
      targeting: { type: "self", validTargets: ["self"] },
      effects: [],
      arbitrationType: "mechanical",
      aiContext: { prompt: "", playerInputRequired: false }
    } as Spell;
  }
}

/**
 * Creates a mock Faction object.
 */
export function createMockFaction(overrides: Partial<Faction> = {}): Faction {
  try {
    const base = {
      id: `faction-${safeUuid()}`,
      name: "Mock Faction",
      description: "A generic mock faction.",
      type: "NOBLE_HOUSE",
      colors: { primary: "#000000", secondary: "#ffffff" },
      ranks: [],
      allies: [],
      enemies: [],
      rivals: [],
      relationships: {},
      values: [],
      hates: [],
      power: 50,
      assets: [],

      // Living economy fields (required by Faction)
      treasury: 0,
      taxRate: 0,
      controlledRegionIds: [],
      controlledRouteIds: [],
      economicPolicy: 'mercantile',
      tradeGoodPriorities: [],

      ...overrides,
    // Dynamic property assignment in object factory defaults
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    base.treasury = base.treasury ?? 0;
    base.taxRate = base.taxRate ?? 0;
    base.controlledRegionIds = base.controlledRegionIds ?? [];
    base.controlledRouteIds = base.controlledRouteIds ?? [];
    base.economicPolicy = base.economicPolicy ?? 'mercantile';
    base.tradeGoodPriorities = base.tradeGoodPriorities ?? [];

    return base as Faction;
  } catch (error) {
    console.error("Warden: createMockFaction failed", error);
    return {
      id: "error-faction",
      name: "Error Faction",
      description: "Failed to create faction.",
      type: "NOBLE_HOUSE",
      colors: { primary: "#000", secondary: "#fff" },
      ranks: [],
      allies: [],
      enemies: [],
      rivals: [],
      relationships: {},
      values: [],
      hates: [],
      power: 0,
      assets: [],
      treasury: 0,
      taxRate: 0,
      controlledRegionIds: [],
      controlledRouteIds: [],
      economicPolicy: 'mercantile',
      tradeGoodPriorities: [],
    } as Faction;
  }
}

/**
 * Creates a mock CommandContext object with sensible defaults.
 * @param overrides Partial<CommandContext> to override default values.
 * @returns A complete CommandContext object.
 */
export function createMockCommandContext(overrides: Partial<CommandContext> = {}): CommandContext {
  try {
    // Use existing factories for complex sub-objects to ensure validity
    const caster = createMockCombatCharacter({
      id: `caster-${safeUuid()}`,
      name: 'Mock Caster'
    });

    const target = createMockCombatCharacter({
      id: `target-${safeUuid()}`,
      name: 'Mock Target'
    });

    return {
      spellId: `spell-${safeUuid()}`,
      spellName: 'Mock Spell',
      castAtLevel: 1,
      caster,
      targets: [target],
      gameState: createMockGameState(),
      // Optional fields remain undefined unless overridden
      ...overrides
    };
  } catch (error) {
    console.error("Warden: createMockCommandContext failed", error);
    // Minimal fallback
    return {
      spellId: 'error-context',
      spellName: 'Error Context',
      castAtLevel: 1,
      caster: createMockCombatCharacter({ id: 'fallback-caster' }),
      targets: [],
      gameState: createMockGameState()
    };
  }
}

/**
 * Creates a mock PlayerCharacter object with sensible defaults.
 */
export function createMockPlayerCharacter(overrides: Partial<PlayerCharacter> = {}): PlayerCharacter {
  try {
    const mockRace: Race = {
      id: 'human',
      name: 'Human',
      description: 'Versatile and adaptable.',
      traits: []
    };

    const mockClass: Class = {
      id: 'fighter',
      name: 'Fighter',
      description: 'A master of martial combat.',
      hitDie: 10,
      primaryAbility: ['Strength', 'Constitution'],
      savingThrowProficiencies: ['Strength', 'Constitution'],
      skillProficienciesAvailable: [],
      numberOfSkillProficiencies: 2,
      armorProficiencies: [],
      weaponProficiencies: [],
      features: [],
      spellcasting: {
        ability: 'Intelligence',
        knownCantrips: 0,
        knownSpellsL1: 0,
        spellList: []
      }
    };

    const mockAbilities: AbilityScores = {
      Strength: 10,
      Dexterity: 10,
      Constitution: 10,
      Intelligence: 10,
      Wisdom: 10,
      Charisma: 10
    };

    const level = overrides.level ?? 1;
    // Seed class levels so mock characters have valid Hit Dice pools.
    const baseCharacter: PlayerCharacter = {
      id: overrides.id ?? `char-${safeUuid()}`,
      name: overrides.name ?? "Mock Hero",
      race: overrides.race ?? mockRace,
      class: overrides.class ?? mockClass,
      level,
      abilityScores: overrides.abilityScores ?? mockAbilities,
      finalAbilityScores: overrides.finalAbilityScores ?? mockAbilities,
      skills: overrides.skills ?? [],
      hp: overrides.hp ?? 10,
      maxHp: overrides.maxHp ?? 10,
      armorClass: overrides.armorClass ?? 10,
      speed: overrides.speed ?? 30,
      darkvisionRange: overrides.darkvisionRange ?? 0,
      transportMode: (overrides.transportMode ?? 'foot') as TransportMode,
      equippedItems: overrides.equippedItems ?? {},
      statusEffects: overrides.statusEffects ?? [], // Initialize statusEffects
      classLevels: overrides.classLevels ?? { [mockClass.id]: level },
      ...overrides
    };
    if (!baseCharacter.hitPointDice) {
      // Ensure Hit Dice pools exist even when overrides omit them.
      const resolvedClassLevels = baseCharacter.classLevels ?? { [baseCharacter.class.id]: baseCharacter.level ?? 1 };
      baseCharacter.classLevels = resolvedClassLevels;
      baseCharacter.hitPointDice = buildHitPointDicePools(baseCharacter, { classLevels: resolvedClassLevels });
    }
    return baseCharacter;
  } catch (error) {
    console.error("Warden: createMockPlayerCharacter failed", error);
    // Return minimal safe object
    return {
      id: "error-char",
      name: "Error Hero",
      race: { id: "human", name: "Human", description: "", traits: [] },
      class: {
        id: "fighter", name: "Fighter", description: "", hitDie: 10,
        primaryAbility: [], savingThrowProficiencies: [],
        skillProficienciesAvailable: [], numberOfSkillProficiencies: 0,
        armorProficiencies: [], weaponProficiencies: [], features: [],
        spellcasting: {
          ability: 'Intelligence',
          knownCantrips: 0,
          knownSpellsL1: 0,
          spellList: []
        }
      },
      level: 1,
      classLevels: { fighter: 1 },
      abilityScores: { Strength: 10, Dexterity: 10, Constitution: 10, Intelligence: 10, Wisdom: 10, Charisma: 10 },
      finalAbilityScores: { Strength: 10, Dexterity: 10, Constitution: 10, Intelligence: 10, Wisdom: 10, Charisma: 10 },
      skills: [],
      hp: 1, maxHp: 1, armorClass: 10, speed: 30, darkvisionRange: 0,
      transportMode: 'foot' as TransportMode,
      equippedItems: {},
      statusEffects: []
    } as PlayerCharacter;
  }
}

/**
 * Creates a mock GameState object with sensible defaults.
 * @param overrides Partial<GameState> to override default values.
 * @returns A complete GameState object.
 */
export function createMockGameState(overrides: Partial<GameState> = {}): GameState {
  try {
    const resolvedGameTime = overrides.gameTime ?? getGameEpoch();
    const base = {
      phase: GamePhase.PLAYING,
      rulesEdition: DEFAULT_RULES_EDITION,
      allowSaveScum: DEFAULT_ALLOW_SAVE_SCUM,
      diceSaveCounter: INITIAL_DICE_SAVE_COUNTER,
      party: [],
      tempParty: null,
      inventory: [],
      gold: 100,
      currentLocationId: "village-center",
      messages: [],
      isLoading: false,
      loadingMessage: null,
      isImageLoading: false,
      error: null,
      worldSeed: 12345,
      // Mirrors initialState.ts so mock game states carry the current terrain source revision.
      worldforgeTerrainRevision: CURRENT_TERRAIN_REVISION,
      isMapVisible: true,
      isPartyOverlayVisible: true,
      isNpcTestModalVisible: false,
      isLogbookVisible: false,
      isGameGuideVisible: false,
      dynamicLocationItemIds: {},
      currentLocationActiveDynamicNpcIds: null,
      geminiGeneratedActions: [],
      characterSheetModal: {
        isOpen: false,
        character: null
      },
      gameTime: resolvedGameTime, // This can fail if timeUtils is broken
      // Default short rest tracker aligned to the mock game clock.
      lodgingReservations: [], lodgingOffer: null, lodgingRestAdmission: null,
      // Same starting values as initialGameState: no long rest yet, no partial travel minute.
      lastLongRestAt: null, travelMinutesRemainder: 0,
      travelFatigue: { minutes: 0, restCompletedAt: null },
      shortRestTracker: {
        restsTakenToday: 0,
        lastRestDay: getGameDay(resolvedGameTime),
        lastRestEndedAtMs: null,
      },

      isDevMenuVisible: false,
      isPartyEditorVisible: false,
      isGeminiLogViewerVisible: false,
      geminiInteractionLog: [],
      isOllamaLogViewerVisible: false,
      isUnifiedLogViewerVisible: overrides.isUnifiedLogViewerVisible ?? false,
      ollamaInteractionLog: [],
      hasNewRateLimitError: false,
      isOllamaDependencyModalVisible: false,
      devModelOverride: null,
      isDevModeEnabled: overrides.isDevModeEnabled ?? false,

      isEncounterModalVisible: false,
      generatedEncounter: null,
      encounterSources: null,
      encounterError: null,

      currentEnemies: null,

      lastInteractedNpcId: null,
      lastNpcResponse: null,

      adventureLog: [],
      discoveryLog: [],
      unreadDiscoveryCount: 0,
      isDiscoveryLogVisible: false,
      isGlossaryVisible: false,

      npcMemory: {},
      worldFacts: createEmptyWorldFactStore(),
      battlefieldSourceGap: null,

      locationResidues: {},

      metNpcIds: [],

      merchantModal: {
        isOpen: false,
        merchantName: "",
        merchantInventory: [],
      },

      fences: {},

      // Intriguer: Faction System
      factions: {},
      playerFactionStandings: {},
      companions: {},

      // Templar: Religion System
      divineFavor: {},
      isDivineFavorVisible: false,
      temples: {},

      // Shadowbroker: Crime System
      notoriety: {
        globalHeat: 0,
        localHeat: {},
        knownCrimes: [],
        bounties: []
      },

      // Economy System
      economy: {
        marketEvents: [],
        tradeRoutes: [],
        globalInflation: 0,
        regionalWealth: {},
        marketFactors: {
          scarcity: [],
          surplus: []
        },
        buyMultiplier: 1.0,
        sellMultiplier: 0.5,
        activeEvents: []
      },

      questLog: [],
      notifications: [],

      religion: {
        divineFavor: {},
        discoveredDeities: [],
        activeBlessings: []
      },

      dynamicLocations: {},
      dynamicNPCs: {},
      generatedNpcs: {}, // Generated NPC registry for test state parity.
      defeatedNpcIds: [],
      environment: {
        precipitation: 'none',
        temperature: 'temperate',
        wind: { direction: 'north', speed: 'calm' },
        visibility: 'clear'
      },
      naval: { playerShips: [], activeShipId: null, currentVoyage: null, knownPorts: [] },
      isThievesGuildVisible: false,
      isNavalDashboardVisible: false,
      isNobleHouseListVisible: false,
      isTradeRouteDashboardVisible: false,
      isInvestmentBoardVisible: false,
      isEconomyLedgerVisible: false,
      isCourierPouchVisible: false,
      isCommerceDeskVisible: false,
      activeDialogueSession: null,
      isDialogueInterfaceOpen: false,
      activeRumors: [],
      worldHistory: createEmptyHistory(),
      townSim: {},
      activeHeist: null,
      activeContracts: [],
      playerIdentity: undefined,
      legacy: undefined,
      strongholds: {},

      // Economy: Investments & Information Delivery (required fields)
      playerInvestments: [],
      pendingCouriers: [],
      businesses: {},
      worldBusinesses: {},
      activeRitual: null,
      banterCooldowns: {},
      banterDebugLog: [],
      isLockpickingModalVisible: false,
      activeLock: null,
      isDiceRollerVisible: false,
      visualDiceEnabled: true,

      underdark: {
        currentDepth: 0,
        currentBiomeId: 'cavern_standard',
        lightLevel: 'bright',
        activeLightSources: [],
        faerzressLevel: 0,
        wildMagicChance: 0,
        sanity: {
          current: 100,
          max: 100,
          madnessLevel: 0
        }
      },

      isQuestLogVisible: false,
      isNoticeBoardVisible: false,
      isBroadsheetVisible: false,
      broadsheetSnapshot: undefined,

      worldViewMode: 'atlas',
      mapSurface: 'classic',
      playerWorldPos: null,
      entry3DAnchor: null,
      // Native Atlas continuity begins empty; focused tests opt into an exact
      // address/current-position pair when proving ground round trips.
      atlasGroundAddress: null,
      atlasGroundPosition: null,
      // Canonical player presence (cell-native world, Stage 2). Null until a
      // spawn/move records it; readers still use the derived legacy fields.
      playerCell: null,
      // Ground-mode resume positions use tile-local meters and begin unset in
      // tests unless a specific renderer or save scenario overrides them.
      playerGroundPos: null,
      // Worldforge plot edits start empty in test states; reducers append JSON-safe
      // deltas here so save/load tests do not need a live generator.
      worldforgeDeltas: [],
      // Deterministic WorldForge encounters begin unconsumed in test states.
      // Individual event-policy tests override this list with saved receipts.
      worldforgeEncounterReceipts: [],
      // SP4 discovery: no hidden places revealed yet.
      discoveredHiddenSites: [],
      // Dungeon lifecycle tests begin with no entered canonical receipts.
      dungeonExpeditions: {},
      // Ecology clearing remains separate from expedition details but starts in sync.
      clearedDungeons: [],

      archivedBanters: [],

      // Parity block: these fields are initialized in src/state/initialState.ts and
      // MUST be mirrored here so the test factory matches a real fresh GameState.
      // Guarded by factories.parity.test.ts (every initialGameState key exists here).
      autoSaveEnabled: true,
      combatDifficulty: 'normal',
      isLongRestModalVisible: false,
      isShortRestModalVisible: false,
      isThreeDVisible: false,
      extractedBattleMap: null,
      gameEntry: INITIAL_GAME_ENTRY_STATE,
      thievesGuild: {
        memberId: 'player',
        guildId: 'shadow_hands',
        rank: 0,
        reputation: 0,
        activeJobs: [],
        availableJobs: [],
        completedJobs: [],
        servicesUnlocked: []
      },
      activeConversation: null,
      isPuzzleRuntimeVisible: false,
      activePuzzle: null,
      isThievesGuildSafehouseVisible: false,
      selectedGlossaryTermForModal: undefined,
      saveVersion: undefined,
      saveTimestamp: undefined,
      isSalvageModalVisible: false,
      isBankModalVisible: false,
      isRealEstateModalVisible: false,
      isShopModalVisible: false,
      isTradeRouteModalVisible: false,

      ...overrides,
    // Dynamic property assignment in object factory defaults
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    // Ensure required fields remain non-optional even after spreading Partial<GameState>.
    base.playerInvestments = base.playerInvestments ?? [];
    base.pendingCouriers = base.pendingCouriers ?? [];
    base.businesses = base.businesses ?? {};
    base.isEconomyLedgerVisible = base.isEconomyLedgerVisible ?? false;
    base.isCourierPouchVisible = base.isCourierPouchVisible ?? false;
    base.isCommerceDeskVisible = base.isCommerceDeskVisible ?? false;

    return base as GameState;
  } catch (error) {
    console.error("Warden: createMockGameState failed", error);
    // Extreme fallback - manually construct Date if timeUtils failed
    return {
      phase: GamePhase.GAME_OVER, // Safer phase to land in on error
      party: [],
      tempParty: null,
      inventory: [],
      gold: 0,
      currentLocationId: "error",
      messages: [],
      isLoading: false,
      loadingMessage: "System Error",
      isImageLoading: false,
      error: "Critical Factory Error",
      worldSeed: 0,
      worldforgeTerrainRevision: CURRENT_TERRAIN_REVISION,
      isMapVisible: false,
      isPartyOverlayVisible: false,
      isNpcTestModalVisible: false,
      isLogbookVisible: false,
      isGameGuideVisible: false,
      // Required GameState fields — keep the extreme-fallback shape valid.
      isPuzzleRuntimeVisible: false,
      activePuzzle: null,
      dynamicLocationItemIds: {},
      currentLocationActiveDynamicNpcIds: null,
      geminiGeneratedActions: [],
      characterSheetModal: { isOpen: false, character: null },
      gameTime: new Date(),
      // Keep rest tracking stable in the fallback state.
      lodgingReservations: [], lodgingOffer: null, lodgingRestAdmission: null,
      lastLongRestAt: null, travelMinutesRemainder: 0,
      travelFatigue: { minutes: 0, restCompletedAt: null },
      shortRestTracker: {
        restsTakenToday: 0,
        lastRestDay: getGameDay(new Date()),
        lastRestEndedAtMs: null,
      },
      isDevMenuVisible: true, // Allow dev menu to potentially fix
      isPartyEditorVisible: false,
      isGeminiLogViewerVisible: false,
      isOllamaLogViewerVisible: false,
      isUnifiedLogViewerVisible: false,
      geminiInteractionLog: [],
      ollamaInteractionLog: [],
      hasNewRateLimitError: false,
      isOllamaDependencyModalVisible: false,
      devModelOverride: null,
      isDevModeEnabled: false,
      isEncounterModalVisible: false,
      generatedEncounter: null,
      encounterSources: null,
      encounterError: null,
      currentEnemies: null,
      lastInteractedNpcId: null,
      lastNpcResponse: null,
      adventureLog: [],
      discoveryLog: [],
      unreadDiscoveryCount: 0,
      isDiscoveryLogVisible: false,
      isGlossaryVisible: false,
      npcMemory: {},
      locationResidues: {},
      metNpcIds: [],
      merchantModal: { isOpen: false, merchantName: "", merchantInventory: [] },
      fences: {},
      factions: {},
      playerFactionStandings: {},
      companions: {},
      divineFavor: {},
      temples: {},
      notoriety: { globalHeat: 0, localHeat: {}, knownCrimes: [], bounties: [] },
      economy: {
        marketEvents: [],
        tradeRoutes: [],
        globalInflation: 0,
        regionalWealth: {},
        marketFactors: { scarcity: [], surplus: [] },
        buyMultiplier: 1,
        sellMultiplier: 0.5,
        activeEvents: []
      },
      questLog: [],
      notifications: [],
      religion: { divineFavor: {}, discoveredDeities: [], activeBlessings: [] },
      dynamicLocations: {},
      dynamicNPCs: {},
      generatedNpcs: {},
      defeatedNpcIds: [],
      environment: {
        precipitation: 'none',
        temperature: 'temperate',
        wind: { direction: 'north', speed: 'calm' },
        visibility: 'clear'
      },
      naval: { playerShips: [], activeShipId: null, currentVoyage: null, knownPorts: [] },
      isThievesGuildVisible: false,
      isNavalDashboardVisible: false,
      isNobleHouseListVisible: false,
      isTradeRouteDashboardVisible: false,
      isInvestmentBoardVisible: false,
      isEconomyLedgerVisible: false,
      isCourierPouchVisible: false,
      isCommerceDeskVisible: false,
      activeDialogueSession: null,
      isDialogueInterfaceOpen: false,
      activeRumors: [],
      worldHistory: createEmptyHistory(),
      townSim: {},
      activeHeist: null,
      activeContracts: [],
      playerIdentity: undefined,
      legacy: undefined,
      strongholds: {},
      playerInvestments: [],
      pendingCouriers: [],
      businesses: {},
      worldBusinesses: {},
      activeRitual: null,
      banterCooldowns: {},
      archivedBanters: [],
      banterDebugLog: [],
      isLockpickingModalVisible: false,
      activeLock: null,
      isDiceRollerVisible: false,
      visualDiceEnabled: true,
      underdark: { currentDepth: 0, currentBiomeId: 'cavern_standard', lightLevel: 'dim', activeLightSources: [], faerzressLevel: 0, wildMagicChance: 0, sanity: { current: 100, max: 100, madnessLevel: 0 } },
      isQuestLogVisible: false,
      isNoticeBoardVisible: false,
      isBroadsheetVisible: false,
      broadsheetSnapshot: undefined,
      worldViewMode: 'atlas',
      mapSurface: 'classic',
      playerWorldPos: null,
      entry3DAnchor: null,
      // Match the real initial state even when the factory falls back.
      atlasGroundAddress: null,
      atlasGroundPosition: null,
      // Canonical player presence (cell-native world, Stage 2); null in fallback.
      playerCell: null,
      // Keep the tile-local ground resume field present even in fallback states.
      playerGroundPos: null,
      // Keep the fallback GameState structurally complete even if factory setup fails.
      worldforgeDeltas: [],
      // Fallback states also begin without consumed generated-world encounters.
      worldforgeEncounterReceipts: [],
      discoveredHiddenSites: [],
      // Keep fallback states structurally complete for dungeon lifecycle consumers.
      dungeonExpeditions: {},
      clearedDungeons: []
    };
  }
}

// ============================================================================
// Combat Character Mock Factory
// ============================================================================
// Creates a combat participant for tests and simulations.
// In the game, combatants are either player characters, friendly summons, or
// hostile monsters. This factory provides a clean, fully-formed actor with
// sensible baseline stats (level 1 humanoid player) and empty lists for status
// effects, active conditions, and spell slots so tests don't crash when
// iterating over these collections.
// ============================================================================

/**
 * Creates a mock CombatCharacter object with sensible defaults.
 * Sets safe default collections (statusEffects: [], conditions: [], creatureTypes: ['Humanoid'],
 * team: 'player', level: 1, spellSlots: {}) and preserves nested defaults when partial overrides are provided.
 */
/** Fixtures may override selected nested fields; the returned actor remains complete. */
export type MockCombatCharacterOverrides = Omit<Partial<CombatCharacter>, 'stats' | 'spellSlots' | 'modifiers'> & {
  stats?: Partial<CombatCharacter['stats']>;
  spellSlots?: Partial<SpellSlots>;
  modifiers?: Partial<NonNullable<CombatCharacter['modifiers']>>;
  /** Legacy save-override fixtures carry per-cast consent outside the sheet. */
  voluntaryFailure?: boolean;
};

/** Unavailable levels have zero slots, matching the runtime nine-level contract. */
export function createMockSpellSlots(overrides: Partial<SpellSlots> = {}): SpellSlots {
  return {
    level_1: { current: 0, max: 0 }, level_2: { current: 0, max: 0 },
    level_3: { current: 0, max: 0 }, level_4: { current: 0, max: 0 },
    level_5: { current: 0, max: 0 }, level_6: { current: 0, max: 0 },
    level_7: { current: 0, max: 0 }, level_8: { current: 0, max: 0 },
    level_9: { current: 0, max: 0 }, ...overrides,
  };
}

export function createMockCombatCharacter(overrides: MockCombatCharacterOverrides = {}): CombatCharacter {
  try {
    // Default class definition for the mock combatant (Wizard archetype)
    const mockClass: Class = {
      id: "wizard",
      name: "Wizard",
      description: "A scholar who can wield magic.",
      hitDie: 6,
      primaryAbility: ["Intelligence"],
      savingThrowProficiencies: ["Intelligence", "Wisdom"],
      skillProficienciesAvailable: [],
      numberOfSkillProficiencies: 2,
      armorProficiencies: [],
      weaponProficiencies: [],
      features: [],
      spellcasting: {
        ability: 'Intelligence',
        knownCantrips: 0,
        knownSpellsL1: 0,
        spellList: []
      }
    };

    // Baseline combat participant properties
    const defaults: CombatCharacter = {
      id: `combat-char-${safeUuid()}`,
      name: "Mock Combatant",
      level: 1,
      team: 'player',
      creatureTypes: ['Humanoid'],
      currentHP: 10,
      maxHP: 10,
      initiative: 10,
      position: { x: 0, y: 0 },
      stats: {
        strength: 10,
        dexterity: 10,
        constitution: 10,
        intelligence: 10,
        wisdom: 10,
        charisma: 10,
        baseInitiative: 0,
        speed: 30,
        cr: "1/4"
      },
      abilities: [],
      statusEffects: [],
      spellSlots: createMockSpellSlots(),
      actionEconomy: {
        action: { used: false, remaining: 1 },
        bonusAction: { used: false, remaining: 1 },
        reaction: { used: false, remaining: 1 },
        legendary: { used: 0, total: 0 },
        movement: { used: 0, total: 30 },
        freeActions: 1
      },
      class: mockClass,
      // Add missing fields that are commonly needed across combat and command engines
      concentratingOn: undefined,
      conditions: [],
      activeEffects: [],
      riders: [],
      savePenaltyRiders: [],
      resistances: [],
      immunities: [],
      vulnerabilities: [],
      damageDealt: [],
      healingDone: []
    };

    // Merge nested structures gracefully so partial stats or action economy overrides do not wipe defaults
    const stats = overrides.stats ? { ...defaults.stats, ...overrides.stats } : defaults.stats;
    const position = overrides.position ? { ...defaults.position, ...overrides.position } : defaults.position;
    const actionEconomy = overrides.actionEconomy
      ? {
          ...defaults.actionEconomy,
          ...overrides.actionEconomy,
          ...(overrides.actionEconomy.action ? { action: { ...defaults.actionEconomy.action, ...overrides.actionEconomy.action } } : {}),
          ...(overrides.actionEconomy.bonusAction ? { bonusAction: { ...defaults.actionEconomy.bonusAction, ...overrides.actionEconomy.bonusAction } } : {}),
          ...(overrides.actionEconomy.reaction ? { reaction: { ...defaults.actionEconomy.reaction, ...overrides.actionEconomy.reaction } } : {}),
          ...(overrides.actionEconomy.legendary ? { legendary: { ...defaults.actionEconomy.legendary, ...overrides.actionEconomy.legendary } } : {}),
          ...(overrides.actionEconomy.movement ? { movement: { ...defaults.actionEconomy.movement, ...overrides.actionEconomy.movement } } : {}),
        }
      : defaults.actionEconomy;
    const spellSlots = createMockSpellSlots(overrides.spellSlots);
    const classObj = overrides.class
      ? {
          ...defaults.class,
          ...overrides.class,
          ...(overrides.class.spellcasting ? { spellcasting: { ...defaults.class.spellcasting, ...overrides.class.spellcasting } } : {}),
        }
      : defaults.class;

    return {
      ...defaults,
      ...overrides,
      position,
      stats,
      actionEconomy,
      spellSlots,
      modifiers: overrides.modifiers ? { advantage: [], disadvantage: [], bonuses: [], ...overrides.modifiers } : defaults.modifiers,
      class: classObj,
      statusEffects: overrides.statusEffects ?? defaults.statusEffects,
      conditions: overrides.conditions ?? defaults.conditions,
      // An explicit stats.creatureTypes wins over the Humanoid default, so a
      // fixture that says "Undead" is not also a Humanoid to the type gates.
      creatureTypes: overrides.creatureTypes ?? overrides.stats?.creatureTypes ?? defaults.creatureTypes,
    };
  } catch (error) {
    console.error("Warden: createMockCombatCharacter failed", error);
    return {
      id: 'error-combat-char',
      name: 'Error Combatant',
      level: 1,
      team: 'player',
      creatureTypes: ['Humanoid'],
      currentHP: 1,
      maxHP: 1,
      initiative: 0,
      position: { x: 0, y: 0 },
      stats: { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10, baseInitiative: 0, speed: 0, cr: "0" },
      abilities: [],
      statusEffects: [],
      spellSlots: createMockSpellSlots(),
      actionEconomy: {
        action: { used: true, remaining: 0 },
        bonusAction: { used: true, remaining: 0 },
        reaction: { used: true, remaining: 0 },
        legendary: { used: 0, total: 0 },
        movement: { used: 0, total: 0 },
        freeActions: 0
      },
      class: {
        id: "fallback",
        name: "Fallback",
        description: "",
        hitDie: 6,
        primaryAbility: [],
        savingThrowProficiencies: [],
        skillProficienciesAvailable: [],
        numberOfSkillProficiencies: 0,
        armorProficiencies: [],
        weaponProficiencies: [],
        features: [],
        spellcasting: {
          ability: 'Intelligence',
          knownCantrips: 0,
          knownSpellsL1: 0,
          spellList: []
        }
      },
      conditions: [],
      activeEffects: [],
      riders: [],
      savePenaltyRiders: [],
      resistances: [],
      immunities: [],
      vulnerabilities: [],
      damageDealt: [],
      healingDone: []
    } as unknown as CombatCharacter;
  }
}

/**
 * Creates a mock CombatState object with sensible defaults.
 * @param overrides Partial<CombatState> to override default values.
 * @returns A complete CombatState object.
 */
export function createMockCombatState(overrides: Partial<CombatState> = {}): CombatState {
  try {
    const defaultTurnState: TurnState = {
      currentTurn: 0,
      turnOrder: [],
      currentCharacterId: null,
      phase: 'planning',
      actionsThisTurn: []
    };

    return {
      isActive: true,
      characters: [],
      turnState: defaultTurnState,
      selectedCharacterId: null,
      selectedAbilityId: null,
      actionMode: 'select',
      validTargets: [],
      validMoves: [],
      combatLog: [],
      reactiveTriggers: [],
      activeLightSources: [],
      mapData: {
        dimensions: { width: 20, height: 20 },
        tiles: new Map(),
        theme: 'forest',
        seed: 12345
      },
      ...overrides
    };
  } catch (error) {
    console.error("Warden: createMockCombatState failed", error);
    return {
      isActive: false,
      characters: [],
      turnState: { currentTurn: 0, turnOrder: [], currentCharacterId: null, phase: 'planning', actionsThisTurn: [] },
      selectedCharacterId: null, selectedAbilityId: null, actionMode: 'select',
      validTargets: [], validMoves: [], combatLog: [], reactiveTriggers: [], activeLightSources: [],
      mapData: { dimensions: { width: 1, height: 1 }, tiles: new Map(), theme: 'forest', seed: 0 }
    };
  }
}

/**
 * Creates a mock Item object.
 */
export function createMockItem(overrides: Partial<Item> = {}): Item {
  try {
    return {
      id: `item-${safeUuid()}`,
      name: "Mock Item",
      type: ItemType.Treasure, // Default to a valid enum
      description: "A generic mock item.",
      ...overrides
    };
  } catch (error) {
    console.error("Warden: createMockItem failed", error);
    return { id: 'error-item', name: 'Error Item', type: ItemType.Treasure, description: 'Error' } as Item;
  }
}

/**
 * Creates a mock Quest object.
 */
export function createMockQuest(overrides: Partial<QuestDefinition> = {}): QuestDefinition {
  try {
    const defaultStageId = 'start';
    const defaults: QuestDefinition = {
      id: `quest-${safeUuid()}`,
      title: "Mock Quest",
      description: "A quest to test the quest system.",
      giverId: "npc-1",
      type: 'Side',
      status: QuestStatus.Active,
      stages: {
        [defaultStageId]: {
          id: defaultStageId,
          journalEntry: "Begin the mock adventure.",
          objectives: [],
          nextStageIds: []
        }
      },
      currentStageId: defaultStageId,
      dateStarted: Date.now()
    };
    return { ...defaults, ...overrides };
  } catch (error) {
    console.error("Warden: createMockQuest failed", error);
    const fallbackStage: QuestDefinition['stages'] = {
      fallback: { id: 'fallback', journalEntry: 'Quest factory failed', objectives: [], nextStageIds: [] }
    };
    return {
      id: 'error-quest',
      title: 'Error Quest',
      description: 'Error',
      giverId: 'system',
      type: 'Side',
      status: QuestStatus.Active,
      stages: fallbackStage,
      currentStageId: 'fallback',
      dateStarted: Date.now()
    };
  }
}

/**
 * Creates a mock legacy Quest object for reducer-facing tests.
 *
 * `createMockQuest` returns the authoring-time `QuestDefinition` shape, but the
 * reducer, QuestManager, and data layer all consume the flattened legacy
 * `Quest` shape. This helper builds a `QuestDefinition` (via `createMockQuest`)
 * and runs it through the runtime adapter so tests can feed the result straight
 * into `questReducer`/`QuestManager` without a type cast (GQ-7).
 *
 * @param definitionOverrides Partial<QuestDefinition> applied before adaptation.
 * @param questOverrides Partial<Quest> applied to the adapted legacy shape.
 * @returns A complete legacy Quest object.
 */
export function createMockLegacyQuest(
  definitionOverrides: Partial<QuestDefinition> = {},
  questOverrides: Partial<Quest> = {}
): Quest {
  try {
    const definition = createMockQuest(definitionOverrides);
    const adapted = adaptQuestDefinitionToQuest(definition);
    return { ...adapted, ...questOverrides };
  } catch (error) {
    console.error("Warden: createMockLegacyQuest failed", error);
    return {
      id: 'error-quest',
      title: 'Error Quest',
      description: 'Error',
      giverId: 'system',
      status: QuestStatus.Active,
      objectives: [],
      questType: 'Side',
      dateStarted: Date.now()
    };
  }
}

/**
 * Creates a mock Monster object.
 */
export function createMockMonster(overrides: Partial<Monster> = {}): Monster {
  try {
    const defaults: Monster = {
      name: "Mock Monster",
      quantity: 1,
      cr: "1",
      description: "A scary monster"
    };
    return { ...defaults, ...overrides };
  } catch (error) {
    console.error("Warden: createMockMonster failed", error);
    return {
      name: 'Error Monster',
      quantity: 1,
      cr: "0",
      description: "Error creating monster"
    };
  }
}


/**
 * Creates a mock GameMessage object.
 */
export function createMockGameMessage(overrides: Partial<GameMessage> = {}): GameMessage {
  try {
    return {
      id: 123,
      text: "This is a mock message.",
      timestamp: new Date(),
      sender: "system",
      ...overrides
    };
  } catch (error) {
    console.error("Warden: createMockGameMessage failed", error);
    return { id: 0, text: "Error creating message", timestamp: new Date(), sender: "system" };
  }
}
