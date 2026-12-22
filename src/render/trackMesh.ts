import * as THREE from 'three';
import { makeFrame } from '../sim/track.ts';
import type { Track } from '../sim/track.ts';
import { ADDITIVE, lightMaterial, structMaterial } from './materials.ts';
import { GLSL_COMMON, patch, shared } from './glsl.ts';
import type { Piece } from './kit.ts';

const CHUNK = 192;

class Builder {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; col: number[] = []; mat: number[] = []; trk: number[] = []; idx: number[] = [];
  private f = makeFrame();

  /** Maps kit space (x across, y up, -z along) onto the track surface. */
  bend(g: THREE.BufferGeometry, track: Track, s0: number, dOf: (x: number, half: number) => number, side: number) {
    const p = g.attributes.position.array, n = g.attributes.normal.array, c = g.attributes.color.array, m = g.attributes.aMat.array, u = g.attributes.uv.array;
    const base = this.pos.length / 3, count = g.attributes.position.count;
    const f = this.f;
    let last = NaN;
    for (let i = 0; i < count; i++) {
      const s = s0 - p[i * 3 + 2];
      if (s !== last) { track.frame(s, f); last = s; }
      const d = dOf(p[i * 3], f.half), h = p[i * 3 + 1];
      this.pos.push(f.px + f.rx * d + f.ux * h, f.py + f.ry * d + f.uy * h, f.pz + f.rz * d + f.uz * h);
      const nx = n[i * 3] * side, ny = n[i * 3 + 1], nz = -n[i * 3 + 2];
      this.nor.push(f.rx * nx + f.ux * ny + f.tx * nz, f.ry * nx + f.uy * ny + f.ty * nz, f.rz * nx + f.uz * ny + f.tz * nz);
      this.uv.push(u[i * 2], u[i * 2 + 1]);
      this.col.push(c[i * 3], c[i * 3 + 1], c[i * 3 + 2]);
      this.mat.push(m[i]);
      this.trk.push(d, s, f.half, track.tunnelAmount(s));
    }
    const ix = g.index!.array;
    for (let i = 0; i < ix.length; i += 3) {
      if (side > 0) this.idx.push(base + ix[i], base + ix[i + 1], base + ix[i + 2]);
      else this.idx.push(base + ix[i], base + ix[i + 2], base + ix[i + 1]);
    }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.mat, 1));
    g.setAttribute('aTrk', new THREE.Float32BufferAttribute(this.trk, 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const ROAD_PARS = /* glsl */ `
varying vec4 vTrk; varying vec2 vCrv; varying vec3 vTan;
float gRough; float gWall; vec3 gWallCol; vec3 gStud;
float ln(float x, float w, float f){ float a = max(w, f); return (1.0 - smoothstep(a - f*0.7, a + f*0.7, abs(x))) * min(1.0, w / a); }
float strip(float h, float c, float w, float blur){ float q = (h - c) / (w + blur); return exp(-q*q) * w / (w + blur); }
`;
const ROAD_COLOR = /* glsl */ `
  float d = vTrk.x, s = vTrk.y, hw = vTrk.z;
  float fd = fwidth(d) * 0.75 + 0.002, fs = fwidth(s) * 0.75 + 0.002;
  float ad = abs(d);
  vec3 np = vec3(d * 0.16, s * 0.021, 0.37);
  float nA = texture(uNoise, np).r, nB = texture(uNoise, vec3(d*0.9, s*0.9, 0.2)).a, nC = texture(uNoise, vec3(d*0.33, s*0.012, 0.7)).g;
  float lane = floor((d + hw) / (hw * 0.6667)); float slab = floor(s / 14.0 + lane * 0.5);
  float tint = zgHash(vec2(slab, lane));
  // Resurfaced stretches: each few hundred metres has its own tone and polish.
  float zone = texture(uNoise, vec3(s * 0.00061, 0.13, 0.77)).r, patchy = smoothstep(0.40, 0.62, texture(uNoise, vec3(d * 0.035, s * 0.0065, 0.55)).r);
  vec3 road = mix(vec3(0.034, 0.040, 0.050), vec3(0.074, 0.073, 0.074), smoothstep(0.36, 0.64, zone)) * (0.78 + 0.34*tint + 0.35*(nA-0.5) + 0.30*(nB-0.5));
  road *= mix(1.0, 0.72, patchy);
  // Rubberless racing line: exhaust scorch and polish down the middle of the lanes.
  float scorch = smoothstep(0.42, 0.66, nC) * smoothstep(hw - 2.0, hw - 6.0, ad);
  road *= 1.0 - 0.30*scorch;
  gRough = mix(0.46, 0.20, patchy) + 0.16*(nA-0.5) + 0.12*(nB-0.5) - 0.10*scorch + 0.05*tint;
  // Flush lights along the lane edges.
  { float q = (fract(s / 12.0) - 0.5) * 12.0; float e2 = ln(ad - (hw - 2.9), 0.09, fd) * smoothstep(0.62 + fs, 0.62 - fs, abs(q)); gStud = mix(vec3(1.0,0.86,0.62), vec3(1.0,0.32,0.08), step(0.0016, abs(vCrv.x))) * e2 * 3.6; }
  float seamS = ln((fract(s / 14.0 + lane * 0.5) - 0.5) * 14.0, 0.05, fs);
  float seamD = max(ln(d - hw*0.3333, 0.04, fd), ln(d + hw*0.3333, 0.04, fd));
  float seam = max(seamS, seamD);
  road *= 1.0 - 0.7*seam; gRough = mix(gRough, 0.75, seam);

  // Broad expansion joints crossing the whole road: a steady beat that rises with speed.
  float joint = ln((fract(s / 24.0) - 0.5) * 24.0, 0.28, fs);
  road = mix(road, road * 0.55 + vec3(0.012), joint * 0.8); gRough = mix(gRough, 0.6, joint * 0.8);

  // Painted markings, slightly worn.
  float wear = 0.62 + 0.38*smoothstep(0.30, 0.52, nB*0.5 + nA*0.5);
  float edge = ln(ad - (hw - 2.35), 0.13, fd);
  float dash = ln(ad - hw*0.3333, 0.10, fd) * smoothstep(-fs, fs, 2.6 - abs(mod(s, 14.0) - 7.0));
  float paint = max(edge, dash * 0.85);
  // Corner chevrons sweep in the direction of the turn on approach and through the bend.
  float turn = clamp(abs(vCrv.x) * 520.0 - 0.75, 0.0, 1.0); float dirn = sign(vCrv.x);
  float outer = -d * dirn - (hw - 7.2);
  float cv = fract((s + abs(outer - 1.6) * -1.25) / 9.0);
  float chev = smoothstep(0.0, fs/9.0+0.01, cv) * smoothstep(0.34 + fs/9.0+0.01, 0.34, cv) * smoothstep(0.0, fd, outer) * smoothstep(0.0, fd, 3.2 - outer) * turn;
  // Kerb: alternating blocks against the wall.
  float kz = smoothstep(-fd, fd, ad - (hw - 1.55));
  float kb = smoothstep(-fs, fs, abs(mod(s + (ad - hw) * 1.2, 12.0) - 6.0) - 3.0);
  vec3 kerb = mix(vec3(0.62,0.60,0.56), vec3(0.62,0.075,0.022), kb);
  // Start line.
  float L = vCrv.y; float ss = s > L * 0.5 ? s - L : s;
  float box = step(abs(ss), 3.0) * step(0.5, fract((floor(d / 1.5) + floor(ss / 1.5)) * 0.5));
  float slotM = 0.0;
  { float q = -ss - 16.0 + 4.6; float i = floor(q / 9.5); float inI = step(0.0, i) * step(i, 7.0); float sideX = mod(i, 2.0) < 0.5 ? -5.2 : 5.2; float lq = q - i * 9.5;
    slotM = inI * max(ln(lq - 0.6, 0.12, fs) * step(abs(d - sideX), 2.7), ln(abs(d - sideX) - 2.7, 0.12, fd) * step(0.6, lq) * step(lq, 3.6)); }
  paint = max(paint, max(slotM, box * step(ad, hw - 1.6)));
  road = mix(road, vec3(0.70,0.69,0.66), paint * wear);
  road = mix(road, vec3(0.95,0.36,0.05), chev * wear * 0.85);
  road = mix(road, kerb * (0.7 + 0.3*nB), kz * wear);
  gRough = mix(gRough, 0.42, max(paint, max(chev, kz)) * wear);
  // Contact shading into the barrier.
  road *= mix(0.55, 1.0, smoothstep(0.0, 1.1, hw - ad));
  diffuseColor.rgb = road;
`;
const ROAD_NORMAL = /* glsl */ `
  { vec3 wT = normalize((viewMatrix * vec4(vTan, 0.0)).xyz); vec3 wR = cross(wT, normal);
    float a1 = texture(uNoise, vec3(d*0.35, s*0.10, 0.11)).a - 0.5, a2 = texture(uNoise, vec3(d*0.31, s*0.12, 0.61)).a - 0.5;
    float fade = 1.0 / (1.0 + fs * 3.0);
    normal = normalize(normal + (wR * a1 + wT * a2) * 0.030 * fade - wR * seamD * 0.02); }
`;
// The walls are long and straight relative to a reflected ray, so they can be reflected analytically.
const ROAD_ENV = /* glsl */ `
  { vec3 Vw = normalize(vWp - cameraPosition); vec3 Nw = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
    vec3 T = normalize(vTan); vec3 R = cross(T, Nw); vec3 r = reflect(Vw, Nw);
    float rd = dot(r, R), rn = max(dot(r, Nw), 0.0), rs = dot(r, T);
    float tw = ((rd > 0.0 ? hw : -hw) - d) / (abs(rd) < 1e-4 ? 1e-4 : rd);
    float hh = rn * tw; float s2 = s + rs * tw; float blur = 0.05 + roughnessFactor * roughnessFactor * tw * 0.55;
    float in0 = 1.0 - smoothstep(1.45 - blur, 1.75 + blur, hh);
    float pulse = 1.0 + 1.5 * smoothstep(0.90, 1.0, fract(s2 / 120.0 - uTime * 0.9));
    vec3 lit = vec3(1.0,0.20,0.05) * strip(hh, 0.92, 0.07, blur) * 5.0 * pulse + vec3(0.36,0.86,1.0) * strip(hh, 0.17, 0.05, blur) * 4.4 * pulse;
    vec3 cowl = mix(vec3(0.10,0.11,0.13), vec3(0.42,0.40,0.38), smoothstep(1.0 - blur, 1.15 + blur, hh));
    gWall = in0; gWallCol = lit + cowl * irradiance * 0.30 * in0;
    radiance *= 1.0 - 0.92 * in0;
    float tn = vTrk.w; float zo = 1.0 - 0.93 * tn; radiance *= zo; irradiance *= 1.0 - 0.86 * tn;
    float tc = 9.5 / max(rn, 0.02); float s3 = s + rs * tc; float d3 = d + rd * tc;
    float bl = 0.6 + roughnessFactor * roughnessFactor * tc * 0.5; float rib = (fract((s3 - 8.0) / 16.0 + 0.5) - 0.5) * 16.0;
    float ceilL = exp(-(rib*rib)/(bl*bl)) * 0.5 / bl * smoothstep(hw + 3.0 + bl, hw - 2.0 - bl, abs(d3));
    gWallCol += vec3(1.0,0.62,0.33) * ceilL * tn * 9.0 * (1.0 - in0);
    float nv = clamp(dot(-Vw, Nw), 0.0, 1.0); float Fr = 0.045 + (max(1.0 - roughnessFactor, 0.045) - 0.045) * pow(1.0 - nv, 5.0);
    gWallCol *= Fr; }
`;
const ROAD_FINAL = /* glsl */ `
  outgoingLight += gWallCol;
  { float tn = vTrk.w; float q = (fract((s - 8.0) / 16.0 + 0.5) - 0.5) * 16.0; float rib = 1.0 / (1.0 + q * q * 0.16);
    outgoingLight += diffuseColor.rgb * tn * (vec3(1.0,0.58,0.28) * (0.08 + 3.6*rib*rib) + vec3(0.10,0.26,0.36));
    outgoingLight += gStud;
    float ex = hw - ad; outgoingLight += diffuseColor.rgb * (vec3(1.0,0.22,0.06) * 1.6 / (1.0 + ex*ex*0.8) + vec3(0.30,0.8,1.0) * 2.2 / (1.0 + ex*ex*3.0)); }
`;

export function roadMaterial() {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0 }), {
    key: 'road', blurMask: 0.75,
    vPars: 'attribute vec4 aTrk; attribute vec2 aCrv; attribute vec3 aTan; varying vec4 vTrk; varying vec2 vCrv; varying vec3 vTan;',
    vMain: 'vTrk = aTrk; vCrv = aCrv; vTan = aTan;',
    fPars: ROAD_PARS, color: ROAD_COLOR, surface: 'roughnessFactor = clamp(gRough, 0.08, 1.0);',
    normal: ROAD_NORMAL, env: ROAD_ENV, final: ROAD_FINAL,
  });
}

