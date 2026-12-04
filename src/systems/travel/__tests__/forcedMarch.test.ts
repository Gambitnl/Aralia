/**
 * @file forcedMarch.test.ts — travel G1 proof.
 *
 * Covers the two halves of forced-march exhaustion:
 *  1. The THRESHOLD/DC path (calculateForcedMarchStatus): a ~9-hour day triggers
 *     the DC 11 forced-march save; a normal 8-hour day does not; the 8<h<9 gap
 *     is a forced march with no completed hour yet, so no save fires.
 *  2. The APPLY path (resolveForcedMarch): each member rolls a Constitution save
 *     vs the DC (deterministic here via an injected d20), and failing members are
 *     flagged so App can apply the party 'exhaustion' condition.
 */
import { describe, it, expect } from 'vitest';
import { calculateForcedMarchStatus } from '../TravelCalculations';
import { resolveForcedMarch, readTravelFatigue, planForcedMarch } from '../forcedMarch';
import { createMockGameState, createMockPlayerCharacter } from '../../../utils/core/factories';
import { CLASSES_DATA } from '../../../data/classes';
import type { PlayerCharacter } from '../../../types/character';

/** Minimal party member for the Con-save resolver (only fields it reads). */
function member(opts: {
  id: string;
  name: string;
  con: number;
  level?: number;
  conSaveProficient?: boolean;
}): PlayerCharacter {
  return {
    id: opts.id,
    name: opts.name,
    level: opts.level ?? 1,
    finalAbilityScores: { Constitution: opts.con } as unknown as PlayerCharacter['finalAbilityScores'],
    savingThrowProficiencies: opts.conSaveProficient ? (['Constitution'] as unknown as PlayerCharacter['savingThrowProficiencies']) : [],
  } as unknown as PlayerCharacter;
}

describe('calculateForcedMarchStatus — threshold + DC (travel G1 proof)', () => {
  it('a ~9-hour day is a forced march at DC 11', () => {
    const status = calculateForcedMarchStatus(9);
    expect(status.isForcedMarch).toBe(true);
    expect(status.constitutionSaveDC).toBe(11);
  });

  it('a normal 8-hour day is NOT a forced march and carries no save', () => {
    const status = calculateForcedMarchStatus(8);
    expect(status.isForcedMarch).toBe(false);
    expect(status.constitutionSaveDC).toBe(0);
  });

  it('the DC scales +1 per full hour past the safe day (10h → DC 12)', () => {
    expect(calculateForcedMarchStatus(10).constitutionSaveDC).toBe(12);
  });

  it('between 8 and 9 hours the 9th hour is unfinished — forced march, but no save yet', () => {
    const status = calculateForcedMarchStatus(8.5);
    expect(status.isForcedMarch).toBe(true);
    expect(status.constitutionSaveDC).toBe(0); // deriveForcedMarch omits the meta here → short trips unaffected
  });
});

describe('resolveForcedMarch — per-member Constitution saves (apply path)', () => {
  it('includes the saved Fighter class proficiency without a duplicate top-level grant', () => {
    // Native Ilan has Constitution 14 and the normal Fighter class grant. The
    // historical face 4 still fails DC 11, but future totals must match the sheet.
    const ilan = { ...member({ id: 'ilan', name: 'Ilan', con: 14 }), class: CLASSES_DATA.fighter };
    expect(resolveForcedMarch([ilan], 11, () => 4).results[0]).toMatchObject({ roll: 4, total: 8, failed: true });
    expect(resolveForcedMarch([ilan], 11, () => 7).results[0]).toMatchObject({ total: 11, failed: false });
  });

  it('adds class and additional proficiency only once and retains earned exhaustion', () => {
    const ilan = { ...member({ id: 'ilan', name: 'Ilan', con: 14, conSaveProficient: true }), class: CLASSES_DATA.fighter, conditions: ['exhaustion'] };
    expect(resolveForcedMarch([ilan], 11, () => 9).results[0]).toMatchObject({ total: 11, failed: false });
  });

  it('uses the shared proficiency aliases for an additional grant', () => {
    const traveler = { ...member({ id: 'traveler', name: 'Traveler', con: 14 }), savingThrowProficiencies: [' CON '] } as unknown as PlayerCharacter;
    expect(resolveForcedMarch([traveler], 11, () => 7).results[0]).toMatchObject({ total: 11, failed: false });
  });

  const party = [
    member({ id: 'a', name: 'Alia', con: 10 }),   // +0 mod
    member({ id: 'b', name: 'Borin', con: 16 }),  // +3 mod
  ];

  it('flags a member who fails the save and applies exhaustion (deterministic low roll)', () => {
    // Everyone rolls a 5. Alia: 5+0=5 < 11 → fail. Borin: 5+3=8 < 11 → fail.
    const outcome = resolveForcedMarch(party, 11, () => 5);
    expect(outcome.anyFailed).toBe(true);
    expect(outcome.failedNames).toEqual(['Alia', 'Borin']);
    expect(outcome.results.every((r) => r.failed)).toBe(true);
  });

  it('a member who beats the DC does not grow exhausted', () => {
    // Everyone rolls 18. Alia: 18+0=18 ≥ 11 → pass. Borin: 18+3=21 → pass.
    const outcome = resolveForcedMarch(party, 11, () => 18);
    expect(outcome.anyFailed).toBe(false);
    expect(outcome.failedNames).toEqual([]);
  });

  it('resolves each member independently — mixed pass/fail', () => {
    // Sequence: Alia rolls 3 (3+0=3 → fail), Borin rolls 12 (12+3=15 → pass).
    const rolls = [3, 12];
    let i = 0;
    const outcome = resolveForcedMarch(party, 11, () => rolls[i++]);
    expect(outcome.anyFailed).toBe(true);
    expect(outcome.failedNames).toEqual(['Alia']);
    expect(outcome.results[1].failed).toBe(false);
  });

  it('adds proficiency bonus for a Con-save-proficient member', () => {
    // Level 5 (prof +3), Con 10 (+0), rolls 8 → 8+0+3=11 ≥ 11 → passes on the bonus.
    const prof = [member({ id: 'c', name: 'Cade', con: 10, level: 5, conSaveProficient: true })];
    const outcome = resolveForcedMarch(prof, 11, () => 8);
    expect(outcome.results[0].total).toBe(11);
    expect(outcome.anyFailed).toBe(false);
  });
});


