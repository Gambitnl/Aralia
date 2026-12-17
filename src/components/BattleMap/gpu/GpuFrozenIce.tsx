/**
 * @file components/BattleMap/gpu/GpuFrozenIce.tsx
 * The WebGPU battle scene's Frozen encasement (task agora-f821.4).
 *
 * WHY A SEPARATE COMPONENT: the WebGPU scene rebuilds materials as unlit TSL
 * node materials because a lit `meshStandardMaterial` renders black in its
 * lightless scene (three #30044). This mounts the same box measured by
 * `frozenIceBounds` as transparent node materials, so both 3D render paths
 * show the same block at the same size.
 *
 * WHAT IT PRESERVES: like the WebGL twin it carries no combat state and
 * applies no condition. `CharacterToken` mounts it only while
 * `isFrozenCombatant` is true, passes the same hold flag to `EntityModel`, and
 * keeps the existing condition chips and death fade untouched.
 */
import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three/webgpu';
import { vec3 } from 'three/tsl';
import type { Frame } from '@/systems/entities3d/types';
import {
  FROZEN_ICE_COLOR,
  FROZEN_ICE_EDGE_COLOR,
  FROZEN_ICE_OPACITY,
  frozenIceBounds,
} from '../characters/characterActor/frozenVisual';

export interface GpuFrozenIceProps {
  frame: Frame;
}

export const GpuFrozenIce: React.FC<GpuFrozenIceProps> = ({ frame }) => {
  const bounds = useMemo(() => frozenIceBounds(frame), [frame]);
  const boxGeometry = useMemo(
    () => new THREE.BoxGeometry(bounds.width, bounds.height, bounds.depth),
    [bounds.width, bounds.height, bounds.depth],
  );
  const edgeGeometry = useMemo(() => new THREE.EdgesGeometry(boxGeometry), [boxGeometry]);

  const faceMaterial = useMemo(() => {
    const material = new THREE.MeshBasicNodeMaterial();
    const color = new THREE.Color(FROZEN_ICE_COLOR);
    material.colorNode = vec3(color.r, color.g, color.b);
    material.transparent = true;
    material.opacity = FROZEN_ICE_OPACITY;
    material.depthWrite = false;
    material.side = THREE.FrontSide;
    return material;
  }, []);

  const edgeMaterial = useMemo(() => {
    const material = new THREE.LineBasicNodeMaterial();
    const color = new THREE.Color(FROZEN_ICE_EDGE_COLOR);
    material.colorNode = vec3(color.r, color.g, color.b);
    material.transparent = true;
    material.opacity = 0.85;
    material.depthWrite = false;
    return material;
  }, []);

  useEffect(
    () => () => {
      boxGeometry.dispose();
      edgeGeometry.dispose();
      faceMaterial.dispose();
      edgeMaterial.dispose();
    },
    [boxGeometry, edgeGeometry, faceMaterial, edgeMaterial],
  );

  return (
    <group position={[0, bounds.centerY, 0]} data-testid="gpu-frozen-ice">
      <mesh geometry={boxGeometry} material={faceMaterial} />
      <lineSegments geometry={edgeGeometry} material={edgeMaterial} />
    </group>
  );
};

export default GpuFrozenIce;
