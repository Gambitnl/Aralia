/** Complete-job transaction tests use dependency fixtures, not accepted
 * source or body proof. Actual generation, ownership and worker cloning are
 * exercised separately on the real fresh cohort. */
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {prepareFreshHouseholdLayout,type FreshHouseholdLayoutInput} from '../freshHouseholdLayout';
const deps=vi.hoisted(()=>({world:vi.fn(),land:vi.fn(),routes:vi.fn()}));
vi.mock('../freshHouseholdWorld',()=>({prepareFreshHouseholdWorld:deps.world}));
vi.mock('../../worldforge/town/householdApproachLand',()=>({proposeHouseholdApproachLand:deps.land}));
vi.mock('../householdGroundApproaches',()=>({proposeGroundHouseholdApproaches:deps.routes}));
function input():FreshHouseholdLayoutInput{return {spatialModel:'surface-ward',
 world:{worldSeed:7,burgId:8,wardIndex:0,sourceKey:'complete-fixture',terrainRevision:2,frontSetbackFt:5,unusedCandidates:'withdraw'},
 landPolicy:{unassignedWardLand:'town-commons',publicStreetIds:[9]},
 clearanceBody:{sourceKey:'clearance-fixture',heightM:2,footprint:{minXM:-.6,maxXM:.6,minZM:-.6,maxZM:.6,yawRad:0}},
 widthFt:8,entryState:'layout-study-open-entries'};}
const made=()=>({status:'prepared',world:{buildings:[{id:'wf-plot-8-1',parts:[{door:{level:0,index:0}}]}]},local:{seedPath:'local'},
 district:{input:{sourceKey:'complete-fixture'},allocation:{assignments:[{plotId:1,fit:{plan:{floors:[{level:0,doors:[{isEntry:true}]}]}}}]}}});
beforeEach(()=>{
 deps.world.mockReset().mockReturnValue(made());
 deps.land.mockReset().mockReturnValue({status:'proposal',land:{boundary:[],planningRegions:[],policy:{publicStreetIds:[9]}}});
 deps.routes.mockReset().mockReturnValue({approaches:{status:'proposal',paths:[{plotId:1}]},physicalChecks:32});
});
describe('complete fresh household worker job',()=>{
 it('prepares world, declared land and physical routes in order without modifying input',()=>{
  const request=input(),before=JSON.stringify(request),stages:string[]=[],result=prepareFreshHouseholdLayout(request,s=>stages.push(s));
  expect(stages).toEqual(['world','land','approaches']);expect(JSON.stringify(request)).toBe(before);
  expect(result).toMatchObject({status:'prepared',kind:'fresh-household-layout-v1',physicalChecks:32,entryState:'layout-study-open-entries'});
  expect(deps.routes.mock.calls[0][0].openDoors.size).toBe(1);
  expect(deps.routes.mock.calls[0][0].body).toEqual(request.clearanceBody);
  expect('observedAt' in result).toBe(false);
 });
 it('requires an explicit surface strategy rather than forcing canopy or excavated layouts onto it',()=>{
  const request=input();request.spatialModel='canopy' as never;
  expect(prepareFreshHouseholdLayout(request)).toEqual({status:'refused',phase:'input',reason:'unsupported-spatial-model'});
  expect(deps.world).not.toHaveBeenCalled();
 });
 it('requires the initial land decision and a valid body before generation',()=>{
  const request=input();request.landPolicy=undefined as never;
  expect(prepareFreshHouseholdLayout(request)).toMatchObject({status:'refused',phase:'input'});
  request.landPolicy=input().landPolicy;request.clearanceBody.heightM=0;
  expect(prepareFreshHouseholdLayout(request)).toMatchObject({status:'refused',phase:'input'});
  expect(deps.world).not.toHaveBeenCalled();
 });
 it('requires an explicit leaf assumption and preserves closed entries',()=>{
  const request=input();request.entryState=undefined as never;
  expect(prepareFreshHouseholdLayout(request)).toMatchObject({status:'refused',phase:'input'});
  expect(deps.world).not.toHaveBeenCalled();
  request.entryState='closed';const result=prepareFreshHouseholdLayout(request);
  expect(result.status).toBe('prepared');expect(deps.routes.mock.calls[0][0].openDoors.size).toBe(0);
 });
 it('returns no partial world when complete household capacity refuses',()=>{
  deps.world.mockReturnValue({status:'refused',reason:'district',district:{unplacedPlotIds:[1,2]}});
  const result=prepareFreshHouseholdLayout(input());
  expect(result).toEqual({status:'refused',phase:'world',reason:'district',unplacedPlotIds:[1,2]});
  expect('candidate' in result).toBe(false);expect(deps.land).not.toHaveBeenCalled();expect(deps.routes).not.toHaveBeenCalled();
 });
 it('returns no partial world or routes when the explicit land program refuses',()=>{
  deps.land.mockReturnValue({status:'refused',reason:'land'});const result=prepareFreshHouseholdLayout(input());
  expect(result).toEqual({status:'refused',phase:'land',reason:'land'});
  expect('candidate' in result).toBe(false);expect(deps.routes).not.toHaveBeenCalled();
 });
 it('publishes no partial household set when physical routes refuse',()=>{
  deps.routes.mockReturnValue({approaches:{status:'refused',reason:'budget',unplacedPlotIds:[1,2]},physicalChecks:10});
  const result=prepareFreshHouseholdLayout(input());
  expect(result).toEqual({status:'refused',phase:'approaches',reason:'budget',unplacedPlotIds:[1,2]});
  expect('candidate' in result).toBe(false);
 });
 it('refuses an absent actual entry leaf instead of creating an opening',()=>{
  const world=made();world.world.buildings[0].parts=[];deps.world.mockReturnValue(world);
  expect(prepareFreshHouseholdLayout(input())).toEqual({status:'refused',phase:'approaches',reason:'missing-entry-leaf'});
  expect(deps.routes).not.toHaveBeenCalled();expect(world.world.buildings[0].parts).toEqual([]);
 });
 it('forwards explicit budgets without inventing a smaller route',()=>{
  const request={...input(),widthFt:10,maxApproachChecks:500,maxExpanded:100,maxPhysicalChecks:200};
  prepareFreshHouseholdLayout(request);
  expect(deps.routes.mock.calls[0][0]).toMatchObject({widthFt:10,maxChecks:500,maxExpanded:100,maxPhysicalChecks:200});
 });
});