describe('saved travel fatigue across route legs', () => {
  it('recovers the actual bounded Olma remainder without mutating old saved fields', () => {
    const state={travelFatigue:undefined,travelMinutesRemainder:525.2752098224748,lastLongRestAt:'0351-01-02T16:47:20.000Z',gameTime:new Date('0351-01-03T02:00:37Z')};
    const before=JSON.stringify(state);
    expect(readTravelFatigue(state)).toEqual({known:true,minutes:525.2752098224748});
    expect(JSON.stringify(state)).toBe(before);
  });
  it('refuses to invent a zero day from an ambiguous wrapped legacy remainder', () => {
    expect(readTravelFatigue({travelMinutesRemainder:0,lastLongRestAt:'0351-01-01T00:00:00Z',gameTime:new Date('0351-01-03T00:00:00Z')})).toMatchObject({known:false});
    expect(readTravelFatigue({travelMinutesRemainder:0,lastLongRestAt:null})).toMatchObject({known:false});
  });
  it('keeps an unwrapped saved ledger and refuses stale or malformed debt', () => {
    const base={lastLongRestAt:'0351-01-01T00:00:00Z',travelMinutesRemainder:60};
    expect(readTravelFatigue({...base,travelFatigue:{minutes:1500,restCompletedAt:base.lastLongRestAt}})).toEqual({known:true,minutes:1500});
    expect(readTravelFatigue({...base,travelFatigue:{minutes:0,restCompletedAt:null}})).toMatchObject({known:false});
    expect(readTravelFatigue({...base,travelFatigue:{minutes:NaN,restCompletedAt:base.lastLongRestAt}})).toMatchObject({known:false});
  });
  it('owns each new completed hour once regardless of how the route is split', () => {
    const whole=planForcedMarch(0,12*3600)!;
    const parts=[planForcedMarch(0,8.75*3600),planForcedMarch(525,15*60),planForcedMarch(540,30*60),planForcedMarch(570,2.5*3600)];
    expect(parts.flatMap(p=>p?.checks??[])).toEqual(whole.checks);
    expect(whole.checks).toEqual([{hour:9,saveDC:11},{hour:10,saveDC:12},{hour:11,saveDC:13},{hour:12,saveDC:14}]);
    expect(planForcedMarch(0,24*3600)?.checks.at(-1)).toEqual({hour:24,saveDC:26});
  });
  it('does not repeat the ninth-hour check on another short same-hour leg', () => {
    expect(planForcedMarch(525,14*60)).toBeUndefined();
    expect(planForcedMarch(525,15*60)?.checks).toEqual([{hour:9,saveDC:11}]);
    expect(planForcedMarch(540,10*60)).toBeUndefined();
    expect(planForcedMarch(550,50*60)?.checks).toEqual([{hour:10,saveDC:12}]);
  });
  it('only an eligible completed long rest clears fatigue, using the same completion stamp', async () => {
    const {appReducer}=await import('../../../state/appState');
    const anchor='0351-01-01T00:00:00.000Z';
    const state=createMockGameState({party:[createMockPlayerCharacter({id:'resting-marcher'})],gameTime:new Date('0351-01-02T08:00:00Z'),lastLongRestAt:anchor,travelFatigue:{minutes:900,restCompletedAt:anchor}});
    const rested=appReducer(state,{type:'LONG_REST'});
    expect(rested.travelFatigue).toEqual({minutes:0,restCompletedAt:rested.lastLongRestAt});
    expect(rested.lastLongRestAt).not.toBe(anchor);
    const denied=createMockGameState({...state,gameTime:new Date('0351-01-01T01:00:00Z')});
    expect(appReducer(denied,{type:'LONG_REST'}).travelFatigue).toEqual(denied.travelFatigue);
    const deniedRecovery=appReducer(state,{type:'LONG_REST',payload:{deniedCharacterIds:state.party.map(pc=>pc.id)}});
    expect(deniedRecovery.travelFatigue?.minutes).toBe(900);
    const ambiguous=createMockGameState({...state,travelFatigue:null});
    expect(appReducer(ambiguous,{type:'LONG_REST',payload:{deniedCharacterIds:ambiguous.party.map(pc=>pc.id)}}).travelFatigue).toBeNull();
    const loaded=appReducer(createMockGameState(),{type:'LOAD_GAME_SUCCESS',payload:JSON.parse(JSON.stringify(state))});
    expect(loaded.travelFatigue).toEqual(state.travelFatigue);
    const late=appReducer(rested,{type:'RECORD_TRAVEL_FATIGUE',payload:{minutes:1200,restCompletedAt:anchor}});
    expect(late.travelFatigue).toEqual(rested.travelFatigue);
  });
});
