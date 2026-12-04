/** The played-town inspector cannot replace missing physical evidence with a demo. */
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {act,fireEvent,render,screen} from '@testing-library/react';
import React from 'react';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types';
import {registerResidentPhysicalCapture,type ResidentSourceInspection,type ResidentTownInspection} from '@/services/saveLoad/residentPhysicalCapture';
import AgentSimDevOverlay from '../AgentSimDevOverlay';
import {OPEN_AGENT_SIM_EVENT,requestDevOverlay} from '../devOverlayEvents';

let mockState=createMockGameState();
const dispatch=vi.fn(),capture=vi.fn(()=>({kind:'ready' as const,batches:[]}));
vi.mock('../../../state/GameContext',()=>({useGameState:()=>({state:mockState,dispatch})}));
const releases:Array<()=>void>=[];
const town=():ResidentTownInspection=>({
  source:{version:1,worldSeed:17,burgId:379,cellId:4529,tileX:4529,tileY:0,terrainRevision:2,layoutRevision:2,
    artifactSeedPath:'wf:17/source',originFeet:{x:100,y:200},extentMetersX:100,extentMetersZ:100,signature:'a'.repeat(64)},
  plan:{burgId:379,streets:[{id:1,widthFt:8,centerline:[[100,200],[160,200]]}],plots:[
    {id:201,role:'residential',storeys:1,footprint:[[110,210],[120,210],[120,220],[110,220]]},
    {id:202,role:'workshop',storeys:1,footprint:[[140,210],[150,210],[150,220],[140,220]]}]},
  roster:{burgId:379,occupants:[
    {id:1,householdMemberId:'b201:head',name:'Ned',occupation:'shopkeeper',ageBand:'adult',homePlotId:201,workPlotId:202},
    {id:2,householdMemberId:'b201:child:0',name:'Petra',occupation:'resident',ageBand:'child',homePlotId:201}]},
  positions:[{occupantId:1,memberId:'b201:head',xM:1,yM:3,zM:2,yawRad:.5,observedAt:'0351-01-01T07:02:54.000Z',
    blocked:true,turnBlocked:false,streetRoute:{sourceKey:'source route',nextWaypointIndex:1}}],
});
function register(inspect:()=>ResidentSourceInspection){
  const owner={worldSeed:17,leaderId:'hero',readState:()=>mockState,capture,inspect};
  const release=registerResidentPhysicalCapture(owner);releases.push(release);return release;
}
function open(){act(()=>requestDevOverlay(OPEN_AGENT_SIM_EVENT));}
beforeEach(()=>{
  mockState=createMockGameState({worldSeed:17,phase:GamePhase.PLAYING,worldforgeTerrainRevision:2,
    party:[createMockPlayerCharacter({id:'hero'})],playerCell:{cellId:4529,localeCoords:null},gameTime:new Date('0351-01-01T08:00:00Z')});
  dispatch.mockClear();capture.mockClear();
});
afterEach(()=>{for(const release of releases.splice(0))release();});

