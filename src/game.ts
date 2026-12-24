import { arcadeLaunch } from './arcade.ts';
import * as THREE from 'three';
import { GameAudio, RACE_TRACKS } from './audio/audio.ts';
import type { EngineState, ListenerState, RaceTrack, RivalState } from './audio/audio.ts';
import { IOS, MOBILE, STANDALONE } from './device.ts';
import { Input } from './input.ts';
import type { Action } from './input.ts';
import { VIEWS } from './render/camera.ts';
import type { CameraMode } from './render/stage.ts';
import { Stage } from './render/stage.ts';
import { isIntegrated, isVague } from './gpu.ts';
import { Pace } from './pace.ts';
import { saveSettings } from './settings.ts';
import type { Settings } from './settings.ts';
import { clamp } from './sim/math.ts';
import { makeFrame } from './sim/track.ts';
import type { Track } from './sim/track.ts';
import { COUNTDOWN, World } from './sim/world.ts';
import { Stats } from './ui/stats.ts';
import { fmt, ord, Ui } from './ui/ui.ts';

type State = 'title' | 'garage' | 'intro' | 'race' | 'results';
const INTRO = 5.2;
/** Long enough to read what the buttons do. */
const INTRO_TEACH = 9;
/** Seconds per number when counting back in after a pause. */
const BEAT = 0.55;
/** Most pixels worth rendering on a phone or tablet: twice a phone's CSS resolution, a little less on a tablet. */
const MOBILE_PIXELS = 2.4e6;
const portrait = MOBILE ? matchMedia('(orientation: portrait)') : null;

