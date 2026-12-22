/** Loads and decodes the recorded audio. Everything here happens in the background, before it is needed. */
import manifest from './manifest.json';

export const SAMPLE_RATE = 48000;

export type LoopName = keyof typeof manifest.loops;
export type ShotName = keyof typeof manifest.shots;
export type TrackName = keyof typeof manifest.music;

export interface Loop { buffer: AudioBuffer; start: number; end: number }
export interface Track extends Loop { bpm: number; climax: number }

/** Decoding needs a context but no user gesture, so this one never plays anything. */
let decoder: OfflineAudioContext | null = null;

async function decode(path: string): Promise<AudioBuffer> {
  const r = await fetch(`./audio/${path}.mp3`);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  decoder ??= new OfflineAudioContext(2, 1, SAMPLE_RATE);
  return decoder.decodeAudioData(await r.arrayBuffer());
}

export class Bank {
  private readonly loops: Record<string, Loop> = {};
  private readonly shots: Record<string, AudioBuffer[]> = {};

  static async load(): Promise<Bank> {
    const b = new Bank();
    await Promise.all([
      ...Object.entries(manifest.loops).map(async ([name, [start, end]]) => { b.loops[name] = { buffer: await decode(`sfx/${name}`), start, end }; }),
      ...Object.entries(manifest.shots).map(async ([name, files]) => { b.shots[name] = await Promise.all(files.map((f) => decode(`sfx/${f}`))); }),
    ]);
    return b;
  }

  loop(name: LoopName): Loop { return this.loops[name]; }
  shot(name: ShotName): AudioBuffer[] { return this.shots[name]; }
}

export async function loadTrack(name: TrackName): Promise<Track> {
  const { bpm, start, end, climax } = manifest.music[name];
  return { buffer: await decode(`music/${name}`), bpm, start, end, climax };
}

/** Starts a loop and leaves it running. The files repeat past both ends, so decoder delay cannot open a gap. */
export function playLoop(ctx: BaseAudioContext, l: Loop, to: AudioNode, at = 0, offset = l.start): AudioBufferSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = l.buffer;
  src.loop = true;
  src.loopStart = l.start;
  src.loopEnd = l.end;
  src.connect(to);
  src.start(at, offset);
  return src;
}
