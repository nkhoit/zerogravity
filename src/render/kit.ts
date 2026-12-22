import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { HUES } from './materials.ts';

export type Group = 'struct' | 'light' | 'facade' | 'screen' | 'rock' | 'foliage' | 'glass';
const CLASS: Record<string, [Group, number]> = {
  White: ['struct', 0], Graphite: ['struct', 1], Metal: ['struct', 2], Concrete: ['struct', 3],
  LightWarm: ['light', 0], LightCool: ['light', 1], LightAccent: ['light', 2],
  Crowd: ['struct', 4], Facade: ['facade', 0], Screen: ['screen', 0], Rock: ['rock', 0], Foliage: ['foliage', 0], GlassClear: ['glass', 0],
};
const LIGHT_HUES = [HUES.warm, HUES.cool, HUES.accent];

export type Piece = Partial<Record<Group, THREE.BufferGeometry>>;

/** Regroups each kit piece into at most one geometry per shader, with one common vertex layout. */
export function readKit(gltf: GLTF): Map<string, Piece> {
  const kit = new Map<string, Piece>();
  gltf.scene.updateMatrixWorld(true);
  for (const root of gltf.scene.children) {
    const parts = new Map<Group, THREE.BufferGeometry[]>();
    const inv = root.matrixWorld.clone().invert();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const cls = CLASS[(mesh.material as THREE.Material).name];
      if (!cls) return;
      const src = mesh.geometry;
      const n = src.attributes.position.count;
      const g = new THREE.BufferGeometry();
      const rel = inv.clone().multiply(mesh.matrixWorld);
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = new Float32Array(n * 3), mat = new Float32Array(n);
      const v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(rel);
      const sp = src.attributes.position, sn = src.attributes.normal, su = src.attributes.uv, sc = src.attributes.color;
      const hue = LIGHT_HUES[cls[1]];
      for (let i = 0; i < n; i++) {
        v.fromBufferAttribute(sp, i).applyMatrix4(rel).toArray(pos, i * 3);
        v.fromBufferAttribute(sn, i).applyMatrix3(nm).normalize().toArray(nor, i * 3);
        if (su) { uv[i * 2] = su.getX(i); uv[i * 2 + 1] = 1 - su.getY(i); }
        const ao = sc ? sc.getX(i) : 1;
        if (cls[0] === 'light') { col[i * 3] = hue.r; col[i * 3 + 1] = hue.g; col[i * 3 + 2] = hue.b; }
        else if (cls[1] === 4) { col[i * 3] = ao; col[i * 3 + 1] = sc.getY(i); col[i * 3 + 2] = sc.getZ(i); }
        else col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = ao;
        mat[i] = cls[1];
      }
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aMat', new THREE.BufferAttribute(mat, 1));
      g.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index!.array), 1));
      const list = parts.get(cls[0]) ?? [];
      list.push(g);
      parts.set(cls[0], list);
    });
    const piece: Piece = {};
    for (const [k, list] of parts) piece[k] = merge(list);
    kit.set(root.name, piece);
  }
  return kit;
}

export function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (list.length === 1) return list[0];
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(list[0].attributes)) {
    const size = list[0].attributes[name].itemSize;
    const total = list.reduce((t, g) => t + g.attributes[name].count, 0);
    const arr = new Float32Array(total * size);
    let o = 0;
    for (const g of list) { arr.set(g.attributes[name].array as Float32Array, o); o += g.attributes[name].count * size; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  const idx = new Uint32Array(list.reduce((t, g) => t + g.index!.count, 0));
  let o = 0, base = 0;
  for (const g of list) {
    const a = g.index!.array;
    for (let i = 0; i < a.length; i++) idx[o++] = a[i] + base;
    base += g.attributes.position.count;
  }
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

