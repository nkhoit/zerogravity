import * as THREE from 'three';
import { clamp, damp, lerp } from '../sim/math.ts';
import { makeFrame } from '../sim/track.ts';
import type { Track } from '../sim/track.ts';
import type { Pose, Ship } from '../sim/ship.ts';
import type { World } from '../sim/world.ts';

interface RigState { d: number; h: number; look: number; fov: number; back: number; roll: number; shake: number; kick: number }
const zero = (): RigState => ({ d: 0, h: 3, look: 0, fov: 58, back: 8.5, roll: 0, shake: 0, kick: 0 });

export type View = 'chase' | 'far' | 'nose';
export const VIEWS: View[] = ['chase', 'far', 'nose'];

/** Chase camera that lives in track space, stepped with the simulation so its lag is the same at any frame rate. */
export class ChaseRig {
  view: View = 'chase';
  shakeScale = 1;
  fovOffset = 0;
  private a = zero();
  private b = zero();
  private readonly f = makeFrame();
  private readonly g = makeFrame();
  private readonly up = new THREE.Vector3();
  private readonly target = new THREE.Vector3();

  snap(ship: Ship) {
    this.b = zero();
    this.b.d = this.b.look = ship.d;
    this.a = { ...this.b };
  }

  bump(v: number) { this.b.shake = Math.min(1.4, this.b.shake + v); }
  /** The jolt when boost lights: applied straight to the lens, not smoothed. */
  kick(v = 1) { this.b.kick = Math.max(this.b.kick, v); this.bump(0.3 * v); }

  step(ship: Ship, track: Track, dt: number) {
    Object.assign(this.a, this.b);
    const b = this.b;
    const v = ship.speed, n = clamp(v / 188, 0, 1.5);
    const boost = ship.boostLevel;
    const course = Math.atan2(ship.w, Math.max(30, ship.u));
    const lim = track.half(ship.dist - b.back) - 0.9;
    b.d += (clamp(ship.d - Math.sin(course) * 3.2, -lim, lim) - b.d) * damp(10.5, dt);
    b.look += (ship.d + clamp(course * 13 + ship.psi * 3.5, -7, 7) - b.look) * damp(8, dt);
    const far = this.view === 'far' ? 1 : 0;
    b.h += (3.05 + far * 1.5 + ship.h * 0.55 - 0.6 * boost - b.h) * damp(7, dt);
    b.fov += (56 + 13 * Math.pow(Math.min(n, 1), 1.6) + 13.5 * boost - b.fov) * damp(boost > 0.5 ? 10 : 3.2, dt);
    b.back += (9.4 + far * 3.6 - 1.0 * Math.min(n, 1) + 0.6 * boost - b.back) * damp(5, dt);
    b.kick *= Math.exp(-6 * dt);
    b.roll += (ship.roll * 0.2 - b.roll) * damp(6, dt);
    b.shake *= Math.exp(-5.5 * dt);
  }

