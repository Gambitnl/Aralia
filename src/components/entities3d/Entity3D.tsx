/**
 * @file Entity3D.tsx — React Three Fiber wrapper around assembleEntity.
 *
 * Lives outside src/systems/entities3d on purpose (T15 / WP-REACT): the engine
 * tree must stay framework-free so it depends on three only. All real logic is
 * still in the framework-agnostic assembler; this component just owns the
 * handle's lifecycle and feeds it the frame clock.
 *
 * Called by: R3F scenes (Studio Forge screens, Aralia world/cast scenes)
 * Depends on: the engine assembler, gaits, toon, and blueprint types
 * @preservation The implementation now belongs to components/entities3d.
 * src/react remains the future package entry; its facade and the legacy
 * engine-path shim preserve every existing import and the React-free core.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 24/10/2026, 20:48:19
 * Dependents: react/Entity3D.tsx
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { SkeletonHelper, Vector3 } from 'three';
import type { EntityBlueprint } from '@/systems/entities3d/types';
import type { LocomotionState } from '@/systems/entities3d/three/gaits';
import { assembleEntity } from '@/systems/entities3d/three/assembleEntity';
import type { BodyTech } from '@/systems/entities3d/three/assembleEntity';
import type { EntityRenderMode } from '@/systems/entities3d/three/toon';
import { useWildkinEntityHandle } from './useWildkinEntityHandle';

export interface Entity3DProps {
  blueprint: EntityBlueprint;
  /** Walk in place (or along `walkCircleRadius`) instead of idling. */
  walking?: boolean;
  /** Gesture overlay (real-finger update): 'wave' raises the free hand,
   * extends the digits, and rocks it; 'wave_both' raises both hands.
   * Biped gaits only; others ignore it. */
  gesture?: 'wave' | 'wave_both';
  /** Ground speed while walking, m/s. */
  speed?: number;
  /** When set, the entity strolls a circle of this radius (showcase mode). */
  walkCircleRadius?: number;
  position?: [number, number, number];
  /** Face direction (radians around Y) when not circling. */
  yaw?: number;
  /**
   * Scale the soft-body field resolution for the camera distance where this
   * figure appears. Values below one keep groups of characters affordable.
   */
  resolutionScale?: number;
  /**
   * Rebuild the expensive soft-body surface at most this many times a second.
   * Gear, eyes, facing, and group movement still update every rendered frame.
   */
  fieldUpdateHz?: number;
  /** Draw solid (toon blob) or wireframe. Default: the global ENTITY_RENDER_MODE. */
  renderMode?: EntityRenderMode;
  /** Body construction (skeleton pivot slice 1): rigid segment meshes
   * (default) or the skinned skeleton body. Omitting it changes nothing. */
  bodyTech?: BodyTech;
  /** Skinned weight style (slice 3): 'rigid' segment-look default or
   * 'smooth' one-piece blended tubes. Only read when bodyTech is 'skinned'. */
  skinnedWeights?: 'rigid' | 'smooth';
  /** Worn cloth as shaped meshes ('rigid', default) or GPU cloth ('cloth',
   * needs bodyTech 'skinned' + skinnedWeights 'smooth'). Character
   * cloth+armor campaign, 2026-11-04: the forge A/B switch. */
  garments?: 'rigid' | 'cloth';
  /** Rebuild materials after assembly (for example the WebGPU world's swap of
   * the GLSL toon materials, ADR 0009). Keep its identity stable: a new
   * function rebuilds the body. */
  adaptMaterials?: (root: import('three').Object3D) => void;
  /** Draw a SkeletonHelper over the body. Only skinned bodies have bones;
   * on a segment body the helper finds none and nothing is drawn. */
  showBones?: boolean;
  /** PROTOTYPE (hero-style campaign slice A, 2026-08-18): hide every ink
   * shell so the forge can A/B the outline-free reference look against the
   * current look. Scene-level visibility only — the real outline opt-out is
   * slice B in the assembler. */
  heroStyle?: boolean;
  /** The painted ink outline (review toggle, 2026-08-22). Default on. */
  showOutline?: boolean;
  /** Suppress the procedural fallback body while an eligible Wildkin GLB loads (used in creator previews). */
  hideFallbackWhileWildkinLoads?: boolean;
  /** Fires when Wildkin initial model loading starts or completes. */
  onWildkinLoadingChange?: (loading: boolean) => void;
  /**
   * Optional elapsed milliseconds of this figure's per-frame `update` call
   * (gait, pose, chain builds, skinning, gear). A diagnostics surface such as
   * the Entity Forge perf module sums it across the cast; when omitted, the
   * clock read and callback cost nothing, so game surfaces are unchanged.
   */
  onFrameCost?: (ms: number) => void;
}

