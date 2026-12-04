/**
 * @file interiorParts.ts — canonical building blueprint → renderable parts.
 *
 * Turns a BlueprintPlan (plot-local FEET, street wall at y=0) into a list of
 * site-local boxes in METERS that the 3D scene renders inside a building's
 * group: thickness-true walls, real door and window openings, every floor and
 * basement, furnishing blocks, and optional occupant figures. The bridge reads
 * the same rich plan as occupancy and building previews, so irregular rooms
 * cannot collapse into bounding boxes on a hidden fallback path.
 * Styled blueprints also carry their resolved regional wall material and an
 * additive facade grammar (courses, bays, half-timbering, or log bands). Those
 * details sit outside the structural wall boxes, so they never close a door,
 * fill a window, or move the permanent plan. Larger role motifs use that same
 * additive path for signs, vents, porches, bell-cotes, and defensive details.
 *
 * Frame: x = centered frontage meters (matching the renderer group's +x
 * along the footprint's 0→1 edge). z = centered DEPTH meters with +z
 * pointing INWARD (away from the street). The renderer flips z by the
 * site's doorZSign so the street wall lands on the correct face of the
 * rotated group — same convention the exterior door mesh already uses.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 08/11/2026, 18:16:02
 * Dependents: components/World3D/AltarDisplay.tsx, components/World3D/BedDisplay.tsx, components/World3D/BuildingDoor.tsx, components/World3D/FurnishingFocusMarker.tsx, components/World3D/InteriorHourContext.tsx, components/World3D/InteriorLights.tsx, components/World3D/ShelfDisplay.tsx, components/World3D/doorBodyClearance.ts, components/World3D/groundFurnishingInteraction.ts, components/World3D/residentDoorUse.ts, components/World3D/residentInteriorMotion.ts, systems/world3d/buildingSceneModel.ts, systems/world3d/excavatedHomeSites.ts, systems/world3d/siteRoofPolicy.ts, systems/world3d/types.ts, systems/worldforge/bridge/buildingEntryApproach.ts, systems/worldforge/bridge/buildingHistoryParts.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/sitePartTransform.ts, systems/worldforge/props/freshPropClearance.ts
 * Imports: 18 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  blueprintForPlot,
  type InteriorPlotInput,
} from '../interior/generateInterior';
import type {
  BuildingMotif,
  BuildingHistoryFeature,
  BuildingLiveHistoryFeature,
  BlueprintPlan,
  BlueprintRoom,
  FacadePattern,
  WallRun,
  WallMaterial,
  RoofCovering,
} from '../interior/blueprintTypes';
import { readObservedBuildingSource, buildingPlanSignature } from '../interior/buildingSource';
import { blueprintSiteOrigin, EXTERIOR, doorClearWidthFt } from '../interior/blueprintTypes';
import { privateRoomDoorSpecs } from '../interior/doors';
import { HEARTH_KINDS } from '../interior/occupancy';
import { OUTER_THICKNESS_FT } from '../interior/walls';
import {
  buildBuildingMeshData,
  doorHeadHeightFt,
  SLAB_FT,
  buildRoofMeshData,
  roofDeformationForPlan,
  type MeshBox,
} from '../../world3d/buildingModels';
import { childSeedPath, type SeedPath } from '../seedPath';
import { containerManifests, type ManifestEntry } from '../interior/manifests';
import { buildBuildingMotifParts } from './buildingMotifParts';
import { buildBuildingHistoryParts, type RoofHistoryProjectionRevision } from './buildingHistoryParts';
import {
  buildBuildingMaterialParts,
  dressingContrastTone,
  glazingPaneColor,
  type MaterialDetailKind,
} from './buildingMaterialParts';
import {
  buildBuildingWeatheringParts,
  type WeatheringDetailKind,
} from './buildingWeatheringParts';
import {
  buildBuildingEnsembleParts,
  type EnsembleDetailKind,
} from './buildingEnsembleParts';
import { isVisibleExteriorRun } from './buildingPartyWalls';
import { CELL_FT } from '../units';
import { siteDoorId } from './sitePartTransform';

// Preserve the bridge's public tag import while the dedicated motif module owns
// the geometry and literal. Existing renderers and tests need no migration.
export { MOTIF_PART_TAG } from './buildingMotifParts';
// Permanent history has its own tag for renderer inspection and tactical
// exclusion, parallel to the existing role-motif contract.
export { HISTORY_PART_TAG } from './buildingHistoryParts';
// Construction materials have their own semantic tag for renderer inspection
// and tactical exclusion, parallel to motifs and permanent history.
export { MATERIAL_PART_TAG } from './buildingMaterialParts';
// Age and climate patina remains independently inspectable and nonstructural.
export { WEATHERING_PART_TAG } from './buildingWeatheringParts';
// Block-level eaves and arcades stay separately inspectable and nonstructural.
export { ENSEMBLE_PART_TAG } from './buildingEnsembleParts';

/** A structural part's bounds in site-local meters; an optional beam describes
 * its sloped timber shape while preserving conservative collision dimensions. */
export interface SitePart {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  colorHex: string;
  /**
   * Tactical-only parts remain authoritative for combat extraction but are
   * omitted by 3D renderers. Row blocks use this to keep each home enclosed
   * without drawing two structural walls at one shared lot boundary.
   */
  renderRole?: 'tactical-only';
  /** Base elevation in meters (default 0 = on the floor). Lets a part float
   * above the ground — e.g. an occupant's head atop their body. */
  baseY?: number;
  /** When set, the renderer lights this part's material with this emissive hex
   * (a warm glow). Drives the LIVING overlay's lit hearth (BGv2 Task 14): the
   * hearth furnishing glows after dusk when the family is home. */
  emissiveHex?: string;
  /** Optional classification tag. ROOF_PART_TAG marks the solved-roof dressing
   * (chimney flues, dormer masses) so consumers/tests can separate roof parts
   * from the wall/floor structure without a color sniff (BGv2 Task 5). */
  tag?: string;
  /** Original bed facing; display detail never changes its physical envelope. */
  bedFacing?: 0 | 90 | 180 | 270;
  /** Render-only view of the same owned shelf manifest used by examination.
   * Facing follows the nearest cell in its actual room; neither footprint nor
   * collision is inferred from the small displayed objects. */
  shelfDisplay?: { front: 'x+' | 'x-' | 'z+' | 'z-'; ownerHomeId?: string; entries: ManifestEntry[] };
  /** Canonical identity for physically examining this rendered furnishing. */
  furnishing?: { level: number; roomId: number; index: number; kind: string };
  /** Canonical leaf identity and actual swing; shared by render and movement.
   * Private-room metadata is not a permission grant. */
  door?: { id: string; level: number; index: number; axis: 'x' | 'y'; swingX: number; swingZ: number; privateRoomId?: number };
  /** Actual structural support, never inferred from a decorative color. */
  walkSurface?: 'floor' | 'tread' | 'landing';
  stairSolid?: boolean;
  /** Sloped timber direction and square section, in site-local meters. */
  beam?: { dx: number; dy: number; dz: number; thickness: number };
  /** Resolved construction travels with exterior walls to every renderer. */
  wallMaterial?: WallMaterial;
  /** Explicit physical cellar construction, shared by drawing and collision.
   * Unlike material dressing, footings/bedding are real supporting boxes. */
  cellarRole?: 'lining-wall' | 'floor' | 'footing' | 'bedding';
  cellarMaterial?: WallMaterial | 'stone-flags' | 'brick-paving' | 'gravel';
  /** Exact exterior motif represented by this additive part. */
  motifKind?: BuildingMotif;
  /** Exact permanent-history fact represented by this additive part. */
  historyKind?:
    BuildingHistoryFeature['kind'] | BuildingLiveHistoryFeature['kind'];
  /** Exact physical construction detail represented by this additive part. */
  materialDetailKind?: MaterialDetailKind;
  /** Exact age/exposure mark represented by this presentation-only part. */
  weatheringDetailKind?: WeatheringDetailKind;
  /** Exact block-level row or arcade cue represented by this additive part. */
  ensembleDetailKind?: EnsembleDetailKind;
  /** When set, this part is a live-lit surface the renderer drives from the
   * building's hourly schedule: 'window' glass or the 'hearth' fire. Set
   * UNCONDITIONALLY at bake (independent of any hour) so the renderer can find
   * and toggle it. Replaces the old bake-time emissiveHex on these parts. */
  lightRole?: 'window' | 'hearth';
}

