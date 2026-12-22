/** One-shot effects and UI sounds, all synthesised on demand. Pitched ones use the soundtrack's key. */
import type { NoiseSet } from './engine.ts';
import { clamp, degreeHz, driveCurve, filterNode, gainNode, impulse, panNode, shaperNode } from './synth.ts';

export type SfxName =
  | 'uiMove' | 'uiSelect' | 'uiBack' | 'countdown' | 'go' | 'boost' | 'boostEmpty' | 'dashPad'
  | 'rechargeLoopStart' | 'rechargeLoopStop' | 'wallHit' | 'shipHit' | 'land' | 'lap' | 'finalLap'
  | 'overtake' | 'overtaken' | 'lowEnergy' | 'wrecked' | 'finish' | 'passBy';

interface Envelope {
  /** Delay before the sound starts, attack, hold, decay time constant; seconds. */
  at?: number;
  a?: number;
  hold?: number;
  d: number;
  g: number;
}
interface Tone extends Envelope {
  type?: OscillatorType;
  f: number;
  to?: number;
  glide?: number;
  lp?: number;
  /** FM ratio and index. */
  fm?: readonly [number, number];
  cents?: number;
  pan?: number;
}
interface Burst extends Envelope {
  color?: keyof NoiseSet;
  type?: BiquadFilterType;
  f: number;
  /** Filter sweep targets, each reached after its duration in seconds. */
  sweep?: readonly (readonly [number, number])[];
  q?: number;
  pan?: number;
}

/** Minimum spacing between repeats, so a caller that fires every frame cannot stack voices. */
const MIN_GAP: Partial<Record<SfxName, number>> = {
  wallHit: 0.09, shipHit: 0.09, land: 0.12, passBy: 0.12, boost: 0.15, dashPad: 0.1, boostEmpty: 0.2,
  overtake: 0.2, overtaken: 0.2, lowEnergy: 0.3, uiMove: 0.03,
};

export class SfxPlayer {
  private readonly ctx: BaseAudioContext;
  private readonly noise: NoiseSet;
  private readonly world: AudioNode;
  private readonly ui: AudioNode;
  private readonly hall: AudioNode;
  private readonly crunch = driveCurve(3);
  private readonly lastPlayed = new Map<SfxName, number>();
  private recharge: { gain: GainNode; sources: AudioScheduledSourceNode[] } | null = null;
  private bus: AudioNode;
  private t = 0;

  /** `world` is muted by pause; `ui` is not. */
  constructor(ctx: BaseAudioContext, noise: NoiseSet, world: AudioNode, ui: AudioNode) {
    this.ctx = ctx;
    this.noise = noise;
    this.world = world;
    this.ui = ui;
    this.bus = ui;
    const conv = ctx.createConvolver();
    conv.buffer = impulse(1.5, 0.6, 0.1, 77);
    conv.connect(gainNode(ctx, 0.5, ui));
    this.hall = filterNode(ctx, 'highpass', 300, 0.6, conv);
  }

  play(name: SfxName, intensity: number, pan: number): void {
    const now = this.ctx.currentTime;
    if (now - (this.lastPlayed.get(name) ?? -1e9) < (MIN_GAP[name] ?? 0)) return;
    this.lastPlayed.set(name, now);
    // Scheduling a hair ahead keeps attacks intact when the render quantum has already begun.
    this.t = now + 0.004;
    const i = clamp(Number.isFinite(intensity) ? intensity : 1, 0, 1.5);
    this.voice(name, i, clamp(Number.isFinite(pan) ? pan : 0, -1, 1));
  }

  private route(out: AudioNode, level: number, pan = 0, reverb = 0): void {
    const g = gainNode(this.ctx, level, pan ? panNode(this.ctx, pan, out) : out);
    if (reverb > 0) g.connect(gainNode(this.ctx, reverb, this.hall));
    this.bus = g;
  }

