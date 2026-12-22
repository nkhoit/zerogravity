/** Small Web Audio building blocks: nodes, curves, a generated reverb and click-free parameter control. */
import { makeRng } from '../sim/math.ts';
import { SAMPLE_RATE } from './bank.ts';

type Samples = Float32Array<ArrayBuffer>;

/** Stereo decaying-noise impulse response that darkens as it decays. `slap` adds early reflections. */
export function impulse(seconds: number, bright: number, dark: number, seed: number, slap = 0): AudioBuffer {
  const n = Math.round(seconds * SAMPLE_RATE);
  const buffer = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SAMPLE_RATE });
  for (let c = 0; c < 2; c++) {
    const rand = makeRng(seed + c * 7919);
    const out = new Float32Array(n);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n;
      lp += (bright + (dark - bright) * Math.sqrt(p)) * (rand() * 2 - 1 - lp);
      out[i] = lp * Math.min(1, i / 240) * Math.exp(-6.9 * p) * (1 - p);
    }
    for (let k = 1; slap > 0 && k <= 6; k++) {
      const at = Math.round((0.011 * k + 0.004 * rand()) * SAMPLE_RATE);
      const amp = slap * 0.72 ** k * (k % 2 ? 1 : -1);
      for (let j = 0; j < 24 && at + j < n; j++) out[at + j] += amp * (1 - j / 24);
    }
    buffer.copyToChannel(out, c);
  }
  return buffer;
}

/** Transparent below `knee`, then bends smoothly so the output can never exceed `ceiling`. */
export function ceilingCurve(knee: number, ceiling: number): Samples {
  const n = 8193;
  const curve = new Float32Array(n);
  const room = ceiling - knee;
  for (let i = 0; i < n; i++) {
    const x = (2 * i) / (n - 1) - 1;
    const a = Math.abs(x);
    curve[i] = a <= knee ? x : Math.sign(x) * (knee + room * Math.tanh((a - knee) / room));
  }
  return curve;
}

/**
 * Continuous AudioParam control. Exponential approach is independent of how often it is called,
 * and unchanged targets are skipped so idle parameters cost nothing.
 */
export class Smooth {
  private readonly param: AudioParam;
  private readonly tau: number;
  private last: number;

  constructor(param: AudioParam, initial: number, tau: number) {
    param.value = initial;
    this.param = param;
    this.tau = tau;
    this.last = initial;
  }

  to(value: number, now: number, tau = this.tau): void {
    const delta = Math.abs(value - this.last);
    if (!(delta > 1e-4 * Math.abs(this.last) + 1e-6) || delta === Infinity) return;
    this.last = value;
    this.param.setTargetAtTime(value, now, tau);
  }
}

export function gainNode(ctx: BaseAudioContext, value: number, ...to: AudioNode[]): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  for (const d of to) g.connect(d);
  return g;
}

export function filterNode(ctx: BaseAudioContext, type: BiquadFilterType, hz: number, q: number, ...to: AudioNode[]): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  f.Q.value = q;
  // Per-block coefficients are inaudible on sweeps and far cheaper.
  for (const p of [f.frequency, f.detune, f.gain, f.Q]) p.automationRate = 'k-rate';
  for (const d of to) f.connect(d);
  return f;
}

export function panNode(ctx: BaseAudioContext, pan: number, ...to: AudioNode[]): StereoPannerNode {
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  for (const d of to) p.connect(d);
  return p;
}