export class Game {
  state: State = 'title';
  world: World;
  paused = false;
  /** Tests drive frames themselves instead of requestAnimationFrame. */
  manual = false;
  readonly input = new Input();
  readonly ui: Ui;
  readonly stage: Stage;
  readonly audio: GameAudio;
  private readonly settings: Settings;
  private readonly track: Track;
  private last = 0;
  private readonly pace = new Pace();
  private t = 0;
  private introTime = INTRO;
  /** Counting back in after a pause: thumbs need a moment to find the controls again. */
  private hold = 0;
  private counting = false;
  private fade = 0;
  private hurt = 0;
  private count = 9;
  private finishT = -1;
  private seed = 1;
  private readonly f = makeFrame();
  private readonly v = new THREE.Vector3();
  private readonly camPrev = new THREE.Vector3();
  private readonly engine: EngineState = { speed: 0, throttle: 0, boost: 0, steer: 0, airbrake: 0, scrape: 0, tunnel: 0, airborne: 0 };
  private readonly rivals: RivalState[] = Array.from({ length: 7 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, speed: 0, boost: 0 }));
  private readonly listener: ListenerState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, ux: 0, uy: 1, uz: 0 };
  private charging = false;
  private passed: number[] = [];
  private readonly deltas = new Float32Array(90);
  private deltaN = 0;
  private target = 1000 / 60;
  private avg = 8;
  private late = 0;
  private onTime = 0;
  private patience = 10000;
  private trial = false;
  /** The browser itself is holding 30 fps, as Safari does in Low Power Mode. */
  private capped = false;
  /** Frame gaps measured while drawing nothing, which shows what the browser allows rather than what the GPU manages. */
  private gaps: number[] | null = null;
  private stats: Stats | null = null;
  private width = 1;
  private height = 1;
  private readonly forceStats = new URLSearchParams(location.search).has('stats');
  private resultsAt = 0;
  private boostHeld = false;
  private bestBefore = 0;
  private newBest = false;
  private shown = 0;
  private online = false;
  private hints = 0;
  private prompted = false;
  private lowWarned = false;
  private unmuted = 0.8;

  constructor(stage: Stage, track: Track, settings: Settings, audio: GameAudio, ui: Ui) {
    this.stage = stage; this.track = track; this.settings = settings; this.audio = audio; this.ui = ui;
    this.world = this.attractWorld();
    this.applySettings();
    this.input.onGesture = () => void this.audio.unlock();
    this.input.onAction = (a) => this.action(a);
    ui.controls(this.input.touch);
    this.input.onMode = (m) => ui.setMode(m);
    ui.setMode(this.input.mode);
    this.input.touch.onPause = () => { if (this.state === 'intro') this.t = this.introTime; else this.pause(); };
    window.addEventListener('resize', () => this.resize());
    // iOS settles its viewport a moment after it reports a rotation.
    if (MOBILE) new ResizeObserver(() => this.resize()).observe(document.getElementById('ui')!);
    portrait?.addEventListener('change', (e) => { if (e.matches) this.pause(); });
    window.addEventListener('blur', () => { if (this.state === 'race' && !this.manual && this.world.phase !== 'done') this.pause(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'race' && !this.manual) this.pause(); });
    this.resize();
  }

  private attractWorld() {
    const w = new World(this.track, { seed: this.seed++, difficulty: 'expert', laps: 99, autopilot: { skill: 0.9, aggression: 0.7, bias: 1 } });
    w.start();
    w.time = -0.01;
    for (let i = 0; i < 240 * 9; i++) w.tick();
    w.events.length = 0;
    return w;
  }

  applySettings() {
    const s = this.settings;
    this.audio.setVolumes({ master: s.master, music: s.music, sfx: s.sfx });
    this.audio.setRaceTrack(s.raceTrack);
    this.stage.rig.shakeScale = s.shake;
    this.stage.rig.fovOffset = s.fov;
    if (!s.adaptive && this.stage.adaptive !== 1) { this.stage.adaptive = 1; this.resize(); }
    const stats = s.stats || this.forceStats;
    if (stats) this.stats ??= new Stats(() => {
      const { stage: st } = this;
      return [`${st.post.hdr.width}x${st.post.hdr.height} (${Math.round(st.adaptive * 100)}%)  ${st.qualityName}  ${(st.renderer.info.render.triangles / 1e6).toFixed(1)}M tris`, `${st.gpu}  sound ${this.audio.status}`];
    });
    this.stats?.show(stats);
  }

  resize() {
    // The canvas fills the same box as the interface; while an iPhone rotates, the window can still report the old shape.
    const ui = document.getElementById('ui')!;
    const w = (this.width = MOBILE ? ui.clientWidth : window.innerWidth), h = (this.height = MOBILE ? ui.clientHeight : window.innerHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (MOBILE) dpr = Math.min(dpr, Math.sqrt(MOBILE_PIXELS / (w * h)));
    this.stage.setSize(w, h, dpr);
  }

  // --- flow -------------------------------------------------------------------
  toTitle() {
    this.state = 'title'; this.paused = false; this.audio.setPaused(false);
    this.world = this.attractWorld();
    this.stage.attach(this.world);
    this.fade = 0;
    this.audio.setMusic('menu', 1.2);
    const gpu = this.stage.gpu;
    this.ui.title(!MOBILE && isIntegrated(gpu)
      ? `<b>Your browser picked the integrated GPU${isVague(gpu) ? '' : ` (${gpu})`}.</b> For full quality, set this browser to High performance in Windows Settings, System, Display, Graphics.`
      : `<span class="by-keys"><kbd>↑</kbd><kbd>↓</kbd> choose <kbd>Enter</kbd> confirm</span>${IOS && !STANDALONE ? '<span class="by-touch">For full screen: Share, then Add to Home Screen.</span>' : ''}`);
  }

  toGarage() {
    this.state = 'garage'; this.paused = false; this.audio.setPaused(false);
    this.newWorld();
    this.audio.setMusic('menu', 1);
    this.ui.garage(this.settings);
  }

  changeHull() { this.newWorld(); this.fade = 0.55; }

  private newWorld() {
    if (this.charging) this.audio.play('rechargeLoopStop');
    this.world = new World(this.track, { seed: this.seed++, hull: this.settings.hull, difficulty: this.settings.difficulty, assist: this.settings.assist });
    this.stage.attach(this.world);
    this.finishT = -1; this.count = 9; this.hurt = 0; this.charging = false; this.online = false; this.prompted = false;
    this.passed = this.world.ships.map((s) => s.dist);
    this.fade = 0;
  }

  toRace(skipIntro = false) {
    this.newWorld();
    this.paused = false; this.audio.setPaused(false);
    this.bestBefore = this.settings.best;
    this.ui.race();
    arcadeLaunch();
    this.ui.hudVisible(false);
    this.audio.setMusic('none', 0.3);
    this.audio.setMusicIntensity(0.25);
    const teach = this.input.mode === 'touch' && this.settings.best === 0;
    this.introTime = teach ? INTRO_TEACH : INTRO; this.hold = 0; this.counting = false;
    this.state = 'intro'; this.t = skipIntro ? this.introTime : 0;
    if (MOBILE) this.gaps = [];
    if (!skipIntro) this.ui.brief(teach);
  }

  pause() {
    if (this.paused || this.state !== 'race') return;
    this.paused = true;
    if (this.hold > 0) { this.hold = 0; this.counting = false; this.ui.resuming(0); }
    this.audio.setPaused(true);
    this.ui.showControls(false);
    this.ui.settings(this.settings, true, () => this.resume());
  }
  resume() {
    if (MOBILE) this.gaps = [];
    this.paused = false; this.boostHeld = true;
    if (this.input.mode === 'touch' && this.world.time > 0 && !this.world.player.finished) { this.hold = 3 * BEAT; return; }
    this.audio.setPaused(false);
    const left = -this.world.time;
    // The countdown stood still while the music did not, so line the drop up with GO again.
    if (left > 0) { this.audio.setMusic('none', 0.1); this.audio.setMusic('race', 0.3, left); }
  }

  private action(a: Action) {
    if (a === 'mute') {
      const s = this.settings;
      if (s.master > 0) { this.unmuted = s.master; s.master = 0; } else s.master = this.unmuted;
      this.applySettings(); saveSettings(s); this.ui.sync(s);
      return;
    }
    if (this.state === 'race' || this.state === 'intro') {
      if (a === 'pause') { if (this.paused) this.ui.closeOverlay(); else if (this.state === 'race') this.pause(); else this.t = this.introTime; return; }
      if (this.paused) { if (a === 'restart') this.toRace(true); else if (a !== 'view' && a !== 'track') this.ui.nav(a); return; }
      if (a === 'track') this.nextTrack();
      if (a === 'view') this.nextView();
      if (a === 'ok' && this.state === 'intro') this.t = this.introTime;
      return;
    }
    // Boost and accelerate double as confirm, so ignore a press carried over the finish line.
    if (this.state === 'results' && (a === 'ok' || a === 'back') && performance.now() - this.resultsAt < 900) return;
    if (a === 'pause' || a === 'back') this.ui.nav('back');
    else if (a === 'restart') { if (this.state === 'results') this.toRace(true); }
    else if (a !== 'view' && a !== 'track') this.ui.nav(a);
  }

  /** The title screen shows the player's ship twice as often as anyone else. */
  private shotPlayer() { return Math.floor(this.stage.time / 6) % 3 !== 2; }

  openSettings() { this.ui.settings(this.settings, false, () => this.audio.setMusic('menu', 0.8)); }

  changed(key: keyof Settings) {
    this.applySettings();
    // Outside a race, picking a track plays it until the settings close.
    if (key === 'raceTrack' && this.state !== 'race') this.audio.setMusic('race', 0.4);
  }

  nextView() { const r = this.stage.rig; r.view = VIEWS[(VIEWS.indexOf(r.view) + 1) % VIEWS.length]; }

  private nextTrack() {
    const all = Object.keys(RACE_TRACKS) as RaceTrack[], s = this.settings;
    s.raceTrack = all[(all.indexOf(s.raceTrack) + 1) % all.length];
    this.applySettings(); saveSettings(s);
    this.ui.track(RACE_TRACKS[s.raceTrack]);
  }

  // --- frame ------------------------------------------------------------------
  start() { this.last = performance.now(); requestAnimationFrame(this.loop); }
  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    if (this.manual) { this.last = now; return; }
    if (this.gaps) { this.gauge(now - this.last); this.last = now; return; }
    const dt = clamp((now - this.last) / 1000, 0, 0.1);
    this.last = now;
    if (dt <= 0) return;
    this.adapt(dt * 1000);
    const t0 = performance.now();
    this.frame(this.pace.step(dt));
    this.stats?.frame(dt * 1000, performance.now() - t0, this.state === 'race' && !this.paused && this.world.time > 0 && !this.world.player.finished ? this.world.time : null, this.state !== 'title' && this.state !== 'garage');
  };

  /** Takes a tenth of a second, so it runs where nobody notices: before the grid shots and on resuming. */
  private gauge(gap: number) {
    const g = this.gaps!;
    if (g.push(gap) < 8) return;
    this.gaps = null;
    // The first few still wait for work queued before.
    const was = this.capped;
    this.capped = g.slice(3).sort((a, b) => a - b)[2] > 28;
    if (this.capped) this.target = 1000 / 30;
    // Any resolution lost to a frame rate that no resolution could reach comes back.
    if (this.capped && !was && this.stage.adaptive < 1) { this.stage.adaptive = 1; this.resize(); }
    this.avg = this.target; this.late = 0;
  }

  /** Drops resolution when frames run long and restores it when there is headroom. */
  private adapt(ms: number) {
    if (!this.settings.adaptive || document.hidden || this.paused) return;
    const st = this.stage, d = this.deltas;
    d[this.deltaN++ % d.length] = ms;
    if (this.deltaN % d.length === 0) {
      // The quickest frames reveal the display's refresh interval; never chase more than 120 fps or settle for under 60.
      const p = Float32Array.from(d).sort()[Math.floor(d.length * 0.1)];
      if (p < 22) this.capped = false;
      this.target = this.capped ? 1000 / 30 : clamp(p, 1000 / 120, 1000 / 58);
    }
    // Clipped, so one stray hitch cannot talk us into a lower resolution.
    this.avg += (Math.min(ms, this.target * 2) - this.avg) * Math.min(1, Math.min(ms, 50) / 350);
    // Trade a little sharpness for 120 fps, but a lot only to reach 60.
    const goal = st.adaptive > 0.85 ? this.target : Math.max(this.target, 1000 / 62);
    if (this.avg > goal * 1.18 && st.adaptive > 0.5) {
      this.onTime = 0;
      if ((this.late += ms) > 600) {
        if (this.trial) this.patience = Math.min(this.patience * 2, 160000);
        this.trial = false;
        this.late = 0; this.avg = goal;
        st.adaptive = Math.max(0.5, st.adaptive - (MOBILE && ms > this.target * 1.6 ? 0.2 : 0.1));
        this.resize();
      }
    } else {
      this.late = 0;
      if (st.adaptive < 1 && (this.onTime += ms) > this.patience) { this.onTime = 0; this.trial = true; st.adaptive = Math.min(1, st.adaptive + 0.1); this.resize(); }
    }
  }

  frame(dt: number) {
    const w = this.world;
    this.input.autoThrottle = w.phase === 'racing';
    const inp = this.input.poll();
    this.ui.showControls((this.state === 'race' && !this.paused && !w.player.finished) || this.state === 'intro');
    this.ui.boostState(w.phase === 'countdown' ? (w.time > -1.02 ? 'launch' : 'ready') : w.phase === 'grid' ? 'ready' : !w.boostOnline ? 'charging' : w.player.energy > 15 ? 'ready' : 'low');
    const frozen = this.paused || this.hold > 0;
    // After a pause, boost must be released before it counts again.
    if (this.boostHeld) { if (inp.boost) inp.boost = false; else this.boostHeld = false; }
    let alpha = 1;
    let mode: CameraMode = 'chase';
    this.fade = Math.min(1, this.fade + dt * 2.8);
    this.hurt *= Math.exp(-4 * dt);

    if (this.state !== 'race' || frozen) this.input.consumed();
    if (this.state === 'title') { alpha = w.advance(dt); w.events.length = 0; mode = 'live'; }
    else if (this.state === 'garage') { mode = 'showroom'; }
    else if (this.state === 'intro') {
      this.t += dt; mode = 'grid';
      Object.assign(w.input, inp);
      if (this.t >= this.introTime) { this.state = 'race'; this.ui.briefed(); w.start(); this.stage.rig.snap(w.player); this.ui.hudVisible(true); this.audio.setMusic('race', 0.4, COUNTDOWN); mode = 'chase'; if (!this.manual && (portrait?.matches || (MOBILE ? document.hidden : !document.hasFocus()))) this.pause(); }
    } else if (this.hold > 0 && !this.paused) {
      const was = Math.ceil(this.hold / BEAT), n = Math.max(0, Math.ceil((this.hold -= dt) / BEAT));
      if (n !== was || !this.counting) { this.counting = n > 0; this.ui.resuming(n); if (n) this.audio.play('countdown'); else this.audio.setPaused(false); }
    } else if (!this.paused) {
      Object.assign(w.input, inp);
      const n0 = w.ticks;
      alpha = w.advance(dt);
      // Fast displays draw some frames without a physics step; keep the tap for the next one.
      if (w.ticks !== n0) this.input.consumed();
      this.handleEvents();
      if (w.phase === 'countdown') {
        const n = Math.ceil(-w.time);
        if (n !== this.count && n <= 3 && n > 0) { this.ui.countdown(n); this.audio.play('countdown'); this.count = n; }
      } else if (this.count !== 0) { this.count = 0; this.ui.countdown(0); this.audio.play('go'); }
      if (!this.prompted && w.time > 1.4 && w.time < 20 && w.player.speed < 5 && this.input.mode !== 'touch') { this.prompted = true; this.ui.message('Hold W to accelerate', 'A and D steer'); }
      if (w.boostOnline && !this.online) { this.online = true; this.ui.message('Boost online'); }
      if (this.hints < 2 && w.player.energy < 55 && !w.player.recharging && w.time > 12) { this.hints = w.player.lap >= 2 ? 2 : this.hints + 1; if (this.hints === 1 || w.player.lap >= 2) this.ui.message('Energy running down', 'Green strips recharge it'); }
      if (w.player.finished) {
        if (this.finishT < 0) this.finishT = 0;
        this.finishT += dt;
        if (this.finishT > 1.6) mode = 'live';
        if (this.finishT > 2.6 && this.state === 'race') {
          this.state = 'results';
          this.resultsAt = performance.now();
          this.newBest = this.bestBefore === 0 || w.player.bestLap < this.bestBefore;
          this.shown = w.ships.filter((s) => s.finished).length;
          this.ui.results(w, this.newBest);
          this.audio.setMusic('results', 1);
        }
      }
    } else alpha = 1;
    if (this.state === 'results') {
      mode = 'live';
      const done = w.ships.filter((s) => s.finished).length;
      if (done !== this.shown) { this.shown = done; this.ui.resultRows(w); }
    }

    this.stage.render(w, alpha, frozen ? 1e-6 : dt, {
      mode, t: clamp(this.t / this.introTime, 0, 0.9999), blur: frozen ? 0 : this.settings.blur, hurt: this.hurt, fade: this.fade, showroomShift: 0, offset: this.state === 'title' ? 0.17 : this.state === 'garage' || this.state === 'results' ? 0.2 : 0, focus: this.state !== 'title' || this.shotPlayer(),
    });
    this.sparkle(dt);
    this.sound(dt, mode);
    if (this.state === 'race') this.ui.update(w, dt, this.nextRival());
  }

  private handleEvents() {
    const w = this.world, p = w.player;
    for (const e of w.events) {
      const mine = e.ship === 0;
      switch (e.type) {
        case 'boost': if (mine) { this.audio.play('boost'); this.stage.rig.kick(1); this.stage.flash = 1; } break;
        case 'launch': this.stage.rig.kick(1); this.stage.flash = 1; this.audio.play('boost', { intensity: 0.7 }); this.ui.message('Launch boost'); break;
        case 'boostEmpty': if (mine) this.audio.play('boostEmpty'); break;
        case 'dashPad': if (mine) { this.audio.play('dashPad'); this.stage.rig.kick(0.7); this.stage.flash = 0.7; } break;
        case 'wallHit':
          this.burst(e.ship, Math.sign(e.value), 14 + Math.abs(e.value) * 60);
          if (mine) { const k = Math.abs(e.value); this.audio.play('wallHit', { intensity: 0.35 + k * 0.65, pan: Math.sign(e.value) * 0.6 }); this.stage.rig.bump(0.35 + k); this.hurt = Math.max(this.hurt, 0.3 + k * 0.7); this.ui.hit(); }
          break;
        case 'shipHit':
          this.burst(e.ship, w.ships[e.other!].d > w.ships[e.ship].d ? 1 : -1, 8 + e.value * 24);
          if (mine || e.other === 0) { this.audio.play('shipHit', { intensity: 0.3 + e.value * 0.7 }); this.stage.rig.bump(0.2 + e.value * 0.5); this.ui.hit(); }
          break;
        case 'land': if (mine) { this.audio.play('land', { intensity: 0.4 + e.value * 0.6 }); this.stage.rig.bump(0.3 * e.value + 0.1); } break;
        case 'lap':
          if (mine) {
            const last = e.value === w.laps;
            this.audio.play(last ? 'finalLap' : 'lap');
            const t = p.lapTimes[p.lapTimes.length - 1];
            this.ui.message(last ? 'Final lap' : `Lap ${e.value}`, fmt(t));
            this.audio.setMusicIntensity(last ? 1 : 0.5);
            if (last) this.audio.climax();
            this.record(p.bestLap);
          }
          break;
        case 'finish':
          if (mine) { this.audio.play('finish'); this.ui.message(p.position === 1 ? 'You win' : `${p.position}${ord(p.position)} place`, fmt(p.finishTime), true); this.ui.hudVisible(false); this.record(p.bestLap); }
          break;
        case 'wrecked': this.burst(e.ship, 0, 160); if (mine) { this.audio.play('wrecked'); this.ui.message('Wrecked', 'Back on track in a moment'); this.stage.rig.bump(1); } break;
        case 'position': this.ui.moved(e.value); this.audio.play(e.value > 0 ? 'overtake' : 'overtaken', { intensity: 0.5 }); break;
        default: break;
      }
    }
    w.events.length = 0;
    if (p.energy >= 30) this.lowWarned = false;
    else if (p.energy < 22 && !this.lowWarned) { this.lowWarned = true; this.audio.play('lowEnergy'); }
    if (p.recharging !== this.charging) { this.charging = p.recharging; this.audio.play(this.charging ? 'rechargeLoopStart' : 'rechargeLoopStop'); }
    // Whoosh when a rival goes by close alongside.
    for (let i = 1; i < w.ships.length; i++) {
      const rel = w.ships[i].dist - p.dist, was = this.passed[i];
      if (rel * was < 0 && Math.abs(rel) < 20 && Math.abs(w.ships[i].u - p.u) > 12) this.audio.play('passBy', { intensity: clamp(Math.abs(w.ships[i].u - p.u) / 60, 0.2, 1), pan: clamp((w.ships[i].d - p.d) / 8, -1, 1) });
      this.passed[i] = rel;
    }
  }

  private record(lap: number) {
    if (this.settings.best === 0 || lap < this.settings.best) { this.settings.best = lap; saveSettings(this.settings); }
  }

  private burst(i: number, side: number, n: number) {
    const s = this.world.ships[i], f = this.track.frame(s.dist, this.f);
    const d = s.d + side * 2.1, h = 0.7;
    const u = s.u * 0.72;
    this.stage.sparks.emit(Math.round(n), f.px + f.rx * d + f.ux * h, f.py + f.ry * d + f.uy * h, f.pz + f.rz * d + f.uz * h,
      f.tx * u - f.rx * side * 9 + f.ux * 6, f.ty * u - f.ry * side * 9 + f.uy * 6, f.tz * u - f.rz * side * 9 + f.uz * 6, side ? 34 : 90);
  }

  private grindAcc = 0;
  private sparkle(dt: number) {
    if (this.paused) return;
    this.grindAcc += dt;
    if (this.grindAcc < 1 / 60) return;
    this.grindAcc = 0;
    for (const s of this.world.ships) if (s.scrape > 0.5 && s.u > 40) this.burst(s.index, s.scrapeSide, 3);
  }

  private nextRival() {
    const w = this.world, p = w.player;
    if (w.phase !== 'racing' || p.finished) return null;
    const o = w.order[p.position - 2];
    if (!o) return null;
    const gap = o.dist - p.dist;
    if (gap < 12 || gap > 420) return null;
    const m = this.stage.views[o.index].world.elements;
    this.v.set(m[12] + m[4] * 2.6, m[13] + m[5] * 2.6, m[14] + m[6] * 2.6).project(this.stage.camera);
    if (this.v.z > 1 || Math.abs(this.v.x) > 0.92 || Math.abs(this.v.y) > 0.8) return null;
    return { x: (this.v.x * 0.5 + 0.5) * this.width, y: (0.5 - this.v.y * 0.5) * this.height - 14, name: w.entrants[o.index].name, gap };
  }

  private sound(dt: number, mode: CameraMode) {
    const w = this.world, p = w.player, c = this.stage.camera, l = this.listener;
    const e = c.matrixWorld.elements;
    const inv = dt > 0 ? 1 / dt : 0;
    this.v.set(e[12], e[13], e[14]);
    const jump = this.v.distanceTo(this.camPrev) > 60;
    l.vx = jump ? 0 : (this.v.x - this.camPrev.x) * inv; l.vy = jump ? 0 : (this.v.y - this.camPrev.y) * inv; l.vz = jump ? 0 : (this.v.z - this.camPrev.z) * inv;
    this.camPrev.copy(this.v);
    l.x = e[12]; l.y = e[13]; l.z = e[14]; l.fx = -e[8]; l.fy = -e[9]; l.fz = -e[10]; l.ux = e[4]; l.uy = e[5]; l.uz = e[6];
    for (let i = 1; i < w.ships.length; i++) {
      const s = w.ships[i], r = this.rivals[i - 1], m = this.stage.views[i].world.elements, f = this.track.frame(s.dist, this.f);
      r.x = m[12]; r.y = m[13]; r.z = m[14]; r.vx = f.tx * s.u; r.vy = f.ty * s.u; r.vz = f.tz * s.u; r.speed = s.u / 188; r.boost = s.boostLevel;
    }
    const en = this.engine;
    en.speed = p.speed / 188; en.throttle = p.boosting ? 1 : w.inputs[0].throttle; en.boost = p.boostLevel; en.steer = p.steer; en.airbrake = Math.abs(p.air);
    if (w.phase === 'countdown') en.throttle = this.input.state.throttle;
    en.scrape = p.scrape > 0.5 ? 1 : 0; en.tunnel = this.track.tunnelAmount(p.dist); en.airborne = p.airborne ? 1 : 0;
    const quiet = this.state === 'title' || this.state === 'garage' || this.state === 'results' || mode === 'live';
    this.audio.update(dt, quiet || p.wreckT > 0 ? null : en, this.state === 'race' ? this.rivals : [], l);
  }
}
