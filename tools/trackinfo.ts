import { Track } from '../src/sim/track.ts';
import fs from 'node:fs';
const t0 = performance.now();
const t = new Track();
console.log('ms', (performance.now() - t0).toFixed(0), 'len', t.length.toFixed(1));
for (const [k, v] of t.c.starts) {
  let mk = 0; for (let s = v[0]; s < v[1]; s++) mk = Math.max(mk, Math.abs(t.sample(t.kYaw, s)));
  console.log(k.padEnd(10), v.map((x) => x.toFixed(0)).join('-'), 'len', (v[1]-v[0]).toFixed(0), 'minR', (1 / mk).toFixed(0));
}
let minPair = [1e9, 0, 0], minUp = 1e9;
const c = t.c;
for (let i = 0; i < t.n; i += 6) for (let j = i + 160; j < t.n; j += 6) {
  if (t.n - j + i < 160) continue;
  const d = Math.hypot(c.px[i] - c.px[j], c.py[i] - c.py[j], c.pz[i] - c.pz[j]);
  if (d < minPair[0]) minPair = [d, i, j];
}
console.log('closest pair', minPair, 'y', c.py[minPair[1]], c.py[minPair[2]]);
let lo = 1e9, hi = -1e9, kp = [0, 0];
for (let i = 0; i < t.n; i++) { lo = Math.min(lo, c.py[i]); hi = Math.max(hi, c.py[i]); kp[0] = Math.min(kp[0], t.kPitch[i]); kp[1] = Math.max(kp[1], t.kPitch[i]); }
console.log('y', lo, hi, 'kPitch', kp);
fs.writeFileSync(process.argv[2], JSON.stringify({ x: [...c.px], y: [...c.py], z: [...c.pz], line: [...t.lineD], starts: [...c.starts] }));
