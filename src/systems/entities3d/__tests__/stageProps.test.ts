// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Unit verification suite for Aralia's MotionBricks interactive 3D stage
//   props (`StagePropsManager`, 5 grounded prop meshes, spring-damper Training
//   Dummy physics) and hand-socket medieval weapons (`attachHeldPropsToCharacter`,
//   `clearHeldProps`, `resolveEffectiveHeldProp`).
//
// WHY IT EXISTS:
//   Prop scaling across stylized fantasy races (Gnome vs Human vs Goliath),
//   world-to-local impulse signs on rotated dummies, cooldown damping, and
//   repeated hand-socket weapon swaps can silently regress without fast math
//   checks. Running in pure Three.js under Vitest catches these without needing
//   WebGL or the Python GPU sidecar.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Tests `src/systems/entities3d/character/motionBricks/stageProps.ts` via
//   public exports from `src/systems/entities3d/character/index.ts`.
// ============================================================================

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SHOWCASE_FIXTURES,
  attachHeldPropsToCharacter,
  buildAnatomicalContract,
  clearHeldProps,
  computeSomaPositionScale,
  resolveEffectiveHeldProp,
  sampleCharacterMotionPose,
  StagePropsManager,
  type AnatomicalContract,
  type MotionBricksPropKind,
  type PropAttachableCharacter,
} from '../character';
import {
  buildPropColliderBoxes,
  computePropDistanceInfo,
  getEffectivePropColliders,
  resolveWeaponReachM,
} from '../character/motionBricks/stageProps';

// ============================================================================
// TEST HELPERS
// ============================================================================

function contractFor(fixtureId: string): AnatomicalContract {
  const fix = SHOWCASE_FIXTURES.find((f) => f.id === fixtureId);
  if (fix) {
    return buildAnatomicalContract(fix.raceId, fix.sex, fix.bodyOverrides, fix.seed);
  }
  return buildAnatomicalContract('human', 'male', {}, 1001);
}

function makeMockRigHost(fixtureId = 'A01'): {
  host: PropAttachableCharacter & { root: THREE.Group };
  handR: THREE.Bone;
  handL: THREE.Bone;
} {
  const contract = contractFor(fixtureId);
  const root = new THREE.Group();
  const handR = new THREE.Bone();
  handR.name = 'hand.R';
  const handL = new THREE.Bone();
  handL.name = 'hand.L';
  root.add(handR, handL);

  const boneByName = new Map<string, THREE.Bone>([
    ['hand.R', handR],
    ['hand.L', handL],
  ]);

  return {
    host: {
      contract,
      rig: { boneByName },
      root,
    },
    handR,
    handL,
  };
}

// ============================================================================
// PROP SCALING & GROUNDING TESTS
// ============================================================================

