import * as THREE from 'three';
import { SUN_DIR } from './glsl.ts';

export type QualityName = 'low' | 'medium' | 'high' | 'ultra';
export interface Quality {
  scale: number; msaa: number; shadow: number; sky: number; skySteps: number; blurTaps: number; rays: boolean; reflect: boolean; density: number;
}
export const QUALITY: Record<QualityName, Quality> = {
  low: { scale: 0.7, msaa: 0, shadow: 1024, sky: 512, skySteps: 36, blurTaps: 0, rays: false, reflect: false, density: 0.45 },
  medium: { scale: 0.85, msaa: 2, shadow: 2048, sky: 512, skySteps: 48, blurTaps: 6, rays: true, reflect: false, density: 0.75 },
  high: { scale: 1, msaa: 4, shadow: 4096, sky: 1024, skySteps: 72, blurTaps: 14, rays: true, reflect: true, density: 1 },
  ultra: { scale: 1.25, msaa: 4, shadow: 4096, sky: 1024, skySteps: 96, blurTaps: 20, rays: true, reflect: true, density: 1.25 },
};

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const BLUR = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform sampler2D tDepth; uniform mat4 uReproj; uniform float uShutter; uniform vec2 uRes;
#ifndef TAPS
#define TAPS 8
#endif
void main(){
  vec4 c = texture2D(tColor, vUv);
  float z = texture2D(tDepth, vUv).r;
  vec4 p = uReproj * vec4(vUv*2.0-1.0, z*2.0-1.0, 1.0);
  vec2 vel = (vUv - (p.xy/p.w*0.5+0.5)) * uShutter;
  float asp = uRes.x/uRes.y; float l = length(vel*vec2(asp,1.0)); vel *= min(1.0, 0.055/max(l,1e-5));
  if(c.a < 0.5 || l*uRes.y < 0.75){ gl_FragColor = c; return; }
  float j = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056,0.00583715)))) - 0.5;
  vec4 acc = vec4(c.rgb, 1.0);
  for(int i=0;i<TAPS;i++){
    float t = (float(i)+0.5+j)/float(TAPS) - 0.5;
    vec4 q = texture2D(tColor, vUv + vel*t); float w = q.a; acc += vec4(q.rgb*w, w);
  }
  gl_FragColor = vec4(acc.rgb/acc.a, c.a);
}`;

const DOWN = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform vec2 uTexel; uniform float uFirst;
vec3 s(vec2 o){ return min(texture2D(tColor, vUv + o*uTexel).rgb, vec3(60.0)); }
float kw(vec3 c){ return 1.0/(1.0+max(c.r,max(c.g,c.b))*uFirst); }
void main(){
  vec3 a=s(vec2(-2,2)),b=s(vec2(0,2)),c=s(vec2(2,2)),d=s(vec2(-2,0)),e=s(vec2(0)),f=s(vec2(2,0)),g=s(vec2(-2,-2)),h=s(vec2(0,-2)),i=s(vec2(2,-2));
  vec3 j=s(vec2(-1,1)),k=s(vec2(1,1)),l=s(vec2(-1,-1)),m=s(vec2(1,-1));
  vec3 q0=(j+k+l+m)*0.25,q1=(a+b+d+e)*0.25,q2=(b+c+e+f)*0.25,q3=(d+e+g+h)*0.25,q4=(e+f+h+i)*0.25;
  float w0=0.5*kw(q0),w1=0.125*kw(q1),w2=0.125*kw(q2),w3=0.125*kw(q3),w4=0.125*kw(q4);
  gl_FragColor = vec4((q0*w0+q1*w1+q2*w2+q3*w3+q4*w4)/(w0+w1+w2+w3+w4), 1.0);
}`;
const UP = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform sampler2D tBase; uniform vec2 uTexel; uniform float uMix;
void main(){ vec3 c = vec3(0.0); 
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ float w = (2.0-abs(float(x)))*(2.0-abs(float(y)))/16.0; c += texture2D(tColor, vUv+vec2(x,y)*uTexel).rgb*w; }
  gl_FragColor = vec4(mix(texture2D(tBase, vUv).rgb, c, uMix), 1.0); }`;
const RAYS = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform sampler2D tDepth; uniform vec2 uSun; uniform float uOn;
void main(){ vec2 d = (uSun - vUv)*0.9/28.0; vec2 p = vUv + d*fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056,0.00583715)))); vec3 a = vec3(0.0); float w = 1.0;
  for(int i=0;i<28;i++){ vec2 q = clamp(p,0.001,0.999); float sky = step(0.99999, texture2D(tDepth,q).r); vec3 c = min(texture2D(tColor,q).rgb, vec3(9.0)); a += c*sky*w*smoothstep(0.75,0.0,length((q-uSun)*vec2(1.6,1.0))); w *= 0.955; p += d; }
  gl_FragColor = vec4(a/28.0*uOn, 1.0); }`;
