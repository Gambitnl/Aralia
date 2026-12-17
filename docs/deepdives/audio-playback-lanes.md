# Audio playback lanes: owners, speech overlap fix, and unverified audibility

Board task: agora-0519.25 (campaign agora-0519). 2026-12-17, deepseek-audio-lanes-0519.
Read-only research for this documentation slice; the code change in Finding 3 was a separate local slice under the same task. No commit or push was performed.
Planning surfaces: domain doc [audio.md](../architecture/domains/audio.md); related gap row GG-30 in [GLOBAL_GAPS.md](../projects/GLOBAL_GAPS.md) (ambient music/biome sound owning project, untriaged); no dedicated audio playback topic exists in `public/planmap/topics.json`.

## 1. Verdict

There is no duplicated playback engine: the only two `AudioContext` owners in `src/` are [useAudio.ts](../../src/hooks/useAudio.ts) (speech PCM, 24 kHz) and [ambientBus.ts](../../src/systems/audio/ambientBus.ts) (biome loop bus); [ttsService.ts](../../src/services/ttsService.ts) only synthesizes speech data, and no music or direct HTML-audio player exists. They share one saved settings object whose global mute reaches both lanes, while only ambient volume is exposed in the Controls UI.

The confirmed lifecycle defect (overlapping speech clips because no source handle was retained) is fixed locally in `useAudio.ts` and covered by mocked-Web-Audio tests. Ambient wiring is mounted in the 3D world, but no ambient `.ogg` files are tracked, so ambient playback currently fails cleanly on fetch; browser autoplay behavior and real-game audible playback remain unverified.

## 2. Inventory

| Owner | Role and reachability |
| --- | --- |
| [src/hooks/useAudio.ts](../../src/hooks/useAudio.ts):36–235 | Speech PCM playback (`playPcmAudio`), shared `aralia_audio_settings` persistence, gain node, visibility suspend/resume, context cleanup. App.tsx is its only hook caller. |
| [src/systems/audio/ambientBus.ts](../../src/systems/audio/ambientBus.ts):51–199 | Separate `AudioContext` + master gain for biome loops; lazy context creation, buffered decode cache, 2.5 s fades, stale-load rejection, hidden-tab suspend, dispose. |
| [src/systems/audio/ambientBiomes.ts](../../src/systems/audio/ambientBiomes.ts):23–40 | Biome-family mapping and `/assets/audio/ambient/<family>.ogg` URL. |
| [src/systems/audio/ambientGroundBiome.ts](../../src/systems/audio/ambientGroundBiome.ts):29–35 | Samples the biome under the actual player foot position. |
| [src/systems/audio/audioSettings.ts](../../src/systems/audio/audioSettings.ts):25–35 | Zod schema + defaults for `volume`, `isMuted`, `ambientVolume` (default 0.35). |
| [src/hooks/useAmbientAudio.ts](../../src/hooks/useAmbientAudio.ts):30–95 | Owns one `AmbientBus` per mount; trusted pointer/keydown unlock, visibility listener, family and volume sync. |
| [src/components/World3D/WorldAmbientAudio.tsx](../../src/components/World3D/WorldAmbientAudio.tsx):35–49 | Reads scene ground/foot feeds and passes `cave` underground; mounted at [World3DWrapper.tsx](../../src/components/World3D/World3DWrapper.tsx):2535–2538. |
| [src/context/AudioControlsContext.tsx](../../src/context/AudioControlsContext.tsx):25–32 | Context contract: `ambientVolume`, `isMuted`, `setAmbientVolume`, `toggleMute`. No speech `volume`/`setVolume`. |
| [src/components/World3D/AmbientVolumeControl.tsx](../../src/components/World3D/AmbientVolumeControl.tsx):26–44 | Ambient slider + global "Mute all sound" button; rendered in `HUDControlPanel.tsx:144`. |
| [src/services/ttsService.ts](../../src/services/ttsService.ts):48–113 | Gemini TTS synthesis only; returns base64 audio data, plays nothing. |
| [src/hooks/actions/handleNpcInteraction.ts](../../src/hooks/actions/handleNpcInteraction.ts):706–715 and [handleOracle.ts](../../src/hooks/actions/handleOracle.ts):77–87 | Production TTS call sites: synthesize then `await playPcmAudio(...)`. |
| [src/hooks/__tests__/useAudio.test.tsx](../../src/hooks/__tests__/useAudio.test.tsx) | New focused mocked-Web-Audio suite (10 tests) for speech playback ownership. |
| [src/App.tsx](../../src/App.tsx):171–184, 408 | Creates `useAudio`, builds `audioControls`, provides `AudioControlsContext` around the app. |

