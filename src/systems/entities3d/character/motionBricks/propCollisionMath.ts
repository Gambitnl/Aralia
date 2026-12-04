// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Pure geometry, spatial distance, 2-bone limb pullback IK, and oriented
//   bounding-box math for courtyard props (no Three.js scene state).
//
// WHY IT EXISTS:
//   Collision resolution, waypoint planning, gravity seat-support checks, and
//   live collider lookups all share the exact same prop-local XZ coordinate
//   math. Putting it in one stateless file keeps every caller consistent.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `stageProps.ts`, `characterGravityFall.ts`, and tests via
//              `stageProps.ts` re-exports.
//   Depends on: `three`, `motionBricksClient.ts`, and `stagePropTypes.ts`.
// ============================================================================

import * as THREE from 'three';
import type { MotionBricksPropKind } from './motionBricksClient';
import type {
  InteractivePropInstance,
  PropColliderBox,
  PropDistanceInfo,
} from './stagePropTypes';

// ============================================================================
// SCRATCH VECTORS & LIMB PUSHOUT IK HELPERS
// ============================================================================
// Module-local scratch math objects used during per-frame limb collision pushout
// so pulling an arm, knee, or weapon back out of a wall stays allocation-free.
// ============================================================================

const _vLimbFrom = new THREE.Vector3();
const _vLimbTo = new THREE.Vector3();
const _vEndDelta = new THREE.Vector3();
const _vBendSide = new THREE.Vector3();
const _vDir1 = new THREE.Vector3();
const _vDir2 = new THREE.Vector3();
const _vPosA = new THREE.Vector3();
const _vPosB = new THREE.Vector3();
const _qIdentity = new THREE.Quaternion();
const _qLimbParent = new THREE.Quaternion();
const _qLimbWorldDelta = new THREE.Quaternion();
const _qUpperStep = new THREE.Quaternion();

export function rotateBoneByWorldArc(
  pivotBone: THREE.Object3D,
  fromDirWorld: THREE.Vector3,
  toDirWorld: THREE.Vector3,
  blend = 1.0,
): void {
  if (!pivotBone.parent || fromDirWorld.lengthSq() < 1e-8 || toDirWorld.lengthSq() < 1e-8) return;
  _vLimbFrom.copy(fromDirWorld).normalize();
  _vLimbTo.copy(toDirWorld).normalize();
  _qLimbWorldDelta.setFromUnitVectors(_vLimbFrom, _vLimbTo);
  if (blend < 0.999) {
    _qLimbWorldDelta.slerp(_qIdentity, 1 - blend);
  }
  pivotBone.parent.updateWorldMatrix(true, false);
  pivotBone.parent.getWorldQuaternion(_qLimbParent);
  const invP = _qLimbParent.clone().invert();
  const localDelta = invP.multiply(_qLimbWorldDelta).multiply(_qLimbParent);
  pivotBone.quaternion.premultiply(localDelta).normalize();
}

/**
 * Resolves a 2-bone limb chain (`upperBone -> midBone -> endPointWorld`) so
 * `endPointWorld` pulls cleanly to `targetWorld` without hyperextension or
 * axial lock even when poking straight into a solid wall along the limb axis.
 */
