// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 27/02/2026, 09:26:51
 * Dependents: CharacterCreator.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * ARCHITECTURAL CONTEXT:
 * This component orchestrates the 'Class Selection' screen. It uses a 
 * SplitPaneLayout to allow players to browse a list of classes while 
 * viewing deep details (hit dice, proficiencies, etc.) in a side-car 
 * preview.
 *
 * Recent updates focus on 'UX Continuity' and 'Visual Feedback'.
 * - Added `getClassIcon` integration into the `SelectionListItem`. This 
 *   ensures that the class list is not just text, but a visual gallery 
 *   that builds familiarity with class icons before the player reaches 
 *   the final review screen.
 * - Refined the `effectiveClassId` logic to allow for an 'Implicit 
 *   Selection' of the first class in the sorted list, preventing a 
 *   blank right pane on first mount without requiring an additional 
 *   `useEffect` sweep.
 * 
 * @file src/components/CharacterCreator/Class/ClassSelection.tsx
 */
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Class as CharClass, Race } from '../../../types';
import { CreationStepLayout } from '../ui/CreationStepLayout';
import { SplitPaneLayout } from '../../ui/SplitPaneLayout';
import { ClassDetailPane } from './ClassDetailPane';
import { SelectionListItem } from '../../ui/SelectionList';
import { Button } from '../../ui/Button';
import { ClassIcon } from '../../../utils/classIcons';
import type { CharacterVisualConfig } from '../../../services/CharacterAssetService';
import type { EntityAppearance } from '../../../systems/entities3d/types';

interface ClassSelectionProps {
  classes: CharClass[];
  onClassSelect: (classId: string) => void;
  onBack: () => void;
  /** Optional active race, appearance and visuals from the creator so the
   * 3D class kit preview matches the hero's chosen species and body sex. */
  selectedRace?: Race | null;
  appearance?: EntityAppearance;
  visuals?: CharacterVisualConfig;
  onVisualsChange?: (visuals: Partial<CharacterVisualConfig>) => void;
  onAppearanceChange?: (look: Partial<EntityAppearance>) => void;
}

const ClassSelection: React.FC<ClassSelectionProps> = ({
  classes,
  onClassSelect,
  onBack,
  selectedRace = null,
  appearance,
  visuals,
  onVisualsChange,
  onAppearanceChange,
}) => {
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);

  const sortedClasses = [...classes].sort((a, b) => a.name.localeCompare(b.name));
  const defaultClassId = sortedClasses[0]?.id ?? null;
  // Avoid setState-in-effect by treating the first class as the implicit selection.
  const effectiveClassId = selectedClassId ?? defaultClassId;
  const selectedClass = sortedClasses.find(c => c.id === effectiveClassId) ?? null;

  const customNextButton = selectedClass ? (
    <Button
      variant="primary"
      onClick={() => onClassSelect(selectedClass.id)}
    >
      Confirm {selectedClass.name}
    </Button>
  ) : null;

  return (
    <CreationStepLayout
      title="Choose Your Class"
      onBack={onBack}
      customNextButton={customNextButton}
      bodyScrollable={false}
    >
      <SplitPaneLayout
        controls={
          <div className="space-y-2">
            {sortedClasses.map((charClass) => {
              // WHAT CHANGED: Integrated TW-D&D vector class icons.
              // WHY IT CHANGED: Vector SVG silhouettes provide crisp, high-detail
              // thematic recognition for each class in the selection list.
              return (
                <SelectionListItem
                  key={charClass.id}
                  label={charClass.name}
                  selected={effectiveClassId === charClass.id}
                  onClick={() => setSelectedClassId(charClass.id)}
                  icon={<ClassIcon name={charClass.name} className="w-4 h-4 text-amber-400/80 group-hover:text-amber-300" />}
                />
              );
            })}
          </div>
        }
        preview={
          selectedClass ? (
            <motion.div
              key={selectedClass.id}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2 }}
              className="h-full"
            >
              <ClassDetailPane
                charClass={selectedClass}
                onSelect={onClassSelect}
                selectedRace={selectedRace}
                appearance={appearance}
                visuals={visuals}
                onVisualsChange={onVisualsChange}
                onAppearanceChange={onAppearanceChange}
              />
            </motion.div>
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 italic">
              Select a class to view details
            </div>
          )
        }
      />
    </CreationStepLayout>
  );
};

export default ClassSelection;
