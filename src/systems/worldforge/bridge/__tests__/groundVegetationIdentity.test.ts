/** Follow real artifact features through scatter, worker-compatible meshing,
 * grown batches and the canopy survey. Metadata cannot grant source admission
 * or change legacy tree transforms, variants or numeric feature IDs. */
import {describe,it,expect,vi} from 'vitest';
import type {LocalArtifact} from '../../artifacts';
import {makeGroundWorld,buildGroundVegetation,buildGroundLoaderFromWorld} from '../groundChunkLoader';
import {handleGroundChunkRequest} from '../groundChunkWorkerCore';
import {buildGrownTreeBatches} from '../../vegetation/treeBatching';
import {featureIdentityKey} from '../../local/featureIdentity';
import * as canopy from '../../town/canopyTreeSurvey';

const sourceKey='world:42/original-local';
function fixture(){
  const local:LocalArtifact={layer:'local',schemaVersion:1,seedPath:'wf:42/local:tree-identity',bounds:{x:0,y:0,width:100,height:100},
    terrain:{widthCells:20,heightCells:20,elevationFt:new Float32Array(400).fill(10),materialIndex:new Uint8Array(400),materials:['grass']},
    features:[{id:7,kind:'tree',x:20,y:30,ownerKey:'tile:A'},{id:7,kind:'tree',x:50,y:60,ownerKey:'tile:B'},{id:7,kind:'tree',x:80,y:80}]};
  return {...makeGroundWorld(local,42,undefined,{skipProps:true}),treeBiome:'Temperate rainforest'};
}

