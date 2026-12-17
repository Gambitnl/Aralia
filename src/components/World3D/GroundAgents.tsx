/**
 * @file GroundAgents.tsx
 * @description Instanced townsfolk that walk the streets in WF ground mode — the
 * render rung of the agent-sim (every layer beneath is pure + tested:
 * schedule → motion → `groundAgentScenePositions` → `crowdInstancePlan`).
 *
 * Figures are BAKED generated entities (src/systems/entities3d/three/crowdBake):
 * one representative body per ancestry group, baked once into
 * [idle, walk phase 0…N] keyframe geometries with vertex colors. Each agent is
 * an instance in the (group, phase) bucket its gait currently occupies, so a
 * street of walkers cycles through keyframes at instancing cost — no live
 * metaball fields. Replaced the unit-box figures 2026-07-11 (entity generator
 * slice 5).
 *
 * Renders NOTHING unless the ground world exposes agent inputs
 * (`townPlans`/`boundsFeet`) — inert in continent/PLAYING mode.
 *
 * Clock source priority: `window.__wfAgentClock` (capture/scrub override) → the
 * `clock` prop (live game time) → a default commute hour.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 06:30:30
 * Dependents: components/World3D/World3DScene.tsx, components/Worldforge/AgentSim3DPreview.tsx
 * Imports: 24 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SceneOrigin } from '@/systems/world3d/sceneOrigin';
import type { LoadedChunk } from '@/systems/world3d/types';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import {
  groundAgentScenePositions,
  type GroundAgentSceneNode,
} from '@/systems/worldforge/bridge/groundAgentMotion';
import type { TownRoster } from '@/systems/worldforge/roster/types';
import { worldToScene } from '@/systems/world3d/sceneOrigin';
import { WORLD3D_CONFIG } from '@/systems/world3d/config';
import { registerAllParts } from '@/systems/entities3d/parts';
import { CROWD_WALK_PHASES } from '@/systems/entities3d/three/crowdBake';
import {
  CROWD_ACTIVITIES,
  stepCrowdActivityBake,
  crowdArchetypeForGroup,
  peekCrowdActivityFrames,
  peekCrowdArchetype,
} from '@/systems/entities3d/recipeFromOccupant';
import { toonGradient, ENTITY_RENDER_MODE } from '@/systems/entities3d/three/toon';
import { crowdInstancePlan, crowdWalkPhaseAtDistance, CROWD_GROUPS, type HeadingMemory } from './crowdInstancePlan';
import { createCrowdRenderClock, stepCrowdRenderClock } from './crowdRenderClock';
import {
  collectResidentHandoffIndex,
  residentAncestryIndex,
  residentIdentityKey,
  residentRenderKey,
  residentRenderOwnerAtClock,
  type ResidentHandoffRecord,
} from './InteriorOccupants';
import { streetOwnedAgentNodes } from './streetOwnedAgents';
import { ActorPersonalSpaceContext, ResidentPoseContext } from './ActorPersonalSpaceContext';
import { GroundFurnishingContext } from './GroundFurnishingContext';
import { residentRosterIndex } from './InteriorOccupants';
import { stepCrowdGroundMotion, type CrowdGroundBody } from './crowdGroundMotion';
import type { GroundWalkSurfaces } from './groundBuildingMotion';
import { clipActorStep, canActorTurn, type ActorBody } from './actorPersonalSpace';
import {residentStreetTarget} from './residentStreetProgress';
import {groundWalkHeight,canGroundBodyChangePose} from './groundBuildingMotion';
import {appendDebugLog} from '@/utils/debugLog';
import {beginWorld3DWork,endWorld3DWork} from '@/devtools/perf/world3dLivePerf';
import {placeNewResidentStreetBody} from './residentStreetPlacement';
import {advanceResidentStreetMotion,cancelResidentStreetMotion,type ResidentStreetMotionState} from './residentStreetMotion';

registerAllParts();

/** Instance cap per (group, phase) bucket. Raised from 128 (NPC life,
 * 2026-11-02): with only outdoor people drawn, a busy midday market can
 * hold more than 128 idle people of one ancestry. */
const MAX_PER_BUCKET = 256;
/** Recompute cadence (s of game time at the normal rate): tuned to 3.0 s for
 * 60 FPS so full-town street-position brackets don't spike per-frame CPU. */
const RECOMPUTE_INTERVAL_S = 3.0;
/** Crowd level of detail: cap nearby outdoor figures to 24 for 60 FPS budget. */
const MAX_DRAWN = 24;
/** Figures farther than this from the camera (m) are not drawn or simulated in the crowd loop. */
const MAX_DRAW_DISTANCE_M = 65;

/** Still crowds with activity poses redraw this often (s) for their frames. */
const ACTIVITY_REDRAW_S = 0.12;
/** The base CC0 clip pack: Idle_Talking and Idle_FoldArms for the crowd. */
const CROWD_CLIP_PACK = 'anim/humanoid/human-base-animations.glb';

