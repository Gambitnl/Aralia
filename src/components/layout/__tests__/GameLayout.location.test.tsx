/** Current place/time must remain visible after arrival and change with the actual location props. */
import React from 'react';
import {fireEvent,render,screen} from '@testing-library/react';
import {describe,expect,it,vi} from 'vitest';
import GameLayout from '../GameLayout';
vi.mock('../../ActionPane',()=>({default:()=>null}));
vi.mock('../../WorldPane',()=>({default:()=>null}));
vi.mock('../../ui/VersionDisplay',()=>({VersionDisplay:()=>null}));

describe('Play location readout',()=>{
 it('shows the current named place and UTC instant without dispatching gameplay',()=>{
  const onAction=vi.fn();
  const props={currentLocation:{id:'cell_5751',name:'Oyalurfug',baseDescription:'Rainforest country.',exits:{},biomeId:'forest'},
   gameTime:new Date('0351-01-02T16:49:48.000Z'),messages:[],npcsInLocation:[],itemsInLocation:[],
   party:[],geminiGeneratedActions:null,unreadDiscoveryCount:0,hasNewRateLimitError:false,
   worldSeed:1794151977236,isDevModeEnabled:false,autoSaveEnabled:true,disabled:false,onAction};
  const {rerender}=render(<GameLayout {...props}/>);
  const area=screen.getByRole('region',{name:'Current location'});
  expect(screen.getByRole('heading',{name:'Oyalurfug'})).toBeVisible();
  expect(area.querySelector('time')).toHaveAttribute('dateTime','0351-01-02T16:49:48.000Z');
  expect(area.querySelector('time')?.textContent).toContain('351');
  rerender(<GameLayout {...props} currentLocation={{...props.currentLocation,id:'cell_5818',name:'Strengi'}}
   gameTime={new Date('0351-01-03T04:00:00.000Z')}/>);
  expect(screen.queryByRole('heading',{name:'Oyalurfug'})).not.toBeInTheDocument();
  expect(screen.getByRole('heading',{name:'Strengi'})).toBeVisible();
  expect(area.querySelector('time')).toHaveAttribute('dateTime','0351-01-03T04:00:00.000Z');
  expect(onAction).not.toHaveBeenCalled();
 });

 it('surfaces Enter 3D and quick character/journal navigation buttons directly in 2D play',()=>{
  const onAction=vi.fn();
  render(<GameLayout
   currentLocation={{id:'cell_5751',name:'Oyalurfug',baseDescription:'Rainforest country.',exits:{},biomeId:'forest'}}
   gameTime={new Date('0351-01-02T16:49:48.000Z')}
   messages={[]}
   npcsInLocation={[]}
   itemsInLocation={[]}
   party={[{id:'pc-1',name:'Hero'} as never]}
   geminiGeneratedActions={null}
   unreadDiscoveryCount={3}
   hasNewRateLimitError={false}
   worldSeed={1794151977236}
   isDevModeEnabled={false}
   autoSaveEnabled={true}
   disabled={false}
   onAction={onAction}
  />);

  fireEvent.click(screen.getByTestId('enter-3d-world'));
  fireEvent.click(screen.getByTestId('quick-nav-character'));
  fireEvent.click(screen.getByTestId('quick-nav-quests'));
  fireEvent.click(screen.getByTestId('quick-nav-party'));
  fireEvent.click(screen.getByTestId('quick-nav-journal'));

  expect(screen.getByTestId('quick-nav-journal')).toHaveTextContent('3');
  expect(onAction.mock.calls.map(([a])=>a.type)).toEqual([
   'toggle_three_d',
   'TOGGLE_CHARACTER_SHEET',
   'TOGGLE_QUEST_LOG',
   'toggle_party_overlay',
   'TOGGLE_DISCOVERY_LOG',
  ]);
 });
});
