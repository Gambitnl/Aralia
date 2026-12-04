/**
 * Share the existing audio hook's settings with the in-world controls.
 * App owns the saved values. A missing provider hides the control, so previews
 * and isolated 3D tools do not create a second settings store.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 21:10:37
 * Dependents: components/World3D/AmbientVolumeControl.tsx, components/World3D/WorldAmbientAudio.tsx
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { createContext, useContext } from 'react';

export interface AudioControls {
  ambientVolume: number;
  isMuted: boolean;
  setAmbientVolume: (volume: number) => void;
  toggleMute: () => void;
}
export const AudioControlsContext = createContext<AudioControls | null>(null);
export const useAudioControls = () => useContext(AudioControlsContext);
