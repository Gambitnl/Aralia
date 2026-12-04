/** A canopy proposal must match the owning artifact and the actual ground
 * scatter, including the renderer's Float32 packing and shifted scene origin.
 * None of these source fixtures qualifies a mounted scene or a saved home. */
import {describe,it,expect} from 'vitest';
import type {LocalArtifact} from '../../artifacts';
import {makeGroundWorld,buildGroundVegetation,type GroundWorld} from '../../bridge/groundChunkLoader';
import {buildGrownTreeBatches,type GrownTreeBatch} from '../../vegetation/treeBatching';
import {grownTreeFor} from '../../vegetation/grownTreeVariants';
import {featureIdentityKey} from '../../local/featureIdentity';
import {WORLD3D_CONFIG} from '../../../world3d/config';
import {metersFromFeet} from '../../units';
import * as canopy from '../canopyTreeSurvey';

function fixture(){
  const local:LocalArtifact={layer:'local',schemaVersion:1,seedPath:'wf:42/local:canopy-source',
    bounds:{x:12000.125,y:-6000.75,width:1000,height:700},
    terrain:{widthCells:20,heightCells:20,elevationFt:new Float32Array(400).fill(10),materialIndex:new Uint8Array(400),materials:['grass']},
    features:[{id:7,ownerKey:'tile:A',kind:'tree',x:12020.125,y:-5970.75,dens:0.4},
      {id:7,ownerKey:'tile:B',kind:'tree',x:12470.125,y:-5440.75},
      {id:7,kind:'tree',x:12960.125,y:-5340.75}]};
  const ground:GroundWorld={...makeGroundWorld(local,42,undefined,{skipProps:true}),treeBiome:'Temperate rainforest'};
  return {local,ground};
}
const origin={x:42.125,z:-53.75};
function batches(ground:GroundWorld,sourceKey:string,sceneOriginM=origin){
  const size=WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const chunks=new Map(ground.features.filter(f=>f.kind==='tree'||f.kind==='townTree').map(f=>{
    const cx=Math.floor(f.xM/size),cy=Math.floor(f.zM/size);return [`${cx},${cy}`,{cx,cy}];
  }));
  return buildGrownTreeBatches([...chunks.values()].map(({cx,cy})=>({
    scatter:buildGroundVegetation(ground,cx,cy,sourceKey).trees,
    offset:[cx*size-sceneOriginM.x,0,cy*size-sceneOriginM.z] as const,castShadow:true,
  })));
}
function firstInput(batch:GrownTreeBatch,sceneOriginM=origin){return {batch,instanceIndex:0,sceneOriginM};}

