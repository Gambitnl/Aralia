/** Evidence must copy actual mounted neighbors without filling missing people
 * from saved positions or sampling a retired generation. No save owner runs. */
import {describe,it,expect,vi} from 'vitest';
import {snapshotResidentMovementEvidence} from '../residentMovementEvidence';
import type {ResidentSourceInspection} from '@/services/saveLoad/residentPhysicalCapture';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ActorBody} from '../actorPersonalSpace';

function fixture(){
  const ground={} as GroundWorld;
  const body:ActorBody={xM:1,yM:2,zM:3,radiusM:.4,heightM:1.8,
    footprint:{minXM:-.2,maxXM:.2,minZM:-.3,maxZM:.3,yawRad:0}};
  const bodies=new Map([['player',{...body}],['resident:677:b20:head',{...body}],['companion:other',{...body,footprint:undefined}]]);
  const inspection={kind:'ready',observedAt:'2026-11-08T13:00:00.000Z',towns:[{
    source:{burgId:677,signature:'current-source'},roster:{occupants:[]},plan:{},positions:[
      {occupantId:26,memberId:'b20:head',xM:1,yM:2,zM:3},
      {occupantId:24,memberId:'b24:head',xM:4,yM:2,zM:3},
    ],
  }]} as unknown as Extract<ResidentSourceInspection,{kind:'ready'}>;
  const read=vi.fn(()=>bodies),reader={ground,read},footfall={ground,at:100,pose:{xM:1,yM:2,zM:3}};
  return {ground,body,bodies,inspection,read,reader,footfall};
}
describe('on-demand resident collision evidence',()=>{
  it('retains the household join when numeric render packets change, without adopting a numeric namesake',()=>{
    const f=fixture();
    // Native Bororod capture: stable b20:head has numeric occupant26. The
    // collision owner uses the former; the original diagnostic used the latter.
    f.inspection.towns[0].positions[0].occupantId=847;
    f.bodies.set('resident:677:847',{...f.body});
    const result=snapshotResidentMovementEvidence(f.ground,f.reader,f.inspection,f.footfall,150);
    expect(result.kind).toBe('ready');if(result.kind!=='ready')throw Error(result.reason);
    expect(result.missingResidentBodies).toEqual(['resident:677:b24:head']);
    expect(result.unmatchedBodies).toEqual(['companion:other','resident:677:847']);
    expect(result.poseMismatches).toEqual([]);
  });
  it('does not borrow the same household key from a different town',()=>{
    const f=fixture(),other=structuredClone(f.inspection.towns[0]);other.source.burgId=678;
    other.positions=other.positions.slice(0,1);f.inspection.towns.push(other);
    const result=snapshotResidentMovementEvidence(f.ground,f.reader,f.inspection,f.footfall,150);
    expect(result.kind==='ready'&&result.missingResidentBodies).toEqual(['resident:677:b24:head','resident:678:b20:head']);
  });
  it('keeps all current actors, labels missing/unmatched bodies, and detaches every copied payload',()=>{
    const f=fixture(),before=JSON.stringify(f.inspection);
    const result=snapshotResidentMovementEvidence(f.ground,f.reader,f.inspection,f.footfall,150);
    expect(result.kind).toBe('ready');if(result.kind!=='ready')throw Error(result.reason);
    expect(result.bodies.map(b=>b.key)).toEqual([...f.bodies.keys()]);
    expect(result.missingResidentBodies).toEqual(['resident:677:b24:head']);
    expect(result.unmatchedBodies).toEqual(['companion:other']);
    expect(result.radiusOnlyBodies).toEqual(['companion:other']);
    expect(result.poseMismatches).toEqual([]);
    expect(f.read).toHaveBeenCalledOnce();expect(JSON.stringify(f.inspection)).toBe(before);
    f.bodies.get('resident:677:b20:head')!.footprint!.minXM=-99;
    f.bodies.get('resident:677:b20:head')!.xM=99;f.bodies.clear();
    f.inspection.towns[0].positions[0].xM=88;f.inspection.towns[0].source.signature='changed';
    expect(result.bodies[1].body.xM).toBe(1);expect(result.bodies[1].body.footprint!.minXM).toBe(-.2);
    expect(result.towns[0].positions[0].xM).toBe(1);expect(result.towns[0].source.signature).toBe('current-source');
  });
  it('reports disagreement rather than moving the body to the accepted pose',()=>{
    const f=fixture();f.bodies.get('resident:677:b20:head')!.xM=5;
    const result=snapshotResidentMovementEvidence(f.ground,f.reader,f.inspection,f.footfall,150);
    expect(result.kind==='ready'&&result.poseMismatches).toEqual(['resident:677:b20:head']);
    expect(f.bodies.get('resident:677:b20:head')!.xM).toBe(5);
  });
  it.each(['reader','footfall','age','future','source'] as const)('refuses %s before touching the reader',failure=>{
    const f=fixture();
    if(failure==='reader')f.reader.ground={} as GroundWorld;
    if(failure==='footfall')f.footfall.ground={} as GroundWorld;
    if(failure==='age')f.footfall.at=-1000;
    if(failure==='future')f.footfall.at=151;
    const inspection:ResidentSourceInspection=failure==='source'?{kind:'unavailable',reason:'Retired owner'}:f.inspection;
    expect(snapshotResidentMovementEvidence(f.ground,f.reader,inspection,f.footfall,150).kind).toBe('unavailable');
    expect(f.read).not.toHaveBeenCalled();
  });
  it.each(['missing-player','wrong-player','invalid-body'] as const)('refuses %s without inventing feet',failure=>{
    const f=fixture();
    if(failure==='missing-player')f.bodies.delete('player');
    if(failure==='wrong-player')f.bodies.get('player')!.xM=9;
    if(failure==='invalid-body')f.bodies.get('resident:677:b20:head')!.heightM=NaN;
    expect(snapshotResidentMovementEvidence(f.ground,f.reader,f.inspection,f.footfall,150).kind).toBe('unavailable');
  });
});
