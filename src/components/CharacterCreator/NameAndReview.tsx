// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 27/02/2026, 09:27:02
 * Dependents: CharacterCreator.tsx
 * Imports: 13 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * ARCHITECTURAL CONTEXT:
 * This component is the 'Final Gate' of character creation. it provides 
 * a comprehensive summary of all choices made (Race, Class, Ability 
 * Scores, Spells, Feats) and allows the player to name their character 
 * and generate a unique AI portrait via Stitch.
 *
 * Recent updates focus on 'Visual Fidelity' and 'Process Completion'.
 * - Added `GlossaryIcon` and `getClassIcon` integration. The summary now 
 *   displays standard class iconography, improving the "premium" feel 
 *   of the final review.
 * - Refined the `suggestedVisualDescription` logic to automatically 
 *   seed the AI prompt with the character's Name, Race, Class, and Gender 
 *   selection, streamlining the portrait generation flow.
 * - Integrated `featStepSkipped` feedback. If the character didn't 
 *   qualify for any level 1 feats, a subtle informational badge is 
 *   shown, explaining WHY that step was bypassed to the user.
 * - Implemented `hasSeededDescriptionRef` to prevent the AI prompt 
 *   from resetting if the user manually edits it and then re-renders 
 *   the component.
 * 
 * @file src/components/CharacterCreator/NameAndReview.tsx
 */
import React, { Suspense, lazy, useState, useContext, useEffect, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import { PlayerCharacter, DraconicAncestryInfo } from '../../types';
import { RACES_DATA, WEAPONS_DATA, MASTERY_DATA, DRAGONBORN_ANCESTRIES } from '../../constants';
import { FEATS_DATA } from '../../data/feats/featsData';
import { getCharacterSpells } from '../../utils/character';
import { getAbilityModifierString, getCharacterRaceDisplayString } from '../../utils/character';
import { validateCharacterName } from '../../utils/core';
import { assetUrl } from '../../config/env';
import SpellContext from '../../context/SpellContext';
import Tooltip from '../ui/Tooltip';
import { CreationStepLayout } from './ui/CreationStepLayout';
import { SplitPaneLayout } from '../ui/SplitPaneLayout';
import { Shield, Zap, BookOpen, Package } from 'lucide-react';
import { Button } from '../ui/Button';
import { getStartingKitSummary } from '../../systems/character/buildStartingLoadout';
import { ClassIcon } from '../../utils/classIcons';
import { findSubclass } from '../../data/classes/subclasses';
import { getAgeAdjustmentSummary } from './hooks/useCharacterAssembly';
import type { PortraitGenerationStatus } from './state/characterCreatorState';
import { recipeFromCharacter } from '../../systems/entities3d/recipeFromCharacter';
import { generateEntityBlueprint } from '../../systems/entities3d/generateEntityBlueprint';

const AppearancePreview3D = lazy(() => import('./AppearancePreview3D'));

function canUseWebGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

class ReviewPreviewErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-gray-500 italic">
          3D preview unavailable on this renderer.
        </div>
      );
    }
    return this.props.children;
  }
}

interface NameAndReviewProps {
  characterPreview: PlayerCharacter;
  onConfirm: (name: string) => void;
  onNameDraftChange?: (name: string) => void;
  visualDescription: string;
  onVisualDescriptionChange: (description: string) => void;
  portraitsEnabled: boolean;
  portrait: {
    status: PortraitGenerationStatus;
    url: string | null;
    error: string | null;
    requestedForName: string | null;
  };
  onGeneratePortrait: () => void;
  onCancelPortrait: () => void;
  onClearPortrait: () => void;
  onBack: () => void;
  initialName?: string;
  featStepSkipped?: boolean;
}

/** What each class calls its subclass, for the review summary row. */
const SUBCLASS_LABELS: Record<string, string> = {
  warlock: 'Patron',
  cleric: 'Divine Domain',
  sorcerer: 'Sorcerous Origin',
  // agora-f821.58/.59: the 2014 level 2 step (Remy, Agora 8335).
  druid: 'Druid Circle (level 2)',
  wizard: 'Arcane Tradition (level 2)',
};