/** One full crowd pass: outdoor street-owned people at one drawing clock. */
interface CrowdPass {
  clock: number;
  nodes: Map<string, GroundAgentSceneNode>;
}
/** Default clock when nothing else supplies one (a lively morning commute). */
const DEFAULT_CLOCK = 7.5;
const NO_OPEN_DOORS:ReadonlySet<string>=new Set();
/** Shorter steps keep the same anatomy, equipment and scale. */
const SHORT_WALK_SPEED_MPS=.6;
// Reuse scratch transforms across crowd frames to avoid per-frame allocations.
const _crowdMatrix = new THREE.Matrix4();
const _crowdPosition = new THREE.Vector3();
const _crowdQuat = new THREE.Quaternion();
const _crowdScale = new THREE.Vector3();
const _crowdUp = new THREE.Vector3(0, 1, 0);

interface GroundAgentsProps {
  ground?: GroundWorld | null;
  /** Loaded interior packets that can currently own joined resident bodies. */
  loaded: LoadedChunk[];
  /** Fractional hour (live game clock). Overridden by window.__wfAgentClock. */
  clock?: number;
  sceneOrigin: SceneOrigin;
  /** Visual size multiplier for figures (preview exaggeration). Default 1. */
  figureScale?: number;
  /** The scene is covered; defer only visual geometry baking. */
  suspendBakes?: boolean;
  /** Same ten-body allocation as the interior layer; never a second person. */
  bodyOwners?: React.MutableRefObject<ReadonlySet<string>>;
  walkingSurfaces?: GroundWalkSurfaces;
  /** Pause crowd updates when dialogues/modals or overlays obscure the world. */
  paused?: boolean;
}

