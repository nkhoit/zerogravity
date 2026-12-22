import * as THREE from 'three';
import { makeRng } from '../sim/math.ts';

/** Golden hour: low sun in the west-south-west. */
const AZ = (248 * Math.PI) / 180, EL = (15 * Math.PI) / 180;
export const SUN_DIR = new THREE.Vector3(Math.sin(AZ) * Math.cos(EL), Math.sin(EL), -Math.cos(AZ) * Math.cos(EL));
export const SUN_COLOR = new THREE.Color(1.0, 0.7, 0.43);

/** Uniforms shared by every material in the world. */
export const shared = {
  uSky: { value: null as THREE.CubeTexture | null },
  uNoise: { value: null as THREE.Data3DTexture | null },
  uTime: { value: 0 },
  uSunDir: { value: SUN_DIR },
};

export const GLSL_COMMON = /* glsl */ `
#ifndef ZG_COMMON
#define ZG_COMMON
uniform samplerCube uSky;
uniform highp sampler3D uNoise;
uniform float uTime;
uniform vec3 uSunDir;
float zgHash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float zgHash1(float p){ return fract(sin(p * 12.9898) * 43758.5453); }
vec3 zgHaze(vec3 col, vec3 wp){
  vec3 v = wp - cameraPosition; float d = length(v); v /= max(d, 1e-3);
  float k = 1.0 / 330.0;
  float vy = v.y * k;
  float col0 = exp(-max(cameraPosition.y, 0.0) * k);
  float path = abs(vy) > 1e-5 ? (1.0 - exp(-clamp(d * vy, -20.0, 20.0))) / vy : d;
  // Clear air close by, then distance stacks up so far towers step back behind near ones.
  float far = max(d - 500.0, 0.0);
  float od = 0.00026 * col0 * path + 0.00016 * far / (1.0 + far * 0.00012);
  float T = exp(-od);
  vec3 dir = normalize(vec3(v.x, max(v.y * 0.5, 0.035), v.z));
  vec3 haze = textureLod(uSky, dir, 5.0).rgb;
  float s = max(dot(v, uSunDir), 0.0);
  haze = mix(haze * vec3(0.88, 0.96, 1.08), haze, smoothstep(-0.2, 0.7, dot(v, uSunDir)));
  haze += vec3(1.0, 0.52, 0.24) * (pow(s, 10.0) * 0.07 + pow(s, 60.0) * 0.22);
  return col * T + haze * (1.0 - T);
}
#endif
`;

export interface Hooks {
  key: string;
  uniforms?: Record<string, THREE.IUniform>;
  vPars?: string;
  vMain?: string;
  fPars?: string;
  /** After base colour. */
  color?: string;
  /** After roughness/metalness are read. */
  surface?: string;
  normal?: string;
  emissive?: string;
  /** After image based light is gathered; radiance / irradiance can be scaled. */
  env?: string;
  /** Just before output; outgoingLight is final. */
  final?: string;
  /** Written to alpha for the post chain: 0 for ships (no camera blur), 0.75 for road (reflections), 1 otherwise. */
  blurMask?: number;
}

export function patch<T extends THREE.Material>(mat: T, h: Hooks): T {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared, h.uniforms ?? {});
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWp;\n${h.vPars ?? ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 zw = vec4(transformed, 1.0);
        #ifdef USE_BATCHING
          zw = batchingMatrix * zw;
        #endif
        #ifdef USE_INSTANCING
          zw = instanceMatrix * zw;
        #endif
        vWp = (modelMatrix * zw).xyz; }
        ${h.vMain ?? ''}`);
    let f = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWp;\n${GLSL_COMMON}\n${h.fPars ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${h.color ?? ''}`)
      .replace('#include <opaque_fragment>', `${h.final ?? ''}\noutgoingLight = zgHaze(outgoingLight, vWp);\n#include <opaque_fragment>
        ${h.blurMask !== undefined ? `gl_FragColor.a = ${h.blurMask.toFixed(2)};` : ''}`);
    if (h.surface) f = f.replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${h.surface}`);
    if (h.normal) f = f.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${h.normal}`);
    if (h.emissive) f = f.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${h.emissive}`);
    if (h.env) f = f.replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>\n${h.env}`);
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => 'zg-' + h.key;
  return mat;
}

/** 64^3 tileable noise: R perlin-like fbm, G cellular fbm, B fine cellular, A fine value noise. */
export function makeNoise3D(): THREE.Data3DTexture {
  const N = 64;
  const data = new Uint8Array(N * N * N * 4);
  const rng = makeRng(1234);
  const lattice = (f: number) => Float32Array.from({ length: f * f * f }, () => rng());
  const points = (f: number) => Float32Array.from({ length: f * f * f * 3 }, () => rng());
  const V = [4, 8, 16, 32].map((f) => ({ f, g: lattice(f) }));
  const W = [4, 8, 16].map((f) => ({ f, g: points(f) }));
  const value = (v: { f: number; g: Float32Array }, x: number, y: number, z: number) => {
    const { f, g } = v;
    const X = x * f, Y = y * f, Z = z * f;
    const xi = Math.floor(X), yi = Math.floor(Y), zi = Math.floor(Z);
    const s = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
    const u = s(X - xi), vv = s(Y - yi), w = s(Z - zi);
    const at = (a: number, b: number, c: number) => g[(((c % f) * f + (b % f)) * f) + (a % f)];
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(
      l(l(at(xi, yi, zi), at(xi + 1, yi, zi), u), l(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), u), vv),
      l(l(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), u), l(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), u), vv), w);
  };
  const cell = (c: { f: number; g: Float32Array }, x: number, y: number, z: number) => {
    const { f, g } = c;
    const X = x * f, Y = y * f, Z = z * f;
    const xi = Math.floor(X), yi = Math.floor(Y), zi = Math.floor(Z);
    let best = 9;
    for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const a = xi + i, b = yi + j, d = zi + k;
      const id = ((((d + f) % f) * f + ((b + f) % f)) * f + ((a + f) % f)) * 3;
      const dx = a + g[id] - X, dy = b + g[id + 1] - Y, dz = d + g[id + 2] - Z;
      const q = dx * dx + dy * dy + dz * dz;
      if (q < best) best = q;
    }
    return 1 - Math.min(1, Math.sqrt(best));
  };
  let o = 0;
  for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = i / N, y = j / N, z = k / N;
    const v = value(V[0], x, y, z) * 0.53 + value(V[1], x, y, z) * 0.27 + value(V[2], x, y, z) * 0.13 + value(V[3], x, y, z) * 0.07;
    const c0 = cell(W[0], x, y, z), c1 = cell(W[1], x, y, z), c2 = cell(W[2], x, y, z);
    data[o++] = v * 255;
    data[o++] = (c0 * 0.6 + c1 * 0.27 + c2 * 0.13) * 255;
    data[o++] = (c1 * 0.65 + c2 * 0.35) * 255;
    data[o++] = value(V[3], x, y, z) * 255;
  }
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.unpackAlignment = 4;
  t.needsUpdate = true;
  return t;
}

