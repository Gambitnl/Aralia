/** One exact, proper quarter-turn maps an excavation plan into world meters.
 * Survey, cuts, routes and furnished sites must use the same frame. Rotating
 * a proposal never rotates terrain, mirrors a home or moves an accepted body.
 * The absent orientation preserves the existing +Z entrance convention. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 04:30:31
 * Dependents: systems/world3d/excavatedHomeSites.ts, systems/worldforge/town/excavateSettlementVolume.ts, systems/worldforge/town/excavatedSettlementGround.ts, systems/worldforge/town/inhabitedExcavatedSettlement.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { metersFromFeet } from '../units';
export type ExcavatedQuarterTurn = 0 | 1 | 2 | 3;
type Point = readonly [number, number, number];
export function isExcavatedQuarterTurn(value: number): value is ExcavatedQuarterTurn {
  return Number.isInteger(value) && value >= 0 && value <= 3;
}
export function excavatedPlanFrame(origin: Point, quarterTurns: ExcavatedQuarterTurn = 0) {
  if (!origin.every(Number.isFinite) || !isExcavatedQuarterTurn(quarterTurns)) throw Error('Invalid excavation plan frame');
  const [c, s] = [[1, 0], [0, 1], [-1, 0], [0, -1]][quarterTurns];
  const translate = (p: Point): [number, number, number] => [p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]];
  const offsetMeters = (x: number, y: number, z: number): [number, number, number] => [c * x + s * z, y, -s * x + c * z];
  const offsetFeet = (x: number, y: number, z: number) => offsetMeters(metersFromFeet(x), metersFromFeet(y), metersFromFeet(z));
  const point = (x: number, y: number, z: number) => translate(offsetFeet(x, y, z));
  const ordered = (a: Point, b: Point) => ({ min: a.map((v, i) => Math.min(v, b[i])), max: a.map((v, i) => Math.max(v, b[i])) });
  const offsetBoundsFeet = (min: Point, max: Point) => ordered(offsetFeet(...min), offsetFeet(...max));
  const boundsFeet = (min: Point, max: Point) => ordered(point(...min), point(...max));
  const boundsMeters = (min: Point, max: Point) => ordered(translate(offsetMeters(...min)), translate(offsetMeters(...max)));
  const inverseMeters = (world: Point): [number, number, number] => {
    const x = world[0] - origin[0], z = world[2] - origin[2];
    return [c * x - s * z, world[1] - origin[1], s * x + c * z];
  };
  return { point, offsetMeters, offsetBoundsFeet, boundsFeet, boundsMeters, inverseMeters };
}
