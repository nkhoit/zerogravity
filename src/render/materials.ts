import * as THREE from 'three';
import { patch } from './glsl.ts';

export const HUES = {
  warm: new THREE.Color(1.0, 0.66, 0.34),
  cool: new THREE.Color(0.36, 0.86, 1.0),
  accent: new THREE.Color(1.0, 0.2, 0.05),
};

/** Per-vertex class carried in aMat: 0 white ceramic, 1 graphite, 2 brushed metal, 3 concrete. */
const STRUCT_COLOR = /* glsl */ `
  float mW = 1.0 - step(0.5, vMat), mG = step(0.5, vMat) * (1.0 - step(1.5, vMat)), mM = step(1.5, vMat) * (1.0 - step(2.5, vMat)), mC = step(2.5, vMat) * (1.0 - step(3.5, vMat)), mP = step(3.5, vMat);
  vec3 sb = mW * vec3(0.80,0.785,0.75) + mG * vec3(0.035,0.039,0.047) + mM * vec3(0.52,0.53,0.55) + mC * vec3(0.40,0.385,0.36);
  float sn = texture(uNoise, vWp * 0.021).r, sn2 = texture(uNoise, vWp * vec3(0.23, 0.05, 0.23)).a;
  sb *= 0.86 + 0.22 * sn + 0.06 * sn2;
  diffuseColor.rgb *= mix(sb, vec3(0.85), mP);
`;
const STRUCT_SURF = /* glsl */ `
  roughnessFactor = mW * (0.34 + 0.22 * sn2) + mG * 0.46 + mM * 0.3 + (mC + mP) * 0.85;
  metalnessFactor = mG * 0.35 + mM * 1.0;
`;

export function structMaterial(bent: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, envMapIntensity: 1 });
  return patch(m, {
    key: bent ? 'struct-bent' : 'struct',
    // The road reflects its own barriers analytically; this value tells screen-space reflections to leave them alone.
    blurMask: bent ? 0.65 : undefined,
    vPars: `attribute float aMat; varying float vMat; ${bent ? 'attribute vec4 aTrk; varying vec4 vTrk;' : ''}`,
    vMain: `vMat = aMat; ${bent ? 'vTrk = aTrk;' : ''}`,
    fPars: `varying float vMat; ${bent ? 'varying vec4 vTrk;' : ''}`,
    color: STRUCT_COLOR,
    surface: STRUCT_SURF,
    env: bent ? 'float zo = 1.0 - 0.86 * vTrk.w; radiance *= zo; irradiance *= zo;' : undefined,
    final: bent ? `{ float q = (fract((vTrk.y - 8.0) / 16.0 + 0.5) - 0.5) * 16.0; float r = 1.0 / (1.0 + q * q * 0.42);
      outgoingLight *= 1.0 - 0.35 * vTrk.w;
      outgoingLight += diffuseColor.rgb * vTrk.w * (vec3(1.0,0.56,0.26) * (0.02 + 2.1 * r) + vec3(0.055,0.125,0.165)) * vColor.r; }` : undefined,
  });
}

/** Emissive strips. The hue is baked in the vertex colour; track strips carry a running pulse. */
export function lightMaterial(bent: boolean): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true });
  return patch(m, {
    key: bent ? 'light-bent' : 'light',
    blurMask: bent ? 0.65 : undefined,
    vPars: bent ? 'attribute vec4 aTrk; varying vec4 vTrk;' : '',
    vMain: bent ? 'vTrk = aTrk;' : '',
    fPars: bent ? 'varying vec4 vTrk;' : '',
    final: bent
      ? `float pulse = smoothstep(0.90, 1.0, fract(vTrk.y / 120.0 - uTime * 0.9)); outgoingLight *= 3.4 + 5.0 * pulse;`
      : 'outgoingLight *= 3.6;',
  });
}

