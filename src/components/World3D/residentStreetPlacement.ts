/** First street placement belongs to a real journey, not its clock animation.
 * A newly observed commuter starts at that journey's original doorstep or its
 * adjoining source connector and walks its bends normally. A stationary task may use its source
 * sample. Neither case can select an overhead deck or repair an accepted save.
 * Both drawing models use this same measured-body admission before publishing
 * their first receipt. Failed placement stays explicit and can be retried when
 * the actual door or neighboring body changes; it never creates a wet person.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 03:31:23
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/residentDoorApproach.ts
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { groundResidentStreetRequest, type ResidentStreetObservation, type ResidentStreetCursor } from '@/systems/worldforge/bridge/groundAgentMotion';
import { groundWalkHeight, isGroundBodyClear, isGroundFootingSupported, isGroundFootprintSupported, isValidGroundBodyFootprint, type GroundWalkSurfaces } from './groundBuildingMotion';
import { groundWaterMovementAt, GROUND_WATER_CONTACT_M } from './groundWaterMovement';
import { inspectGroundWaterFootprint } from '@/systems/worldforge/bridge/groundWaterSurfaceQuery';
import type { CrowdGroundBody, CrowdGroundPose } from './crowdGroundMotion';
import { actorSpaceOverlaps, type ActorSpace } from './actorPersonalSpace';
import { residentStreetProgress } from './residentStreetProgress';

interface PlacementSource { burgId: number; memberId: string; observation: ResidentStreetObservation }
type Placement = { kind: 'ready'; pose: CrowdGroundPose; streetRoute?: ResidentStreetCursor }
  | { kind: 'refused'; reason: string };
const CLOSED_DOORS: ReadonlySet<string> = new Set();
const MAX_INITIAL_CONNECTOR_M = 3;
const INITIAL_STANCE_SPACING_M = .1524;

/** Call only when neither model nor the saved ledger has accepted feet. The
 * caller retains every existing pose, even an invalid one, and handles its
 * recovery separately. A source journey is not proof that its bridge works:
 * only the initial stance is admitted here; movement still checks every step.
 */
export function placeNewResidentStreetBody(
  ground: GroundWorld, sample: CrowdGroundPose, body: CrowdGroundBody,
  source?: PlacementSource, doors: ReadonlySet<string> = CLOSED_DOORS,
  surfaces?: GroundWalkSurfaces, neighbors?: { key: string; space: ActorSpace },
): Placement {
  if (!Number.isFinite(body.standingHeightM) || body.standingHeightM <= 0
    || !Number.isFinite(body.radiusM) || body.radiusM <= 0 || !isValidGroundBodyFootprint(body.footprint))
    return { kind: 'refused', reason: 'unmeasured-body' };
  const radius = Math.hypot(Math.max(Math.abs(body.footprint.minXM), Math.abs(body.footprint.maxXM)),
    Math.max(Math.abs(body.footprint.minZM), Math.abs(body.footprint.maxZM))) + (body.footprint.marginM ?? 0);
  if (body.radiusM + 1e-7 < radius) return { kind: 'refused', reason: 'incomplete-body-radius' };
  const request = source ? groundResidentStreetRequest(ground, source.burgId, source.memberId, source.observation) : null;
  if (request?.kind === 'refused') return request;
  const poses = [{ ...sample }];
  let route: readonly { xM: number; zM: number }[] | undefined;
  if (request?.kind === 'ready') {
    route = request.leg.route;
    const origin = route[0];
    if (!origin) return { kind: 'refused', reason: 'invalid-route' };
    const progress = residentStreetProgress(request.sourceKey, route, origin);
    if (progress.kind === 'refused') return progress;
    const next = route.find(p => Math.hypot(p.xM - origin.xM, p.zM - origin.zM) > 1e-9);
    const yawRad = next ? Math.atan2(next.xM - origin.xM, next.zM - origin.zM) : sample.yawRad;
    poses.splice(0, poses.length, { ...origin, yM: 0, yawRad });
    // A source waypoint can lie in a closed leaf. A NEW person may stand on
    // the same first doorstep-to-street connector, not in that leaf. Do not
    // search another street, choose a higher deck or pass any route corner.
    // The original first point stays unvisited until actual walking reaches it.
    if (next) {
      const length = Math.hypot(next.xM - origin.xM, next.zM - origin.zM);
      const limit = Math.min(MAX_INITIAL_CONNECTOR_M, length);
      for (let d = INITIAL_STANCE_SPACING_M; d <= limit + 1e-9; d += INITIAL_STANCE_SPACING_M)
        poses.push({ xM: origin.xM + (next.xM - origin.xM) * d / length,
          zM: origin.zM + (next.zM - origin.zM) * d / length, yM: 0, yawRad });
    }
  }
  let refused: Placement = { kind: 'refused', reason: 'invalid-source-point' };
  for (const pose of poses) {
    const stance = admitStance(ground, pose, body, doors, surfaces, neighbors);
    if (stance.kind === 'refused') {
      refused = stance;
      // A clear point beyond a flooded/unsupported gap is not this doorstep's
      // apron. Only a closed leaf or a standing obstruction may have a nearby
      // initial stance; never search through water or change support layers.
      if (['initial-water-contact','initial-footprint-unsupported','unresolved-support-layer'].includes(stance.reason)) break;
      continue;
    }
    if (request?.kind !== 'ready' || !route) return stance;
    const progress = residentStreetProgress(request.sourceKey, route, stance.pose);
    if (progress.kind === 'refused') return progress;
    return { ...stance, streetRoute: progress.cursor };
  }
  return refused;
}

