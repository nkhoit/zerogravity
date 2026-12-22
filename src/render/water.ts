import * as THREE from 'three';
import { GLSL_COMMON, shared, SUN_COLOR } from './glsl.ts';
import { makeRng } from '../sim/math.ts';

/** Tileable ocean normals from a sum of wind-aligned waves. RG slope, B height. */
function waveTexture(size: number): THREE.DataTexture {
  const rng = makeRng(99);
  const waves = Array.from({ length: 46 }, (_, i) => {
    const k = 1 + Math.pow(i / 46, 1.6) * 30;
    const a = 0.6 + (rng() - 0.5) * 2.2;
    const kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k) || 1;
    return { kx, ky, ph: rng() * 6.283, amp: 1 / Math.pow(Math.hypot(kx, ky), 1.25) };
  });
  const data = new Uint8Array(size * size * 4);
  const C = new Float32Array(size), S = new Float32Array(size);
  for (let i = 0; i < size; i++) { C[i] = Math.cos((i / size) * 2 * Math.PI); S[i] = Math.sin((i / size) * 2 * Math.PI); }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sx = 0, sy = 0, h = 0;
    for (const w of waves) {
      const idx = (((w.kx * x + w.ky * y) % size) + size) % size;
      const c = C[idx] * Math.cos(w.ph) - S[idx] * Math.sin(w.ph);
      const s = S[idx] * Math.cos(w.ph) + C[idx] * Math.sin(w.ph);
      h += w.amp * s; sx += w.amp * w.kx * c; sy += w.amp * w.ky * c;
    }
    const o = (y * size + x) * 4;
    data[o] = THREE.MathUtils.clamp(128 + sx * 11, 0, 255);
    data[o + 1] = THREE.MathUtils.clamp(128 + sy * 11, 0, 255);
    data[o + 2] = THREE.MathUtils.clamp(128 + h * 60, 0, 255);
    data[o + 3] = 255;
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

export class Water {
  readonly mesh: THREE.Mesh;
  readonly reflection: THREE.WebGLRenderTarget | null;
  private readonly mirror = new THREE.PerspectiveCamera();
  private readonly uniforms;

  constructor(reflect: boolean) {
    this.reflection = reflect ? new THREE.WebGLRenderTarget(960, 540, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }) : null;
    this.uniforms = {
      ...shared,
      uWaves: { value: waveTexture(256) },
      uSun: { value: SUN_COLOR },
      uMirror: { value: this.reflection?.texture ?? null },
      uMirrorOn: { value: reflect ? 1 : 0 },
      uMirrorMat: { value: new THREE.Matrix4() },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: 'varying vec3 vWp; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWp = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `${GLSL_COMMON}
        varying vec3 vWp; uniform sampler2D uWaves; uniform sampler2D uMirror; uniform float uMirrorOn; uniform mat4 uMirrorMat; uniform vec3 uSun;
        vec2 slope(vec2 p, float s, vec2 v){ return texture2D(uWaves, p/s + v*uTime).rg*2.0-1.0; }
        void main(){
          vec3 V = cameraPosition - vWp; float d = length(V); V /= d;
          vec2 p = vWp.xz;
          vec2 sl = slope(p, 620.0, vec2(0.004,0.006))*0.35 + slope(p.yx, 173.0, vec2(-0.011,0.014))*0.42
                  + slope(p, 47.0, vec2(0.03,-0.022))*0.5 + slope(p.yx, 13.0, vec2(0.08,0.06))*0.42*exp(-d/900.0);
          float gust = texture(uNoise, vec3(p*0.00045, uTime*0.004)).r;
          sl *= mix(0.55, 1.35, smoothstep(0.35,0.62,gust));
          vec3 N = normalize(vec3(-sl.x*0.17, 1.0, -sl.y*0.17));
          float nv = max(dot(N,V), 0.02);
          float F = 0.02 + 0.98*pow(1.0-nv, 5.0);
          F = min(F, 0.92);
          vec3 R = reflect(-V, N); R.y = abs(R.y)+0.01;
          float rough = clamp(0.12 + d/9000.0, 0.0, 0.5);
          vec3 refl = textureLod(uSky, normalize(R), 1.0 + rough*7.0).rgb;
          if(uMirrorOn > 0.5){
            vec4 q = uMirrorMat * vec4(vWp, 1.0); vec2 uv = q.xy/q.w*0.5+0.5;
            uv += N.xz*vec2(0.10,0.32)*clamp(260.0/d, 0.25, 1.0);
            vec4 m = textureLod(uMirror, clamp(uv, 0.002, 0.998), clamp(1.0 + d/900.0, 1.0, 3.5));
            refl = mix(refl, m.rgb, m.a);
          }
          float up = max(dot(N, uSunDir),0.0);
          vec3 deep = mix(vec3(0.004,0.030,0.042), vec3(0.010,0.075,0.080), smoothstep(-0.6,0.8,sl.x+sl.y))*(0.6+up*2.4);
          vec3 H = normalize(V+uSunDir); float nh = max(dot(N,H),0.0);
          float a = mix(0.0035,0.02,clamp(d/3000.0,0.0,1.0)); float dn = nh*nh*(a-1.0)+1.0;
          float spec = a/(3.1416*dn*dn);
          vec3 col = mix(deep, refl, F) + uSun*min(spec*0.055, 26.0)*mix(0.12,1.0,F)*step(0.0,uSunDir.y);
          col = zgHaze(col, vWp);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const g = new THREE.CircleGeometry(24000, 64);
    g.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.renderOrder = 900;
  }

  /** Planar reflection of the skyline and rocks at reduced resolution. */
  renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, layer: number) {
    if (!this.reflection) return;
    const m = this.mirror;
    m.copy(cam, false);
    m.matrixAutoUpdate = false;
    m.matrixWorldAutoUpdate = false;
    const flip = new THREE.Matrix4().makeScale(1, -1, 1);
    // Mirror the world instead of the winding: flip about y=0, then flip the image vertically.
    m.matrixWorld.multiplyMatrices(flip, cam.matrixWorld).multiply(flip);
    m.matrixWorldInverse.copy(m.matrixWorld).invert();
    m.projectionMatrix.copy(cam.projectionMatrix);
    // Oblique near plane at the waterline keeps submerged geometry out.
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(m.matrixWorldInverse);
    const cp = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pe = m.projectionMatrix.elements;
    const q = new THREE.Vector4((Math.sign(cp.x) + pe[8]) / pe[0], (Math.sign(cp.y) + pe[9]) / pe[5], -1, (1 + pe[10]) / pe[14]);
    cp.multiplyScalar(2 / cp.dot(q));
    pe[2] = cp.x; pe[6] = cp.y; pe[10] = cp.z + 1; pe[14] = cp.w;
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert();
    this.uniforms.uMirrorMat.value.multiplyMatrices(m.projectionMatrix, m.matrixWorldInverse);
    m.layers.set(layer);
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    const a = renderer.getClearAlpha();
    renderer.setClearAlpha(0);
    renderer.setRenderTarget(this.reflection);
    renderer.clear();
    renderer.render(scene, m);
    renderer.setRenderTarget(null);
    renderer.setClearAlpha(a);
    renderer.shadowMap.autoUpdate = auto;
  }

  setSize(w: number, h: number) { this.reflection?.setSize(Math.max(2, w), Math.max(2, h)); }

  update(cam: THREE.Vector3) {
    this.mesh.position.set(cam.x, 0, cam.z);
  }
}


