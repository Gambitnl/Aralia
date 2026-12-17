/**
 * ARCHITECTURAL CONTEXT:
 * This component handles the 'Detailed Class View' in the split-pane 
 * character creation UI. It acts as the primary informational surface 
 * when a player is deciding between different character classes.
 *
 * Recent updates focus on 'Visual Identity' and 'Systematic Icons'.
 * - Integrated `getClassIcon` and `GlossaryIcon`. The component now 
 *   automatically pulls the standardized class icon (e.g., a shield for 
 *   Fighter, a flame for Sorcerer) to enhance brand consistency and 
 *   provide immediate visual recognition.
 * - Refined the layout to include specialized containers for 'Armor & 
 *   Weapons' proficiencies, providing a cleaner breakdown of combat 
 *   capabilities.
 * 
 * @file src/components/CharacterCreator/Class/ClassDetailPane.tsx
 */
import React, { Suspense, lazy, useMemo, useState } from 'react';
import { Class as CharClass, Race } from '../../../types';
import { ClassIcon } from '../../../utils/classIcons';
import { generateEntityBlueprint } from '../../../systems/entities3d/generateEntityBlueprint';
import { buildStartingLoadout, getStartingKitSummary } from '../../../systems/character/buildStartingLoadout';
import type { CharacterVisualConfig, CharacterGender } from '../../../services/CharacterAssetService';
import type { EntityAppearance } from '../../../systems/entities3d/types';

const AppearancePreview3D = lazy(() => import('../AppearancePreview3D'));

function canUseWebGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

class PreviewErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-gray-500 italic px-3 text-center">
          3D preview unavailable on this renderer.
        </div>
      );
    }
    return this.props.children;
  }
}

interface ClassDetailPaneProps {
  charClass: CharClass;
  onSelect: (classId: string) => void;
  selectedRace?: Race | null;
  appearance?: EntityAppearance;
  visuals?: CharacterVisualConfig;
  onVisualsChange?: (visuals: Partial<CharacterVisualConfig>) => void;
  onAppearanceChange?: (look: Partial<EntityAppearance>) => void;
}

