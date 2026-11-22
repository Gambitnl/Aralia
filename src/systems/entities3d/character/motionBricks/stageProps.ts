// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Builds grounded, stylized PBR 3D interactive stage props (Oak Tavern Chair,
//   0.5m Iron-Banded Crate, 0.75m Vault Palisade, Overhead Timber Archway,
//   Spring-Reactive Training Dummy) and medieval held hand weapons (Broadsword,
//   Battle Axe, Quarterstaff, Sword & Buckler) for MotionBricks in Engine #6.
//
// WHY IT EXISTS:
//   Smart Primitives and combat combos feel dramatically more alive when the
//   character visibly interacts with solid, properly scaled architectural props
//   and wields real weapons aligned to Engine #6's hand-grip sockets. Keeping
//   prop meshes, physics, picking, and weapon mounts in one pure Three.js
//   module keeps `CharacterEngine6Studio.tsx` clean and allows unit-testing
//   geometry, scaling, and spring recoil without WebGL.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx` (`StagePropsManager`,
//              `attachHeldPropsToCharacter`, `clearHeldProps`)
//   Re-exported by: `src/systems/entities3d/character/index.ts`
//   Depends on: `AnatomicalContract` / `ProceduralCharacterHandle`,
//               `somaRetarget.ts` (`computeSomaPositionScale`),
//               `motionBricksClient.ts` (`MotionBricksPropKind`, `MotionBricksPropPlacement`)
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from '../anatomicalContract';
import type { MotionBricksActionName, MotionBricksPropKind, MotionBricksPropPlacement } from './motionBricksClient';
import { computeSomaPositionScale } from './somaRetarget';

// ============================================================================
// PUBLIC TYPES & LABELS
// ============================================================================

export type StagePropMode = 'auto' | 'courtyard' | 'none';

export type HeldPropId =
  | 'auto'
  | 'none'
  | 'sword'
  | 'axe'
  | 'staff'
  | 'sword_buckler'
  | 'hammer';

export interface HeldPropOption {
  id: HeldPropId;
  label: string;
}

export const HELD_PROP_OPTIONS: ReadonlyArray<HeldPropOption> = [
  { id: 'auto', label: 'Auto (Combat Weapon)' },
  { id: 'none', label: 'Unarmed' },
  { id: 'sword', label: 'Forged Broadsword' },
  { id: 'sword_buckler', label: 'Sword & Buckler' },
  { id: 'axe', label: 'Battle Axe' },
  { id: 'staff', label: 'Quarterstaff' },
  { id: 'hammer', label: 'Blacksmith War Hammer' },
];

export interface StagePropPresetOption {
  id: StagePropMode;
  label: string;
}

export const STAGE_PROP_MODES: ReadonlyArray<StagePropPresetOption> = [
  { id: 'auto', label: 'Auto (Match Action)' },
  { id: 'courtyard', label: 'Interactive Courtyard' },
  { id: 'none', label: 'None' },
];

/** Physics state for a spring-reactive Combat Training Dummy (Quintain). */
export interface TrainingDummyPhysics {
  pivotGroup: THREE.Group;
  hitRingMat: THREE.MeshBasicMaterial;
  angleX: number;
  angleZ: number;
  velX: number;
  velZ: number;
  hitFlash: number;
  cooldownSec: number;
  torsoCenterLocalY: number;
  hitCount: number;
}

/** Articulated hinge-lid & golden hoard glow state for an Iron-Bound Treasure Chest. */
export interface TreasureChestPhysics {
  lidPivotGroup: THREE.Group;
  hoardMat: THREE.MeshStandardMaterial;
  lidAngle: number;
  targetOpenSec: number;
  cooldownSec: number;
  openCount: number;
}

/** Reactive forging state (heated billet emissive glow & spark burst ring) for Anvil & Forge. */
export interface AnvilForgePhysics {
  sparkMesh: THREE.Mesh;
  sparkMat: THREE.MeshBasicMaterial;
  billetMat: THREE.MeshStandardMaterial;
  sparkFlash: number;
  billetHeat: number;
  cooldownSec: number;
  hitCount: number;
}

/** Shudder & highlight flash state when drawing weapons from the Armory Weapon Rack. */
export interface WeaponRackPhysics {
  rackPivotGroup: THREE.Group;
  drawFlash: number;
  cooldownSec: number;
  drawCount: number;
}

/** Rotating windlass winch & vertical water bucket lift state for the Stone Wishing Well. */
export interface WaterWellPhysics {
  winchPivotGroup: THREE.Group;
  bucketGroup: THREE.Group;
  crankAngle: number;
  crankVel: number;
  bucketLift01: number;
  bucketDropY: number;
  cooldownSec: number;
  crankCount: number;
}

/** Continuous flame flicker & stoke surge state for the Stone Hearth Campfire. */
export interface CampfireHearthPhysics {
  flameGroup: THREE.Group;
  emberMat: THREE.MeshStandardMaterial;
  flameTime: number;
  stokeBoost: number;
  cooldownSec: number;
  stokeCount: number;
}

/** Part classification for a compound 3D prop collider sub-volume. */
export type PropColliderPart =
  | 'solid_box'
  | 'seat_base'
  | 'backrest'
  | 'pillar_left'
  | 'pillar_right'
  | 'overhead_beam'
  | 'dummy_column'
  | 'dummy_base'
  | 'dummy_arms'
  | 'vault_plinth'
  | 'chest_body'
  | 'chest_lid'
  | 'anvil_block'
  | 'weapon_rack_frame'
  | 'well_curb'
  | 'well_post'
  | 'well_roof'
  | 'campfire_hearth'
  | 'campfire_core';

/** Axis-aligned local 3D collider sub-volume (relative to prop position & yaw). */
export interface PropColliderBox {
  id: string;
  part: PropColliderPart;
  centerXZ: [number, number];
  halfExtentsXZ: [number, number];
  minY: number;
  maxY: number;
  supportsTopSurface: boolean;
}

/** Damped impact rock/shudder & ring flash physics when a body strikes any prop. */
export interface PropContactPhysics {
  angleX: number;
  angleZ: number;
  velX: number;
  velZ: number;
  contactFlash: number;
  cooldownSec: number;
  collisionCount: number;
  lastImpactSpeed: number;
}

/** One interactive stage prop placed cleanly on y = 0 in scene coordinates. */
export interface InteractivePropInstance {
  id: string;
  kind: MotionBricksPropKind;
  label: string;
  verb: string;
  actionName?: MotionBricksActionName;
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  baseRingColorHex: number;
  /** World-space center [x, 0, z] in Engine #6 meters. */
  position: [number, number, number];
  /** Ground facing yaw in radians (0 = +Z, +pi/2 = +X). */
  yaw: number;
  /** World-space bounding [width, height, depth] in Engine #6 meters. */
  dimensions: [number, number, number];
  clearanceY?: number;
  scaleFactor: number;
  colliders: PropColliderBox[];
  contactPhysics: PropContactPhysics;
  dummyPhysics?: TrainingDummyPhysics;
  chestPhysics?: TreasureChestPhysics;
  anvilPhysics?: AnvilForgePhysics;
  rackPhysics?: WeaponRackPhysics;
  wellPhysics?: WaterWellPhysics;
  campfirePhysics?: CampfireHearthPhysics;
}

/** Weapon-specific blade reach and optimal striking standoffs in Engine #6 meters. */
export interface WeaponReachSpec {
  tipReachFromHandM: number;
  strikeHitRadiusM: number;
  minStandoffM: number;
  optimalStandoffM: number;
}

/** Spatial distance, entry target, and forward lookahead-probe status relative to a prop. */
export interface PropDistanceInfo {
  propId: string;
  centerDistM: number;
  surfaceDistM: number;
  entryPointXZ: { x: number; z: number };
  entryDistM: number;
  bearingRad: number;
  inLookaheadProbe: boolean;
}

/** State machine phases for 3D gravitational Center-of-Mass balance & recovery. */
export type GravityBalancePhase =
  | 'balanced'
  | 'seat_supported'
  | 'falling_backwards'
  | 'supine_ground'
  | 'getting_up'
  | 'recovered_standing';

/** Lightweight snapshot exposed to Studio HUD & Playwright diagnostics. */
export interface StagePropsSnapshot {
  mode: StagePropMode;
  activePropCount: number;
  highlightedPropId: string | null;
  nearestPropId: string | null;
  nearestSurfaceDistM: number | null;
  nearestEntryDistM: number | null;
  nearestInProbe: boolean;
  dummyHits: number;
  dummyTiltRad: number;
  chestOpens: number;
  chestLidAngleRad: number;
  anvilHits: number;
  weaponRackDraws: number;
  wellCranks: number;
  wellBucketLift01: number;
  campfireStokes: number;
  totalCollisions: number;
  activeCollisionPropId: string | null;
  lastCollidedPropId: string | null;
  lastCollisionSpeed: number;
  characterRecoilRad: number;
  centerOfMassWorld: [number, number, number];
  comSupportMarginM: number;
  isSeatSupported: boolean;
  gravityPhase: GravityBalancePhase;
  gravityFallCount: number;
  gravityPhaseElapsedSec: number;
  props: Array<{
    id: string;
    kind: MotionBricksPropKind;
    position: [number, number, number];
    yaw: number;
  }>;
}

/** Character interface slice needed cleanly without circular type dependency on `index.ts`. */
export interface PropAttachableCharacter {
  contract: AnatomicalContract;
  rig: { boneByName: Map<string, THREE.Bone>; skeleton?: THREE.Skeleton };
}

// ============================================================================
// SHARED PBR MATERIAL FACTORIES
// ============================================================================
// Centralizes shadow setup, MeshStandardMaterial palettes, and disposal so
// prop geometry looks cohesive alongside Engine #6 armor/skin PBR materials.
// ============================================================================

interface MaterialBucket {
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  makeMat(params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial;
  trackGeom<T extends THREE.BufferGeometry>(g: T): T;
  tagPropHierarchy(root: THREE.Object3D, propId: string): void;
  disposeAll(): void;
}

function createResourceBucket(): MaterialBucket {
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  return {
    materials,
    geometries,
    makeMat(params) {
      const m = new THREE.MeshStandardMaterial(params);
      materials.push(m);
      return m;
    },
    trackGeom<T extends THREE.BufferGeometry>(g: T): T {
      geometries.push(g);
      return g;
    },
    tagPropHierarchy(root, propId) {
      root.traverse((obj) => {
        obj.userData.interactivePropId = propId;
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
    },
    disposeAll() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      geometries.length = 0;
      materials.length = 0;
    },
  };
}

function createSelectionRing(
  radius: number,
  colorHex: number,
): { ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const geom = new THREE.RingGeometry(Math.max(0.18, radius - 0.055), radius, 40);
  geom.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.y = 0.006;
  mesh.name = 'prop:selectionRing';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { ringMesh: mesh, ringMat: mat };
}

function disposeObjectTree(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) m.dispose();
      } else {
        mesh.material?.dispose();
      }
    }
  });
}