  private envelope(o: Envelope, out: AudioNode): { gain: GainNode; t: number; end: number } {
    const t = this.t + (o.at ?? 0);
    const peak = t + (o.a ?? 0.002);
    const release = peak + (o.hold ?? 0);
    const gain = gainNode(this.ctx, 0, out);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(o.g, peak);
    gain.gain.setTargetAtTime(0, release, o.d);
    return { gain, t, end: release + o.d * 8 };
  }

  private panned(pan: number | undefined): AudioNode {
    return pan ? panNode(this.ctx, pan, this.bus) : this.bus;
  }

  private tone(o: Tone): void {
    const { ctx } = this;
    const { gain, t, end } = this.envelope(o, this.panned(o.pan));
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.detune.value = o.cents ?? 0;
    osc.frequency.setValueAtTime(o.f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + (o.glide ?? o.d * 3));
    osc.connect(o.lp ? filterNode(ctx, 'lowpass', o.lp, 0.8, gain) : gain);
    osc.start(t);
    osc.stop(end);
    if (o.fm) {
      const depth = gainNode(ctx, 0, osc.frequency);
      depth.gain.setValueAtTime(o.f * o.fm[1], t);
      depth.gain.setTargetAtTime(0, t, o.d);
      const mod = ctx.createOscillator();
      mod.frequency.value = o.f * o.fm[0];
      mod.connect(depth);
      mod.start(t);
      mod.stop(end);
    }
  }

  private burst(o: Burst): void {
    const { ctx } = this;
    const { gain, t, end } = this.envelope(o, this.panned(o.pan));
    const src = ctx.createBufferSource();
    src.buffer = this.noise[o.color ?? 'white'];
    src.loop = true;
    const filter = filterNode(ctx, o.type ?? 'bandpass', o.f, o.q ?? 1, gain);
    filter.frequency.setValueAtTime(o.f, t);
    let at = t;
    for (const [hz, after] of o.sweep ?? []) {
      at += after;
      filter.frequency.exponentialRampToValueAtTime(hz, at);
    }
    src.connect(filter);
    src.start(t, Math.random() * 2);
    src.stop(end);
  }