/** Tag stamped on solved-roof dressing parts (chimney/dormer boxes). */
export const ROOF_PART_TAG = 'roof';

/** Tag stamped on additive exterior trim generated from a facade grammar. */
export const FACADE_PART_TAG = 'facade';

/** The triangulated solved roof (planes + tower caps) as ONE geometry group,
 *  site-local METERS, ready for a single BufferGeometry. Separate from the box
 *  `parts` because roof planes are arbitrary triangles, not axis-aligned boxes
 *  (BGv2 Task 5). Absent when the plan carries no solved roof. */
export interface RoofPartGroup {
  roofCovering?: RoofCovering;
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  /** Resolved roof tint (plan.styleResolved.roofColor). */
  colorHex: string;
}

const FT = 0.3048;
/** Wall thickness, meters. */
const WALL_T = 0.3;
/** Extra roof-eave overhang past the outer wall face, feet — a small readable
 *  eave so the roof caps the wall top instead of stopping flush/inside it. */
const EAVE_CLEAR_FT = 0.5;
/** Shallow projection of facade trim beyond the structural wall face.
 * town-look-slice1: raised 0.08 → 0.12 m so bay posts and belt courses stay
 * PROUD of the thickened material courses (DETAIL_DEPTH_M 0.09 in
 * buildingMaterialParts) — preserving the trim-over-course layering — and
 * survive a pixel at street distance. */
const FACADE_DEPTH_M = 0.12;
/** Width of one vertical structural bay marker, feet.
 * town-look-slice1: 0.55 → 0.75 ft (17→23 cm) so half-timber posts read as
 * structure rather than hairlines at play distance. */
const FACADE_POST_WIDTH_FT = 0.75;
/** Height of one horizontal facade course, feet.
 * town-look-slice1: 0.42 → 0.55 ft so belt courses keep a visible line. */
const FACADE_BAND_HEIGHT_FT = 0.55;
/** Maximum distance between vertical bay markers, feet. */
const FACADE_BAY_SPACING_FT = 10;
/** Window void width used by walls.ts and buildingModels.ts, plus trim clearance. */
const FACADE_WINDOW_HALF_CLEAR_FT = 1.6;
/** Single worn-plank floor color shared by every generated interior. */
const FLOOR_COLOR = '#9a8a72';
/** Interior wall color (lime-washed plaster). */
export const INTERIOR_WALL_COLOR = '#cfc7b8';
/** Door leaf tint (stained timber) — dresses the entry gap so it reads as a
 * real door rather than a bare punched-out hole (IN1). */
export const DOOR_LEAF_COLOR = '#4a3220';
/** Lintel beam tint above the entry door. */
export const DOOR_LINTEL_COLOR = '#6b4a30';
/** Window pane tint (dark glazed glass) set into perimeter walls (IN1). */
export const WINDOW_PANE_COLOR = '#2f3a4d';
/** Ceiling slab tint for single-storey interiors so they stay enclosed (IN2).
 * Matches the floor plank so a one-room interior reads as a finished box. */
export const CEILING_COLOR = '#8c7d68';
/** Door leaf clear width, feet (slightly under the DOOR_FT gap so the leaf
 * sits inside the opening). */
// Each entry leaf follows its plan's recorded opening, including legacy defaults.
// Leaf height comes from the same storey-aware head as structural masonry.
/** Exterior (perimeter) wall tint by plot role — keeps the market/house
 * identity the solid shells used to carry. */
export const PERIMETER_WALL_COLORS: Record<string, string> = {
  market: '#c8923f',
  workshop: '#b09a72', // same as house for now, or maybe slightly different
  house: '#b09a72',
};

// Placement and rendering read one catalog; the historical bridge exports stay
// available so existing callers retain their exact dimensions and materials.
export { FURNITURE, furnishingSpec } from '../interior/furnitureCatalog';
import { furnishingSpec } from '../interior/furnitureCatalog';

/** Stair flight tint (worn timber). */
export const STAIR_COLOR = '#7a5a36';

/** Warm emissive tint painted on a LIT hearth's furnishing box. */
export const HEARTH_GLOW_HEX = '#ff8a3c';

/** Warm emissive tint painted on window panes when the building is lit from
 * within at dusk/night (interior-lighting slice). Slightly lighter/cooler than
 * the hearth glow so a lit window reads as lamplight spilling through glass
 * rather than an open flame. Emissive-only — the pane itself glows; no light is
 * cast, so this reads town-wide from the street at zero light cost. */
export const WINDOW_GLOW_HEX = '#ffb066';

/**
 * Render-ready body for one occupant, in METERS + hex — the projection of the
 * parametric BodyPlan (BODY-1, body/generateBody) the figure renderer needs.
 * Kept structural (no BodyPlan import) so this module stays decoupled from the
 * roster/body data types; the bridge maps BodyPlan → OccupantBody at the call
 * site.
 */
export interface OccupantBody {
  /** Total standing height (heel to crown), meters. */
  heightM: number;
  /** Shoulder width → body box width, meters. */
  shoulderWidthM: number;
  /** Torso depth (front-to-back) → body box depth, meters. */
  depthM: number;
  /** Head height (chin to crown) → head box, meters. */
  headSizeM: number;
  skinToneHex: string;
  clothingHex: string;
}

/** Minimal occupant view (structural — avoids coupling to roster types). */
export interface OccupantFigure {
  id: number;
  ageBand: 'child' | 'adult' | 'elder';
  /** Standing at their work plot (front-of-house) vs at home (back half). */
  atWork?: boolean;
  /** Parametric body (BODY-1): per-person proportions + palette. Required —
   * every roster occupant has an identity, so there is one real path and no
   * fallback to uniform crates. */
  body: OccupantBody;
  /** LIVING overlay station (BGv2 Task 14): the exact PLAN-FEET position + floor
   * this figure stands at for the current game hour, from occupancy.ts (via the
   * bridge's occupancyForPlot). When present it OVERRIDES the room-cycling
   * heuristic below, so a figure lands at its real station — the smith at the
   * forge, a sleeper at their bed. Feet in the blueprint frame (0 = min corner),
   * mapped through the same toX/toZ as every other part. */
  station?: { xFt: number; yFt: number; level: number };
}

