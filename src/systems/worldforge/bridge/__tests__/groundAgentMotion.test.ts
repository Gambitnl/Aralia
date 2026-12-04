/**
 * Verifies the ground-meters agent-motion primitive: occupants convert from the
 * plan's feet frame to ground meters (offset from the artifact origin), commuters
 * interpolate mid-route, and the set is conserved + deterministic.
 */
import { describe, it, expect } from 'vitest';
import { groundTownAgentsAt, allGroundAgentsAt, groundAgentScenePositions, groundResidentCommuteAt, groundResidentStreetRequest } from '../groundAgentMotion';
import { townCommuteLegAtClock } from '../../roster/townSnapshot';
import { residentStreetProgress, residentStreetTarget } from '@/components/World3D/residentStreetProgress';
import { occupantLocationAt } from '../../roster/occupantSchedule';
import { buildStreetGraph } from '../../roster/agentPath';
import { WORLD3D_CONFIG } from '../../../world3d/config';
import type { TownPlan } from '../../artifacts';
import type { TownRoster } from '../../roster/types';

const FEET_TO_METERS = 0.3048;
const bounds = { x: 1000, y: 2000 }; // artifact NW origin in feet

// Home plot at the origin; work plot 100 ft east. No streets → straight-line route.
const plan = {
  burgId: 3,
  streets: [],
  plots: [
    { id: 10, role: 'house', footprint: [[1000, 2000], [1010, 2000], [1010, 2010], [1000, 2010]] },
    { id: 20, role: 'market', footprint: [[1100, 2000], [1110, 2000], [1110, 2010], [1100, 2010]] },
  ],
} as unknown as TownPlan;

const roster: TownRoster = {
  burgId: 3,
  occupants: [
    { id: 1, name: 'Aldric', ageBand: 'adult', homePlotId: 10, workPlotId: 20, occupation: 'shopkeeper' },
    { id: 2, name: 'Bess', ageBand: 'adult', homePlotId: 10, occupation: 'resident' },
  ],
};

const transitionHour = (() => {
  for (let h = 0; h < 24; h++) {
    if (occupantLocationAt(roster.occupants[0], h - 1).plotId !== occupantLocationAt(roster.occupants[0], h).plotId) return h;
  }
  throw new Error('no transition');
})();

describe('groundTownAgentsAt', () => {
  it('converts plan-feet positions to ground meters (offset from the artifact origin)', () => {
    // Deep night: everyone home at plot 10, whose centroid is (1005, 2005) ft.
    const agents = groundTownAgentsAt(3, plan, roster, bounds, 3.0);
    const aldric = agents.find((a) => a.occupantId === 1)!;
    expect(aldric.xM).toBeCloseTo((1005 - bounds.x) * FEET_TO_METERS); // 5 ft → ~1.52 m
    expect(aldric.zM).toBeCloseTo((2005 - bounds.y) * FEET_TO_METERS);
    expect(aldric.moving).toBe(false);
    expect(aldric.activity).toBe('sleeping');
  });

  it('places a commuter mid-route (between the two plots) during the commute window', () => {
    const agents = groundTownAgentsAt(3, plan, roster, bounds, transitionHour + 0.25);
    const aldric = agents.find((a) => a.occupantId === 1)!;
    expect(aldric.moving).toBe(true);
    const homeXm = (1005 - bounds.x) * FEET_TO_METERS;
    const workXm = (1105 - bounds.x) * FEET_TO_METERS;
    expect(aldric.xM).toBeGreaterThan(Math.min(homeXm, workXm));
    expect(aldric.xM).toBeLessThan(Math.max(homeXm, workXm));
  });

  it('conserves the population and is deterministic', () => {
    const a = groundTownAgentsAt(3, plan, roster, bounds, transitionHour + 0.25);
    const b = groundTownAgentsAt(3, plan, roster, bounds, transitionHour + 0.25);
    expect(a).toEqual(b);
    expect(a).toHaveLength(roster.occupants.length);
    expect(a.every((x) => x.burgId === 3)).toBe(true);
  });
});

