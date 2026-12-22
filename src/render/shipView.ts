import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KMH, WRECK_TIME } from '../sim/ship.ts';
import type { Pose, Ship } from '../sim/ship.ts';
import { makeFrame } from '../sim/track.ts';
import type { Track } from '../sim/track.ts';
import type { Hull } from '../sim/world.ts';
import { patch } from './glsl.ts';

export interface Livery { paint: string; paint2: string; accent: string; number: string; glow: string; mark: string }
export const LIVERIES: Livery[] = [
  { paint: '#eeebe4', paint2: '#cf2a12', accent: '#ff9a1f', number: '08', glow: '#58c8ff', mark: '#16181d' },
  { paint: '#14161b', paint2: '#b8862f', accent: '#f1c86a', number: '01', glow: '#ffb45a', mark: '#d9b36a' },
  { paint: '#e59a12', paint2: '#0d2a35', accent: '#f6f0e0', number: '27', glow: '#6fe0ff', mark: '#0d2a35' },
  { paint: '#c4d2de', paint2: '#142142', accent: '#ff6d4a', number: '14', glow: '#8fa8ff', mark: '#142142' },
  { paint: '#7c0b19', paint2: '#e2d8c4', accent: '#ffb000', number: '66', glow: '#ff7a52', mark: '#e2d8c4' },
  { paint: '#1746b0', paint2: '#ead6aa', accent: '#ff5a36', number: '32', glow: '#7ad0ff', mark: '#ead6aa' },
  { paint: '#0a767d', paint2: '#e9efec', accent: '#ffd23e', number: '05', glow: '#6dffd8', mark: '#e9efec' },
  { paint: '#184534', paint2: '#a5dcc0', accent: '#ff8a5c', number: '49', glow: '#a8ff9e', mark: '#c9f0da' },
];

