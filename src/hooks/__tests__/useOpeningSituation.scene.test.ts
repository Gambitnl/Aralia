import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useOpeningSituation } from '../useOpeningSituation';
import { createMockGameState } from '../../utils/core';
import { INITIAL_GAME_ENTRY_STATE, type OpeningSituation } from '../../systems/gameEntry/types';
import type { GameState } from '../../types';
import { useReducer } from 'react';
import type { AppAction } from '../../state/actionTypes';
import { gameEntryReducer } from '../../state/reducers/gameEntryReducer';

const SITUATION: OpeningSituation = {
  setting: { place: 'the docks', timeOfDay: 'dusk', weather: 'a cold drizzle' },
  predicament: 'A brawl spills out of a tavern into your path.',
  npcs: [{ id: 'sit-1', name: 'Mara', role: 'panicked sailor', disposition: 'wary', goal: 'to escape' }],
  openingLine: { speakerId: 'sit-1', text: 'You there — help me!' },
};

function generatingState(): GameState {
  const pc = { name: 'Hero', race: { name: 'Human' }, class: { name: 'Fighter' }, background: 'soldier' } as never;
  return createMockGameState({
    party: [pc],
    gameEntry: { ...INITIAL_GAME_ENTRY_STATE, status: 'generating' },
  });
}

describe('useOpeningSituation — opening scene illustration', () => {
  it('fires the scene request after resolving and dispatches SUCCESS with the url', async () => {
    const dispatched: Array<{ type: string; payload?: unknown }> = [];
    const dispatch = (a: { type: string; payload?: unknown }) => { dispatched.push(a); };
    const generate = vi.fn().mockResolvedValue(SITUATION);
    const generateScene = vi.fn().mockResolvedValue('assets/images/scenes/generated/opening_1.png');

    renderHook(() =>
      useOpeningSituation(generatingState(), dispatch as never, { generate, generateScene, enableScene: true }),
    );

    await waitFor(() => {
      expect(dispatched.some(a => a.type === 'SCENE_IMAGE_REQUEST_SUCCESS')).toBe(true);
    });

    const types = dispatched.map(a => a.type);
    // The situation resolves and the scene request is kicked off after it.
    expect(types).toContain('RESOLVE_OPENING_SITUATION');
    expect(types).toContain('SCENE_IMAGE_REQUEST_START');
    expect(types.indexOf('SCENE_IMAGE_REQUEST_START')).toBeGreaterThan(types.indexOf('RESOLVE_OPENING_SITUATION'));

    const success = dispatched.find(a => a.type === 'SCENE_IMAGE_REQUEST_SUCCESS') as { payload: { url: string } };
    expect(success.payload.url).toBe('assets/images/scenes/generated/opening_1.png');
    expect(generateScene).toHaveBeenCalledOnce();
  });

  it('dispatches SCENE_IMAGE_REQUEST_ERROR honestly when generation throws (no fallback)', async () => {
    const dispatched: Array<{ type: string; payload?: unknown }> = [];
    const dispatch = (a: { type: string; payload?: unknown }) => { dispatched.push(a); };
    const generate = vi.fn().mockResolvedValue(SITUATION);
    const generateScene = vi.fn().mockRejectedValue(new Error('local-only feature'));

    renderHook(() =>
      useOpeningSituation(generatingState(), dispatch as never, { generate, generateScene, enableScene: true }),
    );

    await waitFor(() => {
      expect(dispatched.some(a => a.type === 'SCENE_IMAGE_REQUEST_ERROR')).toBe(true);
    });

    const err = dispatched.find(a => a.type === 'SCENE_IMAGE_REQUEST_ERROR') as { payload: { error: string } };
    expect(err.payload.error).toContain('local-only');
  });

  it('does not request a scene when the feature is disabled', async () => {
    const dispatched: Array<{ type: string; payload?: unknown }> = [];
    const dispatch = (a: { type: string; payload?: unknown }) => { dispatched.push(a); };
    const generate = vi.fn().mockResolvedValue(SITUATION);
    const generateScene = vi.fn().mockResolvedValue('x');

    renderHook(() =>
      useOpeningSituation(generatingState(), dispatch as never, { generate, generateScene, enableScene: false }),
    );

    await waitFor(() => {
      expect(dispatched.some(a => a.type === 'RESOLVE_OPENING_SITUATION')).toBe(true);
    });

    expect(generateScene).not.toHaveBeenCalled();
    expect(dispatched.some(a => a.type === 'SCENE_IMAGE_REQUEST_START')).toBe(false);
  });

  it('ignores late generation results and errors once the player skips out of generating', async () => {
    let resolvePending!: (value: OpeningSituation) => void;
    let rejectSecond!: (error: Error) => void;
    const dispatched: Array<{ type: string; payload?: unknown }> = [];
    const dispatch = (a: { type: string; payload?: unknown }) => { dispatched.push(a); };

    const generateResolve = vi.fn().mockImplementation(
      () => new Promise<OpeningSituation>((resolve) => { resolvePending = resolve; }),
    );
    const first = renderHook(
      ({ state }) => useOpeningSituation(state, dispatch as never, { generate: generateResolve, enableScene: false }),
      { initialProps: { state: generatingState() } },
    );

    // Player skips before the model answers.
    first.rerender({ state: { ...generatingState(), gameEntry: INITIAL_GAME_ENTRY_STATE } });
    resolvePending(SITUATION);
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatched).toEqual([]);

    // Same guarantee if the abandoned model call rejects after the skip.
    const generateReject = vi.fn().mockImplementation(
      () => new Promise<OpeningSituation>((_, reject) => { rejectSecond = reject; }),
    );
    const second = renderHook(
      ({ state }) => useOpeningSituation(state, dispatch as never, { generate: generateReject, enableScene: false }),
      { initialProps: { state: generatingState() } },
    );

    second.rerender({ state: { ...generatingState(), gameEntry: INITIAL_GAME_ENTRY_STATE } });
    rejectSecond(new Error('late timeout'));
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatched).toEqual([]);
  });
});