describe('complete ground-frame resident commute',()=>{
  const person={...roster.occupants[0],householdMemberId:'b10:head'};
  const routedPlan={...plan,streets:[{id:1,widthFt:10,centerline:[[1000,1990],[1110,1990]]}]} as TownPlan;
  const graph=buildStreetGraph(routedPlan);
  graph.plotEntrances.set(10,{...graph.plotEntrances.get(10)!,door:[1007,2001]});
  graph.plotEntrances.set(20,{...graph.plotEntrances.get(20)!,door:[1108,2002]});
  const ground={rosters:[{burgId:3,occupants:[person]}],townPlans:[{burgId:3,plan:routedPlan,streetGraph:graph}],boundsFeet:bounds} as unknown as Parameters<typeof groundResidentCommuteAt>[0];

  it('keeps every canonical fitted-door corner in the accepted-feet frame',()=>{
    const before=JSON.stringify({graph,person,bounds});
    const canonical=townCommuteLegAtClock(graph,person,transitionHour+.9)!;
    const leg=groundResidentCommuteAt(ground,3,'b10:head',transitionHour+.9)!;
    expect(leg).toMatchObject({occupantId:person.id,memberId:'b10:head',fromPlotId:canonical.fromPlotId,toPlotId:canonical.toPlotId});
    expect(leg.route.length).toBeGreaterThan(2);
    expect(leg.route).toEqual(canonical.route.map(p=>({xM:(p[0]-bounds.x)*FEET_TO_METERS,zM:(p[1]-bounds.y)*FEET_TO_METERS})));
    expect(JSON.stringify({graph,person,bounds})).toBe(before);
  });

  it('a later clock retains the first unvisited bend instead of granting arrival',()=>{
    const early=groundResidentCommuteAt(ground,3,'b10:head',transitionHour)!;
    const late=groundResidentCommuteAt(ground,3,'b10:head',transitionHour+.9)!;
    expect(late.route).toBe(early.route);
    // The fitted graph can choose an errand leg different from the plot-only
    // fixture's first transition. Preserve its real gate rather than guessing
    // that every source request departs after this test's chosen integer hour.
    expect(early.departed).toBe(townCommuteLegAtClock(graph,person,transitionHour)!.departed);
    expect(early.departureDelayHours).toBe(townCommuteLegAtClock(graph,person,transitionHour)!.departureDelayHours);
    expect(late.departed).toBe(true);
    expect(residentStreetProgress('source/day/leg',late.route,early.route[0]))
      .toMatchObject({cursor:{nextWaypointIndex:1},target:late.route[1],arrived:false});
    expect('arrived' in late).toBe(false);
    expect(Object.isFrozen(late.route)).toBe(true);
    expect(Object.isFrozen(late.route[0])).toBe(true);
  });

  it('refuses absent or ambiguous household identities instead of borrowing a numeric id',()=>{
    expect(groundResidentCommuteAt(ground,3,'stranger',transitionHour)).toBeNull();
    const duplicate={...ground,rosters:[{burgId:3,occupants:[person,{...person,id:99}]}]};
    expect(groundResidentCommuteAt(duplicate,3,'b10:head',transitionHour)).toBeNull();
    expect(groundResidentCommuteAt({...ground,townPlans:[...ground.townPlans!,...ground.townPlans!]},3,'b10:head',transitionHour)).toBeNull();
  });

  it('refuses an unresolved coordinate origin or time without manufacturing a route',()=>{
    expect(groundResidentCommuteAt({...ground,boundsFeet:{x:NaN,y:0}},3,'b10:head',transitionHour)).toBeNull();
    expect(groundResidentCommuteAt(ground,3,'b10:head',NaN)).toBeNull();
  });

  const observation=(clock:number)=>({sourceIdentity:'fixture-loaded-ground-source',
    observedAt:new Date(Date.parse('0351-01-01T00:00:00Z')+clock*3600000).toISOString()});
  it('retains an unvisited original leg through midnight and a newer scheduled duty',()=>{
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw new Error('fixture has no source commute');
    const cursor={sourceKey:first.sourceKey,nextWaypointIndex:1};
    const later=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+24.9),cursor);
    expect(later).toMatchObject({kind:'ready',sourceKey:first.sourceKey,leg:{route:first.leg.route}});
    expect(cursor.nextWaypointIndex).toBe(1);
  });

  it('rebuilds the same original source leg from a saved key and refuses changed geometry',()=>{
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw new Error('fixture has no source commute');
    const cursor=JSON.parse(JSON.stringify({sourceKey:first.sourceKey,nextWaypointIndex:1}));
    // A new ground object gives this replay an empty request cache.
    expect(groundResidentStreetRequest({...ground},3,'b10:head',observation(transitionHour+24.9),cursor))
      .toMatchObject({kind:'ready',sourceKey:first.sourceKey,leg:{route:first.leg.route}});
    expect(groundResidentStreetRequest({...ground,boundsFeet:{x:bounds.x+1,y:bounds.y}},3,'b10:head',observation(transitionHour+24.9),cursor))
      .toMatchObject({kind:'refused'});
    expect(groundResidentStreetRequest(ground,3,'b10:head',{...observation(transitionHour+24.9),sourceIdentity:'changed-source'},cursor))
      .toMatchObject({kind:'refused'});
  });

  it('revalidates an explicitly admitted old route without rewriting its key or unvisited cursor',()=>{
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw new Error('fixture has no source commute');
    const cursor={sourceKey:first.sourceKey,nextWaypointIndex:1},original=JSON.stringify(cursor);
    const current={...observation(transitionHour+24.9),sourceIdentity:'admitted-wider-entrance',
      compatibleRouteSources:{3:[observation(0).sourceIdentity]}};
    const replay={...ground};
    expect(groundResidentStreetRequest(replay,3,'b10:head',current,cursor))
      .toMatchObject({kind:'ready',sourceKey:first.sourceKey,leg:{route:first.leg.route}});
    expect(JSON.stringify(cursor)).toBe(original);
    // Removing authority must also refuse a request cached by the prior call.
    expect(groundResidentStreetRequest(replay,3,'b10:head',{...current,compatibleRouteSources:undefined},cursor))
      .toMatchObject({kind:'refused'});
    expect(groundResidentStreetRequest({...ground,boundsFeet:{x:bounds.x+1,y:bounds.y}},3,'b10:head',current,cursor))
      .toMatchObject({kind:'refused'});
    expect(groundResidentStreetRequest({...ground},3,'b10:head',{...current,compatibleRouteSources:{4:[observation(0).sourceIdentity]}},cursor))
      .toMatchObject({kind:'refused'});
    const changed=JSON.parse(cursor.sourceKey);changed[5]+=1;
    expect(groundResidentStreetRequest(replay,3,'b10:head',current,{...cursor,sourceKey:JSON.stringify(changed)}))
      .toMatchObject({kind:'refused'});
  });

  it('retains an unfinished changed intention only through verified runtime history, never serialized authority',async()=>{
    const {retainVerifiedResidentStreetSource,forgetResidentStreetHistory}=await import('../groundAgentMotion');
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw Error('No original leg');
    const cursor={sourceKey:first.sourceKey,nextWaypointIndex:1},before=JSON.stringify(cursor);
    const shiftedPlan=structuredClone(plan);shiftedPlan.plots[1].footprint=shiftedPlan.plots[1].footprint.map(([x,y])=>[x+30,y]);
    const candidate={...ground,townPlans:[{burgId:3,plan:shiftedPlan}],rosters:[{burgId:3,occupants:[{...person,ageBand:'child' as const}]}]};
    const current={...observation(transitionHour+.95),sourceIdentity:'corrected-age-policy',compatibleRouteSources:{3:[observation(0).sourceIdentity]}};
    expect(groundResidentStreetRequest(candidate,3,'b10:head',current,cursor).kind).toBe('refused');
    retainVerifiedResidentStreetSource(current.compatibleRouteSources,observation(0).sourceIdentity,ground);
    expect(groundResidentStreetRequest(candidate,3,'b10:head',current,cursor)).toMatchObject({kind:'ready',sourceKey:first.sourceKey,leg:{route:first.leg.route}});
    expect(groundResidentStreetRequest(candidate,3,'b10:head',JSON.parse(JSON.stringify(current)),cursor).kind).toBe('refused');
    const changed=JSON.parse(cursor.sourceKey);changed[7][0].xM+=1;
    expect(groundResidentStreetRequest(candidate,3,'b10:head',current,{...cursor,sourceKey:JSON.stringify(changed)}).kind).toBe('refused');
    expect(groundResidentStreetRequest({...candidate,rosters:[{burgId:3,occupants:[{...person,name:'Successor',ageBand:'child' as const}]}]},3,'b10:head',current,cursor).kind).toBe('refused');
    expect(groundResidentStreetRequest({...candidate,townPlans:[...candidate.townPlans,...candidate.townPlans]},3,'b10:head',current,cursor).kind).toBe('refused');
    expect(groundResidentStreetRequest({...candidate,rosters:[...candidate.rosters,...candidate.rosters]},3,'b10:head',current,cursor).kind).toBe('refused');
    forgetResidentStreetHistory(current.compatibleRouteSources);
    expect(groundResidentStreetRequest(candidate,3,'b10:head',current,cursor).kind).toBe('refused');
    expect(JSON.stringify(cursor)).toBe(before);
  });

  it('does not replace a completed historical leg with a same-hour changed intention',async()=>{
    const {retainVerifiedResidentStreetSource}=await import('../groundAgentMotion');
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw Error('No original leg');
    const cursor={sourceKey:first.sourceKey,nextWaypointIndex:first.leg.route.length};
    const shiftedPlan=structuredClone(plan);shiftedPlan.plots[1].footprint=shiftedPlan.plots[1].footprint.map(([x,y])=>[x+30,y]);
    const candidate={...ground,townPlans:[{burgId:3,plan:shiftedPlan}],rosters:[{burgId:3,occupants:[{...person,ageBand:'child' as const}]}]};
    const current={...observation(transitionHour+.95),sourceIdentity:'corrected-age-policy',compatibleRouteSources:{3:[observation(0).sourceIdentity]}};
    retainVerifiedResidentStreetSource(current.compatibleRouteSources,observation(0).sourceIdentity,ground);
    expect(residentStreetTarget(candidate,3,'b10:head',current,first.leg.route.at(-1)!,cursor)).toMatchObject({kind:'target',arrived:true,cursor});
  });

  it('keeps a completed identical commute completed across an admitted source revision',()=>{
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw new Error('fixture has no source commute');
    const cursor={sourceKey:first.sourceKey,nextWaypointIndex:first.leg.route.length};
    const current={...observation(transitionHour+.95),sourceIdentity:'admitted-staff-stations',
      compatibleRouteSources:{3:[observation(0).sourceIdentity]}};
    const replay={...ground},accepted={...first.leg.route.at(-1)!};
    expect(groundResidentStreetRequest(replay,3,'b10:head',current,cursor))
      .toMatchObject({kind:'ready',sourceKey:first.sourceKey});
    expect(residentStreetTarget(replay,3,'b10:head',current,accepted,cursor))
      .toMatchObject({kind:'target',arrived:true,cursor});
    const tomorrow=groundResidentStreetRequest(replay,3,'b10:head',
      {...current,...observation(transitionHour+24.9),sourceIdentity:current.sourceIdentity},cursor);
    expect(tomorrow.kind).toBe('ready');
    if(tomorrow.kind==='ready')expect(tomorrow.sourceKey).not.toBe(first.sourceKey);
  });

  it('only a completed street receipt admits the next day request',()=>{
    const first=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+.9));
    if(first.kind!=='ready')throw new Error('fixture has no source commute');
    const sameMoment={...observation(transitionHour+.9),observedAt:new Date(Date.parse(observation(transitionHour+.9).observedAt)+17).toISOString()};
    expect(groundResidentStreetRequest(ground,3,'b10:head',sameMoment,
      {sourceKey:first.sourceKey,nextWaypointIndex:first.leg.route.length}))
      .toMatchObject({kind:'ready',sourceKey:first.sourceKey});
    const later=groundResidentStreetRequest(ground,3,'b10:head',observation(transitionHour+24.9),
      {sourceKey:first.sourceKey,nextWaypointIndex:first.leg.route.length});
    expect(later.kind).toBe('ready');
    if(later.kind==='ready')expect(later.sourceKey).not.toBe(first.sourceKey);
    expect(groundResidentStreetRequest(ground,3,'b10:head',{sourceIdentity:'',observedAt:'bad-clock'})).toMatchObject({kind:'refused'});
  });
});

