/** Continuous vehicle sound, driven every frame: the player's layered engine and spatialised rivals. */
import { clamp } from '../sim/math.ts';
import { playLoop } from './bank.ts';
import type { Bank, LoopName } from './bank.ts';
import { filterNode, gainNode, impulse, panNode, Smooth } from './nodes.ts';

export interface EngineState {
  speed: number;
  throttle: number;
  boost: number;
  steer: number;
  airbrake: number;
  scrape: number;
  tunnel: number;
  airborne: number;
}
export interface RivalState { x: number; y: number; z: number; vx: number; vy: number; vz: number; speed: number; boost: number }
export interface ListenerState {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  fx: number; fy: number; fz: number; ux: number; uy: number; uz: number;
}

const unit = (v: number, max = 1): number => (v > 0 ? Math.min(v, max) : 0);
const semitones = (n: number): number => 2 ** (n / 12);
/** 0 below a, 1 above b, equal-power in between so crossfaded layers keep their loudness. */
const rise = (a: number, b: number, x: number): number => Math.sin(clamp((x - a) / (b - a), 0, 1) * Math.PI / 2);
const fall = (a: number, b: number, x: number): number => Math.cos(clamp((x - a) / (b - a), 0, 1) * Math.PI / 2);

/** One recorded loop with smoothed level and playback rate. */
class Layer {
  private readonly level: Smooth;
  private readonly rate: Smooth;

  constructor(ctx: BaseAudioContext, bank: Bank, name: LoopName, to: AudioNode, levelTau: number, offset = 0) {
    const gain = gainNode(ctx, 0, to);
    const l = bank.loop(name);
    const src = playLoop(ctx, l, gain, 0, l.start + offset * (l.end - l.start));
    this.level = new Smooth(gain.gain, 0, levelTau);
    this.rate = new Smooth(src.playbackRate, 1, 0.05);
  }

  set(level: number, rate: number, now: number, tau?: number): void {
    this.level.to(level, now, tau);
    this.rate.to(rate, now);
  }
}

export class PlayerEngine {
  private readonly on: Smooth;
  private readonly pan: Smooth;
  private readonly load: Smooth;
  private readonly brakePan: Smooth;
  private readonly tunnelSend: Smooth;
  private readonly tunnelPeakA: Smooth;
  private readonly tunnelPeakB: Smooth;
  private readonly idle: Layer;
  private readonly drive: Layer;
  private readonly high: Layer;
  private readonly burner: Layer;
  private readonly wind: Layer;
  private readonly brake: Layer;
  private readonly scrape: Layer;
  private readonly onBoostEnd: (amount: number) => void;
  private boostHeld = false;
  private boostPeak = 0;

  /** `tunnelBus` receives everything that should ring inside tunnels, rivals included. */
  constructor(ctx: BaseAudioContext, bank: Bank, out: AudioNode, tunnelBus: AudioNode, onBoostEnd: (amount: number) => void) {
    this.onBoostEnd = onBoostEnd;
    const conv = ctx.createConvolver();
    conv.buffer = impulse(0.95, 0.5, 0.12, 31, 0.8);
    conv.connect(out);
    const send = gainNode(ctx, 0, conv);
    tunnelBus.connect(send);
    this.tunnelSend = new Smooth(send.gain, 0, 0.12);

    const master = gainNode(ctx, 0, out, tunnelBus);
    this.on = new Smooth(master.gain, 0, 0.1);
    const panner = panNode(ctx, 0, master);
    this.pan = new Smooth(panner.pan, 0, 0.09);
    const peakB = filterNode(ctx, 'peaking', 620, 3, panner);
    const peakA = filterNode(ctx, 'peaking', 190, 2.4, peakB);
    this.tunnelPeakA = new Smooth(peakA.gain, 0, 0.12);
    this.tunnelPeakB = new Smooth(peakB.gain, 0, 0.12);

    // Broad dip where a sustained tone tires the ear, then a filter that opens under load.
    const dip = filterNode(ctx, 'peaking', 3100, 0.7, peakA);
    dip.gain.value = -5;
    const load = filterNode(ctx, 'lowpass', 3000, 0.4, dip);
    this.load = new Smooth(load.frequency, 3000, 0.08);
    this.idle = new Layer(ctx, bank, 'engineIdle', load, 0.09);
    this.drive = new Layer(ctx, bank, 'engineDrive', load, 0.09);
    this.high = new Layer(ctx, bank, 'engineHigh', load, 0.09);
    this.burner = new Layer(ctx, bank, 'afterburner', peakA, 0.055);
    this.wind = new Layer(ctx, bank, 'wind', panner, 0.1);
    this.scrape = new Layer(ctx, bank, 'scrape', panner, 0.03);
    const brakePan = panNode(ctx, 0, master);
    this.brakePan = new Smooth(brakePan.pan, 0, 0.08);
    this.brake = new Layer(ctx, bank, 'airbrake', brakePan, 0.045);
  }

