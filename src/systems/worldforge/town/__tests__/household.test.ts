/**
 * These tests prove lazy household generation produces stable, named people.
 *
 * The wealthy-home case also protects the servant boundary: staff are real
 * adult members generated after the family without renaming the family that
 * older saves and tooltips already know.
 */
import { describe, it, expect } from 'vitest';
import { generateHousehold } from '../household';
import { rootSeedPath } from '../../seedPath';

const seed = rootSeedPath(99);

// ============================================================================
// Named Household Contract
// ============================================================================
// These checks keep household size, identity, and age behavior deterministic.

describe('household — lazy named family', () => {
  it('names exactly the resident count', () => {
    const h = generateHousehold(seed, 'b12', 5, 'cottage');
    expect(h.members).toHaveLength(5);
    expect(h.members.every((m) => m.name.length > 0)).toBe(true);
  });

  it('is deterministic per (seed, homeId)', () => {
    const a = generateHousehold(seed, 'b7', 4, 'townhouse');
    const b = generateHousehold(seed, 'b7', 4, 'townhouse');
    expect(a).toEqual(b);
  });

  it('different homeIds yield different families', () => {
    const a = generateHousehold(seed, 'b1', 4, 'cottage');
    const b = generateHousehold(seed, 'b2', 4, 'cottage');
    expect(a.surname === b.surname && a.members[0].name === b.members[0].name).toBe(false);
  });

  it('a lone occupant lives alone', () => {
    const h = generateHousehold(seed, 'b3', 1, 'cottage');
    expect(h.members).toHaveLength(1);
    expect(h.summary).toMatch(/alone/);
  });

  it('children are aged below adults', () => {
    const h = generateHousehold(seed, 'b20', 5, 'cottage');
    const kids = h.members.filter((m) => m.ageBand === 'child');
    const adults = h.members.filter((m) => m.ageBand !== 'child');
    if (kids.length && adults.length) {
      expect(Math.max(...kids.map((k) => k.age))).toBeLessThan(Math.max(...adults.map((a) => a.age)) + 1);
    }
  });

  it('adds two deterministic adult servants to wealthy homes without renaming the family', () => {
    const family = generateHousehold(seed, 'b-rich', 4, 'townhouse');
    const wealthy = generateHousehold(seed, 'b-rich', 4, 'townhouse', undefined, 'wealthy');
    const again = generateHousehold(seed, 'b-rich', 4, 'townhouse', undefined, 'wealthy');
    const servants = wealthy.members.filter((member) => member.role === 'servant');

    // Staffing is additive: the original four family members keep their exact
    // identities, while two named adult employees join after them.
    expect(wealthy.members.slice(0, family.members.length)).toEqual(family.members);
    expect(servants).toHaveLength(2);
    expect(servants.every((member) => member.ageBand === 'adult')).toBe(true);
    expect(servants.every((member) => member.occupation === 'household servant')).toBe(true);
    expect(new Set(servants.map((member) => member.name)).size).toBe(2);
    expect(again).toEqual(wealthy);
  });
});

import {lifespanForRace,residentAgeBand,childbearingWindow} from '../../townsim/lifespans';
import {TOWNSFOLK_RACES} from '../../roster/family';

describe('explicit fresh ancestry-lifespan household ages',()=>{
 it('keeps the omitted and explicit legacy recipes exact',()=>{
  for(let i=0;i<40;i++)expect(generateHousehold(seed,'compat:'+i,5,'townhouse',undefined,'wealthy','legacy-human'))
   .toEqual(generateHousehold(seed,'compat:'+i,5,'townhouse',undefined,'wealthy'));
 });
 it('preserves identities and roles while making founding and later-life ages agree',()=>{
  const races=new Set<string>();let mixed=0,children=0;
  for(let i=0;i<400;i++){
   const home='age-matrix:'+i,old=generateHousehold(seed,home,6,i%2?'tenement':'townhouse',undefined,'wealthy'),
    fresh=generateHousehold(seed,home,6,i%2?'tenement':'townhouse',undefined,'wealthy','ancestry-lifespan-v1');
   expect(fresh.agePolicyRevision).toBe(1);
   expect(fresh.members.map(({age,ageBand,...m})=>m)).toEqual(old.members.map(({age,ageBand,...m})=>m));
   expect(fresh).toEqual(generateHousehold(seed,home,6,i%2?'tenement':'townhouse',undefined,'wealthy','ancestry-lifespan-v1'));
   const parents=fresh.members.filter(m=>m.role==='head'||m.role==='spouse');
   if(parents.length===2&&parents[0].race!==parents[1].race)mixed++;
   for(const m of fresh.members){
    races.add(m.race);expect(m.age).toBeGreaterThanOrEqual(0);
    expect(m.age).toBeLessThan(lifespanForRace(m.race).maxAge);
    expect(m.ageBand).toBe(residentAgeBand(m.age,m.race,'ancestry-lifespan-v1'));
    if(m.role==='servant')expect(m.ageBand).toBe('adult');
    if(m.role!=='child')continue;children++;
    expect(m.ageBand).toBe('child');
    for(const p of parents){
     const bornAt=p.age-m.age,window=childbearingWindow(p.race);
     expect(bornAt).toBeGreaterThanOrEqual(window.min);
     expect(bornAt).toBeLessThanOrEqual(window.max);
    }
   }
  }
  expect(races.size).toBe(new Set(TOWNSFOLK_RACES).size);expect(mixed).toBeGreaterThan(0);expect(children).toBeGreaterThan(0);
 });
 it('does not silently accept an unknown founding policy',()=>{
  expect(()=>generateHousehold(seed,'bad-policy',4,'cottage',undefined,'common','future-policy' as never)).toThrow(/policy/i);
 });
});
