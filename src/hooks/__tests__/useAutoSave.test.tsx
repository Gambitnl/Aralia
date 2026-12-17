import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { GamePhase, type GameState } from '../../types';
import { createMockGameState, createMockPlayerCharacter } from '../../utils/core/factories';
import { useAutoSave } from '../useAutoSave';
import {handleSaveGame} from '../actions/handleSystemAndUi';
import { publishSaveNotice } from '../../services/saveLoad/playSession';
import * as SaveLoadService from '../../services/saveLoadService';

/**
 * These tests prove the recovery clock around the game's existing auto-save.
 * They use the real checkpoint configuration but replace physical browser
 * storage with a spy, allowing minutes of game time to pass instantly without
 * writing test saves onto the user's machine.
 */

vi.mock('../../services/saveLoadService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/saveLoadService')>();
  return {
    ...actual,
    saveGame: vi.fn(async () => ({ success: true })),
  };
});

const saveGameMock = vi.mocked(SaveLoadService.saveGame);

// A real playing state needs a party member before any automatic protection is
// eligible. All unrelated systems keep their factory defaults.
const playingState = () => createMockGameState({
  phase: GamePhase.PLAYING,
  party: [createMockPlayerCharacter()],
  autoSaveEnabled: true,
  isLoading: false,
});

