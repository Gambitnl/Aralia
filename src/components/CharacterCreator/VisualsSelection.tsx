/**
 * @file src/components/CharacterCreator/VisualsSelection.tsx
 * ARCHITECTURAL CONTEXT:
 * The creator's Appearance step. Race appearance customizer (2026-11-05):
 * the player shapes the SAME 3D body the game renders (World3D player
 * avatar, 3D combat actor, party figures) and sees it live on a turntable.
 *
 * What the step offers comes from the race, not from this file:
 * `appearanceOptionsForRace` (systems/entities3d/appearance.ts) reads the
 * species profile and returns the skin, eye and hair swatches, the height
 * and build bands, and which hair, beard and horn builds exist. A dragonborn
 * gets no hair row; a tiefling gets a horn row; every race in the game
 * resolves (appearance.test.ts walks ALL_RACES_DATA).
 *
 * The chosen look is `EntityAppearance` on the creator state and then on
 * the PlayerCharacter; recipeFromCharacter carries it into every 3D body.
 * On the first visit for a race, the step fills every offered field from
 * the seeded species pick, so the preview and the in-game body agree on
 * every value from then on.
 *
 * What changed from the sprite-era step: the pixel-art race sprite preview
 * and its hair/outfit cyclers are gone from this screen. They previewed a
 * 2D sprite no game surface renders; the sprite services
 * (CharacterAssetService, RaceSpriteConfig) stay in the repo untouched. The
 * gender toggle stays: the review screen and party records read it. The
 * sprite skin index follows the chosen skin color (nearest of its five
 * tones) so that legacy field keeps a meaningful value.
 *
 * The 3D preview (AppearancePreview3D) loads lazily: this file must not
 * import three.js into the creator's eager bundle.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: components/CharacterCreator/CharacterCreator.tsx
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { Suspense, lazy, useCallback, useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Shuffle } from 'lucide-react';
import type { CharacterVisualConfig, CharacterGender } from '../../services/CharacterAssetService';
import type { Race, Class as CharClass } from '../../types';
import type { EntityAppearance, EntityRecipe, HairStyleId, BeardStyleId, HornStyleId } from '../../systems/entities3d/types';
import {
  appearanceOptionsForRace,
  bandPosition,
  defaultStylesForRace,
  formatHeightFt,
  lerpBand,
  randomAppearance,
  HAIR_STYLE_LABELS,
  BEARD_STYLE_LABELS,
  HORN_STYLE_LABELS,
} from '../../systems/entities3d/appearance';
import { generateEntityBlueprint } from '../../systems/entities3d/generateEntityBlueprint';
import { buildStartingLoadout } from '../../systems/character/buildStartingLoadout';
import { CreationStepLayout } from './ui/CreationStepLayout';
import { Button } from '../ui/Button';

const AppearancePreview3D = lazy(() => import('./AppearancePreview3D'));

// ============================================================================
// Props
// ============================================================================

interface VisualsSelectionProps {
  visuals: CharacterVisualConfig;
  onVisualsChange: (visuals: Partial<CharacterVisualConfig>) => void;
  appearance: EntityAppearance;
  onAppearanceChange: (look: Partial<EntityAppearance>) => void;
  /** The race selected in Step 1. Decides every option on this screen. */
  selectedRace: Race | null;
  /** The class, when the player already chose one (back-navigation); its kit
   * dresses the preview. Before the class step the body previews bare. */
  selectedClass: CharClass | null;
  onNext: () => void;
  onBack: () => void;
}

// ============================================================================
// Legacy sprite skin index: the five sprite tones, darkest last
// ============================================================================

const SPRITE_SKIN_HEX: Record<number, string> = {
  1: '#F9E4D4',
  2: '#E8B490',
  3: '#C68B63',
  4: '#865E42',
  5: '#4F3423',
};

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

/** The sprite tone nearest in luminance to a chosen skin color. */
function nearestSpriteSkin(hex: string): number {
  const l = luminance(hex);
  let best = 1;
  let bestD = Infinity;
  for (const [k, v] of Object.entries(SPRITE_SKIN_HEX)) {
    const d = Math.abs(luminance(v) - l);
    if (d < bestD) {
      bestD = d;
      best = Number(k);
    }
  }
  return best;
}