function deferredScene() {
  let resolve!: (url: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((onResolve, onReject) => {resolve = onResolve; reject = onReject;});
  return { promise, resolve, reject };
}

function renderCommittedOpening(generateScene: (prompt: string) => Promise<string>) {
  const dispatched = vi.fn<(action: AppAction) => void>();
  const generate = vi.fn().mockResolvedValue(SITUATION);
  const hook = renderHook(() => {
    const [state, dispatch] = useReducer(
      (previous: GameState, action: AppAction) => ({...previous, ...gameEntryReducer(previous, action)}),
      generatingState(),
    );
    useOpeningSituation(state, action => {dispatched(action);dispatch(action);}, {generate,generateScene,enableScene:true});
    return {entry:state.gameEntry, dispatch};
  });
  return {...hook,dispatched};
}

describe('useOpeningSituation with a committed entry reducer', () => {
  it.each(['ready', 'error'] as const)('settles delayed scene result as %s after the narrative commits',async expected=>{
    const pending=deferredScene(),generateScene=vi.fn(()=>pending.promise);
    const opening=renderCommittedOpening(generateScene);
    await waitFor(()=>expect(opening.result.current.entry).toMatchObject({
      status:'in-situation',sceneImage:{status:'generating'},
    }));
    expect(generateScene).toHaveBeenCalledOnce();
    expect(opening.dispatched.mock.calls.map(([action])=>action.type)).toContain('START_CONVERSATION');
    await act(async()=>{
      if(expected==='ready')pending.resolve('assets/images/scenes/generated/opening_1.png');
      else pending.reject(new Error('Scene service unavailable.'));
    });
    expect(opening.result.current.entry).toMatchObject({
      status:'in-situation',sceneImage:expected==='ready'
        ?{status:'ready',url:'assets/images/scenes/generated/opening_1.png',error:null}
        :{status:'error',url:null,error:'Scene service unavailable.'},
    });
  });

  it('does not attach the first illustration to a newly committed opening',async()=>{
    const first=deferredScene(),second=deferredScene();
    const generateScene=vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const opening=renderCommittedOpening(generateScene);
    await waitFor(()=>expect(generateScene).toHaveBeenCalledTimes(1));
    act(()=>{
      opening.result.current.dispatch({type:'RESET_OPENING_SITUATION'});
      opening.result.current.dispatch({type:'BEGIN_OPENING_SITUATION'});
    });
    await waitFor(()=>expect(generateScene).toHaveBeenCalledTimes(2));
    await act(async()=>first.reject(new Error('Previous illustration failed.')));
    expect(opening.result.current.entry).toMatchObject({
      status:'in-situation',sceneImage:{status:'generating',url:null,error:null},
    });
    await act(async()=>second.resolve('assets/images/scenes/generated/current.png'));
    expect(opening.result.current.entry?.sceneImage?.url).toBe('assets/images/scenes/generated/current.png');
  });

  it.each(['reset','unmount'] as const)('ignores a pending illustration after %s',async exit=>{
    const pending=deferredScene(),opening=renderCommittedOpening(()=>pending.promise);
    await waitFor(()=>expect(opening.result.current.entry).toMatchObject({
      status:'in-situation',sceneImage:{status:'generating'},
    }));
    if(exit==='reset')act(()=>opening.result.current.dispatch({type:'RESET_OPENING_SITUATION'}));
    else opening.unmount();
    opening.dispatched.mockClear();
    await act(async()=>pending.resolve('assets/images/scenes/generated/stale.png'));
    expect(opening.dispatched).not.toHaveBeenCalled();
    if(exit==='reset')expect(opening.result.current.entry).toMatchObject({
      status:'idle',sceneImage:{status:'idle',url:null,error:null},
    });
  });
});
