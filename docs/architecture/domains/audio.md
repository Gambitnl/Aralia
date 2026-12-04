# Audio

Verified: 2026-11-07

## Current state

`src/hooks/useAudio.ts` plays text-to-speech PCM audio. It stores speech volume, ambient volume, and mute settings in `aralia_audio_settings`. The ambient volume defaults to 0.35 for older saved settings. No ambient loop assets are installed yet. The new ambient player is not mounted in the game.

## Source implementation and checks

`scripts/audio/generateAmbientLoops.py` uses a local MOSS model snapshot. It records exact model and code revisions, fixed seeds, prompts, output hashes, and seam measurements. It joins a three-second tail and head overlap, then rotates the result to keep a continuous wrap. A 30-second generated clip produces a 27-second loop. It normalizes to -23 dB RMS and refuses silent, non-finite, short, or clipping input. Numeric fixtures passed. No model inference or listening review has run.

`src/systems/audio/ambientBiomes.ts` uses the existing biome family catalog. `ambientBus.ts` holds the separate ambient volume bus, lazy decoded buffer cache, 2.5-second fades, input gate, and hidden-tab suspension. It rejects stale loads after travel or disposal and keeps the current loop when the next load fails. The caller must call `unlock()` from a player input. Game wiring and final menu placement remain open.

`src/hooks/useAmbientAudio.ts` owns the bus and its browser input and visibility listeners. It accepts trusted input only, keeps a retry path after a failed load, and releases sources and listeners on unmount. In development it exposes `window.__araliaAmbient`. A loop change logs the requested biome, selected family, and file once.

`WorldAmbientAudio.tsx` reads the existing scene ground and player-foot publications. It samples the biome at the rendered foot and uses cave sound during underground entry. The retained entry biome is a fallback while no ground foot is available. `AudioControlsContext.tsx` shares the App audio hook's settings. `AmbientVolumeControl.tsx` supplies a labeled range control and a shared mute button. These game-facing components are staged; the App provider and world mounts are not connected yet. They must be connected when the approved assets are ready.

Fifteen focused Vitest tests passed for biome routing, input gating, fades, rapid changes, stale loads, load retry, mute, tab visibility, disposal, and saved settings compatibility. Scoped typecheck passed for the four bus and mapping files and the three hook and settings files, with zero errors and zero suppressed errors. One scoped dependency header pass updated only the four changed source modules. Final integrated checks remain open.

Thirteen more focused tests passed for ground-foot sampling, trusted input and listener cleanup, actual control persistence through the audio hook, world-foot biome changes, and underground entry and exit. The nine integration and test files passed scoped typecheck with zero errors and zero suppressed errors. The isolated control preview rendered at desktop size and at 390 pixels wide with no horizontal overflow. Keyboard volume adjustment and mute worked. This preview used temporary in-memory settings and loaded no game or audio. It does not prove final Controls menu placement or live sound. Captures were viewed inline because the browser tool refused to save through the scratch junction; no image was saved outside scratch. The preview had one unrelated favicon 404 and no component error.

## Approved ambient sound

Agora task `agora-d1c7.15` owns this work. The owner approved AI-made sound on 2026-11-06. In this chat, the owner approved MOSS-SoundEffect v2.0 and 11 loops on 2026-11-07.

Use one loop for each family: forest, plains, wetland, jungle, coastal, desert, mountain, tundra, volcanic, and blight. Use a cave loop for cave and dungeon. Ocean uses the coastal loop.

The model source is <https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0>. Its model card states Apache 2.0 and a maximum clip length of 30 seconds. The repository lists 11.2 GB of files. Record the exact model revision, prompts, seeds, and processing settings with the final audio files.

Check all dependency download sizes before download. Use an isolated Python 3.12 environment and model cache under `G:/AraliaScratch/ambient-audio/`. Keep the existing Python 3.10 environment unchanged. The Python 3.12.10 installer is 26,964,224 bytes. The Windows Python 3.12 PyTorch 2.9.0 CUDA 12.8 wheel is 2,860,231,824 bytes. These are individual file sizes, not a full dependency total. Python download approval and the complete dependency size check remain pending.

## Required playback and proof

Load and cache each loop on first use. Start Web Audio only after a player input. Use looping audio buffers and a separate ambient volume bus. Fade between biome loops. The mute control must also mute ambient sound. Store ambient volume with a default so old saved settings remain valid.

Check the biome at the player's actual ground position. A retained entry cell alone does not prove that walking uses the correct loop.

Check loop seams with measurements and listening. Verify volume persistence, input gating, biome changes, and hidden-tab behavior. Focused tests, rendered controls, audio listening, and live game proof are separate claims. The focused source tests passed; integrated playback, rendered controls, final asset seam checks, and listening remain open. Open the 3D game only when at least 6 GB of memory is free. Do not change a current campaign or teleport a player for proof without current authorization.

Commit only this task's files on `master`. Do not push. The orchestrator pushes after the owner listens.