describe('StagePropsManager prop builders & race scaling', () => {
  const propSpecs: Array<{
    action: 'sit_stand' | 'jump_0_5m' | 'jump_0_75m' | 'duck_under';
    kind: MotionBricksPropKind;
    dims: [number, number, number];
    clearanceY?: number;
  }> = [
    { action: 'sit_stand', kind: 'chair', dims: [0.44, 0.4, 0.44] },
    { action: 'jump_0_5m', kind: 'crate_0_5m', dims: [0.7, 0.5, 0.68] },
    { action: 'jump_0_75m', kind: 'vault_wall_0_75m', dims: [1.9, 0.81, 0.28] },
    { action: 'duck_under', kind: 'archway_beam', dims: [1.8, 0.4, 0.48], clearanceY: 1.45 },
  ];

  it('spawns all 4 action props grounded at y=0 and scales linearly by 1/posScale across A01, A05, A08', () => {
    const a01 = contractFor('A01');
    const a05 = contractFor('A05'); // Gnome (shorter)
    const a08 = contractFor('A08'); // Goliath (taller)

    const s01 = 1 / computeSomaPositionScale(a01);
    const s05 = 1 / computeSomaPositionScale(a05);
    const s08 = 1 / computeSomaPositionScale(a08);
    expect(s05).toBeLessThan(s01);
    expect(s08).toBeGreaterThan(s01);

    const mgr = new StagePropsManager();
    for (const spec of propSpecs) {
      const p01 = mgr.setAutoPropFromResponse(a01, {
        kind: spec.kind,
        position: [0, 0, 1.5],
        yaw: 0,
        dimensions: spec.dims,
        clearance_y: spec.clearanceY,
      });
      expect(p01).not.toBeNull();
      p01!.group.updateMatrixWorld(true);
      const box01 = new THREE.Box3().setFromObject(p01!.group);
      expect(box01.min.y).toBeGreaterThanOrEqual(-0.01);
      expect(box01.min.y).toBeLessThanOrEqual(0.02);
      const h01 = box01.max.y - box01.min.y;

      const p05 = mgr.setAutoPropFromResponse(a05, {
        kind: spec.kind,
        position: [0, 0, 1.5],
        yaw: 0,
        dimensions: spec.dims,
        clearance_y: spec.clearanceY,
      });
      p05!.group.updateMatrixWorld(true);
      const h05 = new THREE.Box3().setFromObject(p05!.group).getSize(new THREE.Vector3()).y;

      const p08 = mgr.setAutoPropFromResponse(a08, {
        kind: spec.kind,
        position: [0, 0, 1.5],
        yaw: 0,
        dimensions: spec.dims,
        clearance_y: spec.clearanceY,
      });
      p08!.group.updateMatrixWorld(true);
      const h08 = new THREE.Box3().setFromObject(p08!.group).getSize(new THREE.Vector3()).y;

      expect(h05).toBeLessThan(h01);
      expect(h08).toBeGreaterThan(h01);
      expect(h08 / h01).toBeCloseTo(s08 / s01, 2);
      expect(h05 / h01).toBeCloseTo(s05 / s01, 2);
    }

    const dummy = mgr.setAutoCombatDummy(a08, { x: 0, z: 0 }, 0);
    dummy.group.updateMatrixWorld(true);
    const dummyBox = new THREE.Box3().setFromObject(dummy.group);
    expect(dummyBox.min.y).toBeGreaterThanOrEqual(-0.01);
    expect(dummyBox.min.y).toBeLessThanOrEqual(0.02);
    expect(dummy.scaleFactor).toBeCloseTo(s08, 3);

    const newKinds: MotionBricksPropKind[] = [
      'treasure_chest',
      'anvil_forge',
      'weapon_rack',
      'water_well',
      'campfire_hearth',
    ];
    for (const nk of newKinds) {
      const n01 = mgr.setAutoStageProp(a01, nk);
      n01.group.updateMatrixWorld(true);
      const b01 = new THREE.Box3().setFromObject(n01.group);
      expect(b01.min.y).toBeGreaterThanOrEqual(-0.01);
      expect(b01.min.y).toBeLessThanOrEqual(0.02);
      const nh01 = b01.max.y - b01.min.y;

      const n05 = mgr.setAutoStageProp(a05, nk);
      n05.group.updateMatrixWorld(true);
      const nh05 = new THREE.Box3().setFromObject(n05.group).getSize(new THREE.Vector3()).y;

      const n08 = mgr.setAutoStageProp(a08, nk);
      n08.group.updateMatrixWorld(true);
      const nh08 = new THREE.Box3().setFromObject(n08.group).getSize(new THREE.Vector3()).y;

      expect(nh05).toBeLessThan(nh01);
      expect(nh08).toBeGreaterThan(nh01);
      expect(nh08 / nh01).toBeCloseTo(s08 / s01, 2);
      expect(nh05 / nh01).toBeCloseTo(s05 / s01, 2);
    }

    mgr.dispose();
  });
});

// ============================================================================
// TRAINING DUMMY SPRING-DAMPER PHYSICS TESTS
// ============================================================================

describe('TrainingDummyPhysics recoil & damping', () => {
  it('transforms world hit impulses accurately at yaw=0 and yaw=pi/2, clamps tilt, and damps to rest', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();

    // Case 1: Dummy facing +Z (yaw = 0); strike traveling along +Z yields positive local Z -> positive angleX recoil.
    const d0 = mgr.setAutoCombatDummy(a01, { x: 0, z: 0 }, -Math.PI);
    expect(d0.yaw).toBeCloseTo(0, 3);
    mgr.triggerDummyHit(d0, 0, 1, 12);
    expect(d0.dummyPhysics?.hitCount).toBe(1);
    expect(d0.dummyPhysics?.velX).toBeGreaterThan(10);
    expect(Math.abs(d0.dummyPhysics?.velZ ?? 99)).toBeLessThan(1e-4);

    // Cooldown prevents instant re-trigger on next frame.
    mgr.triggerDummyHit(d0, 0, 1, 12);
    expect(d0.dummyPhysics?.hitCount).toBe(1);

    mgr.update(0.04);
    expect(d0.dummyPhysics!.angleX).toBeGreaterThan(0.1);
    expect(Math.abs(d0.dummyPhysics!.angleX)).toBeLessThanOrEqual(0.52);

    // Damps cleanly back toward upright rest over 2.5 seconds.
    for (let i = 0; i < 125; i += 1) {
      mgr.update(0.02);
    }
    const residualTilt = Math.hypot(d0.dummyPhysics!.angleX, d0.dummyPhysics!.angleZ);
    expect(residualTilt).toBeLessThan(0.01);

    // Case 2: Dummy facing +X (yaw = +pi/2); world strike along +X hits along dummy's local +Z axis.
    const d90 = mgr.setAutoCombatDummy(a01, { x: 0, z: 0 }, -Math.PI / 2);
    expect(d90.yaw).toBeCloseTo(Math.PI / 2, 3);
    mgr.triggerDummyHit(d90, 1, 0, 12);
    expect(d90.dummyPhysics?.velX).toBeGreaterThan(10);
    expect(Math.abs(d90.dummyPhysics?.velZ ?? 99)).toBeLessThan(1e-4);

    mgr.dispose();
  });
});

