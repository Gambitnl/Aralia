/**
 * @file treeScreenLod.ts
 * @description Per-tree screen-height level selection for the streamed world's
 * trees: how tall a tree is on screen, which level it should draw at, and the
 * hysteresis band that stops a stand flickering on a boundary.
 *
 * WHY THIS EXISTS
 * Aralia's only level-of-detail decision for trees is the CHUNK tier
 * (`systems/world3d/lod.ts`: full / mid / low / culled by chunk distance). That
 * tier is per chunk, so a tree 300 m away inside a `full` chunk still draws its
 * whole 7k-20k triangle mesh, and the river mirror draws it again (GG-525).
 * This module adds the per-tree answer: project the tree's own world height,
 * compare it with descending screen-height switches, and let the renderer stop
 * drawing the trees that are too small to read.
 *
 * PORTED FROM
 * `SamG-Coder/ProcThreeTree` `src/lod.js` (MIT, `SamG-Coder/ProcThreeTree`).
 * `selectTreeScreenLod` is that file's `selectTreeLOD` hysteresis walk, and
 * `treeScreenLodPlan` keeps its threshold plan: the near switch is 58% of
 * viewport height scaled by triangle complexity `(tris / 100000)^0.22` clamped
 * to 0.7-1.35, the far switch is 6%, the switches between them are geometric,
 * and the default hysteresis band is 8%. The numbers are kept as they are so a
 * future comparison against the reference reads the same on both sides.
 *
 * WHAT IS ARALIA'S AND NOT THEIRS
 * Their last level is an IMPOSTOR and is still drawn. Aralia has no impostor
 * yet, so here the last level is `none`, at a much lower floor (1.5% of
 * viewport height) than their 6-13% impostor switch, and the intermediate
 * levels all report `full`. The reduced-mesh thresholds are computed and
 * exposed now, but a level can only change what is drawn once a cheap mesh
 * exists to put at it. Below the floor a tree is 16 px tall or shorter on a
 * 1080p screen: the size at which dropping it cannot be seen and the vertex
 * work is real.
 *
 * Pure: no `three` import and no scene state, so the decisions can be tested
 * and reasoned about without a renderer.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 13:59:25
 * Dependents: components/World3D/vegetation/VegetationTreeField.tsx
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * Text a tree must still cover after the level goes up before it goes back
 * down. In percent of the switch's own value, as in the reference: a tree that
 * just crossed 1.5% must reach 1.62% to return to the higher level.
 */
export const TREE_SCREEN_LOD_HYSTERESIS = 8;

/** Screen height, in percent, below which a tree is not drawn at all. */
export const TREE_SCREEN_LOD_FLOOR_PERCENT = 1.5;

/** Screen height of the near switch, before the complexity scale. */
export const TREE_SCREEN_LOD_NEAR_PERCENT = 58;

/** Screen height of the far switch between mesh levels. */
export const TREE_SCREEN_LOD_FAR_PERCENT = 6;

/** Triangle count at which the complexity scale is 1.0 (the reference's unit). */
export const TREE_SCREEN_LOD_TRIANGLES = 100_000;

/** What a level draws. `none` is the only level that removes work today. */
export type TreeLodDetail = 'full' | 'none';

/** One selectable level: the index the selector returns and what it draws. */
export interface TreeScreenLodLevel {
  level: number;
  detail: TreeLodDetail;
}

/** The switches and levels for one tree shape. */
export interface TreeScreenLodPlan {
  /** Descending screen heights, in percent, where the level goes UP. */
  thresholds: readonly number[];
  /** Levels in order. `levels.length === thresholds.length + 1`. */
  levels: readonly TreeScreenLodLevel[];
  /** The floor switch, repeated for callers that only want to know the cut. */
  floorPercent: number;
  hysteresis: number;
  /** The complexity scale the near threshold was multiplied by. */
  complexity: number;
}

export interface TreeScreenLodOptions {
  /**
   * How many reduced MESH levels exist for this geometry. 1 means the only
   * level that exists is the full mesh, which is what ships today. Raise this
   * when a reduced mesh or an impostor is added, and the thresholds for it are
   * already planned.
   */
  meshLevels?: number;
  /** Add the `none` floor level. Off makes the plan pick a mesh level forever. */
  cull?: boolean;
  floorPercent?: number;
  hysteresis?: number;
}

/** The camera facts the mask needs, in scene units. */
export interface TreeLodCamera {
  x: number;
  y: number;
  z: number;
  /**
   * `camera.projectionMatrix.elements[5]`, which is `1 / tan(fovY / 2)` for a
   * perspective camera. Passed rather than imported so this stays pure.
   */
  projectionScale: number;
}

