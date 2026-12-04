import React from 'react';
import {describe,it,expect,vi} from 'vitest';
import {fireEvent,render,screen} from '@testing-library/react';
import StateViewer from '../StateViewer';
import type {GameState} from '../../../types';

describe('bounded root state inspection',()=>{
  it('keeps accepted feet as the opening query',()=>{
    render(<StateViewer state={{playerGroundPos:{xM:455.5},gold:25} as unknown as GameState}/>);
    fireEvent.click(screen.getByRole('button',{name:/State Inspector/}));
    expect(screen.getByRole('textbox')).toHaveValue('playerGroundPos');
    expect(screen.getByText(/"xM": 455.5/)).toBeVisible();
  });

  it('clears to field names without traversing a large or unsafe world value',()=>{
    const state={playerGroundPos:{xM:455.5},gold:25};
    const hugeRead=vi.fn(()=>{throw Error('The root browser must not serialize the world');});
    Object.defineProperty(state,'hugeWorld',{enumerable:true,get:hugeRead});
    render(<StateViewer state={state as unknown as GameState}/>);
    fireEvent.click(screen.getByRole('button',{name:/State Inspector/}));
    fireEvent.click(screen.getByRole('button',{name:'Clear'}));
    expect(hugeRead).not.toHaveBeenCalled();
    expect(screen.getByRole('button',{name:'Inspect hugeWorld'})).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'Inspect gold'}));
    expect(screen.getByRole('textbox')).toHaveValue('gold');
    expect(screen.getByText('25')).toBeVisible();
  });

  it('copies an explicitly labeled root field list and preserves exact selected values',()=>{
    const writeText=vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    render(<StateViewer state={{playerGroundPos:{xM:455.5},gold:25} as unknown as GameState}/>);
    fireEvent.click(screen.getByRole('button',{name:/State Inspector/}));
    fireEvent.click(screen.getByRole('button',{name:'Clear'}));
    fireEvent.click(screen.getByRole('button',{name:'Copy field list'}));
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(['gold','playerGroundPos']);
    fireEvent.click(screen.getByRole('button',{name:'Inspect playerGroundPos'}));
    fireEvent.click(screen.getByRole('button',{name:'Copy to Clipboard'}));
    expect(JSON.parse(writeText.mock.calls[1][0])).toEqual({xM:455.5});
  });
});
