// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 00:29:42
 * Dependents: components/ConversationPanel/CompanionGoalDestinationChoices.tsx, components/ConversationPanel/CompanionGoalWorkChoices.tsx, components/ConversationPanel/CompanionPreparationChoices.tsx, components/ConversationPanel/CompanionRumorChoices.tsx, components/ConversationPanel/CompanionTravelChoices.tsx, components/MapPane.tsx, components/World3D/GuestBedRestAction.tsx, components/World3D/buildingEntranceAdmission.ts, components/World3D/entryCellIdentity.ts, components/World3D/initialTownEntry.ts, components/World3D/partyJourneyArrival.ts, components/World3D/physicalMerchantAccess.ts, components/World3D/publicBuildingDiscovery.ts, components/World3D/residentWorldOwner.ts, components/World3D/roofHistoryAdmission.ts, components/World3D/staffWorkplaceAdmission.ts, components/World3D/useBuildingEntranceReview.ts, components/World3D/useResidentMarketLife.ts, components/World3D/useRoofHistoryAdmission.ts, components/World3D/useStaffWorkplaceAdmission.ts, components/Worldforge/AtlasDemo.tsx, components/layout/AppShell.tsx, components/screens/AppPhaseContent.tsx, components/screens/GameOverScreen.tsx, components/screens/PlayingScreen.tsx, components/ui/LongRestModal.tsx, hooks/actions/handleLodging.ts, hooks/app/useAppAmbientDialogue.ts, hooks/app/useAppAtlasEntry.ts, hooks/app/useAppAtlasRuntime.ts, hooks/app/useAppCharacterEntry.ts, hooks/app/useAppDeveloperCombatFixtures.ts, hooks/app/useAppDeveloperMenu.ts, hooks/app/useAppDeveloperProbe.ts, hooks/app/useAppLoadingWatchdog.ts, hooks/app/useAppLocationView.ts, hooks/app/useAppPhaseClock.ts, hooks/app/useAppPreferences.ts, hooks/app/useAppTravelActions.ts, hooks/app/useAppWorldGeneration.ts, hooks/useBusinessAttendance.ts, services/combatDefeatService.ts, services/saveLoad/residentPhysicalCapture.ts, state/appState.ts, state/reducers/companionGoalDestinationReducer.ts, state/reducers/companionGoalWorkReducer.ts, state/reducers/companionPreparationReducer.ts, state/reducers/companionRumorReducer.ts, state/reducers/companionTravelReducer.ts, state/reducers/craftingReducer.ts, systems/adventureLog/adventureLog.ts, systems/adventureLog/oraclePrompt.ts, systems/combat/worldScenario/surfaceHostileContinuity.ts, systems/companions/companionGoalDestinations.ts, systems/companions/companionGoalWork.ts, systems/companions/companionJourney.ts, systems/companions/companionJourneyReadiness.ts, systems/companions/companionPreparations.ts, systems/companions/companionRumors.ts, systems/companions/companionSiteRisk.ts, systems/companions/companionWhereabouts.ts, systems/companions/companionWorldActivities.ts, systems/companions/conversationTranscript.ts, systems/economy/businessAttendance.ts, systems/gameplay/lodging.ts, systems/gameplay/restMeals.ts, systems/party/recruitConsent.ts, systems/social/npcDialogueMemory.ts, systems/social/npcInstitutionStatements.ts, systems/social/npcLifeReactions.ts, systems/social/npcPersonalStatements.ts, systems/travel/learnedLibraryDestinations.ts, systems/travel/npcLocalDirections.ts, systems/travel/partyMeal.ts, systems/travel/partyProvisions.ts, systems/travel/prepareTravelBattlefield.ts, systems/worldforge/dungeon/world/dungeonCombatResolution.ts, systems/worldforge/dungeon/world/dungeonObjectResolution.ts, systems/worldforge/interior/libraryCollection.ts, systems/worldforge/local/gridAtlasBridge.ts, systems/worldforge/town/townMapPosition.ts, systems/worldforge/town/townSourceCustody.ts, systems/worldforge/townsim/chronicleForLocation.ts, systems/worldforge/townsim/residentPhysicalState.ts, systems/worldforge/travel/localGroundJourney.ts, types/index.ts, types/rest.ts, types/travelMeta.ts, utils/world/sceneUtils.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {TerrainSourceRevision} from '../systems/worldforge/region/terrainSource';