export function facadeMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.1, metalness: 0.0 });
  return patch(m, {
    key: 'facade',
    vPars: 'varying vec2 vF;', vMain: 'vF = uv;',
    fPars: /* glsl */ `varying vec2 vF; vec2 gCell; float gGlass; float gLit;`,
    color: /* glsl */ `
      vec2 cs = vec2(2.4, 4.0); vec2 g = vF / cs; gCell = floor(g); vec2 gf = fract(g);
      vec2 fw = fwidth(g); float far = smoothstep(0.35, 1.1, max(fw.x, fw.y));
      vec2 e = smoothstep(vec2(0.0), fw * 1.2 + 0.001, gf - vec2(0.045, 0.0)) * smoothstep(vec2(0.0), fw * 1.2 + 0.001, vec2(0.955, 0.80) - gf);
      gGlass = mix(e.x * e.y, 0.72, far);
      vec2 bid = floor(vWp.xz / 260.0);
      float h = zgHash(gCell + bid * 17.0), h2 = zgHash(gCell.yy * 0.37 + bid * 3.1);
      gLit = mix(step(0.94 - h2 * 0.10, h), 0.05, far) * gGlass * smoothstep(1500.0, 300.0, distance(vWp, cameraPosition));
      vec3 glassCol = mix(vec3(0.018,0.034,0.050), vec3(0.045,0.080,0.105), h * 0.5);
      diffuseColor.rgb *= mix(vec3(0.30,0.30,0.30), glassCol, gGlass);`,
    surface: 'roughnessFactor = mix(0.42, 0.07 + 0.10 * far, gGlass); metalnessFactor = 0.0;',
    normal: /* glsl */ `
      { vec3 t = normalize(cross(vec3(0.0,1.0,0.0), normal) + 1e-4); vec2 r = vec2(zgHash(gCell + 3.7), zgHash(gCell + 9.1)) - 0.5;
        normal = normalize(normal + (t * r.x + cross(normal, t) * r.y) * 0.045 * gGlass * (1.0 - far)); }`,
    emissive: 'totalEmissiveRadiance += vec3(1.0,0.62,0.30) * gLit * (0.35 + 0.9 * zgHash(gCell * 1.7 + 0.3));',
    // Coated architectural glass reflects far more than a bare dielectric.
    env: 'material.specularColor = mix(vec3(0.04), vec3(0.34,0.43,0.52), gGlass); radiance *= 1.0;',
  });
}

export function rockMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
  return patch(m, {
    key: 'rock',
    color: /* glsl */ `
      vec3 wn = normalize(cross(dFdx(vWp), dFdy(vWp)));
      float n1 = texture(uNoise, vWp * vec3(0.012,0.004,0.012)).r, n2 = texture(uNoise, vWp * vec3(0.07,0.018,0.07)).g, n3 = texture(uNoise, vWp * 0.31).g;
      float strata = texture(uNoise, vec3(vWp.x*0.002, vWp.y*0.034 + n1*0.5, vWp.z*0.002)).r;
      vec3 rk = mix(vec3(0.36,0.315,0.265), vec3(0.60,0.545,0.47), smoothstep(0.35,0.65,n1));
      rk = mix(rk, vec3(0.22,0.195,0.18), smoothstep(0.52,0.30,n2)*0.75);
      rk = mix(rk, vec3(0.68,0.50,0.36), smoothstep(0.56,0.70,strata)*0.42);
      rk *= 0.72 + 0.55*n3;
      rk = mix(rk, vec3(0.10,0.145,0.05), smoothstep(0.55,0.75,n1*0.55+n2*0.35+max(wn.y,0.0)*0.45)*0.65);
      rk = mix(vec3(0.075,0.07,0.06), rk, smoothstep(1.0, 9.0, vWp.y + n2*7.0));
      diffuseColor.rgb *= rk;`,
    surface: 'roughnessFactor = mix(0.35, 0.94, smoothstep(1.0, 9.0, vWp.y));',
    normal: /* glsl */ `
      { vec3 dx = dFdx(vWp), dy = dFdy(vWp); float h = texture(uNoise, vWp*vec3(0.11,0.05,0.11)).g*1.7 + texture(uNoise, vWp*0.37).g*0.55;
        vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition); float hx = dFdx(h), hy = dFdy(h);
        vec3 r1 = cross(sy, normal), r2 = cross(normal, sx); float det = dot(sx, r1);
        vec3 gr = sign(det)*(hx*r1 + hy*r2); normal = normalize(abs(det)*normal - gr*1.5); }`,
  });
}

export function foliageMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 });
  return patch(m, {
    key: 'foliage',
    fPars: 'float gLeaf;',
    color: /* glsl */ `
      float l1 = texture(uNoise, vWp*0.05).r, l2 = texture(uNoise, vWp*0.33).g; gLeaf = texture(uNoise, vWp*1.1).g;
      vec3 lf = mix(vec3(0.055,0.105,0.022), vec3(0.17,0.215,0.045), smoothstep(0.35,0.65,l1));
      lf = mix(lf, vec3(0.27,0.22,0.055), smoothstep(0.56,0.72,l1*0.6+l2*0.4)*0.5);
      lf *= 0.34 + 0.95*l2*(0.5+gLeaf);
      diffuseColor.rgb *= lf;`,
    normal: /* glsl */ `
      { vec3 j = vec3(texture(uNoise, vWp*0.41).a, texture(uNoise, vWp*0.43+0.3).a, texture(uNoise, vWp*0.39+0.6).a) - 0.5; normal = normalize(normal + j*1.5); }`,
    // Sun shining through leaves when looking toward it.
    final: 'outgoingLight += diffuseColor.rgb * vec3(1.0,0.85,0.35) * pow(max(dot(normalize(vWp - cameraPosition), uSunDir), 0.0), 4.0) * 1.2;',
  });
}

export function glassMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x9fc4cc, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.SrcAlphaFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor;
  return patch(m, { key: 'glass' });
}

