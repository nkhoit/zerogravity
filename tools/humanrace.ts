import { Track } from '../src/sim/track.ts';
import { World } from '../src/sim/world.ts';
import type { Difficulty, Hull } from '../src/sim/world.ts';
import { makeRng } from '../src/sim/math.ts';
import { Human } from './human.ts';
const track = new Track();
const diffs = (process.argv[2] ?? 'standard').split(',') as Difficulty[];
const hulls = (process.argv[3] ?? 'lance').split(',') as Hull[];
// `node tools/humanrace.ts standard lance touch` drives with two thumbs instead of keys.
const thumbs = process.argv[4] === 'touch';
for (const difficulty of diffs) for (const hull of hulls) for (const [name, delay, skill, strips] of [['sharp', 0.12, 1, false], ['average', 0.18, 0.7, false], ['clumsy', 0.24, 0.3, false], ['avg+strip', 0.18, 0.7, true], ['sharp+strip', 0.12, 1, true]] as const) {
  let pos = 0, hits = 0, wrecks = 0, time = 0, n = 0; const laps: number[] = []; const where: Record<string, number> = {};
  let dSteer = 0, frames = 0, alone = 0, gapSum = 0; const p2: number[] = [0, 0, 0, 0];
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(track, { difficulty, hull, seed, autopilot: { skill: 1, aggression: 1, bias: 0 } });
    (w as unknown as { autopilot: unknown }).autopilot = new Human(delay, skill, makeRng(seed * 77), strips, thumbs);
    w.start();
    let last = 0;
    while (!w.player.finished && w.time < 300) {
      w.tick(); frames++;
      const near = w.ships.some((o) => o !== w.player && Math.abs(o.dist - w.player.dist) < 120); if (w.time > 0 && !near) alone++;
      [2, 10, 40, 80].forEach((t, i) => { if (Math.abs(w.time - t) < 1 / 480) p2[i] += w.player.position / 6; });
      const s = w.inputs[0].steer; if (s !== last) { dSteer++; last = s; }
      for (const e of w.events) if (e.ship === 0) { if (e.type === 'wallHit') { hits++; const q = ((w.player.dist % track.length) + track.length) % track.length; const nme = [...track.c.starts].find(([, v]) => q >= v[0] && q < v[1])![0]; where[nme] = (where[nme] ?? 0) + 1; } if (e.type === 'wrecked') wrecks++; }
      w.events.length = 0;
    }
    gapSum += Math.min(...w.results().filter((r) => r.ship).map((r) => r.time)) - w.player.finishTime;
    pos += w.player.position; time += w.player.finishTime; laps.push(w.player.bestLap); n++;
  }
  console.log(difficulty, hull.padEnd(8), name.padEnd(8), 'pos', (pos / n).toFixed(1), 'time', (time / n).toFixed(1), 'best', Math.min(...laps).toFixed(1), 'hits/race', (hits / n).toFixed(1), 'wrecks', (wrecks / n).toFixed(1), 'alone', `${Math.round((alone / frames) * 100)}%`, 'margin', (gapSum / n).toFixed(1), 'pos@2/10/40/80s', p2.map((x) => x.toFixed(1)).join(' '), '|', Object.entries(where).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k}:${v}`).join(' '));
}
