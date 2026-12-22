/**
 * Phone checks in Chrome's device emulation, with real multi-touch events.
 *   node tools/touch.mjs shots <outDir> [--dev=iphone17pro,se,ipad,portrait,android] [--engine=webkit]   menus and gameplay at phone sizes
 *   node tools/touch.mjs race [outDir] [--dev=iphone17pro] [--diff=standard] [--hull=lance] [--shots]    a full race driven by two thumbs
 * --url= points at another server. WebKit here is Playwright's build for this PC, not iOS Safari: no sound, no safe areas, no real touches.
 */
import { chromium, webkit } from 'playwright-core';
import fs from 'node:fs'; import path from 'node:path';

const [mode = 'shots', ...rest] = process.argv.slice(2);
const out = rest.find((a) => !a.startsWith('--')) ?? 'out-touch';
const opt = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const url = opt.url ?? 'http://localhost:5173/';
const UA = { ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', android: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' };
const DEVICES = {
  iphone17pro: { w: 874, h: 402, dpr: 3, safe: [0, 62, 20, 62], ua: UA.ios },
  // Same phone in a Safari tab, where the address bar takes its share.
  tab: { w: 874, h: 338, dpr: 3, safe: [0, 62, 20, 62], ua: UA.ios },
  se: { w: 667, h: 375, dpr: 2, safe: [0, 0, 0, 0], ua: UA.ios },
  max: { w: 956, h: 440, dpr: 3, safe: [0, 62, 20, 62], ua: UA.ios },
  ipad: { w: 1180, h: 820, dpr: 2, safe: [24, 0, 20, 0], ua: UA.ipad },
  android: { w: 915, h: 412, dpr: 2.625, safe: [0, 0, 0, 0], ua: UA.android },
  portrait: { w: 402, h: 874, dpr: 3, safe: [62, 0, 34, 0], ua: UA.ios },
};
const errors = [];
async function open(name) {
  const d = DEVICES[name], wk = opt.engine === 'webkit';
  const browser = wk ? await webkit.launch() : await chromium.launch({ channel: 'chrome', args: ['--headless=new', '--mute-audio'] });
  const ctx = await browser.newContext({ viewport: { width: d.w, height: d.h }, screen: { width: d.w, height: d.h }, deviceScaleFactor: d.dpr, userAgent: d.ua, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${name}: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => errors.push(`${name}: pageerror ${e.message}`));
  // Chrome's emulation leaves this at 1, which would make the iPad look like a Mac.
  await page.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 }));
  const cdp = wk ? null : await ctx.newCDPSession(page);
  if (cdp) await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: d.safe[0], right: d.safe[1], bottom: d.safe[2], left: d.safe[3], topMax: d.safe[0], rightMax: d.safe[1], bottomMax: d.safe[2], leftMax: d.safe[3] } });
  // This PC's GPU is no phone chip, so the preset has to be asked for.
  await page.goto(`${url}?quality=${opt.q ?? 'phone'}${'stats' in opt ? '&stats' : ''}`);
  await page.waitForFunction(() => window.__zg, null, { timeout: 90000 });
  await page.waitForTimeout(1100);
  return { browser, page, cdp, d };
}
/** Fingers by name. Chrome wants every finger on a press or move, but only the lifted one on a release. */
class Fingers {
  constructor(cdp) { this.cdp = cdp; this.down = new Map(); this.ids = new Map(); }
  id(n) { if (!this.ids.has(n)) this.ids.set(n, this.ids.size); return this.ids.get(n); }
  points() { return [...this.down].map(([n, [x, y]]) => ({ x, y, id: this.id(n), radiusX: 12, radiusY: 12 })); }
  async set(n, at) {
    const was = this.down.get(n);
    if (!at) { if (!was) return; this.down.delete(n); await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: was[0], y: was[1], id: this.id(n) }] }); return; }
    if (was && was[0] === at[0] && was[1] === at[1]) return;
    this.down.set(n, at);
    await this.cdp.send('Input.dispatchTouchEvent', { type: was ? 'touchMove' : 'touchStart', touchPoints: this.points() });
  }
}
const spot = (page, sel) => page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, sel);
const state = (page) => page.evaluate(() => window.__zg.game.state);

