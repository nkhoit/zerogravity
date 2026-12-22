/**
 * Drives the real game in installed Chrome and saves screenshots.
 *   node tools/capture.mjs <outDir> <shot,shot,...> [--url=] [--w=1920] [--h=1080] [--q=high] [--dpr=1]
 * Frames are advanced by an exact step, so nothing depends on a visible window.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const [out, list = 'all', ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split('=')));
const W = +(opt.w ?? 1920), H = +(opt.h ?? 1080), Q = opt.q ?? 'high', url = opt.url ?? 'http://localhost:5173/';
fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-cap-'));
const ctx = await chromium.launchPersistentContext(dir, {
  channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  viewport: { width: W, height: H }, deviceScaleFactor: +(opt.dpr ?? 1),
});
const page = ctx.pages()[0] ?? await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 1500)}`); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
const t0 = Date.now();
await page.goto(`${url}?manual&quality=${Q}`);
await page.waitForFunction(() => window.__zg || document.querySelector('.load p')?.textContent.startsWith('Could not'), null, { timeout: 120000 }).catch(() => {});
console.log('load ms', Date.now() - t0, await page.evaluate(() => window.__zg ? window.__zg.stage.gpu : document.querySelector('.load p')?.textContent));
await page.waitForTimeout(900);

await page.evaluate(() => {
  const { game } = window.__zg;
  window.pilotOf = game.world.autopilot.constructor;
  window.play = (sec, fps = 60) => { for (let i = 0, n = Math.round(sec * fps); i < n; i++) game.frame(1 / fps); };
  /** Race with a bot in the seat and fast-forward to a distance (metres since the start line). */
  window.raceTo = async (dist, hull) => {
    if (hull) window.__zg.settings.hull = hull;
    const s0 = window.__zg.track; void s0;
    game.toRace(true); game.frame(1 / 60);
    const w = game.world;
    let r = 1; w.autopilot = new window.pilotOf({ skill: 0.93, aggression: 0.8, bias: 0 }, () => (r = (r * 16807) % 2147483647) / 2147483647);
    let guard = 0;
    while (w.player.dist < dist && guard++ < 240 * 200) { w.tick(); w.onTick(1 / 240); w.events.length = 0; }
    game.stage.rig.b.shake = 0; game.count = 0; game.online = true; game.hints = 2; document.querySelector('.call').replaceChildren();
    window.play(0.5);
  };
});
const sec = (name, f = 0.5) => page.evaluate(([n, k]) => { const [a, b] = window.__zg.track.section(n); return a + (b - a) * k; }, [name, f]);
const snap = async (name) => {
  await page.waitForTimeout(60);
  const p = await page.evaluate(() => { const e = window.__zg.stage.camera.projectionMatrix.elements; return e[5] / e[0]; });
  if (Math.abs(p - W / H) > 0.01) errors.push(`${name}: picture is stretched, aspect ${p.toFixed(3)} instead of ${(W / H).toFixed(3)}`); await page.screenshot({ path: path.join(out, name + '.png') }); };
const at = (name, f, tweak) => async (id) => { await page.evaluate((d) => window.raceTo(d), await sec(name, f)); if (tweak) await page.evaluate(tweak); await snap(id); };
const press = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);

const shots = {
  title: async (id) => { await page.evaluate(() => { window.play(2.2); }); await snap(id); },
  title2: async (id) => { await page.evaluate(() => { window.play(5); }); await snap(id); },
  title3: async (id) => { await page.evaluate(() => { window.play(5); }); await snap(id); },
  title4: async (id) => { await page.evaluate(() => { window.play(4); }); await snap(id); },
  garage: async (id) => { await press('[data-a=garage]'); await page.evaluate(() => window.play(1.5)); await snap(id); },
  grid: async (id) => { await page.evaluate(() => { window.__zg.game.toRace(); window.play(2.4); }); await snap(id); },
  grid2: async (id) => { await page.evaluate(() => { window.__zg.game.toRace(); window.play(3.6); }); await snap(id); },
  start: async (id) => { await page.evaluate(() => { window.__zg.game.toRace(true); window.play(2.4); }); await snap(id); },
  launch: async (id) => { await page.evaluate(() => { window.raceTo(-20); }); await page.evaluate(() => window.play(0.6)); await snap(id); },
  pack: at('start', 0.45), sweeper: at('sweeper', 0.5), ess: at('essRight', 0.3), climb: at('climb', 0.6), crest: at('crest', 0.6), dive: at('dive', 0.35),
  mouth: at('tunnel', -0.12), tunnel: at('tunnel', 0.45), exit: at('tunnel', 0.93), shore: at('shore', 0.6), loop0: at('loop', 0.08), loop: at('loop', 0.3), loop2: at('loop', 0.62),
  hairpin: at('hairpin', 0.45), cork: at('corkscrew', 0.35), cork2: at('corkscrew', 0.6), spire: at('spire', 0.5), low: at('lowline', 0.4), final: at('final', 0.4),
  boost: async (id) => { await page.evaluate((d) => window.raceTo(d), await sec('approach', 0.3)); await page.evaluate(() => { const p = window.__zg.game.world.player; p.energy = 100; p.boostT = 1.25; p.u += 16; window.play(0.7); }); await snap(id); },
  /** One frame every 2 s for a whole lap, to catch anything misplaced around the circuit. */
  lap: async () => { await page.evaluate(() => window.raceTo(60)); for (let i = 0; i < 18; i++) { await page.evaluate(() => window.play(2)); await snap(`lap_${String(i).padStart(2, '0')}`); } },
  finish: async (id) => { await page.evaluate(() => { window.raceTo(window.__zg.track.length * 3 - 60); window.play(0.6); }); await snap(id); },
  results: async (id) => { await page.evaluate(() => { window.raceTo(window.__zg.track.length * 3 - 60); window.play(6); }); await page.waitForTimeout(300); await snap(id); },
  pause: async (id) => { await page.evaluate((d) => window.raceTo(d), await sec('start', 0.6)); await page.evaluate(() => { window.__zg.game.pause(); window.play(0.1); }); await snap(id); await page.evaluate(() => window.__zg.game.ui.closeOverlay()); },
};
const names = list === 'all' ? Object.keys(shots) : list.split(',');
for (const n of names) {
  try {
    if (n.startsWith('seq:')) {
      // seq:section:fraction:frames:fps:seconds  frame sequence for judging motion
      const [, s, f, count = '8', fps = '60'] = n.split(':');
      await page.evaluate((d) => window.raceTo(d), await sec(s, +f));
      for (let i = 0; i < +count; i++) { await page.evaluate((k) => window.play(1 / k, k), +fps); await snap(`seq_${s}_${String(i).padStart(2, '0')}`); }
    } else await shots[n](n);
  } catch (e) { errors.push(`${n}: ${e.message.slice(0, 600)}`); }
}
console.log('info', await page.evaluate(() => { const i = window.__zg?.stage.renderer.info; return i ? { calls: i.render.calls, tris: i.render.triangles, programs: i.programs.length, geo: i.memory.geometries, tex: i.memory.textures } : null; }));
console.log(errors.length ? [...new Set(errors)].slice(0, 12).join('\n---\n') : 'no console errors');
await ctx.close();
fs.rmSync(dir, { recursive: true, force: true });

