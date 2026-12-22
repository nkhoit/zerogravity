import { Track } from '../src/sim/track.ts';
import { World } from '../src/sim/world.ts';
import type { Difficulty } from '../src/sim/world.ts';
import { TICK, KMH } from '../src/sim/ship.ts';
const track = new Track();
for (const difficulty of (process.argv[2] ? [process.argv[2]] : ['novice','standard','expert']) as Difficulty[])
for (const skill of [0.95, 0.7]) {
  const w = new World(track, { difficulty, autopilot: { skill, aggression: 0.7, bias: 0 }, seed: 3 });
  w.start();
  let hits: Record<string, number> = {}, minU = 1e9, maxH = 0, posChanges = 0, where: Record<string, number> = {};
  const secOf = (s: number) => [...track.c.starts].find(([, v]) => s >= v[0] && s < v[1])?.[0] ?? '?';
  let orderKey = '';
  let changes = 0;
  while (w.phase !== 'done' && w.time < 400) {
    w.tick();
    for (const e of w.events) {
      hits[e.type] = (hits[e.type] ?? 0) + 1;
      if (e.type === 'wallHit') { const k = secOf(((w.ships[e.ship].dist % track.length) + track.length) % track.length); where[k] = (where[k] ?? 0) + 1; }
    }
    w.events.length = 0;
    if (w.time > 8) for (const s of w.ships) if (s.wreckT <= 0) minU = Math.min(minU, s.u);
    maxH = Math.max(maxH, w.player.h);
    const k = w.order.map((s) => s.index).join('');
    if (k !== orderKey) { changes++; orderKey = k; }
  }
  console.log(`\n== ${difficulty} bot skill ${skill} t=${w.time.toFixed(1)} minU ${minU.toFixed(0)} maxH ${maxH.toFixed(1)} orderChanges ${changes}`, hits, 'walls', where);
  for (const r of w.results()) { const s = w.ships[r.ship]; console.log(String(s.position).padStart(2), r.name.padEnd(14), r.hull.padEnd(9), r.time.toFixed(2), 'laps', s.lapTimes.map((t) => t.toFixed(2)).join(' '), 'top', (s.topSpeedSeen * KMH).toFixed(0), 'hits', s.hits, 'en', s.energy.toFixed(0)); }
}
void TICK;