function admitStance(ground: GroundWorld, pose: CrowdGroundPose, body: CrowdGroundBody,
  doors: ReadonlySet<string>, surfaces?: GroundWalkSurfaces,
  neighbors?: { key: string; space: ActorSpace }): Placement {
  if (![pose.xM, pose.zM, pose.yawRad].every(Number.isFinite)) return { kind: 'refused', reason: 'invalid-source-point' };
  // Begin on the source's local ground/floor support. groundWalkHeight uses
  // terrain as the fresh height hint; it cannot pick a distant overhead deck.
  // Replaced underground terrain instead requires an explicit layer owner.
  try { pose.yM = groundWalkHeight(ground, { xM: pose.xM, zM: pose.zM }, doors, surfaces); }
  catch { return { kind: 'refused', reason: 'unresolved-support-layer' }; }
  const footprint = { ...body.footprint, yawRad: pose.yawRad };
  const margin = footprint.marginM ?? 0, cos = Math.cos(pose.yawRad), sin = Math.sin(pose.yawRad);
  const points = [pose];
  for (const x of [footprint.minXM - margin, footprint.maxXM + margin])
    for (const z of [footprint.minZM - margin, footprint.maxZM + margin])
      points.push({ ...pose, xM: pose.xM + x * cos + z * sin, zM: pose.zM - x * sin + z * cos });
  // Point probes retain their original guards; the area query additionally
  // refuses replacement/support holes hidden between those probes.
  if (!isGroundFootprintSupported(ground,pose,footprint,doors,surfaces)
    || points.some(p => !isGroundFootingSupported(ground, p, doors, surfaces)))
    return { kind: 'refused', reason: 'initial-footprint-unsupported' };
  // A published wet patch may sit entirely between the center and corners.
  // Read its actual triangles over the full measured rectangle. This only
  // rejects a NEW stance; it never changes an already accepted body or layer.
  const water = inspectGroundWaterFootprint(ground, pose, footprint);
  if (water.status !== 'valid' || water.surfaceY !== undefined && water.surfaceY - pose.yM > GROUND_WATER_CONTACT_M)
    return { kind: 'refused', reason: 'initial-water-contact' };
  if (points.some(p => groundWaterMovementAt(ground, p, body).mode !== 'dry'))
    return { kind: 'refused', reason: 'initial-water-contact' };
  if (!isGroundBodyClear(ground, pose, body.standingHeightM, footprint, doors, surfaces))
    return { kind: 'refused', reason: 'initial-body-obstruction' };
  if (neighbors && actorSpaceOverlaps(pose, neighbors.key, { ...pose, radiusM: body.radiusM,
    heightM: body.standingHeightM, footprint }, neighbors.space))
    return { kind: 'refused', reason: 'initial-person-obstruction' };
  return { kind: 'ready', pose };
}