const GroundAgents: React.FC<GroundAgentsProps> = ({ ground, loaded, clock, sceneOrigin, figureScale = 1, suspendBakes = false, bodyOwners, walkingSurfaces, paused = false }) => {
  const residentPoses=React.useContext(ResidentPoseContext);
  const personalSpace=React.useContext(ActorPersonalSpaceContext);
  const interaction=React.useContext(GroundFurnishingContext);
  const identities=useMemo(()=>residentRosterIndex(ground?.rosters??[]),[ground?.rosters]);
  const members=useMemo(()=>{
    const index=new Map<string,{burgId:number;memberId:string}>();
    for(const roster of ground?.rosters??[])for(const person of roster.occupants){
      const key=identities.get(residentRenderKey(roster.burgId,person.id));
      if(key&&person.householdMemberId)index.set(key,{burgId:roster.burgId,memberId:person.householdMemberId});
    }
    return index;
  },[ground?.rosters,identities]);
  const ownedBodies=useRef(new Map<string,ActorBody>());
  const streetRoutes=useMemo(()=>new Map<string,ResidentStreetMotionState>(),[ground,residentPoses]);
  // This is transient animation progress for the existing physical person.
  // Blocked frames, clock jumps and camera distance cannot add walking distance.
  // Detailed/crowd handoffs remain a separate qualification gate.
  const gaitDistances=useMemo(()=>new Map<string,{distanceM:number;group:string;scale:number;speedMps:number}>(),[ground,residentPoses]);
  const shortGaits=useMemo(()=>new Map<string,{corner:string}>(),[ground,residentPoses]);
  // Retain the actual mesh, not its larger collision reservation. A stride
  // change must be admitted from the body that was really selected last frame.
  const physicalMeshes=useMemo(()=>new Map<string,{geometry:THREE.BufferGeometry;scale:number;group:string}>(),[ground,residentPoses]);
  const planningBudget=interaction?.residentLife?.planningBudget;
  useEffect(()=>()=>{for(const [identity,route]of streetRoutes)cancelResidentStreetMotion('resident:'+identity,route,planningBudget);},[streetRoutes,planningBudget]);
  // A timetable cannot tell why a visible commuter stopped. Keep one bounded
  // stall timer per drawn resident, and report the actual crowd envelope and
  // effective leaves through the existing Dev Menu log. This grants no motion.
  const routineStalls=useMemo(()=>new Map<string,{stamp:string;seconds:number;reported:boolean;last:ActorBody}>(),[ground,residentPoses]);
  const placementRefusals=useMemo(()=>new Map<string,string>(),[ground,residentPoses]);
  const placementRetryAt=useMemo(()=>new Map<string,number>(),[ground,residentPoses]);
  // Street-owned bodies remain physical even outside the camera's draw range.
  // Only an actual representation handoff or unmount releases their entries;
  // pose receipts remain in the scene's separate ledger after that handoff.
  useEffect(()=>()=>{for(const [key,body]of ownedBodies.current)if(personalSpace?.get(key)===body)personalSpace.delete(key);
    ownedBodies.current.clear();},[personalSpace,ground]);
  const timeRef = useRef(0);
  const cachedGroupBounds = useRef(new Map<string, THREE.Box3>());
  const lastRoutineReportAt=useRef(-Infinity);
  // NPC life (2026-11-02): the crowd draws from a smoothed clock (see
  // crowdRenderClock.ts) and glides walkers between two passes, so a walker no
  // longer hops 1.2 m once a game second.
  const renderClock = useRef(createCrowdRenderClock());
  const passWindow = useRef<{ a: CrowdPass; b: CrowdPass } | null>(null);
  const rewrite = useRef(true);
  const lastCam = useRef({ x: Infinity, z: Infinity });
  const sinceActivity = useRef(0);
  const headings = useRef<HeadingMemory>(new Map());
  const lastOwnershipHour = useRef<number | null>(null);
  const hasAgents = !!(ground && ground.townPlans && ground.townPlans.length);
  const lastBodyOwners = useRef<ReadonlySet<string> | undefined>(undefined);
  const handoffs = useMemo(
    () => collectResidentHandoffIndex(loaded),
    [loaded],
  );
  const ancestries = useMemo(() => residentAncestryIndex(ground?.rosters ?? [], handoffs), [ground?.rosters, handoffs]);
  const groups = useMemo(() => [...new Set([...CROWD_GROUPS, ...ancestries.values()])].sort(), [ancestries]);

  // One material + the per-group baked keyframes (bakes once per session,
  // cached module-side). ~12 groups × 7 keyframes of ~small geometry.
  const material = useMemo(
    () =>
      new THREE.MeshToonMaterial({
        vertexColors: true,
        gradientMap: toonGradient(),
        wireframe: ENTITY_RENDER_MODE === 'wireframe',
      }),
    [],
  );
  // GG-574 (2026-11-02): the first bake of all groups took about 1.9 s in one
  // useMemo during render (12+ groups x 9 poses). The groups now bake one per
  // macrotask, most common first, and each finished group joins the crowd.
  // A group that is not baked yet has no bucket, so its agents are not drawn
  // for that short time; the frame loop already skips a missing bucket.
  const [bakedCount, setBakedCount] = React.useState(0);
  useEffect(() => {
    if (!hasAgents || suspendBakes) return;
    const order = [...CROWD_GROUPS.filter((g) => groups.includes(g)), ...groups.filter((g) => !CROWD_GROUPS.includes(g))];
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      if (cancelled) return;
      const next = order.find((g) => !peekCrowdArchetype(g));
      if (!next) {
        // One real short-gait bake per task, after ordinary groups are ready.
        const short=order.find(g=>!peekCrowdArchetype(g,SHORT_WALK_SPEED_MPS));
        if(!short)return;
        crowdArchetypeForGroup(short,SHORT_WALK_SPEED_MPS);
      }else crowdArchetypeForGroup(next);
      setBakedCount((n) => n + 1);
      timer = setTimeout(step, 32);
    };
    timer = setTimeout(step, 32);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [hasAgents, groups, suspendBakes]);
  // NPC life (2026-11-02): activity frames (talk, listen) come from the entity
  // generator's clip pack. The pack loads once; each group then bakes its
  // activity frames in its own macrotask, after all idle/walk groups are ready.
  // Until a group has them, its people at errand places stand in the idle pose.
  const [clips, setClips] = React.useState<Map<string, THREE.AnimationClip> | null>(null);
  useEffect(() => {
    if (!hasAgents) return;
    let live = true;
    import('@/systems/entities3d/anim/clipStore')
      .then((m) => m.loadHumanoidClips(`${import.meta.env.BASE_URL}${CROWD_CLIP_PACK}`))
      .then((loaded) => { if (live) setClips(loaded); })
      .catch((error) => {
        // Loud, not silent: the crowd keeps its idle pose at errand places.
        console.error('[GroundAgents] crowd clip pack failed to load; no talk/listen poses', error);
      });
    return () => { live = false; };
  }, [hasAgents]);
  const [activityCount, setActivityCount] = React.useState(0);
  useEffect(() => {
    if (!hasAgents || !clips || suspendBakes) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      if (cancelled) return;
      // Wait for the idle/walk bake of every group first.
      if (groups.some((g) => !peekCrowdArchetype(g))) { timer = setTimeout(step, 50); return; }
      const next = groups.find((g) => !peekCrowdActivityFrames(g));
      if (!next) return;
      // One frame per macrotask (stepCrowdActivityBake); a finished group joins.
      if (stepCrowdActivityBake(next, clips)) setActivityCount((n) => n + 1);
      timer = setTimeout(step, 32);
    };
    timer = setTimeout(step, 32);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [hasAgents, clips, groups, suspendBakes]);
  const buckets = useMemo(() => {
    if (!hasAgents) return null;
    const map = new Map<string, THREE.InstancedMesh>();
    const add = (key: string, geometry: THREE.BufferGeometry) => {
      const mesh = new THREE.InstancedMesh(geometry, material, MAX_PER_BUCKET);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      map.set(key, mesh);
    };
    for (const group of groups) {
      const arch = peekCrowdArchetype(group);
      if (!arch) continue;
      for (let p = 0; p <= CROWD_WALK_PHASES; p++) add(`${group}:${p}`, arch.geometries[p]);
      const short=peekCrowdArchetype(group,SHORT_WALK_SPEED_MPS);
      if(short)for(let p=0;p<=CROWD_WALK_PHASES;p++)add(group+':short:'+p,short.geometries[p]);
      const activities = peekCrowdActivityFrames(group);
      for (const a of activities ? CROWD_ACTIVITIES : []) {
        activities!.get(a.name)!.forEach((g, f) => add(`${group}:${a.name}${f}`, g));
      }
    }
    return map;
  }, [hasAgents, material, groups, bakedCount, activityCount]);
  // Source ancestries can change as chunks stream. Release only the retired
  // instance buffers; their cached shared geometry/material stay owned upstream.
  useEffect(() => () => buckets?.forEach(mesh => mesh.dispose()), [buckets]);
  // New buckets start with no instances. Write them on the next frame, so a
  // group that joins (GG-574) does not blank the crowd for one write interval.
  useEffect(() => { rewrite.current = true; }, [buckets]);
  // New interior packets change who the street owns: start a fresh window.
  useEffect(() => { passWindow.current = null; }, [handoffs, ground]);

  // Throttle the expensive crowd street-route & bounding-box pass to 4 Hz (preserving accumulated delta).
  const crowdStepAccumRef = useRef(0);
  const crowdInitializedRef = useRef(false);
  const CROWD_STEP_INTERVAL_S = 0.25;

  useFrame((state, rawDelta) => {
    if (paused || !hasAgents || !buckets) return;
    crowdStepAccumRef.current += rawDelta;
    if (!rewrite.current && crowdInitializedRef.current && crowdStepAccumRef.current < CROWD_STEP_INTERVAL_S) {
      return;
    }
    const delta = crowdInitializedRef.current ? crowdStepAccumRef.current : rawDelta;
    crowdStepAccumRef.current = 0;
    crowdInitializedRef.current = true;
    const _crowdT0 = beginWorld3DWork();
    try {
    timeRef.current += delta;
    const override = (window as unknown as { __wfAgentClock?: number }).__wfAgentClock;
    const source = override ?? clock ?? DEFAULT_CLOCK;
    const c = stepCrowdRenderClock(renderClock.current, source, state.clock.elapsedTime);
    const ownershipHour = ((Math.floor(c) % 24) + 24) % 24;
    const ownershipChanged = lastOwnershipHour.current !== ownershipHour || lastBodyOwners.current !== bodyOwners?.current;
    lastOwnershipHour.current = ownershipHour;
    lastBodyOwners.current = bodyOwners?.current;
    const observation=interaction?.residentLife?.readObservation();
    const physicalStreet=(key:string)=>{
      const member=members.get(key),receipt=residentPoses?.readReceipt(key);
      if(receipt&&interaction?.residentLife&&!observation)return {kind:'refused' as const,reason:'unqualified-source-clock'};
      return ground&&observation&&member&&receipt
        ?residentStreetTarget(ground,member.burgId,member.memberId,observation,receipt.pose,receipt.streetRoute):null;
    };
    const readStreetOwnership=(key:string)=>{
      const receipt=residentPoses?.readReceipt(key);
      if(!receipt)return false;
      if(interaction?.residentLife&&!observation)return true;
      if(!receipt.streetRoute)return false;
      const street=physicalStreet(key);
      return street?.kind==='refused'||street?.kind==='target'&&!street.arrived;
    };

    // A/B ask about the same accepted receipts and observed source clock
    // before physical movement. Reuse just the ownership answer here; the
    // movement loop must read the live pose and cursor independently.
    let bracketOwnership: Map<string, boolean> | undefined;
    const stillStreet = (key: string) => {
      const cache = bracketOwnership ??= new Map();
      const known = cache.get(key);
      if (known !== undefined) return known;
      const owned = readStreetOwnership(key);
      cache.set(key, owned);
      return owned;
    };

    // Two full passes bracket the drawing clock: A at or before it, B one
    // interval (in game time) ahead. Outdoor people only (the rest are inside).
    const passAt = (at: number): CrowdPass => {
      const nodes = streetOwnedAgentNodes(
        groundAgentScenePositions(ground!, at, undefined, { outdoorsOnly: true,
          retainOccupant:(burgId,id)=>{const key=identities.get(residentRenderKey(burgId,id));return !!key&&stillStreet(key);}}),
        ground!.rosters,
        handoffs,
        at,
        bodyOwners?.current,
        stillStreet,
      );
      return { clock: at, nodes: new Map(nodes.map((n) => [n.burgId + ':' + n.occupantId, n])) };
    };
    const stepH = (RECOMPUTE_INTERVAL_S * Math.max(renderClock.current.rate, 1e-3)) / 3600;
    let w = passWindow.current;
    if (!w || ownershipChanged || c < w.a.clock || c > w.b.clock + stepH) {
      const a = passAt(c);
      w = { a, b: passAt(c + stepH) };
      rewrite.current = true;
    } else if (c >= w.b.clock) {
      w = { a: w.b, b: passAt(w.b.clock + stepH) };
      rewrite.current = true;
    }
    passWindow.current = w;
    const t = w.b.clock > w.a.clock ? Math.min(1, Math.max(0, (c - w.a.clock) / (w.b.clock - w.a.clock))) : 1;

    // Walkers glide from A to B; everyone else stands at B. A person only in
    // A has gone inside within this interval; a person only in B just left.
    const mpc = WORLD3D_CONFIG.METERS_PER_CELL;
    const camX = state.camera.position.x, camZ = state.camera.position.z;
    const drawn: Array<{ node: GroundAgentSceneNode; d: number }> = [];
    const streetResidents: GroundAgentSceneNode[] = [];
    let walkers = 0;
    for (const [key, nb] of w.b.nodes) {
      const na = w.a.nodes.get(key);
      let node = nb;
      if (na && (na.moving || nb.moving)) {
        walkers++;
        const u = 1 - t;
        node = {
          ...nb,
          moving: true,
          xM: na.xM * u + nb.xM * t,
          zM: na.zM * u + nb.zM * t,
          gridX: na.gridX * u + nb.gridX * t,
          gridY: na.gridY * u + nb.gridY * t,
          surfaceY: na.surfaceY * u + nb.surfaceY * t,
        };
      }
      // A refused nearby person does not disappear because its schedule target
      // moved beyond the drawing radius. Distance follows accepted feet.
      const identity=identities.get(residentRenderKey(node.burgId,node.occupantId));
      const retained=identity?residentPoses?.read(identity):undefined;
      const sp = worldToScene(retained?.xM??node.gridX * mpc, retained?.zM??node.gridY * mpc, sceneOrigin);
      const d = Math.hypot(sp.x - camX, sp.z - camZ);
      streetResidents.push(node);
      if (d <= MAX_DRAW_DISTANCE_M) drawn.push({ node, d });
    }
    // Still crowds need no rewrite until the window moves; walkers do, and so
    // does a camera that moved far enough to change the nearest set. People
    // at errand places step through their talk frames a few times a second.
    const camMoved = Math.hypot(camX - lastCam.current.x, camZ - lastCam.current.z) > 8;
    sinceActivity.current += delta;
    const activityDue = activityCount > 0 && sinceActivity.current >= ACTIVITY_REDRAW_S;
    if (!residentPoses && !rewrite.current && walkers === 0 && !camMoved && !activityDue) return;
    rewrite.current = false;
    sinceActivity.current = 0;
    lastCam.current = { x: camX, z: camZ };
    drawn.sort((x, y) => x.d - y.d);
    if (drawn.length > MAX_DRAWN) drawn.length = MAX_DRAWN;
    const drawnDistances=new Map(drawn.map(({node,d})=>[residentRenderKey(node.burgId,node.occupantId),d]));
    // Simulate and draw only the nearest capped crowd set (<= MAX_DRAWN within MAX_DRAW_DISTANCE_M)
    // so town-wide rosters don't burn ~78 ms/frame on off-camera street routing and bounds checks.
    const plan = crowdInstancePlan(drawn.map((x) => x.node), timeRef.current, headings.current, ancestries);

    const counts = new Map<string, number>();
    const dirtyBuckets = new Set<string>();
    const nextBodies=new Map<string,ActorBody>();
    const planningOwners=new Set<string>();
    const renderCandidates:Array<{node:GroundAgentSceneNode;key:string;mesh:THREE.InstancedMesh;yaw:number;k:number;
      identity:string|undefined;occupiedBody:ActorBody|undefined;streetSample:ReturnType<typeof physicalStreet>;
      inst:(typeof plan)[number];distance:number}>=[];
    for (const inst of plan) {
      const activityKey = inst.activity ? inst.group + ':' + inst.activity + inst.activityFrame : undefined;
      let key = activityKey && buckets.has(activityKey) ? activityKey : inst.group + ':' + inst.phaseIdx;
      let mesh = buckets.get(key);
      if (!mesh) continue;
      let node=inst.node,yaw=inst.yaw;
      let occupiedBody:ActorBody|undefined;
      let streetSample:ReturnType<typeof physicalStreet>=null;
      const k = inst.scale * figureScale;
      if(!Number.isFinite(k)||k<=0)continue;
      const identity=identities.get(residentRenderKey(node.burgId,node.occupantId));
      if(residentPoses&&ground&&identity){
        if(interaction?.residentLife&&!observation&&!residentPoses.read(identity))continue;
        // A blocked NEW doorstep retries at the existing crowd sample cadence,
        // rather than running a bounded stance search every drawing frame.
        if(!residentPoses.read(identity)&&(placementRetryAt.get(identity)??-Infinity)>timeRef.current)continue;
        // Use the visible baked figure's entire gait envelope, including its
        // ancestry, held parts and actual per-instance scale. No proxy radius
        // or guessed mouth height can grant a submerged crossing.
        // Cache the merged baked bounds per (group, short, activityCount) so each
        // crowd resident reuses one Box3 instead of looping through 9+ geometries every frame.
        const getGroupBounds = (groupName: string, shortMode: boolean): THREE.Box3 | null => {
          const cacheKey = `${groupName}|${shortMode ? 1 : 0}|${shortMode ? 0 : activityCount}`;
          const existing = cachedGroupBounds.current.get(cacheKey);
          if (existing) return existing.isEmpty() ? null : existing;
          const targetArch = shortMode ? peekCrowdArchetype(groupName, SHORT_WALK_SPEED_MPS) : peekCrowdArchetype(groupName);
          if (!targetArch) return null;
          const computed = new THREE.Box3();
          for (const geometry of targetArch.geometries ?? []) {
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            if (geometry.boundingBox) computed.union(geometry.boundingBox);
          }
          if (!shortMode) {
            for (const frames of peekCrowdActivityFrames(groupName)?.values() ?? []) {
              for (const geometry of frames) {
                if (!geometry.boundingBox) geometry.computeBoundingBox();
                if (geometry.boundingBox) computed.union(geometry.boundingBox);
              }
            }
          }
          cachedGroupBounds.current.set(cacheKey, computed);
          return computed.isEmpty() ? null : computed;
        };
        let arch=peekCrowdArchetype(inst.group);
        if(!arch||!Number.isFinite(arch.walkSpeedMps)||arch.walkSpeedMps<=0||!Number.isFinite(arch.cycleHz)||arch.cycleHz<=0)continue;
        let bounds=getGroupBounds(inst.group,false);
        if(!bounds)continue;
        let speedMps=arch.walkSpeedMps*k;
        let footprint={minXM:bounds.min.x*k,maxXM:bounds.max.x*k,minZM:bounds.min.z*k,maxZM:bounds.max.z*k,yawRad:inst.yaw};
        let body:CrowdGroundBody={standingHeightM:bounds.max.y*k,
          radiusM:Math.hypot(Math.max(Math.abs(footprint.minXM),Math.abs(footprint.maxXM)),Math.max(Math.abs(footprint.minZM),Math.abs(footprint.maxZM))),footprint};
        const bodyKey='resident:'+identity;
        let budget=speedMps*Math.min(.1,Math.max(0,delta));
        let accepted=residentPoses.read(identity);
        if(!accepted){
          const member=members.get(identity);
          const placement=observation&&!member?{kind:'refused' as const,reason:'unresolved-household-identity'}
            :placeNewResidentStreetBody(ground,{xM:node.xM,zM:node.zM,yM:node.surfaceY,yawRad:inst.yaw},body,
              observation&&member?{...member,observation}:undefined,interaction?.doors?.read().openDoors,walkingSurfaces,
              personalSpace?{key:bodyKey,space:personalSpace}:undefined);
          if(placement.kind==='refused'){
            placementRetryAt.set(identity,timeRef.current+RECOMPUTE_INTERVAL_S);
            const stamp=(observation?.sourceIdentity??'preview')+':'+placement.reason;
            if(placementRefusals.get(identity)!==stamp){
              placementRefusals.set(identity,stamp);
              appendDebugLog('resident-route','A new street resident needs a valid initial stance before appearing.',{
                residentKey:identity,controller:'crowd',reason:placement.reason,sourceIdentity:observation?.sourceIdentity,
                scheduledPoint:{xM:node.xM,yM:node.surfaceY,zM:node.zM},body});
            }
            continue;
          }
          // Only a first placement uses the source origin. An existing wet,
          // blocked or offscreen person always retains their accepted feet.
          residentPoses.accept(identity,placement.pose,placement.streetRoute?{streetRoute:placement.streetRoute}:undefined);
          accepted=residentPoses.read(identity);
          if(!accepted)continue;
          placementRefusals.delete(identity);
          placementRetryAt.delete(identity);
        }
        const street=interaction?.residentLife&&!observation?physicalStreet(identity)
          :observation&&(node.outdoors||residentPoses.readReceipt(identity)?.streetRoute)?physicalStreet(identity):null;
        streetSample=street;
        const corner=street?.kind==='target'?street.cursor.sourceKey+':'+street.cursor.nextWaypointIndex:'';
        const previousShort=shortGaits.get(identity),oldMesh=physicalMeshes.get(identity);
        let useShort=!!previousShort;
        const wantsShort=!!(previousShort?.corner===corner||residentPoses.readReceipt(identity)?.blocked);
        const candidate=peekCrowdArchetype(inst.group,wantsShort?SHORT_WALK_SPEED_MPS:undefined);
        const measured=(box:THREE.Box3):ActorBody=>{
          const f={minXM:box.min.x*k,maxXM:box.max.x*k,minZM:box.min.z*k,maxZM:box.max.z*k,yawRad:accepted.yawRad};
          return {...accepted,heightM:box.max.y*k,radiusM:Math.hypot(Math.max(Math.abs(f.minXM),Math.abs(f.maxXM)),Math.max(Math.abs(f.minZM),Math.abs(f.maxZM))),footprint:f};
        };
        // Trying a smaller gait grants neither new feet nor a new route. The
        // entire real gait must fit from the actual prior pose before lending
        // a narrower body to the existing route/water/contact owners.
        if(candidate&&wantsShort!==useShort&&oldMesh?.group===inst.group&&oldMesh.scale===k){
          const candidateBounds=wantsShort?getGroupBounds(inst.group,true):bounds;
          if(!oldMesh.geometry.boundingBox)oldMesh.geometry.computeBoundingBox();
          if(candidateBounds&&!candidateBounds.isEmpty()&&oldMesh.geometry.boundingBox&&canGroundBodyChangePose(ground,accepted,
            measured(oldMesh.geometry.boundingBox),measured(candidateBounds),interaction?.doors?.read().openDoors,walkingSurfaces,personalSpace??undefined,bodyKey)){
            useShort=wantsShort;
            if(useShort)shortGaits.set(identity,{corner});else shortGaits.delete(identity);
          }
        }
        if(useShort){
          const short=peekCrowdArchetype(inst.group,SHORT_WALK_SPEED_MPS);
          const shortBounds=getGroupBounds(inst.group,true);
          if(!short||!shortBounds)continue;
          arch=short;bounds=shortBounds;
          const narrow=measured(bounds);footprint=narrow.footprint!;
          body={standingHeightM:narrow.heightM,radiusM:narrow.radiusM,footprint};
          speedMps=arch.walkSpeedMps*k;budget=speedMps*Math.min(.1,Math.max(0,delta));
          // Talk/listen clips belong to the ordinary envelope. Keep a genuine
          // idle pose until growing back into that envelope is admitted.
          key=inst.group+':short:0';mesh=buckets.get(key);if(!mesh)continue;
        }
        const gaitPrefix=inst.group+(useShort?':short:':':');
        // Completion is an accepted physical receipt, not permission to chase
        // an older clock-interpolated drawing sample. Hold these feet until the
        // source supplies a genuinely new leg or the interior owner takes over.
        const streetHeld=street?.kind==='refused'||street?.kind==='target';
        const target=street?.kind==='target'&&street.departed&&!street.arrived?street.target:accepted;
        const requested=streetHeld?{...node,xM:target.xM,zM:target.zM,surfaceY:groundWalkHeight(ground,target)}:node;
        const readAccess=interaction?.residentLife?.readStreetAccess,member=members.get(identity);
        let reached;
        if(readAccess&&street?.kind==='target'&&street.departed&&!street.arrived){
          // The camera/model budget never grants a shortcut. Both models lend
          // one existing planning allowance and retain this exact source corner.
          if(planningBudget&&personalSpace&&member){
            planningOwners.add(identity);
            let route=streetRoutes.get(identity);if(!route){route={route:{}};streetRoutes.set(identity,route);}
            reached=advanceResidentStreetMotion(accepted,street,delta,{ground,burgId:member.burgId,key:bodyKey,body,bodies:personalSpace,speedMps,
              access:readAccess(member.burgId,member.memberId),doors:interaction?.doors?.read().openDoors??NO_OPEN_DOORS,surfaces:walkingSurfaces,
              planningFrame:{id:state.clock.elapsedTime,budget:planningBudget}},route);
          }else reached={...stepCrowdGroundMotion(ground,accepted,accepted,0,body,interaction?.doors?.read().openDoors,walkingSurfaces),blocked:true};
        }else reached=stepCrowdGroundMotion(ground,accepted,requested,budget,body,interaction?.doors?.read().openDoors,walkingSurfaces);
        // Both representations use the same collision identity. A turn or
        // step denied by another person cannot be accepted by drawing alone.
        if(personalSpace){
          if(!canActorTurn(accepted,bodyKey,{...accepted,radiusM:body.radiusM,heightM:body.standingHeightM,
            footprint:{...footprint,yawRad:accepted.yawRad}},reached.yawRad,personalSpace)){
            reached={...accepted,blocked:true,onStairs:false,spentMovementM:0,water:reached.water,turnBlocked:true};
          }
          const collision=clipActorStep(accepted,reached,bodyKey,{...accepted,radiusM:body.radiusM,heightM:body.standingHeightM,
            footprint:{...footprint,yawRad:reached.yawRad}},personalSpace);
          if(collision.blocked){reached={...accepted,blocked:true,onStairs:false,spentMovementM:0,water:reached.water,turnBlocked:reached.turnBlocked};
            const route=streetRoutes.get(identity);if(route)cancelResidentStreetMotion(bodyKey,route,planningBudget);}
        }
        const travelled=Math.hypot(reached.xM-accepted.xM,reached.zM-accepted.zM);
        const previousGait=gaitDistances.get(identity);
        const distanceM=(previousGait?.group===inst.group&&previousGait.scale===k&&previousGait.speedMps===speedMps?previousGait.distanceM:0)+travelled;
        gaitDistances.set(identity,{distanceM,group:inst.group,scale:k,speedMps});
        if(travelled>1e-5){
          // Select the matching baked phase after physical admission. Preserve
          // individual phase staggering without borrowing schedule-time travel.
          key=gaitPrefix+crowdWalkPhaseAtDistance(distanceM,speedMps,arch.cycleHz,node.occupantId*.371);
          mesh=buckets.get(key);if(!mesh)continue;
        }
        if(travelled<=1e-5&&(!activityKey||useShort)){key=gaitPrefix+'0';mesh=buckets.get(key);if(!mesh)continue;}
        physicalMeshes.set(identity,{geometry:mesh.geometry,scale:k,group:inst.group});
        residentPoses.accept(identity,reached,street?.kind==='target'?{streetRoute:street.cursor,blocked:reached.blocked,turnBlocked:reached.turnBlocked??false}
          :street?.kind==='refused'?{blocked:true}:undefined);
        yaw=reached.yawRad;
        node={...node,xM:reached.xM,zM:reached.zM,gridX:reached.xM/mpc,gridY:reached.zM/mpc,surfaceY:reached.yM,
          moving:Math.hypot(reached.xM-accepted.xM,reached.zM-accepted.zM)>1e-5};
        occupiedBody={xM:reached.xM,yM:reached.yM,zM:reached.zM,radiusM:body.radiusM,heightM:body.standingHeightM,
          footprint:{...footprint,yawRad:yaw}};
      }
      if(occupiedBody&&identity){
        const bodyKey='resident:'+identity;
        personalSpace?.set(bodyKey,occupiedBody);nextBodies.set(bodyKey,occupiedBody);
      }
      // Offscreen residents keep their real collision entry, but take no draw
      // slot and produce no diagnostic claiming a visible stall or attendance.
      const distance=drawnDistances.get(residentRenderKey(node.burgId,node.occupantId));
      if(distance===undefined)continue;
      if(!residentPoses&&!node.moving&&inst.node.moving){key=inst.group+':0';mesh=buckets.get(key);if(!mesh)continue;}
      renderCandidates.push({node,key,mesh,yaw,k,identity,occupiedBody,streetSample,inst,distance});
    }
    // Physical updates keep stable source order. Drawing still gives the nearest
    // accepted residents priority within each ancestry/pose bucket, so a full
    // distant bucket cannot hide a neighbor standing in front of the player.
    for(const [identity,route]of streetRoutes)if(!planningOwners.has(identity)){
      cancelResidentStreetMotion('resident:'+identity,route,planningBudget);streetRoutes.delete(identity);
    }
    renderCandidates.sort((a,b)=>a.distance-b.distance);
    for(const {node,key,mesh,yaw,k,identity,occupiedBody,streetSample,inst}of renderCandidates){
      const i = counts.get(key) ?? 0;
      if (i >= MAX_PER_BUCKET) continue;
      if(occupiedBody&&identity){
        // Reuse this frame's movement request; diagnostics do not resample schedules.
        const route=streetSample;
        if(observation&&route?.kind==='target'&&route.departed&&!route.arrived){
          const stamp=observation.sourceIdentity+':'+Math.floor(c)+':'+route.cursor.sourceKey;
          let stall=routineStalls.get(identity);
          if(!stall||stall.stamp!==stamp){
            stall={stamp,seconds:0,reported:false,last:occupiedBody};routineStalls.set(identity,stall);
          }
          const remaining=Math.hypot(occupiedBody.xM-route.target.xM,occupiedBody.zM-route.target.zM);
          const moved=Math.hypot(occupiedBody.xM-stall.last.xM,occupiedBody.yM-stall.last.yM,occupiedBody.zM-stall.last.zM);
          // The qualified street request already excludes arrival. A person
          // stuck just32cm from a waypoint still needs a report; a half-meter
          // quiet zone used to hide Loran's genuine movement/turn refusal.
          stall.seconds=moved<.00001?stall.seconds+Math.min(.1,Math.max(0,delta)):0;
          stall.last=occupiedBody;
          // Match the detailed actor's three-second/one-per-source-hour report.
          // Emit only after a real instance secured its draw bucket; absent or
          // culled people are not diagnosed as present or working.
          // Several blocked people may qualify together. Space out this crowd
          // reporter's local diagnostic writes instead of saving them all in
          // one rendered frame; this is not a new simulation or save cadence.
          if(stall.seconds>=3&&!stall.reported&&timeRef.current-lastRoutineReportAt.current>=1){
            lastRoutineReportAt.current=timeRef.current;
            stall.reported=true;
            appendDebugLog('resident-route','A crowd resident is waiting away from their scheduled destination.',{
              residentKey:identity,controller:'crowd',sourceIdentity:observation.sourceIdentity,observedAt:observation.observedAt,
              clock:c,body:occupiedBody,archetype:inst.group,instanceScale:k,drawBucket:key,
              target:route.target,remainingM:remaining,effectiveOpenDoors:[...(interaction?.doors?.read().openDoors??[])],
              planner:structuredClone(streetRoutes.get(identity)?.route.diagnostics),
              acceptedReceipt:residentPoses?.readReceipt(identity),
              streetProgress:{nextWaypointIndex:route.cursor.nextWaypointIndex,pointCount:route.leg.route.length,
                from:route.leg.fromPlotId,to:route.leg.toPlotId,departed:route.departed,arrived:route.arrived}});
          }
        }
      }
      const sp = worldToScene(node.gridX * mpc, node.gridY * mpc, sceneOrigin);
      // baked bodies have their feet at y=0 — no half-height lift
      _crowdPosition.set(sp.x, node.surfaceY, sp.z);
      _crowdQuat.setFromAxisAngle(_crowdUp, yaw);
      _crowdScale.set(k, k, k);
      _crowdMatrix.compose(_crowdPosition, _crowdQuat, _crowdScale);
      // Skip uploading instance matrices for stationary crowd members whose
      // transform matches the previous frame.
      const matrixArray = mesh.instanceMatrix.array as Float32Array;
      const base = i * 16;
      let changed = i >= mesh.count;
      if (!changed) {
        const el = _crowdMatrix.elements;
        for (let m = 0; m < 16; m++) {
          if (Math.abs(matrixArray[base + m] - el[m]) > 1e-5) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        mesh.setMatrixAt(i, _crowdMatrix);
        dirtyBuckets.add(key);
      }
      counts.set(key, i + 1);
    }
    for(const [key,body]of ownedBodies.current)if(!nextBodies.has(key)&&personalSpace?.get(key)===body)personalSpace.delete(key);
    ownedBodies.current=nextBodies;
    for(const identity of gaitDistances.keys())if(!nextBodies.has('resident:'+identity)){
      gaitDistances.delete(identity);shortGaits.delete(identity);physicalMeshes.delete(identity);
    }
    for (const [key, mesh] of buckets) {
      const n = counts.get(key) ?? 0;
      const prevCount = mesh.count;
      if (n === 0 && prevCount === 0) continue;
      const dirty = n !== prevCount || dirtyBuckets.has(key);
      mesh.count = n;
      // An empty bucket issues no draw call; a dirty one uploads only its rows.
      mesh.visible = n > 0;
      if (dirty) {
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, n * 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
    } finally {
      endWorld3DWork('gameplay: crowd agents', _crowdT0);
    }
  });

  if (!hasAgents || !buckets) return null;
  return (
    <group name="groundAgentsCrowd" data-testid="ground-agents">
      {[...buckets.entries()].map(([key, mesh]) => (
        <primitive key={key} object={mesh} />
      ))}
    </group>
  );
};

export default GroundAgents;
