/**
 * Original soundtrack, composed as scale degrees of F natural minor and rendered off the main thread.
 *
 * Short loopable stems are rendered in parallel OfflineAudioContexts, then a mixdown context arranges them.
 * The mixdown starts PRE_BARS early by playing the end of the arrangement, so reverb tails, delays and
 * compressor state at the loop start already match those at the loop end and the seam is inaudible.
 */
import { loadKit, sequence, type DrumKit, type DrumName, type Lane } from './drums.ts';
import {
  ceilingCurve, coarse, connect, degreeHz, driveCurve, filterNode, gainNode, impulse, lerp, makeRng, nextTask, noiseBuffer,
  panNode, SAMPLE_RATE, shaperNode, toBuffer, type Samples,
} from './synth.ts';

export interface Track {
  buffer: AudioBuffer;
  /** Loop region in seconds. */
  start: number;
  end: number;
  /** Optional loop, phase-locked to the main one, faded in by music intensity. */
  layer?: Track;
}

export type TrackName = 'menu' | 'race' | 'results';

const PRE_BARS = 2;
const JOIN_FRAMES = 2400;

// Tempi are whole frames per 16th so every stem is an exact multiple and nothing drifts.
const RACE_STEP = 4138; // 174.0 BPM
const MENU_STEP = 8276; // 87.0 BPM
const RESULTS_STEP = 7200; // 100 BPM

/** [step, scale degree, length in steps, velocity]. */
type Note = readonly [number, number, number, number?];
/** [bar, length in bars, scale degrees]. */
type Chord = readonly [number, number, readonly number[]];

const CHORDS_A: Chord[] = [
  [0, 2, [0, 4, 9, 11, 13]], // Fm7
  [2, 2, [-2, 2, 7, 11, 13]], // Dbmaj9
  [4, 2, [2, 6, 10, 11, 13]], // Abadd9
  [6, 2, [-1, 3, 8, 10, 13]], // Eb
];
const CHORDS_B: Chord[] = [
  [0, 2, [-2, 2, 7, 9, 11]], // Dbmaj7
  [2, 2, [-1, 3, 8, 10, 13]], // Eb
  [4, 2, [0, 4, 9, 11, 14]], // Fm
  [6, 1, [-3, 1, 6, 10, 13]], // Cm7
  [7, 1, [-1, 3, 6, 10, 13]], // Eb
];
const ROOTS_A = [0, 0, 5, 5, 2, 2, 6, 6];
const ROOTS_B = [5, 5, 6, 6, 0, 0, 4, 6];

// The hook: a 6-6-4 leap to the octave that hangs on the ninth or third, then falls back by step.
const LEAD_A: Note[] = [
  [0, 4, 6], [6, 7, 6], [12, 8, 4], [16, 9, 9], [26, 8, 3], [29, 7, 3],
  [32, 7, 6], [38, 4, 6], [44, 6, 4], [48, 4, 11], [60, 2, 2], [62, 3, 2],
  [64, 4, 6], [70, 6, 6], [76, 7, 4], [80, 8, 9], [90, 7, 3], [93, 6, 3],
  [96, 6, 6], [102, 3, 6], [108, 4, 4], [112, 3, 7], [120, 1, 4], [124, 3, 4],
];
const LEAD_B: Note[] = [
  [0, 4, 6], [6, 7, 6], [12, 8, 4], [16, 9, 8], [24, 11, 8],
  [32, 10, 6], [38, 8, 6], [44, 6, 4], [48, 8, 9], [58, 9, 3], [61, 8, 3],
  [64, 9, 6], [70, 11, 6], [76, 14, 4], [80, 13, 9], [90, 11, 3], [93, 10, 3],
  [96, 8, 6], [102, 10, 6], [108, 11, 4], [112, 10, 8], [120, 8, 4], [124, 6, 4],
];

const BASS_A: Note[][] = [
  [[0, 0, 6], [6, 0, 3], [10, 0, 3], [13, 7, 2, 0.8], [16, 0, 7], [24, 0, 2], [26, 4, 3], [29, 6, 3]],
  [[0, 0, 9], [10, 0, 3], [14, 4, 2], [16, 0, 4], [20, 7, 2, 0.8], [22, 0, 6], [28, 4, 2], [30, 2, 2]],
];
const BASS_B: Note[][] = [
  [[0, 0, 3], [3, 0, 3], [6, 0, 3], [10, 0, 2], [12, 7, 2, 0.8], [14, 0, 2], [16, 0, 3], [19, 0, 3], [22, 4, 2], [24, 0, 4], [28, 7, 2, 0.8], [30, 4, 2]],
  [[0, 0, 5], [6, 0, 3], [10, 0, 3], [13, 4, 3], [16, 0, 3], [19, 7, 2, 0.8], [22, 0, 5], [28, 4, 2], [30, 6, 2]],
];

function bassline(phrases: Note[][], roots: number[]): Note[] {
  const out: Note[] = [];
  for (let pair = 0; pair < 4; pair++) {
    for (const [s, d, len, vel] of phrases[pair % phrases.length]) {
      out.push([pair * 32 + s, roots[pair * 2 + (s >> 4)] + d, len, vel]);
    }
  }
  return out;
}

const heldBass = (roots: number[]): Note[] => roots.map((r, bar) => [bar * 16, r, 15.6]);

function arpeggio(chords: Chord[], order: number[], stepsPerNote: number): Note[] {
  const out: Note[] = [];
  let k = 0;
  for (const [bar, bars, degs] of chords) {
    for (let s = 0; s < bars * 16; s += stepsPerNote, k++) {
      const accent = s % 8 === 0 ? 1 : s % 4 === 2 ? 0.8 : 0.6;
      out.push([bar * 16 + s, degs[order[k % order.length]], stepsPerNote * 0.7, accent]);
    }
  }
  return out;
}

interface OscSpec {
  type: OscillatorType;
  gain: number;
  ratio?: number;
  cents?: number;
  pan?: number;
}