  update(state: EngineState | null, now: number): void {
    if (!state) {
      this.on.to(0, now, 0.14);
      this.tunnelSend.to(0, now);
      this.boostHeld = false;
      return;
    }
    const speed = unit(state.speed, 1.7);
    const throttle = unit(state.throttle);
    const boost = unit(state.boost);
    const tunnel = unit(state.tunnel);
    const air = unit(state.airborne);
    const steer = clamp(state.steer || 0, -1, 1);

    this.on.to(1, now, 0.1);
    this.pan.to(steer * 0.18, now);

    // One pitch curve in semitones for every layer, so they cross over as a single machine. It leaps off
    // the line and keeps climbing gently at the top.
    const pitch = -8.5 + 9.5 * speed ** 0.75 + throttle * 1.3 + boost * 2 + air * 1.4 - Math.abs(steer) * 0.25;
    const rate = semitones(pitch);
    const push = (0.62 + 0.38 * throttle) * (1 - 0.3 * air);
    this.idle.set(0.75 * fall(0.06, 0.5, speed), semitones(pitch * 0.8 + 0.9), now);
    this.drive.set(0.86 * push * rise(0, 0.38, speed) * fall(0.72, 1.3, speed), rate, now);
    this.high.set(0.84 * push * rise(0.55, 1.12, speed), rate, now);
    this.load.to((900 + 3600 * throttle + 2600 * Math.min(1, speed) + 5000 * boost) * (1 - 0.35 * air), now);

    // It cuts in faster than it dies away.
    this.burner.set(1.4 * boost, 0.88 + 0.2 * boost + 0.08 * speed, now, boost > 0.02 ? 0.05 : 0.16);
    this.wind.set((0.5 + 0.2 * air) * speed * speed * (1 - 0.45 * tunnel), 0.75 + 0.4 * speed, now);
    this.brake.set(unit(state.airbrake) * (0.05 + 0.5 * Math.min(1, speed)), 0.8 + 0.3 * speed, now);
    this.brakePan.to(steer * 0.7, now);
    this.scrape.set(unit(state.scrape) * (0.45 + 0.5 * Math.min(1, speed)), 0.7 + 0.35 * speed, now);

    this.tunnelSend.to(0.5 * tunnel, now);
    this.tunnelPeakA.to(4 * tunnel, now);
    this.tunnelPeakB.to(3 * tunnel, now);

    if (boost > 0.5) {
      this.boostHeld = true;
      this.boostPeak = Math.max(this.boostPeak, boost);
    } else if (this.boostHeld && boost < 0.45) {
      this.onBoostEnd(this.boostPeak);
      this.boostHeld = false;
      this.boostPeak = 0;
    }
  }
}

const VOICES = 3;
const HEAR_RADIUS = 170;
/** Far below the real speed of sound relative to these ships, so a pass bends by a musical fourth or more. */
const SOUND_SPEED = 230;

class RivalVoice {
  rival = -1;
  /** Time after which a released voice is silent and may be handed to another rival. */
  freeAt = 0;
  private readonly gain: Smooth;
  private readonly pan: Smooth;
  private readonly cut: Smooth;
  private readonly body: Layer;
  private readonly burner: Layer;

  constructor(ctx: BaseAudioContext, bank: Bank, out: AudioNode, index: number) {
    const panner = panNode(ctx, 0, out);
    const amp = gainNode(ctx, 0, panner);
    const cut = filterNode(ctx, 'lowpass', 900, 0.7, amp);
    this.body = new Layer(ctx, bank, index % 2 ? 'rivalB' : 'rivalA', cut, 0.05, index / VOICES);
    this.burner = new Layer(ctx, bank, 'afterburner', cut, 0.06, index / VOICES);
    this.gain = new Smooth(amp.gain, 0, 0.05);
    this.pan = new Smooth(panner.pan, 0, 0.04);
    this.cut = new Smooth(cut.frequency, 900, 0.05);
  }

