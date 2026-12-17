/**
 * ============================================================================
 * THREE.JS R172 WEBGPU BACKEND RUNTIME SAFETY PATCHES
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Wraps three fragile methods on Three.js r172's `WebGPUBackend` instance after
 * `await renderer.init()`:
 * 1. `backend.attributeUtils.destroyAttribute(attribute)` — guards against
 *    missing/already-destroyed `data.buffer` entries and clears both
 *    `InterleavedBufferAttribute.data` and the attribute key itself so geometry
 *    disposal during chunk streaming can never throw `TypeError: Cannot read
 *    properties of undefined (reading 'destroy')`.
 * 2. `backend.textureUtils.copyTextureToBuffer(...)` — copies the mapped
 *    WebGPU readback buffer into a detached TypedArray and always calls
 *    `readBuffer.unmap()` and `readBuffer.destroy()` in a `finally` block so
 *    eye-adaptation meter readbacks never leak ~450 mapped GPUBuffers/minute.
 * 3. `backend.draw(renderObject, info)` — fixes Three r172's incomplete
 *    `RenderObject.setGeometry()` (which nulls `attributes` but forgets
 *    `vertexBuffers`), recovers missing attribute GPU buffers via
 *    `_geometries.updateForRender()`, and skips any malformed/undersized draw
 *    call before it can poison the whole WebGPU `CommandBuffer`.
 *
 * WHY IT EXISTS:
 * In Three r172 (`node_modules/three/build/three.webgpu.js`), these defects live
 * in third-party library code and caused Aralia's live `<CanvasImpl>` crash and
 * WebGPU freeze after walking across streamed chunks.
 *
 * WHAT WAS PRESERVED:
 * - Normal attribute destruction still destroys valid `GPUBuffer`s immediately.
 * - Normal texture readback still returns the same TypedArray layout & values.
 * - Valid draws execute through native `backend.draw` with minimal overhead.
 * - Repeated calls to `patchWebGpuBackend(backend)` are idempotent via a WeakSet.
 * ============================================================================
 */

export interface WebGpuBufferLike {
  destroy?: () => void;
  size?: number;
  mapAsync?: (mode: number) => Promise<void>;
  getMappedRange?: () => ArrayBuffer;
  unmap?: () => void;
}

export interface WebGpuVertexAttributeLike {
  array?: { BYTES_PER_ELEMENT?: number };
  itemSize?: number;
  stride?: number;
  isInterleavedBuffer?: boolean;
  isInstancedInterleavedBuffer?: boolean;
  isInstancedBufferAttribute?: boolean;
  isInterleavedBufferAttribute?: boolean;
  data?: unknown;
}

export interface WebGpuDrawParamsLike {
  vertexCount: number;
  firstVertex: number;
  instanceCount: number;
  firstInstance: number;
}

export interface WebGpuRenderObjectLike {
  attributes: unknown[] | null;
  vertexBuffers: unknown[] | null;
  getAttributes?: () => WebGpuVertexAttributeLike[];
  getVertexBuffers?: () => WebGpuVertexAttributeLike[];
  getIndex?: () => WebGpuVertexAttributeLike | null;
  getDrawParameters?: () => WebGpuDrawParamsLike | null;
  _geometries?: {
    attributes?: { get?: (attr: unknown) => { version?: unknown } | undefined };
    attributeCall?: { delete?: (attr: unknown) => void };
    updateForRender?: (renderObject: WebGpuRenderObjectLike) => void;
  };
}

