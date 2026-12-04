/**
 * Size a proposed entrance for the people who must use it, without replacing
 * their bodies or the building's household and possessions. The existing
 * blueprint opening drives masonry, the door leaf and collision together.
 *
 * This is an unadmitted structural proposal. It does not change a generated
 * default, a saved building, access rights or accepted player/NPC positions.
 * Its approach, sweep, furnished routes and camera still need physical review.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 16:53:04
 * Dependents: None (Orphan)
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {doorClearWidthFt, openingWidthFt, EXTERIOR, type BlueprintPlan} from './blueprintTypes';
import {buildBuildingMeshData, doorHeadHeightFt, SLAB_FT} from '../../world3d/buildingModels';
import {sweepActorBoxes, type ActorBody} from '../../world3d/actorPersonalSpace';
import {buildingPlanSignature} from './buildingSource';

const METERS_PER_FOOT = 0.3048;

export interface EntranceBody {
  /** Stable person or explicit design-population identity, never just a name. */
  id: string;
  heightM: number;
  footprint: {minXM: number; maxXM: number; minZM: number; maxZM: number};
}
export interface BuildingEntranceInput {
  level: number;
  doorIndex: number;
  /** Actual storey measurement supplied to the existing parts generator. */
  storeyHeightFt: number;
  bodies: readonly EntranceBody[];
  /** Space beside the aligned body; zero-width comfort margins are refused. */
  sideClearanceM?: number;
  headClearanceM?: number;
}
export interface BuildingEntranceProposal {
  status: 'unadmitted';
  recipe: 'measured-entrance-v1';
  /** Exact blueprint pair for review. World identity and physical admission
   * still belong to the saved-source owner, not to these plan fingerprints. */
  sourcePlanSignature: string;
  planSignature: string;
  plan: BlueprintPlan;
  openingRequirements: {storeyHeightFt: number; sideClearanceM: number; headClearanceM: number};
  entrance: {level: number; doorIndex: number; previousWidthFt: number; widthFt: number};
  requiredWidthM: number;
  requiredHeightM: number;
  bodies: EntranceBody[];
  /** These remain independent of fitting through the opening while aligned. */
  requiredChecks: readonly ['approach-and-turn', 'threshold-and-support', 'door-sweep',
    'furnished-inside-and-exit', 'other-people-and-permissions', 'desktop-camera', 'saved-source-admission'];
}
export type BuildingEntranceResult = {ok: true; proposal: BuildingEntranceProposal}
  | {ok: false; reason: 'invalid-body-or-clearance' | 'invalid-entrance' | 'structural-bay-too-small'
    | 'insufficient-headroom' | 'opening-obstructed' | 'already-wide-enough'};

/** Reuse actual masonry boxes and the shared oriented-body test. A reentrant
 * wall can occupy part of a widened door cell; width arithmetic alone must not
 * approve it. This checks an aligned stance, not the approach, leaf or goods. */
function openingObstructed(plan: BlueprintPlan, input: BuildingEntranceInput): boolean {
  const door = plan.floors.find(f => f.level === input.level)!.doors[input.doorIndex];
  const point = {xM: door.x * METERS_PER_FOOT, zM: door.y * METERS_PER_FOOT, yM: SLAB_FT * METERS_PER_FOOT};
  const boxes = buildBuildingMeshData(plan, {storeyHeightFt: input.storeyHeightFt}).floors.flatMap(f => f.boxes);
  return input.bodies.some(measured => {
    const footprint = {...measured.footprint, yawRad: Math.atan2(door.openDir.nx, door.openDir.ny)};
    const body: ActorBody = {...point, heightM: measured.heightM, footprint,
      radiusM: Math.hypot(Math.max(Math.abs(footprint.minXM), Math.abs(footprint.maxXM)),
        Math.max(Math.abs(footprint.minZM), Math.abs(footprint.maxZM)))};
    return boxes.some(box => {
      const bottom = box.z0 * METERS_PER_FOOT, top = (box.z0 + box.h) * METERS_PER_FOOT;
      if (box.w <= 0 || box.d <= 0 || bottom >= point.yM + body.heightM - 1e-8 || top <= point.yM + 1e-8) return false;
      const hx = box.w * METERS_PER_FOOT / 2, hz = box.d * METERS_PER_FOOT / 2;
      const obstacle: ActorBody = {xM: box.x * METERS_PER_FOOT, zM: box.y * METERS_PER_FOOT,
        yM: bottom, heightM: top - bottom, radiusM: Math.hypot(hx, hz),
        footprint: {minXM: -hx, maxXM: hx, minZM: -hz, maxZM: hz, yawRad: 0}};
      const contact = sweepActorBoxes(point, point, body, obstacle);
      return !contact || contact.inside && contact.depth > 1e-8;
    });
  });
}

