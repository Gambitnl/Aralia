/**
 * @file InteriorOccupants.tsx — the live interior-occupant render layer.
 *
 * The payoff of the living-interiors slice: each household member moves through
 * their house hour by hour on the LIVE game clock, instead of freezing at the
 * hour the player entered. This mirrors the street-agent layer (GroundAgents)
 * but reads its figures from the baked per-building occupant schedule
 * (`site.occupants`) rather than a commuter roster.
 *
 * DATA vs RENDER: which member belongs at each station is baked
 * deterministically as `stationsByHour` (plan feet, blueprint frame; null = OUT
 * that hour). This component is pure render-side selection against the live
 * fractional clock — it interpolates each in-house station change and draws a
 * shared OccupantFigure with a matching walk gait. A joined nearby commuter
 * keeps that SAME figure on the street instead of changing to a crowd ancestry.
 * Nothing here re-meshes a
 * chunk or touches the streaming worker; the flattened figure list is memoized
 * on the loaded-chunk set and only lightweight group transforms update per frame.
 *
 * Generated soft bodies are deliberately a close-interior detail, not a whole-
 * town layer. In gameplay the accepted player foot anchors the bounded set:
 * orbiting to an overview cannot remove a reached keeper's physical body.
 * Camera-only previews retain their view-based selection and the same cap.
 *
 * Placement uses the SAME shared transform SiteBuilding and InteriorLights use
 * (planFeetToSiteLocal → siteLocalToScene), so a figure can never drift from the
 * shell it stands in. Arrivals and departures share the street layer's
 * game-clock handoff. Indoor walks now take measured seconds;
 * people then remain at their clear activity position instead of spending half
 * an hour converging on the same door. Nearby visible bodies also reserve their
 * real envelopes: residents take small source-supported yield steps around
 * accepted player feet, then return toward their scheduled station. This is
 * transient physical placement, not a change to identity or saved routines.
 * Opt-in private-room packets now follow supported, source-permitted routes;
 * legacy schedule interpolation below remains the shared street handoff sampler.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 06:30:30
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/World3DScene.tsx, components/World3D/libraryReadingAccess.ts, components/World3D/residentDoorUse.ts, components/World3D/streetOwnedAgents.ts
 * Imports: 28 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import { Frustum, Matrix4, Sphere, Vector3, type Group } from "three";
import type {
  BuildingOccupantRender,
  LoadedChunk,
} from "@/systems/world3d/types";
import { chunkOriginWorld } from "@/systems/world3d/coords";
import { worldToScene, type SceneOrigin } from "@/systems/world3d/sceneOrigin";
import { BTN_BASE, BTN_GHOST } from "@/styles/buttonStyles";
import {
  siteLocalToScene,
  planFeetToSiteLocal,
  type SitePlacement,
} from "./interiorPlacement";
import OccupantFigure, { type OccupantMotionSignal } from "./OccupantFigure";
import { useInteriorClockRef } from "./InteriorHourContext";
import { GroundFurnishingContext } from './GroundFurnishingContext';
import { residentWithinContactRange, type ReadResidentPick } from './groundResidentInteraction';
import type { AvatarFootfall } from './groundFurnishingInteraction';
import { createGroundMoveGesture } from './groundClickMove';
import { groundAgentScenePositions, streetGraphForTown } from '@/systems/worldforge/bridge/groundAgentMotion';
import { workplaceWaitingSpotFor } from '@/systems/worldforge/roster/townSnapshot';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { ActorPersonalSpaceContext, ResidentPoseContext } from './ActorPersonalSpaceContext';
import { actorCourtesySpace, actorSpaceOverlaps, clipActorStep, yieldActorStep, canActorTurn, type ActorPoint, type ActorFootprint, type ActorYieldRouteState } from './actorPersonalSpace';
import { resolveGroundWaterWalk } from './groundWaterMovement';
import { groundWalkHeight, isGroundBodyClear, canGroundBodyTurn, resolveGroundWalk, type GroundWalkSurfaces } from './groundBuildingMotion';
import { appendDebugLog } from '../../utils/debugLog';
import {createInteriorRouteTask,type InteriorRouteSearch} from './groundInteriorRoute';
import {marketDetourCrowdForReplan,marketIntermediateOccupied,residentMarketDetourSteps} from './residentMarketDetour';
import {advanceResidentStreetMotion,cancelResidentStreetMotion,type ResidentStreetMotionState} from './residentStreetMotion';
import {marketRouteContains,type BusinessMarketDetour} from '../../systems/economy/businessMarketVisit';
import { siteDoorKey, worldOffsetToSiteLocal } from '@/systems/worldforge/bridge/sitePartTransform';
import {cancelResidentInteriorPlanning,createResidentPlanningFrameBudget,type ResidentPlanningFrameBudget,advanceResidentInteriorRoute,heldResidentFoot,residentRouteRegion,residentRouteRadius,type ResidentInteriorRouteState} from './residentInteriorMotion';
import type { TownRoster } from '@/systems/worldforge/roster/types';
import {residentStreetTarget} from './residentStreetProgress';
import {placeNewResidentStreetBody} from './residentStreetPlacement';
import {beginWorld3DWork,cutResidentWorkPhase,endWorld3DWork,RESIDENT_PHASE_DETAILS,ResidentWorkPhase} from '@/devtools/perf/world3dLivePerf';

/**
 * Only villagers near the accepted player (or the preview camera) get a full generated body. Interior figures
 * read only through nearby doors and windows, and a whole town holds hundreds
 * of at-home members — mounting them all would cost gigabytes of geometry.
 * Re-evaluated at a slow tick with hysteresis so figures don't pop at the rim.
 */
const BODY_RADIUS_M = 18;
/** One shared closed set: a new set per frame would miss the solver's per-set cache (GG-580). */
const NO_OPEN_DOORS: ReadonlySet<string> = new Set();
const BODY_RADIUS_EXIT_M = 24;
/** A small distance preference prevents flicker without letting old neighbors hide a newly reached household. */
const BODY_RETENTION_MARGIN_M = 1;

/**
 * A dense block can put many households inside the same radius. Ten live soft
 * bodies still makes a room feel inhabited while bounding both CPU work and
 * geometry memory; farther residents remain represented by the simulation and
 * appear as the player approaches them.
 */
export const MAX_LIVE_INTERIOR_BODIES = 10;

/** The small position record needed to choose which residents get live bodies. */
export interface InteriorBodyCandidate {
  key: string;
  x: number;
  y: number;
  z: number;
  /** HOME owners receive scarce live-body slots before OUT continuity groups. */
  interiorOwned?: boolean;
  /** A real moving person stays identifiable ahead of idle/hidden neighbors. */
  moving?: boolean;
  /** Rendering priority only; not proof of sight, reach or permission. */
  inView?: boolean;
}

type BodySelectionPosition = { x: number; y: number; z: number };
const finiteBodyPosition = (position: BodySelectionPosition | null | undefined): position is BodySelectionPosition =>
  !!position && Number.isFinite(position.x) && Number.isFinite(position.y) && Number.isFinite(position.z);
const bodySelectionDistance = (position: BodySelectionPosition, anchor: BodySelectionPosition): number =>
  Math.hypot(position.x - anchor.x, position.y - anchor.y, position.z - anchor.z);
const bodySelectionRadius = (previous: ReadonlySet<string>, key: string): number =>
  previous.has(key) ? BODY_RADIUS_EXIT_M : BODY_RADIUS_M;

/**
 * Choose nearby residents with enter/exit hysteresis. Accepted player feet
 * keep ordinary contact independent of camera framing; they grant no reach,
 * attendance or arrival. Without real feet, previews retain camera selection.
 *
 * Previously every resident within a broad 42-metre sphere mounted a live
 * marching-cubes body. A town overview could therefore create 60+ animated
 * fields and collapse to one-digit FPS. This pure selector makes that budget
 * explicit and testable while keeping already-visible residents alive a little
 * farther out so they do not flicker at the boundary.
 */
export function selectInteriorBodyKeys(
  candidates: InteriorBodyCandidate[],
  camera: { x: number; y: number; z: number },
  previous: ReadonlySet<string>,
  limit = MAX_LIVE_INTERIOR_BODIES,
  acceptedPlayer?: {x:number;y:number;z:number} | null,
): ReadonlySet<string> {
  const player = finiteBodyPosition(acceptedPlayer) ? acceptedPlayer : undefined;
  const anchor = player ?? camera;
  // Keep the existing full-height radius and ten-body budget. A camera move
  // is not a player journey and cannot remove the people standing beside them.
  const eligible = candidates
    .map((candidate) => {
      const distance = bodySelectionDistance(candidate, anchor);
      const radius = bodySelectionRadius(previous, candidate.key);
      return { candidate, distance, eligible: distance < radius };
    })
    .filter((entry) => entry.eligible)
    .sort((a, b) => {
      const priority = (entry: {
        candidate: InteriorBodyCandidate;
        distance: number;
        eligible: boolean;
      }): number => {
        // Keep present people within ordinary close-contact distance ahead of
        // distant commuters. This only allocates a body; the existing room,
        // measured reach and live keeper checks still decide every interaction.
        if (player && entry.distance < 4 && entry.candidate.interiorOwned !== false) return -2;
        if (entry.candidate.moving && entry.candidate.interiorOwned !== false) return -1;
        if (entry.candidate.interiorOwned !== false) return !player && entry.candidate.inView === false ? 1 : 0;
        return 2;
      };
      // Close physical neighbors precede farther travellers. Camera-only
      // previews then favor the current view before idle neighbors behind it;
      // distance alone can hide a
      // nearby host while spending every slot on people the player cannot see.
      // Offscreen bodies remain eligible, ahead of absent placeholders.
      // Retention has a bounded margin, so approaching a different household
      // can reveal its hosts while keeping the same radius and ten-body cap.
      const retainedDistance = (entry: typeof a) => entry.distance
        - (previous.has(entry.candidate.key) ? BODY_RETENTION_MARGIN_M : 0);
      return priority(a) - priority(b) || retainedDistance(a) - retainedDistance(b)
        || a.distance - b.distance;
    })
    .slice(0, Math.max(0, limit));

  return new Set(eligible.map((entry) => entry.candidate.key));
}

type BodySelectionMotion = { position: BodySelectionPosition; moving?: boolean };
interface BodySelectionReaders<Figure, Location> {
  marketPosition(figure: Figure): BodySelectionPosition | null | undefined;
  retainedPosition(figure: Figure): BodySelectionPosition | null | undefined;
  location(figure: Figure): Location | null;
  indoorMotion(location: Location): BodySelectionMotion | null;
  streetMotion?(figure: Figure): BodySelectionMotion | null;
  inView(position: BodySelectionPosition): boolean;
}

/** Shortlist rendering detail only; frame-owned walking and admission never use this result as position evidence. */
export function selectResidentBodiesForTick<Figure extends {key: string; doorPosition: BodySelectionPosition}, Location>(
  figures: readonly Figure[],
  camera: BodySelectionPosition,
  previous: ReadonlySet<string>,
  player: BodySelectionPosition | undefined,
  readers: BodySelectionReaders<Figure, Location>,
): ReadonlySet<string> {
  const anchor = finiteBodyPosition(player) ? player : camera;
  const finiteAnchor = finiteBodyPosition(anchor);
  const candidates: InteriorBodyCandidate[] = [];
  const reserved: string[] = [];
  let streetSampled = false;

  for (const figure of figures) {
    // One snapshot serves both reservation and authoritative position. Overflow
    // merchants still compete with ordinary candidates at their market feet.
    const market = readers.marketPosition(figure);
    const reserve = !!market && reserved.length < MAX_LIVE_INTERIOR_BODIES;
    if (reserve) reserved.push(figure.key);
    const known = market ?? readers.retainedPosition(figure);
    const outside = finiteAnchor && finiteBodyPosition(known)
      && bodySelectionDistance(known, anchor) >= bodySelectionRadius(previous, figure.key);
    const needsCandidate = !reserve && !outside;
    if (!needsCandidate && (streetSampled || !readers.streetMotion)) continue;

    const location = readers.location(figure);
    let motion: BodySelectionMotion | null = null;
    if (location !== null) {
      if (needsCandidate) motion = readers.indoorMotion(location);
    } else if (readers.streetMotion && (needsCandidate || !streetSampled)) {
      // The first shared street sample on this clock updates facing history
      // for all residents. Preserve its original position in figure order.
      motion = readers.streetMotion(figure);
      streetSampled = true;
    }
    if (!needsCandidate) continue;

    const position = known ?? motion?.position ?? figure.doorPosition;
    candidates.push({ key: figure.key, ...position, interiorOwned: motion !== null,
      moving: motion?.moving, inView: readers.inView(position) });
  }

  const reservedKeys = new Set(reserved);
  const selected = selectInteriorBodyKeys(candidates.filter(({ key }) => !reservedKeys.has(key)),
    camera, previous, MAX_LIVE_INTERIOR_BODIES - reserved.length, player);
  return new Set([...reserved, ...selected]);
}

