import { STANDALONE } from '../device.ts';

/** Small readout for judging performance on a device without developer tools. Turned on with ?stats or in the settings. */
export class Stats {
  private readonly el = document.createElement('pre');
  private readonly insets = document.createElement('i');
  private readonly recent: number[] = [];
  /** Every frame since GO, kept after the finish so the results screen can be photographed. */
  private race: number[] = [];
  private cpu = 0;
  private wait = 0;
  private at = 0;
  private readonly facts: () => string[];

  constructor(facts: () => string[]) {
    this.facts = facts;
    this.el.className = 'stats-box';
    this.insets.style.cssText = 'position:absolute;visibility:hidden;padding:var(--st) var(--sr) var(--sb) var(--sl)';
    document.getElementById('ui')!.append(this.el, this.insets);
  }

  show(on: boolean) { this.el.style.display = on ? '' : 'none'; }

  /** `time` is the race clock while a race is being driven, otherwise null. `brief` keeps it to one line, off the road and the menus. */
  frame(ms: number, cpu: number, time: number | null, brief: boolean) {
    if (time !== null) {
      if (time < this.at) this.race = [];
      this.at = time;
      this.race.push(ms);
    }
    this.recent.push(ms);
    this.cpu += (cpu - this.cpu) * 0.05;
    if ((this.wait -= ms) > 0) return;
    this.wait = 500;
    const now = this.sum(this.recent), all = this.race.length > 60 ? this.sum(this.race) : '';
    this.recent.length = 0;
    const s = getComputedStyle(this.insets), safe = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map((v) => Math.round(parseFloat(v)));
    this.el.classList.toggle('brief-line', brief);
    if (brief) { this.el.textContent = `${time === null && all ? `race ${all}` : now}  ${this.facts()[0]}`; return; }
    this.el.textContent = [`${now}  script ${this.cpu.toFixed(1)} ms`, ...this.facts(),
      `screen ${innerWidth}x${innerHeight} @${devicePixelRatio}  safe ${safe.join('/')}  ${STANDALONE ? 'home screen' : 'browser tab'}`,
      ...(all ? [`race so far ${all}`] : [])].join('\n');
  }

  private sum(a: number[]) {
    const s = [...a].sort((x, y) => x - y), mean = s.reduce((t, x) => t + x, 0) / s.length;
    return `${(1000 / mean).toFixed(0)} fps  99% ${s[Math.floor((s.length - 1) * 0.99)].toFixed(1)}  worst ${s[s.length - 1].toFixed(0)} ms`;
  }
}
