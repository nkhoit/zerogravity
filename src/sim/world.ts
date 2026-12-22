import { clamp, damp, loopDelta, makeRng } from './math.ts';
import { BOOST_LOCK, Pilot } from './ai.ts';
import type { Personality } from './ai.ts';
import { collideShips, neutralInput, Ship, SPECS, TICK } from './ship.ts';
import type { ShipInput, ShipSpec, SimEvent } from './ship.ts';
import { Track } from './track.ts';

export type Difficulty = 'novice' | 'standard' | 'expert';
export type Hull = ShipSpec['hull'];
export interface Entrant { name: string; team: string; hull: Hull; pace: number; pilot: Personality }

export const RIVALS: Entrant[] = [
  { name: 'Ines Varga', team: 'Corvane', hull: 'ironwake', pace: 1.0, pilot: { skill: 0.96, aggression: 0.8, bias: 0 } },
  { name: 'Teo Marsh', team: 'Halden Works', hull: 'nightjar', pace: 0.992, pilot: { skill: 0.93, aggression: 0.65, bias: -1.5 } },
  { name: 'Suri Okafor', team: 'Pale Meridian', hull: 'solstice', pace: 0.986, pilot: { skill: 0.95, aggression: 0.45, bias: 1.5 } },
  { name: 'Bram Duchesne', team: 'Osmium', hull: 'ironwake', pace: 0.976, pilot: { skill: 0.82, aggression: 0.95, bias: 2.5 } },
  { name: 'Yuna Falk', team: 'Kitewright', hull: 'lance', pace: 0.97, pilot: { skill: 0.86, aggression: 0.6, bias: -2.5 } },
  { name: 'Oren Sato', team: 'Tidal Union', hull: 'nightjar', pace: 0.96, pilot: { skill: 0.78, aggression: 0.7, bias: 3.5 } },
  { name: 'Mila Ferro', team: 'Saltglass', hull: 'solstice', pace: 0.952, pilot: { skill: 0.74, aggression: 0.35, bias: -3.5 } },
];

const PACE: Record<Difficulty, number> = { novice: 0.89, standard: 0.925, expert: 0.995 };

export type Phase = 'grid' | 'countdown' | 'racing' | 'done';

export interface WorldOptions {
  laps?: number;
  hull?: Hull;
  difficulty?: Difficulty;
  seed?: number;
  /** Player steering assist, 0 (raw) to 1 (default). */
  assist?: number;
  /** Replace the player's input with a pilot (attract mode, tests). */
  autopilot?: Personality | null;
}

export const COUNTDOWN = 3.6;
/** The last beep sounds one second before GO; anything from there on counts as a good launch. */
const LAUNCH_WINDOW = -1.06;
/** Tuned with tools/humanrace.ts so on/off keys and human reaction times stay on the road. */
const PLAYER_ASSIST = 0.6;
const PLAYER_SETTLE = 2.5;

export class World {
  readonly track: Track;
  readonly ships: Ship[] = [];
  readonly player: Ship;
  readonly laps: number;
  readonly difficulty: Difficulty;
  readonly entrants: Entrant[];
  phase: Phase = 'grid';
  /** Seconds since GO; negative during the countdown. */
  time = -COUNTDOWN;
  events: SimEvent[] = [];
  order: Ship[] = [];
  autopilot: Pilot | null;
  readonly input: ShipInput = neutralInput();
  private pilots: (Pilot | null)[] = [];
  /** What each ship was told to do on the last tick. */
  readonly inputs: ShipInput[] = [];
  /** Called after every fixed step, for anything that must not depend on frame rate. */
  onTick: ((dt: number) => void) | null = null;
  private acc = 0;
  /** Fixed steps taken so far. */
  ticks = 0;
  private throttleAt = -99;
  private wasThrottle = false;
  private readonly cooldown: Pilot;

  constructor(track: Track, o: WorldOptions = {}) {
    this.track = track;
    this.laps = o.laps ?? 3;
    this.difficulty = o.difficulty ?? 'standard';
    const rng = makeRng(o.seed ?? 7);
    const hull = o.hull ?? 'lance';
    this.entrants = [{ name: 'You', team: 'Independent', hull, pace: 1, pilot: { skill: 0.9, aggression: 0.6, bias: 0 } }, ...RIVALS];
    // Rivals grid up mixed, not in pace order, so there is racing from the start. The player starts last.
    const slots = [3, 0, 2, 5, 1, 6, 4];
    this.entrants.forEach((e, i) => {
      const ship = new Ship(i, SPECS[e.hull]);
      const slot = i === 0 ? 7 : slots[i - 1];
      ship.dist = -16 - slot * 9.5;
      ship.d = slot % 2 === 0 ? -5.2 : 5.2;
      ship.pace = i === 0 ? 1 : e.pace * PACE[this.difficulty];
      ship.lap = 0;
      ship.savePose();
      this.ships.push(ship);
      this.pilots.push(i === 0 ? null : new Pilot(e.pilot, makeRng((o.seed ?? 7) * 31 + i)));
      this.inputs.push(neutralInput());
    });
    this.player = this.ships[0];
    this.player.assist = PLAYER_ASSIST * (o.assist ?? 1);
    this.player.settle = PLAYER_SETTLE * (o.assist ?? 1);
    this.autopilot = o.autopilot ? new Pilot(o.autopilot, rng) : null;
    this.cooldown = new Pilot({ skill: 0.9, aggression: 0, bias: 0 }, rng);
    this.order = [...this.ships].sort((a, b) => b.dist - a.dist);
    this.order.forEach((s, i) => (s.position = i + 1));
  }

