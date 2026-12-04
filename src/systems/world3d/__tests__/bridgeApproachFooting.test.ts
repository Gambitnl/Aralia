/** Bridge review land and paving must share source-checked, bounded detail. */
import { describe, expect, it } from 'vitest';
import { bridgeApproachFootingDetails } from '../bridgeApproachFooting';
import { proposeBridgeApproachProfile, bridgeApproachFootprint } from '../bridgeApproachProfile';
import { footingDetailReady } from '../terrainFootingDetail';
import { buildFootingMeshes } from '../footingMeshJob';

const cornersM=[{x:10,z:10},{x:26,z:10},{x:26,z:16},{x:10,z:16}];
const heightAt=(x:number,z:number)=>.01*x+.02*z;
function deck() {
  const result=proposeBridgeApproachProfile({cornersM,topY:1,sourceKey:'source',sourceRevision:'epoch',heightAt});
  if (!result.ok) throw Error(result.reason);
  return {kind:'bridge',cornersM,topY:1,approachProfile:result.profile};
}

describe('bridge construction footing',()=>{
  it('binds side-landing coordinates to the actual outside bank samples',()=>{
    const d=deck(),side=proposeBridgeApproachProfile({cornersM,topY:1,sourceKey:'source',sourceRevision:'epoch',heightAt,
      sideLandings:[{left:true,right:false},{left:true,right:false}]});
    if(!side.ok)throw Error(side.reason);
    const extended={...d,approachProfile:side.profile};
    const details=bridgeApproachFootingDetails([extended],'source','epoch',heightAt);
    expect(details).toHaveLength(1);
    expect(bridgeApproachFootingDetails([extended],'source','epoch',(x,z)=>heightAt(x,z)+(z<10?.01:0))).toEqual([]);
  });
  it('covers construction and a bank margin without altering its profile',()=>{
    const d=deck(),before=JSON.stringify(d);
    const details=bridgeApproachFootingDetails([d],'source','epoch',heightAt);
    expect(details).toHaveLength(1);
    for(const p of bridgeApproachFootprint(d.approachProfile)) {
      expect(Math.abs(p.x-details[0].centerX)).toBeLessThan(details[0].innerRadius);
      expect(Math.abs(p.z-details[0].centerZ)).toBeLessThan(details[0].innerRadius);
    }
    expect(details[0].maxEdgeM).toBe(.25);
    expect(JSON.stringify(d)).toBe(before);
  });
  it('merges touching bank windows before they repeatedly clip the same fine triangles',()=>{
    const a=deck();
    const shifted=cornersM.map(p=>({x:p.x+10,z:p.z+5}));
    const proposal=proposeBridgeApproachProfile({cornersM:shifted,topY:1.5,sourceKey:'source',sourceRevision:'epoch',heightAt});
    if(!proposal.ok)throw Error(proposal.reason);
    const b={kind:'bridge',cornersM:shifted,topY:1.5,approachProfile:proposal.profile};
    const details=bridgeApproachFootingDetails([a,b],'source','epoch',heightAt);
    expect(details).toHaveLength(1);
    for(const p of [a,b].flatMap(d=>bridgeApproachFootprint(d.approachProfile)))
      expect(Math.max(Math.abs(p.x-details[0].centerX),Math.abs(p.z-details[0].centerZ))).toBeLessThan(details[0].innerRadius);
  });
  it('refuses foreign, stale, changed-bank and legacy proposals',()=>{
    const d=deck();
    for(const [key,epoch,sample] of [[undefined,'epoch',heightAt],['other','epoch',heightAt],
      ['source','old',heightAt],['source','epoch',(x:number,z:number)=>heightAt(x,z)+.01],
      ['source','epoch',()=>NaN]] as const)
      expect(bridgeApproachFootingDetails([d],key,epoch,sample)).toEqual([]);
    expect(bridgeApproachFootingDetails([{...d,approachProfile:undefined}],'source','epoch',heightAt)).toEqual([]);
    expect(bridgeApproachFootingDetails([{...d,topY:2}],'source','epoch',heightAt)).toEqual([]);
  });
  it('waits for the complete patch and chunk ring',()=>{
    const [detail]=bridgeApproachFootingDetails([deck()],'source','epoch',heightAt);
    const keys=new Set<string>();
    for(let x=-3;x<=4;x++)for(let z=-3;z<=4;z++)keys.add(`${x}|${z}`);
    expect(footingDetailReady(detail,keys,16)).toBe(true);
    keys.delete('-1|-1');
    expect(footingDetailReady(detail,keys,16)).toBe(false);
  });
  it('prepares matching terrain, paving and verge heights in the existing complete batch',()=>{
    const [detail]=bridgeApproachFootingDetails([deck()],'source','epoch',heightAt);
    const terrain={positions:new Float32Array([0,0,0,32,0,0,0,0,32,32,0,32]),
      indices:new Uint32Array([0,2,1,1,2,3]),normals:new Float32Array([0,1,0,0,1,0,0,1,0,0,1,0]),colors:new Float32Array(12).fill(.5)};
    const roads={...terrain,positions:terrain.positions.map((v,i)=>i%3===1?.3:v),
      road:new Float32Array(16),terrainLift:new Float32Array(4).fill(.3)};
    const original=Array.from(terrain.positions);
    const {heightAt:_heightAt,...spec}=detail;
    const [batch]=buildFootingMeshes({id:1,chunks:[{key:'0|0',cx:0,cy:0,terrain,roads,roadVerges:roads}],
      terrainDetails:[spec],roadDetails:[spec],refineVerges:true},heightAt);
    // Existing paving compresses the ordinary 30 cm authoring lift to 3 mm
    // drawing separation. Keep that policy while matching the canonical bank.
    for(const [mesh,lift]of [[batch.terrain,0],...batch.roads.map(r=>[r,.003] as const),[batch.roadVerges!,.003]] as const) {
      let checked=0;
      for(let i=0;i<mesh.positions.length;i+=3) {
        const x=mesh.positions[i],z=mesh.positions[i+2];
        if(Math.max(Math.abs(x-detail.centerX),Math.abs(z-detail.centerZ))>=detail.innerRadius)continue;
        expect(mesh.positions[i+1]).toBeCloseTo(heightAt(x,z)+lift,5);checked++;
      }
      expect(checked).toBeGreaterThan(20);
    }
    expect(Array.from(terrain.positions)).toEqual(original);
  });
});
