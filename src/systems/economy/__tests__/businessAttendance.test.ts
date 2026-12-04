import { describe, expect, it } from 'vitest';
import { attendanceForVisit, businessAttendance } from '../businessAttendance';
import type { TownBuildingVisit } from '../../../components/Worldforge/townBuildingVisit';
import type { GameState } from '../../../types/state';
import type { WorldBusiness } from '../../../types/business';
import {householdMiddayMealHour} from '../../worldforge/roster/workHours';
import {townBuildingVisit} from '../../worldforge/town/townBuildingVisit';
import {householdMemberIdentity} from '../../worldforge/town/householdBrief';
import {getGameDay} from '../../../utils/core';
import {DAYS_PER_YEAR} from '../../worldforge/townsim/constants';
import {lifespanForRace} from '../../worldforge/townsim/lifespans';

function visit(hours: number[], household = true): TownBuildingVisit {
  return { household: household ? { members: [{}] } : undefined,
    occupancy: { stationsByHour: Array.from({length:24}, (_,hour) => hours.includes(hour)
      ? [{memberIndex:0,where:'home',activity:'work'}] : [{memberIndex:0,where:'away',activity:'work'}]) }
  } as unknown as TownBuildingVisit;
}
describe('source business attendance', () => {
  it.each([['Dwarf',29,40],['Elf',45,100],['Halfling',19,20],['Human',15,16]] as const)
    ('does not let an adult source row staff a saved underage %s proprietor', (race,age,adulthood)=>{
      const source=visit([9]);
      source.household={homeId:'b33',members:[{name:'Sten Ashley',role:'head',race:'Human',age:33,ageBand:'adult'}]} as never;
      (source as {plot:unknown}).plot={id:34};
      const day=1,person={occupantId:40,householdMemberId:'b33:head',name:'Sten Ashley',race,
        homePlotId:33,bornDay:day-age*DAYS_PER_YEAR};
      const life={villagers:{40:person},shops:{34:{keeperId:40,sinceDay:-1094}}};
      const before=JSON.stringify({source,life});
      expect(attendanceForVisit(source,9,life,day)).toMatchObject({open:false,hours:'Unstaffed'});
      expect(attendanceForVisit(source,9,life,person.bornDay+adulthood*DAYS_PER_YEAR-1).open).toBe(false);
      expect(attendanceForVisit(source,9,life,person.bornDay+adulthood*DAYS_PER_YEAR)).toMatchObject({open:true,hours:'09:00–10:00'});
      expect(JSON.stringify({source,life})).toBe(before);
    });

  it('checks saved adulthood without a shop record and refuses an invalid recorded birth',()=>{
    const source=visit([9]);
    source.household={homeId:'b33',members:[{name:'Sten Ashley',role:'head',race:'Human',ageBand:'adult'}]} as never;
    const person={occupantId:40,householdMemberId:'b33:head',name:'Sten Ashley',race:'Dwarf',homePlotId:33,bornDay:-29*DAYS_PER_YEAR};
    expect(attendanceForVisit(source,9,{villagers:{40:person}},1)).toMatchObject({open:false,hours:'Unstaffed'});
    expect(attendanceForVisit(source,9,{villagers:{40:{...person,bornDay:Number.NaN}}},1)).toMatchObject({open:false,hours:'Unverified'});
  });

  it.each(['missing','deceased','future','wrong-id'] as const)
    ('does not fall back to the living founder when the recorded keeper is %s',kind=>{
      const source=visit([9]);
      source.household={homeId:'b33',members:[{name:'Sten Ashley',role:'head',race:'Human',ageBand:'adult'}]} as never;
      (source as {plot:unknown}).plot={id:34};
      const founder={occupantId:40,householdMemberId:'b33:head',name:'Sten Ashley',race:'Human',homePlotId:33,bornDay:-33*DAYS_PER_YEAR};
      const heir={occupantId:kind==='wrong-id'?100:99,householdMemberId:'b28:head',name:'Rosa Thornbourne',race:'Human',homePlotId:28,
        bornDay:kind==='future'?2:-30*DAYS_PER_YEAR,...(kind==='deceased'?{diedDay:0}:{})};
      const villagers:Record<number,typeof founder & {diedDay?:number}>={40:founder};
      if(kind!=='missing')villagers[99]=heir;
      const life={villagers,shops:{34:{keeperId:99,sinceDay:0}}};
      const before=JSON.stringify(life);
      expect(attendanceForVisit(source,9,life,1)).toMatchObject({open:false,hours:'Unverified'});
      expect(JSON.stringify(life)).toBe(before);
    });

  it('uses current saved age instead of a freshly generated adult keeper, including the next day',async()=>{
    const worldSeed=1793146029630,burgId=675,plotId=35;
    const source=townBuildingVisit(worldSeed,burgId,plotId,undefined,undefined,1);
    const head=source.household!.members[0],homePlotId=Number(/^b([0-9]+)$/.exec(source.household!.homeId)![1]);
    const gameTime=new Date('0351-01-01T15:00:00Z'),day=getGameDay(gameTime);
    const adulthood=lifespanForRace(head.race).comingOfAge;
    const town={layoutRevision:1 as const,villagers:{9001:{occupantId:9001,householdMemberId:householdMemberIdentity(source.household!,0),
      name:head.name,race:head.race,homePlotId,bornDay:day-adulthood*DAYS_PER_YEAR+1}}};
    const state={worldSeed,gameTime,townSim:{[burgId]:town}} as unknown as GameState;
    const business={burgId,plotId} as WorldBusiness,before=JSON.stringify(state);
    expect(attendanceForVisit(source,15).open).toBe(true);
    expect(await businessAttendance(state,business)).toMatchObject({open:false,hours:'Unstaffed'});
    expect(JSON.stringify(state)).toBe(before);
    expect((await businessAttendance({...state,gameTime:new Date('0351-01-02T15:00:00Z')},business))?.open).toBe(true);
  });

  it('does not recruit a generated keeper when the complete saved household is empty',async()=>{
    const state={worldSeed:1793146029630,gameTime:new Date('0351-01-01T15:00:00Z'),
      townSim:{675:{layoutRevision:1,villagers:{}}}} as unknown as GameState;
    const before=JSON.stringify(state);
    expect(await businessAttendance(state,{burgId:675,plotId:35} as WorldBusiness)).toMatchObject({open:false,hours:'No staffed trading hours'});
    expect(JSON.stringify(state)).toBe(before);
  });

  it('closes the shop while its same proprietor is on a market trip',async()=>{
    const result=await businessAttendance({worldSeed:123,gameTime:new Date('0351-01-01T14:00:00Z'),townSim:{}} as never,
      {burgId:5,plotId:3,marketVisit:{phase:'loading'}} as WorldBusiness);
    expect(result).toMatchObject({open:false,hours:'Keeper on market duty'});
  });
  it('posts the current heir household meal instead of keeping the dead founders lunch', () => {
    const sourceMeal=householdMiddayMealHour('b20')!,heirMeal=householdMiddayMealHour('b21')!;
    const source=visit(Array.from({length:10},(_,i)=>i+8).filter(hour=>hour!==sourceMeal));
    source.household={homeId:'b20',members:[{name:'Bram Stone',role:'head'}]} as never;
    (source as {plot:unknown}).plot={id:20};
    const life={villagers:{3:{occupantId:3,householdMemberId:'b21:child:0',name:'Tib Stone',homePlotId:21,bornDay:-8000}},shops:{20:{keeperId:3,sinceDay:0}}};
    expect(attendanceForVisit(source,sourceMeal,life,3).open).toBe(true);
    expect(attendanceForVisit(source,heirMeal,life,3).open).toBe(false);
  });
  it('refuses an ambiguous legacy keeper without calling either namesake deceased', () => {
    const source=visit([9]);
    source.household={homeId:'b151',members:[{name:'Roban Westsmith',role:'head'},{name:'Roban Westsmith',role:'child'}]} as never;
    const life={villagers:{395:{occupantId:395,name:'Roban Westsmith',homePlotId:151,bornDay:-10000,diedDay:-253}}};
    expect(attendanceForVisit(source,9,life,3)).toMatchObject({open:false,hours:'Unverified'});
    expect(attendanceForVisit(source,9,life,3).reason).not.toContain('died');
  });
  it('honors a saved death even when numeric roster slots have shifted', () => {
    const source=visit([8,9]);
    source.household={homeId:'b151',members:[{name:'Roban Westsmith',role:'head'}]} as never;
    const life={villagers:{395:{occupantId:395,name:'Roban Westsmith',homePlotId:151,bornDay:-10000,diedDay:-253},
      405:{occupantId:405,name:'Oswin Thornhall',homePlotId:149,bornDay:-10000}}};
    const before=JSON.stringify(life);
    expect(attendanceForVisit(source,9,life,3)).toMatchObject({open:false,hours:'Unstaffed'});
    expect(attendanceForVisit(source,9,life,3).reason).toContain('No successor');
    expect(JSON.stringify(life)).toBe(before);
  });
  it('posts split shifts and refuses the dawn and meal breaks', () => {
    const source=visit([8,9,10,11,14,15,16]);
    expect(attendanceForVisit(source,5)).toMatchObject({open:false,hours:'08:00–12:00, 14:00–17:00'});
    expect(attendanceForVisit(source,8).open).toBe(true);
    expect(attendanceForVisit(source,12).open).toBe(false);
    expect(attendanceForVisit(source,17).open).toBe(false);
  });
  it('keeps a retired or unstaffed proprietor closed rather than summoning one', () => {
    expect(attendanceForVisit(visit([]),12)).toMatchObject({open:false,hours:'No staffed trading hours'});
    expect(attendanceForVisit(visit([12],false),12).open).toBe(false);
  });
  it('does not substitute a family member who is at home but not working', () => {
    const source=visit([]);
    source.occupancy!.stationsByHour[12]=[{memberIndex:0,where:'home',activity:'rest'} as never,
      {memberIndex:1,where:'home',activity:'work'} as never];
    expect(attendanceForVisit(source,12).open).toBe(false);
  });
  // NPC lives (2026-11-02): the town sim's shop record decides who keeps the shop.
  const deadProprietor = () => {
    const source = visit([8,9]);
    source.household = {homeId:'b151',members:[{name:'Roban Westsmith',role:'head'}]} as never;
    (source as {plot: unknown}).plot = {id:156};
    return source;
  };
  const villagers = {395:{occupantId:395,name:'Roban Westsmith',homePlotId:151,bornDay:-10000,diedDay:-253},
    500:{occupantId:500,householdMemberId:'b151:child1',name:'Mara Westsmith',homePlotId:151,bornDay:-8000}};
  it('staffs a shop under a recorded heir at the posted hours after the proprietor dies', () => {
    const life = {villagers, shops:{156:{keeperId:500,sinceDay:-253,trade:'smithy'}}};
    expect(attendanceForVisit(deadProprietor(),9,life,3)).toEqual({open:true,hours:'08:00–10:00'});
    expect(attendanceForVisit(deadProprietor(),12,life,3)).toMatchObject({open:false,hours:'08:00–10:00'});
  });
  it('keeps a closed shop closed even while its source proprietor lives', () => {
    const source = deadProprietor();
    const life = {villagers:{...villagers,395:{...villagers[395],diedDay:undefined}},
      shops:{156:{keeperId:null,sinceDay:0,closedDay:1}}};
    expect(attendanceForVisit(source,9,life,3)).toMatchObject({open:false,hours:'Closed'});
  });
  it('keeps the household check for a plot without a shop record', () => {
    const life = {villagers, shops:{999:{keeperId:500,sinceDay:0}}};
    expect(attendanceForVisit(deadProprietor(),9,life,3)).toMatchObject({open:false,hours:'Unstaffed'});
  });
  it('does not staff a shop whose recorded keeper has died', () => {
    const life = {villagers:{...villagers,500:{...villagers[500],diedDay:1}}, shops:{156:{keeperId:500,sinceDay:-253}}};
    expect(attendanceForVisit(deadProprietor(),9,life,3)).toMatchObject({open:false,hours:'Unstaffed'});
  });
  it('preserves unlocated legacy shops instead of assigning invented hours', async () => {
    expect(await businessAttendance({} as GameState,{} as WorldBusiness)).toBeUndefined();
  });
});