/** A strip of track surface between two lateral offsets, lifted slightly. */
function ribbon(track: Track, s0: number, s1: number, dA: (half: number) => number, dB: (half: number) => number, lift: number, step: number, across: number) {
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  const pos: number[] = [], nor: number[] = [], trk: number[] = [], crv: number[] = [], tan: number[] = [], uv: number[] = [], idx: number[] = [];
  const f = makeFrame();
  for (let i = 0; i <= n; i++) {
    const s = s0 + ((s1 - s0) * i) / n;
    track.frame(s, f);
    const k = track.sample(track.kYaw, s + 40);
    const a = dA(f.half), b = dB(f.half), tn = track.tunnelAmount(s);
    for (let j = 0; j <= across; j++) {
      const d = a + ((b - a) * j) / across;
      pos.push(f.px + f.rx * d + f.ux * lift, f.py + f.ry * d + f.uy * lift, f.pz + f.rz * d + f.uz * lift);
      nor.push(f.ux, f.uy, f.uz); tan.push(f.tx, f.ty, f.tz);
      trk.push(d, s, f.half, tn); crv.push(k, track.length); uv.push(j / across, (s - s0) / (s1 - s0));
    }
    if (i < n) for (let j = 0; j < across; j++) {
      const q = i * (across + 1) + j, w = q + across + 1;
      idx.push(q, q + 1, w, q + 1, w + 1, w);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aTrk', new THREE.Float32BufferAttribute(trk, 4));
  g.setAttribute('aCrv', new THREE.Float32BufferAttribute(crv, 2));
  g.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

function overlay(frag: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared }, ...ADDITIVE, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'attribute vec4 aTrk; varying vec2 vUv; varying vec4 vTrk; varying vec3 vWp; void main(){ vUv = uv; vTrk = aTrk; vec4 w = modelMatrix*vec4(position,1.0); vWp = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }',
    fragmentShader: `${GLSL_COMMON} varying vec2 vUv; varying vec4 vTrk; varying vec3 vWp; void main(){ ${frag} }`,
  });
}

