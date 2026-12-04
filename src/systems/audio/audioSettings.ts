/**
 * Define the saved speech and ambient volume settings in one place.
 * The ambient default lets settings saved before biome sound keep their speech
 * volume and mute choice when the new field is absent.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 20:59:44
 * Dependents: hooks/useAudio.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { z } from 'zod';

export const audioSettingsSchema = z.object({
  volume: z.number().min(0).max(1),
  isMuted: z.boolean().default(false),
  ambientVolume: z.number().min(0).max(1).default(0.35),
});
export type AudioSettings = z.infer<typeof audioSettingsSchema>;
export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  volume: 1,
  isMuted: false,
  ambientVolume: 0.35,
};
