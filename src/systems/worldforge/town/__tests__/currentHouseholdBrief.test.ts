/** Current room requests must follow real people and relationships, preserving
 * the source family, genealogy, possessions and property means. */
import {describe,it,expect} from 'vitest';
import {currentHouseholdBrief} from '../currentHouseholdBrief';
import type {Household} from '../household';
import type {LivingVillager} from '../../townsim/types';
import {programForBrief} from '../../interior/briefProgram';

const founding:Household={homeId:'b19',surname:'Original',dwelling:'townhouse',ancestry:'Human',
  occupation:'labourer',summary:'Original founding source',members:[]};
const person=(id:number,over:Partial<LivingVillager>={}):LivingVillager=>({
  occupantId:id,householdMemberId:'b19:lodger:'+id,name:'Person '+id,race:'Human',bornDay:-30*365,
  homePlotId:19,parentIds:[],childIds:[],wealth:50,...over});
const state=(people:LivingVillager[],lastSimDay=0)=>({lastSimDay,villagers:Object.fromEntries(people.map(p=>[p.occupantId,p]))});
const ordinary={wealth:'common' as const,worksAtHome:false};

describe('current household sleeping demand',()=>{
  it('uses reciprocal moved spouses, siblings, adult-child privacy and unrelated co-residents',()=>{
    const life=state([
      person(1,{householdMemberId:'b15:head',spouseId:2,childIds:[3,4,5]}),
      person(2,{householdMemberId:'b9:child:0',spouseId:1,childIds:[3,4,5]}),
      person(3,{householdMemberId:'b15:child:0',bornDay:-10*365,parentIds:[1,2],agePolicy:'ancestry-lifespan-v1'}),
      person(4,{householdMemberId:'b15:child:1',bornDay:-7*365,parentIds:[1,2],agePolicy:'ancestry-lifespan-v1'}),
      person(5,{householdMemberId:'b19:child:2',bornDay:-20*365,parentIds:[1,2]}),
      person(6,{bornDay:-8*365}), person(7,{householdMemberId:'b19:servant:0'}),
      person(8,{diedDay:-1}),person(9,{bornDay:1}),person(10,{homePlotId:2}),
    ]);
    const before=JSON.stringify({life,founding});
    const {household,brief}=currentHouseholdBrief(founding,life,ordinary);
    expect(household.members.map(m=>m.memberId)).toEqual([1,2,3,4,5,6,7].map(id=>life.villagers[id].householdMemberId));
    expect(brief.bedroomGroups).toEqual([
      ['b15:head','b9:child:0'],['b15:child:0','b15:child:1'],['child:2'],['lodger:6'],['servant:0'],
    ]);
    expect(brief).toMatchObject({homeId:'b19',trade:'labourer',wealth:'common',worksAtHome:false});
    expect(programForBrief('townhouse',brief).groundExtra.some(room=>room.purpose==='servant-room')).toBe(false);
    expect(JSON.stringify({life,founding})).toBe(before);
    expect(currentHouseholdBrief(founding,JSON.parse(JSON.stringify(life)),ordinary)).toEqual({household,brief});
  });

  it('uses ancestry adulthood rather than role labels and gives wealthy children separate rooms',()=>{
    const life=state([person(1,{childIds:[2,3]}),person(2,{race:'Elf',bornDay:-50*365,parentIds:[1],agePolicy:'ancestry-lifespan-v1'}),
      person(3,{race:'Elf',bornDay:-40*365,parentIds:[1],agePolicy:'ancestry-lifespan-v1'})]);
    expect(currentHouseholdBrief(founding,life,ordinary).household.members.slice(1).map(m=>m.ageBand)).toEqual(['child','child']);
    expect(currentHouseholdBrief(founding,life,ordinary).brief.bedroomGroups).toEqual([['lodger:1'],['lodger:2'],['lodger:3']]);
    expect(currentHouseholdBrief(founding,life,{...ordinary,wealth:'wealthy'}).brief.bedroomGroups)
      .toEqual([['lodger:1'],['lodger:2'],['lodger:3']]);
  });

  it('pairs close-age siblings before a much older child of a long-lived ancestry',()=>{
    const life=state([person(1,{childIds:[2,3,4]}),
      person(2,{race:'Elf',bornDay:-49*365,parentIds:[1],agePolicy:'ancestry-lifespan-v1'}),
      person(3,{race:'Elf',bornDay:-365,parentIds:[1],agePolicy:'ancestry-lifespan-v1'}),
      person(4,{race:'Elf',bornDay:-500,parentIds:[1],agePolicy:'ancestry-lifespan-v1'})]);
    expect(currentHouseholdBrief(founding,life,ordinary).brief.bedroomGroups)
      .toEqual([['lodger:1'],['lodger:2'],['lodger:3','lodger:4']]);
  });

  it('does not infer a spouse or sibling from a shared address or founding role',()=>{
    const life=state([person(1,{householdMemberId:'b19:head'}),person(2,{householdMemberId:'b19:spouse'}),
      person(3,{householdMemberId:'b19:child:0',bornDay:-5*365}),person(4,{householdMemberId:'b19:child:1',bornDay:-4*365})]);
    expect(currentHouseholdBrief(founding,life,ordinary).brief.bedroomGroups)
      .toEqual([['head'],['spouse'],['child:0'],['child:1']]);
  });

  it('refuses unresolved living residents instead of allocating too few beds',()=>{
    expect(()=>currentHouseholdBrief(founding,state([person(1,{householdMemberId:undefined})]),ordinary)).toThrow(/unresolved resident identity/);
  });

  for(const spouse of [1,2]) it('refuses inconsistent co-resident spouse facts '+spouse,()=>{
    expect(()=>currentHouseholdBrief(founding,state([person(1,{spouseId:spouse}),person(2)]),ordinary)).toThrow(/spouse facts/);
  });

  it('refuses duplicated person/member keys, nonurban homes and unresolved day',()=>{
    const duplicates=state([person(1),person(2,{householdMemberId:'b19:lodger:1'})]);
    expect(()=>currentHouseholdBrief(founding,duplicates,ordinary)).toThrow(/member identity/);
    const ids=state([person(1),person(2)]); ids.villagers[2].occupantId=1;
    expect(()=>currentHouseholdBrief(founding,ids,ordinary)).toThrow(/person identities/);
    expect(()=>currentHouseholdBrief({...founding,homeId:'farm'},state([]),ordinary)).toThrow(/known urban home/);
    expect(()=>currentHouseholdBrief(founding,state([],NaN),ordinary)).toThrow(/simulation day/);
  });
});
