/** World selection must remain a reversible plan. Exercise the real atlas
 * route and metadata; only the drawing surface is replaced with a named pick. */
import React from 'react';
import {fireEvent,render,screen} from '@testing-library/react';
import {describe,expect,it,vi} from 'vitest';
import MapPane from '../MapPane';
import type {TravelMeta} from '../../types/travelMeta';
import * as travelEncounter from '../../systems/travel/travelEncounter';
import * as navigation from '../../systems/travel/navDrift';
import * as events from '../../systems/travel/tripEvents';
import { createMockItem, createMockGameState } from '../../utils/core/factories';

vi.mock('../Worldforge/AtlasSvgView',()=>({default:({onPickCell}:{onPickCell:(cell:{i:number})=>void})=>
  <button onClick={()=>onPickCell({i:2015})}>Pick Oroten</button>}));

const seed=1793176397587;
describe('world journey review',()=>{
  it('warns for a short leg that crosses an earned cumulative march hour', async () => {
    const travel=vi.fn();
    const state=createMockGameState({travelFatigue:{minutes:525.2752098224748,restCompletedAt:null}});
    render(<MapPane worldSeed={seed} playerAtlasCellId={2016} groundState={state}
      partySize={1} travelMinutesRemainder={525.2752098224748}
      provisionInventory={[createMockItem({id:'rations',quantity:3,weight:0}),createMockItem({id:'water-day',quantity:3,weight:0})]}
      onTileClick={travel} onClose={vi.fn()} allowTravel/>);
    fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
    const review=await screen.findByTestId('world-journey-review');
    expect(review).toHaveTextContent('Travel since long rest');
    expect(review).toHaveTextContent('This journey risks exhaustion');
    fireEvent.click(screen.getByRole('button',{name:'Set out'}));
    const meta=travel.mock.calls[0][3] as TravelMeta;
    expect(meta.forcedMarch?.checks?.[0]).toEqual({hour:9,saveDC:11});
    expect(meta.forcedMarch!.hours).toBeGreaterThan(9);
  },60000);
  // Actual Hofndende review included a delay on the clock but lost that hour
  // from supplies. Cross a full day here so the missing charge cannot hide.
  it('charges the same delayed duration that the reviewed journey advances', async () => {
    const nav=vi.spyOn(navigation,'deriveNavDrift').mockReturnValue({lost:true,extraSeconds:86400,driftDirection:'north',cause:'wilds'});
    const event=vi.spyOn(events,'rollTripEvent').mockReturnValue(undefined);
    try {
      const travel=vi.fn();
      render(<MapPane worldSeed={seed} playerAtlasCellId={2016} partySize={1}
        provisionInventory={[createMockItem({id:'rations',quantity:10,weight:0}),createMockItem({id:'water-day',quantity:10,weight:0})]}
        onTileClick={travel} onClose={vi.fn()} allowTravel/>);
      fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
      expect(await screen.findByTestId('world-journey-review')).toHaveTextContent('Partial travel day after this leg');
      fireEvent.click(screen.getByRole('button',{name:'Set out'}));
      const meta=travel.mock.calls[0][3] as TravelMeta;
      const total=meta.seconds+86400;
      expect(meta.provision?.rationsToSpend).toBe(Math.floor(total/86400));
      expect(meta.provision?.waterToSpend).toBe(Math.floor(total/86400));
      expect(meta.provision?.remainderMinutes).toBeCloseTo((total/60)%1440,6);
      expect(meta.forcedMarch?.hours).toBeCloseTo(total/3600,1);
    } finally {nav.mockRestore();event.mockRestore();}
  },60000);
  it('keeps the original delays when half-rations makes an underfunded journey possible', async () => {
    localStorage.removeItem('aralia.travel.provisionRiskInfo.v1');
    const nav=vi.spyOn(navigation,'deriveNavDrift').mockReturnValue({lost:true,extraSeconds:86400,driftDirection:'north',cause:'wilds'});
    const event=vi.spyOn(events,'rollTripEvent').mockReturnValue(undefined);
    try {
      const travel=vi.fn();
      render(<MapPane worldSeed={seed} playerAtlasCellId={2016} partySize={2}
        provisionInventory={[createMockItem({id:'rations',quantity:1,weight:0}),createMockItem({id:'water-day',quantity:1,weight:0})]}
        onTileClick={travel} onClose={vi.fn()} allowTravel/>);
      fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
      expect(await screen.findByTestId('travel-provision-risk-info')).toBeVisible();
      fireEvent.click(screen.getByTestId('prov-risk-info-ack'));
      const rolls=nav.mock.calls.length;
      fireEvent.click(await screen.findByTestId('prov-half'));
      expect(travel).toHaveBeenCalledTimes(1);
      const meta=travel.mock.calls[0][3] as TravelMeta;
      expect(meta.navDrift?.extraSeconds).toBe(86400);
      expect(meta.provision).toMatchObject({rationsToSpend:1,waterToSpend:1,conditions:['fatigued']});
      expect(meta.provision?.remainderMinutes).toBeCloseTo(((meta.seconds+86400)/60)%1440,6);
      expect(nav).toHaveBeenCalledTimes(rolls);
    } finally {nav.mockRestore();event.mockRestore();}
  },60000);

  it('cannot buy another full route day after most of the carried supply day is already spent', async () => {
    localStorage.removeItem('aralia.travel.provisionRiskInfo.v1');
    const nav=vi.spyOn(navigation,'deriveNavDrift').mockReturnValue({lost:true,extraSeconds:86400,driftDirection:'north',cause:'wilds'});
    const event=vi.spyOn(events,'rollTripEvent').mockReturnValue(undefined);
    try {
      const travel=vi.fn();
      render(<MapPane worldSeed={seed} playerAtlasCellId={2016} partySize={1} travelMinutesRemainder={1400}
        provisionInventory={[createMockItem({id:'rations',quantity:1,weight:0}),createMockItem({id:'water-day',quantity:1,weight:0})]}
        onTileClick={travel} onClose={vi.fn()} allowTravel/>);
      fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
      expect(await screen.findByTestId('travel-provision-risk-info')).toBeVisible();
      fireEvent.click(screen.getByTestId('prov-risk-info-ack'));
      fireEvent.click(await screen.findByTestId('prov-push'));
      expect(travel).toHaveBeenCalledTimes(1);
      const meta=travel.mock.calls[0][3] as TravelMeta;
      // Only forty minutes remain paid. A route prefix must fit that budget;
      // the picked city's unreachable future delay cannot grant a free edge.
      expect(meta.seconds/60+1400).toBeLessThanOrEqual(1440);
      expect(meta.destinationCell?.cellId).not.toBe(2015);
      expect(meta.provision?.remainderMinutes).toBeCloseTo((1400+meta.seconds/60)%1440,6);
      expect(meta.navDrift).toBeUndefined();
    } finally {nav.mockRestore();event.mockRestore();}
  },60000);

  it('cancels without travel and explicitly commits the same reviewed route once',async()=>{
    const travel=vi.fn();
    const encounterRoll=vi.spyOn(travelEncounter,'rollTravelEncounter');
    render(<MapPane worldSeed={seed} playerAtlasCellId={2016} onTileClick={travel} onClose={vi.fn()} allowTravel/>);
    fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
    const review=await screen.findByTestId('world-journey-review');
    expect(review).toHaveTextContent('Journey to Oroten');
    expect(review).toHaveTextContent('Total travel time');
    // Compare the real encounter calculation with the rendered probability,
    // rather than treating the highest terrain rating as the trip's chance.
    expect(review).toHaveTextContent('Highest terrain danger');
    const chance=encounterRoll.mock.results.at(-1)?.value.chance;
    expect(chance).toBeTypeOf('number');
    expect(screen.getByTestId('journey-encounter-chance')).toHaveTextContent(`${(chance*100).toFixed(1)}%`);
    const firstText=review.textContent ?? '';
    expect(travel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Stay here'}));
    expect(screen.queryByTestId('world-journey-review')).toBeNull();
    encounterRoll.mockRestore();
    expect(travel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Pick Oroten'}));
    expect((await screen.findByTestId('world-journey-review')).textContent).toBe(firstText);
    fireEvent.click(screen.getByRole('button',{name:'Set out'}));
    expect(travel).toHaveBeenCalledTimes(1);
    const meta=travel.mock.calls[0][3] as TravelMeta;
    expect(meta.destinationCell).toMatchObject({cellId:2015,name:'Oroten'});
    expect(meta.routeLineage?.fromCellId).toBe(2016);
    expect(meta.routeLineage?.intendedCellId).toBe(2015);
    expect(meta.seconds).toBeGreaterThan(0);
    expect(screen.queryByTestId('world-journey-review')).toBeNull();
  },60000);

  it('invalidates a quote when route preference or accepted origin changes',async()=>{
    const travel=vi.fn(),close=vi.fn();
    const view=render(<MapPane worldSeed={seed} playerAtlasCellId={2016} onTileClick={travel} onClose={close} allowTravel/>);
    fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
    expect(await screen.findByTestId('world-journey-review')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Route preference'),{target:{value:'cautious'}});
    expect(screen.queryByTestId('world-journey-review')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Pick Oroten'}));
    expect(await screen.findByTestId('world-journey-review')).toHaveTextContent('Favor safer ground');
    view.rerender(<MapPane worldSeed={seed} playerAtlasCellId={2011} onTileClick={travel} onClose={close} allowTravel/>);
    expect(screen.queryByTestId('world-journey-review')).toBeNull();
    expect(travel).not.toHaveBeenCalled();
  },60000);

  it('retains the existing underprovisioned choice instead of offering a funded departure',async()=>{
    localStorage.removeItem('aralia.travel.provisionRiskInfo.v1');
    const travel=vi.fn();
    render(<MapPane worldSeed={seed} playerAtlasCellId={2016} partySize={1}
      travelMinutesRemainder={1400} onTileClick={travel} onClose={vi.fn()} allowTravel/>);
    fireEvent.click(await screen.findByRole('button',{name:'Pick Oroten'}));
    expect(await screen.findByTestId('travel-provision-risk-info')).toBeVisible();
    expect(screen.queryByTestId('world-journey-review')).toBeNull();
    expect(travel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('prov-risk-info-ack'));
    fireEvent.click(await screen.findByTestId('prov-turn-back'));
    expect(screen.queryByTestId('travel-provision-choice')).toBeNull();
    expect(travel).not.toHaveBeenCalled();
  },60000);
});
