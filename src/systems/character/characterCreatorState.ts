// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: components/CharacterCreator/state/characterCreatorState.ts, systems/character/characterAssembly.ts, systems/party/authoredCompanionCapabilities.ts
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// Moved from components/CharacterCreator/state/characterCreatorState.ts on 2026-11-02 (GG-587): systems/ code
// may not import components/ (lint rule C11). The old path re-exports it.

/**
 * ARCHITECTURAL CONTEXT:
 * This file manages the complex state machine for the 'Character Creator'. 
 * It uses a Reducer pattern (characterCreatorReducer) to handle step-by-step 
 * navigation and data accumulation.
 */

import {
  Race,
  Class as CharClass,
  AbilityScores,
  Skill,
  Spell,
  FightingStyle,
  AbilityScoreName,
  RacialSelectionData,
} from '../../types';
import { CharacterVisualConfig } from '../../services/CharacterAssetService';
import type { EntityAppearance } from '../entities3d/types';
import { FEATS_DATA } from '../../data/feats/featsData';
import { BACKGROUNDS } from '../../data/backgrounds';
import { calculateFixedRacialBonuses } from '../../utils/character';
import { getRacialSpellCastingAbilityChoiceForRace } from '../../data/races';

// --- Enums and Types ---
export enum CreationStep {
  Race,
  AgeSelection,
  BackgroundSelection,
  BackgroundFeatSelection,
  Visuals,
  Class,
  AbilityScores,
  HumanSkillChoice,
  Skills,
  ClassFeatures,
  WeaponMastery,
  RacialFeatSelection,
  FeatSelection = RacialFeatSelection,
  NameAndReview,
}

export type FeatChoiceValue = AbilityScoreName | string | string[] | undefined;

export type FeatChoiceState = {
  selectedAbilityScore?: AbilityScoreName;
  selectedSpells?: string[];
  selectedCantrips?: string[];
  selectedLeveledSpells?: string[];
  selectedSpellSource?: string;
  selectedSkills?: string[];
  selectedWeapons?: string[];
  selectedTools?: string[];
  selectedDamageType?: string;
  [key: string]: FeatChoiceValue;
};

export type PortraitGenerationStatus = 'idle' | 'requesting' | 'polling' | 'ready' | 'error';

export interface CharacterCreationState {
  step: CreationStep;
  selectedRace: Race | null;
  racialSpellChoiceContext: {
    raceName: string;
    traitName: string;
    traitDescription: string;
  } | null;
  racialSelections: Record<string, RacialSelectionData>;
  selectedClass: CharClass | null;
  baseAbilityScores: AbilityScores | null;
  finalAbilityScores: AbilityScores | null;
  selectedSkills: Skill[];
  selectedFightingStyle: FightingStyle | null;
  selectedDivineOrder: 'Protector' | 'Thaumaturge' | null;
  selectedDruidOrder: 'Magician' | 'Warden' | null;
  selectedWarlockPatron: string | null;
  /**
   * The subclass picked during creation, which only happens when the campaign's
   * rules edition puts that choice at level 1 (agora-f821.56/.57: cleric Divine
   * Domain and sorcerer Sorcerous Origin under the 2014 PHB). Under the 2024 PHB
   * it stays null and the level-up flow asks at level 3.
   */
  selectedSubclassId: string | null;
  selectedCantrips: Spell[];
  selectedSpellsL1: Spell[];
  selectedWeaponMasteries: string[] | null;
  backgroundFeatId: string | null;
  racialFeatId: string | null;
  featChoices?: Record<string, FeatChoiceState>;
  characterName: string;
  characterAge: number;
  selectedBackground: string | null;
  featStepSkipped?: boolean;
  visuals: CharacterVisualConfig;
  /** The chosen 3D look (race appearance customizer, 2026-11-05). Starts
   * empty; the Appearance step fills every field the race offers, so the
   * preview and the in-game body agree. Reset with the other choices when
   * the race changes (a swatch from one species is wrong for another). */
  appearance: EntityAppearance;
  visualDescription: string;
  portrait: {
    status: PortraitGenerationStatus;
    url: string | null;
    error: string | null;
    requestedForName: string | null;
  };
}

