import * as THREE from 'three';
import { mod } from '../sim/math.ts';
import { makeFrame } from '../sim/track.ts';
import type { Track } from '../sim/track.ts';
import type { World } from '../sim/world.ts';
import type { Pose } from '../sim/ship.ts';
import { ADDITIVE } from './materials.ts';
import { shared } from './glsl.ts';
import type { ShipView } from './shipView.ts';

const MAX_PLUMES = 64;

/** Engine exhaust: tapered shells whose brightness follows how much hot gas the eye looks through. */
export class Plumes {
  readonly mesh: THREE.InstancedMesh;
  readonly flares: THREE.InstancedMesh;
  private readonly param = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PLUMES * 2), 2);
  private readonly tint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PLUMES * 3), 3);
  private readonly fParam = new THREE.InstancedBufferAttribute(new Float32Array(32 * 4), 4);
  private readonly m = new THREE.Matrix4();
  private readonly l = new THREE.Matrix4();

  constructor() {
    const g = new THREE.CylinderGeometry(1, 1, 1, 20, 14, true);
    g.rotateX(Math.PI / 2);
    g.translate(0, 0, 0.5);
    g.setAttribute('iParam', this.param);
    g.setAttribute('iTint', this.tint);
    const mat = new THREE.ShaderMaterial({
      ...ADDITIVE, side: THREE.DoubleSide, uniforms: { ...shared },
      vertexShader: /* glsl */ `
        attribute vec2 iParam; attribute vec3 iTint; varying float vZ; varying vec3 vN; varying vec3 vV; varying vec2 vP; varying vec3 vT; varying float vA;
        uniform float uTime;
        void main(){
          float z = position.z; vZ = z; vP = iParam; vT = iTint; vA = atan(position.y, position.x);
          float bulge = 1.0 + 0.28*sin(min(z*5.0,1.0)*3.1416)*iParam.x;
          float r = bulge * pow(max(1.0 - z, 0.0), 0.62) ;
          vec3 p = vec3(position.xy * r, z);
          p.xy += 0.05 * z * vec2(sin(uTime*61.0 + z*9.0), cos(uTime*53.0 + z*11.0));
          mat4 mv = viewMatrix * modelMatrix * instanceMatrix;
          vec4 q = mv * vec4(p, 1.0); vV = -q.xyz; vN = mat3(mv) * vec3(position.xy / (vec2(length(instanceMatrix[0].xyz)) * length(instanceMatrix[0].xyz)), 0.0);
          gl_Position = projectionMatrix * q; }`,
      fragmentShader: /* glsl */ `
        precision highp sampler3D; uniform sampler3D uNoise; uniform float uTime;
        varying float vZ; varying vec3 vN; varying vec3 vV; varying vec2 vP; varying vec3 vT; varying float vA;
        void main(){
          float f = abs(dot(normalize(vN), normalize(vV)));
          float n = texture(uNoise, vec3(vA*0.16, vZ*0.7 - uTime*5.0, uTime*0.7)).g;
          float body = pow(f, 1.9) * pow(clamp(1.0 - vZ, 0.0, 1.0), 2.1) * smoothstep(0.0, 0.03, vZ);
          float dia = 1.0 + 2.0*vP.y*pow(0.5 + 0.5*cos(vZ*34.0 - 0.6), 3.0)*(1.0 - vZ);
          float hot = body * (0.55 + 0.9*n) * dia;
          // Edges break up into licks of flame; the core stays solid and white-hot.
          float lick = smoothstep(0.30, 0.62, n + (1.0 - vZ)*0.35 - (1.0 - f)*0.25);
          vec3 sheath = mix(vT*vT, vT, clamp(hot, 0.0, 1.0));
          vec3 c = mix(sheath, vec3(1.0), clamp(hot*1.05 - 0.12, 0.0, 0.94)) * hot * vP.x * mix(lick, 1.0, 0.25 + 0.5*(1.0 - vZ));
          gl_FragColor = vec4(c, 1.0); }`,
    });
    this.mesh = new THREE.InstancedMesh(g, mat, MAX_PLUMES);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 30;

    const q = new THREE.PlaneGeometry(2, 2);
    q.setAttribute('iParam', this.fParam);
    const fm = new THREE.ShaderMaterial({
      ...ADDITIVE, uniforms: { ...shared },
      vertexShader: /* glsl */ `attribute vec4 iParam; varying vec2 vQ; varying vec4 vP;
        void main(){ vQ = position.xy; vP = iParam; vec4 c = viewMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0); float s = length(instanceMatrix[0].xyz); c.xy += position.xy * s; c.z += 0.35; gl_Position = projectionMatrix * c; }`,
      fragmentShader: /* glsl */ `varying vec2 vQ; varying vec4 vP;
        void main(){ float r = length(vQ); float g = pow(max(1.0 - r, 0.0), 3.2); float st = exp(-abs(vQ.y)*42.0)*pow(max(1.0-abs(vQ.x),0.0),2.5);
          gl_FragColor = vec4((vP.rgb*g*0.75 + mix(vP.rgb,vec3(1.0),0.4)*st*0.35)*vP.a, 1.0); }`,
    });
    this.flares = new THREE.InstancedMesh(q, fm, 32);
    this.flares.frustumCulled = false;
    this.flares.renderOrder = 31;
  }

  update(world: World, views: ShipView[], throttle: number[], flash: number) {
    let n = 0, k = 0;
    for (let i = 0; i < views.length; i++) {
      const v = views[i], ship = world.ships[i];
      if (!v.group.visible || ship.wreckT > 0) continue;
      const b = ship.boostLevel + (i === 0 ? flash * 0.9 : 0), t = throttle[i];
      for (const z of v.nozzles) {
        for (let layer = 0; layer < 2; layer++) {
          const inner = layer === 1;
          const r = z.r * (inner ? 0.5 : 0.92) * (1 + b * 0.12);
          const len = (inner ? 0.78 : 1) * (0.7 + t * 1.6 + b * 2.5) * (0.7 + z.r * 0.9);
          this.l.makeScale(r / Math.sqrt(v.squash), r * Math.sqrt(v.squash), len).setPosition(z.x, z.y, z.z - 0.1);
          this.mesh.setMatrixAt(n, this.m.multiplyMatrices(v.world, this.l));
          this.param.setXY(n, (inner ? 2.7 : 0.62) * (0.45 + t * 0.6 + b * 1.35), 0.35 + b);
          this.tint.setXYZ(n, v.glow.r, v.glow.g, v.glow.b);
          n++;
        }
        const s = z.r * (1.7 + t * 0.6 + b * 2.4);
        this.l.makeScale(s, s, s).setPosition(z.x, z.y, z.z);
        this.flares.setMatrixAt(k, this.m.multiplyMatrices(v.world, this.l));
        this.fParam.setXYZW(k, v.glow.r, v.glow.g, v.glow.b, 0.35 + t * 0.3 + b * 1.1);
        k++;
      }
    }
    this.mesh.count = n; this.flares.count = k;
    this.mesh.instanceMatrix.needsUpdate = this.flares.instanceMatrix.needsUpdate = true;
    this.param.needsUpdate = this.tint.needsUpdate = this.fParam.needsUpdate = true;
  }
}