interface Patch {
  oscs: OscSpec[];
  octave: number;
  cutoff: number;
  /** Filter envelope depth in octaves above the cutoff. */
  env: number;
  decay: number;
  q: number;
  attack: number;
  sustain: number;
  release: number;
  glide?: number;
  vibrato?: number;
  drive?: number;
}

const REESE: Patch = {
  oscs: [
    { type: 'sawtooth', gain: 0.3, cents: -13, pan: -0.55 },
    { type: 'sawtooth', gain: 0.3, cents: 14, pan: 0.55 },
    { type: 'sawtooth', gain: 0.3, cents: 2 },
    { type: 'sawtooth', gain: 0.14, ratio: 2, cents: -9, pan: 0.4 },
    { type: 'sawtooth', gain: 0.14, ratio: 2, cents: 11, pan: -0.4 },
  ],
  octave: -1, cutoff: 620, env: 1.1, decay: 0.16, q: 3, attack: 0.004, sustain: 0.85, release: 0.02, glide: 0.014, drive: 2.6,
};
const SUB: Patch = {
  oscs: [{ type: 'sine', gain: 0.8 }, { type: 'triangle', gain: 0.18, ratio: 2 }],
  octave: -2, cutoff: 260, env: 0, decay: 0.1, q: 0.5, attack: 0.005, sustain: 0.95, release: 0.018, glide: 0.01,
};
const LEAD: Patch = {
  oscs: [
    { type: 'sawtooth', gain: 0.3 },
    { type: 'sawtooth', gain: 0.24, cents: 11, pan: 0.6 },
    { type: 'sawtooth', gain: 0.24, cents: -12, pan: -0.6 },
    { type: 'square', gain: 0.17, ratio: 0.5 },
    { type: 'sine', gain: 0.2 },
  ],
  octave: 1, cutoff: 2300, env: 0.9, decay: 0.22, q: 0.9, attack: 0.005, sustain: 0.8, release: 0.045, glide: 0.013, vibrato: 7,
};
const PLUCK: Patch = {
  oscs: [{ type: 'sawtooth', gain: 0.32, cents: 5, pan: -0.3 }, { type: 'square', gain: 0.22, cents: -5, pan: 0.3 }],
  octave: 1, cutoff: 620, env: 2.3, decay: 0.05, q: 2, attack: 0.002, sustain: 0.12, release: 0.03,
};
const BELL: Patch = {
  oscs: [
    { type: 'sine', gain: 0.5 },
    { type: 'sine', gain: 0.2, ratio: 2, cents: 3, pan: 0.4 },
    { type: 'sine', gain: 0.09, ratio: 3, cents: -4, pan: -0.4 },
    { type: 'triangle', gain: 0.12, ratio: 0.5 },
  ],
  octave: 1, cutoff: 3600, env: 1, decay: 0.3, q: 0.5, attack: 0.004, sustain: 0.28, release: 0.4,
};
const KEYS: Patch = {
  oscs: [
    { type: 'triangle', gain: 0.5 },
    { type: 'sine', gain: 0.22, ratio: 2, cents: 4, pan: 0.35 },
    { type: 'sawtooth', gain: 0.1, cents: -6, pan: -0.35 },
  ],
  octave: 1, cutoff: 1500, env: 1.1, decay: 0.2, q: 0.6, attack: 0.004, sustain: 0.45, release: 0.12, vibrato: 4,
};
const ACID: Patch = {
  oscs: [{ type: 'sawtooth', gain: 0.4 }, { type: 'square', gain: 0.2, ratio: 0.5 }],
  octave: 0, cutoff: 500, env: 2.4, decay: 0.045, q: 7, attack: 0.002, sustain: 0.3, release: 0.02, glide: 0.006, drive: 1.6,
};

/** A monophonic synth driven entirely by parameter automation: a handful of nodes for any number of notes. */
function monoSynth(ctx: BaseAudioContext, out: AudioNode, notes: Note[], patch: Patch, step: number, t0: number): void {
  const amp = gainNode(ctx, 0, out);
  const filter = filterNode(ctx, 'lowpass', patch.cutoff, patch.q);
  if (patch.drive) filter.connect(shaperNode(ctx, driveCurve(patch.drive), amp));
  else filter.connect(amp);

  const last = notes[notes.length - 1];
  const stopAt = t0 + (last[0] + last[2]) * step + patch.release * 8;
  const oscs = patch.oscs.map((spec) => {
    const osc = ctx.createOscillator();
    osc.type = spec.type;
    osc.detune.value = spec.cents ?? 0;
    coarse(osc.frequency, osc.detune);
    osc.connect(gainNode(ctx, spec.gain, spec.pan ? panNode(ctx, spec.pan, filter) : filter));
    osc.start(0);
    osc.stop(stopAt);
    return osc;
  });
  if (patch.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.4;
    const depth = gainNode(ctx, patch.vibrato, ...oscs.map((o) => o.detune));
    lfo.connect(depth);
    lfo.start(0);
    lfo.stop(stopAt);
  }

  notes.forEach(([s, d, len, vel = 1], i) => {
    const t = t0 + s * step;
    const hz = degreeHz(d, patch.octave);
    oscs.forEach((osc, k) => {
      const f = hz * (patch.oscs[k].ratio ?? 1);
      if (i === 0 || !patch.glide) osc.frequency.setValueAtTime(f, i === 0 ? 0 : t);
      else osc.frequency.setTargetAtTime(f, t, patch.glide);
    });
    amp.gain.setTargetAtTime(vel, t, patch.attack);
    amp.gain.setTargetAtTime(vel * patch.sustain, t + patch.attack * 4, patch.decay);
    amp.gain.setTargetAtTime(0, t + Math.max(len * step - 0.014, patch.attack * 5), patch.release);
    if (patch.env) {
      filter.frequency.setTargetAtTime(patch.cutoff * 2 ** (patch.env * vel), t, 0.002);
      filter.frequency.setTargetAtTime(patch.cutoff, t + 0.012, patch.decay);
    }
  });
}

const SAW_SPREAD = [-15, -7, 1, 8, 14];

