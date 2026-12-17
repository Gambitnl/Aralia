/**
 * Verifies WebGPU post-processing synchronous rendering, framebuffer target
 * restoration, and automatic fallback after repeated GPU validation errors.
 *
 * Ensures `post.render()` runs synchronously inside `useFrame`, always restores
 * `renderer.setRenderTarget(null)` even if the eye-adaptation meter throws, and
 * disables the post chain cleanly on repeated `uncapturederror` events.
 */

import { describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { buildWorldGpuPost } from '../worldGpuPost';

describe('worldGpuPost render target safety and error self-healing', () => {
  it('renders synchronously, restores null target when meter throws, and self-heals on repeated GPU errors', async () => {
    const setRenderTarget = vi.fn();
    const syncPostRender = vi.fn();
    const syncQuadRender = vi.fn();
    const listeners = new Map<string, Set<(ev: unknown) => void>>();

    const gpuDevice = {
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    };

    const renderer = {
      toneMappingExposure: 1,
      backend: { device: gpuDevice },
      setRenderTarget,
      getRenderTarget: () => null,
      render: syncQuadRender,
      readRenderTargetPixelsAsync: vi.fn(async () => new Uint8Array(64 * 32 * 4)),
    } as unknown as WebGPURenderer;

    const handle = await buildWorldGpuPost(renderer, new Scene(), new PerspectiveCamera());
    try {
      (handle.post as unknown as { render: () => void }).render = syncPostRender;

      // Four synchronous render calls: the 4th triggers eye adaptation metering.
      for (let i = 0; i < 4; i++) {
        handle.render();
      }
      expect(syncPostRender).toHaveBeenCalledTimes(4);
      expect(setRenderTarget).toHaveBeenLastCalledWith(null);

      // Simulate `meterQuad.render()` throwing on frame #8: target must still reset to null.
      syncQuadRender.mockImplementationOnce(() => {
        throw new Error('simulated meter render throw');
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      for (let i = 0; i < 4; i++) {
        handle.render();
      }
      expect(setRenderTarget).toHaveBeenLastCalledWith(null);
      expect(handle.isBroken()).toBe(false);

      // Simulate two consecutive WebGPU `uncapturederror` events: post chain must flip `isBroken()`.
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const dispatchGpuError = (message: string) => {
        for (const fn of listeners.get('uncapturederror') ?? []) {
          fn({ error: { message } });
        }
      };

      dispatchGpuError('simulated validation error 1');
      expect(handle.isBroken()).toBe(false);
      handle.render();

      dispatchGpuError('simulated validation error 2');
      expect(handle.isBroken()).toBe(true);

      errSpy.mockRestore();
      warnSpy.mockRestore();
    } finally {
      handle.dispose();
    }

    expect(listeners.get('uncapturederror')?.size ?? 0).toBe(0);
  });
});