export function pullLimbPointOut(
  rootObj: THREE.Object3D,
  upperBone: THREE.Object3D,
  midBone: THREE.Object3D,
  endPointWorld: THREE.Vector3,
  targetWorld: THREE.Vector3,
  fallbackBendDirWorld: THREE.Vector3,
): void {
  upperBone.getWorldPosition(_vPosA);
  midBone.getWorldPosition(_vPosB);
  const v1 = _vLimbFrom.subVectors(_vPosB, _vPosA);
  const l1 = v1.length();
  const v2 = _vEndDelta.subVectors(endPointWorld, _vPosB);
  const l2 = v2.length();

  if (l1 < 1e-3 || l2 < 1e-3) {
    _vLimbTo.subVectors(targetWorld, _vPosA);
    rotateBoneByWorldArc(upperBone, _vEndDelta.subVectors(endPointWorld, _vPosA), _vLimbTo);
    rootObj.updateMatrixWorld(true);
    return;
  }

  const v1Orig = v1.clone();
  const v2Orig = v2.clone();
  const toTarget = _vLimbTo.subVectors(targetWorld, _vPosA);
  const dRaw = toTarget.length();
  const dMin = Math.abs(l1 - l2) + 0.015;
  const dMax = l1 + l2 - 1e-4;
  const d = Math.min(dMax, Math.max(dMin, dRaw));
  const u = dRaw > 1e-5 ? toTarget.clone().divideScalar(dRaw) : new THREE.Vector3(0, -1, 0);

  // Preserve current anatomical bend plane (knees forward, elbows back/outward).
  _vBendSide.copy(v1Orig).addScaledVector(u, -v1Orig.dot(u));
  if (_vBendSide.lengthSq() < 1e-6) {
    _vBendSide.copy(fallbackBendDirWorld).addScaledVector(u, -fallbackBendDirWorld.dot(u));
  }
  if (_vBendSide.lengthSq() < 1e-6) {
    _vBendSide.set(u.y, -u.x, u.z);
  }
  if (_vBendSide.lengthSq() < 1e-6) {
    _vBendSide.set(1, 0, 0);
  }
  _vBendSide.normalize();

  const cosAlpha = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  _vDir1.copy(u).multiplyScalar(cosAlpha).addScaledVector(_vBendSide, sinAlpha).normalize();

  // Apply upper segment swing, compute rigidly carried v2, then fold lower segment to target.
  const v1Norm = v1Orig.clone().normalize();
  _qUpperStep.setFromUnitVectors(v1Norm, _vDir1);
  rotateBoneByWorldArc(upperBone, v1Norm, _vDir1);

  const pBNew = _vPosA.clone().addScaledVector(_vDir1, l1);
  const pEndDesired = _vPosA.clone().addScaledVector(u, d);
  _vDir2.subVectors(pEndDesired, pBNew);
  const v2Carried = v2Orig.clone().applyQuaternion(_qUpperStep);
  rotateBoneByWorldArc(midBone, v2Carried, _vDir2);
  rootObj.updateMatrixWorld(true);
}

/** Result of pushing a colliding limb sphere outside a prop collider box. */
export interface PropPointPushout {
  dx: number;
  dy: number;
  dz: number;
  penetration: number;
}

/**
 * Tests a world sphere `(wx, wy, wz, radiusM)` against one prop collider box
 * and returns minimal XZ pushout (or +Y top surface lift when enabled).
 */
export function resolvePointOutOfPropBox(
  prop: InteractivePropInstance,
  box: PropColliderBox,
  wx: number,
  wy: number,
  wz: number,
  radiusM: number,
  allowTopExit: boolean,
): PropPointPushout | null {
  if (wy + radiusM <= box.minY || wy - radiusM >= box.maxY) return null;
  const loc = pointToPropLocalXZ(prop, wx, wz);
  const rx = box.halfExtentsXZ[0] + radiusM;
  const rz = box.halfExtentsXZ[1] + radiusM;
  const lxOff = loc.lx - box.centerXZ[0];
  const lzOff = loc.lz - box.centerXZ[1];
  const penX = rx - Math.abs(lxOff);
  const penZ = rz - Math.abs(lzOff);
  if (penX <= 0 || penZ <= 0) return null;

  const minHoriz = Math.min(penX, penZ);
  const penYTop = box.maxY + radiusM - wy;
  if (
    allowTopExit &&
    wy >= box.maxY - 0.16 * prop.scaleFactor &&
    penYTop > 0 &&
    penYTop <= minHoriz + 0.06 * prop.scaleFactor
  ) {
    return { dx: 0, dy: penYTop, dz: 0, penetration: penYTop };
  }

  let dlx = 0;
  let dlz = 0;
  if (penX <= penZ) {
    dlx = (lxOff >= 0 ? 1 : -1) * penX;
  } else {
    dlz = (lzOff >= 0 ? 1 : -1) * penZ;
  }
  const wd = vectorPropLocalToWorldXZ(prop, dlx, dlz);
  return { dx: wd.wx, dy: 0, dz: wd.wz, penetration: minHoriz };
}

