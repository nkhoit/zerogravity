import { clamp, DEG, lerp, mod } from './math.ts';

/**
 * The circuit is authored like a road: each section gives a length, how far it
 * turns, its climb angle, bank and width. The piecewise targets are blurred so
 * curvature is continuous, integrated into a curve, and three free parameters
 * are solved so the loop closes exactly.
 */
interface Section {
  name: string;
  len: number;
  yaw?: number;
  pitch?: number;
  bank?: number;
  half: number;
  loop?: boolean;
  roll?: number;
}

const SECTIONS: Section[] = [
  { name: 'start', len: 520, half: 17 },
  { name: 'sweeper', len: 640, yaw: 112, pitch: 1.5, bank: 26, half: 17 },
  { name: 'link', len: 200, pitch: 1, half: 15 },
  { name: 'essLeft', len: 310, yaw: -66, pitch: 2, bank: -24, half: 14.5 },
  { name: 'essRight', len: 330, yaw: 72, pitch: 3, bank: 25, half: 14.5 },
  { name: 'climb', len: 340, pitch: 14, half: 14.5 },
  { name: 'crest', len: 120, pitch: 2, half: 15 },
  { name: 'dive', len: 430, yaw: -14, pitch: -19, bank: -4, half: 15 },
  { name: 'tunnel', len: 660, yaw: 78, pitch: -1.5, bank: 27, half: 14 },
  { name: 'shore', len: 280, half: 16 },
  { name: 'loop', len: 720, half: 15, loop: true },
  { name: 'runout', len: 230, half: 16 },
  { name: 'hairpin', len: 480, yaw: 120, pitch: 2.5, bank: 38, half: 17.5 },
  { name: 'approach', len: 260, pitch: 3, half: 15 },
  { name: 'corkscrew', len: 600, pitch: 3, half: 14.5, roll: -360 },
  { name: 'spire', len: 440, yaw: -76, pitch: 0, bank: -30, half: 15 },
  { name: 'lowline', len: 240, pitch: -4, half: 15 },
  { name: 'final', len: 520, yaw: 134, pitch: -2, bank: 34, half: 17 },
  { name: 'grid', len: 250, half: 17 },
];

const LOOP_YAW = 8 * DEG;

interface Curve {
  n: number;
  ds: number;
  length: number;
  px: Float64Array; py: Float64Array; pz: Float64Array;
  tx: Float64Array; ty: Float64Array; tz: Float64Array;
  ux: Float64Array; uy: Float64Array; uz: Float64Array;
  half: Float64Array;
  starts: Map<string, [number, number]>;
}

function blurLoop(src: Float64Array, radius: number, passes: number) {
  const n = src.length;
  let a = src;
  for (let p = 0; p < passes; p++) {
    const b = new Float64Array(n);
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += a[mod(i, n)];
    for (let i = 0; i < n; i++) {
      b[i] = sum / (2 * radius + 1);
      sum += a[mod(i + radius + 1, n)] - a[mod(i - radius, n)];
    }
    a = b;
  }
  return a;
}