export function Entity3D({
  blueprint,
  walking = false,
  gesture,
  speed = 1.1,
  walkCircleRadius,
  position = [0, 0, 0],
  yaw = 0,
  resolutionScale,
  fieldUpdateHz,
  renderMode,
  bodyTech,
  skinnedWeights,
  garments,
  showBones = false,
  heroStyle = false,
  showOutline = true,
  adaptMaterials,
  hideFallbackWhileWildkinLoads = false,
  onWildkinLoadingChange,
  onFrameCost,
}: Entity3DProps) {
  // Keep the numeric performance settings as explicit dependencies. Callers
  // can tune a foreground hero differently from a conversational crowd
  // without rebuilding the handle merely because an options object changed.
  const fallbackHandle = useMemo(
    () => {
      const assembled = assembleEntity(blueprint, { resolutionScale, fieldUpdateHz, renderMode, bodyTech, skinnedWeights, garments });
      adaptMaterials?.(assembled.group);
      return assembled;
    },
    [blueprint, fieldUpdateHz, resolutionScale, renderMode, bodyTech, skinnedWeights, garments, adaptMaterials],
  );
  useEffect(() => {
    fallbackHandle.retain();
    return () => fallbackHandle.release();
  }, [fallbackHandle]);

  const { handle: maybeWildkin, isWildkinLoading } = useWildkinEntityHandle({
    blueprint,
    fallbackHandle,
    adaptMaterials,
    enabled: bodyTech !== 'segments' && renderMode !== 'wireframe',
  });
  const handle = maybeWildkin ?? fallbackHandle;
  // Wait for the async Wildkin GLB in opt-in preview surfaces so users don't see a momentary old-model flash.
  const hideMesh = Boolean(hideFallbackWhileWildkinLoads && isWildkinLoading);

  useEffect(() => {
    onWildkinLoadingChange?.(isWildkinLoading);
    return () => {
      onWildkinLoadingChange?.(false);
    };
  }, [isWildkinLoading, onWildkinLoadingChange]);

  // Bone overlay: the helper's line material depth-tests off by default, so
  // the skeleton reads through the flesh. It must ride the SCENE root — the
  // helper adopts its root's world matrix as its own local matrix, so a spot
  // under the entity group would apply the group transform twice.
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    if (!showBones) return;
    const helper = new SkeletonHelper(handle.group);
    if (helper.bones.length === 0) {
      helper.dispose();
      return;
    }
    scene.add(helper);
    return () => {
      scene.remove(helper);
      helper.dispose();
    };
  }, [handle, showBones, scene]);

  // Hero-style prototype: every ink shell's name ends in 'Outline'
  // (segOutline, partOutline, headOutline, skinnedOutline, skinnedChainOutline).
  // The outline toggle (2026-08-22) hides the same shells.
  useEffect(() => {
    if (!heroStyle && showOutline) return;
    const hidden: import('three').Object3D[] = [];
    handle.group.traverse((o) => {
      if (o.name.endsWith('Outline') && o.visible) {
        o.visible = false;
        hidden.push(o);
      }
    });
    return () => {
      for (const o of hidden) o.visible = true;
    };
  }, [handle, heroStyle, showOutline]);

  const loco = useRef<LocomotionState>({
    position: new Vector3(),
    heading: new Vector3(0, 0, 1),
    speed: 0,
  });
  const angle = useRef(Math.random() * Math.PI * 2);

  useFrame((state, dt) => {
    if (hideMesh) return;
    const t = state.clock.elapsedTime;
    const l = loco.current;
    l.speed = walking ? speed : 0;
    l.gesture = gesture;
    if (walking && walkCircleRadius && walkCircleRadius > 0) {
      angle.current += (speed / walkCircleRadius) * dt;
      const a = angle.current;
      handle.group.position.set(
        position[0] + Math.cos(a) * walkCircleRadius,
        position[1],
        position[2] + Math.sin(a) * walkCircleRadius,
      );
      // face the direction of travel
      handle.group.rotation.y = -a;
      l.heading.set(-Math.sin(a), 0, Math.cos(a));
    } else {
      handle.group.position.set(position[0], position[1], position[2]);
      handle.group.rotation.y = yaw;
      l.heading.set(Math.sin(yaw), 0, Math.cos(yaw));
    }
    const started = onFrameCost ? performance.now() : 0;
    handle.update(t, dt, l);
    if (onFrameCost) onFrameCost(performance.now() - started);
  });

  return hideMesh ? null : <primitive object={handle.group} />;
}
