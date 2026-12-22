import { Track } from '../src/sim/track.ts';
import { World } from '../src/sim/world.ts';
const track = new Track();
const skill = +(process.argv[2] ?? 0.95), verbose = process.argv[3] === 'v';
const w = new World(track, { autopilot: { skill, aggression: 0.7, bias: 0 }, seed: 3 });
w.ships.length = 1; w.order.length = 1; w.start();
let n = 0, lastSec = '';
const p = w.player;
const agg: Record<string, number[]> = {};
while (w.phase !== 'done' && w.time < 200) {
  w.tick(); n++;
  const s = ((p.dist % track.length) + track.length) % track.length;
  const sec = [...track.c.starts].find(([, v]) => s >= v[0] && s < v[1])![0];
  const a = (agg[sec] ??= [999, 0, 0, 0, 0, 0]);
  a[0] = Math.min(a[0], p.u); a[1] = Math.max(a[1], p.u); a[2] = Math.max(a[2], Math.abs(p.d) / track.half(s)); a[3] = Math.max(a[3], Math.abs(p.steer)); a[4] = Math.max(a[4], Math.abs(p.air)); a[5] = Math.max(a[5], p.h);
  for (const e of w.events) if (e.type === 'wallHit') console.log('WALL', sec, 's', s.toFixed(0), 'u', p.u.toFixed(0), 'val', e.value.toFixed(2), 'lap', p.lap, 'boost', p.boostLevel.toFixed(2));
  w.events.length = 0;
  if (verbose && n % 24 === 0 && p.lap === 1) console.log(sec.padEnd(9), s.toFixed(0).padStart(5), 'u', p.u.toFixed(0), 'd', p.d.toFixed(1), 'line', track.lineAt(s).toFixed(1), 'k*v', (track.sample(track.kYaw, s) * p.u).toFixed(2), 'st', p.steer.toFixed(2), 'air', p.air.toFixed(2), 'psi', p.psi.toFixed(2), 'h', p.h.toFixed(1), 'en', p.energy.toFixed(0));
}
void lastSec;
console.log(p.lapTimes.map((x) => x.toFixed(2)));
for (const [k, a] of Object.entries(agg)) console.log(k.padEnd(10), 'u', a[0].toFixed(0), a[1].toFixed(0), 'd/half', a[2].toFixed(2), 'steer', a[3].toFixed(2), 'air', a[4].toFixed(2), 'h', a[5].toFixed(1));
