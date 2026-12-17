/**
 * @file src/hooks/useAudio.ts
 * Custom hook for managing audio context and PCM audio playback.
 *
 * Manages persisted volume settings and handles audio context lifecycle.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 20:59:44
 * Dependents: App.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useRef, useCallback, useEffect } from 'react';
import { useLocalStorage } from './useLocalStorage';
import { audioSettingsSchema, DEFAULT_AUDIO_SETTINGS, type AudioSettings } from '../systems/audio/audioSettings';

const AUDIO_CONTEXT_SAMPLE_RATE = 24000;
const PCM_AUDIO_SAMPLE_RATE = 24000;
const PCM_AUDIO_BIT_DEPTH = 16;
const PCM_NORMALIZATION_FACTOR = 32768.0;
const NUMBER_OF_CHANNELS = 1;

type AddMessageFn = (text: string, sender?: 'system' | 'player' | 'npc') => void;

export function useAudio(addMessage: AddMessageFn) {
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  // Only the newest valid speech clip may play; earlier clips are stopped and
  // detached on replacement, cleanup, or a protected start failure.
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);

  // Persist audio settings with validation
  const [audioSettings, setAudioSettings] = useLocalStorage<AudioSettings>(
    'aralia_audio_settings',
    DEFAULT_AUDIO_SETTINGS,
    { schema: audioSettingsSchema }
  );

  // Update gain node when volume changes
  useEffect(() => {
    if (gainNodeRef.current && audioContextRef.current) {
      const targetVolume = audioSettings.isMuted ? 0 : audioSettings.volume;
      gainNodeRef.current.gain.setValueAtTime(targetVolume, audioContextRef.current.currentTime);
    }
  }, [audioSettings.volume, audioSettings.isMuted]);

  // Handle tab visibility changes to save CPU/battery
  // When the user switches to a different tab, suspend the audio context
  // When they return, resume it so audio can play again
  useEffect(() => {
    const handleVisibilityChange = () => {
      // Check if the audio context exists
      if (!audioContextRef.current) return;

      // If the tab is hidden (user switched away), suspend audio processing to save resources
      if (document.hidden) {
        // The suspend() method pauses audio processing but keeps the context alive
        // This saves CPU/battery when the tab is in the background
        if (audioContextRef.current.state === 'running') {
          audioContextRef.current.suspend().catch(e =>
            console.error('Error suspending AudioContext:', e)
          );
        }
      } else {
        // If the tab is visible again (user came back), resume audio processing
        if (audioContextRef.current.state === 'suspended') {
          audioContextRef.current.resume().catch(e =>
            console.error('Error resuming AudioContext:', e)
          );
        }
      }
    };

    // Listen for visibility changes (tab switching, minimizing window, etc.)
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Cleanup: remove the event listener when the component unmounts
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []); // Empty dependency array means this runs once on mount

  // Ambient music and biome-based sound layers are tracked in Agora task agora-d1c7.15 (pending asset sourcing).
  // Currently, audio playback is dedicated to streaming text-to-speech (TTS) PCM audio.
  const playPcmAudio = useCallback(
    async (base64PcmData: string) => {
      if (!audioContextRef.current) {
        try {
          audioContextRef.current = new AudioContext({ sampleRate: AUDIO_CONTEXT_SAMPLE_RATE });
          // Create a global gain node for volume control
          gainNodeRef.current = audioContextRef.current.createGain();
          gainNodeRef.current.connect(audioContextRef.current.destination);

          // Apply initial volume
          const targetVolume = audioSettings.isMuted ? 0 : audioSettings.volume;
          gainNodeRef.current.gain.value = targetVolume;

        } catch (e) {
          // A half-built context must not block later speech attempts.
          const partialContext = audioContextRef.current;
          audioContextRef.current = null;
          gainNodeRef.current = null;
          if (partialContext && partialContext.state !== 'closed') {
            partialContext.close().catch(error => console.error('Error closing AudioContext: ', error));
          }
          console.error('Error creating AudioContext: ', e);
          addMessage(
            `(Audio playback not available: ${
              e instanceof Error ? e.message : String(e)
            })`,
            'system',
          );
          return;
        }
      }
      const audioContext = audioContextRef.current;
      const gainNode = gainNodeRef.current;

      if (!audioContext || !gainNode) return;

      try {
        const pcmString = atob(base64PcmData);
        const pcmDataBuffer = new ArrayBuffer(pcmString.length);
        const pcmDataView = new Uint8Array(pcmDataBuffer);
        for (let i = 0; i < pcmString.length; i++) {
          pcmDataView[i] = pcmString.charCodeAt(i);
        }

        const pcmFloat32Data = new Float32Array(
          pcmDataBuffer.byteLength / (PCM_AUDIO_BIT_DEPTH / 8),
        );
        const dataView = new DataView(pcmDataBuffer);
        for (let i = 0; i < pcmFloat32Data.length; i++) {
          const sample = dataView.getInt16(i * (PCM_AUDIO_BIT_DEPTH / 8), true);
          pcmFloat32Data[i] = sample / PCM_NORMALIZATION_FACTOR;
        }
        const audioBuffer = audioContext.createBuffer(
          NUMBER_OF_CHANNELS,
          pcmFloat32Data.length,
          PCM_AUDIO_SAMPLE_RATE,
        );
        audioBuffer.copyToChannel(pcmFloat32Data, 0);
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;

        // Connect source -> GainNode -> Destination
        source.connect(gainNode);

        source.onended = () => {
          try { source.disconnect(); } catch { /* Already detached. */ }
          // A late ended event from a replaced clip must not clear its successor.
          if (activeSourceRef.current === source) activeSourceRef.current = null;
        };

        try {
          source.start();
        } catch (startError) {
          // A clip that never started leaves the current playback untouched.
          source.onended = null;
          try { source.disconnect(); } catch { /* Not connected. */ }
          throw startError;
        }

        const previous = activeSourceRef.current;
        activeSourceRef.current = source;
        if (previous && previous !== source) {
          try { previous.stop(); } catch { /* Already ended or stopped. */ }
          try { previous.disconnect(); } catch { /* Already detached. */ }
        }
      } catch (error) {
        console.error('Failed to play PCM audio:', error);
        addMessage(
          `(Error playing synthesized speech: ${
            error instanceof Error ? error.message : String(error)
          })`,
          'system',
        );
      }
    },
    [addMessage, audioSettings.volume, audioSettings.isMuted]
  );

  const cleanupAudioContext = useCallback(() => {
    const source = activeSourceRef.current;
    activeSourceRef.current = null;
    if (source) {
      // Refs are cleared first so an ended event cannot reach newer playback.
      source.onended = null;
      try { source.stop(); } catch { /* Already ended or stopped. */ }
      try { source.disconnect(); } catch { /* Already detached. */ }
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    gainNodeRef.current = null;
    if (context && context.state !== 'closed') {
      context.close().catch(e => console.error("Error closing AudioContext: ", e));
    }
  }, []);

  const setVolume = useCallback((volume: number) => {
    setAudioSettings(prev => ({ ...prev, volume: Math.max(0, Math.min(1, volume)) }));
  }, [setAudioSettings]);

  const toggleMute = useCallback(() => {
    setAudioSettings(prev => ({ ...prev, isMuted: !prev.isMuted }));
  }, [setAudioSettings]);

  // Ambient sound keeps its own level while sharing the saved mute choice.
  const setAmbientVolume = useCallback((ambientVolume: number) => {
    if (!Number.isFinite(ambientVolume)) return;
    setAudioSettings(prev => ({ ...prev, ambientVolume: Math.max(0, Math.min(1, ambientVolume)) }));
  }, [setAudioSettings]);

  return {
    playPcmAudio,
    cleanupAudioContext,
    volume: audioSettings.volume,
    isMuted: audioSettings.isMuted,
    ambientVolume: audioSettings.ambientVolume,
    setVolume,
    setAmbientVolume,
    toggleMute
  };
}
