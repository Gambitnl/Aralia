/** Travel hook checks protect reducer action order, destination identity and honest zero-distance/blocked trips. They never start a real encounter or generate a world. */
import { describe, expect, it, vi } from 'vitest';
import { handleStartBattleMapEncounter } from '../../actions/handleEncounter';

vi.mock('../../actions/handleEncounter', () => ({
  handleStartBattleMapEncounter: vi.fn(),
}));
import { renderHook } from '@testing-library/react';
import { CLASSES_DATA } from '../../../data/classes';
import type { WorldCellView } from '../../../types';
import { createMockGameState, createMockPlayerCharacter } from '../../../utils/core/factories';
import * as rollers from '../../../systems/dice/rollers';
import { makeCellLocationId } from '../../../utils/location/cellLocationId';
import * as townArrival from '../../../systems/worldforge/town/prepareHistoricalTownLoad';
import { useAppTravelActions } from '../useAppTravelActions';

const cell: WorldCellView = { cellId: 42, x: 0, y: 0, biomeId: 'plains', discovered: true, isPlayerCurrent: false };

describe('App travel commit boundary', () => {
  it('resolves all newly earned cumulative hours once and records their saved debt', () => {
    const dice=vi.spyOn(rollers,'rollD20').mockReturnValueOnce(1).mockReturnValue(20);
    try {
      const dispatch=vi.fn(),message=vi.fn();
      const state=createMockGameState({currentLocationId:makeCellLocationId(1),travelFatigue:{minutes:525,restCompletedAt:null},party:[createMockPlayerCharacter({id:'marcher'})]});
      const {result}=renderHook(()=>useAppTravelActions(state,dispatch,message));
      result.current.handleTileClick(0,0,cell,{seconds:4*3600,destinationCell:{cellId:42,anchor:{cellId:42}},routeLineage:{fromCellId:1,intendedCellId:42,cells:[1,42]}});
      expect(dice).toHaveBeenCalledTimes(4);
      expect(dispatch).toHaveBeenCalledWith({type:'RECORD_TRAVEL_FATIGUE',payload:{minutes:765,restCompletedAt:null}});
      expect(dispatch.mock.calls.filter(([a])=>a.type==='SET_CHARACTER_CONDITION')).toHaveLength(1);
      expect(message).toHaveBeenCalledWith(expect.stringContaining('since the last long rest'),'system');
      expect(state.travelFatigue?.minutes).toBe(525);
    } finally {dice.mockRestore();}
  });
  it('leaves an ambiguous older fatigue history untouched and refuses departure', () => {
    const dispatch=vi.fn(),message=vi.fn();
    const state=createMockGameState({travelFatigue:undefined,lastLongRestAt:'0351-01-01T00:00:00Z',gameTime:new Date('0351-01-03T00:00:00Z'),travelMinutesRemainder:0});
    const before=JSON.stringify(state);
    const {result}=renderHook(()=>useAppTravelActions(state,dispatch,message));
    expect(result.current.handleTileClick(0,0,cell,{seconds:60,destinationCell:{cellId:42,anchor:{cellId:42}}})).toBe(false);
    expect(dispatch.mock.calls.map(([a])=>a.type)).toEqual(['ADD_NOTIFICATION']);
    expect(message).toHaveBeenCalledWith(expect.stringContaining('could not be verified'),'system');
    expect(JSON.stringify(state)).toBe(before);
  });
  // Played Bjordalsa arrival only reported an empty encounter result. The
  // destination and elapsed time must also be legible after an accepted move.
  it('announces the reached destination and elapsed travel including delays', () => {
    const dispatch = vi.fn(); const message = vi.fn();
    const state = createMockGameState({ currentLocationId: makeCellLocationId(1), discoveryLog: [] });
    const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
    expect(result.current.handleTileClick(0, 0, cell, {
      seconds: 3600, destinationCell: { cellId: 42, anchor: { cellId: 42 }, name: 'Bjordalsa' },
      navDrift: { lost: true, extraSeconds: 1800, driftDirection: 'north', cause: 'wilds' },
      tripEvent: { extraSeconds: 900, message: 'Weather delays your arrival.' },
    })).toBe(true);
    expect(message).toHaveBeenCalledWith('You arrive in Bjordalsa after 1h 45m of travel.', 'system');
    expect(dispatch).toHaveBeenCalledWith({ type: 'ADVANCE_TIME', payload: { seconds: 6300 } });
  });
  it('carries actual arrival time through the full hook and reducer journal chain', async () => {
    const {appReducer}=await import('../../../state/appState');
    const departure=createMockGameState({currentLocationId:makeCellLocationId(1),gameTime:new Date('0351-01-01T23:00:00Z'),discoveryLog:[],adventureLog:[]});
    let reached=departure;
    const dispatch=vi.fn(action=>{reached=appReducer(reached,action);});
    const {result}=renderHook(()=>useAppTravelActions(departure,dispatch,vi.fn()));
    result.current.handleTileClick(0,0,cell,{seconds:13620,destinationCell:{cellId:42,anchor:{cellId:42}}});
    expect(reached.gameTime.toISOString()).toBe('0351-01-02T02:47:00.000Z');
    expect(reached.discoveryLog[0].gameTime).toBe(reached.gameTime.toISOString());
    expect(reached.adventureLog.map(e=>({kind:e.kind,time:e.time}))).toEqual([{kind:'travel',time:'02:47'},{kind:'discovery',time:'02:47'}]);
    expect(dispatch.mock.calls.map(([a])=>a.type)).toEqual(['MOVE_PLAYER','ADD_DISCOVERY_ENTRY','ADVANCE_TIME','TOGGLE_MAP_VISIBILITY','RECORD_TRAVEL_FATIGUE']);
    const loaded=appReducer(createMockGameState(),{type:'LOAD_GAME_SUCCESS',payload:reached});
    expect(loaded.adventureLog).toEqual(reached.adventureLog);
    expect(loaded.discoveryLog).toEqual(reached.discoveryLog);
    expect(reached.travelFatigue).toEqual({minutes:227,restCompletedAt:null});
    expect(loaded.travelFatigue).toEqual(reached.travelFatigue);
    expect(departure.adventureLog).toEqual([]);
  });

  it('keeps arrival, discovery, time, map closure and fare in the original order', () => {
    const dispatch = vi.fn(); const message = vi.fn();
    const state = createMockGameState({ currentLocationId: makeCellLocationId(1), discoveryLog: [] });
    const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
    const destinationCell = { cellId: 42, anchor: { cellId: 42 } };
    result.current.handleTileClick(0, 0, cell, { seconds: 90, destinationCell, ferryFareGp: 3 });
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['MOVE_PLAYER', 'ADD_DISCOVERY_ENTRY', 'ADVANCE_TIME', 'TOGGLE_MAP_VISIBILITY', 'MODIFY_GOLD', 'RECORD_TRAVEL_FATIGUE']);
    expect(dispatch.mock.calls[0][0].payload.destinationCell).toBe(destinationCell);
    expect(dispatch.mock.calls[2][0].payload).toEqual({ seconds: 90 });
    expect(dispatch.mock.calls[4][0].payload).toEqual({ amount: -3 });
    expect(message).toHaveBeenCalledWith('You pay the ferry master 3 gp for passage.', 'system');
  });

  it('does not grant movement, discovery or time for a zero-distance halt', () => {
    const dispatch = vi.fn(); const message = vi.fn();
    const state = createMockGameState({ currentLocationId: makeCellLocationId(42) });
    const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
    result.current.handleTileClick(0, 0, cell, { seconds: 0, destinationCell: { cellId: 42, anchor: { cellId: 42 } } });
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['TOGGLE_MAP_VISIBILITY']);
    expect(message).toHaveBeenCalledWith('You remain in prairie country.', 'system');
  });

  it('dates a reached-place account at arrival including navigation and event delays', () => {
    const dispatch=vi.fn();
    const departure=new Date('0351-01-01T07:00:00.000Z');
    const state=createMockGameState({currentLocationId:makeCellLocationId(1),gameTime:departure,discoveryLog:[]});
    const {result}=renderHook(()=>useAppTravelActions(state,dispatch,vi.fn()));
    result.current.handleTileClick(0,0,cell,{
      seconds:3600,destinationCell:{cellId:42,anchor:{cellId:42}},
      navDrift:{lost:true,extraSeconds:1800,driftDirection:'north',cause:'wilds'},
      tripEvent:{extraSeconds:900,message:'Weather delays your arrival.'},
    });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({type:'ADD_DISCOVERY_ENTRY',payload:expect.objectContaining({gameTime:'0351-01-01T08:45:00.000Z'})}));
    expect(dispatch).toHaveBeenCalledWith({type:'ADVANCE_TIME',payload:{seconds:6300}});
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({type:'MOVE_PLAYER',payload:expect.objectContaining({arrivalGameTime:'0351-01-01T08:45:00.000Z'})}));
  });

  it('rejects unexplored or unknown terrain before spending time or fare', () => {
    const dispatch = vi.fn(); const message = vi.fn();
    const { result } = renderHook(() => useAppTravelActions(createMockGameState(), dispatch, message));
    result.current.handleTileClick(0, 0, { ...cell, discovered: false }, { seconds: 90, ferryFareGp: 3 });
    result.current.handleTileClick(0, 0, { ...cell, biomeId: 'missing-fixture-biome' }, { seconds: 90, ferryFareGp: 3 });
    expect(dispatch).not.toHaveBeenCalled();
    expect(message.mock.calls).toEqual([
      ['That place lies beyond the known map — scout closer before you can travel there.', 'system'],
      ['The nature of this terrain is unknown.', 'system'],
    ]);
  });

  it('surfaces a player-visible system message when battle-start rejects (agora-d761)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(handleStartBattleMapEncounter).mockRejectedValueOnce(new Error('simulated combat crash'));
    try {
      const dispatch = vi.fn();
      const message = vi.fn();
      const state = createMockGameState({ currentLocationId: makeCellLocationId(1), discoveryLog: [] });
      const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
      const destinationCell = { cellId: 42, anchor: { cellId: 42 } };

      result.current.handleTileClick(0, 0, cell, {
        seconds: 90,
        destinationCell,
        encounter: {
          kind: 'sea-hostile',
          monsters: [{ name: 'Wolf', quantity: 1, cr: '1/4', description: 'A lone wolf' }],
          routeCells: [42],
        },
      });

      // Normal movement commits
      expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual([
        'MOVE_PLAYER',
        'ADD_DISCOVERY_ENTRY',
        'ADVANCE_TIME',
        'TOGGLE_MAP_VISIBILITY',
        'RECORD_TRAVEL_FATIGUE',
      ]);

      // Wait for the async encounter startup to settle
      await vi.waitFor(() => {
        expect(message).toHaveBeenCalledWith('Tactical encounter failed to start.', 'system');
      });
    } finally {
      consoleError.mockRestore();
    }
  });
  // The actual 11h46 Olaspi journey must not claim the party passed 12 hours.
  // Both save outcomes retain their one roll, exact clock cost and condition gate.
  it.each([
    { roll: 1, failed: true, text: 'After 11h 46m of travel, the forced march takes its toll — Perrin fails a DC 13 Constitution save and grows exhausted.' },
    { roll: 20, failed: false, text: 'After 11h 46m of travel, the party endures the forced march (DC 13 Constitution saves).' },
  ])('reports the committed fractional duration when failed=$failed', ({ roll, failed, text }) => {
    const dice = vi.spyOn(rollers, 'rollD20').mockReturnValue(roll);
    try {
      const dispatch = vi.fn(); const message = vi.fn();
      const hero = createMockPlayerCharacter({
        id: 'marcher', name: 'Perrin',
        finalAbilityScores: { Strength: 10, Dexterity: 10, Constitution: 10, Intelligence: 10, Wisdom: 10, Charisma: 10 },
      });
      const state = createMockGameState({ currentLocationId: makeCellLocationId(1), party: [hero], discoveryLog: [] });
      const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
      result.current.handleTileClick(0, 0, cell, {
        seconds: 42360, destinationCell: { cellId: 42, anchor: { cellId: 42 } },
        forcedMarch: { hours: 11 + 46 / 60, saveDC: 13 },
      });
      expect(message).toHaveBeenCalledWith(text, 'system');
      expect(dice).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({ type: 'ADVANCE_TIME', payload: { seconds: 42360 } });
      const conditions = dispatch.mock.calls.map(([action]) => action).filter(action => action.type === 'SET_CHARACTER_CONDITION');
      expect(conditions).toEqual(failed ? [{ type: 'SET_CHARACTER_CONDITION', payload: { characterId: 'marcher', condition: 'exhaustion' } }] : []);
    } finally { dice.mockRestore(); }
  });

  it.each([
    { roll: 16, con: 14, proficient: true, dc: 21, total: 20, bonus: '+ 4', result: 'failed' },
    { roll: 17, con: 14, proficient: true, dc: 21, total: 21, bonus: '+ 4', result: 'passed' },
    { roll: 8, con: 8, proficient: false, dc: 12, total: 7, bonus: '- 1', result: 'failed' },
    { roll: 20, con: 14, proficient: true, dc: 25, total: 24, bonus: '+ 4', result: 'failed' },
  ])('shows the existing resolved save: $roll $bonus vs $dc is $result', ({ roll, con, proficient, dc, total, bonus, result: saveResult }) => {
    const dice = vi.spyOn(rollers, 'rollD20').mockReturnValue(roll);
    try {
      const dispatch = vi.fn(); const message = vi.fn();
      const hero = createMockPlayerCharacter({
        id: 'marcher', name: 'Perrin', level: 1,
        // The factory defaults to Fighter, whose actual class grants Con saves.
        // Use a real Wizard for the explicitly nonproficient branch.
        class: CLASSES_DATA[proficient ? 'fighter' : 'wizard'],
        finalAbilityScores: { Strength: 10, Dexterity: 10, Constitution: con, Intelligence: 10, Wisdom: 10, Charisma: 10 },
        savingThrowProficiencies: proficient ? ['Constitution'] : [],
      });
      const state = createMockGameState({ currentLocationId: makeCellLocationId(1), party: [hero], discoveryLog: [] });
      const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
      result.current.handleTileClick(0, 0, cell, {
        seconds: 71880, destinationCell: { cellId: 42, anchor: { cellId: 42 } },
        forcedMarch: { hours: 19 + 58 / 60, saveDC: dc },
      });
      expect(message).toHaveBeenCalledWith(`Perrin: Constitution save — d20 ${roll} ${bonus} = ${total} vs DC ${dc} — ${saveResult}.`, 'system');
      expect(dice).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({ type: 'ADVANCE_TIME', payload: { seconds: 71880 } });
      const conditions = dispatch.mock.calls.map(([action]) => action).filter(action => action.type === 'SET_CHARACTER_CONDITION');
      expect(conditions).toEqual(saveResult === 'failed' ? [{ type: 'SET_CHARACTER_CONDITION', payload: { characterId: 'marcher', condition: 'exhaustion' } }] : []);
    } finally { dice.mockRestore(); }
  });

  it.each([false, true])('conditions only failed members with correct log grammar (GG-473; multiple failures: %s)', (multipleFailures) => {
    vi.spyOn(rollers, 'rollD20').mockReturnValue(8);
    const dispatch = vi.fn();
    const message = vi.fn();
    const c1 = createMockPlayerCharacter({
      id: 'hero-1',
      name: 'Hero1',
      finalAbilityScores: { Constitution: 20 } as any,
    });
    const c2 = createMockPlayerCharacter({
      id: 'hero-2',
      name: 'Hero2',
      finalAbilityScores: { Constitution: 6 } as any,
    });
    const state = createMockGameState({
      currentLocationId: makeCellLocationId(1),
      party: multipleFailures ? [c1, c2, {...c2, id: 'hero-3', name: 'Hero3'}] : [c1, c2],
      discoveryLog: [],
    });
    const { result } = renderHook(() => useAppTravelActions(state, dispatch, message));
    const destinationCell = { cellId: 42, anchor: { cellId: 42 } };

    result.current.handleTileClick(0, 0, cell, {
      seconds: 90,
      destinationCell,
      forcedMarch: { hours: 10, saveDC: 12 },
    });

    const setConditionCalls = dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === 'SET_CHARACTER_CONDITION');

    expect(setConditionCalls).toEqual([
      {
        type: 'SET_CHARACTER_CONDITION',
        payload: { characterId: 'hero-2', condition: 'exhaustion' },
      },
      ...(multipleFailures ? [{type: 'SET_CHARACTER_CONDITION', payload: {characterId: 'hero-3', condition: 'exhaustion'}}] : []),
    ]);
    expect(message).toHaveBeenCalledWith(
      expect.stringContaining(multipleFailures
        ? 'Hero2, Hero3 fail a DC 12 Constitution save and grow exhausted'
        : 'Hero2 fails a DC 12 Constitution save and grows exhausted'),
      'system',
    );
  });
});


