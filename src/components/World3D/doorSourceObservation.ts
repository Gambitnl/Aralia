/** A reached door can preserve the original building before an inaccessible
 * interior is repaired. Existing door reach and permission rules still decide
 * whether the action is allowed. Observation grants no entry, goods or repair;
 * the normal append-only town reducer remains the authority for saving it. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 18:00:53
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {doorInteractionError} from './groundDoorInteraction';
import type {DoorBodies} from './doorBodyClearance';
import type {AvatarFootfall, FurnishingPick} from './groundFurnishingInteraction';
import type {BlueprintPlan} from '@/systems/worldforge/interior/blueprintTypes';
import {captureObservedBuildingSource, type ObservedBuildingSource} from '@/systems/worldforge/interior/buildingSource';

export function observeDoorUse(input: {
  plan: BlueprintPlan; pick: FurnishingPick; player: AvatarFootfall | null; open: boolean;
  privateRoomAccess?: ReadonlySet<string>; bodies?: DoorBodies | null;
  observation?: {
    registered: boolean;
    source: Parameters<typeof captureObservedBuildingSource>[0];
    mountedSignature: string | undefined;
  };
}): {error: string | null; source?: ObservedBuildingSource} {
  const error = doorInteractionError(input.plan, input.pick, input.player, input.open, input.privateRoomAccess, input.bodies);
  if (error) return {error};
  const observation = input.observation;
  // Legacy leaves without capture facts retain ordinary operation. A fresh
  // family cannot become established history while town registration is pending.
  if (!observation) return {error: null};
  // Pending observation must not trap someone behind an otherwise usable leaf.
  // Let the existing door action proceed, retaining no speculative household.
  if (!observation.registered) return {error: null};
  const source = observation.source, pick = input.pick, player = input.player!;
  if (source.plan !== input.plan || pick.siteId !== `wf-plot-${source.burgId}-${source.plotId}`
    || Math.hypot(source.position.xM-player.xM, source.position.yM-player.yM, source.position.zM-player.zM) > .001
    || source.site.xM !== pick.transform.groupX || source.site.zM !== pick.transform.groupZ
    || source.site.surfaceY !== pick.transform.surfaceY || source.site.rotationY !== pick.transform.rotationY
    || source.site.doorZSign !== pick.transform.doorZSign) return {error: 'The building no longer matches this reached door.'};
  try { return {error: null, source: captureObservedBuildingSource(source, observation.mountedSignature)}; }
  catch (error) { return {error: error instanceof Error ? error.message : 'This building source is unavailable.'}; }
}
