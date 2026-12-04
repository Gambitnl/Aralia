/** Boundary tests use query mocks to expose missed width, stale state and
 * cancellation. Actual generated terrain/masonry paths have separate proof. */
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {proposeGroundHouseholdApproaches,type GroundHouseholdApproachRequest} from '../householdGroundApproaches';
const query=vi.hoisted(()=>({planner:vi.fn(),water:vi.fn(),height:vi.fn(),support:vi.fn(),clear:vi.fn(),walk:vi.fn()}));
vi.mock('../../worldforge/town/householdSiteApproaches',()=>({proposeHouseholdSiteApproaches:query.planner}));
vi.mock('../../worldforge/bridge/groundWaterSurfaceQuery',()=>({inspectGroundWaterFootprint:query.water}));
vi.mock('../groundSurfaceYM',()=>({groundSurfaceYM:()=>0}));
vi.mock('../groundBuildingMotion',async importOriginal=>({
 ...await importOriginal<typeof import('../groundBuildingMotion')>(),
 groundProposalSupportHeight:query.height,isGroundFootprintSupported:query.support,isGroundBodyClear:query.clear,resolveGroundWalk:query.walk,
}));
const proposal={status:'proposal',sourceKey:'fresh',bodySourceKey:'measured',radiusFt:1,heightFt:2,checks:1,paths:[]};
function fixture(){
 const footprint=[[1020,2020],[1040,2020],[1040,2040],[1020,2040]];
 return {input:{sourceKey:'fresh',town:{burgId:856}},allocation:{assignments:[{plotId:13,fit:{planSignature:'same',input:{footprint}}}]},
  ground:{artifactSeedPath:'local',buildings:[{id:'wf-plot-856-13',blueprintSignature:'same'}],
   townPlans:[{burgId:856,plan:{plots:[{id:13,footprint:footprint.map(p=>[...p])}]}}]},
  local:{seedPath:'local',bounds:{x:1000,y:2000,width:100,height:100}},
  body:{sourceKey:'measured',heightM:2,footprint:{minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:0}},
  landBoundary:[],publicStreetIds:[2],widthFt:8,openDoors:new Set<string>(),sourceStillCurrent:()=>true,
 } as unknown as GroundHouseholdApproachRequest;
}
beforeEach(()=>{
 query.planner.mockReset();query.water.mockReset().mockReturnValue({status:'valid'});
 query.height.mockReset().mockReturnValue(0);query.support.mockReset().mockReturnValue(true);query.clear.mockReset().mockReturnValue(true);
 query.walk.mockReset().mockImplementation((_g,_from,to)=>({...to,yM:0,blocked:false}));
});
describe('ground household physical approach binding',()=>{
 it('checks a complete disk in the actual Local frame and derives measured dimensions',()=>{
  query.planner.mockImplementation(r=>{expect(r.pointClear([1030,2030])).toBe(true);
   expect(r.radiusFt).toBeCloseTo(.6/.3048);expect(r.heightFt).toBeCloseTo(2/.3048);return proposal});
  const f=fixture(),before=JSON.stringify(f),result=proposeGroundHouseholdApproaches(f);
  expect(result.approaches).toEqual(proposal);expect(result.physicalChecks).toBe(32);
  expect(query.clear.mock.calls[0][1]).toEqual({xM:9.144,zM:9.144,yM:0});
  expect(query.clear.mock.calls.map(c=>c[3].maxZM-c[3].minZM)).toEqual(Array(32).fill(8*.3048));
  expect(JSON.stringify(f)).toBe(before);
 });
 it('refuses off-center masonry within a cap',()=>{
  query.clear.mockImplementation((_g,_p,_h,f)=>Math.abs(f.yawRad-Math.PI/2)>.001);
  query.planner.mockImplementation(r=>{expect(r.pointClear([1030,2030])).toBe(false);return {...proposal,status:'refused',reason:'route'}});
  expect(proposeGroundHouseholdApproaches(fixture()).approaches.status).toBe('refused');
 });
 it('covers the full ribbon with adjacent rectangles, including a thin wet patch',()=>{
  query.water.mockImplementation((_g,p)=>p.xM>9.7&&p.xM<9.9?{status:'valid',surfaceY:.1}:{status:'valid'});
  query.planner.mockImplementation(r=>{expect(r.segmentClear([1030,2030],[1034,2030])).toBe(false);return {...proposal,status:'refused',reason:'route'}});
  expect(proposeGroundHouseholdApproaches(fixture()).approaches.status).toBe('refused');
 });
 it('keeps a supported bridge above lower water eligible',()=>{
  query.water.mockReturnValue({status:'valid',surfaceY:-1});
  query.planner.mockImplementation(r=>{expect(r.pointClear([1030,2030])).toBe(true);return proposal});
  expect(proposeGroundHouseholdApproaches(fixture()).approaches.status).toBe('proposal');
 });
 it('requires measured entry movement in both directions and never opens a leaf',()=>{
  const f=fixture();f.openDoors=new Set(['existing-open-leaf']);
  query.planner.mockImplementation(r=>{expect(r.entryGeometryClear(13,[1030,2030],[1030,2035])).toBe(true);return proposal});
  expect(proposeGroundHouseholdApproaches(f).approaches.status).toBe('proposal');
  expect(query.walk).toHaveBeenCalledTimes(2);
  expect([...f.openDoors]).toEqual(['existing-open-leaf']);
  expect(query.walk.mock.calls[0][3]).toEqual(f.openDoors);
 });
 it('refuses a blocked return through the actual leaf geometry',()=>{
  query.walk.mockImplementationOnce((_g,_from,to)=>({...to,yM:0,blocked:false})).mockReturnValue({xM:0,zM:0,yM:0,blocked:true});
  query.planner.mockImplementation(r=>{expect(r.entryGeometryClear(13,[1030,2030],[1030,2035])).toBe(false);return {...proposal,status:'refused',reason:'entrance'}});
  expect(proposeGroundHouseholdApproaches(fixture()).approaches.status).toBe('refused');
 });
 it('refuses the whole allocation when its physical budget expires',()=>{
  query.planner.mockImplementation(r=>{r.pointClear([1030,2030]);return proposal});
  const f=fixture();f.maxPhysicalChecks=1;const result=proposeGroundHouseholdApproaches(f);
  expect(result.physicalBudgetExhausted).toBe(true);
  expect(result.approaches).toMatchObject({status:'refused',reason:'budget',unplacedPlotIds:[13]});
 });
 it.each(['frame','building','plot'] as const)('rejects a mismatched actual %s source',kind=>{
  const f=fixture();if(kind==='frame')f.local.seedPath='elsewhere';
  if(kind==='building')f.ground.buildings[0].blueprintSignature='other';
  if(kind==='plot')f.ground.townPlans![0].plan.plots[0].footprint[0][0]++;
  expect(proposeGroundHouseholdApproaches(f).approaches).toMatchObject({status:'refused',reason:'source'});
  expect(query.planner).not.toHaveBeenCalled();
 });
 it('requires the full turning envelope to fit rather than shrinking its anatomy',()=>{
  const f=fixture();f.body.footprint.maxZM=2;
  expect(proposeGroundHouseholdApproaches(f).approaches).toMatchObject({status:'refused',reason:'body'});
 });
 it('refuses stale door/source state even if a point result was cached',()=>{
  const f=fixture();
  query.planner.mockImplementation(r=>{expect(r.pointClear([1030,2030])).toBe(true);(f.openDoors as Set<string>).add('changed');
   expect(r.pointClear([1030,2030])).toBe(false);return proposal});
  expect(proposeGroundHouseholdApproaches(f).approaches).toMatchObject({status:'refused',reason:'source'});
 });
 it('refuses geometry outside the supplied Local instead of clamping its terrain',()=>{
  query.planner.mockImplementation(r=>{expect(r.pointClear([1000,2000])).toBe(false);return {...proposal,status:'refused',reason:'route'}});
  expect(proposeGroundHouseholdApproaches(fixture()).approaches.status).toBe('refused');expect(query.height).not.toHaveBeenCalled();
 });
});
