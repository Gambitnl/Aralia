/**
 * @file generateRegion.ts — L1 Region generator (Worldforge build-order item 3).
 *
 * Spec: docs/projects/worldforge/SPEC.md §4 (L1 REGION), §11 (cells canonical).
 * Given an atlas and an anchor cell id, produces a RegionArtifact: a refined
 * heightfield over the cell's neighborhood plus river banks widened from atlas
 * rivers. This is the first slice of generation BELOW Azgaar's deepest zoom.
 *
 * What changed: WF-G4 — bounds are now an anchor-centered REGION_SIZE_FT
 * square (scale-invariant); membership always includes the anchor's 1-ring;
 * rivers/roads are clipped to the window; town sites outside it are dropped.
 * Why: at canonical FEET_PER_FMG_PIXEL the old member-extent bounds collapsed
 * to 0×0 (black demo canvas); at test scales they overshot the spec size.
 * Preserved: spine/artifacts.ts, seedPath.ts, units.ts consumed read-only;
 * C2 civ extraction logic unchanged.
 *
 * 2026-08-18 (Remy call): the L1 heightfield is now the region-weighted
 * COMPOSITE height field (`regionCompositeField.ts` — the module QA'd as
 * `region-terrain`) instead of the IDW + FBM + ridge stack. The composite
 * replaces the former `generateHeightfield` wholesale; the standing decision
 * in `public/visual-quality/verdicts/region-terrain.json` ("NOT WIRED") was
 * lifted after the mountain flank-streak artifact (task d7b60572) was fixed.
 * The composite is fed the atlas erosion bake (rock hardness + discharge,
 * task b25cfbde) — one bake per atlas, memoized here; the "uniform-width
 * channel" half of the region-terrain verdict is now closed.
 *
 * ── Region membership heuristic ─────────────────────────────────────────────
 * Start from the anchor cell and expand outward via true cell adjacency
 * (`pack.cells.c`). Each ring adds all neighbors of current members. Expand
 * until the covered area roughly matches REGION_SIZE_FT × REGION_SIZE_FT
 * (documented in units.ts as 25,000 ft). The heuristic: stop when the bounds
 * of member cells exceed ~1.2× REGION_SIZE_FT on both axes (overshoot slightly
 * to ensure full coverage). This honors SPEC §11: true Voronoi adjacency, not
 * square windows.
 *
 * WF-G4 (2026-06-11, orchestrator): membership is SAMPLING CONTEXT, not the
 * region window. At the canonical scale (FEET_PER_FMG_PIXEL ≈ 9,842.52) a
 * 25,000 ft region is SMALLER than one atlas cell, so the WF-G3 distance
 * clamp admitted nothing beyond the anchor and IDW had a single sample (flat
 * field). The anchor's direct neighbors (1-ring) are therefore ALWAYS
 * admitted regardless of distance — interpolation needs surrounding context
 * at every scale. At test scale (1,000 ft/px) the 1-ring already passed the
 * clamp, so this changes nothing there.
 *
 * ── Region bounds ───────────────────────────────────────────────────────────
 * WF-G4: bounds are an anchor-centered REGION_SIZE_FT square — SCALE-INVARIANT
 * and independent of membership. The previous member-extent-derived bounds
 * collapsed to 0×0 ft at canonical scale (single member point has no extent),
 * which was the true root cause of the demo's black region canvas. A region
 * is now always exactly 25,000 ft per side (SPEC §4), at any feetPerPixel.
 * Rivers/roads are clipped to this window; town sites outside it are dropped.
 *
 * ── Heightfield: the region composite ──────────────────────────────────────
 * `buildWindowComposite` (regionCompositeField.ts) rasters the region-weighted
 * composite over the same window grid (~250×250 @ 100 ft). Each sample blends
 * the geomorphic operators of the regions whose mask reaches it — peak/dune/
 * terrace/erosion/interfluve relief over three noise bands, per-region profile
 * chosen by atlas height class + biome. Seam-safe by construction: world-feet
 * operators, mask kernels exactly 0 at the radius, ascending-id summation, and
 * the window origin snapped to the global lattice (computeRegionBounds), so
 * two adjacent regions read bit-equal values at shared world points.
 *
 * ── Water discipline ────────────────────────────────────────────────────────
 * The composite keeps ocean low by itself (water regions get ~0.01–0.03
 * surface; the drainage/erosion operators are gated off below the waterline).
 * `applyRegionDiscipline` then re-applies the tier's two guarantees that the
 * composite does not carry: the settlement dry-land floor (a per-Locale town
 * pad, not terrain truth) and the belt-and-suspenders cap of any sub-waterline
 * sample to 0.19.
 *
 * ── River banks ─────────────────────────────────────────────────────────────
 * For each `pack.rivers` entry passing through member cells, produce a
 * RegionRiverBank: centerline polyline through the member cell points (feet),
 * widthFt derived from river flux (discharge proxy). Width mapping:
 * widthFt = 50 + sqrt(flux) * 20 (documented heuristic; flux is m³/s from
 * Rivers.generate, so sqrt dampens the range). Carve the heightfield down
 * along the centerline: for each river point, reduce nearby samples by a
 * modest depth (0.02 normalized) within half the river width, creating a
 * channel.
 *
 * ── Town sites (C2) ────────────────────────────────────────────────────────
 * For each burg in member cells (via pack.cells.burg lookup), produce a
 * RegionTownSite. Envelope sizing: sqrt(population) × 80 ft half-extent,
 * clamped to [400, 4000] ft (small hamlet → large city). The town generator
 * (SPEC §6 pass 1) builds inside this envelope later. Gates are computed
 * where roads enter the envelope boundary.
 *
 * ── Roads (C2) ─────────────────────────────────────────────────────────────
 * For each route passing through member cells (searoutes skipped), produce a
 * RegionRoad. Centerline is built from route point [x,y] coords converted to
 * feet, then Chaikin-smoothed (3 iterations). Width mapping by kind:
 *   highway → 44 ft (capital trunk)
 *   road    → 40 ft (main trade routes)
 *   trail   → 20 ft (local paths)
 *   path    →  8 ft (forest spur, Task 7)
 * Heightfield is gently flattened under town envelopes (build sites).
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 00:29:06
 * Dependents: components/DesignPreview/steps/sidebyside/sideBySideTerrainJob.ts, systems/worldforge/bridge/seamProbe.ts, systems/worldforge/region/terrainSource.ts
 * Imports: 18 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  WORLDFORGE_SCHEMA_VERSION,
  type RegionArtifact,
  type RegionCrossing,
  type RegionHeightfield,
  type RegionMarker,
  type RegionRiverBank,
  type RegionRoad,
  type RegionTownSite,
  type RegionZone,
} from '../artifacts';
import {
  childSeedPath,
  worldSeedFromPath,
  type SeedPath,
} from '../seedPath';
import { townEnvelopeHalfFtForPeople, POPULATION_RATE } from '../town/townScale';
import { BoundsFt, Feet, REGION_SIZE_FT } from '../units';
import type { FmgAtlasResult } from '../fmg/generateAtlas';
import type { FmgWorldResult } from '../fmg/generateWorld';
import type { Burg } from '../fmg/burgs-generator';
import type { Route } from '../fmg/routes-generator';
import { keepRoadOffRiversNear, roadCourseFt, ROAD_RIVER_CLEAR_FT, type RoadRiverReach } from './roadCourse';
import { generateRiverCourse } from './riverCourse';
import { riverWidthFt } from './riverWidth';
import { elevationCurveFt, elevationCurveSlopeFt } from '../local/generateLocal';
import { riverChannelSection, riverSegmentWater, segmentWidthM, type RiverClimate, type RiverFallAtlas, type RiverSegmentWater } from './riverChannel';
import { makeAtlasNaturalHeight } from './regionTerrainField';
// Preserve callers' generator import path while the point-sampler module owns
// its shared math directly, avoiding the former reverse import cycle.
export { computeIdwRadiusFt, makeMountainRidgeField } from './regionTerrainField';
import { buildWindowComposite, type CompositeHeightField } from './regionCompositeField';
import { FLOODPLAIN_WIDTHS, normalizedFromFt, riverGradeFt, valleyCutWeight, valleyReachFt, valleyTargetFt, VALLEY_REACH_CAP_FT, VALLEY_SIDE_SLOPE } from './riverValley';
import { bakeAtlasErosion, type AtlasErosionField } from '../erosion/atlasErosionBake';
import {
  buildRiverAttractors,
  pointToSegmentDist,
  riverAnchorsFt,
  type RiverAttractor,
} from './riverAttractors';

/** Normalized waterline: FMG cell h<20 ≙ height < 0.2 in the refined field. */
const WATER_THRESHOLD = 0.2;

/**
 * The lowest dry land, normalized: 6 ft (1.8 m) above the waterline (one
 * normalized unit is 2000 ft in the lowlands). A town's dry floor and a
 * river's floodplain both stand here, so a low river town meets its water.
 */
