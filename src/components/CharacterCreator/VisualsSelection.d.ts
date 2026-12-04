/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 11/03/2026, 20:48:26
 * Dependents: CharacterCreator.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
/**
 * @file src/components/CharacterCreator/VisualsSelection.tsx
 * The creator's Appearance step (race appearance customizer, 2026-11-05):
 * the player shapes the same 3D body the game renders. Rows come from the
 * race's appearance options; the chosen look is an EntityAppearance on the
 * creator state. See the .tsx header for the full context.
 */
import React from 'react';
import { CharacterVisualConfig } from '../../services/CharacterAssetService';
import { Race, Class as CharClass } from '../../types';
import type { EntityAppearance } from '../../systems/entities3d/types';
interface VisualsSelectionProps {
    visuals: CharacterVisualConfig;
    onVisualsChange: (visuals: Partial<CharacterVisualConfig>) => void;
    appearance: EntityAppearance;
    onAppearanceChange: (look: Partial<EntityAppearance>) => void;
    /** The race selected in Step 1. Decides every option on this screen. */
    selectedRace: Race | null;
    /** The class when already chosen; its kit dresses the preview. */
    selectedClass: CharClass | null;
    onNext: () => void;
    onBack: () => void;
}
declare const VisualsSelection: React.FC<VisualsSelectionProps>;
export default VisualsSelection;
