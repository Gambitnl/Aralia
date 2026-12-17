/**
 * This file prepares the canonical atlas and its pure SVG model without making
 * React render perform either expensive calculation.
 *
 * MapPane calls the asynchronous client in browsers, which delegates to
 * responsiveAtlasWorker.ts. Tests and non-worker environments use the same
 * synchronous core. The result is installed into the established bridge cache,
 * so travel, exact-cell entry, 3D, politics, and preferences continue to read
 * one canonical atlas object. Worker cleanup uses the shared one-shot owner;
 * failed preparations are evicted so reopening the map can retry.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 25/10/2026, 13:12:07
 * Dependents: components/MapPane.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { runWorkerTask } from '../../workers/workerClient';
import {
  getCachedWorldSeeds,
  getGameWorldSeed,
  installPreparedBridgeAtlas,
  MAX_CACHED_WORLD_SEEDS,
  registerWorldSeedCacheListener,
  releaseUninstalledWorldSeedCache,
  setGameWorldSeed,
  touchWorldSeedCache,
} from '../../systems/worldforge/bridge/legacySubmapBridge';
import { prepareResponsiveAtlasNow } from './responsiveAtlasCore';
import type {
  ResponsiveAtlasPrepared,
  ResponsiveAtlasRequest,
  ResponsiveAtlasResponse,
} from './responsiveAtlasProtocol';

// ============================================================================
// Browser worker client and cache
// ============================================================================
// Reopening the same seed and cleared-dungeon state reuses the completed
// preparation. Different inputs get separate promises, so stale worker replies
// can never overwrite the currently requested world.
//
// Cache ownership (GG-579): preparedCache is registered with the unified
// world-seed cache owner in legacySubmapBridge.ts so evicted seeds are dropped
// from preparedCache, atlasCache, regionCache, localCache, townTileCache, and
// namerCache together while preserving the active game world seed.
// ============================================================================

type WorkerFactory = () => Worker;

const ATLAS_WORKER_DEADLINE_MS = 120_000;

const preparedCache = new Map<string, Promise<ResponsiveAtlasPrepared>>();

export function hasPreparedResponsiveAtlasForSeed(seed: number): boolean {
  const prefix = `${seed}:`;
  for (const key of preparedCache.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

registerWorldSeedCacheListener({
  onEvictSeed(worldSeed: number) {
    const prefix = `${worldSeed}:`;
    for (const key of preparedCache.keys()) {
      if (key.startsWith(prefix)) {
        preparedCache.delete(key);
      }
    }
  },
  onClearAll() {
    preparedCache.clear();
  },
});

export {
  MAX_CACHED_WORLD_SEEDS,
  setGameWorldSeed,
  getGameWorldSeed,
  getCachedWorldSeeds,
};

export function responsiveAtlasPreparationKey(
  seed: number,
  clearedDungeonPaths?: readonly string[],
): string {
  const cleared = [...(clearedDungeonPaths ?? [])].sort();
  return `${seed}:${cleared.join('|')}`;
}

export function canPrepareResponsiveAtlasOffThread(): boolean {
  return typeof Worker !== 'undefined';
}

export function prepareResponsiveAtlasOnCurrentThread(
  request: ResponsiveAtlasRequest,
): ResponsiveAtlasPrepared {
  const prepared = prepareResponsiveAtlasNow(request);
  return {
    ...prepared,
    atlas: installPreparedBridgeAtlas(
      request.seed,
      prepared.atlas,
      prepared.transferProperties,
    ),
  };
}

function defaultWorkerFactory(): Worker {
  return new Worker(new URL('./responsiveAtlasWorker.ts', import.meta.url), { type: 'module' });
}

export function prepareResponsiveAtlas(
  request: ResponsiveAtlasRequest,
  workerFactory: WorkerFactory = defaultWorkerFactory,
): Promise<ResponsiveAtlasPrepared> {
  const key = responsiveAtlasPreparationKey(request.seed, request.clearedDungeonPaths);
  const cached = preparedCache.get(key);
  if (cached) {
    touchWorldSeedCache(request.seed);
    return cached;
  }

  // Unit-test and server-like environments have no Worker. They still use the
  // same deterministic core, while supported browsers always take the worker.
  if (!canPrepareResponsiveAtlasOffThread() && workerFactory === defaultWorkerFactory) {
    const installed = prepareResponsiveAtlasOnCurrentThread(request);
    const resolved = Promise.resolve(installed);
    preparedCache.set(key, resolved);
    return resolved;
  }

  let atlasPart: Pick<ResponsiveAtlasPrepared, 'atlas' | 'transferProperties'> | null = null;
  let modelPart: Pick<ResponsiveAtlasPrepared, 'model'> | null = null;
  const controller = new AbortController();
  // Closing a subscriber does not cancel a shared preparation. The deadline
  // belongs to this one worker/cache attempt, never to the world or its save.
  const deadline = setTimeout(() => controller.abort(), ATLAS_WORKER_DEADLINE_MS);

  // The shared one-shot owner releases the worker on either outcome. Keep both
  // replies together, then install into the same canonical cache after release.
  // The explicit type breaks the self-reference: the `.then` callback compares
  // the cache entry against `pending` itself (TS7022 without it).
  const pending: Promise<ResponsiveAtlasPrepared> = runWorkerTask<ResponsiveAtlasRequest, ResponsiveAtlasResponse, ResponsiveAtlasPrepared>({
    factory: workerFactory,
    request,
    signal: controller.signal,
    formatError: (event) => {
      const message = event && typeof event === 'object' && 'message' in event ? event.message : '';
      return typeof message === 'string' && message ? message : 'Atlas preparation worker failed.';
    },
    handle: (message, settle) => {
      if (message.type === 'error') {
        settle.reject(new Error(message.message));
        return;
      }
      if (message.type === 'atlas') atlasPart = message;
      else modelPart = message;
      if (!atlasPart || !modelPart) return;
      settle.resolve({
        atlas: atlasPart.atlas,
        model: modelPart.model,
        transferProperties: atlasPart.transferProperties,
      });
    },
  }).then((prepared) => {
    const stillCached = preparedCache.get(key) === pending;
    const atlas = stillCached
      ? installPreparedBridgeAtlas(request.seed, prepared.atlas, prepared.transferProperties)
      : prepared.atlas;
    return {
      ...prepared,
      atlas,
    };
  }).catch((error: unknown) => {
    // A failed attempt must not poison reopening this world. An older failure
    // must also leave a replacement promise alone if the test cache was cleared.
    if (preparedCache.get(key) === pending) {
      preparedCache.delete(key);
      releaseUninstalledWorldSeedCache(
        request.seed,
        hasPreparedResponsiveAtlasForSeed(request.seed),
      );
    }
    if (controller.signal.aborted) {
      throw new Error('Atlas preparation timed out before both parts arrived.');
    }
    throw error;
  }).finally(() => clearTimeout(deadline));

  touchWorldSeedCache(request.seed);
  preparedCache.set(key, pending);
  return pending;
}

// Tests clear only this GG-41 promise cache. The canonical atlas cache remains
// owned by legacySubmapBridge and keeps its established session semantics.
export function clearResponsiveAtlasPreparationCacheForTests(): void {
  preparedCache.clear();
}

export { prepareResponsiveAtlasNow } from './responsiveAtlasCore';