// ============================================================================
// HELD WEAPON ATTACHMENT & AUTO-RESOLUTION TESTS
// ============================================================================

describe('Held medieval weapons & hand socket attachment', () => {
  it('resolves Auto weapons selectively for combat & prop presets and honors explicit weapon overrides', () => {
    expect(resolveEffectiveHeldProp('auto', 'combat_attack')).toBe('sword');
    expect(resolveEffectiveHeldProp('auto', 'combat_quickstep')).toBe('sword');
    expect(resolveEffectiveHeldProp('auto', 'equip_weapon_rack')).toBe('sword');
    expect(resolveEffectiveHeldProp('auto', 'forge_hammer')).toBe('hammer');
    expect(resolveEffectiveHeldProp('auto', 'sit_stand')).toBe('none');
    expect(resolveEffectiveHeldProp('auto', 'walk_clip')).toBe('none');
    expect(resolveEffectiveHeldProp('axe', 'walk_clip')).toBe('axe');
    expect(resolveEffectiveHeldProp('hammer', 'walk_clip')).toBe('hammer');
    expect(resolveEffectiveHeldProp('none', 'combat_attack')).toBe('none');
  });

  it('attaches right-hand weapons (including Blacksmith War Hammer) and left-hand buckler cleanly', () => {
    const { host, handR, handL } = makeMockRigHost('A01');

    attachHeldPropsToCharacter(host, 'sword');
    expect(handR.children.map((c) => c.name)).toEqual(['engine6:heldProp:R']);
    expect(handL.children).toHaveLength(0);

    attachHeldPropsToCharacter(host, 'sword_buckler');
    expect(handR.children.map((c) => c.name)).toEqual(['engine6:heldProp:R']);
    expect(handL.children.map((c) => c.name)).toEqual(['engine6:heldProp:L']);

    attachHeldPropsToCharacter(host, 'axe');
    expect(handR.children.map((c) => c.name)).toEqual(['engine6:heldProp:R']);
    expect(handL.children).toHaveLength(0);

    attachHeldPropsToCharacter(host, 'hammer');
    expect(handR.children.map((c) => c.name)).toEqual(['engine6:heldProp:R']);
    expect(handL.children).toHaveLength(0);

    attachHeldPropsToCharacter(host, 'staff');
    expect(handR.children.map((c) => c.name)).toEqual(['engine6:heldProp:R']);
    expect(handL.children).toHaveLength(0);

    clearHeldProps(host);
    expect(handR.children).toHaveLength(0);
    expect(handL.children).toHaveLength(0);
  });
});

// ============================================================================
// COURTYARD LAYOUT, NEAREST-PROP PICKING & REACTIVE STATION PHYSICS TESTS
// ============================================================================

describe('Interactive Courtyard layout & spatial picking', () => {
  it('spawns all 10 distinct interactive courtyard props and resolves nearest prop & entry points', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();
    mgr.setMode('courtyard');
    mgr.setupCourtyard(a01);

    const props = mgr.getProps();
    expect(props).toHaveLength(10);
    const kinds = new Set(props.map((p) => p.kind));
    expect(kinds).toEqual(
      new Set([
        'training_dummy',
        'chair',
        'crate_0_5m',
        'vault_wall_0_75m',
        'archway_beam',
        'treasure_chest',
        'anvil_forge',
        'weapon_rack',
        'water_well',
        'campfire_hearth',
      ]),
    );

    const chair = props.find((p) => p.kind === 'chair')!;
    const nearChair = mgr.findNearestProp(chair.position[0] + 0.3, chair.position[2] - 0.2, 2.5);
    expect(nearChair?.id).toBe(chair.id);

    const chest = props.find((p) => p.kind === 'treasure_chest')!;
    const chestInfo = computePropDistanceInfo(chest, chest.position[0] + 1.0, chest.position[2]);
    expect(chestInfo.entryPointXZ.x).toBeCloseTo(
      chest.position[0] + Math.sin(chest.yaw) * 0.80 * chest.scaleFactor,
      2,
    );

    const well = props.find((p) => p.kind === 'water_well')!;
    const wellInfo = computePropDistanceInfo(well, well.position[0] + 1.1, well.position[2] + 1.1);
    expect(wellInfo.entryPointXZ.x).toBeCloseTo(
      well.position[0] + Math.sin(well.yaw) * 0.95 * well.scaleFactor,
      2,
    );

    const farAway = mgr.findNearestProp(40, -40, 2.5);
    expect(farAway).toBeNull();

    mgr.clearProps();
    expect(mgr.getSnapshot().activePropCount).toBe(0);
    mgr.dispose();
  });

  it('drives reactive lid, anvil sparks, weapon rack shudder, well crank lift, and campfire flame surge', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();
    mgr.setMode('courtyard');
    mgr.setupCourtyard(a01);

    const chest = mgr.getProps().find((p) => p.kind === 'treasure_chest')!;
    const anvil = mgr.getProps().find((p) => p.kind === 'anvil_forge')!;
    const rack = mgr.getProps().find((p) => p.kind === 'weapon_rack')!;
    const well = mgr.getProps().find((p) => p.kind === 'water_well')!;
    const fire = mgr.getProps().find((p) => p.kind === 'campfire_hearth')!;

    // Trigger all 5 new stations and advance simulation ticks.
    mgr.triggerChestOpen(chest, 1.0);
    mgr.triggerAnvilStrike(anvil, 8.0);
    mgr.triggerWeaponRackDraw(rack);
    mgr.triggerWellCrank(well, 1.5);
    mgr.triggerCampfireStoke(fire);

    for (let i = 0; i < 15; i += 1) {
      mgr.update(0.03);
    }

    const openSnap = mgr.getSnapshot();
    expect(openSnap.chestOpens).toBe(1);
    expect(chest.chestPhysics!.lidAngle).toBeLessThan(-0.95);
    expect(openSnap.chestLidAngleRad).toBeGreaterThan(0.95);
    expect(openSnap.anvilHits).toBe(1);
    expect(anvil.anvilPhysics!.billetHeat).toBeGreaterThan(0.7);
    expect(openSnap.weaponRackDraws).toBe(1);
    expect(openSnap.wellCranks).toBe(1);
    expect(well.wellPhysics!.crankAngle).toBeGreaterThan(1.0);
    expect(openSnap.wellBucketLift01).toBeGreaterThan(0.25);
    expect(openSnap.campfireStokes).toBe(1);
    expect(fire.campfirePhysics!.flameGroup.scale.y).toBeGreaterThan(1.0);

    // Let chest auto-close timer expire and confirm lid closes smoothly.
    for (let i = 0; i < 60; i += 1) {
      mgr.update(0.03);
    }
    expect(Math.abs(chest.chestPhysics!.lidAngle)).toBeLessThan(0.15);

    mgr.dispose();
  });
});