export type ClassFeatureFinalSelectionAction =
  | { type: 'SELECT_FIGHTER_FEATURES'; payload: FightingStyle }
  | { type: 'SELECT_CLERIC_FEATURES'; payload: { order: 'Protector' | 'Thaumaturge', cantrips: Spell[]; spellsL1: Spell[]; domainId?: string } }
  | { type: 'SELECT_WIZARD_FEATURES'; payload: { cantrips: Spell[]; spellsL1: Spell[]; traditionId?: string } }
  | { type: 'SELECT_ARTIFICER_FEATURES'; payload: { cantrips: Spell[]; spellsL1: Spell[] } }
  | { type: 'SELECT_SORCERER_FEATURES'; payload: { cantrips: Spell[]; spellsL1: Spell[]; originId?: string } }
  | { type: 'SELECT_RANGER_FEATURES'; payload: { spellsL1: Spell[] } }
  | { type: 'SELECT_PALADIN_FEATURES'; payload: { spellsL1: Spell[] } }
  | { type: 'SELECT_BARD_FEATURES'; payload: { cantrips: Spell[]; spellsL1: Spell[] } }
  | { type: 'SELECT_DRUID_FEATURES'; payload: { order: 'Magician' | 'Warden', cantrips: Spell[]; spellsL1: Spell[]; circleId?: string } }
  | { type: 'SELECT_WARLOCK_FEATURES'; payload: { cantrips: Spell[]; spellsL1: Spell[]; patronId?: string } };

export type CharacterCreatorAction =
  | { type: 'SET_STEP'; payload: CreationStep }
  | { type: 'SELECT_RACE'; payload: Race }
  | { type: 'SET_RACIAL_SELECTION'; payload: { raceId: string; patch: Partial<RacialSelectionData> } }
  | { type: 'SELECT_VISUALS'; payload: Partial<CharacterVisualConfig> }
  | { type: 'SET_APPEARANCE'; payload: Partial<EntityAppearance> }
  | { type: 'SELECT_CLASS'; payload: CharClass }
  | { type: 'SET_ABILITY_SCORES'; payload: { baseScores: AbilityScores } }
  | { type: 'SELECT_HUMAN_SKILL'; payload: string }
  | { type: 'SELECT_SKILLS'; payload: Skill[] }
  | ClassFeatureFinalSelectionAction
  | { type: 'SELECT_WEAPON_MASTERIES'; payload: string[] }
  | { type: 'SELECT_BACKGROUND_FEAT'; payload: string }
  | { type: 'SELECT_RACIAL_FEAT'; payload: string }
  | { type: 'SET_FEAT_CHOICE'; payload: { featId: string; choiceType: string; value: FeatChoiceValue } }
  | { type: 'CONFIRM_FEAT_STEP' }
  | { type: 'SET_CHARACTER_NAME'; payload: string }
  | { type: 'SET_VISUAL_DESCRIPTION'; payload: string }
  | { type: 'PORTRAIT_REQUEST_START'; payload: { requestedForName: string | null } }
  | { type: 'PORTRAIT_POLL_START' }
  | { type: 'PORTRAIT_REQUEST_SUCCESS'; payload: { url: string } }
  | { type: 'PORTRAIT_REQUEST_ERROR'; payload: { error: string } }
  | { type: 'PORTRAIT_REQUEST_CANCEL' }
  | { type: 'CLEAR_PORTRAIT' }
  | { type: 'SET_CHARACTER_AGE'; payload: number }
  | { type: 'SELECT_BACKGROUND'; payload: string }
  | { type: 'GO_BACK' }
  | { type: 'NAVIGATE_TO_STEP'; payload: CreationStep }
  | { type: 'RESET_CREATOR' };

