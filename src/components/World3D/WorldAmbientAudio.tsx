/**
 * Read the scene's existing ground and player-foot feed for biome sound.
 * The App audio owner supplies saved settings through context. This component
 * does not move the player or write game state. Underground entry uses cave
 * sound even while the exterior ground remains mounted behind the dungeon.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 21:10:37
 * Dependents: None (Orphan)
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useEffect, useState } from 'react';
import { useAudioControls } from '../../context/AudioControlsContext';
import { useAmbientAudio } from '../../hooks/useAmbientAudio';
import { ambientBiomeAtFoot } from '../../systems/audio/ambientGroundBiome';
import { getWorldGround, getWorldPlayer, onWorldGround, onWorldPlayer } from './water/worldGroundHook';

interface WorldAmbientAudioProps {
  fallbackBiomeId: string;
  underground?: boolean;
}

export default function WorldAmbientAudio({ fallbackBiomeId, underground = false }: WorldAmbientAudioProps) {
  const audio = useAudioControls();
  const [footBiome, setFootBiome] = useState<string | null>(null);
  useEffect(() => {
    if (!audio || underground) { setFootBiome(null); return; }
    const update = () => setFootBiome(ambientBiomeAtFoot(getWorldGround()?.ground ?? null, getWorldPlayer()));
    const stopGround = onWorldGround(update), stopFoot = onWorldPlayer(update);
    update();
    return () => { stopGround(); stopFoot(); };
    // Only provider presence matters here; volume changes do not replace feeds.
  }, [!!audio, underground]);
  useAmbientAudio(underground ? 'cave' : footBiome ?? fallbackBiomeId,
    audio ?? { ambientVolume: 0.35, isMuted: false }, !!audio);
  return null;
}