const DRY_LAND_FLOOR = WATER_THRESHOLD + 0.003;

/** The radius the settlement floor keeps dry, ft: the area the old 0.23 cone
 * held above the waterline ((1 - 0.2 / 0.23) of its 12,500 ft reach). */
const SETTLEMENT_DRY_RADIUS_FT = 1630;

/** The settlement floor's crown: it falls 1 in 200 from the burg point to the
 * dry radius (8 ft, 2.5 m, in all), so a low town drains to its water. */
const SETTLEMENT_CROWN_SLOPE = 1 / 200;

/**
 * One erosion bake per atlas object.
 *
 * The bake (rock hardness + discharge, `erosion/atlasErosionBake.ts`) is a
 * PURE function of the atlas and its own header says it must run ONCE per
 * atlas — never per window. `generateRegion` is the per-window entry point, so
 * the memo lives here, keyed on the atlas object: the first window of an atlas
 * pays the few-tens-of-ms bake, every later window reads the same field.
 * Seam-safe by construction: two adjacent windows share the atlas, so they
 * read bit-identical per-cell hardness/discharge, and the composite sums those
 * per-region constants in ascending-id order.
 *
 * FALLBACK: atlases that are not full FMG results (hand-built test atlases
 * with no `t`/`b`/`area`/`g`/grid precipitation) return undefined, and the
 * composite treats an absent field as REFERENCE rock / REFERENCE flow — the
 * documented fallback, never a second code path.
 */
const erosionBakeCache = new WeakMap<FmgAtlasResult, AtlasErosionField>();

function erosionBakeFor(atlas: FmgAtlasResult): AtlasErosionField | undefined {
  const cells = atlas.pack.cells;
  if (
    !cells.t || !cells.b || !cells.area || !cells.g ||
    !atlas.grid?.cells?.prec
  ) {
    // Not a full FMG result — hand-built synthetic test atlases. Reference
    // rock is the documented fallback (see composite REFERENCE_HARDNESS).
    return undefined;
  }
  const cached = erosionBakeCache.get(atlas);
  if (cached) return cached;
  const field = bakeAtlasErosion({
    p: cells.p as ReadonlyArray<readonly [number, number]>,
    h: cells.h,
    t: cells.t,
    biome: cells.biome,
    fl: cells.fl,
    c: cells.c as ReadonlyArray<ReadonlyArray<number>>,
    area: cells.area,
    b: cells.b,
    g: cells.g,
    gridPrecipitation: atlas.grid.cells.prec,
  });
  erosionBakeCache.set(atlas, field);
  return field;
}

/**
 * THE RIVER GRADE CACHE (towns build down to the river, Remy 2026-11-01).
 * A river's flood level along its FULL course (`riverValley.ts`), keyed on
 * the atlas's cell-point array (one per atlas) and then on river id and
 * sample spacing (the course resolves at twice the spacing). Every window of
 * an atlas reads the same grade at a shared point, which is the seam contract.
 */
const riverGradeCache = new WeakMap<object, Map<string, Float64Array>>();

/**
 * A pack cell's climate for the river flood ratio (GG-540): FMG rainfall is
 * the grid cell's `prec` x 100 mm a year (FMG `units.ts` `getPrecipitation`),
 * temperature its `temp` in deg C. Undefined when the atlas carries no grid
 * climate (hand-built test atlases), and the river reads the reference ratio.
 */
function riverClimateOf(atlas: FmgAtlasResult): ((cell: number) => RiverClimate | undefined) | undefined {
  const g = atlas.pack.cells.g;
  const prec = atlas.grid?.cells?.prec;
  const temp = (atlas.grid?.cells as { temp?: ArrayLike<number> } | undefined)?.temp;
  if (!g || !prec || !temp) return undefined;
  return (cell) => {
    const gi = g[cell];
    if (gi == null) return undefined;
    return { precipMm: prec[gi] * 100, tempC: temp[gi] };
  };
}

/**
 * The grade at each point of a published centerline, which is a clipped
 * slice of `course` (its clip points lie on course segments): each point
 * takes the grade interpolated on the course segment it falls on. A forward
 * scan from the last match keeps it linear; a miss rescans the whole course.
 */
function gradeAlongCourse(
  centerline: Array<[Feet, Feet]>,
  course: Array<[Feet, Feet]>,
  grade: ArrayLike<number>,
): number[] {
  const out: number[] = [];
  let from = 0;
  const scan = (p: [Feet, Feet], lo: number, hi: number) => {
    let best = { d: Number.POSITIVE_INFINITY, k: lo, t: 0 };
    for (let k = Math.max(0, lo); k < Math.min(course.length - 1, hi); k++) {
      const [ax, ay] = course[k];
      const [bx, by] = course[k + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / lenSq)) : 0;
      const d = Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy));
      if (d < best.d) best = { d, k, t };
    }
    return best;
  };
  for (const p of centerline) {
    let hit = scan(p, from - 2, from + 64);
    if (hit.d > 1) hit = scan(p, 0, course.length);
    from = hit.k;
    out.push(grade[hit.k] + (grade[Math.min(hit.k + 1, course.length - 1)] - grade[hit.k]) * hit.t);
  }
  return out;
}

/** The composite ground read along a course, in tiles of one region window
 * each: a window's field sees only the regions near it, and the composite's
 * seam contract gives every field the same value at a shared world point. */
const GRADE_TILE_FT = REGION_SIZE_FT;
const compositeTileCache = new WeakMap<object, Map<string, CompositeHeightField>>();

function compositeGroundFt(
  key: object,
  /** What else the field depends on (scale, world seed), so two callers of one atlas never share a wrong tile. */
  scope: string,
  build: (bounds: BoundsFt) => CompositeHeightField,
  x: Feet,
  y: Feet,
): number {
  let tiles = compositeTileCache.get(key);
  if (!tiles) compositeTileCache.set(key, (tiles = new Map()));
  const tx = Math.floor(x / GRADE_TILE_FT);
  const ty = Math.floor(y / GRADE_TILE_FT);
  const tileKey = `${scope}|${tx},${ty}`;
  let field = tiles.get(tileKey);
  if (!field) {
    field = build({ x: tx * GRADE_TILE_FT, y: ty * GRADE_TILE_FT, width: GRADE_TILE_FT, height: GRADE_TILE_FT });
    tiles.set(tileKey, field);
  }
  return elevationCurveFt(field.sample(x, y));
}

export interface GenerateRegionOptions {
  /** Feet per FMG pixel (Lane B's canonical converter; pass any plausible value for tests). */
  feetPerPixel: number;
  /** Heightfield sample spacing, feet. Default 100 (SPEC §4 L1 target). */
  resolutionFt?: number;
  /**
   * Optional full world result (from generateFmgWorld). When provided,
   * civilization data (burgs, routes) is used to populate townSites and roads.
   * When omitted, these arrays remain empty (atlas-only mode, C1 compat).
   */
  world?: FmgWorldResult;
  /**
   * Optional window center override, in atlas/graph PIXELS. Used when entering a
   * settlement: the burg sits anywhere within its (far larger) cell, so the
   * Locale window is centered on the burg's position rather than the cell site.
   * Defaults to the anchor cell's Voronoi site.
   */
  windowCenterPx?: readonly [number, number];
  /** Survey windows have no settlement at their camera center. Existing entry
   * callers keep the original dry-land guarantee unless they explicitly opt out. */
  applySettlementFloor?: boolean;
  /** Retained sources 2 and 4 averaged the carved valley back into the town. */
  legacyTownGrading?: boolean;
}

/**
 * Generate a RegionArtifact: refined heightfield + river banks for the
 * neighborhood of the anchor cell.
 *
 * @param atlas - The FMG atlas result (pack cells, rivers, grid).
 * @param anchorCellId - Pack cell id to center the region on.
 * @param worldSeedPath - Root seed path for the world (e.g. `wf:1337`).
 * @param opts - Conversion + resolution options.
 */
