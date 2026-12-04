/** Construction must fit occupied land and its caller's physical connections. */
import {describe,expect,it} from 'vitest';
import {fitBridgeConstruction, type BridgeConstructionFitInput} from '../bridgeConstructionFit';
import {footprintDistance} from '../../worldforge/props/propFootprint';
const cornersM=[{x:20,z:10},{x:40,z:10},{x:40,z:18},{x:20,z:18}];
const query=():BridgeConstructionFitInput=>({cornersM,topY:1,sourceKey:'source',sourceRevision:'epoch',heightAt:()=>0,
  occupied:[],clearanceM:.6,connectionsFit:()=>true});

describe('occupied-land bridge fitting',()=>{
  it('keeps a clear connected source shape unchanged, but still checks its connections',()=>{
    let checked=0;const q=query();q.connectionsFit=()=>{checked++;return true;};
    const result=fitBridgeConstruction(q);
    expect(result.ok).toBe(true);if(!result.ok)throw Error(result.reason);
    expect(result.candidate.retreatM).toEqual([0,0]);
    expect(result.candidate.cornersM).toEqual(cornersM);expect(checked).toBe(1);
  });
  it('retracts construction instead of deleting an occupied home, and honors connection refusals',()=>{
    const q=query();q.occupied=[{id:'home',cornersM:[{x:42,z:8},{x:48,z:8},{x:48,z:20},{x:42,z:20}]}];
    const before=JSON.stringify(q);let rejected=0;
    q.connectionsFit=c=>{if(c.retreatM[1]<2){rejected++;return false;}return true;};
    const result=fitBridgeConstruction(q);
    expect(result.ok).toBe(true);if(!result.ok)throw Error(result.reason);
    expect(result.candidate.retreatM).toEqual([0,2]);
    expect(result.refusals.occupied).toBeGreaterThan(0);expect(rejected).toBeGreaterThan(0);
    expect(footprintDistance(result.candidate.footprint,q.occupied[0].cornersM)).toBeGreaterThanOrEqual(.6);
    expect(JSON.stringify(q)).toBe(before);
  });
  it('returns a bounded refusal when no physical connection is accepted',()=>{
    let checked=0;const q=query();q.connectionsFit=()=>{checked++;return false;};
    const result=fitBridgeConstruction(q);
    expect(result.ok).toBe(false);expect(result.attempted).toBe(81);
    expect(result.refusals.connection).toBe(checked);expect(checked).toBeGreaterThan(0);
    if(result.ok)throw Error('Unexpected adoption');expect(result.reason).toBe('no-clear-connected-site');
  });
  it('preserves a rotated span axis and refuses unknown occupied geometry or excessive search work',()=>{
    const q=query();q.cornersM=cornersM.map(p=>({x:100-p.z,z:200+p.x}));
    q.connectionsFit=c=>c.retreatM[0]>=1&&c.retreatM[1]>=2;
    const result=fitBridgeConstruction(q);expect(result.ok).toBe(true);
    if(!result.ok)throw Error(result.reason);
    expect(result.candidate.retreatM).toEqual([1,2]);
    expect(result.candidate.cornersM[0]).toEqual({x:90,z:221});
    expect(result.candidate.cornersM[1]).toEqual({x:90,z:238});
    for(const input of [{...q,occupied:[{id:'unknown',cornersM:[]}]},{...q,retreatStepM:.001},
      {...q,clearanceM:NaN},{...q,maxRetreatM:Infinity}])
      expect(fitBridgeConstruction(input)).toMatchObject({ok:false,reason:'invalid-query',attempted:0});
  });
});
