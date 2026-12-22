/** Drum one-shots synthesised sample by sample, and a step sequencer that mixes them into loopable stems. */
import { biquad, makeRng, nextTask, SAMPLE_RATE, type Samples } from './synth.ts';

export interface Hit {
  l: Samples;
  r: Samples;
}

export type DrumName =
  | 'kick' | 'snare' | 'ghost' | 'clap' | 'hat' | 'open' | 'ride' | 'shaker' | 'tom' | 'rim' | 'crash' | 'softKick' | 'softSnare';

export type DrumKit = Record<DrumName, Hit>;

const TAU = Math.PI * 2;

function synth(seconds: number, fn: (t: number) => number): Samples {
  const n = Math.round(seconds * SAMPLE_RATE);
  const out = new Float32Array(n);
  const fade = Math.min(n, 480);
  for (let i = 0; i < n; i++) out[i] = fn(i / SAMPLE_RATE) * Math.min(1, (n - i) / fade);
  return out;
}

const mono = (s: Samples): Hit => ({ l: s, r: s });

function add(into: Samples, from: Samples, gain: number): Samples {
  for (let i = 0; i < Math.min(into.length, from.length); i++) into[i] += from[i] * gain;
  return into;
}

function saturate(s: Samples, drive: number, level: number): Samples {
  for (let i = 0; i < s.length; i++) s[i] = Math.tanh(s[i] * drive) * level;
  return s;
}

function kick(base: number, sweep: number, decay: number, click: number, seed: number): Hit {
  const rand = makeRng(seed);
  let phase = 0;
  const body = synth(0.34, (t) => {
    phase += (TAU * (base + sweep * Math.exp(-t * 30) + sweep * 5 * Math.exp(-t * 210))) / SAMPLE_RATE;
    return Math.sin(phase) * Math.exp(-t * decay) * Math.min(1, t * 2500);
  });
  const tick = biquad(synth(0.02, (t) => (rand() * 2 - 1) * Math.exp(-t * 420)), 'highpass', 2400, 0.7);
  return mono(saturate(add(body, tick, click), 1.9, 0.98));
}

function snare(tone: number, noiseDecay: number, crack: number, level: number, seed: number): Hit {
  const side = (s: number): Samples => {
    const rand = makeRng(s);
    let a = 0;
    let b = 0;
    const body = synth(0.3, (t) => {
      const bend = 1 + 0.55 * Math.exp(-t * 70);
      a += (TAU * tone * bend) / SAMPLE_RATE;
      b += (TAU * tone * 1.62 * bend) / SAMPLE_RATE;
      return (Math.sin(a) * Math.exp(-t * 21) + 0.45 * Math.sin(b) * Math.exp(-t * 32)) * Math.min(1, t * 3000);
    });
    const wires = biquad(synth(0.3, (t) => (rand() * 2 - 1) * Math.exp(-t * noiseDecay)), 'highpass', 1500, 0.6);
    biquad(wires, 'lowpass', 9500, 0.6);
    const snap = biquad(synth(0.03, (t) => (rand() * 2 - 1) * Math.exp(-t * 260)), 'bandpass', 3200, 0.7);
    return saturate(add(add(body, wires, 0.95), snap, crack), 1.7, level);
  };
  return { l: side(seed), r: side(seed + 1) };
}

/** Six inharmonic square partials plus noise: the classic recipe for a synthetic cymbal. */
function cymbal(seconds: number, decay: number, metal: number, hp: number, level: number, seed: number): Hit {
  const partials = [2051, 3043, 3697, 5227, 5411, 8003];
  const side = (s: number): Samples => {
    const rand = makeRng(s);
    const phases = partials.map(() => rand());
    const step = partials.map((f) => (f * (0.995 + rand() * 0.01)) / SAMPLE_RATE);
    const raw = synth(seconds, (t) => {
      let m = 0;
      for (let k = 0; k < 6; k++) {
        phases[k] += step[k];
        if (phases[k] >= 1) phases[k] -= 1;
        m += phases[k] < 0.5 ? 1 : -1;
      }
      return ((m / 6) * metal + (rand() * 2 - 1) * (1 - metal)) * Math.exp(-t * decay) * Math.min(1, t * 1500);
    });
    biquad(biquad(raw, 'highpass', hp, 0.7), 'lowpass', 14500, 0.6);
    for (let i = 0; i < raw.length; i++) raw[i] *= level;
    return raw;
  };
  return { l: side(seed), r: side(seed + 1) };
}