// --- Initial State ---
export const initialCharacterCreatorState: CharacterCreationState = {
  step: CreationStep.Race,
  selectedRace: null,
  racialSpellChoiceContext: null,
  racialSelections: {},
  selectedClass: null,
  baseAbilityScores: null,
  finalAbilityScores: null,
  selectedSkills: [],
  selectedFightingStyle: null,
  selectedDivineOrder: null,
  selectedDruidOrder: null,
  selectedWarlockPatron: null,
  selectedSubclassId: null,
  selectedCantrips: [],
  selectedSpellsL1: [],
  selectedWeaponMasteries: null,
  backgroundFeatId: null,
  racialFeatId: null,
  featChoices: {},
  characterName: '',
  characterAge: 25,
  selectedBackground: null,
  featStepSkipped: false,
  visuals: {
    gender: 'Male',
    skinColor: 1,
    hairStyle: 'Hair1',
    hairColor: 'Black',
    clothing: 'Shirt',
  },
  appearance: {},
  visualDescription: '',
  portrait: {
    status: 'idle',
    url: null,
    error: null,
    requestedForName: null,
  },
};

// --- Reducer Helper Functions ---

function determineNextStepAfterRace(_race: Race): CreationStep {
  return CreationStep.AgeSelection;
}

const getResetStateForNewRace = (): Partial<CharacterCreationState> => {
  const { step, selectedRace, characterName, ...resettableFields } = initialCharacterCreatorState;
  return { ...resettableFields, racialSelections: {} };
};

/**
 * True for base humans AND human variants (e.g. Beastborn Human). Human-only
 * steps (Skillful, Racial Feat) must use this rather than `id === 'human'` so
 * variants are routed through the same steps the sidebar already lists for
 * them (see GAPS.md G13).
 */
export const isHumanLineage = (state: CharacterCreationState): boolean => {
  return state.selectedRace?.id === 'human' || state.selectedRace?.baseRace === 'human';
};

const canOfferRacialFeatAtLevelOne = (state: CharacterCreationState): boolean => {
  if (!state.selectedRace || !state.selectedClass || !state.finalAbilityScores) {
    return false;
  }
  return isHumanLineage(state);
};

const canOfferBackgroundFeat = (state: CharacterCreationState): boolean => {
  return !!state.selectedBackground;
};

export const getFeatStepOrReview = (state: CharacterCreationState): { step: CreationStep; skipped: boolean } => {
  if (canOfferBackgroundFeat(state)) {
    return { step: CreationStep.BackgroundFeatSelection, skipped: false };
  }
  if (canOfferRacialFeatAtLevelOne(state)) {
    return { step: CreationStep.RacialFeatSelection, skipped: false };
  }
  return { step: CreationStep.NameAndReview, skipped: true };
};

const getFieldsToResetOnGoBack = (state: CharacterCreationState, exitedStep: CreationStep): Partial<CharacterCreationState> => {
  const resetFields: Partial<CharacterCreationState> = {};
  const pruneRacialSelection = (key: string) => {
    const nextSelections = { ...state.racialSelections };
    delete nextSelections[key];
    resetFields.racialSelections = nextSelections;
  };

  switch (exitedStep) {
    case CreationStep.Class:
      resetFields.selectedClass = null;
      break;
    case CreationStep.AbilityScores:
      resetFields.baseAbilityScores = null;
      resetFields.finalAbilityScores = null;
      break;
    case CreationStep.HumanSkillChoice:
      pruneRacialSelection('human');
      break;
    case CreationStep.Skills:
      resetFields.selectedSkills = [];
      break;
    case CreationStep.ClassFeatures:
      resetFields.selectedFightingStyle = null;
      resetFields.selectedDivineOrder = null;
      resetFields.selectedDruidOrder = null;
      resetFields.selectedWarlockPatron = null;
      resetFields.selectedSubclassId = null;
      resetFields.selectedCantrips = [];
      resetFields.selectedSpellsL1 = [];
      break;
    case CreationStep.WeaponMastery:
      resetFields.selectedWeaponMasteries = null;
      break;
    case CreationStep.BackgroundFeatSelection:
      resetFields.backgroundFeatId = null;
      break;
    case CreationStep.RacialFeatSelection:
      resetFields.racialFeatId = null;
      break;
    case CreationStep.NameAndReview:
      break;
    default: break;
  }
  return resetFields;
};