/**
 * Wall envelope (in METERS — the footprint the renderer must fit roofs/floors
 * to; the plot footprint is up to 5 ft larger per axis, and sizing roofs to it
 * caused the floating-sombrero look, shots 1–2 of Remy's 2026-06-12 review)
 * AND interior parts, from one canonical blueprint. The 3D bake needs both per
 * plot, so production can supply the blueprint its load packet already resolved
 * and this function threads that exact instance through structure, furnishing,
 * and roof projection. Standalone callers keep the established resolver path.
 */
export function buildInterior(
  plot: InteriorPlotInput,
  seedPath: SeedPath,
  shellHeightM: number,
  occupants: OccupantFigure[] = [],
  // Retained positional input from the live-lighting migration. Hearth parts
  // are always tagged now; the renderer chooses their current glow by hour.
  hearthLit = false,
  // Interior-lighting slice: light the window panes (emissive glow) when the
  // building is occupied at a dusk/night bake hour. Decided by the caller from
  // occupancy; defaults false so daytime / briefless bakes are unchanged.
  litWindows = false,
  // The production load packet passes its one canonical plan here. Keeping this
  // optional preserves previews and isolated tests that intentionally ask the
  // bridge to resolve a plan for them.
  precomputedBlueprint?: BlueprintPlan,
  roofHistoryRevision: RoofHistoryProjectionRevision = 2,
): {
  envelope: {
    wallWidthM: number;
    wallDepthM: number;
    siteOriginXFt?: number;
    siteOriginYFt?: number;
  };
  parts: SitePart[];
  roof?: RoofPartGroup;
} {
  const blueprint = precomputedBlueprint ?? blueprintForPlot(plot, seedPath);
  const parts = buildInteriorParts(
    plot,
    seedPath,
    shellHeightM,
    occupants,
    blueprint,
    hearthLit,
    litWindows,
    roofHistoryRevision,
  );
  // Solved roof (BGv2 Task 5): when the blueprint carries plan.roof (a style
  // context was resolved), raise the triangulated roof group + chimney/dormer
  // dressing so the town building gets the solved roof instead of the legacy
  // whole-rect prism. Absent (roof undefined) when no style resolved — the
  // renderer then keeps the legacy prism, and the part list is unchanged.
  const aboveGroundStoreys = blueprint.floors.filter(
    (floor) => floor.level >= 0,
  ).length;
  const storeyHeightM = shellHeightM / Math.max(1, aboveGroundStoreys);
  const perimeterColor =
    PERIMETER_WALL_COLORS[plot.role] ?? PERIMETER_WALL_COLORS.house;
  const { dressing, roof } = blueprintRoof(
    blueprint,
    storeyHeightM,
    perimeterColor,
  );
  parts.push(...dressing);
  return {
    envelope: {
      wallWidthM: blueprint.widthFt * FT,
      wallDepthM: blueprint.depthFt * FT,
      // Only asymmetric structural history needs an origin distinct from the
      // current envelope center, so ordinary plans keep the compact envelope.
      ...(blueprint.siteOriginFt
        ? {
            siteOriginXFt: blueprint.siteOriginFt.x,
            siteOriginYFt: blueprint.siteOriginFt.y,
          }
        : {}),
    },
    parts,
    ...(roof ? { roof } : {}),
  };
}

// ============================================================================
// Additive Facade Dressing
// ============================================================================
// The blueprint's wall runs remain the structural truth. This section projects
// shallow trim just beyond their exterior faces, using the resolved district
// grammar. Because dressing is emitted after structure and tagged separately,
// callers can inspect or hide it without changing collision or room topology.
// ============================================================================

/** Along-axis bounds of one straight wall run, in blueprint feet. */
function wallRunSpan(run: WallRun): [number, number] {
  return run.axis === 'x' ? [run.x1, run.x2] : [run.y1, run.y2];
}

/**
 * Split a horizontal trim course around every window void on this wall run.
 *
 * Door edges already split wall runs, but windows are openings inside a run.
 * Keeping a small 0.1 ft margin beyond each 3 ft window prevents projected log
 * bands or belt courses from appearing as bars across the glass.
 */
function facadeBandSpans(
  run: WallRun,
  windows: BlueprintPlan['floors'][number]['windows'],
  lo: number,
  hi: number,
): Array<[number, number]> {
  const wallLineFt = run.axis === 'x' ? run.y1 : run.x1;
  const openings = windows
    .filter((window) => {
      if (window.axis !== run.axis) return false;
      const fixedFt = run.axis === 'x' ? window.y : window.x;
      return Math.abs(fixedFt - wallLineFt) < 1e-6;
    })
    .map((window) => {
      const centerFt = run.axis === 'x' ? window.x : window.y;
      return [
        Math.max(lo, centerFt - FACADE_WINDOW_HALF_CLEAR_FT),
        Math.min(hi, centerFt + FACADE_WINDOW_HALF_CLEAR_FT),
      ] as [number, number];
    })
    .filter(([openingLo, openingHi]) => openingHi > openingLo)
    .sort(([a], [b]) => a - b);

  const spans: Array<[number, number]> = [];
  let cursorFt = lo;
  for (const [openingLo, openingHi] of openings) {
    if (openingLo > cursorFt) spans.push([cursorFt, openingLo]);
    cursorFt = Math.max(cursorFt, openingHi);
  }
  if (hi > cursorFt) spans.push([cursorFt, hi]);
  return spans;
}

/**
 * Convert one decorative span on an outer wall into a shallow render box.
 *
 * `alongCenterFt` and `alongLengthFt` describe the strip along the wall. The
 * strip is then moved just beyond the wall's outward face, which prevents
 * z-fighting while keeping the facade attached to its exact irregular shell.
 */
function facadePartOnRun(
  run: WallRun,
  originXFt: number,
  originYFt: number,
  alongCenterFt: number,
  alongLengthFt: number,
  baseYFt: number,
  heightFt: number,
  colorHex: string,
): SitePart {
  // BURIED-DRESSING FIX (town-look-slice1): structural wall boxes grow OUTWARD
  // from the run line by the FULL thickness (buildingModels runBox), so the
  // former half-thickness offset placed every facade band and bay post INSIDE
  // the wall slab — generated but invisible (see materialPartOnRun in
  // buildingMaterialParts.ts for the measured proof). Full thickness lands the
  // trim's inner face on the wall's outer face, exactly the "shallow trim
  // outside the structural wall" this module's header promises.
  const outwardFt = run.thicknessFt + FACADE_DEPTH_M / FT / 2;
  const common = {
    h: heightFt * FT,
    baseY: baseYFt * FT,
    colorHex,
    tag: FACADE_PART_TAG,
  };

  // Horizontal wall runs extend along plan x and project along their y normal.
  if (run.axis === 'x') {
    return {
      ...common,
      x: (alongCenterFt - originXFt) * FT,
      z: (run.y1 - originYFt + run.ny * outwardFt) * FT,
      w: alongLengthFt * FT,
      d: FACADE_DEPTH_M,
    };
  }

  // Vertical wall runs extend along plan y and project along their x normal.
  return {
    ...common,
    x: (run.x1 - originXFt + run.nx * outwardFt) * FT,
    z: (alongCenterFt - originYFt) * FT,
    w: FACADE_DEPTH_M,
    d: alongLengthFt * FT,
  };
}