import { GamePhase } from './core.js';
import type {DungeonCombatContext} from './dungeonCombat';
import type { RulesEdition } from '../config/rulesEdition.js';
import { Item } from './items.js';
import { PlayerCharacter, TempPartyMember } from './character.js';
import { Faction, PlayerFactionStanding } from './factions.js';
import { Companion } from './companions.js';
import { DivineFavor, Temple, ReligionState } from './religion.js';
import { Fence, GuildMembership, HeistPlan, Crime, Bounty } from './crime/index.js';
import type { InfernalContract } from './infernal.js';
import { UnderdarkState } from './underdark.js';
import { EconomyState } from './economy.js';
import { Action, BattlefieldSourceGapReason, GroundingChunk } from './actions.js';
// Grid retirement (agora-608b): `MapData` is no longer imported here — it left
// GameState on 2026-06-30 and the type is now save-migration-only.
import { GameMessage, NpcMemory, DiscoveryResidue, Location, WorldRumor, NPC, RichNPC } from './world.js';
import { Quest } from './quests.js';
import { RitualState } from './rituals.js';
import { WorldHistory } from './history.js';
import { PlayerLegacy } from './legacy.js';
import { Stronghold } from './stronghold.js';
import { NavalState, Ship } from './naval.js';
import { CraftingState } from './crafting.js';
import { JournalState } from './journal.js';
import type { WorldDelta } from '../systems/worldforge/delta/types.js';
import type { WorldforgeEncounterReceipt } from '../systems/combat/worldScenario/worldforgeEncounterReceipt.js';
import type { DungeonExpeditionLedger } from '../systems/worldforge/dungeon/world/dungeonLifecycle.js';
import type { AtlasGroundAddress } from '../systems/worldforge/leaf3d/atlasGroundDrilldown.js';
import type {
  AtlasGroundDiscoveryProvenance,
  AtlasGroundPosition,
} from '../systems/worldforge/leaf3d/atlasGroundContinuity.js';
import type { Notification } from './ui.js';
import type { LodgingOffer, LodgingReservation, LodgingRestAdmission } from './rest';
import { PlayerIdentityState } from './identity.js';

/**
 * This file defines the complete plain-data shape of a running Aralia game.
 *
 * Reducers write these records, UI and simulation systems read them, and the save service stores
 * them. Optional fields identify additive migrations for older saves; durable systems should still
 * initialize their current defaults in initialState.ts and the shared test factory.
 */

// -----------------------------------------------------------------------------
// Notoriety State
// -----------------------------------------------------------------------------

export interface NotorietyState {
  globalHeat: number;
  localHeat: Record<string, number>; // locationId -> heat level
  knownCrimes: Crime[];
  bounties: Bounty[];
}

// -----------------------------------------------------------------------------
// Discovery Types
// -----------------------------------------------------------------------------

export enum DiscoveryType {
  LOCATION_DISCOVERY = 'Location Discovery',
  NPC_INTERACTION = 'NPC Interaction',
  ITEM_ACQUISITION = 'Item Acquired',
  ITEM_USED = 'Item Used',
  ITEM_EQUIPPED = 'Item Equipped',
  ITEM_UNEQUIPPED = 'Item Unequipped',
  ITEM_DROPPED = 'Item Dropped',
  LORE_DISCOVERY = 'Lore Uncovered',
  QUEST_UPDATE = 'Quest Update',
  MISC_EVENT = 'Miscellaneous Event',
  ACTION_DISCOVERED = 'Past Action Discovered',
  HARVEST = 'Harvest',
}

export interface DiscoveryFlag {
  key: string;
  value: string | number | boolean;
  label?: string;
}

export interface DiscoverySource {
  type: 'LOCATION' | 'NPC' | 'ITEM' | 'SYSTEM' | 'PLAYER_ACTION';
  id?: string;
  name?: string;
}

