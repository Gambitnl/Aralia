// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 17/07/2026, 22:16:44
 * Dependents: App.tsx, components/DesignPreview/steps/PreviewCharacterCreator.tsx
 * Imports: 43 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * ARCHITECTURAL CONTEXT:
 * This component is the 'Main Orchestrator' for character generation. 
 * it manages the multi-step wizard state, coordinate between sub-screens 
 * (Race, Class, Ability Scores, etc.), and ensures that the final 
 * character object is assembled correctly before being dispatched 
 * to the global state.
 *
 * Recent updates focus on 'UX Stability' and 'Selection Flexibility'.
 * - Replaced in-render dispatches with `StepLockedPlaceholder`. This 
 *   fixes a critical React bug where navigating to an invalid step 
 *   triggered a second render cycle, causing UI flicker in the sidebar.
 * - Integrated `portraitJobRef` and cancellation handlers to prevent 
 *   stale Image Generation requests from overwriting the UI if the user 
 *   navigates away or clears the portrait.
 * - Added `featStepSkipped` flag to track when the engine automatically 
 *   bypasses the Feat screen (due to lack of eligibility), providing 
 *   clearer feedback in the final review step.
 * - Synchronized `FEATS_DATA` filtering to only show level-1 eligible 
 *   perks during character creation, reducing noise for new players.
 * 
 * @file src/components/CharacterCreator/CharacterCreator.tsx
 */