const NameAndReview: React.FC<NameAndReviewProps> = ({
  characterPreview,
  onConfirm,
  onNameDraftChange,
  visualDescription,
  onVisualDescriptionChange,
  portraitsEnabled,
  portrait,
  onGeneratePortrait,
  onCancelPortrait,
  onClearPortrait,
  onBack,
  initialName = '',
  featStepSkipped,
}) => {
  const [name, setName] = useState(initialName);
  const [validationError, setValidationError] = useState<string | null>(() => {
    if (!initialName) return null;
    const { valid, error } = validateCharacterName(initialName);
    return valid ? null : (error || 'Invalid name');
  });

  const { 
    class: charClass, 
    finalAbilityScores, 
    skills, 
    selectedFightingStyle, 
    selectedDivineOrder, 
    selectedDruidOrder, 
    subclassId,
    racialSelections,
    selectedWeaponMasteries,
    speed,
    feats
  } = characterPreview;

  // WHAT CHANGED: Integrated TW-D&D vector class icons into the review header.
  // WHY IT CHANGED: Provides visual consistency across the Character Creator
  // by displaying the canonical vector class silhouette next to the character summary.

  const allSpells = useContext(SpellContext);

  // WHAT CHANGED: the review now names the chosen subclass with its display name.
  // WHY IT CHANGED: it printed the raw warlock patron id ('archfey') and showed
  // nothing for a 2014 cleric Divine Domain or sorcerer Sorcerous Origin.
  const subclassSummary = useMemo(() => {
    const classId = charClass?.id;
    if (!classId || !subclassId) return null;
    const subclass = findSubclass(classId, subclassId);
    if (!subclass) return null;
    return { label: SUBCLASS_LABELS[classId] ?? 'Subclass', name: subclass.name };
  }, [charClass?.id, subclassId]);
  const isGeneratingPortrait = portrait.status === 'requesting' || portrait.status === 'polling';
  const hasSeededDescriptionRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const webGlAvailable = useMemo(() => canUseWebGl(), []);
  const previewBlueprint = useMemo(
    () => generateEntityBlueprint(recipeFromCharacter(characterPreview)),
    [characterPreview],
  );

  const fallbackPortraitGlyph = useMemo(() => {
    switch (charClass.id) {
      case 'fighter': return '⚔️';
      case 'wizard': return '🧙';
      case 'cleric': return '✝️';
      case 'barbarian': return '🪓';
      case 'rogue': return '🗡️';
      case 'ranger': return '🏹';
      case 'paladin': return '🛡️';
      case 'bard': return '🎵';
      case 'druid': return '🌿';
      case 'warlock': return '🔮';
      case 'sorcerer': return '⚡';
      case 'artificer': return '⚙️';
      case 'monk': return '🥋';
      default: return '●';
    }
  }, [charClass.id]);

  const suggestedVisualDescription = useMemo(() => {
    // WHAT CHANGED: Added automated prompt seeding for AI portraits.
    // WHY IT CHANGED: Most players prefer a starting point for their 
    // character description. By combining the selected race, class, 
    // and gender into a descriptive string, we ensure that Stitch 
    // generates relevant art even if the player doesn't provide 
    // custom input.
    const raceText = getCharacterRaceDisplayString(characterPreview);
    const classText = charClass.name;
    const gender = characterPreview.visuals?.gender ? `${characterPreview.visuals.gender} ` : '';
    const nameText = name.trim() ? `${name.trim()}, ` : '';

    return [
      `A high fantasy character portrait of ${nameText}a level 1 ${raceText} ${classText}.`,
      `${gender}adventurer. Head-and-shoulders, detailed, dramatic lighting, neutral background.`
    ].join(' ');
  }, [characterPreview, charClass.name, name]);

  useEffect(() => {
    if (!portraitsEnabled) return;
    if (hasSeededDescriptionRef.current) return;
    if (visualDescription.trim().length > 0) {
      hasSeededDescriptionRef.current = true;
      return;
    }

    hasSeededDescriptionRef.current = true;
    onVisualDescriptionChange(suggestedVisualDescription);
  }, [onVisualDescriptionChange, portraitsEnabled, suggestedVisualDescription, visualDescription]);

  useEffect(() => {
    // Keep the quick name-entry flow without letting the browser scroll nested
    // creator panes and hide the final review actions on cramped viewports.
    nameInputRef.current?.focus({ preventScroll: true });
  }, []);
  
  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newName = e.target.value;
    setName(newName);
    onNameDraftChange?.(newName);
    const { valid, error } = validateCharacterName(newName);
    setValidationError(valid ? null : (error || 'Invalid name'));
  };

  const handleConfirm = () => {
    const { valid, error } = validateCharacterName(name);
    if (valid) {
      onConfirm(name.trim());
    } else {
      setValidationError(error || 'Invalid name');
    }
  };

  if (!allSpells) return <div className="p-8 text-center text-gray-500 italic">Loading character details...</div>;

  // Surface why "Begin Adventure!" is blocked so a disabled button never leaves
  // the player guessing (matches the RaceSelection blockedReason pattern). Mirror
  // the canProceed conditions below, ordered most-actionable first.
  const blockedReason: string | null = !name.trim()
    ? 'Enter a character name to begin your adventure.'
    : validationError
      ? validationError
      : isGeneratingPortrait
        ? 'Wait for the portrait to finish generating.'
        : null;

  const { cantrips: allKnownCantrips, spells: allKnownSpells } = getCharacterSpells(characterPreview, allSpells);
  
  const selectedDraconicAncestryId = racialSelections?.['dragonborn']?.choiceId;
  const selectedDraconicAncestry = selectedDraconicAncestryId ? (DRAGONBORN_ANCESTRIES as Record<string, DraconicAncestryInfo>)[selectedDraconicAncestryId] : null;
  const selectedElvenLineageId = racialSelections?.['elf']?.choiceId;
  const elvenLineageDetails = selectedElvenLineageId ? RACES_DATA['elf']?.elvenLineages?.find(l => l.id === selectedElvenLineageId) : null;
  const selectedGnomeSubraceId = racialSelections?.['gnome']?.choiceId;
  const gnomeSubraceDetails = selectedGnomeSubraceId ? RACES_DATA['gnome']?.gnomeSubraces?.find(sr => sr.id === selectedGnomeSubraceId) : null;
  // Species such as Changeling require an explicit Small/Medium decision.
  // Surface the stored value at the final gate so required identity choices
  // are reviewable before the character is handed to the game.
  const selectedSpeciesSize = racialSelections?.[characterPreview.race.id]?.size;

  // The displayed ability scores are already age-adjusted, but earlier steps
  // (the sidebar) show the pre-age numbers. Surface the age modifier here so a
  // player isn't surprised by silently-changed stats (C10).
  const ageAdjustment = characterPreview.age != null
    ? getAgeAdjustmentSummary(characterPreview.race.id, characterPreview.age)
    : null;

  return (
    <CreationStepLayout
      title="Finalize Legend"
      onBack={onBack}
      onNext={handleConfirm}
      canProceed={!validationError && !!name.trim() && !isGeneratingPortrait}
      blockedReason={blockedReason}
      nextLabel="Begin Adventure!"
      bodyScrollable={false}
    >
      <div className="h-full min-h-0">
        <SplitPaneLayout
          controls={
            <div className="space-y-6">
              <div className="p-4 bg-gray-900/40 border border-gray-700 rounded-xl flex flex-col items-center text-center">
                <div
                  className="w-24 h-24 rounded-full bg-gray-800 border-2 border-amber-500/50 flex items-center justify-center mb-4 shadow-lg overflow-hidden relative group"
                  aria-busy={isGeneratingPortrait}
                >
                  {characterPreview.portraitUrl ? (
                    <img
                      src={assetUrl(characterPreview.portraitUrl)}
                      alt={`${name || 'Character'} portrait`}
                      className={`w-full h-full object-cover ${isGeneratingPortrait ? 'opacity-60 blur-[0.5px]' : ''}`}
                    />
                  ) : (
                    <span
                      className="text-gray-400 group-hover:text-amber-500/80 transition-colors flex items-center justify-center"
                      role="img"
                      aria-label={`${charClass.name} icon`}
                    >
                      <ClassIcon name={charClass.name} className="w-12 h-12 text-amber-400/80 group-hover:text-amber-300 transition-colors" />
                    </span>
                  )}

                  {isGeneratingPortrait && (
                    <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                      <span className="text-[10px] font-bold tracking-wide text-amber-200 uppercase">Generating</span>
                    </div>
                  )}
                </div>
                <h3 className="font-cinzel font-bold text-amber-400">The Legend Begins</h3>
                <p className="text-xs text-gray-400 mt-1 uppercase tracking-tighter">Enter a name to seal your fate</p>

                {portraitsEnabled && (
                  <div className="mt-4 w-full space-y-2">
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        variant="action"
                        size="sm"
                        isLoading={isGeneratingPortrait}
                        onClick={onGeneratePortrait}
                        disabled={isGeneratingPortrait}
                      >
                        {characterPreview.portraitUrl ? 'Regenerate Portrait' : 'Generate Portrait'}
                      </Button>

                      {isGeneratingPortrait ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={onCancelPortrait}
                          disabled={!isGeneratingPortrait}
                        >
                          Cancel
                        </Button>
                      ) : characterPreview.portraitUrl ? (
                        <Button variant="ghost" size="sm" onClick={onClearPortrait}>
                          Clear
                        </Button>
                      ) : null}
                    </div>

                    {portrait.error && (
                      <motion.p
                        initial={{ opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="text-[11px] text-red-300/90"
                      >
                        {portrait.error}
                      </motion.p>
                    )}

                    {!isGeneratingPortrait && !characterPreview.portraitUrl && (
                      <p className="text-[10px] text-amber-200/80 leading-tight">
                        Optional: If you continue without a portrait, your character will use the class icon above.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label htmlFor="characterName" className="block text-sm font-bold text-gray-400 uppercase tracking-wide px-1">
                  Character Name
                </label>
                <input
                  ref={nameInputRef}
                  type="text"
                  id="characterName"
                  value={name}
                  onChange={handleNameChange}
                  className={`w-full px-4 py-3 bg-gray-800 border rounded-xl text-white focus:ring-2 outline-none transition-all shadow-inner ${
                    validationError
                      ? 'border-red-500/50 focus:ring-red-500/20'
                      : 'border-gray-700 focus:ring-amber-500/20 focus:border-amber-500/50'
                  }`}
                  placeholder="E.g., Valerius Stonebeard"
                />
                {validationError && (
                  <motion.p initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} className="text-xs text-red-400 px-1">
                    {validationError}
                  </motion.p>
                )}
              </div>

              {portraitsEnabled && (
                <div className="space-y-2">
                  <div className="flex items-end justify-between gap-3 px-1">
                    <label htmlFor="portraitDescription" className="block text-sm font-bold text-gray-400 uppercase tracking-wide">
                      Portrait Description (Optional)
                    </label>
                    <span className="text-[10px] text-gray-500 tabular-nums">
                      {Math.min(visualDescription.length, 500)}/500
                    </span>
                  </div>
                  <textarea
                    id="portraitDescription"
                    value={visualDescription}
                    onChange={(e) => onVisualDescriptionChange(e.target.value)}
                    maxLength={500}
                    rows={4}
                    className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-xl text-white focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500/50 outline-none transition-all shadow-inner resize-none"
                    placeholder={`E.g., ${getCharacterRaceDisplayString(characterPreview)} ${charClass.name} with a stern gaze, travel-worn cloak, dramatic lighting.`}
                  />
                  <div className="flex items-start justify-between gap-2 px-1">
                    <p className="text-[10px] text-gray-500 leading-tight">
                      Avoid real personal data. This text is used only to guide portrait generation.
                    </p>
                    <Tooltip content="This does not affect gameplay stats.">
                      <span className="text-[10px] text-amber-300/80 underline decoration-amber-500/30 cursor-help">Why?</span>
                    </Tooltip>
                  </div>
                </div>
              )}

              {featStepSkipped && (
                <div className="p-3 bg-sky-900/20 border border-sky-700/30 rounded-lg">
                  <p className="text-[10px] leading-tight text-sky-300/70 italic text-center">
                    Feat selection was bypassed (no eligibility at level 1).
                  </p>
                </div>
              )}
            </div>
          }
          preview={
            <div className="flex flex-col h-full">
              <div className="flex justify-between items-end mb-4 border-b border-gray-700 pb-4">
                <div>
                  <h2 className="text-3xl font-bold text-amber-400 font-cinzel">{name || 'Unnamed Hero'}</h2>
                  <p className="text-gray-400 font-medium flex items-center gap-1.5">
                    Level 1 {getCharacterRaceDisplayString(characterPreview)}
                    <ClassIcon name={charClass.name} className="w-4 h-4 flex-shrink-0 text-amber-400" />
                    {charClass.name}
                  </p>
                </div>
                <div className="flex gap-4 mb-1">
                  <div className="text-center">
                    <span className="block text-[10px] text-gray-400 uppercase font-bold">HP</span>
                    <span className="text-xl font-black text-green-400">{characterPreview.maxHp}</span>
                  </div>
                  <div className="text-center">
                    <span className="block text-[10px] text-gray-400 uppercase font-bold">AC</span>
                    <span className="text-xl font-black text-sky-400">{characterPreview.armorClass}</span>
                  </div>
                  <div className="text-center">
                    <span className="block text-[10px] text-gray-400 uppercase font-bold">SPD</span>
                    <span className="text-xl font-black text-amber-400">{speed}</span>
                  </div>
                </div>
              </div>

              {/* Two-column review layout: stats & features stacked on the left, tall 3D character showcase on the right. */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 flex-1 min-h-0">
                {/* Left column: Core Attributes + Class & Racial Features stacked vertically */}
                <div className="flex flex-col gap-6 overflow-y-auto pr-2 custom-scrollbar min-h-0">
                  {/* Attributes Column */}
                  <section>
                    <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-2">
                      <Shield size={14} /> Core Attributes
                    </h3>
                    <div className="grid grid-cols-3 gap-2">
                      {Object.entries(finalAbilityScores).map(([ability, value]) => (
                        <div key={ability} className="bg-gray-900/40 border border-gray-700/50 rounded-lg p-2 text-center">
                          <div className="text-[9px] text-gray-400 uppercase font-bold mb-0.5">{ability.substring(0, 3)}</div>
                          <div className="text-lg font-bold text-white leading-none">{value}</div>
                          <div className="text-xs font-medium text-gray-400 mt-0.5">{getAbilityModifierString(value as number)}</div>
                        </div>
                      ))}
                    </div>

                    {ageAdjustment && (ageAdjustment.statPenalty !== 0 || ageAdjustment.sizeModifier) && (
                      <p className="mt-2 text-[11px] leading-tight text-amber-300/80">
                        {ageAdjustment.statPenalty !== 0 && (
                          <>
                            These scores include a{' '}
                            <span className="font-semibold">
                              {ageAdjustment.statPenalty > 0 ? '+' : ''}{ageAdjustment.statPenalty}
                            </span>{' '}
                            {ageAdjustment.band} age {ageAdjustment.statPenalty < 0 ? 'penalty' : 'bonus'} to every
                            ability score (age {characterPreview.age}).
                          </>
                        )}
                        {ageAdjustment.sizeModifier && (
                          <>
                            {ageAdjustment.statPenalty !== 0 ? ' ' : `As a ${ageAdjustment.band} (age ${characterPreview.age}), `}
                            {ageAdjustment.statPenalty !== 0 ? 'Your' : 'your'} size is reduced to {ageAdjustment.sizeModifier}.
                          </>
                        )}
                      </p>
                    )}

                    <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mt-6 mb-3 flex items-center gap-2">
                      <Zap size={14} /> Proficiencies
                    </h3>
                    <div className="space-y-1">
                      <div className="flex flex-wrap gap-1.5">
                        {skills.map(s => (
                          <span key={s.id} className="text-[11px] bg-sky-900/30 text-sky-300 px-2 py-0.5 rounded border border-sky-700/30">
                            {s.name}
                          </span>
                        ))}
                        {selectedWeaponMasteries?.map(id => {
                          const w = WEAPONS_DATA[id];
                          return w ? (
                            <span key={id} className="text-[11px] bg-amber-900/20 text-amber-200 px-2 py-0.5 rounded border border-amber-700/30">
                              {w.name} ({MASTERY_DATA[w.mastery!]?.name})
                            </span>
                          ) : null;
                        })}
                      </div>
                    </div>
                  </section>

                  {/* Features & Spells Section */}
                  <section>
                    <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-2">
                      <BookOpen size={14} /> Class & Racial Features
                    </h3>
                    <div className="space-y-2 text-sm">
                      {selectedSpeciesSize && (
                        <div className="text-gray-300">
                          <span className="text-amber-500/80 font-semibold mr-2">Species Size:</span>
                          {selectedSpeciesSize}
                        </div>
                      )}
                      {selectedDraconicAncestry && (
                        <div className="text-gray-300">
                          <span className="text-amber-500/80 font-semibold mr-2">Draconic Ancestry:</span>
                          {selectedDraconicAncestry.type} ({selectedDraconicAncestry.damageType})
                        </div>
                      )}
                      {elvenLineageDetails && (
                        <div className="text-gray-300">
                          <span className="text-amber-500/80 font-semibold mr-2">Elven Lineage:</span> {elvenLineageDetails.name}
                        </div>
                      )}
                      {gnomeSubraceDetails && (
                        <div className="text-gray-300">
                          <span className="text-amber-500/80 font-semibold mr-2">Gnome Subrace:</span> {gnomeSubraceDetails.name}
                        </div>
                      )}
                      {selectedFightingStyle && (
                        <div className="text-gray-300">
                          <span className="text-amber-500/80 font-semibold mr-2">Fighting Style:</span> {selectedFightingStyle.name}
                        </div>
                      )}
                      {feats && feats.length > 0 && feats.map(featId => {
                        const feat = FEATS_DATA.find(f => f.id === featId);
                        return feat ? (
                          <div key={featId} className="text-gray-300">
                            <span className="text-amber-500/80 font-semibold mr-2">Feat:</span> {feat.name}
                          </div>
                        ) : null;
                      })}
                      {selectedDivineOrder && <div className="text-gray-300"><span className="text-purple-400 font-semibold mr-2">Divine Order:</span> {selectedDivineOrder}</div>}
                      {selectedDruidOrder && <div className="text-gray-300"><span className="text-emerald-400 font-semibold mr-2">Primal Order:</span> {selectedDruidOrder}</div>}
                      {subclassSummary && (
                        <div className="text-gray-300">
                          <span className="text-pink-400 font-semibold mr-2">{subclassSummary.label}:</span>
                          {subclassSummary.name}
                        </div>
                      )}
                    </div>

                    {(allKnownCantrips.length > 0 || allKnownSpells.length > 0) && (
                      <>
                        <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mt-6 mb-3">Magic Manifest</h3>
                        <div className="space-y-3">
                          {allKnownCantrips.length > 0 && (
                            <div>
                              <span className="text-[10px] text-gray-400 uppercase font-bold block mb-1">Cantrips</span>
                              <div className="flex flex-wrap gap-1">
                                {allKnownCantrips.map(s => (
                                  <span key={s.id} className="text-[10px] bg-purple-900/20 text-purple-300 px-1.5 py-0.5 rounded border border-purple-700/30">
                                    {s.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          {allKnownSpells.length > 0 && (
                            <div>
                              <span className="text-[10px] text-gray-400 uppercase font-bold block mb-1">1st Level Spells</span>
                              <div className="flex flex-wrap gap-1">
                                {allKnownSpells.map(s => (
                                  <span key={s.id} className="text-[10px] bg-indigo-900/20 text-indigo-300 px-1.5 py-0.5 rounded border border-indigo-700/30">
                                    {s.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </>
                    )}

                    {(() => {
                      const kit = getStartingKitSummary(charClass.id);
                      if (kit.equipped.length === 0 && kit.carried.length === 0) return null;
                      return (
                        <div className="mt-6" data-testid="starting-class-kit-summary">
                          <h3 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-2">
                            <Package size={14} /> Starting Class Kit
                            <span className="ml-auto text-[11px] font-bold text-amber-400 normal-case">{kit.gold} gp</span>
                          </h3>
                          <div className="bg-gray-900/40 border border-gray-700/50 rounded-lg p-3 space-y-2.5">
                            {kit.equipped.length > 0 && (
                              <div>
                                <span className="text-[10px] text-emerald-300/80 uppercase font-bold block mb-1">Equipped</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {kit.equipped.map((entry) => (
                                    <span
                                      key={entry.id}
                                      className="text-[11px] bg-emerald-950/40 text-emerald-200 px-2 py-0.5 rounded border border-emerald-700/40"
                                    >
                                      {entry.name}
                                      {entry.equippedSlot ? ` (${entry.equippedSlot})` : ''}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                            {kit.carried.length > 0 && (
                              <div>
                                <span className="text-[10px] text-gray-400 uppercase font-bold block mb-1">Carried Pack &amp; Tools</span>
                                <div className="flex flex-wrap gap-1.5">
                                  {kit.carried.map((entry) => (
                                    <span
                                      key={entry.id}
                                      className="text-[11px] bg-gray-800/70 text-gray-300 px-2 py-0.5 rounded border border-gray-700/50"
                                    >
                                      {entry.quantity > 1 ? `${entry.quantity}× ` : ''}
                                      {entry.name}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </section>
                </div>

                {/* Right column: Full-height 3D character showcase */}
                <div
                  data-testid="review-3d-preview"
                  className="flex flex-col rounded-xl border border-amber-500/25 bg-gray-950/75 overflow-hidden min-h-[360px] lg:min-h-0 lg:h-full"
                >
                  <div className="flex items-center justify-between px-3 py-1.5 bg-gray-900/80 border-b border-gray-800">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                      3D Character &amp; Starting Kit
                    </span>
                    <span className="text-[10px] text-gray-400">
                      {characterPreview.visuals?.gender ?? 'Male'} {getCharacterRaceDisplayString(characterPreview)}
                    </span>
                  </div>
                  <div className="relative flex-1 min-h-[320px] w-full bg-gradient-to-b from-slate-900/80 to-gray-950">
                    {webGlAvailable ? (
                      <ReviewPreviewErrorBoundary>
                        <Suspense
                          fallback={
                            <div className="flex items-center justify-center h-full text-xs text-gray-500">
                              Loading 3D character...
                            </div>
                          }
                        >
                          <AppearancePreview3D blueprint={previewBlueprint} />
                        </Suspense>
                      </ReviewPreviewErrorBoundary>
                    ) : (
                      <div className="flex items-center justify-center h-full text-xs text-gray-400 px-3 text-center">
                        Wildkin 3D character ready ({characterPreview.visuals?.gender ?? 'Male'}{' '}
                        {getCharacterRaceDisplayString(characterPreview)} {charClass.name})
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          }
        />
      </div>
    </CreationStepLayout>
  );
};

export default NameAndReview;
