// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 25/06/2026, 08:51:23
 * Dependents: components/CharacterCreator/CharacterCreator.tsx, components/CharacterCreator/CreationSidebar.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * @file sidebarSteps.ts
 * Configuration for the character creation sidebar - defines step metadata,
 * display labels, groupings, and selection summary functions.
 */
import { CreationStep, CharacterCreationState } from '../state/characterCreatorState';
import { hasRacialSpellCastingAbilityChoiceForRace } from '../../../data/races';

export type StepGroup = 'origin' | 'class' | 'abilities' | 'final';

export type LockedStepMessageKey =
  | 'selectRaceFirst'
  | 'selectClassFirst'
  | 'assignAbilityScoresFirst'
  | 'noAdditionalClassFeatures'
  | 'missingReviewData';

// ============================================================================
// Locked Step Messaging
// ============================================================================
// These messages explain why permissive sidebar navigation has landed on a
// locked creator step. Keeping them beside the sidebar step config makes the
// navigation labels and their blocked-state wording share one owned home.
// ============================================================================
export const LOCKED_STEP_MESSAGES: Record<LockedStepMessageKey, string> = {
  selectRaceFirst: 'Select a race first to unlock this step.',
  selectClassFirst: 'Select a class first to unlock this step.',
  assignAbilityScoresFirst: 'Assign ability scores first to unlock this step.',
  noAdditionalClassFeatures: 'This class has no additional features to configure.',
  missingReviewData: 'Missing required character data. Please complete earlier steps first.',
};

// Return a locked-step message through a typed key so CharacterCreator can stay
// focused on prerequisite checks instead of owning scattered player-facing copy.
export const getLockedStepMessage = (key: LockedStepMessageKey): string => LOCKED_STEP_MESSAGES[key];

export interface SidebarStepConfig {
  step: CreationStep;
  label: string;
  group: StepGroup;
  /** Returns a summary of the current selection for this step, or null if not yet selected */
  getSelectionSummary: (state: CharacterCreationState) => string | null;
  /** Returns true if this step should be shown (for conditional race-specific steps) */
  isVisible: (state: CharacterCreationState) => boolean;
  /** Parent step for nested display (e.g., DragonbornAncestry is nested under Race) */
  parentStep?: CreationStep;
}

/**
 * Determines if a step has been completed based on the state
 */
export const isStepCompleted = (step: CreationStep, state: CharacterCreationState): boolean => {
  switch (step) {
    case CreationStep.Race:
      if (!state.selectedRace) return false;
      // Races that require spell ability choice must have it set.
      if (hasRacialSpellCastingAbilityChoiceForRace(state.selectedRace.id)) {
        const ability = state.racialSelections[state.selectedRace.id]?.spellAbility;
        if (!ability) return false;
      }
      // Races with required skill picks.
      if (state.selectedRace.id === 'centaur') {
        const nat = state.racialSelections['centaur']?.skillIds?.[0];
        if (!nat) return false;
      }
      if (state.selectedRace.id === 'changeling') {
        const ids = state.racialSelections['changeling']?.skillIds ?? [];
        if (ids.length !== 2) return false;
      }
      return true;
    case CreationStep.AgeSelection:
      return state.characterAge > 0 && state.selectedRace !== null;
    case CreationStep.BackgroundSelection:
      return state.selectedBackground !== null;
    case CreationStep.BackgroundFeatSelection:
      return state.backgroundFeatId !== null;
    case CreationStep.Visuals:
      return true; // Visuals are always "complete" as they have defaults

    case CreationStep.Class:
      return state.selectedClass !== null;
    case CreationStep.AbilityScores:
      return state.finalAbilityScores !== null;
    case CreationStep.HumanSkillChoice:
      return !!state.racialSelections['human']?.skillIds?.length;
    case CreationStep.Skills:
      return state.selectedSkills.length > 0;
    case CreationStep.ClassFeatures:
      // Varies by class - check if relevant features are selected
      if (!state.selectedClass) return false;
      if (state.selectedClass.id === 'fighter') return state.selectedFightingStyle !== null;
      if (state.selectedClass.spellcasting) return state.selectedCantrips.length > 0 || state.selectedSpellsL1.length > 0;
      return true;
    case CreationStep.WeaponMastery:
      return state.selectedWeaponMasteries !== null && state.selectedWeaponMasteries.length > 0;
    case CreationStep.RacialFeatSelection:
      // Feat selection is "complete" if we've either selected a feat or confirmed skipping
      return state.racialFeatId !== null || state.featStepSkipped === true;
    case CreationStep.NameAndReview:
      return state.characterName.trim().length > 0;
    default:
      return false;
  }
};

