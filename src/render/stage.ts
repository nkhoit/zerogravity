import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MOBILE } from '../device.ts';
import type { Pose } from '../sim/ship.ts';
import type { Track } from '../sim/track.ts';
import { RIVALS } from '../sim/world.ts';
import type { Hull, World } from '../sim/world.ts';
import { ChaseRig, Director } from './camera.ts';
import { Plumes, Sparks, Streaks, Trails, Underglow } from './fx.ts';
import { makeNoise3D, shared, SUN_COLOR, SUN_DIR } from './glsl.ts';
import { readKit } from './kit.ts';
import { Post, QUALITY } from './post.ts';
import type { Quality, QualityName } from './post.ts';
import { Scenery } from './scenery.ts';
import { LIVERIES, liveryTexture, ShipView } from './shipView.ts';
import { Sky } from './sky.ts';
import { buildTrack } from './trackMesh.ts';
import { Water } from './water.ts';

const REFLECT_LAYER = 2;
const SHADOW_HALF = 170;

export type CameraMode = 'chase' | 'live' | 'grid' | 'showroom';
export interface FrameOptions { mode: CameraMode; t: number; blur: number; hurt: number; fade: number; showroomShift: number;
  /** Slides the picture sideways, as a fraction of its width, to leave room for a menu. */
  offset: number;
  /** Live shots stay on the player instead of roaming the field. */
  focus: boolean;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 30000);
  readonly rig = new ChaseRig();
  readonly director = new Director();
  readonly gpu: string;
  readonly quality: Quality;
  readonly qualityName: QualityName;
  views: ShipView[] = [];
  poses: Pose[] = [];
  /** Extra resolution factor driven by the adaptive scaler. */
  adaptive = 1;
  time = 0;
  /** Exhaust burst on the player's ship when boost lights, 0..1. */
  flash = 0;
  readonly sparks = new Sparks();
  private readonly plumes = new Plumes();
  private readonly glow = new Underglow();
  private readonly streaks = new Streaks();
  private trails: Trails | null = null;
  private readonly sun = new THREE.DirectionalLight(SUN_COLOR, 7.6);
  private readonly sky: Sky;
  private readonly water: Water;
  readonly post: Post;
  private scenery!: Scenery;
  private ships!: GLTF;
  private readonly track: Track;
  private readonly throttle: number[] = [];
  private readonly cache = new Map<string, ShipView>();
  private readonly liveries: THREE.Texture[] = [];
  private frameNo = 0;
  private aspect = 16 / 9;
  private lastMode: CameraMode | null = null;
  private readonly right = new THREE.Vector3();
  private readonly upv = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  private constructor(canvas: HTMLCanvasElement, qualityName: QualityName, track: Track) {
    this.track = track;
    this.quality = QUALITY[qualityName];
    this.qualityName = qualityName;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false, stencil: false, depth: false }));
    r.toneMapping = THREE.NoToneMapping;
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = false;
    this.gpu = gpuName(r.getContext() as WebGL2RenderingContext);
    shared.uNoise.value = makeNoise3D();
    this.sky = new Sky(this.quality.sky, this.quality.skySteps);
    this.water = new Water(this.quality.reflect);
    this.post = new Post(r, this.quality);
  }

  static async create(canvas: HTMLCanvasElement, quality: QualityName, track: Track, progress: (f: number, label: string) => void): Promise<Stage> {
    const st = new Stage(canvas, quality, track);
    const loader = new GLTFLoader();
    if (MOBILE) loader.setMeshoptDecoder((await import('three/addons/libs/meshopt_decoder.module.js')).MeshoptDecoder);
    const phone = MOBILE ? '_phone' : '', files = [`ships${phone}`, `world${st.quality.lowKit ? '_low' : ''}${phone}`];
    const got = files.map(() => 0), size = files.map(() => 0), mb = (n: number[]) => (n[0] + n[1]) / 1e6;
    const report = () => {
      // Sizes arrive with the first bytes of each file, unless a proxy leaves them out.
      const known = size[0] > 0 && size[1] > 0;
      progress(0.05 + (known ? 0.35 * Math.min(1, mb(got) / mb(size)) : 0), !MOBILE || mb(got) === 0 ? 'Loading machines' : `Loading machines, ${mb(got).toFixed(1)}${known ? ` of ${Math.max(mb(size), mb(got)).toFixed(1)}` : ''} MB`);
    };
    report();
    const [ships, world] = await Promise.all(files.map((f, i) => loader.loadAsync(`./models/${f}.glb`, (e) => { got[i] = e.loaded; size[i] = e.total; report(); })));
    st.ships = ships;
    LIVERIES.forEach((l, i) => st.liveries.push(liveryTexture(l, i === 0 ? 'Zerogravity' : RIVALS[i - 1].team, MOBILE ? 0.5 : 1)));
    await st.sky.bake(st.renderer, (f) => progress(0.4 + f * 0.25, 'Painting the sky'));
    const pm = new THREE.PMREMGenerator(st.renderer);
    st.scene.environment = pm.fromCubemap(st.sky.target.texture as unknown as THREE.CubeTexture).texture;
    pm.dispose();
    st.scene.environmentIntensity = 0.82;
    progress(0.68, 'Laying the circuit');
    await breathe();
    const kit = readKit(world);
    st.scene.add(buildTrack(track, kit, REFLECT_LAYER));
    progress(0.8, 'Raising the city');
    await breathe();
    st.scenery = new Scenery(track, kit, REFLECT_LAYER, st.quality.density);
    st.scene.add(st.scenery.group, st.water.mesh, st.sky.mesh);
    st.scene.add(st.plumes.mesh, st.plumes.flares, st.glow.mesh, st.sparks.mesh, st.streaks.mesh);
    const s = st.sun;
    s.castShadow = true;
    s.shadow.mapSize.setScalar(st.quality.shadow);
    s.shadow.camera.left = s.shadow.camera.bottom = -SHADOW_HALF;
    s.shadow.camera.right = s.shadow.camera.top = SHADOW_HALF;
    s.shadow.camera.near = 10; s.shadow.camera.far = 2600;
    s.shadow.bias = -0.00012; s.shadow.normalBias = 0.12;
    s.shadow.radius = 1.6;
    s.layers.enable(REFLECT_LAYER);
    st.scene.add(s, s.target);
    st.camera.layers.enable(0);
    return st;
  }

  /** Compile every shader and upload every livery and hull up front, so no race starts with a hitch. */
  async warm() {
    await this.renderer.compileAsync(this.scene, this.camera);
    for (const t of this.liveries) this.renderer.initTexture(t);
    // Draw everything once, on screen or not: buffers upload on first use, and that would otherwise land mid-race.
    const culled: THREE.Object3D[] = [];
    this.scene.traverse((o) => { if (o.frustumCulled && (o as THREE.Mesh).isMesh) { culled.push(o); o.frustumCulled = false; } });
    const all = (['lance', 'solstice', 'ironwake', 'nightjar'] as Hull[]).map((h) => this.view(h, 0));
    const hidden = all.filter((v) => !this.views.includes(v));
    for (const v of hidden) { v.group.visible = true; v.group.traverse((o) => { o.frustumCulled = false; }); this.scene.add(v.group); }
    return () => { for (const o of culled) o.frustumCulled = true; for (const v of hidden) { this.scene.remove(v.group); v.group.traverse((o) => { o.frustumCulled = true; }); } };
  }

  private view(hull: Hull, i: number): ShipView {
    const key = `${hull}${i}`;
    let v = this.cache.get(key);
    if (!v) this.cache.set(key, (v = new ShipView(this.ships, hull, LIVERIES[i], this.liveries[i])));
    return v;
  }

  attach(world: World) {
    for (const v of this.views) this.scene.remove(v.group);
    if (this.trails) { this.scene.remove(this.trails.mesh); this.trails.dispose(); }
    this.views = world.ships.map((_, i) => this.view(world.entrants[i].hull, i));
    this.poses = world.ships.map(() => ({ dist: 0, d: 0, h: 0, psi: 0, roll: 0, pitch: 0 }));
    for (const v of this.views) this.scene.add(v.group);
    this.trails = new Trails(this.views);
    this.scene.add(this.trails.mesh);
    this.throttle.length = 0;
    world.ships.forEach(() => this.throttle.push(0));
    world.onTick = (dt) => this.rig.step(world.player, world.track, dt);
    this.rig.snap(world.player);
    this.director.reset();
    this.post.cut();
  }

  setSize(w: number, h: number, dpr: number) {
    const k = dpr * this.quality.scale * this.adaptive;
    const W = Math.max(320, Math.round(w * k)), H = Math.max(180, Math.round(h * k));
    this.renderer.setPixelRatio(1);
    // Weak GPUs cannot spare a full-size final pass either: let the browser scale the canvas up.
    if (this.quality.smallCanvas) this.renderer.setSize(W, H, false);
    else this.renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
    this.post.setSize(W, H);
    this.water.setSize(W >> 1, H >> 1);
    this.aspect = w / h;
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
  }

  render(world: World, alpha: number, dt: number, o: FrameOptions) {
    const r = this.renderer;
    r.info.reset();
    this.time += dt;
    shared.uTime.value = this.time % 3600;
    for (let i = 0; i < this.views.length; i++) {
      const ship = world.ships[i];
      this.views[i].update(ship, ship.pose(alpha, this.poses[i]), this.track);
      if (o.mode === 'showroom' && i > 0) this.views[i].group.visible = false;
      const want = world.phase === 'grid' ? 0.12 : ship.boosting ? 1 : world.phase === 'countdown' ? 0.2 + 0.35 * world.inputs[i].throttle : world.inputs[i].throttle;
      this.throttle[i] += (want - this.throttle[i]) * (1 - Math.exp(-12 * dt));
    }
    const player = world.player, pose = this.poses[0];
    let cut = o.mode !== this.lastMode;
    this.lastMode = o.mode;
    const cam = this.camera;
    // setViewOffset also overwrites the aspect ratio, so it has to be given the real one.
    const vw = this.aspect * 1000;
    if (o.offset) cam.setViewOffset(vw, 1000, -o.offset * vw, 0, vw, 1000);
    else if (cam.view?.enabled) cam.clearViewOffset();
    if (o.mode === 'chase') this.rig.apply(this.camera, pose, player, this.track, alpha, this.time);
    else if (o.mode === 'live') cut = this.director.live(this.camera, world, this.poses, dt, o.focus) || cut;
    else if (o.mode === 'grid') cut = this.director.grid(this.camera, world, pose, o.t) || cut;
    else this.director.showroom(this.camera, world, pose, this.time, o.showroomShift);
    if (cut) this.post.cut();
    if (o.mode === 'chase' && this.rig.view === 'nose') this.views[0].group.visible = false;
    this.camera.updateMatrixWorld(true);

    this.plumes.update(world, this.views, this.throttle, this.flash);
    this.flash *= Math.exp(-9 * dt);
    this.trails!.update(world, this.views, this.time);
    this.glow.update(world, this.views, this.poses);
    this.sparks.update(dt);
    if (o.mode === 'chase') this.streaks.update(this.track, pose.dist, player.speed, player.boostLevel);
    else this.streaks.mesh.visible = false;
    this.scenery.update(this.time);
    this.water.update(this.camera.position);
    this.aimSun();

    if (this.quality.smallCanvas) { r.shadowMap.autoUpdate = false; r.shadowMap.needsUpdate = cut || this.frameNo++ % 2 === 0; }
    this.water.renderReflection(r, this.scene, this.camera, REFLECT_LAYER);
    this.post.render(this.scene, this.camera, {
      boost: o.mode === 'chase' ? player.boostLevel : 0, hurt: o.hurt, fade: o.fade, blur: o.blur, dt, time: this.time,
    });
  }

  /** Shadow box rides ahead of the camera, snapped to texels so edges do not crawl. */
  private aimSun() {
    const c = this.camera;
    c.getWorldDirection(this.fwd);
    this.center.copy(c.position).addScaledVector(this.fwd, SHADOW_HALF * 0.72);
    this.right.crossVectors(THREE.Object3D.DEFAULT_UP, SUN_DIR).normalize();
    this.upv.crossVectors(SUN_DIR, this.right);
    const texel = (SHADOW_HALF * 2) / this.quality.shadow;
    const x = Math.round(this.center.dot(this.right) / texel) * texel, y = Math.round(this.center.dot(this.upv) / texel) * texel, z = this.center.dot(SUN_DIR);
    this.center.set(0, 0, 0).addScaledVector(this.right, x).addScaledVector(this.upv, y).addScaledVector(SUN_DIR, z);
    this.sun.target.position.copy(this.center);
    this.sun.position.copy(this.center).addScaledVector(SUN_DIR, 1300);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }
}

const breathe = () => new Promise((r) => setTimeout(r, 0));

export function gpuName(gl: WebGL2RenderingContext): string {
  const e = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const clean = raw.replace(/\((R|TM|C)\)/gi, '');
  const m = clean.match(/ANGLE \([^,]+, ([^(,]+)/);
  return (m ? m[1] : clean).replace(/\s+(Direct3D|OpenGL|Vulkan|vs_).*$/, '').trim();
}

