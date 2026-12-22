/** Shared synthesis primitives: noise, impulse responses, shaper curves and click-free parameter control. */

export const SAMPLE_RATE = 48000;

export type Samples = Float32Array<ArrayBuffer>;

export const midiToHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const F3 = 53;
const NATURAL_MINOR = [0, 2, 3, 5, 7, 8, 10];

/**
 * MIDI note for a degree of F natural minor (0 = F3, 7 = F4, negatives go down).
 * Every pitched part goes through this, which keeps the whole soundtrack and the UI in one key.
 */
export function degree(d: number, octave = 0): number {
  return F3 + 12 * (octave + Math.floor(d / 7)) + NATURAL_MINOR[((d % 7) + 7) % 7];
}

export const degreeHz = (d: number, octave = 0): number => midiToHz(degree(d, octave));

/** Yields to the event loop between chunks of background work. */
export const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function toBuffer(channels: Samples[]): AudioBuffer {
  const buffer = new AudioBuffer({
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate: SAMPLE_RATE,
  });
  channels.forEach((data, i) => buffer.copyToChannel(data, i));
  return buffer;
}

export type NoiseKind = 'white' | 'pink' | 'brown';

/** Seamlessly loopable noise at a fixed RMS, so gains mean the same thing for every colour. */
export function noise(kind: NoiseKind, seconds: number, seed: number): Samples {
  const rand = makeRng(seed);
  const n = Math.round(seconds * SAMPLE_RATE);
  const fade = Math.min(4096, n >> 1);
  const raw = new Float32Array(n + fade);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let brown = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = rand() * 2 - 1;
    if (kind === 'white') {
      raw[i] = w;
    } else if (kind === 'pink') {
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      raw[i] = b0 + b1 + b2 + w * 0.1848;
    } else {
      brown = brown * 0.996 + w * 0.06;
      raw[i] = brown;
    }
  }
  const out = raw.slice(0, n);
  for (let i = 0; i < fade; i++) {
    const w = i / fade;
    out[i] = raw[i] * Math.sqrt(w) + raw[n + i] * Math.sqrt(1 - w);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i] * out[i];
  const k = 0.25 / Math.sqrt(sum / n);
  for (let i = 0; i < n; i++) out[i] *= k;
  return out;
}

export const noiseBuffer = (kind: NoiseKind, seconds: number, seed: number): AudioBuffer =>
  toBuffer([noise(kind, seconds, seed)]);

/** Stereo decaying-noise impulse response that darkens as it decays. `slap` adds early reflections. */
export function impulse(seconds: number, bright: number, dark: number, seed: number, slap = 0): AudioBuffer {
  const n = Math.round(seconds * SAMPLE_RATE);
  const channels: Samples[] = [];
  for (let c = 0; c < 2; c++) {
    const rand = makeRng(seed + c * 7919);
    const out = new Float32Array(n);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const p = i / n;
      lp += lerp(bright, dark, Math.sqrt(p)) * (rand() * 2 - 1 - lp);
      const onset = Math.min(1, i / 240);
      out[i] = lp * onset * Math.exp(-6.9 * p) * (1 - p);
    }
    if (slap > 0) {
      for (let k = 1; k <= 6; k++) {
        const at = Math.round((0.011 * k + 0.004 * rand()) * SAMPLE_RATE);
        const amp = slap * 0.72 ** k * (k % 2 ? 1 : -1);
        for (let j = 0; j < 24 && at + j < n; j++) out[at + j] += amp * (1 - j / 24);
      }
    }
    channels.push(out);
  }
  return toBuffer(channels);
}

export function driveCurve(drive: number): Samples {
  const n = 2049;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) curve[i] = Math.tanh(drive * ((2 * i) / (n - 1) - 1)) / norm;
  return curve;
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

/** In-place RBJ biquad, for the drum one-shots that are synthesised sample by sample. */
export function biquad(data: Samples, type: 'lowpass' | 'highpass' | 'bandpass', hz: number, q: number): Samples {
  const w = (2 * Math.PI * hz) / SAMPLE_RATE;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  let b0: number;
  let b1: number;
  if (type === 'bandpass') {
    b0 = alpha / a0;
    b1 = 0;
  } else {
    const k = type === 'lowpass' ? 1 - cos : 1 + cos;
    b0 = k / 2 / a0;
    b1 = (type === 'lowpass' ? k : -k) / a0;
  }
  const b2 = type === 'bandpass' ? -b0 : b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    data[i] = y;
  }
  return data;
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

/**
 * Per-block instead of per-sample automation. Recomputing biquad coefficients or oscillator increments every
 * sample dominates render time, and 2.7 ms steps are inaudible on sweeps and glides.
 */
export function coarse(...params: AudioParam[]): void {
  for (const p of params) p.automationRate = 'k-rate';
}

export function gainNode(ctx: BaseAudioContext, value: number, ...to: (AudioNode | AudioParam)[]): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  for (const d of to) connect(g, d);
  return g;
}

export function filterNode(
  ctx: BaseAudioContext,
  type: BiquadFilterType,
  hz: number,
  q: number,
  ...to: (AudioNode | AudioParam)[]
): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  coarse(f.frequency, f.detune, f.gain, f.Q);
  f.Q.value = q;
  for (const d of to) connect(f, d);
  return f;
}

export function panNode(ctx: BaseAudioContext, pan: number, ...to: AudioNode[]): StereoPannerNode {
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  for (const d of to) p.connect(d);
  return p;
}

export function shaperNode(ctx: BaseAudioContext, curve: Samples, ...to: AudioNode[]): WaveShaperNode {
  const s = ctx.createWaveShaper();
  s.curve = curve;
  for (const d of to) s.connect(d);
  return s;
}

export function connect(from: AudioNode, to: AudioNode | AudioParam): void {
  if (to instanceof AudioParam) from.connect(to);
  else from.connect(to);
}