// ============================================================================
// SCALAR BLENDING & PROP-LOCAL COORDINATE MATH
// ============================================================================

export function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function wrapAngleRad(a: number): number {
  return ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
}

export function pointToPropLocalXZ(prop: InteractivePropInstance, x: number, z: number): { lx: number; lz: number } {
  const dx = x - prop.position[0];
  const dz = z - prop.position[2];
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c,
  };
}

export function vectorWorldToPropLocalXZ(prop: InteractivePropInstance, wx: number, wz: number): { lx: number; lz: number } {
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    lx: wx * c - wz * s,
    lz: wx * s + wz * c,
  };
}

export function vectorPropLocalToWorldXZ(prop: InteractivePropInstance, dlx: number, dlz: number): { wx: number; wz: number } {
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    wx: dlx * c + dlz * s,
    wz: -dlx * s + dlz * c,
  };
}

export interface SweptBoxHitXZ {
  blocked: boolean;
  lx: number;
  lz: number;
  nx: number;
  nz: number;
  penetration: number;
}

export function sweepLocalSegmentAgainstBoxXZ(
  prevLx: number,
  prevLz: number,
  candLx: number,
  candLz: number,
  cx: number,
  cz: number,
  rx: number,
  rz: number,
): SweptBoxHitXZ {
  const plx = prevLx - cx;
  const plz = prevLz - cz;
  const clx = candLx - cx;
  const clz = candLz - cz;

  if (Math.abs(plx) < rx && Math.abs(plz) < rz) {
    const px = rx - Math.abs(plx);
    const pz = rz - Math.abs(plz);
    if (px <= pz) {
      const signX = plx >= 0 ? 1 : -1;
      const targetLx = cx + signX * (rx + 1e-4);
      return {
        blocked: true,
        lx: targetLx,
        lz: candLz,
        nx: signX,
        nz: 0,
        penetration: Math.max(0.005, Math.abs(targetLx - candLx)),
      };
    }
    const signZ = plz >= 0 ? 1 : -1;
    const targetLz = cz + signZ * (rz + 1e-4);
    return {
      blocked: true,
      lx: candLx,
      lz: targetLz,
      nx: 0,
      nz: signZ,
      penetration: Math.max(0.005, Math.abs(targetLz - candLz)),
    };
  }

  const dx = clx - plx;
  const dz = clz - plz;
  let tx0 = -Infinity;
  let tx1 = Infinity;
  if (Math.abs(dx) < 1e-8) {
    if (plx < -rx || plx > rx) {
      return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
    }
  } else {
    const a = (-rx - plx) / dx;
    const b = (rx - plx) / dx;
    tx0 = Math.min(a, b);
    tx1 = Math.max(a, b);
  }

  let tz0 = -Infinity;
  let tz1 = Infinity;
  if (Math.abs(dz) < 1e-8) {
    if (plz < -rz || plz > rz) {
      return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
    }
  } else {
    const a = (-rz - plz) / dz;
    const b = (rz - plz) / dz;
    tz0 = Math.min(a, b);
    tz1 = Math.max(a, b);
  }

  const tEnter = Math.max(tx0, tz0);
  const tExit = Math.min(tx1, tz1);
  if (tEnter <= tExit && tEnter >= -1e-5 && tEnter <= 1) {
    if (tx0 >= tz0) {
      const signX = dx > 1e-6 ? -1 : dx < -1e-6 ? 1 : plx >= 0 ? 1 : -1;
      const resolvedLx = cx + signX * (rx + 1e-4);
      return {
        blocked: true,
        lx: resolvedLx,
        lz: candLz,
        nx: signX,
        nz: 0,
        penetration: Math.max(0.005, Math.abs(candLx - resolvedLx)),
      };
    }
    const signZ = dz > 1e-6 ? -1 : dz < -1e-6 ? 1 : plz >= 0 ? 1 : -1;
    const resolvedLz = cz + signZ * (rz + 1e-4);
    return {
      blocked: true,
      lx: candLx,
      lz: resolvedLz,
      nx: 0,
      nz: signZ,
      penetration: Math.max(0.005, Math.abs(candLz - resolvedLz)),
    };
  }

  if (Math.abs(clx) < rx && Math.abs(clz) < rz) {
    const penX = rx - Math.abs(clx);
    const penZ = rz - Math.abs(clz);
    if (penX <= penZ) {
      const signX = plx >= 0 ? 1 : -1;
      const resolvedLx = cx + signX * (rx + 1e-4);
      return { blocked: true, lx: resolvedLx, lz: candLz, nx: signX, nz: 0, penetration: penX };
    }
    const signZ = plz >= 0 ? 1 : -1;
    const resolvedLz = cz + signZ * (rz + 1e-4);
    return { blocked: true, lx: candLx, lz: resolvedLz, nx: 0, nz: signZ, penetration: penZ };
  }

  return { blocked: false, lx: candLx, lz: candLz, nx: 0, nz: 0, penetration: 0 };
}

