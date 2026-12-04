/** Saved layout metadata controls hydration without turning life updates into
 * terrain rebuilds. Mocked receipts prove the hook boundary, not native terrain. */
import {act,renderHook} from '@testing-library/react';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {useAppAtlasRuntime} from '../useAppAtlasRuntime';
import {createMockGameState} from '../../../utils/core/factories';
import type {AtlasGroundDrilldown} from '../../../systems/worldforge/leaf3d/atlasGroundDrilldown';

const fixture=vi.hoisted(()=>({address:{worldSeed:7,atlasCellId:42},restored:{source:'restored'},
 restore:vi.fn()}));
vi.mock('../../../systems/worldforge/leaf3d/atlasGroundDrilldown',()=>({atlasGroundAddressFromDrilldown:()=>fixture.address}));
vi.mock('../../../systems/worldforge/leaf3d/atlasGroundRestore',()=>({restoreAtlasGroundDrilldown:fixture.restore}));
function state(revision:1|2){return createMockGameState({worldSeed:7,atlasGroundAddress:fixture.address as never,
 townSim:{675:{burgId:675,layoutRevision:revision,villagers:{},chronicle:{burgId:675,events:[],nextEventId:1},lastSimDay:0,nextVillagerId:1}}});}
beforeEach(()=>{fixture.restore.mockReset();fixture.restore.mockImplementation(()=>({status:'ready',address:fixture.address,drilldown:fixture.restored}));});
describe('saved layout metadata at Atlas hydration',()=>{
 it('passes exact retained facts, ignores daily life churn and rechecks a replacement with the same seal',()=>{
  // A mocked restore qualifies only this projection boundary, not source validity.
  const source={signature:'same-declared-seal'} as never;
  const value=state(2);value.townSim[675].observedTownSource=source;
  const {result,rerender}=renderHook(({value})=>useAppAtlasRuntime(value,vi.fn()),{initialProps:{value}});
  expect(fixture.restore.mock.calls.at(-1)![2][675].observedTownSource).toBe(source);
  act(()=>result.current.setAtlasGroundDrilldown({source:'unqualified-live'} as unknown as AtlasGroundDrilldown));
  expect(result.current.activeAtlasGroundDrilldown).toBe(fixture.restored);
  const count=fixture.restore.mock.calls.length;
  rerender({value:{...value,townSim:{675:{...value.townSim[675],lastSimDay:5}}}});
  expect(fixture.restore).toHaveBeenCalledTimes(count);
  const replacement={signature:'same-declared-seal',changed:true} as never;
  rerender({value:{...value,townSim:{675:{...value.townSim[675],observedTownSource:replacement}}}});
  expect(fixture.restore).toHaveBeenCalledTimes(count+1);
  expect(fixture.restore.mock.calls.at(-1)![2][675].observedTownSource).toBe(replacement);
 });
 it('keeps a rejected saved address and accepted feet while blocking ground fallback',()=>{
  fixture.restore.mockReturnValue({status:'rejected',reason:'Saved bounds differ'});
  const value=createMockGameState({...state(2),worldViewMode:'3d',
   playerGroundPos:{tileX:42,tileY:0,xM:12,zM:34,yM:5}});
  const original=JSON.stringify(value),dispatch=vi.fn();
  const {result,rerender}=renderHook(({value})=>useAppAtlasRuntime(value,dispatch),{initialProps:{value}});
  expect(result.current.safeWorldViewMode).toBe('atlas');
  expect(result.current.activeAtlasGroundDrilldown).toBeNull();
  expect(dispatch).not.toHaveBeenCalledWith({type:'SET_ATLAS_GROUND_ADDRESS',payload:null});
  expect(dispatch).not.toHaveBeenCalledWith({type:'SET_PLAYER_GROUND_POS',payload:{position:null}});
  expect(dispatch).toHaveBeenCalledWith({type:'SET_WORLD_VIEW_MODE',payload:'atlas'});
  expect(JSON.stringify(value)).toBe(original);
  const notices=()=>dispatch.mock.calls.filter(([action])=>action.type==='ADD_NOTIFICATION');
  expect(notices()).toHaveLength(1);
  rerender({value:{...value,worldViewMode:'atlas'}});
  expect(notices()).toHaveLength(1);
 });
 it('passes the saved selection without copying a second population',()=>{
  const value=state(1),dispatch=vi.fn();
  const {result}=renderHook(()=>useAppAtlasRuntime(value,dispatch));
  expect(fixture.restore).toHaveBeenCalledWith(fixture.address,7,{675:{layoutRevision:1}},value.worldforgeTerrainRevision);
  expect(result.current.activeAtlasGroundDrilldown).toBe(fixture.restored);
  expect(dispatch).not.toHaveBeenCalled();
 });
 it('retains a matching current live receipt across unrelated town-life updates',()=>{
  const value=state(2),live={source:'live'} as unknown as AtlasGroundDrilldown;
  const {result,rerender}=renderHook(({value})=>useAppAtlasRuntime(value,vi.fn()),{initialProps:{value}});
  act(()=>result.current.setAtlasGroundDrilldown(live));
  expect(result.current.activeAtlasGroundDrilldown).toBe(live);
  const count=fixture.restore.mock.calls.length;
  rerender({value:{...value,townSim:{675:{...value.townSim[675],prosperity:75,lastSimDay:1}}}});
  expect(result.current.activeAtlasGroundDrilldown).toBe(live);
  expect(fixture.restore).toHaveBeenCalledTimes(count);
 });
 it('does not retain a current receipt as an older selected town merely because addresses match',()=>{
  const value=state(2),dispatch=vi.fn(),live={source:'current-live'} as unknown as AtlasGroundDrilldown;
  const {result,rerender}=renderHook(({value})=>useAppAtlasRuntime(value,dispatch),{initialProps:{value}});
  act(()=>result.current.setAtlasGroundDrilldown(live));
  rerender({value:state(1)});
  expect(result.current.activeAtlasGroundDrilldown).toBe(fixture.restored);
  expect(fixture.restore).toHaveBeenLastCalledWith(fixture.address,7,{675:{layoutRevision:1}},value.worldforgeTerrainRevision);
  expect(dispatch).not.toHaveBeenCalled();
 });
});
