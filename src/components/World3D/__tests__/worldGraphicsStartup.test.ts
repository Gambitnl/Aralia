/** Startup chooses one coherent renderer/material path without touching saves. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  prepareWorldGraphics,
  requestedWorldGraphics,
  requestedWorldRiver,
  shouldUseCanonicalGroundDetail,
} from '../worldGraphicsStartup';

afterEach(() => vi.useRealTimers());

function supportedGpu() {
  const destroy = vi.fn();
  const device = { destroy } as unknown as GPUDevice;
  const requestDevice = vi.fn().mockResolvedValue(device);
  const adapter = { features: new Set(['shader-f16', 'float32-filterable']), requestDevice } as unknown as GPUAdapter;
  const requestAdapter = vi.fn<GPU['requestAdapter']>().mockResolvedValue(adapter);
  return { gpu: { requestAdapter }, requestAdapter, requestDevice, device, destroy };
}

describe('default world water and fallback startup', () => {
  it('prepares the real GPU device for an ordinary game address', async () => {
    const fixture = supportedGpu();
    expect(await prepareWorldGraphics('?phase=playing', fixture.gpu))
      .toEqual({ backend: 'webgpu', device: fixture.device });
    expect(fixture.requestAdapter).toHaveBeenCalledOnce();
    expect(fixture.requestDevice).toHaveBeenCalledWith({ requiredFeatures: ['shader-f16', 'float32-filterable'] });
    expect(fixture.destroy).not.toHaveBeenCalled();
  });

  it.each(['?gpu=0', '?gpu=false'])('keeps explicit fallback %s without allocating a device', async search => {
    const fixture = supportedGpu();
    expect(await prepareWorldGraphics(search, fixture.gpu)).toEqual({ backend: 'webgl', reason: 'requested' });
    expect(fixture.requestAdapter).not.toHaveBeenCalled();
  });

  it('uses the previous world when the browser has no WebGPU API', async () => {
    expect(await prepareWorldGraphics('', undefined)).toEqual({ backend: 'webgl', reason: 'unavailable' });
  });

  it('uses the previous world when no adapter is available', async () => {
    expect(await prepareWorldGraphics('', { requestAdapter: vi.fn().mockResolvedValue(null) }))
      .toEqual({ backend: 'webgl', reason: 'unavailable' });
  });

  it('uses the previous world on device failure rather than selecting GPU-only materials', async () => {
    const fixture = supportedGpu();
    fixture.requestDevice.mockRejectedValue(new Error('device unavailable'));
    expect(await prepareWorldGraphics('', fixture.gpu)).toEqual({ backend: 'webgl', reason: 'startup-failed' });
  });

  it('handles a rejected adapter request', async () => {
    expect(await prepareWorldGraphics('', { requestAdapter: vi.fn().mockRejectedValue(new Error('unavailable')) }))
      .toEqual({ backend: 'webgl', reason: 'startup-failed' });
  });

  it('bounds adapter startup and never allocates after that request times out', async () => {
    vi.useFakeTimers();
    const fixture = supportedGpu();
    let finish!: (adapter: GPUAdapter | null) => void;
    fixture.requestAdapter.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const result = prepareWorldGraphics('', fixture.gpu, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toEqual({ backend: 'webgl', reason: 'startup-failed' });
    finish({ requestDevice: fixture.requestDevice } as unknown as GPUAdapter);
    await Promise.resolve();
    expect(fixture.requestDevice).not.toHaveBeenCalled();
  });

  it('destroys a device arriving after fallback was selected', async () => {
    vi.useFakeTimers();
    const fixture = supportedGpu();
    let finish!: (device: GPUDevice) => void;
    fixture.requestDevice.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const result = prepareWorldGraphics('', fixture.gpu, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toEqual({ backend: 'webgl', reason: 'startup-failed' });
    finish(fixture.device);
    await Promise.resolve();
    expect(fixture.destroy).toHaveBeenCalledOnce();
  });

  it('does not require diagnostic URL flags to request the new renderer', () => {
    for (const search of ['', '?phase=playing', '?gpu=1', '?gpu=true']) {
      expect(requestedWorldGraphics(search)).toBe('webgpu');
    }
  });

  it('mounts world water by default, preserving explicit test and opt-out choices', () => {
    for (const search of ['', '?phase=playing', '?gpu=1', '?riverSite=world']) {
      expect(requestedWorldRiver(search)).toBe('world');
    }
    expect(requestedWorldRiver('?riverSite=1')).toBe('1');
    for (const search of ['?riverSite=0', '?riverSite=off', '?riverSite=false']) {
      expect(requestedWorldRiver(search)).toBeNull();
    }
  });

  it('keeps the previous water and ground-detail path after renderer fallback', () => {
    for (const search of ['', '?phase=playing', '?riverSite=world', '?riverSite=1']) {
      expect(requestedWorldRiver(search, false)).toBeNull();
    }
  });

  it('enables canonical ground footing detail for default WebGPU and WebGL play, while keeping coarse/test opt-outs', () => {
    // Ordinary game URLs must project lifted plazas/roads onto walkable ground on WebGPU and WebGL.
    for (const search of ['', '?phase=playing', '?gpu=1', '?groundDetail=canonical']) {
      expect(shouldUseCanonicalGroundDetail(search, 'world')).toBe(true);
      expect(shouldUseCanonicalGroundDetail(search, null)).toBe(true);
    }
    // Explicit coarse comparison and isolated test-reach water retain unprojected coarse ground.
    expect(shouldUseCanonicalGroundDetail('?groundDetail=coarse', 'world')).toBe(false);
    expect(shouldUseCanonicalGroundDetail('?groundDetail=coarse', null)).toBe(false);
    expect(shouldUseCanonicalGroundDetail('?phase=playing&riverSite=1', '1')).toBe(false);
  });
});
