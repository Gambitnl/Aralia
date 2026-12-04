/** Only currently mounted bodies participate. This scene-local map is not a
 * population store and must never enter a save, worker packet or NPC memory.
 * DEV inspection takes detached frozen copies; it never lends out this map. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 11:08:12
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/PartyGroundActors.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/World3DScene.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {createContext} from 'react';
import type {ActorSpace,ActorBody} from './actorPersonalSpace';
import type {ResidentPoseLedger} from './residentPoseLedger';
export const ActorPersonalSpaceContext=createContext<ActorSpace|null>(null);
/** Accepted movement outlives a mounted model, while collision occupancy does
 * not. Neither context is serialized or permitted to relocate a saved player. */
export const ResidentPoseContext=createContext<ResidentPoseLedger|null>(null);

/** A detached observation of the movement owner's current bodies. Neither the
 * array nor a nested footprint grants write access to accepted feet or anatomy.
 * Preserve missing/invalid measurements: an inspection must not repair evidence. */
export type ActorSpaceSnapshot = readonly {
  readonly key:string;
  readonly body:Readonly<Omit<ActorBody,'footprint'>> & {
    readonly footprint?:Readonly<NonNullable<ActorBody['footprint']>>;
  };
}[];
export function readActorSpaceSnapshot(space:ReadonlyMap<string,ActorBody>):ActorSpaceSnapshot {
  return Object.freeze(Array.from(space,([key,body])=>Object.freeze({
    key,body:Object.freeze({...body,...(body.footprint?{footprint:Object.freeze({...body.footprint})}:{})}),
  })));
}