// ============================================================================
// STAGE PROP MESH BUILDERS
// ============================================================================
// Each builder constructs a grounded prop at y = 0 with local +Z = forward.
// Heights and footprints track the supplied Engine #6 scaled `dimensions`.
// ============================================================================

function buildChairProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, seatTopY, d] = dims;
  const s = seatTopY / 0.4;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:chair:${id}`;

  const oakMat = bucket.makeMat({ color: '#6b472c', roughness: 0.78, metalness: 0.05 });
  const darkWoodMat = bucket.makeMat({ color: '#472d1b', roughness: 0.82, metalness: 0.04 });
  const brassMat = bucket.makeMat({ color: '#c49a45', roughness: 0.36, metalness: 0.78 });

  const seatThick = 0.046 * s;
  const legH = Math.max(0.08, seatTopY - seatThick);
  const legRTop = 0.024 * s;
  const legRBot = 0.018 * s;
  const legGeom = bucket.trackGeom(new THREE.CylinderGeometry(legRTop, legRBot, legH, 10));

  const lx = w * 0.40;
  const lz = d * 0.39;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeom, darkWoodMat);
      leg.position.set(sx * lx, legH * 0.5, sz * lz);
      group.add(leg);
    }
  }

  // Horizontal side stretchers & seat apron rails give tavern furniture crisp solidity.
  const sideStretcherGeom = bucket.trackGeom(new THREE.BoxGeometry(0.024 * s, 0.026 * s, lz * 2));
  const frontBackStretcherGeom = bucket.trackGeom(new THREE.BoxGeometry(lx * 2, 0.024 * s, 0.024 * s));
  for (const sx of [-1, 1]) {
    const st = new THREE.Mesh(sideStretcherGeom, darkWoodMat);
    st.position.set(sx * lx, legH * 0.32, 0);
    group.add(st);
  }
  const backStr = new THREE.Mesh(frontBackStretcherGeom, darkWoodMat);
  backStr.position.set(0, legH * 0.32, -lz);
  group.add(backStr);

  // Seat plank shifted trivially -Z? Kept centered on local origin so seated hips land cleanly on middle.
  const seat = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w, seatThick, d)),
    oakMat,
  );
  seat.position.set(0, seatTopY - seatThick * 0.5, 0);
  group.add(seat);

  // Front rounded comfort lip + brass studs.
  const lip = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(seatThick * 0.48, seatThick * 0.48, w * 0.99, 10)),
    oakMat,
  );
  lip.rotation.z = Math.PI / 2;
  lip.position.set(0, seatTopY - seatThick * 0.5, d * 0.49);
  group.add(lip);

  // Backrest placed strictly along the -Z back edge and reclined -0.09 rad so
  // the seated character (facing +Z) leans comfortably without clipping.
  const backrest = new THREE.Group();
  backrest.position.set(0, seatTopY, -d * 0.43);
  backrest.rotation.x = -0.09;
  const backH = 0.44 * s;
  const stileGeom = bucket.trackGeom(new THREE.BoxGeometry(0.036 * s, backH, 0.034 * s));
  for (const sx of [-1, 1]) {
    const stile = new THREE.Mesh(stileGeom, darkWoodMat);
    stile.position.set(sx * lx, backH * 0.5, 0);
    backrest.add(stile);

    const finial = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.022 * s, 8, 6)),
      brassMat,
    );
    finial.position.set(sx * lx, backH + 0.015 * s, 0);
    backrest.add(finial);
  }
  const railGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.94, 0.068 * s, 0.028 * s));
  const topRail = new THREE.Mesh(railGeom, oakMat);
  topRail.position.set(0, backH * 0.86, 0);
  const midRail = new THREE.Mesh(railGeom, oakMat);
  midRail.position.set(0, backH * 0.52, 0);
  const splatGeom = bucket.trackGeom(new THREE.BoxGeometry(0.05 * s, backH * 0.72, 0.02 * s));
  const centerSplat = new THREE.Mesh(splatGeom, oakMat);
  centerSplat.position.set(0, backH * 0.44, 0);
  backrest.add(topRail, midRail, centerSplat);
  group.add(backrest);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w, d) * 0.92, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

function buildCrateProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, h, d] = dims;
  const s = h / 0.5;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:crate:${id}`;

  const plankMat = bucket.makeMat({ color: '#7d5634', roughness: 0.80, metalness: 0.04 });
  const frameMat = bucket.makeMat({ color: '#5b3c22', roughness: 0.84, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.46, metalness: 0.76 });

  const inset = 0.04 * s;
  const core = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w - inset, h - inset, d - inset)),
    plankMat,
  );
  core.position.y = h * 0.5;
  group.add(core);

  // Corner vertical timber posts & top/bottom horizontal rails sitting flush with `h`.
  const postThick = 0.055 * s;
  const vPostGeom = bucket.trackGeom(new THREE.BoxGeometry(postThick, h, postThick));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(vPostGeom, frameMat);
      p.position.set(sx * (w * 0.5 - postThick * 0.5), h * 0.5, sz * (d * 0.5 - postThick * 0.5));
      group.add(p);
    }
  }

  // Top & bottom border slats along Z and X.
  const barThick = 0.048 * s;
  const zBarGeom = bucket.trackGeom(new THREE.BoxGeometry(w, barThick, barThick));
  const xBarGeom = bucket.trackGeom(new THREE.BoxGeometry(barThick, barThick, d));
  for (const yPos of [barThick * 0.5, h - barThick * 0.5]) {
    for (const sz of [-1, 1]) {
      const bz = new THREE.Mesh(zBarGeom, frameMat);
      bz.position.set(0, yPos, sz * (d * 0.5 - barThick * 0.5));
      group.add(bz);
    }
    for (const sx of [-1, 1]) {
      const bx = new THREE.Mesh(xBarGeom, frameMat);
      bx.position.set(sx * (w * 0.5 - barThick * 0.5), yPos, 0);
      group.add(bx);
    }
  }

  // Diagonal bracing across front/back faces and top lid slats.
  const diagLen = Math.hypot(w * 0.82, h * 0.82);
  const diagAngle = Math.atan2(h * 0.82, w * 0.82);
  const diagGeom = bucket.trackGeom(new THREE.BoxGeometry(diagLen, 0.042 * s, 0.025 * s));
  for (const sz of [-1, 1]) {
    const diag = new THREE.Mesh(diagGeom, frameMat);
    diag.position.set(0, h * 0.5, sz * (d * 0.5 - inset * 0.45));
    diag.rotation.z = sz > 0 ? diagAngle : -diagAngle;
    group.add(diag);
  }

  // Iron reinforcement bands near top/bottom corners.
  const bandGeom = bucket.trackGeom(new THREE.BoxGeometry(w + 0.008 * s, 0.028 * s, d + 0.008 * s));
  for (const yf of [0.16, 0.84]) {
    const band = new THREE.Mesh(bandGeom, ironMat);
    band.position.y = h * yf;
    group.add(band);
  }

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.58, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

function buildVaultWallProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, h, d] = dims;
  const s = h / 0.81;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:vault_wall:${id}`;

  const stoneMat = bucket.makeMat({ color: '#5c636b', roughness: 0.90, metalness: 0.06 });
  const timberMat = bucket.makeMat({ color: '#6b472b', roughness: 0.78, metalness: 0.05 });
  const railMat = bucket.makeMat({ color: '#8a5d36', roughness: 0.62, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#313942', roughness: 0.44, metalness: 0.80 });

  const railR = Math.max(0.035 * s, d * 0.28);
  const wallH = Math.max(0.2, h - railR * 1.4);

  // Twin stone plinth feet keeping the timber wall grounded convincingly on the stage.
  const plinthGeom = bucket.trackGeom(new THREE.BoxGeometry(0.28 * s, 0.16 * s, d * 1.55));
  for (const sx of [-1, 1]) {
    const pl = new THREE.Mesh(plinthGeom, stoneMat);
    pl.position.set(sx * w * 0.34, 0.08 * s, 0);
    group.add(pl);
  }

  // Plank wall body + vertical seam grooves (multi-plank look).
  const plankCount = 7;
  const plankW = (w * 0.96) / plankCount;
  const plankGeom = bucket.trackGeom(new THREE.BoxGeometry(plankW * 0.92, wallH, d * 0.72));
  for (let i = 0; i < plankCount; i++) {
    const px = -w * 0.48 + plankW * (i + 0.5);
    const plank = new THREE.Mesh(plankGeom, timberMat);
    plank.position.set(px, wallH * 0.5, 0);
    group.add(plank);
  }

  // Smooth rounded top rail whose upper crown sits precisely at y = h.
  const railGeom = bucket.trackGeom(new THREE.CylinderGeometry(railR, railR, w, 14));
  railGeom.rotateZ(Math.PI / 2);
  const topRail = new THREE.Mesh(railGeom, railMat);
  topRail.position.set(0, h - railR, 0);
  group.add(topRail);

  // Forged iron U-straps binding the rail onto the planks.
  const strapGeom = bucket.trackGeom(new THREE.BoxGeometry(0.055 * s, h * 0.92, d * 0.84));
  for (const fx of [-0.36, 0, 0.36]) {
    const strap = new THREE.Mesh(strapGeom, ironMat);
    strap.position.set(w * fx, h * 0.46, 0);
    group.add(strap);
  }

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w * 0.54, 0.95 * s), 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

function buildArchwayBeamProp(
  id: string,
  dims: [number, number, number],
  clearanceY: number,
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, beamH, d] = dims;
  const s = clearanceY / 1.45;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:archway:${id}`;

  const stoneMat = bucket.makeMat({ color: '#586069', roughness: 0.90, metalness: 0.05 });
  const timberMat = bucket.makeMat({ color: '#5e3d23', roughness: 0.80, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.46, metalness: 0.78 });
  const lanternMat = bucket.makeMat({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 0.65,
    roughness: 0.25,
    metalness: 0.1,
  });

  const pillarW = 0.19 * s;
  const pillarH = clearanceY + beamH * 1.05;
  const spanX = w * 0.5 + pillarW * 0.5;
  const plinthGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW * 1.6, 0.22 * s, pillarW * 1.6));
  const pillarGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW, pillarH, pillarW));

  for (const sx of [-1, 1]) {
    const plinth = new THREE.Mesh(plinthGeom, stoneMat);
    plinth.position.set(sx * spanX, 0.11 * s, 0);
    const pillar = new THREE.Mesh(pillarGeom, timberMat);
    pillar.position.set(sx * spanX, pillarH * 0.5, 0);
    group.add(plinth, pillar);

    // Diagonal corner knee-brace kept near the pillar so central clearance stays unobstructed.
    const braceGeom = bucket.trackGeom(new THREE.BoxGeometry(0.11 * s, 0.42 * s, 0.11 * s));
    const brace = new THREE.Mesh(braceGeom, timberMat);
    brace.position.set(sx * (spanX - 0.17 * s), clearanceY - 0.11 * s, 0);
    brace.rotation.z = sx * (Math.PI / 4);
    group.add(brace);
  }

  // Overhead horizontal timber cross-beam whose bottom face sits precisely at y = clearanceY.
  const totalBeamW = w + pillarW * 2.4;
  const beam = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(totalBeamW, beamH, d)),
    timberMat,
  );
  beam.position.set(0, clearanceY + beamH * 0.5, 0);
  group.add(beam);

  // Iron tie brackets + warning chevron iron bands on the beam face.
  const bracketGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW * 1.15, beamH * 1.04, d * 1.06));
  for (const sx of [-1, 1]) {
    const br = new THREE.Mesh(bracketGeom, ironMat);
    br.position.set(sx * spanX, clearanceY + beamH * 0.5, 0);
    group.add(br);
  }

  // Warm iron-caged pillar lantern outside the runner lane for medieval character.
  const lantern = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.055 * s, 0.045 * s, 0.13 * s, 8)),
    lanternMat,
  );
  lantern.position.set(spanX + pillarW * 0.65, clearanceY * 0.92, 0);
  group.add(lantern);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(w * 0.62, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

function buildTrainingDummyProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: TrainingDummyPhysics;
} {
  const [, totalH] = dims;
  const s = totalH / 1.72;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:training_dummy:${id}`;

  const oakMat = bucket.makeMat({ color: '#69462a', roughness: 0.78, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#39424e', roughness: 0.42, metalness: 0.78 });
  const sackMat = bucket.makeMat({ color: '#b89f74', roughness: 0.90, metalness: 0.02 });
  const leatherMat = bucket.makeMat({ color: '#4d301c', roughness: 0.72, metalness: 0.08 });
  const targetMat = bucket.makeMat({ color: '#9e2a2b', roughness: 0.55, metalness: 0.15 });
  const creamMat = bucket.makeMat({ color: '#e6d8be', roughness: 0.65, metalness: 0.05 });

  // Heavy grounded X-base & iron spring socket collar on y = 0.
  const armLen = 0.72 * s;
  const legGeom = bucket.trackGeom(new THREE.BoxGeometry(armLen, 0.075 * s, 0.095 * s));
  for (const rot of [Math.PI / 4, -Math.PI / 4]) {
    const leg = new THREE.Mesh(legGeom, oakMat);
    leg.position.y = 0.0375 * s;
    leg.rotation.y = rot;
    group.add(leg);
  }
  const collarH = 0.12 * s;
  const collar = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.085 * s, 0.105 * s, collarH, 12)),
    ironMat,
  );
  collar.position.y = collarH * 0.5 + 0.02 * s;
  group.add(collar);

  // Spring-pivoted upper quintain assembly.
  const pivotGroup = new THREE.Group();
  pivotGroup.name = `engine6:prop:training_dummy:${id}:pivot`;
  pivotGroup.position.set(0, 0.14 * s, 0);
  group.add(pivotGroup);

  const postH = 1.48 * s;
  const post = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.045 * s, 0.052 * s, postH, 10)),
    oakMat,
  );
  post.position.y = postH * 0.5;
  pivotGroup.add(post);

  // Stuffed canvas torso centered at chest slash height (~1.10 * s in world Y).
  const torso = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.18 * s, 0.155 * s, 0.58 * s, 14)),
    sackMat,
  );
  torso.position.y = 1.0 * s;
  pivotGroup.add(torso);

  // Stitched leather torso belts.
  const beltGeom = bucket.trackGeom(new THREE.CylinderGeometry(0.186 * s, 0.186 * s, 0.045 * s, 14));
  for (const by of [0.80, 1.0, 1.18]) {
    const belt = new THREE.Mesh(beltGeom, leatherMat);
    belt.position.y = by * s;
    pivotGroup.add(belt);
  }

  // Horizontal quintain crossbar arms + training shield block on dummy's left arm.
  const crossArm = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.032 * s, 0.032 * s, 0.88 * s, 8)),
    oakMat,
  );
  crossArm.rotation.z = Math.PI / 2;
  crossArm.position.y = 1.16 * s;
  pivotGroup.add(crossArm);

  const head = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.105 * s, 0.11 * s, 0.22 * s, 12)),
    sackMat,
  );
  head.position.y = 1.42 * s;
  const dome = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(0.105 * s, 12, 8)),
    sackMat,
  );
  dome.position.y = 1.53 * s;
  pivotGroup.add(head, dome);

  // Bullseye buckler target facing -Z toward an attacker standing at origin,
  //Wait: check convention! Dummy placed facing origin (local +Z points TOWARD attacker!).
  const targetPlate = new THREE.Group();
  targetPlate.position.set(0, 1.0 * s, 0.195 * s);
  const outerRim = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.15 * s, 0.15 * s, 0.025 * s, 16)),
    ironMat,
  );
  outerRim.rotation.x = Math.PI / 2;
  const midRing = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.11 * s, 0.11 * s, 0.029 * s, 16)),
    creamMat,
  );
  midRing.rotation.x = Math.PI / 2;
  const bullseye = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.055 * s, 0.055 * s, 0.034 * s, 14)),
    targetMat,
  );
  bullseye.rotation.x = Math.PI / 2;
  targetPlate.add(outerRim, midRing, bullseye);
  pivotGroup.add(targetPlate);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(0.68 * s, 0xf59e0b);
  ringMesh.position.y = 0.008;
  group.add(ringMesh);

  const physics: TrainingDummyPhysics = {
    pivotGroup,
    hitRingMat: ringMat,
    angleX: 0,
    angleZ: 0,
    velX: 0,
    velZ: 0,
    hitFlash: 0,
    cooldownSec: 0,
    torsoCenterLocalY: 1.14 * s,
    hitCount: 0,
  };

  return { group, ringMesh, ringMat, physics };
}

function buildTreasureChestProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: TreasureChestPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.54;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:treasure_chest:${id}`;

  const oakMat = bucket.makeMat({ color: '#694326', roughness: 0.78, metalness: 0.05 });
  const darkOakMat = bucket.makeMat({ color: '#472c18', roughness: 0.84, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.44, metalness: 0.80 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.84 });
  const hoardMat = bucket.makeMat({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 0.25,
    roughness: 0.26,
    metalness: 0.85,
  });

  const bodyH = h * 0.64;
  const body = new THREE.Mesh(bucket.trackGeom(new THREE.BoxGeometry(w, bodyH, d)), oakMat);
  body.position.y = bodyH * 0.5;
  group.add(body);

  // Corner timber skids & iron base straps keeping the chest grounded at y = 0.
  const footGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.14, 0.03 * s, d * 1.04));
  for (const sx of [-1, 1]) {
    const f = new THREE.Mesh(footGeom, darkOakMat);
    f.position.set(sx * (w * 0.42), 0.015 * s, 0);
    group.add(f);
  }

  const strapGeom = bucket.trackGeom(new THREE.BoxGeometry(0.05 * s, bodyH * 0.98, d * 1.03));
  for (const sx of [-1, 1]) {
    const st = new THREE.Mesh(strapGeom, ironMat);
    st.position.set(sx * w * 0.34, bodyH * 0.51, 0);
    group.add(st);
  }

  // Brass front clasp & keyhole plate facing +Z toward the looter.
  const lockPlate = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.11 * s, 0.13 * s, 0.03 * s)),
    brassMat,
  );
  lockPlate.position.set(0, bodyH * 0.84, d * 0.5 + 0.01 * s);
  group.add(lockPlate);

  // Gleaming gold coin pile revealed when the hinged lid swings open.
  const hoard = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(Math.min(w, d) * 0.36, 12, 8)),
    hoardMat,
  );
  hoard.scale.set(1.2, 0.35, 0.85);
  hoard.position.set(0, bodyH - 0.01 * s, 0);
  group.add(hoard);

  // Rear-hinged domed chest lid (negative X rotation lifts front edge up and back).
  const lidPivotGroup = new THREE.Group();
  lidPivotGroup.name = `engine6:prop:treasure_chest:${id}:lid`;
  lidPivotGroup.position.set(0, bodyH, -d * 0.45);
  group.add(lidPivotGroup);

  const lidH = h - bodyH;
  const lidMain = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(d * 0.49, d * 0.49, w * 0.99, 12, 1, false, 0, Math.PI)),
    oakMat,
  );
  lidMain.rotation.z = Math.PI / 2;
  lidMain.scale.set(Math.max(0.45, lidH / Math.max(0.08 * s, d * 0.49)), 1, 1);
  lidMain.position.set(0, 0, d * 0.45);
  lidPivotGroup.add(lidMain);

  const lidBandGeom = bucket.trackGeom(new THREE.BoxGeometry(0.052 * s, lidH * 0.96, d * 1.02));
  for (const sx of [-1, 1]) {
    const lb = new THREE.Mesh(lidBandGeom, ironMat);
    lb.position.set(sx * w * 0.34, lidH * 0.48, d * 0.45);
    lidPivotGroup.add(lb);
  }
  const hasp = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.06 * s, 0.07 * s, 0.03 * s)),
    brassMat,
  );
  hasp.position.set(0, 0.02 * s, d * 0.95);
  lidPivotGroup.add(hasp);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.62, 0xfbbf24);
  group.add(ringMesh);

  const physics: TreasureChestPhysics = {
    lidPivotGroup,
    hoardMat,
    lidAngle: 0,
    targetOpenSec: 0,
    cooldownSec: 0,
    openCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

function buildAnvilForgeProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: AnvilForgePhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.78;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:anvil_forge:${id}`;

  const stumpMat = bucket.makeMat({ color: '#593b22', roughness: 0.86, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333942', roughness: 0.42, metalness: 0.84 });
  const steelMat = bucket.makeMat({ color: '#56606d', roughness: 0.34, metalness: 0.88 });
  const billetMat = bucket.makeMat({
    color: '#ea580c',
    emissive: '#f97316',
    emissiveIntensity: 0.75,
    roughness: 0.35,
    metalness: 0.45,
  });

  // Grounded oak smithing block at y = 0.
  const stumpH = h * 0.56;
  const stump = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(Math.min(w, d) * 0.44, Math.min(w, d) * 0.48, stumpH, 12)),
    stumpMat,
  );
  stump.position.y = stumpH * 0.5;
  group.add(stump);

  const hoopGeom = bucket.trackGeom(
    new THREE.CylinderGeometry(Math.min(w, d) * 0.46, Math.min(w, d) * 0.47, 0.032 * s, 12),
  );
  for (const yh of [stumpH * 0.25, stumpH * 0.82]) {
    const hoop = new THREE.Mesh(hoopGeom, ironMat);
    hoop.position.y = yh;
    group.add(hoop);
  }

  // Heavy horned blacksmith anvil crowned flush at y = h.
  const anvilFoot = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.62, 0.07 * s, d * 0.74)),
    ironMat,
  );
  anvilFoot.position.y = stumpH + 0.035 * s;
  const waist = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.42, h * 0.19, d * 0.52)),
    ironMat,
  );
  waist.position.y = stumpH + 0.07 * s + h * 0.095;
  const faceH = Math.max(0.08 * s, h - (stumpH + 0.07 * s + h * 0.19));
  const face = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.68, faceH, d * 0.60)),
    steelMat,
  );
  face.position.y = h - faceH * 0.5;

  const horn = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(faceH * 0.48, w * 0.36, 10)),
    steelMat,
  );
  horn.rotation.z = -Math.PI / 2;
  horn.position.set(w * 0.34 + w * 0.14, h - faceH * 0.45, 0);

  const heel = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.20, faceH * 0.68, d * 0.46)),
    steelMat,
  );
  heel.position.set(-w * 0.34 - w * 0.08, h - faceH * 0.34, 0);
  group.add(anvilFoot, waist, face, horn, heel);

  // Glowing forged billet resting on the anvil working face.
  const billet = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.18 * s, 0.032 * s, 0.065 * s)),
    billetMat,
  );
  billet.position.set(0, h + 0.016 * s, 0);
  group.add(billet);

  const sparkGeom = bucket.trackGeom(new THREE.RingGeometry(0.09 * s, 0.16 * s, 16));
  sparkGeom.rotateX(-Math.PI / 2);
  const sparkMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  bucket.materials.push(sparkMat);
  const sparkMesh = new THREE.Mesh(sparkGeom, sparkMat);
  sparkMesh.position.set(0, h + 0.035 * s, 0);
  sparkMesh.castShadow = false;
  group.add(sparkMesh);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.64, 0xf97316);
  group.add(ringMesh);

  const physics: AnvilForgePhysics = {
    sparkMesh,
    sparkMat,
    billetMat,
    sparkFlash: 0,
    billetHeat: 0.35,
    cooldownSec: 0,
    hitCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

function buildWeaponRackProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: WeaponRackPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 1.38;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:weapon_rack:${id}`;

  const rackPivotGroup = new THREE.Group();
  rackPivotGroup.name = `engine6:prop:weapon_rack:${id}:pivot`;
  group.add(rackPivotGroup);

  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.80, metalness: 0.05 });
  const darkWoodMat = bucket.makeMat({ color: '#472d1b', roughness: 0.84, metalness: 0.04 });
  const steelMat = bucket.makeMat({ color: '#c4cdd6', roughness: 0.28, metalness: 0.88 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.82 });

  const spanX = w * 0.44;
  const footGeom = bucket.trackGeom(new THREE.BoxGeometry(0.09 * s, 0.06 * s, d));
  const postGeom = bucket.trackGeom(new THREE.BoxGeometry(0.075 * s, h * 0.96, 0.08 * s));
  for (const sx of [-1, 1]) {
    const foot = new THREE.Mesh(footGeom, darkWoodMat);
    foot.position.set(sx * spanX, 0.03 * s, 0);
    const post = new THREE.Mesh(postGeom, oakMat);
    post.position.set(sx * spanX, h * 0.50, 0);
    rackPivotGroup.add(foot, post);
  }

  const railGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.96, 0.065 * s, 0.07 * s));
  for (const yr of [0.09 * s, h * 0.54, h * 0.88]) {
    const rail = new THREE.Mesh(railGeom, oakMat);
    rail.position.set(0, yr, 0);
    rackPivotGroup.add(rail);
  }

  // Displayed medieval weapons resting along the rack crossbars.
  const swordBlade = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.045 * s, 0.78 * s, 0.014 * s)),
    steelMat,
  );
  swordBlade.position.set(-w * 0.24, 0.12 * s + 0.39 * s, 0.055 * s);
  const swordGuard = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.18 * s, 0.022 * s, 0.032 * s)),
    brassMat,
  );
  swordGuard.position.set(-w * 0.24, 0.91 * s, 0.055 * s);
  const swordGrip = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.015 * s, 0.015 * s, 0.16 * s, 8)),
    darkWoodMat,
  );
  swordGrip.position.set(-w * 0.24, 1.0 * s, 0.055 * s);

  const axeHaft = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.02 * s, 0.92 * s, 8)),
    oakMat,
  );
  axeHaft.position.set(-w * 0.06, 0.58 * s, 0.055 * s);
  const axeHead = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.16 * s, 0.20 * s, 0.03 * s)),
    steelMat,
  );
  axeHead.position.set(-w * 0.06 + 0.05 * s, 0.96 * s, 0.055 * s);

  const staff = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, h * 0.92, 8)),
    darkWoodMat,
  );
  staff.position.set(w * 0.12, h * 0.50, 0.055 * s);

  const buckler = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.20 * s, 0.20 * s, 0.03 * s, 18)),
    brassMat,
  );
  buckler.rotation.x = Math.PI / 2;
  buckler.position.set(w * 0.28, h * 0.64, 0.075 * s);

  rackPivotGroup.add(swordBlade, swordGuard, swordGrip, axeHaft, axeHead, staff, buckler);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w * 0.56, 0.78 * s), 0x38bdf8);
  group.add(ringMesh);

  const physics: WeaponRackPhysics = {
    rackPivotGroup,
    drawFlash: 0,
    cooldownSec: 0,
    drawCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

function buildWaterWellProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: WaterWellPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 1.48;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:water_well:${id}`;

  const stoneMat = bucket.makeMat({ color: '#646d78', roughness: 0.90, metalness: 0.05 });
  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.80, metalness: 0.04 });
  const shingleMat = bucket.makeMat({ color: '#473022', roughness: 0.85, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.44, metalness: 0.80 });
  const waterMat = bucket.makeMat({ color: '#0284c7', roughness: 0.14, metalness: 0.25 });

  const curbH = h * 0.43;
  const radius = Math.min(w, d) * 0.44;
  const curb = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius, radius * 1.04, curbH, 16)),
    stoneMat,
  );
  curb.position.y = curbH * 0.5;
  const waterDisc = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius * 0.82, radius * 0.82, 0.04 * s, 14)),
    waterMat,
  );
  waterDisc.position.y = curbH - 0.10 * s;
  const stoneCap = new THREE.Mesh(
    bucket.trackGeom(new THREE.TorusGeometry(radius * 0.92, 0.065 * s, 8, 18)),
    stoneMat,
  );
  stoneCap.rotation.x = Math.PI / 2;
  stoneCap.position.y = curbH;
  group.add(curb, waterDisc, stoneCap);

  // Twin side uprights & pitched timber roof.
  const postH = h - curbH - 0.18 * s;
  const postGeom = bucket.trackGeom(new THREE.BoxGeometry(0.08 * s, postH, 0.08 * s));
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(postGeom, oakMat);
    post.position.set(sx * (radius * 0.88), curbH + postH * 0.5, 0);
    group.add(post);
  }
  const roofL = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(radius * 2.25, 0.05 * s, d * 0.58)),
    shingleMat,
  );
  roofL.position.set(0, h - 0.14 * s, d * 0.22);
  roofL.rotation.x = 0.45;
  const roofR = roofL.clone();
  roofR.position.set(0, h - 0.14 * s, -d * 0.22);
  roofR.rotation.x = -0.45;
  group.add(roofL, roofR);

  // Rotating windlass drum & right-side iron winch handle (+X flank for cranking).
  const winchY = h * 0.65;
  const winchPivotGroup = new THREE.Group();
  winchPivotGroup.name = `engine6:prop:water_well:${id}:winch`;
  winchPivotGroup.position.set(0, winchY, 0);
  group.add(winchPivotGroup);

  const drum = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.065 * s, 0.065 * s, radius * 1.75, 10)),
    oakMat,
  );
  drum.rotation.z = Math.PI / 2;
  const crankArm = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.025 * s, 0.18 * s, 0.025 * s)),
    ironMat,
  );
  crankArm.position.set(radius * 0.96, 0.09 * s, 0);
  const crankHandle = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.14 * s, 8)),
    oakMat,
  );
  crankHandle.rotation.z = Math.PI / 2;
  crankHandle.position.set(radius * 0.96 + 0.07 * s, 0.17 * s, 0);
  winchPivotGroup.add(drum, crankArm, crankHandle);

  // Rope & oak bucket lifting cleanly from curb interior toward the windlass drum.
  const bucketDropY = curbH + 0.02 * s;
  const bucketGroup = new THREE.Group();
  bucketGroup.name = `engine6:prop:water_well:${id}:bucket`;
  bucketGroup.position.set(0, bucketDropY, 0);
  group.add(bucketGroup);

  const pail = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.11 * s, 0.09 * s, 0.18 * s, 10)),
    oakMat,
  );
  pail.position.y = 0.09 * s;
  const rope = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.01 * s, 0.01 * s, 0.38 * s, 6)),
    bucket.makeMat({ color: '#9c8359', roughness: 0.92, metalness: 0.02 }),
  );
  rope.position.y = 0.28 * s;
  bucketGroup.add(pail, rope);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(radius * 1.25, 0x38bdf8);
  group.add(ringMesh);

  const physics: WaterWellPhysics = {
    winchPivotGroup,
    bucketGroup,
    crankAngle: 0,
    crankVel: 0,
    bucketLift01: 0,
    bucketDropY,
    cooldownSec: 0,
    crankCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

function buildCampfireHearthProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: CampfireHearthPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.56;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:campfire_hearth:${id}`;

  const ashMat = bucket.makeMat({ color: '#2b2d30', roughness: 0.95, metalness: 0.02 });
  const stoneMat = bucket.makeMat({ color: '#616870', roughness: 0.90, metalness: 0.05 });
  const logMat = bucket.makeMat({ color: '#472c1a', roughness: 0.88, metalness: 0.02 });
  const emberMat = bucket.makeMat({
    color: '#dc2626',
    emissive: '#f97316',
    emissiveIntensity: 0.95,
    roughness: 0.45,
    metalness: 0.05,
  });
  const flameOuterMat = bucket.makeMat({
    color: '#fb923c',
    emissive: '#f97316',
    emissiveIntensity: 1.35,
    roughness: 0.25,
    metalness: 0.0,
    transparent: true,
    opacity: 0.88,
  });
  const flameCoreMat = bucket.makeMat({
    color: '#fef08a',
    emissive: '#fde047',
    emissiveIntensity: 1.65,
    roughness: 0.20,
    metalness: 0.0,
  });

  const radius = Math.min(w, d) * 0.44;
  const ashBed = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius * 0.85, radius * 0.92, 0.04 * s, 14)),
    ashMat,
  );
  ashBed.position.y = 0.02 * s;
  group.add(ashBed);

  const stoneGeom = bucket.trackGeom(new THREE.DodecahedronGeometry(0.11 * s, 0));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const st = new THREE.Mesh(stoneGeom, stoneMat);
    st.scale.set(1.15, 0.72, 1.0);
    st.position.set(Math.cos(a) * radius * 0.88, 0.088 * s, Math.sin(a) * radius * 0.88);
    st.rotation.y = a;
    group.add(st);
  }

  const emberMound = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(radius * 0.42, 12, 8)),
    emberMat,
  );
  emberMound.scale.set(1, 0.35, 1);
  emberMound.position.y = 0.075 * s;
  group.add(emberMound);

  const logGeom = bucket.trackGeom(new THREE.CylinderGeometry(0.048 * s, 0.055 * s, radius * 1.10, 8));
  for (let i = 0; i < 4; i++) {
    const log = new THREE.Mesh(logGeom, logMat);
    const a = (i / 4) * Math.PI + 0.3;
    log.position.set(Math.cos(a) * 0.05 * s, 0.16 * s, Math.sin(a) * 0.05 * s);
    log.rotation.set(0.32, a, Math.PI * 0.40);
    group.add(log);
  }

  const flameGroup = new THREE.Group();
  flameGroup.name = `engine6:prop:campfire_hearth:${id}:flames`;
  flameGroup.position.set(0, 0.13 * s, 0);
  group.add(flameGroup);

  const outerH = Math.max(0.24 * s, h - 0.13 * s);
  const outerCone = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(radius * 0.36, outerH, 10)),
    flameOuterMat,
  );
  outerCone.position.y = outerH * 0.5;
  outerCone.castShadow = false;
  const innerCone = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(radius * 0.21, outerH * 0.72, 8)),
    flameCoreMat,
  );
  innerCone.position.y = outerH * 0.36;
  innerCone.castShadow = false;
  flameGroup.add(outerCone, innerCone);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(radius * 1.18, 0xf97316);
  group.add(ringMesh);

  const physics: CampfireHearthPhysics = {
    flameGroup,
    emberMat,
    flameTime: 0,
    stokeBoost: 0,
    cooldownSec: 0,
    stokeCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

// ============================================================================
// HELD WEAPON & BUCKLER BUILDERS
// ============================================================================
// Builds PBR medieval weapons anchored seamlessly into Engine #6 `hand.R`
// (and `hand.L` for the buckler). Scaled proportionally by character height.
// ============================================================================

const HELD_PROP_NODE_R = 'engine6:heldProp:R';
const HELD_PROP_NODE_L = 'engine6:heldProp:L';

/** Builds a standalone PBR weapon/shield mesh scaled to the character's arm size. */
export function buildHeldWeaponMesh(
  weapon: 'sword' | 'axe' | 'staff' | 'buckler' | 'hammer',
  contract: AnatomicalContract,
): THREE.Group {
  const bucket = createResourceBucket();
  const s = contract.measurements.heightM / 1.75;
  const wr = contract.measurements.wristRadiusM;
  const hl = contract.measurements.handLengthM;
  const root = new THREE.Group();
  root.name = `engine6:weapon:${weapon}`;

  const steelMat = bucket.makeMat({ color: '#c4cdd6', roughness: 0.28, metalness: 0.88 });
  const darkSteelMat = bucket.makeMat({ color: '#56606b', roughness: 0.42, metalness: 0.80 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.82 });
  const leatherMat = bucket.makeMat({ color: '#422c1b', roughness: 0.78, metalness: 0.08 });
  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.78, metalness: 0.04 });

  if (weapon === 'sword') {
    const grip = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.017 * s, 0.016 * s, 0.16 * s, 10)),
      leatherMat,
    );
    const pommel = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.026 * s, 0.026 * s, 0.024 * s, 12)),
      brassMat,
    );
    pommel.rotation.z = Math.PI / 2;
    pommel.position.y = -0.092 * s;

    const guard = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.19 * s, 0.024 * s, 0.036 * s)),
      brassMat,
    );
    guard.position.y = 0.092 * s;

    const bladeH = 0.78 * s;
    const blade = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.046 * s, bladeH, 0.014 * s)),
      steelMat,
    );
    blade.position.y = 0.092 * s + bladeH * 0.5;

    const tip = new THREE.Mesh(
      bucket.trackGeom(new THREE.ConeGeometry(0.024 * s, 0.10 * s, 4)),
      steelMat,
    );
    tip.rotation.y = Math.PI / 4;
    tip.scale.z = 0.35;
    tip.position.y = 0.092 * s + bladeH + 0.05 * s;

    root.add(grip, pommel, guard, blade, tip);
    // Align grip inside the right palm hollow (+X medial, -Y distal, pointing blade +Z forward).
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    root.rotation.set(Math.PI / 2, 0, 0);
  } else if (weapon === 'axe') {
    const haftLen = 0.86 * s;
    const haft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.019 * s, 0.022 * s, haftLen, 10)),
      oakMat,
    );
    haft.position.y = 0.24 * s;

    const cheek = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.038 * s, 0.15 * s, 0.16 * s)),
      darkSteelMat,
    );
    cheek.position.set(0, 0.58 * s, -0.065 * s);

    const bladeEdge = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.014 * s, 0.22 * s, 0.09 * s)),
      steelMat,
    );
    bladeEdge.position.set(0, 0.58 * s, -0.145 * s);

    const cap = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.024 * s, 0.024 * s, 0.03 * s, 10)),
      brassMat,
    );
    cap.position.y = 0.685 * s;

    root.add(haft, cheek, bladeEdge, cap);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    // Slight upward tilt keeps the axe blade oriented forward-up in hand.R.
    root.rotation.set(Math.PI * 0.44, 0, 0);
  } else if (weapon === 'hammer') {
    const haftLen = 0.68 * s;
    const haft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.019 * s, 0.022 * s, haftLen, 10)),
      oakMat,
    );
    haft.position.y = 0.19 * s;
    const gripWrap = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.021 * s, 0.021 * s, 0.16 * s, 10)),
      leatherMat,
    );
    const collar = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.025 * s, 0.025 * s, 0.03 * s, 10)),
      brassMat,
    );
    collar.position.y = 0.42 * s;
    const headBlock = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.068 * s, 0.088 * s, 0.16 * s)),
      darkSteelMat,
    );
    headBlock.position.y = 0.48 * s;
    const strikeFace = new THREE.Mesh(
      bucket.trackGeom(new THREE.BoxGeometry(0.072 * s, 0.094 * s, 0.028 * s)),
      brassMat,
    );
    strikeFace.position.set(0, 0.48 * s, -0.078 * s);

    root.add(haft, gripWrap, collar, headBlock, strikeFace);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    root.rotation.set(Math.PI * 0.45, 0, 0);
  } else if (weapon === 'staff') {
    const staffLen = 1.62 * s;
    const shaft = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.019 * s, staffLen, 10)),
      oakMat,
    );
    shaft.position.y = 0.12 * s;

    const ferruleGeom = bucket.trackGeom(new THREE.CylinderGeometry(0.022 * s, 0.022 * s, 0.055 * s, 10));
    const topCap = new THREE.Mesh(ferruleGeom, brassMat);
    topCap.position.y = 0.12 * s + staffLen * 0.5;
    const botCap = new THREE.Mesh(ferruleGeom, darkSteelMat);
    botCap.position.y = 0.12 * s - staffLen * 0.5;
    const gripBand = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(0.021 * s, 0.021 * s, 0.20 * s, 10)),
      leatherMat,
    );

    root.add(shaft, topCap, botCap, gripBand);
    root.position.set(wr * 0.62, -hl * 0.54, 0.01 * s);
    // Upright diagonal carry so the quarterstaff rises past the shoulder cleanly.
    root.rotation.set(Math.PI * 0.16, 0, 0);
  } else {
    // Round iron-rimmed wooden buckler mounted onto the dorsal (+X) side of hand.L.
    const r = 0.21 * s;
    const disc = new THREE.Mesh(
      bucket.trackGeom(new THREE.CylinderGeometry(r, r, 0.024 * s, 20)),
      oakMat,
    );
    const rim = new THREE.Mesh(
      bucket.trackGeom(new THREE.TorusGeometry(r, 0.016 * s, 8, 24)),
      darkSteelMat,
    );
    rim.rotation.x = Math.PI / 2;
    const boss = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.052 * s, 12, 8)),
      brassMat,
    );
    boss.scale.y = 0.55;
    boss.position.y = 0.014 * s;
    root.add(disc, rim, boss);

    // On hand.L, dorsal exterior faces +X. Rotate disc +Y -> +X via -pi/2 around Z.
    root.position.set(wr * 1.15, -hl * 0.38, 0.0);
    root.rotation.set(0, 0, -Math.PI / 2);
  }

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return root;
}

