import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Ship } from '@/types/naval';
import {DiscoveryType} from '@/types/state';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core/factories';
import {groundReaderBrowsingKey,groundReaderFrameKey,readGroundReaderBrowsing,surveyBrowsingScopeForState,writeGroundReaderBrowsing} from '../Worldforge/surveyBrowsingState';
import MapPane from '../MapPane';
import { requestMapDrillToPlayerTown, requestMapDrillToGroundLocale,consumeMapDrillToGroundLocale } from '../Worldforge/mapFocusSignal';
import type {LocalArtifact} from '../../systems/worldforge/artifacts';

// These tests protect the legacy-world-map deprecation slice.
// Grid retirement (agora-608b): MapPane is fully cell-native — it takes no
// `mapData` prop and renders the Worldforge atlas, so the old `createMapData()`
// MapTile[][] fixture was dead weight and is gone. Travel/discovery state is
// cell-native (`playerCell`, explored cell ids), not a tile grid.

describe('MapPane', () => {
  it('waits for fresh ground after reload, restores its camera and retains it without moving the party',async()=>{
    sessionStorage.clear();
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn(),travel=vi.fn();
    const state=createMockGameState({worldSeed,party:[createMockPlayerCharacter({id:'reload-reader'})],playerCell:{cellId,localeCoords:null},worldViewMode:'3d',isMapVisible:true});
    const source={local:{seedPath:'retained-reader',bounds:{x:1000,y:500,width:3000,height:3000},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact};
    const scope=surveyBrowsingScopeForState(state)!,frameKey=groundReaderFrameKey(cellId,source,state.townSim)!;
    const camera={view:{scale:.7,offsetX:17,offsetY:23},width:800,height:500};
    writeGroundReaderBrowsing(sessionStorage,{version:1,scope,frameKey,showReader:true,camera});
    const original=HTMLElement.prototype.getBoundingClientRect;
    const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
      return this.dataset.testid==='worldforge-map-viewport'
        ?{left:0,top:0,x:0,y:0,width:800,height:500,right:800,bottom:500,toJSON:()=>({})} as DOMRect:original.call(this);
    });
    const before=JSON.stringify(state),memory={},view=render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={travel} onClose={vi.fn()}/>);
    try{
      expect(await screen.findByText('Restoring Local survey…')).toBeInTheDocument();
      expect(screen.queryByTestId('locale-geography-pane')).not.toBeInTheDocument();
      act(()=>requestMapDrillToGroundLocale({worldSeed,cellId,source,viewMemory:memory,requestWalk:walk,restoration:{frameKey}}));
      await screen.findByTestId('locale-geography-pane');
      await waitFor(()=>expect(memory).toEqual(camera));
      act(()=>window.dispatchEvent(new Event('pagehide')));
      expect(readGroundReaderBrowsing(sessionStorage,scope)).toMatchObject({status:'ready',state:{showReader:true,camera}});
      fireEvent.click(screen.getByRole('button',{name:'World map'}));
      expect(readGroundReaderBrowsing(sessionStorage,scope)).toMatchObject({status:'ready',state:{showReader:false,camera}});
      expect(walk).not.toHaveBeenCalled();expect(travel).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    }finally{view.unmount();rect.mockRestore();consumeMapDrillToGroundLocale();sessionStorage.clear();}
  },60000);
  it('opens an already-loaded saved reader under StrictMode without waiting for another source',async()=>{
    sessionStorage.clear();
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn(),travel=vi.fn();
    const state=createMockGameState({worldSeed,party:[createMockPlayerCharacter({id:'queued-strict-reader'})],playerCell:{cellId,localeCoords:null},worldViewMode:'3d',isMapVisible:true});
    const source={local:{seedPath:'queued-retained-reader',bounds:{x:1000,y:500,width:3000,height:3000},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact};
    const scope=surveyBrowsingScopeForState(state)!,frameKey=groundReaderFrameKey(cellId,source,state.townSim)!;
    writeGroundReaderBrowsing(sessionStorage,{version:1,scope,frameKey,showReader:true});
    // A fast ground load can publish before MapPane mounts; startup replay must
    // keep that consumed source rather than wait forever for a second delivery.
    requestMapDrillToGroundLocale({worldSeed,cellId,source,requestWalk:walk,restoration:{frameKey}});
    const before=JSON.stringify(state),view=render(<React.StrictMode><MapPane worldSeed={worldSeed} groundState={state} onTileClick={travel} onClose={vi.fn()}/></React.StrictMode>);
    try{
      expect(await screen.findByTestId('locale-geography-pane')).toBeInTheDocument();
      expect(screen.queryByText('Restoring Local survey…')).not.toBeInTheDocument();
      expect(readGroundReaderBrowsing(sessionStorage,scope)).toMatchObject({status:'ready',state:{showReader:true,frameKey}});
      expect(walk).not.toHaveBeenCalled();expect(travel).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    }finally{view.unmount();consumeMapDrillToGroundLocale();sessionStorage.clear();}
  },60000);
  it('keeps an explicit World map cancellation ahead of a late restored source',async()=>{
    sessionStorage.clear();
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn();
    const state=createMockGameState({worldSeed,party:[createMockPlayerCharacter({id:'cancel-reader'})],playerCell:{cellId,localeCoords:null},worldViewMode:'3d',isMapVisible:true});
    const source={local:{seedPath:'retained-reader',bounds:{x:1000,y:500,width:3000,height:3000},terrain:{widthCells:1,heightCells:1}} as unknown as LocalArtifact};
    const scope=surveyBrowsingScopeForState(state)!,frameKey=groundReaderFrameKey(cellId,source,state.townSim)!;
    writeGroundReaderBrowsing(sessionStorage,{version:1,scope,frameKey,showReader:true});
    const view=render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={vi.fn()} onClose={vi.fn()}/>);
    try{
      await screen.findByText('Restoring Local survey…');
      fireEvent.click(screen.getByRole('button',{name:'World map'}));
      act(()=>requestMapDrillToGroundLocale({worldSeed,cellId,source,requestWalk:walk,restoration:{frameKey}}));
      expect(screen.queryByTestId('locale-geography-pane')).not.toBeInTheDocument();
      expect(readGroundReaderBrowsing(sessionStorage,scope)).toMatchObject({status:'ready',state:{showReader:false}});
      expect(screen.queryByText(/could not be matched to the loaded ground/)).not.toBeInTheDocument();
      expect(sessionStorage.getItem(groundReaderBrowsingKey(scope)+':rejected')).toBeNull();
      expect(walk).not.toHaveBeenCalled();
    }finally{view.unmount();consumeMapDrillToGroundLocale();sessionStorage.clear();}
  },60000);
  it('retains a mismatched reader preference and shows an honest source notice instead of another scene',async()=>{
    sessionStorage.clear();
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn();
    const state=createMockGameState({worldSeed,party:[createMockPlayerCharacter({id:'mismatch-reader'})],playerCell:{cellId,localeCoords:null},worldViewMode:'3d',isMapVisible:true});
    const source={local:{seedPath:'changed-reader',bounds:{x:1000,y:500,width:3000,height:3000},terrain:{widthCells:1,heightCells:1}} as unknown as LocalArtifact};
    const scope=surveyBrowsingScopeForState(state)!,frameKey='original exact frame';
    writeGroundReaderBrowsing(sessionStorage,{version:1,scope,frameKey,showReader:true});
    const key=groundReaderBrowsingKey(scope),original=sessionStorage.getItem(key),before=JSON.stringify(state);
    const view=render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={vi.fn()} onClose={vi.fn()}/>);
    try{
      await screen.findByText('Restoring Local survey…');
      act(()=>requestMapDrillToGroundLocale({worldSeed,cellId,source,requestWalk:walk,restoration:{frameKey}}));
      expect(await screen.findByText(/could not be matched to the loaded ground/)).toBeInTheDocument();
      expect(screen.queryByTestId('locale-geography-pane')).not.toBeInTheDocument();
      expect(sessionStorage.getItem(key)).toBe(original);expect(sessionStorage.getItem(key+':rejected')).toBe(original);
      expect(walk).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    }finally{view.unmount();consumeMapDrillToGroundLocale();sessionStorage.clear();}
  },60000);
  it('accepts a fresh ground reader delivered after the saved map has already mounted',async()=>{
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn(),travel=vi.fn();
    const source={local:{seedPath:'late-fresh-ground-source',bounds:{x:1000,y:500,width:3000,height:3000},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact};
    const state=createMockGameState({worldSeed,playerCell:{cellId,localeCoords:null},worldViewMode:'3d',isMapVisible:true});
    const before=JSON.stringify(state);
    const view=render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={travel} onClose={vi.fn()}/>);
    try{
      await screen.findByTestId('worldforge-map-viewport');
      act(()=>requestMapDrillToGroundLocale({worldSeed,cellId,source,requestWalk:walk}));
      expect(await screen.findByTestId('locale-geography-pane',{}, {timeout:10000})).toBeInTheDocument();
      expect(walk).not.toHaveBeenCalled();expect(travel).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    }finally{view.unmount();consumeMapDrillToGroundLocale();}
  },60000);
  it('measures the final Local reader layout before restoring its retained camera',async()=>{
    const initial={scale:.7,offsetX:17,offsetY:23},memory={view:{...initial},width:800,height:500};
    const original=HTMLElement.prototype.getBoundingClientRect;
    const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
      if(this.dataset.testid!=='worldforge-map-viewport')return original.call(this);
      // The world toolbar consumes60px that the Local reader returns to the
      // map. Its first world-layout measurement must not erase the reader view.
      const height=document.querySelector('[data-testid="window-world-map-window"]')?.textContent?.includes('Local Survey')?500:440;
      return {left:0,top:0,x:0,y:0,width:800,height,right:800,bottom:height,toJSON:()=>({})} as DOMRect;
    });
    const worldSeed=1793146029630,cellId=4565;
    const source={local:{seedPath:'test-retained-local-layout',bounds:{x:1000,y:500,width:3000,height:3000},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact};
    requestMapDrillToGroundLocale({worldSeed,cellId,source,viewMemory:memory,requestWalk:vi.fn()});
    const state=createMockGameState({worldSeed,playerCell:{cellId,localeCoords:null}});
    let view:ReturnType<typeof render>|undefined;
    try{
      view=render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={vi.fn()} onClose={vi.fn()}/>);
      await screen.findByTestId('locale-geography-pane');
      await waitFor(()=>expect(memory).toEqual({view:initial,width:800,height:500}));
    }finally{view?.unmount();rect.mockRestore();}
  },60000);
  it('hands the selected real town cell to a terrain survey without invoking travel or ground entry',async()=>{
    requestMapDrillToPlayerTown(10);
    const inspect=vi.fn(),travel=vi.fn(),enter=vi.fn();
    render(<MapPane worldSeed={1793146029630} playerAtlasCellId={4565} onTileClick={travel} onClose={vi.fn()}
      allowTravel allow3DEntry onEnter3DAtCell={enter} onInspectTerrain={inspect}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Survey terrain'}));
    expect(inspect).toHaveBeenCalledExactlyOnceWith(4565,10);
    expect(travel).not.toHaveBeenCalled();expect(enter).not.toHaveBeenCalled();
  },60000);
  it('keeps the retained Local opening one-shot under StrictMode and returns without walking',async()=>{
    const worldSeed=1793146029630,cellId=4565,walk=vi.fn(),travel=vi.fn();
    const source={local:{seedPath:'test-retained-local',bounds:{x:1000,y:500,width:3000,height:3000},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact};
    requestMapDrillToGroundLocale({worldSeed,cellId,source,requestWalk:walk});
    // Native Continue supplies a real leader and3D mode, enabling reader persistence.
    const state=createMockGameState({worldSeed,party:[createMockPlayerCharacter({id:'strict-reader'})],worldViewMode:'3d',playerCell:{cellId,localeCoords:{x:0,y:0}},playerGroundPos:{tileX:cellId,tileY:0,xM:30,zM:40,yM:0}});
    const before=JSON.stringify(state),props={worldSeed,groundState:state,playerAtlasCellId:cellId,onTileClick:travel,onClose:vi.fn(),allowTravel:true};
    const view=render(<React.StrictMode><MapPane {...props}/></React.StrictMode>);
    expect(await screen.findByTestId('locale-geography-pane')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Find you'}));
    expect(walk).not.toHaveBeenCalled();expect(travel).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    fireEvent.click(screen.getByRole('button',{name:'World map'}));
    view.rerender(<React.StrictMode><MapPane {...props} gameTime={new Date('0351-01-01T12:00:01Z')}/></React.StrictMode>);
    await waitFor(()=>expect(screen.queryByTestId('locale-geography-pane')).not.toBeInTheDocument());
    expect(walk).not.toHaveBeenCalled();expect(travel).not.toHaveBeenCalled();
  },60000);

  it('rejects a retained Local opening from a different full world identity',async()=>{
    const worldSeed=1793146029630;
    requestMapDrillToGroundLocale({worldSeed:worldSeed+2**32,cellId:4565,source:{local:{} as never},requestWalk:()=>{throw Error('foreign capability');}});
    const state=createMockGameState({worldSeed,playerCell:{cellId:4565,localeCoords:{x:0,y:0}}});
    render(<MapPane worldSeed={worldSeed} groundState={state} onTileClick={vi.fn()} onClose={vi.fn()}/>);
    await screen.findByTestId('worldforge-map-viewport');
    expect(screen.queryByTestId('locale-geography-pane')).not.toBeInTheDocument();
  },60000);
  it('focuses a town learned from a retained library account without travel, entry or save mutation', async () => {
    const seed=1793432134128,path='wf:2430771696/burg:502/dungeon:sewer';
    const state=createMockGameState({worldSeed:seed,discoveryLog:[{
      id:`library-account:v1:${seed}:40:56:works:${path}:635fced6`,timestamp:1,gameTime:'0351-01-01T09:48:45.000Z',
      type:DiscoveryType.LORE_DISCOVERY,title:'Library account: Menina: municipal waterworks',content:'The register lists Menina waterworks.',isRead:false,
      source:{type:'LOCATION',id:`world:${seed}:burg:40:library:56`,name:'Grangengen library'},
      flags:[{key:'knowledgeKind',value:'library-account'},{key:'sourceWorldSeed',value:seed},{key:'sourceLibraryBurgId',value:40},{key:'sourceLibraryPlotId',value:56},{key:'sourceStateId',value:5},{key:'recordKey',value:`works:${path}`},{key:'sourceRef',value:'municipal-register:502'},{key:'accountTargetBurgId',value:502},{key:'accountSitePath',value:path}],
    }]});
    const before=JSON.stringify(state),travel=vi.fn(),enter=vi.fn();
    const view=render(<MapPane worldSeed={seed} playerAtlasCellId={1633} groundState={state} onTileClick={travel} onClose={vi.fn()} allowTravel allow3DEntry onEnter3DAtCell={enter}/>);
    fireEvent.click(await screen.findByRole('button',{name:/View town: Menina/}));
    expect((await screen.findAllByText('Menina',{exact:true})).length).toBeGreaterThan(0);
    expect(travel).not.toHaveBeenCalled();expect(enter).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
    view.rerender(<MapPane worldSeed={seed+2**32} playerAtlasCellId={1633} groundState={state} onTileClick={travel} onClose={vi.fn()} allowTravel/>);
    expect(screen.queryByRole('button',{name:/View town: Menina/})).toBeNull();
  },60000);
  it('keeps the selected destination outlined when returning from details without moving or using services', async () => {
    requestMapDrillToPlayerTown(253);
    const travel = vi.fn(), keeperAction = vi.fn(), enter = vi.fn();
    render(<MapPane worldSeed={1793176397587} playerAtlasCellId={1885} gameTime={new Date('0351-01-03T19:12:45Z')}
      onTileClick={travel} onClose={vi.fn()} allowTravel allow3DEntry onEnter3DAtCell={enter} onTownKeeperAction={keeperAction}
      getTownBusinessName={(_burg, plot) => plot === 186 ? 'Chosen inn' : undefined} />);
    const selector = await screen.findByLabelText('Inspect a building') as HTMLSelectElement;
    fireEvent.change(selector, {target: {value: '186'}});
    expect(await screen.findByTestId('town-building-inspector')).toHaveTextContent('Chosen inn');
    const footprint = screen.getByTestId('town-selected-highlight').getAttribute('d');
    fireEvent.click(screen.getByRole('button', {name: 'Back to town'}));
    expect(screen.queryByTestId('town-building-inspector')).not.toBeInTheDocument();
    expect(selector.value).toBe('186');
    expect(screen.getByTestId('town-selected-highlight')).toHaveAttribute('d', footprint);
    fireEvent.click(screen.getByRole('button', {name: 'Building details'}));
    expect(await screen.findByTestId('town-building-inspector')).toHaveTextContent('Chosen inn');
    fireEvent.click(screen.getByRole('button', {name: 'Back to town'}));
    fireEvent.click(screen.getByRole('button', {name: 'Show town map tools'}));
    fireEvent.change(selector, {target: {value: '164'}});
    expect(await screen.findByTestId('town-building-inspector')).toBeInTheDocument();
    expect(selector.value).toBe('164');
    fireEvent.change(selector, {target: {value: ''}});
    expect(screen.queryByTestId('town-selected-highlight')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Building details'})).not.toBeInTheDocument();
    expect(travel).not.toHaveBeenCalled();
    expect(keeperAction).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
  }, 60000);
  it('distinguishes same-named inns without renaming them or committing travel', async () => {
    requestMapDrillToPlayerTown(253);
    const travel = vi.fn(), keeperAction = vi.fn();
    render(<MapPane worldSeed={1793176397587} playerAtlasCellId={1885} gameTime={new Date('0351-01-03T19:12:45Z')}
      onTileClick={travel} onClose={vi.fn()} allowTravel onTownKeeperAction={keeperAction}
      getTownBusinessName={(_burg, plot) => [164, 186].includes(plot) ? 'The Gilded Consortium' : [5, 188].includes(plot) ? 'The Gilded Remedy' : undefined} />);
    const selector = await screen.findByLabelText('Inspect a building') as HTMLSelectElement;
    const label = (id: string) => Array.from(selector.options).find(option => option.value === id)?.text;
    expect(label('164')).toBe('The Gilded Consortium · inn · building 165');
    expect(label('186')).toBe('The Gilded Consortium · inn · building 187');
    expect(label('5')).toBe('The Gilded Remedy · inn · building 6');
    expect(label('188')).toBe('The Gilded Remedy · inn · building 189');
    fireEvent.click(screen.getByRole('button', {name: 'Find inns and taverns'}));
    expect(label('164')).toBe('The Gilded Consortium · inn · building 165');
    expect(label('186')).toBe('The Gilded Consortium · inn · building 187');
    fireEvent.change(selector, {target: {value: '186'}});
    expect(await screen.findByTestId('town-building-inspector')).toHaveTextContent('Cora Fairsmith');
    expect(travel).not.toHaveBeenCalled();
    expect(keeperAction).not.toHaveBeenCalled();
  }, 60000);
  it('finds actual fitted inns even when their business names describe another service', async () => {
    requestMapDrillToPlayerTown(675);
    const keeperAction = vi.fn(), travel = vi.fn();
    render(<MapPane worldSeed={1793146029630} playerAtlasCellId={4337} gameTime={new Date('0351-01-03T15:54:03Z')}
      onTileClick={travel} onClose={vi.fn()} allowTravel onTownKeeperAction={keeperAction}
      getTownBusinessName={(_burg, plot) => plot === 154 ? 'The Shadowed Enchantments' : undefined} />);
    const selector = await screen.findByLabelText('Inspect a building') as HTMLSelectElement;
    expect(Array.from(selector.options).find(option => option.value === '154')?.text).toBe('The Shadowed Enchantments · inn');
    fireEvent.click(screen.getByRole('button', {name: 'Find inns and taverns'}));
    const values = Array.from(selector.options).map(option => option.value);
    expect(values).toEqual(expect.arrayContaining(['32', '119', '154']));
    expect(values).not.toContain('79');
    expect(values).not.toContain('35');
    fireEvent.change(selector, {target: {value: '154'}});
    expect(await screen.findByTestId('town-building-inspector')).toHaveTextContent('inn · Menaikon');
    expect(screen.getByRole('button', {name: 'Ask about guest beds'})).toBeEnabled();
    expect(keeperAction).not.toHaveBeenCalled();
    expect(travel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Show all buildings'}));
    expect(Array.from(selector.options).map(option => option.value)).toContain('79');
    expect(screen.queryByTestId('town-building-inspector')).not.toBeInTheDocument();
  }, 60000);
  it('opens local building details and keeper actions, but hides private inspection for a distant town', async () => {
    requestMapDrillToPlayerTown(10);
    const keeperAction = vi.fn();
    // Fenna Woodbourne keeps shop 12; trading hours are 08:00-12:00 and
    // 13:00-18:00, so she is on duty at 11:00 and at her household's noon
    // meal break at 12:00. Lys Greenford at shop 18 is retired, so the
    // attendance gate refuses that keeper shortcut.
    const props = { worldSeed: 1793146029630, gameTime: new Date('0351-01-01T11:00:00Z'), onTileClick: vi.fn(), onClose: vi.fn(), allowTravel: true, onTownKeeperAction: keeperAction };
    const view = render(<MapPane {...props} playerAtlasCellId={4565} />);
    const selector = await screen.findByLabelText('Inspect a building');
    fireEvent.change(selector, { target: { value: '12' } });
    expect(await screen.findByTestId('town-building-inspector')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Talk to keeper' }));
    expect(keeperAction).toHaveBeenCalledWith(10, 12, 'talk');
    view.rerender(<MapPane {...props} playerAtlasCellId={4566} />);
    expect(screen.queryByLabelText('Inspect a building')).not.toBeInTheDocument();
    expect(screen.queryByTestId('town-building-inspector')).not.toBeInTheDocument();
  }, 60000);

  it('opens the selected town plan for Sypege instead of stopping at the world atlas', async () => {
    requestMapDrillToPlayerTown(10);
    render(<MapPane worldSeed={1793146029630} playerAtlasCellId={4565} onTileClick={vi.fn()} onClose={vi.fn()} allowTravel />);
    expect(await screen.findByTestId('town-plan-view')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Submap tier path' })).toHaveTextContent('Sypege');
  }, 60000);

  it('keeps the chosen region after live map props change under StrictMode', async () => {
    requestMapDrillToPlayerTown(10);
    const props = {worldSeed: 1793146029630, playerAtlasCellId: 4565, onTileClick: vi.fn(), onClose: vi.fn(), allowTravel: true};
    const view = render(<React.StrictMode><MapPane {...props} exploredCellIds={[4565]} gameTime={new Date('0351-01-01T12:00:00Z')} /></React.StrictMode>);
    expect(await screen.findByTestId('town-plan-view')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: /Region · Sypege/}));
    expect(screen.queryByTestId('town-plan-view')).not.toBeInTheDocument();
    view.rerender(<React.StrictMode><MapPane {...props} exploredCellIds={[4565, 4566]} gameTime={new Date('0351-01-01T12:00:01Z')} /></React.StrictMode>);
    await waitFor(() => expect(screen.queryByTestId('town-plan-view')).not.toBeInTheDocument());
    expect(screen.getByRole('navigation', {name: 'Submap tier path'})).toHaveTextContent('Region · Sypege');
    expect(props.onTileClick).not.toHaveBeenCalled();
  }, 60000);

  it('restores an undersized saved map window to a usable desktop viewport', async () => {
    localStorage.setItem('world-map-window', JSON.stringify({ width: 600, height: 400 }));

    render(<MapPane onTileClick={vi.fn()} onClose={vi.fn()} allowTravel={false} />);

    const frame = screen.getByTestId('window-world-map-window');
    await waitFor(() => {
      expect(frame).toHaveStyle({ width: '840px', height: '640px' });
    });
    localStorage.removeItem('world-map-window');
  });

  it('renders the native Worldforge atlas as the sole map (no legacy grid, no Azgaar iframe)', () => {
    const onTileClick = vi.fn();
    const onClose = vi.fn();

    render(
      <MapPane
        onTileClick={onTileClick}
        onClose={onClose}
        allowTravel={false}
      />,
    );

    // Worldforge is the sole cartography system (the Azgaar iframe was retired).
    expect(screen.getByTestId('worldforge-map-viewport')).toBeInTheDocument();
    expect(screen.queryByTitle('Azgaar World Atlas')).not.toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(onTileClick).not.toHaveBeenCalled();
  });

  it('exposes a sea-preference toggle in travel mode', async () => {
    const onTileClick = vi.fn();
    const onClose = vi.fn();

    render(
      <MapPane
        onTileClick={onTileClick}
        onClose={onClose}
        allowTravel
      />,
    );

    const seaPreference = await screen.findByTestId('travel-sea-pref');
    expect(seaPreference).toHaveValue('none');
  });

  it('offers only real party transports instead of granting every party a phantom horse', async () => {
    const { rerender } = render(
      <MapPane onTileClick={vi.fn()} onClose={vi.fn()} allowTravel transportParty={[{ transportMode: 'foot' }]} />,
    );

    const footOnly = screen.getByLabelText('Transport') as HTMLSelectElement;
    expect(Array.from(footOnly.options).map((option) => option.value)).toEqual(['walking']);

    rerender(
      <MapPane onTileClick={vi.fn()} onClose={vi.fn()} allowTravel transportParty={[{ transportMode: 'mounted' }]} />,
    );
    await waitFor(() => {
      expect(Array.from((screen.getByLabelText('Transport') as HTMLSelectElement).options).map((option) => option.value))
        .toEqual(['walking', 'riding_horse']);
    });
  });

  it('keeps world map toolbar controls touch-sized in the floating window', async () => {
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        allow3DEntry
        onEnter3DAtCell={vi.fn()}
        playerAtlasCellId={null}
      />,
    );

    expect(screen.getByRole('button', { name: 'Explore' })).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'Travel' })).toHaveClass('min-h-11');
    expect(screen.getByLabelText('Transport')).toHaveClass('min-h-11');
    expect(await screen.findByTestId('travel-sea-pref')).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'Enter 3D' })).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'Precision' })).toHaveClass('min-h-11');
    expect(screen.getByTestId('enter-3d-at-player')).toHaveClass('min-h-11');
    expect(screen.getByTestId('worldforge-map-viewport')).toHaveClass('min-h-[220px]', 'md:min-h-0');
  });

  it('keeps island-harbor generation default-off but exposes an explicit proof opt-in', () => {
    const onTileClick = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <MapPane
        onTileClick={onTileClick}
        onClose={onClose}
        allowTravel
      />,
    );

    expect(screen.getByTestId('worldforge-map-viewport')).toHaveAttribute(
      'data-island-harbors-enabled',
      'false',
    );

    rerender(
      <MapPane
        onTileClick={onTileClick}
        onClose={onClose}
        allowTravel
        enableIslandHarbors
      />,
    );

    expect(screen.getByTestId('worldforge-map-viewport')).toHaveAttribute(
      'data-island-harbors-enabled',
      'true',
    );
  });

  it('sizes the atlas to the actual narrow viewport width instead of forcing overflow', async () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function getNarrowRect() {
      return {
        x: 0,
        y: 0,
        width: 287,
        height: 260,
        top: 0,
        right: 287,
        bottom: 260,
        left: 0,
        toJSON: () => {},
      } as DOMRect;
    };

    try {
      render(
        <MapPane
          onTileClick={vi.fn()}
          onClose={vi.fn()}
          allowTravel
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('atlas-svg-view')).toHaveAttribute('width', '287');
      });
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect;
    }
  });

  it('renders locked generation controls as read-only and inert', async () => {
    const onRegenerateWorld = vi.fn();
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel={false}
        showGenerationControls
        canRegenerateWorld={false}
        generationLockedReason="World generation is locked while an active game session is in memory."
        onRegenerateWorld={onRegenerateWorld}
      />,
    );

    // The locked preview can still be inspected, but seed entry and generation
    // buttons must not imply that a new world can be applied during an active run.
    const seedInput = screen.getByLabelText('World Seed');
    expect(seedInput).toHaveAttribute('readonly');

    const applySeed = screen.getByRole('button', { name: 'Apply Seed' });
    const rerollWorld = screen.getByRole('button', { name: 'Reroll World' });
    expect(applySeed).toBeDisabled();
    expect(rerollWorld).toBeDisabled();

    applySeed.click();
    rerollWorld.click();
    expect(onRegenerateWorld).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Ship option — embark gate rendering
// ---------------------------------------------------------------------------
// Note: the playerPortBurgId derivation requires a real generated atlas that
// maps player tile → atlas cell → port burg, which is not feasible to construct
// in this unit-test environment (getBridgeAtlas is seeded and heavy). The tests
// below therefore target the option's presence and disabled state as a function
// of the `activeShip` prop alone (the embark gate's first two checks are
// purely prop-driven). Full integration of the port-burg matching is covered by
// the pure-helper tests in shipEmbark.test.ts.
// ---------------------------------------------------------------------------

describe('MapPane — ship sea-pref option', () => {
  it('renders the "Ship (owned)" option in the sea-pref select in travel mode', async () => {
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
      />,
    );
    const select = await screen.findByTestId('travel-sea-pref');
    // The option should exist in the DOM (disabled by default — no ship).
    const shipOption = Array.from(select.querySelectorAll('option')).find(
      (o) => o.value === 'ship',
    );
    expect(shipOption).toBeDefined();
  });

  it('disables the "Ship (owned)" option when no activeShip is provided', async () => {
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        // activeShip omitted → defaults to null
      />,
    );
    const select = await screen.findByTestId('travel-sea-pref');
    const shipOption = Array.from(select.querySelectorAll('option')).find(
      (o) => o.value === 'ship',
    ) as HTMLOptionElement | undefined;
    expect(shipOption?.disabled).toBe(true);
  });

  it('disables the "Ship (owned)" option when activeShip has no dockedPortBurgId', async () => {
    const ship = createShip({ dockedPortBurgId: undefined });
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        activeShip={ship}
      />,
    );
    const select = await screen.findByTestId('travel-sea-pref');
    const shipOption = Array.from(select.querySelectorAll('option')).find(
      (o) => o.value === 'ship',
    ) as HTMLOptionElement | undefined;
    // Ship exists but has no docked port → reason is "Ship is not docked"
    expect(shipOption?.disabled).toBe(true);
  });

  it('disables the "Ship (owned)" option when activeShip is docked at a port but player is not there (playerPortBurgId derived from atlas is null in test env)', async () => {
    // The test atlas is a 2×2 stub with no real FMG pack structure. legacyGridToAtlasCell
    // will not map the player tile to a burg with port=truthy, so playerPortBurgId
    // stays null even when a ship is docked at burgId 7. The gate correctly rejects.
    const ship = createShip({ dockedPortBurgId: 7 });
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        activeShip={ship}
      />,
    );
    const select = await screen.findByTestId('travel-sea-pref');
    const shipOption = Array.from(select.querySelectorAll('option')).find(
      (o) => o.value === 'ship',
    ) as HTMLOptionElement | undefined;
    expect(shipOption?.disabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// "3D at My Location" — direct entry at the player's current atlas cell
// ---------------------------------------------------------------------------

describe('MapPane — 3D at My Location', () => {
  it('renders the button when 3D entry is allowed and the player cell is known, and clicking it enters at that cell', async () => {
    const onEnter3DAtCell = vi.fn();
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        allow3DEntry
        onEnter3DAtCell={onEnter3DAtCell}
        playerAtlasCellId={42}
      />,
    );
    const button = await screen.findByTestId('enter-3d-at-player');
    button.click();
    expect(onEnter3DAtCell).toHaveBeenCalledTimes(1);
    // The anchor must target the player's own cell (burg-snapped anchors keep
    // the cellId when the cell itself is the anchor source).
    const anchor = onEnter3DAtCell.mock.calls[0][3];
    expect(onEnter3DAtCell.mock.calls[0][4]).toBe(true);
    expect(anchor).toBeDefined();
    expect(typeof anchor.cellId).toBe('number');
  });

  it('shows the button disabled (with an explanatory tooltip) when the player cell is unknown', async () => {
    const onEnter3DAtCell = vi.fn();
    render(
      <MapPane
        onTileClick={vi.fn()}
        onClose={vi.fn()}
        allowTravel
        allow3DEntry
        onEnter3DAtCell={onEnter3DAtCell}
        playerAtlasCellId={null}
      />,
    );
    const button = await screen.findByTestId('enter-3d-at-player');
    expect(button).toBeDisabled();
    expect(button.title).toMatch(/position is unknown/i);
    button.click();
    expect(onEnter3DAtCell).not.toHaveBeenCalled();
  });
});

function createShip(overrides: Partial<Ship> = {}): Ship {
  return {
    id: 'test-ship',
    name: 'Test Vessel',
    type: 'Sloop',
    size: 'Small',
    description: '',
    stats: {
      speed: 30,
      maneuverability: 2,
      hullPoints: 100,
      maxHullPoints: 100,
      armorClass: 12,
      cargoCapacity: 10,
      crewMin: 3,
      crewMax: 10,
    },
    crew: { members: [], averageMorale: 80, unrest: 0, quality: 'Average' },
    cargo: { items: [], totalWeight: 0, capacityUsed: 0, supplies: { food: 0, water: 0 } },
    modifications: [],
    weapons: [],
    flags: {},
    ...overrides,
  };
}

it('shows a rejected ground-entry reason inside the open map', async () => {
  const onClose=vi.fn(), reason='Your accepted position is unchanged. Review a Local journey in the Atlas.';
  render(<MapPane onTileClick={vi.fn()} onClose={onClose} allowTravel allow3DEntry playerAtlasCellId={42} onEnter3DAtCell={()=>reason} />);
  const button=await screen.findByTestId('enter-3d-at-player');fireEvent.click(button);
  expect(await screen.findByText(reason)).toBeVisible();expect(onClose).not.toHaveBeenCalled();
});