function integrate(sections: Section[]): { curve: Curve; gap: [number, number, number] } {
  const length = sections.reduce((t, s) => t + s.len, 0);
  const n = Math.round(length);
  const ds = length / n;
  const mk = () => new Float64Array(n);
  const yawRate = mk(), pitchT = mk(), bankT = mk(), loopRate = mk(), rollRate = mk(), halfT = mk(), win = mk();
  const starts = new Map<string, [number, number]>();
  let at = 0;
  for (const sec of sections) {
    starts.set(sec.name, [at, at + sec.len]);
    // Each metre-wide cell takes the exact overlap with the section, so totals
    // stay continuous in section length and the closure solver can converge.
    const i0 = Math.floor(at / ds), i1 = Math.ceil((at + sec.len) / ds);
    for (let i = i0; i < i1; i++) {
      const w = clamp(Math.min((i + 1) * ds, at + sec.len) - Math.max(i * ds, at), 0, ds) / ds;
      const j = Math.min(i, n - 1);
      yawRate[j] += (w * (sec.yaw ?? 0) * DEG) / sec.len;
      pitchT[j] += w * (sec.pitch ?? 0) * DEG;
      bankT[j] += w * (sec.bank ?? 0) * DEG;
      halfT[j] += w * sec.half;
      if (sec.loop) { loopRate[j] += (w * 2 * Math.PI) / sec.len; win[j] += w; }
      if (sec.roll) rollRate[j] += (w * sec.roll * DEG) / sec.len;
    }
    at += sec.len;
  }
  const yr = blurLoop(yawRate, 34, 3);
  const pt = blurLoop(pitchT, 46, 3);
  const bk = blurLoop(bankT, 40, 3);
  const lr = blurLoop(loopRate, 34, 3);
  const rr = blurLoop(rollRate, 50, 3);
  const hf = blurLoop(halfT, 30, 3);
  // The loop drifts sideways so its exit clears its entry.
  const lw = blurLoop(win.map((_, i) => {
    let m = 0;
    for (let k = -70; k <= 70; k += 5) m = Math.max(m, win[mod(i + k, n)]);
    return m;
  }), 30, 3);

  const c: Curve = {
    n, ds, length, starts, half: hf,
    px: mk(), py: mk(), pz: mk(), tx: mk(), ty: mk(), tz: mk(), ux: mk(), uy: mk(), uz: mk(),
  };
  let yaw = 0, loop = 0, roll = 0;
  let x = 0, y = 0, z = 0;
  const dir = (yw: number, p: number, out: number[]) => {
    out[0] = Math.sin(yw) * Math.cos(p); out[1] = Math.sin(p); out[2] = -Math.cos(yw) * Math.cos(p);
  };
  const t0 = [0, 0, 0], t1 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const yw = yaw + LOOP_YAW * Math.cos(loop) * lw[i];
    const p = pt[i] + loop;
    dir(yw, p, t0);
    c.px[i] = x; c.py[i] = y; c.pz[i] = z;
    c.tx[i] = t0[0]; c.ty[i] = t0[1]; c.tz[i] = t0[2];
    const u0x = -Math.sin(yw) * Math.sin(p), u0y = Math.cos(p), u0z = Math.cos(yw) * Math.sin(p);
    const r0x = t0[1] * u0z - t0[2] * u0y, r0y = t0[2] * u0x - t0[0] * u0z, r0z = t0[0] * u0y - t0[1] * u0x;
    const b = bk[i] + roll, cb = Math.cos(b), sb = Math.sin(b);
    c.ux[i] = u0x * cb + r0x * sb; c.uy[i] = u0y * cb + r0y * sb; c.uz[i] = u0z * cb + r0z * sb;
    const j = (i + 1) % n;
    yaw += ((yr[i] + yr[j]) / 2) * ds;
    loop += ((lr[i] + lr[j]) / 2) * ds;
    roll += ((rr[i] + rr[j]) / 2) * ds;
    dir(yaw + LOOP_YAW * Math.cos(loop) * lw[j], pt[j] + loop, t1);
    x += ((t0[0] + t1[0]) / 2) * ds; y += ((t0[1] + t1[1]) / 2) * ds; z += ((t0[2] + t1[2]) / 2) * ds;
  }
  return { curve: c, gap: [x, y, z] };
}

/** Newton solve for two straight lengths and one climb angle that close the lap. */
function solveClosure(): Curve {
  const secs = SECTIONS.map((s) => ({ ...s }));
  const find = (name: string) => secs.find((s) => s.name === name)!;
  const a = find('start'), b = find('approach'), c = find('dive');
  const get = () => [a.len, b.len, c.pitch!];
  const set = (v: number[]) => { a.len = v[0]; b.len = v[1]; c.pitch = v[2]; };
  const eps = [2, 2, 0.2];
  for (let it = 0; it < 12; it++) {
    const v = get();
    const e = integrate(secs).gap;
    if (Math.hypot(...e) < 0.02) break;
    const J: number[][] = [[], [], []];
    for (let k = 0; k < 3; k++) {
      const w = v.slice(); w[k] += eps[k]; set(w);
      const g = integrate(secs).gap;
      for (let r = 0; r < 3; r++) J[r][k] = (g[r] - e[r]) / eps[k];
    }
    const det = (m: number[][]) =>
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(J);
    const next = v.map((x, k) => {
      const m = J.map((row, r) => row.map((q, cc) => (cc === k ? -e[r] : q)));
      return x + clamp(det(m) / D, k === 2 ? -6 : -400, k === 2 ? 6 : 400);
    });
    set(next);
  }
  const { curve, gap } = integrate(secs);
  for (let i = 0; i < curve.n; i++) {
    const t = i / curve.n;
    curve.px[i] -= gap[0] * t; curve.py[i] -= gap[1] * t; curve.pz[i] -= gap[2] * t;
  }
  return curve;
}

export interface Frame {
  px: number; py: number; pz: number;
  tx: number; ty: number; tz: number;
  ux: number; uy: number; uz: number;
  rx: number; ry: number; rz: number;
  half: number;
}
export const makeFrame = (): Frame => ({
  px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: -1, ux: 0, uy: 1, uz: 0, rx: 1, ry: 0, rz: 0, half: 15,
});