export function generateRegion(
  atlas: FmgAtlasResult,
  anchorCellId: number,
  worldSeedPath: SeedPath,
  opts: GenerateRegionOptions,
): RegionArtifact {
  const { feetPerPixel, resolutionFt = 100 } = opts;
  const { pack } = atlas;
  const cellsN = pack.cells.h.length;

  // Validate anchor cell
  if (anchorCellId < 0 || anchorCellId >= cellsN) {
    throw new Error(`Anchor cell id ${anchorCellId} out of range [0, ${cellsN})`);
  }

  // ── Region membership: expand rings via true cell adjacency ───────────
  const memberCells = expandRegionMembership(pack.cells.c, anchorCellId, pack.cells.p, feetPerPixel);

  // ── Bounds: REGION_SIZE_FT window (WF-G4, scale-invariant), centered on the
  // anchor cell's site — or on an explicit point (e.g. a burg) when given.
  const bounds = computeRegionBounds(
    anchorCellId,
    pack.cells.p,
    feetPerPixel,
    opts.windowCenterPx,
    resolutionFt,
  );

  // ── Seed path for this region ─────────────────────────────────────────
  const regionPath = childSeedPath(worldSeedPath, `cell:${anchorCellId}`);

  // ── Heightfield: IDW base + multi-octave value noise ──────────────────
  // Open-region seam purity (2026-07-02): the IDW base no longer samples the
  // per-region BFS membership (which differed across adjacent windows and
  // left a residual step at region handoffs). Each sample interpolates over
  // ALL cells within a fixed world-feet radius of the SAMPLE POINT — a pure
  // function of world position — so two regions agree exactly at shared
  // world points. Membership below remains the locality context for rivers,
  // civilization, and biome extraction only.
  // Settlement dry-land guarantee (2026-07-04): a burg is placed on genuine land
  // (FMG h≥20) but a low-lying coastal one (h at/just above 20, ringed by ocean
  // cells) interpolates to a surface at/just below the 0.2 waterline — so the
  // whole town window floods to `water` biome (the "town sitting in water" bug).
  // When we enter a settlement (windowCenterPx given), we anchor a dry floor at
  // the burg point so the town center — and everything above it — stays land.
  // This is a single standalone Locale window (not seam-streamed), so a local
  // floor here does not affect open-world region handoffs.
  const settlementFloor = opts.windowCenterPx && opts.applySettlementFloor !== false
    ? {
        x: opts.windowCenterPx[0] * feetPerPixel,
        y: opts.windowCenterPx[1] * feetPerPixel,
        // Just above the waterline: the town reads as low coastal land, not sea.
        // TOWNS BUILD DOWN TO THE RIVER (2026-11-01): 0.03 normalized is 60 ft
        // (18 m), not "just above". With the old cone (0.23 at the burg point,
        // falling to 0 at half the window) every low river town stood on an
        // 18 m mound, and the 3D river cut a gorge through it (Fapolis, seed
        // 42). Now a LEVEL dry disk at DRY_LAND_FLOOR over the same area the
        // cone kept dry, with a 1 in 8 edge down to the water.
        minHeight: DRY_LAND_FLOOR,
      }
    : undefined;

  // ── Heightfield: the region composite (2026-08-18, Remy call) ────────────
  // The L1 terrain is now the region-weighted composite height field
  // (`regionCompositeField.ts` — the module QA'd as `region-terrain`: crest
  // lines, valleys, drainage networks, plain structure), replacing the
  // IDW + FBM + ridge stack below. The standing decision recorded in
  // `public/visual-quality/verdicts/region-terrain.json` ("NOT WIRED into
  // generateRegion.ts") was lifted 2026-08-18 after the mountain flank-streak
  // artifact (task d7b60572) was fixed in the composite.
  //
  // The composite is seam-safe by construction — world-feet operators, mask
  // kernels that are exactly 0 at the radius, and ascending-id summation — so
  // the open-region seam contract (two adjacent regions agree at shared world
  // points) holds without any extra work here.
  // The atlas erosion bake (rock hardness + discharge) feeds the composite's
  // per-cell rock — the "Rock hardness + atlas erosion bake" planmap feature
  // (task b25cfbde), wired here 2026-08-18. The bake runs once per atlas
  // (memoized above); absent on non-full test atlases, the composite uses
  // reference rock. The bake is a pure function of the atlas, so seam purity
  // is preserved: shared world points read the same per-cell constants.
  const erosion = erosionBakeFor(atlas);
  const { heightfield } = buildWindowComposite(
    pack.cells.p,
    pack.cells.h,
    (pack.cells as unknown as { biome?: ArrayLike<number> }).biome,
    feetPerPixel,
    worldSeedFromPath(worldSeedPath), // the WORLD seed — never a region seed
    bounds,
    resolutionFt,
    erosion,
  );
  // Post-raster discipline the composite does not carry: the settlement
  // dry-land floor (a per-Locale town pad, not terrain truth) and the water
  // re-clamp (ocean must never read above the waterline). Both are pure
  // functions of world position + the floor anchor, so seam purity holds.
  applyRegionDiscipline(heightfield, bounds, settlementFloor);

  // ── Rivers: banks for rivers passing through member cells ─────────────
  const memberSet = new Set(memberCells);

  // River-bearing settlements pull their river through town. The atlas already
  // says which river a burg sits on (cells.r); the cell-center chord just could
  // not express it at this zoom. The rule lives in `riverAttractors.ts` because
  // the town tier must build the IDENTICAL set to derive the identical course.
  const riverAttractors = buildRiverAttractors(
    opts.world?.pack.burgs ?? [],
    pack.cells.p,
    (pack.cells as unknown as { r?: ArrayLike<number> }).r,
    (pack.rivers ?? []) as Array<{ i: number; cells: number[] }>,
    feetPerPixel,
  );

  const naturalHeight = makeAtlasNaturalHeight(
    pack.cells.p,
    pack.cells.h,
    feetPerPixel,
    worldSeedFromPath(regionPath),
    resolutionFt,
  );

  // The ground along a river's whole course, for its grade (riverValley.ts):
  // the same composite as the window, built per region-sized tile.
  const groundScope = `${feetPerPixel}|${worldSeedFromPath(worldSeedPath)}|${erosion ? 'bake' : 'ref'}`;
  const courseGround = {
    key: pack.cells.p as object,
    scope: groundScope,
    ftAt: (x: Feet, y: Feet) => compositeGroundFt(pack.cells.p as object, groundScope, (tile) => buildWindowComposite(
      pack.cells.p,
      pack.cells.h,
      (pack.cells as unknown as { biome?: ArrayLike<number> }).biome,
      feetPerPixel,
      worldSeedFromPath(worldSeedPath),
      tile,
      GRADE_TILE_FT, // one raster sample: only the field is read
      erosion,
    ).field, x, y),
  };

  // GG-582: each river's full course and the distance a road keeps from it,
  // filled by the river pass and read by the road pass below.
  const roadReaches: RoadRiverReach[] = [];
  // Track river influence while the full course is in hand. A clipped town
  // centerline would miss the floodplain just outside the settlement.
  const valleyProtection = opts.world && !opts.legacyTownGrading && pack.rivers?.length
    ? new Float32Array(heightfield.samples.length) : undefined;
  const rivers = generateRiverBanks(
    pack.rivers ?? [],
    {
      p: pack.cells.p,
      h: pack.cells.h,
      fl: (pack.cells as unknown as { fl?: ArrayLike<number> }).fl ?? [],
      f: (pack.cells as unknown as { f?: ArrayLike<number> }).f,
      features: (pack as unknown as { features?: RiverFallAtlas['features'] }).features,
      rivers: (pack.rivers ?? []) as RiverFallAtlas['rivers'],
      // GG-540: each river's flood ratio comes from its catchment's climate.
      // FMG keeps rainfall and temperature on the grid cell under each pack
      // cell: rainfall is `prec` x 100 mm a year (FMG `getPrecipitation`),
      // temperature is deg C. Hand-built atlases carry neither.
      climate: riverClimateOf(atlas),
    },
    pack.cells.p,
    memberSet,
    feetPerPixel,
    heightfield,
    bounds,
    regionPath,
    naturalHeight,
    riverAttractors,
    courseGround,
    roadReaches,
    valleyProtection,
  );

  // ── Town sites + roads (C2) ─────────────────────────────────────────
  // When world data is available, populate civilization arrays from burgs
  // and routes. Atlas-only input (no world) yields empty arrays (C1 compat).
  const { townSites, roads } = generateCivData(
    opts.world,
    memberCells,
    memberSet,
    pack.cells.p,
    pack.cells.burg,
    feetPerPixel,
    bounds,
    heightfield,
    roadReaches,
    valleyProtection,
  );
  // Crossings are Region facts, not renderer guesses. Derive them only after
  // both independently generated source networks have their final smoothed,
  // clipped geometry so every downstream view receives the same receipt.
  const crossings = deriveRegionCrossings(roads, rivers);

  // ── Markers + zones flow-down (detail-density pass, 2026-06-11) ───────
  // Points of interest inside the window inherit from the atlas marker
  // layer; world event zones apply when the window's cells intersect the
  // zone's cell set. Empty without world data, like townSites/roads.
  const { markers, zones } = extractWorldOverlays(
    opts.world,
    anchorCellId,
    memberCells,
    pack.cells.p,
    feetPerPixel,
    bounds,
  );

  // ── Biome tint sites (multi-biome blend, 2026-06-12) ──────────────────
  const biomeSites = extractBiomeSites(opts.world, memberCells, pack.cells.p, feetPerPixel, bounds);

  return {
    layer: 'region',
    schemaVersion: WORLDFORGE_SCHEMA_VERSION,
    seedPath: regionPath,
    ...(opts.legacyTownGrading ? {} : { terrainSourceRevision: 5 as const }),
    bounds,
    heightfield,
    rivers,
    roads,
    crossings,
    townSites,
    markers,
    zones,
    biomeSites,
  };
}

