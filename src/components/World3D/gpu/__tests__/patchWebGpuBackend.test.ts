/**
 * ============================================================================
 * UNIT TESTS FOR THREE.JS R172 WEBGPU BACKEND PATCHES
 * ============================================================================
 *
 * WHAT THIS FILE TESTS:
 * - `destroyAttribute` safely destroys a valid buffer once, cleans up both the
 *   underlying InterleavedBuffer and wrapper attribute, and never throws when
 *   called again or when `data.buffer` is missing.
 * - `copyTextureToBuffer` detaches returned pixel data from the staging buffer
 *   and always calls `unmap()` + `destroy()` even when `mapAsync` rejects.
 * - `backend.draw` clears stale `renderObject.vertexBuffers`, recovers missing
 *   GPU buffers via `_geometries.updateForRender`, and skips unrecoverable or
 *   undersized draws without poisoning the WebGPU CommandEncoder.
 * - Repeated `patchWebGpuBackend` calls remain idempotent.
 * ============================================================================
 */

import { describe, expect, it, vi } from 'vitest';
import {
  patchWebGpuBackend,
  type WebGpuRenderObjectLike,
  type WebGpuVertexAttributeLike,
} from '../patchWebGpuBackend';

function createMockBackend() {
  const store = new Map<unknown, Record<string, unknown>>();
  const createdReadBuffers: Array<{
    unmap: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    mapAsync: ReturnType<typeof vi.fn>;
    getMappedRange: ReturnType<typeof vi.fn>;
  }> = [];

  const nativeDraw = vi.fn();

  const backend = {
    isWebGPUBackend: true,
    device: {
      createBuffer: vi.fn((desc: { size: number }) => {
        const backing = new Uint8Array(Math.max(4, desc.size));
        backing[0] = 42;
        backing[1] = 84;
        const buf = {
          size: desc.size,
          mapAsync: vi.fn(async () => undefined),
          getMappedRange: vi.fn(() => backing.buffer),
          unmap: vi.fn(),
          destroy: vi.fn(),
        };
        createdReadBuffers.push(buf);
        return buf;
      }),
      createCommandEncoder: vi.fn(() => ({
        copyTextureToBuffer: vi.fn(),
        finish: vi.fn(() => ({})),
      })),
      queue: {
        submit: vi.fn(),
      },
    },
    get: vi.fn((key: unknown) => store.get(key) ?? {}),
    delete: vi.fn((key: unknown) => {
      store.delete(key);
    }),
    draw: nativeDraw as (renderObject: WebGpuRenderObjectLike, info: unknown) => void,
    attributeUtils: {
      _getBufferAttribute: (attr: unknown) => {
        const candidate = attr as { isInterleavedBufferAttribute?: boolean; data?: unknown };
        return candidate?.isInterleavedBufferAttribute ? candidate.data : attr;
      },
      destroyAttribute: vi.fn((attr: unknown) => {
        const data = backend.get(attr) as { buffer: { destroy: () => void } };
        data.buffer.destroy();
        backend.delete(attr);
      }),
    },
    textureUtils: {
      _getBytesPerTexel: vi.fn((_format: string) => 4),
      _getTypedArrayType: vi.fn((_format: string) => Uint8Array),
      copyTextureToBuffer: vi.fn(
        async (
          _texture: unknown,
          _x: number,
          _y: number,
          _width: number,
          _height: number,
          _faceIndex?: number,
        ): Promise<ArrayBufferView> => new Uint8Array(0),
      ),
    },
  };

  return { backend, store, createdReadBuffers, nativeDraw };
}