function supersaw(ctx: BaseAudioContext, out: AudioNode, chords: Chord[], bar: number, t0: number, attack: number, release: number): void {
  const rand = makeRng(4242);
  const tone = filterNode(ctx, 'highpass', 150, 0.6, out);
  for (const [at, bars, degs] of chords) {
    const t = t0 + at * bar;
    const end = t + bars * bar;
    const env = gainNode(ctx, 0, tone);
    env.gain.setTargetAtTime(1 / degs.length, t, attack);
    env.gain.setTargetAtTime(0, end - 0.01, release);
    const sides = [panNode(ctx, -0.75, env), panNode(ctx, 0, env), panNode(ctx, 0.75, env)];
    for (const d of degs) {
      const hz = degreeHz(d);
      SAW_SPREAD.forEach((cents, k) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = hz;
        osc.detune.value = cents + rand() * 3;
        osc.connect(sides[(k + (d & 1)) % 3]);
        // Oscillators always start at phase zero; staggered starts avoid a coherent zap on the attack.
        osc.start(Math.max(0, t - rand() * 0.03));
        osc.stop(end + release * 8);
      });
    }
  }
}

interface Stem {
  buffer: AudioBuffer;
  start: number;
  bars: number;
}

const STEM_LEAD = 2400;

async function renderStem(
  bars: number,
  stepFrames: number,
  tail: number,
  build: (ctx: OfflineAudioContext, step: number, t0: number) => void,
): Promise<Stem> {
  const frames = bars * 16 * stepFrames;
  const tailFrames = Math.round(tail * SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, STEM_LEAD + frames + tailFrames, SAMPLE_RATE);
  build(ctx, stepFrames / SAMPLE_RATE, STEM_LEAD / SAMPLE_RATE);
  const buffer = await ctx.startRendering();
  for (let c = 0; c < 2; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < tailFrames; i++) d[STEM_LEAD + i] += d[STEM_LEAD + frames + i];
  }
  return { buffer, start: STEM_LEAD / SAMPLE_RATE, bars };
}

function drumStem(kit: DrumKit, lanes: Lane[], bars: number, stepFrames: number, swing: number): Stem {
  const { l, r } = sequence(kit, lanes, bars, stepFrames, swing);
  return { buffer: toBuffer([l, r]), start: 0, bars };
}

/** Control-rate loops, connected to AudioParams rather than to the audio path. */
async function controlStem(
  rows: string[],
  stepFrames: number,
  shape: (sinceSteps: number, active: boolean) => number,
): Promise<Stem> {
  await nextTask();
  const total = rows.length * 16 * stepFrames;
  const out: Samples = new Float32Array(total);
  const row = rows.join('');
  let since = 1e9;
  for (let pass = 0; pass < 2; pass++) {
    for (let s = 0; s < row.length; s++) {
      const on = row[s] !== '.';
      const starts = on && row[s] !== '-';
      if (starts) since = 0;
      for (let i = 0; i < stepFrames; i++) {
        out[s * stepFrames + i] = shape(since, on);
        since += 1 / stepFrames;
      }
    }
  }
  const a = 1 - Math.exp(-1 / (0.0012 * SAMPLE_RATE));
  let y = out[total - 1];
  for (let i = 0; i < total; i++) {
    y += a * (out[i] - y);
    out[i] = y;
  }
  return { buffer: toBuffer([out]), start: 0, bars: rows.length };
}

const duckShape = (since: number): number => {
  const p = Math.min(1, Math.max(0, since - 0.35) / 2.6);
  return -((1 - p) ** 1.6);
};
const gateShape = (since: number, on: boolean): number => (on ? 0.6 + 0.4 * Math.exp(-since * 0.8) : 0);

/**
 * One window of a cyclic arrangement. It starts PRE_BARS early, wrapping past bar zero if needed, so that
 * windows rendered in parallel join up with each other and with the loop start.
 */
class Timeline {
  readonly ctx: OfflineAudioContext;
  readonly barSec: number;
  private readonly bars: number;
  private readonly from: number;
  private readonly to: number;

  constructor(bars: number, stepFrames: number, from: number, to: number) {
    this.bars = bars;
    this.barSec = (stepFrames * 16) / SAMPLE_RATE;
    this.from = from - PRE_BARS;
    this.to = to;
    this.ctx = new OfflineAudioContext(2, (to - this.from) * 16 * stepFrames, SAMPLE_RATE);
  }

  private at(bar: number): number {
    return (bar - this.from) * this.barSec;
  }

  /** Calls `fn` with the context time of `bar`, if it starts inside this window. */
  event(bar: number, fn: (at: number) => void): void {
    for (const b of [bar, bar - this.bars]) if (b >= this.from && b < this.to) fn(this.at(b));
  }

  /** Loops `stem` from one bar to another, into an audio input or an AudioParam. */
  play(stem: Stem, from: number, to: number, dest: AudioNode | AudioParam, gain = 1): void {
    for (const shift of [0, -this.bars]) {
      const first = Math.max(from + shift, this.from);
      const last = Math.min(to + shift, this.to);
      if (last <= first) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = stem.buffer;
      src.loop = true;
      src.loopStart = stem.start;
      src.loopEnd = stem.start + stem.bars * this.barSec;
      const t0 = this.at(first);
      const t1 = this.at(last);
      const edge = gainNode(this.ctx, 0, dest);
      edge.gain.setValueAtTime(0, t0);
      edge.gain.linearRampToValueAtTime(gain, t0 + 0.0008);
      if (last === to + shift) {
        edge.gain.setValueAtTime(gain, t1 - 0.005);
        edge.gain.linearRampToValueAtTime(0, t1);
      }
      connect(src, edge);
      src.start(t0, stem.start + ((first - shift) % stem.bars) * this.barSec);
      src.stop(t1 + 0.01);
    }
  }

  /** Breakpoint automation in bars. Repeat a bar to jump; `log` interpolates geometrically (for Hz). */
  ride(param: AudioParam, points: [number, number][], log = false): void {
    const perBar = 64;
    const n = (this.to - this.from) * perBar;
    const curve = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) {
      let bar = this.from + i / perBar;
      if (bar < 0) bar += this.bars;
      let k = 0;
      while (k < points.length - 2 && bar >= points[k + 1][0]) k++;
      const [b0, v0] = points[k];
      const [b1, v1] = points[k + 1];
      const p = b1 > b0 ? Math.min(1, (bar - b0) / (b1 - b0)) : 1;
      curve[i] = log ? v0 * (v1 / v0) ** p : lerp(v0, v1, p);
    }
    param.setValueCurveAtTime(curve, 0, this.ctx.length / SAMPLE_RATE);
  }
}

