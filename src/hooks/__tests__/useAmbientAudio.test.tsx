/** Check trusted input, settings updates, and listener cleanup around the bus. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useAmbientAudio } from '../useAmbientAudio';

const mock = vi.hoisted(() => {
  const state = { family: null, file: null, volume: 0.35, contextState: 'locked', error: null };
  const bus = { state, unlock: vi.fn(async () => { state.contextState = 'running'; }),
    setFamily: vi.fn(), setVolume: vi.fn(), setHidden: vi.fn(async () => undefined), dispose: vi.fn(async () => undefined) };
  const create = vi.fn(function () { return bus; });
  return { bus, create };
});
vi.mock('../../systems/audio/ambientBus', () => ({ AmbientBus: mock.create }));

describe('ambient audio ownership', () => {
  beforeEach(() => { vi.clearAllMocks(); mock.bus.state.contextState = 'locked'; });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('waits for trusted input and removes the input handlers after unlock', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    renderHook(() => useAmbientAudio('forest_temperate', { ambientVolume: 0.4, isMuted: false }));
    expect(mock.bus.unlock).not.toHaveBeenCalled();
    const input = add.mock.calls.find(call => call[0] === 'pointerdown')![1] as EventListener;
    await act(async () => { input({ isTrusted: false } as Event); });
    expect(mock.bus.unlock).not.toHaveBeenCalled();
    // This is the listener's trusted branch, not browser autoplay proof.
    await act(async () => { input({ isTrusted: true } as Event); });
    expect(mock.bus.unlock).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('pointerdown', input, true);
    expect(remove).toHaveBeenCalledWith('keydown', input, true);
  });

  it('updates biome and saved settings without creating another bus', () => {
    const hook = renderHook(({ biome, volume, muted }) => useAmbientAudio(biome, { ambientVolume: volume, isMuted: muted }),
      { initialProps: { biome: 'forest_temperate', volume: 0.4, muted: false } });
    expect(mock.bus.setFamily).toHaveBeenLastCalledWith('forest');
    hook.rerender({ biome: 'cave', volume: 0.2, muted: true });
    expect(mock.create).toHaveBeenCalledOnce();
    expect(mock.bus.setFamily).toHaveBeenLastCalledWith('cave');
    expect(mock.bus.setVolume).toHaveBeenLastCalledWith(0.2, true);
  });

  it('disposes the bus and removes visibility and input listeners on unmount', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const hook = renderHook(() => useAmbientAudio('plains', { ambientVolume: 0.3, isMuted: false }));
    hook.unmount();
    expect(mock.bus.dispose).toHaveBeenCalledOnce();
    for (const event of ['pointerdown', 'keydown', 'visibilitychange']) {
      const installed = add.mock.calls.find(call => call[0] === event)!;
      expect(remove).toHaveBeenCalledWith(...installed);
    }
  });

  it('creates no player while disabled', () => {
    renderHook(() => useAmbientAudio('forest_temperate', { ambientVolume: 0.4, isMuted: false }, false));
    expect(mock.create).not.toHaveBeenCalled();
  });
});
