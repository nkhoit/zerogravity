/**
 * Plays a full race through the real keyboard path (trusted key events from Chrome, real time)
 * with a human-like model: digital keys only, 130 ms reaction delay, decisions at 25 Hz.
 *   node tools/keyrace.mjs [--url=] [--diff=standard] [--hull=lance] [--shots=dir] [--firefox] [--q=high --w=1600 --h=900]
 */
import { chromium } from 'playwright-core';
import { firefox } from './firefox.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const url = opt.url ?? 'http://localhost:5173/';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-key-'));
const width = +(opt.w ?? 1600), height = +(opt.h ?? 900);
const ctx = 'firefox' in opt ? await firefox({ width, height, real: !('headless' in opt) }) : await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio'], viewport: { width, height } });
const page = ctx.pages()[0];
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
await page.goto(opt.q ? `${url}?quality=${opt.q}` : url); await page.waitForFunction(() => window.__zg, null, { timeout: 60000 });
await page.evaluate(([d, h]) => { Object.assign(window.__zg.settings, { difficulty: d, hull: h }); }, [opt.diff ?? 'standard', opt.hull ?? 'lance']);
await page.waitForTimeout(800);
// Menus by keyboard only: title -> garage -> race -> skip intro.
await page.keyboard.press('Enter'); await page.waitForTimeout(400);
const s1 = await page.evaluate(() => window.__zg.game.state);
await page.keyboard.press('Enter'); await page.waitForTimeout(400);
const s2 = await page.evaluate(() => window.__zg.game.state);
await page.keyboard.press('Enter'); await page.waitForTimeout(200);
const s3 = await page.evaluate(() => window.__zg.game.state);
console.log('menu path', s1, s2, s3);
await page.evaluate(() => {
  const g = window.__zg.game, T = window.__zg.track; window.__log = { hits: 0, wrecks: 0, boosts: 0, maxH: 0, where: {}, dts: [] };
  const orig = g.handleEvents.bind(g);
  g.handleEvents = () => { for (const e of g.world.events) if (e.ship === 0) { if (e.type === 'wallHit') { __log.hits++; const s = g.world.player.dist % T.length; const n = [...T.c.starts].find(([, v]) => s >= v[0] && s < v[1])?.[0]; __log.where[n] = (__log.where[n] ?? 0) + 1; } if (e.type === 'wrecked') __log.wrecks++; if (e.type === 'boost') __log.boosts++; } orig(); };
  let last = performance.now(); const f = () => { const n = performance.now(); __log.dts.push(n - last); last = n; requestAnimationFrame(f); }; requestAnimationFrame(f);
});
const held = new Set();
const key = async (k, on) => { if (on === held.has(k)) return; if (on) { held.add(k); await page.keyboard.down(k); } else { held.delete(k); await page.keyboard.up(k); } };
const queue = [];
let tick = 0, phase = 0, shotN = 0;
const t0 = Date.now();
while (Date.now() - t0 < 200000) {
  const now = Date.now();
  const st = await page.evaluate(() => {
    const g = window.__zg.game, w = g.world, p = w.player, T = window.__zg.track, v = Math.max(40, p.speed);
    const s = p.dist, look = 30 + v * 0.45, ahead = [];
    for (let a = 0; a < 340; a += 34) ahead.push(T.sample(T.kYaw, s + a));
    let block = 0; for (const o of w.ships) if (o !== p) { const ds = o.dist - p.dist, dd = o.d - p.d; if (ds > 0 && ds < 45 && Math.abs(dd) < 4) block = dd > 0 ? -1 : 1; }
    return { state: g.state, phase: w.phase, t: w.time, v, d: p.d, half: T.half(s + look), k: T.sample(T.kYaw, s + v * 0.25), aim: T.lineAt(s + look) * 0.55, look, nose: p.psi, yawRate: p.yawRate, strip: p.energy < 70 ? T.recharge.find((r) => { const q = ((s % T.length) + T.length) % T.length; return q > r.s0 - 180 && q < r.s1 - 20; }) ?? null : null, course: Math.atan2(p.w, Math.max(30, p.u)), cap: p.maxYaw(v), assist: p.assist, ahead, energy: p.energy, boosting: p.boosting, block, fin: p.finished, pos: p.position };
  });
  if (st.state === 'results') break;
  if (st.phase === 'countdown') { await key('w', st.t > -0.45); }
  if (st.phase === 'racing' && !st.fin) {
    queue.push([now, st]);
    let obs = null;
    while (queue.length && now - queue[0][0] >= 130) obs = queue.shift()[1];
    if (obs) {
      const line = obs.strip ? (obs.strip.d0 + obs.strip.d1) / 2 : obs.aim;
      const aim = Math.max(-obs.half + 5, Math.min(obs.half - 5, line + obs.block * 5));
      // Same anticipation as tools/human.ts: players steer for where the nose will be when they react.
      const seen = obs.course * 0.5 + (obs.nose + obs.yawRate * 0.12) * 0.5;
      const need = (obs.k * obs.v * 0.85 + (Math.atan2(aim - obs.d, obs.look) - seen) * 2.3) / obs.cap;
      // Digital key: hold when a lot is needed, tap when a little is.
      phase = (phase + 1) % 5;
      const mag = Math.abs(need), on = mag > 0.7 || (mag > 0.12 && phase < Math.round(mag / 0.7 * 5));
      await key('a', on && need < 0); await key('d', on && need > 0);
      await key('q', need < -1.02); await key('e', need > 1.02);
      const worst = Math.max(...obs.ahead.map(Math.abs));
      await key('w', true);
      await key(' ', obs.energy > 40 && worst < 0.0022 && !obs.boosting);
    }
  }
  if (opt.shots && tick % 60 === 0) { fs.mkdirSync(opt.shots, { recursive: true }); await page.screenshot({ path: path.join(opt.shots, `k${String(shotN++).padStart(2, '0')}.png`) }); }
  tick++;
  await new Promise((r) => setTimeout(r, Math.max(0, 40 - (Date.now() - now))));
}
for (const k of [...held]) await key(k, false);
await page.waitForTimeout(500);
if (opt.shots) await page.screenshot({ path: path.join(opt.shots, 'results.png') });
const r = await page.evaluate(() => { const w = window.__zg.game.world, p = w.player, d = __log.dts.slice(200).sort((a, b) => a - b); return { state: window.__zg.game.state, pos: p.position, time: p.finishTime, laps: p.lapTimes.map((x) => +x.toFixed(2)), hits: __log.hits, where: __log.where, wrecks: __log.wrecks, boosts: __log.boosts, energy: Math.round(p.energy), res: w.results().map((x) => `${x.name} ${x.time.toFixed(1)}`), frameP50: d[d.length >> 1], frameP99: d[Math.floor(d.length * 0.99)] }; });
console.log(JSON.stringify(r, null, 1));
await page.keyboard.press('r'); await page.waitForTimeout(400);
console.log('restart via R ->', await page.evaluate(() => `${window.__zg.game.state} ${window.__zg.game.world.phase} t=${window.__zg.game.world.time.toFixed(2)}`));
await page.waitForTimeout(4500);
await page.keyboard.down('w'); await page.waitForTimeout(1200); await page.keyboard.up('w');
await page.keyboard.press('Escape'); await page.waitForTimeout(200);
console.log('pause ->', await page.evaluate(() => String(window.__zg.game.paused)));
await page.keyboard.press('Escape'); await page.waitForTimeout(200);
console.log('resume ->', await page.evaluate(() => String(window.__zg.game.paused)));
console.log(errors.length ? errors.join('\n') : 'no console errors');
await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
