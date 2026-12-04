// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 01:09:30
 * Dependents: components/DesignPreview/steps/PreviewTown3D.tsx, components/MapPane.tsx, devtools/buildingIdentityLab/BuildingIdentityLab.tsx
 * Imports: 19 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { polygonBounds, pointInPolygon, type Pt } from '../../systems/worldforge/submap/submapEngine';
import type { TownPlan, CivicKind, BuildingPlot } from '../../systems/worldforge/town/townEngine';
import { generateHousehold } from '../../systems/worldforge/town/household';
import { BUILDING_FILL, BUILDING_LABEL } from '../../systems/worldforge/town/buildingStyle';
import {
  resolveArchitectureVariant,
  type ArchitectureVariant,
  type ClimateClass,
  type StyleFamily,
} from '../../systems/worldforge/town/architectureStyle';
import {
  resolveBuildingMotifs,
  type BuildingMotifResolution,
} from '../../systems/worldforge/town/buildingMotifs';
import { fnv1a, type SeedPath } from '../../systems/worldforge/seedPath';
import { buildingTypeForRole } from '../../systems/worldforge/interior/generateInterior';
import { roleForPlot, toArtifactPlan } from '../../systems/worldforge/town/townPlanAdapter';
import { resolveBuildingAgeBand } from '../../systems/worldforge/town/buildingAge';
import { resolveBuildingWeathering } from '../../systems/worldforge/town/buildingWeathering';
import type {
  CourtyardAmenity,
  TownCourtyardSpace,
} from '../../systems/worldforge/town/courtyardSpaces';
import type {
  BuildingConstruction,
  BuildingAgeBand,
  BuildingEnsemble,
  BuildingWeathering,
  BuildingMotif,
  FacadePattern,
  WallPatina,
} from '../../systems/worldforge/interior/blueprintTypes';
import {
  STREET_TIER_SPECS,
  streetRibbonLayers,
  type StreetTierName,
} from '../../systems/worldforge/town/streetRibbons';
import type { TownStreet } from '../../systems/worldforge/town/townStreetNetwork';
import type { CivicGroundsFeature, CivicSetPiece } from '../../systems/worldforge/town/civicGrounds';
import type { VillageIntegrationProfile } from '../../data/villagePersonalityProfiles';
import { useTownLayers, TOWN_LAYER_DEFS } from './useDrillLayers';
import DrillLayerPanel from './DrillLayerPanel';

export interface TownPlanViewProps {
  /** Current party feet in this canonical town frame; no inferred marker in previews. */
  partyPosition?: Pt | null;
  plan: TownPlan;
  width?: number;
  height?: number;
  /** Town seed-path — enables naming the household living in a hovered home. */
  seedPath?: SeedPath;
  /** Per-save scope for the town layer toggles (pass the world seed). */
  prefsScope?: string | number;
  /**
   * Regional architecture family from the burg's FMG culture type. When set,
   * building fills, facade patterns, roof outlines, and role-motif evidence use
   * the same layered resolver as the production 3D building bridge.
   */
  styleFamily?: StyleFamily;
  /** Exact production settlement key (`burg:<id>`) for 2D/3D style parity. */
  settlementKey?: string;
  /** Atlas climate used by the same patina resolver as generated 3D buildings. */
  climate?: ClimateClass;
  /** Callback fired when a building plot is clicked. */
  onSelectPlot?: (plotId: number) => void;
  /** Currently selected building plot ID (stamped with a visual highlight). */
  selectedPlotId?: number;
  /** Existing source name for the selected footprint; inspection grants no visit. */
  selectedPlotLabel?: string;
  /** Authoritative artifact plan, containing exact plot IDs and oriented quads. */
  artifactPlan?: import('../../systems/worldforge/artifacts').TownPlan;
  /**
   * Inherited water polylines in the SAME frame as the plan (the polylines fed
   * to `generateTownPlan`). Drawn as a river channel so the docks, bridges, and
   * water-gates the generator seats against them are visibly IN water.
   */
  water?: Pt[][];
  /**
   * Shoreline segments, drawn as a COAST rather than a river.
   *
   * Kept separate because they are not the same thing: a river is a channel with
   * two banks, a coast is the edge of open sea. Drawing a coast with the river's
   * fat round-capped ribbon produced the stub that appeared to jut out of Kalg's
   * east side — a 285-unit straight segment rendered as a 60-unit-wide river
   * ending in a rounded cap.
   */
  coast?: Pt[][];
  /**
   * River width in plan units. Without it the ribbon falls back to a fraction of
   * the TOWN, so a brook and a great river drew identically.
   */
  riverWidth?: number;
  /**
   * The settlement's authored FLAVOR — tagline, cultural signature and encounter
   * hooks — resolved by `getCanonicalTownPersonality` from the same (atlas,
   * worldSeed, burgId) that produced `plan`. Rendered as a caption over the map
   * so the reader gets what the place FEELS like beside what it looks like.
   * Absent for previews and fixtures that have no burg behind them.
   */
  personality?: VillageIntegrationProfile;
}

const CIVIC_COLOR: Record<CivicKind, string> = {
  plaza: '#c9b88a', temple: '#8a9bc4', keep: '#7a4b4b', citadel: '#5a2f2f', dock: '#3f6f8f', bridge: '#caa86a',
};

const CIVIC_LABEL: Record<CivicKind, string> = {
  plaza: 'Market Plaza', temple: 'Temple', keep: 'Keep', citadel: 'Citadel', dock: 'Docks', bridge: 'Bridge',
};

// Outskirts land-use fills: farmland (tilled, furrow-hatched) hugs the town,
// pasture (grassland) beyond, scrub/barren at the rim.
const OUTSKIRT_FILL: Record<'farm' | 'pasture' | 'scrub', string> = {
  farm: 'url(#town-farm)', pasture: '#7c9a57', scrub: '#9b9576',
};

// Intramural open land: the ground inside the walls the wards never built on.
// Same visual language as the outskirts (land-use fills, hatched where the use
// has a texture) but keyed WARMER and lighter, so a garden inside the walls
// reads as town ground rather than a piece of countryside that leaked in.
const OPEN_LAND_FILL: Record<'yard' | 'garden' | 'orchard' | 'paddock' | 'ruin', string> = {
  yard: 'url(#town-yard)',
  garden: 'url(#town-garden)',
  orchard: 'url(#town-orchard)',
  paddock: '#a6b183',
  ruin: 'url(#town-ruin)',
};
const OPEN_LAND_STROKE: Record<'yard' | 'garden' | 'orchard' | 'paddock' | 'ruin', string> = {
  yard: '#8e7c54', garden: '#77894f', orchard: '#5f7440', paddock: '#849060', ruin: '#857960',
};

// Civic grounds (GG-566): the land round a temple, keep or citadel. The fill
// says what the grounds hold, so a churchyard, a sacred grove and a bailey
// read apart at a glance; the features draw on top of it.
const GROUNDS_FILL: Record<CivicSetPiece, string> = {
  churchyard: '#b9c79a', grove: '#93ad73', pool: '#c3d0a4', cloister: '#cdd3b0',
  bailey: '#c8bd98', 'hall-yard': '#d6caa6', grounds: '#c5cfa5',
  // The market square keeps the plaza's own tan (GG-586).
  market: '#c9b88a',
};
const FEATURE_FILL: Record<CivicGroundsFeature['kind'], string> = {
  grave: '#8f8a7e', tree: '#4f6f37', pool: '#5d8fb3', 'cloister-walk': '#a99a78', garth: '#9fbb7c',
  'curtain-wall': 'none', gatehouse: '#5a4a2a', yard: '#ddd0ac',
  // The market square (GG-586): stalls in canvas tones, stone and water for
  // the centerpiece, roof browns for the hall and the weigh house.
  stall: '#b8733a', well: '#4f86b0', 'market-cross': '#7d7466', fountain: '#5fa0cf',
  'market-hall': '#6b4b2f', 'weigh-house': '#7a5c34', pillory: '#3a2a1a',
};
/** Market pieces draw with a thin dark edge, so each stall reads on its own. */
const MARKET_FEATURE = new Set<CivicGroundsFeature['kind']>(['stall', 'well', 'market-cross', 'fountain', 'market-hall', 'weigh-house', 'pillory']);

const poly = (pts: Pt[]): string => 'M' + pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L') + 'Z';
const open = (pts: Pt[]): string => 'M' + pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L');

