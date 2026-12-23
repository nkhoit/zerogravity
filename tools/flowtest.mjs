/** End-to-end checks through real key presses against a running build: node tools/flowtest.mjs [--url=http://localhost:4173/] [--firefox] */
import { chromium } from 'playwright-core';
import { firefox } from './firefox.mjs';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const opt = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const url = opt.url ?? 'http://localhost:4173/';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zg-flow-'));
const ctx = 'firefox' in opt ? await firefox({ width: 1600, height: 900 }) : await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, args: ['--headless=new', '--mute-audio'], viewport: { width: 1600, height: 900 } });
const page = ctx.pages()[0];
const errors = [], missing = [];
let loads = 0;
page.on('load', () => loads++);
// three.js mentions extensions Firefox does not have and then does without them.
page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/(parallel_shader_compile|multi_draw) extension not supported/.test(m.text())) errors.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
page.on('response', (r) => { if (r.status() >= 400) missing.push(`${r.status()} ${r.url()}`); });
// Listen in on whatever reaches the speakers.
await page.addInitScript(() => {
  const c = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (d, ...a) {
    if (d instanceof AudioDestinationNode && !this.__tap) { const an = this.context.createAnalyser(); an.fftSize = 8192; this.__tap = an; c.call(this, an); (window.__taps ??= []).push(an); }
    return c.call(this, d, ...a);
  };
  window.__rms = () => { let s = 0; for (const an of window.__taps ?? []) { const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b); let q = 0; for (const x of b) q += x * x; s = Math.max(s, Math.sqrt(q / b.length)); } return s; };
});
let failed = 0;
const check = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info !== '' ? `  (${info})` : ''}`); };
const g = (f, a) => page.evaluate(f, a);
const state = () => g(() => window.__zg.game.state);
const key = async (k, wait = 120) => { await page.keyboard.press(k); await page.waitForTimeout(wait); };
const loud = async (ms = 1500) => { let m = 0; for (let t = 0; t < ms; t += 100) { m = Math.max(m, await g(() => window.__rms())); await page.waitForTimeout(100); } return m; };
const until = async (f, ms = 15000) => { await page.waitForFunction(f, null, { timeout: ms }).catch(() => {}); };

await page.goto(url); await until(() => window.__zg, 60000); await page.waitForTimeout(900);
check('title screen loads', (await state()) === 'title', await g(() => window.__zg.stage.gpu));
await key('ArrowDown'); await key('Enter', 300);
check('settings open by keyboard', await g(() => !!document.querySelector('.sheet')));
await key('ArrowUp'); await key('ArrowUp'); 
check('settings rows selectable by keyboard', await g(() => !!document.querySelector('.row.sel')));
await key('Escape'); check('settings close', await g(() => !document.querySelector('.sheet')));
const menuLoud = await loud(2500); check('menu music is audible', menuLoud > 0.005, menuLoud.toFixed(3));
await key('ArrowUp'); await key('Enter', 400); check('garage', (await state()) === 'garage');
for (const h of ['solstice', 'ironwake', 'nightjar', 'lance']) { await key('ArrowRight', 200); check(`garage shows ${h}`, (await g(() => window.__zg.game.world.player.spec.hull)) === h); }
await key('Enter', 300); check('race intro', (await state()) === 'intro');
await key('Enter', 200); check('intro skips to countdown', (await g(() => window.__zg.game.world.phase)) === 'countdown');
await key('Escape', 150); const tp = await g(() => window.__zg.game.world.time); await page.waitForTimeout(400);
check('pausing holds the countdown', tp === await g(() => window.__zg.game.world.time) && await g(() => window.__zg.game.paused));
await key('Escape', 60);
await until(() => window.__zg.game.world.time > -0.97); await page.keyboard.down('w');
await until(() => window.__zg.game.world.time > 1.2);
const v1 = await g(() => window.__zg.game.world.player.speed); check('W on the last beep gives a launch boost', v1 > 70, `${v1.toFixed(0)} m/s at 1.2 s`);
const raceLoud = await loud(1500); check('race audio is audible', raceLoud > 0.01, raceLoud.toFixed(3));
await until(() => window.__zg.game.world.time > 3);
const c = await g(() => { const w = window.__zg.game.world; return [w.player.position, w.player.energy]; }); check('position, lap and race clock are on screen', await g(() => ['pos', 'lap', 'time', 'speed'].every((k) => document.querySelector(`.hud [data-k=${k}]`).getBoundingClientRect().width > 5)));
check('no touch controls with a keyboard', await g(() => document.querySelector('.pad').getBoundingClientRect().width === 0));
check('grid contact is free and the pack is still ahead', c[1] > 95 && c[0] > 1, `P${c[0]} energy ${c[1].toFixed(0)}`);
await until(() => window.__zg.game.world.boostOnline);
await until(() => { const w = window.__zg.game.world; return w.player.dashT <= 0; });
const b0 = await g(() => window.__zg.game.world.player.speed); await page.keyboard.press(' '); await page.waitForTimeout(350);
const b1 = await g(() => window.__zg.game.world.player.speed); check('boost is a clear step up', b1 > b0 + 30, `${b0.toFixed(0)} to ${b1.toFixed(0)} m/s`);
const playing = () => g(() => window.__zg.game.audio.voice?.name);
const t0 = await playing(); await key('n'); await until(() => window.__zg.game.audio.voice?.name === window.__zg.settings.raceTrack, 5000); const t1 = await playing(), t1Loud = await loud(800);
check('N switches the race track and music keeps playing', t0 === 'dnb' && t1 === 'rock' && t1Loud > 0.01, `${t0} to ${t1}`);
await g(() => window.dispatchEvent(new Event('blur'))); await page.waitForTimeout(150);
check('losing focus pauses', await g(() => window.__zg.game.paused));
const before = loads; for (let i = 0; i < 20 && !(await g(() => document.querySelector('.row.sel [data-s=quality]'))); i++) await key('ArrowUp', 40);
await key('ArrowLeft');
for (let i = 0; i < 20 && !(await g(() => document.querySelector('.row.sel [data-s=raceTrack]'))); i++) await key('ArrowDown', 40);
await key('ArrowRight'); await until(() => window.__zg.game.audio.voice?.name === 'trance', 5000); check('the settings row switches it too, from pause', (await playing()) === 'trance');
await key('Escape'); await page.waitForTimeout(1200);
check('touching graphics without confirming does not reload', loads === before && (await state()) === 'race');
await page.keyboard.up('w');
await g(() => { window.__zg.settings.master = 0.3; window.__zg.game.applySettings(); }); await key('m'); await key('m');
check('mute restores the same volume', (await g(() => window.__zg.settings.master)) === 0.3);
await page.setViewportSize({ width: 1100, height: 700 }); await page.waitForTimeout(200);
check('resize keeps the picture true', await g(() => { const e = window.__zg.stage.camera.projectionMatrix.elements; return Math.abs(e[5] / e[0] - innerWidth / innerHeight) < 0.01; }));
await page.setViewportSize({ width: 1600, height: 900 });
// Wreck on purpose: hold full lock into the wall with little energy left.
await g(() => { window.__zg.game.world.player.energy = 3; }); await page.keyboard.down('w'); await page.keyboard.down('d'); await page.keyboard.down('e');
await until(() => window.__zg.game.world.player.wreckT > 0, 12000); const wrecked = await g(() => window.__zg.game.world.player.wreckT > 0); await page.keyboard.up('d'); await page.keyboard.up('e');
await until(() => window.__zg.game.world.player.wreckT <= 0, 5000); const back = await g(() => [window.__zg.game.world.player.speed, window.__zg.game.world.player.energy]);
check('wreck and recovery', wrecked && back[0] > 60 && back[1] > 5, `${back[0].toFixed(0)} m/s, energy ${back[1].toFixed(0)}`);
await key('Escape'); await key('r', 300); check('R restarts from pause', await g(() => window.__zg.game.state === 'race' && window.__zg.game.world.time < 0 && !window.__zg.game.paused));
// Jump the field close to the flag, then finish while mashing boost.
await until(() => window.__zg.game.world.time > 0.5);
await g(() => { const w = window.__zg.game.world, L = window.__zg.track.length; for (const s of w.ships) { s.dist += L * 3 - 700; s.lap = 3; s.lapStart = 0; s.lapTimes.push(40, 40); s.savePose(); } window.__zg.stage.rig.snap(w.player); });
await page.keyboard.down(' '); await until(() => window.__zg.game.state === 'results', 20000); await page.keyboard.up(' '); await page.keyboard.press(' '); await page.waitForTimeout(300);
check('results survive a boost press', (await state()) === 'results');
await until(() => ![...document.querySelectorAll('.results td')].some((t) => t.textContent === 'Racing'), 20000);
check('results fill in as rivals finish', await g(() => document.querySelectorAll('.results tr').length === 9 && ![...document.querySelectorAll('.results td')].some((t) => t.textContent === 'Racing')));
await page.waitForTimeout(1000); // past the guard against carried-over key presses
await key('Enter', 300); check('race again', ['race', 'intro'].includes(await state()), `${await state()}, ${await g(() => document.activeElement?.tagName + ' ' + [...document.querySelectorAll('.screen')].map((x) => x.className) + ' ' + document.querySelector('.btn.sel')?.textContent)}`);
await key('Escape', 500); await key('ArrowDown'); await key('ArrowDown'); await key('Enter', 400);
check('quit to title by keyboard', (await state()) === 'title');
check('no page reloads', loads === 1, loads);
check('no failed requests', missing.length === 0, missing.join(' '));
check('no console errors', errors.length === 0, [...new Set(errors)].join(' | '));
console.log(failed ? `${failed} FAILED` : 'all passed');
await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
