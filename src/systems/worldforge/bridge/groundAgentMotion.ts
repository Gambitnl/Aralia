/**
 * @file groundAgentMotion.ts — agent motion in the 3D GROUND-METERS frame.
 *
 * The ground-meters analogue of `townMotionSnapshotAt`: it answers "where, in the
 * ground world's meter frame, is every townsperson at fractional clock H — and are
 * they walking?". `townMotionSnapshotAt` produces street-interpolated positions in
 * the town plan's FEET frame; this converts them to ground meters (offset from the
 * artifact's NW origin, the same `(coordFt - bounds) * FEET_TO_METERS` mapping the
 * static occupant/figure placement uses), so a 3D scene can animate commuters
 * walking between buildings against the live game clock.
 *
 * Physical controllers can also read the complete fitted-door commute through
 * groundResidentCommuteAt. Its untrimmed corners use this same coordinate frame;
 * the accepted-body owner still controls progress, source identity and arrival.
 *
 * Pure + deterministic. The R3F scene consumes this per-frame (or per clock tick);
 * it owns no rendering and no time source.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 00:08:16
 * Dependents: components/World3D/GroundAgents.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/World3DWrapper.tsx, components/World3D/agentInstanceMatrices.ts, components/World3D/crowdInstancePlan.ts, components/World3D/residentDoorUse.ts, components/World3D/residentPoseLedger.ts, components/World3D/residentStreetMotion.ts, components/World3D/residentStreetPlacement.ts, components/World3D/residentStreetProgress.ts, components/World3D/residentWorldOwner.ts, components/World3D/streetOwnedAgents.ts, components/World3D/useResidentMarketLife.ts, systems/combat/worldScenario/worldBattleScenario.ts, systems/worldforge/townsim/residentPhysicalState.ts, systems/worldforge/travel/localGroundJourney.ts
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { townMotionSnapshotAt, townCommuteLegAtClock, registerErrandGroups } from '../roster/townSnapshot';
import { buildStreetGraph, type StreetGraph } from '../roster/agentPath';
import type { TownPlan } from '../artifacts';
import type { TownRoster } from '../roster/types';
import type { ActivityKind } from '../roster/occupantSchedule';
import { groundSurfaceY, type GroundWorld } from './groundChunkLoader';
import { WORLD3D_CONFIG } from '../../world3d/config';

// Town plans are immutable generated artifacts, so their street topology is
// stable for the lifetime of the plan object. The 3D agent loop runs several
// times per second; retaining this derived graph prevents that loop from
// projecting every plot against every street again while preserving the same
// routing inputs. Scheduled route reuse remains owned by townSnapshot.
const streetGraphByPlan = new WeakMap<TownPlan, StreetGraph>();

function streetGraphForPlan(plan: TownPlan): StreetGraph {
  const cached = streetGraphByPlan.get(plan);
  if (cached) return cached;

  const graph = buildStreetGraph(plan);
  streetGraphByPlan.set(plan, graph);
  return graph;
}

/** The one street graph a town's motion uses: the bake's graph when the
 * ground world carries it, else the cached graph for the plan. Callers that
 * read legs (the door sampler, GG-601) must use this same object, because the
 * per-person route cache in townSnapshot is keyed on it. */
export function streetGraphForTown(town: { plan: TownPlan; streetGraph?: StreetGraph }): StreetGraph {
  return town.streetGraph ?? streetGraphForPlan(town.plan);
}

const FEET_TO_METERS = 0.3048;

/** Shared physical progress belongs to the town motion owner, so persistence
 * and navigation need no dependency on a drawing component. */
export interface ResidentStreetCursor {
  sourceKey:string;
  /** One past the last point records accepted street arrival. It survives the
   * subsequent indoor step; this never establishes room/furniture arrival. */
  nextWaypointIndex:number;
}

export interface GroundResidentCommute {
  occupantId: number;
  memberId: string;
  fromPlotId: number;
  toPlotId: number;
  legHour: number;
  elapsedHours: number;
  departureDelayHours: number;
  departed: boolean;
  route: readonly Readonly<{xM:number;zM:number}>[];
}