describe('recorded destination source before departure',()=>{
  it('withholds movement, clock, supplies, fare and dice when destination qualification refuses',()=>{
    const state=createMockGameState(),before=JSON.stringify(state),dispatch=vi.fn(),message=vi.fn();
    const refusal='The destination cannot be prepared without changing its recorded people or places. You have not set out.';
    const check=vi.spyOn(townArrival,'prepareHistoricalTownArrival').mockReturnValue({status:'unresolved',message:refusal});
    const dice=vi.spyOn(rollers,'rollD20'),previousRolls=dice.mock.calls.length;
    try{
      const {result}=renderHook(()=>useAppTravelActions(state,dispatch,message));
      expect(result.current.handleTileClick(0,0,cell,{seconds:40000,destinationCell:{cellId:42,anchor:{cellId:42}},ferryFareGp:3,forcedMarch:{hours:11,saveDC:13}})).toBe(false);
      expect(dispatch.mock.calls.map(([a])=>a.type)).toEqual(['ADD_NOTIFICATION']);
      expect(message).toHaveBeenCalledWith(refusal,'system');expect(dice).toHaveBeenCalledTimes(previousRolls);expect(JSON.stringify(state)).toBe(before);
    }finally{check.mockRestore();dice.mockRestore();}
  });
  it('carries a qualified source on the existing move without adding another state transaction',()=>{
    const receipt={worldSeed:12,cellId:42,burgId:8,revision:1 as const,terrainRevision:2 as const,signature:'independent-source'};
    const check=vi.spyOn(townArrival,'prepareHistoricalTownArrival').mockReturnValue({status:'qualified',receipt});
    try{
      const dispatch=vi.fn(),{result}=renderHook(()=>useAppTravelActions(createMockGameState(),dispatch,vi.fn()));
      expect(result.current.handleTileClick(0,0,cell,{seconds:60,destinationCell:{cellId:42,anchor:{cellId:42}}})).toBe(true);
      expect(dispatch.mock.calls.filter(([a])=>a.type==='MOVE_PLAYER')).toHaveLength(1);
      expect(dispatch.mock.calls.find(([a])=>a.type==='MOVE_PLAYER')![0].payload.townArrivalSource).toBe(receipt);
      expect(dispatch.mock.calls.filter(([a])=>a.type==='ADVANCE_TIME')).toHaveLength(1);
    }finally{check.mockRestore();}
  });
});


it('withholds the whole journey and surfaces unexpected source-preparation failure',()=>{
  const check=vi.spyOn(townArrival,'prepareHistoricalTownArrival').mockImplementation(()=>{throw new Error('unavailable source');});
  const log=vi.spyOn(console,'error').mockImplementation(()=>{}),state=createMockGameState(),dispatch=vi.fn(),message=vi.fn(),before=JSON.stringify(state);
  try{
    const {result}=renderHook(()=>useAppTravelActions(state,dispatch,message));
    expect(result.current.handleTileClick(0,0,cell,{seconds:3600,destinationCell:{cellId:42,anchor:{cellId:42}},ferryFareGp:3})).toBe(false);
    expect(dispatch.mock.calls.map(([a])=>a.type)).toEqual(['ADD_NOTIFICATION']);
    expect(message).toHaveBeenCalledWith('The route could not be prepared. You have not set out.','system');expect(JSON.stringify(state)).toBe(before);
  }finally{check.mockRestore();log.mockRestore();}
});
