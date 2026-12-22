import * as THREE from 'three';
import { makeRng, mod } from '../sim/math.ts';
import { makeFrame } from '../sim/track.ts';
import type { Frame, Track } from '../sim/track.ts';
import type { Group, Piece } from './kit.ts';
import { facadeMaterial, foliageMaterial, glassMaterial, lightMaterial, makeAdAtlas, rockMaterial, screenBasic, structMaterial } from './materials.ts';

interface Placement { piece: string; matrix: THREE.Matrix4 }

const FOOT: Record<string, number> = {
  tower_a: 44, tower_b: 62, tower_c: 56, tower_d: 62, tower_e: 50, tower_f: 58, tower_g: 74, tower_h: 84, midrise: 46,
  rock_a: 48, rock_b: 58, rock_c: 72, rock_d: 74,
};
const TALL: Record<string, number> = {
  tower_a: 345, tower_b: 452, tower_c: 213, tower_d: 314, tower_e: 250, tower_f: 344, tower_g: 640, tower_h: 100, midrise: 122,
  rock_a: 173, rock_b: 250, rock_c: 133, rock_d: 327,
};

export class Scenery {
  readonly group = new THREE.Group();
  private readonly traffic: { mesh: THREE.BatchedMesh; id: number; path: number; phase: number }[] = [];
  private readonly lanes: { a: THREE.Vector3; b: THREE.Vector3; speed: number; scale: number }[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(track: Track, kit: Map<string, Piece>, layer: number, density: number) {
    const placed = this.placeTrackside(track).concat(this.placeWorld(track, density));
    const atlas = makeAdAtlas();
    const materials: Record<Group, THREE.Material> = {
      struct: structMaterial(false), light: lightMaterial(false), facade: facadeMaterial(), screen: screenBasic(atlas),
      rock: rockMaterial(), foliage: foliageMaterial(), glass: glassMaterial(),
    };
    const air: Placement[] = [];
    const rng = makeRng(5);
    for (let i = 0; i < 3; i++) this.lanes.push({
      a: new THREE.Vector3(-2600 + i * 1400, 330 + i * 60, 1500 - i * 900), b: new THREE.Vector3(3200 - i * 500, 380 + i * 40, -1700 + i * 700), speed: 16, scale: 1.1,
    });
    for (let i = 0; i < 6; i++) {
      const y = 190 + rng() * 170, z = -1500 + i * 420;
      this.lanes.push({ a: new THREE.Vector3(-3000, y, z + rng() * 900), b: new THREE.Vector3(4200, y + 40, z - rng() * 900), speed: 85 + rng() * 40, scale: 1.3 });
    }
    const airRefs: number[] = [];
    this.lanes.forEach((_, i) => {
      const n = i < 3 ? 1 : 7;
      for (let k = 0; k < n; k++) { air.push({ piece: i < 3 ? 'airship' : 'skiff', matrix: new THREE.Matrix4() }); airRefs.push(i); }
    });

    for (const g of Object.keys(materials) as Group[]) {
      const items = placed.filter((p) => kit.get(p.piece)?.[g]);
      const airItems = air.map((p, i) => ({ p, lane: airRefs[i], i })).filter((x) => kit.get(x.p.piece)?.[g]);
      if (!items.length && !airItems.length) continue;
      const names = [...new Set([...items.map((p) => p.piece), ...airItems.map((x) => x.p.piece)])];
      let nv = 0, ni = 0;
      for (const n of names) { const geo = kit.get(n)![g]!; nv += geo.attributes.position.count; ni += geo.index!.count; }
      const mesh = new THREE.BatchedMesh(items.length + airItems.length, nv, ni, materials[g]);
      const ids = new Map(names.map((n) => [n, mesh.addGeometry(kit.get(n)![g]!)]));
      for (const it of items) mesh.setMatrixAt(mesh.addInstance(ids.get(it.piece)!), it.matrix);
      for (const { p, lane, i } of airItems) {
        const id = mesh.addInstance(ids.get(p.piece)!);
        this.traffic.push({ mesh, id, path: lane, phase: (i * 0.137) % 1 });
      }
      mesh.castShadow = g !== 'light' && g !== 'glass' && g !== 'screen';
      mesh.receiveShadow = mesh.castShadow;
      mesh.frustumCulled = false;
      mesh.sortObjects = g !== 'light';
      mesh.layers.enable(layer);
      if (g === 'glass') mesh.renderOrder = 20;
      this.group.add(mesh);
    }
    this.update(0);
  }

  update(t: number) {
    for (const v of this.traffic) {
      const l = this.lanes[v.path];
      const len = l.a.distanceTo(l.b);
      const f = mod(v.phase + (t * l.speed) / len, 1);
      this.p.lerpVectors(l.a, l.b, f);
      const yaw = Math.atan2(-(l.b.x - l.a.x), -(l.b.z - l.a.z));
      this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      this.s.setScalar(l.scale);
      v.mesh.setMatrixAt(v.id, this.m.compose(this.p, this.q, this.s));
    }
  }

  private basis(f: Frame, d: number, h: number, flip: boolean, upright: boolean, scale = 1): THREE.Matrix4 {
    const m = new THREE.Matrix4();
    const x = new THREE.Vector3(f.rx, f.ry, f.rz), y = new THREE.Vector3(f.ux, f.uy, f.uz), z = new THREE.Vector3(-f.tx, -f.ty, -f.tz);
    const pos = new THREE.Vector3(f.px, f.py, f.pz).addScaledVector(x, d).addScaledVector(y, h);
    if (upright) { y.set(0, 1, 0); z.y = 0; z.normalize(); x.crossVectors(y, z); }
    if (flip) { x.negate(); z.negate(); }
    m.makeBasis(x.multiplyScalar(scale), y.multiplyScalar(scale), z.multiplyScalar(scale));
    return m.setPosition(pos);
  }

  private placeTrackside(track: Track): Placement[] {
    const out: Placement[] = [];
    const f = makeFrame();
    const L = track.length;
    const put = (piece: string, s: number, d: number, h = 0, flip = false, upright = false, scale = 1) => {
      track.frame(s, f);
      out.push({ piece, matrix: this.basis(f, d, h, flip, upright, scale) });
    };
    const inTunnel = (s: number, pad = 0) => mod(s, L) > track.tunnel[0] - pad && mod(s, L) < track.tunnel[1] + pad;
    const [loop0, loop1] = track.section('loop');
    const inLoop = (s: number) => { const q = mod(s, L); return q > loop0 - 60 && q < loop1 + 60; };

    put('gate_start', 0, 0);
    for (const s of [330, 700, 1120, 1490, 1800, 2130, 2420, 2720, 3860, 4860, 5150, 5420, 5700, 5960, 6240, 6520, 6780, 7080, 7330, 7560]) {
      put('gantry', s, 0);
      // Pull the feet in so they stand on the barriers whatever the road width.
      out[out.length - 1].matrix.scale(new THREE.Vector3((track.half(s) + 1.6) / 22.45, 1, 1));
    }
    // Pylons only where there is open sea below, not another stretch of road.
    const c = track.c;
    const clearBelow = (x: number, y: number, z: number, self: number) => {
      for (let i = 0; i < track.n; i += 8) {
        let ds = Math.abs(i * track.ds - mod(self, L)); ds = Math.min(ds, L - ds);
        if (ds < 90) continue;
        if (c.py[i] < y && Math.hypot(c.px[i] - x, c.pz[i] - z) < 32) return false;
      }
      return true;
    };
    const pylon = (s: number, d: number, drop: number) => {
      track.frame(s, f);
      if (f.uy < 0.72 || inLoop(s)) return;
      const m = this.basis(f, d, -drop, false, true);
      const e = m.elements;
      if (clearBelow(e[12], e[13], e[14], s)) out.push({ piece: 'pylon', matrix: m });
    };
    for (let s = 40; s < L - 20; s += 96) pylon(s, 0, 4.3);

    for (const [s, side] of [[90, 1], [200, 1], [150, -1], [260, -1], [L - 60, 1], [5080, -1], [5190, -1], [1000, -1]] as const) {
      const half = track.half(s);
      put('grandstand', s, side * (half + 9), -0.6, side < 0, true);
      pylon(s - 26, side * (half + 20), 2.2); pylon(s + 26, side * (half + 20), 2.2);
    }
    for (const [s, side] of [[600, -1], [1460, 1], [1780, 1], [2110, -1], [2560, 1], [3800, 1], [3930, -1], [4930, -1], [5480, 1], [5640, -1], [6480, 1], [6960, -1], [7190, 1], [7640, -1]] as const) {
      const half = track.half(s);
      put('billboard', s, side * (half + 21), -1, false, true);
      pylon(s, side * (half + 21), 2);
    }
    for (let s = 20, i = 0; s < L; s += 44, i++) {
      if (inTunnel(s, 20)) continue;
      const k = track.sample(track.kYaw, s);
      if (Math.abs(k) < 0.0016) {
        const side = i % 2 ? 1 : -1;
        put('lamp', s, side * (track.half(s) + 1.7), 0.2, side < 0);
      }
    }
    for (let s = 0; s < L; s += 15) {
      if (inTunnel(s, 12)) continue;
      const k = track.sample(track.kYaw, s);
      if (Math.abs(k) > 0.0019) {
        const side = k > 0 ? -1 : 1;
        put('fin', s, side * (track.half(s) + 2.1), -0.3, side < 0);
      }
    }
    // Fins ring the loop on both sides so it reads as a structure from outside.
    for (let s = loop0; s < loop1; s += 30) for (const side of [1, -1]) put('fin', s, side * (track.half(s) + 2.1), -0.3, side < 0);
    return out;
  }

  private placeWorld(track: Track, density: number): Placement[] {
    const rng = makeRng(20260);
    const out: Placement[] = [];
    const taken: { x: number; z: number; r: number }[] = [];
    const c = track.c, L = track.length;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < track.n; i += 10) pts.push([c.px[i], c.py[i], c.pz[i]]);
    let cx = 0, cz = 0;
    for (const p of pts) { cx += p[0] / pts.length; cz += p[2] / pts.length; }
    const fits = (x: number, z: number, r: number, tall: number, gap: number) => {
      for (const p of pts) if (p[1] - 30 < tall && Math.hypot(p[0] - x, p[2] - z) < r + 24 + gap) return false;
      for (const t of taken) if (Math.hypot(t.x - x, t.z - z) < t.r + r + 8) return false;
      return true;
    };
    const place = (piece: string, x: number, z: number, scale: number, yaw: number, gap: number) => {
      const r = FOOT[piece] * scale;
      if (!fits(x, z, r, TALL[piece] * scale, gap)) return false;
      taken.push({ x, z, r });
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw), new THREE.Vector3(scale, scale, scale));
      out.push({ piece, matrix: m });
      return true;
    };
    const city = ['tower_a', 'tower_b', 'tower_c', 'tower_d', 'tower_e', 'tower_f', 'tower_h'];
    const rocks = ['rock_a', 'rock_b', 'rock_c', 'rock_d'];
    const pick = (l: string[]) => l[Math.floor(rng() * l.length)];

    // The landmark spire stands inside the circuit, visible from every straight.
    for (let i = 0; i < 60 && !place('tower_g', cx - 300 + (rng() - 0.5) * 500, cz - 80 + (rng() - 0.5) * 300, 1.05, rng() * 6, 40); i++);

    // Close to the road: what sells speed. Rock on the seaward side, towers on the city side.
    const f = makeFrame();
    const rocky = (s: number) => (s > 2100 && s < 5000 ? 0.86 : s > 1500 && s < 2100 ? 0.4 : 0.1);
    for (let s = 60; s < L; s += 95) {
      track.frame(s, f);
      for (const side of [1, -1]) {
        for (let tries = 0; tries < 5; tries++) {
          const piece = rng() < rocky(s) ? pick(rocks) : pick(city);
          const scale = 0.72 + rng() * 0.5;
          const dist = FOOT[piece] * scale + 30 + rng() * 70 * (tries + 1) * 0.5;
          const rl = Math.hypot(f.rx, f.rz) || 1;
          if (place(piece, f.px + (f.rx / rl) * dist * side, f.pz + (f.rz / rl) * dist * side, scale, rng() * 6.28, 6)) break;
        }
      }
    }
    // Middle distance.
    const mid = Math.round(150 * density);
    for (let i = 0; i < mid * 3 && out.length < 60 + mid; i++) {
      const a = rng() * 6.283, r = 500 + rng() * 1900;
      const x = cx + Math.cos(a) * r * 1.2, z = cz + Math.sin(a) * r;
      const west = x < cx + 150;
      place(rng() < (west ? 0.12 : 0.8) ? pick(rocks) : rng() < 0.35 ? 'midrise' : pick(city), x, z, 0.8 + rng() * 0.5, rng() * 6.28, 30);
    }
    // Skyline.
    const far = Math.round(190 * density);
    for (let i = 0; i < far; i++) {
      const a = rng() * 6.283, r = 2500 + Math.pow(rng(), 1.4) * 3800;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      const cityArc = Math.cos(a - 2.6) > 0.1;
      if (cityArc) place(rng() < 0.55 ? 'midrise' : pick(city), x, z, 0.9 + rng() * 0.7, rng() * 6.28, 30);
      else if (rng() < 0.6) place(pick(rocks), x, z, 0.9 + rng() * 0.9, rng() * 6.28, 30);
    }
    return out;
  }
}