// ============================================================================
// Small controls
// ============================================================================

const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="text-gray-400 uppercase text-xs font-bold tracking-widest">{children}</p>
);

const SwatchRow: React.FC<{
  label: string;
  tones: readonly string[];
  value: string | undefined;
  onPick: (hex: string) => void;
  testId: string;
}> = ({ label, tones, value, onPick, testId }) => (
  <div className="space-y-2" data-testid={testId}>
    <Label>{label}</Label>
    <div className="flex flex-wrap gap-2">
      {tones.map((hex) => {
        const active = value?.toLowerCase() === hex.toLowerCase();
        return (
          <button
            key={hex}
            type="button"
            onClick={() => onPick(hex)}
            aria-label={`${label} ${hex}`}
            aria-pressed={active}
            className={`w-8 h-8 rounded-full border-2 transition-transform hover:scale-110 ${active ? 'border-amber-400 ring-2 ring-amber-500/50' : 'border-black'}`}
            style={{ backgroundColor: hex }}
          />
        );
      })}
    </div>
  </div>
);

function Cycler<T extends string>({
  label,
  items,
  value,
  labels,
  onPick,
  testId,
}: {
  label: string;
  items: readonly T[];
  value: T;
  labels: Readonly<Record<T, string>>;
  onPick: (v: T) => void;
  testId: string;
}): React.ReactElement {
  const step = (delta: number): void => {
    const i = items.indexOf(value);
    onPick(items[(i + delta + items.length) % items.length]);
  };
  return (
    <div className="space-y-2" data-testid={testId}>
      <Label>{label}</Label>
      <div className="flex justify-between items-center bg-gray-800 border-2 border-gray-700 rounded-xl px-3 py-2">
        <button type="button" onClick={() => step(-1)} aria-label={`Previous ${label}`} className="p-1 hover:text-amber-500 transition-colors">
          <ChevronLeft />
        </button>
        <span className="font-bold text-gray-200 text-sm">{labels[value]}</span>
        <button type="button" onClick={() => step(1)} aria-label={`Next ${label}`} className="p-1 hover:text-amber-500 transition-colors">
          <ChevronRight />
        </button>
      </div>
    </div>
  );
}

const BandSlider: React.FC<{
  label: string;
  value: number;
  readout: string;
  onChange: (t: number) => void;
  testId: string;
}> = ({ label, value, readout, onChange, testId }) => (
  <div className="space-y-2" data-testid={testId}>
    <div className="flex justify-between items-baseline">
      <Label>{label}</Label>
      <span className="text-amber-300 font-bold text-sm tabular-nums">{readout}</span>
    </div>
    <input
      type="range"
      min={0}
      max={100}
      step={1}
      value={Math.round(value * 100)}
      onChange={(e) => onChange(Number(e.target.value) / 100)}
      aria-label={label}
      className="w-full accent-amber-500"
    />
  </div>
);

const BUILD_WORDS = ['Slight', 'Lean', 'Average', 'Sturdy', 'Heavy'];
function buildWord(t: number): string {
  return BUILD_WORDS[Math.min(BUILD_WORDS.length - 1, Math.floor(t * BUILD_WORDS.length))];
}

// ============================================================================
// Main Component
// ============================================================================

