/** Measures a doorway's turning apron using the same bodies and walking rules
 * as the live residents. The result is a source-bound geometry proposal, never
 * a door operation, permission grant, saved route replacement or accepted pose.
 * Existing street graphs consume its complete corners only after a separate
 * deliberate source admission. Only the supplied measured bodies are covered.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 08/11/2026, 03:24:14
 * Dependents: None (Orphan)
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { physicalResidentDoor } from '@/systems/worldforge/bridge/residentDoorRoutes';
import { siteDoorKey, siteOrientationFromQuad, sitePartScenePosition } from '@/systems/worldforge/bridge/sitePartTransform';
import type { Point } from '@/systems/worldforge/roster/agentPath';
import { canGroundBodyTurn, groundWalkHeight, isGroundFootingSupported, isGroundFootprintSupported, isValidGroundBodyFootprint, type GroundBodyFootprint, type GroundWalkSurfaces } from './groundBuildingMotion';
import { groundWaterMovementAt, GROUND_WATER_CONTACT_M } from './groundWaterMovement';
import { inspectGroundWaterFootprint } from '@/systems/worldforge/bridge/groundWaterSurfaceQuery';
import { stepCrowdGroundMotion, type CrowdGroundBody, type CrowdGroundPose } from './crowdGroundMotion';
import { actorSpaceOverlaps, canActorTurn, clipActorStep, type ActorSpace } from './actorPersonalSpace';
import { placeNewResidentStreetBody } from './residentStreetPlacement';

type Binding = { sourceIdentity: string; burgId: number; plotId: number };
export type DoorApproachBody = { key: string; body: CrowdGroundBody };
type Attempt = { apronM: number; bodyKey: string; reason: string };
type BodyProof = DoorApproachBody & { trace: CrowdGroundPose[]; legEnds: number[] };
export type ResidentDoorApproachResult = {
  kind: 'proposed'; sourceIdentity: string; burgId: number; plotId: number;
  buildingSignature: string; doorKey: string; approachFeet: Point[];
  openDoorKeys: string[]; bodyProofs: BodyProof[]; attempts: Attempt[];
} | { kind: 'refused'; reason: string; attempts: Attempt[] };

// Match the water walker's short movement intervals. Water now reads every
// overlapping published triangle; support remains center/corner sampled.
const FT = .3048, STEP_M = .04, MAX_LEG_STEPS = 1800;

/** sourceIdentity must come from the mounted source owner. It is retained for
 * the later full-signature admission check, not verified by this pure query.
 * The selected leaf must already be open in the supplied observed door state.
 * Static people are barriers throughout; no yielding or fictional door use is
 * simulated. Future movement must recheck these changing observations. */