/** Widen only the selected ground-floor exterior opening. Door coordinates,
 * indexes, room joins and swing direction stay stable, so the proposal cannot
 * invent a new route through a private room or retarget a container/door key.
 * It deliberately does not move furnishings to hide an insufficient approach.
 */
export function proposeBuildingEntrance(before: BlueprintPlan, input: BuildingEntranceInput): BuildingEntranceResult {
  const side = input.sideClearanceM ?? 0.15, head = input.headClearanceM ?? 0.1;
  if (!Number.isFinite(side) || side < 0.1 || !Number.isFinite(head) || head < 0.05
    || !Number.isFinite(input.storeyHeightFt) || input.storeyHeightFt <= 0
    || !Array.isArray(input.bodies) || !input.bodies.length
    || input.bodies.some(b => !b || typeof b.id !== 'string' || !b.id.trim() || !b.footprint
      || ![b.heightM, b.footprint.minXM, b.footprint.maxXM,
      b.footprint.minZM, b.footprint.maxZM].every(Number.isFinite) || b.heightM <= 0
      || b.footprint.maxXM <= b.footprint.minXM || b.footprint.maxZM <= b.footprint.minZM))
    return {ok: false, reason: 'invalid-body-or-clearance'};
  if (new Set(input.bodies.map(b => b.id)).size !== input.bodies.length)
    return {ok: false, reason: 'invalid-body-or-clearance'};
  const floors = before.floors.filter(f => f.level === input.level);
  const door = floors.length === 1 && Number.isInteger(input.doorIndex) && input.doorIndex >= 0
    ? floors[0].doors[input.doorIndex] : undefined;
  if (input.level !== 0 || !door?.isEntry || door.a !== EXTERIOR || door.b === EXTERIOR
    || !floors[0].rooms.some(r => r.id === door.b) || door.swingInto !== door.b
    || ![door.x, door.y].every(Number.isFinite)
    || (door.axis === 'x' ? door.openDir.nx !== 0 || Math.abs(door.openDir.ny) !== 1
      : door.axis !== 'y' || door.openDir.ny !== 0 || Math.abs(door.openDir.nx) !== 1))
    return {ok: false, reason: 'invalid-entrance'};
  const requiredWidthM = Math.max(...input.bodies.map(b => b.footprint.maxXM - b.footprint.minXM)) + 2 * side;
  const requiredHeightM = Math.max(...input.bodies.map(b => b.heightM)) + head;
  const width = openingWidthFt(requiredWidthM);
  if (width === undefined) return {ok: false, reason: 'structural-bay-too-small'};
  if ((doorHeadHeightFt(input.storeyHeightFt) - SLAB_FT) * METERS_PER_FOOT < requiredHeightM)
    return {ok: false, reason: 'insufficient-headroom'};
  const previousWidth = doorClearWidthFt(door);
  if (width <= previousWidth) return {ok: false, reason: 'already-wide-enough'};
  const plan = structuredClone(before);
  plan.floors.find(f => f.level === input.level)!.doors[input.doorIndex].clearWidthFt = width;
  if (openingObstructed(plan, input)) return {ok: false, reason: 'opening-obstructed'};
  return {ok: true, proposal: {
    status: 'unadmitted', recipe: 'measured-entrance-v1', plan,
    sourcePlanSignature: buildingPlanSignature(before), planSignature: buildingPlanSignature(plan),
    openingRequirements: {storeyHeightFt: input.storeyHeightFt, sideClearanceM: side, headClearanceM: head},
    entrance: {level: input.level, doorIndex: input.doorIndex, previousWidthFt: previousWidth, widthFt: width},
    requiredWidthM, requiredHeightM, bodies: structuredClone([...input.bodies]),
    requiredChecks: ['approach-and-turn', 'threshold-and-support', 'door-sweep', 'furnished-inside-and-exit',
      'other-people-and-permissions', 'desktop-camera', 'saved-source-admission'],
  }};
}