/** The transform arrays a batch already carries. */
export interface TreeLodTrees {
  /** 3 floats per tree, world/scene space. */
  position: Float32Array;
  /** 1 float per tree: the tree's world height in metres. */
  scale: Float32Array;
  count: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * The reference's complexity scale: bushy, high-triangle trees keep their
 * detail further away, simple ones drop it sooner, and the curve is flattened
 * so a 20k tree and a 200k tree do not switch at wildly different distances.
 */
export function treeComplexity(triangleCount: number): number {
  if (!Number.isFinite(triangleCount) || triangleCount <= 0) return 1;
  return clamp((triangleCount / TREE_SCREEN_LOD_TRIANGLES) ** 0.22, 0.7, 1.35);
}

/**
 * Build the switch plan for one tree shape.
 *
 * With `meshLevels: 1` (today's world) this is a single floor switch: the
 * intermediate thresholds have nothing to select, so they are not emitted. The
 * shape of the plan is the reference's, which is why the near/far numbers are
 * still computed and reported.
 */
export function treeScreenLodPlan(
  triangleCount: number,
  options: TreeScreenLodOptions = {},
): TreeScreenLodPlan {
  const meshLevels = Math.max(1, Math.floor(options.meshLevels ?? 1));
  const cull = options.cull ?? true;
  const hysteresis = clamp(options.hysteresis ?? TREE_SCREEN_LOD_HYSTERESIS, 0, 30);
  const complexity = treeComplexity(triangleCount);

  // The floor must stay below the far mesh switch or the thresholds would stop
  // being descending. Their far switch is 6%, so 5.5% is the highest a floor
  // may be while still leaving the mesh levels somewhere to live.
  const floorPercent = clamp(
    options.floorPercent ?? TREE_SCREEN_LOD_FLOOR_PERCENT,
    0.1,
    TREE_SCREEN_LOD_FAR_PERCENT - 0.5,
  );

  const near = TREE_SCREEN_LOD_NEAR_PERCENT * complexity;
  const far = TREE_SCREEN_LOD_FAR_PERCENT;
  const thresholds: number[] = [];

  // The switches between mesh levels: near down to far, geometric, as theirs.
  const meshSwitches = meshLevels - 1;
  for (let i = 0; i < meshSwitches; i++) {
    const value = meshSwitches === 1
      ? near
      : near * (far / near) ** (i / (meshSwitches - 1));
    thresholds.push(Math.round(value));
  }
  if (cull) thresholds.push(floorPercent);

  // One level more than there are switches: the base level always exists, even
  // when the plan is one uncut full mesh with no switches at all.
  const levels: TreeScreenLodLevel[] = Array.from(
    { length: thresholds.length + 1 },
    (_, level) => ({
      level,
      // Every intermediate level draws the full mesh until a cheap one exists;
      // the last level is the floor when culling is on.
      detail: (cull && level === thresholds.length ? 'none' : 'full') as TreeLodDetail,
    }),
  );

  return {
    thresholds,
    levels,
    floorPercent: cull ? thresholds[thresholds.length - 1] : 0,
    hysteresis,
    complexity,
  };
}

/**
 * Pick the level for one screen height, starting from the previous level.
 *
 * The hysteresis walk is the reference's: going UP needs the height to fall
 * below the switch, going DOWN needs it to climb 8% back above that switch, so
 * a camera drifting around a boundary does not rebuild the batch every tick.
 *
 * @param percent Tree height as a percent of viewport height.
 * @param previous The level this tree had last time. 0 is a safe default.
 */
export function selectTreeScreenLod(
  plan: TreeScreenLodPlan,
  percent: number,
  previous = 0,
): number {
  if (!Number.isFinite(percent)) return previous;
  const thresholds = plan.thresholds;
  let level = clamp(Math.floor(previous), 0, thresholds.length);
  while (level < thresholds.length && percent < thresholds[level]) level++;
  while (level > 0 && percent >= thresholds[level - 1] * (1 + plan.hysteresis / 100)) {
    level--;
  }
  return level;
}

/**
 * Tree height as a percent of viewport height for a perspective camera.
 *
 * The reference's projection, kept as it is: NDC height is
 * `height * projectionScale / depth`, NDC spans 2, and the answer is wanted in
 * percent, so the factor is 50.
 */
export function screenHeightPercent(
  worldHeightM: number,
  distanceM: number,
  projectionScale: number,
): number {
  if (!(distanceM > 0)) return worldHeightM > 0 ? Infinity : 0;
  if (!Number.isFinite(worldHeightM) || !Number.isFinite(projectionScale)) return 0;
  return (worldHeightM * projectionScale * 100) / (2 * distanceM);
}

/**
 * One mask for one batch: 1 draws the tree, 0 skips it.
 *
 * `previous` is optional and exists for callers that can keep it: the mask is
 * rebuilt when the camera crosses a chunk, and carrying the last level forward
 * is what makes the hysteresis band do its job across rebuilds.
 */
export function treeScreenLodMask(
  trees: TreeLodTrees,
  plan: TreeScreenLodPlan,
  camera: TreeLodCamera,
  previous?: Uint8Array | null,
): Uint8Array {
  const mask = new Uint8Array(trees.count);
  const top = plan.levels.length - 1;
  const lastIsCull = plan.levels[top]?.detail === 'none';
  const { position, scale } = trees;

  for (let i = 0; i < trees.count; i++) {
    const dx = position[i * 3] - camera.x;
    const dy = position[i * 3 + 1] - camera.y;
    const dz = position[i * 3 + 2] - camera.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const percent = screenHeightPercent(scale[i], distance, camera.projectionScale);
    const level = selectTreeScreenLod(plan, percent, previous?.[i] ?? 0);
    // A level only hides a tree when the plan's last level is the floor.
    mask[i] = lastIsCull && level === top ? 0 : 1;
  }
  return mask;
}
