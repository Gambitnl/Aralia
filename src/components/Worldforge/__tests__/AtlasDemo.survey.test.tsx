/** The modal-to-survey join selects a real cell/town in the existing source
 * pipeline. It cannot treat that selection as accepted feet or a paid journey. */
import React from 'react';
import {act,render,screen,waitFor} from '@testing-library/react';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {createMockGameState} from '../../../utils/core/factories';
import {getBridgeAtlas} from '../../../systems/worldforge/bridge/legacySubmapBridge';
import {consumeTerrainSurvey,requestTerrainSurvey} from '../mapFocusSignal';
import AtlasDemo from '../AtlasDemo';
const fixture=vi.hoisted(()=>({atlas:null as any,state:null as any,dispatch:vi.fn()}));
vi.mock('../useOffThreadBridgeAtlas',()=>({useOffThreadBridgeAtlas:()=>({atlas:fixture.atlas})}));
vi.mock('../../../state/GameContext',()=>({useOptionalGameState:()=>({state:fixture.state,dispatch:fixture.dispatch})}));
vi.mock('../AtlasSvgView',()=>({default:()=> <div data-testid="survey-world"/>}));
vi.mock('../RegionMapView',()=>({default:({region}:any)=><div data-testid="survey-region" data-path={region.seedPath} data-bounds={JSON.stringify(region.bounds)}/>}));
vi.mock('../WorldforgeGroundDrilldown',()=>({default:()=>{throw Error('Inspection must never mount standalone ground');}}));
const seed=1793146029630;
beforeEach(()=>{consumeTerrainSurvey();fixture.dispatch.mockClear();fixture.atlas=getBridgeAtlas(seed);fixture.state=createMockGameState({worldSeed:seed});});
describe('explicit terrain survey handoff',()=>{
 it('opens the exact source-town survey and handles a later request without remount or travel',async()=>{
   const enter=vi.fn(),before=JSON.stringify(fixture.state);
   requestTerrainSurvey({worldSeed:seed,cellId:4565,sourceBurgId:10});
   render(<React.StrictMode><AtlasDemo embeddedInGame worldSeed={seed} onEnterPlayingGround={enter}/></React.StrictMode>);
   const region=await screen.findByTestId('survey-region');
   expect(region.getAttribute('data-path')).toContain('/cell:4565');
   expect(screen.getByText('Town survey in Cell #4565')).toBeInTheDocument();
   act(()=>requestTerrainSurvey({worldSeed:seed,cellId:4565}));
   await screen.findByText('Cell-center survey in Cell #4565');
   expect(consumeTerrainSurvey()).toBeNull();expect(enter).not.toHaveBeenCalled();expect(fixture.dispatch).not.toHaveBeenCalled();
   expect(JSON.stringify(fixture.state)).toBe(before);
 },60000);
 it('discards a foreign full world identity without descending or adopting a position',async()=>{
   requestTerrainSurvey({worldSeed:seed+2**32,cellId:4565,sourceBurgId:10});
   render(<AtlasDemo embeddedInGame worldSeed={seed}/>);
   await screen.findByTestId('survey-world');await waitFor(()=>expect(consumeTerrainSurvey()).toBeNull());
   expect(screen.queryByTestId('survey-region')).not.toBeInTheDocument();expect(fixture.dispatch).not.toHaveBeenCalled();
 });
 it('waits for the requested world atlas instead of surveying the previous world during preparation',async()=>{
   const nextSeed=seed+17,nextAtlas=getBridgeAtlas(nextSeed);
   const cellId=Array.from(nextAtlas.pack.cells.h).findIndex((h,i)=>h>=20&&fixture.atlas.pack.cells.h[i]>=20);
   expect(cellId).toBeGreaterThanOrEqual(0);
   const view=render(<AtlasDemo embeddedInGame worldSeed={seed}/>);
   await screen.findByTestId('survey-world');
   fixture.atlas=null;fixture.state={...fixture.state,worldSeed:nextSeed};
   act(()=>{requestTerrainSurvey({worldSeed:nextSeed,cellId});view.rerender(<AtlasDemo embeddedInGame worldSeed={nextSeed}/>);});
   await act(async()=>{await new Promise(resolve=>setTimeout(resolve,100));});
   expect(screen.queryByTestId('survey-region')).not.toBeInTheDocument();
   fixture.atlas=nextAtlas;view.rerender(<AtlasDemo embeddedInGame worldSeed={nextSeed}/>);
   const region=await screen.findByTestId('survey-region');
   expect(region.getAttribute('data-path')).toBe(`wf:${nextSeed>>>0}/cell:${cellId}`);
   expect(fixture.dispatch).not.toHaveBeenCalled();
 },60000);
});
