/** Saving a map inspection uses the ordinary action owner. It must not require
 * starting ground, committing a route or replacing the inspected hierarchy. */
import React,{Suspense} from 'react';
import {describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent} from '@testing-library/react';
import {PlayingScreen} from '../PlayingScreen';
import {createMockGameState} from '../../../utils/core/factories';
vi.mock('../../Worldforge/AtlasDemo',()=>({default:()=> <div>Held map inspection</div>}));
vi.mock('../../Worldforge/MapSurfaceToggle',()=>({default:()=> <div>Surface toggle</div>}));
vi.mock('../../World3D/TransitionController',()=>({default:({atlasContent}:any)=><>{atlasContent}</>}));

describe('normal system menu during Atlas inspection',()=>{
 it('sends the real save action without entering ground or modifying the source state',async()=>{
   const state=createMockGameState({worldViewMode:'atlas',mapSurface:'worldforge'}),before=JSON.stringify(state);
   const action=vi.fn(),enter=vi.fn();
   const props={gameState:state,currentLocation:{},npcs:[],itemsInCurrentLocation:[],isUIInteractive:true,
     autoSaveEnabled:true,activeAtlasGroundDrilldown:null,safeWorldViewMode:'atlas',onAction:action,
     onNavigateToGlossary:vi.fn(),onEnterPlayingGroundFromAtlas:enter,onTransitionComplete:vi.fn(),onAtlasRestored:vi.fn()} as unknown as React.ComponentProps<typeof PlayingScreen>;
   render(<Suspense fallback={null}><PlayingScreen {...props}/></Suspense>);
   expect(await screen.findByText('Held map inspection')).toBeInTheDocument();
   fireEvent.click(screen.getByRole('button',{name:'Menu'}));
   fireEvent.click(await screen.findByRole('menuitem',{name:'Save Game'}));
   expect(action).toHaveBeenCalledExactlyOnceWith({type:'save_game',label:'Save Game'});
   expect(enter).not.toHaveBeenCalled();expect(JSON.stringify(state)).toBe(before);
   expect(screen.getByText('Held map inspection')).toBeInTheDocument();
 });
});