/** Builds compound 3D collision sub-volumes matching each stage prop's physical geometry. */
export function buildPropColliderBoxes(
  id: string,
  kind: MotionBricksPropKind,
  dims: [number, number, number],
  clearanceY = 1.45,
  scaleFactor = 1.0,
): PropColliderBox[] {
  const halfW = dims[0] * 0.5;
  const heightY = dims[1];
  const halfD = dims[2] * 0.5;
  const s = scaleFactor;

  switch (kind) {
    case 'chair':
      return [
        {
          id: `${id}:seat`,
          part: 'seat_base',
          centerXZ: [0, 0],
          // Cover rounded front seat lip & corner legs cleanly so boots never graze them.
          halfExtentsXZ: [halfW + 0.02 * s, halfD + 0.03 * s],
          minY: 0,
          maxY: heightY,
          supportsTopSurface: true,
        },
        {
          id: `${id}:backrest`,
          part: 'backrest',
          centerXZ: [0, -halfD * 0.90],
          halfExtentsXZ: [halfW + 0.015 * s, Math.max(0.055 * s, halfD * 0.28)],
          minY: heightY,
          maxY: heightY + 0.44 * s,
          supportsTopSurface: false,
        },
      ];
    case 'archway_beam': {
      const clearH = clearanceY * s;
      const pillarHalfW = 0.16 * s;
      const pillarHalfD = Math.max(0.16 * s, halfD * 0.5);
      const spanX = halfW + 0.095 * s;
      const topY = clearH + heightY;
      return [
        {
          id: `${id}:pillar_left`,
          part: 'pillar_left',
          centerXZ: [-spanX, 0],
          halfExtentsXZ: [pillarHalfW, pillarHalfD],
          minY: 0,
          maxY: topY,
          supportsTopSurface: false,
        },
        {
          id: `${id}:pillar_right`,
          part: 'pillar_right',
          centerXZ: [spanX, 0],
          halfExtentsXZ: [pillarHalfW, pillarHalfD],
          minY: 0,
          maxY: topY,
          supportsTopSurface: false,
        },
        {
          id: `${id}:overhead_beam`,
          part: 'overhead_beam',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW + 0.22 * s, halfD],
          minY: clearH,
          maxY: topY,
          supportsTopSurface: false,
        },
      ];
    }
    case 'training_dummy':
      return [
        {
          id: `${id}:base`,
          part: 'dummy_base',
          centerXZ: [0, 0],
          // Cover X-base timber legs & iron collar on the floor so boots stay clear.
          halfExtentsXZ: [0.32 * s, 0.32 * s],
          minY: 0,
          maxY: 0.14 * s,
          supportsTopSurface: false,
        },
        {
          id: `${id}:column`,
          part: 'dummy_column',
          centerXZ: [0, 0],
          halfExtentsXZ: [0.24 * s, 0.26 * s],
          minY: 0,
          maxY: heightY,
          supportsTopSurface: false,
        },
        {
          id: `${id}:arms`,
          part: 'dummy_arms',
          centerXZ: [0, 0],
          // Cover horizontal quintain crossbar arms (world Y ~ 1.30*s, span +/-0.44*s).
          halfExtentsXZ: [0.46 * s, 0.085 * s],
          minY: 1.22 * s,
          maxY: 1.40 * s,
          supportsTopSurface: false,
        },
      ];
    case 'vault_wall_0_75m':
      return [
        {
          id: `${id}:body`,
          part: 'solid_box',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW, halfD],
          minY: 0,
          maxY: heightY,
          supportsTopSurface: true,
        },
        {
          id: `${id}:plinth_left`,
          part: 'vault_plinth',
          centerXZ: [-dims[0] * 0.34, 0],
          // Match twin 1.55x-deep stone plinth feet protruding front & back at base.
          halfExtentsXZ: [0.16 * s, halfD * 1.62],
          minY: 0,
          maxY: 0.17 * s,
          supportsTopSurface: false,
        },
        {
          id: `${id}:plinth_right`,
          part: 'vault_plinth',
          centerXZ: [dims[0] * 0.34, 0],
          halfExtentsXZ: [0.16 * s, halfD * 1.62],
          minY: 0,
          maxY: 0.17 * s,
          supportsTopSurface: false,
        },
      ];
    case 'treasure_chest':
      return [
        {
          id: `${id}:chest`,
          part: 'chest_body',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW + 0.015 * s, halfD + 0.028 * s],
          minY: 0,
          maxY: heightY * 0.66,
          supportsTopSurface: true,
        },
        {
          id: `${id}:lid`,
          part: 'chest_lid',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW + 0.015 * s, halfD + 0.02 * s],
          minY: heightY * 0.64,
          maxY: heightY,
          supportsTopSurface: false,
        },
      ];
    case 'anvil_forge':
      return [
        {
          id: `${id}:anvil`,
          part: 'anvil_block',
          centerXZ: [0.06 * s, 0],
          // Enclose pointed +X anvil horn, -X heel, and heated top billet cleanly.
          halfExtentsXZ: [halfW * 1.18, halfD * 0.80],
          minY: 0,
          maxY: heightY + 0.035 * s,
          supportsTopSurface: true,
        },
      ];
    case 'weapon_rack':
      return [
        {
          id: `${id}:rack`,
          part: 'weapon_rack_frame',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW, halfD + 0.045 * s],
          minY: 0,
          maxY: heightY,
          supportsTopSurface: false,
        },
      ];
    case 'water_well': {
      const wellRadius = Math.min(dims[0], dims[2]) * 0.44;
      const postX = wellRadius * 0.88;
      return [
        {
          id: `${id}:well`,
          part: 'well_curb',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW * 1.02, halfD * 1.02],
          minY: 0,
          maxY: heightY * 0.49,
          supportsTopSurface: false,
        },
        {
          id: `${id}:post_left`,
          part: 'well_post',
          centerXZ: [-postX, 0],
          halfExtentsXZ: [0.065 * s, 0.065 * s],
          minY: heightY * 0.43,
          maxY: heightY - 0.12 * s,
          supportsTopSurface: false,
        },
        {
          id: `${id}:post_right`,
          part: 'well_post',
          centerXZ: [postX, 0],
          halfExtentsXZ: [0.065 * s, 0.065 * s],
          minY: heightY * 0.43,
          maxY: heightY - 0.12 * s,
          supportsTopSurface: false,
        },
        {
          id: `${id}:roof`,
          part: 'well_roof',
          centerXZ: [0, 0],
          // Cover overhanging pitched shingle roof eaves above shoulder height.
          halfExtentsXZ: [halfW * 1.05, halfD * 1.05],
          minY: heightY * 0.72,
          maxY: heightY,
          supportsTopSurface: false,
        },
      ];
    }
    case 'campfire_hearth':
      return [
        {
          id: `${id}:hearth`,
          part: 'campfire_hearth',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW * 1.02, halfD * 1.02],
          minY: 0,
          maxY: 0.34 * s,
          supportsTopSurface: false,
        },
        {
          id: `${id}:core`,
          part: 'campfire_core',
          centerXZ: [0, 0],
          // Inner flame/log pyramid prevents torso & hands from clipping into fire core.
          halfExtentsXZ: [halfW * 0.42, halfD * 0.42],
          minY: 0.25 * s,
          maxY: heightY,
          supportsTopSurface: false,
        },
      ];
    case 'crate_0_5m':
    default:
      return [
        {
          id: `${id}:body`,
          part: 'solid_box',
          centerXZ: [0, 0],
          halfExtentsXZ: [halfW + 0.01 * s, halfD + 0.01 * s],
          minY: 0,
          maxY: heightY,
          supportsTopSurface: true,
        },
      ];
  }
}