/** Top-down livery sheet, 5 m by 8 m: number, stripes, panel lines and stencils on transparent. `size` scales its resolution. */
export function liveryTexture(l: Livery, name: string, size = 1): THREE.CanvasTexture {
  const W = 1280, H = 2048, k = W / 5;
  const c = document.createElement('canvas');
  c.width = W * size; c.height = H * size;
  const g = c.getContext('2d')!;
  g.scale(size, size);
  g.translate(W / 2, H / 2);
  g.strokeStyle = 'rgba(8,9,12,0.55)'; g.lineWidth = 2.2;
  for (const y of [-2.6, -1.75, -0.7, 0.35, 1.25, 2.1]) { g.beginPath(); g.moveTo(-W / 2, y * k); g.lineTo(-0.55 * k, y * k + 26); g.lineTo(0.55 * k, y * k + 26); g.lineTo(W / 2, y * k); g.stroke(); }
  for (const x of [-1.62, -0.98, 0.98, 1.62]) { g.beginPath(); g.moveTo(x * k, -H / 2); g.lineTo(x * k, H / 2); g.stroke(); }
  g.fillStyle = l.accent;
  for (const s of [-1, 1]) { g.save(); g.translate(s * 1.3 * k, 0.6 * k); g.fillRect(-70, -8, 140, 9); g.fillRect(-70, 8, 140, 3); g.restore(); }
  g.fillStyle = l.mark;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = 'italic 800 210px "Barlow Condensed", sans-serif';
  for (const s of [-1, 1]) g.fillText(l.number, s * 1.3 * k, 1.02 * k);
  g.font = 'italic 800 118px "Barlow Condensed", sans-serif';
  g.fillText(l.number, 0, -1.95 * k);
  g.font = '700 34px "Barlow Condensed", sans-serif';
  for (const s of [-1, 1]) { g.save(); g.translate(s * 1.3 * k, 0.28 * k); g.fillText(name.toUpperCase(), 0, 0); g.restore(); }
  g.font = '600 17px "Barlow Condensed", sans-serif';
  g.globalAlpha = 0.8;
  for (const [x, y, t] of [[-1.75, -0.5, 'NO STEP'], [1.75, -0.5, 'NO STEP'], [-0.8, 1.9, 'INTAKE'], [0.8, 1.9, 'INTAKE'], [0, -0.9, 'RESCUE'], [0, 1.6, 'FIELD COIL HOT']] as [number, number, string][]) g.fillText(t, x * k, y * k);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export interface Nozzle { x: number; y: number; z: number; r: number }

export class ShipView {
  readonly group = new THREE.Group();
  readonly nozzles: Nozzle[] = [];
  readonly tips: THREE.Vector3[] = [];
  /** Exhaust height over width, matching the shape of the nozzle exits. */
  readonly squash: number;
  readonly glow: THREE.Color;
  readonly world = new THREE.Matrix4();
  private readonly tunnel = { value: 0 };
  private readonly trackS = { value: 0 };
  private readonly heat = { value: 0 };
  private readonly f = makeFrame();
  private readonly mx = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(gltf: GLTF, hull: Hull, livery: Livery, tex: THREE.Texture) {
    this.glow = new THREE.Color(livery.glow);
    this.squash = hull === 'ironwake' ? 0.66 : hull === 'solstice' ? 0.63 : 1;
    const root = gltf.scene.getObjectByName(hull)!;

    const uni = { tLiv: { value: tex }, uTun: this.tunnel, uS: this.trackS, uHeat: this.heat };
    const lit = {
      env: 'radiance *= 1.0 - 0.8 * uTun; irradiance *= 1.0 - 0.75 * uTun;',
      final: `{ float r = 0.5 + 0.5 * cos((uS + 2.0 - 8.0) * 6.2832 / 16.0); vec3 up = normalize((vec4(normal,0.0)*viewMatrix).xyz);
        outgoingLight += diffuseColor.rgb * uTun * (0.35 + 0.65*max(up.y,0.0)) * (vec3(1.0,0.62,0.33) * (0.12 + 3.6*pow(r,5.0)) + vec3(0.12,0.3,0.4));
        // Soft fill from the camera side keeps the livery readable against the sun.
        float nvw = max(dot(normal, normalize(vViewPosition)), 0.0);
        outgoingLight += diffuseColor.rgb * vec3(0.11,0.12,0.14) * nvw * vColor.r;
        outgoingLight += vec3(0.42,0.56,0.80) * pow(1.0 - nvw, 4.0) * 0.42 * vColor.r * (1.0 - 0.8 * uTun); }`,
      fPars: 'uniform sampler2D tLiv; uniform float uTun; uniform float uS; uniform float uHeat; varying vec2 vLuv;',
      vPars: 'varying vec2 vLuv;', vMain: 'vLuv = vec2(uv.x, 1.0 - uv.y);',
    };
    const decal = `{ vec4 lv = texture2D(tLiv, vLuv); vec3 gn = normalize(cross(dFdx(vWp), dFdy(vWp)));
      diffuseColor.rgb = mix(diffuseColor.rgb, lv.rgb * vColor.rgb, lv.a * smoothstep(0.55, 0.8, abs(dot(normalize((vec4(vNormal,0.0)*viewMatrix).xyz), uShipUp)))); }`;
    const shipUp = { value: new THREE.Vector3(0, 1, 0) };
    this.up = shipUp.value;
    const paint = (key: string, color: string, dec: boolean) => patch(new THREE.MeshPhysicalMaterial({
      color, vertexColors: true, metalness: 0.12, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5,
    }), {
      key: 'ship-' + key, blurMask: 0, uniforms: { ...uni, uShipUp: shipUp }, ...lit,
      fPars: lit.fPars + 'uniform vec3 uShipUp;', color: dec ? decal : '',
      surface: 'float fl = texture(uNoise, vec3(vLuv * vec2(9.0, 14.0), 0.4)).a; roughnessFactor += (fl - 0.5) * 0.12;',
      env: lit.env + ' clearcoatRadiance *= 1.0 - 0.8 * uTun;',
    });
    const std = (key: string, p: THREE.MeshStandardMaterialParameters, extra: { emissive?: string; color?: string } = {}) =>
      patch(new THREE.MeshStandardMaterial({ vertexColors: true, ...p }), { key: 'ship-' + key, blurMask: 0, uniforms: uni, ...lit, ...extra });
    const mats: Record<string, THREE.Material> = {
      Paint: paint('paint', livery.paint, true),
      Paint2: paint('paint2', livery.paint2, false),
      Accent: paint('accent', livery.accent, false),
      Carbon: std('carbon', { color: 0x1b1d22, roughness: 0.42, metalness: 0.25 }, {
        color: `{ vec2 w = vLuv * vec2(5.0, 8.0) * 26.0; vec2 q = fract(w); float t = mod(floor(w.x) + floor(w.y), 2.0); float fd = smoothstep(0.9, 0.25, fwidth(w.x));
          diffuseColor.rgb *= 1.0 + fd * (t * 0.5 - 0.25) * (0.6 + 0.8 * abs(q.x - 0.5)); }` }),
      Metal: std('metal', { color: 0x9b9ea4, roughness: 0.27, metalness: 1.0 }, {
        // Heat tint toward the exhaust end: straw, then blue.
        color: `{ float h = smoothstep(0.30, 0.02, 1.0 - vLuv.y > 0.5 ? vLuv.y : 1.0); vec3 tint = mix(vec3(0.80,0.79,0.77), mix(vec3(0.62,0.50,0.34), vec3(0.24,0.27,0.38), smoothstep(0.3,0.9,h)), smoothstep(0.0,0.4,h)); diffuseColor.rgb *= tint; }`,
        emissive: 'totalEmissiveRadiance += vec3(1.0,0.17,0.02) * max(uHeat - 0.35, 0.0) * smoothstep(0.075, 0.045, vLuv.y) * 0.9;' }),
      Glass: std('glass', { color: 0x07090d, roughness: 0.04, metalness: 0.65 }),
      Glow: patch(new THREE.MeshBasicMaterial({ color: this.glow.clone().multiplyScalar(3.2) }), { key: 'ship-glow', blurMask: 0 }),
      Nozzle: patch(new THREE.MeshBasicMaterial({ color: this.glow.clone().lerp(new THREE.Color(1, 1, 1), 0.35) }), {
        key: 'ship-nozzle', blurMask: 0, uniforms: uni, fPars: 'uniform float uHeat;', final: 'outgoingLight *= 2.2 + 9.0 * uHeat;' }),
    };

    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        const m = new THREE.Mesh(mesh.geometry, mats[(mesh.material as THREE.Material).name] ?? mats.Carbon);
        m.castShadow = true; m.receiveShadow = true;
        m.matrixAutoUpdate = false;
        this.group.add(m);
      } else if (o.name.includes('_nozzle_')) {
        this.nozzles.push({ x: o.position.x, y: o.position.y, z: o.position.z, r: (o.userData.radius as number) ?? 0.35 });
      } else if (o.name.includes('_tip_')) this.tips.push(o.position.clone());
    });
    this.group.matrixAutoUpdate = false;
  }
  private readonly up: THREE.Vector3;

  update(ship: Ship, pose: Pose, track: Track) {
    const f = track.frame(pose.dist, this.f);
    const hide = ship.wreckT > 0 && ship.wreckT < WRECK_TIME - 0.45;
    this.group.visible = !hide && !(ship.invulnT > 0 && Math.floor(ship.invulnT * 14) % 2 === 0);
    // Hard compression or a deep bank would push the hull through the road, so the model rides up instead.
    const roll = Math.max(-0.5, Math.min(0.5, pose.roll));
    const need = 0.14 + 0.42 * Math.cos(roll) + 2.0 * Math.abs(Math.sin(roll)) + 3.0 * Math.abs(Math.sin(pose.pitch));
    const gap = need - pose.h, h = pose.h + 0.5 * (gap + Math.sqrt(gap * gap + 0.02));
    this.mx.set(
      f.rx, f.ux, -f.tx, f.px + f.rx * pose.d + f.ux * h,
      f.ry, f.uy, -f.ty, f.py + f.ry * pose.d + f.uy * h,
      f.rz, f.uz, -f.tz, f.pz + f.rz * pose.d + f.uz * h,
      0, 0, 0, 1);
    this.e.set(pose.pitch, -pose.psi * 1.15, roll);
    this.local.makeRotationFromEuler(this.e);
    this.world.multiplyMatrices(this.mx, this.local);
    this.world.multiply(LIFT);
    this.group.matrix.copy(this.world);
    this.group.matrixWorldNeedsUpdate = true;
    this.up.set(this.world.elements[4], this.world.elements[5], this.world.elements[6]);
    this.tunnel.value = track.tunnelAmount(pose.dist);
    this.trackS.value = pose.dist;
    this.heat.value = 0.25 * Math.min(1, (ship.u * KMH) / 1100) + ship.boostLevel;
  }
}
/** The model's belly is at y=0; ride height is measured to its centre. */
const LIFT = new THREE.Matrix4().makeTranslation(0, -0.42, 0);