// At a concave courtyard corner an adjacent wall occupies part of this
// run's outward face. Dressing that buried span put a trim post exactly on
// the bedroom's inner face, producing the striped surface seen in play.
// Subtract only perpendicular masonry volumes; convex corners and the
// underlying frozen walls, doors and collision geometry remain unchanged.
function facadeExposedSpans(run: WallRun, walls: WallRun[]): Array<[number, number]> {
  const [lo, hi] = wallRunSpan(run);
  const line = run.axis === 'x' ? run.y1 : run.x1;
  const normal = run.axis === 'x' ? run.ny : run.nx;
  const face = line + normal * run.thicknessFt;
  const edge = face + normal * FACADE_DEPTH_M / FT;
  const normalLo = Math.min(face, edge), normalHi = Math.max(face, edge);
  let spans: Array<[number, number]> = [[lo, hi]];
  for (const neighbor of walls) {
    if (neighbor.axis === run.axis) continue;
    const [near, far] = wallRunSpan(neighbor);
    if (Math.min(far, normalHi) - Math.max(near, normalLo) < 1e-6) continue;
    const crossLine = run.axis === 'x' ? neighbor.x1 : neighbor.y1;
    const crossNormal = run.axis === 'x' ? neighbor.nx : neighbor.ny;
    const otherFace = crossLine + crossNormal * neighbor.thicknessFt;
    const cutLo = Math.min(crossLine, otherFace), cutHi = Math.max(crossLine, otherFace);
    spans = spans.flatMap(([a, b]): Array<[number, number]> => {
      if (cutHi <= a || cutLo >= b) return [[a, b]];
      const remaining: Array<[number, number]> = [];
      if (cutLo > a) remaining.push([a, cutLo]);
      if (cutHi < b) remaining.push([cutHi, b]);
      return remaining;
    });
  }
  return spans;
}

/**
 * Dress every above-grade outer wall from the resolved facade grammar.
 *
 * Window centers sit halfway through 5 ft cells, while vertical markers sit on
 * wall-run boundaries and 10 ft intervals. That rhythm naturally avoids most
 * glazing without reading or rewriting window geometry. Door runs are already
 * split by the blueprint wall builder, so the same rule frames rather than
 * blocks entrances.
 */
function facadeDetails(
  blueprint: BlueprintPlan,
  storeyHeightM: number,
): SitePart[] {
  const style = blueprint.styleResolved;
  if (!style) return [];
  const plainTimberFrame = style.facadePattern === 'plain'
    && style.construction.wallMaterial === 'timber-plaster';
  if (style.facadePattern === 'plain' && !plainTimberFrame) return [];

  // Plain plaster houses still need their visible timber construction. This
  // uses the existing opening-aware frame grammar without changing the style
  // receipt, floorplan, or the richer decorative patterns chosen by districts.
  const pattern: FacadePattern = plainTimberFrame ? 'half-timber' : style.facadePattern;
  const origin = blueprintSiteOrigin(blueprint);
  const storeyHeightFt = storeyHeightM / FT;
  // Facade grammar renders in the same contrast-derived trim tone as the
  // material courses (town-look-slice1): the raw family tint sat nearly on the
  // wall color, so belt courses and half-timber bays never read in 3D. The
  // resolved style receipt itself is untouched — this is a render tone only.
  const facadeTone = dressingContrastTone(style.trimColor,
    style.construction.wallMaterial === 'timber-plaster' ? '#eadcbd' : style.wallColor);
  const parts: SitePart[] = [];

  // Each floor owns its own wall runs, so details follow upper-storey shells as
  // faithfully as the ground floor and never dress a below-grade basement.
  for (const floor of blueprint.floors) {
    if (floor.level < 0) continue;
    const floorBaseFt = floor.level * storeyHeightFt;

    for (const run of floor.wallRuns) {
      if (!isVisibleExteriorRun(blueprint, run)) continue;
      for (const [lo, hi] of facadeExposedSpans(run, floor.wallRuns)) {
        const runLengthFt = hi - lo;
        if (runLengthFt <= 0) continue;

        // Belt-course and half-timber districts repeat a strong line below each
        // eave. Wealthy buildings add a lower sill course as restrained ornament.
        const bandOffsetsFt: number[] = [];
        if (pattern === 'belt-course' || pattern === 'half-timber') {
          bandOffsetsFt.push(Math.max(0.5, storeyHeightFt - 1));
          if (style.ornament) bandOffsetsFt.push(1);
        }

        // Log districts use several close horizontal bands so the wall reads as
        // stacked construction rather than a plaster face.
        if (pattern === 'log-bands') {
          for (
            let offsetFt = 1.5;
            offsetFt < storeyHeightFt - 0.5;
            offsetFt += 2
          ) {
            bandOffsetsFt.push(offsetFt);
          }
        }

        for (const offsetFt of bandOffsetsFt) {
          for (const [spanLo, spanHi] of facadeBandSpans(
            run,
            floor.windows,
            lo,
            hi,
          )) {
            parts.push(
              facadePartOnRun(
                run,
                origin.x,
                origin.y,
                (spanLo + spanHi) / 2,
                spanHi - spanLo,
                floorBaseFt + offsetFt,
                FACADE_BAND_HEIGHT_FT,
                facadeTone,
              ),
            );
          }
        }

        // Vertical-bay and half-timber districts mark exposed corners, door breaks, and
        // long spans. Ten-foot spacing is broad enough to remain legible at town
        // scale while still giving a close building a constructed rhythm.
        if (pattern === 'vertical-bays' || pattern === 'half-timber') {
          const centersFt: number[] = [lo];
          for (
            let atFt = lo + FACADE_BAY_SPACING_FT;
            atFt < hi;
            atFt += FACADE_BAY_SPACING_FT
          ) {
            centersFt.push(atFt);
          }
          centersFt.push(hi);

          const postWidthFt = Math.min(FACADE_POST_WIDTH_FT, runLengthFt);
          for (const proposedFt of centersFt) {
            // Keep the post body on this run even when the marker represents an
            // endpoint. The exposed span already excludes masonry at concave
            // corners, so that endpoint cannot leak into the adjoining room.
            const centerFt = Math.max(
              lo + postWidthFt / 2,
              Math.min(hi - postWidthFt / 2, proposedFt),
            );
            const crossesWindow = floor.windows.some(window => {
              if (window.axis !== run.axis) return false;
              const fixed = run.axis === 'x' ? window.y : window.x;
              const runFixed = run.axis === 'x' ? run.y1 : run.x1;
              const along = run.axis === 'x' ? window.x : window.y;
              return Math.abs(fixed - runFixed) < 0.01
                && Math.abs(centerFt - along) < 1.7 + postWidthFt / 2;
            });
            if (crossesWindow) continue;
            parts.push(
              facadePartOnRun(
                run,
                origin.x,
                origin.y,
                centerFt,
                postWidthFt,
                floorBaseFt + 0.45,
                Math.max(0.5, storeyHeightFt - 0.9),
                facadeTone,
              ),
            );
          }
        }
      }
    }
  }

  return parts;
}

