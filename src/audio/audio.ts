/** Public audio facade: owns the AudioContext, the mix graph, music playback and frame-rate independent updates. */
import {
  loadNoise, PlayerEngine, RivalEngines, type EngineState, type ListenerState, type RivalState,
} from './engine.ts';
import { renderTrack, type Track, type TrackName } from './music.ts';
import { SfxPlayer, type SfxName } from './sfx.ts';
import { ceilingCurve, filterNode, gainNode, lerp, nextTask, SAMPLE_RATE, shaperNode, Smooth } from './synth.ts';

export type { EngineState, ListenerState, RivalState, SfxName };

/** Parameter updates run at this rate at most; smoothing makes faster calls inaudible and only cost CPU. */
const CONTROL_INTERVAL = 1 / 125;
const UNLOCK_TIMEOUT_MS = 400;

const MUSIC_LEVEL = 0.84;
const ENGINE_LEVEL = 1.3;
const RIVAL_LEVEL = 1.7;

const DUCK: Partial<Record<SfxName, number>> = { boost: 0.7, finalLap: 0.55, finish: 0.45, wrecked: 0.4, go: 0.75, lap: 0.8 };

const unit = (v: number): number => (v > 0 ? Math.min(v, 1) : 0);
/** Squared taper, so a linear slider feels linear to the ear. */
const taper = (v: number): number => unit(v) ** 2;

interface MusicVoice {
  track: TrackName;
  gain: GainNode;
  sources: AudioBufferSourceNode[];
  layer: Smooth | null;
  tone: Smooth;
}

interface Mix {
  ctx: AudioContext;
  engine: PlayerEngine;
  rivals: RivalEngines;
  sfx: SfxPlayer;
  musicIn: AudioNode;
  musicDuck: AudioParam;
  master: Smooth;
  music: Smooth;
  sfxVolume: Smooth;
  worldGate: Smooth;
  pauseTone: Smooth;
  pauseLevel: Smooth;
}

function buildMix(ctx: AudioContext): Mix {
  const ceiling = shaperNode(ctx, ceilingCurve(0.8, 0.97), ctx.destination);
  // Undoes the automatic make-up gain browsers apply for this threshold and ratio.
  const trim = gainNode(ctx, 10 ** (-1.71 / 20), ceiling);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.ratio.value = 20;
  limiter.knee.value = 0;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.09;
  limiter.connect(trim);
  const master = gainNode(ctx, 0, filterNode(ctx, 'highpass', 22, 0.7, limiter));

  const music = gainNode(ctx, 0, master);
  const duck = gainNode(ctx, 1, music);
  const pauseLevel = gainNode(ctx, 1, duck);
  const pauseTone = filterNode(ctx, 'lowpass', 20000, 0.6, pauseLevel);

  const sfx = gainNode(ctx, 0, master);
  const world = gainNode(ctx, 1, sfx);
  const tunnelBus = gainNode(ctx, 1);
  const noise = loadNoise();
  return {
    ctx,
    engine: new PlayerEngine(ctx, noise, gainNode(ctx, ENGINE_LEVEL, world), tunnelBus),
    rivals: new RivalEngines(ctx, noise, gainNode(ctx, RIVAL_LEVEL, world, tunnelBus)),
    sfx: new SfxPlayer(ctx, noise, world, sfx),
    musicIn: gainNode(ctx, MUSIC_LEVEL, pauseTone),
    musicDuck: duck.gain,
    master: new Smooth(master.gain, 0, 0.03),
    music: new Smooth(music.gain, 0, 0.03),
    sfxVolume: new Smooth(sfx.gain, 0, 0.03),
    worldGate: new Smooth(world.gain, 1, 0.03),
    pauseTone: new Smooth(pauseTone.frequency, 20000, 0.07),
    pauseLevel: new Smooth(pauseLevel.gain, 1, 0.07),
  };
}

export class GameAudio {
  private mix: Mix | null = null;
  private failed = false;
  private readonly tracks: Partial<Record<TrackName, Track>> = {};
  private wanted: TrackName | 'none' = 'none';
  private wantedFade = 0.8;
  private voice: MusicVoice | null = null;
  private volumes = { master: 1, music: 1, sfx: 1 };
  private intensity = 0;
  private paused = false;
  private sinceControl = 1;

  constructor() {
    if (typeof OfflineAudioContext === 'undefined') return;
    // Rendering needs no user gesture, so music is usually ready before the first click.
    setTimeout(() => void this.renderAll(), 0);
    document.addEventListener('visibilitychange', () => this.followVisibility());
  }

  get ready(): boolean {
    return this.mix?.ctx.state === 'running';
  }