/** Renders the windows between `cuts` in parallel and joins them into one seamless loop. */
async function arrange(bars: number, stepFrames: number, cuts: number[], build: (line: Timeline) => void): Promise<Track> {
  const barFrames = 16 * stepFrames;
  const parts: Promise<AudioBuffer>[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const line = new Timeline(bars, stepFrames, cuts[k], cuts[k + 1]);
    build(line);
    parts.push(line.ctx.startRendering());
    await nextTask();
  }
  const buffer = new AudioBuffer({ length: bars * barFrames, numberOfChannels: 2, sampleRate: SAMPLE_RATE });
  for (let k = 0; k < parts.length; k++) {
    const part = await parts[k];
    for (let c = 0; c < 2; c++) {
      buffer.copyToChannel(part.getChannelData(c).subarray(PRE_BARS * barFrames), c, cuts[k] * barFrames);
    }
    await nextTask();
  }
  // The pre-roll repeats the end of the previous window, so crossfading the two hides any residue in long echoes.
  for (let k = 0; k < parts.length; k++) {
    const part = await parts[k];
    for (let c = 0; c < 2; c++) {
      const out = buffer.getChannelData(c);
      const next = part.getChannelData(c);
      const base = (cuts[k] === 0 ? bars : cuts[k]) * barFrames;
      for (let i = 1; i <= JOIN_FRAMES; i++) {
        const w = 1 - i / (JOIN_FRAMES + 1);
        out[base - i] += w * (next[PRE_BARS * barFrames - i] - out[base - i]);
      }
    }
  }
  return { buffer, start: 0, end: buffer.duration };
}

/** `level` also undoes the make-up gain that browsers build into the compressor. */
function masterChain(ctx: BaseAudioContext, input: number, level: number, threshold: number): GainNode {
  const out = shaperNode(ctx, ceilingCurve(0.7, 0.93), ctx.destination);
  const post = gainNode(ctx, level, out);
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = threshold;
  glue.ratio.value = 2.5;
  glue.knee.value = 8;
  glue.attack.value = 0.012;
  glue.release.value = 0.14;
  glue.connect(post);
  const air = filterNode(ctx, 'highshelf', 5200, 0.7, glue);
  air.gain.value = 4;
  return gainNode(ctx, input, filterNode(ctx, 'highpass', 30, 0.7, air));
}

/** Returns the send input. */
function reverb(ctx: BaseAudioContext, ir: AudioBuffer, wet: number, out: AudioNode): AudioNode {
  const conv = ctx.createConvolver();
  conv.buffer = ir;
  conv.connect(gainNode(ctx, wet, out));
  return filterNode(ctx, 'highpass', 260, 0.6, conv);
}

/** Ping-pong delay; returns the send input. */
function pingPong(ctx: BaseAudioContext, time: number, feedback: number, wet: number, out: AudioNode): AudioNode {
  const input = filterNode(ctx, 'highpass', 380, 0.6);
  const a = ctx.createDelay(1.5);
  const b = ctx.createDelay(1.5);
  a.delayTime.value = time;
  b.delayTime.value = time;
  const tone = filterNode(ctx, 'lowpass', 3600, 0.5, a);
  input.connect(tone);
  a.connect(b);
  b.connect(gainNode(ctx, feedback, tone));
  a.connect(panNode(ctx, -0.7, gainNode(ctx, wet, out)));
  b.connect(panNode(ctx, 0.7, gainNode(ctx, wet, out)));
  return input;
}

const RACE_KICK_A = ['9.........9.....', '9..7......9.....', '9.........9..7..', '9..7..9...9.....', '9.........9.....', '9..7......9.....', '9.........9..7..', '9..9..9...9.....'];
const RACE_KICK_B = ['9..9......9..8..', '9.....8...9.....', '9..9......9.8...', '9..8..9...9..9..', '9..9......9..8..', '9.....8...9.....', '9..9......9.8...', '9..9..9..9......'];
const BUILD_KICK = ['9...9...9...9...', '9...9...9...9...', '9...9...9...9...', '9...9...9...9...', '9...9...9...9...', '9...9...9...9...', '9...9...9...9...', '9.9.9.9.........'];

