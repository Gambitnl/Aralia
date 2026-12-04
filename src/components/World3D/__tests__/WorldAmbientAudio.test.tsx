/** Check that live foot updates and dungeon entry select the sound biome. */
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioControlsContext } from '../../../context/AudioControlsContext';
import WorldAmbientAudio from '../WorldAmbientAudio';

const scene = vi.hoisted(() => ({
  ground: null as null | { ground: { cols: number; rows: number; biomeIds: string[] } },
  foot: null as null | { x: number; z: number },
  groundListeners: new Set<() => void>(), footListeners: new Set<() => void>(), audio: vi.fn(),
}));
vi.mock('../../../hooks/useAmbientAudio', () => ({ useAmbientAudio: scene.audio }));
vi.mock('../water/worldGroundHook', () => ({
  getWorldGround: () => scene.ground, getWorldPlayer: () => scene.foot,
  onWorldGround: (fn: () => void) => { scene.groundListeners.add(fn); return () => { scene.groundListeners.delete(fn); }; },
  onWorldPlayer: (fn: () => void) => { scene.footListeners.add(fn); return () => { scene.footListeners.delete(fn); }; },
}));
const settings = { ambientVolume: 0.4, isMuted: false, setAmbientVolume: vi.fn(), toggleMute: vi.fn() };
const view = (underground = false) => <AudioControlsContext.Provider value={settings}>
  <WorldAmbientAudio fallbackBiomeId="plains" underground={underground} />
</AudioControlsContext.Provider>;

describe('world ambient biome source', () => {
  beforeEach(() => { scene.ground = null; scene.foot = null; scene.audio.mockClear(); });
  afterEach(cleanup);
  it('follows scene foot updates while the retained entry biome stays plains', () => {
    const mounted = render(view());
    expect(scene.audio).toHaveBeenLastCalledWith('plains', settings, true);
    act(() => {
      scene.ground = { ground: { cols: 2, rows: 1, biomeIds: ['plains', 'forest_temperate'] } };
      scene.foot = { x: 1.524, z: 0 };
      scene.groundListeners.forEach(fn => fn());
    });
    expect(scene.audio).toHaveBeenLastCalledWith('forest_temperate', settings, true);
    act(() => { scene.foot = { x: 0, z: 0 }; scene.footListeners.forEach(fn => fn()); });
    expect(scene.audio).toHaveBeenLastCalledWith('plains', settings, true);
    mounted.unmount();
    expect(scene.footListeners.size).toBe(0); expect(scene.groundListeners.size).toBe(0);
  });
  it('uses cave sound during underground entry and returns to the actual surface on exit', () => {
    scene.ground = { ground: { cols: 1, rows: 1, biomeIds: ['forest_temperate'] } };
    scene.foot = { x: 0, z: 0 };
    const mounted = render(view());
    expect(scene.audio).toHaveBeenLastCalledWith('forest_temperate', settings, true);
    mounted.rerender(view(true));
    expect(scene.audio).toHaveBeenLastCalledWith('cave', settings, true);
    expect(scene.footListeners.size).toBe(0);
    mounted.rerender(view());
    expect(scene.audio).toHaveBeenLastCalledWith('forest_temperate', settings, true);
  });
  it('creates no feed listeners or player outside the App audio provider', () => {
    render(<WorldAmbientAudio fallbackBiomeId="plains" />);
    expect(scene.audio).toHaveBeenLastCalledWith('plains', expect.anything(), false);
    expect(scene.footListeners.size).toBe(0); expect(scene.groundListeners.size).toBe(0);
  });
});