/**
 * Post-raster discipline the composite field does not carry, applied after
 * `buildWindowComposite` so the artifact's heightfield keeps the region tier's
 * two hard guarantees:
 *
 * 1. Settlement dry-land floor: when entering a settlement (`windowCenterPx`),
 *    lift the town center to `minHeight`, tapering to no lift by the window's
 *    half-extent so genuine offshore water near the edge stays wet. The old
 *    pipeline applied this to the IDW base before noise; here it applies to
 *    the final composite surface — the guarantee (town center reads as land)
 *    is identical, and the composite's local relief rides above the floor.
 * 2. Water re-clamp: a sample that reads below the waterline is capped at
 *    just below it (0.19). The composite keeps ocean low by construction —
 *    water regions get ~0.01–0.03 surface and the drainage/erosion operators
 *    are gated off below the line — but the cap is the same belt-and-suspenders
 *    rule the old pipeline applied after its noise pass, and it costs nothing.
 *    Genuine land valley floors are safe: the composite's erosion cut fades to
 *    exactly 0 at the waterline (`erosionRelief`), so no land sample is pushed
 *    across it.
 *
 * Both steps are pure functions of world position + the floor anchor, so the
 * cross-region seam contract holds: two adjacent windows apply the identical
 * transformation at a shared world point.
 */
function applyRegionDiscipline(
  hf: RegionHeightfield,
  bounds: BoundsFt,
  settlementFloor?: { x: number; y: number; minHeight: number },
): void {
  const floorReachFt = Math.min(bounds.width, bounds.height) / 2;
  const floorReachSq = floorReachFt * floorReachFt;
  for (let i = 0; i < hf.samples.length; i++) {
    let s = hf.samples[i];
    if (settlementFloor) {
      const col = i % hf.width;
      const row = (i - col) / hf.width;
      const fdx = bounds.x + col * hf.resolutionFt - settlementFloor.x;
      const fdy = bounds.y + row * hf.resolutionFt - settlementFloor.y;
      const fdSq = fdx * fdx + fdy * fdy;
      if (fdSq < floorReachSq) {
        // A gentle crown inside the dry radius (1 in 200 down from the burg
        // point, so rain drains off a low town instead of pooling on a dead
        // level disk), then down at 1 in 8 until it is under the water and
        // does nothing. Normalized units are 2000 ft each in the lowlands.
        const d = Math.sqrt(fdSq);
        const crown = (Math.max(0, SETTLEMENT_DRY_RADIUS_FT - d) * SETTLEMENT_CROWN_SLOPE) / 2000;
        const beyond = Math.max(0, d - SETTLEMENT_DRY_RADIUS_FT);
        const target = settlementFloor.minHeight + crown - (beyond * VALLEY_SIDE_SLOPE) / 2000;
        if (s < target) s = target;
      }
    }
    if (s < WATER_THRESHOLD) {
      s = Math.min(s, WATER_THRESHOLD - 0.01);
    }
    hf.samples[i] = s;
  }
}

/**
 * Member cells' centers + biome colors, kept when they fall inside the
 * window (plus a quarter-window margin so borders blend ACROSS the edge
 * instead of snapping at it). Undefined without world data — the renderer
 * then keeps the single anchor-color tint (back-compat).
 */
function extractBiomeSites(
  world: FmgWorldResult | undefined,
  memberCells: number[],
  cellPoints: Array<[number, number]> | Float64Array[] | number[][],
  feetPerPixel: number,
  bounds: BoundsFt,
): RegionArtifact['biomeSites'] {
  const biome = world?.pack.cells.biome;
  const colors = world?.biomesData?.color;
  if (!biome || !colors) return undefined;

  const margin = bounds.width * 0.25;
  const sites: NonNullable<RegionArtifact['biomeSites']> = [];
  for (const id of memberCells) {
    const p = cellPoints[id];
    if (!p) continue;
    const x = p[0] * feetPerPixel;
    const y = p[1] * feetPerPixel;
    if (
      x < bounds.x - margin || x > bounds.x + bounds.width + margin ||
      y < bounds.y - margin || y > bounds.y + bounds.height + margin
    ) continue;
    const color = colors[biome[id]];
    if (typeof color === 'string') sites.push({ x, y, color });
  }
  return sites.length > 0 ? sites : undefined;
}

/**
 * Inherit atlas-layer markers and zones into the region window.
 * Markers: position inside the window (feet). Zones: the window is "inside"
 * a zone when the anchor cell or any member cell whose center lies within
 * the window belongs to the zone's cell set.
 */
function extractWorldOverlays(
  world: FmgWorldResult | undefined,
  anchorCellId: number,
  memberCells: number[],
  cellPoints: Array<[number, number]>,
  feetPerPixel: number,
  bounds: BoundsFt,
): { markers: RegionMarker[]; zones: RegionZone[] } {
  const packAny = world?.pack as unknown as {
    markers?: Array<{ type: string; icon: string; x: number; y: number }>;
    zones?: Array<{ type: string; name: string; cells: number[] }>;
  } | undefined;
  if (!packAny) return { markers: [], zones: [] };

  const inBounds = (xFt: number, yFt: number): boolean =>
    xFt >= bounds.x && xFt <= bounds.x + bounds.width &&
    yFt >= bounds.y && yFt <= bounds.y + bounds.height;

  const markers: RegionMarker[] = [];
  for (const m of packAny.markers ?? []) {
    const xFt = m.x * feetPerPixel;
    const yFt = m.y * feetPerPixel;
    if (!inBounds(xFt, yFt)) continue;
    markers.push({ type: m.type, icon: m.icon, x: xFt, y: yFt });
  }

  // Window cells: the anchor plus members whose centers fall in the window
  const windowCells = new Set<number>([anchorCellId]);
  for (const id of memberCells) {
    const p = cellPoints[id];
    if (p && inBounds(p[0] * feetPerPixel, p[1] * feetPerPixel)) windowCells.add(id);
  }

  const zones: RegionZone[] = [];
  for (const z of packAny.zones ?? []) {
    if (z.cells.some((c) => windowCells.has(c))) {
      zones.push({ type: z.type, name: z.name });
    }
  }

  return { markers, zones };
}

/**
 * Expand region membership from anchor cell via BFS over true cell adjacency.
 * Stop when bounds exceed ~1.2× REGION_SIZE_FT on both axes.
 * Exported for use by proof renderers and tests.
 */
export function expandRegionMembership(
  adjacency: number[][],
  anchorCellId: number,
  cellPoints: Array<[number, number]>,
  feetPerPixel: number,
): number[] {
  const targetSize = REGION_SIZE_FT * 1.2; // overshoot slightly for full coverage
  const members = new Set<number>([anchorCellId]);
  let frontier = [anchorCellId];

  // WF-G3 fix (2026-06-11, orchestrator): the original loop checked bounds
  // only AFTER admitting a whole ring, so one giant ocean neighbor (coarse
  // pack cells offshore) could explode the bounds from ~20k ft to >150k ft
  // in a single step — found via the live demo's black region canvas on
  // clicked anchors (#1928/#2275). Fix: admit a neighbor only if its center
  // lies within targetSize (Chebyshev) of the ANCHOR center. Expansion now
  // terminates naturally at far-centered ocean giants and the region is
  // hard-bounded to ≤ 2×targetSize by construction. Pre-release golden
  // regeneration recorded in the Worldforge tracker.
  const [ax, ay] = cellPoints[anchorCellId];
  const maxOffsetPx = targetSize / feetPerPixel;
  const withinReach = (cellId: number): boolean => {
    const p = cellPoints[cellId];
    if (!p) return false;
    return Math.abs(p[0] - ax) <= maxOffsetPx && Math.abs(p[1] - ay) <= maxOffsetPx;
  };

  // WF-G4: always admit the anchor's direct neighbors (1-ring) — at canonical
  // scale the region window is smaller than one cell, so the distance clamp
  // alone leaves IDW with a single sample and the heightfield goes flat.
  // Bounds no longer derive from members, so far-centered giants are harmless
  // here (they only contribute a low-weight IDW sample).
  for (const neighborId of adjacency[anchorCellId] ?? []) {
    if (!members.has(neighborId) && cellPoints[neighborId]) {
      members.add(neighborId);
      frontier.push(neighborId);
    }
  }

  while (frontier.length > 0) {
    const nextFrontier: number[] = [];
    for (const cellId of frontier) {
      const neighbors = adjacency[cellId] ?? [];
      for (const neighborId of neighbors) {
        if (!members.has(neighborId) && withinReach(neighborId)) {
          members.add(neighborId);
          nextFrontier.push(neighborId);
        }
      }
    }

    // Stop early once the covered area reaches the target on both axes.
    const memberArray = Array.from(members);
    const bounds = computeMemberBounds(memberArray, cellPoints, feetPerPixel);
    if (bounds.width >= targetSize && bounds.height >= targetSize) {
      break;
    }

    frontier = nextFrontier;
  }

  return Array.from(members).sort((a, b) => a - b);
}