/** Resolves `auto` held-prop mode into a concrete weapon for the current preset. */
export function resolveEffectiveHeldProp(
  mode: HeldPropId,
  presetId: string,
): Exclude<HeldPropId, 'auto'> {
  if (mode !== 'auto') return mode;
  if (presetId === 'forge_hammer') return 'hammer';
  if (
    presetId === 'combat_attack' ||
    presetId === 'combat_quickstep' ||
    presetId === 'equip_weapon_rack'
  ) {
    return 'sword';
  }
  return 'none';
}

/** Removes and disposes any attached weapon/buckler meshes from `hand.R` & `hand.L`. */
export function clearHeldProps(handle: PropAttachableCharacter): void {
  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');
  for (const [bone, nodeName] of [
    [handR, HELD_PROP_NODE_R],
    [handL, HELD_PROP_NODE_L],
  ] as const) {
    if (!bone) continue;
    const existing = bone.getObjectByName(nodeName);
    if (existing) {
      bone.remove(existing);
      disposeObjectTree(existing);
    }
  }
}

/** Attaches the resolved held weapon (and off-hand buckler) cleanly to the character's hands. */
export function attachHeldPropsToCharacter(
  handle: PropAttachableCharacter,
  propId: Exclude<HeldPropId, 'auto'>,
): void {
  clearHeldProps(handle);
  if (propId === 'none') return;

  const handR = handle.rig.boneByName.get('hand.R');
  const handL = handle.rig.boneByName.get('hand.L');
  if (handR) {
    const mainKind = propId === 'sword_buckler' ? 'sword' : propId;
    const meshR = buildHeldWeaponMesh(mainKind, handle.contract);
    meshR.name = HELD_PROP_NODE_R;
    handR.add(meshR);
  }
  if (propId === 'sword_buckler' && handL) {
    const meshL = buildHeldWeaponMesh('buckler', handle.contract);
    meshL.name = HELD_PROP_NODE_L;
    handL.add(meshL);
  }
}

