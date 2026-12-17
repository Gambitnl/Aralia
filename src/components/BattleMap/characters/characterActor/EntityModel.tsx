/**
 * @file EntityModel.tsx — the combat actor's body: a generated entity
 * (src/systems/entities3d) breathing in place, with combat action overlays
 * (lunge / recoil / cast rise / death fall) applied to its root.
 *
 * Replaces the box-primitive Humanoid/Beast/Dragon/Ooze/Aberration models.
 * The combat chrome (rings, badges, pips, nameplate) stays in CharacterActor;
 * this component owns only the body.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 28/10/2026, 23:02:13
 * Dependents: components/BattleMap/BattleMap3DGpuScene.tsx, components/BattleMap/characters/characterActor/CharacterBody.tsx, components/BattleMap/dungeon/DungeonCreatureFigure.tsx, components/BattleMap/dungeon/DungeonPartyFigure.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Vector3, type Object3D } from 'three';
import type { EntityBlueprint } from '@/systems/entities3d/types';
import { assembleEntity, gameGarmentOptions, type BodyTech } from '@/systems/entities3d/three/assembleEntity';
import { useWildkinEntityHandle } from '@/components/entities3d/useWildkinEntityHandle';
import type { LocomotionState } from '@/systems/entities3d/three/gaits';
import type { AnimationState } from './models';
import { combatOverlayPose } from './entityOverlays';
import {
  easeActorPose,
  type AppliedActorPose,
  type ControlPose,
} from '../../controlOptionPose';

interface EntityModelProps {
  blueprint: EntityBlueprint;
  animState: AnimationState;
  /** Live animation clock — a ref so per-frame time never goes stale. */
  animTimeRef: React.MutableRefObject<number>;
  /** G7 shared contract: sustained control-option pose (grovel/halt/…), eased
   * on per frame and eased back off when the directive expires. Null = base. */
  controlPose?: ControlPose | null;
  /** Hold the living body's current pose while Frozen (agora-f821.4).
   * Death still wins: `animState === 'death'` runs the normal fall. */
  holdPose?: boolean;
  /**
   * Render-backend hook: called ONCE with the freshly assembled root, before
   * it is mounted, so a caller can rebuild materials the backend cannot draw.
   *
   * This exists for the WebGPU battle scene, whose renderer cannot compile the
   * body's raw-GLSL ink outline and blob shadow and whose lightless scene would
   * draw the lit toon body black (see
   * `systems/entities3d/three/gpu/gpuMaterialSwap.ts`). It is a CALLBACK rather
   * than a `gpu` boolean on purpose: a boolean would force this file to import
   * `three/webgpu`, dragging the whole node renderer into the WebGL bundle that
   * every normal battle map loads.
   *
   * Must be referentially stable (module constant or `useCallback`) — a new
   * function identity rebuilds the body.
   */
  adaptMaterials?: (root: Object3D) => void;
  /** Local anatomy override: water can use the existing continuous tube path.
   * Omitted keeps every existing combat/town actor on its current defaults. */
  bodyTech?: BodyTech;
  /** Optional per-actor simulated cloth solver override (GG-694). When omitted,
   * battle actors keep their lightweight gameBodyOptions default with no cloth sim. */
  clothEngine?: import('../../../../systems/entities3d/three/assembleEntity').ClothEngine;
}

export const EntityModel: React.FC<EntityModelProps> = ({ blueprint, animState, animTimeRef, controlPose = null, holdPose = false, adaptMaterials, bodyTech, clothEngine }) => {
  // Tactical camera distance affords chunkier fields, and stationary tokens
  // don't need 60 Hz body rebuilds — a whole encounter must stay cheap.
  // Skinned by default (skeleton pivot flip 2026-08-18): a whole encounter of
  // actors at 2 draw calls per body instead of ~60 each.
  const fallbackHandle = useMemo(
    () => {
      // Enable live WebGL2 cloth on combat characters wearing cloaks, robes, hoods, tabards, or skirts.
      const garmentOrBodyOptions = gameGarmentOptions(blueprint, {
        nearLod: true,
        webGpu: Boolean(adaptMaterials),
        ...(clothEngine ? { clothEngine } : {}),
      });
      const assembled = assembleEntity(blueprint, {
        resolutionScale: 0.7,
        fieldUpdateHz: 10,
        ...garmentOrBodyOptions,
        ...(bodyTech ? {bodyTech} : {}),
      });
      // Backend adaptation happens here, not in an effect: the group is handed
      // to the renderer on this same commit, and a one-frame black body would
      // be visible on every actor spawn.
      adaptMaterials?.(assembled.group);
      return assembled;
    },
    [blueprint, adaptMaterials, bodyTech, clothEngine],
  );
  useEffect(() => {
    fallbackHandle.retain();
    return () => fallbackHandle.release();
  }, [fallbackHandle]);

  const { handle: wildkinHandle } = useWildkinEntityHandle({
    blueprint,
    fallbackHandle,
    adaptMaterials,
    enabled: bodyTech !== 'segments',
  });
  const handle = wildkinHandle ?? fallbackHandle;

  const loco = useRef<LocomotionState>({
    position: new Vector3(),
    heading: new Vector3(0, 0, 1),
    speed: 0,
  });
  const settledRef = useRef(false);
  // G7: the eased control-option pose lives in a ref so per-frame updates
  // allocate nothing; easeActorPose walks it toward the target (or back to
  // zero on expiry — the restore half of the contract).
  const appliedControlRef = useRef<AppliedActorPose>({ pitch: 0, yOffset: 0 });

  useEffect(() => {
    // leaving death (revive) unfreezes the corpse
    if (animState !== 'death') settledRef.current = false;
  }, [animState]);

  useFrame((state, delta) => {
    // Frozen hold (agora-f821.4): keep the last living body frame — no
    // breathing, gait, or action overlay — until the condition exits. Death
    // still takes precedence because `animState === 'death'` runs normally.
    if (holdPose && animState !== 'death') return;
    const pose = combatOverlayPose(animState, animTimeRef.current);
    // Death overrides any standing directive — a corpse does not grovel.
    const control = easeActorPose(
      appliedControlRef.current,
      animState === 'death' ? null : controlPose,
      delta,
    );
    handle.group.rotation.x = pose.pitch + control.pitch;
    handle.group.position.y = pose.yOffset + control.yOffset;
    if (pose.settled) {
      settledRef.current = true;
      return; // corpse is down — keep the last body frame, skip field rebuilds
    }
    if (!settledRef.current) {
      // Map BattleMap combat states onto Engine #6 / BipedDriver RPG poses while preserving lunge/recoil pitch.
      loco.current.speed = animState === 'walk' ? 1.4 : 0;
      loco.current.gesture =
        animState === 'cast_spell' ? 'spell_cast' :
        animState === 'attack_ranged' ? 'bow_shoot' :
        animState === 'hit_react' ? 'shield_block' :
        animState === 'attack_melee' ? 'dodge_evade' :
        undefined;
      handle.update(state.clock.elapsedTime, delta, loco.current);
    }
  });

  return <primitive object={handle.group} />;
};
