import type { World, Difficulty, Hull } from '../sim/world.ts';
import { KMH } from '../sim/ship.ts';
import type { Track } from '../sim/track.ts';
import { saveSettings } from '../settings.ts';
import type { Settings } from '../settings.ts';
import { LIVERIES } from '../render/shipView.ts';
import { RACE_TRACKS } from '../audio/audio.ts';
import { IOS, MOBILE } from '../device.ts';
import type { InputMode } from '../input.ts';
import type { BoostState, TouchPad } from '../touch.ts';

export const fmt = (t: number) => {
  if (!Number.isFinite(t)) return '-:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(3)}`;
};
export const ord = (n: number) => (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');

let marks = 0;
const wordmark = () => {
  const a = `cut${marks++}`, b = `cut${marks++}`;
  return `<svg viewBox="0 0 740 118" role="img" aria-label="Zerogravity"><defs><clipPath id="${a}"><path d="M-20-20H800V60L-20 78Z"/></clipPath><clipPath id="${b}"><path d="M-20 84L800 66V140H-20Z"/></clipPath></defs>
<g font-family="Barlow Condensed" font-weight="900" font-style="italic" font-size="148"><text clip-path="url(#${a})" x="0" y="112" textLength="726" lengthAdjust="spacingAndGlyphs" fill="#f5f0e6">ZEROGRAVITY</text><text clip-path="url(#${b})" x="-7" y="112" textLength="726" lengthAdjust="spacingAndGlyphs" fill="#ff4a1c">ZEROGRAVITY</text></g></svg>`;
};

export const HULLS: Record<Hull, { name: string; text: string; stats: number[] }> = {
  lance: { name: 'Lance', text: 'Needle nose, twin pods. Turns where you point it and forgives small mistakes. The one to learn the circuit in.', stats: [72, 70, 74, 74, 60] },
  solstice: { name: 'Solstice', text: 'A blended wing that sticks to the road. Gives up straight-line pace for corners nobody else can hold.', stats: [58, 78, 94, 66, 56] },
  ironwake: { name: 'Ironwake', text: 'Two enormous engines and the armour to use them. Fastest at the end of a straight, slides wide if you rush it.', stats: [94, 46, 50, 84, 96] },
  nightjar: { name: 'Nightjar', text: 'Four small nozzles and almost nothing else. Leaps off the line and boosts hardest, but the walls hurt.', stats: [52, 94, 80, 96, 34] },
};
const STATS = ['Top speed', 'Acceleration', 'Grip', 'Boost', 'Armour'];

const h = (html: string): HTMLElement => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export interface MenuHandlers {
  race(): void; garage(): void; settings(): void; title(): void; resume(): void; restart(): void;
  view(): string; nextView(): void; hull(h: Hull): void; changed(s: Settings, key: keyof Settings): void; tick(kind: 'move' | 'select' | 'back'): void;
}

export type Nav = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';

export class Ui {
  private readonly root = document.getElementById('ui')!;
  private readonly load = h(`<div class="load"><div>${wordmark()}<i></i><p>Starting</p></div></div>`);
  private readonly hud: HTMLElement;
  private readonly call = h('<div class="call"></div>');
  private screen: HTMLElement | null = null;
  private items: HTMLElement[] = [];
  private index = 0;
  private overlay: HTMLElement | null = null;
  private overlayClose: (() => void) | null = null;
  private rows: HTMLElement[] = [];
  private row = 0;
  /** A graphics choice made with the arrow keys that still needs Enter. */
  private dirty: HTMLSelectElement | null = null;
  private readonly el: Record<string, HTMLElement> = {};
  private readonly cache = new Map<HTMLElement, string>();
  private readonly dots: SVGCircleElement[] = [];
  private readonly energy: CanvasRenderingContext2D;
  private energyShown = 100;
  private flash = 0;
  private slow = 0;
  private posClass = 0;
  private trackTimer = 0;
  private pad: TouchPad | null = null;
  private padOn = false;
  private touch = false;
  private mapT: (x: number, z: number) => [number, number] = () => [0, 0];
  readonly on: MenuHandlers;

  constructor(track: Track, on: MenuHandlers) {
    this.on = on;
    this.hud = h(`<div class="hud hide">
      <div class="pos"><b class="num" data-k="pos">8</b><i><span data-k="ord">th</span><small>of 8</small></i></div>
      <div class="gaps"><span data-k="rowA"><em>Ahead</em><b data-k="ahead"></b></span><span data-k="rowB"><em>Behind</em><b data-k="behind"></b></span></div>
      <div class="lap"><div class="n num"><small>Lap </small><span data-k="lap">1</span><small data-k="laps">/3</small></div><div class="t num" data-k="time">0:00.000</div><div class="b" data-k="best"></div></div>
      <div class="tags"><span class="low" data-k="low">Energy low</span><span class="charge" data-k="charge">Recharging</span><span class="draft" data-k="draft">Slipstream</span><span class="off" data-k="off">Boost charging</span></div>
      <div class="speed" data-k="speedBox"><b class="num" data-k="speed">0</b><small>km/h</small></div>
      <div class="energy"><canvas width="760" height="52"></canvas></div>
      <svg class="map" data-k="map"></svg>
      <div class="ahead" data-k="tag"><span data-k="tagName"></span><em data-k="tagGap"></em></div>
      <div class="track" data-k="track"></div>
      <div class="chaser" data-k="chaser"><span data-k="chaserName"></span></div></div>`);
    this.hud.querySelectorAll<HTMLElement>('[data-k]').forEach((e) => (this.el[e.dataset.k!] = e));
    this.energy = this.hud.querySelector('canvas')!.getContext('2d')!;
    this.buildMap(track);
    this.root.append(this.hud, this.call, this.load);
    if (MOBILE) this.root.append(h(`<div class="rotate"><div><svg viewBox="0 0 64 64"><rect x="20" y="6" width="24" height="44" rx="4"/><path d="M8 40a26 26 0 0 0 20 18M22 60l6-2-3-6"/></svg><h2>Turn your ${/iPad/.test(navigator.userAgent) || Math.min(screen.width, screen.height) > 600 ? 'tablet' : 'phone'} sideways</h2><p>${IOS ? 'If the picture stays upright, open Control Centre and switch off the rotation lock.' : 'If the picture stays upright, switch on auto-rotate.'}</p></div></div>`));
  }

  lost() {
    const el = h('<div class="rotate on"><div><h2>The graphics were interrupted</h2><p>Reload to start again.</p><button class="btn">Reload</button></div></div>');
    el.querySelector('button')!.addEventListener('click', () => location.reload());
    this.root.append(el);
  }

  // --- touch ------------------------------------------------------------------
  controls(pad: TouchPad) { this.pad = pad; this.root.insertBefore(pad.root, this.call); }
  /** Chooses between key and touch hints, and where the HUD leaves room for thumbs. */
  setMode(m: InputMode) {
    this.touch = m === 'touch';
    document.body.classList.toggle('touch', this.touch);
    this.pad?.show(this.padOn && this.touch);
  }
  showControls(on: boolean) {
    if (on === this.padOn) return;
    this.padOn = on;
    this.pad?.show(on && this.touch);
  }
  /** Before a race the buttons explain themselves, until the player has a lap to their name. */
  brief(teach: boolean) {
    this.pad?.intro(true, teach);
    if (teach) this.call.replaceChildren(h('<div class="brief by-touch">Tap <b>Boost</b> when the countdown shows <b>1</b> for a flying start.</div>'));
  }
  briefed() { this.pad?.intro(false, false); if (this.call.querySelector('.brief')) this.call.replaceChildren(); }
  boostState(s: BoostState) { this.pad?.setBoost(s); }
  /** Counts back in after a pause; 0 clears it. */
  resuming(n: number) { this.call.replaceChildren(...(n ? [h(`<div class="big">${n}</div>`)] : [])); }

  progress(f: number, label: string) {
    this.load.querySelector('i')!.style.setProperty('--p', `${Math.round(f * 100)}%`);
    this.load.querySelector('p')!.textContent = label;
  }
  loaded() { this.load.style.opacity = '0'; setTimeout(() => this.load.remove(), 650); }
  fail(msg: string) { this.load.querySelector('p')!.textContent = msg; }

  // --- menus ----------------------------------------------------------------
  private show(el: HTMLElement | null, items: string) {
    this.screen?.remove();
    this.screen = el;
    this.items = [];
    if (el) {
      this.root.insertBefore(el, this.call);
      this.call.replaceChildren();
      this.items = [...el.querySelectorAll<HTMLElement>(items)];
      this.items.forEach((b, i) => b.addEventListener('pointerenter', () => { if (this.index !== i) this.select(i); }));
    }
    this.select(0, true);
  }

  private select(i: number, quiet = false) {
    if (!this.items.length) return;
    this.index = (i + this.items.length) % this.items.length;
    this.items.forEach((b, k) => b.classList.toggle('sel', k === this.index));
    if (!quiet) this.on.tick('move');
  }

  nav(dir: Nav) {
    if (this.overlay) { this.navOverlay(dir); return; }
    if (!this.screen) return;
    const garage = this.screen.classList.contains('garage');
    if (dir === 'back') { if (garage || this.screen.classList.contains('results')) { this.on.tick('back'); this.on.title(); } return; }
    if (garage && dir !== 'ok') {
      const across = dir === 'left' || dir === 'right', fwd = dir === 'right' || dir === 'up';
      const l = [...this.screen.querySelectorAll<HTMLElement>(across ? '.ships button' : '.seg button')];
      const i = l.findIndex((b) => b.classList.contains('sel')) + (fwd ? 1 : -1);
      l[across ? (i + l.length) % l.length : Math.max(0, Math.min(l.length - 1, i))].click();
      return;
    }
    if (dir === 'up' || dir === 'left') this.select(this.index - 1);
    else if (dir === 'down' || dir === 'right') this.select(this.index + 1);
    else this.items[this.index]?.click();
  }

  private applyDirty() {
    const d = this.dirty;
    this.dirty = null;
    d?.dispatchEvent(new Event('change'));
  }

  /** Show a setting that was changed from outside the sheet. */
  sync(s: Settings) {
    this.overlay?.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((i) => { i.value = String(s[i.dataset.s as keyof Settings]); });
  }

  /** Up and down walk every setting and button; left and right change the selected setting. */
  private navOverlay(dir: Nav) {
    if (dir === 'back') { this.closeOverlay(); return; }
    const l = this.rows, cur = l[this.row];
    const input = cur?.querySelector<HTMLInputElement | HTMLSelectElement>('[data-s]') ?? null;
    const across = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
    if (dir === 'ok') { if (input === this.dirty && input) this.applyDirty(); else if (input instanceof HTMLInputElement && input.type === 'checkbox') input.click(); else if (!input) cur?.click(); return; }
    if (input && across) {
      if (input instanceof HTMLSelectElement) {
        input.selectedIndex = Math.max(0, Math.min(input.options.length - 1, input.selectedIndex + across));
        // Graphics reloads the page, so it waits for Enter; everything else applies at once.
        if (input.dataset.s === 'quality') this.dirty = input;
        else input.dispatchEvent(new Event('change'));
      } else if (input.type === 'checkbox') input.click();
      else { if (across > 0) input.stepUp(); else input.stepDown(); input.dispatchEvent(new Event('input')); }
      this.on.tick('move');
      return;
    }
    this.row = (this.row + (dir === 'up' || dir === 'left' ? -1 : 1) + l.length) % l.length;
    l.forEach((r, i) => r.classList.toggle('sel', i === this.row));
    this.on.tick('move');
  }

  title(gpuNote: string) {
    this.hud.classList.add('hide');
    const el = h(`<div class="screen title"><div class="wash"></div><div class="word">${wordmark()}<p>Three laps of Halcyon Reach against seven rivals. Your energy is both shield and boost, so spend it like you mean it.</p></div>
      <ul class="menu"><li><button data-a="garage">Race</button></li><li><button data-a="settings">Settings and controls</button></li></ul>
      <div class="foot">${gpuNote}</div></div>`);
    el.querySelectorAll<HTMLElement>('[data-a]').forEach((b) => b.addEventListener('click', () => { this.on.tick('select'); (b.dataset.a === 'garage' ? this.on.garage : this.on.settings)(); }));
    const sha = import.meta.env.VITE_BUILD_SHA;
    if (sha) {
      const badge = document.createElement('small');
      badge.className = 'build';
      badge.textContent = `Build ${sha.slice(0, 7)}`;
      el.append(badge);
    }
    this.show(el, '.menu button');
  }

  garage(s: Settings) {
    this.hud.classList.add('hide');
    const el = h(`<div class="screen garage"><div class="wash"></div><div class="panel"><h2>Choose your machine</h2>
      <div class="ships">${(Object.keys(HULLS) as Hull[]).map((k) => `<button data-h="${k}">${HULLS[k].name}</button>`).join('')}</div><p></p>
      <div class="stats">${STATS.map((n) => `<span>${n}</span><i></i>`).join('')}</div>
      <div class="lbl">Rivals</div><div class="seg">${(['novice', 'standard', 'expert'] as Difficulty[]).map((d) => `<button data-d="${d}">${cap(d)}</button>`).join('')}</div>
      <div class="note by-keys"><kbd>←</kbd><kbd>→</kbd> machine &nbsp; <kbd>↑</kbd><kbd>↓</kbd> rivals &nbsp; <kbd>Enter</kbd> start</div>
      <div class="note tips by-keys"><kbd>W</kbd> accelerate <kbd>A</kbd><kbd>D</kbd> steer <kbd>Space</kbd> boost <kbd>Q</kbd><kbd>E</kbd> air brakes for tight corners. Press <kbd>W</kbd> on the last beep before GO for a launch boost. Boosting spends energy and green strips give it back.</div>
      <div class="go"><button class="btn" data-a="race">Start race</button><button class="btn quiet" data-a="title">Back</button></div></div></div>`);
    const paint = () => {
      el.querySelectorAll<HTMLElement>('[data-h]').forEach((b) => b.classList.toggle('sel', b.dataset.h === s.hull));
      el.querySelectorAll<HTMLElement>('[data-d]').forEach((b) => b.classList.toggle('sel', b.dataset.d === s.difficulty));
      el.querySelector('p')!.textContent = HULLS[s.hull].text;
      el.querySelectorAll<HTMLElement>('.stats i').forEach((b, i) => b.style.setProperty('--v', `${HULLS[s.hull].stats[i]}%`));
    };
    el.querySelectorAll<HTMLElement>('[data-h]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.h === s.hull) return;
      s.hull = b.dataset.h as Hull;
      saveSettings(s);
      this.on.tick('move'); this.on.hull(s.hull); paint();
    }));
    el.querySelectorAll<HTMLElement>('[data-d]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.d === s.difficulty) return;
      s.difficulty = b.dataset.d as Difficulty;
      saveSettings(s);
      this.on.tick('move'); paint();
    }));
    el.querySelector('[data-a=race]')!.addEventListener('click', () => { this.on.tick('select'); this.on.race(); });
    el.querySelector('[data-a=title]')!.addEventListener('click', () => { this.on.tick('back'); this.on.title(); });
    paint();
    this.show(el, '.go .btn');
  }

  /** Pause sheet during a race, or plain settings from the title. */
  settings(s: Settings, paused: boolean, gpu: string, onClose: () => void) {
    this.closeOverlay(true);
    const range = (k: keyof Settings, label: string, min: number, max: number, step: number) =>
      `<label class="row"><span>${label}</span><input type="range" data-s="${k}" min="${min}" max="${max}" step="${step}" value="${s[k]}"></label>`;
    const el = h(`<div class="screen"><div class="sheet"><h2>${paused ? 'Paused' : 'Settings'}</h2><div class="cols"><div><h3>Settings</h3>
      ${MOBILE && paused ? '' : `<label class="row"><span>Graphics</span><select data-s="quality">${(MOBILE ? ['auto', 'low', 'medium', 'high'] : ['auto', 'low', 'medium', 'high', 'ultra']).map((q) => `<option value="${q}" ${q === s.quality ? 'selected' : ''}>${cap(q)}</option>`).join('')}</select></label>`}
      <label class="row"><span>Adaptive resolution</span><input type="checkbox" data-s="adaptive" ${s.adaptive ? 'checked' : ''}></label>
      ${range('assist', 'Steering assist', 0, 1, 0.1)}${range('blur', 'Motion blur', 0, 1.5, 0.1)}${range('shake', 'Camera shake', 0, 1.5, 0.1)}${range('fov', 'Field of view', -10, 14, 1)}
      <label class="row"><span>Race music</span><select data-s="raceTrack">${Object.entries(RACE_TRACKS).map(([k, v]) => `<option value="${k}" ${k === s.raceTrack ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${range('master', 'Volume', 0, 1, 0.05)}${range('music', 'Music', 0, 1, 0.05)}${range('sfx', 'Effects', 0, 1, 0.05)}
      ${MOBILE ? `<label class="row"><span>Show frame rate</span><input type="checkbox" data-s="stats" ${s.stats ? 'checked' : ''}></label>` : ''}
      <div class="note">Rendering on ${gpu}. ${MOBILE ? (paused ? 'Graphics can be changed from the title screen. Steering assist applies from the next race' : 'Changing graphics reloads the page') : `Press Enter to apply a graphics change. It reloads the page${paused ? ' and ends this race. Steering assist applies from the next race' : ''}`}.</div></div>
      <div><h3>Controls</h3><div class="by-touch"><p>Slide your left thumb anywhere on the left half to steer. The ship accelerates by itself.</p><p><b>Boost</b> spends energy, which is also your shield. Tap it when the countdown shows 1 for a flying start.</p><p><b>Air brakes</b> swing you through tight corners. <b>Brake</b> slows you down.</p><p>Green strips recharge energy. Orange pads are free speed.</p>
        <div class="side"><button data-a="view">Camera: ${this.on.view()}</button></div><p class="note">A keyboard or gamepad works too. The buttons on screen step aside when you use one.</p></div><div class="keys by-keys">
        <span><kbd>W</kbd> <kbd>↑</kbd></span><span>Accelerate</span><span><kbd>A</kbd> <kbd>D</kbd> <kbd>←</kbd> <kbd>→</kbd></span><span>Steer</span>
        <span><kbd>Q</kbd> <kbd>E</kbd></span><span>Air brakes for tight turns (or <kbd>Z</kbd> <kbd>X</kbd>)</span>
        <span><kbd>Space</kbd> <kbd>Shift</kbd></span><span>Boost, costs energy</span><span><kbd>S</kbd> <kbd>↓</kbd></span><span>Brake</span>
        <span><kbd>C</kbd></span><span>Change view</span><span><kbd>Esc</kbd> <kbd>P</kbd></span><span>Pause</span><span><kbd>N</kbd></span><span>Change race music</span><span><kbd>M</kbd></span><span>Mute</span></div>
        <div class="note by-keys">Gamepad: stick steers, RT accelerates, LT brakes, LB and RB are air brakes, X boosts. Press accelerate just before GO for a launch boost. Green strips recharge energy.</div></div></div>
      <div class="acts">${paused ? '<button class="btn" data-a="resume">Resume</button><button class="btn quiet" data-a="restart">Restart race</button><button class="btn quiet" data-a="title">Quit to title</button>' : '<button class="btn" data-a="close">Done</button>'}</div></div></div>`);
    const was = s.quality;
    el.querySelectorAll<HTMLInputElement>('[data-s]').forEach((i) => i.addEventListener(i.type === 'range' ? 'input' : 'change', () => {
      const k = i.dataset.s as keyof Settings;
      (s as unknown as Record<string, unknown>)[k] = i.type === 'range' ? +i.value : i.type === 'checkbox' ? i.checked : i.value;
      if (k !== 'quality' || i.value !== was) this.on.changed(s, k);
    }));
    // `sure` asks for a second tap: on a small screen these sit a thumb's width from Resume.
    const act = (a: string, fn: () => void, sure = '') => {
      const b = el.querySelector<HTMLElement>(`[data-a=${a}]`), label = b?.textContent ?? '';
      b?.addEventListener('click', () => {
        if (sure && this.touch && b.textContent !== sure) {
          this.on.tick('move'); b.textContent = sure; b.classList.add('sure');
          setTimeout(() => { b.textContent = label; b.classList.remove('sure'); }, 3000);
          return;
        }
        this.closeOverlay(true); this.on.tick('select'); fn();
      });
    };
    act('resume', () => this.on.resume()); act('restart', () => this.on.restart(), 'Tap again to restart'); act('title', () => this.on.title(), 'Tap again to quit'); act('close', onClose);
    const view = el.querySelector<HTMLElement>('[data-a=view]')!;
    view.addEventListener('click', () => { this.on.tick('move'); this.on.nextView(); view.textContent = `Camera: ${this.on.view()}`; });
    this.overlay = el;
    this.overlayClose = onClose;
    this.rows = [...el.querySelectorAll<HTMLElement>('.row, .acts .btn')];
    this.row = this.rows.findIndex((r) => r.classList.contains('btn'));
    this.rows[this.row].classList.add('sel');
    this.rows.forEach((r, i) => r.addEventListener('pointerenter', () => { this.row = i; this.rows.forEach((q, k) => q.classList.toggle('sel', k === i)); }));
    this.root.insertBefore(el, this.root.querySelector('.rotate'));
  }

  closeOverlay(silent = false) {
    if (!this.overlay) return;
    this.overlay.remove();
    this.overlay = null;
    this.dirty = null;
    const c = this.overlayClose;
    this.overlayClose = null;
    if (!silent) { this.on.tick('back'); c?.(); }
  }

  results(world: World, newBest: boolean) {
    this.hud.classList.add('hide');
    const p = world.player;
    const el = h(`<div class="screen results"><div class="wash"></div><div class="panel"><div class="place num">${p.position}${ord(p.position)}<small>${p.position === 1 ? 'You won' : p.position <= 3 ? 'On the podium' : `of ${world.ships.length}`}</small></div>
      <table></table>
      <div class="note">${newBest ? `New personal best lap: ${fmt(p.bestLap)}. ` : ''}Your laps: ${p.lapTimes.map(fmt).join(', ')}. Top speed ${Math.round(p.topSpeedSeen * KMH)} km/h.</div>
      <div class="acts"><button class="btn" data-a="restart">Race again</button><button class="btn quiet" data-a="garage">Change machine</button><button class="btn quiet" data-a="title">Title</button></div></div></div>`);
    el.querySelectorAll<HTMLElement>('[data-a]').forEach((b) => b.addEventListener('click', () => {
      this.on.tick('select');
      if (b.dataset.a === 'restart') this.on.restart(); else if (b.dataset.a === 'garage') this.on.garage(); else this.on.title();
    }));
    // A thumb still hammering boost must not press what appears under it.
    if (this.touch) { el.style.pointerEvents = 'none'; setTimeout(() => (el.style.pointerEvents = ''), 700); }
    this.show(el, '.acts .btn');
    this.resultRows(world);
  }

  /** Redrawn as the rest of the field comes home; ships still racing are marked as such. */
  resultRows(world: World) {
    const table = this.screen?.querySelector('table');
    if (!table) return;
    const rows = world.results(), t0 = rows[0].time;
    table.innerHTML = `<tr><th></th><th>Pilot</th><th>Team</th><th>Time</th><th>Best lap</th></tr>
      ${rows.map((r, i) => `<tr class="${r.ship === 0 ? 'me' : ''}"><td>${i + 1}</td><td>${r.name}</td><td class="team">${r.ship === 0 ? HULLS[r.hull].name : r.team}</td><td>${r.projected ? 'Racing' : i === 0 ? fmt(r.time) : `+${(r.time - t0).toFixed(3)}`}</td><td>${fmt(r.bestLap)}</td></tr>`).join('')}`;
  }

  // --- race -------------------------------------------------------------------
  race() { this.show(null, ''); this.closeOverlay(true); this.call.replaceChildren(); this.hud.classList.remove('hide'); this.energyShown = 100; this.flash = 0; }
  hudVisible(v: boolean) { this.hud.style.opacity = v ? '1' : '0'; }

  countdown(n: number) {
    const e = h(`<div class="big pop ${n === 0 ? 'go' : ''}">${n === 0 ? 'GO' : n}</div>`);
    this.call.replaceChildren(e);
    if (n === 0) setTimeout(() => e.remove(), 900);
  }
  message(text: string, sub = '', big = false) {
    const e = h(`<div class="msg${big ? ' win' : ''}">${text}${sub ? `<small>${sub}</small>` : ''}</div>`);
    this.call.replaceChildren(e);
    setTimeout(() => e.remove(), big ? 2800 : 1900);
  }
  moved(delta: number) {
    const p = this.hud.querySelector('.pos')!;
    p.classList.remove('up', 'down');
    clearTimeout(this.posClass);
    requestAnimationFrame(() => p.classList.add(delta > 0 ? 'up' : 'down'));
    this.posClass = window.setTimeout(() => p.classList.remove('up', 'down'), 600);
  }
  hit() { this.flash = 1; }

  /** Names the race track for a moment, out of the way of race messages. */
  track(name: string) {
    this.el.track.textContent = `Music: ${name}`;
    this.el.track.classList.add('on');
    clearTimeout(this.trackTimer);
    this.trackTimer = window.setTimeout(() => this.el.track.classList.remove('on'), 2200);
  }

  private set(k: string, v: string) {
    const e = this.el[k];
    if (this.cache.get(e) !== v) { this.cache.set(e, v); e.textContent = v; }
  }

  private buildMap(track: Track) {
    const c = track.c;
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let i = 0; i < track.n; i += 10) { x0 = Math.min(x0, c.px[i]); x1 = Math.max(x1, c.px[i]); z0 = Math.min(z0, c.pz[i]); z1 = Math.max(z1, c.pz[i]); }
    const k = 270 / Math.max(x1 - x0, z1 - z0), pad = 12;
    this.mapT = (x, z) => [(x - x0) * k + pad, (z - z0) * k + pad];
    const pts: string[] = [];
    for (let i = 0; i < track.n; i += 16) { const [a, b] = this.mapT(c.px[i], c.pz[i]); pts.push(`${a.toFixed(1)},${b.toFixed(1)}`); }
    const map = this.el.map as unknown as SVGSVGElement;
    map.setAttribute('viewBox', `0 0 ${(x1 - x0) * k + pad * 2} ${(z1 - z0) * k + pad * 2}`);
    const [sx, sz] = this.mapT(c.px[0], c.pz[0]);
    map.innerHTML = `<polygon points="${pts.join(' ')}" fill="none" stroke="rgba(12,14,20,.55)" stroke-width="9" stroke-linejoin="round"/><polygon points="${pts.join(' ')}" fill="none" stroke="#f5f0e6" stroke-width="3.4" stroke-linejoin="round"/><path d="M${sx - 8} ${sz}h16" stroke="#ff4a1c" stroke-width="4"/>`;
    for (let i = 7; i >= 0; i--) {
      const d = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      const me = i === 0;
      d.setAttribute('r', me ? '8.5' : '6');
      d.setAttribute('fill', me ? '#ff4a1c' : LIVERIES[i].paint);
      d.setAttribute('stroke', me ? '#fff' : '#0f1217');
      d.setAttribute('stroke-width', me ? '2.4' : '1.4');
      map.append(d);
      this.dots[i] = d;
    }
  }

  update(world: World, dt: number, target: { x: number; y: number; name: string; gap: number } | null) {
    const p = world.player;
    const tag = this.el.tag;
    if (target) {
      tag.style.transform = `translate(${target.x.toFixed(1)}px, ${target.y.toFixed(1)}px) translate(-50%, -100%)`;
      this.set('tagName', target.name); this.set('tagGap', `${target.gap.toFixed(0)} m`);
      tag.style.opacity = '1';
    } else tag.style.opacity = '0';
    this.slow -= dt;
    if (this.slow > 0) return;
    const step = 1 / 60 - this.slow;
    this.slow = 1 / 60;
    this.drawEnergy(p.energy, p.boosting, p.recharging, step);
    this.set('speed', String(Math.round(p.speed * KMH)));
    this.el.speedBox.classList.toggle('boost', p.boosting);
    this.set('pos', String(p.position)); this.set('ord', ord(p.position));
    this.set('lap', String(Math.min(world.laps, Math.max(1, p.lap)))); this.set('laps', `/${world.laps}`);
    this.set('time', fmt(Math.max(0, world.time)));
    this.set('best', p.lapTimes.length ? `Last ${fmt(p.lapTimes[p.lapTimes.length - 1])}   Best ${fmt(p.bestLap)}` : '');
    const a = world.order[p.position - 2], b = world.order[p.position];
    // Seconds mean nothing in a pack, so close gaps read in metres.
    const gap = (o: { dist: number } | undefined, v: number) => {
      if (!o) return '';
      const m = Math.abs(o.dist - p.dist), t = m / Math.max(60, v);
      return t < 0.3 ? `${m.toFixed(0)} m` : `${Math.min(99.9, t).toFixed(1)} s`;
    };
    this.set('ahead', gap(a, p.speed)); this.set('behind', gap(b, b?.u ?? 100));
    this.el.rowA.style.visibility = a ? '' : 'hidden'; this.el.rowB.style.visibility = b ? '' : 'hidden';
    this.el.off.classList.toggle('on', !world.boostOnline && world.phase === 'racing');
    const back = b ? p.dist - b.dist : 999, chase = b !== undefined && back > 5 && back < 70 && world.time > 6;
    this.el.chaser.style.opacity = chase ? '1' : '0';
    if (chase) {
      this.set('chaserName', world.entrants[b.index].name);
      this.el.chaser.style.transform = `translateX(calc(-50% + ${(Math.max(-14, Math.min(14, b.d - p.d)) * (this.touch ? 1.2 : 1.9)).toFixed(2)}vw))`;
    }
    this.el.draft.classList.toggle('on', p.draft > 0.3);
    this.el.charge.classList.toggle('on', p.recharging);
    this.el.low.classList.toggle('on', p.energy < 22 && Math.floor(world.time * 5) % 2 === 0);
    const { c, length, ds, n } = world.track;
    for (const s of world.ships) {
      const i = Math.floor((((s.dist % length) + length) % length) / ds) % n;
      const [x, z] = this.mapT(c.px[i], c.pz[i]);
      const d = this.dots[s.index];
      d.setAttribute('cx', x.toFixed(1)); d.setAttribute('cy', z.toFixed(1));
    }
  }

  private drawEnergy(e: number, boosting: boolean, charging: boolean, dt: number) {
    this.energyShown += (e - this.energyShown) * (1 - Math.exp(-(e < this.energyShown ? 3.5 : 14) * dt));
    this.flash *= Math.exp(-5 * dt);
    const g = this.energy, W = 760, H = 52, sk = 16;
    g.clearRect(0, 0, W, H);
    const bar = (x0: number, x1: number, c: string) => {
      if (x1 <= x0) return;
      const y0 = 8, y1 = 44, o0 = sk * (1 - y0 / H), o1 = sk * (1 - y1 / H);
      g.fillStyle = c;
      g.beginPath(); g.moveTo(x0 + o0, y0); g.lineTo(x1 + o0, y0); g.lineTo(x1 + o1, y1); g.lineTo(x0 + o1, y1); g.fill();
    };
    const w = W - sk - 4;
    bar(0, w, 'rgba(12,14,20,0.62)');
    bar(w - (w * this.energyShown) / 100, w, this.flash > 0.1 ? '#ff4a1c' : 'rgba(245,240,230,0.55)');
    bar(w - (w * e) / 100, w, e < 22 ? '#ff4a1c' : charging ? '#a9ffe9' : boosting ? '#ffb03a' : '#3fe6c4');
    // One notch per boost available.
    for (let x = 13; x < 100; x += 13) bar(w - (w * x) / 100 - 2, w - (w * x) / 100 + 1, 'rgba(12,14,20,0.7)');
  }
}