describe('useAutoSave checkpoint tiers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveGameMock.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([false, true])('clears only a recovered rolling save notice (newer warning: %s)', async (hasNewerWarning) => {
    const key = 'aralia_rpg_save_notice';
    const failure = 'Residents are still loading.';
    sessionStorage.removeItem(key);
    try {
      saveGameMock.mockResolvedValueOnce({ success: false, message: failure });
      renderHook(() => useAutoSave(playingState(), true));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(sessionStorage.getItem(key)).toContain(failure);

      // Same text, different source: even a matching message is not ours to clear.
      if (hasNewerWarning) publishSaveNotice(failure);
      const newerNotice = sessionStorage.getItem(key);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(sessionStorage.getItem(key)).toBe(hasNewerWarning ? newerNotice : null);
    } finally { sessionStorage.removeItem(key); }
  });

  it('lets an explicit Save Game finish without starting new periodic writes, but leaves safety writes active', async () => {
    const state=playingState();
    let finish!: (result: Awaited<ReturnType<typeof SaveLoadService.saveGame>>)=>void;
    saveGameMock.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const dispatch=vi.fn(), addMessage=vi.fn();
    // Deliberately keep props at the last committed playing state while
    // the manual action is pending, as before React publishes SET_LOADING.
    const manual=handleSaveGame({gameState:state,dispatch,addMessage});
    const rolling=()=>saveGameMock.mock.calls.filter(call=>call[3]?.displayName==='Auto-Save').length;
    const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
    try{
      renderHook(()=>useAutoSave(state,true));
      await act(async()=>{await vi.advanceTimersByTimeAsync(1);});
      expect(rolling()).toBe(1); // initial eligible snapshot is not periodic
      await act(async()=>{await vi.advanceTimersByTimeAsync(30_000);});
      expect(rolling()).toBe(1);
      await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));});
      expect(rolling()).toBe(2); // visibility flush is still protected
      await act(async()=>{await vi.advanceTimersByTimeAsync(30_000);});
      expect(rolling()).toBe(2);
      expect(saveGameMock.mock.calls.some(call=>call[1]==='aralia_rpg_checkpoint_1min')).toBe(true);
      await act(async()=>{finish({success:true});await manual;});
      await act(async()=>{await vi.advanceTimersByTimeAsync(10_000);});
      expect(rolling()).toBe(3);
      expect(addMessage).toHaveBeenCalledWith('Game Saved!', 'system');
    } finally {visibility.mockRestore();finish({success:true});await manual;}
  });

  // Every normal recovery horizon requests synchronous live resident capture;
  // exact options also prevent accidentally reverting to a lagging state-only save.
  it('writes the one-minute checkpoint when its recovery horizon becomes due', async () => {
    renderHook(() => useAutoSave(playingState(), true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(saveGameMock).toHaveBeenCalledWith(
      expect.objectContaining({ phase: GamePhase.PLAYING }),
      'aralia_rpg_checkpoint_1min',
      undefined,
      { displayName: '1 Minute Checkpoint', captureLiveResidents: true },
    );
    expect(saveGameMock).not.toHaveBeenCalledWith(
      expect.anything(),
      'aralia_rpg_checkpoint_5min',
      expect.anything(),
      expect.anything(),
    );
  });

  it('keeps every configured recovery horizon writing into its stable tier slot through one hour', async () => {
    renderHook(() => useAutoSave(playingState(), true));

    // Advance a full hour in one deterministic step. Each interval repeats at
    // its own cadence, but always reuses its tier key so the service overwrites
    // that recovery horizon instead of growing an unbounded save list.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });

    for (const tier of SaveLoadService.CHECKPOINT_TIERS) {
      const tierWrites = saveGameMock.mock.calls.filter(([, slotId]) => slotId === tier.slotKey);
      expect(tierWrites).toHaveLength(Math.floor(3_600 / tier.intervalSeconds));
      expect(tierWrites.every(([, slotId]) => slotId === tier.slotKey)).toBe(true);
      expect(tierWrites.at(-1)?.[3]).toEqual({ displayName: tier.displayLabel, captureLiveResidents: true });
    }
  });

  it('does not reset checkpoint time when ordinary game state changes and saves the latest state', async () => {
    let state = playingState();
    const { rerender } = renderHook(() => useAutoSave(state, true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    // Exploration produces frequent state objects. The tier clock must continue
    // across those rerenders while its eventual snapshot uses the newest state.
    state = { ...state, gold: 777 };
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    const oneMinuteWrite = saveGameMock.mock.calls.find(([, slotId]) => slotId === 'aralia_rpg_checkpoint_1min');
    expect(oneMinuteWrite?.[0]).toEqual(expect.objectContaining({ gold: 777 }));
  });

  it('does not create checkpoints when automatic saving is disabled', async () => {
    renderHook(() => useAutoSave(playingState(), false));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });

    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('keeps a stable ten-second rolling cadence while the world clock ticks every second', async () => {
    // Frequent clock state replacement should not restart the persistence timer.
    let state = playingState();
    const { rerender } = renderHook(() => useAutoSave(state, true));

    for (let second = 1; second <= 30; second += 1) {
      state = { ...state, gameTime: new Date(second * 1000) };
      rerender();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }

    // The first checkpoint is immediate, followed by one write per ten seconds.
    const rollingWrites = saveGameMock.mock.calls.filter(
      ([, slotId]) => slotId === SaveLoadService.AUTO_SAVE_SLOT_KEY,
    );
    expect(rollingWrites).toHaveLength(4);
    expect(rollingWrites.map(([, , , options]) => options)).toEqual([
      { displayName: 'Auto-Save', isAutoSave: true, captureLiveResidents: true },
      { displayName: 'Auto-Save', isAutoSave: true, captureLiveResidents: true },
      { displayName: 'Auto-Save', isAutoSave: true, captureLiveResidents: true },
      { displayName: 'Auto-Save', isAutoSave: true, captureLiveResidents: true },
    ]);
    expect(rollingWrites.at(-1)?.[0]).toEqual(expect.objectContaining({ gameTime: new Date(30_000) }));
  });

  it('preserves the one-shot pre-combat checkpoint without rolling writes during combat', async () => {
    let finishFirstSave!: (result: Awaited<ReturnType<typeof SaveLoadService.saveGame>>) => void;
    saveGameMock.mockImplementationOnce(() => new Promise((resolve) => {
      finishFirstSave = resolve;
    }));

    let state = playingState();
    const { rerender } = renderHook(() => useAutoSave(state, true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    state = { ...state, phase: GamePhase.COMBAT };
    rerender();

    expect(saveGameMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishFirstSave({ success: true, message: 'saved', diceSaveCounter: 0 });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveGameMock).toHaveBeenCalledWith(
      expect.objectContaining({ phase: GamePhase.COMBAT }),
      SaveLoadService.AUTO_SAVE_SLOT_KEY,
      undefined,
      { displayName: 'Pre-Combat Checkpoint', isAutoSave: true, captureLiveResidents: true },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(saveGameMock.mock.calls.filter(([, slotId]) => slotId === SaveLoadService.AUTO_SAVE_SLOT_KEY))
      .toHaveLength(2);
    expect(saveGameMock.mock.calls.filter(([, slotId]) => slotId !== SaveLoadService.AUTO_SAVE_SLOT_KEY))
      .toHaveLength(0);
  });

  it('stops checkpoint timers when the player leaves exploration', async () => {
    let state = playingState();
    const { rerender } = renderHook(() => useAutoSave(state, true));

    state = { ...state, phase: GamePhase.MAIN_MENU };
    rerender();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });

    expect(saveGameMock).not.toHaveBeenCalled();
  });

  it('waits until the opening situation gate finishes before auto-saving', async () => {
    let state: GameState = {
      ...playingState(),
      gameEntry: {
        status: 'generating' as const,
        situation: null,
        sceneImage: { status: 'idle' as const, url: null, error: null },
        error: null,
      },
    };
    const { rerender } = renderHook(() => useAutoSave(state, true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(saveGameMock).not.toHaveBeenCalled();

    const prevEntry = state.gameEntry ?? { status: 'idle' as const, situation: null, error: null, sceneImage: { status: 'idle' as const, url: null, error: null } };
    state = {
      ...state,
      gameEntry: { ...prevEntry, status: 'model-unavailable', error: 'offline' },
    };
    rerender();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(saveGameMock).not.toHaveBeenCalled();

    // Once the player skips or enters the world, normal auto-saving begins.
    state = {
      ...state,
      gameEntry: { ...prevEntry, status: 'idle', error: null },
    };
    rerender();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(saveGameMock).toHaveBeenCalledTimes(1);
  });
});
