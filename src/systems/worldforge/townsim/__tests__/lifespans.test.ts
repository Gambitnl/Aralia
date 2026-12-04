import {
  lifespanForRace,
  residentAgeBand,
  dailyDeathProbability,
  childbearingWindow,
  DEFAULT_LIFESPAN,
} from '../lifespans';

describe('lifespans', () => {
  it('returns lore lifespans for known races and default for unknown', () => {
    expect(lifespanForRace('Elf').maxAge).toBeGreaterThan(500);
    expect(lifespanForRace('Human').maxAge).toBe(80);
    expect(lifespanForRace('Nonsense')).toEqual(DEFAULT_LIFESPAN);
  });

  it('death probability is tiny in youth and rises past old age', () => {
    const young = dailyDeathProbability(20, 'Human');
    const old = dailyDeathProbability(78, 'Human');
    const ancient = dailyDeathProbability(95, 'Human');
    expect(young).toBeLessThan(0.0001);
    expect(old).toBeGreaterThan(young);
    expect(ancient).toBeGreaterThan(old);
    expect(ancient).toBeLessThanOrEqual(1);
  });

  it('an elf at 78 is still in its prime (negligible death chance)', () => {
    expect(dailyDeathProbability(78, 'Elf')).toBeLessThan(0.0001);
  });

  it('childbearing window scales with race longevity', () => {
    const human = childbearingWindow('Human');
    const elf = childbearingWindow('Elf');
    expect(human.min).toBe(lifespanForRace('Human').comingOfAge);
    expect(elf.max).toBeGreaterThan(human.max);
  });
});


describe('resident adulthood uses the established ancestry rules',()=>{
  it.each(['Human','Dwarf','Elf','Halfling','Greenskins','Unknown'])('keeps %s underage until its existing adulthood boundary',race=>{
    const adultAt=lifespanForRace(race).comingOfAge;
    expect(residentAgeBand(adultAt-1,race)).toBe('child');
    expect(residentAgeBand(adultAt,race)).not.toBe('child');
  });
  it('reproduces a historical human-band source only when explicitly requested',()=>{
    expect(residentAgeBand(29,'Dwarf')).toBe('child');
    expect(residentAgeBand(29,'Dwarf','legacy-human')).toBe('adult');
    expect(residentAgeBand(60,'Human')).toBe('elder');
  });
});

import {residentElderAge,RACE_LIFESPAN} from '../lifespans';

describe('versioned lifespan-scaled physical age bands',()=>{
 it.each(Object.keys(RACE_LIFESPAN))('keeps a real adult interval for %s',race=>{
  const {comingOfAge,maxAge}=lifespanForRace(race),elderAt=residentElderAge(race);
  expect(elderAt).toBeGreaterThan(comingOfAge);expect(elderAt).toBeLessThan(maxAge);
  expect(residentAgeBand(comingOfAge-1,race,'ancestry-lifespan-v1')).toBe('child');
  expect(residentAgeBand(comingOfAge,race,'ancestry-lifespan-v1')).toBe('adult');
  expect(residentAgeBand(elderAt-1,race,'ancestry-lifespan-v1')).toBe('adult');
  expect(residentAgeBand(elderAt,race,'ancestry-lifespan-v1')).toBe('elder');
 });
 it('keeps the retained ancestry and human-band recipes unchanged',()=>{
  expect(residentAgeBand(100,'Elf','ancestry')).toBe('elder');
  expect(residentAgeBand(100,'Elf','ancestry-lifespan-v1')).toBe('adult');
  expect(residentAgeBand(58,'Human','legacy-human')).toBe('elder');
  expect(residentAgeBand(58,'Human','ancestry')).toBe('elder');
 });
});