/**
 * Historical nominal storey spacing for packets without a matching source
 * floor. Current buildings use their actual slab boxes below; this fallback
 * cannot qualify physical support or a stair route.
 */
const STOREY_M = 3;

/**
 * Retain the old half-hour value as an upper bound for pathological long paths.
 * Normal room travel uses distance and walking speed below. The hourly owner
 * and exact frontage-door handoff remain shared with the street schedule.
 */
export const INTERIOR_WALK_FRACTION = 0.5;
/** Ordinary indoor walking, measured in game seconds rather than half an hour. */
export const INTERIOR_WALK_METERS_PER_SECOND = 1.2;

function interiorTravelHours(a: {x: number; y: number; z: number}, b: {x: number; y: number; z: number}): number {
  return Math.min(INTERIOR_WALK_FRACTION, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / INTERIOR_WALK_METERS_PER_SECOND / 3600);
}

// ============================================================================
// Cross-Layer Resident Identity and Ownership
// ============================================================================
// The household member key is the person; the burg prefix prevents two towns
// whose plot ids restart at zero from claiming the same render identity. These
// helpers are shared with GroundAgents so both layers make the same ownership
// decision from the same baked schedule and live clock.
// ============================================================================

/** A globally stable resident identity built from the landed household key. */
export function residentIdentityKey(
  burgId: number,
  householdMemberId: string,
): string {
  return `${burgId}:${householdMemberId}`;
}

/** The burg-scoped numeric id used to join a roster instance to its body packet. */
export function residentRenderKey(burgId: number, occupantId: number): string {
  return `${burgId}:${occupantId}`;
}

/** A numeric id alone cannot join people from different settlements or homes. */
// GG-580 (2026-11-02): the door sampler and this layer both read these three
// indexes, and both rebuilt them each time a chunk streamed in (about 110 ms
// per chunk in a town). Each index is now kept per input array. The inputs are
// immutable snapshots (a new roster list or loaded-chunk array on a change),
// and no caller writes to a returned index or figure.
const rosterIndexCache = new WeakMap<TownRoster[], ReadonlyMap<string, string>>();
export function residentRosterIndex(rosters: TownRoster[]): ReadonlyMap<string, string> {
  const cached = rosterIndexCache.get(rosters);
  if (cached) return cached;
  const index = buildResidentRosterIndex(rosters);
  rosterIndexCache.set(rosters, index);
  return index;
}
function buildResidentRosterIndex(rosters: TownRoster[]): ReadonlyMap<string, string> {
  const index = new Map<string, string>();
  for (const roster of rosters) for (const person of roster.occupants) {
    if (person.householdMemberId !== undefined) index.set(residentRenderKey(roster.burgId, person.id),
      residentIdentityKey(roster.burgId, person.householdMemberId));
  }
  return index;
}

/** Distant proxies may reduce detail, but must not reroll a known ancestry. */
export function residentAncestryIndex(rosters: TownRoster[], handoffs: ReadonlyMap<string, ResidentHandoffRecord>): ReadonlyMap<string, string> {
  const source = residentRosterIndex(rosters), out = new Map<string, string>();
  const names = new Map(rosters.flatMap(r => r.occupants.map(o => [residentRenderKey(r.burgId, o.id), o.name] as const)));
  for (const [renderKey, handoff] of handoffs) {
    if (source.get(renderKey) === handoff.stableKey && names.get(renderKey) === handoff.occupant.name)
      out.set(renderKey, handoff.occupant.race ?? 'Human');
  }
  return out;
}

/** Exactly one layer owns a joined resident at any clock value. */
export type ResidentRenderOwner = "interior" | "street";

/** Resolve ownership from the canonical integer occupancy slot. */
export function residentRenderOwnerAtClock(
  occupant: BuildingOccupantRender,
  clock: number,
): ResidentRenderOwner {
  const wrapped = ((clock % 24) + 24) % 24;
  const hour = Math.floor(wrapped);
  const interiorOwned =
    occupant.interiorOwnedByHour?.[hour] ??
    Boolean(occupant.stationsByHour[hour]);
  const arrival = occupant.interiorArrivalDelayByHour?.[hour] ?? 0;
  return interiorOwned && wrapped - hour >= arrival ? "interior" : "street";
}

/** One canonical body packet indexed for the street/interior ownership join. */
export interface ResidentHandoffRecord {
  stableKey: string;
  renderKey: string;
  occupant: BuildingOccupantRender;
  /** Every real home/work packet for this one person, not duplicate people. */
  locations?: BuildingOccupantRender[];
}

/**
 * Collect one resident identity with all of its real building destinations.
 * Home/work packets share a person; their current schedule selects the owner.
 */
const handoffIndexCache = new WeakMap<LoadedChunk[], ReadonlyMap<string, ResidentHandoffRecord>>();
export function collectResidentHandoffIndex(
  loaded: LoadedChunk[],
): ReadonlyMap<string, ResidentHandoffRecord> {
  const cached = handoffIndexCache.get(loaded);
  if (cached) return cached;
  const index = buildResidentHandoffIndex(loaded);
  handoffIndexCache.set(loaded, index);
  return index;
}
function buildResidentHandoffIndex(
  loaded: LoadedChunk[],
): ReadonlyMap<string, ResidentHandoffRecord> {
  const byRenderKey = new Map<string, ResidentHandoffRecord>();
  const byStableKey = new Map<string, ResidentHandoffRecord>();
  const orderedChunks = [...loaded].sort(
    (left, right) => left.cx - right.cx || left.cy - right.cy,
  );
  for (const chunk of orderedChunks) {
    const orderedSites = [...chunk.bundle.sites].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
    for (const site of orderedSites) {
      for (const occupant of site.occupants ?? []) {
        if (
          occupant.burgId === undefined ||
          occupant.householdMemberId === undefined
        ) {
          continue;
        }
        const stableKey = residentIdentityKey(
          occupant.burgId,
          occupant.householdMemberId,
        );
        const existing = byStableKey.get(stableKey);
        if (existing) {
          existing.locations!.push(occupant);
          continue;
        }
        const renderKey = residentRenderKey(occupant.burgId, occupant.id);
        const record = { stableKey, renderKey, occupant, locations: [occupant] };
        byStableKey.set(stableKey, record);
        byRenderKey.set(renderKey, record);
      }
    }
  }
  return byRenderKey;
}

export type ResidentStreetSampler = (residentKey: string, clock: number) => InteriorOccupantMotion | null;

/** Read the existing street simulation, without moving anyone or changing a
 * schedule. One cached snapshot serves every nearby actor at the same clock.
 * The one-second look-ahead supplies heading from the actual route, including
 * a freshly loaded traveller with no previous render frame. */
// GG-606 (2026-11-02): every chunk arrival builds new street samplers (this
// layer's and the door sampler's), and each one worked out the whole town crowd
// again for the same clock: about 3 s over one demo load. The crowd positions
// depend only on the ground and the clock, so the last few clocks are kept per
// ground and shared. No caller writes to the returned nodes.
const STREET_CLOCKS_KEPT = 4;
const streetNodesByGround = new WeakMap<GroundWorld, Map<number, ReturnType<typeof groundAgentScenePositions>>>();
function streetNodesAt(ground: GroundWorld, clock: number): ReturnType<typeof groundAgentScenePositions> {
  let byClock = streetNodesByGround.get(ground);
  if (!byClock) { byClock = new Map(); streetNodesByGround.set(ground, byClock); }
  let nodes = byClock.get(clock);
  if (!nodes) {
    nodes = groundAgentScenePositions(ground, clock);
    if (byClock.size >= STREET_CLOCKS_KEPT) byClock.delete(byClock.keys().next().value!);
    byClock.set(clock, nodes);
  }
  return nodes;
}

export function createResidentStreetSampler(
  ground: GroundWorld | null | undefined, loaded: LoadedChunk[], origin: SceneOrigin,
): ResidentStreetSampler {
  if (!ground) return () => null;
  const handoffs = collectResidentHandoffIndex(loaded), source = residentRosterIndex(ground.rosters ?? []);
  // Employment currently reaches more people than the room packets do. Keep
  // those source workers visible at a public waiting place, without claiming
  // they entered or worked indoors. The existing body/walk solver still owns
  // subsequent motion and clearance; this never moves the player's feet.
  const waiting=new Map<string,{xM:number;zM:number}>();
  if(ground.boundsFeet)for(const town of ground.townPlans??[]){
    const roster=ground.rosters?.find(r=>r.burgId===town.burgId);if(!roster)continue;
    const graph=streetGraphForTown(town);
    for(const person of roster.occupants){
      const spot=workplaceWaitingSpotFor(graph,person,roster.occupants);
      if(spot)waiting.set(residentRenderKey(roster.burgId,person.id),{
        xM:(spot.spot[0]-ground.boundsFeet.x)*FEET_TO_METERS,zM:(spot.spot[1]-ground.boundsFeet.y)*FEET_TO_METERS});
    }
  }
  let lastClock: number | undefined;
  let motions = new Map<string, InteriorOccupantMotion>();
  return (residentKey, clock) => {
    if (lastClock !== clock) {
      const previous = motions;
      motions = new Map(); lastClock = clock;
      const nodes = streetNodesAt(ground, clock);
      const ahead = nodes.some(n => n.moving) ? new Map(streetNodesAt(ground, clock + 1 / 3600)
        .map(n => [residentRenderKey(n.burgId, n.occupantId), n])) : new Map();
      for (const node of nodes) {
        const renderKey = residentRenderKey(node.burgId, node.occupantId), handoff = handoffs.get(renderKey);
        // A reused household head key cannot turn a successor into an older
        // packet's person. Name is an additional guard, never the join itself.
        if (!handoff || source.get(renderKey) !== handoff.stableKey || node.name !== handoff.occupant.name) continue;
        const workWait=!node.moving&&!node.outdoors&&node.activity==='working'
          &&!(handoff.locations??[handoff.occupant]).some(o=>residentRenderOwnerAtClock(o,clock)==='interior')?waiting.get(renderKey):undefined;
        const position=workWait??node;
        const point = worldToScene(position.xM, position.zM, origin), next = ahead.get(renderKey);
        const dx = next ? next.xM - node.xM : 0, dz = next ? next.zM - node.zM : 0;
        // Terrain height omits a doorway's real floor thickness. Starting a
        // street body below that slab made even a small courtesy step exceed
        // its vertical limit. Use the existing support resolver for the source
        // target; accepted feet and all later walking limits remain separate.
        motions.set(handoff.stableKey, {position: {x: point.x, y: groundWalkHeight(ground,position), z: point.z}, moving: node.moving,
          rotationY: Math.hypot(dx, dz) > 1e-8 ? Math.atan2(dx, dz) : previous.get(handoff.stableKey)?.rotationY ?? 0});
      }
    }
    return motions.get(residentKey) ?? null;
  };
}

/** The source slab fields needed for a local station support query. */
type FloorSupport = {x:number;z:number;w:number;d:number;h:number;baseY?:number};

/** Source floor levels are ordered around the ground slab, whose base is zero.
 * Resolve once per immutable site packet, never by a hard-coded storey height.
 * Furniture, ceilings and entry stairs cannot stand in for a room floor. */
function sourceFloorLevels(parts: NonNullable<LoadedChunk['bundle']['sites'][number]['parts']>): ReadonlyMap<number, readonly FloorSupport[]> {
  const floors=parts.filter(part=>part.walkSurface==='floor');
  const bases=[...new Set(floors.map(part=>part.baseY??0))].sort((a,b)=>a-b);
  const ground=bases.findIndex(base=>Math.abs(base)<1e-7);
  if(ground<0)return new Map();
  return new Map(bases.map((base,index)=>[index-ground,floors.filter(part=>(part.baseY??0)===base)]));
}

