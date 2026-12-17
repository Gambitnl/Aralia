/**
 * @file townPlanAdapter.ts — fold a rich `townEngine` TownPlan (organic wards,
 * walls, civic) into the flat `artifacts.ts` TownPlan that the 3D ground bake
 * consumes (streets + plots with role + storeys), plus the wall ring (which the
 * artifact shape has no slot for — the 3D loader renders it separately).
 *
 * Roles map into the buckets the 3D loader keys off
 * (`groundChunkLoader.ts`: `isBiz = role === 'market' || 'workshop'`) and mirror
 * `TownPlanView.describeBuilding` so 2D labels and 3D roles agree.
 *
 * Styling is layered through the canonical architecture resolver: culture is
 * town-wide, spatial districts repeat a dominant construction dialect, wealth
 * narrows finish quality, and each stable engine plot key receives a bounded
 * individual variant. Artifact ids and footprints remain unchanged because
 * businesses and interiors key on them.
 * Explicit fresh household-site height receipts also survive re-adaptation;
 * older detached source instructions retain their location-based variation.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 13/12/2026, 14:00:09
 * Dependents: components/DesignPreview/steps/townMesh.ts, components/Worldforge/TownPlanView.tsx, devtools/buildingIdentityLab/buildingIdentityLabModel.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/town/bankConnection.ts, systems/worldforge/town/canonicalTown.ts, systems/worldforge/town/householdDistrictSites.ts, systems/worldforge/town/observedTownSource.ts, systems/worldforge/town/preparedHouseholdTown.ts, systems/worldforge/townsim/buildingHistoryCompaction.ts, systems/worldforge/townsim/registerBurgMerchants.ts, systems/worldforge/townsim/townSimRegistration.ts
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { TownPlan as EngineTownPlan, BuildingPlot, CivicKind } from './townEngine';
import type { TownPlan as ArtifactTownPlan } from '../artifacts';
import { pointInPolygon, type Pt } from '../submap/submapEngine';
import type { BuildingAgeBand, BuildingEnsemble, BuildingType } from '../interior/blueprintTypes';
import { isResidential, type BuildingType as PopulationBuildingType } from './population';
import {
  resolveArchitectureVariant,
  type StyleFamily,
  type RoofForm,
  type ClimateClass,
} from './architectureStyle';
import { resolveBuildingAgeBand } from './buildingAge';
import { detachedParcelInsets } from './detachedParcels';
import { buildingTypeForRole } from '../interior/generateInterior';
import { STREET_TIER_SPECS } from './streetRibbons';
import { buildRuralHomesteadArtifacts } from './ruralHomesteadArtifacts';
import { isRect } from './townLots';

export interface TownPlanAdaptOptions {
  /** Fresh prototype only; callers must install rural cultivation/prop exclusions before physical use. */
  includeRuralHomesteads?: boolean;
  /** Fresh prop siting needs the original lot, before the building setback. */
  retainPropParcels?: boolean;
}
export interface AdaptedTownPlan {
  plan: ArtifactTownPlan;
  /** Opt-in source lots in the same feet frame as plan; never inferred from a nearby house. */
  propParcels?: Array<{ plotId: number; polygon: Pt[] }>;
  /** Wall ring + gatehouses, plus the river water-gate breaks (TG7). */
  walls: { ring: Pt[]; gatehouses: Pt[]; waterGates: Pt[]; runPolicy?: 'closed-seam-v2' };
  /**
   * Intramural open land, carried through so 3D can plant a town's own trees
   * (bridge/townVegetation.ts). It rides here rather than on ArtifactTownPlan
   * because the artifact plan is the 2D map's contract too, and orchards and
   * paddocks are already drawn there from the engine plan directly.
   */
  openLand: Array<{ polygon: Pt[]; kind: 'yard' | 'garden' | 'orchard' | 'paddock' | 'ruin' }>;
}

