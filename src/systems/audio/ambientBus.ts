/**
 * Play and fade the approved biome loops on a separate volume bus.
 * The owner must call unlock() from a player input. Construction, biome changes,
 * and volume changes create no audio context and fetch no files before input.
 * Speech playback keeps its existing context and volume control.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 20:59:44
 * Dependents: None (Orphan)
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { ambientLoopUrl, type AmbientFamily } from './ambientBiomes';

export interface AmbientBusState {
  family: AmbientFamily | null;
  file: string | null;
  volume: number;
  contextState: AudioContextState | 'locked';
  error: string | null;
}

interface Track {
  source: AudioBufferSourceNode;
  gain: GainNode;
  from: number;
  to: number;
  start: number;
  end: number;
}

interface AmbientBusOptions {
  baseUrl: string;
  createContext?: () => AudioContext;
  load?: (url: string) => Promise<ArrayBuffer>;
  changed?: (state: AmbientBusState) => void;
  fadeSeconds?: number;
}

export class AmbientBus {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private desired: AmbientFamily | null = null;
  private current: { family: AmbientFamily; track: Track } | null = null;
  private tracks = new Set<Track>();
  private buffers = new Map<AmbientFamily, Promise<AudioBuffer>>();
  private version = 0;
  private volume = 0.35;
  private muted = false;
  private hidden = false;
  private disposed = false;
  private error: string | null = null;

  constructor(private readonly options: AmbientBusOptions) {}

  get state(): AmbientBusState {
    return {
      family: this.current?.family ?? null,
      file: this.current ? `${this.current.family}.ogg` : null,
      volume: this.muted ? 0 : this.volume,
      contextState: this.context?.state ?? 'locked',
      error: this.error,
    };
  }

  private publish() { this.options.changed?.(this.state); }

  setVolume(volume: number, muted: boolean) {
    this.volume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
    this.muted = muted;
    if (this.context && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.context.currentTime, 0.03);
    }
    this.publish();
  }

  async unlock(): Promise<void> {
    if (this.disposed) return;
    try {
      if (!this.context) {
        this.context = (this.options.createContext ?? (() => new AudioContext()))();
        this.master = this.context.createGain();
        this.master.gain.value = this.muted ? 0 : this.volume;
        this.master.connect(this.context.destination);
      }
      if (!this.hidden && this.context.state === 'suspended') await this.context.resume();
      if (this.disposed) return;
      this.publish();
      await this.apply();
    } catch (error) { this.report(error); }
  }

  setFamily(family: AmbientFamily | null) {
    if (this.disposed || family === this.desired) return;
    this.desired = family;
    this.version++;
    void this.apply();
  }

  async setHidden(hidden: boolean) {
    this.hidden = hidden;
    if (!this.context || this.disposed) return;
    try {
      if (hidden && this.context.state === 'running') await this.context.suspend();
      if (!hidden && this.context.state === 'suspended') await this.context.resume();
      if (!this.disposed) { this.publish(); await this.apply(); }
    } catch (error) { this.report(error); }
  }

  private report(error: unknown) {
    if (this.disposed) return;
    this.error = error instanceof Error ? error.message : String(error);
    this.publish();
  }

  private async buffer(family: AmbientFamily, context: AudioContext) {
    let pending = this.buffers.get(family);
    if (!pending) {
      const load = this.options.load ?? (async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Ambient loop load failed: ${response.status} ${url}`);
        return response.arrayBuffer();
      });
      pending = load(ambientLoopUrl(family, this.options.baseUrl))
        .then(bytes => context.decodeAudioData(bytes));
      this.buffers.set(family, pending);
      // A failed load must allow a later input to retry it.
      void pending.catch(() => { if (this.buffers.get(family) === pending) this.buffers.delete(family); });
    }
    return pending;
  }

  private fadeOut(track: Track, now: number, duration: number) {
    const fraction = track.end <= track.start ? 1 : Math.max(0, Math.min(1, (now - track.start) / (track.end - track.start)));
    const level = track.from + (track.to - track.from) * fraction;
    track.gain.gain.cancelScheduledValues(now);
    track.gain.gain.setValueAtTime(level, now);
    track.gain.gain.linearRampToValueAtTime(0, now + duration);
    track.from = level; track.to = 0; track.start = now; track.end = now + duration;
    track.source.stop(now + duration);
  }

  private async apply() {
    const context = this.context, family = this.desired, version = this.version;
    if (!context || !this.master || this.disposed || this.hidden) return;
    if (family === this.current?.family) return;
    const duration = this.options.fadeSeconds ?? 2.5;
    if (!family) {
      if (this.current) this.fadeOut(this.current.track, context.currentTime, duration);
      this.current = null;
      this.publish();
      return;
    }
    try {
      const buffer = await this.buffer(family, context);
      // Slow fetches may complete after travel, a tab change, or unmount.
      if (this.disposed || this.hidden || version !== this.version || family === this.current?.family) return;
      const now = context.currentTime;
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = true;
      source.connect(gain); gain.connect(this.master);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + duration);
      const track: Track = { source, gain, from: 0, to: 1, start: now, end: now + duration };
      this.tracks.add(track);
      source.onended = () => { source.disconnect(); gain.disconnect(); this.tracks.delete(track); };
      source.start(now);
      if (this.current) this.fadeOut(this.current.track, now, duration);
      this.current = { family, track };
      this.error = null;
      this.publish();
    } catch (error) { if (version === this.version) this.report(error); }
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.version++;
    for (const track of this.tracks) {
      track.source.onended = null;
      try { track.source.stop(); } catch { /* An ended source needs no further stop. */ }
      track.source.disconnect(); track.gain.disconnect();
    }
    this.tracks.clear(); this.buffers.clear(); this.current = null;
    this.master?.disconnect();
    if (this.context && this.context.state !== 'closed') await this.context.close();
  }
}
