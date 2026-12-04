/**
 * These tests protect the deterministic multi-day seam between the canonical
 * town history and the roster behaviour simulation.
 *
 * Hand-built villagers make aging, births, deaths, and genealogy observable in
 * a small population. The suite proves that direct and chunked replay agree,
 * event ids and ordering stay stable, dead people remain in family history but
 * leave the moving roster, and a dawn-based clock crosses midnight onto the
 * correct explicit calendar day.
 */
import { DAYS_PER_YEAR } from '../../townsim/constants';
import { ageOf } from '../../townsim/townSim';
import type { LifeEventKind, LivingVillager, TownSimState } from '../../townsim/types';
import {
  advanceAgentLifeDays,
  livingRosterAt,
  residentAliveAt,
  residentLifeStatusAt,
  villagerForResident,
  replayAgentLifeTo,
  resolveAgentLifeMoment,
} from '../agentLife';
import type { TownRoster } from '../types';
import {occupantDayRoutine} from '../occupantSchedule';

// ============================================================================
// Focused Town Fixtures
// ============================================================================
// One ancient parent guarantees that death and inheritance become visible;
// one fertile married couple can add newborns; one almost-sixteen child proves
// that aging crosses a life-stage boundary and emits a coming-of-age event.
// ============================================================================

function villager(
  values: Partial<LivingVillager> & Pick<LivingVillager, 'occupantId' | 'name' | 'bornDay'>,
): LivingVillager {
  return {
    race: 'Human',
    parentIds: [],
    childIds: [],
    homePlotId: 1,
    wealth: 50,
    ...values,
  };
}

function initialState(): TownSimState {
  const villagers = [
    villager({
      occupantId: 1,
      name: 'Elder Rowan',
      bornDay: -120 * DAYS_PER_YEAR,
      childIds: [2],
      role: 'lord',
      wealth: 90,
    }),
    villager({
      occupantId: 2,
      name: 'Mara Rowan',
      bornDay: -25 * DAYS_PER_YEAR,
      spouseId: 3,
      parentIds: [1],
      homePlotId: 2,
    }),
    villager({
      occupantId: 3,
      name: 'Tomas Vale',
      bornDay: -24 * DAYS_PER_YEAR,
      spouseId: 2,
      homePlotId: 2,
    }),
    villager({
      occupantId: 4,
      name: 'Pip Rowan',
      bornDay: -(16 * DAYS_PER_YEAR - 1),
      parentIds: [2, 3],
      homePlotId: 2,
    }),
  ];

  return {
    burgId: 7,
    villagers: Object.fromEntries(villagers.map((person) => [person.occupantId, person])),
    chronicle: { burgId: 7, events: [], nextEventId: 1 },
    buildingEvents: {},
    prosperity: 50,
    totals: { births: 0, deaths: 0 },
    lastSimDay: 0,
    nextVillagerId: 5,
  };
}

function generatedRoster(): TownRoster {
  return {
    burgId: 7,
    occupants: [
      { id: 1, name: 'Elder Rowan', ageBand: 'elder', homePlotId: 1, occupation: 'resident' },
      { id: 2, name: 'Mara Rowan', ageBand: 'adult', homePlotId: 2, workPlotId: 9, occupation: 'artisan' },
      { id: 3, name: 'Tomas Vale', ageBand: 'adult', homePlotId: 2, occupation: 'resident' },
      { id: 4, name: 'Pip Rowan', ageBand: 'child', homePlotId: 2, occupation: 'resident' },
    ],
  };
}

// ============================================================================
// Clock Semantics
// ============================================================================
// These expectations mirror simulateMindsTo: a target earlier than the replay
// anchor is forward across midnight, and wrapped anchors are equivalent.
// ============================================================================

