// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Coordinates interactive 3D stage props in Engine #6: spawns scaled props and
//   the 10-prop courtyard circuit, runs raycast picking and waypoint navigation,
//   drives reactive animations (dummy tilt, chest lid, forge sparks, well winch,
//   campfire glow), and enforces character + held-weapon prop collisions.
//
// WHY IT EXISTS:
//   Keeps interactive staging and physics testable in pure Three.js without React
//   or WebGL. Large sub-domains live in dedicated sibling modules under
//   `character/motionBricks/` while this file remains the single coordinator and
//   backward-compatible public export hub.
//
// HOW IT FITS IN THE ARCHITECTURE (READING GUIDE):
//   - `stagePropTypes.ts`       — Shared interfaces, prop metadata, weapon options.
//   - `stagePropMeshes.ts`      — PBR 3D geometry builders for all 10 stage props.
//   - `heldWeapons.ts`         — Sword/axe/hammer/staff/buckler meshes & reach.
//   - `propCollisionMath.ts`   — OBB math, distance probes, 2-bone limb push-out.
//   - `characterGravityFall.ts`— CoM balance check & unsupported sit fall/get-up.
//   - `stageProps.ts` (this)   — `StagePropsManager` coordinator + public exports.
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from '../anatomicalContract';
import { computeSomaPositionScale } from './somaRetarget';
import type { MotionBricksActionName, MotionBricksPropKind, MotionBricksPropPlacement } from './motionBricksClient';
import {
  type AnvilForgePhysics,
  type CampfireHearthPhysics,
  type HeldPropId,
  type InteractivePropInstance,
  PROP_META,
  type PropAttachableCharacter,
  type PropColliderBox,
  type PropDistanceInfo,
  type StagePropMode,
  type StagePropsSnapshot,
  type TrainingDummyPhysics,
  type TreasureChestPhysics,
  type WaterWellPhysics,
  type WeaponRackPhysics,
} from './stagePropTypes';
import {
  buildAnvilForgeProp,
  buildArchwayBeamProp,
  buildCampfireHearthProp,
  buildChairProp,
  buildCrateProp,
  buildTrainingDummyProp,
  buildTreasureChestProp,
  buildVaultWallProp,
  buildWaterWellProp,
  buildWeaponRackProp,
  createSelectionRing,
  disposeObjectTree,
} from './stagePropMeshes';
import { resolveWeaponReachM } from './heldWeapons';
import {
  type PropPointPushout,
  buildPropColliderBoxes,
  computePropDistanceInfo,
  getEffectivePropColliders,
  pointToPropLocalXZ,
  pullLimbPointOut,
  resolvePointOutOfPropBox,
  rotateBoneByWorldArc,
  sweepLocalSegmentAgainstBoxXZ,
  vectorPropLocalToWorldXZ,
  vectorWorldToPropLocalXZ,
  wrapAngleRad,
} from './propCollisionMath';
import { CharacterGravityFallController } from './characterGravityFall';

// Re-export every public symbol previously exported directly from `stageProps.ts`
// so existing callers in `CharacterEngine6Studio.tsx`, `index.ts`, and tests need zero churn.
export * from './stagePropTypes';
export * from './heldWeapons';
export { buildPropColliderBoxes, getEffectivePropColliders, computePropDistanceInfo } from './propCollisionMath';

// ============================================================================
// PER-FRAME SCRATCH MATH OBJECTS
// ============================================================================
// Reused across collision, raycast picking, and weapon-sweep updates to avoid
// per-frame heap allocations.
// ============================================================================

const _raycaster = new THREE.Raycaster();
const _vPrevHand = new THREE.Vector3();
const _vCurrHand = new THREE.Vector3();
const _vTip = new THREE.Vector3();
const _qHandWorld = new THREE.Quaternion();
const _vHandFwd = new THREE.Vector3();
const _vHipWorld = new THREE.Vector3();
const _vHeadWorld = new THREE.Vector3();
const _vTmpJoint = new THREE.Vector3();
const _vTargetWorld = new THREE.Vector3();
const _vFootLWorld = new THREE.Vector3();
const _vFootRWorld = new THREE.Vector3();
const _qBodyWorld = new THREE.Quaternion();
const _qRecoilDelta = new THREE.Quaternion();
const _qLimbParent = new THREE.Quaternion();
const _vLimbFrom = new THREE.Vector3();
const _vLimbTo = new THREE.Vector3();
const _vParentPos = new THREE.Vector3();
const _eulerRecoil = new THREE.Euler(0, 0, 0, 'XYZ');

// ============================================================================
// STAGE PROPS MANAGER (COURTYARD COORDINATION, COLLISIONS & INTERACTIONS)
// ============================================================================

/**
 * Coordinates stage prop spawning, per-race dimensional scaling, Three.js
 * raycast picking, lookahead-probe distance telemetry, and dummy spring recoil.
 */
export class StagePropsManager {
  readonly group = new THREE.Group();
  private props: InteractivePropInstance[] = [];
  private mode: StagePropMode = 'auto';
  private highlightedId: string | null = null;
  private nearestId: string | null = null;
  private nearestSurfaceDistM: number | null = null;
  private nearestEntryDistM: number | null = null;
  private nearestInProbe = false;
  private hasPrevHand = false;

  // Continuous collision & damped torso recoil state across frames.
  private collisionHost: PropAttachableCharacter | null = null;
  private hasCollisionRoot = false;
  private lastRawRootXZ = { x: 0, z: 0 };
  private lastResolvedRootXZ = { x: 0, z: 0 };
  private recoilPitch = 0;
  private recoilRoll = 0;
  private recoilVelPitch = 0;
  private recoilVelRoll = 0;
  private lastAppliedRecoilQuats = new Map<string, { delta: THREE.Quaternion; post: THREE.Quaternion }>();
  private activeCollisionPropId: string | null = null;
  private activeCollisionHoldSec = 0;
  private lastCollidedPropId: string | null = null;
  private lastCollisionSpeed = 0;
  private totalCollisions = 0;

  // Delegated 3D gravitational Center-of-Mass balance & unsupported-sit recovery controller.
  private readonly gravityFall = new CharacterGravityFallController();

  constructor() {
    this.group.name = 'engine6:stageProps';
  }

  getMode(): StagePropMode {
    return this.mode;
  }

  setMode(mode: StagePropMode): void {
    this.mode = mode;
    if (mode === 'none') {
      this.clearProps();
    }
  }

  getProps(): ReadonlyArray<InteractivePropInstance> {
    return this.props;
  }

  getPropById(id: string): InteractivePropInstance | undefined {
    return this.props.find((p) => p.id === id);
  }

  clearProps(): void {
    for (const p of this.props) {
      this.group.remove(p.group);
      disposeObjectTree(p.group);
    }
    this.props = [];
    this.highlightedId = null;
    this.nearestId = null;
    this.hasPrevHand = false;
    this.resetPropSweepState();
  }

  private resetPropSweepState(): void {
    this.collisionHost = null;
    this.hasCollisionRoot = false;
    this.activeCollisionPropId = null;
    this.activeCollisionHoldSec = 0;
    this.lastAppliedRecoilQuats.clear();
  }

  /** Resets inter-frame continuous sweep & gravity recovery memory on clip changes or teleports. */

  /** Resets inter-frame continuous sweep & gravity recovery memory on clip changes or teleports. */
  resetCollisionTracking(): void {
    this.resetPropSweepState();
    this.gravityFall.reset();
  }

    /**
   * Builds and places a single stage prop scaled cleanly to the character's
   * physical proportions (`dims` already expected in Engine #6 meters).
   */
  spawnProp(options: {
    id: string;
    kind: MotionBricksPropKind;
    position: [number, number, number];
    yaw: number;
    dimensions: [number, number, number];
    clearanceY?: number;
    scaleFactor?: number;
  }): InteractivePropInstance {
    const meta = PROP_META[options.kind];
    let built: {
      group: THREE.Group;
      ringMesh: THREE.Mesh;
      ringMat: THREE.MeshBasicMaterial;
      physics?: TrainingDummyPhysics;
      chestPhysics?: TreasureChestPhysics;
      anvilPhysics?: AnvilForgePhysics;
      rackPhysics?: WeaponRackPhysics;
      wellPhysics?: WaterWellPhysics;
      campfirePhysics?: CampfireHearthPhysics;
    };

    switch (options.kind) {
      case 'chair':
        built = buildChairProp(options.id, options.dimensions);
        break;
      case 'crate_0_5m':
        built = buildCrateProp(options.id, options.dimensions);
        break;
      case 'vault_wall_0_75m':
        built = buildVaultWallProp(options.id, options.dimensions);
        break;
      case 'archway_beam':
        built = buildArchwayBeamProp(options.id, options.dimensions, options.clearanceY ?? 1.45);
        break;
      case 'training_dummy':
        built = buildTrainingDummyProp(options.id, options.dimensions);
        break;
      case 'treasure_chest': {
        const res = buildTreasureChestProp(options.id, options.dimensions);
        built = { group: res.group, ringMesh: res.ringMesh, ringMat: res.ringMat, chestPhysics: res.physics };
        break;
      }
      case 'anvil_forge': {
        const res = buildAnvilForgeProp(options.id, options.dimensions);
        built = { group: res.group, ringMesh: res.ringMesh, ringMat: res.ringMat, anvilPhysics: res.physics };
        break;
      }
      case 'weapon_rack': {
        const res = buildWeaponRackProp(options.id, options.dimensions);
        built = { group: res.group, ringMesh: res.ringMesh, ringMat: res.ringMat, rackPhysics: res.physics };
        break;
      }
      case 'water_well': {
        const res = buildWaterWellProp(options.id, options.dimensions);
        built = { group: res.group, ringMesh: res.ringMesh, ringMat: res.ringMat, wellPhysics: res.physics };
        break;
      }
      case 'campfire_hearth': {
        const res = buildCampfireHearthProp(options.id, options.dimensions);
        built = { group: res.group, ringMesh: res.ringMesh, ringMat: res.ringMat, campfirePhysics: res.physics };
        break;
      }
    }

    built.group.position.set(options.position[0], 0, options.position[2]);
    built.group.rotation.order = 'YXZ';
    built.group.rotation.set(0, options.yaw, 0);
    this.group.add(built.group);

    const scaleFactor = options.scaleFactor ?? 1.0;
    const rawClearance = options.clearanceY !== undefined ? options.clearanceY / scaleFactor : 1.45;
    const colliders = buildPropColliderBoxes(
      options.id,
      options.kind,
      options.dimensions,
      rawClearance,
      scaleFactor,
    );

    const ringColorMap: Record<MotionBricksPropKind, number> = {
      chair: 0x38bdf8,
      crate_0_5m: 0x38bdf8,
      vault_wall_0_75m: 0x38bdf8,
      archway_beam: 0x38bdf8,
      training_dummy: 0xf59e0b,
      treasure_chest: 0xfbbf24,
      anvil_forge: 0xf97316,
      weapon_rack: 0x38bdf8,
      water_well: 0x38bdf8,
      campfire_hearth: 0xf97316,
    };

    const inst: InteractivePropInstance = {
      id: options.id,
      kind: options.kind,
      label: meta.label,
      verb: meta.verb,
      actionName: meta.actionName,
      group: built.group,
      ringMesh: built.ringMesh,
      ringMat: built.ringMat,
      baseRingColorHex: ringColorMap[options.kind] ?? 0x38bdf8,
      position: [options.position[0], 0, options.position[2]],
      yaw: options.yaw,
      dimensions: options.dimensions,
      clearanceY: options.clearanceY,
      scaleFactor,
      colliders,
      contactPhysics: {
        angleX: 0,
        angleZ: 0,
        velX: 0,
        velZ: 0,
        contactFlash: 0,
        cooldownSec: 0,
        collisionCount: 0,
        lastImpactSpeed: 0,
      },
      dummyPhysics: built.physics,
      chestPhysics: built.chestPhysics,
      anvilPhysics: built.anvilPhysics,
      rackPhysics: built.rackPhysics,
      wellPhysics: built.wellPhysics,
      campfirePhysics: built.campfirePhysics,
    };
    this.props.push(inst);
    return inst;
  }