  release(now: number): void {
    if (this.rival < 0) return;
    this.rival = -1;
    this.freeAt = now + 0.2;
    this.gain.to(0, now, 0.04);
  }

  drive(r: RivalState, l: ListenerState, index: number, now: number): void {
    const dx = r.x - l.x;
    const dy = r.y - l.y;
    const dz = r.z - l.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const inv = 1 / Math.max(dist, 0.5);
    const receding = ((r.vx - l.vx) * dx + (r.vy - l.vy) * dy + (r.vz - l.vz) * dz) * inv;
    const doppler = clamp(SOUND_SPEED / Math.max(60, SOUND_SPEED + receding), 0.55, 1.8);
    const rx = l.fy * l.uz - l.fz * l.uy;
    const ry = l.fz * l.ux - l.fx * l.uz;
    const rz = l.fx * l.uy - l.fy * l.ux;
    const side = (dx * rx + dy * ry + dz * rz) / (dist + 5);
    const ahead = (dx * l.fx + dy * l.fy + dz * l.fz) * inv;
    const near = 9 / (9 + dist);
    const edge = clamp((HEAR_RADIUS - dist) / 50, 0, 1);
    const speed = unit(r.speed, 1.7);
    const boost = unit(r.boost);

    // A fixed offset per rival stops a pack from sounding like one machine.
    const rate = semitones(-7 + 8 * speed ** 0.8 + boost * 1.5 + ((index * 5) % 7) * 0.6 - 1.8) * doppler;
    this.body.set(0.9, rate, now);
    this.burner.set(0.8 * boost, 0.95 * doppler, now);
    this.cut.to((700 + 5200 * near + 1500 * boost) * (0.72 + 0.28 * ahead) * doppler, now);
    this.pan.to(clamp(side, -0.92, 0.92), now);
    this.gain.to(near ** 1.2 * edge * (0.35 + 0.65 * Math.min(1, speed)), now);
  }
}

export class RivalEngines {
  private readonly voices: RivalVoice[] = [];
  private readonly nearest = new Int32Array(VOICES);
  private readonly distance = new Float64Array(VOICES);

  constructor(ctx: BaseAudioContext, bank: Bank, out: AudioNode) {
    for (let i = 0; i < VOICES; i++) this.voices.push(new RivalVoice(ctx, bank, out, i));
  }

  private assigned(rival: number): boolean {
    for (let i = 0; i < VOICES; i++) if (this.voices[i].rival === rival) return true;
    return false;
  }

  update(rivals: RivalState[], listener: ListenerState | null, now: number): void {
    const { voices, nearest, distance } = this;
    nearest.fill(-1);
    distance.fill(HEAR_RADIUS * HEAR_RADIUS);
    if (listener) {
      for (let i = 0; i < rivals.length; i++) {
        const r = rivals[i];
        let d = (r.x - listener.x) ** 2 + (r.y - listener.y) ** 2 + (r.z - listener.z) ** 2;
        // Hysteresis: a voice keeps its rival unless another is clearly closer.
        if (this.assigned(i)) d *= 0.7;
        for (let k = 0; k < VOICES; k++) {
          if (!(d < distance[k])) continue;
          for (let m = VOICES - 1; m > k; m--) {
            distance[m] = distance[m - 1];
            nearest[m] = nearest[m - 1];
          }
          distance[k] = d;
          nearest[k] = i;
          break;
        }
      }
    }
    for (let v = 0; v < VOICES; v++) {
      const { rival } = voices[v];
      if (rival >= 0 && nearest[0] !== rival && nearest[1] !== rival && nearest[2] !== rival) voices[v].release(now);
    }
    for (let k = 0; k < VOICES; k++) {
      const i = nearest[k];
      if (i < 0 || this.assigned(i)) continue;
      for (let v = 0; v < VOICES; v++) {
        if (voices[v].rival < 0 && now >= voices[v].freeAt) {
          voices[v].rival = i;
          break;
        }
      }
    }
    if (!listener) return;
    for (let v = 0; v < VOICES; v++) {
      const { rival } = voices[v];
      if (rival >= 0) voices[v].drive(rivals[rival], listener, rival, now);
    }
  }
}