export interface Pad { s: number; d: number; len: number; half: number }
export interface Strip { s0: number; s1: number; d0: number; d1: number }

const SEA_CLEARANCE = 46;

export class Track {
  readonly length: number;
  readonly n: number;
  readonly ds: number;
  readonly c: Curve;
  /** Curvature toward +right and toward +up, per metre. */
  readonly kYaw: Float64Array;
  readonly kPitch: Float64Array;
  readonly pads: Pad[];
  readonly recharge: Strip[];
  readonly tunnel: [number, number];
  /** Racing line lateral offset and its curvature, on a coarser grid. */
  readonly lineStep: number;
  readonly lineD: Float64Array;
  readonly lineK: Float64Array;

  constructor() {
    const c = (this.c = solveClosure());
    this.length = c.length;
    this.n = c.n;
    this.ds = c.ds;
    let minY = Infinity;
    for (let i = 0; i < c.n; i++) minY = Math.min(minY, c.py[i]);
    for (let i = 0; i < c.n; i++) c.py[i] += SEA_CLEARANCE - minY;

    const kYaw = new Float64Array(c.n), kPitch = new Float64Array(c.n);
    for (let i = 0; i < c.n; i++) {
      const a = mod(i - 2, c.n), b = (i + 2) % c.n, h = 4 * c.ds;
      const dx = (c.tx[b] - c.tx[a]) / h, dy = (c.ty[b] - c.ty[a]) / h, dz = (c.tz[b] - c.tz[a]) / h;
      const rx = c.ty[i] * c.uz[i] - c.tz[i] * c.uy[i];
      const ry = c.tz[i] * c.ux[i] - c.tx[i] * c.uz[i];
      const rz = c.tx[i] * c.uy[i] - c.ty[i] * c.ux[i];
      kYaw[i] = dx * rx + dy * ry + dz * rz;
      kPitch[i] = dx * c.ux[i] + dy * c.uy[i] + dz * c.uz[i];
    }
    this.kYaw = blurLoop(kYaw, 4, 2);
    this.kPitch = blurLoop(kPitch, 4, 2);

    const at = (name: string, t: number) => {
      const [s0, s1] = c.starts.get(name)!;
      return lerp(s0, s1, t);
    };
    this.tunnel = [at('tunnel', -0.04), at('tunnel', 0.97)];
    const pad = (s: number, d: number): Pad => ({ s, d, len: 14, half: 3.4 });
    this.pads = [
      pad(at('start', 0.7), 0),
      pad(at('link', 0.35), 7), pad(at('link', 0.35) + 70, 7),
      pad(at('climb', 0.25), -5),
      pad(at('shore', 0.55), 0), pad(at('shore', 0.55) + 60, 0),
      pad(at('runout', 0.45), -8),
      pad(at('corkscrew', 0.3), 5), pad(at('corkscrew', 0.62), -5),
      pad(at('lowline', 0.4), 6),
    ];
    this.recharge = [
      { s0: at('sweeper', 0.35), s1: at('sweeper', 0.85), d0: -15.5, d1: -8.5 },
      { s0: at('hairpin', 0.3), s1: at('hairpin', 0.82), d0: -16, d1: -8.5 },
      { s0: at('start', 0.05), s1: at('start', 0.42), d0: 8.5, d1: 15.5 },
    ];

    this.lineStep = this.length / Math.round(this.length / 12);
    const line = this.solveLine();
    this.lineD = line.d;
    this.lineK = line.k;
  }

  section(name: string): [number, number] {
    return this.c.starts.get(name)!;
  }

  sample(arr: Float64Array, s: number): number {
    const f = mod(s, this.length) / this.ds;
    const i = Math.floor(f) % this.n;
    return lerp(arr[i], arr[(i + 1) % this.n], f - Math.floor(f));
  }