async function raceDrums(kit: DrumKit): Promise<Record<'intro' | 'build' | 'dropA' | 'dropB' | 'calm' | 'layer', Stem>> {
  const make = async (lanes: Lane[], bars = 8): Promise<Stem> => {
    await nextTask();
    return drumStem(kit, lanes, bars, RACE_STEP, 0.1);
  };
  const lane = (drum: DrumName, gain: number, bars: string[], pan = 0): Lane => ({ drum, gain, bars, pan });
  const backbeat = '....9.......9...';
  return {
    intro: await make([
      lane('kick', 0.62, ['9.........7.....', '9.....6...7.....', '9.........7.....', '9..6..6...7..6..']),
      lane('rim', 0.4, ['......5.....5..3', '...4......5...3.'], 0.3),
      lane('hat', 0.3, ['5.3.7.3.5.3.7.35', '5.337.3.5.3.7343'], -0.15),
      lane('shaker', 0.24, ['5363536353635363'], 0.3),
      lane('open', 0.2, ['..6...6...6...6.']),
      lane('ghost', 0.3, ['................', '.......4.3......', '................', '.......4.3.5.567']),
    ], 4),
    build: await make([
      lane('kick', 0.7, BUILD_KICK),
      lane('snare', 0.42, ['....6.......6...', '....6.......6.6.', '5...5...5...5...', '5...5...5...5.5.', '5.5.5.5.6.6.6.6.', '6.6.6.6.6.6.6.66', '5555666677778888', '888899999999....']),
      lane('clap', 0.3, ['................', '................', '6...6...6...6...', '6...6...6...6...', '6...6...6...6...', '6...6...6...6...', '7...7...7...7...', '8...8...9.......']),
      lane('hat', 0.32, ['..7...7...7...7.'], -0.15),
      lane('shaker', 0.26, ['5363536353635363'], 0.3),
    ]),
    dropA: await make([
      lane('kick', 0.86, RACE_KICK_A),
      lane('snare', 0.7, [backbeat, backbeat, backbeat, '....9.......9..5', backbeat, backbeat, backbeat, '....9..6.66.9797']),
      lane('clap', 0.3, [backbeat]),
      lane('ghost', 0.34, ['.......3.4.....3', '..3....4.3....34', '.......3.4..3...', '..3....4.3.4....']),
      lane('hat', 0.34, ['5.3.7.3.5.3.7.35', '5.337.3.5.3.7343', '5.3.7.3.5.337.3.', '5.3.7.3353.37343'], -0.18),
      lane('open', 0.24, ['..7...7...7...7.', '..7...7...7...5.']),
      lane('shaker', 0.2, ['4353435343534353'], 0.35),
      lane('tom', 0.42, ['................', '................', '................', '.............6.5', '................', '................', '................', '........7.6.5.4.']),
    ]),
    dropB: await make([
      lane('kick', 0.86, RACE_KICK_B),
      lane('snare', 0.7, ['....9.......9...', '....9..5....9...', '....9.......9..5', '....9..5.5..9...', '....9.......9...', '....9..5....9..5', '....9.......9...', '....9..7..8.9999']),
      lane('clap', 0.34, [backbeat]),
      lane('ghost', 0.4, ['.......4.5.....4', '..4......5....4.', '..4....4.5......', '..4......5.4..4.']),
      lane('hat', 0.32, ['5353735353537353', '5.337.3.5.337343'], -0.18),
      lane('ride', 0.3, ['8.5.8.5.8.5.8.5.', '8.5.8.5.8.5.8.58'], 0.2),
      lane('open', 0.24, ['..7...7...7...7.']),
      lane('tom', 0.42, ['................', '................', '................', '.........6....5.', '................', '................', '................', '.........7.6....']),
    ]),
    calm: await make([
      lane('softKick', 0.6, ['9...............', '................', '9...............', '..........6.....']),
      lane('shaker', 0.2, ['5.3.6.3.5.3.6.3.'], 0.3),
      lane('rim', 0.32, ['............5...', '......4.....5..3'], -0.25),
    ], 4),
    layer: await make([
      lane('ride', 0.42, ['9.6.9.6.9.6.9.6.'], -0.25),
      lane('shaker', 0.34, ['6474647464746474'], 0.3),
      lane('clap', 0.34, ['....9.......9...', '....9.......9...', '....9.......9...', '....9.......9.6.']),
      lane('tom', 0.34, ['..............5.', '...6........5...'], 0.2),
    ], 4),
  };
}

function reeseStem(notes: Note[], wobble: number): Promise<Stem> {
  return renderStem(8, RACE_STEP, 0.3, (ctx, step, t0) => {
    monoSynth(ctx, gainNode(ctx, 0.4, ctx.destination), notes, SUB, step, t0);

    const mid = gainNode(ctx, 0.34, ctx.destination);
    const notch = filterNode(ctx, 'notch', 700, 1.1, mid);
    const swirl = filterNode(ctx, 'allpass', 420, 0.8, notch);
    const formant = filterNode(ctx, 'peaking', 900, 2.2, swirl);
    formant.gain.value = 7;
    const body = filterNode(ctx, 'highpass', 105, 0.7, formant);
    monoSynth(ctx, body, notes, REESE, step, t0);

    // LFO rates are whole cycles per 8 bars so the movement loops too.
    const loop = 128 * step;
    const lfo = (cycles: number, depth: number, type: OscillatorType, ...to: AudioParam[]): void => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = cycles / loop;
      o.connect(gainNode(ctx, depth, ...to));
      o.start(t0);
    };
    lfo(2, 1500, 'sine', notch.detune);
    lfo(5, 1100, 'triangle', swirl.detune);
    lfo(wobble, 900, 'sine', formant.detune);
  });
}

async function renderRaceLayer(kitStem: Stem): Promise<Track> {
  // Only F, C and Eb: those tones sit inside every chord of both progressions.
  const riff: Note[] = [];
  const cell = [0, 0, 7, 0, 4, 0, 7, 6, 0, 0, 7, 0, 4, 7, 6, 4];
  for (let s = 0; s < 128; s++) riff.push([s, cell[(s + (s >> 5) * 2) % 16], 0.75, s % 4 === 2 ? 1 : s % 2 ? 0.55 : 0.75]);
  const lead = await renderStem(8, RACE_STEP, 0.3, (ctx, step, t0) => monoSynth(ctx, ctx.destination, riff, ACID, step, t0));
  const pump = await controlStem(['9...9...9...9...'], RACE_STEP, duckShape);
  return arrange(8, RACE_STEP, [0, 8], (line) => {
    const { ctx } = line;
    const out = gainNode(ctx, 0.9, ctx.destination);
    line.play(kitStem, 0, 8, out, 0.62);
    const duck = gainNode(ctx, 1, out);
    line.play(pump, 0, 8, duck.gain, 0.45);
    const send = pingPong(ctx, line.barSec * (3 / 16), 0.3, 0.3, duck);
    line.play(lead, 0, 8, filterNode(ctx, 'highpass', 300, 0.7, gainNode(ctx, 0.3, duck, send)));
  });
}