/**
 * A step counts toward visible progress (green check + the footer tally) only
 * once the player has actually reached it. Without the "reached" gate, steps
 * with defaults (e.g. Appearance) read as complete before they are visited,
 * so the sidebar showed a green check the footer count refused to credit
 * ("3 checks / 2 complete"). Gating the checkmark and the count through this
 * single predicate keeps the two in lock-step. The current step counts as
 * reached so confirming it never lags the displayed tally.
 */
export const isStepReachedAndComplete = (
  step: CreationStep,
  currentStep: CreationStep,
  state: CharacterCreationState,
): boolean => {
  // Follow the route the player actually sees instead of the enum's historical
  // numeric order. Origin Feat was moved near the end of the wizard while its
  // enum value stayed between Background and Appearance; numeric comparison
  // therefore credited that future default feat several screens too early.
  const visibleRoute = SIDEBAR_STEPS.filter(stepConfig => stepConfig.isVisible(state));
  const stepIndex = visibleRoute.findIndex(stepConfig => stepConfig.step === step);
  const currentIndex = visibleRoute.findIndex(stepConfig => stepConfig.step === currentStep);

  // A conditional or legacy step that is absent from the current route cannot
  // be considered reached. This keeps race/class-specific branches honest.
  if (stepIndex < 0 || currentIndex < 0) return false;
  return stepIndex <= currentIndex && isStepCompleted(step, state);
};

/**
 * Group display configuration
 */
export const STEP_GROUPS: Record<StepGroup, { label: string; order: number }> = {
  origin: { label: 'Origin', order: 1 },
  class: { label: 'Class', order: 2 },
  abilities: { label: 'Abilities & Skills', order: 3 },
  final: { label: 'Finalize', order: 4 },
};

/**
 * All sidebar step configurations
 */
