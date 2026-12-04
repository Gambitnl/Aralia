/**
 * @file entityForgePerf.ts — the Entity Forge's own performance module.
 *
 * The generic probe already answers "how long did this frame take, and which
 * renderer pass drew it". It cannot answer the forge's own question: how much
 * of that frame was the figure being posed, rigged and skinned, and how much
 * was the GPU cloth solve? Those costs happen inside one animation callback
 * and inside the renderer's draw, so they only have names here.
 *
 * This module attaches those names to the forge's session:
 *
 * - `forge: figure update` — the summed figure update per frame (Engine #6
 *   motion/rig/props or the R3F forge's `Entity3D` update), flushed once per
 *   frame so one row means the whole cast.
 * - `forge: cloth solve` — one elapsed reading per executed cloth step, from
 *   the solver's own optional observer (`observeClothSteps`).
 * - Surface stats — figures, body tech, bones, garments, cloth points and
 *   mounted figure triangles, so a slow reading is paired with the cast that
 *   produced it.
 * - `capture` — the conditions the reading was taken under: the document's
 *   visibility and focus, and which performance display was showing. A hidden
 *   page has its animation frames held, so a frame time from that state
 *   describes the hold rather than the forge.
 *
 * It is framework-free on purpose: the Entity Forge has two surfaces — the
 * R3F scene (`EntityForgeScene`) and the raw WebGL Engine #6 studio — and both
 * feed the same runtime. The R3F wrapper lives in `EntityForgePerfView.tsx`.
 *
 * Both spans are elapsed submission time: they can include driver waiting,
 * and a missing row is not proof that the work was free.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 17:13:12
 * Dependents: components/DesignPreview/steps/CharacterEngine6Studio.tsx, components/DesignPreview/steps/EntityForgeScene.tsx, devtools/perf/EntityForgePerfView.tsx
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { Object3D } from 'three';
import { observeClothSteps, type ClothStepReading } from '@/systems/entities3d/three/cloth/clothSystem';
import { trianglesOf } from './sceneInventory';
import { perfSessionForRenderer } from './rendererProbe';

/** What the forge's mounted figure group holds, counted once a second. */
export interface ForgeCensus {
  /** Figure roots: `entity:` groups, or the handles passed explicitly. */
  figures: number;
  /** Figures whose body is a skinned skeleton (no rigid segment body). */
  skinnedBodies: number;
  /** Figures drawn from rigid segment meshes. */
  segmentBodies: number;
  /** Bone count across distinct skeletons; a shared skeleton counts once. */
  bones: number;
  clothGarments: number;
  /** Cloth points (simulated vertices) across those garments. */
  clothPoints: number;
  /** Mounted triangles in the figure roots, shadow and cloth included. */
  triangles: number;
  shadowCasters: number;
}

/** The slice of three's object graph this walk reads. */
interface NodeLike {
  name?: string;
  visible?: boolean;
  isMesh?: boolean;
  isSkinnedMesh?: boolean;
  castShadow?: boolean;
  count?: number;
  children?: NodeLike[];
  userData?: Record<string, unknown>;
  skeleton?: { bones?: unknown[] };
  geometry?: {
    index?: { count: number } | null;
    attributes?: { position?: { count: number } };
    drawRange?: { start: number; count: number };
  };
}

/**
 * Count what the forge is drawing. Hidden nodes are skipped, because a hidden
 * ink shell is not part of the frame even though it is still mounted.
 *
 * `figureRoots` is for a surface whose figures are not `entity:`-named groups
 * (the Engine #6 studio's procedural handles). When given, each root counts as
 * one figure and `root` itself is not walked; otherwise the walk starts at
 * `root` and finds `entity:` groups by name.
 */
export function readForgeCensus(root: Object3D, figureRoots?: readonly Object3D[]): ForgeCensus {
  const census: ForgeCensus = {
    figures: 0,
    skinnedBodies: 0,
    segmentBodies: 0,
    bones: 0,
    clothGarments: 0,
    clothPoints: 0,
    triangles: 0,
    shadowCasters: 0,
  };
  const skeletons = new Set<unknown>();

  const walk = (node: NodeLike, figure: { skinned: boolean } | null, forcedRoot = false): void => {
    if (node.visible === false) return;
    const isFigureRoot = forcedRoot || (figure === null && node.name?.startsWith('entity:') === true);
    const tally = isFigureRoot ? { skinned: false } : figure;
    if (isFigureRoot) census.figures++;

    if (node.isMesh) {
      // The probe's own counter, so the forge row and the panel's scene
      // inventory agree on draw range, indexing and instancing.
      census.triangles += trianglesOf(node as unknown as Parameters<typeof trianglesOf>[0]);
      if (node.castShadow) census.shadowCasters++;
      if (node.isSkinnedMesh) {
        if (tally) tally.skinned = true;
        const skeleton = node.skeleton;
        if (skeleton && !skeletons.has(skeleton)) {
          skeletons.add(skeleton);
          census.bones += skeleton.bones?.length ?? 0;
        }
      }
      if (node.userData?.clothGarment) {
        census.clothGarments++;
        census.clothPoints += node.geometry?.attributes?.position?.count ?? 0;
      }
    }

    for (const child of node.children ?? []) walk(child, tally);

    if (isFigureRoot) {
      if (tally!.skinned) census.skinnedBodies++;
      else census.segmentBodies++;
    }
  };

  if (figureRoots && figureRoots.length > 0) {
    for (const figureRoot of figureRoots) walk(figureRoot as unknown as NodeLike, null, true);
  } else {
    walk(root as unknown as NodeLike, null);
  }
  return census;
}