export function proposeResidentDoorApproach(
  ground: GroundWorld, binding: Binding, bodies: readonly DoorApproachBody[],
  context: { doors: ReadonlySet<string>; people: ActorSpace | null; surfaces?: GroundWalkSurfaces },
): ResidentDoorApproachResult {
  const attempts: Attempt[] = [];
  const refuse = (reason: string): ResidentDoorApproachResult => ({ kind: 'refused', reason, attempts });
  if (!binding.sourceIdentity || !Number.isSafeInteger(binding.burgId) || !Number.isSafeInteger(binding.plotId)
    || !ground.boundsFeet || ![ground.boundsFeet.x, ground.boundsFeet.y].every(Number.isFinite)) return refuse('unbound-source');
  if (!bodies.length || new Set(bodies.map(b => b.key)).size !== bodies.length || bodies.some(b => !b.key)) return refuse('missing-or-duplicate-bodies');
  // A missing ledger is unknown occupancy, not an empty room. Require measured
  // footprints rather than silently switching a neighbor to a smaller proxy.
  if (!context.people || [...context.people.values()].some(p => {
    const f = p.footprint;
    return ![p.xM, p.zM, p.yM, p.heightM, p.radiusM, p.marginM ?? 0].every(Number.isFinite)
      || p.heightM <= 0 || p.radiusM <= 0 || (p.marginM ?? 0) < 0 || !f || !isValidGroundBodyFootprint(f)
      || p.radiusM + 1e-7 < Math.hypot(Math.max(Math.abs(f.minXM), Math.abs(f.maxXM)),
        Math.max(Math.abs(f.minZM), Math.abs(f.maxZM))) + (p.marginM ?? 0);
  })) return refuse('unmeasured-people');
  const id = `wf-plot-${binding.burgId}-${binding.plotId}`;
  const buildings = ground.buildings.filter(b => b.id === id);
  const towns = ground.townPlans?.filter(t => t.burgId === binding.burgId) ?? [];
  if (buildings.length !== 1 || towns.length !== 1 || !buildings[0].blueprintSignature) return refuse('ambiguous-source-building');
  const building = buildings[0], door = physicalResidentDoor(building);
  const entrance = towns[0].streetGraph?.plotEntrances.get(binding.plotId);
  const leaves = building.parts.filter(p => p.door?.id === door?.id && p.door?.level === 0);
  if (!door || !entrance || leaves.length !== 1) return refuse('missing-source-door-route');
  const leaf = leaves[0], d = leaf.door!, key = siteDoorKey(id, leaf);
  if ((d.axis === 'x' ? d.swingX !== 0 || Math.abs(d.swingZ) !== 1 : d.axis !== 'y' || d.swingZ !== 0 || Math.abs(d.swingX) !== 1)) return refuse('invalid-door-normal');
  if (!context.doors.has(key)) return refuse('source-door-closed');
  const bounds = ground.boundsFeet;
  const toMeters = ([x, z]: Point) => ({ xM: (x - bounds.x) * FT, zM: (z - bounds.y) * FT });
  const toFeet = (p: { xM: number; zM: number }): Point => [p.xM / FT + bounds.x, p.zM / FT + bounds.y];
  if (![...entrance.door, ...entrance.streetPoint].every(Number.isFinite)) return refuse('invalid-source-route');
  const origin = toMeters(entrance.door), street = toMeters(entrance.streetPoint);
  if (Math.hypot(origin.xM - building.xM - door.x, origin.zM - building.zM - door.z) > 1e-6
    || Math.hypot(origin.xM - street.xM, origin.zM - street.zM) < .01) return refuse('mismatched-source-route');
  const frame = { groupX: 0, groupZ: 0, surfaceY: 0, ...siteOrientationFromQuad(building.cornersM) };
  const outer = sitePartScenePosition({ ...leaf, x: leaf.x - d.swingX, z: leaf.z - d.swingZ }, frame);
  const nx = outer.x - door.x, nz = outer.z - door.z, yawRad = Math.atan2(nx, nz);
  const starts: CrowdGroundPose[] = [];
  for (const measured of bodies) {
    const start = placeNewResidentStreetBody(ground, { ...origin, yM: 0, yawRad }, measured.body,
      undefined, context.doors, context.surfaces, { key: measured.key, space: context.people });
    if (start.kind === 'refused') return refuse(`door:${measured.key}:${start.reason}`);
    starts.push(start.pose);
  }
  // This is a bounded apron experiment, not an unlimited search around homes.
  // Every candidate must work for every supplied body in both directions.
  for (let apronM = .5; apronM <= 3; apronM += .25) {
    const apron = { xM: origin.xM + nx * apronM, zM: origin.zM + nz * apronM };
    const goals = [apron, street, apron, origin];
    const proofs: BodyProof[] = [];
    for (let i = 0; i < bodies.length; i++) {
      const measured = bodies[i];
      const walked = walkRoundTrip(ground, starts[i], goals, measured, context);
      if (typeof walked === 'string') { attempts.push({ apronM, bodyKey: measured.key, reason: walked }); break; }
      proofs.push({ key: measured.key, body: structuredClone(measured.body), ...walked });
    }
    if (proofs.length === bodies.length) return { kind: 'proposed', ...binding,
      buildingSignature: building.blueprintSignature!, doorKey: key,
      approachFeet: [[...entrance.door], toFeet(apron), [...entrance.streetPoint]],
      openDoorKeys: [...context.doors].sort(), bodyProofs: proofs, attempts };
  }
  return refuse('no-qualified-apron-within-bound');
}