/**
 * Resolves live collider volumes for a prop, dynamically updating a swung-open
 * treasure chest lid behind its rear hinge and tracking spring-tilted training dummy
 * torso/arms so moving prop geometry stays enclosed accurately.
 */
export function getEffectivePropColliders(prop: InteractivePropInstance): PropColliderBox[] {
  if (prop.kind === 'treasure_chest' && prop.chestPhysics && prop.chestPhysics.lidAngle < -0.25) {
    const halfD = prop.dimensions[2] * 0.5;
    const heightY = prop.dimensions[1];
    const s = prop.scaleFactor;
    return prop.colliders.map((box) => {
      if (box.part !== 'chest_lid') return box;
      return {
        ...box,
        centerXZ: [0, -halfD * 0.90],
        halfExtentsXZ: [box.halfExtentsXZ[0], halfD * 0.75 + 0.015 * s],
        minY: heightY * 0.64,
        maxY: heightY * 1.48,
      };
    });
  }

  if (
    prop.kind === 'training_dummy' &&
    prop.dummyPhysics &&
    (Math.abs(prop.dummyPhysics.angleX) > 0.02 || Math.abs(prop.dummyPhysics.angleZ) > 0.02)
  ) {
    const dp = prop.dummyPhysics;
    const s = prop.scaleFactor;
    const sinX = Math.sin(dp.angleX);
    const sinZ = Math.sin(dp.angleZ);
    const cosZ = Math.cos(dp.angleZ);
    // Project local pivot tilt into horizontal XZ offsets so spring-rocked bolster and arms stay sealed.
    const dxTorso = -0.88 * s * sinZ;
    const dzTorso = 0.88 * s * sinX * cosZ;
    const dxArms = -1.16 * s * sinZ;
    const dzArms = 1.16 * s * sinX * cosZ;
    return prop.colliders.map((box) => {
      if (box.part === 'dummy_column') {
        return {
          ...box,
          centerXZ: [box.centerXZ[0] + dxTorso * 0.55, box.centerXZ[1] + dzTorso * 0.55],
          halfExtentsXZ: [
            box.halfExtentsXZ[0] + Math.abs(dxTorso) * 0.58,
            box.halfExtentsXZ[1] + Math.abs(dzTorso) * 0.58,
          ],
        };
      }
      if (box.part === 'dummy_arms') {
        return {
          ...box,
          centerXZ: [box.centerXZ[0] + dxArms, box.centerXZ[1] + dzArms],
          halfExtentsXZ: [
            box.halfExtentsXZ[0] + 0.02 * s,
            box.halfExtentsXZ[1] + Math.abs(dp.angleX) * 0.08 * s + 0.02 * s,
          ],
        };
      }
      return box;
    });
  }

  return prop.colliders;
}