  apply(cam: THREE.PerspectiveCamera, pose: Pose, ship: Ship, track: Track, alpha: number, time: number) {
    const L = (k: keyof RigState) => lerp(this.a[k], this.b[k], alpha);
    const nose = this.view === 'nose';
    const kick = L('kick');
    const back = nose ? -1.2 : L('back') + 1.3 * kick;
    const f = track.frame(pose.dist - back, this.f);
    const g = track.frame(pose.dist + 17, this.g);
    const d = nose ? pose.d : L('d'), h = nose ? pose.h + 0.95 : L('h');
    const amp = (0.012 * clamp(ship.speed / 188, 0, 1) + 0.045 * ship.boostLevel + 0.35 * L('shake')) * this.shakeScale;
    const t = time;
    const sx = (Math.sin(t * 61.3) + Math.sin(t * 97.1 + 1.3) * 0.6) * amp * 0.5, sy = (Math.sin(t * 73.7 + 2.1) + Math.sin(t * 113.9) * 0.6) * amp * 0.5;
    cam.position.set(
      f.px + f.rx * (d + sx) + f.ux * (h + sy), f.py + f.ry * (d + sx) + f.uy * (h + sy), f.pz + f.rz * (d + sx) + f.uz * (h + sy));
    const ld = nose ? pose.d + pose.psi * 14 : L('look'), lh = nose ? 1.1 : 1.35 + pose.h * 0.35;
    this.target.set(
      g.px + g.rx * (ld + sx * 1.6) + g.ux * (lh + sy * 1.6), g.py + g.ry * (ld + sx * 1.6) + g.uy * (lh + sy * 1.6), g.pz + g.rz * (ld + sx * 1.6) + g.uz * (lh + sy * 1.6));
    const roll = nose ? pose.roll * 0.45 : L('roll');
    const cr = Math.cos(roll), sr = Math.sin(-roll);
    this.up.set(f.ux + g.ux, f.uy + g.uy, f.uz + g.uz).normalize().multiplyScalar(cr);
    this.up.x += f.rx * sr; this.up.y += f.ry * sr; this.up.z += f.rz * sr;
    cam.up.copy(this.up).normalize();
    cam.lookAt(this.target);
    cam.fov = clamp(L('fov') + 5.5 * kick + this.fovOffset + (nose ? 6 : 0), 40, 112);
    cam.near = 0.3;
    cam.updateProjectionMatrix();
  }
}

/** Broadcast-style shots for the title screen, the grid and after the finish. */
export class Director {
  private shot = -1;
  private shotT = 0;
  private readonly f = makeFrame();
  private readonly at = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private anchor = 0;
  private side = 1;
  private subject = 0;
  private age = 0;
  private readonly tmp = new THREE.Vector3();

  reset() { this.shot = -1; this.shotT = 0; }

  private point(track: Track, s: number, d: number, h: number, out: THREE.Vector3) {
    const f = track.frame(s, this.f);
    // Low shots must stay inside the barriers or they film the back of a wall.
    if (h < 5) d = clamp(d, 1.6 - f.half, f.half - 1.6);
    return out.set(f.px + f.rx * d + f.ux * h, f.py + f.ry * d + f.uy * h, f.pz + f.rz * d + f.uz * h);
  }

  /** Returns true when it cut to a new shot. */
  live(cam: THREE.PerspectiveCamera, world: World, poses: Pose[], dt: number, focus: boolean): boolean {
    const track = world.track;
    this.shotT -= dt;
    this.age += dt;
    // Cut away when another ship is about to fill the lens.
    if (this.age > 0.7) for (let i = 0; i < poses.length; i++) {
      if (i === this.subject) continue;
      const q = this.point(track, poses[i].dist, poses[i].d, poses[i].h, this.tmp);
      if (q.distanceToSquared(this.pos) < 46) { this.shotT = 0; break; }
    }
    let cut = false;
    if (this.shotT <= 0 || this.shot < 0) {
      cut = true;
      this.shot = (this.shot + 1) % 4;
      this.shotT = [5.5, 3.6, 5, 4][this.shot];
      this.age = 0;
      this.subject = focus ? 0 : world.order[Math.floor(Math.random() * 4)].index;
      // Film from the emptier side of the ship.
      let left = 0, right = 0;
      for (let i = 0; i < poses.length; i++) if (i !== this.subject && Math.abs(poses[i].dist - poses[this.subject].dist) < 24) { if (poses[i].d < poses[this.subject].d) left++; else right++; }
      this.side = left === right ? (Math.random() < 0.5 ? -1 : 1) : left > right ? 1 : -1;
      this.anchor = poses[this.subject].dist + 300;
      // A trackside camera needs a clear view down a straight.
      if (this.shot === 1 && [0, 100, 200, 300].some((a) => Math.abs(track.sample(track.kYaw, this.anchor - a)) > 0.0012 || Math.abs(track.sample(track.kPitch, this.anchor - a)) > 0.0015 || track.tunnelAmount(this.anchor - a) > 0)) { this.shot = 2; this.shotT = 5; }
    }
    const p = poses[this.subject], ship = world.ships[this.subject];
    const u = this.shotT;
    cam.fov = 48;
    const f = track.frame(p.dist, this.f);
    cam.up.set(f.ux, f.uy, f.uz);
    if (this.shot === 0) {
      this.point(track, p.dist + 9 + u * 0.8, p.d + this.side * (5.2 + u * 0.5), 1.9 + u * 0.15, this.pos);
      this.point(track, p.dist - 3, p.d, p.h, this.at);
    } else if (this.shot === 1) {
      const half = track.half(this.anchor);
      this.point(track, this.anchor, this.side * (half - 1), 6.5, this.pos);
      if (p.dist > this.anchor + 45) this.shotT = 0;
      this.point(track, p.dist, p.d, p.h, this.at);
      cam.fov = clamp(5200 / Math.max(60, this.pos.distanceTo(this.at)), 16, 62);
      const e = track.frame(this.anchor, this.f); cam.up.set(e.ux, e.uy, e.uz);
    } else if (this.shot === 2) {
      this.point(track, p.dist - 15, p.d * 0.6 + this.side * 5, 6.5, this.pos);
      this.point(track, p.dist + 22, p.d * 0.6, 0, this.at);
      cam.fov = 60;
    } else {
      this.point(track, p.dist + 1.5, p.d + this.side * 6.8, 1.0, this.pos);
      this.point(track, p.dist - 0.4, p.d, p.h + 0.3, this.at);
      cam.fov = 58;
    }
    void ship;
    cam.position.copy(this.pos);
    cam.near = 0.3;
    cam.lookAt(this.at);
    cam.updateProjectionMatrix();
    return cut;
  }