export function buildTrack(track: Track, kit: Map<string, Piece>, layer: number): THREE.Group {
  const group = new THREE.Group();
  const road = roadMaterial(), struct = structMaterial(true), light = lightMaterial(true);
  const chunks = Math.round(track.length / CHUNK);
  const len = track.length / chunks;
  const wall = kit.get('wall')!, girder = kit.get('girder')!, tunnel = kit.get('tunnel')!;
  const add = (g: THREE.BufferGeometry, m: THREE.Material, cast: boolean, receive: boolean, reflect: boolean) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = cast; mesh.receiveShadow = receive;
    mesh.matrixAutoUpdate = false;
    if (reflect) mesh.layers.enable(layer);
    group.add(mesh);
    return mesh;
  };
  const wallN = Math.round(len / 8), wallL = len / wallN;
  const girN = Math.round(len / 16), girL = len / girN;
  const stretch = (g: THREE.BufferGeometry, from: number, to: number) => {
    const c = g.clone();
    const p = c.attributes.position.array;
    for (let i = 2; i < p.length; i += 3) p[i] *= to / from;
    return c;
  };
  const W = { s: stretch(wall.struct!, 8, wallL), l: stretch(wall.light!, 8, wallL) };
  const G = { s: stretch(girder.struct!, 16, girL), l: stretch(girder.light!, 16, girL) };
  for (let c = 0; c < chunks; c++) {
    const s0 = c * len;
    add(ribbon(track, s0, s0 + len, (h) => -h - 0.12, (h) => h + 0.12, 0, 2.4, 14), road, false, true, false);
    const bs = new Builder(), bl = new Builder();
    for (const side of [1, -1]) {
      for (let i = 0; i < wallN; i++) {
        const at = s0 + i * wallL;
        bs.bend(W.s, track, at, (x, h) => side * (h + x), side);
        bl.bend(W.l, track, at, (x, h) => side * (h + x), side);
      }
      for (let i = 0; i < girN; i++) {
        const at = s0 + i * girL;
        bs.bend(G.s, track, at, (x, h) => (side * x * (h + 1.6)) / 16, side);
        bl.bend(G.l, track, at, (x, h) => (side * x * (h + 1.6)) / 16, side);
      }
    }
    add(bs.build(), struct, true, true, true);
    add(bl.build(), light, false, false, true);
  }

  const [t0, t1] = track.tunnel;
  const nT = Math.round((t1 - t0) / 16), lT = (t1 - t0) / nT;
  const Ts = stretch(tunnel.struct!, 16, lT), Tl = stretch(tunnel.light!, 16, lT), Tg = tunnel.glass ? stretch(tunnel.glass, 16, lT) : null;
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x86a9b4, roughness: 0.08, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
  patch(glassMat, { key: 'glass-bent' });
  for (let i = 0; i < nT; i += 8) {
    const bs = new Builder(), bl = new Builder(), bg = new Builder();
    for (let k = i; k < Math.min(nT, i + 8); k++) {
      const at = t0 + k * lT;
      const dOf = (x: number, h: number) => x * ((h + 2.4) / 17);
      bs.bend(Ts, track, at, dOf, 1); bl.bend(Tl, track, at, dOf, 1);
      if (Tg) bg.bend(Tg, track, at, dOf, 1);
    }
    add(bs.build(), struct, true, true, true);
    add(bl.build(), light, false, false, false);
    if (Tg) add(bg.build(), glassMat, false, false, false);
  }

  const padMat = overlay(/* glsl */ `
    float x = abs(vUv.x - 0.5) * 2.0; float y = vUv.y * 14.0;
    float ch = fract(y / 3.5 + x * 0.55 - uTime * 2.6);
    float arrow = smoothstep(0.0, 0.06, ch) * smoothstep(0.55, 0.40, ch);
    float fr = max(smoothstep(0.90, 0.96, x), max(smoothstep(0.03,0.01,vUv.y), smoothstep(0.97,0.99,vUv.y)));
    float fadeE = smoothstep(1.0, 0.93, x);
    vec3 c = mix(vec3(1.0,0.36,0.05), vec3(1.0,0.72,0.25), arrow) * (0.35 + arrow * 5.0) * fadeE + vec3(1.0,0.5,0.15) * fr * 4.0;
    gl_FragColor = vec4(c, 1.0);`);
  const stripMat = overlay(/* glsl */ `
    float x = abs(vUv.x - 0.5) * 2.0; float s = vTrk.y;
    float ends = smoothstep(0.0, 0.05, vUv.y) * smoothstep(1.0, 0.95, vUv.y);
    vec2 g = vec2(vUv.x * 7.0, s * 0.5); vec2 q = abs(fract(vec2(g.x, g.y + mod(floor(g.x), 2.0) * 0.5)) - 0.5);
    float cell = smoothstep(0.42, 0.36, max(q.x, q.y));
    float flow = 0.5 + 0.5 * sin(s * 0.10 - uTime * 16.0 + x * 2.0);
    float border = smoothstep(0.90, 0.95, x) * smoothstep(1.0, 0.98, x);
    vec3 c = vec3(0.10, 0.95, 0.72) * (cell * (0.05 + 0.5 * flow * flow) + border * 2.0 + 0.015) * ends;
    gl_FragColor = vec4(c, 1.0);`);
  for (const p of track.pads)
    add(ribbon(track, p.s - p.len / 2, p.s + p.len / 2, () => p.d - p.half, () => p.d + p.half, 0.035, 2, 2), padMat, false, false, false).renderOrder = 10;
  for (const r of track.recharge)
    add(ribbon(track, r.s0, r.s1, () => r.d0, () => r.d1, 0.03, 3, 2), stripMat, false, false, false).renderOrder = 10;
  return group;
}


