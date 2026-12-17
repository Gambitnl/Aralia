import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CompanionPreparationChoices } from '../CompanionPreparationChoices';
import { createMockGameState } from '@/utils/core';
import { COMPANIONS } from '@/data/companions';
import { ITEMS } from '@/constants';
import { companionReducer } from '@/state/reducers/companionReducer';

const state = () => createMockGameState({
  companions: { elara_vance: COMPANIONS.elara_vance }, metNpcIds: ['elara_vance'], currentLocationActiveDynamicNpcIds: ['elara_vance'],
  activeConversation: { id: 'elara-talk', participants: ['elara_vance'], messages: [], startedAt: 1, isPlayerTurn: true, pendingResponse: false },
});
describe('authored companion preparation controls', () => {
  it('submits an explicit authored choice without free-text intent or an automatic gift', () => {
    const dispatch = vi.fn();
    render(<CompanionPreparationChoices state={state()} dispatch={dispatch} disabled={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask how her preparations are going' }));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'COMPANION_PREPARATION_CHOICE', payload: { companionId: 'elara_vance', choice: 'ask' } });
  });
  it('locks authored choices while the existing conversation is resolving an action', () => {
    render(<CompanionPreparationChoices state={state()} dispatch={vi.fn()} disabled />);
    expect(screen.getByRole('button')).toBeDisabled();
  });
  it('shows contained water as carried but only enables loose-stock handover', () => {
    let promised = state();
    for(const choice of ['ask','promise'] as const) {
      promised = {...promised,...companionReducer(promised,{type:'COMPANION_PREPARATION_CHOICE',payload:{companionId:'elara_vance',choice}})};
    }
    const dispatch=vi.fn();
    const vessel={...ITEMS.waterskin,waterCapacityGallons:4,containedWater:{gallons:4}};
    const withLoose=(amount:number)=>({...promised,inventory:[{...ITEMS.rations,quantity:5},vessel,{...ITEMS['water-day'],quantity:amount}]});
    const {rerender}=render(<CompanionPreparationChoices state={withLoose(0)} dispatch={dispatch} disabled={false}/>);
    const gift=()=>screen.getByRole('button',{name:'Give Elara 2 rations and 2 water-days'});
    expect(gift()).toBeDisabled();
    expect(screen.getByText(/You carry 5 rations and 2 water-days/)).toBeInTheDocument();
    expect(screen.getByText(/0 loose water-days ready to give/)).toHaveTextContent(/water still in vessels/i);
    rerender(<CompanionPreparationChoices state={withLoose(1)} dispatch={dispatch} disabled={false}/>);
    expect(gift()).toBeDisabled();
    fireEvent.click(gift());
    expect(dispatch).not.toHaveBeenCalled();
    rerender(<CompanionPreparationChoices state={withLoose(3)} dispatch={dispatch} disabled={false}/>);
    expect(gift()).toBeEnabled();
    expect(screen.getByText(/3 loose water-days ready to give/)).toBeInTheDocument();
    fireEvent.click(gift());
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({type:'COMPANION_PREPARATION_CHOICE',payload:{companionId:'elara_vance',choice:'deliver'}});
  });
});
