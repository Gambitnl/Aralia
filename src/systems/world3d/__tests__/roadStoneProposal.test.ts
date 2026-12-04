import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {GroundWorld} from '../../worldforge/bridge/groundChunkLoader';
const state=vi.hoisted(()=>({height:2.7,water:2.89,unknown:false}));
vi.mock('../groundSurfaceYM',()=>({groundSurfaceYM:()=>state.height}));
vi.mock('../../worldforge/bridge/groundRecord',()=>({groundArtifactSeedPath:(g:GroundWorld)=>g.artifactSeedPath}));
vi.mock('../../worldforge/bridge/groundWaterSurfaceQuery',()=>({inspectGroundWater:()=>state.unknown?{status:'unavailable'}:{status:'valid',surfaceY:state.water}}));
import {proposeRoadStone, type RoadStoneRequest} from '../roadStoneProposal';

const request:RoadStoneRequest={sourceKey:'source-a',sourceRevision:'review-only',xM:5,zM:5,lengthM:1.5,widthM:1.2,yawRad:Math.PI/4,topY:2.95};
const world=()=>({artifactSeedPath:'source-a',heights:[1,2,3],decks:[],buildings:[],roads:[{points:[{x:0,z:5},{x:10,z:5}],widthM:4}]} as unknown as GroundWorld);
describe('explicit public-road stone proposal',()=>{
  beforeEach(()=>{state.height=2.7;state.water=2.89;state.unknown=false;});
  it('uses existing stone geometry without changing source terrain, decks or identities',()=>{
    const g=world(),before=JSON.stringify(g),p=proposeRoadStone(g,request);
    expect(p.ok).toBe(true);if(p.ok){expect(p.deck.kind).toBe('fordStone');expect(p.sourceRevision).toBe('review-only');}
    expect(JSON.stringify(g)).toBe(before);
  });
  it('refuses source mismatch and unbounded geometry',()=>{
    expect(proposeRoadStone(world(),{...request,sourceKey:'old-source'})).toMatchObject({ok:false,reason:'unknown-source'});
    expect(proposeRoadStone(world(),{...request,widthM:100})).toMatchObject({ok:false,reason:'invalid-size-or-position'});
  });
  it('protects intersected private footprints even when the center is outside them',()=>{
    const g=world();g.buildings=[{cornersM:[{x:5.7,z:4.7},{x:6.7,z:4.7},{x:6.7,z:5.7},{x:5.7,z:5.7}]}] as GroundWorld['buildings'];
    expect(proposeRoadStone(g,request)).toMatchObject({ok:false,reason:'occupied-footprint'});
  });
  it('requires the complete sampled surface to remain within a public road',()=>{
    const g=world();g.roads[0].widthM=.8;
    expect(proposeRoadStone(g,request)).toMatchObject({ok:false,reason:'outside-public-road'});
  });
  it('refuses a floating slab and missing or covering water',()=>{
    state.height=2;
    expect(proposeRoadStone(world(),request)).toMatchObject({ok:false,reason:'unsupported-foundation'});
    state.height=2.7;state.unknown=true;
    expect(proposeRoadStone(world(),request)).toMatchObject({ok:false,reason:'unknown-water'});
    state.unknown=false;state.water=3;
    expect(proposeRoadStone(world(),request)).toMatchObject({ok:false,reason:'submerged-surface'});
  });
});