  /** Smooth frame at arc length s: Hermite position, normalised-lerp axes. */
  frame(s: number, out: Frame): Frame {
    const c = this.c;
    const f = mod(s, this.length) / this.ds;
    const i0 = Math.floor(f), t = f - i0;
    const i = i0 % this.n, j = (i + 1) % this.n;
    const t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = (t3 - 2 * t2 + t) * this.ds;
    const h01 = -2 * t3 + 3 * t2, h11 = (t3 - t2) * this.ds;
    out.px = h00 * c.px[i] + h10 * c.tx[i] + h01 * c.px[j] + h11 * c.tx[j];
    out.py = h00 * c.py[i] + h10 * c.ty[i] + h01 * c.py[j] + h11 * c.ty[j];
    out.pz = h00 * c.pz[i] + h10 * c.tz[i] + h01 * c.pz[j] + h11 * c.tz[j];
    let tx = lerp(c.tx[i], c.tx[j], t), ty = lerp(c.ty[i], c.ty[j], t), tz = lerp(c.tz[i], c.tz[j], t);
    let l = 1 / Math.hypot(tx, ty, tz);
    tx *= l; ty *= l; tz *= l;
    let ux = lerp(c.ux[i], c.ux[j], t), uy = lerp(c.uy[i], c.uy[j], t), uz = lerp(c.uz[i], c.uz[j], t);
    const dot = ux * tx + uy * ty + uz * tz;
    ux -= dot * tx; uy -= dot * ty; uz -= dot * tz;
    l = 1 / Math.hypot(ux, uy, uz);
    ux *= l; uy *= l; uz *= l;
    out.tx = tx; out.ty = ty; out.tz = tz;
    out.ux = ux; out.uy = uy; out.uz = uz;
    out.rx = ty * uz - tz * uy; out.ry = tz * ux - tx * uz; out.rz = tx * uy - ty * ux;
    out.half = lerp(c.half[i], c.half[j], t);
    return out;
  }

  half(s: number) { return this.sample(this.c.half, s); }

  tunnelAmount(s: number): number {
    const m = mod(s, this.length), [a, b] = this.tunnel;
    return clamp(Math.min(m - a, b - m) / 24, 0, 1);
  }

  lineAt(s: number): number { return this.lineSample(this.lineD, s); }
  lineCurv(s: number): number { return this.lineSample(this.lineK, s); }
  private lineSample(arr: Float64Array, s: number) {
    const f = mod(s, this.length) / this.lineStep;
    const i = Math.floor(f) % arr.length;
    return lerp(arr[i], arr[(i + 1) % arr.length], f - Math.floor(f));
  }

  /** Minimum-curvature path between the walls: relax coarsely first so long bends converge, then refine. */
  private solveLine() {
    let d = new Float64Array(0);
    let grid = this.lineGrid(Math.round(this.length / 60));
    for (const [step, iterations] of [[60, 4000], [24, 1200], [12, 500]]) {
      const m = Math.round(this.length / step);
      const next = new Float64Array(m);
      for (let i = 0; i < m && d.length; i++) {
        const f = (i / m) * d.length, a = Math.floor(f);
        next[i] = lerp(d[a % d.length], d[(a + 1) % d.length], f - a);
      }
      d = next;
      grid = this.lineGrid(m);
      this.relaxLine(d, grid, iterations);
    }
    const { P, R, m } = grid;
    const q = (i: number, a: number) => P[i * 3 + a] + R[i * 3 + a] * d[i];
    const k = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const a = (i + m - 1) % m, b = (i + 1) % m;
      let kk = 0;
      for (let ax = 0; ax < 3; ax++) kk += (q(a, ax) - 2 * q(i, ax) + q(b, ax)) * R[i * 3 + ax];
      k[i] = kk / (this.lineStep * this.lineStep);
    }
    return { d, k };
  }

  private lineGrid(m: number) {
    const f = makeFrame();
    const P = new Float64Array(m * 3), R = new Float64Array(m * 3), lim = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      this.frame((i / m) * this.length, f);
      P.set([f.px, f.py, f.pz], i * 3);
      R.set([f.rx, f.ry, f.rz], i * 3);
      lim[i] = f.half - 5.4;
    }
    return { m, P, R, lim };
  }

  private relaxLine(d: Float64Array, g: { m: number; P: Float64Array; R: Float64Array; lim: Float64Array }, iterations: number) {
    const { m, P, R, lim } = g;
    const q = (i: number, a: number) => P[i * 3 + a] + R[i * 3 + a] * d[i];
    for (let it = 0; it < iterations; it++) {
      for (let i = 0; i < m; i++) {
        const a = (i + m - 1) % m, a2 = (i + m - 2) % m, b = (i + 1) % m, b2 = (i + 2) % m;
        let num = 0;
        for (let k = 0; k < 3; k++) {
          const target = (4 * (q(a, k) + q(b, k)) - q(a2, k) - q(b2, k)) / 6;
          num += (target - P[i * 3 + k]) * R[i * 3 + k];
        }
        d[i] = clamp(d[i] + (num - d[i]) * 0.9, -lim[i], lim[i]);
      }
    }
  }
}