/**
 * Compute the region window: an anchor-centered square of REGION_SIZE_FT per
 * side (WF-G4). Scale-invariant by design — a region is always 25,000 ft
 * regardless of feetPerPixel, so the canonical scale (where one atlas cell is
 * far larger than the window) and test scales behave identically.
 * Exported for proof renderers and tests.
 */
export function computeRegionBounds(
  anchorCellId: number,
  cellPoints: Array<[number, number]>,
  feetPerPixel: number,
  // Optional window center override, in atlas/graph PIXELS. When a settlement is
  // entered, the burg sits anywhere within its (far larger) cell, so centering
  // on the cell site would miss it; the caller passes the burg's position here
  // so the Locale window frames the town. Defaults to the cell's Voronoi site.
  centerPx?: readonly [number, number],
  // Heightfield sample spacing, feet. The window origin snaps to this global
  // lattice (seam purity, 2026-07-02): with every region's samples sitting on
  // the SAME world-feet grid, adjacent regions share identical sample points,
  // so bilinear reads at shared world points agree exactly. Unsnapped origins
  // left a ~1 ft bilinear-reconstruction residual at region handoffs even
  // with a world-pure continuous field. Shifts the window ≤ resolution/2.
  resolutionFt = 100,
): BoundsFt {
  const [px, py] = centerPx ?? cellPoints[anchorCellId];
  const cx = px * feetPerPixel;
  const cy = py * feetPerPixel;
  return {
    x: Math.round((cx - REGION_SIZE_FT / 2) / resolutionFt) * resolutionFt,
    y: Math.round((cy - REGION_SIZE_FT / 2) / resolutionFt) * resolutionFt,
    width: REGION_SIZE_FT,
    height: REGION_SIZE_FT,
  };
}

/**
 * Compute axis-aligned bounds of member cell centers, converted to feet.
 * Still used by the membership BFS as its coverage stop heuristic; no longer
 * used for the artifact bounds (see computeRegionBounds, WF-G4).
 */
function computeMemberBounds(
  memberCells: number[],
  cellPoints: Array<[number, number]>,
  feetPerPixel: number,
): BoundsFt {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const cellId of memberCells) {
    const [px, py] = cellPoints[cellId];
    const x = px * feetPerPixel;
    const y = py * feetPerPixel;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  // Pad by 5% on each side to avoid edge artifacts
  const padX = (maxX - minX) * 0.05;
  const padY = (maxY - minY) * 0.05;
  return {
    x: minX - padX,
    y: minY - padY,
    width: (maxX - minX) + padX * 2,
    height: (maxY - minY) + padY * 2,
  };
}

/**
 * Generate river banks: centerline polylines + heightfield carving.
 * Width: `riverWidthFt` of the atlas water count, at each point (one water,
 * 2026-10-30); the bank's `widthFt` stays the mouth's.
 * Carve depth: the channel's flood depth at each point (`riverChannel.ts`).
 */
function generateRiverBanks(
  rivers: Array<{ i: number; cells: number[]; discharge: number; width: number }>,
  fallAtlas: RiverFallAtlas,
  cellPoints: Array<[number, number]>,
  memberSet: Set<number>,
  feetPerPixel: number,
  heightfield: RegionHeightfield,
  bounds: BoundsFt,
  regionPath: SeedPath,
  naturalHeight: (x: Feet, y: Feet) => number,
  riverAttractors: Map<number, RiverAttractor[]>,
  courseGround: { key: object; scope: string; ftAt: (x: Feet, y: Feet) => number },
  roadReaches: RoadRiverReach[] = [],
  valleyProtection?: Float32Array,
): RegionRiverBank[] {
  const banks: RegionRiverBank[] = [];
  let grades = riverGradeCache.get(courseGround.key);
  if (!grades) riverGradeCache.set(courseGround.key, (grades = new Map()));
  // The valley floor stays land: just above the waterline.
  const valleyFloorFt = elevationCurveFt(DRY_LAND_FLOOR);

  for (const river of rivers) {
    // Locality prefilter: the river must touch the membership context at all.
    if (!river.cells.some((c) => memberSet.has(c))) continue;

    const anchors = riverAnchorsFt(river.cells, cellPoints, feetPerPixel);
    if (anchors.length < 2) continue;

    // Width from flux (discharge proxy). sqrt dampens the range; +50 ensures
    // even small streams have visible banks.
    const widthFt = riverWidthFt(river.discharge);

    // ONE course, generated from the FULL unclipped anchor line so two adjacent
    // windows read the same river at a shared world point (seam purity). The
    // artifact stores a clipped SLICE of this exact line and the heightfield is
    // carved along it, so the drawn river and the carved channel can no longer
    // disagree — they were three separate lines before (raw stored, smoothed
    // carved, smoothed-again at draw).
    const course = generateRiverCourse(anchors, {
      sampleHeight: naturalHeight,
      attractors: riverAttractors.get(river.i) ?? [],
      // Match the heightfield's own resolution: a river resolved coarser than
      // the terrain it cuts cannot follow that terrain.
      targetSegmentFt: heightfield.resolutionFt * 2,
      widthFt,
    });

    const centerline = clipPolylineToBounds(course, bounds);
    if (centerline.length < 2) continue;

    // THE WATER ALONG THE RIVER (one water, 2026-10-30): each atlas segment
    // carries its own water count, width and fall (`riverChannel.ts`). A
    // point takes the segment of the anchor line nearest it: the course is
    // that line, smoothed and pulled through its towns.
    const water = riverSegmentWater(fallAtlas, river.i, feetPerPixel, elevationCurveFt);
    const segmentAt = (p: [number, number]): RiverSegmentWater => {
      let best = 0;
      let bestD = Infinity;
      for (let k = 0; k < water.length; k++) {
        const d = pointToSegmentDist(p[0], p[1], anchors[k][0], anchors[k][1], anchors[k + 1][0], anchors[k + 1][1]);
        if (d < bestD) { bestD = d; best = k; }
      }
      return water[best];
    };
    const centerWater = centerline.map(segmentAt);
    banks.push({
      riverId: river.i,
      centerline,
      widthFt,
      widthFtAt: centerWater.map((w) => w.widthFt),
      slopeAt: centerWater.map((w) => w.slope),
    });
    // The channel's flood depth for each atlas segment, ft.
    const depthFtOf = new Map<RiverSegmentWater, number>();
    // GG-540 (2026-11-02): each segment now carries its climate-derived flood
    // ratio (`w.floodRatio`), but the channel still cuts with the stated 3.
    // The width here is the map's, tied to the MEAN flow (Moody and Troutman
    // 2002), so a larger flood can only deepen the channel: the derived ratio
    // (up to 22 in dry catchments) cut V channels 13 to 26 m deep where real
    // dry rivers are wide and shallow. The width law at the bankfull flow
    // comes first (GG-540's follow-up).
    for (const w of water) depthFtOf.set(w, riverChannelSection(segmentWidthM(w), w.slope).depthM / 0.3048);
    const courseWater = course.map(segmentAt);
    // GG-582: a road keeps half the river's width plus ROAD_RIVER_CLEAR_FT from
    // the full course, at each point's own segment width. The town tier builds
    // the same clearance (`townRiverRoadReachFt`), so the two draw one road.
    roadReaches.push({ line: course, clear: ROAD_RIVER_CLEAR_FT, clearAt: courseWater.map((w) => w.widthFt / 2 + ROAD_RIVER_CLEAR_FT) });
    // The river's flood level along its whole course (towns build down to
    // the river, 2026-11-01): one grade per river for every window.
    // GG-536 (2026-11-01): the grade also falls at the atlas grade at least
    // (a dead level bed drains the live river), down to twice the channel's
    // flood depth under the ground at most.
    const gradeKey = `${courseGround.scope}|${heightfield.resolutionFt}|${river.i}`;
    let grade = grades.get(gradeKey);
    if (!grade || grade.length !== course.length) {
      const courseDepthFt = courseWater.map((w) => depthFtOf.get(w)!);
      grade = riverGradeFt(
        course.map(([x, y]) => courseGround.ftAt(x, y)),
        valleyFloorFt,
        course.map((p, i) => (i === 0 ? 0 : courseWater[i].slope * Math.hypot(p[0] - course[i - 1][0], p[1] - course[i - 1][1]))),
        courseDepthFt.map((d) => 2 * d),
      );
      grades.set(gradeKey, grade);
    }
    // The published (clipped) centerline carries the grade too: each of its
    // points takes the level where it falls on the course.
    banks[banks.length - 1].floodFtAt = gradeAlongCourse(centerline, course, grade);
    carveRiverChannel(
      course,
      courseWater.map((w) => w.widthFt),
      courseWater.map((w) => depthFtOf.get(w)!),
      grade,
      heightfield,
      bounds,
      valleyProtection,
    );
  }

  return banks;
}

