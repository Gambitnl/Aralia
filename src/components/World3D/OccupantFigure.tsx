// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 29/10/2026, 10:34:23
 * Dependents: components/World3D/InteriorOccupants.tsx
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// One villager figure: a generated entity (src/systems/entities3d) standing at
// its station — ancestry group, age band, and per-member seed shape the body,
// so an elf household looks elven and children are small. Replaced the clothed
// box + head box (v0) when the entity generator shipped (2026-07-11).
//
// This is the single figure renderer shared by the static roster path and the
// live InteriorOccupants layer. Villagers are commoners: no gear. They idle at
// stations unless the parent supplies a live movement ref, which turns on the
// generated walk gait while that parent changes position. Interiors can hold
// many figures across loaded chunks, so bodies rebuild their metaball fields at
// a low rate and reduced resolution (anchored parts and eyes still track every
// frame).
import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, type RootState } from '@react-three/fiber';
import { Vector3, type Group, type Mesh, type Object3D } from 'three';
import { registerAllParts } from '@/systems/entities3d/parts';
import { generateEntityBlueprint } from '@/systems/entities3d/generateEntityBlueprint';
import { recipeFromOccupant } from '@/systems/entities3d/recipeFromOccupant';
import { assembleEntity, gameGarmentOptions, type ClothEngine } from '@/systems/entities3d/three/assembleEntity';
import { useWildkinEntityHandle } from '@/components/entities3d/useWildkinEntityHandle';
import { beginWorld3DWork, endWorld3DWork } from '@/devtools/perf/world3dLivePerf';
import { measureStandingBodyEnvelope, type StandingBodyFootprint } from './standingBodyHeight';
import { isWebGpuWorldEnabled } from './webgpuWorldFlag';
import { adaptWorldEntityForWebGpu } from './worldEntityGpu';
import type { LocomotionState } from '@/systems/entities3d/three/gaits';

registerAllParts();

const _occWorldPos = new Vector3();

/** Disable shadow-map casting on non-player villagers; blobShadow + GTAO keep them grounded. */
function disableOccupantShadows(group: Object3D): void {
  group.traverse((obj) => {
    if ((obj as Mesh).isMesh) {
      obj.castShadow = false;
    }
  });
}

export interface OccupantMotionSignal {
  moving: boolean;
  admitted?: {
    x: number; z: number; distanceM: number; stepM: number; epoch: number; valid: boolean;
    source: unknown; originX: number; originZ: number;
  };
  /** Pose this procedural biped after the owner has applied the actual feet. */
  poseAfterAdmission?: (state: RootState, delta: number) => void;
}

export interface OccupantFigureProps {
  /** Stable per-member id — seeds the deterministic body. */
  occupantId: number;
  /** Age band ('child' | 'adult' | 'elder'). */
  ageBand?: string;
  /** Ancestry group name (raceGroups display name); absent on older bakes. */
  race?: string;
  /** Scene-space position of the figure's FEET (floor surface). */
  position: [number, number, number];
  /** Facing yaw about +Y, radians. */
  rotationY?: number;
  /**
   * Optional live movement signal owned by the placement layer. A ref keeps
   * the generated body's gait in sync with per-frame travel without asking
   * React to rebuild the expensive figure on every clock tick.
   */
  motionRef?: React.MutableRefObject<OccupantMotionSignal>;
  driveAfterAdmission?: boolean;
  /** Report the drawn body after posing, enlarging its envelope when needed. */
  onBodySpace?: (body: {radiusM: number; heightM: number; footprint?: StandingBodyFootprint}) => void;
  /** Optional per-figure cloth solver override (GG-694). Omitted keeps default GPU cloth. */
  clothEngine?: ClothEngine;
  /** Optional RPG activity/emote gesture overlay for bustling villagers and guards. */
  gesture?: LocomotionState['gesture'];
}

/**
 * Render one occupant. The entity's feet are at the group origin so `position`
 * places it directly on the floor (surfaceY + storey elevation).
 */
