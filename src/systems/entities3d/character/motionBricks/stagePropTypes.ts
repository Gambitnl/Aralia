// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Defines every shared data type, weapon label, courtyard prop catalog entry,
//   physics state structure, and snapshot shape used across Engine #6's stage
//   props, held weapons, prop collisions, and gravity balance modules.
//
// WHY IT EXISTS:
//   Previously all of these public interfaces lived at the top of a single
//   ~4,800-line `stageProps.ts` file. Keeping the shared contracts here gives the
//   mesh builders, weapon attachments, collision math, gravity controller, and
//   UI panels one small dependency-free place to import types from without
//   creating circular imports.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Imported by: `stagePropMeshes.ts`, `heldWeapons.ts`, `propCollisionMath.ts`,
//                `characterGravityFall.ts`, `stageProps.ts`, and
//                `CharacterEngine6Studio.tsx` / `Engine6StudioInspector.tsx`.
//   Re-exported by: `stageProps.ts` and `src/systems/entities3d/character/index.ts`.
// ============================================================================

import * as THREE from 'three';
import type { AnatomicalContract } from '../anatomicalContract';
import type { MotionBricksActionName, MotionBricksPropKind } from './motionBricksClient';

// ============================================================================
// STAGE PROP & WEAPON MODE LABELS
// ============================================================================
// Options shown in Studio dropdowns for held weapons and courtyard staging.
// ============================================================================

export type StagePropMode = 'auto' | 'courtyard' | 'none';

export type HeldPropId =
  | 'auto'
  | 'none'
  | 'sword'
  | 'axe'
  | 'staff'
  | 'sword_buckler'
  | 'hammer'
  | 'bow_arrow'
  | 'arcane_focus'
  | 'potion_flask'
  | 'lute_prop'
  | 'spellbook_prop';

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
  { id: 'bow_arrow', label: 'Longbow & Arrow' },
  { id: 'arcane_focus', label: 'Arcane Wand & Rune Orb' },
  { id: 'potion_flask', label: 'Alchemist Potion Flask' },
  { id: 'lute_prop', label: "Bard's Wooden Lute" },
  { id: 'spellbook_prop', label: 'Leather-Bound Spellbook' },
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

/** Display labels, courtyard UI verbs, and default MotionBricks actions for each prop kind. */
export const PROP_META: Record<
  MotionBricksPropKind,
  { label: string; verb: string; actionName?: MotionBricksActionName }
> = {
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

// ============================================================================
// PER-PROP INTERACTIVE PHYSICS STATES
// ============================================================================
// Tracks reactive motion on clickable props (swinging dummies, chest lids,
// forge sparks, weapon rack shudders, wishing well buckets, and campfires).
// ============================================================================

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

// ============================================================================
// PROP COLLIDERS, WEAPON REACH & MANAGER TELEMETRY
// ============================================================================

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
