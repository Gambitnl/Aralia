// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 27/02/2026, 09:26:37
 * Dependents: CharacterCreator.tsx
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * @file AgeSelection.tsx
 * Allows players to select their character's age, with race-appropriate age ranges.
 * 
 * CHANGE LOG:
 * 2026-02-27 09:24:00: [Pruning] Removed unused 'motion' import from 
 * 'framer-motion' and unused 'SectionTitle' from '../ui/Typography' to 
 * resolve ESLint warnings.
 */
import React, { useState, useEffect } from 'react';
import { Race } from '../../types';
import { CreationStepLayout } from './ui/CreationStepLayout';
import { SubsectionTitle, BodyText, Label, Description } from '../ui/Typography';
import {
  getAgeDataForRace,
  type AgeCategory,
  type RaceAgeData,
} from '../../systems/character/characterAssembly';

interface AgeSelectionProps {
  selectedRace: Race | null;
  currentAge: number;
  onAgeChange: (age: number) => void;
  onNext: () => void;
  onBack: () => void;
}

type AgeCategoryWithName = AgeCategory & { name: string };

const getAgeCategory = (age: number, ageData: RaceAgeData): AgeCategoryWithName => {
  if (age <= ageData.categories.child.max) return { name: 'Child', ...ageData.categories.child };
  if (age <= ageData.categories.adolescent.max) return { name: 'Adolescent', ...ageData.categories.adolescent };
  if (age <= ageData.categories.adult.max) return { name: 'Adult', ...ageData.categories.adult };
  if (age <= ageData.categories.middleAged.max) return { name: 'Middle-aged', ...ageData.categories.middleAged };
  return { name: 'Elderly', ...ageData.categories.elderly };
};

const AgeSelection: React.FC<AgeSelectionProps> = ({
  selectedRace,
  currentAge,
  onAgeChange,
  onNext,
  onBack,
}) => {
  const [ageInput, setAgeInput] = useState(currentAge.toString());

  // Share the exact same normalized race lifespan table as character assembly.
  const ageData = getAgeDataForRace(selectedRace?.id ?? 'human');
  const ageCategory = getAgeCategory(parseInt(ageInput) || currentAge, ageData);

  useEffect(() => {
    setAgeInput(currentAge.toString());
  }, [currentAge]);

  const handleAgeChange = (value: string) => {
    setAgeInput(value);
    const numValue = parseInt(value);
    if (!isNaN(numValue) && numValue >= ageData.min && numValue <= ageData.max) {
      onAgeChange(numValue);
    }
  };

  const handleSubmit = () => {
    const age = parseInt(ageInput);
    if (age >= ageData.min && age <= ageData.max) {
      onNext();
    }
  };

  const isValidAge = parseInt(ageInput) >= ageData.min && parseInt(ageInput) <= ageData.max;

  return (
    <CreationStepLayout
      title="Age Selection"
      onBack={onBack}
      onNext={handleSubmit}
      canProceed={isValidAge}
    >
      <div className="mb-6 max-w-2xl mx-auto">
        <BodyText className="text-center mb-4">
          Choose your {selectedRace?.name}{"'"}s age. Age affects ability scores, size, hit points, and armor class.
        </BodyText>

        <div className="bg-gray-700/50 p-4 rounded-lg mb-6 border border-gray-600">
          <SubsectionTitle className="text-amber-400 mb-2">Age Range for {selectedRace?.name}s</SubsectionTitle>
          <BodyText className="mb-2">
            Total lifespan: {ageData.min}-{ageData.max} years
          </BodyText>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm text-gray-300">
            <div><strong>Child:</strong> {ageData.min}-{ageData.categories.child.max}y</div>
            <div><strong>Adolescent:</strong> {ageData.categories.child.max + 1}-{ageData.categories.adolescent.max}y</div>
            <div><strong>Adult:</strong> {ageData.categories.adolescent.max + 1}-{ageData.categories.adult.max}y</div>
            <div><strong>Middle-aged:</strong> {ageData.categories.adult.max + 1}-{ageData.categories.middleAged.max}y</div>
            <div><strong>Elderly:</strong> {ageData.categories.middleAged.max + 1}-{ageData.max}y</div>
          </div>
        </div>

        {ageCategory && (
          <div className={`p-4 rounded-lg mb-6 border ${
            ageCategory.statPenalty === 0
              ? 'bg-green-900 bg-opacity-30 border-green-800'
              : 'bg-orange-900 bg-opacity-30 border-orange-800'
          }`}>
            <SubsectionTitle className="text-gray-200 mb-2">
              Current Age Category: <span className={`font-bold ${
                ageCategory.statPenalty === 0 ? 'text-green-400' : 'text-orange-400'
              }`}>
                {ageCategory.name}
              </span>
            </SubsectionTitle>
            <div className="text-sm text-gray-300 space-y-1">
              {ageCategory.sizeModifier && (
                <p><strong>Size:</strong> {ageCategory.sizeModifier} (normally {selectedRace?.traits.find(t => t.includes('Size:'))?.split(':')[1]?.trim() || 'Medium'})</p>
              )}
              <p><strong>Ability Scores:</strong> {ageCategory.statPenalty >= 0 ? '+' : ''}{ageCategory.statPenalty} to all (Strength, Dexterity, Constitution, Intelligence, Wisdom, Charisma)</p>
              <p><strong>Hit Points:</strong> Recalculated based on modified Constitution</p>
              <p><strong>Armor Class:</strong> Recalculated if Dexterity is modified</p>
              <Description className="mt-2 p-2 bg-black bg-opacity-30 rounded text-gray-300">
                {ageCategory.statPenalty === 0
                  ? "✅ Adult characters have full ability scores and are at peak physical/mental condition."
                  : ageCategory.statPenalty === -1
                  ? "⚠️ This age applies -1 to all ability scores, representing reduced physical/mental capabilities."
                  : "⚠️ This age applies -2 to all ability scores, representing significantly reduced capabilities."
                }
              </Description>
            </div>
          </div>
        )}

        <div className="flex flex-col items-center space-y-4">
          <Label className="text-lg font-medium text-gray-300">
            Character Age (years):
          </Label>

          <input
            id="age"
            type="number"
            value={ageInput}
            onChange={(e) => handleAgeChange(e.target.value)}
            min={ageData.min}
            max={ageData.max}
            className="w-32 px-4 py-2 bg-gray-900 border border-gray-600 rounded-lg text-center text-lg font-semibold text-white focus:ring-2 focus:ring-amber-500 focus:border-amber-500 placeholder-gray-500"
          />

          {!isValidAge && ageInput && (
            <p className="text-red-400 text-sm">
              Age must be between {ageData.min} and {ageData.max} years
            </p>
          )}
        </div>
      </div>
    </CreationStepLayout>
  );
};

export default AgeSelection;
