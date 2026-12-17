import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GamePhase } from '../../../types';
import { initialGameState } from '../../../state/initialState';
import type { GameState } from '../../../types/state';

const h=vi.hoisted(()=>{
  let releaseImport!:()=>void;
  const importBarrier=new Promise<void>(resolve=>{releaseImport=resolve;});
  return {importBarrier,releaseImport,requiredImport:vi.fn(),generate:vi.fn(),dispose:vi.fn(),
    setPosition:vi.fn(),setMode:vi.fn(),dispatch:vi.fn(),state:null as GameState|null};
});

vi.mock('../createWorldGenClient',async()=>{
  h.requiredImport();
  await h.importBarrier;
  return {createWorldGenClient:()=>({generate:h.generate,dispose:h.dispose})};
});
vi.mock('../World3DScene',()=>({default:()=> <div data-testid="mounted-real-ground-scene" />}));
vi.mock('../InWorldHUD',()=>({default:()=> <div data-testid="world-hud" />}));
vi.mock('../../../hooks/useWorldViewMode',()=>({
  usePlayerWorldPos:()=>({setPosition:h.setPosition,position:null}),
  useWorldViewMode:()=>({setMode:h.setMode}),
}));
vi.mock('../../../state/GameContext',async(importOriginal)=>({
  ...await importOriginal<typeof import('../../../state/GameContext')>(),
  useGameState:()=>({state:h.state,dispatch:h.dispatch}),
}));

afterEach(()=>cleanup());

function state(cellId:number|null):GameState {
  return {...initialGameState,
    phase:GamePhase.PLAYING, isDevModeEnabled:false,
    worldSeed:17, currentLocationId:cellId===null?'never-entered':'cell_'+cellId,
    playerCell:cellId===null?null:{cellId,localeCoords:null},
    entry3DAnchor:null, gameTime:new Date('0351-01-05T12:00:00Z'),
  };
}

it('keeps a valid ordinary entry in preparation while the ground worker import has not loaded',async()=>{
  h.state=state(27);
  const Wrapper=(await import('../World3DWrapper')).default;
  render(<Wrapper entryPosition={{x:0,y:0,z:0}}/>);
  try{
    await waitFor(()=>expect(h.requiredImport).toHaveBeenCalledOnce(),{timeout:8000});
    expect(h.generate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mounted-real-ground-scene')).not.toBeInTheDocument();
    // Pending dependency is not a missing world or a pretense that generation
    // has reached a specific terrain progress stage.
    expect(screen.queryByText(/World data is not ready for 3D view/)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/preparing the 3D world/i);
  } finally { await act(async()=>h.releaseImport()); }
  await waitFor(()=>expect(h.generate).toHaveBeenCalledOnce(),{timeout:8000});
  expect(h.generate.mock.calls[0]?.[0]).toMatchObject({wfSeed:17,entryCellId:27});
  expect(screen.queryByTestId('mounted-real-ground-scene')).not.toBeInTheDocument();
},30000);

it('keeps the existing Open Map guidance when saved cell and anchor really are missing',async()=>{
  h.generate.mockClear();
  h.state=state(null);
  const Wrapper=(await import('../World3DWrapper')).default;
  render(<Wrapper entryPosition={{x:0,y:0,z:0}}/>);
  expect(await screen.findByText(/World data is not ready for 3D view\. Use Open Map/)).toBeInTheDocument();
  expect(screen.queryByText(/preparing the 3D world/i)).not.toBeInTheDocument();
  expect(h.generate).not.toHaveBeenCalled();
},30000);

