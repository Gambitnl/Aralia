/**
 * @file createVolumeBubbleClient.ts — the main thread's half of the bubble build.
 *
 * Owns one `volumeBubbleWorker`, sends it the `GroundWorld` once, and turns its
 * messages back into things three.js can draw. Mirrors
 * `createGroundWorkerChunkLoader`, including its self-healing spawn: a worker
 * that dies is replaced on the next build rather than leaving the caller
 * posting into the void.
 *
 * The volume the worker sends becomes the caller's. Edits — carve, bore — run
 * on the main thread against that object, and the worker is never told. One
 * owner, so there is nothing to keep in sync and nothing to drift.
 *
 * `workerFactory` is injectable so a test can drive this with a synchronous
 * fake instead of a real Worker.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 01:52:39
 * Dependents: components/World3D/VolumeGroundBubble.tsx, components/World3D/preparedExcavatedBubble.ts, devtools/excavatedHome/ExcavatedVolumeReview.tsx
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { VoxelVolume, type VolumeSnapshot } from '@/systems/worldforge/terrain/voxelVolume';
import { createWorkerClient } from '@/workers/workerClient';
import type { GroundBand } from '@/systems/worldforge/terrain/materials';
import type {
  BubbleSlab,
  BubbleMeshRecipe,
  BubbleTintField,
} from '@/systems/worldforge/terrain/volumeBubbleCore';

import type { PreparedExcavatedBubbleSource } from './preparedExcavatedBubble';

type WorkerFactory = () => Worker;

const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL('./volumeBubbleWorker.ts', import.meta.url), { type: 'module' });

/** The bubble's voxels and where they sit. Handed over once, at `onFill`. */
export interface BubbleVolume {
  volume: VoxelVolume;
  /** Exact worked surfaces opt in; absent retains natural surface nets. */
  meshRecipe?: BubbleMeshRecipe;
  candidateKey?: string;
  sourceKey?: string;
  sourceRevision?: string;
  originM: [number, number, number];
  cellM: number;
  cellsPerEdge: number;
  /**
   * How many cells TALL the volume is.
   *
   * A bubble was a cube until the town-on-LAND pane asked for a wide, thin one
   * (agora-f452), and everything on this thread that walks a column — the
   * probe, the slab plan a carve re-meshes, the rebase shift — used to derive
   * this from `cellsPerEdge`. It is carried now so there is one answer.
   */
  cellsY: number;
  /** The pre-carve drawn-ground height per column — the strata datum. */
  originalTopY: Float32Array;
  /** How long the fill took INSIDE the worker, ms. */
  fillMs: number;
  solidCells: number;
  slabCount: number;
  /**
   * Which ground this bubble is made of — the stack most of its columns stand
   * on, named (`grassland`, `mountain+snow`, ...). The material is built from
   * it, so a rebuild that changes this key rebuilds the shader.
   */
  stackKey: string;
  /** The bands that stack carries — what the material and any re-mesh read. */
  stack: readonly GroundBand[];
  /** Every stack in the footprint, by key, with its sampled column count. */
  stackCounts: Record<string, number>;
  /** Share of columns whose ground is NOT `stackKey`, 0 to 1. */
  minorityShare: number;
  /**
   * The per-column top tint the worker meshed with — so a MAIN-THREAD re-mesh
   * after a carve or a slump draws the same surface it replaced.
   *
   * It has to cross because the sampler behind it reads the whole
   * `GroundWorld`, and that lives in the worker. Without it every re-meshed
   * slab repainted its full sixteen metres at the bubble's reference tint,
   * which is `settle-hooks.md` gap 1: a visibly darker, rougher patch that
   * spread as a slump touched more slabs.
   */
  tintField: BubbleTintField;
}

/**
 * A trench cut into the bubble BEFORE it is first meshed.
 *
 * A capture-rig feature with a diagnostic job. The incremental path — edit the
 * live volume, re-mesh the slabs the edit touched — puts the right cells in the
 * volume (measured) and the right triangles in the scene (measured) and still
 * draws the trench as a hole. Cutting before the build instead runs the cut
 * through the ONE path nine critic rounds already proved, so a proof frame of a
 * cut face does not depend on the broken one, and the two together say exactly
 * where the fault is.
 */