/** The interior envelope, in PLAN FEET (blueprint frame) — the station frame. */
interface OccupantFrame {
  widthFt: number;
  depthFt: number;
  /** Stable plot origin when the current envelope grew asymmetrically. */
  originXFt?: number;
  originYFt?: number;
  /** Exact slab boxes in this station's local frame; older packets may lack them. */
  floorLevels?: ReadonlyMap<number, readonly FloorSupport[]>;
}

/** Plan-feet to meters, used only for the canonical frontage-door anchor. */
const FEET_TO_METERS = 0.3048;

/**
 * Resolve the center of the canonical street-facing wall into scene space.
 * The street router uses the same wall-center door convention.
 */
export function occupantDoorScenePosition(
  frame: OccupantFrame,
  placement: SitePlacement,
  surfaceY: number,
): { x: number; y: number; z: number } {
  const door = siteLocalToScene(
    0,
    -(frame.depthFt * FEET_TO_METERS) / 2,
    placement,
  );
  return { x: door.x, y: surfaceY, z: door.z };
}

/**
 * Resolve one occupant's scene position at `hour`, or null when the member is
 * OUT that hour. The station is plan feet in the blueprint frame; map it to
 * site-local meters (centered), project through the shared placement transform,
 * and stand on the matching source floor slab. Legacy packets without that
 * support keep their nominal storey placement. Units are meters throughout.
 */
export function occupantScenePosition(
  occ: BuildingOccupantRender,
  hour: number,
  frame: OccupantFrame,
  placement: SitePlacement,
  surfaceY: number,
): { x: number; y: number; z: number } | null {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  const st = occ.stationsByHour[h];
  if (!st) return null;
  const local = planFeetToSiteLocal(
    st.xFt,
    st.yFt,
    frame.widthFt,
    frame.depthFt,
    frame.originXFt,
    frame.originYFt,
  );
  const { x, z } = siteLocalToScene(local.x, local.z, placement);
  const floor=frame.floorLevels?.get(st.level)?.find(part=>
    Math.abs(local.x-part.x)<=part.w/2+1e-7 && Math.abs(local.z-part.z)<=part.d/2+1e-7);
  // Stand on the actual slab top, not its base. Retain the historical placement
  // when no matching source slab exists; that missing support stays unqualified.
  // This fixes activity stations, not the still-straight indoor/stair routes.
  const height=floor ? (floor.baseY??0)+floor.h : st.level*STOREY_M;
  return { x, y: surfaceY + height, z };
}

/** The per-frame placement and gait state for one visible resident. */
export interface InteriorOccupantMotion {
  position: { x: number; y: number; z: number };
  rotationY: number;
  moving: boolean;
}

/**
 * Resolve continuous movement at a fractional game clock.
 *
 * The schedule says where a resident belongs during each integer hour. When
 * that destination differs from the previous hour, this resolver walks a
 * straight line from the old in-house station at normal walking speed,
 * then holds at the destination. The final/first travel seconds around an OUT slot
 * uses the canonical router door so street routing owns exterior travel while
 * both layers exchange the resident at one physical endpoint.
 */
export function occupantMotionAtClock(
  occ: BuildingOccupantRender,
  clock: number,
  frame: OccupantFrame,
  placement: SitePlacement,
  surfaceY: number,
  doorPosition?: { x: number; y: number; z: number },
): InteriorOccupantMotion | null {
  // Wrap the live clock so midnight and negative capture values use the same
  // 24-hour station table as the integer resolver.
  const wrapped = ((clock % 24) + 24) % 24;
  const hour = Math.floor(wrapped);
  const fraction = wrapped - hour;
  const arrival = occ.interiorArrivalDelayByHour?.[hour] ?? 0;
  if (fraction < arrival) return null;
  const destination = occupantScenePosition(
    occ,
    hour,
    frame,
    placement,
    surfaceY,
  );
  if (!destination) return null;

  // During the final walking seconds before an OUT slot, the interior owner walks
  // from its last room station to the shared frontage door. At the next exact
  // hour the street owner begins at that same door.
  const next = occupantScenePosition(
    occ,
    hour + 1,
    frame,
    placement,
    surfaceY,
  );
  const leavingHours = doorPosition ? interiorTravelHours(destination, doorPosition) : 0;
  if (!next && doorPosition && leavingHours > 0 && fraction >= 1 - leavingHours) {
    const progress =
      (fraction - (1 - leavingHours)) / leavingHours;
    const dx = doorPosition.x - destination.x;
    const dy = doorPosition.y - destination.y;
    const dz = doorPosition.z - destination.z;
    return {
      position: {
        x: destination.x + dx * progress,
        y: destination.y + dy * progress,
        z: destination.z + dz * progress,
      },
      rotationY: Math.atan2(dx, dz),
      moving: Math.hypot(dx, dy, dz) >= 0.001,
    };
  }

  // A resident coming in from OUT has no baked interior doorway route. Keep
  // the truthful destination placement rather than drawing a fabricated line
  // through an exterior wall.
  const previous = occupantScenePosition(
    occ,
    hour - 1,
    frame,
    placement,
    surfaceY,
  );
  const enteringHours = doorPosition ? interiorTravelHours(doorPosition, destination) : 0;
  if (!previous && doorPosition && enteringHours > 0 && fraction < arrival + enteringHours) {
    // The street owner ended at the frontage door. When HOME begins, the
    // interior owner starts there and walks to its actual room station.
    const progress = (fraction - arrival) / enteringHours;
    const dx = destination.x - doorPosition.x;
    const dy = destination.y - doorPosition.y;
    const dz = destination.z - doorPosition.z;
    return {
      position: {
        x: doorPosition.x + dx * progress,
        y: doorPosition.y + dy * progress,
        z: doorPosition.z + dz * progress,
      },
      rotationY: Math.atan2(dx, dz),
      moving: Math.hypot(dx, dy, dz) >= 0.001,
    };
  }
  const movingHours = previous ? interiorTravelHours(previous, destination) : 0;
  if (!previous || fraction >= movingHours) {
    return {
      position: destination,
      rotationY: placement.rotationY,
      moving: false,
    };
  }

  // Identical consecutive station slots mean the activity continued in place;
  // do not trigger a walk gait just because the integer schedule advanced.
  const dx = destination.x - previous.x;
  const dy = destination.y - previous.y;
  const dz = destination.z - previous.z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 0.001) {
    return {
      position: destination,
      rotationY: placement.rotationY,
      moving: false,
    };
  }

  // Indoor distance sets walking time. Room-door/stair obstacle routing is
  // still a separate missing behavior: this leg remains a straight segment
  // and must not be treated as verified collision-aware resident navigation.
  const progress = fraction / movingHours;
  return {
    position: {
      x: previous.x + dx * progress,
      y: previous.y + dy * progress,
      z: previous.z + dz * progress,
    },
    rotationY: Math.atan2(dx, dz),
    moving: true,
  };
}

/** A room-to-room walk near the frontage is not permission to operate it.
 * Reuse the actor's measured entry windows, including the street arrival gate. */
export function isInteriorEntryTraversalAtClock(
  occ: BuildingOccupantRender, clock: number, frame: OccupantFrame,
  placement: SitePlacement, surfaceY: number, door: {x: number; y: number; z: number},
): boolean {
  const wrapped = ((clock % 24) + 24) % 24, hour = Math.floor(wrapped), fraction = wrapped - hour;
  const arrival = occ.interiorArrivalDelayByHour?.[hour] ?? 0;
  if (fraction < arrival) return false;
  const destination = occupantScenePosition(occ, hour, frame, placement, surfaceY);
  if (!destination) return false;
  const departing = !occupantScenePosition(occ, hour + 1, frame, placement, surfaceY) &&
    fraction >= 1 - interiorTravelHours(destination, door);
  const arriving = !occupantScenePosition(occ, hour - 1, frame, placement, surfaceY) &&
    fraction < arrival + interiorTravelHours(door, destination);
  return departing || arriving;
}

/** One flattened occupant plus everything needed to place and draw it. */
interface ResidentLocation {
  siteId?: string;
  /** Immutable canonical solids/leaves, shared with the rendered site. */
  parts?: LoadedChunk['bundle']['sites'][number]['parts'];
  occ: BuildingOccupantRender;
  placement: SitePlacement;
  frame: OccupantFrame;
  surfaceY: number;
  /** Shared street/interior transfer point at the frontage door. */
  doorPosition: { x: number; y: number; z: number };
}

/** One persistent body retains all the buildings this resident actually uses. */
interface FlatFigure extends ResidentLocation {
  key: string;
  locations?: ResidentLocation[];
}

/** The present building wins by schedule, never by lexical plot-id order. */
export function residentLocationAtClock(figure: FlatFigure, clock: number): ResidentLocation | null {
  return (figure.locations ?? [figure]).find(location =>
    residentRenderOwnerAtClock(location.occ, clock) === 'interior') ?? null;
}

/** Drawing ownership only: is this already accepted foot on this building's
 * source floor? This does not grant a step, private access or work attendance.
 * A first observation already indoors must not replay yesterday's commute. */
export function residentLocationContainsFoot(location:ResidentLocation,foot:{xM:number;yM:number;zM:number},origin:SceneOrigin):boolean {
  const local=worldOffsetToSiteLocal(foot.xM-origin.x-location.placement.gx,foot.zM-origin.z-location.placement.gz,location.placement.rotationY);
  const z=local.lz*-location.placement.doorZSign;
  return [...location.frame.floorLevels?.values()??[]].some(parts=>parts.some(f=>
    Math.abs(foot.yM-location.surfaceY-(f.baseY??0)-f.h)<=.1
    &&Math.abs(local.lx-f.x)<=f.w/2&&Math.abs(z-f.z)<=f.d/2));
}

/**
 * A close-body name chip sourced directly from the baked render packet. It is
 * mounted inside the moving actor group, so the visible name follows the exact
 * body rather than hovering at the building center with every other resident.
 */
export const InteriorOccupantNameplate: React.FC<{
  occupant: BuildingOccupantRender;
  onSelect?: () => void;
  readVisible?: () => boolean;
  readSelectable?: () => boolean;
  readHeight?: () => number | undefined;
}> = ({ occupant, onSelect, readVisible, readSelectable, readHeight }) => {
  const anchorRef = useRef<Group>(null);
  // Html forwards its ref to the DOM; onUpdate supplies its actual Three group.
  const attachAnchor = React.useCallback((group: Group) => {anchorRef.current = group;}, []);
  const labelRef = useRef<HTMLButtonElement | null>(null);
  const attachLabel = React.useCallback((label: HTMLButtonElement | null) => {
    labelRef.current = label;
    if (!label) return;
    // Drei's HTML sits inside the canvas event source. Stop native pointer
    // events at the label before the ground plane can also request a walk.
    // Click still reaches React so the accessible button opens the profile.
    // A ref callback also handles Drei's later portal mount; a parent effect
    // can run before the HTML button exists and miss the actual live node.
    label.onpointerdown = event => event.stopPropagation();
    label.onpointerup = event => event.stopPropagation();
  }, []);
  // Three's hidden groups do not hide Drei's DOM labels. Keep absent people
  // out of pointer and keyboard interaction as their schedule changes.
  useFrame(() => {
    const _occLabelT0 = beginWorld3DWork();
    try {
    // Follow the same measured body used for physical admission. A fixed tall
    // anchor can leave the viewport while a shorter resident remains visible.
    // The legacy height is only a fallback until that body reports its bounds.
    const height = readHeight?.();
    if (anchorRef.current) anchorRef.current.position.y = height !== undefined && Number.isFinite(height) && height > 0
      ? height + .15 : 2.15;
    const label = labelRef.current;
    if (!label) return;
    if (readVisible) label.hidden = !readVisible();
    // The body owner supplies current contact admission. A visible, source-
    // sampled traveller can be met; an absent or hidden continuity group cannot.
    const selectable = !readSelectable || readSelectable();
    label.disabled = !onSelect || !selectable;
    label.setAttribute('aria-label', selectable ? `Meet ${occupant.name}` : occupant.name);
    label.style.cursor = onSelect && selectable ? 'pointer' : 'default';
    } finally {
      endWorld3DWork('gameplay: resident labels', _occLabelT0);
    }
  });
  return (
  <Html onUpdate={attachAnchor} center position={[0, 2.15, 0]} zIndexRange={[35, 0]}>
    <button
      type="button"
      ref={attachLabel}
      hidden={readVisible ? true : undefined}
      disabled={!onSelect}
      aria-label={`Meet ${occupant.name}`}
      onClick={(event) => {
        event.stopPropagation();
        if (readSelectable && !readSelectable()) return;
        onSelect?.();
      }}
      data-testid={`interior-occupant-name-${occupant.id}`}
      data-household-member-id={occupant.householdMemberId}
      // Shared button states (weight, focus ring, dimmed while not selectable).
      // The inline style below keeps the small dark name-tag shape and colors.
      className={`${BTN_BASE} ${BTN_GHOST}`}
      style={{
        pointerEvents: onSelect ? "auto" : "none",
        cursor: onSelect ? 'pointer' : 'default',
        userSelect: "none",
        whiteSpace: "nowrap",
        color: "white",
        fontSize: "11px",
        fontFamily: "Outfit, sans-serif",
        padding: "1px 5px",
        borderRadius: "4px",
        background: "rgba(9, 19, 28, 0.82)",
        border: "1px solid rgba(148, 163, 184, 0.55)",
      }}
    >
      {occupant.name}
    </button>
  </Html>
  );
};

