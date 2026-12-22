/** Continuous vehicle sound: the player's layered drive and spatialised rival voices. */
import {
  clamp, driveCurve, filterNode, gainNode, impulse, noiseBuffer, panNode, shaperNode, Smooth,
} from './synth.ts';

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

export interface NoiseSet {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
}

let noiseSet: NoiseSet | undefined;

/** Cached, so it can be prepared ahead of the click that unlocks audio. */
export function loadNoise(): NoiseSet {
  noiseSet ??= { white: noiseBuffer('white', 2.3, 1), pink: noiseBuffer('pink', 3.1, 2), brown: noiseBuffer('brown', 3.7, 3) };
  return noiseSet;
}

const unit = (v: number, max = 1): number => (v > 0 ? Math.min(v, max) : 0);
const semitones = (n: number): number => 2 ** (n / 12);

function loop(ctx: BaseAudioContext, buffer: AudioBuffer, to: AudioNode, offset = 0): void {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.connect(to);
  src.start(0, offset);
}

function oscillator(ctx: BaseAudioContext, type: OscillatorType, hz: number, to: AudioNode): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = hz;
  osc.connect(to);
  osc.start();
  return osc;
}

/** A free-running LFO; slow unrelated rates keep sustained tones from sitting perfectly still. */
function lfo(ctx: BaseAudioContext, hz: number, depth: number, ...to: AudioParam[]): OscillatorNode {
  return oscillator(ctx, 'sine', hz, gainNode(ctx, depth, ...to));
}

// Tuned so that full throttle at top speed settles on Ab and F, and full boost on Eb: chord tones of the race music.
const GROWL_HZ = 43.15;
const WHINE_HZ = 153.8;

export class PlayerEngine {
  private readonly ctx: BaseAudioContext;
  private readonly noise: NoiseSet;
  private readonly spoolOut: AudioNode;
  private boostHeld = false;
  private boostPeak = 0;

  private readonly on: Smooth;
  private readonly pan: Smooth;
  private readonly growl: Smooth[];
  private readonly growlFm: Smooth;
  private readonly growlFmDepth: Smooth;
  private readonly growlCut: Smooth;
  private readonly growlGain: Smooth;
  private readonly pulseRate: Smooth;
  private readonly pulseDepth: Smooth;
  private readonly whine: Smooth[];
  private readonly whineFmDepth: Smooth;
  private readonly whineGain: Smooth;
  private readonly whistle: Smooth;
  private readonly whistleBand: Smooth;
  private readonly whistleGain: Smooth;
  private readonly windHz: Smooth;
  private readonly windGain: Smooth;
  private readonly airGain: Smooth;
  private readonly roarGain: Smooth;
  private readonly roarCut: Smooth;
  private readonly roarHz: Smooth;
  private readonly brakeGain: Smooth;
  private readonly brakePan: Smooth;
  private readonly scrapeGain: Smooth;
  private readonly scrapeHz: Smooth;
  private readonly detune: Smooth[];
  private readonly tunnelSend: Smooth;
  private readonly tunnelPeakA: Smooth;
  private readonly tunnelPeakB: Smooth;

