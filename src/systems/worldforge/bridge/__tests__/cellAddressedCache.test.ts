/** Entry cache identity must preserve an actual requested place. The old key
 * rounded world-map pixels (3 km each), so two centers in one atlas cell could
 * borrow whichever Region/Local happened to be loaded first. */
import {createHash} from 'node:crypto';
import {afterEach,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import {clearBridgeCaches,getBridgeAtlas,getWorldforgeLocalForCell,installPreparedBridgeAtlas} from '../legacySubmapBridge';
import {computeRegionBounds} from '../../region/generateRegion';
import {FEET_PER_FMG_PIXEL} from '../../adapter/atlasArtifact';
import {findCellAtPoint} from '../../../../components/Worldforge/atlasSvg';

describe('exact center identity in the cell-addressed entry cache',()=>{
  const seed=42;
  let atlas:ReturnType<typeof getBridgeAtlas>,cellId=-1,a:readonly[number,number],b:readonly[number,number];
  beforeAll(()=>{
    atlas=getBridgeAtlas(seed);
    for(let i=0;i<atlas.pack.cells.p.length;i++){
      if(atlas.pack.cells.h[i]<50)continue;
      const p=atlas.pack.cells.p[i],dx=Math.round(p[0]+.2)===Math.round(p[0])?.2:-.2;
      const q=[p[0]+dx,p[1]] as const;
      if(findCellAtPoint(atlas as never,p[0],p[1])!==i||findCellAtPoint(atlas as never,q[0],q[1])!==i)continue;
      cellId=i;a=[p[0],p[1]];b=q;break;
    }
    if(cellId<0)throw Error('No same-cell fractional center fixture found');
    expect(a.map(Math.round)).toEqual(b.map(Math.round));
  },60000);
  const reset=()=>{clearBridgeCaches();installPreparedBridgeAtlas(seed,atlas);};
  beforeEach(reset);afterEach(clearBridgeCaches);
  const read=(center:readonly[number,number])=>getWorldforgeLocalForCell(seed,cellId,{centerPx:center});
  const fingerprint=(value:ReturnType<typeof read>)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

  it('returns each requested source frame while retaining repeated exact-center reuse',()=>{
    const first=read(a),second=read(b);
    expect(first.region.bounds).toEqual(computeRegionBounds(cellId,atlas.pack.cells.p,FEET_PER_FMG_PIXEL,a,100));
    expect(second.region.bounds).toEqual(computeRegionBounds(cellId,atlas.pack.cells.p,FEET_PER_FMG_PIXEL,b,100));
    expect(second.region.bounds).not.toEqual(first.region.bounds);
    expect(second.local.bounds).not.toEqual(first.local.bounds);
    expect(read(a).region).toBe(first.region);expect(read(a).local).toBe(first.local);
    expect(read(b).region).toBe(second.region);expect(read(b).local).toBe(second.local);
  },60000);

  it('rebuilds identical complete sources after cache clearing and reversed request order',()=>{
    const firstA=fingerprint(read(a)),firstB=fingerprint(read(b));
    reset();const secondB=fingerprint(read(b)),secondA=fingerprint(read(a));
    expect(secondA).toBe(firstA);expect(secondB).toBe(firstB);
    expect(firstA).not.toBe(firstB);
  },60000);
});