if (mode === 'shots') {
  fs.mkdirSync(out, { recursive: true });
  for (const name of (opt.dev ?? 'iphone17pro,tab,se,ipad,android,portrait').split(',')) {
    const { browser, page, cdp } = await open(name);
    const tag = opt.engine === 'webkit' ? `${name}_wk` : name;
    const shot = (n) => page.screenshot({ path: path.join(out, `${tag}_${n}.png`) });
    await shot('title');
    if (name === 'portrait') { await browser.close(); continue; }
    await page.locator('[data-a=settings]').tap(); await page.waitForTimeout(300); await shot('settings');
    await page.evaluate(() => { const s = document.querySelector('.sheet'); s.scrollTop = s.scrollHeight; }); await page.waitForTimeout(100); await shot('settings_end');
    await page.locator('[data-a=close]').tap(); await page.waitForTimeout(200);
    await page.locator('[data-a=garage]').tap(); await page.waitForTimeout(900); await shot('garage');
    await page.locator('[data-a=race]').tap(); await page.waitForTimeout(1500); await shot('intro');
    // Drive the rest frame by frame with a pilot in the seat, so every device shows the same moments.
    await page.evaluate(() => {
      const { game } = window.__zg; const P = window.__zg.pilot ?? (game.toTitle(), game.world.autopilot.constructor); game.manual = true; game.toRace(true);
      let r = 5; game.world.autopilot = new P({ skill: 0.9, aggression: 0.9, bias: 0 }, () => (r = (r * 16807) % 2147483647) / 2147483647); game.frame(1 / 60);
      window.__to = (t) => { const w = game.world; while (w.time < t - 0.5) { w.tick(); w.onTick(1 / 240); w.events.length = 0; } game.hints = 2; game.online = game.online || t > 5; for (let i = 0; i < 30; i++) game.frame(1 / 60); };
      window.__to(-1.4);
    });
    await shot('count');
    const f = cdp ? new Fingers(cdp) : null;
    await page.evaluate(() => window.__to(9.2));
    if (f) { const [bx, by] = await spot(page, '.pad .boost'); const { w, h } = DEVICES[name]; await f.set('l', [w * 0.17, h * 0.7]); await f.set('l', [w * 0.17 + 38, h * 0.7]); await f.set('b', [bx, by]); await f.set('r', await spot(page, '.pad .airR')); }
    await page.evaluate(() => window.__to(9.8)); await page.waitForTimeout(150); await shot('race');
    if (f) for (const n of ['l', 'b', 'r']) await f.set(n, null);
    await page.evaluate(() => window.__to(23)); await shot('race2');
    await page.evaluate(() => { const g = window.__zg.game; g.pause(); g.frame(1 / 60); }); await page.waitForTimeout(200); await shot('pause');
    await page.evaluate(() => { const g = window.__zg.game; g.ui.closeOverlay(); const w = g.world, L = window.__zg.track.length; for (const s of w.ships) { s.dist += L * 3 - 900 - 0; s.lap = 3; s.lapStart = 0; s.lapTimes.push(36.123, 35.456); s.savePose(); } window.__zg.stage.rig.snap(w.player); for (let i = 0; i < 1500 && g.state !== 'results'; i++) g.frame(1 / 60); for (let i = 0; i < 500; i++) g.frame(1 / 60); });
    await page.waitForTimeout(900); await shot('results');
    console.log(name, 'done', await page.evaluate(() => `${window.__zg.quality} ${window.__zg.stage.post.hdr.width}x${window.__zg.stage.post.hdr.height}`));
    await browser.close();
  }
} else if (mode === 'race') {
  const name = opt.dev ?? 'iphone17pro', { browser, page, cdp, d } = await open(name);
  if (rest.some((a) => !a.startsWith('--'))) fs.mkdirSync(out, { recursive: true });
  await page.evaluate(([diff, hull]) => { Object.assign(window.__zg.settings, { difficulty: diff, hull }); }, [opt.diff ?? 'standard', opt.hull ?? 'lance']);
  await page.locator('[data-a=garage]').tap(); await page.waitForTimeout(500); const s1 = await state(page);
  await page.locator('[data-a=race]').tap(); await page.waitForTimeout(700); const s2 = await state(page);
  const f = new Fingers(cdp);
  await f.set('b', await spot(page, '.pad .halt')); await f.set('b', null); await page.waitForTimeout(200);
  console.log('taps', s1, s2, await state(page), 'sound', await page.evaluate(() => window.__zg.game.audio.status));
  const at = Object.fromEntries(await Promise.all(['boost', 'brake', 'airL', 'airR'].map(async (p) => [p, await spot(page, `.pad .${p}`)])));
  await page.evaluate(() => {
    const g = window.__zg.game, T = window.__zg.track; window.__log = { hits: 0, wrecks: 0, boosts: 0, launch: 0, where: {}, dts: [] };
    const orig = g.handleEvents.bind(g);
    g.handleEvents = () => { for (const e of g.world.events) if (e.ship === 0) { if (e.type === 'wallHit') { __log.hits++; const s = g.world.player.dist % T.length; const n = [...T.c.starts].find(([, v]) => s >= v[0] && s < v[1])?.[0]; __log.where[n] = (__log.where[n] ?? 0) + 1; } if (e.type === 'wrecked') __log.wrecks++; if (e.type === 'boost') __log.boosts++; if (e.type === 'launch') __log.launch++; } orig(); };
    let last = performance.now(); const fr = () => { const n = performance.now(); __log.dts.push(n - last); last = n; requestAnimationFrame(fr); }; requestAnimationFrame(fr);
  });
  const queue = [], home = [Math.round(d.w * 0.17), Math.round(d.h * 0.68)];
  let thumb = 0, origin = home[0], tick = 0, shot = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 200000) {
    const now = Date.now();
    const st = await page.evaluate(() => {
      const g = window.__zg.game, w = g.world, p = w.player, T = window.__zg.track, v = Math.max(40, p.speed);
      const s = p.dist, look = 30 + v * 0.45, ahead = [];
      for (let a = 0; a < 340; a += 34) ahead.push(T.sample(T.kYaw, s + a));
      let block = 0; for (const o of w.ships) if (o !== p) { const ds = o.dist - p.dist, dd = o.d - p.d; if (ds > 0 && ds < 45 && Math.abs(dd) < 4) block = dd > 0 ? -1 : 1; }
      return { state: g.state, phase: w.phase, t: w.time, v, d: p.d, half: T.half(s + look), k: T.sample(T.kYaw, s + v * 0.25), aim: T.lineAt(s + look) * 0.55, look, nose: p.psi, yawRate: p.yawRate, strip: p.energy < 70 ? T.recharge.find((r) => { const q = ((s % T.length) + T.length) % T.length; return q > r.s0 - 180 && q < r.s1 - 20; }) ?? null : null, course: Math.atan2(p.w, Math.max(30, p.u)), cap: p.maxYaw(v), ahead, energy: p.energy, boosting: p.boosting, block, fin: p.finished };
    });
    if (st.state === 'results') break;
    if (st.phase === 'countdown') { await f.set('r', st.t > -0.5 ? at.boost : null); if (st.t > -1) await f.set('l', home); }
    if (st.phase === 'racing' && !st.fin) {
      queue.push([now, st]);
      let obs = null;
      while (queue.length && now - queue[0][0] >= 130) obs = queue.shift()[1];
      if (obs) {
        const line = obs.strip ? (obs.strip.d0 + obs.strip.d1) / 2 : obs.aim;
        const aim = Math.max(-obs.half + 5, Math.min(obs.half - 5, line + obs.block * 5));
        const seen = obs.course * 0.5 + (obs.nose + obs.yawRate * 0.12) * 0.5;
        const need = (obs.k * obs.v * 0.85 + (Math.atan2(aim - obs.d, obs.look) - seen) * 2.3) / obs.cap;
        // A thumb overshoots, trembles and moves at a limited speed; its origin trails it like the real stick does.
        const m = Math.min(1, Math.abs(need)), goal = origin + Math.sign(need) * (3 + Math.pow(m, 1 / 1.3) * 51) + (Math.random() - 0.5) * 7;
        thumb = (thumb || home[0]) + Math.max(-26, Math.min(26, goal - (thumb || home[0])));
        if (Math.abs(thumb - origin) > 54) origin = thumb - Math.sign(thumb - origin) * 54;
        await f.set('l', [Math.round(thumb), home[1]]);
        const worst = Math.max(...obs.ahead.map(Math.abs)), air = Math.abs(need) > 1.05 ? Math.sign(need) : 0;
        // One right thumb: it slides between the buttons, so boost and air brakes never overlap.
        await f.set('r', air < 0 ? at.airL : air > 0 ? at.airR : obs.energy > 40 && worst < 0.0022 && !obs.boosting ? at.boost : null);
      }
    }
    if ('shots' in opt && tick % 50 === 0) await page.screenshot({ path: path.join(out, `r${String(shot++).padStart(2, '0')}.png`) });
    tick++;
    await new Promise((r) => setTimeout(r, Math.max(0, 40 - (Date.now() - now))));
  }
  await f.set('l', null); await f.set('r', null); await page.waitForTimeout(1200);
  console.log(JSON.stringify(await page.evaluate(() => { const w = window.__zg.game.world, p = w.player, x = __log.dts.slice(200).sort((a, b) => a - b); return { state: window.__zg.game.state, pos: p.position, time: +p.finishTime.toFixed(1), laps: p.lapTimes.map((v) => +v.toFixed(2)), hits: __log.hits, where: __log.where, wrecks: __log.wrecks, boosts: __log.boosts, launch: __log.launch, energy: Math.round(p.energy), frameP50: +x[x.length >> 1].toFixed(1), frameP99: +x[Math.floor(x.length * 0.99)].toFixed(1), adaptive: window.__zg.stage.adaptive }; })));
  // The rest of the loop by touch: race again, pause, change music, resume, quit.
  await page.locator('[data-a=restart]').tap(); await page.waitForTimeout(500); console.log('race again ->', await state(page));
  await page.waitForTimeout(5200);
  await f.set('p', await spot(page, '.pad .halt')); await f.set('p', null); await page.waitForTimeout(300); const paused = await page.evaluate(() => window.__zg.game.paused);
  await page.locator('[data-s=raceTrack]').selectOption('rock'); await page.waitForTimeout(1500);
  console.log('pause button ->', paused, ' music ->', await page.evaluate(() => window.__zg.game.audio.voice?.name));
  await page.locator('[data-a=resume]').tap(); await page.waitForTimeout(2200); console.log('resume ->', await page.evaluate(() => !window.__zg.game.paused && window.__zg.game.hold <= 0));
  await f.set('p', await spot(page, '.pad .halt')); await f.set('p', null); await page.waitForTimeout(300);
  const quit = page.locator('.sheet [data-a=title]'); await quit.tap(); await page.waitForTimeout(300); const asked = await state(page); await quit.tap(); await page.waitForTimeout(400); console.log('quit asks first ->', asked === 'race', ' then ->', await state(page));
  await browser.close();
}
console.log(errors.length ? [...new Set(errors)].join('\n') : 'no console errors');