  /** `tunnelBus` receives everything that should ring inside tunnels, rivals included. */
  constructor(ctx: BaseAudioContext, noise: NoiseSet, out: AudioNode, tunnelBus: AudioNode) {
    this.ctx = ctx;
    this.noise = noise;

    const conv = ctx.createConvolver();
    conv.buffer = impulse(0.95, 0.5, 0.12, 31, 0.8);
    conv.connect(gainNode(ctx, 1, out));
    const send = gainNode(ctx, 0, conv);
    tunnelBus.connect(send);
    this.tunnelSend = new Smooth(send.gain, 0, 0.12);

    const master = gainNode(ctx, 0, out, tunnelBus);
    this.on = new Smooth(master.gain, 0, 0.1);
    this.spoolOut = master;
    const panner = panNode(ctx, 0, master);
    this.pan = new Smooth(panner.pan, 0, 0.09);
    const peakB = filterNode(ctx, 'peaking', 620, 3, panner);
    const peakA = filterNode(ctx, 'peaking', 190, 2.4, peakB);
    peakA.gain.value = 0;
    peakB.gain.value = 0;
    this.tunnelPeakA = new Smooth(peakA.gain, 0, 0.12);
    this.tunnelPeakB = new Smooth(peakB.gain, 0, 0.12);
    // Broad dip where a sustained tone tires the ear.
    const dip = filterNode(ctx, 'peaking', 3200, 0.8, peakA);
    dip.gain.value = -5;
    // Keep the fundamental out of the kick's way; the ear infers it from the harmonics, even on small speakers.
    const lows = filterNode(ctx, 'lowshelf', 150, 0.7, dip);
    lows.gain.value = -8;
    const comfort = filterNode(ctx, 'highpass', 42, 0.7, lows);

    // Growl: detuned saws plus a frequency-modulated one, throbbing at idle and smoothing out with revs.
    const growlGain = gainNode(ctx, 0, comfort);
    const pulse = gainNode(ctx, 0.75, growlGain);
    const drive = shaperNode(ctx, driveCurve(2.2), pulse);
    const growlCut = filterNode(ctx, 'lowpass', 200, 3.2, drive);
    const mix = gainNode(ctx, 0.3, growlCut);
    const g1 = oscillator(ctx, 'sawtooth', GROWL_HZ, mix);
    const g2 = oscillator(ctx, 'sawtooth', GROWL_HZ * 1.011, gainNode(ctx, 0.6, mix));
    const g3 = oscillator(ctx, 'sawtooth', GROWL_HZ * 2.007, gainNode(ctx, 0.6, mix));
    const g4 = oscillator(ctx, 'triangle', GROWL_HZ, gainNode(ctx, 0.5, mix));
    const fmDepth = gainNode(ctx, 10, g3.frequency, g4.frequency);
    const fm = oscillator(ctx, 'sine', GROWL_HZ * 1.5, fmDepth);
    const pulseDepth = gainNode(ctx, 0.2, pulse.gain);
    const pulser = oscillator(ctx, 'sine', 9, pulseDepth);
    this.growl = [
      new Smooth(g1.frequency, GROWL_HZ, 0.05), new Smooth(g2.frequency, GROWL_HZ * 1.011, 0.05),
      new Smooth(g3.frequency, GROWL_HZ * 2.007, 0.05), new Smooth(g4.frequency, GROWL_HZ, 0.05),
    ];
    this.growlFm = new Smooth(fm.frequency, GROWL_HZ * 1.5, 0.05);
    this.growlFmDepth = new Smooth(fmDepth.gain, 10, 0.08);
    this.growlCut = new Smooth(growlCut.frequency, 200, 0.06);
    this.growlGain = new Smooth(growlGain.gain, 0, 0.06);
    this.pulseRate = new Smooth(pulser.frequency, 9, 0.1);
    this.pulseDepth = new Smooth(pulseDepth.gain, 0.2, 0.1);

    // Harmonic whine: FM sines a fifth apart, spread in stereo and drifting slowly.
    const whineGain = gainNode(ctx, 0, comfort);
    const whineSwell = gainNode(ctx, 1, whineGain);
    lfo(ctx, 0.11, 0.18, whineSwell.gain);
    lfo(ctx, 0.29, 0.1, whineSwell.gain);
    const whineTone = filterNode(ctx, 'lowpass', 2300, 0.5, whineSwell);
    const w1 = oscillator(ctx, 'sine', WHINE_HZ, gainNode(ctx, 0.5, panNode(ctx, -0.35, whineTone)));
    const w2 = oscillator(ctx, 'sine', WHINE_HZ * 1.006, gainNode(ctx, 0.5, panNode(ctx, 0.35, whineTone)));
    const w3 = oscillator(ctx, 'triangle', WHINE_HZ * 1.5, gainNode(ctx, 0.16, whineTone));
    const wDepth = gainNode(ctx, 60, w1.frequency, w2.frequency);
    const wMod = oscillator(ctx, 'sine', WHINE_HZ * 2, wDepth);
    this.whine = [
      new Smooth(w1.frequency, WHINE_HZ, 0.05), new Smooth(w2.frequency, WHINE_HZ * 1.006, 0.05),
      new Smooth(w3.frequency, WHINE_HZ * 1.5, 0.05), new Smooth(wMod.frequency, WHINE_HZ * 2, 0.05),
    ];
    this.whineFmDepth = new Smooth(wDepth.gain, 60, 0.06);
    this.whineGain = new Smooth(whineGain.gain, 0, 0.07);
    lfo(ctx, 0.37, 7, w1.detune, w3.detune);
    lfo(ctx, 0.23, -8, w2.detune);
    lfo(ctx, 5.7, 3, w1.detune, w2.detune);

    // Turbine whistle: mostly a narrow band of noise, so it reads as air rather than as a test tone.
    const whistleGain = gainNode(ctx, 0, comfort);
    const band = filterNode(ctx, 'bandpass', WHINE_HZ * 3, 22, gainNode(ctx, 5, whistleGain));
    loop(ctx, noise.white, band);
    const wh = oscillator(ctx, 'sine', WHINE_HZ * 3, gainNode(ctx, 0.12, whistleGain));
    lfo(ctx, 0.31, 14, wh.detune, band.detune);
    this.whistle = new Smooth(wh.frequency, WHINE_HZ * 3, 0.06);
    this.whistleBand = new Smooth(band.frequency, WHINE_HZ * 3, 0.06);
    this.whistleGain = new Smooth(whistleGain.gain, 0, 0.08);

    // Wind.
    const windGain = gainNode(ctx, 0, comfort);
    const wind = filterNode(ctx, 'bandpass', 500, 0.55, gainNode(ctx, 1.7, windGain));
    loop(ctx, noise.pink, wind);
    lfo(ctx, 0.41, 260, wind.detune);
    lfo(ctx, 1.13, 130, wind.detune);
    const airGain = gainNode(ctx, 0, comfort);
    loop(ctx, noise.white, filterNode(ctx, 'highpass', 5800, 0.5, filterNode(ctx, 'lowpass', 11000, 0.5, airGain)), 1);
    this.windHz = new Smooth(wind.frequency, 500, 0.1);
    this.windGain = new Smooth(windGain.gain, 0, 0.1);
    this.airGain = new Smooth(airGain.gain, 0, 0.1);

    // Afterburner: overdriven noise and a hoarse saw.
    const roarGain = gainNode(ctx, 0, comfort);
    const roarCut = filterNode(ctx, 'lowpass', 500, 1, roarGain);
    const roarDrive = shaperNode(ctx, driveCurve(3.5), roarCut);
    const flutter = gainNode(ctx, 0.85, roarDrive);
    lfo(ctx, 27, 0.22, flutter.gain);
    lfo(ctx, 17.3, 0.16, flutter.gain);
    loop(ctx, noise.brown, gainNode(ctx, 1.5, flutter));
    loop(ctx, noise.pink, gainNode(ctx, 0.9, flutter), 1.3);
    const roarSaw = oscillator(ctx, 'sawtooth', GROWL_HZ * 3, gainNode(ctx, 0.34, flutter));
    this.roarHz = new Smooth(roarSaw.frequency, GROWL_HZ * 3, 0.06);
    this.roarCut = new Smooth(roarCut.frequency, 500, 0.08);
    this.roarGain = new Smooth(roarGain.gain, 0, 0.055);

    // Airbrake hiss.
    const brakePan = panNode(ctx, 0, master);
    const brakeGain = gainNode(ctx, 0, brakePan);
    loop(ctx, noise.white, filterNode(ctx, 'bandpass', 6800, 0.9, gainNode(ctx, 0.9, brakeGain)), 0.6);
    loop(ctx, noise.pink, filterNode(ctx, 'bandpass', 1150, 1.4, gainNode(ctx, 1.5, brakeGain)), 2);
    this.brakeGain = new Smooth(brakeGain.gain, 0, 0.045);
    this.brakePan = new Smooth(brakePan.pan, 0, 0.08);

    // Wall grind: rough noise ringing a few inharmonic metal modes.
    const scrapeGain = gainNode(ctx, 0, panner);
    const rough = gainNode(ctx, 0.5);
    loop(ctx, noise.white, rough, 1.7);
    loop(ctx, noise.pink, gainNode(ctx, 1.6, filterNode(ctx, 'lowpass', 70, 0.7, rough.gain)));
    const grindRate = lfo(ctx, 46, 0.42, rough.gain);
    const modes: [number, number, number][] = [[410, 7, 3], [930, 11, 3.4], [1540, 13, 2.6], [2380, 12, 1.5], [6100, 2, 0.5]];
    for (const [hz, q, g] of modes) rough.connect(filterNode(ctx, 'bandpass', hz, q, gainNode(ctx, g, scrapeGain)));
    rough.connect(filterNode(ctx, 'bandpass', 700, 0.7, gainNode(ctx, 0.5, scrapeGain)));
    this.scrapeGain = new Smooth(scrapeGain.gain, 0, 0.03);
    this.scrapeHz = new Smooth(grindRate.frequency, 46, 0.08);

    this.detune = [g1, g2, g3, w3].map((o) => new Smooth(o.detune, 0, 0.09));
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
    const brake = unit(state.airbrake);
    const scrape = unit(state.scrape);
    const steer = clamp(state.steer || 0, -1, 1);
    const fast = speed * speed;

    this.on.to(1, now, 0.1);
    this.pan.to(steer * 0.22, now);
    const lean = -14 * Math.abs(steer);
    for (let i = 0; i < this.detune.length; i++) this.detune[i].to(i % 2 ? lean : lean * 0.3, now);

    // Pitch follows a power curve in semitones: it leaps off the line and keeps climbing gently at the top.
    const revs = speed ** 0.72;
    const load = throttle * 1.2 + air * 1.6 + boost * 2.3;
    const growlHz = GROWL_HZ * semitones(14 * revs + load);
    this.growl[0].to(growlHz, now);
    this.growl[1].to(growlHz * 1.011, now);
    this.growl[2].to(growlHz * 2.007, now);
    this.growl[3].to(growlHz, now);
    this.growlFm.to(growlHz * 1.5, now);
    this.growlFmDepth.to(growlHz * (0.25 + 0.35 * throttle + 0.5 * boost), now);
    this.growlCut.to((300 + 700 * speed + 320 * throttle + 900 * boost) * (1 - 0.35 * air), now);
    this.growlGain.to((0.19 + 0.05 * throttle + 0.03 * speed + 0.07 * boost) * (1 - 0.4 * air), now);
    this.pulseRate.to(8 + 26 * speed, now);
    this.pulseDepth.to(0.24 / (1 + 2.2 * speed), now);

    const whineHz = WHINE_HZ * semitones(25 * revs + load);
    this.whine[0].to(whineHz, now);
    this.whine[1].to(whineHz * 1.006, now);
    this.whine[2].to(whineHz * 1.5, now);
    this.whine[3].to(whineHz * 2, now);
    this.whineFmDepth.to(whineHz * (0.35 + 0.5 * throttle + 0.5 * boost), now);
    this.whineGain.to(0.014 + (0.052 + 0.022 * throttle) * Math.min(1, speed * 1.4) + 0.02 * boost, now);

    const whistleHz = Math.min(whineHz * 3.02, 3600 + 0.25 * whineHz);
    this.whistle.to(whistleHz, now);
    this.whistleBand.to(whistleHz, now);
    this.whistleGain.to(0.004 + 0.026 * Math.min(1.2, speed) * (0.55 + 0.45 * throttle), now);

    this.windHz.to(380 + 620 * speed, now);
    this.windGain.to((0.18 + 0.07 * air) * fast, now);
    this.airGain.to(0.016 * fast, now);

    this.roarHz.to(growlHz * 3, now);
    this.roarCut.to(420 + 1500 * boost, now);
    this.roarGain.to(0.25 * boost, now, boost > 0.02 ? 0.055 : 0.16);

    this.brakeGain.to(brake * (0.02 + 0.13 * Math.min(1, speed)), now);
    this.brakePan.to(steer * 0.75, now);
    this.scrapeGain.to(scrape * (0.16 + 0.2 * Math.min(1, speed)), now);
    this.scrapeHz.to(28 + 40 * speed, now);

    this.tunnelSend.to(0.55 * tunnel, now);
    this.tunnelPeakA.to(4.5 * tunnel, now);
    this.tunnelPeakB.to(3.5 * tunnel, now);

    if (boost > 0.5) {
      this.boostHeld = true;
      this.boostPeak = Math.max(this.boostPeak, boost);
    } else if (this.boostHeld && boost < 0.3) {
      this.spoolDown(now, this.boostPeak);
      this.boostHeld = false;
      this.boostPeak = 0;
    }
  }