Grep of `src/` for `new AudioContext`, `new Audio(`, `HTMLAudioElement`, `howler`, `speechSynthesis`, `<audio`, `OscillatorNode`, and `AudioWorklet` finds only `useAudio.ts:100` and `ambientBus.ts:92`. `DesignPreview` has no audio lane; no `useAudio` tests existed before this slice.

## 3. Findings

1. **Speech call path and prior overlap defect.** Production path: `App.tsx:171-178` passes `playPcmAudio` into `useGameActions.ts:113` (`processAction`), then `actionHandlers.ts:150-184` (`:181` talk, `:184` Oracle), then `handleNpcInteraction.ts:706-715` / `handleOracle.ts:77-87`, which `await synthesizeSpeech` (network) and then `await playPcmAudio(data)`. Before the fix, `playPcmAudio` created a fresh `AudioBufferSourceNode` per call and started it without storing a handle; `processAction`'s loading gate is cleared in `finally` (`useGameActions.ts:257-265`) as soon as `playPcmAudio` resolves, which happened right after `source.start()` while the clip was still audible. A second talk/Oracle action could therefore start a second clip alongside the first.

2. **Ambient lane is mounted and gated; wires to real world feeds.** `World3DWrapper.tsx:2535-2538` mounts `WorldAmbientAudio` with `fallbackBiomeId="plains"` and `underground={Boolean(activeDungeonEntry)}`; `App.tsx:408` supplies `AudioControlsContext`. `useAmbientAudio.ts:36-84` creates the bus without any `AudioContext` until a trusted pointer/keydown calls `unlock()` (`:61-75`), tracks `visibilitychange`, and `dispose()` on unmount. `ambientBus.ts:88-102` creates/resumes the context only from `unlock()`; `:104-184` handles family changes, cached decode, fades and stale loads. Ambient tests exist for these behaviors (`ambientBus.test.ts`, `ambientBiomes.test.ts`, `ambientGroundBiome.test.ts`, `audioSettings.test.ts`, `useAmbientAudio.test.tsx`, `WorldAmbientAudio.test.tsx`, `AmbientVolumeControl.test.tsx`).

3. **Local overlapping-speech fix (2026-12-17, `useAudio.ts` only).** New `activeSourceRef` (`useAudio.ts:41`) tracks the newest valid clip. `source.onended` (`:160-164`) disconnects the source and clears the ref only when `activeSourceRef.current === source`, so a late ended event from a replaced or closed clip cannot clear its successor. A failed `start()` (`:166-173`) nulls the handler, detaches the failed source, and rethrows into the existing error path without disturbing the current clip. After a successful start, the previous source is stopped and disconnected only then (`:175-180`), so a decode/start failure never silences a valid clip already playing. `cleanupAudioContext` (`:194-209`) clears refs first, detaches and stops the owned source, and closes the context; repeated cleanup is a no-op. A half-built context (for example `createGain` failure) is closed and refs cleared (`:109-125`) so later speech can retry. Mute/volume gain behavior (`:51-56`, `:106-107`, `:211-217`), the async caller contract (still resolves after `start()`, not clip end), exports/imports, ambient code and UI were not changed.

4. **Fix verification (mocked Web Audio only).** `src/hooks/__tests__/useAudio.test.tsx` passes **10/10**: one clip/caller contract; replacement plus late-ended guard; natural ended cleanup; newer decode failure keeps current clip; failed start detaches and keeps current clip; throw-on-stop during replacement/cleanup; cleanup/repeated cleanup/late-ended handler after fresh playback; saved mute + ambient settings behavior; unavailable `AudioContext` and recovery; partial gain-setup failure closes context and retries. Adjacent `AmbientVolumeControl.test.tsx` (3) + `useAmbientAudio.test.tsx` (4) passed **7/7**. `npm run typecheck:files -- src/hooks/useAudio.ts src/hooks/__tests__/useAudio.test.tsx` reported **0 in-scope errors** (7 pre-existing suppressed errors in 2 imported files). No browser, real audio device, paid TTS call or service restart was used.