/**
 * Apply one ownership frame to the persistent R3F group. Tests exercise this
 * exact mutation boundary to prove visibility, transforms, and gait reset.
 */
export function applyInteriorOccupantMotion(
  group: Pick<Group, "visible" | "position" | "rotation">,
  motionRef: React.MutableRefObject<OccupantMotionSignal>,
  motion: InteriorOccupantMotion | null,
  delta?: number,
  source?: unknown,
  originX = 0,
  originZ = 0,
): void {
  group.visible = motion !== null;
  const signal = motionRef.current;
  signal.moving = motion?.moving ?? false;
  if (delta !== undefined) {
    const previous = signal.admitted ??= { x: 0, z: 0, distanceM: 0, stepM: 0, epoch: 0,
      valid: false, source, originX, originZ };
    previous.stepM = 0;
    const point = motion?.position;
    const valid = !!point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)
      && Number.isFinite(delta) && delta > 0;
    if (!valid || !point) {
      if (previous.valid) previous.epoch++;
      previous.valid = false;
    } else {
      const continuous = previous.valid && previous.source === source && previous.originX === originX && previous.originZ === originZ;
      const step = continuous ? Math.hypot(point.x - previous.x, point.z - previous.z) : 0;
      // Guard the animation from discontinuities without vetoing the actual
      // pose. Resident step controllers cap one physics frame at .1 seconds.
      const plausible = step <= 1.8 * Math.min(.1, delta) + .015;
      if (!continuous || !plausible) previous.epoch++;
      if (continuous && plausible && signal.moving) {
        previous.stepM = step;
        previous.distanceM += step;
      }
      previous.x = point.x; previous.z = point.z;
      previous.source = source; previous.originX = originX; previous.originZ = originZ;
      previous.valid = true;
    }
  }
  if (!motion) return;
  group.position.set(motion.position.x, motion.position.y, motion.position.z);
  group.rotation.set(0, motion.rotationY, 0);
}

/**
 * Apply one actor frame after consulting the canonical cross-layer owner. The
 * mounted group survives every hour, but only the owning layer may make its
 * resident body visible.
 */
export function applyInteriorResidentFrame(
  group: Pick<Group, "visible" | "position" | "rotation">,
  motionRef: React.MutableRefObject<{ moving: boolean }>,
  occupant: BuildingOccupantRender,
  clock: number,
  motion: InteriorOccupantMotion | null,
): void {
  applyInteriorOccupantMotion(
    group,
    motionRef,
    residentRenderOwnerAtClock(occupant, clock) === "interior" ? motion : null,
  );
}

/**
 * Read the same capture/scrub clock source as GroundAgents on every frame.
 * The shared ref remains the normal live-game channel, while the direct
 * override prevents React/context scheduling from leaving an interior body on
 * the previous hour after the street layer has already claimed that resident.
 */
export function readInteriorActorClock(
  clockRef: React.MutableRefObject<number>,
): number {
  return (
    (window as typeof window & { __wfAgentClock?: number }).__wfAgentClock ??
    clockRef.current
  );
}

/**
 * One continuously moving resident. This small child component owns the R3F
 * frame hook that updates its outer group, while OccupantFigure keeps ownership
 * of the generated body and reads the shared gait signal.
 */