  private voice(name: SfxName, i: number, pan: number): void {
    const { ui, world } = this;
    switch (name) {
      case 'uiMove':
        this.route(ui, 0.5, pan);
        this.tone({ type: 'triangle', f: degreeHz(4, 2), to: degreeHz(0, 2), glide: 0.03, d: 0.018, g: 0.6 });
        this.burst({ f: 5200, q: 1.5, d: 0.006, g: 0.5 });
        break;
      case 'uiSelect':
        this.route(ui, 0.42, pan, 0.25);
        this.tone({ type: 'triangle', f: degreeHz(0, 2), d: 0.05, g: 0.5, fm: [2, 0.6] });
        this.tone({ type: 'triangle', f: degreeHz(4, 2), at: 0.055, d: 0.11, g: 0.6, fm: [2, 0.8] });
        this.burst({ f: 4200, q: 1, d: 0.008, g: 0.5 });
        break;
      case 'uiBack':
        this.route(ui, 0.42, pan, 0.15);
        this.tone({ type: 'triangle', f: degreeHz(4, 1), d: 0.045, g: 0.55 });
        this.tone({ type: 'triangle', f: degreeHz(0, 1), at: 0.05, d: 0.08, g: 0.6 });
        break;
      case 'countdown':
        this.route(ui, 0.42, 0, 0.3);
        this.tone({ type: 'square', f: degreeHz(0, 1), lp: 2200, hold: 0.09, d: 0.035, g: 0.34 });
        this.tone({ f: degreeHz(0, 2), hold: 0.09, d: 0.05, g: 0.5 });
        this.tone({ f: 130, to: 62, glide: 0.06, d: 0.05, g: 0.6 });
        break;
      case 'go':
        this.route(ui, 0.44, 0, 0.45);
        for (const [d, p] of [[0, 0], [4, -0.5], [7, 0.5], [9, 0]]) {
          this.tone({ type: 'sawtooth', f: degreeHz(d, 1) * 0.94, to: degreeHz(d, 1), glide: 0.07, lp: 4200, a: 0.008, hold: 0.28, d: 0.16, g: 0.2, pan: p });
        }
        this.tone({ f: degreeHz(7, 2), hold: 0.2, d: 0.2, g: 0.3 });
        this.burst({ f: 900, sweep: [[7000, 0.3]], q: 0.8, a: 0.05, hold: 0.1, d: 0.14, g: 0.5 });
        this.tone({ f: 170, to: 48, glide: 0.14, d: 0.14, g: 0.9 });
        break;
      case 'boost': {
        this.route(world, 0.5 + 0.35 * i, pan);
        this.tone({ f: 165, to: 36, glide: 0.24, hold: 0.06, d: 0.17, g: 0.95 });
        this.burst({ color: 'pink', f: 2600, sweep: [[320, 0.16], [4200, 0.5]], q: 1.1, a: 0.012, hold: 0.45, d: 0.2, g: 1.35 });
        this.burst({ color: 'white', type: 'highpass', f: 7000, sweep: [[3200, 0.5]], a: 0.2, hold: 0.12, d: 0.2, g: 0.13 });
        const dirt = shaperNode(this.ctx, this.crunch, gainNode(this.ctx, 0.3, filterNode(this.ctx, 'lowpass', 1500, 0.7, this.bus)));
        this.bus = dirt;
        this.tone({ type: 'sawtooth', f: 240, to: 62, glide: 0.15, hold: 0.12, d: 0.1, g: 0.7 });
        this.tone({ type: 'sawtooth', f: 64, to: 250, at: 0.16, a: 0.12, hold: 0.3, glide: 0.55, d: 0.2, g: 0.6 });
        break;
      }
      case 'boostEmpty':
        this.route(world, 0.6, pan);
        this.tone({ type: 'square', f: 190, to: 70, glide: 0.12, lp: 900, d: 0.05, g: 0.5 });
        this.tone({ type: 'square', f: 150, to: 58, glide: 0.12, lp: 700, at: 0.11, d: 0.05, g: 0.4 });
        this.burst({ f: 1500, sweep: [[400, 0.2]], d: 0.06, g: 0.5 });
        break;
      case 'dashPad':
        this.route(world, 0.44 + 0.2 * i, pan, 0.2);
        this.tone({ type: 'sawtooth', f: 180, to: 1400, glide: 0.24, lp: 2600, a: 0.01, hold: 0.14, d: 0.07, g: 0.36 });
        this.tone({ type: 'sawtooth', f: 183, to: 1422, glide: 0.24, lp: 2600, a: 0.01, hold: 0.14, d: 0.07, g: 0.36 });
        this.burst({ color: 'pink', f: 500, sweep: [[5200, 0.26]], q: 1.3, a: 0.02, hold: 0.16, d: 0.1, g: 1.1 });
        this.tone({ f: 140, to: 50, glide: 0.1, d: 0.09, g: 0.8 });
        [0, 4, 7].forEach((d, k) => this.tone({ type: 'triangle', f: degreeHz(d, 2), at: 0.05 + k * 0.045, d: 0.07, g: 0.24, fm: [2, 0.8] }));
        break;
      case 'rechargeLoopStart':
        this.startRecharge(i);
        break;
      case 'rechargeLoopStop':
        this.stopRecharge();
        break;
      case 'wallHit':
        this.route(world, 0.35 + 0.5 * i, pan, 0.12);
        this.tone({ f: 175, to: 44, glide: 0.09, d: 0.08, g: 1 });
        this.burst({ color: 'pink', type: 'lowpass', f: 3800, sweep: [[350, 0.16]], q: 0.8, d: 0.06, g: 1.5 });
        for (const [hz, d, g] of [[307, 0.13, 0.26], [743, 0.1, 0.2], [1181, 0.08, 0.14], [1973, 0.05, 0.08]]) {
          this.tone({ type: 'triangle', f: hz, to: hz * 0.97, d, g, fm: [1.41, 1.2] });
        }
        break;
      case 'shipHit':
        this.route(world, 0.35 + 0.45 * i, pan, 0.08);
        this.tone({ f: 230, to: 66, glide: 0.07, d: 0.055, g: 1 });
        this.burst({ color: 'pink', f: 950, sweep: [[380, 0.1]], q: 0.8, d: 0.045, g: 1.7 });
        this.tone({ type: 'square', f: 940, to: 210, glide: 0.08, lp: 2400, d: 0.035, g: 0.2, fm: [2.7, 2.5] });
        break;
      case 'land':
        this.route(world, 0.3 + 0.5 * i, pan);
        this.tone({ f: 120, to: 34, glide: 0.16, d: 0.11, g: 1.1 });
        this.tone({ type: 'triangle', f: 310, to: 120, glide: 0.07, d: 0.05, g: 0.4 });
        this.burst({ color: 'brown', type: 'lowpass', f: 1300, sweep: [[180, 0.2]], d: 0.09, g: 1.2 });
        this.burst({ f: 3400, sweep: [[1100, 0.25]], q: 0.7, a: 0.03, d: 0.09, g: 0.26 });
        break;
      case 'lap':
        this.route(ui, 0.8, 0, 0.35);
        [0, 2, 4, 6].forEach((d, k) => this.tone({ type: 'triangle', f: degreeHz(d, 2), at: k * 0.075, d: 0.16, g: 0.42, fm: [2, 0.9], pan: (k - 1.5) * 0.3 }));
        this.burst({ f: 6500, q: 0.8, d: 0.14, g: 0.2 });
        break;
      case 'finalLap':
        this.route(ui, 0.46, 0, 0.45);
        // First four notes of the hook, as a brass-like call.
        for (const [step, d, hold] of [[0, 4, 0.1], [1, 7, 0.1], [2, 8, 0.06], [2.67, 9, 0.42]]) {
          for (const [cents, p] of [[-9, -0.45], [9, 0.45]]) {
            this.tone({ type: 'sawtooth', f: degreeHz(d, 1), cents, pan: p, at: 0.05 + step * 0.17, lp: 3400, a: 0.01, hold, d: 0.07, g: 0.3 });
          }
          this.tone({ type: 'square', f: degreeHz(d), at: 0.05 + step * 0.17, lp: 1500, a: 0.01, hold, d: 0.07, g: 0.2 });
        }
        this.tone({ f: 150, to: 38, glide: 0.25, d: 0.2, g: 0.9 });
        this.burst({ f: 5200, q: 0.5, d: 0.3, g: 0.3 });
        break;
      case 'overtake':
        this.route(ui, 0.62, pan, 0.25);
        this.tone({ type: 'triangle', f: degreeHz(0, 2), d: 0.06, g: 0.5, fm: [2, 0.7] });
        this.tone({ type: 'triangle', f: degreeHz(4, 2), at: 0.07, d: 0.15, g: 0.6, fm: [2, 0.9] });
        break;
      case 'overtaken':
        this.route(ui, 0.5, pan, 0.2);
        this.tone({ type: 'triangle', f: degreeHz(2, 1), lp: 1800, d: 0.07, g: 0.6 });
        this.tone({ type: 'triangle', f: degreeHz(-1, 1), lp: 1500, at: 0.08, d: 0.14, g: 0.65 });
        break;
      case 'lowEnergy':
        this.route(ui, 0.45 + 0.15 * i, pan);
        for (const at of [0, 0.15]) {
          this.tone({ type: 'square', f: degreeHz(5, 1), to: degreeHz(4, 1), glide: 0.09, at, lp: 2000, hold: 0.06, d: 0.02, g: 0.4 });
        }
        break;
      case 'wrecked':
        this.route(world, 0.9, pan, 0.3);
        this.tone({ f: 125, to: 26, glide: 0.8, hold: 0.12, d: 0.32, g: 1 });
        this.burst({ color: 'brown', type: 'lowpass', f: 3200, sweep: [[110, 1.4]], hold: 0.1, d: 0.42, g: 1.7 });
        this.burst({ color: 'pink', f: 1700, sweep: [[420, 0.5]], q: 0.7, d: 0.12, g: 1.3 });
        this.tone({ type: 'sawtooth', f: 420, to: 34, glide: 1.3, lp: 1100, hold: 0.3, d: 0.3, g: 0.34 });
        [[0.12, 1210], [0.24, 860], [0.31, 1530], [0.47, 690], [0.66, 1040]].forEach(([at, hz], k) =>
          this.tone({ type: 'triangle', f: hz, at, d: 0.07, g: 0.16, fm: [1.41, 1.8], pan: (k % 2 ? 1 : -1) * 0.6 }));
        break;
      case 'finish':
        this.route(ui, 0.5, 0, 0.6);
        [[5, 7, 9], [6, 8, 10], [7, 9, 11, 14]].forEach((chord, k) => {
          const last = k === 2;
          for (const d of chord) {
            for (const side of [-1, 1]) {
              this.tone({ type: 'sawtooth', f: degreeHz(d), cents: side * 9, pan: side * 0.5, at: k * 0.24, lp: 3600, a: 0.012, hold: last ? 0.7 : 0.12, d: last ? 0.4 : 0.06, g: 0.13 });
            }
          }
          this.tone({ type: 'triangle', f: degreeHz(chord[0], -1), at: k * 0.24, hold: last ? 0.6 : 0.12, d: last ? 0.3 : 0.06, g: 0.4 });
        });
        this.burst({ f: 5600, q: 0.4, at: 0.48, d: 0.5, g: 0.36 });
        this.tone({ f: 150, to: 44, glide: 0.2, at: 0.48, d: 0.2, g: 0.8 });
        break;
      case 'passBy':
        this.route(world, 0.42 + 0.48 * i, pan);
        this.burst({ color: 'pink', f: 700, sweep: [[1900, 0.12], [320, 0.32]], q: 1.3, a: 0.11, hold: 0.02, d: 0.13, g: 1.7 });
        this.tone({ type: 'sawtooth', f: 235, to: 128, glide: 0.3, lp: 1300, a: 0.1, hold: 0.03, d: 0.12, g: 0.3 });
        break;
    }
  }

