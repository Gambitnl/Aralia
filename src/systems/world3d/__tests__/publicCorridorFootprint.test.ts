import {describe,expect,it} from 'vitest';
import {createPublicCorridorCoverage,roadCorridorPolygons} from '../publicCorridorFootprint';
const box=(x0:number,z0:number,x1:number,z1:number)=>[{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
describe('whole public body footprint',()=>{
  it('returns the actual uncovered area as owned polygons without changing containment or source',()=>{
    const regions=[box(0,0,.99,2),box(1.01,0,2,2)],before=JSON.stringify(regions);
    const coverage=createPublicCorridorCoverage(regions)!,remainder=coverage.uncovered(box(.6,.5,1.4,1.5))!;
    const area=remainder.reduce((sum,p)=>sum+Math.abs(p.reduce((a,v,i)=>{const q=p[(i+1)%p.length];return a+v.x*q.z-q.x*v.z;},0))/2,0);
    expect(area).toBeCloseTo(.02,9);expect(coverage.contains(box(.6,.5,1.4,1.5))).toBe(false);
    remainder[0][0].x=999;
    expect(coverage.uncovered(box(.1,.1,.9,.9))).toEqual([]);
    expect(coverage.uncovered([])).toBeNull();expect(JSON.stringify(regions)).toBe(before);
  });
  it('permits a body straddling the internal join of two real public pieces',()=>{
    const coverage=createPublicCorridorCoverage([box(0,0,1,2),box(1,0,2,2)])!;
    expect(coverage.contains(box(.6,.5,1.4,1.5))).toBe(true);
  });
  it('rejects a thin interior gap even when all body corners lie in public land',()=>{
    const coverage=createPublicCorridorCoverage([box(0,0,.99,2),box(1.01,0,2,2)])!;
    expect(coverage.contains(box(.6,.5,1.4,1.5))).toBe(false);
  });
  it('keeps a concave corner unfilled and accepts opposite winding',()=>{
    const coverage=createPublicCorridorCoverage([box(0,0,1,2).reverse(),box(1,0,2,1)])!;
    expect(coverage.contains(box(.5,.5,1.5,1.5))).toBe(false);
    expect(coverage.contains(box(.5,.1,1.5,.9).reverse())).toBe(true);
  });
  it('refuses invalid regions and retains an owned source snapshot',()=>{
    expect(createPublicCorridorCoverage([])).toBeNull();
    expect(createPublicCorridorCoverage([[{x:NaN,z:0},{x:1,z:0},{x:0,z:1}]])).toBeNull();
    const region=box(0,0,2,2),coverage=createPublicCorridorCoverage([region])!;region[0].x=99;
    expect(coverage.contains(box(.5,.5,1.5,1.5))).toBe(true);
  });
  it('preserves actual road width and joins without expanding the end cap',()=>{
    const roads=[{points:[{x:0,z:0},{x:4,z:0},{x:4,z:4}],widthM:2}],before=JSON.stringify(roads);
    const coverage=createPublicCorridorCoverage(roadCorridorPolygons(roads)!)!;
    expect(coverage.contains(box(3.6,-.4,4.4,.4))).toBe(true);
    expect(coverage.contains(box(1,-1.01,2,.4))).toBe(false);
    expect(coverage.contains(box(-1.1,-.1,-.9,.1))).toBe(false);
    expect(JSON.stringify(roads)).toBe(before);
  });
});

describe('large-world coverage invariance',()=>{
 it('covers the actual fresh-household cap across two source pieces in either frame',()=>{
  const regions=[
   [[9035696.20594817,3670992.318035607],[9035769.69848777,3671084.842758714],[9035763.825682692,3671089.507537437],[9035700.849341406,3671010.222366836]],
   [[9035745.166567802,3671066.0163171296],[9035720.28774795,3671034.6946900534],[9035662.027879395,3671080.970599377],[9035686.906699248,3671112.2922264533]],
  ].map(p=>p.map(([x,z])=>({x,z})));
  const hull=[[9035733.309223419,3671048.428254676],[9035733.69422224,3671048.3516736487],
   [9035735.254944814,3671056.1979558915],[9035734.869945994,3671056.274536919]].map(([x,z])=>({x,z}));
  const origin=regions[0][0],local=(p:typeof hull)=>p.map(v=>({x:v.x-origin.x,z:v.z-origin.z})),before=JSON.stringify({regions,hull});
  expect(createPublicCorridorCoverage(regions.map(local))!.contains(local(hull))).toBe(true);
  expect(createPublicCorridorCoverage(regions)!.contains(hull)).toBe(true);
  expect(JSON.stringify({regions,hull})).toBe(before);
 });
 it('preserves a thin private gap and returns uncovered points in the original frame',()=>{
  const x=9000000,z=3600000,coverage=createPublicCorridorCoverage([
   box(x,z,x+.9999,z+2),box(x+1.0001,z,x+2,z+2),
  ])!,hull=box(x+.6,z+.5,x+1.4,z+1.5);
  expect(coverage.contains(hull)).toBe(false);
  const remainder=coverage.uncovered(hull)!;
  expect(remainder.length).toBeGreaterThan(0);
  expect(remainder.flat().every(p=>p.x>x+.99&&p.x<x+1.01&&p.z>=z+.5&&p.z<=z+1.5)).toBe(true);
  const area=remainder.reduce((n,p)=>n+Math.abs(p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+(a.x-x)*(b.z-z)-(b.x-x)*(a.z-z)},0))/2,0);
  expect(area).toBeCloseTo(.0002,6);
 });
});
