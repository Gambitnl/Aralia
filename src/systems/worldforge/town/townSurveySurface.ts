/** Map detail and walking admission read the ground producer's same town water
 * and deck footprints. Coordinates remain global meters from its zero-origin
 * projection; callers convert queries at their own feet boundary. This never
 * alters source terrain, a saved town, people, or an accepted position. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 05:09:04
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/LocalMapView.tsx, components/Worldforge/localDraw.ts, systems/world3d/localeMapSource.ts, systems/worldforge/town/townSurveyMaterial.ts, systems/worldforge/travel/townStreetTerrain.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {RegionArtifact, RegionTownSite} from '../artifacts';
import {canonicalTownWaterAndDecks, type GroundWaterBody, type GroundDeck} from '../bridge/groundChunkLoader';
import type {TownLayoutRevision} from './townLayoutRevision';
import {CELL_FT, type BoundsFt} from '../units';

export interface TownSurveySurface {
  readonly bounds: BoundsFt;
  /** Separate built-town envelopes. The union bounds only accelerates queries;
   * country between distinct towns must retain its original survey material. */
  readonly areas?: readonly BoundsFt[];
  readonly waterBodies: readonly GroundWaterBody[];
  readonly decks: readonly GroundDeck[];
  /** Existing regional water-band reach, used only to reconcile its town banks. */
  readonly riverInfluenceM: number;
}

export function readTownSurveySurface(worldSeed: number, site: RegionTownSite,
  layoutRevision?: TownLayoutRevision, region?: Pick<RegionArtifact, 'rivers'>, observedTownSource?:unknown): TownSurveySurface {
  const source = canonicalTownWaterAndDecks(worldSeed, site, {x:0,y:0}, layoutRevision,observedTownSource);
  const widths = (region?.rivers ?? []).flatMap(river => river.widthFtAt?.length ? river.widthFtAt : [river.widthFt]);
  const halfWidthFt = Math.max(0, ...widths.filter(value => Number.isFinite(value) && value >= 0)) / 2;
  return {bounds:{...site.envelope}, waterBodies:source.waterBodies, decks:source.decks,
    riverInfluenceM:(halfWidthFt + CELL_FT) * .3048};
}
