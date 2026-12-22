import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Pose } from '../sim/ship.ts';
import type { Track } from '../sim/track.ts';
import type { World } from '../sim/world.ts';
import { ChaseRig, Director } from './camera.ts';
import { Plumes, Sparks, Streaks, Trails, Underglow } from './fx.ts';
import { makeNoise3D, shared, SUN_COLOR, SUN_DIR } from './glsl.ts';
import { readKit } from './kit.ts';
import { Post, QUALITY } from './post.ts';
import type { Quality, QualityName } from './post.ts';
import { Scenery } from './scenery.ts';
import { LIVERIES, ShipView } from './shipView.ts';
import { Sky } from './sky.ts';
import { buildTrack } from './trackMesh.ts';
import { Water } from './water.ts';

const REFLECT_LAYER = 2;
const SHADOW_HALF = 170;

export type CameraMode = 'chase' | 'live' | 'grid' | 'showroom';
export interface FrameOptions { mode: CameraMode; t: number; blur: number; hurt: number; fade: number; showroomShift: number }

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 30000);
  readonly rig = new ChaseRig();
  readonly director = new Director();
  readonly gpu: string;
  readonly quality: Quality;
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
  private readonly sun = new THREE.DirectionalLight(SUN_COLOR, 6.2);
  private readonly sky: Sky;
  private readonly water: Water;
  private post: Post;
  private scenery!: Scenery;
  private ships!: GLTF;
  private readonly track: Track;
  private readonly throttle: number[] = [];
  private lastMode: CameraMode | null = null;
  private readonly right = new THREE.Vector3();
  private readonly upv = new THREE.Vector3();
  private readonly center = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();

  private constructor(canvas: HTMLCanvasElement, qualityName: QualityName, track: Track) {
    this.track = track;
    this.quality = QUALITY[qualityName];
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
    progress(0.05, 'Loading machines');
    let a = 0, b = 0;
    const both = () => progress(0.05 + 0.35 * (a * 0.45 + b * 0.55), 'Loading machines');
    const [ships, world] = await Promise.all([
      loader.loadAsync('./models/ships.glb', (e) => { a = e.total ? e.loaded / e.total : 0; both(); }),
      loader.loadAsync('./models/world.glb', (e) => { b = e.total ? e.loaded / e.total : 0; both(); }),
    ]);
    st.ships = ships;
    await st.sky.bake(st.renderer, (f) => progress(0.4 + f * 0.25, 'Painting the sky'));
    const pm = new THREE.PMREMGenerator(st.renderer);
    st.scene.environment = pm.fromCubemap(st.sky.target.texture as unknown as THREE.CubeTexture).texture;
    pm.dispose();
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

  /** Compile shaders for the current world before it is first shown. */
  async warm() {
    await this.renderer.compileAsync(this.scene, this.camera);
  }

  attach(world: World) {
    for (const v of this.views) { this.scene.remove(v.group); v.dispose(); }
    if (this.trails) { this.scene.remove(this.trails.mesh); this.trails.mesh.geometry.dispose(); }
    this.views = world.ships.map((s, i) => new ShipView(this.ships, world.entrants[i].hull, LIVERIES[i], i === 0 ? 'Zerogravity' : world.entrants[i].team));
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
    this.renderer.setSize(Math.round(w * dpr), Math.round(h * dpr), false);
    this.post.setSize(W, H);
    this.camera.aspect = w / h;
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
    if (o.mode === 'chase') this.rig.apply(this.camera, pose, player, this.track, alpha, this.time);
    else if (o.mode === 'live') cut = this.director.live(this.camera, world, this.poses, dt) || cut;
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
  const m = raw.match(/ANGLE \([^,]+, ([^(,]+)/);
  return (m ? m[1] : raw).trim();
}

