import {describe,it,expect,vi} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {ResidentPhysicalSource} from '@/systems/worldforge/townsim/residentPhysicalState';
import type {WorldGenRequest} from '../worldGenCore';
import {residentGroundSignature} from '../residentWorldOwner';
import {restoreRetainedRoofSource} from '../retainedRoofSource';

async function fixture(saved:'legacy'|'modern'='legacy'){
  const request={wfSeed:42,terrainRevision:2,entryCellId:7,hour:12,
    townLife:{677:{layoutRevision:2,villagers:{}}}} as WorldGenRequest;
  const modern={boundsFeet:{x:0,y:0},artifactSeedPath:'wf:42/cell:7',extentMetersX:100,extentMetersZ:100,
    rosters:[{burgId:677}],props:[],buildings:[{id:'wf-plot-677-11',parts:[{tag:'building-history',x:1},
      {tag:'wall',x:2},{furnishing:{level:0,index:0,kind:'chest'},x:3}]}]} as unknown as GroundWorld;
  const legacy=structuredClone(modern);
  legacy.buildings[0].parts.push({tag:'building-history',x:4} as GroundWorld['buildings'][number]['parts'][number]);
  const frame={version:1 as const,worldSeed:42,cellId:7,tileX:7,tileY:0,terrainRevision:2 as const,
    artifactSeedPath:modern.artifactSeedPath!,originFeet:{...modern.boundsFeet!},
    extentMetersX:100,extentMetersZ:100,layouts:{677:2 as const}};
  const {layouts,...base}=frame;
  const source:ResidentPhysicalSource={...base,burgId:677,layoutRevision:2,
    signature:await residentGroundSignature(saved==='legacy'?legacy:modern,frame)};
  const retained={tileX:7,tileY:0,sources:[source]},generateLegacy=vi.fn(async()=>legacy);
  return {modern,legacy,request,source,retained,generateLegacy,input:{ground:modern,request,retained,generateLegacy}};
}

describe('exact retained roof projection restoration',()=>{
  it('keeps a corrected save with no revision flag and never generates legacy',async()=>{
    const f=await fixture('modern'),before=JSON.stringify(f.request);
    const result=await restoreRetainedRoofSource(f.input);
    expect(result).toEqual({ground:f.modern,revision:2});expect(result.ground).toBe(f.modern);
    expect(f.generateLegacy).not.toHaveBeenCalled();expect(JSON.stringify(f.request)).toBe(before);
  });
  it('restores the whole exact legacy source without changing the request, save or either world',async()=>{
    const f=await fixture(),before=JSON.stringify([f.request,f.retained,f.modern,f.legacy]);
    const result=await restoreRetainedRoofSource(f.input);
    expect(result.ground).toBe(f.legacy);expect(result.revision).toBe(1);
    expect(f.generateLegacy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([f.request,f.retained,f.modern,f.legacy])).toBe(before);
  });
  it.each(['props','furnishing','terrain'])('refuses unrelated %s drift even when the candidate matches saved bytes',async(field)=>{
    const f=await fixture();
    if(field==='props')f.modern.props.push({defId:'unrelated'} as never);
    else if(field==='furnishing')f.modern.buildings[0].parts[2].x=99;
    else (f.modern as unknown as {heights:Float32Array}).heights=new Float32Array([3]);
    await expect(restoreRetainedRoofSource(f.input)).rejects.toThrow('more than roof history');
  });
  it('refuses an unknown fingerprint instead of reseeding or relabeling it',async()=>{
    const f=await fixture();f.source.signature='0'.repeat(64);
    await expect(restoreRetainedRoofSource(f.input)).rejects.toThrow('Neither roof projection');
    expect(f.source.signature).toBe('0'.repeat(64));
  });
  it.each(['tile','layout','conflicting-source','duplicate'])('refuses a stale or ambiguous %s frame before legacy work',async(field)=>{
    const f=await fixture();
    if(field==='tile')f.retained.tileX=9;
    else if(field==='layout')f.source.layoutRevision=1;
    else if(field==='duplicate')f.retained.sources.push({...f.source});
    else f.retained.sources.push({...f.source,burgId:678,signature:'0'.repeat(64)});
    await expect(restoreRetainedRoofSource(f.input)).rejects.toThrow('generated frame');
    expect(f.generateLegacy).not.toHaveBeenCalled();
  });
  it('keeps an explicitly selected exact legacy source and refuses an explicit mismatch',async()=>{
    const f=await fixture();f.request.roofHistoryRevision=1;
    expect((await restoreRetainedRoofSource({...f.input,ground:f.legacy})).revision).toBe(1);
    await expect(restoreRetainedRoofSource(f.input)).rejects.toThrow('explicit legacy');
    expect(f.generateLegacy).not.toHaveBeenCalled();
  });
  it('requires complete receipts and an explicit terrain recipe',async()=>{
    const f=await fixture();
    await expect(restoreRetainedRoofSource({...f.input,retained:{...f.retained,sources:[]}})).rejects.toThrow('explicit complete frame');
    delete f.request.terrainRevision;
    await expect(restoreRetainedRoofSource(f.input)).rejects.toThrow('explicit complete frame');
    expect(f.generateLegacy).not.toHaveBeenCalled();
  });
});
