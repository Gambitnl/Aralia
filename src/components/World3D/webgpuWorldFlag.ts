/**
 * The new world water is the default (user decision, 2026-11-06). Keep the
 * previous world renderer/water when WebGPU startup is unavailable or fails;
 * gpu=0 remains an explicit comparison switch.
 *
 * Resolve once BEFORE dependent modules choose their materials. The prepared
 * device is reused by the real renderer, avoiding a second device request that
 * could disagree with the first. No game state or saved source is changed.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 06/11/2026, 19:57:38
 * Dependents: components/World3D/FarShells.tsx, components/World3D/InteriorLights.tsx, components/World3D/OccupantFigure.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/SceneCast.tsx, components/World3D/VolumeGroundBubble.tsx, components/World3D/World3DLighting.tsx, components/World3D/World3DScene.tsx, components/World3D/sky/TakramSkySystem.tsx, components/World3D/vegetation/GrassLayer.tsx, components/World3D/vegetation/VegetationTreeField.tsx
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { prepareWorldGraphics } from './worldGraphicsStartup';

export const WEBGPU_WORLD_DEFAULT = true;

const startup = await prepareWorldGraphics(
  typeof window === 'undefined' ? '' : window.location.search,
  typeof navigator === 'undefined' ? undefined : navigator.gpu,
);

export function isWebGpuWorldEnabled(): boolean {
  return startup.backend === 'webgpu';
}

export function preparedWorldGpuDevice(): GPUDevice | undefined {
  return startup.backend === 'webgpu' ? startup.device : undefined;
}

export function worldGraphicsFallbackReason(): string | null {
  return startup.backend === 'webgl' ? startup.reason : null;
}