const COMPOSITE = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform sampler2D tBloom; uniform sampler2D tRays; uniform float uExposure; uniform float uBoost; uniform float uTime; uniform vec2 uRes; uniform float uHurt; uniform float uFade; uniform float uSat;
vec3 gt(vec3 x){ const float P=1.0,a=1.08,m=0.24,l=0.42,c=1.30,b=0.0; float l0=((P-m)*l)/a; float S0=m+l0,S1=m+a*l0; float C2=(a*P)/(P-S1); float CP=-C2/P;
  vec3 w0=1.0-smoothstep(0.0,m,x), w2=step(m+l0,x), w1=1.0-w0-w2; vec3 T=m*pow(x/m,vec3(c))+b, S=P-(P-S1)*exp(CP*(x-S0)), L=m+a*(x-m); return T*w0+L*w1+S*w2; }
void main(){
  vec2 q = vUv-0.5; float r2 = dot(q,q);
  float ca = (0.0008 + 0.0026*uBoost)*r2*2.0;
  vec3 c = vec3(texture2D(tColor, vUv - q*ca).r, texture2D(tColor, vUv).g, texture2D(tColor, vUv + q*ca).b);
  vec3 bl = texture2D(tBloom, vUv).rgb;
  c = mix(c, bl, 0.075 + 0.03*uBoost) + max(bl - 1.6, 0.0)*0.05;
  c += texture2D(tRays, vUv).rgb*vec3(1.0,0.78,0.55)*0.26;
  c *= uExposure;
  float lum = dot(c, vec3(0.2126,0.7152,0.0722));
  c = max(mix(vec3(lum), c, uSat), 0.0);
  // Cool the shadows, warm the lights.
  c *= mix(vec3(0.93,1.0,1.10), vec3(1.035,1.0,0.955), smoothstep(0.02,0.7,lum));
  // Bleed very bright colour toward white so lights look hot, not painted.
  float pk = max(c.r,max(c.g,c.b)); c = mix(c, vec3(pk), smoothstep(1.2, 9.0, pk)*0.55);
  c = gt(c);
  float vig = 1.0 - r2*(0.55 + 0.45*uBoost); c *= vig;
  c = mix(c, c*vec3(1.0,0.30,0.22)+vec3(0.10,0.0,0.0), uHurt*smoothstep(0.10,0.5,r2));
  c = mix(12.92*c, 1.055*pow(max(c,1e-5), vec3(1.0/2.4))-0.055, step(0.0031308, c));
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime)*61.7, vec2(12.9898,78.233)))*43758.5453); c += (n-0.5)*0.012;
  c *= uFade;
  gl_FragColor = vec4(c, dot(c, vec3(0.299,0.587,0.114)));
}`;
const FXAA = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor; uniform vec2 uTexel;
void main(){
  vec4 M = texture2D(tColor, vUv); float l = M.a;
  float n = texture2D(tColor, vUv+vec2(0,uTexel.y)).a, s = texture2D(tColor, vUv-vec2(0,uTexel.y)).a, e = texture2D(tColor, vUv+vec2(uTexel.x,0)).a, w = texture2D(tColor, vUv-vec2(uTexel.x,0)).a;
  float mx = max(l,max(max(n,s),max(e,w))), mn = min(l,min(min(n,s),min(e,w))); float rg = mx-mn;
  if(rg < max(0.045, mx*0.11)){ gl_FragColor = vec4(M.rgb,1.0); return; }
  float nw = texture2D(tColor, vUv+vec2(-uTexel.x,uTexel.y)).a, ne = texture2D(tColor, vUv+uTexel).a, sw = texture2D(tColor, vUv-uTexel).a, se = texture2D(tColor, vUv+vec2(uTexel.x,-uTexel.y)).a;
  vec2 dir = vec2(-((nw+ne)-(sw+se)), ((nw+sw)-(ne+se)));
  float red = max((nw+ne+sw+se)*0.03125, 0.0078); float rc = 1.0/(min(abs(dir.x),abs(dir.y))+red);
  dir = clamp(dir*rc, -8.0, 8.0)*uTexel;
  vec3 a = 0.5*(texture2D(tColor, vUv+dir*(1.0/3.0-0.5)).rgb + texture2D(tColor, vUv+dir*(2.0/3.0-0.5)).rgb);
  vec3 b = a*0.5 + 0.25*(texture2D(tColor, vUv-dir*0.5).rgb + texture2D(tColor, vUv+dir*0.5).rgb);
  float lb = dot(b, vec3(0.299,0.587,0.114)); gl_FragColor = vec4((lb<mn||lb>mx)?a:b, 1.0); }`;

