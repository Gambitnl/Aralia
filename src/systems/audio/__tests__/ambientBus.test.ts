/** Check player-input gating, travel races, fades, and audio resource release. */
import { describe, expect, it, vi } from 'vitest';
import { AmbientBus } from '../ambientBus';

function fixture() {
  const gains: ReturnType<typeof gain>[] = [];
  const sources: ReturnType<typeof source>[] = [];
  function gain() {
    return {
      gain: { value: 1, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() },
      connect: vi.fn(), disconnect: vi.fn(),
    };
  }
  function source() {
    return { buffer: null, loop: false, connect: vi.fn(), disconnect: vi.fn(),
      start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null };
  }
  const context = {
    currentTime: 10, state: 'suspended', destination: {},
    createGain: vi.fn(() => { const result = gain(); gains.push(result); return result; }),
    createBufferSource: vi.fn(() => { const result = source(); sources.push(result); return result; }),
    decodeAudioData: vi.fn(async () => ({} as AudioBuffer)),
    resume: vi.fn(async () => { context.state = 'running'; }),
    suspend: vi.fn(async () => { context.state = 'suspended'; }),
    close: vi.fn(async () => { context.state = 'closed'; }),
  };
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const load = vi.fn(async (_url: string) => new ArrayBuffer(4));
  const bus = new AmbientBus({ baseUrl: '/Aralia/', createContext, load });
  return { bus, context, createContext, load, sources, gains };
}
const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };

describe('ambient loop bus', () => {
  it('does not create, resume, or fetch audio before player input', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); f.bus.setVolume(0.2, false);
    await f.bus.setHidden(false); await settle();
    expect(f.createContext).not.toHaveBeenCalled();
    expect(f.load).not.toHaveBeenCalled();
    expect(f.bus.state.contextState).toBe('locked');
    await f.bus.unlock();
    expect(f.context.resume).toHaveBeenCalledOnce();
    expect(f.load).toHaveBeenCalledWith('/Aralia/assets/audio/ambient/forest.ogg');
    expect(f.sources[0].loop).toBe(true);
    expect(f.sources[0].start).toHaveBeenCalledWith(10);
  });

  it('fades old and new loops together and disconnects the ended source', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    f.context.currentTime = 13;
    f.bus.setFamily('plains'); await settle();
    expect(f.gains[2].gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 15.5);
    expect(f.gains[1].gain.setValueAtTime).toHaveBeenLastCalledWith(1, 13);
    expect(f.gains[1].gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 15.5);
    expect(f.sources[0].stop).toHaveBeenCalledWith(15.5);
    f.sources[0].onended?.();
    expect(f.sources[0].disconnect).toHaveBeenCalledOnce();
    expect(f.gains[1].disconnect).toHaveBeenCalledOnce();
  });

  it('starts a rapid reversal at the current fade level and reuses decoded buffers', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    f.context.currentTime = 11;
    f.bus.setFamily('plains'); await settle();
    expect(f.gains[1].gain.setValueAtTime).toHaveBeenLastCalledWith(0.4, 11);
    f.context.currentTime = 12;
    f.bus.setFamily('forest'); await settle();
    expect(f.gains[2].gain.setValueAtTime).toHaveBeenLastCalledWith(0.4, 12);
    expect(f.load).toHaveBeenCalledTimes(2);
    expect(f.context.decodeAudioData).toHaveBeenCalledTimes(2);
  });

  it('discards a load that finishes after a newer biome request', async () => {
    const f = fixture();
    let finish!: (bytes: ArrayBuffer) => void;
    f.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.bus.setFamily('forest'); const unlocked = f.bus.unlock(); await settle();
    f.bus.setFamily('cave'); await settle();
    finish(new ArrayBuffer(4)); await unlocked;
    expect(f.sources).toHaveLength(1);
    expect(f.bus.state.family).toBe('cave');
  });

  it('keeps the current loop on a failed load and permits a later retry', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    f.load.mockRejectedValueOnce(new Error('missing asset'));
    f.bus.setFamily('cave'); await settle();
    expect(f.bus.state.family).toBe('forest');
    expect(f.bus.state.error).toBe('missing asset');
    expect(f.sources[0].stop).not.toHaveBeenCalled();
    await f.bus.unlock();
    expect(f.bus.state.family).toBe('cave');
    expect(f.bus.state.error).toBeNull();
  });

  it('suspends for a hidden tab and applies the latest biome when visible', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    await f.bus.setHidden(true);
    f.bus.setFamily('cave'); await settle();
    expect(f.load).toHaveBeenCalledTimes(1);
    expect(f.context.suspend).toHaveBeenCalledOnce();
    await f.bus.setHidden(false);
    expect(f.bus.state.family).toBe('cave');
    expect(f.context.resume).toHaveBeenCalledTimes(2);
  });

  it('mutes the ambient master without replacing the loop', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    f.bus.setVolume(0.6, true);
    expect(f.gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.03);
    f.bus.setVolume(0.6, false);
    expect(f.gains[0].gain.setTargetAtTime).toHaveBeenLastCalledWith(0.6, 10, 0.03);
    expect(f.sources).toHaveLength(1);
  });

  it('fades to silence when play ends and releases resources on unmount', async () => {
    const f = fixture();
    f.bus.setFamily('forest'); await f.bus.unlock();
    f.bus.setFamily(null); await settle();
    expect(f.sources[0].stop).toHaveBeenCalledWith(12.5);
    expect(f.bus.state.family).toBeNull();
    await f.bus.dispose(); await f.bus.unlock();
    expect(f.sources[0].disconnect).toHaveBeenCalledOnce();
    expect(f.context.close).toHaveBeenCalledOnce();
    expect(f.createContext).toHaveBeenCalledOnce();
  });

  it('does not start a source if its load finishes after unmount', async () => {
    const f = fixture();
    let finish!: (bytes: ArrayBuffer) => void;
    f.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.bus.setFamily('forest'); const unlocked = f.bus.unlock(); await settle();
    await f.bus.dispose(); finish(new ArrayBuffer(4)); await unlocked;
    expect(f.sources).toHaveLength(0);
    expect(f.context.close).toHaveBeenCalledOnce();
  });
});
