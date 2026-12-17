/**
 * Choose the world's renderer before its materials are imported. New water
 * needs a real WebGPU device; unavailable adapters and failed device requests
 * select the existing WebGL world instead of leaving a blank scene.
 *
 * This only selects drawing. It does not load saves, move people, rebuild
 * terrain or change the river solver's resource-admission rules.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 06/11/2026, 19:57:38
 * Dependents: components/World3D/World3DScene.tsx, components/World3D/webgpuWorldFlag.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export type WorldGraphicsStartup =
  | { backend: 'webgpu'; device: GPUDevice }
  | { backend: 'webgl'; reason: 'requested' | 'unavailable' | 'startup-failed' };

/** Explicit comparison switches remain useful; an ordinary address uses new water. */
export function requestedWorldGraphics(search: string): 'webgpu' | 'webgl' {
  const value = new URLSearchParams(search).get('gpu');
  return value === '0' || value === 'false' ? 'webgl' : 'webgpu';
}

/** The old test reach remains explicit. Ordinary gameplay uses its own river. */
export function requestedWorldRiver(search: string, webgpuEnabled = true): 'world' | '1' | null {
  // The legacy world must keep its original land-detail and water path too;
  // merely requesting new water cannot activate its footprint on fallback.
  if (!webgpuEnabled) return null;
  const value = new URLSearchParams(search).get('riverSite');
  if (value === '0' || value === 'off' || value === 'false') return null;
  return value === '1' ? '1' : 'world';
}

/**
 * Normal gameplay on both WebGPU and WebGL needs canonical ground footing detail
 * around the player so lifted town plazas and roads conform to `groundSurfaceY`
 * instead of staying 0.39 m above walkable ground and burying characters' legs.
 * Only explicit `?groundDetail=coarse` or the isolated `?riverSite=1` test bed opts out.
 */
export function shouldUseCanonicalGroundDetail(
  search: string,
  riverSiteMode: 'world' | '1' | null,
): boolean {
  if (new URLSearchParams(search).get('groundDetail') === 'coarse') return false;
  if (riverSiteMode === '1') return false;
  return true;
}

/** Bounded startup also cleans up a device that arrives after its deadline. */
function beforeDeadline<T>(promise: Promise<T>, timeoutMs: number, late?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error('World graphics startup timed out.')); }, timeoutMs);
    promise.then(value => {
      if (expired) { late?.(value); return; }
      clearTimeout(timer);
      resolve(value);
    }, error => { clearTimeout(timer); reject(error); });
  });
}

export async function prepareWorldGraphics(
  search: string,
  gpu: Pick<GPU, 'requestAdapter'> | undefined,
  timeoutMs = 10_000,
): Promise<WorldGraphicsStartup> {
  if (requestedWorldGraphics(search) === 'webgl') return { backend: 'webgl', reason: 'requested' };
  if (!gpu) return { backend: 'webgl', reason: 'unavailable' };
  try {
    const adapter = await beforeDeadline(gpu.requestAdapter(), timeoutMs);
    if (!adapter) return { backend: 'webgl', reason: 'unavailable' };
    // Three requests the features its backend supports. Retain the device's
    // advertised capabilities so the new water keeps filtering and half-float
    // support; no device limit is enlarged or admission check bypassed here.
    const device = await beforeDeadline(adapter.requestDevice({
      // The DOM typing exposes advertised names as strings, while the request
      // expects GPUFeatureName. These values come from this adapter, not input.
      requiredFeatures: [...adapter.features] as GPUFeatureName[],
    }), timeoutMs, lateDevice => lateDevice.destroy());
    return { backend: 'webgpu', device };
  } catch {
    return { backend: 'webgl', reason: 'startup-failed' };
  }
}