// The fitted route and artifact origin are immutable. Convert each polyline
// once per ground source, rather than allocating every corner for each body
// frame. A StageB source copy may rebuild this small cache, never its progress.
export type ResidentStreetSource = Pick<GroundWorld,'rosters'|'townPlans'|'boundsFeet'>;
const groundCommuteRoutes = new WeakMap<ResidentStreetSource, WeakMap<object, GroundResidentCommute['route']>>();

/** Read this exact household member's complete street request in accepted-feet
 * coordinates. Clock sampling must not trim an unvisited exit or street bend.
 * The shared physical owner supplies source/day identity and stores the cursor;
 * this adapter neither moves a person nor claims they entered a building. */
export function groundResidentCommuteAt(
  ground: GroundWorld, burgId: number, memberId: string, clock: number,
): GroundResidentCommute | null {
  return residentCommuteAtSource(ground,burgId,memberId,clock);
}

/** The historical cache retains only these source facts, never the terrain or
 * another body/position store. Keep the public ground API unchanged. */
function residentCommuteAtSource(
  ground: ResidentStreetSource, burgId: number, memberId: string, clock: number,
): GroundResidentCommute | null {
  const bounds=ground.boundsFeet;
  if(!memberId||!Number.isFinite(clock)||!bounds||![bounds.x,bounds.y].every(Number.isFinite))return null;
  const towns=ground.townPlans?.filter(t=>t.burgId===burgId)??[];
  const rosters=ground.rosters?.filter(r=>r.burgId===burgId)??[];
  if(towns.length!==1||rosters.length!==1)return null;
  const people=rosters[0].occupants.filter(p=>p.householdMemberId===memberId);
  if(people.length!==1)return null;
  const person=people[0],graph=streetGraphForTown(towns[0]);
  // A replayed source has no runtime errand-slot cache. Rebuild the same
  // deterministic group allocation before deriving any historical corner.
  registerErrandGroups(graph,rosters[0].occupants);
  const leg=townCommuteLegAtClock(graph,person,clock);
  if(!leg||!leg.route.every(p=>p.length===2&&p.every(Number.isFinite)))return null;
  let routes=groundCommuteRoutes.get(ground);
  if(!routes){routes=new WeakMap();groundCommuteRoutes.set(ground,routes);}
  let route=routes.get(leg.route);
  if(!route){
    route=Object.freeze(leg.route.map(p=>Object.freeze({xM:(p[0]-bounds.x)*FEET_TO_METERS,zM:(p[1]-bounds.y)*FEET_TO_METERS})));
    routes.set(leg.route,route);
  }
  return {occupantId:person.id,memberId,fromPlotId:leg.fromPlotId,toPlotId:leg.toPlotId,
    legHour:leg.legHour,elapsedHours:leg.elapsedHours,departureDelayHours:leg.departureDelayHours,
    departed:leg.departed,route};
}

/** Supplied by the existing loaded-source/game-clock owner. Navigation never
 * invents a source fingerprint or uses wall time to advance a resident. */
export interface ResidentStreetObservation {
  sourceIdentity:string;observedAt:string;
  /** Only the admitted source owner supplies these historical fingerprints.
   * They permit exact route revalidation, never a new path or a cursor reset. */
  compatibleRouteSources?:Readonly<Record<number,readonly string[]>>;
}

/** Runtime source context only: the owner must reproduce the full archived hash
 * before attaching it. JSON/cloned observations cannot carry this capability.
 * No position, progress or route is stored here; each original leg is derived
 * again from its historical roster/plan and checked against the complete key. */
const verifiedStreetHistory=new WeakMap<NonNullable<ResidentStreetObservation['compatibleRouteSources']>,Map<string,ResidentStreetSource>>();
export function retainVerifiedResidentStreetSource(compatibility:NonNullable<ResidentStreetObservation['compatibleRouteSources']>,signature:string,source:ResidentStreetSource):void {
  let history=verifiedStreetHistory.get(compatibility);if(!history){history=new Map();verifiedStreetHistory.set(compatibility,history);}
  history.set(signature,structuredClone(source));
}
export function forgetResidentStreetHistory(compatibility:ResidentStreetObservation['compatibleRouteSources']):void {
  if(compatibility)verifiedStreetHistory.delete(compatibility);
}

type StreetRequest={sourceKey:string;startedAt:number;leg:GroundResidentCommute};
const streetRequestsByGround=new WeakMap<GroundWorld,Map<string,StreetRequest>>();

