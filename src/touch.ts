import { clamp } from './sim/math.ts';

type Pad = 'boost' | 'brake' | 'airL' | 'airR';
const PADS: Pad[] = ['boost', 'brake', 'airL', 'airR'];
/** Thumb travel for full lock, in CSS pixels: a bit under a centimetre on a phone. */
export const THROW = 54;
const DEAD = 3;
/** Above 1 calms the centre, where most of the driving happens. */
const CURVE = 1.3;
/** Steering for a thumb this many pixels from where it landed. */
export const steerFor = (px: number) => Math.sign(px) * Math.pow(clamp((Math.abs(px) - DEAD) / (THROW - DEAD), 0, 1), CURVE);
/** A thumb may wander this far off a button before it lets go. */
const SLOP = 34;

const ICON: Record<Pad, string> = {
  boost: '<svg viewBox="0 0 24 24"><path d="M5 12l7-7 7 7M5 19l7-7 7 7"/></svg>',
  brake: '<svg viewBox="0 0 24 24"><path d="M5 5l7 7 7-7M5 12l7 7 7-7"/></svg>',
  airL: '<svg viewBox="0 0 24 24"><path d="M19 21v-5a6 6 0 0 0-6-6H5M10 5l-5 5 5 5"/></svg>',
  airR: '<svg viewBox="0 0 24 24"><path d="M5 21v-5a6 6 0 0 1 6-6h8M14 5l5 5-5 5"/></svg>',
};
export type BoostState = 'ready' | 'charging' | 'low' | 'launch';
const BOOST_LABEL: Record<BoostState, string> = { ready: 'Boost', charging: 'Charging', low: 'Low energy', launch: 'Now!' };
const TIP: Partial<Record<Pad, string>> = { boost: 'Boost: speed, paid for with shield', airL: 'Air brakes: hold in tight corners' };
const LABEL: Record<Pad, string> = { boost: 'Boost', brake: 'Brake', airL: 'Air brake', airR: 'Air brake' };

/**
 * On-screen controls. The left half steers: the stick appears wherever the thumb lands and is dragged along once it
 * reaches full lock, so turning back answers at once. The right half belongs to the buttons, and a thumb can slide
 * from one to the next. State is rebuilt from the list of fingers on every event, so a lost event cannot stick, and
 * a thumb that was already resting on the glass when the controls appeared is picked up as soon as it moves.
 */
export class TouchPad {
  readonly root = document.createElement('div');
  steer = 0;
  readonly held: Record<Pad, boolean> = { boost: false, brake: false, airL: false, airR: false };
  /** Pressed since the simulation last looked, so a tap shorter than a frame still counts. */
  readonly tapped = new Set<Pad>();
  /** When boost was last pressed, and whether the game has yet to hear of it. */
  boostAt = -1e9;
  boostNew = false;
  onPause: () => void = () => {};
  private readonly stick: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly pads = {} as Record<Pad, HTMLElement>;
  private readonly spots = {} as Record<Pad, { x: number; y: number; r: number }>;
  private finger: number | null = null;
  private origin = 0;
  private originY = 0;
  private thumb = 0;
  private live = false;
  private boost: BoostState = 'ready';