export interface BubblePreCut {
  xM: number;
  zM: number;
  /** Half-width, metres. */
  radiusM: number;
  depthM: number;
  lengthM: number;
  axis: 'x' | 'z';
}

export interface BubbleRequest {
  centerXM: number;
  centerZM: number;
  extentM: number;
  cellM: number;
  /**
   * Vertical extent, metres — a FLOOR the worker raises to fit the footprint's
   * own relief. Omitted keeps the cube, which is every walking bubble.
   */
  heightM?: number;
  preCut?: BubblePreCut;
  /** New-generation preparation only; never a saved-position migration. */
  preparedSource?: PreparedExcavatedBubbleSource;
  /** The voxels, once. Arrives before any slab. */
  onFill: (v: BubbleVolume) => void;
  /** One mesh slab, as it finishes. Called many times. */
  onSlab: (slab: BubbleSlab) => void;
  /** Every slab has been delivered. */
  onDone: (stats: { meshMs: number; drawnSlabs: number }) => void;
  /** Explicit refusal/crash, never a silent natural-terrain fallback. */
  onError?: (reason: string) => void;
}

export interface VolumeBubbleClient {
  /** Start a build. A newer build supersedes an older one's callbacks. */
  build: (req: BubbleRequest) => void;
  dispose: () => void;
}

/**
 * The ground fields the bubble worker reads (GG-574, 2026-11-02): the surface
 * sampler needs `cols`, `rows` and `heights`; the band stacks need
 * `biomeIds` and `snowLineH`; the town tint needs `townKeepOuts`.
 *
 * The client used to post the whole GroundWorld. For a 700-building town that
 * is a structured clone of about 100 MB (building parts, roofs, occupants),
 * 0.4 s of main-thread time, and the World3D demo paid it two times. Add a
 * field here before volumeBubbleWorker.ts reads it.
 */
export type VolumeBubbleGround = Pick<GroundWorld, 'cols' | 'rows' | 'heights' | 'biomeIds' | 'snowLineH' | 'townKeepOuts'>;

/** The part of a ground the bubble worker needs. Field identities are kept. */
export function volumeBubbleGround(ground: VolumeBubbleGround): VolumeBubbleGround {
  return {
    cols: ground.cols,
    rows: ground.rows,
    heights: ground.heights,
    biomeIds: ground.biomeIds,
    snowLineH: ground.snowLineH,
    townKeepOuts: ground.townKeepOuts,
  };
}

type BubbleWorkerRequest =
  | { type: 'init'; ground: VolumeBubbleGround }
  | ({ type: 'build'; id: number } & Pick<BubbleRequest, 'centerXM' | 'centerZM' | 'extentM' | 'cellM' | 'heightM' | 'preCut' | 'preparedSource'>);

type BubbleWorkerResponse =
  | (Omit<BubbleVolume, 'volume' | 'cellsY'> & { type: 'fill'; id: number; snapshot: VolumeSnapshot; cellsY?: number })
  | { type: 'slab'; id: number; slab: BubbleSlab }
  | { type: 'done'; id: number; meshMs: number; drawnSlabs: number }
  | { type: 'refused'; id: number; reason: string };

