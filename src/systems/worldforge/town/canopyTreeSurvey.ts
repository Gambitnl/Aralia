/** Bind real grown wood to the exact transform already used by tree batching.
 * Survey coordinates use Worldforge horizontal x/y feet and separate elevation.
 * Low-level proposals accept explicit references; createCanopyTreeSource checks
 * them against the owning local artifact, actual scatter and packed transform.
 * Batch indices remain transient addresses. No normal forest/settlement caller
 * opts in yet. Wood bounds cannot certify capacity, traversal or saved custody. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 08/11/2026, 16:29:52
 * Dependents: None (Orphan)
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GrownTreeBatch} from '../vegetation/treeBatching';
import type {VegetationSourceRef} from '../../world3d/types';
import {Matrix4,Quaternion,Vector3} from 'three';
import {grownTreeFor,grownTreeStructureFor,GROWN_VARIANTS_PER_BIOME} from '../vegetation/grownTreeVariants';
import {feetFromMeters,metersFromFeet} from '../units';
import type {CanopyVolume} from './canopySettlement';
import type {LocalArtifact} from '../artifacts';
import {buildGroundVegetation,type GroundWorld} from '../bridge/groundChunkLoader';
import {featureIdentityKey} from '../local/featureIdentity';
import {partitionGrownTreeInstances} from '../vegetation/treeInstancePartition';
import {grownTreeHeightM} from '../vegetation/grownTreeVariants';
import {WORLD3D_CONFIG} from '../../world3d/config';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';

export interface CanopyTreeSurveyInput {
  siteSourceKey:string;
  identity:{sourceKey:string;treeId:string};
  batch:GrownTreeBatch;
  instanceIndex:number;
  /** Batches draw scene meters; the source ground origin restores world X/Z. */
  sceneOriginM:{x:number;z:number};
  maxStations?:number;
}
export interface CanopyWoodStation {xFt:number;yFt:number;elevationFt:number;radiusFt:number}
export interface CanopyTreeSurvey {
  kind:'grown-tree-instance-survey-v1';status:'proposal';sourceKey:string;treeId:string;
  sourceFeature?:VegetationSourceRef;
  asset:{biome:string;variant:number;seed:number};
  transform:{positionM:[number,number,number];scale:number;yawRad:number;sceneOriginM:{x:number;z:number}};
  branches:Array<{id:string;localBranchId:string;parentId:string|null;stations:CanopyWoodStation[]}>;
  protectedWood:CanopyVolume[];
  requiredChecks:readonly ['canonical-instance-identity','structural-load-rules','physical-access','source-save-admission'];
}
export type CanopyTreeSurveyResult={ok:true;survey:CanopyTreeSurvey}|{ok:false;reason:'invalid-input'|'identity-unavailable'|'source-mismatch'|'asset-source-unavailable'|'budget-exceeded'};

/** Survey the source reference attached to a drawn instance. Batch indices are
 * addresses only. Missing or ambiguous references cannot become durable trees.
 * Structural capacity, traversal and saved-source admission remain separate gates. */
export function surveySourceCanopyTreeInstance(input:Omit<CanopyTreeSurveyInput,'identity'>):CanopyTreeSurveyResult {
  const refs=input.batch.sourceRefs,i=input.instanceIndex;
  if(!Number.isSafeInteger(i)||i<0||i>=input.batch.count)return {ok:false,reason:'invalid-input'};
  if(refs===undefined)return {ok:false,reason:'identity-unavailable'};
  if(refs.length!==input.batch.count)return {ok:false,reason:'invalid-input'};
  const ref=refs[i];
  if(ref===null)return {ok:false,reason:'identity-unavailable'};
  if(!ref||typeof ref.sourceKey!=='string'||!ref.sourceKey.trim()||typeof ref.featureKey!=='string'||!ref.featureKey.trim())
    return {ok:false,reason:'invalid-input'};
  if(refs.filter(r=>r?.sourceKey===ref.sourceKey&&r.featureKey===ref.featureKey).length!==1)
    return {ok:false,reason:'source-mismatch'};
  const result=surveyCanopyTreeInstance({...input,identity:{sourceKey:ref.sourceKey,treeId:ref.featureKey}});
  return result.ok?{ok:true,survey:{...result.survey,sourceFeature:{...ref}}}:result;
}

