/** A map source is a projection of the delivered physical window, not another
 * generator. Exact lineage, all built towns and the meter/feet boundary matter
 * more than a plausible map. Originals remain unchanged for native and reload. */
import {describe,expect,it} from 'vitest';
import {localeMapSourceFromGround} from '../localeMapSource';
import type {GroundWorld} from '../../worldforge/bridge/groundChunkLoader';
import type {LocalArtifact,RegionArtifact,TownPlan} from '../../worldforge/artifacts';
import {createTownRiverMapMaterial} from '../../worldforge/town/townSurveyMaterial';
import {elevationCurveFt,WATER_LEVEL} from '../../worldforge/local/generateLocal';
const town=(burgId:number,x:number):TownPlan=>({burgId,plots:[{id:0,role:'house',storeys:1,footprint:[[x,500],[x+100,500],[x+100,600],[x,600]]}],streets:[{id:0,widthFt:10,centerline:[[x,600],[x+100,600]]}]});
function source(){
  const plan=town(13,1000),other=town(14,1300);
  const local={seedPath:'wf:42/cell:9/local:1250-650',bounds:{x:1000,y:500,width:500,height:300},
    terrain:{widthCells:100,heightCells:60},features:[],townPlan:plan} as unknown as LocalArtifact;
  const ground={artifactSeedPath:local.seedPath,boundsFeet:{x:1000,y:500},extentMetersX:152.4,extentMetersZ:91.44,cols:100,rows:60,
    townPlans:[{burgId:13,plan},{burgId:14,plan:other}],waterBodies:[{kind:'river',surfaceY:2,pointsM:[{x:0,z:0},{x:3,z:0},{x:3,z:3}],centerlineM:[{x:1,z:0,surfaceY:2},{x:1,z:3,surfaceY:1}]}],
    decks:[{kind:'bridge',topY:3,cornersM:[{x:0,z:0},{x:3,z:0},{x:3,z:3},{x:0,z:3}]}]} as unknown as GroundWorld;
  return {local,ground};
}
describe('retained Locale geography source',()=>{
  it('preserves source identity and arrays while projecting the actual water/decks once',()=>{
    const {local,ground}=source(),before=JSON.stringify({local,ground});const result=localeMapSourceFromGround(local,ground)!;
    expect(result.local).toBe(local);expect(result.local.terrain).toBe(local.terrain);expect(result.local.features).toBe(local.features);
    expect(result.townPlans).toEqual(ground.townPlans!.map(t=>t.plan));expect(result.townPlans![1]).toBe(ground.townPlans![1].plan);
    expect(result.townSurface!.waterBodies[0].pointsM[0]).toEqual({x:304.8,z:152.4});
    expect(result.townSurface!.waterBodies[0].centerlineM![0]).toEqual({x:305.8,z:152.4,surfaceY:2});
    expect(result.townSurface!.decks[0].cornersM[0]).toEqual({x:304.8,z:152.4});
    expect(result.townSurface!.areas).toHaveLength(2);expect(JSON.stringify({local,ground})).toBe(before);
  });
  it.each(['path','origin','extent','grid','missing'])('refuses mismatched %s instead of substituting a source window',kind=>{
    const {local,ground}=source();if(kind==='path')ground.artifactSeedPath='another';if(kind==='origin')ground.boundsFeet!.x++;
    if(kind==='extent')ground.extentMetersX++;if(kind==='grid')ground.cols++;if(kind==='missing')delete ground.boundsFeet;
    expect(localeMapSourceFromGround(local,ground)).toBeNull();
  });
  it('uses the built delta plan and does not draw an absent town from the old survey',()=>{
    const {local,ground}=source(),built={...ground.townPlans![0].plan,plots:[]};ground.townPlans![0].plan=built;
    const result=localeMapSourceFromGround(local,ground)!;expect(result.local.townPlan).toBe(built);expect(local.townPlan!.plots).toHaveLength(1);
    ground.townPlans=[];expect(localeMapSourceFromGround(local,ground)!.local.townPlan).toBeUndefined();
  });
  it('keeps the country between distinct town envelopes outside the bank correction',()=>{
    const {local,ground}=source();ground.waterBodies[0].centerlineM=[{x:0,z:15.24,surfaceY:2},{x:121.92,z:15.24,surfaceY:1}];
    ground.waterBodies[0].pointsM=[{x:0,z:12.192},{x:121.92,z:12.192},{x:121.92,z:18.288},{x:0,z:18.288}];
    const region={rivers:[{widthFt:100}],townSites:[{burgId:13,envelope:{x:1000,y:500,width:100,height:100}},{burgId:14,envelope:{x:1300,y:500,width:100,height:100}}]} as unknown as RegionArtifact;
    const result=localeMapSourceFromGround(local,ground,region)!,read=createTownRiverMapMaterial(result.townSurface!);
    const elevation=elevationCurveFt(WATER_LEVEL)+100;
    expect(result.townSurface!.riverInfluenceM).toBeCloseTo(55*.3048);
    expect(createTownRiverMapMaterial({...result.townSurface!,areas:undefined})(1200,590,elevation,'water')).toBe('dirt');
    expect(read(1200,590,elevation,'water')).toBe('water');
  });
});