/** A strip field's furrow direction in degrees, rounded to 15° (one pattern per step). */
const furrowDeg = (angle: number): number => ((Math.round((angle * 180) / Math.PI / 15) * 15) % 180 + 180) % 180;

const centroidOf = (pts: Pt[]): Pt => {
  let x = 0, y = 0;
  for (const [px, py] of pts) { x += px; y += py; }
  return [x / pts.length, y / pts.length];
};

/** Shoelace area (absolute) of a polygon in its own coordinate frame. */
const areaOf = (pts: Pt[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
};

/** Stable hash of a point (rounded) — deterministic building flavour across renders. */
const hashPt = (x: number, y: number): number => {
  let h = 2166136261 >>> 0;
  const s = `${Math.round(x)},${Math.round(y)}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
};

// Architectural building types by position — town-map categories, not wired to
// specific NPCs/businesses. Central street-fronts read as commercial/civic,
// outer fronts residential, ward interiors as utility/outbuildings.
// (Fallback only — used when a plan carries no population/buildingType data.)
const TYPES_CENTRAL = ['Inn', 'Tavern', 'Trade Hall', 'Merchant Shop', 'Guild House', 'Townhouse'];
const TYPES_OUTER = ['Townhouse', 'Cottage', 'Workshop', 'Smithy', 'Bakehouse', 'Longhouse'];
const TYPES_INTERIOR = ['Cottage', 'Storehouse', 'Stable', 'Workshop', 'Granary'];

// Building-type colours + labels live in the shared `buildingStyle` module so the
// 2D map and the 3D town agree (see BUILDING_FILL / BUILDING_LABEL imports).

// Ward social-class label for the inspector.
const DISTRICT_LABEL: Record<'wealthy' | 'common' | 'poor', string> = {
  wealthy: 'Wealthy quarter', common: 'Common ward', poor: 'Poor district',
};

/** Plain-language construction age shown as a factual inspector field. */
const BUILDING_AGE_LABEL: Readonly<Record<BuildingAgeBand, string>> = {
  new: 'New construction',
  aged: 'Established building',
  old: 'Old building',
  ancient: 'Ancient core building',
};

/** Older outlines gain a subtle broken rhythm without replacing roof color. */
const BUILDING_AGE_DASH: Readonly<Partial<Record<BuildingAgeBand, string>>> = {
  old: '4 1.5',
  ancient: '2 1',
};

/** Plain-language names for district exposure shown by the inspector. */
const WALL_PATINA_LABEL: Readonly<Record<WallPatina, string>> = {
  none: 'clean finish',
  'rain-streaks': 'rain streaks',
  'salt-bloom': 'salt bloom',
  lichen: 'lichen growth',
  'dust-veil': 'windblown dust',
  'soot-wash': 'soot wash',
};

/** Map-scale tint for the patina overlay inside a construction pattern. */
const WALL_PATINA_COLOR: Readonly<Record<WallPatina, string>> = {
  none: 'transparent',
  'rain-streaks': '#59615b',
  'salt-bloom': '#d0d0c3',
  lichen: '#66784e',
  'dust-veil': '#a8875e',
  'soot-wash': '#45433f',
};

const FACADE_LABEL: Record<FacadePattern, string> = {
  plain: 'Plain',
  'belt-course': 'Belt-course',
  'vertical-bays': 'Vertical-bay',
  'half-timber': 'Half-timber',
  'log-bands': 'Log-band',
};

/** Plain-language material names shared by populated and fallback inspectors. */
const WALL_MATERIAL_LABEL: Record<BuildingConstruction['wallMaterial'], string> = {
  'rubble-stone': 'Rubble stone',
  'dressed-stone': 'Dressed stone',
  'limewashed-stone': 'Limewashed stone',
  weatherboard: 'Weatherboard',
  'tarred-board': 'Tarred boards',
  'timber-plaster': 'Timber and plaster',
  'brick-infill': 'Brick infill',
  'brick-masonry': 'Brick masonry',
  'round-log': 'Round logs',
  'hewn-log': 'Hewn logs',
  'wattle-daub': 'Wattle and daub',
};

const ROOF_COVERING_LABEL: Record<BuildingConstruction['roofCovering'], string> = {
  slate: 'slate',
  'stone-slab': 'stone slabs',
  'wood-shingle': 'wood shingles',
  'reed-thatch': 'reed thatch',
  'clay-tile': 'clay tiles',
  sod: 'sod',
};

const FOUNDATION_LABEL: Record<BuildingConstruction['foundation'], string> = {
  fieldstone: 'fieldstone base',
  'battered-stone': 'battered stone base',
  'brick-plinth': 'brick plinth',
  'stone-piers': 'stone piers',
  'timber-piles': 'timber piles',
};

const GLAZING_LABEL: Record<BuildingConstruction['glazing'], string> = {
  'open-lattice': 'open lattice windows',
  'oiled-lattice': 'oiled lattice windows',
  'leaded-casement': 'leaded casements',
  'clear-casement': 'clear casements',
};

const SHUTTER_LABEL: Record<BuildingConstruction['shutters'], string> = {
  none: 'no shutters',
  'board-and-batten': 'board shutters',
  louvered: 'louvered shutters',
  paneled: 'paneled shutters',
};

const ENSEMBLE_LABEL: Record<BuildingEnsemble['kind'], string> = {
  detached: 'Detached lot',
  row: 'Street row',
  courtyard: 'Courtyard block',
  'market-arcade': 'Market arcade',
};

/** Plain-language shared-space uses shown by the map inspector. */
const COURTYARD_LABEL: Record<CourtyardAmenity, string> = {
  well: 'Well court',
  'wash-yard': 'Wash yard',
  'work-yard': 'Work yard',
  garden: 'Garden court',
};

/** Shared court ground tint by use; architecture remains on surrounding roofs. */
const COURTYARD_FILL: Record<CourtyardAmenity, string> = {
  well: '#d4c8a8',
  'wash-yard': '#b9c8bf',
  'work-yard': '#c3ad83',
  garden: '#91a873',
};

/** Polygonal circle used only for hover highlighting in the existing path API. */
function courtyardCircle(court: TownCourtyardSpace, steps = 20): Pt[] {
  return Array.from({ length: steps }, (_, index) => {
    const angle = index / steps * Math.PI * 2;
    return [
      court.center[0] + Math.cos(angle) * court.radius,
      court.center[1] + Math.sin(angle) * court.radius,
    ];
  });
}

/**
 * Map-scale symbol for the same amenity later dressed with production props.
 * Geometry is deliberately compact so the surrounding court-facing buildings
 * remain the dominant visual evidence.
 */
const CourtyardGlyph: React.FC<{ court: TownCourtyardSpace }> = ({ court }) => {
  const [cx, cy] = court.center;
  const unit = Math.max(1.4, court.radius * 0.18);
  return (
    <g
      data-testid="town-courtyard"
      data-courtyard-id={court.id}
      data-courtyard-block-key={court.blockKey}
      data-courtyard-district-key={court.districtKey}
      data-courtyard-wealth={court.wealth}
      data-courtyard-amenity={court.amenity}
      data-courtyard-signature={court.courtyardSignature}
    >
      <circle cx={cx} cy={cy} r={court.radius} fill={COURTYARD_FILL[court.amenity]}
        stroke="#75674d" strokeWidth={0.55} strokeDasharray="2 1" vectorEffect="non-scaling-stroke" />
      {court.amenity === 'well' && (
        <g fill="none" stroke="#4d6070" strokeWidth={0.8} vectorEffect="non-scaling-stroke">
          <circle cx={cx} cy={cy} r={unit} />
          <circle cx={cx} cy={cy} r={unit * 0.55} />
        </g>
      )}
      {court.amenity === 'wash-yard' && (
        <rect x={cx - unit * 1.45} y={cy - unit * 0.55} width={unit * 2.9} height={unit * 1.1}
          fill="#668b91" stroke="#415c62" strokeWidth={0.65} vectorEffect="non-scaling-stroke" />
      )}
      {court.amenity === 'work-yard' && (
        <g fill="#8a6842" stroke="#57422e" strokeWidth={0.55} vectorEffect="non-scaling-stroke">
          <rect x={cx - unit * 1.2} y={cy - unit * 0.8} width={unit} height={unit} />
          <rect x={cx + unit * 0.2} y={cy - unit * 0.2} width={unit} height={unit} />
        </g>
      )}
      {court.amenity === 'garden' && (
        <g fill="#547849" stroke="#3f5c38" strokeWidth={0.45} vectorEffect="non-scaling-stroke">
          {[0, 1, 2, 3].map((index) => {
            const angle = index * Math.PI / 2;
            return <circle key={index} cx={cx + Math.cos(angle) * unit * 1.5}
              cy={cy + Math.sin(angle) * unit * 1.5} r={unit * 0.55} />;
          })}
        </g>
      )}
    </g>
  );
};

/** One compact inspector line exposes the town-side massing instruction. */
function ensembleInspectorLine(ensemble: BuildingEnsemble): string {
  const sharedSides = [
    ensemble.partyWallLeft ? 'left' : '',
    ensemble.partyWallRight ? 'right' : '',
  ].filter(Boolean);
  const partyWalls = sharedSides.length > 0
    ? ` · party wall${sharedSides.length > 1 ? 's' : ''} ${sharedSides.join(' + ')}`
    : '';
  const roofRhythm = ensemble.kind === 'row' || ensemble.kind === 'market-arcade'
    ? ' · shared roof rhythm'
    : '';
  return `Block · ${ENSEMBLE_LABEL[ensemble.kind]} · ${ensemble.eaveStoreys}-storey eave${roofRhythm}${partyWalls}`;
}

/** Plain-language names for the visible role cues shown by the inspector. */
const MOTIF_LABEL: Record<BuildingMotif, string> = {
  'front-canopy': 'front canopy',
  'shop-awning': 'shop awning',
  'display-bay': 'display bay',
  'bay-window': 'bay window',
  'jettied-bay': 'jettied bay',
  'hanging-sign': 'hanging sign',
  'vent-stack': 'vent stack',
  'loading-hoist': 'loading hoist',
  'side-shed': 'side shed',
  'covered-gallery': 'covered gallery',
  'entry-portico': 'entry portico',
  'bell-cote': 'bell-cote',
  'roof-finials': 'roof finials',
  battlements: 'battlements',
  'corner-turrets': 'corner turrets',
  buttresses: 'buttresses',
  'log-porch': 'log porch',
};

/** Resolved map dress for one engine plot, keyed from production identity. */
interface TownPlotArchitectureStyle extends ArchitectureVariant, BuildingMotifResolution {
  districtKey: string;
  districtLabel: string;
  buildingKey: string;
  ageBand: BuildingAgeBand;
  weathering: BuildingWeathering;
  ensemble?: BuildingEnsemble;
  trimColor: string;
  patternId: string;
}

/** Reuse SVG pattern definitions whenever wall, trim, and grammar agree. */
function architecturePatternId(
  wallColor: string,
  trimColor: string,
  facadePattern: FacadePattern,
  construction: BuildingConstruction,
  weathering: BuildingWeathering,
  ensemble: BuildingEnsemble | undefined,
): string {
  return `town-architecture-${fnv1a(
    `${wallColor}|${trimColor}|${facadePattern}|${construction.kitId}|` +
    `${weathering.weatheringSignature}|${weathering.intensity}|` +
    `${ensemble?.kind ?? 'none'}|${ensemble?.eaveStoreys ?? 0}`,
  ).toString(36)}`;
}

/**
 * Small map-scale material pattern for one facade grammar.
 *
 * The 2D town cannot show literal wall beams at building scale, but repeating
 * the same horizontal/vertical rhythm makes district dialects readable without
 * inventing a second style system.
 */
const ArchitecturePattern: React.FC<{ style: TownPlotArchitectureStyle }> = ({ style }) => (
  <pattern
    id={style.patternId}
    width={6}
    height={6}
    patternUnits="userSpaceOnUse"
  >
    <rect width={6} height={6} fill={style.wallColor} />
    {/* Construction rhythm sits under the facade grammar. Even a plain facade
        reveals whether its walls are stone, boards, brick, logs, or daub. */}
    <g stroke={style.trimColor} strokeWidth={0.42} opacity={0.5}>
      {(style.construction.wallMaterial === 'rubble-stone' ||
        style.construction.wallMaterial === 'limewashed-stone') && (
        <path d="M0 2H6M0 4.5H6M1.5 0V2M4.5 2V4.5M2.5 4.5V6" />
      )}
      {style.construction.wallMaterial === 'dressed-stone' && (
        <path d="M0 2H6M0 4H6M2 0V2M4 2V4M2 4V6" />
      )}
      {(style.construction.wallMaterial === 'weatherboard' ||
        style.construction.wallMaterial === 'tarred-board') && (
        <path d="M0 1.5H6M0 3H6M0 4.5H6" />
      )}
      {style.construction.wallMaterial === 'brick-infill' && (
        <path d="M0 1.5H6M0 3H6M0 4.5H6M1.5 0V1.5M4.5 1.5V3M1.5 3V4.5M4.5 4.5V6" />
      )}
      {(style.construction.wallMaterial === 'round-log' ||
        style.construction.wallMaterial === 'hewn-log') && (
        <path d="M0 1H6M0 2.5H6M0 4H6M0 5.5H6" />
      )}
      {(style.construction.wallMaterial === 'timber-plaster' ||
        style.construction.wallMaterial === 'wattle-daub') && (
        <path d="M0 0L6 6M6 0L0 6" />
      )}
    </g>
    <g stroke={style.trimColor} strokeWidth={0.7} opacity={0.72}>
      {style.facadePattern === 'belt-course' && <path d="M0 4.5H6" />}
      {style.facadePattern === 'vertical-bays' && <path d="M2 0V6M5 0V6" />}
      {style.facadePattern === 'half-timber' && <path d="M0 0L6 6M6 0L0 6M0 3H6" />}
      {style.facadePattern === 'log-bands' && <path d="M0 1.5H6M0 3H6M0 4.5H6" />}
    </g>
    {/* Age adds a translucent exposure trace without replacing the district's
        material color or facade grammar. New buildings have intensity zero. */}
    {style.weathering.intensity > 0 && (
      <g
        stroke={WALL_PATINA_COLOR[style.weathering.wallPatina]}
        fill={WALL_PATINA_COLOR[style.weathering.wallPatina]}
        opacity={0.08 + style.weathering.intensity * 0.07}
      >
        {style.weathering.wallPatina === 'rain-streaks' && (
          <path d="M1 0V4M3.5 1V6M5 0V3" strokeWidth={0.65} />
        )}
        {(style.weathering.wallPatina === 'salt-bloom' ||
          style.weathering.wallPatina === 'dust-veil') && (
          <path d="M0 4.5H6V6H0Z" strokeWidth={0} />
        )}
        {style.weathering.wallPatina === 'lichen' && (
          <path d="M0.5 5A0.8 0.8 0 0 1 2.1 5M3 4.8A1 1 0 0 1 5 4.8" strokeWidth={1.1} />
        )}
        {style.weathering.wallPatina === 'soot-wash' && (
          <path d="M4.2 0H6V3.5H5Z" strokeWidth={0} />
        )}
      </g>
    )}
    {/* Block grammar remains distinct from facade/material grammar: rows share
        an eave trace, while plaza-facing arcades receive a warmer canopy band. */}
    {(style.ensemble?.kind === 'row' || style.ensemble?.kind === 'market-arcade') && (
      <path
        d="M0 0.7H6"
        stroke={style.ensemble.kind === 'market-arcade' ? '#d2a846' : style.trimColor}
        strokeWidth={style.ensemble.kind === 'market-arcade' ? 1.1 : 0.7}
        opacity={0.9}
      />
    )}
  </pattern>
);

interface HoverInfo {
  poly: Pt[];
  title: string;
  lines: string[];
  px: number; // tooltip anchor in viewBox space
  py: number;
}

/**
 * SP3/SP-T leaf renderer: draws a generated `TownPlan` — footprint, Voronoi
 * wards, party-wall + interior building plots, main streets, defensive walls +
 * gatehouses, and civic anatomy (plaza/temple/keep/citadel/docks/bridges) — with
 * fit-to-view + manual pan/zoom. Hovering a building or civic structure highlights
 * it and shows an inspector tooltip. This is the deepest 2D tier the drill reaches.
 */
const TownPlanView: React.FC<TownPlanViewProps> = ({
  plan,
  width = 900,
  height = 560,
  seedPath,
  prefsScope,
  styleFamily,
  settlementKey,
  climate = 'temperate',
  onSelectPlot,
  selectedPlotId,
  selectedPlotLabel,
  partyPosition,
  artifactPlan,
  water,
  coast,
  riverWidth,
  personality,
}) => {
  const { layers, toggle } = useTownLayers(prefsScope);
  const bounds = useMemo(() => polygonBounds(plan.footprint), [plan]);

  /**
   * THE STREETS (roads slice, 2026-08-23). The map used to draw no street at
   * all: it drew the GAP left between inset ward blocks and trusted the reader
   * to see a road there. Every gap was one width, so a market frontage and a
   * back alley looked identical, and the 3D views — which did tier their
   * ribbons — disagreed with this map about the same town.
   *
   * Now both draw `plan.streetNetwork`: same centerlines, same widths (they are
   * the very gaps the generator inset the blocks to leave), same four tiers, and
   * the same paint recipe out of `streetRibbons.ts` — the stone edging on a
   * plaza or avenue, the worn wheel rut down a lane.
   *
   * Painted band-by-band and tier-by-tier, narrowest tier first, so a crossing
   * resolves the same way it does in 3D (where `liftBiasM` stacks the tiers):
   * the plaza ring paints over the lane that meets it, never the reverse.
   * Round caps and joins close the junctions where streets meet.
   */
  const streetBands = useMemo(() => {
    const order: StreetTierName[] = ['lane', 'street', 'avenue', 'plaza'];
    const byTier = new Map<StreetTierName, TownStreet[]>();
    for (const st of plan.streetNetwork ?? []) {
      if (st.centerline.length < 2) continue;
      const arr = byTier.get(st.tier);
      if (arr) arr.push(st); else byTier.set(st.tier, [st]);
    }
    const out: Array<{ key: string; d: string; color: string; width: number; cap: 'round' | 'butt' }> = [];
    for (const tier of order) {
      const streets = byTier.get(tier);
      if (!streets) continue;
      // Bottom→top within a tier: edging under core, or core under wheel rut.
      streetRibbonLayers(STREET_TIER_SPECS[tier]).forEach((band, bi) => {
        streets.forEach((st, si) => {
          out.push({
            key: `${tier}:${bi}:${si}`,
            d: open(st.centerline),
            color: band.colorHex,
            width: Math.max(0.4, st.width * band.widthScale),
            // Round caps close the junctions where town streets meet. An
            // APPROACH road ends at the edge of the cell, where the road carries
            // on into open country — a round cap there draws a lollipop head in
            // a field, so those get a flat end that reads as "continues".
            cap: st.role === 'approach' ? 'butt' : 'round',
          });
        });
      });
    }
    return out;
  }, [plan.streetNetwork]);

  // Resolve the exact same architecture identity the artifact adapter and 3D
  // blueprint receive. Object identity is safe as the map key because the town
  // plan keeps one canonical plot object in both wards and plan.plots.
  const architectureByPlot = useMemo(() => {
    const resolved = new Map<BuildingPlot, TownPlotArchitectureStyle>();
    if (!styleFamily) return resolved;
    const townKey = settlementKey ?? seedPath ?? 'town-plan-preview';
    plan.wards.forEach((ward, wardIndex) => {
      const wealth = ward.wealth ?? 'common';
      const districtKey = ward.architectureDistrict?.key ?? `wealth:${wealth}`;
      const districtLabel = ward.architectureDistrict?.label ?? `${wealth} quarter`;
      ward.plots.forEach((plot, plotIndex) => {
        const buildingKey = plot.architectureKey
          ?? plot.homeId
          ?? `ward:${wardIndex}/plot:${plotIndex}`;
        // Population normally supplies the exact type. For an unpopulated plot,
        // reuse the production interior bridge's closed role mapping so the map
        // never advertises a motif recipe different from the eventual 3D bake.
        const buildingType = plot.buildingType
          ?? buildingTypeForRole(roleForPlot(plot, ward.civic));

        // What changed: Passed climate and buildingType to resolveArchitectureVariant.
        // Why: To align 2D artifact plan metadata with 3D/blueprint's climate-specific roofs.
        // What was preserved: Bounded variant picking and identity keys.
        const variant = resolveArchitectureVariant(styleFamily, climate, wealth, {
          settlementKey: townKey,
          districtKey,
          buildingKey,
        }, plot.ensemble, buildingType);
        const motifResolution = resolveBuildingMotifs(
          styleFamily.id,
          buildingType,
          variant.districtSignature,
          variant.buildingVariant,
        );
        const ageBand = resolveBuildingAgeBand({
          polygon: plot.polygon,
          townCore: plan.core,
          settlementKey: townKey,
          buildingKey,
        });
        const weathering = resolveBuildingWeathering({
          familyId: styleFamily.id,
          climate,
          ageBand,
          construction: variant.construction,
          architecture: { settlementKey: townKey, districtKey, buildingKey },
          standaloneKey: buildingKey,
        });
        resolved.set(plot, {
          ...variant,
          ...motifResolution,
          districtKey,
          districtLabel,
          buildingKey,
          ageBand,
          weathering,
          ensemble: plot.ensemble ? { ...plot.ensemble } : undefined,
          trimColor: styleFamily.wallTint,
          patternId: architecturePatternId(
            variant.wallColor,
            styleFamily.wallTint,
            variant.facadePattern,
            variant.construction,
            weathering,
            plot.ensemble,
          ),
        });
      });
    });
    return resolved;
  }, [climate, plan, seedPath, settlementKey, styleFamily]);

  const architecturePatterns = useMemo(() => {
    const unique = new Map<string, TownPlotArchitectureStyle>();
    for (const style of architectureByPlot.values()) {
      unique.set(style.patternId, style);
    }
    return [...unique.values()];
  }, [architectureByPlot]);

  // STRIP FIELDS (GG-551): each strip's furrows run along its own long side,
  // so neighboring fields read as separate ploughed strips.
  const furrowPatterns = useMemo(() => {
    const degs = new Set<number>();
    for (const o of plan.outskirts ?? []) if (o.kind === 'farm' && o.furrowAngle != null) degs.add(furrowDeg(o.furrowAngle));
    return [...degs].sort((a, b) => a - b);
  }, [plan]);

  const fit = useMemo(() => {
    const w = bounds.maxX - bounds.minX || 1;
    const h = bounds.maxY - bounds.minY || 1;
    const pad = 24;
    const k = Math.min((width - 2 * pad) / w, (height - 2 * pad) / h);
    return {
      k,
      x: pad - bounds.minX * k + (width - 2 * pad - w * k) / 2,
      y: pad - bounds.minY * k + (height - 2 * pad - h * k) / 2,
    };
  }, [bounds, width, height]);

  // Town centre + median plot area: drive relative size categories and the
  // central/outer building-type split (frame-independent, so it works regardless
  // of the normalized submap scale this town was generated in).
  const stats = useMemo(() => {
    const centre = centroidOf(plan.footprint);
    const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 1;
    const areas: number[] = [];
    for (const w of plan.wards) for (const pl of w.plots) areas.push(areaOf(pl.polygon));
    areas.sort((a, b) => a - b);
    const median = areas.length ? areas[Math.floor(areas.length / 2)] : 1;
    return { centre, span, median };
  }, [plan, bounds]);

  // homeId → plot, so a home can name the workplace it works at (and vice-versa).
  const homeById = useMemo(() => {
    const m = new Map<string, BuildingPlot>();
    for (const p of plan.plots ?? plan.wards.flatMap((w) => w.plots)) if (p.homeId) m.set(p.homeId, p);
    return m;
  }, [plan]);

  const describeBuilding = (
    pl: BuildingPlot,
    wardCivic?: CivicKind,
    architecture?: TownPlotArchitectureStyle,
  ): { title: string; lines: string[] } => {
    const c = centroidOf(pl.polygon);
    const area = areaOf(pl.polygon);
    const size = area < stats.median * 0.6 ? 'Small' : area > stats.median * 1.6 ? 'Large' : 'Average';

    // Engine-backed path: the population pass tagged this plot with a concrete type,
    // occupancy, district and economy role → show WHO lives/works here.
    if (pl.buildingType) {
      const title = BUILDING_LABEL[pl.buildingType];
      const lines: string[] = [];
      const districtLabel = pl.district ? DISTRICT_LABEL[pl.district] : undefined;
      if (pl.residential) {
        const occ = pl.occupants ?? 0;
        lines.push(`Home · ${occ} resident${occ === 1 ? '' : 's'}${districtLabel ? ` · ${districtLabel}` : ''}`);
        if (seedPath && pl.homeId && occ > 0) {
          const workplaceType = pl.workplaceId ? homeById.get(pl.workplaceId)?.buildingType : undefined;
          const hh = generateHousehold(seedPath, pl.homeId, occ, pl.buildingType, { role: pl.workRole, workplaceType });
          lines.push(hh.summary);
          // Where the breadwinners work.
          if (pl.workRole === 'proprietor' && workplaceType) lines.push(`Runs the local ${BUILDING_LABEL[workplaceType].toLowerCase()}`);
          else if (pl.workRole === 'staff' && workplaceType) lines.push(`Works at the ${BUILDING_LABEL[workplaceType].toLowerCase()}`);
          else if (pl.workRole === 'labourer') lines.push('Unskilled day-labour');
          for (const m of hh.members.slice(0, 3)) lines.push(`• ${m.name}, ${m.age}${m.occupation ? ` — ${m.occupation}` : ` (${m.role})`}`);
          if (hh.members.length > 3) lines.push(`…and ${hh.members.length - 3} more`);
        }
      } else {
        lines.push(`Workplace · no residents${districtLabel ? ` · ${districtLabel}` : ''}`);
        // Who runs it + how many it employs.
        if (seedPath && pl.proprietorHomeId) {
          const prop = homeById.get(pl.proprietorHomeId);
          if (prop?.occupants) {
            const owner = generateHousehold(seedPath, prop.homeId!, prop.occupants, prop.buildingType ?? 'cottage', { role: 'proprietor', workplaceType: pl.buildingType });
            lines.push(`Run by the ${owner.surname}s`);
          }
        }
        lines.push(`Employs ${pl.staffCount ?? 0} ${(pl.staffCount ?? 0) === 1 ? 'hand' : 'hands'}`);
      }
      if (pl.ensemble) lines.push(ensembleInspectorLine(pl.ensemble));
      if (architecture) {
        lines.push(
          `${architecture.districtLabel} · ` +
          `${FACADE_LABEL[architecture.facadePattern]} facade · ${architecture.roofForm} roof`,
        );
        lines.push(`Role cues · ${architecture.motifs.map((motif) => MOTIF_LABEL[motif]).join(', ')}`);
        lines.push(
          `Materials · ${WALL_MATERIAL_LABEL[architecture.construction.wallMaterial]} · ` +
          `${ROOF_COVERING_LABEL[architecture.construction.roofCovering]}`,
        );
        lines.push(
          `Details · ${FOUNDATION_LABEL[architecture.construction.foundation]} · ` +
          `${GLAZING_LABEL[architecture.construction.glazing]} · ` +
          `${SHUTTER_LABEL[architecture.construction.shutters]}`,
        );
        lines.push(`Construction age · ${BUILDING_AGE_LABEL[architecture.ageBand]}`);
        lines.push(
          `Weathering · ${WALL_PATINA_LABEL[architecture.weathering.wallPatina]} · ` +
          `intensity ${architecture.weathering.intensity}/3`,
        );
      }
      if (wardCivic) lines.push(`In the ${CIVIC_LABEL[wardCivic].toLowerCase()} ward`);
      return { title, lines };
    }

    // Fallback (no population data): positional heuristic.
    const dist = Math.hypot(c[0] - stats.centre[0], c[1] - stats.centre[1]) / stats.span; // 0=centre .. ~0.7 edge
    const interior = pl.kind === 'interior';
    const central = !interior && dist < 0.22;
    const pool = interior ? TYPES_INTERIOR : central ? TYPES_CENTRAL : TYPES_OUTER;
    const h = hashPt(c[0], c[1]);
    const title = pool[h % pool.length];
    // Estimated storeys: central commercial taller, interior outbuildings low.
    // (Unsigned shift — a signed >> can go negative when h's top bit is set.)
    const storeys = central ? 2 + ((h >>> 3) % 2) : interior ? 1 : 1 + ((h >>> 3) % 2);
    const lines = [
      interior ? 'Courtyard building (ward interior)' : 'Street-front building',
      `${size} footprint · ${pl.shape === 'L' ? 'L-shaped' : 'rectangular'}`,
      `~${storeys} ${storeys === 1 ? 'storey' : 'storeys'}`,
    ];
    if (pl.ensemble) lines.push(ensembleInspectorLine(pl.ensemble));
    if (architecture) {
      lines.push(
        `${architecture.districtLabel} · ` +
        `${FACADE_LABEL[architecture.facadePattern]} facade · ${architecture.roofForm} roof`,
      );
      lines.push(`Role cues · ${architecture.motifs.map((motif) => MOTIF_LABEL[motif]).join(', ')}`);
      lines.push(
        `Materials · ${WALL_MATERIAL_LABEL[architecture.construction.wallMaterial]} · ` +
        `${ROOF_COVERING_LABEL[architecture.construction.roofCovering]}`,
      );
      lines.push(
        `Details · ${FOUNDATION_LABEL[architecture.construction.foundation]} · ` +
        `${GLAZING_LABEL[architecture.construction.glazing]} · ` +
        `${SHUTTER_LABEL[architecture.construction.shutters]}`,
      );
      lines.push(`Construction age · ${BUILDING_AGE_LABEL[architecture.ageBand]}`);
      lines.push(
        `Weathering · ${WALL_PATINA_LABEL[architecture.weathering.wallPatina]} · ` +
        `intensity ${architecture.weathering.intensity}/3`,
      );
    }
    if (wardCivic) lines.push(`In the ${CIVIC_LABEL[wardCivic].toLowerCase()} ward`);
    return { title, lines };
  };

  const [view, setView] = useState(fit);
  useEffect(() => setView(fit), [fit]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const lastDragDistance = useRef<number>(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);

  // The artifact plan the plot ids come from. Built ONCE per plan (2026-11-01).
  // It used to be built inside findPlotIdForBuildingPlot, so every building on
  // every render converted the whole plan again: about 2,000 x 2,000 plot
  // conversions for the capital, and again on each hover re-render. A debugger
  // pause put every sample of the 10+ minute Capital load inside that call.
  const activeArtifactPlan = useMemo(
    () => artifactPlan ?? (styleFamily ? toArtifactPlan(plan, 0, styleFamily).plan : null),
    [artifactPlan, plan, styleFamily],
  );

  // Engine building plot -> artifact plot id, resolved once per plan. The match
  // rule is unchanged: the artifact plot with the nearest footprint centroid
  // (first one wins a tie), accepted only when it is closer than 50 units.
  const plotIdByPlot = useMemo(() => {
    const ids = new Map<BuildingPlot, number>();
    if (!activeArtifactPlan) return ids;
    const apCentroids = activeArtifactPlan.plots.map((ap) => centroidOf(ap.footprint));
    for (const ward of plan.wards) {
      for (const pl of ward.plots) {
        const centroid = centroidOf(pl.polygon);
        let closest = -1;
        let minDistance = Infinity;
        for (let i = 0; i < apCentroids.length; i++) {
          const dist = Math.hypot(apCentroids[i][0] - centroid[0], apCentroids[i][1] - centroid[1]);
          if (dist < minDistance) {
            minDistance = dist;
            closest = i;
          }
        }
        if (closest >= 0 && minDistance < 50) ids.set(pl, activeArtifactPlan.plots[closest].id);
      }
    }
    return ids;
  }, [activeArtifactPlan, plan]);

  // Find the corresponding artifact plot ID for a given engine building plot.
  const findPlotIdForBuildingPlot = (pl: BuildingPlot): number | undefined => plotIdByPlot.get(pl);

  // A named selection must trace that artifact's own physical footprint.
  // The old first-within-50 search could outline a neighbor (shop123 selected
  // house34 during actual street play). Do not guess a nearby replacement or
  // change the source plans; an absent source simply has no highlight.
  const selectedPoly = useMemo(() => {
    if (selectedPlotId === undefined) return null;
    return activeArtifactPlan?.plots.find(p => p.id === selectedPlotId)?.footprint ?? null;
  }, [selectedPlotId, activeArtifactPlan]);
  const selectedCenter: Pt | null = selectedPoly?.length
    ? [selectedPoly.reduce((sum, p) => sum + p[0], 0) / selectedPoly.length,
      selectedPoly.reduce((sum, p) => sum + p[1], 0) / selectedPoly.length]
    : null;

  // Native non-passive wheel listener so preventDefault works (React's onWheel
  // prop is passive — preventDefault is a no-op there and warns). Zoom anchors on
  // the cursor (keep the map point under the pointer fixed), not a fixed focal point.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      setView((v) => {
        const nextK = Math.max(0.05, Math.min(64, v.k * f));
        const rect = el.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return { ...v, k: nextK };
        const px = (e.clientX - rect.left) * (width / rect.width);
        const py = (e.clientY - rect.top) * (height / rect.height);
        const wx = (px - v.x) / v.k;
        const wy = (py - v.y) / v.k;
        return { k: nextK, x: px - wx * nextK, y: py - wy * nextK };
      });
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [width, height]);

  // Pointer → town-frame (graph) coordinates, accounting for pan/zoom + viewBox.
  const toGraph = (clientX: number, clientY: number): Pt | null => {
    const el = svgRef.current;
    const rect = el?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const px = (clientX - rect.left) * (width / rect.width);
    const py = (clientY - rect.top) * (height / rect.height);
    return [(px - view.x) / view.k, (py - view.y) / view.k];
  };

  // Hit-test the cursor: civic structures first (drawn on top), then ward plots.
  const inspectAt = (clientX: number, clientY: number): HoverInfo | null => {
    const g = toGraph(clientX, clientY);
    if (!g) return null;
    for (const c of plan.civic) {
      if (pointInPolygon(g, c.polygon)) {
        const [cx, cy] = centroidOf(c.polygon);
        return { poly: c.polygon, title: CIVIC_LABEL[c.kind], lines: ['Civic structure'], px: cx, py: cy };
      }
    }
    for (const w of plan.wards) {
      for (const pl of w.plots) {
        if (pointInPolygon(g, pl.polygon)) {
          const d = describeBuilding(pl, w.civic, architectureByPlot.get(pl));
          const [cx, cy] = centroidOf(pl.polygon);
          return { poly: pl.polygon, title: d.title, lines: d.lines, px: cx, py: cy };
        }
      }
    }
    for (const court of plan.courtyards ?? []) {
      if (Math.hypot(g[0] - court.center[0], g[1] - court.center[1]) <= court.radius) {
        return {
          poly: courtyardCircle(court),
          title: COURTYARD_LABEL[court.amenity],
          lines: [
            `Shared ${court.wealth} block court`,
            `District · ${court.districtKey}`,
          ],
          px: court.center[0],
          py: court.center[1],
        };
      }
    }
    // Rural farmsteads (point homes on the farm parcels) — small hit box.
    for (const f of plan.farmsteads ?? []) {
      if (Math.abs(g[0] - f.x) <= 5 && Math.abs(g[1] - f.y) <= 5) {
        const box: Pt[] = [[f.x - 4, f.y - 6], [f.x + 4, f.y - 6], [f.x + 4, f.y + 3], [f.x - 4, f.y + 3]];
        const lines = [`Rural home · ${f.occupants} resident${f.occupants === 1 ? '' : 's'}`];
        if (seedPath) {
          const hh = generateHousehold(seedPath, f.id, f.occupants, 'farmstead');
          lines.push(hh.summary);
          for (const m of hh.members.slice(0, 3)) lines.push(`• ${m.name}, ${m.age}${m.occupation ? ` — ${m.occupation}` : ` (${m.role})`}`);
          if (hh.members.length > 3) lines.push(`…and ${hh.members.length - 3} more`);
        }
        return { poly: box, title: 'Farmstead', lines, px: f.x, py: f.y };
      }
    }
    return null;
  };

  const onDown = (e: React.MouseEvent) => {
    drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
    dragStart.current = { x: e.clientX, y: e.clientY };
    lastDragDistance.current = 0;
  };
  const onMove = (e: React.MouseEvent) => {
    // Capture the drag origin locally: the setView updater runs asynchronously,
    // and onUp/onLeave can null drag.current before it flushes (the crash that
    // surfaced as "Cannot read properties of null (reading 'x')").
    const d = drag.current;
    if (d) {
      const { clientX, clientY } = e;
      setView((v) => ({ ...v, x: clientX - d.x, y: clientY - d.y }));
      if (hover) setHover(null);
      return;
    }
    setHover(inspectAt(e.clientX, e.clientY));
  };
  const onUp = (e: React.MouseEvent) => {
    if (dragStart.current) {
      const dx = Math.abs(e.clientX - dragStart.current.x);
      const dy = Math.abs(e.clientY - dragStart.current.y);
      lastDragDistance.current = Math.max(dx, dy);
    }
    drag.current = null;
    dragStart.current = null;
  };
  const onLeave = () => {
    drag.current = null;
    dragStart.current = null;
    setHover(null);
  };

  // Tooltip anchor in viewBox space (constant-size, follows the hovered shape).
  const tipX = hover ? hover.px * view.k + view.x : 0;
  const tipY = hover ? hover.py * view.k + view.y : 0;
  const tipW = 214;
  const tipLeft = Math.min(Math.max(tipX + 12, 4), width - tipW - 4);
  const lineH = 14;
  const tipH = 22 + (hover?.lines.length ?? 0) * lineH + 6;
  const tipTop = Math.min(Math.max(tipY + 12, 4), height - tipH - 4);

  return (
    <div style={{ position: 'relative', width, height }}>
    <DrillLayerPanel layers={layers} toggle={toggle} defs={TOWN_LAYER_DEFS} />
    <svg
      ref={svgRef}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ background: '#3a5a40', userSelect: 'none', cursor: drag.current ? 'grabbing' : hover ? 'pointer' : 'grab' }}
      onMouseDown={onDown}
      onMouseMove={onMove}
      onMouseUp={onUp}
      onMouseLeave={onLeave}
      data-testid="town-plan-view"
    >
      <defs>
        {/* Tilled-field furrows for farmland parcels. */}
        <pattern id="town-farm" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(38)">
          <rect width="7" height="7" fill="#c7a567" />
          <line x1="0" y1="0" x2="0" y2="7" stroke="#a6843f" strokeWidth="1.5" />
        </pattern>
        {/* One furrow pattern per strip direction (GG-551). The strip's long
            side is `deg`; the pattern lines run along it. */}
        {furrowPatterns.map((deg) => (
          <pattern key={`farm-${deg}`} id={`town-farm-a${deg}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform={`rotate(${deg + 90})`}>
            <rect width="5" height="5" fill="#c7a567" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="#a6843f" strokeWidth="1.2" />
          </pattern>
        ))}
        {/* Intramural open-land textures: garden beds, orchard rows, rubble. */}
        <pattern id="town-garden" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-20)">
          <rect width="5" height="5" fill="#93a967" />
          <line x1="0" y1="0" x2="5" y2="0" stroke="#74883f" strokeWidth="1" />
        </pattern>
        <pattern id="town-orchard" width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="8" height="8" fill="#87a05e" />
          <circle cx="4" cy="4" r="1.7" fill="#4f6a35" />
        </pattern>
        {/* Trodden yard: bare dun ground, scuffed. Deliberately well off the
            parchment street tone (#cdbf9c) — at the previous flat #c0ac83 a
            capital's yard band read as slightly dirty road, not as land use. */}
        <pattern id="town-yard" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(15)">
          <rect width="6" height="6" fill="#b3a074" />
          <line x1="0.8" y1="1.4" x2="2.6" y2="1.4" stroke="#95815a" strokeWidth="0.7" />
          <line x1="3.6" y1="4.3" x2="5.2" y2="4.3" stroke="#95815a" strokeWidth="0.7" />
        </pattern>
        {/* Ruin: broken footings and rubble — deliberately IRREGULAR marks, since
            an even grid of squares reads as gravel paving rather than collapse. */}
        <pattern id="town-ruin" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(8)">
          <rect width="9" height="9" fill="#b5a891" />
          <rect x="0.5" y="1.1" width="3.4" height="1.1" fill="#7f7360" />
          <rect x="0.5" y="2.2" width="1.1" height="2.3" fill="#7f7360" />
          <rect x="5.4" y="4.6" width="2.6" height="1" fill="#7f7360" />
          <rect x="6.9" y="5.6" width="1" height="2.1" fill="#7f7360" />
          <rect x="3.2" y="7.1" width="1.4" height="0.9" fill="#8d8069" />
        </pattern>
        {/* District facade grammars reuse the production resolver's wall and
            trim colors. Definitions are deduplicated by material + pattern. */}
        {architecturePatterns.map((style) => (
          <ArchitecturePattern key={style.patternId} style={style} />
        ))}
      </defs>
      <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
        {/* Cell base = open countryside (the whole parent cell is land). */}
        <path d={poly(plan.footprint)} fill="#88a05f" />
        {/* Outskirts: farmland near the town, pasture beyond, scrub at the rim —
            so the town isn't hardset to the cell's edge. */}
        {(plan.outskirts ?? []).map((o, i) => (
          <path key={`out${i}`} d={poly(o.polygon)} fill={o.kind === 'farm' && o.furrowAngle != null ? `url(#town-farm-a${furrowDeg(o.furrowAngle)})` : OUTSKIRT_FILL[o.kind]} stroke="#6f7a52" strokeWidth={0.3} vectorEffect="non-scaling-stroke" data-testid={`town-outskirt-${o.kind}`} />
        ))}
        {/* Organic built-up CORE in bare TOWN GROUND. It used to be filled in the
            street tone so the gaps between blocks would read as roads; the roads
            are now drawn (see `streetBands`), so this tone must sit BELOW them or
            the whole town reads as one continuous paved surface. Slightly duller
            and browner than the old #cdbf9c for exactly that reason. */}
        {/* A lane village (GG-548) has no town ground: between its lanes the
            land is common meadow, so its extent draws green, with no edge. */}
        <path d={poly(plan.core ?? plan.footprint)}
          fill={plan.form === 'lanes' ? '#93a965' : '#bcae8b'}
          stroke={plan.form === 'lanes' ? 'none' : '#8a7a55'} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {/* Buildable blocks (ward insets) in parchment. Their edges are the street
            frontages: the generator inset each block by the half-width of the
            street on that side, so the gap between two blocks IS the ribbon
            painted over it. Fall back to the full ward if no block (older plans). */}
        {plan.wards.map((w, i) => (
          // A lane village's row (GG-548) is a strip along its lane, not a
          // town block: its houses and gardens sit on the meadow, so the row
          // itself paints nothing. Its green still draws.
          <path key={`w${i}`} d={poly(w.block ?? w.polygon)}
            fill={plan.form === 'lanes' && w.civic !== 'plaza' ? 'none' : w.civic === 'plaza' ? '#e7dcc0' : '#efe6d2'}
            stroke={plan.form === 'lanes' && w.civic !== 'plaza' ? 'none' : '#b7a77f'} strokeWidth={0.4} vectorEffect="non-scaling-stroke"
            data-architecture-district-key={w.architectureDistrict?.key}
            data-architecture-district-label={w.architectureDistrict?.label} />
        ))}
        {/* Intramural open land: the ground the walls enclose but the wards never
            built on, plus ward blocks that packed no plots. Drawn AFTER the block
            fills so an unbuilt block shows as its parcels, not as blank parchment,
            and BEFORE buildings so nothing covers a roof. */}
        {(plan.openLand ?? []).map((o, i) => (
          <path key={`ol${i}`} d={poly(o.polygon)} fill={OPEN_LAND_FILL[o.kind]}
            stroke={OPEN_LAND_STROKE[o.kind]} strokeWidth={0.5} vectorEffect="non-scaling-stroke"
            data-testid={`town-open-land-${o.kind}`} data-open-land-source={o.source} />
        ))}
        {/* CIVIC GROUNDS (GG-566): the grounds, forecourt and set piece round
            each temple, keep and citadel. The approach is a street of the
            network (role `passage`) and draws with the streets. The market
            square (GG-586) draws here too: the square, its stalls and pieces. */}
        {layers.civic && (plan.civicGrounds ?? []).map((g, i) => (
          <g key={`cg${i}`} data-testid={`town-civic-grounds-${g.setPiece}`}
            data-civic-kind={g.civicKind} data-chosen-by={g.chosenBy}>
            <path d={poly(g.grounds)} fill={GROUNDS_FILL[g.setPiece]}
              stroke={g.setPiece === 'market' ? '#1c150a' : '#6a7f4a'} strokeWidth={g.setPiece === 'market' ? 1 : 0.6} vectorEffect="non-scaling-stroke" />
            {g.forecourt.length >= 3 && <path d={poly(g.forecourt)} fill="#e3d6b4" stroke="none" />}
            {g.features.map((f, k) => (
              <path key={k} d={poly(f.polygon)} fill={FEATURE_FILL[f.kind]}
                stroke={f.kind === 'curtain-wall' ? '#5a4a2a' : MARKET_FEATURE.has(f.kind) ? '#2a1f10' : 'none'}
                strokeWidth={f.kind === 'curtain-wall' ? 2.5 : MARKET_FEATURE.has(f.kind) ? 0.5 : 0} vectorEffect="non-scaling-stroke"
                data-testid={`town-civic-feature-${f.kind}`} />
            ))}
          </g>
        ))}
        {/* Shared courts sit below roofs and above the block fill. Each glyph is
            backed by the same canonical receipt consumed by production props. */}
        {layers.buildings && (plan.courtyards ?? []).map((court) => (
          <CourtyardGlyph key={court.id} court={court} />
        ))}
        {/* Coast FIRST and underneath: a shoreline, not a channel. Drawn as a
            thin edge with square caps, because a coast has one bank, not two —
            rendering it with the river's fat round-capped ribbon is what made
            Kalg's single 285-unit shore segment jut out of the town as a stub
            with a rounded end. */}
        {layers.water && (coast ?? []).map((line, i) => (
          <path
            key={`cst${i}`}
            d={open(line)}
            fill="none"
            stroke="#4a7d9e"
            strokeWidth={Math.max(2, stats.span * 0.006)}
            strokeLinecap="butt"
            strokeLinejoin="round"
            opacity={0.75}
            data-testid="town-coast"
          />
        ))}
        {/* River channel over the ground/blocks but under roads and civic, so
            bridge decks and dock piers draw ON the water. Width is the RIVER's
            own width, carried down from the same discharge formula the region
            tier uses — it used to be `span * 0.06`, i.e. a fixed 6% of the
            settlement, so a brook and a great river drew identically and the
            deck that crossed them was mis-sized to match. Real geometry, so it
            scales with zoom. The plot carve keeps buildings out of it. */}
        {layers.water && (water ?? []).map((line, i) => (
          <path
            key={`wtr${i}`}
            d={open(line)}
            fill="none"
            stroke="#4a7d9e"
            strokeWidth={riverWidth && riverWidth > 0 ? riverWidth : stats.span * 0.06}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.92}
            data-testid="town-water"
          />
        ))}
        {/* THE STREET NETWORK — the same `plan.streetNetwork` the 3D minimap and
            the streamed game ground bake into ribbons, at the same widths and in
            the same tier colours. Widths are REAL plan units (so they scale with
            zoom, unlike the old fixed 7px inherited-road stroke, which drew a
            highway the same size whatever the town or the zoom level). */}
        {layers.roads && streetBands.map((b) => (
          <path
            key={b.key}
            d={b.d}
            fill="none"
            stroke={b.color}
            strokeWidth={b.width}
            strokeLinecap={b.cap}
            strokeLinejoin="round"
            data-testid="town-street"
          />
        ))}
        {layers.buildings && plan.wards.flatMap((w, wi) => w.plots.map((pl, pi) => {
          const architecture = architectureByPlot.get(pl);
          const fill = architecture
            ? `url(#${architecture.patternId})`
            : pl.buildingType
              ? BUILDING_FILL[pl.buildingType]
              : pl.kind === 'interior' ? '#b89a72' : '#9c7b54';
          const plotId = findPlotIdForBuildingPlot(pl);
          const plotIdStr = plotId !== undefined ? `#${plotId}` : '';
          const titleText = pl.buildingType 
            ? `${BUILDING_LABEL[pl.buildingType]} ${plotIdStr}`.trim()
            : `Building ${plotIdStr}`.trim();
          return (
            <path key={`p${wi}-${pi}`} d={poly(pl.polygon)}
              fill={fill}
              stroke={architecture?.roofColor ?? '#5f4527'}
              strokeWidth={architecture ? 0.8 : 0.5}
              strokeDasharray={architecture
                ? BUILDING_AGE_DASH[architecture.ageBand]
                : undefined}
              vectorEffect="non-scaling-stroke"
              data-testid={pl.buildingType ? `town-building-${pl.buildingType}` : undefined}
              data-architecture-district-key={architecture?.districtKey}
              data-architecture-district-label={architecture?.districtLabel}
              data-architecture-district-signature={architecture?.districtSignature}
              data-architecture-building-key={architecture?.buildingKey}
              data-architecture-building-variant={architecture?.buildingVariant}
              data-architecture-pitch-scale={architecture?.pitchScale}
              data-architecture-eave-offset-ft={architecture?.eaveOffsetFt}
              data-building-age-band={architecture?.ageBand}
              data-building-ensemble-kind={pl.ensemble?.kind}
              data-building-ensemble-block-key={pl.ensemble?.blockKey}
              data-building-ensemble-signature={pl.ensemble?.ensembleSignature}
              data-building-ensemble-eave-storeys={pl.ensemble?.eaveStoreys}
              data-building-ensemble-party-left={pl.ensemble?.partyWallLeft}
              data-building-ensemble-party-right={pl.ensemble?.partyWallRight}
              data-architecture-facade-pattern={architecture?.facadePattern}
              data-architecture-construction-kit={architecture?.construction.kitId}
              data-architecture-construction-signature={architecture?.construction.constructionSignature}
              data-architecture-wall-material={architecture?.construction.wallMaterial}
              data-architecture-roof-covering={architecture?.construction.roofCovering}
              data-architecture-foundation={architecture?.construction.foundation}
              data-architecture-glazing={architecture?.construction.glazing}
              data-architecture-shutters={architecture?.construction.shutters}
              data-architecture-ornament-kit={architecture?.construction.ornamentKit}
              data-building-weathering-signature={architecture?.weathering.weatheringSignature}
              data-building-weathering-variant={architecture?.weathering.weatheringVariant}
              data-building-weathering-wall-patina={architecture?.weathering.wallPatina}
              data-building-weathering-roof-patina={architecture?.weathering.roofPatina}
              data-building-weathering-intensity={architecture?.weathering.intensity}
              data-building-weathering-coverage={architecture?.weathering.coverage}
              data-architecture-motifs={architecture?.motifs.join(',')}
              data-architecture-motif-signature={architecture?.motifSignature}
              data-architecture-motif-variant={architecture?.motifVariant}
              data-architecture-roof-form={architecture?.roofForm}
              data-architecture-wall-color={architecture?.wallColor}
              data-architecture-roof-color={architecture?.roofColor}
              onClick={(e) => {
                if (lastDragDistance.current >= 5) return;
                const plotId = findPlotIdForBuildingPlot(pl);
                if (plotId !== undefined && onSelectPlot) {
                  onSelectPlot(plotId);
                }
              }}
            >
              <title>{titleText}</title>
            </path>
          );
        }))}
        {/* Rural farmsteads: scattered homes out on the farm parcels (where the
            rural share of the population lives, working the fields). */}
        {layers.buildings && (plan.farmsteads ?? []).map((f, i) => (
          <g key={`fs${i}`} data-testid="town-farmstead">
            <rect x={f.x - 3.5} y={f.y - 3} width={7} height={6} fill="#a98a5f" stroke="#5f4527" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
            <path d={`M${(f.x - 4).toFixed(1)},${(f.y - 3).toFixed(1)}L${f.x.toFixed(1)},${(f.y - 6).toFixed(1)}L${(f.x + 4).toFixed(1)},${(f.y - 3).toFixed(1)}`} fill="#8a6643" stroke="#5f4527" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {/* A plaza with a market (GG-586) is drawn by its market group above,
            under the houses; filling it here, over everything, hid its stalls. */}
        {layers.civic && plan.civic.map((c, i) => (
          c.kind === 'plaza' && (plan.civicGrounds ?? []).some((g) => g.setPiece === 'market' && g.wardIndex === c.wardIndex) ? null :
          <path key={`c${i}`} d={poly(c.polygon)} fill={CIVIC_COLOR[c.kind]} stroke="#1c150a" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {layers.walls && plan.walls.ring.length > 0 && (
          <path d={poly(plan.walls.ring)} fill="none" stroke="#6b5836" strokeWidth={3} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        )}
        {/* Gate numbers share the canonical gatehouse order used in resident
            directions. Labels locate an entrance; they do not promise passage. */}
        {layers.walls && plan.walls.gatehouses.map((g, i) => (
          <g key={`g${i}`} role="img" aria-label={`Gate ${i + 1}`}
            transform={`translate(${g[0]},${g[1]})`} pointerEvents="none">
            <title>{`Gate ${i + 1}`}</title>
            <rect x={-4} y={-4} width={8} height={8} fill="#5a4a2a" stroke="#2a1f10" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={8 / view.k} y={-8 / view.k} fontSize={12 / view.k} fontWeight={700}
              fill="#3a2a14" stroke="#fff7da" strokeWidth={3 / view.k} paintOrder="stroke">{`Gate ${i + 1}`}</text>
          </g>
        ))}
        <path d={poly(plan.footprint)} fill="none" stroke="#3a2a14" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {/* Selected building highlight outline */}
        {selectedPoly && (
          <path d={poly(selectedPoly)} fill="#ffe08a44" stroke="#ffe08a" strokeWidth={3}
            strokeLinejoin="round" vectorEffect="non-scaling-stroke" pointerEvents="none" data-testid="town-selected-highlight" />
        )}
        {/* A dense town can reduce the selected inn to a few pixels. Anchor its
            existing name to that exact footprint, keeping the cue readable while
            zooming. This pointer cannot consume movement or building clicks. */}
        {selectedCenter && selectedPlotLabel?.trim() && <g role="img"
          aria-label={`Selected destination: ${selectedPlotLabel}`}
          transform={`translate(${selectedCenter[0]},${selectedCenter[1]}) scale(${1 / view.k})`}
          pointerEvents="none" data-testid="town-selected-destination">
          <title>{selectedPlotLabel}</title>
          <circle r={5} fill="#ffe08a" stroke="#1c150a" strokeWidth={2} />
          <path d="M0,-7V-22" fill="none" stroke="#1c150a" strokeWidth={4} />
          <text x={0} y={-27} textAnchor="middle" fontFamily="Georgia, serif" fontSize={13}
            fontWeight={700} fill="#ffe08a" stroke="#1c150a" strokeWidth={4}
            paintOrder="stroke" strokeLinejoin="round">{selectedPlotLabel}</text>
        </g>}
        {/* Hover highlight — drawn last so it sits above the building it traces. */}
        {hover && (
          <path d={poly(hover.poly)} fill="#fff3" stroke="#ffe08a" strokeWidth={2.5}
            strokeLinejoin="round" vectorEffect="non-scaling-stroke" pointerEvents="none" data-testid="town-hover-highlight" />
        )}
        {/* The dot shares the plan's pan/zoom transform; its glyph stays readable in screen pixels. */}
        {partyPosition?.every(Number.isFinite) && <g role="img" aria-label="Your position"
          data-testid="town-party-position" data-town-x={partyPosition[0]} data-town-y={partyPosition[1]}
          transform={`translate(${partyPosition[0]},${partyPosition[1]})`} pointerEvents="none">
          <title>Your position</title>
          <circle r={6/view.k} fill="#1686e8" stroke="white" strokeWidth={2/view.k}/>
          <circle r={2/view.k} fill="white"/>
          <text x={10/view.k} y={-9/view.k} fontSize={12/view.k} fontWeight={700}
            fill="#073d78" stroke="#fff7da" strokeWidth={3/view.k} paintOrder="stroke">You</text>
        </g>}
      </g>
      {/* Inspector tooltip — screen space, constant size. */}
      {hover && (
        <g pointerEvents="none" data-testid="town-inspector">
          <rect x={tipLeft} y={tipTop} width={tipW} height={tipH} rx={4}
            fill="#1c150aee" stroke="#ffe08a" strokeWidth={1} />
          <text x={tipLeft + 8} y={tipTop + 16} fontFamily="Georgia, serif" fontSize={12} fontWeight={700} fill="#ffe08a">
            {hover.title}
          </text>
          {hover.lines.map((ln, i) => (
            <text key={i} x={tipLeft + 8} y={tipTop + 16 + (i + 1) * lineH} fontFamily="Georgia, serif" fontSize={10} fill="#e8dcc0">
              {ln}
            </text>
          ))}
        </g>
      )}
    </svg>
    {/* Settlement flavor caption. The map answers what the town looks like; this
        answers what it feels like. Both are derived from the same canonical burg,
        so the caption can never describe a different settlement than the one drawn. */}
    {personality && (
      <div
        data-testid="town-personality"
        data-personality-profile-id={personality.id}
        style={{
          position: 'absolute', left: 8, right: 8, bottom: 8,
          padding: '6px 10px', borderRadius: 4,
          background: '#1c150aee', border: '1px solid #ffe08a',
          fontFamily: 'Georgia, serif', pointerEvents: 'none',
        }}
      >
        <div data-testid="town-personality-tagline" style={{ fontSize: 13, fontWeight: 700, color: '#ffe08a' }}>
          {personality.tagline}
        </div>
        <div data-testid="town-personality-signature" style={{ fontSize: 11, color: '#e8dcc0' }}>
          {personality.culturalSignature}
        </div>
      </div>
    )}
    </div>
  );
};

export default TownPlanView;