export interface DiscoveryEntry {
  id: string;
  timestamp: number;
  gameTime: string;
  type: DiscoveryType;
  title: string;
  content: string;
  source: DiscoverySource;
  flags: DiscoveryFlag[];
  isRead: boolean;
  isQuestRelated?: boolean;
  questId?: string;
  questStatus?: string;
  worldMapCoordinates?: { x: number; y: number };
  associatedLocationId?: string;
}

/**
 * The kind of runtime event an adventure-log entry records. Kept small and
 * closed so the Oracle DM can group / prioritize the "story so far".
 */
export type AdventureLogKind =
  | 'opening'
  | 'quest'
  | 'combat'
  | 'travel'
  | 'met-npc'
  | 'discovery'
  | 'rest';

/**
 * A single, append-only record of something that happened to THIS party, in
 * play order. Summaries are generated from game data (never from an LLM) and
 * kept to one short sentence so the Oracle can recap the story cheaply.
 *
 * This is the runtime "adventure log" substrate that lets the Oracle act as a
 * Dungeon Master: recap what has happened and point at real people/places.
 */
export interface AdventureLogEntry {
  id: string;
  /** In-game day number (1-based) when the event resolved. */
  day: number;
  /** In-game clock label, e.g. "14:30". */
  time: string;
  /** Wall-clock timestamp (ms) for stable ordering across a session. */
  timestamp: number;
  kind: AdventureLogKind;
  /** One short, data-derived sentence describing what happened. */
  summary: string;
  /** IDs of NPCs referenced by this event (for follow-up suggestions). */
  npcIds?: string[];
  /** IDs of places/locations referenced by this event. */
  placeIds?: string[];
}

export interface GeminiLogEntry {
  timestamp: Date;
  functionName: string;
  prompt: string;
  response: string;
}

export interface OllamaLogEntry {
  id: string;
  timestamp: Date;
  model: string;
  prompt: string;
  response: string;
  context?: any;
  isPending?: boolean;
  /** The task profile that drove the call (e.g. 'opening_situation'). */
  taskType?: string;
  /** True when the call failed at the transport layer (model down / timeout). */
  isError?: boolean;
}

// ---------------------------------------------------------------------------
// Rest Tracking
// ---------------------------------------------------------------------------

export interface ShortRestTracker {
  restsTakenToday: number;
  lastRestDay: number;
  lastRestEndedAtMs: number | null;
}

// ---------------------------------------------------------------------------
// 3D World Transition Types (world-3d-ui)
// ---------------------------------------------------------------------------

/** View mode within PLAYING phase: 'atlas' (2D map) or '3d' (3D world). */
export type WorldViewMode = 'atlas' | '3d';

/**
 * Which 2D cartographic surface backs the exploration view:
 * - 'classic'    — the legacy GameLayout (MapPane iframe + Submap).
 * - 'worldforge' — the native ported-FMG Worldforge cartographer
 *                  (L0 atlas → L1 region → L2 local zoom chain).
 * Independent of WorldViewMode (3D vs 2D). Defaults to 'classic'.
 */
export type MapSurface = 'classic' | 'worldforge';

/** 3D world position in world meters. Used as game-state anchor for transition and marker sync. */
export interface PlayerWorldPosition {
  x: number;  // world meters (X axis)
  y: number;  // height (terrain Y)
  z: number;  // world meters (Z axis; maps to Y in 2D atlas coords)
}

/** Tile-scoped ground position in meters. Kept separate from continent-space playerWorldPos. */
export interface PlayerGroundPosition {
  tileX: number;
  tileY: number;
  xM: number;
  zM: number;
  /** Actual supported foot height; older saves resolve their ground surface. */
  yM?: number;
  /** Explicit admitted body heading. Older saves have no known facing; this
   * never selects a new orientation to fit a changed building on reload. */
  yawRad?: number;
}

/**
 * Exact 3D-entry anchor (cell-native world, Stage 1). `cellId` is the atlas cell
 * to enter; `centerPx` is the optional window-center override in atlas/graph
 * PIXELS — the burg's position for a settlement (so the Locale frames the town),
 * omitted for wilderness (centers on the cell site).
 */
