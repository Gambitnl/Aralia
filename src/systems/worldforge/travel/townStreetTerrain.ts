/** Local travel reads the same town water and bridge polygons as ground mode.
 * Only real public streets can replace a coarse regional river corridor with
 * dry town ground. This does not move feet, alter a town, or admit private plots.
 * The saved layout revision is passed through to the existing ground source. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 01:43:09
 * Dependents: systems/worldforge/travel/localGroundJourney.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {RegionTownSite, TownPlan} from '../artifacts';
import {readTownSurveySurface} from '../town/townSurveySurface';
import {pointInPolygon} from '../submap/submapEngine';
import type {TownLayoutRevision} from '../town/townLayoutRevision';

export type TownStreetSupport = (point: [number, number]) => boolean | undefined;

export function createTownStreetSupport(worldSeed: number, site: RegionTownSite, plan: TownPlan,
  layoutRevision?: TownLayoutRevision): TownStreetSupport {
  if (site.burgId !== plan.burgId) throw new Error('Town street and water sources do not match.');
  // Zero bounds keep the ground producer's meters in the global source frame;
  // converting the query once avoids independently rebuilding its polygons.
  const source = readTownSurveySurface(worldSeed, site, layoutRevision);
  const water = source.waterBodies.map(body => body.pointsM.map(p => [p.x, p.z] as [number, number]));
  const decks = source.decks.map(deck => deck.cornersM.map(p => [p.x, p.z] as [number, number]));
  const spans = plan.streets.flatMap(street => street.centerline.slice(1).map((to, i) => ({
    from: street.centerline[i], to, width: street.widthFt,
  })));
  return point => {
    const meters: [number, number] = [point[0] * 0.3048, point[1] * 0.3048];
    const onDeck = decks.some(polygon => pointInPolygon(meters, polygon));
    if (!onDeck && water.some(polygon => pointInPolygon(meters, polygon))) return false;
    if (plan.plots.some(plot => pointInPolygon(point, plot.footprint))) return undefined;
    const onStreet = spans.some(({from, to, width}) => {
      if (!(width > 0) || !Number.isFinite(width)) return false;
      const dx = to[0] - from[0], dy = to[1] - from[1];
      const t = Math.max(0, Math.min(1, ((point[0] - from[0]) * dx + (point[1] - from[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(point[0] - from[0] - t * dx, point[1] - from[1] - t * dy) <= width / 2;
    });
    // Off-street land retains regional admission. A town envelope or label
    // alone never licenses crossing its river or walking through a building.
    return onStreet ? true : undefined;
  };
}
