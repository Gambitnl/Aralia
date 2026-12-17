import { describe, it, expect } from 'vitest';
import type { GroundWorld } from '../groundChunkLoader';
import { groundWaterMovementAt } from '../groundWaterMovement';
import { insideSealedCellar, planWaterfrontFoundation, waterfrontParts } from '../waterfrontFoundations';
import { groundProposalSupportHeight } from '../../../world3d/groundBuildingMotion';

type House = GroundWorld['buildings'][number];
function fixture(cellar: boolean): House {
  const b: House = {
    id:'test', role:'house', xM:20, zM:10, wallWidthM:6, wallDepthM:4, heightM:3,
    cornersM:[{x:17,z:8},{x:23,z:8},{x:23,z:12},{x:17,z:12}],
    parts:[{x:0,z:0,w:6,d:4,h:.1,colorHex:'#654321',walkSurface:'floor'}],
  };
  if (cellar) b.parts.push({x:0,z:0,w:4,d:3,baseY:-3,h:.1,colorHex:'#616263',walkSurface:'floor'});
  return b;
}

function world(b: House): GroundWorld {
  return {cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),
    extentMetersX:48,extentMetersZ:48,features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],
    roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[b],rosters:[],occupants:[],
    rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[1.5,1.5]}]};
}

describe('ordinary water and house supports',()=>{
  it('uses the entire footprint, including a wet corner and a dry centroid',()=>{
    const b=fixture(false);
    const bed=(x:number,z:number)=>x>=22 && z>=11 ? .2:1.75;
    b.waterfront=planWaterfrontFoundation(b,1.75,bed,()=>1.5);
    expect(b.waterfront).toMatchObject({piles:true,baseY:2.15});
    const frame=waterfrontParts(b,bed);
    const posts=frame.filter(p=>p.w===.3&&p.d===.3);
    expect(posts.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...posts.map(p=>p.h))).toBeGreaterThan(2);
    b.parts.push(...frame);
    expect(groundProposalSupportHeight(world(b),{xM:20,zM:10,yM:2.25})).toBeCloseTo(2.25);
  });
  it('keeps the ground floor in place when only a sealed cellar reaches water',()=>{
    const b=fixture(true);
    b.waterfront=planWaterfrontFoundation(b,2,()=>2,()=>1.5);
    expect(b.waterfront).toMatchObject({piles:false,baseY:2,cellar:{bottom:-3}});
    expect(waterfrontParts(b,()=>2)).toHaveLength(5);
    const g=world(b), feet={xM:20,zM:10,yM:-.9};
    expect(groundWaterMovementAt(g,feet,{}).mode).toBe('dry');
    expect(groundWaterMovementAt(g,{...feet,xM:23},{}).mode).toBe('blocked');
    expect(insideSealedCellar(b,{...feet,yM:2})).toBe(false);
    expect(insideSealedCellar(b,{...feet,yM:-2})).toBe(false);
  });
  it('keeps piles and beams outside a rotated, offset cellar and joins the sills edge to edge', () => {
    const b = fixture(true);
    b.cornersM = [{x:18,z:7},{x:18,z:13},{x:22,z:13},{x:22,z:7}];
    Object.assign(b.parts[1], {x:1.2, z:.5});
    b.waterfront = planWaterfrontFoundation(b, 1.5, () => 1.2, () => 1.5);
    expect(insideSealedCellar(b, {xM:21.9,zM:13,yM:0})).toBe(true);
    expect(insideSealedCellar(b, {xM:18.1,zM:13,yM:0})).toBe(false);
    const c = b.waterfront!.cellar!;
    const parts = waterfrontParts(b, () => 1.2);
    const posts = parts.filter(p => p.w === .3 && p.d === .3);
    const beams = parts.filter(p => p.baseY === -.24);
    expect(parts.filter(p => p.tag === 'cellar-seal')).toHaveLength(5);
    expect([...beams, ...posts].every(p => p.tag === 'timber-support')).toBe(true);
    expect(beams).toHaveLength(4);
    expect(posts.length).toBeGreaterThan(4);
    for (const p of posts) {
      expect(Math.max(c.left - p.x, p.x - c.right, c.front - p.z, p.z - c.back)).toBeGreaterThan(.289);
      expect(p.baseY! + p.h).toBeCloseTo(-.24);
      expect(beams.some(q => Math.abs(p.x-q.x) <= q.w/2 && Math.abs(p.z-q.z) <= q.d/2)).toBe(true);
    }
    for (const p of beams) for (const q of beams) {
      if (p === q) continue;
      const overlapX = (p.w+q.w)/2 - Math.abs(p.x-q.x);
      const overlapZ = (p.d+q.d)/2 - Math.abs(p.z-q.z);
      expect(Math.min(overlapX, overlapZ)).toBeLessThan(1e-8);
    }
  });
  it('leaves dry plots unchanged and retains a cellar under a wet ground floor',()=>{
    const b=fixture(true);
    expect(planWaterfrontFoundation(b,4,()=>4,()=>undefined)).toBeUndefined();
    expect(planWaterfrontFoundation(b,6,()=>6,()=>1.5)).toBeUndefined();
    b.waterfront=planWaterfrontFoundation(b,1.5,()=>1.5,()=>1.5);
    expect(b.waterfront).toMatchObject({piles:true,cellar:{bottom:-3}});
    expect(waterfrontParts(b,()=>1).some(p=>p.w===.3&&p.d===.3)).toBe(true);
  });
});
