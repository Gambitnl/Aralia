/**
 * @file EntityModel.frozenHold.test.tsx
 * Pins the per-frame pose hold/resume contract of EntityModel (task
 * agora-f821.4): holdPose skips the body/gait update while alive, normal
 * animation resumes when holdPose clears, and the death animation still runs
 * even if holdPose is set.
 */
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { EntityBlueprint } from '@/systems/entities3d/types';
import { EntityModel } from '../characterActor/EntityModel';

type FrameCallback = (state: { clock: { elapsedTime: number } }, delta: number) => void;

const mockState = vi.hoisted(() => ({
  frameCallback: null as FrameCallback | null,
  handle: null as null | {
    group: import('three').Group;
    update: ReturnType<typeof vi.fn>;
    retain: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  },
}));

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: FrameCallback) => {
    mockState.frameCallback = callback;
  },
}));

vi.mock('@/systems/entities3d/three/assembleEntity', async () => {
  const THREE = await import('three');
  return {
    gameGarmentOptions: () => ({}),
    assembleEntity: () => {
      const handle = {
        group: new THREE.Group(),
        update: vi.fn(),
        retain: vi.fn(),
        release: vi.fn(),
      };
      mockState.handle = handle;
      return handle;
    },
  };
});

vi.mock('@/components/entities3d/useWildkinEntityHandle', () => ({
  useWildkinEntityHandle: () => ({ handle: null }),
}));

const blueprint = {
  frame: {
    heightFt: 6,
    bulk: 1,
    headScale: 1,
    limbLengthFt: 2.88,
    armLengthFt: 2.52,
    shoulderWidthFt: 1.44,
    stanceWidthFt: 0.84,
  },
} as unknown as EntityBlueprint;

function tick(elapsedTime = 1, delta = 0.016) {
  expect(mockState.frameCallback).not.toBeNull();
  mockState.frameCallback!({ clock: { elapsedTime } }, delta);
}

describe('EntityModel Frozen pose hold', () => {
  beforeEach(() => {
    mockState.frameCallback = null;
    mockState.handle = null;
    vi.clearAllMocks();
  });

  it('holds the body pose while holdPose is set and resumes normal animation on exit', () => {
    const animTimeRef = { current: 0.4 };
    const { rerender } = render(
      <EntityModel blueprint={blueprint} animState="attack_melee" animTimeRef={animTimeRef} holdPose />,
    );
    const handle = mockState.handle!;

    tick();
    expect(handle.update).not.toHaveBeenCalled();
    expect(handle.group.rotation.x).toBe(0);
    expect(handle.group.position.y).toBe(0);

    rerender(
      <EntityModel
        blueprint={blueprint}
        animState="attack_melee"
        animTimeRef={animTimeRef}
        holdPose={false}
      />,
    );
    tick(1.016);
    expect(handle.update).toHaveBeenCalledTimes(1);
    expect(handle.group.rotation.x).toBeGreaterThan(0.3);
  });

  it('still runs the death animation at 0 HP even if holdPose is set', () => {
    const animTimeRef = { current: 0.4 };
    render(<EntityModel blueprint={blueprint} animState="death" animTimeRef={animTimeRef} holdPose />);
    const handle = mockState.handle!;

    tick(0.4);
    expect(handle.update).toHaveBeenCalledTimes(1);
    expect(handle.group.rotation.x).toBeLessThan(0);
  });
});