/**
 * Computes exact surface distance (XZ to prop OBB), ideal interaction entry
 * point, relative bearing, and forward lookahead-probe overlap against a prop.
 */
export function computePropDistanceInfo(
  prop: InteractivePropInstance,
  charX: number,
  charZ: number,
  charYaw = 0,
  charSpeed = 1.4,
): PropDistanceInfo {
  const dx = prop.position[0] - charX;
  const dz = prop.position[2] - charZ;
  const centerDistM = Math.hypot(dx, dz);

  const halfW = prop.dimensions[0] * 0.5;
  const halfD = prop.dimensions[2] * 0.5;
  const loc = pointToPropLocalXZ(prop, charX, charZ);
  const cx = Math.max(-halfW, Math.min(halfW, loc.lx));
  const cz = Math.max(-halfD, Math.min(halfD, loc.lz));
  const surfaceDistM = Math.hypot(loc.lx - cx, loc.lz - cz);

  const s = prop.scaleFactor;
  const fx = Math.sin(prop.yaw);
  const fz = Math.cos(prop.yaw);
  let entryPointXZ: { x: number; z: number };
  if (prop.kind === 'chair') {
    entryPointXZ = {
      x: prop.position[0] + fx * 0.65 * s,
      z: prop.position[2] + fz * 0.65 * s,
    };
  } else if (prop.kind === 'treasure_chest') {
    entryPointXZ = {
      x: prop.position[0] + fx * 0.80 * s,
      z: prop.position[2] + fz * 0.80 * s,
    };
  } else if (prop.kind === 'anvil_forge') {
    entryPointXZ = {
      x: prop.position[0] + fx * 0.78 * s,
      z: prop.position[2] + fz * 0.78 * s,
    };
  } else if (prop.kind === 'weapon_rack') {
    entryPointXZ = {
      x: prop.position[0] + fx * 0.82 * s,
      z: prop.position[2] + fz * 0.82 * s,
    };
  } else if (prop.kind === 'water_well') {
    entryPointXZ = {
      x: prop.position[0] + fx * 0.95 * s,
      z: prop.position[2] + fz * 0.95 * s,
    };
  } else if (prop.kind === 'vault_wall_0_75m' || prop.kind === 'archway_beam') {
    const dotN = (charX - prop.position[0]) * fx + (charZ - prop.position[2]) * fz;
    const sign = dotN >= 0 ? 1 : -1;
    entryPointXZ = {
      x: prop.position[0] + sign * fx * 1.15 * s,
      z: prop.position[2] + sign * fz * 1.15 * s,
    };
  } else {
    const dLen = centerDistM > 1e-4 ? centerDistM : 1;
    const standoff = prop.kind === 'campfire_hearth' ? 0.94 * s : 1.05 * s;
    const ux = centerDistM > 1e-4 ? (charX - prop.position[0]) / dLen : fx;
    const uz = centerDistM > 1e-4 ? (charZ - prop.position[2]) / dLen : fz;
    entryPointXZ = {
      x: prop.position[0] + ux * standoff,
      z: prop.position[2] + uz * standoff,
    };
  }
  const entryDistM = Math.hypot(entryPointXZ.x - charX, entryPointXZ.z - charZ);

  const bearingRad = centerDistM > 1e-4 ? wrapAngleRad(Math.atan2(dx, dz) - charYaw) : 0;

  // Test oriented lookahead probe box (near=0.10*s, far=max(0.95*s, speed*1.05*s), width=1.0*s).
  const pfx = Math.sin(charYaw);
  const pfz = Math.cos(charYaw);
  const prx = Math.cos(charYaw);
  const prz = -Math.sin(charYaw);
  const nearM = 0.10 * s;
  const farM = Math.max(0.95 * s, Math.max(0.5, charSpeed) * 1.05 * s);
  const probeHalfW = 0.50 * s;
  let inLookaheadProbe = false;
  for (let i = 0; i <= 5 && !inLookaheadProbe; i += 1) {
    const d = nearM + ((farM - nearM) * i) / 5;
    for (const lat of [0, -probeHalfW, probeHalfW]) {
      const sx = charX + pfx * d + prx * lat;
      const sz = charZ + pfz * d + prz * lat;
      const sl = pointToPropLocalXZ(prop, sx, sz);
      if (Math.abs(sl.lx) <= halfW + 0.08 * s && Math.abs(sl.lz) <= halfD + 0.08 * s) {
        inLookaheadProbe = true;
        break;
      }
    }
  }

  return {
    propId: prop.id,
    centerDistM,
    surfaceDistM,
    entryPointXZ,
    entryDistM,
    bearingRad,
    inLookaheadProbe,
  };
}
