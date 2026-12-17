import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { Group, Vector3 } from 'three';
import type { RootState } from '@react-three/fiber';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocomotionState } from '@/systems/entities3d/three/gaits';
import OccupantFigure, { type OccupantMotionSignal } from '../OccupantFigure';
import { applyInteriorOccupantMotion } from '../InteriorOccupants';

const rig = vi.hoisted(() => ({
  frames: [] as Array<(state: { clock: { elapsedTime: number }; camera: { position: Vector3 } }, dt: number) => void>,
  resetPhase: (_phase: number) => {},
  foot: { x: 0, y: 0, z: 0 },
  lastSpeed: 0,
  steps: [] as number[],
}));

vi.mock('@react-three/fiber', () => ({ useFrame: (cb: typeof rig.frames[number]) => { rig.frames.push(cb); } }));
vi.mock('../webgpuWorldFlag', () => ({ isWebGpuWorldEnabled: () => false }));
vi.mock('@/components/entities3d/useWildkinEntityHandle', () => ({ useWildkinEntityHandle: () => ({ handle: null }) }));
vi.mock('@/systems/entities3d/three/assembleEntity', async () => {
  const { BipedDriver } = await import('@/systems/entities3d/three/gaits/bipedDriver');
  const { deriveFrame } = await import('@/systems/entities3d/types');
  const { Group } = await import('three');
  return {
    gameGarmentOptions: () => ({}),
    // Elide materials/meshes only; the fallback's actual biped math and emitted heel remain live.
    assembleEntity: () => {
      const driver = new BipedDriver(deriveFrame('biped', 5.5, 1, 1));
      rig.resetPhase = phase => driver.setPhase(phase);
      return {
        group: new Group(),
        retain() {},
        release() {},
        update(t: number, dt: number, locomotion: LocomotionState) {
          rig.lastSpeed = locomotion.speed;
          rig.steps.push(locomotion.residentGroundStepM ?? -1);
          driver.update(t, dt, locomotion);
          driver.buildBody({
            seg(id, x, y, z) {
              if (id === 'footL') rig.foot = { x, y, z };
            },
            ball() {},
          });
        },
      };
    },
  };
});

afterEach(() => {
  cleanup();
  rig.frames.length = 0;
  rig.lastSpeed = 0;
  rig.steps.length = 0;
});

function fixture() {
  const group = new Group();
  const motionRef: React.MutableRefObject<OccupantMotionSignal> = { current: { moving: false } };
  const rendered = render(<OccupantFigure occupantId={4} position={[0, 0, 0]} motionRef={motionRef} driveAfterAdmission />);
  const mounted = rendered.container.querySelector('group') as HTMLElement & { getWorldPosition: typeof group.getWorldPosition };
  // jsdom's host group carries the accepted parent Three group position.
  mounted.getWorldPosition = group.getWorldPosition.bind(group);
  let t = 0;
  return {
    tick(z: number | null, moving: boolean, dt = .1, rotationY = 0, y = 0, source = 'same-source') {
      // The real post-physics application receives accepted feet, never a path target.
      applyInteriorOccupantMotion(group, motionRef, z === null ? null : { position: { x: 0, y, z }, moving, rotationY }, dt, source);
      t += dt;
      const frame = { clock: { elapsedTime: t }, camera: { position: new Vector3(10, 3, 0) } };
      act(() => {
        rig.frames.at(-1)!(frame, dt); // Child must not double-pose after the owner.
        if (typeof motionRef.current.poseAfterAdmission !== 'function') throw Error('missing admitted pose consumer');
        motionRef.current.poseAfterAdmission(frame as RootState, dt);
      });
      return { worldHeelZ: group.position.z + rig.foot.z, rootZ: group.position.z, y: rig.foot.y, speed: rig.lastSpeed };
    },
  };
}

describe('actual fallback occupant gait receives admitted travel', () => {
  it.each([.30, 1.20])('holds a planted heel in world space at %s m/s', speed => {
    const f = fixture();
    f.tick(0, false);
    f.tick(speed * .10, true);
    // Compare entirely within left-foot stance, not an idle transition or toe swing.
    rig.resetPhase(.12);
    const start = f.tick(speed * .15, true, .05);
    const finish = f.tick(speed * .25, true);
    expect(finish.rootZ - start.rootZ).toBeCloseTo(speed * .10, 7);
    expect(Math.abs(finish.y - start.y)).toBeLessThan(.001);
    expect(Math.abs(finish.worldHeelZ - start.worldHeelZ)).toBeLessThan(.011);
  });

  it('does not turn a blocked, vertical-only or resumed-placement frame into a step', () => {
    const f = fixture();
    f.tick(0, false);
    for (let i=1;i<=3;i++) f.tick(i * .12, true);
    const speeds = [
      f.tick(.36, false).speed,
      f.tick(.36, true, .1, .6).speed,
      f.tick(.36, true, .1, .6, .2).speed,
      f.tick(null, true).speed,
      f.tick(6.7, true).speed,
    ];
    expect(speeds).toEqual([0, 0, 0, 0, 0]);
  });

  it('resets on a same-visible discontinuity, nonfinite sample and source swap', () => {
    const f = fixture();
    f.tick(0, false);
    expect(f.tick(.12, true).speed).toBeCloseTo(1.2);
    expect(f.tick(5, true).speed).toBe(0);
    expect(f.tick(5.12, true).speed).toBeCloseTo(1.2);
    expect(f.tick(Number.NaN, true).speed).toBe(0);
    expect(f.tick(5.24, true).speed).toBe(0);
    expect(f.tick(5.36, true).speed).toBeCloseTo(1.2);
    expect(f.tick(5.48, true, .1, 0, 0, 'next-source').speed).toBe(0);
    expect(f.tick(5.60, true, .1, 0, 0, 'next-source').speed).toBeCloseTo(1.2);
  });

  it('consumes each admitted step once across reduced pose cadence and varying speed', () => {
    const f = fixture();
    f.tick(0, false);
    f.tick(.12, true);
    rig.steps.length = 0;
    f.tick(.125, true, .016);
    f.tick(.139, true, .016);
    expect(rig.steps).toEqual([]);
    f.tick(.151, true, .016);
    expect(rig.steps).toHaveLength(1);
    expect(rig.steps[0]).toBeCloseTo(.031, 8);
    f.tick(.151, false);
    expect(rig.steps).toEqual([expect.closeTo(.031, 8), 0]);
  });
});