export interface WebGpuBackendLike {
  isWebGPUBackend?: boolean;
  device?: {
    createBuffer?: (desc: { label?: string; size: number; usage: number }) => WebGpuBufferLike;
    createCommandEncoder?: (desc?: { label?: string }) => {
      copyTextureToBuffer: (
        source: { texture: unknown; origin: { x: number; y: number; z: number } },
        destination: { buffer: WebGpuBufferLike; bytesPerRow: number },
        copySize: { width: number; height: number },
      ) => void;
      finish: () => unknown;
    };
    queue?: {
      submit: (buffers: unknown[]) => void;
    };
  };
  get?: (key: unknown) => Record<string, unknown> | undefined;
  delete?: (key: unknown) => void;
  draw?: (renderObject: WebGpuRenderObjectLike, info: unknown) => void;
  attributeUtils?: {
    destroyAttribute?: (attribute: unknown) => void;
    _getBufferAttribute?: (attribute: unknown) => unknown;
  };
  textureUtils?: {
    copyTextureToBuffer?: (
      texture: unknown,
      x: number,
      y: number,
      width: number,
      height: number,
      faceIndex?: number,
    ) => Promise<ArrayBufferView>;
    _getBytesPerTexel?: (format: string) => number;
    _getTypedArrayType?: (format: string) => { new (buffer: ArrayBuffer): ArrayBufferView };
  };
}

// Track already-patched backends without holding strong references after HMR or
// canvas disposal so a second init on the same renderer never double-wraps.
const patchedBackends = new WeakSet<object>();

// Fall back to standard WebGPU bitflag values when running in headless Node/Vitest
// test harnesses where globals `GPUBufferUsage` and `GPUMapMode` are not defined.
const GPU_USAGE_COPY_DST = 0x0008;
const GPU_USAGE_MAP_READ = 0x0001;
const GPU_MAP_READ = 0x0001;

// Rate-limit draw-skip diagnostics so a single corrupted mesh never floods stdout.
const DRAW_WARN_INTERVAL_MS = 2000;

function resolveBufferAttribute(
  attrUtils: NonNullable<WebGpuBackendLike['attributeUtils']>,
  attribute: unknown,
): unknown {
  if (!attribute || typeof attribute !== 'object') return attribute;
  if (typeof attrUtils._getBufferAttribute === 'function') {
    return attrUtils._getBufferAttribute(attribute);
  }
  const maybeInterleaved = attribute as { isInterleavedBufferAttribute?: boolean; data?: unknown };
  return maybeInterleaved.isInterleavedBufferAttribute ? maybeInterleaved.data : attribute;
}

function getRequiredByteSpan(
  attr: WebGpuVertexAttributeLike,
  elementEnd: number,
): number | null {
  const bytesPerEl = attr.array?.BYTES_PER_ELEMENT;
  const width = attr.stride ?? attr.itemSize;
  if (!bytesPerEl || !width || elementEnd <= 0) return null;
  return elementEnd * width * bytesPerEl;
}

function isDrawBufferInvalid(
  typedBackend: WebGpuBackendLike,
  renderObject: WebGpuRenderObjectLike,
): string | null {
  const vbs = renderObject.getVertexBuffers?.() ?? [];
  const index = renderObject.getIndex?.() ?? null;
  const drawParams = renderObject.getDrawParameters?.() ?? null;

  if (index) {
    const idxData = typedBackend.get?.(index) as { buffer?: WebGpuBufferLike } | undefined;
    if (!idxData?.buffer) return 'missing index GPU buffer';
    const idxBufSize = idxData.buffer.size;
    const idxBytesPerEl = index.array?.BYTES_PER_ELEMENT;
    if (typeof idxBufSize === 'number' && idxBytesPerEl && drawParams) {
      const needed = (drawParams.firstVertex + drawParams.vertexCount) * idxBytesPerEl;
      if (idxBufSize < needed) {
        return `undersized index GPU buffer (${idxBufSize} < ${needed})`;
      }
    }
  }

  for (let i = 0; i < vbs.length; i += 1) {
    const vb = vbs[i];
    const data = typedBackend.get?.(vb) as { buffer?: WebGpuBufferLike } | undefined;
    if (!data?.buffer) {
      return `missing vertex buffer slot ${i}`;
    }

    // Only verify vertex byte bounds on non-indexed, non-instanced attributes
    // because indexed draws pass indexCount in `drawParams.vertexCount`.
    const bufSize = data.buffer.size;
    if (
      typeof bufSize === 'number' &&
      !index &&
      drawParams &&
      !vb.isInstancedInterleavedBuffer &&
      !vb.isInstancedBufferAttribute
    ) {
      const needed = getRequiredByteSpan(vb, drawParams.firstVertex + drawParams.vertexCount);
      if (needed !== null && bufSize < needed) {
        return `undersized vertex buffer slot ${i} (${bufSize} < ${needed})`;
      }
    }
  }

  return null;
}