// ============================================================================
// STAGE PROPS MANAGER (PLACEMENT, RAYCAST PICKING & DUMMY PHYSICS)
// ============================================================================

const PROP_META: Record<MotionBricksPropKind, { label: string; verb: string; actionName?: MotionBricksActionName }> = {
  chair: { label: 'Oak Tavern Chair', verb: 'Sit on', actionName: 'sit_stand' },
  crate_0_5m: { label: '0.5m Supply Crate', verb: 'Leap over', actionName: 'jump_0_5m' },
  vault_wall_0_75m: { label: '0.75m Vault Palisade', verb: 'Vault over', actionName: 'jump_0_75m' },
  archway_beam: { label: 'Overhead Archway', verb: 'Duck under', actionName: 'duck_under' },
  training_dummy: { label: 'Training Dummy', verb: 'Slash' },
  treasure_chest: { label: 'Iron-Bound Treasure Chest', verb: 'Loot' },
  anvil_forge: { label: 'Blacksmith Anvil & Forge', verb: 'Forge at' },
  weapon_rack: { label: 'Armory Weapon Rack', verb: 'Draw from' },
  water_well: { label: 'Stone Wishing Well', verb: 'Crank' },
  campfire_hearth: { label: 'Stone Hearth Campfire', verb: 'Warm hands at' },
};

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
const _qBodyWorld = new THREE.Quaternion();
const _qRecoilDelta = new THREE.Quaternion();
const _qLimbParent = new THREE.Quaternion();
const _qLimbWorldDelta = new THREE.Quaternion();
const _vLimbFrom = new THREE.Vector3();
const _vLimbTo = new THREE.Vector3();
const _vParentPos = new THREE.Vector3();
const _eulerRecoil = new THREE.Euler(0, 0, 0, 'XYZ');
const _vComAccum = new THREE.Vector3();
const _vFootLWorld = new THREE.Vector3();
const _vFootRWorld = new THREE.Vector3();
const _qFallTarget = new THREE.Quaternion();
const _qFallYaw = new THREE.Quaternion();
const _eulerFall = new THREE.Euler(0, 0, 0, 'XYZ');
const _vYAxis = new THREE.Vector3(0, 1, 0);
const _qIdentity = new THREE.Quaternion();
const _vBendSide = new THREE.Vector3();
const _vEndDelta = new THREE.Vector3();
const _vPosA = new THREE.Vector3();
const _vPosB = new THREE.Vector3();
const _vDir1 = new THREE.Vector3();
const _vDir2 = new THREE.Vector3();
const _qUpperStep = new THREE.Quaternion();