function clap(): Hit {
  const side = (s: number): Samples => {
    const rand = makeRng(s);
    const out = synth(0.24, (t) => {
      let env = 0.8 * Math.exp(-Math.max(0, t - 0.026) * 26) * (t > 0.026 ? 1 : 0);
      for (let k = 0; k < 3; k++) if (t > k * 0.009) env += Math.exp(-(t - k * 0.009) * 260);
      return (rand() * 2 - 1) * env;
    });
    return saturate(biquad(biquad(out, 'bandpass', 1500, 0.8), 'highpass', 700, 0.7), 2.4, 0.6);
  };
  return { l: side(71), r: side(72) };
}

function ping(hz: number, bend: number, decay: number, level: number): Hit {
  let p = 0;
  return mono(
    synth(0.3, (t) => {
      p += (TAU * hz * (1 + bend * Math.exp(-t * 26))) / SAMPLE_RATE;
      return Math.tanh(1.6 * Math.sin(p) * Math.exp(-t * decay)) * level * Math.min(1, t * 2000);
    }),
  );
}

const RECIPES: Record<DrumName, () => Hit> = {
  kick: () => kick(50, 105, 11.5, 0.7, 11),
  softKick: () => kick(46, 60, 9, 0.12, 12),
  snare: () => snare(196, 17, 1.3, 0.92, 21),
  ghost: () => snare(214, 34, 0.7, 0.8, 23),
  softSnare: () => snare(178, 22, 0.3, 0.6, 25),
  clap,
  hat: () => cymbal(0.09, 62, 0.45, 7200, 1.5, 31),
  open: () => cymbal(0.34, 11, 0.5, 6400, 1.1, 33),
  ride: () => cymbal(0.5, 7, 0.72, 5600, 0.8, 35),
  shaker: () => cymbal(0.1, 34, 0, 5200, 0.9, 37),
  crash: () => cymbal(2.4, 2, 0.32, 3000, 0.62, 39),
  tom: () => ping(98, 0.9, 13, 0.8),
  rim: () => ping(830, 0.25, 65, 0.5),
};

let kit: Promise<DrumKit> | undefined;

/** Built once and shared by every track, one drum per task to keep frames flowing. */
export function loadKit(): Promise<DrumKit> {
  kit ??= (async () => {
    const built: Partial<DrumKit> = {};
    for (const name of Object.keys(RECIPES) as DrumName[]) {
      built[name] = RECIPES[name]();
      await nextTask();
    }
    return built as DrumKit;
  })();
  return kit;
}

export interface Lane {
  drum: DrumName;
  gain: number;
  pan?: number;
  /** One 16-step string per bar, cycled. Digits 1-9 are velocity in ninths. */
  bars: string[];
}

export interface StereoLoop {
  l: Samples;
  r: Samples;
}

/** Mixes lanes into a loop whose tails wrap around the end, so it can repeat with no seam. */
export function sequence(kit: DrumKit, lanes: Lane[], bars: number, stepFrames: number, swing: number): StereoLoop {
  const total = bars * 16 * stepFrames;
  const l = new Float32Array(total);
  const r = new Float32Array(total);
  const rand = makeRng(977);
  for (const lane of lanes) {
    const hit = kit[lane.drum];
    const pan = lane.pan ?? 0;
    const gl = lane.gain * Math.min(1, 1 - pan);
    const gr = lane.gain * Math.min(1, 1 + pan);
    for (let bar = 0; bar < bars; bar++) {
      const row = lane.bars[bar % lane.bars.length];
      for (let s = 0; s < 16; s++) {
        const v = row.charCodeAt(s) - 48;
        if (!(v >= 1 && v <= 9)) continue;
        const vel = (v / 9) * (0.94 + rand() * 0.06);
        const at = (bar * 16 + s + (s % 2 ? swing : 0)) * stepFrames;
        let p = Math.round(at) % total;
        for (let i = 0; i < hit.l.length; i++) {
          l[p] += hit.l[i] * gl * vel;
          r[p] += hit.r[i] * gr * vel;
          if (++p === total) p = 0;
        }
      }
    }
  }
  return { l, r };
}
