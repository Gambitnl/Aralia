/** Check saved settings through the real control and useAudio hook. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioControlsContext } from '../../../context/AudioControlsContext';
import { useAudio } from '../../../hooks/useAudio';
import AmbientVolumeControl from '../AmbientVolumeControl';

function Harness() {
  const audio = useAudio(() => undefined);
  return <AudioControlsContext.Provider value={audio}><AmbientVolumeControl /></AudioControlsContext.Provider>;
}

describe('ambient volume control', () => {
  beforeEach(() => localStorage.removeItem('aralia_audio_settings'));
  afterEach(() => { cleanup(); localStorage.removeItem('aralia_audio_settings'); });
  it('keeps volume and mute after the owner unmounts and mounts again', () => {
    localStorage.setItem('aralia_audio_settings', JSON.stringify({ volume: 0.7, isMuted: false }));
    const view = render(<Harness />);
    expect((screen.getByRole('slider', { name: 'Ambient sound' }) as HTMLInputElement).value).toBe('0.35');
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0.61' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mute all sound' }));
    expect(JSON.parse(localStorage.getItem('aralia_audio_settings')!)).toEqual({
      volume: 0.7, isMuted: true, ambientVolume: 0.61,
    });
    view.unmount(); render(<Harness />);
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('0.61');
    expect(screen.getByRole('button', { name: 'Unmute all sound' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('keeps a zero ambient level when all sound is unmuted', () => {
    render(<Harness />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mute all sound' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unmute all sound' }));
    expect(JSON.parse(localStorage.getItem('aralia_audio_settings')!).ambientVolume).toBe(0);
  });
  it('does not show settings outside the App audio provider', () => {
    render(<AmbientVolumeControl />);
    expect(screen.queryByRole('slider')).toBeNull();
  });
});
