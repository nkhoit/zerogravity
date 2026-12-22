import { neutralInput } from './sim/ship.ts';
import type { ShipInput } from './sim/ship.ts';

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

/** Keyboard and gamepad. Held keys are tracked by physical position, so layouts do not matter. */
export class Input {
  readonly state: ShipInput = neutralInput();
  onAction: (a: Action) => void = () => {};
  onGesture: () => void = () => {};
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
      const a = PRESS[e.code];
      if (a) this.onAction(a);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('pointerdown', () => this.onGesture());
    window.addEventListener('blur', () => { this.down.clear(); this.tapped.clear(); });
  }

  /** Call once a physics step has used the current state. */
  consumed() { this.tapped.clear(); }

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
    return s;
  }

  private pollPad(s: ShipInput) {
    const pads = navigator.getGamepads?.() ?? [];
    let p: Gamepad | null = null;
    for (const q of pads) if (q && q.connected && q.mapping === 'standard') { p = q; break; }
    if (!p) return;
    const b = (i: number) => p.buttons[i]?.value ?? 0;
    const raw = p.axes[0] ?? 0, mag = Math.max(0, (Math.abs(raw) - 0.12) / 0.88);
    const steer = Math.sign(raw) * Math.pow(mag, 1.35);
    if (mag > 0 || p.buttons.some((x) => x.pressed)) this.padActive = true;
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