/** Rotation and uniform scale deliberately mirror VegetationTreeField's
 * Matrix4.compose, including Float32 batch values and the true centered asset.
 * Source roots need not lie at local X/Z zero. Nothing moves the drawn tree. */
export function surveyCanopyTreeInstance(input:CanopyTreeSurveyInput):CanopyTreeSurveyResult {
  const {batch,instanceIndex:i,identity,sceneOriginM}=input;
  const budget=input.maxStations??10000;
  if(!input.siteSourceKey?.trim()||!identity?.sourceKey?.trim()||!identity.treeId?.trim()||
    !Number.isSafeInteger(i)||i<0||!Number.isSafeInteger(batch.count)||i>=batch.count||
    !Number.isInteger(batch.variant)||batch.variant<0||batch.variant>=GROWN_VARIANTS_PER_BIOME||
    batch.position.length!==batch.count*3||batch.scale.length!==batch.count||batch.rotation.length!==batch.count||
    !Number.isSafeInteger(budget)||budget<=0)return {ok:false,reason:'invalid-input'};
  if(identity.sourceKey!==input.siteSourceKey)return {ok:false,reason:'source-mismatch'};
  if(batch.sourceRefs !== undefined) {
    if(batch.sourceRefs.length!==batch.count)return {ok:false,reason:'invalid-input'};
    const ref=batch.sourceRefs[i];
    if(ref && (ref.sourceKey!==identity.sourceKey || ref.featureKey!==identity.treeId))
      return {ok:false,reason:'source-mismatch'};
  }
  const positionM:[number,number,number]=[batch.position[i*3],batch.position[i*3+1],batch.position[i*3+2]];
  const scale=batch.scale[i],yawRad=batch.rotation[i];
  if(![...positionM,scale,yawRad,sceneOriginM.x,sceneOriginM.z].every(Number.isFinite)||scale<=0)
    return {ok:false,reason:'invalid-input'};
  let source:ReturnType<typeof grownTreeStructureFor>;
  try{source=grownTreeStructureFor(batch.biome,batch.variant);}catch{return {ok:false,reason:'asset-source-unavailable'};}
  if(source.branches.reduce((n,b)=>n+b.stations.length,0)>budget)return {ok:false,reason:'budget-exceeded'};
  const matrix=new Matrix4().compose(new Vector3(...positionM),new Quaternion().setFromAxisAngle(new Vector3(0,1,0),yawRad),new Vector3().setScalar(scale));
  // setMatrixAt writes a Float32 instance buffer. Match that final packing,
  // rather than silently surveying the slightly different double matrix.
  matrix.fromArray(Float32Array.from(matrix.elements));
  const point=(p:ArrayLike<number>)=>{
    const v=new Vector3(p[0],p[1],p[2]).applyMatrix4(matrix);
    return {xFt:feetFromMeters(sceneOriginM.x+v.x),yFt:feetFromMeters(sceneOriginM.z+v.z),elevationFt:feetFromMeters(v.y)};
  };
  // Tuple encoding prevents delimiter collisions between different tree IDs.
  const id=(local:string)=>JSON.stringify([identity.sourceKey,identity.treeId,local]);
  const branches=source.branches.map(branch=>({id:id(branch.id),localBranchId:branch.id,
    parentId:branch.parentId===null?null:id(branch.parentId),stations:branch.stations.map(st=>({
      ...point(st.center),radiusFt:feetFromMeters(scale*st.radius),
    }))}));
  const protectedWood:CanopyVolume[]=[];
  const asset=grownTreeFor(batch.biome,batch.variant);
  for(const [index,branch]of branches.entries())for(let n=1;n<branch.stations.length;n++){
    const a=branch.stations[n-1],b=branch.stations[n];
    let x=Math.min(a.xFt-a.radiusFt,b.xFt-b.radiusFt),y=Math.min(a.yFt-a.radiusFt,b.yFt-b.radiusFt),
      maxX=Math.max(a.xFt+a.radiusFt,b.xFt+b.radiusFt),maxY=Math.max(a.yFt+a.radiusFt,b.yFt+b.radiusFt),
      bottomFt=Math.min(a.elevationFt-a.radiusFt,b.elevationFt-b.radiusFt),topFt=Math.max(a.elevationFt+a.radiusFt,b.elevationFt+b.radiusFt);
    // Include actual packed wood vertices as well as the conservative spheres.
    // This covers source/vertex rounding without an arbitrary clearance pad.
    const sourceBranch=source.branches[index];
    for(const station of [n-1,n])for(let side=0;side<sourceBranch.radialSides;side++){
      const offset=(sourceBranch.firstVertex+station*sourceBranch.radialSides+side)*3;
      const v=point(asset.positions.subarray(offset,offset+3));
      x=Math.min(x,v.xFt);y=Math.min(y,v.yFt);maxX=Math.max(maxX,v.xFt);maxY=Math.max(maxY,v.yFt);
      bottomFt=Math.min(bottomFt,v.elevationFt);topFt=Math.max(topFt,v.elevationFt);
    }
    protectedWood.push({x,y,width:maxX-x,height:maxY-y,bottomFt,topFt});
  }
  return {ok:true,survey:{kind:'grown-tree-instance-survey-v1',status:'proposal',sourceKey:identity.sourceKey,treeId:identity.treeId,
    asset:{biome:batch.biome,variant:batch.variant,seed:source.seed},
    transform:{positionM,scale,yawRad,sceneOriginM:{...sceneOriginM}},branches,protectedWood,
    requiredChecks:['canonical-instance-identity','structural-load-rules','physical-access','source-save-admission']}};
}