  /** Converts a SOMA model-space prop descriptor from `/generate_action` into Engine #6 stage coords. */
  setAutoPropFromResponse(
    contract: AnatomicalContract,
    prop: MotionBricksPropPlacement | undefined,
  ): InteractivePropInstance | null {
    this.clearProps();
    if (!prop) return null;
    const posScale = computeSomaPositionScale(contract);
    const inv = 1 / posScale;
    return this.spawnProp({
      id: `auto:${prop.kind}`,
      kind: prop.kind,
      position: [prop.position[0] * inv, 0, prop.position[2] * inv],
      yaw: prop.yaw,
      dimensions: [prop.dimensions[0] * inv, prop.dimensions[1] * inv, prop.dimensions[2] * inv],
      clearanceY: prop.clearance_y !== undefined ? prop.clearance_y * inv : undefined,
      scaleFactor: inv,
    });
  }

  /** Places any of the 10 stage prop kinds at its ideal working standoff in front of the character. */
  setAutoStageProp(
    contract: AnatomicalContract,
    kind: MotionBricksPropKind,
    originXZ: { x: number; z: number } = { x: 0, z: 0 },
    heading = 0,
    weaponId: Exclude<HeldPropId, 'auto'> = 'sword',
  ): InteractivePropInstance {
    if (kind === 'training_dummy') {
      return this.setAutoCombatDummy(contract, originXZ, heading, weaponId);
    }
    this.clearProps();
    const s = 1 / computeSomaPositionScale(contract);
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);

    const specMap: Record<
      Exclude<MotionBricksPropKind, 'training_dummy'>,
      { distM: number; dims: [number, number, number]; faceChar: boolean; clearanceY?: number }
    > = {
      chair: { distM: 0.55 * s, dims: [0.44 * s, 0.40 * s, 0.44 * s], faceChar: false },
      crate_0_5m: { distM: 1.50 * s, dims: [0.70 * s, 0.50 * s, 0.68 * s], faceChar: false },
      vault_wall_0_75m: { distM: 1.50 * s, dims: [1.90 * s, 0.81 * s, 0.28 * s], faceChar: false },
      archway_beam: { distM: 1.50 * s, dims: [1.80 * s, 0.40 * s, 0.48 * s], faceChar: false, clearanceY: 1.45 * s },
      treasure_chest: { distM: 0.86 * s, dims: [0.76 * s, 0.54 * s, 0.50 * s], faceChar: true },
      anvil_forge: { distM: 0.84 * s, dims: [0.78 * s, 0.78 * s, 0.52 * s], faceChar: true },
      weapon_rack: { distM: 0.88 * s, dims: [1.36 * s, 1.38 * s, 0.48 * s], faceChar: true },
      water_well: { distM: 0.98 * s, dims: [1.08 * s, 1.48 * s, 1.08 * s], faceChar: true },
      campfire_hearth: { distM: 0.98 * s, dims: [1.04 * s, 0.56 * s, 1.04 * s], faceChar: true },
    };