export interface Entry3DAnchor {
  cellId: number;
  centerPx?: readonly [number, number];
}

/**
 * Canonical player presence (cell-native world, Stage 2). The atlas Voronoi cell
 * the player occupies plus their Locale-local position. This is the SOURCE OF
 * TRUTH for where the player is; `currentLocationId` (`coord_X_Y`) is the derived
 * legacy shadow kept for legacy-reader compat. (The old `subMapCoordinates`
 * integer shadow was removed in grid-retirement slice 4a.)
 *
 * `localeCoords` is continuous Locale feet backed by `playerGroundPos` (Stage 3
 * "Locale movement"), null until a ground session engages. The structural type is
 * kept deliberately loose so the earlier submap-sub-tile widening needed no second
 * save migration.
 */
export interface PlayerCell {
  /** Atlas (FMG) Voronoi cell id the player occupies. */
  cellId: number;
  /** Locale-local position — continuous Locale feet from the ground session, or null. */
  localeCoords: { x: number; y: number } | null;
}

/**
 * A hidden off-map place the player has revealed by 3D proximity (SP4). Carries
 * the world tile where it was found so the atlas can pin it (the site itself is
 * off-map; tile-level position is enough — "near here").
 */
export interface DiscoveredHiddenSite {
  id: string;
  /**
   * Grid retirement (2026-07-01): the canonical atlas cell the discovery sits in
   * (the player's cell at reveal time). Replaces the legacy `tileX/tileY` 30×20
   * grid coords — the atlas pin is drawn straight at this cell's Voronoi site.
   */
  cellId: number;
  name?: string;
  kind?: string;
  /**
   * Sub-cell position within the cell, each in [-0.5, 0.5] from the cell center
   * (derived from the site's ground-meter position at discovery). Lets the atlas
   * pin sit where the place actually is inside its cell, not just at the cell
   * center. Optional + backward-compatible: pre-existing saves omit it and fall
   * back to the cell-center pin.
   */
  offsetX?: number;
  offsetY?: number;
  /**
   * Wave 3 exact-world provenance. Legacy Classic discoveries omit this field
   * and retain their established cell/offset behavior.
   */
  atlasGround?: AtlasGroundDiscoveryProvenance;
}

// -----------------------------------------------------------------------------
// Game State
// -----------------------------------------------------------------------------

export interface GameState {
  phase: GamePhase;
  previousPhase?: GamePhase;
  /** User preference. If true, the game will auto-save to the autosave slot periodically. */
  autoSaveEnabled?: boolean;
  /** Player-chosen combat difficulty; persisted like autoSaveEnabled (agora-a46a.1). */
  combatDifficulty?: 'easy' | 'normal' | 'hard';
  /**
   * Which Player's Handbook this campaign is played under (agora-18ab).
   * Persisted with the save. Read it through `getRulesEdition` in
   * `src/config/rulesEdition.ts`, never directly, so old saves default once.
   */
  rulesEdition?: RulesEdition;
  /**
   * Whether a reload is allowed to reroll the dice (agora-f821.63).
   * Persisted with the save. Read it through `getAllowSaveScum` in
   * `src/config/saveScum.ts`, never directly, so old saves default once.
   */
  allowSaveScum?: boolean;
  /**
   * Advances on every save. With `allowSaveScum` off it is mixed with
   * `worldSeed` to seed this campaign's dice stream at load, so the same save
   * replays the same dice. Read it through `getDiceSaveCounter`.
   */
  diceSaveCounter?: number;
  party: PlayerCharacter[];
  tempParty: TempPartyMember[] | null;
  inventory: Item[];
  gold: number;
  currentLocationId: string;
  /**
   * The settlement the player chose at the Start Point Selection step (its name +
   * region). Names the opening scene and the player's "home" town. Optional:
   * dev/skip/load flows and pre-existing saves omit it.
   */
  startTownName?: string;
  startTownRegion?: string;
  messages: GameMessage[];
  isLoading: boolean;
  loadingMessage: string | null;
  isImageLoading: boolean;
  error: string | null;
  worldSeed: number;
  /** Qualified terrain recipe; absent in older saves until source admission. */
  worldforgeTerrainRevision?: TerrainSourceRevision;
  // Grid retirement (2026-06-30): the 30x20 world `mapData` grid is removed from
  // game state. The world is the cell-native atlas derived from `worldSeed`
  // (`getBridgeAtlas`); position/biome/NPCs are cell-native (`playerCell`).
  /** Center point used by minimap consumers after map data changes. */
  minimapFocus?: { x: number; y: number };
  isMapVisible: boolean;
  /** Legacy minimap-visibility toggle retained for older save compatibility. */
  isMinimapVisible?: boolean;
  isThreeDVisible?: boolean;
  isPartyOverlayVisible: boolean;
  /** Whether the long rest modal is currently visible to prompt racial choices. */
  isLongRestModalVisible?: boolean;
  /** Whether the short rest modal is currently visible to prompt Hit Dice spending. */
  isShortRestModalVisible?: boolean;
  isNpcTestModalVisible: boolean;
  isLogbookVisible: boolean;
  isGameGuideVisible: boolean;
  dynamicLocationItemIds: Record<string, string[]>;
  currentLocationActiveDynamicNpcIds: string[] | null;
  geminiGeneratedActions: Action[] | null;
  characterSheetModal: {
    isOpen: boolean;
    character: PlayerCharacter | null;
  };
  gameTime: Date;

