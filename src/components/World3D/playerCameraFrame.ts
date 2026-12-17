/** A camera-only return to accepted footing; no movement, discovery or time writes. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 06:19:03
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {SceneOrigin} from '@/systems/world3d/sceneOrigin';
import {worldToScene} from '@/systems/world3d/sceneOrigin';
import {resolveBuildingMotion} from './groundBuildingMotion';
import {groundSurfaceYM} from './terrain/groundSurfaceYM';
import type {CameraFrameRequest} from './FreeRoamCameraController';
import type {PlayerCameraSightline} from './playerCameraVisibility';
import type {ActorBody, ActorPoint} from './actorPersonalSpace';

export interface PlayerCameraRoom {siteId: string; level: number; roomId: number}
export interface PlayerCameraPartyRoomCandidate {id: string; position: {xM: number; zM: number; yM: number}; heightM?: number; room: PlayerCameraRoom | null}

/** Reuse a mounted measurement only at the accepted feet it describes. A stale
 * actor entry must not supply another person's or another floor's height. */
export function cameraBodyHeightAt(foot: ActorPoint | null | undefined, body: ActorBody | null | undefined): number | undefined {
  if (!foot || !body || ![foot.xM, foot.yM, foot.zM, body.xM, body.yM, body.zM, body.heightM].every(Number.isFinite)
    || body.heightM <= 0 || Math.hypot(foot.xM - body.xM, foot.yM - body.yM, foot.zM - body.zM) > .001) return undefined;
  return body.heightM;
}

/** Camera presentation scales from the former nominal human framing. Missing
 * measurements retain that legacy view; they are not a measured-body proof. */
export function cameraBodyFocusHeight(heightM?: number): number | null {
  const scale = heightM === undefined ? 1 : heightM / 1.8;
  return Number.isFinite(scale) && scale > 0 ? 1.15 * scale : null;
}

/** Keep only companions whose current source-qualified room matches the player. */
export function sameRoomCameraCompanions(playerRoom: PlayerCameraRoom | null,
  companions: readonly PlayerCameraPartyRoomCandidate[] = []): PlayerCameraPartyRoomCandidate[] {
  if (!playerRoom) return [];
  return companions.filter(member => member.room !== null && member.room.siteId === playerRoom.siteId
    && member.room.level === playerRoom.level && member.room.roomId === playerRoom.roomId
    && [member.position.xM, member.position.zM, member.position.yM].every(Number.isFinite));
}