describe('saved household life identity', () => {
  it('projects saved IDs and sparse child keys instead of fresh population slots', () => {
    const state=initialState();
    state.villagers[2].householdMemberId='b2:head';
    state.villagers[4].householdMemberId='b2:child:2';
    const templates=generatedRoster();
    templates.occupants[1]={...templates.occupants[1],id:62,householdMemberId:'b2:head'};
    templates.occupants=templates.occupants.filter(person=>person.id!==4);
    templates.occupants.push({id:90,name:'Fresh extra child',homePlotId:2,householdMemberId:'b2:child:0',ageBand:'child',occupation:'resident'});
    const before=JSON.stringify(state);
    const result=livingRosterAt(state,templates,0);
    expect(result.occupants.map(person=>person.id)).toEqual([1,2,3,4]);
    expect(result.occupants.find(person=>person.id===2)).toMatchObject({name:'Mara Rowan',householdMemberId:'b2:head',workPlotId:9});
    expect(result.occupants.find(person=>person.id===4)).toMatchObject({name:'Pip Rowan',householdMemberId:'b2:child:2',occupation:'resident'});
    expect(JSON.stringify(state)).toBe(before);
  });

  it('does not lend a replaced household member another person’s workplace', () => {
    const state=initialState();
    state.villagers[2].householdMemberId='b2:head';
    const templates=generatedRoster();
    templates.occupants[1]={...templates.occupants[1],name:'Different person',householdMemberId:'b2:head'};
    const person=livingRosterAt(state,templates,0).occupants.find(person=>person.id===2);
    expect(person).toMatchObject({name:'Mara Rowan',householdMemberId:'b2:head',occupation:'resident'});
    expect(person?.workPlotId).toBeUndefined();
  });

  it('leaves ambiguous legacy employment unresolved', () => {
    const state=initialState();
    const templates=generatedRoster();
    templates.occupants.push({...templates.occupants[1],id:92,workPlotId:19});
    const person=livingRosterAt(state,templates,0).occupants.find(person=>person.id===2);
    expect(person?.occupation).toBe('resident');
    expect(person?.workPlotId).toBeUndefined();
  });

  it('does not attach one old death to two current people with the same name', () => {
    const state=initialState(); state.villagers[2].diedDay=0;
    const resident={name:'Mara Rowan',homePlotId:2,householdMemberId:'b2:child:0'};
    expect(villagerForResident(state,resident,false)).toBeUndefined();
    expect(residentLifeStatusAt(state,resident,0,false)).toBe('unresolved');
    expect(residentAliveAt(state,resident,0,false)).toBe(true);
    state.villagers[2].householdMemberId='b2:child:0';
    expect(residentLifeStatusAt(state,resident,0,false)).toBe('deceased');
  });
  it('distinguishes a future birth from a death or absent history', () => {
    const state=initialState(); state.villagers[2].bornDay=5;
    expect(residentLifeStatusAt(state,{name:'Mara Rowan',homePlotId:2},3)).toBe('not-born');
    expect(residentLifeStatusAt(state,{name:'New Person',homePlotId:2},3)).toBe('untracked');
  });
  it('does not give a shifted roster slot another person’s life or workplace', () => {
    const state = initialState();
    state.villagers[2].diedDay = 0;
    const roster = generatedRoster();
    roster.occupants[1].id = 3;
    roster.occupants[2].id = 2;
    expect(residentAliveAt(state, roster.occupants[1], 0)).toBe(false);
    expect(residentAliveAt(state, roster.occupants[2], 0)).toBe(true);
    const living = livingRosterAt(state, roster, 0);
    expect(living.occupants.find(o => o.id === 3)).toMatchObject({name: 'Tomas Vale', occupation: 'resident'});
    expect(living.occupants.find(o => o.id === 3)?.workPlotId).toBeUndefined();
  });

  it('uses saved household provenance after a name or home changes', () => {
    const state = initialState();
    state.villagers[2].householdMemberId = 'b2:head';
    state.villagers[2].diedDay = 1;
    const resident = {name: 'Mara Changed', homePlotId: 12, householdMemberId: 'b2:head'};
    expect(villagerForResident(state, resident)).toBe(state.villagers[2]);
    expect(residentAliveAt(state, resident, 0)).toBe(true);
    expect(residentAliveAt(state, resident, 1)).toBe(false);
    expect(residentAliveAt(state, resident, 2)).toBe(false);
  });

  it('leaves ambiguous and absent legacy identities unresolved without changing history', () => {
    const state = initialState();
    state.villagers[5] = {...state.villagers[2], occupantId: 5, diedDay: 0};
    const before = JSON.stringify(state);
    expect(villagerForResident(state, {name: 'Mara Rowan', homePlotId: 2})).toBeUndefined();
    expect(residentAliveAt(state, {name: 'Mara Rowan', homePlotId: 2}, 0)).toBe(true);
    expect(villagerForResident(state, {name: 'Mara Rowan', homePlotId: 99})).toBeUndefined();
    expect(JSON.stringify(state)).toBe(before);
  });

  it('does not borrow a tagged resident’s history through an unrelated legacy name', () => {
    const state = initialState();
    state.villagers[2].householdMemberId = 'b2:head';
    state.villagers[2].diedDay = 0;
    expect(villagerForResident(state, {name: 'Mara Rowan', homePlotId: 2, householdMemberId: 'b2:child:0'})).toBeUndefined();
  });
});