const getPreviousStepBeforeFeat = (state: CharacterCreationState): CreationStep => {
  if (canOfferRacialFeatAtLevelOne(state)) {
    return CreationStep.RacialFeatSelection;
  }
  if (canOfferBackgroundFeat(state)) {
    return CreationStep.BackgroundFeatSelection;
  }

  return (state.selectedClass?.weaponMasterySlots ?? 0) > 0
    ? CreationStep.WeaponMastery
    : (state.selectedClass?.fightingStyles || state.selectedClass?.spellcasting ? CreationStep.ClassFeatures : CreationStep.Skills);
};

interface StepDefinition {
  previousStep: (state: CharacterCreationState) => CreationStep;
}

const stepDefinitions: Record<CreationStep, StepDefinition> = {
  [CreationStep.Race]: { previousStep: () => CreationStep.Race },
  [CreationStep.AgeSelection]: { previousStep: () => CreationStep.Race },
  [CreationStep.BackgroundSelection]: { previousStep: () => CreationStep.AgeSelection },
  [CreationStep.BackgroundFeatSelection]: { previousStep: () => CreationStep.BackgroundSelection },
  [CreationStep.Visuals]: { previousStep: () => (canOfferBackgroundFeat(initialCharacterCreatorState) ? CreationStep.BackgroundFeatSelection : CreationStep.BackgroundSelection) },
  [CreationStep.Class]: { previousStep: () => CreationStep.Visuals },
  [CreationStep.AbilityScores]: { previousStep: () => CreationStep.Class },
  [CreationStep.HumanSkillChoice]: { previousStep: () => CreationStep.AbilityScores },
  [CreationStep.Skills]: {
    previousStep: (state) => (isHumanLineage(state) ? CreationStep.HumanSkillChoice : CreationStep.AbilityScores)
  },
  [CreationStep.ClassFeatures]: { previousStep: () => CreationStep.Skills },
  [CreationStep.WeaponMastery]: { previousStep: (state) => (state.selectedClass?.fightingStyles || state.selectedClass?.spellcasting ? CreationStep.ClassFeatures : CreationStep.Skills) },
  [CreationStep.RacialFeatSelection]: { 
    previousStep: (state) => {
        if ((state.selectedClass?.weaponMasterySlots ?? 0) > 0) return CreationStep.WeaponMastery;
        if (state.selectedClass?.fightingStyles || state.selectedClass?.spellcasting) return CreationStep.ClassFeatures;
        return CreationStep.Skills;
    }
  },
  [CreationStep.NameAndReview]: {
    previousStep: (state) => {
      if (canOfferRacialFeatAtLevelOne(state)) return CreationStep.RacialFeatSelection;
      if (canOfferBackgroundFeat(state)) return CreationStep.BackgroundFeatSelection;
      
      return (state.selectedClass?.weaponMasterySlots ?? 0) > 0
        ? CreationStep.WeaponMastery
        : (state.selectedClass?.fightingStyles || state.selectedClass?.spellcasting ? CreationStep.ClassFeatures : CreationStep.Skills);
    },
  },
};

function isClassFeatureFinalSelectionAction(action: CharacterCreatorAction): action is ClassFeatureFinalSelectionAction {
  return [
    'SELECT_FIGHTER_FEATURES', 'SELECT_CLERIC_FEATURES', 'SELECT_WIZARD_FEATURES', 'SELECT_ARTIFICER_FEATURES',
    'SELECT_SORCERER_FEATURES', 'SELECT_RANGER_FEATURES', 'SELECT_PALADIN_FEATURES',
    'SELECT_BARD_FEATURES', 'SELECT_DRUID_FEATURES', 'SELECT_WARLOCK_FEATURES'
  ].includes(action.type);
}

