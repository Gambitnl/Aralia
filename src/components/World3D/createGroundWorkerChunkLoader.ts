/**
 * @file createGroundWorkerChunkLoader.ts
 * @description A ChunkLoader for GROUND mode backed by a single Web Worker. The
 * worker is init'd once with the assembled `GroundWorld`; each load() sends a
 * request tagged with a unique id and resolves when the matching response
 * arrives. Mirrors createWorkerChunkLoader (the continent path).
 *
 * Why this is built this way:
 * - Ground chunk meshing (sampleGroundChunk + buildChunkBundle +
 *   buildGroundVegetation) is heavy and ran on the main thread as the player
 *   walked, causing stutter. This moves it off-thread.
 * - **Self-healing worker lifecycle.** The loader OWNS its worker and exposes
 *   `dispose()`. If the worker dies (worker `error`, or it was never spawned yet)
 *   the next load() respawns it, re-sends `init`, and re-posts any in-flight
 *   requests stranded on the dead worker. This is what prevents the "empty 3D
 *   world" bug: a prior ground-worker attempt (W3DUI-1) terminated the worker out
 *   of band under React StrictMode's dev double-mount, leaving the streamer
 *   posting forever to a dead worker.
 * - Injected workerFactory: lets unit tests substitute a synchronous FakeWorker.
 * - GG-573 (2026-11-02): `groundPort` lets the FIRST worker read its ground from
 *   a MessagePort that the world-gen worker writes (see createWorldGenClient's
 *   `handOffGround`). The main thread then posts only the port, not a structured
 *   clone of the whole ground (0.3 to 0.6 s for 700 buildings). A respawned
 *   worker gets the main thread's own copy with a plain `init`, as before.
 *
 * See docs/superpowers/specs/2026-07-07-offthread-ground-chunk-meshing-design.md.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 14:18:51
 * Dependents: components/Combat/InPlaceCombatScene.tsx, components/World3D/WebGPUProbe.tsx, components/World3D/World3DDemo.tsx, components/World3D/World3DWrapper.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import type { ChunkMeshBundle, ChunkLoader, LodTier } from '@/systems/world3d/types';
import { WORLD3D_CONFIG, resolutionForLod } from '@/systems/world3d/config';
import { createWorkerClient } from '@/workers/workerClient';

type WorkerFactory = () => Worker;

/** A ChunkLoader that owns a Web Worker and must be disposed when no longer needed. */
export type DisposableChunkLoader = ChunkLoader & { dispose: () => void };

const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL('./groundChunkWorker.ts', import.meta.url), { type: 'module' });

interface PendingRequest {
  cx: number;
  cy: number;
  /** Resolution this request was dispatched at (per requested LOD tier). */
  resolution: number;
  resolve: (bundle: ChunkMeshBundle) => void;
  reject: (err: Error) => void;
}

type WorkerRequest =
  | { type: 'init'; ground: GroundWorld }
  | { type: 'init-port'; port: MessagePort }
  | { type: 'load'; id: number; cx: number; cy: number; resolution: number; treeSourceKey?: string };

/**
 * Creates a self-healing, disposable ChunkLoader backed by a single background
 * Web Worker that meshes ground chunks from an assembled GroundWorld.
 */
export function createGroundWorkerChunkLoader(
  ground: GroundWorld,
  resolution: number = WORLD3D_CONFIG.HEIGHTFIELD_RESOLUTION,
  workerFactory: WorkerFactory = defaultWorkerFactory,
  options: { groundPort?: MessagePort; treeSourceKey?: string } = {},
): DisposableChunkLoader {
  // Keep replayed requests bound to their first declared source. Strings are
  // structured-cloned metadata, never transfer-list entries or saved identities.
  const treeSourceKey = options.treeSourceKey;
  if (treeSourceKey !== undefined && (typeof treeSourceKey !== 'string' || !treeSourceKey.trim()))
    throw new Error('Tree source key must be a nonempty string');
  const source = treeSourceKey !== undefined ? { treeSourceKey } : {};
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, PendingRequest>();
  let groundPort = options.groundPort;

  const client = createWorkerClient<WorkerRequest, { id: number; bundle?: ChunkMeshBundle; error?: string }>({
    factory: workerFactory,
    onMessage: ({ id, bundle, error }) => {
      const req = pending.get(id);
      if (!req) return;
      pending.delete(id);
      if (error || !bundle) {
        const message = error || 'Chunk worker returned empty bundle';
        console.error('[groundChunkWorker] chunk load failed:', req.cx, req.cy, message);
        req.reject(new Error(message));
        return;
      }
      req.resolve(bundle);
    },
    onSpawn: (post) => {
      // The port carries the ground once, to the first worker only.
      const port = groundPort;
      groundPort = undefined;
      if (port) post({ type: 'init-port', port }, [port]);
      else post({ type: 'init', ground });
      // Re-send any in-flight requests stranded on a previous (now-dead) worker,
      // each at the resolution it was originally dispatched with.
      for (const [id, req] of pending) {
        post({ type: 'load', id, cx: req.cx, cy: req.cy, resolution: req.resolution, ...source });
      }
    },
  });

  const load = ((cx: number, cy: number, lod?: LodTier): Promise<ChunkMeshBundle> =>
    new Promise<ChunkMeshBundle>((resolve, reject) => {
      if (disposed) return;
      // Restart/replay before adding this request so it is sent exactly once.
      client.start();
      const id = nextId++;
      // Honor the requested LOD tier's resolution; fall back to the loader's
      // default resolution when no tier is supplied.
      const reqResolution = lod ? resolutionForLod(lod) : resolution;
      pending.set(id, { cx, cy, resolution: reqResolution, resolve, reject });
      client.post({ type: 'load', id, cx, cy, resolution: reqResolution, ...source });
    })) as DisposableChunkLoader;

  load.dispose = (): void => {
    disposed = true;
    pending.clear();
    try {
      client.dispose();
    } catch {
      /* worker may already be gone */
    }
  };

  // The shared client warms and initializes the worker during construction.

  return load;
}