describe('opt-in source tree identity channel',()=>{
  it('separates equal-count metadata revisions and snapshots inline source declarations',async()=>{
    const ground=fixture(),first=buildGroundVegetation(ground,0,0,sourceKey);
    ground.features[0].ownerKey='tile:revised';
    const revised=buildGroundVegetation(ground,0,0,sourceKey);
    expect(revised.trees.positions).toEqual(first.trees.positions);
    expect(revised.trees.cacheKey).not.toBe(first.trees.cacheKey);
    const options={treeSourceKey:sourceKey},load=buildGroundLoaderFromWorld(ground,options);
    options.treeSourceKey='other';
    expect((await load(0,0,'low')).vegetation?.sourceRefs?.[0].sourceKey).toBe(sourceKey);
    expect(()=>buildGroundLoaderFromWorld(ground,{treeSourceKey:' '})).toThrow(/source/i);
  });
  it('detaches references and refuses caller relabeling, duplicate and malformed survey metadata',()=>{
    const scatter=buildGroundVegetation(fixture(),0,0,sourceKey).trees;
    const batch=buildGrownTreeBatches([{scatter,offset:[0,0,0],castShadow:false}])[0];
    const original={...batch.sourceRefs![0]!},input={siteSourceKey:sourceKey,batch,instanceIndex:0,sceneOriginM:{x:0,z:0}};
    scatter.sourceRefs![0].featureKey='changed scatter';
    expect(batch.sourceRefs![0]).toEqual(original);
    const result=canopy.surveySourceCanopyTreeInstance(input);if(!result.ok)throw Error(result.reason);
    result.survey.sourceFeature!.featureKey='changed result';expect(batch.sourceRefs![0]).toEqual(original);
    expect(canopy.surveyCanopyTreeInstance({...input,identity:{sourceKey,treeId:'alias'}})).toEqual({ok:false,reason:'source-mismatch'});
    expect(canopy.surveySourceCanopyTreeInstance({...input,batch:{...batch,sourceRefs:[]}})).toEqual({ok:false,reason:'invalid-input'});
    const duplicated={...batch,count:2,sourceRefs:[{...original},{...original}],
      position:new Float32Array([...batch.position.subarray(0,3),...batch.position.subarray(0,3)]),
      scale:new Float32Array([batch.scale[0],batch.scale[0]]),rotation:new Float32Array([batch.rotation[0],batch.rotation[0]])};
    expect(canopy.surveySourceCanopyTreeInstance({...input,batch:duplicated})).toEqual({ok:false,reason:'source-mismatch'});
  });
  it('retains exact owned and legacy feature keys while leaving the legacy scatter byte shape intact',()=>{
    const ground=fixture(),original=JSON.stringify(ground),legacy=buildGroundVegetation(ground,0,0),bound=buildGroundVegetation(ground,0,0,sourceKey);
    expect(legacy.trees).not.toHaveProperty('sourceRefs');
    expect(bound.trees.sourceRefs).toEqual(ground.features.filter(f=>f.kind==='tree').map(f=>({sourceKey,featureKey:featureIdentityKey(f)})));
    const {sourceRefs:_,cacheKey:__,...newDrawing}=bound.trees,{cacheKey:___,...oldDrawing}=legacy.trees;
    expect(newDrawing).toEqual(oldDrawing);expect(bound.bushes).toEqual(legacy.bushes);expect(bound.understory).toEqual(legacy.understory);
    expect(JSON.stringify(ground)).toBe(original);
    expect(buildGroundVegetation(ground,0,0,'other-source').trees.cacheKey).not.toBe(bound.trees.cacheKey);
    expect(()=>buildGroundVegetation(ground,0,0,' ')).toThrow(/source/i);
  });
  it('keeps inline, worker-core and structured-clone identity output identical',async()=>{
    const ground=fixture(),inline=await buildGroundLoaderFromWorld(ground,{treeSourceKey:sourceKey})(0,0,'low');
    const worker=handleGroundChunkRequest(ground,{cx:0,cy:0,resolution:5,treeSourceKey:sourceKey});
    expect(worker).toEqual(inline);expect(structuredClone(worker).vegetation?.sourceRefs).toEqual(inline.vegetation?.sourceRefs);
    expect(inline.vegetation?.sourceRefs).toHaveLength(3);
  });
  it('carries identity through the actual worker message entry without requiring transferables for strings',async()=>{
    const posted:Array<{id:number;bundle:{vegetation?:{sourceRefs?:unknown[]}}}>=[];
    const entry={onmessage:null as unknown as (event:{data:unknown})=>void,postMessage:(message:typeof posted[number])=>posted.push(message)};
    vi.stubGlobal('self',entry);
    try{
      await import('../../../../components/World3D/groundChunkWorker');
      entry.onmessage({data:{type:'init',ground:fixture()}});
      entry.onmessage({data:{type:'load',id:51,cx:0,cy:0,resolution:5,treeSourceKey:sourceKey}});
      expect(posted[0].id).toBe(51);expect(posted[0].bundle.vegetation?.sourceRefs).toHaveLength(3);
    }finally{vi.unstubAllGlobals();}
  });
  it('keeps each reference paired with its original transform across batching and input reordering',()=>{
    const ground=fixture(),scatter=buildGroundVegetation(ground,0,0,sourceKey).trees;
    const one={scatter,offset:[100,0,200] as const,castShadow:true};
    const batches=buildGrownTreeBatches([one]);
    const refs=batches.flatMap(batch=>batch.sourceRefs??[]);expect(refs).toHaveLength(3);
    expect(new Set(refs.map(ref=>JSON.stringify(ref))).size).toBe(3);
    for(const batch of batches)for(let i=0;i<batch.count;i++){
      const ref=batch.sourceRefs![i]!,index=scatter.sourceRefs!.findIndex(r=>r.featureKey===ref.featureKey);
      expect(batch.position[i*3]).toBe(Math.fround(scatter.positions[index*3]+100));
      const result=canopy.surveySourceCanopyTreeInstance({siteSourceKey:sourceKey,batch,instanceIndex:i,sceneOriginM:{x:0,z:0}});
      if(!result.ok)throw Error(result.reason);expect(result.survey.treeId).toBe(ref.featureKey);expect(result.survey.sourceFeature).toEqual(ref);
    }
    const moved={...one,scatter:{...scatter,sourceRefs:[...scatter.sourceRefs!].reverse(),positions:new Float32Array([...scatter.positions.subarray(6,9),...scatter.positions.subarray(3,6),...scatter.positions.subarray(0,3)]),
      scales:new Float32Array([...scatter.scales].reverse()),rotations:new Float32Array([...scatter.rotations].reverse()),colors:undefined}};
    expect(buildGrownTreeBatches([moved]).flatMap(b=>b.sourceRefs??[]).map(r=>r?.featureKey).sort()).toEqual(refs.map(r=>r?.featureKey).sort());
  });
  it('keeps mixed old/new batches explicitly partial and refuses unavailable or aliased source identities',()=>{
    const ground=fixture(),bound=buildGroundVegetation(ground,0,0,sourceKey).trees;
    const {sourceRefs:_,...old}=bound;
    const batches=buildGrownTreeBatches([{scatter:bound,offset:[0,0,0],castShadow:false},{scatter:old,offset:[200,0,0],castShadow:false}]);
    expect(batches.flatMap(b=>b.sourceRefs??[]).filter(r=>r===null)).toHaveLength(3);
    for(const batch of batches){const i=batch.sourceRefs!.findIndex(r=>r===null);if(i>=0)expect(canopy.surveySourceCanopyTreeInstance({siteSourceKey:sourceKey,batch,instanceIndex:i,sceneOriginM:{x:0,z:0}})).toEqual({ok:false,reason:'identity-unavailable'});}
    expect(()=>buildGrownTreeBatches([{scatter:bound,offset:[0,0,0],castShadow:false},{scatter:bound,offset:[200,0,0],castShadow:false}])).toThrow(/identity|duplicate/i);
    expect(()=>buildGrownTreeBatches([{scatter:{...bound,sourceRefs:[]},offset:[0,0,0],castShadow:false}])).toThrow(/identity|source/i);
  });
});
