/**
 * Set ambient volume from the existing Controls menu and mute all game audio.
 * The App audio hook owns persistence; this control holds no duplicate values.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 21:10:37
 * Dependents: None (Orphan)
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useId } from 'react';
import { useAudioControls } from '../../context/AudioControlsContext';
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

export default function AmbientVolumeControl() {
  const audio = useAudioControls();
  const id = useId();
  if (!audio) return null;
  return <div className="border-b border-slate-600 px-3 py-2 text-slate-100"
    onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-sm">Ambient sound</label>
      <output htmlFor={id} className="text-xs tabular-nums">{Math.round(audio.ambientVolume * 100)}%</output>
    </div>
    <input id={id} type="range" min="0" max="1" step="0.01" value={audio.ambientVolume}
      className={`my-2 block w-full accent-sky-300 ${BTN_FOCUS_VISIBLE}`}
      onChange={event => audio.setAmbientVolume(Number(event.target.value))} />
    <button type="button" aria-pressed={audio.isMuted} onClick={audio.toggleMute}
      className={`rounded border border-slate-500 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 ${BTN_FOCUS_VISIBLE}`}>
      {audio.isMuted ? 'Unmute all sound' : 'Mute all sound'}
    </button>
  </div>;
}