/**
 * Installs defensive wrappers on Three.js r172's `WebGPUBackend` helpers.
 * Returns `true` when the backend was patched (or was already patched earlier),
 * or `false` when `backend` is not an object with expected WebGPU backend shape.
 */
export function patchWebGpuBackend(backend: unknown): boolean {
  if (!backend || typeof backend !== 'object') return false;
  if (patchedBackends.has(backend)) return true;

  const typedBackend = backend as WebGpuBackendLike;
  const attrUtils = typedBackend.attributeUtils;
  const texUtils = typedBackend.textureUtils;

  // --------------------------------------------------------------------------
  // 1. Safe attribute disposal (`WebGPUAttributeUtils.destroyAttribute`)
  // --------------------------------------------------------------------------
  // Stops `data.buffer.destroy()` from throwing when an attribute is disposed
  // before GPU upload, disposed twice during R3F unmount, or shared via an
  // InterleavedBuffer whose backing storage was already removed.
  if (attrUtils && typeof attrUtils.destroyAttribute === 'function') {
    attrUtils.destroyAttribute = function safeDestroyAttribute(attribute: unknown): void {
      const bufferAttribute = resolveBufferAttribute(attrUtils, attribute);
      if (!bufferAttribute) return;

      const data = typedBackend.get?.(bufferAttribute) as
        | { buffer?: WebGpuBufferLike }
        | undefined;
      if (data?.buffer && typeof data.buffer.destroy === 'function') {
        try {
          data.buffer.destroy();
        } catch {
          // Ignore driver-side errors if the GPUBuffer or device is already lost.
        } finally {
          data.buffer = undefined;
        }
      }

      typedBackend.delete?.(bufferAttribute);
      if (bufferAttribute !== attribute) {
        typedBackend.delete?.(attribute);
      }
    };
  }

  // --------------------------------------------------------------------------
  // 2. Leak-free texture readback (`WebGPUTextureUtils.copyTextureToBuffer`)
  // --------------------------------------------------------------------------
  // Three r172 allocates a temporary MAP_READ GPUBuffer on every call and leaves
  // it mapped forever. Copying the mapped range and unmapping+destroying in
  // `finally` keeps the eye-adaptation meter from exhausting WebGPU memory.
  if (texUtils && typeof texUtils.copyTextureToBuffer === 'function') {
    texUtils.copyTextureToBuffer = async function safeCopyTextureToBuffer(
      texture: unknown,
      x: number,
      y: number,
      width: number,
      height: number,
      faceIndex = 0,
    ): Promise<ArrayBufferView> {
      const device = typedBackend.device;
      const textureData = typedBackend.get?.(texture) as
        | { texture?: unknown; textureDescriptorGPU?: { format?: string } }
        | undefined;

      const format = textureData?.textureDescriptorGPU?.format;
      if (
        !device?.createBuffer ||
        !device.createCommandEncoder ||
        !device.queue ||
        !textureData?.texture ||
        !format ||
        typeof texUtils._getBytesPerTexel !== 'function' ||
        typeof texUtils._getTypedArrayType !== 'function'
      ) {
        return new Uint8Array(0);
      }

      const bytesPerTexel = texUtils._getBytesPerTexel(format);
      const bytesPerRow = Math.ceil((width * bytesPerTexel) / 256) * 256;
      // Match WebGPU copyBufferToTexture/copyTextureToBuffer minimum size rules
      // while guarding small 1D/packed readbacks on 4-byte alignment.
      const rowSpan = bytesPerRow * Math.max(0, height - 1) + width * bytesPerTexel;
      const size = Math.max(4, Math.ceil(rowSpan / 4) * 4);

      const globalGpu = globalThis as unknown as {
        GPUBufferUsage?: { COPY_DST: number; MAP_READ: number };
        GPUMapMode?: { READ: number };
      };
      const copyDst = globalGpu.GPUBufferUsage?.COPY_DST ?? GPU_USAGE_COPY_DST;
      const mapRead = globalGpu.GPUBufferUsage?.MAP_READ ?? GPU_USAGE_MAP_READ;
      const readMode = globalGpu.GPUMapMode?.READ ?? GPU_MAP_READ;

      const readBuffer = device.createBuffer({
        size,
        usage: copyDst | mapRead,
      });

      try {
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer(
          {
            texture: textureData.texture,
            origin: { x, y, z: faceIndex },
          },
          {
            buffer: readBuffer,
            bytesPerRow,
          },
          {
            width,
            height,
          },
        );

        device.queue.submit([encoder.finish()]);
        await readBuffer.mapAsync?.(readMode);

        const mapped = readBuffer.getMappedRange?.();
        if (!mapped) {
          return new Uint8Array(0);
        }
        const TypedArrayCtor = texUtils._getTypedArrayType(format);
        // `.slice(0)` detaches the result from WebGPU's mapped staging buffer
        // so unmapping and destroying `readBuffer` cannot invalidate callers.
        return new TypedArrayCtor(mapped.slice(0));
      } finally {
        try {
          readBuffer.unmap?.();
        } catch {
          // Buffer may never have reached mapped state if `mapAsync` rejected.
        }
        try {
          readBuffer.destroy?.();
        } catch {
          // Safe cleanup on device loss.
        }
      }
    };
  }

  // --------------------------------------------------------------------------
  // 3. Draw-time vertex-buffer sync & guard (`WebGPUBackend.draw`)
  // --------------------------------------------------------------------------
  // Fixes Three r172's `RenderObject.setGeometry()` forgetting `this.vertexBuffers = null`,
  // attempts one `_geometries.updateForRender()` re-upload when a buffer went
  // missing after sibling disposal, and drops the single invalid draw rather
  // than letting WebGPU poison the entire frame's CommandBuffer.
  if (typeof typedBackend.draw === 'function') {
    const nativeDraw = typedBackend.draw.bind(typedBackend);
    let lastWarnMs = -Infinity;

    typedBackend.draw = function safeDraw(
      renderObject: WebGpuRenderObjectLike,
      info: unknown,
    ): void {
      if (renderObject && typeof renderObject === 'object') {
        if (renderObject.attributes === null && renderObject.vertexBuffers !== null) {
          renderObject.vertexBuffers = null;
        }

        let failureReason = isDrawBufferInvalid(typedBackend, renderObject);
        if (failureReason && renderObject._geometries) {
          const geometries = renderObject._geometries;
          const allAttrs = [
            ...(renderObject.getAttributes?.() ?? []),
            ...(renderObject.getVertexBuffers?.() ?? []),
          ];
          const idx = renderObject.getIndex?.();
          if (idx) allAttrs.push(idx);

          for (const attr of allAttrs) {
            const state = geometries.attributes?.get?.(attr);
            if (state && state.version !== undefined) {
              state.version = undefined;
            }
            geometries.attributeCall?.delete?.(attr);
          }
          renderObject.attributes = null;
          renderObject.vertexBuffers = null;
          geometries.updateForRender?.(renderObject);
          failureReason = isDrawBufferInvalid(typedBackend, renderObject);
        }

        if (failureReason) {
          const now = Date.now();
          if (now - lastWarnMs >= DRAW_WARN_INTERVAL_MS) {
            lastWarnMs = now;
            console.warn(
              `[world3d-webgpu] skipped draw due to invalid WebGPU buffer (${failureReason})`,
            );
          }
          return;
        }
      }

      nativeDraw(renderObject, info);
    };
  }

  patchedBackends.add(backend);
  return true;
}
