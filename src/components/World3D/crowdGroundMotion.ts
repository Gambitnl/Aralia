/** One physical street step for either crowd or detailed resident ownership.
 * Schedules supply destinations, never accepted heights. The caller retains
 * this result across drawing passes and representation handoffs; sampling a
 * fresh schedule position must not bypass a refusal. No arrival or save repair
 * is performed here. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 10:43:14
 * Dependents: None (Orphan)
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { canGroundBodyTurn, isValidGroundBodyFootprint, type GroundWalkSurfaces } from './groundBuildingMotion';
import { resolveGroundWaterWalk, type GroundWaterProfile, type GroundWaterWalkBody } from './groundWaterMovement';

type Feet = { xM: number; zM: number; yM: number };
export interface CrowdGroundPose extends Feet { yawRad: number }
export interface CrowdGroundBody extends GroundWaterWalkBody {
  standingHeightM: number;
  /** Missing anatomy refuses immersion rather than granting assumed swimming. */
  mouthHeightM?: number;
}
const CLOSED_DOORS: ReadonlySet<string> = new Set();

export function stepCrowdGroundMotion(
  ground: GroundWorld, accepted: CrowdGroundPose, target: { xM: number; zM: number },
  movementBudgetM: number, body: CrowdGroundBody,
  doors: ReadonlySet<string> = CLOSED_DOORS, surfaces?: GroundWalkSurfaces,
  terrainPolicy?: GroundWaterProfile['terrainPolicy'],
) {
  // Unlike a legacy proxy caller, this contract requires an identified body.
  // Invalid measurements cannot silently acquire the solver's default size.
  if (!Number.isFinite(body.standingHeightM) || body.standingHeightM <= 0
    || !Number.isFinite(body.radiusM) || body.radiusM <= 0
    || !isValidGroundBodyFootprint(body.footprint) || !Number.isFinite(accepted.yawRad)) {
    throw new RangeError('Crowd movement requires finite measured body dimensions and facing');
  }
  const footprintRadius = Math.hypot(Math.max(Math.abs(body.footprint.minXM), Math.abs(body.footprint.maxXM)),
    Math.max(Math.abs(body.footprint.minZM), Math.abs(body.footprint.maxZM))) + (body.footprint.marginM ?? 0);
  // Nearby-solid selection must cover every measured corner as well as the
  // narrow-phase box. Reject mismatched inputs rather than shrink that box.
  if (body.radiusM + 1e-7 < footprintRadius) throw new RangeError('Crowd radius must contain its measured footprint');
  const dx = target.xM - accepted.xM, dz = target.zM - accepted.zM;
  const moving = Math.hypot(dx, dz) > 1e-9;
  const desiredYaw = moving ? Math.atan2(dx, dz) : accepted.yawRad;
  const footprint = { ...body.footprint, yawRad: accepted.yawRad };
  // Test the complete turn at the accepted support, including bridge solids.
  // A refused turn keeps facing; the same measured body may still sidestep.
  const turned = moving && Number.isFinite(movementBudgetM) && movementBudgetM > 0
    && canGroundBodyTurn(ground, accepted, body.standingHeightM, footprint, desiredYaw, doors, surfaces);
  const yawRad = turned ? desiredYaw : accepted.yawRad;
  const reached = resolveGroundWaterWalk(ground, accepted, target, movementBudgetM,
    { standingHeightM: body.standingHeightM, mouthHeightM: body.mouthHeightM, terrainPolicy },
    doors, surfaces, { radiusM: body.radiusM, footprint: { ...footprint, yawRad } });
  return { ...reached, yawRad, turnBlocked: moving && !turned && desiredYaw !== accepted.yawRad };
}