export const ClassDetailPane: React.FC<ClassDetailPaneProps> = ({
  charClass,
  selectedRace = null,
  appearance,
  visuals,
  onVisualsChange,
  onAppearanceChange,
}) => {
  // Maintain a standalone gender toggle when ClassDetailPane is rendered
  // without creator callbacks, while syncing to creator state when wired up.
  const [standaloneGender, setStandaloneGender] = useState<CharacterGender>('Male');
  const activeGender: CharacterGender = visuals?.gender ?? standaloneGender;
  const webGlAvailable = useMemo(() => canUseWebGl(), []);

  const startingKit = useMemo(() => getStartingKitSummary(charClass.id), [charClass.id]);
  const blueprint = useMemo(() => {
    const raceId = selectedRace?.id ?? 'human';
    const equippedItems = buildStartingLoadout({ classId: charClass.id }).equippedItems;
    return generateEntityBlueprint({
      kind: 'humanoid',
      raceId,
      classId: charClass.id,
      seed: `class-preview:${raceId}:${charClass.id}`,
      equippedItems,
      appearance: {
        ...(appearance ?? {}),
        sex: activeGender === 'Female' ? 'female' : 'male',
      },
    });
  }, [selectedRace?.id, charClass.id, appearance, activeGender]);

  const handleGenderToggle = (gender: CharacterGender): void => {
    setStandaloneGender(gender);
    onVisualsChange?.({
      gender,
      hairStyle: 'Hair1',
      clothing: gender === 'Male' ? 'Shirt' : 'Corset',
    });
    onAppearanceChange?.({ sex: gender === 'Female' ? 'female' : 'male' });
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex justify-between items-start mb-4 border-b border-gray-700 pb-2">
        <div className="flex items-center gap-3">
          <span className="text-amber-400/80">
            <ClassIcon name={charClass.name} className="w-8 h-8" />
          </span>
          <h2 className="text-3xl font-bold text-amber-400 font-cinzel">
            {charClass.name}
          </h2>
        </div>
        <div className="text-right">
          <div className="text-sm text-gray-400 uppercase font-bold tracking-wider">Hit Die</div>
          <div className="text-2xl font-mono text-sky-300">d{charClass.hitDie}</div>
        </div>
      </div>

      {/* Live Wildkin 3D Kit Preview + Core Stats */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-5">
        <div
          className="lg:col-span-5 flex flex-col rounded-xl border border-amber-500/25 bg-gray-950/70 overflow-hidden"
          data-testid="class-kit-3d-preview"
        >
          <div className="flex items-center justify-between px-3 py-1.5 bg-gray-900/80 border-b border-gray-800">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
              {selectedRace?.name ?? 'Human'} Kit ({activeGender})
            </span>
            <div className="inline-flex rounded-md border border-gray-700 bg-gray-950 p-0.5">
              {(['Male', 'Female'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  data-testid={`class-preview-${g.toLowerCase()}`}
                  onClick={() => handleGenderToggle(g)}
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded transition-colors ${
                    activeGender === g
                      ? 'bg-amber-600 text-white'
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
          <div className="relative h-56 w-full bg-gradient-to-b from-slate-900/80 to-gray-950">
            {webGlAvailable ? (
              <PreviewErrorBoundary>
                <Suspense
                  fallback={
                    <div className="flex items-center justify-center h-full text-xs text-gray-500">
                      Loading 3D preview...
                    </div>
                  }
                >
                  <AppearancePreview3D blueprint={blueprint} />
                </Suspense>
              </PreviewErrorBoundary>
            ) : (
              <div className="flex items-center justify-center h-full text-xs text-gray-400 px-3 text-center">
                3D Wildkin kit ready ({selectedRace?.name ?? 'Human'} {activeGender} {charClass.name})
              </div>
            )}
          </div>
          {startingKit.equipped.length > 0 && (
            <div className="px-3 py-2 bg-gray-900/60 border-t border-gray-800 flex flex-wrap gap-1">
              {startingKit.equipped.map((entry) => (
                <span
                  key={entry.id}
                  className="text-[10px] bg-emerald-950/50 text-emerald-200 px-1.5 py-0.5 rounded border border-emerald-700/40"
                >
                  {entry.name}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 flex flex-col gap-4">
          {/* Core Stats Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-gray-900/40 p-3 rounded-lg border border-gray-700">
              <h4 className="text-xs text-gray-500 uppercase font-bold mb-1">Primary Ability</h4>
              <div className="text-sky-200 font-semibold">{charClass.primaryAbility.join(' / ')}</div>
            </div>
            <div className="bg-gray-900/40 p-3 rounded-lg border border-gray-700">
              <h4 className="text-xs text-gray-500 uppercase font-bold mb-1">Saving Throws</h4>
              <div className="text-sky-200 font-semibold">{charClass.savingThrowProficiencies.join(' & ')}</div>
            </div>
          </div>

          {/* Proficiencies */}
          <div className="space-y-3">
            <div>
              <h4 className="text-sm text-amber-400 font-bold uppercase mb-1">Armor &amp; Weapons</h4>
              <p className="text-gray-300 text-sm">
                {[
                  ...charClass.armorProficiencies,
                  ...charClass.weaponProficiencies
                ].join(', ')}
              </p>
            </div>

            {charClass.skillProficienciesAvailable.length > 0 && (
              <div>
                <h4 className="text-sm text-amber-400 font-bold uppercase mb-1">
                  Skills (Choose {charClass.numberOfSkillProficiencies})
                </h4>
                <p className="text-gray-400 text-xs italic">
                  {charClass.skillProficienciesAvailable.map(id => id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, ' ')).join(', ')}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Description */}
      <div className="bg-gray-800/50 p-4 rounded-lg border border-gray-700 mb-6 flex-grow">
        <h3 className="text-lg font-cinzel text-sky-300 mb-2">Class Overview</h3>
        <p className="text-gray-300 text-sm leading-relaxed whitespace-pre-wrap">
          {charClass.description}
        </p>
      </div>
    </div>
  );
};
