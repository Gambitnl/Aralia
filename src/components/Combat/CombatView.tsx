/**
 * @file CombatView.tsx
 * The main component for the active combat phase.
 * Initializes the turn manager and ability system with real game data.
 * Now handles Victory/Defeat states and Loot distribution.
 * @modified 2026-10-31 — Carries prepared spell statuses and concentration with their existing world-clock lifetime.
 *
 * @modified 2026-02-10 — Integrated the rich combat messaging system (useCombatMessaging)
 *   via a bridge adapter (convertLogEntryToMessage). Every CombatLogEntry emitted by the
 *   combat hooks is now also converted to a CombatMessage and stored in parallel. The
 *   CombatLog component receives both arrays and can render either format.
 *
 * IMPORTANT: Do not remove inline comments from this file unless the associated code is modified.
 * If code changes, update the comment with the new date and a description of the change.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 31/10/2026, 19:01:52
 * Dependents: components/Combat/index.ts
 * Imports: 55 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useFocusTrap } from "../../hooks/useFocusTrap";
import React, {
  useState,
  useEffect,
  useCallback,
  useContext,
  useMemo,
  useRef,
  lazy,
  Suspense,
} from "react";
import BattleMap from "../BattleMap/BattleMap";
// The 3D surfaces (R3F + three.js, a large chunk) are only needed when the
// player switches the combat map into a 3D mode. Loading them lazily keeps the
// default 2D combat map — the correctness surface and the reskin target — off
// the heavy three.js graph, so the 2D board loads without pulling WebGPU/TSL
// modules onto its critical path.
const BattleMap3D = lazy(() => import("../BattleMap/BattleMap3D"));
import { PlayerCharacter, Item } from "../../types";
import {
  Ability,
  ActiveAnimatedObject,
  ActiveExtradimensionalSpace,
  ActiveFireEffect,
  ActiveSpellEmanation,
  ActiveSpellForce,
  ActiveSpellGuardian,
  ActiveSpellHelper,
  ActiveSpellStructure,
  ActiveTruePolymorphTransformation,
  BattleMapBiome,
  BattleMapData,
  CombatCharacter,
  CombatEnemySnapshotEntry,
  CombatLogEntry,
  CombatPartySnapshotEntry,
  PocketedSummon,
  SpellObjectImpact,
  SpellObjectRepair,
  SpellObjectAccessChange,
} from "../../types/combat";
import ErrorBoundary from "../ui/ErrorBoundary";
import { carryPreparedSpellEffects, endedPreparedConcentrationIds } from "../../utils/spells/preparedCombatEffects";
import { useTurnManager } from "../../hooks/combat/useTurnManager";
import { useCombatLog } from "../../hooks/combat/useCombatLog";
import { useAbilitySystem } from "../../hooks/useAbilitySystem";
import {
  generateProceduralSandboxBattleSetup,
  generateWorldBattleSetup,
} from "../../hooks/useBattleMapGeneration";
import { Z_INDEX } from "../../styles/zIndex";
import { UI_ID, WINDOW_KEYS } from "../../styles/uiIds";
import { WindowFrame } from "../ui/WindowFrame";
// GG-378: shared button style and control roles.
import { Button } from "../ui/Button";
import { BTN_FOCUS_VISIBLE, BTN_ICON } from "../../styles/buttonStyles";
import { useCombatAI } from "../../hooks/combat/useCombatAI";
import { AIConfigProvider } from "../../context/AIConfigContext";
import InitiativeTracker from "../BattleMap/InitiativeTracker";
import AbilityPalette from "../BattleMap/AbilityPalette";
import CombatLog from "../BattleMap/CombatLog";
import ActionEconomyBar from "../BattleMap/ActionEconomyBar";
import { CombatCommandToolbar } from "../BattleMap/CombatCommandToolbar";
import { selectQuickAttack } from "../BattleMap/quickAttack";
import PartyDisplay from "../BattleMap/PartyDisplay";
import { isRangedAttackAbility, rangedAttackPressure } from '../../systems/combat/rangedAttackPressure';
import { CombatIntentPreview } from "../BattleMap/CombatIntentPreview";
import {
  COMBAT_BTN_BASE,
  COMBAT_BTN_NEUTRAL,
  COMBAT_BTN_ORANGE,
  COMBAT_BTN_INDIGO,
  COMBAT_BTN_RED,
} from "../BattleMap/combatUiTheme";
import { ConfirmationModal } from "../ui/ConfirmationModal";
import CharacterSheetModal from "../CharacterSheet/CharacterSheetModal";
import { CombatCharacterInspector } from "../BattleMap/CombatCharacterInspector";
import CombatRailControls from "../BattleMap/CombatRailControls";
import CompactTurnStrip from "../BattleMap/CompactTurnStrip";
import CombatRailResizeHandle from "../BattleMap/CombatRailResizeHandle";
import MaplessTerrainSummary from "./MaplessTerrainSummary";
import {
  COMBAT_COMMAND_WIDTH_DEFAULT,
  COMBAT_COMMAND_WIDTH_MAX,
  COMBAT_COMMAND_WIDTH_MIN,
  COMBAT_ROSTER_WIDTH_DEFAULT,
  COMBAT_ROSTER_WIDTH_MAX,
  COMBAT_ROSTER_WIDTH_MIN,
  createCombatRailGridStyle,
  useCombatRailLayout,
} from "../../hooks/useCombatRailLayout";
import { canUseDevTools } from "../../utils/core";
import { logger } from "../../utils/core";
import { createPlayerCombatCharacter } from "../../utils/combat";
import SpellContext from "../../context/SpellContext";
import { motion } from "framer-motion";
import { useGameState } from "../../state/GameContext";
import { CombatReligionAdapter } from "../../systems/religion/CombatReligionAdapter";
import BattlefieldSourceGap from "./BattlefieldSourceGap";

// [2026-02-10] Rich combat messaging imports.
// useCombatMessaging: React hook that manages CombatMessage[] state with filtering, configuration,
//   and convenience methods. Instantiated here in CombatView to hold the parallel rich message array.
// convertLogEntryToMessage: Bridge adapter function that converts a simple CombatLogEntry into a
//   rich CombatMessage. Called inside handleLogEntry on every log emission to populate the messaging state.
import { useCombatMessaging } from "../../hooks/combat/useCombatMessaging";
import { convertLogEntryToMessage } from "../../utils/combat/combatLogToMessageAdapter";

import AISpellInputModal from "../BattleMap/AISpellInputModal";
import { Spell } from "../../types/spells";
import { ReactionPrompt } from "./ReactionPrompt";
import { Plane } from "../../types/planes";
import { useCombatOutcome } from "../../hooks/combat/useCombatOutcome";
import { CreatureHarvestPanel } from "../Crafting/CreatureHarvestPanel";
import { HARVESTABLE_CREATURES } from "../../systems/crafting/creatureHarvestData";
// Fight-in-place slice 2: the in-scene combat surface + the World3D → CombatView
// world handoff. When present, the fight renders IN the streamed world.
const InPlaceCombatScene = lazy(() => import("./InPlaceCombatScene"));
import { useSpellGroundEdits } from "./useSpellGroundEdits";
// Next-gen combat renderer prototype (PixiJS, spec: combat-map-nextgen). Lazy
// so pixi.js stays off the eager 2D path; only mounted under ?pixiboard=1.
const PixiBoardPrototype = lazy(
  () => import("../BattleMap/pixi/PixiBoardPrototype"),
);
// Dev flag for the next-gen renderer prototype (spec: combat-map-nextgen).
const usePixiBoard =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("pixiboard");
// The legacy arena is reachable only through the explicit developer fixture.
// Ordinary production combat cannot opt in based on a missing map alone.
const useProceduralCombatSandbox =
  typeof window !== "undefined" &&
  canUseDevTools() &&
  new URLSearchParams(window.location.search).get("dev_combat") === "1";
import {
  getFightInPlaceHandoff,
  clearFightInPlaceHandoff,
} from "../../systems/combat/fightInPlace/fightInPlaceHandoff";
import { scheduleClockFromGameTime } from "../../systems/worldforge/roster/gameClock";

import type { CombatOutcomeReview } from "../../types/combatOutcome";

interface CombatViewProps {
  party: PlayerCharacter[];
  enemies: CombatCharacter[];
  biome: BattleMapBiome;
  onRoundElapsed?: (seconds: number) => void;
  onBattleEnd: (
    result: "victory" | "defeat" | "flee",
    rewards?: { gold: number; items: Item[]; xp: number },
    finalPartyState?: CombatPartySnapshotEntry[],
    finalEnemyState?: CombatEnemySnapshotEntry[],
    outcomeReview?: CombatOutcomeReview,
  ) => void;
  currentPlane?: Plane;
}

// Biome pill labels/icons for the toolbar.
const BIOME_META: Record<string, { icon: string; label: string }> = {
  forest: { icon: "🌲", label: "Forest" },
  cave: { icon: "🕳️", label: "Cave" },
  dungeon: { icon: "🏰", label: "Dungeon" },
  desert: { icon: "🏜️", label: "Desert" },
  swamp: { icon: "🥀", label: "Swamp" },
  snow: { icon: "❄️", label: "Snowfield" },
  jungle: { icon: "🌴", label: "Jungle" },
  coast: { icon: "🌊", label: "Coast" },
  ruins: { icon: "🏛️", label: "Ruins" },
  volcanic: { icon: "🌋", label: "Volcanic" },
};

// Shown while the lazy 3D combat surfaces (R3F + three.js) stream in. The 2D
// board never renders this — it stays on the light 2D path.
const Battle3DLoadingFallback: React.FC = () => (
  <div className="flex h-full w-full items-center justify-center text-sm italic text-slate-400">
    Loading 3D battle view…
  </div>
);

const CombatView: React.FC<CombatViewProps> = ({
  party,
  enemies,
  biome,
  onRoundElapsed,
  onBattleEnd,
  currentPlane,
}) => {
  // NEW: Get spell data to hydrate combat abilities
  const allSpells = useContext(SpellContext);

  // Ensure we have spell data (guaranteed by SpellProvider, but type safety check)
  if (!allSpells)
    throw new Error("CombatView must be used within a SpellProvider");

  // Hook into Global State for Religion and pre-extracted map data
  // Note: GameProvider must be above CombatView in tree (usually is in App)
  const { state, dispatch } = useGameState();

  // The combat log is persisted per encounter signature so a refresh can
  // restore the same fight without merging unrelated battles into one bucket.
  // This is intentionally roster-scoped rather than turn-state-scoped: the log
  // should survive HP changes and turn order updates, but it still needs a
  // stable boundary so a new encounter does not inherit the previous one.
  const combatLogStorageKey = React.useMemo(() => {
    const serializeCombatant = (combatant: {
      id: string;
      name: string;
      level?: number;
      maxHP?: number;
      maxHp?: number;
    }) =>
      `${combatant.id}:${combatant.name}:${combatant.level ?? 0}:${combatant.maxHP ?? combatant.maxHp ?? 0}`;

    const partySignature = party
      .map((combatant) => `player:${serializeCombatant(combatant)}`)
      .sort()
      .join("|");
    const enemySignature = enemies
      .map((combatant) => `enemy:${serializeCombatant(combatant)}`)
      .sort()
      .join("|");

    return [
      "aralia_combat_log",
      currentPlane ?? "none",
      biome,
      partySignature,
      enemySignature,
    ].join("::");
  }, [biome, currentPlane, enemies, party]);

  const [seed] = useState(() => Date.now()); // Generate map once
  const { logs: combatLog, addLogEntry: baseLogEntry } = useCombatLog({
    storageKey: combatLogStorageKey,
  });
  // Preserve the existing encounter history, while this attempt's result
  // contains only newly emitted events. A recovery must not inherit old rolls.
  const priorLogIds = useRef(new Set(combatLog.map(entry => entry.id)));
  const outcomeEvents = combatLog.filter(entry => !priorLogIds.current.has(entry.id)).slice(-8);

  // [2026-02-10] Rich messaging system state.
  // Instantiates the useCombatMessaging hook which manages a parallel CombatMessage[] array.
  // This hook provides: messages (filtered array), addMessage, clearMessages, updateConfig,
  // updateFilters, and convenience methods (addDamageMessage, addKillMessage, etc.).
  // The messages are populated by the bridge adapter in handleLogEntry below.
  const messaging = useCombatMessaging();

  // Initialize the combat source directly from props. Production requires a
  // WorldForge tactical projection; only the explicit ?dev_combat=1 fixture
  // may construct a procedural arena. Missing source facts become a visible,
  // non-operational gap instead of silently changing the encounter location.
  const [initialState] = useState(() => {
    // A real preparation is not cast again at initiative. Its canonical
    // riders keep their owner and only the duration left on the world clock.
    const partyCombatants = carryPreparedSpellEffects(party.map((p) =>
      createPlayerCombatCharacter(
        p,
        allSpells as unknown as Record<string, Spell>,
      ),
    ), party, allSpells as unknown as Record<string, Spell>, state.gameTime);
    const initialCombatants = [...partyCombatants, ...enemies];

    if (state.extractedBattleMap) {
      return {
        ...generateWorldBattleSetup(
          state.extractedBattleMap,
          seed,
          initialCombatants,
        ),
        sourceGap: null,
      };
    }
    if (useProceduralCombatSandbox) {
      return {
        ...generateProceduralSandboxBattleSetup(biome, seed, initialCombatants),
        sourceGap: null,
      };
    }
    return {
      mapData: null,
      positionedCharacters: initialCombatants,
      sourceGap: state.battlefieldSourceGap ?? {
        code: "unclassified-missing-worldforge-projection",
        encounterLabel: "Production encounter",
        locationLabel: "No canonical location supplied",
        missingSourceFacts: [
          "WorldForge terrain",
          "encounter anchor",
          "structures and occupants",
        ],
        detail:
          "The encounter did not supply an extracted WorldForge battlefield or a structured missing-source reason.",
      },
    };
  });

  // Single source of truth for map and characters
  const [mapData, setMapData] = useState<BattleMapData | null>(
    initialState.mapData,
  );
  // The fight-in-place world handoff, read ONCE when this fight mounts and
  // kept for its lifetime (2026-10-29, GG-533). The store is cleared on
  // unmount (below). In development React runs every effect, its cleanup and
  // the effect again on mount (StrictMode), so that cleanup emptied the store
  // before the lazily loaded in-place scene read it, and every in-place fight
  // showed "needs a live world handoff". Holding our own copy fixes that; the
  // store is still cleared so a later placeless fight never reads it.
  const [inPlaceHandoff] = useState(() => getFightInPlaceHandoff());
  const settlementName = inPlaceHandoff?.settlementName;
  // GG-533 step 3 (2026-10-29): a spell that moves earth on a world-sourced
  // patch cuts the same change into the world's one ground and saves it.
  const spellGroundEdits = useSpellGroundEdits(
    mapData,
    state.worldforgeDeltas,
    dispatch,
    inPlaceHandoff?.ground,
  );
  const [characters, setCharacters] = useState<CombatCharacter[]>(
    initialState.positionedCharacters,
  );
  // Dismissed familiars leave the visible roster but remain bound to the
  // caster. CombatView owns this off-map list until a broader combat-state
  // owner replaces the current character-array-first structure.
  const [pocketedSummons, setPocketedSummons] = useState<PocketedSummon[]>([]);
  // Non-creature spell records are map-relevant state but not combatants. Keep
  // them beside the visible roster until the combat-state owner grows a shared
  // active-artifact store.
  const [activeSpellHelpers, setActiveSpellHelpers] = useState<
    ActiveSpellHelper[]
  >([]);
  const [activeSpellForces, setActiveSpellForces] = useState<
    ActiveSpellForce[]
  >([]);
  const [activeSpellGuardians, setActiveSpellGuardians] = useState<
    ActiveSpellGuardian[]
  >([]);
  const [activeAnimatedObjects, setActiveAnimatedObjects] = useState<
    ActiveAnimatedObject[]
  >([]);
  const [activeSpellStructures, setActiveSpellStructures] = useState<
    ActiveSpellStructure[]
  >([]);
  const [activeExtradimensionalSpaces, setActiveExtradimensionalSpaces] =
    useState<ActiveExtradimensionalSpace[]>([]);
  // GG-467: Track party members who have fled across the battlefield edge
  const [escapedPlayerIds, setEscapedPlayerIds] = useState<string[]>([]);
  const [activeSpellEmanations, setActiveSpellEmanations] = useState<
    ActiveSpellEmanation[]
  >([]);
  const [spellObjectImpacts, setSpellObjectImpacts] = useState<
    SpellObjectImpact[]
  >([]);
  const [spellObjectRepairs, setSpellObjectRepairs] = useState<
    SpellObjectRepair[]
  >([]);
  const [spellObjectAccessChanges, setSpellObjectAccessChanges] = useState<
    SpellObjectAccessChange[]
  >([]);
  const [activeFireEffects, setActiveFireEffects] = useState<
    ActiveFireEffect[]
  >([]);
  const [
    activeTruePolymorphTransformations,
    setActiveTruePolymorphTransformations,
  ] = useState<ActiveTruePolymorphTransformation[]>([]);
  const spellMapArtifacts = React.useMemo(
    () => ({
      helpers: activeSpellHelpers,
      forces: activeSpellForces,
      guardians: activeSpellGuardians,
      animatedObjects: activeAnimatedObjects,
      structures: activeSpellStructures,
      extradimensionalSpaces: activeExtradimensionalSpaces,
      emanations: activeSpellEmanations,
      objectImpacts: spellObjectImpacts,
      objectRepairs: spellObjectRepairs,
      objectAccessChanges: spellObjectAccessChanges,
      fireEffects: activeFireEffects,
      truePolymorphTransformations: activeTruePolymorphTransformations,
    }),
    [
      activeSpellHelpers,
      activeSpellForces,
      activeSpellGuardians,
      activeAnimatedObjects,
      activeSpellStructures,
      activeExtradimensionalSpaces,
      activeSpellEmanations,
      spellObjectImpacts,
      spellObjectRepairs,
      spellObjectAccessChanges,
      activeFireEffects,
      activeTruePolymorphTransformations,
    ],
  );

  // [2026-02-10] Ref for characters to avoid dependency churn in handleLogEntry.
  // The bridge adapter (convertLogEntryToMessage) needs the current characters array to look up
  // entity IDs by name. If we put `characters` directly in handleLogEntry's dependency array,
  // handleLogEntry would be recreated on every character state change (HP updates, status ticks, etc.),
  // which cascades to recreating the entire useTurnManager hook (since it receives onLogEntry as a prop).
  // Using a ref lets handleLogEntry always read the latest characters without being a dependency.
  const charactersRef = useRef(characters);
  charactersRef.current = characters;
  const combatViewRef = useRef<HTMLDivElement>(null);
  const battlefieldSectionRef = useRef<HTMLDivElement>(null);
  const [_selectedCharacterId, setSelectedCharacterId] = useState<
    string | null
  >(null);
  const [inspectedCharId, setInspectedCharId] = useState<string | null>(null);
  const [isBattleMapExpanded, setIsBattleMapExpanded] = useState(false);
  // [2026-05-21] 3D combat map toggle — renders BattleMap3D (R3F scene) instead of 2D grid.
  // [2026-07-05] Fight-in-place slice 2 — a third mode, 'inplace', renders the
  // fight INSIDE the streamed world (World3DScene + combat layer) instead of the
  // separate diorama. It's the default when a fight-in-place handoff is present
  // (the fight started from the live ground world); the 2D board stays one toggle
  // away and is the always-available correctness surface.
  const hasInPlaceHandoff = inPlaceHandoff != null;
  // The in-place world handoff is consumed for the lifetime of this fight; clear
  // it when CombatView unmounts so a later placeless fight never mis-renders
  // in-place with stale world context.
  useEffect(
    () => () => {
      clearFightInPlaceHandoff();
    },
    [],
  );
  const [renderMode, setRenderMode] = useState<"2d" | "3d" | "inplace">(
    hasInPlaceHandoff ? "inplace" : state.extractedBattleMap ? "2d" : "2d",
  );

  useEffect(() => {
    // The 2D board fits itself after mount; keep the root anchored to the
    // tactical toolbar instead of letting browser scroll anchoring jump down
    // into the roster panels while the map settles.
    const resetScroll = () =>
      combatViewRef.current?.scrollTo({ top: 0, left: 0 });
    resetScroll();
    const frameId = window.requestAnimationFrame(resetScroll);
    const timeoutId = window.setTimeout(resetScroll, 300);

    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(timeoutId);
    };
  }, [mapData?.dimensions.width, mapData?.dimensions.height]);
  const [sheetCharacter, setSheetCharacter] = useState<PlayerCharacter | null>(
    null,
  );

  // Battle State managed by hook
  const { battleState, rewards, forceOutcome } = useCombatOutcome({
    characters,
    initialEnemies: enemies, // Pass the initial enemies prop to compare against
    escapedPlayerIds,
  });

  // Auto-Battle State
  const [autoCharacters, setAutoCharacters] = useState<Set<string>>(new Set());
  const [cameraFocusRequest, setCameraFocusRequest] = useState<{
    characterId: string;
    requestId: number;
  } | null>(null);
  // The asset overlay is tactical map chrome, so CombatView owns the header
  // switch and passes the setting into every 2D BattleMap instance.
  const [assetOverlayVisible, setAssetOverlayVisible] = useState(true);
  // Players can independently collapse either side rail when the battlefield
  // needs more room. Their last deliberate layout returns in later combats;
  // first use and invalid saved data still show every combat tool.
  const {
    rosterVisible: rosterRailVisible,
    commandVisible: commandRailVisible,
    rosterWidth: rosterRailWidth,
    commandWidth: commandRailWidth,
    setRosterVisible: setRosterRailVisible,
    setCommandVisible: setCommandRailVisible,
    setRosterWidth: setRosterRailWidth,
    setCommandWidth: setCommandRailWidth,
    resetLayout: resetRailLayout,
    layoutIsDefault: railLayoutIsDefault,
  } = useCombatRailLayout();

  // Keep all four desktop templates explicit so the map expands into the space
  // released by either rail. CSS variables supply remembered, bounded widths.
  const tacticalGridColumns = rosterRailVisible
    ? commandRailVisible
      ? "lg:grid-cols-[var(--combat-roster-width)_minmax(0,1fr)_var(--combat-command-width)]"
      : "lg:grid-cols-[var(--combat-roster-width)_minmax(0,1fr)]"
    : commandRailVisible
      ? "lg:grid-cols-[minmax(0,1fr)_var(--combat-command-width)]"
      : "lg:grid-cols-[minmax(0,1fr)]";
  const tacticalGridStyle = createCombatRailGridStyle(
    rosterRailWidth,
    commandRailWidth,
  );

  // AI Spell Input State
  // Tracks the spell currently requesting player input (for AI-DM arbitration)
  const [inputModalSpell, setInputModalSpell] = useState<Spell | null>(null);
  // Callback to resume execution once input is confirmed
  const [inputModalCallback, setInputModalCallback] = useState<
    ((input: string) => void) | null
  >(null);

  // Creature Harvesting State
  const [isHarvestPanelOpen, setIsHarvestPanelOpen] = useState(false);
  const [selectedHarvestCreature, setSelectedHarvestCreature] = useState<
    string | null
  >(null);
  // A real defeat exposed Tab reaching background controls. Keep keyboard
  // ownership with the visible result, and hand it to harvesting when opened.
  // Escape never dismisses an earned outcome or resumes tactical input.
  // One trap stays active while its ref follows the frontmost dialog. Two
  // independent traps would restore background focus during harvest handoff.
  const terminalDialogRef = useFocusTrap<HTMLDivElement>(battleState !== "active");
  useEffect(() => {
    if (battleState === "active") return;
    terminalDialogRef.current?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )?.focus();
  }, [battleState, isHarvestPanelOpen, selectedHarvestCreature, terminalDialogRef]);

  // Determine which defeated enemies can be harvested
  // Match enemy names (normalized) against HARVESTABLE_CREATURES
  const harvestableEnemies = React.useMemo(() => {
    const harvestableIds = HARVESTABLE_CREATURES.map((c) => c.id);
    return enemies
      .filter((enemy) => {
        const normalizedName = enemy.name
          .toLowerCase()
          .replace(/\s+/g, "_")
          .replace(/_\d+$/, ""); // Remove trailing numbers like "Ankheg 1" -> "ankheg"
        return harvestableIds.includes(normalizedName);
      })
      .map((enemy) =>
        enemy.name.toLowerCase().replace(/\s+/g, "_").replace(/_\d+$/, ""),
      );
  }, [enemies]);

  // When harvest panel opens, select the first harvestable creature
  React.useEffect(() => {
    if (
      isHarvestPanelOpen &&
      harvestableEnemies.length > 0 &&
      !selectedHarvestCreature
    ) {
      setSelectedHarvestCreature(harvestableEnemies[0]);
    }
  }, [isHarvestPanelOpen, harvestableEnemies, selectedHarvestCreature]);

  const handleCharacterUpdate = useCallback((updatedChar: CombatCharacter) => {
    setCharacters((prev) =>
      prev.map((c) => (c.id === updatedChar.id ? updatedChar : c)),
    );
  }, []);

  // [2026-02-10] Central log entry handler — three responsibilities:
  //   1. baseLogEntry(entry): Adds the entry to the simple CombatLogEntry[] state (useCombatLog).
  //      This powers the legacy log display and keeps the old system working.
  //   2. CombatReligionAdapter.processLogEntry(): Checks the entry for religion-related triggers
  //      (e.g. "Undead killed" grants divine favor). This is a pre-existing side effect.
  //   3. Bridge to rich messaging: Converts the CombatLogEntry into a CombatMessage via the
  //      adapter function and adds it to the useCombatMessaging state. This feeds the enhanced
  //      CombatLog display (color-coded by message type, priority borders, etc.).
  //
  // Dependencies:
  //   - baseLogEntry: Stable (useCallback in useCombatLog).
  //   - dispatch: Stable (from useGameState context).
  //   - messaging.addMessage: Stable (useCallback in useCombatMessaging).
  //   - charactersRef: Ref, not a dependency — always reads current value.
  const handleLogEntry = useCallback(
    (entry: CombatLogEntry) => {
      baseLogEntry(entry);
      CombatReligionAdapter.processLogEntry(entry, dispatch);
      // 4. A TerrainCommand excavate or fill reaches the world's ground.
      spellGroundEdits.takeLogEntry(entry);

      // Bridge: convert simple log entry to rich CombatMessage.
      // charactersRef.current is used instead of the `characters` state variable to avoid
      // adding `characters` as a dependency (see ref comment above for reasoning).
      const richMessage = convertLogEntryToMessage(
        entry,
        charactersRef.current,
      );
      messaging.addMessage(richMessage);
    },
    [baseLogEntry, dispatch, messaging.addMessage, spellGroundEdits.takeLogEntry],
  );
  const requestReactionRef = useRef<any>(null);
  const executeReactionSpellRef = useRef<
    | ((
        attacker: CombatCharacter,
        target: CombatCharacter,
        spellAbility: Ability,
      ) => Promise<void>)
    | null
  >(null);

  const turnManager = useTurnManager({
    characters,
    mapData,
    onCharacterUpdate: handleCharacterUpdate,
    onLogEntry: handleLogEntry,
    // Completed rounds are reported upward so App.tsx can advance gameTime via
    // ADVANCE_TIME. CombatView stays a coordinator and does not own the global
    // clock directly.
    onRoundElapsed,
    onMapUpdate: setMapData,
    requestReaction: useCallback(
      (
        attackerId: string,
        targetId: string,
        triggerType:
          | "on_hit"
          | "on_cast"
          | "on_move"
          | "on_take_damage"
          | "opportunity_attack",
        spells?: Array<import("../../types/spells").Spell | Ability>,
        weapons?: import("../../types/combat").Ability[],
      ) => {
        if (requestReactionRef.current) {
          return requestReactionRef.current(
            attackerId,
            targetId,
            triggerType,
            spells,
            weapons,
          );
        }
        return Promise.resolve(null);
      },
      [],
    ),
    executeReactionSpell: useCallback(
      (
        attacker: CombatCharacter,
        target: CombatCharacter,
        spellAbility: Ability,
      ) => {
        if (executeReactionSpellRef.current) {
          return executeReactionSpellRef.current(
            attacker,
            target,
            spellAbility,
          );
        }
        return Promise.resolve();
      },
      [],
    ),
  });

  // An explosion's crater rides its spell animation (groundImpactOfAbility);
  // the world's ground digs the same crater the 3D arena does (GG-533).
  const takeGroundAnimations = spellGroundEdits.takeAnimations;
  useEffect(() => {
    takeGroundAnimations(turnManager.animations);
  }, [takeGroundAnimations, turnManager.animations]);

  // BattleScreen mounts a fresh view for each encounter. Mark this mount
  // synchronously: StrictMode can replay setup before turn-order state commits.
  const combatInitialized = useRef(false);

  // Initialize turn manager when characters are ready.
  // [2026-02-10] Also clears any stale rich messages before combat starts, so the
  // rich messaging layer begins fresh. The simple CombatLog now hydrates from
  // localStorage when the same encounter key returns, so refreshes can recover
  // the in-progress history without waiting for a separate save system.
  useEffect(() => {
    // A missing WorldForge projection is a withheld encounter, not a battle
    // with an invisible map. Do not roll initiative until terrain exists.
    if (
      !combatInitialized.current &&
      mapData &&
      characters.length > 0 &&
      turnManager.turnState.turnOrder.length === 0
    ) {
      combatInitialized.current = true;
      messaging.clearMessages();
      turnManager.initializeCombat(characters);
    }
  }, [characters, mapData, turnManager, messaging.clearMessages]);

  const handleRequestInput = useCallback(
    (spell: Spell, onConfirm: (input: string) => void) => {
      setInputModalSpell(spell);
      // Wrap callback to ensure we set state correctly
      setInputModalCallback(() => onConfirm);
    },
    [],
  );

  const handleInputSubmit = (input: string) => {
    if (inputModalCallback) {
      inputModalCallback(input);
    }
    setInputModalSpell(null);
    setInputModalCallback(null);
  };

  const handleInputCancel = () => {
    setInputModalSpell(null);
    setInputModalCallback(null);
  };

  const abilitySystem = useAbilitySystem({
    characters,
    mapData: mapData,
    onExecuteAction: turnManager.executeAction,
    onCharacterUpdate: handleCharacterUpdate,
    onCharactersReplace: setCharacters,
    onAbilityEffect: turnManager.addDamageNumber, // Pass the callback to show visual feedback
    // WHAT CHANGED: AbilitySystem now receives the same central combat-log
    // bridge used by the turn manager. This preserves one visible log path
    // for attacks, spell commands, and invalid-target warnings.
    onLogEntry: handleLogEntry,
    onNotification: (message, type) =>
      dispatch({
        type: "ADD_NOTIFICATION",
        payload: { id: Date.now().toString(), message, type, duration: 4000 },
      }),
    onRequestInput: handleRequestInput,
    reactiveTriggers: turnManager.reactiveTriggers,
    onReactiveTriggerUpdate: turnManager.setReactiveTriggers,
    activeLightSources: turnManager.activeLightSources,
    onActiveLightSourcesUpdate: turnManager.setActiveLightSources,
    pocketedSummons,
    onPocketedSummonsUpdate: setPocketedSummons,
    activeSpellHelpers,
    onActiveSpellHelpersUpdate: setActiveSpellHelpers,
    activeSpellForces,
    onActiveSpellForcesUpdate: setActiveSpellForces,
    activeSpellGuardians,
    onActiveSpellGuardiansUpdate: setActiveSpellGuardians,
    activeAnimatedObjects,
    onActiveAnimatedObjectsUpdate: setActiveAnimatedObjects,
    activeSpellStructures,
    onActiveSpellStructuresUpdate: setActiveSpellStructures,
    activeExtradimensionalSpaces,
    onActiveExtradimensionalSpacesUpdate: setActiveExtradimensionalSpaces,
    activeSpellEmanations,
    onActiveSpellEmanationsUpdate: setActiveSpellEmanations,
    spellObjectImpacts,
    onSpellObjectImpactsUpdate: setSpellObjectImpacts,
    spellObjectRepairs,
    onSpellObjectRepairsUpdate: setSpellObjectRepairs,
    spellObjectAccessChanges,
    onSpellObjectAccessChangesUpdate: setSpellObjectAccessChanges,
    activeFireEffects,
    onActiveFireEffectsUpdate: setActiveFireEffects,
    activeTruePolymorphTransformations,
    onActiveTruePolymorphTransformationsUpdate:
      setActiveTruePolymorphTransformations,
    onMapUpdate: setMapData,
    onAddSpellZone: turnManager.addSpellZone,
    spellZones: turnManager.spellZones,
    onSpellZonesUpdate: turnManager.setSpellZones,
    onAddScheduledSpellEffect: turnManager.addScheduledSpellEffect,
    onAddMovementDebuff: turnManager.addMovementDebuff,
    onAddSpellMovementVisual: turnManager.addSpellMovementVisual,
    onAddSpellDeliveryVisual: turnManager.addSpellDeliveryVisual,
    onSpellCreatedInventoryItems: (items) => {
      dispatch({ type: "ADD_SPELL_CREATED_ITEMS", payload: { items } });
    },
    currentPlane,
  });

  requestReactionRef.current = abilitySystem.requestReaction;
  executeReactionSpellRef.current = (attacker, target, spellAbility) => {
    const reactionSpell = {
      ...spellAbility,
      cost: {
        ...spellAbility.cost,
        type: "reaction" as const,
      },
    };
    return abilitySystem.executeAbility(
      reactionSpell,
      attacker,
      target.position,
      [target.id],
    );
  };

  const handleToggleAuto = useCallback((characterId: string) => {
    setAutoCharacters((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(characterId)) {
        newSet.delete(characterId);
      } else {
        newSet.add(characterId);
      }
      return newSet;
    });
  }, []);

  const handleCenterCharacterCamera = useCallback((characterId: string) => {
    // The roster focus button should work even if the same combatant is clicked
    // repeatedly, so each click gets a fresh request id for BattleMap to observe.
    setCameraFocusRequest((prev) => ({
      characterId,
      requestId: (prev?.requestId ?? 0) + 1,
    }));
  }, []);

  // Update Turn Manager with auto status
  // Since useTurnManager is a hook, we can't just pass new props to it easily without re-initializing or it reacting to prop changes.
  // We need to modify useTurnManager to accept `autoCharacters` set.
  // But wait, `useTurnManager` is already initialized.
  // We can pass `autoCharacters` to `useTurnManager` and it will react if we put it in dependencies.
  // Let's check `useTurnManager.ts` again.

  const handleAbilitySelect = useCallback(
    (ability: Ability, character: CombatCharacter) => {
      abilitySystem.startTargeting(ability, character);

      // On stacked combat layouts the command rail sits far below the tactical
      // board. Bring the board back into view after choosing an ability so the
      // player sees the targetable surface instead of a detached button state.
      if (typeof window !== "undefined" && window.innerWidth < 1280) {
        battlefieldSectionRef.current?.scrollIntoView({
          block: "start",
          behavior: "smooth",
        });
      }
    },
    [abilitySystem],
  );

  const handleCharacterSelect = (charId: string) => {
    setSelectedCharacterId(charId);
  };

  const handleCharacterInspect = (charId: string) => {
    setInspectedCharId((prev) => (prev === charId ? null : charId));
  };

  const handleSheetOpen = (charId: string) => {
    const playerToShow = party.find((p) => p.id === charId);
    if (playerToShow) {
      setSheetCharacter(playerToShow);
    }
  };

  const handleSheetClose = () => {
    setSheetCharacter(null);
  };

  // UI controls use null for "no active turn" so they do not inherit an
  // undefined value while the turn order is still being prepared.
  const currentCharacter = turnManager.getCurrentCharacter() ?? null;

  // --- Edge-of-map escape (9B) ---------------------------------------------
  // Fleeing is now a real exit from a fight. The referee lives in the turn
  // manager (which owns the map, the economy, and the removal path); this view
  // only asks whether the option exists, and confirms the decision with the
  // player before it resolves, since leaving combat is not undoable.
  // The `typeof` guard is for harnesses that stub `useTurnManager` with a
  // partial object: a missing camera/escape helper must not take the whole
  // battle screen down with it. A real turn manager always supplies both.
  const escapeVerdict = currentCharacter && typeof turnManager.canEscapeFromCombat === "function"
    ? turnManager.canEscapeFromCombat(currentCharacter.id)
    : null;
  const canEscapeNow = Boolean(
    escapeVerdict?.available &&
      currentCharacter &&
      currentCharacter.team === "player" &&
      turnManager.isCharacterTurn(currentCharacter.id),
  );
  const [escapeConfirmOpen, setEscapeConfirmOpen] = useState(false);
  const escapingCharacterName = currentCharacter?.name ?? "";
  const confirmEscape = useCallback(() => {
    setEscapeConfirmOpen(false);
    if (!currentCharacter) return;
    const verdict = turnManager.escapeFromCombat?.(currentCharacter.id);
    if (verdict?.available) {
      // GG-467: Record player escape to trigger flee outcome when all active players exit
      setEscapedPlayerIds((prev) => (prev.includes(currentCharacter.id) ? prev : [...prev, currentCharacter.id]));
    }
  }, [currentCharacter, turnManager]);

  // The Move / Attack commands moved from the battle map into the ACTIONS panel
  // (Remy 2026-08-16). The panel and the map are siblings, so the mode is owned
  // HERE and handed to the map as a controlled value. Two copies would let the
  // buttons and the board disagree about what a click means.
  const [actionMode, setActionMode] = useState<"move" | "ability" | null>(null);
  const controlledActionMode = useMemo(
    () => ({ value: actionMode, onChange: setActionMode }),
    [actionMode],
  );

  // The shortcut must represent a REAL ready direct attack, not the first entry
  // in an arbitrary ability array: it skips spells, movement, cooldowns, spent
  // uses, and attacks the character cannot afford this turn.
  const quickAttack = currentCharacter
    ? selectQuickAttack(currentCharacter.abilities, (cost) =>
        turnManager.canAffordAction(currentCharacter, cost),
      )
    : null;
  const quickAttackIsArmed = Boolean(
    abilitySystem.targetingMode &&
      quickAttack &&
      abilitySystem.selectedAbility?.id === quickAttack.id,
  );

  // Objective at a glance: the win condition should not require scrolling the
  // enemy roster below the fold.
  const enemiesRemaining = characters.filter(
    (c) => c.team === "enemy" && c.currentHP > 0,
  ).length;

  // One-time coach line for a player's first fight; dismissing persists.
  const [coachDismissed, setCoachDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("aralia-combat-coach-dismissed") === "1";
    } catch {
      return true;
    }
  });
  const dismissCoach = useCallback(() => {
    setCoachDismissed(true);
    try {
      localStorage.setItem("aralia-combat-coach-dismissed", "1");
    } catch {
      /* storage unavailable */
    }
  }, []);

  useCombatAI({
    difficulty: state.combatDifficulty ?? "normal",
    // AI receives no actors while the encounter is withheld. This prevents an
    // unsupported production caller from advancing combat behind the gap UI.
    characters: mapData && battleState === "active" ? characters : [],
    mapData,
    activeLightSources: turnManager.activeLightSources,
    currentCharacterId: turnManager.turnState.currentCharacterId,
    executeAction: turnManager.executeAction,
    executeAbility: abilitySystem.executeAbility,
    endTurn: turnManager.endTurn,
    autoCharacters,
  });

  if (initialState.sourceGap) {
    return (
      <BattlefieldSourceGap
        sourceGap={initialState.sourceGap}
        onReturn={() => dispatch({ type: "END_BATTLE" })}
      />
    );
  }

  return (
    <div
      ref={combatViewRef}
      id={UI_ID.COMBAT_VIEW}
      data-testid={UI_ID.COMBAT_VIEW}
      className="bg-gray-900 text-white h-screen flex flex-col p-4 relative overflow-y-auto lg:overflow-hidden"
      style={{ overflowAnchor: "none" }}
    >
      {/* Victory / Defeat Modal */}
      {battleState !== "active" && (
        <div
          ref={isHarvestPanelOpen ? undefined : terminalDialogRef}
          data-testid="combat-outcome-modal"
          onKeyDown={(event) => {
            // Tab belongs to the shared focus trap; other keys belong only to
            // this dialog's buttons, not global tactical movement shortcuts.
            if (event.key !== "Tab") event.stopPropagation();
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="combat-outcome-heading"
          className="fixed inset-0 bg-black/80 z-[var(--z-index-modal-background)] flex items-center justify-center overflow-y-auto p-4"
        >
          <motion.div
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-gray-800 p-8 rounded-xl border-2 border-amber-500 max-h-[calc(100vh-2rem)] max-w-md w-full overflow-y-auto text-center"
          >
            <h2
              id="combat-outcome-heading"
              className={`text-4xl font-cinzel mb-4 ${
                battleState === "victory"
                  ? "text-amber-400"
                  : battleState === "flee"
                  ? "text-yellow-400"
                  : "text-red-500"
              }`}
            >
              {battleState === "victory"
                ? "Victory!"
                : battleState === "flee"
                ? "Retreat!"
                : "Defeat!"}
            </h2>

            {/* The terminal overlay used to hide the evidence of the loss.
                Review only already-resolved public logs and live HP here; do
                not infer death from zero HP or reveal hidden monster facts. */}
            <ul aria-label="Party condition" className="mb-4 space-y-1 text-left text-sm text-slate-200">
              {characters.filter(character => character.team === "player").map(character => (
                <li key={character.id}>
                  {character.name}: {character.currentHP}/{character.maxHP} HP
                  {character.currentHP <= 0
                    ? (character.deathSaves?.failures ?? 0) >= 3 ? " — dead" : " — incapacitated"
                    : " — conscious"}
                </li>
              ))}
            </ul>
            {outcomeEvents.length > 0 && (
              <details open={battleState === "defeat"} className="mb-5 rounded border border-slate-600 bg-slate-950/60 p-3 text-left text-sm">
                <summary tabIndex={0} className="cursor-pointer font-semibold text-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300">
                  Final combat events
                </summary>
                <ol tabIndex={0} aria-label="Final resolved combat events" className="mt-2 max-h-56 space-y-2 overflow-y-auto text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300">
                  {outcomeEvents.map(entry => <li key={entry.id}>{entry.message}</li>)}
                </ol>
              </details>
            )}

            {battleState === "victory" && rewards && (
              <div className="mb-6 text-left bg-gray-900/50 p-4 rounded-lg">
                <h3 className="text-sky-300 font-bold mb-2 border-b border-gray-700 pb-1">
                  Rewards
                </h3>
                <p className="text-yellow-200">🪙 {rewards.gold} Gold</p>
                <p className="text-purple-300">✨ {rewards.xp} XP</p>
                {rewards.items.length > 0 && (
                  <div className="mt-2">
                    <p className="text-gray-400 text-sm">Items Found:</p>
                    <ul className="list-disc list-inside text-green-300 text-sm">
                      {rewards.items.map((item, i) => (
                        <li key={i}>{item.name}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Harvest Button - Only show if there are harvestable enemies */}
            {battleState === "victory" &&
              harvestableEnemies.length > 0 &&
              !isHarvestPanelOpen && (
                <Button
                  onClick={() => setIsHarvestPanelOpen(true)}
                  type="button" variant="danger" size="lg" className="w-full mb-3"
                ><span className="inline-flex items-center gap-2">
                  <span>🦴</span> Harvest Creature Parts (
                  {harvestableEnemies.length})
                </span></Button>
              )}

            <Button
              onClick={() => {
                // Carry each surviving party member's post-combat resources back
                // to the persistent character so HP, spent spell slots, and used
                // abilities stick instead of resetting on the transient copies.
                const finalPartyState: CombatPartySnapshotEntry[] = characters
                  .filter((c) => c.team === "player")
                  .map((c) => ({
                    id: c.id,
                    currentHP: c.currentHP,
                    position: {...c.position},
                    spellSlots: c.spellSlots,
                    limitedUses: c.limitedUses,
                    endedPreparedConcentrationIds: endedPreparedConcentrationIds(
                      party.find(member => member.id === c.id), characters, allSpells as Record<string, Spell>,
                    ),
                  }));
                // Preserve every final enemy token before App tears combat down.
                // Source-backed encounters use these exact identities and cells
                // to update their WorldForge scene; anonymous combatants remain
                // visible to the reconciliation gate instead of being guessed.
                const finalEnemyState: CombatEnemySnapshotEntry[] = characters
                  .filter((c) => c.team === "enemy")
                  .map((c) => ({
                    id: c.id,
                    currentHP: c.currentHP,
                    position: { ...c.position },
                    worldSource: c.worldSource,
                    spellSlots: c.spellSlots,
                    limitedUses: c.limitedUses,
                  }));
                onBattleEnd(
                  battleState,
                  rewards || undefined,
                  finalPartyState,
                  finalEnemyState,
                  {
                    result: battleState,
                    party: characters.filter(c => c.team === "player").map(c => ({
                      id: c.id, name: c.name, currentHP: c.currentHP, maxHP: c.maxHP,
                      ...(c.deathSaves ? {deathSaves: {
                        successes: c.deathSaves.successes, failures: c.deathSaves.failures,
                      }} : {}),
                    })),
                    enemies: characters.filter(c => c.team === "enemy").map(c => ({
                      id: c.id, name: c.name, currentHP: c.currentHP, maxHP: c.maxHP,
                    })),
                    events: outcomeEvents.map(({id, timestamp, type, message}) => ({id, timestamp, type, message})),
                  },
                );
              }}
              type="button" variant="action" size="lg" className="w-full"
            >
              {battleState === "victory"
                ? "Collect & Continue"
                : battleState === "flee"
                ? "Retreat & Continue"
                : "Return to Title"}
            </Button>
          </motion.div>
        </div>
      )}

      {/* Creature Harvest Panel Modal */}
      {isHarvestPanelOpen && selectedHarvestCreature && (
        <div
          ref={isHarvestPanelOpen ? terminalDialogRef : undefined}
          onKeyDown={(event) => {
            if (event.key !== "Tab") event.stopPropagation();
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Harvest defeated creature"
          className={`absolute inset-0 bg-black/80 z-[${Z_INDEX.COMBAT_OVERLAY}] flex items-center justify-center`}
        >
          <div className="relative">
            <CreatureHarvestPanel
              creatureId={selectedHarvestCreature}
              onClose={() => {
                // Move to next harvestable creature or close
                const currentIdx = harvestableEnemies.indexOf(
                  selectedHarvestCreature,
                );
                if (currentIdx < harvestableEnemies.length - 1) {
                  setSelectedHarvestCreature(
                    harvestableEnemies[currentIdx + 1],
                  );
                } else {
                  setIsHarvestPanelOpen(false);
                  setSelectedHarvestCreature(null);
                }
              }}
            />
            {harvestableEnemies.length > 1 && (
              <div className="mt-2 text-center text-gray-400 text-sm">
                Creature{" "}
                {harvestableEnemies.indexOf(selectedHarvestCreature) + 1} of{" "}
                {harvestableEnemies.length}
              </div>
            )}
          </div>
        </div>
      )}

      {/* AI Spell Input Modal */}
      {inputModalSpell && (
        <AISpellInputModal
          isOpen={!!inputModalSpell}
          spell={inputModalSpell}
          onSubmit={handleInputSubmit}
          onCancel={handleInputCancel}
        />
      )}

      {/* Reaction Prompt Modal */}
      {abilitySystem.pendingReaction && (
        <ReactionPrompt
          attackerName={
            characters.find(
              (c) => c.id === abilitySystem.pendingReaction!.attackerId,
            )?.name || "Unknown"
          }
          targetName={
            characters.find(
              (c) => c.id === abilitySystem.pendingReaction!.targetId,
            )?.name || "Unknown"
          }
          reactor={characters.find(character => character.id === (
            abilitySystem.pendingReaction!.triggerType === 'opportunity_attack'
              ? abilitySystem.pendingReaction!.attackerId : abilitySystem.pendingReaction!.targetId
          ))}
          reactionSpells={abilitySystem.pendingReaction.reactionSpells || []}
          reactionWeapons={abilitySystem.pendingReaction.reactionWeapons || []}
          triggerType={abilitySystem.pendingReaction.triggerType}
          onResolve={abilitySystem.pendingReaction.onResolve}
        />
      )}

      {inspectedCharId &&
        (() => {
          const inspected = characters.find((c) => c.id === inspectedCharId);
          return inspected ? (
            <CombatCharacterInspector
              character={inspected}
              onClose={() => setInspectedCharId(null)}
            />
          ) : null;
        })()}

      {isBattleMapExpanded && characters.length > 0 && mapData && (
        <WindowFrame
          title={`Battle Map (${renderMode.toUpperCase()})`}
          onClose={() => setIsBattleMapExpanded(false)}
          storageKey={WINDOW_KEYS.BATTLE_MAP_WINDOW}
          initialMaximized={false}
        >
          <div className="h-full overflow-auto bg-gray-900 flex items-center justify-center p-2 relative">
            {/* The popped-out battlefield owns the targeting HUD while it is
                open, preventing cancel controls from remaining behind it. */}
            {abilitySystem.targetingMode && abilitySystem.selectedAbility && (
              <CombatIntentPreview
                ability={abilitySystem.selectedAbility}
                casterName={currentCharacter?.name}
                rangedPressure={Boolean(currentCharacter && isRangedAttackAbility(abilitySystem.selectedAbility) && rangedAttackPressure({ characters, mapData: mapData ?? undefined, activeLightSources: turnManager.activeLightSources }, currentCharacter, abilitySystem.selectedAbility))}
                onCancel={abilitySystem.cancelTargeting}
              />
            )}
            {/* [2026-05-21] 2D/3D toggle in pop-out window */}
            <button
              onClick={() => setRenderMode(renderMode === "2d" ? "3d" : "2d")}
              className={`${BTN_FOCUS_VISIBLE} absolute top-2 right-2 z-10 inline-flex min-h-11 min-w-11 items-center justify-center rounded bg-gray-800/60 px-3 py-2 text-sm font-bold text-gray-300 transition-colors hover:bg-gray-700/80 hover:text-white`}
              title={`Switch to ${renderMode === "2d" ? "3D" : "2D"} view`}
            >
              {renderMode === "2d" ? "3D" : "2D"}
            </button>
            {renderMode === "3d" ? (
              <Suspense fallback={<Battle3DLoadingFallback />}>
                <BattleMap3D
                  mapData={mapData}
                  characters={characters}
                  spellMapArtifacts={spellMapArtifacts}
                  combatState={{
                    turnManager: turnManager,
                    turnState: turnManager.turnState,
                    abilitySystem: abilitySystem,
                    isCharacterTurn: turnManager.isCharacterTurn,
                    onCharacterUpdate: handleCharacterUpdate,
                  }}
                />
              </Suspense>
            ) : (
              <BattleMap
                mapData={mapData}
                characters={characters}
                spellMapArtifacts={spellMapArtifacts}
                assetOverlayVisible={assetOverlayVisible}
                cameraFocusRequest={cameraFocusRequest}
                activeRitual={state.activeRitual ?? null}
                controlledActionMode={controlledActionMode}
                combatState={{
                  turnManager: turnManager,
                  turnState: turnManager.turnState,
                  abilitySystem: abilitySystem,
                  isCharacterTurn: turnManager.isCharacterTurn,
                  onCharacterUpdate: handleCharacterUpdate,
                }}
              />
            )}
          </div>
        </WindowFrame>
      )}

      {sheetCharacter && (
        <CharacterSheetModal
          isOpen={!!sheetCharacter}
          character={sheetCharacter}
          inventory={[]} // No inventory management during combat for now
          gold={0}
          onClose={handleSheetClose}
          onAction={(action) => {
            if (canUseDevTools()) {
              logger.debug("Action from sheet:", { action });
            }
          }}
        />
      )}
      {/* Battle-map toolbar: title, biome pill, and the map/turn controls,
          matching the tactical mockup's header row. */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="font-cinzel text-2xl font-bold tracking-wide text-amber-300">
          <span className="text-amber-500">⚜</span> Battle Map{" "}
          <span className="text-amber-500">⚜</span>
        </h1>
        {/* 2026-10-30: one status pill (biome, then the enemies left) instead
            of two separate chips. Every control sits right in one group of one
            height (44 px touch targets), End Turn last as the main action. */}
        <div
          className="inline-flex min-h-11 items-stretch overflow-hidden rounded-lg border border-slate-600/70 bg-slate-800/80 text-sm font-semibold"
          role="status"
        >
          <span className="flex items-center gap-1.5 px-3 text-slate-200">
            {settlementName ? (
              <><span aria-hidden="true">🏘</span> <span>{settlementName}</span></>
            ) : (
              <>{BIOME_META[biome]?.icon ?? "🗺"} {BIOME_META[biome]?.label ?? biome}</>
            )}
          </span>
          <span
            className={`flex items-center gap-1.5 border-l border-slate-600/70 px-3 ${enemiesRemaining > 0 ? "bg-rose-950/60 text-rose-200" : "bg-emerald-950/60 text-emerald-200"}`}
          >
            {enemiesRemaining > 0
              ? `⚔ ${enemiesRemaining} ${enemiesRemaining === 1 ? "enemy remains" : "enemies remain"}`
              : "✓ Battlefield clear"}
          </span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            onClick={() =>
              setRenderMode(
                renderMode === "2d"
                  ? hasInPlaceHandoff
                    ? "inplace"
                    : "3d"
                  : "2d",
              )
            }
            className={`${COMBAT_BTN_BASE} ${COMBAT_BTN_INDIGO}`}
          >
            <span>🎲</span> {renderMode === "2d" ? "3D View" : "2D View"}
          </button>
          {renderMode === "2d" && !usePixiBoard && (
            <button
              type="button"
              aria-label={`${assetOverlayVisible ? "Hide" : "Show"} asset overlay`}
              aria-pressed={assetOverlayVisible}
              onClick={() => setAssetOverlayVisible((visible) => !visible)}
              className={`${COMBAT_BTN_BASE} ${
                assetOverlayVisible
                  ? "border border-amber-400/70 bg-amber-700 text-amber-50 hover:bg-amber-600"
                  : COMBAT_BTN_NEUTRAL
              }`}
              title={`${assetOverlayVisible ? "Hide" : "Show"} asset overlay`}
            >
              Assets
            </button>
          )}
          <CombatRailControls
            rosterVisible={rosterRailVisible}
            commandVisible={commandRailVisible}
            onToggleRoster={() => setRosterRailVisible((visible) => !visible)}
            onToggleCommand={() => setCommandRailVisible((visible) => !visible)}
            onResetLayout={resetRailLayout}
            layoutIsDefault={railLayoutIsDefault}
          />
          {/* Edge-of-map escape (9B). Rendered only when the referee says this
              actor is at the battlefield rim with a full movement action, so the
              button appearing IS the cue that an exit is within reach. */}
          {canEscapeNow && (
            <button
              data-testid="combat-escape-button"
              onClick={() => setEscapeConfirmOpen(true)}
              title={escapeVerdict?.reason}
              className={`${COMBAT_BTN_BASE} ${COMBAT_BTN_RED}`}
            >
              <span>🏃</span> Escape
            </button>
          )}
          <button
            onClick={turnManager.endTurn}
            disabled={
              battleState !== "active" ||
              !currentCharacter || currentCharacter.currentHP <= 0 ||
              !turnManager.isCharacterTurn(currentCharacter.id)
            }
            className={`${COMBAT_BTN_BASE} ${COMBAT_BTN_ORANGE} disabled:cursor-not-allowed disabled:opacity-40`}
          >
            <span>⚔</span> End Turn
          </button>
          {process.env.NODE_ENV !== 'production' && (
            <button
              onClick={() => {
                if (
                  window.confirm(
                    "End the battle now? Remaining enemies will be discarded.",
                  )
                )
                  forceOutcome("victory");
              }}
              className={`${COMBAT_BTN_BASE} ${COMBAT_BTN_RED}`}
            >
              End Battle
            </button>
          )}
        </div>
      </div>

      {/* First-fight coach line: the busiest screen in the game answers
          "what do I do now?" once, then never again after dismissal. */}
      {/* A terminal result or downed actor cannot offer an actionable turn. */}
      {battleState === "active" && !coachDismissed &&
        currentCharacter && currentCharacter.currentHP > 0 &&
        currentCharacter.team === "player" &&
        turnManager.isCharacterTurn(currentCharacter.id) && (
          <div
            className="flex items-center justify-center gap-3 border-b border-amber-800/40 bg-amber-950/40 px-4 py-1.5 text-sm text-amber-100"
            role="status"
          >
            <span>
              <span className="font-bold">
                Your turn, {currentCharacter.name.split(" ")[0]}
              </span>{" "}
              — click a green tile to move, or pick an ability on the right. Red
              hatching marks enemy reach; leaving it can provoke an attack.
            </span>
            <button
              onClick={dismissCoach}
              className={`${BTN_FOCUS_VISIBLE} rounded border border-amber-700/60 px-2 py-0.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/50`}
              aria-label="Dismiss combat hint"
            >
              Got it
            </button>
          </div>
        )}

      {/* Below the desktop three-column layout, show the battlefield first.
          Small screens use one normal page scroll so roster cards cannot be
          clipped by nested rail scrolling; the xl desktop rail keeps its
          bounded scroll behavior inside the tactical shell. */}
      <div
        data-testid="combat-layout-grid"
        className={`grid flex-grow grid-cols-1 gap-4 overflow-visible lg:min-h-0 lg:overflow-hidden ${tacticalGridColumns}`}
        style={tacticalGridStyle}
      >
        {/* Left Pane */}
        <div
          data-testid="combat-roster-rail"
          className={`${rosterRailVisible ? "flex" : "hidden"} relative order-2 min-h-[18rem] max-h-none flex-col gap-4 overflow-visible scrollable-content p-1 lg:order-none lg:min-h-0 lg:max-h-none lg:overflow-y-auto`}
        >
          <CombatRailResizeHandle
            side="roster"
            value={rosterRailWidth}
            minimum={COMBAT_ROSTER_WIDTH_MIN}
            maximum={COMBAT_ROSTER_WIDTH_MAX}
            onChange={setRosterRailWidth}
            onReset={() => setRosterRailWidth(COMBAT_ROSTER_WIDTH_DEFAULT)}
          />
          <PartyDisplay
            characters={characters}
            onCharacterSelect={handleCharacterSelect}
            onCharacterInspect={handleCharacterInspect}
            currentTurnCharacterId={turnManager.turnState.currentCharacterId}
            autoCharacters={autoCharacters}
            onToggleAuto={handleToggleAuto}
            onCenterCharacter={handleCenterCharacterCamera}
          />
        </div>

        {/* Center Pane — the turn order strip, then the map, which owns the
            rest of the center space (the turn order left the right rail on
            2026-10-30: it was too small there). min-h-0 keeps the
            surrounding grid/flex layout from forcing a scroll-sized child. */}
        <div
          ref={battlefieldSectionRef}
          className="order-1 flex h-[68vh] min-h-[24rem] shrink-0 flex-col gap-2 overflow-hidden p-1 lg:order-none lg:h-auto lg:min-h-0 lg:shrink"
        >
          {/* 2026-10-30: the turn order spans the battlefield's width. In the
              narrow command rail it showed two tiny chips behind scroll
              arrows; here every combatant shows at a readable size. */}
          <InitiativeTracker
            characters={characters}
            turnState={turnManager.turnState}
            onCharacterSelect={handleSheetOpen}
            onSkipToCharacter={turnManager.skipToCharacter}
          />
          {/* Collapsing the command rail expands the board without erasing the
              active actor, remaining resources, movement, or End Turn command. */}
          {!commandRailVisible && (
            <CompactTurnStrip
              character={currentCharacter}
              isCharactersTurn={Boolean(
                currentCharacter &&
                turnManager.isCharacterTurn(currentCharacter.id),
              )}
              onEndTurn={turnManager.endTurn}
              onRestoreCommands={() => setCommandRailVisible(true)}
              canEscape={canEscapeNow}
              escapeReason={escapeVerdict?.reason}
              onEscape={() => setEscapeConfirmOpen(true)}
            />
          )}
          <div
            className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden ${
              renderMode !== "2d"
                ? "rounded-lg border border-sky-500/35 bg-slate-950 shadow-[0_0_0_1px_rgba(15,23,42,0.85),0_18px_50px_rgba(0,0,0,0.35)]"
                : ""
            }`}
          >
            {/* Intent preview: shows what the selected ability will do while the
                player is picking a target on the grid. */}
            {!isBattleMapExpanded &&
              abilitySystem.targetingMode &&
              abilitySystem.selectedAbility && (
                <CombatIntentPreview
                  ability={abilitySystem.selectedAbility}
                  casterName={currentCharacter?.name}
                rangedPressure={Boolean(currentCharacter && isRangedAttackAbility(abilitySystem.selectedAbility) && rangedAttackPressure({ characters, mapData: mapData ?? undefined, activeLightSources: turnManager.activeLightSources }, currentCharacter, abilitySystem.selectedAbility))}
                  onCancel={abilitySystem.cancelTargeting}
                />
              )}
            {/* Map controls: view toggle + Pop-out */}
            {!isBattleMapExpanded && (
              <div className="absolute top-2 right-2 z-10 flex gap-2">
                {/* [2026-05-21] render-mode toggle.
                    [2026-07-05] In an in-place fight the toggle flips between the
                    in-world surface ('inplace') and the always-available 2D board;
                    otherwise it's the classic 2D/3D swap. */}
                <button
                  onClick={() =>
                    setRenderMode(
                      renderMode === "2d"
                        ? hasInPlaceHandoff
                          ? "inplace"
                          : "3d"
                        : "2d",
                    )
                  }
                  className={`${BTN_FOCUS_VISIBLE} inline-flex min-h-11 min-w-11 items-center justify-center rounded bg-gray-800/60 px-3 py-2 text-sm font-bold text-gray-300 transition-colors hover:bg-gray-700/80 hover:text-white`}
                  title={`Switch to ${renderMode === "2d" ? (hasInPlaceHandoff ? "in-world" : "3D") : "2D"} view`}
                >
                  {renderMode === "2d"
                    ? hasInPlaceHandoff
                      ? "World"
                      : "3D"
                    : "2D"}
                </button>
                <button
                  onClick={() => setIsBattleMapExpanded(true)}
                  className={`${BTN_ICON} h-11 w-11 bg-gray-800/60 text-gray-300 hover:bg-gray-700/80 hover:text-white`}
                  title="Pop out battle map into resizable window"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"
                    />
                  </svg>
                </button>
              </div>
            )}
            <ErrorBoundary fallbackMessage="An error occurred in the Battle Map.">
              {isBattleMapExpanded ? (
                <div className="text-gray-400 text-sm italic">
                  Battle map is popped out.
                </div>
              ) : characters.length > 0 && mapData ? (
                renderMode === "inplace" ? (
                  <Suspense fallback={<Battle3DLoadingFallback />}>
                    <InPlaceCombatScene
                      handoff={inPlaceHandoff}
                      worldClockHours={
                        state.gameTime instanceof Date
                          ? scheduleClockFromGameTime(state.gameTime)
                          : undefined
                      }
                      characters={characters}
                      mapData={mapData}
                      currentCharacterId={
                        turnManager.turnState.currentCharacterId
                      }
                      onCommitMove={(action) => {
                        void turnManager.executeAction(action);
                      }}
                      onExecuteAbility={(ability, caster, targetPosition, targetIds) =>
                        abilitySystem.executeAbility(ability, caster, targetPosition, targetIds)
                      }
                      onNotify={(message) =>
                        dispatch({
                          type: "ADD_NOTIFICATION",
                          payload: {
                            id: Date.now().toString(),
                            message,
                            type: "warning",
                            duration: 2500,
                          },
                        })
                      }
                    />
                  </Suspense>
                ) : renderMode === "3d" ? (
                  <Suspense fallback={<Battle3DLoadingFallback />}>
                    <BattleMap3D
                      mapData={mapData}
                      characters={characters}
                      spellMapArtifacts={spellMapArtifacts}
                      combatState={{
                        turnManager: turnManager,
                        turnState: turnManager.turnState,
                        abilitySystem: abilitySystem,
                        isCharacterTurn: turnManager.isCharacterTurn,
                        onCharacterUpdate: handleCharacterUpdate,
                      }}
                    />
                  </Suspense>
                ) : usePixiBoard ? (
                  <Suspense fallback={<Battle3DLoadingFallback />}>
                    <PixiBoardPrototype
                      mapData={mapData}
                      characters={characters}
                      spellMapArtifacts={spellMapArtifacts}
                      combatState={{
                        turnManager: turnManager,
                        turnState: turnManager.turnState,
                        abilitySystem: abilitySystem,
                        isCharacterTurn: turnManager.isCharacterTurn,
                        onCharacterUpdate: handleCharacterUpdate,
                      }}
                    />
                  </Suspense>
                ) : (
                  <BattleMap
                    mapData={mapData}
                    characters={characters}
                    spellMapArtifacts={spellMapArtifacts}
                    assetOverlayVisible={assetOverlayVisible}
                    cameraFocusRequest={cameraFocusRequest}
                activeRitual={state.activeRitual ?? null}
                    combatState={{
                      turnManager: turnManager,
                      turnState: turnManager.turnState,
                      abilitySystem: abilitySystem,
                      isCharacterTurn: turnManager.isCharacterTurn,
                      onCharacterUpdate: handleCharacterUpdate,
                    }}
                  />
                )
              ) : (
                <div className="flex w-full flex-col items-center gap-3 px-4">
                  <MaplessTerrainSummary spellZones={turnManager.spellZones} />
                  <div className="text-gray-400">Preparing battlefield...</div>
                </div>
              )}
            </ErrorBoundary>
          </div>
        </div>

        {/* Right Pane — turn order, action economy, abilities, and the log, in
            the same top-to-bottom order as the mockup's right rail. */}
        <div
          data-testid="combat-command-rail"
          className={`${commandRailVisible ? "grid" : "hidden"} relative order-3 min-h-[18rem] max-h-none grid-cols-1 gap-3 overflow-visible scrollable-content p-1 sm:grid-cols-2 lg:order-none lg:min-h-0 lg:max-h-none lg:flex-col lg:overflow-y-auto ${commandRailVisible ? "lg:flex" : "lg:hidden"}`}
        >
          <CombatRailResizeHandle
            side="command"
            value={commandRailWidth}
            minimum={COMBAT_COMMAND_WIDTH_MIN}
            maximum={COMBAT_COMMAND_WIDTH_MAX}
            onChange={setCommandRailWidth}
            onReset={() => setCommandRailWidth(COMBAT_COMMAND_WIDTH_DEFAULT)}
          />
          {battleState === "active" && currentCharacter && currentCharacter.currentHP > 0 && currentCharacter.team === "player" && (
            <>
              {/* WHO the command rail belongs to: without this banner the
                  Actions/Abilities panels are anonymous. */}
              <div className="flex items-center gap-2 rounded-lg border border-amber-700/50 bg-slate-900/80 px-3 py-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-amber-400 bg-slate-800 text-sm font-black text-amber-200">
                  {currentCharacter.name.charAt(0)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-amber-100">
                    {currentCharacter.name}
                  </div>
                  <div className="text-[11px] font-semibold text-slate-300">
                    HP {currentCharacter.currentHP}/{currentCharacter.maxHP}
                  </div>
                </div>
                <span className="rounded bg-amber-700/60 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-amber-100">
                  Your turn
                </span>
              </div>
              <ActionEconomyBar
                character={currentCharacter}
                onExecuteAction={turnManager.executeAction}
                commandToolbar={
                  currentCharacter.team === "player" &&
                  turnManager.isCharacterTurn(currentCharacter.id) ? (
                    <CombatCommandToolbar
                      actionMode={actionMode}
                      quickAttack={quickAttack}
                      quickAttackIsArmed={quickAttackIsArmed}
                      onMove={() => {
                        // Returning to movement must drop any half-armed attack,
                        // or a later enemy click still resolves as an ability
                        // target instead of a move.
                        abilitySystem.cancelTargeting();
                        setActionMode("move");
                      }}
                      onAttack={() => {
                        // Pressing an armed shortcut again cancels it, matching
                        // the ability palette so both command origins agree.
                        if (quickAttackIsArmed) {
                          abilitySystem.cancelTargeting();
                          setActionMode("move");
                          return;
                        }
                        if (!currentCharacter || !quickAttack) return;
                        setActionMode("ability");
                        abilitySystem.startTargeting(quickAttack, currentCharacter);
                      }}
                    />
                  ) : null
                }
              />
            </>
          )}
          {battleState === "active" && currentCharacter && currentCharacter.currentHP > 0 && currentCharacter.team === "player" && (
            <AbilityPalette
              character={currentCharacter}
              onSelectAbility={(ability) =>
                handleAbilitySelect(ability, currentCharacter)
              }
              selectedAbilityId={
                abilitySystem.targetingMode
                  ? abilitySystem.selectedAbility?.id
                  : null
              }
              onCancelAbility={abilitySystem.cancelTargeting}
              canAffordAction={(cost) =>
                turnManager.canAffordAction(currentCharacter, cost)
              }
            />
          )}
          {/* [2026-02-10] CombatLog now receives both the legacy log entries and rich messages.
              - logEntries: Simple CombatLogEntry[] from useCombatLog (fallback display).
              - richMessages: CombatMessage[] from useCombatMessaging (enhanced display).
              - useRichDisplay: When true, CombatLog renders richMessages with type-based
                color coding (via getMessageColor) and priority-based left borders.
                Set to false to revert to the original simple text display. */}
          <CombatLog
            logEntries={combatLog}
            richMessages={messaging.messages}
            useRichDisplay={true}
            fill
          />
        </div>
      </div>

      {/* Escape confirmation (9B). Leaving a fight cannot be undone, so the
          decision is confirmed rather than resolved on a single click. */}
      <ConfirmationModal
        isOpen={escapeConfirmOpen}
        onClose={() => setEscapeConfirmOpen(false)}
        onConfirm={confirmEscape}
        title="Flee the battlefield?"
        confirmLabel="Escape"
        cancelLabel="Stay and fight"
      >
        <p>
          {escapingCharacterName} is at the edge of the battlefield and can escape
          this encounter. It costs their full movement action for the turn, and
          they leave the fight for good.
        </p>
      </ConfirmationModal>
    </div>
  );
};

// CombatView itself calls useCombatAI, so the AI pacing provider has to sit
// above it rather than inside its JSX. This wrapper is the combat root: it
// gives every hook in the combat tree one AIConfig to read, and is where a
// future user setting or per-monster personality table gets threaded in.
const CombatRoot: React.FC<CombatViewProps> = (props) => (
  <AIConfigProvider>
    <CombatView {...props} />
  </AIConfigProvider>
);

// Wrap CombatView with React.memo to prevent unnecessary re-renders
// CombatView is performance-critical because it handles complex combat state and renders
// multiple actors, their stats, and action buttons. By memoizing it, we ensure it only
// re-renders when combat-related props change, not when unrelated game state updates.
export default React.memo(CombatRoot);