describe('agent life clock resolution', () => {
  it('keeps arbitrary dayStart and midnight progression explicit', () => {
    expect(resolveAgentLifeMoment({ anchorDay: 10, hour: 6 }, { dayStart: 6 }))
      .toEqual({ day: 10, hour: 6 });
    expect(resolveAgentLifeMoment({ anchorDay: 10, hour: 3 }, { dayStart: 6 }))
      .toEqual({ day: 11, hour: 3 });
    expect(resolveAgentLifeMoment({ anchorDay: 10, hour: 27 }, { dayStart: 30 }))
      .toEqual({ day: 11, hour: 3 });
  });

  it('rejects non-finite moments instead of producing an ambiguous day', () => {
    expect(() => resolveAgentLifeMoment({ anchorDay: 1, hour: Number.NaN }))
      .toThrow(RangeError);
  });
});

// ============================================================================
// Multi-Day Replay And Chronicle Invariants
// ============================================================================
// A per-day seed makes replay independent of how callers chunk elapsed time.
// The core-only mode must never leak the already-built economy, relationship,
// festival, disaster, raid, or building layers into this task's smaller spine.
// ============================================================================

describe('agent life multi-day replay', () => {
  const worldSeed = 24680;
  const targetDay = DAYS_PER_YEAR * 16;
  const allowedKinds = new Set<LifeEventKind>([
    'birth',
    'death',
    'inheritance',
    'came_of_age',
    'role_succession',
  ]);

  it('is pure, deterministic, and chunking-independent', () => {
    const initial = initialState();
    const before = JSON.stringify(initial);

    const direct = advanceAgentLifeDays(initial, worldSeed, targetDay);
    const replay = advanceAgentLifeDays(initial, worldSeed, targetDay);
    const midpoint = advanceAgentLifeDays(initial, worldSeed, DAYS_PER_YEAR * 8);
    const chunked = advanceAgentLifeDays(midpoint, worldSeed, targetDay);

    expect(JSON.stringify(initial)).toBe(before);
    expect(replay).toEqual(direct);
    expect(chunked).toEqual(direct);
  });

  it('emits stable ordered life events and conserves genealogy', () => {
    const state = advanceAgentLifeDays(initialState(), worldSeed, targetDay);
    const events = state.chronicle.events;
    const births = events.filter((event) => event.kind === 'birth');
    const deaths = events.filter((event) => event.kind === 'death');
    const alive = Object.values(state.villagers)
      .filter((person) => person.diedDay === undefined).length;

    expect(events.length).toBeGreaterThan(0);
    expect(events.map((event) => event.id)).toEqual(
      events.map((_, index) => index + 1),
    );
    expect(events.every((event, index) => index === 0 || event.day >= events[index - 1].day))
      .toBe(true);
    expect(events.every((event) => allowedKinds.has(event.kind))).toBe(true);
    expect(state.chronicle.nextEventId).toBe(events.length + 1);

    expect(births.length).toBeGreaterThan(0);
    expect(deaths.some((event) => event.subjectId === 1)).toBe(true);
    expect(events.some((event) => event.kind === 'came_of_age' && event.subjectId === 4))
      .toBe(true);
    expect(state.villagers[1]).toBeDefined();
    expect(state.villagers[1].diedDay).toBeDefined();

    // Every newborn points to both parents, and both parents retain the child.
    for (const birth of births) {
      const child = state.villagers[birth.subjectId];
      expect(child.parentIds).toEqual([2, 3]);
      expect(state.villagers[2].childIds).toContain(child.occupantId);
      expect(state.villagers[3].childIds).toContain(child.occupantId);
    }

    expect(Object.keys(state.villagers).length).toBe(4 + births.length);
    expect(alive).toBe(4 + births.length - deaths.length);
    expect(state.totals).toEqual({ births: births.length, deaths: deaths.length });
    expect(state.prosperity).toBe(50);
    expect(state.buildingEvents).toEqual({});
  });

  it('projects living people into the existing roster without erasing the dead', () => {
    const state = advanceAgentLifeDays(initialState(), worldSeed, targetDay);
    const roster = livingRosterAt(state, generatedRoster(), targetDay);
    const ids = roster.occupants.map((occupant) => occupant.id);

    expect(ids).toEqual([...ids].sort((left, right) => left - right));
    expect(ids).not.toContain(1);
    expect(state.villagers[1]).toBeDefined();

    // Existing work survives the projection, while the once-child resident has
    // aged into the adult band and newborns enter without invented employment.
    expect(roster.occupants.find((occupant) => occupant.id === 2)).toEqual(
      expect.objectContaining({ occupation: 'artisan', workPlotId: 9 }),
    );
    expect(roster.occupants.find((occupant) => occupant.id === 4)?.ageBand).toBe('adult');
    for (const newborn of roster.occupants.filter((occupant) => occupant.id >= 5)) {
      expect(newborn.occupation).toBe('resident');
      expect(newborn.workPlotId).toBeUndefined();
    }

    expect(ageOf(state.villagers[4], targetDay)).toBeGreaterThanOrEqual(16);
  });
});

