/** Body identities must survive duplicate names and home/work packets. These
 * joins qualify no geometry, admission or rendered character dimensions. */
import {describe,expect,it} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ResidentPhysicalBatch} from '@/systems/worldforge/townsim/residentPhysicalState';
import {entranceResidentIdentities,measureResidentBody} from '../measureEntranceResidents';

function fixture(){
  const person={burgId:379,householdMemberId:'b7:head',id:12,name:'Ned',race:'Elf',ageBand:'adult'};
  const ground={buildings:[{occupants:[person]},{occupants:[{...person}]}]} as unknown as GroundWorld;
  const batches=[{burgId:379,positions:[{occupantId:12,memberId:'b7:head'}]}] as ResidentPhysicalBatch[];
  return {ground,batches,person};
}
describe('entrance measured resident joins',()=>{
  it('joins repeated home/work packets by exact household identity and recipe',()=>{
    const f=fixture();expect(entranceResidentIdentities(f.ground,f.batches)).toEqual([
      {key:'379:b7:head',identity:{id:12,race:'Elf',ageBand:'adult'}}]);
  });
  it.each(['member','occupant','burg','age','race'] as const)('refuses a missing or conflicting %s join',kind=>{
    const f=fixture();
    if(kind==='member')f.batches[0].positions[0].memberId='different';
    if(kind==='occupant')f.batches[0].positions[0].occupantId++;
    if(kind==='burg')f.batches[0].burgId++;
    if(kind==='age')f.ground.buildings[1].occupants![0].ageBand='child';
    if(kind==='race')f.ground.buildings[1].occupants![0].race='Goliath';
    expect(()=>entranceResidentIdentities(f.ground,f.batches)).toThrow();
  });
  it('keeps duplicate display names distinct and refuses duplicate captured bodies',()=>{
    const f=fixture();f.ground.buildings[0].occupants!.push({...f.person,id:13,householdMemberId:'b7:spouse'} as never);
    f.batches[0].positions.push({...f.batches[0].positions[0],occupantId:13,memberId:'b7:spouse'});
    expect(entranceResidentIdentities(f.ground,f.batches).map(p=>p.key)).toEqual(['379:b7:head','379:b7:spouse']);
    f.batches[0].positions.push({...f.batches[0].positions[0]});
    expect(()=>entranceResidentIdentities(f.ground,f.batches)).toThrow('duplicated');
  });
});

describe('source identity body measurement',()=>{
  it('refuses cancellation without needing an accepted pose',()=>{
    const controller=new AbortController();controller.abort(new Error('Canceled fresh source'));
    expect(()=>measureResidentBody({id:18,ageBand:'adult',race:'Elf'},controller.signal)).toThrow('Canceled fresh source');
  });
  it('refuses incomplete crowd geometry instead of certifying the detailed body alone',()=>{
    expect(()=>measureResidentBody({id:18,ageBand:'adult',race:'Elf'},new AbortController().signal)).toThrow('crowd body frames');
  });
});