const TRAIL_POINTS = 44;
/** Light ribbons from the wingtips, sampled on simulation time so they look the same at any frame rate. */
export class Trails {
  readonly mesh: THREE.Mesh;
  private readonly hist: Float32Array;
  private readonly pos: THREE.BufferAttribute;
  private readonly dir: THREE.BufferAttribute;
  private readonly data: THREE.BufferAttribute;
  private readonly heads: Int32Array;
  private readonly tmp = new THREE.Vector3();
  private lastT = -1;
  private readonly n: number;

  constructor(views: ShipView[]) {
    this.n = views.length * 2;
    const verts = this.n * TRAIL_POINTS * 2;
    this.hist = new Float32Array(this.n * TRAIL_POINTS * 4);
    this.heads = new Int32Array(this.n);
    const g = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.dir = new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.data = new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const tint = new Float32Array(verts * 3);
    const idx: number[] = [];
    for (let r = 0; r < this.n; r++) {
      const c = views[r >> 1].glow;
      for (let i = 0; i < TRAIL_POINTS; i++) for (let e = 0; e < 2; e++) {
        const v = (r * TRAIL_POINTS + i) * 2 + e;
        tint.set([c.r, c.g, c.b], v * 3);
        this.data.setX(v, e ? 1 : -1);
        this.data.setY(v, i / (TRAIL_POINTS - 1));
      }
      for (let i = 0; i < TRAIL_POINTS - 1; i++) {
        const a = (r * TRAIL_POINTS + i) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    g.setAttribute('position', this.pos); g.setAttribute('aDir', this.dir); g.setAttribute('aData', this.data);
    g.setAttribute('aTint', new THREE.BufferAttribute(tint, 3));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      ...ADDITIVE, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `attribute vec3 aDir; attribute vec3 aData; attribute vec3 aTint; varying vec3 vC; varying float vE;
        void main(){ vec4 p = viewMatrix*vec4(position,1.0); vec3 d = normalize(mat3(viewMatrix)*aDir + vec3(1e-5)); vec3 s = normalize(cross(d, normalize(-p.xyz)));
          float near = smoothstep(1.5, 7.0, -p.z);
          p.xyz += s*aData.x*mix(0.032, 0.010, aData.y)*(1.0+aData.z*0.8); vE = aData.x; vC = aTint*aData.z*pow(1.0-aData.y,1.6)*near; gl_Position = projectionMatrix*p; }`,
      fragmentShader: 'varying vec3 vC; varying float vE; void main(){ gl_FragColor = vec4(vC*max(1.0-vE*vE, 0.0)*0.85, 1.0); }',
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 29;
  }

  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }

  update(world: World, views: ShipView[], time: number) {
    const fresh = this.lastT < 0;
    const steps = fresh ? TRAIL_POINTS : Math.min(TRAIL_POINTS, Math.floor(time * 120) - Math.floor(this.lastT * 120));
    for (let r = 0; r < this.n; r++) {
      const v = views[r >> 1], ship = world.ships[r >> 1];
      this.tmp.copy(v.tips[r & 1] ?? this.tmp.set(0, 0, 0)).applyMatrix4(v.world);
      const strength = v.group.visible ? Math.max(0, Math.min(1, (ship.u - 90) / 90)) * (0.10 + 0.55 * Math.min(1, Math.abs(ship.yawRate) * 0.9 + Math.abs(ship.air) * 0.6)) + ship.boostLevel * 0.42 : 0;
      const base = r * TRAIL_POINTS * 4;
      for (let k = 0; k < steps; k++) {
        this.heads[r] = (this.heads[r] + 1) % TRAIL_POINTS;
        this.hist.set([this.tmp.x, this.tmp.y, this.tmp.z, strength], base + this.heads[r] * 4);
      }
      let px = this.tmp.x, py = this.tmp.y, pz = this.tmp.z;
      for (let i = 0; i < TRAIL_POINTS; i++) {
        const h = base + ((this.heads[r] - i + 1 + TRAIL_POINTS * 2) % TRAIL_POINTS) * 4;
        const x = i === 0 ? this.tmp.x : this.hist[h], y = i === 0 ? this.tmp.y : this.hist[h + 1], z = i === 0 ? this.tmp.z : this.hist[h + 2];
        const a = i === 0 ? strength : this.hist[h + 3];
        const vtx = (r * TRAIL_POINTS + i) * 2;
        const dx = px - x, dy = py - y, dz = pz - z;
        for (let e = 0; e < 2; e++) {
          this.pos.setXYZ(vtx + e, x, y, z);
          this.dir.setXYZ(vtx + e, dx, dy, dz);
          this.data.setZ(vtx + e, a);
        }
        px = x; py = y; pz = z;
      }
    }
    this.lastT = time;
    this.pos.needsUpdate = this.dir.needsUpdate = this.data.needsUpdate = true;
  }
}

/** Contact shadow and field glow under each ship, projected on the road. */
export class Underglow {
  readonly mesh: THREE.InstancedMesh;
  private readonly tint = new THREE.InstancedBufferAttribute(new Float32Array(8 * 4), 4);
  private readonly f = makeFrame();
  private readonly m = new THREE.Matrix4();