function handleClassFeatureFinalSelectionAction(state: CharacterCreationState, action: ClassFeatureFinalSelectionAction): CharacterCreationState {
  const resolveStepAfterFeature = (candidate: CharacterCreationState): { step: CreationStep; featStepSkipped: boolean } => {
    if ((state.selectedClass?.weaponMasterySlots ?? 0) > 0) {
      return { step: CreationStep.WeaponMastery, featStepSkipped: false };
    }
    const { step, skipped } = getFeatStepOrReview(candidate);
    return { step, featStepSkipped: skipped };
  };

  const applyFeaturesAndAdvance = (featureState: Partial<CharacterCreationState>): CharacterCreationState => {
    const nextState = { ...state, ...featureState };
    const { step, featStepSkipped } = resolveStepAfterFeature(nextState);
    return { ...nextState, step, featStepSkipped };
  };

  switch (action.type) {
    case 'SELECT_FIGHTER_FEATURES':
      return applyFeaturesAndAdvance({ selectedFightingStyle: action.payload });
    case 'SELECT_CLERIC_FEATURES':
      // Under the 2014 rules the Divine Domain is picked here at level 1; under
      // 2024 the component sends no domain and the choice waits for level 3.
      return applyFeaturesAndAdvance({
        selectedDivineOrder: action.payload.order,
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
        selectedSubclassId: action.payload.domainId ?? null,
      });
    case 'SELECT_DRUID_FEATURES':
      // Under the 2014 rules the Druid Circle is picked here, in the creator's
      // level 2 step (Remy, Agora 8335; agora-f821.58). Under 2024 the component
      // sends none and the LevelUpModal asks at level 3.
      return applyFeaturesAndAdvance({
        selectedDruidOrder: action.payload.order,
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
        selectedSubclassId: action.payload.circleId ?? null,
      });
    case 'SELECT_WARLOCK_FEATURES':
      // Under the 2014 rules the patron is picked here at level 1; under 2024
      // the component sends no patron and the choice waits for level 3.
      // The patron IS the warlock subclass, so it lands on `selectedSubclassId`
      // — the one field `useCharacterAssembly` reads into `character.subclassId`
      // — exactly like the cleric domain and the sorcerer origin. Without this
      // the LevelUpModal sees an empty `subclassId` and asks again at level 3.
      return applyFeaturesAndAdvance({
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
        selectedWarlockPatron: action.payload.patronId ?? null,
        selectedSubclassId: action.payload.patronId ?? null,
      });
    case 'SELECT_SORCERER_FEATURES':
      // Under the 2014 rules the Sorcerous Origin is picked here at level 1;
      // under 2024 the component sends none and the choice waits for level 3.
      return applyFeaturesAndAdvance({
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
        selectedSubclassId: action.payload.originId ?? null,
      });
    case 'SELECT_WIZARD_FEATURES':
      // Under the 2014 rules the Arcane Tradition is picked here, in the
      // creator's level 2 step (Remy, Agora 8335; agora-f821.59). Under 2024
      // the component sends none and the LevelUpModal asks at level 3.
      return applyFeaturesAndAdvance({
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
        selectedSubclassId: action.payload.traditionId ?? null,
      });
    case 'SELECT_ARTIFICER_FEATURES':
    case 'SELECT_BARD_FEATURES':
      return applyFeaturesAndAdvance({
        selectedCantrips: action.payload.cantrips,
        selectedSpellsL1: action.payload.spellsL1,
      });
    case 'SELECT_RANGER_FEATURES':
    case 'SELECT_PALADIN_FEATURES':
      return applyFeaturesAndAdvance({ selectedSpellsL1: action.payload.spellsL1 });
    default:
      return state;
  }
}

