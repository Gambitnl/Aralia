/** Host-level reload proof: real source recipes, small renderer doubles, and
 * tab storage. No party, save service or ground scene may be committed here. */
import React from 'react';
import {act,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {createMockGameState,createMockPlayerCharacter} from '../../../utils/core/factories';
import {getBridgeAtlas} from '../../../systems/worldforge/bridge/legacySubmapBridge';
import {CURRENT_TOWN_LAYOUT_REVISION} from '../../../systems/worldforge/town/townLayoutRevision';
import {createAtlasSurveyRegion,createAtlasSurveyLocal} from '../../../systems/worldforge/leaf3d/atlasSurveyArtifacts';
import {buildAtlasGroundDrilldown,groundFocusesForLocal} from '../../../systems/worldforge/leaf3d/atlasGroundDrilldown';
import {requestTerrainSurvey,consumeTerrainSurvey} from '../mapFocusSignal';
import {rememberMapViewport,readMapViewport} from '../mapViewportMemory';
import {surveyBrowsingKey,writeSurveyBrowsing,restoreSurveyBrowsing,type SurveyBrowsingScope,type SurveyBrowsingState} from '../surveyBrowsingState';
import AtlasDemo from '../AtlasDemo';
const fixture=vi.hoisted(()=>({atlas:null as any,state:null as any,dispatch:vi.fn(),enter:vi.fn()}));
vi.mock('../useOffThreadBridgeAtlas',()=>({useOffThreadBridgeAtlas:()=>({atlas:fixture.atlas})}));
vi.mock('../../../state/GameContext',()=>({useOptionalGameState:()=>({state:fixture.state,dispatch:fixture.dispatch})}));
vi.mock('../WorldforgeGroundDrilldown',()=>({default:()=>{throw Error('Browsing reload must never mount ground');}}));
function MapDouble({tier,artifact,viewMemory,width,height,onAscend,onDescend,onRevisitLocal}:any){
 const [,refresh]=React.useState(0),atlas=tier==='atlas';
 React.useEffect(()=>{const view=readMapViewport(viewMemory,width,height)??(atlas?{k:1,x:0,y:0}:{scale:.1,offsetX:0,offsetY:0});rememberMapViewport(viewMemory,view,width,height);refresh(n=>n+1);},[artifact,viewMemory,width,height,atlas]);
 return <div data-testid={'browsing-'+tier} data-camera={JSON.stringify(viewMemory.view)} data-path={artifact?.seedPath} data-bounds={JSON.stringify(artifact?.bounds)}>
  <button onClick={()=>{rememberMapViewport(viewMemory,atlas?{k:4,x:-48,y:12}:tier==='region'?{scale:.09,offsetX:-23,offsetY:45}:{scale:.7,offsetX:-123,offsetY:45},width,height);refresh(n=>n+1);}}>Pan {tier}</button>
  {onAscend&&<button onClick={onAscend}>Ascend {tier}</button>}
  {onRevisitLocal&&<button onClick={onRevisitLocal}>Reopen inspected Local</button>}
  {onDescend&&<button onClick={()=>onDescend(artifact.bounds.x+artifact.bounds.width/2,artifact.bounds.y+artifact.bounds.height/2)}>Inspect Local</button>}
 </div>;
}
vi.mock('../AtlasSvgView',()=>({default:(props:any)=><MapDouble {...props} tier="atlas"/>}));
vi.mock('../RegionMapView',()=>({default:({region,...props}:any)=><MapDouble {...props} artifact={region} tier="region"/>}));
vi.mock('../LocalMapView',()=>({default:({local,...props}:any)=><MapDouble {...props} artifact={local} tier="local"/>}));
const seed=1793146029630,cellId=4565;
const scope=():SurveyBrowsingScope=>({worldSeed:seed,leaderId:'survey-browse-proof',terrainRevision:2,acceptedAddress:'null'});
const element=()=> <AtlasDemo embeddedInGame worldSeed={seed} onEnterPlayingGround={fixture.enter}/>;
function localRecord():SurveyBrowsingState{
 const region=createAtlasSurveyRegion(fixture.atlas,seed,cellId,{terrainRevision:2});
 const local=createAtlasSurveyLocal(fixture.atlas,seed,cellId,region,{x:region.bounds.x+12500,y:region.bounds.y+12500});
 return {version:1,scope:scope(),tier:'local',region:{cellId,seedPath:region.seedPath,bounds:region.bounds},local:{seedPath:local.seedPath,bounds:local.bounds,
  ...(local.townPlan?{town:{burgId:local.townPlan.burgId,layoutRevision:CURRENT_TOWN_LAYOUT_REVISION}}:{})}};
}
beforeEach(()=>{sessionStorage.clear();consumeTerrainSurvey();fixture.atlas=getBridgeAtlas(seed);fixture.state=createMockGameState({worldSeed:seed,worldforgeTerrainRevision:2,party:[createMockPlayerCharacter({id:'survey-browse-proof'})]});fixture.dispatch.mockClear();fixture.enter.mockClear();});
describe('survey browsing reload',()=>{
 it('reopens the exact inspected child after ascending and a fresh host, without arrival',async()=>{
  const record=localRecord();writeSurveyBrowsing(sessionStorage,record);const before=JSON.stringify(fixture.state);
  const first=render(element());const local=await screen.findByTestId('browsing-local',{}, {timeout:15000});
  const exactBounds=local.getAttribute('data-bounds');fireEvent.click(screen.getByText('Pan local'));
  fireEvent.click(screen.getByText('Ascend local'));await screen.findByTestId('browsing-region');
  expect(screen.getByRole('navigation',{name:'World hierarchy'})).not.toHaveTextContent('Local');
  fireEvent(window,new Event('pagehide'));first.unmount();
  render(element());await screen.findByTestId('browsing-region',{}, {timeout:15000});
  fireEvent.click(screen.getByText('Reopen inspected Local'));
  const reopened=await screen.findByTestId('browsing-local',{}, {timeout:15000});
  expect(reopened).toHaveAttribute('data-bounds',exactBounds!);
  expect(reopened).toHaveAttribute('data-camera',JSON.stringify({scale:.7,offsetX:-123,offsetY:45}));
  expect(fixture.enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();expect(JSON.stringify(fixture.state)).toBe(before);
 },60000);
 it('shows only Region lineage when a new survey supersedes an accepted Local return',async()=>{
  const hierarchy=restoreSurveyBrowsing(fixture.atlas,localRecord()),region=hierarchy.region!,local=hierarchy.local!;
  const receipt=buildAtlasGroundDrilldown({worldSeed:seed,atlasCellId:cellId,region,local,focus:groundFocusesForLocal(local)[0]});
  requestTerrainSurvey({worldSeed:seed,cellId});
  render(<AtlasDemo embeddedInGame worldSeed={seed} onEnterPlayingGround={fixture.enter} groundReturnReceipt={receipt}/>);
  await screen.findByTestId('browsing-region',{}, {timeout:15000});
  expect(screen.getByRole('navigation',{name:'World hierarchy'})).not.toHaveTextContent('Local');
  expect(receipt.local).toBe(local);expect(receipt.region).toBe(region);
  expect(fixture.enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();
 },60000);
 it('restores the inspected Local and both parent cameras on a fresh host without arrival',async()=>{
  const before=JSON.stringify(fixture.state);requestTerrainSurvey({worldSeed:seed,cellId});
  const first=render(element());await screen.findByTestId('browsing-region');fireEvent.click(screen.getByText('Pan region'));
  fireEvent.click(screen.getByText('Inspect Local'));const local=await screen.findByTestId('browsing-local');const path=local.getAttribute('data-path');
  fireEvent.click(screen.getByText('Pan local'));fireEvent(window,new Event('pagehide'));first.unmount();
  render(element());const reopened=await screen.findByTestId('browsing-local',{}, {timeout:15000});
  expect(reopened.getAttribute('data-path')).toBe(path);expect(reopened).toHaveAttribute('data-camera',JSON.stringify({scale:.7,offsetX:-123,offsetY:45}));
  fireEvent.click(screen.getByText('Ascend local'));expect(await screen.findByTestId('browsing-region')).toHaveAttribute('data-camera',JSON.stringify({scale:.09,offsetX:-23,offsetY:45}));
  expect(fixture.enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();expect(JSON.stringify(fixture.state)).toBe(before);
 },60000);
 it('restores the root camera instead of the accepted Local when the last inspected tier was World',async()=>{
  const first=render(element());await screen.findByTestId('browsing-atlas');fireEvent.click(screen.getByText('Pan atlas'));fireEvent(window,new Event('pagehide'));first.unmount();
  render(element());expect(await screen.findByTestId('browsing-atlas')).toHaveAttribute('data-camera',JSON.stringify({k:4,x:-48,y:12}));
  expect(fixture.dispatch).not.toHaveBeenCalled();
 });
 it('keeps a visited child camera after ascending, reloading its parent and revisiting',async()=>{
  writeSurveyBrowsing(sessionStorage,localRecord());
  const first=render(element());await screen.findByTestId('browsing-local',{}, {timeout:15000});
  fireEvent.click(screen.getByText('Pan local'));fireEvent.click(screen.getByText('Ascend local'));
  await screen.findByTestId('browsing-region');fireEvent(window,new Event('pagehide'));first.unmount();
  render(element());await screen.findByTestId('browsing-region',{}, {timeout:15000});
  fireEvent.click(screen.getByText('Inspect Local'));
  expect(await screen.findByTestId('browsing-local',{}, {timeout:15000})).toHaveAttribute('data-camera',JSON.stringify({scale:.7,offsetX:-123,offsetY:45}));
  expect(fixture.enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();
 },60000);
 it('lets an explicit new survey win over an older stored Local',async()=>{
  writeSurveyBrowsing(sessionStorage,localRecord());
  const other=Array.from(fixture.atlas.pack.cells.h as ArrayLike<number>).findIndex((h,i)=>h>=20&&i!==cellId);
  requestTerrainSurvey({worldSeed:seed,cellId:other});render(element());
  const region=await screen.findByTestId('browsing-region');expect(region.getAttribute('data-path')).toContain('/cell:'+other);
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,100));});expect(screen.queryByTestId('browsing-local')).not.toBeInTheDocument();
  expect(fixture.enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();
 },60000);
 it('retains a stale source record and opens the current map without changing the party',async()=>{
  const record=localRecord();record.region!.bounds.x++;writeSurveyBrowsing(sessionStorage,record);
  const key=surveyBrowsingKey(scope()),raw=sessionStorage.getItem(key),before=JSON.stringify(fixture.state);
  render(element());await screen.findByTestId('browsing-atlas');
  await waitFor(()=>expect(sessionStorage.getItem(key+':rejected')).toBe(raw));
  expect(screen.queryByTestId('browsing-local')).not.toBeInTheDocument();expect(fixture.dispatch).not.toHaveBeenCalled();expect(JSON.stringify(fixture.state)).toBe(before);
 },60000);
});