  async unlock(): Promise<void> {
    if (this.failed || typeof AudioContext === 'undefined') return;
    try {
      if (!this.mix) {
        this.mix = buildMix(new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' }));
        this.applyVolumes();
        this.applyPause();
        this.startWanted();
      }
      const { ctx } = this.mix;
      if (ctx.state === 'running') return;
      // Without a user gesture resume() stays pending forever, and callers should not hang on it.
      await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, UNLOCK_TIMEOUT_MS))]);
    } catch (error) {
      this.failed = !this.mix;
      console.warn('Audio unavailable', error);
    }
  }

  setVolumes(v: { master: number; music: number; sfx: number }): void {
    this.volumes = { master: v.master, music: v.music, sfx: v.sfx };
    this.applyVolumes();
  }

  update(dt: number, engine: EngineState | null, rivals: RivalState[], listener: ListenerState | null): void {
    const { mix } = this;
    if (!mix) return;
    this.sinceControl += dt > 0 ? dt : 0;
    if (this.sinceControl < CONTROL_INTERVAL) return;
    this.sinceControl %= CONTROL_INTERVAL;
    const now = mix.ctx.currentTime;
    mix.engine.update(engine, now);
    mix.rivals.update(rivals, listener, now);
  }

  play(name: SfxName, opts?: { intensity?: number; pan?: number }): void {
    const { mix } = this;
    // A suspended context would queue the sound and fire it, stale, on resume.
    if (!mix || (mix.ctx.state !== 'running' && name !== 'rechargeLoopStop')) return;
    mix.sfx.play(name, opts?.intensity ?? 1, opts?.pan ?? 0);
    const duck = DUCK[name];
    if (duck !== undefined) {
      const now = mix.ctx.currentTime;
      mix.musicDuck.cancelScheduledValues(now);
      mix.musicDuck.setTargetAtTime(duck, now, 0.02);
      mix.musicDuck.setTargetAtTime(1, now + (name === 'boost' || name === 'lap' ? 0.3 : 0.9), 0.25);
    }
  }

  setMusic(track: 'menu' | 'race' | 'results' | 'none', fadeSeconds = 0.8): void {
    if (track === this.wanted) return;
    this.wanted = track;
    this.wantedFade = fadeSeconds > 0 ? Math.min(fadeSeconds, 30) : 0.02;
    this.startWanted();
  }

  setMusicIntensity(v: number): void {
    this.intensity = unit(v);
    this.applyIntensity(0.5);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.applyPause();
  }

  private applyVolumes(): void {
    const { mix, volumes } = this;
    if (!mix) return;
    const now = mix.ctx.currentTime;
    mix.master.to(taper(volumes.master), now);
    mix.music.to(taper(volumes.music), now);
    mix.sfxVolume.to(taper(volumes.sfx), now);
  }

  private applyPause(): void {
    const { mix, paused } = this;
    if (!mix) return;
    const now = mix.ctx.currentTime;
    mix.worldGate.to(paused ? 0 : 1, now);
    mix.pauseTone.to(paused ? 520 : 20000, now);
    mix.pauseLevel.to(paused ? 0.5 : 1, now);
  }

  private applyIntensity(tau: number): void {
    const { mix, voice, intensity } = this;
    if (!mix || !voice) return;
    const now = mix.ctx.currentTime;
    voice.layer?.to(intensity, now, tau);
    voice.tone.to(voice.track === 'race' ? lerp(9500, 20000, intensity) : 20000, now, tau);
  }

  /** Brings playback in line with the requested track; a track still rendering starts when it is done. */
  private startWanted(): void {
    const { mix, wanted, wantedFade: fade } = this;
    if (!mix) return;
    const now = mix.ctx.currentTime;
    const old = this.voice;
    if (old && old.track !== wanted) {
      old.gain.gain.cancelScheduledValues(now);
      old.gain.gain.setTargetAtTime(0, now, fade / 4);
      for (const s of old.sources) s.stop(now + fade * 2);
      this.voice = null;
    }
    if (wanted === 'none' || this.voice) return;
    const track = this.tracks[wanted];
    if (!track) return;

    const gain = gainNode(mix.ctx, 0, mix.musicIn);
    gain.gain.setTargetAtTime(1, now, fade / 4);
    const tone = filterNode(mix.ctx, 'lowpass', 20000, 0.5, gain);
    const at = now + 0.02;
    const start = (t: Track, out: AudioNode): AudioBufferSourceNode => {
      const src = mix.ctx.createBufferSource();
      src.buffer = t.buffer;
      src.loop = true;
      src.loopStart = t.start;
      src.loopEnd = t.end;
      src.connect(out);
      src.start(at, t.start);
      return src;
    };
    const sources = [start(track, tone)];
    let layer: Smooth | null = null;
    if (track.layer) {
      const layerGain = gainNode(mix.ctx, 0, gain);
      layer = new Smooth(layerGain.gain, 0, 0.5);
      sources.push(start(track.layer, layerGain));
    }
    this.voice = { track: wanted, gain, sources, layer, tone: new Smooth(tone.frequency, 20000, 0.5) };
    this.applyIntensity(0.02);
  }

  private async renderAll(): Promise<void> {
    loadNoise();
    await nextTask();
    for (const name of ['menu', 'race', 'results'] as const) {
      try {
        this.tracks[name] = await renderTrack(name);
        if (this.wanted === name) this.startWanted();
      } catch (error) {
        console.warn(`Music track "${name}" failed to render`, error);
      }
    }
  }

  /** Frame updates stop in a hidden tab, which would leave the engine droning on its last state. */
  private followVisibility(): void {
    const ctx = this.mix?.ctx;
    if (!ctx || ctx.state === 'closed') return;
    (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => undefined);
  }
}