async function renderRace(): Promise<Track> {
  const kit = await loadKit();
  const drums = await raceDrums(kit);
  await nextTask();

  const pending: Promise<Stem>[] = [];
  const queue = async (stem: Promise<Stem>): Promise<void> => {
    pending.push(stem);
    await nextTask();
  };
  const arpOrder = [0, 2, 1, 3, 2, 4, 3, 1, 0, 2, 4, 3, 1, 3, 2, 4];
  await queue(renderStem(8, RACE_STEP, 0.8, (ctx, step, t0) => supersaw(ctx, ctx.destination, CHORDS_A, step * 16, t0, 0.006, 0.07)));
  await queue(renderStem(8, RACE_STEP, 0.8, (ctx, step, t0) => supersaw(ctx, ctx.destination, CHORDS_B, step * 16, t0, 0.006, 0.07)));
  await queue(reeseStem(bassline(BASS_A, ROOTS_A), 16));
  await queue(reeseStem(bassline(BASS_B, ROOTS_B), 42));
  await queue(renderStem(8, RACE_STEP, 0.6, (ctx, step, t0) => monoSynth(ctx, ctx.destination, LEAD_A, LEAD, step, t0)));
  await queue(renderStem(8, RACE_STEP, 0.6, (ctx, step, t0) => monoSynth(ctx, ctx.destination, LEAD_B, LEAD, step, t0)));
  await queue(renderStem(8, RACE_STEP, 0.4, (ctx, step, t0) => monoSynth(ctx, ctx.destination, arpeggio(CHORDS_A, arpOrder, 1), PLUCK, step, t0)));
  await queue(renderStem(8, RACE_STEP, 0.4, (ctx, step, t0) => monoSynth(ctx, ctx.destination, arpeggio(CHORDS_B, arpOrder, 1), PLUCK, step, t0)));
  await queue(renderStem(8, RACE_STEP, 0.3, (ctx, step, t0) => monoSynth(ctx, ctx.destination, heldBass(ROOTS_A), SUB, step, t0)));
  await queue(renderStem(8, RACE_STEP, 0.3, (ctx, step, t0) => monoSynth(ctx, ctx.destination, heldBass(ROOTS_B), SUB, step, t0)));
  const layerPending = renderRaceLayer(drums.layer);
  const [chordsA, chordsB, reeseA, reeseB, leadA, leadB, arpA, arpB, subA, subB] = await Promise.all(pending);

  const duckA = await controlStem(RACE_KICK_A, RACE_STEP, duckShape);
  const duckB = await controlStem(RACE_KICK_B, RACE_STEP, duckShape);
  const duckBuild = await controlStem(BUILD_KICK, RACE_STEP, duckShape);
  const stabGate = await controlStem(['..9-....9-....9.', '..9-...9..9-....'], RACE_STEP, gateShape);
  const pumpGate = await controlStem(['9-.9-.9-.9-.9-9-', '9-.9-.9-9-.9-.9-'], RACE_STEP, gateShape);
  await nextTask();
  const crash = toBuffer([kit.crash.l, kit.crash.r]);
  const reversed = toBuffer([kit.crash.l.slice().reverse(), kit.crash.r.slice().reverse()]);
  const hiss = noiseBuffer('white', 2, 909);
  const ir = impulse(1.9, 0.6, 0.1, 5150);
  await nextTask();

  // Cuts sit where no riser or crash is ringing across the pre-roll start.
  const track = arrange(80, RACE_STEP, [0, 20, 42, 60, 80], (line) => {
    const { ctx } = line;
    const master = masterChain(ctx, 0.4, 0.84, -20);
    // Quieter breakdowns give the drops somewhere to land.
    line.ride(master.gain, [[0, 0.36], [8, 0.36], [16, 0.33], [16, 0.42], [40, 0.42], [40, 0.27], [48, 0.28], [56, 0.33], [56, 0.42], [72, 0.42], [80, 0.36]]);
    const hall = reverb(ctx, ir, 0.5, master);
    const echo = pingPong(ctx, line.barSec * (3 / 16), 0.36, 0.34, master);

    const drumBus = gainNode(ctx, 1, master);
    const drumTone = filterNode(ctx, 'highpass', 20, 0.7, drumBus);
    line.ride(drumTone.frequency, [[0, 160], [4, 90], [8, 20], [14, 40], [16, 260], [16, 20], [54, 40], [56, 260], [56, 20], [76, 20], [80, 160]], true);
    line.play(drums.intro, 0, 8, drumTone, 0.95);
    line.play(drums.build, 8, 16, drumTone, 0.85);
    line.play(drums.dropA, 16, 40, drumTone);
    line.play(drums.calm, 40, 48, drumTone, 0.9);
    line.play(drums.build, 48, 56, drumTone, 0.85);
    line.play(drums.dropB, 56, 72, drumTone);
    line.play(drums.dropA, 72, 80, drumTone, 0.92);

    const ducked = (depth: number, ...to: AudioNode[]): GainNode => {
      const g = gainNode(ctx, 1, ...to);
      line.play(duckBuild, 0, 16, g.gain, depth * 0.7);
      line.play(duckA, 16, 40, g.gain, depth);
      line.play(duckBuild, 48, 56, g.gain, depth * 0.7);
      line.play(duckB, 56, 72, g.gain, depth);
      line.play(duckA, 72, 80, g.gain, depth);
      return g;
    };

    const bassTone = filterNode(ctx, 'lowpass', 8000, 0.6, ducked(0.62, gainNode(ctx, 0.95, master)));
    line.ride(bassTone.frequency, [[0, 260], [4, 300], [14, 900], [16, 1400], [20, 3200], [24, 1800], [31, 5200], [36, 2200], [40, 6000], [40, 300], [56, 500], [56, 3000], [60, 7000], [64, 2600], [71, 8000], [76, 1500], [80, 260]], true);
    line.play(subA, 0, 8, bassTone, 0.32);
    line.play(subA, 8, 15, bassTone, 0.34);
    line.play(reeseA, 16, 40, bassTone);
    line.play(subB, 40, 55, bassTone, 0.36);
    line.play(reeseB, 56, 72, bassTone);
    line.play(reeseA, 72, 80, bassTone, 0.95);

    const padDuck = ducked(0.66, master, gainNode(ctx, 0.5, hall));
    const padTone = filterNode(ctx, 'lowpass', 2000, 0.7, padDuck);
    line.ride(padTone.frequency, [[0, 700], [8, 1500], [15.5, 7000], [16, 1600], [24, 1800], [32, 3000], [40, 6500], [40, 2400], [48, 4000], [55.5, 12000], [56, 7500], [64, 9500], [72, 9500], [72, 3500], [80, 700]], true);
    const pad = gainNode(ctx, 0.5, padTone);
    line.ride(pad.gain, [[0, 0.5], [8, 0.5], [16, 0.52], [16, 0.16], [24, 0.2], [32, 0.3], [40, 0.36], [40, 0.6], [56, 0.52], [56, 0.44], [72, 0.44], [72, 0.3], [80, 0.5]]);
    line.play(chordsA, 0, 40, pad);
    line.play(chordsB, 40, 72, pad);
    line.play(chordsA, 72, 80, pad);

    const stabTone = filterNode(ctx, 'lowpass', 4200, 1.2, gainNode(ctx, 1, padDuck, gainNode(ctx, 0.4, echo)));
    line.ride(stabTone.frequency, [[0, 900], [16, 1500], [24, 4200], [40, 5200], [56, 3500], [72, 8000], [80, 900]], true);
    const stab = gainNode(ctx, 0, stabTone);
    line.play(stabGate, 16, 40, stab.gain, 0.42);
    line.play(pumpGate, 56, 72, stab.gain, 0.36);
    line.play(stabGate, 72, 78, stab.gain, 0.3);
    line.play(chordsA, 16, 40, stab);
    line.play(chordsB, 56, 72, stab);
    line.play(chordsA, 72, 80, stab);

    const leadOut = ducked(0.3, gainNode(ctx, 1, master, gainNode(ctx, 0.42, echo), gainNode(ctx, 0.34, hall)));
    const leadTone = filterNode(ctx, 'lowpass', 5000, 0.7, leadOut);
    line.ride(leadTone.frequency, [[0, 700], [8, 800], [16, 3000], [24, 5200], [40, 6500], [40, 1900], [48, 2800], [56, 6000], [56, 6500], [72, 7500], [72, 1200], [80, 700]], true);
    line.play(leadA, 8, 16, leadTone, 0.36);
    line.play(leadA, 24, 40, leadTone, 0.56);
    line.play(leadB, 40, 56, leadTone, 0.5);
    line.play(leadB, 56, 72, leadTone, 0.6);
    line.play(leadA, 72, 80, leadTone, 0.26);

    const arpTone = filterNode(ctx, 'lowpass', 3000, 0.8, ducked(0.4, gainNode(ctx, 1, master, gainNode(ctx, 0.35, echo), gainNode(ctx, 0.2, hall))));
    line.ride(arpTone.frequency, [[0, 900], [8, 2600], [16, 6000], [16, 1400], [24, 2400], [40, 4500], [40, 900], [48, 1800], [56, 7000], [72, 6000], [80, 900]], true);
    line.play(arpA, 0, 16, arpTone, 0.7);
    line.play(arpA, 16, 40, arpTone, 0.42);
    line.play(arpB, 44, 56, arpTone, 0.55);
    line.play(arpB, 56, 72, arpTone, 0.46);
    line.play(arpA, 72, 80, arpTone, 0.6);

    const fx = gainNode(ctx, 1, master, gainNode(ctx, 0.35, hall));
    const shot = (buffer: AudioBuffer, bar: number, gain: number): void => {
      line.event(bar, (t) => {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(gainNode(ctx, gain, fx));
        src.start(t);
      });
    };
    for (const bar of [16, 40, 56]) shot(crash, bar, 0.5);
    for (const bar of [0, 8, 24, 32, 48, 64, 72]) shot(crash, bar, 0.3);
    for (const bar of [8, 16, 24, 32, 40, 48, 56, 64, 72, 80]) shot(reversed, bar - reversed.duration / line.barSec, 0.2);

    for (const bar of [16, 40, 56]) {
      line.event(bar, (t) => {
        const boom = ctx.createOscillator();
        boom.frequency.setValueAtTime(110, t);
        boom.frequency.exponentialRampToValueAtTime(34, t + 0.7);
        const env = gainNode(ctx, 0, master);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(0.42, t + 0.006);
        env.gain.setTargetAtTime(0, t + 0.05, 0.28);
        boom.connect(env);
        boom.start(t);
        boom.stop(t + 2.2);
      });
    }

    for (const [from, to] of [[10, 15.75], [36, 39.9], [50, 55.75], [70, 71.9]]) {
      line.event(from, (t) => {
        const end = t + (to - from) * line.barSec;
        const src = ctx.createBufferSource();
        src.buffer = hiss;
        src.loop = true;
        const band = filterNode(ctx, 'bandpass', 300, 1.1);
        band.frequency.setValueAtTime(300, t);
        band.frequency.exponentialRampToValueAtTime(6500, end);
        const siren = ctx.createOscillator();
        siren.type = 'sawtooth';
        siren.frequency.setValueAtTime(degreeHz(0), t);
        siren.frequency.exponentialRampToValueAtTime(degreeHz(0, 2), end);
        const env = gainNode(ctx, 0, fx);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(0.34, end);
        env.gain.linearRampToValueAtTime(0, end + 0.03);
        src.connect(band);
        siren.connect(gainNode(ctx, 0.16, filterNode(ctx, 'lowpass', 2200, 1, env)));
        band.connect(env);
        for (const n of [src, siren]) {
          n.start(t);
          n.stop(end + 0.05);
        }
      });
    }
  });

  const [main, layer] = await Promise.all([track, layerPending]);
  return { ...main, layer };
}