/**
 * Carve a river channel into the heightfield: reduce heights along the
 * centerline by the channel's depth within half the river width. Width and
 * depth are per centerline point (a segment takes its start point's).
 *
 * THE VALLEY (towns build down to the river, Remy 2026-11-01): the channel
 * and the ground beside it also come down to the river's flood level
 * (`floodFtAt`, its grade along the full course): a floodplain one river
 * width wide, then a valley side at 1 in 8 up to the land (`riverValley.ts`).
 * Before, the cut followed the ground, so a river over a 12 m hump stayed on
 * the hump, and the 3D ground cut a gorge through the town to keep the water
 * running downhill. The relative channel cut stays a lower bound, and the
 * carve only lowers ground.
 */
function carveRiverChannel(
  centerline: Array<[Feet, Feet]>,
  widthFtAt: Feet[],
  depthFtAt: Feet[],
  floodFtAt: ArrayLike<number>,
  heightfield: RegionHeightfield,
  bounds: BoundsFt,
  valleyProtection?: Float32Array,
): void {
  // THE DEPTH FOLLOWS THE RIVER (2026-10-27, agora-257c). A fixed 0.04
  // normalized cut is 80 ft (24 m) in the lowlands: in 3D every river ran at
  // the bottom of a canyon whose steep walls the ground painted as gray rock
  // (the "hard-edged dark gray patches" beside a town). A river's banks stand
  // about 0.15 of its width above its bed, so the cut is that depth in feet,
  // from 6 to 20 ft, turned into normalized units through the elevation
  // curve's local slope (2000 ft per unit in the lowlands).
  // ONE WATER (2026-10-30): the depth is now the channel's flood depth from
  // `riverChannel.ts` (Manning at the river's fall, banks at repose), per
  // point: the median river's is about 1.2 m (4 ft), Sinzheim's 2.5 m. The
  // 6 to 20 ft guess put every river in a trench deeper than its water.
  // A CONTINUOUS TRENCH (2026-10-27, agora-257c). A 15-30 m river on 100 ft
  // samples carved only the samples that happened to lie within its half
  // width, so the trench was a chain of separate pits. The 3D ground filled
  // them into flat lakes beside the river and drew the far river as a row of
  // blue lenses. The carve now reaches at least 0.75 of a sample spacing: a
  // line always passes within 0.71 spacing of some sample, so every stretch of
  // the course lowers at least one sample. Wide rivers are unchanged.
  const halfWidthOf = (widthFt: Feet) => Math.max(widthFt / 2, heightfield.resolutionFt * 0.75);
  // Full depth out to the larger of the river's half width and half a sample
  // spacing, then a linear fall to the reach: the sample nearest a narrow
  // river gets most of the cut, so the trench is a real channel.
  const coreOf = (widthFt: Feet) => Math.min(halfWidthOf(widthFt), Math.max(widthFt / 2, heightfield.resolutionFt * 0.5));
  // The widest channel along the line, for the relative cut.
  const halfWidth = halfWidthOf(Math.max(...widthFtAt));

  // THE VALLEY'S REACH. A valley side must climb from the flood level to the
  // highest ground of the window before it can stop without a step, so each
  // segment reaches that far past its channel edge (capped; a capped reach
  // fades out). Two windows share the grade, so where both carve they agree.
  let maxN = 0;
  for (let i = 0; i < heightfield.samples.length; i++) if (heightfield.samples[i] > maxN) maxN = heightfield.samples[i];
  const windowMaxFt = elevationCurveFt(maxN);

  // Perf-only segment prefilter: drop segments whose bounding box lies more
  // than their whole reach outside the window — they cannot carve any
  // in-window sample, so this never changes results (the centerline is the
  // smoothed FULL river line since the 2026-07-02 seam-purity fix).
  interface CarveSegment {
    ax: number; ay: number; bx: number; by: number;
    half: number; core: number; depth: number; width: number;
    floodA: number; floodB: number;
    /** Valley reach past the channel edge, ft, and whether it hit the cap. */
    reach: number; capped: boolean;
    /** Channel half width plus valley reach: nothing past this is carved. */
    total: number;
  }
  const segments: CarveSegment[] = [];
  let maxTotal = halfWidth;
  for (let i = 0; i < centerline.length - 1; i++) {
    const [ax, ay] = centerline[i];
    const [bx, by] = centerline[i + 1];
    const width = widthFtAt[i];
    const half = halfWidthOf(width);
    const floodA = floodFtAt[i];
    const floodB = floodFtAt[i + 1];
    const reach = valleyReachFt(Math.min(floodA, floodB), windowMaxFt, width);
    const capped = (windowMaxFt - Math.min(floodA, floodB)) / VALLEY_SIDE_SLOPE > VALLEY_REACH_CAP_FT;
    const total = half + reach;
    if (
      Math.max(ax, bx) < bounds.x - total || Math.min(ax, bx) > bounds.x + bounds.width + total ||
      Math.max(ay, by) < bounds.y - total || Math.min(ay, by) > bounds.y + bounds.height + total
    ) continue;
    segments.push({ ax, ay, bx, by, half, core: coreOf(width), depth: depthFtAt[i], width, floodA, floodB, reach, capped, total });
    if (total > maxTotal) maxTotal = total;
  }
  if (segments.length === 0) return;

  // Uniform bucket grid over the window. Before the 2026-07-29 course pass a
  // river contributed a handful of in-window segments and the brute-force
  // sample x segment loop was free; a generated course is resolved at the
  // heightfield's own scale, so the same window now holds hundreds of segments
  // and the quadratic loop dominated region generation.
  //
  // This is a pure accelerator. A segment is registered in every bucket its
  // bounding box, EXPANDED BY its whole reach, overlaps, so the buckets hold a
  // superset of every segment that could carve a sample. A bucket is at least
  // a few hundred feet wide; a narrow valley keeps the buckets small.
  const bucketFt = Math.max(Math.min(maxTotal, 1200), heightfield.resolutionFt);
  const bucketCols = Math.max(1, Math.ceil(bounds.width / bucketFt) + 1);
  const bucketRows = Math.max(1, Math.ceil(bounds.height / bucketFt) + 1);
  const buckets: Array<CarveSegment[] | undefined> = new Array(bucketCols * bucketRows);
  for (const seg of segments) {
    const { ax, ay, bx, by, total } = seg;
    const c0 = Math.max(0, Math.floor((Math.min(ax, bx) - total - bounds.x) / bucketFt));
    const c1 = Math.min(bucketCols - 1, Math.floor((Math.max(ax, bx) + total - bounds.x) / bucketFt));
    const r0 = Math.max(0, Math.floor((Math.min(ay, by) - total - bounds.y) / bucketFt));
    const r1 = Math.min(bucketRows - 1, Math.floor((Math.max(ay, by) + total - bounds.y) / bucketFt));
    for (let br = r0; br <= r1; br++) {
      for (let bc = c0; bc <= c1; bc++) {
        const key = br * bucketCols + bc;
        (buckets[key] ??= []).push(seg);
      }
    }
  }

  // For each heightfield sample near the centerline, reduce height
  for (let row = 0; row < heightfield.height; row++) {
    const sampleY = bounds.y + row * heightfield.resolutionFt;
    const bucketRow = Math.max(0, Math.min(bucketRows - 1, Math.floor((sampleY - bounds.y) / bucketFt)));
    for (let col = 0; col < heightfield.width; col++) {
      const sampleX = bounds.x + col * heightfield.resolutionFt;
      const bucketCol = Math.max(0, Math.min(bucketCols - 1, Math.floor((sampleX - bounds.x) / bucketFt)));
      const near = buckets[bucketRow * bucketCols + bucketCol];
      if (!near) continue;

      const idx = row * heightfield.width + col;
      const n = heightfield.samples[idx];
      const groundFt = elevationCurveFt(n);
      // The deepest relative cut any nearby segment makes here: full depth in
      // its core, a linear fall to its half width (each segment its own width).
      // And the lowest valley ground any nearby segment asks for.
      let cutFt = 0;
      let valleyFt = groundFt;
      for (const s of near) {
        const dx = s.bx - s.ax;
        const dy = s.by - s.ay;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq > 0 ? Math.max(0, Math.min(1, ((sampleX - s.ax) * dx + (sampleY - s.ay) * dy) / lenSq)) : 0;
        const dist = Math.hypot(sampleX - (s.ax + t * dx), sampleY - (s.ay + t * dy));
        if (dist >= s.total) continue;
        if (dist < s.half) {
          const falloff = dist <= s.core ? 1 : 1 - (dist - s.core) / (s.half - s.core); // 1 in the core, 0 at the half width
          cutFt = Math.max(cutFt, s.depth * falloff);
        }
        const target = valleyTargetFt(dist, s.floodA + (s.floodB - s.floodA) * t, s.half, s.core, s.depth, s.width);
        if (valleyProtection) {
          // Leave both the channel and the full floodplain alone, including
          // naturally low shelves where no cut was needed. Ease town grading
          // back in over two terrain intervals on the valley sides. At a
          // confluence the nearer bank wins regardless of river order.
          const side = dist - s.half - FLOODPLAIN_WIDTHS * s.width;
          const u = Math.max(0, Math.min(1, side / (2 * heightfield.resolutionFt)));
          valleyProtection[idx] = Math.max(valleyProtection[idx], 1 - u * u * (3 - 2 * u));
        }
        if (target >= groundFt) continue;
        const w = valleyCutWeight(Math.max(0, dist - s.half), s.reach, s.capped);
        valleyFt = Math.min(valleyFt, groundFt - w * (groundFt - target));
      }

      let next = n;
      if (cutFt > 0) next = Math.max(0, n - cutFt / elevationCurveSlopeFt(n));
      if (valleyFt < groundFt) next = Math.min(next, Math.max(0, normalizedFromFt(valleyFt)));
      heightfield.samples[idx] = next;
    }
  }
}