export function characterCreatorReducer(state: CharacterCreationState, action: CharacterCreatorAction): CharacterCreationState {
  if (isClassFeatureFinalSelectionAction(action)) {
    return handleClassFeatureFinalSelectionAction(state, action);
  }

  switch (action.type) {
    case 'SET_STEP':
      return { ...state, step: action.payload };
    case 'SET_RACIAL_SELECTION': {
      const { raceId, patch } = action.payload;
      const prev = state.racialSelections[raceId] ?? {};
      return {
        ...state,
        racialSelections: {
          ...state.racialSelections,
          [raceId]: {
            ...prev,
            ...patch,
          },
        },
      };
    }
    case 'SELECT_RACE': {
      const race = action.payload;
      if (state.selectedRace?.id === race.id) {
        const nextStep = determineNextStepAfterRace(race);
        return { ...state, step: nextStep };
      }

      const nextStep = determineNextStepAfterRace(race);
      const racialSpellChoice = getRacialSpellCastingAbilityChoiceForRace(race.id);
      const spellChoiceContext = racialSpellChoice
        ? {
          raceName: racialSpellChoice.sourceRaceName || race.name,
          traitName: racialSpellChoice.sourceTraitName,
          traitDescription: racialSpellChoice.sourceTraitDescription,
        }
        : null;

      return {
        ...state,
        ...getResetStateForNewRace(),
        selectedRace: race,
        racialSpellChoiceContext: spellChoiceContext,
        step: nextStep,
      };
    }
    case 'SET_CHARACTER_AGE': {
      return { ...state, characterAge: action.payload };
    }
    case 'SELECT_BACKGROUND': {
      const backgroundId = action.payload;
      const background = BACKGROUNDS[backgroundId];
      return { 
        ...state, 
        selectedBackground: backgroundId,
        backgroundFeatId: background?.originFeatId || null
      };
    }
    case 'SELECT_VISUALS': {
      return { ...state, visuals: { ...state.visuals, ...action.payload } };
    }
    case 'SET_APPEARANCE': {
      return { ...state, appearance: { ...state.appearance, ...action.payload } };
    }
    case 'SELECT_CLASS': {
      const newClass = action.payload;
      if (state.selectedClass?.id === newClass.id) {
        return { ...state, step: CreationStep.AbilityScores };
      }

      return {
        ...state,
        selectedClass: newClass,
        selectedSkills: [],
        selectedFightingStyle: null,
        selectedDivineOrder: null,
        selectedDruidOrder: null,
        selectedWarlockPatron: null,
        selectedSubclassId: null,
        selectedCantrips: [],
        selectedSpellsL1: [],
        selectedWeaponMasteries: null,
        racialFeatId: null,
        portrait: { ...initialCharacterCreatorState.portrait },
        step: CreationStep.AbilityScores
      };
    }
    case 'SET_ABILITY_SCORES': {
      const baseScores = action.payload.baseScores;
      const finalScores = state.selectedRace ? calculateFixedRacialBonuses(baseScores, state.selectedRace) : baseScores;
      const nextStep = isHumanLineage(state) ? CreationStep.HumanSkillChoice : CreationStep.Skills;
      return { ...state, baseAbilityScores: baseScores, finalAbilityScores: finalScores, step: nextStep };
    }
    case 'SELECT_HUMAN_SKILL': {
      // Store under the actual race id so human variants (baseRace === 'human')
      // get the pick through the generic racial-skill assembly path.
      const raceKey = state.selectedRace?.id ?? 'human';
      const nextSelections = {
        ...state.racialSelections,
        [raceKey]: { ...(state.racialSelections[raceKey] ?? {}), skillIds: [action.payload] },
      };
      return { ...state, racialSelections: nextSelections, step: CreationStep.Skills };
    }
    case 'SELECT_SKILLS': {
      const nextState = { ...state, selectedSkills: action.payload };
      const hasClassFeatures = !!(state.selectedClass?.fightingStyles || state.selectedClass?.spellcasting);
      if (hasClassFeatures) return { ...nextState, step: CreationStep.ClassFeatures };
      if ((state.selectedClass?.weaponMasterySlots ?? 0) > 0) return { ...nextState, step: CreationStep.WeaponMastery, featStepSkipped: false };
      const { step, skipped } = getFeatStepOrReview(nextState);
      return { ...nextState, step, featStepSkipped: skipped };
    }
    case 'SELECT_WEAPON_MASTERIES': {
      const nextState = { ...state, selectedWeaponMasteries: action.payload };
      const { step, skipped } = getFeatStepOrReview(nextState);
      return { ...nextState, step, featStepSkipped: skipped };
    }
    case 'SELECT_BACKGROUND_FEAT': {
        return { ...state, backgroundFeatId: action.payload || null };
    }
    case 'SELECT_RACIAL_FEAT': {
        return { ...state, racialFeatId: action.payload || null };
    }
    case 'SET_FEAT_CHOICE': {
      const { featId, choiceType, value } = action.payload;
      return {
        ...state,
        featChoices: {
          ...(state.featChoices ?? {}),
          [featId]: {
            ...(state.featChoices?.[featId] ?? {}),
            [choiceType]: value,
          },
        },
      };
    }
    case 'CONFIRM_FEAT_STEP': {
      if (state.step === CreationStep.BackgroundFeatSelection) {
          if (canOfferRacialFeatAtLevelOne(state)) {
              return { ...state, step: CreationStep.RacialFeatSelection };
          }
          return { ...state, step: CreationStep.NameAndReview, featStepSkipped: false };
      }
      return { ...state, step: CreationStep.NameAndReview, featStepSkipped: false };
    }
    case 'SET_CHARACTER_NAME': {
      return { ...state, characterName: action.payload };
    }
    case 'SET_VISUAL_DESCRIPTION': {
      return { ...state, visualDescription: action.payload };
    }
    case 'PORTRAIT_REQUEST_START': {
      return {
        ...state,
        portrait: {
          ...state.portrait,
          status: 'requesting',
          error: null,
          requestedForName: action.payload.requestedForName,
        },
      };
    }
    case 'PORTRAIT_POLL_START': {
      return {
        ...state,
        portrait: {
          ...state.portrait,
          status: 'polling',
          error: null,
        },
      };
    }
    case 'PORTRAIT_REQUEST_SUCCESS': {
      return {
        ...state,
        portrait: {
          ...state.portrait,
          status: 'ready',
          url: action.payload.url,
          error: null,
        },
      };
    }
    case 'PORTRAIT_REQUEST_ERROR': {
      return {
        ...state,
        portrait: {
          ...state.portrait,
          status: 'error',
          error: action.payload.error,
        },
      };
    }
    case 'PORTRAIT_REQUEST_CANCEL': {
      return {
        ...state,
        portrait: {
          ...state.portrait,
          status: 'idle',
          error: null,
          requestedForName: null,
        },
      };
    }
    case 'CLEAR_PORTRAIT': {
      return { ...state, portrait: { ...initialCharacterCreatorState.portrait } };
    }
    case 'GO_BACK': {
      const currentStep = state.step;
      if (currentStep === CreationStep.Race) return state;
      const targetPrevStep = stepDefinitions[currentStep]?.previousStep(state) ?? CreationStep.Race;
      return { ...state, step: targetPrevStep };
    }
    case 'NAVIGATE_TO_STEP': {
      const targetStep = action.payload;
      if (targetStep === state.step) return state;
      return { ...state, step: targetStep };
    }
    case 'RESET_CREATOR': {
      // Full wipe back to step 1. Fresh object/array copies so the shared
      // initial-state constant can never be mutated through the live state.
      return {
        ...initialCharacterCreatorState,
        racialSelections: {},
        selectedSkills: [],
        selectedCantrips: [],
        selectedSpellsL1: [],
        featChoices: {},
        visuals: { ...initialCharacterCreatorState.visuals },
        appearance: {},
        portrait: { ...initialCharacterCreatorState.portrait },
      };
    }
    default:
      return state;
  }
}