/**
 * Sums every figure's update cost within one frame.
 *
 * Each figure reports into the same collector; the surface flushes it once per
 * frame so the panel's span is the whole cast, not one figure's share. `take()`
 * returns and resets the pending sum.
 */
export interface ForgeFrameCollector {
  noteFigureUpdate(ms: number): void;
  take(): number;
}

export function createForgeFrameSink(): ForgeFrameCollector {
  let pendingMs = 0;
  return {
    noteFigureUpdate(ms: number) {
      if (Number.isFinite(ms) && ms > 0) pendingMs += ms;
    },
    take() {
      const ms = pendingMs;
      pendingMs = 0;
      return ms;
    },
  };
}

/**
 * The conditions a reading was taken under.
 *
 * The forge is usually measured inside the in-app browser panel, and a hidden
 * document has its animation frames held rather than measured. The HUD is a
 * second reader in the same document. Neither is inside a frame time, so a
 * reading without them cannot be compared to one taken under other conditions.
 */
export interface ForgeCaptureContext {
  /** `document.visibilityState`, or `unknown` with no document. */
  visibility: string;
  /** Whether the document itself had focus; another pane can hold it. */
  focused: boolean;
  /** Which performance display was showing. */
  hud: 'panel' | 'pill' | 'none';
}

export function readForgeCaptureContext(): ForgeCaptureContext {
  if (typeof document === 'undefined') return { visibility: 'unknown', focused: false, hud: 'none' };
  // Read what is actually on screen, not the stored preference: a collapsed or
  // disabled HUD is a different capture from an open one.
  const hud = document.querySelector('[data-testid="perf-panel"]')
    ? 'panel'
    : document.querySelector('button[title="Performance (Alt+P)"]')
      ? 'pill'
      : 'none';
  return {
    visibility: document.visibilityState ?? 'unknown',
    focused: typeof document.hasFocus === 'function' ? document.hasFocus() : false,
    hud,
  };
}

/** One panel line: `visible · unfocused · HUD panel`. */
export function forgeCaptureContextLine(context: ForgeCaptureContext): string {
  return `${context.visibility} · ${context.focused ? 'focused' : 'unfocused'} · HUD ${context.hud === 'none' ? 'off' : context.hud}`;
}

const FORGE_STATS = ['figures', 'bodies', 'bones', 'cloth', 'cloth substeps', 'forge tris', 'capture'] as const;

/**
 * One forge surface's live readings.
 *
 * `renderer` identifies the session: the renderer probe already instrumented
 * it, so an auto-named Engine #6 canvas and a named R3F canvas both resolve.
 */
export interface ForgePerfRuntime {
  noteFigureUpdate(ms: number): void;
  /** Publish this frame's summed figure cost, once. */
  flushFrame(): void;
  /** Refresh the cast readings; throttled to `FORGE_CENSUS_MS`. */
  publishCensus(root: Object3D | null, figureRoots?: readonly Object3D[]): void;
  dispose(): void;
}

/** How often the cast census is refreshed, in milliseconds. */
export const FORGE_CENSUS_MS = 1000;

export function createForgePerfRuntime(renderer: unknown): ForgePerfRuntime {
  let pendingFigureMs = 0;
  let lastCensusAt = -Infinity;
  // The capture conditions get their own window so a frame with no figures yet
  // still records them, and still does not spend the census's second.
  let lastContextAt = -Infinity;
  const session = () => perfSessionForRenderer(renderer);

  // The solver steps inside a garment's draw, once per frame. Report the step
  // it actually ran, not a guess from the substep constants.
  const stopCloth = observeClothSteps((reading: ClothStepReading) => {
    if (reading.renderer !== renderer) return;
    const current = session();
    if (!current) return;
    // Below a tenth of a millisecond the reading is clock noise.
    if (reading.ms >= 0.1) current.span('forge: cloth solve', reading.ms);
    current.setStat('cloth substeps', reading.substeps);
  });

  return {
    noteFigureUpdate(ms: number) {
      if (Number.isFinite(ms) && ms > 0) pendingFigureMs += ms;
    },

    flushFrame() {
      const ms = pendingFigureMs;
      pendingFigureMs = 0;
      if (ms <= 0) return;
      session()?.span('forge: figure update', ms);
    },

    publishCensus(root, figureRoots) {
      const current = session();
      if (!current) return;
      const now = performance.now();
      // The HUD and the page's visibility change rarely, but they must be
      // recorded even before the cast mounts.
      if (now - lastContextAt >= FORGE_CENSUS_MS) {
        lastContextAt = now;
        current.setStat('capture', forgeCaptureContextLine(readForgeCaptureContext()));
      }
      // Resolve the cheap facts first: a frame with no root must not spend the
      // one-second window and delay the first real census.
      if (!root) return;
      if (now - lastCensusAt < FORGE_CENSUS_MS) return;
      lastCensusAt = now;
      const census = readForgeCensus(root, figureRoots);
      current.setStat('figures', census.figures);
      current.setStat('bodies', `${census.skinnedBodies} skinned · ${census.segmentBodies} segments`);
      current.setStat('bones', census.bones);
      current.setStat(
        'cloth',
        census.clothGarments > 0
          ? `${census.clothGarments} garment${census.clothGarments === 1 ? '' : 's'} · ${census.clothPoints.toLocaleString()} points`
          : 'none',
      );
      current.setStat('forge tris', census.triangles.toLocaleString());
      // Cloth can be switched off in the forge toolbar; do not leave the last
      // step's substep count beside a cast that has no garments.
      if (census.clothGarments === 0) current.clearStat('cloth substeps');
    },

    dispose() {
      stopCloth();
      const current = session();
      if (!current) return;
      // Leaving the forge must not leave a stale cast on the next surface.
      for (const name of FORGE_STATS) current.clearStat(name);
    },
  };
}
