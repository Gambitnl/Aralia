/** Keep only the newest valid speech clip audible and release owned playback safely. */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAudio } from '../useAudio';

type AddMessageFn = (text: string, sender?: 'system' | 'player' | 'npc') => void;

interface FakeSource {
  buffer: unknown;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface FakeGain {
  connect: ReturnType<typeof vi.fn>;
  gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn> };
}

interface FakeContext {
  state: string;
  currentTime: number;
  destination: object;
  close: ReturnType<typeof vi.fn>;
  suspend: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  createBuffer: ReturnType<typeof vi.fn>;
  createBufferSource: ReturnType<typeof vi.fn>;
}

/** Mock Web Audio only: no browser playback, assets, or service calls. */
function createAudioFixture() {
  const sources: FakeSource[] = [];
  const gains: FakeGain[] = [];
  const contexts: FakeContext[] = [];
  const state = { failNextStart: false, failNextStop: false, failGain: false };

  class FakeGainNode {
    connect = vi.fn();
    gain = { value: 0, setValueAtTime: vi.fn() };
  }

  class FakeAudioContext {
    state = 'running';
    currentTime = 0;
    destination = {};
    close = vi.fn(async () => { this.state = 'closed'; });
    suspend = vi.fn(async () => { this.state = 'suspended'; });
    resume = vi.fn(async () => { this.state = 'running'; });
    createGain = vi.fn(() => {
      if (state.failGain) { state.failGain = false; throw new Error('gain unavailable'); }
      const gain = new FakeGainNode();
      gains.push(gain as unknown as FakeGain);
      return gain;
    });
    createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => ({
      channels, length, sampleRate, copyToChannel: vi.fn(),
    }));
    createBufferSource = vi.fn(() => {
      const source: FakeSource = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(() => {
          if (state.failNextStart) { state.failNextStart = false; throw new Error('start blocked'); }
        }),
        stop: vi.fn(() => {
          if (state.failNextStop) { state.failNextStop = false; throw new Error('already stopped'); }
        }),
        onended: null,
      };
      sources.push(source);
      return source;
    });
    constructor() { contexts.push(this as unknown as FakeContext); }
  }

  return { AudioContextMock: FakeAudioContext, sources, gains, contexts, state };
}

const pcm = (() => {
  const bytes = [0, 0, 1, 0];
  const binary = bytes.map(byte => String.fromCharCode(byte)).join('');
  return window.btoa(binary);
})();