5. **Ambient assets are absent despite mounted wiring.** `ambientBiomes.ts:38-40` builds `${baseUrl}assets/audio/ambient/${family}.ogg`. At this revision, `git ls-files "*.ogg"` is empty and no `public/assets/audio` directory is tracked. On unlock, `ambientBus.ts:130-140` fetches and decodes the loop; a failed fetch reports `state.error` and keeps the input retry path (`useAmbientAudio.ts:65-70`). Therefore the ambient lane cannot produce sound in the current normal game even though the bus, biome selection, controls and mount are in place. The 11 approved loop families and generation constraints remain documented in [audio.md](../architecture/domains/audio.md) under `agora-d1c7.15`; no asset was added here.

6. **Shared mute is consistent; speech volume is unreachable in the UI.** `audioSettings.ts:25-35` persists `volume`, `isMuted`, `ambientVolume` in `aralia_audio_settings`. `useAudio` applies `isMuted` to the speech gain (`useAudio.ts:51-56`, `:106-107`) and `useAmbientAudio.ts:92-94` passes the same `isMuted` into `AmbientBus.setVolume`, which ramps the ambient master gain (`ambientBus.ts:79-86`). However `App.tsx:171-184` destructures and exposes only `ambientVolume/isMuted/setAmbientVolume/toggleMute`; `AudioControlsContext.tsx:25-32` has no speech `volume`/`setVolume`; `AmbientVolumeControl.tsx:33-41` is the only volume slider and edits ambient volume only. The speech `volume` value remains persisted and used by gain, but has no production UI path to change it.

7. **Drift corrected in the domain doc.** [audio.md](../architecture/domains/audio.md) previously stated the ambient player was not mounted and the App provider/world mounts were not connected, dated `Verified: 2026-11-07`. That contradicted `App.tsx:408` and `World3DWrapper.tsx:2535-2538`. This slice updated only those factual statements, the Verified date, and a short note on the speech ownership fix/tests; existing ambient approvals, history and remaining-proof notes were preserved.

8. **Unverified claims (do not treat as proven).** (a) Browser autoplay behavior: `playPcmAudio` creates its `AudioContext` in an async continuation after `synthesizeSpeech` and never calls `resume()` outside the `visibilitychange` handler (`useAudio.ts:61-92`); whether a browser leaves that context suspended (and speech queued silently) was not tested. (b) Real-game audible validation: no browser, TTS API call, ambient `.ogg` playback or listening test was run; the 10 tests use mocked Web Audio only. (c) Rendered UI behavior of the Controls menu was not re-verified in this slice.

## 4. Decisions for Remy

- **Keep two `AudioContext` owners or unify later.** Recommended: keep the separate speech and ambient contexts because their gates, buffers and lifecycle are distinct and both share the settings store; no source evidence shows duplicated playback authority. Unifying would require revalidating autoplay gating, ambient fades and speech cleanup together.
- **Speech volume control.** The persisted `volume` setting has no control surface; recommended option is to add `volume`/`setVolume` to `AudioControlsContext` and the Controls UI in a separate UI slice, or deliberately drop the unused setter/field in a future cleanup. This slice made no UI change.
- **Ambient assets.** Approve/source the 11 loop files under `public/assets/audio/ambient/` (tracked by `agora-d1c7.15`; related gap `GG-30`). Until then, keep the bus gated and treat missing ambient sound as expected state, not a wiring defect.
- **Autoplay resume.** Do not change behavior until browser proof exists; if a suspended-context case is demonstrated, the smallest follow-up is a guarded `resume()` when the speech context is suspended at playback start.

## 5. Follow-up work filed on the board

No new follow-up tasks were created by this documentation slice; `agora-0519.25` remains `in_progress` while the wider audit is open. Unfiled candidates: speech-volume UI wiring (or field cleanup), browser autoplay verification, ambient `.ogg` asset approval/sourcing, and an owned real-game audible check after assets exist.

## 6. Workflow gaps filed on the board

None.

## 7. Filed artifacts

This deepdive; the narrow correction in [audio.md](../architecture/domains/audio.md); the earlier local implementation files `src/hooks/useAudio.ts` and `src/hooks/__tests__/useAudio.test.tsx`. No Plan Map, gap registry, runtime, browser, asset or save edits. Agora checkpoint updated with documentation/test evidence.