export const InteriorOccupantActor: React.FC<{
  figure: FlatFigure;
  clockRef: React.MutableRefObject<number>;
  streetMotion?: ResidentStreetSampler;
  ground?: GroundWorld | null;
  walkingSurfaces?: GroundWalkSurfaces;
  planningBudget?: ResidentPlanningFrameBudget;
}> = ({ figure, clockRef, streetMotion, ground, walkingSurfaces, planningBudget }) => {
  const groupRef = useRef<Group>(null);
  const motionRef = useRef<OccupantMotionSignal>({ moving: false });
  const bodyHovered = useRef(false);
  const bodyTap = useRef(createGroundMoveGesture());
  const clearBodyTap = useRef<() => void>(() => {});
  useLayoutEffect(() => () => clearBodyTap.current(), []);
  const interaction = React.useContext(GroundFurnishingContext);
  const personalSpace=React.useContext(ActorPersonalSpaceContext),bodyKey='resident:'+figure.key;
  const residentPoses=React.useContext(ResidentPoseContext);
  const poseJoined=useRef(false);
  useLayoutEffect(()=>{poseJoined.current=false;},[residentPoses,figure.key]);
  const personalBody=useRef<{radiusM:number;heightM:number;footprint?:ActorFootprint}|null>(null),yielded=useRef<ActorPoint|null>(null);
  const yieldRoute=useRef<ActorYieldRouteState>({});
  const interiorRoute=useRef<ResidentInteriorRouteState>({});
  const streetRoute=useRef<ResidentStreetMotionState>({route:{}});
  useLayoutEffect(()=>()=>cancelResidentStreetMotion(bodyKey,streetRoute.current,planningBudget),[bodyKey,planningBudget]);
  const marketWalk=useRef<{id:string;revision:number;position:ActorPoint;facing:number;index:number;travel:number;since:number;pending:boolean;refused:boolean}|null>(null);
  const marketStallDiagnostic=useRef<{id:string;index:number;seconds:number;reported:boolean}|null>(null);
  const routineStallDiagnostic=useRef<{stamp:string;seconds:number;reported:boolean}|null>(null);
  const placementRefusal=useRef<string|null>(null);
  const placementRetryAt=useRef(0);
  const marketDetour=useRef<{stamp:string;crowd:string;ground:GroundWorld;surfaces:GroundWalkSurfaces|undefined;search:InteriorRouteSearch;choice:{rejoinIndex?:number};done:boolean;proposal?:BusinessMarketDetour;retrySeconds?:number}|null>(null);
  const marketDetourReported=useRef(new Set<string>());
  // GG-580: door state lives in a store, so a door change does not render
  // every building. A changed open set still drops this actor's yield route.
  useLayoutEffect(()=>{
    const store=interaction?.doors;yieldRoute.current={};
    if(!store)return;let last=store.read().openDoors;
    return store.subscribe(()=>{const now=store.read().openDoors;if(now!==last){last=now;yieldRoute.current={};}});
  },[interaction?.doors]);
  const receiveBody=React.useCallback((body:{radiusM:number;heightM:number;footprint?:ActorFootprint})=>{personalBody.current=body;},[]);
  useLayoutEffect(()=>()=>{personalSpace?.delete(bodyKey);},[personalSpace,bodyKey]);
  const readPhysicalStreet=(location:ResidentLocation|null)=>{
    const observation=interaction?.residentLife?.readObservation(),receipt=residentPoses?.readReceipt(figure.key);
    const member=figure.occ.householdMemberId,burgId=figure.occ.burgId;
    if(!ground||!receipt||!interaction)return null;
    if(!observation)return interaction.residentLife?{kind:'refused' as const,reason:'unqualified-source-clock'}:null;
    if(!member||typeof burgId!=='number')return {kind:'refused' as const,reason:'unresolved-household-identity'};
    if(!receipt.streetRoute&&location&&residentLocationContainsFoot(location,receipt.pose,interaction.origin))return null;
    return residentStreetTarget(ground,burgId,member,observation,receipt.pose,receipt.streetRoute);
  };
  const readPick: ReadResidentPick = () => {
    const group = groupRef.current, memberId = figure.occ.householdMemberId;
    const clock = readInteriorActorClock(clockRef);
    const market=memberId?interaction?.marketLife?.read(figure.occ.burgId,memberId):null;
    if(market&&(!personalBody.current||!personalSpace?.get(bodyKey)))return null;
    let location = market?(figure.locations??[figure]).find(f=>f.siteId===`wf-plot-${figure.occ.burgId}-${ground?.rosters?.find(r=>r.burgId===figure.occ.burgId)?.occupants.find(o=>o.householdMemberId===memberId)?.workPlotId}`)
      ??figure:residentLocationAtClock(figure, clock);
    const physicalStreet=!market?readPhysicalStreet(location):null;
    const streetHeld=physicalStreet&&(physicalStreet.kind==='refused'||physicalStreet.kind==='target'&&!physicalStreet.arrived);
    if(streetHeld)location=null;
    // A person walking between their real buildings remains the same contact.
    // Only the current street sampler may admit an OUT body; a mounted hidden
    // placeholder or an absent route cannot turn into a remote conversation.
    const street = streetHeld&&group?{position:{x:group.position.x,y:group.position.y,z:group.position.z}}
      :!location ? streetMotion?.(figure.key, clock) : null;
    const source = location ?? (street ? figure : null);
    if (!group?.visible || !interaction || !memberId || !source?.siteId || !Number.isFinite(clock)) return null;
    if (street && ![street.position.x, street.position.y, street.position.z].every(Number.isFinite)) return null;
    if (![group.position.x, group.position.y, group.position.z, interaction.origin.x, interaction.origin.z].every(Number.isFinite)) return null;
    return {siteId: source.siteId, memberId, ...(street||market ? {streetOwned: true} : {}),
      ...(market?.phase==='trading'?{marketStall:{sourceId:market.sourceId,visitId:market.id}}:{}),
      pose: {xM: group.position.x + interaction.origin.x, zM: group.position.z + interaction.origin.z, yM: group.position.y},
      transform: {groupX: source.placement.gx + interaction.origin.x, groupZ: source.placement.gz + interaction.origin.z,
        rotationY: source.placement.rotationY, doorZSign: source.placement.doorZSign, surfaceY: source.surfaceY},
      activity: market?`market_${market.phase}`:source.occ.stationsByHour[((Math.floor(clock) % 24) + 24) % 24]?.activity ?? 'out'};
  };
  // Counters reuse the very same reader as body/label selection. Keep its
  // registration stable while each call sees the latest accepted body pose;
  // unmount removes only this appearance, never another resident's reader.
  const livePick = useRef<ReadResidentPick>(readPick);
  livePick.current = readPick;
  useLayoutEffect(() => interaction?.registerResident?.(() => livePick.current(), ground ?? null), [interaction?.registerResident, ground]);
  const readSelectable=()=>{
    // Actual games lend their existing player collision body. A distant label
    // remains a name until the player approaches on the same level. The
    // final action still checks the real room and unobstructed access.
    // Preview callers without a ground keep their existing inspection behavior.
    if(!ground)return !streetMotion||readPick()!==null;
    // readPick uses these same rendered feet. Reject out-of-range nameplates
    // before repeating the actor's route and market work; nearby still needs
    // the full, source-qualified pick and never gains access from distance.
    const group=groupRef.current,player=personalSpace?.get('player');
    const feet=group?.visible&&interaction?{pose:{
      xM:group.position.x+interaction.origin.x,
      zM:group.position.z+interaction.origin.z,
      yM:group.position.y,
    }}:null;
    const nearby=residentWithinContactRange(feet,player)&&residentWithinContactRange(readPick(),player);
    if(!nearby&&bodyHovered.current){
      bodyHovered.current=false;
      if(document.body.style.cursor==='pointer')document.body.style.cursor='auto';
    }
    return nearby;
  };
  const select = interaction?.onResident && figure.occ.householdMemberId
    ? () => {if(readSelectable())interaction.onResident!(readPick);} : undefined;
  const bodySelectable = Boolean(select);
  useLayoutEffect(() => () => {
    // A disappearing or no-longer-interactive person must not leave a pointer
    // cursor behind after its body stops owning this hover.
    if (bodyHovered.current) {
      bodyHovered.current = false;
      if (document.body.style.cursor === 'pointer') document.body.style.cursor = 'auto';
    }
  }, [bodySelectable]);

  const cancelPlanning=()=>cancelResidentInteriorPlanning(bodyKey,interiorRoute.current,planningBudget);
  const cancelMarketDetour=()=>{marketDetour.current?.search.cancel();marketDetour.current=null;planningBudget?.forget(bodyKey+':market-detour');};
  useLayoutEffect(()=>()=>cancelMarketDetour(),[bodyKey,planningBudget]);
  useLayoutEffect(()=>()=>{cancelResidentInteriorPlanning(bodyKey,interiorRoute.current,planningBudget);planningBudget?.forget(bodyKey);},[bodyKey,planningBudget]);
  useFrame((frame, delta) => {
    const _occActorT0 = beginWorld3DWork();
    let phaseStart = RESIDENT_PHASE_DETAILS ? _occActorT0 : -1;
    let phase = ResidentWorkPhase.Schedule;
    try {
    const sampledClock = readInteriorActorClock(clockRef);
    let location = residentLocationAtClock(figure, sampledClock);
    let motion = location ? occupantMotionAtClock(
      location.occ, sampledClock, location.frame, location.placement,
      location.surfaceY, location.doorPosition,
    ) : streetMotion?.(figure.key, sampledClock) ?? null;
    if(location && residentRenderOwnerAtClock(location.occ,sampledClock)!=='interior')motion=null;
    const group=groupRef.current;
    if(!group){cancelPlanning();return;}
    const openDoors=interaction?.doors?.read().openDoors;
    const shape=personalBody.current;
    const market=figure.occ.householdMemberId?interaction?.marketLife?.read(figure.occ.burgId,figure.occ.householdMemberId):null;
    let retained=residentPoses?.read(figure.key);
    // A pending/incompatible live source is not an empty old save. Hold known
    // feet; without a known receipt, wait instead of sampling a fresh spawn.
    if(!market&&interaction?.residentLife&&!interaction.residentLife.readObservation()&&!retained)motion=null;
    // An unmeasured placeholder cannot briefly appear at the wet clock sample.
    // Existing receipts keep their visible body while measurements are pending.
    if(!market&&!location&&motion&&!retained&&residentPoses&&ground&&interaction
      &&(!shape||frame.clock.elapsedTime<placementRetryAt.current))motion=null;
    if(!market&&!location&&motion&&!retained&&residentPoses&&ground&&interaction&&shape){
      const observation=interaction.residentLife?.readObservation(),memberId=figure.occ.householdMemberId;
      const placement=!shape.footprint?{kind:'refused' as const,reason:'unmeasured-body'}
        :observation&&(!memberId||typeof figure.occ.burgId!=='number')?{kind:'refused' as const,reason:'unresolved-household-identity'}
        :placeNewResidentStreetBody(ground,{xM:motion.position.x+interaction.origin.x,yM:motion.position.y,
          zM:motion.position.z+interaction.origin.z,yawRad:motion.rotationY},
          {standingHeightM:shape.heightM,radiusM:shape.radiusM,footprint:shape.footprint},
          observation&&memberId&&typeof figure.occ.burgId==='number'?{burgId:figure.occ.burgId,memberId,observation}:undefined,openDoors,walkingSurfaces,
          personalSpace?{key:bodyKey,space:personalSpace}:undefined);
      if(placement.kind==='refused'){
        placementRetryAt.current=frame.clock.elapsedTime+.3;
        const stamp=(observation?.sourceIdentity??'preview')+':'+placement.reason;
        if(placementRefusal.current!==stamp){
          placementRefusal.current=stamp;
          appendDebugLog('resident-route','A new street resident needs a valid initial stance before appearing.',{
            residentKey:figure.key,controller:'detailed',reason:placement.reason,sourceIdentity:observation?.sourceIdentity});
        }
        motion=null;
      }else{
        residentPoses.accept(figure.key,placement.pose,placement.streetRoute?{streetRoute:placement.streetRoute}:undefined);
        retained=residentPoses.read(figure.key);
        if(!retained)motion=null;
        placementRefusal.current=null;
        placementRetryAt.current=0;
      }
    }
    const physicalStreet=!market?readPhysicalStreet(location):null;
    if(retained&&interaction&&physicalStreet&&(physicalStreet.kind==='refused'||physicalStreet.kind==='target'&&!physicalStreet.arrived)){
      location=null;
      const target=physicalStreet.kind==='target'&&physicalStreet.departed?physicalStreet.target:retained;
      const dx=target.xM-retained.xM,dz=target.zM-retained.zM;
      motion={position:{x:target.xM-interaction.origin.x,z:target.zM-interaction.origin.z,
        y:physicalStreet.kind==='target'&&physicalStreet.departed?groundWalkHeight(ground!,target):retained.yM},
        rotationY:Math.hypot(dx,dz)>.001?Math.atan2(dx,dz):retained.yawRad,moving:Math.hypot(dx,dz)>.001};
    }
    // Model allocation is not a new arrival. Rejoin the same physical person
    // before market/interior/street controllers choose their first step.
    if(!market&&retained&&shape&&personalSpace&&!poseJoined.current) {
      personalSpace.set(bodyKey,{...retained,...shape,footprint:shape.footprint?{...shape.footprint,yawRad:retained.yawRad}:undefined});
      group.position.set(retained.xM-(interaction?.origin.x??0),retained.yM,retained.zM-(interaction?.origin.z??0));
      group.rotation.y=retained.yawRad;
      poseJoined.current=true;
      if (motionRef.current.admitted) motionRef.current.admitted.valid = false;
    }
    if(market&&marketWalk.current?.id!==market.id)marketDetourReported.current.clear();
    if(!market||market.phase!=='outbound'&&market.phase!=='inbound')cancelMarketDetour();
    if(market&&interaction)motion={position:{x:market.position.xM-interaction.origin.x,y:market.position.yM,z:market.position.zM-interaction.origin.z},rotationY:marketWalk.current?.id===market.id?marketWalk.current.facing:market.facingY??group.rotation.y,moving:false};
    const profiled=location?.occ.privateDoorAccess?.profile==='private-room-leaves-v1';
    // Keep the schedule's request separate from accepted feet. This read-only
    // evidence explains a resident who remains visible but cannot get home;
    // it never grants a route, changes a door or replaces a physical position.
    const routineTarget=!market&&motion&&interaction?{xM:motion.position.x+interaction.origin.x,
      yM:motion.position.y,zM:motion.position.z+interaction.origin.z}:null;
    const priorRoutineFeet=personalSpace?.get(bodyKey);
    let ordinarySlabRefused=false,ordinarySweepStopped=false,streetRouteBlocked=false,plannedStreet=false;
    let routineRouteStatus:string|undefined;
    const readStreetAccess=interaction?.residentLife?.readStreetAccess;
    const wantsStreetPlanner=!market&&!!readStreetAccess&&physicalStreet
      &&(physicalStreet.kind==='refused'||physicalStreet.kind==='target'&&physicalStreet.departed&&!physicalStreet.arrived);
    if(!wantsStreetPlanner)cancelResidentStreetMotion(bodyKey,streetRoute.current,planningBudget);
    if(!profiled&&!market)cancelPlanning();
    // Market duty borrows this person's existing body. It replaces its normal
    // station sampler for the trip, so the street crowd and workplace cannot
    // display a second copy. The ordinary shared planner admits every step;
    // saved route points and time changes are destinations, never arrival.
    if(wantsStreetPlanner&&retained&&interaction){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.Street;}
      // Detailed and instanced bodies follow the same original corner through
      // the same planner. A refused source or missing measured body holds feet;
      // generic courtesy must not then move the person toward a clock sample.
      plannedStreet=true;streetRouteBlocked=true;routineRouteStatus='blocked';
      motion={position:{x:retained.xM-interaction.origin.x,y:retained.yM,z:retained.zM-interaction.origin.z},rotationY:retained.yawRad,moving:false};
      if(physicalStreet.kind==='target'&&ground&&personalSpace&&shape?.footprint&&planningBudget&&figure.occ.burgId!==undefined&&figure.occ.householdMemberId){
        const step=advanceResidentStreetMotion(retained,physicalStreet,delta,{ground,burgId:figure.occ.burgId,key:bodyKey,
          body:{standingHeightM:shape.heightM,radiusM:shape.radiusM,footprint:shape.footprint},bodies:personalSpace,
          access:readStreetAccess!(figure.occ.burgId,figure.occ.householdMemberId),doors:openDoors??NO_OPEN_DOORS,surfaces:walkingSurfaces,
          planningFrame:{id:frame.clock.elapsedTime,budget:planningBudget}},streetRoute.current);
        motion={position:{x:step.xM-interaction.origin.x,y:step.yM,z:step.zM-interaction.origin.z},rotationY:step.yawRad,moving:step.moving};
        streetRouteBlocked=step.blocked;routineRouteStatus=step.moving?'walking':streetRoute.current.route.pending?'planning':'blocked';
      }
      yielded.current=null;yieldRoute.current={};
      if(shape&&personalSpace)personalSpace.set(bodyKey,{xM:motion.position.x+interaction.origin.x,yM:motion.position.y,zM:motion.position.z+interaction.origin.z,
        ...shape,footprint:shape.footprint?{...shape.footprint,yawRad:motion.rotationY}:undefined});
    }else if(market&&ground&&interaction&&personalSpace&&shape){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.Market;}
      if(marketWalk.current?.id!==market.id)marketWalk.current={id:market.id,revision:market.revision,
        facing:market.facingY??group.rotation.y,
        position:{...(personalSpace.get(bodyKey)??market.position)},index:market.routeIndex,
        travel:Math.hypot((personalSpace.get(bodyKey)?.xM??market.position.xM)-market.position.xM,
          (personalSpace.get(bodyKey)?.yM??market.position.yM)-market.position.yM,(personalSpace.get(bodyKey)?.zM??market.position.zM)-market.position.zM),since:0,pending:false,refused:false};
      const walk=marketWalk.current;
      if(walk.revision!==market.revision){walk.revision=market.revision;walk.index=market.routeIndex;walk.facing=market.facingY??walk.facing;walk.pending=false;walk.refused=false;walk.travel=0;}
      // A clock action can overtake a frame publication. Retry the held feet
      // after a bounded acknowledgement wait; never walk farther on an old
      // revision or let a refused publication freeze this person forever.
      if(walk.pending){walk.since+=Math.min(.1,Math.max(0,delta));if(walk.since>=.5){walk.pending=false;walk.refused=true;walk.since=0;}}
      const from=walk.position;
      if(shape.footprint)shape.footprint={...shape.footprint,yawRad:walk.facing};
      const movingPhase=market.phase==='outbound'||market.phase==='inbound';
      const goal=movingPhase?market.route[walk.index]:market.phase==='loading'||market.phase==='unloading'?market.shopPosition:market.stallPosition;
      let facing=walk.facing,moving=false;
      const permitted=!interaction.marketLife!.paused()&&interaction.marketLife!.permitted(market);
      if(!permitted)cancelMarketDetour();
      // A refused step remains at its genuinely accepted feet while retrying
      // that exact publication. Walking on would lose intermediate waypoints
      // and grow the unsaved distance until every later update was rejected.
      if(walk.refused&&permitted){
        walk.since+=Math.min(.1,Math.max(0,delta));
        if(walk.since>=.5){walk.pending=interaction.marketLife!.publish(market,{...walk.position},walk.index,walk.travel,walk.facing);walk.refused=!walk.pending;walk.since=0;}
      }
      if(!walk.pending&&!walk.refused&&permitted){
        const allowed=(p:ActorPoint)=>marketRouteContains(market,p);
        if(movingPhase&&goal){
          let step:{position:ActorPoint;rotationY:number;moving:boolean;status:string};
          const occupied=marketIntermediateOccupied({...market,routeIndex:walk.index},bodyKey,{...from,...shape},personalSpace);
          if(occupied){
            cancelPlanning();
            // First acknowledge actual feet. Replanning changes guidance, never
            // the body, and cannot absorb an unpublished part of its journey.
            step={position:{...from},rotationY:walk.facing,moving:false,status:'blocked'};
            if(walk.travel===0){
              const stamp=JSON.stringify([market.id,market.phase,market.route,walk.index,from,walk.facing,[...openDoors??[]].sort()]);
              const prior=marketDetour.current;
              // Unrelated crowd motion does not invalidate a search in progress.
              // A finished refusal may retry when the actual crowd changes.
              const crowd=marketDetourCrowdForReplan(personalSpace,
                prior?.stamp===stamp&&prior.ground===ground&&prior.surfaces===walkingSurfaces?prior:undefined);
              if(crowd!==undefined){
                cancelMarketDetour();const choice:{rejoinIndex?:number}={};
                const query={bodyRadiusM:residentRouteRadius({...from,...shape}),standingHeightM:shape.heightM,
                  bodyFootprint:shape.footprint?{...shape.footprint,marginM:0}:undefined,doors:openDoors??NO_OPEN_DOORS,surfaces:walkingSurfaces,
                  acceptsFoot:allowed,grid:{originXM:market.shopPosition.xM,originZM:market.shopPosition.zM,yawRad:0,stepM:.1524},maxNodes:1200};
                marketDetour.current={stamp,crowd,ground,surfaces:walkingSurfaces,choice,done:false,search:createInteriorRouteTask(
                  residentMarketDetourSteps(ground,{...market,routeIndex:walk.index},from,bodyKey,{...from,...shape},personalSpace,query,choice),query.doors)};
              }
              const job=marketDetour.current!;
              if(!job.done){
                const update=planningBudget?planningBudget.advance(bodyKey+':market-detour',frame.clock.elapsedTime,job.search):job.search.advance({maxWork:16,maxMs:.5});
                step.status='planning';
                if(update.kind==='done'){
                  job.done=true;
                  // Distinguish a bounded search refusal from waiting for a
                  // result or reducer acknowledgement in the existing log.
                  // One receipt per trip/waypoint/outcome avoids frame spam.
                  const outcome=update.result.kind==='refused'?update.result.reason:'route';
                  const reportKey=market.id+'|'+walk.index+'|'+outcome;
                  if(!marketDetourReported.current.has(reportKey)){
                    marketDetourReported.current.add(reportKey);
                    appendDebugLog('market-route','A merchant local detour finished planning.',{
                      visitId:market.id,routeIndex:walk.index,phase:market.phase,acceptedFeet:from,facing:walk.facing,
                      outcome,expanded:update.result.expanded,rejoinIndex:job.choice.rejoinIndex,
                      proposedPoints:update.result.kind==='route'?update.result.points.length:0,
                      originalRoutePoints:market.admittedRoute?.length??market.route.length});
                  }
                  if(update.result.kind==='route'&&job.choice.rejoinIndex!==undefined)
                    job.proposal={sourceSignature:market.sourceSignature,points:update.result.points,rejoinIndex:job.choice.rejoinIndex};
                }
              }
              // A live-contact rebind or one queued publication may overtake
              // proposal completion. Retain the candidate and retry admission;
              // nobody walks until the existing reducer acknowledges it.
              job.retrySeconds=Math.max(0,(job.retrySeconds??0)-Math.min(.1,Math.max(0,delta)));
              if(job.proposal&&job.retrySeconds===0){
                if(interaction.marketLife!.replan(market,job.proposal)){walk.pending=true;walk.since=0;job.proposal=undefined;}
                else job.retrySeconds=.5;
              }
            }
          }else {
            cancelMarketDetour();
            step=advanceResidentInteriorRoute(from,goal,delta*Math.min(1,market.walkMetersPerSecond/1.2),{ground,key:bodyKey,body:{...from,...shape},bodies:personalSpace,
            query:{bodyRadiusM:residentRouteRadius({...from,...shape}),standingHeightM:shape.heightM,doors:openDoors??NO_OPEN_DOORS,surfaces:walkingSurfaces,
              acceptsFoot:allowed,grid:{originXM:market.shopPosition.xM,originZM:market.shopPosition.zM,yawRad:0,stepM:.3048},maxNodes:1200},
            policyToken:market.route,doors:[],planningFrame:planningBudget?{id:frame.clock.elapsedTime,budget:planningBudget}:undefined},interiorRoute.current);
          }
          // Record a sustained invisible walking refusal once at this waypoint.
          // These probes inspect the same measured body, solids and people;
          // they grant no route, turn, movement or economic progress.
          let diagnostic=marketStallDiagnostic.current;
          if(!diagnostic||diagnostic.id!==market.id||diagnostic.index!==walk.index){
            diagnostic={id:market.id,index:walk.index,seconds:0,reported:false};marketStallDiagnostic.current=diagnostic;
          }
          diagnostic.seconds=!step.moving&&(step.status==='blocked'||step.status==='planning')?diagnostic.seconds+Math.min(.1,Math.max(0,delta)):0;
          if(diagnostic.seconds>=2&&!diagnostic.reported){
            diagnostic.reported=true;
            const footprint=shape.footprint?{...shape.footprint,marginM:0}:undefined;
            const direct=resolveGroundWalk(ground,from,goal,openDoors??NO_OPEN_DOORS,walkingSurfaces,shape.heightM,residentRouteRadius({...from,...shape}),footprint);
            const blockers=(point:ActorPoint)=>[...personalSpace].filter(([key,other])=>key!==bodyKey
              &&actorSpaceOverlaps(point,bodyKey,{...point,...shape},new Map([[key,other]]))).map(([key,other])=>({key,position:{xM:other.xM,yM:other.yM,zM:other.zM},radiusM:other.radiusM,heightM:other.heightM}));
            appendDebugLog('market-route','A merchant is waiting at a blocked walking step.',{
              visitId:market.id,routeIndex:walk.index,phase:market.phase,status:step.status,acceptedFeet:from,goal,body:shape,
              currentBodyClear:footprint?isGroundBodyClear(ground,from,shape.heightM,footprint,openDoors??NO_OPEN_DOORS,walkingSurfaces):null,
              goalBodyClear:footprint?isGroundBodyClear(ground,goal,shape.heightM,footprint,openDoors??NO_OPEN_DOORS,walkingSurfaces):null,
              direct,atFeet:blockers(from),atGoal:blockers(goal),hasPath:!!interiorRoute.current.points?.length,
              turnCandidates:footprint?[Math.atan2(goal.xM-from.xM,goal.zM-from.zM),footprint.yawRad+Math.PI/2,footprint.yawRad-Math.PI/2,footprint.yawRad+Math.PI].map(facing=>({
                facing,goalClear:isGroundBodyClear(ground,goal,shape.heightM,{...footprint,yawRad:facing},openDoors??NO_OPEN_DOORS,walkingSurfaces),
                solidTurnClear:canGroundBodyTurn(ground,from,shape.heightM,footprint,facing,openDoors??NO_OPEN_DOORS,walkingSurfaces),
                actorTurnClear:canActorTurn(from,bodyKey,{...from,...shape},facing,personalSpace)})):[],
              planning:!!interiorRoute.current.pending,failedProposal:!!interiorRoute.current.failureFingerprint});
          }
          walk.travel+=Math.hypot(step.position.xM-from.xM,step.position.yM-from.yM,step.position.zM-from.zM);
          walk.position={...step.position};facing=step.rotationY;walk.facing=facing;moving=step.moving;
          if(Math.hypot(step.position.xM-goal.xM,step.position.yM-goal.yM,step.position.zM-goal.zM)<=.1){
            const next=walk.index+(market.phase==='outbound'?1:-1);
            if(next>=0&&next<market.route.length)walk.index=next;
          }
        }
        walk.since+=Math.min(.1,Math.max(0,delta));
        if(walk.since>=.5||walk.index!==market.routeIndex){
          walk.pending=interaction.marketLife!.publish(market,{...walk.position},walk.index,walk.travel,walk.facing);
          walk.refused=!walk.pending&&(walk.index!==market.routeIndex
            ||market.facingY!==undefined&&Math.abs(walk.facing-market.facingY)>1e-7
            ||Math.hypot(walk.position.xM-market.position.xM,walk.position.yM-market.position.yM,walk.position.zM-market.position.zM)>1e-7);
          walk.since=0;
        }
      }
      motion={position:{x:walk.position.xM-interaction.origin.x,y:walk.position.yM,z:walk.position.zM-interaction.origin.z},rotationY:facing,moving};
      personalSpace.set(bodyKey,{...walk.position,...shape,footprint:shape.footprint?{...shape.footprint,yawRad:facing}:undefined});
    }else if(profiled&&location){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.Interior;}
      const accepted=personalSpace?.get(bodyKey);
      // Opt-in physical movement starts at an existing accepted body whenever
      // one exists. A changed clock/source never snaps it to a new station.
      const destination=occupantScenePosition(location.occ,Math.floor(sampledClock),location.frame,location.placement,location.surfaceY);
      const source=ground?.rosters?.find(r=>r.burgId===location.occ.burgId)?.occupants.find(o=>o.id===location.occ.id);
      const permission=location.occ.privateDoorAccess!;
      const floors=new Map([...location.frame.floorLevels??[]].map(([level,parts])=>[level,location.surfaceY+(parts[0].baseY??0)+parts[0].h]));
      const transform={groupX:location.placement.gx+(interaction?.origin.x??0),groupZ:location.placement.gz+(interaction?.origin.z??0),
        rotationY:location.placement.rotationY,doorZSign:location.placement.doorZSign,surfaceY:location.surfaceY};
      const region=residentRouteRegion(permission,location.occ.householdMemberId??'',transform,{x:location.frame.originXFt??location.frame.widthFt/2,y:location.frame.originYFt??location.frame.depthFt/2},floors);
      const sourceMatches=source&&source.name===location.occ.name&&source.householdMemberId===permission.memberId
        &&location.siteId==='wf-plot-'+location.occ.burgId+'-'+source.homePlotId;
      if(shape&&destination&&ground&&interaction&&personalSpace&&region&&sourceMatches){
        if(shape.footprint)shape.footprint={...shape.footprint,yawRad:group.rotation.y};
        const from=accepted??(group.visible?{xM:group.position.x+interaction.origin.x,yM:group.position.y,zM:group.position.z+interaction.origin.z}
          :{xM:destination.x+interaction.origin.x,yM:destination.y,zM:destination.z+interaction.origin.z});
        const hour=((Math.floor(sampledClock)%24)+24)%24,current=location.occ.stationsByHour[hour],prior=location.occ.stationsByHour[(hour+23)%24];
        const doors=(location.parts??[]).filter(part=>part.door&&permission.doors.some(claim=>claim.id===part.door!.id&&claim.level===part.door!.level
          &&claim.roomId===part.door!.privateRoomId&&(Boolean(current&&current.level===claim.level&&current.roomId===claim.roomId)!==Boolean(prior&&prior.level===claim.level&&prior.roomId===claim.roomId))))
          .filter(part=>!openDoors?.has(siteDoorKey(location.siteId!,part)))
          .filter(part=>{
            if(Math.abs(from.yM-transform.surfaceY-(part.baseY??0))>.08)return true;
            const local=worldOffsetToSiteLocal(from.xM-transform.groupX,from.zM-transform.groupZ,transform.rotationY);
            const target=worldOffsetToSiteLocal(destination.x+interaction.origin.x-transform.groupX,destination.z+interaction.origin.z-transform.groupZ,transform.rotationY);
            // Once the body has crossed, closing the leaf behind it must not
            // send it back to the doorway for the rest of the schedule hour.
            return part.door!.axis==='x'?(local.lz*-transform.doorZSign-part.z)*(target.lz*-transform.doorZSign-part.z)<0:(local.lx-part.x)*(target.lx-part.x)<0;
          }).map(part=>({part,transform}));
        const step=advanceResidentInteriorRoute(from,{xM:destination.x+interaction.origin.x,yM:destination.y,zM:destination.z+interaction.origin.z},delta,{ground,key:bodyKey,body:{...from,...shape},bodies:personalSpace,
          query:{bodyRadiusM:residentRouteRadius({...from,...shape}),standingHeightM:shape.heightM,doors:openDoors??NO_OPEN_DOORS,surfaces:walkingSurfaces,acceptsFoot:region,
            grid:{originXM:transform.groupX,originZM:transform.groupZ,yawRad:transform.rotationY,stepM:.1524},maxNodes:3000,coarseSearch:{stepMultiplier:4,maxNodes:128}},policyToken:location,doors,planningFrame:planningBudget?{id:frame.clock.elapsedTime,budget:planningBudget}:undefined},interiorRoute.current);
        motion={position:{x:step.position.xM-interaction.origin.x,y:step.position.yM,z:step.position.zM-interaction.origin.z},rotationY:step.rotationY,moving:step.moving};
        routineRouteStatus=step.status;
        personalSpace.set(bodyKey,{...step.position,...shape,footprint:shape.footprint?{...shape.footprint,yawRad:step.rotationY}:undefined});
      }else if(interaction){
        cancelPlanning();
        // Missing movement authority must not erase a genuine household
        // member. Keep its body visible and in the all-body ledger, holding
        // accepted feet across clock changes; do not borrow another's claim.
        const held=heldResidentFoot(accepted,group.visible?{xM:group.position.x+interaction.origin.x,yM:group.position.y,zM:group.position.z+interaction.origin.z}:null,
          interiorRoute.current.expected,destination?{xM:destination.x+interaction.origin.x,yM:destination.y,zM:destination.z+interaction.origin.z}:null);
        if(held){
          interiorRoute.current.expected={...held};
          motion={position:{x:held.xM-interaction.origin.x,y:held.yM,z:held.zM-interaction.origin.z},rotationY:group.rotation.y,moving:false};
          if(shape&&personalSpace)personalSpace.set(bodyKey,{...held,...shape,footprint:shape.footprint?{...shape.footprint,yawRad:group.rotation.y}:undefined});
        }else motion=null;
      }else {cancelPlanning();motion=group.visible?{position:{x:group.position.x,y:group.position.y,z:group.position.z},rotationY:group.rotation.y,moving:false}:destination?{position:destination,rotationY:location.placement.rotationY,moving:false}:null;}
    }
    if(!plannedStreet&&!market&&!profiled&&personalSpace&&motion&&shape&&ground&&interaction){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.YieldWalk;}
      const desired={xM:motion.position.x+interaction.origin.x,yM:motion.position.y,zM:motion.position.z+interaction.origin.z};
      let from=yielded.current ?? personalSpace.get(bodyKey) ?? desired;
      // A different scheduled floor is a route request, never permission to
      // replace accepted feet. Profiled stairs retain their existing planner.
      if(shape.footprint)shape.footprint={...shape.footprint,yawRad:group.rotation.y};
      const body={...from,...shape}, reservation=actorCourtesySpace(personalSpace);
      // A public street may meet a real doorstep. The walking probe already
      // checks that step, slope, water and headroom; allow its 22cm step here.
      // Indoor courtesy remains on its source slab with the old 8cm limit.
      // Finishing the street leg leaves the accepted body at its frontage.
      // Keep ordinary exterior walking until it reaches its own current
      // ground floor; the real water/body/leaf probes still admit each step.
      const completingEntry=physicalStreet?.kind==='target'&&physicalStreet.departed&&physicalStreet.arrived
        &&location?.occ.id===physicalStreet.leg.occupantId&&location.occ.householdMemberId===physicalStreet.leg.memberId
        &&location.siteId==='wf-plot-'+figure.occ.burgId+'-'+physicalStreet.leg.toPlotId
        &&location.occ.stationsByHour[((Math.floor(sampledClock)%24)+24)%24]?.level===0
        &&Boolean(location.frame.floorLevels?.get(0)?.length)
        &&!residentLocationContainsFoot(location,from,interaction.origin);
      const yieldStepHeight=!location||completingEntry ? .22 : .08;
      // A person stopped beside another yielding resident makes room before
      // bodies touch. The physical map below still prevents a new collision.
      const underPressure=actorSpaceOverlaps(from,bodyKey,body,reservation);
      // Every scheduled translation goes through walking, even with no nearby
      // person. Otherwise an unopposed resident could cross walls or water.
      {
        const maxDrift=Math.max(2,Math.hypot(from.xM-desired.xM,from.zM-desired.zM));
        const probe=(point:ActorPoint,start:ActorPoint=from,budgetM=INTERIOR_WALK_METERS_PER_SECOND*Math.min(.1,Math.max(0,delta))):ActorPoint|null=>{
          if(Math.hypot(point.xM-desired.xM,point.zM-desired.zM)>maxDrift+1e-6)return null;
          if(location&&!completingEntry){
            const level=location.occ.stationsByHour[((Math.floor(sampledClock)%24)+24)%24]?.level;
            const floors=level===undefined?undefined:location.frame.floorLevels?.get(level);
            const local=worldOffsetToSiteLocal(point.xM-interaction.origin.x-location.placement.gx,point.zM-interaction.origin.z-location.placement.gz,location.placement.rotationY);
            const z=local.lz*-location.placement.doorZSign;
            // Indoor yielding stays on this building's actual source slab;
            // adjacent terrain is not a second room or an outdoor escape.
            if(!floors?.some(f=>Math.abs(local.lx-f.x)<=f.w/2&&Math.abs(z-f.z)<=f.d/2)){ordinarySlabRefused=true;return null;}
          }
          const walk=resolveGroundWaterWalk(ground,start,point,budgetM,{standingHeightM:shape.heightM},openDoors,walkingSurfaces,
            shape.footprint?{radiusM:shape.radiusM,footprint:shape.footprint}:undefined);
          if(Math.hypot(point.xM-start.xM,point.zM-start.zM)>.001
            &&Math.hypot(walk.xM-start.xM,walk.zM-start.zM)<.00001)ordinarySweepStopped=true;
          return walk.water.mode==='dry'&&Math.abs(walk.yM-start.yM)<=yieldStepHeight?{xM:walk.xM,yM:walk.yM,zM:walk.zM}:null;
        };
        const reached=yieldActorStep(from,desired,bodyKey,body,reservation,INTERIOR_WALK_METERS_PER_SECOND*Math.min(.1,Math.max(0,delta)),probe,personalSpace,yieldRoute.current,yieldStepHeight);
        const dx=reached.xM-from.xM,dz=reached.zM-from.zM,moving=Math.hypot(dx,dz)>1e-5;
        yielded.current=Math.hypot(reached.xM-desired.xM,reached.zM-desired.zM)>.015?reached:null;
        motion={...motion,position:{x:reached.xM-interaction.origin.x,y:reached.yM,z:reached.zM-interaction.origin.z},
          // Keep the measured facing while following a planned sidestep. Every
          // segment is still checked against current bodies and source solids.
          rotationY:yieldRoute.current.following?group.rotation.y:moving?Math.atan2(dx,dz):motion.rotationY,moving};
      }
      if(shape.footprint){
        // Translating safely does not grant room to swing a long body. Still
        // admit real turns, but do not rescan solids when either result would
        // preserve the same facing. Translation was checked above.
        if(!Number.isFinite(motion.rotationY)||!Object.is(motion.rotationY,group.rotation.y)){
          const feet={xM:motion.position.x+interaction.origin.x,yM:motion.position.y,zM:motion.position.z+interaction.origin.z};
          if(!canActorTurn(feet,bodyKey,{...feet,...shape},motion.rotationY,personalSpace)
            ||!canGroundBodyTurn(ground,feet,shape.heightM,shape.footprint,motion.rotationY,openDoors,walkingSurfaces))motion={...motion,rotationY:group.rotation.y};
        }
        shape.footprint={...shape.footprint,yawRad:motion.rotationY};
      }
      personalSpace.set(bodyKey,{xM:motion.position.x+interaction.origin.x,yM:motion.position.y,zM:motion.position.z+interaction.origin.z,...shape,yielding:underPressure||yielded.current!==null});
    } else if(!plannedStreet&&!market&&!profiled&&personalSpace){personalSpace.delete(bodyKey);yielded.current=null;yieldRoute.current={};}
    if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.Placement;}
    // A model waiting for measured anatomy cannot overwrite an earlier
    // representation's accepted feet with its freshly sampled destination.
    if(!market&&retained&&interaction&&!shape)motion={position:{x:retained.xM-interaction.origin.x,y:retained.yM,
      z:retained.zM-interaction.origin.z},rotationY:retained.yawRad,moving:false};
    applyInteriorOccupantMotion(group, motionRef, motion, delta,
      interaction?.residentLife?.readObservation()?.sourceIdentity ?? ground,
      interaction?.origin.x, interaction?.origin.z);
    if(!market&&routineTarget&&priorRoutineFeet&&motion&&interaction&&shape){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.RoutineLog;}
      const acceptedFeet={xM:group.position.x+interaction.origin.x,yM:group.position.y,zM:group.position.z+interaction.origin.z};
      const remaining=Math.hypot(acceptedFeet.xM-routineTarget.xM,acceptedFeet.yM-routineTarget.yM,acceptedFeet.zM-routineTarget.zM);
      const moved=Math.hypot(acceptedFeet.xM-priorRoutineFeet.xM,acceptedFeet.yM-priorRoutineFeet.yM,acceptedFeet.zM-priorRoutineFeet.zM);
      const stamp=`${location?.siteId??'street'}:${Math.floor(sampledClock)}:${physicalStreet?.kind==='target'?physicalStreet.departed?'departed':'waiting':''}`;
      let stalled=routineStallDiagnostic.current;
      if(!stalled||stalled.stamp!==stamp)routineStallDiagnostic.current=stalled={stamp,seconds:0,reported:false};
      stalled.seconds=remaining>.5&&moved<.00001?stalled.seconds+Math.min(.1,Math.max(0,delta)):0;
      // One event per resident/source hour after three sustained seconds. The
      // existing bounded Dev Menu log owns the receipt; no per-frame logging.
      if(stalled.seconds>=3&&!stalled.reported){
        stalled.reported=true;
        appendDebugLog('resident-route','A resident is waiting away from their scheduled destination.',{
          residentKey:figure.key,name:figure.occ.name,memberId:figure.occ.householdMemberId,
          clock:sampledClock,siteId:location?.siteId,controller:profiled?'private-room':'ordinary',
          acceptedFeet,target:routineTarget,remainingM:remaining,ordinarySlabRefused,ordinarySweepStopped,streetRouteBlocked,
          // Capture the actual measured detailed body and current effective
          // leaves at this refusal, rather than substituting a crowd archetype.
          body:{...acceptedFeet,...shape,footprint:shape.footprint?{...shape.footprint,yawRad:group.rotation.y}:undefined},
          sourceObservation:interaction.residentLife?.readObservation(),effectiveOpenDoors:[...(openDoors??[])],
          destinationFloorCount:location?.frame.floorLevels?.get(location.occ.stationsByHour[((Math.floor(sampledClock)%24)+24)%24]?.level??0)?.length??0,
          planner:structuredClone((plannedStreet?streetRoute.current.route:interiorRoute.current).diagnostics),
          routeStatus:routineRouteStatus,hasPath:!!(plannedStreet?streetRoute.current.route:interiorRoute.current).points?.length,
          streetProgress:physicalStreet?.kind==='target'?{nextWaypointIndex:physicalStreet.cursor.nextWaypointIndex,
            pointCount:physicalStreet.leg.route.length,from:physicalStreet.leg.fromPlotId,to:physicalStreet.leg.toPlotId,
            departed:physicalStreet.departed,arrived:physicalStreet.arrived}:physicalStreet?.kind,
          planning:!!(plannedStreet?streetRoute.current.route:interiorRoute.current).pending,
          failedProposal:!!(plannedStreet?streetRoute.current.route:interiorRoute.current).failureFingerprint});
      }
    }
    if(motion&&interaction&&shape){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.Ledger;}
      // Goods trips keep their existing reducer acknowledgement boundary. A
      // pending rendered step cannot become another model's committed arrival.
      residentPoses?.accept(figure.key,market?{...market.position,yawRad:market.facingY??retained?.yawRad??group.rotation.y}
        :{xM:group.position.x+interaction.origin.x,yM:group.position.y,zM:group.position.z+interaction.origin.z,yawRad:group.rotation.y},
        market?{streetRoute:null}:physicalStreet?.kind==='target'?{streetRoute:physicalStreet.cursor,blocked:ordinarySlabRefused||ordinarySweepStopped||streetRouteBlocked}
          :physicalStreet?.kind==='refused'?{blocked:true}:undefined);
      poseJoined.current=true;
    }
    if(shape&&interaction?.marketLife&&ground&&group.visible){
      if(phaseStart>=0){phaseStart=cutResidentWorkPhase(phase,phaseStart);phase=ResidentWorkPhase.MarketPrep;}
      interaction.marketLife.prepare(figure.occ.burgId,()=>livePick.current(),{xM:group.position.x+interaction.origin.x,yM:group.position.y,zM:group.position.z+interaction.origin.z,...shape},walkingSurfaces);
    }
    } finally {
      if(phaseStart>=0)cutResidentWorkPhase(phase,phaseStart);
      endWorld3DWork('gameplay: resident movement', _occActorT0);
    }
    motionRef.current.poseAfterAdmission?.(frame, delta);
  });


  return (
    // Preserve the stable person key on the persistent Three group so scene
    // lifecycle checks can audit visibility without guessing body geometry.
    <group
      ref={groupRef}
      name={`residentInterior:${figure.key}`}
      visible={false}
      onPointerOver={select ? (event: ThreeEvent<PointerEvent>) => {
        // This same resident consumes the primary click. Stop the hover at
        // its body too, so a hearth behind it cannot advertise the wrong action.
        // R3F also clears farther hovered objects when propagation stops.
        if (!readSelectable()) return;
        event.stopPropagation();
        bodyHovered.current = true;
        document.body.style.cursor = 'pointer';
      } : undefined}
      onPointerOut={select ? () => {
        if (!bodyHovered.current) return;
        bodyHovered.current = false;
        if (document.body.style.cursor === 'pointer') document.body.style.cursor = 'auto';
      } : undefined}
      onPointerDown={select ? (event: ThreeEvent<PointerEvent>) => {
        clearBodyTap.current();
        if (event.button !== 0 || !readSelectable()) return;
        // A square pan started on Ned and opened his card before the drag.
        // Claim the body over objects behind it, but wait for a completed tap.
        event.stopPropagation();
        bodyTap.current.begin(event);
        const move = (pointer: PointerEvent) => bodyTap.current.move(pointer);
        const interrupt = (pointer: PointerEvent) => {
          if (pointer.isPrimary === false || pointer.button !== 0) clearBodyTap.current();
        };
        const cancel = () => clearBodyTap.current();
        // Only the held body installs listeners. Hundreds of idle residents
        // must not each add another per-move callback to the slow town scene.
        clearBodyTap.current = () => {
          bodyTap.current.cancel();
          window.removeEventListener('pointermove', move, true);
          window.removeEventListener('pointerdown', interrupt, true);
          window.removeEventListener('pointerup', cancel);
          window.removeEventListener('pointercancel', cancel);
          window.removeEventListener('blur', cancel);
          clearBodyTap.current = () => {};
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerdown', interrupt, true);
        window.addEventListener('pointerup', cancel);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('blur', cancel);
      } : undefined}
      onPointerUp={select ? (event: ThreeEvent<PointerEvent>) => {
        const tapped = bodyTap.current.finish(event);
        clearBodyTap.current();
        if (!tapped) return;
        event.stopPropagation();
        // Moving residents can lose contact while the pointer is held.
        if (!readSelectable()) return;
        select();
      } : undefined}
    >
      <OccupantFigure
        occupantId={figure.occ.id}
        ageBand={figure.occ.ageBand}
        race={figure.occ.race}
        position={[0, 0, 0]}
        motionRef={motionRef}
        driveAfterAdmission
        onBodySpace={receiveBody}
      />
      <InteriorOccupantNameplate occupant={figure.occ} onSelect={select} readVisible={() => groupRef.current?.visible ?? false}
        readHeight={() => personalBody.current?.heightM}
        readSelectable={readSelectable} />
    </group>
  );
};