// ============================================================================
// DISTANCE AWARENESS, LOOKAHEAD PROBE & WEAPON REACH TESTS
// ============================================================================

describe('Distance awareness, lookahead probing & weapon-reach standoff', () => {
  it('computes exact OBB surface distance, side-aware entry points, and forward lookahead probe hits', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();
    mgr.setMode('courtyard');
    mgr.setupCourtyard(a01);

    const crate = mgr.getProps().find((p) => p.kind === 'crate_0_5m')!;
    const chair = mgr.getProps().find((p) => p.kind === 'chair')!;
    const wall = mgr.getProps().find((p) => p.kind === 'vault_wall_0_75m')!;

    // Character standing 0.30m outside the crate's +Z face along its local Z axis.
    const halfD = crate.dimensions[2] * 0.5;
    const fx = Math.sin(crate.yaw);
    const fz = Math.cos(crate.yaw);
    const testX = crate.position[0] + fx * (halfD + 0.30);
    const testZ = crate.position[2] + fz * (halfD + 0.30);
    const yawFacingCrate = Math.atan2(crate.position[0] - testX, crate.position[2] - testZ);
    const crateInfo = computePropDistanceInfo(crate, testX, testZ, yawFacingCrate, 1.5);
    expect(crateInfo.surfaceDistM).toBeCloseTo(0.30, 2);
    expect(crateInfo.centerDistM).toBeCloseTo(halfD + 0.30, 2);
    expect(crateInfo.inLookaheadProbe).toBe(true);
    expect(Math.abs(crateInfo.bearingRad)).toBeLessThan(0.05);

    // Chair entry point stays strictly in front (+0.65m along yaw) even from behind the backrest.
    const chairFx = Math.sin(chair.yaw);
    const chairFz = Math.cos(chair.yaw);
    const behindChair = computePropDistanceInfo(
      chair,
      chair.position[0] - chairFx * 1.2,
      chair.position[2] - chairFz * 1.2,
      0,
      1.4,
    );
    expect(behindChair.entryPointXZ.x).toBeCloseTo(chair.position[0] + chairFx * 0.65 * chair.scaleFactor, 2);
    expect(behindChair.entryPointXZ.z).toBeCloseTo(chair.position[2] + chairFz * 0.65 * chair.scaleFactor, 2);

    // Bidirectional wall picks nearest normal face entry point on either side (+normal vs -normal).
    const wFx = Math.sin(wall.yaw);
    const wFz = Math.cos(wall.yaw);
    const frontWall = computePropDistanceInfo(wall, wall.position[0] + wFx * 1.6, wall.position[2] + wFz * 1.6);
    const backWall = computePropDistanceInfo(wall, wall.position[0] - wFx * 1.6, wall.position[2] - wFz * 1.6);
    expect(frontWall.entryDistM).toBeLessThan(0.6);
    expect(backWall.entryDistM).toBeLessThan(0.6);
    expect(Math.hypot(frontWall.entryPointXZ.x - backWall.entryPointXZ.x, frontWall.entryPointXZ.z - backWall.entryPointXZ.z)).toBeGreaterThan(2.0);

    mgr.dispose();
  });

  it('prioritizes props inside the forward lookahead probe and deflects blind patrol headings', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();
    const crate = mgr.spawnProp({
      id: 'crate:ahead',
      kind: 'crate_0_5m',
      position: [0, 0, 1.35],
      yaw: 0,
      dimensions: [0.95, 0.5, 0.72],
    });
    mgr.spawnProp({
      id: 'chair:behind',
      kind: 'chair',
      position: [0, 0, -1.05],
      yaw: 0,
      dimensions: [0.56, 0.47, 0.54],
    });

    // Character faces +Z at origin: crate ahead is inside the lookahead probe and wins despite slightly greater distance.
    const picked = mgr.findNearestProp(0, 0, 2.8, 0, 1.4);
    expect(picked?.id).toBe(crate.id);
    const snap = mgr.getSnapshot();
    expect(snap.nearestPropId).toBe(crate.id);
    expect(snap.nearestInProbe).toBe(true);
    expect(snap.nearestSurfaceDistM).toBeCloseTo(1.35 - 0.36, 2);

    // Straight heading (+Z = 0 rad) into the crate deflects strongly around the flank.
    const deflected = mgr.deflectHeadingAroundProps(0, 0, 0, 1.6);
    expect(Math.abs(deflected)).toBeGreaterThan(0.45);

    // Parallel heading well off to the side stays completely unaltered.
    const clearHeading = mgr.deflectHeadingAroundProps(2.5, 0, 0, 1.6);
    expect(clearHeading).toBeCloseTo(0, 5);

    mgr.dispose();
  });

  it('scales weapon reach and places auto combat dummy at weapon-appropriate standoffs across races', () => {
    const human = contractFor('A01');
    const gnome = contractFor('A05');

    const fists = resolveWeaponReachM('none', human);
    const hammer = resolveWeaponReachM('hammer', human);
    const axe = resolveWeaponReachM('axe', human);
    const sword = resolveWeaponReachM('sword', human);
    const staff = resolveWeaponReachM('staff', human);
    expect(staff.optimalStandoffM).toBeGreaterThan(sword.optimalStandoffM);
    expect(sword.optimalStandoffM).toBeGreaterThan(axe.optimalStandoffM);
    expect(axe.optimalStandoffM).toBeGreaterThan(hammer.optimalStandoffM);
    expect(hammer.optimalStandoffM).toBeGreaterThan(fists.optimalStandoffM);

    const staffGnome = resolveWeaponReachM('staff', gnome);
    expect(staffGnome.optimalStandoffM).toBeLessThan(staff.optimalStandoffM * 0.8);

    const mgr = new StagePropsManager();
    const dummyStaff = mgr.setAutoCombatDummy(human, { x: 0, z: 0 }, 0, 'staff');
    const dummyFists = mgr.setAutoCombatDummy(human, { x: 0, z: 0 }, 0, 'none');
    expect(dummyStaff.position[2]).toBeGreaterThan(dummyFists.position[2] + 0.35);

    mgr.dispose();
  });
});

