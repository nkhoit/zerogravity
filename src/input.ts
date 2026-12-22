import { neutralInput } from './sim/ship.ts';
import type { ShipInput } from './sim/ship.ts';
import { TOUCH_FIRST } from './device.ts';
import { TouchPad } from './touch.ts';

export type Action = 'pause' | 'view' | 'mute' | 'track' | 'restart' | 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';

const HELD: Record<string, keyof typeof KEYS0> = {
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake',
  KeyQ: 'airL', KeyZ: 'airL', KeyE: 'airR', KeyX: 'airR',
  Space: 'boost', ShiftLeft: 'boost', ShiftRight: 'boost',
};
const KEYS0 = { left: false, right: false, gas: false, brake: false, airL: false, airR: false, boost: false };
const PRESS: Record<string, Action> = {
  Escape: 'pause', KeyP: 'pause', KeyC: 'view', KeyM: 'mute', KeyN: 'track', KeyR: 'restart',
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  Enter: 'ok', NumpadEnter: 'ok', Space: 'ok', Backspace: 'back',
};
const PAD_PRESS: [number, Action][] = [[9, 'pause'], [3, 'view'], [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right'], [0, 'ok'], [1, 'back']];

/** Whatever was used last decides which hints and controls are on screen. */
export type InputMode = 'keys' | 'pad' | 'touch';

/** Keyboard, gamepad and touch. Held keys are tracked by physical position, so layouts do not matter. */
export class Input {
  readonly state: ShipInput = neutralInput();
  onAction: (a: Action) => void = () => {};
  onGesture: () => void = () => {};
  onMode: (m: InputMode) => void = () => {};
  mode: InputMode = TOUCH_FIRST ? 'touch' : 'keys';
  readonly touch = new TouchPad();
  /** Touch has no accelerator: the game sets this once the race is on. */
  autoThrottle = false;
  padActive = false;
  private readonly down = new Set<string>();
  /** Pressed since the simulation last looked, so a tap shorter than a frame still counts. */
  private readonly tapped = new Set<string>();
  private readonly keys = { ...KEYS0 };
  private padPrev: boolean[] = [];

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Menus are driven through onAction, so native activation would fire twice.
      if (e.code in HELD || e.code in PRESS) e.preventDefault();
      this.onGesture();
      // Key repeat also restores keys that were still held when the window lost focus.
      this.down.add(e.code);
      if (e.repeat) return;
      this.tapped.add(e.code);
      this.padActive = false;
      this.use('keys');
      const a = PRESS[e.code];
      if (a) this.onAction(a);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    // Safari only counts the end of a touch as permission to play sound, so listen for that as well.
    for (const type of ['pointerdown', 'pointerup', 'touchend', 'click']) window.addEventListener(type, () => this.onGesture(), { capture: true, passive: true });
    window.addEventListener('touchstart', () => { this.padActive = false; this.use('touch'); }, { capture: true, passive: true });
    window.addEventListener('blur', () => { this.down.clear(); this.tapped.clear(); this.touch.release(); });
  }

  /** Call once a physics step has used the current state. */
  consumed() { this.tapped.clear(); this.touch.tapped.clear(); }

  private use(m: InputMode) {
    if (m === this.mode) return;
    this.mode = m;
    this.touch.release();
    this.onMode(m);
  }

  poll(): ShipInput {
    const k = Object.assign(this.keys, KEYS0);
    for (const c of this.down) { const h = HELD[c]; if (h) k[h] = true; }
    for (const c of this.tapped) { const h = HELD[c]; if (h) k[h] = true; }
    const s = this.state;
    s.steer = (k.right ? 1 : 0) - (k.left ? 1 : 0);
    s.throttle = k.gas ? 1 : 0;
    s.brake = k.brake ? 1 : 0;
    s.airLeft = k.airL ? 1 : 0;
    s.airRight = k.airR ? 1 : 0;
    s.boost = k.boost;
    s.digital = true;
    this.pollPad(s);
    if (this.mode === 'touch') this.pollTouch(s);
    return s;
  }

  private pollTouch(s: ShipInput) {
    const { held, tapped, steer } = this.touch;
    const on = (p: 'boost' | 'brake' | 'airL' | 'airR') => held[p] || tapped.has(p);
    s.steer = steer;
    s.digital = false;
    s.brake = on('brake') ? 1 : 0;
    s.airLeft = on('airL') ? 1 : 0;
    s.airRight = on('airR') ? 1 : 0;
    // One boost per press: a thumb likes to rest on this button, and holding it would burn the whole shield.
    // The press stays valid for a moment, so tapping just before the last boost runs out still counts.
    s.boost = tapped.has('boost') || performance.now() - this.touch.boostAt < 300;
    if (this.autoThrottle) { s.throttle = 1 - s.brake; return; }
    // Before GO the boost button stands in for the accelerator. A tap holds long enough to reach GO from the last beep,
    // and every tap lets go for one frame first, so a second try after an early one still counts.
    s.throttle = !this.touch.boostNew && (held.boost || performance.now() - this.touch.boostAt < 1150) ? 1 : 0;
    this.touch.boostNew = false;
  }

  private pollPad(s: ShipInput) {
    const pads = navigator.getGamepads?.() ?? [];
    let p: Gamepad | null = null;
    for (const q of pads) if (q && q.connected && q.mapping === 'standard') { p = q; break; }
    if (!p) return;
    const b = (i: number) => p.buttons[i]?.value ?? 0;
    const raw = p.axes[0] ?? 0, mag = Math.max(0, (Math.abs(raw) - 0.12) / 0.88);
    const steer = Math.sign(raw) * Math.pow(mag, 1.35);
    if (mag > 0 || p.buttons.some((x) => x.pressed)) { this.padActive = true; this.use('pad'); }
    if (this.padActive) {
      if (Math.abs(steer) > Math.abs(s.steer)) { s.steer = steer; s.digital = false; }
      s.throttle = Math.max(s.throttle, b(7), b(0));
      s.brake = Math.max(s.brake, b(6));
      s.airLeft = Math.max(s.airLeft, b(4)); s.airRight = Math.max(s.airRight, b(5));
      s.boost ||= b(2) > 0.5 || b(1) > 0.5;
    }
    for (const [i, a] of PAD_PRESS) {
      const on = b(i) > 0.5;
      if (on && !this.padPrev[i]) { this.onGesture(); this.onAction(a); }
      this.padPrev[i] = on;
    }
  }
}