describe('canopy tree source matched to its real artifact producer',()=>{
  it('binds owned and legacy artifact trees through actual scatter/batching with absolute feet restored once',()=>{
    const {local,ground}=fixture(),before=JSON.stringify({local,ground}),source=canopy.createCanopyTreeSource(local,ground);
    expect(source.treeCount).toBe(3);expect(source.sourceKey).not.toBe(local.seedPath);
    const seen:string[]=[];
    for(const batch of batches(ground,source.sourceKey))for(let i=0;i<batch.count;i++){
      const input={batch,instanceIndex:i,sceneOriginM:origin},actual=source.survey(input);
      expect(actual.ok).toBe(true);if(!actual.ok)throw Error(actual.reason);
      const key=batch.sourceRefs![i]!.featureKey;seen.push(key);
      expect(actual.sourceMatch).toMatchObject({artifactSeedPath:local.seedPath,featureKey:key,scope:'local-artifact-and-ground-scatter'});
      const expected=canopy.surveySourceCanopyTreeInstance({...input,siteSourceKey:source.sourceKey,
        sceneOriginM:{x:origin.x+metersFromFeet(local.bounds.x),z:origin.z+metersFromFeet(local.bounds.y)}});
      expect(expected.ok).toBe(true);if(!expected.ok)throw Error(expected.reason);
      expect(actual.survey).toEqual(expected.survey);
      expect(actual.survey.branches[0].stations[0].xFt).toBeGreaterThan(10000);
      expect(actual.survey.branches[0].stations[0].yFt).toBeLessThan(-4000);
      expect(actual.survey.requiredChecks).toContain('source-save-admission');
    }
    expect(seen.sort()).toEqual(local.features.map(featureIdentityKey).sort());expect(JSON.stringify({local,ground})).toBe(before);
  });
  it('rejects forged transforms even when the reference string, artifact and source key match',()=>{
    const {local,ground}=fixture(),source=canopy.createCanopyTreeSource(local,ground),batch=batches(ground,source.sourceKey)[0];
    const moved={...batch,position:batch.position.slice()};moved.position[0]+=1;
    // The transport-only API deliberately cannot establish the source pose.
    expect(canopy.surveySourceCanopyTreeInstance({...firstInput(moved),siteSourceKey:source.sourceKey}).ok).toBe(true);
    expect(source.survey(firstInput(moved))).toEqual({ok:false,reason:'instance-mismatch'});
    const resized={...batch,scale:batch.scale.slice()};resized.scale[0]*=1.1;
    expect(source.survey(firstInput(resized))).toEqual({ok:false,reason:'instance-mismatch'});
    const turned={...batch,rotation:batch.rotation.slice()};turned.rotation[0]+=.1;
    expect(source.survey(firstInput(turned))).toEqual({ok:false,reason:'instance-mismatch'});
    expect(source.survey(firstInput({...batch,variant:(batch.variant+1)%4}))).toEqual({ok:false,reason:'instance-mismatch'});
    expect(source.survey(firstInput({...batch,biome:'Tundra'}))).toEqual({ok:false,reason:'instance-mismatch'});
  });
  it('keeps identity stable across feature and loaded-chunk reordering while respecting shifted scene packing',()=>{
    const {local,ground}=fixture(),first=canopy.createCanopyTreeSource(local,ground);
    local.features.reverse();ground.features.reverse();
    const reordered=canopy.createCanopyTreeSource(local,ground);expect(reordered.sourceKey).toBe(first.sourceKey);
    const shifted={x:512.123456789,z:1024.987654321};
    for(const batch of batches(ground,first.sourceKey,shifted))expect(first.survey(firstInput(batch,shifted)).ok).toBe(true);
    expect(first.survey(firstInput(batches(ground,first.sourceKey,shifted)[0],origin))).toEqual({ok:false,reason:'instance-mismatch'});
  });
  it('refuses mismatched artifact paths, origins, feature coordinates, density and duplicate legacy keys',()=>{
    expect(canopy.createCanopyTreeSource).toBeTypeOf('function');
    for(const change of [
      ({ground}:ReturnType<typeof fixture>)=>{ground.artifactSeedPath='another';},
      ({ground}:ReturnType<typeof fixture>)=>{ground.boundsFeet!.x+=1;},
      ({ground}:ReturnType<typeof fixture>)=>{ground.features[0].xM+=1;},
      ({ground}:ReturnType<typeof fixture>)=>{ground.features[0].dens=.9;},
      ({ground}:ReturnType<typeof fixture>)=>{ground.features.pop();},
      ({local}:ReturnType<typeof fixture>)=>{local.features.push({...local.features[2]});},
    ]){const input=fixture();change(input);expect(()=>canopy.createCanopyTreeSource(input.local,input.ground)).toThrow(/source|artifact|feature|identity/i);}
  });
  it('refuses source drift instead of silently relabeling the same drawn batch',()=>{
    const {local,ground}=fixture(),source=canopy.createCanopyTreeSource(local,ground),input=firstInput(batches(ground,source.sourceKey)[0]);
    ground.features[0].xM+=1;
    expect(source.survey(input)).toEqual({ok:false,reason:'source-changed'});
    const fresh=fixture(),other=canopy.createCanopyTreeSource(fresh.local,fresh.ground),old=firstInput(batches(fresh.ground,other.sourceKey)[0]);
    fresh.ground.treeBiome='Tundra';expect(other.survey(old)).toEqual({ok:false,reason:'source-changed'});
  });
  it('does not claim town planting as a local artifact tree or accept unbound references',()=>{
    const {local,ground}=fixture();ground.features.push({id:88,kind:'townTree',xM:40,zM:40,dens:.9});
    const source=canopy.createCanopyTreeSource(local,ground);
    expect(source.treeCount).toBe(3);expect(source.excluded).toContainEqual({featureKey:'feature:88',reason:'different-producer'});
    for(const batch of batches(ground,source.sourceKey)){
      const i=batch.sourceRefs!.findIndex(ref=>ref?.featureKey==='feature:88');
      if(i>=0)expect(source.survey({batch,instanceIndex:i,sceneOriginM:origin})).toEqual({ok:false,reason:'feature-unavailable'});
    }
    const batch=batches(ground,source.sourceKey)[0],{sourceRefs:_,...legacy}=batch;
    expect(source.survey(firstInput(legacy))).toEqual({ok:false,reason:'identity-unavailable'});
    const other={...batch,sourceRefs:batch.sourceRefs!.map(ref=>ref?{...ref,sourceKey:'claimed'}:null)};
    expect(source.survey(firstInput(other))).toEqual({ok:false,reason:'source-mismatch'});
  });
  it('detects changed asset geometry and bounds explicit observation work',()=>{
    const {local,ground}=fixture(),source=canopy.createCanopyTreeSource(local,ground),batch=batches(ground,source.sourceKey)[0];
    const asset=grownTreeFor(batch.biome,batch.variant),before=asset.positions[0];
    try{asset.positions[0]+=.25;expect(source.survey(firstInput(batch))).toEqual({ok:false,reason:'source-changed'});}
    finally{asset.positions[0]=before;}
    expect(()=>canopy.createCanopyTreeSource(local,ground,{maxTrees:2})).toThrow(/budget/i);
    expect(()=>canopy.createCanopyTreeSource(local,ground,{maxChunks:1})).toThrow(/budget/i);
  });
  it.each(['Tundra','Tropical rainforest'])('uses the actual %s asset and source while retaining the same owning artifact',biome=>{
    const {local,ground}=fixture();ground.treeBiome=biome;
    const source=canopy.createCanopyTreeSource(local,ground);
    for(const batch of batches(ground,source.sourceKey)){
      const result=source.survey(firstInput(batch));expect(result.ok).toBe(true);
      if(!result.ok)throw Error(result.reason);expect(result.survey.asset.biome).toBe(biome);
    }
  });
  it('retains a cleared tree as an explicit exclusion and refuses it as a drawn support',()=>{
    const {local,ground}=fixture(),unfiltered=canopy.createCanopyTreeSource(local,ground);
    const oldBatch=batches(ground,unfiltered.sourceKey).find(b=>b.sourceRefs!.some(r=>r?.featureKey===featureIdentityKey(local.features[0])))!;
    const f=ground.features[0],ring=[{x:f.xM-1,z:f.zM-1},{x:f.xM+1,z:f.zM-1},{x:f.xM+1,z:f.zM+1},{x:f.xM-1,z:f.zM+1}];
    ground.townKeepOuts=[{burgId:1,ring,minX:f.xM-2,maxX:f.xM+2,minZ:f.zM-2,maxZ:f.zM+2}];
    expect(unfiltered.survey(firstInput(oldBatch))).toEqual({ok:false,reason:'source-changed'});
    const source=canopy.createCanopyTreeSource(local,ground);expect(source.treeCount).toBe(2);
    expect(source.excluded).toContainEqual({featureKey:featureIdentityKey(local.features[0]),reason:'not-drawn'});
    expect(Object.isFrozen(source.excluded)).toBe(true);
    const i=oldBatch.sourceRefs!.findIndex(r=>r?.featureKey===featureIdentityKey(local.features[0]));
    const claimed={...oldBatch,sourceRefs:oldBatch.sourceRefs!.map(r=>r?{...r,sourceKey:source.sourceKey}:null)};
    expect(source.survey({batch:claimed,instanceIndex:i,sceneOriginM:origin})).toEqual({ok:false,reason:'feature-unavailable'});
  });
});