// ============================================================================
// One-Call Replay Surface
// ============================================================================
// This verifies that the same wrapped dawn anchor resolves to the same state
// and roster, and that replay cannot silently travel backward through history.
// ============================================================================

describe('agent life snapshot replay', () => {
  it('replays equivalent wrapped anchors to the same next-day snapshot', () => {
    const first = replayAgentLifeTo(
      initialState(),
      generatedRoster(),
      99,
      { anchorDay: 10, hour: 3 },
      { dayStart: 6 },
    );
    const wrapped = replayAgentLifeTo(
      initialState(),
      generatedRoster(),
      99,
      { anchorDay: 10, hour: 27 },
      { dayStart: 30 },
    );

    expect(first.day).toBe(11);
    expect(first.hour).toBe(3);
    expect(wrapped).toEqual(first);
  });

  it('requires callers to replay backward from an earlier saved state', () => {
    const advanced = advanceAgentLifeDays(initialState(), 99, 20);
    expect(() => advanceAgentLifeDays(advanced, 99, 19)).toThrow(RangeError);
  });
});


describe('ancestry-aware live work eligibility',()=>{
  it('withdraws a saved underage owner shift without replacing their job, household or identity',()=>{
    const state=initialState(),templates=generatedRoster();
    state.villagers[2]={...state.villagers[2],race:'Dwarf',bornDay:-29*DAYS_PER_YEAR,householdMemberId:'b2:head'};
    templates.occupants[1]={...templates.occupants[1],householdMemberId:'b2:head',occupation:'shopkeeper',workPlotId:34};
    const before=JSON.stringify({state,templates});
    const current=livingRosterAt(state,templates,0).occupants.find(p=>p.id===2)!;
    const old=livingRosterAt(state,templates,0,'legacy-human').occupants.find(p=>p.id===2)!;
    expect(current).toMatchObject({...templates.occupants[1],ageBand:'child'});
    expect(occupantDayRoutine(current).some(block=>block.activity==='working')).toBe(false);
    expect(old).toMatchObject({...templates.occupants[1],ageBand:'adult'});
    expect(occupantDayRoutine(old).some(block=>block.activity==='working')).toBe(true);
    expect(JSON.stringify({state,templates})).toBe(before);
  });
  it('reaches ancestry adulthood on the actual day while respecting explicit retirement',()=>{
    const state=initialState(),templates=generatedRoster();
    state.villagers[2]={...state.villagers[2],race:'Dwarf',bornDay:1-40*DAYS_PER_YEAR};
    templates.occupants[1]={...templates.occupants[1],occupation:'shopkeeper',workPlotId:34,retired:true};
    expect(livingRosterAt(state,templates,0).occupants.find(p=>p.id===2)?.ageBand).toBe('child');
    const adult=livingRosterAt(state,templates,1).occupants.find(p=>p.id===2)!;
    expect(adult.ageBand).toBe('adult');expect(adult.retired).toBe(true);
    expect(occupantDayRoutine(adult).some(block=>block.activity==='working')).toBe(false);
  });
});

it('retains an explicit person lifespan policy through JSON and home movement',()=>{
 const state=initialState(),person=state.villagers[2];
 person.race='Elf';person.bornDay=-100*DAYS_PER_YEAR;person.agePolicy='ancestry-lifespan-v1';
 const restored=JSON.parse(JSON.stringify(state)) as TownSimState;
 expect(livingRosterAt(restored,generatedRoster(),0,'legacy-human').occupants.find(o=>o.id===2)?.ageBand).toBe('adult');
 restored.villagers[2].homePlotId=99;
 expect(livingRosterAt(restored,generatedRoster(),0,'ancestry').occupants.find(o=>o.id===2)?.ageBand).toBe('adult');
 delete restored.villagers[2].agePolicy;
 expect(livingRosterAt(restored,generatedRoster(),0,'ancestry').occupants.find(o=>o.id===2)?.ageBand).toBe('elder');
});
