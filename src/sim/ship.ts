import { clamp, damp, lerp, loopDelta } from './math.ts';
import type { Track } from './track.ts';

export const TICK = 1 / 240;
/** World metres per second to the speed shown on the HUD. */
export const KMH = 6.1;

export interface ShipSpec {
  hull: 'lance' | 'solstice' | 'ironwake' | 'nightjar';
  topSpeed: number;
  accel: number;
  boostSpeed: number;
  boostAccel: number;
  grip: number;
  turn: number;
  toughness: number;
}

export const SPECS: Record<ShipSpec['hull'], ShipSpec> = {
  lance: { hull: 'lance', topSpeed: 188, accel: 74, boostSpeed: 274, boostAccel: 265, grip: 5.0, turn: 1.0, toughness: 1.0 },
  solstice: { hull: 'solstice', topSpeed: 187, accel: 78, boostSpeed: 273, boostAccel: 255, grip: 5.8, turn: 1.08, toughness: 0.95 },
  ironwake: { hull: 'ironwake', topSpeed: 190, accel: 64, boostSpeed: 275, boostAccel: 275, grip: 4.3, turn: 0.94, toughness: 1.5 },
  nightjar: { hull: 'nightjar', topSpeed: 186, accel: 86, boostSpeed: 284, boostAccel: 300, grip: 5.2, turn: 1.04, toughness: 0.75 },
};

export interface ShipInput {
  steer: number;
  throttle: number;
  brake: number;
  airLeft: number;
  airRight: number;
  boost: boolean;
  /** On/off keys: the sim turns them into a progressive steer so taps stay small. */
  digital: boolean;
}
export const neutralInput = (): ShipInput => ({ steer: 0, throttle: 0, brake: 0, airLeft: 0, airRight: 0, boost: false, digital: false });

export type SimEventType =
  | 'boost' | 'boostEmpty' | 'dashPad' | 'wallHit' | 'shipHit' | 'land' | 'lap' | 'finish' | 'wrecked' | 'respawn' | 'position' | 'launch';
export interface SimEvent { type: SimEventType; ship: number; value: number; other?: number }

export const HOVER = 0.95;
export const SHIP_HALF_WIDTH = 2.1;
const BOOST_COST = 13;
const BOOST_TIME = 1.25;
const DASH_TIME = 0.95;
const MAGNET = 82;
export const AIR_YAW = 0.74;
export const WRECK_TIME = 1.6;
/** Barrier field: a soft push that starts this far from the wall. */
const CUSHION = 3;

/** Everything needed to draw a ship, interpolated between ticks. */
export interface Pose {
  dist: number; d: number; h: number; psi: number; roll: number; pitch: number;
}

export class Ship {
  readonly index: number;
  readonly spec: ShipSpec;
  /** Unwrapped distance since the start line; negative on the grid. */
  dist = 0;
  d = 0;
  h = HOVER;
  /** Velocity in the track frame: along, right, up. */
  u = 0;
  w = 0;
  vh = 0;
  psi = 0;
  yawRate = 0;
  roll = 0;
  pitch = 0;
  steer = 0;
  air = 0;
  energy = 100;
  boostT = 0;
  dashT = 0;
  boostLevel = 0;
  draft = 0;
  scrape = 0;
  scrapeSide = 0;
  recharging = false;
  airborne = false;
  airTime = 0;
  wreckT = 0;
  invulnT = 0;
  /** AI pace multiplier; 1 for the player. */
  pace = 1;
  /** Share of the road's curvature the nose follows by itself. */
  assist = 0.3;
  /** How firmly the nose settles back along the road with the stick centred, 1/s. */
  settle = 0;
  lap = 0;
  position = 1;
  finished = false;
  finishTime = 0;
  lapTimes: number[] = [];
  lapStart = 0;
  bestLap = Infinity;
  topSpeedSeen = 0;
  hits = 0;
  /** Time of the last knock against each ship, by index. */
  readonly contact: number[] = [];
  prev: Pose = { dist: 0, d: 0, h: HOVER, psi: 0, roll: 0, pitch: 0 };
  private boostLatch = false;
  private padLatch = -1;

  constructor(index: number, spec: ShipSpec) {
    this.index = index;
    this.spec = spec;
  }

  get speed() { return Math.hypot(this.u, this.w); }
  get boosting() { return this.boostT > 0 || this.dashT > 0; }

