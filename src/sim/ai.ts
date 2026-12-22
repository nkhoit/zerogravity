import { clamp, damp, lerp, loopDelta } from './math.ts';
import type { Ship, ShipInput } from './ship.ts';
import { AIR_YAW, SHIP_HALF_WIDTH } from './ship.ts';
import type { Track } from './track.ts';

/** Seconds after GO before boost works, so the grid sorts itself out by driving. */
export const BOOST_LOCK = 4;

export interface Personality {
  /** 0..1 how close to the limit this pilot corners and how clean the line is. */
  skill: number;
  /** 0..1 eagerness to dive for gaps and spend energy. */
  aggression: number;
  /** Preferred offset from the ideal line, metres. */
  bias: number;
}

/**
 * Drives through the same ShipInput the player uses. It aims at a point on the
 * racing line, shifted to pass traffic, and looks ahead for corners it must
 * slow down for.
 */
export class Pilot {
  readonly p: Personality;
  private rng: () => number;
  private offset = 0;
  private wobble = 0;
  private wobbleT = 0;
  private boostWait: number;
  private readonly phase: number;
  private t = 0;

  constructor(p: Personality, rng: () => number) {
    this.p = p;
    this.rng = rng;
    this.phase = rng() * 6.28;
    this.offset = p.bias;
    this.boostWait = BOOST_LOCK + rng() * 1.6;
  }

  drive(ship: Ship, ships: Ship[], track: Track, dt: number, out: ShipInput) {
    this.t += dt;
    const v = Math.max(30, ship.speed);
    const { skill, aggression } = this.p;

    // --- traffic ------------------------------------------------------------
    let avoid = 0;
    let blocked = 1;
    const here = ship.d;
    const lim = track.half(ship.dist) - SHIP_HALF_WIDTH - 1.2;
    for (const o of ships) {
      if (o === ship || o.wreckT > 0) continue;
      const ds = loopDelta(o.dist, ship.dist, track.length);
      const closing = ship.u - o.u;
      const range = 26 + clamp(closing, 0, 80) * 0.9;
      if (ds > -5 && ds < range) {
        const dd = o.d - here;
        const near = 5.4;
        if (Math.abs(dd) < near) {
          let side = dd > 0 ? -1 : 1;
          // Go round on whichever side has room.
          if (side > 0 && o.d + near > lim) side = -1;
          if (side < 0 && o.d - near < -lim) side = 1;
          const urgency = 1 - clamp(ds, 0, range) / range;
          avoid += side * (near - Math.abs(dd) + 0.8) * (0.5 + urgency);
          if (ds > 0 && ds < 11 && Math.abs(dd) < 2.6 && closing > 0) blocked = 0.4;
        }
      }
    }
    if (this.wobbleT <= 0) {
      this.wobbleT = 1.2 + this.rng() * 2.5;
      this.wobble = (this.rng() - 0.5) * 5 * (1.1 - skill);
    }
    this.wobbleT -= dt;
    const wantOffset = this.p.bias + this.wobble + avoid;
    const rate = Math.abs(avoid) > 0.2 ? 3.2 + aggression * 2 : 1.1;
    this.offset += (clamp(wantOffset, -14, 14) - this.offset) * damp(rate, dt);

    // --- pads and strips ------------------------------------------------------
    let lure = 0, lureW = 0;
    if (Math.abs(avoid) < 0.5) {
      for (const p of track.pads) {
        const ds = loopDelta(p.s, ship.dist, track.length);
        if (ds > 0 && ds < 170) { lure = p.d; lureW = 0.85 * skill; }
      }
      if (ship.energy < 58 + aggression * 14) {
        for (const r of track.recharge) {
          const mid = (r.d0 + r.d1) / 2;
          const a = loopDelta(r.s0, ship.dist, track.length), b = loopDelta(r.s1, ship.dist, track.length);
          if (a < 150 && b > 10) { lure = mid; lureW = 0.95; }
        }
      }
    }

    // --- steering -------------------------------------------------------------
    const look = 22 + v * 0.36;
    const aimS = ship.dist + look;
    const aimLim = track.half(aimS) - SHIP_HALF_WIDTH - 2.2;
    let line = track.lineAt(aimS) * lerp(0.6, 1, skill) + this.offset;
    line = lerp(line, lure + avoid * 0.6, lureW);
    const aim = clamp(line, -aimLim, aimLim);
    // Cascade: lateral error gives a course, the course gives a nose angle (the
    // ship slides, so its course trails its nose by 1/grip), the nose gives a yaw rate.
    const course = Math.atan2(ship.w, Math.max(20, ship.u));
    const wantCourse = Math.atan2(aim - ship.d, look);
    const kNow = track.sample(track.kYaw, ship.dist + v * 0.06);
    const kLead = track.sample(track.kYaw, ship.dist + v * 0.16);
    const grip = ship.spec.grip;
    const wantPsi = clamp(course + (kNow * v + (wantCourse - course) * 3.4) / grip, -0.6, 0.6);
    const yawCap = ship.maxYaw(v);
    const need = kLead * v * (1 - ship.assist * 0.5) + (wantPsi - ship.psi) * 7;
    const steer = need / yawCap;
    out.airLeft = out.airRight = 0;
    if (Math.abs(steer) > 1.04) {
      const extra = clamp((Math.abs(steer) - 1) * yawCap / AIR_YAW, 0, 1);
      if (steer > 0) out.airRight = extra; else out.airLeft = extra;
    }
    out.steer = clamp(steer, -1, 1);

    // --- corner speed ---------------------------------------------------------
    let limit = 999;
    const cornerGrip = lerp(1.18, 1.42, skill);
    for (let a = 20; a < 300; a += 20) {
      const kk = Math.abs(track.sample(track.kYaw, ship.dist + a));
      if (kk < 0.0015) continue;
      const vCorner = cornerGrip / kk;
      limit = Math.min(limit, Math.sqrt(vCorner * vCorner + 2 * 70 * Math.max(0, a - 30)));
    }
    out.throttle = v > limit ? 0 : blocked;
    out.brake = v > limit * 1.09 ? clamp((v / limit - 1.09) * 6, 0, 1) : 0;

    // --- boost ----------------------------------------------------------------
    this.boostWait -= dt;
    out.boost = false;
    if (this.boostWait <= 0 && !ship.boosting && blocked === 1 && ship.energy > lerp(62, 34, aggression)) {
      let straight = true;
      for (let a = 0; a < 330; a += 30) {
        if (Math.abs(track.sample(track.kYaw, ship.dist + a)) > 0.0021 + skill * 0.0009) { straight = false; break; }
      }
      if (straight) {
        out.boost = true;
        this.boostWait = lerp(5.5, 2.2, aggression) + this.rng() * 3;
      }
    }
    void this.phase;
  }
}