  isDevMenuVisible: boolean;
  isPartyEditorVisible: boolean;
  isGeminiLogViewerVisible: boolean;
  geminiInteractionLog: GeminiLogEntry[];
  isOllamaLogViewerVisible: boolean;
  isUnifiedLogViewerVisible: boolean;
  ollamaInteractionLog: OllamaLogEntry[];
  hasNewRateLimitError: boolean;
  devModelOverride: string | null;
  isDevModeEnabled: boolean;
  banterDebugLog: { timestamp: Date; check: string; result: boolean | string; details?: string }[];

  isEncounterModalVisible: boolean;
  generatedEncounter: import('./world.js').Monster[] | null;
  encounterSources: GroundingChunk[] | null;
  encounterError: string | null;

  currentEnemies: import('./combat.js').CombatCharacter[] | null;
  /** Accepted public outcome; saved separately from deliberate recovery checkpoints on defeat. */
  lastCombatOutcome?: import('./combatOutcome').PersistedCombatOutcome;
  /** Exact reason an unsupported production encounter was withheld. */
  battlefieldSourceGap?: BattlefieldSourceGapReason | null;
  /**
   * Pre-extracted 3D battle map data to override procedural generation.
   * Captured from ground mode terrain centered around player-hostile collision.
   */
  extractedBattleMap?: import('./combat.js').BattleMapData | null;

  saveVersion?: string;
  saveTimestamp?: number;

  lastInteractedNpcId: string | null;
  lastNpcResponse: string | null;

  discoveryLog: DiscoveryEntry[];
  unreadDiscoveryCount: number;
  isDiscoveryLogVisible: boolean;

  /**
   * Append-only runtime record of what happened to THIS party, in play order.
   * The substrate the Oracle uses to act as a Dungeon Master (recap the story
   * so far, point at real people/places). Populated by reducers where events
   * resolve; see src/systems/adventureLog/. Serializes with saves.
   */
  adventureLog: AdventureLogEntry[];
  isGlossaryVisible: boolean;
  selectedGlossaryTermForModal?: string;

  npcMemory: Record<string, NpcMemory>;

  /**
   * Durable, world-level fact store (DIAL-002/DIAL-004): unlock-facts the
   * player has learned that must ripple across NPCs and regions and survive
   * save/reload. Distinct from per-NPC `KnownFact` (what NPCs know about the
   * player) and from the player-facing `DiscoveryLog` (journal presentation).
   * Optional so pre-fact-store saves load unchanged; readers and the reducer
   * heal a missing store via `normalizeWorldFactStore`.
   */
  worldFacts?: import('./facts.js').WorldFactStore;

  locationResidues: Record<string, DiscoveryResidue | null>;

  metNpcIds: string[];