  savePose() {
    const p = this.prev;
    p.dist = this.dist; p.d = this.d; p.h = this.h; p.psi = this.psi; p.roll = this.roll; p.pitch = this.pitch;
  }

  pose(alpha: number, out: Pose): Pose {
    const p = this.prev;
    out.dist = lerp(p.dist, this.dist, alpha);
    out.d = lerp(p.d, this.d, alpha);
    out.h = lerp(p.h, this.h, alpha);
    out.psi = lerp(p.psi, this.psi, alpha);
    out.roll = lerp(p.roll, this.roll, alpha);
    out.pitch = lerp(p.pitch, this.pitch, alpha);
    return out;
  }

  maxYaw(v: number) {
    // Quick at low speed, still decisive at cruise, heavier under boost.
    const base = v < 188 ? lerp(1.75, 1.06, Math.pow(v / 188, 0.8)) : lerp(1.06, 0.92, clamp((v - 188) / 90, 0, 1));
    return base * this.spec.turn;
  }

  step(input: ShipInput, track: Track, dt: number, events: SimEvent[]) {
    this.savePose();
    if (this.wreckT > 0) {
      this.wreckT -= dt;
      this.u *= Math.exp(-1.1 * dt); this.w *= Math.exp(-4 * dt);
      this.dist += this.u * dt;
      this.boostLevel += (0 - this.boostLevel) * damp(6, dt);
      if (this.wreckT <= 0) this.respawn(track, events);
      return;
    }
    if (this.invulnT > 0) this.invulnT -= dt;

    const spec = this.spec;
    const k = track.sample(track.kYaw, this.dist);
    const kp = track.sample(track.kPitch, this.dist);
    const half = track.half(this.dist);

    // --- steering -----------------------------------------------------------
    // Keys ramp gently at first, so a tap is a nudge and a hold is full lock in a quarter second.
    const want = clamp(input.steer, -1, 1);
    const on = input.digital ? 3.4 + 7 * Math.abs(this.steer) : 11;
    const ramp = want === 0 ? 9 : want * this.steer < 0 ? 24 : on;
    this.steer += clamp(want - this.steer, -ramp * dt, ramp * dt);
    this.air += ((input.airRight - input.airLeft) - this.air) * damp(11, dt);
    const bothAir = Math.min(input.airLeft, input.airRight);
    const airAmt = Math.abs(this.air);

    const v = this.speed;
    const lowSpeed = clamp(v / 25, 0, 1);
    const grounded = this.airborne ? 0.55 : 1;
    const yawTarget = (this.steer * this.maxYaw(v) + this.air * AIR_YAW) * lowSpeed * grounded;
    this.yawRate += (yawTarget - this.yawRate) * damp(20, dt);

    const sdot = this.u / Math.max(0.25, 1 - this.d * k);
    const turn = k * sdot * dt;
    // Following the road is partly automatic, so small inputs stay small at full speed.
    const hands = Math.max(Math.abs(this.steer), airAmt);
    const follow = this.assist * (1 - 0.5 * hands);
    this.psi += this.yawRate * dt - turn * (1 - follow);
    this.psi *= Math.exp(-this.settle * (1 - hands) * dt);
    this.psi = clamp(this.psi, -1.05, 1.05);
    const cosT = Math.cos(turn), sinT = Math.sin(turn);
    const u0 = this.u;
    this.u = u0 * cosT + this.w * sinT;
    this.w = this.w * cosT - u0 * sinT;

    // --- forces in the ship frame -------------------------------------------
    const cp = Math.cos(this.psi), sp = Math.sin(this.psi);
    let vf = this.u * cp + this.w * sp;
    let vl = this.w * cp - this.u * sp;
    const grip = spec.grip * (1 - 0.32 * airAmt) * (this.airborne ? 0.35 : 1);
    const vl1 = vl * Math.exp(-grip * dt);
    // Sideways speed is mostly turned into forward speed, so corners flow.
    vf = Math.sign(vf || 1) * Math.sqrt(vf * vf + (vl * vl - vl1 * vl1) * 0.9);
    vl = vl1;

    if (input.boost && !this.boostLatch && this.boostT <= 0) {
      if (this.energy > BOOST_COST + 2) {
        this.energy -= BOOST_COST;
        this.boostT = BOOST_TIME;
        vf += 24;
        events.push({ type: 'boost', ship: this.index, value: 1 });
      } else {
        events.push({ type: 'boostEmpty', ship: this.index, value: 0 });
        this.boostLatch = true;
      }
    }
    if (!input.boost) this.boostLatch = false;

    const boosting = this.boosting;
    const top = (boosting ? spec.boostSpeed : spec.topSpeed) * this.pace * (1 + 0.07 * this.draft);
    const throttle = boosting ? 1 : clamp(input.throttle, 0, 1);
    if (vf < top) {
      const a = (boosting ? spec.boostAccel : spec.accel) * this.pace;
      vf += a * throttle * (1 - Math.pow(Math.max(0, vf) / top, 2.2)) * dt;
    } else {
      vf += (top - vf) * damp(1.05, dt);
    }
    const drag = (1 - throttle) * (14 + vf * 0.16) + input.brake * 105 + bothAir * 70 + airAmt * 16;
    vf = Math.max(0, vf - drag * dt);
    if (!this.airborne) {
      const f = track.sample(track.c.ty, this.dist);
      vf -= f * 13 * dt * (track.sample(track.c.uy, this.dist) > 0 ? 1 : 0.4);
    }
    if (this.boostT > 0) this.boostT -= dt;
    if (this.dashT > 0) this.dashT -= dt;
    this.boostLevel += ((this.boosting ? 1 : 0) - this.boostLevel) * damp(this.boosting ? 9 : 2.6, dt);

    this.u = vf * cp - vl * sp;
    this.w = vf * sp + vl * cp;

    // --- hover --------------------------------------------------------------
    let ah = -MAGNET - 22 * Math.max(0, this.h - HOVER) - this.u * this.u * kp;
    if (this.h < 2.2) ah += MAGNET + (HOVER - this.h) * 900 - this.vh * 42;
    this.vh += ah * dt;
    this.h += this.vh * dt;
    if (this.h < 0.25) { this.h = 0.25; this.vh = Math.max(0, this.vh); }
    const inAir = this.h > 2.4;
    if (this.airborne && !inAir) {
      if (this.airTime > 0.25) events.push({ type: 'land', ship: this.index, value: clamp(-this.vh / 30, 0, 1) });
      this.airTime = 0;
    }
    this.airborne = inAir;
    if (inAir) this.airTime += dt;

    // --- move ---------------------------------------------------------------
    const s0 = this.dist;
    this.dist += (this.u / Math.max(0.25, 1 - this.d * k)) * dt;
    this.d += this.w * dt;

    // --- walls --------------------------------------------------------------
    const lim = half - SHIP_HALF_WIDTH;
    const edge = Math.abs(this.d) - (lim - CUSHION);
    if (edge > 0) this.w -= Math.sign(this.d) * Math.min(1, edge / CUSHION) * 95 * dt;
    this.scrape += (0 - this.scrape) * damp(12, dt);
    if (Math.abs(this.d) > lim) {
      const side = Math.sign(this.d);
      const into = this.w * side;
      this.d = side * lim;
      if (into > 0) {
        const hard = into > 9;
        this.w = -side * into * (hard ? 0.42 : 0.1);
        if (hard) {
          const hit = clamp(into / 90, 0, 1);
          this.u *= 1 - 0.02 - hit * 0.4;
          this.damage(1.5 + hit * 20, events);
          this.hits++;
          events.push({ type: 'wallHit', ship: this.index, value: side * Math.max(0.12, hit) });
        }
        // Swing the nose back along the wall instead of leaving the ship pinned.
        const away = -side * 0.05;
        if (this.psi * side > away * side) this.psi += (away - this.psi) * (hard ? 0.6 : damp(9, dt));
      }
      this.scrape = 1;
      this.scrapeSide = side;
      this.u -= Math.min(this.u, 26 * dt);
      this.damage(3 * dt, events);
    }

    // --- pads ---------------------------------------------------------------
    this.recharging = false;
    if (this.h < 2.6) {
      for (let i = 0; i < track.pads.length; i++) {
        const p = track.pads[i];
        const rel = loopDelta(this.dist, p.s, track.length);
        const relPrev = rel - (this.dist - s0);
        if (rel >= -p.len / 2 && relPrev <= p.len / 2 && Math.abs(this.d - p.d) < p.half + 1.4) {
          if (this.padLatch !== i) {
            this.padLatch = i;
            this.dashT = DASH_TIME;
            const add = Math.min(34, Math.max(0, spec.boostSpeed * 1.04 - this.u));
            this.u += add;
            events.push({ type: 'dashPad', ship: this.index, value: 1 });
          }
        } else if (this.padLatch === i) this.padLatch = -1;
      }
      for (const r of track.recharge) {
        const s = ((this.dist % track.length) + track.length) % track.length;
        if (s > r.s0 && s < r.s1 && this.d > r.d0 - 1 && this.d < r.d1 + 1) {
          this.recharging = true;
          this.energy = Math.min(100, this.energy + 25 * dt);
        }
      }
    }

    // --- presentation attitude (kept in the sim so it is rate independent) ---
    // Leaning on the key as well as the yaw makes the ship answer before its line changes.
    const lean = -(this.steer * 0.22 + this.yawRate * 0.32 + this.air * 0.3) * clamp(v / 90, 0.2, 1);
    this.roll += (clamp(lean, -0.85, 0.85) - this.roll) * damp(14, dt);
    const pitchT = clamp(this.vh * 0.012 + (boosting ? 0.035 : 0) - input.brake * 0.05 + (this.airborne ? -0.05 : 0), -0.22, 0.22);
    this.pitch += (pitchT - this.pitch) * damp(9, dt);
    this.topSpeedSeen = Math.max(this.topSpeedSeen, this.u);
  }

