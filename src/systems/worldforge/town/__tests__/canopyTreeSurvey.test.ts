/** Compare botanical surveys with the real renderer's matrix composition and
 * original wood rings. These source checks do not certify inhabited platforms. */
import {describe,it,expect} from 'vitest';
import {Matrix4,Quaternion,Vector3} from 'three';
import {createHash} from 'node:crypto';
import {grownTreeFor,grownTreeStructureFor,grownTreeHeightM} from '../../vegetation/grownTreeVariants';
import {buildGrownTreeBatches,type GrownTreeBatch} from '../../vegetation/treeBatching';
import {surveyCanopyTreeInstance,type CanopyTreeSurveyInput} from '../canopyTreeSurvey';

function input(biome='Temperate rainforest',variant=0):CanopyTreeSurveyInput {
  const batch:GrownTreeBatch={biome,variant,castShadow:false,count:2,
    position:new Float32Array([11,-3,27,-17,4,-9]),scale:new Float32Array([18.3,7.1]),rotation:new Float32Array([.73,-1.12])};
  return {siteSourceKey:'survey:original',identity:{sourceKey:'survey:original',treeId:'source-tree:17'},batch,instanceIndex:0,sceneOriginM:{x:1200,z:-800}};
}
const hash=(tree:ReturnType<typeof grownTreeFor>)=>{
  const h=createHash('sha256');for(const key of ['positions','normals','colors','indices'] as const)h.update(new Uint8Array(tree[key].buffer,tree[key].byteOffset,tree[key].byteLength));return h.digest('hex');
};