export function createVolumeBubbleClient(
  ground: VolumeBubbleGround,
  workerFactory: WorkerFactory = defaultWorkerFactory,
): VolumeBubbleClient {
  let disposed = false;
  let nextId = 1;
  /* Only the newest build's callbacks are live. A stale build's slabs are
   * dropped rather than queued: the player moved, and drawing ground around
   * where they used to stand is worse than drawing nothing. */
  const inFlight = new Map<number, BubbleRequest>();
  const preparedProgress = new Map<number, { filled: boolean; slabs: Set<string> }>();

  const client = createWorkerClient<BubbleWorkerRequest, BubbleWorkerResponse>({
    factory: workerFactory,
    onMessage: (m) => {
      const req = inFlight.get(m.id);
      if (!req) return;
      const progress = preparedProgress.get(m.id);
      const refuse = (reason: string) => { inFlight.delete(m.id); preparedProgress.delete(m.id); req.onError?.(reason); };
      if (m.type === 'fill') {
        const expected = req.preparedSource;
        if (expected && (!progress || progress.filled || m.candidateKey !== expected.candidateKey || m.sourceKey !== expected.sourceKey ||
            m.sourceRevision !== expected.sourceRevision || m.meshRecipe !== expected.meshRecipe || m.cellM !== expected.cellM ||
            m.cellsPerEdge !== expected.cellsPerEdge || m.cellsY !== expected.cellsY ||
            m.snapshot.cellsPerEdge !== expected.cellsPerEdge || (m.snapshot.cellsY ?? m.snapshot.cellsPerEdge) !== expected.cellsY || JSON.stringify(m.originM) !== JSON.stringify(expected.originM))) {
          refuse('Prepared fill source does not match its current request'); return;
        }
        if (progress) progress.filled = true;
        req.onFill({
          volume: VoxelVolume.fromSnapshot(m.snapshot),
          originM: m.originM,
          cellM: m.cellM,
          cellsPerEdge: m.cellsPerEdge,
          cellsY: m.cellsY ?? m.cellsPerEdge,
          originalTopY: m.originalTopY,
          fillMs: m.fillMs,
          solidCells: m.solidCells,
          slabCount: m.slabCount,
          stackKey: m.stackKey,
          stack: m.stack,
          stackCounts: m.stackCounts,
          minorityShare: m.minorityShare,
          tintField: m.tintField,
          ...(m.meshRecipe ? { meshRecipe: m.meshRecipe, candidateKey: m.candidateKey, sourceKey: m.sourceKey, sourceRevision: m.sourceRevision } : {}),
        });
      } else if (m.type === 'slab') {
        if (progress) {
          const key = `${m.slab.cx}:${m.slab.cy}:${m.slab.cz}`;
          if (!progress.filled || progress.slabs.has(key)) { refuse('Prepared slab sequence is incomplete or duplicated'); return; }
          progress.slabs.add(key);
        }
        req.onSlab(m.slab as BubbleSlab);
      } else if (m.type === 'refused') {
        refuse(m.reason);
      } else if (m.type === 'done') {
        if (progress && (!progress.filled || !Number.isSafeInteger(m.drawnSlabs) || m.drawnSlabs < 1 || progress.slabs.size !== m.drawnSlabs)) {
          refuse('Prepared geometry did not deliver its complete slab set'); return;
        }
        inFlight.delete(m.id); preparedProgress.delete(m.id);
        req.onDone({ meshMs: m.meshMs, drawnSlabs: m.drawnSlabs });
      }
    },
    onError: (reason) => {
      const pending = [...inFlight.values()]; inFlight.clear(); preparedProgress.clear();
      for (const request of pending) request.onError?.(reason);
    },
    // Every replacement receives the same ground before its first build. The
    // shared client owns crash termination and rejects obsolete generations.
    onSpawn: (post) => post({ type: 'init', ground: volumeBubbleGround(ground) }),
  });

  const build = (req: BubbleRequest): void => {
    if (disposed) return;
    if (req.preparedSource && req.preCut) throw new Error('A prepared source cannot also request a rig cut');
    client.start();
    // Supersede: anything still in flight belongs to a position the caller has
    // already left behind.
    inFlight.clear(); preparedProgress.clear();
    const id = nextId++;
    inFlight.set(id, req);
    if (req.preparedSource) preparedProgress.set(id, { filled: false, slabs: new Set() });
    client.post({
      type: 'build',
      id,
      centerXM: req.centerXM,
      centerZM: req.centerZM,
      extentM: req.extentM,
      cellM: req.cellM,
      heightM: req.heightM,
      preCut: req.preCut,
      ...(req.preparedSource ? { preparedSource: req.preparedSource } : {}),
    });
  };

  const dispose = (): void => {
    disposed = true;
    inFlight.clear(); preparedProgress.clear();
    try {
      client.dispose();
    } catch {
      /* already gone */
    }
  };

  // The shared client warms and initializes the worker during construction.

  return { build, dispose };
}