  /** Grid flyover: t runs 0..1. */
  grid(cam: THREE.PerspectiveCamera, world: World, pose: Pose, t: number): boolean {
    const track = world.track;
    const shot = t < 0.5 ? 0 : 1;
    const cut = shot !== this.shot;
    this.shot = shot;
    const e = (x: number) => x * x * (3 - 2 * x);
    if (shot === 0) {
      const k = e(t / 0.5);
      this.point(track, lerp(46, 12, k), lerp(-13, -9, k), lerp(13, 3.2, k), this.pos);
      this.point(track, lerp(-30, -44, k), lerp(0, 2, k), 1, this.at);
      cam.fov = 50;
    } else {
      const k = e((t - 0.5) / 0.5), a = lerp(-0.5, -Math.PI + 0.001, k);
      const r = lerp(7.4, 8.7, k);
      this.point(track, pose.dist + Math.cos(a) * r, pose.d + Math.sin(a) * r * 0.9, lerp(1.0, 2.9, k), this.pos);
      this.point(track, pose.dist + lerp(0, 17, k * k), pose.d, lerp(0.8, 1.6, k), this.at);
      cam.fov = lerp(46, 56, k);
    }
    const f = track.frame(pose.dist, this.f);
    cam.up.set(f.ux, f.uy, f.uz);
    cam.position.copy(this.pos);
    cam.near = 0.3;
    cam.lookAt(this.at);
    cam.updateProjectionMatrix();
    return cut;
  }

  /** Slow orbit for ship selection. */
  showroom(cam: THREE.PerspectiveCamera, world: World, pose: Pose, time: number, shiftX: number) {
    // From the sunlit side.
    const a = -0.72 + Math.sin(time * 0.22) * 0.42;
    this.point(world.track, pose.dist + Math.cos(a) * 9.2, pose.d + Math.sin(a) * 9.2, 2.5, this.pos);
    this.point(world.track, pose.dist, pose.d, 0.75, this.at);
    const f = world.track.frame(pose.dist, this.f);
    cam.up.set(f.ux, f.uy, f.uz);
    cam.position.copy(this.pos);
    cam.near = 0.3; cam.fov = 44;
    cam.lookAt(this.at);
    cam.translateX(shiftX);
    cam.updateProjectionMatrix();
  }
}