/** Additive blending that leaves the motion blur mask in alpha untouched. */
export const ADDITIVE = {
  transparent: true, depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
} as const;

const BRANDS: [string, string, string, string][] = [
  ['CORVANE', 'propulsion', '#f2efe8', '#d8381e'],
  ['HALDEN WORKS', 'built to be pushed', '#0e2a33', '#f4b23c'],
  ['PALE MERIDIAN', 'see further', '#10131a', '#dfe8ee'],
  ['OSMIUM', 'densest thing alive', '#e2491f', '#fff3e2'],
  ['KITEWRIGHT', 'airframes since 2071', '#f4d9a8', '#23262d'],
  ['TIDAL UNION', 'power from below', '#073b46', '#7fe3df'],
  ['SALTGLASS', 'optics', '#dfe9e6', '#0d5c63'],
  ['ZEROGRAVITY', 'round 4  halcyon reach', '#14161c', '#ff5a2b'],
];

/** Atlas of original sponsor boards: 2 columns by 4 rows. */
export function makeAdAtlas(): THREE.CanvasTexture {
  const W = 1024, H = 384;
  const c = document.createElement('canvas');
  c.width = W * 2; c.height = H * 4;
  const g = c.getContext('2d')!;
  BRANDS.forEach(([name, line, bg, fg], i) => {
    const x = (i % 2) * W, y = Math.floor(i / 2) * H;
    g.save(); g.beginPath(); g.rect(x, y, W, H); g.clip(); g.translate(x, y);
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.globalAlpha = 0.13; g.fillStyle = fg;
    if (i % 4 === 0) for (let k = -4; k < 14; k++) { g.beginPath(); g.moveTo(k * 90, 0); g.lineTo(k * 90 + 42, 0); g.lineTo(k * 90 - 150, H); g.lineTo(k * 90 - 192, H); g.fill(); }
    else if (i % 4 === 1) for (let k = 0; k < 9; k++) { g.beginPath(); g.arc(W - 130, H / 2, 40 + k * 44, 0, 7); g.lineWidth = 12; g.strokeStyle = fg; g.stroke(); }
    else if (i % 4 === 2) for (let k = 0; k < 24; k++) g.fillRect(0, k * 17, W * (0.25 + 0.7 * Math.abs(Math.sin(k * 1.3))), 7);
    else for (let k = 0; k < 60; k++) g.fillRect((k * 173) % W, (k * 97) % H, 46, 46);
    g.globalAlpha = 1;
    g.textBaseline = 'middle';
    let size = 190;
    do { size -= 6; g.font = `italic 800 ${size}px "Barlow Condensed", sans-serif`; } while (g.measureText(name).width > W - 130);
    g.fillText(name, 60, H * 0.44);
    g.font = '500 50px "Barlow Condensed", sans-serif';
    g.fillText(line.toUpperCase(), 66, H * 0.78);
    g.fillRect(66, H * 0.9, 150, 8);
    g.restore();
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function screenBasic(atlas: THREE.Texture): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  return patch(m, {
    key: 'screen',
    uniforms: { tAds: { value: atlas } },
    // Flat: an interpolated seed differs in its last bits per pixel, and the hash turns that into noise.
    vPars: 'varying vec2 vF; flat varying float vSeed;',
    vMain: /* glsl */ `vF = uv; { vec4 o = vec4(0.0,0.0,0.0,1.0);
      #ifdef USE_BATCHING
        o = batchingMatrix * o;
      #endif
      vSeed = floor(o.x*0.13) + floor(o.z*0.17); }`,
    fPars: 'uniform sampler2D tAds; varying vec2 vF; flat varying float vSeed;',
    final: /* glsl */ `
      float slot = uTime * 0.16 + zgHash1(vSeed) * 8.0; float id = mod(floor(slot) + floor(zgHash1(vSeed + 2.0) * 8.0), 8.0);
      float tr = smoothstep(0.93, 1.0, fract(slot)); float nx = mod(id + 1.0, 8.0);
      float pick = step(vF.x, tr); float k = mix(id, nx, pick);
      vec2 a = (vec2(mod(k, 2.0), 3.0 - floor(k / 2.0)) + clamp(vF, 0.004, 0.996)) / vec2(2.0, 4.0);
      vec3 ad = texture2D(tAds, a).rgb;
      float bar = smoothstep(0.03, 0.0, abs(vF.x - tr)) * step(0.001, tr);
      vec2 px = fract(vF * vec2(240.0, 90.0)); float fwp = fwidth(vF.x) * 240.0;
      float led = mix(smoothstep(0.0,0.3,px.x)*smoothstep(0.0,0.3,px.y), 0.8, smoothstep(0.2, 0.7, fwp));
      outgoingLight = ad * (0.75 + 0.5 * led) * 1.7 + vec3(1.0,0.5,0.25) * bar * 3.0;`,
  });
}