describe('mounted-town resident routines',()=>{
  it('stays hidden without reading or generating a source',()=>{
    const inspect=vi.fn(()=>({kind:'ready' as const,observedAt:mockState.gameTime.toISOString(),towns:[town()]}));
    register(inspect);render(<AgentSimDevOverlay/>);
    expect(screen.queryByRole('dialog')).toBeNull();expect(inspect).not.toHaveBeenCalled();
  });
  it('shows the actual supplied town and keeps its timetable distinct from a dated physical receipt',()=>{
    register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:[town()]}));
    render(<AgentSimDevOverlay/>);open();
    expect(screen.getByRole('dialog',{name:'Resident routines · town #379'})).toBeTruthy();
    expect(screen.getByText(/1 dated position record\(s\) for 2 resident/)).toBeTruthy();
    expect(screen.getByText(/Dots show requested activities, not observed positions/)).toBeTruthy();
    expect(screen.getByText('0351-01-01T07:02:54.000Z')).toBeTruthy();
    expect(screen.getByText('1.00, 3.00, 2.00 m')).toBeTruthy();
    expect(screen.getByText('Next waypoint 1; arrival is not inferred.')).toBeTruthy();
    expect(screen.getByText('No turn block reported at that observation')).toBeTruthy();
    expect(screen.queryByText(/demo burg/i)).toBeNull();expect(capture).not.toHaveBeenCalled();
  });
  it('leaves a resident without a position unobserved instead of supplying schedule feet',()=>{
    register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:[town()]}));
    render(<AgentSimDevOverlay/>);open();
    fireEvent.change(screen.getByLabelText('Resident'),{target:{value:'b201:child:0'}});
    expect(screen.getByText('Not observed in this mounted source.')).toBeTruthy();
    expect(screen.getByText('No dated position record.')).toBeTruthy();
    expect(screen.queryByText('1.00, 3.00, 2.00 m')).toBeNull();
  });
  it('previews the timetable without changing accepted feet, clock, save or route cursor',()=>{
    const original=town(),before=JSON.stringify({state:mockState,town:original});
    register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:structuredClone([original])}));
    render(<AgentSimDevOverlay/>);open();
    fireEvent.change(screen.getByRole('slider',{name:'Preview timetable hour'}),{target:{value:'22'}});
    expect(screen.getByTestId('town-agent-snapshot').getAttribute('data-hour')).toBe('22');
    expect(screen.getByText('0351-01-01T07:02:54.000Z')).toBeTruthy();
    expect(screen.getByText('1.00, 3.00, 2.00 m')).toBeTruthy();
    expect(JSON.stringify({state:mockState,town:original})).toBe(before);
    expect(capture).not.toHaveBeenCalled();expect(dispatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Current time'}));
    expect(screen.getByTestId('town-agent-snapshot').getAttribute('data-hour')).toBe('8');
  });
  it('does not render any diagram when there is no mounted source or the owner refuses',()=>{
    const view=render(<AgentSimDevOverlay/>);open();
    expect(screen.queryByTestId('town-agent-snapshot')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('No resident source');
    register(()=>({kind:'unavailable',reason:'Saved identity and appearance disagree.'}));
    mockState={...mockState};view.rerender(<AgentSimDevOverlay/>);
    expect(screen.getByRole('status').textContent).toBe('Saved identity and appearance disagree.');
    expect(screen.queryByTestId('town-agent-snapshot')).toBeNull();
  });
  it('refuses duplicate owners rather than choosing one town arbitrarily',()=>{
    register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:[town()]}));
    register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:[town()]}));
    render(<AgentSimDevOverlay/>);open();
    expect(screen.getByRole('status').textContent).toContain('More than one');
    expect(screen.queryByTestId('town-agent-snapshot')).toBeNull();expect(capture).not.toHaveBeenCalled();
  });
  it('uses the current source after a same-town replacement and resets old preview on reopen',()=>{
    let actual=town();register(()=>({kind:'ready',observedAt:mockState.gameTime.toISOString(),towns:structuredClone([actual])}));
    const view=render(<AgentSimDevOverlay/>);open();
    fireEvent.change(screen.getByRole('slider'),{target:{value:'22'}});
    actual={...town(),source:{...town().source,signature:'b'.repeat(64)},positions:[],roster:{burgId:379,
      occupants:[{id:3,householdMemberId:'b203:head',name:'Sten',occupation:'artisan',ageBand:'adult',homePlotId:203}]}};
    mockState={...mockState};view.rerender(<AgentSimDevOverlay/>);
    expect((screen.getByLabelText('Resident') as HTMLSelectElement).value).toBe('b203:head');
    expect(screen.getByText('Not observed in this mounted source.')).toBeTruthy();
    open();expect(screen.getByTestId('town-agent-snapshot').getAttribute('data-hour')).toBe('8');
    expect(screen.queryByText('0351-01-01T07:02:54.000Z')).toBeNull();
  });
});