const VisualsSelection: React.FC<VisualsSelectionProps> = ({
  visuals,
  onVisualsChange,
  appearance,
  onAppearanceChange,
  selectedRace,
  selectedClass,
  onNext,
  onBack,
}) => {
  const raceId = selectedRace?.id ?? null;
  const options = useMemo(() => (raceId ? appearanceOptionsForRace(raceId) : null), [raceId]);
  const classId = selectedClass?.id ?? 'fighter';

  // First visit for this race: fill every offered field from the seeded
  // species pick, so nothing on the body is left to a later seed.
  useEffect(() => {
    if (!raceId || !options) return;
    const fill: Partial<EntityAppearance> = {};
    const seeded = generateEntityBlueprint({ kind: 'humanoid', raceId, classId, seed: `creator:${raceId}` });
    if (appearance.skinHex === undefined) fill.skinHex = seeded.palette.skinHex;
    if (appearance.eyeHex === undefined) fill.eyeHex = seeded.palette.eyeHex;
    if (appearance.height === undefined) fill.height = bandPosition(options.heightRangeFt, seeded.frame.heightFt);
    if (appearance.build === undefined) fill.build = bandPosition(options.bulkRange, seeded.frame.bulk);
    if (options.hairTones.length > 0 && appearance.hairHex === undefined) fill.hairHex = seeded.palette.hairHex ?? options.hairTones[0];
    const defaults = defaultStylesForRace(raceId);
    if (defaults.hairStyle && appearance.hairStyle === undefined) fill.hairStyle = defaults.hairStyle;
    if (defaults.beard && appearance.beard === undefined) fill.beard = defaults.beard;
    if (defaults.horns && appearance.horns === undefined) fill.horns = defaults.horns;
    if (Object.keys(fill).length > 0) onAppearanceChange(fill);
  }, [raceId, options, classId, appearance, onAppearanceChange]);

  const previewEquippedItems = useMemo(
    () => (selectedClass ? buildStartingLoadout({ classId: selectedClass.id }).equippedItems : undefined),
    [selectedClass],
  );

  const previewAppearance = useMemo<EntityAppearance>(
    () => ({
      ...appearance,
      sex: visuals.gender === 'Female' ? 'female' : 'male',
    }),
    [appearance, visuals.gender],
  );

  const recipe = useMemo<EntityRecipe | null>(
    () =>
      raceId
        ? {
            kind: 'humanoid',
            raceId,
            classId,
            seed: `creator:${raceId}`,
            appearance: previewAppearance,
            ...(previewEquippedItems ? { equippedItems: previewEquippedItems } : {}),
            // before the class step there is no kit to wear: the body previews bare
            ...(selectedClass ? {} : { gearOverride: [] }),
          }
        : null,
    [raceId, classId, previewAppearance, previewEquippedItems, selectedClass],
  );
  const blueprint = useMemo(() => (recipe ? generateEntityBlueprint(recipe) : null), [recipe]);

  const pickSkin = useCallback(
    (hex: string) => {
      onAppearanceChange({ skinHex: hex });
      onVisualsChange({ skinColor: nearestSpriteSkin(hex) });
    },
    [onAppearanceChange, onVisualsChange],
  );

  const handleGenderChange = (gender: CharacterGender): void => {
    onVisualsChange({
      gender,
      hairStyle: 'Hair1',
      clothing: gender === 'Male' ? 'Shirt' : 'Corset',
    });
    onAppearanceChange({ sex: gender === 'Female' ? 'female' : 'male' });
  };

  const handleRandomize = useCallback(() => {
    if (!options) return;
    const look = randomAppearance(options);
    onAppearanceChange(look);
    const gender: CharacterGender = Math.random() < 0.5 ? 'Male' : 'Female';
    onVisualsChange({
      gender,
      skinColor: look.skinHex ? nearestSpriteSkin(look.skinHex) : visuals.skinColor,
      hairStyle: 'Hair1',
      clothing: gender === 'Male' ? 'Shirt' : 'Corset',
    });
  }, [options, onAppearanceChange, onVisualsChange, visuals.skinColor]);

  const headerActions = (
    <Button variant="ghost" size="sm" onClick={handleRandomize} className="text-sky-400 hover:text-sky-300 hover:bg-sky-900/20 gap-1.5">
      <Shuffle size={14} />
      Randomize
    </Button>
  );

  const heightFt = options ? lerpBand(options.heightRangeFt, appearance.height ?? 0.5) : 0;

  return (
    <CreationStepLayout title="Customize Appearance" onBack={onBack} onNext={onNext} headerActions={headerActions}>
      <div className="flex flex-col items-center">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 w-full max-w-5xl px-4">
          {/* ============================================================ */}
          {/* Controls (left): every row comes from the race's options     */}
          {/* ============================================================ */}
          <div className="space-y-5 bg-black/40 p-5 rounded-2xl border border-gray-700 shadow-xl" data-testid="appearance-controls">
            <div className="space-y-2">
              <Label>Gender</Label>
              <div className="flex gap-4">
                {(['Male', 'Female'] as CharacterGender[]).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => handleGenderChange(g)}
                    className={`flex-1 py-2 px-6 rounded-xl border-2 transition-all font-bold ${
                      visuals.gender === g
                        ? 'bg-amber-500/20 border-amber-500 text-amber-400 shadow-[0_0_15px_rgba(245,158,11,0.3)]'
                        : 'bg-gray-800 border-gray-700 text-gray-500 hover:border-gray-600 hover:text-gray-300'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            {!options && <p className="text-gray-400 text-sm">Choose a race first. The looks on this screen come from the race.</p>}

            {options && (
              <>
                <SwatchRow label="Skin" tones={options.skinTones} value={appearance.skinHex} onPick={pickSkin} testId="appearance-skin" />
                <SwatchRow label="Eyes" tones={options.eyeTones} value={appearance.eyeHex} onPick={(hex) => onAppearanceChange({ eyeHex: hex })} testId="appearance-eyes" />
                {options.hairTones.length > 0 && (
                  <SwatchRow label="Hair color" tones={options.hairTones} value={appearance.hairHex} onPick={(hex) => onAppearanceChange({ hairHex: hex })} testId="appearance-hair-color" />
                )}
                {options.hairStyles.length > 0 && (
                  <Cycler<HairStyleId>
                    label="Hair"
                    items={options.hairStyles}
                    value={appearance.hairStyle ?? 'bald'}
                    labels={HAIR_STYLE_LABELS}
                    onPick={(v) => onAppearanceChange({ hairStyle: v })}
                    testId="appearance-hair-style"
                  />
                )}
                {options.beards.length > 0 && (
                  <Cycler<BeardStyleId>
                    label="Beard"
                    items={options.beards}
                    value={appearance.beard ?? 'none'}
                    labels={BEARD_STYLE_LABELS}
                    onPick={(v) => onAppearanceChange({ beard: v })}
                    testId="appearance-beard"
                  />
                )}
                {options.horns.length > 0 && (
                  <Cycler<HornStyleId>
                    label="Horns"
                    items={options.horns}
                    value={appearance.horns ?? 'curved'}
                    labels={HORN_STYLE_LABELS}
                    onPick={(v) => onAppearanceChange({ horns: v })}
                    testId="appearance-horns"
                  />
                )}
                <BandSlider
                  label="Height"
                  value={appearance.height ?? 0.5}
                  readout={formatHeightFt(heightFt)}
                  onChange={(t) => onAppearanceChange({ height: t })}
                  testId="appearance-height"
                />
                <BandSlider
                  label="Build"
                  value={appearance.build ?? 0.5}
                  readout={buildWord(appearance.build ?? 0.5)}
                  onChange={(t) => onAppearanceChange({ build: t })}
                  testId="appearance-build"
                />
              </>
            )}
          </div>

          {/* ============================================================ */}
          {/* Preview (right): the game's own 3D body, live                 */}
          {/* ============================================================ */}
          <div className="flex flex-col items-center justify-start space-y-3">
            <div className="relative w-full aspect-[4/5] max-h-[520px] bg-gray-900 rounded-3xl border-4 border-amber-500/30 overflow-hidden shadow-[0_0_50px_rgba(0,0,0,0.5)]">
              {blueprint ? (
                <Suspense
                  fallback={
                    <div className="absolute inset-0 flex items-center justify-center text-amber-500/50 font-cinzel text-sm uppercase tracking-[0.2em]">
                      Loading body
                    </div>
                  }
                >
                  <AppearancePreview3D blueprint={blueprint} />
                </Suspense>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-amber-500/30 font-cinzel text-sm uppercase tracking-[0.2em]">No race chosen</div>
              )}
            </div>
            <div className="text-center">
              <span className="text-amber-400/80 font-cinzel text-sm tracking-widest uppercase">{selectedRace?.name ?? 'Adventurer'}</span>
              {blueprint && (
                <div className="text-gray-500 text-[11px] mt-1 uppercase tracking-widest" data-testid="appearance-readout">
                  {formatHeightFt(blueprint.frame.heightFt)} · {buildWord(appearance.build ?? 0.5)}
                  {selectedClass ? '' : ' · gear shows after the class choice'}
                </div>
              )}
            </div>
            <div className="text-center italic text-gray-400 text-sm max-w-xs">
              &quot;Your outward form reflects the spirit within. Choose wisely, traveler.&quot;
            </div>
          </div>
        </div>
      </div>
    </CreationStepLayout>
  );
};

export default VisualsSelection;