/**
 * Blueprint structure to SiteParts (Task 12). Converts the pure
 * buildBuildingMeshData boxes (plan feet) into site-local meter parts:
 * per-level floor/ceiling slabs with stair holes, thickness-true walls
 * following the irregular shell along each run's outward normal, window
 * voids (sill + head + glazed pane), door jamb reveals + lintels, and
 * stair flights for every level of the plan.
 */
function blueprintStructureParts(
  bp: BlueprintPlan,
  storeyHeightM: number,
  perimeterColor: string,
  // Retained for positional compatibility with bake callers. Window panes are
  // always tagged now, and the live renderer chooses their glow by game hour.
  _litWindows = false,
  roofHistoryRevision: RoofHistoryProjectionRevision = 2,
): SitePart[] {
  const md = buildBuildingMeshData(bp, { storeyHeightFt: storeyHeightM / FT });
  const origin = blueprintSiteOrigin(bp);
  // The shared mesh owner validates and builds the explicit cellar recipe.
  const lining = bp.cellarConstruction;
  // Styled blueprints own their regional/district wall material. The role
  // color remains the honest fallback for legacy or synthetic plans that have
  // no resolved style.
  const exteriorWallColor = bp.styleResolved?.wallColor ?? perimeterColor;
  const windowPaneColor = bp.styleResolved
    ? glazingPaneColor(bp.styleResolved.construction.glazing)
    : WINDOW_PANE_COLOR;
  const colorFor = (b: MeshBox): string => {
    switch (b.kind) {
      case 'floor':
        return FLOOR_COLOR;
      case 'ceiling':
        return CEILING_COLOR;
      case 'stair':
        return STAIR_COLOR;
      case 'door-lintel':
        return DOOR_LINTEL_COLOR;
      case 'window-pane':
        return windowPaneColor;
      default:
        return b.wallKind === 'outer' ? exteriorWallColor : INTERIOR_WALL_COLOR;
    }
  };
  const parts: SitePart[] = [];
  for (const floor of md.floors) {
    for (const b of floor.boxes) {
      // Frontage order is stable inside a town block. When the opposite
      // neighbor owns this side's masonry, retain the wall for tactical
      // extraction but tell renderers not to draw the duplicate copy.
      const ensemble = bp.ensemble;
      const isLeftPartyWall =
        b.wallKind === 'outer' &&
        b.nx === -1 &&
        b.ny === 0 &&
        ensemble?.partyWallLeft === true;
      const isRightPartyWall =
        b.wallKind === 'outer' &&
        b.nx === 1 &&
        b.ny === 0 &&
        ensemble?.partyWallRight === true;
      const tacticalOnly =
        (isLeftPartyWall &&
          ensemble?.partyWallOwner === 'earlier-frontage-member') ||
        (isRightPartyWall &&
          ensemble?.partyWallOwner === 'later-frontage-member');

      const part: SitePart = {
        x: (b.x - origin.x) * FT,
        z: (b.y - origin.y) * FT,
        w: b.w * FT,
        d: b.d * FT,
        h: b.h * FT,
        colorHex: !lining || !b.cellarRole ? colorFor(b) : b.cellarRole === 'floor' ? lining.floorColorHex :
          b.cellarRole === 'bedding' ? '#8e8674' : b.cellarRole === 'footing' ? '#71695c' : lining.wallColorHex,
        ...(b.cellarRole ? { cellarRole: b.cellarRole, cellarMaterial: b.cellarMaterial } : {}),
        ...(b.beam ? { beam: { dx: b.beam.dx * FT, dy: b.beam.dy * FT,
          dz: b.beam.dz * FT, thickness: b.beam.thickness * FT } } : {}),
        ...(b.kind === 'floor' ? { walkSurface: 'floor' as const } : {}),
        ...(b.stairRole === 'tread' || b.stairRole === 'landing' ? { walkSurface: b.stairRole } : {}),
        // Legacy compact stairs still have real tops. Marking support does not
        // waive the walking solver's rise limit or make that steep shaft pass.
        ...(b.kind === 'stair' && !b.stairRole ? { walkSurface: 'tread' as const } : {}),
        ...(b.kind === 'stair' ? { stairSolid: true } : {}),
        // Exterior walls retain their real openings at town-view distance.
        // This label lets the renderer batch the facade without mounting rooms.
        ...(b.wallKind === 'outer' ? { tag: 'exterior', wallMaterial: b.cellarRole && lining ? lining.wallMaterial : bp.styleResolved?.construction.wallMaterial } : {}),
        ...(tacticalOnly ? { renderRole: 'tactical-only' as const } : {}),
        ...(b.z0 !== 0 ? { baseY: b.z0 * FT } : {}),
        // Window panes are ALWAYS tagged 'window' (bake-hour independent); the
        // renderer decides lit/dark live from the building's schedule.
        ...(b.kind === 'window-pane' ? { lightRole: 'window' as const } : {}),
      };
      parts.push(part);
    }
  }

  // Construction materials, weathering, facade grammar, role motifs, and
  // permanent history are additive dressing outside the completed structural
  // walk. The explicit cellar recipe above changes only below-grade retaining
  // walls/outward footings/bedding; omitted plans keep their historical boxes.
  // This dressing pass does not rewrite openings, slabs or stairs.
  parts.push(...buildBuildingMaterialParts(bp, storeyHeightM));
  parts.push(...buildBuildingWeatheringParts(bp, storeyHeightM));
  parts.push(...buildBuildingEnsembleParts(bp, storeyHeightM));
  parts.push(...facadeDetails(bp, storeyHeightM));
  parts.push(...buildBuildingMotifParts(bp, storeyHeightM));
  parts.push(...buildBuildingHistoryParts(bp, storeyHeightM, roofHistoryRevision));
  return parts;
}

/**
 * Blueprint → structure parts PLUS the solved roof (BGv2 Task 5). When the plan
 * carries `plan.roof` (populated only when a StyleContext was resolved), this
 * raises the solved roof on top of the wall-true structure:
 *   - `roof`: the triangulated roof planes + tower cap fans as ONE geometry
 *     group in site-local meters, colored `plan.styleResolved.roofColor`.
 *   - chimney flues (trim color) and dormer masses (roof color) as tagged
 *     SiteParts appended to `parts`.
 * When `plan.roof` is absent the structure walk is UNCHANGED and `roof` is
 * undefined — a roofless plan is byte-identical to the pre-Task-5 output.
 *
 * Structure parts are byte-stable either way: the roof arrives as a separate
 * group + dressing, never perturbing the wall/floor/stair boxes.
 */
export function buildBlueprintParts(
  bp: BlueprintPlan,
  storeyHeightM: number,
  perimeterColor: string,
  litWindows = false,
  roofHistoryRevision: RoofHistoryProjectionRevision = 2,
): { parts: SitePart[]; roof?: RoofPartGroup } {
  const parts = blueprintStructureParts(
    bp,
    storeyHeightM,
    perimeterColor,
    litWindows,
    roofHistoryRevision,
  );
  const { dressing, roof } = blueprintRoof(bp, storeyHeightM, perimeterColor);
  parts.push(...dressing);
  return roof ? { parts, roof } : { parts };
}

