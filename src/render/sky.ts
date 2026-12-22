import * as THREE from 'three';
import { SUN_DIR, shared } from './glsl.ts';

const BAKE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler3D;
uniform int uFace; uniform float uSize; uniform sampler3D uNoise; uniform vec3 uSunDir; uniform float uSteps;
out vec4 o;
const float RE = 6360.0, RA = 6430.0;
const vec3 BR = vec3(5.8e-3, 13.5e-3, 33.1e-3);
const float BM = 7.0e-3;
const vec3 BO = vec3(0.65e-3, 1.88e-3, 0.085e-3);
float hit(vec3 ro, vec3 rd, float r){ float b = dot(ro, rd); float c = dot(ro, ro) - r*r; float h = b*b - c; return h < 0.0 ? -1.0 : -b + sqrt(h); }
vec3 dens(float h){ return vec3(exp(-h/8.0), exp(-h/1.3), max(0.0, 1.0 - abs(h-25.0)/15.0)); }
vec3 sunT(vec3 p){
  float t = hit(p, uSunDir, RA); float dt = t/12.0; vec3 od = vec3(0.0);
  for(int i=0;i<12;i++){ vec3 q = p + uSunDir*(float(i)+0.5)*dt; od += dens(max(length(q)-RE, 0.0))*dt; }
  return exp(-(BR*od.x*1.55 + BM*1.1*od.y*1.2 + BO*od.z));
}
vec3 atmosphere(vec3 rd){
  vec3 ro = vec3(0.0, RE+0.15, 0.0);
  float t = hit(ro, rd, RA); float mu = dot(rd, uSunDir);
  float pr = 0.0597*(1.0+mu*mu); float g = 0.78;
  float pm = 0.1194*((1.0-g*g)*(1.0+mu*mu))/((2.0+g*g)*pow(1.0+g*g-2.0*g*mu,1.5));
  vec3 od = vec3(0.0), sumR = vec3(0.0), sumM = vec3(0.0); float prev = 0.0;
  for(int i=0;i<32;i++){
    float f = (float(i)+1.0)/32.0; float tt = t*f*f; float dt = tt - prev; vec3 p = ro + rd*(prev+dt*0.5); prev = tt;
    vec3 d = dens(max(length(p)-RE,0.0)); od += d*dt;
    vec3 T = exp(-(BR*od.x + BM*1.1*od.y + BO*od.z)) * sunT(p);
    sumR += T*d.x*dt; sumM += T*d.y*dt;
  }
  vec3 single = 21.0*(sumR*BR*pr + sumM*BM*pm);
  // Cheap stand-in for multiple scattering: lifts the zenith and keeps shadows blue.
  vec3 multi = vec3(0.045,0.085,0.17)*(0.55+0.45*rd.y);
  return single + multi;
}
float cloudDensity(vec3 p, float h, bool fine){
  vec2 w = p.xz;
  float cov = texture(uNoise, vec3(w*0.011, 0.31)).r*0.62 + texture(uNoise, vec3(w*0.031+0.4, 0.7)).r*0.38;
  float profile = smoothstep(0.0,0.10,h)*smoothstep(1.0,0.35,h);
  float n = texture(uNoise, p*vec3(0.075,0.11,0.075)).g*0.66 + texture(uNoise, p*vec3(0.17,0.2,0.17)+0.3).g*0.34;
  float base = n*profile + (cov-0.5)*2.1 - 0.47 - h*0.10;
  if(base <= 0.0) return 0.0;
  if(fine){
    float e = texture(uNoise, p*0.52).b*0.62 + texture(uNoise, p*1.35).b*0.38;
    base -= (1.0-e)*0.21*(1.0-smoothstep(0.0,0.5,base)*0.6);
  }
  return max(base,0.0)*2.4;
}
vec3 faceDir(vec2 st){
  if(uFace==0) return vec3(1.0,-st.y,-st.x);
  if(uFace==1) return vec3(-1.0,-st.y,st.x);
  if(uFace==2) return vec3(st.x,1.0,st.y);
  if(uFace==3) return vec3(st.x,-1.0,-st.y);
  if(uFace==4) return vec3(st.x,-st.y,1.0);
  return vec3(-st.x,-st.y,-1.0);
}
void main(){
  vec3 rd = normalize(faceDir(gl_FragCoord.xy/uSize*2.0-1.0));
  vec3 dir = rd; bool below = rd.y < 0.0;
  if(below) dir.y = -dir.y;
  dir = normalize(vec3(dir.x, max(dir.y, 0.004), dir.z));
  vec3 sky = atmosphere(dir);
  { float lowSky = exp(-dir.y*6.0); float anti = 0.5 - 0.5*dot(normalize(dir.xz), normalize(uSunDir.xz));
    sky *= mix(vec3(1.0), mix(vec3(1.06,0.95,0.92), vec3(1.16,0.90,1.02), anti), lowSky); }
  vec3 ro = vec3(0.0, RE+0.15, 0.0);
  float mu = dot(dir, uSunDir);
  // High thin cirrus.
  { float t = hit(ro, dir, RE+8.5); vec3 p = ro + dir*t; vec2 q = p.xz*vec2(0.012,0.028);
    float c = texture(uNoise, vec3(q, 0.12)).r*0.6 + texture(uNoise, vec3(q*2.7+0.2,0.5)).r*0.28 + texture(uNoise, vec3(q*7.0,0.9)).a*0.12;
    c = smoothstep(0.50,0.78,c)*exp(-t/110.0);
    vec3 lit = sunT(ro+vec3(0.0,8.0,0.0));
    sky = mix(sky, lit*vec3(2.6,2.3,2.2)*(0.32+0.9*pow(max(mu,0.0),6.0)) + sky*0.5, c*0.62); }
  // Cumulus band.
  float b0 = RE+1.5, b1 = RE+4.1;
  float t0 = hit(ro, dir, b0), t1 = hit(ro, dir, b1); t1 = min(t1, t0+46.0);
  float steps = uSteps; float dt = (t1-t0)/steps;
  float j = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(0.06711056,0.00583715))));
  vec3 acc = vec3(0.0); float T = 1.0; float tAvg = 0.0, wAvg = 0.0;
  vec3 sun = sunT(ro+vec3(0.0,2.5,0.0))*21.0;
  float g1 = 0.72, g2 = -0.18;
  float ph = 0.0796*mix((1.0-g2*g2)/pow(1.0+g2*g2-2.0*g2*mu,1.5), (1.0-g1*g1)/pow(1.0+g1*g1-2.0*g1*mu,1.5), 0.52);
  vec3 ambTop = vec3(0.40,0.50,0.72)*0.95, ambBot = vec3(0.62,0.44,0.44)*0.52;
  for(float i=0.0;i<steps;i++){
    float t = t0 + (i+j)*dt; vec3 p = ro + dir*t; float h = (length(p)-b0)/(b1-b0);
    vec3 q = vec3(p.x, p.y-RE, p.z);
    float d = cloudDensity(q, h, true);
    if(d > 0.003){
      float od = 0.0, st = 0.10, lt = 0.0;
      for(int k=0;k<6;k++){ lt += st; vec3 lp = q + uSunDir*lt; float lh = (lp.y - 1.5)/(2.6); if(lh<1.0) od += cloudDensity(lp, clamp(lh,0.0,1.0), k<3)*st; st *= 1.75; }
      float beer = exp(-od*2.4)*0.80 + exp(-od*0.55)*0.20;
      float powder = 1.0 - exp(-d*3.6);
      vec3 L = sun*ph*beer*mix(0.6,1.0,powder)*2.3 + mix(ambBot, ambTop, clamp(h*1.2,0.0,1.0));
      float a = 1.0-exp(-d*dt*7.5);
      acc += T*a*L; tAvg += T*a*t; wAvg += T*a; T *= 1.0-a;
      if(T<0.01) break;
    }
  }
  if(wAvg>0.0){
    float far = 1.0-exp(-pow(tAvg/wAvg/30.0,1.3));
    vec3 c = acc/wAvg; c = mix(c, sky*1.02, far); sky = mix(sky, c, wAvg);
  }
  if(below){
    // Seen in reflections and used for ambient light: open sea under haze.
    float f = pow(1.0-min(-rd.y,1.0), 4.0);
    sky = mix(vec3(0.016,0.055,0.075)+sky*0.05, sky*0.75, f);
  }
  o = vec4(max(sky,0.0), 1.0);
}`;

export class Sky {
  readonly target: THREE.WebGLCubeRenderTarget;
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  private readonly size: number;

  constructor(size: number, steps: number) {
    this.size = size;
    this.target = new THREE.WebGLCubeRenderTarget(size, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    });
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
      uniforms: { uFace: { value: 0 }, uSize: { value: size }, uNoise: shared.uNoise, uSunDir: { value: SUN_DIR }, uSteps: { value: steps } },
      vertexShader: 'in vec3 position; void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: BAKE_FRAG,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    shared.uSky.value = this.target.texture as THREE.CubeTexture;

    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessEqualDepth,
        uniforms: { uSky: shared.uSky, uSunDir: shared.uSunDir },
        vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }',
        fragmentShader: `uniform samplerCube uSky; uniform vec3 uSunDir; varying vec3 vD;
          void main(){ vec3 d = normalize(vD); vec3 dd = d; dd.y = max(dd.y, 0.002);
            vec3 c = textureLod(uSky, dd, 0.0).rgb; float m = dot(d, uSunDir);
            float disc = smoothstep(0.99982, 0.99990, m);
            c += vec3(1.0,0.72,0.42) * (disc*60.0 + pow(max(m,0.0), 1800.0)*2.0 + pow(max(m,0.0), 90.0)*0.12);
            gl_FragColor = vec4(c, 1.0); }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
  }

  /** Bakes in tiles, yielding between them, so weak GPUs stay responsive. */
  async bake(renderer: THREE.WebGLRenderer, onProgress: (f: number) => void) {
    const tiles = this.size >= 1024 ? 4 : 2;
    const step = this.size / tiles;
    const total = 6 * tiles * tiles;
    let n = 0;
    this.target.scissorTest = true;
    const mips = this.target.texture.generateMipmaps;
    this.target.texture.generateMipmaps = false;
    renderer.autoClear = false;
    for (let face = 0; face < 6; face++) {
      this.mat.uniforms.uFace.value = face;
      for (let y = 0; y < tiles; y++) for (let x = 0; x < tiles; x++) {
        n++;
        if (n === total) this.target.texture.generateMipmaps = mips;
        this.target.scissor.set(x * step, y * step, step, step);
        renderer.setRenderTarget(this.target, face);
        renderer.render(this.scene, this.cam);
        if (n % (tiles * 2) === 0) {
          onProgress(n / total);
          renderer.getContext().flush();
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }
    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    this.target.scissorTest = false;
  }
}