    const spec = specMap[kind];
    return this.spawnProp({
      id: `auto:${kind}`,
      kind,
      position: [originXZ.x + fx * spec.distM, 0, originXZ.z + fz * spec.distM],
      yaw: spec.faceChar ? heading + Math.PI : heading,
      dimensions: spec.dims,
      clearanceY: spec.clearanceY,
      scaleFactor: s,
    });
  }

  /** Places a reactive Training Dummy at optimal weapon-aware melee standoff distance in front of the fighter. */
  setAutoCombatDummy(
    contract: AnatomicalContract,
    originXZ: { x: number; z: number },
    heading: number,
    weaponId: Exclude<HeldPropId, 'auto'> = 'sword',
  ): InteractivePropInstance {
    this.clearProps();
    const posScale = computeSomaPositionScale(contract);
    const inv = 1 / posScale;
    const dist = resolveWeaponReachM(weaponId, contract).optimalStandoffM;
    const dx = Math.sin(heading) * dist;
    const dz = Math.cos(heading) * dist;
    return this.spawnProp({
      id: 'auto:training_dummy',
      kind: 'training_dummy',
      position: [originXZ.x + dx, 0, originXZ.z + dz],
      // Face dummy bullseye toward the attacker.
      yaw: heading + Math.PI,
      dimensions: [0.88 * inv, 1.72 * inv, 0.56 * inv],
      scaleFactor: inv,
    });
  }

  /** Builds a 10-prop Interactive Courtyard arranged cleanly around the character for exploration & click-to-act. */
  setupCourtyard(contract: AnatomicalContract): void {
    this.clearProps();
    const s = 1 / computeSomaPositionScale(contract);

    this.spawnProp({
      id: 'courtyard:training_dummy',
      kind: 'training_dummy',
      position: [0.0, 0, 2.35 * s],
      yaw: Math.PI,
      dimensions: [0.88 * s, 1.72 * s, 0.56 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:chair',
      kind: 'chair',
      position: [-1.75 * s, 0, 1.45 * s],
      // Seat opens inward toward the courtyard center so sitting faces the center.
      yaw: Math.PI * 0.72,
      dimensions: [0.44 * s, 0.40 * s, 0.44 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:crate',
      kind: 'crate_0_5m',
      position: [1.75 * s, 0, 1.55 * s],
      yaw: Math.PI * 0.25,
      dimensions: [0.70 * s, 0.50 * s, 0.68 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:vault',
      kind: 'vault_wall_0_75m',
      position: [-1.85 * s, 0, -1.45 * s],
      yaw: -Math.PI * 0.72,
      dimensions: [1.90 * s, 0.81 * s, 0.28 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:archway',
      kind: 'archway_beam',
      position: [1.80 * s, 0, -1.50 * s],
      yaw: Math.PI * 0.75,
      dimensions: [1.80 * s, 0.40 * s, 0.48 * s],
      clearanceY: 1.45 * s,
      scaleFactor: s,
    });

    // Outer perimeter ring: 5 newly added interactive medieval courtyard stations.
    this.spawnProp({
      id: 'courtyard:treasure_chest',
      kind: 'treasure_chest',
      position: [-2.70 * s, 0, 0.05 * s],
      yaw: Math.PI * 0.5,
      dimensions: [0.76 * s, 0.54 * s, 0.50 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:anvil_forge',
      kind: 'anvil_forge',
      position: [2.70 * s, 0, 0.05 * s],
      yaw: -Math.PI * 0.5,
      dimensions: [0.78 * s, 0.78 * s, 0.52 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:weapon_rack',
      kind: 'weapon_rack',
      position: [0.0, 0, -2.65 * s],
      yaw: 0,
      dimensions: [1.36 * s, 1.38 * s, 0.48 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:water_well',
      kind: 'water_well',
      position: [-2.65 * s, 0, 2.45 * s],
      yaw: Math.PI * 0.28,
      dimensions: [1.08 * s, 1.48 * s, 1.08 * s],
      scaleFactor: s,
    });

    this.spawnProp({
      id: 'courtyard:campfire_hearth',
      kind: 'campfire_hearth',
      position: [2.65 * s, 0, 2.45 * s],
      yaw: -Math.PI * 0.28,
      dimensions: [1.04 * s, 0.56 * s, 1.04 * s],
      scaleFactor: s,
    });
  }

  /** Performs Three.js raycasting against all interactive prop meshes. */
  raycastProp(ndcX: number, ndcY: number, camera: THREE.Camera): InteractivePropInstance | null {
    if (this.props.length === 0) return null;
    _raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const hits = _raycaster.intersectObjects(
      this.props.map((p) => p.group),
      true,
    );
    for (const h of hits) {
      if (h.object.name === 'prop:selectionRing') continue;
      const pid = h.object.userData?.interactivePropId as string | undefined;
      if (pid) {
        return this.getPropById(pid) ?? null;
      }
    }
    return null;
  }

  /**
   * Finds the nearest interactive prop within `maxDistM` (measured cleanly to
   * the prop surface), prioritizing obstacles inside the forward lookahead probe.
   */
  findNearestProp(
    charX: number,
    charZ: number,
    maxDistM = 2.8,
    charYaw?: number,
    charSpeed = 1.4,
  ): InteractivePropInstance | null {
    let best: InteractivePropInstance | null = null;
    let bestInfo: PropDistanceInfo | null = null;
    let bestScore = Infinity;

    for (const p of this.props) {
      const info = computePropDistanceInfo(p, charX, charZ, charYaw ?? 0, charSpeed);
      if (info.surfaceDistM > maxDistM) continue;
      let score = info.surfaceDistM;
      if (charYaw !== undefined) {
        if (info.inLookaheadProbe) score -= 0.55 * p.scaleFactor;
        if (Math.abs(info.bearingRad) < Math.PI * 0.55) score -= 0.20 * p.scaleFactor;
      }
      if (score < bestScore) {
        bestScore = score;
        best = p;
        bestInfo = info;
      }
    }

    if (bestInfo) {
      this.nearestId = best?.id ?? null;
      this.nearestSurfaceDistM = bestInfo.surfaceDistM;
      this.nearestEntryDistM = bestInfo.entryDistM;
      this.nearestInProbe = bestInfo.inLookaheadProbe;
    } else {
      this.nearestId = null;
      this.nearestSurfaceDistM = null;
      this.nearestEntryDistM = null;
      this.nearestInProbe = false;
    }
    return best;
  }

  /**
   * Projects a lookahead feeler ahead of patrolling locomotion and smoothly
   * deflects the travel heading around any compound courtyard obstacle footprint
   * (including dummy crossbars and vault plinths).
   */
  deflectHeadingAroundProps(
    charX: number,
    charZ: number,
    heading: number,
    speed: number,
    excludePropId?: string,
  ): number {
    if (this.props.length === 0) return heading;
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const feelerLen = Math.max(1.25, speed * 1.55);

    let hitProp: InteractivePropInstance | null = null;
    let earliestStep = Infinity;

    for (const p of this.props) {
      if (excludePropId && p.id === excludePropId) continue;
      const pad = 0.44 * p.scaleFactor;
      const boxes = getEffectivePropColliders(p);
      for (let step = 1; step <= 8; step += 1) {
        const d = (feelerLen * step) / 8;
        const sx = charX + fx * d;
        const sz = charZ + fz * d;
        const loc = pointToPropLocalXZ(p, sx, sz);
        let hitBox = false;
        for (const box of boxes) {
          if (box.minY >= 1.55 * p.scaleFactor) continue;
          const rx = box.halfExtentsXZ[0] + pad;
          const rz = box.halfExtentsXZ[1] + pad;
          if (Math.abs(loc.lx - box.centerXZ[0]) <= rx && Math.abs(loc.lz - box.centerXZ[1]) <= rz) {
            hitBox = true;
            break;
          }
        }
        if (hitBox) {
          if (d < earliestStep) {
            earliestStep = d;
            hitProp = p;
          }
          break;
        }
      }
    }

    if (!hitProp) return heading;
    // Choose tangent sign (+1 left / -1 right) steering around the prop's near flank.
    const toCx = hitProp.position[0] - charX;
    const toCz = hitProp.position[2] - charZ;
    const crossY = fx * toCz - fz * toCx;
    const steerSign = crossY >= 0 ? -1 : 1;
    const urgency = 1 - Math.min(1, earliestStep / feelerLen);
    return wrapAngleRad(heading + steerSign * (0.60 + 0.55 * urgency));
  }

  /**
   * Plans collision-free courtyard walking waypoints from `startXZ` to `goalXZ`
   * around all active compound prop colliders using 8-connected A* + line-of-sight
   * string-pulling on a fine floor grid. Always ends with `goalXZ`.
   */
  planCourtyardWaypoints(
    startXZ: { x: number; z: number },
    goalXZ: { x: number; z: number },
    excludePropIds: ReadonlySet<string> = new Set(),
    clearanceRadiusM?: number,
    avoidOverheadBeams = true,
  ): Array<{ x: number; z: number }> {
    const obstacles = this.props.filter((p) => !excludePropIds.has(p.id));
    if (obstacles.length === 0) return [{ x: goalXZ.x, z: goalXZ.z }];

    const sAvg =
      obstacles.reduce((acc, p) => acc + p.scaleFactor, 0) / Math.max(1, obstacles.length);
    const pad = clearanceRadiusM ?? 0.44 * sAvg;

    const isPointBlocked = (wx: number, wz: number, margin: number): boolean => {
      for (const p of obstacles) {
        const ps = p.scaleFactor;
        const loc = pointToPropLocalXZ(p, wx, wz);
        for (const box of getEffectivePropColliders(p)) {
          if (box.part === 'well_roof') continue;
          if (box.part === 'overhead_beam') {
            if (!avoidOverheadBeams) continue;
          } else if (box.minY >= 1.55 * ps || box.maxY <= 0.05 * ps) {
            continue;
          }
          const m = box.part === 'well_curb' ? margin + 0.06 * ps : margin;
          if (
            Math.abs(loc.lx - box.centerXZ[0]) <= box.halfExtentsXZ[0] + m &&
            Math.abs(loc.lz - box.centerXZ[1]) <= box.halfExtentsXZ[1] + m
          ) {
            return true;
          }
        }
      }
      return false;
    };

    const isSegmentClear = (
      a: { x: number; z: number },
      b: { x: number; z: number },
      margin: number,
    ): boolean => {
      const dist = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(2, Math.ceil(dist / Math.max(0.06, 0.08 * sAvg)));
      for (let i = 1; i < steps; i += 1) {
        const u = i / steps;
        if (isPointBlocked(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u, margin)) {
          return false;
        }
      }
      return true;
    };

    if (isSegmentClear(startXZ, goalXZ, pad * 0.92)) {
      return [{ x: goalXZ.x, z: goalXZ.z }];
    }

    // Build compact 2D occupancy grid covering courtyard bounds + padding.
    let minX = Math.min(startXZ.x, goalXZ.x);
    let maxX = Math.max(startXZ.x, goalXZ.x);
    let minZ = Math.min(startXZ.z, goalXZ.z);
    let maxZ = Math.max(startXZ.z, goalXZ.z);
    for (const p of obstacles) {
      minX = Math.min(minX, p.position[0] - 2.2 * p.scaleFactor);
      maxX = Math.max(maxX, p.position[0] + 2.2 * p.scaleFactor);
      minZ = Math.min(minZ, p.position[2] - 2.2 * p.scaleFactor);
      maxZ = Math.max(maxZ, p.position[2] + 2.2 * p.scaleFactor);
    }
    const cellSize = Math.max(0.14, 0.20 * sAvg);
    minX = Math.floor((minX - 1.2 * sAvg) / cellSize) * cellSize;
    minZ = Math.floor((minZ - 1.2 * sAvg) / cellSize) * cellSize;
    const cols = Math.min(72, Math.max(12, Math.ceil((maxX + 1.2 * sAvg - minX) / cellSize) + 1));
    const rows = Math.min(72, Math.max(12, Math.ceil((maxZ + 1.2 * sAvg - minZ) / cellSize) + 1));

    // State per cell: 0 = free, 1 = padded inflation only, 2 = hard core collider.
    const cellState = new Uint8Array(cols * rows);
    const cellToWorld = (c: number, r: number) => ({
      x: minX + (c + 0.5) * cellSize,
      z: minZ + (r + 0.5) * cellSize,
    });
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const w = cellToWorld(c, r);
        const hardHit = isPointBlocked(w.x, w.z, 0.14 * sAvg);
        const padHit = hardHit || isPointBlocked(w.x, w.z, pad);
        const dStart = Math.hypot(w.x - startXZ.x, w.z - startXZ.z);
        const dGoal = Math.hypot(w.x - goalXZ.x, w.z - goalXZ.z);
        if (hardHit) {
          cellState[r * cols + c] = dStart < 0.26 * sAvg || dGoal < 0.26 * sAvg ? 1 : 2;
        } else if (padHit) {
          cellState[r * cols + c] = 1;
        }
      }
    }

    const toCell = (pt: { x: number; z: number }) => ({
      c: Math.max(0, Math.min(cols - 1, Math.floor((pt.x - minX) / cellSize))),
      r: Math.max(0, Math.min(rows - 1, Math.floor((pt.z - minZ) / cellSize))),
    });
    const startCell = toCell(startXZ);
    const goalCell = toCell(goalXZ);
    const startIdx = startCell.r * cols + startCell.c;
    const goalIdx = goalCell.r * cols + goalCell.c;
    cellState[goalIdx] = Math.min(cellState[goalIdx], 1);

    const gScore = new Float64Array(cols * rows).fill(Infinity);
    const fScore = new Float64Array(cols * rows).fill(Infinity);
    const parent = new Int32Array(cols * rows).fill(-1);
    const closed = new Uint8Array(cols * rows);
    const open: number[] = [startIdx];
    gScore[startIdx] = 0;
    fScore[startIdx] = Math.hypot(goalCell.c - startCell.c, goalCell.r - startCell.r);

    const dirs: ReadonlyArray<readonly [number, number, number]> = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, Math.SQRT2],
      [1, -1, Math.SQRT2],
      [-1, 1, Math.SQRT2],
      [-1, -1, Math.SQRT2],
    ];

    let found = false;
    while (open.length > 0) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i += 1) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const cur = open.splice(bestPos, 1)[0];
      if (cur === goalIdx) {
        found = true;
        break;
      }
      closed[cur] = 1;
      const cr = Math.floor(cur / cols);
      const cc = cur % cols;

      for (const [dc, dr, stepCost] of dirs) {
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
        const nIdx = nr * cols + nc;
        if (closed[nIdx] || cellState[nIdx] === 2) continue;
        // Forbid squeezing diagonally between orthogonal hard blockers.
        if (dc !== 0 && dr !== 0) {
          if (cellState[cr * cols + nc] === 2 || cellState[nr * cols + cc] === 2) continue;
        }
        // Heavily penalize inflated margin cells unless near start/goal escape pocket.
        const nw = cellToWorld(nc, nr);
        const nearEnd =
          Math.hypot(nw.x - startXZ.x, nw.z - startXZ.z) < 0.65 * sAvg ||
          Math.hypot(nw.x - goalXZ.x, nw.z - goalXZ.z) < 0.65 * sAvg;
        const pen = cellState[nIdx] === 1 ? (nearEnd ? 3.5 : 35.0) : 0;
        const candG = gScore[cur] + stepCost + pen;
        if (candG < gScore[nIdx]) {
          parent[nIdx] = cur;
          gScore[nIdx] = candG;
          fScore[nIdx] = candG + Math.hypot(goalCell.c - nc, goalCell.r - nr);
          if (!open.includes(nIdx)) open.push(nIdx);
        }
      }
    }

    if (!found) {
      return [{ x: goalXZ.x, z: goalXZ.z }];
    }

    const rawPath: Array<{ x: number; z: number }> = [];
    let walk = goalIdx;
    while (walk !== -1 && walk !== startIdx) {
      rawPath.push(cellToWorld(walk % cols, Math.floor(walk / cols)));
      walk = parent[walk];
    }
    rawPath.reverse();
    if (rawPath.length > 0) {
      rawPath[rawPath.length - 1] = { x: goalXZ.x, z: goalXZ.z };
    } else {
      rawPath.push({ x: goalXZ.x, z: goalXZ.z });
    }

    // String-pull greedy smoothing keeping all surviving segments clear of padded colliders.
    const chained: Array<{ x: number; z: number }> = [startXZ, ...rawPath];
    const smoothed: Array<{ x: number; z: number }> = [];
    let anchor = 0;
    while (anchor < chained.length - 1) {
      let far = chained.length - 1;
      while (far > anchor + 1) {
        if (isSegmentClear(chained[anchor], chained[far], pad * 0.85)) {
          break;
        }
        far -= 1;
      }
      smoothed.push(chained[far]);
      anchor = far;
    }
    return smoothed.length > 0 ? smoothed : [{ x: goalXZ.x, z: goalXZ.z }];
  }

  setHighlightedProp(id: string | null): void {
    this.highlightedId = id;
  }

  setNearestProp(id: string | null): void {
    this.nearestId = id;
    if (id === null) {
      this.nearestSurfaceDistM = null;
      this.nearestEntryDistM = null;
      this.nearestInProbe = false;
    }
  }

  /** Imperatively applies a physical impulse to a dummy (used by both live blade impact & unit tests). */
  triggerDummyHit(prop: InteractivePropInstance, dirX: number, dirZ: number, strength = 10.5): void {
    const dp = prop.dummyPhysics;
    if (!dp || dp.cooldownSec > 0) return;

    const len = Math.hypot(dirX, dirZ) || 1;
    const loc = vectorWorldToPropLocalXZ(prop, dirX / len, dirZ / len);

    // Positive local X tilt rocks top toward +Z (rotation around X pushes +Y toward +Z).
    dp.velX += loc.lz * strength;
    dp.velZ += -loc.lx * strength;
    dp.hitFlash = 1.0;
    dp.cooldownSec = 0.34;
    dp.hitCount += 1;
  }

  /** Swings the hinged lid open and illuminates the golden hoard inside a Treasure Chest. */
  triggerChestOpen(prop: InteractivePropInstance, openDurationSec = 2.6): void {
    const ch = prop.chestPhysics;
    if (!ch || ch.cooldownSec > 0) return;
    ch.targetOpenSec = Math.max(ch.targetOpenSec, openDurationSec);
    ch.cooldownSec = 0.45;
    ch.openCount += 1;
    prop.contactPhysics.contactFlash = Math.max(prop.contactPhysics.contactFlash, 0.85);
  }

  /** Sparks the forge billet and rocks the Blacksmith Anvil under a war-hammer impact. */
  triggerAnvilStrike(prop: InteractivePropInstance, strength = 6.5): void {
    const av = prop.anvilPhysics;
    if (!av || av.cooldownSec > 0) return;
    av.sparkFlash = 1.0;
    av.billetHeat = 1.0;
    av.cooldownSec = 0.28;
    av.hitCount += 1;
    prop.contactPhysics.velX += 0.35 * Math.min(2, strength / 6);
    prop.contactPhysics.contactFlash = 1.0;
  }

  /** Shudders the Armory Weapon Rack and highlights it as a blade is drawn. */
  triggerWeaponRackDraw(prop: InteractivePropInstance): void {
    const rk = prop.rackPhysics;
    if (!rk || rk.cooldownSec > 0) return;
    rk.drawFlash = 1.0;
    rk.cooldownSec = 0.40;
    rk.drawCount += 1;
    prop.contactPhysics.velZ += 0.65;
    prop.contactPhysics.contactFlash = 0.9;
  }

  /** Spins the wishing well winch handle and raises the suspended oak water bucket. */
  triggerWellCrank(prop: InteractivePropInstance, revolutions = 1.0): void {
    const wl = prop.wellPhysics;
    if (!wl || wl.cooldownSec > 0) return;
    wl.crankVel = Math.max(wl.crankVel, 4.8 * Math.max(0.5, revolutions));
    wl.bucketLift01 = Math.min(1.0, wl.bucketLift01 + 0.35);
    wl.cooldownSec = 0.36;
    wl.crankCount += 1;
    prop.contactPhysics.contactFlash = 0.82;
  }

  /** Flares the hearth flames and stokes the glowing charcoal ember bed. */
  triggerCampfireStoke(prop: InteractivePropInstance): void {
    const cf = prop.campfirePhysics;
    if (!cf || cf.cooldownSec > 0) return;
    cf.stokeBoost = 1.0;
    cf.cooldownSec = 0.65;
    cf.stokeCount += 1;
    prop.contactPhysics.contactFlash = 0.9;
  }

  /** Triggers a physical collision shudder, ring flash, and collision count on any struck prop. */
  triggerPropCollision(prop: InteractivePropInstance, dirX: number, dirZ: number, impactSpeed = 1.6): void {
    const cp = prop.contactPhysics;
    const len = Math.hypot(dirX, dirZ) || 1;
    const loc = vectorWorldToPropLocalXZ(prop, dirX / len, dirZ / len);
    const impulse = Math.min(2.6, Math.max(0.65, impactSpeed * 0.95));

    if (cp.cooldownSec <= 0) {
      cp.velX += loc.lz * impulse;
      cp.velZ += -loc.lx * impulse;
      cp.contactFlash = 1.0;
      cp.cooldownSec = 0.22;
      cp.collisionCount += 1;
      cp.lastImpactSpeed = impactSpeed;
      this.totalCollisions += 1;
    } else {
      cp.contactFlash = Math.max(cp.contactFlash, 0.72);
    }
  }

  /**
   * Swept 3D compound collision solver preventing character bodies and limbs
   * from passing through any prop, while triggering object shudder + torso recoil.
   */
  resolveCharacterCollision(
    host: PropAttachableCharacter & { root: THREE.Group },
    dtSec: number,
  ): { collidedPropId: string | null } {
    if (this.props.length === 0) {
      this.resetPropSweepState();
      return { collidedPropId: null };
    }

    const hipsBone = host.rig.boneByName.get('hips');
    if (!hipsBone) return { collidedPropId: null };

    // Remove previously applied recoil delta only if the animation driver did not
    // overwrite the bone quaternion since last tick (e.g., while paused or in static tests).
    if (this.collisionHost === host && this.lastAppliedRecoilQuats.size > 0) {
      for (const [bName, rec] of this.lastAppliedRecoilQuats) {
        const b = host.rig.boneByName.get(bName);
        if (!b) continue;
        if (Math.abs(b.quaternion.dot(rec.post)) > 0.99999) {
          b.quaternion.multiply(rec.delta.clone().invert()).normalize();
        }
      }
      this.lastAppliedRecoilQuats.clear();
    }

    host.root.updateMatrixWorld(true);
    hipsBone.getWorldPosition(_vHipWorld);
    const restHip = host.contract.jointMap['hips']?.worldPos;
    const restHipX = restHip?.[0] ?? 0;
    const restHipZ = restHip?.[2] ?? 0;
    const restHipY = restHip?.[1] ?? host.contract.measurements.inseamM;
    const rawX = _vHipWorld.x - restHipX;
    const rawZ = _vHipWorld.z - restHipZ;
    const hipWorldY = _vHipWorld.y;

    const posScale = computeSomaPositionScale(host.contract);
    const s = 1 / posScale;

    let minFootY = Infinity;
    let maxFootY = -Infinity;
    for (const [bName, soleOff] of [
      ['toe.L', 0.015],
      ['toe.R', 0.015],
      ['foot.L', 0.055],
      ['foot.R', 0.055],
    ] as const) {
      const fb = host.rig.boneByName.get(bName);
      if (!fb) continue;
      fb.getWorldPosition(_vTmpJoint);
      minFootY = Math.min(minFootY, Math.max(0, _vTmpJoint.y - soleOff * s));
      maxFootY = Math.max(maxFootY, _vTmpJoint.y);
    }
    const lowestFootY = Number.isFinite(minFootY) ? minFootY : Math.max(0, hipWorldY - restHipY);
    const highestFootY = Number.isFinite(maxFootY) ? maxFootY : lowestFootY;

    const restHeadY = host.contract.jointMap['head']?.worldPos[1] ?? host.contract.measurements.heightM * 0.91;
    // Include outer hair/brow clearance so fitted MetaHuman hair stays below low archway beams.
    const crownOffset = Math.max(0.09, host.contract.measurements.heightM - restHeadY) + 0.04 * s;
    const headBone = host.rig.boneByName.get('head');
    let headCrownY = hipWorldY + (host.contract.measurements.heightM - restHipY);
    if (headBone) {
      headBone.getWorldPosition(_vHeadWorld);
      headCrownY = _vHeadWorld.y + crownOffset;
    }

    let prevX: number;
    let prevZ: number;
    let candX: number;
    let candZ: number;
    if (
      this.collisionHost !== host ||
      !this.hasCollisionRoot ||
      Math.hypot(rawX - this.lastRawRootXZ.x, rawZ - this.lastRawRootXZ.z) > 0.75 * s
    ) {
      this.collisionHost = host;
      this.hasCollisionRoot = true;
      prevX = rawX;
      prevZ = rawZ;
      candX = rawX;
      candZ = rawZ;
    } else {
      prevX = this.lastResolvedRootXZ.x;
      prevZ = this.lastResolvedRootXZ.z;
      candX = prevX + (rawX - this.lastRawRootXZ.x);
      candZ = prevZ + (rawZ - this.lastRawRootXZ.z);
    }
    this.lastRawRootXZ = { x: rawX, z: rawZ };

    const bodyRadius = Math.max(0.245 * s, host.contract.measurements.chestDepthM * 0.72);
    let candYDelta = 0;
    let bestProp: InteractivePropInstance | null = null;
    let bestNx = 0;
    let bestNz = 0;
    let bestPenetration = 0;
    let bestHeadHit = false;

    for (let pass = 0; pass < 2; pass++) {
      for (const prop of this.props) {
        const ps = prop.scaleFactor;
        for (const box of getEffectivePropColliders(prop)) {
          const prevLoc = pointToPropLocalXZ(prop, prevX + restHipX, prevZ + restHipZ);
          const candLoc = pointToPropLocalXZ(prop, candX + restHipX, candZ + restHipZ);

          if (box.part === 'overhead_beam' || box.part === 'well_roof') {
            const beamRx = box.halfExtentsXZ[0] + (box.part === 'well_roof' ? bodyRadius * 0.65 : 0);
            const beamRz = box.halfExtentsXZ[1] + bodyRadius * (box.part === 'well_roof' ? 0.65 : 0.85);
            const dFromCenterX = Math.abs(candLoc.lx - box.centerXZ[0]);
            const dFromCenterZ = Math.abs(candLoc.lz - box.centerXZ[1]);
            const crossedBeam =
              Math.abs(prevLoc.lx - box.centerXZ[0]) < beamRx &&
              Math.abs(prevLoc.lz - box.centerXZ[1]) >= beamRz &&
              prevLoc.lz * candLoc.lz <= 0;

            if ((dFromCenterX < beamRx && dFromCenterZ < beamRz) || crossedBeam) {
              if (headCrownY > box.minY - 0.02 * ps) {
                const wasOutside =
                  Math.abs(prevLoc.lx - box.centerXZ[0]) >= beamRx ||
                  Math.abs(prevLoc.lz - box.centerXZ[1]) >= beamRz;
                if (wasOutside || headCrownY > box.minY + 0.08 * ps) {
                  const hit = sweepLocalSegmentAgainstBoxXZ(
                    prevLoc.lx,
                    prevLoc.lz,
                    candLoc.lx,
                    candLoc.lz,
                    box.centerXZ[0],
                    box.centerXZ[1],
                    beamRx,
                    beamRz,
                  );
                  if (hit.blocked) {
                    const wd = vectorPropLocalToWorldXZ(prop, hit.lx - candLoc.lx, hit.lz - candLoc.lz);
                    candX += wd.wx;
                    candZ += wd.wz;
                    if (hit.penetration > bestPenetration) {
                      const wn = vectorPropLocalToWorldXZ(prop, hit.nx, hit.nz);
                      bestProp = prop;
                      bestNx = wn.wx;
                      bestNz = wn.wz;
                      bestPenetration = hit.penetration;
                      bestHeadHit = true;
                    }
                  }
                }
              }
            }
            continue;
          }

          if (box.part === 'seat_base') {
            const isFrontSeatSide =
              candLoc.lz >= -0.08 * ps && (prop.id.startsWith('auto:') || hipWorldY < restHipY * 0.93);
            if (isFrontSeatSide) {
              if (
                hipWorldY < restHipY * 0.85 &&
                Math.abs(candLoc.lx - box.centerXZ[0]) < box.halfExtentsXZ[0] + 0.1 * ps &&
                Math.abs(candLoc.lz - box.centerXZ[1]) < box.halfExtentsXZ[1] + 0.1 * ps &&
                // Match footLockIk seated clearance so fitted Viking tunic hems rest above the chair slab.
                hipWorldY + candYDelta < box.maxY + 0.138 * ps
              ) {
                candYDelta = Math.max(candYDelta, box.maxY + 0.138 * ps - hipWorldY);
              }
              continue;
            }
          }

          if (box.supportsTopSurface && box.part === 'solid_box') {
            const clearingTop =
              highestFootY >= box.maxY * 0.65 &&
              (lowestFootY > 0.12 * ps || hipWorldY > restHipY + 0.06 * ps);
            if (clearingTop) {
              if (
                Math.abs(candLoc.lx - box.centerXZ[0]) < box.halfExtentsXZ[0] + 0.20 * ps &&
                Math.abs(candLoc.lz - box.centerXZ[1]) < box.halfExtentsXZ[1] + 0.20 * ps
              ) {
                const footLift = box.maxY + 0.03 * ps - lowestFootY;
                const skirtClearance = prop.kind === 'vault_wall_0_75m' ? 0.30 * s : 0.21 * s;
                // Keep lower pelvis & long Male Viking tunic hem cleanly above the rounded vault rail.
                const skirtLift = box.maxY + skirtClearance - hipWorldY;
                candYDelta = Math.max(candYDelta, footLift, skirtLift);
              }
              continue;
            }
          }

          if (lowestFootY >= box.maxY - 0.03 * ps || headCrownY <= box.minY) {
            continue;
          }

          const isSeatedFrontBackrest =
            box.part === 'backrest' &&
            prevLoc.lz >= -0.08 * ps &&
            candLoc.lz >= -0.08 * ps &&
            (prop.id.startsWith('auto:') || hipWorldY < restHipY * 0.93);
          const pad = isSeatedFrontBackrest
            ? 0.035 * ps
            : box.part === 'backrest'
              ? bodyRadius * 0.96
              : box.part === 'vault_plinth' || box.part === 'dummy_base'
                ? bodyRadius * 0.72
                : bodyRadius;
          const rxBox = box.halfExtentsXZ[0] + pad;
          const rzBox = box.halfExtentsXZ[1] + pad;
          const hit = sweepLocalSegmentAgainstBoxXZ(
            prevLoc.lx,
            prevLoc.lz,
            candLoc.lx,
            candLoc.lz,
            box.centerXZ[0],
            box.centerXZ[1],
            rxBox,
            rzBox,
          );
          if (hit.blocked) {
            const wd = vectorPropLocalToWorldXZ(prop, hit.lx - candLoc.lx, hit.lz - candLoc.lz);
            candX += wd.wx;
            candZ += wd.wz;
            if (!isSeatedFrontBackrest && hit.penetration > bestPenetration) {
              const wn = vectorPropLocalToWorldXZ(prop, hit.nx, hit.nz);
              bestProp = prop;
              bestNx = wn.wx;
              bestNz = wn.wz;
              bestPenetration = hit.penetration;
              bestHeadHit = false;
            }
          } else if (!isSeatedFrontBackrest) {
            // Also detect firm grazing contact against the live shell when offline clamps
            // already halted the pelvis trajectory right against the expanded face.
            const dlx = candLoc.lx - box.centerXZ[0];
            const dlz = candLoc.lz - box.centerXZ[1];
            const penX = rxBox - Math.abs(dlx);
            const penZ = rzBox - Math.abs(dlz);
            const nearXFace = penX >= -0.018 * ps && Math.abs(dlz) <= rzBox + 0.018 * ps;
            const nearZFace = penZ >= -0.018 * ps && Math.abs(dlx) <= rxBox + 0.018 * ps;
            if (nearXFace || nearZFace) {
              let lnx = 0;
              let lnz = 0;
              if (penX > penZ) {
                lnx = dlx >= 0 ? 1 : -1;
              } else {
                lnz = dlz >= 0 ? 1 : -1;
              }
              const stepLx = candLoc.lx - prevLoc.lx;
              const stepLz = candLoc.lz - prevLoc.lz;
              const inwardDot = stepLx * lnx + stepLz * lnz;
              if (inwardDot < -0.001 || (penX > -0.005 * ps && penZ > -0.005 * ps && pass === 0)) {
                const grazingPen = Math.max(0.012 * s, Math.min(penX, penZ) > 0 ? Math.min(penX, penZ) : 0.012 * s);
                if (grazingPen > bestPenetration) {
                  const wn = vectorPropLocalToWorldXZ(prop, lnx, lnz);
                  bestProp = prop;
                  bestNx = wn.wx;
                  bestNz = wn.wz;
                  bestPenetration = grazingPen;
                  bestHeadHit = false;
                }
              }
            }
          }
        }
      }
    }

    const totalDx = candX - rawX;
    const totalDz = candZ - rawZ;
    if (Math.abs(totalDx) > 1e-5 || Math.abs(totalDz) > 1e-5 || Math.abs(candYDelta) > 1e-5) {
      _vTargetWorld.set(_vHipWorld.x + totalDx, _vHipWorld.y + candYDelta, _vHipWorld.z + totalDz);
      if (hipsBone.parent) {
        hipsBone.parent.worldToLocal(_vTargetWorld);
      }
      hipsBone.position.copy(_vTargetWorld);
      host.root.updateMatrixWorld(true);
    }

    // Multi-probe upper-body & knee collision pass: pushes `hips` horizontally so
    // broad Wildkin shoulders, anterior pectoral tunic, hair/head, and bent knees never
    // clip props (e.g., training dummy crossbars, well roof eaves, or archway beams).
    const torsoRadius = Math.max(0.242 * s, host.contract.measurements.chestDepthM * 0.78);
    const bodyProbes: ReadonlyArray<readonly [string, number, number, number]> = [
      ['chest', torsoRadius, 0, 0],
      // Forward sternum offset accounts for spinal bone sitting dorsally inside the ribcage.
      ['chest', torsoRadius * 0.96, 0.05 * s, 0.065 * s],
      ['upperArm.L', 0.145 * s, 0, 0],
      ['upperArm.R', 0.145 * s, 0, 0],
      ['head', 0.15 * s, 0.07 * s, 0],
      ['shin.L', 0.112 * s, 0, 0],
      ['shin.R', 0.112 * s, 0, 0],
    ];
    for (let pass = 0; pass < 2; pass++) {
      let pushX = 0;
      let pushZ = 0;
      let worstPush = 0;
      for (const [bName, probeR, yOff, fwdOff] of bodyProbes) {
        const pb = host.rig.boneByName.get(bName);
        if (!pb) continue;
        pb.getWorldPosition(_vTmpJoint);
        if (Math.abs(fwdOff) > 1e-4) {
          pb.getWorldQuaternion(_qLimbParent);
          _vHandFwd.set(0, 0, fwdOff).applyQuaternion(_qLimbParent);
          _vTmpJoint.add(_vHandFwd);
        }
        const py = _vTmpJoint.y + yOff;
        for (const prop of this.props) {
          const ps = prop.scaleFactor;
          for (const box of getEffectivePropColliders(prop)) {
            if (box.part === 'overhead_beam') {
              if (py + probeR <= box.minY || py - probeR >= box.maxY) continue;
            } else if (box.part === 'seat_base') {
              const loc = pointToPropLocalXZ(prop, _vTmpJoint.x, _vTmpJoint.z);
              if (
                hipWorldY < restHipY * 0.93 &&
                loc.lz >= -0.08 * ps &&
                (bName !== 'shin.L' && bName !== 'shin.R' || py >= box.maxY - 0.04 * ps)
              ) {
                continue;
              }
            } else if (box.part === 'backrest') {
              const loc = pointToPropLocalXZ(prop, _vTmpJoint.x, _vTmpJoint.z);
              if (hipWorldY < restHipY * 0.93 && loc.lz >= -0.08 * ps) {
                continue;
              }
            } else if (box.supportsTopSurface && lowestFootY >= box.maxY - 0.04 * ps) {
              continue;
            }
            const push = resolvePointOutOfPropBox(prop, box, _vTmpJoint.x, py, _vTmpJoint.z, probeR, false);
            if (!push) continue;
            if (push.penetration > worstPush) {
              worstPush = push.penetration;
              pushX = push.dx;
              pushZ = push.dz;
              if (push.penetration > bestPenetration) {
                const lenP = Math.hypot(push.dx, push.dz) || 1;
                bestProp = prop;
                bestNx = push.dx / lenP;
                bestNz = push.dz / lenP;
                bestPenetration = push.penetration;
                bestHeadHit = bName === 'head';
              }
            }
          }
        }
      }
      if (worstPush <= 1e-4) break;
      candX += pushX;
      candZ += pushZ;
      hipsBone.getWorldPosition(_vHipWorld);
      _vTargetWorld.set(_vHipWorld.x + pushX, _vHipWorld.y, _vHipWorld.z + pushZ);
      if (hipsBone.parent) {
        hipsBone.parent.worldToLocal(_vTargetWorld);
      }
      hipsBone.position.copy(_vTargetWorld);
      host.root.updateMatrixWorld(true);
    }
    this.lastResolvedRootXZ = { x: candX, z: candZ };

    if (bestProp && bestPenetration > 0.0015 * s) {
      const impactSpeed = dtSec > 1e-4 ? Math.min(6.0, bestPenetration / dtSec) : 1.6;
      this.triggerPropCollision(bestProp, -bestNx, -bestNz, impactSpeed);
      if (bestProp.kind === 'training_dummy') {
        this.triggerDummyHit(bestProp, -bestNx, -bestNz, Math.min(14, Math.max(6.5, impactSpeed * 3.8)));
      }

      hipsBone.getWorldQuaternion(_qBodyWorld);
      _vHandFwd.set(0, 0, 1).applyQuaternion(_qBodyWorld);
      const fwdDot = bestNx * _vHandFwd.x + bestNz * _vHandFwd.z;
      const rightDot = bestNx * _vHandFwd.z - bestNz * _vHandFwd.x;
      const gain = Math.min(1.6, impactSpeed * 0.45);
      this.recoilVelPitch += (bestHeadHit ? 4.5 : fwdDot * 5.2) * gain;
      this.recoilVelRoll += -rightDot * 4.2 * gain;
      this.activeCollisionPropId = bestProp.id;
      this.activeCollisionHoldSec = 0.42;
      this.lastCollidedPropId = bestProp.id;
      this.lastCollisionSpeed = impactSpeed;
    } else if (dtSec > 0) {
      this.activeCollisionHoldSec = Math.max(0, this.activeCollisionHoldSec - dtSec);
      if (this.activeCollisionHoldSec <= 0) {
        this.activeCollisionPropId = null;
      }
    }

    if (dtSec > 0) {
      const accP = -95 * this.recoilPitch - 11.0 * this.recoilVelPitch;
      const accR = -95 * this.recoilRoll - 11.0 * this.recoilVelRoll;
      this.recoilVelPitch += accP * dtSec;
      this.recoilVelRoll += accR * dtSec;
      this.recoilPitch = Math.max(-0.28, Math.min(0.28, this.recoilPitch + this.recoilVelPitch * dtSec));
      this.recoilRoll = Math.max(-0.28, Math.min(0.28, this.recoilRoll + this.recoilVelRoll * dtSec));
    }

    if (Math.abs(this.recoilPitch) > 1e-4 || Math.abs(this.recoilRoll) > 1e-4) {
      for (const [bName, weight] of [
        ['spine', 0.45],
        ['chest', 0.35],
        ['neck', 0.20],
      ] as const) {
        const b = host.rig.boneByName.get(bName);
        if (!b) continue;
        _eulerRecoil.set(this.recoilPitch * weight, 0, this.recoilRoll * weight, 'XYZ');
        _qRecoilDelta.setFromEuler(_eulerRecoil);
        b.quaternion.multiply(_qRecoilDelta).normalize();
        this.lastAppliedRecoilQuats.set(bName, {
          delta: _qRecoilDelta.clone(),
          post: b.quaternion.clone(),
        });
      }
      host.root.updateMatrixWorld(true);
    }

    // Compute anatomical bend hints from posed pelvis for knee (+fwd) and elbow (-fwd).
    hipsBone.getWorldQuaternion(_qBodyWorld);
    const kneeBendDir = new THREE.Vector3(0, 0, 1).applyQuaternion(_qBodyWorld).normalize();
    const elbowBendDirL = new THREE.Vector3(0.35, 0, -1).applyQuaternion(_qBodyWorld).normalize();
    const elbowBendDirR = new THREE.Vector3(-0.35, 0, -1).applyQuaternion(_qBodyWorld).normalize();

    // Articulated limb anti-clipping pass (boots + elbows + wrists + fingertips).
    const handSpanM = Math.max(0.11 * s, host.contract.measurements.handLengthM * 0.85);
    const checkLimbPointPushout = (
      px: number,
      py: number,
      pz: number,
      radiusM: number,
      allowTopExit: boolean,
      isArmLimb: boolean,
      isHandTip = false,
    ): PropPointPushout | null => {
      let best: PropPointPushout | null = null;
      for (const prop of this.props) {
        const ps = prop.scaleFactor;
        for (const box of getEffectivePropColliders(prop)) {
          if (box.part === 'overhead_beam') continue;
          if (!isArmLimb && box.part === 'well_roof') continue;
          if (box.part === 'seat_base' && (prop.id.startsWith('auto:') || hipWorldY < restHipY * 0.90)) {
            if (isArmLimb || py >= box.maxY - 0.03 * ps) continue;
          }
          if (box.supportsTopSurface && lowestFootY >= box.maxY - 0.04 * ps && py >= box.maxY - 0.06 * ps) {
            continue;
          }
          // Allow only wrist/fingertips close to well upright posts so fitted bicep sleeves clear cleanly.
          const rEff =
            isHandTip && box.part === 'well_post' ? Math.min(radiusM, 0.050 * ps) : radiusM;
          const push = resolvePointOutOfPropBox(prop, box, px, py, pz, rEff, allowTopExit);
          if (push && (!best || push.penetration > best.penetration)) {
            best = push;
          }
        }
      }
      return best;
    };

    for (let pass = 0; pass < 3; pass++) {
      // 1. Boots (ankle, toe ball, tall Viking cuff/lower shin, toe cap, and heel counter).
      for (const side of ['L', 'R'] as const) {
        const thighBone = host.rig.boneByName.get(`thigh.${side}`);
        const shinBone = host.rig.boneByName.get(`shin.${side}`);
        const footBone = host.rig.boneByName.get(`foot.${side}`);
        const toeBone = host.rig.boneByName.get(`toe.${side}`);
        if (!thighBone || !shinBone || !footBone) continue;

        footBone.getWorldPosition(_vFootLWorld);
        if (toeBone) {
          toeBone.getWorldPosition(_vFootRWorld);
        } else {
          _vFootRWorld.copy(_vFootLWorld);
        }
        shinBone.getWorldPosition(_vTmpJoint);
        const bootDir = _vFootRWorld.clone().sub(_vFootLWorld);
        const hasBootDir = bootDir.length() > 0.02;
        if (hasBootDir) {
          bootDir.normalize();
        }
        const bootPoints: Array<{ pt: THREE.Vector3; rad: number }> = [
          { pt: _vFootLWorld.clone(), rad: 0.072 * s },
          { pt: _vFootRWorld.clone(), rad: 0.074 * s },
          { pt: _vFootLWorld.clone().lerp(_vTmpJoint, 0.38), rad: 0.078 * s },
          ...(hasBootDir
            ? [
                { pt: _vFootRWorld.clone().addScaledVector(bootDir, 0.055 * s), rad: 0.054 * s },
                { pt: _vFootLWorld.clone().addScaledVector(bootDir, -0.045 * s), rad: 0.058 * s },
              ]
            : []),
        ];
        for (const bp of bootPoints) {
          const push = checkLimbPointPushout(bp.pt.x, bp.pt.y, bp.pt.z, bp.rad, true, false, false);
          if (!push || push.penetration <= 1e-4) continue;
          _vTargetWorld.set(bp.pt.x + push.dx, bp.pt.y + push.dy, bp.pt.z + push.dz);
          pullLimbPointOut(host.root, thighBone, shinBone, bp.pt, _vTargetWorld, kneeBendDir);
          break;
        }
      }

      // 2. Tunic sleeve/bicep, elbows, wrists, and extended fingertips using 2-bone arm retraction.
      for (const side of ['L', 'R'] as const) {
        const upperArm = host.rig.boneByName.get(`upperArm.${side}`);
        const foreArm = host.rig.boneByName.get(`foreArm.${side}`);
        const handBone = host.rig.boneByName.get(`hand.${side}`);
        if (!upperArm || !foreArm || !handBone) continue;
        const bendDir = side === 'L' ? elbowBendDirL : elbowBendDirR;

        upperArm.getWorldPosition(_vParentPos);
        foreArm.getWorldPosition(_vTmpJoint);
        const bicepPt = _vParentPos.clone().lerp(_vTmpJoint, 0.55);
        const bicepPush = checkLimbPointPushout(bicepPt.x, bicepPt.y, bicepPt.z, 0.088 * s, true, true, false);
        if (bicepPush && bicepPush.penetration > 1e-4) {
          _vLimbFrom.subVectors(bicepPt, _vParentPos);
          _vTargetWorld.set(
            bicepPt.x + bicepPush.dx,
            bicepPt.y + bicepPush.dy,
            bicepPt.z + bicepPush.dz,
          );
          _vLimbTo.subVectors(_vTargetWorld, _vParentPos);
          rotateBoneByWorldArc(upperArm, _vLimbFrom, _vLimbTo);
          host.root.updateMatrixWorld(true);
        }

        foreArm.getWorldPosition(_vTmpJoint);
        const elbowPush = checkLimbPointPushout(_vTmpJoint.x, _vTmpJoint.y, _vTmpJoint.z, 0.084 * s, true, true, false);
        if (elbowPush && elbowPush.penetration > 1e-4) {
          upperArm.getWorldPosition(_vParentPos);
          _vLimbFrom.subVectors(_vTmpJoint, _vParentPos);
          _vTargetWorld.set(
            _vTmpJoint.x + elbowPush.dx,
            _vTmpJoint.y + elbowPush.dy,
            _vTmpJoint.z + elbowPush.dz,
          );
          _vLimbTo.subVectors(_vTargetWorld, _vParentPos);
          rotateBoneByWorldArc(upperArm, _vLimbFrom, _vLimbTo);
          host.root.updateMatrixWorld(true);
        }

        foreArm.getWorldPosition(_vTmpJoint);
        handBone.getWorldPosition(_vCurrHand);
        const midForeArmPt = _vTmpJoint.clone().lerp(_vCurrHand, 0.5);
        const midForeArmPush = checkLimbPointPushout(
          midForeArmPt.x,
          midForeArmPt.y,
          midForeArmPt.z,
          0.068 * s,
          true,
          true,
          false,
        );
        if (midForeArmPush && midForeArmPush.penetration > 1e-4) {
          _vTargetWorld.set(
            midForeArmPt.x + midForeArmPush.dx,
            midForeArmPt.y + midForeArmPush.dy,
            midForeArmPt.z + midForeArmPush.dz,
          );
          pullLimbPointOut(host.root, upperArm, foreArm, midForeArmPt, _vTargetWorld, bendDir);
        }

        handBone.getWorldPosition(_vCurrHand);
        const wristPush = checkLimbPointPushout(_vCurrHand.x, _vCurrHand.y, _vCurrHand.z, 0.072 * s, true, true, true);
        if (wristPush && wristPush.penetration > 1e-4) {
          _vTargetWorld.set(
            _vCurrHand.x + wristPush.dx,
            _vCurrHand.y + wristPush.dy,
            _vCurrHand.z + wristPush.dz,
          );
          pullLimbPointOut(host.root, upperArm, foreArm, _vCurrHand, _vTargetWorld, bendDir);
        }

        // Probe palm and fingertips along handBone's distal -Y axis so flexed wrists stay guarded.
        for (const spanFactor of [0.5, 1.0]) {
          handBone.getWorldPosition(_vCurrHand);
          handBone.getWorldQuaternion(_qHandWorld);
          const handDistalDir = new THREE.Vector3(0, -1, 0).applyQuaternion(_qHandWorld).normalize();
          const pt = _vCurrHand.clone().addScaledVector(handDistalDir, handSpanM * spanFactor);
          const push = checkLimbPointPushout(pt.x, pt.y, pt.z, 0.064 * s, true, true, true);
          if (push && push.penetration > 1e-4) {
            _vTargetWorld.set(pt.x + push.dx, pt.y + push.dy, pt.z + push.dz);
            pullLimbPointOut(host.root, upperArm, foreArm, pt, _vTargetWorld, bendDir);
          }
        }
      }
    }

    host.rig.skeleton?.update();
    return { collidedPropId: bestProp?.id ?? null };
  }

  /**
   * Prevents held melee weapons and off-hand bucklers from slicing through solid
   * courtyard props by lifting or deflecting the wielding arm after hit detection.
   */
  resolveHeldWeaponCollision(
    host: PropAttachableCharacter & { root: THREE.Group },
    weaponId: Exclude<HeldPropId, 'auto'>,
  ): void {
    if (this.props.length === 0 || weaponId === 'none') return;
    const handR = host.rig.boneByName.get('hand.R');
    const upperArmR = host.rig.boneByName.get('upperArm.R');
    const foreArmR = host.rig.boneByName.get('foreArm.R');
    if (!handR || !upperArmR || !foreArmR) return;

    const s = 1 / computeSomaPositionScale(host.contract);
    const hScale = host.contract.measurements.heightM / 1.75;
    const wr = host.contract.measurements.wristRadiusM;
    const hl = host.contract.measurements.handLengthM;
    const baseRadius = 0.058 * s;

    // Express weapon probe samples in `hand.R` local coordinates so they match the
    // rendered mesh origin `(wr*0.62, -hl*0.54, 0.01*hScale)` and mount rotation identically.
    const mountRotX =
      weaponId === 'staff'
        ? Math.PI * 0.16
        : weaponId === 'axe'
          ? Math.PI * 0.44
          : weaponId === 'hammer'
            ? Math.PI * 0.45
            : Math.PI / 2;
    const mountQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), mountRotX);
    const toHandLocal = (lx: number, ly: number, lz: number): THREE.Vector3 => {
      const v = new THREE.Vector3(lx, ly, lz).applyQuaternion(mountQ);
      v.x += wr * 0.62;
      v.y += -hl * 0.54;
      v.z += 0.01 * hScale;
      return v;
    };

    const sampleLocalSpecs: ReadonlyArray<{ v: THREE.Vector3; r: number }> =
      weaponId === 'staff'
        ? [-0.71, -0.35, 0.0, 0.28, 0.62, 0.95].map((t) => ({
            v: toHandLocal(0, t * hScale, 0),
            r: baseRadius,
          }))
        : weaponId === 'hammer'
          ? [
              { v: toHandLocal(0, 0.48 * hScale, -0.078 * hScale), r: 0.068 * s },
              { v: toHandLocal(0, 0.48 * hScale, 0.065 * hScale), r: 0.068 * s },
              { v: toHandLocal(0, 0.48 * hScale, 0), r: 0.068 * s },
              { v: toHandLocal(0, 0.28 * hScale, 0), r: baseRadius },
              { v: toHandLocal(0, 0.06 * hScale, 0), r: 0.036 * s },
              // Guard lower haft butt so low strikes or idle rests never sink into the anvil face.
              { v: toHandLocal(0, -0.15 * hScale, 0), r: 0.036 * s },
            ]
          : weaponId === 'axe'
            ? [
                { v: toHandLocal(0, 0.70 * hScale, 0), r: 0.042 * s },
                { v: toHandLocal(0, 0.68 * hScale, -0.18 * hScale), r: 0.044 * s },
                { v: toHandLocal(0, 0.58 * hScale, -0.15 * hScale), r: 0.062 * s },
                { v: toHandLocal(0, 0.47 * hScale, -0.18 * hScale), r: 0.044 * s },
                { v: toHandLocal(0, 0.58 * hScale, -0.04 * hScale), r: 0.058 * s },
                { v: toHandLocal(0, 0.32 * hScale, 0), r: 0.042 * s },
                { v: toHandLocal(0, -0.18 * hScale, 0), r: 0.036 * s },
              ]
            : [
                ...[0.98, 0.80, 0.62, 0.44, 0.26, 0.09].map((t) => ({
                  v: toHandLocal(0, t * hScale, 0),
                  r: baseRadius,
                })),
                { v: toHandLocal(0, -0.092 * hScale, 0), r: 0.036 * s },
                { v: toHandLocal(-0.09 * hScale, 0.092 * hScale, 0), r: 0.036 * s },
                { v: toHandLocal(0.09 * hScale, 0.092 * hScale, 0), r: 0.036 * s },
              ];

    const hipsBone = host.rig.boneByName.get('hips');
    if (hipsBone) {
      hipsBone.getWorldQuaternion(_qBodyWorld);
    } else {
      _qBodyWorld.identity();
    }
    const bendDirR = new THREE.Vector3(-0.35, 0, -1).applyQuaternion(_qBodyWorld).normalize();
    const bendDirL = new THREE.Vector3(0.35, 0, -1).applyQuaternion(_qBodyWorld).normalize();

    const findWeaponPointPushout = (
      pt: THREE.Vector3,
      radM: number,
      includeOverheadBeam: boolean,
    ): PropPointPushout | null => {
      let bestPush: PropPointPushout | null = null;
      for (const prop of this.props) {
        const ps = prop.scaleFactor;
        for (const box of getEffectivePropColliders(prop)) {
          if (box.part === 'overhead_beam') {
            if (!includeOverheadBeam) continue;
            if (pt.y + radM <= box.minY || pt.y - radM >= box.maxY) continue;
            const loc = pointToPropLocalXZ(prop, pt.x, pt.z);
            if (
              Math.abs(loc.lx - box.centerXZ[0]) < box.halfExtentsXZ[0] + radM &&
              Math.abs(loc.lz - box.centerXZ[1]) < box.halfExtentsXZ[1] + radM
            ) {
              const dyDown = box.minY - radM - pt.y - 0.02 * ps;
              const pushBeam: PropPointPushout = {
                dx: 0,
                dy: dyDown,
                dz: 0,
                penetration: Math.abs(dyDown),
              };
              if (!bestPush || pushBeam.penetration > bestPush.penetration) {
                bestPush = pushBeam;
              }
            }
            continue;
          }
          const push = resolvePointOutOfPropBox(prop, box, pt.x, pt.y, pt.z, radM, true);
          if (push && (!bestPush || push.penetration > bestPush.penetration)) {
            bestPush = push;
          }
        }
      }
      return bestPush;
    };

    for (let pass = 0; pass < 4; pass++) {
      host.root.updateMatrixWorld(true);
      handR.getWorldPosition(_vCurrHand);
      handR.getWorldQuaternion(_qHandWorld);

      for (const spec of sampleLocalSpecs) {
        const samplePt = _vHandFwd.copy(spec.v).applyQuaternion(_qHandWorld).add(_vCurrHand).clone();
        const radM = spec.r;
        const bestPush = findWeaponPointPushout(samplePt, radM, true);
        if (bestPush && bestPush.penetration > 1e-4) {
          _vTargetWorld.set(
            samplePt.x + bestPush.dx,
            samplePt.y + bestPush.dy,
            samplePt.z + bestPush.dz,
          );
          pullLimbPointOut(host.root, upperArmR, foreArmR, samplePt, _vTargetWorld, bendDirR);

          // Wrist-pivot fallback: if two-bone arm retraction bottoms out (e.g. tall axe/staff
          // held under an archway beam or hammer haft butt by an anvil), tilt hand.R clear.
          handR.getWorldPosition(_vCurrHand);
          handR.getWorldQuaternion(_qHandWorld);
          const postPt = spec.v.clone().applyQuaternion(_qHandWorld).add(_vCurrHand);
          if (postPt.distanceTo(_vCurrHand) > 0.16 * s) {
            const residualPush = findWeaponPointPushout(postPt, radM, true);
            if (residualPush && residualPush.penetration > 0.005 * s) {
              const fromWrist = postPt.clone().sub(_vCurrHand);
              const toWrist = fromWrist
                .clone()
                .add(new THREE.Vector3(residualPush.dx, residualPush.dy, residualPush.dz));
              rotateBoneByWorldArc(handR, fromWrist, toWrist);
              host.root.updateMatrixWorld(true);
            }
          }
          break;
        }
      }

      // Check off-hand dorsal buckler when wielding sword & buckler.
      if (weaponId === 'sword_buckler') {
        const handL = host.rig.boneByName.get('hand.L');
        const upperArmL = host.rig.boneByName.get('upperArm.L');
        const foreArmL = host.rig.boneByName.get('foreArm.L');
        if (handL && upperArmL && foreArmL) {
          handL.getWorldPosition(_vTmpJoint);
          const bucklerR = 0.21 * s;
          const bestShield = findWeaponPointPushout(_vTmpJoint, bucklerR, false);
          if (bestShield && bestShield.penetration > 1e-4) {
            _vTargetWorld.set(
              _vTmpJoint.x + bestShield.dx,
              _vTmpJoint.y + bestShield.dy,
              _vTmpJoint.z + bestShield.dz,
            );
            pullLimbPointOut(host.root, upperArmL, foreArmL, _vTmpJoint, _vTargetWorld, bendDirL);
          }
        }
      }
    }

    host.rig.skeleton?.update();
  }


  /** Evaluates the character's 3D Center of Mass, heel-line margin, and seat support. */
  evaluateCenterOfMassAndSupport(host: PropAttachableCharacter & { root: THREE.Group }) {
    return this.gravityFall.evaluateCenterOfMassAndSupport(host, this.props);
  }

  /**
   * Simulates physical gravity balance: if a character attempts to sit "on air"
   * without an underlying seat collider (CoM behind heels), topples backward onto
   * their back and animates a full sit-up -> crouch -> stand-up recovery.
   */
  resolveCharacterGravityBalance(
    host: PropAttachableCharacter & { root: THREE.Group },
    dtSec: number,
  ): void {
    const res = this.gravityFall.resolve(host, this.props, dtSec);
    if (res.resolvedRootXZ) {
      this.lastResolvedRootXZ = res.resolvedRootXZ;
    }
  }

    /** Advances spring-damper physics on every prop, runs collision & gravity balance, and checks melee impacts. */
  update(
    dtSec: number,
    host?: PropAttachableCharacter & { root: THREE.Group },
    weaponOrHasWeapon: Exclude<HeldPropId, 'auto'> | boolean = false,
  ): void {
    const dt = Math.min(0.05, Math.max(0, dtSec));
    const weaponId: Exclude<HeldPropId, 'auto'> =
      typeof weaponOrHasWeapon === 'boolean'
        ? weaponOrHasWeapon
          ? 'sword'
          : 'none'
        : weaponOrHasWeapon;

    if (host) {
      this.resolveCharacterCollision(host, dt);
      this.resolveCharacterGravityBalance(host, dt);
    }

    for (const p of this.props) {
      const dp = p.dummyPhysics;
      if (dp && dt > 0) {
        // Underdamped spring oscillator around vertical rest (k=72, damping=7.8).
        const stiffness = 72;
        const damping = 7.8;
        const accX = -stiffness * dp.angleX - damping * dp.velX;
        const accZ = -stiffness * dp.angleZ - damping * dp.velZ;
        dp.velX += accX * dt;
        dp.velZ += accZ * dt;
        dp.angleX = Math.max(-0.52, Math.min(0.52, dp.angleX + dp.velX * dt));
        dp.angleZ = Math.max(-0.52, Math.min(0.52, dp.angleZ + dp.velZ * dt));
        dp.pivotGroup.rotation.set(dp.angleX, 0, dp.angleZ);
        dp.hitFlash = Math.max(0, dp.hitFlash - dt * 2.6);
        dp.cooldownSec = Math.max(0, dp.cooldownSec - dt);
      }

      const cp = p.contactPhysics;
      if (dt > 0) {
        const accX = -115 * cp.angleX - 12.5 * cp.velX;
        const accZ = -115 * cp.angleZ - 12.5 * cp.velZ;
        cp.velX += accX * dt;
        cp.velZ += accZ * dt;
        cp.angleX = Math.max(-0.14, Math.min(0.14, cp.angleX + cp.velX * dt));
        cp.angleZ = Math.max(-0.14, Math.min(0.14, cp.angleZ + cp.velZ * dt));
        cp.contactFlash = Math.max(0, cp.contactFlash - dt * 2.4);
        cp.cooldownSec = Math.max(0, cp.cooldownSec - dt);
        p.group.rotation.set(cp.angleX, p.yaw, cp.angleZ);
      }

      const isHover = p.id === this.highlightedId;
      const isNear = p.id === this.nearestId;

      const ch = p.chestPhysics;
      if (ch) {
        if (dt > 0) {
          ch.cooldownSec = Math.max(0, ch.cooldownSec - dt);
          ch.targetOpenSec = Math.max(0, ch.targetOpenSec - dt);
          const targetAngle = ch.targetOpenSec > 0 ? -1.18 : 0;
          const lerpRate = Math.min(1, dt * 6.5);
          ch.lidAngle = ch.lidAngle + (targetAngle - ch.lidAngle) * lerpRate;
          ch.lidPivotGroup.rotation.x = ch.lidAngle;
        }
        const open01 = Math.min(1, Math.abs(ch.lidAngle) / 1.18);
        ch.hoardMat.emissiveIntensity = 0.25 + open01 * 1.1;
      }

      const av = p.anvilPhysics;
      if (av) {
        if (dt > 0) {
          av.cooldownSec = Math.max(0, av.cooldownSec - dt);
          av.sparkFlash = Math.max(0, av.sparkFlash - dt * 3.4);
          av.billetHeat = Math.max(0.32, av.billetHeat - dt * 0.45);
        }
        av.sparkMat.opacity = av.sparkFlash * 0.95;
        const sc = 0.8 + (1 - av.sparkFlash) * 1.45;
        av.sparkMesh.scale.set(sc, sc, sc);
        av.billetMat.emissiveIntensity = 0.45 + av.billetHeat * 1.25;
      }

      const rk = p.rackPhysics;
      if (rk && dt > 0) {
        rk.cooldownSec = Math.max(0, rk.cooldownSec - dt);
        rk.drawFlash = Math.max(0, rk.drawFlash - dt * 2.5);
        rk.rackPivotGroup.rotation.z = Math.sin(rk.drawFlash * Math.PI * 5) * rk.drawFlash * 0.035;
      }

      const wl = p.wellPhysics;
      if (wl && dt > 0) {
        wl.cooldownSec = Math.max(0, wl.cooldownSec - dt);
        wl.crankAngle += wl.crankVel * dt;
        wl.crankVel *= Math.exp(-2.8 * dt);
        if (wl.crankVel < 0.08 && wl.bucketLift01 > 0) {
          wl.bucketLift01 = Math.max(0, wl.bucketLift01 - dt * 0.18);
        }
        wl.winchPivotGroup.rotation.x = wl.crankAngle;
        wl.bucketGroup.position.y = wl.bucketDropY + wl.bucketLift01 * 0.36 * p.scaleFactor;
      }

      const cf = p.campfirePhysics;
      if (cf && dt > 0) {
        cf.cooldownSec = Math.max(0, cf.cooldownSec - dt);
        cf.flameTime += dt;
        cf.stokeBoost = Math.max(0, cf.stokeBoost - dt * 0.75);
        const f1 = Math.sin(cf.flameTime * 9.5) * 0.08 + Math.cos(cf.flameTime * 15.2) * 0.05;
        const boost = 1 + cf.stokeBoost * 0.55;
        cf.flameGroup.scale.set(
          (0.96 + f1 * 0.4) * boost,
          (1.0 + f1 * 1.1) * boost,
          (0.96 - f1 * 0.4) * boost,
        );
        cf.flameGroup.rotation.y = cf.flameTime * 1.1;
        cf.emberMat.emissiveIntensity = 0.85 + Math.sin(cf.flameTime * 4.2) * 0.25 + cf.stokeBoost * 0.8;
      }

      const flash = Math.max(
        dp?.hitFlash ?? 0,
        av?.sparkFlash ?? 0,
        rk?.drawFlash ?? 0,
        cf?.stokeBoost ?? 0,
        cp.contactFlash,
      );
      if (cp.contactFlash > 0.05) {
        p.ringMat.color.setHex(0xf97316);
      } else {
        p.ringMat.color.setHex(p.baseRingColorHex);
      }
      p.ringMat.opacity = Math.max(isHover ? 0.85 : isNear ? 0.42 : 0.0, flash * 0.95);
    }

    // Live weapon/fist & hand proximity triggers against Training Dummy and all interactive stations.
    if (host && dt > 1e-4) {
      const handR = host.rig.boneByName.get('hand.R');
      const handL = host.rig.boneByName.get('hand.L');
      if (handR) {
        host.root.updateMatrixWorld(true);
        handR.getWorldPosition(_vCurrHand);
        handR.getWorldQuaternion(_qHandWorld);
        const reachSpec = resolveWeaponReachM(weaponId, host.contract);
        if (weaponId === 'staff') {
          _vHandFwd.set(0, 0.876, 0.482);
        } else if (weaponId === 'axe' || weaponId === 'hammer') {
          _vHandFwd.set(0, 0.187, 0.982);
        } else {
          _vHandFwd.set(0, 0, 1);
        }
        _vHandFwd.applyQuaternion(_qHandWorld);
        _vTip.copy(_vCurrHand).addScaledVector(_vHandFwd, reachSpec.tipReachFromHandM);

        if (this.hasPrevHand) {
          const dx = _vTip.x - _vPrevHand.x;
          const dy = _vTip.y - _vPrevHand.y;
          const dz = _vTip.z - _vPrevHand.z;
          const speed = Math.hypot(dx, dy, dz) / dt;

          if (handL) {
            handL.getWorldPosition(_vTmpJoint);
          } else {
            _vTmpJoint.copy(_vCurrHand);
          }

          for (const p of this.props) {
            const ps = p.scaleFactor;
            if (p.dummyPhysics && p.dummyPhysics.cooldownSec <= 0 && speed > 1.35) {
              const hitRadius = reachSpec.strikeHitRadiusM;
              const torsoY = p.dummyPhysics.torsoCenterLocalY;
              const dXZ = Math.hypot(_vTip.x - p.position[0], _vTip.z - p.position[2]);
              const dY = Math.abs(_vTip.y - torsoY);
              if (dXZ <= hitRadius && dY <= 0.58 * ps) {
                this.triggerDummyHit(p, dx, dz, Math.min(16, Math.max(7.5, speed * 2.4)));
              }
            }

            if (p.chestPhysics) {
              const dR = Math.hypot(_vCurrHand.x - p.position[0], _vCurrHand.z - p.position[2]);
              const dL = Math.hypot(_vTmpJoint.x - p.position[0], _vTmpJoint.z - p.position[2]);
              // Slightly wider hand reach envelope ensures both Wildkin M5 models and
              // procedural rigs reliably trip the latch sensor after MotionBricks walk-ups.
              if (
                Math.min(dR, dL) <= 0.85 * ps &&
                Math.min(_vCurrHand.y, _vTmpJoint.y) <= p.dimensions[1] + 0.48 * ps &&
                speed > 0.35
              ) {
                this.triggerChestOpen(p, 2.2);
              }
            }

            if (p.anvilPhysics && speed > 0.85) {
              const dAnvilXZ = Math.hypot(_vTip.x - p.position[0], _vTip.z - p.position[2]);
              const anvilTop = p.dimensions[1];
              if (dAnvilXZ <= 0.75 * ps && _vTip.y >= anvilTop * 0.55 && _vTip.y <= anvilTop + 0.44 * ps && dy < -0.01) {
                this.triggerAnvilStrike(p, Math.min(12, speed * 1.4));
              }
            }

            if (p.rackPhysics && speed > 0.55) {
              const dRackXZ = Math.hypot(_vCurrHand.x - p.position[0], _vCurrHand.z - p.position[2]);
              if (dRackXZ <= 0.85 * ps && _vCurrHand.y >= 0.35 * ps && _vCurrHand.y <= p.dimensions[1] + 0.25 * ps) {
                this.triggerWeaponRackDraw(p);
              }
            }

            if (p.wellPhysics && speed > 0.45) {
              const dWellXZ = Math.hypot(_vCurrHand.x - p.position[0], _vCurrHand.z - p.position[2]);
              if (
                dWellXZ <= 0.90 * ps &&
                _vCurrHand.y >= p.dimensions[1] * 0.42 &&
                _vCurrHand.y <= p.dimensions[1] * 0.96
              ) {
                this.triggerWellCrank(p, 0.45);
              }
            }

            if (p.campfirePhysics) {
              const dFireR = Math.hypot(_vCurrHand.x - p.position[0], _vCurrHand.z - p.position[2]);
              const dFireL = Math.hypot(_vTmpJoint.x - p.position[0], _vTmpJoint.z - p.position[2]);
              if (Math.min(dFireR, dFireL) <= 0.88 * ps && Math.min(_vCurrHand.y, _vTmpJoint.y) <= 0.96 * ps) {
                this.triggerCampfireStoke(p);
              }
            }
          }
        }
        _vPrevHand.copy(_vTip);
        this.hasPrevHand = true;
      }
    } else {
      this.hasPrevHand = false;
    }

    // Deflect held weapons and buckler out of solid props after proximity hit triggers run.
    if (host) {
      this.resolveHeldWeaponCollision(host, weaponId);
    }
  }

  getSnapshot(): StagePropsSnapshot {
    let dummyHits = 0;
    let dummyTiltRad = 0;
    let chestOpens = 0;
    let chestLidAngleRad = 0;
    let anvilHits = 0;
    let weaponRackDraws = 0;
    let wellCranks = 0;
    let wellBucketLift01 = 0;
    let campfireStokes = 0;
    for (const p of this.props) {
      if (p.dummyPhysics) {
        dummyHits += p.dummyPhysics.hitCount;
        const tilt = Math.hypot(p.dummyPhysics.angleX, p.dummyPhysics.angleZ);
        if (tilt > dummyTiltRad) dummyTiltRad = tilt;
      }
      if (p.chestPhysics) {
        chestOpens += p.chestPhysics.openCount;
        if (Math.abs(p.chestPhysics.lidAngle) > chestLidAngleRad) {
          chestLidAngleRad = Math.abs(p.chestPhysics.lidAngle);
        }
      }
      if (p.anvilPhysics) anvilHits += p.anvilPhysics.hitCount;
      if (p.rackPhysics) weaponRackDraws += p.rackPhysics.drawCount;
      if (p.wellPhysics) {
        wellCranks += p.wellPhysics.crankCount;
        if (p.wellPhysics.bucketLift01 > wellBucketLift01) {
          wellBucketLift01 = p.wellPhysics.bucketLift01;
        }
      }
      if (p.campfirePhysics) campfireStokes += p.campfirePhysics.stokeCount;
    }
    return {
      mode: this.mode,
      activePropCount: this.props.length,
      highlightedPropId: this.highlightedId,
      nearestPropId: this.nearestId,
      nearestSurfaceDistM: this.nearestSurfaceDistM !== null ? +this.nearestSurfaceDistM.toFixed(3) : null,
      nearestEntryDistM: this.nearestEntryDistM !== null ? +this.nearestEntryDistM.toFixed(3) : null,
      nearestInProbe: this.nearestInProbe,
      dummyHits,
      dummyTiltRad: +dummyTiltRad.toFixed(4),
      chestOpens,
      chestLidAngleRad: +chestLidAngleRad.toFixed(4),
      anvilHits,
      weaponRackDraws,
      wellCranks,
      wellBucketLift01: +wellBucketLift01.toFixed(3),
      campfireStokes,
      totalCollisions: this.totalCollisions,
      activeCollisionPropId: this.activeCollisionPropId,
      lastCollidedPropId: this.lastCollidedPropId,
      lastCollisionSpeed: +this.lastCollisionSpeed.toFixed(2),
      characterRecoilRad: +Math.hypot(this.recoilPitch, this.recoilRoll).toFixed(4),
      ...this.gravityFall.getTelemetry(),
      props: this.props.map((p) => ({
        id: p.id,
        kind: p.kind,
        position: [...p.position] as [number, number, number],
        yaw: +p.yaw.toFixed(3),
      })),
    };
  }

  dispose(): void {
    this.clearProps();
  }
}