/**
 * Flatten the loaded chunks into one entry per baked occupant, in scene space.
 * Mirrors InteriorLights.collectInteriorLighting: chunk origin → scene, then the
 * site's (localX, localZ) added to build each building group's placement.
 */
const figureCache = new WeakMap<LoadedChunk[], { origin: SceneOrigin; figures: FlatFigure[] }>();
export function collectInteriorOccupants(
  loaded: LoadedChunk[],
  origin: SceneOrigin,
): FlatFigure[] {
  const cached = figureCache.get(loaded);
  if (cached && cached.origin === origin) return cached.figures;
  const figures = buildInteriorOccupants(loaded, origin);
  figureCache.set(loaded, { origin, figures });
  return figures;
}
function buildInteriorOccupants(
  loaded: LoadedChunk[],
  origin: SceneOrigin,
): FlatFigure[] {
  const out: FlatFigure[] = [];
  const figuresByResident = new Map<string, FlatFigure>();
  // Sort before claiming duplicate member keys so chunk stream arrival order
  // cannot change which authored packet wins during deterministic replay.
  const orderedChunks = [...loaded].sort(
    (left, right) => left.cx - right.cx || left.cy - right.cy,
  );
  for (const chunk of orderedChunks) {
    const o = chunkOriginWorld(chunk.cx, chunk.cy);
    const chunkScene = worldToScene(o.x, o.y, origin); // chunk-local frame origin
    const orderedSites = [...chunk.bundle.sites].sort((left, right) =>
      left.id.localeCompare(right.id),
    );
    for (const s of orderedSites) {
      if (!s.occupants || s.occupants.length === 0) continue;
      const placement: SitePlacement = {
        gx: chunkScene.x + s.localX,
        gz: chunkScene.z + s.localZ,
        rotationY: s.rotationY ?? 0,
        doorZSign: s.doorZSign ?? -1,
      };
      const frame: OccupantFrame = {
        widthFt: s.interiorWidthFt ?? 0,
        depthFt: s.interiorDepthFt ?? 0,
        originXFt: s.interiorOriginXFt,
        originYFt: s.interiorOriginYFt,
        floorLevels: sourceFloorLevels(s.parts??[]),
      };
      for (const occ of s.occupants) {
        const stableResidentKey =
          occ.burgId !== undefined && occ.householdMemberId !== undefined
            ? residentIdentityKey(occ.burgId, occ.householdMemberId)
            : undefined;
        // A household may be referenced by more than one building packet.
        // Keep one deterministic body for its stable person identity.
        const existing = stableResidentKey ? figuresByResident.get(stableResidentKey) : undefined;
        const figure: FlatFigure = {
          siteId: s.id,
          parts: s.parts,
          key: stableResidentKey ?? `${s.localX}:${s.localZ}:${occ.id}`,
          occ,
          placement,
          frame,
          surfaceY: s.surfaceY,
          // Prefer the exact endpoint baked by frontDoorForPlot. Older packets
          // keep the matching wall-center convention as a compatibility tail.
          doorPosition:
            s.frontDoorOffsetX !== undefined &&
            s.frontDoorOffsetZ !== undefined
              ? {
                  x: placement.gx + s.frontDoorOffsetX,
                  y: s.surfaceY,
                  z: placement.gz + s.frontDoorOffsetZ,
                }
              : occupantDoorScenePosition(frame, placement, s.surfaceY),
        };
        if (existing) {
          // Retain a second destination, not a second body. Repeated chunk
          // copies of the same building cannot add another location.
          existing.locations ??= [{...existing}];
          if (!existing.locations.some(location => location.siteId === figure.siteId)) existing.locations.push(figure);
        } else {
          if (stableResidentKey) figuresByResident.set(stableResidentKey, figure);
          out.push(figure);
        }
      }
    }
  }
  return out;
}