/**
 * Street hierarchy — the town's walkable network reads as FOUR tiers so a burg
 * looks like a place people move through, not a uniform grid. Each tier sets a
 * ribbon width (feet) and a tint the 3D bake paints:
 *
 *  • plaza  — the market square ward's own frontage: the paved civic heart
 *    ringing the plaza. Widest, bright flagstone with stone edging.
 *  • avenue — the inherited regional roads that enter through the gates: the
 *    grand thoroughfares. Wide, pale paving with the same edging.
 *  • street — the frontage of the OTHER civic wards (temple/keep/citadel/dock
 *    quarters): the paved mid tier. Warm cobble.
 *  • lane   — every other ward (Voronoi) edge: the packed-dirt web threading the
 *    house blocks. Narrowest, dirt with a worn wheel-rut stripe.
 *
 * WHAT CHANGED (streets-unify slice, 2026-07-18): previously three near-identical
 * tan tiers (a plaza frontage read like a back lane, per operator review); the
 * plaza tier was added, plaza frontage promoted into it, and the other civic
 * wards now seat the mid 'street' tier so all four tiers stay populated. Tier
 * widths/tints/layer recipes are now OWNED by the shared street-geometry module
 * `streetRibbons.ts` — the single source both 3D renderers (game ground bake and
 * design-preview schematic) consume — and this table is re-exported from it as
 * the adapter-facing plan-facts view (widthFt + colorHex only).
 *
 * WHAT CHANGED AGAIN (roads slice, 2026-08-23): this adapter no longer DECIDES
 * the hierarchy. The town generator now emits a real street network
 * (`plan.streetNetwork`, see townStreetNetwork.ts) whose tiers come from routed
 * gate traffic and whose widths are the very gaps the ward blocks were inset to
 * leave. The adapter's job shrank to a translation: network tier → tint, network
 * width → widthFt. That is what lets the 2D map draw the same streets rather
 * than an unrelated negative space.
 */
export const STREET_TIERS = {
  plaza: { widthFt: STREET_TIER_SPECS.plaza.widthFt, colorHex: STREET_TIER_SPECS.plaza.colorHex },
  avenue: { widthFt: STREET_TIER_SPECS.avenue.widthFt, colorHex: STREET_TIER_SPECS.avenue.colorHex },
  street: { widthFt: STREET_TIER_SPECS.street.widthFt, colorHex: STREET_TIER_SPECS.street.colorHex },
  lane: { widthFt: STREET_TIER_SPECS.lane.widthFt, colorHex: STREET_TIER_SPECS.lane.colorHex },
} as const;
type StreetTier = keyof typeof STREET_TIERS;

/**
 * Subdivide a ward edge so a long lane drapes over terrain bumps instead of
 * spanning them as one flat plank. Ward edges are single a→b segments; the
 * inherited avenues arrive already densified, so they pass through untouched.
 */
const STREET_NODE_SPACING_FT = 24;