  merchantModal: {
    isOpen: boolean;
    /**
     * Id of the merchant NPC this shop belongs to (the building id used as the
     * generated merchant's id). Carried on the modal state so the merchant UI
     * can address the same NPC the action handlers do — haggle cooldown, the
     * `recent_haggle` memory fact, and the negotiated price all key off it.
     * Optional: ad-hoc merchants opened without a backing NPC have none.
     */
    merchantId?: string;
    /** A physical shop must re-read its mounted contact for each transaction.
     * Readers are never saved; a restored reference requires a new approach. */
    physicalContactId?: string;
    /** A reached civic stall's counted goods; absent means the shop shelf. */
    stockLocationId?: string;
    marketVisitId?: string;
    merchantName: string;
    merchantInventory: Item[];
    /** A tavern information inquiry starts on its existing paid rumor offers. */
    initialTab?: 'gossip';
    economy?: EconomyState;
  };

  templeModal?: {
    isOpen: boolean;
    temple: Temple | null;
  };

  economy: EconomyState;

  notoriety: NotorietyState;

  activeRumors: WorldRumor[];

  /**
   * Town gossip about the player's own deeds, spreading person-to-person through
   * a town's social web (src/systems/intrigue/RumorMillSystem.ts). Distinct from
   * `activeRumors`, which is faction/world news with no notion of who has heard
   * it. Written by townReducer from live deed actions (COMPLETE_QUEST,
   * COMMIT_CRIME) and advanced one day per ADVANCE_TIME.
   *
   * Optional: saves written before the rumor mill carry no array, and a game
   * that has never produced a notable deed has nothing to store.
   */
  townRumors?: import('../systems/intrigue/RumorMillSystem').TownRumor[];

  worldHistory: WorldHistory;

  /**
   * Living-world town sim: per-burg multi-day history (births/deaths/marriages/
   * fortunes), keyed by burgId. Empty until a town is first tracked. Advanced in
   * the ADVANCE_TIME daily loop. See src/systems/worldforge/townsim/.
   */
  townSim: import('../systems/worldforge/townsim/townSimRegistry').TownSimRegistry;

  questLog: Quest[];
  isQuestLogVisible: boolean;
  /** Whether the town notice board modal (living-world news) is open. */
  isNoticeBoardVisible: boolean;
  /** Whether the town broadsheet modal (living-world newspaper) is open. */
  isBroadsheetVisible: boolean;
  /**
   * When set, the broadsheet modal renders this FROZEN snapshot instead of
   * computing news live from the current town. JSON-serialized
   * { townName, day, news } captured when the player took a broadsheet keepsake.
   * Undefined ⇒ the modal computes live news (the in-town "Read the latest
   * broadsheet" action). Cleared on open-live and on close.
   */
  broadsheetSnapshot?: string;
  /** Presentation of an admitted public library copy; cleared on close, ordinary
   * live reading, or reading an owned book. This grants no item or permission. */
  broadsheetReadingPlace?: {burgId: number; townName: string; library?: {
    /** Present only after the physical staffed-desk owner admits this session.
     * Old reading copies retain news; they do not gain a collection grant. */
    worldSeed: number; plotId: number; level: number; index: number;
    position: PlayerGroundPosition; historySignature: string;
  }};
  notifications: Notification[];

  factions: Record<string, Faction>;
  playerFactionStandings: Record<string, PlayerFactionStanding>;
  companions: Record<string, Companion>;

  religion: ReligionState;

  // Deprecated: Moving to religion.favor and religion.knownDeities
  divineFavor: Record<string, DivineFavor>;

  temples: Record<string, Temple>;

  fences: Record<string, Fence>;
  thievesGuild?: GuildMembership;
  activeHeist?: HeistPlan | null;
  /**
   * Signed infernal contracts (GG-254). Typed with the real contract shape so
   * InfernalMechanics no longer guesses its own records at run time. Only
   * InfernalMechanics.signContract writes this list.
   */
  activeContracts?: InfernalContract[];

  dynamicLocations: Record<string, Location>;
  dynamicNPCs?: Record<string, NPC>;
  /** Registry of procedurally generated NPCs, keyed by their ID. */
  generatedNpcs: Record<string, RichNPC>;
  /**
   * IDs of NPCs the party has defeated in combat (e.g. hostile opening-situation
   * strangers beaten in the fight they started). A defeated NPC must not cheerfully
   * replay its pre-fight threat line: the talk path gates on this, and the opening
   * conversation/threat banner is cleared when the set grows. Serialized with saves.
   */
  defeatedNpcIds: string[];
  playerIdentity?: PlayerIdentityState;