  private startRecharge(intensity: number): void {
    if (this.recharge) return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const gain = gainNode(ctx, 0, this.world);
    gain.gain.setTargetAtTime(0.22 + 0.1 * intensity, now, 0.05);
    const tremolo = gainNode(ctx, 0.65, gain);
    const sources: AudioScheduledSourceNode[] = [];
    const osc = (type: OscillatorType, hz: number, level: number, pan: number): OscillatorNode => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(hz * 0.97, now);
      o.frequency.setTargetAtTime(hz, now, 0.12);
      o.connect(gainNode(ctx, level, panNode(ctx, pan, tremolo)));
      sources.push(o);
      return o;
    };
    osc('triangle', degreeHz(0, 1), 0.5, -0.3);
    osc('triangle', degreeHz(4, 1), 0.4, 0.3);
    osc('sine', degreeHz(0, 2), 0.32, 0.55);
    osc('sine', degreeHz(4, 2) * 1.004, 0.2, -0.55);
    const pulse = ctx.createOscillator();
    pulse.frequency.value = 11.6;
    pulse.connect(gainNode(ctx, 0.35, tremolo.gain));
    const fizz = ctx.createBufferSource();
    fizz.buffer = this.noise.white;
    fizz.loop = true;
    const band = filterNode(ctx, 'bandpass', 5600, 2.5, gainNode(ctx, 0.5, tremolo));
    const sweep = ctx.createOscillator();
    sweep.frequency.value = 1.45;
    sweep.connect(gainNode(ctx, 700, band.detune));
    fizz.connect(band);
    sources.push(pulse, fizz, sweep);
    for (const s of sources) s.start(now);
    this.recharge = { gain, sources };
  }

  private stopRecharge(): void {
    if (!this.recharge) return;
    const now = this.ctx.currentTime;
    this.recharge.gain.gain.setTargetAtTime(0, now, 0.05);
    for (const s of this.recharge.sources) s.stop(now + 0.5);
    this.recharge = null;
  }
}