  constructor() {
    const g = new THREE.PlaneGeometry(1, 1, 1, 6);
    g.rotateX(-Math.PI / 2);
    g.setAttribute('iTint', this.tint);
    this.mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      vertexShader: 'attribute vec4 iTint; varying vec2 vU; varying vec4 vT; void main(){ vU = uv*2.0-1.0; vT = iTint; gl_Position = projectionMatrix*viewMatrix*instanceMatrix*vec4(position,1.0); }',
      fragmentShader: `varying vec2 vU; varying vec4 vT; void main(){ float r = length(vU*vec2(1.0,1.0)); float b = smoothstep(1.0,0.15,r);
        float g = pow(max(1.0-length(vU*vec2(1.15,1.05)-vec2(0.0,-0.34)),0.0),2.2)*smoothstep(1.0,0.55,abs(vU.y))*smoothstep(1.0,0.6,abs(vU.x)); gl_FragColor = vec4(vT.rgb*g, b*b*vT.a); }`,
    }), 8);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
  }

  update(world: World, views: ShipView[], poses: Pose[]) {
    const f = this.f;
    for (let i = 0; i < views.length; i++) {
      const p = poses[i], ship = world.ships[i], v = views[i];
      world.track.frame(p.dist - 0.3, f);
      const w = v.group.visible ? 6.2 + p.h : 0, l = 10.5 + p.h;
      this.m.set(
        f.rx * w, f.ux, -f.tx * l, f.px + f.rx * p.d + f.ux * 0.06,
        f.ry * w, f.uy, -f.ty * l, f.py + f.ry * p.d + f.uy * 0.06,
        f.rz * w, f.uz, -f.tz * l, f.pz + f.rz * p.d + f.uz * 0.06, 0, 0, 0, 1);
      this.mesh.setMatrixAt(i, this.m);
      const k = (0.09 + ship.boostLevel * 0.5) / (0.6 + p.h * 0.5);
      this.tint.setXYZW(i, v.glow.r * k, v.glow.g * k, v.glow.b * k, 0.72 / (1 + p.h * 0.25));
    }
    this.mesh.count = views.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tint.needsUpdate = true;
  }
}

