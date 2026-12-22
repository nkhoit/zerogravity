/** Public audio facade: owns the AudioContext, the mix graph, music playback and frame-rate independent updates. */
import { Bank, loadTrack, playLoop, SAMPLE_RATE } from './bank.ts';
import type { Track, TrackName } from './bank.ts';
import { PlayerEngine, RivalEngines } from './engine.ts';
import type { EngineState, ListenerState, RivalState } from './engine.ts';
import { ceilingCurve, filterNode, gainNode, Smooth } from './nodes.ts';
import { SfxPlayer } from './sfx.ts';
import { MOBILE } from '../device.ts';
import type { SfxName } from './sfx.ts';

export type { EngineState, ListenerState, RivalState, SfxName };

export type RaceTrack = Exclude<TrackName, 'menu' | 'results'>;
export const RACE_TRACKS: Record<RaceTrack, string> = { dnb: 'Drum and bass', rock: 'Industrial rock', trance: 'Trance' };

/** Parameter updates run at this rate at most; smoothing makes faster calls inaudible and only cost CPU. */
const CONTROL_INTERVAL = 1 / 125;
const UNLOCK_TIMEOUT_MS = 400;

const MUSIC_LEVEL = 1.2;
const ENGINE_LEVEL = 0.62;
const RIVAL_LEVEL = 1.15;

const DUCK: Partial<Record<SfxName, number>> = { boost: 0.72, finalLap: 0.5, finish: 0.45, wrecked: 0.4, go: 0.85, lap: 0.8 };

const unit = (v: number): number => (v > 0 ? Math.min(v, 1) : 0);
/** Squared taper, so a linear slider feels linear to the ear. */
const taper = (v: number): number => unit(v) ** 2;

type Scene = 'menu' | 'race' | 'results' | 'none';

interface Voice {
  name: TrackName;
  track: Track;
  gain: GainNode;
  src: AudioBufferSourceNode;
  /** Context time at which the track's loop start was, or will be, heard. */
  origin: number;
}

interface Mix {
  ctx: AudioContext;
  world: AudioNode;
  sfxBus: AudioNode;
  tunnelBus: AudioNode;
  musicIn: AudioNode;
  musicDuck: AudioParam;
  master: Smooth;
  music: Smooth;
  sfxVolume: Smooth;
  worldGate: Smooth;
  pauseTone: Smooth;
  pauseLevel: Smooth;
  drive: Smooth;
}

interface Players { engine: PlayerEngine; rivals: RivalEngines; sfx: SfxPlayer }

function buildMix(ctx: AudioContext): Mix {
  const ceiling = ctx.createWaveShaper();
  ceiling.curve = ceilingCurve(0.8, 0.97);
  ceiling.connect(ctx.destination);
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
  // Holds a little top end and level back until the final lap.
  const drive = filterNode(ctx, 'highshelf', 5000, 0.7, pauseTone);

  const sfx = gainNode(ctx, 0, master);
  const world = gainNode(ctx, 1, sfx);
  return {
    ctx, world, sfxBus: sfx,
    tunnelBus: gainNode(ctx, 1),
    musicIn: gainNode(ctx, MUSIC_LEVEL, drive),
    musicDuck: duck.gain,
    master: new Smooth(master.gain, 0, 0.03),
    music: new Smooth(music.gain, 0, 0.03),
    sfxVolume: new Smooth(sfx.gain, 0, 0.03),
    worldGate: new Smooth(world.gain, 1, 0.03),
    pauseTone: new Smooth(pauseTone.frequency, 20000, 0.07),
    pauseLevel: new Smooth(pauseLevel.gain, 1, 0.07),
    drive: new Smooth(drive.gain, 0, 0.5),
  };
}

export class GameAudio {
  private mix: Mix | null = null;
  private players: Players | null = null;
  private bank: Bank | null = null;
  private failed = false;
  private readonly tracks = new Map<TrackName, Track>();
  private readonly loading = new Set<TrackName>();
  private scene: Scene = 'none';
  private raceTrack: RaceTrack = 'dnb';
  private fade = 0.8;
  /** When the race track's drop should land, as performance.now() time in seconds; 0 when it no longer matters. */
  private dropAt = 0;
  private voice: Voice | null = null;
  private volumes = { master: 1, music: 1, sfx: 1 };
  private intensity = 0;
  private paused = false;
  /** Lets a track chosen in the pause menu be heard properly before going back to the race. */
  private auditioning = false;
  private sinceControl = 1;
  /** Context time at the last gesture and when it was last seen moving, to notice a clock that has stopped. */
  private heard = { audio: -1, wall: 0 };