const OccupantFigure: React.FC<OccupantFigureProps> = ({
  occupantId,
  ageBand = 'adult',
  race,
  position,
  rotationY = 0,
  motionRef, driveAfterAdmission = false, onBodySpace, clothEngine, gesture,
}) => {
  const blueprint = useMemo(
    () => {
      const rawRecipe = recipeFromOccupant({ id: occupantId, ageBand, race });
      return generateEntityBlueprint(
        rawRecipe.kind === 'humanoid' ? { ...rawRecipe, isCommoner: true } : rawRecipe,
      );
    },
    [occupantId, ageBand, race],
  );
  // Residents stand or perform small station activities rather than sprinting
  // across the foreground. Keep lightweight procedural bodies until within 9 m
  // (13 m exit hysteresis) so distant/background villagers avoid 1,304-bone Wildkin updates.
  const groupRef = useRef<Group>(null);
  const [nearWildkin, setNearWildkin] = React.useState(false);
  const nearWildkinRef = useRef(false);
  const wildkinCheckAccumRef = useRef((occupantId % 5) * 0.1);
  const adaptWildkinMaterials = useMemo(() => {
    const webGpu = isWebGpuWorldEnabled();
    return (group: Group) => {
      if (webGpu) adaptWorldEntityForWebGpu(group);
      disableOccupantShadows(group);
    };
  }, []);
  const fallbackHandle = useMemo(
    () => {
      const webGpu = isWebGpuWorldEnabled();
      const assembled = assembleEntity(blueprint, {
        resolutionScale: 0.5,
        fieldUpdateHz: 3,
        ...gameGarmentOptions(blueprint, { nearLod: true, webGpu, ...(clothEngine ? { clothEngine } : {}) }),
      });
      // ADR 0009 step 2: the WebGPU world rebuilds the GLSL toon materials.
      if (webGpu) adaptWorldEntityForWebGpu(assembled.group);
      disableOccupantShadows(assembled.group);
      return assembled;
    },
    [blueprint, clothEngine],
  );
  useEffect(() => {
    fallbackHandle.retain();
    return () => fallbackHandle.release();
  }, [fallbackHandle]);

  const { handle: wildkinHandle } = useWildkinEntityHandle({
    blueprint,
    fallbackHandle,
    adaptMaterials: adaptWildkinMaterials,
    nearLod: false,
    enabled: nearWildkin,
  });
  const handle = wildkinHandle ?? fallbackHandle;
  useEffect(() => {
    disableOccupantShadows(handle.group);
  }, [handle]);
  // Stagger initial measurement and rig ticks across residents so spawns never
  // all skin or update skeletons on the exact same frame.
  const personalMeasurement=useRef({handle:null as typeof handle|null,lastGesture:undefined as LocomotionState['gesture'],radiusM:0,heightM:0,since:-((occupantId%7)*0.09),footprint:null as StandingBodyFootprint|null});
  const rigCadenceRef = useRef({
    handle: null as typeof handle | null,
    accumSec: (occupantId % 4) * 0.017,
    lastMoving: false,
    consumedDistanceM: 0,
    epoch: -1,
    lastGesture: undefined as LocomotionState['gesture'],
  });
  const loco = useRef<LocomotionState>({
    position: new Vector3(),
    heading: new Vector3(0, 0, 1),
    speed: 0,
  });
  const sampleAcceptedGait = driveAfterAdmission && handle === fallbackHandle && blueprint.gait === 'biped';
  const updateFigure = (state: RootState, delta: number) => {
    const admitted = sampleAcceptedGait ? motionRef?.current.admitted : undefined;
    const dt = Number.isFinite(delta) ? Math.max(0, delta) : 0;
    const rig = rigCadenceRef.current;
    rig.accumSec += dt;
    if (admitted && (rig.epoch !== admitted.epoch || rig.handle !== handle)) {
      // A replacement body cannot replay its predecessor's travel.
      rig.epoch = admitted.epoch;
      rig.consumedDistanceM = admitted.distanceM;
    }
    const isMoving = sampleAcceptedGait
      ? !!admitted?.valid && admitted.stepM > 1e-5
      : !!motionRef?.current.moving;
    loco.current.gesture = gesture;
    // Measure distance from the occupant's real mounted world position rather
    // than its local [0, 0, 0] prop (InteriorOccupants places the parent group).
    if (groupRef.current) {
      groupRef.current.getWorldPosition(_occWorldPos);
    } else {
      _occWorldPos.set(position[0], position[1], position[2]);
    }
    const dx = state.camera.position.x - _occWorldPos.x;
    const dy = state.camera.position.y - _occWorldPos.y;
    const dz = state.camera.position.z - _occWorldPos.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    wildkinCheckAccumRef.current += dt;
    if (wildkinCheckAccumRef.current >= 0.5) {
      wildkinCheckAccumRef.current = 0;
      if (!nearWildkinRef.current && distSq <= 9 * 9) {
        nearWildkinRef.current = true;
        setNearWildkin(true);
      } else if (nearWildkinRef.current && distSq >= 13 * 13) {
        nearWildkinRef.current = false;
        setNearWildkin(false);
      }
    }
    const targetInterval = distSq > 14 * 14 ? 1 / 12 : isMoving ? 1 / 30 : 1 / 20;
    if (
      rig.handle !== handle ||
      isMoving !== rig.lastMoving ||
      gesture !== rig.lastGesture ||
      rig.accumSec >= targetInterval
    ) {
      const stepDt = rig.handle === handle ? Math.min(0.1, rig.accumSec) : dt;
      const travelM = admitted && isMoving ? Math.max(0, admitted.distanceM - rig.consumedDistanceM) : 0;
      loco.current.residentGroundStepM = sampleAcceptedGait ? travelM : undefined;
      loco.current.speed = sampleAcceptedGait ? (rig.accumSec > 0 ? travelM / rig.accumSec : 0) : isMoving ? 1 : 0;
      if (admitted) rig.consumedDistanceM = admitted.distanceM;
      const _rigT0 = beginWorld3DWork();
      try {
        handle.update(state.clock.elapsedTime, stepDt, loco.current);
      } finally {
        endWorld3DWork('gameplay: villager rigs', _rigT0);
      }
      rig.handle = handle;
      rig.accumSec = 0;
      rig.lastMoving = isMoving;
      rig.lastGesture = gesture;
    }
    const measurement=personalMeasurement.current;
    measurement.since+=dt;
    // Stationary residents keep their primed bounds once measured; only walking
    // residents or pose/model transitions re-sample the full skin envelope.
    const boundsCadenceSec = 0.75;
    if(onBodySpace&&(measurement.handle!==handle||measurement.lastGesture!==gesture||(isMoving&&measurement.since>=boundsCadenceSec))){
      const fresh=measurement.handle!==handle;
      // Refresh the actual posed skin on the walking cadence.
      // A cached idle box must not let a detailed resident pass where its
      // walking limbs cannot. This keeps the old growing-envelope policy;
      // continuous pose admission and complete gait clearance remain separate.
      const _boundsT0 = beginWorld3DWork();
      let measured: ReturnType<typeof measureStandingBodyEnvelope>;
      try {
        measured=measureStandingBodyEnvelope(handle.group,!fresh&&measurement.footprint
          ?{radiusM:measurement.radiusM,heightM:measurement.heightM,footprint:measurement.footprint}:undefined);
      } finally {
        endWorld3DWork('gameplay: villager bounds', _boundsT0);
      }
      if(measured){
        const old=fresh?null:measurement.footprint;
        const {radiusM,heightM,footprint}=measured;
        if(fresh||!old||radiusM>measurement.radiusM+1e-4||heightM>measurement.heightM+1e-4||footprint.minXM<old.minXM||footprint.maxXM>old.maxXM||footprint.minZM<old.minZM||footprint.maxZM>old.maxZM)onBodySpace({radiusM,heightM,footprint});
        measurement.handle=handle;measurement.lastGesture=gesture;measurement.radiusM=radiusM;measurement.heightM=heightM;measurement.footprint=footprint;
      }
      measurement.since=0;
    }
  };
  useLayoutEffect(() => {
    if (!sampleAcceptedGait || !motionRef) return;
    const signal = motionRef.current;
    signal.poseAfterAdmission = updateFigure;
    return () => {
      if (signal.poseAfterAdmission === updateFigure) signal.poseAfterAdmission = undefined;
    };
  });
  useFrame((state, delta) => {
    if (!sampleAcceptedGait || !motionRef) updateFigure(state, delta);
  });

  return (
    <group ref={groupRef} position={position} rotation={[0, rotationY, 0]} userData={{ isOccupant: true }}>
      <primitive object={handle.group} />
    </group>
  );
};

export default OccupantFigure;