const SPARKS = 700;
export class Sparks {
  readonly mesh: THREE.InstancedMesh;
  private readonly p = new Float32Array(SPARKS * 3);
  private readonly v = new Float32Array(SPARKS * 3);
  private readonly life = new Float32Array(SPARKS);
  private readonly a: THREE.InstancedBufferAttribute;
  private readonly b: THREE.InstancedBufferAttribute;
  private head = 0;

  constructor() {
    const g = new THREE.PlaneGeometry(1, 1);
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(SPARKS * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(SPARKS * 3), 3).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    g.setAttribute('iPos', this.a); g.setAttribute('iVel', this.b);
    this.mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({
      ...ADDITIVE, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `attribute vec4 iPos; attribute vec3 iVel; varying vec2 vU; varying float vL;
        void main(){ vU = uv*2.0-1.0; vL = iPos.w; vec4 c = viewMatrix*vec4(iPos.xyz,1.0); vec3 v = mat3(viewMatrix)*iVel; float sp = length(v); vec3 d = v/max(sp,1e-3);
          vec3 s = normalize(cross(d, normalize(-c.xyz))+1e-5); c.xyz += d*position.y*(0.12+sp*0.012) + s*position.x*0.055*step(0.001,vL); gl_Position = projectionMatrix*c; }`,
      fragmentShader: 'varying vec2 vU; varying float vL; void main(){ float g = max(1.0-vU.x*vU.x, 0.0)*max(1.0-vU.y*vU.y, 0.0); vec3 c = mix(vec3(1.0,0.22,0.03), vec3(1.0,0.82,0.5), vL); gl_FragColor = vec4(c*g*vL*7.0,1.0); }',
    }), SPARKS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 32;
  }

  emit(n: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, spread: number) {
    for (let i = 0; i < n; i++) {
      const k = this.head = (this.head + 1) % SPARKS;
      this.p[k * 3] = x; this.p[k * 3 + 1] = y; this.p[k * 3 + 2] = z;
      const s = spread * (0.3 + Math.random());
      this.v[k * 3] = vx + (Math.random() - 0.5) * s; this.v[k * 3 + 1] = vy + (Math.random() - 0.3) * s; this.v[k * 3 + 2] = vz + (Math.random() - 0.5) * s;
      this.life[k] = 0.35 + Math.random() * 0.5;
    }
  }