  constructor() {
    if (typeof OfflineAudioContext === 'undefined') return;
    void this.preload();
    document.addEventListener('visibilitychange', () => this.followVisibility());
    // Coming back to a page Safari had frozen does not always fire visibilitychange.
    window.addEventListener('pageshow', () => this.followVisibility());
  }

  /** For the readout: what the browser says the audio is doing. */
  get status(): string { return this.failed ? 'failed' : !this.mix ? 'locked' : `${this.mix.ctx.state}${this.players ? '' : ', loading'}`; }

  get ready(): boolean {
    return this.mix?.ctx.state === 'running' && this.players !== null;
  }

  async unlock(): Promise<void> {
    if (this.failed || typeof AudioContext === 'undefined') return;
    try {
      if (!this.mix) {
        // As a game rather than a web page, so the iPhone's silent switch leaves it alone.
        const session = (navigator as { audioSession?: { type: string } }).audioSession;
        if (session) session.type = 'playback';
        this.mix = buildMix(new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' }));
        this.buildPlayers();
        this.applyVolumes();
        this.applyPause();
        this.startWanted();
      }
      const { ctx } = this.mix;
      if (ctx.state === 'running') {
        // After a call or an app switch Safari can report a running context whose clock stands still.
        const wall = performance.now();
        if (ctx.currentTime !== this.heard.audio) { this.heard = { audio: ctx.currentTime, wall }; return; }
        if (wall - this.heard.wall < 500) return;
        this.heard.wall = wall;
        await ctx.suspend();
      }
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
    const { mix, players } = this;
    if (!mix || !players) return;
    this.sinceControl += dt > 0 ? dt : 0;
    if (this.sinceControl < CONTROL_INTERVAL) return;
    this.sinceControl %= CONTROL_INTERVAL;
    const now = mix.ctx.currentTime;
    players.engine.update(engine, now);
    players.rivals.update(rivals, listener, now);
  }

  play(name: SfxName, opts?: { intensity?: number; pan?: number }): void {
    const { mix, players } = this;
    // A suspended context would queue the sound and fire it, stale, on resume.
    if (!mix || !players || (mix.ctx.state !== 'running' && name !== 'rechargeLoopStop')) return;
    players.sfx.play(name, opts?.intensity ?? 1, opts?.pan ?? 0);
    const duck = DUCK[name];
    if (duck !== undefined) {
      const now = mix.ctx.currentTime;
      mix.musicDuck.cancelScheduledValues(now);
      mix.musicDuck.setTargetAtTime(duck, now, 0.02);
      mix.musicDuck.setTargetAtTime(1, now + (name === 'boost' || name === 'lap' ? 0.3 : 0.9), 0.25);
    }
  }

  /** `dropIn` is how many seconds from now the track should hit its first full bar. */
  setMusic(scene: Scene, fadeSeconds = 0.8, dropIn = 0): void {
    if (scene === this.scene) return;
    this.scene = scene;
    this.fade = fadeSeconds > 0 ? Math.min(fadeSeconds, 30) : 0.02;
    this.dropAt = dropIn > 0 ? performance.now() / 1000 + dropIn : 0;
    if (scene === 'race' && this.mix) void this.fetchTrack('results');
    this.auditioning = false;
    this.applyPause();
    this.startWanted();
  }

  /** Changes the race track. During a race the new one comes straight in at its drop. */
  setRaceTrack(name: RaceTrack): void {
    if (name === this.raceTrack) return;
    this.raceTrack = name;
    this.fade = 0.5;
    if (this.scene !== 'race') { void this.fetchTrack(name); return; }
    this.auditioning = this.paused;
    this.applyPause();
    this.startWanted();
  }

  setMusicIntensity(v: number): void {
    this.intensity = unit(v);
    if (this.mix) this.mix.drive.to(-2.5 * (1 - this.intensity), this.mix.ctx.currentTime);
  }

  /** Jumps to the biggest part of the track on a bar line, leaving room for the final lap signal first. */
  climax(): void {
    const { mix, voice } = this;
    if (!mix || !voice || this.scene !== 'race') return;
    const bar = 240 / voice.track.bpm;
    const now = mix.ctx.currentTime;
    const at = voice.origin + Math.ceil((now + 0.8 - voice.origin) / bar) * bar;
    // The jump lands at full level, not halfway out of the duck.
    mix.musicDuck.cancelScheduledValues(now + 0.1);
    mix.musicDuck.setTargetAtTime(1, at - 0.04, 0.012);
    const offset = voice.track.climax;
    const next = this.startVoice(voice.name, voice.track, at, offset, 0.012);
    this.stopVoice(voice, at, 0.012);
    this.voice = next;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.auditioning = false;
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
    const muffled = paused && !this.auditioning;
    mix.worldGate.to(paused ? 0 : 1, now);
    mix.pauseTone.to(muffled ? 520 : 20000, now);
    mix.pauseLevel.to(muffled ? 0.5 : 1, now);
  }

  private buildPlayers(): void {
    const { mix, bank } = this;
    if (!mix || !bank || this.players) return;
    const { ctx, world, sfxBus, tunnelBus } = mix;
    const sfx = new SfxPlayer(ctx, bank, world, sfxBus);
    this.players = {
      sfx,
      engine: new PlayerEngine(ctx, bank, gainNode(ctx, ENGINE_LEVEL, world), tunnelBus, (amount) => sfx.play('boostEnd', amount, 0)),
      rivals: new RivalEngines(ctx, bank, gainNode(ctx, RIVAL_LEVEL, world, tunnelBus)),
    };
  }

  private startVoice(name: TrackName, track: Track, at: number, offset: number, fade: number): Voice {
    const { ctx, musicIn } = this.mix!;
    const gain = gainNode(ctx, 0, musicIn);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + fade);
    const src = playLoop(ctx, track, gain, at, offset);
    return { name, track, gain, src, origin: at - (offset - track.start) };
  }

  private stopVoice(v: Voice, at: number, fade: number): void {
    v.gain.gain.cancelScheduledValues(at);
    v.gain.gain.setTargetAtTime(0, at, fade / 3);
    v.src.stop(at + fade * 3);
  }

  /** Brings playback in line with the current scene; a track still loading starts when it is ready. */
  private startWanted(): void {
    const { mix, scene, fade } = this;
    if (!mix) return;
    const name: TrackName | null = scene === 'none' ? null : scene === 'race' ? this.raceTrack : scene;
    const now = mix.ctx.currentTime;
    if (this.voice?.name === name) return;
    const track = name ? this.tracks.get(name) : undefined;
    // Within a race keep the old track going until the new one can take over.
    if (this.voice && (track || scene !== 'race' || !(this.voice.name in RACE_TRACKS))) {
      this.stopVoice(this.voice, now, fade);
      this.voice = null;
    }
    if (!name) return;
    if (!track) { void this.fetchTrack(name); return; }
    const at = now + 0.03;
    const wait = this.dropAt - performance.now() / 1000;
    // Early: join the lead-in so the drop lands on GO. Late or switching: begin at the drop itself.
    const offset = wait > 0.05 ? Math.max(0, track.start + 0.03 - wait) : track.start;
    const start = wait > track.start ? at + wait - track.start : at;
    this.voice = this.startVoice(name, track, start, offset, wait > 0.05 ? 0.25 : Math.min(fade, 0.6));
  }

  private async fetchTrack(name: TrackName): Promise<void> {
    if (this.tracks.has(name) || this.loading.has(name)) return;
    this.loading.add(name);
    try {
      const track = await loadTrack(name);
      // A decoded race track is about 35 MB, so only the current one stays in memory.
      for (const old of this.tracks.keys()) if (old in RACE_TRACKS && old !== this.raceTrack && old !== this.voice?.name) this.tracks.delete(old);
      this.tracks.set(name, track);
      this.startWanted();
    } catch (error) {
      console.warn(`Music track "${name}" did not load`, error);
    } finally {
      this.loading.delete(name);
    }
  }

  private async preload(): Promise<void> {
    void this.fetchTrack('menu');
    try {
      this.bank = await Bank.load();
      this.buildPlayers();
    } catch (error) {
      console.warn('Sound effects did not load', error);
    }
    await this.fetchTrack(this.raceTrack);
    // Phones fetch it during the race instead.
    if (!MOBILE) await this.fetchTrack('results');
  }

  /** Frame updates stop in a hidden tab, which would leave the engine droning on its last state. */
  private followVisibility(): void {
    const ctx = this.mix?.ctx;
    if (!ctx || ctx.state === 'closed') return;
    (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => undefined);
  }
}
