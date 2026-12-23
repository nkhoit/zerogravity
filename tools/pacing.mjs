/** Frame pacing with normal display sync, over a full race driven by a bot. node tools/pacing.mjs [--w=2560 --h=1440 --q=high --sec=40] [--firefox] */
import { chromium } from 'playwright-core';
import { firefox } from './firefox.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-pace-'));
const ctx = 'firefox' in opt ? await firefox({ width: +(opt.w ?? 2560), height: +(opt.h ?? 1440), real: !('headless' in opt) }) : await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio', ...('igpu' in opt ? ['--force_low_power_gpu'] : [])], viewport: { width: +(opt.w ?? 2560), height: +(opt.h ?? 1440) } });
const page = ctx.pages()[0];
// --igpu: run on the integrated GPU of a two-GPU machine.
if ('igpu' in opt) await page.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { return g.call(this, t, t.startsWith('webgl') ? { ...o, powerPreference: 'low-power' } : o); }; });
await page.goto(`${opt.url ?? 'http://localhost:5173/'}${opt.q === 'auto' ? '' : `?quality=${opt.q ?? 'high'}`}`);
await page.waitForFunction(() => window.__zg, null, { timeout: 120000 });
await page.keyboard.press('ArrowDown'); // a gesture, so audio runs and its cost is counted
await page.waitForTimeout(4000);
const r = await page.evaluate(async (sec) => {
  const { game, stage, track } = window.__zg;
  const Pilot = game.world.autopilot.constructor;
  window.dispatchEvent(new Event('focus'));
  const t0 = performance.now();
  game.toRace(true);
  const start = performance.now() - t0;
  game.world.autopilot = new Pilot({ skill: 0.93, aggression: 0.8, bias: 0 }, Math.random);
  const d = [], cpu = [], bad = []; let last = performance.now(); const end = last + sec * 1000;
  const orig = game.frame.bind(game); game.frame = (dt) => { const a = performance.now(); orig(dt); cpu.push(performance.now() - a); };
  await new Promise((res) => { const f = (now) => { const n = performance.now(); const ms = n - last; last = n; d.push(ms); if (ms > 20) bad.push([+ms.toFixed(1), +(cpu.at(-1) ?? 0).toFixed(1), +game.world.time.toFixed(1), Math.round(((game.world.player.dist % track.length) + track.length) % track.length)]); if (n < end) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
  const st = (a) => { a = [...a].sort((x, y) => x - y); const p = (f) => +a[Math.floor((a.length - 1) * f)].toFixed(2); return { p50: p(0.5), p95: p(0.95), p99: p(0.99), p999: p(0.999), max: p(1) }; };
  return { gpu: stage.gpu, audio: game.audio.ready, preset: window.__zg.quality, foot: document.querySelector('.foot')?.textContent?.slice(0, 60), state: game.state, paused: game.paused, target: [stage.post.hdr.width, stage.post.hdr.height], frames: d.length, interval: st(d), cpu: st(cpu), adaptive: stage.adaptive, raceStartMs: +start.toFixed(1), hitches: bad.slice(0, 12) };
}, +(opt.sec ?? 40));
console.log(JSON.stringify(r));
await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