/** Rotates a pivot bone in world space along the shortest arc between two directions. */
function rotateBoneByWorldArc(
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
function pullLimbPointOut(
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

interface PropPointPushout {
  dx: number;
  dy: number;
  dz: number;
  penetration: number;
}

/**
 * Tests a world sphere `(wx, wy, wz, radiusM)` against one prop collider box
 * and returns minimal XZ pushout (or +Y top surface lift when enabled).
 */
function resolvePointOutOfPropBox(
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

const COM_BONE_WEIGHTS: ReadonlyArray<readonly [string, number]> = [
  ['hips', 0.32],
  ['spine', 0.14],
  ['chest', 0.14],
  ['head', 0.08],
  ['thigh.L', 0.08],
  ['thigh.R', 0.08],
  ['shin.L', 0.03],
  ['shin.R', 0.03],
  ['foot.L', 0.01],
  ['foot.R', 0.01],
  ['upperArm.L', 0.025],
  ['upperArm.R', 0.025],
  ['foreArm.L', 0.015],
  ['foreArm.R', 0.015],
];

const SUPINE_FLOOR_BONE_RADII: ReadonlyArray<readonly [string, number]> = [
  ['hips', 0.095],
  ['spine', 0.10],
  ['chest', 0.115],
  ['head', 0.105],
  ['upperArm.L', 0.045],
  ['upperArm.R', 0.045],
  ['foreArm.L', 0.035],
  ['foreArm.R', 0.035],
  ['hand.L', 0.025],
  ['hand.R', 0.025],
  ['thigh.L', 0.065],
  ['thigh.R', 0.065],
  ['shin.L', 0.045],
  ['shin.R', 0.045],
  ['foot.L', 0.025],
  ['foot.R', 0.025],
  ['toe.L', 0.015],
  ['toe.R', 0.015],
];

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Computes weapon tip reach, collision radius, and optimal dummy combat standoffs
 * scaled proportionally to the character's stature.
 */
export function resolveWeaponReachM(
  weapon: Exclude<HeldPropId, 'auto'>,
  contract: AnatomicalContract,
): WeaponReachSpec {
  const s = 1 / computeSomaPositionScale(contract);
  switch (weapon) {
    case 'none':
      return {
        tipReachFromHandM: 0.10 * s,
        strikeHitRadiusM: 0.36 * s,
        minStandoffM: 0.68 * s,
        optimalStandoffM: 0.82 * s,
      };
    case 'hammer':
      return {
        tipReachFromHandM: 0.44 * s,
        strikeHitRadiusM: 0.45 * s,
        minStandoffM: 0.78 * s,
        optimalStandoffM: 0.92 * s,
      };
    case 'axe':
      return {
        tipReachFromHandM: 0.52 * s,
        strikeHitRadiusM: 0.48 * s,
        minStandoffM: 0.86 * s,
        optimalStandoffM: 1.00 * s,
      };
    case 'staff':
      return {
        tipReachFromHandM: 0.78 * s,
        strikeHitRadiusM: 0.56 * s,
        minStandoffM: 1.08 * s,
        optimalStandoffM: 1.24 * s,
      };
    case 'sword':
    case 'sword_buckler':
    default:
      return {
        tipReachFromHandM: 0.60 * s,
        strikeHitRadiusM: 0.52 * s,
        minStandoffM: 0.94 * s,
        optimalStandoffM: 1.08 * s,
      };
  }
}

function wrapAngleRad(a: number): number {
  return ((((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
}

function pointToPropLocalXZ(prop: InteractivePropInstance, x: number, z: number): { lx: number; lz: number } {
  const dx = x - prop.position[0];
  const dz = z - prop.position[2];
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c,
  };
}

function vectorWorldToPropLocalXZ(prop: InteractivePropInstance, wx: number, wz: number): { lx: number; lz: number } {
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    lx: wx * c - wz * s,
    lz: wx * s + wz * c,
  };
}

function vectorPropLocalToWorldXZ(prop: InteractivePropInstance, dlx: number, dlz: number): { wx: number; wz: number } {
  const c = Math.cos(prop.yaw);
  const s = Math.sin(prop.yaw);
  return {
    wx: dlx * c + dlz * s,
    wz: -dlx * s + dlz * c,
  };
}

interface SweptBoxHitXZ {
  blocked: boolean;
  lx: number;
  lz: number;
  nx: number;
  nz: number;
  penetration: number;
}

function sweepLocalSegmentAgainstBoxXZ(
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

  // Gravitational Center-of-Mass balance & unsupported-sit fall/get-up state.
  private centerOfMassWorld: [number, number, number] = [0, 0.9, 0];
  private comSupportMarginM = 0;
  private isSeatSupported = false;
  private gravityPhase: GravityBalancePhase = 'balanced';
  private gravityFallCount = 0;
  private gravityPhaseElapsedSec = 0;
  private fallStartHipWorld = new THREE.Vector3();
  private fallYaw = 0;
  private fallStartQuats = new Map<string, THREE.Quaternion>();
  private hasGravityOverrideStamp = false;
  private lastGravityHipY = 0;
  private lastGravityHipQuat = new THREE.Quaternion();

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
  resetCollisionTracking(): void {
    this.resetPropSweepState();
    this.gravityPhase = 'balanced';
    this.gravityPhaseElapsedSec = 0;
    this.fallStartQuats.clear();
    this.hasGravityOverrideStamp = false;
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
  evaluateCenterOfMassAndSupport(host: PropAttachableCharacter & { root: THREE.Group }): {
    comWorld: THREE.Vector3;
    charYaw: number;
    comSupportMarginM: number;
    anklesForwardOfHipsM: number;
    headForwardOfHipsM: number;
    hipWorldY: number;
    lowestFootY: number;
    isSeatSupported: boolean;
  } {
    host.root.updateMatrixWorld(true);
    const posScale = computeSomaPositionScale(host.contract);
    const s = 1 / posScale;

    let totalW = 0;
    _vComAccum.set(0, 0, 0);
    for (const [bName, weight] of COM_BONE_WEIGHTS) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      b.getWorldPosition(_vTmpJoint);
      _vComAccum.addScaledVector(_vTmpJoint, weight);
      totalW += weight;
    }

    const hipsBone = host.rig.boneByName.get('hips');
    if (hipsBone) {
      hipsBone.getWorldPosition(_vHipWorld);
      hipsBone.getWorldQuaternion(_qBodyWorld);
    } else {
      _vHipWorld.set(0, host.contract.measurements.inseamM, 0);
      _qBodyWorld.identity();
    }
    if (totalW > 1e-4) {
      _vComAccum.divideScalar(totalW);
    } else {
      _vComAccum.copy(_vHipWorld);
    }

    _vHandFwd.set(0, 0, 1).applyQuaternion(_qBodyWorld);
    const fwdLenXZ = Math.hypot(_vHandFwd.x, _vHandFwd.z);
    const fx = fwdLenXZ > 1e-4 ? _vHandFwd.x / fwdLenXZ : 0;
    const fz = fwdLenXZ > 1e-4 ? _vHandFwd.z / fwdLenXZ : 1;
    const charYaw = Math.atan2(fx, fz);

    const hipProj = _vHipWorld.x * fx + _vHipWorld.z * fz;
    const comProj = _vComAccum.x * fx + _vComAccum.z * fz;

    let headProj = hipProj;
    const headBone = host.rig.boneByName.get('head');
    if (headBone) {
      headBone.getWorldPosition(_vHeadWorld);
      headProj = _vHeadWorld.x * fx + _vHeadWorld.z * fz;
    }

    const footL = host.rig.boneByName.get('foot.L');
    const footR = host.rig.boneByName.get('foot.R');
    let minHeelProj = hipProj;
    let lowestFootY = Infinity;
    if (footL && footR) {
      footL.getWorldPosition(_vFootLWorld);
      footR.getWorldPosition(_vFootRWorld);
      minHeelProj = Math.min(_vFootLWorld.x * fx + _vFootLWorld.z * fz, _vFootRWorld.x * fx + _vFootRWorld.z * fz);
      lowestFootY = Math.min(_vFootLWorld.y, _vFootRWorld.y) - 0.055 * s;
    } else {
      lowestFootY = Math.max(0, _vHipWorld.y - (host.contract.jointMap['hips']?.worldPos[1] ?? 0.9 * s));
    }
    for (const tName of ['toe.L', 'toe.R'] as const) {
      const tb = host.rig.boneByName.get(tName);
      if (!tb) continue;
      tb.getWorldPosition(_vTmpJoint);
      lowestFootY = Math.min(lowestFootY, _vTmpJoint.y - 0.015 * s);
    }
    lowestFootY = Math.max(0, Number.isFinite(lowestFootY) ? lowestFootY : 0);

    let isSeatSupported = false;
    for (const prop of this.props) {
      const ps = prop.scaleFactor;
      for (const box of prop.colliders) {
        if (!box.supportsTopSurface) continue;
        if (_vHipWorld.y < box.maxY - 0.14 * ps || _vHipWorld.y > box.maxY + 0.36 * ps) continue;
        const hipLoc = pointToPropLocalXZ(prop, _vHipWorld.x, _vHipWorld.z);
        const comLoc = pointToPropLocalXZ(prop, _vComAccum.x, _vComAccum.z);
        const padX = box.halfExtentsXZ[0] + 0.24 * ps;
        const padZ = box.halfExtentsXZ[1] + 0.24 * ps;
        const hipOver = Math.abs(hipLoc.lx - box.centerXZ[0]) <= padX && Math.abs(hipLoc.lz - box.centerXZ[1]) <= padZ;
        const comOver = Math.abs(comLoc.lx - box.centerXZ[0]) <= padX && Math.abs(comLoc.lz - box.centerXZ[1]) <= padZ;
        if (hipOver || comOver) {
          isSeatSupported = true;
          break;
        }
      }
      if (isSeatSupported) break;
    }

    return {
      comWorld: _vComAccum.clone(),
      charYaw,
      comSupportMarginM: comProj - minHeelProj,
      anklesForwardOfHipsM: minHeelProj - hipProj,
      headForwardOfHipsM: headProj - hipProj,
      hipWorldY: _vHipWorld.y,
      lowestFootY,
      isSeatSupported,
    };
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
    const hipsBone = host.rig.boneByName.get('hips');
    if (!hipsBone || host.contract.bodyPlan === 'centaur') {
      const evalRes = this.evaluateCenterOfMassAndSupport(host);
      this.centerOfMassWorld = [+evalRes.comWorld.x.toFixed(3), +evalRes.comWorld.y.toFixed(3), +evalRes.comWorld.z.toFixed(3)];
      this.comSupportMarginM = +evalRes.comSupportMarginM.toFixed(3);
      this.isSeatSupported = evalRes.isSeatSupported;
      return;
    }

    const posScale = computeSomaPositionScale(host.contract);
    const s = 1 / posScale;
    const restHipY = host.contract.jointMap['hips']?.worldPos[1] ?? host.contract.measurements.inseamM;

    host.root.updateMatrixWorld(true);
    hipsBone.getWorldPosition(_vHipWorld);
    const poseDrivenExternally =
      !this.hasGravityOverrideStamp ||
      Math.abs(_vHipWorld.y - this.lastGravityHipY) > 0.015 * s ||
      Math.abs(hipsBone.quaternion.dot(this.lastGravityHipQuat)) < 0.9995;

    const metrics = this.evaluateCenterOfMassAndSupport(host);
    const isInputUnsupportedSit =
      metrics.hipWorldY < restHipY * 0.80 &&
      metrics.lowestFootY < 0.16 * s &&
      !metrics.isSeatSupported &&
      metrics.anklesForwardOfHipsM > 0.12 * s &&
      metrics.headForwardOfHipsM < 0.10 * s &&
      metrics.comSupportMarginM < -0.055 * s;

    if (metrics.isSeatSupported && this.gravityPhase !== 'falling_backwards' && this.gravityPhase !== 'supine_ground' && this.gravityPhase !== 'getting_up') {
      if (metrics.hipWorldY < restHipY * 0.84) {
        this.gravityPhase = 'seat_supported';
        this.gravityPhaseElapsedSec = 0;
        this.hasGravityOverrideStamp = false;
      } else if (this.gravityPhase === 'seat_supported') {
        this.gravityPhase = 'balanced';
        this.hasGravityOverrideStamp = false;
      }
    } else if (this.gravityPhase === 'seat_supported') {
      if (isInputUnsupportedSit) {
        this.gravityPhase = 'falling_backwards';
        this.gravityFallCount += 1;
        this.gravityPhaseElapsedSec = 0;
        this.fallStartHipWorld.copy(_vHipWorld);
        this.fallYaw = metrics.charYaw;
        this.fallStartQuats.clear();
        for (const [bName, bone] of host.rig.boneByName) {
          this.fallStartQuats.set(bName, bone.quaternion.clone());
        }
      } else if (!metrics.isSeatSupported) {
        this.gravityPhase = 'balanced';
      }
    } else if (this.gravityPhase === 'balanced') {
      if (isInputUnsupportedSit) {
        this.gravityPhase = 'falling_backwards';
        this.gravityFallCount += 1;
        this.gravityPhaseElapsedSec = 0;
        this.fallStartHipWorld.copy(_vHipWorld);
        this.fallYaw = metrics.charYaw;
        this.fallStartQuats.clear();
        for (const [bName, bone] of host.rig.boneByName) {
          this.fallStartQuats.set(bName, bone.quaternion.clone());
        }
      }
    } else if (this.gravityPhase === 'recovered_standing') {
      if (metrics.isSeatSupported || (poseDrivenExternally && !isInputUnsupportedSit)) {
        this.gravityPhase = metrics.isSeatSupported && metrics.hipWorldY < restHipY * 0.84 ? 'seat_supported' : 'balanced';
        this.gravityPhaseElapsedSec = 0;
        this.hasGravityOverrideStamp = false;
      }
    }

    const isRecovering =
      this.gravityPhase === 'falling_backwards' ||
      this.gravityPhase === 'supine_ground' ||
      this.gravityPhase === 'getting_up' ||
      this.gravityPhase === 'recovered_standing';

    if (!isRecovering) {
      this.centerOfMassWorld = [+metrics.comWorld.x.toFixed(3), +metrics.comWorld.y.toFixed(3), +metrics.comWorld.z.toFixed(3)];
      this.comSupportMarginM = +metrics.comSupportMarginM.toFixed(3);
      this.isSeatSupported = metrics.isSeatSupported;
      return;
    }

    if (dtSec > 0 && this.gravityPhase !== 'recovered_standing') {
      this.gravityPhaseElapsedSec += dtSec;
    }
    const t = this.gravityPhaseElapsedSec;

    if (t < 0.55) {
      this.gravityPhase = 'falling_backwards';
    } else if (t < 1.25) {
      this.gravityPhase = 'supine_ground';
    } else if (t < 2.85) {
      this.gravityPhase = 'getting_up';
    } else {
      this.gravityPhase = 'recovered_standing';
    }

    const fwdX = Math.sin(this.fallYaw);
    const fwdZ = Math.cos(this.fallYaw);

    let hipY = restHipY;
    let backDistM = 0;
    let bounceY = 0;
    let hipsRx = 0;
    let spineRx = 0;
    let chestRx = 0;
    let neckRx = 0;
    let headRx = 0;
    let thighRx = 0;
    let thighRz = 0.03;
    let shinRx = 0;
    let footRx = 0;
    let armRx = 0.08;
    let armRz = 0.14;
    let foreArmRx = -0.18;

    if (t < 0.55) {
      const u1 = smooth01(t / 0.55);
      const uGrav = Math.min(1, (t / 0.55) * (t / 0.55));
      hipY = lerpNum(this.fallStartHipWorld.y, 0.115 * s, uGrav);
      backDistM = 0.42 * s * u1;
      hipsRx = lerpNum(-0.12, -1.50, u1);
      spineRx = lerpNum(0.06, 0.22, u1);
      chestRx = lerpNum(0.08, 0.20, u1);
      neckRx = lerpNum(0.04, 0.36, u1);
      headRx = lerpNum(0.04, 0.18, u1);
      thighRx = lerpNum(-1.42, -0.65, u1);
      thighRz = lerpNum(0.05, 0.09, u1);
      shinRx = lerpNum(1.46, 0.85, u1);
      footRx = lerpNum(-0.04, -0.12, u1);
      armRx = lerpNum(-0.28, -0.85 + 0.60 * u1, u1);
      armRz = lerpNum(0.12, 0.42, u1);
      foreArmRx = lerpNum(-0.68, -0.55, u1);
    } else if (t < 1.25) {
      const u2 = Math.max(0, Math.min(1, (t - 0.55) / 0.70));
      bounceY = 0.04 * s * Math.exp(-6 * u2) * Math.abs(Math.sin(u2 * Math.PI * 2.5));
      hipY = 0.115 * s + bounceY;
      backDistM = 0.42 * s + 0.03 * s * smooth01(Math.min(1, u2 * 2));
      hipsRx = -1.52;
      spineRx = lerpNum(0.22, 0.12, smooth01(u2));
      chestRx = lerpNum(0.20, 0.10, smooth01(u2));
      neckRx = lerpNum(0.36, 0.28, smooth01(u2));
      headRx = lerpNum(0.18, 0.12, smooth01(u2));
      if (u2 < 0.45) {
        const k = smooth01(u2 / 0.45);
        thighRx = lerpNum(-0.65, -0.58, k);
        shinRx = lerpNum(0.85, 0.82, k);
        footRx = -0.12;
      } else {
        const k = smooth01((u2 - 0.45) / 0.55);
        thighRx = lerpNum(-0.58, -0.28, k);
        shinRx = lerpNum(0.82, 0.52, k);
        footRx = lerpNum(-0.12, -0.15, k);
      }
      thighRz = 0.09;
      armRx = lerpNum(-0.25, 0.18, smooth01(Math.min(1, u2 * 2.2)));
      armRz = lerpNum(0.42, 0.52, smooth01(u2));
      foreArmRx = lerpNum(-0.55, -0.22, smooth01(u2));
    } else if (t < 1.72) {
      // Sub-phase 3A: Sit-up crunch, hands bracing on ground beside hips & knee tuck.
      const u3a = smooth01((t - 1.25) / 0.47);
      hipY = lerpNum(0.115 * s, 0.13 * s, u3a);
      backDistM = 0.45 * s;
      hipsRx = lerpNum(-1.52, -0.35, u3a);
      spineRx = lerpNum(0.12, 0.34, u3a);
      chestRx = lerpNum(0.10, 0.26, u3a);
      neckRx = lerpNum(0.28, 0.12, u3a);
      headRx = lerpNum(0.12, 0.04, u3a);
      thighRx = lerpNum(-0.28, -1.15, u3a);
      thighRz = lerpNum(0.09, 0.08, u3a);
      shinRx = lerpNum(0.52, 1.88, u3a);
      footRx = lerpNum(-0.15, -0.52, u3a);
      armRx = lerpNum(0.18, 0.52, u3a);
      armRz = lerpNum(0.52, 0.26, u3a);
      foreArmRx = lerpNum(-0.22, -0.70, u3a);
    } else if (t < 2.20) {
      // Sub-phase 3B: Push off hands and shift CoM forward over feet into deep crouch.
      const u3b = smooth01((t - 1.72) / 0.48);
      hipY = lerpNum(0.13 * s, restHipY * 0.62, u3b);
      backDistM = lerpNum(0.45 * s, 0.16 * s, u3b);
      hipsRx = lerpNum(-0.35, 0.28, u3b);
      spineRx = lerpNum(0.34, 0.22, u3b);
      chestRx = lerpNum(0.26, 0.16, u3b);
      neckRx = lerpNum(0.12, -0.22, u3b);
      headRx = lerpNum(0.04, -0.18, u3b);
      thighRx = lerpNum(-1.15, -1.08, u3b);
      thighRz = 0.07;
      shinRx = lerpNum(1.88, 1.48, u3b);
      footRx = lerpNum(-0.52, -0.40, u3b);
      armRx = lerpNum(0.52, -0.35, u3b);
      armRz = lerpNum(0.26, 0.18, u3b);
      foreArmRx = lerpNum(-0.70, -0.82, u3b);
    } else if (t < 2.85) {
      // Sub-phase 3C: Smooth stand-up extension to upright balanced stance.
      const u3c = smooth01((t - 2.20) / 0.65);
      hipY = lerpNum(restHipY * 0.62, restHipY, u3c);
      backDistM = lerpNum(0.16 * s, 0.08 * s, u3c);
      hipsRx = lerpNum(0.28, 0.02, u3c);
      spineRx = lerpNum(0.22, 0.02, u3c);
      chestRx = lerpNum(0.16, 0.02, u3c);
      neckRx = lerpNum(-0.22, -0.02, u3c);
      headRx = lerpNum(-0.18, -0.02, u3c);
      thighRx = lerpNum(-1.08, -0.04, u3c);
      thighRz = lerpNum(0.07, 0.03, u3c);
      shinRx = lerpNum(1.48, 0.06, u3c);
      footRx = lerpNum(-0.40, -0.02, u3c);
      armRx = lerpNum(-0.35, 0.08, u3c);
      armRz = lerpNum(0.18, 0.14, u3c);
      foreArmRx = lerpNum(-0.82, -0.22, u3c);
    } else {
      // Phase 4: Hold upright recovered stance while unsupported-sit clip stays active.
      const sway = Math.sin((t - 2.85) * 1.8) * 0.012;
      hipY = restHipY;
      backDistM = 0.08 * s;
      hipsRx = 0.02;
      spineRx = 0.02 + sway;
      chestRx = 0.02 + sway * 0.6;
      neckRx = -0.02;
      headRx = -0.02;
      thighRx = -0.04;
      thighRz = 0.03;
      shinRx = 0.06;
      footRx = -0.02;
      armRx = 0.08;
      armRz = 0.14;
      foreArmRx = -0.22;
    }

    const targetHipWorldX = this.fallStartHipWorld.x - fwdX * backDistM;
    const targetHipWorldZ = this.fallStartHipWorld.z - fwdZ * backDistM;
    _vTargetWorld.set(targetHipWorldX, hipY, targetHipWorldZ);
    if (hipsBone.parent) {
      hipsBone.parent.worldToLocal(_vTargetWorld);
    }
    hipsBone.position.copy(_vTargetWorld);

    _qFallYaw.setFromAxisAngle(_vYAxis, this.fallYaw);
    _eulerFall.set(hipsRx, 0, 0, 'XYZ');
    _qFallTarget.setFromEuler(_eulerFall);
    _qBodyWorld.multiplyQuaternions(_qFallYaw, _qFallTarget);
    if (hipsBone.parent) {
      hipsBone.parent.getWorldQuaternion(_qLimbParent);
      _qBodyWorld.premultiply(_qLimbParent.invert()).normalize();
    }
    const blendIn = smooth01(t / 0.12);
    const startHipsQ = this.fallStartQuats.get('hips');
    if (t < 0.12 && startHipsQ) {
      hipsBone.quaternion.slerpQuaternions(startHipsQ, _qBodyWorld, blendIn).normalize();
    } else {
      hipsBone.quaternion.copy(_qBodyWorld);
    }

    const jointTargets: ReadonlyArray<readonly [string, number, number]> = [
      ['spine', spineRx, 0],
      ['chest', chestRx, 0],
      ['neck', neckRx, 0],
      ['head', headRx, 0],
      ['thigh.L', thighRx, thighRz],
      ['thigh.R', thighRx, -thighRz],
      ['shin.L', shinRx, 0],
      ['shin.R', shinRx, 0],
      ['foot.L', footRx, 0],
      ['foot.R', footRx, 0],
      ['upperArm.L', armRx, armRz],
      ['upperArm.R', armRx, -armRz],
      ['foreArm.L', foreArmRx, 0],
      ['foreArm.R', foreArmRx, 0],
    ];

    for (const [bName, rx, rz] of jointTargets) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      _eulerFall.set(rx, 0, rz, 'XYZ');
      _qFallTarget.setFromEuler(_eulerFall);
      const q0 = this.fallStartQuats.get(bName);
      if (t < 0.12 && q0) {
        b.quaternion.slerpQuaternions(q0, _qFallTarget, blendIn).normalize();
      } else {
        b.quaternion.copy(_qFallTarget);
      }
    }

    // Two-sided floor clearance pass so backs/heads/limbs never sink under y = 0 or hover supine.
    host.root.updateMatrixWorld(true);
    let minClear = Infinity;
    for (const [bName, radius] of SUPINE_FLOOR_BONE_RADII) {
      const b = host.rig.boneByName.get(bName);
      if (!b) continue;
      b.getWorldPosition(_vTmpJoint);
      minClear = Math.min(minClear, _vTmpJoint.y - radius * s);
    }
    if (Number.isFinite(minClear)) {
      let yAdjust = 0;
      if (minClear < 0) {
        yAdjust = -minClear;
      } else if (this.gravityPhase === 'supine_ground' && minClear > bounceY + 0.015 * s) {
        yAdjust = -(minClear - bounceY);
      }
      if (Math.abs(yAdjust) > 1e-5) {
        hipsBone.getWorldPosition(_vHipWorld);
        _vTargetWorld.set(_vHipWorld.x, _vHipWorld.y + yAdjust, _vHipWorld.z);
        if (hipsBone.parent) {
          hipsBone.parent.worldToLocal(_vTargetWorld);
        }
        hipsBone.position.copy(_vTargetWorld);
      }
    }

    host.root.updateMatrixWorld(true);
    hipsBone.getWorldPosition(_vHipWorld);
    this.hasGravityOverrideStamp = true;
    this.lastGravityHipY = _vHipWorld.y;
    this.lastGravityHipQuat.copy(hipsBone.quaternion);
    this.lastResolvedRootXZ = {
      x: _vHipWorld.x - (host.contract.jointMap['hips']?.worldPos[0] ?? 0),
      z: _vHipWorld.z - (host.contract.jointMap['hips']?.worldPos[2] ?? 0),
    };
    host.rig.skeleton?.update();

    const postMetrics = this.evaluateCenterOfMassAndSupport(host);
    this.centerOfMassWorld = [
      +postMetrics.comWorld.x.toFixed(3),
      +postMetrics.comWorld.y.toFixed(3),
      +postMetrics.comWorld.z.toFixed(3),
    ];
    this.comSupportMarginM = +postMetrics.comSupportMarginM.toFixed(3);
    this.isSeatSupported = postMetrics.isSeatSupported;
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
      centerOfMassWorld: [...this.centerOfMassWorld] as [number, number, number],
      comSupportMarginM: this.comSupportMarginM,
      isSeatSupported: this.isSeatSupported,
      gravityPhase: this.gravityPhase,
      gravityFallCount: this.gravityFallCount,
      gravityPhaseElapsedSec: +this.gravityPhaseElapsedSec.toFixed(3),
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