/**
 * The solved roof for a BlueprintPlan (BGv2 Task 5): the triangle group (planes
 * + tower caps, site-local meters) plus chimney/dormer dressing as tagged box
 * SiteParts. Empty (`roof` undefined, no dressing) when the plan carries no
 * solved roof, so roofless plans stay byte-identical. Shared by
 * buildBlueprintParts and buildInterior so both raise the SAME roof.
 */
/**
 * Seat the roof's eave ring on the OUTER wall face, in PLAN FEET.
 *
 * The roof solver sets the eave `eaveOverhangFt` (1 ft temperate) beyond the
 * footprint grid line, but the OUTER walls grow OUTWARD `OUTER_THICKNESS_FT`
 * (1.5 ft) beyond that same line. A bare eave therefore lands INSIDE the outer
 * wall face and leaves the wall top exposed as a rim — on tall buildings that
 * rim reads as an open-topped box.
 *
 * Push the EAVE ring (the roof's lowest vertices) outward from the footprint
 * center so it clears the outer wall face by EAVE_CLEAR_FT. Only the eave ring
 * moves; ridge and apex vertices sit higher and are untouched, so the pitch
 * profile above the eave is unchanged.
 *
 * ONE SOURCE. Both draw paths call this: the production bridge below, and the
 * Building Identity Lab through `buildingSceneModel`. Before 2026-08-28 only
 * the bridge applied it, so the lab showed a hole the game did not have. Do not
 * inline this logic again in either caller.
 *
 * Returns a NEW array in the same plan-feet frame as the input. Input is not
 * modified. A plan with no solved roof is copied through unchanged.
 */
export function seatRoofEaveOnWalls(
  src: ArrayLike<number>,
  bp: BlueprintPlan,
): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 1) out[i] = src[i];
  if (!bp.roof || src.length === 0 || bp.masses.length === 0) return out;

  // Feet to push the eave outward past its solved position so it reaches the
  // outer wall face plus a small visible overhang.
  const pushFt =
    Math.max(0, OUTER_THICKNESS_FT - bp.roof.eaveOverhangFt) + EAVE_CLEAR_FT;

  // Eave = the roof's lowest plane vertices (plan feet, Y is index 1).
  let eaveYFt = Infinity;
  for (let i = 1; i < src.length; i += 3) eaveYFt = Math.min(eaveYFt, src[i]);

  const envelopeCenterX = bp.widthFt / 2;
  const envelopeCenterY = bp.depthFt / 2;
  const partyWalls = bp.ensemble?.partyWallOwner
    ? { left: bp.ensemble.partyWallLeft, right: bp.ensemble.partyWallRight }
    : { left: false, right: false };
  const footprintMinXFt = Math.min(...bp.masses.map((m) => m.x * CELL_FT));
  const footprintMaxXFt = Math.max(...bp.masses.map((m) => (m.x + m.w) * CELL_FT));

  for (let i = 0; i < src.length; i += 3) {
    let x = src[i];
    let z = src[i + 2];
    // Push only eave-level vertices outward, away from center on each axis.
    if (pushFt > 0 && Math.abs(src[i + 1] - eaveYFt) < 1e-3) {
      const envelopeX = src[i] - envelopeCenterX;
      const envelopeZ = src[i + 2] - envelopeCenterY;
      const sitsOnLeftPartyWall =
        partyWalls.left && Math.abs(src[i] - footprintMinXFt) < 1e-4;
      const sitsOnRightPartyWall =
        partyWalls.right && Math.abs(src[i] - footprintMaxXFt) < 1e-4;
      if (envelopeX !== 0 && !sitsOnLeftPartyWall && !sitsOnRightPartyWall) {
        x += Math.sign(envelopeX) * pushFt;
      }
      if (envelopeZ !== 0) z += Math.sign(envelopeZ) * pushFt;
    }
    // History tessellation and hip corners can add eave-level vertices close to
    // a clipped seam. The generic clearance shift must not push those fresh
    // vertices back through the canonical party-wall half-space.
    if (partyWalls.left) x = Math.max(x, footprintMinXFt);
    if (partyWalls.right) x = Math.min(x, footprintMaxXFt);
    out[i] = x;
    out[i + 1] = src[i + 1];
    out[i + 2] = z;
  }
  return out;
}

function blueprintRoof(
  bp: BlueprintPlan,
  storeyHeightM: number,
  perimeterColor: string,
): { dressing: SitePart[]; roof?: RoofPartGroup } {
  if (!bp.roof) return { dressing: [] };
  const origin = blueprintSiteOrigin(bp);
  const envelopeCenterX = bp.widthFt / 2;
  const envelopeCenterY = bp.depthFt / 2;
  // Wall top = built (above-grade) storeys × storey height, in FEET — matches
  // the wallTopFt the roof solver used (generateBuilding: storeys * storeyFt).
  const storeyFt = storeyHeightM / FT;
  const aboveGradeStoreys = bp.floors.filter((f) => f.level >= 0).length;
  const wallTopFt = aboveGradeStoreys * storeyFt;
  const rm = buildRoofMeshData(bp.roof, wallTopFt, roofDeformationForPlan(bp));

  // Roof geometry group: plan feet → meters. The mesh Y axis is vertical, so a
  // MeshBox-frame (x, Y, z) point maps to the site frame the same way the box
  // parts do — anchor on the stable site origin and scale by FT; Y is the
  // world-up baseY offset the renderer applies. Positions are [x, Y, z] triples.
  // The eave clearance is applied by the SHARED helper, so the Building
  // Identity Lab draws the same roof this does.
  const src = seatRoofEaveOnWalls(rm.tris.positions, bp);
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    positions[i] = (src[i] - origin.x) * FT; // x, centered (+ eave overhang)
    positions[i + 1] = src[i + 1] * FT; // Y (already includes wallTopFt)
    positions[i + 2] = (src[i + 2] - origin.y) * FT; // z, centered
  }
  const roofColor = bp.styleResolved?.roofColor ?? perimeterColor;
  const trimColor = bp.styleResolved?.trimColor ?? perimeterColor;
  const roof: RoofPartGroup = {
    roofCovering: bp.styleResolved?.construction.roofCovering,
    positions,
    indices: rm.tris.indices,
    normals: rm.tris.normals,
    colorHex: roofColor,
  };

  // Chimney flues (trim) + dormer masses (roof), as tagged box SiteParts. Their
  // MeshBox x/y are footprint feet; z0/h are FEET above ground (already include
  // wallTopFt), so baseY = z0*FT and the renderer lifts them onto the roof.
  const dressing: SitePart[] = [];
  for (const c of rm.chimneyBoxes) {
    dressing.push({
      x: (c.x - origin.x) * FT,
      z: (c.y - origin.y) * FT,
      w: c.w * FT,
      d: c.d * FT,
      h: c.h * FT,
      baseY: c.z0 * FT,
      colorHex: trimColor,
      tag: ROOF_PART_TAG,
    });
  }
  for (const dm of rm.dormerBoxes) {
    dressing.push({
      x: (dm.x - origin.x) * FT,
      z: (dm.y - origin.y) * FT,
      w: dm.w * FT,
      d: dm.d * FT,
      h: dm.h * FT,
      baseY: dm.z0 * FT,
      colorHex: roofColor,
      tag: ROOF_PART_TAG,
    });
  }

  return { dressing, roof };
}

