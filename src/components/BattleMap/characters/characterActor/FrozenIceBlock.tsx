/**
 * @file characters/characterActor/FrozenIceBlock.tsx
 * The WebGL 3D combat view's Frozen encasement (task agora-f821.4).
 *
 * WHAT THIS IS: a translucent, lightly glowing block of ice around a frozen
 * combatant's generated body, plus crisp edge lines so the block reads at
 * tactical zoom. Size and position come from `frozenIceBounds` — the same
 * helper the WebGPU scene reads — and the component mounts inside the actor's
 * MODEL_SCALE group so both 3D paths use the same body-local dimensions.
 *
 * WHAT IT IS NOT: it owns no combat state and applies no condition. Mount and
 * unmount are driven by the shared `isFrozenCombatant` read in CharacterActor.
 * The condition chip and 2D combat-tile labels stay untouched so the ice is an
 * extra body-level cue, not a replacement for the existing readouts.
 */
import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Frame } from '@/systems/entities3d/types';
import {
  FROZEN_ICE_COLOR,
  FROZEN_ICE_EDGE_COLOR,
  FROZEN_ICE_OPACITY,
  frozenIceBounds,
} from './frozenVisual';

export interface FrozenIceBlockProps {
  frame: Frame;
}

export const FrozenIceBlock: React.FC<FrozenIceBlockProps> = ({ frame }) => {
  const bounds = useMemo(() => frozenIceBounds(frame), [frame]);
  const boxGeometry = useMemo(
    () => new THREE.BoxGeometry(bounds.width, bounds.height, bounds.depth),
    [bounds.width, bounds.height, bounds.depth],
  );
  const edgeGeometry = useMemo(() => new THREE.EdgesGeometry(boxGeometry), [boxGeometry]);

  useEffect(() => () => boxGeometry.dispose(), [boxGeometry]);
  useEffect(() => () => edgeGeometry.dispose(), [edgeGeometry]);

  return (
    <group position={[0, bounds.centerY, 0]} name="frozen-ice-block" data-testid="frozen-ice-block">
      <mesh geometry={boxGeometry}>
        <meshStandardMaterial
          color={FROZEN_ICE_COLOR}
          emissive={0x7dd3fc}
          emissiveIntensity={0.22}
          transparent
          opacity={FROZEN_ICE_OPACITY}
          roughness={0.08}
          metalness={0.08}
          depthWrite={false}
        />
      </mesh>
      <lineSegments geometry={edgeGeometry}>
        <lineBasicMaterial
          color={FROZEN_ICE_EDGE_COLOR}
          transparent
          opacity={0.85}
          depthWrite={false}
        />
      </lineSegments>
    </group>
  );
};