  get boostOnline() { return this.time >= BOOST_LOCK; }

  start() { if (this.phase === 'grid') this.phase = 'countdown'; }

  /** Advance by real time; returns the interpolation fraction for rendering. */
  advance(dt: number): number {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= TICK) {
      this.acc -= TICK;
      this.tick();
      this.onTick?.(TICK);
    }
    return this.acc / TICK;
  }

  tick() {
    const dt = TICK;
    this.ticks++;
    if (this.phase === 'grid') { for (const s of this.ships) s.savePose(); return; }
    this.time += dt;
    const throttleOn = this.input.throttle > 0.5;
    if (throttleOn && !this.wasThrottle) this.throttleAt = this.time;
    this.wasThrottle = throttleOn;
    if (this.phase === 'countdown') {
      for (const s of this.ships) s.savePose();
      if (this.time < 0) return;
      this.phase = 'racing';
      if (throttleOn && this.throttleAt > LAUNCH_WINDOW && !this.autopilot) {
        this.player.dashT = 0.16;
        this.player.u = 20;
        this.events.push({ type: 'launch', ship: 0, value: 1 });
      }
      // The sharper rivals nail their launches too.
      for (const s of this.ships) if (s.index > 0 && this.entrants[s.index].pilot.skill > 0.85) { s.dashT = 0.12; s.u = 14; }
    }

    for (let i = 0; i < this.ships.length; i++) {
      const ship = this.ships[i];
      const inp = this.inputs[i];
      const pilot = i === 0 ? (this.player.finished ? this.cooldown : this.autopilot) : this.pilots[i];
      if (pilot) {
        pilot.drive(ship, this.ships, this.track, dt, inp);
        if (ship.finished) { inp.boost = false; inp.throttle = Math.min(inp.throttle, 0.82); }
      } else {
        Object.assign(inp, this.input);
      }
      if (!this.boostOnline) inp.boost = false;
      if (i > 0) this.rubberBand(ship);
      this.draft(ship, dt);
      ship.step(inp, this.track, dt, this.events);
    }
    for (let i = 0; i < this.ships.length; i++)
      for (let j = i + 1; j < this.ships.length; j++) collideShips(this.ships[i], this.ships[j], this.track, this.events, this.time);
    this.score();
  }

  /** Keeps the field in touch: small, capped, and never enough to hand anyone the race. */
  private rubberBand(ship: Ship) {
    const gap = this.player.dist - ship.dist;
    const lead = clamp(gap / 340, -1, 1);
    const e = this.entrants[ship.index];
    ship.pace = e.pace * PACE[this.difficulty] * (1 + (lead > 0 ? lead * 0.08 : lead * 0.1));
  }

  private draft(ship: Ship, dt: number) {
    let best = 0;
    for (const o of this.ships) {
      if (o === ship || o.wreckT > 0) continue;
      const ds = loopDelta(o.dist, ship.dist, this.track.length);
      if (ds < 7 || ds > 52) continue;
      const align = 1 - clamp(Math.abs(o.d - ship.d) / 3.6, 0, 1);
      best = Math.max(best, align * (1 - (ds - 7) / 60));
    }
    ship.draft += ((ship.speed > 100 ? best : 0) - ship.draft) * damp(3, dt);
  }

  private score() {
    for (const s of this.ships) {
      const lap = Math.floor(s.dist / this.track.length) + 1;
      if (s.dist >= 0 && lap > s.lap) {
        if (s.lap === 0) { s.lapStart = 0; s.lap = 1; continue; }
        const t = this.time - s.lapStart;
        s.lapStart = this.time;
        if (!s.finished) {
          s.lapTimes.push(t);
          s.bestLap = Math.min(s.bestLap, t);
          if (s.lap >= this.laps) {
            s.finished = true;
            s.finishTime = this.time;
            this.events.push({ type: 'finish', ship: s.index, value: s.position });
          } else {
            this.events.push({ type: 'lap', ship: s.index, value: lap });
          }
        }
        s.lap = lap;
      }
    }
    const before = this.player.position;
    this.order.sort((a, b) =>
      a.finished && b.finished ? a.finishTime - b.finishTime : a.finished !== b.finished ? (a.finished ? -1 : 1) : b.dist - a.dist);
    this.order.forEach((s, i) => (s.position = i + 1));
    if (this.player.position !== before && !this.player.finished)
      this.events.push({ type: 'position', ship: 0, value: before - this.player.position });
    if (this.phase === 'racing' && this.ships.every((s) => s.finished)) this.phase = 'done';
  }

  /** Final classification, projecting times for ships still on track. */
  results() {
    return this.order.map((s) => {
      const left = Math.max(0, this.laps * this.track.length - s.dist);
      const avg = Math.max(120, s.dist / Math.max(1, this.time));
      return {
        ship: s.index,
        name: this.entrants[s.index].name,
        team: this.entrants[s.index].team,
        hull: this.entrants[s.index].hull,
        time: s.finished ? s.finishTime : this.time + left / avg,
        projected: !s.finished,
        bestLap: s.bestLap,
      };
    });
  }
}