  update(dt: number) {
    const drag = Math.exp(-1.6 * dt);
    for (let i = 0; i < SPARKS; i++) {
      if (this.life[i] <= 0) { this.a.setW(i, 0); continue; }
      this.life[i] -= dt;
      const j = i * 3;
      this.v[j] *= drag; this.v[j + 1] = this.v[j + 1] * drag - 24 * dt; this.v[j + 2] *= drag;
      this.p[j] += this.v[j] * dt; this.p[j + 1] += this.v[j + 1] * dt; this.p[j + 2] += this.v[j + 2] * dt;
      this.a.setXYZW(i, this.p[j], this.p[j + 1], this.p[j + 2], Math.max(0, Math.min(1, this.life[i] * 2)));
      this.b.setXYZ(i, this.v[j], this.v[j + 1], this.v[j + 2]);
    }
    this.a.needsUpdate = this.b.needsUpdate = true;
  }
}

const STREAKS = 110;
/** Sparse spray and dust passing the camera; only reads as motion, never as a tunnel of lines. */
export class Streaks {
  readonly mesh: THREE.InstancedMesh;
  private readonly u = { uDist: { value: 0 }, uLen: { value: 1 }, uAlpha: { value: 0 }, uFrame: { value: new THREE.Matrix4() } };
  private readonly f = makeFrame();

  constructor() {
    const g = new THREE.PlaneGeometry(1, 1);
    const seed = new Float32Array(STREAKS * 4);
    for (let i = 0; i < STREAKS; i++) {
      const a = Math.random() * 6.283, r = 3.5 + Math.random() * 15;
      seed.set([Math.cos(a) * r, Math.min(4.5, Math.max(-1.6, Math.sin(a) * r * 0.5 + 1.2)), Math.random() * 130, Math.random()], i * 4);
    }
    g.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seed, 4));
    this.mesh = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({
      ...ADDITIVE, side: THREE.DoubleSide, uniforms: this.u,
      vertexShader: /* glsl */ `attribute vec4 iSeed; uniform float uDist; uniform float uLen; uniform float uAlpha; uniform mat4 uFrame; varying vec2 vU; varying float vA;
        void main(){ vU = uv*2.0-1.0; float z = mod(iSeed.z - uDist*(0.85+0.3*iSeed.w), 130.0) - 12.0;
          vec4 a = viewMatrix*uFrame*vec4(iSeed.xy, -z, 1.0), b = viewMatrix*uFrame*vec4(iSeed.xy, -z - uLen*(0.6+iSeed.w), 1.0);
          vec4 c = mix(a, b, uv.y); vec3 s = normalize(cross(normalize(b.xyz-a.xyz), normalize(-c.xyz))); c.xyz += s*position.x*0.055;
          vA = uAlpha*smoothstep(118.0, 50.0, z)*smoothstep(-10.0, 6.0, z)*(0.3+0.7*iSeed.w); gl_Position = projectionMatrix*c; }`,
      fragmentShader: 'varying vec2 vU; varying float vA; void main(){ gl_FragColor = vec4(vec3(1.0,0.93,0.84)*max(1.0-vU.x*vU.x, 0.0)*max(1.0-vU.y*vU.y, 0.0)*vA, 1.0); }',
    }), STREAKS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 33;
    const id = new THREE.Matrix4();
    for (let i = 0; i < STREAKS; i++) this.mesh.setMatrixAt(i, id);
  }

  update(track: Track, dist: number, speed: number, boost: number) {
    const f = track.frame(dist, this.f);
    this.u.uFrame.value.set(f.rx, f.ux, -f.tx, f.px, f.ry, f.uy, -f.ty, f.py, f.rz, f.uz, -f.tz, f.pz, 0, 0, 0, 1);
    this.u.uDist.value = mod(dist, 130 * 2000);
    this.u.uLen.value = 1 + speed * 0.022 + boost * 6;
    this.u.uAlpha.value = Math.max(0, (speed - 100) / 100) * 0.12 + boost * 0.42;
    this.mesh.visible = this.u.uAlpha.value > 0.01;
  }
}