// ============================================================================
// 3D ANTI-PASSTHROUGH & PHYSICAL COLLISION RESPONSE TESTS
// ============================================================================

function makeCollisionRigHost(fixtureId = 'A01'): {
  host: PropAttachableCharacter & { root: THREE.Group };
  hips: THREE.Bone;
  head: THREE.Bone;
} {
  const contract = contractFor(fixtureId);
  const root = new THREE.Group();
  const boneByName = new Map<string, THREE.Bone>();

  for (const j of contract.joints) {
    const b = new THREE.Bone();
    b.name = j.name;
    b.position.set(j.localOffset[0], j.localOffset[1], j.localOffset[2]);
    boneByName.set(j.name, b);
    if (!j.parent) {
      root.add(b);
    } else {
      const parentBone = boneByName.get(j.parent);
      (parentBone ?? root).add(b);
    }
  }
  root.updateMatrixWorld(true);

  return {
    host: {
      contract,
      rig: { boneByName },
      root,
    },
    hips: boneByName.get('hips')!,
    head: boneByName.get('head')!,
  };
}

describe('Real-time 3D anti-passthrough & object collision response', () => {
  it('prevents the character from passing through solid props and triggers physical collision & recoil', () => {
    const { host, hips } = makeCollisionRigHost('A01');
    const restHipY = host.contract.jointMap['hips']!.worldPos[1];
    const restHipZ = host.contract.jointMap['hips']!.worldPos[2];

    const mgr = new StagePropsManager();

    // 1. Crate at (0, 0, 2.0): drive character straight from z = 0.0 -> z = 3.2 in steps.
    const crate = mgr.spawnProp({
      id: 'col:crate',
      kind: 'crate_0_5m',
      position: [0, 0, 2.0],
      yaw: 0,
      dimensions: [0.9, 0.5, 0.72],
    });
    expect(crate.colliders).toHaveLength(1);

    let maxReachedZ = -Infinity;
    for (let step = 0; step <= 25; step += 1) {
      hips.position.set(0, restHipY, restHipZ + step * 0.14);
      mgr.update(0.033, host, 'none');
      const w = new THREE.Vector3();
      hips.getWorldPosition(w);
      maxReachedZ = Math.max(maxReachedZ, w.z - restHipZ);
    }

    // Crate front face is 2.0 - 0.36 = 1.64; with ~0.20m body radius, torso cannot reach past ~1.46m or cross z = 2.0.
    expect(maxReachedZ).toBeLessThan(1.52);
    const crateSnap = mgr.getSnapshot();
    expect(crateSnap.totalCollisions).toBeGreaterThan(0);
    expect(crateSnap.lastCollidedPropId).toBe('col:crate');
    expect(crateSnap.characterRecoilRad).toBeGreaterThan(0);
    expect(Math.hypot(crate.contactPhysics.angleX, crate.contactPhysics.angleZ)).toBeGreaterThan(0);

    // 2. Chair approached from behind its backrest (-Z -> +Z at yaw=0): blocked cleanly behind backrest.
    mgr.clearProps();
    mgr.spawnProp({
      id: 'col:chair',
      kind: 'chair',
      position: [0, 0, 2.0],
      yaw: 0,
      dimensions: [0.56, 0.47, 0.54],
    });
    let chairMaxZ = -Infinity;
    for (let step = 0; step <= 25; step += 1) {
      hips.position.set(0, restHipY, restHipZ + step * 0.14);
      mgr.update(0.033, host, 'none');
      const w = new THREE.Vector3();
      hips.getWorldPosition(w);
      chairMaxZ = Math.max(chairMaxZ, w.z - restHipZ);
    }
    expect(chairMaxZ).toBeLessThan(1.75);
    expect(mgr.getSnapshot().totalCollisions).toBeGreaterThan(0);

    // 3. Body bump into Training Dummy triggers both collision count & dummy spring recoil (`dummyHits >= 1`).
    mgr.clearProps();
    mgr.spawnProp({
      id: 'col:dummy',
      kind: 'training_dummy',
      position: [0, 0, 2.0],
      yaw: Math.PI,
      dimensions: [0.88, 1.72, 0.56],
    });
    let dummyMaxZ = -Infinity;
    for (let step = 0; step <= 25; step += 1) {
      hips.position.set(0, restHipY, restHipZ + step * 0.14);
      mgr.update(0.033, host, 'none');
      const w = new THREE.Vector3();
      hips.getWorldPosition(w);
      dummyMaxZ = Math.max(dummyMaxZ, w.z - restHipZ);
    }
    const dummySnap = mgr.getSnapshot();
    expect(dummyMaxZ).toBeLessThan(1.70);
    expect(dummySnap.dummyHits).toBeGreaterThanOrEqual(1);
    expect(dummySnap.dummyTiltRad).toBeGreaterThan(0);

    // 4. Archway stone pillar collider dimensions build cleanly for both pillars + overhead beam.
    const archCols = buildPropColliderBoxes('col:arch', 'archway_beam', [1.8, 0.4, 0.48], 1.45, 1);
    expect(archCols.map((c) => c.part)).toEqual(['pillar_left', 'pillar_right', 'overhead_beam']);

    mgr.dispose();
  });

  it('blocks upright head collision against the overhead archway beam while allowing crouched passage', () => {
    const { host, hips } = makeCollisionRigHost('A01');
    const restHipY = host.contract.jointMap['hips']!.worldPos[1];
    const restHipZ = host.contract.jointMap['hips']!.worldPos[2];
    const mgr = new StagePropsManager();

    mgr.spawnProp({
      id: 'col:archway',
      kind: 'archway_beam',
      position: [0, 0, 2.0],
      yaw: 0,
      dimensions: [1.8, 0.4, 0.48],
      clearanceY: 1.45,
    });

    // Walking upright (crown ~1.75m > 1.45m beam clearance) must block before passing under beam.
    let uprightMaxZ = -Infinity;
    for (let step = 0; step <= 25; step += 1) {
      hips.position.set(0, restHipY, restHipZ + step * 0.14);
      mgr.update(0.033, host, 'none');
      const w = new THREE.Vector3();
      hips.getWorldPosition(w);
      uprightMaxZ = Math.max(uprightMaxZ, w.z - restHipZ);
    }
    expect(uprightMaxZ).toBeLessThan(1.75);
    expect(mgr.getSnapshot().totalCollisions).toBeGreaterThan(0);
    expect(mgr.getSnapshot().lastCollidedPropId).toBe('col:archway');

    // Reset and walk while crouched (crown ~1.30m < 1.45m): passes straight through from z=0 to z=3.5m.
    mgr.resetCollisionTracking();
    const crouchedHipY = restHipY - 0.48;
    let crouchedMaxZ = -Infinity;
    for (let step = 0; step <= 25; step += 1) {
      hips.position.set(0, crouchedHipY, restHipZ + step * 0.14);
      mgr.update(0.033, host, 'none');
      const w = new THREE.Vector3();
      hips.getWorldPosition(w);
      crouchedMaxZ = Math.max(crouchedMaxZ, w.z - restHipZ);
    }
    expect(crouchedMaxZ).toBeGreaterThan(3.0);

    mgr.dispose();
  });

  it('builds compound sub-volumes, shifts open chest lid behind hinge, and plans collision-free courtyard waypoints', () => {
    const a01 = contractFor('A01');
    const mgr = new StagePropsManager();
    mgr.setMode('courtyard');
    mgr.setupCourtyard(a01);

    const dummy = mgr.getProps().find((p) => p.kind === 'training_dummy')!;
    const vault = mgr.getProps().find((p) => p.kind === 'vault_wall_0_75m')!;
    const well = mgr.getProps().find((p) => p.kind === 'water_well')!;
    const chest = mgr.getProps().find((p) => p.kind === 'treasure_chest')!;
    const rack = mgr.getProps().find((p) => p.kind === 'weapon_rack')!;
    const campfire = mgr.getProps().find((p) => p.kind === 'campfire_hearth')!;

    expect(dummy.colliders.map((c) => c.part)).toEqual(['dummy_base', 'dummy_column', 'dummy_arms']);
    expect(vault.colliders.map((c) => c.part)).toEqual(['solid_box', 'vault_plinth', 'vault_plinth']);
    expect(well.colliders.map((c) => c.part)).toEqual(['well_curb', 'well_post', 'well_post', 'well_roof']);

    // Closed chest lid covers main chest XZ; once opened past -0.25 rad it shifts behind the rear hinge.
    const closedLid = getEffectivePropColliders(chest).find((c) => c.part === 'chest_lid')!;
    expect(closedLid.centerXZ[1]).toBe(0);
    mgr.triggerChestOpen(chest, 2.5);
    for (let i = 0; i < 20; i += 1) mgr.update(0.05);
    const openLid = getEffectivePropColliders(chest).find((c) => c.part === 'chest_lid')!;
    expect(openLid.centerXZ[1]).toBeLessThan(-0.15);

    // Planning across courtyard (well -> campfire, rack -> campfire) steers around obstacles instead of straight-through.
    const wellEntry = computePropDistanceInfo(well, 0, 0).entryPointXZ;
    const fireEntry = computePropDistanceInfo(campfire, wellEntry.x, wellEntry.z).entryPointXZ;
    const wellToFire = mgr.planCourtyardWaypoints(wellEntry, fireEntry);
    expect(wellToFire.length).toBeGreaterThanOrEqual(2);
    for (let k = 0; k < wellToFire.length - 1; k += 1) {
      const a = wellToFire[k];
      const b = wellToFire[k + 1];
      for (let u = 0.1; u <= 0.9; u += 0.1) {
        const sx = a.x + (b.x - a.x) * u;
        const sz = a.z + (b.z - a.z) * u;
        expect(Math.hypot(sx - dummy.position[0], sz - dummy.position[2])).toBeGreaterThan(0.45);
      }
    }

    const rackEntry = computePropDistanceInfo(rack, 0, 0).entryPointXZ;
    const fireFromRack = computePropDistanceInfo(campfire, rackEntry.x, rackEntry.z).entryPointXZ;
    const rackToFire = mgr.planCourtyardWaypoints(rackEntry, fireFromRack);
    expect(rackToFire.length).toBeGreaterThanOrEqual(2);

    mgr.dispose();
  });

  it('pushes protruding limbs and held weapons cleanly out of solid prop faces', () => {
    const { host, hips } = makeCollisionRigHost('A01');
    const restHipY = host.contract.jointMap['hips']!.worldPos[1];
    const restHipZ = host.contract.jointMap['hips']!.worldPos[2];
    const mgr = new StagePropsManager();

    // Place a solid crate closely in front at z = 0.52m (front face at z = 0.16m).
    mgr.spawnProp({
      id: 'col:limb_crate',
      kind: 'crate_0_5m',
      position: [0, 0, 0.52],
      yaw: 0,
      dimensions: [0.9, 1.2, 0.72],
    });

    // Aim right arm straight forward (+Z) into the crate wall with a long sword equipped.
    const upperR = host.rig.boneByName.get('upperArm.R')!;
    const foreR = host.rig.boneByName.get('foreArm.R')!;
    const handR = host.rig.boneByName.get('hand.R')!;
    hips.position.set(0, restHipY, restHipZ);
    upperR.rotation.set(-Math.PI / 2, 0, 0);
    foreR.rotation.set(0, 0, 0);
    mgr.update(0.033, host, 'sword');

    const handPos = new THREE.Vector3();
    handR.getWorldPosition(handPos);
    // Hand and sword shaft should be deflected outside/above the crate rather than stuck deep inside z=[0.16, 0.88].
    const insideHand = handPos.z > 0.22 && handPos.z < 0.82 && handPos.y < 1.15;
    expect(insideHand).toBe(false);

    mgr.dispose();
  });
});

