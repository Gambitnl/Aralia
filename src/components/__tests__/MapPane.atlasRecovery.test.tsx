import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import MapPane from '../MapPane';
import { buildAtlasSvgModel, type AtlasSvgModel } from '../Worldforge/atlasSvg';
import { getBridgeAtlas } from '../../systems/worldforge/bridge/legacySubmapBridge';
import { dungeonStatesForWorld } from '../../systems/worldforge/dungeon/world/dungeonStates';

const preparations=vi.hoisted(()=>({ async:vi.fn(), sync:vi.fn() }));

vi.mock('../Worldforge/responsiveAtlasPreparation',()=>({
  canPrepareResponsiveAtlasOffThread:()=>true,
  prepareResponsiveAtlas:preparations.async,
  prepareResponsiveAtlasOnCurrentThread:preparations.sync,
  responsiveAtlasPreparationKey:(seed:number, paths?:string[])=>seed+':'+(paths??[]).slice().sort().join('|'),
}));

it('retries the same timed-out atlas from the World Map without closing it, changing travel or using sync generation', async()=>{
  const failure=new Error('Atlas preparation timed out before both parts arrived.');
  let secondFailure!: (error: Error) => void;
  preparations.async.mockRejectedValueOnce(failure)
    .mockReturnValueOnce(new Promise((_,reject)=>{secondFailure=reject;}));
  const close=vi.fn(),travel=vi.fn();
  render(<MapPane worldSeed={42} clearedDungeonPaths={['same-site']}
    onClose={close} onTileClick={travel}/>);
  const retry=await screen.findByRole('button',{name:'Retry world atlas'});
  expect(screen.getByTestId('atlas-preparation-status')).toHaveTextContent(failure.message);
  fireEvent.click(retry);
  expect(screen.getByTestId('atlas-preparation-status')).toHaveTextContent('The map is still loading.');
  expect(screen.queryByRole('button',{name:'Retry world atlas'})).not.toBeInTheDocument();
  expect(preparations.async.mock.calls).toEqual([
    [{seed:42,clearedDungeonPaths:['same-site']}],
    [{seed:42,clearedDungeonPaths:['same-site']}],
  ]);
  await act(async()=>secondFailure(new Error('Retry worker could not start')));
  expect(screen.getByTestId('atlas-preparation-status')).toHaveTextContent('Retry worker could not start');
  expect(screen.getByRole('button',{name:'Retry world atlas'})).toBeInTheDocument();
  expect(preparations.sync).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(travel).not.toHaveBeenCalled();
});


vi.mock('../../systems/worldforge/dungeon/world/dungeonStates', async importOriginal => {
  const actual = await importOriginal<typeof import('../../systems/worldforge/dungeon/world/dungeonStates')>();
  return { ...actual, dungeonStatesForWorld: vi.fn(actual.dungeonStatesForWorld) };
});
vi.mock('../Worldforge/AtlasSvgView', () => ({
  default: ({ preparedModel }: { preparedModel?: AtlasSvgModel }) =>
    <div data-testid="prepared-atlas-renderer">{preparedModel ? 'Prepared map received' : 'Missing prepared map'}</div>,
}));

it('does not re-enumerate dungeon sites on the main thread if World Map already has its prepared model', async () => {
  const seed=42;
  const atlas=getBridgeAtlas(seed);
  const model=buildAtlasSvgModel(atlas);
  const enumerate=vi.mocked(dungeonStatesForWorld);
  enumerate.mockClear();
  preparations.async.mockResolvedValueOnce({atlas,model,transferProperties:{gridPrecipitation:[]}});
  const close=vi.fn(),travel=vi.fn();
  render(<MapPane worldSeed={seed} clearedDungeonPaths={[]} onClose={close} onTileClick={travel}/>);
  const view=await screen.findByTestId('prepared-atlas-renderer');
  expect(view).toHaveTextContent('Prepared map received');
  expect(travel).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(enumerate).not.toHaveBeenCalled();
});