type SourceSurveyInput=Omit<CanopyTreeSurveyInput,'identity'|'siteSourceKey'>;
export type CanopyTreeSourceResult=({ok:true;survey:CanopyTreeSurvey;sourceMatch:{
  scope:'local-artifact-and-ground-scatter';artifactSeedPath:string;featureKey:string;sourceKey:string;
}}|Exclude<CanopyTreeSurveyResult,{ok:true}>|{ok:false;reason:'source-changed'|'instance-mismatch'|'feature-unavailable'});
export interface CanopyTreeSource {
  readonly sourceKey:string;
  readonly treeCount:number;
  readonly excluded:readonly Readonly<{featureKey:string;reason:'different-producer'|'not-drawn'}>[];
  /** Scene origin is the existing renderer's ground-window origin in meters.
   * Returned horizontal feet restore the artifact origin once. Elevation stays
   * in the rendered ground datum, not the artifact's absolute terrain altitude. */
  survey(input:SourceSurveyInput):CanopyTreeSourceResult;
}
interface SourceTreeDraw {
  featureKey:string;cx:number;cy:number;positionM:[number,number,number];
  scale:number;rotation:number;biome:string;variant:number;heightM:number;assetSignature:string;
}
interface SourceBudget {maxTrees:number;maxChunks:number}
const compareKey=(a:string,b:string)=>a<b?-1:a>b?1:0;

/** Observe the existing producer; never grow a second forest or infer identity
 * from a batch index. This synchronous, bounded proposal operation is not for
 * the render loop. Only local-artifact trees are owned here: civic planting
 * still needs its own town-source authority rather than an invented local ID. */
