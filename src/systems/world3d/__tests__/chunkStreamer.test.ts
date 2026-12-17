import { ChunkStreamer } from '../chunkStreamer';
import type { ChunkMeshBundle, ChunkLoader } from '../types';
import { WORLD3D_CONFIG } from '../config';

// A loader that resolves immediately with a trivial bundle.
const fakeBundle = (cx = 0, cy = 0): ChunkMeshBundle => ({
  cx,
  cy,
  terrain: {
    positions: new Float32Array(0),
    indices: new Uint32Array(0),
    normals: new Float32Array(0),
    colors: new Float32Array(0),
  },
  sites: [],
});
const instantLoader: ChunkLoader = async (cx, cy) => fakeBundle(cx, cy);

const S = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;

it('loads the window around the initial position', async () => {
  const streamer = new ChunkStreamer(instantLoader, { loadRadius: 1, unloadRadius: 2, maxConcurrent: 8 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  expect(streamer.getLoaded()).toHaveLength(9); // 3x3
});

it('unloads chunks that fall outside the unload radius after moving', async () => {
  const streamer = new ChunkStreamer(instantLoader, { loadRadius: 1, unloadRadius: 1, maxConcurrent: 8 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  // Move far east so the original window is well outside unloadRadius.
  streamer.update(S * 20, 0);
  await streamer.whenSettled();
  const loaded = streamer.getLoaded();
  // None of the loaded chunks should be near the origin anymore.
  expect(loaded.every((c) => c.cx >= 19)).toBe(true);
});

it('does not double-load a chunk already loaded or in flight', async () => {
  let calls = 0;
  const countingLoader: ChunkLoader = async (cx, cy) => {
    calls++;
    return fakeBundle(cx, cy);
  };
  const streamer = new ChunkStreamer(countingLoader, { loadRadius: 1, unloadRadius: 2, maxConcurrent: 8 });
  streamer.update(0, 0);
  streamer.update(0, 0); // same position again before settle
  await streamer.whenSettled();
  expect(calls).toBe(9); // exactly one load per chunk, no duplicates
});

it('notifies subscribers when the loaded set changes', async () => {
  const streamer = new ChunkStreamer(instantLoader, { loadRadius: 1, unloadRadius: 2, maxConcurrent: 8 });
  let notifications = 0;
  streamer.onChange(() => { notifications++; });
  streamer.update(0, 0);
  await streamer.whenSettled();
  expect(notifications).toBeGreaterThan(0);
});

it('adopts a swapped loader and retries requests stranded on a dead loader', async () => {
  // Simulates the live worker-teardown failure: the original loader never resolves its pending work.
  const deadLoader: ChunkLoader = () => new Promise<ChunkMeshBundle>(() => {});
  const streamer = new ChunkStreamer(deadLoader, { loadRadius: 1, unloadRadius: 2, maxConcurrent: 4 });
  streamer.update(0, 0);
  expect(streamer.getLoaded()).toHaveLength(0);
  expect(streamer.pendingCount).toBeGreaterThan(0);

  streamer.setLoader(instantLoader);
  await streamer.whenSettled();
  expect(streamer.getLoaded()).toHaveLength(9); // 3x3 window now loads through the live loader.
});

it('setLoader is a no-op for the same loader or a disposed streamer', async () => {
  const streamer = new ChunkStreamer(instantLoader, { loadRadius: 1, unloadRadius: 2, maxConcurrent: 8 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  const before = streamer.getLoaded().length;
  streamer.setLoader(instantLoader);
  expect(streamer.getLoaded()).toHaveLength(before);
  streamer.dispose();
  streamer.setLoader(async (cx, cy) => fakeBundle(cx, cy));
  expect(streamer.isDisposed()).toBe(true);
});

it('tags loaded chunks with an LOD tier', async () => {
  const streamer = new ChunkStreamer(instantLoader, { loadRadius: 2, unloadRadius: 3, maxConcurrent: 16 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  const center = streamer.getLoaded().find((c) => c.cx === 0 && c.cy === 0);
  expect(center?.lod).toBe('full');
});

it('passes the requested LOD tier to the loader by chunk distance (W3D-G10 / T7)', async () => {
  // Record the LOD tier each chunk is requested with.
  const requested = new Map<string, string | undefined>();
  const recordingLoader: ChunkLoader = async (cx, cy, lod) => {
    requested.set(`${cx},${cy}`, lod);
    return fakeBundle(cx, cy);
  };
  const streamer = new ChunkStreamer(recordingLoader, { loadRadius: 6, unloadRadius: 6, maxConcurrent: 64 });
  streamer.update(0, 0);
  await streamer.whenSettled();

  // The center chunk is full; a dist-2 chunk is mid; a dist-5 chunk is low.
  expect(requested.get('0,0')).toBe('full');
  expect(requested.get('2,0')).toBe('mid');
  expect(requested.get('5,0')).toBe('low');
});

it('reloads a loaded chunk at a finer tier when the camera moves close (stale-LOD fix)', async () => {
  const requests: Array<{ key: string; lod: string | undefined }> = [];
  const recordingLoader: ChunkLoader = async (cx, cy, lod) => {
    requests.push({ key: `${cx},${cy}`, lod });
    return fakeBundle(cx, cy);
  };
  const streamer = new ChunkStreamer(recordingLoader, { loadRadius: 4, unloadRadius: 6, maxConcurrent: 16 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  // Chunk (4,0) was first built at distance 4 → 'low'.
  expect(requests.find((r) => r.key === '4,0')?.lod).toBe('low');

  // Walk the camera to (4,0): its required tier is now 'full' — it must rebuild.
  streamer.update(S * 4, 0);
  await streamer.whenSettled();
  const reloads = requests.filter((r) => r.key === '4,0');
  expect(reloads[reloads.length - 1].lod).toBe('full');
  const chunk = streamer.getLoaded().find((c) => c.cx === 4 && c.cy === 0);
  expect(chunk?.lod).toBe('full');
});

it('does not reload when the required tier gets coarser (no downgrade churn)', async () => {
  const requests: string[] = [];
  const recordingLoader: ChunkLoader = async (cx, cy) => {
    requests.push(`${cx},${cy}`);
    return fakeBundle(cx, cy);
  };
  const streamer = new ChunkStreamer(recordingLoader, { loadRadius: 4, unloadRadius: 6, maxConcurrent: 16 });
  streamer.update(0, 0);
  await streamer.whenSettled();
  const loadsBefore = requests.filter((k) => k === '0,0').length;
  // Step one chunk away and back: (0,0) flips full→mid→full requirements, but
  // the loaded mesh is already full — no rebuild either way.
  streamer.update(S * 2, 0);
  await streamer.whenSettled();
  streamer.update(0, 0);
  await streamer.whenSettled();
  expect(requests.filter((k) => k === '0,0').length).toBe(loadsBefore);
});


const deferredChunk = () => {
  let resolve!: (bundle: ChunkMeshBundle) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<ChunkMeshBundle>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

it.each(['old resolves first', 'old rejects first', 'old resolves last', 'disposed'] as const)(
  'keeps replacement chunk requests isolated: %s',
  async (order) => {
    const old = deferredChunk();
    const replacement = deferredChunk();
    const retained = fakeBundle(0, 0);
    const stale = fakeBundle(1, 0);
    const fresh = fakeBundle(1, 0);
    const streamer = new ChunkStreamer((cx) => cx === 0 ? Promise.resolve(retained) : old.promise, {
      loadRadius: 0, unloadRadius: 2, maxConcurrent: 1,
    });
    const checkpoint = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    streamer.update(0, 0);
    await streamer.whenSettled();
    streamer.update(S, 0);
    let notifications = 0;
    streamer.onChange(() => { notifications++; });
    let settled = false;
    const completion = streamer.whenSettled().then(() => { settled = true; });
    streamer.setLoader(() => replacement.promise);

    if (order === 'disposed') {
      streamer.dispose();
      old.resolve(stale);
      replacement.resolve(fresh);
      await checkpoint();
      expect(settled).toBe(true);
      expect(streamer.pendingCount).toBe(0);
      expect(streamer.getLoaded()).toHaveLength(0);
      expect(notifications).toBe(0);
      return;
    }

    if (order !== 'old resolves last') {
      if (order === 'old resolves first') old.resolve(stale);
      else old.reject(new Error('old worker shut down'));
      await checkpoint();
      expect(streamer.pendingCount).toBe(1);
      expect(settled).toBe(false);
      expect(notifications).toBe(0);
      expect(streamer.getLoaded()).toHaveLength(1);
      expect(streamer.getLoaded()[0].bundle).toBe(retained);
    }

    replacement.resolve(fresh);
    await completion;
    if (order === 'old resolves last') {
      old.resolve(stale);
      await checkpoint();
    }

    expect(streamer.pendingCount).toBe(0);
    expect(notifications).toBe(1);
    expect(streamer.getLoaded()).toHaveLength(2);
    expect(streamer.getLoaded().find((chunk) => chunk.cx === 0)?.bundle).toBe(retained);
    expect(streamer.getLoaded().find((chunk) => chunk.cx === 1)?.bundle).toBe(fresh);
    streamer.dispose();
  },
);


it('publishes the built coarse tier, then upgrades once if the camera approached while loading', async () => {
  const coarseRequest = deferredChunk();
  const fineRequest = deferredChunk();
  const coarse = fakeBundle(4, 0);
  const fine = fakeBundle(4, 0);
  const requestedTiers: Array<string | undefined> = [];
  const streamer = new ChunkStreamer((cx, cy, lod) => {
    if (cx !== 4 || cy !== 0) return Promise.resolve(fakeBundle(cx, cy));
    requestedTiers.push(lod);
    return requestedTiers.length === 1 ? coarseRequest.promise : fineRequest.promise;
  }, { loadRadius: 4, unloadRadius: 6, maxConcurrent: 256 });
  const selectedChunk = () => streamer.getLoaded().find(({ cx, cy }) => cx === 4 && cy === 0);
  let settled = false;
  try {
    streamer.update(0, 0);
    expect(requestedTiers).toEqual(['low']);
    streamer.update(S * 4, 0);
    expect(requestedTiers).toEqual(['low']); // Do not duplicate the original request in flight.
    const completion = streamer.whenSettled().then(() => { settled = true; });

    coarseRequest.resolve(coarse);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(selectedChunk()?.bundle).toBe(coarse);
    expect(selectedChunk()?.lod).toBe('low');
    expect(requestedTiers).toEqual(['low', 'full']); // No second camera movement needed.
    expect(settled).toBe(false);

    streamer.update(S * 4, 0);
    expect(requestedTiers).toEqual(['low', 'full']);
    fineRequest.resolve(fine);
    await completion;
    expect(selectedChunk()?.bundle).toBe(fine);
    expect(selectedChunk()?.lod).toBe('full');
  } finally {
    streamer.dispose();
  }
});

it('preserves the built full tier without reloading if the camera retreated while loading', async () => {
  const held = deferredChunk();
  const full = fakeBundle(0, 0);
  const requestedTiers: Array<string | undefined> = [];
  const streamer = new ChunkStreamer((cx, cy, lod) => {
    if (cx !== 0 || cy !== 0) return Promise.resolve(fakeBundle(cx, cy));
    requestedTiers.push(lod);
    return held.promise;
  }, { loadRadius: 4, unloadRadius: 6, maxConcurrent: 256 });
  const selectedChunk = () => streamer.getLoaded().find(({ cx, cy }) => cx === 0 && cy === 0);
  try {
    streamer.update(0, 0);
    streamer.update(S * 4, 0);
    held.resolve(full);
    await streamer.whenSettled();
    expect(selectedChunk()?.bundle).toBe(full);
    expect(selectedChunk()?.lod).toBe('full');
    streamer.update(0, 0);
    await streamer.whenSettled();
    expect(requestedTiers).toEqual(['full']);
  } finally {
    streamer.dispose();
  }
});

it('drops a queued finer refresh if the camera retreated before dispatch', async () => {
  const blocker = deferredChunk();
  let holdBlocker = false;
  const requestedTiers: Array<string | undefined> = [];
  const streamer = new ChunkStreamer((cx, cy, lod) => {
    if (holdBlocker && cx === 20 && cy === 0) return blocker.promise;
    if (cx === 4 && cy === 0) requestedTiers.push(lod);
    return Promise.resolve(fakeBundle(cx, cy));
  }, { loadRadius: 4, unloadRadius: 30, maxConcurrent: 1 });
  try {
    streamer.update(0, 0);
    await streamer.whenSettled();
    expect(requestedTiers).toEqual(['low']);
    holdBlocker = true;
    streamer.update(S * 20, 0);
    streamer.update(S * 4, 0);
    streamer.update(0, 0);
    blocker.resolve(fakeBundle(20, 0));
    await streamer.whenSettled();
    expect(requestedTiers).toEqual(['low']);
  } finally {
    streamer.dispose();
  }
});