  damage(amount: number, events: SimEvent[]) {
    if (this.invulnT > 0 || this.wreckT > 0 || this.finished) return;
    this.energy -= amount / this.spec.toughness;
    if (this.energy <= 0) {
      this.energy = 0;
      this.wreckT = WRECK_TIME;
      this.boostT = this.dashT = 0;
      events.push({ type: 'wrecked', ship: this.index, value: 1 });
    }
  }

  private respawn(track: Track, events: SimEvent[]) {
    this.wreckT = 0;
    this.d = clamp(track.lineAt(this.dist), -8, 8);
    this.h = HOVER + 1.2; this.vh = 0;
    this.u = 110; this.w = 0; this.psi = 0; this.yawRate = 0; this.steer = 0;
    this.energy = 28;
    this.invulnT = 2.5;
    this.savePose();
    events.push({ type: 'respawn', ship: this.index, value: 1 });
  }
}

const HL = 6.6, HW = 3.7;
/** One knock counts once, however many ticks the hulls stay in contact. */
const CONTACT_COOLDOWN = 0.3;
/** Jostling off the grid is free. */
const FREE_CONTACT = 2;
export function collideShips(a: Ship, b: Ship, track: Track, events: SimEvent[], time: number) {
  if (a.wreckT > 0 || b.wreckT > 0) return;
  const ds = loopDelta(a.dist, b.dist, track.length);
  if (Math.abs(ds) > HL) return;
  const dd = a.d - b.d;
  if (Math.abs(dd) > HW || Math.abs(a.h - b.h) > 2.6) return;
  const nx = ds / HL, ny = dd / HW;
  const r = Math.hypot(nx, ny);
  if (r >= 1) return;
  // Resolve along the scaled normal, biased sideways: nose-to-tail contact should
  // slide the ships apart, not stop the one behind dead.
  let gx = nx * 0.12 / HL, gy = (r < 1e-3 ? 1 : ny || 0.05) / HW;
  const gl = Math.hypot(gx, gy);
  gx /= gl; gy /= gl;
  const push = (1 - r) * HW * 0.5;
  a.d += gy * push * 0.5; b.d -= gy * push * 0.5;
  a.dist += gx * push * 0.5; b.dist -= gx * push * 0.5;
  const rel = (a.u - b.u) * gx + (a.w - b.w) * gy;
  if (rel < 0) {
    const ma = a.spec.toughness, mb = b.spec.toughness;
    const j = Math.min((-1.45 * rel) / (1 / ma + 1 / mb), 16 * Math.min(ma, mb));
    a.u += (j * gx) / ma; a.w += (j * gy) / ma;
    b.u -= (j * gx) / mb; b.w -= (j * gy) / mb;
    const hit = clamp(-rel / 40, 0, 1);
    if (hit > 0.08 && time - (a.contact[b.index] ?? -9) > CONTACT_COOLDOWN) {
      a.contact[b.index] = time;
      if (time > FREE_CONTACT) { a.damage(hit * 7, events); b.damage(hit * 7, events); }
      events.push({ type: 'shipHit', ship: a.index, other: b.index, value: hit });
    }
  }
}