/**
 * Generate civilization data: town sites from burgs, roads from routes.
 * Returns empty arrays when no world data is provided (atlas-only C1 compat).
 */
function generateCivData(
  world: FmgWorldResult | undefined,
  memberCells: number[],
  memberSet: Set<number>,
  cellPoints: Array<[number, number]>,
  cellBurg: Uint16Array | undefined,
  feetPerPixel: number,
  bounds: BoundsFt,
  heightfield: RegionHeightfield,
  roadReaches: readonly RoadRiverReach[] = [],
  valleyProtection?: Float32Array,
): { townSites: RegionTownSite[]; roads: RegionRoad[] } {
  // Atlas-only mode: no civilization data
  if (!world || !world.pack.burgs || !world.pack.routes || !cellBurg) {
    return { townSites: [], roads: [] };
  }

  const { pack } = world;
  const burgs = pack.burgs!;
  const routes = pack.routes!;

  // ── Roads: routes passing through member cells (skip searoutes) ───────
  const roads: RegionRoad[] = [];
  for (const route of routes) {
    // Searoutes are NOT region roads (SPEC C2 requirement)
    if (route.group === 'searoutes') continue;

    // Locality prefilter: the route must touch the membership context at all
    // (route points are [x, y, cellId] triples)
    if (!route.points.some((p) => memberSet.has(p[2]))) continue;

    // Build the FULL centerline in feet, smooth, then clip to the region
    // window (WF-G4): like rivers, route segments can cross the whole window
    // with both endpoints outside at canonical scale. Smoothing happens
    // before clipping so the clipped ends land exactly on the window edge.
    if (route.points.length < 2) continue;

    // Chaikin smooth (3 iterations for gentle curves). Roads keep using the
    // same region helper so all curved L1 polylines share one curve profile.
    // GG-541 (2026-10-31): smoothed between towns but PINNED at each burg the
    // route serves, so the road runs through its towns instead of cutting the
    // corner past them. Shared with the town generator (townRoadCourse).
    // GG-582: the road keeps to a bank of every river near the window
    // (`keepRoadOffRiversNear`), by the rule the town tier applies to the
    // same road, before the clip; so the wilderness road and the town's
    // approach stay one line, and a crossing runs square to the river.
    const course = keepRoadOffRiversNear(
      roadCourseFt(route.points, feetPerPixel, cellBurg),
      roadReaches,
      { minX: bounds.x, minY: bounds.y, maxX: bounds.x + bounds.width, maxY: bounds.y + bounds.height },
    );
    const centerline = clipPolylineToBounds(course, bounds);
    if (centerline.length < 2) continue;

    // Width by kind: highway 44ft paved trunk, road 40ft trade route,
    // trail 20ft cart track, path 8ft foot-worn line.
    const kind =
      route.group === 'highways' ? 'highway' as const :
      route.group === 'roads' ? 'road' as const :
      route.group === 'paths' ? 'path' as const : 'trail' as const;
    const widthFt = kind === 'highway' ? 44 : kind === 'road' ? 40 : kind === 'trail' ? 20 : 8;

    roads.push({ routeId: route.i, centerline, widthFt, kind });
  }

  // ── Town sites: burgs in member cells ──────────────────────────────────
  const townSites: RegionTownSite[] = [];
  const seenBurgIds = new Set<number>();

  for (const cellId of memberCells) {
    const burgId = cellBurg[cellId];
    if (!burgId || seenBurgIds.has(burgId)) continue;
    seenBurgIds.add(burgId);

    const burg = burgs[burgId];
    if (!burg || burg.removed || !burg.i) continue;

    const cx = burg.x * feetPerPixel;
    const cy = burg.y * feetPerPixel;

    // WF-G4: member cells can extend far beyond the (now fixed-size) region
    // window — only burgs whose center falls inside the window are this
    // region's town sites.
    if (
      cx < bounds.x || cx > bounds.x + bounds.width ||
      cy < bounds.y || cy > bounds.y + bounds.height
    ) continue;

    // Envelope: half the town's physical span plus a working apron — the SAME
    // population rule the canonical town generator scales its plan with
    // (townScale.ts, 2026-07-22 town-scale lift). The old independent
    // `sqrt(points) × 80` formula could produce an envelope SMALLER than the
    // town it had to hold once spans became population-honest.
    const pop = burg.population ?? 10;
    const halfExtent = townEnvelopeHalfFtForPeople(pop * POPULATION_RATE);
    const envelope: BoundsFt = {
      x: cx - halfExtent,
      y: cy - halfExtent,
      width: halfExtent * 2,
      height: halfExtent * 2,
    };

    // Gates: where roads enter the envelope boundary.
    // Check each road's centerline for intersection with envelope edges.
    const gates: Array<[Feet, Feet]> = [];
    for (const road of roads) {
      const entryPoints = findEnvelopeEntries(road.centerline, envelope);
      for (const pt of entryPoints) gates.push(pt);
    }

    // Stamp the Atlas burg's identity once at the first generated artifact
    // boundary. Every deeper tier reuses this receipt, including the fallback
    // label when an imported FMG burg has no authored name, so Atlas and Ground
    // can never independently choose different display names.
    const biomeId = Number(
      (pack.cells as unknown as { biome?: ArrayLike<number> }).biome?.[cellId] ?? 0,
    );
    const hasRiverAccess = Boolean(
      (pack.cells as unknown as { r?: ArrayLike<number> }).r?.[cellId],
    );
    const isCoastal = Boolean(burg.port);
    townSites.push({
      burgId: burg.i,
      identity: {
        kind: 'town',
        sourceKind: 'atlas-burg',
        sourceId: burg.i,
        name: burg.name ?? `Burg ${burg.i}`,
        settlementType: burg.capital ? 'capital' : isCoastal ? 'port' : 'town',
        biomeId,
        hasRoadAccess: gates.length > 0,
        hasRiverAccess,
        isCoastal,
      },
      envelope,
      gates,
    });
  }

  // ── Heightfield interaction: flatten gently under town envelopes ───────
  flattenUnderTowns(townSites, heightfield, bounds, valleyProtection);

  return { townSites, roads };
}

// ============================================================================
// Route / River Crossing Receipts
// ============================================================================
// A crossing is born here, where both source networks are authoritative. The
// Region receipt then feeds Ground 3D, tactical extraction, and diagnostics.
// ============================================================================

// The river width mapping (widthFt = 50 + sqrt(discharge)*20) has a 50ft
// floor and produces no river narrower than ~167ft in practice (seed-42 scan:
// widths at crossings run 167–1100ft), so the old 60ft cap made every
// crossing a bridge. 225ft admits only the narrowest quarter of crossings
// (124 of 515 on seed 42), so trails and paths ford small streams while
// anything substantial still gets a bridge.
const FORD_MAX_RIVER_WIDTH_FT = 225;
const CROSSING_LANDING_FT = 16;
const MIN_CROSSING_ANGLE_SINE = 0.25;