function observeTreeSource(local:LocalArtifact,ground:GroundWorld,budget:SourceBudget){
  const bounds=local?.bounds,size=WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  if(local?.layer!=='local'||typeof local.seedPath!=='string'||!local.seedPath.trim()||
    !Number.isSafeInteger(local.schemaVersion)||local.schemaVersion<1||!bounds||
    ![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite)||bounds.width<=0||bounds.height<=0||
    ground.artifactSeedPath!==local.seedPath||ground.boundsFeet?.x!==bounds.x||ground.boundsFeet?.y!==bounds.y||
    !Array.isArray(local.features)||!Array.isArray(ground.features))throw Error('Canopy artifact source does not match this ground');
  const localTrees=local.features.filter(f=>f.kind==='tree');
  const groundTrees=ground.features.filter(f=>f.kind==='tree'||f.kind==='townTree');
  if(localTrees.length>budget.maxTrees||groundTrees.length>budget.maxTrees)throw Error('Canopy tree observation budget exceeded');
  const canonical=new Map<string,typeof localTrees[number]>(),actual=new Map<string,typeof groundTrees[number]>();
  for(const feature of localTrees){
    const key=featureIdentityKey(feature);
    if(!Number.isSafeInteger(feature.id)||feature.id<0||![feature.x,feature.y].every(Number.isFinite)||
      (feature.dens!==undefined&&!Number.isFinite(feature.dens))||
      (feature.ownerKey!==undefined&&(typeof feature.ownerKey!=='string'||!feature.ownerKey.trim()))||canonical.has(key))
      throw Error('Invalid or duplicate artifact tree identity');
    canonical.set(key,feature);
  }
  for(const feature of groundTrees){
    const key=featureIdentityKey(feature);
    if(actual.has(key))throw Error('Duplicate ground tree identity');
    actual.set(key,feature);
    if(feature.kind==='tree'&&!canonical.has(key))throw Error('Ground tree feature has no owning artifact source');
  }
  const chunks=new Map<string,{cx:number;cy:number}>();
  for(const [key,feature]of canonical){
    const drawn=actual.get(key);
    if(!drawn||drawn.kind!=='tree'||drawn.xM!==metersFromFeet(feature.x-bounds.x)||
      drawn.zM!==metersFromFeet(feature.y-bounds.y)||drawn.dens!==feature.dens)
      throw Error('Artifact tree feature differs from the actual ground source');
    const cx=Math.floor(drawn.xM/size),cy=Math.floor(drawn.zM/size);
    if(!Number.isSafeInteger(cx)||!Number.isSafeInteger(cy))throw Error('Artifact tree chunk is invalid');
    chunks.set(`${cx},${cy}`,{cx,cy});
  }
  if(chunks.size>budget.maxChunks)throw Error('Canopy chunk observation budget exceeded');
  const trees:SourceTreeDraw[]=[],seen=new Set<string>(),assets=new Map<string,{heightM:number;assetSignature:string}>();
  for(const {cx,cy}of [...chunks.values()].sort((a,b)=>a.cx-b.cx||a.cy-b.cy)){
    // The placeholder names only this observation pass, not a world source.
    // The content-derived final source key is supplied to normal loaders later.
    const scatter=buildGroundVegetation(ground,cx,cy,'canopy-tree-observation').trees;
    if(scatter.positions.length===0)continue;
    for(const bucket of partitionGrownTreeInstances(scatter)){
      const assetKey=JSON.stringify([bucket.biome,bucket.variant]);
      for(const i of bucket.instanceIndices){
        const key=scatter.sourceRefs![i].featureKey;
        if(!canonical.has(key))continue;
        if(seen.has(key))throw Error('Duplicate drawn artifact tree identity');
        seen.add(key);
        let asset=assets.get(assetKey);
        if(!asset){
          asset={heightM:grownTreeHeightM(bucket.biome,bucket.variant),assetSignature:residentSourceDigest(grownTreeFor(bucket.biome,bucket.variant))};
          assets.set(assetKey,asset);
        }
        trees.push({featureKey:key,cx,cy,positionM:[scatter.positions[i*3],scatter.positions[i*3+1],scatter.positions[i*3+2]],
          scale:scatter.scales[i],rotation:scatter.rotations[i],biome:bucket.biome,variant:bucket.variant,...asset});
      }
    }
  }
  trees.sort((a,b)=>compareKey(a.featureKey,b.featureKey));
  const excluded: Array<{featureKey:string;reason:'different-producer'|'not-drawn'}>=groundTrees.filter(f=>f.kind==='townTree')
    .map(f=>({featureKey:featureIdentityKey(f),reason:'different-producer'}));
  for(const key of canonical.keys())if(!seen.has(key))excluded.push({featureKey:key,reason:'not-drawn'});
  excluded.sort((a,b)=>compareKey(a.featureKey,b.featureKey));
  // Include original tree facts and terrain, observed placement, variant and
  // actual cached asset bytes. This is a tree observation, not a substitute
  // for the separately owned complete ground/world/save source signature.
  const body={version:1,artifact:{seedPath:local.seedPath,schemaVersion:local.schemaVersion,bounds,terrain:local.terrain,
    trees:[...canonical].sort(([a],[b])=>compareKey(a,b)).map(([,f])=>f)},
    ground:{cols:ground.cols,rows:ground.rows,extentMetersX:ground.extentMetersX,extentMetersZ:ground.extentMetersZ,treeBiome:ground.treeBiome},
    trees,excluded};
  return {sourceKey:`canopy-tree-source-v1:${residentSourceDigest(body)}`,trees,excluded};
}