export function buildInteriorParts(
  plot: InteriorPlotInput,
  seedPath: SeedPath,
  shellHeightM: number,
  occupants: OccupantFigure[] = [],
  // The 3D bake supplies the blueprint it already resolved for the envelope and
  // roof. Standalone callers omit it and receive the same memoized plan here.
  precomputedBlueprint?: BlueprintPlan,
  // Kept in this public position for callers that still supply the historical
  // flag. Live lighting reads the unconditional hearth tag, so bake-time state
  // must not change the generated part list.
  _hearthLit = false,
  // Interior-lighting slice: when true, every window pane is tagged with a warm
  // emissiveHex so the shell reads as lit from within at dusk/night. False = dark
  // glass (daytime, or an unoccupied/civic building at night).
  litWindows = false,
  roofHistoryRevision: RoofHistoryProjectionRevision = 2,
): SitePart[] {
  const blueprint = precomputedBlueprint ?? blueprintForPlot(plot, seedPath);
  const groundFloor = blueprint.floors.find((floor) => floor.level === 0);
  if (!groundFloor) {
    throw new Error(
      `interiorParts: blueprint for plot ${plot.id} has no ground floor`,
    );
  }

  // Every measurement, floor count, and plan-space origin now comes from the
  // canonical blueprint. Basements remain in the floor list but do not divide
  // the above-ground shell height.
  const origin = blueprintSiteOrigin(blueprint);
  const toX = (fx: number): number => (fx - origin.x) * FT;
  const toZ = (fy: number): number => (fy - origin.y) * FT;
  const parts: SitePart[] = [];
  const aboveGroundStoreys = blueprint.floors.filter(
    (floor) => floor.level >= 0,
  ).length;
  const storeyHeightM = shellHeightM / Math.max(1, aboveGroundStoreys);
  const perimeterColor =
    PERIMETER_WALL_COLORS[plot.role] ?? PERIMETER_WALL_COLORS.house;

  // Raise the complete canonical structure: irregular floor slabs, real wall
  // thickness, window and doorway voids, stair flights, ceilings, and basements.
  parts.push(
    ...blueprintStructureParts(
      blueprint,
      storeyHeightM,
      perimeterColor,
      litWindows,
      roofHistoryRevision,
    ),
  );

  // Dress the street entry recorded on the ground floor. Structural door voids
  // already came from the blueprint mesh; these boxes add the leaf and lintel.
  const entry = groundFloor.doors.find((door) => door.a === EXTERIOR);
  if (entry) {
    // Entry doorway sits on h:0 (street wall) at door.x, axis x. Map to part
    // frame: x = toX(door.x), z on the toZ(0) perimeter line.
    const isX = entry.axis === 'x';
    // The canonical entry can sit on any outer side. Its full x/y position and
    // axis place the leaf correctly without assuming a rectangular street wall.
    const dx = toX(entry.x);
    const dz = toZ(entry.y);
    const leafLen = doorClearWidthFt(entry) * FT;
    // Stand the leaf on the finished floor, with its head matching the masonry.
    // Preserve the door footprint and identity while retaining real headroom.
    const floorBase = SLAB_FT * FT;
    const headElevation = doorHeadHeightFt(storeyHeightM / FT) * FT;
    const leafHeight = headElevation - floorBase;
    // Timber leaf fits the canonical clear opening. Its six-centimeter depth
    // is independent of the much thicker wall around the frame.
    parts.push({
      x: dx,
      z: dz,
      // A timber leaf fills the clear opening, not the wall's masonry width.
      w: isX ? leafLen : 0.06,
      d: isX ? 0.06 : leafLen,
      h: leafHeight,
      colorHex: DOOR_LEAF_COLOR,
      baseY: floorBase,
      door: { id: siteDoorId(0, groundFloor.doors.indexOf(entry), entry.axis, dx, dz), level: 0,
        index: groundFloor.doors.indexOf(entry), axis: entry.axis, swingX: entry.openDir.nx, swingZ: entry.openDir.ny },
    });
    // Lintel: a low beam capping the opening, from the door head to the shell.
    const lintelH = Math.max(0.15, shellHeightM - headElevation);
    if (lintelH > 0.16) {
      parts.push({
        x: dx,
        z: dz,
        w: isX ? leafLen + 0.4 : WALL_T + 0.08,
        d: isX ? WALL_T + 0.08 : leafLen + 0.4,
        h: lintelH,
        colorHex: DOOR_LINTEL_COLOR,
        baseY: headElevation,
      });
    }
  }

  // The versioned candidate supplies real private leaves on their actual
  // floors. Their canonical identity drives the same render, swing and collision
  // path as the exterior entry; omitted profiles emit no additional parts.
  for(const {level,index,roomId,door}of privateRoomDoorSpecs(blueprint)){
    const x=toX(door.x),z=toZ(door.y),width=doorClearWidthFt(door)*FT;
    const baseY=level*storeyHeightM+SLAB_FT*FT;
    const height=doorHeadHeightFt(storeyHeightM/FT)*FT-SLAB_FT*FT;
    if(!Number.isFinite(height)||height<=0)throw new Error('Private door storey height is invalid.');
    parts.push({x,z,w:door.axis==='x'?width:0.06,d:door.axis==='y'?width:0.06,
      h:height,baseY,colorHex:DOOR_LEAF_COLOR,
      door:{id:siteDoorId(level,index,door.axis,x,z),level,index,axis:door.axis,
        swingX:door.openDir.nx,swingZ:door.openDir.ny,privateRoomId:roomId}});
  }

  // Match townBuildingVisit's existing per-plot goods stream exactly. Carry
  // only a shelf's own manifest, without rolling another inventory or taking it.
  const retained = plot.retainedSource ? readObservedBuildingSource(plot.retainedSource, plot.id,
    plot.eventLog as import('../interior/blueprintTypes').BuildingEventHistory | undefined, seedPath) : undefined;
  if (retained && buildingPlanSignature(retained.plan) !== buildingPlanSignature(blueprint)) {
    throw new Error('Rendered furniture and retained contents must use the same building source.');
  }
  const shelfManifests = new Map((retained ? retained.manifests : plot.household
    ? containerManifests(blueprint, plot.household, childSeedPath(seedPath, `interior:${plot.id}`)) : [])
    .map(manifest => [`${manifest.level}:${manifest.furnishingIndex}`, manifest]));

  // Furnish every canonical floor, including basements. Each floor's level
  // supplies its elevation, so no separate ground/upper legacy arrays are
  // needed. Hearths keep their live-light identity independent of bake hour.
  for (const floor of blueprint.floors) {
    const baseY = floor.level * storeyHeightM;
    for (const [index, furnishing] of floor.furnishings.entries()) {
      const spec = furnishingSpec(furnishing.kind);
      const rotated = furnishing.rotation === 90 || furnishing.rotation === 270;
      let shelfDisplay: SitePart['shelfDisplay'];
      if (furnishing.kind === 'shelf') {
        const room = floor.rooms.find(candidate => candidate.id === furnishing.roomId);
        const cell = room?.cells.reduce((best, candidate) => {
          const distance = (c: typeof candidate) => Math.hypot(c.cx * 5 + 2.5 - furnishing.x, c.cy * 5 + 2.5 - furnishing.y);
          return distance(candidate) < distance(best) ? candidate : best;
        });
        const manifest = shelfManifests.get(`${floor.level}:${index}`);
        shelfDisplay = {
          front: rotated ? ((cell ? cell.cx * 5 + 2.5 : furnishing.x) >= furnishing.x ? 'x+' : 'x-')
            : ((cell ? cell.cy * 5 + 2.5 : furnishing.y) >= furnishing.y ? 'z+' : 'z-'),
          ...(manifest ? {ownerHomeId: manifest.ownerHomeId} : {}),
          entries: manifest?.entries.map(entry => ({...entry})) ?? [],
        };
      }
      parts.push({
        x: toX(furnishing.x),
        z: toZ(furnishing.y),
        w: rotated ? spec.d : spec.w,
        d: rotated ? spec.w : spec.d,
        h: spec.h,
        colorHex: spec.colorHex,
        furnishing: { level: floor.level, roomId: furnishing.roomId, index, kind: furnishing.kind },
        ...(shelfDisplay ? {shelfDisplay} : {}),
        ...(furnishing.kind === 'bed' ? {bedFacing: furnishing.rotation} : {}),
        ...(baseY !== 0 ? { baseY } : {}),
        ...(HEARTH_KINDS.has(furnishing.kind)
          ? { lightRole: 'hearth' as const }
          : {}),
      });
    }
  }

  // Occupants (ROSTER-1): standing-figure boxes. Workers use the room that
  // owns the exterior doorway, while residents cycle through the remaining
  // rooms. This keeps people in real walkable room centers instead of on a
  // fixed depth line that can cross internal walls.
  const entryDoor = groundFloor.doors.find((door) => door.a === EXTERIOR);
  const fallbackRoom = groundFloor.rooms[0];
  const entryRoom =
    groundFloor.rooms.find((room) => room.id === entryDoor?.b) ?? fallbackRoom;
  // Placeable rooms across every floor, each tagged with its elevation. Resident
  // (non-working) occupants fill the ground rooms first, then upstairs bedrooms,
  // so a multi-storey home is inhabited top to bottom. Keyed `<level>:<roomId>`
  // because each floor numbers its rooms from 0 (ids are not globally unique).
  interface Placeable {
    room: BlueprintRoom;
    baseY: number;
    key: string;
  }
  const groundResidents: Placeable[] = groundFloor.rooms
    .filter((room) => room.id !== entryRoom?.id)
    .map((room) => ({ room, baseY: 0, key: `0:${room.id}` }));
  const upperResidents: Placeable[] = blueprint.floors
    .filter((floor) => floor.level > 0)
    .flatMap((floor) =>
      floor.rooms.map((room) => ({
        room,
        baseY: floor.level * storeyHeightM,
        key: `${floor.level}:${room.id}`,
      })),
    );
  const residentPool: Placeable[] = [...groundResidents, ...upperResidents];
  const entryPlaceable: Placeable = {
    room: entryRoom,
    baseY: 0,
    key: `0:${entryRoom?.id ?? 0}`,
  };

  // L-shaped room bounding-box centers can land on walls. Blueprint anchors are
  // guaranteed walkable cells, so every occupant placement uses them directly.
  const anchorByKey = new Map<string, { x: number; y: number }>();
  for (const floor of blueprint.floors) {
    for (const room of floor.rooms) {
      anchorByKey.set(`${floor.level}:${room.id}`, {
        x: (room.anchor.cx + 0.5) * CELL_FT,
        y: (room.anchor.cy + 0.5) * CELL_FT,
      });
    }
  }

  const placeFor: Placeable[] = occupants.map((occupant, index) => {
    if (occupant.atWork && entryRoom) return entryPlaceable;
    const choices = residentPool.length > 0 ? residentPool : [entryPlaceable];
    return choices[index % choices.length] ?? entryPlaceable;
  });
  const perKey = new Map<string, number>();
  for (const p of placeFor) perKey.set(p.key, (perKey.get(p.key) ?? 0) + 1);
  const placedPerKey = new Map<string, number>();
  occupants.forEach((o, k) => {
    // Populated-household occupants (BGv2 Task 14 station identity) are NO LONGER
    // baked into the static parts: the live InteriorOccupants layer renders them
    // against the game clock so they move hour to hour. Only the roster fallback
    // (street/commuter figures with no station) is still baked as a static box.
    if (o.station) return;
    const placeable = placeFor[k] ?? entryPlaceable;
    const room = placeable.room;
    const totalInRoom = perKey.get(placeable.key) ?? 1;
    const slotInRoom = placedPerKey.get(placeable.key) ?? 0;
    placedPerKey.set(placeable.key, slotInRoom + 1);
    const anchor = anchorByKey.get(placeable.key);
    const centerX = anchor?.x ?? (room.anchor.cx + 0.5) * CELL_FT;
    const centerY = anchor?.y ?? (room.anchor.cy + 0.5) * CELL_FT;
    // Anchor cells are 5 ft; a tighter ring keeps the crowd clear of the
    // real-thickness blueprint walls (an inner wall protrudes its full
    // 0.5 ft into the neighbor cell: 0.762 − 0.2 − 0.1524 ≈ 0.41 m clear).
    const ringRadiusM = totalInRoom > 1 ? (anchor ? 0.2 : 0.6) : 0;
    const angle = (Math.PI * 2 * slotInRoom) / totalInRoom + room.id * 0.37;
    const offsetXFt = (Math.cos(angle) * ringRadiusM) / FT;
    const offsetYFt = (Math.sin(angle) * ringRadiusM) / FT;
    const px = toX(centerX + offsetXFt);
    const pz = toZ(centerY + offsetYFt);
    const baseYForBody = placeable.baseY;
    // A villager reads as a person, not a crate: a clothed body box under a
    // skin-toned head. Dimensions and palette come from the occupant's
    // parametric BodyPlan (BODY-1) — height, build, skin and clothing all vary
    // per person, so a crowd reads as a population rather than clones. The floor's
    // elevation (placeable.baseY) lifts upstairs occupants onto their storey.
    // Tagged 'occupant' so consumers/tests can precisely separate baked figure
    // boxes from structure (and assert populated plots bake none).
    const body = o.body;
    const headH = body.headSizeM;
    const bodyH = Math.max(0.1, body.heightM - headH);
    parts.push({
      x: px,
      z: pz,
      w: body.shoulderWidthM,
      d: body.depthM,
      h: bodyH,
      colorHex: body.clothingHex,
      tag: 'occupant',
      // Omit baseY on the ground floor so the part shape is unchanged there.
      ...(baseYForBody > 0 ? { baseY: baseYForBody } : {}),
    });
    parts.push({
      x: px,
      z: pz,
      w: body.headSizeM * 0.85,
      d: body.headSizeM * 0.8,
      h: headH,
      baseY: baseYForBody + bodyH,
      colorHex: body.skinToneHex,
      tag: 'occupant',
    });
  });

  return parts;
}