export interface PostParams { boost: number; hurt: number; fade: number; blur: number; dt: number; time: number }

export class Post {
  readonly hdr: THREE.WebGLRenderTarget;
  private readonly blurRT: THREE.WebGLRenderTarget;
  private readonly ldr: THREE.WebGLRenderTarget;
  private readonly rayRT: THREE.WebGLRenderTarget;
  private readonly down: THREE.WebGLRenderTarget[] = [];
  private readonly up: THREE.WebGLRenderTarget[] = [];
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly m: Record<string, THREE.ShaderMaterial>;
  private readonly prevVP = new THREE.Matrix4();
  private readonly vp = new THREE.Matrix4();
  private readonly inv = new THREE.Matrix4();
  private readonly sun = new THREE.Vector3();
  private hasPrev = false;
  exposure = 0.92;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly q: Quality;

  constructor(renderer: THREE.WebGLRenderer, q: Quality) {
    this.renderer = renderer;
    this.q = q;
    const half = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    this.hdr = new THREE.WebGLRenderTarget(4, 4, { ...half, depthBuffer: true, samples: q.msaa });
    this.hdr.depthTexture = new THREE.DepthTexture(4, 4, THREE.FloatType);
    this.blurRT = new THREE.WebGLRenderTarget(4, 4, half);
    this.rayRT = new THREE.WebGLRenderTarget(4, 4, half);
    this.ldr = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    for (let i = 0; i < 6; i++) { this.down.push(new THREE.WebGLRenderTarget(4, 4, half)); if (i < 5) this.up.push(new THREE.WebGLRenderTarget(4, 4, half)); }
    const mk = (frag: string, uniforms: Record<string, unknown>, defines = {}) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: frag, depthTest: false, depthWrite: false, defines,
      uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, v]) => [k, { value: v }])),
    });
    const v2 = () => new THREE.Vector2();
    this.m = {
      blur: mk(BLUR, { tColor: null, tDepth: null, uReproj: new THREE.Matrix4(), uShutter: 1, uRes: v2() }, { TAPS: Math.max(1, q.blurTaps) }),
      down: mk(DOWN, { tColor: null, uTexel: v2(), uFirst: 0 }),
      up: mk(UP, { tColor: null, tBase: null, uTexel: v2(), uMix: 0.6 }),
      rays: mk(RAYS, { tColor: null, tDepth: null, uSun: v2(), uOn: 0 }),
      comp: mk(COMPOSITE, { tColor: null, tBloom: null, tRays: null, uExposure: 1, uBoost: 0, uTime: 0, uRes: v2(), uHurt: 0, uFade: 1, uSat: 1.12 }),
      fxaa: mk(FXAA, { tColor: null, uTexel: v2() }),
    };
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.m.comp);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setSize(w: number, h: number) {
    this.hdr.setSize(w, h); this.blurRT.setSize(w, h); this.ldr.setSize(w, h);
    this.rayRT.setSize(Math.max(2, w >> 2), Math.max(2, h >> 2));
    this.down.forEach((t, i) => t.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
    this.up.forEach((t, i) => t.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
  }

  /** Forget the previous camera so a cut does not smear. */
  cut() { this.hasPrev = false; }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.cam);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, p: PostParams) {
    const r = this.renderer, u = (k: string) => this.m[k].uniforms;
    r.setRenderTarget(this.hdr);
    r.render(scene, camera);
    let src: THREE.Texture = this.hdr.texture;
    this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (this.q.blurTaps > 0 && p.blur > 0 && this.hasPrev && p.dt > 0) {
      this.inv.copy(this.vp).invert();
      u('blur').uReproj.value.multiplyMatrices(this.prevVP, this.inv);
      // Exposure time is fixed, so blur length does not depend on the display's refresh rate.
      u('blur').uShutter.value = Math.min(4, (p.blur * (1 / 105)) / p.dt);
      u('blur').tColor.value = src; u('blur').tDepth.value = this.hdr.depthTexture;
      u('blur').uRes.value.set(this.hdr.width, this.hdr.height);
      this.pass(this.m.blur, this.blurRT);
      src = this.blurRT.texture;
    }
    this.prevVP.copy(this.vp);
    this.hasPrev = true;

    let from: THREE.Texture = src, fw = this.hdr.width, fh = this.hdr.height;
    for (let i = 0; i < this.down.length; i++) {
      u('down').tColor.value = from; u('down').uTexel.value.set(1 / fw, 1 / fh); u('down').uFirst.value = i === 0 ? 1 : 0;
      this.pass(this.m.down, this.down[i]);
      from = this.down[i].texture; fw = this.down[i].width; fh = this.down[i].height;
    }
    for (let i = this.up.length - 1; i >= 0; i--) {
      u('up').tColor.value = from; u('up').tBase.value = this.down[i].texture; u('up').uTexel.value.set(1 / fw, 1 / fh); u('up').uMix.value = 0.64;
      this.pass(this.m.up, this.up[i]);
      from = this.up[i].texture; fw = this.up[i].width; fh = this.up[i].height;
    }

    this.sun.copy(SUN_DIR).multiplyScalar(1000).add(camera.position).project(camera);
    const facing = SUN_DIR.dot(camera.getWorldDirection(new THREE.Vector3()));
    const on = this.q.rays ? THREE.MathUtils.smoothstep(facing, 0.1, 0.6) : 0;
    u('rays').uOn.value = on;
    if (on > 0) {
      u('rays').tColor.value = this.down[1].texture; u('rays').tDepth.value = this.hdr.depthTexture;
      u('rays').uSun.value.set(this.sun.x * 0.5 + 0.5, this.sun.y * 0.5 + 0.5);
      this.pass(this.m.rays, this.rayRT);
    } else { r.setRenderTarget(this.rayRT); r.clear(); }

    const c = u('comp');
    c.tColor.value = src; c.tBloom.value = this.up[0].texture; c.tRays.value = this.rayRT.texture;
    c.uExposure.value = this.exposure * (1 - 0.34 * THREE.MathUtils.smoothstep(facing, 0.45, 0.98)); c.uBoost.value = p.boost; c.uTime.value = p.time % 10; c.uHurt.value = p.hurt; c.uFade.value = p.fade;
    this.pass(this.m.comp, this.ldr);
    u('fxaa').tColor.value = this.ldr.texture; u('fxaa').uTexel.value.set(1 / this.ldr.width, 1 / this.ldr.height);
    this.pass(this.m.fxaa, null);
  }

  dispose() {
    for (const t of [this.hdr, this.blurRT, this.ldr, this.rayRT, ...this.down, ...this.up]) t.dispose();
    for (const m of Object.values(this.m)) m.dispose();
  }
}