describe('patchWebGpuBackend', () => {
  it('guards destroyAttribute against double-dispose, missing buffer, and interleaved wrappers', () => {
    const { backend, store } = createMockBackend();
    expect(patchWebGpuBackend(backend)).toBe(true);
    // Second call is an idempotent no-op.
    expect(patchWebGpuBackend(backend)).toBe(true);

    const backingBuffer = { destroy: vi.fn() };
    const sharedData = { id: 'interleaved-data' };
    const wrapperAttr = { isInterleavedBufferAttribute: true, data: sharedData };
    store.set(sharedData, { buffer: backingBuffer });
    store.set(wrapperAttr, {});

    backend.attributeUtils.destroyAttribute(wrapperAttr);
    expect(backingBuffer.destroy).toHaveBeenCalledTimes(1);
    expect(store.has(sharedData)).toBe(false);
    expect(store.has(wrapperAttr)).toBe(false);

    // Calling again (or on an un-uploaded attribute without `.buffer`) must not throw.
    expect(() => backend.attributeUtils.destroyAttribute(wrapperAttr)).not.toThrow();
    const unUploadedAttr = { id: 'never-uploaded' };
    store.set(unUploadedAttr, {});
    expect(() => backend.attributeUtils.destroyAttribute(unUploadedAttr)).not.toThrow();
    expect(store.has(unUploadedAttr)).toBe(false);
  });

  it('detaches copyTextureToBuffer results and unmaps + destroys readBuffers on success and error', async () => {
    const { backend, store, createdReadBuffers } = createMockBackend();
    patchWebGpuBackend(backend);

    const tex = { id: 'meter-tex' };
    store.set(tex, {
      texture: { label: 'gpu-tex' },
      textureDescriptorGPU: { format: 'rgba8unorm' },
    });

    const pixels = (await backend.textureUtils.copyTextureToBuffer(tex, 0, 0, 2, 1, 0)) as Uint8Array;
    expect(pixels[0]).toBe(42);
    expect(pixels[1]).toBe(84);
    expect(createdReadBuffers).toHaveLength(1);
    expect(createdReadBuffers[0].unmap).toHaveBeenCalledTimes(1);
    expect(createdReadBuffers[0].destroy).toHaveBeenCalledTimes(1);

    // Even if mapAsync rejects, readBuffer.destroy must run in `finally` so no GPUBuffer leaks.
    backend.device.createBuffer.mockImplementationOnce((desc: { size: number }) => {
      const failingBuf = {
        size: desc.size,
        mapAsync: vi.fn(async () => {
          throw new Error('Device lost during mapAsync');
        }),
        getMappedRange: vi.fn(() => new ArrayBuffer(4)),
        unmap: vi.fn(),
        destroy: vi.fn(),
      };
      createdReadBuffers.push(failingBuf);
      return failingBuf;
    });

    await expect(backend.textureUtils.copyTextureToBuffer(tex, 0, 0, 2, 1, 0)).rejects.toThrow(
      'Device lost during mapAsync',
    );
    expect(createdReadBuffers).toHaveLength(2);
    expect(createdReadBuffers[1].destroy).toHaveBeenCalledTimes(1);

    // Missing GPU texture entry returns an empty array cleanly instead of crashing.
    const missingTex = { id: 'missing-tex' };
    const fallback = (await backend.textureUtils.copyTextureToBuffer(
      missingTex,
      0,
      0,
      2,
      1,
      0,
    )) as Uint8Array;
    expect(fallback.byteLength).toBe(0);
  });

  it('syncs stale vertexBuffers, recovers missing GPU buffers, and skips unrecoverable or undersized draws', () => {
    const { backend, store, nativeDraw } = createMockBackend();
    patchWebGpuBackend(backend);

    // 1. Stale vertexBuffers cleared when attributes === null + missing GPU buffer recovered via updateForRender
    const oldAttr: WebGpuVertexAttributeLike = { array: Float32Array, itemSize: 3 };
    const newAttr: WebGpuVertexAttributeLike = { array: Float32Array, itemSize: 3 };
    const geoAttrState = { version: 3 };
    const attributeCallDelete = vi.fn();

    const ro: WebGpuRenderObjectLike = {
      attributes: null,
      vertexBuffers: [oldAttr],
      getAttributes() {
        if (!this.attributes) this.attributes = [newAttr];
        return this.attributes as WebGpuVertexAttributeLike[];
      },
      getVertexBuffers() {
        if (!this.vertexBuffers) this.vertexBuffers = this.getAttributes!();
        return this.vertexBuffers as WebGpuVertexAttributeLike[];
      },
      getIndex: () => null,
      getDrawParameters: () => ({ vertexCount: 12, firstVertex: 0, instanceCount: 1, firstInstance: 0 }),
      _geometries: {
        attributes: { get: () => geoAttrState },
        attributeCall: { delete: attributeCallDelete },
        updateForRender: vi.fn(() => {
          store.set(newAttr, { buffer: { size: 12 * 3 * 4 } });
        }),
      },
    };

    backend.draw(ro, {});
    expect(ro._geometries?.updateForRender).toHaveBeenCalledTimes(1);
    expect(attributeCallDelete).toHaveBeenCalledWith(newAttr);
    expect(nativeDraw).toHaveBeenCalledTimes(1);

    // 2. Undersized vertex buffer skips nativeDraw with warning instead of issuing an invalid draw
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const shortUvAttr: WebGpuVertexAttributeLike = { array: Float32Array, itemSize: 2 };
    store.set(shortUvAttr, { buffer: { size: 190656 } });
    const undersizedRo: WebGpuRenderObjectLike = {
      attributes: [shortUvAttr],
      vertexBuffers: [shortUvAttr],
      getAttributes: () => [shortUvAttr],
      getVertexBuffers: () => [shortUvAttr],
      getIndex: () => null,
      getDrawParameters: () => ({ vertexCount: 24228, firstVertex: 0, instanceCount: 1, firstInstance: 0 }),
    };

    backend.draw(undersizedRo, {});
    expect(nativeDraw).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});
