/** Independent legacy-byte and Node SHA-256 oracles protect saved source
 * identities. The large repeated source checks bounded intermediate writes,
 * rather than allocating a production town or weakening its fingerprint. */
import {describe,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {residentSourceDigest,writeResidentSourceJson} from '../residentSourceDigest';
import {residentGroundSignature} from '../residentWorldOwner';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';

function legacy(value:unknown):unknown {
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'){if(!Number.isFinite(value))throw Error('non-finite');return value;}
  if(value instanceof Map)return {map:[...value].map(([k,v])=>[legacy(k),legacy(v)])};
  if(ArrayBuffer.isView(value))return {typed:value.constructor.name,values:Array.from(value as unknown as ArrayLike<number>).map(legacy)};
  if(Array.isArray(value))return value.map(legacy);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,legacy(v)]));
  throw Error('unsupported');
}
const oracle=(value:unknown)=>createHash('sha256').update(JSON.stringify(legacy(value))).digest('hex');

describe('resident source fingerprint bytes',()=>{
  it('uses bounded encoding in the actual ground owner without changing structural exclusions',async()=>{
    const structure={buildings:[{parts:[{tag:'wall',x:1},{tag:'occupant',name:'scheduled marker'}]}],heights:new Float32Array([1,2]),rosters:[{name:'Ned'}]};
    const ground={...structure,hostiles:[{x:4}],hiddenSites:[{x:5}],dungeonEntrances:[{x:6}],occupants:[{x:7}]} as unknown as GroundWorld;
    const frame={} as Parameters<typeof residentGroundSignature>[1];
    const expected=oracle({version:1,frame,structure:{...structure,buildings:[{parts:[{tag:'wall',x:1}]}]}}),stringify=JSON.stringify;
    const guard=vi.spyOn(JSON,'stringify').mockImplementation(((v:unknown)=>{
      if(v!==null&&typeof v==='object')throw Error('whole-container serialization forbidden');
      return stringify(v);
    }) as typeof JSON.stringify);
    try{expect(await residentGroundSignature(ground,frame)).toBe(expected);}finally{guard.mockRestore();}
  });
  const sparseArray: unknown[] = [1, 2, 3]; delete sparseArray[1];
  it.each([
    null,true,-0,1e-7,'roof 🌲 \\ \n \u0000 \ud800',
    {z:1,a:2,missing:undefined,'10':'ten','2':'two','01':'one','4294967295':'last'},
    new Map([[2,{x:1}],['first',[1,2]]] as Array<[unknown,unknown]>),
    {f:new Float32Array([0,-0,.1,-2]),u:new Uint32Array([4294967295,2]),empty:new DataView(new ArrayBuffer(4))},
    sparseArray,new Date('2020-01-01'),
  ].map(value=>[value]))('matches the original canonical encoding and independent SHA-256 for %j',value=>{
    const chunks:string[]=[];writeResidentSourceJson(value,text=>chunks.push(text));
    expect(chunks.join('')).toBe(JSON.stringify(legacy(value)));
    expect(residentSourceDigest(value)).toBe(oracle(value));
  });
  it('keeps Map and roster order meaningful, while object insertion order is immaterial',()=>{
    expect(residentSourceDigest({b:2,a:1})).toBe(residentSourceDigest({a:1,b:2}));
    expect(residentSourceDigest(new Map([[1,2],[3,4]]))).not.toBe(residentSourceDigest(new Map([[3,4],[1,2]])));
    expect(residentSourceDigest(['Ned','Ada'])).not.toBe(residentSourceDigest(['Ada','Ned']));
  });
  it('streams a repeated roof source without serializing any whole container',()=>{
    const value=Array(4096).fill({roof:new Float32Array(Array.from({length:64},(_,i)=>i/3)),name:'Slate 🌲'});
    const expected=oracle(value),stringify=JSON.stringify;
    const guard=vi.spyOn(JSON,'stringify').mockImplementation(((v:unknown)=>{
      if(v!==null&&typeof v==='object')throw Error('whole-container serialization forbidden');
      return stringify(v);
    }) as typeof JSON.stringify);
    try{
      let total=0,max=0,writes=0;const hash=createHash('sha256');
      writeResidentSourceJson(value,text=>{max=Math.max(max,text.length);total+=text.length;writes++;hash.update(text);});
      expect(max).toBeLessThanOrEqual(65536);expect(total).toBeGreaterThan(1000000);expect(writes).toBeGreaterThan(16);
      expect(hash.digest('hex')).toBe(expected);expect(residentSourceDigest(value)).toBe(expected);
    }finally{guard.mockRestore();}
  });
  it('preserves UTF-8 at long string boundaries and hashes late source changes',()=>{
    const text='a'.repeat(65534)+'🌲'.repeat(40000)+'\ud800';
    expect(residentSourceDigest(text)).toBe(oracle(text));
    expect(residentSourceDigest({roof:text,tail:1})).not.toBe(residentSourceDigest({roof:text,tail:2}));
  });
  it.each([NaN,Infinity,-Infinity,undefined,()=>0,1n])('refuses unsupported source data %s',value=>{
    expect(()=>residentSourceDigest(value)).toThrow(/non-finite|unsupported/);
  });
  it('refuses cycles but retains repeated shared source values',()=>{
    const shared={a:1};expect(residentSourceDigest([shared,shared])).toBe(oracle([shared,shared]));
    const cycle:unknown[]=[];cycle.push(cycle);expect(()=>residentSourceDigest(cycle)).toThrow('cycle');
  });
});