async function renderMenu(): Promise<Track> {
  const kit = await loadKit();
  const lane = (drum: DrumName, gain: number, bars: string[], pan = 0): Lane => ({ drum, gain, bars, pan });
  const beat = drumStem(kit, [
    lane('softKick', 0.7, ['9.........7.....', '9.......5.7.....']),
    lane('softSnare', 0.34, ['........9.......', '........9......4']),
    lane('rim', 0.22, ['...4......5...3.', '......4...5.....'], 0.35),
    lane('hat', 0.16, ['5.3.6.3.5.3.6.35', '5.336.3.5.3.6343'], -0.25),
    lane('shaker', 0.14, ['4363436343634363'], 0.3),
  ], 2, MENU_STEP, 0.14);
  await nextTask();
  const chords = renderStem(8, MENU_STEP, 1.6, (ctx, step, t0) => supersaw(ctx, ctx.destination, CHORDS_B, step * 16, t0, 0.5, 0.35));
  await nextTask();
  const bells = renderStem(8, MENU_STEP, 1.5, (ctx, step, t0) => monoSynth(ctx, ctx.destination, LEAD_B, BELL, step, t0));
  const sub = renderStem(8, MENU_STEP, 0.4, (ctx, step, t0) => monoSynth(ctx, ctx.destination, heldBass(ROOTS_B), { ...SUB, attack: 0.03, release: 0.08 }, step, t0));
  await nextTask();
  const arp = renderStem(8, MENU_STEP, 0.6, (ctx, step, t0) =>
    monoSynth(ctx, ctx.destination, arpeggio(CHORDS_B, [0, 2, 3, 4, 3, 2, 1, 3], 1), { ...PLUCK, decay: 0.09 }, step, t0));
  const [padStem, bellStem, subStem, arpStem] = await Promise.all([chords, bells, sub, arp]);

  const ir = impulse(2.8, 0.55, 0.08, 5150);
  return arrange(16, MENU_STEP, [0, 8, 16], (line) => {
    const { ctx } = line;
    const master = masterChain(ctx, 0.5, 0.6, -20);
    const hall = reverb(ctx, ir, 0.75, master);
    const echo = pingPong(ctx, line.barSec * (3 / 16), 0.42, 0.4, master);

    const padTone = filterNode(ctx, 'lowpass', 900, 0.8, gainNode(ctx, 0.5, master, gainNode(ctx, 0.9, hall)));
    line.ride(padTone.frequency, [[0, 900], [4, 1700], [8, 1300], [13, 3600], [16, 900]], true);
    line.play(padStem, 0, 16, padTone);

    const bellOut = gainNode(ctx, 0.34, master, gainNode(ctx, 0.8, echo), gainNode(ctx, 0.8, hall));
    line.play(bellStem, 0, 16, bellOut);

    line.play(subStem, 0, 16, gainNode(ctx, 0.2, master));

    const arpTone = filterNode(ctx, 'lowpass', 800, 1, gainNode(ctx, 0.26, master, gainNode(ctx, 0.6, echo), gainNode(ctx, 0.5, hall)));
    line.ride(arpTone.frequency, [[0, 600], [4, 800], [8, 1300], [13, 4200], [16, 600]], true);
    line.play(arpStem, 0, 16, arpTone);

    const beatTone = filterNode(ctx, 'lowpass', 9000, 0.6, gainNode(ctx, 0.5, master, gainNode(ctx, 0.12, hall)));
    line.ride(beatTone.frequency, [[0, 9000], [2, 500], [4, 700], [8, 9000], [16, 9000]], true);
    line.play(beat, 0, 16, beatTone);
  });
}