/** Retain an unfinished original journey through midnight, newer duties and a
 * saved cursor. The key binds its original game date, household and complete
 * fitted route to the owning ground fingerprint. Rebuilding against different
 * source corners refuses rather than resetting progress to today's schedule.
 * Keys contain the canonical corners so no extra hash or route database can
 * silently choose a different path; a bounded cache avoids per-frame parsing. */
export function groundResidentStreetRequest(
  ground:GroundWorld,burgId:number,memberId:string,observation:ResidentStreetObservation,
  cursor?:ResidentStreetCursor,
): {kind:'ready';sourceKey:string;leg:GroundResidentCommute}|{kind:'absent'}|{kind:'refused';reason:string} {
  const now=Date.parse(observation.observedAt);
  if(!observation.sourceIdentity||!Number.isFinite(now))return {kind:'refused',reason:'unresolved-source-clock'};
  let cache=streetRequestsByGround.get(ground);
  if(!cache){cache=new Map();streetRequestsByGround.set(ground,cache);}
  const keyFor=(leg:GroundResidentCommute,startedAt:number,sourceIdentity=observation.sourceIdentity)=>JSON.stringify([
    1,sourceIdentity,burgId,memberId,new Date(startedAt).toISOString(),
    leg.fromPlotId,leg.toPlotId,leg.route,
  ]);
  const remember=(request:StreetRequest)=>{
    if(cache!.size>=256)cache!.delete(cache!.keys().next().value!);
    cache!.set(request.sourceKey,request);return request;
  };
  const readOld=(sourceKey:string):StreetRequest|null=>{
    const remembered=cache!.get(sourceKey);
    if(remembered&&remembered.startedAt<=now&&sourceKey.startsWith(JSON.stringify([1,observation.sourceIdentity,burgId,memberId]).slice(0,-1)+','))return remembered;
    let fields:unknown;
    try{fields=JSON.parse(sourceKey);}catch{return null;}
    if(!Array.isArray(fields)||fields.length!==8||fields[0]!==1||typeof fields[1]!=='string'
      ||fields[2]!==burgId||fields[3]!==memberId||typeof fields[4]!=='string')return null;
    const historical=observation.compatibleRouteSources?.[burgId];
    if(fields[1]!==observation.sourceIdentity&&(!Array.isArray(historical)||!historical.includes(fields[1])))return null;
    const startedAt=Date.parse(fields[4]),date=new Date(startedAt);
    if(!Number.isFinite(startedAt)||startedAt>now)return null;
    const clock=date.getUTCHours()+date.getUTCMinutes()/60+date.getUTCSeconds()/3600;
    let leg=groundResidentCommuteAt(ground,burgId,memberId,clock);
    // A schedule correction may move an errand slot. It cannot rewrite an
    // unfinished path: derive that exact path from a fully verified old source.
    if(!leg||keyFor(leg,startedAt,fields[1])!==sourceKey){
      const old=observation.compatibleRouteSources&&verifiedStreetHistory.get(observation.compatibleRouteSources)?.get(fields[1]);
      const person=(s:ResidentStreetSource)=>s.rosters.filter(r=>r.burgId===burgId).flatMap(r=>r.occupants.filter(p=>p.householdMemberId===memberId));
      const currentPeople=person(ground),oldPeople=old?person(old):[];
      if(!old||ground.rosters.filter(r=>r.burgId===burgId).length!==1||ground.townPlans?.filter(t=>t.burgId===burgId).length!==1
        ||JSON.stringify(old.boundsFeet)!==JSON.stringify(ground.boundsFeet)||currentPeople.length!==1||oldPeople.length!==1
        ||currentPeople[0].id!==oldPeople[0].id||currentPeople[0].name!==oldPeople[0].name||currentPeople[0].homePlotId!==oldPeople[0].homePlotId)return null;
      leg=residentCommuteAtSource(old,burgId,memberId,clock);
    }
    // Every original corner/date/member must still match, including after a
    // cache hit. History grants neither physical clearance nor staffed work.
    if(!leg||keyFor(leg,startedAt,fields[1])!==sourceKey)return null;
    return remember({sourceKey,startedAt,leg});
  };
  const currentDate=new Date(now),clock=currentDate.getUTCHours()+currentDate.getUTCMinutes()/60+currentDate.getUTCSeconds()/3600;
  let chosen:StreetRequest|undefined;
  if(cursor){
    const old=readOld(cursor.sourceKey);
    if(!old||!Number.isInteger(cursor.nextWaypointIndex)||cursor.nextWaypointIndex<0||cursor.nextWaypointIndex>old.leg.route.length)
      return {kind:'refused',reason:'incompatible-original-leg'};
    chosen=old;
    // An unvisited bend has priority over a newer schedule. Only a terminal
    // receipt, created from accepted last-point contact, permits a new leg.
    if(cursor.nextWaypointIndex<old.leg.route.length){
      const elapsedHours=(now-old.startedAt)/3600000;
      return {kind:'ready',sourceKey:old.sourceKey,leg:{...old.leg,elapsedHours,departed:elapsedHours>=old.leg.departureDelayHours}};
    }
  }
  const leg=groundResidentCommuteAt(ground,burgId,memberId,clock);
  if(leg){
    // Schedules start on whole game hours. Sub-second clock precision must
    // not create another journey key after the same leg completed indoors.
    const start=new Date(now);start.setUTCMinutes(0,0,0);
    start.setUTCHours(start.getUTCHours()-Math.floor(leg.elapsedHours));
    const startedAt=start.getTime();
    // A qualified station/source revision is not another commute. readOld
    // already revalidated this exact historical route against the new ground;
    // preserve its completed cursor until a genuinely different dated leg.
    const sameOriginalLeg=chosen&&chosen.startedAt===startedAt
      &&chosen.leg.fromPlotId===leg.fromPlotId&&chosen.leg.toPlotId===leg.toPlotId
      &&JSON.stringify(chosen.leg.route)===JSON.stringify(leg.route);
    // A changed same-hour (or older) intention cannot replay a completed walk.
    // Keep its accepted terminal receipt until a genuinely later leg begins.
    if(!sameOriginalLeg&&(!chosen||startedAt>chosen.startedAt)){
      const sourceKey=keyFor(leg,startedAt);
      chosen=cache.get(sourceKey)??remember({sourceKey,startedAt,leg});
    }
  }
  if(!chosen)return {kind:'absent'};
  const elapsedHours=(now-chosen.startedAt)/3600000;
  return {kind:'ready',sourceKey:chosen.sourceKey,leg:{...chosen.leg,elapsedHours,departed:elapsedHours>=chosen.leg.departureDelayHours}};
}