// ============================================================================
// GRAVITATIONAL CENTER OF MASS & UNSUPPORTED SIT FALL / GET-UP TESTS
// ============================================================================

describe('Gravitational Center of Mass & unsupported sit fall / get-up recovery', () => {
  function applyMotionSampleToRig(
    host: PropAttachableCharacter & { root: THREE.Group },
    motion: 'idle' | 'crouch' | 'sit',
    timeSec: number,
  ): void {
    const sample = sampleCharacterMotionPose(host.contract, motion, timeSec, 1, 'relaxed');
    const hipsSpec = host.contract.jointMap['hips']!;
    const euler = new THREE.Euler(0, 0, 0, 'XYZ');
    for (const j of host.contract.joints) {
      const b = host.rig.boneByName.get(j.name);
      if (!b) continue;
      if (j.name === 'hips') {
        b.position.set(
          hipsSpec.localOffset[0] + sample.hipPositionOffset[0],
          hipsSpec.localOffset[1] + sample.hipPositionOffset[1],
          hipsSpec.localOffset[2] + sample.hipPositionOffset[2],
        );
      }
      const r = sample.rotations[j.name] ?? { rx: 0, ry: 0, rz: 0 };
      euler.set(r.rx, r.ry, r.rz, 'XYZ');
      b.quaternion.setFromEuler(euler);
    }
    host.root.updateMatrixWorld(true);
  }

  it('computes 3D gravitational center of mass and falls backward onto the back then gets up when sitting on air', () => {
    const { host, hips, head } = makeCollisionRigHost('A01');
    const mgr = new StagePropsManager();

    // 1. Standing idle & forward crouch maintain balanced equilibrium with zero falls.
    for (const motion of ['idle', 'crouch'] as const) {
      for (let i = 0; i < 6; i += 1) {
        applyMotionSampleToRig(host, motion, i * 0.05);
        mgr.update(0.05, host, 'none');
      }
      const st = mgr.getSnapshot();
      expect(st.gravityPhase).toBe('balanced');
      expect(st.gravityFallCount).toBe(0);
    }

    // 2. Sitting cleanly on an Oak Tavern Chair keeps `isSeatSupported = true` with zero falls.
    mgr.setAutoPropFromResponse(host.contract, {
      kind: 'chair',
      position: [0, 0, 0],
      yaw: Math.PI,
      dimensions: [0.44, 0.40, 0.44],
    });
    for (let i = 0; i < 8; i += 1) {
      applyMotionSampleToRig(host, 'sit', 0.2 + i * 0.05);
      mgr.update(0.05, host, 'none');
    }
    const seatedSnap = mgr.getSnapshot();
    expect(seatedSnap.isSeatSupported).toBe(true);
    expect(seatedSnap.gravityPhase).toBe('seat_supported');
    expect(seatedSnap.gravityFallCount).toBe(0);

    // 3. Remove the chair underneath ("sit on air"): CoM behind heels triggers backward fall -> supine -> get up -> stand!
    mgr.clearProps();
    let seenSupine = false;
    let seenGettingUp = false;

    const advanceTo = (startStep: number, count: number) => {
      for (let s = 0; s < count; s += 1) {
        applyMotionSampleToRig(host, 'sit', (startStep + s) * 0.05);
        mgr.update(0.05, host, 'none');
      }
    };

    // t = 0.25s -> falling_backwards
    advanceTo(0, 5);
    let snap = mgr.getSnapshot();
    expect(snap.gravityFallCount).toBe(1);
    expect(snap.gravityPhase).toBe('falling_backwards');

    // t = 0.90s -> supine_ground (flat on back behind hips, zero negative floor clip)
    advanceTo(5, 13);
    snap = mgr.getSnapshot();
    expect(snap.gravityPhase).toBe('supine_ground');
    seenSupine = true;
    const chestBone = host.rig.boneByName.get('chest')!;
    const vHip = new THREE.Vector3();
    const vChest = new THREE.Vector3();
    const vHead = new THREE.Vector3();
    hips.getWorldPosition(vHip);
    chestBone.getWorldPosition(vChest);
    head.getWorldPosition(vHead);
    expect(vHip.y).toBeLessThan(0.28);
    expect(vChest.y).toBeLessThan(0.28);
    expect(vHip.z - vHead.z).toBeGreaterThan(0.35);
    for (const [, bone] of host.rig.boneByName) {
      const bp = new THREE.Vector3();
      bone.getWorldPosition(bp);
      expect(bp.y).toBeGreaterThanOrEqual(-0.002);
    }

    // t = 1.75s -> getting_up (sit-up crunch & crouch push-off)
    advanceTo(18, 17);
    snap = mgr.getSnapshot();
    expect(snap.gravityPhase).toBe('getting_up');
    seenGettingUp = true;

    // t = 2.95s -> recovered_standing (upright recovered balance)
    advanceTo(35, 24);
    snap = mgr.getSnapshot();
    expect(seenSupine && seenGettingUp).toBe(true);
    expect(snap.gravityPhase).toBe('recovered_standing');
    hips.getWorldPosition(vHip);
    head.getWorldPosition(vHead);
    expect(vHip.y).toBeGreaterThan(0.82);
    expect(vHead.y).toBeGreaterThan(1.48);

    mgr.dispose();
  });
});