async function renderResults(): Promise<Track> {
  const kit = await loadKit();
  const lane = (drum: DrumName, gain: number, bars: string[], pan = 0): Lane => ({ drum, gain, bars, pan });
  const beat = drumStem(kit, [
    lane('softKick', 0.8, ['9......6..8.....', '9.....7...8..5..']),
    lane('softSnare', 0.5, ['....9.......9...', '....9.......9..4']),
    lane('hat', 0.22, ['6.4.7.4.6.4.7.45', '6.447.4.6.4.7.4.'], -0.2),
    lane('shaker', 0.16, ['4353435343534353'], 0.3),
    lane('rim', 0.2, ['..4....4..4.....', '..4....4......5.'], 0.4),
  ], 2, RESULTS_STEP, 0.18);
  await nextTask();
  // The hook with its long notes shortened and the answers dropped, so it breathes.
  const motif = LEAD_A.filter((n) => n[0] % 32 < 26).map(([s, d, len]): Note => [s, d, Math.min(len, 6), 0.85]);
  const chords = renderStem(8, RESULTS_STEP, 1, (ctx, step, t0) => supersaw(ctx, ctx.destination, CHORDS_A, step * 16, t0, 0.02, 0.15));
  await nextTask();
  const keys = renderStem(8, RESULTS_STEP, 1, (ctx, step, t0) => monoSynth(ctx, ctx.destination, motif, KEYS, step, t0));
  const bassNotes: Note[] = ROOTS_A.flatMap((r, bar): Note[] => [[bar * 16, r, 6], [bar * 16 + 7, r, 2], [bar * 16 + 10, r, 4], [bar * 16 + 14, r + 4, 2, 0.8]]);
  const bass = renderStem(8, RESULTS_STEP, 0.3, (ctx, step, t0) => monoSynth(ctx, ctx.destination, bassNotes, SUB, step, t0));
  const [chordStem, keyStem, bassStem] = await Promise.all([chords, keys, bass]);

  const ir = impulse(1.9, 0.55, 0.08, 5150);
  const compGate = await controlStem(['9---..9--...9-..', '..9---..9--.....'], RESULTS_STEP, gateShape);
  return arrange(8, RESULTS_STEP, [0, 8], (line) => {
    const { ctx } = line;
    const master = masterChain(ctx, 0.5, 0.6, -20);
    const hall = reverb(ctx, ir, 0.55, master);
    const echo = pingPong(ctx, line.barSec * (3 / 16), 0.35, 0.35, master);
    const comp = filterNode(ctx, 'lowpass', 2800, 0.8, gainNode(ctx, 0.8, master, gainNode(ctx, 0.6, hall)));
    const gate = gainNode(ctx, 0.22, comp);
    line.play(compGate, 0, 8, gate.gain, 0.5);
    line.play(chordStem, 0, 8, gate);
    line.play(keyStem, 0, 8, gainNode(ctx, 0.42, master, gainNode(ctx, 0.5, echo), gainNode(ctx, 0.5, hall)));
    line.play(bassStem, 0, 8, gainNode(ctx, 0.24, master));
    line.play(beat, 0, 8, gainNode(ctx, 0.62, master, gainNode(ctx, 0.08, hall)));
  });
}

export function renderTrack(name: TrackName): Promise<Track> {
  return name === 'menu' ? renderMenu() : name === 'race' ? renderRace() : renderResults();
}