describe('allGroundAgentsAt', () => {
  it('uses the ground world fitted door graph rather than rebuilding plot-midpoint entrances', () => {
    const routedPlan = {...plan, streets: [{id: 1, widthFt: 10, centerline: [[1000, 1990], [1110, 1990]]}]} as TownPlan;
    const graph = buildStreetGraph(routedPlan);
    graph.plotEntrances.set(10, {...graph.plotEntrances.get(10)!, door: [1007, 2001]});
    const ground = {rosters: [roster], townPlans: [{burgId: 3, plan: routedPlan, streetGraph: graph}], boundsFeet: bounds} as unknown as Parameters<typeof allGroundAgentsAt>[0];
    const person = allGroundAgentsAt(ground, 3).find(a => a.occupantId === 1)!;
    expect(person.xM).toBeCloseTo(7 * FEET_TO_METERS);
    expect(person.zM).toBeCloseTo(FEET_TO_METERS);
    expect(person.moving).toBe(false);
  });

  const groundLike = {
    rosters: [roster, { burgId: 9, occupants: [{ id: 5, name: 'Cara', ageBand: 'adult', homePlotId: 10, occupation: 'resident' }] }],
    townPlans: [
      { burgId: 3, plan },
      { burgId: 9, plan: { ...plan, burgId: 9 } },
    ],
    boundsFeet: bounds,
  } as unknown as Parameters<typeof allGroundAgentsAt>[0];

  it('flattens all towns, pairing each plan with its roster by burgId', () => {
    const agents = allGroundAgentsAt(groundLike, 3.0);
    // 2 from burg 3 + 1 from burg 9 = 3 total, tagged with their burg.
    expect(agents).toHaveLength(3);
    expect(agents.filter((a) => a.burgId === 3)).toHaveLength(2);
    expect(agents.filter((a) => a.burgId === 9)).toHaveLength(1);
  });

  it('reuses the static street graph while a town plan object is unchanged', () => {
    let streetReads = 0;
    const cachedPlan = {
      burgId: 12,
      plots: plan.plots,
      // Counting access proves the expensive graph builder does not revisit
      // the plan on the next 3D motion tick.
      get streets() {
        streetReads += 1;
        return [];
      },
    } as unknown as TownPlan;
    const cachedGround = {
      rosters: [{ burgId: 12, occupants: [] }],
      townPlans: [{ burgId: 12, plan: cachedPlan }],
      boundsFeet: bounds,
    } as unknown as Parameters<typeof allGroundAgentsAt>[0];

    allGroundAgentsAt(cachedGround, 3.0);
    const readsAfterFirstTick = streetReads;
    allGroundAgentsAt(cachedGround, 3.3);

    expect(readsAfterFirstTick).toBeGreaterThan(0);
    expect(streetReads).toBe(readsAfterFirstTick);
  });

  it('returns [] when the ground world lacks agent-motion inputs', () => {
    expect(allGroundAgentsAt({ rosters: [] } as unknown as Parameters<typeof allGroundAgentsAt>[0], 12)).toEqual([]);
  });
});