/** Derive deterministic physical crossings from final Region run geometry. */
export function deriveRegionCrossings(
  roads: RegionRoad[],
  rivers: RegionRiverBank[],
): RegionCrossing[] {
  const crossings: RegionCrossing[] = [];

  for (const road of roads) {
    for (const river of rivers) {
      const pairPoints: Array<[number, number]> = [];
      for (let roadIndex = 1; roadIndex < road.centerline.length; roadIndex += 1) {
        const roadStart = road.centerline[roadIndex - 1];
        const roadEnd = road.centerline[roadIndex];
        const roadDx = roadEnd[0] - roadStart[0];
        const roadDy = roadEnd[1] - roadStart[1];
        const roadLength = Math.hypot(roadDx, roadDy);
        if (roadLength <= 1e-9) continue;

        for (let riverIndex = 1; riverIndex < river.centerline.length; riverIndex += 1) {
          const riverStart = river.centerline[riverIndex - 1];
          const riverEnd = river.centerline[riverIndex];
          const riverDx = riverEnd[0] - riverStart[0];
          const riverDy = riverEnd[1] - riverStart[1];
          const riverLength = Math.hypot(riverDx, riverDy);
          if (riverLength <= 1e-9) continue;

          const point = lineSegmentIntersection(
            roadStart[0], roadStart[1], roadEnd[0], roadEnd[1],
            riverStart[0], riverStart[1], riverEnd[0], riverEnd[1],
          );
          if (!point) continue;
          if (pairPoints.some((existing) => Math.hypot(existing[0] - point[0], existing[1] - point[1]) < 1)) {
            continue;
          }
          pairPoints.push(point);

          const roadDirection: [number, number] = [roadDx / roadLength, roadDy / roadLength];
          const riverDirection: [number, number] = [riverDx / riverLength, riverDy / riverLength];
          const crossingAngleSine = Math.abs(
            roadDirection[0] * riverDirection[1] - roadDirection[1] * riverDirection[0],
          );
          // ONE WATER (2026-10-30): the river's width where the road crosses
          // it (the segment's start point), not its mouth's.
          const riverWidthHereFt = river.widthFtAt[riverIndex - 1];
          const kind: RegionCrossing['kind'] = (
            riverWidthHereFt <= FORD_MAX_RIVER_WIDTH_FT
            && (road.kind === 'trail' || road.kind === 'path')
          ) ? 'ford' : 'bridge';
          const spanFt = riverWidthHereFt / Math.max(MIN_CROSSING_ANGLE_SINE, crossingAngleSine)
            + CROSSING_LANDING_FT * 2;

          crossings.push({
            id: `crossing:${road.routeId}:${river.riverId}:${pairPoints.length - 1}`,
            kind,
            roadRouteId: road.routeId,
            riverId: river.riverId,
            point,
            roadDirection,
            riverDirection,
            spanFt,
            widthFt: Math.max(road.widthFt, kind === 'bridge' ? 12 : 8),
          });
        }
      }
    }
  }

  return crossings;
}

/**
 * Clip a polyline to a bounds window (WF-G4). Keeps in-window points and
 * inserts edge-intersection points where segments cross the boundary —
 * including segments whose BOTH endpoints lie outside but which pass through
 * the window (the common case at canonical scale, where atlas points are
 * ~70k ft apart and the window is 25k ft). Re-entries are joined into one
 * polyline; for L1 rendering and carving this is visually indistinguishable
 * and keeps the artifact a single centerline per river/road.
 */
function clipPolylineToBounds(
  line: Array<[Feet, Feet]>,
  bounds: BoundsFt,
): Array<[Feet, Feet]> {
  const bx2 = bounds.x + bounds.width;
  const by2 = bounds.y + bounds.height;
  const inside = (x: number, y: number): boolean =>
    x >= bounds.x && x <= bx2 && y >= bounds.y && y <= by2;

  const out: Array<[Feet, Feet]> = [];
  const push = (p: [number, number]) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) {
      out.push([p[0], p[1]]);
    }
  };

  for (let i = 0; i < line.length; i++) {
    const [ax, ay] = line[i];
    if (inside(ax, ay)) push([ax, ay]);

    if (i < line.length - 1) {
      const [bxp, byp] = line[i + 1];
      // Collect every boundary crossing of this segment, ordered along it.
      // 0 crossings: fully inside or fully outside (nothing extra to add).
      // 1 crossing: enters or leaves. 2 crossings: passes straight through.
      const crossings: Array<{ t: number; pt: [number, number] }> = [];
      const edges: Array<[number, number, number, number]> = [
        [bounds.x, bounds.y, bx2, bounds.y],
        [bounds.x, by2, bx2, by2],
        [bounds.x, bounds.y, bounds.x, by2],
        [bx2, bounds.y, bx2, by2],
      ];
      const dx = bxp - ax;
      const dy = byp - ay;
      const lenSq = dx * dx + dy * dy;
      for (const [ex1, ey1, ex2, ey2] of edges) {
        const pt = lineSegmentIntersection(ax, ay, bxp, byp, ex1, ey1, ex2, ey2);
        if (pt) {
          const t = lenSq > 0 ? ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / lenSq : 0;
          crossings.push({ t, pt });
        }
      }
      crossings.sort((a, b) => a.t - b.t);
      for (const c of crossings) push(c.pt);
    }
  }

  return out;
}

/**
 * Find points where a polyline enters an envelope boundary.
 * Returns entry points on the envelope edge.
 */
function findEnvelopeEntries(
  centerline: Array<[number, number]>,
  envelope: BoundsFt,
): Array<[number, number]> {
  const entries: Array<[number, number]> = [];
  const { x: ex, y: ey, width: ew, height: eh } = envelope;
  const ex2 = ex + ew;
  const ey2 = ey + eh;

  for (let i = 0; i < centerline.length - 1; i++) {
    const [ax, ay] = centerline[i];
    const [bx, by] = centerline[i + 1];
    const aInside = ax >= ex && ax <= ex2 && ay >= ey && ay <= ey2;
    const bInside = bx >= ex && bx <= ex2 && by >= ey && by <= ey2;

    // Segment crosses envelope boundary: one inside, one outside
    if (aInside !== bInside) {
      // Find intersection with envelope edges
      const intersection = segmentRectIntersection(ax, ay, bx, by, ex, ey, ex2, ey2);
      if (intersection) entries.push(intersection);
    }
  }

  return entries;
}

/**
 * Find intersection of segment (ax,ay)–(bx,by) with axis-aligned rect.
 * Returns the intersection point closest to the outside endpoint.
 */
function segmentRectIntersection(
  ax: number, ay: number, bx: number, by: number,
  rx1: number, ry1: number, rx2: number, ry2: number,
): [number, number] | null {
  // Check all 4 edges of the rectangle
  const edges: Array<[number, number, number, number]> = [
    [rx1, ry1, rx2, ry1], // top
    [rx1, ry2, rx2, ry2], // bottom
    [rx1, ry1, rx1, ry2], // left
    [rx2, ry1, rx2, ry2], // right
  ];

  let closest: [number, number] | null = null;
  let closestDist = Infinity;

  for (const [ex1, ey1, ex2, ey2] of edges) {
    const pt = lineSegmentIntersection(ax, ay, bx, by, ex1, ey1, ex2, ey2);
    if (pt) {
      // Distance to the outside endpoint (the one further from center)
      const dist = Math.hypot(pt[0] - ax, pt[1] - ay);
      if (dist < closestDist) {
        closestDist = dist;
        closest = pt;
      }
    }
  }

  return closest;
}

/**
 * Intersection of two line segments. Returns null if parallel or out of range.
 */
function lineSegmentIntersection(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): [number, number] | null {
  const d1x = bx - ax, d1y = by - ay;
  const d2x = dx - cx, d2y = dy - cy;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-10) return null;

  const t = ((cx - ax) * d2y - (cy - ay) * d2x) / denom;
  const u = ((cx - ax) * d1y - (cy - ay) * d1x) / denom;

  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [ax + t * d1x, ay + t * d1y];
}

/**
 * Flatten heightfield gently under town envelopes (build sites).
 * Average the height within each envelope to create a flat building pad.
 */
function flattenUnderTowns(
  townSites: RegionTownSite[],
  heightfield: RegionHeightfield,
  bounds: BoundsFt,
  valleyProtection?: Float32Array,
): void {
  const { width, height, resolutionFt, samples } = heightfield;
  const FLATTEN_STRENGTH = 0.5; // blend toward mean (0=no flatten, 1=full flatten)

  for (const site of townSites) {
    const { envelope } = site;
    // Find grid cells inside envelope
    const col0 = Math.max(0, Math.floor((envelope.x - bounds.x) / resolutionFt));
    const col1 = Math.min(width - 1, Math.ceil((envelope.x + envelope.width - bounds.x) / resolutionFt));
    const row0 = Math.max(0, Math.floor((envelope.y - bounds.y) / resolutionFt));
    const row1 = Math.min(height - 1, Math.ceil((envelope.y + envelope.height - bounds.y) / resolutionFt));

    if (col0 > col1 || row0 > row1) continue;

    // Compute mean height in envelope
    let sum = 0;
    let count = 0;
    for (let r = row0; r <= row1; r++) {
      for (let c = col0; c <= col1; c++) {
        sum += samples[r * width + c];
        count++;
      }
    }
    if (count === 0) continue;
    const mean = sum / count;

    // Blend toward mean (gentle flattening, not total erase)
    for (let r = row0; r <= row1; r++) {
      for (let c = col0; c <= col1; c++) {
        const idx = r * width + c;
        samples[idx] = samples[idx] + (mean - samples[idx]) * FLATTEN_STRENGTH * (1 - (valleyProtection?.[idx] ?? 0));
      }
    }
  }
}