describe('actual tree instance canopy survey',()=>{
  it('consumes the real chunk batch producer with per-variant height and scene offset intact',()=>{
    const scatter={positions:new Float32Array([3.25,2,-4.5]),scales:new Float32Array([.75]),rotations:new Float32Array([.41]),
      biomeCodes:new Uint8Array([0]),biomeTable:['Temperate rainforest'],cacheKey:'owned-source-fixture'};
    const batches=buildGrownTreeBatches([{scatter,offset:[100,-7,200],castShadow:true}]);expect(batches).toHaveLength(1);
    const batch=batches[0],request={...input(),batch},result=surveyCanopyTreeInstance(request);
    if(!result.ok)throw Error(result.reason);
    expect(result.survey.transform.positionM).toEqual([103.25,-5,195.5]);
    expect(result.survey.transform.scale).toBe(Math.fround(.75*grownTreeHeightM(batch.biome,batch.variant)));
    expect(result.survey.asset.variant).toBe(batch.variant);expect(result.survey.asset.biome).toBe(batch.biome);
  });
  it.each([['Temperate rainforest',0],['Tundra',1],['Tropical rainforest',3]] as const)('matches drawn wood rings in %s variant %s', (biome,variant)=>{
    const request=input(biome,variant),tree=grownTreeFor(biome,variant),before=hash(tree),source=grownTreeStructureFor(biome,variant);
    const result=surveyCanopyTreeInstance(request);if(!result.ok)throw Error(result.reason);
    const {batch}=request,position=new Vector3(...Array.from(batch.position.subarray(0,3)) as [number,number,number]);
    const matrix=new Matrix4().compose(position,new Quaternion().setFromAxisAngle(new Vector3(0,1,0),batch.rotation[0]),new Vector3().setScalar(batch.scale[0]));
    // InstancedMesh.setMatrixAt stores these entries in Float32, not doubles.
    matrix.fromArray(Float32Array.from(matrix.elements));
    let checked=0,boxOffset=0;
    for(const branch of source.branches){
      const surveyed=result.survey.branches.find(b=>b.localBranchId===branch.id)!;
      for(let n=0;n<branch.stations.length;n++){
        const center=new Vector3();
        for(let side=0;side<branch.radialSides;side++){
          const offset=(branch.firstVertex+n*branch.radialSides+side)*3;
          const vertex=new Vector3(tree.positions[offset],tree.positions[offset+1],tree.positions[offset+2]).applyMatrix4(matrix);center.add(vertex);
          const bounds=result.survey.protectedWood[boxOffset+Math.max(0,n-1)];
          expect((vertex.x+request.sceneOriginM.x)/.3048).toBeGreaterThanOrEqual(bounds.x-1e-8);
          expect((vertex.x+request.sceneOriginM.x)/.3048).toBeLessThanOrEqual(bounds.x+bounds.width+1e-8);
          expect((vertex.z+request.sceneOriginM.z)/.3048).toBeGreaterThanOrEqual(bounds.y-1e-8);
          expect((vertex.z+request.sceneOriginM.z)/.3048).toBeLessThanOrEqual(bounds.y+bounds.height+1e-8);
          expect(vertex.y/.3048).toBeGreaterThanOrEqual(bounds.bottomFt-1e-8);
          expect(vertex.y/.3048).toBeLessThanOrEqual(bounds.topFt+1e-8);
        }
        center.divideScalar(branch.radialSides);const actual=surveyed.stations[n];
        const exact=new Vector3(...branch.stations[n].center).applyMatrix4(matrix);
        expect(actual.xFt).toBeCloseTo((exact.x+request.sceneOriginM.x)/.3048,8);
        expect(actual.yFt).toBeCloseTo((exact.z+request.sceneOriginM.z)/.3048,8);
        expect(actual.elevationFt).toBeCloseTo(exact.y/.3048,8);
        expect(actual.xFt).toBeCloseTo((center.x+request.sceneOriginM.x)/.3048,3);
        expect(actual.yFt).toBeCloseTo((center.z+request.sceneOriginM.z)/.3048,3);
        expect(actual.elevationFt).toBeCloseTo(center.y/.3048,3);checked++;
      }
      boxOffset+=branch.stations.length-1;
    }
    expect(checked).toBeGreaterThan(10);expect(hash(tree)).toBe(before);expect(tree.structure).toBeUndefined();
    expect(result.survey).not.toHaveProperty('capacityLb');
    expect(result.survey.requiredChecks).toContain('structural-load-rules');
  });
  it('keeps source identity across batch reordering and distinguishes separate instances',()=>{
    const a=input(),first=surveyCanopyTreeInstance(a);if(!first.ok)throw Error(first.reason);
    const b=input();b.batch.position=new Float32Array([-17,4,-9,11,-3,27]);b.batch.scale=new Float32Array([7.1,18.3]);b.batch.rotation=new Float32Array([-1.12,.73]);b.instanceIndex=1;
    expect(surveyCanopyTreeInstance(b)).toEqual(first);
    const other=surveyCanopyTreeInstance({...a,identity:{...a.identity,treeId:'source-tree:18'},instanceIndex:1});
    if(!other.ok)throw Error(other.reason);
    expect(other.survey.branches[0].id).not.toBe(first.survey.branches[0].id);
    const ids=new Set(first.survey.branches.map(b=>b.id));expect(first.survey.branches.every(b=>b.parentId===null||ids.has(b.parentId))).toBe(true);
  });
  it('returns detached source geometry and conservatively encloses every segment endpoint',()=>{
    const request=input(),result=surveyCanopyTreeInstance(request);if(!result.ok)throw Error(result.reason);
    let box=0;for(const branch of result.survey.branches)for(let n=1;n<branch.stations.length;n++){
      const bounds=result.survey.protectedWood[box++];for(const st of [branch.stations[n-1],branch.stations[n]]){
        expect(st.xFt-st.radiusFt).toBeGreaterThanOrEqual(bounds.x-1e-8);
        expect(st.xFt+st.radiusFt).toBeLessThanOrEqual(bounds.x+bounds.width+1e-8);
        expect(st.elevationFt-st.radiusFt).toBeGreaterThanOrEqual(bounds.bottomFt-1e-8);
        expect(st.elevationFt+st.radiusFt).toBeLessThanOrEqual(bounds.topFt+1e-8);
      }
    }
    result.survey.branches[0].stations[0].xFt=999999;result.survey.transform.sceneOriginM.x=999999;
    expect(surveyCanopyTreeInstance(request)).not.toEqual(result);expect(request.sceneOriginM.x).toBe(1200);
    const source=grownTreeStructureFor(request.batch.biome,0);source.branches[0].stations[0].center[0]=99999;
    expect(grownTreeStructureFor(request.batch.biome,0).branches[0].stations[0].center[0]).not.toBe(99999);
  });
  it('refuses bad source identity, incomplete arrays, unsupported transforms and budgets',()=>{
    const a=input();expect(surveyCanopyTreeInstance({...a,identity:{...a.identity,sourceKey:'other'}})).toEqual({ok:false,reason:'source-mismatch'});
    expect(surveyCanopyTreeInstance({...a,instanceIndex:2})).toEqual({ok:false,reason:'invalid-input'});
    expect(surveyCanopyTreeInstance({...a,maxStations:1})).toEqual({ok:false,reason:'budget-exceeded'});
    for(const bad of [0,-1,NaN,Infinity]){const b=input();b.batch.scale[0]=bad;expect(surveyCanopyTreeInstance(b)).toEqual({ok:false,reason:'invalid-input'});}
    const b=input();b.batch.position=new Float32Array(3);expect(surveyCanopyTreeInstance(b)).toEqual({ok:false,reason:'invalid-input'});
  });
  it('refuses a mutated rendered asset rather than assigning it an unrelated hierarchy',()=>{
    const request=input(),tree=grownTreeFor(request.batch.biome,0),old=tree.positions[0];tree.positions[0]=old+1;
    try{expect(surveyCanopyTreeInstance(request)).toEqual({ok:false,reason:'asset-source-unavailable'});}finally{tree.positions[0]=old;}
  });
});
