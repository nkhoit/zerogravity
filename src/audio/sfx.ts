/** One-shot effects and interface sounds. All files share one loudness, so the levels here are the mix. */
import { clamp } from '../sim/math.ts';
import { playLoop } from './bank.ts';
import type { Bank, ShotName } from './bank.ts';
import { filterNode, gainNode, impulse, panNode } from './nodes.ts';

export type SfxName =
  | 'uiMove' | 'uiSelect' | 'uiBack' | 'countdown' | 'go' | 'boost' | 'boostEnd' | 'boostEmpty' | 'dashPad'
  | 'rechargeLoopStart' | 'rechargeLoopStop' | 'wallHit' | 'shipHit' | 'land' | 'lap' | 'finalLap'
  | 'overtake' | 'overtaken' | 'lowEnergy' | 'wrecked' | 'finish' | 'passBy';

interface Cue {
  level: number;
  /** Menus and race control stay audible when a pause mutes the world. */
  ui?: boolean;
  /** Random pitch spread, so repeats never sound identical. */
  spread?: number;
  /** Share of the level that follows the hit's intensity; soft hits also lose their top end. */
  dynamic?: number;
  reverb?: number;
  /** Minimum spacing, so a caller that fires every frame cannot stack voices. */
  gap?: number;
  with?: [ShotName, number];
}

const CUES: Record<Exclude<SfxName, 'rechargeLoopStart' | 'rechargeLoopStop'>, Cue> = {
  uiMove: { level: 0.75, ui: true, spread: 0.02, gap: 0.03 },
  uiSelect: { level: 0.62, ui: true },
  uiBack: { level: 0.6, ui: true },
  countdown: { level: 0.9, ui: true, reverb: 0.25 },
  go: { level: 1, ui: true, reverb: 0.3, with: ['crowd', 0.5] },
  boost: { level: 1.85, spread: 0.03, dynamic: 0.4, gap: 0.15 },
  boostEnd: { level: 0.42, spread: 0.03, dynamic: 0.5, gap: 0.4 },
  boostEmpty: { level: 1, gap: 0.2 },
  dashPad: { level: 1.35, spread: 0.03, gap: 0.1 },
  wallHit: { level: 1.85, spread: 0.06, dynamic: 0.6, reverb: 0.1, gap: 0.09 },
  shipHit: { level: 1.4, spread: 0.08, dynamic: 0.6, gap: 0.09 },
  land: { level: 1.1, spread: 0.05, dynamic: 0.6, gap: 0.12 },
  passBy: { level: 1, spread: 0.07, dynamic: 0.6, gap: 0.12 },
  wrecked: { level: 1.9, reverb: 0.3 },
  lap: { level: 0.95, ui: true, reverb: 0.25 },
  finalLap: { level: 1.85, ui: true, reverb: 0.3 },
  finish: { level: 1.4, ui: true, reverb: 0.35, with: ['crowd', 0.95] },
  overtake: { level: 0.78, ui: true, gap: 0.35 },
  overtaken: { level: 0.7, ui: true, gap: 0.35 },
  lowEnergy: { level: 0.62, ui: true, gap: 1 },
};

export class SfxPlayer {
  private readonly ctx: BaseAudioContext;
  private readonly bank: Bank;
  private readonly world: AudioNode;
  private readonly ui: AudioNode;
  private readonly hall: AudioNode;
  private readonly last = new Map<SfxName, number>();
  private readonly takes = new Map<ShotName, number>();
  private recharge: { gain: GainNode; src: AudioBufferSourceNode } | null = null;

  /** `world` is muted by pause; `ui` is not. */
  constructor(ctx: BaseAudioContext, bank: Bank, world: AudioNode, ui: AudioNode) {
    this.ctx = ctx;
    this.bank = bank;
    this.world = world;
    this.ui = ui;
    const conv = ctx.createConvolver();
    conv.buffer = impulse(1.5, 0.6, 0.1, 77);
    conv.connect(gainNode(ctx, 0.5, ui));
    this.hall = filterNode(ctx, 'highpass', 300, 0.6, conv);
  }

  play(name: SfxName, intensity: number, pan: number): void {
    if (name === 'rechargeLoopStart') { this.startRecharge(); return; }
    if (name === 'rechargeLoopStop') { this.stopRecharge(); return; }
    const cue = CUES[name];
    const now = this.ctx.currentTime;
    if (now - (this.last.get(name) ?? -1e9) < (cue.gap ?? 0)) return;
    this.last.set(name, now);
    const i = clamp(Number.isFinite(intensity) ? intensity : 1, 0, 1.2);
    const out = cue.ui ? this.ui : this.world;
    const gain = gainNode(this.ctx, cue.level * (1 - (cue.dynamic ?? 0) * (1 - i)), pan ? panNode(this.ctx, clamp(pan, -1, 1), out) : out);
    if (cue.reverb) gain.connect(gainNode(this.ctx, cue.reverb, this.hall));
    this.shot(name, cue.dynamic && i < 0.8 ? filterNode(this.ctx, 'lowpass', 1800 + 14000 * i * i, 0.5, gain) : gain, cue.spread ?? 0);
    if (cue.with) this.shot(cue.with[0], gainNode(this.ctx, cue.with[1], out), 0.04);
  }

  private shot(name: ShotName, to: AudioNode, spread: number): void {
    const takes = this.bank.shot(name);
    // Step through the variations by a random amount that never lands on the same one twice running.
    const k = ((this.takes.get(name) ?? 0) + (takes.length > 1 ? 1 + Math.floor(Math.random() * (takes.length - 1)) : 0)) % takes.length;
    this.takes.set(name, k);
    const src = this.ctx.createBufferSource();
    src.buffer = takes[k];
    src.playbackRate.value = 1 + (Math.random() * 2 - 1) * spread;
    src.connect(to);
    src.start();
  }

  private startRecharge(): void {
    if (this.recharge) return;
    const now = this.ctx.currentTime;
    const gain = gainNode(this.ctx, 0, this.world);
    gain.gain.setTargetAtTime(0.55, now, 0.05);
    const src = playLoop(this.ctx, this.bank.loop('recharge'), gain);
    // The pitch climbs while energy flows in, so staying on the strip sounds like filling up.
    src.playbackRate.setValueAtTime(0.94, now);
    src.playbackRate.linearRampToValueAtTime(1.3, now + 2.6);
    this.recharge = { gain, src };
  }

  private stopRecharge(): void {
    if (!this.recharge) return;
    const now = this.ctx.currentTime;
    this.recharge.gain.gain.setTargetAtTime(0, now, 0.06);
    this.recharge.src.stop(now + 0.5);
    this.recharge = null;
  }
}