/** A townsperson positioned in the 3D ground-meters frame, possibly mid-walk. */
export interface GroundAgentMotion {
  burgId: number;
  occupantId: number;
  name: string;
  /** Ground meters from the artifact NW origin (same frame as GroundOccupantSite). */
  xM: number;
  zM: number;
  /** True while walking a street route between two plots. */
  moving: boolean;
  /** True when outside a building (walking, or at an errand place). The street
   *  crowd draws only these people; the rest are inside (NPC life, 2026-11-02). */
  outdoors: boolean;
  /** Ground meters of the point an errand group faces, when at one. */
  faceXM?: number;
  faceZM?: number;
  activity: ActivityKind;
}

/** Artifact window origin in town/plan FEET (i.e. `local.bounds`). */
export interface BoundsFeet {
  x: number;
  y: number;
}

/**
 * Every townsperson's ground-meter position (and walking flag) at fractional
 * `clock`. Pass a prebuilt `graph` to avoid rebuilding the street graph each call
 * (it depends only on the plan); omitted, it is derived from the plan.
 */
export function groundTownAgentsAt(
  burgId: number,
  plan: TownPlan,
  roster: TownRoster,
  boundsFeet: BoundsFeet,
  clock: number,
  graph: StreetGraph = buildStreetGraph(plan),
  /** outdoorsOnly: only people outside a building (the street crowd). */
  options: { outdoorsOnly?: boolean } = {},
): GroundAgentMotion[] {
  // The 3D crowd walks everyone at the measured speed (NPC life, 2026-11-02).
  return townMotionSnapshotAt(plan, graph, roster, clock, { measuredWalk: true, outdoorsOnly: options.outdoorsOnly }).map((a) => ({
    burgId,
    occupantId: a.occupantId,
    name: a.name,
    xM: (a.x - boundsFeet.x) * FEET_TO_METERS,
    zM: (a.y - boundsFeet.y) * FEET_TO_METERS,
    moving: a.moving,
    outdoors: a.outdoors,
    ...(a.faceX !== undefined && a.faceY !== undefined
      ? { faceXM: (a.faceX - boundsFeet.x) * FEET_TO_METERS, faceZM: (a.faceY - boundsFeet.y) * FEET_TO_METERS }
      : {}),
    activity: a.activity,
  }));
}