function dryFootprint(ground: GroundWorld, pose: CrowdGroundPose, body: CrowdGroundBody,
  footprint: GroundBodyFootprint, context: { doors: ReadonlySet<string>; surfaces?: GroundWalkSurfaces }): boolean {
  if(!isGroundFootprintSupported(ground,pose,footprint,context.doors,context.surfaces))return false;
  const water=inspectGroundWaterFootprint(ground,pose,footprint);
  if(water.status!=='valid'||water.surfaceY!==undefined&&water.surfaceY-pose.yM>GROUND_WATER_CONTACT_M)return false;
  const margin = footprint.marginM ?? 0, c = Math.cos(footprint.yawRad), s = Math.sin(footprint.yawRad);
  const points = [pose];
  for (const x of [footprint.minXM - margin, footprint.maxXM + margin])
    for (const z of [footprint.minZM - margin, footprint.maxZM + margin])
      points.push({ ...pose, xM: pose.xM + x * c + z * s, zM: pose.zM - x * s + z * c });
  return points.every(p => isGroundFootingSupported(ground, p, context.doors, context.surfaces)
    && groundWaterMovementAt(ground, p, body).mode === 'dry');
}

function walkRoundTrip(ground: GroundWorld, initial: CrowdGroundPose, goals: Array<{ xM: number; zM: number }>,
  measured: DoorApproachBody, context: { doors: ReadonlySet<string>; people: ActorSpace | null; surfaces?: GroundWalkSurfaces }):
  { trace: CrowdGroundPose[]; legEnds: number[] } | string {
  let pose = { ...initial };
  const trace = [{ ...pose }], legEnds: number[] = [], body = measured.body;
  for (const goal of goals) {
    let targetY: number;
    try { targetY = groundWalkHeight(ground, goal, context.doors, context.surfaces); }
    catch { return 'unresolved-support-layer'; }
    let reached = false;
    for (let step = 0; step < MAX_LEG_STEPS; step++) {
      const dx = goal.xM - pose.xM, dz = goal.zM - pose.zM, remaining = Math.hypot(dx, dz);
      if (remaining < .01) { reached = Math.abs(pose.yM - targetY) < .025; break; }
      const yaw = Math.atan2(dx, dz), footprint = { ...body.footprint, yawRad: pose.yawRad };
      const actor = { ...pose, radiusM: body.radiusM, heightM: body.standingHeightM, footprint };
      if (!canGroundBodyTurn(ground, pose, body.standingHeightM, footprint, yaw, context.doors, context.surfaces,
        f => dryFootprint(ground, pose, body, f, context))
        || !canActorTurn(pose, measured.key, actor, yaw, context.people!)) return 'turn-obstructed';
      const budget = Math.min(STEP_M, remaining);
      const target = { xM: pose.xM + dx * budget / remaining, zM: pose.zM + dz * budget / remaining };
      const moved = stepCrowdGroundMotion(ground, pose, target, budget, body, context.doors, context.surfaces);
      if (moved.turnBlocked || Math.hypot(moved.xM - target.xM, moved.zM - target.zM) > .01) return 'walk-obstructed';
      const movedActor = { ...actor, footprint: { ...footprint, yawRad: moved.yawRad } };
      if (clipActorStep(pose, moved, measured.key, movedActor, context.people!).blocked
        || actorSpaceOverlaps(moved, measured.key, movedActor, context.people!)) return 'person-obstructed';
      const next = { xM: moved.xM, zM: moved.zM, yM: moved.yM, yawRad: moved.yawRad };
      if (!dryFootprint(ground, next, body, movedActor.footprint, context)) return 'wet-or-unsupported-footprint';
      pose = next; trace.push({ ...pose });
    }
    if (!reached) return 'bounded-walk-limit-or-height-mismatch';
    legEnds.push(trace.length - 1);
  }
  return { trace, legEnds };
}
