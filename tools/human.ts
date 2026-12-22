import { clamp } from '../src/sim/math.ts';
import type { Ship, ShipInput } from '../src/sim/ship.ts';
import type { Track } from '../src/sim/track.ts';
import { steerFor, THROW } from '../src/touch.ts';

/**
 * A stand-in for a person on a keyboard: on/off keys, a reaction delay, 25 decisions a second,
 * a limited view of the road and sloppy aim. Used to judge whether handling is controllable.
 * With `thumbs`, the same person on a phone: the left thumb slides the stick, the right one serves every button in turn.
 */
export class Human {
  private q: { t: number; need: number; air: number; boost: boolean }[] = [];
  private t = 0; private next = 0; private phase = 0; private aimErr = 0; private errT = 0;
  private readonly delay: number; private readonly skill: number; private readonly rng: () => number;
  /** Knows that green strips recharge energy and goes for them. */
  readonly strips: boolean;
  private readonly out: ShipInput = { steer: 0, throttle: 1, brake: 0, airLeft: 0, airRight: 0, boost: false, digital: true };
  private readonly thumbs: boolean;
  private x = 0; private origin = 0; private want = 0; private press: 'L' | 'R' | 'B' | '' = ''; private travel = 0; private shake = 0;
  constructor(delay: number, skill: number, rng: () => number, strips = false, thumbs = false) { this.delay = delay; this.skill = skill; this.rng = rng; this.strips = strips; this.thumbs = thumbs; this.out.digital = !thumbs; }

  /** Moves the thumb toward a deflection at a human speed, with tremor; the stick's origin trails it as it does on screen. */
  private slide(dt: number) {
    const goal = this.origin + Math.sign(this.want) * (3 + Math.pow(Math.min(1, Math.abs(this.want)), 1 / 1.3) * (THROW - 3)) + this.shake;
    this.x += clamp(goal - this.x, -620 * dt, 620 * dt);
    if (Math.abs(this.x - this.origin) > THROW) this.origin = this.x - Math.sign(this.x - this.origin) * THROW;
    // Touch screens report whole pixels, 60 times a second at worst; close enough at 240.
    this.out.steer = steerFor(Math.round(this.x - this.origin));
    if (this.travel > 0) this.travel -= dt;
    const on = this.travel <= 0;
    this.out.airLeft = on && this.press === 'L' ? 1 : 0; this.out.airRight = on && this.press === 'R' ? 1 : 0; this.out.boost = on && this.press === 'B';
  }
  drive(p: Ship, ships: Ship[], T: Track, dt: number, inp: ShipInput) {
    this.t += dt;
    if (this.t >= this.next) {
      this.next = this.t + 0.04;
      this.errT -= 0.04;
      if (this.errT <= 0) { this.errT = 0.6 + this.rng() * 1.2; this.aimErr = (this.rng() - 0.5) * 9 * (1.2 - this.skill); }
      const v = Math.max(40, p.speed), s = p.dist, look = 30 + v * 0.45;
      let block = 0;
      for (const o of ships) if (o !== p) { const ds = o.dist - s, dd = o.d - p.d; if (ds > 0 && ds < 50 && Math.abs(dd) < 4.2) block = dd > 0 ? -1 : 1; }
      const half = T.half(s + look);
      let line = T.lineAt(s + look) * 0.55;
      if (this.strips && p.energy < 75) for (const r of T.recharge) { const q = (((s % T.length) + T.length) % T.length); if (q > r.s0 - 180 && q < r.s1 - 20) line = (r.d0 + r.d1) / 2; }
      const aim = clamp(line + this.aimErr + block * 5.5, -half + 4, half - 4);
      // People steer to where the ship is going, and ease off as the nose swings.
      const course = Math.atan2(p.w, Math.max(30, p.u)), nose = p.psi;
      const k = T.sample(T.kYaw, s + v * (0.1 + this.delay));
      // Anyone past their first lap anticipates how far the nose will have swung once they react.
      const seen = course * 0.5 + (nose + p.yawRate * this.delay * 0.7) * 0.5;
      const need = (k * v * 0.85 + (Math.atan2(aim - p.d, look) - seen) * 2.3) / p.maxYaw(v);
      let worst = 0; for (let a = 0; a < 320; a += 32) worst = Math.max(worst, Math.abs(T.sample(T.kYaw, s + a)));
      this.q.push({ t: this.t, need, air: Math.abs(need) > 1.05 ? Math.sign(need) : 0, boost: p.energy > 45 && worst < 0.0022 && !p.boosting });
      while (this.q.length && this.t - this.q[0].t >= this.delay) {
        const o = this.q.shift()!;
        if (this.thumbs) {
          this.want = o.need;
          this.shake = (this.rng() - 0.5) * 12 * (1.3 - this.skill);
          const p = o.air < 0 ? 'L' : o.air > 0 ? 'R' : o.boost ? 'B' : '';
          if (p !== this.press) { this.press = p; this.travel = p ? 0.07 : 0; }
          continue;
        }
        this.phase = (this.phase + 1) % 5;
        const mag = Math.abs(o.need), on = mag > 0.7 || (mag > 0.12 && this.phase < Math.round((mag / 0.7) * 5));
        this.out.steer = on ? Math.sign(o.need) : 0;
        this.out.airLeft = o.air < 0 ? 1 : 0; this.out.airRight = o.air > 0 ? 1 : 0; this.out.boost = o.boost;
      }
    }
    if (this.thumbs) this.slide(dt);
    Object.assign(inp, this.out);
  }
}