import React, { useReducer, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { prewarmOpeningModel } from '../../systems/gameEntry/prewarmOpeningModel';
import { AnimatePresence, motion } from 'framer-motion';
import {
  PlayerCharacter,
  AbilityScores,
  Skill,
  Spell,
  FightingStyle,
  Item,
} from '../../types';
import {
  RACES_DATA,
  CLASSES_DATA,
} from '../../constants';
import { ACTIVE_RACES } from '../../data/races/index';
import { FEATS_DATA } from '../../data/feats/featsData';
import { evaluateFeatPrerequisites } from '../../utils/character';
import RaceSelection from './Race/RaceSelection';
import AgeSelection from './AgeSelection';
import BackgroundSelection from './BackgroundSelection';
import ClassSelection from './Class/ClassSelection';
import AbilityScoreAllocation from './AbilityScoreAllocation';
import SkillSelection from './SkillSelection';
import HumanSkillSelection from './Race/HumanSkillSelection';
import FighterFeatureSelection from './Class/FighterFeatureSelection';
import ClericFeatureSelection from './Class/ClericFeatureSelection';
import WizardFeatureSelection from './Class/WizardFeatureSelection';
import SorcererFeatureSelection from './Class/SorcererFeatureSelection';
import RangerFeatureSelection from './Class/RangerFeatureSelection';
import ArtificerFeatureSelection from './Class/ArtificerFeatureSelection';
import PaladinFeatureSelection from './Class/PaladinFeatureSelection';
import BardFeatureSelection from './Class/BardFeatureSelection';
import DruidFeatureSelection from './Class/DruidFeatureSelection';
import WarlockFeatureSelection from './Class/WarlockFeatureSelection';
import WeaponMasterySelection from './WeaponMasterySelection';
import FeatSelection from './FeatSelection';
// Deprecated: DragonbornAncestrySelection, ElfLineageSelection, GnomeSubraceSelection,
// GiantAncestrySelection, TieflingLegacySelection, RacialSpellAbilitySelection
// These have been replaced by inline race variant selection in RaceDetailPane
import type { RacialChoiceData } from './Race/RaceDetailPane';
import VisualsSelection from './VisualsSelection';
import type { EntityAppearance } from '../../systems/entities3d/types';
import NameAndReview from './NameAndReview';
import CreationSidebar from './CreationSidebar';
import { randomizeCreation } from './randomizeCreation';
import {
  CreationStep,
  characterCreatorReducer,
  initialCharacterCreatorState,
  getFeatStepOrReview,
} from './state/characterCreatorState';
import type { CharacterCreationState } from './state/characterCreatorState';
import type { AppAction } from '../../state/actionTypes';
import { useCharacterAssembly } from './hooks/useCharacterAssembly';
import { CharacterVisualConfig } from '../../services/CharacterAssetService';
import { generatePortraitUrl } from '../../services/PortraitService';
import SpellContext from '../../context/SpellContext';
import { useOptionalGameState } from '../../state/GameContext';
import { getRulesEdition } from '../../config/rulesEdition';
import { subclassesForClass } from '../../data/classes/subclasses';
import { LoadingSpinner } from '../ui/LoadingSpinner';
import { WindowFrame } from '../ui/WindowFrame';
import { WINDOW_KEYS } from '../../styles/uiIds';
import { Button } from '../ui/Button';
import { SafeStorage } from '../../utils/core';
import { sanitizeAIPromptText } from '../../utils/core';
import { ENV } from '../../config/env';
import { getLockedStepMessage } from './config/sidebarSteps';

interface CharacterCreatorProps {
  onCharacterCreate: (character: PlayerCharacter, startingInventory: Item[]) => void;
  onExitToMainMenu: () => void;
  dispatch: React.Dispatch<AppAction>;
  /**
   * Stores unfinished choices separately when the live creator is embedded in
   * a tool such as Design Preview. Normal gameplay keeps the established key,
   * so existing player drafts continue to resume exactly as before.
   */
  draftStorageKey?: string;
  /**
   * Reports the complete in-progress choice record to an embedding tool.
   * Gameplay does not supply this callback; Design Preview uses it to export
   * exactly what is currently selected, including incomplete characters.
   */
  onDraftChange?: (state: CharacterCreationState) => void;
  /**
   * Adds a tool-owned action beside Auto-Fill without copying the creator's
   * title bar. The live game leaves this empty, while Design Preview supplies
   * its export button.
   */
  previewHeaderActions?: React.ReactNode;
}

const STORAGE_KEY = 'aralia_character_creation_state';

const isPortraitInFlight = (state: CharacterCreationState) =>
  state.portrait.status === 'requesting' || state.portrait.status === 'polling';

function buildFallbackVisualDescription(state: CharacterCreationState): string {
  const race = state.selectedRace?.name || 'adventurer';
  const charClass = state.selectedClass?.name || 'wanderer';
  const gender = state.visuals?.gender || 'Male';
  const hairStyle = state.visuals?.hairStyle || 'Hair1';
  const clothing = state.visuals?.clothing || 'Clothing1';

  return [
    `A high fantasy character portrait of a level 1 ${race} ${charClass}.`,
    `${gender} adventurer.`,
    `Hair: ${hairStyle}.`,
    `Clothing: ${clothing}.`,
    'Head-and-shoulders, detailed, dramatic lighting, neutral background.'
  ].join(' ');
}

function rehydrateCharacterCreatorState(
  initial: CharacterCreationState,
  raw: unknown
): CharacterCreationState {
  if (!raw || typeof raw !== 'object') return initial;

  const persisted = raw as Partial<CharacterCreationState> & {
    visuals?: unknown;
    appearance?: unknown;
    portrait?: unknown;
  };

  const merged: CharacterCreationState = {
    ...initial,
    ...persisted,
    visuals: {
      ...initial.visuals,
      ...((persisted.visuals && typeof persisted.visuals === 'object') ? (persisted.visuals as Partial<CharacterCreationState['visuals']>) : {}),
    },
    // the chosen 3D look (race appearance customizer): a draft saved before
    // the field existed has none, which the step fills on its first visit
    appearance: persisted.appearance && typeof persisted.appearance === 'object' ? { ...(persisted.appearance as CharacterCreationState['appearance']) } : {},
    visualDescription: typeof persisted.visualDescription === 'string' ? persisted.visualDescription : initial.visualDescription,
    portrait: {
      ...initial.portrait,
      ...((persisted.portrait && typeof persisted.portrait === 'object') ? (persisted.portrait as Partial<CharacterCreationState['portrait']>) : {}),
    },
  };

  // Don’t resume in-flight portrait requests after reload.
  if (merged.portrait.status === 'requesting' || merged.portrait.status === 'polling') {
    merged.portrait = {
      ...merged.portrait,
      status: 'idle',
      error: null,
      requestedForName: null,
    };
  }

  if (merged.portrait.url !== null && typeof merged.portrait.url !== 'string') merged.portrait.url = null;
  if (merged.portrait.error !== null && typeof merged.portrait.error !== 'string') merged.portrait.error = null;
  if (merged.portrait.requestedForName !== null && typeof merged.portrait.requestedForName !== 'string') {
    merged.portrait.requestedForName = null;
  }

  return merged;
}

const CharacterCreator: React.FC<CharacterCreatorProps> = ({
  onCharacterCreate,
  onExitToMainMenu,
  dispatch: appDispatch,
  draftStorageKey = STORAGE_KEY,
  onDraftChange,
  previewHeaderActions,
}) => {
  // Start to load the opening-scene model while the player builds a character
  // (2026-11-04), so the opening does not wait for a cold load from disk. Only
  // the real game creator does this: Design Preview passes its own draft key.
  useEffect(() => {
    if (draftStorageKey === STORAGE_KEY) prewarmOpeningModel();
  }, [draftStorageKey]);

  // Load only the draft owned by this creator surface. Design Preview supplies
  // its own key so experimenting there cannot overwrite a player's live draft.
  const [state, dispatch] = useReducer(characterCreatorReducer, initialCharacterCreatorState, (initial) => {
    try {
      const persisted = SafeStorage.getItem(draftStorageKey);
      return persisted ? rehydrateCharacterCreatorState(initial, JSON.parse(persisted)) : initial;
    } catch (e) {
      console.warn('Failed to load character creation state', e);
      return initial;
    }
  });

  // Persist every choice and mirror it to an embedding design tool. The
  // production game supplies no observer, so its runtime behavior is unchanged.
  React.useEffect(() => {
    SafeStorage.trySetItem(draftStorageKey, JSON.stringify(state));
    onDraftChange?.(state);
  }, [draftStorageKey, onDraftChange, state]);

  const allSpells = useContext(SpellContext);
  // The creator runs inside GameProvider in the app, and without one in tests.
  // getRulesEdition is the single place the 2024 default is decided.
  const rulesEdition = getRulesEdition(useOptionalGameState()?.state);
  const [showSidebar, setShowSidebar] = useState(true);
  const portraitJobRef = React.useRef<{ token: number; cancelled: boolean }>({ token: 0, cancelled: false });

  const { assembleAndSubmitCharacter, generatePreviewCharacter } = useCharacterAssembly({
    onCharacterCreate
  });

  const { selectedRace, selectedClass, finalAbilityScores } = state;

  const handleCancelPortrait = useCallback(() => {
    // WHAT CHANGED: Explicitly cancel the current portrait job in the ref.
    // WHY IT CHANGED: To improve the 'Portrait Generation' lifecycle. 
    // Using a ref-based job token (portraitJobRef) allows the component 
    // to ignore async responses from cancelled or outdated requests, 
    // preventing the "ghost portrait" bug where a late image suddenly 
    // appears after the user has already cleared it.
    portraitJobRef.current.cancelled = true;
    dispatch({ type: 'PORTRAIT_REQUEST_CANCEL' });
  }, [dispatch]);

  const handleClearPortrait = useCallback(() => {
    portraitJobRef.current.cancelled = true;
    dispatch({ type: 'CLEAR_PORTRAIT' });
  }, [dispatch]);

  const handleGeneratePortrait = useCallback(async () => {
    if (!ENV.VITE_ENABLE_PORTRAITS) return;
    if (!selectedRace || !selectedClass) {
      dispatch({ type: 'PORTRAIT_REQUEST_ERROR', payload: { error: 'Select a race and class first.' } });
      return;
    }

    if (isPortraitInFlight(state)) return;

    const requestedForName = (state.characterName || '').trim() || null;

    const descriptionSource = (state.visualDescription || '').trim() || buildFallbackVisualDescription(state);
    const description = sanitizeAIPromptText(descriptionSource, 500);

    // Start a new job token so late responses from older jobs can be ignored.
    const token = portraitJobRef.current.token + 1;
    portraitJobRef.current = { token, cancelled: false };

    dispatch({ type: 'PORTRAIT_REQUEST_START', payload: { requestedForName } });

    try {
      const url = await generatePortraitUrl({
        description,
        race: selectedRace.name,
        className: selectedClass.name,
      });

      if (portraitJobRef.current.token !== token || portraitJobRef.current.cancelled) {
        dispatch({ type: 'PORTRAIT_REQUEST_CANCEL' });
        return;
      }

      dispatch({ type: 'PORTRAIT_REQUEST_SUCCESS', payload: { url } });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to generate portrait.';
      dispatch({ type: 'PORTRAIT_REQUEST_ERROR', payload: { error: message } });
    }
  }, [
    dispatch,
    selectedRace,
    selectedClass,
    state,
  ]);

  // Cancel portrait generation if the user navigates away from the review step.
  React.useEffect(() => {
    const inFlight = state.portrait.status === 'requesting' || state.portrait.status === 'polling';
    if (state.step !== CreationStep.NameAndReview && inFlight) {
      portraitJobRef.current.cancelled = true;
      dispatch({ type: 'PORTRAIT_REQUEST_CANCEL' });
    }
  }, [dispatch, state.step, state.portrait.status]);

  // Ensure we don't keep polling if this component unmounts.
  React.useEffect(() => {
    return () => {
      portraitJobRef.current.cancelled = true;
    };
  }, []);

  const featOptions = useMemo(() => {
    const abilityScores = finalAbilityScores || state.baseAbilityScores || {
      Strength: 0, Dexterity: 0, Constitution: 0, Intelligence: 0, Wisdom: 0, Charisma: 0,
    };

    // Exclude feats that require a level higher than 1 — character creation is always level 1
    // and showing permanently-unavailable feats adds noise without value.
    return FEATS_DATA
      .filter(feat => !feat.prerequisites?.minLevel || feat.prerequisites.minLevel <= 1)
      .map((feat) => {
        const eligibility = evaluateFeatPrerequisites(feat, {
          level: 1,
          abilityScores,
          raceId: selectedRace?.id,
          classId: selectedClass?.id,
          knownFeats: [],
          hasFightingStyle: !!(selectedClass?.fightingStyles && selectedClass.fightingStyles.length > 0),
          hasSpellcasting: !!selectedClass?.spellcasting,
        });

        return { ...feat, isEligible: eligibility.isEligible, unmet: eligibility.unmet };
      });
  }, [finalAbilityScores, selectedRace, selectedClass, state.baseAbilityScores]);

  const hasEligibleFeats = useMemo(() => featOptions.some(option => option.isEligible), [featOptions]);

  // A character gets two feats (origin + racial), and 5e forbids taking the same feat
  // twice. Each slot must therefore exclude the feat already chosen in the OTHER slot,
  // otherwise both slots could pick the same feat and assemble an invalid character.
  const featOptionsExcluding = useCallback(
    (excludeFeatId: string | null | undefined) =>
      !excludeFeatId
        ? featOptions
        : featOptions.map(option =>
            option.id === excludeFeatId
              ? { ...option, isEligible: false, unmet: [...option.unmet, 'Already taken as your other feat'] }
              : option
          ),
    [featOptions]
  );

  // Handlers (kept same as before)
  const handleRaceSelect = useCallback((raceId: string, choices?: RacialChoiceData) => {
    dispatch({ type: 'SELECT_RACE', payload: RACES_DATA[raceId] });

    if (choices?.spellAbility) {
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId, patch: { spellAbility: choices.spellAbility } } });
    }

    if (choices?.keenSensesSkillId) {
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId: 'elf', patch: { skillIds: [choices.keenSensesSkillId] } } });
    }

    if (choices?.centaurNaturalAffinitySkillId) {
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId: 'centaur', patch: { skillIds: [choices.centaurNaturalAffinitySkillId] } } });
    }

    if (choices?.changelingInstinctSkillIds) {
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId: 'changeling', patch: { skillIds: choices.changelingInstinctSkillIds } } });
    }

    if (choices?.changelingSize) {
      // Size is a real Changeling creation decision, not presentation-only
      // state. Preserve it with the other racial selections so Back, reload,
      // review, and future size-aware mechanics all receive the same choice.
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId: 'changeling', patch: { size: choices.changelingSize } } });
    }

    if (choices?.genericSkillChoices) {
      // Handle the generic skill choices for Kender, Kenku, Warforged, Half-Elf, etc.
      // We apply it to the specific raceId that was selected.
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId, patch: { skillIds: choices.genericSkillChoices } } });
    }

    if (choices?.genericToolChoices) {
      // Handle the generic tool choices for Autognome, Dwarves, Warforged, etc.
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId, patch: { toolIds: choices.genericToolChoices } } });
    }

    if (choices?.genericCantripChoices) {
      // Handle the generic cantrip choices for Astral Elf, High Elf, High Half-Elf, etc.
      dispatch({ type: 'SET_RACIAL_SELECTION', payload: { raceId, patch: { selectedSpellIds: choices.genericCantripChoices } } });
    }
  }, [dispatch]);

  const handleClassSelect = useCallback((classId: string) => dispatch({ type: 'SELECT_CLASS', payload: CLASSES_DATA[classId] }), [dispatch]);
  const handleAbilityScoresSet = useCallback((scores: AbilityScores) => dispatch({ type: 'SET_ABILITY_SCORES', payload: { baseScores: scores } }), [dispatch]);
  const handleHumanSkillSelect = useCallback((skillId: string) => dispatch({ type: 'SELECT_HUMAN_SKILL', payload: skillId }), [dispatch]);
  const handleSkillsSelect = useCallback((skills: Skill[]) => dispatch({ type: 'SELECT_SKILLS', payload: skills }), [dispatch]);
  const handleFighterFeaturesSelect = useCallback((style: FightingStyle) => dispatch({ type: 'SELECT_FIGHTER_FEATURES', payload: style }), [dispatch]);
  const handleClericFeaturesSelect = useCallback((order: 'Protector' | 'Thaumaturge', cantrips: Spell[], spellsL1: Spell[], domainId?: string) => dispatch({ type: 'SELECT_CLERIC_FEATURES', payload: { order, cantrips, spellsL1, domainId } }), [dispatch]);
  const handleDruidFeaturesSelect = useCallback((order: 'Magician' | 'Warden', cantrips: Spell[], spellsL1: Spell[], circleId?: string) => dispatch({ type: 'SELECT_DRUID_FEATURES', payload: { order, cantrips, spellsL1, circleId } }), [dispatch]);
  const handleWizardFeaturesSelect = useCallback((cantripsSpells: Spell[], spellsL1Spells: Spell[], traditionId?: string) => dispatch({ type: 'SELECT_WIZARD_FEATURES', payload: { cantrips: cantripsSpells, spellsL1: spellsL1Spells, traditionId } }), [dispatch]);
  const handleSorcererFeaturesSelect = useCallback((cantrips: Spell[], spellsL1: Spell[], originId?: string) => dispatch({ type: 'SELECT_SORCERER_FEATURES', payload: { cantrips, spellsL1, originId } }), [dispatch]);
  const handleRangerFeaturesSelect = useCallback((spellsL1: Spell[]) => dispatch({ type: 'SELECT_RANGER_FEATURES', payload: { spellsL1 } }), [dispatch]);
  const handlePaladinFeaturesSelect = useCallback((spellsL1: Spell[]) => dispatch({ type: 'SELECT_PALADIN_FEATURES', payload: { spellsL1 } }), [dispatch]);
  const handleArtificerFeaturesSelect = useCallback((cantripsSpells: Spell[], spellsL1Spells: Spell[]) => dispatch({ type: 'SELECT_ARTIFICER_FEATURES', payload: { cantrips: cantripsSpells, spellsL1: spellsL1Spells } }), [dispatch]);
  const handleBardFeaturesSelect = useCallback((cantripsSpells: Spell[], spellsL1Spells: Spell[]) => dispatch({ type: 'SELECT_BARD_FEATURES', payload: { cantrips: cantripsSpells, spellsL1: spellsL1Spells } }), [dispatch]);
  const handleWarlockFeaturesSelect = useCallback((cantripsSpells: Spell[], spellsL1Spells: Spell[], patronId?: string) => dispatch({ type: 'SELECT_WARLOCK_FEATURES', payload: { cantrips: cantripsSpells, spellsL1: spellsL1Spells, patronId } }), [dispatch]);
  const handleWeaponMasteriesSelect = useCallback((weaponIds: string[]) => dispatch({ type: 'SELECT_WEAPON_MASTERIES', payload: weaponIds }), [dispatch]);
  const handleBackgroundFeatSelect = useCallback((featId: string) => dispatch({ type: 'SELECT_BACKGROUND_FEAT', payload: featId }), [dispatch]);
  const handleRacialFeatSelect = useCallback((featId: string) => dispatch({ type: 'SELECT_RACIAL_FEAT', payload: featId }), [dispatch]);

  const handleFeatConfirm = useCallback(() => {
    dispatch({ type: 'CONFIRM_FEAT_STEP' });
  }, [dispatch]);

  const handleVisualsChange = useCallback((visuals: Partial<CharacterVisualConfig>) => dispatch({ type: 'SELECT_VISUALS', payload: visuals }), [dispatch]);
  const handleAppearanceChange = useCallback((look: Partial<EntityAppearance>) => dispatch({ type: 'SET_APPEARANCE', payload: look }), [dispatch]);
  const handleNameAndReviewSubmit = useCallback((name: string) => {
    dispatch({ type: 'SET_CHARACTER_NAME', payload: name });
    const submitted = assembleAndSubmitCharacter(state, name);
    if (submitted) {
      // Only discard the saved draft once the character has actually been
      // handed off to the game. If assembly failed, keep the draft so the
      // player doesn't lose their in-progress work.
      SafeStorage.removeItem(STORAGE_KEY);
    } else {
      window.alert('Something went wrong finalizing your character. Your progress has been kept — please review your selections and try again.');
    }
  }, [state, assembleAndSubmitCharacter, dispatch]);

  const handleAgeChange = useCallback((age: number) => {
    const sanitizedAge = Math.max(1, Math.min(999, age || 0));
    dispatch({ type: 'SET_CHARACTER_AGE', payload: sanitizedAge });
  }, [dispatch]);

  const goBack = useCallback(() => dispatch({ type: 'GO_BACK' }), [dispatch]);
  const handleNavigateToStep = useCallback((step: CreationStep) => dispatch({ type: 'NAVIGATE_TO_STEP', payload: step }), [dispatch]);
  const handleStartOver = useCallback(() => {
    SafeStorage.removeItem(STORAGE_KEY);
    dispatch({ type: 'RESET_CREATOR' });
  }, [dispatch]);

  const handleAutoFillRandom = useCallback(() => {
    if (!allSpells) return;

    // This button deliberately dispatches the creator's normal reducer actions
    // instead of building a finished character object. The first action is a
    // full reset, so re-clicking produces a fresh legal draft over any dirty
    // in-progress state.
    // The edition decides whether the plan has to pick a subclass at level 1
    // (2014 cleric / sorcerer / warlock) or leave it for the level-3 milestone.
    // No `rng` is passed: the engine seeds its own SeededRandom from the clock,
    // so the plan varies per click and stays replayable from a seed.
    const plan = randomizeCreation({
      allSpells,
      rulesEdition,
    });

    for (const action of plan.actions) {
      dispatch(action);
    }
  }, [allSpells, dispatch, rulesEdition]);

  /**
   * Shown when a step is navigated to via the sidebar but prerequisites aren't yet met.
   * 
   * WHAT CHANGED: Added StepLockedPlaceholder.
   * WHY IT CHANGED: Previously, the component would try to "auto-correct" 
   * navigation by dispatching a state change during the render phase if 
   * prerequisites weren't met. This is a React anti-pattern that caused 
   * unstable render cycles. Moving to a placeholder ensures a stable 
   * render while clearly communicating to the user WHY they can't access 
   * a specific step yet.
   */
  const StepLockedPlaceholder = ({ message, onContinue }: { message: string; onContinue?: () => void }) => (
    <div className="flex h-full items-center justify-center p-8">
      <div className="text-center text-gray-500 max-w-xs">
        <p className="text-sm leading-relaxed">{message}</p>
        {onContinue && (
          <button
            onClick={onContinue}
            className="mt-4 px-4 py-1.5 bg-sky-700 hover:bg-sky-600 text-white text-sm rounded transition-colors"
          >
            Continue
          </button>
        )}
      </div>
    </div>
  );

  // Pick the shared prerequisite wording in the same order the old inline
  // checks used it, preserving the player's visible guidance for blocked steps.
  const getPrerequisiteLockMessage = ({
    requiresRace,
    requiresClass,
    requiresAbilityScores,
  }: {
    requiresRace?: boolean;
    requiresClass?: boolean;
    requiresAbilityScores?: boolean;
  }) => {
    if (requiresRace && !selectedRace) return getLockedStepMessage('selectRaceFirst');
    if (requiresClass && !selectedClass) return getLockedStepMessage('selectClassFirst');
    if (requiresAbilityScores && !finalAbilityScores) return getLockedStepMessage('assignAbilityScoresFirst');
    return getLockedStepMessage('missingReviewData');
  };

  const renderStep = (): React.ReactElement | null => {
    if (!allSpells) {
      return <LoadingSpinner message="Loading spell data..." />;
    }
    switch (state.step) {
      case CreationStep.Race:
        return (
          <RaceSelection
            // Use filtered race list (excludes forced-choice base helpers like elf/tiefling/goliath/eladrin).
            races={ACTIVE_RACES}
            onRaceSelect={handleRaceSelect}
            selectedRaceId={state.selectedRace?.id ?? null}
            racialSelections={state.racialSelections}
            onBack={onExitToMainMenu}
          />
        );
      case CreationStep.AgeSelection:
        if (!selectedRace) return <StepLockedPlaceholder message={getLockedStepMessage('selectRaceFirst')} />;
        return <AgeSelection selectedRace={selectedRace} currentAge={state.characterAge} onAgeChange={handleAgeChange} onNext={() => dispatch({ type: 'SET_STEP', payload: CreationStep.BackgroundSelection })} onBack={goBack} />;
      case CreationStep.BackgroundSelection:
        if (!selectedRace) return <StepLockedPlaceholder message={getLockedStepMessage('selectRaceFirst')} />;
        return <BackgroundSelection selectedRace={selectedRace} characterAge={state.characterAge} currentBackground={state.selectedBackground} onBackgroundChange={(backgroundId) => dispatch({ type: 'SELECT_BACKGROUND', payload: backgroundId })} onNext={() => dispatch({ type: 'SET_STEP', payload: CreationStep.Visuals })} onBack={goBack} />;
      case CreationStep.Visuals:
        return <VisualsSelection visuals={state.visuals} onVisualsChange={handleVisualsChange} appearance={state.appearance} onAppearanceChange={handleAppearanceChange} selectedRace={state.selectedRace} selectedClass={state.selectedClass} onNext={() => dispatch({ type: 'SET_STEP', payload: CreationStep.Class })} onBack={goBack} />;
      case CreationStep.Class:
        return (
          <ClassSelection
            classes={Object.values(CLASSES_DATA)}
            onClassSelect={handleClassSelect}
            onBack={goBack}
            selectedRace={state.selectedRace}
            appearance={state.appearance}
            visuals={state.visuals}
            onVisualsChange={handleVisualsChange}
            onAppearanceChange={handleAppearanceChange}
          />
        );
      case CreationStep.AbilityScores:
        if (!selectedRace || !selectedClass) return <StepLockedPlaceholder message={getPrerequisiteLockMessage({ requiresRace: true, requiresClass: true })} />;
        return <AbilityScoreAllocation race={selectedRace} selectedClass={selectedClass} onAbilityScoresSet={handleAbilityScoresSet} onBack={goBack} />;
      case CreationStep.HumanSkillChoice:
        if (!finalAbilityScores) return <StepLockedPlaceholder message={getLockedStepMessage('assignAbilityScoresFirst')} />;
        return <HumanSkillSelection abilityScores={finalAbilityScores} onSkillSelect={handleHumanSkillSelect} onBack={goBack} />;
      case CreationStep.Skills:
        if (!selectedClass || !finalAbilityScores || !selectedRace) return <StepLockedPlaceholder message={getPrerequisiteLockMessage({ requiresRace: true, requiresClass: true, requiresAbilityScores: true })} />;
        return (
          <SkillSelection
            charClass={selectedClass}
            abilityScores={finalAbilityScores}
            race={selectedRace}
            racialSelections={state.racialSelections}
            selectedBackground={state.selectedBackground || undefined}
            onSkillsSelect={handleSkillsSelect}
            onBack={goBack}
          />
        );
      case CreationStep.ClassFeatures:
        if (!selectedClass || !finalAbilityScores) return <StepLockedPlaceholder message={getPrerequisiteLockMessage({ requiresClass: true, requiresAbilityScores: true })} />;
        if (selectedClass.id === 'fighter' && selectedClass.fightingStyles) { return <FighterFeatureSelection styles={selectedClass.fightingStyles} onStyleSelect={handleFighterFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'cleric' && selectedClass.divineOrders && selectedClass.spellcasting) { return <ClericFeatureSelection divineOrders={selectedClass.divineOrders} divineDomains={subclassesForClass('cleric').map(({ id, name, description }) => ({ id, name, description }))} rulesEdition={rulesEdition} spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} onClericFeaturesSelect={handleClericFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'druid' && selectedClass.primalOrders && selectedClass.spellcasting) { return <DruidFeatureSelection primalOrders={selectedClass.primalOrders} circles={subclassesForClass('druid').map(({ id, name, description }) => ({ id, name, description }))} rulesEdition={rulesEdition} spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} onDruidFeaturesSelect={handleDruidFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'wizard' && selectedClass.spellcasting) { return <WizardFeatureSelection spellcastingInfo={selectedClass.spellcasting} traditions={subclassesForClass('wizard').map(({ id, name, description }) => ({ id, name, description }))} rulesEdition={rulesEdition} allSpells={allSpells} onWizardFeaturesSelect={handleWizardFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'sorcerer' && selectedClass.spellcasting) { return <SorcererFeatureSelection spellcastingInfo={selectedClass.spellcasting} origins={subclassesForClass('sorcerer').map(({ id, name, description }) => ({ id, name, description }))} rulesEdition={rulesEdition} allSpells={allSpells} onSorcererFeaturesSelect={handleSorcererFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'bard' && selectedClass.spellcasting) { return <BardFeatureSelection spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} onBardFeaturesSelect={handleBardFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'warlock' && selectedClass.spellcasting) { return <WarlockFeatureSelection spellcastingInfo={selectedClass.spellcasting} patrons={selectedClass.warlockPatrons ?? []} rulesEdition={rulesEdition} allSpells={allSpells} onWarlockFeaturesSelect={handleWarlockFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'ranger' && selectedClass.spellcasting) { return <RangerFeatureSelection spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} onRangerFeaturesSelect={handleRangerFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'paladin' && selectedClass.spellcasting) { return <PaladinFeatureSelection spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} onPaladinFeaturesSelect={handlePaladinFeaturesSelect} onBack={goBack} />; }
        if (selectedClass.id === 'artificer' && selectedClass.spellcasting) { return <ArtificerFeatureSelection spellcastingInfo={selectedClass.spellcasting} allSpells={allSpells} abilityScores={finalAbilityScores} onArtificerFeaturesSelect={handleArtificerFeaturesSelect} onBack={goBack} />; }
        // This class has no feature sub-screen — offer a continue button to advance.
        return (
          <StepLockedPlaceholder
            message={getLockedStepMessage('noAdditionalClassFeatures')}
            onContinue={() => {
              if ((selectedClass.weaponMasterySlots ?? 0) > 0) {
                dispatch({ type: 'SET_STEP', payload: CreationStep.WeaponMastery });
              } else {
                const { step, skipped } = getFeatStepOrReview(state);
                dispatch({ type: 'SET_STEP', payload: step });
                if (skipped) dispatch({ type: 'CONFIRM_FEAT_STEP' });
              }
            }}
          />
        );
      case CreationStep.WeaponMastery:
        if (!selectedClass) return <StepLockedPlaceholder message={getLockedStepMessage('selectClassFirst')} />;
        return <WeaponMasterySelection charClass={selectedClass} onMasteriesSelect={handleWeaponMasteriesSelect} onBack={goBack} />;
      case CreationStep.BackgroundFeatSelection: {
        const previewForFeat = generatePreviewCharacter(state, state.characterName);
        const knownSkills = previewForFeat?.skills.map(s => s.id) || [];
        const knownSpells = [
          ...(previewForFeat?.spellbook?.cantrips ?? []),
          ...(previewForFeat?.spellbook?.knownSpells ?? []),
        ];
        const backgroundName = state.selectedBackground
          ? state.selectedBackground.replace(/[_-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase())
          : null;
        return (
          <FeatSelection
            title={backgroundName ? `Origin Feat — ${backgroundName}` : 'Origin Feat'}
            availableFeats={featOptionsExcluding(state.racialFeatId)}
            selectedFeatId={state.backgroundFeatId || undefined}
            featChoices={state.featChoices}
            onSelectFeat={handleBackgroundFeatSelect}
            onSetFeatChoice={(featId, choiceType, value) => { dispatch({ type: 'SET_FEAT_CHOICE', payload: { featId, choiceType, value } }); }}
            onConfirm={handleFeatConfirm}
            onBack={goBack}
            hasEligibleFeats={hasEligibleFeats}
            dispatch={appDispatch}
            knownSkillIds={knownSkills}
            knownSpellIds={knownSpells}
            allowSkip={false}
          />
        );
      }
      case CreationStep.RacialFeatSelection: {
        const previewForFeat = generatePreviewCharacter(state, state.characterName);
        const knownSkills = previewForFeat?.skills.map(s => s.id) || [];
        const knownSpells = [
          ...(previewForFeat?.spellbook?.cantrips ?? []),
          ...(previewForFeat?.spellbook?.knownSpells ?? []),
        ];
        return (
          <FeatSelection
            title={state.selectedRace ? `Racial Feat — ${state.selectedRace.name}` : 'Racial Feat'}
            availableFeats={featOptionsExcluding(state.backgroundFeatId)}
            selectedFeatId={state.racialFeatId || undefined}
            featChoices={state.featChoices}
            onSelectFeat={handleRacialFeatSelect}
            onSetFeatChoice={(featId, choiceType, value) => { dispatch({ type: 'SET_FEAT_CHOICE', payload: { featId, choiceType, value } }); }}
            onConfirm={handleFeatConfirm}
            onBack={goBack}
            hasEligibleFeats={hasEligibleFeats}
            dispatch={appDispatch}
            knownSkillIds={knownSkills}
            knownSpellIds={knownSpells}
            allowSkip={false}
          />
        );
      }
      case CreationStep.NameAndReview: {
        const characterToPreview: PlayerCharacter | null = generatePreviewCharacter(state, state.characterName);
        if (!characterToPreview) {
          console.error("Missing critical data for review step.", state);
          return (
            <StepLockedPlaceholder
              message={getLockedStepMessage('missingReviewData')}
              onContinue={() => dispatch({ type: 'SET_STEP', payload: CreationStep.Race })}
            />
          );
        }
        return (
          <NameAndReview
            characterPreview={characterToPreview}
            onConfirm={handleNameAndReviewSubmit}
            initialName={state.characterName}
            onNameDraftChange={(nextName) => dispatch({ type: 'SET_CHARACTER_NAME', payload: nextName })}
            visualDescription={state.visualDescription}
            onVisualDescriptionChange={(nextDescription) => dispatch({ type: 'SET_VISUAL_DESCRIPTION', payload: nextDescription })}
            portraitsEnabled={ENV.VITE_ENABLE_PORTRAITS}
            portrait={state.portrait}
            onGeneratePortrait={handleGeneratePortrait}
            onCancelPortrait={handleCancelPortrait}
            onClearPortrait={handleClearPortrait}
            onBack={goBack}
            featStepSkipped={state.featStepSkipped}
          />
        );
      }
      default:
        return <p>Unknown character creation step.</p>;
    }
  };

  return (
    <WindowFrame
      title="Create Your Adventurer"
      onClose={onExitToMainMenu}
      storageKey={WINDOW_KEYS.CHARACTER_CREATOR}
      headerActions={
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleAutoFillRandom}
            disabled={!allSpells}
            title={allSpells ? 'Auto-fill the creator with legal random choices' : 'Loading spell data — available in a moment…'}
            className="min-h-11 border border-amber-500/40 bg-amber-900/20 text-amber-200 hover:bg-amber-800/30 hover:text-amber-100"
          >
            Auto-Fill (Random)
          </Button>
          {/* Only tool surfaces such as Design Preview provide this slot. It
              stays absent in normal gameplay, preserving the production UI. */}
          {previewHeaderActions}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowSidebar(!showSidebar)}
            title={showSidebar ? 'Hide Sidebar' : 'Show Sidebar'}
            className="min-h-11 min-w-11"
          >
            {showSidebar ? '◧' : '☐'}
          </Button>
        </div>
      }
    >
      <div
        data-testid="character-creator-layout"
        className="flex h-full min-h-0 flex-col overflow-y-auto bg-gray-900 text-gray-200 sm:flex-row sm:overflow-hidden"
      >
        {/* Sidebar */}
        {showSidebar && (
          <CreationSidebar
            currentStep={state.step}
            state={state}
            onNavigateToStep={handleNavigateToStep}
            onStartOver={handleStartOver}
          />
        )}

        {/* Main content area */}
        <div className="flex min-h-[34rem] shrink-0 flex-col bg-gray-800 sm:min-h-0 sm:flex-1 sm:shrink min-w-0">
          {/* Mobile stacks the progress rail above the active step, so this
              wrapper must let the step extend into the creator's scroll area.
              Desktop keeps the fixed-height wizard pane with internal scrollers. */}
          <div className="relative flex-grow overflow-visible sm:overflow-hidden">
            <AnimatePresence mode="wait">
              <motion.div
                key={state.step}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5 }}
                transition={{ duration: 0.2 }}
                className="min-h-full sm:h-full"
              >
                {renderStep()}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </WindowFrame>
  );
};

export default CharacterCreator;