  /** The sigh as the afterburner cuts, so the end of a boost is heard as an event and not just a fade. */
  private spoolDown(now: number, amount: number): void {
    const { ctx } = this;
    const env = gainNode(ctx, 0, this.spoolOut);
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(0.2 * amount, now + 0.05);
    env.gain.setTargetAtTime(0, now + 0.12, 0.2);
    const src = ctx.createBufferSource();
    src.buffer = this.noise.pink;
    src.loop = true;
    const band = filterNode(ctx, 'bandpass', 2600, 1.6, gainNode(ctx, 1.6, env));
    band.frequency.setValueAtTime(2600, now);
    band.frequency.exponentialRampToValueAtTime(210, now + 0.85);
    src.connect(band);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(720, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.9);
    osc.connect(gainNode(ctx, 0.35, env));
    for (const n of [src, osc]) {
      n.start(now);
      n.stop(now + 1.6);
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
  private readonly pitch: Smooth[];
  private readonly cut: Smooth;
  private readonly jet: Smooth;
  private readonly jetHz: Smooth;

  constructor(ctx: BaseAudioContext, noise: NoiseSet, out: AudioNode, index: number) {
    const panner = panNode(ctx, 0, out);
    const amp = gainNode(ctx, 0, panner);
    const cut = filterNode(ctx, 'lowpass', 900, 1.8, amp);
    const mix = gainNode(ctx, 0.34, cut);
    const a = oscillator(ctx, 'sawtooth', 90, mix);
    const b = oscillator(ctx, 'sawtooth', 91, mix);
    const c = oscillator(ctx, 'triangle', 360, gainNode(ctx, 0.5, mix));
    const jetGain = gainNode(ctx, 0.4, amp);
    const jet = filterNode(ctx, 'bandpass', 900, 1.3, gainNode(ctx, 1.8, jetGain));
    loop(ctx, noise.pink, jet, index * 0.9);
    this.gain = new Smooth(amp.gain, 0, 0.05);
    this.pan = new Smooth(panner.pan, 0, 0.04);
    this.pitch = [new Smooth(a.frequency, 90, 0.035), new Smooth(b.frequency, 91, 0.035), new Smooth(c.frequency, 360, 0.035)];
    this.cut = new Smooth(cut.frequency, 900, 0.05);
    this.jet = new Smooth(jetGain.gain, 0.4, 0.05);
    this.jetHz = new Smooth(jet.frequency, 900, 0.035);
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
    const hz = 58 * semitones(11 * speed ** 0.8 + boost * 2 + ((index * 5) % 7) * 0.55) * doppler;
    this.pitch[0].to(hz, now);
    this.pitch[1].to(hz * 1.013, now);
    this.pitch[2].to(hz * 4.02, now);
    this.cut.to((420 + 1500 * near + 900 * boost) * (0.72 + 0.28 * ahead) * doppler, now);
    this.jet.to(0.3 + 0.5 * boost + 0.5 * near, now);
    this.jetHz.to((650 + 500 * speed) * doppler, now);
    this.pan.to(clamp(side, -0.92, 0.92), now);
    this.gain.to((0.55 + 0.25 * boost) * near ** 1.25 * edge * (0.35 + 0.65 * Math.min(1, speed)), now);
  }
}

export class RivalEngines {
  private readonly voices: RivalVoice[] = [];
  private readonly nearest = new Int32Array(VOICES);
  private readonly distance = new Float64Array(VOICES);

  constructor(ctx: BaseAudioContext, noise: NoiseSet, out: AudioNode) {
    for (let i = 0; i < VOICES; i++) this.voices.push(new RivalVoice(ctx, noise, out, i));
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