describe('groundAgentScenePositions', () => {
  const ground = {
    rosters: [roster],
    townPlans: [{ burgId: 3, plan }],
    boundsFeet: bounds,
    // Minimal flat terrain so groundSurfaceY returns a finite value.
    cols: 4, rows: 4,
    heights: new Array(16).fill(50),
    extentMetersX: 400, extentMetersZ: 400,
  } as unknown as Parameters<typeof groundAgentScenePositions>[0];

  it('adds pseudo-grid coords (meters ÷ METERS_PER_CELL) and a finite surfaceY', () => {
    const nodes = groundAgentScenePositions(ground, 3.0);
    expect(nodes.length).toBe(roster.occupants.length);
    for (const n of nodes) {
      expect(n.gridX).toBeCloseTo(n.xM / WORLD3D_CONFIG.METERS_PER_CELL);
      expect(n.gridY).toBeCloseTo(n.zM / WORLD3D_CONFIG.METERS_PER_CELL);
      expect(Number.isFinite(n.surfaceY)).toBe(true);
    }
  });

  it('preserves the motion flag + identity from the underlying agents', () => {
    const nodes = groundAgentScenePositions(ground, 3.0);
    const aldric = nodes.find((n) => n.occupantId === 1)!;
    expect(aldric.name).toBe('Aldric');
    expect(aldric.activity).toBe('sleeping');
    expect(aldric.moving).toBe(false);
  });

  it('retains only the delayed physical street owner after clock-predicted home arrival',()=>{
    expect(groundAgentScenePositions(ground,3,undefined,{outdoorsOnly:true})).toEqual([]);
    const retained=groundAgentScenePositions(ground,3,undefined,{outdoorsOnly:true,
      retainOccupant:(burg,id)=>burg===3&&id===1});
    expect(retained.map(p=>[p.burgId,p.occupantId])).toEqual([[3,1]]);
    expect(retained[0].outdoors).toBe(false); // source clock remains an honest request
  });
});