/**
 * Live interior-occupant layer. Re-flattens the occupant set only when the
 * loaded-chunk set changes; each mounted actor samples the fractional clock on
 * render frames. Members OUT this hour stay mounted but their group is hidden.
 */
const InteriorOccupants: React.FC<{
  loaded: LoadedChunk[];
  origin: SceneOrigin;
  ground?: GroundWorld | null;
  bodyOwners?: React.MutableRefObject<ReadonlySet<string>>;
  walkingSurfaces?: GroundWalkSurfaces;
  /** Live accepted feet only; a saved position or pending destination is not arrival. */
  readFootfall?: () => AvatarFootfall | null;
}> = ({ loaded, origin, ground, bodyOwners, walkingSurfaces, readFootfall }) => {
  const interaction=React.useContext(GroundFurnishingContext);
  const residentPoses=React.useContext(ResidentPoseContext);
  // The mutable clock drives both body-budget ownership and per-frame motion
  // without waiting for an integer-hour React context render.
  const clockRef = useInteriorClockRef();
  // Nearby people share a cooperative planning allowance for each render
  // frame. A separate allowance per person would multiply camera stalls.
  const previewPlanningBudget=useMemo(()=>createResidentPlanningFrameBudget(),[]);
  const planningBudget=interaction?.residentLife?.planningBudget??previewPlanningBudget;
  // Static-per-chunk-set figure list (no per-frame rebuild). The key changes
  // only when chunks stream in/out; origin is frozen for the session.
  const figures = useMemo(
    () => collectInteriorOccupants(loaded, origin),
    // A new immutable packet array can refresh a saved person without changing
    // chunk coordinates. Do not retain an older figure collection in that case.
    [loaded, origin],
  );
  const streetMotion = useMemo(() => createResidentStreetSampler(ground, loaded, origin), [ground, loaded, origin]);
  // A coarse humanoid-sized sphere is only a detail-budget hint. Real body
  // bounds, source motion, walls and contact admission remain authoritative.
  const bodyView = useMemo(() => ({frustum: new Frustum(), matrix: new Matrix4(),
    sphere: new Sphere(new Vector3(), 1.5)}), []);

  // Nearby-body gate, ticked at 2 Hz with enter/exit hysteresis. Current source
  // stations/commutes supply candidate positions; accepted player feet anchor
  // selection without turning camera motion into a resident departure.
  const [nearKeys, setNearKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useLayoutEffect(() => {
    if (!bodyOwners) return;
    bodyOwners.current = nearKeys;
    return () => { if (bodyOwners.current === nearKeys) bodyOwners.current = new Set(); };
  }, [bodyOwners, nearKeys]);
  const sinceCheck = useRef(1);
  const sincePrep = useRef(0);
  useFrame(({ camera }, delta) => {
    const _occSelectT0 = beginWorld3DWork();
    try {
    // Throttle market-life preparation and resident body scanning so large towns do not pay ~6 ms every frame.
    sincePrep.current += delta;
    if (sincePrep.current >= 0.15) {
      sincePrep.current = 0;
      interaction?.marketLife?.stepPreparation();
    }
    sinceCheck.current += delta;
    if (sinceCheck.current < 1.0) return;
    sinceCheck.current = 0;
    bodyView.frustum.setFromProjectionMatrix(
      bodyView.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem, camera.reversedDepth,
    );
    setNearKeys((prev) => {
      const sampledClock = readInteriorActorClock(clockRef);
      const foot = readFootfall?.();
      const player = foot ? {x:foot.xM-origin.x,y:foot.yM,z:foot.zM-origin.z} : undefined;
      const next = selectResidentBodiesForTick(figures, camera.position, prev, player, {
        marketPosition: (f) => {
          const market = f.occ.householdMemberId
            ? interaction?.marketLife?.read(f.occ.burgId, f.occ.householdMemberId) : null;
          return market ? {x:market.position.xM-origin.x,y:market.position.yM,z:market.position.zM-origin.z} : null;
        },
        retainedPosition: (f) => {
          const retained = residentPoses?.read(f.key);
          return retained ? {x:retained.xM-origin.x,y:retained.yM,z:retained.zM-origin.z} : null;
        },
        location: (f) => residentLocationAtClock(f, sampledClock),
        indoorMotion: (location) => occupantMotionAtClock(location.occ, sampledClock,
          location.frame, location.placement, location.surfaceY, location.doorPosition),
        streetMotion: bodyOwners ? (f) => streetMotion(f.key, sampledClock) : undefined,
        inView: (position) => {
          bodyView.sphere.center.set(position.x, position.y + 1, position.z);
          return bodyView.frustum.intersectsSphere(bodyView.sphere);
        },
      });

      // Preserve the Set object when membership is unchanged. This prevents a
      // 2 Hz distance check from causing an otherwise identical React render.
      const changed =
        next.size !== prev.size || [...next].some((key) => !prev.has(key));
      return changed ? next : prev;
    });
    } finally {
      endWorld3DWork('gameplay: resident body selection', _occSelectT0);
    }
  });

  if (figures.length === 0) return null;

  return (
    <>
      {figures.map((f) => {
        if (!nearKeys.has(f.key)) return null; // beyond body radius
        return (
          <InteriorOccupantActor key={f.key} figure={f} clockRef={clockRef} streetMotion={bodyOwners ? streetMotion : undefined} ground={ground} walkingSurfaces={walkingSurfaces} planningBudget={planningBudget} />
        );
      })}
    </>
  );
};

export default InteriorOccupants;
