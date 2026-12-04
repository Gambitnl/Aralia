/**
 * Own biome sound for one mounted game world and release it when that world
 * closes. Trusted pointer or keyboard input opens the browser audio gate.
 * The caller supplies the actual biome and the App hook's saved settings.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 21:10:38
 * Dependents: components/World3D/WorldAmbientAudio.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useEffect, useRef } from 'react';
import { AmbientBus, type AmbientBusState } from '../systems/audio/ambientBus';
import { ambientFamilyForBiome } from '../systems/audio/ambientBiomes';

interface AmbientAudioSettings { ambientVolume: number; isMuted: boolean }
type AmbientProbe = AmbientBusState & { biome: string };

export function useAmbientAudio(biome: string | null, settings: AmbientAudioSettings, enabled = true) {
  const busRef = useRef<AmbientBus | null>(null);
  const biomeRef = useRef(biome);
  biomeRef.current = biome;
  const observeRef = useRef<((state: AmbientBusState) => void) | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let lastLog = '', lastError: string | null = null, probe: AmbientProbe | undefined;
    const target = window as Window & { __araliaAmbient?: AmbientProbe };
    const observe = (state: AmbientBusState) => {
      const requested = biomeRef.current;
      if (import.meta.env.DEV) {
        probe = { ...state, biome: requested ?? '' };
        target.__araliaAmbient = probe;
      }
      if (requested && state.family === ambientFamilyForBiome(requested)) {
        const key = `${requested}/${state.family}`;
        if (lastLog !== key) {
          console.info(`[ambient] biome=${requested} family=${state.family} loop=${state.file}`);
          lastLog = key;
        }
      }
      if (state.error && state.error !== lastError) console.warn(`[ambient] ${state.error}`);
      lastError = state.error;
    };
    const bus = new AmbientBus({ baseUrl: import.meta.env.BASE_URL, changed: observe });
    busRef.current = bus;
    observeRef.current = observe;
    void bus.setHidden(document.hidden);
    observe(bus.state);
    const removeInput = () => {
      document.removeEventListener('pointerdown', onInput, true);
      document.removeEventListener('keydown', onInput, true);
    };
    const onInput = (event: Event) => {
      if (!event.isTrusted) return;
      void bus.unlock().then(() => {
        // Keep the retry input path while a file or browser resume has failed.
        if (bus.state.contextState === 'running' && !bus.state.error) removeInput();
      });
    };
    const onVisibility = () => { void bus.setHidden(document.hidden); };
    document.addEventListener('pointerdown', onInput, true);
    document.addEventListener('keydown', onInput, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      removeInput();
      document.removeEventListener('visibilitychange', onVisibility);
      busRef.current = null;
      observeRef.current = null;
      if (import.meta.env.DEV && target.__araliaAmbient === probe) delete target.__araliaAmbient;
      void bus.dispose().catch(error => console.warn('[ambient] Audio close failed', error));
    };
  }, [enabled]);

  useEffect(() => {
    const bus = busRef.current;
    if (!bus) return;
    bus.setFamily(biome ? ambientFamilyForBiome(biome) : null);
    observeRef.current?.(bus.state);
  }, [biome, enabled]);
  useEffect(() => {
    busRef.current?.setVolume(settings.ambientVolume, settings.isMuted);
  }, [settings.ambientVolume, settings.isMuted, enabled]);
}