/**
 * Every townsperson across ALL towns in a ground world, positioned in ground
 * meters at fractional `clock`. The single call a 3D scene makes per frame/tick:
 * pairs each `townPlans` entry with its roster (by burgId) and flattens. Returns
 * `[]` when the ground world lacks the agent-motion inputs (e.g. a mocked world).
 */
export function allGroundAgentsAt(ground: GroundWorld, clock: number, options: { outdoorsOnly?: boolean } = {}): GroundAgentMotion[] {
  if (!ground.townPlans || !ground.boundsFeet) return [];
  const bounds = ground.boundsFeet;
  const out: GroundAgentMotion[] = [];
  for (const { burgId, plan, streetGraph } of ground.townPlans) {
    const roster = ground.rosters.find((r) => r.burgId === burgId);
    if (!roster) continue;
    out.push(...groundTownAgentsAt(burgId, plan, roster, bounds, clock, streetGraphForTown({ plan, streetGraph }), options));
  }
  return out;
}

/** An agent resolved to 3D-scene-ready coordinates (the R3F mesh-layer input). */
export interface GroundAgentSceneNode extends GroundAgentMotion {
  /** Pseudo-grid position (ground meters ÷ METERS_PER_CELL) — the same transform
   *  every static ground site uses, so figures land exactly where occupants do. */
  gridX: number;
  gridY: number;
  /** Terrain surface height (scene Y meters) at the agent's position. */
  surfaceY: number;
  /** Parametric body height (meters) from `generateBody`, when supplied — lets
   *  figures vary (tall/short) instead of a uniform box. */
  bodyHeightM?: number;
  /** Parametric body width (meters, shoulder span) from `generateBody`. */
  bodyWidthM?: number;
}

/** Per-occupant parametric body dims (meters), keyed by occupant id. */
export type AgentBodyDims = Map<number, { heightM: number; widthM: number }>;

/**
 * Every townsperson across the ground world, resolved to scene-ready coordinates
 * at fractional `clock`: pseudo-grid X/Y (the established `pseudoGrid` transform)
 * plus the sampled terrain `surfaceY`, so figures stand on the ground. This is the
 * exact per-frame input a `<GroundAgents>` InstancedMesh layer consumes — the last
 * pure rung before R3F meshes. Pure + deterministic (sampling reads static terrain).
 */
export function groundAgentScenePositions(
  ground: GroundWorld,
  clock: number,
  /** Optional per-occupant parametric body dims (from `generateBody`) so figures
   *  render at their real height/build instead of a uniform box. */
  bodies?: AgentBodyDims,
  /** outdoorsOnly: skip people inside buildings (the street crowd draws only
   *  outdoor people, and the terrain sample is the costly part of a pass). */
  options: { outdoorsOnly?: boolean; retainOccupant?:(burgId:number,occupantId:number)=>boolean } = {},
): GroundAgentSceneNode[] {
  const mpc = WORLD3D_CONFIG.METERS_PER_CELL;
  // A delayed physical street owner can outlive the schedule's predicted
  // arrival. Filter before terrain sampling; unrelated indoor people stay out
  // of the costly crowd pass. This retains a person, never grants movement.
  const agents = allGroundAgentsAt(ground, clock, {outdoorsOnly:options.outdoorsOnly&&!options.retainOccupant})
    .filter(a=>!options.outdoorsOnly||a.outdoors||options.retainOccupant?.(a.burgId,a.occupantId));
  return agents.map((a) => {
    const body = bodies?.get(a.occupantId);
    return {
      ...a,
      gridX: a.xM / mpc,
      gridY: a.zM / mpc,
      surfaceY: groundSurfaceY(ground, a.xM, a.zM),
      bodyHeightM: body?.heightM,
      bodyWidthM: body?.widthM,
    };
  });
}