  legacy?: PlayerLegacy;
  strongholds?: Record<string, Stronghold>;

  // Economy: Investments & Information Delivery
  playerInvestments: import('./economy.js').PlayerInvestment[];
  pendingCouriers: import('./economy.js').PendingCourier[];
  businesses: Record<string, import('./business.js').BusinessState>;
  worldBusinesses: Record<string, import('./business.js').WorldBusiness>;

  underdark: UnderdarkState;

  environment?: import('./environment.js').WeatherState;

  isThievesGuildVisible: boolean;
  isThievesGuildSafehouseVisible?: boolean; // New flag for Safehouse UI
  naval: NavalState;
  isNavalDashboardVisible: boolean;
  isNobleHouseListVisible: boolean;
  isTradeRouteDashboardVisible: boolean;
  isInvestmentBoardVisible: boolean;
  isEconomyLedgerVisible: boolean;
  isCourierPouchVisible: boolean;
  /** Commerce Desk — the dedicated non-debug home for businesses, trade, ventures, and courier intel. */
  isCommerceDeskVisible: boolean;
  /** Salvage Modal — equipment breakdown workshop interface. */
  isSalvageModalVisible?: boolean;
  /** Dedicated Bank Modal — loan agreements and capital investments. */
  isBankModalVisible?: boolean;
  /** Dedicated Real Estate Modal — properties, shop leases, and holdings. */
  isRealEstateModalVisible?: boolean;
  /** Dedicated Shop Modal — merchant trading and inventory purchasing. */
  isShopModalVisible?: boolean;
  /** Dedicated Trade Route Modal — caravans and route logistics. */
  isTradeRouteModalVisible?: boolean;

  activeRitual?: RitualState | null;

  activeDialogueSession: import('./dialogue.js').DialogueSession | null;
  isDialogueInterfaceOpen: boolean;

  // Lockpicking Modal State
  isLockpickingModalVisible: boolean;
  activeLock: import('../systems/puzzles/types.js').Lock | null;
  // Puzzle Runtime Modal State
  isPuzzleRuntimeVisible: boolean;
  activePuzzle: import('../systems/puzzles/types.js').Puzzle | null;

  // Dice Roller Modal State
  isDiceRollerVisible: boolean;
  // Divine Favor / Pantheon Modal State
  isDivineFavorVisible?: boolean;
  // Organization Management Modal & State (GG-695)
  isOrganizationDashboardVisible?: boolean;
  organizations?: Record<string, import('./organizations').Organization>;
  activeOrganizationId?: string | null;

  // User Preferences
  visualDiceEnabled: boolean;

  // Ollama Dependency Modal
  isOllamaDependencyModalVisible: boolean;

  banterCooldowns: Record<string, number>;
  ship?: Ship;

  // Crafting system state
  crafting?: CraftingState;

  // Journal system state
  journal?: JournalState;

  // Interactive companion conversation state
  activeConversation?: import('./conversation.js').ActiveConversation | null;

  // Opening-situation entry state machine (GAME-ENTRY-SITUATION).
  // Optional + defaulted to idle so existing saves/factories load unchanged.
  gameEntry?: import('../systems/gameEntry/types.js').GameEntryState;

  // Archive of completed banter moments
  archivedBanters: import('./companions.js').BanterMoment[];

  // Party-level short rest pacing and daily tracking.
  shortRestTracker: ShortRestTracker;
  /** ISO timestamp of when the last long rest was completed (16-hour cooldown guard). */
  lastLongRestAt?: string | null;
    /** Paid permission for existing guest beds; old saves have no reservations. */
    lodgingReservations?: LodgingReservation[];
    /** Transient quote and reached-bed admission, cleared when loading a save. */
    lodgingOffer?: { offer: LodgingOffer; error?: string } | null;
    lodgingRestAdmission?: LodgingRestAdmission | null;
  /** Elapsed travel minutes accumulated toward the next whole-day ration/water deduction (GG-471). */
  travelMinutesRemainder?: number;
  /** Actual travel since a completed long rest, without the supply ledger's
   * 24-hour wrap. The rest stamp prevents stale debt crossing a recovery. */
  travelFatigue?: { minutes: number; restCompletedAt: string | null } | null;