export function playerCameraFrame(
  ground: GroundWorld | null | undefined,
  foot: {xM: number; zM: number; yM: number} | null,
  origin: SceneOrigin,
  nonce: number,
  sightline?: PlayerCameraSightline,
  partyRoom?: {player: PlayerCameraRoom | null; companions: readonly PlayerCameraPartyRoomCandidate[]},
  /** Current measured lead height, bound by the caller to these accepted feet. */
  bodyHeightM?: number,
): CameraFrameRequest | null {
  if (!ground || !foot || ![foot.xM, foot.zM, foot.yM].every(Number.isFinite)) return null;
  const leadFocusHeight = cameraBodyFocusHeight(bodyHeightM);
  if (leadFocusHeight === null) return null;
  const verticalScale = leadFocusHeight / 1.15;
  const party = sameRoomCameraCompanions(partyRoom?.player ?? null, partyRoom?.companions);
  const farthest = party.reduce((max, member) => Math.max(max,
    Math.hypot(member.position.xM - foot.xM, member.position.zM - foot.zM)), 0);
  // Keep room framing bounded; a large or stale separation falls back to the
  // ordinary player frame instead of turning a camera command into remote follow.
  const includeParty = !!sightline && party.length > 0 && farthest <= 12;
  const findFrame = (frameParty: boolean, sightline?: PlayerCameraSightline): CameraFrameRequest | null => {
    if (frameParty && party.some(member => cameraBodyFocusHeight(member.heightM) === null)) return null;
    // A mixed-height party needs each person's own torso ray and enough eye
    // height for the tallest measured member, still checked against real walls.
    const eyeScale = frameParty ? Math.max(verticalScale, ...party.map(member => (member.heightM ?? 1.8) / 1.8)) : verticalScale;
    const focusHeightM = frameParty ? (leadFocusHeight + party.reduce((sum, member) => sum + cameraBodyFocusHeight(member.heightM)!, 0)) / (party.length + 1) : leadFocusHeight;
    const focus = frameParty ? {xM: (foot.xM + party.reduce((sum, member) => sum + member.position.xM, 0)) / (party.length + 1),
      zM: (foot.zM + party.reduce((sum, member) => sum + member.position.zM, 0)) / (party.length + 1),
      yM: (foot.yM + party.reduce((sum, member) => sum + member.position.yM, 0)) / (party.length + 1)} : foot;
    const target = worldToScene(focus.xM, focus.zM, origin), targetY = focus.yM + focusHeightM;
    // Try nearby directions and indoor eye heights before shortening the arm.
    // Start wide, then try shorter arms inside cramped rooms. The played inn
    // had no clear wide arm but did admit a two-meter view of both people.
    // Retain room and body clearance, and keep a separation-based lower bound
    // so a distant companion cannot be squeezed behind a close camera.
    const partyRadius = frameParty ? Math.min(10, Math.max(6, farthest * .5 + 4)) : null;
    const radii = frameParty ? [partyRadius!, 4, 3, 2, 1.5].filter(radius => radius >= Math.max(1.5, farthest * .5 + 1))
      : sightline ? [6, 4, 3, 2, 1.5, 1, 0.65] : [6, 4, 2, 1.5];
    for (const radius of radii) for (const eyeHeight of (sightline ? [2.6, 1.85] : [2.6]).map(height => height * eyeScale)) for (let i = 0; i < 8; i++) {
      const angle = Math.PI / 4 + i * Math.PI / 4;
      const candidate = {xM: focus.xM + Math.cos(angle) * radius, zM: focus.zM + Math.sin(angle) * radius};
      if (!sightline && resolveBuildingMotion(ground, foot, candidate, foot.yM).blocked) continue;
      // The mounted sightline includes the actual drawn terrain, ceilings and
      // decks. An excavated room can lie beneath the old heightfield: raising
      // its eye above that discarded sheet would cross the real ceiling and
      // reject every indoor view. Try the indoor eye first. Retain a raised
      // outdoor candidate, but let the actual geometry reject it under a roof.
      // Callers without the mounted query keep the legacy terrain guard.
      const raisedEyeY = Math.max(focus.yM + eyeHeight, groundSurfaceYM(ground, candidate.xM, candidate.zM) + 1.5);
      const eyeYs = sightline ? [...new Set([focus.yM + eyeHeight, raisedEyeY])] : [raisedEyeY];
      for (const eyeY of eyeYs) {
        if (!Number.isFinite(eyeY)) continue;
        if (!sightline) {
          const steps = Math.ceil(radius / 0.5);
          let terrainBlocks = false;
          for (let step = 1; step <= steps; step++) {
            const t = step / steps;
            const height = groundSurfaceYM(ground, focus.xM + (candidate.xM - focus.xM) * t, focus.zM + (candidate.zM - focus.zM) * t);
            if (height + 0.2 >= targetY + (eyeY - targetY) * t) { terrainBlocks = true; break; }
          }
          if (terrainBlocks) continue;
        }
        const position = worldToScene(candidate.xM, candidate.zM, origin), eye: [number,number,number] = [position.x,eyeY,position.z];
        if (sightline?.([target.x,targetY,target.z],eye) != null) continue;
        // A clear midpoint and player do not prove the companion is readable.
        // Sample each matched body only during this explicit frame request; if
        // any qualified companion is hidden, try another bounded arm direction.
        if (frameParty && party.some(member => {
          const at = worldToScene(member.position.xM,member.position.zM,origin);
          return sightline!([at.x,member.position.yM+cameraBodyFocusHeight(member.heightM)!,at.z],eye,member.id) != null;
        })) continue;
        // Keep this explicit party arm out of the controller's lead-only live
        // wall-follow pass; that pass cannot preserve the companion check above.
        const leadFeet=worldToScene(foot.xM,foot.zM,origin);
        return {kind:frameParty ? 'party' : 'player',nonce,target:[target.x,targetY,target.z],position:eye,height:eyeY-targetY,
          footing:[leadFeet.x,foot.yM,leadFeet.z]};
      }
    }
    return null;
  };
  const solve = (query?: PlayerCameraSightline) => (includeParty ? findFrame(true, query) : null) ?? findFrame(false, query);
  return sightline?.withSynchronousSolve ? sightline.withSynchronousSolve(solve) : solve(sightline);
}