export const SIDEBAR_STEPS: SidebarStepConfig[] = [
  // === ORIGIN GROUP ===
  {
    step: CreationStep.Race,
    label: 'Race',
    group: 'origin',
    getSelectionSummary: (state) => state.selectedRace?.name ?? null,
    isVisible: () => true,
  },
  // Deprecated sidebar steps removed: DragonbornAncestry, ElvenLineage, GnomeSubrace,
  // GiantAncestry, TieflingLegacy - now handled inline in RaceDetailPane
  {
    step: CreationStep.AgeSelection,
    label: 'Age',
    group: 'origin',
    getSelectionSummary: (state) => state.characterAge > 0 ? `${state.characterAge} years` : null,
    isVisible: () => true,
  },
  {
    step: CreationStep.BackgroundSelection,
    label: 'Background',
    group: 'origin',
    getSelectionSummary: (state) => {
      if (!state.selectedBackground) return null;
      return state.selectedBackground.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    },
    isVisible: () => true,
  },
  {
    step: CreationStep.Visuals,
    label: 'Appearance',
    group: 'origin',
    // the 3D look leads once chosen; the sprite fields stay the fallback text
    getSelectionSummary: (state) => {
      const look = state.appearance;
      if (look?.hairStyle || look?.height !== undefined) {
        const hair = look.hairStyle ? look.hairStyle.charAt(0).toUpperCase() + look.hairStyle.slice(1) : null;
        const height = look.height !== undefined ? `${Math.round(look.height * 100)}% height` : null;
        return [state.visuals.gender, hair, height].filter(Boolean).join(' · ');
      }
      return `${state.visuals.gender} ${state.visuals.hairColor} ${state.visuals.hairStyle}`;
    },
    isVisible: () => true,
  },

  // === CLASS GROUP ===
  {
    step: CreationStep.Class,
    label: 'Class',
    group: 'class',
    getSelectionSummary: (state) => state.selectedClass?.name ?? null,
    isVisible: () => true,
  },

  // === ABILITIES GROUP ===
  // NOTE: This sequence mirrors the wizard's actual traversal order
  // (Ability Scores → Skill Proficiency → Skills → Class Features → Weapon Mastery →
  // Origin Feat → Racial Feat). Keep it in sync with the step-advance logic in
  // characterCreatorState.ts so the numbered list never jumps backwards (GAPS.md G9).
  {
    step: CreationStep.AbilityScores,
    label: 'Ability Scores',
    group: 'abilities',
    getSelectionSummary: (state) => {
      if (!state.finalAbilityScores) return null;
      const scores = state.finalAbilityScores;
      return `STR ${scores.Strength} DEX ${scores.Dexterity} CON ${scores.Constitution}`;
    },
    isVisible: () => true,
  },
  // Deprecated sidebar step removed: RacialSpellAbilityChoice - now handled inline in RaceDetailPane
  {
    step: CreationStep.HumanSkillChoice,
    label: 'Skill Proficiency',
    group: 'abilities',
    getSelectionSummary: (state) => {
      const raceKey = state.selectedRace?.id ?? 'human';
      const skills = state.racialSelections[raceKey]?.skillIds ?? state.racialSelections['human']?.skillIds;
      return skills?.length ? skills[0].replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) : null;
    },
    isVisible: (state) => state.selectedRace?.id === 'human' || state.selectedRace?.baseRace === 'human',
  },
  {
    step: CreationStep.Skills,
    label: 'Skills',
    group: 'abilities',
    getSelectionSummary: (state) => {
      if (state.selectedSkills.length === 0) return null;
      return `${state.selectedSkills.length} skills`;
    },
    isVisible: () => true,
  },
  {
    step: CreationStep.ClassFeatures,
    label: 'Class Features',
    group: 'abilities',
    getSelectionSummary: (state) => {
      if (!state.selectedClass) return null;
      if (state.selectedClass.id === 'fighter' && state.selectedFightingStyle) {
        return state.selectedFightingStyle.name;
      }
      if (state.selectedDivineOrder) return state.selectedDivineOrder;
      if (state.selectedDruidOrder) return state.selectedDruidOrder;
      if (state.selectedCantrips.length > 0) return `${state.selectedCantrips.length} cantrips`;
      return null;
    },
    isVisible: (state) => {
      if (!state.selectedClass) return false;
      return !!(state.selectedClass.fightingStyles || state.selectedClass.spellcasting);
    },
  },
  {
    step: CreationStep.WeaponMastery,
    label: 'Weapon Mastery',
    group: 'abilities',
    getSelectionSummary: (state) => {
      if (!state.selectedWeaponMasteries?.length) return null;
      return `${state.selectedWeaponMasteries.length} weapons`;
    },
    isVisible: (state) => (state.selectedClass?.weaponMasterySlots ?? 0) > 0,
  },

  // === FINAL GROUP ===
  // Feat configuration happens after class/ability choices are locked in, so
  // both feat steps live here — where the wizard actually visits them.
  {
    step: CreationStep.BackgroundFeatSelection,
    label: 'Origin Feat',
    group: 'final',
    getSelectionSummary: (state) => {
      if (!state.backgroundFeatId) return null;
      return state.backgroundFeatId.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    },
    isVisible: (state) => !!state.selectedBackground,
  },
  {
    step: CreationStep.RacialFeatSelection,
    label: 'Racial Feat',
    group: 'final',
    getSelectionSummary: (state) => {
      if (state.featStepSkipped) return 'Skipped';
      if (!state.racialFeatId) return null;
      return state.racialFeatId.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    },
    isVisible: (state) => state.selectedRace?.id === 'human' || state.selectedRace?.baseRace === 'human',
  },
  {
    step: CreationStep.NameAndReview,
    label: 'Name & Review',
    group: 'final',
    getSelectionSummary: (state) => state.characterName.trim() || null,
    isVisible: () => true,
  },
];

/**
 * Get visible steps for the current state
 */
export const getVisibleSteps = (state: CharacterCreationState): SidebarStepConfig[] => {
  return SIDEBAR_STEPS.filter(step => step.isVisible(state));
};

/**
 * Get steps grouped by their group
 */
export const getStepsByGroup = (state: CharacterCreationState): Map<StepGroup, SidebarStepConfig[]> => {
  const visible = getVisibleSteps(state);
  const grouped = new Map<StepGroup, SidebarStepConfig[]>();

  for (const group of Object.keys(STEP_GROUPS) as StepGroup[]) {
    grouped.set(group, visible.filter(s => s.group === group));
  }

  return grouped;
};