  // 3D World Transition (world-3d-ui)
  /** Current view mode within PLAYING phase. Defaults to 'atlas'. */
  worldViewMode: WorldViewMode;
  /** Which 2D cartographic surface backs exploration. Defaults to 'classic'. */
  mapSurface: MapSurface;
  /** Player's 3D world position (null when not in 3D mode). */
  playerWorldPos: PlayerWorldPosition | null;
  /** Player's ground-mode camera anchor in tile-local meters, or null when unset. */
  playerGroundPos?: PlayerGroundPosition | null;
  /**
   * Exact 3D-entry anchor (cell-native world): the atlas cell to enter plus the
   * burg's world PIXEL position to center the Locale on (cells are far larger
   * than the Locale window, so a settlement is framed by its burg, not the cell
   * site). Set on map-click / start-selection, consumed by World3DWrapper,
   * cleared on 3D exit. Null → fall back to the legacy tile-derived entry.
   */
  entry3DAnchor: Entry3DAnchor | null;

  /**
   * Compact native-Atlas ground lineage for save/reload.
   *
   * Region and Local artifacts never enter GameState. App reconstructs those
   * exact objects from this versioned address before PLAYING ground mounts.
   * Optional only for backward compatibility with saves written before Wave 2.
   */
  atlasGroundAddress?: AtlasGroundAddress | null;

  /**
   * Versioned current meters inside the exact saved Atlas Local.
   * Kept separate from the selected focus so walking, interiors, and combat do
   * not rewrite the immutable destination identity used by Wave 2 restore.
   */
  atlasGroundPosition?: AtlasGroundPosition | null;

  /**
   * Canonical player presence (cell-native world, Stage 2): the atlas cell +
   * Locale-local position the player occupies. SOURCE OF TRUTH — `currentLocationId`
   * (`coord_X_Y`) is the derived legacy shadow kept for legacy-reader compat.
   * Null before spawn / at the main menu. Recorded
   * at every position write (MOVE_PLAYER, START_GAME_SUCCESS, …) and backfilled on
   * load for pre-Stage-2 saves; readers are flipped onto it in Stage 3, not here.
   */
  playerCell: PlayerCell | null;

  // Worldforge replay log
  // Plot/building edits are stored as JSON-safe deltas so regenerated village
  // geometry can be replayed after loading a save.
  worldforgeDeltas: WorldDelta[];

  // Generated-world encounter history
  // A receipt records that one deterministic WorldForge encounter event has
  // already fired. It stays separate from physical deltas because combat does
  // not itself reshape the source terrain or settlement plan.
  worldforgeEncounterReceipts: WorldforgeEncounterReceipt[];

  // SP4 discovery: hidden off-map places the player has revealed by 3D proximity,
  // with the tile where found. Persisted so discoveries survive reload + pin on the atlas.
  discoveredHiddenSites: DiscoveredHiddenSite[];

  /**
   * Durable dungeon expedition state keyed by the canonical dungeon id from its world entrance.
   * Optional only so saves written before the lifecycle schema can load and migrate to an empty
   * ledger. Entry, retreat, progress, completion, and revisit all update this one receipt owner.
   */
  dungeonExpeditions?: DungeonExpeditionLedger;
  /** Combat return checkpoint; the expedition ledger remains the progress owner. */
  dungeonCombatReturn?: DungeonCombatContext | null;

  // Pillar 2, Task 8 (living ecology): frozen site paths of dungeons the party
  // has CLEARED. Default empty (every site starts uncleared). Persisted so a
  // cleared dungeon stays cleared across reload — it stops feeding the danger
  // overlay + raid pressure and flips its rumors to the "cleared" variants.
  // Each entry is a dungeon site's frozen SeedPath (an opaque string).
  clearedDungeons?: string[];
}