  constructor() {
    this.root.className = 'pad hide';
    this.root.innerHTML = `<div class="stick"><svg viewBox="0 0 160 48"><path d="M26 10L10 24l16 14M134 10l16 14-16 14"/></svg><i></i><span>Steer</span><em>Slide your thumb. The ship accelerates by itself.</em></div>
      ${PADS.map((p) => `<div class="hold ${p}">${ICON[p]}<span>${LABEL[p]}</span>${TIP[p] ? `<em>${TIP[p]}</em>` : ''}</div>`).join('')}
      <button class="halt" aria-label="Pause"><svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg><span>Skip</span></button>`;
    this.stick = this.root.querySelector('.stick')!;
    this.knob = this.stick.querySelector('i')!;
    for (const p of PADS) this.pads[p] = this.root.querySelector(`.${p}`)!;
    const halt = this.root.querySelector('.halt')!;
    window.addEventListener('resize', () => { if (this.live) this.measure(); });
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const) {
      // On the window: a touch keeps reporting to whatever it first landed on, which may be older than the controls.
      window.addEventListener(type, (e) => {
        if (!this.live) return;
        // Keeps Safari from zooming, selecting, scrolling or swiping back to the previous page.
        if (e.cancelable) e.preventDefault();
        if (type === 'touchstart' && halt.contains(e.target as Node)) { this.release(); this.onPause(); return; }
        if (type === 'touchstart' && e.touches.length === 1) this.measure();
        this.read(e.touches);
      }, { passive: false });
    }
  }

  show(on: boolean) {
    if (on === this.live) return;
    this.live = on;
    this.root.classList.toggle('hide', !on);
    if (on) this.measure(); else this.release();
  }

  /** `skip` turns the pause button into a skip button; `teach` explains each control where it sits. */
  intro(skip: boolean, teach: boolean) {
    this.root.classList.toggle('skip', skip);
    this.root.classList.toggle('teach', teach);
  }

  setBoost(s: BoostState) {
    if (s === this.boost) return;
    this.boost = s;
    const b = this.pads.boost;
    b.classList.toggle('spent', s === 'charging' || s === 'low');
    b.classList.toggle('now', s === 'launch');
    b.querySelector('span')!.textContent = BOOST_LABEL[s];
  }

  /** Lets go of everything, for pauses and when the controls disappear. */
  release() {
    this.finger = null;
    this.steer = this.thumb = 0;
    this.tapped.clear();
    for (const p of PADS) this.press(p, false);
    this.draw();
  }

  private measure() {
    for (const p of PADS) {
      const b = this.pads[p].getBoundingClientRect();
      this.spots[p] = { x: b.left + b.width / 2, y: b.top + b.height / 2, r: b.width / 2 };
    }
  }

  private read(touches: TouchList) {
    const half = window.innerWidth * 0.46;
    let lead: Touch | null = null;
    const now = new Set<Pad>();
    if (![...touches].some((t) => t.identifier === this.finger)) this.finger = null;
    for (const t of touches) {
      if (t.identifier === this.finger) { lead = t; continue; }
      const p = this.nearest(t.clientX, t.clientY);
      if (p) now.add(p);
      else if (this.finger === null && t.clientX < half) {
        lead = t;
        this.finger = t.identifier;
        this.origin = t.clientX;
        this.originY = t.clientY;
        this.place(t.clientX, t.clientY);
      }
    }
    if (lead) {
      const dx = lead.clientX - this.origin;
      if (Math.abs(dx) > THROW) { this.origin = lead.clientX - Math.sign(dx) * THROW; this.place(this.origin, this.originY); }
      this.steer = steerFor(lead.clientX - this.origin);
    } else if (this.steer || this.stick.style.length) {
      this.steer = 0;
      // Back to its corner, off the road.
      this.stick.style.removeProperty('--x');
      this.stick.style.removeProperty('--y');
    }
    this.thumb = lead ? lead.clientX - this.origin : 0;
    for (const p of PADS) this.press(p, now.has(p));
    this.draw();
  }

  private nearest(x: number, y: number): Pad | null {
    let best: Pad | null = null, gap = SLOP;
    for (const p of PADS) {
      const s = this.spots[p], d = Math.hypot(x - s.x, y - s.y) - s.r;
      if (d < gap) { gap = d; best = p; }
    }
    return best;
  }

  private press(p: Pad, on: boolean) {
    if (on === this.held[p]) return;
    this.held[p] = on;
    if (on) this.tapped.add(p);
    if (on && p === 'boost') { this.boostAt = performance.now(); this.boostNew = true; }
    this.pads[p].classList.toggle('on', on);
  }

  private place(x: number, y: number) {
    const w = this.stick.offsetWidth / 2, h = this.stick.offsetHeight / 2;
    this.stick.style.setProperty('--x', `${clamp(x - w, 4, this.root.clientWidth)}px`);
    this.stick.style.setProperty('--y', `${clamp(y - h, 0, this.root.clientHeight - h * 2 - 4)}px`);
  }

  private draw() {
    const on = this.finger !== null;
    this.stick.classList.toggle('on', on);
    this.knob.style.transform = `translateX(${this.thumb.toFixed(1)}px)`;
  }
}