describe('useAudio speech playback ownership', () => {
  let fixture: ReturnType<typeof createAudioFixture>;
  let addMessage: Mock<AddMessageFn>;

  beforeEach(() => {
    localStorage.clear();
    addMessage = vi.fn<AddMessageFn>();
    fixture = createAudioFixture();
    vi.stubGlobal('AudioContext', fixture.AudioContextMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const play = async (hook: { result: { current: ReturnType<typeof useAudio> } }, data = pcm) => {
    await act(async () => { await hook.result.current.playPcmAudio(data); });
  };

  it('plays one clip through the gain node and resolves before the clip ends', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    let resolved = false;

    await act(async () => {
      await hook.result.current.playPcmAudio(pcm).then(() => { resolved = true; });
    });

    expect(resolved).toBe(true);
    expect(fixture.contexts).toHaveLength(1);
    expect(fixture.gains).toHaveLength(1);
    expect(fixture.gains[0].connect).toHaveBeenCalledWith(fixture.contexts[0].destination);
    expect(fixture.gains[0].gain.value).toBe(1);
    expect(fixture.sources).toHaveLength(1);
    expect(fixture.sources[0].connect).toHaveBeenCalledWith(fixture.gains[0]);
    expect(fixture.sources[0].start).toHaveBeenCalledOnce();
    expect(fixture.sources[0].onended).toBeTypeOf('function');
    expect(fixture.sources[0].stop).not.toHaveBeenCalled();
  });

  it('replaces the audible clip and ignores a late ended event from the old one', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];

    await play(hook);
    const second = fixture.sources[1];

    expect(first.stop).toHaveBeenCalledOnce();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(second.start).toHaveBeenCalledOnce();
    expect(second.stop).not.toHaveBeenCalled();

    // The replaced clip's ended event arrives after its successor is already live.
    act(() => { first.onended?.(); });

    await play(hook);
    const third = fixture.sources[2];

    // The successor stayed current despite the old clip's ended event.
    expect(second.stop).toHaveBeenCalledOnce();
    expect(second.disconnect).toHaveBeenCalledOnce();
    expect(third.start).toHaveBeenCalledOnce();
    expect(first.stop).toHaveBeenCalledOnce();
  });

  it('clears the active handle when the current clip ends naturally', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];

    act(() => { first.onended?.(); });
    expect(first.disconnect).toHaveBeenCalledOnce();

    await play(hook);
    const second = fixture.sources[1];

    expect(first.stop).not.toHaveBeenCalled();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(second.start).toHaveBeenCalledOnce();
  });

  it('keeps the current clip when a newer payload fails to decode', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];

    await play(hook, '***not-base64***');

    expect(fixture.sources).toHaveLength(1);
    expect(first.stop).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('Error playing synthesized speech'), 'system');

    await play(hook);
    expect(fixture.sources).toHaveLength(2);
    expect(first.stop).toHaveBeenCalledOnce();
  });

  it('detaches a failed start and keeps the current clip playing', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];

    fixture.state.failNextStart = true;
    await play(hook);
    const failed = fixture.sources[1];

    expect(failed.start).toHaveBeenCalledOnce();
    expect(failed.disconnect).toHaveBeenCalledOnce();
    expect(failed.stop).not.toHaveBeenCalled();
    expect(first.stop).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('Error playing synthesized speech'), 'system');

    await play(hook);
    const third = fixture.sources[2];

    // The still-current first clip is the one replaced; the failed clip never was.
    expect(first.stop).toHaveBeenCalledOnce();
    expect(third.start).toHaveBeenCalledOnce();
  });

  it('treats throw-on-stop sources as detachable during replacement and cleanup', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];

    fixture.state.failNextStop = true;
    await play(hook);
    const second = fixture.sources[1];

    expect(first.stop).toHaveBeenCalledOnce();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(second.start).toHaveBeenCalledOnce();

    fixture.state.failNextStop = true;
    act(() => hook.result.current.cleanupAudioContext());

    expect(second.stop).toHaveBeenCalledOnce();
    expect(second.disconnect).toHaveBeenCalledOnce();
    expect(fixture.contexts[0].close).toHaveBeenCalledOnce();
  });

  it('stops and detaches owned playback on cleanup and keeps repeated cleanup safe', async () => {
    const hook = renderHook(() => useAudio(addMessage));
    await play(hook);
    const first = fixture.sources[0];
    const context = fixture.contexts[0];
    const lateEnded = first.onended;

    act(() => hook.result.current.cleanupAudioContext());

    expect(first.stop).toHaveBeenCalledOnce();
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(first.onended).toBeNull();

    act(() => hook.result.current.cleanupAudioContext());
    expect(first.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();

    await play(hook);
    const second = fixture.sources[1];
    expect(fixture.contexts).toHaveLength(2);
    expect(second.start).toHaveBeenCalledOnce();

    // A stale ended handler retained by a closed clip cannot clear newer playback.
    act(() => { lateEnded?.(); });
    await play(hook);
    const third = fixture.sources[2];

    expect(second.stop).toHaveBeenCalledOnce();
    expect(third.start).toHaveBeenCalledOnce();
  });

  it('preserves saved mute and volume behavior alongside ambient settings', async () => {
    localStorage.setItem('aralia_audio_settings', JSON.stringify({ volume: 0.4, isMuted: true, ambientVolume: 0.35 }));
    const hook = renderHook(() => useAudio(addMessage));

    await play(hook);
    expect(fixture.gains[0].gain.value).toBe(0);
    expect(fixture.sources[0].start).toHaveBeenCalledOnce();

    act(() => hook.result.current.toggleMute());
    expect(fixture.gains[0].gain.setValueAtTime).toHaveBeenLastCalledWith(0.4, 0);

    act(() => hook.result.current.setAmbientVolume(0.6));
    expect(JSON.parse(localStorage.getItem('aralia_audio_settings')!).ambientVolume).toBe(0.6);
    expect(fixture.gains[0].gain.value).toBe(0);
  });

  it('reports an unavailable AudioContext and still plays after it returns', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const hook = renderHook(() => useAudio(addMessage));

    await play(hook);
    expect(fixture.sources).toHaveLength(0);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('Audio playback not available'), 'system');

    vi.stubGlobal('AudioContext', fixture.AudioContextMock);
    await play(hook);
    expect(fixture.contexts).toHaveLength(1);
    expect(fixture.sources[0].start).toHaveBeenCalledOnce();
  });

  it('closes a partially built context when gain setup fails', async () => {
    fixture.state.failGain = true;
    const hook = renderHook(() => useAudio(addMessage));

    await play(hook);
    expect(fixture.contexts).toHaveLength(1);
    expect(fixture.contexts[0].close).toHaveBeenCalledOnce();
    expect(fixture.sources).toHaveLength(0);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('Audio playback not available'), 'system');

    await play(hook);
    expect(fixture.contexts).toHaveLength(2);
    expect(fixture.sources[0].start).toHaveBeenCalledOnce();
  });
});