/** Bind a proposal to an exact local-tree producer. The owner rechecks current
 * facts on each survey and refuses drift; it never updates its accepted key,
 * rerolls a tree, changes a save or enrolls an existing settlement. */
export function createCanopyTreeSource(local:LocalArtifact,ground:GroundWorld,
  options:{maxTrees?:number;maxChunks?:number}={}):CanopyTreeSource {
  const budget={maxTrees:options.maxTrees??10000,maxChunks:options.maxChunks??1024};
  if(!Object.values(budget).every(n=>Number.isSafeInteger(n)&&n>0))throw Error('Invalid canopy observation budget');
  const captured=observeTreeSource(local,ground,budget),byKey=new Map(captured.trees.map(tree=>[tree.featureKey,tree]));
  // Copy the artifact origin before callers can mutate the original objects.
  const artifactSeedPath=local.seedPath,origin={x:local.bounds.x,y:local.bounds.y};
  return Object.freeze({sourceKey:captured.sourceKey,treeCount:captured.trees.length,
    excluded:Object.freeze(captured.excluded.map(item=>Object.freeze({...item}))),
    survey(input:SourceSurveyInput):CanopyTreeSourceResult {
      const {batch,instanceIndex:i,sceneOriginM}=input;
      if(!Number.isSafeInteger(i)||i<0||!Number.isSafeInteger(batch.count)||i>=batch.count||
        !sceneOriginM||![sceneOriginM.x,sceneOriginM.z].every(Number.isFinite)||
        batch.position.length!==batch.count*3||batch.scale.length!==batch.count||batch.rotation.length!==batch.count)
        return {ok:false,reason:'invalid-input'};
      if(batch.sourceRefs===undefined)return {ok:false,reason:'identity-unavailable'};
      if(batch.sourceRefs.length!==batch.count)return {ok:false,reason:'invalid-input'};
      const ref=batch.sourceRefs[i];
      if(!ref)return {ok:false,reason:'identity-unavailable'};
      if(ref.sourceKey!==captured.sourceKey)return {ok:false,reason:'source-mismatch'};
      const tree=byKey.get(ref.featureKey);
      if(!tree)return {ok:false,reason:'feature-unavailable'};
      try{if(observeTreeSource(local,ground,budget).sourceKey!==captured.sourceKey)return {ok:false,reason:'source-changed'};}
      catch{return {ok:false,reason:'source-changed'};}
      // Match buildGrownTreeBatches after worldToScene and final Float32 packing.
      // Adding the scene origin to an already rounded world position is not
      // equivalent, especially after a shifted or fractional scene origin.
      const expected=[Math.fround(tree.positionM[0]+(tree.cx*WORLD3D_CONFIG.CHUNK_WORLD_SIZE-sceneOriginM.x)),
        tree.positionM[1],Math.fround(tree.positionM[2]+(tree.cy*WORLD3D_CONFIG.CHUNK_WORLD_SIZE-sceneOriginM.z))];
      if(batch.biome!==tree.biome||batch.variant!==tree.variant||expected.some((value,n)=>value!==batch.position[i*3+n])||
        batch.scale[i]!==Math.fround(tree.scale*tree.heightM)||batch.rotation[i]!==tree.rotation)
        return {ok:false,reason:'instance-mismatch'};
      const result=surveySourceCanopyTreeInstance({...input,siteSourceKey:captured.sourceKey,
        sceneOriginM:{x:sceneOriginM.x+metersFromFeet(origin.x),z:sceneOriginM.z+metersFromFeet(origin.y)}});
      return result.ok?{...result,sourceMatch:{scope:'local-artifact-and-ground-scatter',artifactSeedPath,
        featureKey:tree.featureKey,sourceKey:captured.sourceKey}}:result;
    },
  });
}