const edgeKey = (a: Pt, b: Pt): string => {
  const ka = `${Math.round(a[0])},${Math.round(a[1])}`;
  const kb = `${Math.round(b[0])},${Math.round(b[1])}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

/** Points along a polyline (both ends included), spaced ≤ STREET_NODE_SPACING_FT. */
export function subdividePolyline(line: readonly Pt[]): Pt[] {
  const pts: Pt[] = [[line[0][0], line[0][1]]];
  for (let s = 0; s < line.length - 1; s++) {
    const a = line[s];
    const b = line[s + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / STREET_NODE_SPACING_FT));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return pts;
}

/**
 * Drop only DEGENERATE slivers here (feet). The 3D bake additionally skips any
 * plot that covers no ground tile (so every rendered building gets a level pad);
 * this just removes near-zero-area quads up front.
 */
const MIN_PLOT_SIDE_FT = 3;

/** Side lengths of an oriented quad (corners wound in order). */
function quadSides(q: [Pt, Pt, Pt, Pt]): [number, number] {
  const d = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [d(q[0], q[1]), d(q[1], q[2])];
}

/** BuildingType / ward-civic → the role buckets the 3D loader understands. */
/**
 * This role decision is shared with the 2D town inspector so an unpopulated
 * plot advertises the same motif recipe it will receive after artifact baking.
 */
export function roleForPlot(plot: BuildingPlot, wardCivic?: CivicKind): string {
  const t = plot.buildingType;
  if (t) {
    if (isResidential(t)) return 'house';
    if (t === 'inn' || t === 'tavern' || t === 'shop') return 'market';
    if (t === 'smithy' || t === 'workshop' || t === 'storehouse') return 'workshop';
    if (t === 'civic') return 'civic';
    // Named landmarks. Public halls read civic; the mills, the granary and the
    // bakehouse are working buildings; a shrine is the small end of temple.
    if (t === 'library' || t === 'guildhall' || t === 'school' || t === 'barracks') return 'civic';
    if (t === 'windmill' || t === 'lumbermill' || t === 'granary' || t === 'bakery') return 'workshop';
    if (t === 'shrine') return 'temple';
  }
  // No population pass tagged this plot: bias the market square's ward to shops.
  if (wardCivic === 'plaza') return 'market';
  return 'house';
}

/** Civic STRUCTURE kind → a building role (open spaces render no box → skipped). */
function roleForCivic(kind: CivicKind): string | null {
  switch (kind) {
    case 'temple': return 'temple';
    case 'keep': return 'keep';
    case 'citadel': return 'keep';
    case 'plaza': return null;   // open square — no building
    case 'dock': return null;    // waterfront structure — follow-up
    case 'bridge': return null;
    default: return null;
  }
}

/**
 * Oriented bounding quad (4 corners, wound CCW) aligned to the explicit packed
 * frontage for ensemble plots, or the polygon's longest edge for legacy/civic
 * plots. The 3D pipeline assumes 4-corner convex footprints (oriented-box
 * geometry + point-in-convex-quad pad/coverage tests); townEngine plots may be
 * L-shaped or have extra vertices, so we reduce each to its frontage-aligned
 * rectangle. A clean 4-point rect passes through essentially unchanged.
 */
/** Distance from a point to the nearest edge of a polygon boundary. */
function distToBoundary(p: Pt, poly: Pt[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)));
  }
  return best;
}

function orientedQuad(poly: Pt[], ensemble?: BuildingEnsemble): [Pt, Pt, Pt, Pt] {
  // Longest edge → frontage direction.
  let bestLen = -1, ang = 0;
  if (ensemble && poly.length >= 2) {
    // Ensemble plots preserve the town packer's explicit 0->1 street edge.
    ang = Math.atan2(poly[1][1] - poly[0][1], poly[1][0] - poly[0][0]);
  } else {
    // Legacy and civic polygons retain the historical longest-edge heuristic.
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = dx * dx + dy * dy;
      if (len > bestLen) { bestLen = len; ang = Math.atan2(dy, dx); }
    }
  }
  const cos = Math.cos(-ang), sin = Math.sin(-ang);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [x, y] of poly) {
    const u = x * cos - y * sin;
    const v = x * sin + y * cos;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  // Inset legacy lots toward the rect center so neighboring buildings never
  // share a ground tile. Current lot receipts are already collision-resolved,
  // cell-aligned building envelopes; another fractional inset would sever the
  // exact party line and turn a 15 ft authored lot into a fabricated 10 ft box.
  const INSET_FRAC = 0.12;
  const midU = (minU + maxU) / 2, midV = (minV + maxV) / 2;
  const parcelInsets = ensemble?.kind === 'detached' && ensemble.parcelProfile
    ? detachedParcelInsets(ensemble.parcelProfile)
    : undefined;
  const negotiated = ensemble?.lotProfile !== undefined;
  // Shared sides remain on the exact lot boundary; exposed ends retain the
  // historical inset. This creates real party walls without overlapping area.
  const width = maxU - minU;
  const depth = maxV - minV;
  const iMinU = parcelInsets
    ? minU + width * parcelInsets.left
    : negotiated || ensemble?.partyWallLeft
      ? minU
      : minU + (midU - minU) * INSET_FRAC;
  const iMaxU = parcelInsets
    ? maxU - width * parcelInsets.right
    : negotiated || ensemble?.partyWallRight
      ? maxU
      : maxU - (maxU - midU) * INSET_FRAC;
  const iMinV = parcelInsets
    ? minV + depth * parcelInsets.front
    : negotiated
      ? minV
      : minV + (midV - minV) * INSET_FRAC;
  const iMaxV = parcelInsets
    ? maxV - depth * parcelInsets.rear
    : negotiated
      ? maxV
      : maxV - (maxV - midV) * INSET_FRAC;
  // Corners in rotated frame, back-rotated into world space.
  const back = (u: number, v: number): Pt => {
    const c = Math.cos(ang), s = Math.sin(ang);
    return [u * c - v * s, u * s + v * c];
  };
  return [back(iMinU, iMinV), back(iMaxU, iMinV), back(iMaxU, iMaxV), back(iMinU, iMaxV)];
}

/**
 * Wedge plots are block-clipped: the town packer cut their corner overshoot
 * away at the ward boundary, and the frontage-aligned bounding rect that
 * `orientedQuad` builds restores exactly that overshoot — seating the 3D
 * building back over the street corner and the neighbor ward's plot (which
 * broke the ground pad-leveling invariant: two buildings sharing a terrain
 * cell). Shrink the quad toward the authored polygon's centroid until it fits
 * inside. Called AFTER the min-side filter and id assignment so plot ids and
 * filtering stay byte-identical to the unclamped plan — ids are load-bearing
 * for businesses and interiors. Rect and L plots keep the historical bounding
 * behavior (an L's rect intentionally spans its notch, which lies outside the
 * polygon).
 */
function clampQuadInsidePolygon(quad: [Pt, Pt, Pt, Pt], poly: Pt[]): [Pt, Pt, Pt, Pt] {
  const TOL_FT = 1e-4;
  const inside = (pt: Pt): boolean =>
    pointInPolygon(pt, poly) || distToBoundary(pt, poly) <= TOL_FT;
  if (quad.every(inside)) return quad;

  // Work in the quad's own frame: origin q0, U along the frontage edge q0→q1,
  // V along the depth edge q0→q3. A wedge is convex (a convex clip of a rect),
  // so a rect fits inside it exactly when all 4 corners do. The clip is
  // typically a diagonal across one corner, so shrinking a single axis (or a
  // uniform centroid shrink) starves the plot down to a sliver; instead nibble
  // the offending corner inward on ALTERNATING axes, walking it along the cut
  // edge to a balanced (near max-area) inscribed rect.
  const [q0, q1, , q3] = quad;
  const uLen = Math.hypot(q1[0] - q0[0], q1[1] - q0[1]) || 1;
  const vLen = Math.hypot(q3[0] - q0[0], q3[1] - q0[1]) || 1;
  const ux = (q1[0] - q0[0]) / uLen, uy = (q1[1] - q0[1]) / uLen;
  const vx = (q3[0] - q0[0]) / vLen, vy = (q3[1] - q0[1]) / vLen;
  const at = (u: number, v: number): Pt => [
    q0[0] + ux * u + vx * v,
    q0[1] + uy * u + vy * v,
  ];
  const bounds = { u0: 0, u1: uLen, v0: 0, v1: vLen };
  const cornersOf = (b: typeof bounds): [Pt, Pt, Pt, Pt] => [
    at(b.u0, b.v0), at(b.u1, b.v0), at(b.u1, b.v1), at(b.u0, b.v1),
  ];
  // Corner index → which bounds form it.
  const cornerBounds: Array<['u0' | 'u1', 'v0' | 'v1']> = [
    ['u0', 'v0'], ['u1', 'v0'], ['u1', 'v1'], ['u0', 'v1'],
  ];
  const stepU = uLen / 64;
  const stepV = vLen / 64;
  let useU = true;
  for (let it = 0; it < 512; it++) {
    const corners = cornersOf(bounds);
    const bad = corners.findIndex((c) => !inside(c));
    if (bad < 0) break;
    const [uKey, vKey] = cornerBounds[bad];
    if (useU) {
      if (uKey === 'u0') bounds.u0 = Math.min(bounds.u0 + stepU, bounds.u1);
      else bounds.u1 = Math.max(bounds.u1 - stepU, bounds.u0);
    } else {
      if (vKey === 'v0') bounds.v0 = Math.min(bounds.v0 + stepV, bounds.v1);
      else bounds.v1 = Math.max(bounds.v1 - stepV, bounds.v0);
    }
    useU = !useU;
  }
  const clamped = cornersOf(bounds);
  if (clamped.every(inside)) return clamped;
  // Last resort (side shrinks could not contain the rect): uniform shrink
  // toward the polygon centroid, which always converges for a convex wedge.
  let cx = 0, cy = 0;
  for (const [x, y] of poly) { cx += x; cy += y; }
  cx /= poly.length || 1; cy /= poly.length || 1;
  const scaled = (s: number): [Pt, Pt, Pt, Pt] =>
    quad.map(([x, y]) => [cx + (x - cx) * s, cy + (y - cy) * s]) as [Pt, Pt, Pt, Pt];
  let lo = 0, hi = 1;
  for (let it = 0; it < 24; it++) {
    const mid = (lo + hi) / 2;
    if (scaled(mid).every(inside)) lo = mid; else hi = mid;
  }
  return scaled(lo);
}

/** Stable 0..1 hash from a polygon centroid (deterministic storey variety). */
function centroidHash01(poly: Pt[]): number {
  let cx = 0, cy = 0;
  for (const [x, y] of poly) { cx += x; cy += y; }
  cx /= poly.length || 1; cy /= poly.length || 1;
  let h = Math.imul((cx | 0) + 374761393, 668265263) ^ Math.imul((cy | 0) + 1, 2246822519);
  h = (h ^ (h >>> 13)) >>> 0;
  return h / 0xffffffff;
}

/** Storeys by role (taller civic/commercial), with deterministic ±1 for homes. */
export function storeysForRole(role: string, poly: Pt[], ensemble?: BuildingEnsemble): number {
  // Fresh household parcels already qualified this exact floor count. A new
  // centroid must not erase beds/stairs by rerolling a detached home's height.
  // Unknown receipts refuse; old instructions without one retain every branch.
  if(ensemble?.heightRecipe!==undefined){
    if(ensemble.heightRecipe!=='household-site-v1'||!Number.isInteger(ensemble.eaveStoreys)
      ||ensemble.eaveStoreys<1||ensemble.eaveStoreys>3
      ||((role==='temple'||role==='keep')&&ensemble.eaveStoreys!==3))
      throw Error('Unsupported or invalid household-site height recipe.');
    return ensemble.eaveStoreys;
  }
  if (role === 'temple' || role === 'keep') return 3;
  // Rows and arcades share one eave target. Courtyard workshops also keep a
  // common low wall line; detached buildings retain individual variation.
  if (ensemble && ensemble.kind !== 'detached') return ensemble.eaveStoreys;
  if (role === 'market' || role === 'workshop' || role === 'civic') return 2;
  return centroidHash01(poly) < 0.4 ? 2 : 1; // houses: a minority are two-storey
}

/**
 * Per-plot architecture-style stamps ({ wallColorHex, roofColorHex, roofForm }).
 *
 * The burg id chooses a settlement recipe, the spatial ward district chooses
 * the construction dialect, wealth narrows finishes, and the stable engine plot
 * key chooses a bounded building exception. These identities survive the
 * normalized-to-region transform and adapter filtering.
 */
function styleStamp(
  family: StyleFamily,
  burgId: number,
  districtKey: string,
  districtLabel: string,
  buildingKey: string,
  wealth: 'poor' | 'common' | 'wealthy',
  ageBand: BuildingAgeBand,
  ensemble?: BuildingEnsemble,
  climate?: ClimateClass,
  buildingType?: BuildingType,
): {
  wallColorHex: string;
  roofColorHex: string;
  roofForm: RoofForm;
  architecture: NonNullable<ArtifactTownPlan['plots'][number]['architecture']>;
} {
  const variant = resolveArchitectureVariant(
    family,
    climate ?? 'temperate',
    wealth,
    {
      settlementKey: `burg:${burgId}`,
      districtKey,
      buildingKey,
    },
    ensemble,
    buildingType,
  );
  return {
    wallColorHex: variant.wallColor,
    roofColorHex: variant.roofColor,
    roofForm: variant.roofForm,
    architecture: {
      districtKey,
      districtLabel,
      buildingKey,
      wealth,
      ageBand,
      districtSignature: variant.districtSignature,
      buildingVariant: variant.buildingVariant,
      pitchScale: variant.pitchScale,
      eaveOffsetFt: variant.eaveOffsetFt,
      facadePattern: variant.facadePattern,
      construction: variant.construction,
    },
  };
}

/**
 * Convert an engine TownPlan (any coord frame) into the artifact plan + walls.
 * Coordinates pass through unchanged — convert the frame BEFORE calling this
 * (see `transformTownPlanToFeet`).
 *
 * When `family` is given, each plot is stamped with deterministic architecture
 * style fields. Styling NEVER changes plot ids/filters/footprints — the plot-ID
 * identity between the 3D renderer and business registration is load-bearing.
 */
export function toArtifactPlan(
  plan: EngineTownPlan,
  burgId: number,
  family?: StyleFamily,
  climate?: ClimateClass,
  options: TownPlanAdaptOptions = {},
): AdaptedTownPlan {
  const plots: ArtifactTownPlan['plots'] = [];
  const propParcels: NonNullable<AdaptedTownPlan['propParcels']> = [];
  let id = 0;

  for (const ward of plan.wards) {
    const wealth = ward.wealth ?? 'common';
    // Generated plans carry spatial districts. Legacy/synthetic plans retain
    // the previous wealth key so old fixtures keep deterministic style output.
    const districtKey = ward.architectureDistrict?.key ?? `wealth:${wealth}`;
    const districtLabel = ward.architectureDistrict?.label ?? `${wealth} quarter`;
    for (const pl of ward.plots) {
      if (pl.householdLayoutRecipe !== undefined && pl.householdLayoutRecipe !== 'household-demand-v1' && pl.householdLayoutRecipe !== 'household-demand-v2')
        throw Error('The fresh plot uses an unsupported household recipe.');
      // This explicit fitted recipe already owns its exact entrance edge.
      // Bounding-box reordering would turn a clockwise home's back into its
      // front. Preserve the authored quad; legacy adaptation stays unchanged.
      const exactHousehold = pl.householdLayoutRecipe === 'household-demand-v1' || pl.householdLayoutRecipe === 'household-demand-v2';
      if (exactHousehold && (!pl.polygon.every(p => p.length === 2 && p.every(Number.isFinite))
        || !isRect(pl.polygon, 1e-6))) throw Error('The prepared household footprint is not rectangular.');
      let quad = exactHousehold ? pl.polygon.map(([x,y]) => [x,y] as Pt) as [Pt,Pt,Pt,Pt]
        : orientedQuad(pl.polygon, pl.ensemble);
      const [w, d] = quadSides(quad);
      if (Math.min(w, d) < MIN_PLOT_SIDE_FT) continue; // sub-tile sliver — skip
      // Keep wedge footprints inside their authored polygon. Runs after the
      // sliver filter so plot ids stay identical to the unclamped plan.
      if (pl.shape === 'wedge') quad = clampQuadInsidePolygon(quad, pl.polygon);
      const role = roleForPlot(pl, ward.civic);
      // Capture the id once so style identity and the durable artifact record
      // refer to the exact same building. The increment order is unchanged.
      const plotId = id++;
      if (options.retainPropParcels) propParcels.push({plotId, polygon: pl.polygon.map(([x,y])=>[x,y])});
      const buildingKey = pl.architectureKey ?? `plot:${plotId}`;
      const buildingType = pl.buildingType ?? buildingTypeForRole(role);
      plots.push({
        id: plotId,
        footprint: quad,
        role,
        storeys: storeysForRole(role, pl.polygon, pl.ensemble),
        ...(pl.ensemble ? { ensemble: { ...pl.ensemble } } : {}),
        ...(pl.householdLayoutRecipe ? {householdLayoutRecipe:pl.householdLayoutRecipe} : {}),
        // Preserve the current program with the authored plot. The ordinary
        // input reader validates its identity; adaptation grants no adoption.
        ...(pl.currentHouseholdProgram !== undefined ? {currentHouseholdProgram:structuredClone(pl.currentHouseholdProgram)} : {}),
        ...(family
          ? styleStamp(
              family,
              burgId,
              districtKey,
              districtLabel,
              buildingKey,
              wealth,
              resolveBuildingAgeBand({
                polygon: pl.polygon,
                townCore: plan.core,
                settlementKey: `burg:${burgId}`,
                buildingKey,
              }),
              pl.ensemble,
              climate,
              buildingType,
            )
          : {}),
        // Carry the population-pass classification through to the 3D bake so it
        // can rebuild the founding household brief (BGv2 Task 11). Only when the
        // population pass tagged this plot (buildingType set) — unpopulated towns
        // omit `pop` and generate briefless, byte-identical to before.
        ...(pl.buildingType
          ? {
              pop: {
                buildingType: pl.buildingType,
                residential: pl.residential,
                occupants: pl.occupants,
                homeId: pl.homeId,
                district: pl.district,
                workplaceId: pl.workplaceId,
                workRole: pl.workRole,
                proprietorHomeId: pl.proprietorHomeId,
              },
            }
          : {}),
      });
    }
  }

  // Civic structures (keep/temple/citadel) become their own labelled plots so
  // the 3D town shows its landmarks; open spaces (plaza) render no box.
  for (const c of plan.civic) {
    const role = roleForCivic(c.kind);
    if (!role) continue;
    const civicWard = plan.wards[c.wardIndex];
    const wealth = civicWard?.wealth ?? 'common';
    const districtKey = civicWard?.architectureDistrict?.key ?? `wealth:${wealth}`;
    const districtLabel = civicWard?.architectureDistrict?.label ?? `${wealth} quarter`;
    const plotId = id++;
    const buildingType = buildingTypeForRole(role);
    if (options.retainPropParcels) propParcels.push({plotId, polygon: c.polygon.map(([x,y])=>[x,y])});
    plots.push({
      id: plotId,
      footprint: orientedQuad(c.polygon),
      role,
      storeys: storeysForRole(role, c.polygon),
      ...(family
        ? styleStamp(
            family,
            burgId,
            districtKey,
            districtLabel,
            `civic:${c.kind}:${c.wardIndex}`,
            wealth,
            resolveBuildingAgeBand({
              polygon: c.polygon,
              townCore: plan.core,
              settlementKey: `burg:${burgId}`,
              buildingKey: `civic:${c.kind}:${c.wardIndex}`,
            }),
            undefined,
            climate,
            buildingType,
          )
        : {}),
    });
  }

  // The walkable network, straight off the plan. `plan` is already in FEET here
  // (canonicalTown transforms before adapting), so each street's `width` IS its
  // widthFt — the gap its ward blocks were inset to leave. Taking the tier's
  // nominal widthFt instead would re-introduce the drift this slice removed: a
  // ribbon painted wider than the ground the generator actually cleared for it.
  const streets: ArtifactTownPlan['streets'] = plan.streetNetwork
    .filter((s) => s.centerline.length >= 2)
    .map((s, i) => ({
      id: i,
      // Re-densify in FEET: the engine spaced nodes relative to its own span, so
      // a large town's streets arrive with long spans that would plank over the
      // terrain the ground bake drapes them on.
      centerline: subdividePolyline(s.centerline).map(([x, y]) => [x, y] as [number, number]),
      widthFt: s.width,
      colorHex: STREET_TIERS[s.tier].colorHex,
    }));

  // Explicit prototype bridge: append admitted farm plots/tracks without
  // renumbering urban identities. Keep source/declined needs beside artifacts
  // so physical consumers can reserve yards and routes before adoption.
  const rural=options.includeRuralHomesteads
    ? buildRuralHomesteadArtifacts(plan,plots.map(p=>p.id),streets.map(s=>s.id)) : undefined;
  if(rural){
    for(const plot of rural.plots){
      const site=rural.sources.homesteads.sites.find(s=>s.plotId===plot.id)!;
      plots.push({...plot,...(family?styleStamp(family,burgId,'rural:'+site.yardSource.id,'Farm households',
        'farm:'+site.farmId,'common',resolveBuildingAgeBand({polygon:site.house,townCore:plan.core,
          settlementKey:'burg:'+burgId,buildingKey:'farm:'+site.farmId}),undefined,climate,'farmstead'):{})});
      if(options.retainPropParcels)propParcels.push({plotId:plot.id,polygon:site.yard.map(([x,y])=>[x,y])});
    }
    streets.push(...rural.streets.map(street=>({...street,colorHex:STREET_TIERS.lane.colorHex,
      centerline:subdividePolyline(street.centerline)})));
  }

  // THE MARKET HALL AND THE WEIGH HOUSE (GG-586) are civic buildings on the
  // market square, so the 3D town raises them the way it raises a temple or
  // a keep. They come last, after every urban and rural plot, so no plot id
  // that a save or a business already holds can move.
  for (const g of plan.civicGrounds ?? []) {
    if (g.setPiece !== 'market') continue;
    const ward = plan.wards[g.wardIndex];
    const wealth = ward?.wealth ?? 'common';
    const districtKey = ward?.architectureDistrict?.key ?? `wealth:${wealth}`;
    const districtLabel = ward?.architectureDistrict?.label ?? `${wealth} quarter`;
    g.features.forEach((f, fi) => {
      if (f.kind !== 'market-hall' && f.kind !== 'weigh-house') return;
      const plotId = id++;
      const buildingKey = `civic:${f.kind}:${g.wardIndex}:${fi}`;
      if (options.retainPropParcels) propParcels.push({plotId, polygon: f.polygon.map(([x,y])=>[x,y])});
      plots.push({
        id: plotId,
        footprint: orientedQuad(f.polygon),
        role: 'civic',
        // A market hall is a hall over an open floor (two storeys); a weigh
        // house is one room with its beam.
        storeys: f.kind === 'market-hall' ? 2 : 1,
        ...(family
          ? styleStamp(
              family,
              burgId,
              districtKey,
              districtLabel,
              buildingKey,
              wealth,
              resolveBuildingAgeBand({ polygon: f.polygon, townCore: plan.core, settlementKey: `burg:${burgId}`, buildingKey }),
              undefined,
              climate,
              buildingTypeForRole('civic'),
            )
          : {}),
      });
    });
  }

  // Shared courts are open-space receipts, not fake building plots. Carry them
  // beside plots so prop placement can dress their exact transformed center
  // without changing plot ids or introducing collision geometry.
  const courtyards: NonNullable<ArtifactTownPlan['courtyards']> = plan.courtyards.map((court) => ({
    id: court.id,
    blockKey: court.blockKey,
    center: [court.center[0], court.center[1]],
    radiusFt: court.radius,
    districtKey: court.districtKey,
    wealth: court.wealth,
    amenity: court.amenity,
    courtyardSignature: court.courtyardSignature,
  }));

  // GG-569: the civic grounds ride beside the courts (feet, already in the
  // caller's frame). Only plans that carry them gain the field.
  const civicGrounds: NonNullable<ArtifactTownPlan['civicGrounds']> = (plan.civicGrounds ?? []).map((g) => ({
    wardIndex: g.wardIndex,
    civicKind: g.civicKind,
    setPiece: g.setPiece,
    grounds: g.grounds.map(([x, y]) => [x, y] as [number, number]),
    forecourt: g.forecourt.map(([x, y]) => [x, y] as [number, number]),
    features: g.features.map((f) => ({ kind: f.kind, polygon: f.polygon.map(([x, y]) => [x, y] as [number, number]) })),
  }));
  // A cloister's garth is a garden: the town's own planting covers it.
  const garths = (plan.civicGrounds ?? []).flatMap((g) => g.features.filter((f) => f.kind === 'garth'))
    .map((f) => ({ polygon: f.polygon, kind: 'garden' as const }));

  return {
    plan: { burgId, streets, courtyards, plots, ...(civicGrounds.length ? { civicGrounds } : {}), ...(rural?{ruralSources:rural.sources}:{}) },
    ...(options.retainPropParcels ? {propParcels} : {}),
    walls: {
      ...(plan.walls.runPolicy ? {runPolicy: plan.walls.runPolicy} : {}),
      ring: plan.walls.ring,
      gatehouses: plan.walls.gatehouses,
      waterGates: plan.walls.waterGates ?? [],
    },
    // Passed straight through: these polygons are already in the caller's frame
    // because canonicalTown transforms the whole engine plan before adapting it.
    openLand: [...(plan.openLand ?? []).map((o) => ({ polygon: o.polygon, kind: o.kind })), ...garths],
  };
}
