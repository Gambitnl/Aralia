/** Shared source detail needs owner/id identity across crops. These fixtures
 * verify that new ownership cannot reinterpret a legacy edit or saved plant. */
import {describe,expect,it} from 'vitest';
import type {LocalArtifact,LocalFeature} from '../../artifacts';
import {featureIdentityKey} from '../../local/featureIdentity';
import {applyDeltas} from '../applyDeltas';
import {serializeDeltas,deserializeDeltas} from '../serialize';
import {OWNED_FEATURE_DELTA_OPERATION_VERSION,type WorldDelta} from '../types';

const path='wf:42/cell:3/local:50-50';
function artifact(x=0):LocalArtifact {
  const features:LocalFeature[]=[
    {id:7,kind:'tree',x:20,y:30,ownerKey:'tile:A'},
    {id:7,kind:'bush',x:60,y:30,ownerKey:'tile:B'},
    {id:7,kind:'boulder',x:90,y:30},
  ];
  return {layer:'local',schemaVersion:1,seedPath:x?path+'/other-view':path,
    bounds:{x,y:0,width:100,height:100},featureOwners:['tile:A','tile:B'],
    terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array([10]),materialIndex:new Uint8Array([0]),materials:['grass']},
    features:features.filter(f=>f.x>=x&&f.x<x+100)};
}
function delta(operation:WorldDelta['operation'],owner='tile:A',sequence=1,origin=path):WorldDelta {
  const id=operation.kind==='add-feature'?operation.feature.id:'featureId' in operation?operation.featureId:0;
  return {id:'edit:'+sequence,schemaVersion:1,opVersion:OWNED_FEATURE_DELTA_OPERATION_VERSION,
    artifactSeedPath:origin,featureOwnerKey:owner,entityKey:featureIdentityKey({ownerKey:owner,id}),sequence,operation};
}

describe('source-owned feature replay',()=>{
  it('removes only the requested owner when numeric ids collide',()=>{
    const base=artifact(),before=JSON.stringify(base);
    const result=applyDeltas(base,[delta({kind:'remove-feature',featureId:7})]);
    expect(result.warnings).toEqual([]);
    expect(result.artifact.features.map(featureIdentityKey)).toEqual(['feature:["tile:B",7]','feature:7']);
    expect(JSON.stringify(base)).toBe(before);
  });
  it('keeps unscoped legacy removals on legacy features only',()=>{
    const old={...delta({kind:'remove-feature',featureId:7}),opVersion:1,featureOwnerKey:undefined};
    const result=applyDeltas(artifact(),[old]);
    expect(result.artifact.features.map(f=>f.ownerKey)).toEqual(['tile:A','tile:B']);
  });
  it('sets state by owner and causal order across authoring view paths',()=>{
    const early=delta({kind:'set-feature-state',featureId:7,key:'burnt',value:false},'tile:B',1,'z:view');
    const late=delta({kind:'set-feature-state',featureId:7,key:'burnt',value:true},'tile:B',2,'a:view');
    const a=applyDeltas(artifact(),[late,early]),b=applyDeltas(artifact(),[early,late]);
    expect(a).toEqual(b);
    expect(a.artifact.features.map(f=>f.data?.burnt)).toEqual([undefined,true,undefined]);
  });
  it('replays the same source edit in overlapping crops without replacing equal numeric ids',()=>{
    const feature:LocalFeature={id:7,kind:'sapling',ownerKey:'tile:A',x:70,y:40};
    const edit=delta({kind:'add-feature',feature});
    for(const base of [artifact(),artifact(50)]){
      const result=applyDeltas(base,[edit]);
      expect(result.warnings).toEqual([]);
      expect(result.artifact.features.find(f=>f.ownerKey==='tile:A')).toEqual(feature);
      expect(result.artifact.features.find(f=>f.ownerKey==='tile:B')?.kind).toBe('bush');
      expect(result.artifact.features.find(f=>!f.ownerKey)?.kind).toBe('boulder');
    }
  });
  it('keeps an out-of-crop addition saved for its real view',()=>{
    const edit=delta({kind:'add-feature',feature:{id:8,kind:'tree',ownerKey:'tile:A',x:120,y:40}});
    expect(applyDeltas(artifact(),[edit]).artifact.features.some(f=>f.id===8)).toBe(false);
    expect(applyDeltas(artifact(50),[edit]).artifact.features.some(f=>f.id===8)).toBe(true);
    expect(deserializeDeltas(serializeDeltas([edit]))).toEqual({deltas:[edit],warnings:[]});
  });
  it('ignores an owner that this view has not declared, even when a numeric id matches',()=>{
    const base={...artifact(),featureOwners:['tile:B']};
    expect(applyDeltas(base,[delta({kind:'remove-feature',featureId:7})]).artifact.features).toEqual(base.features);
  });
  it('does not enroll a legacy artifact into ownership while replaying a new edit',()=>{
    const base=artifact();delete base.featureOwners;
    const before=JSON.stringify(base);
    expect(applyDeltas(base,[delta({kind:'remove-feature',featureId:7})]).artifact.features).toEqual(base.features);
    expect(JSON.stringify(base)).toBe(before);
  });
  it.each([
    {...delta({kind:'remove-feature',featureId:7}),featureOwnerKey:''},
    delta({kind:'shape-ground',shape:{} as never}),
    delta({kind:'add-feature',feature:{id:8,kind:'tree',ownerKey:'tile:B',x:70,y:40}}),
    {...delta({kind:'remove-feature',featureId:7}),opVersion:1},
    {...delta({kind:'remove-feature',featureId:7}),entityKey:'feature:8'},
  ])('retains malformed or wrongly versioned source edits as skipped evidence',edit=>{
    const result=applyDeltas(artifact(),[edit]);
    expect(result.warnings).toHaveLength(1);
    expect(result.artifact.features).toEqual(artifact().features);
    expect(deserializeDeltas(serializeDeltas([edit])).deltas).toEqual([edit]);
  });
  it('keeps legacy object keys exact and owned keys unambiguous',()=>{
    expect(featureIdentityKey({id:7})).toBe('feature:7');
    expect(featureIdentityKey({id:7,ownerKey:'A:8'})).not.toBe(featureIdentityKey({id:8,ownerKey:'A:7'}));
    expect(featureIdentityKey({id:7,ownerKey:'tile:A'})).not.toBe(featureIdentityKey({id:7,ownerKey:'tile:B'}));
  });
});
